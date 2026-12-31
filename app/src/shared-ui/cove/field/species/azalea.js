import { D, TAU, clamp, lerp, seg, smooth, out, back, spine, at, stem, place, blade, dot, mix, node, limbs, cap, formOf, cots } from '../kit.js'

const G = { leaf: '#83A97C', leafB: '#72986C', back: '#5D8A72', backB: '#507B65', young: '#B2C68C', stem: '#9B8069', bud: '#B9CB92' }
const P = [{ a: '#F0A0BC', b: '#E58AAA', c: '#D27294', s: '#B14A72' }, { a: '#EC8878', b: '#DE7364', c: '#C75D52', s: '#A2433F' }, { a: '#FBF1F1', b: '#F1DFE3', c: '#E3C9D0', s: '#C98BA0' }, { a: '#D29AD6', b: '#C084C6', c: '#A86CAF', s: '#824A8B' }]
let F = P[0]
function funnel(e, x, y, ang, R, o) { // 杜鹃：苞像毛笔尖，开了是一只浅漏斗，最上面那瓣有一片深色的小点
  const { c, tone } = e; if (o <= .02) return
  const g = out(seg(o, 0, .5)), f = seg(o, .42, 1), fan = smooth(f * 1.15), w = back(f), z = R * lerp(.24, .92, g), col = smooth(seg(o, .15, .42))
  place(c, x, y, ang, () => {
    if (f > 0) for (const j of [2, -2, 1, -1, 0]) place(c, 0, -z * .25 * (1 - fan), j * TAU / 5 * fan, () => blade(c, lerp(z, R, w), R * lerp(.24, .74, smooth(f)), tone(Math.abs(j) === 1 ? F.b : F.a), tone(Math.abs(j) === 1 ? F.c : F.b), .6, .52))
    const q = smooth(seg(f, .3, 1)); if (q > 0) { dot(c, 0, 0, R * .13 * q, tone(F.c)); if (R * e.scale > 10) for (let i = 0; i < 9; i++) dot(c, ((i * 5) % 7 - 3) * R * .05, -R * (.26 + (i % 5) * .08), R * .024 * q, tone(F.s)); c.strokeStyle = tone(F.c); c.lineWidth = R * .035; c.beginPath(); for (let i = -2; i <= 2; i++) { c.moveTo(0, 0); c.quadraticCurveTo(i * R * .1, R * .24 * q, i * R * .15 + R * .1, R * (.5 - Math.abs(i) * .05) * q) } c.stroke(); for (let i = -2; i <= 2; i++) dot(c, i * R * .15 + R * .1, R * (.5 - Math.abs(i) * .05) * q, R * .036 * q, tone(F.s)) }
    if (f < .5) blade(c, z, z * .42 * (1 - f * 2), tone(mix(G.bud, F.a, col)), tone(mix('#A5B980', F.c, col)), .52, .24)
  }, 1, lerp(1, .9, fan))
}

export default {
  key: 'azalea', zh: '杜鹃', alias: '映山红', en: 'azalea', place: '中国南方常见，尼泊尔的国花是它的近亲', flex: .45, height: 74, full: 23,
  leaf: ['Its small leaves crowd at the tips of the branches.', '小小的叶子挤在枝头。'],
  sentence: 'In spring, azaleas can turn a whole hill pink.', gloss: '到了春天，杜鹃能把整面山坡染成粉红。',
  petal: P[0].a,
  draw(e, day, r) {
    F = P[formOf(e)]; const { c, tone, b } = e, t = day / 23; cots(e, t, 7, 5, 4)
    const S = limbs(e, r, 23, [[-3, 58, 0, 6, 12.5], [22, 52, .1, 12, 12], [-26, 50, .2, -14, 11.6], [44, 42, .4, 12, 11], [-47, 40, .52, -12, 11], [9, 60, 1.2, 4, 11.4], [-14, 58, 1.8, -6, 11.2], [32, 56, 2.4, 8, 11], [-36, 54, 3, -8, 11]], 5, 8)
    S.map((q, i) => [q, i]).reverse().forEach(([[a, L, t0, cu, R], i]) => {
      const g = seg(t, t0 + .03, t0 + .74); if (g <= 0) return
      const s = spine(0, 0, a * D, L * out(g), cu * D, b); stem(c, s, 2.8, 1.1, tone(G.stem)); const n = 7, bk = i > 4 || i === 2
      for (let k = 0; k < n; k++) { const nd = node(s, lerp(.42, .97, k / (n - 1)), L, 22, 9); if (!nd) continue; const lg = nd[1], [x, y, q] = at(s, nd[0]), z = lerp(15, 12.5, k / (n - 1)) * out(lg), yg = 1 - smooth(seg(t, t0 + .5, t0 + 1)); for (const m of [-1, 1]) { const dk = bk || (k + (m > 0 ? 1 : 0)) % 3 === 0; place(c, x, y, q + m * (lerp(10, 62, smooth(lg)) + (k % 2) * 14) * D + e.flutter(i * 8 + k) * .05, () => blade(c, z, z * .42, tone(mix(dk ? G.back : G.leaf, G.young, yg * .6)), tone(mix(dk ? G.backB : G.leafB, G.young, yg * .5)), .56, .35)) } }
      const [x, y, q] = at(s, 1); [[-62, .86, .86], [58, .92, .7], [0, 1, 1]].forEach(([w, k, late], j) => { const o = seg(t, t0 + .4 + (1 - late) * .3, t0 + 1.02 + (1 - late) * .3) * cap(e, i) * (j === 0 && i % 2 ? .4 : 1); if (o <= 0) return; const s2 = spine(x, y, q + w * D, j < 2 ? R * .62 * out(o) : 1, 0, 0, 3); stem(c, s2, .9, .7, tone(G.stem)); const [X, Y] = at(s2, 1); funnel(e, X, Y, q * .6 + w * .5 * D, R * k, o) })
    })
  },
}
