import { D, clamp, lerp, seg, smooth, out, back, spine, at, stem, place, blade, dot, mix, limbs, cap, formOf, ribbon } from '../kit.js'

const G = { leaf: '#87AB90', leafB: '#769A80', back: '#5D8A80', backB: '#517C73' }
const P = [{ s: '#B75A53', a: '#D9706A', b: '#C65B56', t: '#C6D489', u: '#AFC072', i: '#E9EDC0' }, { s: '#C9A24E', a: '#F0CB63', b: '#E2B850', t: '#D5DF94', u: '#BFCB7C', i: '#F4F2CC' }, { s: '#B8683F', a: '#EBA05F', b: '#DB8A4B', t: '#E3D489', u: '#CFBF72', i: '#F6EEC4' }, { s: '#A85A78', a: '#E08FAE', b: '#CE7898', t: '#CFDB9C', u: '#B9C884', i: '#EFF0CC' }]
let F = P[0]
function paw(e, x, y, ang, m, R, o) { // 毛茸茸的一只小爪：筒是红的，尖上张开几根绿指头
  const { c, tone } = e; if (o <= .02) return
  const g = out(seg(o, 0, .6)), w = back(seg(o, .55, 1)), st = smooth(seg(o, .02, .24)), s = spine(x, y, ang, R * lerp(.25, 1, g) * st, m * lerp(16, 46, g) * D, 0, 8), W = R * .26 * lerp(.6, 1, g) * st
  const [X, Y, q] = at(s, .96); if (w > 0) { for (const a of [-2, 2, -1, 1, 0]) place(c, X, Y, q + a * 27 * D * w, () => blade(c, R * .34 * w, R * .13 * Math.min(1, w * 2), tone(a % 2 ? F.u : F.t), null, .5, .3)); for (const a of [-1, 0, 1]) place(c, X, Y, q + a * 15 * D * w, () => { dot(c, 0, -R * .24 * w, R * .035 * Math.min(1, w * 2), tone('#E7B95A')) }) }
  ribbon(c, s, W, tone(F.a), tone(F.b), .5, .55); place(c, X, Y, q, () => blade(c, R * .24 * st, W * .8, tone(F.t), tone(F.u), .3, .6)); dot(c, X, Y, W * .3 * w, tone(F.i))
}

export default {
  key: 'kpaw', zh: '袋鼠爪', en: 'kangaroo paw', place: '西澳大利亚的州花', flex: .7, height: 90, full: 24,
  leaf: ['Its leaves stand up like green swords.', '叶子竖着，像一把把绿剑。'],
  sentence: 'Its furry buds look like the paws of a kangaroo.', gloss: '花苞毛茸茸的，像袋鼠的小爪子。',
  petal: P[0].a,
  draw(e, day, r) {
    F = P[formOf(e)]; const { c, tone, b } = e, t = day / 24
    const LV = Array.from({ length: 12 }, (_, i) => { const m = i % 2 ? 1 : -1, q = (i * 5 % 12) / 11; return [m * lerp(3, 38, q) + (r() - .5) * 6, lerp(50, 32, q) * (.86 + r() * .26), .02 + i * .04, m * lerp(4, 26, q), i < 6] })
    const leaf = ([a, L, t0, cu, bk], i) => { const g = seg(t, t0, t0 + .5); if (g > 0) ribbon(c, spine(0, 0, a * D, L * out(g), cu * D * g, b * .5 + e.flutter(i) * .02, 10), 5, tone(bk ? G.back : G.leaf), tone(bk ? G.backB : G.leafB), .35, .8) }
    LV.forEach((l, i) => l[4] && leaf(l, i))
    const S = limbs(e, r, 24, [[3, 84, .12, 4, 15], [-14, 68, .5, -8, 13.5], [19, 62, .95, 12, 13], [-27, 56, 1.5, -10, 12], [30, 66, 2.1, 10, 12.5], [-5, 78, 2.7, -4, 13]], 2, 6)
    S.map((q, i) => [q, i]).reverse().forEach(([[a, L, t0, cu, R], i]) => {
      const g = seg(t, t0 + .06, t0 + .78); if (g <= 0) return
      const s = spine(0, 0, a * D, L * out(g), cu * D, b); stem(c, s, 2.1, 1.3, tone(mix('#9BB083', F.s, smooth(seg(g, .2, .8)))))
      const group = (x, y, q, k, z, o) => { for (const [a2, m] of [[-58, -1], [56, 1], [-24, -1], [24, 1], [0, 1]]) paw(e, x, y, q + a2 * D, m, z, o * (Math.abs(a2) > 50 ? 1 : a2 ? .9 : .76)) }
      for (const [u, m, d] of [[.62, 1, .5], [.76, -1, .44]]) { const o = seg(t, t0 + Math.max(d, .64), t0 + d + .56) * cap(e, i), [x, y, q] = at(s, u); if (o > 0 && g > .8) { const s2 = spine(x, y, q + m * 40 * D, 13 * out(seg(o, 0, .5)), m * -10 * D, b * .3, 4); stem(c, s2, 1.4, 1.1, tone(F.s)); const [X, Y, Q] = at(s2, 1); group(X, Y, Q, 1, R * .82, o) } }
      const [x, y, q] = at(s, 1); group(x, y, q, 0, R, seg(t, t0 + .4, t0 + 1) * cap(e, i))
    })
    LV.forEach((l, i) => l[4] || leaf(l, i))
  },
}
