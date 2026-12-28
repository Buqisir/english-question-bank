export type LineKind = 'subject' | 'predicate' | 'object' | 'adverbial' | 'attributive' | 'complement'
export type GrammarFilter = LineKind | 'trunk' | 'connector'
export type UnderlineRun = { first: number; last: number; left: number; right: number }
/** ink：d 是一笔的外形（填色），不是中线（描边）。 */
export type UnderlinePath = { kind: LineKind; d: string; ink?: boolean; unitId?: string; active?: boolean; run?: UnderlineRun }

/** 连接词的小三角；图例里的样子也用它。 */
export const TRIANGLE = 'M 3.3 11.5 C 4.2 8.7 5.9 5.8 7.4 2.5 C 7.8 1.7 8.2 1.9 8.7 2.8 C 9.8 5.2 11.2 8.2 12.9 11.2 C 13.5 12.2 12.9 12.6 11.8 12.6 C 8.8 12.9 5.6 12.6 2.6 12'

// Hover is paint only and never repaints the stroke layer, so the hovered
// unit's stroke is marked in place. Both the sentence and the stroke layer
// call this after they render, so neither can leave a stale mark.
export function syncHoveredLines(root: HTMLElement) {
  const hovered = new Set([...root.querySelectorAll<HTMLElement>('[data-sa-token][data-sa-state="hover"][data-sa-line-unit]')]
    .map(token => token.dataset.saLineUnit))
  root.querySelectorAll<SVGPathElement>('.sa-underline').forEach(path => {
    if (path.dataset.unit && hovered.has(path.dataset.unit)) path.dataset.hover = ''
    else delete path.dataset.hover
  })
}

type Point = { x: number; y: number }

// 同一处每次画都一样：随手的变化从这一笔的种类和长度里算出来，不掷骰子，点来点去线不会抖。
function hand(seed: number) {
  let value = Math.round(seed * 7) % 2147483647 || 1
  return () => (value = value * 16807 % 2147483647) / 2147483647
}

// 一笔的粗细：落笔稍重，中间走匀，收笔提起来变细。CSS 再沿外形描一圈细边，这里只写多出来的那部分。
function weight(t: number, length: number) {
  const lift = Math.min(.45, 16 / length)
  const press = Math.min(.2, 6 / length)
  if (t < press) return 1.25 - .25 * (t / press)
  if (t > 1 - lift) return 1 - .8 * ((t - 1 + lift) / lift) ** 1.6
  return 1
}

const round = (value: number) => Math.round(value * 100) / 100

/** 沿中线两侧撑开粗细，合成一笔的外形。 */
function inked(center: (t: number) => Point, length: number, every: number) {
  const count = Math.max(4, Math.ceil(length / every))
  const upper: string[] = []
  const lower: string[] = []
  for (let i = 0; i <= count; i++) {
    const t = i / count
    const at = center(t)
    const before = center(Math.max(0, t - .5 / count))
    const after = center(Math.min(1, t + .5 / count))
    const dx = after.x - before.x
    const dy = after.y - before.y
    const half = weight(t, length) * .5 / (Math.hypot(dx, dy) || 1)
    upper.push(`${round(at.x + dy * half)} ${round(at.y - dx * half)}`)
    lower.push(`${round(at.x - dy * half)} ${round(at.y + dx * half)}`)
  }
  return `M ${upper.join(' L ')} L ${lower.reverse().join(' L ')} Z`
}

/** 一道直线：顺着手腕略往上带，中间微微沉下去。 */
function rule(left: number, right: number, y: number, seed: number) {
  const next = hand(seed)
  const length = right - left
  const sag = Math.min(1, length / 90) * (.55 + next() * .45)
  const rise = Math.min(1, length / 120) * (.35 + next() * .4)
  const peak = .8 + next() * .35
  return inked(t => ({ x: left + length * t, y: y + sag * Math.sin(Math.PI * t ** peak) - rise * t }), length, 6)
}

