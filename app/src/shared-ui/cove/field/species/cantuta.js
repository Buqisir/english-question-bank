import { D, clamp, lerp, seg, smooth, out, back, spine, at, stem, place, blade, dot, mix, node, limbs, cap, formOf, cots } from '../kit.js'

const G = { leaf: '#86A77C', leafB: '#75976D', back: '#5F8A72', backB: '#527C65', stem: '#A08A72', cal: '#A9BD84', calB: '#97AC74' }
const P = [{ t: '#F3C766', tb: '#E4B352', a: '#DE6A62', b: '#C95450' }, { t: '#EAA2B4', tb: '#DB8CA1', a: '#CF6288', b: '#B84F75' }, { t: '#F8E2A2', tb: '#EED188', a: '#F2C35C', b: '#E0AE49' }, { t: '#EFA36F', tb: '#E08F5B', a: '#D95F55', b: '#C24C47' }]
let F = P[0]

// 坎图花：一只只细长的小铃铛直直垂下来，黄色的筒，到口上翻成红色。
function bell(e, x, y, R, o, sway) {
  const { c, tone } = e; if (o <= .02) return
  const g = out(seg(o, 0, .55)), w = back(seg(o, .5, 1)), col = smooth(seg(o, .1, .45)), L = R * lerp(.35, 1.15, g), W = R * .42 * lerp(.5, 1, g)
  place(c, x, y, Math.PI + sway, () => {
    stem(c, spine(0, 0, 0, R * .3, 0, 0, 2), .6, .6, tone(G.stem)); c.translate(0, -R * .26)
    if (w > 0) { for (const j of [-1, 1]) { c.strokeStyle = tone('#F6E7C0'); c.lineWidth = .4; c.beginPath(); c.moveTo(0, -L * .8); c.lineTo(j * R * .07, -L - R * .3 * w); c.stroke(); dot(c, j * R * .07, -L - R * .3 * w, R * .05, tone('#E9C46C')) } }
    const tube = (m, a) => { c.fillStyle = tone(a); c.beginPath(); c.moveTo(0, 0); c.lineTo(m * W * .3, 0); c.quadraticCurveTo(m * W * .34, -L * .6, m * W * .52 * lerp(.6, 1, w), -L); c.lineTo(0, -L); c.fill() }
    tube(-1, mix(G.cal, F.t, col)); tube(1, mix(G.calB, F.tb, col))
    if (w < 1) place(c, 0, -L * .96, 0, () => blade(c, R * .34 * (1 - w * .6), W * (1 - w * .5), tone(mix(G.cal, F.a, col)), tone(mix(G.calB, F.b, col)), .35, .5))
    if (w > 0) for (const [q, A] of [[-62, F.b], [62, F.b], [-28, F.a], [28, F.a]]) place(c, Math.sin(q * D) * W * .3, -L * .94, q * D * lerp(.3, 1.15, w), () => blade(c, R * .42 * w, R * .3, tone(A), null, .6, .6))
    blade(c, L * .34, W * .8, tone(G.cal), tone(G.calB), .3, .35)
  })
}

export default {
  key: 'cantuta', zh: '坎图花', en: 'cantuta', place: '秘鲁的国花，玻利维亚的国花之一', local: { text: 'qantu', roman: '', lang: '克丘亚语', code: 'qu' }, flex: .7, height: 92, full: 25,
  leaf: ['Its thin branches bend like a fishing rod.', '枝条细细的，弯下来像钓鱼竿。'],
  sentence: 'Its flowers hang down like little bells.', gloss: '坎图花一朵朵垂下来，像小铃铛。',
  petal: P[0].a,
  draw(e, day, r) {
    F = P[formOf(e)]; const { c, tone, b } = e, t = day / 25; cots(e, t, 8, 5.4, 5)
    const S = limbs(e, r, 25, [[-20, 98, 0, 128, 13], [8, 74, .3, -120, 11.5], [-2, 60, .8, 112, 11], [-14, 52, 1.4, -100, 10.5], [10, 84, 2, 92, 11.5], [6, 88, 2.6, -112, 11.5]], 2, 8)
    S.map((q, i) => [q, i]).reverse().forEach(([[a, L, t0, cu, R], i]) => {
      const g = seg(t, t0 + .03, t0 + .84); if (g <= 0) return
      const s = spine(0, 0, a * D, L * out(g), cu * D * lerp(.3, 1, g), b * 1.2, 20); stem(c, s, i ? 2 : 2.8, .8, tone(G.stem)); const n = Math.round(L / 7), m0 = cu > 0 ? 1 : -1
      const N = i ? 4 : 6 // 铃铛从弯下来的那一段垂着，先外后里
      for (let k = 0; k < N; k++) { const u = lerp(.56, .98, k / (N - 1)), o = seg(t, t0 + .5 + (N - 1 - k) * .05, t0 + .92 + (N - 1 - k) * .05); if (o > 0) { const [x, y] = at(s, u); bell(e, x, y, R * lerp(1, .84, k / N), o * (k === 0 && i !== 1 ? .55 : 1) * cap(e, i), -(b * .9) + e.flutter(i * 5 + k) * .05) } }
      for (let k = 0; k < n; k++) for (const m of [-1, 1]) {
        const nd = node(s, lerp(.12, .98, k / (n - 1)), L, 22, 8); if (!nd) continue
        const lg = nd[1], [x, y, q] = at(s, nd[0]), z = lerp(9, 6.4, k / (n - 1)) * out(lg), bk = (k + (m > 0 ? 1 : 0)) % 3 === 0
        place(c, x, y, q + m * lerp(10, 58, smooth(lg)) * D + e.flutter(i * 8 + k) * .06, () => blade(c, z, z * .58, tone(bk ? G.back : G.leaf), tone(bk ? G.backB : G.leafB), .52, .5))
      }
    })
  },
}
