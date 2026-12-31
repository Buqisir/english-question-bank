import { D, clamp, lerp, seg, smooth, out, back, spine, at, stem, place, blade, vein, dot, mix, limbs, cap, formOf, fanned } from '../kit.js'

const G = { leaf: '#8FB386', leafB: '#7EA276', back: '#619078', backB: '#54826B', stem: '#95B183', br: '#B5C994', brB: '#9DB57F', brC: '#87A26C' }
const P = [{ a: '#F0B0CC', b: '#E59ABB', c: '#D582A6' }, { a: '#FDF6F4', b: '#F3E4E6', c: '#E6CFD5' }, { a: '#D97BA8', b: '#C96795', c: '#B2527F' }, { a: '#DDC0E4', b: '#CDABD6', c: '#B992C4' }]
let F = P[0]

// 姜荷花：看着像花瓣的是苞片，上面粉的，下面绿的；真正的小花藏在绿苞片里。
function spike(e, x, y, ang, R, o) {
  const { c, tone } = e; if (o <= .02) return
  const g = out(seg(o, 0, .6)), w = back(seg(o, .4, 1)), col = smooth(seg(o, .2, .55)), z = R * lerp(.24, 1, g)
  place(c, x, y, ang, () => {
    const row = (n, up, spread, L, W, A, B) => fanned(n, (q, i) => place(c, q * z * .1, -z * up * g, q * lerp(8, spread, w) * D, () => blade(c, z * L * (1 - .1 * q * q), z * W, tone(mix(G.br, A, col)), tone(mix(G.brB, B, col)), .5, .24)))
    row(5, .86, 40, .92, .4, F.b, F.c); row(4, .8, 28, .86, .42, F.a, F.b); row(5, .62, 58, .7, .38, F.a, F.b); row(4, .54, 40, .6, .4, F.a, F.b)
    const q = smooth(seg(o, .7, 1)); fanned(5, (k, i) => place(c, k * z * .12, -z * .3 * g, k * lerp(10, 66, w) * D, () => blade(c, z * .52, z * .36, tone(G.br), tone(G.brB), .5, .4)))
    if (q > 0) for (const [dx, dy, w0, k] of [[-.3, -.5, -34, 1], [.1, -.62, 14, .8], [.34, -.38, 46, .9]]) place(c, dx * z, dy * z, w0 * D, () => { for (const j of [-1, 1, 0]) place(c, 0, 0, j * 34 * D, () => blade(c, z * .17 * k * q, z * .1 * k, tone(j ? '#F1E8F4' : '#FDFBF8'), null, .6, .6)) }) // 藏在绿苞片里的小白花，一高一低
    fanned(5, (k, i) => place(c, k * z * .1, -z * .1 * g, k * lerp(10, 62, w) * D, () => blade(c, z * .46, z * .36, tone(G.brB), tone(G.brC), .5, .4))); fanned(3, k => place(c, 0, z * .06, k * lerp(8, 40, w) * D, () => blade(c, z * .36, z * .32, tone(G.brB), tone(G.brC), .5, .4)))
  })
}

export default {
  key: 'siam', zh: '姜荷花', en: 'Siam tulip', place: '泰国北部、老挝和柬埔寨', local: { text: 'ปทุมมา', roman: 'pathumma', lang: '泰语', code: 'th' }, flex: .6, height: 82, full: 21,
  leaf: ['Its leaves are smooth with a line down the middle.', '叶子滑滑的，中间一道线。'],
  sentence: 'It is not a tulip. It is a cousin of ginger.', gloss: '它名字里有郁金香，其实是姜的亲戚。',
  petal: P[0].a,
  draw(e, day, r) {
    F = P[formOf(e)]; const { c, tone, b } = e, t = day / 21
    const S = limbs(e, r, 21, [[1, 50, .04, 3, 25, 0], [-13, 40, .4, -8, 20, -5], [16, 42, .75, 10, 20.5, 6], [-24, 34, 1.3, -10, 18, -9], [27, 36, 1.9, 12, 18, 10], [-6, 46, 2.5, -4, 19, -2]], 2, 7)
    S.map((q, i) => [q, i]).reverse().forEach(([[a, L, t0, cu, R, x0], i]) => {
      const g = seg(t, t0, t0 + .7); if (g <= 0) return; const bk = i > 1
      const leaf = (a2, L2, d, k, far) => { const q = seg(t, t0 + d, t0 + d + .5); if (q <= 0) return; const m = a2 > 0 ? 1 : -1, yg = 1 - smooth(seg(q, .5, 1)); place(c, x0, 0, (a * .5 + a2 * lerp(.3, 1, smooth(q))) * D + b * .5 + e.flutter(i * 5 + k) * .04, () => { const l = L2 * out(q); stem(c, spine(0, 0, 0, l * .3, 0, 0, 2), 1.7, 1.3, tone(far ? G.back : G.stem)); c.translate(0, -l * .22); blade(c, l, l * lerp(.08, .25, smooth(q)), tone(mix(bk || far ? G.back : G.leaf, '#BBD09F', yg)), tone(mix(bk || far ? G.backB : G.leafB, '#A9BF8D', yg)), .45, .12, m * .14); if (e.detail) vein(c, l, tone('#B4CDA6'), .45, m * .14) }) }
      leaf(-15, L * 1.02, 0, 1, true); leaf(22, L * .98, .1, 2, true)
      const s = spine(x0, 0, a * D, L * out(seg(t, t0 + .16, t0 + .8)), cu * D, b); stem(c, s, 2.4, 2, tone(G.stem)); const [x, y, q] = at(s, 1); spike(e, x, y + 1, q, R, seg(t, t0 + .38, t0 + 1.02) * cap(e, i))
      leaf(-38, L * .84, .2, 3, false); leaf(42, L * .78, .3, 4, false)
    })
  },
}
