import { nationalLegacyProfile, materializationSlotSpecs, profileHeadingSpecs, validateNck1SourceMaterialization } from '../../shared/paper-canonical/nck1SourceMaterialization.mjs'
import { answerGridPairs as parseAnswerGridPairs, answerLineCells } from './objectiveAnswerGrid.mjs'
import { execFileSync } from 'node:child_process'

import { extractDocxDocumentStructure, extractDocxDocumentParagraphs } from '../paper-canonical/docxSourceAdapter.mjs'
import { writingNoticeGroup, writingWordCount } from '../../shared/paper-canonical/applicationWritingDisplay.mjs'
import { digestJson, sha256 } from '../../shared/paper-canonical/stable.mjs'
import { classifyWritingGivens } from '../../shared/paper-qa/writingGivenRoles.mjs'
import { WRITING_SAMPLE_LABEL } from './sourceReferenceWritingRules.mjs'
import { sampleLabelPart } from './sourceReferenceRoleDeclarations.mjs'

export const NCK1_DOCX_MATERIALIZATION_PRODUCER_VERSION =
  'nck1-docx-materialization-producer-v24'

const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
export const RECORDING_TRANSCRIPT_ID = 'recording-transcript'
export const RECORDING_TRANSCRIPT_TITLE = '听力原文（据录音 ASR 整理）'
// A number enclosed by underscores is a complete blank, even when OCR kept
// only one leading stroke. Do not leave that stroke in the surrounding prose.
// A number before a blank that carries its own, different number is prose: 「Step 2. __38__」 (BUB-667).
const BLANK = /(?<![\p{L}\p{N}_])_+\d{1,3}_+|(?:(?<!\d)(\d{1,3})[.．、]?\p{Zs}*(?!_+(?!\1_)\d{1,3}_))?_{2,}\d{0,3}_{0,}/gu
const COMBINED_ANSWER_BOUNDARY = /^(?:【)?(?:(?:英语|参考)|[^。！？!?\n]{0,120}英语试(?:题|卷)(?:参考)?)?答案(?:(?:及|与)(?:解析|详解|听力(?:原文|材料)))?(?:】)?[:：]?$/u
const INLINE_ANSWER_DETAIL = /(?:【)?(?:答案(?:及|与)?)?(?:解析|详解)(?:】)?\s*[:：]?|(?:Explanation|Analysis)\s*[:：]/iu
const LISTENING_TRANSCRIPT_TITLE = String.raw`(?:(?:英语)?听力(?:部分|试题|测试)?(?:原文|材料|录音稿|录音原文|录音材料|录音文稿|文稿)|录音(?:原文|文稿|稿)|答案及听力材料)`
// Some answer sheets use only 英语听力, 听力文本 or 听力稿. Keep these alternatives
// whole-heading only; the prefix-based writing boundary must not match prose.
const LISTENING_TRANSCRIPT_HEADING = new RegExp(String.raw`^(?:附[:：]?\s*)?(?:【)?(?:${LISTENING_TRANSCRIPT_TITLE}|英语听力|听力文本|听力稿)(?:[（(]录音稿[）)])?(?:】)?[:：]?$`, 'u')
// Titles that open the key's explanations; a declared sample heading does not reach past them (BUB-667).
const ANSWER_EXPLANATION_TITLE = /^(?:【)?(?:(?:参考)?答案|试题|试卷)?(?:详细解析|解析|详解)(?:】)?[:：]?$/u
const WRITING_SAMPLE_BOUNDARY = new RegExp(String.raw`^(?:(?:[一二三四五六七八九十]+[、.．]\s*|\(\s*[一二三四五六七八九十]+\s*\)\s*)?(?:附[:：，,]?\s*)?(?:【)?(?:(?:应用文|读后续写|续写|书面表达)(?:写作)?)?(?:评分|给分)|(?:【)?(?:答案(?:解析|详解)|解析|详解)|(?:附[:：]?\s*)?各档次|${LISTENING_TRANSCRIPT_TITLE}|AI\s+editions?\b)`, 'iu')
// Owner-defined closed scoring vocabulary and complete number + unit syntax.
const WRITING_SCORING_DIMENSION = /^(?:Content|Organization|Organisation|Structure|Language|Vocabulary|Grammar|Coherence|Cohesion|Accuracy|Fluency|Task|Communication|Overall|Expression|Style|Format|Word count|Handwriting)(.*)$/iu
const WRITING_SCORE_EXPRESSION = String.raw`(?:\d+(?:\.\d+)?|[零〇一二两三四五六七八九十百千万亿]+)\s*(?:分|points?\b|marks?\b)`
const WRITING_SCORE = new RegExp(WRITING_SCORE_EXPRESSION, 'iu')
const WRITING_SCORE_START = new RegExp(`^(?:${WRITING_SCORE_EXPRESSION})`, 'iu')
const WRITING_SCORE_AFTER_GLOSS = new RegExp(
  String.raw`\((?=[^()\n]*\p{Script=Han})[^()\n]*\)[ \t:：—–()\-]*${WRITING_SCORE_EXPRESSION}`, 'iu',
)
// Sources print "Text 6（第6题为主旨题）"; NFKC folds full-width brackets.
// Zhenhai also prints "Text 8 打听一位画家（第10题为推断题）".
// Match the whole marker, keeping its Chinese title/note out of speech.
const LISTENING_TEXT_MARKER = /^(?:Text\s*(\d{1,2})|\(\s*Text\s*(\d{1,2})\s*\))\s*(?:\((?=[^()]*\p{Script=Han})[^()]+\)\s*|(?=[^()\n]*\p{Script=Han})[\p{Script=Han}A-Za-z0-9\s()、，,]+)?[:：]?$/iu
// English samples never open a paragraph with Chinese; such a paragraph is the key's own
// commentary (【审题重点】, 主题语境：…). Chinese version labels still separate alternatives.
const WRITING_SAMPLE_COMMENTARY = /^(?:【|(?!(?:参考)?范文|考场作文)\p{Script=Han})/u
const LISTENING_PAUSE_REPEAT_SEQUENCE = /^(?:(?:\(\s*停顿\s*\d+(?:\.\d+)?\s*(?:秒|分钟|分)\s*\)|\(\s*重复\s*\)))+$/u
const SLOT_SPECS = [
  ['reading.a', 'reading', 21, 23],
  ['reading.b', 'reading', 24, 27],
  ['reading.c', 'reading', 28, 31],
  ['reading.d', 'reading', 32, 35],
]

function normalized(value) {
  return String(value || '')
    .normalize('NFKC')
    .replace(/[\u200b\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu, '')
    .replace(/\s+/gu, ' ')
    .trim()
}

export function listeningTextMarkerNumber(text) {
  const match = LISTENING_TEXT_MARKER.exec(normalized(text))
  return match ? Number(match[1] || match[2]) : null
}

function trimEdgeSpaces(value) {
  return String(value || '').replace(/^\p{Zs}+|\p{Zs}+$/gu, '')
}

// Only continuous listening speech has this page-boundary rule. DOCX paragraphs,
// headings, questions and tables keep their existing separators.
export function joinListeningTranscriptPages(items) {
  let text = ''
  let previous = null
  for (const item of items) {
    const lastLine = text.trimEnd().split('\n').at(-1) || ''
    const firstLine = item.text.trimStart().split('\n')[0] || ''
    const adjacentPages = previous?.page != null && item.page === previous.page + 1
    const sentenceEnded = /[.!?。？！:：][”’"'）)\]】}」』》〉]*$/u.test(lastLine)
    const continues = adjacentPages && lastLine && !sentenceEnded && /^[a-z]/u.test(firstLine)
    const adjacentFragments = previous?.sourceFragment && item.sourceFragment
      && previous.sourceFragment.itemId === item.sourceFragment.itemId
      && previous.sourceFragment.end === item.sourceFragment.start
    text = !text ? item.text : adjacentFragments ? `${text}${item.text}` : continues
      && !previous?.sourceFragment && !item.sourceFragment
      ? `${text.trimEnd()} ${item.text.trimStart()}` : `${text}\n${item.text}`
    previous = item
  }
  return text
}

function sourceLocator(documentId, sourceIndex) {
  if (sourceIndex && typeof sourceIndex === 'object') {
    return structuredClone(sourceIndex)
  }
  return {
    kind: 'docx_part',
    documentId,
    part: 'word/document.xml',
    selector: `(/w:document/w:body//w:p)[${sourceIndex}]`,
  }
}

function sourceRef(documentId, sourceIndex = null) {
  if (sourceIndex && typeof sourceIndex === 'object') {
    return {
      documentId,
      page: sourceIndex.page,
      region: structuredClone(sourceIndex.region),
    }
  }
  return sourceIndex === null ? { documentId } : { documentId, sourceIndex }
}

function hasSourceLocator(documentId, sourceIndex) {
  if (Number.isInteger(sourceIndex) && sourceIndex > 0) return true
  return sourceIndex?.kind === 'page_region'
    && sourceIndex.documentId === documentId
    && Number.isInteger(sourceIndex.page)
    && sourceIndex.page > 0
    && sourceIndex.region
    && ['x', 'y', 'width', 'height'].every((key) =>
      Number.isFinite(sourceIndex.region[key]))
    && sourceIndex.region.width > 0
    && sourceIndex.region.height > 0
}

export function listeningCue(text) {
  const value = normalized(text)
  if (LISTENING_PAUSE_REPEAT_SEQUENCE.test(value)
    || /^停顿\d{2}′[0-5]\d′′$/u.test(value)) {
    return { disposition: 'excluded_exam_broadcast', reason: 'standalone_pause_or_repeat_cue', kind: 'pause_repeat_cue' }
  }
  if (/^第一节到此结束[。.!！]?(?:\(\s*停顿\s*\d+(?:\.\d+)?\s*(?:秒|分钟|分)\s*\))?$/u.test(value)) {
    return { disposition: 'excluded_exam_broadcast', reason: 'anchored_section_transition', kind: 'section_transition', nextTextNumber: 6 }
  }
  if (/^听力考试正式开始[。.!！]?$/u.test(value)) {
    return { disposition: 'excluded_exam_broadcast', reason: 'anchored_formal_listening_start', kind: 'listening_opening_notice', nextTextNumber: 1 }
  }
  if (/^(?:听力部分到此结束|听力结束)[。.!！]?$/u.test(value)) {
    return { disposition: 'excluded_exam_broadcast', reason: 'anchored_listening_end_cue', kind: 'listening_end', nextTextNumber: null }
  }
  if (/^第二节到此结束(?:[。.!！,，])?现在[,，]?你有(?:\d+|两|三|四|五|十)分钟(?:的)?时间将试卷上的答案转涂到(?:客观题答题卡|答题纸|答题卡)上[。.!！]?(?:\(\s*停顿\s*\d+(?:\.\d+)?\s*(?:秒|分钟|分)\s*\))?$/u.test(value)) {
    return { disposition: 'excluded_exam_broadcast', reason: 'anchored_section_transition_and_answer_transfer', kind: 'answer_transfer', nextTextNumber: null }
  }
  const announcement = /^听下面(?:(?:的)?录音|一段(?:对话|独白|对话或独白))[,，]回答第(\d+)(?:(?:至|到|[-–—])第?(\d+)|(?:和|、)第?(\d+))?(?:[一二两三四五六七八九十\d]+个)?(?:小题|题)[。.!！]?(?:现在[,，]?你有\d+秒钟的时间阅读(?:这(?:[一二两三四五六七八九十\d]+个)?小题|第(\d+)小题(?:的有关内容)?)[。.!！]?)?$/u.exec(value)
  if (announcement) {
    const from = Number(announcement[1])
    const to = Number(announcement[2] || announcement[3] || announcement[1])
    if (from < 1 || to > 20 || to < from) return null
    if (announcement[4] && (from !== to || Number(announcement[4]) !== from)) return null
    return {
      disposition: 'excluded_exam_broadcast',
      reason: 'anchored_question_range_announcement',
      kind: 'question_range_announcement',
      questionNumbers: Array.from({ length: to - from + 1 }, (_, index) => from + index),
    }
  }
  const readingInstruction = /^现在[,，]?你有\d+秒钟的时间阅读第(\d+)小题的有关内容[。.!！](?:\(\s*停顿\s*\d+(?:\.\d+)?\s*(?:秒|分钟|分)\s*\))?$/u.exec(value)
  if (readingInstruction) {
    return { disposition: 'excluded_exam_broadcast', reason: 'anchored_question_reading_instruction',
      kind: 'question_reading_instruction', questionNumbers: [Number(readingInstruction[1])] }
  }
  if (/^(?:同学们[,，]?你们好[!！])?这是[^。.!！?？\n]{1,100}听力部分[。. ]该部分分为第一[、,]第二两节[。. ]注意[:：,，]回答听力部分时[，,]请先将答案标在试卷上[。. ]听力部分结束前[,，]你将有(?:\d+|两)分钟的时间将你的答案转涂到(?:客观题答题卡|答题纸|答题卡)上[。.!！.]?(?:\(\s*停顿\s*\d+(?:\.\d+)?\s*(?:秒|分钟|分)\s*\))?$/u.test(value)) {
    return { disposition: 'excluded_exam_broadcast', reason: 'anchored_listening_opening_notice', kind: 'listening_opening_notice', nextTextNumber: 1 }
  }
  if (/^这是[^。.!！?？\n]{1,100}听力部分[。. ]该部分分为第一[、,]第二两节[。.!！.]?$/u.test(value)) {
    return { disposition: 'excluded_exam_broadcast', reason: 'anchored_listening_opening_notice', kind: 'listening_opening_notice', nextTextNumber: 1 }
  }
  if (/^注意[:：,，]回答听力部分时[，,]请先将答案标在试卷上[。. ]听力部分结束前[,，]你将有(?:\d+|两)分钟(?:的)?时间将你的答案转涂到(?:客观题答题卡|答题纸|答题卡)上[。.!！.]?$/u.test(value)) {
    return { disposition: 'excluded_exam_broadcast', reason: 'anchored_listening_answer_instruction', kind: 'listening_answer_instruction', nextTextNumber: 1 }
  }
  if (/^请看听力部分第一节[。.!！]?$/u.test(value)) {
    return { disposition: 'excluded_exam_broadcast', reason: 'anchored_section_transition', kind: 'section_direction', nextTextNumber: 1 }
  }
  if (/^第一节[:：]?听下面5段(录音|对话)[。.]每段\1后有一个小题[,，]从题中所给的A、\s*B、\s*C三个选项中选出最佳选项(?:[,，]并标在试卷的相应位置)?[。.]听完每段\1后[,，]你都有\d+秒钟的时间来回答有关小题和阅读下一小题[。.]每段\1(?:播放|读)两遍[。.!！]?(?:\(\s*停顿\s*\d+(?:\.\d+)?\s*(?:秒|分钟|分)\s*\))?$/u.test(value)) {
    return { disposition: 'excluded_exam_broadcast', reason: 'anchored_section_direction', kind: 'section_direction', nextTextNumber: 1 }
  }
  if (/^第二节[:：]?听下面5段(录音|对话或独白)[。.]每段\1后有几个小题[,，]从题中所给的A、\s*B、\s*C三个选项中选出最佳选项(?:[,，]并标在试卷的相应位置)?[。.]听每段\1前[,，]你将有时间阅读各个小题[,，]每小题\d+秒钟[;；]听完后[,，](?:每小题都有|各小题将给出)\d+秒钟的作答时间[。.]每段\1(?:播放|读)两遍[。.!！]?(?:\(\s*停顿\s*\d+(?:\.\d+)?\s*(?:秒|分钟|分)\s*\))?$/u.test(value)) {
    return { disposition: 'excluded_exam_broadcast', reason: 'anchored_section_direction', kind: 'section_direction', nextTextNumber: 6 }
  }
  return null
}

function containsEmbeddedListeningCue(text) {
  const value = normalized(text)
  return /\(\s*(?:停顿\s*\d+(?:\.\d+)?\s*(?:秒|分钟|分)|重复)\s*\)|听下面(?:(?:的)?录音|一段(?:对话|独白|对话或独白))[,，]回答第\d+|(?:第一节|第二节)(?:到此结束|[:：].*听下面5段)|听力部分到此结束|转涂到(?:客观题答题卡|答题纸|答题卡)/u.test(value)
}

const LISTENING_SECONDS = /\b\d+(?:\.\d+)?\s*sec(?:ond)?s?\b/iu

// Only the fixed role labels of exam dialogues can be speakers here. Any word label ("Repeat:",
// "Silence:", "Tom:") may be a pause or replay instruction, so it never exempts a seconds value.
function listeningTurn(text) {
  const turn = /^\s*(M|W|A|B|Man|Woman|Boy|Girl)\s*[:：]\s*(\S.*)$/u.exec(text)
  return turn ? { label: turn[1], speech: turn[2] } : null
}

// A role label is a confirmed speaker only when it opens at least two transcript lines and at
// least one of them says no seconds.
function confirmedListeningSpeakers(texts) {
  const lines = new Map()
  for (const text of texts) {
    const turn = listeningTurn(text)
    if (!turn) continue
    const entry = lines.get(turn.label) || { count: 0, withoutSeconds: 0 }
    entry.count += 1
    if (!LISTENING_SECONDS.test(text)) entry.withoutSeconds += 1
    lines.set(turn.label, entry)
  }
  return new Set([...lines].filter(([, entry]) => entry.count >= 2 && entry.withoutSeconds >= 1).map(([label]) => label))
}

// A confirmed speaker's turn can say "14 seconds" as speech; every other seconds value
// (instructions, durations, named or metadata labels, bracketed notes) stays a review item.
function listeningTimingMetadata(text, speakers = new Set()) {
  if (/分段时长|录音时长|语速|每分钟\s*\d+\s*词|\b\d+(?:\.\d+)?\s*wpm\b/iu.test(text)) return true
  if (!LISTENING_SECONDS.test(text)) return false
  if (/[(（[【][^)）\]】]*\b\d+(?:\.\d+)?\s*sec(?:ond)?s?\b[^)）\]】]*[)）\]】]/iu.test(text)) return true
  const turn = listeningTurn(text)
  if (!turn || !speakers.has(turn.label)) return true
  // "Speaker: 2 minutes 25 seconds" with nothing else to say reads as a duration note, not speech.
  return !turn.speech.replace(/\b(?:\d+(?:\.\d+)?|about|around|approximately|and|minutes?|mins?|seconds?|secs?)\b|[^\p{L}]/giu, '')
}

function listeningItemRecord(item, index, documentId, disposition, reason, kind = null) {
  const located = hasSourceLocator(documentId, item?.sourceIndex)
  return {
    sourceOrder: index,
    itemKind: item?.kind || 'unknown',
    text: typeof item?.text === 'string' ? item.text : null,
    source: located ? sourceLocator(documentId, item.sourceIndex) : null,
    disposition,
    reason,
    ...(kind ? { kind } : {}),
    ...(item?.listeningSourceFragment ? { sourceFragment: structuredClone(item.listeningSourceFragment) } : {}),
  }
}

function addIssue(issues, code, path, message, source = null) {
  issues.push({ code, path, message, source })
}

