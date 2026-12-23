import { D, GA, clamp, lerp, seg, smooth, out, spine, at, stem, place, blade, vein, dot, mix, node, limbs, cap, formOf, cots } from '../kit.js'

const G = { leaf: '#93B589', leafB: '#82A479', back: '#6A957D', backB: '#5D8770', stem: '#A3AE86' }
const P = [{ a: '#D480C0', b: '#C268AE', c: '#A54F95' }, { a: '#F6DDE8', b: '#EAC7D8', c: '#D8AAC2' }, { a: '#EB8268', b: '#DB6C55', c: '#C15646' }, { a: '#B58AD0', b: '#A075BF', c: '#855CA6' }]
let F = P[0]
function globe(e, x, y, ang, R, o) { // 千日红：一颗毛茸茸的圆球，小苞片一层压一层，干了也不褪色
  const { c, tone } = e; if (o <= .02) return
  const g = out(o), col = smooth(seg(o, .2, .7)), z = R * lerp(.2, 1, g), rich = R * e.scale > 8, N = rich ? 46 : 18
  place(c, x, y, ang, () => {
    for (const m of [-1, 1]) place(c, 0, z * .5, m * 66 * D, () => blade(c, z * 1.25, z * .62, tone(G.leaf), tone(G.leafB), .5, .25)); c.translate(0, -z * .45)
    dot(c, 0, 0, z * .92, tone(mix('#A9B98A', F.c, col)), z * .96)
    for (let k = N; k > 0; k--) { const q = Math.sqrt(k / N), a = k * GA; place(c, Math.cos(a) * z * .8 * q, Math.sin(a) * z * .84 * q, Math.atan2(Math.cos(a), -Math.sin(a)) * q, () => { c.translate(0, z * .14); blade(c, z * .4, z * .22, tone(mix('#C5D2A6', k % 3 ? F.a : F.b, col)), rich ? tone(mix('#B0BE90', F.b, col)) : null, .5, .2) }) }
  })
}

export default {
  key: 'amaranth', zh: '千日红', en: 'globe amaranth', place: '老家在中美洲，尼泊尔人很看重', local: { text: 'मखमली', roman: 'makhamali', lang: '尼泊尔语', code: 'ne' }, flex: .85, height: 80, full: 20,
  leaf: ['Its soft leaves are covered with tiny hairs.', '叶子软软的，长着细毛。'],
  sentence: 'In Nepal, sisters make garlands of it for their brothers.', gloss: '尼泊尔过节时，姐妹把它编成花环送给兄弟，因为它不褪色。',
  petal: P[0].a,
  draw(e, day, r) {
    F = P[formOf(e)]; const { c, tone, b } = e, t = day / 20; cots(e, t, 8, 5.2, 4)
    const S = limbs(e, r, 20, [[-1, 72, 0, 4, 8.2], [-22, 58, .16, -10, 7.4], [24, 60, .3, 12, 7.4], [-40, 44, .56, -10, 6.8], [40, 42, .86, 12, 6.8], [11, 70, 1.6, 6, 7.4], [-10, 66, 2.2, -4, 7.2], [32, 56, 2.8, 10, 7]], 4, 9)
    S.map((q, i) => [q, i]).reverse().forEach(([[a, L, t0, cu, R], i]) => {
      const g = seg(t, t0 + .03, t0 + .74); if (g <= 0) return
      const s = spine(0, 0, a * D, L * out(g), cu * D, b); stem(c, s, 1.9, 1, tone(G.stem)); const n = i ? 3 : 4, bk = i > 2
      for (let k = 0; k < n; k++) for (const m of [-1, 1]) { const nd = node(s, lerp(i > 2 ? .42 : .24, .8, k / (n - 1)), L, 26, 11); if (!nd) continue; const lg = nd[1], [x, y, q] = at(s, nd[0]), z = lerp(19, 12, k / (n - 1)) * out(lg), dk = bk || (k + (m > 0 ? 1 : 0)) % 3 === 0; place(c, x, y, q + m * lerp(10, 58, smooth(lg)) * D + e.flutter(i * 8 + k) * .05, () => { blade(c, z, z * .38, tone(dk ? G.back : G.leaf), tone(dk ? G.backB : G.leafB), .48, .22, m * .1); if (e.detail) vein(c, z, tone('#B3CCA5'), .22, m * .1) }) }
      if (i < 3) { const sb = seg(t, t0 + .62, t0 + 1.25), [bx, by, bq] = at(s, .8), m = i % 2 ? -1 : 1; if (sb > 0) { const s2 = spine(bx, by, bq + m * 38 * D, 15 * out(sb), -m * 22 * D, b * .3, 5); stem(c, s2, 1, .8, tone(G.stem)); const [X, Y, Q] = at(s2, 1); globe(e, X, Y, Q * .7, R * .72, sb * .8) } }
      const [x, y, q] = at(s, 1); globe(e, x, y, q * .7, R, seg(t, t0 + .42, t0 + 1.02) * cap(e, i))
    })
  },
}
