// 补测 A：pagination-plus 的页面正确性（压在空隙里的字、构件被空隙穿过、每页概要），并截每个页界（dpr 2）
import { createRequire } from 'node:module'
import { mkdirSync, writeFileSync } from 'node:fs'
const { chromium } = createRequire(import.meta.url)('playwright')
const [,, n = '12'] = process.argv
const dir = `out/e-probe/e${n}${process.env.Q ? 'bfc' : ''}`; mkdirSync(dir, { recursive: true })
const b = await chromium.launch()
const ctx = await b.newContext({ viewport: { width: 1470, height: 801 }, deviceScaleFactor: 2 })
const p = await ctx.newPage()
const errs = []; p.on('pageerror', (e) => errs.push(String(e)))
await p.goto(`http://localhost:5199/e.html?n=${n}${process.env.Q || ''}`)
await p.waitForFunction(() => window.spike?.ready === true, null, { timeout: 120000 })
await p.waitForTimeout(500)
const r = await p.evaluate(() => ({ pages: spike.pageCount(), gaps: spike.charsInGaps(), widgets: spike.widgetsAcrossGap(), summary: spike.summary(), rects: spike.pageRects().map((x) => ({ h: Math.round(x.bottom - x.top), gap: Math.round(x.gapBottom - x.gapTop) })) }))
const nb = r.pages
for (let k = 1; k < nb; k += 1) {
  const y = await p.evaluate((k) => { const pr = spike.pageRects()[k - 1]; return pr.gapTop + window.scrollY }, k)
  await p.evaluate((y) => window.scrollTo(0, y - 400), y)
  await p.waitForTimeout(80)
  await p.screenshot({ path: `${dir}/boundary-${String(k).padStart(2, '0')}.png` })
}
writeFileSync(`${dir}/probe.json`, JSON.stringify({ ...r, errs }, null, 1))
console.log(JSON.stringify({ n, pages: r.pages, gaps: r.gaps.length, gapSample: r.gaps.slice(0, 6), widgets: r.widgets, rects: r.rects.slice(0, 3), errs }))
await b.close()
