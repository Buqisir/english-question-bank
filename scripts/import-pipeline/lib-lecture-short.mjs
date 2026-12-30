// The short form of a lecture draft (BUB-784). More than half of a full draft is what a program can fill in:
// field names, long ids, copied English and text offsets. The writer leaves that out and
// `expandLecture` puts it back, giving the same full draft every later step already checks. Nothing is guessed:
// a quote that is not in the text, or stands in it twice, is refused with the place it was written.
// `compactLecture` is the way back; tests and measurements use it to prove that a full draft survives the trip.
import { answerCompletedSentence, selectedSentenceAnswer } from '../../server/paper-import-ai/analyzerProviderShell.mjs'

export class ShortLectureError extends Error {
  constructor(problems) { super(problems.join('\n')); this.problems = problems }
}

const FAMILY = { seven: 'seven', cloze: 'cloze', grammar: 'grammar', application: 'writing', continuation: 'writing' }
const familyOf = key => key.startsWith('reading-') ? 'reading' : FAMILY[key]
const SCHEMA = { reading: 'reading-choice-analysis-v1', seven: 'seven-choices-analysis-v1', cloze: 'cloze-analysis-v1', grammar: 'grammar-fill-analysis-v2' }
const WRITING = { application: ['applicationAnalysis', 'application-analysis-v4'], continuation: ['continuationAnalysis', 'continuation-analysis-v3'] }
const TEACHING = 'objective-teaching-content-v1'
const MECHANISM = { 'topic-field-alignment': 'seven-choices.cohesion.lexical.topic-field-alignment',
  'logical-connector': 'seven-choices.cohesion.grammatical.logical-connector', 'referential-cohesion': 'seven-choices.cohesion.grammatical.referential-cohesion' }
// analyzeReading's own table: the solving profile settles the older `skill`.
const SKILL = { detail: 'detail', 'main-idea': 'mainIdea', 'word-meaning': 'wordMeaning', reference: 'wordMeaning', 'writing-method': 'structure',
  'main-idea/best-title': 'title', 'inference/attitude': 'attitude', 'inference/writing-purpose': 'authorPurpose', inference: 'inference' }
const skillOf = (family, subtype) => SKILL[`${family}/${subtype}`] ?? SKILL[family]
const CUT = ' >> '

export const lectureHasShortForm = key => Boolean(familyOf(key))

// ---------- places in the text ----------

// Letters, never numbers: a writer once read the paragraph id p2 as 第二段 (BUB-679).
function aliasAt(index) {
  const letter = String.fromCharCode(97 + index % 26)
  return index < 26 ? `@${letter}` : `@${String.fromCharCode(96 + Math.floor(index / 26))}${letter}`
}
export const paragraphAliases = group => new Map(group.paragraphs.map(({ id }, index) => [aliasAt(index), id]))

/** 图1, 图2… for the pictures of the group. */
export function pictureAliases({ pictures = [], sourceGroup: { material: { group } } }) {
  const ids = new Set(pictures.map(({ mediaId }) => mediaId))
  for (const { mediaId } of group.figures ?? []) ids.add(mediaId)
  for (const { optionFigures = {} } of group.questions) for (const id of Object.values(optionFigures)) ids.add(id)
  return new Map([...ids].map((id, index) => [`图${index + 1}`, id]))
}

const points = text => Array.from(text).length
const allStarts = (text, part) => {
  const found = []
  for (let at = text.indexOf(part); at >= 0; at = text.indexOf(part, at + 1)) found.push(at)
  return found
}

/**
 * One written quote as { start, end, quote } in `text` (JS offsets), or the reason it cannot be settled.
 * `words` stand there once; `first words >> last words` is the whole stretch between them;
 * `before [words] after` picks one of several.
 */
export function placeQuote(text, written) {
  if (typeof written !== 'string' || !written.trim()) return '引文是空的'
  const literal = allStarts(text, written)
  if (literal.length === 1) return { start: literal[0], end: literal[0] + written.length, quote: written }
  const bracket = /^([^[\]]*)\[([^[\]]+)\]([^[\]]*)$/u.exec(written)
  if (!literal.length && bracket) {
    const [, before, words, after] = bracket
    const found = allStarts(text, before + words + after)
    if (found.length !== 1) return found.length ? `「${written}」有 ${found.length} 处，方括号前后多抄几个词` : `没有「${before + words + after}」这几个词`
    const start = found[0] + before.length
    return { start, end: start + words.length, quote: words }
  }
  if (!literal.length && written.includes(CUT)) {
    const [head, tail, ...more] = written.split(CUT)
    if (more.length || !head.trim() || !tail.trim()) return `「${written}」只能写成「开头几个词 >> 结尾几个词」`
    const heads = allStarts(text, head)
    if (heads.length !== 1) return heads.length ? `开头「${head}」有 ${heads.length} 处，多抄几个词` : `没有开头「${head}」`
    const tails = allStarts(text, tail).filter(at => at >= heads[0] + head.length)
    if (tails.length !== 1) return tails.length ? `「${head}」后面有 ${tails.length} 处「${tail}」，结尾多抄几个词` : `「${head}」后面没有「${tail}」`
    const end = tails[0] + tail.length
    return { start: heads[0], end, quote: text.slice(heads[0], end) }
  }
  return literal.length ? `「${written}」有 ${literal.length} 处，写成「前文 [要指的词] 后文」` : `没有「${written}」这几个词`
}

// The shortest way to write text.slice(start, end) that placeQuote reads back to the same place.
function writeQuote(text, start, end) {
  const quote = text.slice(start, end)
  const same = written => { const placed = placeQuote(text, written); return placed.start === start && placed.end === end }
  const words = [...quote.matchAll(/\S+/gu)]
  if (/^[\x20-\x7e’‘“”–—…]+$/u.test(quote) && words.length > 9) {
    for (let count = 2; count * 2 < words.length - 2; count += 1) {
      const head = quote.slice(0, words[count - 1].index + words[count - 1][0].length)
      const tail = quote.slice(words[words.length - count].index)
      if (same(head + CUT + tail)) return head + CUT + tail
    }
  }
  if (same(quote)) return quote
  for (let room = 1; room < text.length; room += 1) {
    const written = `${text.slice(Math.max(0, start - room), start)}[${quote}]${text.slice(end, end + room)}`
    if (same(written)) return written
  }
  throw new Error(`写不成短引文：${quote}`)
}

