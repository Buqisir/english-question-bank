// 场景：天、海、远山、坡上的花田、潮池。全部是平色块；早晚只换一层调子。
import { CALM } from './weather.js'
import { TAU, clamp, lerp, mix, rng, smooth, seg, dot, blade, place } from './kit.js'

export const TOD = {
  dawn: { sky: ['#D5E3EC', '#F6E6D8'], sea: ['#BBD5DC', '#D3E3E0'], tint: '#F3D9C4', amt: .16, plant: .07, sun: '#FBEBC8', glow: '#F9DDBB', sy: .78, night: .35 },
  day: { sky: ['#CBE1EC', '#EAF3F3'], sea: ['#A3CDD6', '#C3E2DF'], tint: '#FFFFFF', amt: 0, plant: 0, sun: '#FFF6DC', glow: '#F5F1DE', sy: .34, night: 0 },
  dusk: { sky: ['#B6C3D9', '#F5D3B6'], sea: ['#A5B7CB', '#E6C9B7'], tint: '#B98078', amt: .24, plant: .13, sun: '#FBD9A4', glow: '#F7C79F', sy: .82, night: .7 },
  night: { sky: ['#22374F', '#4A6480'], sea: ['#31506B', '#486B82'], tint: '#1B3452', amt: .66, plant: .42, sun: '#F1EDD9', glow: '#6B829A', sy: .3, night: 1 },
}
const KEYS = Object.keys(TOD)
// 阴天、雾天的天和海（白天的颜色，早晚再叠一层调子）
const OVERCAST = { sky: ['#9FB3BD', '#CBD6D8'], sea: ['#94B3BB', '#B7CDCC'] }, MIST = '#E3EBEA', SNOW = '#F6FAFA'
export function light(w, air = CALM) { // w：四个时段各占多少，换时段时平滑过渡；air：天气的几个量（weather.js）
  const blend = f => KEYS.reduce((acc, k) => { const W = acc.w + w[k]; return w[k] ? { c: acc.c ? mix(acc.c, f(TOD[k]), w[k] / W) : f(TOD[k]), w: W } : acc }, { c: null, w: 0 }).c
  const num = f => KEYS.reduce((a, k) => a + w[k] * f(TOD[k]), 0)
  const L = { sky: [blend(t => t.sky[0]), blend(t => t.sky[1])], sea: [blend(t => t.sea[0]), blend(t => t.sea[1])], tint: blend(t => t.tint), amt: num(t => t.amt), plant: num(t => t.plant), sun: blend(t => t.sun), glow: blend(t => t.glow), sy: num(t => t.sy), night: num(t => t.night) }
  const dusk = h => mix(h, L.tint, L.amt * 1.12), gray = air.cloud * air.cloud * .85
  L.air = air
  for (const k of ['sky', 'sea']) L[k] = L[k].map((h, i) => mix(mix(h, dusk(OVERCAST[k][i]), gray), dusk(MIST), air.fog * .62))
  L.sunny = clamp(1 - air.cloud * air.cloud * 1.15 - air.fog * .45)
  L.disc = L.sunny * (1 - air.bow) // 彩虹总在太阳的对面：看得见虹的时候，太阳在身后，画面里没有它
  const cloudy = 1 - .75 * L.night, mist = mix(dusk(MIST), '#FFFFFF', .001).match(/[\d.]+/g), day = air.cloud * air.cloud
  L.cloud = [mix(mix('#FFFFFF', dusk('#FFFFFF'), 1 - .1 * cloudy), dusk('#A9BAC2'), day * .8), mix(dusk('#DEE8ED'), dusk('#93A7B1'), day * .8)]
  L.mist = a => `rgba(${mist[0]},${mist[1]},${mist[2]},${a.toFixed(3)})`
  L.drop = mix('#F4FAFB', L.tint, L.night * .35); L.splash = mix('#F2FAF9', L.tint, L.night * .3); L.flake = mix(SNOW, L.tint, L.amt * .42)
  const m1 = new Map(), m3 = new Map(), m2 = Array.from({ length: 13 }, () => new Map())
  L.land = h => { let v = m1.get(h); if (!v) m1.set(h, v = mix(mix(h, L.tint, L.amt), dusk('#7E959B'), gray * .2)); return v }
  L.ground = h => { let v = m3.get(h); if (!v) m3.set(h, v = mix(L.land(h), L.flake, air.snow * .7)); return v } // 会积雪的地面
  L.haze = mix(L.sea[1], '#C9DBD6', .5 * (1 - L.night))
  L.plantTone = d => { const q = Math.round(clamp(d, 0, 3) * 4), M = m2[q], a = q / 4 * (.26 + .3 * air.fog); return h => { let v = M.get(h); if (!v) M.set(h, v = mix(mix(mix(h, L.tint, L.plant), '#8FA3A4', gray * .13), L.haze, a)); return v } }
  return L
}

