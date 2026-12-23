import { D, clamp, lerp, seg, smooth, out, spine, at, stem, place, blade, vein, mix, node, limbs, cap, formOf, cots, ball } from '../kit.js'

const G = { leaf: '#7BA07F', leafB: '#6A9070', back: '#58826F', backB: '#4C7563', young: '#B3C28F', youngB: '#A1B180', stem: '#9A8468' }
const P = [{ pal: ['#EE8A78', '#E27465'], fill: '#CC6256', eye: '#F6D9A8' }, { pal: ['#F3C274', '#E8B05E'], fill: '#D39A4C', eye: '#FBEBC4' }, { pal: ['#F0AEBB', '#E498A8'], fill: '#CF8294', eye: '#FBE3DF' }, { pal: ['#E9A06C', '#DD8C57'], fill: '#C67747', eye: '#F8DDB0' }]

export default {
  key: 'ixora', zh: '龙船花', en: 'ixora', place: '中国东南部、中南半岛和菲律宾', local: { text: 'ดอกเข็ม', roman: 'dok khem', lang: '泰语', code: 'th' }, flex: .5, height: 70, full: 22,
  leaf: ['Its shiny leaves grow in pairs.', '叶子亮亮的，两两相对。'],
  sentence: 'Thai students offer ixora to their teachers on Wai Khru Day.', gloss: '泰国学生在拜师日给老师献上龙船花。',
  petal: P[0].pal[0],
  draw(e, day, r) {
    const { c, tone, b } = e, t = day / 22, F = P[formOf(e)]; cots(e, t, 8, 5.6, 4)
    const S = limbs(e, r, 22, [[0, 58, 0, 4, 14], [-27, 48, .16, -14, 11.5], [30, 47, .3, 16, 11.5], [-48, 36, .9, -12, 10], [50, 38, 1.5, 12, 10], [-13, 54, 2.1, -8, 10.5], [16, 55, 2.7, 10, 10.5]], 3, 9)
    S.map((q, i) => [q, i]).reverse().forEach(([[a, L, t0, cu, R], i]) => {
      const g = seg(t, t0 + .03, t0 + .72); if (g <= 0) return
      const s = spine(0, 0, a * D, L * out(g), cu * D, b); stem(c, s, 2.6, 1.2, tone(G.stem)); const n = i ? 3 : 4, bk = i > 2
      for (let k = 0; k < n; k++) for (const m of [-1, 1]) {
        const nd = node(s, lerp(i > 2 ? .44 : .26, .94, k / (n - 1)), L, 26, 10); if (!nd) continue
        const lg = nd[1], [x, y, q] = at(s, nd[0]), z = lerp(20, 15, k / (n - 1)) * out(lg), yg = 1 - smooth(seg(t, t0 + .5, t0 + 1.1))
        place(c, x, y, q + m * lerp(10, 64, smooth(lg)) * D + e.flutter(i * 8 + k) * .04, () => { blade(c, z, z * .5, tone(mix(bk ? G.back : G.leaf, G.young, yg * .7)), tone(mix(bk ? G.backB : G.leafB, G.youngB, yg * .7)), .5, .28, m * .07); if (e.detail) vein(c, z, tone('#9CBB98'), .22, m * .07) })
      }
      const [x, y, q] = at(s, 1); ball(e, x, y - R * .3, q * .7, R, seg(t, t0 + .42, t0 + 1.02) * cap(e, i), { n: 38, p: 4, w: .5, tip: .55, r: .31, pal: F.pal, bud: '#B9C48E', eye: F.eye, sq: .72, fill: F.fill })
    })
  },
}
