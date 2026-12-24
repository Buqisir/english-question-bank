// O4 (BUB-612): a few Chinese words of another part of the page (a player hint, the end of the
// instructions) that the import left in a listening stem or ran on to the start of a passage
// (2022 新高考 I 卷 「【此处可播放相关音频，请去附件查看】」, 常州 2026-01 「最佳选项。」).
// They are cut off and nothing is written in their place; the confirmed page text keeps them on record.
import { BLOCK_POINTER } from './lib-table-image.mjs'

export const STRAY_TEXT_RULE = 'O4.stray-text'

const STEM = /^\/listening\/questions\/\d+\/stem$/u
const PASSAGE_RUN = /^\/groups\/(\d+)\/blocks\/0\/content\/0\/text$/u
// A writing task is set in Chinese: what stands first there is the question itself.
const ENGLISH_PASSAGES = new Set(['reading', 'seven-choices', 'cloze', 'grammar-fill'])
const HAN = /\p{Script=Han}/u
const LATIN = /\p{Script=Latin}/u
const given = value => typeof value === 'string' && value !== '' && value.trim() === value
const flat = value => value.replace(/\s+/gu, '')

/**
 * Plans one finding (detail: { jsonPointer, edge: 'start' | 'end', remove, reason }).
 * Returns { reason } when it cannot be done exactly, else new copies of the documents it changes.
 */
export function planStrayText({ materialization, review, report, summaries }, finding) {
  const { jsonPointer, edge, remove, reason } = finding.detail ?? {}
  if (!given(jsonPointer) || !given(remove) || !['start', 'end'].includes(edge)) return { reason: '没给出要删的位置和原文（jsonPointer、edge、remove）' }
  if (typeof reason !== 'string' || !HAN.test(reason)) return { reason: '改动要写中文理由' }
  if (!STEM.test(jsonPointer) && !(PASSAGE_RUN.test(jsonPointer) && edge === 'start')) return { reason: '只删听力题干两头和短文开头的文字' }
  // The papers print these places in English: Chinese alone is certainly not theirs, English may be.
  if (!HAN.test(remove) || LATIN.test(remove)) return { reason: '要删的只能是中文提示，带英文的交人工' }
  const lead = materialization.groups[jsonPointer.match(PASSAGE_RUN)?.[1]]
  if (lead && !(ENGLISH_PASSAGES.has(lead.family) && lead.blocks[0]?.kind === 'paragraph' && lead.blocks[0].role === 'body')) return { reason: '只删阅读、七选五、完形、语法填空正文开头的提示，标题和写作题交人工' }
  const next = structuredClone({ materialization, review, report, summaries })
  const keys = jsonPointer.split('/').slice(1)
  const key = keys.pop()
  const holder = keys.reduce((value, name) => value?.[name], next.materialization)
  const target = next.review.targets.find(entry => entry.jsonPointer === jsonPointer)
  const text = holder?.[key]
  // A paragraph with no English in it is not a target of the text review.
  if (edge === 'start' && remove === text && PASSAGE_RUN.test(jsonPointer) && (!target || target.before === text)) return dropFirstParagraph(next, { jsonPointer, corrections: target?.corrections ?? [] }, remove)
  if (typeof text !== 'string' || target?.before !== text) return { reason: `${jsonPointer} 在源稿和原文审查里对不上` }
  if (!(edge === 'start' ? text.startsWith(remove) : text.endsWith(remove))) return { reason: '要删的文字不在这一处的开头或末尾，可能已改过' }
  const kept = edge === 'start' ? text.slice(remove.length).trimStart() : text.slice(0, -remove.length).trimEnd()
  if (!LATIN.test(kept)) return { reason: '删完没有英文正文了，交人工' }
  const from = edge === 'start' ? text.length - kept.length : 0
  if (target.corrections.some(({ start, before }) => start < from || start + before.length > from + kept.length)) return { reason: '要删的文字里已有更正，交人工' }
  target.corrections = target.corrections.map(entry => ({ ...entry, start: entry.start - from }))
  target.before = kept
  holder[key] = kept
  // A correction record of words that are gone has nothing left to point at.
  if (next.report) {
    next.report.entries = next.report.entries.filter(entry => entry.materializationTarget?.jsonPointer !== jsonPointer
      || typeof entry.after !== 'string' || flat(kept).includes(flat(entry.after)) || !flat(text).includes(flat(entry.after)))
  }
  return { ...next, pointer: jsonPointer, removed: remove, ...(lead ? { blockId: lead.blocks[0].blockId } : { stem: Number(keys[2]) }) }
}

// The hint is a paragraph of its own above the passage: the paragraph goes, and those below move up one.
function dropFirstParagraph(next, target, removed) {
  const [, group] = target.jsonPointer.match(BLOCK_POINTER)
  const { blocks } = next.materialization.groups[group]
  const [first, below] = blocks
  if (first.content.length !== 1 || below?.kind !== 'paragraph') return { reason: '只删短文最前面独占一段的提示' }
  if (target.corrections.length) return { reason: '要删的文字里已有更正，交人工' }
  const inGroup = pointer => pointer?.match(BLOCK_POINTER)?.[1] === group
  const own = pointer => inGroup(pointer) && pointer.match(BLOCK_POINTER)[2] === '0'
  const moved = pointer => inGroup(pointer) ? pointer.replace(BLOCK_POINTER, (_, name, at) => `/groups/${name}/blocks/${Number(at) - 1}`) : pointer
  blocks.shift()
  next.review.targets = next.review.targets.filter(entry => !own(entry.jsonPointer)).map(entry => ({ ...entry, jsonPointer: moved(entry.jsonPointer) }))
  if (next.report) {
    next.report.entries = next.report.entries.filter(entry => !own(entry.materializationTarget?.jsonPointer))
    for (const { materializationTarget } of next.report.entries) {
      if (materializationTarget?.jsonPointer) materializationTarget.jsonPointer = moved(materializationTarget.jsonPointer)
    }
  }
  for (const entry of next.summaries?.groups ?? []) entry.paragraphs = entry.paragraphs.filter(({ paragraphId }) => paragraphId !== first.blockId)
  return { ...next, removed, blockId: first.blockId, paragraph: true }
}