function hill(c, pts, floor, col) { // 过这些点的圆顺坡线，往下填满
  c.fillStyle = col; c.beginPath(); c.moveTo(-900, floor); c.lineTo(-900, pts[0][1]); c.lineTo(...pts[0])
  for (let i = 0; i < pts.length - 1; i++) { const a = pts[Math.max(0, i - 1)], b = pts[i], d = pts[i + 1], e = pts[Math.min(pts.length - 1, i + 2)]; c.bezierCurveTo(b[0] + (d[0] - a[0]) / 6, b[1] + (d[1] - a[1]) / 6, d[0] - (e[0] - b[0]) / 6, d[1] - (e[1] - b[1]) / 6, d[0], d[1]) }
  c.lineTo(4000, pts[pts.length - 1][1]); c.lineTo(4000, floor); c.closePath(); c.fill()
}
function yOn(pts, x) { for (let i = 0; i < pts.length - 1; i++) if (x <= pts[i + 1][0]) { const t = seg(x, pts[i][0], pts[i + 1][0]); return lerp(pts[i][1], pts[i + 1][1], smooth(t)) } return pts[pts.length - 1][1] }

// 版面：所有位置都按宽高比例算；tall 是手机竖着的样子。
export function layout(W, H, kind) {
  const tall = W / H < 1.05, f = (a, b) => tall ? b : a
  if (kind === 'window') return windowLayout(W, H)
  const hz = H * (kind === 'field' ? f(.3, .24) : f(.3, .25))
  const P = l => l.map(([x, y]) => [x * W, y * H])
  let rows, poolC
  if (kind === 'cove') {
    rows = tall ? [P([[-.02, .5], [.2, .5], [.42, .56], [.6, .68]]), P([[-.02, .6], [.22, .6], [.42, .68], [.55, .8]])] : [P([[-.02, .5], [.1, .5], [.24, .55], [.36, .68]]), P([[-.02, .66], [.12, .66], [.24, .72], [.33, .86]])]
    poolC = tall ? [.62, .82, .4, .12] : [.6, .76, .26, .16]
  } else {
    const f1 = kind === 'field'
    rows = tall
      ? [P([[-.02, .43], [.25, .415], [.55, .45], [.8, f1 ? .44 : .5], [1.02, f1 ? .42 : .55]]), P([[-.02, .54], [.3, .53], [.62, .56], [1.02, f1 ? .54 : .62]]), P([[-.02, .67], [.3, .66], [.65, .69], [1.02, f1 ? .67 : .74]]), P([[-.02, .82], [.3, .8], [.6, .84], [.82, f1 ? .82 : .93], [1.02, f1 ? .81 : 1.02]])]
      : [P([[-.02, .43], [.18, .42], [.42, .455], [.66, f1 ? .45 : .52], [.84, f1 ? .43 : .6], [1.02, f1 ? .42 : .66]]), P([[-.02, .55], [.2, .54], [.45, .58], [.68, f1 ? .57 : .66], [.86, f1 ? .55 : .77], [1.02, f1 ? .54 : .84]]), P([[-.02, .7], [.2, .69], [.44, .73], [.62, f1 ? .72 : .82], [.78, f1 ? .7 : .95], [1.02, f1 ? .69 : 1.1]]), P([[-.02, .88], [.18, .865], [.4, .91], [.56, f1 ? .9 : 1.02], [1.02, f1 ? .87 : 1.3]])]
    poolC = f1 ? null : tall ? [.76, .915, .235, .05] : [.835, .875, .125, .082]
  }
  const S = tall ? W / 390 : Math.min(W / 1180, H / 600)
  const scale = i => (tall ? [.52, .7, .9, 1.1] : [.84, 1.12, 1.44, 1.78])[kind === 'cove' ? i + 2 : i] * S * (kind === 'cove' ? .92 : 1)
  // 花位：每排沿着坡线排开，前后排错开；太靠边、太靠池子的不要
  const slots = [], r = rng(20261222)
  rows.forEach((pts, i) => {
    const n = kind === 'cove' ? (tall ? 3 : 4) : (tall ? [8, 8, 6, 5] : [10, 9, 7, 5])[i], sc = scale(i), x1 = kind === 'cove' ? pts[pts.length - 1][0] * .86 : W
    for (let k = 0; k < n; k++) {
      const x = x1 * ((k + (i % 2 ? .5 : .2) + .35 * (r() - .5) + .15) / n), y = yOn(pts, x) + (i === rows.length - 1 ? .05 : .035) * H * (.5 + r() * .7)
      if (x < W * .035 || x > W * .965 || y > H * .985) continue
      if (poolC && Math.hypot((x - poolC[0] * W) / (poolC[2] * W * 1.1), (y - poolC[1] * H) / (poolC[3] * H * 1.45)) < 1.08) continue
      if (offShelf({ kind, tall, W, H }, x, y)) continue
      slots.push({ x, y, s: sc * (.93 + r() * .14), row: i, depth: 1 - i / 3 })
    }
  })
  return { W, H, tall, hz, rows, pool: poolC, kind, slots, S }
}

