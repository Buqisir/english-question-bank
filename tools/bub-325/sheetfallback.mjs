// BUB-325 step 2: the sheet keeps a visible placeholder for a group it cannot draw.
// Case 1: a source paper that does not open. Case 2: a group whose text the paper fonts lack
// (the test browser puts U+2082 into one reading passage of the slice and restamps that
// occurrence's digest, so the slice still passes its own check). Measures the placeholders
// on screen and the question numbers after them. Usage (rig running): node sheetfallback.mjs [outDir]
import { chromium } from '/opt/node-tools/node_modules/playwright/index.mjs'
import fs from 'node:fs'
import { pathToFileURL } from 'node:url'
const { digestJson } = await import(pathToFileURL('/home/user/english-question-bank/shared/paper-canonical/stable.mjs').href)
const WEB = 'http://127.0.0.1:5309'
const out = process.argv[2] || '/tmp/sheetfallback'; fs.mkdirSync(out, { recursive: true })
const b = await chromium.launch()
async function run(name, items, routeSetup) {
  const ctx = await b.newContext({ viewport: { width: 1440, height: 900 } }); const p = await ctx.newPage()
  const errors = []; p.on('console', m => { if (m.type() === 'error') errors.push(m.text().slice(0, 160)) })
  await p.goto(WEB + '/')
  await p.evaluate(async () => fetch('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'owner', password: 'bub325-owner-pw-1' }) }))
  if (routeSetup) await routeSetup(p)
  await p.goto(`${WEB}/?view=paper-browse&paperId=${items[0][0]}&sheet=${encodeURIComponent(items.map(([a, g]) => `${a}~${g}`).join(','))}`)
  await p.waitForFunction(() => window.__paperSheet && document.querySelector('[data-paper-browse-anchor]'), null, { timeout: 60000 })
  await p.waitForTimeout(800)
  const r = await p.evaluate(() => ({
    sheet: window.__paperSheet,
    groups: [...document.querySelectorAll('.paper-browse-group-card[data-paper-browse-anchor]')].map(el => {
      const ph = el.querySelector('[data-paper-sheet-placeholder]'); const box = (ph ?? el).getBoundingClientRect()
      const link = ph?.querySelector('a')
      return { id: el.getAttribute('data-paper-browse-anchor'), status: el.getAttribute('data-paper-group-status'),
        placeholder: ph ? { text: ph.textContent.trim(), w: Math.round(box.width), h: Math.round(box.height), href: link?.getAttribute('href') } : null,
        nums: [...el.querySelectorAll('.ps-question-no, .ps-paper-blank')].map(x => x.textContent.replace(/\D/g, '')).filter(Boolean) }
    }),
    pageError: document.querySelector('[role=alert]')?.textContent ?? null,
  }))
  await p.screenshot({ path: `${out}/${name}.png`, fullPage: true })
  console.log(`== ${name}`); console.log('missing', JSON.stringify(r.sheet.missing.map(m => [m.groupId, m.reason])), 'uncertainAfter', r.sheet.numbersUncertainAfter, 'pageError', r.pageError)
  for (const g of r.groups) console.log(' ', g.id, g.status, g.placeholder ? JSON.stringify(g.placeholder) : '', g.nums.length ? `${g.nums[0]}..${g.nums.at(-1)} (${g.nums.length})` : '')
  console.log('  console errors:', errors.length)
  // Click the placeholder link: it must land on the source paper page at that group.
  const ph = r.groups.find(g => g.placeholder?.href && !g.id.startsWith('group-nope'))
  if (ph) {
    await p.click(`[data-paper-sheet-placeholder="${ph.id}"] a`)
    await p.waitForFunction(id => document.querySelector(`[data-paper-browse-anchor="${CSS.escape(id)}"]`)?.getAttribute('data-paper-group-status') === 'rendered', ph.id, { timeout: 30000 }).then(
      async () => console.log('  link ->', new URL(p.url()).search, 'group rendered on source page; top', await p.evaluate(id => Math.round(document.querySelector(`[data-paper-browse-anchor="${CSS.escape(id)}"]`).getBoundingClientRect().top), ph.id)),
      e => console.log('  link FAIL', e.message.slice(0, 120)))
  }
  await ctx.close()
}
await run('source-unavailable', [['paper-2026-i', 'group-2026-i-reading-a'], ['paper-nope-404', 'group-nope-1'], ['paper-2024-ii', 'group-2024-ii-reading-b']])
await run('font-missing', [['paper-2026-i', 'group-2026-i-reading-a'], ['paper-2024-ii', 'group-2024-ii-reading-b'], ['paper-2024-ii', 'group-2024-ii-cloze']], async p => {
  await p.route('**/api/paper-browse/slice?*', async route => {
    const url = new URL(route.request().url())
    if (url.searchParams.get('paperId') !== 'paper-2024-ii') return route.continue()
    const res = await route.fetch(); const body = await res.json()
    for (const sel of body.consumption.selections) (sel.projectedOccurrences ?? []).forEach((occ, i) => {
      if (occ.groupId !== 'group-2024-ii-reading-b') return
      const s = JSON.stringify(occ); const word = /"text":"([A-Z][a-z]{3,})/.exec(s)[1]
      // Every copy of that text (blocks and content.blocks must stay equal).
      const changed = JSON.parse(s.split(`"text":"${word}`).join(`"text":"CO\u2082 ${word}`))
      sel.projectedOccurrences[i] = changed
      const d = sel.projectedOccurrenceDigests?.find(x => x.groupId === occ.groupId); if (d) d.digest = digestJson(changed)
    })
    await route.fulfill({ response: res, body: JSON.stringify(body), headers: { ...res.headers(), 'content-type': 'application/json' } })
  })
})
await b.close()
