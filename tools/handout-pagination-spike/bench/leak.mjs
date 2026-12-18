// 做法 3 同一页面里反复重排，看每次耗时和 <style> 数是否增长
import { createRequire } from 'node:module'
const { chromium } = createRequire(import.meta.url)('playwright')
const [,, n = '12', reps = '30'] = process.argv
const b = await chromium.launch()
const p = await (await b.newContext({ viewport: { width: 1470, height: 801 } })).newPage()
await p.goto(`http://localhost:5199/c.html?n=${n}`)
await p.waitForFunction(() => window.spike?.ready === true)
const rows = []
for (let i = 0; i < Number(reps); i += 1) {
  const c = await p.evaluate(() => window.spike.layoutCount)
  await p.evaluate(() => { const e = window.spike.editor; e.commands.insertContentAt(5, 'x') })
  await p.waitForFunction((c) => window.spike.layoutCount > c && window.spike.pending === 0, c)
  rows.push(await p.evaluate(() => ({ ms: Math.round(window.spike.lastLayoutMs), styles: document.querySelectorAll('style').length, nodes: document.getElementsByTagName('*').length, heap: Math.round(performance.memory.usedJSHeapSize / 1e6) })))
}
console.log(rows.map((r, i) => `${i}:${r.ms}ms s${r.styles} n${r.nodes} h${r.heap}`).join('  '))
await b.close()
