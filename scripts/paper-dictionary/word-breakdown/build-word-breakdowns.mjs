#!/usr/bin/env node
// 离线生成拆词表 server/paper-dictionary/otter-data/word-breakdowns.json（BUB-518 拆词卡，派生词）。
//
//   bash scripts/fetch-paper-dictionary.sh                      # 建 data/paper-dictionary/eqb-dictionary.sqlite
//   curl -LO https://raw.githubusercontent.com/hugomailhot/MorphoLex-en/master/MorphoLEX_en.xlsx
//   python3 -I scripts/paper-dictionary/word-breakdown/morpholex-tsv.py MorphoLEX_en.xlsx morpholex.tsv
//   curl -LO https://raw.githubusercontent.com/skywind3000/ECDICT/master/ecdict.csv      # 只用词频和考试标签
//   node scripts/paper-dictionary/word-breakdown/build-word-breakdowns.mjs morpholex.tsv ecdict.csv
//
// 只收常见词：ECDICT 有考试标签（中考到 GRE 任一），或 BNC / 当代语料词频排名在 FREQUENCY_LIMIT 以内。
// 拆解还要过人工（预制时模型）判定 judgments.tsv：词	T（从部件看得出意思）或 O（看不出），只有判 T 的才给拆解。
// 新进候选没判过的只给释义；重跑后用 --pending 列出待判的词。
//
// 收哪些词：底层词典 eqb-dictionary.sqlite 的单词词头里，獭獭词典没有词条（w:、x:、变体、词形、短语写法都不算）、
// strayWord 分类器判成派生（derivation）、且有常用义（priority core/common，不含「旧义」「古」「废」）的词。
// 生产上没有 eqb-dictionary.sqlite（git 忽略、只在云端建），所以释义在这里预制进表，运行时只读这张表。
// 拆解只给「拼得回来」（segment.mjs）且和 MorphoLex-en 人工拆分一致的词；其余只给释义和「由 X 派生」。
// 输出排序固定，version 取内容哈希：同样的输入重跑逐字节一致。
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { STRAY_CLASSIFIER_VERSION, createStrayClassifier, knownWordForms, phraseWordForms } from '../../../shared/paper-dictionary/strayWord.mjs'
import { isSensitiveGloss } from './entry-lint.mjs'
import { readMatchEntries } from '../../../server/paper-dictionary/otterIndexer.mjs'
import { isStandardSearchForm } from '../../../server/paper-dictionary/store.mjs'
import { morpholexAgrees, nearestBase, parseMorpholex, segmentDerivation, verbRootForIon } from '../../../shared/paper-dictionary/segment.mjs'

export const WORD_BREAKDOWN_RULES = 'breakdown-1'
const rootDir = path.resolve(import.meta.dirname, '../../..')
const [morpholexFile, ecdictFile] = process.argv.slice(2).filter(arg => !arg.startsWith('--'))
const listPending = process.argv.includes('--pending')
// --add：已有的行一律不动，只补新成了派生词、合成词的（升词条后用：原形立了词条，超纲词表就撤掉它的派生词）。
const addOnly = process.argv.includes('--add')
if (!morpholexFile || !ecdictFile) throw new Error('usage: build-word-breakdowns.mjs morpholex.tsv ecdict.csv [--pending] [--add]')
const ECDICT_SHA256 = 'd1ecbdf9ee2b920afb6f430ca6b6bb9f559588cf0dff86e04bd255f9390843cc'
const FREQUENCY_LIMIT = 20000
const readJson = file => JSON.parse(readFileSync(path.join(rootDir, file), 'utf8'))
const sensitiveAllowed = readJson('scripts/paper-dictionary/word-breakdown/sensitive-senses.json').senses
const sha256 = data => createHash('sha256').update(data).digest('hex')

const morpholexText = readFileSync(morpholexFile, 'utf8')
const ecdictText = readFileSync(ecdictFile, 'utf8')
if (sha256(ecdictText) !== ECDICT_SHA256) throw new Error(`${ecdictFile} is not the pinned ECDICT (sha256 ${ECDICT_SHA256})`)
// 词 → 常见不常见。ECDICT 的列：word,phonetic,definition,translation,pos,collins,oxford,tag,bnc,frq,…；
// 前四列可能带引号和逗号，这里只要词头、tag、bnc、frq，从行尾数会被 detail 列打乱，所以老老实实解析引号。
const common = new Set()
for (const line of ecdictText.split('\n').slice(1)) {
  const fields = []
  let at = 0
  while (at <= line.length && fields.length < 10) {
    if (line[at] === '"') {
      let end = at + 1
      while (end < line.length && !(line[end] === '"' && line[end + 1] !== '"')) end += line[end] === '"' ? 2 : 1
      fields.push(line.slice(at + 1, end))
      at = end + 2
    } else {
      const end = line.indexOf(',', at)
      fields.push(line.slice(at, end < 0 ? line.length : end))
      at = end < 0 ? line.length + 1 : end + 1
    }
  }
  const [word, , , , , , , tag, bnc, frq] = fields
  const ranks = [Number(bnc), Number(frq)].filter(rank => rank > 0)
  if (word && (tag?.trim() || ranks.some(rank => rank <= FREQUENCY_LIMIT))) common.add(word.toLowerCase())
}
const judgments = new Map(readFileSync(path.join(import.meta.dirname, 'judgments.tsv'), 'utf8').split('\n')
  .filter(line => line && !line.startsWith('#')).map(line => line.split('\t')))
