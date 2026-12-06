#!/usr/bin/env node
// reorder-suggest (docs/cuts/reorder-suggest/plan.md): verifies the plan's
// 施工契约 1-4 acceptance shape.
//
// NOT registered in verify-ci.mjs (scripts/README.md "Runs in CI?" = no): it
// launches the shared full Chromium, so it runs as its own step after the
// Chromium install, like scripts/verify-a3-imposition.mjs.
//
// draft-paper-v2 step 1 retired the reorder-suggestion card, its route and the
// pure reorderSuggestion.mjs module. The script keeps its name for the CI
// wiring and now proves the retirement and its replacement on one live harness
// (confirmed Canonical paper 2026-i reading A-D, plus 2024-i reading A-B):
//   ③ GET .../reorder-suggestion and .../pdf-editions are gone (404); an old
//     tab's pagination ?edition= / ?check=economy8 and print-pdf { edition }
//     get a 400 asking for a refresh.
//   ④ GET .../pagination?product=student is one cached, zero-write render with
//     the 小四 student layout and no planned breaks; print-pdf { product:
//     'student' } returns the same render with its x-paper-page-count.
//   ⑤ 前置分页 on a group that starts mid-page moves it to the top of a new page.
//   ⑥ the workbench renders no reorder card or 「PDF 版本」 control and never
//     requests the retired endpoints.
//   ⑦ 前置分页 also holds in a mixed-source draft (groups from two source papers).
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'

import { seedConfirmedCanonicalDraftFixture } from './lib/canonicalDraftE2eFixture.mjs'

// BUB-376 第 4 步：左栏是 72px 页轨，题组列表在「目录」浮层里。顺序读页轨的 data-draft-order / data-draft-item-order；
// 上移 / 下移 / 移除在每一行的「…」里，做完按 Esc 关上目录（不挡卷面）。
async function tocAction(page, itemId, label) {
  if (!(await page.locator('.draft-toc').count())) await page.getByRole('button', { name: '目录', exact: true }).click()
  const row = page.locator(`.draft-toc [data-flip-key="${itemId}"]`)
  await row.hover()
  await row.locator('.draft-toc-row-more').click()
  await page.getByRole('menuitem', { name: label, exact: true }).click()
  await page.keyboard.press('Escape')
  await page.locator('.draft-toc').waitFor({ state: 'detached' })
}
const railItemOrder = (page) => page.evaluate(() => (document.querySelector('.draft-page-rail')?.dataset.draftItemOrder ?? '').split(' ').filter(Boolean))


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