function exactPosition(body, pattern, path, issues, documentId, range = null) {
  const matches = body.flatMap((item, index) =>
    item.kind === 'paragraph'
      && (!range || (index >= range[0] && index < range[1]))
      && pattern.test(normalized(item.text))
      ? [index]
      : [])
  if (matches.length !== 1) {
    addIssue(
      issues,
      'NCK1_DOCX_SECTION_AMBIGUOUS',
      path,
      `Expected exactly one section marker; found ${matches.length}`,
      sourceRef(documentId),
    )
    return null
  }
  return matches[0]
}

function optionalExactPosition(body, pattern, path, issues, documentId, range = null) {
  const matches = body.flatMap((item, index) =>
    item.kind === 'paragraph'
      && (!range || (index >= range[0] && index < range[1]))
      && pattern.test(normalized(item.text))
      ? [index]
      : [])
  if (matches.length <= 1) return matches[0] ?? null
  addIssue(issues, 'NCK1_DOCX_SECTION_AMBIGUOUS', path,
    `Expected zero or one optional section marker; found ${matches.length}`,
    sourceRef(documentId))
  return null
}

function questionPositions(body, number, from, to) {
  const pattern = new RegExp(`^${number}[.．、]\\s*`, 'u')
  const positions = []
  for (let index = from; index < to; index += 1) {
    if (body[index]?.kind === 'paragraph' && pattern.test(normalized(body[index].text))) {
      positions.push(index)
    }
  }
  return positions
}

function questionPosition(body, number, from, to) {
  return questionPositions(body, number, from, to)[0] ?? null
}

function optionsFromMatches(text, matches) {
  const options = matches.map((match, index) => ({
    label: match[1] || match[2],
    text: trimEdgeSpaces(text.slice(
      match.index + match[0].length,
      matches[index + 1]?.index ?? text.length,
    )),
  }))
  return options.every((option) => normalized(option.text))
    ? { leadingText: trimEdgeSpaces(text.slice(0, matches[0].index)), options }
    : null
}

// A dotted capital that touches another dotted capital ("Washington D. C.", "U. S.") reads as an
// abbreviation in the stem or an option, not as an option label.
function abbreviationLetter(text, match) {
  const before = text.slice(0, match.index + (match[0].length - match[0].trimStart().length))
  const after = text.slice(match.index + match[0].length)
  return /(?:^|[^A-Za-z])[A-Z][.．]\s*$/u.test(before) || startsAbbreviation(text, match)
}

// A label whose text opens with another dotted capital ("D. C.", "A. J. Smith") may be the start of
// an abbreviation rather than an option. Zhenhai's "C. P. E." instead contains
// the complete subject abbreviation P. E. after its genuine C label.
function startsAbbreviation(text, match) {
  const after = text.slice(match.index + match[0].length)
  return /^[A-Z][.．](?![A-Za-z])/u.test(after)
    && !/^P[.．]\s*E[.．](?![A-Za-z])/u.test(after)
}

// When the plain label scan fails, accept exactly one label sequence whose skipped candidates
// are all abbreviation letters; several readings stay ambiguous for review.
function optionsSkippingAbbreviations(text, matches, labels) {
  const readings = []
  const walk = (start, chosen) => {
    if (readings.length > 1) return
    if (chosen.length === labels.length) {
      const skipped = matches.filter((match) => !chosen.includes(match))
      if (!skipped.every((match) => abbreviationLetter(text, match))) return
      const parsed = optionsFromMatches(text, chosen)
      if (parsed) readings.push(parsed)
      return
    }
    for (let index = start; index < matches.length; index += 1) {
      const match = matches[index]
      if ((match[1] || match[2]) !== labels[chosen.length] || startsAbbreviation(text, match)) continue
      if (chosen.length === 0 && !matches.slice(0, index).every((skipped) => abbreviationLetter(text, skipped))) continue
      walk(index + 1, [...chosen, match])
    }
  }
  walk(0, [])
  return readings.length === 1 ? readings[0] : null
}

function parseOptionsWithLeadingText(items, labels) {
  const paragraphs = items.filter((item) => item.kind === 'paragraph')
  for (let end = 1; end <= paragraphs.length; end += 1) {
    const text = paragraphs.slice(0, end)
      .map((item) => item.text)
      .join('\n')
      .replace(/^\s*\d{1,3}[.．、]\s*/u, '')
    const matches = [...text.matchAll(
      /(?:^|\s)([A-G])[.．、]\s*|(?:^|[\t\n]| {2,})([A-G])\s+/gu,
    )]
    if (
      matches.length === labels.length
      && matches.every((match, index) => (match[1] || match[2]) === labels[index])
    ) {
      // A later paragraph may still hold the real label, so read on instead of accepting it here.
      if (matches.some((match) => startsAbbreviation(text, match))) continue
      const parsed = optionsFromMatches(text, matches)
      if (parsed) return parsed
      continue
    }
    if (matches.length > labels.length) {
      const parsed = optionsSkippingAbbreviations(text, matches, labels)
      if (parsed) return parsed
    }
  }
  return null
}

function parseOptions(items, labels) {
  return parseOptionsWithLeadingText(items, labels)?.options || null
}

function contentWithBlanks(text, blankBySourceNumber, issues, path, source) {
  // Trim paragraph exterior only. Text-run edges adjoining a blank are prose.
  text = trimEdgeSpaces(text)
  const matches = [...String(text).matchAll(BLANK)]
  const content = []
  let offset = 0
  for (const match of matches) {
    const sourceNumber = Number(/\d{1,3}/u.exec(match[0])?.[0])
    const blankId = blankBySourceNumber.get(sourceNumber)
    if (!blankId) {
      addIssue(issues, 'NCK1_DOCX_BLANK_AMBIGUOUS', path,
        'A blank does not carry one expected source number', source)
      continue
    }
    const before = text.slice(offset, match.index)
    if (before) content.push({ kind: 'text', text: before })
    content.push({ kind: 'blank_ref', blankId })
    offset = match.index + match[0].length
  }
  const after = text.slice(offset)
  if (after) content.push({ kind: 'text', text: after })
  return content.filter((item) => item.kind !== 'text' || normalized(item.text).length > 0)
}

function paragraphBlock({ paperId, slotId, item, index, documentId, role = 'body', blanks = new Map(), issues }) {
  return {
    kind: 'paragraph',
    blockId: `block:${paperId}:${slotId.replaceAll('.', '-')}:${index + 1}`,
    role,
    content: contentWithBlanks(
      item.text,
      blanks,
      issues,
      `groups.${slotId}.blocks[${index}]`,
      sourceRef(documentId, item.sourceIndex),
    ),
    source: sourceLocator(documentId, item.sourceIndex),
  }
}

function tableBlock({ paperId, slotId, item, index, documentId, issues }) {
  if (
    item.nestedTableCount > 0
    || item.rows.length === 0
    || item.rows.some((row) => (!item.source && row.cells.length === 0) || row.cells.some((cell) =>
      (cell.containsDrawing && !cell.materializedMedia)
      || cell.containsNestedTable
      || ![null, 'restart', 'continue'].includes(cell.verticalMerge)
      || (cell.verticalMerge !== 'continue' && normalized(cell.text).length === 0 && !cell.materializedMedia)))
  ) {
    addIssue(issues, 'NCK1_DOCX_TABLE_REVIEW_REQUIRED',
      `groups.${slotId}.blocks[${index}]`,
      'Nested, drawn, invalidly merged, or empty table cells require Agent confirmation',
      sourceRef(documentId))
  }
  let activeMerges = new Map()
  return {
    kind: 'table',
    blockId: `block:${paperId}:${slotId.replaceAll('.', '-')}:table-${item.tableIndex}`,
    columnCount: item.columnCount,
    rows: item.rows.map((row, rowIndex) => {
      let columnStart = 0
      const nextMerges = new Map()
      const cells = row.cells.flatMap((cell, cellIndex) => {
        const start = cell.columnStart ?? columnStart
        columnStart = start + cell.columnSpan
        if (cell.verticalMerge === 'continue') {
          const anchor = activeMerges.get(start)
          if (anchor && anchor.columnSpan === cell.columnSpan && !normalized(cell.text)
            && !cell.containsDrawing && !cell.containsNestedTable) {
            anchor.rowSpan++
            nextMerges.set(start, anchor)
            return []
          }
          addIssue(issues, 'NCK1_DOCX_TABLE_REVIEW_REQUIRED', `groups.${slotId}.blocks[${index}]`,
            'A vertical continuation needs an adjacent matching anchor and no independent content', sourceRef(documentId))
        }
        const value = {
          cellId: `cell:${paperId}:${slotId.replaceAll('.', '-')}:${item.tableIndex}:${rowIndex + 1}:${cellIndex + 1}`,
          columnStart: start,
          columnSpan: cell.columnSpan,
          rowSpan: cell.rowSpan ?? 1,
          role: row.header ? 'header' : 'data',
          content: cell.materializedMedia
            ? [{ kind: 'media_ref', mediaId: cell.materializedMedia.mediaId, alt: '' }]
            : normalized(cell.text)
              ? [{ kind: 'text', text: trimEdgeSpaces(cell.text) }]
              : [{ kind: 'text', text: '[Agent confirmation required]' }],
        }
        if (cell.verticalMerge === 'restart') nextMerges.set(start, value)
        return [value]
      })
      activeMerges = nextMerges
      return {
        rowId: `row:${paperId}:${slotId.replaceAll('.', '-')}:${item.tableIndex}:${rowIndex + 1}`,
        cells,
      }
    }),
    source: item.source
      ? structuredClone(item.source)
      : {
          kind: 'docx_part',
          documentId,
          part: 'word/document.xml',
          selector: item.selector,
        },
  }
}

function contentBlocks(items, context) {
  return items.flatMap((item, index) => {
    if (item.kind === 'paragraph' && item.containsDrawing) {
      if (item.materializedMedia && normalized(item.text).length === 0) {
        return [{
          kind: 'figure',
          blockId: `block:${context.paperId}:${context.slotId.replaceAll('.', '-')}:figure-${item.sourceIndex?.kind === 'page_region' ? digestJson(item.sourceIndex).slice(7, 23) : item.sourceIndex}`,
          mediaId: item.materializedMedia.mediaId,
          caption: '',
          source: sourceLocator(context.documentId, item.sourceIndex),
        }]
      }
      addIssue(context.issues, 'NCK1_DOCX_VISUAL_REVIEW_REQUIRED',
        `groups.${context.slotId}.blocks[${index}]`,
        'A source paragraph contains a drawing that requires Agent visual confirmation',
        sourceRef(context.documentId, item.sourceIndex))
    }
    if (item.kind === 'paragraph' && normalized(item.text).length === 0) return []
    return [item.kind === 'table'
      ? tableBlock({ ...context, item, index })
      : paragraphBlock({ ...context, item, index })]
  })
}

function figureOptionMarker(item) {
  if (item.kind !== 'paragraph' || item.containsDrawing) return null
  const text = normalized(item.text)
  const match = /^(?:([A-D])[.、)]|\(([A-D])\))\s*(.*)$/u.exec(text)
  if (match) return { label: match[1] || match[2], caption: match[3] }
  return /^[A-D]$/u.test(text) ? { label: text, caption: '' } : null
}

function figureQuestionBoundary(items) {
  const source = items.filter(item => item.kind !== 'paragraph' || normalized(item.text) || item.containsDrawing)
  const first = source.findIndex(item => figureOptionMarker(item))
  const tail = source.slice(first)
  const image = item => item?.kind === 'paragraph' && item.containsDrawing && !normalized(item.text)
  const plain = item => item.kind === 'paragraph' && !item.containsDrawing
  // A caption, even without a space after its label, must belong to a complete
  // ordered group backed by images. "A small animal ..." is ordinary prose.
  const alternating = tail.length === 8 && ['A', 'B', 'C', 'D'].every((label, i) =>
    figureOptionMarker(tail[i * 2])?.label === label && image(tail[i * 2 + 1]))
  const composite = tail.length === 5 && ['A', 'B', 'C', 'D'].every((label, i) =>
    figureOptionMarker(tail[i])?.label === label) && image(tail[4])
  const firstImage = source.findIndex(item => item.containsDrawing)
  const unlabelled = first === -1 && firstImage > 0
    && source.slice(0, firstImage).every(plain) && source.slice(firstImage).every(image)
  const certain = (first > 0 && source.slice(0, first).every(plain) && (alternating || composite)) || unlabelled
  // Unproven boundaries retain all text for review instead of discarding a
  // plausible stem continuation or silently admitting captions into the stem.
  const leading = certain ? source.slice(0, unlabelled ? firstImage : first) : source
  return { source, first, alternating, certain,
    stem: leading.filter(item => item.kind === 'paragraph' && normalized(item.text))
      .map(item => item.text).join('\n').replace(/^\s*\d{1,3}[.．、]\s*/u, '') }
}

function parseFigureOptions(items) {
  const { source, first, alternating, certain, stem } = figureQuestionBoundary(items)
  if (!certain || !alternating) return null
  const tail = source.slice(first)
  // Bind explicit source labels only. A composite A–D image needs a reviewed crop plan.
  const options = []
  for (const [index, label] of ['A', 'B', 'C', 'D'].entries()) {
    const marker = tail[index * 2]
    const image = tail[index * 2 + 1]
    if (figureOptionMarker(marker).caption || !image.materializedMedia?.mediaId) return null
    options.push({ label, figure: { mediaId: image.materializedMedia.mediaId } })
  }
  if (new Set(options.map(option => option.figure.mediaId)).size !== 4) return null
  return { leadingText: stem, options }
}

function parseTextOptionsAfterFigures(items, labels) {
  const lastImage = items.findLastIndex(item => item.containsDrawing)
  const leading = items.slice(0, lastImage + 1)
  if (leading.some(item => item.kind !== 'paragraph' || figureOptionMarker(item))) return null
  const tail = items.slice(lastImage + 1)
  if (tail.some(item => item.kind !== 'paragraph')) return null
  const parsed = parseOptionsWithLeadingText(tail, labels)
  // Stem illustrations may precede a complete text-only options block.
  // Never flatten interleaved image captions into text-only options.
  if (!parsed || normalized(parsed.leadingText)) return null
  return { ...parsed, leadingText: leading.filter(item => normalized(item.text))
    .map(item => item.text).join('\n').replace(/^\s*\d{1,3}[.．、]\s*/u, '') }
}

function objectiveQuestion({ paperId, canonicalNumber, family, questionItem, questionItems, blankItem = questionItem, prompt = null, documentId, issues }) {
  const sourceNumber = Number(/^(\d{1,3})[.．、]/u.exec(normalized(questionItem?.text))?.[1])
  const labels = family === 'listening' ? ['A', 'B', 'C'] : ['A', 'B', 'C', 'D']
  const figureBoundary = family === 'reading' && questionItems.some(item => item.containsDrawing)
    ? figureQuestionBoundary(questionItems) : null
  const parsedOptions = ['reading', 'cloze', 'listening'].includes(family)
    ? (figureBoundary
        ? parseFigureOptions(questionItems) || parseTextOptionsAfterFigures(questionItems, labels)
        : parseOptionsWithLeadingText(questionItems, labels))
    : { options: [] }
  const options = parsedOptions?.options || null
  if (!Number.isInteger(sourceNumber)) {
    addIssue(issues, 'NCK1_DOCX_QUESTION_NUMBER_AMBIGUOUS',
      `questions.${canonicalNumber}`, 'Question number is not closed',
      sourceRef(documentId, questionItem?.sourceIndex))
  }
  if (options === null) {
    addIssue(issues, 'NCK1_DOCX_OPTIONS_AMBIGUOUS',
      `questions.${canonicalNumber}.options`, `Expected ${labels.join('-')} in source order`,
      sourceRef(documentId, questionItem?.sourceIndex))
  }
  if (figureBoundary && !parsedOptions && !figureBoundary.certain) {
    addIssue(issues, 'NCK1_DOCX_STEM_OPTIONS_BOUNDARY_AMBIGUOUS',
      `questions.${canonicalNumber}.options`, 'Stem/option boundary needs source review; figure crops alone cannot resolve it',
      sourceRef(documentId, questionItem?.sourceIndex))
  }
  const questionId = `question:${paperId}:${canonicalNumber}`
  const blankId = ['seven-choices', 'cloze', 'grammar-fill'].includes(family)
    ? `blank:${paperId}:${canonicalNumber}`
    : null
  const stem = ['reading', 'listening'].includes(family)
    ? parsedOptions?.leadingText || figureBoundary?.stem || ''
    : ''
  return {
    questionId,
    sourceNumber: sourceNumber || canonicalNumber,
    canonicalNumber,
    stem,
    options: options || [],
    blankId,
    prompt,
    source: sourceLocator(documentId, (blankItem || questionItem).sourceIndex),
  }
}

function readMcqQuestions({ paperId, body, from, to, rangeStart, rangeEnd, family, documentId, issues }) {
  const positionsByNumber = Array.from({ length: to - from + 1 }, (_, index) =>
    questionPositions(body, from + index, rangeStart, rangeEnd))
  if (positionsByNumber.some((positions) => positions.length !== 1)) {
    addIssue(issues, 'NCK1_DOCX_QUESTION_SEQUENCE_INCOMPLETE',
      `questions.${from}-${to}`, `Expected Questions ${from}-${to} exactly once each`,
      sourceRef(documentId))
    return []
  }
  const positions = positionsByNumber.map(([position]) => position)
  return positions.map((position, index) => objectiveQuestion({
    paperId,
    canonicalNumber: from + index,
    family,
    questionItem: body[position],
    questionItems: body.slice(position, positions[index + 1] ?? rangeEnd),
    documentId,
    issues,
  }))
}

function readingGroups({ paperId, body, firstStart, secondStart, documentId, issues, specs = SLOT_SPECS, flexible = false }) {
  const letters = specs.map((_, index) => String.fromCharCode(65 + index)).map((letter) => exactPosition(
    body,
    new RegExp(`^${letter}$`, 'u'),
    `sections.reading.${letter.toLowerCase()}`,
    issues,
    documentId,
    [firstStart + 1, secondStart],
  ))
  let nextNumber = specs[0][2]
  return specs.map(([slotId, family, fixedFrom, fixedTo], slotIndex) => {
    const start = letters[slotIndex]
    const end = letters[slotIndex + 1] ?? secondStart
    if (start === null || end === null) return emptyGroup(paperId, slotId, family)
    const numbers = flexible ? body.slice(start + 1, end).flatMap(item => {
      const match = item.kind === 'paragraph' && /^(\d{1,3})[.．、]/u.exec(normalized(item.text))
      return match ? [Number(match[1])] : []
    }) : []
    const from = flexible ? nextNumber : fixedFrom
    const to = flexible ? from + numbers.length - 1 : fixedTo
    nextNumber = to + 1
    if (flexible && (![3, 4].includes(numbers.length)
      || numbers.some((number, index) => number !== from + index)
      || slotIndex === specs.length - 1 && to !== specs.at(-1)[3])) {
      addIssue(issues, 'NCK1_DOCX_QUESTION_SEQUENCE_INCOMPLETE', slotId,
        'Zhejiang reading A/B/C must continuously cover ten source Questions with 3 or 4 per passage',
        sourceRef(documentId))
      return emptyGroup(paperId, slotId, family)
    }
    const questions = readMcqQuestions({
      paperId, body, from, to, rangeStart: start + 1, rangeEnd: end,
      family, documentId, issues,
    })
    const firstQuestion = questionPosition(body, from, start + 1, end) ?? end
    const blocks = contentBlocks(body.slice(start + 1, firstQuestion), {
      paperId, slotId, documentId, issues,
      role: 'body', blanks: new Map(),
    })
    // A–D identify passage slots, not titles. Source review assigns any
    // actual title/subtitle; paragraph position alone is not evidence.
    return group(paperId, slotId, family, blocks, questions)
  })
}

