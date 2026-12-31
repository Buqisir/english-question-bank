import { D, TAU, clamp, lerp, seg, smooth, out, back, spine, at, stem, place, blade, vein, dot, mix, node, limbs, cap, formOf } from '../kit.js'

const G = { leaf: '#8FAE8A', leafB: '#7D9C79', back: '#67897B', backB: '#5B7C6F', stem: '#7C9A76', bud: '#A9C39A', budB: '#93AF86' }
// 四个真有的花色，每株一种
const P = [[['#F0B09A', '#E79C86'], ['#EBA088', '#E08B74'], ['#E48E77', '#D77A65'], ['#DB7C67', '#CC6A58'], ['#CF6B5A', '#BE5B4D'], ['#BF5B4E', '#AD4D43']],
  [['#C98090', '#BB6D80'], ['#B96A7F', '#A9586E'], ['#A9566E', '#98465F'], ['#994860', '#883A52'], ['#883C54', '#782F47'], ['#7A344A', '#6A283E']],
  [['#F6DC9C', '#EDCB82'], ['#F3D189', '#E8BE70'], ['#EFC578', '#E2B160'], ['#EAB868', '#DBA452'], ['#E3AB5B', '#D29747'], ['#D99D4E', '#C6893D']],
  [['#EBC6DE', '#DDB0CE'], ['#E3B5D3', '#D49FC2'], ['#D9A3C6', '#C98DB4'], ['#CE92B9', '#BC7CA6'], ['#C182AC', '#AE6C99'], ['#B3739E', '#9F5E8A']]]
let F = P[0]
const RINGS = [13, 13, 11, 9, 7, 5], GOLD = TAU * .381966

// 大丽花从外圈往里一圈圈翻开；每圈错开一个黄金角，所以怎么开都不会对齐成放射线。
export function head(e, x, y, ang, R, o, squash = .86) {
  const { c, tone } = e; if (o <= .01) return
  const ball = R * lerp(.1, .4, smooth(seg(o, 0, .4))), rich = R * e.scale > 9
  place(c, x, y, ang, () => {
    const green = 1 - smooth(seg(o, .3, .6))
    if (green > 0) for (let k = 0; k < 8; k++) place(c, 0, 0, k * TAU / 8, () => blade(c, ball * lerp(1.04, 1.35, seg(o, .3, .6)), ball * .8, tone(G.bud), tone(G.budB), .6, .6))
    for (let j = 0; j < RINGS.length; j++) {
      const g = seg(o, .26 + .09 * j, .6 + .08 * j); if (g <= 0) continue
      const n = RINGS[j], k1 = back(g), L = R * (1 - .152 * j) * lerp(.17, 1, k1), w = R * lerp(.07, .43 - .035 * j, smooth(g))
      const A = tone(F[j][0]), B = tone(F[j][1])
      for (let k = 0; k < n; k++) place(c, 0, 0, k * TAU / n + j * GOLD, () => blade(c, L, w, A, rich ? B : null, .64, .5))
    }
    const core = R * .17 * smooth(seg(o, .28, .8)); dot(c, 0, 0, core, tone(F[5][1]))
    if (rich) for (let k = 0; k < 7; k++) { const d = core * .3 * Math.sqrt(k); dot(c, Math.cos(k * GOLD) * d * 1.1, Math.sin(k * GOLD) * d * 1.1, core * .2, tone(F[4][0])) }
    if (green > 0) for (let k = 0; k < 5; k++) place(c, 0, ball * .1, (k + .5) * TAU / 5, () => blade(c, ball * .92 * green, ball * .7, tone(G.budB), tone(G.bud), .5, .5))
  }, 1, squash)
}

function pinnate(e, x, y, ang, L, g, bk, m) {
  const { c, tone } = e, s = spine(x, y, ang, L * lerp(.35, 1, out(g)) * smooth(g * 3), m * 30 * D, e.b * .25, 8)
  stem(c, s, 1.2, .6, tone(bk ? G.back : G.stem))
  const A = tone(bk ? G.back : G.leaf), B = tone(bk ? G.backB : G.leafB)
  const one = (u, side, z) => { const f = seg(g, u * .3 - .12, u * .3 + .7); if (f <= 0) return; const [X, Y, q] = at(s, u); place(c, X, Y, q + side * lerp(15, 56, smooth(f)) * D, () => { blade(c, z * out(f), z * .56 * out(f), A, B, .42, .22); if (e.detail) vein(c, z * out(f), tone('#A9C2A2'), .2) }) }
  one(.42, -1, L * .5); one(.42, 1, L * .5); one(.74, -1, L * .52); one(.74, 1, L * .52); one(1, 0, L * .64)
}

export default {
  key: 'dahlia', zh: '大丽花', en: 'dahlia', place: '墨西哥和中美洲', local: { text: 'cocoxochitl', roman: '', lang: '阿兹特克人的叫法', code: 'nah' }, flex: .7, height: 92, full: 26,
  leaf: ['Several small leaves share one stalk.', '几片小叶共用一根叶柄。'],
  sentence: 'Dahlias first grew in Mexico and Central America.', gloss: '大丽花的老家在墨西哥和中美洲。',
  petal: P[0][2][0],
  draw(e, day, r) {
    F = P[formOf(e)]
    const { c, tone, b } = e, t = day / 26
    const co = out(seg(t, 0, .1)) * (1 - .6 * smooth(seg(t, .4, .7)))
    for (const m of [-1, 1]) place(c, 0, -5 * out(seg(t, 0, .1)), m * lerp(8, 70, smooth(seg(t, .02, .13))) * D, () => blade(c, 10 * co, 5.4 * co, tone('#A6BD9A'), tone('#93AD8A'), .5, .7))
    const S = limbs(e, r, 26, [[lerp(-3, 5, r()), 76, .02, 6, 16.5, 1], [-19, 60, .5, -10, 13.5, .92], [21, 55, 1.15, 12, 13, 1], [-34, 42, 1.8, -12, 12, 1], [37, 40, 2.4, 12, 12, 1]], 1)
    S.slice().reverse().forEach(([a, L, t0, cu, R, max], ri) => {
      const i = S.length - 1 - ri, g = seg(t, t0 + .04, t0 + .82); if (g <= 0) return
      const s = spine(0, 0, a * D, L * out(g), cu * D, b); stem(c, s, 2.6, 1.3, tone(G.stem))
      ;(i ? [[.3, 19], [.58, 14]] : [[.16, 21], [.38, 22], [.62, 15]]).forEach(([u, z], k) => { for (const m of [-1, 1]) { const nd = node(s, u, L, 40, 14); if (!nd) continue; const lg = nd[1], [x, y, q] = at(s, nd[0]); pinnate(e, x, y, q + m * lerp(14, 50, smooth(lg)) * D + e.flutter(i * 7 + k * 2 + m) * .05, z, lg, (k + i + (m > 0 ? 1 : 0)) % 2 === 0, m) } })
      const f = seg(t, t0 + .42, t0 + 1) * max, [x, y, q] = at(s, 1)
      if (f > 0) head(e, x, y - R * .12, q + (i % 2 ? -.25 : .12), R, f * cap(e, i), i ? .8 : .88)
    })
  },
}
