#!/usr/bin/env node
// 只有内容块的草稿卷（12-15 Owner 报的 bug：教材单元页「出一页单元练习」做成新草稿卷后打开是空的，
// 「0 组」「还没有题组」，导出灰着）。根因：工作台只看 draftPaper.items，不看接口另给的 blocks。
// 真 React、真 services/draftPapers.ts、假接口（自编数据，不含任何生产句子）：
//   打开 → 「1 组 · 5 题」、不出空状态、要了分页预览、导出能点；
//   结构栏里 Delete 移出 → 走 DELETE /blocks/:id，卷上变空；
//   撤销 → 走 POST /blocks/:id/restore 带原位置，块回来；
//   题组 + 块混着时，按 orderIndex 排在一起，总题数相加；
//   预览还没到就点「结构」：预览到了栏换成钉住，仍开着、焦点不丢，本机偏好不变（BUB-746，12-28 预检偶发红的根因）。
import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from '../app/node_modules/vite/dist/node/index.js'
import { chromium } from '../app/node_modules/playwright/index.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const server = await createServer({
  root: path.join(root, 'app'), logLevel: 'error', server: { port: 0, host: '127.0.0.1' },
  plugins: [{
    name: 'draft-block-only', enforce: 'pre',
    configureServer(vite) {
      vite.middlewares.use('/draft-block-only', async (req, res, next) => {
        if (req.url.includes('?')) return next()
        res.setHeader('content-type', 'text/html')
        res.end(await vite.transformIndexHtml('/draft-block-only', `<div id="root"></div><script type="module">
          import React from 'react';
          import { createRoot } from 'react-dom/client';
          import '/src/index.css';
          import '/src/App.css';
          import { DraftPaperWorkbench } from '/src/features/draft-paper/DraftPaperWorkbench.tsx';
          import { withBlockItems } from '/src/services/draftPapers.ts';
          window.withBlockItems = withBlockItems;
          createRoot(document.getElementById('root')).render(React.createElement(DraftPaperWorkbench, {
            draftPaperId: 'draft-paper-block-only', onBackToWorkbench() {}, shellNav: { user: null, onLogout() {} },
            questionGroupById: new Map() }));
        </script>`))
      })
    },
  }],
})
await server.listen()
const browser = await chromium.launch({ headless: true, channel: 'chromium' })
const BLOCK_ID = 'draft-block-00000000-0000-4000-8000-000000000001'
const ID = 'draft-paper-block-only'
const block = { id: BLOCK_ID, kind: 'unit-pack-practice', orderIndex: 1, pageBreakBefore: false,
  view: { label: '单元练习 · 5 道', itemCount: 5, onlineCount: 5, offlineCount: 0 } }
let removed = false
const draft = () => ({ id: ID, title: '自编单元练习', subject: 'english', status: 'active', isCurrent: true, itemCount: removed ? 0 : 1,
  totalQuestions: 0, printForm: 'a4', studentLabel: null, items: [], blocks: removed ? [] : [block], printHtml: '' })
const paged = `<!DOCTYPE html><html><body><div class="pagedjs_pages"><div class="pagedjs_page" data-page-number="1">
  <div class="pagedjs_page_content"><section data-group-id="block:${BLOCK_ID}"><p>1. The cat sat on the m______.</p></section></div></div></div></body></html>`
let holdPagination = null
let failures = 0
const check = (name, fn) => Promise.resolve().then(fn).then(() => console.log(`ok - ${name}`), error => { failures += 1; console.error(`not ok - ${name}\n  ${error.message}`) })

