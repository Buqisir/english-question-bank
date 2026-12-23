import { D, TAU, clamp, lerp, seg, smooth, out, back, spine, at, stem, place, blade, dot, mix, node, limbs, cap, formOf, cots } from '../kit.js'

const G = { leaf: '#8DB489', back: '#6C9A83', stem: '#93B787', cal: '#A3BE8C', calB: '#91AD7B' }
const C = { pink: ['#F3BFD3', '#E8A9C2', '#D98FAE'], deep: ['#CF6E97', '#BC5A85', '#A34870'], white: ['#FFFDFB', '#F3ECEE', '#E5D9DE'], pale: ['#F8DCE6', '#EFC9D8', '#E0B2C5'], peach: ['#F6CDB1', '#ECBB9D', '#DEA486'] }
const P = [['pink', 'deep', 'pale'], ['white', 'pale', 'pink'], ['deep', 'pink', 'deep'], ['peach', 'pale', 'peach']] // 同一株上也有深有浅

// 波斯菊：八片宽瓣，瓣尖有三个小缺口；苞是一颗小圆珠。
function flower(e, x, y, ang, R, o, F, sq) {
  const { c, tone } = e; if (o <= .02) return
  const g = out(seg(o, 0, .45)), f = seg(o, .42, 1), fan = smooth(f * 1.2), k = back(f), z = R * .34 * g
  const petal = (L, W, A, B) => { c.fillStyle = tone(A); c.beginPath(); c.moveTo(0, 0); c.bezierCurveTo(-W * .34, -L * .3, -W * .58, -L * .66, -W * .44, -L * .93); c.lineTo(-W * .2, -L * .95); c.lineTo(-W * .13, -L); c.lineTo(W * .1, -L * .97); c.lineTo(W * .2, -L); c.lineTo(W * .42, -L * .91); c.bezierCurveTo(W * .58, -L * .66, W * .34, -L * .3, 0, 0); c.fill(); c.fillStyle = tone(B); c.beginPath(); c.moveTo(0, 0); c.lineTo(W * .1, -L * .97); c.lineTo(W * .2, -L); c.lineTo(W * .42, -L * .91); c.bezierCurveTo(W * .58, -L * .66, W * .34, -L * .3, 0, 0); c.fill() }
  place(c, x, y, ang, () => {
    if (f > 0) for (const j of [4, 3, -3, 2, -2, 1, -1, 0]) place(c, 0, 0, j * TAU / 8 * fan, () => petal(lerp(z * 1.4, R, k), R * lerp(.16, .72, smooth(f)), F[Math.abs(j) % 2 ? 1 : 0], F[Math.abs(j) % 2 ? 2 : 1]))
    const s = 1 - smooth(seg(f, 0, .5)); if (s > 0) { dot(c, 0, -z * .8, z * .95 * s, tone(mix(G.cal, F[1], smooth(seg(o, .2, .5)))), z * 1.05 * s); for (const j of [-1, 1, 0]) place(c, 0, 0, j * 26 * D, () => blade(c, z * 1.5 * s, z * .7 * s, tone(j ? G.calB : G.cal), null, .4, .2)) }
    const q = smooth(seg(f, .3, .9)); if (q > 0) { dot(c, 0, 0, R * .2 * q, tone('#EFC65E')); for (let i = 0; i < 8; i++) dot(c, Math.cos(i * 2.4) * R * .13 * q, Math.sin(i * 2.4) * R * .13 * q, R * .03 * q, tone('#D8A443')) }
  }, 1, lerp(1, sq, fan))
}
function feather(e, x, y, ang, L, g, bk, m) { // 羽毛一样细的叶
  const { c, tone } = e, s = spine(x, y, ang, L * out(g), m * 24 * D, e.b * .3, 7); c.strokeStyle = tone(bk ? G.back : G.leaf); c.lineWidth = .72; c.lineCap = 'round'; c.beginPath(); c.moveTo(s[0], s[1]); for (let i = 1; i <= 7; i++) c.lineTo(s[i * 3], s[i * 3 + 1])
  for (let i = 1; i < 6; i++) { const [X, Y, q] = at(s, .16 + i * .14), l = L * (.42 - i * .045) * smooth(seg(g, .15, .9)); for (const n of [-1, 1]) { const a = q + n * 44 * D, x1 = X + Math.sin(a) * l, y1 = Y - Math.cos(a) * l; c.moveTo(X, Y); c.lineTo(x1, y1); if (e.detail) { const x2 = lerp(X, x1, .5), y2 = lerp(Y, y1, .5), a2 = a - n * 30 * D; c.moveTo(x2, y2); c.lineTo(x2 + Math.sin(a2) * l * .42, y2 - Math.cos(a2) * l * .42) } } } c.stroke()
}

export default {
  key: 'cosmos', zh: '波斯菊', alias: '格桑花', en: 'cosmos', place: '墨西哥', flex: 1, height: 96, full: 21,
  leaf: ['Its leaves are as thin as feathers.', '叶子细得像羽毛。'],
  sentence: 'Cosmos flowers dance in the lightest wind.', gloss: '一点点风，波斯菊就跳起舞来。',
  petal: C.pink[0],
  draw(e, day, r) {
    const { c, tone, b } = e, t = day / 21, F = P[formOf(e)].map(k => C[k]); cots(e, t, 9, 2.6, 5)
    const S = limbs(e, r, 21, [[-3, 84, 0, 5, 14], [19, 74, .18, 10, 13], [-20, 64, .36, -10, 12.4], [33, 52, .7, 12, 11.5], [-34, 50, 1.1, -12, 11.5], [9, 88, 1.7, 5, 12.5], [-11, 78, 2.3, -6, 12.5]], 3, 9)
    S.map((q, i) => [q, i]).reverse().forEach(([[a, L, t0, cu, R], i]) => {
      const g = seg(t, t0 + .03, t0 + .78); if (g <= 0) return
      const s = spine(0, 0, a * D, L * out(g), cu * D, b); stem(c, s, 1.8, .8, tone(G.stem)); const n = 5
      for (let k = 0; k < n; k++) for (const m of [-1, 1]) { const nd = node(s, lerp(.16, .74, k / (n - 1)), L, 28, 12); if (nd) { const [x, y, q] = at(s, nd[0]); feather(e, x, y, q + m * lerp(10, 48, smooth(nd[1])) * D + e.flutter(i * 8 + k) * .06, lerp(22, 12, k / (n - 1)), nd[1], i > 2 || i === 1, m) } }
      const o = seg(t, t0 + .42, t0 + 1.02) * cap(e, i), [x, y, q] = at(s, 1); const sb = seg(t, t0 + .7, t0 + 1.1); if (sb > 0 && i < 3) { const [bx, by, bq] = at(s, .8), m = i % 2 ? -1 : 1, s2 = spine(bx, by, bq + m * 30 * D, 13 * out(sb), -m * 18 * D, b * .3, 5); stem(c, s2, .9, .6, tone(G.stem)); const [X, Y, Q] = at(s2, 1); flower(e, X, Y, Q, R * .8, sb * .42, F[2], 1) }
      flower(e, x, y, q * .7 + (i % 2 ? .25 : -.2), R, o, F[i % 3], i % 2 ? .74 : .9)
    })
  },
}