// English the prose quotes, in order: what the page prints in bold when `quotes` is left out.
export function quotedEnglish(prose, sources) {
  const stands = words => /[A-Za-z]/u.test(words) && sources.some(text => text.includes(words))
  // What a pair of brackets holds is one quote, its own quotation marks included.
  const runs = String(prose).split(/（([^（）]*)）/u).flatMap((part, index) => index % 2 && stands(part) ? [part]
    : (part.match(/[^\u3000-\u303f\u4e00-\u9fff\uff00-\uffef“”"]+/gu) ?? []).map(run => run.trim()).filter(run => stands(run) && !/^[A-G]$/u.test(run)))
  return [...new Set(runs)]
}

// ---------- reading a short draft ----------

class Reader {
  constructor(key, group, pictures = new Map()) {
    this.key = key
    this.group = group
    this.pictures = pictures
    this.problems = []
    this.aliases = paragraphAliases(group)
    this.texts = new Map(group.paragraphs.map(({ id, text }) => [id, text]))
    this.completed = new Map([...this.texts].filter(([, text]) => /__\s*\d{1,3}\s*__/u.test(text)).map(([id, text]) => [id, answerCompletedSentence(text, group)]))
    this.sources = [...this.texts.values(), ...(group.optionBank ?? []).map(({ text }) => text)]
  }

  fail(where, reason) { this.problems.push(`${where}：${reason}`) }

  // A misspelt or leftover field would otherwise vanish without a word.
  fields(value, where, needed, optional = []) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) { this.fail(where, '要写成对象'); return {} }
    for (const key of needed) if (value[key] === undefined) this.fail(where, `缺 ${key}`)
    for (const key of Object.keys(value)) if (!needed.includes(key) && !optional.includes(key)) this.fail(where, `不认识的字段 ${key}`)
    return value
  }

  list(value, where) {
    if (Array.isArray(value)) return value
    this.fail(where, '要写成数组')
    return []
  }

  row(value, where, least, most) {
    const row = this.list(value, where)
    if (row.length < least || row.length > most || row.some(cell => typeof cell !== 'string')) this.fail(where, `要有 ${least === most ? least : `${least}–${most}`} 项，都是文字`)
    return row
  }

  keyed(value, where, expected) {
    const given = value && typeof value === 'object' && !Array.isArray(value) ? value : (this.fail(where, '要写成对象'), {})
    for (const key of expected) if (given[key] === undefined) this.fail(where, `缺 ${key}`)
    for (const key of Object.keys(given)) if (!expected.includes(key)) this.fail(where, `多了 ${key}`)
    return Object.entries(given).filter(([key]) => expected.includes(key))
  }

  paragraph(alias, where) {
    const id = this.aliases.get(alias)
    if (!id) this.fail(where, `没有段落 ${alias}`)
    return id
  }

  paragraphs(written, where) {
    return String(written).trim().split(/\s+/u).map(alias => this.paragraph(alias, where))
  }

  // "@b|words", or the words alone where a paragraph is already settled.
  quote(written, where, { home, texts = this.texts } = {}) {
    const named = /^(@[a-z]{1,2})\|([\s\S]*)$/u.exec(typeof written === 'string' ? written : '')
    const id = named ? this.paragraph(named[1], where) : home
    if (!id) { if (!named) this.fail(where, `要写成「@段落|原文」：${JSON.stringify(written)}`); return null }
    const text = texts.get(id) ?? this.texts.get(id)
    const placed = placeQuote(text, named ? named[2] : written)
    if (typeof placed === 'string') { this.fail(where, placed); return null }
    const start = points(text.slice(0, placed.start))
    return { paragraphId: id, start, end: start + points(placed.quote), quote: placed.quote }
  }

  // Ids in reading prose: [[@b]] and [[@b|words]]. The other pages print the brackets as they stand.
  prose(value) {
    if (typeof value === 'string') return value.replace(/\[\[(@[a-z]{1,2})(?=\||\]\])/gu, (mark, alias) => this.aliases.has(alias) ? `[[${this.aliases.get(alias)}` : mark)
    if (Array.isArray(value)) return value.map(item => this.prose(item))
    return value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, this.prose(item)])) : value
  }
}

const ids = key => ({ source: `source-${key}`, translation: `translation-${key}`, zh: index => `zh-${key}-p${index + 1}`, completed: index => `completed-${key}-p${index + 1}`, sentence: index => `sentence-${key}-${index + 1}` })
const numberOf = question => String(question.stem)
// A reading question's stem is its English; its number is only in the id the paper gave it.
export function questionNumbers(key, group) {
  return new Map(group.questions.map(question => [familyOf(key) === 'reading' ? /(\d+)$/u.exec(question.id)?.[1] ?? question.id : numberOf(question), question]))
}
const blankParagraph = (group, number) => group.paragraphs.find(({ text }) => new RegExp(`__\\s*${number}\\s*__`, 'u').test(text))?.id

function readTranslation(reader, translation, id) {
  const entries = Object.entries(translation && typeof translation === 'object' && !Array.isArray(translation) ? translation : (reader.fail('translation', '要写成「段落: 译文」'), {}))
  const paragraphs = []
  let full = ''
  for (const [index, [written, quote]] of entries.entries()) {
    if (typeof quote !== 'string' || !quote.trim()) { reader.fail(`translation.${written}`, '没有译文'); continue }
    if (index) full += '\n'
    const start = points(full)
    full += quote
    paragraphs.push({ paragraphId: id.zh(index), sourceParagraphIds: reader.paragraphs(written, 'translation'), start, end: points(full), quote })
  }
  const linked = paragraphs.flatMap(({ sourceParagraphIds }) => sourceParagraphIds)
  const order = [...reader.texts.keys()].filter(paragraphId => linked.includes(paragraphId))
  if (new Set(linked).size !== linked.length || linked.some((paragraphId, index) => paragraphId !== order[index])) reader.fail('translation', '段落要按原文次序，每段一次')
  const missing = [...reader.aliases].filter(([, paragraphId]) => !linked.includes(paragraphId)).map(([alias]) => alias)
  if (missing.length) reader.fail('translation', `缺译文：${missing.join('、')}`)
  return { full, paragraphs }
}

// Chinese words of the translation, looked for in the translation of the given source paragraphs.
function placeChinese(reader, written, where, paragraphs, homes, textId) {
  const named = /^(@[a-z]{1,2})\|([\s\S]*)$/u.exec(typeof written === 'string' ? written : '')
  const wanted = named ? [reader.paragraph(named[1], where)] : homes
  const tried = paragraphs.filter(({ sourceParagraphIds }) => sourceParagraphIds.some(id => wanted.includes(id)))
    .map(paragraph => ({ paragraph, placed: placeQuote(paragraph.quote, named ? named[2] : written) }))
  const found = tried.filter(({ placed }) => typeof placed !== 'string')
  if (found.length === 1 && (tried.length === 1 || !tried.some(({ placed }) => typeof placed === 'string' && / 处/u.test(placed)))) {
    const [{ paragraph, placed }] = found
    const start = points(paragraph.quote.slice(0, placed.start))
    return { textId, paragraphId: paragraph.paragraphId, start, end: start + points(placed.quote), quote: placed.quote }
  }
  reader.fail(where, found.length ? `「${written}」在几段译文里都有，前面写明 @段落|` : `译文里${tried.find(({ placed }) => typeof placed === 'string')?.placed ?? '找不到这一段'}`)
  return null
}

