#!/usr/bin/env node
// 拆词表里常见的派生词、合成词升正式词条（BUB-518，Owner 12-17 20:53 PT 批「先补常见的 1,445 个」）。
//
//   bash scripts/fetch-paper-dictionary.sh            # 建 data/paper-dictionary/eqb-dictionary.sqlite（生产没有，只在云端建）
//   curl -LO https://raw.githubusercontent.com/skywind3000/ECDICT/master/ecdict.csv   # 底层词典缺读音时的后备（MIT）
//   node scripts/paper-dictionary/word-breakdown/promote-entries.mjs --ecdict ecdict.csv [--words a,b,c] [--dry-run]
//
// 收哪些词：promotion-scope.json（338 卷正文里真题≥1 卷或总≥5 卷的拆词表词，规划线程 12-17 统计口径）。
// 新升的词先在 otter-data/vocab-report/words.json 归类（契约第 9 节「加单词词条之前先归类」），不然 verify-vocab-report 会红。
// 每个词：
// - 义项取底层词典 eqb-dictionary.sqlite 的 core（一个 core 都没有才用 common），不收旧义/古/废/专名；
//   origin dictionary、folded、计数 0（同 12-16 升课标词根、补教材词条的做法），判义后才变成真题/模拟义。
// - 读音取底层词典（Wiktionary 记音，改成《牛津高阶》式写法），ipaSource「离线词典」；各词性读音不同就分开（同 w:record）。
//   底层词典没有读音的（约 15%）用 ECDICT 的英音（旧式记音换成通行写法），美音标 needsCheck（同 w:record）。
// - 词形取底层词典的标准变形（去掉 lemma、古体、方言）。
// - indexTier：派生 derived / 合成 compound / 只释义（拆了看不出意思）opaque，有值就进出现索引（存储线程 12-17 定）；
//   拆词表 rootOf（课标只收了派生词的词根）照 12-16 做法标 curriculumRoot。
//   分类器（strayWord）判成超纲（offList）的词一律 offSyllabus：进索引、有词条，但仍算超纲（BUB-596）。
//   scope 行写 offSyllabus: true 的也是：拼法碰巧拆得开、其实不是派生的（deliberate 拆成 liberate、modesty 拆成 mode）。
//   分类器没拆开、其实看得出意思的（granddad、high-tech、winery），scope 行写 tier 直接定档。
// - scope 的行可带 entryId（编号被同写法短语占用时另起）、variants（mould）、forms（底层词典缺的变形 [{form,tags}]）；scope.sharedForms 定同形词归属：
//   both 两边作候选（默认）、own 独占给同形词头、写词条 id 就只给那一条（dropping 只归 w:drop）。
// - morphology：拆词表里的拆法（parts、base、phrase、related），词条页标题下显示构词行；只释义词没有。
// 同一次运行从 word-breakdowns.json、stray-glosses.json 撤掉这些词（正式词条和拆词表/侧表不重叠，wordBreakdown.test）。
import { createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { readMatchEntries } from '../../../server/paper-dictionary/otterIndexer.mjs'
import { findContestedForms, findHomographs } from '../../../server/paper-dictionary/sharedForms.mjs'
import { createStrayClassifier, knownWordForms } from '../../../shared/paper-dictionary/strayWord.mjs'
import { isStandardSearchForm } from '../../../server/paper-dictionary/store.mjs'
import { houseIpa } from '../../../shared/paper-dictionary/ipaNotation.mjs'
import { withdrawCovered } from './withdraw-covered.mjs'
import { ipaProblems, lintPromotedEntry, senseLedgerProblems, sensePairProblems } from './entry-lint.mjs'

const rootDir = path.resolve(import.meta.dirname, '../../..')
const args = process.argv.slice(2)
const option = name => { const at = args.indexOf(name); return at >= 0 ? args[at + 1] : null }
const dryRun = args.includes('--dry-run')
const dataDir = path.join(rootDir, 'server/paper-dictionary/otter-data')
const entriesDir = path.join(dataDir, 'entries')
// 这一批先在内存里攒齐，全部查过才落盘；同批的词互相引用（词根读音、构词行）也从这里读。
const built = new Map()
const entryFile = id => path.join(entriesDir, `${id.replace(/^w:/u, 'w-')}.json`)
const hasEntry = id => built.has(id) || existsSync(entryFile(id))
const readEntry = id => built.get(id) ?? JSON.parse(readFileSync(entryFile(id), 'utf8'))
// --scope：默认 1,446 那批（promotion-scope.json）；补漏批用 promotion-scope-gap.json，拆词表外的词自带 row。
const scope = JSON.parse(readFileSync(path.resolve(import.meta.dirname, option('--scope') ?? 'promotion-scope.json'), 'utf8'))
const scopeRows = new Map(scope.words.filter(row => row.row).map(row => [row.word, row.row]))
const scopeByWord = new Map(scope.words.map(row => [row.word, row]))
// 归类用这批写进去之前的词条表：同批词互相不影响算不算超纲。
const classify = createStrayClassifier({ known: knownWordForms(readMatchEntries(rootDir), isStandardSearchForm),
  lemmas: JSON.parse(readFileSync(path.join(rootDir, 'shared/paper-dictionary/data/ecdict-lemmas.json'), 'utf8')).lemmas })
const only = option('--words')?.split(',').map(word => word.trim()).filter(Boolean)
const words = only ?? scope.words.map(row => row.word)
const sideFile = name => JSON.parse(readFileSync(path.join(import.meta.dirname, name), 'utf8'))
// 规划线程 12-18 验收样本后加的三份手工/离线表：释义改写、338 卷实际词性（排义项）、人工核定读音。
const glossEdits = sideFile('promotion-gloss-edits.json').edits
const posUsage = sideFile('promotion-pos-usage.json').words
const ipaOverrides = sideFile('promotion-ipa-overrides.json').words
// 补漏批：底层词典没有的词（prepay）释义来自 ECDICT 译文经预制模型改写（promotion-gloss-source.json）。
const glossSource = existsSync(path.join(import.meta.dirname, 'promotion-gloss-source.json')) ? sideFile('promotion-gloss-source.json').words : {}
const today = option('--date') ?? new Date().toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' })

const dictionaryFile = path.join(rootDir, 'data/paper-dictionary/eqb-dictionary.sqlite')
if (!existsSync(dictionaryFile)) throw new Error('缺 data/paper-dictionary/eqb-dictionary.sqlite：先跑 bash scripts/fetch-paper-dictionary.sh')
const db = new DatabaseSync(dictionaryFile, { readOnly: true })
const ECDICT_SHA256 = 'd1ecbdf9ee2b920afb6f430ca6b6bb9f559588cf0dff86e04bd255f9390843cc'
const ecdictPhonetic = new Map()
const ecdictExchange = new Map()
// ECDICT 一行按 CSV 拆（带引号的字段里可能有逗号）。
const csvFields = line => [...line.matchAll(/(?:^|,)("(?:[^"]|"")*"|[^,]*)/gu)].map(match => match[1].replace(/^"|"$/gu, '').replace(/""/gu, '"'))
if (option('--ecdict')) {
  const text = readFileSync(option('--ecdict'), 'utf8')
  if (createHash('sha256').update(text).digest('hex') !== ECDICT_SHA256) throw new Error(`ecdict.csv is not the pinned file (sha256 ${ECDICT_SHA256})`)
  const wanted = new Set(words)
  for (const line of text.split('\n')) {
    const comma = line.indexOf(',')
    const word = line.slice(0, comma)
    if (!wanted.has(word)) continue
    const phonetic = line.slice(comma + 1).match(/^"([^"]*)"|^([^,]*)/u)
    const value = (phonetic?.[1] ?? phonetic?.[2] ?? '').split(',')[0].trim()
    if (value) ecdictPhonetic.set(word, value)
    const exchange = csvFields(line)[10]
    if (exchange) ecdictExchange.set(word, exchange)
  }
}
// 338 卷正文出现过的词（--corpus big-inv-338papers.json）：抽象名词的复数在卷子里真出现过的才留。
const corpusWords = new Set()
if (option('--corpus')) {
  for (const group of JSON.parse(readFileSync(option('--corpus'), 'utf8'))) {
    for (const token of (group.materialText ?? '').toLowerCase().match(/[a-z]+(?:-[a-z]+)*/gu) ?? []) corpusWords.add(token)
  }
}
const ABSTRACT_NOUN = /(?:ness|ity|tion|sion|ment|ance|ence|ism|hood|ship|dom|ing)$/u
// ECDICT 的旧式英音（ri:'sә:tʃә）换成通行写法（/riːˈsɜːtʃə/）：长音、双元音先换，剩下的 i/u 是短音。
// ECDICT 有的条目把 əʊ/aʊ 记成 əj/aj（low-cost ˈləjkɒst、year-round rajnd），先换回来。
function fromEcdict(phonetic) {
  let out = phonetic.replace(/ә/gu, 'ə').replace(/є/gu, 'e').replace(/ɚ/gu, 'ə').replace(/'/gu, 'ˈ').replace(/^\./u, 'ˌ').replace(/\./gu, 'ˌ')
    .replace(/ai/gu, 'aɪ').replace(/ei/gu, 'eɪ').replace(/au/gu, 'aʊ').replace(/ɔi/gu, 'ɔɪ').replace(/əu/gu, 'əʊ').replace(/([əa])j/gu, '$1ʊ')
    .replace(/iə/gu, 'ɪə').replace(/uə/gu, 'ʊə').replace(/ə:/gu, 'ɜː')
    .replace(/i:/gu, 'iː').replace(/u:/gu, 'uː').replace(/:/gu, 'ː').replace(/i(?!ː)/gu, 'ɪ').replace(/u(?!ː)/gu, 'ʊ').replace(/g/gu, 'ɡ')
    .replace(/(?<![eaɔoəʊ])ɪ$/u, 'i').replace(/(?<![eaɔoəʊ])ɪ(?=\s)/gu, 'i').replace(/ɔ(?![ːɪ])/gu, 'ɒ')
    // ECDICT 的另几种写法（entry-lint 的 ipaJunk 一类）：ɒː→ɔː（rainfall）、auː→aʊ（farmhouse）、(r) 去掉（caregiver）、ʊ(ː)→uː（renewable）、(ə)→ə。
    .replace(/ɒː/gu, 'ɔː').replace(/auː/gu, 'aʊ').replace(/\(r\)/gu, '').replace(/ʊ\(ː\)/gu, 'uː').replace(/\(ː\)/gu, 'ː').replace(/\(ə\)/gu, 'ə')
  let primary = 0
  return `/${out.replace(/ˈ/gu, mark => (primary++ ? 'ˌ' : mark))}/`
}
// 合成词底层词典没读音：按部件词条拼。连字符的（far-reaching）前次重音、后主重音，连写的（parkland）重音在前、后部件不标。
function compoundIpa(word, row) {
  if (row.kind !== 'compound' || !row.parts) return null
  const parts = row.parts.map(([, , id]) => id && hasEntry(id) ? readEntry(id) : null)
  // 部件就是词条原形才拼（far-reaching 的 reaching 不是 reach 的读音）。
  if (parts.some((part, at) => !part?.ipa?.uk || !part?.ipa?.us || part.headword !== row.parts[at][0])) return null
  const bare = ipa => ipa.replace(/^\/|\/$/gu, '').replace(/\(r\)$/u, '').replace(/[ˈˌ]/gu, '')
  const build = accent => {
    const [first, ...rest] = parts.map(part => bare(part.ipa[accent]))
    return word.includes('-') ? `/ˌ${first} ˈ${rest.join(' ')}/` : `/ˈ${first}${rest.join('')}/`
  }
  return { uk: build('uk'), us: build('us') }
}
// 词根读音 + 不移重音的后缀（-ly/-ness/-ment/-ful/-less）、un-：按词根词条的《牛津》读音拼，和词典里其他词一个写法。
const SUFFIX_IPA = { ly: 'li', ness: 'nəs', ment: 'mənt', ful: 'fəl', less: 'ləs', er: ['ə', 'ər'] }
function composedIpa(row) {
  if (!row.base || !row.parts) return null
  const parts = row.parts
  const at = parts.findIndex(([, kind]) => kind === 'base')
  const prefixes = parts.slice(0, at)
  const suffixes = parts.slice(at + 1)
  if (prefixes.some(([text]) => text !== 'un') || prefixes.length > 1 || !suffixes.length && !prefixes.length) return null
  if (suffixes.some(([text]) => !SUFFIX_IPA[text])) return null
  // necessary → necessarily 重音后移（/ˌnesəˈserəli/），不拼。
  if (/ary$/u.test(parts[at][0]) && suffixes.some(([text]) => text === 'ly')) return null
  if (!hasEntry(row.base)) return null
  const base = readEntry(row.base)
  const spelled = parts[at][0]
  const build = (ipa, uk) => {
    if (!ipa) return null
    const linkingR = /\(r\)$/u.test(ipa.replace(/\/$/u, ''))
    let out = ipa.replace(/^\/|\/$/gu, '').replace(/\(r\)$/u, '')
    let spelling = spelled
    for (const [text] of suffixes) {
      const add = Array.isArray(SUFFIX_IPA[text]) ? SUFFIX_IPA[text][uk ? 0 : 1] : SUFFIX_IPA[text]
      // gentle → gently、full → fully、natural → naturally：词根末尾的 l 就是 -ly 的 l；careful → carefully 的成音节 l 前补 ə。
      if (text === 'ly' && /l$/u.test(out)) out = /[^aeiouəɪʊː]l$/u.test(out) && !/(?:le|ll)$/u.test(spelling) ? `${out.slice(0, -1)}əli` : `${out}i`
      else if (/i$/u.test(out) && spelling.endsWith('y')) out = `${out.slice(0, -1)}ɪ${add}`
      else out = `${out}${linkingR && out === ipa.replace(/^\/|\/$/gu, '').replace(/\(r\)$/u, '') && /^[əɪ]/u.test(add) ? 'r' : ''}${add}`
      spelling += text
    }
    if (!/[ˈˌ]/u.test(out)) out = `ˈ${out}`
    if (prefixes.length) out = `ˌʌn${out}`
    return `/${out}/`
  }
  const uk = build(base.ipa?.uk, true)
  const us = build(base.ipa?.us, false)
  return uk && us ? { uk, us } : null
}
const breakdownFile = path.join(dataDir, 'word-breakdowns.json')
const strayFile = path.join(dataDir, 'stray-glosses.json')
const breakdowns = JSON.parse(readFileSync(breakdownFile, 'utf8'))
const strays = JSON.parse(readFileSync(strayFile, 'utf8'))

const POS = { noun: 'n.', verb: 'v.', adj: 'adj.', adv: 'adv.', prep: 'prep.', pron: 'pron.', conj: 'conj.', num: 'num.', det: 'det.', intj: 'int.' }
const POS_LABEL = { 'n.': '名词', 'v.': '动词', 'adj.': '形容词', 'adv.': '副词' }
const OLD = /旧义|古|废|罕用|方言/u
const BAD_FORM_TAGS = new Set(['lemma', 'archaic', 'obsolete', 'dialectal', 'colloquial', 'misspelling', 'nonstandard', 'error', 'rare', 'alternative'])
// Wiktionary 记音改成词典里通行的写法（《牛津高阶》式）：去音节点、连字弧、送气/成音节/非音节符号和可省音（括号），
// ɹ→r、ɛ→e、ɛː→eə；美音常省的长音号补上（skul→skuːl、dɪˈstrɪbjut→dɪˈstrɪbjuːt）；第二个主重音改次重音。
const CONSONANT = 'bdðfɡghjklmnŋprsʃtθvwzʒ'
const ipaStyle = (ipa, uk) => {
  if (!ipa) return null
  let out = ipa.replace(/[.]/gu, '').replace(/\u0361/gu, '').replace(/[ʰ\u0329\u032F\u0325\u0303]/gu, '').replace(/\([^)]*\)/gu, '')
    .replace(/ɹ/gu, 'r').replace(/ɫ/gu, 'l').replace(/ɚ/gu, 'ər').replace(/ɝ/gu, 'ɜːr').replace(/ɛː/gu, 'eə').replace(/ɛ/gu, 'e').replace(/g/gu, 'ɡ')
  const beforeConsonant = new RegExp(`([iu])(?=[ˈˌ]?[${CONSONANT}])`, 'gu')
  out = out.replace(beforeConsonant, '$1ː').replace(/ɑ(?!ː)/gu, 'ɑː').replace(/ɜ(?!ː)/gu, 'ɜː').replace(/ɔ(?![ːɪ])/gu, uk ? 'ɒ' : 'ɔː')
  let primary = 0
  out = out.replace(/ˈ/gu, mark => (primary++ ? 'ˌ' : mark))
  return out
}

const groupsOf = db.prepare('SELECT g.entry_id, g.pos_group_index AS g, g.pos FROM pos_groups g JOIN entries e USING (entry_id) WHERE e.headword = ? AND e.normalized_headword = e.headword ORDER BY e.entry_id, g.pos_group_index')
const sensesOf = db.prepare('SELECT meaning_index AS m, priority, short_gloss AS zh FROM senses WHERE entry_id = ? AND pos_group_index = ? AND short_gloss IS NOT NULL ORDER BY meaning_index')
const ipasOf = db.prepare('SELECT ipa, tags_json FROM pronunciations WHERE entry_id = ? AND pos_group_index = ? AND ipa IS NOT NULL ORDER BY pronunciation_index')
const formsOf = db.prepare('SELECT form_text AS form, tags_json FROM forms WHERE entry_id = ? AND pos_group_index = ?')

function ipaPair(rows) {
  const tagged = tag => rows.find(row => JSON.parse(row.tags_json).some(t => t === tag || (tag === 'UK' && /Received|British/u.test(t)) || (tag === 'US' && /General-American|American/u.test(t))))
  const plain = rows.find(row => JSON.parse(row.tags_json).length === 0) ?? rows[0]
  const uk = ipaStyle((tagged('UK') ?? plain)?.ipa, true)
  const us = ipaStyle((tagged('US') ?? plain)?.ipa, false)
  // 只留英语常用音标；带别的符号的（ʈ、ɾ、ʔ 这类方言或转写）当没有。
  const plainIpa = ipa => ipa && /^\/[ˈˌːəæɑɒɔʊʌɪeiouaɜbdðfɡhjklmnŋprsʃtθvwzʒ ]+\/$/u.test(ipa) ? ipa : null
  const ukOk = plainIpa(uk)
  const usOk = plainIpa(us)
  return ukOk || usOk ? { uk: ukOk ?? usOk, us: usOk ?? ukOk } : null
}

// 编号被带空格的短语占用时（warm up 用了 w:warm-up），连字符的词另起一个：w:warm-up-word。
const idOf = word => scopeByWord.get(word)?.entryId ?? `w:${word}`

function buildEntry(word) {
  // 拆词表外的词（补漏批）：row 来自 scope——现场拆的拆法、侧表词（kind gloss，只释义）、不规则派生（parts null，只记真实词源）。
  const row = breakdowns.words[word] ?? scopeRows.get(word)
  if (!row) return { skip: '拆词表里没有' }
  const entryId = idOf(word)
  if (hasEntry(entryId)) return { skip: '已有词条' }
  const groups = groupsOf.all(word).filter(group => POS[group.pos])
  const picked = []
  for (const group of groups) {
    const all = sensesOf.all(group.entry_id, group.g).filter(sense => !OLD.test(sense.zh))
    picked.push(...all.map(sense => ({ ...sense, group })))
  }
  // 词性组排序（规划线程 12-18）：按 338 卷里实际用法多的排前（真题够 3 次看真题，否则看全部）；
  // 拿不准（没数、或最多的不到六成）时副词、名词排在形容词前面，课标词根（contribute ← contribution）动词在前，再按 core 多少。
  const usage = posUsage[word] ?? {}
  const total = counts => Object.values(counts ?? {}).reduce((sum, n) => sum + n, 0)
  const counts = total(usage.real) >= 3 ? usage.real : total(usage.all) >= 3 ? usage.all : {}
  const top = Math.max(0, ...Object.values(counts))
  const sure = top > 0 && top / total(counts) >= 0.6
  const DEFAULT_RANK = { adv: 0, noun: 0, verb: 1, adj: 2 }
  const coreCount = group => picked.filter(sense => sense.group === group && sense.priority === 'core').length
  const byDefault = (a, b) => (row.kind === 'rootOf' ? (b.pos === 'verb') - (a.pos === 'verb') : 0)
    || (DEFAULT_RANK[a.pos] ?? 3) - (DEFAULT_RANK[b.pos] ?? 3) || coreCount(b) - coreCount(a)
  const byUsage = (a, b) => (counts[b.pos] ?? 0) - (counts[a.pos] ?? 0) || byDefault(a, b)
  const order = new Map([...groups].sort(sure ? byUsage : byDefault).map((group, at) => [group, at]))
  picked.sort((a, b) => order.get(a.group) - order.get(b.group) || a.m - b.m)
  groups.sort((a, b) => order.get(a) - order.get(b))
  let senses = picked.filter(sense => sense.priority === 'core')
  if (!senses.length) senses = picked.filter(sense => sense.priority === 'common')
  const seen = new Set()
  senses = senses.filter(sense => { const key = `${POS[sense.group.pos]}|${sense.zh}`; if (seen.has(key)) return false; seen.add(key); return true })
  if (glossSource[word]) {
    senses = glossSource[word].map(item => ({ zh: item.zh, priority: 'core',
      group: groups.find(group => POS[group.pos] === item.pos) ?? { pos: Object.keys(POS).find(key => POS[key] === item.pos), missing: true } }))
  }
  // 侧表里写好、盲审过的原文义直接用（规划 12-19：连字符那批升完从侧表撤掉）。
  const side = strays.words[word]?.status === 'active' ? strays.words[word] : null
  if (side) {
    senses = side.senses.map(item => ({ zh: item.zh, priority: 'core',
      group: groups.find(group => POS[group.pos] === item.pos) ?? { pos: Object.keys(POS).find(key => POS[key] === item.pos), missing: true } }))
  }
  // 释义改写（promotion-gloss-edits.json，在 ECDICT 补源和侧表替换之后改）：to 为 null 删掉；add 补底层词典 core 漏的常用义（naturally 当然）。
  for (const edit of glossEdits[word] ?? []) {
    if (edit.add) {
      const group = groups.find(item => POS[item.pos] === edit.add.pos) ?? { pos: Object.keys(POS).find(key => POS[key] === edit.add.pos), missing: true }
      const sense = { zh: edit.add.zh, group, priority: 'core' }
      // at：front / end / after:原释义（overnight 的「一夜之间」排在副词「过夜」后）。
      const after = edit.add.at.startsWith('after:') ? senses.findIndex(item => item.zh === edit.add.at.slice(6)) : -1
      if (edit.add.at.startsWith('after:') && after < 0) throw new Error(`${word}: 补义项找不到「${edit.add.at.slice(6)}」`)
      if (edit.add.at === 'front') senses.unshift(sense)
      else if (after >= 0) senses.splice(after + 1, 0, sense)
      else senses.push(sense)
      continue
    }
    const at = senses.findIndex(sense => sense.zh === edit.from)
    if (at < 0) throw new Error(`${word}: 释义改写对不上原文「${edit.from}」`)
    if (edit.to === null) senses.splice(at, 1)
    else senses[at] = { ...senses[at], zh: edit.to }
  }
  if (!senses.length) return { skip: '底层词典没有常用义' }

  // 读音：能按词根拼的先拼；否则按词性组取底层词典，同音的并成一个。
  const pronunciations = []
  const fixed = ipaOverrides[word]
  const composed = fixed ? null : composedIpa(row)
  if (fixed) pronunciations.push({ pronunciationId: `${entryId}#p-main`, ipa: { uk: fixed.uk, us: fixed.us }, ipaSource: '人工核定（《牛津高阶》记音）', audio: { uk: null, us: null } })
  if (composed) pronunciations.push({ pronunciationId: `${entryId}#p-main`, ipa: composed, ipaSource: '词根读音拼合（《牛津高阶》记音）', audio: { uk: null, us: null } })
  const pronunciationOfGroup = new Map()
  for (const group of composed || fixed ? [] : groups) {
    if (!senses.some(sense => sense.group === group)) continue
    // 这一词性组底层词典没读音（consult 动词）：用 ECDICT 的，不借别的词性（重音可能不同）。
    const fallback = ecdictPhonetic.has(word) ? fromEcdict(ecdictPhonetic.get(word)) : null
    const ipa = ipaPair(ipasOf.all(group.entry_id, group.g)) ?? (fallback ? { uk: fallback, us: fallback, ecdict: true } : null)
    if (!ipa) continue
    const same = pronunciations.find(p => p.ipa.uk === ipa.uk && p.ipa.us === ipa.us)
    if (same) { pronunciationOfGroup.set(group, same.pronunciationId); continue }
    const pos = POS[group.pos]
    const id = pronunciations.length === 0 ? `${entryId}#p-main` : `${entryId}#p-${group.pos}`
    if (pronunciations.some(p => p.pronunciationId === id)) { pronunciationOfGroup.set(group, id); continue }
    pronunciations.push({ pronunciationId: id, ipa: { uk: ipa.uk, us: ipa.us }, ipaSource: '离线词典', audio: { uk: null, us: null },
      ...ipa.ecdict ? { needsCheck: ['us'] } : {}, _pos: pos })
    pronunciationOfGroup.set(group, id)
  }
  if (pronunciations.length > 1) {
    for (const p of pronunciations) {
      const labels = [...new Set(senses.filter(sense => pronunciationOfGroup.get(sense.group) === p.pronunciationId).map(sense => POS_LABEL[POS[sense.group.pos]] ?? POS[sense.group.pos]))]
      p.label = labels.join('、')
    }
  }
  for (const p of pronunciations) delete p._pos
  const fromParts = pronunciations.length ? null : compoundIpa(word, row)
  if (fromParts) pronunciations.push({ pronunciationId: `${entryId}#p-main`, ipa: fromParts, ipaSource: '词根读音拼合（《牛津高阶》记音）', audio: { uk: null, us: null } })
  if (!pronunciations.length && ecdictPhonetic.has(word)) {
    const uk = fromEcdict(ecdictPhonetic.get(word))
    pronunciations.push({ pronunciationId: `${entryId}#p-main`, ipa: { uk, us: uk }, ipaSource: '离线词典', audio: { uk: null, us: null }, needsCheck: ['us'] })
  }
  for (const p of fixed ? [] : pronunciations) {
    // 全量自查（规划线程 12-18）：英音里的美式 oʊ、美音里的英式 əʊ/ɒ（ECDICT 只有英音时两边同一个）换过来；
    // 主重音前有两个以上音节、开头不是 ə 的补次重音（dɪsəˈɡriː → ˌdɪsəˈɡriː，同《牛津高阶》）。
    // 英音不卷舌：只有美音记音时（Wiktionary 没分英美）元音后、辅音前或词尾的 r 去掉（ɒr → ɔː）。
    const nonRhotic = ipa => ipa.replace(/ɒr(?=[^aeiouæɑɒɔʊʌɪəɜːj/]|\/)/gu, 'ɔː').replace(/(ə|ɜː|ɑː|ɔː|aɪə|ɪə|eə|ʊə)r(?=[^aeiouæɑɒɔʊʌɪəɜːj/ˈˌ]|[ˈˌ][^aeiouæɑɒɔʊʌɪəɜː]|\/)/gu, '$1')
    const secondary = ipa => { const body = ipa.replace(/^\/|\/$/gu, ''); const head = body.split('ˈ')[0]
      return !/[ˈˌ]/u.test(head) && body.includes('ˈ') && (head.match(/[aeiouæɑɒɔʊʌɪəɜ]+/gu) ?? []).length >= 2 && !/^[^aeiouæɑɒɔʊʌɪəɜ]*ə/u.test(head) ? `/ˌ${body}/` : ipa }
    p.ipa = { uk: p.ipa.uk && secondary(nonRhotic(p.ipa.uk.replace(/oʊ/gu, 'əʊ'))), us: p.ipa.us && secondary(p.ipa.us.replace(/əʊ/gu, 'oʊ').replace(/ɒː?/gu, 'ɑː')) }
  }
  // 写法统一成全词典那一套（人工核定的也过一遍）。
  for (const p of pronunciations) p.ipa = { uk: houseIpa(p.ipa.uk, 'uk', word), us: houseIpa(p.ipa.us, 'us', word) }
  const mainPronunciation = pronunciations[0]?.pronunciationId ?? null

  const forms = new Map()
  for (const group of groups) {
    if (!senses.some(sense => sense.group === group)) continue
    for (const { form, tags_json: tagsJson } of formsOf.all(group.entry_id, group.g)) {
      const tags = JSON.parse(tagsJson)
      if (form === word || tags.some(tag => BAD_FORM_TAGS.has(tag)) || !/^[a-z][a-z-]*$/u.test(form) || (word.endsWith('ly') && /li(?:er|est)$/u.test(form)) || /(?:eth|est)$/u.test(form) && group.pos === 'verb') continue
      // badly 的 worse/worst、greatly 的 greater：别的词条的词头、而且是比较级的，不收（worse 由 w:worse 独占）。
      if (tags.some(tag => tag === 'comparative' || tag === 'superlative') && hasEntry(`w:${form}`)) continue
      if (tags.some(tag => tag === 'comparative' || tag === 'superlative') && !form.startsWith(word.replace(/y$/u, ''))) continue
      // beloveder、worthlesser：-ed/-less/-ful/-ing 形容词不出 -er/-est（ECDICT 机械给的）。
      if (tags.some(tag => tag === 'comparative' || tag === 'superlative') && /(?:ed|less|ful|ing)$/u.test(word)) continue
      // friendlinesses、awarenesses、clothings：抽象名词和 -ing 名词的复数只留 338 卷里真出现过的（规划线程 12-18；ECDICT 机械地都给复数，不认）。
      if (group.pos === 'noun' && tags.includes('plural') && ABSTRACT_NOUN.test(word) && !corpusWords.has(form)) continue
      const known = forms.get(form)
      const kept = tags.filter(tag => !['singular', 'first-person', 'second-person'].includes(tag))
      forms.set(form, { form, tags: known ? [...new Set([...known.tags, ...kept])] : kept })
    }
  }

  // 底层词典没有这个词、或没有释义写的这个词性（释义来自 promotion-gloss-source）：词形取 ECDICT 的 exchange（s 复数、p/d 过去式/分词、i -ing、3 三单）。
  const missingPos = new Set(senses.filter(sense => sense.group.missing).map(sense => POS[sense.group.pos]))
  if (missingPos.size && glossSource[word]) {
    const TAGS = { s: ['plural'], p: ['past'], d: ['participle', 'past'], i: ['participle', 'present'], 3: ['present', 'third-person'] }
    for (const item of (ecdictExchange.get(word) ?? '').split('/')) {
      const [kind, form] = item.split(':')
      if (!TAGS[kind] || !form || form === word || !/^[a-z][a-z-]*$/u.test(form)) continue
      if (!missingPos.has(kind === 's' ? 'n.' : 'v.')) continue
      if (kind === 's' && ABSTRACT_NOUN.test(word) && !corpusWords.has(form)) continue
      const known = forms.get(form)
      forms.set(form, { form, tags: known ? [...new Set([...known.tags, ...TAGS[kind]])] : TAGS[kind] })
    }
  }

  for (const { form, tags } of scopeByWord.get(word)?.forms ?? []) forms.set(form, { form, tags: [...new Set([...forms.get(form)?.tags ?? [], ...tags])] })
  for (const form of scopeByWord.get(word)?.dropForms ?? []) forms.delete(form)

  // 构词行（词条页标题下）：链到的词条要在，链接带词头；部件缺词条的合成词不出这一行（同拆词卡）。
  const link = id => id && hasEntry(id) ? { entryId: id, headword: readEntry(id).headword } : null
  const compoundParts = row.kind === 'compound' && row.parts?.every(([, , id]) => link(id)) ? row.parts : null
  const morphology = row.kind === 'rootOf' ? (link(row.related) ? { kind: 'rootOf', related: link(row.related) } : null)
    : compoundParts ? { kind: 'compound', parts: compoundParts.map(([text, , id]) => ({ text, kind: 'part', entryId: id })),
      ...link(row.phrase) ? { phrase: link(row.phrase) } : {} }
      : row.kind !== 'compound' && row.parts && link(row.base) ? { kind: 'derivation',
        parts: row.parts.map(([text, kind]) => ({ text, kind, ...kind === 'base' ? { entryId: row.base } : {} })) } : null
  const indexTier = row.kind === 'rootOf' ? null : scopeByWord.get(word)?.tier ? scopeByWord.get(word).tier : classify(word).coverage === 'offList' || scopeByWord.get(word)?.offSyllabus ? 'offSyllabus' : row.kind === 'compound' ? 'compound' : row.parts || (row.kind === 'derivation' && row.base) ? 'derived' : 'opaque'
  // 部件不全的合成词、词根不在的派生词：照常进索引，只是不显示构词行。
  const entry = {
    entryId, headword: word, kind: 'word', lists: [],
    ...row.kind === 'rootOf' ? { curriculumRoot: true } : { indexTier },
    // 不规则派生（explanation ← explain）没有字面拆法，只记真实词源。
    ...row.base && (row.parts || row.kind === 'derivation') && link(row.base) ? { derivedFrom: row.base } : {},
    ...morphology ? { morphology } : {},
    variants: scopeByWord.get(word)?.variants ?? [],
    ipa: pronunciations[0]?.ipa ?? { uk: null, us: null },
    audio: { uk: null, us: null },
    pronunciations,
    forms: [...forms.values()],
    counts: { gaokao: 0, mock: 0 },
    unassignedCounts: { gaokao: 0, mock: 0 },
    senses: senses.map((sense, at) => ({
      senseId: `${entryId}#s${at + 1}`, pos: POS[sense.group.pos], glossZh: sense.zh,
      pronunciationId: pronunciationOfGroup.get(sense.group) ?? mainPronunciation,
      origin: 'dictionary', counts: { gaokao: 0, mock: 0 }, folded: true, examples: [],
    })),
    droppedSenses: [],
    version: 1,
    updatedAt: today,
  }
  return { entry }
}

const report = { written: [], skipped: {} }
for (const word of words) {
  const { entry, skip } = buildEntry(word)
  if (skip) { (report.skipped[skip] ??= []).push(word); continue }
  report.written.push(word)
  // 共性检查（entry-lint.mjs）：读音乱码/截断、美音缺卷舌、怪比较级、同词性义项对没登记区别。先把整批查完，全过再写。
  const lint = [...lintPromotedEntry(entry, { senseOrder: sideFile('promotion-sense-order.json').words }), ...ipaProblems(entry, sideFile('ipa-accent-differences.json').words), ...sensePairProblems(entry, sideFile('promotion-sense-pairs.json'))]
  for (const problem of lint) (report.lint ??= []).push(`${word} ${problem.rule} ${problem.detail}`)
  built.set(entry.entryId, entry)
}
// 重跑时已提交的义项 id 不许换编号（promoted-sense-ids.json，规划 12-21）。
{
  const ledger = existsSync(path.join(import.meta.dirname, 'promoted-sense-ids.json')) ? sideFile('promoted-sense-ids.json').entries : {}
  const mine = Object.fromEntries([...built.keys()].filter(id => ledger[id]).map(id => [id, ledger[id]]))
  // 义项增补（promotion-sense-order 的 add）在 apply-entry-fixes 里补，这里只拦换了编号的（同一 id 词性变了）；缺的由 apply-entry-fixes 全量核。
  for (const problem of senseLedgerProblems([...built.values()], mine).filter(text => !text.endsWith('不见了'))) (report.lint ??= []).push(problem)
}
// 有一个词没过，整批都不写：词条、拆词表、侧表、同形词表都不动。
if (report.lint?.length) throw new Error(`共性检查没过，整批没写（补 promotion-ipa-overrides.json、promotion-sense-pairs.json 或修规则后重跑）：\n${report.lint.join('\n')}`)
if (!dryRun) {
  for (const [id, entry] of built) writeFileSync(entryFile(id), `${JSON.stringify(entry, null, 2)}\n`)
  const written = new Set(report.written)
  // 拆词表里是新词条词形的行（disposed、upgrading）一起撤：查词先命中词条的词形，这些行用不上了。
  const formsOfWritten = new Set(report.written.flatMap(word => {
    const { variants, forms } = readEntry(idOf(word))
    return [...variants, ...forms.map(({ form }) => form)]
  }))
  const taken = withdrawCovered(dataDir, [...written, ...formsOfWritten])
  report.formRows = taken.breakdowns.filter(word => !written.has(word))
  report.strayRemoved = taken.strays.length
  for (const word of formsOfWritten) written.add(word)
  // 升了词条的课标词根（rootOf）从人工看过的 rootOfListed 清单撤掉（verify-stray-word 对照它，同 12-16 那笔）。
  const rootListFile = path.join(rootDir, 'scripts/paper-dictionary/extra-entries/root-of-listed.txt')
  const rootLines = readFileSync(rootListFile, 'utf8').split('\n')
  const keptLines = rootLines.filter(line => !written.has(line.split(' ')[0]))
  report.rootOfListedRemoved = rootLines.length - keptLines.length
  if (report.rootOfListedRemoved) writeFileSync(rootListFile, keptLines.join('\n'))
  // 新出来的同形词（deepen 的 deepening 又是 w:deepening 的词头，disable 的 disabled 又是 w:disabled）：照 crowded、
  // disappointed 的做法进 shared-forms.json 的 forms，两边都作候选、判义时定（规划线程可改成 exclusive）。
  const matchEntries = readMatchEntries(rootDir)
  const sharedFile = path.join(dataDir, 'shared-forms.json')
  const shared = JSON.parse(readFileSync(sharedFile, 'utf8'))
  report.sharedForms = []
  for (const [form, ids] of findHomographs(matchEntries)) {
    if (['forms', 'exclusive', 'sole'].some(table => Object.hasOwn(shared[table] ?? {}, form))) continue
    const owner = scope.sharedForms?.[form] ?? 'both'
    if (owner === 'own') shared.exclusive[form] = ids
    else if (owner === 'both') shared.forms[form] = ids
    else (shared.sole ??= {})[form] = [owner]
    report.sharedForms.push(`${form}: ${owner === 'both' ? '' : `${owner} ← `}${ids.join(' ')}`)
  }
  // 两个词条共有、又都不是词头的词形（analyses）：scope.sharedForms 写明的才登记，没写的留给 verify-otter-sense-queue 报出来。
  for (const [form, ids] of findContestedForms(matchEntries)) {
    const owner = scope.sharedForms?.[form]
    if (!owner || ['forms', 'exclusive', 'sole', 'contested'].some(table => Object.hasOwn(shared[table] ?? {}, form))) continue
    if (owner === 'both') (shared.contested ??= {})[form] = ids
    else (shared.sole ??= {})[form] = [owner]
    report.sharedForms.push(`${form}: ${owner === 'both' ? '' : `${owner} ← `}${ids.join(' ')}`)
  }
  if (report.sharedForms.length) {
    for (const table of ['forms', 'exclusive', 'sole', 'contested']) shared[table] = Object.fromEntries(Object.entries(shared[table] ?? {}).sort(([a], [b]) => a.localeCompare(b)))
    writeFileSync(sharedFile, `${JSON.stringify(shared, null, 2)}\n`)
  }
}
console.log(JSON.stringify({ written: report.written.length, skipped: Object.fromEntries(Object.entries(report.skipped).map(([k, v]) => [k, v])), strayRemoved: report.strayRemoved ?? 0, formRows: report.formRows ?? [], rootOfListedRemoved: report.rootOfListedRemoved ?? 0, sharedForms: report.sharedForms ?? [] }, null, 1))
