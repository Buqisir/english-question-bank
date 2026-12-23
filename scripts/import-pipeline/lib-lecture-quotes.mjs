// The one place that knows where a lecture quotes the passage (BUB-637). A repair gives the paragraph,
// its old text and its new text; every quote of the edited words follows, and what cannot follow exactly
// is named with its question, field and words, never guessed. Used by the text repair (carryLectureQuotes),
// the paragraph join (moveRange, paragraphMention) and the answer correction (carryCompletedText).
//
// A new lecture field that copies passage words belongs in QUESTION_QUOTES or GROUP_QUOTES below.
// Two kinds of position live side by side: annotation ranges count code points, everything found by
// its words here is a JavaScript string index.

import { answerCompletedSentence } from '../../server/paper-import-ai/analyzerProviderShell.mjs'
import { CONTINUATION_ANALYSIS_V3, essayStarter } from '../../shared/writing/continuationAnalysisV3.mjs'

/**
 * path   `[]` walks an array, `{}` the values of an object; the last step is the quoted string.
 * para   keys beside the quote that name its paragraph; without one the whole group is searched.
 * inside fields beside the quote that copy a part of it.
 * unless the longer field beside the quote that already carries it (see inside).
 * prose  the sentence (beside the quote, or beside its list) that must repeat the quote word for word.
 * side   the key beside the quote that says 'option' when the words come from an option.
 * soft   no submission check reads the field: a quote that cannot follow is listed and does not stop.
 * shared the words may come from an option as well: standing there too, they name no single place.
 * parts  several quotes in one string, set apart by " / ".
 * starters  the words may come from a printed paragraph starter as well as from the passage.
 */
export const QUESTION_QUOTES = [
  // Reading (analyzeReading.mjs, readingLocate.mjs)
  { path: 'optionAnalysis[].evidence[].quote', para: ['paragraphId', 'targetParagraphId'], inside: ['anchor'] },
  { path: 'optionAnalysis[].trapEvidence[].quote', para: ['paragraphId', 'targetParagraphId'], inside: ['anchor'] },
  { path: 'optionAnalysis[].trap.sourceQuote', para: ['paragraphId', 'targetParagraphId'], inside: ['sourceHighlight', 'sourceEntity', 'sourceText'] },
  { path: 'optionAnalysis[].trap.sourceText', para: ['paragraphId', 'targetParagraphId'], unless: 'sourceQuote', inside: ['sourceHighlight', 'sourceEntity'], soft: true },
  { path: 'optionAnalysis[].trap.sourceHighlight', para: ['paragraphId', 'targetParagraphId'], unless: 'sourceText', soft: true },
  { path: 'optionAnalysis[].trap.sourceEntity', para: ['paragraphId', 'targetParagraphId'], unless: 'sourceText', soft: true },
  { path: 'locationParaphrases[].targetText', para: ['targetParagraphId', 'paragraphId'], inside: ['targetCue'] },
  // Seven choices (analyzeSevenChoices.mjs, sevenChoicesTeaching.mjs)
  { path: 'contextEvidence.beforeQuote', para: ['paragraphId'] },
  { path: 'contextEvidence.afterQuote', para: ['paragraphId'] },
  { path: 'contextEvidence.headingAnchor', soft: true },
  { path: 'mechanismSignals[].signalText', side: 'signalSide' },
  { path: 'mechanismSignals[].targetText', soft: true, parts: true },
  { path: 'topicClues[]', soft: true },
  { path: 'optionFit.matchedClues[].contextSide', soft: true, parts: true },
  { path: 'lock[]', shared: true },
  { path: 'distractors[].quotes[]', prose: 'text', shared: true },
  // Seven choices and cloze (clozeMainLine.mjs)
  { path: 'find.quotes[]', prose: 'text', shared: true },
  { path: 'distractorGlosses[].quote', prose: 'meaning' },
  // Cloze and grammar fill (analyzeCloze.mjs, analyzeGrammarFill.mjs)
  { path: 'evidence[].signalText', side: 'signalSide' },
  { path: 'evidence[].targetText', soft: true, parts: true },
]
export const GROUP_QUOTES = [
  { path: 'mainLine.theme.quote', prose: 'text' },
  { path: 'extraOptions{}.quotes[]', prose: 'text', shared: true },
  { path: 'discourseStructure.units[].heading', soft: true },
]
// Continuation writing: V3 fields (continuationAnalysisV3.mjs). V1 and V2 name the source of each excerpt
// instead (analyzeNarrativeContinuation.mjs) and are found by that.
export const CONTINUATION_QUOTES = [
  { path: 'reading.sourceLinks[].sourceQuote', starters: true },
  { path: 'reading.questions[].evidence[]' },
  { path: 'reading.characters[].lines[].evidence' },
  { path: 'taskCard.paragraphs[].bridgeQuote', starters: true },
]

