// 打开一个小试页，等排好，打印页数、首排耗时、报错，并截前两页
import { createRequire } from 'node:module'
const { chromium } = createRequire(import.meta.url)('playwright')
const [,, page = 'a', n = '4', shot = ''] = process.argv
const b = await chromium.launch()
const ctx = await b.newContext({ viewport: { width: 1470, height: 801 }, deviceScaleFactor: 1 })
const p = await ctx.newPage()
const errs = []
p.on('pageerror', (e) => errs.push(String(e.stack || e)))
p.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') errs.push(m.type() + ': ' + m.text()) })
await p.goto(`http://localhost:5199/${page}.html?n=${n}`)
await p.waitForFunction(() => window.spike?.ready === true, null, { timeout: 120000 }).catch((e) => errs.push('timeout ' + e.message))
const info = await p.evaluate(() => ({ pages: window.spike?.pageCount?.(), init: window.spike?.initialLayoutMs }))
console.log(JSON.stringify(info))
if (shot) await p.screenshot({ path: shot, fullPage: false })
console.log(errs.slice(0, 10).join('\n'))
await b.close()
