// A line that is the passage's title or a section head on the page but was sealed with another role
// (BUB-640). Only the role changes: no text moves, so quotes and edits keep their places. The line is
// named by its group and its exact text, checked against the original page by whoever wrote the finding.
import { isTableCell } from '../../shared/analysis/readingProse.mjs'
import { blockText, squash, TITLED_FAMILIES } from './lib-unmarked-headings.mjs'

export const HEADING_ROLE_RULE = 'S9.heading-role'
const HEADS = ['title', 'subtitle']

/** `joined` holds the blockIds an earlier join already put together. Returns { reason } or the changed copy. */
export function planHeadingRole({ materialization, joined = new Set() }, { detail = {} }) {
  const { groupId, role } = detail
  const wanted = squash(detail.text)
  if (!HEADS.includes(role) || !wanted || !squash(detail.reason)) return { reason: '要写 groupId、原文 text、role（title 或 subtitle）和中文 reason' }
  const next = structuredClone(materialization)
  const groupIndex = next.groups.findIndex(group => group.groupId === groupId)
  const group = next.groups[groupIndex]
  if (!group) return { reason: '卷里没有这个题组' }
  if (!TITLED_FAMILIES.has(group.family)) return { reason: '只有阅读和七选五会按篇名、小标题排版，别的题型标了也显示不出来' }
  const hits = group.blocks.filter(block => block.kind === 'paragraph' && !isTableCell(block.blockId) && blockText(block) === wanted)
  if (hits.length !== 1) return { reason: hits.length ? '同一篇里有几行一样的文字，定不了是哪一行' : '这一篇里没有这一行，文字要和封存的源稿完全一样' }
  const [block] = hits
  const from = block.role || 'body'
  if (from !== 'body' && !HEADS.includes(from)) return { reason: `这一行现在是 ${from}，不能改` }
  if (from === role) return { reason: '已经是这个角色' }
  if (joined.has(block.blockId)) return { reason: '这一行已经和别的段合成一段' }
  if (role === 'title' && block !== group.blocks.find(entry => entry.kind === 'paragraph')) return { reason: '篇名要是一篇的第一段' }
  if (role === 'title' && group.blocks.some(entry => entry.role === 'title')) return { reason: '这一篇已经有篇名' }
  // The import refuses a passage that ends on a head: what stands under it is missing.
  if (block === group.blocks.at(-1)) return { reason: '这一行是一篇的最后一段，标题下面没有内容，先查是不是漏了图或正文' }
  block.role = role
  return { materialization: next, blockId: block.blockId, target: `/groups/${groupIndex}/blocks/${group.blocks.indexOf(block)}/role`, change: `${from}→${role}` }
}

/** A head has no gist of its own; the paragraph summaries cover body paragraphs only. */
export function withoutSummary(summaries, blockId) {
  return { ...summaries, groups: summaries.groups
    .map(group => ({ ...group, paragraphs: group.paragraphs.filter(({ paragraphId }) => paragraphId !== blockId) })) }
}
