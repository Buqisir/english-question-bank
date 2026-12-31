import { D, clamp, lerp, seg, smooth, out, back, spine, at, stem, place, blade, vein, mix, limbs, cap, formOf, ribbon } from '../kit.js'

const G = { leaf: '#87A996', leafB: '#769985', back: '#5B8780', backB: '#4F7972', stem: '#8FAF92', young: '#B1C6A2', bract: '#7FA08C', bractB: '#C07F7C', edge: '#D48E84' }
const P = [{ a: '#F2A052', b: '#E38C40', c: '#CF7834', s: '#5C76BE', sb: '#4A62A6' }, { a: '#F6CB62', b: '#EAB94F', c: '#D7A33F', s: '#5C76BE', sb: '#4A62A6' }, { a: '#EE8B4E', b: '#DE773D', c: '#C76531', s: '#6A6DB8', sb: '#5658A0' }, { a: '#F4B05A', b: '#E69D48', c: '#D2873A', s: '#4F86BC', sb: '#4072A4' }]
let F = P[0]

// 鹤望兰：一只横着的鸟嘴，橙色的羽冠一片接一片竖起来，中间探出蓝色的箭。
function bird(e, x, y, m, R, o) {
  const { c, tone } = e; if (o <= .02) return
  const g = out(seg(o, 0, .5)), z = R * lerp(.3, 1, g), tilt = lerp(14, 78, smooth(seg(o, .05, .5)))
  place(c, x, y, 0, () => {
    c.scale(m, 1)
    const N = 5; for (let k = 0; k < N; k++) { const p = back(seg(o, .42 + k * .08, .68 + k * .08)); if (p > 0) place(c, z * (.14 + k * .05), -z * .06, lerp(tilt, [-26, -4, 20, 40, 8][k], clamp(p)) * D, () => blade(c, z * [.96, 1.16, 1.12, .92, 1.02][k] * p, z * .24, tone([F.b, F.a, F.a, F.b, F.c][k]), tone([F.c, F.b, F.b, F.c, F.c][k]), .42, .1)) }
    const s = back(seg(o, .62, .95)); if (s > 0) place(c, z * .22, -z * .08, 52 * D, () => { blade(c, z * 1.02 * s, z * .17, tone(F.s), tone(F.sb), .66, .1); place(c, 0, -z * .56 * s, -24 * D, () => blade(c, z * .34 * s, z * .11, tone(F.sb), null, .4, .1)) })
    place(c, 0, 0, tilt * D, () => { blade(c, z * 1.4, z * .3, tone(G.bractB), tone(G.bract), .22, .06); place(c, 0, 0, 0, () => { c.strokeStyle = tone(G.edge); c.lineWidth = z * .035; c.beginPath(); c.moveTo(-z * .08, -z * .16); c.quadraticCurveTo(-z * .11, -z * .7, 0, -z * 1.36); c.stroke() }) })
  })
}

export default {
  key: 'strelitzia', zh: '鹤望兰', alias: '天堂鸟', en: 'bird of paradise', place: '南非', flex: .45, height: 98, full: 27,
  leaf: ['Its big leaves look like boat paddles.', '叶子大大的，像划船的桨。'],
  sentence: 'Each flower looks like a bird about to fly.', gloss: '每一朵都像一只正要起飞的鸟。',
  petal: P[0].a,
  draw(e, day, r) {
    F = P[formOf(e)]; const { c, tone, b } = e, t = day / 27
    const paddle = (a, L, t0, cu, z, bk, i) => { const g = seg(t, t0, t0 + .5); if (g <= 0) return; const s = spine(0, 0, a * D * lerp(.4, 1, g), L * out(g), cu * D * lerp(.2, 1, g), b * .7 + e.flutter(i) * .02, 12); stem(c, s, 2.2, 1.6, tone(bk ? G.back : G.stem)); const [x, y, q] = at(s, 1), h = z * out(seg(g, .15, 1)), roll = smooth(seg(g, .3, .9)), yg = 1 - smooth(seg(g, .5, 1)); place(c, x, y + 1, q, () => { blade(c, h, h * lerp(.12, .46, roll), tone(mix(bk ? G.back : G.leaf, G.young, yg)), tone(mix(bk ? G.backB : G.leafB, G.young, yg * .8)), .45, .3); if (e.detail) vein(c, h, tone('#A9C6AE'), .5) }) }
    const LV = [[-9, 38, 0, -14, 40, 1], [12, 40, .1, 18, 42, 1], [-24, 30, .2, -20, 37, 0], [27, 28, .3, 22, 36, 0], [-40, 18, .42, -20, 30, 0], [42, 17, .55, 20, 29, 0], [3, 44, .7, 8, 40, 1]].map(([a, L, ...z]) => [a + (r() - .5) * 8, L * (.88 + r() * .24), ...z])
    LV.forEach((l, i) => l[5] && paddle(...l, i))
    const S = limbs(e, r, 27, [[7, 78, .12, 6, 22], [-13, 63, .5, -10, 19], [21, 56, .9, 14, 18.5], [-26, 52, 1.5, -14, 17.5], [2, 70, 2.1, 4, 19], [31, 62, 2.7, 16, 18]], 2, 6)
    S.map((q, i) => [q, i]).reverse().forEach(([[a, L, t0, cu, R], i]) => { const g = seg(t, t0 + .1, t0 + .82); if (g <= 0) return; const s = spine(0, 0, a * D, L * out(g), cu * D, b); stem(c, s, 2.3, 1.8, tone(G.stem)); const [x, y] = at(s, 1); bird(e, x, y, i % 2 ? -1 : 1, R, seg(t, t0 + .36, t0 + 1.04) * cap(e, i)) })
    LV.forEach((l, i) => l[5] || paddle(...l, i))
  },
}