const pending = []
const morpholex = new Map(morpholexText.split('\n').filter(Boolean).map(line => line.split('\t')))
const dictionaryFile = path.join(rootDir, 'data/paper-dictionary/eqb-dictionary.sqlite')
const manifest = readJson('data/paper-dictionary/manifest.json')

const matchEntries = readMatchEntries(rootDir)
const known = knownWordForms(matchEntries, isStandardSearchForm)
const classify = createStrayClassifier({ known, lemmas: readJson('shared/paper-dictionary/data/ecdict-lemmas.json').lemmas })
const extra = readJson('server/paper-dictionary/otter-data/extra-entries.json')
// 查词本来就能查到的写法：词条的词头、变体、词形，短语写成一个词的形式，超纲词条。
const own = new Set([
  ...[...matchEntries.values()].flatMap(entry => [entry.headword, ...(entry.variants ?? []),
    ...(entry.forms ?? []).map(({ form }) => form)]).map(word => word.toLowerCase()),
  ...phraseWordForms(matchEntries, isStandardSearchForm).keys(),
  ...Object.values(extra.entries).map(entry => entry.headword.toLowerCase()),
])
const headwordOf = id => matchEntries.get(id)?.headword ?? null

const POS = { noun: 'n.', verb: 'v.', adj: 'adj.', adv: 'adv.', prep: 'prep.', pron: 'pron.', conj: 'conj.', num: 'num.' }
const OLD = /旧义|古旧|古义|古语|废弃|已废|过时/u
const db = new DatabaseSync(dictionaryFile, { readOnly: true })
const rows = db.prepare(`
  SELECT e.normalized_headword AS word, p.pos, p.pos_group_index AS g, s.meaning_index AS m, s.priority, s.short_gloss AS zh
  FROM entries e JOIN pos_groups p ON p.entry_id = e.entry_id
  JOIN senses s ON s.entry_id = e.entry_id AND s.pos_group_index = p.pos_group_index
  WHERE e.headword = e.normalized_headword AND s.priority IN ('core', 'common') AND s.short_gloss IS NOT NULL
  ORDER BY e.normalized_headword, s.priority = 'common', p.pos_group_index, s.meaning_index`).all()

// 每个词：core 在前、common 在后（同级按词性组、义项序），每个词性最多两条，一共最多三条。紧凑卡截前两条，留的是最常用的。
const glosses = new Map()
for (const row of rows) {
  if (!/^[a-z]+(?:-[a-z]+)?$/u.test(row.word) || row.word.length < 5 || OLD.test(row.zh) || !POS[row.pos]) continue
  if (!common.has(row.word)) continue
  if (own.has(row.word)) continue
  // 涉及性、毒品的俚语义不收；要留的写进 sensitive-senses.json（entry-lint.mjs 会查）。
  if (isSensitiveGloss(row.zh) && !sensitiveAllowed[`breakdown:${row.word}`]) continue
  const list = glosses.get(row.word) ?? []
  const pos = POS[row.pos]
  if (list.length >= 3 || list.filter(item => item.pos === pos).length >= 2 || list.some(item => item.zh === row.zh)) continue
  list.push({ pos, zh: row.zh })
  glosses.set(row.word, list)
}

const INFLECTED = /(?:s|ed|ing)$/u
const INFLECTION_GLOSS = /第三人称|现在分词|过去分词|过去式|复数形式|的复数|单数/u
const uninflect = word => [word.replace(/ies$/u, 'y'), word.replace(/e?s$/u, ''), word.replace(/s$/u, ''), word.replace(/ed$/u, ''),
  word.replace(/d$/u, ''), word.replace(/ing$/u, ''), word.replace(/ing$/u, 'e')].find(form => form !== word && glosses.has(form)) ?? word
