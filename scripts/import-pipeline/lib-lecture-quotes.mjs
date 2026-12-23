// The one place that knows where a lecture quotes the passage (BUB-637). A repair gives the paragraph,
// its old text and its new text; every quote of the edited words follows, and what cannot follow exactly
// is named with its question, field and words, never guessed. Used by the text repair (carryLectureQuotes),
// the paragraph join (moveRange, paragraphMention) and the answer correction (carryCompletedText).
//
// A new lecture field that copies words of the paper belongs in the tables below.
// Two kinds of position live side by side: annotation ranges count code points, everything found by
// its words here is a JavaScript string index.

import { answerCompletedSentence } from '../../server/paper-import-ai/analyzerProviderShell.mjs'
import { hasReadingLocate, proseIssues, resolveReadingLocate, sameLocateWords, stemLocateItems } from '../../server/paper-import-ai/readingLocate.mjs'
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
 * sentence  the quote is a whole sentence: a mark added at its end belongs to it.
 * starters  the words may come from a printed paragraph starter as well as from the passage.
 */
export const QUESTION_QUOTES = [
  // Reading (analyzeReading.mjs, readingLocate.mjs)
  { path: 'optionAnalysis[].evidence[].quote', para: ['paragraphId', 'targetParagraphId'], inside: ['anchor'] },
  { path: 'optionAnalysis[].trapEvidence[].quote', para: ['paragraphId', 'targetParagraphId'], inside: ['anchor'] },
  { path: 'optionAnalysis[].trap.sourceQuote', para: ['paragraphId', 'targetParagraphId'], inside: ['sourceHighlight', 'sourceEntity', 'sourceText'] },
  { path: 'optionAnalysis[].trap.sourceText', para: ['paragraphId', 'targetParagraphId'], unless: 'sourceQuote', inside: ['sourceHighlight', 'sourceEntity'], soft: true },
  { path: 'optionAnalysis[].trap.sourceHighlight', para: ['paragraphId', 'targetParagraphId'], unless: ['sourceQuote', 'sourceText'], soft: true },
  { path: 'optionAnalysis[].trap.sourceEntity', para: ['paragraphId', 'targetParagraphId'], unless: ['sourceQuote', 'sourceText'], soft: true },
  { path: 'locationParaphrases[].targetText', para: ['targetParagraphId', 'paragraphId'], inside: ['targetCue'], sentence: true },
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

// Words copied from the options. Beside the keys above:
// from     whose option: 'entry' the one this entry is about, 'correct' the answer, 'any' any of the question's;
// when     [key, value] beside the quote that says so;
// passage  the words may come from the passage as well;
// bank     only where the options are a bank (seven choices): a cloze reads this field in its passage.
export const OPTION_QUOTES = [
  { path: 'optionAnalysis[].trap.optionText', from: 'entry', inside: ['optionHighlight', 'optionEntity'], soft: true },
  { path: 'optionAnalysis[].trap.optionHighlight', from: 'entry', unless: 'optionText', soft: true },
  { path: 'optionAnalysis[].trap.optionEntity', from: 'entry', unless: 'optionText', soft: true },
  { path: 'optionAnalysis[].trap.claim', from: 'entry', soft: true },
  { path: 'locationParaphrases[].sourceText', from: 'correct', when: ['sourceRole', 'correctOption'], soft: true },
  { path: 'mechanismSignals[].signalText', from: 'correct', when: ['signalSide', 'option'] },
  { path: 'mechanismSignals[].targetText', from: 'correct', passage: true, soft: true, parts: true },
  { path: 'optionFit.matchedClues[].optionSide', from: 'correct', soft: true, parts: true },
  { path: 'lock[]', from: 'correct', passage: true, bank: true },
  { path: 'find.quotes[]', from: 'correct', passage: true, bank: true, prose: 'text' },
  { path: 'distractors[].quotes[]', from: 'any', passage: true, prose: 'text' },
  { path: 'distractorGlosses[].optionText', from: 'entry', soft: true },
  { path: 'evidence[].signalText', from: 'any', when: ['signalSide', 'option'] },
  { path: 'evidence[].targetText', from: 'correct', passage: true, soft: true, parts: true },
]
export const GROUP_OPTION_QUOTES = [
  { path: 'extraOptions{}.quotes[]', from: 'any', passage: true, prose: 'text' },
  // Words the spare option shares with the answer it shadows: they must stand in both.
  { path: 'extraOptions{}.shared[]', from: 'shadow' },
]
export const STEM_QUOTES = [
  { path: 'locationParaphrases[].sourceText', when: ['sourceRole', 'stem'] },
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

// A repeated word taken out ("the the cat"): either one may be the one that went, so words that still stand
// where they were, or just moved up, are kept. Gives that place.
function readsTheSame({ start, oldEnd, newEnd }, [from, to], reads) {
  if (newEnd !== start || from >= oldEnd || to <= start) return null
  const delta = newEnd - oldEnd
  return [[from, to], [from + delta, to + delta]].find(place => place[0] >= 0 && reads(...place)) ?? null
}

export function remapRange(range, region, newText) {
  const now = points(newText)
  const same = readsTheSame(region, [range.start, range.end], (from, to) => now.slice(from, to).join('') === range.quote)
  if (same) return { ...range, start: same[0], end: same[1] }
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
export function filledIn(text, questions, onInsertion) {
  if (!questions) return null
  try { return answerCompletedSentence(text, questions, { onInsertion }) } catch { return null }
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

const latin = character => character !== undefined && /[\p{Script=Latin}\p{N}]/u.test(character)
// `form` is quoted where it is a word; inside `perform` only when it stands nowhere as a word.
const isWhole = (text, [from, to]) => !(latin(text[from]) && latin(text[from - 1])) && !(latin(text[to - 1]) && latin(text[to]))
const wholeWords = (text, places) => {
  const whole = places.filter(place => isWhole(text, place))
  return whole.length ? whole : places
}

/** Whether these very words stand in the text, not as a part of other words. */
export const standsIn = (text, words) => {
  for (let at = text.indexOf(words); at >= 0; at = text.indexOf(words, at + 1)) if (isWhole(text, [at, at + words.length])) return true
  return false
}

// The submission checks read straight and curly quotes, and any run of blanks, as the same.
function placesOf(text, quote) {
  const found = []
  for (let at = text.indexOf(quote); at >= 0; at = text.indexOf(quote, at + 1)) found.push([at, at + quote.length])
  if (found.length) return { places: wholeWords(text, found), exact: true }
  const pattern = escapeRegExp(quote).replace(/['‘’]/gu, "['‘’]").replace(/["“”]/gu, '["“”]').replace(/\s+/gu, '\\s+')
  return { places: wholeWords(text, [...text.matchAll(new RegExp(pattern, 'gu'))].map(match => [match.index, match.index + match[0].length])), exact: false }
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
function followIn({ oldText, newText, region }, quote, elsewhere = 0, sentence = false) {
  const { places, exact } = placesOf(oldText, quote)
  const move = ([from, to]) => {
    const moved = moveRange(region, from, to, newText)
    // A mark put at the end of a sentence belongs to it.
    if (sentence && moved && to === region.start && to === region.oldEnd) while (moved[1] < region.newEnd && /\S/u.test(newText[moved[1]])) moved[1] += 1
    return moved
  }
  const touched = places.filter(place => { const moved = move(place); return !moved || newText.slice(...moved) !== oldText.slice(...place) })
  if (!touched.length) {
    // The blank beside it went ("every day" → "everyday"): the letters stand, the word does not.
    const swallowed = places.length === 1 && isWhole(oldText, places[0]) && !isWhole(newText, move(places[0]))
    return swallowed ? { problem: '改后并进了旁边的词，请人看引文要不要改', stale: false } : null
  }
  const left = placesOf(newText, quote)
  // Written with other quote marks or blanks than the passage, and still read as the same words.
  if (!exact && left.places.length) return null
  if (exact && places.length === 1 && readsTheSame(region, places[0], (from, to) => newText.slice(from, to) === quote)) return null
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
    else if (filled(child)) yield { holder: value, key, owner: value, outer: up, where: `${where}/${key}` }
    return
  }
  if (!child || typeof child !== 'object') return
  for (const [index, entry] of Object.entries(child)) {
    if (rest.length) yield* walk(entry, rest, `${where}/${key}/${index}`, child)
    else if (filled(entry)) yield { holder: child, key: index, owner: value, outer: up, where: `${where}/${key}/${index}` }
  }
}

const questionNo = (id, item = null) => String(item?.blankNo ?? /(\d+)$/u.exec(id)?.[1] ?? id)

/**
 * Every quote field of one lecture: { holder, key, owner, outer, field, label, where }: owner is the object
 * with the field, outer the one around it. `question` and `group` are the tables to read.
 */
export function* lectureQuotes(document, { question = QUESTION_QUOTES, group: groupFields = GROUP_QUOTES } = {}) {
  for (const collection of ['questions', 'blanks']) {
    for (const [id, item] of Object.entries(document?.[collection] ?? {})) {
      for (const field of question) {
        for (const found of walk(item, field.path.split('.'), '')) {
          yield { ...found, field, item, questionId: id, label: `第 ${Number(questionNo(id, item)) || questionNo(id, item)} 题 ${field.path}`, where: `/${collection}/${id}${found.where}` }
        }
      }
    }
  }
  for (const [id, group] of Object.entries(document?.groups ?? {})) {
    for (const field of groupFields) {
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

// The longer field beside this one holds the same words and carries them (`inside`).
const carriedBeside = ({ holder, key, owner, field }) => [field.unless ?? []].flat().some(name => filled(owner[name]) && placesOf(owner[name], holder[key]).places.length > 0)
// Parts of a quote no submission check reads.
const softParts = new Set([...QUESTION_QUOTES, ...OPTION_QUOTES].filter(({ soft, unless }) => soft && unless).map(({ path }) => path.split('.').at(-1)))

function carryQuotes(document, { change, paragraph, group, completed, optionTexts, note }) {
  const planned = []
  for (const entry of lectureQuotes(document)) {
    const { holder, key, owner, field } = entry
    if (field.side && owner[field.side] === 'option') continue
    if (field === EXCERPT ? owner.source !== (change.source ?? 'material') : change.source && !field.starters) continue
    const quote = holder[key]
    if (carriedBeside(entry)) continue
    // Only the seven choices share these fields with the options; a cloze reads its passage alone.
    const elsewhere = field.shared && !document.blanks ? optionTexts : []
    const named = (field.para ?? []).map(name => owner[name]).find(filled)
    const inParagraph = named !== undefined && (named === change.paragraphId ? placesOf(paragraph.oldText, quote).places.length > 0 : true)
    // A blank's quote may come from the next paragraph although the entry names the blank's own.
    if (inParagraph && named !== change.paragraphId && !field.path.startsWith('contextEvidence')) continue
    const text = inParagraph && named === change.paragraphId ? paragraph : group
    const follow = words => (placesOf(text.oldText, words).places.length
      ? followIn(text, words, elsewhere.filter(option => placesOf(option, words).places.length).length, field.sentence)
      // Not printed like this: the quote may read the passage with its blanks filled in.
      : completed.map(done => followIn(done, words)).find(Boolean)
        ?? (completed.length || !/__\s*\d+\s*__/u.test(text.oldText) || !locateRegion(change.oldText, paragraph.points, words) ? null
          : { problem: '引的不是原文原样（多半填了答案），请人看要不要跟着改', stale: false }))
    const result = follow(quote) ?? (field.parts ? followParts(quote, follow) : null)
    if (!result) continue
    if (result.problem) { note(result.stale && !field.soft, `${entry.label} ${shown(quote)}：${result.problem}`); continue }
    planned.push({ ...entry, before: quote, printed: result.printed ?? quote, after: result.quote })
  }
  writeQuotes(document, planned, note)
}

// Writes the new quotes, with the parts of them, the sentences that repeat them and the copies of those.
function writeQuotes(document, planned, note) {
  const evidence = new Map(planned.map(entry => [entry.owner, entry]))
  // Parts of a quote are found inside it, before anything is written.
  const inner = (owner, name, label, { printed, after }) => {
    const part = owner[name]
    if (!filled(part) || !placesOf(printed, part).places.length) return
    const result = followIn(carrier(printed, after, codePointRegion(printed, after)), part)
    if (result?.problem) note(result.stale && !softParts.has(name), `${label}.${name} ${shown(part)}：${result.problem}`)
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
  const cues = Object.entries(document.questions ?? {}).flatMap(([id, item]) => stemLocateItems(item)
    .filter(located => planned.some(({ holder }) => holder === located)).map(located => ({ id, located, was: { ...located } })))
  const prose = new Map()
  for (const entry of planned) {
    entry.holder[entry.key] = entry.after
    const { owner, field } = entry
    if (field?.prose && filled(owner[field.prose])) prose.set(owner, [...prose.get(owner) ?? [], entry])
  }
  const rewritten = []
  for (const [owner, entries] of prose) {
    const name = entries[0].field.prose
    const old = owner[name]
    // All quotes of one sentence at once, the longest first: one may be a part of another.
    const spots = []
    for (const { before, after } of [...entries].sort((a, b) => b.before.length - a.before.length)) {
      for (const [from, to] of placesOf(old, before).places) if (spots.every(spot => to <= spot.from || from >= spot.to)) spots.push({ from, to, after })
    }
    owner[name] = spots.sort((a, b) => b.from - a.from).reduce((text, { from, to, after }) => text.slice(0, from) + after + text.slice(to), old)
    for (const { before, after, label } of entries) if (!placesOf(owner[name], after).places.length) note(true, `${label} ${shown(before)}：说明里没有原样引这一句`)
    if (owner[name] !== old) rewritten.push([old, owner[name]])
  }
  for (const [first, last] of rewritten) if (first.length >= 8) replaceCopies(document, first, last)
  for (const { id, located, was } of cues) settleCue(located, was, `第 ${Number(questionNo(id)) || id} 题 locationParaphrases[]`, note)
}

const stemWordIn = ({ sourceText, targetText }) => new RegExp(`(?<![A-Za-z0-9])${escapeRegExp(sourceText.trim()).replace(/\s+/gu, '\\s+')}(?![A-Za-z0-9])`, 'iu').exec(targetText)

// The locate check wants `targetCue` where the stem's word is written otherwise in the passage: an edit of
// one side writes down the other side's words while their place is known (settleLectures has the last word).
function settleCue(located, was, label, note) {
  if (!filled(located.sourceText) || !filled(located.targetText) || filled(located.targetCue)) return
  const old = stemWordIn(was)
  if (!old || stemWordIn(located)) return
  const { region } = carrier(was.targetText, located.targetText, codePointRegion(was.targetText, located.targetText))
  const moved = was.targetText === located.targetText ? [old.index, old.index + old[0].length] : moveRange(region, old.index, old.index + old[0].length, located.targetText)
  if (moved) located.targetCue = located.targetText.slice(...moved)
  else note(true, `${label} ${shown(located.sourceText)}：定位词在原文里的位置跟不准`)
}

/**
 * Once all edits of a repair are carried: what only the finished paper can tell. A stem and its passage may be
 * corrected one after the other, and a full stop put in or taken out moves the ends of the sentences.
 * originals: the lectures before the first edit; layouts: the ways a lecture may read the paragraphs now, its own last.
 */
export function settleLectures(documents, originals, { layouts, questions }) {
  const unresolved = []
  const review = []
  const passages = layouts.map(paragraphs => new Map(paragraphs.map(({ paragraphId, text }) => [paragraphId, text])))
  // The submission check takes either layout; its first complaint about the last one is the one it prints.
  const complaint = check => passages.map(check).reduce((found, error) => found && error)
  for (const [file, document] of Object.entries(documents)) {
    for (const [id, item] of Object.entries(document.questions ?? {})) {
      const label = `${file} 第 ${Number(questionNo(id)) || id} 题`
      const before = stemLocateItems(originals[file]?.questions?.[id])
      for (const [index, located] of stemLocateItems(item).entries()) {
        const word = `${label} locationParaphrases[] ${shown(located.sourceText)}`
        if (filled(located.targetCue) && !filled(before[index]?.targetCue)) {
          if (stemWordIn(located)) delete located.targetCue
          else review.push(`${word}：题干和原文「${located.targetCue}」的写法不再相同，已补上原文写法，请人看`)
        }
        if (filled(located.targetCue) && (located.sourceZh || located.targetCueZh) && sameLocateWords(located.sourceText, located.targetCue)) {
          delete located.sourceZh
          delete located.targetCueZh
          review.push(`${word}：题干和原文写法现在相同，按规则去掉了两边的中文释义`)
        }
      }
      const correct = item?.optionAnalysis?.find(option => option?.status === 'correct')
      const question = questions?.questions.find(entry => entry.id === id)
      const locate = hasReadingLocate(item) && question && complaint(paragraphs => resolveReadingLocate({ entry: item, stem: question.stem, paragraphs,
        correctEvidence: correct?.evidence, options: question.options, answer: correct?.label }).errors[0])
      if (locate) unresolved.push(`${label} 定位句 ${shown(stemLocateItems(item)[0]?.targetText ?? '')}：${locate}`)
      // The same notes that assertReadingAnalysis reads: not those of the locating words, nor of the answer.
      const cues = stemLocateItems(item)
      const prose = [...(item?.locationParaphrases ?? []).filter(entry => !cues.includes(entry)).map(entry => entry?.note),
        ...(item?.optionAnalysis ?? []).filter(option => option?.status === 'wrong').flatMap(option => [option.trap?.explanation, option.trap?.relationNote])]
      for (const value of prose.filter(text => filled(text) && text.includes('[['))) {
        const problem = complaint(paragraphs => proseIssues(value, paragraphs)[0])
        if (problem) unresolved.push(`${label} ${problem}`)
      }
    }
  }
  return { unresolved, review }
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
 * point into it. Returns the region as carried, and the ranges it cut through. `answer` says
 * where a filled-in answer stood and stands (answerEdit), when the edit is one.
 */
export function carryCompletedText(teaching, completed, located, replacement, answer = null) {
  const oldText = completed.text
  const region = { ...located, newEnd: located.start + points(replacement).length }
  completed.text = spliceRegion(oldText, located, replacement)
  const { stopped, moved } = carryAnnotations(teaching, range => (range.textId === completed.textId && range.paragraphId === completed.paragraphId
    ? { region, text: completed.text, answer } : null))
  return { region, oldText, stopped, moved }
}

// A range that is the answer becomes the new answer; one that covers it keeps covering it.
function moveAnnotated(range, { region, text, answer }) {
  if (answer && range.start === answer.from.start && range.end === answer.from.end) return { ...range, start: answer.to.start, end: answer.to.end, quote: answer.to.quote }
  const covers = answer && range.start <= answer.whole.start && range.end >= answer.whole.oldEnd
  return remapRange(range, covers ? answer.whole : region, text)
}

function carryAnnotations(teaching, carrierOf) {
  const stopped = []
  const moved = []
  for (const [index, annotation] of (teaching?.annotations ?? []).entries()) {
    annotation.sourceRanges = annotation.sourceRanges?.map((range, at) => {
      const into = carrierOf(range)
      const next = into ? moveAnnotated(range, into) : range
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
  // The essay with the new starter; null when it does not open with the old one.
  const reopened = essay => {
    const found = forms.map(([before, after]) => ({ ...placesOf(essay, before), after }))
    // Without the printed words: it may already read as the new ones, but for the kind of quote marks.
    if (!found.some(({ exact, places }) => exact && places.length) && forms.some(([, after]) => placesOf(essay, after).places.length === 1)) return essay
    for (const { places, after } of found) {
      if (places.length === 1) return essay.slice(0, places[0][0]) + after + essay.slice(places[0][1])
    }
    return null
  }
  const analysis = document.continuationAnalysis
  if (analysis?.schemaVersion !== CONTINUATION_ANALYSIS_V3) {
    // Older lectures keep one model essay, which no check compares with the starters.
    if (filled(document.modelAnswer)) document.modelAnswer = reopened(document.modelAnswer) ?? document.modelAnswer
    return
  }
  for (const [name, notes] of [['standard', analysis.standard?.notes?.flatMap(entry => entry.items ?? [])], ['advanced', analysis.advanced?.beyondStandard]]) {
    const essay = analysis[name]?.essay
    if (!filled(essay) || forms.every(([before, after]) => before === after)) continue
    const next = reopened(essay)
    if (next === null) { note(true, `续写 ${name}.essay：范文里找不到这句段首句`); continue }
    if (next === essay) continue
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
  if (readsTheSame(region, [from, to], (first, last) => now.slice(first, last).join('') === sentence.sourceText)) return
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
  carryUnderlines(sentence, spliceRegion(oldDisplay, edit.located, edit.replacement), { ...edit.located, newEnd: edit.located.start + points(edit.replacement).length }, null,
    () => unresolved.push(`${where} 长难句 ${sentence.sentenceId} 划线切进了改动处`))
}

function carryUnderlines(sentence, displayText, region, answer, cut) {
  const oldDisplay = sentence.displayText
  sentence.displayText = displayText
  if (sentence.underlineRanges) {
    sentence.underlineRanges = sentence.underlineRanges.map(range => {
      const next = moveAnnotated(range, { region, text: displayText, answer })
      if (!next) { cut(); return range }
      return next
    })
  }
  // Older lectures underline by words.
  sentence.underlineTexts?.forEach((words, index) => {
    const result = filled(words) ? followIn(carrier(oldDisplay, displayText, region), words) : null
    if (result?.problem) cut()
    else if (result) sentence.underlineTexts[index] = result.quote
  })
}

// --- options and stems ---------------------------------------------------------------------------------

const optionList = ({ questions, optionBank }, question) => (optionBank?.length ? optionBank
  : Object.entries(question?.options ?? {}).map(([label, text]) => ({ label, text })))

/** The questions with one option's new text; `questionId` null for an option bank. */
export function withOptionText(group, { questionId, label, newText }) {
  if (questionId === null) return { ...group, optionBank: group.optionBank.map(option => (option.label === label ? { ...option, text: newText } : option)) }
  return { ...group, questions: group.questions.map(question => (question.id === questionId ? { ...question, options: { ...question.options, [label]: newText } } : question)) }
}

const includesFolded = (text, words) => placesOf(text.toLowerCase(), words.toLowerCase()).places.length > 0
const ofQuestion = (field, owner) => !field.when || owner[field.when[0]] === field.when[1]

/**
 * Carries one edited option into the lectures, in place. An option is found by its question and letter,
 * never by its words. change: { questionId (null for the bank), label, oldText, newText };
 * context: { paragraphs, questions } as in carryLectureQuotes, before this edit.
 */
export function carryOptionText(documents, change, { paragraphs, questions: before }) {
  const unresolved = []
  const review = []
  const after = withOptionText(before, change)
  const region = codePointRegion(change.oldText, change.newText)
  const option = carrier(change.oldText, change.newText, region)
  const passage = paragraphs.map(({ text }) => text).join('\n')
  const question = new Map(before.questions.map(entry => [entry.id, entry]))
  for (const [file, document] of Object.entries(documents)) {
    const note = (stale, text) => (stale ? unresolved : review).push(`${file} ${text}`)
    const completed = carryAnswers(document, { paragraphs, before, after, unresolved, file })
    const planned = []
    for (const entry of lectureQuotes(document, { question: OPTION_QUOTES, group: GROUP_OPTION_QUOTES })) {
      const { holder, key, owner, outer, field, questionId } = entry
      if (questionId && change.questionId !== null && questionId !== change.questionId) continue
      if (!ofQuestion(field, owner) || (field.bank && change.questionId !== null) || carriedBeside(entry)) continue
      const spare = /\/extraOptions\/([^/]+)\//u.exec(entry.where)?.[1]
      const labels = field.from === 'entry' ? [owner.optionLabel ?? owner.label ?? outer?.label] : field.from === 'correct' ? [question.get(questionId)?.answerKey]
        : field.from === 'shadow' ? [spare, owner.shadowOf] : optionList(before, question.get(questionId)).map(({ label }) => label)
      if (!labels.includes(change.label)) continue
      const others = optionList(before, question.get(questionId ?? change.questionId)).filter(({ label }) => label !== change.label && labels.includes(label)).map(({ text }) => String(text ?? ''))
      const quote = holder[key]
      if (field.from === 'shadow') {
        if (includesFolded(change.newText, quote)) continue
        const result = followIn(option, quote)
        if (result?.quote && others.every(text => includesFolded(text, result.quote))) planned.push({ ...entry, before: quote, printed: quote, after: result.quote })
        else note(true, `${entry.label} ${shown(quote)}：改后不再是两个选项共有的词`)
        continue
      }
      const follow = words => {
        // A copy of the whole option takes the whole new one, with a full stop added at its end.
        if (words.trim() === change.oldText.trim() && !(field.passage && placesOf(passage, words).places.length)) return { quote: change.newText.trim(), printed: change.oldText.trim() }
        return followIn(option, words, [...others, ...(field.passage ? [passage] : [])].filter(text => placesOf(text, words).places.length).length)
      }
      const result = follow(quote) ?? (field.parts ? followParts(quote, follow) : null)
      if (!result) continue
      if (result.problem) note(result.stale && !field.soft, `${entry.label} ${shown(quote)}：${result.problem.replace('原文里', '选项和原文里')}`)
      else planned.push({ ...entry, before: quote, printed: result.printed ?? quote, after: result.quote })
    }
    // Quotes that read the passage with this answer filled in.
    for (const entry of completed.length ? lectureQuotes(document) : []) {
      const { holder, key, owner, field } = entry
      const quote = holder[key]
      if (planned.some(done => done.holder === holder && done.key === key) || (field.side && owner[field.side] === 'option') || carriedBeside(entry) || placesOf(passage, quote).places.length) continue
      const result = completed.map(done => followIn(done, quote)).find(Boolean)
      if (result?.problem) note(result.stale && !field.soft, `${entry.label} ${shown(quote)}：${result.problem}`)
      else if (result) planned.push({ ...entry, before: quote, printed: result.printed, after: result.quote })
    }
    writeQuotes(document, planned, note)
  }
  return { unresolved, review }
}

// The filled-in texts are filled in again with the new answer, exactly as the submission check does it.
function answerEdit(text, source, before, after) {
  const inserted = [[], []]
  const [old, next] = [filledIn(source, before, entry => inserted[0].push(entry)), filledIn(source, after, entry => inserted[1].push(entry))]
  if (old === next) return null
  if (old !== text || next === null) return { problem: true }
  const at = inserted[0].findIndex((entry, index) => entry.quote !== inserted[1][index].quote)
  const [from, to] = [inserted[0][at], inserted[1][at]]
  // The edit inside the answer when that is all; more when the space beside the blank came or went.
  const own = codePointRegion(from.quote, to.quote)
  const inside = { start: from.start + own.start, oldEnd: from.start + own.oldEnd, newEnd: from.start + own.newEnd }
  const replacement = region => points(next).slice(region.start, region.newEnd).join('')
  const region = spliceRegion(old, inside, replacement(inside)) === next ? inside : codePointRegion(old, next)
  const start = Math.min(region.start, from.start)
  const oldEnd = Math.max(region.oldEnd, from.end)
  const whole = { start, oldEnd, newEnd: oldEnd + region.newEnd - region.oldEnd }
  return { next, region, answer: { from, to, whole }, replacement: replacement(region) }
}

function carryAnswers(document, { paragraphs, before, after, unresolved, file }) {
  const carriers = []
  for (const [groupId, value] of Object.entries(document.groups ?? {})) {
    const where = `${file}#${groupId}`
    const teaching = value.teachingContent
    for (const completed of teaching?.completedSourceTexts ?? []) {
      const source = paragraphs.find(({ paragraphId }) => paragraphId === completed.paragraphId)?.text
      const edit = source === undefined ? null : answerEdit(completed.text, source, before, after)
      if (!edit) continue
      if (edit.problem) { unresolved.push(`${where} 补全原文 ${completed.textId} 不是按现在的答案补的`); continue }
      const { start, oldEnd } = edit.region
      const carried = carryCompletedText(teaching, completed, { start, oldEnd }, edit.replacement, edit.answer)
      for (const annotation of carried.stopped) unresolved.push(`${where} 标注 ${annotation.annotationId ?? ''} 切进了改动处`)
      carriers.push(carrier(carried.oldText, completed.text, carried.region))
    }
    for (const sentence of value.selectedLongSentences ?? []) {
      if (typeof sentence.displayText !== 'string' || typeof sentence.sourceText !== 'string') continue
      const edit = answerEdit(sentence.displayText, sentence.sourceText, before, after)
      if (!edit) continue
      if (edit.problem) { unresolved.push(`${where} 长难句 ${sentence.sentenceId} 不是按现在的答案补的`); continue }
      carryUnderlines(sentence, edit.next, edit.region, edit.answer, () => unresolved.push(`${where} 长难句 ${sentence.sentenceId} 划线切进了改动处`))
    }
  }
  return carriers
}

/** Carries one edited question stem. change: { questionId, oldText, newText }. */
export function carryStemText(documents, change) {
  const unresolved = []
  const review = []
  const stem = carrier(change.oldText, change.newText, codePointRegion(change.oldText, change.newText))
  for (const [file, document] of Object.entries(documents)) {
    const note = (stale, text) => (stale ? unresolved : review).push(`${file} ${text}`)
    const planned = []
    for (const entry of lectureQuotes(document, { question: STEM_QUOTES, group: [] })) {
      if (entry.questionId !== change.questionId || !ofQuestion(entry.field, entry.owner)) continue
      const quote = entry.holder[entry.key]
      const result = followIn(stem, quote)
      if (result?.problem) note(result.stale, `${entry.label} ${shown(quote)}：${result.problem.replace('原文里', '题干里')}`)
      else if (result) planned.push({ ...entry, before: quote, printed: result.printed, after: result.quote })
    }
    writeQuotes(document, planned, note)
  }
  return { unresolved, review }
}
