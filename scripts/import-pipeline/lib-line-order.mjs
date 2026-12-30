// O7 (BUB-605): OCR may read one printed line as two boxes. The second box can then be stored elsewhere in
// the passage (巴蜀 2026-10: the end of the first line stood after the last paragraph), or stand right behind
// the first as a paragraph of its own. The page boxes prove both: same page, same row, one right of the other.
import { chineseLinesOf, enumerateSpellingTargets } from '../../server/paper-import/spellingReview.mjs'
import { blockItem, pageFrame, SENTENCE_END } from './lib-structure-repair.mjs'

export const MISPLACED_LINE_RULE = 'O7.misplaced-line'
const squash = text => text.replace(/\s+/gu, '')
const textOf = block => (block?.kind === 'paragraph' && block.content.every(entry => entry.kind === 'text') ? block.content.map(entry => entry.text).join('') : null)

/** `right` starts on the row of `left`, just after it: one printed line. */
export function sameRow(left, right) {
  const [a, b] = [left?.source, right?.source]
  if (a?.kind !== 'page_region' || b?.kind !== 'page_region' || a.documentId !== b.documentId || a.page !== b.page) return false
  const middle = ({ region }) => region.y + region.height / 2
  const gap = b.region.x - (a.region.x + a.region.width)
  return Math.max(a.region.height, b.region.height) < 0.025 && Math.abs(middle(a) - middle(b)) < Math.min(a.region.height, b.region.height) / 2 && gap > -0.01 && gap < 0.04
}

// The second box of a row runs to the right margin, and `next` starts the row below at the left margin.
function wrapsUnder(blocks, index) {
  const [before, box, next] = [blocks[index - 1], blocks[index], blocks[index + 1]]
  if (!sameRow(before, box) || next.source?.kind !== 'page_region' || next.source.documentId !== box.source.documentId || next.source.page !== box.source.page) return false
  const regions = blocks.map(block => block.source).filter(source => source?.kind === 'page_region' && source.documentId === box.source.documentId && source.page === box.source.page).map(source => source.region)
  const [left, right] = [Math.min(...regions.map(region => region.x)), Math.max(...regions.map(region => region.x + region.width))]
  const drop = next.source.region.y - box.source.region.y
  return box.source.region.x + box.source.region.width >= right - 0.01 && next.source.region.x <= left + 0.01 && drop > 0 && drop < box.source.region.height * 2.5
}

// After a finished sentence only a page that indents its paragraphs shows that the next line opens none.
const indentsParagraphs = (sources, block) => !SENTENCE_END.test(squash(textOf(block))) || pageFrame(sources, block.source)?.indented >= 2

// Chinese task notes 「注意：」「1. …」 are list items, whatever the layout says; an English line may carry a Chinese gloss.
const inChinese = text => (text.match(/\p{Script=Han}/gu)?.length ?? 0) > (text.match(/[a-z]/giu)?.length ?? 0)

/** The two neighbouring paragraphs an excerpt 「left⏎right」 names, when the page prints them on one row or as one wrapped line. */
export function verifySameRowSplit(sources, finding) {
  const { materialization } = sources
  const [left, right, ...rest] = String(finding.excerpt ?? '').split('⏎').map(squash)
  if (!left || !right || rest.length) return null
  const hits = materialization.groups.flatMap(group => group.blocks.slice(1).map((block, index) => ({ group, index, a: group.blocks[index], b: block })))
    .filter(({ a, b }) => ![a, b].some(block => block.role !== 'body' || inChinese(textOf(block) ?? '')))
    .filter(({ group, index, a, b }) => squash(textOf(a) ?? '').endsWith(left) && squash(textOf(b) ?? '').startsWith(right) && (sameRow(a, b) || (wrapsUnder(group.blocks, index) && indentsParagraphs(sources, a))))
  if (hits.length !== 1) return null
  const [{ group, a, b }] = hits
  return { groupId: group.groupId, blockIds: [a.blockId, b.blockId], reason: `${sameRow(a, b) ? '同一印刷行被识别成两块' : '印满一行后顶格换行'}：「${textOf(a).slice(-24)}」接「${textOf(b).slice(0, 24)}」` }
}

