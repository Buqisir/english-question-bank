import { D, clamp, lerp, seg, smooth, out, back, spine, at, stem, place, blade, vein, dot, mix, node, limbs, cap, formOf, cots } from '../kit.js'

const G = { leaf: '#90B884', leafB: '#7FA875', back: '#659478', backB: '#58866B', stem: '#B6CC98', stemR: '#D3A9A0', bud: '#C3D3A4' }
const P = [{ a: '#EE9DB8', b: '#E285A5', c: '#CE6B8E', d: '#F8CBD9' }, { a: '#EB8E84', b: '#DE766E', c: '#C75F5B', d: '#F5BDB2' }, { a: '#C9A3DB', b: '#B78BCC', c: '#9C70B4', d: '#E1CBEC' }, { a: '#FBEDEF', b: '#F2DADF', c: '#E3BFC8', d: '#FFFFFF' }]
let F = P[0]

// 凤仙花挂在叶腋里：上面一片小盔，下面两片宽宽的裙边，背后拖一根弯弯的细距。
function flower(e, x, y, m, R, o) {
  const { c, tone } = e; if (o <= .02) return
  const g = out(seg(o, 0, .5)), w = back(seg(o, .4, 1)), z = R * lerp(.3, 1, g) * smooth(seg(o, .02, .24)), s = spine(x, y, m * 74 * D, R * .9 * g, m * 46 * D, e.b * .3, 5); stem(c, s, .8, .7, tone('#A9C08E')); const [X, Y] = at(s, 1)
  place(c, X, Y, m * 10 * D, () => {
    c.scale(m, 1); stem(c, spine(-z * .1, 0, -70 * D, z * .95, -95 * D, 0, 7), z * .22, z * .05, tone(F.c))
    const col = smooth(seg(o, .15, .5)), A = tone(mix(G.bud, F.a, col)), B = tone(mix(G.bud, F.b, col))
    if (w < .6) blade(c, z * .9, z * .62 * (1 - w), A, B, .5, .4)
    if (w > 0) {
      place(c, 0, 0, 4 * D, () => blade(c, z * .7 * w, z * .8 * w, tone(F.b), tone(F.c), .6, .9))
      for (const [a, k, A1, B1] of [[128, 1, F.a, F.b], [-140, .92, F.a, F.b], [84, .72, F.d, F.a], [-88, .66, F.d, F.a]]) place(c, 0, 0, a * D * lerp(.3, 1, w), () => blade(c, z * k * w, z * .8 * k * w, tone(A1), tone(B1), .62, .95))
      dot(c, 0, 0, z * .13 * w, tone('#FBF3DC')); dot(c, z * .02, z * .1, z * .07 * w, tone(F.c))
    }
  })
}

export default {
  key: 'balsam', zh: '凤仙花', alias: '指甲花', en: 'garden balsam', place: '印度和缅甸', local: { text: 'てぃんさぐ', roman: 'tinsagu', lang: '冲绳话', code: 'ja' }, flex: .6, height: 80, full: 19,
  leaf: ['Its narrow leaves have tiny teeth.', '叶子窄窄的，边上有小小的齿。'],
  sentence: 'When its fruit is ripe, one touch makes it burst open.', gloss: '凤仙花的果子熟了，轻轻一碰就弹开。',
  petal: P[0].a,
  draw(e, day, r) {
    F = P[formOf(e)]; const { c, tone, b } = e, t = day / 19; cots(e, t, 9, 7.4, 5)
    const S = limbs(e, r, 19, [[1, 74, 0, 4, 9], [-24, 50, .5, -12, 7.6], [27, 53, .9, 14, 7.8], [-42, 38, 1.5, -14, 7.2], [43, 40, 2.1, 16, 7.2]], 1, 8)
    S.map((q, i) => [q, i]).reverse().forEach(([[a, L, t0, cu, R], i]) => {
      const g = seg(t, t0 + .03, t0 + .8); if (g <= 0) return
      const s = spine(0, 0, a * D, L * out(g), cu * D, b); stem(c, s, i ? 2.8 : 4.4, i ? 1.3 : 1.7, tone(mix(G.stem, G.stemR, formOf(e) === 3 ? 0 : .35))); const n = i ? 6 : 9
      const leaf = (k, front) => { const nd = node(s, lerp(.16, 1, k / (n - 1)), L, 26, 14); if (!nd) return; const lg = nd[1], [x, y, q] = at(s, nd[0]), z = lerp(26, 15, k / (n - 1)) * out(lg) * (i ? .82 : 1)
        for (const m of [-1, 1]) if ((k % 2 ? 1 : -1) === m === front) place(c, x, y, q + m * lerp(8, 70 - k * 2, smooth(lg)) * D + e.flutter(i * 9 + k) * .05, () => { blade(c, z, z * .3, tone(front ? G.leaf : G.back), tone(front ? G.leafB : G.backB), .5, .12, m * .12); if (e.detail) vein(c, z, tone('#B2CFA2'), .22, m * .12) }) }
      for (let k = 0; k < n; k++) leaf(k, false)
      for (let k = 0; k < n; k++) leaf(k, true)
      const N = i ? 4 : 7; for (let k = 0; k < N; k++) { const u = lerp(.36, .88, k / (N - 1)), o = seg(t, t0 + Math.max(.65, .45 + k * .06), t0 + Math.max(.95, .8 + k * .08)); if (o > 0) { const [x, y] = at(s, u); flower(e, x, y, k % 2 ? 1 : -1, R * lerp(1.05, .85, k / N), o * (k === N - 1 ? .5 : 1) * cap(e, i)) } }
    })
  },
}
