import { D, TAU, clamp, lerp, seg, smooth, out, back, spine, at, stem, place, blade, vein, dot, mix, node, limbs, cap, formOf } from '../kit.js'

const G = { leaf: '#8FB0A0', leafB: '#7D9F90', back: '#6C9290', backB: '#5F8482', stem: '#7F9F84', bud: '#B9CFB4', budB: '#A2BC9F' }
// 四个真有的花色，每株一种
const P = [{ light: '#98A6E6', mid: '#8291DA', deep: '#6473C2', vein: '#6B7ACB', cream: '#F4F1E4', pollen: '#E9D9A0' },
  { light: '#B7A2DE', mid: '#A189CF', deep: '#7C62B0', vein: '#8A70BC', cream: '#F4F1E4', pollen: '#E9D9A0' },
  { light: '#BFD0EE', mid: '#A8BEE4', deep: '#7F99CB', vein: '#8FA8D6', cream: '#F4F1E4', pollen: '#E9D9A0' },
  { light: '#ECC0D3', mid: '#DFA8C0', deep: '#BC7D9C', vein: '#CB8DAA', cream: '#F4F1E4', pollen: '#E9D9A0' }]
let F = P[0]

// 桔梗的苞先鼓成一只五角小气球，再从正中裂开，五片瓣尖翻出来成一颗星。
export function star(e, x, y, ang, R, o, squash = .84) {
  const { c, tone } = e; if (o <= .01) return
  const swell = smooth(seg(o, 0, .56)), tip = seg(o, .56, 1), tint = smooth(seg(o, .2, .52))
  const P = (a, d) => [Math.sin(a) * d, -Math.cos(a) * d]
  place(c, x, y, ang, () => {
    // 气球：三道棱，左亮右暗。裂开以后缩到花后面，成了花筒
    const rb = R * lerp(.13, .66, swell) * lerp(1, .55, smooth(seg(tip, .15, .7)))
    if (tip < .9) {
      const A = tone(mix(G.bud, F.light, tint)), M = tone(mix(mix(G.bud, G.budB, .5), mix(F.light, F.mid, .5), tint)), B = tone(mix(G.budB, F.mid, tint))
      const half = (m, col, k) => { c.fillStyle = col; c.beginPath(); c.moveTo(0, rb * .95); c.bezierCurveTo(m * 1.2 * rb * k, rb * .95, m * 1.42 * rb * k, -rb * .42, m * .5 * rb * k, -rb * .82); c.quadraticCurveTo(m * .16 * rb * k, -rb * .98, 0, -rb * 1.28); c.closePath(); c.fill() }
      half(-1, A, 1); half(1, B, 1); half(-1, M, .46); half(1, M, .46)
    }
    if (tip <= 0) return
    // 正中裂开一个五角口，瓣尖一路翻出来
    const k = back(tip), rho = R * k, r = R * .52 * lerp(.72, 1, smooth(tip)) * Math.min(1, k * 1.15), la = tone(F.light), lb = tone(F.mid), s = smooth(seg(tip, .35, .95))
    c.translate(0, -rb * .42 * (1 - smooth(seg(tip, 0, .8))))
    c.fillStyle = tone(F.deep); c.beginPath(); for (let q = 0; q <= 5; q++) { const [vx, vy] = P((q - .5) * TAU / 5, r); q ? c.lineTo(vx, vy) : c.moveTo(vx, vy) } c.fill()
    for (let q = 0; q < 5; q++) { const [ax, ay] = P((q + .5) * TAU / 5, r * .42 * s); dot(c, ax, ay, R * .045 * s, tone(F.pollen), R * .11 * s, (q + .5) * TAU / 5) }
    for (let q = 0; q < 5; q++) { const [ax, ay] = P(q * TAU / 5, r * .15 * s); dot(c, ax, ay, R * .05 * s, tone(F.cream), R * .1 * s, q * TAU / 5) }
    for (let q = 0; q < 5; q++) {
      const a = q * TAU / 5, [x0, y0] = P(a - TAU / 10, r), [x1, y1] = P(a + TAU / 10, r), [tx, ty] = P(a, rho), m = lerp(r, rho, .5), [m0x, m0y] = P(a - .47, m * 1.06), [m1x, m1y] = P(a + .47, m * 1.06), [bx, by] = P(a, r * lerp(.8, .55, tip))
      c.fillStyle = la; c.beginPath(); c.moveTo(bx, by); c.lineTo(x0, y0); c.quadraticCurveTo(m0x, m0y, tx, ty); c.closePath(); c.fill()
      c.fillStyle = lb; c.beginPath(); c.moveTo(bx, by); c.lineTo(x1, y1); c.quadraticCurveTo(m1x, m1y, tx, ty); c.closePath(); c.fill()
      if (R * e.scale > 14) { const w = smooth(seg(tip, .3, .8)); if (w > 0) { c.strokeStyle = tone(F.vein); c.lineWidth = R * .022 * w; c.lineCap = 'round'; for (const m of [-.42, 0, .42]) { const [p, z] = P(a + m * .7, r * .74), [u, v] = P(a + m * .4, lerp(r, rho, (.62 - Math.abs(m) * .5) * w)); c.beginPath(); c.moveTo(p, z); c.lineTo(u, v); c.stroke() } } }
    }
  }, 1, lerp(1, squash, smooth(seg(tip, .2, .9))))
}

