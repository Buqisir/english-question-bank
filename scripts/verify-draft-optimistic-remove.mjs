#!/usr/bin/env node
// 草稿卷提速第 2 步 (BUB-362): removing a group and undoing it no longer wait
// for the server. Real React DOM and service fetches, synthetic API only.
//
// Scenarios (each write is held until the test releases it):
//  1. remove: the rail drops the group and the 撤销 toast shows before the
//     DELETE answers; undo: the group is back before the restore answers.
//  2. remove fails: the group comes back, the toast goes, an error shows.
//  3. undo while the DELETE is still in flight: the group is back at once,
//     the restore is sent as soon as the DELETE lands, no error.
//  4. restore fails: the group leaves the rail again, the toast returns.
//  5. undo during the DELETE, which then answers 500 after deleting: the rail
//     follows the server (group gone), the toast returns, an error shows.
//  6. undo during the DELETE, whose follow-up restore fails: the group leaves
//     the rail again and the toast returns.
import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from '../app/node_modules/vite/dist/node/index.js'
import { chromium } from '../app/node_modules/playwright/index.mjs'

// BUB-376 第 2 步：题组工具条只跟着选中的那一组出现，先在卷面上点一下那一组。
async function selectGroup(page, index) {
  await page.frameLocator('iframe[title="草稿卷 A4 预览"]').locator('[data-group-id]').nth(index).click()
  await page.locator('.draft-object-toolbar-anchor .draft-group-remove').waitFor()
}

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const server = await createServer({
  root: path.join(root, 'app'),
  server: { port: 0, host: '127.0.0.1' },
  plugins: [{
    name: 'draft-optimistic-remove', enforce: 'pre',
    configureServer(vite) {
      vite.middlewares.use('/draft-optimistic-remove-test', async (req, res, next) => {
        if (req.url.includes('?')) return next()
        res.setHeader('content-type', 'text/html')
        res.end(await vite.transformIndexHtml('/draft-optimistic-remove-test', `<div id="root"></div><script type="module">
          import React from 'react';
          import { createRoot } from 'react-dom/client';
          import '/src/index.css';
          import '/src/App.css';
          import { DraftPaperWorkbench } from '/src/features/draft-paper/DraftPaperWorkbench.tsx';
          // The group tools under test live on the print surface; the default 卷面 needs
          // the paper-browse API, which this synthetic harness does not serve (BUB-325).
          history.replaceState(null, '', location.pathname + '?surface=print');
          createRoot(document.getElementById('root')).render(React.createElement(DraftPaperWorkbench, {
            draftPaperId: 'A', onBackToWorkbench() {}, shellNav: {user: null, onLogout() {}},
            questionGroupById: new Map()
          }));
        </script>`))
      })
    },
  }],
})
await server.listen()
const browser = await chromium.launch({ headless: true, channel: 'chromium' })
const url = `http://127.0.0.1:${server.httpServer.address().port}/draft-optimistic-remove-test`
const item = n => ({ id: `A-${n}`, draftPaperId: 'A', groupId: `group-A-${n}`, orderIndex: n, pageBreakBefore: false,
  printReady: true, groupMissing: false,
  questionGroup: { id: `group-A-${n}`, title: `Group A ${n}`, groupType: 'reading', questionCount: 1 } })
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r }); return { promise, resolve } }
let failures = 0

