import { readFileSync, readdirSync } from 'node:fs'
import { readFile, readdir } from 'node:fs/promises'
import path from 'node:path'
import { splitSentences } from '../../shared/paper-selection/segmentation.mjs'
import { lemmaTable } from '../../scripts/paper-dictionary/sense-judge/blankLeak.mjs'
import { isErrorCorrectionGroup, isStemExample, LEADING_MARK, leadingBlankLength, readableExamples, startsMidSentence } from './exampleRules.mjs'
import { codePointOffset, hashPhraseBlock, locatePhraseOccurrence, normalizePhraseText } from '../../shared/paper-dictionary/phraseOccurrence.mjs'
import { createBoundedLru } from '../paper-translation/boundedLru.mjs'
import { gaokaoHeadwordVariants } from './gaokao.mjs'
import { createOtterSearch, createOtterSearchSteps, normalizeSearch } from './otterSearch.mjs'
import { nounPossessiveBase } from '../../shared/paper-dictionary/nounPossessive.mjs'
import { otherSpellings } from '../../shared/paper-dictionary/otherSpellings.mjs'
import { spelledForms, withoutAccents } from '../../shared/paper-dictionary/spelledForms.mjs'
import { offSyllabusTier } from '../../shared/paper-dictionary/strayWord.mjs'
import { listsBaseFirst, readFormBases } from './formBases.mjs'
import { phraseContentWords } from './phraseWords.mjs'
import { createEntryRedirects } from './entryRedirects.mjs'
import { wordPartsOf } from './otterEntryProjection.mjs'
import { createExtraEntryCards, isExtraEntryId } from './extraEntryCards.mjs'
import { shortPaperTitle } from '../../shared/paper-title/shortPaperTitle.mjs'
import { formAltsOf } from '../../shared/paper-dictionary/formOnlySenseMatch.mjs'

// 卷子短名已搬到 shared/paper-title（听力题本也用）；这里保留转出口，按旧位置引用的分支照样能用。
export { shortPaperTitle }
import { markExample } from './exampleMark.mjs'
import { firstWordOf, ownWordOf, wordSenseInPhrase } from './phraseWordSense.mjs'
import { SHARED_FORMS, sharedFormSide } from '../../shared/paper-dictionary/sharedForms.mjs'
import { isStandardSearchForm, lookupSearchForms } from './store.mjs'
import { runStepsSync } from './steps.mjs'

