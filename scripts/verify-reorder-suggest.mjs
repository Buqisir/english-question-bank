#!/usr/bin/env node
// reorder-suggest (docs/cuts/reorder-suggest/plan.md): verifies the plan's
// 施工契约 1-4 acceptance shape.
//
// NOT registered in verify-ci.mjs (scripts/README.md "Runs in CI?" = no) —
// same reason as scripts/verify-draft-pagination-dom-contract.mjs /
// scripts/verify-a3-imposition.mjs: Phase B below drives
// getDraftPaperPagination (via getReorderSuggestion, which reuses it) —
// that launches the shared full Chromium. Plan.md's own verify section says
// to reuse "verify-a3-imposition e2e 段模式" for the
// e2e portion — that mode IS the Fast-lane-only, Chromium-requiring pattern,
// so this script follows the SAME registration precedent those scripts set
// (runs as its own step in the CI sandbox Fast lane, after the Chromium
// install) rather than joining verify-ci.mjs.
//
// Phase A (pure, no Chromium, no dev server — always runs, fast):
//   ① buildReorderCandidates: determinism, hard cap 6, candidates identical
//     to the current order or to each other are dropped, pageBreakBefore
//     travels with its item (never cleared/reset by a move), only the
//     first 2 broken groups BY CURRENT POSITION are used.
//   ② proposeReorder/evaluateCandidateOrder against a REAL derivePageBreakSuggestions/
//     evaluatePageBreakAcrossPages (imported for real, not reimplemented) fed
//     synthetic contract-shaped fixtures via stub buildDraftPaginationPrintHtml/
//     renderPaginatedPaper/applyPaginationDomContract deps (same "real judgment
//     fn + synthetic contract HTML" style as scripts/verify-print-form.mjs's own
//     ③ section — no Chromium needed to prove the THRESHOLD logic itself):
//     an a3 fixture where a swap zeroes out the real break (真值验证 — the
//     RETURNED candidate is independently re-dry-run and reconfirmed empty,
//     not just trusted), and an a4 fixture where the break is intrinsic to
//     one group's own content (unfixable by reordering) so every candidate
//     still breaks and proposeReorder correctly returns null (宁缺勿假).
//
// Phase B (live, real Chromium + dev server). draft-paper-v2 step 1 retired
// the reorder-suggestion card and route; Phase A still pins the pure
// reorderSuggestion.mjs module, which no route or page calls any more. Phase B
// now proves the retirement and the replacement on the same live harness
// (one confirmed Canonical paper, 2026-i reading A-D):
//   ③ GET .../reorder-suggestion and .../pdf-editions are gone (404); an old
//     tab's pagination ?edition= / ?check=economy8 and print-pdf { edition }
//     get a 400 asking for a refresh.
//   ④ GET .../pagination?product=student is one cached, zero-write render with
//     the 小四 student layout and no planned breaks; print-pdf { product:
//     'student' } returns the same render with its x-paper-page-count.
//   ⑤ 前置分页 on a group that starts mid-page moves it to the top of a new page.
//   ⑥ the workbench renders no reorder card or 「PDF 版本」 control and never
//     requests the retired endpoints.
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'

import { seedConfirmedCanonicalDraftFixture } from './lib/canonicalDraftE2eFixture.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const rootDir = path.resolve(__dirname, '..')
const require = createRequire(import.meta.url)
const playwrightPath = require.resolve('playwright', { paths: [path.join(rootDir, 'app')] })
const { chromium } = require(playwrightPath)

let passed = 0
let failed = 0
function assert(name, condition, details = '') {
  if (condition) {
    passed += 1
    console.log(`PASS ${name}`)
  } else {
    failed += 1
    console.error(`FAIL ${name}${details ? `\n  ${details}` : ''}`)
  }
}
function pass(name) {
  passed += 1
  console.log(`PASS ${name}`)
}

console.log('reorder-suggest verify: pure candidate evaluator + draft-paper-v2 retirement and 前置分页 (live)')