function readSentences(reader, sentences, translation, id, questions) {
  const annotations = []
  const selected = reader.list(sentences, 'sentences').map((written, index) => {
    const where = `sentences[${index + 1}]`
    const { at, for: about, zh, analysis, underline, main, mainZh } = reader.fields(written, where, ['at', 'zh', 'analysis', 'underline'], ['for', 'main', 'mainZh'])
    const source = reader.quote(at, `${where}.at`)
    if (!source) return null
    const displayText = answerCompletedSentence(source.quote, reader.group)
    const relatedQuestionIds = reader.list(about ?? [], `${where}.for`).map(number => questions.get(String(number))?.id ?? reader.fail(`${where}.for`, `没有第 ${number} 题`))
    const underlineRanges = reader.list(underline, `${where}.underline`).flatMap(words => {
      const placed = placeQuote(displayText, words)
      if (typeof placed === 'string') { reader.fail(`${where}.underline`, placed); return [] }
      const start = points(displayText.slice(0, placed.start))
      return [{ start, end: start + points(placed.quote), quote: placed.quote }]
    })
    const sentenceId = id.sentence(index)
    const finished = reader.completed.has(source.paragraphId)
    const inside = range => {
      const before = Array.from(reader.texts.get(source.paragraphId)).slice(0, source.start).join('')
      const start = points(answerCompletedSentence(before, reader.group))
      if (range && (range.start < start || range.end > start + points(displayText))) reader.fail(`${where}.main`, `「${range.quote}」不在这一句里`)
      return range
    }
    const ranges = (main === undefined ? [displayText] : reader.list(main, `${where}.main`))
      .map(words => inside(reader.quote(words, `${where}.main`, { home: source.paragraphId, texts: reader.completed }))).filter(Boolean)
    annotations.push({ annotationId: `structure-${reader.key}-${index + 1}`, kind: 'sentence-structure', questionIds: relatedQuestionIds, selectedSentenceId: sentenceId,
      sourceRanges: ranges.map(range => ({ textId: finished ? id.completed([...reader.completed.keys()].indexOf(source.paragraphId)) : id.source, ...range })),
      translationRanges: (mainZh === undefined ? [zh] : reader.list(mainZh, `${where}.mainZh`))
        .map(words => placeChinese(reader, words, mainZh === undefined ? `${where}.zh（译文里没有这一句原样时另写 mainZh）` : `${where}.mainZh`, translation.paragraphs, [source.paragraphId], id.translation)).filter(Boolean) })
    return { sentenceId, paragraphId: source.paragraphId, sourceText: source.quote, displayText, relatedQuestionIds, translationZh: zh, analysisZh: analysis, underlineRanges }
  }).filter(Boolean)
  return { selected, annotations }
}

function answerEvidence(reader, number, question, english, chinese, translation, id) {
  const where = `第 ${number} 题 evidenceZh`
  const homes = [...new Set(english.map(({ paragraphId }) => paragraphId))]
  return { annotationId: `evidence-${reader.key}-${number}`, kind: 'answer-evidence', questionIds: [question.id],
    sourceRanges: english.map(range => ({ textId: id.source, ...range })),
    translationRanges: reader.list(chinese, where).map(words => placeChinese(reader, words, where, translation.paragraphs, homes, id.translation)).filter(Boolean) }
}

function answerInsertion(reader, number, question, chinese, translation, id) {
  const paragraphId = blankParagraph(reader.group, number)
  let range
  answerCompletedSentence(reader.texts.get(paragraphId), reader.group, { onInsertion: item => { if (item.questionId === question.id) range = item } })
  return { annotationId: `insertion-${reader.key}-${number}`, kind: 'answer-insertion', questionIds: [question.id], blankId: question.blankId,
    sourceRanges: [{ textId: id.completed([...reader.completed.keys()].indexOf(paragraphId)), paragraphId, start: range.start, end: range.end, quote: range.quote }],
    translationRanges: [placeChinese(reader, chinese, `第 ${number} 题 insertZh`, translation.paragraphs, [paragraphId], id.translation)].filter(Boolean) }
}

function readEvidence(reader, items, where) {
  return reader.list(items, where).map((item, index) => {
    const role = index ? 'supporting' : 'primary'
    if (item && typeof item === 'object' && !Array.isArray(item)) {
      const { figure, seenZh, lookZh, role: own } = reader.fields(item, where, ['figure', 'seenZh', 'lookZh'], ['role'])
      if (!reader.pictures.has(figure)) reader.fail(where, `没有这张图：${figure}`)
      return { role: own ?? role, mediaId: reader.pictures.get(figure), figureZh: seenZh, lookZh }
    }
    const [written, anchor, own] = reader.row(item, where, 2, 3)
    const range = reader.quote(written, where)
    return range && { role: own ?? role, paragraphId: range.paragraphId, quote: range.quote, anchor, range }
  }).filter(Boolean)
}

const TRAPS = {
  sourceLexicalTrap: ['sourceText', 'optionText', 'matchType'], entityMismatch: ['sourceEntity', 'optionEntity'],
  polarityReversal: ['sourceHighlight', 'optionHighlight'], scopeShift: ['sourceHighlight', 'optionHighlight'], unsupportedClaim: [],
}

