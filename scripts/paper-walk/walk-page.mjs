// Online walk-through, page part (合格标准文档「怎么跑」). One paper, live site, read-only: desktop +
// mobile screenshots, page text and the DOM layout probes W1–W12. Signs in as the walk account
// (owner, so staff-only soft publications are visible).
// usage: node scripts/paper-walk/walk-page.mjs <paperId> <outDir>
//   env EQB_WALK_BASE (default https://eqbank.cc), EQB_WALK_USERNAME (default agent-cloud),
//       EQBANK_AGENT_CLOUD_PASSWORD
import { cloudSecret } from '../lib/cloudEnv.mjs'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { walkLecture } from './walk-lecture.mjs'
// Same browser stack as fast-import's screen tiles.
const { chromium } = createRequire(path.resolve(import.meta.dirname, '../../server/package.json'))('playwright-core')
const [,, paperId, outDir] = process.argv
const BASE = process.env.EQB_WALK_BASE || 'https://eqbank.cc'
fs.mkdirSync(outDir, { recursive: true })
const sleep = ms => new Promise(r => setTimeout(r, ms))
// Chromium's post-quantum key share trips some proxies (see review.mjs tls note).
const launch = { headless: true, args: ['--disable-features=PostQuantumKyber'] }
const b = await chromium.launch({ ...launch, channel: 'chromium' }).catch(() => chromium.launch(launch))
const rep = { paperId, at: new Date().toISOString() }
async function ctxFor(opts) { const c = await b.newContext(opts); const r = await c.request.post(BASE + '/api/auth/login', { data: { username: process.env.EQB_WALK_USERNAME || 'agent-cloud', password: cloudSecret('EQBANK_AGENT_CLOUD_PASSWORD') } }); if (r.status() !== 200) throw new Error('login ' + r.status()); return c }

