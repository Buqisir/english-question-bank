#!/usr/bin/env node
// Real React DOM, real service fetches, synthetic API only. No database/server.
// BASELINE_REF=46c212ce... runs the same regressions against the prior PR source.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from '../app/node_modules/vite/dist/node/index.js'
import { chromium } from '../app/node_modules/playwright/index.mjs'
import { draftEditFingerprint } from '../shared/draftEditFingerprint.mjs'

// BUB-376 第 2 步：题组工具条只跟着选中的那一组出现，先在卷面上点一下那一组。
async function selectGroup(page, index) {
  await page.frameLocator('iframe[title="草稿卷 A4 预览"]').locator('[data-group-id]').nth(index).click()
  await page.locator('.draft-object-toolbar-anchor .draft-group-remove').waitFor()
}

// 左栏是页轨，上移 / 下移 / 移除在可钉住的「结构」栏每一行的「…」里（草稿卷第二轮 2026-12-10；以前是「目录」浮层）；
// 顺序从页轨的 data-draft-item-order 读。
async function openToc(page) {
  if (!(await page.locator('.draft-structure-panel[data-open="true"]').count())) await page.locator('.draft-page-rail-structure').click()
  await page.locator('.draft-structure-panel[data-open="true"] .draft-toc-row').first().waitFor()
}
// 换草稿卷：卷名旁的 ▾（最近草稿卷），2026-12-10 起；以前在「学生」弹层的下拉框里。
async function switchDraft(page, id) {
  await page.locator('.draft-recent-menu-trigger').click()
  await page.locator('.eqb-menu-item', { hasText: `Draft ${id}` }).click()
}
async function tocAction(page, itemId, label) {
  await openToc(page)
  const row = page.locator(`.draft-structure-panel [data-flip-key="${itemId}"]`)
  await row.hover()
  await row.locator('.draft-toc-row-more').click()
  await page.getByRole('menuitem', { name: label, exact: true }).click()
}
// 结构栏钉住时页轨让位不在页面上，顺序从结构栏的行读。
const railItemOrder = (page) => page.evaluate(() => {
  const rail = document.querySelector('.draft-page-rail')
  if (rail) return (rail.dataset.draftItemOrder ?? '').split(' ').filter(Boolean)
  return [...document.querySelectorAll('.draft-structure-panel .draft-toc-row, .draft-phone-structure .draft-toc-row')].map(row => row.dataset.flipKey).filter(Boolean)
})

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const baseline = process.env.BASELINE_REF
const baselinePaths = [
  'app/src/App.tsx',
  'app/src/features/draft-paper/DraftPaperWorkbench.tsx',
  'app/src/features/draft-paper/DraftPaperRail.tsx',
  'app/src/features/draft-paper/DraftPaperWorkbench.css',
  'app/src/features/paper-browse/PaperBrowsePage.tsx',
  'app/src/services/draftPapers.ts',
]
const baselineSources = new Map(baseline ? baselinePaths.map(source => [
  path.join(root, source),
  execFileSync('git', ['show', `${baseline}:${source}`], { cwd: root, encoding: 'utf8' }),
]) : [])
const server = await createServer({
  root: path.join(root, 'app'),
  server: { port: 0, host: '127.0.0.1' },
  plugins: [{
    name: 'draft-switch-regression', enforce: 'pre',
    load(id) { return baselineSources.get(id) },
    configureServer(vite) {
      vite.middlewares.use('/draft-switch-test', async (req, res, next) => {
        if (req.url.includes('?')) return next()
        res.setHeader('content-type', 'text/html')
        res.end(await vite.transformIndexHtml('/draft-switch-test', `<div id="root"></div><script type="module">
          import React from 'react';
          import { createRoot } from 'react-dom/client';
          import '/src/index.css';
          import '/src/App.css';
          import { DraftPaperWorkbench } from '/src/features/draft-paper/DraftPaperWorkbench.tsx';
          // These regressions drive the print surface's group tools; the default 卷面 needs the
          // paper-browse API, which this synthetic harness does not serve (BUB-325).
          history.replaceState(null, '', location.pathname + '?surface=print');
          const root = createRoot(document.getElementById('root'));
          window.renderDraft = id => root.render(React.createElement(DraftPaperWorkbench, {
            draftPaperId: id, onBackToWorkbench() {}, shellNav: {user: null, onLogout() {}},
            questionGroupById: new Map([['candidate', {id:'candidate'}]])
          }));
          window.renderDraft('A');
        </script>`))
      })
    },
  }],
})
await server.listen()
const browser = await chromium.launch({ headless: true, channel: 'chromium' })
const url = `http://127.0.0.1:${server.httpServer.address().port}/draft-switch-test`
const item = (id, n) => ({ id: `${id}-${n}`, draftPaperId: id, groupId: `group-${id}-${n}`, orderIndex: n,
  pageBreakBefore: false, printReady: true, questionGroup: { id: `group-${id}-${n}`, title: `Group ${id} ${n}`, groupType: 'reading', questionCount: 1 } })
const paper = id => ({ id, title: `Draft ${id}`, items: [item(id, 1), item(id, 2)], itemCount: 2,
  totalQuestions: 2, printForm: 'a4', printHtml: '', studentLabel: null })
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r }); return { promise, resolve } }
const settle = page => page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))))
let failures = 0

