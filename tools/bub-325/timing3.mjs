// BUB-325 trial: first-open data phase of the sheet (per-source opens) vs the current
// workbench preview (/pagination?product=student&fonts=web into an iframe), same draft,
// CDP throttling, Caddy-like gzip for the rest (5310 -> 9933 -> 9922). App code and fonts warm.
import { chromium } from '/opt/node-tools/node_modules/playwright/index.mjs'
import { readFileSync, writeFileSync } from 'node:fs'
const BUILDS = { slice: 'http://127.0.0.1:5311', fullOpen: 'http://127.0.0.1:5312' }, WEB = BUILDS.slice, API = 'http://127.0.0.1:9922'
const PROFILES = { fast: { latency: 50, down: 20e6 / 8, up: 10e6 / 8 }, slow4g: { latency: 150, down: 1.6e6 / 8, up: 0.75e6 / 8 } }
const RUNS = Number(process.env.RUNS || 3)
const fam = {}; for (const line of readFileSync('allgroups.txt', 'utf8').split('\n')) {
  const [paper, ...rest] = line.trim().split(/\s+/); if (!paper || rest[0] === 'NO-CONSUMPTION') continue
  fam[paper] = rest.map(x => { const [g, f] = x.split('='); return { g, f: f.split('/')[0] } })
}
const PAPERS = ['paper-2023-i', 'paper-2024-ii', 'paper-zj-2024-jan', 'paper-2022-ii', 'paper-2021-i', 'paper-zj-2025-jan', 'paper-2020-ii', 'paper-zj-2023-jan']
const SLOTS = ['reading', 'reading', 'reading', 'reading', 'seven-choices', 'cloze', 'grammar-fill', 'grammar-fill', 'application-writing', 'continuation-writing', 'cloze']
function scenario(n) {
  const used = new Set(), items = []
  SLOTS.forEach((f, i) => {
    for (let k = 0; k < n; k++) { const p = PAPERS[(i + k) % n]; const hit = fam[p].find(x => x.f === f && !used.has(x.g)); if (hit) { used.add(hit.g); items.push([p, hit.g]); return } }
  })
  return items
}
async function apiLogin() {
  const r = await fetch(API + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'member1', password: 'bub325-member-pw-1' }) })
  return { cookie: r.headers.getSetCookie().map(c => c.split(';')[0]).join('; '), 'content-type': 'application/json', origin: API }
}
async function setDraft(h, items) {
  let cur = await (await fetch(API + '/api/draft-papers/current', { headers: h })).json(); let d = cur.draftPaper ?? cur
  for (const it of d.items ?? []) await fetch(`${API}/api/draft-papers/${encodeURIComponent(d.id)}/items/${encodeURIComponent(it.id)}`, { method: 'DELETE', headers: h })
  for (const [, groupId] of items) { const r = await fetch(API + '/api/draft-papers/current/items', { method: 'POST', headers: h, body: JSON.stringify({ groupId }) }); if (r.status >= 300) throw new Error(groupId + ' ' + r.status) }
  cur = await (await fetch(API + '/api/draft-papers/current', { headers: h })).json(); d = cur.draftPaper ?? cur
  return d.id
}

// listening draft: the mock paper's two listening Groups (audio media) + 4 reading/cloze Groups from n=4
function listenScenario() {
  const listen = fam['paper-mock-listening-2026'].filter(x => x.f === 'listening').map(x => ['paper-mock-listening-2026', x.g])
  return [...listen, ...scenario(4).slice(0, 4)]
}
const browser = await chromium.launch()
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } })
await ctx.addInitScript(() => performance.setResourceTimingBufferSize(20000))
const ungated = await browser.newContext({ viewport: { width: 1440, height: 900 } })
await ungated.addInitScript(() => { performance.setResourceTimingBufferSize(20000); (() => { const set = () => { const el = document.documentElement; if (!el) return false; el.style.setProperty('--wait-show-delay', '100000ms'); return true }
  if (!set()) { const mo = new MutationObserver(() => { if (set()) mo.disconnect() }); mo.observe(document, { childList: true, subtree: true }) } })(); })
