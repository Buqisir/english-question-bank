import { D, clamp, lerp, seg, smooth, out, back, spine, at, stem, place, blade, vein, dot, mix, limbs, cap, formOf } from '../kit.js'

const G = { leaf: '#83AB80', leafB: '#729A70', back: '#5C8874', backB: '#4F7A67', stem: '#8FA878', bud: '#C9D6A6', root: '#C9CDB4' }
const P = [{ a: '#FFFFFF', b: '#EFF1EE', c: '#DFE5E1', l: '#F2C967', m: '#C98A9E' }, { a: '#E9A9CB', b: '#DB93B9', c: '#C97BA4', l: '#B24A7F', m: '#8F3866' }, { a: '#FCF3CF', b: '#F3E6B4', c: '#E6D59B', l: '#E08D63', m: '#C96F4E' }, { a: '#FFFFFF', b: '#F6EAF0', c: '#EAD5E0', l: '#C75A8C', m: '#A44473' }]
let F = P[0]

// 蝴蝶兰：三片窄的在后面，两片又宽又圆的横着展开，像翅膀；中间一小片唇瓣。
function moth(e, x, y, ang, R, o) {
  const { c, tone } = e; if (o <= .02) return
  const g = out(seg(o, 0, .5)), f = seg(o, .45, 1), w = back(f), z = R * lerp(.2, .62, g) * smooth(seg(o, .02, .24))
  place(c, x, y, ang, () => {
    if (f > 0) {
      for (const a of [0, 126, -126]) place(c, 0, 0, a * D * lerp(.2, 1, smooth(f)), () => blade(c, R * .98 * lerp(.5, 1, w), R * lerp(.2, .62, f), tone(F.b), tone(F.c), .56, .7))
      for (const m of [-1, 1]) place(c, 0, 0, m * 76 * D * lerp(.2, 1, smooth(f)), () => blade(c, R * 1.08 * lerp(.4, 1, w), R * lerp(.24, 1.08, f), tone(F.a), tone(m > 0 ? F.b : F.a), .62, 1))
      const q = smooth(seg(f, .35, 1)); for (const m of [-1, 1]) place(c, 0, R * .06, m * 128 * D, () => blade(c, R * .36 * q, R * .26 * q, tone(F.l), null, .6, .7)); place(c, 0, 0, Math.PI, () => blade(c, R * .56 * q, R * .26 * q, tone(F.l), tone(F.m), .42, .2)); dot(c, 0, -R * .02, R * .12 * q, tone(F.a)); dot(c, 0, R * .08 * q, R * .06 * q, tone(F.m))
    }
    const s = 1 - smooth(seg(f, 0, .4)); if (s > 0) { const col = smooth(seg(o, .3, .5)); dot(c, 0, 0, z * .62 * s, tone(mix(G.bud, F.a, col)), z * .76 * s); dot(c, z * .16, z * .06, z * .4 * s, tone(mix('#B5C592', F.b, col)), z * .6 * s) }
  })
}

export default {
  key: 'orchid', zh: '蝴蝶兰', en: 'moth orchid', place: '印尼的国花之一', local: { text: 'anggrek bulan', roman: '', lang: '印尼语', code: 'id' }, flex: .55, height: 82, full: 26,
  leaf: ['It has only a few thick leaves.', '只有几片叶子，厚厚的。'],
  sentence: 'In Indonesia people call it the moon orchid.', gloss: '印尼人管它叫「月亮兰」。',
  petal: P[1].a,
  draw(e, day, r) {
    F = P[formOf(e)]; const { c, tone, b } = e, t = day / 26
    const LV = [[-62, 30, 0, 1], [60, 32, .08, 1], [-34, 27, .22, 0], [38, 28, .34, 0], [-68, 33, .5, 0], [67, 32, .62, 0]].map(([a, L, ...z]) => [a + (r() - .5) * 10, L * (.9 + r() * .2), ...z])
    const leaf = ([a, L, t0, bk], i) => { const g = seg(t, t0, t0 + .42); if (g > 0) place(c, 0, 0, a * D * lerp(.4, 1, g), () => { const q = L * out(g), m = a > 0 ? 1 : -1; blade(c, q, q * .44, tone(bk ? G.back : G.leaf), tone(bk ? G.backB : G.leafB), .56, .8, m * .1); if (e.detail) vein(c, q, tone('#A5C49E'), .4, m * .1) }) }
    const ro = out(seg(t, .15, .6)); for (const [a, L] of [[-104, 11], [102, 12], [-128, 7], [130, 7]]) stem(c, spine(0, -1, a * D, L * ro, a > 0 ? .5 : -.5, 0, 5), 1.7, .9, tone(G.root))
    LV.forEach((l, i) => l[3] && leaf(l, i))
    const S = limbs(e, r, 26, [[-10, 92, .24, 98, 10.5], [16, 78, .8, -92, 9.6], [-22, 66, 1.4, 84, 9], [24, 88, 2, -84, 9.6], [2, 84, 2.6, 88, 9.4]], 1, 7)
    S.map((q, i) => [q, i]).reverse().forEach(([[a, L, t0, cu, R], i]) => {
      const g = seg(t, t0 + .02, t0 + .62); if (g <= 0) return
      const s = spine(0, 0, a * D, L * out(g), cu * D * lerp(.2, 1, g * g), b, 18); stem(c, s, 1.9, .9, tone(G.stem)); const N = 8, m0 = cu > 0 ? 1 : -1, full = [6, 5, 4, 7][formOf(e)]
      for (let k = N - 1; k >= 0; k--) { const u = lerp(.5, 1, k / (N - 1)), o = seg(t, t0 + Math.max(.48, .4 + k * .05), t0 + .76 + k * .055) * (k < full ? 1 : lerp(.44, .3, (k - full) / 3)) * cap(e, i); if (g < .75 || o <= 0) continue; const [x, y, q] = at(s, u), m = k % 2 ? 1 : -1, s2 = spine(x, y, q + m * 60 * D, k < full ? 5 : 3, m0 * 40 * D, 0, 4); stem(c, s2, .8, .7, tone(G.stem)); const [X, Y] = at(s2, 1); moth(e, X, Y, m0 * 8 * D + b * .5, R * lerp(1, .8, k / N), o) }
    })
    LV.forEach((l, i) => l[3] || leaf(l, i))
  },
}
