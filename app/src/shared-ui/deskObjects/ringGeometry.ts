/**
 * 单词卡的卡环（BUB-571）。整排物件都是斜着看的：越靠里的一张越往右上错 LAYER。
 * 环要穿过孔，它的圆面就得和卡片垂直，所以画面上是一个斜着的椭圆，不是正圆：
 * 长轴从孔指向卡片左上角，短轴顺着「往里」的方向。靠人的半圈压在卡片前面，另外半圈从整叠卡片背后绕回来。
 * 坐标以最上面那张卡的左上角为原点，单位是没缩放前的 px。
 */

/** 每往里一张，画面上往右、往上各错多少。和 deskObjects.css 的 --under-x / --under-y 是同一个数。 */
const LAYER = 2
export const HOLE = { x: 12, y: 12, r: 4.4 }
const LONG = 15, SHORT = 9.4
const D = Math.SQRT1_2

export function ringGeometry(layers: number): { front: string; back: string; light: string } {
  const half = (layers * LAYER) / 2
  // 环在孔里那一小段贴着孔底：正面那张卡和最里面那张卡之间的弦长，等于整叠的厚度。
  const phi = Math.asin((half / D) / SHORT)
  const reach = LONG * Math.cos(phi)
  const cx = HOLE.x + half - reach * D, cy = HOLE.y - half - reach * D
  /** t = 0 在长轴外端（左上），正方向是往里绕（右上）。 */
  const at = (t: number, grow = 0) => {
    const u = (LONG + grow) * Math.cos(t), v = (SHORT + grow) * Math.sin(t)
    return `${(cx + (v - u) * D).toFixed(2)} ${(cy - (v + u) * D).toFixed(2)}`
  }
  const line = (from: number, to: number, grow = 0) => {
    const steps = 28
    return `M${Array.from({ length: steps + 1 }, (_, i) => at(from + ((to - from) * i) / steps, grow)).join('L')}`
  }
  const entry = -(Math.PI - phi), exit = Math.PI - phi
  // 从孔口往里看得见的那一截：到孔的边沿为止，再往里就被最上面那张卡挡住了。
  let rim = entry
  for (let next = entry; next > entry - Math.PI; next -= 0.03) {
    const [x, y] = at(next).split(' ').map(Number)
    if (Math.hypot(x - HOLE.x, y - HOLE.y) > HOLE.r - 0.2) break
    rim = next
  }
  return {
    front: line(rim, 0.05),
    back: line(-0.05, exit),
    light: line(-1.5, -0.35, 0.2),
  }
}
