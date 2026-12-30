// 升成正式词条（entry.indexTier）的派生/合成词的共性检查（BUB-518，Owner 12-20「共性多加修补，不要只改个别词」）。
// 生成器写词条前用它拦，verify-word-breakdown 对已提交的全部 indexTier 词条再查一遍，防回归。
// 每条规则对应一类出过的错：
//   ipaJunk      ECDICT 记音的乱码：(?@)、(r)、(ː)、ɒː、əj、auː、ːː（cross-country、notably、newborn）
//   ipaTruncated 记音只剩前半截（mispronunciation /ˈmɪsprə/、filmmaker /ˈfɪlm/）
//   usRhotic     美音该卷舌没卷：拼写里元音后的 r（不接元音字母）比美音记音里的 r 多（overcharge、time-honored），或 ɜː 后面没有 r（preservative）
//   ipaMissing   单词词条没有音标，或只有一边（decision-making、follow-up 等 79 个曾经空着）。对全部单词词条查，下面几条也是
//   ipaNotation  不是全词典统一的写法（英音写了 (r)、美音用 əʊ、/ˈneɪʃn/、主重音后又标次重音）：过一遍 ipaNotation.mjs 会变就算
//   ipaStress    多音节没标主重音，或标了两个（nationwide）
//   ipaAccents   英音和美音的辅音对不上，或主重音不在同一个音节（一边记错时就会这样）。真有英美差别的登记 ipa-accent-differences.json
//   ipaDerived   -ly、-ness、-able、un- 的词和词根念法对不上（surprisingly 美音丢了 surprise 的 r）。非重读的 ə、ɪ、i 和重音位置不比；
//                本来就不一样的（admire/admirable）和拼写碰巧的（cap/capable）登记 ipa-accent-differences.json 的 derived
//   oddDegree    -ed/-less/-ful/-ing 形容词带 -er/-est（beloveder、cheerfuller、worthlesser）
//   spellingPair 同一个词两种写法各有词条：英美拼写、连字符、重音符号（cafe/café）要并成一个（colourful/colorful、non-stop/nonstop），
//                一个带空格的短语、一个单词（cell phone/cellphone）留两条、互相指。对全部词条查
//   senseOrder   同一词性里义项不按来源词典顺序（id 编号）排、又没在 promotion-sense-order.json 登记理由（empower 授权/赋能）；
//                生成器按来源顺序编 id，显示顺序要改只能走登记，id 不动
//   causativePair 同一词条两条 v. 释义只差「使」字（使变深／变深）：写成一条「（使）……」。这条对全部单词词条查
//   sameGloss    同一词条同词性的两条释义，去掉括号后文字一样，或只差「（使）」（read 阅读／阅读（过去时））。单词、短语词条都查；
//                确实要分的写进 promotion-sense-pairs.json 的 sameGloss，带理由
//   sensePair    新升词条同词性的两个义项没在 promotion-sense-pairs.json 登记区别（accidentally 偶然地／无意中）
//   verbForms    有动词义的单词词条一个动词变形都没写（entitle、astonish），卷里的 entitled、astonishing 就挂不上。
//                例外登记 verb-form-exemptions.json：词头本身就是变形，或以名词、形容词为主。对全部单词词条查
//   spacedSpelling 单词词条的写法带空格（AI 的 artificial intelligence）：匹配器按单个词找，永远对不上，
//                必须有同写法的短语词条，并且两边 relatedPhrases 互相指。比较级、最高级不算。对全部单词词条查
//   phraseTwins  同一个短语立了两条（big deal / a big deal）：并成一条，或写进 phrase-twins.json。对全部短语词条查
//   sensitiveSense 释义或说明里提到性、毒品、出轨的义项：学生展开词条就能看到（hot dog、old hat 的粗俗义）。撤下，或写进
//                sensitive-senses.json 说明为什么留。对全部词条、超纲词表、拆词卡查
// 确实例外的写进 EXCEPTIONS，带理由；义项对的例外写进 promotion-sense-pairs.json。

