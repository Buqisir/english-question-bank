// BUB-325 review fix check: no listening players on a draft sheet; a malformed sheet address is an invalid target.
import { chromium } from '/opt/node-tools/node_modules/playwright/index.mjs'
const WEB = 'http://127.0.0.1:5309'
const b = await chromium.launch(); const p = await (await b.newContext({ viewport: { width: 1440, height: 900 } })).newPage()
await p.goto(WEB + '/')
await p.evaluate(async () => fetch('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'owner', password: 'bub325-owner-pw-1' }) }))
const count = () => p.evaluate(() => ({ audio: document.querySelectorAll('audio').length,
  players: document.querySelectorAll('[class*="player"], [data-listening-player], button[aria-label*="播放"]').length,
  cues: [...document.querySelectorAll('.ps-listening-segment-cue')].map(x => x.textContent.trim()).slice(0, 2) }))
// whole paper: players exist
await p.goto(`${WEB}/?view=paper-browse&paperId=paper-mock-listening-2026`)
await p.waitForSelector('[data-paper-group-status="rendered"]'); await p.waitForTimeout(1500)
console.log('paper page', JSON.stringify(await count()))
const items = 'paper-mock-listening-2026~group:paper-mock-listening-2026:listening.long-form,paper-2026-i~group-2026-i-reading-a'
await p.goto(`${WEB}/?view=paper-browse&paperId=paper-mock-listening-2026&sheet=${encodeURIComponent(items)}`)
await p.waitForFunction(() => window.__paperSheet && document.querySelector('[data-paper-group-status="rendered"]')); await p.waitForTimeout(1500)
console.log('sheet', JSON.stringify(await count()))
await p.goto(`${WEB}/?view=paper-browse&paperId=paper-2026-i&sheet=${encodeURIComponent('bad id~x')}`)
await p.waitForTimeout(4000)
console.log('malformed sheet', JSON.stringify(await p.evaluate(() => ({ groups: document.querySelectorAll('[data-paper-browse-anchor]').length,
  text: document.querySelector('.paper-browse-content, main')?.innerText.slice(0, 120) }))))
await b.close()