// 个人空间页顶那一条：矮而宽，只有两层坡，花背后就是海。
function windowLayout(W, H) {
  const narrow = W < 560, S = H / 330, rows = [[[-.02, .7], [.2, .67], [.45, .72], [.7, .69], [1.02, .73]], [[-.02, .9], [.25, .87], [.55, .92], [.8, .88], [1.02, .91]]].map(l => l.map(([x, y]) => [x * W, y * H]))
  const slots = [], r = rng(20261223)
  rows.forEach((pts, i) => { const n = narrow ? 5 : 10; for (let k = 0; k < n; k++) { const x = W * (k + (i ? .62 : .22) + .3 * (r() - .5)) / n, y = yOn(pts, x) + H * (.02 + r() * .03); if (x > W * .03 && x < W * .97) slots.push({ x, y, s: [1.5, 1.85][i] * S * (.93 + r() * .14), row: i, depth: 1 - i }) } })
  return { W, H, tall: false, hz: H * .4, rows, pool: null, kind: 'window', slots, S }
}

export function back(c, V, L) {
  const { W, H, hz, rows, kind, tall, S } = V, land = L.land
  let g = c.createLinearGradient(0, 0, 0, hz); g.addColorStop(0, L.sky[0]); g.addColorStop(1, L.sky[1]); c.fillStyle = g; c.fillRect(-W, -H, W * 3, H + hz + 1)
  const sx = W * (tall ? .7 : .7), sy = hz * L.sy, sr = 17 * S * (tall ? .9 : 1)
  if (L.disc > .02) { c.globalAlpha = L.disc; dot(c, sx, sy, sr * 3.1, mix(L.sky[1], L.glow, .4)); dot(c, sx, sy, sr * 1.95, mix(L.sky[1], L.glow, .8)); dot(c, sx, sy, sr, L.sun); c.globalAlpha = 1 }
  if (L.night > .75 && L.sunny > .4) { const r = rng(5), a = seg(L.night, .75, 1); for (let i = 0; i < 34; i++) { const X = r() * W, Y = r() * hz * .62, q = r(); if (Math.hypot(X - sx, Y - sy) > sr * 3.4) dot(c, X, Y, (.6 + q * .8) * S * a, '#C9D6E0') } }
  const U = l => l.map(([x, y]) => [x * W, hz + y * H])
  if (kind === 'field') {
    hill(c, U([[-.02, -.05], [.2, -.1], [.45, -.06], [.7, -.11], [1.02, -.05]]), H, land('#BCD0D6'))
    hill(c, U([[-.02, -.01], [.25, -.04], [.5, .0], [.78, -.045], [1.02, -.01]]), H, land('#A9C3C1'))
    hill(c, U([[-.02, .05], [.3, .03], [.6, .06], [1.02, .03]]), H, land('#BACDB4'))
  } else {
    hill(c, U([[-.02, -.075], [.14, -.105], [.3, -.09], [.48, -.05], [.7, -.03], [.92, -.012], [1.02, 0]]), hz, land('#C3D6DD'))
    hill(c, U([[-.02, -.055], [.12, -.06], [.26, -.03], [.38, -.006], [.44, 0]]), hz, land('#A9C1CB'))
    g = c.createLinearGradient(0, hz, 0, H * .8); g.addColorStop(0, L.sea[0]); g.addColorStop(1, L.sea[1]); c.fillStyle = g; c.fillRect(-W, hz, W * 3, H - hz)
    const stack = (x, w, h, m = 1) => { const X = x * W, Y = hz + .018 * H; c.save(); c.translate(X, Y); c.scale(w * S * m, h * S)
      c.fillStyle = land('#6F8C99'); c.beginPath(); c.moveTo(-1.1, 0); c.bezierCurveTo(-.95, -.12, -.7, -.2, -.62, -.42); c.bezierCurveTo(-.55, -.72, -.3, -1, .02, -1); c.bezierCurveTo(.3, -.98, .36, -.7, .5, -.46); c.bezierCurveTo(.6, -.2, .95, -.16, 1.15, 0); c.fill()
      c.fillStyle = land('#8FA8B3'); c.beginPath(); c.moveTo(-.62, -.42); c.bezierCurveTo(-.55, -.72, -.3, -1, .02, -1); c.bezierCurveTo(.22, -.99, .32, -.82, .4, -.64); c.bezierCurveTo(.1, -.6, -.1, -.74, -.24, -.5); c.bezierCurveTo(-.34, -.36, -.5, -.5, -.62, -.42); c.fill(); c.restore() }
    stack(.56, 34, 46); stack(.93, 24, 32, -1)
    if (!tall) stack(.625, 13, 15)
  }
}

