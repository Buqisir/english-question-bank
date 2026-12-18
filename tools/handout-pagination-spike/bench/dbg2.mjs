import { createRequire } from 'node:module'
const { chromium } = createRequire(import.meta.url)('playwright')
const [,, page = 'e', n = '4'] = process.argv
const b = await chromium.launch()
const p = await (await b.newContext({ viewport: { width: 1470, height: 801 } })).newPage()
p.on('pageerror', (e) => console.log('ERR', e.message))
p.on('console', (m) => { if (m.type() !== 'debug') console.log('LOG', m.type(), m.text().slice(0, 200)) })
p.goto(`http://localhost:5199/${page}.html?n=${n}`).catch((e) => console.log('goto', e.message))
for (let i = 0; i < 8; i += 1) {
  await new Promise((r) => setTimeout(r, 1500))
  const r = await Promise.race([p.evaluate(() => ({ ready: window.spike?.ready, breakers: document.querySelectorAll('#pages .breaker').length, h: document.querySelector('.ProseMirror')?.scrollHeight })), new Promise((r) => setTimeout(() => r('evaluate timeout (main thread busy)'), 3000))])
  console.log(i, JSON.stringify(r))
}
await b.close()