const points = text => Array.from(text)
const escapeRegExp = text => text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')

// --- positions ------------------------------------------------------------------------------------

// One edited region in code points: old [start, oldEnd) becomes new [start, newEnd).
export function codePointRegion(oldText, newText) {
  const a = points(oldText)
  const b = points(newText)
  let start = 0
  while (start < a.length && start < b.length && a[start] === b[start]) start++
  let tail = 0
  while (tail < a.length - start && tail < b.length - start && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++
  return { start, oldEnd: a.length - tail, newEnd: b.length - tail }
}

const letter = character => character !== undefined && /[\p{L}\p{N}]/u.test(character)

// Where [from, to) lies after the edit. Text that wholly contains the edit grows or shrinks with it;
// text that cuts into it cannot be carried exactly (null). With the new text (`now`, by position), a range
// that ended with a word still ends with it when the word itself grew (head → heads).
export function moveRange({ start, oldEnd, newEnd }, from, to, now = null) {
  const delta = newEnd - oldEnd
  if (to <= start) {
    if (now && to === start && letter(now[start - 1]) && !letter(now[newEnd])) while (to < newEnd && letter(now[to])) to += 1
    return [from, to]
  }
  if (from >= oldEnd) {
    let first = from + delta
    if (now && from === oldEnd && letter(now[newEnd]) && !letter(now[start - 1])) while (first > start && letter(now[first - 1])) first -= 1
    return [first, to + delta]
  }
  return from > start || to < oldEnd ? null : [from, to + delta]
}

export function remapRange(range, region, newText) {
  const now = points(newText)
  const moved = moveRange(region, range.start, range.end, now)
  if (!moved) return null
  const [start, end] = moved
  if (start === range.start && end === range.end && range.end <= region.start) return range
  const kept = range.start >= region.oldEnd && end - start === range.end - range.start
  return { ...range, start, end, quote: kept ? range.quote : now.slice(start, end).join('') }
}

// Finds the edited region of a paragraph inside another text that quotes it (a completed text
// with filled blanks, a long sentence). The context never crosses a blank marker.
export function locateRegion(oldParagraph, region, carrier, context = 24) {
  const a = points(oldParagraph)
  const fullLeft = a.slice(Math.max(0, region.start - context), region.start).join('')
  const fullRight = a.slice(region.oldEnd, region.oldEnd + context).join('')
  const leftAll = fullLeft.slice(fullLeft.lastIndexOf('_') + 1)
  const rightAll = fullRight.slice(0, fullRight.indexOf('_') === -1 ? fullRight.length : fullRight.indexOf('_'))
  const middle = a.slice(region.start, region.oldEnd).join('')
  // Widest context first; a side shrinks when the carrier words it differently (filled blanks,
  // dropped hints). The match must stay unique and keep at least six characters of context.
  const sizes = [24, 16, 10, 6, 3, 0]
  for (const leftSize of sizes) {
    for (const rightSize of sizes) {
      const left = leftSize ? points(leftAll).slice(-leftSize).join('') : ''
      const right = points(rightAll).slice(0, rightSize).join('')
      if (points(left).length + points(right).length < 6) continue
      const needle = left + middle + right
      const at = carrier.indexOf(needle)
      if (at === -1 || carrier.indexOf(needle, at + 1) !== -1) continue
      const start = points(carrier.slice(0, at + left.length)).length
      return { start, oldEnd: start + points(middle).length }
    }
  }
  return null
}

function spliceRegion(text, located, replacement) {
  const p = points(text)
  return [...p.slice(0, located.start), ...points(replacement), ...p.slice(located.oldEnd)].join('')
}

// The text with its blanks filled in, exactly as the submission check fills them; null when it cannot be.
function filledIn(text, questions) {
  if (!questions) return null
  try { return answerCompletedSentence(text, questions) } catch { return null }
}

// The edit of one filled-in text: { located, replacement }, null when its place is not certain. A text filled
// in as the check does it is filled in again: beside a blank a mark can also add or drop a space there.
function filledEdit(oldText, located, replacement, before, after) {
  const known = before === oldText && after !== null
  if (!known) return located && { located, replacement }
  if (located && spliceRegion(oldText, located, replacement) === after) return { located, replacement }
  const { start, oldEnd, newEnd } = codePointRegion(oldText, after)
  return { located: { start, oldEnd }, replacement: points(after).slice(start, newEnd).join('') }
}

// A paragraph named inside prose: [[id]] or [[id|words copied from it]].
export const paragraphMention = paragraphId => new RegExp(`\\[\\[${escapeRegExp(paragraphId)}(?=[\\]|])`, 'gu')

// --- quotes found by their words --------------------------------------------------------------------

// The submission checks read straight and curly quotes, and any run of blanks, as the same.
function placesOf(text, quote) {
  const found = []
  for (let at = text.indexOf(quote); at >= 0; at = text.indexOf(quote, at + 1)) found.push([at, at + quote.length])
  if (found.length) return { places: found, exact: true }
  const pattern = escapeRegExp(quote).replace(/['‘’]/gu, "['‘’]").replace(/["“”]/gu, '["“”]').replace(/\s+/gu, '\\s+')
  return { places: [...text.matchAll(new RegExp(pattern, 'gu'))].map(match => [match.index, match.index + match[0].length]), exact: false }
}