// 会动的水光：只有几条横的短纹，慢慢伸缩
export function glints(c, V, L, T) {
  if (V.kind === 'field') return
  const { W, H, hz, tall, S } = V, sx = W * .7, bottom = V.rows[0].reduce((m, p) => Math.max(m, p[1]), 0)
  const col = mix(L.sea[0], L.sun, .62 * L.disc); c.fillStyle = col
  for (let i = 0; i < 9; i++) {
    const y = hz + (i + .7) * (bottom - hz) / 10, w = (9 + 34 * Math.pow(Math.sin((i + 1.6) / 11 * Math.PI), .8)) * S * (1 + .28 * Math.sin(T * .9 + i * 1.7)), x = sx + Math.sin(i * 2.4 + T * .35) * 7 * S, h = (3 + i * .42) * S
    c.beginPath(); c.moveTo(x - w, y); c.quadraticCurveTo(x, y - h, x + w, y); c.quadraticCurveTo(x, y + h, x - w, y); c.fill()
  }
  c.fillStyle = mix(L.sea[1], '#FFFFFF', .3 * (1 - L.night * .8))
  for (let i = 0; i < 7; i++) {
    const x = W * ((i * .37 + .08) % 1) + Math.sin(T * .3 + i) * 10 * S, y = hz + H * (.035 + .022 * i), w = (16 + 9 * (i % 3)) * S * (1 + .2 * Math.sin(T * .7 + i * 2.1))
    c.beginPath(); c.moveTo(x - w, y); c.quadraticCurveTo(x, y - 3 * S, x + w, y); c.quadraticCurveTo(x, y + 2.6 * S, x - w, y); c.fill()
  }
}