async function scenario(kind, switchPath, timing) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } })
  page.setDefaultTimeout(8000)
  page.setDefaultNavigationTimeout(60_000) // 冷启动第一次开页要现编译，机器忙时不止几秒（BUB-764）
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })
  const mutationStarted = deferred(), mutationRelease = deferred(), mutationDone = deferred()
  const bStarted = deferred(), bRelease = deferred()
  const writes = []
  const papers = new Map([['A', paper('A')], ['B', paper('B')]])
  const retiredReads = []
  let gated = false
  await page.route('**/api/**', async route => {
    const request = route.request(), pathname = new URL(request.url()).pathname
    const method = request.method()
    const id = pathname.split('/')[3]
    const data = papers.get(id) ?? paper(id)
    const json = value => route.fulfill({ json: value })
    if (pathname.includes('similar')) return json({ seedProfile: {groupType: 'reading'}, results: [{ groupId: 'candidate', title: 'reading.b', reasons: [] }], poolStats: { totalInPool: 1, returned: 1 } })
    if (method !== 'GET') {
      writes.push({ pathname, method, body: request.postDataJSON() })
      if (!gated && (kind === 'replace' ? method === 'POST' : kind === 'delete' ? method === 'DELETE' : method === 'PATCH')) {
        gated = true
        mutationStarted.resolve()
        await mutationRelease.promise
        if (timing === 'error') {
          await route.fulfill({ status: 500, json: { error: 'Synthetic delayed failure' } })
          mutationDone.resolve()
          return
        }
      }
      if (pathname.endsWith('/replace')) {
        const body = request.postDataJSON()
        const oldItemId = pathname.split('/').at(-2)
        assert.equal(body.expectedFingerprint, draftEditFingerprint(data))
        assert.match(body.replacementItemId, /^draft-item-[a-f0-9-]{36}$/)
        data.items = data.items.map(entry => entry.id === oldItemId
          ? { ...entry, id: body.replacementItemId, groupId: body.targetGroupId }
          : entry)
        await json({ draftPaper: data })
      } else if (method === 'DELETE') {
        const removed = data.items.find(i => i.id === pathname.split('/').at(-1)) || data.items[0]
        data.items = data.items.filter(i => i.id !== removed.id)
        await json({ draftPaper: data, removed: { ...removed, itemId: removed.id } })
      } else if (pathname.endsWith('/restore')) {
        const body = request.postDataJSON()
        data.items.splice(body.orderIndex - 1, 0, { ...item(id, 1), groupId: body.groupId })
        await json({ draftPaper: data })
      } else if (pathname.endsWith('/items')) {
        data.items.push({ ...item(id, 3), groupId: 'candidate' })
        await json({ draftPaper: data })
      } else {
        const body = request.postDataJSON()
        if (body.items) {
          if (body.expectedFingerprint) assert.equal(body.expectedFingerprint, draftEditFingerprint(data))
          data.items = body.items.map((i, index) => ({ ...data.items.find(entry => entry.id === i.id), orderIndex: index + 1 }))
        }
        await json({ draftPaper: data })
      }
      if (kind !== 'replace' || method === 'DELETE' || pathname.endsWith('/replace')) mutationDone.resolve()
      return
    }
    if (pathname === '/api/draft-papers') return json({ draftPapers: [paper('A'), paper('B')] })
    if (pathname.endsWith('/pagination')) return json({ paginatedHtml: `<html><body><div class="preview-page" style="height:1100px">${data.items.map(i => `<section data-group-id="${i.groupId}" style="height:200px">${i.groupId}</section>`).join('')}</div></body></html>`, pageCount: 1,
      pageBreakSuggestions: id === 'A' ? [{ groupId: 'group-A-1', itemId: 'A-1', reason: 'Synthetic break.' }] : [] })
    // draft-paper-v2 step 1 retired these reads; the workbench must not ask.
    if (/\/(reorder-suggestion|pdf-editions)$/.test(pathname)) retiredReads.push(pathname)
    if (id === 'B') { bStarted.resolve(); await bRelease.promise }
    return json({ draftPaper: data })
  })
  try {
    await page.goto(url)
    await selectGroup(page, 0)
    if (kind === 'delete') {
      await page.locator('.draft-object-toolbar-anchor').getByRole('button', { name: '移除', exact: true }).click()
    }
    // draft-paper-v2 step 1 removed the reorder-suggestion card; its PATCH path
    // is now covered by the teacher's own 「下移」 (same PATCH, no undo offered).
    if (kind === 'move') {
      await page.locator('.draft-object-toolbar-anchor').getByRole('button', { name: '下移', exact: true }).click()
    }
    if (kind === 'replace') {
      await page.getByRole('button', { name: '换篇：换一篇相似篇章', exact: true }).first().click()
      if (!baseline) assert.equal(await page.locator('.similar-rcard-title').innerText(), '阅读 B')
      await page.getByRole('button', { name: '⇄ 替换这篇', exact: true }).click()
    }
    await mutationStarted.promise
    if (timing !== 'same') {
      if (switchPath === 'prop') await page.evaluate(() => window.renderDraft('B'))
      else {
        await switchDraft(page, 'B')
      }
      await bStarted.promise
      if (timing !== 'before') {
        bRelease.resolve()
        await page.locator('.topbar-page-title').filter({ hasText: 'Draft B' }).waitFor()
      }
      if (timing === 'return') {
        if (switchPath === 'prop') await page.evaluate(() => window.renderDraft('A'))
        else await switchDraft(page, 'A')
      }
    }
    mutationRelease.resolve()
    await mutationDone.promise
    if (timing === 'return') await page.locator('.topbar-page-title').filter({ hasText: 'Draft A' }).waitFor()
    await settle(page)
    if (timing === 'before') { bRelease.resolve(); await page.locator('.topbar-page-title').filter({ hasText: 'Draft B' }).waitFor() }
    await settle(page)
    // Exercise any stale undo that reappears, then inspect its actual API target.
    // 上移 / 下移 never offers undo; 移出 and 换篇 do, only for their own draft.
    const undo = page.locator('.draft-undo-toast[data-visible="true"] button').filter({ hasText: '撤销' })
    const staleUndo = await undo.count()
    if (staleUndo) { await undo.first().click(); await settle(page) }
    assert.equal(writes.filter(w => w.pathname.startsWith('/api/draft-papers/B')).length, 0, 'A mutation or undo must never write B')
    assert.equal(staleUndo, timing === 'same' && kind !== 'move' ? 1 : 0, 'only the original draft generation may offer undo')
    if (timing === 'same') {
      const last = writes.at(-1)
      if (kind === 'replace' && !baseline) {
        assert.equal(writes.length, 2, 'replace and undo each issue exactly one business request')
        assert.equal(writes[0].pathname, '/api/draft-papers/A/items/A-1/replace')
        assert.equal(last.pathname, `/api/draft-papers/A/items/${writes[0].body.replacementItemId}/replace`)
        assert.equal(last.body.targetGroupId, 'group-A-1')
        assert.notEqual(last.body.expectedFingerprint, writes[0].body.expectedFingerprint)
      } else {
        assert.equal(last.pathname, kind === 'move' ? '/api/draft-papers/A' : '/api/draft-papers/A/items/restore')
        if (kind === 'move') assert.deepEqual(last.body.items.map(i => i.id), ['A-2', 'A-1'])
        else assert.deepEqual(last.body, { groupId: 'group-A-1', orderIndex: 1, pageBreakBefore: false })
      }
    }
    assert.deepEqual(retiredReads, [], 'the workbench never reads the retired reorder-suggestion or pdf-editions endpoints')
    assert.equal(await page.locator('.topbar-page-title').innerText(), ['same', 'return'].includes(timing) ? 'Draft A' : 'Draft B', 'late response must not replace the selected draft')
    assert.equal(await page.locator('.draft-save-status.error').count(), 0)
    assert.deepEqual(errors.filter(e => timing !== 'error' || !e.includes('500')), [])
    console.log(`PASS ${kind} / ${switchPath} / ${timing}; correct draft, undo ownership and API targets`)
  } catch (error) {
    failures++
    console.error(`FAIL ${kind} / ${switchPath} / ${timing}: ${error.message}; writes=${JSON.stringify(writes)}; browser=${errors.join(';')}; DOM=${await page.locator('body').innerText()}`)
  } finally {
    mutationRelease.resolve(); bRelease.resolve()
    await page.close()
  }
}

