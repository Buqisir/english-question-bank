// N1 (BUB-612): Chinese that people wrote about the paper — translations, lecture notes, paragraph summaries, the gist
// in the search metadata — and that repeats a mistake the paper has corrected (「2025年8月14日」 → 「2010年8月14日」).
// Quotes of the paper itself follow X1 on their own; this rule never touches them. A finding names the file, the words
// now, the words after and how many places say them, and a place count that differs stops it.
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { stableStringify } from '../../shared/paper-canonical/stable.mjs'
import { SEARCH_METADATA_FILE } from './lib-search-metadata-replay.mjs'

const SUMMARIES_FILE = 'paragraph-summaries-v1.json'
const CJK = /\p{Script=Han}/u
export const REVIEWED_NOTE_RULE = 'N1.reviewed-note'
const points = text => Array.from(text)

/** Replaces every `before` in a text; `move` maps an old code point offset to the new text, null inside a changed part. */
export function replaceNote(text, before, after) {
  const [old, from, to] = [text, before, after].map(points)
  // Only the part that differs counts as changed, so a range may start or end inside the words both share.
  let head = 0
  while (head < Math.min(from.length, to.length) && from[head] === to[head]) head++
  let tail = 0
  while (tail < Math.min(from.length, to.length) - head && from.at(-1 - tail) === to.at(-1 - tail)) tail++
  const spans = []
  const out = []
  for (let at = 0; at < old.length;) {
    if (from.every((char, index) => old[at + index] === char)) {
      spans.push([at + head, at + from.length - tail])
      out.push(...to)
      at += from.length
    } else out.push(old[at++])
  }
  const shift = to.length - from.length
  const move = (offset, closes = false) => (spans.some(([start, end]) => offset > start && offset < end) ? null
    : offset + shift * spans.filter(([start, end]) => (start === end ? start < offset || (closes && start === offset) : end <= offset)).length)
  return { text: out.join(''), move, count: spans.length }
}

const strings = value => (typeof value === 'string' ? [value]
  : value && typeof value === 'object' ? Object.values(value).flatMap(strings) : [])

const editAll = (value, before, after) => (typeof value === 'string' ? replaceNote(value, before, after).text
  : Array.isArray(value) ? value.map(entry => editAll(entry, before, after))
    : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, editAll(entry, before, after)])) : value)

// A range of the old text, as it stands in the new one; null when it ends inside the changed words.
function moved(range, { text, move }) {
  const [start, end] = [move(range.start), move(range.end, true)]
  return start === null || end === null ? null : { ...range, start, end, quote: points(text).slice(start, end).join('') }
}

// The paragraphs of a translation quote it by offset, and the annotations quote those paragraphs by offset.
function moveTranslation(old, group, before, after) {
  const { translation, annotations = [] } = old.teachingContent ?? {}
  if (typeof old.fullTranslationZh !== 'string' || !translation?.paragraphs) return true
  const full = replaceNote(old.fullTranslationZh, before, after)
  const paragraphs = translation.paragraphs.map(paragraph => moved(paragraph, full))
  const inside = new Map(translation.paragraphs.map(({ paragraphId, quote }) => [paragraphId, replaceNote(quote, before, after)]))
  const ranges = annotations.map(annotation => annotation.translationRanges?.map(range => (
    range.textId === translation.textId && inside.has(range.paragraphId) ? moved(range, inside.get(range.paragraphId)) : range)))
  if (paragraphs.includes(null) || ranges.some(list => list?.includes(null))) return false
  group.teachingContent.translation.paragraphs = paragraphs
  ranges.forEach((list, index) => { if (list) group.teachingContent.annotations[index].translationRanges = list })
  return true
}

/**
 * detail: { file, before, after, places, reason, ownerRef | coordinatorRef }. `paperTexts` is all the paper prints.
 * Returns { reason }, or { document } — a new copy.
 */
export function planReviewedNote({ document, paperTexts }, finding) {
  const { file, before, after, places, reason, ownerRef, coordinatorRef } = finding.detail ?? {}
  if (typeof reason !== 'string' || !CJK.test(reason)) return { reason: '改动要写中文理由' }
  if (![ownerRef, coordinatorRef].some(ref => typeof ref === 'string' && ref.trim())) return { reason: '要写明依据（detail.ownerRef 或 coordinatorRef）' }
  if (typeof before !== 'string' || !CJK.test(before) || typeof after !== 'string' || !after.trim() || before === after) return { reason: '现在和应为都要写，现在的话里要有中文' }
  if (!Number.isInteger(places) || places < 1) return { reason: '要写明这句话在文件里有几处（detail.places）' }
  if (!document) return { reason: `这份卷没有 ${file}` }
  if (paperTexts.some(text => text.includes(before))) return { reason: '这是卷面上印的字，用 X1 改' }
  const found = strings(document).reduce((sum, text) => sum + replaceNote(text, before, after).count, 0)
  if (found !== places) return { reason: `${file} 里这句话有 ${found} 处，不是 ${places} 处` }
  const edited = editAll(document, before, after)
  const followed = Object.keys(document.groups ?? {}).every(key => moveTranslation(document.groups[key], edited.groups[key], before, after))
  return followed ? { document: edited } : { reason: '译文段落或标注的起止落在要改的字中间' }
}

/** Runs the N1 findings on a bundle: lectures change in `documents`, which the caller writes; the other two files here. */
export function applyReviewedNotes({ bundle, findings, documents, fixed, refuse, paperTexts }) {
  const printed = strings(paperTexts())
  const done = []
  for (const finding of findings) {
    const { file, before, after, reason, ownerRef, coordinatorRef } = finding.detail ?? {}
    const beside = [SUMMARIES_FILE, SEARCH_METADATA_FILE].includes(file)
    if (!beside && !/^analysis-[a-z-]+\.json$/u.test(file ?? '')) refuse(finding.key, 'detail.file 只收讲评、段落大意和检索元数据三类文件')
    const target = path.join(bundle, file)
    const document = beside ? existsSync(target) && JSON.parse(readFileSync(target, 'utf8')) : documents[file]
    const planned = planReviewedNote({ document, paperTexts: printed }, finding)
    if (planned.reason) refuse(finding.key, planned.reason)
    if (beside) writeFileSync(target, file === SEARCH_METADATA_FILE ? `${stableStringify(planned.document)}\n` : `${JSON.stringify(planned.document, null, 2)}\n`)
    else documents[file] = planned.document
    fixed.push(finding.key)
    done.push({ key: finding.key, file, before, after, reason, ...(ownerRef ? { ownerRef } : {}), ...(coordinatorRef ? { coordinatorRef } : {}) })
  }
  return done
}
