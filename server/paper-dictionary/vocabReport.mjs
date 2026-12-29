// 词汇报告（BUB-634）：一篇、一份卷里每个词算哪一类、标不标色，平均句长，熟词生义在哪。
// 存判断、不存结果：otter-data/vocab-report/ 三张表只记词、每篇例外和义项的判断，归类按索引里当前的正文现算，
// 所以返修后位置跟着正文走。只在词典 worker 里跑（otterInsightsWorker.mjs），主线程只补中文释义。
//
// 归类（每个词只归一类，按出现次数，合计 100%）：
//   junior 2022 义教课标；senior 高中课标 3000，只在 3100 又不能由基础词派生的带 colour: 'yellow'；derived 由基础词
//   （3000 + 义教课标）派生、合成；explained 本篇有中文注释或写明了意思；off 都不是，colour: 'red'；pending 还没人核过。
//   excluded 不计入：专名、网址、缩写、语气词、拼音、猜词题考的词。
// 归类只看空白卷正文（block_kind = 'paragraph'）；阅读和七选五的选项、题干只数有几个词，不归类、不返回文字；答案不读。
// 词数、选项、句长和占比同真题比（vocabReference.mjs）。
import { createHash } from 'node:crypto'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { wordOrdinal } from '../../shared/paper-selection/indexText.mjs'
import { indexSentences } from '../../shared/paper-selection/indexSentences.mjs'
import { splitSentences } from '../../shared/paper-selection/segmentation.mjs'
import { knownTier } from '../../shared/paper-dictionary/strayWord.mjs'
import { judgedPhraseParts, coveredByParts } from './phraseCover.mjs'
import { measuredReport, readVocabReference, vocabReference } from './vocabReference.mjs'

export const VOCAB_REPORT_SCHEMA = 'vocab-report-v1'
export const VOCAB_REPORT_RULES = 'vocab-report-rules-2'
export const VOCAB_REPORT_DATA_DIR = path.join('server', 'paper-dictionary', 'otter-data', 'vocab-report')
/** 计入比例的六类，合计 100%。 */
export const VOCAB_CLASSES = Object.freeze(['junior', 'senior', 'derived', 'explained', 'off', 'pending'])
/** 待核的词超过计入词的这么多，就不给看比例和标色（指导验收线程 12-23 定，可改）。 */
export const PENDING_LIMIT = 0.02
// 报告里的篇：四篇阅读、七选五、完形、语法填空、读后续写。应用文、短文改错不算；听力单独一项（listeningSteps），不进这里。
const FAMILY_ORDER = ['reading-a', 'reading-b', 'reading-c', 'reading-d', 'seven-choices', 'cloze', 'grammar-fill', 'writing-continuation']
export const reportFamilyOf = groupId => {
  // 旧写法 reading.a、language.cloze、reading.seven-choices 也认。
  const suffix = String(groupId).split(':').at(-1).replace(/^(?:language\.|reading\.(?=seven-))/u, '').replace('.', '-')
  return FAMILY_ORDER.includes(suffix) ? suffix : null
}

const ON_SYLLABUS = new Set(['derived', 'only-3100', 'listed-derived', 'listed', 'variant', 'number'])
/** 题干、选项里点的词：同一写法在表里已归为课标、派生或只在 3100，词卡就不出旧的「超纲」标签（报告只判正文，不能两处说法相反）。 */
export const onSyllabus = (tables, surface) => ON_SYLLABUS.has(tables.words.get(wordForm(surface))?.[0])

/**
 * 词条页、点词卡的「超纲」标签：归类只记在 words.json 一处，先看点的那个写法，再看词头；表里没有才看词条自己的 indexTier。
 * 语气词、缩写、拼音不算课标词，也不算超纲。看板的超纲档也用它（frequency.levelOf）；难度、找题筛选仍读 indexTier，和这里无关。
 */
// 词头和表里那一行只是同形：wed「结婚」、mar「损坏」，不是星期三、三月的缩写。
const LABEL_HOMOGRAPHS = new Set(['x:wed', 'x:mar'])
export function offSyllabusLabel(tables, entry, surface = null) {
  if (entry.kind === 'phrase' || entry.properName || entry.yiwuLists?.length || entry.lists?.some(list => list === '3000' || list === '3100')) return false
  for (const word of LABEL_HOMOGRAPHS.has(entry.entryId) ? [] : [surface, entry.headword]) {
    const row = word ? tables.words.get(wordForm(word)) : null
    if (word && NUMBERS.has(wordForm(word))) return false
    if (row && row[0] !== 'split') return row[0] === 'off'
  }
  return !entry.curriculumRoot && !knownTier(entry)
}

