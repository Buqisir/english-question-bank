import { D, clamp, lerp, seg, smooth, out, back, spine, at, stem, place, blade, vein, mix, node, limbs, cots, fanned, cap, formOf } from '../kit.js'

const G = { leaf: '#86A68C', leafB: '#75967D', back: '#5E8579', backB: '#52776C', stem: '#A5836F', green: '#93A985', stalk: '#C48A7F' }
// 四个真有的花色，每株一种
const P = [{ a: '#E9A3A6', b: '#DA8A90', c: '#D07A84', d: '#BE6673', tip: '#F3C3C1', dome: '#FAEFEA', domeB: '#EFDAD8', line: '#E3BDC0', green: '#B9C293', greenB: '#A6B081' },
  { a: '#D97F88', b: '#C96873', c: '#B75563', d: '#A24453', tip: '#F3C3C1', dome: '#F7E2DE', domeB: '#E9C9C8', line: '#D7A2A8', green: '#B9C293', greenB: '#A6B081' },
  { a: '#F7EBDD', b: '#EFDCCB', c: '#E6CBBB', d: '#DDB7AA', tip: '#FFFFFF', dome: '#FFFDF6', domeB: '#F0EAE0', line: '#DCCFC4', green: '#C4CDA0', greenB: '#B2BC8E' },
  { a: '#F2C2B4', b: '#E7AC9E', c: '#DA9688', d: '#C88074', tip: '#F3C3C1', dome: '#FDF2E6', domeB: '#F0DDCF', line: '#E2BFB0', green: '#B9C293', greenB: '#A6B081' }]
let F = P[0]

// 帝王花：外面一层层尖尖的苞片先合成一只大花苞，再往外翻开，露出中间毛茸茸的白色圆顶。
function head(e, x, y, ang, R, o) {
  const { c, tone } = e; if (o <= .02) return
  const g = out(seg(o, 0, .5)), w = back(seg(o, .42, 1)), red = smooth(seg(o, .15, .5)), z = R * lerp(.2, 1, g)
  const row = (n, spread, k, W, A, B) => fanned(n, (q, i) => place(c, q * z * lerp(.1, .17, w), 0, q * lerp(9, spread, w) * D, () => blade(c, z * k * (1 - lerp(.34, .08, w) * q * q), z * W * lerp(.8, 1, w), tone(mix(F.green, A, red)), tone(mix(F.greenB, B, red)), .5, .16)))
  place(c, x, y, ang, () => {
    row(13, 56, 1.16, .27, F.b, F.c); row(12, 45, 1.08, .27, F.a, F.b)
    const d = seg(o, .5, 1) // 圆顶从里面升上来
    if (d > 0) place(c, 0, -z * .08, 0, () => { const L = z * 1.02 * lerp(.6, 1, out(d)), W = z * .98 * smooth(d * 1.3); blade(c, L, W, tone(F.dome), tone(F.domeB), .42, .7); if (R * e.scale > 16) { c.strokeStyle = tone(F.line); c.lineWidth = z * .014; c.beginPath(); for (let i = -5; i <= 5; i++) { c.moveTo(i * W * .055, -L * .2); c.quadraticCurveTo(i * W * .088, -L * .6, i * W * .03, -L * .95) } c.stroke() } })
    row(11, 62, .74, .29, F.a, F.b); row(9, 72, .55, .28, F.b, F.c); row(7, 84, .36, .26, F.c, F.d)
  })
}

export default {
  key: 'protea', zh: '帝王花', en: 'king protea', place: '南非的国花', flex: .35, height: 88, full: 27,
  leaf: ['Each leaf stands on a thin red stalk.', '每片叶子都站在一根细细的红柄上。'],
  sentence: 'After a wildfire, it grows back from its thick underground stem.', gloss: '山火过后，它会从地下的粗茎再长出来。',
  petal: P[0].a,
  draw(e, day, r) {
    F = P[formOf(e)]
    const { c, tone, b } = e, t = day / 27; cots(e, t, 9, 6.6)
    const S = limbs(e, r, 27, [[1, 58, 0, 4, 25, 1], [-34, 40, .5, 20, 17, 1], [35, 44, 1, -20, 18, .62], [-17, 50, 1.6, -8, 16, 1], [50, 32, 2.2, -28, 15, 1]], 1, 8)
    S.map((q, i) => [q, i]).reverse().forEach(([[a, L, t0, cu, R, max], i]) => {
      const g = seg(t, t0 + .03, t0 + .78); if (g <= 0) return
      const s = spine(0, 0, a * D, L * out(g), cu * D, b * .8); stem(c, s, 3.6, 2.2, tone(mix(G.green, G.stem, smooth(seg(t, .3, 1)))))
      const n = i ? 6 : 9
      for (let k = 0; k < n; k++) {
        const nd = node(s, lerp(.16, .93, k / (n - 1)), L, 28, 12); if (!nd) continue
        const lg = nd[1], [x, y, q] = at(s, nd[0]), m = (k + i) % 2 ? 1 : -1, bk = k % 3 === 1, z = lerp(21, 16, k / (n - 1)) * out(lg) * (i ? .82 : 1)
        place(c, x, y, q + m * lerp(12, 58, smooth(lg)) * D + e.flutter(i * 9 + k) * .03, () => { stem(c, spine(0, 0, 0, z * .3, 0, 0, 2), 1, .8, tone(G.stalk)); c.translate(0, -z * .24); blade(c, z, z * .56, tone(bk ? G.back : G.leaf), tone(bk ? G.backB : G.leafB), .56, .85); if (e.detail) vein(c, z, tone('#A9C2A6'), .25) })
      }
      const f = seg(t, t0 + .4, t0 + 1.02) * max * cap(e, i), [x, y, q] = at(s, 1); head(e, x, y + 1, q, R, f)
    })
  },
}
