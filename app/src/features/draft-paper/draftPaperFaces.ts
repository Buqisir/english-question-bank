// BUB-376 第 4 步：页轨（72px）上的一面。A4 一面一页；A3 一面两页（第 2f+1、2f+2 版，和 applyA3Imposition 的拼法一样）；
// 整卷「卷面」不分页，算一面。题组在每一页上的位置按页高的比例记，页轨照比例画灰块。

/** 题组在一面里某一页上的一块：page 是这一面里的第几页（0 或 1），top / height 是占这一页高的比例。 */
export type RailFaceBlock = { groupId: string; page: number; top: number; height: number }

export type RailFace = {
  index: number
  /** 页轨上的短标签：A3「1 正」「1 反」，A4「1」，卷面空。 */
  label: string
  /** 完整叫法：「第 1 张 · 正面」「第 3 页」「卷面」。 */
  title: string
  /** 这一面上的版号（从 1 数）；卷面是空的。 */
  pageNumbers: number[]
  /** 这一面有几页宽（A3 两页一对；最后一面只有一页时另一半留白）。 */
  slots: 1 | 2
  /** 每一页的高宽比（缩略图按它画高）。 */
  aspect: number
  blocks: RailFaceBlock[]
  /** 这一面在纸栏里的上下沿（相对 .draft-paper-col），滚到这一面用。 */
  colTop: number
  colBottom: number
}

export type MeasuredPage = { top: number; height: number; colTop: number; colBottom: number; aspect: number }
export type MeasuredBlock = { groupId: string; page: number; top: number; bottom: number }

/** 把量好的页和题组块拼成页轨的一面一面。blocks 里的 top / bottom 是相对那一页上沿的像素。 */
export function buildRailFaces(pages: MeasuredPage[], blocks: MeasuredBlock[], form: 'a4' | 'a3' | 'sheet'): RailFace[] {
  const perFace = form === 'a3' ? 2 : 1
  // 同一组在同一页上可能有好几个块（paged.js 拆开的段落）：并成一块。
  const merged = new Map<string, MeasuredBlock>()
  for (const block of blocks) {
    const key = `${block.page}\n${block.groupId}`
    const seen = merged.get(key)
    merged.set(key, seen
      ? { ...seen, top: Math.min(seen.top, block.top), bottom: Math.max(seen.bottom, block.bottom) }
      : block)
  }
  const faces: RailFace[] = []
  for (let start = 0; start < pages.length; start += perFace) {
    const index = faces.length
    const facePages = pages.slice(start, start + perFace)
    const sheet = Math.floor(index / 2) + 1
    const front = index % 2 === 0
    faces.push({
      index,
      label: form === 'a3' ? `${sheet} ${front ? '正' : '反'}` : form === 'a4' ? String(index + 1) : '',
      title: form === 'a3' ? `第 ${sheet} 张 · ${front ? '正面' : '反面'}` : form === 'a4' ? `第 ${index + 1} 页` : '卷面',
      pageNumbers: form === 'sheet' ? [] : facePages.map((_, offset) => start + offset + 1),
      slots: perFace === 2 ? 2 : 1,
      aspect: facePages[0]?.aspect ?? 1.414,
      blocks: [...merged.values()]
        .filter((block) => block.page >= start && block.page < start + perFace)
        .map((block) => {
          const page = pages[block.page]
          const top = Math.max(0, Math.min(1, block.top / page.height))
          const bottom = Math.max(top, Math.min(1, block.bottom / page.height))
          return { groupId: block.groupId, page: block.page - start, top, height: bottom - top }
        })
        .sort((a, b) => a.page - b.page || a.top - b.top),
      colTop: facePages[0]?.colTop ?? 0,
      colBottom: Math.max(...facePages.map((page) => page.colBottom)),
    })
  }
  return faces
}

/** 点在一面缩略图的某一页、某个高度上：挑离得最近的那一组（Owner 2026-12-06：整面都能点）。 */
export function nearestGroupOnFace(face: RailFace, page: number, y: number): string | null {
  let best: string | null = null
  let bestDistance = Infinity
  for (const block of face.blocks) {
    const samePage = block.page === page ? 0 : 1
    const distance = y < block.top ? block.top - y : y > block.top + block.height ? y - block.top - block.height : 0
    const score = samePage * 10 + distance
    if (score < bestDistance) {
      bestDistance = score
      best = block.groupId
    }
  }
  return best
}

/** 一组在哪几版上（目录行上写「p3」「p3–4」）。 */
export function groupPageRange(faces: RailFace[], groupId: string): string {
  const pages = faces.flatMap((face) => face.blocks
    .filter((block) => block.groupId === groupId)
    .map((block) => face.pageNumbers[block.page])
    .filter((page): page is number => typeof page === 'number'))
  if (pages.length === 0) return ''
  const first = Math.min(...pages)
  const last = Math.max(...pages)
  return first === last ? `p${first}` : `p${first}–${last}`
}

/** 一组从哪一面开始（目录按面分段）。 */
export function groupFaceIndex(faces: RailFace[], groupId: string): number | null {
  const face = faces.find((entry) => entry.blocks.some((block) => block.groupId === groupId))
  return face ? face.index : null
}