// ─────────────────────────────────────────────────────────────────────────
// Phase A: pure candidate generation + threshold logic (no Chromium)
// ─────────────────────────────────────────────────────────────────────────
async function runPhaseA() {
  console.log('\n--- Phase A: buildReorderCandidates + proposeReorder threshold (no Chromium) ---')

  const { buildReorderCandidates, evaluateCandidateOrder, proposeReorder } = await import(
    path.join(rootDir, 'server/draft-paper/reorderSuggestion.mjs')
  )
  const { derivePageBreakSuggestions } = await import(path.join(rootDir, 'server/draft-paper/draftPaperStore.mjs'))

  // --- ① buildReorderCandidates ---
  function item(id, groupId, pageBreakBefore = false) {
    return { id, groupId, pageBreakBefore }
  }
  const items = [item('i1', 'g1'), item('i2', 'g2'), item('i3', 'g3'), item('i4', 'g4'), item('i5', 'g5')]
  const currentKey = items.map((i) => i.id).join('|')

  const candidates = buildReorderCandidates(items, ['g4', 'g1', 'g2'])
  assert('candidate count is <= 6 (hard cap)', candidates.length <= 6, String(candidates.length))
  assert(
    'no candidate is identical to the current order',
    !candidates.some((c) => c.items.map((i) => i.id).join('|') === currentKey),
  )
  const keys = candidates.map((c) => c.items.map((i) => i.id).join('|'))
  assert('all generated candidates are pairwise distinct (dedup)', new Set(keys).size === keys.length, JSON.stringify(keys))
  assert(
    'only the first 2 broken groups BY POSITION are used (g1@0, g2@1) — g4@3 ignored even though listed first in input',
    candidates.every((c) => c.brokenGroupId === 'g1' || c.brokenGroupId === 'g2'),
    JSON.stringify(candidates.map((c) => c.brokenGroupId)),
  )
  const candidatesAgain = buildReorderCandidates(items, ['g4', 'g1', 'g2'])
  assert(
    'buildReorderCandidates is deterministic (same input -> same output, same order)',
    JSON.stringify(candidates.map((c) => c.items.map((i) => i.id))) === JSON.stringify(candidatesAgain.map((c) => c.items.map((i) => i.id))),
  )

  // 4 items so the broken one (i3, index 2) has a distinct predecessor two
  // slots away from the front — swap-prev([i2,i3] swap) and front (move to
  // index 0) are then genuinely different sequences, unlike a 3-item list
  // where a mid item's front-move collapses onto its own swap-prev.
  const itemsWithFlag = [item('i1', 'g1'), item('i2', 'g2'), item('i3', 'g3', true), item('i4', 'g4')]
  const flagCandidates = buildReorderCandidates(itemsWithFlag, ['g3'])
  const frontMove = flagCandidates.find((c) => c.move.kind === 'front')
  assert('a front-move candidate exists for a mid-list broken item', Boolean(frontMove), JSON.stringify(flagCandidates.map((c) => c.move)))
  if (frontMove) {
    assert(
      'pageBreakBefore travels WITH the moved item, never cleared (plan.md: "标志随 item 走,不清除不挪移")',
      frontMove.items.find((i) => i.id === 'i3')?.pageBreakBefore === true,
    )
  }

  const singleItemCandidates = buildReorderCandidates([item('only', 'g-only')], ['g-only'])
  assert('a single-item draft yields zero candidates (no prev/next/front/end move changes anything)', singleItemCandidates.length === 0)

  // --- ② threshold logic against REAL derivePageBreakSuggestions, synthetic contract HTML ---
  // Each item is assigned a page-unit count; buildContractHtmlForOrder lays
  // items out sequentially, one unit = one page, and serializes the exact
  // `.preview-page` / `data-group-id` contract shape derivePageBreakSuggestions
  // consumes (same shape scripts/verify-print-form.mjs's own fixtureHtml uses) —
  // so a group with >1 unit spans that many CONSECUTIVE real pages, and the
  // REAL judgment function decides whether that's a break for the given
  // printForm. No Chromium: buildDraftPaginationPrintHtml/renderPaginatedPaper/
  // applyPaginationDomContract are stubbed to marker-passthroughs (deps are
  // dependency-injected specifically so this is possible — reorderSuggestion.mjs
  // never imports Chromium/Playwright itself).
  function buildContractHtmlForOrder(order, unitsByGroupId) {
    const pages = []
    for (const groupId of order) {
      const units = unitsByGroupId[groupId] || 1
      for (let u = 0; u < units; u += 1) pages.push(groupId)
    }
    const html = `<!doctype html><html><body>${pages
      .map((groupId) => `<div class="pagedjs_page preview-page"><section class="question-group" data-group-id="${groupId}"><p>x</p></section></div>`)
      .join('')}</body></html>`
    return { html, pageCount: pages.length }
  }
  function makeDeps(unitsByGroupId) {
    return {
      versionType: 'student',
      buildDraftPaginationPrintHtml: (candidateDraftPaper) => JSON.stringify(candidateDraftPaper.items.map((i) => i.groupId)),
      renderPaginatedPaper: async (marker) => {
        const { html, pageCount } = buildContractHtmlForOrder(JSON.parse(marker), unitsByGroupId)
        return { paginatedHtml: html, pageCount }
      },
      applyPaginationDomContract: (paginatedHtml) => paginatedHtml,
      derivePageBreakSuggestions,
    }
  }

  // a3-fixable fixture: g-a (1 unit), g-b (2 units, real 翻面 break at its
  // current position), g-c (1 unit). A swap zeroes it out.
  {
    const a3Items = [item('item-a', 'g-a'), item('item-b', 'g-b'), item('item-c', 'g-c')]
    const draftPaper = { id: 'd-a3', title: 't', items: a3Items }
    const deps = makeDeps({ 'g-a': 1, 'g-b': 2, 'g-c': 1 })
    const currentSuggestions = await evaluateCandidateOrder(draftPaper, a3Items, 'a3', deps)
    assert(
      'a3 fixture: current order (g-a,g-b,g-c) has exactly one real break, on g-b (翻面, firstPage=2)',
      currentSuggestions.length === 1 && currentSuggestions[0].groupId === 'g-b' && currentSuggestions[0].reason.includes('翻面'),
      JSON.stringify(currentSuggestions),
    )
    const result = await proposeReorder(draftPaper, currentSuggestions, 'a3', deps)
    assert('a3 fixture: proposeReorder finds a fixing candidate (not null)', result !== null, JSON.stringify(result))
    if (result) {
      assert('a3 fixture: move.kind is swap', result.move.kind === 'swap', JSON.stringify(result.move))
      assert('a3 fixture: brokenGroupId is g-b', result.brokenGroupId === 'g-b')
      const orderedItems = result.order.map((id) => a3Items.find((i) => i.id === id))
      const reconfirm = await evaluateCandidateOrder(draftPaper, orderedItems, 'a3', deps)
      assert(
        '真值验证: independently re-dry-running the RETURNED order confirms zero breaks (真值验证过才亮, not just trusted)',
        reconfirm.length === 0,
        JSON.stringify(reconfirm),
      )
    }
  }

  // a4-unfixable fixture: g-x (2 units — its OWN content spans 2 pages no
  // matter where it sits), g-y (1 unit). a4 breaks every boundary
  // unconditionally, so no reorder ever fixes this — proposeReorder must
  // return null (宁缺勿假), not a false "fixed".
  {
    const a4Items = [item('item-x', 'g-x'), item('item-y', 'g-y')]
    const draftPaper = { id: 'd-a4', title: 't', items: a4Items }
    const deps = makeDeps({ 'g-x': 2, 'g-y': 1 })
    const currentSuggestions = await evaluateCandidateOrder(draftPaper, a4Items, 'a4', deps)
    assert('a4 fixture: current order has exactly one real break, on g-x', currentSuggestions.length === 1 && currentSuggestions[0].groupId === 'g-x', JSON.stringify(currentSuggestions))
    const result = await proposeReorder(draftPaper, currentSuggestions, 'a4', deps)
    assert(
      'a4 fixture: proposeReorder correctly returns null — an intrinsic (order-independent) break must never surface a false-fixed suggestion',
      result === null,
      JSON.stringify(result),
    )
  }

  // Zero-breakage input: proposeReorder must short-circuit to null without
  // ever calling the (deliberately absent) render deps.
  {
    const draftPaper = { id: 'd-clean', title: 't', items: [item('only', 'g-only')] }
    const result = await proposeReorder(draftPaper, [], 'a4', {})
    assert('zero current suggestions -> proposeReorder returns null with no dry-run attempted (deps never called)', result === null)
  }
}

