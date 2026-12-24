// 校对员对着原页标出的篇名和小标题（source-flags 的 titles、subtitles），写回 Materialization 的段落角色。
// 只认标出来的：文字要和段落完全一样，找不到就交回给人，不按样子猜。
// 只有这两种题型的成品会按篇名排版；完形、语法填空的段落角色到不了成品，写作题的标题归写作框管。
const TITLED = new Set(['reading', 'seven-choices'])

// A seven-choice blank can stand in a subtitle position; workers flag it as `__39__`.
const printedText = block => (block.content || []).map(item => item.kind === 'blank_ref'
  ? `__${String(item.blankId).split(':').at(-1)}__` : item.text || '').join('').trim()

/** Marks the paragraphs in place. `missing` lists the flagged lines that match no paragraph they may name. */
export function markSourceHeadings(materialization, flags) {
  const edits = []
  const missing = []
  const wanted = key => flags.flatMap(flag => flag[key] || []).map(entry => String(entry.text || '').trim())
  const mark = (groupIndex, blockIndex, role, reason) => {
    const block = materialization.groups[groupIndex].blocks[blockIndex]
    if (block.role === role) return
    edits.push({ target: `/groups/${groupIndex}/blocks/${blockIndex}`, change: `role ${block.role || 'body'}→${role}`, reason })
    block.role = role
  }
  for (const text of wanted('subtitles')) {
    let hit = false
    materialization.groups.forEach((group, groupIndex) => (group.blocks || []).forEach((block, blockIndex) => {
      if (block.kind !== 'paragraph' || printedText(block) !== text) return
      hit = true
      mark(groupIndex, blockIndex, 'subtitle', `篇内独立小标题“${text}”，校对 worker 对照原页标出；按卷面结构标为 subtitle，文字未改。`)
    }))
    if (!hit) missing.push(`小标题：${text}`)
  }
  // 篇名是一篇的第一段，所以只看第一段。
  for (const text of wanted('titles')) {
    let hit = false
    materialization.groups.forEach((group, groupIndex) => {
      const blockIndex = TITLED.has(group.family) ? (group.blocks || []).findIndex(block => block.kind === 'paragraph') : -1
      if (blockIndex < 0 || printedText(group.blocks[blockIndex]) !== text) return
      hit = true
      mark(groupIndex, blockIndex, 'title', `篇名“${text}”，校对 worker 对照原页标出；按卷面结构标为 title，文字未改。`)
    })
    if (!hit) missing.push(`篇名（要是阅读或七选五的第一段）：${text}`)
  }
  return { edits, missing }
}