console.log('reorder-suggest verify: draft-paper-v2 retirement and 前置分页 (live)')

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
  // A second source paper in the same bank, for the mixed-source 前置分页 case.
  const { groupIds: otherPaperGroupIds } = seedConfirmedCanonicalDraftFixture({
    repositoryRoot: rootDir,
    bankDbPath: dbPath,
    paperAssetsDir,
    paperId: 'paper-2024-i',
    groupIds: ['group-2024-i-reading-a', 'group-2024-i-reading-b'],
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
    await page.goto(`http://127.0.0.1:${vitePort}/?view=draft-paper&draftPaperId=${draftId}&surface=print`, { waitUntil: 'networkidle' })
    await page.locator('.draft-a4-sheet iframe').waitFor({ timeout: 60_000 })
    await page.waitForFunction(
      (expected) => (document.querySelector('.draft-page-rail')?.dataset.draftOrder ?? '').split(' ').filter(Boolean).length >= expected,
      groupIds.length,
      { timeout: 60_000 },
    )
    assert('no reorder-suggestion card renders', (await page.locator('.draft-reorder-suggestion').count()) === 0)
    assert('no 「PDF 版本」 control renders', (await page.getByText('PDF 版本', { exact: false }).count()) === 0)
    assert('the workbench never requests the retired reorder, pdf-editions, economy-check or edition endpoints',
      retiredRequests.length === 0, JSON.stringify(retiredRequests))

    // ─── ⑦ 前置分页 also starts a new page in a mixed-source draft (two source papers) ───
    for (const groupId of otherPaperGroupIds) {
      const added = await api('/api/draft-papers/current/items', jsonInit('POST', { groupId }))
      assert(`second-paper group ${groupId} added to the same draft`, added.status === 201,
        `${added.status} ${JSON.stringify(added.body).slice(0, 200)}`)
    }
    const mixedItems = (await api(`/api/draft-papers/${draftId}`)).body.draftPaper.items
    const cleared = await api(`/api/draft-papers/${draftId}`, jsonInit('PATCH',
      { items: mixedItems.map((item) => ({ id: item.id, pageBreakBefore: false })) }))
    assert('clearing 前置分页 on the mixed draft saves (200)', cleared.status === 200, JSON.stringify(cleared).slice(0, 300))
    const mixedGroupIds = mixedItems.map((item) => item.groupId)
    assert('the draft now mixes two source papers',
      mixedGroupIds.some((id) => id.startsWith('group-2026-i-')) && mixedGroupIds.some((id) => id.startsWith('group-2024-i-')),
      JSON.stringify(mixedGroupIds))
    const mixedBefore = await api(`/api/draft-papers/${draftId}/pagination?product=student`)
    assert('the mixed-source student render succeeds', mixedBefore.status === 200,
      JSON.stringify({ status: mixedBefore.status, error: mixedBefore.body?.error }))
    const mixedPagesBefore = mixedBefore.status === 200 ? (await layout(mixedBefore.body.paginatedHtml)).pages : []
    const mixedTarget = mixedGroupIds.slice(1).find((groupId) =>
      mixedPagesBefore[firstPageOf(mixedPagesBefore, groupId)]?.[0] !== groupId)
    assert('mixed draft has a group that starts mid-page before 前置分页', Boolean(mixedTarget), JSON.stringify(mixedPagesBefore))
    if (mixedTarget) {
      const flagMixed = await api(`/api/draft-papers/${draftId}`, jsonInit('PATCH',
        { items: mixedItems.map((item) => ({ id: item.id, pageBreakBefore: item.groupId === mixedTarget })) }))
      assert('setting 前置分页 on the mixed draft saves (200)', flagMixed.status === 200, JSON.stringify(flagMixed).slice(0, 300))
      const mixedFlagged = await api(`/api/draft-papers/${draftId}/pagination?product=student`)
      const mixedPagesAfter = mixedFlagged.status === 200 ? (await layout(mixedFlagged.body.paginatedHtml)).pages : []
      const mixedStart = firstPageOf(mixedPagesAfter, mixedTarget)
      assert('in the mixed-source draft the flagged group starts at the top of a new page',
        mixedFlagged.status === 200 && mixedStart > 0 && mixedPagesAfter[mixedStart][0] === mixedTarget,
        JSON.stringify({ mixedTarget, mixedPagesBefore, mixedPagesAfter }))
    }

    // ─── ⑧ BUB-325: the workbench opens on the paper page's sheet; only A4 / A3 paginate ───
    {
      const apiRequests = []
      const track = (request) => {
        const { pathname } = new URL(request.url())
        if (pathname.startsWith('/api/')) apiRequests.push(`${request.method()} ${pathname}`)
      }
      page.on('request', track)
      const sheetOrder = () => page.evaluate(() => [...document.querySelectorAll('[data-draft-sheet] [data-paper-browse-anchor]')]
        .map((node) => node.getAttribute('data-paper-browse-anchor')).filter((id) => !id.startsWith('sheet-part-')))
      await page.goto(`http://127.0.0.1:${vitePort}/?view=draft-paper&draftPaperId=${draftId}`, { waitUntil: 'domcontentloaded' })
      await page.waitForFunction((expected) => document.querySelectorAll('[data-draft-sheet] [data-paper-browse-anchor^="group-"]').length >= expected,
        mixedGroupIds.length, { timeout: 60_000 })
      const opened = await sheetOrder()
      assert('the draft opens on the sheet, in draft order, with no paged preview',
        JSON.stringify(opened) === JSON.stringify(mixedGroupIds) && (await page.locator('.draft-a4-sheet iframe').count()) === 0,
        JSON.stringify({ opened, mixedGroupIds }))
      const sheetFont = await page.evaluate(() => getComputedStyle(document.querySelector('[data-draft-sheet] .paper-browse-zoom')).fontSize)
      assert('the sheet uses the paper page type size, not the shrunk print', sheetFont === '14px', sheetFont)
      // BUB-376 第 2 步：每组一个选中框；工具条只跟着选中的那一组出现，先点一下第一组。
      await page.waitForFunction((expected) => new Set([...document.querySelectorAll('.draft-selection-ring')].map(r => r.dataset.ringGroupId)).size >= expected,
        mixedGroupIds.length, { timeout: 15_000 })
      await page.locator(`[data-draft-sheet] [data-paper-browse-anchor="${mixedGroupIds[0]}"]`).click({ position: { x: 40, y: 12 } })
      await page.locator('.draft-object-toolbar-anchor').waitFor({ state: 'attached', timeout: 5_000 })
      // Owner 2026-12-06 上手后：工具条挪到卷面上方一条，不再贴着组；这里改量选中框是不是落在工具条写的那一组上。
      const toolsMatch = async (surfaceSelector) => page.evaluate((selector) => {
        const anchor = document.querySelector('.draft-object-toolbar-anchor')
        const tools = anchor && document.querySelector(`.draft-selection-ring[data-state="selected"][data-ring-group-id="${CSS.escape(anchor.getAttribute('data-draft-tools-group-id'))}"]`)
        const groupId = anchor?.getAttribute('data-draft-tools-group-id')
        const frame = document.querySelector('.draft-a4-sheet iframe')
        const target = selector === 'sheet'
          ? document.querySelector(`[data-draft-sheet] [data-paper-browse-anchor="${CSS.escape(groupId)}"]`)
          : frame?.contentDocument?.querySelector(`[data-group-id="${CSS.escape(groupId)}"]`)
        if (!tools || !target) return null
        const targetTop = selector === 'sheet' ? target.getBoundingClientRect().top
          : frame.getBoundingClientRect().top + target.getBoundingClientRect().top * (frame.getBoundingClientRect().height / frame.offsetHeight)
        return Math.abs(tools.getBoundingClientRect().top - targetTop)
      }, surfaceSelector)
      const sheetToolsGap = await toolsMatch('sheet')
      assert('group tools sit at their group on the sheet', sheetToolsGap !== null && sheetToolsGap < 48, String(sheetToolsGap))
      assert('opening the draft asks for no pagination',
        !apiRequests.some((entry) => entry.includes('/pagination')), JSON.stringify(apiRequests))

      apiRequests.length = 0
      await tocAction(page, (await railItemOrder(page))[0], '下移')
      await page.waitForFunction((first) => {
        const ids = [...document.querySelectorAll('[data-draft-sheet] [data-paper-browse-anchor^="group-"]')]
          .map((node) => node.getAttribute('data-paper-browse-anchor'))
        return ids[1] === first
      }, mixedGroupIds[0], { timeout: 5_000 })
      await page.waitForLoadState('networkidle')
      assert('a reorder redraws the sheet without pagination or new slices',
        !apiRequests.some((entry) => entry.includes('/pagination') || entry.includes('/paper-browse/slice')),
        JSON.stringify(apiRequests))

      await page.getByRole('radio', { name: 'A4 散页' }).click()
      await page.locator('.draft-a4-sheet iframe').waitFor({ timeout: 120_000 })
      await page.waitForFunction(() => document.querySelector('.draft-a4-sheet iframe')?.contentDocument?.querySelector('.preview-page'),
        undefined, { timeout: 120_000 })
      assert('A4 asks the server to paginate once', apiRequests.filter((entry) => entry.includes('/pagination')).length === 1,
        JSON.stringify(apiRequests))
      await page.getByRole('radio', { name: '卷面' }).click()
      await page.waitForFunction(() => document.querySelector('[data-draft-sheet] [data-paper-browse-anchor^="group-"]'), undefined, { timeout: 15_000 })
      await page.getByRole('radio', { name: 'A4 散页' }).click()
      await page.locator('.draft-a4-sheet iframe').waitFor({ timeout: 15_000 })
      await page.waitForFunction(() => document.querySelector('.draft-a4-sheet iframe')?.contentDocument?.querySelector('.preview-page'),
        undefined, { timeout: 15_000 })
      await page.frameLocator('.draft-a4-sheet iframe:not(.draft-preview-loader)').locator('[data-group-id]').first().click()
      const printToolsGap = await page.waitForFunction(() => document.querySelector('.draft-object-toolbar-anchor'), undefined, { timeout: 15_000 })
        .then(() => toolsMatch('print'))
      assert('back on A4 the group tools are measured on the print again', printToolsGap !== null && printToolsGap < 48,
        JSON.stringify({ printToolsGap, tools: await page.locator('.draft-object-toolbar-anchor').count(),
          frameGroups: await page.evaluate(() => document.querySelector('.draft-a4-sheet iframe')?.contentDocument?.querySelectorAll('[data-group-id]').length) }))
      // A change on the print loads the new pages out of sight; the shown page never goes blank.
      await page.evaluate(() => {
        window.__printSamples = []
        const run = (window.__printSampleRun = (window.__printSampleRun || 0) + 1)
        const tick = () => {
          if (window.__printSampleRun !== run) return
          const doc = document.querySelector('.draft-a4-sheet iframe:not(.draft-preview-loader):not(.draft-preview-leaving)')?.contentDocument
          window.__printSamples.push({ frames: document.querySelectorAll('.draft-a4-sheet iframe').length,
            text: (doc?.body?.innerText || '').length, ready: doc?.readyState, fonts: doc?.fonts?.status })
          if (!window.__stopPrintSamples) requestAnimationFrame(tick)
        }
        tick()
      })
      apiRequests.length = 0
      await tocAction(page, (await railItemOrder(page))[0], '下移')
      await page.waitForFunction(() => document.querySelectorAll('.draft-a4-sheet iframe').length === 2, undefined, { timeout: 120_000 })
      await page.waitForFunction(() => document.querySelectorAll('.draft-a4-sheet iframe').length === 1, undefined, { timeout: 30_000 })
      const samples = await page.evaluate(() => { window.__stopPrintSamples = true; return window.__printSamples })
      const blank = samples.filter((sample) => sample.text < 200 || sample.ready !== 'complete' || sample.fonts !== 'loaded')
      assert('a print change swaps in loaded pages without a blank or unstyled flash',
        samples.length > 0 && blank.length === 0 && apiRequests.filter((entry) => entry.includes('/pagination')).length === 1,
        JSON.stringify({ samples: samples.length, blank: blank.slice(0, 3), apiRequests }))
      // Switching paper type keeps the old page in a frame of its own type until the new one swaps in.
      for (const [label, a3] of [['A3 对折', true], ['A4 散页', false]]) {
        await page.evaluate(() => {
          window.__stopPrintSamples = false
          window.__printSamples = []
          const run = (window.__printSampleRun = (window.__printSampleRun || 0) + 1)
          // 每一轮取样自己一个号：上一轮最后一帧晚到时不往这一轮里塞样本（第 3 步旧页多留 120ms 淡走，碰上过）。
          const tick = () => {
            if (window.__printSampleRun !== run) return
            const box = document.querySelector('.draft-a4-sheet')
            const frame = document.querySelector('.draft-a4-sheet iframe:not(.draft-preview-loader):not(.draft-preview-leaving)')
            const doc = frame?.contentDocument
            const frameA3 = Boolean(doc?.querySelector('.a3-face'))
            // The frame is wider than the paper (a shadow gutter each side); measure the paper itself.
            const paper = doc?.querySelector(frameA3 ? '.a3-face-paper' : '.preview-page')
            const scale = frame ? frame.getBoundingClientRect().width / frame.offsetWidth : 1
            const paperLeft = frame && paper ? frame.getBoundingClientRect().left + paper.getBoundingClientRect().left * scale : 0
            const paperWidth = paper ? paper.getBoundingClientRect().width * scale : 0
            window.__printSamples.push({ text: (doc?.body?.innerText || '').length, ready: doc?.readyState,
              overflow: paper && box ? paperLeft + paperWidth - box.getBoundingClientRect().right : 0,
              widthGap: paper && box ? box.clientWidth - paperWidth : 0,
              a3: frameA3,
              chromeMatches: frameA3 === box?.classList.contains('is-a3') })
            if (!window.__stopPrintSamples) requestAnimationFrame(tick)
          }
          tick()
        })
        await page.getByRole('radio', { name: label }).click()
        await page.waitForFunction((wantA3) => {
          const frames = document.querySelectorAll('.draft-a4-sheet iframe')
          return frames.length === 1 && Boolean(frames[0].contentDocument?.querySelector('.a3-face')) === wantA3
        }, a3, { timeout: 120_000 })
        await page.waitForTimeout(300)
        const switchSamples = await page.evaluate(() => { window.__stopPrintSamples = true; return window.__printSamples })
        const bad = switchSamples.filter((sample) => sample.text < 200 || sample.ready !== 'complete' || sample.overflow > 2 || !sample.chromeMatches || (sample.a3 && sample.widthGap > 4))
        assert(`switching to ${label} keeps the old page in its own frame until the new one swaps in`,
          switchSamples.length > 0 && bad.length === 0, JSON.stringify({ samples: switchSamples.length, bad: bad.slice(0, 3) }))
      }
      // The print frame's shadow gutter must never widen the page (mid-width desks have only 24px padding).
      const viewport = page.viewportSize()
      const widths = {}
      for (const width of [950, 1000, 1030, 1060, 1440]) {
        await page.setViewportSize({ width, height: 900 })
        await page.waitForTimeout(250)
        widths[width] = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
      }
      if (viewport) await page.setViewportSize(viewport)
      assert('the print frame never adds horizontal page overflow at mid widths',
        Object.values(widths).every((overflow) => overflow <= 0), JSON.stringify(widths))
      page.off('request', track)
    }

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