function readWrongOption(reader, written, label, optionText, where) {
  const type = String(written?.trap ?? '').split('/')
  const [primaryType, subtype] = type
  const own = TRAPS[primaryType]
  if (!own) { reader.fail(where, `trap 要是 ${Object.keys(TRAPS).join('、')}，换说法的两类后面加「/subtype」`); return null }
  const quoted = primaryType !== 'unsupportedClaim'
  const sentence = quoted && primaryType !== 'sourceLexicalTrap'
  const value = reader.fields(written, where, ['zh', 'trap', 'why', ...own, ...(quoted ? ['at'] : [])],
    ['secondaryType', ...(quoted ? ['alsoAt'] : ['claim']), ...(sentence ? ['optionText'] : [])])
  if (type.length > 2 || Boolean(subtype) !== ['polarityReversal', 'scopeShift'].includes(primaryType)) reader.fail(where, `trap 写法不对：${written.trap}`)
  // Only an entity or scope trap may name its sentence without the row that says where it stands.
  if (quoted && !Array.isArray(value.at) && (value.alsoAt || !['entityMismatch', 'scopeShift'].includes(primaryType))) reader.fail(`${where}.at`, '要写成 ["@段落|原文", "短标签"]')
  const evidence = quoted ? [value.at, ...reader.list(value.alsoAt ?? [], `${where}.alsoAt`)].map(item => {
    // One quote with no anchor: the validator does not ask this kind for the row.
    if (typeof item === 'string') return { range: reader.quote(item, `${where}.at`) }
    const [quote, anchor] = reader.row(item, `${where}.at`, 2, 2)
    return { range: reader.quote(quote, `${where}.at`), anchor }
  }).filter(({ range }) => range) : []
  const rows = evidence.filter(({ anchor }) => anchor !== undefined).map(({ range, anchor }) => ({ paragraphId: range.paragraphId, quote: range.quote, anchor }))
  const extra = Object.fromEntries(own.map(key => [key, value[key]]))
  const trap = primaryType === 'unsupportedClaim' ? { primaryType, claim: value.claim ?? optionText, explanation: value.why }
    : primaryType === 'sourceLexicalTrap' ? { primaryType, ...extra, relationNote: value.why }
      : { primaryType, ...(subtype ? { subtype } : {}), sourceQuote: evidence[0]?.range.quote, optionText: value.optionText ?? optionText, ...extra, explanation: value.why }
  return { label, optionTranslationZh: value.zh, status: 'wrong', trap: { ...trap, ...(value.secondaryType ? { secondaryType: value.secondaryType } : {}) },
    ...(rows.length ? { trapEvidence: rows } : {}) }
}

export const stemNote = ({ sourceText, targetCue }) => targetCue ? `题干 ${sourceText} 对应原文 ${targetCue}。` : `题干 ${sourceText} 原词出现在原文。`

function readReadingQuestion(reader, number, question, written) {
  const where = `第 ${number} 题`
  const value = reader.fields(written, where, ['profile', 'focus', 'stemZh', 'locateBy', 'find', 'options', 'answer'], ['secondary', 'locate', 'evidenceEn', 'evidenceZh'])
  const [family, subtype, third, ...more] = String(value.profile).split('/')
  if (more.length || !skillOf(family, subtype) || !subtype) reader.fail(where, 'profile 写成「family/subtype」，detail 再加「/single」或「/multiple」，writing-method 再加「/technique」')
  if (Boolean(third) !== ['detail', 'writing-method'].includes(family)) reader.fail(where, `profile 第三节不对：${value.profile}`)
  let evidence = []
  const optionAnalysis = reader.keyed(value.options, `${where} options`, Object.keys(question.options)).map(([label, option]) => {
    const spot = `${where} ${label} 项`
    const optionText = question.options[label]
    if (label !== question.answerKey) return readWrongOption(reader, option, label, optionText, spot)
    const { zh, evidence: items } = reader.fields(option, `${spot}（正确项）`, ['zh', 'evidence'])
    evidence = readEvidence(reader, items, `${spot} evidence`)
    return { label, optionTranslationZh: zh, status: 'correct', evidence: evidence.map(({ range: _, ...item }) => item) }
  }).filter(Boolean)
  const paraphrases = []
  if ((value.locateBy === 'stem') !== (value.locate !== undefined)) reader.fail(where, 'locateBy 是 stem 时要写 locate，别的不写')
  if (value.locate !== undefined) {
    const { word, at, cue, wordZh, cueZh, answerText, bridgeZh, note } = reader.fields(value.locate, `${where} locate`, ['word', 'at', 'answerText'], ['cue', 'wordZh', 'cueZh', 'bridgeZh', 'note'])
    const range = reader.quote(at, `${where} locate.at`)
    // The answer words stand in one of the evidence quotes, so they may be cut the same way.
    const answers = evidence.filter(({ quote }) => quote).map(({ quote }) => placeQuote(quote, answerText))
    const answer = answers.find(placed => typeof placed !== 'string')
    if (!answer) reader.fail(`${where} locate.answerText`, answers[0] ? `正确项 evidence 里${answers[0]}` : '正确项没有原文依据')
    paraphrases.push({ sourceText: word, sourceRole: 'stem', targetText: range?.quote, targetParagraphId: range?.paragraphId, relationType: 'locationCue',
      ...(cue === undefined ? {} : { targetCue: cue }), ...(wordZh === undefined ? {} : { sourceZh: wordZh }), ...(cueZh === undefined ? {} : { targetCueZh: cueZh }),
      answerText: answer?.quote, ...(bridgeZh === undefined ? {} : { bridgeZh }), note: note ?? stemNote({ sourceText: word, targetCue: cue }) })
  }
  for (const [index, item] of reader.list(value.answer, `${where} answer`).entries()) {
    const spot = `${where} answer[${index + 1}]`
    const { word, at, relation, note } = reader.fields(item, spot, ['note'], ['word', 'at', 'relation'])
    if (at === undefined && evidence.some(({ quote }) => quote)) reader.fail(spot, '缺 at')
    const range = at === undefined ? null : reader.quote(at, `${spot}.at`)
    paraphrases.push({ sourceText: word ?? question.options[question.answerKey], sourceRole: 'correctOption',
      ...(range ? { targetText: range.quote, targetParagraphId: range.paragraphId } : {}), relationType: relation ?? 'paraphrase', note })
  }
  const english = value.evidenceEn === undefined ? evidence.map(({ range }) => range).filter(Boolean)
    : reader.list(value.evidenceEn, `${where} evidenceEn`).map(words => reader.quote(words, `${where} evidenceEn`)).filter(Boolean)
  if (english.length && value.evidenceZh === undefined) reader.fail(where, '缺 evidenceZh')
  if (!english.length && value.evidenceZh !== undefined) reader.fail(where, '没有原文依据，不写 evidenceZh')
  return { english, chinese: value.evidenceZh, analysis: {
    skill: { primary: skillOf(family, subtype), ...(value.secondary ? { secondary: value.secondary } : {}) },
    similarityProfile: { family, subtype, detailScope: family === 'detail' ? third : null, technique: family === 'writing-method' ? third : null },
    questionFocus: value.focus, stemTranslationZh: value.stemZh, locateBy: value.locateBy, locateFindZh: value.find, optionAnalysis, locationParaphrases: paraphrases } }
}

const quotesOr = (reader, quotes, text) => quotes ?? quotedEnglish(text, reader.sources)

