// 生长画法的底座：茎、叶、花瓣这些零件。一种花的配方只负责说「哪天长哪一件」。
export const TAU = Math.PI * 2, D = Math.PI / 180
export const clamp = (x, a = 0, b = 1) => x < a ? a : x > b ? b : x
export const lerp = (a, b, t) => a + (b - a) * t
export const seg = (t, a, b) => clamp((t - a) / (b - a))
export const smooth = x => { x = clamp(x); return x * x * (3 - 2 * x) }
export const out = x => { x = clamp(x); return 1 - Math.pow(1 - x, 2.4) }
export const back = x => { x = clamp(x); const c = 1.05; return 1 + (c + 1) * Math.pow(x - 1, 3) + c * Math.pow(x - 1, 2) }
export function rng(seed) { let s = seed >>> 0 || 1; return () => { s |= 0; s = s + 0x6D2B79F5 | 0; let t = Math.imul(s ^ s >>> 15, 1 | s); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296 } }

const parsed = new Map()
export function rgb(h) { let v = parsed.get(h); if (!v) { if (h[0] === '#') { const n = parseInt(h.slice(1), 16); v = [n >> 16, n >> 8 & 255, n & 255] } else v = h.match(/[\d.]+/g).map(Number); if (parsed.size > 4000) parsed.clear(); parsed.set(h, v) } return v }
export function mix(a, b, t) { if (t <= 0) return a; const x = rgb(a), y = rgb(b); return `rgb(${lerp(x[0], y[0], t) | 0},${lerp(x[1], y[1], t) | 0},${lerp(x[2], y[2], t) | 0})` }

// 茎：角度沿长度积分，所以弯曲天然圆顺；bend 是风和手推出来的弯。
export function spine(x, y, ang, len, curve = 0, bend = 0, n = 12) {
  const p = new Float64Array((n + 1) * 3); p[0] = x; p[1] = y; p[2] = ang
  const ds = len / n
  for (let i = 1; i <= n; i++) {
    const u = i / n, a = ang + curve * u + bend * Math.pow(u, 1.3)
    x += Math.sin(a) * ds; y -= Math.cos(a) * ds
    p[i * 3] = x; p[i * 3 + 1] = y; p[i * 3 + 2] = a
  }
  p.n = n; p.len = len; return p
}
export function at(s, u) {
  const f = clamp(u) * s.n, i = Math.min(s.n - 1, f | 0), k = f - i, a = i * 3, b = a + 3
  return [lerp(s[a], s[b], k), lerp(s[a + 1], s[b + 1], k), lerp(s[a + 2], s[b + 2], k)]
}
export function stem(c, s, w0, w1, col) {
  if (s.len < .4) return
  const n = s.n; c.fillStyle = col; c.beginPath()
  for (let i = 0; i <= n; i++) { const w = lerp(w0, w1, i / n) / 2, a = s[i * 3 + 2], x = s[i * 3] - Math.cos(a) * w, y = s[i * 3 + 1] - Math.sin(a) * w; i ? c.lineTo(x, y) : c.moveTo(x, y) }
  for (let i = n; i >= 0; i--) { const w = lerp(w0, w1, i / n) / 2, a = s[i * 3 + 2]; c.lineTo(s[i * 3] + Math.cos(a) * w, s[i * 3 + 1] + Math.sin(a) * w) }
  c.closePath(); c.fill()
}
export function place(c, x, y, ang, fn, sx = 1, sy = sx) { c.save(); c.translate(x, y); c.rotate(ang); if (sx !== 1 || sy !== 1) c.scale(sx, sy); fn(c); c.restore() }

