import { D, TAU, clamp, lerp, seg, smooth, out, back, spine, at, stem, place, blade, vein, dot, mix, limbs, formOf, ribbon } from '../kit.js'

const G = { leaf: '#90B27F', leafB: '#7FA270', back: '#64907A', backB: '#57826C', stem: '#9DBB86', bud: '#B6C98E' }
const P = [{ a: '#F2A968', b: '#E69456', c: '#D77E45', v: '#C9683C', eye: '#F6D27A' }, { a: '#F7DA7E', b: '#EFCB69', c: '#E0B753', v: '#D3A546', eye: '#C5CC7E' }, { a: '#E98A72', b: '#DB755F', c: '#C6604D', v: '#A94C40', eye: '#F6D27A' }, { a: '#F4C3A9', b: '#EAB096', c: '#DB9A81', v: '#C88570', eye: '#F3D98C' }]
let F = P[0]

// 萱草：一朵只开一天。三片宽瓣三片窄瓣往后翻，中间几根长蕊往上翘。
function lily(e, x, y, ang, R, g, o, limp) {
  const { c, tone } = e; if (g < .03) return
  const w = back(o), fan = smooth(o * 1.1), z = R * lerp(.25, .95, g), col = smooth(seg(g, .5, 1))
  place(c, x, y, ang, () => {
    if (o > 0) {
      const petal = (a, k, W, A, B) => place(c, 0, -z * .2 * (1 - fan), a * TAU / 6 * fan, () => { const L = lerp(z, R * k, fan); blade(c, L, R * lerp(.18, W, w), tone(A), tone(B), .6, .32); if (R * e.scale > 14 && fan > .4) { c.strokeStyle = tone(F.v); c.lineWidth = R * .022; c.beginPath(); c.moveTo(0, -L * .28); c.lineTo(0, -L * .84); c.stroke() } })
      for (const a of [3, 1, -1]) petal(a, .98, .36, F.b, F.c); for (const a of [2, -2, 0]) petal(a, 1, .54, F.a, F.b)
      dot(c, 0, 0, R * .2 * fan, tone(F.eye)); for (let i = 0; i < 6; i++) { const s = spine(0, 0, (i - 2.5) * 13 * D, R * .62 * fan, (i - 2.5) * 9 * D, 0, 5); stem(c, s, R * .03, R * .022, tone(F.eye)); const [X, Y] = at(s, 1); dot(c, X, Y, R * .035 * fan, tone('#8A5A3C'), R * .07 * fan) }
    }
    if (o < .5) { const s = (1 - o * 2) * (limp ? .7 : 1); blade(c, z * (limp ? .7 : 1), z * .3 * s, tone(limp ? F.c : mix(G.bud, F.a, col)), tone(limp ? F.v : mix(G.bud, F.b, col)), .62, .4) }
  }, 1, lerp(1, .82, fan))
}

export default {
  key: 'daylily', zh: '萱草', alias: '忘忧草', en: 'daylily', place: '中国', flex: .75, height: 88, full: 22,
  leaf: ['Its long leaves bend like a fountain.', '长长的叶子往四边弯下去，像喷泉。'],
  sentence: 'Each flower lasts for only one day.', gloss: '萱草一朵只开一天，第二天换另一朵。',
  petal: P[0].a,
  draw(e, day, r) {
    F = P[formOf(e)]; const { c, tone, b } = e, t = day / 22
    const LV = Array.from({ length: 16 }, (_, i) => { const m = i % 2 ? 1 : -1; return [m * lerp(4, 40, (i * 7 % 16) / 15) + (r() - .5) * 6, lerp(62, 40, (i * 7 % 16) / 15) * (.86 + r() * .28), .02 + i * .035, m * lerp(40, 96, (i * 7 % 16) / 15), i < 7] })
    const leaf = ([a, L, t0, cu, bk], i) => { const g = seg(t, t0, t0 + .55); if (g > 0) ribbon(c, spine(0, 0, a * D, L * out(g), cu * D * lerp(.25, 1, g), b * .7 + e.flutter(i) * .03, 16), 4.6, tone(bk ? G.back : G.leaf), tone(bk ? G.backB : G.leafB), .3, .75) }
    LV.forEach((l, i) => l[4] && leaf(l, i))
    const S = limbs(e, r, 22, [[4, 82, .14, 5, 15], [-13, 66, .5, -8, 13.5], [19, 60, 1, 12, 13], [-25, 54, 1.6, -12, 12.5], [30, 58, 2.2, 12, 12.5], [-4, 74, 2.8, -4, 13.5]], 2, 6)
    S.map((q, i) => [q, i]).reverse().forEach(([[a, L, t0, cu, R], i]) => {
      const g = seg(t, t0 + .06, t0 + .78); if (g <= 0) return
      const s = spine(0, 0, a * D, L * out(g), cu * D, b); stem(c, s, 2, 1.4, tone(G.stem)); if (g < .6) return
      // 花茎顶上分几个叉，几个苞排着队，一天轮一朵
      const N = i ? 4 : 5, d = day / 22 - t0, first = 16.5, now = d * 22 - first
      for (let k = N - 1; k >= 0; k--) {
        const m = k % 2 ? 1 : -1, [x, y, q] = at(s, 1 - k * .055), s2 = spine(x, y, q + m * (24 + k * 9) * D, R * (.34 + k * .1) * out(seg(g, .6, 1)), m * 16 * D, b * .3, 5); stem(c, s2, 1.1, .8, tone(G.stem)); const [X, Y, Q] = at(s2, 1)
        const grow = smooth(seg(d * 22, first - 9 + k * .5, first + k * .4)); let o = 0, limp = 0, gg = lerp(0, k ? .72 - k * .07 : .95, grow)
        if (now > -1) { const u = now < 0 ? 0 : now, turn = ((Math.floor(u) - k) % N + N) % N, fr = u % 1, early = u < k; if (turn === 0) { o = now < 0 ? 0 : 1; gg = 1; if (now < 0) o = 0 } else if (turn === N - 1 && !early) { o = Math.max(0, 1 - fr * 3); gg = lerp(1, .5, smooth(fr * 1.5)); limp = 1 } else gg = lerp(.45, .92, 1 - (turn - fr) / N); if (turn === 1) { o = smooth(seg(fr, .55, 1)); gg = lerp(.8, 1, fr) } if (k === 0 && now >= -1 && now < 0) { o = smooth(now + 1); gg = 1; limp = 0 } }
        lily(e, X, Y, lerp(Q, m * 34 * D, .5), R, gg, o, limp)
      }
    })
    LV.forEach((l, i) => l[4] || leaf(l, i))
  },
}
