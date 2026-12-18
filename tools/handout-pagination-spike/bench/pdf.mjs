// 第 4 项：屏幕和 PDF 逐页是否一致。用法：node bench/pdf.mjs <a,b,c> <4,12,20>
// 屏幕：1470×801、dpr 2 打开，取每页的段落 pid、块 id、最后一行字。
// PDF：另开一个「服务端」上下文（1280×800、dpr 1，模拟服务器上的无头 Chromium），同一个页面重新排一遍再 page.pdf；
// 用 pdftotext 逐页取最后一行（去掉页码行），和屏幕比。
import { createRequire } from 'node:module'
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
const { chromium } = createRequire(import.meta.url)('playwright')
const [,, AP = 'a,b,c', NS = '4,12,20'] = process.argv
mkdirSync('out/pdf', { recursive: true })
const PRINT_CSS = `
@page { size: A4; margin: 0; }
@media print {
  html, body { background: #fff !important; }
  #hud, #edpane { display: none !important; }
  #preview { height: auto !important; overflow: visible !important; }
  #ed, #pages { padding: 0 !important; }
  #ed [data-page] { margin: 0 !important; border-color: transparent !important; break-after: page; }
  #ed [data-page-body] { border-color: transparent !important; }
}`
// 补测 A（e = pagination-plus）：扩展没有打印样式。空隙块 = 页脚边距 76 + 页间空隙 42 + 页眉边距 68 + 行内盒的一行行高 24.5，
// 屏幕上页距 1190 px，不是 A4 的 1122.5 px。打印时去掉页间空隙和那一行行高，页距正好 = 18 mm + 259 mm + 20 mm
const PRINT_CSS_E = `@media print {
  #pages .rm-pagination-gap { display: none !important; }
  #pages .breaker { font-size: 0 !important; line-height: 0 !important; }
  #ed { display: block !important; }
  #ed .ProseMirror { margin: 0 auto !important; }
}`
const norm = (s) => s.replace(/\s+/g, '')
const browser = await chromium.launch()
async function load(ap, n, opts) {
  const ctx = await browser.newContext(opts)
  const p = await ctx.newPage()
  await p.goto(`http://localhost:5199/${ap}.html?n=${n}`)
  await p.waitForFunction(() => window.spike?.ready === true, null, { timeout: 180000 })
  await p.waitForTimeout(500)
  return { ctx, p }
}
const results = []
for (const ap of AP.split(',')) for (const n of NS.split(',')) {
  const s = await load(ap, n, { viewport: { width: 1470, height: 801 }, deviceScaleFactor: 2 })
  const screen = await s.p.evaluate(() => window.spike.summary())
  await s.ctx.close()
  const v = await load(ap, n, { viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 })
  const server = await v.p.evaluate(() => window.spike.summary())
  await v.p.addStyleTag({ content: PRINT_CSS + (ap === 'e' ? PRINT_CSS_E : '') })
  const file = `out/pdf/${ap}${n}.pdf`
  await v.p.pdf({ path: file, preferCSSPageSize: true, printBackground: true })
  await v.ctx.close()
  const pdfPages = Number(/Pages:\s+(\d+)/.exec(execFileSync('pdfinfo', [file]).toString())[1])
  const rows = []
  for (let i = 1; i <= Math.max(pdfPages, screen.length); i += 1) {
    let last = ''
    if (i <= pdfPages) {
      const txt = execFileSync('pdftotext', ['-f', String(i), '-l', String(i), file, '-']).toString()
      const lines = txt.split('\n').map((l) => l.trim()).filter((l) => l && !/^\d+$/.test(l))
      last = lines[lines.length - 1] || ''
    }
    const sc = screen[i - 1]
    const tail = (x) => norm(x).slice(-10)
    rows.push({ page: i, screenLast: sc?.lastLine ?? '(无此页)', pdfLast: last, same: !!sc && last !== '' && (tail(sc.lastLine) === tail(last) || norm(last).endsWith(tail(sc.lastLine)) || norm(sc.lastLine).endsWith(tail(last))), sameBlocksAsServerLayout: !!sc && JSON.stringify(sc.pids) === JSON.stringify(server[i - 1]?.pids), overflowPx: sc?.overflowPx })
  }
  const rec = { ap, n: Number(n), screenPages: screen.length, serverLayoutPages: server.length, pdfPages, mismatchedPages: rows.filter((r) => !r.same).map((r) => r.page), layoutDiffPages: rows.filter((r) => !r.sameBlocksAsServerLayout).map((r) => r.page), overflowPages: rows.filter((r) => r.overflowPx > 1).map((r) => [r.page, r.overflowPx]), rows }
  results.push(rec)
  console.log(JSON.stringify({ ...rec, rows: undefined }))
  writeFileSync(`out/pdf/${ap}${n}.json`, JSON.stringify(rec, null, 2))
}
await browser.close()