/** 一段段的虚线，长短和高低略有出入，间隔看着仍是匀的。 */
function dashes(left: number, right: number, y: number, dash: number, gap: number, seed: number) {
  const next = hand(seed)
  const count = Math.max(1, Math.round((right - left + gap) / (dash + gap)))
  const pitch = (right - left + gap) / count
  const marks: string[] = []
  for (let i = 0; i < count; i++) {
    const from = left + i * pitch + (i ? (next() - .5) * .5 : 0)
    const to = Math.min(right, from + Math.max(.1, pitch - gap + (dash > 1 ? (next() - .5) * 1.1 : next() * .3)))
    const level = y + (next() - .5) * .3
    const tilt = dash > 1 ? .1 : 0
    marks.push(`M ${round(from)} ${round(level + tilt)} L ${round(to)} ${round(level - tilt)}`)
  }
  return marks.join(' ')
}

/** 波浪：起头一浪大些，往后收小一点，浪长略有出入。 */
function wave(left: number, right: number, y: number, seed: number) {
  const next = hand(seed)
  const length = right - left
  const count = Math.max(2, Math.round(length / 9))
  const widths = Array.from({ length: count }, () => 1 + (next() - .5) * .22)
  const total = widths.reduce((sum, width) => sum + width, 0)
  const heights = widths.map((_, index) => (index === 0 ? 1.65 : 1.4) + (next() - .5) * .35 - (index === count - 1 ? .3 : 0))
  const edges = widths.reduce<number[]>((list, width) => [...list, list[list.length - 1] + width / total], [0])
  return inked(t => {
    const index = Math.min(count - 1, Math.max(0, edges.findIndex(edge => edge > t) - 1 + (t >= 1 ? count + 1 : 0)))
    const within = (t - edges[index]) / (edges[index + 1] - edges[index])
    return { x: left + length * t, y: y + (index % 2 ? 1 : -1) * heights[index] * Math.sin(Math.PI * Math.min(1, within)) }
  }, length, 1)
}

export function underlinePaths(kind: LineKind, x1: number, x2: number, y: number): UnderlinePath[] {
  // Under ~12px a bowed curve collapses into a squiggle; a subject's two lines
  // still read as a pair when they are straight and slightly apart.
  const short = x2 - x1 < 12
  const left = x1 + 1
  const right = Math.max(left + 1, x2 - 1)
  if (short) {
    if (kind === 'subject') return [
      { kind, d: `M ${left} ${y + 0.8} L ${right} ${y + 0.8}` },
      { kind, d: `M ${left} ${y + 3.8} L ${right} ${y + 3.8}` },
    ]
    if (kind === 'predicate') return [{ kind, d: `M ${left} ${y + 1} L ${right} ${y + 1}` }]
  }
  const seed = right - left + kind.length * 13
  if (kind === 'adverbial') return [{ kind, d: dashes(left, right, y + 1, 4.6, 3.7, seed) }]
  if (kind === 'attributive') return [{ kind, d: dashes(left, right, y + 1, .1, 3.9, seed) }]
  if (kind === 'complement') return [{ kind, d: `M ${left} ${y - 1} L ${left + .2} ${y + 2} Q ${left + .4} ${y + 3.5} ${left + 2} ${y + 3.5} H ${right - 2} Q ${right} ${y + 3.5} ${right} ${y + 2} L ${right + .2} ${y - 1}` }]
  // 主语两道：第二道接着写，起笔往里一点，先收住。
  if (kind === 'subject') return [
    { kind, ink: true, d: rule(left, right, y, seed) },
    { kind, ink: true, d: rule(left + 2, Math.max(left + 3, right - Math.min(4, 1.5 + (right - left) / 40)), y + 3.2, seed + 41) },
  ]
  if (kind === 'predicate') return [{ kind, ink: true, d: rule(left, right, y + 1, seed) }]
  return [{ kind, ink: true, d: wave(left, right, y + 1.5, seed) }]
}