async function scenario(name, { failDelete = false, failRestore = false, undoDuringDelete = false, commitThenFail = false }) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } })
  page.setDefaultTimeout(8000)
  page.setDefaultNavigationTimeout(60_000) // 冷启动第一次开页要现编译，机器忙时不止几秒（BUB-764）
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  const draft = { id: 'A', title: 'Draft A', items: [item(1), item(2), item(3)], itemCount: 3, totalQuestions: 3,
    printForm: 'a4', printHtml: '', studentLabel: null }
  const writes = []
  const gates = { DELETE: deferred(), restore: deferred() }
  const arrived = { DELETE: deferred(), restore: deferred() }
  let restoreSeq = 10
  await page.route('**/api/**', async route => {
    const request = route.request(), pathname = new URL(request.url()).pathname, method = request.method()
    const json = value => route.fulfill({ json: value })
    if (method === 'DELETE') {
      writes.push({ method, pathname })
      arrived.DELETE.resolve()
      await gates.DELETE.promise
      if (failDelete) return route.fulfill({ status: 500, json: { error: 'Synthetic delete failure' } })
      const removed = draft.items.find(i => i.id === pathname.split('/').at(-1))
      draft.items = draft.items.filter(i => i.id !== removed.id).map((entry, index) => ({ ...entry, orderIndex: index + 1 }))
      if (commitThenFail) return route.fulfill({ status: 500, json: { error: 'Synthetic lost reply' } })
      return json({ draftPaper: structuredClone(draft), removed: { itemId: removed.id, groupId: removed.groupId,
        orderIndex: removed.orderIndex, pageBreakBefore: removed.pageBreakBefore } })
    }
    if (method === 'POST' && pathname.endsWith('/restore')) {
      const body = request.postDataJSON()
      writes.push({ method, pathname, body })
      arrived.restore.resolve()
      await gates.restore.promise
      if (failRestore) return route.fulfill({ status: 500, json: { error: 'Synthetic restore failure' } })
      const n = Number(body.groupId.split('-').at(-1))
      draft.items.splice(body.orderIndex - 1, 0, { ...item(n), id: `A-r${restoreSeq++}` })
      draft.items = draft.items.map((entry, index) => ({ ...entry, orderIndex: index + 1 }))
      return json({ draftPaper: structuredClone(draft) })
    }
    if (method !== 'GET') return route.fulfill({ status: 500, json: { error: `unexpected ${method} ${pathname}` } })
    if (pathname === '/api/draft-papers') return json({ draftPapers: [draft] })
    if (pathname.endsWith('/pagination')) {
      return json({ paginatedHtml: `<html><body><div class="preview-page" style="height:1100px">${draft.items.map(i =>
        `<section data-group-id="${i.groupId}" style="height:200px">${i.groupId}</section>`).join('')}</div></body></html>`,
      pageCount: 1, pageBreakSuggestions: [] })
    }
    return json({ draftPaper: structuredClone(draft) })
  })
  // 第 4 步起左栏是页轨（题组列表在「目录」浮层里）：顺序从页轨的 data-draft-order 读。
  const railGroups = () => page.evaluate(() => (document.querySelector('.draft-page-rail')?.dataset.draftOrder ?? '').split(' ').filter(Boolean))
  const undo = page.locator('.draft-undo-toast[data-visible="true"] button').filter({ hasText: '撤销' })
  // 撤销没存上：那条改说没成功，按「重试」再撤一次。
  const undoAgain = page.locator('.draft-undo-toast[data-visible="true"]').filter({ hasText: '撤销移除没成功' }).getByRole('button', { name: '重试', exact: true })
  const expectRail = async (expected, label) => {
    await page.waitForFunction(groups => JSON.stringify((document.querySelector('.draft-page-rail')?.dataset.draftOrder ?? '').split(' ').filter(Boolean))
      === JSON.stringify(groups), expected, { timeout: 2000 })
      .catch(async () => assert.deepEqual(await railGroups(), expected, label))
  }
  try {
    await page.goto(url)
    await expectRail(['group-A-1', 'group-A-2', 'group-A-3'], 'initial rail')
    await selectGroup(page, 1)
    await page.locator('.draft-object-toolbar-anchor').getByRole('button', { name: '移除', exact: true }).click()
    await arrived.DELETE.promise
    // Before the server answers: the group is gone and the toast offers undo.
    await expectRail(['group-A-1', 'group-A-3'], 'rail must drop the group before DELETE answers')
    await undo.waitFor({ timeout: 2000 })

    if (undoDuringDelete && commitThenFail) {
      await undo.click()
      await expectRail(['group-A-1', 'group-A-2', 'group-A-3'], 'undo during DELETE must show the group at once')
      gates.DELETE.resolve()
      // 重新读到「已经移出」，接着把撤销做完（BUB-628；以前停在报错，要老师再点一次「撤销」）。
      await arrived.restore.promise
      assert.deepEqual(writes.at(-1).body, { groupId: 'group-A-2', orderIndex: 2, pageBreakBefore: false })
      gates.restore.resolve()
      await page.locator('.draft-save-status.saved').first().waitFor({ timeout: 2000 })
      await expectRail(['group-A-1', 'group-A-2', 'group-A-3'], 'a committed DELETE with a lost reply is undone all the same')
      assert.equal(await page.locator('.draft-save-status.error').count(), 0)
      assert.equal(writes.length, 2, 'one DELETE, one restore')
    } else if (undoDuringDelete && failRestore) {
      await undo.click()
      gates.DELETE.resolve()
      await arrived.restore.promise
      await expectRail(['group-A-1', 'group-A-2', 'group-A-3'], 'group stays while the restore is out')
      gates.restore.resolve()
      await expectRail(['group-A-1', 'group-A-3'], 'failed restore after undo during DELETE drops the group')
      await undoAgain.waitFor({ timeout: 2000 })
      await page.locator('.draft-save-status.error').first().waitFor({ timeout: 2000 })
    } else if (undoDuringDelete) {
      await undo.click()
      await expectRail(['group-A-1', 'group-A-2', 'group-A-3'], 'undo during DELETE must show the group at once')
      assert.equal(writes.filter(w => w.method === 'POST').length, 0, 'restore waits for the DELETE')
      gates.DELETE.resolve()
      await arrived.restore.promise
      assert.deepEqual(writes.at(-1).body, { groupId: 'group-A-2', orderIndex: 2, pageBreakBefore: false })
      gates.restore.resolve()
      await page.waitForFunction(() => !document.querySelector('.draft-paper-rail [aria-busy="true"]'))
      await expectRail(['group-A-1', 'group-A-2', 'group-A-3'], 'final rail after undo during DELETE')
      assert.equal(await undo.count(), 0, 'no undo left after the restore')
      assert.equal(await page.locator('.draft-save-status.error').count(), 0)
    } else if (failDelete) {
      gates.DELETE.resolve()
      await expectRail(['group-A-1', 'group-A-2', 'group-A-3'], 'failed DELETE must put the group back')
      await page.locator('.draft-save-status.error').first().waitFor({ timeout: 2000 })
      assert.equal(await undo.count(), 0, 'failed DELETE must withdraw the undo toast')
      assert.equal(writes.filter(w => w.method === 'POST').length, 0)
    } else {
      gates.DELETE.resolve()
      await page.waitForResponse(response => response.request().method() === 'DELETE')
      await expectRail(['group-A-1', 'group-A-3'], 'rail after DELETE')
      await undo.waitFor()
      await undo.click()
      await arrived.restore.promise
      await expectRail(['group-A-1', 'group-A-2', 'group-A-3'], 'undo must show the group before restore answers')
      gates.restore.resolve()
      if (failRestore) {
        await expectRail(['group-A-1', 'group-A-3'], 'failed restore must drop the group again')
        await undoAgain.waitFor({ timeout: 2000 })
        await page.locator('.draft-save-status.error').first().waitFor({ timeout: 2000 })
      } else {
        await page.waitForResponse(response => response.url().endsWith('/restore'))
        await expectRail(['group-A-1', 'group-A-2', 'group-A-3'], 'rail after restore')
        assert.equal(await page.locator('.draft-save-status.error').count(), 0)
      }
    }
    assert.deepEqual(errors, [])
    console.log(`PASS ${name}`)
  } catch (error) {
    failures += 1
    console.error(`FAIL ${name}: ${error.message}; writes=${JSON.stringify(writes)}; rail=${JSON.stringify(await railGroups().catch(() => null))}`)
  } finally {
    gates.DELETE.resolve()
    gates.restore.resolve()
    await page.close()
  }
}

try {
  await scenario('remove then undo show at once', {})
  await scenario('failed remove puts the group back', { failDelete: true })
  await scenario('undo during an in-flight remove', { undoDuringDelete: true })
  await scenario('failed undo drops the group again', { failRestore: true })
  await scenario('undo during a remove whose reply is lost', { undoDuringDelete: true, commitThenFail: true })
  await scenario('failed restore after undo during a remove', { undoDuringDelete: true, failRestore: true })
} finally {
  await browser.close()
  await server.close()
}
assert.equal(failures, 0, `${failures} optimistic remove scenarios failed`)
console.log('verify-draft-optimistic-remove: all scenarios passed')