// 叶片：从原点往上长。belly 是最宽处在哪（0 靠根，1 靠尖），tip 越小越尖。两面两个平色。
export function blade(c, L, W, colA, colB, belly = .5, tip = .3, bow = 0) {
  if (L < .25) return
  const w = W / 2, b1 = -L * belly * .55, b2 = -L * (belly + (1 - belly) * .62), wt = w * (tip * 1.7 + .35), tx = bow * L, mx = tx * .35
  c.fillStyle = colA; c.beginPath(); c.moveTo(0, 0)
  c.bezierCurveTo(-w * 1.25 + mx, b1, -wt * 1.15 + mx, b2, tx, -L); c.bezierCurveTo(wt * 1.15 + mx, b2, w * 1.25 + mx, b1, 0, 0); c.fill()
  if (colB) { c.fillStyle = colB; c.beginPath(); c.moveTo(0, 0); c.quadraticCurveTo(mx, -L * .5, tx, -L); c.bezierCurveTo(wt * 1.15 + mx, b2, w * 1.25 + mx, b1, 0, 0); c.fill() }
}
export function vein(c, L, col, w = .22, bow = 0) { c.strokeStyle = col; c.lineWidth = w; c.beginPath(); c.moveTo(0, -L * .04); c.quadraticCurveTo(bow * L * .35, -L * .5, bow * L, -L * .93); c.stroke() }
export function dot(c, x, y, r, col, ry = r, rot = 0) { if (r <= .05) return; c.fillStyle = col; c.beginPath(); c.ellipse(x, y, r, Math.max(.01, ry), rot, 0, TAU); c.fill() }
// 节位固定在茎的绝对长度上：茎顶到哪，最嫩的叶就挤在哪，茎不会光着往上蹿。
// 返回 [位置 u, 张开程度 0–1]；还没长到就返回 null。
export function node(s, u, L, reach = 30, lead = 11) {
  const cur = s.len, abs = u * L, g = clamp((cur - abs + lead) / reach)
  return g <= 0 ? null : [clamp(abs / Math.max(cur, .01)), g]
}
// 施肥添的枝：第 k 枝从哪天开始长，由这株被施肥的日子决定；没给就用旧的默认日程（看样张用）。
export const extra = (e, k, full, fallback) => e.born ? (e.born[k] ?? 1e6) / full : fallback

