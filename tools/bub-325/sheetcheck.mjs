// BUB-325 step 2: the draft sheet on screen against the draft's 学生卷 print, item by item.
// Sets the rig owner's current draft to the given groups, takes the server's student HTML
// (/pagination?product=student) and the sheet page (?sheet=...), and compares, in order:
// part/section headings, group order, reading letters, question numbers and blank numbers.
// Usage (rig running): node sheetcheck.mjs paper~group,paper~group,... [outDir]
import { chromium } from '/opt/node-tools/node_modules/playwright/index.mjs'
import fs from 'node:fs'
const API = 'http://127.0.0.1:9922', WEB = 'http://127.0.0.1:5309'
const items = process.argv[2].split(',').map(x => x.split('~'))
const out = process.argv[3] || '/tmp/sheetcheck'
fs.mkdirSync(out, { recursive: true })

const login = await fetch(API + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'owner', password: 'bub325-owner-pw-1' }) })
const h = { cookie: login.headers.getSetCookie().map(c => c.split(';')[0]).join('; '), 'content-type': 'application/json', origin: API }
let cur = await (await fetch(API + '/api/draft-papers/current', { headers: h })).json(); let d = cur.draftPaper ?? cur
for (const it of d.items ?? []) await fetch(`${API}/api/draft-papers/${encodeURIComponent(d.id)}/items/${encodeURIComponent(it.id)}`, { method: 'DELETE', headers: h })
for (const [, groupId] of items) { const x = await fetch(API + '/api/draft-papers/current/items', { method: 'POST', headers: h, body: JSON.stringify({ groupId }) }); if (x.status >= 300) throw new Error(groupId + ' ' + x.status + await x.text()) }
cur = await (await fetch(API + '/api/draft-papers/current', { headers: h })).json(); d = cur.draftPaper ?? cur
const pag = await (await fetch(`${API}/api/draft-papers/${encodeURIComponent(d.id)}/pagination?product=student&fonts=web`, { headers: h })).json()
if (!pag.paginatedHtml) throw new Error('no server html: ' + JSON.stringify(pag).slice(0, 300))
fs.writeFileSync(out + '/server.html', pag.paginatedHtml)

const head = t => t.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim().replace(/[（(].*$/, '').trim()
function serverSeq(html) {
  const body = html.slice(html.indexOf('<body')); const seq = []; const groups = new Set()
  const re = /<(h2|h3)[^>]*>([\s\S]*?)<\/\1>|<p[^>]*data-canonical-writing-chrome-role="(part_heading|section_heading)"[^>]*>([\s\S]*?)<\/p>|data-group-id="([^"]+)"|<span class="qnum"[^>]*>(\d+)|<span class="print-blank-num"[^>]*>(\d+)|class="[^"]*passage-letter[^"]*"[^>]*>([A-Z])/g
  for (const m of body.matchAll(re)) {
    if (m[5]) { if (groups.has(m[5])) break; groups.add(m[5]); seq.push('G:' + m[5]) }
    else if (m[1]) seq.push('H:' + head(m[2]))
    else if (m[3]) seq.push('H:' + head(m[4]))
    else if (m[6]) seq.push('Q' + m[6])
    else if (m[7]) seq.push('B' + m[7])
    else if (m[8]) seq.push('L:' + m[8])
  }
  // The paginated copy repeats the document after the source copy.
  // Stop at the repeat of the first group; drop the copy's leading headings too.
  const firstGroup = seq.findIndex(token => token.startsWith('G:'))
  while (seq.length > firstGroup + 1 && seq.at(-1) === seq[seq.length - 1] && seq.at(-1).startsWith('H:')
    && seq.slice(0, firstGroup).includes(seq.at(-1))) seq.pop()
  return seq
}

const b = await chromium.launch(); const ctx = await b.newContext({ viewport: { width: 1440, height: 900 } })
const p = await ctx.newPage(); const logs = []; p.on('console', m => { if (m.type() === 'error') logs.push(m.text().slice(0, 200)) })
await p.goto(WEB + '/')
await p.evaluate(async () => fetch('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'owner', password: 'bub325-owner-pw-1' }) }))
await p.goto(`${WEB}/?view=paper-browse&paperId=${items[0][0]}&sheet=${encodeURIComponent(items.map(([a, g]) => `${a}~${g}`).join(','))}`)
await p.waitForFunction(() => window.__paperSheet && document.querySelector('[data-paper-browse-anchor]'), null, { timeout: 60000 })
await p.waitForTimeout(1000)
const screen = await p.evaluate(() => {
  const head = t => t.replace(/\s+/g, ' ').trim().replace(/[（(].*$/, '').trim()
  const root = document.querySelector('.paper-browse-zoom') ?? document.body
  const seq = []
  const sel = '.paper-browse-part-heading, .paper-browse-section-heading, .ps-listening-part, .ps-listening-section, .pi-writing-part, .pi-writing-section, [data-paper-browse-anchor], .ps-question-no, .ps-paper-blank, .ps-canonical-reading-passage-letter, [data-paper-sheet-placeholder]'
  for (const el of root.querySelectorAll(sel)) {
    if (el.matches('.paper-browse-part-heading, .paper-browse-section-heading, .ps-listening-part, .ps-listening-section, .pi-writing-part, .pi-writing-section')) seq.push('H:' + head(el.textContent))
    else if (el.matches('[data-paper-browse-anchor]')) seq.push('G:' + el.getAttribute('data-paper-browse-anchor'))
    else if (el.matches('[data-paper-sheet-placeholder]')) seq.push('P:' + el.getAttribute('data-paper-sheet-placeholder'))
    else if (el.matches('.ps-question-no')) seq.push('Q' + el.textContent.replace(/\D/g, ''))
    else if (el.matches('.ps-paper-blank')) seq.push('B' + el.textContent.replace(/\D/g, ''))
    else if (el.matches('.ps-canonical-reading-passage-letter')) seq.push('L:' + el.textContent.trim())
    else seq.push('H:' + head(el.textContent))
  }
  const rail = [...document.querySelectorAll('.paper-browse-rail-part')].map(part => [
    part.querySelector('.paper-browse-rail-part-name')?.textContent?.trim() ?? '',
    ...[...part.querySelectorAll('.paper-browse-rail-group-title')].map(x => x.textContent.trim())].join('/'))
  return { seq, rail, sheet: window.__paperSheet }
})
await p.screenshot({ path: out + '/screen.png', fullPage: true })
await b.close()

const server = serverSeq(pag.paginatedHtml)
// The print repeats in-passage numbers under a cloze as its choice rows; the screen does too.
fs.writeFileSync(out + '/seq.json', JSON.stringify({ server, screen: screen.seq, rail: screen.rail, sheet: screen.sheet }, null, 1))
let diffs = 0
const n = Math.max(server.length, screen.seq.length)
for (let i = 0; i < n; i++) if (server[i] !== screen.seq[i]) { if (diffs++ < 15) console.log(`#${i} print=${server[i] ?? '∅'} screen=${screen.seq[i] ?? '∅'}`) }
console.log('rail:', screen.rail.join(' | '))
console.log('missing:', JSON.stringify(screen.sheet.missing.map(m => [m.groupId, m.reason])))
console.log('console errors:', logs.length, logs.slice(0, 3).join(' || '))
console.log(diffs ? `DIFF ${diffs} of ${n}` : `SAME ${n} items`)