const normalize = (text) => text.normalize('NFC').trim()
export const cleanExample = (text) => text.trim().replace(LEADING_MARK, '')
const shownText = ({ text, source }) => cleanExample([...text].slice(leadingBlankLength(text, source?.groupId)).join(''))
export const occurrenceKey = (...parts) => JSON.stringify(parts)
// 单词义项的释义里写在括号里的短语：「按自己的方式或条件（on one's own terms）」。这种短语没有自己的词条，查它要能进这个单词（BUB-611）。
const GLOSS_PHRASE = /（((?:[a-z'’-]+ )+[a-z'’-]+)）/gu
const OWNERS = /\b(?:my|your|his|her|its|our|their|someone's|sb's)\b/gu
const glossPhraseKey = text => normalizeSearch(text).replace(OWNERS, "one's").replace(/\bsomeone\b/gu, 'sb').replace(/\bsomething\b/gu, 'sth')
export const OTTER_OCCURRENCE_CACHE_SIZE = 40
export const validOccurrencePaperId = id => typeof id === 'string' && /^paper-[a-zA-Z0-9-]+$/u.test(id)

export function leafLocator(leaf) {
  if (leaf.kind === 'option') return leaf.id.replace(/:([^:]+)$/, '#option=$1')
  if (leaf.kind === 'option-bank') return `option-bank:${leaf.id}`
  return leaf.id
}

const PLACEHOLDERS = new Set(['sb', 'sth', 'somebody', 'something', 'someone', 'doing', 'oneself', 'one', "one's"])

export function readOtterOccurrence(stream, word) {
  const leaf = stream.leaves.find(item => item.start <= word.start && item.end >= word.end)
  if (!leaf) return null
  const sentences = splitSentences(stream.text.slice(leaf.start, leaf.end))
  const index = sentences.findIndex(item => item.start <= word.start - leaf.start && item.end >= word.end - leaf.start)
  if (index < 0) return null
  const sentence = sentences[index]
  const start = word.start - leaf.start - sentence.start
  const end = word.end - leaf.start - sentence.start
  return { leaf, sentence: sentence.text, sentenceNumber: index + 1, start, end }
}

const SECTION_LABELS = {
  cloze: '完形填空',
  'grammar-fill': '语法填空',
  'listening.long-form': '听力',
  'listening.short-dialogue': '听力',
  'seven-choices': '七选五',
  'writing-application': '应用文写作',
  'writing-continuation': '读后续写',
  'writing-short-error-correction': '短文改错',
}
// 题组的短名：阅读 A–D 单独标字母，其余按题型（听力、完形填空……）。
export function sectionLabel(groupId) {
  const reading = /(?:^|[:-])reading-([a-d])$/i.exec(groupId)?.[1]?.toUpperCase()
  return reading ? `阅读 ${reading}` : SECTION_LABELS[String(groupId).split(':').at(-1)]
}

/** 出处：「卷名 · 题型」，例句、出现索引和词典第二档共用。 */
export function exampleSourceLabel(paperId, paperTitle, groupId) {
  return [shortPaperTitle(paperId, paperTitle), sectionLabel(groupId)].filter(Boolean).join(' · ')
}

function prepareEntry(entry, highlights) {
  for (const sense of entry.senses) {
    const shown = sense.examples.filter(example => !isStemExample(example) && !isErrorCorrectionGroup(example.source?.groupId)
      && !startsMidSentence(shownText(example)))
    sense.examples = readableExamples(shown, { textOf: shownText,
      isOption: example => example.source?.locator?.option !== undefined })
    for (const example of sense.examples) {
      const { paperId, paperTitle, groupId } = example.source
      const ranges = highlights?.[occurrenceKey(sense.senseId, example.exampleId)]
      if (ranges) example.highlightRanges = ranges
      markExample(example, entry, shownText(example))
      example.source.label = exampleSourceLabel(paperId, paperTitle, groupId)
    }
  }
  return entry
}

function readOptional(read, fallback) {
  try {
    return read()
  } catch (error) {
    if (error.code === 'ENOENT') return fallback
    throw error
  }
}

const OTTER_VOCABULARY_FILE = 'server/vocabulary-data/gaokao-frequency-source-content-v1.json'
const CURRICULUM_TAGS = new Set(['initial', 'required', 'elective'])

/** 课标档：高考词表里 curriculumTag 为 initial / required / elective 的词头（各变体折叠后）→ 档名。 */
export function curriculumLevelsOf(source) {
  const levels = new Map()
  for (const { headword, curriculumTag } of source?.entries ?? []) {
    if (!CURRICULUM_TAGS.has(curriculumTag)) continue
    for (const { folded } of gaokaoHeadwordVariants(headword)) if (!levels.has(folded)) levels.set(folded, curriculumTag)
  }
  return levels
}

// 词条文件里判义要的部分（词头、义项）；判义队列和词典共用这一份（BUB-491）。
export function senseEntryOf({ entryId, kind = 'word', headword, senses = [], variants = [], forms = [] }) {
  if (!entryId) return null
  // form：只用于某个词形的义项（分词形容词义，如 developed「发达的」挂在 w:develop 下，BUB-518）；小写表面形式。
  // formAlts：用词条自己的拼写变体换出的另一种拼法（organised → organized），判义按它们停用近邻/单义项直判（规划 12-20）。
  // 没有 form 的义项不出这两个字段。
  const owner = { headword, variants, forms }
  return { entryId, kind, headword, senses: senses.map(({ senseId, pos = null, glossZh = '', folded = false, form }) => {
    const sense = { senseId, pos, glossZh, folded: Boolean(folded) }
    if (typeof form !== 'string' || !form) return sense
    const alts = formAltsOf(owner, form)
    return { ...sense, form: form.toLowerCase(), ...(alts.length ? { formAlts: alts } : {}) }
  }) }
}

/**
 * 词条小卡里 searchEntries、senseEntries 都没有的几样：音标、是否标着超纲、各义项的次数（真题、模拟交替排）。
 * 小卡给本卷词汇这类「一次要几百个词条、但不看例句」的地方用：词条文件平均 8 KB，大半是例句；一份卷约 900 个词条，
 * 超过 fileEntry 的 300 条缓存，逐个读文件要在主线程卡 0.3–1.6 秒（BUB-554）。
 */
const cardRestOf = ({ ipa, outOfSyllabus, pronunciations = [], senses = [] }) => ({ ipa, outOfSyllabus,
  // 只有几种读音的词才带读音表：按意思挑音标用（BUB-781）。
  ...(pronunciations.length > 1 ? { pronunciations: pronunciations.map(({ pronunciationId, ipa, label, surfaces }) => ({ pronunciationId, ipa, label, ...(surfaces ? { surfaces } : {}) })),
    senseReadings: senses.map(({ pronunciationId }) => pronunciationId) } : {}),
  senseCounts: senses.flatMap(({ counts }) => [counts?.gaokao ?? 0, counts?.mock ?? 0]) })

// 搜索里算「常见词」用的高考词表词头（各变体折叠后）。
const commonWordsOf = vocabulary => new Set((vocabulary?.entries ?? []).flatMap(({ headword }) =>
  gaokaoHeadwordVariants(headword).map(({ folded }) => normalizeSearch(folded))))

const otterDataDir = rootDir => path.join(rootDir, 'server', 'paper-dictionary', 'otter-data')

// 超纲词条和还原用的词形表（BUB-595）；词形表随代码部署，按本模块的位置找。没有超纲词条文件就不用词形表。
const extraFile = dir => path.join(dir, 'extra-entries.json')
const LEMMA_FILE = path.join(import.meta.dirname, '../../shared/paper-dictionary/data/ecdict-lemmas.json')

// 词条里标错的词形：been 不是 bee 的复数，skies 不是 ski 的三单。它们把 been（865 处）、skies 变成两个词条共用的词形，点了查不到。
// 只在查词这边不认；词条文件要改的话出现索引会重建，留给下一次重建一起改（BUB-595）。
const ACRONYM = /^\p{Lu}{2,}s?$/u
const WRONG_FORMS = { 'w:bee': ['been'], 'w:ski': ['skies'] }

function entryFileNames(entriesDir) {
  return readOptional(() => readdirSync(entriesDir), []).filter(name => name.endsWith('.json')).sort()
}

export function openOtterDictionary(rootDir) {
  const dir = otterDataDir(rootDir)
  const build = createOtterBuilder(rootDir)
  for (const name of entryFileNames(build.entriesDir)) build.add(name, JSON.parse(readFileSync(path.join(build.entriesDir, name), 'utf8')))
  const index = readOptional(() => JSON.parse(readFileSync(path.join(dir, 'occurrences', 'index.json'), 'utf8')), {})
  const vocabulary = readOptional(() => JSON.parse(readFileSync(path.join(rootDir, OTTER_VOCABULARY_FILE), 'utf8')), { entries: [] })
  const doc = readOptional(() => JSON.parse(readFileSync(extraFile(dir), 'utf8')), null)
  const breakdowns = readOptional(() => JSON.parse(readFileSync(path.join(dir, 'word-breakdowns.json'), 'utf8')).words, {})
  const extras = createExtraEntryCards({ doc, lemmas: doc ? JSON.parse(readFileSync(LEMMA_FILE, 'utf8')).lemmas : {}, breakdowns })
  return runStepsSync(build.finishSteps(index, vocabulary, null, extras))
}

// Each file takes four trips through the event loop (open, stat, read, close). While index builds
// hold the loop in 8 ms slices, 64 files at a time took 21-25 s in production (BUB-559).
const READ_BATCH = 256

/**
 * BUB-491: the same dictionary, read without holding the event loop. The entry files (~6,200, ~45 MB) are read
 * asynchronously READ_BATCH at a time and parsed one by one, yielding every `sliceMs` of parsing. `stats` gets the
 * total time, the parsing slices and the longest one (time spent waiting for the disk is not a slice).
 * The server passes its turn queue as `pause` and `rest` (BUB-559): `rest` before waiting for the disk, then
 * `pause` before parsing again. The next batch is read while the current one is parsed.
 */
export async function openOtterDictionaryAsync(rootDir, { sliceMs = 5, pause = () => new Promise(resolve => setImmediate(resolve)),
  rest = () => {}, stats = {} } = {}) {
  const started = performance.now()
  const dir = otterDataDir(rootDir)
  const build = createOtterBuilder(rootDir)
  Object.assign(stats, { slices: 0, maxSliceMs: 0, files: 0 })
  let sliceStart = performance.now()
  const endSlice = () => {
    stats.slices += 1
    stats.maxSliceMs = Math.max(stats.maxSliceMs, performance.now() - sliceStart)
  }
  const optionalText = file => readFile(file, 'utf8').catch(error => {
    if (error.code === 'ENOENT') return null
    throw error
  })
  const names = await readdir(build.entriesDir).then(all => all.filter(name => name.endsWith('.json')).sort(), error => {
    if (error.code === 'ENOENT') return []
    throw error
  })
  const read = at => {
    const texts = Promise.all(names.slice(at, at + READ_BATCH).map(name => readFile(path.join(build.entriesDir, name), 'utf8')))
    texts.catch(() => {}) // reported where it is awaited
    return texts
  }
  let next = read(0)
  for (let at = 0; at < names.length; at += READ_BATCH) {
    const batch = names.slice(at, at + READ_BATCH)
    rest()
    const texts = await next
    next = read(at + READ_BATCH)
    await pause()
    sliceStart = performance.now()
    for (let i = 0; i < texts.length; i += 1) {
      build.add(batch[i], JSON.parse(texts[i]))
      stats.files += 1
      if (performance.now() - sliceStart >= sliceMs) {
        endSlice()
        await pause()
        sliceStart = performance.now()
      }
    }
    endSlice()
  }
  rest()
  const [indexText, vocabularyText, extraText, breakdownText] = await Promise.all([
    optionalText(path.join(dir, 'occurrences', 'index.json')), optionalText(path.join(rootDir, OTTER_VOCABULARY_FILE)),
    optionalText(extraFile(dir)), optionalText(path.join(dir, 'word-breakdowns.json')),
  ])
  const lemmaText = extraText === null ? null : await readFile(LEMMA_FILE, 'utf8')
  await pause()
  sliceStart = performance.now()
  const index = indexText === null ? {} : JSON.parse(indexText)
  const vocabulary = vocabularyText === null ? { entries: [] } : JSON.parse(vocabularyText)
  endSlice()
  await pause()
  sliceStart = performance.now()
  const doc = extraText === null ? null : JSON.parse(extraText)
  endSlice()
  await pause()
  sliceStart = performance.now()
  const breakdowns = breakdownText === null ? {} : JSON.parse(breakdownText).words
  endSlice()
  await pause()
  sliceStart = performance.now()
  const lemmas = lemmaText === null ? {} : JSON.parse(lemmaText).lemmas
  endSlice()
  await pause()
  sliceStart = performance.now()
  const extras = createExtraEntryCards({ doc, lemmas, breakdowns })
  endSlice()
  await pause()
  sliceStart = performance.now()
  const sliced = async steps => {
    for (;;) {
      const { done, value } = steps.next()
      if (done) return value
      if (performance.now() - sliceStart >= sliceMs) {
        endSlice()
        await pause()
        sliceStart = performance.now()
      }
    }
  }
  const search = await sliced(createOtterSearchSteps(build.searchEntries, lookupSearchForms, commonWordsOf(vocabulary)))
  endSlice()
  await pause()
  sliceStart = performance.now()
  const dictionary = await sliced(build.finishSteps(index, vocabulary, search, extras))
  endSlice()
  stats.ms = performance.now() - started
  return dictionary
}

function createOtterBuilder(rootDir) {
  // Keep the bundled dictionary in the release, whose top-level data directory is shared.
  const dir = otterDataDir(rootDir)
  const entriesDir = path.join(dir, 'entries')
  const files = new Map()
  const headwords = new Map()
  const aliases = new Map()
  const phraseAliases = new Map()
  const phraseEntries = new Map()
  const searchEntries = []
  const paperTitles = new Map()
  const senseEntries = new Map()
  const cardRest = new Map()
  const glossPhrases = new Map()
  // 词形 → 共用它的单词词条（lives：life、live）。aliases 里这种词形是 null，点词时由 sharedForm 定先后。
  const shared = new Map()
  const acronyms = new Set()
  const inflections = new Set()
  // 从原形分出来的词头的另一种拼法（honoured 的 honored，BUB-789）→ 原形：和词头 honoured 一样归它自己，不算和 honour 的变形共用。
  const derivedSpellings = new Map()
  function add(name, parsed) {
    const { entryId, headword, variants, forms: allForms, kind, counts, pattern, senses, lists = [], yiwuLists = [], curriculumRoot = false, indexTier = null } = parsed
    const forms = allForms.filter(form => isStandardSearchForm(form.tags) && !WRONG_FORMS[entryId]?.includes(form.form))
    // yiwuLists：词典第二档的已知词口径要它（worker 从这份拿词条投影，不再自己读词条目录）。
    // curriculumRoot：课标只收了派生词的词根（BUB-518），看板分档和已知词口径要它。
    // indexTier：由课标词派生、合成的常用词（BUB-518 12-17），同样进看板分档和已知词口径。
    const wordParts = wordPartsOf(parsed)
    searchEntries.push({ entryId, headword, variants, forms, kind, counts, pattern, lists, yiwuLists, curriculumRoot: curriculumRoot === true,
      ...indexTier ? { indexTier } : {}, ...wordParts ? { wordParts } : {},
      positions: new Set(senses.map(sense => sense.pos)) })
    for (const sense of senses) {
      if (kind !== 'phrase') for (const [, phrase] of (sense.glossZh ?? '').matchAll(GLOSS_PHRASE)) {
        const key = glossPhraseKey(phrase)
        if (!glossPhrases.has(key)) glossPhrases.set(key, entryId)
      }
      for (const { source } of sense.examples) {
        if (source?.paperId && source.paperTitle && !paperTitles.has(source.paperId)) paperTitles.set(source.paperId, source.paperTitle)
      }
    }
    if (kind === 'phrase') phraseEntries.set(entryId, { entryId, headword, counts })
    files.set(entryId, name)
    headwords.set(normalize(headword), entryId)
    for (const form of [headword, ...variants, ...forms.map(item => item.form)]) {
      const key = normalize(form).toLowerCase()
      const taken = aliases.get(key)
      // 全大写缩写（LED）和别的词的变形（led）只差大小写：小写给那个词，缩写按原写法查（headwords）。
      const acronym = kind !== 'phrase' && ACRONYM.test(form) && !forms.some(item => item.form === form.toLowerCase())
      const inflected = forms.some(item => item.form === form)
      const spelling = kind !== 'phrase' && !inflected && parsed.derivedFrom && variants.includes(form)
      if (spelling) derivedSpellings.set(key, parsed.derivedFrom)
      if (spelling && taken === parsed.derivedFrom) { aliases.set(key, entryId); continue }
      if (inflected && taken && derivedSpellings.get(key) === entryId) continue
      if (taken !== undefined && taken !== entryId) {
        if (acronym && inflections.has(key)) continue
        if (inflected && acronyms.has(key)) { aliases.set(key, entryId); inflections.add(key); continue }
      }
      if (acronym) acronyms.add(key)
      else if (inflected) inflections.add(key)
      if (taken !== undefined && taken !== entryId) shared.set(key, [...(shared.get(key) ?? [taken]), entryId])
      aliases.set(key, taken === undefined || taken === entryId ? entryId : null)
      if (kind === 'phrase') {
        const phraseKey = normalizeSearch(form)
        phraseAliases.set(phraseKey, !phraseAliases.has(phraseKey) || phraseAliases.get(phraseKey) === entryId ? entryId : null)
      }
    }
    const senseEntry = senseEntryOf(parsed)
    if (senseEntry) {
      senseEntries.set(senseEntry.entryId, senseEntry)
      cardRest.set(entryId, cardRestOf(parsed))
    }
  }
  return { entriesDir, searchEntries, add, finishSteps: (index, vocabulary, search = null, extras = createExtraEntryCards({})) => finishOtterDictionarySteps({
    rootDir, dir, entriesDir, files, headwords, aliases, phraseAliases, phraseEntries, searchEntries, paperTitles, senseEntries, cardRest, glossPhrases,
    shared, index, vocabulary, search, extras,
  }) }
}

// 生成器：每建完一张表让出一次，服务器启动时不占住事件循环。
function* finishOtterDictionarySteps({ dir, entriesDir, files, headwords, aliases, phraseAliases, phraseEntries, searchEntries,
  paperTitles, senseEntries, cardRest, glossPhrases, shared, index, vocabulary, search: builtSearch, extras }) {
  const { legacySentences = {}, exampleHighlights = {}, phrasesAvailable = false } = index ?? {}
  const shards = createBoundedLru({ maxEntries: OTTER_OCCURRENCE_CACHE_SIZE })
  const entries = createBoundedLru({ maxEntries: 300 })
  // droppedSenses（撤下的释义和理由）是留给编辑的记录，不随词条发到页面（BUB-596）。
  const readEntry = name => {
    const { droppedSenses: _dropped, ...entry } = JSON.parse(readFileSync(path.join(entriesDir, name), 'utf8'))
    return entry
  }
  const curriculumLevels = curriculumLevelsOf(vocabulary)
  yield
  const offSyllabus = new Set(searchEntries.filter(offSyllabusTier).map(entry => entry.entryId))
  yield
  const rawSearch = builtSearch ?? createOtterSearch(searchEntries, lookupSearchForms, commonWordsOf(vocabulary))
  const redirectTables = createEntryRedirects({ dataDir: dir })
  const redirects = redirectTables.entries
  yield
  const headwordOf = new Map(searchEntries.map(entry => [entry.entryId, entry.headword]))
  const spelled = new Map()
  for (const [at, entry] of searchEntries.entries()) {
    if (at % 256 === 0) yield
    if (entry.kind === 'phrase' || redirectTables.entries.has(entry.entryId)) continue
    for (const form of spelledForms(entry)) if (!spelled.has(form.toLowerCase())) spelled.set(form.toLowerCase(), entry.entryId)
  }
  yield
  const searchById = new Map(searchEntries.map(entry => [entry.entryId, entry]))
  // 单词 → 主要词里有它的短语（pick → pick oneself up），补在词条自己列的相关短语后面，新短语不用再逐条去单词里登记。
  const phrasesOfWord = new Map()
  let scannedPhrases = 0
  for (const { entryId, headword } of phraseEntries.values()) {
    if (++scannedPhrases % 256 === 0) yield
    if (redirectTables.entries.has(entryId)) continue
    for (const word of phraseContentWords(headword)) {
      // 词头本身就是这个词的在前（learning curve → learning），没有才归原形（behind the scenes → scene）；几个词共用的词形不猜。
      const wordId = [headwords.get(word), headwords.get(word.toLowerCase()), aliases.get(word.toLowerCase()), spelled.get(word.toLowerCase())]
        .find(id => id && searchById.has(id) && !phraseEntries.has(id) && !redirectTables.entries.has(id))
      if (wordId) phrasesOfWord.get(wordId)?.push(entryId) ?? phrasesOfWord.set(wordId, [entryId])
    }
  }
  yield
  // 同形词头 → 原形（found → find 的过去式，BUB-561）。
  const formBases = new Map(Object.entries(readFormBases(dir)).map(([form, base]) => [base.ownId, { form, ...base }]))
  yield
  // 并进别的词条的旧词条（entry-redirects.json）：查词只给保留词条（BUB-512）。
  const keptId = entryId => redirects.get(entryId) ?? entryId
  // 只作为短语开头出现的词（according → according to、kung → kung fu）：单查这个词时进以它开头的短语，
  // 几条都以它开头就按真题+模拟次数排，其余放进「也可能是」（BUB-518）。
  let phraseStarts = null
  function phraseStartingWith(surface) {
    const word = normalizeSearch(surface)
    if (!/^[a-z]+(?:-[a-z]+)*$/u.test(word)) return null
    if (!phraseStarts) {
      phraseStarts = new Map()
      for (const { entryId, headword, counts } of phraseEntries.values()) {
        if (redirects.has(entryId)) continue
        const first = normalizeSearch(headword).split(' ')[0]
        const score = (counts?.gaokao ?? 0) + (counts?.mock ?? 0)
        const list = phraseStarts.get(first) ?? phraseStarts.set(first, []).get(first)
        list.push({ entryId, headword, score })
      }
      for (const list of phraseStarts.values()) list.sort((a, b) => b.score - a.score || a.headword.localeCompare(b.headword))
    }
    const list = phraseStarts.get(word)
    if (!list?.length) return null
    return { entryId: list[0].entryId, alternatives: list.slice(1, 6).map(({ entryId, headword }) => ({ entryId, headword })) }
  }
  // 连字符、空格写法不同的同一个词（e-mail → email、co-worker → coworker、wellbeing → well-being）：
  // 去掉连字符、连字符换空格、不带连字符的词在中间加连字符或空格，各试一次；只认命中单词词条的词头或变体本身，
  // 不认词形（built in 不能落到短语 build in 上）（BUB-518，规划线程 12-16）。
  function spellingVariant(surface, db, find) {
    const word = normalizeSearch(surface)
    if (!/^[a-z]+(?:[- ][a-z]+)*$/u.test(word)) return null
    const tries = new Set()
    if (/[- ]/u.test(word)) {
      tries.add(word.replace(/[- ]/gu, ''))
      tries.add(word.replace(/-/gu, ' '))
      tries.add(word.replace(/ /gu, '-'))
    } else {
      for (let at = 2; at <= word.length - 2; at++) {
        tries.add(`${word.slice(0, at)}-${word.slice(at)}`)
        tries.add(`${word.slice(0, at)} ${word.slice(at)}`)
      }
    }
    tries.delete(word)
    for (const variant of tries) {
      const hit = rawSearch(variant, db, find)
      const entry = hit && searchById.get(hit.entryId)
      if (entry?.kind !== 'word') continue
      const spellings = [entry.headword, ...(entry.variants ?? [])].map(normalizeSearch)
      if (spellings.includes(variant)) return { entryId: entry.entryId, alternatives: [] }
    }
    return null
  }
  // 另一种英美拼写（summarise → summarize，BUB-518，规划 12-24）：换过写法后正好是某个单词词条的词头、变体或变形才算。
  let wordForms = null
  function otherSpelling(surface) {
    const word = normalizeSearch(surface)
    if (!/^[a-z]+$/u.test(word)) return null
    if (!wordForms) {
      wordForms = new Map()
      const add = (form, entryId) => { const key = form.toLowerCase(); if (!wordForms.has(key)) wordForms.set(key, entryId) }
      const words = searchEntries.filter(entry => entry.kind === 'word')
      for (const { entryId, headword, variants } of words) for (const form of [headword, ...variants ?? []]) add(form, entryId)
      for (const { entryId, forms } of words) for (const { form } of forms ?? []) add(form, entryId)
    }
    const hit = otherSpellings(word).find(form => wordForms.has(form))
    return hit ? { entryId: wordForms.get(hit), alternatives: [] } : null
  }
  // 词头以宾语空位收尾的短语（do away with sth、find fault with sb/sth、by virtue of sth）：查的是不带空位的
  // 几个固定词时，补上常见的空位写法再试一次，只认短语词条。卷面划选和查词框都走这里。
  const SLOT_TAILS = [' sth', ' sb', ' sb/sth', ' sth/sb', ' doing sth', ' do sth', " sb's"]
  function phraseWithSlotTail(surface, db, find) {
    const words = normalizeSearch(surface)
    if (!/^[a-z']+(?: [a-z']+)+$/u.test(words)) return null
    for (const tail of SLOT_TAILS) {
      const hit = rawSearch(`${words}${tail}`, db, find)
      if (hit && searchById.get(hit.entryId)?.kind === 'phrase') return hit
    }
    return null
  }
  // 连字符词落到动词短语上（hands-on → hand sth on、follow-up → follow (sth) up、worn-out → wear out）：
  // 那个短语只算相关词条，不拿它的释义当这个词的意思（BUB-401 stray-5 老规矩，规划线程 12-17 重申）。
  // 查词给空，前端改走拆词卡（侧表有整体意思先给整体意思，没有就给拆解），短语进「相关短语」链接。
  // 同一串词的固定短语（long-term → long term、face-to-face → face to face）照常给。
  const PLACEHOLDER = /\(?\b(?:sth|sb|sb\/sth|sth\/sb|one's|oneself|somebody|something)\b\)?/u
  function hyphenOnVerbPhrase(surface, result) {
    const word = normalizeSearch(surface)
    if (!result || !word.includes('-')) return false
    const entry = searchById.get(result.entryId)
    if (entry?.kind !== 'phrase') return false
    const headword = normalizeSearch(entry.headword)
    return PLACEHOLDER.test(headword) || headword.replace(/-/gu, ' ') !== word.replace(/-/gu, ' ')
  }
  function glossPhrase(surface) {
    const entryId = glossPhrases.get(glossPhraseKey(surface))
    return entryId ? { entryId, alternatives: [] } : null
  }
  function search(surface, db, find) {
    const raw = rawSearch(surface, db, find)
    const result = (hyphenOnVerbPhrase(surface, raw) ? null : raw) ?? spellingVariant(surface, db, find)
      ?? otherSpelling(surface) ?? phraseStartingWith(surface) ?? phraseWithSlotTail(surface, db, find) ?? glossPhrase(surface)
    if (!result || !redirects.size) return result
    const entryId = keptId(result.entryId)
    const seen = new Set([entryId])
    const alternatives = []
    for (const alternative of result.alternatives) {
      const id = keptId(alternative.entryId)
      if (seen.has(id)) continue
      seen.add(id)
      alternatives.push(id === alternative.entryId ? alternative : { entryId: id, headword: headwordOf.get(id) ?? alternative.headword })
    }
    return { ...result, entryId, alternatives }
  }
  function readShard(paperId) {
    const occurrences = new Map()
    const phrases = new Map()
    try {
      const contents = readFileSync(path.join(dir, 'occurrences', `${paperId}.ndjson`), 'utf8')
      const matches = new Map()
      for (const line of contents.split('\n')) {
        if (!line.trim()) continue
        const row = JSON.parse(line)
        if (row.paperId !== paperId) continue
        const id = row.paragraphId ?? row.questionId
        const locator = occurrenceKey(row.groupId, id)
        if (phraseEntries.has(row.entryId)) {
          const indexedSentences = row.sentenceText
            ? [row.sentenceText]
            : legacySentences[occurrenceKey(paperId, row.groupId, id, row.sentence)]
          if (!indexedSentences) continue
          if (!phrases.has(locator)) phrases.set(locator, [])
          phrases.get(locator).push({ ...row, indexedSentences })
          continue
        }
        let positions = occurrences.get(locator)
        if (!positions) occurrences.set(locator, positions = new Map())
        const key = occurrenceKey(row.sentence, row.start, row.end, row.surface)
        const previous = positions.get(key)
        if (previous === null || (previous && previous.entryId !== row.entryId)) {
          positions.set(key, null)
          continue
        }
        const matchKey = occurrenceKey(row.entryId, row.senseId, row.blockHash)
        if (!matches.has(matchKey)) matches.set(matchKey, {
          entryId: row.entryId, senseId: row.senseId, blockHash: row.blockHash,
        })
        positions.set(key, matches.get(matchKey))
      }
      return { occurrences, phrases }
    } catch {
      return {}
    }
  }
  // 一份卷在 git 旧数据里的全部原始行（本卷词汇表在出现索引就绪前用它兜底）。
  function paperRows(paperId) {
    if (!validOccurrencePaperId(paperId)) return null
    try {
      return readFileSync(path.join(dir, 'occurrences', `${paperId}.ndjson`), 'utf8')
        .split('\n').filter(line => line.trim()).map(line => JSON.parse(line))
        .filter(row => row.paperId === paperId)
    } catch (error) {
      if (error.code === 'ENOENT') return null
      throw error
    }
  }
  function shardFor(paperId) {
    if (!validOccurrencePaperId(paperId)) return {}
    const cached = shards.get(paperId)
    if (cached) return cached
    const shard = readShard(paperId)
    shards.set(paperId, shard)
    return shard
  }
  // 保留词条 → 并进来的旧词条的词头（词条页「也写作」）。
  const mergedHeadwords = new Map()
  for (const [from, to] of redirects) {
    if (!headwordOf.has(from)) continue
    if (!mergedHeadwords.has(to)) mergedHeadwords.set(to, [])
    mergedHeadwords.get(to).push(headwordOf.get(from))
  }
  // 同 entryById，只给小卡（没有例句），不读文件；超纲词条（x:）本来就在内存里，照给。
  function wordCardById(entryId) {
    let id = keptId(entryId)
    if (isExtraEntryId(entryId)) {
      const extra = extras.entryById(entryId)
      if (extra) return extra
      id = findId(entryId.slice(2))
    }
    const rest = cardRest.get(id)
    if (!rest) return null
    const { kind, headword, lists, counts, pattern, curriculumRoot, indexTier } = searchById.get(id)
    return { entryId: id, kind, headword, ipa: rest.ipa, lists, counts, pattern, outOfSyllabus: rest.outOfSyllabus, curriculumRoot, indexTier,
      ...(rest.pronunciations ? { pronunciations: rest.pronunciations } : {}),
      senses: senseEntries.get(id).senses.map((sense, at) => ({ senseId: sense.senseId, pos: sense.pos, glossZh: sense.glossZh,
        folded: sense.folded, counts: { gaokao: rest.senseCounts[at * 2], mock: rest.senseCounts[at * 2 + 1] },
        ...(rest.senseReadings ? { pronunciationId: rest.senseReadings[at] } : {}) })) }
  }
  // 被并的旧词条 id 给保留词条，带 redirectedFrom（BUB-512）：词条页、在卷子里、生词本读的都是保留词条。
  function entryById(entryId) {
    if (isExtraEntryId(entryId)) return extraEntryById(entryId)
    const kept = redirects.get(entryId)
    if (kept) {
      const entry = fileEntry(kept)
      return entry ? { ...entry, redirectedFrom: entryId } : null
    }
    return fileEntry(entryId)
  }
  // 超纲词条升成正式词条后 x: 那条就从数据里撤了：旧链接、生词本里存的 x: id 给正式词条，和被并的旧词条一样带 redirectedFrom。
  function extraEntryById(entryId) {
    const extra = extras.entryById(entryId)
    if (extra) return extra
    const promoted = findId(entryId.slice(2))
    const entry = promoted ? fileEntry(promoted) : null
    return entry ? { ...entry, redirectedFrom: entryId } : null
  }
  // 词条文件本身（被并的旧词条也照读）：git 出处分片里旧词条的行要用它自己的写法定位。
  function fileEntry(entryId) {
    const name = files.get(entryId)
    if (!name) return null
    const cached = entries.get(entryId)
    if (cached) return cached
    const prepared = prepareEntry(readEntry(name), exampleHighlights[entryId])
    const entry = mergedHeadwords.has(entryId) ? { ...prepared, mergedHeadwords: mergedHeadwords.get(entryId) } : prepared
    entries.set(entryId, entry)
    return entry
  }
  /**
   * 一条判义（词条 + 义项 id）现在该显示的 { entry, sense, moved }。义项搬到别的词条（found 里「找到」→ w:find）时
   * entry 是去处词条；没有去处，或这个义项已经不在词条里时 sense 为 null，entry 仍是原词条。
   * surface：卷面上的写法。义项搬到了变形的词条（lead 的「主要的」→ leading，BUB-789），卷面写的却是原形（lead role）时，
   * 不能给 leading：照没判过处理，等 sense-moves 把这一行退回重判。
   */
  function judgedSense(entryId, senseId, surface = null) {
    const kept = redirectTables.sense(senseId)
    if (surface !== null && kept.moved && kept.senseId) {
      const target = searchById.get(kept.entryId)
      const spelled = nounPossessiveBase(surface) ?? surface
      if (entryById(kept.entryId)?.derivedFrom === entryId && target
        && ![target.headword, ...target.variants, ...target.forms.map(({ form }) => form)].some(form => normalize(form).toLowerCase() === normalize(spelled).toLowerCase())) {
        return { entry: entryById(entryId), sense: null, moved: true }
      }
    }
    const entry = entryById(kept.moved && kept.senseId ? kept.entryId : entryId)
    return { entry, sense: entry?.senses.find(item => item.senseId === kept.senseId) ?? null, moved: kept.moved }
  }
  function rawFindId(surface) {
    const key = normalize(surface)
    const direct = headwords.get(key) ?? aliases.get(key.toLowerCase())
    if (direct !== undefined || !/\s/u.test(key)) return direct
    const phrase = normalizeSearch(key)
    if (phraseAliases.has(phrase)) return phraseAliases.get(phrase)
    return phraseAliases.get(phrase.replace(/\b(?:my|your|his|her|its|our|their)\b/g, "one's"))
  }
  // 词条没列、按写法认得出的：writings、cafe、résumé（spelledForms.mjs，匹配器用同一份）。词形两个词条共用（null）时不走这里。
  function spelledId(surface) {
    const key = normalize(String(surface ?? '')).toLowerCase()
    if (headwords.has(key) || aliases.has(key)) return null
    const plain = withoutAccents(key)
    return spelled.get(key) ?? (plain === null ? null : rawFindId(plain) ?? null)
  }
  // 整个词查不到、又是名词所有格（author's）时，按去尾后的词（author）查。点词、查词框、生词本都走这里。
  let lemmas = null
  let phraseWords = null
  let phraseRoles = null
  function findId(surface) {
    const base = nounPossessiveBase(surface)
    const own = rawFindId(surface)
    const id = own || (base === null ? own : rawFindId(base)) || spelledId(surface) || (base === null ? null : spelledId(base)) || own
    return id ? keptId(id) : id
  }
  // 词条、词形都查不到时退到哪（BUB-595）：词头或变体只是写法不同的词条（checkup → check-up），再到超纲词条（cognitive）。
  // 靠去尾还原的超纲词条要让着以这个词开头的短语（according 是 according to，不是 accord）。
  function findFallbackId(surface, db) {
    if (/\s/u.test(String(surface ?? '').trim())) return null
    // anymore 是短语词条 any more 连写成一个词：整词查就给这个短语。
    const joined = findId(surface)
    if (joined && searchById.get(joined)?.kind === 'phrase'
      && headwordOf.get(joined).toLowerCase().replace(/[^a-z]/gu, '') === String(surface).trim().toLowerCase()) return joined
    const own = extras.findId(surface)
    const hit = search(surface, db, findId)
    if (hit && !hit.alternatives.length && searchById.get(hit.entryId)?.kind === 'word') return hit.entryId
    if (!own || !hit) return own
    return own === `x:${normalizeSearch(surface)}` ? own : null
  }
  /**
   * 一个词形是两个词条的变形时先给哪个，另一个放「也可能是」（BUB-595）。around：前后紧挨着的词（neighbourWords）。
   * lives、leaves、analyses 按 sharedForms.mjs 分名词、动词（bathed 固定先给 bathe），别的照查词框的先后。整个词查得到（left、found）时不走这里，返回 null。
   */
  function sharedForm(surface, around = {}) {
    const key = normalize(String(surface ?? '')).toLowerCase()
    if (!shared.has(key) || rawFindId(surface)) return null
    const ids = [...new Set(shared.get(key).map(id => keptId(id)))].filter(id => searchById.get(id)?.kind === 'word')
    if (ids.length < 2) return null
    const positionsOf = word => searchById.get(findId(word))?.positions
    const isAdjective = word => { const positions = positionsOf(word); return Boolean(positions?.has('adj.') && !positions.has('n.')) }
    // 国籍词多半只有超纲词条（Italian lives）。
    const canDescribe = word => Boolean(positionsOf(word)?.has('adj.')) || Boolean(entryById(findFallbackId(word) ?? '')?.senses.some(sense => sense.pos === 'adj.'))
    // 超纲词条也算认识（Eucalyptus leaves），除非它的释义就是人名。
    const isKnown = word => {
      if (findId(word)) return true
      const id = findFallbackId(word)
      return Boolean(id) && !entryById(id)?.senses.some(sense => sense.glossZh.includes('人名'))
    }
    const side = sharedFormSide(key, { ...around, isAdjective, canDescribe, isKnown })
    const first = side ? SHARED_FORMS[key][side] : SHARED_FORMS[key]?.first ?? search(key, null, findId)?.entryId
    const entryId = ids.includes(first) ? first : ids[0]
    return { entryId, alternatives: ids.filter(id => id !== entryId).map(id => ({ entryId: id, headword: headwordOf.get(id) })) }
  }
  /** 查词框：短语只是以这个词开头（agony → agony aunt）时，超纲词条在前，短语放「也可能是」。 */
  function searchAll(surface, db) {
    const hit = search(surface, db, findId)
    const id = findFallbackId(surface, db)
    if (!hit && id) return { entryId: id, alternatives: [] }
    if (!isExtraEntryId(id) || findId(surface)) return hit
    return { entryId: id, alternatives: hit ? [{ entryId: hit.entryId, headword: headwordOf.get(hit.entryId) }, ...hit.alternatives].slice(0, 5) : [] }
  }
  return {
    available: files.size > 0,
    phrasesAvailable,
    dir,
    /** 判义用的词条（词头、义项），按词条 id（BUB-491：判义队列不再自己读词条目录）。 */
    senseEntries,
    /** 课标档（看板「高中词」口径），和 frequency.readCurriculumLevels 同一份。 */
    curriculumLevels,
    /** 词频看板用：全部词条的词头、种类、课标表和词条文件里的总频次。 */
    listEntries: () => searchEntries,
    /** 被并掉的旧词条 id（BUB-512）：看板不列它们。worker 投影照旧给全部词条文件，和它自己读目录一致。 */
    isRedirected: entryId => redirects.has(entryId),
    paperTitle: paperId => paperTitles.get(paperId) ?? null,
    /** 超纲词升的词条（indexTier offSyllabus，BUB-596）：有词条，但仍算超纲。 */
    isOffSyllabus: entryId => offSyllabus.has(entryId),
    paperLabel: paperId => shortPaperTitle(paperId, paperTitles.get(paperId) ?? ''),
    entryById,
    wordCardById,
    judgedSense,
    findId,
    paperRows,
    findFallbackId,
    sharedForm,
    sharedFormKeys: () => [...shared.keys()].filter(key => sharedForm(key)).sort(),
    searchAll,
    search: (surface, db) => search(surface, db, findId),
    searchId: (surface, db) => search(surface, db, findId)?.entryId ?? null,
    find: surface => entryById(findId(surface)),
    /** 写法 → 原形（took → take），给 blankLeak 用；头一次用到才建。 */
    lemmas: () => (lemmas ??= lemmaTable(searchEntries.filter(entry => entry.kind !== 'phrase'))),
    /**
     * 点到的词在短语 { entryId, senseId } 里、自己没判过本文义时（BUB-765）：它是短语的哪个词（left behind 的 left 是 leave），
     * 第二行列哪个义（{ senseId, known }，见 phraseWordSense.mjs）。entry 是按词形查到的词条。
     */
    wordInPhrase({ entryId, senseId }, entry, surface) {
      const phrase = entryById(entryId)
      if (!phrase || !entry || entry.kind === 'phrase') return null
      phraseWords ??= readOptional(() => JSON.parse(readFileSync(path.join(dir, 'phrase-word-senses.json'), 'utf8')).senses, {})
      phraseRoles ??= readOptional(() => JSON.parse(readFileSync(path.join(dir, 'phrase-word-roles.json'), 'utf8')).roles, {})
      const own = ownWordOf(phrase, entry, surface, word => entryById(findId(word)))
      return wordSenseInPhrase({ phrase, phraseSenseId: senseId, entry: own, headEntry: entryById(findId(firstWordOf(phrase.headword))), table: phraseWords, roles: phraseRoles, entryOf: entryById })
    },
    /** 词头本身又是别的词的变形（found = find 的过去式）：原形、叫法、先列的义项；first = 卷子里判给原形的更多。 */
    formBase(entryId) {
      const base = formBases.get(entryId)
      const entry = base && entryById(base.entryId)
      if (!entry) return null
      const senses = base.senses.map(id => entry.senses.find(sense => sense.senseId === id)).filter(Boolean)
      // 先列哪边见 formBases.mjs 的 listsBaseFirst。没有义项（amazed 一次没判给 amaze）：页面只留一行「看 amaze 的全部意思」。
      return { entry, form: base.form, label: base.label, first: listsBaseFirst(base, entryById(entryId)?.derivedFrom === base.entryId) && senses.length > 0, senses,
        counts: base.counts, examples: base.examples }
    },
    relatedPhrases(entry) {
      // 指到被并的旧短语的，换成保留词条（a big deal → big deal），两条都指时只出一条。
      return [...new Set([...entry.relatedPhrases ?? [], ...phrasesOfWord.get(entry.entryId) ?? []].map(keptId))].filter(id => id !== entry.entryId)
        // 短语词条指回同义的单词词条（artificial intelligence → AI）时，单词也能点过去。
        .map(id => phraseEntries.get(id) ?? (entry.kind === 'phrase' ? searchById.get(id) : null))
        .filter(Boolean)
        .sort((a, b) => b.counts.gaokao - a.counts.gaokao || b.counts.mock - a.counts.mock
          || a.headword.localeCompare(b.headword, 'en'))
        .map(({ entryId, headword }) => ({ entryId, headword }))
    },
    findPhrases(paperId, stream, { start, end }, word) {
      const { phrases } = shardFor(paperId)
      if (!phrases?.size) return []
      return stream.leaves.flatMap(leaf => {
        if (leaf.end <= start || leaf.start >= end) return []
        const locator = occurrenceKey(stream.groupId, leafLocator(leaf))
        const rows = phrases.get(locator)
        if (!rows?.length) return []
        const text = stream.text.slice(leaf.start, leaf.end)
        const block = normalizePhraseText(text)
        const from = codePointOffset(text, Math.max(0, start - leaf.start))
        const to = codePointOffset(text, end - leaf.start)
        const source = {
          groupId: stream.groupId,
          ...(leaf.kind === 'paragraph' ? { paragraphId: leaf.id } : {}),
          ...(leaf.kind === 'option' || leaf.kind === 'question-stem'
            ? { questionId: leafLocator(leaf).split('#')[0] } : {}),
        }
        return [...rows].sort((a, b) => a.sentence - b.sentence || a.start - b.start).flatMap(row => {
          // git 分片里还有被并旧词条的行（BUB-512）：按旧词条的写法定位，给保留词条和 rehome 后的义项。
          const written = fileEntry(row.entryId)
          const { entry, sense } = judgedSense(row.entryId, row.senseId)
          if (!sense) return []
          const positions = new Map()
          for (const sentence of row.indexedSentences) {
            const indexed = locatePhraseOccurrence(block, row, sentence, written)
            if (indexed) positions.set(occurrenceKey(indexed.from, indexed.to, indexed.parts), indexed)
          }
          if (positions.size !== 1) return []
          const [indexed] = positions.values()
          const hit = word
            ? indexed.parts.some(([s, e]) => s <= from && to <= e)
            : from <= indexed.from && indexed.to <= to
          if (!hit) return []
          const exact = !word && start >= leaf.start && end <= leaf.end && from === indexed.from && to === indexed.to
          return [{ entry, sense, exact, source }]
        })
      })
    },
    // 句中紧跟着的短语（Sprang up → spring up）：预制的短语索引没收到这一处（选项、题干常漏）时现场比对。
    // 只认「原形 + 固定词」的短语（spring up、give in），带 sb/sth/doing 这类占位的不比。不判义，两个常用义都列出来。
    nearbyPhrases(stream, word, entry) {
      const leaf = stream.leaves.find(item => item.start <= word.start && item.end >= word.end)
      const links = entry?.relatedPhrases ? this.relatedPhrases(entry) : []
      if (!leaf || !links.length) return []
      const after = stream.text.slice(word.end, leaf.end)
      const source = {
        groupId: stream.groupId,
        ...(leaf.kind === 'paragraph' ? { paragraphId: leaf.id } : {}),
        ...(leaf.kind === 'option' || leaf.kind === 'question-stem'
          ? { questionId: leafLocator(leaf).split('#')[0] } : {}),
      }
      return links.flatMap(link => {
        const [head, ...rest] = link.headword.toLowerCase().split(/\s+/u)
        if (head !== entry.headword.toLowerCase() || !rest.length || rest.some(token => !/^[a-z]+$/u.test(token) || PLACEHOLDERS.has(token))) return []
        const pattern = new RegExp(`^${rest.map(token => `\\s+${token}`).join('')}(?![a-z])`, 'iu')
        if (!pattern.test(after)) return []
        const phrase = entryById(link.entryId)
        if (!phrase?.senses.length) return []
        return [{ entry: phrase, sense: phrase.senses[0], exact: false, source,
          glossZh: phrase.senses.slice(0, 2).map(sense => sense.glossZh).join('；') }]
      })
    },
    findOccurrence(paperId, stream, word) {
      const occurrence = readOtterOccurrence(stream, word)
      if (!occurrence) return null
      const { leaf, sentence, sentenceNumber } = occurrence
      const start = [...sentence.slice(0, occurrence.start).trimStart()].length
      const end = start + [...word.surface].length
      const positions = shardFor(paperId).occurrences?.get(occurrenceKey(stream.groupId, leafLocator(leaf)))
      const match = positions?.get(occurrenceKey(sentenceNumber, start, end, word.surface))
      if (!match) return null
      if (match.blockHash && match.blockHash !== hashPhraseBlock(stream.text.slice(leaf.start, leaf.end))) return null
      const { entry, sense, moved } = judgedSense(match.entryId, match.senseId, word.surface)
      if (sense) return { entry, senseId: sense.senseId }
      // 撤下又没有去处的义项（being 的「正在」）：和底座里没判义的行一样，给词条、不给本文义。
      return entry && moved ? { entry, senseId: null } : null
    },
  }
}