// —— 几种花共用的零件 ——
// 两片子叶：刚出土时先张开，后来慢慢缩小
export function cots(e, t, L, W, up = 5, A = '#A6BD9A', B = '#93AD8A') { const co = out(seg(t, 0, .1)) * (1 - .7 * smooth(seg(t, .4, .7))); for (const m of [-1, 1]) place(e.c, 0, -up * out(seg(t, 0, .1)), m * lerp(8, 72, smooth(seg(t, .02, .13))) * D, () => blade(e.c, L * co, W * co, e.tone(A), e.tone(B), .5, .7)) }
// 枝的名单：[角度, 长度, 从哪天开始, 弯多少, ...其他]；第 from 根起是施肥才有的
// 四种长法（e.form）：0 一枝领头；1 矮一点、几枝一起长，像分了头；2 往一边斜；3 又高又收，旁枝来得晚
const HABIT = [{ wide: 1, lean: 0, main: 1, side: 1, late: 1 }, { wide: 1.12, lean: -5, main: .8, side: 1.12, late: .35 }, { wide: .85, lean: 15, main: .96, side: .96, late: .75 }, { wide: .72, lean: -3, main: 1.1, side: .84, late: 1.5 }]
export const formOf = e => (e.form | 0) & 3
// 有的旁枝一直停在花苞：开到最后也总有一两朵没开
export const cap = (e, i) => [[1, 1, .5], [1, 1, 1, .5], [1, .45, 1], [1, 1, 1]][formOf(e)][i] ?? 1
export const limbs = (e, r, full, list, from, wob = 13) => list.map(([a, L, t0, ...z], i) => { const h = HABIT[formOf(e)]; return [a * h.wide + h.lean + (r() - .5) * (i ? wob : 5), L * (i ? h.side : h.main) * (.9 + r() * .2), t0 * h.late, ...z] }).map((q, i) => (i >= from && (q[2] = extra(e, i - from, full, q[2])), q))
// 长条的叶：顺着一根脊线走，两面两个平色；belly 是最宽处，base 是根部留多宽
export function ribbon(c, s, W, A, B, belly = .45, base = .4) {
  if (s.len < .8) return; const n = s.n, l = [], r = []
  for (let i = 0; i <= n; i++) { const u = i / n, a = s[i * 3 + 2], w = W / 2 * (u < belly ? lerp(base, 1, Math.sin(u / belly * Math.PI / 2)) : Math.pow(Math.cos((u - belly) / (1 - belly) * Math.PI / 2), .8)); l.push([s[i * 3] - Math.cos(a) * w, s[i * 3 + 1] - Math.sin(a) * w]); r.push([s[i * 3] + Math.cos(a) * w, s[i * 3 + 1] + Math.sin(a) * w]) }
  c.fillStyle = A; c.beginPath(); l.forEach(([x, y], i) => i ? c.lineTo(x, y) : c.moveTo(x, y)); for (let i = n; i >= 0; i--) c.lineTo(...r[i]); c.fill()
  if (B) { c.fillStyle = B; c.beginPath(); for (let i = 0; i <= n; i++) i ? c.lineTo(s[i * 3], s[i * 3 + 1]) : c.moveTo(s[0], s[1]); for (let i = n; i >= 0; i--) c.lineTo(...r[i]); c.fill() }
}
// 从两边往中间画，中间那片压在最上面：fn(角度系数 -1..1, 第几片)
export function fanned(n, fn) { const m = (n - 1) / 2; Array.from({ length: n }, (_, i) => i).sort((a, b) => Math.abs(b - m) - Math.abs(a - m)).forEach(i => fn(n > 1 ? (i - m) / m : 0, i)) }
export const GA = TAU * .381966
// 一朵平展的小花，一笔画完：n 片瓣，w 是瓣宽，tip 越小越尖
export function posy(c, x, y, R, n, rot, col, w = .5, tip = .8, sq = 1) {
  if (R < .25) return; c.fillStyle = col; c.beginPath(); const P = (a, d) => [x + Math.sin(a) * d, y - Math.cos(a) * d * sq]
  for (let i = 0; i < n; i++) { const a = rot + i * TAU / n; c.moveTo(x, y); c.bezierCurveTo(...P(a - w * 1.3, R * .55), ...P(a - w * tip, R * 1.02), ...P(a, R)); c.bezierCurveTo(...P(a + w * tip, R * 1.02), ...P(a + w * 1.3, R * .55), x, y) } c.fill()
}
// 许多小花攒成一个圆球：按黄金角排开，先画外圈，中间压在上面；每朵各开各的
export function ball(e, x, y, ang, R, o, { n, p, w, tip, r, pal, bud, eye, sq = .86, fill }) {
  const { c, tone } = e; if (o <= .02) return
  const g = out(seg(o, 0, .5)), st = smooth(seg(o, .02, .24)), z = R * lerp(.25, 1, g) * st, f = seg(o, .35, 1), rich = R * e.scale > 12, N = rich ? n : Math.round(n * .6)
  place(c, x, y, ang, () => {
    if (fill) dot(c, 0, 0, z * .9, tone(mix(mix(bud, '#5F7F5A', .28), fill, smooth(f * 1.6))), z * .9 * sq)
    for (let k = N - 1; k >= 0; k--) {
      const q = Math.sqrt((k + .4) / N), a = k * GA, X = Math.cos(a) * z * q, Y = Math.sin(a) * z * q * sq, h = (k * 7) % 5 / 5, op = smooth(seg(f, (1 - q) * .35 + h * .12, .6 + (1 - q) * .3 + h * .1))
      const s = r * R * (rich ? 1 : 1.25) * lerp(.4, 1, op) * lerp(1.04, .86, q) * st, up = Y < 0 ? 0 : 1, col = tone(mix(bud, pal[(up + (k % 3 === 0 ? 1 : 0)) % pal.length], smooth(op * 1.4)))
      if (op < .12) dot(c, X, Y, s * .62, tone(mix(bud, k % 2 ? '#FFFFFF' : pal[0], .22))); else { posy(c, X, Y, s, p, h * 2 + a, col, w, tip); if (rich && op > .5) dot(c, X, Y, s * .16, tone(eye)) }
    }
  })
}