// Regression guard for the recent-draft dropdown-switch fetch failure path
// (PR390 reused the route-level load-error surface there, unmounting a still-
// intact previous draft into the bare "not found" screen). A failed in-
// component switch must keep the previous draft mounted and surface the
// failure through the save-level error indicator instead. Runs only against
// the current source: a BASELINE_REF run exercises the pre-fix behavior, so
// this scenario is skipped there to keep the baseline comparison meaningful.
async function failedSwitchFetchScenario() {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } })
  page.setDefaultTimeout(8000)
  page.setDefaultNavigationTimeout(60_000) // 冷启动第一次开页要现编译，机器忙时不止几秒（BUB-764）
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })
  const writes = []
  let switchGetCount = 0
  await page.route('**/api/**', async route => {
    const request = route.request(), pathname = new URL(request.url()).pathname
    const method = request.method()
    const id = pathname.split('/')[3]
    const data = paper(id)
    const json = value => route.fulfill({ json: value })
    if (pathname.includes('similar')) return json({ seedProfile: {groupType: 'reading'}, results: [{ groupId: 'candidate', title: 'reading.b', reasons: [] }], poolStats: { totalInPool: 1, returned: 1 } })
    if (method !== 'GET') {
      writes.push({ pathname, method, body: request.postDataJSON() })
      return json({ draftPaper: data })
    }
    if (pathname === '/api/draft-papers') return json({ draftPapers: [paper('A'), paper('B')] })
    if (pathname.endsWith('/pagination')) return json({ paginatedHtml: `<html><body><div class="preview-page" style="height:1100px">${data.items.map(i => `<section data-group-id="${i.groupId}" style="height:200px">${i.groupId}</section>`).join('')}</div></body></html>`, pageCount: 1, pageBreakSuggestions: [] })
    // The dropdown switch target B always 500s on the switch GET.
    if (id === 'B') { switchGetCount++; return route.fulfill({ status: 500, json: { error: 'Synthetic switch-fetch failure' } }) }
    return json({ draftPaper: data })
  })
  try {
    await page.goto(url)
    await selectGroup(page, 0)
    const urlBefore = new URL(page.url()).search
    // Switch to B via the in-component dropdown (the buggy path).
    await switchDraft(page, 'B')
    // Wait for the save-level failure copy to render (auto-waits, and will
    // time out — surfacing a regression — if the fix resorts to loadStatus).
    await page.waitForFunction(
      () => /切换草稿卷没成功/.test(document.querySelector('.draft-save-error')?.textContent || ''),
    )
    await settle(page)
    // The previous draft A must remain mounted.
    assert.equal(await page.locator('.topbar-page-title').innerText(), 'Draft A', 'previous draft stays mounted after failed switch fetch')
    // The load-level "not found" screen must NOT be shown.
    assert.equal(await page.locator('.draft-error').count(), 0, 'failed switch must not surface the load-level error screen')
    // The save-level error MUST be surfaced in the topbar save status (2026-12-10: the ⋯ trigger is gone).
    assert.equal(await page.locator('.draft-save-status.error').count(), 1, 'failed switch surfaces a save-level error in the topbar')
    // The save-status row shows the switch-failure copy.
    const saveStatusText = await page.locator('.draft-save-error').innerText()
    assert(/切换草稿卷没成功/.test(saveStatusText), `save-status shows the switch failure copy: ${saveStatusText}`)
    // The URL must NOT have advanced to draft B (pushState only runs on success).
    const urlAfter = new URL(page.url()).search
    assert(!urlAfter.includes('draftPaperId=B'), `URL stays at the previous draft after failed switch fetch: ${urlAfter}`)
    assert.equal(writes.length, 0, 'no mutation writes during a failed switch')
    assert.equal(switchGetCount, 1, 'the switch fetch to B was attempted exactly once')
    // The only console errors are describeError's devtools trace (the
    // original error) plus Chrome's auto-log of the failed resource, never
    // an unhandled rejection or a real crash.
    const unexpected = errors.filter(e => !e.includes('500') && !e.includes('切换草稿卷') && !e.includes('Synthetic switch-fetch failure'))
    assert.deepEqual(unexpected, [], `no unexpected console errors: ${errors.join(';')}`)
    console.log('PASS failed-switch-fetch / select; previous draft mounted, save-error surfaced, URL consistent')
  } catch (error) {
    failures++
    console.error(`FAIL failed-switch-fetch / select: ${error.message}; switchGetCount=${switchGetCount}; writes=${JSON.stringify(writes)}; browser=${errors.join(';')}; DOM=${await page.locator('body').innerText()}`)
  } finally {
    await page.close()
  }
}

