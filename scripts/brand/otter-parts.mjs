// 獭獭拼图的公用零件（BUB-583）：读身体、把爪子盖回道具上面、水面、石头、扇贝。
// scenes.mjs（网站的场景图）和 brand-art.mjs（手册、宣传图）都从这里取，画法只有一份。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
export const D = path.join(ROOT, 'design/brand-2026-10-13/mascot/scenes/body-')
// 每张图里剪裁用的编号从头数，重跑出来的文件才不变
let uid = 0
export const resetIds = (n = 0) => { uid = n }
export const C = { mist: '#F2FAF6', pale: '#DDF1E8', mint: '#72BFA4', dark: '#4FA189', ink: '#191D18', slate: '#6E828C', stone: '#8FA3AC', deep: '#4F6570', line: '#C9D6DB' }
export const nums = q => q.match(/-?[\d.]+/g).map(Number)
export function body(id) {
  const file = id.endsWith('.svg') ? id : D + id + '.svg'
  let s = fs.readFileSync(file, 'utf8'); const [w, h] = nums(s.match(/viewBox="([^"]+)"/)[1]).slice(2), k = 'o' + (++uid)
  s = s.trim().replace(/^<svg[^>]*>|<\/svg>$/g, ''); const cid = s.match(/clipPath id="([^"]+)"/)[1]
  s = s.replaceAll(`id="${cid}"`, `id="${k}"`).replaceAll(`url(#${cid})`, `url(#${k})`)
  // 脸斑以外的小白块去掉
  s = s.replace(/(<path fill="#F2FAF6" d=")([^"]+)/, (_, a, d) => { const parts = d.split(/(?=M)/), size = q => { const x = nums(q).filter((_, i) => i % 2 === 0); return Math.max(...x) - Math.min(...x) }, m = Math.max(...parts.map(size)); return a + parts.filter(q => size(q) > m * .3).join('') })
  // 眼睛和胡须点分开：眼睛要会眨
  let eyes = ''; s = s.replace(/<g fill="#191D18">(.*?)<\/g>/, (_, g) => { const keep = []; for (const e of g.match(/<(circle|ellipse)[^>]*>/g) || []) { const n = Object.fromEntries([...e.matchAll(/(cx|cy|rx|ry|r)="([\d.]+)"/g)].map(m => [m[1], +m[2]])), r = Math.max(n.r || 0, n.rx || 0)
    if (r > 7.3 && r < 14) eyes += `<g transform="translate(${n.cx} ${n.cy})"><g class="eye">${e.replace(/cx="[^"]+"/, 'cx="0"').replace(/cy="[^"]+"/, 'cy="0"').replace(/rotate\((-?\d+)[^)]*\)/, 'rotate($1)')}</g></g>`
    else keep.push(n.rx && n.rx < 14 ? `<circle cx="${n.cx}" cy="${n.cy}" r="${((n.rx + n.ry) / 2).toFixed(1)}"/>` : e) } return `<g fill="${C.ink}">${keep.join('')}</g>` })
  const over = s.replace(/<clipPath.*?<\/clipPath>/, '')
  return { s: s + `<g fill="${C.ink}">${eyes}</g>`, over, w, h, k }
}
export const pts = p => p.map(q => q.join(',')).join(' ')
export const front = (b, tag, p) => `<clipPath id="${b.k + tag}"><polygon points="${pts(p)}"/></clipPath><g clip-path="url(#${b.k + tag})">${b.over}</g>`
export const at = (x, y, k, inner) => `<g transform="translate(${x} ${y}) scale(${k})">${inner}</g>`
export const wave = (x0, x1, y, a = 4, n = 80) => { let d = `M${x0} ${y}`; for (let x = x0; x < x1; x += n) d += `q${n / 4} ${-a} ${n / 2} 0t${n / 2} 0`; return d }
export function water(x0, x1, y, h = 28) { const id = 'w' + (++uid), cx = (x0 + x1) / 2, r = (x1 - x0) / 2, dash = 'M' + [60, 190, 250, 400, 500].map((x, i) => `${x0 + x - 80} ${y + (i % 2 ? 17 : 11)}q10-3 ${[20, 34, 26, 38, 22][i] / 2} 0t${[20, 34, 26, 38, 22][i] / 2} 0`).join('M')
  return `<clipPath id="${id}"><path d="M${x0} ${y - 12}H${x1}V${y + 2}C${x1 - r * .12} ${y + h} ${cx + r * .5} ${y + h} ${cx} ${y + h}S${x0 + r * .12} ${y + h} ${x0} ${y + 2}Z"/></clipPath><g clip-path="url(#${id})"><path class="wv" d="${wave(x0 - 160, x1 + 80, y)}V${y + h + 8}H${x0 - 160}Z" fill="${C.pale}"/><path class="wd" d="${dash}" fill="none" stroke="${C.mint}" stroke-width="3" stroke-linecap="round"/></g>` }
export const above = (y, inner) => { const id = 'a' + (++uid); return `<clipPath id="${id}"><rect x="-20" y="-40" width="680" height="${y + 40}"/></clipPath><g clip-path="url(#${id})">${inner}</g>` }
export const stone = `<path d="M-90 8C-90-26-46-48 2-48S90-26 90 6 52 48 0 48-90 38-90 8Z" fill="${C.slate}"/><path d="M-62-14C-46-36-20-42 6-42S60-34 72-14C44-2 22 2-4 2S-46-2-62-14Z" fill="${C.stone}"/>`
export const P2 = (r, a) => `${(r * Math.cos(a)).toFixed(1)} ${(r * Math.sin(a)).toFixed(1)}`
export const A = i => (-172 + 164 * i / 7) * Math.PI / 180
export const fan = (R, bulge = 1.09) => { let d = `M0 0L${P2(R * .93, A(0))}`; for (let i = 0; i < 7; i++) d += `Q${P2(R * bulge * 1.07, (A(i) + A(i + 1)) / 2)} ${P2(R, A(i + 1))}`; return d + 'Z' }
export const ribs = (r0, r1, w0, w1) => Array.from({ length: 7 }, (_, i) => { const m = (A(i) + A(i + 1)) / 2; return `M${P2(r0, m - w0)}L${P2(r1, m - w1)}Q${P2(r1 + 13, m)} ${P2(r1, m + w1)}L${P2(r0, m + w0)}Z` }).join('')