/**
 * Plans one finding (detail: { blockId, afterBlockId, reason }): the block goes behind the one whose row it ends.
 * Returns { reason } or new copies of the documents. No text changes, so nothing here can reword the paper.
 */
export function planMisplacedLine({ materialization, evidence, confirmation, review, report, documents, joins = [], summaries = null }, finding) {
  const { blockId, afterBlockId, reason } = finding.detail ?? {}
  if (typeof reason !== 'string' || !/\p{Script=Han}/u.test(reason)) return { reason: '改动要写中文理由' }
  const groupIndex = materialization.groups.findIndex(group => group.blocks.some(block => block.blockId === blockId))
  const group = materialization.groups[groupIndex]
  const [from, after] = [blockId, afterBlockId].map(id => group?.blocks.findIndex(block => block.blockId === id) ?? -1)
  if (from < 0 || after < 0) return { reason: '同一篇里找不到这两段（blockId、afterBlockId）' }
  if (from === after + 1) return { reason: '这一段已经在那里' }
  const [moved, left] = [group.blocks[from], group.blocks[after]]
  if (textOf(moved) === null || textOf(left) === null) return { reason: '段落里有图、空位或标记，挪位交人工' }
  if (!sameRow(left, moved)) return { reason: '原页上这两段不在同一印刷行，证明不了是挪错了位' }
  if (joins.some(ids => ids.includes(blockId) || ids.slice(0, -1).includes(afterBlockId))) return { reason: '这两段已在合段复核里' }
  if (Object.values(documents).some(document => { const text = JSON.stringify(document); return text.includes(JSON.stringify(group.groupId)) || text.includes(`${blockId}"`) })) return { reason: '讲评写着这一篇，要先对一遍，交人工' }
  const next = structuredClone({ materialization, confirmation, review, report, summaries })
  const place = (list, start, target) => { const [entry] = list.splice(start, 1); list.splice(target + (start < target ? 0 : 1), 0, entry) }
  const [leftItem, movedItem] = [left, moved].map(block => blockItem({ evidence, confirmation }, block)?.item.itemId)
  const page = next.confirmation.documents.flatMap(document => document.pages).find(entry => entry.orderedItems.some(item => item.itemId === movedItem))
  const [itemFrom, itemAfter] = [movedItem, leftItem].map(id => page?.orderedItems.findIndex(item => item.itemId === id) ?? -1)
  if (itemFrom < 0 || itemAfter < 0) return { reason: '找不到两段对应的 OCR 原件' }
  place(page.orderedItems, itemFrom, itemAfter)
  place(next.materialization.groups[groupIndex].blocks, from, after)
  // Places are counted, so every later paragraph of the passage gets a new one.
  const order = next.materialization.groups[groupIndex].blocks.map(block => group.blocks.findIndex(old => old.blockId === block.blockId))
  const base = `/groups/${groupIndex}/blocks/`
  const pointer = value => value.startsWith(base) ? value.slice(base.length).replace(/^\d+/u, old => `${base}${order.indexOf(Number(old))}`) : value
  const targets = new Map(next.review.targets.map(target => [pointer(target.jsonPointer), target]))
  next.review.targets = enumerateSpellingTargets(next.materialization, { named: new Set([...targets].filter(([, target]) => chineseLinesOf(review).has(target.jsonPointer)).map(([at]) => at)),
    signGaps: review.targets.length === enumerateSpellingTargets(materialization, { named: chineseLinesOf(review) }).length }).map(target => ({ ...targets.get(target.jsonPointer), ...target }))
  if (next.review.targets.some(target => !target.decision) || next.review.targets.length !== review.targets.length) return { reason: '原文审查和挪位后的源稿对不上，交人工' }
  for (const entry of next.report?.entries ?? []) if (entry.materializationTarget) entry.materializationTarget.jsonPointer = pointer(entry.materializationTarget.jsonPointer)
  const paragraphs = next.summaries?.groups?.find(entry => entry.groupId === group.groupId)?.paragraphs
  if (paragraphs) {
    const [start, target] = [blockId, afterBlockId].map(id => paragraphs.findIndex(entry => entry.paragraphId === id))
    if (start < 0 || target < 0) return { reason: '段落大意里缺这两段，交人工' }
    place(paragraphs, start, target)
  }
  return { ...next, moved: textOf(moved), behind: textOf(left) }
}
