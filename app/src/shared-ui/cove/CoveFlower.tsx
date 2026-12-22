/**
 * 一朵海岸野花（K2，2026-12-10；画法照规划线程第五版原型 flowerSVG，思路借 nonflowers，MIT）。
 * 品种由 coveSeed + id 定（shared/keepsakes/cove.mjs），样子（高矮、歪向、瓣数、颜色）也由它们定，每朵不重样；
 * 长到哪由 t（0–1，连续）定：先冒芽、长叶，0.3 打苞，0.55 起慢慢开，1 开满。只增不减。
 * 坐标：花根在 (0, 0)，往上是负 y，最高约 -124。
 */
import { ease, flowerShape } from './flowerShape.ts'
import { COVE } from './palette.ts'


export type CoveFlowerProps = { coveSeed: string | number; id: string | number; t: number; night?: boolean }

export function CoveFlower({ coveSeed, id, t: rawT, night = false }: CoveFlowerProps) {
  const t = Math.min(1, Math.max(0, rawT))
  const { sp, H, lean, n, L, W, pal, leafSide, tw } = flowerShape(coveSeed, id)

  const g = ease(t / 0.55)
  const h = 8 + H * g
  const tipX = lean * g
  const bud = ease((t - 0.3) / 0.25)
  let open = ease((t - 0.55) / 0.45)
  if (sp === 1 && night) open *= 0.12 // 海滩月见草夜里合上
  const cx1 = lean * 0.1
  const cy1 = -h * 0.5
  const at = (p: number): [number, number] => { const q = 1 - p; return [2 * q * p * cx1 + p * p * tipX, 2 * q * p * cy1 + p * p * -h] }

  const leaf = (p: number, side: number, size: number, key: string) => {
    const [x, y] = at(p)
    const k = size * ease(t / 0.4)
    if (k < 1) return null
    const tr = `translate(${x} ${y}) rotate(${-18 * side})`
    return (
      <g key={key} transform={tr}>
        <path d={`M0 0 C ${k * 0.5 * side} ${-k * 0.55}, ${k * 1.05 * side} ${-k * 0.5}, ${k * 1.15 * side} ${-k * 0.05} C ${k * 0.7 * side} ${k * 0.25}, ${k * 0.3 * side} ${k * 0.2}, 0 0 Z`} fill={COVE.mint} />
        <path d={`M0 0 Q ${k * 0.6 * side} ${-k * 0.28} ${k * 1.1 * side} ${-k * 0.06}`} fill="none" stroke={COVE.deepMint} strokeOpacity={0.5} strokeWidth={1} />
      </g>
    )
  }

  const parts = [
    <path key="stem" d={`M0 0 Q ${cx1} ${cy1} ${tipX} ${-h}`} fill="none" stroke={COVE.deepMint} strokeWidth={2.6} strokeLinecap="round" />,
    leaf(0.34, leafSide, 17, 'l1'),
    leaf(0.58, -leafSide, 13, 'l2'),
  ]

  if (sp === 2 && t >= 0.3) {
    // 羽扇豆：一串小花从下往上开
    for (let i = 0; i < 10; i += 1) {
      const [x, y] = at(0.5 + (0.5 * i) / 9)
      const k = (4.6 - i * 0.28) * bud
      const on = i < open * 10.5
      parts.push(
        <ellipse key={`a${i}`} cx={x - k * 0.75} cy={y} rx={k} ry={k * 0.72} fill={on ? pal[i % 2] : COVE.mint} transform={`rotate(-24 ${x} ${y})`} />,
        <ellipse key={`b${i}`} cx={x + k * 0.75} cy={y} rx={k} ry={k * 0.72} fill={on ? pal[(i + 1) % 2] : COVE.mint} transform={`rotate(24 ${x} ${y})`} />,
      )
    }
    return <>{parts}</>
  }

  if (t < 0.3) {
    parts.push(<path key="sprout" d="M0 0 C -5 -6 -4 -12 0 -15 C 4 -12 5 -6 0 0 Z" fill={COVE.mint} transform={`translate(${tipX} ${-h + 2})`} />)
    return <>{parts}</>
  }

  const len = L * (0.55 + 0.45 * open) * bud
  const wid = W * (0.6 + 0.4 * open) * bud
  const petal = (a: number, c: string, k: number, key: string) => (
    <path key={key} d={`M0 0 C ${wid * k} ${-len * 0.25}, ${wid * k} ${-len * 0.95}, 0 ${-len * k} C ${-wid * k} ${-len * 0.95}, ${-wid * k} ${-len * 0.25}, 0 0 Z`} fill={c} transform={`rotate(${a})`} />
  )
  const head = []
  for (let i = 0; i < n; i += 1) head.push(petal((i * 360 / n + 180 / n + tw) * open + (1 - open) * ((i - (n - 1) / 2) * 9), pal[1], 1.08, `b${i}`))
  for (let i = 0; i < n; i += 1) head.push(petal((i * 360 / n + tw) * open + (1 - open) * ((i - (n - 1) / 2) * 7), pal[0], 1, `f${i}`))
  if (open > 0.25) {
    head.push(<circle key="c1" r={3.4 * open + 0.6} fill={pal[2]} />, <circle key="c2" r={1.6 * open} fill={COVE.deepMint} fillOpacity={0.35} />)
  } else {
    head.push(<path key="calyx" d="M-4 0 C -5 -7 -2 -10 0 -11 C 2 -10 5 -7 4 0 Z" fill={COVE.mint} transform="translate(0 2)" />)
  }
  parts.push(<g key="head" transform={`translate(${tipX} ${-h})`}>{head}</g>)
  return <>{parts}</>
}
