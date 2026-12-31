import { D, TAU, GA, clamp, lerp, seg, smooth, out, back, spine, at, stem, place, blade, dot, mix, limbs, formOf } from '../kit.js'

const G = { leaf: '#8DB083', leafB: '#7CA074', back: '#648F78', backB: '#57826B', stem: '#A9BC92', cal: '#8FAE80', calB: '#7E9D70' }
const F = { a: '#F6CF5E', b: '#EDBE4B', c: '#E2AC3D', fluff: '#FBFBF6', line: '#DDE5DE', core: '#C9BFA4', seed: '#A2937A' }

function toothed(c, s, W, A, B) { // 边上一个个倒钩，像狮子的牙
  if (s.len < 1) return
  const N = Math.max(3, Math.round(s.len / 5)), side = m => { const p = []; for (let i = 0; i < N; i++) { const u = lerp(.16, .86, i / (N - 1)), w = W * .5 * Math.sin(Math.PI * lerp(.16, .74, i / (N - 1))) + .3, q = (k, n) => { const [x, y, a] = at(s, k); return [x + Math.cos(a) * m * n, y + Math.sin(a) * m * n] }; p.push(q(u + .02, w * .3), q(u - .025, w), q(u + .035, w * .74)) } return p }
  const [tx, ty] = at(s, 1), draw = (m, col) => { c.fillStyle = col; c.beginPath(); c.moveTo(s[0], s[1]); for (const q of side(m)) c.lineTo(...q); c.lineTo(tx, ty); for (let i = s.n; i >= 0; i--) c.lineTo(s[i * 3], s[i * 3 + 1]); c.fill() }
  draw(-1, A); draw(1, B)
}
function flower(e, x, y, ang, R, o, shut) { // 黄花：细细的舌瓣，夜里会合上
  const { c, tone } = e, f = seg(o, .35, 1) * lerp(1, .25, e.night) * (1 - shut), g = out(seg(o, 0, .5)), z = R * lerp(.35, 1, g)
  place(c, x, y, ang, () => {
    if (f > 0) for (const [n, k, A] of [[22, 1, F.c], [20, .84, F.b], [17, .64, F.a], [12, .42, F.a]]) for (let i = 0; i < n; i++) { const q = (i + (n % 3) * .3) / n * TAU, w = q > Math.PI ? q - TAU : q; place(c, 0, -z * .22 * (1 - f), w * smooth(f * 1.2), () => blade(c, z * k * lerp(.62, 1, back(f)), z * .15, tone(A), null, .7, .8)) }
    const s = 1 - smooth(seg(f, .1, .7)); if (s > 0) { blade(c, z * .95, z * .5 * s, tone(F.b), tone(F.c), .6, .7); for (const j of [-1, 1, 0]) place(c, j * z * .1, 0, j * 7 * D, () => blade(c, z * .86, z * .34 * s, tone(j ? G.calB : G.cal), tone(G.calB), .45, .3)) }
  }, 1, lerp(1, .74, smooth(f)))
}
function fluff(e, x, y, R, o) { // 绒球：每根小伞都从中间的点撑出去
  const { c, tone } = e, z = R * lerp(.3, 1, back(o)), rich = R * e.scale > 11, n = rich ? 34 : 20
  c.strokeStyle = tone(F.line); c.lineWidth = R * .035
  for (let k = n; k > 0; k--) {
    const d = z * Math.sqrt(k / n), a = k * GA, X = x + Math.cos(a) * d, Y = y + Math.sin(a) * d * .96; if (d > z * .3) { c.beginPath(); c.moveTo(x, y); c.lineTo(X, Y); c.stroke() }
    const w = R * .26; c.fillStyle = tone(F.fluff); c.beginPath(); for (let i = 0; i < 10; i++) { const q = i * TAU / 10 + a, h = i % 2 ? w * .42 : w; i ? c.lineTo(X + Math.cos(q) * h, Y + Math.sin(q) * h) : c.moveTo(X + Math.cos(q) * h, Y + Math.sin(q) * h) } c.fill()
    if (rich) dot(c, X, Y, R * .03, tone(F.core))
  }
  dot(c, x, y, R * .16 * o, tone(F.core))
}
function parachute(e, x, y, s, a) { const { c, tone } = e; c.save(); c.globalAlpha *= a; c.translate(x, y); c.rotate(.3); c.strokeStyle = tone(F.line); c.lineWidth = s * .09; c.beginPath(); c.moveTo(0, s); c.lineTo(0, 0); for (let i = -3; i <= 3; i++) { c.moveTo(0, 0); c.lineTo(Math.sin(i * .38) * s * .8, -Math.cos(i * .38) * s * .7) } c.stroke(); dot(c, 0, s, s * .09, tone(F.seed), s * .2); c.restore() }