// Runs in the page: per-question option geometry and layout findings.
function layoutProbe(isMobile) {
  const F = []
  const vh = innerHeight
  const rect = e => { const r = e.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height, r: r.right, b: r.bottom } }
  const textRect = e => { const rg = document.createRange(); rg.selectNodeContents(e); const rs = [...rg.getClientRects()].filter(r => r.width > 0); if (!rs.length) return null; return { x: Math.min(...rs.map(r => r.left)), r: Math.max(...rs.map(r => r.right)), lines: new Set(rs.map(r => Math.round(r.top))).size } }
  const qs = []
  for (const q of document.querySelectorAll('li.ps-question')) {
    const list = q.querySelector('ol.ps-option-list, .ps-question-options-inline'); if (!list) continue
    const layout = ([...list.classList].find(c => /--[a-z_]+$/.test(c) && !/canonical|stem-aligned/.test(c)) || '').replace(/^.*--/, '')
    const numEl = q.querySelector('.ps-question-no, .ps-question-number')
    const num = (numEl?.innerText || q.innerText).trim().match(/^(\d{1,2})/)?.[1] || null
    const opts = [...list.querySelectorAll(':scope > li.ps-option, :scope > .ps-question-options-inline-item')].map(o => {
      const lab = o.querySelector('.ps-option-label'); const txt = o.querySelector('.ps-option-text')
      const labR = lab ? textRect(lab) : null; let tr = txt ? textRect(txt) : null
      if (tr && txt) { const rg = document.createRange(); rg.selectNodeContents(txt); const first = [...rg.getClientRects()].find(r => r.width > 0); if (first) tr.x0 = first.left }
      return { L: o.dataset.paperOptionLabel || lab?.innerText.trim(), box: rect(o), lab: lab ? rect(lab) : null, labText: labR, text: tr, t: o.innerText.replace(/^[A-G][.．]\s*/, '').trim() }
    })
    const lr = rect(list)
    const stem = q.querySelector('.ps-question-stem, [class*="stem"]')
    qs.push({ id: q.dataset.paperQuestionId, inline: list.classList.contains('ps-question-options-inline'), num, layout, no: numEl ? rect(numEl) : null, list: lr, stem: stem ? rect(stem) : null, q: rect(q), opts })
  }
  // L1: label→text gap outliers (e.g. "A.  Students’" wider than the rest)
  const gapOf = o => o.labText && o.text?.x0 != null ? o.text.x0 - o.labText.r : null
  const fam = q => q.inline ? 'inline' : 'list'
  const medOf = {}
  for (const k of ['inline', 'list']) { const g = qs.filter(q => fam(q) === k).flatMap(q => q.opts.map(gapOf).filter(v => v != null)).sort((a, b) => a - b); medOf[k] = g[Math.floor(g.length / 2)] || 0 }
  for (const q of qs) { const med = medOf[fam(q)]; const bad = q.opts.filter(o => gapOf(o) != null && Math.abs(gapOf(o) - med) > 2); if (bad.length) F.push({ rule: 'W1.option-label-gap', level: 'candidate', q: q.num, opts: bad.map(o => o.L), gap: +gapOf(bad[0]).toFixed(1), median: +med.toFixed(1) }) }
  // L2: same visual column inside one question must share a left edge
  for (const q of qs) {
    const cols = {}
    for (const o of q.opts) { const k = Math.round(o.box.x / 40); (cols[k] ||= []).push(o.box.x) }
    const rows = {}
    for (const o of q.opts) { const k = Math.round(o.box.y); (rows[k] ||= []).push(o) }
    const nCols = Math.max(...Object.values(rows).map(r => r.length))
    if (q.layout === 'two_by_two' && q.opts.length === 4) {
      const [A, B, C, D] = q.opts
      if (Math.abs(A.box.x - C.box.x) > 1.5 || Math.abs(B.box.x - D.box.x) > 1.5) F.push({ rule: 'W2.option-column-misaligned', level: 'fail', q: q.num, dx: [+(A.box.x - C.box.x).toFixed(1), +(B.box.x - D.box.x).toFixed(1)] })
    }
    if (nCols === 1 && q.opts.length >= 2) {
      const xs = q.opts.map(o => o.box.x); if (Math.max(...xs) - Math.min(...xs) > 1.5) F.push({ rule: 'W2.option-column-misaligned', level: 'fail', q: q.num, xs })
    }
    // L3: one column although every option fits in half the list width (skipped the 2×2 fallback)
    if (q.layout === 'one_column' && q.opts.length === 4 && q.opts.every(o => o.text && o.text.lines === 1)) {
      const need = Math.max(...q.opts.map(o => o.text.r - o.box.x))
      if (need + 16 <= q.list.w / 2) F.push({ rule: 'W3.option-fallback-skipped', level: 'fail', q: q.num, need: Math.round(need), half: Math.round(q.list.w / 2) })
    }
    // L4: period consistency (shared S3 semantics, read from the DOM)
    // Only full stops count: a title option may end with ? or ! while its neighbours end bare
    // (太原二模 27: "…Misleads Us" / "…Consumption?"), which is not a mismatch.
    const plain = q.opts.filter(o => !/[?!]["”’]?$/.test(o.t)); const k = plain.filter(o => /\.["”’]?$/.test(o.t)).length
    if (k && k < plain.length) F.push({ rule: 'W4.option-period-mismatch', level: 'fail', q: q.num, questionId: q.id, opts: q.opts.map(o => o.L + '.' + o.t.slice(-12)) })
  }
  // L5: options of neighbouring questions in the same list share column starts (same layout)
  const byList = new Map()
  for (const q of qs) { const host = document.querySelector(`li.ps-question[data-paper-question-id="${q.id}"]`)?.parentElement; if (!byList.has(host)) byList.set(host, []); byList.get(host).push(q) }
  for (const group of byList.values()) {
    const by = {}
    for (const q of group) if (q.opts.length === 4) (by[q.layout] ||= []).push(q)
    for (const [layout, list] of Object.entries(by)) {
      if (list.length < 2) continue
      const starts = list.map(q => { const xs = [...new Set(q.opts.map(o => Math.round(o.box.x)))].sort((a, b) => a - b); return xs.join(',') })
      if (new Set(starts).size > 1) F.push({ rule: 'W5.option-columns-differ', level: 'candidate', layout, qs: list.map(q => q.num), starts })
    }
  }
  // L6 (mobile): spacing rhythm — gap between options of one question must be smaller than gap to next question
  if (isMobile) {
    for (let i = 0; i + 1 < qs.length; i++) {
      const a = qs[i], nb = qs[i + 1]; if (a.opts.length < 2) continue
      const labs = a.opts.map(o => o.lab).filter(Boolean)
      if (labs.length < 2 || !nb.no) continue
      const stacked = labs.slice(1).map((l, j) => l.y - labs[j].b).filter(v => v > 2)
      if (!stacked.length) continue
      const intra = Math.max(...stacked)
      const inter = nb.no.y - Math.max(...labs.map(l => l.b))
      if (inter > -1 && inter < 600 && inter <= intra + 2) F.push({ rule: 'W6.question-rhythm-inverted', level: 'fail', q: a.num, intra: Math.round(intra), inter: Math.round(inter) })
    }
    // L7: chrome outside the scrolling paper area (header/bottom bar) taking the viewport
    { let best = null; for (const e of document.querySelectorAll('*')) { const cs = getComputedStyle(e); if (/(auto|scroll)/.test(cs.overflowY) && e.scrollHeight > e.clientHeight + 50 && (!best || e.scrollHeight > best.scrollHeight)) best = e }
      if (best && best !== document.scrollingElement) { const r = best.getBoundingClientRect(); const pct = Math.round((1 - Math.min(r.height, vh - Math.max(0, r.top)) / vh) * 100); if (pct > 25) F.push({ rule: 'W7.mobile-chrome-covers', level: 'fail', pct, scrollTop: Math.round(r.top), scrollH: Math.round(r.height) }) } }
    let cover = 0; const parts = []
    for (const e of document.querySelectorAll('body *')) { const cs = getComputedStyle(e); if ((cs.position === 'fixed' || cs.position === 'sticky') && cs.visibility !== 'hidden' && cs.display !== 'none') { const r = e.getBoundingClientRect(); if (r.width > innerWidth * 0.6 && r.height > 20 && r.bottom > 0 && r.top < vh) { parts.push({ cls: e.className.toString().slice(0, 40), top: Math.round(r.top), h: Math.round(r.height) }) } } }
    // count only outermost
    const outer = parts.filter((p, i) => !parts.some((q, j) => j !== i && q.top <= p.top && q.top + q.h >= p.top + p.h && (q.h > p.h)))
    cover = outer.reduce((s, p) => s + p.h, 0)
    if (cover > vh * 0.25) F.push({ rule: 'W7.mobile-fixed-covers', level: 'fail', pct: Math.round(cover / vh * 100), parts: outer })
  }
  // L8: long unsplit paragraphs
  for (const p of document.querySelectorAll('.ps-surface p, .ps-passage p, p')) { const t = p.innerText.trim(); if (/[a-z]/.test(t) && t.length > 900) F.push({ rule: 'W8.paragraph-not-split', level: 'candidate', len: t.length, head: t.slice(0, 40) }) }
  // L9: horizontal overflow, broken images
  if (document.documentElement.scrollWidth > innerWidth + 1) F.push({ rule: 'W9.horizontal-overflow', level: 'fail', sw: document.documentElement.scrollWidth })
  for (const i of document.querySelectorAll('img')) if (!(i.complete && i.naturalWidth > 0)) F.push({ rule: 'W9.broken-image', level: 'fail', src: i.currentSrc })
  // L10: line-start dash / one-or-two-char last line in Chinese instructions
  for (const e of document.querySelectorAll('.ps-surface p, .ps-surface li, .ps-surface div')) {
    if (e.children.length) continue
    const rg = document.createRange(); rg.selectNodeContents(e); const rs = [...rg.getClientRects()].filter(r => r.width > 0)
    if (rs.length < 2) continue
    const last = rs[rs.length - 1]; const t = e.innerText.trim()
    if (/[㐀-鿿]/.test(t.slice(-3)) && last.width < 2.2 * parseFloat(getComputedStyle(e).fontSize)) F.push({ rule: 'W10.cjk-orphan-line', level: 'candidate', tail: t.slice(-8) })
  }
  // W11: option block starts at the stem's first word, not at the question number (§5)
  for (const q of qs) {
    if (q.inline || !q.opts.length || !q.opts[0].labText) continue
    const host = document.querySelector(`li.ps-question[data-paper-question-id="${q.id}"]`)
    const stemEl = host?.querySelector('.ps-question-stem, .ps-question-stem-button')
    if (!stemEl || !q.no) continue
    const rg = document.createRange(); rg.selectNodeContents(stemEl)
    const rs = [...rg.getClientRects()].filter(r => r.width > 0 && r.left > q.no.r - 0.5)
    if (!rs.length) continue
    const stemX = Math.min(...rs.map(r => r.left)); const optX = Math.min(...q.opts.map(o => o.labText.x))
    if (Math.abs(optX - stemX) > 4) F.push({ rule: 'W11.options-not-under-stem', level: 'fail', q: q.num, optX: Math.round(optX), stemX: Math.round(stemX), noX: Math.round(q.no.x) })
  }
  // W12: reading passage title rendered as body text (short Title Case first paragraph, not bold/centred)
  for (const host of new Set([...document.querySelectorAll('p.ps-canonical-reading-paragraph')].map(p => p.parentElement))) {
    const first = host.querySelector(':scope > p'); if (!first) continue
    const t = first.innerText.trim(); const words = t.split(/\s+/)
    const cs = getComputedStyle(first)
    if (words.length >= 2 && words.length <= 8 && !/[.!?:;,]$/.test(t) && words.filter(w => /^[A-Z0-9]/.test(w)).length >= Math.ceil(words.length * 0.6) && (parseInt(cs.fontWeight) < 600 || cs.textAlign !== 'center'))
      F.push({ rule: 'W12.title-as-body', level: 'candidate', text: t.slice(0, 50), weight: cs.fontWeight, align: cs.textAlign })
  }
  // seven-choice option bank: labels and texts must share left edges
  for (const bank of document.querySelectorAll('ol.ps-option-bank')) {
    const items = [...bank.querySelectorAll(':scope > li')].map(li => { const l = li.querySelector('.ps-option-label, [class*="label"]'); const t = li.querySelector('.ps-option-text, [class*="text"]'); const lr = l ? textRect(l) : null; const tr = t ? textRect(t) : null; return { t: li.innerText.trim().slice(0, 14), lx: lr?.x ?? li.getBoundingClientRect().left, tx: tr?.x ?? null } })
    const spread = k => { const v = items.map(i => i[k]).filter(x => x != null); return v.length ? Math.max(...v) - Math.min(...v) : 0 }
    if (spread('lx') > 1.5 || spread('tx') > 1.5) F.push({ rule: 'W2.seven-bank-misaligned', level: 'fail', labelSpread: +spread('lx').toFixed(1), textSpread: +spread('tx').toFixed(1), items: items.map(i => `${i.t}@${Math.round(i.lx)}/${Math.round(i.tx)}`) })
  }
  // paragraphs grouped by container, for the shared S1 split rule
  const paraGroups = []
  for (const host of new Set([...document.querySelectorAll('.ps-surface p')].map(p => p.parentElement))) paraGroups.push([...host.querySelectorAll(':scope > p')].map(p => p.innerText.trim()).filter(Boolean))
  return { questions: qs.length, findings: F, paraGroups }
}