export default {
  key: 'platycodon', zh: '桔梗', en: 'balloon flower', place: '中国、朝鲜半岛和日本', local: { text: '도라지', roman: 'doraji', lang: '韩语', code: 'ko' }, flex: .9, height: 82, full: 24,
  leaf: ['Its leaves climb the stem one by one.', '叶子一片接一片，顺着茎往上长。'],
  sentence: 'The buds swell like little balloons before they open.', gloss: '桔梗的花苞先鼓成一只小气球，然后才打开。',
  petal: P[0].mid,
  draw(e, day, r) {
    F = P[formOf(e)]
    const { c, tone, b } = e, t = day / 24
    const stems = limbs(e, r, 24, [[lerp(-4, 5, r()), 74, 0, 7, 13.5], [-15, 57, .16, -12, 11.5], [17, 62, .3, 14, 12.5], [-27, 44, .9, -14, 10.5], [28, 41, 1.6, 10, 10.5], [-7, 50, 2.2, -8, 10.5]], 2)
    const co = out(seg(t, 0, .1)) * (1 - .6 * smooth(seg(t, .4, .7)))
    for (const m of [-1, 1]) place(c, 0, -5 * out(seg(t, 0, .1)), m * lerp(8, 74, smooth(seg(t, .02, .13))) * D, () => blade(c, 8.5 * co, 5.4 * co, tone('#A6BD9A'), tone('#93AD8A'), .5, .7))
    stems.slice().reverse().forEach(([a, L, t0, cu, R], ri) => {
      const i = stems.length - 1 - ri, bk = i === 1 || i === 4, g = seg(t, t0 + .02, t0 + .74); if (g <= 0) return
      const s = spine(0, 0, a * D, L * out(g), cu * D, b * lerp(1, .85, i / 4)); stem(c, s, 2, 1, tone(G.stem))
      const n = i ? 5 : 7
      for (let k = 0; k < n; k++) {
        const nd = node(s, lerp(.14, .8, k / (n - 1)), L); if (!nd) continue
        const lg = nd[1], [x, y, q] = at(s, nd[0]), m = k % 2 ? 1 : -1, L2 = lerp(17, 9.5, k / (n - 1)) * out(lg)
        place(c, x, y, q + m * lerp(12, 58, smooth(lg)) * D + e.flutter(i * 9 + k) * .06, () => { blade(c, L2, L2 * .52, tone(bk ? G.back : G.leaf), tone(bk ? G.backB : G.leafB), .42, .2, m * .1); if (e.detail) vein(c, L2, tone('#A8C3B5'), .2, m * .1) })
      }
      const f = seg(t, t0 + .44, t0 + 1), [x, y, q] = at(s, 1)
      // 旁边那只晚一步的苞，常年留着一只气球没开，生长的样子一眼看得出来
      if (i < 3) { const f2 = seg(t, t0 + .62, t0 + 1.3), [bx, by, bq] = at(s, .84); if (f2 > 0) { const m = i % 2 ? 1 : -1, s2 = spine(bx, by, bq + m * 34 * D, 13 * out(f2), m * -22 * D, b * .3); stem(c, s2, 1.1, .8, tone(G.stem)); const [X, Y, Q] = at(s2, 1); star(e, X, Y - 2, Q + m * .2, R * .74, f2 * (i === 0 ? .53 : i === 2 ? 1 : .5)) } }
      if (f > 0) { const nod = (i % 2 ? -1 : 1) * 14 * D; for (let k = 0; k < 5; k++) place(c, x, y + 1, q + (k - 2) * 38 * D, () => blade(c, R * .42 * out(seg(f, 0, .3)), 2.6, tone(G.leafB), null, .4, .2)); star(e, x, y - R * .3, q * .7 + nod, R, f * cap(e, i), .86) }
    })
  },
}
