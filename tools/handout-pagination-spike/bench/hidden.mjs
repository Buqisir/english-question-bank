// 做法 2：统计有多少段落的字（整段或部分行）落在正文区外、被裁掉看不见
import { createRequire } from 'node:module'
const { chromium } = createRequire(import.meta.url)('playwright')
const b = await chromium.launch()
for (const n of [4, 12, 20]) {
  const p = await (await b.newContext({ viewport: { width: 1470, height: 801 } })).newPage()
  await p.goto(`http://localhost:5199/b.html?n=${n}`)
  await p.waitForFunction(() => window.spike?.ready === true)
  const r = await p.evaluate(() => {
    let whole = 0, partial = 0, total = 0
    const ex = []
    for (const body of document.querySelectorAll('#ed [data-page-body]')) {
      const box = body.getBoundingClientRect()
      for (const el of body.querySelectorAll('p, h1, h2, .widget')) {
        total += 1
        const rg = document.createRange(); rg.selectNodeContents(el)
        const rs = [...rg.getClientRects()].filter((x) => x.height > 0)
        const hid = rs.filter((x) => x.top >= box.bottom - 1)
        if (rs.length && hid.length === rs.length) { whole += 1; ex.push(el.textContent.slice(0, 20)) } else if (hid.length) partial += 1
      }
    }
    return { total, wholeHidden: whole, partlyHidden: partial, examples: ex.slice(0, 3) }
  })
  console.log(n, JSON.stringify(r))
}
await b.close()
