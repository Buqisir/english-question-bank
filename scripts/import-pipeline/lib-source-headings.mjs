// 校对员对着原页标出的篇名和小标题（source-flags 的 titles、subtitles），写回 Materialization 的段落角色。
// 只认标出来的：文字要和段落一样（连着的空格算一个），找不到就交回给人，不按样子猜。
import { blockText, squash, TITLED_FAMILIES } from './lib-unmarked-headings.mjs'

/** Marks the paragraphs in place. `missing` lists the flagged lines that match no paragraph they may name. */
export function markSourceHeadings(materialization, flags) {
  const edits = []
  const missing = []
  const wanted = key => flags.flatMap(flag => flag[key] || []).map(entry => squash(entry.text))
  const mark = (groupIndex, blockIndex, role, reason) => {
    const block = materialization.groups[groupIndex].blocks[blockIndex]
    if (block.role === role) return
    edits.push({ target: `/groups/${groupIndex}/blocks/${blockIndex}`, change: `role ${block.role || 'body'}→${role}`, reason })
    block.role = role
  }
  for (const text of wanted('subtitles')) {
    let hit = false
    materialization.groups.forEach((group, groupIndex) => (group.blocks || []).forEach((block, blockIndex) => {
      if (block.kind !== 'paragraph' || blockText(block) !== text) return
      hit = true
      mark(groupIndex, blockIndex, 'subtitle', `篇内独立小标题“${text}”，校对 worker 对照原页标出；按卷面结构标为 subtitle，文字未改。`)
    }))
    if (!hit) missing.push(`小标题：${text}`)
  }
  // 篇名是一篇的第一段，所以只看第一段。
  for (const text of wanted('titles')) {
    let hit = false
    materialization.groups.forEach((group, groupIndex) => {
      const blockIndex = TITLED_FAMILIES.has(group.family) ? (group.blocks || []).findIndex(block => block.kind === 'paragraph') : -1
      if (blockIndex < 0 || blockText(group.blocks[blockIndex]) !== text) return
      hit = true
      mark(groupIndex, blockIndex, 'title', `篇名“${text}”，校对 worker 对照原页标出；按卷面结构标为 title，文字未改。`)
    })
    if (!hit) missing.push(`篇名（要是阅读或七选五的第一段）：${text}`)
  }
  return { edits, missing }
}
