// ADR-0031: a paragraph join changes the Canonical paper only. paper-asset.json keeps the halves the
// OCR read, while the paper shows (and the analysis addresses) the whole paragraph. Everything that
// lays an analysis on an asset passage reads the passage through here, so the two agree (BUB-629:
// 太原 2025 二模's whole cloze lecture read 「解析未发布」 because blank 51 sat in another half).

import { resolveCanonicalConsumerOccurrence, selectConsumerGroupMode } from '../paper-canonical/consumerProjection.mjs'

const codePoints = text => Array.from(text).length
const SOURCE_INLINE = /^text:(.+):\d+(?::run-\d+)?$/u
const SEPARATOR_INLINE = /^text:paragraph-join:/u

/**
 * The asset's paragraphs with the halves of each Canonical join put back together.
 *
 * A joined Canonical paragraph keeps its first half's id, and every text run in it still names the
 * asset paragraph it came from. `parts` on a joined paragraph gives each half's id, text and start
 * (in code points, like the analysis's own offsets). Without a join the input array is returned.
 */
export function joinPassageParagraphs(paragraphs, canonicalBlocks) {
  if (!Array.isArray(paragraphs) || !Array.isArray(canonicalBlocks)) return paragraphs
  const byId = new Map(paragraphs.map(paragraph => [paragraph.paragraphId, paragraph]))
  const kept = new Set(canonicalBlocks.map(block => block?.nodeId))
  const joinedById = new Map()
  const consumed = new Set()
  for (const block of canonicalBlocks) {
    const first = block?.kind === 'paragraph' ? byId.get(block.nodeId) : undefined
    if (!first || !Array.isArray(block.inlines)) continue
    const parts = [{ paragraphId: first.paragraphId, text: first.text, start: 0 }]
    let text = first.text
    let spaced = false
    for (const inline of block.inlines) {
      const nodeId = inline?.kind === 'text' ? inline.nodeId ?? '' : ''
      if (SEPARATOR_INLINE.test(nodeId)) { spaced = true; continue }
      const id = SOURCE_INLINE.exec(nodeId)?.[1]
      if (!id || id === parts.at(-1).paragraphId || !byId.has(id) || kept.has(id)) continue
      const half = byId.get(id).text
      if (spaced && !/\s$/u.test(text) && !/^\s/u.test(half)) text += ' '
      parts.push({ paragraphId: id, text: half, start: codePoints(text) })
      consumed.add(id)
      text += half
      spaced = false
    }
    if (parts.length > 1) joinedById.set(first.paragraphId, { ...first, text, parts })
  }
  if (joinedById.size === 0) return paragraphs
  return paragraphs.filter(({ paragraphId }) => !consumed.has(paragraphId))
    .map(paragraph => joinedById.get(paragraph.paragraphId) ?? paragraph)
}

/** One group's blocks in a whole-paper Consumption Plan, or null without a plan. A legacy selection throws, like the page. */
export function canonicalGroupBlocks(consumption, familyContractId, groupId) {
  if (!consumption) return null
  const input = { consumption, familyContractId, groupId }
  if (selectConsumerGroupMode(input).mode !== 'canonical') return null
  return resolveCanonicalConsumerOccurrence(input).content?.blocks ?? null
}

/** The same group reading its passage through joinPassageParagraphs; the same object without a join. */
export function withJoinedPassage(group, canonicalBlocks) {
  const paragraphs = group?.passage?.paragraphs
  const joined = joinPassageParagraphs(paragraphs, canonicalBlocks)
  return joined === paragraphs ? group : { ...group, passage: { ...group.passage, paragraphs: joined } }
}

/** The ids of each paragraph the Canonical paper joined, first half first; [] without a join. */
export function passageJoins(group, canonicalBlocks) {
  const paragraphs = group?.passage?.paragraphs?.map(({ paragraphId, text }) => ({ paragraphId, text: text ?? '' }))
  return (joinPassageParagraphs(paragraphs, canonicalBlocks) ?? [])
    .flatMap(({ parts }) => (parts ? [parts.map(part => part.paragraphId)] : []))
}

/**
 * The paragraph a source range addresses, with the range in that paragraph's own offsets, or null when
 * the passage has no such paragraph. An analysis finished before its paragraph was joined may still
 * address a half (validatePassage in server/import-review/nck1AnalysisProjection.mjs admits both
 * layouts). When the quote fits neither layout the range comes back as written, for the caller to reject.
 */
export function resolvePassageRange(paragraphs, range) {
  const holds = text => Array.from(text).slice(range.start, range.end).join('') === range.quote
  const candidates = paragraphs.flatMap(paragraph => [
    ...((paragraph.paragraphId ?? paragraph.id) === range.paragraphId ? [{ paragraph, text: paragraph.text, offset: 0 }] : []),
    ...(paragraph.parts ?? []).filter(part => part.paragraphId === range.paragraphId)
      .map(part => ({ paragraph, text: part.text, offset: part.start })),
  ])
  const found = candidates.find(({ text }) => holds(text)) ?? candidates[0]
  return found ? { paragraph: found.paragraph, start: found.offset + range.start, end: found.offset + range.end } : null
}

/** The paragraph a name in the analysis stands for: a half's id reads as the joined paragraph's. */
export function joinedParagraphId(paragraphs, paragraphId) {
  return paragraphs?.find(paragraph => paragraph.parts?.some(part => part.paragraphId === paragraphId))?.paragraphId ?? paragraphId
}
