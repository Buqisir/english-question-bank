import { D, TAU, GA, clamp, lerp, seg, smooth, out, back, spine, at, stem, place, blade, dot, mix, node, limbs, cap, formOf, cots } from '../kit.js'

const G = { leaf: '#8CB07F', leafB: '#7BA06F', back: '#659179', backB: '#58836B', stem: '#95B583', cal: '#A2BA80', calB: '#90A970' }
const P = [{ a: '#F8D25F', b: '#EFC24C', c: '#E2AF3D' }, { a: '#F6C34F', b: '#EBB240', c: '#DB9F34' }, { a: '#FADE7E', b: '#F2CF67', c: '#E5BC52' }, { a: '#F8D25F', b: '#EFC24C', c: '#E2AF3D' }]
let F = P[0]
function flower(e, x, y, ang, R, o, sq) { // 八片金黄的瓣，花心一圈褐点
  const { c, tone } = e; if (o <= .02) return
  const g = out(seg(o, 0, .45)), f = seg(o, .4, 1), fan = smooth(f * 1.2), k = back(f), z = R * .4 * g
  place(c, x, y, ang, () => {
    if (f > 0) for (const j of [4, 3, -3, 2, -2, 1, -1, 0]) place(c, 0, 0, j * TAU / 8 * fan, () => blade(c, lerp(z * 1.2, R, k), R * lerp(.14, .5, smooth(f)), tone(Math.abs(j) % 2 ? F.b : F.a), tone(Math.abs(j) % 2 ? F.c : F.b), .6, .6))
    const s = 1 - smooth(seg(f, 0, .5)); if (s > 0) for (const j of [-1, 1, 0]) place(c, 0, 0, j * 22 * D, () => blade(c, z * 1.35 * s, z * .7 * s, tone(j ? G.calB : mix(G.cal, F.a, seg(o, .25, .45) * .5)), tone(G.calB), .5, .3))
    const q = smooth(seg(f, .3, .9)); if (q > 0) { dot(c, 0, 0, R * .23 * q, tone('#D79A3A')); for (let i = 0; i < 11; i++) { const d = R * .18 * q * Math.sqrt((i + 1) / 11); dot(c, Math.cos(i * GA) * d, Math.sin(i * GA) * d, R * .034 * q, tone(i > 5 ? '#8F6238' : '#F6DC8A')) } }
  }, 1, lerp(1, sq, fan))
}
function lacy(e, L, bk) { const { c, tone } = e, A = tone(bk ? G.back : G.leaf), B = tone(bk ? G.backB : G.leafB); for (const [u, a, k] of [[.18, 52, .42], [.4, 46, .4], [.62, 38, .32]]) for (const m of [-1, 1]) place(c, 0, -L * u, m * a * D, () => blade(c, L * k, L * .13, A, B, .55, .3)); blade(c, L, L * .16, A, B, .6, .3) }

export default {
  key: 'adey', zh: '阿黛花', en: 'adey abeba', place: '埃塞俄比亚', local: { text: 'አደይ አበባ', roman: 'adey abeba', lang: '阿姆哈拉语', code: 'am' }, flex: .8, height: 80, full: 17,
  leaf: ['Its leaves are split into narrow fingers.', '叶子裂成一根根细条。'],
  sentence: 'Girls give these flowers to families at Ethiopian New Year.', gloss: '埃塞俄比亚新年时，女孩们唱着歌把它送给家家户户。',
  petal: P[0].a,
  draw(e, day, r) {
    F = P[formOf(e)]; const { c, tone, b } = e, t = day / 17; cots(e, t, 8, 3.6, 4)
    const S = limbs(e, r, 17, [[0, 70, 0, 4, 11], [-20, 60, .14, -10, 10.4], [22, 58, .28, 12, 10.4], [-38, 46, .5, -12, 9.6], [39, 47, .8, 12, 9.6], [10, 66, 1.5, 6, 10], [-10, 62, 2.2, -6, 10], [52, 36, 2.8, 8, 9]], 4, 9)
    S.map((q, i) => [q, i]).reverse().forEach(([[a, L, t0, cu, R], i]) => {
      const g = seg(t, t0 + .03, t0 + .74); if (g <= 0) return
      const s = spine(0, 0, a * D, L * out(g), cu * D, b); stem(c, s, 2, .9, tone(G.stem)); const n = 4, bk = i > 2
      for (let k = 0; k < n; k++) for (const m of [-1, 1]) { const nd = node(s, lerp(.2, .82, k / (n - 1)), L, 26, 11); if (nd) { const [x, y, q] = at(s, nd[0]), z = lerp(20, 13, k / (n - 1)) * out(nd[1]) * (i ? .86 : 1); place(c, x, y, q + m * lerp(10, 56, smooth(nd[1])) * D + e.flutter(i * 8 + k) * .05, () => lacy(e, z, bk || (k + (m > 0 ? 1 : 0)) % 3 === 0)) } }
      const [x, y, q] = at(s, 1); if (i < 4) { const sb = seg(t, t0 + .6, t0 + 1.2), [bx, by, bq] = at(s, .82), m = i % 2 ? 1 : -1; if (sb > 0) { const s2 = spine(bx, by, bq + m * 32 * D, 12 * out(sb), -m * 16 * D, b * .3, 5); stem(c, s2, .9, .7, tone(G.stem)); const [X, Y, Q] = at(s2, 1); flower(e, X, Y, Q, R * .82, sb * (i % 2 ? 1 : .4), .8) } }
      flower(e, x, y, q * .7 + (i % 2 ? .3 : -.2), R, seg(t, t0 + .4, t0 + 1.02) * cap(e, i), i % 2 ? .74 : .88)
    })
  },
}
