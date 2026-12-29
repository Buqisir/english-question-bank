// Where an agreed change to a printed error stands in the text as printed (BUB-754). A verdict quotes the text
// as it reads now, after every other correction; the text review corrects the printed text. The change is
// found once in the text of today, carried back through the corrections already made, and kept as an
// `anchor` with the printed words around it, so later changes beside it can neither move nor hide it.
import { enumerateSpellingTargets, isOwnerEdit, isSourceMarkCorrection } from '../../server/paper-import/spellingReview.mjs'

const atPointer = (value, pointer) => pointer.split('/').slice(1).reduce((node, key) => node?.[key], value)
const wordy = value => /(?!\p{Script=Han})[\p{L}\p{N}]/u.test(value ?? '')
const cuts = (text, at) => wordy(text[at - 1]) && wordy(text[at])
const glyphs = value => value.replace(/[.*+?^${}()|[\]\\/]/gu, '\\$&').replace(/["“”]/gu, '["“”]').replace(/['‘’`]/gu, "['‘’`]")
  .replace(/\s*[‐-―−-]+\s*/gu, '\\s*[‐-―−-]+\\s*').replace(/\s+/gu, '\\s+')
const spansOf = (text, wording) => [...text.matchAll(new RegExp(glyphs(wording.trim()), 'gu'))]
  .map(match => [match.index, match.index + match[0].length]).filter(span => !span.some(at => cuts(text, at)))
