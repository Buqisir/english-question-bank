#!/usr/bin/env node
// 图形标志：侧过来、朝着字看的獭獭头（BRAND.md §3.1，2026-12-23 第 137 条）。
// 形状取自四角度图的侧脸 mascot/turnaround/face-quarter.svg，只把眼睛放大到 1.25 倍、∴ 放大到 1.2 倍，脖子在 y=574 平切。
// 出：logo/mint/mark.svg（彩色）、mark-32.svg/png（普通屏 32×24 小图）、logo/mark-mono.svg（墨色单色），并把前两张放进 app/public/brand/。
// 还出「獭石」的横排、竖排组合（wordmark-2026-11-16/ 下的 lockup-*），字取同目录的字标，不重画。
// 用法：node scripts/brand/mark.mjs
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { ROOT } from './otter-parts.mjs'

const { chromium } = createRequire(import.meta.url)('playwright')
const B = path.join(ROOT, 'design/brand-2026-10-13')
const VB = '20 14 750 562.5' // 4:3，正好是 32×24
const CUT = 576.5
const src = fs.readFileSync(path.join(B, 'mascot/turnaround/face-quarter.svg'), 'utf8').replace(/<\/?svg[^>]*>|<!--[\s\S]*?-->/g, '').replaceAll('q-nc', 'mark-body')
const attr = (tag, name) => Number(tag.match(new RegExp(`\\b${name}="([\\d.]+)"`))?.[1])
const radius = tag => attr(tag, 'rx') || attr(tag, 'r')
const dots = (svg, change) => svg.replace(/<(?:circle|ellipse)[^>]*\/>/g, tag => change(tag, radius(tag) > 13))
const grow = (tag, k) => tag.replace(/\b(rx|ry|r)="([\d.]+)"/g, (_, name, v) => `${name}="${(v * k).toFixed(1)}"`)
const wrap = (body, note) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${VB}">\n<!-- ${note} 由 scripts/brand/mark.mjs 生成，不要手改。 -->\n<title>海獭 · 图形标志</title>\n<defs><clipPath id="mark-cut"><rect x="0" y="0" width="800" height="${CUT}"/></clipPath></defs>\n<g clip-path="url(#mark-cut)">${body}</g>\n</svg>\n`

const colour = dots(src, (tag, eye) => grow(tag, eye ? 1.25 : 1.2))
// 单色：身子一整块墨，脸斑和眼睛挖空，鼻子和 ∴ 是墨。
const holes = []
const knock = colour
  .replace(/<path fill="#F2FAF6" d="([^"]+)"\/>/, (_, d) => { holes.push(`<path fill="#000" d="${d}"/>`); return '' })
  .replace(/<path clip-path="[^"]+" fill="#(?:DDF1E8|4FA189)" d="[^"]+"\/>/g, '')
  .replaceAll('#72BFA4', '#191D18')
const ink = []
const bodyOnly = dots(knock, (tag, eye) => { (eye ? holes : ink).push(eye ? tag.replace('/>', ' fill="#000"/>') : tag.replace('/>', ' fill="#191D18"/>')); return '' })
const nose = bodyOnly.match(/<path fill="#191D18" d="M507[^"]+"\/>/)[0]
holes.push(nose.replace('fill="#191D18"', 'fill="#000" stroke="#000" stroke-width="16" stroke-linejoin="round"')) // 鼻子和头之间留一道缝，不粘成一块
const mono = `<mask id="mark-holes"><rect width="800" height="800" fill="#fff"/>${holes.join('')}</mask><g mask="url(#mark-holes)">${bodyOnly.replace(nose, '')}</g>${nose}${ink.join('')}`

// 普通屏 32×24：一格 23.4375。眼睛、鼻子、∴ 直接落在格子上，远处那半张脸的 ∴ 和眼睛太挤，只留眼睛。
const G = 750 / 32
const px = (x, y, w = 1, h = 1) => `<rect x="${20 + x * G}" y="${14 + y * G}" width="${w * G}" height="${h * G}" fill="#191D18"/>`
const small = dots(src, () => '').replace(/<path fill="#191D18" d="[^"]+"\/>/, '')
  + [px(17, 6, 2, 2), px(26, 5, 1, 2), px(20, 8, 7), px(21, 9, 5), px(22, 10, 3), px(18, 10), px(17, 12), px(19, 12)].join('')