const RANK = { junior: 0, senior: 1, only3100: 2, none: 9 }
const WORD = /[A-Za-zÀ-ÿ]+(?:[’'][A-Za-z]+)*(?:-[A-Za-zÀ-ÿ]+(?:[’'][A-Za-z]+)*)*/gu
const HAN = '\\u4e00-\\u9fff'
const NOTE_TAIL = `[”"]?\\s*[（(]([^()（）]{0,120}[${HAN}][^()（）]{0,120})[)）]`
const NOTE = new RegExp(`([A-Za-zÀ-ÿ’'-]+)${NOTE_TAIL}`, 'gu')
const URL_LIKE = /(?<![\p{L}\p{N}_.])(?:www\.)?[\p{L}\p{N}_@-]+(?:\.[\p{L}\p{N}_-]+)*\.(?:com|org|edu|net|uk)(?![\p{L}\p{N}_])[\p{L}\p{N}_./-]*/gu
// 语法填空里空后面括号里的提示词（__56__ (engineer)），不是正文。
const HINT = /_\s*[(（]\s*([A-Za-z][A-Za-z'’ /-]*?)\s*[)）]/gu
const NAME_PARTICLE = /(?<![\p{L}’-])(?:(?:van|von|de|da|di|du|des|del|della|dos|das|der|den|la|le|el|al|bin|ibn|ter|ten)[ \u00a0])+(?=\p{Lu})/gu
const NUMBERS = new Set(('zero one ones two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen '
  + 'nineteen twenty thirty forty fifty sixty seventy eighty ninety hundred hundreds thousand thousands million millions billion billions first second '
  + 'third fourth fifth sixth seventh eighth ninth tenth once twice monday tuesday wednesday thursday friday saturday sunday january february march april '
  + 'may june july august september october november december jan feb mar apr jun jul aug sept sep oct nov dec am pm dr mr mrs ms').split(' '))

const curly = text => text.replaceAll("'", '’')
export const wordForm = surface => curly(surface.toLowerCase()).replace(/(’s|’)$/u, '')
// 专名带所有格（Swift’s、James’）时连着算；后面隔开的 a、I 是另一个词。
const nameEnd = (text, hit) => {
  const end = hit.index + hit[0].length
  return end + (/^’s?(?![a-z])/u.exec(text.slice(end, end + 3))?.[0].length ?? 0)
}
const escape = text => text.replace(/[.*+?^${}()|[\]\\/]/gu, '\\$&')
const sha = text => createHash('sha256').update(text, 'utf8').digest('hex').slice(0, 12)
/** 判定时的正文指纹：只看词的次序，空白、标点、题号和提示词不算（排版返修不必重判）。 */
export function passageTextSha(text) {
  const words = curly(text).replace(HINT, '_').toLowerCase().match(/[a-zà-ÿ]+/gu) ?? []
  return sha(words.join(' '))
}
/** 一篇判过没有：没判过 'unjudged'，判过以后字变了 'changed'，都对得上 'judged'。页面的待核和导题的报缺都问它。 */
export const judgmentState = (judgment, text) => (!judgment ? 'unjudged' : judgment.textSha === passageTextSha(text) ? 'judged' : 'changed')
/** 写明意思的那一句也只看词：返修只补破折号、改标点时，判断照用。 */
export const sentenceSha = passageTextSha

const WORD_BREAK = /\s+|—|…/u
/** 一段里的英文词数，人名也算；中文注释、空和题号不算。和归类用的 counted 不是一个数。 */
export const textWords = text => text.replace(new RegExp(`[（(][^()（）]*[${HAN}][^()（）]*[)）]`, 'gu'), ' ').replace(/_+(?:\d+_*)?/gu, ' ')
  .split(WORD_BREAK).filter(part => /[A-Za-z]/u.test(part)).length
/** 题干、选项的词数：1998、30% 这类也算一个。 */
export const choiceWords = text => text.split(WORD_BREAK).filter(part => /[A-Za-z0-9]/u.test(part)).length

const TABLE_FILES = [...['words.json', 'passages.json', 'senses.json'].map(name => path.join(VOCAB_REPORT_DATA_DIR, name)), 'server/paper-dictionary/otter-data/sense-moves.json']
const parseTables = texts => {
  const [words, passages, senses, { moves }] = texts.map(text => JSON.parse(text))
  return vocabReportTables({ words, passages, senses, moves })
}
/** read：仓库内路径 → 文件内容。查线上缺判时从 main 取（vocab-report/live-tables.mjs）。 */
export const parseVocabTables = read => parseTables(TABLE_FILES.map(read))
export const readVocabReportTables = rootDir => parseVocabTables(name => readFileSync(path.join(rootDir, name), 'utf8'))

/** 只要每篇的判断记录时用，不拼整张表。 */
export const passageTables = rootDir => JSON.parse(readFileSync(path.join(rootDir, VOCAB_REPORT_DATA_DIR, 'passages.json'), 'utf8')).passages

// 主线程上点词和本卷词汇共用的一份；服务启动后先读好（preload），没读好就有人要时当场读（BUB-653）。
const sharedTables = new Map() // 仓库根 → 判断表
export function sharedVocabTables(rootDir) {
  const root = path.resolve(rootDir)
  if (!sharedTables.has(root)) sharedTables.set(root, readVocabReportTables(root))
  return sharedTables.get(root)
}
/** 启动后预读：文件异步读好，返回分步的解析（一步一张，最后一步拼成表），由服务的后台队列来跑。没有表或读坏了什么都不做：用到时再报。 */
export async function preloadVocabTableSteps(rootDir) {
  const root = path.resolve(rootDir)
  const texts = await Promise.all(TABLE_FILES.map(name => readFile(path.join(root, name), 'utf8'))).catch(() => [])
  return (function* () {
    try {
      const parsed = []
      for (const [at, text] of texts.entries()) {
        if (sharedTables.has(root)) return
        parsed.push(JSON.parse(text))
        yield `vocab-report:${path.basename(TABLE_FILES[at], '.json')}`
      }
      if (!parsed.length || sharedTables.has(root)) return
      const [words, passages, senses, { moves }] = parsed
      sharedTables.set(root, vocabReportTables({ words, passages, senses, moves }))
      yield 'vocab-report:tables'
    } catch { /* sharedVocabTables 用到时照旧 */ }
  })()
}
/** moves：撤下的义项 → 现在的义项（sense-moves.json）。表按判的时候的编号记，判过的跟着义项走：paint 的「画作」搬到 painting，不用重判。 */
export function vocabReportTables({ words, passages, senses: written, moves = {} }) {
  const senses = movedSenses(written, moves)
  const version = sha(JSON.stringify([VOCAB_REPORT_RULES, words, passages, senses]))
  const judged = new Map()
  for (const [entryId, list] of Object.entries(senses.judged ?? {})) for (const id of list) judged.set(`${entryId}#${id}`, false)
  for (const id of Object.keys(senses.unfamiliar ?? {})) judged.set(id, true)
  return { version, words: new Map(Object.entries(words.words)), passages: passages.passages ?? {}, judged, unfamiliar: senses.unfamiliar ?? {}, sources: senses.sources ?? [] }
}

function movedSenses(senses, moves) {
  const unfamiliar = { ...senses.unfamiliar }
  const judged = Object.fromEntries(Object.entries(senses.judged ?? {}).map(([entryId, list]) => [entryId, [...list]]))
  const kept = id => (Object.hasOwn(moves, id) ? moves[id] : id)
  const known = id => Object.hasOwn(unfamiliar, id) || (judged[id.split('#')[0]] ?? []).includes(id.split('#')[1])
  const own = new Set(Object.values(moves).filter(id => id && known(id)))
  // 几条并成一条、有的算生义有的不算时，算生义；去处自己判过的不动。
  for (const [from, to] of Object.entries(moves)) {
    if (to && !own.has(to) && Object.hasOwn(unfamiliar, from)) unfamiliar[to] ??= { ...unfamiliar[from], from: from.split('#')[0] }
  }
  for (const [from, to] of Object.entries(moves)) {
    if (to && !known(to) && known(from)) (judged[to.split('#')[0]] ??= []).push(to.split('#')[1])
  }
  for (const [id, item] of Object.entries(unfamiliar)) if (item.taught?.some(sense => kept(sense) !== sense)) unfamiliar[id] = { ...item, taught: item.taught.map(kept).filter(Boolean) }
  return { ...senses, unfamiliar, judged }
}

const rankOf = ({ lists = [], yiwuLists = [] }) => yiwuLists.length ? RANK.junior
  : lists.includes('3000') ? RANK.senior : lists.includes('3100') ? RANK.only3100 : RANK.none

/**
 * 词形表。rows：[{ entryId, kind, headword, variants, lists, yiwuLists, forms: [form], indexTier, parts: [entryId] }]。
 * 只有 indexTier 为 derived / compound 的词条带 parts（拆出来的部分），能一路拆到基础词的就算派生合成，不用再判。
 */
export function vocabLexicon(rows) {
  const byId = new Map()
  const byForm = new Map()
  for (const row of rows) {
    const entry = { headword: row.headword, rank: rankOf(row), forms: [], parts: ['derived', 'compound'].includes(row.indexTier) ? row.parts ?? [] : null }
    byId.set(row.entryId, entry)
    if (row.kind === 'phrase') continue
    entry.forms = [...new Set([row.headword, ...row.variants ?? [], ...row.forms ?? []].map(form => curly(String(typeof form === 'string' ? form : form?.form ?? '').toLowerCase())))].filter(Boolean)
    for (const form of entry.forms) {
      const list = byForm.get(form)
      if (list) list.push(entry); else byForm.set(form, [entry])
    }
  }
  const best = form => (byForm.get(form) ?? []).reduce((low, entry) => Math.min(low, entry.rank), RANK.none)
  const headwordAt = (form, rank) => {
    const heads = (byForm.get(form) ?? []).filter(entry => entry.rank === rank).map(entry => entry.headword)
    return heads.includes(form) ? form : heads.sort()[0] ?? form
  }
  const resolve = (entry, depth = 0) => {
    if (depth > 4) return null
    if (entry.rank < RANK.none) return { rank: entry.rank, base: [entry.headword] }
    if (!entry.parts?.length || entry.parts.some(id => !byId.has(id))) return null
    let rank = 0
    const base = []
    for (const id of entry.parts) {
      const part = resolve(byId.get(id), depth + 1)
      if (!part) return null
      rank = Math.max(rank, part.rank)
      base.push(...part.base)
    }
    return { rank, base }
  }
  /** 词典看得出的派生合成：全部拆到基础词才算。 */
  const derivedFrom = form => {
    let found = null
    for (const entry of byForm.get(form) ?? []) {
      const parts = entry.rank === RANK.none ? resolve(entry) : null
      if (parts && (!found || parts.rank < found.rank)) found = parts
    }
    return found && found.rank < RANK.only3100 ? [...new Set(found.base)] : null
  }
  /** 一个被注释的词连同它的各种词形。 */
  const family = form => {
    const all = new Set([form])
    for (const entry of byForm.get(form) ?? []) for (const other of entry.forms) all.add(other)
    for (const suffix of ['s', 'es', 'd', 'ed', 'ing']) if (form.endsWith(suffix) && form.length > suffix.length + 2) all.add(form.slice(0, -suffix.length))
    for (const base of [...all]) {
      for (const suffix of ['s', 'es', 'd', 'ed', 'ing']) all.add(base + suffix)
      all.add(`${base.slice(0, -1)}ing`)
      all.add(`${base.slice(0, -1)}ies`)
    }
    return all
  }
  const properHead = form => (byForm.get(form) ?? []).some(entry => /^\p{Lu}/u.test(entry.headword))
  const rankOfEntry = id => byId.get(id)?.rank
  return { best, headwordAt, rankOfEntry, derivedFrom, family, properHead, has: form => byForm.has(form) }
}

const inRange = (start, end) => ([from, to]) => from <= start && end <= to

/** 句子开头、标题和没有句末标点的行里，大写不说明是专名。 */
function midSentenceCapital(text, start, end) {
  const lineStart = text.lastIndexOf('\n', start - 1) + 1
  const lineEnd = text.indexOf('\n', end)
  if (!/[.!?…:]["”’)]*\s*$/u.test(text.slice(lineStart, lineEnd < 0 ? text.length : lineEnd))) return false
  return !/(?:^|[.!?…:●•■_]["”’)]*\s*)["“‘(]*$/u.test(text.slice(lineStart, start))
}

/**
 * 人名、地名里小写的虚词（Vincent van Gogh、Rio de Janeiro）跟着专名算。
 * 两头都是专名才认；后面只提「van Gogh’s」的，要本篇别处出现过全名。the white van Tom drove 不受影响。
 */
function nameParticles(text, names) {
  const isName = at => names.some(([start, end]) => start <= at && at < end)
  const hits = [...text.matchAll(NAME_PARTICLE)].filter(hit => isName(hit.index + hit[0].length))
    .map(hit => ({ start: hit.index, end: hit.index + hit[0].trimEnd().length, full: /\S[ \u00a0]$/u.test(text.slice(0, hit.index)) && isName(hit.index - 2),
      key: hit[0].toLowerCase() + text.slice(hit.index + hit[0].length).match(/^[\p{L}-]+/u)[0] }))
  const known = new Set(hits.filter(hit => hit.full).map(hit => hit.key))
  return hits.filter(hit => known.has(hit.key)).map(hit => [hit.start, hit.end, 'name', null])
}

/** 中文注释前面三个词里还有标红标黄的：注释管不管到它，要人判（管到就把词组写进 glossed）。→ [{ start, end }]，start 到 end 是从那个词到注释。 */
export function noteSpansToJudge(source, tokens) {
  return [...curly(source).matchAll(NOTE)].flatMap(hit => {
    const near = tokens.filter(token => token.end <= hit.index).slice(-3)
    const first = near.find(token => token.colour && !/[.!?;:\n]/u.test(source.slice(token.end, hit.index)))
    return first ? [{ start: first.start, end: hit.index + hit[0].length }] : []
  })
}

/**
 * 一篇的逐词归类。text：各段用换行接起来的正文。judgment：passages.json 里这一篇的例外，没有就是没人核过。
 * lowercased：整份卷里小写出现过的词形（定专名用）。返回 { tokens, reviewed, changed }，start/end 是 text 里的 UTF-16 位置。
 */
export function classifyPassage(source, { family, judgment = null, lexicon, tables, lowercased = new Set() }) {
  const text = curly(source)
  const { words } = tables
  const state = judgmentState(judgment, source)
  const reviewed = state !== 'unjudged'
  const changed = state === 'changed'
  const names = []
  for (const name of [...judgment?.names ?? []].sort((a, b) => b.length - a.length)) {
    for (const hit of text.matchAll(new RegExp(`(?<![A-Za-z])${escape(curly(name))}(?![a-z])`, 'gu'))) names.push([hit.index, nameEnd(text, hit), 'name', name])
  }
  names.push(...nameParticles(text, names))
  for (const hit of text.matchAll(URL_LIKE)) names.push([hit.index, nameEnd(text, hit), 'url', null])
  const notes = new Map()
  const noteWord = (form, note) => {
    for (const other of [...lexicon.family(form), ...lexicon.family(form.split('-').at(-1)), ...(lexicon.has(form) ? [] : numberForms(form))]) if (!notes.has(other)) notes.set(other, note)
  }
  for (const hit of text.matchAll(NOTE)) noteWord(wordForm(hit[1]), hit[2])
  // 注释管的是一个词组（default mode (默认模式)）：词组里每个词都算有注释。管到哪几个词由人判，词组后面还跟着注释才算。
  for (const phrase of judgment?.glossed ?? []) {
    const hit = text.match(new RegExp(`(?<![A-Za-z])${escape(curly(phrase))}${NOTE_TAIL}`, 'u'))
    if (hit) for (const [word] of curly(phrase).matchAll(WORD)) noteWord(wordForm(word), hit[1])
  }
  for (const form of judgment?.noted ?? []) if (!notes.has(form)) notes.set(form, null)
  // 写明意思的那一句改了，这个词退回待核。
  const defined = new Map(Object.entries(judgment?.defined ?? {}))
  const sentenceShas = defined.size || judgment?.at?.length ? sentencesIn(text) : []
  const asked = (judgment?.asked ?? []).flatMap(phrase => [...text.matchAll(new RegExp(`(?<![A-Za-z])${escape(curly(phrase))}(?![A-Za-z])`, 'gu'))].map(hit => [hit.index, hit.index + hit[0].length]))
  const hints = [...text.matchAll(HINT)].map(hit => {
    const start = hit.index + hit[0].search(/[(（]/u)
    return [start, hit.index + hit[0].length]
  })
  const pinned = pinnedTokens(judgment?.at, sentenceShas, text)
  const tokens = []
  const push = (start, end, form) => {
    const token = { start, end, form }
    const guess = asked.some(inRange(start, end))
    const pin = pinned.get(start)
    Object.assign(token, pin ?? classifyWord(form, { start, end, guess }))
    if (guess) token.asked = true
    tokens.push(token)
  }
  const classifyWord = (word, { start, end, guess }) => {
    const name = names.find(inRange(start, end))
    if (name) return { class: 'excluded', why: name[2] }
    if (NUMBERS.has(word) || (word.includes('-') && word.split('-').every(part => isNumber(part)))) return { class: 'junior', why: 'list' }
    // 「Fig. 1」是图的编号，不是无花果。
    if (word === 'fig' && /^\.\s*\d/u.test(text.slice(end))) return { class: 'excluded', why: 'abbreviation' }
    const row = words.get(word)
    const is = kind => row?.[0] === kind
    if (is('number')) return { class: 'junior', why: 'list' }
    if (word.length === 1 && !['a', 'i', 'o'].includes(word)) return { class: 'excluded', why: 'abbreviation' }
    if (is('pinyin') || judgment?.pinyin?.includes(word)) return { class: 'excluded', why: 'pinyin' }
    let rank = lexicon.best(word)
    if (rank === RANK.none && /[^s]s$/u.test(word) && !row && !lexicon.derivedFrom(word)) rank = lexicon.best(word.slice(0, -1))
    if (rank === RANK.none && word.includes('’')) {
      const head = word.split('’')[0]
      rank = lexicon.best(head) < RANK.none ? lexicon.best(head) : RANK.junior
    }
    if (is('listed')) rank = RANK[row[1]]
    if (is('variant')) return { class: lexicon.best(row[1].toLowerCase()) === RANK.junior ? 'junior' : 'senior', why: 'variant', base: row[1] }
    if (rank < RANK.only3100) {
      // 没人核过的篇里，句子中间大写、整份卷没小写出现过的词典词可能是人名（Rose、Bill），先算待核。
      const surface = text.slice(start, end)
      if ((!reviewed || changed) && /^\p{Lu}/u.test(surface) && word !== 'i' && !word.startsWith('i’') && !lowercased.has(word) && !lexicon.properHead(word) && midSentenceCapital(text, start, end)) return { class: 'pending', why: 'name-or-word' }
      return { class: rank === RANK.junior ? 'junior' : 'senior', why: 'list', base: lexicon.headwordAt(word, rank) }
    }
    if (is('abbreviation')) return { class: 'excluded', why: 'abbreviation' }
    if (is('interjection')) return { class: 'excluded', why: 'interjection' }
    // 猜词题考的词不标红也不标黄。
    if (guess && is('only-3100')) return { class: 'excluded', why: 'asked' }
    if (rank === RANK.only3100) {
      if (is('listed-derived')) return { class: 'senior', why: 'only-3100-derived', base: row[1] }
      if (notes.has(word)) return { class: 'senior', why: 'only-3100-noted', note: notes.get(word) }
      if (is('only-3100')) return { class: 'senior', why: 'only-3100', ...(row[1] ? { base: row[1] } : {}), kin: lateHead(word, row[1]), colour: 'yellow' }
      return { class: 'pending', why: 'unjudged' }
    }
    if (defined.has(word)) return sentenceShas.some(item => item.sha === defined.get(word)) ? { class: 'explained', why: 'defined' } : { class: 'pending', why: 'definition-changed' }
    if (notes.has(word)) return { class: 'explained', why: 'noted', note: notes.get(word) }
    if (is('derived')) return { class: 'derived', why: 'judged', base: row[1] }
    if (is('only-3100')) return { class: 'senior', why: 'only-3100', base: row[1], kin: lateHead(word, row[1]), colour: 'yellow' }
    if (is('off')) return guess ? { class: 'excluded', why: 'asked' } : { class: 'off', why: 'off', colour: 'red', ...(row[1] ? { kin: row[1] } : {}) }
    const base = lexicon.derivedFrom(word)
    if (base) return { class: 'derived', why: 'entry', base: base.join(' + ') }
    // 句子中间大写、词典里没有的不自动算专名：9 份模拟卷里 391 处定错 10 处（Labor-minded、AI-generated），超过 1%，由人看。
    return { class: 'pending', why: 'unjudged' }
  }
  // 标黄的词是因为哪个 3100 词：变形归词头（scaling、scales 是 scale），派生、合成归它的来源（small-scale 也是 scale）；来源里 3100 词不止一个的，自己算一个。
  const lateHead = (word, base) => {
    const from = base?.split(' + ') ?? [word]
    const late = from.length > 1 ? from.filter(part => lexicon.best(part) === RANK.only3100) : from
    return late.length === 1 ? lexicon.headwordAt(late[0], RANK.only3100) : word
  }
  const isNumber = word => NUMBERS.has(word) || words.get(word)?.[0] === 'number'
  for (const hit of text.matchAll(WORD)) {
    const whole = wordForm(hit[0])
    const cut = words.get(whole)?.[0] === 'split' ? hit[0].indexOf('-') : -1
    const pieces = cut < 0 ? [[hit.index, hit[0]]] : [[hit.index, hit[0].slice(0, cut)], [hit.index + cut + 1, hit[0].slice(cut + 1)]]
    for (const [at, surface] of pieces) {
      let start = at
      const end = at + surface.length
      if (hints.some(([from, to]) => from <= start && end <= to)) continue
      let form = wordForm(surface)
      if (family === 'writing-continuation' && (form === 'paragraph' || form === 'para') && /^\s*\d\s*[:：.]/u.test(text.slice(end))) continue
      // 序数词的尾巴（21st、19th-century）、年代的 s 不是词。
      if (/\d/u.test(text[start - 1] ?? '')) {
        if (['st', 'nd', 'rd', 'th', 's'].includes(form)) continue
        if (/^(?:st|nd|rd|th)-/u.test(form)) { form = form.slice(form.indexOf('-') + 1); start += 3 }
      }
      if (form === 'g' && text.slice(start - 2, start + 2) === 'e.g.') continue
      if (form === 'e' && text.slice(start, start + 4) === 'e.g.') form = 'e.g'
      push(start, end, form)
    }
  }
  return { tokens, reviewed, changed, notes }
}

// 词典里没有的词没有变形表，注释只认单复数（biopsies（活检）管到 biopsy）。
const numberForms = form => [`${form}s`, ...(/[^aeiou]y$/u.test(form) ? [`${form.slice(0, -1)}ies`] : []), ...(/ies$/u.test(form) ? [`${form.slice(0, -3)}y`] : []),
  ...(/[^su]s$/u.test(form) ? [form.slice(0, -1)] : [])]
// 句子指纹的切句和 vocab-report/build-tables.mjs 一样，不跟索引的切句走（换了，单独定过的词会找不到原句）。
const sentencesIn = text => {
  const list = []
  let offset = 0
  for (const line of text.split('\n')) {
    for (const sentence of splitSentences(line)) list.push({ start: offset + sentence.start, end: offset + sentence.end, sha: sentenceSha(sentence.text) })
    offset += line.length + 1
  }
  return list
}
// 同一篇里同一写法既是名字又是普通词：按那一句的摘要加句内第几次（从 0 起）单独定。[form, sentenceSha, nth, class, why]
function pinnedTokens(at, sentences, text) {
  const pinned = new Map()
  for (const [surface, wanted, nth, cls, why] of at ?? []) {
    const sentence = sentences.find(item => item.sha === wanted)
    if (!sentence) continue
    const hit = [...text.slice(sentence.start, sentence.end).matchAll(new RegExp(`(?<![A-Za-z])${escape(curly(surface))}(?![A-Za-z])`, 'gu'))][nth]
    if (hit) pinned.set(sentence.start + hit.index, { class: cls, why })
  }
  return pinned
}

// ---- 句长和 FK ----

/**
 * 数音节的近似规则，只给 FK 参考用：先去掉不发音的 e，数元音串，再补上分属两个音节的相邻元音（idea、being）。
 * 和 CMU 发音词典比，37 份真题每百词差约 3 个音节。
 */
export function syllables(word) {
  const letters = word.toLowerCase().split('’')[0].replace(/[^a-z]/gu, '')
  if (letters.length <= 3) return 1
  const spoken = letters.replace(/(?<=[a-z]{2})(?:(?<![sxzcg]|sh|ch)es|(?<![dt])ed|(?<!l|[aeiouy])e|(?<=[aeiouy]l)e)$/u, '')
    .replace(/(?<=[aeiouy][^aeiouy]{1,3})e(?=(?:ly|ments?|ful|less|ness)$)/u, '')
  const runs = spoken.match(/[aeiouy]+/gu) ?? []
  const splits = spoken.match(/i(?:a(?!l$|n$|ge)|o(?!n|us)|e(?=t|n[^dc]))|(?<![qg])ua|eo(?!u|ple)|iu|(?<=[aeiou])ying|(?<=[^aeiouy])ying|[uo]ing$/gu) ?? []
  return Math.max(1, runs.length + splits.length)
}

export function reportSentences(source, family) {
  let text = curly(source)
  text = text.replace(new RegExp(`(?<=[A-Za-z])[（(][^()（）]{0,120}[${HAN}][^()（）]{0,120}[)）](?=[A-Za-z])`, 'gu'), ' ')
  text = text.replace(new RegExp(`[（(][^()（）]{0,120}[${HAN}][^()（）]{0,120}[)）]`, 'gu'), '')
  text = text.replace(/_+(?:\d+_+)?\s*(?:[(（]\s*[A-Za-z][A-Za-z’ /-]*[)）])?/gu, family === 'seven-choices' ? ' ' : ' Thing ')
  text = text.replace(/^\s*Paragraph \d\s*[:：]/gmu, '')
  text = text.replace(/(?<=[a-z,])\n(?=[a-z])/gu, ' ').replace(/([.!?])([“])(?=[A-Z])/gu, '$1 $2').replace(/(?<=[a-z ])\.(?=[A-Z])/gu, '. ')
  const out = []
  for (const raw of text.split(/\n+/u)) {
    const line = raw.replace(/\s+/gu, ' ').trim()
    // 标题、表格行没有句末标点，不算句子。
    if (!/[.!?…:;][”"’)]*$/u.test(line)) continue
    const plain = line.replace(/(?<![\p{L}\p{N}_])(Dr|Mr|Mrs|Ms|Prof|St|v|c|Jan|Feb|Oct|Nov|Dec|No)\./gu, '$1')
      .replace(/(?<![\p{L}\p{N}_])([A-Za-z])\.(?=[A-Za-z]\.|\s[A-Z][a-z]+)/gu, '$1').replaceAll('e.g.', 'eg').replaceAll('D.C.', 'DC')
    for (const sentence of plain.split(/(?<=[.!?…])[”"’]?\s+(?=[A-Z“"‘●•\d])/u)) if (/[A-Za-z]/u.test(sentence)) out.push(sentence)
  }
  return out
}

/** 最大余数法取到 0.1%，六类合计正好 100。 */
export function percentages(counts) {
  const total = VOCAB_CLASSES.reduce((sum, name) => sum + (counts[name] ?? 0), 0)
  if (!total) return null
  const exact = VOCAB_CLASSES.map(name => 1000 * (counts[name] ?? 0) / total)
  const units = exact.map(Math.floor)
  const left = 1000 - units.reduce((sum, value) => sum + value, 0)
  const order = exact.map((value, at) => at).sort((a, b) => (units[a] - exact[a]) - (units[b] - exact[b]) || a - b)
  for (const at of order.slice(0, left)) units[at] += 1
  return Object.fromEntries(VOCAB_CLASSES.map((name, at) => [name, units[at] / 10]))
}

const round1 = value => Math.round(value * 10) / 10
/** 超纲词有几个：同一家的（变形、加词缀、拼成的连字符词，家在 words.json 第二格）只算 1 个，出现几次也只算 1 个。 */
export const countOffWords = tokens => new Set(tokens.filter(token => token.class === 'off').map(token => token.kin ?? token.form)).size
export function reportStat(tokens, sentences, pendingSenses = 0) {
  const counts = Object.fromEntries(VOCAB_CLASSES.map(name => [name, 0]))
  const excluded = {}
  let yellow = 0
  for (const token of tokens) {
    if (token.class === 'excluded') excluded[token.why] = (excluded[token.why] ?? 0) + 1
    else counts[token.class] += 1
    if (token.colour === 'yellow') yellow += 1
  }
  const counted = VOCAB_CLASSES.reduce((sum, name) => sum + counts[name], 0)
  const lengths = sentences.map(sentence => (sentence.match(/[A-Za-z0-9][\p{L}\p{N}_’'.,:-]*/gu) ?? []).length)
  const spoken = sentences.flatMap(sentence => sentence.match(/[A-Za-z]+(?:’[a-z]+)?/gu) ?? [])
  const total = lengths.reduce((sum, length) => sum + length, 0)
  return {
    counted, counts, pct: percentages(counts), offWords: countOffWords(tokens), yellow, excluded, pendingWords: counts.pending, pendingSenses,
    sentences: sentences.length, avgSentence: lengths.length ? round1(total / lengths.length) : null, longest: lengths.length ? Math.max(...lengths) : null,
    fk: spoken.length ? round1(0.39 * spoken.length / sentences.length + 11.8 * spoken.reduce((sum, word) => sum + syllables(word), 0) / spoken.length - 15.59) : null,
  }
}
/** ready 可以给看比例和标色；partial 待核太多，只写还有几个词没核；none 没有正文。 */
const statusOf = stat => !stat.counted ? 'none' : stat.pendingWords > stat.counted * PENDING_LIMIT ? 'partial' : 'ready'

// ---- 课本释义（对照来源） ----

/** 一条课本释义拆成几项：原文照留（省略号、中文括注都不动），只去掉词性和英文说明。 */
export function glossItems(gloss) {
  const text = String(gloss ?? '').replace(new RegExp(`[（(［[][^）)\\]］${HAN}]*[）)\\]］]`, 'gu'), '')
    .replace(new RegExp(`(?<![A-Za-z])(?:[a-z]+\\.\\s*)+(?=[（${HAN}…]|$)`, 'gu'), '')
  const items = []
  let depth = 0
  let current = ''
  for (const char of text) {
    if ('（('.includes(char)) depth += 1
    else if ('）)'.includes(char)) depth = Math.max(0, depth - 1)
    if ('；;'.includes(char) && !depth) { items.push(current.trim()); current = '' } else current += char
  }
  return [...items, current.trim()].filter(Boolean)
}
/** 词典里的释义只取头一项，去掉中文括注。 */
export const firstGloss = gloss => glossItems(String(gloss ?? '').replace(/（[^）]*）/gu, ''))[0] ?? ''

/** 人教初中旧版五册的单词释义：词条编号 → 学过的意思，几册都有就按册序合着、去重（BUB-643 的词表，不参与匹配）。 */
export function readJuniorGlosses(rootDir) {
  const { words } = JSON.parse(readFileSync(path.join(rootDir, 'server/vocabulary-data/pep-junior-lists-v1.json'), 'utf8'))
  const map = new Map()
  for (const { book, phrase, proper, glossZh, entryIds } of words) {
    if (!book.startsWith('old-') || phrase || proper) continue
    for (const entryId of entryIds) map.set(entryId, mergeGlosses(map.get(entryId), glossZh.split('\u3000')))
  }
  return map
}
/** 新的释义拆开后并进已有的，一样的不重复。 */
const mergeGlosses = (list = [], glosses) => [...new Set([...list, ...glosses.flatMap(glossItems)])]

const PACK_CHECK_MS = 60_000
/**
 * 人教高中课本的释义：读服务器上已有的单元包（server/unit-pack/store.mjs，导题账号上传，不进 git），不另开写入接口。
 * 单元包本身多半只给员工看，但「学过的意思」这一行会员也给（Owner 2026-12-23）：这里只取词头和中文释义，别的内容不出去。只留表里用得到的词头；目录里哪个文件变了就重读。没有单元包时为空，页面不出「学过的意思」。
 */
export function createTextbookGlosses({ now = () => Date.now() } = {}) {
  let kept = null
  return function* glosses(directory, headwords) {
    if (!directory) return { signature: 'none', map: new Map() }
    if (kept?.directory === directory && kept.headwords === headwords && now() - kept.checkedAt < PACK_CHECK_MS) return kept
    let files = []
    try {
      files = readdirSync(directory).filter(name => /^[a-z0-9-]+\.json$/u.test(name)).map(name => {
        const { mtimeMs, size } = statSync(path.join(directory, name))
        return [name, mtimeMs, size]
      })
    } catch { /* 目录还没建：当没有单元包 */ }
    const signature = sha(JSON.stringify(files))
    if (kept?.directory === directory && kept.headwords === headwords && kept.signature === signature) {
      kept.checkedAt = now()
      return kept
    }
    const packs = []
    for (const [name] of files) {
      yield
      try {
        const pack = JSON.parse(readFileSync(path.join(directory, name), 'utf8'))
        const items = (pack.words ?? []).flatMap(word => word.isPhrase ? [] : word.textbookItems ?? [])
          .filter(item => !item.isPhrase && item.glossZh && headwords.has(String(item.headword).toLowerCase()))
          .map(({ headword, glossZh }) => [headword.toLowerCase(), glossZh])
        packs.push([bookOrder(name), pack.unit?.order ?? 0, items])
      } catch { /* 坏文件单元页会报，这里跳过 */ }
    }
    packs.sort((a, b) => a[0] - b[0] || a[1] - b[1])
    const map = new Map()
    for (const [headword, gloss] of packs.flatMap(([, , items]) => items)) {
      map.set(headword, mergeGlosses(map.get(headword), [gloss]))
    }
    kept = { directory, headwords, signature, map, checkedAt: now() }
    return kept
  }
}
const bookOrder = name => (name.startsWith('b') ? 0 : 10) + Number(name[1])

// ---- 一份卷的报告 ----

const REPORT_CACHE = 40
/**
 * steps(index, { paperId, version, viewer, lexicon, textbookDir }) → 报告或 null（没有这份卷、版本对不上、看不到）。
 * 中文释义不在这里：here / taughtFrom 是义项编号，主线程从已载好的词典补；taught 只有课本释义。
 * 整份在同一个读事务里读完：分步让出时写入线程可能提交，不能把两个版本拼在一起。index 要是报告专用的连接。
 */
export function createVocabReports({ rootDir, tables = null, reference = null, now } = {}) {
  let loaded = tables
  let compare = reference && vocabReference(reference)
  let headwords = null
  let junior = null
  const seniorGlosses = createTextbookGlosses({ now })
  const cache = new Map()
  return { *steps(index, args) {
    if (!index?.db) return null
    index.db.exec('BEGIN')
    try {
      return yield* read(index, args)
    } finally {
      try { index.db.exec('ROLLBACK') } catch { /* 读盘失败时 SQLite 已经自己回滚 */ }
    }
  } }
  function* read(index, { paperId, version = null, viewer, lexicon, textbookDir = null }) {
    loaded ??= sharedVocabTables(rootDir)
    headwords ??= new Set(Object.values(loaded.unfamiliar).filter(item => item.headword).map(item => item.headword))
    junior ??= readJuniorGlosses(rootDir)
    compare ??= readVocabReference(rootDir)
    const db = index.db
    const paper = db.prepare('SELECT version_name, title, short_title, publication_digest, visibility, indexed_at, status FROM paper_index WHERE paper_id = ?').get(paperId)
    if (!paper || paper.status !== 'indexed' || (version && version !== paper.version_name) || (paper.visibility !== 'public' && !viewer?.staff)) return null
    const textbook = yield* seniorGlosses(textbookDir, headwords)
    const key = JSON.stringify([paperId, paper.version_name, paper.publication_digest, paper.indexed_at, index.generation ?? null, loaded.version, textbook.signature])
    const cached = cache.get(key)
    if (cached) {
      cache.delete(key)
      cache.set(key, cached)
      return cached
    }
    const passages = readPassages(db, paperId)
    yield
    const senseRows = passages.size ? yield* readSenseRows(db, paperId, passages) : new Map()
    const result = yield* reportSteps({ paperId, passages, senseRows, lexicon, tables: loaded, textbook: textbook.map, junior, shape: paperShape(db, paperId) })
    const { shape, ...body } = result
    const listening = yield* listeningSteps(db, { paperId, lexicon, tables: loaded, textbook: textbook.map, junior })
    const report = { schema: VOCAB_REPORT_SCHEMA, rulesVersion: loaded.version, paperId, versionName: paper.version_name, shortTitle: paper.short_title ?? paper.title ?? null, ...body,
      compare: compare(paperId, measuredReport(result)), ...(shape ? { shape } : {}), ...(listening ? { listening } : {}) }
    cache.set(key, report)
    while (cache.size > REPORT_CACHE) cache.delete(cache.keys().next().value)
    return report
  }
}

/** 听力在 passages.json 里的键：卷号:listening，一份卷的两节合成一篇。 */
export const LISTENING_FAMILY = 'listening'
/** 听力要判的正文：题干、选项、录音稿，按底座的次序。判词的稿子和这里取同一份，指纹才对得上。 */
export const listeningBlocks = (db, paperId) => db.prepare(`SELECT block_key, ordinal, group_id, question_id, option_label, block_kind, paragraph_id, source_sentence_id, text, block_hash FROM block
  WHERE paper_id = ? AND group_type LIKE 'listening%' AND block_kind IN ('stem', 'question', 'option', 'transcript') ORDER BY ordinal`).all(paperId)

/**
 * 听力的标色（BUB-776）：题干、选项和录音稿。单独一项，不进 passages：整卷的个数、占比、句长，和真题比的数，报告页的篇目都不算它。
 * 归类和别的篇走同一段代码；专名也只在听力里认，不改别的篇。没判完的只给 status，页面不出开关。
 */
function* listeningSteps(db, { paperId, lexicon, tables, textbook, junior }) {
  const blocks = listeningBlocks(db, paperId)
  if (!blocks.length) return null
  yield
  const passages = new Map([[LISTENING_FAMILY, { groupId: LISTENING_FAMILY, family: LISTENING_FAMILY, blocks }]])
  const judged = tables.passages[`${paperId}:${LISTENING_FAMILY}`]
  const senseRows = judged ? yield* readSenseRows(db, paperId, passages, { listening: true }) : new Map()
  const { passages: [{ status, tokens, senses }] } = yield* reportSteps({ paperId, passages, senseRows, lexicon, tables, textbook, junior })
  if (!judged || status !== 'ready') return { status: status === 'none' ? 'none' : 'partial', blocks: [], tokens: [], senses: [] }
  return {
    status,
    blocks: blocks.map(block => block.block_kind === 'transcript'
      ? { groupId: block.group_id, segmentId: block.paragraph_id, sentenceId: block.source_sentence_id }
      : { groupId: block.group_id, question: questionNumber(block.question_id), ...(block.block_kind === 'option' ? { option: block.option_label } : {}) }),
    // 录音稿的词卡不走卷面的点词接口，这一处判过的本文义在这里带上。
    tokens: tokens.filter(token => token.colour).map(token => {
      const row = senseRows.get(blocks[token.block].block_key)?.find(item => item.start === token.start && item.end === token.end && item.senseId && !item.inPhrase)
      return row ? { ...token, senseId: row.senseId } : token
    }),
    senses,
  }
}
// 题号取题目编号里最后一串数字（question:paper-…:21、question-…-21）。
const questionNumber = id => Number(String(id ?? '').split('#')[0].match(/\d+/gu)?.at(-1)) || null

// 正文段落（block_kind = 'paragraph'）；阅读、七选五另取选项和题干各几个词。完形选项、语法填空答案不读。
function readPassages(db, paperId) {
  const passages = new Map()
  for (const row of db.prepare(`SELECT block_key, group_id, paragraph_id, text, block_hash FROM block
      WHERE paper_id = ? AND block_kind = 'paragraph' ORDER BY ordinal`).all(paperId)) {
    const family = reportFamilyOf(row.group_id)
    if (!family) continue
    if (!passages.has(row.group_id)) passages.set(row.group_id, { groupId: row.group_id, family, blocks: [] })
    passages.get(row.group_id).blocks.push(row)
  }
  for (const row of db.prepare(`SELECT group_id, question_id, block_kind, option_label, text FROM block
      WHERE paper_id = ? AND block_kind IN ('option', 'bank', 'stem', 'question') ORDER BY ordinal`).all(paperId)) {
    const passage = passages.get(row.group_id)
    if (!passage || !(passage.family.startsWith('reading-') || passage.family === 'seven-choices')) continue
    const words = choiceWords(row.text)
    if (row.block_kind === 'stem' || row.block_kind === 'question') { passage.stemWords = (passage.stemWords ?? 0) + words; continue }
    passage.choices ??= new Map()
    const question = row.block_kind === 'bank' ? null : questionNumber(row.question_id)
    if (!passage.choices.has(question)) passage.choices.set(question, [])
    passage.choices.get(question).push(words)
  }
  return new Map([...passages].sort(([, a], [, b]) => FAMILY_ORDER.indexOf(a.family) - FAMILY_ORDER.indexOf(b.family)))
}

/** 阅读多出第五篇（以后换了题型结构）时给个名字，只和同样的真题比。 */
const paperShape = (db, paperId) => {
  const extra = db.prepare("SELECT DISTINCT group_id FROM block WHERE paper_id = ? AND block_kind = 'paragraph'").all(paperId)
    .map(row => /reading[.-]([e-z])$/u.exec(row.group_id)?.[1]).filter(Boolean).sort()
  return extra.length ? `reading-a-to-${extra.at(-1)}` : null
}

/** 正文段落里单词词条的行，按块分。role 只认 passage：万一答案词形挂到正文块上也不读。听力连题干、选项一起读。 */
function* readSenseRows(db, paperId, passages, { listening = false } = {}) {
  const skipped = new Set(db.prepare('SELECT entry_id FROM sense_skip_entry').all().map(row => row.entry_id))
  const parts = judgedPhraseParts(db, paperId, { role: listening ? null : 'passage' })
  yield
  const rows = new Map()
  const query = db.prepare(`SELECT o.sentence, o.sentence_start, o.start_cp, o.end_cp, o.entry_id, o.sense_id, o.ambiguous, e.kind
    FROM occurrence o JOIN entry e ON e.entry_id = o.entry_id
    WHERE o.paper_id = ? AND o.ordinal = ? AND o.block_key = ? AND o.role ${listening ? "<> 'answer'" : "= 'passage'"}`)
  const ordinals = new Map(listening ? [...passages.values()].flatMap(({ blocks }) => blocks.map(row => [row.block_key, row.ordinal]))
    : db.prepare("SELECT block_key, ordinal FROM block WHERE paper_id = ? AND block_kind = 'paragraph'").all(paperId).map(row => [row.block_key, row.ordinal]))
  for (const { blocks } of passages.values()) {
    for (const { block_key: blockKey } of blocks) {
      rows.set(blockKey, query.all(paperId, ordinals.get(blockKey), blockKey).filter(row => row.kind !== 'phrase').map(row => ({
        entryId: row.entry_id, senseId: row.ambiguous ? null : row.sense_id, start: row.sentence_start + row.start_cp, end: row.sentence_start + row.end_cp,
        // 这一处是某个已判短语的固定词（picked up）：意思归短语，单词的生义不列。
        inPhrase: coveredByParts(parts, blockKey, row.sentence, row.start_cp, row.end_cp),
        waived: row.sense_id === null && skipped.has(row.entry_id),
      })))
      yield
    }
  }
  return rows
}

const codePoints = text => {
  if (!/[\u{10000}-\u{10ffff}]/u.test(text)) return at => at
  const map = []
  let count = 0
  for (const char of text) { for (let i = 0; i < char.length; i += 1) map.push(count); count += 1 }
  map.push(count)
  return at => map[at]
}

/** 选项平均词数：阅读至少两题八个选项、七选五七个都在才算，录了一半的不算。 */
function choiceStat({ family, choices }) {
  const lengths = [...choices?.values() ?? []].flat()
  if (lengths.length < (family === 'seven-choices' ? 7 : 8)) return null
  return { count: lengths.length, words: lengths.reduce((sum, length) => sum + length, 0), average: round1(lengths.reduce((sum, length) => sum + length, 0) / lengths.length) }
}

/** 这一段切好的句子（码位），卷面跳回用：第几句（从 1 起）、句内起止，口径同契约第 3 节。 */
function sentencePlaces(text, cp) {
  const list = indexSentences(text).map(({ start, end, text: sentence }, at) => {
    const lead = sentence.length - sentence.trimStart().length
    return { number: at + 1, from: cp(start + lead), to: cp(end), text: sentence.trim() }
  })
  return (start, end) => {
    const hit = list.find(item => item.from <= start && end <= item.to)
    return hit ? { sentence: hit.number, sentenceStart: hit.from, hit } : {}
  }
}
/** 词前后各带三十来个字母，按词切齐。 */
function quoteOf(sentence, start, end) {
  const points = [...sentence]
  const before = points.slice(0, start).join('')
  const after = points.slice(end).join('')
  const head = before.length > 40 ? `…${before.slice(-36).replace(/^\S*\s/u, '')}` : before
  const tail = after.length > 44 ? `${after.slice(0, 40).replace(/\s\S*$/u, '')}…` : after
  return [head, tail]
}

/** 整份卷里小写出现过的词形。 */
export function lowercasedForms(texts) {
  const forms = new Set()
  for (const text of texts) for (const [word] of curly(text).matchAll(WORD)) if (word === word.toLowerCase()) forms.add(wordForm(word))
  return forms
}

export function* reportSteps({ paperId, passages, senseRows, lexicon, tables, textbook = new Map(), junior = new Map(), shape = null }) {
  const texts = new Map([...passages].map(([groupId, { blocks }]) => [groupId, blocks.map(block => block.text).join('\n')]))
  const lowercased = lowercasedForms(texts.values())
  yield
  const all = { tokens: [], sentences: [], pendingSenses: 0, unfamiliar: 0, reviewed: true }
  const out = []
  for (const [groupId, passage] of passages) {
    const { family, blocks } = passage
    const text = texts.get(groupId)
    const judgment = tables.passages[`${paperId}:${family}`] ?? null
    const { tokens, reviewed, changed, notes } = classifyPassage(text, { family, judgment, lexicon, tables, lowercased })
    const sentences = reportSentences(text, family)
    yield
    const listed = []
    const senses = []
    let pendingSenses = 0
    let offset = 0
    let at = 0
    for (const [number, block] of blocks.entries()) {
      const end = offset + block.text.length
      const cp = codePoints(block.text)
      // 位置：第几段（blocks 里的序号）+ 段内起止，单位是码位，和出现索引（契约第 3 节）一致。
      const place = { block: number }
      const inSentence = sentencePlaces(block.text, cp)
      const inBlock = []
      while (at < tokens.length && tokens[at].start < end) {
        const token = tokens[at++]
        const spot = { ...place, start: cp(token.start - offset), end: cp(token.end - offset) }
        inBlock.push({ token, spot })
        if (token.class === 'junior') continue
        const word = text.slice(token.start, token.end)
        const { hit: _, ...sentence } = inSentence(spot.start, spot.end)
        listed.push({ ...spot, ...sentence, word, nth: wordOrdinal(block.text, word, token.start - offset), class: token.class, why: token.why, ...(token.base ? { base: token.base } : {}), ...(token.kin ? { kin: token.kin } : {}), ...(token.colour ? { colour: token.colour } : {}),
          ...(token.asked ? { asked: true } : {}) })
      }
      // 生义只看课标词；专名、猜词题考的词、本篇注释过的词不算。
      const seen = new Map()
      let cursor = 0
      for (const row of [...senseRows.get(block.block_key) ?? []].sort((a, b) => a.start - b.start)) {
        if (row.inPhrase || !(lexicon.rankOfEntry(row.entryId) <= RANK.senior)) continue
        while (cursor < inBlock.length && inBlock[cursor].spot.end <= row.start) cursor += 1
        const hit = inBlock[cursor]
        if (!hit || hit.spot.start > row.start || hit.spot.end < row.end) continue
        if (['excluded', 'explained'].includes(hit.token.class) || hit.token.asked || notes.has(hit.token.form)) continue
        const known = row.senseId ? tables.judged.get(row.senseId) : undefined
        const state = known === undefined ? (row.waived ? null : 'pending') : known ? 'unfamiliar' : 'familiar'
        const spotKey = `${row.start}:${row.end}`
        const before = seen.get(spotKey)
        if (state && (!before || before === 'pending')) seen.set(spotKey, state)
        if (state !== 'unfamiliar') continue
        const item = tables.unfamiliar[row.senseId]
        const points = [...block.text]
        const word = points.slice(row.start, row.end).join('')
        const { hit: around, ...sentence } = inSentence(row.start, row.end)
        senses.push({ ...place, start: row.start, end: row.end, ...sentence, ...(around ? { quote: quoteOf(around.text, row.start - around.from, row.end - around.from) } : {}), word, nth: wordOrdinal(block.text, word, points.slice(0, row.start).join('').length), senseId: row.senseId, by: item.by,
          ...(item.taught ? { taughtFrom: item.taught }
            : { taught: mergeGlosses(item.by === 'pep-junior-old' ? junior.get(item.from ?? row.senseId.split('#')[0]) : [], textbook.get(item.headword) ?? []).join('；') || null }) })
      }
      for (const state of seen.values()) if (state === 'pending') pendingSenses += 1
      offset = end + 1
    }
    const choices = choiceStat(passage)
    const stat = { ...reportStat(tokens, sentences, pendingSenses), unfamiliar: senses.length,
      words: blocks.reduce((sum, block) => sum + textWords(block.text), 0), choices, stemWords: passage.stemWords ?? 0 }
    const questions = choices && family !== 'seven-choices' ? [...passage.choices].map(([number, lengths]) => ({ number, lengths })) : []
    out.push({ groupId, family, status: statusOf(stat), reviewed, ...(changed ? { changed: true } : {}), stat,
      blocks: blocks.map(block => ({ paragraphId: block.paragraph_id, blockHash: block.block_hash })), tokens: listed, senses, ...(questions.length ? { questions } : {}) })
    all.tokens.push(...tokens)
    all.sentences.push(...sentences)
    all.pendingSenses += pendingSenses
    all.unfamiliar += senses.length
    all.reviewed &&= reviewed
    yield
  }
  // 四篇阅读的正文、题干、选项一共多少词；少一篇、有一篇正文没有英文词、选项没录全，都不给。
  const readings = out.filter(item => /^reading-[a-d]$/u.test(item.family))
  const readingLoad = readings.length === 4 && readings.every(item => item.stat.choices && item.stat.words)
    ? readings.reduce((sum, { stat: { words, choices, stemWords } }) => sum + words + choices.words + stemWords, 0) : null
  const stat = { ...reportStat(all.tokens, all.sentences, all.pendingSenses), unfamiliar: all.unfamiliar, readingLoad }
  return { paper: { status: statusOf(stat), reviewed: all.reviewed, stat }, passages: out, ...(shape ? { shape } : {}) }
}

/** 主线程补中文释义：glossOf(senseId) 从已载好的词典取。不改 worker 给的对象。 */
export function withSenseGlosses(report, glossOf) {
  const withGlosses = passage => ({ ...passage, senses: passage.senses.map(({ taughtFrom, ...sense }) => ({
    ...sense, here: glossOf(sense.senseId) ?? null,
    taught: taughtFrom ? [...new Set(taughtFrom.map(id => firstGloss(glossOf(id))).filter(Boolean))].join('；') || null : sense.taught ?? null,
  })) })
  return { ...report, passages: report.passages.map(withGlosses), ...(report.listening ? { listening: withGlosses(report.listening) } : {}) }
}