// 拼得回来、MorphoLex 也同意，但意思从部件推不出来的词（抽样发现一个加一个）。只出释义。
const NOT_TRANSPARENT = new Set(['diversion', 'medallion', 'undermining', 'undermine', 'intercourse'])
// 课标词的词头或变体本身（不认屈折形：grown-up 不拆成 grow + up）。
const exactKnown = form => {
  const id = known.get(form)
  const entry = id && matchEntries.get(id)
  return entry && [entry.headword, ...(entry.variants ?? [])].some(spelling => spelling.toLowerCase() === form) ? id : null
}
const morpholexRoots = form => {
  const segm = morpholex.get(form)
  return segm ? [...segm.matchAll(/\(([a-z]+)\)/gu)].map(match => match[1]) : [form]
}
// 合成词拆成两三个课标词（breakthrough → break + through、well-known → well + known）。带连字符的每段都要是课标词；
// 不带的只拆两半，两半都是课标词头，且 MorphoLex 也把它记成这两个词根（carpet、passion 这种拼巧了的不拆）。
// 两部分连起来正好是短语词条（break through）就挂上，卡片上先指短语。
function splitCompound(word) {
  const phraseOf = pieces => known.phraseForms.spaced.get(pieces.join(' ')) ?? null
  if (word.includes('-')) {
    const pieces = word.split('-')
    // 带连字符的段可以是屈折形（well-known 的 known 挂 know），段文字照原样显示。
    const ids = pieces.map(piece => exactKnown(piece) ?? known.get(piece) ?? null)
    return ids.every(Boolean) ? { parts: pieces.map((piece, at) => [piece, ids[at]]), phrase: phraseOf(pieces) } : null
  }
  const segm = morpholex.get(word)
  if (!segm) return null
  const roots = morpholexRoots(word)
  for (let at = 3; at <= word.length - 3; at++) {
    const pieces = [word.slice(0, at), word.slice(at)]
    const ids = pieces.map(exactKnown)
    if (!ids.every(Boolean)) continue
    if ([...morpholexRoots(pieces[0]), ...morpholexRoots(pieces[1])].join(' ') !== roots.join(' ')) continue
    return { parts: pieces.map((piece, index) => [piece, ids[index]]), phrase: phraseOf(pieces) }
  }
  return null
}
const PARTICLES = new Set(['up', 'down', 'in', 'out', 'on', 'off', 'over', 'under', 'by', 'away', 'back', 'about', 'through'])
const words = {}
const tally = { rootOf: 0, judgedOpaque: 0, candidates: glosses.size, compound: 0, compoundParts: 0, derivation: 0, parts: 0, unsegmented: 0, notInMorpholex: 0, disagree: 0 }
for (const [word, senses] of [...glosses].sort(([a], [b]) => a.localeCompare(b))) {
  const result = classify(word)
  // 课标只收了派生词、原形反而没收的词（contribute ← contribution、propose ← proposal）：只给释义 + 「相关词」链接，
  // 不拆（规划线程 12-16：不进 extra-entries，那边的口径是超纲）。屈折形不单收，运行时退回原形。
  if (result.kind === 'rootOfListed' && result.lemma === word && headwordOf(result.base)) {
    tally.rootOf++
    words[word] = { kind: 'rootOf', related: result.base, senses }
    continue
  }
  // 屈折形（rebuilds、re-cites）不单收：运行时先还原成原形再查表。
  // -ing、-ed 形有名词、形容词义的照收（misunderstanding 误解），只有动词义的不收。
  if ((result.kind !== 'derivation' && result.kind !== 'compound') || !result.base) continue
  const inflected = INFLECTED.test(word) && uninflect(word) !== word
  if (inflected && (word.endsWith('s') || !senses.some(sense => sense.pos === 'n.' || sense.pos === 'adj.'))) continue
  if (senses.every(sense => INFLECTION_GLOSS.test(sense.zh))) continue
  if (result.kind === 'compound') {
    tally.compound++
    let joined = NOT_TRANSPARENT.has(word) ? null : splitCompound(word)
    if (joined && judgments.get(word) !== 'T') {
      if (!judgments.has(word)) pending.push(`${word}\t${joined.parts.map(([text]) => text).join(' + ')}\t${senses.map(sense => sense.zh).join(' / ')}`)
      joined = null
    }
    if (joined) tally.compoundParts++
    words[word] = joined ? { kind: 'compound', parts: joined.parts.map(([text, id]) => [text, 'part', id]),
      ...(joined.phrase ? { phrase: joined.phrase } : {}), senses } : { senses }
    continue
  }
  const baseHeadword = headwordOf(result.base)
  if (!baseHeadword) continue
  tally.derivation++
  const morpholexSuffixes = morpholex.has(word) ? parseMorpholex(morpholex.get(word)).suffixes : []
  // 词性先于 MorphoLex（它把 fully 记成 full + y）：只有副词义的末尾按 -ly，有形容词义的按 -y。
  const adverb = senses.every(sense => sense.pos === 'adv.')
  const prefer = candidate => candidate.suffixes.filter(suffix => morpholexSuffixes.includes(suffix)).length
    + (candidate.suffixes.at(-1) === (adverb ? 'ly' : 'y') ? 10 : 0)
  const first = NOT_TRANSPARENT.has(word) ? null : segmentDerivation(word, baseHeadword.toLowerCase(), prefer)
  const isKnownSpelling = form => {
    const id = known.get(form)
    const entry = id && matchEntries.get(id)
    return entry && [entry.headword, ...(entry.variants ?? [])].some(spelling => spelling.toLowerCase() === form) ? form : null
  }
  // MorphoLex 不同意动词词根的拆法时（motivation 它记成 motive + ate + ion）照旧拆，不至于连拆解都丢了。
  const ionVerb = first && verbRootForIon(word, isKnownSpelling, prefer)
  const segmented = first && (ionVerb && morpholexAgrees({ word, ...ionVerb }, morpholex) !== false
    ? ionVerb : nearestBase(word, first, isKnownSpelling, prefer))
  let parts = null
  let baseId = result.base
  if (!segmented) tally.unsegmented++
  else {
    // 带连字符的前缀 + 课标词本身（re-engineer、self-satisfaction）一眼就透明，MorphoLex 里没有也收。
    // in- 带连字符时多是介词「在……里」（in-flight、in-lamb），不是「不」，不走这条。
    // 后半是小品词的（over-under）是两个词合成，不是前缀。
    const plainHyphen = segmented.prefixes.length === 1 && !segmented.suffixes.length && !/^i[nmlr]$/u.test(segmented.prefixes[0])
      && !PARTICLES.has(segmented.base)
      && word === `${segmented.prefixes[0]}-${segmented.base}`
    const agrees = plainHyphen || morpholexAgrees({ word, ...segmented }, morpholex)
    if (agrees === null) tally.notInMorpholex++
    else if (!agrees) tally.disagree++
    else if (judgments.get(word) !== 'T') {
      if (!judgments.has(word)) {
        pending.push(`${word}\t${[...segmented.prefixes.map(text => `${text}-`), segmented.base, ...segmented.suffixes.map(text => `-${text}`)].join(' + ')}\t${senses.map(sense => sense.zh).join(' / ')}`)
      }
      tally.judgedOpaque += judgments.get(word) === 'O' ? 1 : 0
    } else {
      tally.parts++
      baseId = known.get(segmented.base) ?? result.base
      parts = [
        ...segmented.prefixes.map(text => [text, 'prefix']),
        [segmented.base, 'base'],
        ...segmented.suffixes.map(text => [text, 'suffix']),
      ]
    }
  }
  // 拆不出可信拆法的只给释义，不说「由 X 派生」（petty 不是 pet 派生的）。
  words[word] = parts ? { base: baseId, parts, senses } : { senses }
}