const GROUND = [['#B9CDB0', '#AEC4A6'], ['#A9C1A1', '#9EB897'], ['#98B391', '#8DAA87'], ['#88A583', '#7D9B79']]
export function ground(c, V, L, i) { // 第 i 层坡，带一道道田垄
  const { W, H, rows, kind, S } = V, pts = rows[i], k = kind === 'cove' ? i + 2 : i, land = L.ground
  if (kind === 'cove' && i === 0) { const R = V.tall
    hill(c, (R ? [[-.02, .5], [.4, .5], [.62, .58], [.8, .56], [1.02, .52]] : [[-.02, .5], [.2, .47], [.42, .52], [.56, .62], [.7, .58], [.86, .52], [1.02, .54]]).map(([x, y]) => [x * W, y * H]), H, land('#8AA1AD'))
    hill(c, (R ? [[-.02, .56], [.4, .58], [.62, .66], [.85, .62], [1.02, .6]] : [[-.02, .56], [.26, .56], [.46, .6], [.6, .68], [.76, .64], [1.02, .62]]).map(([x, y]) => [x * W, y * H]), H, land('#748C99')) }
  const right = pts[pts.length - 1]
  const p2 = kind === 'cove' ? [...pts, [right[0] + W * .05, H * 1.05], [right[0] + W * .08, H * 1.6]] : pts
  hill(c, p2, H * 1.6, land(GROUND[k][0]))
  if (kind !== 'cove') for (let n = 1; n <= 2; n++) { // 田垄：顺着坡线走的两道浅影
    const dy = (n * .045 + .004) * H * (.6 + k * .18), th = (.7 + k * .32) * 2.4 * S
    c.fillStyle = land(GROUND[k][1]); c.beginPath(); const N = 40, X = j => W * (j / 26 - .27)
    for (let j = 0; j <= N; j++) { const x = X(j), y = yOn(pts, x) + dy + Math.sin(j * .7 + n * 2 + i) * 1.6 * S; j ? c.lineTo(x, y) : c.moveTo(x, y) }
    for (let j = N; j >= 0; j--) { const x = X(j), y = yOn(pts, x) + dy + Math.sin(j * .7 + n * 2 + i) * 1.6 * S + th * (.45 + .55 * Math.abs(Math.sin(j * .5 + n + i * 1.3))); c.lineTo(x, y) }
    c.closePath(); c.fill()
  }
}
// 右下角是礁石滩：坡走到这里露出石头，潮池就在石头中间，一直连到海
const SHELF = tall => tall ? [[.36, 1.04], [.47, .93], [.62, .855], [.78, .81], [.9, .7], [1.02, .585]] : [[.67, 1.04], [.715, .93], [.775, .82], [.85, .755], [.93, .68], [1.02, .6]]
export function shelf(c, V, L) {
  cover(c, V, L)
  if (V.kind !== 'slope') return
  const { W, H, tall } = V, p = SHELF(tall).map(([x, y]) => [x * W, y * H])
  hill(c, p, H * 1.6, mix(L.land('#93A9B4'), L.flake, L.air.snow * .75)); hill(c, p.map(([x, y], i) => [x + W * (tall ? .035 : .018), y + H * (.016 + .006 * (i % 2))]), H * 1.6, L.land('#7F96A2'))
  hill(c, (tall ? [[.7, 1.04], [.86, .9], [.93, .8], [1.02, .72]] : [[.86, 1.04], [.93, .87], [.97, .78], [1.02, .72]]).map(([x, y]) => [x * W, y * H]), H * 1.6, L.land('#6F8894'))
}
const offShelf = (V, x, y) => { if (V.kind !== 'slope') return false; const p = SHELF(V.tall).map(([a, b]) => [a * V.W, b * V.H]); return x > p[0][0] - V.W * .02 && y > yOn(p, x + V.W * (V.tall ? .06 : .03)) - V.H * .015 }
// 云影：顺着风慢慢扫过坡地，坡再空也有东西在动
export function clouds(c, V, L, T) {
  const { W, H, rows } = V, p = rows[0], a = (.034 + .03 * L.air.cloud) * (1 - L.night * .75) * (1 - L.air.fog) * (1 - L.air.rain) * (1 - .8 * L.air.snow); if (a < .002) return; c.save(); c.beginPath(); c.moveTo(-W, H * 1.6); c.lineTo(-W, p[0][1])
  for (const [x, y] of p) c.lineTo(x, y + 1); c.lineTo(W * 2, p[p.length - 1][1]); c.lineTo(W * 2, H * 1.6); c.clip(); c.globalAlpha = a; c.fillStyle = L.land('#3F6E62')
  for (let i = 0; i < 4; i++) { const span = W * 1.7, x = ((i * .27 * span + T * (9 + i * 2) * V.S) % span) - W * .35, y = H * (.47 + ((i * .31) % .5)), w = W * (.12 + (i % 3) * .035), h = H * .026 * (1 + i * .2)
    for (const k of [1, .84, .68]) { c.beginPath(); for (const [u, v, q] of [[-.55, .3, .6], [0, 0, .8], [.6, .35, .62]]) { c.moveTo(x + (u + q * k) * w, y + v * h * 2); c.ellipse(x + u * w, y + v * h * 2, q * k * w, h * k * (1 + q * .5), 0, 0, TAU) } c.fill() } }
  c.restore()
}
// 两只海鸥，隔一阵滑过去一趟
export function gulls(c, V, L, T) {
  if (L.night > .5 || L.air.rain + L.air.fog + L.air.snow > .4) return; const { W, hz, S } = V, col = mix(L.sky[1], '#FFFFFF', .7), dk = L.land('#8CA3AF')
  for (let i = 0; i < 2; i++) { const span = W * 1.5, x = W * 1.2 - ((T * (15 + i * 2) * S + i * 210 * S + W * .42) % span), y = hz * (.78 + i * .13) + Math.sin(T * .35 + i * 2) * hz * .05, f = Math.sin(T * 1.1 + i) > .3 ? Math.sin(T * 5 + i) * .34 : .1, s = S * (.62 - i * .14)
    for (const m of [-1, 1]) place(c, x, y, m * (1.5 - f), () => blade(c, 17 * s, 4.4 * s, m < 0 ? col : dk, null, .4, .16, m * .3)); dot(c, x, y + .6 * s, 3.6 * s, col, 1.7 * s) }
}
// 贴地的小叶：画死在坡上，不费力气
function cover(c, V, L) {
  const r = rng(911), n = V.tall ? 46 : 104
  for (let i = 0; i < n; i++) { const row = r() * V.rows.length | 0, k = V.kind === 'cove' ? row + 2 : row, pts = V.rows[row], x = V.W * (r() * 1.3 - .15), y = yOn(pts, x) + V.H * (.018 + r() * .09), s = [.5, .7, .95, 1.25][Math.min(3, k)] * V.S * (V.tall ? .7 : 1); if (offShelf(V, x, y) || y > V.H * 1.1) continue
    const col = L.ground(['#A6BF9D', '#96B28F', '#86A382', '#759272'][Math.min(3, k)]); for (let j = 0; j < 5; j++) { const a = r() * TAU, d = r() * 9 * s; dot(c, x + Math.cos(a) * d, y + Math.sin(a) * d * .35, (2 + r() * 1.6) * s, col, (1.1 + r() * .7) * s) }
    if (i % 4 === 0) for (let j = 0; j < 3; j++) { const X = x + (r() - .5) * 20 * s, Y = y - r() * 4 * s; dot(c, X, Y, 1.5 * s, L.land('#EEF3EA'), 1.2 * s); dot(c, X, Y, .5 * s, L.land('#E9CF86')) } }
}
// 石缝里的花：海石竹，一小团细叶、几颗粉球
export function crack(c, V, L, day, b) {
  const { W, H, tall, S } = V, x = W * (tall ? .905 : .905), y = H * (tall ? .765 : .765), s = S * (tall ? 1 : 1.4), g = smooth(seg(day, 0, 9)), o = smooth(seg(day, 6, 16))
  c.save(); c.translate(x, y); c.scale(s, s); // 一道石缝，花从中间长出来
  c.fillStyle = L.land('#4F6875'); c.beginPath(); c.moveTo(-25, 6.4); c.lineTo(-17, 2.6); c.lineTo(-9, 1.2); c.lineTo(-1, -1.2); c.lineTo(8, -.6); c.lineTo(15, -4.6); c.lineTo(23, -7); c.lineTo(15.4, -2.4); c.lineTo(9, 1.8); c.lineTo(1, 2.4); c.lineTo(-8, 3.4); c.lineTo(-16, 4.6); c.closePath(); c.fill()
  c.beginPath(); c.moveTo(7, 0); c.lineTo(12, 5.4); c.lineTo(14.6, 10.6); c.lineTo(10.4, 6.4); c.lineTo(4.6, 1.6); c.fill()
  for (let j = -5; j <= 5; j++) place(c, j * .7, 0, j * .24 + b, () => blade(c, (9 - Math.abs(j) * .6) * g, 1.9 * g, L.land(j % 2 ? '#7FA287' : '#6B917B'), null, .4, .1, j * .03))
  ;[[-.34, 15, 3.1], [.05, 20, 3.7], [.4, 14, 2.8], [-.1, 13, 2.4]].forEach(([a, h, q], j) => place(c, a * 4, -1, a + b * 1.4, () => { const u = clamp(o * 1.6 - j * .2); if (u <= 0) return; c.fillStyle = L.land('#7F9F84'); c.fillRect(-.35, -h * u, .7, h * u); c.translate(0, -h * u); const p = L.land('#E3A0B0'), d = L.land('#CF8499'); dot(c, 0, 0, q * u, d); dot(c, -q * .25, -q * .25, q * .72 * u, p) }))
  c.restore(); return [x, y - 12 * s, 26 * s]
}
// 远处的鲸：背脊浮出来，喷一口气，再慢慢翘尾下潜。t 是这一趟走到第几秒
export const WHALE = 11
export function whale(c, V, L, t) {
  if (t < 0 || t > WHALE) return null
  const { W, H, hz, tall, S } = V, x = W * (tall ? .3 : .37) + t * 1.5 * S, y = hz + H * (tall ? .052 : .046), s = S * (tall ? 1.15 : 1.6), dark = L.land('#5C7684'), lit = L.land('#7A929E')
  const up = smooth(seg(t, 0, 1.6)) * (1 - smooth(seg(t, 4.6, 6.4))), tail = smooth(seg(t, 5.8, 7.4)), sink = smooth(seg(t, 7.9, 9.6))
  c.save(); c.translate(x, y); c.scale(s, s)
  const wave = mix(L.sea[1], '#FFFFFF', .42 * (1 - L.night * .7)), lap = (px, w) => { c.fillStyle = wave; c.beginPath(); c.moveTo(px - w, 1); c.quadraticCurveTo(px, -1.4, px + w, 1); c.quadraticCurveTo(px, 3.2, px - w, 1); c.fill() }
  c.save(); c.beginPath(); c.rect(-60, -80, 160, 81); c.clip()
  if (up > 0) { c.save(); c.translate(0, 12 * (1 - up)); c.fillStyle = dark; c.beginPath(); c.moveTo(-27, 6); c.bezierCurveTo(-24, -4, -13, -9.5, -2, -9.5); c.bezierCurveTo(12, -9.5, 20, -3, 33, 6); c.fill(); c.beginPath(); c.moveTo(9, -8); c.bezierCurveTo(12, -11, 15, -12.4, 18, -12.2); c.bezierCurveTo(16.6, -9.4, 18, -6, 21, -3.6); c.lineTo(9, -5); c.fill(); c.fillStyle = lit; c.beginPath(); c.moveTo(-22, 0); c.bezierCurveTo(-18, -6, -10, -9.2, -2, -9.4); c.bezierCurveTo(6, -9.4, 12, -7.4, 18, -4); c.bezierCurveTo(6, -7.4, -10, -6.6, -22, 0); c.fill(); c.restore() }
  if (tail > 0 && sink < 1) { c.save(); c.translate(24, 22 - 21 * tail + 24 * sink); c.rotate(-.14 + .2 * sink); c.fillStyle = dark; c.beginPath(); c.moveTo(-3, 12); c.bezierCurveTo(-2.4, 2, -1.8, -4, -1.2, -8); c.bezierCurveTo(-6, -9, -12, -13, -15, -18); c.bezierCurveTo(-8, -18.6, -2.6, -16.5, 0, -13.4); c.bezierCurveTo(2.6, -16.5, 8, -18.6, 15, -18); c.bezierCurveTo(12, -13, 6, -9, 1.2, -8); c.bezierCurveTo(1.8, -4, 2.4, 2, 3, 12); c.fill(); c.restore() }
  c.restore()
  if (t > 1.4 && t < 4.6) { // 喷气：几十颗水沫，往上冲、散开、落回去
    const col = mix(L.sky[1], '#FFFFFF', .62 * (1 - L.night * .5)), r = rng(41)
    for (let i = 0; i < 34; i++) { const t0 = 1.4 + r() * 1.1, a = (r() - .5) * .62, v = 34 + r() * 17, u = t - t0, z = 1.1 + r() * 1.5; if (u < 0 || u > 1.7) continue; const x = -12 + Math.sin(a) * v * u * .72 + u * u * 1.6, y = -9 * up - Math.cos(a) * v * u * .9 + 15 * u * u; if (y > 0) continue; c.globalAlpha = smooth(seg(u, 0, .12)) * (1 - smooth(seg(u, .75, 1.7))) * .92; dot(c, x, y, z * (1 + u * 1.5), col) } c.globalAlpha = 1 }
  if (up > .05) { lap(-26, 9 * up); lap(30, 11 * up) } if (tail > 0 && sink < 1) lap(24, 12 * (1 - sink)); const still = seg(t, 9, WHALE); if (t > 7.6 && still < 1) lap(24, 8 + 14 * still * (1 - still))
  c.restore(); return [x, y - 8 * s, 40 * s]
}
export function seedling(c, x, y, s, t, L) { // 一粒飘着的种子
  place(c, x, y, Math.sin(t * 5) * .5 + .5, () => { blade(c, 8 * s, 5 * s, L.land('#A98B63'), L.land('#8E7350'), .4, .3); place(c, 0, -7.4 * s, 0, () => { for (const a of [-.7, -.35, 0, .35, .7]) place(c, 0, 0, a, () => blade(c, 8 * s, 1.1 * s, mix(L.sky[1], '#FFFFFF', .6), null, .6, .5)) }) })
}
export function tufts(V) { // 坡边的草：位置固定，跟着风一起弯
  const r = rng(77), list = []
  V.rows.forEach((pts, i) => { const n = V.kind === 'cove' ? 7 : V.tall ? 13 : 26, x1 = V.kind === 'cove' ? pts[pts.length - 1][0] * .8 : V.W; for (let k = 0; k < n; k++) { const x = x1 * (k + r()) / n, y = yOn(pts, x) + r() * V.H * .012; if (V.pool && V.kind !== 'cove' && x > (V.pool[0] - V.pool[2] * 1.2) * V.W && Math.abs(y - V.pool[1] * V.H) < V.pool[3] * V.H * 1.9) continue;if (offShelf(V, x, y)) continue; list.push({ x, y: y + 1, row: i, s: [.5, .7, .95, 1.25][V.kind === 'cove' ? i + 2 : i] * V.S * (V.tall ? .72 : 1), n: 3 + (r() * 3 | 0), k: r() * 9 }) } })
  return list
}
export function tuft(c, t, L, b) {
  const col = L.ground(['#A3BD9B', '#93AF8C', '#839F7E', '#74916F'][Math.min(3, t.row)])
  for (let j = 0; j < t.n; j++) place(c, t.x + (j - t.n / 2) * 2.2 * t.s, t.y, (j - (t.n - 1) / 2) * .27 + b * 1.1 + Math.sin(t.k + j * 3) * .1, () => blade(c, (11 + 5 * Math.sin(t.k * 3 + j * 2)) * t.s, 2.8 * t.s, col, null, .35, .1, .12 + b * .4))
}