function readSevenQuestion(reader, number, question, written) {
  const where = `第 ${number} 题`
  const value = reader.fields(written, where, ['position', 'role', 'mechanism', 'topicClues', 'before', 'after', 'signals', 'lock', 'find', 'explain', 'matched', 'evidenceEn', 'evidenceZh', 'insertZh'],
    ['supporting', 'heading', 'quotes', 'wrong'])
  const mechanism = (name, spot) => MECHANISM[name] ?? (reader.fail(spot, `mechanism 要是 ${Object.keys(MECHANISM).join('、')}`), null)
  const home = blankParagraph(reader.group, number)
  const side = (words, spot) => words === '' ? '' : reader.quote(words, spot, { home })?.quote
  return { blankId: question.blankId, positionFacet: `seven-choices.position.${value.position}`, roleFacet: `seven-choices.role.${value.role}`,
    primaryMechanismFacet: mechanism(value.mechanism, where), supportingMechanismFacets: reader.list(value.supporting ?? [], `${where} supporting`).map(name => mechanism(name, `${where} supporting`)),
    topicClues: value.topicClues,
    contextEvidence: { paragraphId: home, ...(value.heading === undefined ? {} : { headingAnchor: value.heading }), beforeQuote: side(value.before, `${where} before`), afterQuote: side(value.after, `${where} after`) },
    mechanismSignals: reader.list(value.signals, `${where} signals`).map(item => {
      const [signalSide, signalText, targetText, relation, own] = reader.row(item, `${where} signals`, 4, 5)
      return { mechanismFacet: mechanism(own ?? value.mechanism, `${where} signals`), signalText, signalSide, targetText, relation }
    }),
    lock: value.lock, find: { text: value.find, quotes: quotesOr(reader, value.quotes, value.find) }, explain: value.explain,
    distractors: Object.entries(value.wrong ?? {}).map(([label, item]) => {
      const { text, quotes } = typeof item === 'string' ? { text: item } : reader.fields(item, `${where} wrong.${label}`, ['text'], ['quotes'])
      if (typeof text !== 'string') reader.fail(`${where} wrong.${label}`, '要写文字')
      return { label, text, quotes: quotesOr(reader, quotes, text) }
    }),
    optionFit: { matchedClues: reader.list(value.matched, `${where} matched`).map(item => {
      const [contextSide, optionSide, relation] = reader.row(item, `${where} matched`, 3, 3)
      return { contextSide, optionSide, relation }
    }) } }
}

function readClozeBlank(reader, number, question, written) {
  const where = `第 ${number} 题`
  const value = reader.fields(written, where, ['pos', 'role', 'context', 'check', 'find', 'dict', 'wrong', 'evidence', 'evidenceEn', 'evidenceZh', 'insertZh'], ['posLabel', 'quotes', 'here'])
  const passage = [...reader.texts.values()]
  return { blankId: question.blankId, blankNo: Number(number), pos: value.pos, role: value.role, context: value.context,
    find: { check: value.check, ...(value.posLabel === undefined ? {} : { posLabel: value.posLabel }), text: value.find, quotes: quotesOr(reader, value.quotes, value.find) },
    correctFit: { optionLabel: question.answerKey, dictMeaning: value.dict, ...(value.here === undefined ? {} : { meaning: value.here }) },
    distractorGlosses: reader.keyed(value.wrong, `${where} wrong`, Object.keys(question.options).filter(label => label !== question.answerKey)).map(([label, item]) => {
      const [meaning, own] = typeof item === 'string' ? [item] : reader.row(item, `${where} wrong.${label}`, 2, 2)
      const quote = own ?? quotedEnglish(meaning, passage)[0]
      if (!quote) reader.fail(`${where} wrong.${label}`, '没有引原文')
      return { optionLabel: label, optionText: question.options[label], meaning, quote }
    }),
    evidence: reader.list(value.evidence, `${where} evidence`).map(item => {
      const [type, signalSide, signalText, relation, targetText] = reader.row(item, `${where} evidence`, 4, 5)
      return { type, signalText, signalSide, ...(targetText === undefined ? {} : { targetText }), relation }
    }) }
}

// `answer` is for old drafts that kept one of several official forms; writers are not told of it.
function readGrammarBlank(reader, number, question, written) {
  const where = `第 ${number} 题`
  const value = reader.fields(written, where, ['facet', 'route', 'reason', 'evidence', 'evidenceEn', 'evidenceZh', 'insertZh'], ['role', 'features', 'answer'])
  return { blankId: question.blankId, blankNo: Number(number), blankType: String(value.facet).split('.')[0], hint: question.prompt ?? null,
    facetKey: `grammar-fill.${value.facet}`, answer: value.answer ?? question.answerKey, role: value.role ?? null,
    similarityProfile: { route: value.route, features: value.features ?? [] }, reason: value.reason,
    evidence: reader.list(value.evidence, `${where} evidence`).map(item => {
      const [type, signalText, relation] = reader.row(item, `${where} evidence`, 3, 3)
      return { type, signalText, signalSide: 'passage', relation }
    }) }
}

const GROUP_FIELDS = { reading: ['discourse'], seven: ['discourse', 'extraOptions'], cloze: ['mainLine'], grammar: [] }

function readGroupFields(reader, family, short) {
  if (family === 'reading') {
    const { summary, paragraphs } = reader.fields(short.discourse, 'discourse', ['summary', 'paragraphs'])
    return { discourseStructure: { summary, paragraphs: Object.entries(paragraphs ?? {}).map(([alias, item]) => {
      const [about, role] = reader.row(item, `discourse.${alias}`, 2, 2)
      return { paragraphId: reader.paragraph(alias, 'discourse'), summary: about, function: role }
    }) } }
  }
  if (family === 'seven') {
    const { summary, units } = reader.fields(short.discourse, 'discourse', ['summary', 'units'])
    const labels = reader.group.optionBank.map(({ label }) => label).filter(label => !reader.group.questions.some(({ answerKey }) => answerKey === label))
    return { discourseStructure: { summary, units: reader.list(units, 'discourse.units').map((item, index) => {
      const unit = reader.fields(item, `discourse.units[${index + 1}]`, ['at', 'summary', 'function'], ['heading'])
      return { unitId: `unit-${reader.key}-${index + 1}`, ...(unit.heading === undefined ? {} : { heading: unit.heading }),
        paragraphIds: reader.paragraphs(unit.at, 'discourse.units'), summary: unit.summary, function: unit.function }
    }) },
    extraOptions: Object.fromEntries(reader.keyed(short.extraOptions, 'extraOptions', labels).map(([label, item]) => {
      const { target, secondary, kind, shadowOf, shared, text, quotes } = reader.fields(item, `extraOptions.${label}`, ['kind', 'text'], ['target', 'secondary', 'shadowOf', 'shared', 'quotes'])
      return [label, { target: target ?? null, secondary: secondary ?? null, kind, shadowOf: shadowOf ?? null, shared: shared ?? [], text, quotes: quotesOr(reader, quotes, text) }]
    })) }
  }
  if (family === 'cloze') {
    const { theme, paragraphs, emotion } = reader.fields(short.mainLine, 'mainLine', ['theme', 'paragraphs', 'emotion'])
    const [text, own] = typeof theme === 'string' ? [theme] : reader.row(theme, 'mainLine.theme', 2, 2)
    const quote = own ?? quotedEnglish(text, [...reader.texts.values()])[0]
    if (!quote) reader.fail('mainLine.theme', '没有引原文')
    return { mainLine: { theme: { text, quote }, paragraphs: reader.keyed(paragraphs, 'mainLine.paragraphs', [...reader.aliases.keys()])
      .map(([alias, line]) => ({ paragraphId: reader.aliases.get(alias), text: line })), emotion } }
  }
  return {}
}

