import { D, TAU, GA, clamp, lerp, seg, smooth, out, back, spine, at, stem, place, blade, vein, dot, mix, node, limbs, cots, cap, formOf } from '../kit.js'

const G = { leaf: '#92B07E', leafB: '#81A06F', back: '#6A9277', backB: '#5D846B', stem: '#8FAE7C', cal: '#8DAA76', calB: '#7C9A68' }
// 四个真有的花色，每株一种
const P = [{ a: '#F4C95D', b: '#EAB84A', c: '#E3AA3E', disc: '#7C5A45', ring: '#97704F', core: '#A89A5E', seed: '#5F4336' },
  { a: '#F7E4A0', b: '#EDD585', c: '#E0C46C', disc: '#8E9A5E', ring: '#A8AF6C', core: '#BFC27F', seed: '#76834E' },
  { a: '#D98A5B', b: '#C87449', c: '#B5613E', disc: '#5E4338', ring: '#7C5A48', core: '#957A58', seed: '#463029' },
  { a: '#F2BE52', b: '#E6AC41', c: '#DB9C36', disc: '#7C5A45', ring: '#97704F', core: '#A89A5E', seed: '#5F4336' }]
let F = P[0]

// 向日葵：绿萼先裹成一团，再由外圈舌瓣一片片探出来；花盘上的点按黄金角排。
function head(e, x, y, ang, R, o, sq = .92) {
  const { c, tone } = e; if (o <= .02) return
  const g = out(seg(o, 0, .55)), f = seg(o, .4, 1), rd = R * lerp(.14, .5, g), rich = R * e.scale > 14
  place(c, x, y, ang, () => {
    for (let k = 0; k < 12; k++) place(c, 0, 0, k * TAU / 12 + .2, () => blade(c, rd * lerp(1.25, 1.62, f), rd * .62, tone(k % 2 ? G.cal : G.calB), null, .45, .2))
    for (const [n, off, k, A, B] of [[17, .5, 1, F.b, F.c], [17, 0, .96, F.a, F.b], ...(formOf(e) === 3 ? [[17, .25, .8, F.b, F.c], [15, .1, .68, F.a, F.b]] : [])]) for (let i = 0; i < n; i++) { const p = seg(f, .3 * ((i * 7) % n) / n, .62 + .38 * ((i * 7) % n) / n), L = lerp(rd * .7, R * k * (.94 + .1 * ((i * 5) % 7) / 6), back(p)); if (p > 0) place(c, 0, 0, (i + off) * TAU / n, () => blade(c, L, R * lerp(.08, .27, smooth(p)), tone(A), rich ? tone(B) : null, .58, .3)) }
    const op = smooth(seg(f, 0, .4)); dot(c, 0, 0, rd, tone(mix(G.cal, F.disc, op))); dot(c, 0, 0, rd * .74, tone(mix(G.calB, F.ring, op))); dot(c, 0, 0, rd * .46, tone(mix(G.cal, F.core, op)))
    if (op < 1) for (let k = 0; k < 9; k++) place(c, 0, 0, k * TAU / 9, () => { c.translate(0, -rd * 1.12); c.rotate(Math.PI); blade(c, rd * 1.1 * (1 - op), rd * .66, tone(k % 2 ? G.cal : G.calB), null, .4, .25) })
    if (rich && op > .3) for (let k = 3; k < 74; k++) { const d = rd * .94 * Math.sqrt(k / 74); dot(c, Math.cos(k * GA) * d, Math.sin(k * GA) * d, rd * .045 * op, tone(k > 34 ? F.seed : F.disc)) }
  }, 1, sq)
}
function heart(c, z, A, B, V) { // 心形的大叶子
  for (const [m, col] of [[-1, A], [1, B]]) { c.fillStyle = col; c.beginPath(); c.moveTo(0, 0); c.bezierCurveTo(m * z * .2, z * .1, m * z * .52, -z * .02, m * z * .48, -z * .3); c.bezierCurveTo(m * z * .44, -z * .6, m * z * .14, -z * .78, 0, -z); c.closePath(); c.fill() }
  if (V) { c.strokeStyle = V; c.lineWidth = .3; c.beginPath(); c.moveTo(0, 0); c.lineTo(0, -z * .92); for (const m of [-1, 1]) for (const u of [.16, .36, .56]) { c.moveTo(0, -z * u); c.lineTo(m * z * (.36 - u * .3), -z * (u + .2)) } c.stroke() }
}

export default {
  key: 'sunflower', zh: '向日葵', en: 'sunflower', place: '美洲', local: { text: 'girasol', roman: '', lang: '西班牙语', code: 'es' }, flex: .5, height: 108, full: 28,
  leaf: ['Its leaves are shaped like hearts.', '叶子是心形的，又大又糙。'],
  sentence: 'A young sunflower follows the sun across the sky.', gloss: '向日葵小时候会跟着太阳转，长大以后就一直朝着东边。',
  petal: P[0].a,
  draw(e, day, r) {
    F = P[formOf(e)]
    const { c, tone, b } = e, t = day / 28; cots(e, t, 11, 7.6, 6)
    const S = limbs(e, r, 28, [[-1, 92, 0, 5, 20, 1], [-21, 62, .6, -10, 12.5, 1], [22, 70, 1, 12, 13.5, 1], [-33, 44, 1.6, -14, 11, 1], [34, 48, 2.2, 14, 11.5, 1]], 1, 8)
    S.map((q, i) => [q, i]).reverse().forEach(([[a, L, t0, cu, R, max], i]) => {
      const g = seg(t, t0 + .03, t0 + .82); if (g <= 0) return
      const s = spine(0, 0, a * D, L * out(g), cu * D, b); stem(c, s, i ? 2.4 : 3.6, i ? 1.6 : 2.3, tone(G.stem))
      const n = i ? 4 : 7
      for (let k = 0; k < n; k++) {
        const nd = node(s, lerp(.2, .86, k / (n - 1)), L, 34, 13); if (!nd) continue
        const lg = nd[1], [x, y, q] = at(s, nd[0]), m = (k + i) % 2 ? 1 : -1, bk = k % 3 === 2, z = lerp(25, 13, k / (n - 1)) * out(lg) * (i ? .7 : 1)
        const s2 = spine(x, y, q + m * lerp(16, 52, smooth(lg)) * D, z * .5, m * 40 * D * lg, 0, 5); stem(c, s2, 1.2, .9, tone(G.stem)); const [X, Y, Q] = at(s2, 1)
        place(c, X, Y, Q + m * .1 + e.flutter(i * 9 + k) * .05, () => heart(c, z, tone(bk ? G.back : G.leaf), tone(bk ? G.backB : G.leafB), e.detail && tone('#AEC79C')))
      }
      const f = seg(t, t0 + .4, t0 + 1.02) * max * cap(e, i), [x, y, q] = at(s, 1), m = i % 2 ? -1 : 1; head(e, x + m * R * .1, y - R * .1, q + m * .12, R, f)
    })
  },
}