function emptyGroup(paperId, slotId, family) {
  return group(paperId, slotId, family, [], [])
}

function group(paperId, slotId, family, blocks, questions, optionBank = [], writingTask = null) {
  return {
    slotId,
    groupId: `group:${paperId}:${slotId.replaceAll('.', '-')}`,
    family,
    blocks,
    questions,
    optionBank,
    writingTask,
  }
}

function blankMatches(items) {
  return items.flatMap((item, itemIndex) => item.kind === 'paragraph'
    ? [...item.text.matchAll(BLANK)].map((match) => ({
        item,
        itemIndex,
        token: match[0],
        sourceNumber: Number(/\d{1,3}/u.exec(match[0])?.[0]),
        after: item.text.slice(match.index + match[0].length),
      }))
    : [])
}

function blankGroup({ paperId, slotId, family, items, from, to, documentId, issues, optionBank = [] }) {
  items = items.map((item) => ({ ...item, text: item.textWithNumberedBlanks ?? item.text }))
  const matches = blankMatches(items)
  if (
    matches.length !== to - from + 1
    || matches.some((match, index) => match.sourceNumber !== from + index)
  ) {
    addIssue(issues, 'NCK1_DOCX_BLANK_SEQUENCE_INCOMPLETE',
      `groups.${slotId}`, `Expected source blanks ${from}-${to} exactly once in order`,
      sourceRef(documentId))
  }
  const blankBySourceNumber = new Map(matches.map((match, index) => [
    match.sourceNumber,
    `blank:${paperId}:${from + index}`,
  ]))
  const questions = matches.slice(0, to - from + 1).map((match, index) => {
    const canonicalNumber = from + index
    const prompt = family === 'grammar-fill'
      ? /^\s*[（(]([^()（）]+)[）)]/u.exec(match.after)?.[1]?.trim() || null
      : null
    return objectiveQuestion({
      paperId,
      canonicalNumber,
      family,
      questionItem: { ...match.item, text: `${match.sourceNumber}.` },
      questionItems: [],
      blankItem: match.item,
      prompt,
      documentId,
      issues,
    })
  })
  const blocks = contentBlocks(items, {
    paperId, slotId, documentId, issues, role: 'body', blanks: blankBySourceNumber,
  })
  return group(paperId, slotId, family, blocks, questions, optionBank)
}

function sevenChoices({ paperId, body, start, end, documentId, issues, from = 36, to = 40 }) {
  const meaningful = body.slice(start + 1, end).filter((item) =>
    item.kind !== 'paragraph' || normalized(item.text))
  let bankStart = -1
  for (let index = 0; index < meaningful.length; index += 1) {
    if (parseOptions([meaningful[index]], ['A'])
      && 'BCDEFG'.split('').every((label, offset) =>
        parseOptions([meaningful[index + offset + 1]], [label]))) {
      bankStart = index
      break
    }
  }
  if (bankStart < 0) {
    addIssue(issues, 'NCK1_DOCX_OPTION_BANK_AMBIGUOUS', 'groups.seven-choices.optionBank',
      'Expected one ordered A-G option bank', sourceRef(documentId))
    return emptyGroup(paperId, 'seven-choices', 'seven-choices')
  }
  const bank = meaningful.slice(bankStart, bankStart + 7)
    .map((item, index) => parseOptions([item], [String.fromCharCode(65 + index)])?.[0])
    .filter(Boolean)
  const bodyItems = meaningful.slice(1, bankStart)
  return blankGroup({
    paperId, slotId: 'seven-choices', family: 'seven-choices',
    items: bodyItems, from, to, documentId, issues, optionBank: bank,
  })
}

function clozeGroup({ paperId, body, start, end, documentId, issues, from = 41, to = 55 }) {
  const q41 = questionPosition(body, from, start + 1, end)
  if (q41 === null) {
    addIssue(issues, 'NCK1_DOCX_QUESTION_SEQUENCE_INCOMPLETE', 'groups.cloze',
      `Expected Cloze Questions ${from}-${to}`, sourceRef(documentId))
    return emptyGroup(paperId, 'cloze', 'cloze')
  }
  const passageItems = body.slice(start + 2, q41)
    .map((item) => ({ ...item, text: item.textWithNumberedBlanks ?? item.text }))
  const matches = blankMatches(passageItems)
  const questions = readMcqQuestions({
    paperId, body, from, to, rangeStart: q41, rangeEnd: end,
    family: 'cloze', documentId, issues,
  })
  if (matches.length !== to - from + 1 || matches.some((match, index) => match.sourceNumber !== from + index)) {
    addIssue(issues, 'NCK1_DOCX_BLANK_SEQUENCE_INCOMPLETE', 'groups.cloze.blocks',
      `Expected source blanks ${from}-${to} exactly once in order`, sourceRef(documentId))
  }
  const blanks = new Map(matches.map((match, index) => [
    match.sourceNumber, `blank:${paperId}:${from + index}`,
  ]))
  for (const [index, question] of questions.entries()) {
    if (matches[index]) {
      question.blankId = `blank:${paperId}:${from + index}`
    }
  }
  const blocks = contentBlocks(passageItems, {
    paperId, slotId: 'cloze', documentId, issues, role: 'body', blanks,
  })
  return group(paperId, 'cloze', 'cloze', blocks, questions)
}

function isAnswerExplanationHeading(item) {
  return item.kind === 'paragraph'
    && /^(?:【)?(?:答案(?:及|与)?)?(?:详细解析|解析|详解)(?:】)?/u.test(normalized(item.text))
}

function slicedStructure(structure, start, end = structure.body.length) {
  const body = structure.body.slice(start, end)
  return {
    ...structure,
    body,
    paragraphs: body.filter((item) => item.kind === 'paragraph'),
    tables: body.filter((item) => item.kind === 'table'),
  }
}

export function splitNck1CombinedSourceStructure(structure, documentId, issues) {
  const body = structure?.body || []
  const boundaries = body.flatMap((item, index) =>
    item.kind === 'paragraph' && COMBINED_ANSWER_BOUNDARY.test(normalized(item.text))
      ? [index]
      : [])
  const writing = body.findIndex((item) =>
    item.kind === 'paragraph' && /^第四部分\s*写作/u.test(normalized(item.text)))
  if (
    boundaries.length !== 1
    || writing < 0
    || boundaries[0] <= writing
    || boundaries[0] >= body.length - 1
  ) {
    addIssue(
      issues,
      'NCK1_COMBINED_SOURCE_BOUNDARY_AMBIGUOUS',
      'documents.question_and_answers',
      `Combined source requires one explicit answer boundary after the complete question paper; found ${boundaries.length}`,
      sourceRef(documentId),
    )
    return {
      questionStructure: slicedStructure(structure, 0, 0),
      answerStructure: slicedStructure(structure, 0, 0),
    }
  }
  return {
    questionStructure: slicedStructure(structure, 0, boundaries[0]),
    answerStructure: slicedStructure(structure, boundaries[0] + 1),
  }
}

function writingGroup({ paperId, slotId, family, items, documentId, officialModelAnswer, issues }) {
  let meaningful = items.filter((item) => item.kind !== 'paragraph' || normalized(item.text) || item.containsDrawing)
  const promptItem = meaningful[0]
  const notice = writingNoticeGroup(meaningful.map(item => item.kind === 'paragraph' ? normalized(item.text) : ''))
  const noticeIndex = notice?.startIndex ?? -1
  if (!promptItem || noticeIndex < 1) {
    addIssue(issues, 'NCK1_DOCX_WRITING_BOUNDARY_AMBIGUOUS', `groups.${slotId}`,
      'Writing prompt and 注意 boundary are not closed', sourceRef(documentId))
    return emptyGroup(paperId, slotId, family)
  }
  const noticeEnd = noticeIndex + notice.blockCount - 1
  const tail = meaningful.slice(noticeEnd + 1)
  const box = tail.length === 1 && tail[0].kind === 'table' ? tail[0] : null
  const cell = box?.rows.length === 1 && box.rows[0].cells.length === 1 ? box.rows[0].cells[0] : null
  if (box?.columnCount === 1 && box.nestedTableCount === 0
    && cell?.columnSpan === 1 && cell.verticalMerge === null
    && !cell.containsDrawing && !cell.containsNestedTable && cell.sourceParagraphs) {
    // A one-cell response box after 注意 is not a semantic data table. Retain
    // each original w:p and its locator, including the two separate starters.
    meaningful = meaningful.slice(0, noticeEnd + 1)
      .concat(cell.sourceParagraphs.filter((item) => normalized(item.text)))
  }
  const givens = meaningful.slice(noticeEnd + 1)
    .filter((item) => item.kind === 'paragraph' && normalized(item.text))
  const skeleton = family === 'application-writing'
    ? classifyWritingGivens(givens.map(item => ({ text: normalized(item.text), source: sourceLocator(documentId, item.sourceIndex) })))
      .map((given, index) => ({ ...given, text: trimEdgeSpaces(givens[index].text) }))
    : []
  if (skeleton.some((item) => item.role === null)) {
    addIssue(issues, 'NCK1_DOCX_WRITING_SKELETON_AMBIGUOUS',
      `groups.${slotId}.writingTask.givenSkeleton`,
      'A response-box given cannot be classified without Agent confirmation',
      sourceRef(documentId))
  }
  if (family === 'continuation-writing' && givens.length !== 2) {
    addIssue(issues, 'NCK1_DOCX_CONTINUATION_STARTERS_AMBIGUOUS',
      `groups.${slotId}.writingTask.starters`,
      `Expected exactly two continuation starters; found ${givens.length}`,
      sourceRef(documentId))
  }
  const blocks = contentBlocks(meaningful, {
    paperId, slotId, documentId, issues, role: 'body', blanks: new Map(),
  })
  if (family === 'application-writing') {
    // Givens omit empty drawing carriers; match the original locators instead
    // of shifting skeleton indices onto neighboring figures or paragraphs.
    const titleSources = new Set(givens.flatMap((item, index) => skeleton[index]?.role === 'title'
      ? [digestJson(sourceLocator(documentId, item.sourceIndex))] : []))
    for (const block of blocks) {
      if (block.kind === 'paragraph' && titleSources.has(digestJson(block.source))) block.role = 'title'
    }
  }
  const task = {
    taskType: family === 'application-writing' ? 'application' : 'continuation',
    prompt: trimEdgeSpaces(promptItem.text),
    material: family === 'continuation-writing'
      ? meaningful.slice(1, noticeIndex).map((item) => trimEdgeSpaces(item.text))
      : [],
    starters: family === 'continuation-writing'
      ? givens.map((item) => trimEdgeSpaces(item.text))
      : [],
    givenSkeleton: skeleton.map((item) => ({ text: item.text, role: item.assumed })),
    wordCountTarget: writingWordCount(meaningful.slice(noticeIndex, noticeEnd + 1).map(item => item.text).join(' ')),
    officialModelAnswer,
    source: sourceLocator(documentId, promptItem.sourceIndex),
  }
  if (!task.wordCountTarget) {
    addIssue(issues, 'NCK1_DOCX_WRITING_WORD_COUNT_AMBIGUOUS',
      `groups.${slotId}.writingTask.wordCountTarget`,
      'Writing word count is not stated in the source notice',
      sourceRef(documentId, promptItem.sourceIndex))
  }
  return group(paperId, slotId, family, blocks, [], [], task)
}

// A text answer is a short source spelling. One trailing list separator
// ("56.in;") and an optional letter inside a word ("fuel(l)ed", printed
// "fuel(l) ed") are answer-key formats; other punctuation, Chinese text, or a
// long run means explanation prose may be attached, so the value is withheld.
// Two answer values match when they list the same complete alternatives in
// any order; case, runs of spaces and spacing around "/" do not matter, but
// word boundaries inside an alternative do ("some time" is not "sometime").
function alternativeSet(value) {
  return value.toLowerCase().split('/').map((part) => part.trim().replace(/\s+/gu, ' ')).sort().join('/')
}

// The key's words opening a longer restatement ("arrived Biel arrive…") give
// no reliable answer/explanation boundary.
function extendsAnswer(restated, keyedValue) {
  const words = (text) => text.toLowerCase().trim().split(/\s+/u)
  const key = words(keyedValue)
  const longer = words(restated)
  return longer.length > key.length && key.every((word, index) => longer[index] === word)
}

function textAnswerValue(rawValue) {
  const value = String(rawValue).trim().replace(/\s*[.。;；,，]$/u, '')
  const shape = normalized(value).replace(/(?<=\p{L})\(\p{L}{1,3}\)(?: (?=\p{L}))?/gu, '')
  if (
    !shape
    || value.length > 80
    // Separators are not words; spacing around "/" must not change admission.
    || shape.replace(/\s*\/\s*/gu, '/').split(' ').length > 4
    || /[.!?。！？,，;；:：（）()“”"\p{Script=Han}\d]/u.test(shape)
  ) return null
  return value
}

function choiceAnswerValue(rawValue) {
  return /^[A-G]$/u.test(normalized(rawValue)) ? normalized(rawValue) : null
}

const answerGridPairs = (numbers, values) => parseAnswerGridPairs(numbers, values, answerValueFor)

function answerValueFor(number, rawValue) {
  return number <= 55 ? choiceAnswerValue(rawValue) : textAnswerValue(rawValue)
}

function consecutive(numbers) {
  return numbers.every((number, index) => index === 0 || number === numbers[index - 1] + 1)
}

// "21A 22B 23D" or "56 creator 57 hidden": a key printed without periods. Only
// a whole line of two or more consecutive pairs counts, so numbers inside
// prose, scores, or transcripts never become answers.
function unpunctuatedAnswerPairs(text) {
  const line = normalized(text)
  if (/\d\s*[.．、]/u.test(line)) return null
  const pairs = []
  const pattern = /(\d{1,2}) ?([A-Za-z][^\d]*?) ?(?=\d|$)/yu
  let end = 0
  for (let match = pattern.exec(line); match; match = pattern.exec(line)) {
    pairs.push([Number(match[1]), match[2]])
    end = pattern.lastIndex
  }
  if (end !== line.length || pairs.length < 2 || !consecutive(pairs.map(([number]) => number))) return null
  const values = pairs.map(([number, value]) => answerValueFor(number, value))
  return values.every(Boolean) ? pairs.map(([number], index) => [number, values[index]]) : null
}


const NUMBERED_WRITING_ANSWER_SECTION = /^(?:第四部分|四[、.．])\s*[:：]?\s*(?:写作|书面表达)/u
// Some answer books print only "写作" above the samples; it counts only when no
// numbered writing part exists, so a later "写作" explanation title is inert.
const BARE_WRITING_ANSWER_SECTION = /^写作\s*(?:\([^)]*\))?\s*[:：]?$/u

function writingAnswerSectionHeading(text) {
  return NUMBERED_WRITING_ANSWER_SECTION.test(text) || BARE_WRITING_ANSWER_SECTION.test(text)
}

const EXPLICIT_ANSWER_LABEL = /^(?:【答案】|\[答案\]|答案[:：])\s*/u

