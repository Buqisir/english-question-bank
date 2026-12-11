// 听句填词听写单的选句挖空规则 dict-1（BUB-483，方案 https://claude.ai/artifact/D8nmekXWvyKLbAJUiaGPtf）。
//
// 只用库里已有的数据（逐句时间、答案依据、正确选项、连读弱读标注、词表），纯程序、不调模型：
// 同一批材料、同一组选项，每次生成结果一模一样（不用随机数，平分时按段序、句序定）。
// 页面和服务器共用：服务器保存听写单时按它算，预览页也按它算。
//
// 选句：一张默认 10 句（6–15），按「藏着答案的句子 → 有连读弱读标注的句子 → 信息词多的句子」取够为止；
// 句长 6–25 个词；取完按段、按原文顺序排。
// 选空：每句 1–3 处，每处最多连着 3 个词；挖掉的词不超过全句三分之一；句首词不挖；两处之间至少隔 2 个词；
// 人名等句中大写的专名不挖（正确选项里出现的除外）。
import { dictationWords, lemmaCandidates } from '../listening-rec/dictation.mjs'
import { CONNECTED_SPEECH_TYPES } from '../listening-connected-speech/format.mjs'

export const DICTATION_RULE = 'dict-1'
export const DICTATION_MODES = Object.freeze({
  key: '关键信息',
  connected: '连读弱读',
  // 默认词表是这几段里的课标低频词和超纲词（服务器给），老师也可以贴自己的词表。
  words: '生词',
  whole: '整句听写',
})
export const DICTATION_COUNT = Object.freeze({ min: 6, max: 15, default: 10 })
// 句长：挖空三档优先取 25 词以内的句子，不够数才用 26–40 词的（只挖 1–3 处，书写量不随句长涨）；
// 整句听写只取 25 词以内（规划线程 12-11 定）。
export const DICTATION_SENTENCE_WORDS = Object.freeze({ min: 6, max: 25, maxBlanked: 40 })
// 连读档一句里最多挖 2 处「只有一个虚词」的弱读空，其余名额给连读、吞音，免得一句全是小词。
const MAX_FUNCTION_ONLY = 2
const MAX_BLANKS = 3
const MAX_SPAN_WORDS = 3
const MIN_GAP_WORDS = 2

const MONTHS_DAYS = new Set(`january february march april may june july august september october november december
monday tuesday wednesday thursday friday saturday sunday weekend weekday morning afternoon evening tonight
today tomorrow yesterday noon midnight o'clock half quarter past dollars dollar pounds pound cents yuan percent
minutes minute hours hour days weeks months years`.split(/\s+/))

// 选项里不算「与正确选项对应的词」的虚词（选项常是 At the bank. / To buy some flowers.）。
const OPTION_STOP = new Set(`a an the at in on to of for by with from about and or but some any his her their its my your our
he she it they we you i is are was were be been do does did have has had will would can could should may might must not
this that these those there what which who how why when where`.split(/\s+/))

// 连读标注挑哪处：连成一串的先挑，其次弱读、吞音……
const CONNECTED_PRIORITY = ['link', 'weak', 'elision', 'flap', 'assim', 'h_drop', 'glottal']