import { houseIpa } from '../../../shared/paper-dictionary/ipaNotation.mjs'

const JUNK = /[()?@;\\]|ːː|əj|ɒː|auː/u
const EXCEPTIONS = {
  // r 是缩写里的，本来就不念。
  usRhotic: new Set(['Mrs']),
  // 拼音词，美音也没有 r。
  usNurse: new Set(['siheyuan']),
  ipaTruncated: new Set(['thought', 'through']),
}

const codaRs = word => (word.toLowerCase().replace(/rr/gu, 'r').match(/r(?![aeiouy])/gu) ?? []).length
const ipaLetters = ipa => ipa.replace(/[/ˈˌː\s.-]/gu, '').length

// 乱码、截断、美音缺卷舌。
function ipaShapeProblems(entry) {
  const problems = []
  const word = entry.headword
  const letters = word.replace(/[^a-z]/giu, '').length
  for (const p of entry.pronunciations ?? []) {
    for (const side of ['uk', 'us']) {
      const ipa = p.ipa?.[side]
      if (!ipa) continue
      if (JUNK.test(ipa)) problems.push({ rule: 'ipaJunk', detail: `${side} ${ipa}` })
      if (letters >= 6 && entry.kind !== 'phrase' && !EXCEPTIONS.ipaTruncated.has(word) && ipaLetters(ipa) < letters * 0.5) problems.push({ rule: 'ipaTruncated', detail: `${side} ${ipa}` })
    }
    const us = p.ipa?.us
    if (us && !EXCEPTIONS.usRhotic.has(word) && codaRs(word) > (us.match(/r/gu) ?? []).length) problems.push({ rule: 'usRhotic', detail: us })
  }
  return problems
}

