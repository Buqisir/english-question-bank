import { TEXT_REVIEW_POLICY_V5 } from '../../server/paper-import/spellingReview.mjs'
import { HAN, HEADING, NOTE_MARK, SPEAKER, englishRuns, isPrintedNote, isPrintedNoteRemoval, isSegmentNumber, markSpace, segmentNumber, withoutCues, words } from '../../shared/paper-qa/printedNotes.mjs'

// Text that the import ran on to a listening transcript or a model essay (BUB-635): exam instructions,
// question-type notes and glosses on the first, marking rules or a whole answer key on the second.
// The run is cut off and nothing is written in its place; the confirmed page text keeps it on record.
export const SPLICED_TEXT_RULE = 'O3.spliced-text'

const TARGET = /^\/(?:listening\/transcript\/\d+\/text|groups\/\d+\/writingTask\/officialModelAnswer)$/u
// Below this heading an essay's page goes on with the script or the answer notes, which hold English lines of their own.
const KEY = /^[^A-Za-z]*(?:听力(?:原文|材料|录音|部分)|参考答案|答案|解析|详解)[^A-Za-z]*$/u
// A lone answer in the notes ("65. an").
const ANSWER = /^\s*\d{1,2}\s*[.．]\s*[A-Za-z’' -]{1,30}$/u
// A note on one question ("59. is thought 被动语态…").
const ITEM = /^\s*(?:2[1-9]|[3-9]\d)\s*[.．]/u
// A row of the scoring table: 「3」「11-15」.
const SCORE = /^\d{1,2}(?:\s*[-–—~～]\s*\d{1,2})?$/u
const NOTE = /^(?:（[^（）]*）|\([^()]*\))$/u
const LABELS = /^(?:【[^【】]*】|（[^（）]*）|\([^()]*\)|\s)+$/u
// Our own words above a transcript that came from the recording (2020 全国Ⅱ、Ⅲ, BUB-730): on no page of the paper.
const OWN_LABEL = '【由录音转写，非官方；未逐词听核】'
const given = value => typeof value === 'string' && value.trim() === value && value !== ''
const onlyAt = (text, part) => {
  const at = text.indexOf(part)
  return at < 0 || text.indexOf(part, at + 1) >= 0 ? -1 : at
}
const without = (text, [from, to]) => text.slice(0, from) + text.slice(to)
const flat = text => text.replace(/\s+/gu, '')
const nonBlank = text => text.split('\n').filter(line => line.trim())
const letters = text => text.normalize('NFKC').replace(/\(\d+\)/gu, '').replace(/[^A-Za-z0-9]/gu, '').toLowerCase()
const wordPairs = text => words(text).slice(1).map((word, at) => `${words(text)[at]} ${word}`)

// A replayed transcript stays as printed, so what its review already takes out of it is blanked, every place kept.
const blanked = (text, corrections) => corrections.filter(edit => edit.category === 'not_recorded')
  .reduce((value, { start, before }) => value.slice(0, start) + '\0'.repeat(before.length) + value.slice(start + before.length), text)

// What to take out of `text`: before `keep`, after it, or one bracketed note inside.
function rangeOf(text, edge, { keep, note, near }) {
  // The same mark can stand twice in one text (「W: ⑦Hmm」): then the words around it, `near`, say which.
  const inside = edge === 'inside' && near ? onlyAt(near, note) : 0
  const place = onlyAt(text, edge === 'inside' ? near ?? note : keep)
  if (place < 0 || inside < 0) return null
  const at = place + inside
  if (edge === 'start') return [0, at]
  if (edge === 'end') return [at + keep.length + /^\0*/u.exec(text.slice(at + keep.length))[0].length, text.length]
  // A line of its own goes whole; the space that set a note off goes with it.
  if (text[at - 1] === '\n' && text[at + note.length] === '\n') return [at - 1, at + note.length]
  // The mark of a note stands in front of a sentence, a bracket behind one.
  if (NOTE_MARK.test(note)) return [at, at + note.length + markSpace(text, at, at + note.length)]
  return [text[at - 1] === ' ' ? at - 1 : at, at + note.length]
}

// What recognition made of a mark in the page margin (「Lee ee ee」 for a row of black squares) opens page after page.
// `next` is the line of the text below it: on one of those pages it stands right under the mark.
const isPageMark = (line, next, confirmation) => confirmation.documents.some(document => {
  const tops = document.pages.map(page => page.orderedItems.slice(0, 2).flatMap(item => nonBlank(item.text)).map(entry => entry.trim())).filter(([top]) => top === line)
  return tops.length >= 3 && tops.some(([, below]) => below === next)
})

function strings(value, out = []) {
  if (typeof value === 'string') out.push(value)
  else if (value && typeof value === 'object') Object.values(value).forEach(entry => strings(entry, out))
  return out
}

// Edits are [{ start, before, after }] over the uncut text. Null when one stands across the cut.
function moveEdits(edits, [from, to], { trim = false } = {}) {
  const moved = []
  for (const edit of edits) {
    const end = edit.start + edit.before.length
    if (end <= from) moved.push(edit)
    else if (edit.start >= to) moved.push({ ...edit, start: edit.start - (to - from) })
    else if (edit.start >= from && end <= to) continue
    // A deletion that took the stray lines along keeps its share of the transcript.
    else if (trim && edit.after === '' && edit.start < from && end === to) moved.push({ ...edit, before: edit.before.slice(0, from - edit.start) })
    else return null
  }
  return moved
}
const applied = (text, edits) => [...edits].sort((a, b) => b.start - a.start)
  .reduce((value, { start, before, after }) => value.slice(0, start) + after + value.slice(start + before.length), text)
const shiftTo = (at, edits) => edits.reduce((value, { start, before, after }) => (start + before.length <= at ? value + after.length - before.length : value), at)

/**
 * Why the removed lines may hold words of the essay, or null. Under a KEY heading the notes quote the passages and
 * print the script again, so English there must be found in the script or the passages, never in the writing task.
 */
function essayReason(removed, edge, { script, passages }) {
  const key = edge === 'end' ? removed.findIndex(line => KEY.test(line)) : -1
  const notes = key < 0 ? removed : removed.slice(0, key)
  const stray = notes.find(line => !SCORE.test(line) && !isPrintedNote(line))
  if (stray !== undefined) return `「${stray.slice(0, 40)}」不是中文说明，可能是范文正文，交人工`
  const spoken = new Set(script.map(letters))
  const printed = passages.map(letters)
  const pairs = new Set(passages.flatMap(wordPairs))
  // In a note on a gap the quotation has the answer filled in, so most of its word pairs are looked for instead.
  const quoted = run => printed.some(text => text.includes(letters(run)))
    || wordPairs(run).filter(pair => pairs.has(pair)).length * 2 >= wordPairs(run).length
  const own = key < 0 ? undefined : removed.slice(key).find(line => !KEY.test(line) && !isPrintedNote(line) && !ANSWER.test(line) && !(HAN.test(line) && ITEM.test(line)) && !spoken.has(letters(line))
    && !(HAN.test(line) ? englishRuns(line).every(quoted) : words(line).length >= 6 && printed.some(text => text.includes(letters(line)))))
  return own === undefined ? null : `「${own.slice(0, 40)}」在听力原文和短文里找不到，可能是范文正文，交人工`
}

/**
 * Plans one cut. detail: { jsonPointer, edge: 'start' | 'end', keep, translationKeep?, reason, ownerRef? | coordinatorRef? }: `keep` is
 * the first (start) or last (end) words that stay. A bracketed note inside a transcript is
 * { edge: 'inside', note, translationNote? } (null when the translation left it out); so is the mark of a note (①, ◆) and a line that opens at least three pages;
 * `near` (`translationNear`) quotes the words around a note that stands there more than once. What goes must stand on the confirmed page line for line,
 * next to the line that stays; only our own label (OWN_LABEL) is on no page. At the start of a transcript the segment's own
 * number may go from the line that stays (「1. W: …」). Returns { reason } when that cannot be proved, else new copies.
 */
export function planSplicedCut({ materialization, confirmation, review, analysis = null }, finding) {
  const { jsonPointer, edge, keep, note, near, translationKeep, translationNote, translationNear, reason, ownerRef, coordinatorRef } = finding.detail ?? {}
  if (!TARGET.test(jsonPointer ?? '')) return { reason: '只截听力原文和参考范文（jsonPointer）' }
  const essay = jsonPointer.startsWith('/groups/')
  if (!['start', 'end', ...(essay ? [] : ['inside'])].includes(edge) || !given(edge === 'inside' ? note : keep)) return { reason: '没给出截哪一头、保留到哪里（edge、keep）' }
  if (typeof reason !== 'string' || !HAN.test(reason)) return { reason: '改动要写中文理由' }
  if (essay && !given(ownerRef) && !given(coordinatorRef)) return { reason: '范文算答案，要写明谁批准（detail.ownerRef，或协调安排的 detail.coordinatorRef）' }

  const next = structuredClone({ materialization, review, analysis })
  const keys = jsonPointer.slice(1).split('/')
  const field = keys.pop()
  const holder = keys.reduce((value, key) => value?.[key], next.materialization)
  const text = holder?.[field]
  const target = next.review.targets.find(entry => entry.jsonPointer === jsonPointer)
  if (typeof text !== 'string' || target?.before !== text) return { reason: `${jsonPointer} 的原文和复核记录不同` }
  const cut = rangeOf(blanked(text, target.corrections), edge, { keep, note, near })
  if (!cut || cut[0] === cut[1]) return { reason: '保留的字在原文里定不下唯一一处，或者没有要删的' }
  const [from, to] = cut
  if (edge === 'inside' && !(NOTE.test(note) && HAN.test(note)) && !NOTE_MARK.test(note)
    && !(text[from] === '\n' && isPageMark(note, nonBlank(text.slice(to))[0]?.trim(), confirmation))) {
    return { reason: '段中只删带中文的整个括注、一个词注记号，或独占一行、好几页页首都有的那行字（note）' }
  }
  if (NOTE_MARK.test(note) && /\S/u.test(text[from - 1] ?? ' ') && /[\p{L}\p{N}]/u.test(text[to] ?? ' ')) return { reason: '删掉记号后前后两个词会连在一起，交人工' }
  const kept = without(text, cut)
  if (!kept.trim()) return { reason: '截完就空了，交人工' }
  const removed = nonBlank(text.slice(from, to)).map(line => line.trim())
  // On the line that stays, only whole labels in front of its first word may go.
  const label = text.slice(text.lastIndexOf('\n', to - 1) + 1, to)
  const numbered = !essay && edge === 'start' && isSegmentNumber(text, { start: from, before: text.slice(from, to) }, segmentNumber(jsonPointer))
  const own = !essay && edge === 'start' && text.slice(from, to) === `${OWN_LABEL}\n`
  if (edge === 'start' && label.trim() && !numbered && !(LABELS.test(label) && HAN.test(label))) return { reason: '截断处在一行中间，交人工' }
  if (edge === 'end' && !text.slice(from).startsWith('\n')) return { reason: '截断处在一行中间，交人工' }

  // The whole lines around the cut, the one that stays included, as the confirmed page has them.
  const first = edge === 'end' ? text.lastIndexOf('\n', from - 1) + 1 : text.lastIndexOf('\n', from) + 1
  const last = edge === 'end' ? text.length : (text.indexOf('\n', to) + 1 || text.length + 1) - 1
  // An earlier cut may have taken a cue or a mark off one of these lines.
  const run = nonBlank(text.slice(edge === 'start' ? 0 : first, last)).map(withoutCues)
  // A table never joins a transcript or an essay, so the lines above and below it count as neighbours too.
  const linesOf = kept => confirmation.documents.map(document => document.pages.flatMap(page => page.orderedItems.filter(kept).flatMap(item => nonBlank(item.text))))
  const table = ({ text: rows }) => HAN.test(rows) && !SPEAKER.test(rows) && !englishRuns(rows).length
    && nonBlank(rows).filter(line => line.includes(' | ')).length > 1
    && nonBlank(rows).every(line => line.includes(' | ') || /^\p{Script=Han}{1,8}$/u.test(line.trim()))
  // The page wraps a talk where the transcript runs on, so of a numbered line its printed first line is enough.
  const onPage = (printed, line) => printed === line || (numbered && line.startsWith(`${printed} `) && words(printed).length > 3)
  const pages = [...linesOf(() => true), ...linesOf(item => !table(item))]
  if (!own && !pages.some(lines => lines.some((_, at) => run.every((line, offset) => lines[at + offset] !== undefined && onPage(withoutCues(lines[at + offset]), line))))) {
    return { reason: '要删的字和确认稿里挨着的各行对不上' }
  }

  // The line that stays must be the first or last one of the text itself: one line too few is a cut in the wrong place.
  const left = nonBlank(without(blanked(text, target.corrections), cut).replaceAll('\0', ''))
  const edgeLine = edge === 'start' ? left[0] : left.at(-1)
  if (edge !== 'inside' && (HAN.test(edgeLine) || HEADING.test(edgeLine))) return { reason: `「${edgeLine.slice(0, 40)}」还没截干净` }
  // The other end may still wait for a cut of its own; a note between the lines that stay means this cut went too far out.
  const stays = nonBlank(kept)
  const far = edge === 'start' ? stays.reverse() : stays
  if (essay && far.slice(far.findIndex(line => !HAN.test(line) && !HEADING.test(line))).some(line => HAN.test(line))) return { reason: '截完的范文里还有中文行，交人工' }
  const { listening, groups } = materialization
  const refused = essay ? essayReason(removed, edge, { script: (listening?.transcript ?? []).flatMap(segment => nonBlank(segment.text)),
    passages: groups.filter(group => !group.writingTask).flatMap(group => strings(group)) })
    : removed.every(line => (edge === 'inside' ? !SPEAKER.test(line) && !englishRuns(line).length : numbered || isPrintedNote(line, { glosses: true }))) ? null : '要删的字像是录音内容，交人工'
  if (refused) return { reason: refused }

  const corrections = moveEdits(target.corrections, cut)
  if (!corrections) return { reason: '有一处更正跨过了要截断的地方' }
  const correct = shiftTo.bind(null, from)(target.corrections)
  const reviewed = applied(text, target.corrections)
  const reviewedCut = [correct, correct + applied(text.slice(from, to), target.corrections
    .filter(edit => edit.start >= from && edit.start + edit.before.length <= to).map(edit => ({ ...edit, start: edit.start - from }))).length]
  holder[field] = kept
  target.before = kept
  target.corrections = corrections
  // Every correction was in the part that went.
  if (!corrections.length && target.decision === 'correct') Object.assign(target, { decision: 'unchanged', note: '' })

  if (!essay) {
    const { segmentId } = holder
    if ((next.review.listeningInsertions ?? []).some(entry => entry.segmentId === segmentId)) return { reason: '这一段有补听进去的句子，交人工' }
    const own = (next.review.listeningEdits ?? []).filter(edit => edit.segmentId === segmentId)
    if (own.some(edit => edit.scope)) return { reason: '这一段改过说话人或整句，位置会错开，交人工' }
    // Listening edits stand on the text after its spelling corrections.
    const edits = moveEdits(own, reviewedCut, { trim: true })
    if (!edits) return { reason: '有一处听力更正跨过了要截断的地方' }
    if (own.length) next.review.listeningEdits = next.review.listeningEdits.flatMap(edit => (edit.segmentId === segmentId ? edits.splice(0, 1) : [edit]))
    const material = next.analysis?.materials?.[segmentId]
    if (material) {
      const before = applied(reviewed, own)
      const after = applied(without(reviewed, reviewedCut), next.review.listeningEdits?.filter(edit => edit.segmentId === segmentId) ?? [])
      const refusal = cutLecture(next.analysis, material, { before, after, edge, at: reviewedCut.map(place => shiftTo(place, own)), translationKeep, translationNote, translationNear, removed, numbered })
      if (refusal) return { reason: refusal }
    }
  }
  return { materialization: next.materialization, review: next.review, analysis: next.analysis, pointer: jsonPointer, removed, cut }
}

/**
 * The same cut for a transcript the server replays from the confirmed page (`listeningSourceDecision`, BUB-675): the
 * sealed source keeps the notes as printed, and the review takes them out as a `not_recorded` correction. The lecture
 * and the listening edits of `planned` already stand on the shorter text. Returns { reason } or the review.
 */
export function cutAsCorrection(review, { review: next, pointer, cut: [from, to] }, { reason }) {
  const { before, corrections } = review.targets.find(entry => entry.jsonPointer === pointer)
  const correction = { start: from, before: before.slice(from, to), after: '', category: 'not_recorded', certainty: 'unambiguous', reason }
  if (!isPrintedNoteRemoval(before, correction, segmentNumber(pointer))) return { reason: '听力原文由服务器照确认稿重放的卷，只删得掉整行的中文说明、词注，行内的停顿、播报括注、词注记号，和段首自己的题号' }
  const target = next.targets.find(entry => entry.jsonPointer === pointer)
  Object.assign(target, { before, decision: 'correct', note: [target.note, reason].filter(Boolean).join('；'),
    corrections: [...corrections.filter(edit => edit.start + edit.before.length <= from || edit.start >= to), correction].sort((a, b) => a.start - b.start) })
  return { review: { ...next, schemaVersion: TEXT_REVIEW_POLICY_V5 } }
}

/** Cuts the lecture of one transcript the same way; returns why it cannot. */
function cutLecture(analysis, material, { before, after, edge, at, translationKeep, translationNote, translationNear, removed, numbered }) {
  if (material.transcript !== before) return '听力讲评里的原文和源稿不同，交人工'
  const gone = before.length - after.length
  // A listening edit that already took part of the run along moves the place; the shorter text tells it then.
  const from = without(before, at) === after ? at[0] : edge === 'start' ? 0 : edge === 'end' ? after.length : [...before].findIndex((_, at) => before.slice(0, at) + before.slice(at + gone) === after)
  const to = from + gone
  if (from < 0 || without(before, [from, to]) !== after) return '听力讲评里的原文定不下同一处，交人工'
  const untranslated = edge === 'inside' && translationNote === null
  if (untranslated && removed.some(line => flat(material.translationZh ?? '').includes(flat(line)))) return '译文里也有要删的字，要写 translationNote'
  if (typeof material.translationZh === 'string' && !untranslated) {
    const cut = given(edge === 'inside' ? translationNote : translationKeep)
      ? rangeOf(material.translationZh, edge, { keep: translationKeep, note: translationNote, near: translationNear }) : null
    if (!cut) return '译文也要写明保留到哪里（translationKeep，段中括注写 translationNote）'
    const whole = material.translationZh
    material.translationZh = without(whole, cut)
    const lost = (material.sentences ?? []).find(({ zh, utf16Start, utf16End }) => zh && (utf16End <= from || utf16Start >= to)
      && flat(whole).includes(flat(zh)) && !flat(material.translationZh).includes(flat(zh)))
    if (lost) return `${lost.id} 的译文会一起删掉，translationKeep 写错了`
  }
  if (Array.isArray(material.sentences)) {
    const sentences = []
    for (const sentence of material.sentences) {
      const { utf16Start: start, utf16End: end } = sentence
      if (end <= from) sentences.push(sentence)
      else if (start >= to) sentences.push({ ...sentence, utf16Start: start - gone, utf16End: end - gone })
      else if (edge === 'inside' && start <= from && end >= to && end - start > gone) {
        // A cue or a mark inside a sentence: its words stay, and the caller times them again.
        const utf16End = end - gone
        sentences.push({ ...sentence, en: after.slice(start, utf16End), ...(sentence.zh && !untranslated ? { zh: sentence.zh.replace(translationNote, '').trim() } : {}), utf16End })
      } else if (numbered && start === 0 && end > to) {
        // The number was read into the first sentence.
        if (/^\s*\d/u.test(sentence.zh ?? '')) return `${sentence.id} 的译文也以数字开头，交人工`
        sentences.push({ ...sentence, en: after.slice(0, end - gone), utf16End: end - gone })
      } else if (!(start >= from && end <= to)) return `${sentence.id} 跨过了要截断的地方，交人工`
    }
    material.sentences = sentences
  }
  material.transcript = after
  // Whatever else the lecture says about this text must stand in what is kept.
  const rest = JSON.stringify([analysis.questions, material])
  if (removed.some(line => line.length > 8 && rest.includes(JSON.stringify(line).slice(1, -1)))) return '讲评还引着要删的字，交人工'
  return null
}