const added = []
if (addOnly) {
  const before = readJson('server/paper-dictionary/otter-data/word-breakdowns.json').words
  added.push(...Object.keys(words).filter(word => !Object.hasOwn(before, word)))
  const merged = Object.entries({ ...words, ...before }).sort(([a], [b]) => a.localeCompare(b))
  for (const word of Object.keys(words)) delete words[word]
  Object.assign(words, Object.fromEntries(merged))
  console.log(`added ${added.length}: ${added.join(' ')}`)
}
const body = JSON.stringify(words)
const output = {
  version: `${WORD_BREAKDOWN_RULES}-${sha256(body).slice(0, 12)}`,
  note: '拆词卡（BUB-518）：獭獭词典没有词条的派生词、合成词。派生：base 是课标词条，parts 只给拼得回来且和 MorphoLex-en 一致的拆法；'
    + '合成（kind compound）：parts 是 [词, "part", 词条]，phrase 是连起来正好对上的短语词条；'
    + 'senses 取自 eqb-dictionary.sqlite 的常用义（不含旧义）。由 scripts/paper-dictionary/word-breakdown/build-word-breakdowns.mjs 生成，别手改。',
  inputs: {
    dictionary: manifest.dictionary_version,
    dictionaryLicense: manifest.license,
    strayClassifier: STRAY_CLASSIFIER_VERSION,
    morpholexTsvSha256: sha256(morpholexText),
  },
  words,
}
writeFileSync(path.join(rootDir, 'server/paper-dictionary/otter-data/word-breakdowns.json'), `${JSON.stringify(output, null, 0)}\n`)
if (listPending) writeFileSync(path.join(import.meta.dirname, 'pending.tsv'), `${pending.join('\n')}\n`)
console.log(JSON.stringify({ ...tally, pending: pending.length, words: Object.keys(words).length, bytes: body.length }))