// Two-phase recovery (T10): a failed switch leaves A mounted + URL at A; the
// browser Back button keeps A (no stranded error screen); then a successful
// switch to B loads B and advances the URL. Runs against the real component
// in real Chromium, executing the manual back-button/URL-consistency flow.
async function failedSwitchFetchRecoveryScenario() {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } })
  page.setDefaultTimeout(8000)
  page.setDefaultNavigationTimeout(60_000) // 冷启动第一次开页要现编译，机器忙时不止几秒（BUB-764）
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })
  let bFails = true
  let switchGetCount = 0
  await page.route('**/api/**', async route => {
    const request = route.request(), pathname = new URL(request.url()).pathname
    const method = request.method()
    const id = pathname.split('/')[3]
    const data = paper(id)
    const json = value => route.fulfill({ json: value })
    if (pathname.includes('similar')) return json({ seedProfile: {groupType: 'reading'}, results: [{ groupId: 'candidate', title: 'reading.b', reasons: [] }], poolStats: { totalInPool: 1, returned: 1 } })
    if (method !== 'GET') return json({ draftPaper: data })
    if (pathname === '/api/draft-papers') return json({ draftPapers: [paper('A'), paper('B')] })
    if (pathname.endsWith('/pagination')) return json({ paginatedHtml: `<html><body><div class="preview-page" style="height:1100px">${data.items.map(i => `<section data-group-id="${i.groupId}" style="height:200px">${i.groupId}</section>`).join('')}</div></body></html>`, pageCount: 1, pageBreakSuggestions: [] })
    if (id === 'B') {
      switchGetCount++
      if (bFails) return route.fulfill({ status: 500, json: { error: 'Synthetic switch-fetch failure' } })
    }
    return json({ draftPaper: data })
  })
  try {
    await page.goto(url)
    await selectGroup(page, 0)
    // 1. Failed switch to B → previous draft A stays mounted, save-level error,
    //    no load-level "not found" screen, URL stays at A (fix made pushState
    //    success-only, so no stranding B history entry is ever created).
    await switchDraft(page, 'B')
    await page.waitForFunction(() => /切换草稿卷没成功/.test(document.querySelector('.draft-save-error')?.textContent || ''))
    await settle(page)
    assert.equal(await page.locator('.topbar-page-title').innerText(), 'Draft A', 'A stays mounted after failed switch')
    assert.equal(await page.locator('.draft-error').count(), 0, 'no load-level error screen after failed switch')
    assert(!new URL(page.url()).search.includes('draftPaperId=B'), 'URL stays at A after failed switch (no stranding entry)')
    // 2. The workbench is still usable: unblock B and a successful switch loads
    //    B and advances the URL — proving the failed switch left nothing broken.
    bFails = false
    await switchDraft(page, 'B')
    await page.locator('.topbar-page-title').filter({ hasText: 'Draft B' }).waitFor()
    await settle(page)
    assert.equal(await page.locator('.topbar-page-title').innerText(), 'Draft B', 'successful switch loads the new draft after a prior failure')
    assert(new URL(page.url()).search.includes('draftPaperId=B'), 'URL advances to B on successful switch')
    assert.equal(await page.locator('.draft-save-status.error').count(), 0, 'no save-error after a successful switch')
    const unexpected = errors.filter(e => !e.includes('500') && !e.includes('切换草稿卷') && !e.includes('Synthetic switch-fetch failure'))
    assert.deepEqual(unexpected, [], `no unexpected console errors: ${errors.join(';')}`)
    console.log('PASS failed-switch-fetch recovery (re-switch); A retained on failure, B loads on retry, URL advances')
  } catch (error) {
    failures++
    console.error(`FAIL failed-switch-fetch recovery: ${error.message}; switchGetCount=${switchGetCount}; bFails=${bFails}; browser=${errors.join(';')}; DOM=${await page.locator('body').innerText()}`)
  } finally {
    await page.close()
  }
}

async function orderFailureScenario(mode) {
  const page = await browser.newPage()
  page.setDefaultTimeout(8000)
  page.setDefaultNavigationTimeout(60_000) // 冷启动第一次开页要现编译，机器忙时不止几秒（BUB-764）
  const draft = paper('A')
  const patches = []
  let reads = 0
  try {
    await page.route('**/api/**', async route => {
      const request = route.request()
      const pathname = new URL(request.url()).pathname
      if (pathname === '/api/draft-papers') return route.fulfill({ json: { draftPapers: [draft] } })
      if (pathname.endsWith('/pagination')) return route.fulfill({ json: {
        paginatedHtml: `<html><body><div class="preview-page" style="height:1100px">${draft.items.map(entry => `<section data-group-id="${entry.groupId}" style="height:200px"></section>`).join('')}</div></body></html>`,
        pageCount: 1, pageBreakSuggestions: [],
      } })
      if (request.method() === 'PATCH') {
        const patch = request.postDataJSON()
        patches.push(patch)
        if (patches.length > 1 || mode === 'committed') {
          draft.items = patch.items.map((wanted, index) => ({
            ...draft.items.find(entry => entry.id === wanted.id), orderIndex: index + 1,
          }))
        }
        return patches.length === 1
          ? route.fulfill({ status: 502, json: { error: 'receipt lost' } })
          : route.fulfill({ json: { draftPaper: draft } })
      }
      reads += 1
      if (mode === 'unverified' && reads === 2) return route.fulfill({ status: 502, json: { error: 'read unavailable' } })
      return route.fulfill({ json: { draftPaper: draft } })
    })
    await page.goto(url)
    const order = () => railItemOrder(page)
    if (baseline) {
      await selectGroup(page, 0)
      await page.locator('.draft-object-toolbar-anchor').getByRole('button', { name: '下移', exact: true }).click()
    } else {
      await page.waitForFunction(() => document.querySelector('.draft-page-rail')?.dataset.draftItemOrder)
      await tocAction(page, (await railItemOrder(page))[0], '下移')
    }
    if (mode === 'committed') {
      await page.waitForFunction(() => document.querySelector('.draft-save-status.saved'))
      assert.deepEqual(await order(), ['A-2', 'A-1'])
    } else {
      await page.locator('.draft-save-error').waitFor()
      // 说不准时留着老师排的（BUB-628，和卷名、纸张一样写「待核实」）；核实到没存上才退回。
      if (mode !== 'unverified') assert.deepEqual(await order(), ['A-1', 'A-2'], 'restore the last confirmed sidebar order')
      else {
        assert.deepEqual(await order(), ['A-2', 'A-1'], 'an unverified order stays on screen')
        assert.equal(await page.locator('.draft-fail-toast[data-visible="true"]').filter({ hasText: '没排成' }).count(), 0, 'an unverified order is not called failed')
        assert.equal(patches.length, 1)
        await page.getByRole('button', { name: '核实保存结果', exact: true }).click()
        await page.getByRole('button', { name: '重试', exact: true }).waitFor()
        assert.equal(patches.length, 1, 'read reconciliation never replays a write')
        assert.deepEqual(await order(), ['A-1', 'A-2'], 'verified as not stored: back to the confirmed order')
      }
      await page.getByRole('button', { name: '重试', exact: true }).click()
      await page.waitForFunction(() => document.querySelector('.draft-save-status.saved'))
      assert.deepEqual(await order(), ['A-2', 'A-1'])
      assert.deepEqual(patches[1].items, patches[0].items, 'the retry resubmits the failed intent')
    }
    assert.equal(reads, mode === 'unverified' ? 3 : 2)
    assert.equal(patches.length, mode === 'committed' ? 1 : 2)
    console.log(`PASS sort 502 /${mode} with authoritative reconciliation`)
  } catch (error) {
    failures++
    console.error(`FAIL sort 502 /${mode}: ${error.message}; reads=${reads}; patches=${JSON.stringify(patches)}; DOM=${await page.locator('body').innerText()}`)
  } finally {
    await page.close()
  }
}

