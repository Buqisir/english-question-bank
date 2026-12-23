import { D, clamp, lerp, seg, smooth, out, spine, at, stem, place, vein, mix, node, limbs, cap, formOf, cots, ball } from '../kit.js'

const G = { leaf: '#86AD7E', leafB: '#759D6E', back: '#5D8871', backB: '#507A64', young: '#B7CB94', youngB: '#A5BA83', stem: '#9A8C70' }
// 蓝还是粉，看这株脚下的土偏酸还是偏碱
const P = [{ pal: ['#A9B9EC', '#93A6E2', '#BECAF2'], fill: '#7688C9', eye: '#EEF0D8' }, { pal: ['#F0B7CB', '#E5A2BB', '#F7CCDA'], fill: '#CC859F', eye: '#F6F0D8' }, { pal: ['#C6B0E4', '#B49BD7', '#D6C5EE'], fill: '#957BBC', eye: '#F2EFD8' }, { pal: ['#A5D0DE', '#8FC0D1', '#BDDFE8'], fill: '#6FA4B8', eye: '#F0F2DC' }]

function broad(c, z, A, B) { // 边上带一圈小齿的宽叶
  for (const [m, col] of [[-1, A], [1, B]]) { c.fillStyle = col; c.beginPath(); c.moveTo(0, 0); for (let i = 1; i <= 9; i++) { const u = i / 9, w = z * .4 * Math.pow(Math.sin(Math.PI * Math.pow(u, .82)), .75); c.lineTo(m * w * .93, -z * (u - .03)); if (i < 9) c.lineTo(m * (w + z * .022), -z * (u + .015)) } c.lineTo(0, -z); c.closePath(); c.fill() }
}

export default {
  key: 'hydrangea', zh: '绣球', en: 'hydrangea', place: '日本', local: { text: 'あじさい', roman: 'ajisai', lang: '日语', code: 'ja' }, flex: .45, height: 80, full: 25,
  leaf: ['Its wide leaves have saw-like edges.', '叶子宽宽的，边上像锯齿。'],
  sentence: 'The soil can change its flowers from pink to blue.', gloss: '土偏碱时绣球开粉花，偏酸时开蓝花。',
  petal: P[0].pal[0],
  draw(e, day, r) {
    const { c, tone, b } = e, t = day / 25, F = P[formOf(e)]; cots(e, t, 9, 7, 4)
    const S = limbs(e, r, 25, [[0, 58, 0, 4, 21], [-31, 46, .2, -14, 16.5], [33, 44, .42, 16, 16], [-52, 34, 1, -8, 13.5], [53, 35, 1.6, 8, 13.5], [-15, 56, 2.2, -8, 15]], 3, 8)
    S.map((q, i) => [q, i]).reverse().forEach(([[a, L, t0, cu, R], i]) => {
      const g = seg(t, t0 + .03, t0 + .74); if (g <= 0) return
      const s = spine(0, 0, a * D, L * out(g), cu * D, b); stem(c, s, 2.8, 1.5, tone(G.stem)); const n = 3, bk = i > 2
      for (let k = 0; k < n; k++) for (const m of [-1, 1]) {
        const nd = node(s, [i > 2 ? .5 : .32, i > 2 ? .72 : .62, .92][k], L, 28, 11); if (!nd) continue
        const lg = nd[1], [x, y, q] = at(s, nd[0]), z = [25, 24, 19][k] * out(lg) * (i ? .84 : 1), yg = 1 - smooth(seg(t, t0 + .45, t0 + 1)), dk = bk || (k + (m > 0 ? 1 : 0)) % 3 === 0
        place(c, x, y, q + m * lerp(10, 70, smooth(lg)) * D + e.flutter(i * 8 + k) * .03, () => { stem(c, spine(0, 0, 0, z * .16, 0, 0, 2), 1, .8, tone(G.stem)); c.translate(0, -z * .13); broad(c, z, tone(mix(dk ? G.back : G.leaf, G.young, yg * .7)), tone(mix(dk ? G.backB : G.leafB, G.youngB, yg * .7))); if (e.detail) vein(c, z, tone('#A6C49A'), .28) })
      }
      const [x, y, q] = at(s, 1); ball(e, x, y - R * .55, q * .8, R, seg(t, t0 + .4, t0 + 1.02) * cap(e, i), { n: 52, p: 4, w: .74, tip: .95, r: .235, pal: F.pal, bud: '#C3D3A0', eye: F.eye, sq: .8, fill: F.fill })
    })
  },
}
