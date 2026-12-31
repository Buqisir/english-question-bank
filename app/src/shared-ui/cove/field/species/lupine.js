import { D, clamp, lerp, seg, smooth, out, back, spine, at, stem, place, blade, vein, dot, mix, extra, formOf } from '../kit.js'

const G = { leaf: '#9DB69B', leafB: '#8CA88C', back: '#6F9490', backB: '#618682', stem: '#86A585', bud: '#BFD0B2', budB: '#A3BA9B', cot: '#A6BD9A', cotB: '#93AD8A' }
// 四个真有的花色，每株一种
const P = [{ light: '#A79FDD', mid: '#8D84CD', dark: '#6660AE', spot: '#DDD8F3', tint: '#C9C3EC' },
  { light: '#E3A9C6', mid: '#D48DB1', dark: '#B0628D', spot: '#F7DDE9', tint: '#EFCADB' },
  { light: '#9DB6E3', mid: '#839FD6', dark: '#5E79B8', spot: '#E2EAF8', tint: '#C6D4EF' },
  { light: '#F3DC93', mid: '#E8CB76', dark: '#CDA650', spot: '#FBF1CF', tint: '#F7E8B8' }]
let F = P[0]

// 掌状叶：一把小伞，几片小叶从一个点散开；unfold 0 是收拢，1 是摊平。
export function palmate(e, x, y, ang, size, unfold, n, backLeaf, squash = .8) {
  const { c, tone } = e, f = smooth(unfold); if (size < .4) return
  const a = tone(backLeaf ? G.back : G.leaf), b = tone(backLeaf ? G.backB : G.leafB)
  place(c, x, y, ang, () => {
    c.scale(1, lerp(1, squash, f))
    for (let j = 0; j < n; j++) {
      const k = j - (n - 1) / 2, spread = lerp(7, 300 / n, f) * D
      const L = size * lerp(.62, 1, f) * (1 - Math.abs(k) / n * .34)
      place(c, 0, 0, k * spread, () => { blade(c, L, L * lerp(.2, .33, f), a, b, .62, .42); if (e.detail) vein(c, L, tone(backLeaf ? '#87A9A5' : '#B4C8B0'), .16) })
    }
  })
}

// 一朵小花：o 从 0（闭着的绿苞）到 1（全开）。side ±1 是左右，0 是正面朝你。
function floret(e, x, y, ang, side, s, o) {
  const { c, tone } = e; if (s < .3) return
  const open = smooth(seg(o, .25, 1)), tint = smooth(seg(o, 0, .45))
  const lean = side * lerp(26, 68, open) * D
  place(c, x, y, ang + lean, () => {
    if (open < .98) {
      const L = s * lerp(.78, .9, tint) * (1 - open * .5)
      blade(c, L, L * .56, tone(mix(G.bud, F.light, tint)), tone(mix(G.budB, F.mid, tint)), .5, .35)
    }
    if (open > .02) {
      const k = back(open), m = side < 0 ? -1 : 1
      c.scale(m * k, k)
      if (side === 0) {
        place(c, 0, -s * .12, -30 * D, () => blade(c, s * .78, s * .62, tone(F.light), null, .62, .75))
        place(c, 0, -s * .12, 30 * D, () => blade(c, s * .78, s * .62, tone(F.mid), null, .62, .75))
        dot(c, 0, -s * .34, s * .1, tone(F.spot), s * .17)
        dot(c, 0, -s * .02, s * .3, tone(F.dark), s * .23)
      } else {
        // 远一点的旗瓣、近的旗瓣、浅斑、深色翼瓣
        place(c, 0, 0, -34 * D, () => blade(c, s * .96, s * .56, tone(F.mid), null, .6, .7))
        place(c, s * .03, 0, -4 * D, () => blade(c, s * 1.04, s * .64, tone(F.light), null, .62, .72))
        place(c, s * .02, 0, 42 * D, () => blade(c, s * .92, s * .54, tone(F.dark), null, .56, .7))
        place(c, s * .24, -s * .38, 16 * D, () => dot(c, 0, 0, s * .06, tone(F.spot), s * .13))
      }
    }
  })
}

function spike(e, s, from, N, size, gr, open) {
  // 从下往上画：上面一层压住下面一层的旗瓣尖，深色翼瓣才露得出来
  for (let i = 0; i < N; i++) {
    const q = i / (N - 1), [x, y, a] = at(s, lerp(from, .99, Math.pow(q, .86)))
    const sz = size * (1 - .7 * Math.pow(q, 1.1)) * out(gr * 1.5 - q * .5) * clamp(s.len * (1 - from) / (size * N * .4), .55, 1)
    const o = clamp((open * 1.15 - q) * 4), flip = i % 2 ? 1 : -1, off = sz * .25
    floret(e, x, y - off, a, -flip, sz * .92, o)
    floret(e, x, y + off, a, flip, sz, o)
    if (o < .5) floret(e, x, y, a, 0, sz * .7, o)
  }
}

