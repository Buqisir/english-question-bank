// 补测 B1：做法 1 在缩放显示下，分页和 PDF 还一致吗。用法：node bench/zoom.mjs [n=12]
// 三种缩放：整页 zoom（html 上，量高度的隐藏容器也跟着缩）、只缩纸面容器 #pages 的 zoom、只缩 #pages 的 transform: scale。各 0.8、0.45。
// 每种都打开页面、排好，取每页的段落、块、最后一行、溢出，和不缩放的屏幕、以及 out/pdf/a<n>.json 的 PDF 最后一行比。
import { createRequire } from 'node:module'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
const { chromium } = createRequire(import.meta.url)('playwright')
const [,, N = '12'] = process.argv
mkdirSync('out/zoom', { recursive: true })
const pdf = JSON.parse(readFileSync(`out/pdf/a${N}.json`, 'utf8'))
const norm = (s) => s.replace(/\s+/g, '')
const tail = (x) => norm(x).slice(-10)
const same = (a, b) => !!a && !!b && (tail(a) === tail(b) || norm(b).endsWith(tail(a)) || norm(a).endsWith(tail(b)))
const browser = await chromium.launch()
async function run(label, css) {
  const ctx = await browser.newContext({ viewport: { width: 1470, height: 801 }, deviceScaleFactor: 2 })
  const p = await ctx.newPage()
  if (css) await p.addInitScript((css) => { document.addEventListener('DOMContentLoaded', () => { const s = document.createElement('style'); s.textContent = css; document.head.append(s) }) }, css)
  await p.goto(`http://localhost:5199/a.html?n=${N}`)
  await p.waitForFunction(() => window.spike?.ready === true, null, { timeout: 120000 })
  await p.waitForTimeout(500)
  const sum = await p.evaluate(() => window.spike.summary())
  await p.evaluate(() => document.querySelectorAll('.sheet')[1].scrollIntoView({ block: 'start' }))
  await p.waitForTimeout(150)
  await p.screenshot({ path: `out/zoom/a${N}-${label}.png` })
  await ctx.close()
  return sum
}
const base = await run('none', '')
const modes = [['none', '']]
for (const z of [0.8, 0.45]) {
  modes.push([`html-zoom-${z}`, `html { zoom: ${z} }`])
  modes.push([`pages-zoom-${z}`, `#pages { zoom: ${z} }`])
  modes.push([`pages-scale-${z}`, `#pages { transform: scale(${z}); transform-origin: top center }`])
}
const out = []
for (const [label, css] of modes) {
  const s = label === 'none' ? base : await run(label, css)
  const rows = s.map((pg, i) => ({ page: pg.page, sameBlocksAsUnzoomed: JSON.stringify([pg.pids, pg.blocks]) === JSON.stringify([base[i]?.pids, base[i]?.blocks]), lastLine: pg.lastLine, pdfLast: pdf.rows[i]?.pdfLast, matchesPdf: same(pg.lastLine, pdf.rows[i]?.pdfLast), overflowPx: pg.overflowPx }))
  const rec = { label, pages: s.length, pdfPages: pdf.pdfPages, blockDiffPages: rows.filter((r) => !r.sameBlocksAsUnzoomed).map((r) => r.page), pdfMismatchPages: rows.filter((r) => !r.matchesPdf).map((r) => r.page), overflowPages: rows.filter((r) => r.overflowPx > 0.5).map((r) => [r.page, r.overflowPx]) }
  out.push({ ...rec, rows })
  console.log(JSON.stringify(rec))
}
writeFileSync(`out/zoom/a${N}.json`, JSON.stringify(out, null, 1))
await browser.close()
