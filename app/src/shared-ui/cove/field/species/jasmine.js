import { D, TAU, clamp, lerp, seg, smooth, out, back, spine, at, stem, place, blade, vein, dot, mix, node, limbs, cap, formOf } from '../kit.js'

const G = { leaf: '#6F9A7C', leafB: '#5F8A6E', back: '#557F72', backB: '#4B7266', stem: '#8A9A78', young: '#A8C49A', youngB: '#96B489' }
const F = { a: '#FFFFFF', b: '#E3EBE6', back: '#DAE4DD', backB: '#C6D5CC', bud: '#F4F7EE', budB: '#DCE6D6', eye: '#DCE5B8' }

// 茉莉傍晚开、清早合：open 是这朵花长没长好，e.night 是现在是不是它开的时辰。
function bloom(e, x, y, ang, R, o) {
  const { c, tone } = e; if (o <= .02) return
  const grown = seg(o, 0, .55), wide = seg(o, .5, 1) * lerp(.3, 1, e.night)
  place(c, x, y, ang, () => {
    const L = R * .95 * out(grown)
    const fan = smooth(wide * 1.25), young = seg(grown, .3, .9), k = back(wide), wrap = 1 - smooth(seg(wide, 0, .3)), z = lerp(L, R, fan)
    stem(c, spine(0, 0, 0, L * .4, 0, 0, 3), .9, .9, tone(G.young)); c.translate(0, -L * .3)
    // 瓣片先收成一束，再一起散开成一圈
    if (wide > 0) {
      for (const j of [3, -3, 2, -2, 1, -1, 0]) place(c, 0, 0, (j * TAU / 7 + .45) * fan, () => blade(c, z, z * lerp(.2, .66, wide), tone(j % 2 ? F.back : F.backB), null, .64, .75))
      for (const j of [3, -2, 2, -1, 1, 0]) place(c, 0, 0, j * TAU / 6 * fan, () => blade(c, z * .72, z * lerp(.18, .52, wide), tone(F.a), null, .62, .75))
      if (e.form & 1) for (const j of [2, -1, 1, 0]) place(c, 0, 0, (j + .5) * TAU / 5 * fan, () => blade(c, z * .46, z * lerp(.16, .42, wide), tone(j % 2 ? F.b : F.a), null, .6, .75))
      if (fan > .5 && !(e.form & 1)) for (let j = 0; j < 6; j++) place(c, 0, 0, j * TAU / 6, () => vein(c, z * .5 * seg(fan, .5, 1), tone(F.b), z * .05))
      dot(c, 0, 0, R * .1 * k, tone(F.eye))
    }
    if (wrap > 0) blade(c, L, L * .62 * wrap, tone(mix(G.young, F.bud, young)), tone(mix(G.youngB, F.budB, young)), .55, .7)
  }, 1, .9)
}

export default {
  key: 'jasmine', zh: '茉莉', en: 'jasmine', place: '菲律宾的国花，印尼的国花之一', local: { text: 'sampaguita', roman: '', lang: '菲律宾语', code: 'fil' }, flex: .75, height: 62, full: 18,
  leaf: ['Its leaves grow in pairs.', '叶子两两相对。'],
  sentence: 'Jasmine flowers open in the evening and close in the morning.', gloss: '茉莉傍晚开花，早晨合上。',
  petal: '#DDE7E2',
  draw(e, day, r) {
    const { c, tone, b } = e, t = day / 18
    const co = out(seg(t, 0, .1)) * (1 - .7 * smooth(seg(t, .4, .7)))
    for (const m of [-1, 1]) place(c, 0, -4 * out(seg(t, 0, .1)), m * lerp(8, 72, smooth(seg(t, .02, .13))) * D, () => blade(c, 8 * co, 5.4 * co, tone('#A6BD9A'), tone('#93AD8A'), .5, .7))
    const S = limbs(e, r, 18, [[lerp(-6, 6, r()), 50, 0, 4], [-30, 47, .14, -24], [32, 45, .22, 26], [-14, 42, .5, -34], [16, 57, .8, 14], [-48, 38, 1.2, -18], [50, 36, 1.7, 20]], 3)
    S.slice().reverse().forEach(([a, L, t0, cu], ri) => {
      const i = S.length - 1 - ri, bk = i === 1 || i > 3, g = seg(t, t0 + .03, t0 + .7); if (g <= 0) return
      const s = spine(0, 0, a * D, L * out(g), cu * D, b); stem(c, s, 1.8, .8, tone(G.stem))
      for (let k = 0; k < 4; k++) for (const m of [-1, 1]) {
        const nd = node(s, lerp(.24, .9, k / 3), L, 26, 10); if (!nd) continue
        const lg = nd[1], [x, y, q] = at(s, nd[0]), z = lerp(14.5, 10.5, k / 3) * out(lg), yg = 1 - smooth(seg(t, t0 + .5, t0 + 1.4)) * 1
        const ca = mix(bk ? G.back : G.leaf, G.young, yg * .7), cb = mix(bk ? G.backB : G.leafB, G.youngB, yg * .7)
        place(c, x, y, q + m * lerp(10, 62, smooth(lg)) * D + e.flutter(i * 8 + k) * .05, () => { blade(c, z, z * .64, tone(ca), tone(cb), .46, .34, m * .06); if (e.detail) vein(c, z, tone('#8FB398'), .2, m * .06) })
      }
      const f = seg(t, t0 + .5, t0 + 1.02), [x, y, q] = at(s, 1)
      if (f > 0) [[-.95, 5.2, .72], [.9, 5.6, .86], [0, 7, 1]].forEach(([w, R, late], k) => { const s2 = spine(x, y, q + w * .9, 4.5 * out(f), 0, 0, 3); stem(c, s2, .8, .7, tone(G.stem)); const [X, Y, Q] = at(s2, 1); bloom(e, X, Y, Q * .8 + w * .3, R * (e.form & 1 ? 1.12 : 1), f * cap(e, i) * ((k === 0 && i % 2) ? .5 : late)) })
    })
  },
}
