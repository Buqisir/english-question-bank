import { D, TAU, clamp, lerp, seg, smooth, out, back, spine, at, stem, place, blade, vein, dot, mix, node, limbs, cap, formOf } from '../kit.js'

const G = { leaf: '#7EA585', leafB: '#6D9475', back: '#5C8478', backB: '#50766B', stem: '#93907A', green: '#8CAA80', cal: '#96B488', calB: '#82A177' }
// 四个真有的花色，每株一种
const P = [{ a: '#E58A86', b: '#D97672', c: '#CC6562', eye: '#9E3F49', eye2: '#B24F55', col: '#F2C9B8', pollen: '#F0CF7E', vein: '#C75F5D' },
  { a: '#F6CF7E', b: '#EDBE66', c: '#DFA94F', eye: '#A84A4B', eye2: '#BC5F58', col: '#F8E2B8', pollen: '#E9A95F', vein: '#D79A45' },
  { a: '#F0B3BE', b: '#E69DAC', c: '#D98698', eye: '#A34463', eye2: '#B65A76', col: '#F8DCDD', pollen: '#F0CF7E', vein: '#CF7B8F' },
  { a: '#F0B07E', b: '#E59C68', c: '#D78755', eye: '#9E3F49', eye2: '#B4524F', col: '#F6D6B8', pollen: '#F0CF7E', vein: '#CC7B49' }]
let F = P[0]

function petal(c, L, W, A, B, V, eye) { // 宽扇形的一瓣，边上有一点波
  c.fillStyle = A; c.beginPath(); c.moveTo(0, 0); c.bezierCurveTo(-W * .3, -L * .22, -W * .74, -L * .62, -W * .5, -L * .9); c.quadraticCurveTo(-W * .3, -L * 1.06, -W * .04, -L); c.quadraticCurveTo(W * .26, -L * 1.08, W * .47, -L * .88); c.bezierCurveTo(W * .72, -L * .6, W * .3, -L * .22, 0, 0); c.fill()
  c.fillStyle = B; c.beginPath(); c.moveTo(0, 0); c.quadraticCurveTo(W * .05, -L * .5, -W * .04, -L); c.quadraticCurveTo(W * .26, -L * 1.08, W * .47, -L * .88); c.bezierCurveTo(W * .72, -L * .6, W * .3, -L * .22, 0, 0); c.fill()
  if (V) { c.strokeStyle = V; c.lineWidth = L * .014; c.beginPath(); for (const m of [-.3, -.12, .12, .3]) { c.moveTo(m * W * .25, -L * .3); c.quadraticCurveTo(m * W * .8, -L * .55, m * W * 1.25, -L * .82) } c.stroke() }
  c.fillStyle = eye; c.beginPath(); c.moveTo(0, 0); c.bezierCurveTo(-W * .26, -L * .2, -W * .22, -L * .34, -W * .1, -L * .36); c.lineTo(0, -L * .46); c.lineTo(W * .1, -L * .36); c.bezierCurveTo(W * .22, -L * .34, W * .26, -L * .2, 0, 0); c.fill()
}
// 朱槿的苞是拧着的，像收起来的伞；开的时候一边转一边松开，中间那根长长的花柱最后伸出来。
function bloom(e, x, y, ang, R, o, squash) {
  const { c, tone } = e; if (o <= .02) return
  const day = lerp(1, .5, e.night), f = seg(o, .42, 1) * day, bud = seg(o, 0, .42)
  place(c, x, y, ang, () => {
    const L = R * lerp(.3, 1.05, out(bud)), red = smooth(seg(bud, .25, .7)), k = back(f), rich = R * e.scale > 14, fan = smooth(seg(f, 0, .55)), wrap = 1 - smooth(seg(f, .02, .3))
    c.scale(1, lerp(1, squash, f))
    // 花萼托在后面；五片瓣先叠成一根，再像伞一样转着撑开
    const cal = lerp(1, .5, fan); for (const m of [-1, 1]) place(c, 0, 0, m * lerp(8, 20, red) * D, () => blade(c, L * lerp(.95, .55, red) * cal, L * .3, tone(G.cal), tone(G.calB), .4, .25))
    if (f > 0) for (const j of [2, -2, 1, -1, 0]) { const i = (j + 5) % 5, w = smooth(seg(f, 0, .12)); place(c, 0, -L * .2 * (1 - fan), j * TAU / 5 * fan + (1 - fan) * j * .05 + (1 - k) * fan * .9, () => petal(c, lerp(L, R, fan), lerp(L * .3, R * 1.12, smooth(f)), tone(i % 2 ? F.a : mix(F.a, F.b, .3)), tone(i % 2 ? F.b : F.c), rich && fan > .5 && tone(F.vein), tone(i % 2 ? F.eye : F.eye2))) }
    if (red > 0 && wrap > 0) place(c, 0, -L * .2, 0, () => { const q = L * .42 * wrap; blade(c, L, q, tone(F.a), tone(F.b), .55, .5); c.strokeStyle = tone(F.c); c.lineWidth = L * .045 * wrap; c.lineCap = 'round'; c.beginPath(); c.moveTo(-q * .29, -L * .3); c.quadraticCurveTo(q * .14, -L * .5, q * .05, -L * .9); c.moveTo(-q * .38, -L * .55); c.quadraticCurveTo(-q * .05, -L * .7, 0, -L * .94); c.stroke() })
    place(c, 0, 0, 0, () => blade(c, L * lerp(.95, .55, red) * (1 - fan), L * .3 * (1 - fan), tone(G.cal), tone(G.calB), .4, .25))
    const s = spine(0, 0, 62 * D, R * .95 * out(seg(f, .35, 1)), 30 * D * -1, 0, 8); stem(c, s, R * .1, R * .06, tone(F.col))
    for (let j = 0; j < 11; j++) { const [X, Y, q] = at(s, .5 + j * .042), m = j % 2 ? 1 : -1; dot(c, X + Math.cos(q) * m * R * .085, Y + Math.sin(q) * m * R * .085, R * .036 * seg(f, .5, .9), tone(F.pollen)) }
    const [X, Y] = at(s, 1); for (let j = -1; j <= 1; j++) dot(c, X + R * .05, Y + j * R * .075, R * .042 * seg(f, .6, 1), tone(F.eye2))
  })
}