export default {
  key: 'dandelion', zh: '蒲公英', en: 'dandelion', place: '老家在欧亚，如今各大洲都有', flex: .9, height: 58, full: 16,
  leaf: ['The edges of its leaves look like teeth.', '叶子边上一个个尖角，像牙齿。'],
  sentence: 'Its name means “lion’s tooth” in old French.', gloss: '它的英文名来自古法语，意思是「狮子的牙」。',
  petal: F.a,
  draw(e, day, r) {
    const { c, tone, b } = e, t = day / 16
    for (let i = 0; i < 11; i++) { // 贴地的一圈叶子
      const k = i % 2 ? 1 : -1, q = seg(t, .02 + i * .045, .42 + i * .055), a = k * lerp(12, 72, ((i * 5) % 11) / 10) + (r() - .5) * 8, L = 30 * (.8 + r() * .35), bk = i < 5
      if (q > 0) toothed(c, spine(0, 0, a * D * lerp(.5, 1, q), L * out(q), k * 12 * D, b * .3 + e.flutter(i) * .02, 12), lerp(3, 9.5, out(q)), tone(bk ? G.back : G.leaf), tone(bk ? G.backB : G.leafB))
    }
    // 花茎：开黄花、合上、再变成绒球；几根错开，坡上同时看得到几个阶段
    const S = limbs(e, r, 16, [[4, 50, .2, 5, 8.6, 1], [-17, 38, .5, -8, 8, 0], [20, 33, .8, 10, 7.6, 0], [-31, 28, 1.3, -10, 7.4, 0], [35, 40, 1.8, 10, 8, 1], [-8, 45, 2.4, -6, 8, 0], [13, 42, 3, 6, 8, 1]], 3, 8)
    S.map((q, i) => [q, i]).reverse().forEach(([[a, L, t0, cu, R], i]) => {
      const g = seg(t, t0 + .02, t0 + .62); if (g <= 0) return
      const s = spine(0, 0, a * D, L * out(g), cu * D, b); stem(c, s, 1.7, 1.2, tone(G.stem)); const [x, y, q] = at(s, 1), o = seg(t, t0 + .25, t0 + .8)
      const seedy = [[1, 0, 0, 0, 1, 0, 1], [1, 1, 0, 1, 1, 0, 1], [0, 0, 0, 0, 0, 0, 0], [0, 1, 0, 1, 0, 1, 1]][formOf(e)][i] // 有的全开着黄花，有的多半成了绒球
      const shut = seedy ? smooth(seg(t, t0 + 1, t0 + 1.15)) : 0, puff = seedy ? seg(t, t0 + 1.15, t0 + 1.4) : 0
      if (puff < 1) flower(e, x, y, q * .8, R * (1 - puff * .7), o, shut); if (puff > 0) fluff(e, x, y - R * .1, R * 1.12, puff)
      if (puff >= 1 && e.time !== undefined) for (let k = 0; k < 2; k++) { const u = (e.time * .075 + k * .5 + i * .23) % 1; parachute(e, x + (R + u * 62) * (e.flip || 1), y - R * .4 - u * 26 + Math.sin(u * 11 + k) * 4, 3.6, Math.sin(Math.PI * clamp(u * 1.02)) * .95) }
    })
  },
}
