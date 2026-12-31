import { D, TAU, clamp, lerp, seg, smooth, out, back, spine, at, stem, place, blade, dot, mix, limbs, cap, formOf, ribbon } from '../kit.js'

const G = { leaf: '#86AD8D', leafB: '#769D7E', back: '#5F8F80', backB: '#538272', stem: '#97B788', bud: '#B9CD97', budB: '#A7BC87', sheath: '#D8CBA2' }
const P = [{ a: '#F8DE85', b: '#EFCF6E', c: '#EFB64B', d: '#DE9F3A', e: '#C98931' }, { a: '#FDFBF2', b: '#EFEEE2', c: '#F0A45C', d: '#E08E48', e: '#C97838' }, { a: '#FBEDB4', b: '#F2E09C', c: '#F4CE62', d: '#E6BC4E', e: '#D0A440' }, { a: '#FDFBF2', b: '#EFEEE2', c: '#F3BFA8', d: '#E5A992', e: '#D0917C' }]
let F = P[0]

// 水仙：苞先朝天，要开时脖子弯下来；六片瓣张开以后，中间那只小喇叭才露出来。
function trumpet(e, x, y, ang, R, o) {
  const { c, tone } = e; if (o <= .02) return
  const g = out(seg(o, 0, .5)), f = seg(o, .42, 1), w = back(f), fan = smooth(seg(f, 0, .8)), z = R * lerp(.42, 1, g), col = smooth(seg(o, .2, .5))
  place(c, x, y, ang, () => {
    if (f < .6) blade(c, z * 1.1, z * .5 * (1 - f), tone(mix(G.bud, F.a, col)), tone(mix(G.budB, F.b, col)), .5, .3)
    if (f > 0) {
      const petal = (j, A, B) => { const a = j * TAU / 6 * fan; place(c, 0, -z * .3 * (1 - fan), a, () => blade(c, lerp(z * .9, R, fan), z * lerp(.24, .62, smooth(f)), tone(A), tone(B), .5, .34)) }
      for (const j of [3, 1, -1]) petal(j, F.b, F.b); for (const j of [2, -2, 0]) petal(j, F.a, F.b)
      const q = smooth(seg(f, .35, 1)), cr = R * .4 * q; c.translate(R * .05 * q, R * .06 * q); dot(c, -R * .03, -R * .04, cr * .86, tone(F.d))
      if (cr > .3) { posy9(c, cr * 1.1, tone(F.c)); dot(c, 0, 0, cr * .72, tone(F.d)); dot(c, 0, cr * .06, cr * .5, tone(F.e)); for (let k = 0; k < 4; k++) dot(c, Math.sin(k * 1.6) * cr * .17, Math.cos(k * 1.6) * cr * .17, cr * .1, tone('#FBE9B0')) }
    }
  }, 1, lerp(1, .92, fan))
}
function posy9(c, R, col) { c.fillStyle = col; c.beginPath(); for (let i = 0; i <= 40; i++) { const a = i * TAU / 40, d = R * (1 + .07 * Math.cos(a * 10)); i ? c.lineTo(Math.sin(a) * d, Math.cos(a) * d) : c.moveTo(0, d) } c.fill() }

export default {
  key: 'daffodil', zh: '水仙', alias: '黄水仙', en: 'daffodil', place: '威尔士的国花', local: { text: 'cennin Pedr', roman: '', lang: '威尔士语', code: 'cy' }, flex: .85, height: 74, full: 18,
  leaf: ['Its leaves are long and flat like ribbons.', '叶子又长又扁，像丝带。'],
  sentence: 'The poet Wordsworth once saw thousands of them by a lake.', gloss: '诗人华兹华斯在湖边见过一大片，写进了诗里。',
  petal: P[0].a,
  draw(e, day, r) {
    F = P[formOf(e)]; const { c, tone, b } = e, t = day / 18
    const S = limbs(e, r, 18, [[2, 62, .02, 3, 14, 0], [-13, 50, .3, -10, 12.6, -5], [16, 53, .55, 12, 13, 6], [-25, 42, 1.1, -14, 11.6, -9], [27, 43, 1.7, 14, 11.8, 10], [-6, 57, 2.3, -4, 12, -2], [9, 47, 2.9, 8, 12, 3]], 3, 7)
    S.map((q, i) => [q, i]).reverse().forEach(([[a, L, t0, cu, R, x0], i]) => {
      const g = seg(t, t0, t0 + .7); if (g <= 0) return; const bk = i > 2, side = i % 2 ? -1 : 1
      const leaf = (m, L2, d, k, far) => { const q = seg(t, t0 + d, t0 + d + .6); if (q > 0) ribbon(c, spine(x0 + m * .8, 0, a * D * .6 + m * lerp(2, 12, smooth(q)) * D, L2 * out(q), m * lerp(3, 40, smooth(q)) * D, b * .8 + e.flutter(i * 5 + k) * .03, 14), 4.8, tone(bk || far ? G.back : G.leaf), tone(bk || far ? G.backB : G.leafB), .5, .7) }
      leaf(-side, L * .86, 0, 1, true); leaf(side, L * .7, .06, 2, true)
      const o = seg(t, t0 + .34, t0 + 1) * cap(e, i), nod = smooth(seg(o, .25, .6)), s = spine(x0, 0, a * D, L * out(seg(t, t0 + .1, t0 + .82)), cu * D, b); stem(c, s, 1.9, 1.5, tone(G.stem)); const [x, y, q] = at(s, 1)
      const n = spine(x, y, q, R * .5 * out(seg(o, 0, .4)), side * 72 * D * nod, 0, 6); if (o > 0) { stem(c, n, 1.4, 1.2, tone(G.stem)); place(c, x, y, q + side * .3 * nod, () => blade(c, R * .6 * out(seg(o, 0, .3)), 2.6, tone(G.sheath), null, .4, .2)); const [X, Y, Q] = at(n, 1); trumpet(e, X, Y, lerp(Q, side * 16 * D, smooth(seg(o, .5, .9))), R, o) }
      leaf(side, L * .92, .03, 3, false); if (!i) leaf(-side, L * .6, .12, 4, false)
    })
  },
}
