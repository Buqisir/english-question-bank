import { D, TAU, GA, clamp, lerp, seg, smooth, out, back, spine, at, stem, place, blade, vein, dot, mix, node, limbs, cap, formOf, cots } from '../kit.js'

const G = { leaf: '#83A97F', leafB: '#729970', back: '#5B8573', backB: '#4E7765', stem: '#9C8468', cal: '#93AF7E', calB: '#829E6D' }
const P = [{ a: '#F6C6D3', b: '#EFB0C2', c: '#E497AE', d: '#D47E99', gold: '#F1CB69' }, { a: '#DE8593', b: '#D06E7F', c: '#BC586C', d: '#A1455A', gold: '#EFC55F' }, { a: '#FCF1EE', b: '#F6E2DF', c: '#EDCFCE', d: '#E0B9BC', gold: '#F1CB69' }, { a: '#D9B2DA', b: '#CB9DCD', c: '#B785BB', d: '#9F6CA4', gold: '#F1CB69' }]
let F = P[0]

function ruffle(c, L, W, A, B) { // 一片皱边的宽瓣
  c.fillStyle = A; c.beginPath(); c.moveTo(0, 0); c.bezierCurveTo(-W * .42, -L * .16, -W * .68, -L * .62, -W * .44, -L * .9); c.quadraticCurveTo(-W * .32, -L * 1.05, -W * .2, -L * .95); c.quadraticCurveTo(-W * .08, -L * 1.09, W * .05, -L * .97); c.quadraticCurveTo(W * .2, -L * 1.07, W * .3, -L * .93); c.quadraticCurveTo(W * .42, -L * .98, W * .46, -L * .84); c.bezierCurveTo(W * .66, -L * .56, W * .4, -L * .14, 0, 0); c.fill()
  if (B) { c.fillStyle = B; c.beginPath(); c.moveTo(0, 0); c.quadraticCurveTo(-W * .06, -L * .5, W * .05, -L * .97); c.quadraticCurveTo(W * .2, -L * 1.07, W * .3, -L * .93); c.quadraticCurveTo(W * .42, -L * .98, W * .46, -L * .84); c.bezierCurveTo(W * .66, -L * .56, W * .4, -L * .14, 0, 0); c.fill() }
}
// 牡丹：圆苞先露红，一层层宽瓣往外松开，最后露出金色的蕊。
function bloom(e, x, y, ang, R, o) {
  const { c, tone } = e; if (o <= .02) return
  const g = out(seg(o, 0, .5)), f = seg(o, .36, 1), z = R * lerp(.28, .62, g) * smooth(seg(o, .02, .24)), col = smooth(seg(o, .12, .4))
  place(c, x, y, ang, () => {
    for (const j of [-2, 2, -1, 1, 0]) place(c, 0, 0, (j * lerp(20, 58, f)) * D, () => blade(c, z * 1.02, z * .5, tone(G.cal), tone(G.calB), .4, .25)) ; c.translate(0, -z * .55)
    const pet = [[7, 1, 0, F.b, F.c], [7, .86, .5, F.a, F.b], [6, .7, .2, F.b, F.c], [5, .54, .6, F.a, F.b], [4, .4, .1, F.a, F.c]]
    const open = k => smooth(seg(f, k * .05, .5 + k * .11))
    if (f < .5) { const s = 1 - smooth(seg(f, .05, .5)); dot(c, 0, 0, z * .62 * s, tone(mix(G.cal, F.c, col)), z * .66 * s); for (const j of [-1, 1, 0]) place(c, j * z * .16 * s, z * .56 * s, j * 13 * D, () => ruffle(c, z * 1.26 * s, z * .86 * s, tone(mix(G.cal, j ? F.b : F.a, col)), null)); }
    pet.forEach(([n, k, off, A, B], j) => { const p = open(j); if (p <= 0) return; for (let i = 0; i < n; i++) { const a = (i + off) * TAU / n + j * .3, h = ((i * 5 + j * 3) % 7) / 6; place(c, Math.sin(a) * R * .04, -Math.cos(a) * R * .04 + j * R * .028, a, () => ruffle(c, R * k * (.9 + h * .14) * lerp(.1, 1, back(p)), R * lerp(.06, .9 + .5 * (1 - p), Math.min(1, p * 4)) * lerp(1, .7, j / 4), tone(A), tone(B))) } })
    const q = smooth(seg(f, .55, 1)); if (q > 0) { dot(c, 0, 0, R * .19 * q, tone(F.d)); for (let k = 0; k < 17; k++) { const d = R * .2 * q * Math.sqrt((k + 1) / 17); dot(c, Math.cos(k * GA) * d, Math.sin(k * GA) * d, R * .034 * q, tone(k % 3 ? F.gold : '#E0AE4A')) } }
  }, 1, lerp(1, .84, f))
}
function cut(e, z, A, B, V) { const { c, tone } = e; for (const [a, k, w, u] of [[-62, .56, .26, .22], [62, .56, .26, .22], [-34, .72, .26, .3], [34, .72, .26, .3], [0, .72, .3, .3]]) place(c, 0, -z * u, a * D, () => blade(c, z * k, z * w, A, B, .5, .16)); stem(c, spine(0, 0, 0, z * .34, 0, 0, 2), .9, .7, tone(G.stem)); if (V) vein(c, z, tone('#A3C39B'), .25) }

export default {
  key: 'peony', zh: '牡丹', en: 'peony', place: '中国', flex: .4, height: 84, full: 28,
  leaf: ['Each leaf is cut into several parts.', '一片叶子分成好几瓣。'],
  sentence: 'A Tang poet called the peony the true beauty of the nation.', gloss: '唐代的刘禹锡写过「唯有牡丹真国色」。',
  petal: P[0].a,
  draw(e, day, r) {
    F = P[formOf(e)]; const { c, tone, b } = e, t = day / 28; cots(e, t, 9, 6.6, 4)
    const S = limbs(e, r, 28, [[-2, 62, 0, 4, 22], [30, 50, .3, 14, 17.5], [-33, 46, .55, -14, 16.5], [52, 34, 1.2, 8, 14], [-54, 35, 1.8, -8, 14], [13, 60, 2.4, 6, 15.5]], 2, 8)
    S.map((q, i) => [q, i]).reverse().forEach(([[a, L, t0, cu, R], i]) => {
      const g = seg(t, t0 + .03, t0 + .74); if (g <= 0) return
      const s = spine(0, 0, a * D, L * out(g), cu * D, b); stem(c, s, 3, 1.5, tone(G.stem)); const n = i ? 5 : 7, bk = i > 2
      for (let k = 0; k < n; k++) { const nd = node(s, lerp(i > 2 ? .46 : .28, .92, k / (n - 1)), L, 30, 12); if (!nd) continue; const lg = nd[1], [x, y, q] = at(s, nd[0]), m = (k + i) % 2 ? 1 : -1, z = lerp(28, 19, k / (n - 1)) * out(lg) * (i ? .86 : 1), dk = bk || k % 3 === 1; place(c, x, y, q + m * lerp(8, 62, smooth(lg)) * D + e.flutter(i * 8 + k) * .04, () => cut(e, z, tone(dk ? G.back : G.leaf), tone(dk ? G.backB : G.leafB), e.detail)) }
      const [x, y, q] = at(s, 1); bloom(e, x, y + 1, q * .8 + (i ? 0 : -.1), R, seg(t, t0 + .4, t0 + 1.02) * cap(e, i))
    })
  },
}