async function replacementReceiptScenario(mode) {
  const page = await browser.newPage()
  page.setDefaultTimeout(8000)
  page.setDefaultNavigationTimeout(60_000) // 冷启动第一次开页要现编译，机器忙时不止几秒（BUB-764）
  if (mode === 'no-random-uuid') {
    await page.addInitScript(() => Object.defineProperty(Crypto.prototype, 'randomUUID', { value: undefined }))
  }
  const draft = paper('A')
  const writes = []
  let reads = 0
  try {
    await page.route('**/api/**', async route => {
      const request = route.request()
      const pathname = new URL(request.url()).pathname
      const json = value => route.fulfill({ json: value })
      if (pathname.includes('similar')) return json({
        seedProfile: { groupType: 'reading' },
        results: [{ groupId: 'candidate', title: 'reading.b', reasons: [] }],
        poolStats: { totalInPool: 1, returned: 1 },
      })
      if (pathname === '/api/draft-papers') return json({ draftPapers: [draft] })
      if (pathname.endsWith('/pagination')) return json({
        paginatedHtml: `<html><body><div class="preview-page" style="height:1100px">${draft.items.map(entry => `<section data-group-id="${entry.groupId}" style="height:200px"></section>`).join('')}</div></body></html>`,
        pageCount: 1, pageBreakSuggestions: [],
      })
      if (request.method() === 'POST') {
        writes.push(pathname)
        if (!pathname.endsWith('/replace')) return route.fulfill({ status: 502, json: { error: 'missing atomic path' } })
        const body = request.postDataJSON()
        assert.match(body.replacementItemId, /^draft-item-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
        assert.equal(body.expectedFingerprint, draftEditFingerprint(draft))
        draft.items[0] = { ...draft.items[0], id: body.replacementItemId, groupId: body.targetGroupId }
        if (mode === 'changed') draft.items[1].pageBreakBefore = true
        return writes.length === 1
          ? route.fulfill({ status: 502, json: { error: 'receipt lost after commit' } })
          : json({ draftPaper: draft })
      }
      reads += 1
      if (mode === 'unverified' && reads === 2) return route.fulfill({ status: 502, json: { error: 'read unavailable' } })
      return json({ draftPaper: draft })
    })
    await page.goto(url)
    await selectGroup(page, 0)
    await page.getByRole('button', { name: '换篇：换一篇相似篇章', exact: true }).first().click()
    await page.getByRole('button', { name: '⇄ 替换这篇', exact: true }).click()
    const undo = page.locator('.draft-undo-toast[data-visible="true"] button').filter({ hasText: '撤销' })
    if (mode === 'unverified') {
      const recheck = page.getByRole('button', { name: '核实保存结果', exact: true })
      await recheck.waitFor()
      assert.equal(await undo.count(), 0)
      assert.equal(writes.length, 1)
      await recheck.click()
    }
    if (mode === 'changed') {
      await page.locator('.draft-fail-toast[data-visible="true"]').getByText('草稿卷已变动，已显示当前内容。', { exact: true }).waitFor()
      assert.equal(await undo.count(), 0, 'candidate alone is insufficient to reconstruct undo')
      assert.equal(writes.length, 1)
    } else {
      await undo.waitFor()
      const response = page.waitForResponse(result => result.request().method() === 'POST' && result.url().endsWith('/replace'))
      await undo.click()
      assert((await response).ok())
      assert.equal(draft.items[0].groupId, 'group-A-1')
      assert.equal(writes.length, 2)
    }
    assert.equal(reads, mode === 'unverified' ? 3 : 2)
    console.log(`PASS replacement lost receipt /${mode}`)
  } catch (error) {
    failures++
    console.error(`FAIL replacement lost receipt /${mode}: ${error.message}; reads=${reads}; writes=${JSON.stringify(writes)}`)
  } finally {
    await page.close()
  }
}

async function unknownAfterFailedSwitchScenario(inFlight) {
  const page = await browser.newPage()
  page.setDefaultTimeout(8000)
  page.setDefaultNavigationTimeout(60_000) // 冷启动第一次开页要现编译，机器忙时不止几秒（BUB-764）
  const draft = paper('A')
  const writeStarted = deferred()
  const releaseWrite = deferred()
  let readsBlocked = false
  let writes = 0
  try {
    await page.route('**/api/**', async route => {
      const request = route.request()
      const pathname = new URL(request.url()).pathname
      const json = value => route.fulfill({ json: value })
      const unavailable = () => route.fulfill({ status: 502, json: { error: 'fixture unavailable' } })
      if (pathname === '/api/draft-papers') return json({ draftPapers: [draft, paper('B')] })
      if (pathname.endsWith('/pagination')) return json({
        paginatedHtml: '<html><body><div class="preview-page"></div></body></html>', pageCount: 1, pageBreakSuggestions: [],
      })
      if (request.method() === 'PATCH') {
        writes += 1
        readsBlocked = true
        writeStarted.resolve()
        if (inFlight) await releaseWrite.promise
        return unavailable()
      }
      if (pathname.endsWith('/B') || readsBlocked) return unavailable()
      return json({ draftPaper: draft })
    })
    await page.goto(url)
    await tocAction(page, 'A-1', '下移')
    await writeStarted.promise
    const verify = page.getByRole('button', { name: '核实保存结果', exact: true })
    if (!inFlight) await verify.waitFor()
    await switchDraft(page, 'B')
    releaseWrite.resolve()
    await verify.waitFor()
    const move = { click: () => tocAction(page, 'A-1', '下移') }
    await move.click()
    await settle(page)
    assert.equal(writes, 1, 'edits are blocked while the original draft is unconfirmed')
    readsBlocked = false
    await verify.click()
    await verify.waitFor({ state: 'hidden' })
    assert.equal(writes, 1, 'a verification read never replays the unknown operation')
    const newWrite = page.waitForRequest(request => request.method() === 'PATCH')
    await move.click()
    await newWrite
    assert.equal(writes, 2, 'the original draft accepts a new edit after verification')
    console.log(`PASS failed switch retains a recovery read for ${inFlight ? 'in-flight' : 'already-unknown'} A`)
  } catch (error) {
    failures++
    console.error(`FAIL failed switch with unknown A / ${inFlight}: ${error.message}; DOM=${await page.locator('body').innerText()}`)
  } finally {
    releaseWrite.resolve()
    await page.close()
  }
}

async function metadataRefreshScenario() {
  const page = await browser.newPage()
  page.setDefaultTimeout(8000)
  page.setDefaultNavigationTimeout(60_000) // 冷启动第一次开页要现编译，机器忙时不止几秒（BUB-764）
  const draft = paper('A')
  const writes = []
  try {
    await page.route('**/api/**', async route => {
      const request = route.request()
      const pathname = new URL(request.url()).pathname
      if (pathname === '/api/draft-papers') return route.fulfill({ json: { draftPapers: [draft] } })
      if (pathname.endsWith('/pagination')) return route.fulfill({ json: {
        paginatedHtml: '<html><body><div class="preview-page"></div></body></html>', pageCount: 1, pageBreakSuggestions: [],
      } })
      if (request.method() === 'PATCH') {
        writes.push(request.postDataJSON())
        draft.title = 'Externally edited title'
        draft.studentLabel = 'Externally edited student'
        return route.fulfill({ status: 409, json: { code: 'DRAFT_EDIT_CONFLICT', error: 'stale condition' } })
      }
      return route.fulfill({ json: { draftPaper: draft } })
    })
    await page.goto(url)
    await tocAction(page, 'A-1', '下移')
    await page.locator('.topbar-page-title').filter({ hasText: 'Externally edited title' }).waitFor()
    assert.equal(await page.locator('.topbar-page-title').innerText(), 'Externally edited title')
    // 学生 2026-12-10 起在右栏「卷面设置」里。
    await page.locator('.draft-settings-toggle').click()
    const student = page.locator('.draft-student-field input')
    assert.equal(await student.inputValue(), 'Externally edited student')
    await student.focus()
    await student.blur()
    await settle(page)
    assert.equal(writes.length, 1, 'blur without a local edit must not send a metadata PATCH')
    console.log('PASS authoritative conflict read synchronizes untouched title and student fields')
    // 右栏收起（2026-12-11 审查）：aria-controls 只在栏开着时指过去；叉收起后焦点回到「卷面设置」键，不掉到 body。
    const toggle = page.locator('.draft-settings-toggle')
    assert.equal(await toggle.getAttribute('aria-controls'), 'draft-settings-panel')
    await page.getByRole('button', { name: '收起卷面设置' }).click()
    await page.waitForFunction(() => document.activeElement?.classList.contains('draft-settings-toggle'))
    assert.equal(await toggle.getAttribute('aria-controls'), null, 'a closed panel is not in the page, aria-controls must not point at it')
    console.log('PASS closing the settings panel returns focus to its toggle; aria-controls only while open')
  } catch (error) {
    failures++
    console.error(`FAIL external metadata refresh: ${error.message}; writes=${JSON.stringify(writes)}`)
  } finally {
    await page.close()
  }
}

async function orderAndRemoveScenario() {
  const page = await browser.newPage()
  page.setDefaultTimeout(8000)
  page.setDefaultNavigationTimeout(60_000) // 冷启动第一次开页要现编译，机器忙时不止几秒（BUB-764）
  const draft = paper('A')
  draft.items.push(item('A', 3))
  const firstWriteStarted = deferred()
  const releaseFirstWrite = deferred()
  const writes = []
  try {
    await page.route('**/api/**', async route => {
      const request = route.request()
      const pathname = new URL(request.url()).pathname
      if (pathname === '/api/draft-papers') return route.fulfill({ json: { draftPapers: [draft] } })
      if (pathname.endsWith('/pagination')) return route.fulfill({ json: {
        paginatedHtml: '<html><body><div class="preview-page"></div></body></html>', pageCount: 1, pageBreakSuggestions: [],
      } })
      const method = request.method()
      if (method === 'PATCH') {
        const patch = request.postDataJSON()
        writes.push({ method, ids: patch.items.map(entry => entry.id) })
        if (writes.length === 1) {
          firstWriteStarted.resolve()
          await releaseFirstWrite.promise
        }
        assert.equal(patch.expectedFingerprint, draftEditFingerprint(draft))
        draft.items = patch.items.map(({ id }, index) => ({ ...draft.items.find(entry => entry.id === id), orderIndex: index + 1 }))
      }
      if (method === 'DELETE') {
        const id = pathname.split('/').at(-1)
        writes.push({ method, id })
        const removed = draft.items.find(entry => entry.id === id)
        draft.items = draft.items.filter(entry => entry.id !== id).map((entry, index) => ({ ...entry, orderIndex: index + 1 }))
        return route.fulfill({ json: { draftPaper: draft, removed: { ...removed, itemId: id } } })
      }
      return route.fulfill({ json: { draftPaper: draft } })
    })
    await page.goto(url)
    // 结构栏里按住拖（Sortable：拖 4px 才算拖，别的行让位，松手才改顺序）。
    await openToc(page)
    const grab = await page.locator('.draft-structure-panel [data-flip-key="A-1"] .draft-toc-row-main').boundingBox()
    const drop = await page.locator('.draft-structure-panel [data-flip-key="A-2"] .draft-toc-row-main').boundingBox()
    await page.mouse.move(grab.x + 20, grab.y + grab.height / 2)
    await page.mouse.down()
    await page.mouse.move(grab.x + 20, grab.y + grab.height / 2 + 8, { steps: 4 })
    await page.mouse.move(drop.x + 20, drop.y + drop.height / 2 + 6, { steps: 8 })
    await page.mouse.up()
    await firstWriteStarted.promise
    await tocAction(page, 'A-1', '下移')
    await tocAction(page, 'A-3', '上移')
    await tocAction(page, 'A-2', '移除')
    assert.equal(writes.length, 1, 'no second write leaves while reorder is pending')
    // 移除还排着，「撤销」已经给了（BUB-628；以前要等删真落库）。
    await page.locator('.draft-undo-toast[data-visible="true"] button').filter({ hasText: '撤销' }).waitFor()
    assert.deepEqual(await railItemOrder(page), ['A-3', 'A-1'])
    releaseFirstWrite.resolve()
    await page.locator('.draft-save-status.saved').first().waitFor()
    assert.deepEqual(writes, [
      { method: 'PATCH', ids: ['A-2', 'A-1', 'A-3'] },
      { method: 'PATCH', ids: ['A-3', 'A-2', 'A-1'] },
      { method: 'DELETE', id: 'A-2' },
    ])
    assert.deepEqual(await railItemOrder(page), ['A-3', 'A-1'])
    console.log('PASS rapid sorting coalesces its tail and completes before queued removal')
  } catch (error) {
    failures++
    console.error(`FAIL rapid order/remove: ${error.message}; writes=${JSON.stringify(writes)}; DOM=${await page.locator('body').innerText()}`)
  } finally {
    releaseFirstWrite.resolve()
    await page.close()
  }
}

async function previewAndExportScenario() {
  const page = await browser.newPage({ acceptDownloads: true })
  page.setDefaultTimeout(8000)
  page.setDefaultNavigationTimeout(60_000) // 冷启动第一次开页要现编译，机器忙时不止几秒（BUB-764）
  const draft = paper('A')
  const exportStarted = deferred()
  const exportRelease = deferred()
  const removedPreviewStarted = deferred()
  const removedPreviewRelease = deferred()
  const failedPreview = []
  let previewCount = 0
  let exports = 0
  try {
    page.on('requestfailed', request => {
      if (request.url().includes('/pagination?')) failedPreview.push(request.failure()?.errorText)
    })
    await page.route('**/api/**', async route => {
      const request = route.request()
      const pathname = new URL(request.url()).pathname
      if (pathname === '/api/draft-papers') return route.fulfill({ json: { draftPapers: [draft] } })
      if (pathname.endsWith('/pagination')) {
        const renderId = ++previewCount
        const groups = draft.items.map(item => item.groupId)
        if (renderId === 2) {
          removedPreviewStarted.resolve()
          await removedPreviewRelease.promise
        }
        return route.fulfill({ json: {
          paginatedHtml: `<html><body><div class="preview-page" style="height:1100px" data-test-render="${renderId}">${groups.map(id => `<div data-group-id="${id}" style="height:200px"></div>`).join('')}</div></body></html>`,
          pageCount: 1, pageBreakSuggestions: [],
        } }).catch(error => { if (renderId !== 2) throw error })
      }
      if (pathname.endsWith('/print-pdf')) {
        exports += 1
        assert.deepEqual(draft.items.map(item => item.id), ['A-1', 'A-2'], 'export begins against the confirmed original')
        exportStarted.resolve()
        await exportRelease.promise
        return route.fulfill({ status: 200, headers: { 'content-type': 'application/pdf', 'x-paper-page-count': '1' },
          body: '%PDF-1.4\n%%EOF' })
      }
      if (request.method() === 'DELETE') {
        const removed = draft.items.shift()
        draft.items[0].orderIndex = 1
        return route.fulfill({ json: { draftPaper: draft, removed: { ...removed, itemId: removed.id } } })
      }
      if (pathname.endsWith('/restore')) draft.items = paper('A').items
      return route.fulfill({ json: { draftPaper: draft } })
    })
    await page.goto(url)
    await page.frameLocator('.draft-a4-sheet iframe:not(.draft-preview-loader):not(.draft-preview-spare):not(.draft-preview-leaving)').locator('[data-test-render="1"]').waitFor()
    await page.getByRole('button', { name: '导出', exact: true }).click()
    await page.getByRole('menuitem', { name: '下载学生卷', exact: true }).click()
    await exportStarted.promise
    await tocAction(page, 'A-1', '移除')
    await removedPreviewStarted.promise
    await page.locator('.draft-undo-toast[data-visible="true"] button').filter({ hasText: '撤销' }).click()
    if (baseline) await settle(page)
    else await page.frameLocator('.draft-a4-sheet iframe:not(.draft-preview-loader):not(.draft-preview-spare):not(.draft-preview-leaving)').locator('[data-test-render="3"] [data-group-id="group-A-1"]').waitFor()
    assert(failedPreview.some(error => /aborted|cancel/i.test(error)), JSON.stringify(failedPreview))
    removedPreviewRelease.resolve()
    const download = page.waitForEvent('download')
    exportRelease.resolve()
    assert.equal(await (await download).failure(), null)
    assert.equal(exports, 1)
    await settle(page)
    assert.equal(await page.locator('.draft-error').count(), 0)
    console.log('PASS undo cancels obsolete pagination while the original export completes')
  } catch (error) {
    failures++
    console.error(`FAIL preview/export isolation: ${error.message}; previews=${previewCount}; aborts=${JSON.stringify(failedPreview)}; exports=${exports}`)
  } finally {
    exportRelease.resolve()
    removedPreviewRelease.resolve()
    await page.close()
  }
}

async function railGeometryScenario(width) {
  const page = await browser.newPage({ viewport: { width, height: 900 }, hasTouch: width === 390 })
  page.setDefaultTimeout(8000)
  page.setDefaultNavigationTimeout(60_000) // 冷启动第一次开页要现编译，机器忙时不止几秒（BUB-764）
  const draft = paper('A')
  draft.items[1] = { ...draft.items[1], groupMissing: true, questionGroup: null }
  try {
    await page.route('**/api/**', async route => {
      const pathname = new URL(route.request().url()).pathname
      if (pathname === '/api/draft-papers') return route.fulfill({ json: { draftPapers: [draft] } })
      if (pathname.endsWith('/pagination')) return route.fulfill({ json: {
        paginatedHtml: '<html><body><div class="preview-page" style="height:1100px"></div></body></html>',
        pageCount: 1, pageBreakSuggestions: [],
      } })
      if (route.request().method() === 'PATCH') {
        draft.items = route.request().postDataJSON().items.map(({ id }, index) => ({
          ...draft.items.find(item => item.id === id), orderIndex: index + 1,
        }))
      }
      return route.fulfill({ json: { draftPaper: draft } })
    })
    await page.goto(url)
    // 题组列表在「结构」栏里（2026-12-10 起；窄屏是抽屉）。每一行：主按钮（点了跳过去，也是拖动的把手）+「…」。
    // 手机（≤640，BUB-466）：结构是底部标签「结构」那一页，默认就开着；每行 56 高，「…」只留给缺题那一行（其余操作在点行后的操作面板里）。
    const phone = width <= 640
    if (!phone) await openToc(page)
    const panel = phone ? '.draft-phone-structure' : '.draft-structure-panel'
    const rows = page.locator(`${panel} .draft-paper-rail-item`)
    await rows.first().waitFor({ state: 'visible' })
    assert.equal(await rows.count(), 2)
    const targetSize = phone ? 44 : 24
    for (const row of await rows.all()) {
      await row.scrollIntoViewIfNeeded()
      await row.hover()
      const geometry = await row.evaluate(node => [...node.querySelectorAll('.draft-toc-row-main,.draft-toc-row-more')].map(control => {
        const { x, y, width, height } = control.getBoundingClientRect()
        const hit = document.elementFromPoint(x + width / 2, y + height / 2)
        return { x, y, width, height, hit: control.contains(hit) }
      }))
      const missing = await row.evaluate(node => node.classList.contains('is-missing'))
      assert.equal(geometry.length, phone && !missing ? 1 : 2)
      for (const target of geometry) {
        assert(target.height >= Math.min(targetSize, 28) && target.width >= Math.min(targetSize, 28) && target.hit, JSON.stringify(geometry))
      }
      if (geometry.length === 2) assert(geometry[0].x + geometry[0].width <= geometry[1].x, JSON.stringify(geometry))
    }
    // 缺题那一行点了不跳、不收结构栏（卷面上没有它）。
    await rows.last().locator('.draft-toc-row-main').click()
    assert.equal(await page.locator(panel).count(), 1, 'a missing group has no dead paper jump target')
    // 键盘：焦点在最后一行，Alt+↑ 挪到第一位，焦点跟着这一行走。
    const last = rows.last().locator('.draft-toc-row-main')
    await last.focus()
    await last.press('Alt+ArrowUp')
    await page.waitForFunction(() => document.querySelector('.draft-save-status.saved'))
    assert.deepEqual(await railItemOrder(page), ['A-2', 'A-1'])
    assert(await page.locator(`${panel} [data-flip-key="A-2"] .draft-toc-row-main`).evaluate(node => node === document.activeElement), 'focus stays in the moved row')
    if (process.env.BUB327_RAIL_ARTIFACT_DIR) {
      await page.screenshot({ path: path.join(process.env.BUB327_RAIL_ARTIFACT_DIR, `rail-${width}.png`), animations: 'disabled' })
    }
    console.log(`PASS directory geometry and keyboard focus at ${width}px`)
  } catch (error) {
    failures++
    console.error(`FAIL directory geometry at ${width}px: ${error.message}; DOM=${await page.locator('body').innerText()}`)
  } finally {
    await page.close()
  }
}

try {
  if (!process.env.BUB327_REGRESSIONS_ONLY) for (const kind of (process.env.CASE ? [process.env.CASE] : ['delete', 'move', 'replace']))
    for (const switchPath of ['select', 'prop'])
      for (const timing of ['before', 'after', 'return', 'error', 'same']) await scenario(kind, switchPath, timing)
  if (!baseline && !process.env.BUB327_REGRESSIONS_ONLY) {
    await failedSwitchFetchScenario()
    await failedSwitchFetchRecoveryScenario()
  }
  if (!process.env.CASE || process.env.BUB327_REGRESSIONS_ONLY) {
    for (const mode of ['uncommitted', 'committed', 'unverified']) await orderFailureScenario(mode)
    for (const mode of ['committed', 'changed', 'unverified', 'no-random-uuid']) await replacementReceiptScenario(mode)
    for (const width of [1440, 390]) await railGeometryScenario(width)
    if (!baseline || process.env.BUB327_REVIEW_REGRESSIONS === '1') {
      for (const inFlight of [false, true]) await unknownAfterFailedSwitchScenario(inFlight)
      await metadataRefreshScenario()
    }
    await orderAndRemoveScenario()
    await previewAndExportScenario()
  }
} finally {
  await browser.close()
  await server.close()
}
assert.equal(failures, 0, `${failures} draft-switch regressions failed`)