const plain = value => value.replace(/["“”]/gu, '"').replace(/['‘’`]/gu, "'").replace(/[‐-―−-]+/gu, '-').replace(/\s+/gu, '')

/** Every text of the paper: as printed, the corrections the last text review made, and as it reads now. */
export function printedTexts(materialization, review = null) {
  const reviewed = new Map((review?.targets ?? []).map(target => [target.jsonPointer, target]))
  return new Map(enumerateSpellingTargets(materialization).map(({ jsonPointer, before: now }) => {
    const { before = now, corrections = [] } = reviewed.get(jsonPointer) ?? {}
    let text = '', end = 0
    for (const { start, before: old, after } of corrections) {
      text += before.slice(end, start) + after
      end = start + old.length
    }
    return [jsonPointer, { now, before, corrections, known: text + before.slice(end) === now }]
  }))
}

// An underline or a blank cuts a paragraph into several texts; words are looked for in the whole of it.
function paragraphs(materialization, pointers, textOf) {
  const numbers = new Map(materialization.groups.flatMap(({ questions }) => questions).map(({ blankId, canonicalNumber }) => [blankId, canonicalNumber]))
  const done = new Set(), found = []
  for (const pointer of pointers) {
    const parent = pointer.match(/^(.*\/content)\/\d+\/text$/u)?.[1]
    if (done.has(parent ?? pointer)) continue
    done.add(parent ?? pointer)
    const pieces = []
    let text = ''
    for (const [index, item] of (parent ? atPointer(materialization, parent) : [null]).entries()) {
      const own = parent ? `${parent}/${index}/text` : pointer
      const value = !item || item.kind === 'text' ? textOf(own) ?? '' : item.kind === 'blank_ref' ? `__${numbers.get(item.blankId)}__` : '\uFFFC'
      if (!item || item.kind === 'text') pieces.push({ pointer: own, start: text.length, end: text.length + value.length })
      text += value
    }
    found.push({ text, pieces })
  }
  return found
}

/** The run of words that changes, and all that stands before it in `now`; or null when it is not one run clear of blanks. */
export function changedWords(now, fixed) {
  const BLANK = /(__\d+__)/u, [old, next] = [now.trim(), fixed.trim()].map(value => value.split(BLANK))
  const changed = old.flatMap((part, index) => part === next[index] ? [] : [index])
  if (old.length !== next.length || changed.length !== 1 || changed[0] % 2) return null
  const [left, right] = [old[changed[0]], next[changed[0]]].map(value => value.trim().split(/\s+/u))
  let start = 0, end = 0
  const inner = words => words.slice(start, words.length - end).join(' ')
  while (start < Math.min(left.length, right.length) && left[start] === right[start]) start += 1
  while (end < Math.min(left.length, right.length) - start && left.at(-1 - end) === right.at(-1 - end)) end += 1
  while ((!/[A-Za-z]/u.test(inner(left)) || !inner(right)) && (start || end)) start ? start -= 1 : end -= 1
  const edit = { lead: old.slice(0, changed[0]).join('') + left.slice(0, start).join(' '), quote: inner(left), after: inner(right) }
  // The given word of a blank stands in brackets, which stay out of the change.
  if (/^[(（]/u.test(edit.quote) && edit.after[0] === edit.quote[0]) Object.assign(edit, { lead: edit.lead + edit.quote[0], quote: edit.quote.slice(1), after: edit.after.slice(1) })
  const close = edit.quote.match(/[)）][.,;:!?]*$/u)?.[0]
  if (close && edit.after.endsWith(close)) Object.assign(edit, { quote: edit.quote.slice(0, -close.length), after: edit.after.slice(0, -close.length) })
  return edit
}

// A range of the text as it reads now, over the printed text. A correction it meets is taken in whole.
function toPrinted({ now, before, corrections }, start, end) {
  let shift = 0
  const placed = corrections.map(correction => {
    const from = correction.start + shift
    shift += correction.after.length - correction.before.length
    return { ...correction, from, to: from + correction.after.length, moved: shift, stop: correction.start + correction.before.length }
  })
  const met = placed.filter(({ from, to }) => from < end && to > start), [head, tail] = [met[0], met.at(-1)]
  const back = at => at - (placed.filter(({ to }) => to <= at).at(-1)?.moved ?? 0)
  const first = head?.from < start ? head.from : start, last = tail?.to > end ? tail.to : end
  const from = head?.from <= start ? head.start : back(start), to = tail?.to >= end ? tail.stop : end - (placed.filter(correction => correction.from < end).at(-1)?.moved ?? 0)
  return { start: from, before: before.slice(from, to), lead: now.slice(first, start), tail: now.slice(end, last), met }
}

const AROUND = 40
const STANDING_REF = 'cmsg_01CyYXScK5TKGqhaHmnFCe5F5DZfcqvY1pgyxeZdpULKfx' // Owner 2026-12-28: marks and case are always put right.
/** The anchor of `now` → `fixed` in one place of the paper: { anchor } or { fault }. */
export function anchorOf({ now, fixed, marksOnly, ownerRef }, { materialization, texts, pointers }) {
  const words = changedWords(now, fixed)
  if (!words) return { fault: '只改一处，不碰空位；缩短 now 和 fixed' }
  const all = paragraphs(materialization, pointers, pointer => texts.get(pointer)?.now)
  let found = all.flatMap(paragraph => spansOf(paragraph.text, now).map(span => ({ paragraph, span })))
  // A word added at the edge leaves the old wording inside the new one.
  if (found.length > 1) found = found.filter(({ paragraph, span: [start, end] }) => !spansOf(paragraph.text, fixed).some(span => span[0] <= start && end <= span[1]))
  if (found.length !== 1) return { fault: found.length ? 'now 不止一处，前后多带几个词' : 'now 要在同一段里，照现在的原话抄' }
  const [{ paragraph, span: [from, until] }] = found, held = paragraph.text.slice(from, until)
  const [inside] = spansOf(held, words.quote).filter(([start]) => plain(held.slice(0, start)) === plain(words.lead))
  if (!inside) return { fault: '要改的词认不准，缩短 now 和 fixed' }
  const [start, end] = inside.map(at => at + from), piece = paragraph.pieces.find(({ start: at, end: stop }) => at <= start && end <= stop)
  if (!piece) return { fault: '要改的词被下划线、加粗或空位切开，改不进去：先对原页看划线范围录得对不对' }
  const text = texts.get(piece.pointer)
  if (!text.known) return { fault: '这段听力按录音另改过，程序对不回原卷的位置：改录音定稿' }
  const printed = toPrinted(text, start - piece.start, end - piece.start)
  let after = printed.lead + words.after + printed.tail
  if (/’/u.test(text.before) || !/'/u.test(text.before)) after = after.replace(/(?<=\p{L})'/gu, '’')
  if (after === printed.before) return { fault: '原卷印的就是 fixed 的样子，别处的改动把它变了：查校对记的标点' }
  const category = marksOnly && isSourceMarkCorrection(printed.before, after) ? 'source_mark' : isOwnerEdit(printed.before, after) ? 'owner_edit' : null
  if (!category) return { fault: '改动要在 60 个字符以内，不碰空位和括号；缩短 now 和 fixed' }
  const [whole] = paragraphs(materialization, [piece.pointer], pointer => texts.get(pointer)?.before)
  const at = whole.pieces.find(({ pointer }) => pointer === piece.pointer).start + printed.start, stop = at + printed.before.length
  return { anchor: { of: `${now}\n${fixed}`, pointer: piece.pointer, start: printed.start, before: printed.before, after, category,
    ...(category === 'owner_edit' ? { ownerRef: marksOnly ? printed.met.find(({ ownerRef: given }) => given)?.ownerRef ?? STANDING_REF : ownerRef } : {}),
    left: whole.text.slice(Math.max(0, at - AROUND), at), right: whole.text.slice(stop, stop + AROUND) } }
}

/** Where an anchor stands in the printed text: the same words with the same words around them, nowhere else. */
export function findAnchor(anchor, { materialization, printedOf, pointers }) {
  const { left, before, right } = anchor, found = []
  for (const { text, pieces } of paragraphs(materialization, [...new Set([anchor.pointer, ...pointers])].filter(pointer => printedOf(pointer) !== undefined), printedOf)) {
    const wanted = left + before + right
    for (let index = text.indexOf(wanted); index !== -1; index = text.indexOf(wanted, index + 1)) {
      const start = index + left.length, end = start + before.length
      if ((left.length < AROUND && index) || (right.length < AROUND && end + right.length !== text.length)) continue
      const piece = pieces.find(({ start: at, end: stop }) => at <= start && end <= stop)
      if (piece) found.push({ pointer: piece.pointer, start: start - piece.start })
    }
  }
  return found.find(({ pointer, start }) => pointer === anchor.pointer && start === anchor.start) ?? (found.length === 1 ? found[0] : null)
}

/** The same words kept a second time, a writing task's material or the given word of a blank: { spots, missed }. */
export function repeatsOf({ left, before, right }, pointers, printedOf) {
  const spots = [], missed = []
  const given = `${left.slice(Math.max(left.lastIndexOf('('), left.lastIndexOf('（')) + 1)}${before}${right.split(/[)）]/u)[0]}`
  const bracketed = /[(（]/u.test(left) && /[)）]/u.test(right) && !/[)）]/u.test(left.slice(Math.max(left.lastIndexOf('('), left.lastIndexOf('（'))))
  const pre = left.split(/\s+/u).slice(-3).join(' '), post = right.split(/\s+/u).slice(0, 3).join(' ')
  for (const pointer of pointers) {
    const text = printedOf(pointer) ?? ''
    if (pointer.endsWith('/prompt')) {
      if (bracketed && text === given) spots.push({ pointer, start: given.length - right.split(/[)）]/u)[0].length - before.length })
      continue
    }
    const near = spansOf(text, before).filter(([start, end]) => {
      const [ahead, behind] = [plain(text.slice(0, start)).slice(-12), plain(text.slice(end)).slice(0, 12)]
      return (ahead || behind) && (plain(pre).endsWith(ahead) || ahead.endsWith(plain(pre))) && (plain(post).startsWith(behind) || behind.startsWith(plain(post)))
    })
    if (near.length === 1 && text.slice(...near[0]) === before) spots.push({ pointer, start: near[0][0] })
    else if (near.length) missed.push(pointer)
  }
  return { spots, missed }
}
