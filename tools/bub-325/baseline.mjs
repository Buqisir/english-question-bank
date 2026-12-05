// Capture paper-page screenshots + .paper-browse-zoom DOM for the pixel-identity stop line.
// node baseline.mjs OUTDIR
import { chromium } from '/opt/node-tools/node_modules/playwright/index.mjs'
import { mkdirSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
const OUT = process.argv[2]; mkdirSync(OUT, { recursive: true })
const BASE = 'http://127.0.0.1:5309'
const PAPERS = ['paper-mock-listening-2026', 'paper-2026-i', 'paper-2024-ii', 'paper-zj-2025-jan', 'paper-2020-bing']
const WIDTHS = [1440, 390]
const browser = await chromium.launch()
const ctx = await browser.newContext({ deviceScaleFactor: 1 })
const page = await ctx.newPage()
await page.goto(BASE + '/')
const login = await page.evaluate(async () => (await fetch('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ username: 'owner', password: 'bub325-owner-pw-1' }) })).status)
if (login !== 200) throw new Error('login ' + login)
const summary = {}
for (const w of WIDTHS) {
  await page.setViewportSize({ width: w, height: 900 })
  for (const id of PAPERS) {
    await page.goto(`${BASE}/?view=paper-browse&paperId=${encodeURIComponent(id)}`)
    await page.waitForSelector('.paper-browse-zoom', { timeout: 30000 })
    await page.waitForFunction(() => document.fonts.status === 'loaded')
    await page.waitForTimeout(800)
    const zoom = page.locator('.paper-browse-zoom')
    const html = await zoom.evaluate(el => el.outerHTML)
    const png = await zoom.screenshot({ animations: 'disabled', caret: 'hide' })
    const key = `${id}@${w}`
    writeFileSync(`${OUT}/${key}.png`, png); writeFileSync(`${OUT}/${key}.html`, html)
    summary[key] = { png: createHash('sha256').update(png).digest('hex').slice(0, 16), dom: createHash('sha256').update(html).digest('hex').slice(0, 16), bytes: html.length }
    console.log(key, summary[key])
  }
}
writeFileSync(`${OUT}/summary.json`, JSON.stringify(summary, null, 1))
await browser.close()
