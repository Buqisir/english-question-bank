// 补测 B3：做法 1 同一页里从一个文字块拖选到下一个文字块（中间隔一个构件），看能选到什么。用法：node bench/samepage.mjs [n=12]
import { createRequire } from 'node:module'
import { mkdirSync, writeFileSync } from 'node:fs'
const { chromium } = createRequire(import.meta.url)('playwright')
const [,, N = '12'] = process.argv
const dir = 'out/samepage'; mkdirSync(dir, { recursive: true })
const b = await chromium.launch()
const ctx = await b.newContext({ viewport: { width: 1470, height: 801 }, deviceScaleFactor: 2 })
const p = await ctx.newPage()
await p.goto(`http://localhost:5199/a.html?n=${N}`); await p.waitForFunction(() => window.spike?.ready === true); await p.waitForTimeout(400)
const pts = await p.evaluate(() => {
  for (const sh of document.querySelectorAll('.sheet')) {
    const eds = [...sh.querySelectorAll('.ProseMirror')]
    for (let i = 0; i + 1 < eds.length; i++) {
      const A = eds[i], B = eds[i + 1]
      const ra = A.getBoundingClientRect(), rb = B.getBoundingClientRect()
      if (rb.top - ra.bottom < 20 || rb.top - ra.bottom > 400) continue // 中间要隔一个构件，且两段都在一屏里
            const line = (ed, last) => { const w = document.createTreeWalker(ed, NodeFilter.SHOW_TEXT); const rg = document.createRange(); const cs = []
        for (let n = w.nextNode(); n; n = w.nextNode()) for (let k = 0; k < n.length; k++) { rg.setStart(n, k); rg.setEnd(n, k + 1); const r = rg.getClientRects()[0]; if (r && r.width) cs.push({ x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2 }) }
        const t = last ? Math.max(...cs.map((c) => c.y)) : Math.min(...cs.map((c) => c.y)); const row = cs.filter((c) => Math.abs(c.y - t) < 3).sort((a, b) => a.x - b.x); return row[Math.floor(row.length / 2)] }
      return { page: [...document.querySelectorAll('.sheet')].indexOf(sh) + 1, a: line(A, true), b: line(B, false), gap: Math.round(rb.top - ra.bottom), between: [...sh.querySelectorAll('.unit')].filter((u) => { const r = u.getBoundingClientRect(); return r.top >= ra.bottom - 1 && r.bottom <= rb.top + 1 }).map((u) => u.firstElementChild?.className || u.firstElementChild?.tagName) }
    }
  }
})
console.log(JSON.stringify(pts), await p.evaluate((pts) => [pts.a, pts.b].map((q) => { const e = document.elementFromPoint(q.x, q.y); return e && (e.tagName + ' ' + (e.textContent || '').slice(0, 12)) }).join(' || ') + ' scrollY=' + scrollY, pts))
await p.waitForTimeout(150)
await p.mouse.move(pts.a.x, pts.a.y); await p.mouse.down()
await p.mouse.move(pts.b.x, pts.b.y, { steps: 15 }); await p.waitForTimeout(100)
await p.screenshot({ path: `${dir}/a${N}-drag-during.png` })
await p.mouse.up(); await p.waitForTimeout(150)
await p.screenshot({ path: `${dir}/a${N}-drag-after.png` })
const r = await p.evaluate(() => { const s = getSelection(); const f = s.focusNode && (s.focusNode.nodeType === 1 ? s.focusNode : s.focusNode.parentElement); const a = s.anchorNode && (s.anchorNode.nodeType === 1 ? s.anchorNode : s.anchorNode.parentElement); return { selectedChars: s.toString().length, text: s.toString().slice(0, 30), sameEditor: f?.closest('.ProseMirror') === a?.closest('.ProseMirror') } })
console.log(JSON.stringify({ ...pts, result: r }))
writeFileSync(`${dir}/a${N}.json`, JSON.stringify({ ...pts, result: r }, null, 1))
await b.close()