const MARKED = new Set(['locateFindZh', 'explanation', 'relationNote', 'note', 'bridgeZh'])
const strings = (value, field = '') => typeof value === 'string' ? [{ field, text: value }]
  : value && typeof value === 'object' ? Object.entries(value).flatMap(([key, item]) => strings(item, Array.isArray(value) ? field : key)) : []

/** The full staged draft of one group from its short draft. Throws ShortLectureError naming every place that cannot be settled. */
export function expandLecture(request, short) {
  const { group: key, sourceGroup: { material } } = request
  const family = familyOf(key)
  if (!family) throw new Error(`这一组没有短稿写法：${key}`)
  if (!short || typeof short !== 'object' || Array.isArray(short)) throw new ShortLectureError(['短稿不是一个 JSON 对象'])
  if (family === 'writing') {
    const [field, schemaVersion] = WRITING[key]
    const extra = ['schemaVersion', 'taskType', 'blocked', 'modelAnswer', field].filter(name => Object.hasOwn(short, name))
    if (extra.length) throw new ShortLectureError([`这几项由程序补，不写：${extra.join('、')}`])
    if (typeof short.standard?.essay !== 'string') throw new ShortLectureError(['缺 standard.essay'])
    return { taskType: key, modelAnswer: short.standard.essay, [field]: { schemaVersion, ...structuredClone(short) } }
  }
  const { paper, group } = material
  const reader = new Reader(key, group, pictureAliases(request))
  const id = ids(key)
  reader.fields(short, '短稿', ['overview', 'translation', 'sentences', ...GROUP_FIELDS[family], 'questions'])
  const questions = questionNumbers(key, group)
  const translation = readTranslation(reader, short.translation, id)
  const { selected, annotations: structures } = readSentences(reader, short.sentences ?? [], translation, id, questions)
  const fields = readGroupFields(reader, family, short)
  const analyses = {}
  const annotations = []
  for (const [number, written] of reader.keyed(short.questions, 'questions', [...questions.keys()])) {
    const question = questions.get(number)
    if (family === 'reading') {
      const { english, chinese, analysis } = readReadingQuestion(reader, number, question, written)
      analyses[question.id] = analysis
      if (english.length) annotations.push(answerEvidence(reader, number, question, english, chinese ?? [], translation, id))
      continue
    }
    analyses[question.id] = { seven: readSevenQuestion, cloze: readClozeBlank, grammar: readGrammarBlank }[family](reader, number, question, written)
    const english = reader.list(written?.evidenceEn, `第 ${number} 题 evidenceEn`).map(words => reader.quote(words, `第 ${number} 题 evidenceEn`, { home: blankParagraph(group, number) })).filter(Boolean)
    annotations.push(answerEvidence(reader, number, question, english, written?.evidenceZh, translation, id), answerInsertion(reader, number, question, written?.insertZh, translation, id))
  }
  if (reader.problems.length) throw new ShortLectureError([...new Set(reader.problems)])
  const named = family === 'reading' ? value => reader.prose(value) : value => value
  const analysis = named({
    schemaVersion: SCHEMA[family], paperId: paper.paperId, sourceAssetVersion: paper.sourceAssetVersion, targetGroups: [group.groupId],
    meta: { generatedBy: 'external-ai', promptVersion: SCHEMA[family], reviewStatus: 'reviewed' },
    groups: { [group.groupId]: { overview: short.overview, fullTranslationZh: translation.full, selectedLongSentences: selected,
      teachingContent: { schemaVersion: TEACHING, sourceTextId: id.source, sourceAssetVersion: paper.sourceAssetVersion,
        translation: { textId: id.translation, legacyField: 'fullTranslationZh', paragraphs: translation.paragraphs },
        completedSourceTexts: [...reader.completed].map(([paragraphId, text], index) => ({ textId: id.completed(index), paragraphId, text })),
        annotations: [...annotations, ...structures] }, ...fields } },
    [family === 'reading' || family === 'seven' ? 'questions' : 'blanks']: analyses,
  })
  const said = strings(analysis)
  // Only these reading fields are printed with 第几段 in place of the mark; anywhere else students would read the long id.
  const marks = said.filter(({ field, text }) => /\[\[/u.test(text) && !(family === 'reading' && MARKED.has(field)))
  if (marks.length) throw new ShortLectureError([`这里不能写 [[ ]]${family === 'reading' ? '，只有 find、why、note、bridgeZh 能写' : '，用「上一段」或引原文'}：${marks[0].text.slice(0, 40)}`])
  const left = said.map(({ text }) => /\[\[@[a-z]*/u.exec(text)?.[0]).find(Boolean)
  if (left) throw new ShortLectureError([`没有这个段落：${left}`])
  // An alias outside a mark would be read by students.
  const bare = /(?<![\w.@])@[a-z]{1,2}(?![\w.])/u
  const onPaper = [...reader.sources, ...group.questions.flatMap(({ stem, options }) => [stem, ...Object.values(options)])]
  const alias = said.map(({ text }) => bare.exec(text)?.[0]).find(found => found && !onPaper.some(text => text.includes(found)))
  if (alias) throw new ShortLectureError([`讲解里留了段落代号 ${alias}${family === 'reading' ? '，指段落要写成 [[@b]]' : ''}`])
  return analysis
}

// ---------- writing a full draft short ----------

const same = (left, right) => JSON.stringify(left) === JSON.stringify(right)
const unless = (drop, field) => drop ? {} : field

/** The short draft that expands to `full`. Used by tests and measurements only: writers never see a full draft. */
export function compactLecture(request, full) {
  const { group: key, sourceGroup: { material: { group } } } = request
  const family = familyOf(key)
  if (family === 'writing') {
    const [field] = WRITING[key]
    const { schemaVersion: _, ...rest } = full[field]
    return structuredClone(rest)
  }
  const reader = new Reader(key, group)
  const pictures = new Map([...pictureAliases(request)].map(([name, id]) => [id, name]))
  const alias = new Map([...reader.aliases].map(([name, id]) => [id, name]))
  const prose = value => typeof value === 'string' ? value.replace(/\[\[([^\]|]+)(?=\||\]\])/gu, (mark, id) => alias.has(id) ? `[[${alias.get(id)}` : mark)
    : Array.isArray(value) ? value.map(prose) : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([name, item]) => [name, prose(item)])) : value
  const cut = (text, { start, end }) => { const all = Array.from(text); return writeQuote(text, all.slice(0, start).join('').length, all.slice(0, end).join('').length) }
  const inParagraph = (id, quote, home) => {
    const text = reader.texts.get(id)
    const at = text.indexOf(quote)
    return `${id === home ? '' : `${alias.get(id)}|`}${writeQuote(text, at, at + quote.length)}`
  }
  const own = full.groups[group.groupId]
  const { translation, annotations } = own.teachingContent
  const zhParagraphs = new Map(translation.paragraphs.map(item => [item.paragraphId, item]))
  const chinese = (range, homes) => {
    const { quote, sourceParagraphIds } = zhParagraphs.get(range.paragraphId)
    const written = cut(quote, range)
    const probe = new Reader(key, group)
    const plain = placeChinese(probe, written, '', translation.paragraphs, homes, range.textId)
    return plain?.paragraphId === range.paragraphId && plain.start === range.start ? written : `${alias.get(sourceParagraphIds[0])}|${written}`
  }
  const structure = new Map(annotations.filter(({ kind }) => kind === 'sentence-structure').map(item => [item.selectedSentenceId, item]))
  const numbers = questionNumbers(key, group)
  const numberById = new Map([...numbers].map(([number, { id }]) => [id, number]))
  const sentences = own.selectedLongSentences.map(sentence => {
    const { sourceRanges, translationRanges } = structure.get(sentence.sentenceId)
    const text = reader.completed.get(sentence.paragraphId) ?? reader.texts.get(sentence.paragraphId)
    const main = sourceRanges.map(range => cut(text, range))
    const zh = translationRanges.map(range => chinese(range, [sentence.paragraphId]))
    return { at: inParagraph(sentence.paragraphId, sentence.sourceText), ...unless(!sentence.relatedQuestionIds.length, { for: sentence.relatedQuestionIds.map(id => Number(numberById.get(id))) }),
      zh: sentence.translationZh, analysis: sentence.analysisZh, underline: sentence.underlineRanges.map(range => cut(sentence.displayText, range)),
      ...unless(sourceRanges.length === 1 && sourceRanges[0].quote === sentence.displayText, { main }),
      ...unless(translationRanges.length === 1 && translationRanges[0].quote === sentence.translationZh, { mainZh: zh }) }
  })
  const located = Object.groupBy(annotations.filter(({ kind }) => kind !== 'sentence-structure'), ({ kind, questionIds: [id] }) => `${kind} ${id}`)
  const evidence = (question, home) => {
    const found = located[`answer-evidence ${question.id}`] ?? []
    const english = found.flatMap(({ sourceRanges }) => sourceRanges)
    return { english, evidenceEn: english.map(range => `${range.paragraphId === home ? '' : `${alias.get(range.paragraphId)}|`}${cut(reader.texts.get(range.paragraphId), range)}`),
      evidenceZh: found.flatMap(({ translationRanges }) => translationRanges).map(range => chinese(range, [...new Set(english.map(({ paragraphId }) => paragraphId))])) }
  }
  const located3 = (question, home) => {
    const { evidenceEn, evidenceZh } = evidence(question, home)
    return { evidenceEn, evidenceZh, insertZh: chinese(located[`answer-insertion ${question.id}`][0].translationRanges[0], [home]) }
  }
  const quotes = (given, text) => unless(same(given, quotedEnglish(text, reader.sources)), { quotes: given })
  const short = { overview: own.overview,
    translation: Object.fromEntries(translation.paragraphs.map(({ sourceParagraphIds, quote }) => [sourceParagraphIds.map(id => alias.get(id)).join(' '), quote])), sentences }
  if (family === 'reading') {
    const { summary, paragraphs } = own.discourseStructure
    short.discourse = { summary, paragraphs: Object.fromEntries(paragraphs.map(item => [alias.get(item.paragraphId), [item.summary, item.function]])) }
  }
  const tail = name => name.split('.').at(-1)
  if (family === 'seven') {
    const { summary, units } = own.discourseStructure
    short.discourse = { summary, units: units.map(unit => ({ at: unit.paragraphIds.map(id => alias.get(id)).join(' '), ...(unit.heading === undefined ? {} : { heading: unit.heading }), summary: unit.summary, function: unit.function })) }
    short.extraOptions = Object.fromEntries(Object.entries(own.extraOptions).map(([label, { target, secondary, kind, shadowOf, shared, text, quotes: given }]) => [label,
      { ...unless(target === null, { target }), ...unless(secondary === null, { secondary }), kind, ...unless(shadowOf === null, { shadowOf }), ...unless(!shared.length, { shared }), text, ...quotes(given, text) }]))
  }
  const { theme } = own.mainLine ?? {}
  if (family === 'cloze') short.mainLine = { theme: quotedEnglish(theme.text, [...reader.texts.values()])[0] === theme.quote ? theme.text : [theme.text, theme.quote], paragraphs: Object.fromEntries(own.mainLine.paragraphs.map(({ paragraphId, text }) => [alias.get(paragraphId), text])), emotion: own.mainLine.emotion }
  const write = {
    reading(question, item) {
      const { family: kind, subtype, detailScope, technique } = item.similarityProfile
      const { english, evidenceEn, evidenceZh } = evidence(question)
      const correct = item.optionAnalysis.find(({ status }) => status === 'correct')
      const stem = item.locationParaphrases.find(({ sourceRole }) => sourceRole === 'stem')
      const role = (given, index) => given === (index ? 'supporting' : 'primary')
      const options = Object.fromEntries(item.optionAnalysis.map(option => {
        const printed = question.options[option.label]
        if (option === correct) {
          return [option.label, { zh: option.optionTranslationZh, evidence: option.evidence.map((entry, index) => entry.mediaId
            ? { figure: pictures.get(entry.mediaId) ?? entry.mediaId, seenZh: entry.figureZh, lookZh: entry.lookZh, ...unless(role(entry.role, index), { role: entry.role }) }
            : [inParagraph(entry.paragraphId, entry.quote), entry.anchor, ...(role(entry.role, index) ? [] : [entry.role])]) }]
        }
        const { primaryType, subtype: sub, secondaryType, sourceQuote, claim, optionText, explanation, relationNote, ...rest } = option.trap
        const rows = (option.trapEvidence ?? []).map(({ paragraphId, quote, anchor }) => [inParagraph(paragraphId, quote), anchor])
        // An entity or scope trap may name its sentence without the row that says where it stands.
        const holder = sourceQuote && !rows.length ? [...reader.texts].find(([, text]) => text.includes(sourceQuote))[0] : null
        return [option.label, { zh: option.optionTranslationZh, trap: sub ? `${primaryType}/${sub}` : primaryType,
          ...(rows.length ? { at: rows[0], ...unless(rows.length === 1, { alsoAt: rows.slice(1) }) } : holder ? { at: inParagraph(holder, sourceQuote) } : {}), ...rest,
          ...unless(claim === undefined || claim === printed, { claim }), ...unless(optionText === undefined || (primaryType !== 'sourceLexicalTrap' && optionText === printed), { optionText }),
          ...(secondaryType ? { secondaryType } : {}), why: explanation ?? relationNote }]
      }))
      const quoted = correct.evidence.filter(({ quote }) => quote).map(({ quote }) => quote)
      const answerIn = stem && quoted.find(quote => quote.includes(stem.answerText))
      return { profile: [kind, subtype, detailScope ?? technique].filter(Boolean).join('/'), ...(item.skill.secondary ? { secondary: item.skill.secondary } : {}),
        focus: item.questionFocus, stemZh: item.stemTranslationZh, locateBy: item.locateBy, find: item.locateFindZh, options,
        ...(stem ? { locate: { word: stem.sourceText, at: inParagraph(stem.targetParagraphId, stem.targetText), ...(stem.targetCue === undefined ? {} : { cue: stem.targetCue }),
          ...(stem.sourceZh === undefined ? {} : { wordZh: stem.sourceZh }), ...(stem.targetCueZh === undefined ? {} : { cueZh: stem.targetCueZh }),
          answerText: writeQuote(answerIn, answerIn.indexOf(stem.answerText), answerIn.indexOf(stem.answerText) + stem.answerText.length),
          ...(stem.bridgeZh === undefined ? {} : { bridgeZh: stem.bridgeZh }), ...unless(stem.note === stemNote(stem), { note: stem.note }) } } : {}),
        answer: item.locationParaphrases.filter(entry => entry !== stem).map(entry => ({ ...unless(entry.sourceText === question.options[question.answerKey], { word: entry.sourceText }),
          ...(entry.targetText === undefined ? {} : { at: inParagraph(entry.targetParagraphId, entry.targetText) }), ...unless(entry.relationType === 'paraphrase', { relation: entry.relationType }), note: entry.note })),
        ...unless(same(english.map(({ quote }) => quote), quoted), { evidenceEn }), ...(english.length ? { evidenceZh } : {}) }
    },
    seven(question, item, number) {
      const context = item.contextEvidence
      const home = blankParagraph(group, number)
      const primary = item.primaryMechanismFacet
      return { position: tail(item.positionFacet), role: tail(item.roleFacet), mechanism: tail(primary), ...unless(!item.supportingMechanismFacets?.length, { supporting: item.supportingMechanismFacets?.map(tail) }),
        topicClues: item.topicClues, ...(context.headingAnchor === undefined ? {} : { heading: context.headingAnchor }),
        before: context.beforeQuote && inParagraph(home, context.beforeQuote, home), after: context.afterQuote && inParagraph(home, context.afterQuote, home),
        signals: item.mechanismSignals.map(entry => [entry.signalSide, entry.signalText, entry.targetText, entry.relation, ...(entry.mechanismFacet === primary ? [] : [tail(entry.mechanismFacet)])]),
        lock: item.lock, find: item.find.text, ...quotes(item.find.quotes, item.find.text), explain: item.explain,
        ...unless(!item.distractors.length, { wrong: Object.fromEntries(item.distractors.map(({ label, text, quotes: given }) => [label, same(given, quotedEnglish(text, reader.sources)) ? text : { text, quotes: given }])) }),
        matched: item.optionFit.matchedClues.map(({ contextSide, optionSide, relation }) => [contextSide, optionSide, relation]), ...located3(question, home) }
    },
    cloze(question, item, number) {
      const passage = [...reader.texts.values()]
      return { pos: item.pos, role: item.role, context: item.context, check: item.find.check, ...(item.find.posLabel === undefined ? {} : { posLabel: item.find.posLabel }),
        find: item.find.text, ...quotes(item.find.quotes, item.find.text), dict: item.correctFit.dictMeaning, ...(item.correctFit.meaning === undefined ? {} : { here: item.correctFit.meaning }),
        wrong: Object.fromEntries(item.distractorGlosses.map(({ optionLabel, meaning, quote }) => [optionLabel, quotedEnglish(meaning, passage)[0] === quote ? meaning : [meaning, quote]])),
        evidence: item.evidence.map(({ type, signalSide, signalText, relation, targetText }) => [type, signalSide, signalText, relation, ...(targetText === undefined ? [] : [targetText])]),
        ...located3(question, blankParagraph(group, number)) }
    },
    grammar(question, item, number) {
      const { route, features } = item.similarityProfile
      return { facet: item.facetKey.replace('grammar-fill.', ''), ...unless(item.role === null, { role: item.role }), route, ...unless(!features.length, { features }),
        ...unless(item.answer === question.answerKey, { answer: item.answer }), reason: item.reason,
        evidence: item.evidence.map(({ type, signalText, relation }) => [type, signalText, relation]), ...located3(question, blankParagraph(group, number)) }
    },
  }[family]
  const items = full.questions ?? full.blanks
  short.questions = Object.fromEntries([...numbers].map(([number, question]) => [number, write(question, items[question.id], number)]))
  return prose(short)
}

/**
 * What a full draft says, with the names a writer is free to choose (annotation, sentence and text ids) and the
 * order of the annotations taken out. Every quote, offset, link and word stays exactly as it is.
 */
export function lectureContent(key, full) {
  const analysis = structuredClone(full)
  if (familyOf(key) === 'writing') return analysis
  const [own] = Object.values(analysis.groups)
  const teaching = own.teachingContent
  const names = new Map([[teaching.sourceTextId, 'source'], [teaching.translation.textId, 'translation'],
    ...teaching.completedSourceTexts.map(({ textId, paragraphId }) => [textId, `completed ${paragraphId}`]),
    ...teaching.translation.paragraphs.map(({ paragraphId }, index) => [paragraphId, `zh ${index}`]),
    ...own.selectedLongSentences.map(({ sentenceId }, index) => [sentenceId, `sentence ${index}`])])
  const rename = value => typeof value === 'string' ? names.get(value) ?? value : Array.isArray(value) ? value.map(rename)
    : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map(name => [name, rename(value[name])])) : value
  const content = rename(analysis)
  const [group] = Object.values(content.groups)
  for (const [index, unit] of (group.discourseStructure?.units ?? []).entries()) unit.unitId = `unit ${index}`
  group.teachingContent.annotations = group.teachingContent.annotations.map(({ annotationId: _, ...item }) => JSON.stringify(item)).sort()
  group.teachingContent.completedSourceTexts.sort((left, right) => left.textId < right.textId ? -1 : 1)
  return content
}