export default {
  key: 'lupine', zh: '鲁冰花', alias: '羽扇豆', en: 'lupine', place: '美国加州海岸', local: null, flex: 1, height: 100, full: 21,
  leaf: ['Its leaves open like little umbrellas.', '叶子像一把撑开的小伞。'],
  sentence: 'A lupine opens from the bottom of the spike to the top.', gloss: '鲁冰花从花穗最下面开起，一直开到顶。',
  petal: P[0].mid,
  draw(e, day, r) {
    F = P[formOf(e)]
    const { c, tone, b } = e, t = day / 21
    const leaves = [[-44, 25, .10, 12.5, 0], [40, 28, .15, 13.5, 0], [-26, 39, .22, 13, 1], [34, 41, .29, 13.5, 1], [-62, 31, .37, 14.5, 0], [60, 33, .45, 14, 1], [-38, 47, .85, 13, 0], [46, 45, 1.2, 13, 0]].map(([a, L, ...z], i) => [a + (r() - .5) * (13), L * (.86 + r() * .26), ...z])
    const lean = (lerp(-3, 5, r()) + [0, -7, 11, 0][formOf(e)]) * D
    const fm = formOf(e), H = [98, 78, 92, 108][fm] * lerp(.9, 1.08, r()) * out(seg(t, .3, 1.02)), main = spine(0, 0, lean, H, 6 * D, b)
    const sides = [[-13, 66, .74, 1.35, .40, -9], [15, 55, 1.1, 2.1, .44, 13], [-23, 48, 1.9, 3.1, .46, -8], [27, 44, 2.6, 3.8, .47, 9]].map(([a, L, t, t1, from, cu], k) => [a, L, fm === 1 && !k ? .12 : extra(e, k, 21, t), (fm === 1 && !k ? .12 : extra(e, k, 21, t)) + (t1 - t) * .9, from, cu]).map(([a, L, t0, t1, from, cu]) => ({ s: spine(0, 0, (a + (r() - .5) * 9) * D, (.8 + r() * .36) * L * out(seg(t, t0, t1)), cu * D, b * .85), g: seg(t, t0 + .06, t1), from }))
    const leafAt = ([a, L, t0, size, bk], i) => {
      const g = seg(t, t0, t0 + .34); if (g <= 0) return
      const s = spine(0, 0, a * D * .62, L * out(g), a * D * .5, b * .6 + e.flutter(i) * .03)
      stem(c, s, 1.5, .8, tone(bk ? G.back : G.stem))
      const [x, y, q] = at(s, 1); palmate(e, x, y, q * .55 + e.flutter(i) * .06, size * out(g), seg(g, .3, 1), 8, bk, i % 3 ? .82 : .7)
    }
    leaves.forEach((l, i) => l[4] && leafAt(l, i))
    // 子叶：最先出土的两片厚叶，后来被真叶盖住
    const co = out(seg(t, 0, .1)), gone = 1 - .45 * smooth(seg(t, .4, .7))
    if (co > 0) { const s = spine(0, 0, 2 * D, 9 * out(seg(t, 0, .12)), 0, b * .3); stem(c, s, 1.7, 1.4, tone(G.stem)); const [x, y] = at(s, 1); for (const m of [-1, 1]) place(c, x, y, m * lerp(8, 72, smooth(seg(t, .02, .12))) * D, () => blade(c, 10.5 * co * gone, 6 * co * gone, tone(G.cot), tone(G.cotB), .55, .7)) }
    sides.forEach(({ s, g, from }) => { if (g <= 0) return; stem(c, s, 1.9, .9, tone(G.stem)); spike(e, s, from, 8, 7, g, seg(g, .3, 1) * .9) })
    if (H > 1) {
      stem(c, main, 2.7, 1, tone(G.stem))
      ;[[.24, -1, .46, 11], [.35, 1, .54, 10]].forEach(([u, m, t0, size], i) => { const g = seg(t, t0, t0 + .3); if (g <= 0) return; const [x, y, a] = at(main, u), s = spine(x, y, a + m * 42 * D, 15 * out(g), m * 26 * D, b * .3); stem(c, s, 1.1, .7, tone(G.stem)); const [X, Y, q] = at(s, 1); palmate(e, X, Y, q + e.flutter(i + 20) * .06, size * out(g), seg(g, .3, 1), 7, i === 0) })
      spike(e, main, .4, 13, 9.2, seg(t, .24, .66), seg(t, .52, 1) * lerp(.8, .93, seg(t, 1, 2)))
    }
    leaves.forEach((l, i) => l[4] || leafAt(l, i))
  },
}
