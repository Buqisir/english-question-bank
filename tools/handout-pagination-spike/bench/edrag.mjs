// 补测 A：pagination-plus 跨页拖选（第 k 页最后一行中间 → 第 k+1 页第一行第 10 个字），两点都在视口内再拖
import { createRequire } from 'node:module'
const { chromium } = createRequire(import.meta.url)('playwright')
const [,, N = '12', k = '2'] = process.argv
const b = await chromium.launch()
const p = await (await b.newContext({ viewport: { width: 1470, height: 801 }, deviceScaleFactor: 2 })).newPage()
await p.goto(`http://localhost:5199/e.html?n=${N}`); await p.waitForFunction(() => window.spike?.ready === true); await p.waitForTimeout(400)
const pts = await p.evaluate((k) => {
  const pr = spike.pageRects()[k - 1]
  window.scrollTo(0, pr.bottom + scrollY - 400)
  const pick = (kk, first) => { const p2 = spike.pageRects()[kk - 1]; const out = []; const w = document.createTreeWalker(spike.editor.view.dom, NodeFilter.SHOW_TEXT); const rg = document.createRange()
    for (let n = w.nextNode(); n; n = w.nextNode()) { if (n.parentElement.closest('#pages') || !n.parentElement.closest('p')) continue; for (let i = 0; i < n.length; i++) { rg.setStart(n, i); rg.setEnd(n, i + 1); const r = rg.getClientRects()[0]; if (!r || !r.width) continue; const y = (r.top + r.bottom) / 2; if (y > p2.top && y < p2.bottom) out.push({ x: r.left, r: r.right, y, ch: n.data[i] }) } }
    const ty = first ? Math.min(...out.map((c) => c.y)) : Math.max(...out.map((c) => c.y)); const line = out.filter((c) => Math.abs(c.y - ty) < 6).sort((a, b) => a.x - b.x); return first ? line[Math.min(10, line.length - 1)] : line[Math.floor(line.length / 2)] }
  return { a: pick(k, false), b: pick(k + 1, true) }
}, Number(k))
console.log(JSON.stringify(pts), await p.evaluate(() => scrollY))
await p.mouse.move(pts.a.x + 1, pts.a.y); await p.mouse.down(); console.log("after down", await p.evaluate(() => scrollY)); const trace = []
for (let i = 1; i <= 15; i += 1) { const y = pts.a.y + (pts.b.y - pts.a.y) * i / 15, x = pts.a.x + (pts.b.r - pts.a.x) * i / 15; await p.mouse.move(x, y); await p.waitForTimeout(40); trace.push(await p.evaluate(([x, y]) => { const s = spike.editor.state.selection; const inGap = spike.pageRects().some((r) => y > r.bottom && y < r.gapBottom); return { y: Math.round(y), inGap, head: s.head, anchor: s.anchor, scrollY: Math.round(scrollY), headPage: (() => { const c = spike.editor.view.coordsAtPos(s.head); return spike.pageOfY(c.top) })() } }, [x, y])) }
console.log(trace.map((t) => JSON.stringify(t)).join('\n')); await p.waitForTimeout(100); console.log("after move", await p.evaluate(() => scrollY))
await p.screenshot({ path: `out/cross/e${N}/11-drag2-during.png` })
await p.mouse.up(); await p.waitForTimeout(150)
await p.screenshot({ path: `out/cross/e${N}/12-drag2-after.png` })
console.log(JSON.stringify(await p.evaluate(() => { const s = getSelection(); return { text: s.toString().length, sample: s.toString().slice(0, 20) + '…' + s.toString().slice(-12) } })))
await b.close()
