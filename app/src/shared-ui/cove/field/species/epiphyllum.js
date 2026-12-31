import { D, TAU, clamp, lerp, seg, smooth, out, back, spine, at, stem, place, blade, dot, mix } from '../kit.js'

const G = { a: '#86AB82', b: '#729A74', back: '#5F8B7C', backB: '#517B6E', young: '#B9CBA0', youngB: '#A6BB90', rib: '#A5C39B' }
const F = { a: '#FFFFFF', b: '#F1F4EF', c: '#E4EAE4', amber: '#E6CDB0', amberB: '#D3B18F', tube: '#BC947C', tubeB: '#A8806B', gold: '#F2D98C', thread: '#FBF6E4' }

// 昙花没有真正的叶子：看着像叶子的，是压扁的茎，边上有一个个浅浅的圆齿。
function pad(e, s, W, bk, yg) {
  const { c, tone } = e, L = s.len; if (L < 1) return
  const n = 40, N = Math.max(3, Math.round(L / 9)), P = []
  for (let i = 0; i <= n; i++) { const u = i / n, [x, y, a] = at(s, u), w = W * .5 * Math.pow(Math.sin(Math.PI * Math.pow(clamp(u * .97 + .03), .8)), .62) * (.84 + .16 * Math.pow(Math.abs(Math.sin(Math.PI * u * N)), .55)) + (1 - u) * .7; P.push([x, y, Math.cos(a) * w, Math.sin(a) * w]) }
  const ca = tone(mix(bk ? G.back : G.a, G.young, yg)), cb = tone(mix(bk ? G.backB : G.b, G.youngB, yg))
  c.fillStyle = ca; c.beginPath(); P.forEach(([x, y, w, h], i) => i ? c.lineTo(x - w, y - h) : c.moveTo(x - w, y - h)); for (let i = n; i >= 0; i--) c.lineTo(P[i][0] + P[i][2], P[i][1] + P[i][3]); c.fill()
  c.fillStyle = cb; c.beginPath(); P.forEach(([x, y], i) => i ? c.lineTo(x, y) : c.moveTo(x, y)); for (let i = n; i >= 0; i--) c.lineTo(P[i][0] + P[i][2], P[i][1] + P[i][3]); c.fill()
  stem(c, s, 1.1, .3, tone(bk ? G.backB : G.rib))
}

// 一朵：g 是花苞长到多大（0–1），o 是打开多少，limp 是谢了没有。花筒先垂着，要开时抬起头。
function flower(e, x, y, m, R, g, o, limp) {
  const { c } = e, tone = h => mix(e.tone(h), h, .66 * e.night * smooth(o * 2)); if (g < .03) return // 月光底下，白瓣比别的都亮
  const lift = smooth(seg(o, 0, .45)) * (1 - limp * .9), s = spine(x, y, m * lerp(150, 138, lift) * D, R * lerp(.3, 1.02, g), -m * lerp(52, 98, lift) * D + e.b * .4, 0, 14)
  stem(c, s, lerp(.8, 1.7, g), lerp(1, 2.7, g), tone(F.tube)); if (g > .4) stem(c, s, .5, 1.1, tone(F.tubeB))
  const [X, Y, q] = at(s, .985), wide = seg(o, .18, 1), fan = smooth(wide * 1.12), z = R * lerp(.34, .92, g) * lerp(1, 1.08, wide)
  if (e.night * o > .05) for (const k of [1.75, 1.32]) dot(c, X, Y, z * k * smooth(o), `rgba(226,232,226,${(.075 * e.night * o).toFixed(3)})`)
  place(c, X, Y, q, () => {
    const ring = (n, off, k, w0, w1, A, B, sp, turn = 1) => { for (let i = n - 1; i >= 0; i--) { const j = (i % 2 ? 1 : -1) * Math.ceil(i / 2), a = (j + off) * TAU / n * fan * turn, L = z * k * lerp(1, .86 + .14 * Math.cos(a), fan) * (1 - limp * .16); place(c, 0, 0, a + limp * j * .03, () => blade(c, L, z * lerp(w0, w1, wide), tone(A), B && tone(B), .6, sp)) } }
    if (wide > 0) { // 外面一圈细长的琥珀色，往里三圈白瓣，一圈比一圈短，像一只碗
      ring(13, .5, 1.1, .1, .15, F.amber, F.amberB, .2)
      ring(11, 0, 1.02, .16, .32, F.c, F.b, .34)
      ring(10, .5, .9, .17, .34, F.b, F.a, .36)
      ring(8, 0, .68, .16, .34, F.a, F.b, .4)
      const st = smooth(seg(wide, .35, 1)) * (1 - limp)
      if (st > .02) {
        dot(c, 0, 0, z * .17 * st, tone('#EFE9CF'))
        for (let i = 0; i < 22; i++) { const a = (i / 21 - .5) * 250 * D * fan, l = z * (.27 + .17 * ((i * 7) % 5) / 4) * st, sx = Math.sin(a) * l, sy = -Math.cos(a) * l * .92 - z * .03; c.strokeStyle = tone(F.thread); c.lineWidth = z * .014; c.beginPath(); c.moveTo(0, 0); c.quadraticCurveTo(sx * .4, sy * .75, sx, sy); c.stroke(); dot(c, sx, sy, z * .024, tone(F.gold)) }
        place(c, 0, 0, 14 * D, () => { c.strokeStyle = tone(F.a); c.lineWidth = z * .035; c.beginPath(); c.moveTo(0, 0); c.lineTo(0, -z * .5 * st); c.stroke(); for (let i = 0; i < 7; i++) place(c, 0, -z * .5 * st, i * TAU / 7, () => blade(c, z * .1 * st, z * .035, tone(F.a), null, .6, .6)) })
      }
    }
    const shut = 1 - smooth(seg(wide, 0, .4)) // 花苞：白瓣裹在琥珀色的外瓣里，只露出尖
    if (shut > .01) {
      const show = smooth(seg(o, .05, .3)) * .5 + seg(g, .75, 1) * .3
      blade(c, z, z * .34 * shut, tone(mix(F.amber, F.b, show)), tone(mix(F.amberB, F.c, show)), .5, .3)
      for (const j of [-1, 1]) place(c, 0, 0, j * 7 * D, () => blade(c, z * .8, z * .14 * shut, tone(F.amber), tone(F.amberB), .5, .3))
    }
  }, 1, lerp(1, .84, fan))
}