function officialKeyItems(body, listening = false) {
  const keys = []
  let collecting = false
  let questionNumber = null
  for (const item of body) {
    if (item.kind === 'table' && collecting) keys.push(item)
    if (item.kind !== 'paragraph') continue
    for (const raw of item.text.split('\n')) {
      let text = normalized(raw)
      const question = /^(\d{1,2})[.．、]\s*[A-Za-z].*[?？]$/u.exec(text)
      if (question) { questionNumber = Number(question[1]); collecting = false }
      const label = EXPLICIT_ANSWER_LABEL.exec(text)
      if (label) {
        collecting = true
        text = text.slice(label[0].length)
        if (listening && /^[A-G]$/u.test(text)) {
          if (questionNumber !== null) keys.push({ ...item, text: `${questionNumber}. ${text}` })
          collecting = false
          continue
        }
      } else if (/[\p{Script=Han}【\[]/u.test(text)) collecting = false
      if (!collecting || !text) continue
      // A physical OCR line can break between a number and its answer.
      const previous = keys.at(-1)
      if (!label && previous && /\d+[.．、]\s*$/u.test(previous.text) && /^[A-G](?=\s|$)/u.test(text)) {
        previous.text += ` ${text}`
        const a = previous.sourceIndex
        const b = item.sourceIndex
        if (a?.kind === 'page_region' && b?.kind === 'page_region' && a.page === b.page) {
          const x = Math.min(a.region.x, b.region.x), y = Math.min(a.region.y, b.region.y)
          a.region = { x, y, width: Math.max(a.region.x + a.region.width, b.region.x + b.region.width) - x,
            height: Math.max(a.region.y + a.region.height, b.region.y + b.region.height) - y }
        }
      } else keys.push({ ...item, sourceIndex: structuredClone(item.sourceIndex), text })
    }
  }
  return keys
}

function sectionedOfficialAnswers(body, documentId, issues, markers, specs) {
  if (!body.some(item => EXPLICIT_ANSWER_LABEL.test(normalized(item.text)))) return null
  const positions = pattern => body.flatMap((item, i) =>
    item.kind === 'paragraph' && pattern.test(normalized(item.text)) ? [i] : [])
  const [listening, reading, language, writing] = ['listening', 'reading', 'language', 'writing']
    .map(key => positions(markers[key]))
  if ([listening, reading, language, writing].some(found => found.length !== 1)) return null
  const [l, r, g, w] = [listening[0], reading[0], language[0], writing[0]]
  const grammar = positions(/^第二节/u).filter(i => i > g && i < w)
  if (!(l < r && r < g && g < w) || grammar.length !== 1) return null
  const answers = new Map()
  let writtenOffset = 0
  const sections = [
    [r + 1, g, specs.filter(slot => ['reading', 'seven-choices'].includes(slot[1])), true],
    [g + 1, grammar[0], specs.filter(slot => slot[1] === 'cloze'), true],
    [grammar[0] + 1, w, specs.filter(slot => slot[1] === 'grammar-fill'), false],
  ]
  if (sections.some(([from, to]) => !body.slice(from, to)
    .some(item => EXPLICIT_ANSWER_LABEL.test(normalized(item.text))))) return null
  for (const [from, to, slots, choice] of sections) {
    const numbers = slots.flatMap(slot => Array.from({ length: slot[3] - slot[2] + 1 }, (_, i) => slot[2] + i))
    const parsed = [...parseOfficialAnswers(officialKeyItems(body.slice(from, to)), documentId, issues,
      { first: 1, last: 99, lastChoice: choice ? 99 : 0 })].sort(([a], [b]) => a - b)
    // Accept canonical labels, the complete written-paper offset established
    // by reading, or numbering restarted at 1 inside this titled section.
    if (parsed.length !== numbers.length || ![1, numbers[0], numbers[0] - writtenOffset].includes(parsed[0]?.[0])
      || parsed.some(([n], i) => n !== parsed[0][0] + i)) {
      addIssue(issues, 'NCK1_DOCX_ANSWER_RANGE_AMBIGUOUS', `answers.${numbers[0]}-${numbers.at(-1)}`,
        'A titled answer section must contain exactly one complete consecutive answer sequence', sourceRef(documentId))
      continue
    }
    if (from === r + 1) writtenOffset = numbers[0] - parsed[0][0]
    parsed.forEach(([, value], i) => answers.set(numbers[i], value))
  }
  const listeningBody = body.slice(l + 1, r)
  return { answers, listening: parseOfficialAnswers(listeningBody.some(item => EXPLICIT_ANSWER_LABEL.test(normalized(item.text)))
    ? officialKeyItems(listeningBody, true) : listeningBody,
    documentId, issues, { first: 1, last: 20, lastChoice: 20 }) }
}

export function parseOfficialAnswers(answerBody, answerDocumentId, issues, { first = 21, last = 65, lastChoice = 55 } = {}) {
  const answers = new Map()
  const locate = (item) => sourceLocator(answerDocumentId, item.kind === 'table'
    ? item.source || { kind: 'docx_part', documentId: answerDocumentId, part: 'word/document.xml', selector: item.selector }
    : item.sourceIndex)
  const at = (item) => sourceRef(answerDocumentId, item.kind === 'table' ? item.source || null : item.sourceIndex)
  const add = (number, value, item) => {
    if (number < 1 || number > last) return
    const previous = answers.get(number)
    const cleaned = String(value).trim()
    if (!cleaned || INLINE_ANSWER_DETAIL.test(cleaned)) {
      addIssue(issues, 'NCK1_ANSWER_DETAIL_LEAK_DETECTED', `answers.${number}`,
        'An answer value contains source explanation text', at(item))
      return
    }
    if (previous && previous.value !== cleaned) {
      addIssue(issues, 'NCK1_DOCX_ANSWER_CONFLICT', `answers.${number}`,
        'Official answer source contains conflicting values', at(item))
      return
    }
    answers.set(number, { value: cleaned, authority: locate(item) })
  }
  const ambiguousGrid = (numbers, item) => addIssue(issues, 'NCK1_ANSWER_VALUE_BOUNDARY_AMBIGUOUS',
    numbers?.length ? `answers.${numbers[0]}-${numbers.at(-1)}` : 'answers.grid',
    'An answer grid does not pair each question number with one clear answer', at(item))
  const lines = []
  for (const item of answerBody) {
    if (item.kind === 'table') {
      lines.push({ item, table: true })
      continue
    }
    if (item.kind !== 'paragraph') continue
    if (writingAnswerSectionHeading(normalized(item.text))) break
    if (isAnswerExplanationHeading(item)) {
      lines.push({ item, explanationHeading: true })
      continue
    }
    for (const text of item.text.split('\n')) lines.push({ item, text })
  }
  for (const [index, line] of lines.entries()) {
    const { item } = line
    if (line.table) {
      for (const [rowIndex, row] of item.rows.entries()) {
        const next = item.rows[rowIndex + 1]
        if (!next) continue
        const grid = answerGridPairs(row.cells.map((cell) => cell.text), next.cells.map((cell) => cell.text))
        if (grid?.pairs) grid.pairs.forEach(([number, value]) => add(number, value, item))
        else if (grid?.ambiguous) ambiguousGrid(grid.numbers, item)
      }
      continue
    }
    if (line.explanationHeading) {
      const activeAnswersComplete = Array.from(
        { length: last - first + 1 },
        (_, offset) => answers.has(offset + first),
      ).every(Boolean)
      if (activeAnswersComplete) break
      continue
    }
    const { text } = line
    const previous = lines[index - 1]
    if (previous?.text !== undefined
      && answerGridPairs(answerLineCells(previous.text), answerLineCells(text))) continue
    const next = lines[index + 1]
    const grid = next?.text !== undefined
      ? answerGridPairs(answerLineCells(text), answerLineCells(next.text))
      : null
    if (grid) {
      if (grid.pairs) grid.pairs.forEach(([number, value]) => add(number, value, next.item))
      else ambiguousGrid(grid.numbers, item)
      continue
    }
    for (const match of text.matchAll(/(\d{1,2})\s*[-–—~～－至]\s*(\d{1,2})\s*([A-G]+)((?:[ \t\u3000]+[A-G]+)*)/gu)) {
      const from = Number(match[1])
      const to = Number(match[2])
      // Some keys space one long range into groups of five ("1-20 CBAAB CBBCC …").
      // The groups count only when they complete the range exactly.
      const grouped = match[3] + match[4].replace(/[ \t\u3000]+/gu, '')
      const letters = match[3].length !== to - from + 1 && grouped.length === to - from + 1 ? grouped : match[3]
      if (letters.length !== to - from + 1) {
        addIssue(issues, 'NCK1_DOCX_ANSWER_RANGE_AMBIGUOUS', `answers.${from}-${to}`,
          'Official answer range length does not match its labels', at(item))
        continue
      }
      ;[...letters].forEach((value, offset) => add(from + offset, value, item))
    }
    const pairs = unpunctuatedAnswerPairs(text)
    if (pairs) {
      pairs.forEach(([number, value]) => add(number, value, item))
      continue
    }
    for (const match of text.matchAll(
      /(\d{1,2})\s*[.．、]\s*(.*?)(?=(?:\d{1,2})\s*[.．、]|$)/gu,
    )) {
      const number = Number(match[1])
      const rawValue = trimEdgeSpaces(match[2])
      // Numbers past 65 are writing parts or explanation items, never answers.
      if (!normalized(rawValue) || number < 1 || number > last) continue
      if (number <= lastChoice) {
        const label = /^([A-G])(?=$|[\s.．、,，;；。:：)）【])/u.exec(normalized(rawValue))?.[1]
        if (label) add(number, label, item)
        continue
      }
      const detail = INLINE_ANSWER_DETAIL.exec(rawValue)
      const value = textAnswerValue(detail ? rawValue.slice(0, detail.index) : rawValue)
      if (!value) {
        // An explanation for an already keyed number is not a second
        // authority when it opens with Chinese prose or repeats the complete
        // key; a different English value is a real conflict. An explicit
        // "【答案】"/"答案：" claim always needs a separable value.
        const keyed = answers.get(number)
        if (keyed) {
          const label = /^\s*(?:【\s*答案\s*】|答案\s*[:：])\s*/u.exec(rawValue)
          const lead = rawValue.slice(label ? label[0].length : 0).split(/[\p{Script=Han}。，；：【]/u)[0]
          const restated = textAnswerValue(lead)
          if (restated && alternativeSet(restated) === alternativeSet(keyed.value)) continue
          if (restated && (label || !extendsAnswer(restated, keyed.value))) {
            addIssue(issues, 'NCK1_DOCX_ANSWER_CONFLICT', `answers.${number}`,
              'An explanation restates a different value than the official answer key', at(item))
            continue
          }
          if (!restated && !label && !/[A-Za-z]/u.test(lead)) continue
        }
        addIssue(issues, 'NCK1_ANSWER_VALUE_BOUNDARY_AMBIGUOUS', `answers.${number}`,
          'A text answer cannot be separated safely from adjacent explanation text', at(item))
        continue
      }
      add(number, value, item)
    }
  }
  return answers
}

// Bare part headings carry no sample label of their own: "第一节（满分15分）".
const BARE_APPLICATION_HEADING = /^第一节\s*(?:\([^)]*\))?\s*[:：]?$/u
const BARE_CONTINUATION_HEADING = /^第二节\s*(?:\([^)]*\))?\s*[:：]?$/u
const APPLICATION_HEADINGS = [
  /^第一节(?:\s*[:：])?.*(?:应用文(?:写作)?|参考范文|One possible version)/iu,
  /^第一节\s*[:：]?\s*作答示例\s*[:：]?$/u,
  /^(?:[一1][、.．]\s*|\(\s*[一1]\s*\)\s*)?(?:应用文(?:写作)?|书面表达)\s*(?:\([^)]*\))?\s*[:：]?$/u,
  BARE_APPLICATION_HEADING,
]
const CONTINUATION_HEADINGS = [
  /^第二节(?:\s*[:：])?.*(?:读后续写|参考范文|One possible version)/iu,
  /^第二节\s*[:：]?\s*作答示例\s*[:：]?$/u,
  /^(?:[二2][、.．]\s*|\(\s*[二2]\s*\)\s*)?读后续写\s*(?:\([^)]*\))?\s*[:：]?$/u,
  BARE_CONTINUATION_HEADING,
]

function writingSamplePosition(answerBody, patterns, from) {
  return answerBody.flatMap((item, index) => {
    if (index < from || item.kind !== 'paragraph') return []
    const text = normalized(item.text)
    return patterns.some((pattern) => pattern.test(text)) ? [index] : []
  })
}

const WRITING_SAMPLE_OMISSION = /^(?:略|\(略\))[。.]?$/u

function writingSampleOmission(answerBody, from, to) {
  // An omission must be the whole source section, never a substring or an
  // excuse to discard competing prose. Listening/scoring remains outside it.
  const boundary = answerBody.findIndex((item, index) => index >= from && index < to
    && item.kind === 'paragraph' && (WRITING_SAMPLE_BOUNDARY.test(normalized(item.text))
      || LISTENING_TRANSCRIPT_HEADING.test(normalized(item.text))
      || LISTENING_TEXT_MARKER.test(normalized(item.text)) || listeningCue(item.text)))
  const items = answerBody.slice(from, boundary < 0 ? to : boundary)
    .filter(item => item.kind !== 'paragraph' || normalized(item.text))
  if (items[0]?.kind === 'paragraph' && WRITING_SAMPLE_LABEL.test(normalized(items[0].text))) items.shift()
  if (items[0]?.kind !== 'paragraph' || !WRITING_SAMPLE_OMISSION.test(normalized(items[0].text))) return undefined
  return items.length === 1
}