// One text the lecture quotes, before and after the edit, with the region as string indexes.
function carrier(oldText, newText, { start, oldEnd, newEnd }) {
  const index = (text, count) => points(text).slice(0, count).join('').length
  return { oldText, newText, region: { start: index(oldText, start), oldEnd: index(oldText, oldEnd), newEnd: index(newText, newEnd) } }
}

/**
 * What one quote becomes in one text: null when the text does not hold it or the edit is elsewhere,
 * { quote, printed } when it follows (printed: the old words as the text has them), { problem, stale } when it cannot. `stale`: the old words are gone from the text.
 */
function followIn({ oldText, newText, region }, quote, elsewhere = 0) {
  const { places, exact } = placesOf(oldText, quote)
  const move = ([from, to]) => moveRange(region, from, to, newText)
  const touched = places.filter(place => { const moved = move(place); return !moved || newText.slice(...moved) !== oldText.slice(...place) })
  if (!touched.length) return null
  const left = placesOf(newText, quote)
  // Written with other quote marks or blanks than the passage, and still read as the same words.
  if (!exact && left.places.length) return null
  if (places.length + elsewhere > 1) return { problem: '原文里不止一处，不知道引的是哪一处', stale: left.places.length + elsewhere === 0 || (exact && !left.exact && elsewhere === 0) }
  const moved = move(touched[0])
  if (!moved) return { problem: '只有一端落在改动里', stale: true }
  const next = newText.slice(...moved)
  // A quote never starts or ends with the blank an edit left there.
  return { quote: /^\s|\s$/u.test(quote) ? next : next.trim(), printed: oldText.slice(...touched[0]) }
}

// "words / more words": every quoted part follows by itself.
function followParts(quote, follow) {
  const parts = quote.split(/(\s+\/\s+)/u)
  if (parts.length === 1) return null
  const results = parts.map((words, index) => (index % 2 || !words.trim() ? null : follow(words)))
  const problem = results.find(result => result?.problem)
  if (problem || !results.some(Boolean)) return problem ?? null
  return { quote: parts.map((words, index) => results[index]?.quote ?? words).join('') }
}

const filled = value => typeof value === 'string' && value.trim() !== ''