// 潮池：贝壳、海星这些，点得到
export function pool(c, V, L, items, T) {
  if (!V.pool) return
  const { W, H, tall } = V, land = L.land, [px, py, pw, ph] = V.pool, x = px * W, y = py * H, a = pw * W, b = ph * H, S = V.S * (tall ? 1.05 : 1.3) * (V.kind === 'cove' ? 1.5 : 1)
  const blob = (k, col, dy = 0) => { c.fillStyle = col; c.beginPath(); const n = 9; const P = i => { const q = i / n * TAU, m = k * (1 + .055 * Math.sin(q * 3 + 1) + .04 * Math.sin(q * 5)); return [x + Math.cos(q) * a * m, y + dy + Math.sin(q) * b * (k + (m - k) * 1.4)] }
    let p = P(0), q = P(1); c.moveTo((p[0] + q[0]) / 2, (p[1] + q[1]) / 2); for (let i = 1; i <= n; i++) { p = P(i); q = P(i + 1); c.quadraticCurveTo(p[0], p[1], (p[0] + q[0]) / 2, (p[1] + q[1]) / 2) } c.fill() }
  const rock = (u, v, k, h, m, tone) => place(c, x + u * a, y + v * b, 0, () => { // 一块石头：背光一面、受光一面
    c.scale(k * a * m, k * a * h)
    c.fillStyle = land(['#6F8894', '#647D8A', '#7A929D'][tone]); c.beginPath(); c.moveTo(-1, .3); c.bezierCurveTo(-1.02, -.2, -.7, -.62, -.2, -.72); c.bezierCurveTo(.3, -.82, .74, -.5, .92, -.12); c.bezierCurveTo(1.06, .16, 1, .42, .8, .5); c.bezierCurveTo(.3, .64, -.5, .62, -1, .3); c.fill()
    c.fillStyle = land(['#93A9B4', '#8AA1AC', '#9FB3BC'][tone]); c.beginPath(); c.moveTo(-.98, .12); c.bezierCurveTo(-.96, -.26, -.68, -.62, -.2, -.72); c.bezierCurveTo(.3, -.82, .74, -.5, .9, -.16); c.bezierCurveTo(.5, -.3, .3, .02, -.1, -.06); c.bezierCurveTo(-.5, -.14, -.7, .16, -.98, .12); c.fill() })
  rock(-.62, -.86, .36, .42, 1, 0); rock(.02, -1.04, .4, .4, -1, 2); rock(.66, -.82, .38, .46, 1, 1); rock(-1.02, -.3, .27, .6, -1, 1); rock(1.04, -.2, .3, .6, 1, 0)
  blob(1.09, land('#728A96')); blob(1, land('#468A87')); blob(.955, land('#69AEA8'), b * .085)
  c.save(); c.beginPath(); c.ellipse(x, y + b * .05, a * .94, b * .9, 0, 0, TAU); c.clip()
  c.fillStyle = mix(land('#6BB0AA'), L.sun, .3); for (let i = 0; i < 3; i++) { const gx = x + a * (-.3 + i * .42) + Math.sin(T * .5 + i * 2) * 5 * S, gy = y - b * (.52 - i * .2), w = (13 - i * 2) * S * (1 + .22 * Math.sin(T * .8 + i)); c.beginPath(); c.moveTo(gx - w, gy); c.quadraticCurveTo(gx, gy - 1.7 * S, gx + w, gy); c.quadraticCurveTo(gx, gy + 1.7 * S, gx - w, gy); c.fill() }
  c.restore()
  items.forEach(it => { it.x = x + it.u * a; it.y = y + it.v * b; it.s = S * it.k; place(c, it.x, it.y, it.r, () => { c.scale(it.s, it.s * .86); SHELL[it.kind](c, land) }) })
  rock(-1.0, .5, .3, .5, 1, 2); rock(-.55, .98, .4, .4, -1, 0); rock(.08, 1.2, .42, .36, 1, 1); rock(.72, 1.02, .42, .42, -1, 2); rock(1.08, .5, .27, .6, 1, 1)
}
const SHELL = {
  star(c, t) { c.fillStyle = t('#3F7F7C'); c.save(); c.translate(1, 2.4); arm(c); c.restore(); c.fillStyle = t('#EDB07C'); arm(c); c.fillStyle = t('#F6CFA6'); for (let k = 0; k < 5; k++) for (let j = 1; j < 4; j++) { const a = k * TAU / 5; dot(c, Math.sin(a) * j * 3, -Math.cos(a) * j * 3, .85 - j * .14, t('#F7D6B2')) } },
  scallop(c, t) { c.fillStyle = t('#3F7F7C'); fan(c, 1, 2); c.fillStyle = t('#F6E6DC'); fan(c, 0, 0); for (let k = -2; k <= 2; k++) place(c, 0, 5.6, k * .42, () => blade(c, 15.4 - Math.abs(k) * 1.1, 2.6, t('#E9C2B4'), null, .75, .6)) },
  clam(c, t) { dot(c, 1, 2, 11, t('#3F7F7C'), 7.4); dot(c, 0, 0, 11, t('#E9EDEA'), 7.4); dot(c, 0, 1, 8.8, t('#D2DBD8'), 5.6); dot(c, 0, 1.6, 6.6, t('#F1D9C2'), 3.8) },
  stone(c, t) { dot(c, 1, 2, 10, t('#3F7F7C'), 6.6); dot(c, 0, 0, 10, t('#A9B9C1'), 6.6); dot(c, -1.6, -1.8, 6.6, t('#C2CFD5'), 3.5) },
}
function arm(c) { c.beginPath(); for (let k = 0; k < 5; k++) { const a = k * TAU / 5, m = a + TAU / 10, n = a - TAU / 10; if (!k) c.moveTo(Math.sin(n) * 5, -Math.cos(n) * 5); c.bezierCurveTo(Math.sin(a - .3) * 10, -Math.cos(a - .3) * 10, Math.sin(a - .16) * 13.5, -Math.cos(a - .16) * 13.5, Math.sin(a) * 14, -Math.cos(a) * 14); c.bezierCurveTo(Math.sin(a + .16) * 13.5, -Math.cos(a + .16) * 13.5, Math.sin(a + .3) * 10, -Math.cos(a + .3) * 10, Math.sin(m) * 5, -Math.cos(m) * 5) } c.fill() }
function fan(c, x, y) { c.beginPath(); c.moveTo(x - 3.4, y + 8.6); c.lineTo(x + 3.4, y + 8.6); c.lineTo(x + 3, y + 6); c.bezierCurveTo(x + 12, y + 2, x + 14, y - 5, x + 9, y - 8.6); c.bezierCurveTo(x + 4, y - 11.4, x - 4, y - 11.4, x - 9, y - 8.6); c.bezierCurveTo(x - 14, y - 5, x - 12, y + 2, x - 3, y + 6); c.closePath(); c.fill() }