export default {
  key: 'epiphyllum', zh: '昙花', en: 'queen of the night', alias: '月下美人', place: '墨西哥和中美洲', flex: .42, height: 74, full: 21, home: [.62, .84, .62, .8],
  leaf: ['Those are not leaves. They are flat stems.', '那些不是叶子，是压扁的茎。'],
  sentence: 'Each flower opens for just one night.', gloss: '每一朵只开一个晚上。',
  petal: '#F1F4EF', state: n => n ? '今晚开着' : '等天黑才开',
  draw(e, day, r) {
    const { c, tone, b } = e, t = day / 21, k = e.moon || { turn: 0, u: e.night, g: e.night, limp: 0 }
    const S = [[-4, 70, -26, 9.4, .06, 0], [5, 78, 112, 10.4, 0, 0], [-9, 74, -118, 10, .1, 0], [24, 44, 88, 8.8, .2, 0], [-29, 42, -88, 8.6, .26, 0], [16, 72, 36, 8.8, .16, 1], [-19, 68, -40, 8.6, .22, 1], [2, 80, 22, 8.4, .3, 1]]
      .map(([a, L, cu, W, t0, bk]) => ({ a: a + (r() - .5) * 8, L: L * (.92 + r() * .16), cu, W, t0, bk })).map(q => ({ ...q, g: seg(t, q.t0, q.t0 + .62) })).map(q => ({ ...q, s: spine(0, 0, q.a * D, q.L * out(q.g), q.cu * D * lerp(.35, 1, q.g), b * (q.cu > 0 ? 1 : -1) * .5 + b * .5 + e.flutter(q.L | 0) * .02, 22) }))
    for (const i of [7, 6, 5, 4, 3, 0, 2, 1]) { const q = S[i]; if (q.g > 0) pad(e, q.s, q.W * out(seg(q.g, 0, .8)), q.bk, 1 - smooth(seg(q.g, .35, 1))) }
    // 三个花位轮流开：今晚这朵开，昨晚那朵谢掉再从小苞长起，剩下那朵攒着等明晚
    const pos = [[0, .82, 1, 24], [2, .46, -1, 20], [1, .48, 1, 20]], grown = [seg(t, .55, .95), seg(t, .62, 1.05), seg(t, .7, 1.15)]
    for (const i of [2, 1, 0]) {
      const [si, u, m, R] = pos[i], q = S[si]; if (q.g < .7 || grown[i] <= 0) continue
      const p = ((k.turn - i) % 3 + 3) % 3, [x, y] = at(q.s, u)
      let g, o = 0, limp = 0
      if (p === 0) { o = k.u * smooth(seg(grown[i], .85, 1)); g = lerp(.72, 1, k.g); limp = k.limp }
      else if (p === 1) { const a = k.turn > i ? 1 : 0; g = k.g < .5 ? lerp(a ? 1 : .2, 0, smooth(k.g * 2)) : lerp(0, .3, smooth(k.g * 2 - 1)); limp = k.g < .5 && a ? 1 : 0 }
      else g = lerp(.3, .72, k.g)
      flower(e, x, y, m, R, g * smooth(grown[i]), o, limp)
    }
  },
}
