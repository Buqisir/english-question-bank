import { D, clamp, lerp, seg, smooth, out, back, spine, at, stem, place, blade, vein, mix, limbs, ribbon, cap, formOf } from '../kit.js'

const G = { leaf: '#93B5A4', leafB: '#82A594', back: '#6C9890', backB: '#5F8A83', stem: '#94B093', bud: '#A9C79C', budB: '#97B68B' }
// 四个真有的花色；第三种是瓣尖细长的百合花型
const F = [{ a: '#E9857A', b: '#DB6F67', c: '#C95C58', d: '#F0A191' }, { a: '#F2C46B', b: '#E5B156', c: '#D39D47', d: '#F7D894' }, { a: '#C79BCB', b: '#B585BB', c: '#A072A8', d: '#DBBBDD' }, { a: '#F3C3CF', b: '#E9AFBE', c: '#DB97A9', d: '#F9DCE3' }]

// 郁金香：六片瓣合成一只蛋，先绿后上色，再松开一点口。
function cup(e, x, y, ang, R, o, f) {
  const { c, tone } = e; if (o <= .02) return
  const g = out(seg(o, 0, .6)), w = smooth(seg(o, .55, 1)) * lerp(1, .55, e.night), col = smooth(seg(o, .3, .55)), z = R * lerp(.32, 1, g), A = h => tone(mix(G.bud, h, col)), B = h => tone(mix(G.budB, h, col))
  place(c, x, y, ang, () => {
    const p = (dx, a, L, W, h1, h2, tip0 = .62, tip = e.form === 2 ? .12 : tip0) => place(c, dx * z, 0, a * D, () => blade(c, z * L, z * W, h1, h2, .46, tip))
    p(-.04, -lerp(3, 13, w), 1.4, .72, B(f.b), B(f.c)); p(.04, lerp(3, 13, w), 1.4, .72, B(f.c), B(f.c)); p(0, 0, 1.3, .8, B(f.c), null)
    p(-.1, -lerp(6, 19, w), 1.32, .7, A(f.a), A(f.b), .5); p(.1, lerp(6, 19, w), 1.32, .7, B(f.b), B(f.c), .5)
    p(0, 0, lerp(1.28, 1.2, w), .84, A(f.d), A(f.a), .6)
  })
}

export default {
  key: 'tulip', zh: '郁金香', en: 'tulip', place: '中亚和土耳其', local: { text: 'lale', roman: '', lang: '土耳其语', code: 'tr' }, flex: .7, height: 72, full: 20,
  leaf: ['Its broad leaves wrap around the stem.', '宽宽的叶子抱着茎长。'],
  sentence: 'Tulips grew in Turkey long before they came to Holland.', gloss: '郁金香先在土耳其种开，很久以后才到荷兰。',
  petal: F[0].a,
  draw(e, day, r) {
    const { c, tone, b } = e, t = day / 20, f = F[formOf(e)]
    const S = limbs(e, r, 20, [[0, 60, 0, 3, 12.5, 0], [-12, 47, .22, -9, 11, -6], [15, 50, .4, 12, 11.4, 7], [-24, 38, 1, -14, 10, -11], [27, 40, 1.6, 14, 10.4, 12], [-7, 54, 2.2, -4, 10.6, -3], [9, 42, 2.8, 8, 10, 4]], 3, 7)
    S.map((q, i) => [q, i]).reverse().forEach(([[a, L, t0, cu, R, x0], i]) => {
      const g = seg(t, t0, t0 + .7); if (g <= 0) return // 每一颗种球：先两片宽叶，再抽一根花茎
      const s = spine(x0, 0, a * D, L * out(seg(t, t0 + .12, t0 + .84)), cu * D, b), bk = i > 2
      const leaf = (m, L2, W, d, k) => { const q = seg(t, t0 + d, t0 + d + .6); if (q > 0) ribbon(c, spine(x0, 0, a * D + m * lerp(3, 17, smooth(q)) * D, L2 * out(q), m * lerp(4, 46, smooth(q)) * D, b * .6 + e.flutter(i * 5 + k) * .03, 14), W * out(seg(q, 0, .7)), tone(bk ? G.back : G.leaf), tone(bk ? G.backB : G.leafB), .42, .5) }
      const m = i % 2 ? -1 : 1; leaf(-m, L * .72, 9.5, .02, 1); stem(c, s, 2.1, 1.7, tone(G.stem))
      const o = seg(t, t0 + .34, t0 + 1), [x, y, q] = at(s, 1); cup(e, x, y + .6, q, R, o * cap(e, i), f)
      leaf(m, L * .6, 9, .08, 2); if (!i) leaf(-m, L * .4, 7, .2, 3)
    })
  },
}
