// 补测 B2：做法 1 在 WebKit 里排（屏幕），和 Chromium 服务端 PDF（out/pdf/a<n>.json）逐页比最后一行，并逐段比折行
import { createRequire } from 'node:module'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
const { webkit, chromium } = createRequire(import.meta.url)('playwright')
const [,, N = '12'] = process.argv
mkdirSync('out/webkit', { recursive: true })
const pdf = JSON.parse(readFileSync(`out/pdf/a${N}.json`, 'utf8'))
const norm = (s) => s.replace(/\s+/g, '')
const tail = (x) => norm(x).slice(-10)
const same = (a, b) => !!a && !!b && (tail(a) === tail(b) || norm(b).endsWith(tail(a)) || norm(a).endsWith(tail(b)))
const LINES = () => [...document.querySelectorAll('#pages .sheet p')].map((el) => { const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT); const rg = document.createRange(); const ends = []; let lastY = null, lastCh = ''
  for (let n = w.nextNode(); n; n = w.nextNode()) for (let i = 0; i < n.length; i++) { rg.setStart(n, i); rg.setEnd(n, i + 1); const q = rg.getClientRects()[0]; if (!q || !q.width) continue; const y = Math.round(q.top); if (lastY !== null && Math.abs(y - lastY) > 2) ends.push(lastCh); lastY = y; lastCh = n.data[i] } ends.push(lastCh); return el.dataset.pid + ':' + ends.join('') })
async function load(engine) {
  const b = await engine.launch()
  const p = await (await b.newContext({ viewport: { width: 1470, height: 801 }, deviceScaleFactor: 2 })).newPage()
  const errs = []; p.on('pageerror', (e) => errs.push(String(e)))
  await p.goto(`http://localhost:5199/a.html?n=${N}`); await p.waitForFunction(() => window.spike?.ready === true, null, { timeout: 120000 }); await p.waitForTimeout(600)
  const r = { sum: await p.evaluate(() => window.spike.summary()), lines: await p.evaluate(LINES), errs, ua: await p.evaluate(() => navigator.userAgent) }
  for (const k of [1, 2]) { await p.evaluate((k) => document.querySelectorAll('.sheet')[k].scrollIntoView({ block: 'end' }), k); await p.waitForTimeout(150); await p.screenshot({ path: `out/webkit/a${N}-${engine.name()}-p${k + 1}-end.png` }) }
  await b.close(); return r
}
const wk = await load(webkit), cr = await load(chromium)
const rows = wk.sum.map((pg, i) => ({ page: pg.page, wkLast: pg.lastLine, pdfLast: pdf.rows[i]?.pdfLast, matchesPdf: same(pg.lastLine, pdf.rows[i]?.pdfLast), sameBlocksAsChromium: JSON.stringify([pg.pids, pg.blocks]) === JSON.stringify([cr.sum[i]?.pids, cr.sum[i]?.blocks]),
  wk: [pg.pids, pg.blocks], cr: [cr.sum[i]?.pids, cr.sum[i]?.blocks], overflowPx: pg.overflowPx }))
// 按段号合并（跨页拆开的段落有两个片段），再逐段比每行最后一个字
const byPid = (ls) => { const m = new Map(); for (const s of ls) { const [pid, e] = [s.slice(0, s.indexOf(':')), s.slice(s.indexOf(':') + 1)]; m.set(pid, (m.get(pid) || '') + e) } return m }
const wm = byPid(wk.lines), cm = byPid(cr.lines)
const lineDiff = [...wm].filter(([pid, e]) => cm.get(pid) !== e).map(([pid, e]) => `${pid}: webkit ${e} / chromium ${cm.get(pid)}`)
const rec = { n: Number(N), webkitPages: wk.sum.length, chromiumPages: cr.sum.length, pdfPages: pdf.pdfPages, pdfMismatchPages: rows.filter((r) => !r.matchesPdf).map((r) => r.page), blockDiffPages: rows.filter((r) => !r.sameBlocksAsChromium).map((r) => r.page), overflowPages: rows.filter((r) => r.overflowPx > 0.5).map((r) => [r.page, r.overflowPx]), paragraphsWithDifferentLineBreaks: lineDiff.length, paragraphs: wm.size, webkitFragments: wk.lines.length, chromiumFragments: cr.lines.length, wkErrors: wk.errs, ua: wk.ua }
console.log(JSON.stringify(rec)); console.log(lineDiff.slice(0, 5).join('\n'))
writeFileSync(`out/webkit/a${N}.json`, JSON.stringify({ ...rec, rows, lineDiff }, null, 1))