try {
  const page = await browser.newPage({ viewport: { width: 1470, height: 801 } })
  page.setDefaultTimeout(8000)
  page.setDefaultNavigationTimeout(60_000) // 冷启动第一次开页要现编译，机器忙时不止几秒（BUB-764）
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  const calls = []
  await page.route('**/api/**', async route => {
    const req = route.request(), url = new URL(req.url()), p = url.pathname, m = req.method()
    calls.push({ m, p, body: req.postData() ? req.postDataJSON() : null })
    const json = (v, status = 200) => route.fulfill({ status, json: v })
    if (m === 'GET' && p === '/api/draft-papers') return json({ draftPapers: [draft()] })
    if (m === 'GET' && p === `/api/draft-papers/${ID}/pagination`) { await holdPagination; return json({ paginatedHtml: paged, pageCount: 1, reused: false, pageBreakSuggestions: [] }) }
    if (m === 'GET' && p === `/api/draft-papers/${ID}`) return json({ draftPaper: draft() })
    if (m === 'DELETE' && p === `/api/draft-papers/${ID}/blocks/${BLOCK_ID}`) {
      removed = true
      return json({ draftPaper: draft(), removed: { blockId: BLOCK_ID, orderIndex: 1, pageBreakBefore: false } })
    }
    if (m === 'POST' && p === `/api/draft-papers/${ID}/blocks/${BLOCK_ID}/restore`) { removed = false; return json({ draftPaper: draft() }) }
    return json({ error: `unmocked ${m} ${p}` }, 404)
  })
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/draft-block-only`)
  const summary = page.locator('.draft-band-summary-text, .draft-structure-count').first()

  await check('a block-only draft opens with one group, its questions and a preview', async () => {
    await page.waitForFunction(() => /1 组/.test(document.querySelector('.draft-band-summary-text, .draft-structure-count')?.textContent || ''))
    assert.match(await summary.textContent(), /1 组 · 5 题/)
    assert.equal(await page.locator('.draft-a4-empty').count(), 0, 'no 「还没有题组」 empty state')
    assert.ok(calls.some(c => c.m === 'GET' && c.p.endsWith('/pagination')), 'pagination requested')
    assert.equal(await page.getByRole('button', { name: '导出', exact: true }).isDisabled(), false, 'export enabled')
  })

  await check('Delete in the structure panel removes the block through the block route', async () => {
    await page.getByRole('button', { name: '结构' }).first().click()
    const row = page.locator('.draft-toc-row button').first()
    assert.match(await page.locator('.draft-toc-row').first().textContent(), /单元练习 · 5 道/)
    await row.focus()
    await page.keyboard.press('Delete')
    await page.locator('.draft-a4-empty').waitFor()
    assert.ok(calls.some(c => c.m === 'DELETE' && c.p.endsWith(`/blocks/${BLOCK_ID}`)), 'DELETE /blocks/:id')
    assert.ok(!calls.some(c => c.m === 'DELETE' && c.p.includes('/items/')), 'no item delete for a block')
  })

  await check('undo puts the block back through the restore route at its old place', async () => {
    await page.locator('.eqb-toast button, [role=status] button').filter({ hasText: '撤销' }).first().click()
    await page.locator('.draft-toc-row').first().waitFor()
    const restore = calls.find(c => c.m === 'POST' && c.p.endsWith(`/blocks/${BLOCK_ID}/restore`))
    assert.ok(restore, 'POST /blocks/:id/restore')
    assert.equal(restore.body.orderIndex, 1)
    assert.equal(await page.locator('.draft-a4-empty').count(), 0)
  })

  await check('groups and blocks merge in orderIndex order; the merge is idempotent', async () => {
    const merged = await page.evaluate(([b]) => {
      const group = (id, orderIndex) => ({ id, draftPaperId: 'd', groupId: `g-${id}`, orderIndex, pageBreakBefore: false, printReady: true,
        questionGroup: { id: `g-${id}`, title: id, groupType: 'reading', questionCount: 4 } })
      const once = window.withBlockItems({ id: 'd', items: [group('i1', 0), group('i2', 2)], blocks: [b], itemCount: 2 })
      const twice = window.withBlockItems(once)
      return { ids: once.items.map(i => i.groupId), itemCount: once.itemCount, again: twice.items.length }
    }, [block])
    assert.deepEqual(merged.ids, ['g-i1', `block:${BLOCK_ID}`, 'g-i2'])
    assert.equal(merged.itemCount, 3)
    assert.equal(merged.again, 3)
  })

  await check('the structure panel opened before the preview arrives stays open when it docks', async () => {
    removed = false
    let release
    holdPagination = new Promise(resolve => { release = resolve })
    try {
      await page.evaluate(() => localStorage.removeItem('eqb.draftPaper.structurePinned'))
      await page.reload()
      await page.waitForFunction(() => /1 组/.test(document.querySelector('.draft-band-summary-text, .draft-structure-count')?.textContent || ''))
      await page.getByRole('button', { name: '结构' }).first().click()
      const panel = page.locator('.draft-structure-panel')
      await page.locator('.draft-structure-panel[data-mode="overlay"][data-open="true"] .draft-toc-row button').first().focus()
      release()
      await page.locator('.draft-structure-panel[data-mode="dock"][data-open="true"]').waitFor()
      assert.equal(await panel.locator('.draft-toc-row').count(), 1)
      assert.ok(await page.evaluate(() => document.activeElement?.closest('.draft-toc-row')), 'focus stays on the row')
      assert.equal(await page.evaluate(() => localStorage.getItem('eqb.draftPaper.structurePinned')), null, 'an overlay is not remembered')
      await panel.getByRole('button', { name: '收起结构栏' }).click()
      await panel.waitFor({ state: 'detached' })
    } finally { release(); holdPagination = null }
  })

  await check('no page errors', () => assert.deepEqual(errors, []))
} finally {
  await browser.close()
  await server.close()
}
if (failures) { console.error(`${failures} check(s) failed`); process.exit(1) }
console.log('verify-draft-block-only: all checks passed')