function* walk(value, steps, where, up) {
  if (value === null || value === undefined) return
  const [step, ...rest] = steps
  const match = /^([^[{]+)(\[\]|\{\})?$/u.exec(step)
  const [, key, many] = match
  const child = value[key]
  if (!many) {
    if (rest.length) yield* walk(child, rest, `${where}/${key}`, value)
    else if (filled(child)) yield { holder: value, key, owner: value, where: `${where}/${key}` }
    return
  }
  if (!child || typeof child !== 'object') return
  for (const [index, entry] of Object.entries(child)) {
    if (rest.length) yield* walk(entry, rest, `${where}/${key}/${index}`, child)
    else if (filled(entry)) yield { holder: child, key: index, owner: value, where: `${where}/${key}/${index}` }
  }
}

const questionNo = (id, item) => String(item?.blankNo ?? /(\d+)$/u.exec(id)?.[1] ?? id)

/** Every quote field of one lecture: { holder, key, owner, field, label, where }. */
export function* lectureQuotes(document) {
  for (const collection of ['questions', 'blanks']) {
    for (const [id, item] of Object.entries(document?.[collection] ?? {})) {
      for (const field of QUESTION_QUOTES) {
        for (const found of walk(item, field.path.split('.'), '')) {
          yield { ...found, field, item, questionId: id, label: `第 ${Number(questionNo(id, item)) || questionNo(id, item)} 题 ${field.path}`, where: `/${collection}/${id}${found.where}` }
        }
      }
    }
  }
  for (const [id, group] of Object.entries(document?.groups ?? {})) {
    for (const field of GROUP_QUOTES) {
      for (const found of walk(group, field.path.split('.'), '')) yield { ...found, field, groupId: id, label: `题组 ${field.path}`, where: `/groups/${id}${found.where}` }
    }
  }
  const writings = [document, ...Object.values(document?.groups ?? {}).map(group => group?.writing)]
  for (const writing of writings) {
    const analysis = writing?.continuationAnalysis
    if (!analysis) continue
    for (const field of CONTINUATION_QUOTES) {
      for (const found of walk(analysis, field.path.split('.'), '')) yield { ...found, field, label: `续写 ${field.path}`, where: `/continuationAnalysis${found.where}` }
    }
    yield* excerpts(analysis, '/continuationAnalysis')
  }
}

const EXCERPT = { path: 'excerpt', starters: true }
function* excerpts(value, where) {
  if (!value || typeof value !== 'object') return
  if (filled(value.source) && filled(value.excerpt)) yield { holder: value, key: 'excerpt', owner: value, field: EXCERPT, label: '续写 excerpt', where: `${where}/excerpt` }
  for (const [key, child] of Object.entries(value)) yield* excerpts(child, `${where}/${key}`)
}

const shown = quote => `「${quote.length > 60 ? `${quote.slice(0, 57)}…` : quote}」`

// Strings of the document that repeat a rewritten sentence whole (reason, fitSummary, keyDistractors are
// put together from find, explain and distractors) follow it.
function replaceCopies(value, before, after) {
  if (!value || typeof value !== 'object') return
  for (const [key, child] of Object.entries(value)) {
    if (typeof child === 'string') { if (child.includes(before)) value[key] = child.split(before).join(after) }
    else replaceCopies(child, before, after)
  }
}

function carryQuotes(document, { change, paragraph, group, completed, optionTexts, note }) {
  const planned = []
  const evidence = new Map()
  for (const entry of lectureQuotes(document)) {
    const { holder, key, owner, field } = entry
    if (field.side && owner[field.side] === 'option') continue
    if (field === EXCERPT ? owner.source !== (change.source ?? 'material') : change.source && !field.starters) continue
    const quote = holder[key]
    // Only the seven choices share these fields with the options; a cloze reads its passage alone.
    if (field.unless && filled(owner[field.unless]) && placesOf(owner[field.unless], quote).places.length) continue
    const elsewhere = field.shared && !document.blanks ? optionTexts : []
    const named = (field.para ?? []).map(name => owner[name]).find(filled)
    const inParagraph = named !== undefined && (named === change.paragraphId ? placesOf(paragraph.oldText, quote).places.length > 0 : true)
    // A blank's quote may come from the next paragraph although the entry names the blank's own.
    if (inParagraph && named !== change.paragraphId && !field.path.startsWith('contextEvidence')) continue
    const text = inParagraph && named === change.paragraphId ? paragraph : group
    const follow = words => (placesOf(text.oldText, words).places.length
      ? followIn(text, words, elsewhere.filter(option => placesOf(option, words).places.length).length)
      // Not printed like this: the quote may read the passage with its blanks filled in.
      : completed.map(done => followIn(done, words)).find(Boolean)
        ?? (completed.length || !/__\s*\d+\s*__/u.test(text.oldText) || !locateRegion(change.oldText, paragraph.points, words) ? null
          : { problem: '引的不是原文原样（多半填了答案），请人看要不要跟着改', stale: false }))
    const result = follow(quote) ?? (field.parts ? followParts(quote, follow) : null)
    if (!result) continue
    if (result.problem) { note(result.stale && !field.soft, `${entry.label} ${shown(quote)}：${result.problem}`); continue }
    const printed = result.printed ?? quote
    planned.push({ ...entry, before: quote, printed, after: result.quote })
    evidence.set(owner, { printed, after: result.quote })
  }
  // Parts of a quote are found inside it, before anything is written.
  const inner = (owner, name, label, { printed, after }) => {
    const part = owner[name]
    if (!filled(part) || !placesOf(printed, part).places.length) return
    const result = followIn(carrier(printed, after, codePointRegion(printed, after)), part)
    if (result?.problem) note(result.stale, `${label}.${name} ${shown(part)}：${result.problem}`)
    else if (result) planned.push({ holder: owner, key: name, before: part, after: result.quote })
  }
  for (const entry of [...planned]) for (const name of entry.field.inside ?? []) inner(entry.owner, name, entry.label, entry)
  for (const [id, item] of Object.entries(document.questions ?? {})) {
    for (const located of item?.locationParaphrases ?? []) {
      if (!filled(located?.answerText)) continue
      // The locate check reads the answer inside the first quote of the correct option that holds it.
      const home = (item.optionAnalysis ?? []).filter(option => option?.status === 'correct').flatMap(option => option.evidence ?? [])
        .find(entry => filled(entry?.quote) && entry.quote.includes(located.answerText))
      if (home && evidence.has(home)) inner(located, 'answerText', `第 ${Number(questionNo(id, item)) || id} 题 locationParaphrases[]`, evidence.get(home))
    }
  }
  const prose = new Map()
  for (const { holder, key, owner, field, before, after, label } of planned) {
    holder[key] = after
    if (!field?.prose || !filled(owner[field.prose])) continue
    const old = owner[field.prose]
    const { places } = placesOf(old, before)
    if (!places.length) { note(true, `${label} ${shown(before)}：说明里没有原样引这一句`); continue }
    owner[field.prose] = places.reduceRight((text, [from, to]) => text.slice(0, from) + after + text.slice(to), old)
    prose.set(owner, { first: prose.get(owner)?.first ?? old, last: owner[field.prose] })
  }
  for (const { first, last } of prose.values()) if (first.length >= 8 && first !== last) replaceCopies(document, first, last)
}

// Words copied into [[paragraphId|words]] marks, in any prose field.
function carryMentions(value, { change, paragraph, note }, where = '') {
  if (!value || typeof value !== 'object') return
  const mark = new RegExp(`(\\[\\[${escapeRegExp(change.paragraphId)}\\|)([^\\]|]+)(?=\\]\\])`, 'gu')
  for (const [key, child] of Object.entries(value)) {
    if (typeof child !== 'string') { carryMentions(child, { change, paragraph, note }, `${where}/${key}`); continue }
    value[key] = child.replace(mark, (whole, head, words) => {
      const result = followIn(paragraph, words)
      if (result?.problem) note(result.stale, `${where}/${key} ${shown(words)}：${result.problem}`)
      return result?.quote ? head + result.quote : whole
    })
  }
}

// --- one paragraph, all the lecture of its group ------------------------------------------------------

/**
 * Puts `replacement` over `located` (code points) in one completed text and carries the ranges that
 * point into it. Returns the region as carried, and the ranges it cut through.
 */
export function carryCompletedText(teaching, completed, located, replacement) {
  const oldText = completed.text
  const region = { ...located, newEnd: located.start + points(replacement).length }
  completed.text = spliceRegion(oldText, located, replacement)
  const { stopped, moved } = carryAnnotations(teaching, range => (range.textId === completed.textId && range.paragraphId === completed.paragraphId
    ? { region, text: completed.text } : null))
  return { region, oldText, stopped, moved }
}

function carryAnnotations(teaching, carrierOf) {
  const stopped = []
  const moved = []
  for (const [index, annotation] of (teaching?.annotations ?? []).entries()) {
    annotation.sourceRanges = annotation.sourceRanges?.map((range, at) => {
      const into = carrierOf(range)
      const next = into ? remapRange(range, into.region, into.text) : range
      if (!next) { stopped.push(annotation); return range }
      if (next.quote !== range.quote) moved.push([index, at])
      return next
    })
  }
  return { stopped, moved }
}

/**
 * Carries one edited paragraph into the lectures, in place.
 * change: { paragraphId, oldText, newText }; for a writing task also `source`, when the edited text is a
 *   printed starter or the instruction ('paragraph1Starter', 'paragraph2Starter', 'instruction').
 * context (from the paper; without it only the paragraph itself is searched):
 *   paragraphs   the group's passage in order, [{ paragraphId, text }], before this edit;
 *   questions    { questions, optionBank } with the answers, as the submission check reads them;
 *   optionTexts  the group's option texts, which share a few fields with the passage;
 * Returns { unresolved, review }: `unresolved` are places whose words are no longer in the paper, so the
 * submission check would refuse the lecture; `review` still read as printed, but a person should look.
 */
export function carryLectureQuotes(documents, change, { paragraphs, questions, optionTexts = [] } = {}) {
  const unresolved = []
  const review = []
  const region = codePointRegion(change.oldText, change.newText)
  const replacement = points(change.newText).slice(region.start, region.newEnd).join('')
  const paragraph = { ...carrier(change.oldText, change.newText, region), points: region }
  const at = paragraphs?.findIndex(entry => entry.paragraphId === change.paragraphId) ?? -1
  let group = paragraph
  if (at >= 0) {
    const join = text => paragraphs.map((entry, index) => (index === at ? text : entry.text)).join('\n')
    const shift = paragraphs.slice(0, at).reduce((sum, entry) => sum + entry.text.length + 1, 0)
    group = { oldText: join(change.oldText), newText: join(change.newText),
      region: Object.fromEntries(Object.entries(paragraph.region).map(([key, value]) => [key, value + shift])) }
  }
  for (const [file, document] of Object.entries(documents)) {
    const note = (stale, text) => (stale ? unresolved : review).push(`${file} ${text}`)
    const completedCarriers = []
    for (const [groupId, value] of Object.entries(document.groups ?? {})) {
      const teaching = value.teachingContent
      const where = `${file}#${groupId}`
      if (teaching) {
        const cut = annotation => unresolved.push(`${where} 标注 ${annotation.annotationId ?? ''} 切进了改动处`)
        carryAnnotations(teaching, range => (range.textId === teaching.sourceTextId && range.paragraphId === change.paragraphId
          ? { region, text: change.newText } : null)).stopped.forEach(cut)
        for (const completed of teaching.completedSourceTexts ?? []) {
          if (completed.paragraphId !== change.paragraphId) continue
          const edit = filledEdit(completed.text, locateRegion(change.oldText, region, completed.text), replacement,
            filledIn(change.oldText, questions), filledIn(change.newText, questions))
          if (!edit) { unresolved.push(`${where} 补全原文 ${completed.textId}`); continue }
          const carried = carryCompletedText(teaching, completed, edit.located, edit.replacement)
          carried.stopped.forEach(cut)
          completedCarriers.push(carrier(carried.oldText, completed.text, carried.region))
        }
      }
      for (const sentence of value.selectedLongSentences ?? []) {
        if (sentence.paragraphId === change.paragraphId) carryLongSentence(sentence, { change, region, replacement, where, unresolved, questions })
      }
    }
    for (const [id, item] of Object.entries(document.blanks ?? {})) {
      // The bracketed hint is also the question's prompt, which this edit does not touch.
      const hint = filled(item?.hint) && new RegExp(`__${Number(questionNo(id, item))}__\\s*\\(\\s*${escapeRegExp(item.hint)}\\s*\\)`, 'u').exec(change.oldText)
      if (hint && paragraph.region.start < hint.index + hint[0].length && paragraph.region.oldEnd > hint.index + hint[0].indexOf('(')) {
        unresolved.push(`${file} 第 ${questionNo(id, item)} 题的提示词「${item.hint}」在改动处，提示词要和题目一起改`)
      }
    }
    if (change.source?.endsWith('Starter')) carryEssayOpening(document, change, note)
    const scope = { change, paragraph, group, completed: completedCarriers, optionTexts, note }
    carryQuotes(document, scope)
    carryMentions(document, scope)
  }
  return { unresolved, review }
}

// Both model essays of a continuation open their paragraphs with the printed starters.
function carryEssayOpening(document, change, note) {
  const forms = [[change.oldText, change.newText], [essayStarter(change.oldText), essayStarter(change.newText)]]
  const analysis = document.continuationAnalysis
  if (analysis?.schemaVersion !== CONTINUATION_ANALYSIS_V3) {
    // Older lectures keep one model essay, which no check compares with the starters.
    const form = filled(document.modelAnswer) && forms.find(([before]) => document.modelAnswer.split(before).length === 2)
    if (form) document.modelAnswer = document.modelAnswer.replace(form[0], () => form[1])
    return
  }
  for (const [name, notes] of [['standard', analysis.standard?.notes?.flatMap(entry => entry.items ?? [])], ['advanced', analysis.advanced?.beyondStandard]]) {
    const essay = analysis[name]?.essay
    if (!filled(essay) || forms.every(([before, after]) => before === after)) continue
    const form = forms.find(([before]) => essay.split(before).length === 2)
    if (!form) { note(true, `续写 ${name}.essay：范文里找不到这句段首句`); continue }
    const next = essay.replace(form[0], () => form[1])
    if (document.modelAnswer === essay) document.modelAnswer = next
    analysis[name].essay = next
    const into = carrier(essay, next, codePointRegion(essay, next))
    for (const entry of notes ?? []) {
      const result = filled(entry?.quote) ? followIn(into, entry.quote) : null
      if (result?.problem) note(result.stale, `续写 ${name} 点评 ${shown(entry.quote)}：${result.problem}`)
      else if (result) entry.quote = result.quote
    }
  }
}

function carryLongSentence(sentence, { change, region, replacement, where, unresolved, questions }) {
  // Does this sentence cover the edit? Its source text sits once in the old paragraph.
  const at = typeof sentence.sourceText === 'string' ? change.oldText.indexOf(sentence.sourceText) : -1
  if (at === -1 || change.oldText.indexOf(sentence.sourceText, at + 1) !== -1) {
    unresolved.push(`${where} 长难句 ${sentence.sentenceId} 在段落里定位不唯一`)
    return
  }
  const from = points(change.oldText.slice(0, at)).length
  const to = from + points(sentence.sourceText).length
  // An edit touching the boundary from outside (e.g. a space inserted just before the
  // sentence) is not part of it; one that straddles the boundary cannot be carried.
  const now = points(change.newText)
  const [newFrom, newTo] = moveRange(region, from, to, now) ?? []
  // … except a word at its edge that grew: that part of the edit is the sentence's own.
  const grown = region.oldEnd <= from ? now.slice(newFrom, from + region.newEnd - region.oldEnd).join('') : now.slice(to, newTo).join('')
  const outside = region.oldEnd <= from || region.start >= to
  if (outside && !grown) return
  if (!outside && (region.start < from || region.oldEnd > to)) {
    unresolved.push(`${where} 长难句 ${sentence.sentenceId} 跨过了改动处的边界`)
    return
  }
  // The source text is an exact slice of the paragraph, so it follows by offset.
  const before = filledIn(sentence.sourceText, questions)
  sentence.sourceText = now.slice(newFrom, newTo).join('')
  if (typeof sentence.displayText !== 'string') return
  const oldDisplay = sentence.displayText
  const edge = region.oldEnd <= from ? 0 : points(oldDisplay).length
  const located = outside ? { start: edge, oldEnd: edge } : locateRegion(change.oldText, region, oldDisplay)
  const edit = filledEdit(oldDisplay, located, outside ? grown : replacement, before, filledIn(sentence.sourceText, questions))
  if (!edit) { unresolved.push(`${where} 长难句 ${sentence.sentenceId} displayText`); return }
  const moved = { ...edit.located, newEnd: edit.located.start + points(edit.replacement).length }
  sentence.displayText = spliceRegion(oldDisplay, edit.located, edit.replacement)
  const cut = () => unresolved.push(`${where} 长难句 ${sentence.sentenceId} 划线切进了改动处`)
  if (sentence.underlineRanges) {
    sentence.underlineRanges = sentence.underlineRanges.map(range => {
      const next = remapRange(range, moved, sentence.displayText)
      if (!next) { cut(); return range }
      return next
    })
  }
  // Older lectures underline by words.
  sentence.underlineTexts?.forEach((words, index) => {
    const result = filled(words) ? followIn(carrier(oldDisplay, sentence.displayText, moved), words) : null
    if (result?.problem) cut()
    else if (result) sentence.underlineTexts[index] = result.quote
  })
}