export function lintPromotedEntry(entry, { senseOrder = {} } = {}) {
  const problems = ipaShapeProblems(entry)
  const word = entry.headword
  // 连字符词比较级变在第一段（long-running → longest-running），不算怪。
  if (/(?:ed|less|ful|ing)$/u.test(word) && !word.includes('-')) {
    for (const form of entry.forms ?? []) {
      if (form.tags?.some(tag => tag === 'comparative' || tag === 'superlative')) problems.push({ rule: 'oddDegree', detail: form.form })
    }
  }
  if (!senseOrder[word]) {
    const last = new Map()
    for (const sense of entry.senses ?? []) {
      const n = Number(/#s(\d+)$/u.exec(sense.senseId)?.[1])
      if (!Number.isFinite(n)) continue
      if (last.has(sense.pos) && n < last.get(sense.pos)) problems.push({ rule: 'senseOrder', detail: `${sense.senseId} 排在同词性的后号前面` })
      last.set(sense.pos, Math.max(n, last.get(sense.pos) ?? 0))
    }
  }
  return problems
}

const NUCLEI = /aɪ|aʊ|eɪ|ɔɪ|əʊ|oʊ|ɪə|eə|ʊə|[iɪeæɑɒɔʊuʌɜə]ː?/gu
const IPA_LETTERS = /^\/[iɪeæaɑɒɔoʊuʌɜəːˈˌ bptdkɡfvszʃʒθðmnŋlrwjhx]+\/$/u
// 英美本来就不同的不算：r、j 有无，ʃ/ʒ、s/z。
const consonants = ipa => ipa.replace(/[iɪeæaɑɒɔoʊuʌɜəːˈˌ /rj]/gu, '').replace(/ʒ/gu, 'ʃ').replace(/z/gu, 's')
const stressAt = ipa => { const at = ipa.indexOf('ˈ'); return at < 0 ? 0 : [...ipa.matchAll(NUCLEI)].filter(match => match.index < at).length }

/** 音标检查，全部单词词条（课标主库也在内）。differences：真有英美差别的词 → 理由。 */
export function ipaProblems(entry, differences = {}) {
  if (entry.kind === 'phrase' && !entry.pronunciations?.length) return []
  if (!entry.pronunciations?.length) return [{ rule: 'ipaMissing', detail: '没有音标' }]
  const problems = ipaShapeProblems(entry)
  for (const p of entry.pronunciations) {
    for (const side of ['uk', 'us']) {
      const ipa = p.ipa?.[side]
      if (!ipa) { problems.push({ rule: 'ipaMissing', detail: side }); continue }
      if (!JUNK.test(ipa) && !IPA_LETTERS.test(ipa)) problems.push({ rule: 'ipaJunk', detail: `${side} ${ipa}` })
      const house = houseIpa(ipa, side, entry.headword)
      if (house !== ipa) problems.push({ rule: 'ipaNotation', detail: `${side} ${ipa} 应写 ${house}` })
      const marks = (ipa.match(/ˈ/gu) ?? []).length
      if (marks > 1 || !marks && (ipa.match(NUCLEI) ?? []).length > 1) problems.push({ rule: 'ipaStress', detail: `${side} ${ipa}` })
    }
    const { uk, us } = p.ipa ?? {}
    if (us && /ɜː(?!r)/u.test(us) && !EXCEPTIONS.usNurse.has(entry.headword)) problems.push({ rule: 'usRhotic', detail: us })
    if (uk && us && !differences[entry.headword] && (consonants(uk) !== consonants(us) || stressAt(uk) !== stressAt(us))) problems.push({ rule: 'ipaAccents', detail: `${uk} ${us}` })
  }
  const main = entry.pronunciations[0].ipa
  if (entry.ipa && (entry.ipa.uk !== main.uk || entry.ipa.us !== main.us)) problems.push({ rule: 'ipaMain', detail: '词条顶上的音标和第一个读音不一样' })
  return problems
}

/**
 * 几种读音的词：每个义项都要挂读音、每个读音都要有标注（页面靠它们按意思给音标）；
 * heteronyms.words 里的词动词义和别的义都有时，不能只有一个读音，除非在 same 里写了理由（BUB-781）。
 */
export function readingProblems(entry, { words = [], same = {} } = {}) {
  const readings = entry.pronunciations ?? []
  if (entry.kind === 'phrase' || !readings.length) return []
  if (readings.length === 1) {
    const verbs = new Set((entry.senses ?? []).map(sense => /^v/u.test(sense.pos ?? '')))
    return verbs.size === 2 && words.includes(entry.headword) && !same[entry.headword] ? [{ rule: 'readingMissing', detail: readings[0].ipa?.uk }] : []
  }
  const ids = new Set(readings.map(reading => reading.pronunciationId))
  const labels = readings.map(reading => reading.label)
  return [
    ...(entry.senses ?? []).filter(sense => !ids.has(sense.pronunciationId)).map(sense => ({ rule: 'senseReading', detail: sense.senseId })),
    ...labels.some(label => !label) || new Set(labels).size < labels.length ? [{ rule: 'readingLabel', detail: labels.join('、') }] : [],
  ]
}

// 只比辅音和念得清楚的元音；英音词根末尾的 r 不写，派生后也不写。
const skeleton = ipa => ipa.replace(/iː/gu, 'i').replace(/(?<![aeɔ])[ɪi](?!ə)|(?<![ɪeʊaoɔ])ə(?!ʊ)|[ˈˌ/ ]/gu, '')
const rootsOf = word => [
  ...word.endsWith('ly') ? [word.slice(0, -2), word.slice(0, -1), `${word.slice(0, -2)}le`, word.slice(0, -2).replace(/i$/u, 'y')] : [],
  ...word.endsWith('ness') ? [word.slice(0, -4), word.slice(0, -4).replace(/i$/u, 'y')] : [],
  ...word.endsWith('able') ? [word.slice(0, -4), `${word.slice(0, -4)}e`] : [],
  ...word.startsWith('un') ? [word.slice(2)] : [],
]
/** 派生词和词根的音标对不上的。roots：登记过的「派生词/词根」。 */
export function ipaDerivedProblems(entries, roots = {}) {
  const words = new Map(entries.filter(entry => entry.kind !== 'phrase' && entry.pronunciations?.length).map(entry => [entry.headword, entry]))
  return [...words.values()].flatMap(entry => [...new Set(rootsOf(entry.headword))].filter(root => root !== entry.headword && words.has(root) && !roots[`${entry.headword}/${root}`]).flatMap(root =>
    ['uk', 'us'].filter(side => entry.pronunciations.every(p => words.get(root).pronunciations.every(r => {
      const base = skeleton(r.ipa[side] ?? '')
      return !skeleton(p.ipa[side] ?? '').includes(/(?:ly|able|bly)$/u.test(entry.headword) ? base.replace(/l$/u, '') : base)
    }))).map(side => `${entry.headword}/${root} ${side} ${entry.pronunciations[0].ipa[side]} ← ${words.get(root).pronunciations[0].ipa[side]}`)))
}

/**
 * 动词义的例句其实是名词短语：condition v. 配 air conditioning，词是词组里的 -ing 名词，不是动词在用（BUB-714）。
 * 例句里标出的 -ing 词正好是某条短语词条的末词、前面的词也对得上，就算。allowed 登记确实可以留的，写理由。
 */
const NOT_NOUN_MODIFIER = new Set('to be not is are was were been in of by for on and have has had get got keep as'.split(' '))
export function verbNounPhraseProblems(entries, allowed = {}) {
  const phrases = new Map()
  for (const entry of entries.filter(({ kind }) => kind === 'phrase')) {
    for (const text of [entry.headword, ...entry.variants ?? []]) {
      const words = text.toLowerCase().split(/\s+/u)
      if (words.length > 1 && words.at(-1).endsWith('ing') && !NOT_NOUN_MODIFIER.has(words[0])) phrases.set(words.join(' '), entry.entryId)
    }
  }
  return entries.filter(({ kind }) => kind === 'word').flatMap(entry => (entry.senses ?? []).flatMap(sense => {
    if (sense.pos !== 'v.') return []
    return (sense.examples ?? []).filter(({ target }) => target).flatMap(({ text, target }) => {
      const words = [...text].slice(0, target.end).join('').toLowerCase().match(/[a-z'’-]+/gu) ?? []
      const hit = [2, 3, 4].map(size => words.slice(-size).join(' ')).find(key => phrases.has(key))
      return hit && !Object.hasOwn(allowed, `${sense.senseId} ${hit}`) ? [`${sense.senseId} 是动词义，例句却是名词短语 ${hit}（${phrases.get(hit)}）：${text}`] : []
    })
  }))
}
export const VERB_NOUN_PHRASE_ALLOWED = {
  'w:speak#s1 public speaking': '演讲就是「说话」这个动作，学生按 speak 理解不会错',
}

/** 形容词义的例句全是分词写法（addicted、celebrated），却没标 form：页面会拿原形当词头，学生以为 addict 也能这么用。 */
export function participleSenseProblems(entry) {
  const own = new Set([entry.headword, ...entry.variants ?? []].map(text => text.toLowerCase()))
  const participles = new Set((entry.forms ?? []).filter(({ form, tags }) => tags?.includes('participle') && !own.has(form.toLowerCase())).map(({ form }) => form.toLowerCase()))
  return (entry.senses ?? []).flatMap(sense => {
    if (sense.form || !sense.pos.startsWith('adj')) return []
    const marked = (sense.examples ?? []).filter(({ target }) => target).map(({ text, target }) => text.slice(target.start, target.end).toLowerCase())
    return marked.length && marked.every(word => participles.has(word)) ? [`${sense.senseId} 只用 ${[...new Set(marked)].join('、')}，没标 form`] : []
  })
}

// 同一个词两种写法各有词条（英美拼写、连字符、空格）。写法归一后相同就算一对，对全部词条查：
//   同是单词或同是短语 → 要并成一个（entry-redirects.json）；一个单词一个短语 → 匹配器两套认法，留两条，relatedPhrases 互相指。
// 确实不是一个词的、约好以后再并的，写进 SPELLING_EXCEPTIONS，带理由。
export const SPELLING_EXCEPTIONS = {
  'w:check/w:cheque': '支票只是 check 的一个意思，cheque 单独立',
  'w:drag-on/w:dragon': '两个词，凑巧同字母',
  'w:in-sight/w:insight': '两个词，凑巧同字母',
  'w:over-time/w:overtime': '随着时间推移和加班，两个意思',
}
const SPELLING_RULES = [
  [/[\s'’-]/gu, ''], [/(?<=..)our/gu, 'or'], [/is(?=(?:e[ds]?|ing|ations?|ers?)$)/u, 'iz'], [/ys(?=(?:e[ds]?|ing)$)/u, 'yz'],
  [/ogue(?=s?$)/u, 'og'], [/tre/gu, 'ter'], [/ll(?=(?:er|ed|ing|or|ful|ment)s?$)/u, 'l'], [/wards$/u, 'ward'],
  [/grey/gu, 'gray'], [/disk/gu, 'disc'], [/cheque/gu, 'check'], [/programme/gu, 'program'], [/(?<=.)[ao]e(?=.{2})/gu, 'e'],
  [/ence$/u, 'ense'], [/mould/gu, 'mold'], [/plough/gu, 'plow'], [/sceptic/gu, 'skeptic'], [/judgement/gu, 'judgment'], [/ageing/gu, 'aging'], [/^okay$/u, 'ok'],
]
export const spellingKey = word => SPELLING_RULES.reduce((text, [from, to]) => text.replace(from, to), word.toLowerCase().normalize('NFD').replace(/\p{M}/gu, ''))

export function spellingVariantPairs(entries, redirected = new Set(), exceptions = SPELLING_EXCEPTIONS) {
  const byKey = new Map()
  for (const entry of entries) {
    if (redirected.has(entry.entryId)) continue
    const key = spellingKey(entry.headword)
    byKey.set(key, [...byKey.get(key) ?? [], entry])
  }
  const linked = (a, b) => a.kind !== b.kind && a.relatedPhrases?.includes(b.entryId) && b.relatedPhrases?.includes(a.entryId)
  const found = []
  for (const group of byKey.values()) {
    group.forEach((a, at) => {
      for (const b of group.slice(at + 1)) {
        const pair = [a.entryId, b.entryId]
        if (!linked(a, b) && !exceptions[[...pair].sort().join('/')]) found.push(pair)
      }
    })
  }
  return found
}

// 已升词条的 senseId 只增不改（规划 12-21）：生成器按位置编 id，重跑时顺序一变就会给已判行换义项。
// promoted-sense-ids.json 记着每个已提交义项的 id → 词性；词条里这些 id 必须还在、词性不变（并进别的词条的源除外）。
// 要撤义项只能走 sense-moves.json 的 moves（argument#s2 → s1，已判行跟着改挂）；撤下的 id 不许再给别的义项用。
export function senseLedgerProblems(entries, ledger, redirected = new Set(), moves = {}) {
  const byId = new Map(entries.map(entry => [entry.entryId, entry]))
  const problems = []
  for (const [entryId, senses] of Object.entries(ledger)) {
    if (redirected.has(entryId)) continue
    const entry = byId.get(entryId)
    if (!entry) { problems.push(`${entryId} 词条没了`); continue }
    const now = new Map((entry.senses ?? []).map(sense => [sense.senseId, sense.pos]))
    for (const [senseId, pos] of Object.entries(senses)) {
      if (Object.hasOwn(moves, senseId)) { if (now.has(senseId)) problems.push(`${senseId} 已在 sense-moves 撤下，又被用了`) }
      else if (!now.has(senseId)) problems.push(`${senseId} 不见了`)
      else if (now.get(senseId) !== pos) problems.push(`${senseId} 词性 ${pos} → ${now.get(senseId)}`)
    }
  }
  return problems
}

// 把当前已升词条的义项补进账本：只加不删、不改。
export function extendSenseLedger(entries, ledger) {
  const next = structuredClone(ledger)
  for (const entry of entries) {
    if (!entry.indexTier && !entry.curriculumRoot) continue
    const row = next[entry.entryId] ??= {}
    for (const sense of entry.senses ?? []) row[sense.senseId] ??= sense.pos
  }
  return Object.fromEntries(Object.entries(next).sort(([a], [b]) => a.localeCompare(b)))
}

// —— 同词性分不开的义项对（规划 12-21）——
// promotion-sense-pairs.json：
//   baseline  上这条检查之前已升词条里逐对判过「该留」的
//   pending   已定要并、还没套用到词条的（套用后从这里删）
//   judged    之后新升的：两个义项各一句例句，加一句「释义互换后为什么读不通」；写不出就该并，不登记
//   causative 只差「使」字但确实要分两条的，带理由
//   sameGloss 去掉括号后文字一样但确实要分两条的，带理由
const splitGloss = gloss => gloss.replace(/[（(].*?[)）]/gu, '').split(/[；，]/u).filter(Boolean)
const glossCores = gloss => new Set(splitGloss(gloss).map(part => part.replace(/^(?:使|把|令)?(?:……|…)?/u, '').replace(/^(?:变得|变)?(?:更|越来越)?/u, '')).filter(Boolean))
const isCausative = gloss => splitGloss(gloss).some(part => /^[使把令]/u.test(part))
const isVerb = pos => /^v/u.test(pos ?? '')

export function isCausativePair(a, b) {
  if (!isVerb(a.pos) || a.pos !== b.pos || isCausative(a.glossZh) === isCausative(b.glossZh)) return false
  const cores = glossCores(a.glossZh)
  return [...glossCores(b.glossZh)].some(core => cores.has(core))
}

// 去掉括号、标点和「使」后完全一样，读者看到的就是同一条释义。去括号后没字的（只有语法说明）不比。
const bareGloss = gloss => splitGloss(gloss.replace(/、/gu, '；')).map(part => part.trim().replace(/^使(?:……|…)?/u, '')).filter(Boolean).sort().join('；')

export function isSameGlossPair(a, b) {
  return a.pos === b.pos && bareGloss(a.glossZh) !== '' && bareGloss(a.glossZh) === bareGloss(b.glossZh)
}

export function sensePairKey(a, b) {
  return [a, b].map(id => id.split('#')[1]).sort((x, y) => x.localeCompare(y, 'en', { numeric: true })).join('/')
}

// 例句要真的用到这个词：至少含词形，或去掉词尾 e/y 后的词干。
const usesWord = (sentence, word) => sentence.toLowerCase().includes(word.toLowerCase().replace(/[ey]$/u, ''))

export function judgedPairProblems(entry, pair, record) {
  const ids = pair.split('/').map(id => `${entry.entryId}#${id}`)
  const [a, b] = ids.map(id => record?.examples?.[id]?.trim() ?? '')
  if (!a || !b) return ['两个义项要各写一句例句']
  if (a === b) return ['两句例句不能相同']
  if (![a, b].every(sentence => usesWord(sentence, entry.headword))) return ['例句里没有这个词']
  if (!record.swap?.trim()) return ['没写释义互换后为什么读不通（swap）']
  return []
}

export function sensePairProblems(entry, registry) {
  const problems = []
  const id = entry.entryId
  const promoted = Boolean(entry.indexTier || entry.curriculumRoot)
  const senses = entry.senses ?? []
  senses.forEach((a, at) => {
    for (const b of senses.slice(at + 1)) {
      if (a.pos !== b.pos) continue
      const pair = sensePairKey(a.senseId, b.senseId)
      if (registry.pending?.[id]?.includes(pair)) continue
      const detail = `${id} ${pair} ${a.glossZh}／${b.glossZh}`
      if (isCausativePair(a, b) && !registry.causative?.[id]?.[pair]?.trim()) problems.push({ rule: 'causativePair', detail })
      else if (isSameGlossPair(a, b) && !registry.causative?.[id]?.[pair]?.trim() && !registry.sameGloss?.[id]?.[pair]?.trim()) problems.push({ rule: 'sameGloss', detail })
      if (!promoted || registry.baseline?.[id]?.includes(pair)) continue
      const record = registry.judged?.[id]?.[pair]
      if (!record) problems.push({ rule: 'sensePair', detail })
      else for (const why of judgedPairProblems(entry, pair, record)) problems.push({ rule: 'sensePair', detail: `${detail}：${why}` })
    }
  })
  return problems
}

// —— 动词变形、带空格的写法（规划、指导验收 12-22）——
const isInflection = form => form.tags?.some(tag => tag === 'participle' || tag === 'past' || tag === 'third-person')

export function verbFormProblems(entries, exemptions = {}) {
  const problems = []
  const bare = new Set()
  for (const entry of entries) {
    if (entry.kind !== 'word' || !entry.senses?.some(sense => isVerb(sense.pos)) || entry.forms?.some(isInflection)) continue
    bare.add(entry.headword)
    if (!exemptions[entry.headword]?.trim()) problems.push(`${entry.entryId} 有动词义，没有一个动词变形`)
  }
  for (const word of Object.keys(exemptions)) if (!bare.has(word)) problems.push(`${word} 不用再登记例外`)
  return problems
}

const SPACED_EXCEPTIONS = new Set(['whom of who']) // of who 是来源词典的语法说明，不是写法
const isDegree = form => form.tags?.some(tag => tag === 'comparative' || tag === 'superlative')

export function spacedSpellingProblems(entries) {
  const byId = new Map(entries.map(entry => [entry.entryId, entry]))
  const phrases = new Map()
  for (const entry of entries) {
    if (entry.kind !== 'phrase') continue
    for (const text of [entry.headword, ...entry.variants ?? [], ...(entry.forms ?? []).map(form => form.form)]) phrases.set(text.toLowerCase(), entry.entryId)
  }
  const problems = []
  for (const entry of entries) {
    if (entry.kind !== 'word') continue
    for (const text of new Set([...entry.variants ?? [], ...(entry.forms ?? []).filter(form => !isDegree(form)).map(form => form.form)])) {
      if (!text.includes(' ') || SPACED_EXCEPTIONS.has(`${entry.headword} ${text}`)) continue
      const id = phrases.get(text.toLowerCase())
      if (!id) problems.push(`${entry.entryId} 的写法「${text}」没有短语词条`)
      else if (!entry.relatedPhrases?.includes(id) || !byId.get(id).relatedPhrases?.includes(entry.entryId)) problems.push(`${entry.entryId} 和 ${id} 没有互相指`)
    }
  }
  return problems
}

// 短语词条的写法里不再列另有单词词条的写法：short list 列了 shortlist，卷里一处 shortlist 就同时挂短语和单词。
export function phraseVariantProblems(entries, redirected = new Set()) {
  const words = new Map(entries.filter(entry => entry.kind === 'word' && !redirected.has(entry.entryId)).map(entry => [entry.headword.toLowerCase(), entry.entryId]))
  return entries.filter(entry => entry.kind === 'phrase').flatMap(entry => (entry.variants ?? []).filter(item => words.has(item.toLowerCase())).map(item => `${entry.entryId} ${item} → ${words.get(item.toLowerCase())}`))
}

// —— 同一个短语立两条（内容线程 2026-12-26，BUB-716）——
// 去掉 sb、sth、one's、oneself、a、the、省略号、括号里的字和开头的 be 以后，和别的短语词条（或它的写法、并进它的旧词条）一样，就算一对：
// big deal / a big deal、to blame / be to blame。要么并成一条（entry-redirects.json，写 match: true 让原来的写法照旧认），
// 要么写进 phrase-twins.json 说明为什么分开。两条互相抢同一句，判过的那条会被顶掉。
const TWIN_FILLER = new Set(['sb', 'sth', 'sb/sth', "sb's", "one's", 'oneself', 'somebody', 'something', 'a', 'an', 'the', '…', 'sth/doing', 'sth/sb', 'do', 'doing'])
export function phraseTwinKey(text) {
  const words = text.toLowerCase().replace(/[‘’]/gu, "'").replace(/[（(][^)）]*[)）]/gu, ' ').replace(/\.\.\./gu, ' … ').replace(/[,，]/gu, ' ').trim().split(/\s+/u)
  const same = words.map(word => /^(?:my|your|him|her|it|one)self$|^(?:our|your|them)selves$/u.test(word) ? 'oneself' : word) // by himself 和 by oneself 是同一个短语
  const kept = same.filter((word, at) => !TWIN_FILLER.has(word) && !(at === 0 && word === 'be'))
  return kept.length ? kept.join(' ') : same.join(' ')
}

export function phraseTwins(entries, redirects = {}) {
  const phrases = entries.filter(entry => entry.kind === 'phrase')
  const keptId = id => redirects[id]?.to ?? id
  // 词头对词头、词头对写法都比；写法对写法不比（两条都列了同一个写法是另一回事）。
  const heads = new Map(), spellings = new Map()
  const put = (map, key, id) => (map.get(key) ?? map.set(key, new Set()).get(key)).add(id)
  for (const entry of phrases) {
    const id = keptId(entry.entryId)
    put(heads, phraseTwinKey(entry.headword), id)
    const written = (entry.pattern?.alternatives ?? []).filter(words => words.every(word => typeof word === 'string')).map(words => words.join(' '))
    for (const text of [entry.headword, ...entry.variants ?? [], ...written]) put(spellings, phraseTwinKey(text), id)
  }
  const pairs = new Set()
  for (const [key, ids] of heads) for (const id of ids) for (const other of spellings.get(key)) if (other !== id) pairs.add([id, other].sort().join('/'))
  return [...pairs].sort()
}

export function phraseTwinProblems(entries, redirects, allowed) {
  const found = new Set(phraseTwins(entries, redirects))
  return [...[...found].filter(pair => !allowed[pair]?.trim()).map(pair => `${pair} 是同一个短语：并成一条，或在 phrase-twins.json 写明为什么分开`),
    ...Object.keys(allowed).filter(pair => !found.has(pair)).map(pair => `${pair} 不用再登记`)]
}

const SENSITIVE = /性交|(?<!线)性关系|性行为|性暗示|性器|性伴侣|性生活|性变态|性欲|肉欲|情欲|淫(?!逸)|做爱|阴茎|阴道|生殖器|口交|手淫|自慰|精液|射精|勃起|强奸|通奸|嫖|妓|娼|荡妇|色情|吸毒|毒品|毒瘾|贩毒|大麻(?!哈|烦)|海洛因|可卡因|粗俗俚语|伴侣不忠|出轨|劈腿|挺臀|(?<!强)调情/u
export const isSensitiveGloss = text => SENSITIVE.test(text)

// 超纲词表（extra-entries.json）和拆词卡（word-breakdowns.json）的释义，摆成词条的样子一起查。
export const otherGlossEntries = (extras, breakdowns) => [
  ...Object.entries(extras).map(([id, { glosses }]) => ({ senses: glosses.map(({ zh }) => ({ senseId: id, glossZh: zh })) })),
  ...Object.entries(breakdowns).map(([word, { senses = [] }]) => ({ senses: senses.map(({ zh }) => ({ senseId: `breakdown:${word}`, glossZh: zh })) })),
]

export function sensitiveSenseProblems(entries, allowed) {
  const found = new Map(entries.flatMap(entry => (entry.senses ?? [])
    .filter(sense => isSensitiveGloss(`${sense.glossZh} ${sense.note ?? ''}`)).map(sense => [sense.senseId, sense.glossZh])))
  return [...[...found].filter(([id]) => !allowed[id]?.trim()).map(([id, gloss]) => `${id}「${gloss}」不适合给中学生看：撤下，或在 sensitive-senses.json 写明为什么留`),
    ...Object.keys(allowed).filter(id => !found.has(id)).map(id => `${id} 不用再登记`)]
}