// Papers with figures answer as multipart (JSON in `meta`, images as parts); the rest as plain JSON.
async function readOpen(res) {
  const type = res.headers()['content-type'] ?? ''
  if (!type.startsWith('multipart/form-data')) return res.json()
  return JSON.parse((await new Response(await res.body(), { headers: { 'content-type': type } }).formData()).get('meta'))
}

// Close-ups for the Agent (look.mjs): every figure and figure block, every writing box.
async function lookShots(p, name) {
  const found = await p.evaluate(() => {
    const paper = document.querySelector('.paper-browse-content') || document.body
    const pick = (kind, selector) => {
      const all = [...paper.querySelectorAll(selector)].filter(e => { const r = e.getBoundingClientRect(); return r.width > 60 && r.height > 40 && !e.closest('.paper-browse-lecture-panel') })
      const outer = all.filter(e => !all.some(o => o !== e && o.contains(e)))
      outer.forEach((e, i) => { e.dataset.walkLook = `${kind}-${i + 1}` })
      return outer.map((e, i) => ({ kind, id: `${kind}-${i + 1}` }))
    }
    return [...pick('figure', 'figure, img, [class*="figure"]'), ...pick('writing', '.pi-writing-answer-box')]
  })
  const view = name === 'mobile' ? '手机' : '电脑', looks = []
  for (const { kind, id } of found) {
    const file = `look-${name[0]}-${id}.png`
    const what = `${kind === 'figure' ? '题图' : '写作框'} ${id.split('-')[1]}，${view}`
    // The phone page moves its bars while it scrolls; a picture taken then is shifted and cuts the box.
    const box = p.locator(`[data-walk-look="${id}"]`).first()
    try {
      await box.evaluate(e => e.scrollIntoView({ block: 'center' })); await sleep(500)
      await box.screenshot({ path: `${outDir}/${file}`, timeout: 10000 })
      looks.push({ file, kind, what })
    } catch (e) { looks.push({ kind, what, error: String(e.message).split('\n')[0].slice(0, 80) }) }
  }
  return looks
}
async function run(name, opts, step) {
  const c = await ctxFor(opts)
  const p = await c.newPage(); const bad = [], cerr = []
  let open = null
  // Lecture files by stem: the JSON, or null when the server answered without one.
  const analyses = {}
  const readSidecar = async (stem, res) => { analyses[stem] = res.ok() ? await res.json() : null }
  p.on('response', async res => { const stem = /\/analyses\/([a-z-]+)-analysis-v\d+\.json/.exec(res.url())?.[1]; if (stem) await readSidecar(stem, res).catch(() => {}); if (res.status() >= 400) bad.push(res.status() + ' ' + res.url()); if (res.url().includes('/api/paper-browse/open')) { try { open = await readOpen(res) } catch (e) { cerr.push('walk could not read the open response: ' + e.message) } } })
  p.on('console', m => { if (m.type() === 'error') cerr.push(m.text()) }); p.on('pageerror', e => cerr.push('pageerror ' + e.message))
  await p.goto(`${BASE}/?view=paper-browse&paperId=${paperId}`, { waitUntil: 'networkidle', timeout: 120000 }); await sleep(4000)
  if (open && name === 'desktop') fs.writeFileSync(outDir + '/open.json', JSON.stringify(open))
  fs.writeFileSync(`${outDir}/${name}.txt`, await p.evaluate(() => document.body.innerText))
  const probe = await p.evaluate(layoutProbe, name === 'mobile')
  // scroll container: largest scrollable element (mobile scrolls an inner box)
  const H = await p.evaluate(() => { let best = document.scrollingElement; for (const e of document.querySelectorAll('*')) { const cs = getComputedStyle(e); if (/(auto|scroll)/.test(cs.overflowY) && e.scrollHeight > e.clientHeight + 50 && e.scrollHeight > (best.scrollHeight || 0)) best = e } window.__sc = best; return { h: best.scrollHeight, ch: best === document.scrollingElement ? innerHeight : best.clientHeight } })
  const stride = Math.max(300, H.ch - step)
  // nav highlight lag: at each stop, compare active nav item with the section heading nearest the top
  let i = 0; const nav = []
  for (let y = 0; y < H.h; y += stride) {
    await p.evaluate(y => { window.__sc.scrollTop = y; window.scrollTo(0, y) }, y); await sleep(450)
    await p.screenshot({ path: `${outDir}/${name[0]}-${String(i++).padStart(2, '0')}.png` })
    nav.push(await p.evaluate(() => { const a = document.querySelector('[aria-current="true"], [aria-current="location"], .is-active, [data-active="true"]'); return a ? a.innerText.trim().slice(0, 20) : null }))
    if (i > 80) break
  }
  const looks = await lookShots(p, name)
  // Lecture rail last: opening it narrows the paper, which the layout probes above must not see.
  // The page loads the files one after another. Going on before all are answered would read a paper
  // that has lectures as one without, so ask for any the page did not request itself.
  const settled = async stems => {
    for (let i = 0; i < 60 && stems.some(stem => analyses[stem] === undefined); i++) await sleep(250)
    for (const stem of stems) if (analyses[stem] === undefined) {
      const res = await c.request.get(`${BASE}/paper-assets/${encodeURIComponent(paperId)}/versions/${open.version}/analyses/${stem}-analysis-v1.json`)
      if (!res.ok() && res.status() !== 404) throw new Error(`解析文件 ${stem} 取不到：HTTP ${res.status()}`)
      await readSidecar(stem, res)
    }
  }
  let lecture
  try { lecture = open ? await walkLecture({ page: p, open, analyses, mobile: name === 'mobile', outDir, settled, consoleErrors: cerr }) : { error: '没拿到试卷数据' } } catch (e) { lecture = { error: String(e.message).split('\n')[0].slice(0, 160) } }
  await c.close()
  return { lecture, looks, bad, cerr, height: H.h, shots: i, stride, nav, ...probe, open: !!open }
}
rep.desktop = await run('desktop', { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 }, 80)
await sleep(2000)
rep.mobile = await run('mobile', { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true }, 120)
fs.writeFileSync(outDir + '/walk.json', JSON.stringify(rep, null, 1))
await b.close()
console.log(JSON.stringify({ d: rep.desktop.findings.length, m: rep.mobile.findings.length, dq: rep.desktop.questions, shots: [rep.desktop.shots, rep.mobile.shots] }))
