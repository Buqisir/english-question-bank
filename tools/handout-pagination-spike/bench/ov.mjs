import { createRequire } from 'node:module'
const { chromium } = createRequire(import.meta.url)('playwright')
const [,, ap='a', n='20', pg='1'] = process.argv
const b = await chromium.launch()
const p = await (await b.newContext({ viewport: { width: 1470, height: 801 }, deviceScaleFactor: 2 })).newPage()
await p.goto(`http://localhost:5199/${ap}.html?n=${n}`)
await p.waitForFunction(() => window.spike?.ready === true)
const r = await p.evaluate((pg) => {
  const page = document.querySelectorAll(window.spike.pageSel)[pg - 1]; const clip = page.querySelector(window.spike.clipSel)
  const box = clip.getBoundingClientRect(); const out = []
  for (const el of clip.querySelectorAll('p, h1, h2, table, .w-knowledge, .w-example, .w-warn, .w-twocol, .w-lines')) { const r = el.getBoundingClientRect(); if (r.bottom > box.bottom + 1) out.push({ tag: el.tagName, cls: el.className, over: r.bottom - box.bottom, text: el.textContent.slice(-30), lastLineBottom: (() => { const rg = document.createRange(); rg.selectNodeContents(el); const rs = [...rg.getClientRects()]; return Math.max(...rs.map((x) => x.bottom)) - box.bottom })() }) }
  return out
}, Number(pg))
console.log(JSON.stringify(r, null, 1))
await b.close()