for (const c of [ctx, ungated]) for (const web of Object.values(BUILDS)) {
  const page = await c.newPage(); await page.goto(web + '/')
  await page.evaluate(async () => fetch('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'member1', password: 'bub325-member-pw-1' }) }))
  await page.close()
}
const h = await apiLogin()
const results = []
let RUNS_ROT = 0
const median = xs => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]
async function sheetRun(web, items, prof, c = ctx) {
  const sheetUrl = `${web}/?view=paper-browse&paperId=${items[0][0]}&sheet=${encodeURIComponent(items.map(([p, g]) => `${p}~${g}`).join(','))}`
  const p = await c.newPage(); const cdp = await c.newCDPSession(p)
  if (prof) { await cdp.send('Network.enable'); await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: prof.latency, downloadThroughput: prof.down, uploadThroughput: prof.up }) }
  await p.goto(sheetUrl)
  await p.waitForFunction(k => document.querySelectorAll('[data-paper-group-status]').length >= k && document.fonts.status === 'loaded', items.length, { timeout: 120000, polling: 'raf' })
  const r = await p.evaluate(() => { const end = performance.now(); const opens = performance.getEntriesByType('resource').filter(e => /\/api\/paper-browse\/(open|slice)/.test(e.name))
    const start = Math.min(...opens.map(e => e.startTime)); const last = Math.max(...opens.map(e => e.responseEnd))
    return { dataMs: Math.round(end - start), netMs: Math.round(last - start), navMs: Math.round(end), requests: opens.length, kinds: [...new Set(opens.map(e => e.name.match(/paper-browse\/(\w+)/)[1]))],
      transferKB: Math.round(opens.reduce((s, e) => s + e.transferSize, 0) / 1024), decodedKB: Math.round(opens.reduce((s, e) => s + e.decodedBodySize, 0) / 1024),
      rendered: document.querySelectorAll('[data-paper-group-status="rendered"]').length, statuses: document.querySelectorAll('[data-paper-group-status]').length } })
  const preview = await p.evaluate(async id => {
    const t = performance.now(); const r = await fetch(`/api/draft-papers/${encodeURIComponent(id)}/pagination?product=student&fonts=web`); const j = await r.json(); const tNet = performance.now()
    const f = document.createElement('iframe'); f.style.cssText = 'position:fixed;left:0;top:0;width:900px;height:900px'
    await new Promise(res => { f.onload = res; f.srcdoc = j.paginatedHtml; document.body.appendChild(f) })
    await f.contentDocument.fonts.ready; await new Promise(res => requestAnimationFrame(() => requestAnimationFrame(res)))
    const e = performance.getEntriesByType('resource').filter(x => x.name.includes('/pagination')).pop()
    return { ms: Math.round(performance.now() - t), netMs: Math.round(tNet - t), transferKB: Math.round((e?.transferSize ?? 0) / 1024), pages: j.pageCount }
  }, globalThis.__draftId)
  await p.close()
  return { ...r, preview }
}
const scenarios = { 2: scenario(2), 4: scenario(4), 8: scenario(8), listen: listenScenario() }
const cold = async (items, prof) => {
  const id = await setDraft(h, items)
  const p = await ctx.newPage(); await p.goto(BUILDS.slice + '/'); const cdp = await ctx.newCDPSession(p)
  await cdp.send('Network.enable'); await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: prof.latency, downloadThroughput: prof.down, uploadThroughput: prof.up })
  const r = await p.evaluate(async id => {
    const t = performance.now(); const r = await fetch(`/api/draft-papers/${encodeURIComponent(id)}/pagination?product=student&fonts=web`); const j = await r.json(); const tNet = performance.now()
    const f = document.createElement('iframe'); await new Promise(res => { f.onload = res; f.srcdoc = j.paginatedHtml; document.body.appendChild(f) })
    await f.contentDocument.fonts.ready; return { ms: Math.round(performance.now() - t), netMs: Math.round(tNet - t) }
  }, id)
  await p.close(); return r
}
for (const [name, items] of Object.entries(scenarios)) {
  globalThis.__draftId = await setDraft(h, items)
  for (const c of [ctx, ungated]) for (const web of Object.values(BUILDS)) await sheetRun(web, items, null, c)
  for (const [pname, prof] of Object.entries(PROFILES)) {
    const runs = { sliceGated: [], slice: [], fullOpen: [] }
    const where = { sliceGated: [BUILDS.slice, ctx], slice: [BUILDS.slice, ungated], fullOpen: [BUILDS.fullOpen, ungated] }
    for (let run = 0; run < RUNS; run++) {
      const order = run % 2 ? ['fullOpen', 'slice', 'sliceGated'] : ['sliceGated', 'slice', 'fullOpen']
      for (const build of order) { const r = await sheetRun(where[build][0], items, prof, where[build][1]); runs[build].push(r); console.log(name, pname, run, build, JSON.stringify(r)) }
    }
    const summary = { scenario: name, groups: items.length, papers: new Set(items.map(x => x[0])).size, profile: pname }
    for (const build of Object.keys(runs)) {
      const rs = runs[build]
      summary[build] = { dataMs: median(rs.map(r => r.dataMs)), navMs: median(rs.map(r => r.navMs)), netMs: median(rs.map(r => r.netMs)), transferKB: median(rs.map(r => r.transferKB)), requests: rs[0].requests, kinds: rs[0].kinds, rendered: rs[0].rendered + '/' + rs[0].statuses }
    }
    const pv = Object.values(runs).flat().map(r => r.preview)
    summary.previewWarm = { ms: median(pv.map(x => x.ms)), transferKB: median(pv.map(x => x.transferKB)), pages: pv[0].pages }
    // cold: a draft order the server has not laid out yet (rotate), then restore
    const rotated = [...items.slice(1 + RUNS_ROT++ % (items.length - 1)), ...items.slice(0, 1 + (RUNS_ROT - 1) % (items.length - 1))]
    summary.previewCold = await cold(rotated, prof)
    globalThis.__draftId = await setDraft(h, items)
    results.push(summary); console.log('SUMMARY', JSON.stringify(summary))
  }
}
writeFileSync('timing-step2b.json', JSON.stringify(results, null, 1))
await browser.close()