function writingScoringLine(text) {
  const line = normalized(text)
  // (a) A closed-list dimension immediately followed by a Chinese annotation,
  // colon or score; ordinary English continuations do not satisfy this rule.
  const dimension = WRITING_SCORING_DIMENSION.exec(line)
  if (dimension) {
    const suffix = dimension[1].trimStart()
    if (/^\((?=[^()]*\p{Script=Han})[^()]*\)|^[:：]/u.test(suffix)
      || WRITING_SCORE_START.test(suffix)) return true
  }
  // (b) A leading English phrase whose parenthetical annotation has a score.
  const phrase = /^[A-Za-z]+(?:[ \t'-]+[A-Za-z]+)*[ \t]*\(([^()]*)\)/u.exec(line)
  if (phrase && WRITING_SCORE.test(phrase[1])) return true
  // (c) A Chinese annotation followed by a score through the allowed separators.
  return WRITING_SCORE_AFTER_GLOSS.test(line)
}

// Mask closed Chinese word glosses after an English word, allowing the specified
// synonym separators and spaces. Digits and complete scores are not glosses;
// the character 分 alone (e.g. 分心) is not a score.
// A wrapped gloss must be two adjacent, nonempty Han-only word fragments.
// Never span an independent commentary line, punctuation or a third line.
// Keep newlines aligned; returned sample text is never changed by this mask.
function maskWritingGlosses(text) {
  return text.replace(/\((?:[\p{Script=Han}，、；\/,; ]+|\p{Script=Han}+\n\p{Script=Han}+)\)|（(?:[\p{Script=Han}，、；\/,; ]+|\p{Script=Han}+\n\p{Script=Han}+)）/gu, (gloss, offset) => {
    const prefix = text.slice(text.lastIndexOf('\n', offset) + 1, offset)
    return /\p{Script=Han}/u.test(gloss) && !WRITING_SCORE.test(gloss) && /[A-Za-z][ \t]*$/u.test(prefix)
      ? gloss.replace(/[^\n]/gu, ' ') : gloss
  })
}

function writingSampleText(answerBody, from, to, sampleRanges) {
  const omitted = writingSampleOmission(answerBody, from, to)
  // null is the existing missing officialModelAnswer representation; an
  // empty string still signals ambiguous boundaries to the caller.
  if (omitted !== undefined) return omitted ? null : ''
  // A source can put scoring prose/tables before the explicit sample label.
  // Only that exact label establishes the sample start; do not infer it from
  // English-looking text or discard scoring from the captured source stream.
  const labels = answerBody.flatMap((item, index) => index >= from && index < to
    && item.kind === 'paragraph'
    && WRITING_SAMPLE_LABEL.test(normalized(item.text)) ? [index] : [])
  // A single label is not essay prose. Multiple labelled alternatives retain
  // their labels and order rather than silently selecting one sample.
  // A section label directly followed by another label ("参考范文" then
  // "Possible Version 1") is a heading for that label, not an alternative.
  if (labels.length >= 2 && labels[1] === labels[0] + 1) labels.shift()
  // A later explicitly numbered alternative cannot erase an unlabelled first
  // sample. It remains part of the captured sample stream.
  const startsWithLaterAlternative = labels.length && labels[0] > from
    && /(?:范文|作文|样例|示例|Version)\s*(?:[二三2-3]|two|three)(?:】)?\s*[:：]?$/iu
      .test(normalized(answerBody[labels[0]].text))
  // Read the version from the same label parser that accepted its optional
  // ordinal prefix, so every accepted first-version spelling gets this guard.
  const version = labels.length
    ? WRITING_SAMPLE_LABEL.exec(normalized(answerBody[labels[0]].text))?.groups?.version?.toLowerCase()
    : undefined
  if (version === 'one' || version === '1') {
    // A newly recognized first-version label may follow a rubric, but never
    // erase an English title, salutation or prose already started in this part.
    let scoringStarted = false
    for (const item of answerBody.slice(from, labels[0])) {
      if (item.kind !== 'paragraph') return ''
      const text = normalized(item.text)
      if (!text || WRITING_SAMPLE_LABEL.test(text)) continue
      if (WRITING_SAMPLE_BOUNDARY.test(text) || writingScoringLine(text)
        || WRITING_SAMPLE_COMMENTARY.test(text)) {
        scoringStarted = true
      } else if (!scoringStarted || /[A-Za-z]/u.test(text)) return ''
    }
  }
  const start = labels.length && !startsWithLaterAlternative
    ? labels[0] + (labels.length === 1 ? 1 : 0) : from
  const glossMaskedLines = maskWritingGlosses(answerBody.slice(start, to)
    .map(item => item.kind === 'paragraph' ? item.text : '').join('\n')).split('\n')
  const boundary = answerBody.findIndex((item, index) =>
    index >= start
      && index < to
      && item.kind === 'paragraph'
      && (WRITING_SAMPLE_BOUNDARY.test(normalized(item.text))
        || writingScoringLine(item.text)
        || (!WRITING_SAMPLE_LABEL.test(normalized(item.text))
          && WRITING_SAMPLE_COMMENTARY.test(normalized(glossMaskedLines[index - start])))
        || LISTENING_TRANSCRIPT_HEADING.test(normalized(item.text))
        || LISTENING_TEXT_MARKER.test(normalized(item.text))
        || listeningCue(item.text)))
  const end = boundary >= 0 ? boundary : to
  const lines = answerBody
    .slice(start, end)
    .filter((item) => item.kind === 'paragraph' && normalized(item.text))
    .map((item) => trimEdgeSpaces(item.text))
  // With no label, Chinese outside a recognized word gloss still needs review.
  // Titles and physical line length do not decide whether source prose is valid.
  const first = lines[0] || ''
  const unlabelledStart = !labels.length || startsWithLaterAlternative
  if (unlabelledStart && /\p{Script=Han}/u.test(first)
    && /\p{Script=Han}/u.test(maskWritingGlosses(lines.join('\n')).split('\n')[0])) return ''
  const text = lines.join('\n')
  sampleRanges.push({
    text,
    items: answerBody.slice(start, end)
      .filter(item => item.kind === 'paragraph' && normalized(item.text)),
  })
  return text
}

// Declared roles anchor the same boundaries the regex grammar looks for:
// a sample heading opens its task's essay and a scoring heading ends it.
// Item identity and page locate the boundary; its quote only verifies the text.
function declaredWritingRanges(answerBody, declarations, answerDocumentId, issues) {
  const positions = new Map()
  for (const entry of declarations) {
    const hits = answerBody.flatMap((item, index) => item.kind === 'paragraph'
      && item.itemId === entry.itemId && item.sourceIndex?.page === entry.page ? [index] : [])
    const index = hits.length === 1 && answerBody[hits[0]].text === entry.quote ? hits[0] : -1
    positions.set(entry, index)
    if (index < 0) addIssue(issues, 'NCK1_ANSWER_WRITING_SAMPLE_BOUNDARY_AMBIGUOUS', 'answers.writingSamples',
      `Declared writing role ${entry.itemId} does not match one answer item on page ${entry.page} with its exact quote`,
      sourceRef(answerDocumentId))
  }
  const find = entry => positions.get(entry) ?? -1
  const sample = taskType => {
    const headings = declarations.filter(entry => entry.role === 'sample-heading' && entry.taskType === taskType && !entry.continuesSample)
    return headings.length === 1 ? find(headings[0]) : -1
  }
  const scoring = (taskType, from) => {
    const hits = (declarations ?? []).filter(entry => entry.role === 'scoring-heading' && entry.taskType === taskType)
      .map(entry => find(entry)).filter(index => index >= from).sort((a, b) => a - b)
    return hits[0] ?? -1
  }
  return { sample, scoring, find, invalid: [...positions.values()].some(index => index < 0) }
}

function officialWritingSamples(answerBody, answerDocumentId, issues, sampleRanges = [], writingRoleDeclarations = null) {
  // Agent-declared source roles take precedence over the closed heading grammar.
  if (writingRoleDeclarations?.length) {
    const { sample, scoring, find, invalid } = declaredWritingRanges(answerBody, writingRoleDeclarations, answerDocumentId, issues)
    // A missing declared boundary cannot be replaced by the document end.
    if (invalid) return { application: null, continuation: null }
    const extract = taskType => {
      const heading = sample(taskType)
      if (heading < 0) {
        const declared = writingRoleDeclarations.find(entry => entry.role === 'sample-heading' && entry.taskType === taskType)
        if (declared) {
          addIssue(issues, 'NCK1_ANSWER_WRITING_SAMPLE_BOUNDARY_AMBIGUOUS', 'answers.writingSamples',
            `Declared ${taskType} sample has no unique matching heading in the answer body`, sourceRef(answerDocumentId))
        }
        return null
      }
      const rangeEnd = from => {
        const scoringAt = scoring(taskType, from + 1)
        // Any other declared heading (the other task's sample/scoring start or
        // commentary/not-writing material) also ends this task's essay range, and so do
        // the explanations and the listening transcript printed after the samples.
        const declaredEnd = (writingRoleDeclarations ?? [])
          .filter(entry => !(entry.role === 'sample-heading' && entry.taskType === taskType))
          .map(entry => find(entry)).filter(index => index > from).sort((a, b) => a - b)[0]
        const explanations = answerBody.findIndex((item, index) => index > from && item.kind === 'paragraph'
          && (ANSWER_EXPLANATION_TITLE.test(normalized(item.text)) || LISTENING_TRANSCRIPT_HEADING.test(normalized(item.text))
            || LISTENING_TEXT_MARKER.test(normalized(item.text))))
        return [scoringAt, declaredEnd, explanations].filter(index => index >= 0).sort((a, b) => a - b)[0] ?? answerBody.length
      }
      const end = rangeEnd(heading)
      const labelText = sampleLabelPart(writingRoleDeclarations.find(entry => find(entry) === heading))
      // A declared later paragraph goes on with this essay after whatever was printed between.
      const later = writingRoleDeclarations.filter(entry => entry.continuesSample && entry.taskType === taskType)
        .map(entry => find(entry)).sort((a, b) => a - b)
      const continued = later.filter(index => index >= end)
        .map((from, index, all) => answerBody.slice(from, Math.min(rangeEnd(from), all[index + 1] ?? answerBody.length)))
      // Chinese printed inside the essay up to there (a rubric nobody declared) is not the essay's.
      if (later.length && [...answerBody.slice(heading + 1, Math.min(end, later.at(-1))), ...continued.slice(0, -1).flat()].some(item => item.kind === 'paragraph'
        && /\p{Script=Han}/u.test(item.text) && !/[A-Za-z]/u.test(item.text))) {
        addIssue(issues, 'NCK1_ANSWER_WRITING_SAMPLE_BOUNDARY_AMBIGUOUS', 'answers.writingSamples',
          `Declared ${taskType} sample continues after Chinese text no declaration names`, sourceRef(answerDocumentId, answerBody[heading].sourceIndex))
      }
      const items = [...labelText === undefined ? [] : [{ ...answerBody[heading], text: answerBody[heading].text.slice(labelText.length) }],
        ...answerBody.slice(heading + 1, end), ...continued.flat()].filter(item => item.kind === 'paragraph' && normalized(item.text))
      if (!items.length) {
        addIssue(issues, 'NCK1_ANSWER_WRITING_SAMPLE_BOUNDARY_AMBIGUOUS', 'answers.writingSamples',
          `Declared ${taskType} sample heading has no essay body before its scoring material`,
          sourceRef(answerDocumentId, answerBody[heading].sourceIndex))
        return ''
      }
      const text = items.map(item => trimEdgeSpaces(item.text)).join('\n')
      sampleRanges.push({ text, items })
      return text
    }
    const application = extract('application')
    const continuation = extract('continuation')
    if (application === '' || continuation === '') return { application: null, continuation: null }
    return { application, continuation }
  }
  // OCR engines may return one source region containing several visually
  // distinct paragraphs. Split only for this answer-sample boundary parser;
  // every derived paragraph retains the exact source locator. DOCX/PDF
  // paragraph streams are unchanged by this normalization.
  let sampleBody = answerBody.flatMap((item, sourceOrder) =>
    item.kind === 'paragraph' && String(item.text).includes('\n')
      ? String(item.text).split('\n').map((text, sourceLine) => ({ ...item, text, sourceOrder, sourceLine }))
      : [{ ...item, sourceOrder, sourceLine: 0 }])
  // Answer books can repeat the complete writing section in their explanations.
  // Only an explicit explanation divider after the key's writing heading closes
  // that key; detailed-only sources with explanations before writing stay intact.
  const firstWriting = sampleBody.findIndex((item) =>
    item.kind === 'paragraph' && writingAnswerSectionHeading(normalized(item.text)))
  const explanation = firstWriting < 0 ? -1 : sampleBody.findIndex((item, index) =>
    index > firstWriting && isAnswerExplanationHeading(item))
  if (explanation >= 0) sampleBody = sampleBody.slice(0, explanation)
  // "第二节 读后续写" followed by "读后续写" names one sample.
  // Keep the last adjacent heading; any intervening prose keeps the ambiguity.
  const adjacentContinuationHeadings = (positions) => positions.filter((position, index) =>
    index === positions.length - 1 || !sampleBody.slice(position + 1, positions[index + 1])
      .every((item) => item.kind === 'paragraph' && (!normalized(item.text)
        || CONTINUATION_HEADINGS.some((pattern) => pattern.test(normalized(item.text))))))
  const numberedSections = writingSamplePosition(sampleBody, [NUMBERED_WRITING_ANSWER_SECTION], 0)
  let writingSections = numberedSections.length
    ? numberedSections
    : writingSamplePosition(sampleBody, [BARE_WRITING_ANSWER_SECTION], 0)
  // A key can print its writing heading block twice before any sample text.
  // Headings alone between the copies make them one section, starting at the last.
  if (writingSections.length > 1 && sampleBody.slice(writingSections[0], writingSections.at(-1))
    .every((item) => item.kind === 'paragraph' && (!normalized(item.text)
      || writingAnswerSectionHeading(normalized(item.text))
      || BARE_APPLICATION_HEADING.test(normalized(item.text))
      || BARE_CONTINUATION_HEADING.test(normalized(item.text))))) {
    writingSections = [writingSections.at(-1)]
  }
  let applicationPatterns = APPLICATION_HEADINGS
  let continuationPatterns = CONTINUATION_HEADINGS
  if (writingSections.length === 0) {
    // Some answer books print only the two typed part headings ("应用文:" and
    // "读后续写:"). Without a writing part title a bare "第一节" is not
    // evidence, so only typed headings, each exactly once and in order, count.
    const typedApplication = APPLICATION_HEADINGS.filter((pattern) => pattern !== BARE_APPLICATION_HEADING)
    const typedContinuation = CONTINUATION_HEADINGS.filter((pattern) => pattern !== BARE_CONTINUATION_HEADING)
    const application = writingSamplePosition(sampleBody, typedApplication, 0)
    const continuation = adjacentContinuationHeadings(writingSamplePosition(sampleBody, typedContinuation, 0))
    if (application.length === 1 && continuation.length === 1 && application[0] < continuation[0]) {
      writingSections.push(application[0] - 1)
      applicationPatterns = typedApplication
      continuationPatterns = typedContinuation
    } else {
      const sampleEvidence = sampleBody.find((item) => item.kind === 'paragraph'
        && [WRITING_SAMPLE_LABEL, /^Paragraph\s*1\s*[:：]/iu, ...typedApplication, ...typedContinuation]
          .some((pattern) => pattern.test(normalized(item.text))))
      if (sampleEvidence) {
        addIssue(issues, 'NCK1_ANSWER_WRITING_SAMPLE_BOUNDARY_AMBIGUOUS', 'answers.writingSamples',
          'Writing sample text appears without a recognized writing-answer section',
          sourceRef(answerDocumentId, sampleEvidence.sourceIndex))
      }
      return { application: null, continuation: null }
    }
  }
  if (writingSections.length !== 1) {
    addIssue(
      issues,
      'NCK1_ANSWER_WRITING_SAMPLE_BOUNDARY_AMBIGUOUS',
      'answers.writingSamples',
      `Expected one writing-answer section; found ${writingSections.length}`,
      sourceRef(answerDocumentId),
    )
    return { application: null, continuation: null }
  }
  const writingStart = writingSections[0]
  // Explanation pages after the key often repeat bare "第一节"/"第二节", so a
  // bare heading counts only when no typed heading names that part.
  const headings = (patterns, barePattern) => {
    const typed = writingSamplePosition(sampleBody, patterns.filter((pattern) => pattern !== barePattern), writingStart + 1)
    if (typed.length || !patterns.includes(barePattern)) return typed
    return writingSamplePosition(sampleBody, [barePattern], writingStart + 1)
  }
  const applicationHeadings = headings(applicationPatterns, BARE_APPLICATION_HEADING)
  const continuationHeadings = adjacentContinuationHeadings(headings(continuationPatterns, BARE_CONTINUATION_HEADING))
  if (!applicationHeadings.length && !continuationHeadings.length
    && writingSampleOmission(sampleBody, writingStart + 1, sampleBody.length) === true) {
    return { application: null, continuation: null }
  }
  if (applicationHeadings.length !== 1 || continuationHeadings.length !== 1
    || applicationHeadings[0] >= continuationHeadings[0]) {
    addIssue(
      issues,
      'NCK1_ANSWER_WRITING_SAMPLE_BOUNDARY_AMBIGUOUS',
      'answers.writingSamples',
      'Official writing samples require one ordered application heading and one continuation heading',
      sourceRef(answerDocumentId, sampleBody[writingStart]?.sourceIndex),
    )
    return { application: null, continuation: null }
  }
  const application = writingSampleText(sampleBody, applicationHeadings[0] + 1, continuationHeadings[0], sampleRanges)
  const continuation = writingSampleText(sampleBody, continuationHeadings[0] + 1, sampleBody.length, sampleRanges)
  if (application === '' || continuation === '') {
    addIssue(
      issues,
      'NCK1_ANSWER_WRITING_SAMPLE_BOUNDARY_AMBIGUOUS',
      'answers.writingSamples',
      'Both official writing sample sections must contain source text before scoring or explanation material',
      sourceRef(answerDocumentId, sampleBody[writingStart]?.sourceIndex),
    )
    return { application: null, continuation: null }
  }
  return { application, continuation }
}

export function parseOfficialWritingSamples(answerBody, answerDocumentId, issues, writingRoleDeclarations = null) {
  return officialWritingSamples(answerBody, answerDocumentId, issues, [], writingRoleDeclarations)
}

function activeAnswers(paperId, answerMap, issues, answerDocumentId, { first = 21, last = 65 } = {}) {
  const answers = []
  for (let number = first; number <= last; number += 1) {
    const parsed = answerMap.get(number)
    if (!parsed) {
      addIssue(issues, 'NCK1_DOCX_ANSWER_MISSING', `answers.${number}`,
        `Official answer ${number} is missing`, sourceRef(answerDocumentId))
      continue
    }
    answers.push({
      questionId: `question:${paperId}:${number}`,
      canonicalNumber: number,
      value: parsed.value,
      authority: parsed.authority,
    })
  }
  return answers
}

function closesWritingSampleWordCount(answerBody, index, answerDocumentId) {
  const item = answerBody[index]
  if (item?.kind !== 'paragraph') return false
  let ending = normalized(item.text)
  let firstCountOrder = index
  // Wuxi prints "(76" at the end of the essay line and "words)" on
  // the next one. Never treat an unpaired suffix as a closed boundary.
  if (/^(?:words?|词)\s*\)$/iu.test(ending) && answerBody[index - 1]?.kind === 'paragraph') {
    ending = normalized(`${answerBody[index - 1].text} ${item.text}`)
    firstCountOrder -= 1
  }
  if (!/\(\s*\d+\s*(?:words?|词)\s*\)$/iu.test(ending)) return false
  const ranges = []
  const issues = []
  officialWritingSamples(answerBody, answerDocumentId, issues, ranges)
  if (issues.length) return false
  const lastSourceLine = String(item.text).split('\n').findLastIndex(line => normalized(line))
  return ranges.some(range => {
    const last = range.items.at(-1)
    // Bind both count fragments to this exact retained source range. Logical
    // line position matters when OCR packs prose, scoring and a count together.
    return last?.sourceOrder === index && last.sourceLine === lastSourceLine
      && [firstCountOrder, index].every(order => range.items.some(part => part.sourceOrder === order))
      && /[A-Za-z]/u.test(normalized(range.text).replace(/\(\s*\d+\s*(?:words?|词)\s*\)$/iu, ''))
  })
}

function listeningMaterialization({ paperId, questionBody, readingStart, answerBody, answerMap, questionDocumentId, answerDocumentId, coverageDocumentId, issues, listeningSource = null, recordingTranscript, listeningMarker }) {
  if (listeningSource) answerBody = listeningSource.body
  // OCR may split a fixed broadcast across a heading and two printed lines.
  // Match the complete anchored cue; retain each original item and locator in the partition.
  const wrappedCues = new Map()
  for (let index = 0; index < answerBody.length; index += 1) {
    const first = answerBody[index]
    if (first.kind !== 'paragraph'
      || !/^(?:注意[:：,，]|第[一二]节[:：]?$)/u.test(normalized(first.text))) continue
    let joined = normalized(first.text)
    for (let end = index + 1; end < Math.min(index + 3, answerBody.length); end += 1) {
      const next = answerBody[end]
      if (next.kind !== 'paragraph' || !normalized(next.text)
        || LISTENING_TEXT_MARKER.test(normalized(next.text))) break
      joined += normalized(next.text)
      const cue = listeningCue(joined)
      if (!cue) continue
      for (let item = index; item <= end; item += 1) wrappedCues.set(answerBody[item], cue)
      break
    }
  }
  // A sound check is not question-bearing speech. Exclude it only when its
  // explicit start/end pair precedes one formal start and the first Text
  // marker; malformed, duplicate or in-segment trials remain review items.
  const firstText = answerBody.findIndex(item =>
    item.kind === 'paragraph' && LISTENING_TEXT_MARKER.test(normalized(item.text)))
  const preamblePositions = pattern => answerBody.flatMap((item, index) =>
    index < firstText && item.kind === 'paragraph' && pattern.test(normalized(item.text)) ? [index] : [])
  const trialStarts = preamblePositions(/^(?:现在是)?听力试音(?:时间)?[。.!！]?$/u)
  const trialEnds = preamblePositions(/^试音到此结束[。.!！]?$/u)
  const formalStarts = preamblePositions(/^听力考试正式开始[。.!！]?$/u)
  const trialItems = new Set()
  if (trialStarts.length === 1 && trialEnds.length === 1 && formalStarts.length === 1
    && trialStarts[0] < trialEnds[0] && trialEnds[0] < formalStarts[0]) {
    for (let index = trialStarts[0]; index <= trialEnds[0]; index += 1) {
      if (answerBody[index].kind === 'paragraph') trialItems.add(answerBody[index])
    }
  }
  const cueFor = item => item?.listeningSourceRole
    ? ['speech', 'vocabulary_note'].includes(item.listeningSourceRole.role) ? null
      : { disposition: 'excluded_exam_broadcast', reason: `agent_reviewed_${item.listeningSourceRole.role}`,
          kind: item.listeningSourceRole.role === 'example' ? 'source_example' : 'source_direction',
          ...(item.listeningSourceRole.role === 'cue' ? {
            nextTextNumber: item.listeningSourceRole.nextTextNumber,
            ...(item.listeningSourceRole.questionNumbers.length ? { questionNumbers: item.listeningSourceRole.questionNumbers } : {}),
          } : {}) }
    : trialItems.has(item)
    ? { disposition: 'excluded_exam_broadcast', reason: 'paired_sound_check_before_formal_start', kind: 'listening_opening_notice' }
    : wrappedCues.get(item) || listeningCue(item?.text)
  const listeningHeading = optionalExactPosition(
    questionBody,
    listeningMarker,
    'sections.listening',
    issues,
    questionDocumentId,
    [0, readingStart],
  )
  if (listeningHeading === null) {
    return {
      materialization: {
        state: 'not_supplied',
        evidence: {
          kind: 'question_source_reviewed_no_listening_content',
          documentId: coverageDocumentId,
        },
      },
      partition: {
        disposition: 'question_source_has_no_listening_section',
        heading: null,
        precedingContentBoundary: null,
        openingPreamble: [],
        segments: [],
        trailingItems: [],
      },
    }
  }
  const questions = readMcqQuestions({
    paperId, body: questionBody, from: 1, to: 20,
    rangeStart: listeningHeading + 1, rangeEnd: readingStart,
    family: 'listening', documentId: questionDocumentId, issues,
  }).map(({ sourceNumber: _sourceNumber, questionId: _questionId, blankId: _blankId, prompt: _prompt, ...question }) => question)
  const section2Heading = questionBody.findIndex((item, index) =>
    index > listeningHeading && index < readingStart
    && item.kind === 'paragraph' && /^第二节/u.test(normalized(item.text)))
  const section1Once = questionBody.slice(
    listeningHeading + 1,
    section2Heading < 0 ? readingStart : section2Heading,
  ).find((item) =>
    item.kind === 'paragraph' && /仅读一遍/u.test(normalized(item.text)))
  const answers = []
  for (let number = 1; number <= 20; number += 1) {
    const parsed = answerMap.get(number)
    if (!parsed) {
      addIssue(issues, 'NCK1_DOCX_LISTENING_ANSWER_MISSING', `listening.answers.${number}`,
        `Official Listening answer ${number} is missing`, sourceRef(answerDocumentId))
    } else answers.push({ canonicalNumber: number, ...parsed })
  }
  const ranges = []
  for (const item of questionBody.slice(listeningHeading + 1, readingStart)) {
    if (item.kind !== 'paragraph') continue
    // "听第6段材料，回答6、7题。" omits 第 only in this complete announcement.
    // Require both endpoints, a supported separator and the terminal 题.
    const match = /回答第\s*(\d+)\s*(?:和|、|至|到|[-–—])\s*第?\s*(\d+)/u.exec(normalized(item.text))
      || /^听第\d+段材料[,，]\s*回答\s*(\d+)\s*(?:、|至|-)\s*(\d+)\s*题[。.]?$/u.exec(normalized(item.text))
    if (match) ranges.push({
      questionNumbers: Array.from(
        { length: Number(match[2]) - Number(match[1]) + 1 },
        (_, index) => Number(match[1]) + index,
      ),
      item,
    })
  }
  const longRanges = ranges.filter((range) => range.questionNumbers[0] >= 6)
  const longQuestionNumbers = longRanges.flatMap((range) => range.questionNumbers)
  if (longRanges.length !== 5
    || longQuestionNumbers.join(',') !== Array.from({ length: 15 }, (_, index) => index + 6).join(',')) {
    addIssue(issues, 'NCK1_DOCX_LISTENING_RANGES_AMBIGUOUS', 'listening.transcript',
      'Listening material ranges do not cover Questions 6-20 exactly once',
      sourceRef(questionDocumentId))
  }
  const firstMarkerIndex = listeningSource?.markers?.[0]?.index ?? answerBody.findIndex((item) =>
    item.kind === 'paragraph' && LISTENING_TEXT_MARKER.test(normalized(item.text)))
  const headingIndexes = listeningSource
    ? (Number.isInteger(listeningSource.heading) && listeningSource.heading >= 0 ? [listeningSource.heading] : [])
    : answerBody.flatMap((item, index) =>
    index < firstMarkerIndex
      && item.kind === 'paragraph' && LISTENING_TRANSCRIPT_HEADING.test(normalized(item.text))
      ? [index]
      : [])
  const markers = listeningSource?.markers
    ? listeningSource.markers.map(marker => ({ ...marker, item: answerBody[marker.index] }))
    : answerBody.flatMap((item, index) => {
    const match = item.kind === 'paragraph'
      ? LISTENING_TEXT_MARKER.exec(normalized(item.text))
      : null
    return match ? [{ number: Number(match[1] || match[2]), index, item }] : []
  })
  const runIsOrdered = markers.length === 10
    && markers.every((marker, index) => marker.number === index + 1)
  if (recordingTranscript) {
    const paragraphs = extractDocxDocumentParagraphs(recordingTranscript.bytes).map(item => item.text)
    if (paragraphs[0] !== RECORDING_TRANSCRIPT_TITLE || paragraphs.length !== 14 || longRanges.length !== 5) {
      throw new Error('录音转写需要完整的 Text 1–10 及原题范围')
    }
    const transcript = paragraphs.slice(4).map((line, index) => {
      const n = index + 1
      const questionNumbers = n <= 5 ? [n] : longRanges[index - 5].questionNumbers
      const prefix = `Text ${n} | 题号：${questionNumbers.join(',')} | 据录音整理 | `
      if (!line.startsWith(prefix) || !line.slice(prefix.length).trim()) throw new Error(`录音转写缺失或题号不符 · Text ${n}`)
      return { segmentId: `listening-text-${n}`, questionNumbers, text: line.slice(prefix.length),
        source: { kind: 'docx_part', documentId: recordingTranscript.documentId, part: 'word/document.xml',
          selector: `(/w:document/w:body//w:p)[${index + 5}]` } }
    })
    return { materialization: { state: 'captured', questions, answers, transcript,
      timing: section1Once ? [{ kind: 'section1_playback', passes: 1,
        source: sourceLocator(questionDocumentId, section1Once.sourceIndex) }] : [] },
    partition: { disposition: 'recording_transcript', heading: null, precedingContentBoundary: null,
      openingPreamble: [], segments: [], trailingItems: [] } }
  }
  if (!runIsOrdered) {
    addIssue(issues, 'NCK1_DOCX_LISTENING_TRANSCRIPT_AMBIGUOUS', 'listening.transcript',
      `Expected one unique ordered Text 1-10 run; found ${markers.map((marker) => marker.number).join(',') || 'none'}`,
      sourceRef(answerDocumentId, markers[0]?.item?.sourceIndex))
  }
  if (headingIndexes.length > 1) {
    addIssue(issues, 'NCK1_DOCX_LISTENING_TRANSCRIPT_AMBIGUOUS', 'listening.transcript',
      `Expected zero or one standalone Listening transcript title; found ${headingIndexes.length}`,
      sourceRef(answerDocumentId, answerBody[headingIndexes[1]]?.sourceIndex))
  }
  const headingIndex = headingIndexes.length === 1 ? headingIndexes[0] : -1
  if (headingIndex >= 0 && markers.some((marker) => marker.index < headingIndex)) {
    addIssue(issues, 'NCK1_DOCX_LISTENING_TRANSCRIPT_AMBIGUOUS', 'listening.transcript',
      'A Text marker precedes the standalone Listening transcript title',
      sourceRef(answerDocumentId, answerBody[headingIndex]?.sourceIndex))
  }
  const lastMarkerIndex = markers.at(-1)?.index ?? -1
  // This additional title belongs only to the closed, ordered listening run.
  // Do not widen isAnswerExplanationHeading: its writing/answer consumers differ.
  const analysisTitle = runIsOrdered ? answerBody.findIndex((item, index) =>
    index > lastMarkerIndex && item.kind === 'paragraph'
      && /^英语试卷(?:详解答案|参考答案(?:与|及)解析)[:：]?$/u.test(item.text?.trim())) : -1
  const analysis = lastMarkerIndex < 0 ? -1 : answerBody.findIndex((item, index) =>
    index > lastMarkerIndex && (index === analysisTitle || isAnswerExplanationHeading(item)
      || (item.kind === 'paragraph' && /^(?:【)?文章大意(?:】)?/u.test(normalized(item.text)))
      || (item.kind === 'paragraph' && /^试题答案[:：]?$/u.test(normalized(item.text)))))
  const listeningEndIndexes = lastMarkerIndex < 0 ? [] : answerBody.flatMap((item, index) =>
    index > lastMarkerIndex && item.kind === 'paragraph'
      && cueFor(item)?.kind === 'listening_end'
      ? [index]
      : [])
  const terminalIndex = listeningEndIndexes.length === 1 ? listeningEndIndexes[0] : -1
  const analysisBeforeEnd = analysis >= 0 && (terminalIndex < 0 || analysis < terminalIndex)
  const transcriptEnd = listeningSource ? listeningSource.end : terminalIndex >= 0 && !analysisBeforeEnd
    ? terminalIndex + 1
    : analysis >= 0 ? analysis : answerBody.length
  const unresolvedAnalysisTail = new Set()
  if (!listeningSource && analysisTitle >= 0 && transcriptEnd === analysisTitle) {
    const speechIndexes = answerBody.flatMap((item, index) =>
      index > lastMarkerIndex && index < analysisTitle
        && !(item.kind === 'paragraph' && (!normalized(item.text) || cueFor(item)))
        ? [index] : [])
    // A separate source paragraph is not evidence that it continues Text 10.
    // Confirmed OCR furniture is already absent from answerBody. Without that
    // evidence (or an authored paragraph join), keep the whole final body
    // unresolved rather than silently dropping a line or publishing a partial T10.
    if (speechIndexes.length > 1) {
      speechIndexes.forEach(index => unresolvedAnalysisTail.add(index))
      addIssue(issues, 'NCK1_DOCX_LISTENING_ANALYSIS_TAIL_AMBIGUOUS', 'listening.transcript',
        'Independent source items between Text 10 and the answer-analysis title need author confirmation as speech or furniture; final transcript withheld',
        sourceRef(answerDocumentId, answerBody[speechIndexes[1]].sourceIndex))
    }
  }
  if (listeningEndIndexes.length > 1) {
    addIssue(issues, 'NCK1_DOCX_LISTENING_TRANSCRIPT_AMBIGUOUS', 'listening.transcript',
      'Listening source contains duplicate end cues',
      sourceRef(answerDocumentId, answerBody[lastMarkerIndex]?.sourceIndex))
  }
  const transcriptParagraphs = answerBody
    .slice(Math.max(0, markers[0]?.index ?? 0), transcriptEnd)
    .filter((item) => item.kind === 'paragraph')
  const speakers = confirmedListeningSpeakers(transcriptParagraphs.map((item) => normalized(item.text)))
  const timingSourceIndexes = new Set(transcriptParagraphs
    .filter((item) => listeningTimingMetadata(normalized(item.text), speakers))
    .map((item) => item.sourceIndex))
  if (timingSourceIndexes.size > 0) {
    addIssue(issues, 'NCK1_DOCX_LISTENING_TIMING_REVIEW_REQUIRED', 'listening.timing',
      'Source-provided Listening duration or speed data requires exact Agent transcription',
      sourceRef(answerDocumentId, [...timingSourceIndexes][0]))
  }

  let precedingBoundaryIndex = headingIndex >= 0 ? headingIndex : markers[0]?.index - 1
  const openingPreambleIndexes = []
  if (markers[0]) {
    let cursor = markers[0].index - 1
    if (headingIndex >= 0) {
      for (let index = headingIndex + 1; index < markers[0].index; index += 1) {
        openingPreambleIndexes.push(index)
      }
    } else if (listeningSource) {
      for (let index = listeningSource.start; index < markers[0].index; index += 1) openingPreambleIndexes.push(index)
      precedingBoundaryIndex = listeningSource.start - 1
    } else {
      while (cursor >= 0) {
        const item = answerBody[cursor]
        const cue = item?.kind === 'paragraph' ? cueFor(item) : null
        if (!cue && !(item?.kind === 'paragraph' && !normalized(item.text))) break
        openingPreambleIndexes.unshift(cursor)
        cursor -= 1
      }
      precedingBoundaryIndex = cursor
    }
  }
  if (!listeningSource && headingIndex < 0 && precedingBoundaryIndex >= 0
    && !/^略[。. ]?$/u.test(normalized(answerBody[precedingBoundaryIndex]?.text))
    && !closesWritingSampleWordCount(answerBody, precedingBoundaryIndex, answerDocumentId)) {
    addIssue(issues, 'NCK1_DOCX_LISTENING_TRANSCRIPT_AMBIGUOUS', 'listening.transcript',
      'Headingless Listening needs a closed preceding answer boundary; unknown preamble text cannot be discarded',
      sourceRef(answerDocumentId, answerBody[precedingBoundaryIndex]?.sourceIndex))
  }
  const precedingBoundary = precedingBoundaryIndex >= 0
    ? listeningItemRecord(answerBody[precedingBoundaryIndex], precedingBoundaryIndex,
      answerDocumentId, 'preceding_content_boundary',
      headingIndex >= 0 ? 'explicit_source_transcript_title' : 'last_source_item_before_bounded_marker_preamble')
    : null
  const recordPreambleItem = (index) => {
    const item = answerBody[index]
    const cue = item?.kind === 'paragraph' ? cueFor(item) : null
    const empty = item?.kind === 'paragraph' && !normalized(item.text)
    const supported = Boolean(cue || empty)
    if (!supported || !hasSourceLocator(answerDocumentId, item?.sourceIndex)) {
      addIssue(issues, 'NCK1_DOCX_LISTENING_CUE_BOUNDARY_AMBIGUOUS', 'listening.transcript',
        !supported
          ? 'Unrecognized source content occurs between the transcript boundary and Text 1'
          : 'A preamble source item has no exact source locator',
        sourceRef(answerDocumentId, item?.sourceIndex))
    }
    const record = listeningItemRecord(item, index, answerDocumentId,
      cue?.disposition || (empty ? 'empty_separator' : 'unresolved'),
      cue?.reason || (empty ? 'source_blank_paragraph' : 'unrecognized_preamble_content'), cue?.kind)
    return record
  }
  const openingPreamble = openingPreambleIndexes.map(recordPreambleItem)
  for (const record of openingPreamble) {
    const cue = cueFor(answerBody[record.sourceOrder])
    if (cue && Object.hasOwn(cue, 'nextTextNumber') && cue.nextTextNumber !== markers[0]?.number) {
      addIssue(issues, 'NCK1_DOCX_LISTENING_CUE_BOUNDARY_AMBIGUOUS', 'listening.transcript',
        'A section or end cue occurs in the opening preamble at the wrong source boundary',
        record.source ? sourceRef(answerDocumentId, record.source) : sourceRef(answerDocumentId))
    }
    if (!cue?.questionNumbers) continue
    const expectedNumbers = markers[0]
      ? markers[0].number <= 5
        ? [markers[0].number]
        : longRanges[markers[0].number - 6]?.questionNumbers || []
      : []
    const actualNumbers = cueFor(answerBody[record.sourceOrder])?.questionNumbers || []
    if (!markers[0] || digestJson(actualNumbers) !== digestJson(expectedNumbers)
      || actualNumbers.some((number) => !questions.some((question) => question.canonicalNumber === number))) {
      addIssue(issues, 'NCK1_DOCX_LISTENING_ANNOUNCEMENT_RANGE_AMBIGUOUS', 'listening.transcript',
        'An opening question announcement does not match Text 1 and its source question range',
        record.source ? sourceRef(answerDocumentId, record.source) : sourceRef(answerDocumentId))
    }
  }
  const transcript = []
  const segmentRecords = []
  const inspectItem = (item, index, nextMarker) => {
    if (unresolvedAnalysisTail.has(index)) {
      return {
        record: listeningItemRecord(item, index, answerDocumentId, 'unresolved',
          'unproven_speech_before_answer_analysis_title'),
        text: null,
      }
    }
    if (item?.kind !== 'paragraph') {
      addIssue(issues, 'NCK1_DOCX_LISTENING_MIXED_CONTENT_AMBIGUOUS', 'listening.transcript',
        'Listening source contains a table or unsupported mixed content inside the marker-bounded region',
        sourceRef(answerDocumentId, item?.sourceIndex))
      const record = listeningItemRecord(item, index, answerDocumentId, 'unresolved',
        'unsupported_mixed_source_item')
      return { record, text: null }
    }
    const text = typeof item.text === 'string'
      ? ['speech', 'vocabulary_note'].includes(item.listeningSourceRole?.role)
        ? item.text : trimEdgeSpaces(item.text) : ''
    if (timingSourceIndexes.has(item.sourceIndex)) {
      const record = listeningItemRecord(item, index, answerDocumentId,
        'unresolved_source_timing', 'timing_requires_exact_agent_transcription')
      return { record, text: null }
    }
    const cue = cueFor(item)
    if (cue) {
      if (Object.hasOwn(cue, 'nextTextNumber') && cue.nextTextNumber !== (nextMarker?.number ?? null)) {
        addIssue(issues, 'NCK1_DOCX_LISTENING_CUE_BOUNDARY_AMBIGUOUS', 'listening.transcript',
          'A section or end cue does not match its source Text boundary',
          sourceRef(answerDocumentId, item.sourceIndex))
      }
      if (cue.questionNumbers) {
        const expectedMarker = nextMarker
        const expectedNumbers = expectedMarker
          ? expectedMarker.number <= 5
            ? [expectedMarker.number]
            : longRanges[expectedMarker.number - 6]?.questionNumbers || []
          : []
        const sourceQuestionsExist = cue.questionNumbers.every((number) =>
          questions.some((question) => question.canonicalNumber === number))
        if (!expectedMarker || !sourceQuestionsExist
          || digestJson(cue.questionNumbers) !== digestJson(expectedNumbers)) {
          addIssue(issues, 'NCK1_DOCX_LISTENING_ANNOUNCEMENT_RANGE_AMBIGUOUS', 'listening.transcript',
            'A standalone question announcement does not match the next Text segment and source question range',
            sourceRef(answerDocumentId, item.sourceIndex))
        }
      }
      if (!hasSourceLocator(answerDocumentId, item.sourceIndex)) {
        addIssue(issues, 'NCK1_DOCX_LISTENING_SOURCE_LOCATOR_MISSING', 'listening.transcript',
          'A standalone broadcast item has no exact source locator',
          sourceRef(answerDocumentId, item.sourceIndex))
      }
      const record = listeningItemRecord(item, index, answerDocumentId,
        cue.disposition, cue.reason, cue.kind)
      return { record, text: null }
    }
    if (!normalized(text)) {
      const record = listeningItemRecord(item, index, answerDocumentId,
        'empty_separator', 'source_blank_paragraph')
      return { record, text: null }
    }
    if (containsEmbeddedListeningCue(text)) {
      addIssue(issues, 'NCK1_DOCX_LISTENING_CUE_BOUNDARY_AMBIGUOUS', 'listening.transcript',
        'A possible exam cue is embedded in a source speech item and cannot be safely separated',
        sourceRef(answerDocumentId, item.sourceIndex))
    }
    if (!hasSourceLocator(answerDocumentId, item.sourceIndex)) {
      addIssue(issues, 'NCK1_DOCX_LISTENING_SOURCE_LOCATOR_MISSING', 'listening.transcript',
        'A transcript source item has no exact source locator',
        sourceRef(answerDocumentId, item.sourceIndex))
    }
    const record = item.listeningSourceRole?.role === 'vocabulary_note'
      ? listeningItemRecord(item, index, answerDocumentId,
        'retained_printed_vocabulary_note', 'agent_reviewed_vocabulary_note', 'vocabulary_note')
      : listeningItemRecord(item, index, answerDocumentId,
        'retained_question_bearing_speech', 'not_an_anchored_standalone_exam_cue', 'dialogue_or_monologue')
    return { record, text }
  }
  if (runIsOrdered && markers.every((marker) => marker.index < transcriptEnd)
    && (headingIndex < 0 || headingIndex < markers[0].index)) {
    for (const [segmentIndex, marker] of markers.entries()) {
      const nextMarker = markers[segmentIndex + 1] || null
      const boundary = nextMarker?.index ?? transcriptEnd
      const bodyTexts = []
      const bodyRecords = []
      const printedVocabularyNotes = []
      let broadcastStarted = false
      for (let index = marker.index + 1; index < boundary; index += 1) {
        const inspected = inspectItem(answerBody[index], index, nextMarker)
        if (inspected.record.disposition === 'retained_printed_vocabulary_note') {
          printedVocabularyNotes.push({ ...answerBody[index].listeningSourceFragment,
            page: inspected.record.source.page, text: inspected.text })
        }
        bodyRecords.push(inspected.record)
        if (inspected.record.disposition === 'excluded_exam_broadcast') {
          if (bodyTexts.length === 0) {
            addIssue(issues, 'NCK1_DOCX_LISTENING_CUE_BOUNDARY_AMBIGUOUS', 'listening.transcript',
              'A broadcast cannot be excluded before a nonempty question-bearing body',
              sourceRef(answerDocumentId, answerBody[index].sourceIndex))
          }
          broadcastStarted = true
        } else if (inspected.text !== null && broadcastStarted) {
          addIssue(issues, 'NCK1_DOCX_LISTENING_CUE_BOUNDARY_AMBIGUOUS', 'listening.transcript',
            'Speech resumes after an apparent broadcast; the boundary is not proven',
            sourceRef(answerDocumentId, answerBody[index].sourceIndex))
        }
        if (inspected.text !== null) bodyTexts.push({
          text: inspected.text,
          page: sourceLocator(answerDocumentId, answerBody[index].sourceIndex).page ?? null,
          ...(answerBody[index].listeningSourceFragment
            ? { sourceFragment: answerBody[index].listeningSourceFragment } : {}),
        })
      }
      const questionNumbers = marker.number <= 5
        ? [marker.number]
        : longRanges[marker.number - 6]?.questionNumbers || []
      const markerRecord = listeningItemRecord(marker.item, marker.index, answerDocumentId,
        'segment_boundary', 'exact_ordered_text_marker', 'text_marker')
      const text = joinListeningTranscriptPages(bodyTexts)
      if (!normalized(text)) {
        addIssue(issues, 'NCK1_DOCX_LISTENING_TRANSCRIPT_AMBIGUOUS', 'listening.transcript',
          `Text ${marker.number} has no nonempty retained transcript body`,
          sourceRef(answerDocumentId, marker.item?.sourceIndex))
      }
      if (!hasSourceLocator(answerDocumentId, marker.item?.sourceIndex)) {
        addIssue(issues, 'NCK1_DOCX_LISTENING_SOURCE_LOCATOR_MISSING', 'listening.transcript',
          `Text ${marker.number} marker has no exact source locator`,
          sourceRef(answerDocumentId, marker.item?.sourceIndex))
      }
      const firstBodyItem = answerBody.slice(marker.index + 1, boundary).find((item) =>
        item.kind === 'paragraph' && normalized(item.text)
          && !cueFor(item) && !timingSourceIndexes.has(item.sourceIndex)
          && hasSourceLocator(answerDocumentId, item.sourceIndex))
      transcript.push({
        segmentId: `listening-text-${marker.number}`,
        text,
        questionNumbers,
        ...(firstBodyItem ? { source: sourceLocator(answerDocumentId, firstBodyItem.sourceIndex) } : {}),
        ...(printedVocabularyNotes.length ? { printedVocabularyNotes } : {}),
      })
      segmentRecords.push({
        textNumber: marker.number,
        questionNumbers,
        previousTextMarker: segmentIndex > 0
          ? listeningItemRecord(markers[segmentIndex - 1].item, markers[segmentIndex - 1].index,
              answerDocumentId, 'segment_boundary', 'previous_ordered_text_marker', 'text_marker')
          : null,
        textMarker: markerRecord,
        nextTextMarker: nextMarker
          ? listeningItemRecord(nextMarker.item, nextMarker.index,
              answerDocumentId, 'segment_boundary', 'next_ordered_text_marker', 'text_marker')
          : null,
        bodyItems: bodyRecords,
        textDigest: digestJson(text),
      })
    }
  }
  const trailingItems = []
  const trailingEnd = analysis >= 0 ? analysis : answerBody.length
  if (!listeningSource && terminalIndex >= 0) {
    for (let index = terminalIndex + 1; index < trailingEnd; index += 1) {
      const item = answerBody[index]
      const isBlank = item?.kind === 'paragraph' && !normalized(item.text)
      if (!isBlank) {
        addIssue(issues, 'NCK1_DOCX_LISTENING_TRANSCRIPT_AMBIGUOUS', 'listening.transcript',
          'Source content follows the listening end boundary without a proven new section',
          sourceRef(answerDocumentId, item?.sourceIndex))
      }
      trailingItems.push(listeningItemRecord(item, index, answerDocumentId,
        isBlank ? 'empty_separator' : 'unresolved',
        isBlank ? 'source_blank_paragraph' : 'unclosed_source_tail'))
    }
  }
  const partition = {
    disposition: headingIndex >= 0 ? 'explicit_transcript_title' : 'headingless_ordered_text_markers',
    heading: headingIndex >= 0
      ? listeningItemRecord(answerBody[headingIndex], headingIndex, answerDocumentId,
          'transcript_boundary', 'explicit_standalone_source_title', 'transcript_title')
      : null,
    precedingContentBoundary: precedingBoundary,
    openingPreamble,
    questionSourceRanges: ranges.map(({ questionNumbers, item }) => ({
      questionNumbers,
      source: hasSourceLocator(questionDocumentId, item.sourceIndex)
        ? sourceLocator(questionDocumentId, item.sourceIndex)
        : null,
    })),
    segments: segmentRecords,
    analysisBoundary: analysis >= 0
      ? listeningItemRecord(answerBody[analysis], analysis, answerDocumentId,
          'source_section_boundary', 'answer_analysis_begins_after_transcript')
      : null,
    listeningEndBoundary: terminalIndex >= 0
      ? listeningItemRecord(answerBody[terminalIndex], terminalIndex, answerDocumentId,
          'source_section_boundary', 'anchored_listening_end_cue', 'listening_end')
      : null,
    ...(terminalIndex < 0 && analysis < 0 ? { endBoundary: 'source_document_end' } : {}),
    trailingItems,
    ...(listeningSource ? { authoredEndBoundary: transcriptEnd < answerBody.length
      ? listeningItemRecord(answerBody[transcriptEnd], transcriptEnd, answerDocumentId,
        'source_section_boundary', 'agent_reviewed_exclusive_transcript_end')
      : 'source_document_end' } : {}),
  }
  return {
    materialization: {
      state: 'captured', questions, answers, transcript,
      timing: section1Once ? [{
        kind: 'section1_playback',
        passes: 1,
        source: sourceLocator(questionDocumentId, section1Once.sourceIndex),
      }] : [],
    },
    partition,
  }
}

function documentRecord(document) {
  return {
    documentId: document.documentId,
    role: document.role,
    mediaType: document.mediaType,
    sha256: document.sha256,
    byteLength: document.byteLength,
    pageCount: document.pageCount,
  }
}

function identifyEmbeddedMedia(bytes, declaredMimeType) {
  const [pixelWidth, pixelHeight, format] = execFileSync(
    'magick', ['identify', '-format', '%w,%h,%m', '-'], {
      encoding: 'utf8',
      input: bytes,
    },
  ).split(',')
  const mimeType = ({ PNG: 'image/png', JPEG: 'image/jpeg', WEBP: 'image/webp' })[format]
  if (
    mimeType !== declaredMimeType
    || !Number.isInteger(Number(pixelWidth))
    || Number(pixelWidth) < 1
    || !Number.isInteger(Number(pixelHeight))
    || Number(pixelHeight) < 1
  ) throw new Error('Embedded media bytes do not match their supported image declaration')
  return {
    pixelWidth: Number(pixelWidth),
    pixelHeight: Number(pixelHeight),
  }
}

function prepareDocxEmbeddedMedia({ paperId, structure, documentId, issues }) {
  const media = []
  const mediaFiles = []
  let ordinal = 0
  const prepare = (owner, path, text) => {
    if (!owner.containsDrawing) return
    const candidates = owner.embeddedMedia || []
    if (candidates.length !== 1 || normalized(text)) {
      addIssue(
        issues,
        'NCK1_DOCX_MEDIA_ASSOCIATION_AMBIGUOUS',
        path,
        'A DOCX media placement must be one image-only source paragraph or table cell',
        sourceRef(documentId, candidates[0]?.sourceIndex),
      )
      return
    }
    const candidate = candidates[0]
    if (!candidate.supported) {
      const layoutUnsupported = candidate.drawingMode === 'anchor'
        || candidate.presentation === null
      addIssue(
        issues,
        layoutUnsupported
          ? 'NCK1_DOCX_MEDIA_LAYOUT_UNSUPPORTED'
          : 'NCK1_DOCX_MEDIA_ASSOCIATION_AMBIGUOUS',
        path,
        layoutUnsupported
          ? 'Anchored, oversized, unusually spaced, or nonstandard-aligned DOCX media is outside the shared layout intent'
          : 'DOCX media must bind one internal PNG/JPEG/WebP relationship and exact extent',
        sourceRef(documentId, candidate.sourceIndex),
      )
      return
    }
    let dimensions
    try {
      dimensions = identifyEmbeddedMedia(candidate.bytes, candidate.mimeType)
    } catch (error) {
      addIssue(
        issues,
        'NCK1_DOCX_MEDIA_ASSOCIATION_AMBIGUOUS',
        path,
        error.message,
        sourceRef(documentId, candidate.sourceIndex),
      )
      return
    }
    ordinal += 1
    const mediaId = `media:${paperId}:docx-${candidate.sourceIndex}-${ordinal}`
    owner.materializedMedia = { mediaId }
    media.push({
      mediaId,
      usage: 'content',
      kind: 'figure',
      mimeType: candidate.mimeType,
      sha256: sha256(candidate.bytes),
      ...dimensions,
      extraction: {
        kind: 'docx_media',
        documentId,
        entryName: candidate.entryName,
      },
      presentation: structuredClone(candidate.presentation),
      publication: {
        selection: 'source_crop',
        sourceSha256: sha256(candidate.bytes),
      },
    })
    mediaFiles.push({ mediaId, bytes: candidate.bytes })
  }
  for (const [bodyIndex, item] of structure.body.entries()) {
    if (item.kind === 'paragraph') {
      prepare(item, `documents.${documentId}.body[${bodyIndex}]`, item.text)
      continue
    }
    for (const [rowIndex, row] of item.rows.entries()) {
      for (const [cellIndex, cell] of row.cells.entries()) {
        prepare(
          cell,
          `documents.${documentId}.tables[${item.tableIndex}].rows[${rowIndex}].cells[${cellIndex}]`,
          cell.text,
        )
      }
    }
  }
  return { media, mediaFiles }
}

function referencedGroupMediaIds(groups) {
  const ids = new Set()
  const visitBlocks = (blocks) => {
    for (const block of blocks || []) {
      if (block.kind === 'figure') ids.add(block.mediaId)
      if (block.kind === 'table') {
        for (const row of block.rows) {
          for (const cell of row.cells) {
            for (const item of cell.content) {
              if (item.kind === 'media_ref') ids.add(item.mediaId)
            }
          }
        }
      }
      if (block.kind === 'framed_columns') {
        for (const column of block.columns) visitBlocks(column.blocks)
      }
    }
  }
  for (const candidate of groups) {
    visitBlocks(candidate.blocks)
    for (const question of candidate.questions) {
      for (const option of question.options) {
        if (option.figure) ids.add(option.figure.mediaId)
      }
    }
  }
  return ids
}

export function nck1DocxProducerSourceDigest(documents, { producerVersion = NCK1_DOCX_MATERIALIZATION_PRODUCER_VERSION } = {}) {
  return digestJson({
    producerVersion,
    documents: documents.map((document) => ({
      documentId: document.documentId,
      sha256: document.sha256,
      byteLength: document.byteLength,
    })),
  })
}

function carrierIssues(issues, codePrefix) {
  return issues.map(({ code, path, message, source }) => ({
    code: code.replace(/^NCK1_DOCX_/u, `${codePrefix}_`),
    path,
    message,
    source,
  }))
}

function legacySourcePresentation({ body, positions, question, issues, profileId, listeningMarker }) {
  const { readingStart, languageStart, writingStart, readingFirst, readingSecond,
    languageFirst, languageSecond, writingFirst, writingSecond } = positions
  const listeningStart = exactPosition(body, listeningMarker, 'sections.listening', issues, question.documentId)
  const short = exactPosition(body, /^第一节/u, 'sections.listening.first', issues,
    question.documentId, [listeningStart + 1, readingStart])
  const long = exactPosition(body, /^第二节/u, 'sections.listening.second', issues,
    question.documentId, [listeningStart + 1, readingStart])
  const indexes = [listeningStart, short, long, readingStart, readingFirst, readingSecond,
    languageStart, languageFirst, languageSecond, writingStart, writingFirst, writingSecond]
  const located = index => ({
    text: body[index]?.text ?? '',
    source: sourceLocator(question.documentId, body[index]?.sourceIndex),
  })
  const headings = profileHeadingSpecs(profileId === 'national-legacy' ? nationalLegacyProfile : undefined).map((spec, index) => {
    const entry = located(indexes[index])
    const text = normalized(entry.text).replace(/\s+/gu, '')
    const total = Number(/满分(\d+(?:\.\d+)?)分/u.exec(text)?.[1])
    const count = /共(\d+)小题/u.exec(text)?.[1]
    const points = /每小题(\d+(?:\.\d+)?)分/u.exec(text)?.[1]
    if (total !== spec.score || (count !== undefined && Number(count) !== spec.count)
      || (points !== undefined && Number(points) !== spec.points)) {
      addIssue(issues, 'NCK1_OCR_PROFILE_SCORE_MISMATCH', spec.instructionId,
        'Source heading disagrees with the explicitly selected profile; retain source text and review the profile', entry.source)
    }
    return { slotId: spec.slotId, instructionId: spec.instructionId, ...entry }
  })
  const directions = [
    ['listening.short-dialogue', short + 1, questionPosition(body, 1, short + 1, long)],
    ['listening.long-form', long + 1, long + 2],
    ['reading.a', readingFirst + 1, readingFirst + 2],
    ['seven-choices', readingSecond + 1, readingSecond + 2],
    ['cloze', languageFirst + 1, languageFirst + 2],
    ['grammar-fill', languageSecond + 1, languageSecond + 2],
  ].map(([slotId, start, end]) => ({ slotId, ...located(start),
    text: body.slice(start, end).map(item => item.text ?? '').filter(Boolean).join('\n') }))
  const preamble = body.slice(0, listeningStart).filter(item => item.text?.trim())
  return { instructions: directions, headings,
    listeningExample: { state: 'not_supplied', source: located(short).source },
    opening: { title: preamble[0]?.text ?? '', notices: preamble.slice(1).map(item => item.text),
      transferNotice: body.slice(listeningStart + 1, short).map(item => item.text ?? '').filter(Boolean).join('\n'),
      source: located(listeningStart).source } }
}

export function errorCorrectionGroup({ paperId, items, answerBody, documentId, answerDocumentId, issues }) {
  const slotId = 'writing.short-error-correction'
  const blocks = contentBlocks(items.filter(item => item.kind !== 'paragraph' || normalized(item.text)), {
    paperId, slotId, documentId, issues, role: 'body', blanks: new Map(),
  })
  const start = answerBody.findIndex(item => /短文改错/u.test(item.text ?? ''))
  const end = answerBody.findIndex((item, index) => index > start && /第二节.*书面表达/u.test(item.text ?? ''))
  const answerItems = answerBody.slice(start + 1, end < 0 ? undefined : end)
  const hasAnswerLabel = answerItems.some(item => (item.text ?? '').split('\n')
    .some(line => /【答案】|\[答案\]|^答案[:：]/u.test(line)))
  const selected = []
  // Unlabelled answer keys follow either a bare 「短文改错：」 line or a section heading such as
  // 「第一节短文改错（共10小题；每小题1分，满分10分）」.
  const answerHeading = line => /^短文改错[:：]\s*$/u.test(line) || /^第[一二三四]节\s*短文改错[（(][^）)]*[）)]\s*$/u.test(line)
  let collecting = !hasAnswerLabel && answerHeading(answerBody[start]?.text?.trim() ?? '')
  for (const item of answerItems) {
    for (let line of (item.text ?? '').split('\n')) {
      if (/^短文改错[:：]\s*$/u.test(line.trim())) { collecting = !hasAnswerLabel; continue }
      if (/【答案】|\[答案\]|^答案[:：]/u.test(line)) { collecting = true; line = line.replace(/^.*?(?:【答案】|\[答案\]|答案[:：])/u, '') }
      if (/【解析】|【详解】|\[解析\]|\[详解\]|^解析[:：]/u.test(line)) collecting = false
      if (!collecting || !line.trim()) continue
      // A printed line may carry several numbered corrections: 「1. but改成and 2. me改成mine」.
      const numbered = [...line.matchAll(/(?:^|\s)(\d{1,2})[.．、]\s*(.+?)(?=\s+\d{1,2}[.．、]|\s*$)/gu)]
      // Split only a run of consecutive numbers whose every piece reads as a correction, so a
      // number inside a correction (「4. 将 2. 改为 second」「3. 1.5改成 2.5 hours」) stays whole.
      const correction = value => /[A-Za-z]/u.test(value) && /→|->|改为|改成|删除|删去|去掉|加/u.test(value)
      const split = !hasAnswerLabel && numbered.length > 1 && line.trim().startsWith(numbered[0][0].trim())
        && numbered.every((match, i) => Number(match[1]) === Number(numbered[0][1]) + i && correction(match[2]))
      const entries = split
        ? numbered.map(match => [match[1], match[2]])
        : [/^\s*(?:(\d+)[.．、]\s*)?(.+?)\s*$/u.exec(line)].filter(Boolean).map(match => [match[1], match[2]])
      for (const [number, value] of entries) {
        if (hasAnswerLabel || correction(value)) selected.push({
          sourceNumber: number ? Number(number) : null, value,
          authority: sourceLocator(answerDocumentId, item.sourceIndex) })
      }
    }
  }
  if (selected.length !== 10) addIssue(issues, 'NCK1_OCR_ERROR_CORRECTION_ANSWERS_INCOMPLETE',
    'answers.error-correction', `Expected ten literal official corrections, found ${selected.length}`, sourceRef(answerDocumentId))
  const questions = selected.map((answer, index) => ({
    questionId: `question:${paperId}:error-correction:${index + 1}`,
    sourceNumber: answer.sourceNumber, canonicalNumber: answer.sourceNumber,
    stem: '', options: [], blankId: null, prompt: null,
    source: blocks[0]?.source ?? sourceLocator(documentId, items[0]?.sourceIndex),
  }))
  return { group: group(paperId, slotId, 'error-correction', blocks, questions, [], null),
    answers: selected.map((answer, index) => ({ questionId: questions[index].questionId,
      canonicalNumber: answer.sourceNumber, value: answer.value, authority: answer.authority })) }
}