const fold = text => String(text).normalize('NFKC').toLowerCase().replace(/[’‘ʼ`]/g, "'")

/** 一个词的词形集合（比对选项、指定词用）。 */
function forms(display) {
  return new Set(lemmaCandidates(display))
}

function optionWordSet(texts) {
  const set = new Set()
  for (const text of texts) {
    for (const word of dictationWords(text ?? '')) {
      const folded = fold(word.display)
      if (OPTION_STOP.has(folded)) continue
      for (const form of forms(word.display)) set.add(form)
    }
  }
  return set
}

function isTimeOrNumber(word) {
  // one 多半是代词（the red one / one of them），不当数字挖；写成 1 的照挖。
  if (fold(word.display) === 'one') return false
  return word.kind === 'number' || MONTHS_DAYS.has(fold(word.display))
}

/** 句中大写的专名（人名、地名）：正确选项里出现的才可以挖。 */
function blockedProper(word, optionWords) {
  return word.kind === 'proper' && ![...forms(word.display)].some(form => optionWords.has(form))
}

/** 原文依据和这句有没有重叠（依据可能是半句，也可能跨两句）。 */
function overlaps(quote, sentence) {
  const a = String(quote ?? '').trim()
  const b = String(sentence).trim()
  if (!a || !b) return false
  if (a.includes(b) || b.includes(a)) return true
  // 跨句的依据：句子的前 4 个词或后 4 个词在依据里。
  const words = b.split(/\s+/)
  return words.length >= 4 && (a.includes(words.slice(0, 4).join(' ')) || a.includes(words.slice(-4).join(' ')))
}

function sentenceShape(sentence) {
  const words = dictationWords(sentence.en)
  return { text: sentence.en, words, count: words.length, maxBlankWords: Math.max(1, Math.floor(words.length / 3)) }
}

/** 一处空：[wordStart, wordEnd) 连续词，带原句 UTF-16 区间。 */
function makeSpan(words, wordStart, wordEnd, reason, extra = {}) {
  return { wordStart, wordEnd, from: words[wordStart].start, to: words[wordEnd - 1].end, reason, ...extra }
}

/**
 * 从候选里挑空：候选按分数高到低试，满足「句首不挖、最多 3 处、每处 ≤3 词、总词数 ≤ 1/3、两处间隔 ≥2 词」才收。
 * 收完按句中位置排序。
 */
function pickSpans(shape, candidates, { maxFunctionOnly = MAX_BLANKS } = {}) {
  const chosen = []
  let used = 0
  let functionOnly = 0
  const sorted = [...candidates].sort((a, b) => b.score - a.score || a.span.wordStart - b.span.wordStart)
  for (const { span: raw } of sorted) {
    if (chosen.length >= MAX_BLANKS) break
    const span = wholeCompound(shape, raw)
    if (!span) continue
    const size = span.wordEnd - span.wordStart
    if (span.wordStart === 0 || size < 1 || size > MAX_SPAN_WORDS || used + size > shape.maxBlankWords) continue
    const clash = chosen.some(other => span.wordStart < other.wordEnd + MIN_GAP_WORDS && other.wordStart < span.wordEnd + MIN_GAP_WORDS)
    if (clash) continue
    const onlyFunction = shape.words.slice(span.wordStart, span.wordEnd).every(word => word.kind === 'function')
    if (onlyFunction && functionOnly >= maxFunctionOnly) continue
    if (onlyFunction) functionOnly += 1
    chosen.push(span)
    used += size
  }
  return chosen.sort((a, b) => a.wordStart - b.wordStart)
}

/** 连字符词（like-minded、twenty-five）不拆开挖：空位扩到整个词，扩完超过 3 个词就不要这处。 */
function wholeCompound(shape, span) {
  const { words, text } = shape
  let { wordStart, wordEnd } = span
  const joined = (left, right) => text.slice(words[left].end, words[right].start) === '-'
  while (wordStart > 0 && joined(wordStart - 1, wordStart)) wordStart -= 1
  while (wordEnd < words.length && joined(wordEnd - 1, wordEnd)) wordEnd += 1
  if (wordStart === span.wordStart && wordEnd === span.wordEnd) return span
  if (wordEnd - wordStart > MAX_SPAN_WORDS) return null
  return { ...span, wordStart, wordEnd, from: words[wordStart].start, to: words[wordEnd - 1].end }
}

/** 把相邻的同类候选词并成一处（如 twenty-five、half past ten、next Friday morning）。 */
function groupRuns(words, isCandidate) {
  const runs = []
  let start = -1
  for (let index = 0; index <= words.length; index += 1) {
    const hit = index < words.length && isCandidate(words[index], index)
    if (hit && start < 0) start = index
    if (!hit && start >= 0) {
      for (let from = start; from < index; from += MAX_SPAN_WORDS) runs.push([from, Math.min(index, from + MAX_SPAN_WORDS)])
      start = -1
    }
  }
  return runs
}

/** 关键信息档：数字时间价格、和正确选项对应的词、其余长实词。 */
function keyCandidates(shape, optionWords, { answerSentence }) {
  const { words } = shape
  const blocked = word => blockedProper(word, optionWords)
  const inOption = word => [...forms(word.display)].some(form => optionWords.has(form))
  const candidates = []
  for (const [start, end] of groupRuns(words, word => isTimeOrNumber(word) && !blocked(word))) {
    candidates.push({ span: makeSpan(words, start, end, 'number'), score: 40 + (answerSentence ? 20 : 0) })
  }
  for (const [start, end] of groupRuns(words, word => word.kind !== 'function' && !isTimeOrNumber(word) && !blocked(word) && inOption(word))) {
    candidates.push({ span: makeSpan(words, start, end, 'answer'), score: 50 })
  }
  for (const [index, word] of words.entries()) {
    if (word.kind !== 'content' || isTimeOrNumber(word) || inOption(word) || word.display.length < 5) continue
    candidates.push({ span: makeSpan(words, index, index + 1, 'content'), score: 10 + Math.min(word.display.length, 12) / 2 })
  }
  return candidates
}

/** 连读弱读档：标注跨到的词整块挖掉。 */
function connectedCandidates(shape, marks, optionWords) {
  const { words } = shape
  const candidates = []
  for (const mark of marks ?? []) {
    const start = words.findIndex(word => word.end > mark.from)
    let end = words.findIndex(word => word.start >= mark.to)
    if (end < 0) end = words.length
    if (start < 0 || end <= start) continue
    if (words.slice(start, end).some(word => blockedProper(word, optionWords))) continue
    const priority = CONNECTED_PRIORITY.indexOf(mark.type)
    const note = { types: [mark.type], name: CONNECTED_SPEECH_TYPES[mark.type] ?? mark.type, heard: mark.heard ?? '' }
    candidates.push({
      span: makeSpan(words, start, end, 'connected', { notes: [note] }),
      score: 30 - (priority < 0 ? CONNECTED_PRIORITY.length : priority) + (end - start),
    })
  }
  // 同一处有两条标注（如 link + weak 落在同两个词）时只留一个空，说明并在一起。
  const merged = new Map()
  for (const candidate of candidates) {
    const key = `${candidate.span.wordStart}:${candidate.span.wordEnd}`
    const existing = merged.get(key)
    if (!existing) merged.set(key, candidate)
    else {
      // 同一处的几条标注合成一行说明：「has：弱化 h、弱读，实际听到 /ɪz/」。
      const [note] = existing.span.notes
      const [added] = candidate.span.notes
      if (!note.types.includes(added.types[0])) {
        note.types.push(added.types[0])
        note.name = `${note.name}、${added.name}`
      }
      if (!note.heard) note.heard = added.heard
      existing.score = Math.max(existing.score, candidate.score)
    }
  }
  return [...merged.values()]
}

/** 指定词档：词表里的词（按常见词形还原对上）。 */
function wordCandidates(shape, wordList, optionWords) {
  const { words } = shape
  const candidates = []
  for (const [index, word] of words.entries()) {
    if (blockedProper(word, optionWords)) continue
    const hit = [...forms(word.display)].some(form => wordList.has(form))
    if (hit) candidates.push({ span: makeSpan(words, index, index + 1, 'word'), score: 20 + word.display.length / 100 })
  }
  return candidates
}

const NUMBER_SPELLING = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten',
  'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen', 'twenty']
const TENS = { 30: 'thirty', 40: 'forty', 50: 'fifty', 60: 'sixty', 70: 'seventy', 80: 'eighty', 90: 'ninety' }
const CONTRACTION_FULL = { "i'm": 'I am', "can't": 'cannot', "won't": 'will not', "let's": 'let us', "it's": 'it is',
  "that's": 'that is', "what's": 'what is', "there's": 'there is', "he's": 'he is', "she's": 'she is' }

/** 答案页并列的另一种写法：数字和英文、缩略和完整式。 */
function alternativeAnswer(answer) {
  const folded = fold(answer)
  if (/^\d+$/.test(folded)) {
    const n = Number(folded)
    if (n <= 20) return NUMBER_SPELLING[n]
    if (TENS[n]) return TENS[n]
    if (n < 100 && n % 10 && TENS[n - (n % 10)]) return `${TENS[n - (n % 10)]}-${NUMBER_SPELLING[n % 10]}`
    return null
  }
  const asNumber = NUMBER_SPELLING.indexOf(folded)
  if (asNumber >= 0) return String(asNumber)
  const tens = Object.entries(TENS).find(([, word]) => word === folded)
  if (tens) return tens[0]
  if (CONTRACTION_FULL[folded]) return CONTRACTION_FULL[folded]
  const match = folded.match(/^(\w+)n't$/)
  if (match && !["can", "won"].includes(match[1])) return `${answer.slice(0, match[1].length)} not`
  const tail = folded.match(/^(\w+)'(re|ve|ll|d)$/)
  if (tail) return `${answer.slice(0, tail[1].length)} ${{ re: 'are', ve: 'have', ll: 'will', d: 'would / had' }[tail[2]]}`
  return null
}

function finishBlank(sentence, span, hints) {
  const answer = sentence.en.slice(span.from, span.to)
  const wordCount = span.wordEnd - span.wordStart
  const alternative = alternativeAnswer(answer)
  return {
    from: span.from,
    to: span.to,
    answer,
    ...(alternative ? { alternative } : {}),
    wordCount,
    reason: span.reason,
    ...(hints.wordCount ? { showWordCount: true } : {}),
    ...(hints.initial ? { initial: answer.match(/[\p{L}\p{N}]/u)?.[0] ?? '' } : {}),
    ...(span.notes ? { notes: span.notes } : {}),
  }
}

function informationScore(shape) {
  return shape.words.reduce((sum, word) => sum + (word.kind === 'number' ? 3 : word.kind === 'content' ? (word.display.length >= 5 ? 2 : 1) : 0), 0)
}

/**
 * @param {object} input
 * @param {Array<{ paperId: string, segmentId: string, segmentNo?: number|null, paperTitle?: string,
 *   sentences: Array<{ id: string, en: string, speaker?: string, questionNumbers?: number[], passes: Array<{start:number,end:number}> }>,
 *   questions?: Array<{ questionNo: number, correctOptionText?: string, evidenceQuote?: string }>,
 *   marks?: Record<string, Array<{ type: string, from: number, to: number, heard?: string }>> }>} input.materials
 * @param {'key'|'connected'|'words'|'whole'} [input.mode]
 * @param {number} [input.count]
 * @param {string[]} [input.words] 指定词档的词表
 * @param {string[]} [input.exclude] 老师换掉的句子 id
 * @param {{ wordCount?: boolean, initial?: boolean }} [input.hints]
 */
export function buildDictationSheet({ materials, mode = 'key', count = DICTATION_COUNT.default, words: wordList = [], exclude = [], hints = {} }) {
  if (!Object.hasOwn(DICTATION_MODES, mode)) throw new TypeError(`未知档位 ${mode}`)
  const target = Math.min(DICTATION_COUNT.max, Math.max(DICTATION_COUNT.min, Math.round(Number(count) || DICTATION_COUNT.default)))
  const resolvedHints = { wordCount: hints.wordCount !== false, initial: hints.initial === true }
  const wordSet = new Set(wordList.flatMap(word => lemmaCandidates(String(word).trim())).filter(Boolean))
  const excluded = new Set(exclude)
  const pool = []
  let available = { connected: false }
  for (const [segmentIndex, material] of materials.entries()) {
    const questions = material.questions ?? []
    const optionWords = optionWordSet(questions.map(question => question.correctOptionText))
    for (const [sentenceIndex, sentence] of (material.sentences ?? []).entries()) {
      if (!sentence?.en || !Array.isArray(sentence.passes) || !sentence.passes.length) continue
      const shape = sentenceShape(sentence)
      const maxWords = mode === 'whole' ? DICTATION_SENTENCE_WORDS.max : DICTATION_SENTENCE_WORDS.maxBlanked
      if (shape.count < DICTATION_SENTENCE_WORDS.min || shape.count > maxWords) continue
      const marks = material.marks?.[sentence.id] ?? []
      if (marks.length) available.connected = true
      if (excluded.has(sentence.id)) continue
      // 哪几题的依据在这句：讲评逐句已标的 questionNumbers，加上原文依据和这句有重叠的题。
      const questionNumbers = [...new Set([
        ...(sentence.questionNumbers ?? []),
        ...questions.filter(question => overlaps(question.evidenceQuote, sentence.en)).map(question => question.questionNo),
      ])].sort((a, b) => a - b)
      const answerSentence = questionNumbers.length > 0
      const tier = answerSentence ? 0 : marks.length ? 1 : 2
      const long = shape.count > DICTATION_SENTENCE_WORDS.max ? 1 : 0
      pool.push({ material, segmentIndex, sentenceIndex, sentence, shape, marks, optionWords, answerSentence, questionNumbers, tier, long, info: informationScore(shape) })
    }
  }

  function blanksFor(entry) {
    if (mode === 'whole') return { spans: [], fallback: false }
    const { shape, marks, optionWords, answerSentence } = entry
    let candidates = mode === 'connected' ? connectedCandidates(shape, marks, optionWords)
      : mode === 'words' ? wordCandidates(shape, wordSet, optionWords)
        : keyCandidates(shape, optionWords, { answerSentence })
    let spans = pickSpans(shape, candidates, mode === 'connected' ? { maxFunctionOnly: MAX_FUNCTION_ONLY } : {})
    if (spans.length || mode === 'words') return { spans, fallback: false }
    // 这句在本档挖不出空时，退回关键信息档（标出来，预览里能看到）。
    candidates = keyCandidates(shape, optionWords, { answerSentence })
    spans = pickSpans(shape, candidates)
    return { spans, fallback: mode !== 'key' && spans.length > 0 }
  }

  const ranked = [...pool].sort((a, b) => {
    const tierA = mode === 'connected' ? (a.marks.length ? 0 : 1) * 3 + a.tier : mode === 'words' ? 0 : a.tier
    const tierB = mode === 'connected' ? (b.marks.length ? 0 : 1) * 3 + b.tier : mode === 'words' ? 0 : b.tier
    return a.long - b.long || tierA - tierB || b.info - a.info || a.segmentIndex - b.segmentIndex || a.sentenceIndex - b.sentenceIndex
  })
  const picked = []
  for (const entry of mode === 'words' ? rankWords(ranked) : ranked) {
    if (picked.length >= target) break
    const { spans, fallback } = blanksFor(entry)
    if (mode !== 'whole' && !spans.length) continue
    picked.push({ ...entry, spans, fallback })
  }
  picked.sort((a, b) => a.segmentIndex - b.segmentIndex || a.sentenceIndex - b.sentenceIndex)

  const items = picked.map((entry, index) => {
    const { material, sentence } = entry
    const firstWord = entry.shape.words[0]
    return {
      no: index + 1,
      ref: { paperId: material.paperId, segmentId: material.segmentId, sentenceId: sentence.id },
      text: sentence.en,
      ...(sentence.speaker ? { speaker: sentence.speaker } : {}),
      source: { paperTitle: material.paperTitle ?? '', segmentNo: material.segmentNo ?? null },
      questionNumbers: entry.questionNumbers,
      tier: ['answer', 'connected', 'info'][entry.tier],
      ...(entry.fallback ? { fallback: 'key' } : {}),
      blanks: entry.spans.map(span => finishBlank(sentence, span, resolvedHints)),
      ...(mode === 'whole' ? { firstWord: sentence.en.slice(firstWord.start, firstWord.end), wordCount: entry.shape.count } : {}),
    }
  })
  return {
    rule: DICTATION_RULE,
    mode,
    count: target,
    hints: resolvedHints,
    items,
    shortBy: Math.max(0, target - items.length),
    connectedAvailable: available.connected,
  }

  /** 指定词档：命中词多的句子先取，平分按原文顺序。 */
  function rankWords(entries) {
    const hits = entry => entry.shape.words.filter(word => [...forms(word.display)].some(form => wordSet.has(form))).length
    return [...entries].sort((a, b) => a.long - b.long || hits(b) - hits(a) || a.tier - b.tier || a.segmentIndex - b.segmentIndex || a.sentenceIndex - b.sentenceIndex)
  }
}

/** 印在纸上的一句：空位换成下划线（带词数、首字母），给预览、样张和纸面排版块共用。 */
export function sheetLineSegments(item) {
  const parts = []
  let at = 0
  for (const blank of item.blanks) {
    if (blank.from > at) parts.push({ kind: 'text', text: item.text.slice(at, blank.from) })
    parts.push({ kind: 'blank', wordCount: blank.wordCount, showWordCount: Boolean(blank.showWordCount), initial: blank.initial ?? null })
    at = blank.to
  }
  if (at < item.text.length) parts.push({ kind: 'text', text: item.text.slice(at) })
  return parts
}
