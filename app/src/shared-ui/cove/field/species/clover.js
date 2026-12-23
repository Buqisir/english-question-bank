import { D, TAU, clamp, lerp, seg, smooth, out, spine, at, stem, place, dot, blade } from '../kit.js'

const G = { ha: '#A9CF92', hb: '#95BF81', a: '#8FB784', b: '#7EA674', c: '#6D9A7C', d: '#608C70', stem: '#9DBD8C', mark: '#BFD6AF' }
function leaf(e, x, y, ang, R, n, g, dk, gold) { // 每片小叶是一颗心，心上有一道浅浅的弯
  const { c, tone } = e, f = smooth(g)
  place(c, x, y, ang, () => { for (let i = 0; i < n; i++) place(c, 0, 0, (i + (n === 4 ? .5 : 0)) * TAU / n * lerp(.3, 1, f), () => { for (const [m, col] of [[-1, gold ? G.ha : dk ? G.c : G.a], [1, gold ? G.hb : dk ? G.d : G.b]]) { c.fillStyle = tone(col); c.beginPath(); c.moveTo(0, 0); c.bezierCurveTo(m * R * .2, -R * .2, m * R * .62, -R * .5, m * R * .5, -R * .86); c.bezierCurveTo(m * R * .42, -R * 1.08, m * R * .1, -R * 1.06, 0, -R * .84); c.closePath(); c.fill() } c.strokeStyle = tone(G.mark); c.lineWidth = R * .07; c.beginPath(); c.moveTo(-R * .34, -R * .6); c.quadraticCurveTo(0, -R * .36, R * .34, -R * .6); c.stroke() }) }, 1, gold ? 1 : .86)
}

export default {
  key: 'clover', zh: '四叶草', en: 'four-leaf clover', place: '混在三叶草里', flex: .8, height: 36, full: 9, home: [.3, .93, .22, .88],
  leaf: ['Three leaves, three leaves, and three leaves.', '三片，三片，还是三片。'],
  sentence: 'Only one clover in about five thousand has four leaves.', gloss: '大约五千片三叶草里，才有一片长着四片叶。',
  petal: G.a, state: () => '找到了',
  draw(e, day, r) {
    const { c, tone, b } = e, t = day / 9
    const L = Array.from({ length: 19 }, (_, i) => { const m = i % 2 ? 1 : -1, q = ((i * 7) % 19) / 18; return { x: m * (q * 19 + 5) + (r() - .5) * 5, h: lerp(20, 8, q) * (.8 + r() * .4), R: 5.4 * (.85 + r() * .3), t0: r() * .45, m, dk: i < 7 } })
    for (const [i, l] of L.entries()) { const g = seg(t, l.t0, l.t0 + .45); if (g <= 0) continue; const s = spine(l.x * .55, 0, l.m * .22 + l.x * .008, l.h * out(g), l.x * .012, b, 6); stem(c, s, .9, .7, tone(G.stem)); const [x, y, q] = at(s, 1); leaf(e, x, y, q * .5 + i * 1.3 + e.flutter(i) * .05, l.R * out(g), 3, g, l.dk) }
    for (const [x0, h, t0] of [[-13, 26, .35], [15, 22, .5]]) { const g = seg(t, t0, t0 + .5); if (g <= 0) continue; const s = spine(x0 * .5, 0, x0 * .014, h * out(g), 0, b, 6); stem(c, s, .9, .8, tone(G.stem)); const [x, y] = at(s, 1), z = 4 * out(g); for (let k = 0; k < 13; k++) { const a = lerp(-120, 120, k / 12) * D; place(c, x, y - z * .5, a, () => blade(c, z * 1.05, z * .42, tone('#FBF8F6'), tone('#EFE6E8'), .6, .6)) } dot(c, x, y - z * .5, z * .5, tone('#F2E5E8')) }
    const g = seg(t, .55, 1); if (g > 0) { const s = spine(1, 0, .04, 33 * out(g), .06, b, 8); stem(c, s, 1.1, .9, tone(G.stem)); const [x, y, q] = at(s, 1); leaf(e, x, y, q + e.flutter(40) * .05, 9.4 * out(g), 4, g, false, true) }
  },
}