export default {
  key: 'hibiscus', zh: '朱槿', alias: '扶桑', en: 'hibiscus', place: '马来西亚的国花', local: { text: 'bunga raya', roman: '', lang: '马来语', code: 'ms' }, flex: .55, height: 86, full: 23,
  leaf: ['Its leaves are broad and pointed.', '叶子宽宽的，头上尖尖的。'],
  sentence: 'Its buds are twisted like a closed umbrella.', gloss: '朱槿的花苞拧着，像一把收起来的伞。',
  petal: P[0].b,
  draw(e, day, r) {
    F = P[formOf(e)]
    const { c, tone, b } = e, t = day / 23
    const co = out(seg(t, 0, .1)) * (1 - .7 * smooth(seg(t, .4, .7)))
    for (const m of [-1, 1]) place(c, 0, -5 * out(seg(t, 0, .1)), m * lerp(8, 72, smooth(seg(t, .02, .13))) * D, () => blade(c, 10 * co, 7 * co, tone('#A6BD9A'), tone('#93AD8A'), .5, .75))
    const S = limbs(e, r, 23, [[lerp(-4, 4, r()), 66, 0, 5, 17, 1], [-24, 56, .28, -10, 14.5, 1], [26, 52, .5, 12, 13.5, .4], [-42, 40, 1.1, -10, 12, .4], [44, 38, 1.6, 8, 12.5, 1], [10, 52, 2.2, -6, 12.5, 1]], 2)
    S.slice().reverse().forEach(([a, L, t0, cu, R, max], ri) => {
      const i = S.length - 1 - ri, g = seg(t, t0 + .03, t0 + .76); if (g <= 0) return
      const s = spine(0, 0, a * D, L * out(g), cu * D, b); stem(c, s, 2.8, 1.2, tone(mix(G.green, G.stem, smooth(seg(t, .4, 1.2)))))
      const n = i ? 5 : 7
      for (let k = 0; k < n; k++) {
        const nd = node(s, lerp(.2, .93, k / (n - 1)), L, 30, 12); if (!nd) continue
        const lg = nd[1], [x, y, q] = at(s, nd[0]), m = (k + i) % 2 ? 1 : -1, bk = (k + i) % 3 === 0, z = lerp(20, 13, k / (n - 1)) * out(lg)
        place(c, x, y, q + m * lerp(12, 66, smooth(lg)) * D + e.flutter(i * 8 + k) * .05, () => { stem(c, spine(0, 0, 0, z * .2, 0, 0, 2), .8, .7, tone(G.green)); c.translate(0, -z * .16); blade(c, z, z * .7, tone(bk ? G.back : G.leaf), tone(bk ? G.backB : G.leafB), .36, .22, m * .07); if (e.detail) vein(c, z, tone('#9CBC9F'), .22, m * .07) })
      }
      const f = seg(t, t0 + .45, t0 + 1.02) * max, [x, y, q] = at(s, 1)
      if (f > 0) bloom(e, x, y, q + (i % 2 ? -.35 : .3), R, f * cap(e, i), .9)
    })
  },
}