// ─────────────────────────────────────────────────────────────────────────
// Phase B: live dev server + real Chromium + real click
// ─────────────────────────────────────────────────────────────────────────
async function runPhaseB(browser) {
  console.log('\n--- Phase B: live draft-paper-v2 retirement + 前置分页 (real API, real Chromium) ---')

  const tempRoot = mkdtempSync(path.join(tmpdir(), 'eqb-reorder-suggest-'))
  const dbPath = path.join(tempRoot, 'question-bank.sqlite')
  const userDataDbPath = path.join(tempRoot, 'user-data.sqlite')
  const paperAssetsDir = path.join(tempRoot, 'paper-assets')
  const apiPort = Number(process.env.AMP_ORB_CI_API_PORT || 9898)
  const vitePort = Number(process.env.AMP_ORB_CI_VITE_PORT || 5188)
  const children = []

  function startProcess(command, args, options) {
    const child = spawn(command, args, { ...options, detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
    children.push(child)
    child.stdout.on('data', (chunk) => process.stdout.write(`[${options.name}] ${chunk}`))
    child.stderr.on('data', (chunk) => process.stderr.write(`[${options.name}] ${chunk}`))
    return child
  }

  async function waitForHttp(url, timeoutMs = 20_000) {
    const startedAt = Date.now()
    while (Date.now() - startedAt < timeoutMs) {
      try {
        const response = await fetch(url)
        if (response.ok) return
      } catch {
        // keep waiting
      }
      await new Promise((resolve) => setTimeout(resolve, 250))
    }
    throw new Error(`Timed out waiting for ${url}`)
  }

  const { groupIds } = seedConfirmedCanonicalDraftFixture({
    repositoryRoot: rootDir,
    bankDbPath: dbPath,
    paperAssetsDir,
    groupIds: ['group-2026-i-reading-a', 'group-2026-i-reading-b',
      'group-2026-i-reading-c', 'group-2026-i-reading-d'],
  })

  startProcess('node', ['server/api.mjs'], {
    cwd: rootDir,
    name: 'api',
    env: {
      ...process.env,
      QUESTION_BANK_DB: dbPath,
      USER_DATA_DB: userDataDbPath,
      QUESTION_BANK_PAPER_ASSET_ROOT: paperAssetsDir,
      QUESTION_BANK_API_PORT: String(apiPort),
    },
  })
  await waitForHttp(`http://127.0.0.1:${apiPort}/api/health`)

  startProcess('npm', ['run', 'dev:vite', '--', '--host', '127.0.0.1', '--port', String(vitePort)], {
    cwd: path.join(rootDir, 'app'),
    name: 'vite',
    env: { ...process.env, QUESTION_BANK_API_PORT: String(apiPort) },
  })
  await waitForHttp(`http://127.0.0.1:${vitePort}/`)

  const page = await browser.newPage({ viewport: { width: 1440, height: 920 } })
  const pageErrors = []
  let watchRetired = false
  const retiredRequests = []
  page.on('pageerror', (error) => pageErrors.push(error.message))
  page.on('request', (request) => {
    if (watchRetired && /\/api\/draft-papers\/[^/]+\/(reorder-suggestion|pdf-editions)\b|[?&](check|edition)=/.test(request.url())) {
      retiredRequests.push(request.url())
    }
  })
  const api = (pathname, init) => page.evaluate(async ({ pathname, init }) => {
    const response = await fetch(pathname, init)
    const text = await response.text()
    let body = null
    try { body = JSON.parse(text) } catch { body = text }
    return { status: response.status, body }
  }, { pathname, init })
  const jsonInit = (method, body) => ({ method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })

  try {
    await page.goto(`http://127.0.0.1:${vitePort}/`, { waitUntil: 'networkidle' })

    const addResult = []
    for (const groupId of groupIds) {
      const added = await api('/api/draft-papers/current/items', jsonInit('POST', { groupId }))
      addResult.push(added.status === 201 ? true : `${added.status} ${JSON.stringify(added.body).slice(0, 200)}`)
    }
    assert('all confirmed Canonical groups added to draft via API', addResult.every((ok) => ok === true), JSON.stringify(addResult))
    const draftId = (await api('/api/draft-papers/current')).body.draftPaper.id

    function snapshotRows() {
      const db = new DatabaseSync(userDataDbPath, { readOnly: true })
      try {
        const draftRows = db.prepare('SELECT id, updated_at FROM draft_papers ORDER BY id').all()
        const itemRows = db.prepare('SELECT id, order_index, page_break_before, updated_at FROM draft_paper_items ORDER BY id').all()
        return JSON.stringify({ draftRows, itemRows })
      } finally {
        db.close()
      }
    }

    // ─── ③ retired endpoints (draft-paper-v2 step 1) ───
    const reorder = await api(`/api/draft-papers/${draftId}/reorder-suggestion?edition=largeNoListening`)
    assert('GET .../reorder-suggestion is retired (404)', reorder.status === 404, JSON.stringify(reorder))
    const editions = await api(`/api/draft-papers/${draftId}/pdf-editions`)
    assert('GET .../pdf-editions is retired (404)', editions.status === 404, JSON.stringify(editions))
    const refresh = '页面版本已更新，请刷新页面后再试'
    for (const query of ['edition=largeNoListening', 'check=economy8']) {
      const stale = await api(`/api/draft-papers/${draftId}/pagination?${query}`)
      assert(`GET .../pagination?${query} from an old tab asks for a refresh (400)`,
        stale.status === 400 && stale.body?.error === refresh, JSON.stringify(stale))
    }
    const stalePdf = await api(`/api/draft-papers/${draftId}/print-pdf`, jsonInit('POST', { edition: 'largeNoListening' }))
    assert('POST .../print-pdf with a retired edition asks for a refresh (400)',
      stalePdf.status === 400 && stalePdf.body?.error === refresh, JSON.stringify(stalePdf).slice(0, 300))

    // ─── ④ one student render, cached, zero-write ───
    const rowsBefore = snapshotRows()
    const first = await api(`/api/draft-papers/${draftId}/pagination?product=student`)
    const second = await api(`/api/draft-papers/${draftId}/pagination?product=student`)
    assert('GET .../pagination?product=student returns the student render with a real page count',
      first.status === 200 && Number.isInteger(first.body.pageCount) && first.body.pageCount >= 1,
      JSON.stringify({ status: first.status, error: first.body?.error, pageCount: first.body?.pageCount }))
    assert('a repeat preview read reuses the same render (reused: true, byte-identical html)',
      second.body.reused === true && second.body.paginatedHtml === first.body.paginatedHtml)
    assert('the preview read is zero-write', snapshotRows() === rowsBefore)
    const pdf = await page.evaluate(async (id) => {
      const response = await fetch(`/api/draft-papers/${id}/print-pdf`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ product: 'student' }),
      })
      const bytes = new Uint8Array(await response.arrayBuffer())
      return { status: response.status, pageCount: response.headers.get('x-paper-page-count'),
        magic: String.fromCharCode(...bytes.slice(0, 4)) }
    }, draftId)
    assert('POST .../print-pdf { product: student } returns the preview render with its page count',
      pdf.status === 200 && pdf.magic === '%PDF' && pdf.pageCount === String(first.body.pageCount), JSON.stringify(pdf))

    // ─── ⑤ 前置分页 starts a new page (single-source paper) ───
    const layout = async (html) => {
      const probe = await browser.newPage()
      try {
        await probe.setContent(html, { waitUntil: 'load' })
        return await probe.evaluate(() => ({
          pages: [...document.querySelectorAll('.preview-page')].map((pageNode) =>
            [...pageNode.querySelectorAll('.question-group[data-group-id]')].map((node) => node.getAttribute('data-group-id'))),
          bodyFontSize: getComputedStyle(document.body).fontSize,
          plannedBreaks: document.querySelectorAll('[data-pdf-planned-break]').length,
        }))
      } finally {
        await probe.close()
      }
    }
    const firstPageOf = (pages, groupId) => pages.findIndex((ids) => ids.includes(groupId))
    const before = await layout(first.body.paginatedHtml)
    const pagesBefore = before.pages
    assert('the student render is 小四 (12pt = 16px) with no planned breaks',
      before.bodyFontSize === '16px' && before.plannedBreaks === 0, JSON.stringify(before))
    // A later group that currently shares its first page with an earlier group.
    const target = groupIds.slice(1).find((groupId) => pagesBefore[firstPageOf(pagesBefore, groupId)]?.[0] !== groupId)
    assert('fixture has a group that starts mid-page before 前置分页', Boolean(target), JSON.stringify(pagesBefore))
    if (target) {
      const items = (await api(`/api/draft-papers/${draftId}`)).body.draftPaper.items
      const patch = await api(`/api/draft-papers/${draftId}`, jsonInit('PATCH',
        { items: items.map((item) => ({ id: item.id, pageBreakBefore: item.groupId === target })) }))
      assert('setting 前置分页 on a reading group saves (200)', patch.status === 200, JSON.stringify(patch).slice(0, 300))
      const flagged = await api(`/api/draft-papers/${draftId}/pagination?product=student`)
      const pagesAfter = (await layout(flagged.body.paginatedHtml)).pages
      const startPage = firstPageOf(pagesAfter, target)
      assert('the flagged group starts at the top of a new page in the preview',
        flagged.status === 200 && flagged.body.reused === false && startPage > 0 && pagesAfter[startPage][0] === target,
        JSON.stringify({ target, pagesBefore, pagesAfter }))
    }

    // ─── ⑥ the workbench shows no reorder card and no PDF-version control ───
    watchRetired = true
    await page.goto(`http://127.0.0.1:${vitePort}/?view=draft-paper&draftPaperId=${draftId}`, { waitUntil: 'networkidle' })
    await page.locator('.draft-a4-sheet iframe').waitFor({ timeout: 60_000 })
    await page.waitForFunction(
      (expected) => document.querySelectorAll('.draft-paper-rail-item').length >= expected,
      groupIds.length,
      { timeout: 60_000 },
    )
    assert('no reorder-suggestion card renders', (await page.locator('.draft-reorder-suggestion').count()) === 0)
    assert('no 「PDF 版本」 control renders', (await page.getByText('PDF 版本', { exact: false }).count()) === 0)
    assert('the workbench never requests the retired reorder, pdf-editions, economy-check or edition endpoints',
      retiredRequests.length === 0, JSON.stringify(retiredRequests))

    if (pageErrors.length > 0) {
      failed += 1
      console.error(`FAIL no browser page errors expected\n  ${pageErrors.join('\n  ')}`)
    } else {
      pass('no browser page errors during the draft-paper-v2 flow')
    }
  } finally {
    await page.close()
    for (const child of children.reverse()) {
      try {
        process.kill(-child.pid, 'SIGTERM')
      } catch {
        child.kill('SIGTERM')
      }
    }
    if (existsSync(tempRoot)) rmSync(tempRoot, { recursive: true, force: true })
  }
}

async function main() {
  await runPhaseA()

  const browser = await chromium.launch({ headless: true, channel: 'chromium' })
  try {
    await runPhaseB(browser)
  } finally {
    await browser.close()
  }

  console.log(`\n${passed} passed, ${failed} failed`)
  if (failed > 0) process.exitCode = 1
}

main()
  .catch((error) => {
    console.error(error)
    process.exitCode = 1
  })
  .finally(() => {
    // Explicit exit — same documented fix as verify-a3-imposition.mjs's own
    // main().finally(): detached process groups can leave dangling fds/
    // handles alive even after every child is killed.
    process.exit(process.exitCode || 0)
  })