export function produceNck1MaterializationFromStructures({
  paperId,
  documents,
  question,
  answer,
  coverage,
  questionStructure,
  answerStructure,
  issues,
  sourceVisuals = [],
  codePrefix,
  producerVersion,
  reviewSchemaVersion,
  sourceDigest,
  mediaInventory = [],
  mediaFiles = [],
  listeningSource = null,
  recordingTranscript = null,
  writingRoleDeclarations = null,
  profileId = 'nck1',
}) {
  const national = profileId === 'national-legacy'
  const legacy = profileId !== 'nck1'
  const specs = legacy ? materializationSlotSpecs(profileId) : null
  const range = (id, slots = specs) => { const slot = slots.find(slot => slot[0] === id); return { from: slot[2], to: slot[3] } }
  const answerRange = legacy ? { first: Math.min(...specs.filter(slot => slot[2] !== null).map(slot => slot[2])),
    last: Math.max(...specs.filter(slot => slot[3] !== null).map(slot => slot[3])),
    lastChoice: range('grammar-fill').from - 1 } : undefined
  const body = questionStructure.body
  const answerBody = answerStructure.body
  if (answerBody.some(item => item.kind === 'table' && item.rows?.some(row =>
    row.cells?.some(cell => cell.columnSpan !== 1 || cell.verticalMerge != null || (cell.rowSpan ?? 1) !== 1)))) {
    addIssue(issues, 'NCK1_DOCX_ANSWER_TABLE_REVIEW_REQUIRED', 'documents.official_answers',
      '评分/答案表暂不支持合并单元格，请拆成普通表或按图片处理', sourceRef(answer?.documentId))
  }
  const sectionMarkers = {
    reading: national ? /^(?:第[一二三四]部分\s*)?阅读(?:理解|(?=\s*(?:[（(]|$)))/u : /^第二部分\s*阅读/u,
    language: national ? /^(?:第[一二三四]部分\s*)?语言(?:知识)?运用/u : /^第三部分\s*语言(?:知识)?运用/u,
    writing: national ? /^(?:(?:第[一二三四]部分|[一二三四][、.．])\s*)?写作\s*(?:[（(][^()（）\r\n]*\d\s*分[)）])?$/u : /^第四部分\s*写作/u,
    listening: national ? /^(?:第一部分\s*听力|听力部分)/u : /^第一部分\s*听力/u,
  }
  const sectionPosition = (key, title) => {
    const strict = sectionMarkers[key]
    const pattern = profileId === 'nck1' && !body.some(item =>
      item.kind === 'paragraph' && strict.test(normalized(item.text)))
      ? new RegExp(`^(?:(?:第[一二三四]部分|[一二三四][、.．])\\s*)?${title}\\s*(?:[（(][^()（）\\r\\n]*\\d\\s*分[)）])?$`, 'u')
      : strict
    return exactPosition(body, pattern, `sections.${key}`, issues, question?.documentId)
  }
  let readingStart = sectionPosition('reading', '阅读(?:理解)?')
  let languageStart = sectionPosition('language', '语言(?:知识)?运用')
  let writingStart = sectionPosition('writing', '写作')
  if (national && [readingStart, languageStart, writingStart].every(position => position !== null)
    && !(readingStart < languageStart && languageStart < writingStart)) {
    addIssue(issues, 'NCK1_DOCX_SECTION_AMBIGUOUS', 'sections',
      'National legacy sections must follow reading, language, writing order', sourceRef(question?.documentId))
    readingStart = languageStart = writingStart = null
  }
  const readingFirst = readingStart === null || languageStart === null ? null : exactPosition(
    body, /^第一节/u, 'sections.reading.first', issues, question?.documentId,
    [readingStart + 1, languageStart],
  )
  const readingSecond = readingStart === null || languageStart === null ? null : exactPosition(
    body, /^第二节/u, 'sections.reading.second', issues, question?.documentId,
    [readingStart + 1, languageStart],
  )
  const languageFirst = languageStart === null || writingStart === null ? null : exactPosition(
    body, /^第一节/u, 'sections.language.first', issues, question?.documentId,
    [languageStart + 1, writingStart],
  )
  const languageSecond = languageStart === null || writingStart === null ? null : exactPosition(
    body, /^第二节/u, 'sections.language.second', issues, question?.documentId,
    [languageStart + 1, writingStart],
  )
  const writingFirst = writingStart === null ? null : exactPosition(
    body, /^第一节/u, 'sections.writing.first', issues, question?.documentId,
    [writingStart + 1, body.length],
  )
  const writingSecond = writingStart === null ? null : exactPosition(
    body, /^第二节/u, 'sections.writing.second', issues, question?.documentId,
    [writingStart + 1, body.length],
  )
  const writtenCount = national ? 50 : 45
  const writtenNumberOffset = legacy && readingFirst !== null && readingSecond !== null
    && questionPositions(body, 1, readingFirst + 1, readingSecond).length === 1 ? 20 : 0
  const sourceSpecs = writtenNumberOffset
    ? specs.map(([slotId, family, from, to]) => [slotId, family,
        from === null ? null : from - writtenNumberOffset,
        to === null ? null : to - writtenNumberOffset])
    : specs
  const officialWritingSamples = national ? { application: null, continuation: null } : parseOfficialWritingSamples(
    answerBody,
    answer?.documentId,
    issues,
    writingRoleDeclarations,
  )
  let correction = null
  let groups = []
  if (question && answer && coverage
    && [readingFirst, readingSecond, languageFirst, languageSecond, writingFirst, writingSecond]
    .every((position) => position !== null)) {
    groups = readingGroups({
      paperId, body, firstStart: readingFirst, secondStart: readingSecond,
      ...(legacy ? { specs: sourceSpecs.filter(slot => slot[1] === 'reading'), flexible: profileId === 'zhejiang-legacy' } : {}),
      documentId: question.documentId, issues,
    })
    groups.push(sevenChoices({
      paperId, body, start: readingSecond, end: languageStart,
      ...(legacy ? range('seven-choices', sourceSpecs) : {}),
      documentId: question.documentId, issues,
    }))
    groups.push(clozeGroup({
      paperId, body, start: languageFirst, end: languageSecond,
      ...(legacy ? range('cloze', sourceSpecs) : {}),
      documentId: question.documentId, issues,
    }))
    groups.push(blankGroup({
      paperId, slotId: 'grammar-fill', family: 'grammar-fill',
      items: body.slice(languageSecond + 2, writingStart),
      ...(legacy ? range('grammar-fill', sourceSpecs) : { from: 56, to: 65 }),
      documentId: question.documentId, issues,
    }))
    if (writtenNumberOffset) {
      const writtenQuestions = groups.flatMap(group => group.questions)
      if (writtenQuestions.length !== writtenCount || writtenQuestions.some((question, index) =>
        question.canonicalNumber !== index + 1 || question.sourceNumber !== index + 1)) {
        addIssue(issues, 'NCK1_DOCX_SOURCE_NUMBER_MISMATCH', 'groups',
          `Legacy written renumbering requires all source Questions 1-${writtenCount} exactly in order`, sourceRef(question.documentId))
      } else {
        const blankIds = new Map()
        for (const question of writtenQuestions) {
          question.canonicalNumber += writtenNumberOffset
          question.questionId = `question:${paperId}:${question.canonicalNumber}`
          if (question.blankId !== null) {
            const blankId = `blank:${paperId}:${question.canonicalNumber}`
            blankIds.set(question.blankId, blankId)
            question.blankId = blankId
          }
        }
        const rebindBlanks = node => {
          if (!node || typeof node !== 'object') return
          if (node.kind === 'blank_ref' && blankIds.has(node.blankId)) node.blankId = blankIds.get(node.blankId)
          else for (const value of Object.values(node)) rebindBlanks(value)
        }
        for (const group of groups) rebindBlanks(group.blocks)
      }
    }
    if (national) {
      correction = errorCorrectionGroup({ paperId, items: body.slice(writingFirst + 1, writingSecond),
        answerBody, documentId: question.documentId, answerDocumentId: answer.documentId, issues })
      groups.push(correction.group)
      const writing = writingGroup({ paperId, slotId: 'writing.application', family: 'application-writing',
        items: body.slice(writingSecond + 1), documentId: question.documentId, officialModelAnswer: null, issues })
      if (writing.writingTask?.wordCountTarget !== 100) addIssue(issues, 'NCK1_OCR_PROFILE_WORD_COUNT_MISMATCH',
        'writing.application', 'National legacy source must declare 100 words', sourceRef(question.documentId))
      groups.push(writing)
    } else {
    groups.push(writingGroup({
      paperId, slotId: 'writing.application', family: 'application-writing',
      items: body.slice(writingFirst + 1, writingSecond),
      documentId: question.documentId,
      officialModelAnswer: officialWritingSamples.application,
      issues,
    }))
    groups.push(writingGroup({
      paperId, slotId: 'writing.continuation', family: 'continuation-writing',
      items: body.slice(writingSecond + 1),
      documentId: question.documentId,
      officialModelAnswer: officialWritingSamples.continuation,
      issues,
    }))
    }
  }
  let answerMap
  let listeningAnswerMap
  const sectioned = legacy ? sectionedOfficialAnswers(answerBody, answer?.documentId, issues, sectionMarkers, specs) : null
  if (sectioned) {
    answerMap = sectioned.answers
    listeningAnswerMap = sectioned.listening
  } else if (writtenNumberOffset) {
    const answerReadingStart = exactPosition(answerBody, sectionMarkers.reading,
      'answers.sections.reading', issues, answer?.documentId)
    const answerWritingStart = exactPosition(answerBody, sectionMarkers.writing,
      'answers.sections.writing', issues, answer?.documentId)
    const answerListeningStart = answerReadingStart === null ? null : exactPosition(
      answerBody, sectionMarkers.listening, 'answers.sections.listening', issues, answer?.documentId,
      [0, answerReadingStart],
    )
    const writtenAnswerBody = answerReadingStart !== null && answerWritingStart !== null
      && answerReadingStart < answerWritingStart
      ? answerBody.slice(answerReadingStart + 1, answerWritingStart) : []
    if (answerReadingStart !== null && answerWritingStart !== null && answerReadingStart >= answerWritingStart) {
      addIssue(issues, 'NCK1_DOCX_SECTION_AMBIGUOUS', 'answers.sections.writing',
        'The official written answer section must run from Part Two reading to Part Four writing',
        sourceRef(answer?.documentId))
    }
    const sourceAnswerRange = { first: answerRange.first - writtenNumberOffset,
      last: answerRange.last - writtenNumberOffset, lastChoice: answerRange.lastChoice - writtenNumberOffset }
    answerMap = new Map([...parseOfficialAnswers(writtenAnswerBody, answer?.documentId, issues, sourceAnswerRange)]
      .map(([number, answer]) => [number + writtenNumberOffset, answer]))
    listeningAnswerMap = parseOfficialAnswers(
      answerListeningStart !== null && answerReadingStart !== null
        ? answerBody.slice(answerListeningStart + 1, answerReadingStart) : [],
      answer?.documentId, issues, { first: 1, last: 20, lastChoice: 20 },
    )
  } else {
    answerMap = parseOfficialAnswers(answerBody, answer?.documentId, issues, answerRange)
    listeningAnswerMap = answerMap
  }
  const answers = activeAnswers(paperId, answerMap, issues, answer?.documentId, answerRange)
  if (correction) answers.push(...correction.answers)
  const tables = groups.flatMap((candidate) => candidate.blocks.filter((block) => block.kind === 'table'))
  if (
    tables.some((table) => table.source.kind !== 'page_region')
    && coverage?.pageCount !== 1
  ) {
    addIssue(issues, 'NCK1_DOCX_TABLE_PAGE_REVIEW_REQUIRED', 'sourceCoverage.visuals',
      'Semantic table page locations require Agent confirmation for multi-page renditions',
      sourceRef(coverage.documentId))
  }
  const referencedMediaIds = referencedGroupMediaIds(groups)
  for (const item of mediaInventory) {
    if (referencedMediaIds.has(item.mediaId)) continue
    addIssue(
      issues,
      'NCK1_DOCX_MEDIA_ASSOCIATION_AMBIGUOUS',
      `media.${item.mediaId}`,
      'A DOCX image was captured but could not be associated with one Canonical question group',
      sourceRef(item.extraction.documentId),
    )
  }
  const selectedMedia = mediaInventory.filter((item) => referencedMediaIds.has(item.mediaId))
  const selectedMediaFiles = mediaFiles.filter((item) => referencedMediaIds.has(item.mediaId))
  const sourceCoverage = {
    documentId: coverage?.documentId || 'unresolved-question-rendition',
    reviewedPages: coverage
      ? Array.from({ length: coverage.pageCount }, (_, index) => index + 1)
      : [],
    visuals: [
      ...tables.map((table, index) => {
        const visual = {
          visualId: `visual:${paperId}:table-${index + 1}`,
          page: table.source.kind === 'page_region' ? table.source.page : 1,
          disposition: 'semantic_table',
          targetId: table.blockId,
        }
        if (table.source.kind === 'page_region') {
          visual.region = structuredClone(table.source.region)
        }
        return visual
      }),
      ...sourceVisuals.map((visual) => structuredClone(visual)),
      ...(coverage?.pageCount === 1
        ? selectedMedia.filter(item => !sourceVisuals.some(visual => visual.targetId === item.mediaId)).map((item, index) => ({
            visualId: `visual:${paperId}:media-${index + 1}`,
            page: 1,
            disposition: 'content_media',
            targetId: item.mediaId,
          }))
        : []),
    ],
  }
  const listeningResult = !question || !answer || readingStart === null
    ? {
        materialization: {
          state: 'not_supplied',
          evidence: { kind: 'question_source_reviewed_no_listening_content', documentId: sourceCoverage.documentId },
        },
        partition: {
          disposition: 'listening_source_boundary_not_evaluated',
          heading: null,
          precedingContentBoundary: null,
          openingPreamble: [],
          segments: [],
          trailingItems: [],
        },
      }
    : listeningMaterialization({
        paperId, questionBody: body, readingStart, answerBody, answerMap: listeningAnswerMap,
        questionDocumentId: question.documentId, answerDocumentId: answer.documentId,
        coverageDocumentId: sourceCoverage.documentId, issues,
        listeningSource, recordingTranscript, listeningMarker: sectionMarkers.listening,
      })
  const listening = listeningResult.materialization
  // Writing samples are optional. Keep their source/reason in
  // review, outside the blocking materialization/admission issue channel.
  const notes = carrierIssues(issues.filter(issue =>
    issue.code === 'NCK1_ANSWER_WRITING_SAMPLE_BOUNDARY_AMBIGUOUS'), codePrefix).map(issue => ({
    ...issue,
    message: `Writing ${Object.keys(officialWritingSamples).filter(task => officialWritingSamples[task] === null).join('/')} officialModelAnswer left empty: ${issue.message}`,
  }))
  for (let index = issues.length - 1; index >= 0; index--) {
    if (issues[index].code === 'NCK1_ANSWER_WRITING_SAMPLE_BOUNDARY_AMBIGUOUS') issues.splice(index, 1)
  }
  const materialization = {
    schemaVersion: national ? 'nck1-source-materialization-v15' : legacy ? 'nck1-source-materialization-v14' : groups.some(group => group.questions.some(question => question.options.some(option => option.figure)))
      ? 'nck1-source-materialization-v3'
      : selectedMedia.length > 0
      ? 'nck1-source-materialization-v2'
      : 'nck1-source-materialization-v1',
    paperId,
    profileId,
    documents: documents.map(documentRecord),
    groups,
    answers,
    media: selectedMedia,
    sourceCoverage,
    listening,
    issues: carrierIssues(issues, codePrefix),
  }
  if (!legacy && listeningSource?.vocabularyNoteDecision) {
    materialization.schemaVersion = 'nck1-source-materialization-v16'
    materialization.listeningSourceDecision = listeningSource.vocabularyNoteDecision
  }
  if (legacy && groups.length) {
    materialization.sourcePresentation = legacySourcePresentation({ body, positions: { readingStart, languageStart, writingStart,
      readingFirst, readingSecond, languageFirst, languageSecond, writingFirst, writingSecond },
      question, issues, profileId, listeningMarker: sectionMarkers.listening })
    {
      const writtenQuestions = groups.filter(group => group.family !== 'error-correction').flatMap(group => group.questions)
      if (writtenQuestions.length !== writtenCount || writtenQuestions.some((question, index) =>
        question.canonicalNumber !== index + 21 || question.sourceNumber !== question.canonicalNumber - writtenNumberOffset)) {
        addIssue(issues, `${codePrefix}_SOURCE_NUMBER_MISMATCH`, 'groups',
          `Legacy written Questions must map source 1-${writtenCount} to 21-${writtenCount + 20}, or retain source 21-${writtenCount + 20} throughout`,
          sourceRef(question.documentId))
      }
    }
    for (const group of groups) for (const question of group.questions) {
      if (group.family === 'error-correction' && question.sourceNumber !== question.canonicalNumber) {
        addIssue(issues, `${codePrefix}_SOURCE_NUMBER_MISMATCH`,
          `questions.${question.canonicalNumber}`, 'Legacy source numbering must be retained exactly', question.source)
      }
    }
  }
  if (issues.length === 0) {
    for (const invalid of validateNck1SourceMaterialization(materialization)) {
      addIssue(issues, `${codePrefix}_${invalid.code}`, invalid.path, invalid.message)
    }
    materialization.issues = carrierIssues(issues, codePrefix)
  }
  if (national) materialization.issues = carrierIssues(issues, codePrefix)
  const listeningSourcePartition = {
    schemaVersion: 'nck1-listening-source-partition-v1',
    paperId,
    producerVersion,
    producerSourceDigest: sourceDigest,
    sourceDocuments: documents.map((document) => ({
      documentId: document.documentId,
      role: document.role,
      sha256: document.sha256,
      byteLength: document.byteLength,
    })),
    ...listeningResult.partition,
    originalMaterializationOutputDigest: sha256(
      new TextEncoder().encode(`${JSON.stringify(materialization, null, 2)}\n`),
    ),
  }
  const required = carrierIssues(issues, codePrefix)
  return {
    disposition: issues.length === 0 ? 'ready_for_verification' : 'needs_agent_review',
    materialization,
    mediaFiles: selectedMediaFiles,
    review: {
      schemaVersion: reviewSchemaVersion,
      paperId,
      producerVersion,
      sourceDigest,
      required,
      notes,
      listeningSourcePartition,
      agentTasks: [
        ...SLOT_SPECS.map(([slotId]) => ({
          kind: 'reading_source_roles', slotId, parallelizableRead: true,
        })),
        { kind: 'writing_analysis', slotId: 'writing.application', parallelizableRead: true },
        { kind: 'writing_analysis', slotId: 'writing.continuation', parallelizableRead: true },
      ],
      singleWriter: {
        paperId,
        policy: 'one_import_writer_per_paper',
        parallelReadAllowed: [...SLOT_SPECS.map(([slotId]) => slotId), 'writing.application', 'writing.continuation'],
      },
    },
  }
}

export function produceNck1DocxMaterialization({ paperId, documents }) {
  if (!/^paper-[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(paperId || '')) {
    throw new TypeError('NCK1 DOCX materialization requires one valid paperId')
  }
  if (!Array.isArray(documents)) throw new TypeError('NCK1 DOCX materialization requires captured documents')
  const issues = []
  for (const document of documents) {
    if (!(document.bytes instanceof Uint8Array)) {
      addIssue(issues, 'NCK1_DOCX_SOURCE_BYTES_MISSING', `documents.${document.documentId}`,
        'Captured source bytes are unavailable', sourceRef(document.documentId))
      continue
    }
    if (sha256(document.bytes) !== document.sha256 || document.bytes.byteLength !== document.byteLength) {
      addIssue(issues, 'NCK1_DOCX_SOURCE_DIGEST_MISMATCH', `documents.${document.documentId}`,
        'Source bytes no longer match immutable Source Capture', sourceRef(document.documentId))
    }
  }
  const questionDocs = documents.filter((document) =>
    document.role === 'question_source' && document.mediaType === DOCX)
  const answerDocs = documents.filter((document) =>
    document.role === 'official_answers' && document.mediaType === DOCX)
  const combinedDocs = documents.filter((document) =>
    document.role === 'question_and_answers' && document.mediaType === DOCX)
  const separateSourceSet = questionDocs.length === 1
    && answerDocs.length === 1
    && combinedDocs.length === 0
  const combinedSourceSet = questionDocs.length === 0
    && answerDocs.length === 0
    && combinedDocs.length === 1
  const question = separateSourceSet ? questionDocs[0] : combinedDocs[0]
  const answer = separateSourceSet ? answerDocs[0] : combinedDocs[0]
  const rendition = documents.find((document) =>
    document.mediaType === 'application/pdf'
    && document.documentId === question?.renditionDocumentId
    && document.renditionOf === question?.documentId)
  if ((!separateSourceSet && !combinedSourceSet) || !rendition) {
    addIssue(issues, 'NCK1_DOCX_SOURCE_SET_AMBIGUOUS', 'documents',
      'Producer requires either one question DOCX plus one official-answer DOCX, or one combined DOCX, with the question-bearing PDF rendition')
  }
  let questionStructure = { body: [], unsupportedParagraphCount: 0, tables: [] }
  let answerStructure = { body: [], unsupportedParagraphCount: 0, tables: [] }
  try {
    if (question) questionStructure = extractDocxDocumentStructure(question.bytes)
    if (question && answer === question) {
      const split = splitNck1CombinedSourceStructure(
        questionStructure,
        question?.documentId,
        issues,
      )
      questionStructure = split.questionStructure
      answerStructure = split.answerStructure
    } else if (answer) {
      answerStructure = extractDocxDocumentStructure(answer.bytes)
    }
  } catch (error) {
    addIssue(issues, 'NCK1_DOCX_STRUCTURE_UNREADABLE', 'documents',
      error.message, null)
  }
  if (questionStructure.unsupportedParagraphCount || answerStructure.unsupportedParagraphCount) {
    addIssue(issues, 'NCK1_DOCX_CONTAINER_UNSUPPORTED', 'documents',
      'DOCX contains paragraphs outside supported body paragraph/table containers')
  }
  if (answerStructure.tables.length > 0) {
    addIssue(issues, 'NCK1_DOCX_ANSWER_TABLE_REVIEW_REQUIRED', 'documents.official_answers',
      'Official answers in DOCX tables require Agent confirmation', sourceRef(answer?.documentId))
  }
  const preparedMedia = question
    ? prepareDocxEmbeddedMedia({
        paperId,
        structure: questionStructure,
        documentId: question.documentId,
        issues,
      })
    : { media: [], mediaFiles: [] }
  return produceNck1MaterializationFromStructures({
    paperId,
    documents,
    question,
    answer,
    coverage: rendition,
    questionStructure,
    answerStructure,
    issues,
    codePrefix: 'NCK1_DOCX',
    producerVersion: NCK1_DOCX_MATERIALIZATION_PRODUCER_VERSION,
    reviewSchemaVersion: 'nck1-docx-materialization-review-v1',
    sourceDigest: nck1DocxProducerSourceDigest(documents),
    mediaInventory: preparedMedia.media,
    mediaFiles: preparedMedia.mediaFiles,
    recordingTranscript: documents.find(document => document.documentId === RECORDING_TRANSCRIPT_ID
      && document.role === 'unofficial_listening'),
  })
}
