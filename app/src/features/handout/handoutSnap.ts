// 文本框拖动 / 调宽时的吸附（单位毫米，相对纸的左上角）。
// 竖线：版心左右沿、纸的中线、同一页其他文本框的左右沿和中线；横线：版心上下沿、纸的中线、其他文本框的上下沿和中线。
// 文本框的左、中、右（上、中、下）哪一条离参考线不到 1.5mm 就贴上去，同时把那条参考线画出来。
import { HANDOUT_PAGE } from '../../../../shared/handout/handoutStyles.mjs'

export type SnapBox = { x: number; y: number; w: number; h: number }
export type SnapResult = { x: number; y: number; guideX: number | null; guideY: number | null }

const THRESHOLD = 1.5

function best(starts: number[], guides: number[]) {
  let pick: { d: number; g: number } | null = null
  for (const start of starts) {
    for (const g of guides) {
      const d = g - start
      if (Math.abs(d) <= THRESHOLD && (!pick || Math.abs(d) < Math.abs(pick.d))) pick = { d, g }
    }
  }
  return pick
}

export function snapBox(box: SnapBox, others: SnapBox[], opts: { moveX?: boolean; moveY?: boolean } = {}): SnapResult {
  const { bodyLeftMm, bodyWidthMm, bodyTopMm, bodyHeightMm, widthMm, heightMm } = HANDOUT_PAGE
  const xs = [bodyLeftMm, bodyLeftMm + bodyWidthMm, widthMm / 2, ...others.flatMap(o => [o.x, o.x + o.w / 2, o.x + o.w])]
  const ys = [bodyTopMm, bodyTopMm + bodyHeightMm, heightMm / 2, ...others.flatMap(o => [o.y, o.y + o.h / 2, o.y + o.h])]
  let { x, y } = box
  let guideX: number | null = null
  let guideY: number | null = null
  if (opts.moveX !== false) {
    const pick = best([box.x, box.x + box.w / 2, box.x + box.w], xs)
    if (pick) { x += pick.d; guideX = pick.g }
  }
  if (opts.moveY !== false) {
    const pick = best([box.y, box.y + box.h / 2, box.y + box.h], ys)
    if (pick) { y += pick.d; guideY = pick.g }
  }
  return { x, y, guideX, guideY }
}

/** 调宽：只看右沿。返回吸附后的宽度和参考线。 */
export function snapWidth(box: SnapBox, others: SnapBox[]): { w: number; guideX: number | null } {
  const { bodyLeftMm, bodyWidthMm, widthMm } = HANDOUT_PAGE
  const xs = [bodyLeftMm + bodyWidthMm, widthMm / 2, ...others.flatMap(o => [o.x, o.x + o.w / 2, o.x + o.w])]
  const pick = best([box.x + box.w], xs)
  return pick ? { w: box.w + pick.d, guideX: pick.g } : { w: box.w, guideX: null }
}
