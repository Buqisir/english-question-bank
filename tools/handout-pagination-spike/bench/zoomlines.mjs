// 补测 B1 补充：缩放下每一段在纸面上折成几行、每行最后一个字，和不缩放逐行比（不只比每页最后一行）
import { createRequire } from 'node:module'
const { chromium } = createRequire(import.meta.url)('playwright')
const [,, N = '12'] = process.argv
const browser = await chromium.launch()
async function lines(css) {
  const ctx = await browser.newContext({ viewport: { width: 1470, height: 801 }, deviceScaleFactor: 2 })
  const p = await ctx.newPage()
  if (css) await p.addInitScript((css) => { document.addEventListener('DOMContentLoaded', () => { const s = document.createElement('style'); s.textContent = css; document.head.append(s) }) }, css)
  await p.goto(`http://localhost:5199/a.html?n=${N}`); await p.waitForFunction(() => window.spike?.ready === true); await p.waitForTimeout(400)
  const r = await p.evaluate(() => [...document.querySelectorAll('#pages .sheet p')].map((el) => { const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT); const rg = document.createRange(); const ends = []; let lastY = null, lastCh = ''
    for (let n = w.nextNode(); n; n = w.nextNode()) for (let i = 0; i < n.length; i++) { rg.setStart(n, i); rg.setEnd(n, i + 1); const q = rg.getClientRects()[0]; if (!q || !q.width) continue; const y = Math.round(q.top); if (lastY !== null && Math.abs(y - lastY) > 2) ends.push(lastCh); lastY = y; lastCh = n.data[i] } ends.push(lastCh); return ends.join('') }))
  await ctx.close(); return r
}
const base = await lines('')
for (const css of ['#pages { zoom: 0.8 }', '#pages { zoom: 0.45 }', '#pages { transform: scale(0.8) }', '#pages { transform: scale(0.45) }']) {
  const z = await lines(css)
  const diff = z.map((s, i) => s === base[i] ? null : i).filter((x) => x !== null)
  if (diff.length) console.log(diff.slice(0, 7).map((i) => base[i] + "  →  " + z[i]).join("\n"))
  console.log(JSON.stringify({ css, fragments: z.length, baseFragments: base.length, totalLines: z.join('').length, baseLines: base.join('').length, diffFragments: diff.length }))
}
await browser.close()
