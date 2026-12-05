import { chromium } from '/opt/node-tools/node_modules/playwright/index.mjs'
import { readFileSync } from 'node:fs'
const [web, n] = [process.argv[2], process.argv[3]]
const r = JSON.parse(readFileSync('timing-step2.json'))
const log = readFileSync('timing2.log', 'utf8')
// reuse scenario item list from timing2 by re-deriving: read draft via sheet url logged? simpler: import scenario code
const src = readFileSync('timing2.mjs', 'utf8')
const fn = new Function('readFileSync', "const API = 'http://127.0.0.1:9922';" + src.slice(src.indexOf('const fam = {}'), src.indexOf('const browser = await chromium.launch()')) + `\nreturn { scenario, apiLogin, setDraft, listenScenario: typeof listenScenario === 'function' ? listenScenario : null }`)
const { scenario } = fn(readFileSync)
const { apiLogin, setDraft } = fn(readFileSync)
const items = scenario(Number(n))
if (process.argv[5] === 'match') await setDraft(await apiLogin(), items)
const browser = await chromium.launch(); const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } })
await ctx.addInitScript(() => { performance.setResourceTimingBufferSize(20000); (() => { const set = () => { const el = document.documentElement; if (!el) return false; el.style.setProperty('--wait-show-delay', '100000ms'); return true }
  if (!set()) { const mo = new MutationObserver(() => { if (set()) mo.disconnect() }); mo.observe(document, { childList: true, subtree: true }) } })(); window.__lt = []; window.__sk = []; new MutationObserver(() => { const on = !!document.querySelector('.skeleton, [class*=skeleton]'); if (window.__sk.at(-1)?.[1] !== on) window.__sk.push([Math.round(performance.now()), on]) }).observe(document, { subtree: true, childList: true }); new PerformanceObserver(l => { for (const e of l.getEntries()) window.__lt.push([Math.round(e.startTime), Math.round(e.duration)]) }).observe({ type: 'longtask', buffered: true }) })
const p = await ctx.newPage(); await p.goto(web + '/')
await p.evaluate(async () => fetch('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'member1', password: 'bub325-member-pw-1' }) }))
const url = `${web}/?view=paper-browse&paperId=${items[0][0]}&sheet=${encodeURIComponent(items.map(([p, g]) => `${p}~${g}`).join(','))}`
for (let i = 0; i < 3; i++) {
  const q = await ctx.newPage(); if (process.argv[4]) { const c = await ctx.newCDPSession(q); await c.send('Network.enable'); await c.send('Network.emulateNetworkConditions', { offline: false, latency: 50, downloadThroughput: 20e6 / 8, uploadThroughput: 10e6 / 8 }) }; await q.goto(url)
  await q.waitForFunction(k => document.querySelectorAll('[data-paper-group-status]').length >= k && document.fonts.status === 'loaded', items.length, { timeout: 60000, polling: 'raf' })
  const out = await q.evaluate(() => { const end = performance.now(); const res = performance.getEntriesByType('resource')
    const s = res.filter(e => /paper-browse\/(slice|open)/.test(e.name)); const t0 = Math.min(...s.map(e => e.startTime))
    return { end: Math.round(end - t0), slices: s.map(e => [Math.round(e.startTime - t0), Math.round(e.responseEnd - t0)]),
      after: res.filter(e => e.startTime > t0).filter(e => !/paper-browse/.test(e.name)).map(e => [e.name.split('/').pop().slice(0, 40), Math.round(e.startTime - t0), Math.round(e.responseEnd - t0)]),
      tok: getComputedStyle(document.documentElement).getPropertyValue('--wait-show-delay'), styleAttr: document.documentElement.getAttribute('style'), sk: window.__sk.map(([t, on]) => [t - Math.round(t0), on]), longtasks: window.__lt.filter(([st]) => st >= t0 - 50).map(([st, d]) => [st - Math.round(t0), d]), firstStatus: null } })
  console.log(JSON.stringify(out)); await q.close()
}
await browser.close()