const NOTE = '图形标志（BRAND.md §3.1，第 137 条，Owner 2026-12-23 选「侧过来，朝着字看」）。'
const write = (f, text) => fs.writeFileSync(path.join(ROOT, f), text)
const full = wrap(colour, `${NOTE}24px 高以上用这张；普通屏用 mark-32。`)
write('design/brand-2026-10-13/logo/mint/mark.svg', full)
write('app/public/brand/mark.svg', full)
write('design/brand-2026-10-13/logo/mark-mono.svg', wrap(mono, `${NOTE}墨色单色版，只能印一色的地方用。`))
const tiny = wrap(small, `${NOTE}普通屏 32×24 小图，五官对齐格子，只按原尺寸用。`)
write('design/brand-2026-10-13/logo/mint/mark-32.svg', tiny)

// 组合：字和顶栏一样是 15px 配 24px 高的标志，间距 8px，按这个比例放大。竖排：字宽是标志的 0.8 倍。
const W = 'design/brand-2026-10-13/wordmark-2026-11-16'
const put = (svg, x, y, w, h) => `<svg x="${x}" y="${y.toFixed(1)}" width="${w.toFixed(1)}" height="${h.toFixed(1)}" ${svg.match(/viewBox="[^"]+"/)[0]}>${svg.replace(/^[\s\S]*?<\/title>/, '').replace(/<\/svg>\s*$/, '')}</svg>`
for (const v of ['ink', 'reverse']) {
  const word = fs.readFileSync(path.join(ROOT, W, `svg/wordmark-large-${v}.svg`), 'utf8')
  const [, , ww, wh] = word.match(/viewBox="([^"]+)"/)[1].split(/\s+/).map(Number)
  const H = 562.5
  const lock = (w, h, body, name) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w.toFixed(1)} ${h.toFixed(1)}">\n<!-- 獭石 · ${name}组合（BRAND.md §3.1，第 137 条）。由 scripts/brand/mark.mjs 生成，不要手改。 -->\n<title>獭石 · ${name}组合</title>\n${put(full, 0, 0, 750, H)}\n${body}\n</svg>\n`
  const h = (wh / 1000) * 0.625 * H, w = (ww / 1000) * 0.625 * H, x = 750 + H / 3
  write(`${W}/svg/lockup-h-${v}.svg`, lock(x + w, H, put(word, x, (H - h) / 2, w, h), '横排'))
  const vw = 600, vh = wh * vw / ww, top = H * 1.22
  write(`${W}/svg/lockup-v-${v}.svg`, lock(750, top + vh, put(word, 75, top, vw, vh), '竖排'))
}

const browser = await chromium.launch({ executablePath: fs.existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined })
try {
  const page = await browser.newPage({ viewport: { width: 32, height: 24 } })
  await page.setContent(`<style>*{margin:0}svg{display:block;width:32px;height:24px}</style>${tiny}`)
  const png = await page.screenshot({ omitBackground: true })
  write('design/brand-2026-10-13/logo/mint/mark-32.png', png)
  write('app/public/brand/mark-32.png', png)
  await page.setViewportSize({ width: 71, height: 24 })
  for (const v of ['ink', 'reverse']) {
    const word = fs.readFileSync(path.join(ROOT, W, `png/wordmark-15px-${v}.png`)).toString('base64')
    await page.setContent(`<style>*{margin:0}svg{display:block;width:32px;height:24px}img{position:absolute;left:40px;top:4px}</style>${tiny}<img src="data:image/png;base64,${word}">`)
    write(`${W}/png/lockup-h-15px-${v}.png`, await page.screenshot({ omitBackground: true }))
  }
} finally { await browser.close() }
