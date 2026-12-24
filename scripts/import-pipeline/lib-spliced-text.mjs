// Text that the import ran on to a listening transcript or a model essay (BUB-635): exam instructions,
// question-type notes and glosses on the first, marking rules or a whole answer key on the second.
// The run is cut off and nothing is written in its place; the confirmed page text keeps it on record.
export const SPLICED_TEXT_RULE = 'O3.spliced-text'

const TARGET = /^\/(?:listening\/transcript\/\d+\/text|groups\/\d+\/writingTask\/officialModelAnswer)$/u
const HAN = /\p{Script=Han}/u
const SPEAKER = /(?:^|[^A-Za-z])(?:[A-Z][A-Za-z]*|Speaker \d+)\s*[:：]/u
// Printed headings without a word of Chinese that stand right above the spoken or written text.
const HEADING = /^\W*(?:Text\s*\d+|(?:(?:One|A)\s+)?possible\s+versions?(?:\s*\d+)?)\W*$/iu
// Below this heading an essay's page goes on with the script or the answer notes, which hold English lines of their own.
const KEY = /^[^A-Za-z]*(?:听力(?:原文|材料|录音|部分)|参考答案|答案|解析|详解)[^A-Za-z]*$/u
// A lone answer in the notes ("65. an").
const ANSWER = /^\s*\d{1,2}\s*[.．]\s*[A-Za-z’' -]{1,30}$/u
// A note on one question ("59. is thought 被动语态…").
const ITEM = /^\s*(?:2[1-9]|[3-9]\d)\s*[.．]/u
const GLOSS = /^[◆★●※]/u
// A row of the scoring table: 「3」「11-15」.
const SCORE = /^\d{1,2}(?:\s*[-–—~～]\s*\d{1,2})?$/u
// Letters that are part of a Chinese sentence: the options of 「题中所给的A、B、C三个选项」, 「AI学习工具」.
const INITIALS = /(?<=[\p{Script=Han}、])[A-Z]{1,3}(?=[\p{Script=Han}、])|(?<=（\d{1,2}）)[A-Z]{1,3}(?=\p{Script=Han})/gu
// A proper name in brackets that its Chinese goes on to define: 「剑桥大学（University of Cambridge），是…」.
const NAME = /(?<=\p{Script=Han})（[A-Z][a-z]+(?: (?:of|the|and|[A-Z][a-z]+)){0,4}）(?=，是)/gu
const NOTE = /^(?:（[^（）]*）|\([^()]*\))$/u
const LABELS = /^(?:【[^【】]*】|（[^（）]*）|\([^()]*\)|\s)+$/u
const given = value => typeof value === 'string' && value.trim() === value && value !== ''
const onlyAt = (text, part) => {
  const at = text.indexOf(part)
  return at < 0 || text.indexOf(part, at + 1) >= 0 ? -1 : at
}
const without = (text, [from, to]) => text.slice(0, from) + text.slice(to)
const flat = text => text.replace(/\s+/gu, '')
const nonBlank = text => text.split('\n').filter(line => line.trim())
const letters = text => text.normalize('NFKC').replace(/\(\d+\)/gu, '').replace(/[^A-Za-z0-9]/gu, '').toLowerCase()
const words = text => text.normalize('NFKC').toLowerCase().match(/[a-z]+(?:[’'-][a-z]+)*/gu) ?? []
const wordPairs = text => words(text).slice(1).map((word, at) => `${words(text)[at]} ${word}`)
const englishRuns = text => text.replace(/\(\d+\)/gu, ' ').split(/\p{Script=Han}|[“”"…]|\.{2,}|\. \. ?/u)
  .filter(run => words(run).length >= 6)

// What to take out of `text`: before `keep`, after it, or one bracketed note inside.
function rangeOf(text, edge, { keep, note }) {
  const at = onlyAt(text, edge === 'inside' ? note : keep)
  if (at < 0) return null
  if (edge === 'start') return [0, at]
  if (edge === 'end') return [at + keep.length, text.length]
  // A line of its own goes whole; the space that set a note off goes with it.
  if (text[at - 1] === '\n' && text[at + note.length] === '\n') return [at - 1, at + note.length]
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

// A note of the page: a heading, or a line that opens in Chinese (or with its number or bracket) and holds at most
// two English words outside quotation marks and Chinese brackets. A transcript also has glosses (「◆ …」「sharp【…】」).
function isNote(printed, { glosses = false } = {}) {
  // Any other English in the line, and its capitals count as English too.
  const chinese = printed.replace(INITIALS, '，')
  const line = /[A-Za-z]/u.test(chinese) ? printed : chinese
  if (HEADING.test(line)) return true
  if (!HAN.test(line) || SPEAKER.test(line)) return false
  const aside = /（[^（）]*）|\([^()]*\)|【[^【】]*】|“[^“”]*”/gu
  if ((line.match(aside) ?? []).some(part => englishRuns(part).length)) return false
  const plain = (glosses && GLOSS.test(line) ? line.replace(NAME, '，') : line).replace(aside, part => (HAN.test(part) || part.startsWith('“') ? '，' : part))
  if (/[A-Za-z][.!?][^\p{L}]*$/u.test(plain)) return false
  if (glosses && GLOSS.test(line)) {
    const at = plain.search(/\p{Script=Han}|，/u)
    return words(plain.slice(0, at)).length <= 8 && words(plain.slice(at)).length < 3
  }
  // Behind a label (「（称呼）Dear Peter,」) the line is the text's own.
  if (/^(?:【[^【】]*】|（[^（）]*）|\([^()]*\)|\s)+[^\p{L}]*[A-Za-z]/u.test(line)) return false
  if (glosses && /^[A-Za-z’'-]+(?: [A-Za-z’'-]+)?【/u.test(line)) return words(plain).length < 3
  return /^\W*(?:Text\s*\d+)?[^A-Za-z]*\p{Script=Han}/u.test(line) && words(plain).length < 3
}

/**
 * Why the removed lines may hold words of the essay, or null. Under a KEY heading the notes quote the passages and
 * print the script again, so English there must be found in the script or the passages, never in the writing task.
 */
function essayReason(removed, edge, { script, passages }) {
  const key = edge === 'end' ? removed.findIndex(line => KEY.test(line)) : -1
  const notes = key < 0 ? removed : removed.slice(0, key)
  const stray = notes.find(line => !SCORE.test(line) && !isNote(line))
  if (stray !== undefined) return `「${stray.slice(0, 40)}」不是中文说明，可能是范文正文，交人工`
  const spoken = new Set(script.map(letters))
  const printed = passages.map(letters)
  const pairs = new Set(passages.flatMap(wordPairs))
  // In a note on a gap the quotation has the answer filled in, so most of its word pairs are looked for instead.
  const quoted = run => printed.some(text => text.includes(letters(run)))
    || wordPairs(run).filter(pair => pairs.has(pair)).length * 2 >= wordPairs(run).length
  const own = key < 0 ? undefined : removed.slice(key).find(line => !KEY.test(line) && !isNote(line) && !ANSWER.test(line) && !(HAN.test(line) && ITEM.test(line)) && !spoken.has(letters(line))
    && !(HAN.test(line) ? englishRuns(line).every(quoted) : words(line).length >= 6 && printed.some(text => text.includes(letters(line)))))
  return own === undefined ? null : `「${own.slice(0, 40)}」在听力原文和短文里找不到，可能是范文正文，交人工`
}

/**
 * Plans one cut. detail: { jsonPointer, edge: 'start' | 'end', keep, translationKeep?, reason, ownerRef? | coordinatorRef? }: `keep` is
 * the first (start) or last (end) words that stay. A bracketed note inside a transcript is
 * { edge: 'inside', note, translationNote? }; so is a line that opens at least three pages. What goes must stand on the confirmed page line for line,
 * next to the line that stays. Returns { reason } when that cannot be proved, else new copies.
 */
export function planSplicedCut({ materialization, confirmation, review, analysis = null }, finding) {
  const { jsonPointer, edge, keep, note, translationKeep, translationNote, reason, ownerRef, coordinatorRef } = finding.detail ?? {}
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
  const cut = rangeOf(text, edge, { keep, note })
  if (!cut || cut[0] === cut[1]) return { reason: '保留的字在原文里定不下唯一一处，或者没有要删的' }
  const [from, to] = cut
  if (edge === 'inside' && !(NOTE.test(note) && HAN.test(note))
    && !(text[from] === '\n' && isPageMark(note, nonBlank(text.slice(to))[0]?.trim(), confirmation))) {
    return { reason: '段中只删带中文的整个括注，或独占一行、好几页页首都有的那行字（note）' }
  }
  const kept = without(text, cut)
  if (!kept.trim()) return { reason: '截完就空了，交人工' }
  const removed = nonBlank(text.slice(from, to)).map(line => line.trim())
  // On the line that stays, only whole labels in front of its first word may go.
  const label = text.slice(text.lastIndexOf('\n', to - 1) + 1, to)
  if (edge === 'start' && label.trim() && !(LABELS.test(label) && HAN.test(label))) return { reason: '截断处在一行中间，交人工' }
  if (edge === 'end' && !text.slice(from).startsWith('\n')) return { reason: '截断处在一行中间，交人工' }

  // The whole lines around the cut, the one that stays included, as the confirmed page has them.
  const first = edge === 'end' ? text.lastIndexOf('\n', from - 1) + 1 : text.lastIndexOf('\n', from) + 1
  const last = edge === 'end' ? text.length : (text.indexOf('\n', to) + 1 || text.length + 1) - 1
  const run = nonBlank(text.slice(edge === 'start' ? 0 : first, last))
  // A table never joins a transcript or an essay, so the lines above and below it count as neighbours too.
  const linesOf = kept => confirmation.documents.map(document => document.pages.flatMap(page => page.orderedItems.filter(kept).flatMap(item => nonBlank(item.text))))
  const table = ({ text: rows }) => HAN.test(rows) && !SPEAKER.test(rows) && !englishRuns(rows).length
    && nonBlank(rows).filter(line => line.includes(' | ')).length > 1
    && nonBlank(rows).every(line => line.includes(' | ') || /^\p{Script=Han}{1,8}$/u.test(line.trim()))
  const pages = [...linesOf(() => true), ...linesOf(item => !table(item))]
  if (!pages.some(lines => lines.some((_, at) => run.every((line, offset) => lines[at + offset] === line)))) {
    return { reason: '要删的字和确认稿里挨着的各行对不上' }
  }

  // The line that stays must be the first or last one of the text itself: one line too few is a cut in the wrong place.
  const edgeLine = edge === 'start' ? nonBlank(kept)[0] : nonBlank(kept).at(-1)
  if (edge !== 'inside' && (HAN.test(edgeLine) || HEADING.test(edgeLine))) return { reason: `「${edgeLine.slice(0, 40)}」还没截干净` }
  // The other end may still wait for a cut of its own; a note between the lines that stay means this cut went too far out.
  const stays = nonBlank(kept)
  const far = edge === 'start' ? stays.reverse() : stays
  if (essay && far.slice(far.findIndex(line => !HAN.test(line) && !HEADING.test(line))).some(line => HAN.test(line))) return { reason: '截完的范文里还有中文行，交人工' }
  const { listening, groups } = materialization
  const refused = essay ? essayReason(removed, edge, { script: (listening?.transcript ?? []).flatMap(segment => nonBlank(segment.text)),
    passages: groups.filter(group => !group.writingTask).flatMap(group => strings(group)) })
    : removed.every(line => (edge === 'inside' ? !SPEAKER.test(line) && !englishRuns(line).length : isNote(line, { glosses: true }))) ? null : '要删的字像是录音内容，交人工'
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
      const refusal = cutLecture(next.analysis, material, { before, after, edge, translationKeep, translationNote, removed })
      if (refusal) return { reason: refusal }
    }
  }
  return { materialization: next.materialization, review: next.review, analysis: next.analysis, pointer: jsonPointer, removed }
}

/** Cuts the lecture of one transcript the same way; returns why it cannot. */
function cutLecture(analysis, material, { before, after, edge, translationKeep, translationNote, removed }) {
  if (material.transcript !== before) return '听力讲评里的原文和源稿不同，交人工'
  const gone = before.length - after.length
  const from = edge === 'start' ? 0 : edge === 'end' ? after.length : [...before].findIndex((_, at) => before.slice(0, at) + before.slice(at + gone) === after)
  const to = from + gone
  if (from < 0 || without(before, [from, to]) !== after) return '听力讲评里的原文定不下同一处，交人工'
  if (typeof material.translationZh === 'string') {
    const cut = given(edge === 'inside' ? translationNote : translationKeep)
      ? rangeOf(material.translationZh, edge, { keep: translationKeep, note: translationNote }) : null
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
      else if (!(start >= from && end <= to)) return `${sentence.id} 跨过了要截断的地方，交人工`
    }
    material.sentences = sentences
  }
  material.transcript = after
  // Whatever else the lecture says about this text must stand in what is kept.
  const rest = JSON.stringify([analysis.questions, material])
  if (removed.some(line => line.length > 8 && rest.includes(JSON.stringify(line).slice(1, -1)))) return '讲评还引着要删的字，交人工'
  return null
}
