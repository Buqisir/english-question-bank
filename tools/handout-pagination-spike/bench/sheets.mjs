// 把某个小试页的指定几页截下来（元素截图），看分页切口
import { createRequire } from 'node:module'
const { chromium } = createRequire(import.meta.url)('playwright')
const [,, page = 'a', n = '4', sel = '.sheet', which = '0,1', prefix = 'out/s'] = process.argv
const b = await chromium.launch()
const p = await (await b.newContext({ viewport: { width: 1470, height: 801 }, deviceScaleFactor: 1 })).newPage()
await p.goto(`http://localhost:5199/${page}.html?n=${n}`)
await p.waitForFunction(() => window.spike?.ready === true, null, { timeout: 120000 })
const els = await p.$$(sel)
for (const i of which.split(',').map(Number)) if (els[i]) await els[i].screenshot({ path: `${prefix}-${page}${n}-p${i + 1}.png` })
await b.close()
