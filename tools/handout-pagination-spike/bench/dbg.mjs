import { createRequire } from 'node:module'
const { chromium } = createRequire(import.meta.url)('playwright')
const [,, page = 'c', n = '4', wait = '8000'] = process.argv
const b = await chromium.launch()
const p = await (await b.newContext({ viewport: { width: 1470, height: 801 } })).newPage()
p.on('pageerror', (e) => console.log('ERR', e.message))
p.on('console', (m) => console.log('LOG', m.type(), m.text().slice(0, 300)))
await p.goto(`http://localhost:5199/${page}.html?n=${n}`)
await p.waitForTimeout(Number(wait))
console.log(await p.evaluate(() => ({ ready: window.spike?.ready, pages: document.querySelectorAll('.pagedjs_page').length, layouts: window.spike?.layoutCount, pending: window.spike?.pending })))
await b.close()
