#!/usr/bin/env node
// BUB-630：Owner 在整卷页点转正、撤回、回滚时，提示分清「没成」和「说不准」。
// 真浏览器、真实整卷页，只有接口是假的。起因：服务器已经改了、只是回信丢了，屏幕却说「没成功，公开版没变」。
// 可选参数：截图目录（给了就按电脑 1470×801 2 倍屏和手机各截一套）。
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { chromium, devices } from '../app/node_modules/playwright/index.mjs'
import { createServer } from '../app/node_modules/vite/dist/node/index.js'
import { routePaperBrowseOpenScreen } from './lib/paperBrowseOpenScreenFixture.mjs'

const root = path.resolve(import.meta.dirname, '..')
const shots = process.argv[2] ? path.resolve(process.argv[2]) : null
if (shots) mkdirSync(shots, { recursive: true })
const paperId = 'paper-publication-outcome-fixture'
const revisionId = 'rev-5f0f3c1e-2f6b-4f0e-8d53-6d1c2b7a9e10'
const owner = { id: 'owner-fixture', username: '演示账号', role: 'owner', accountKind: 'human' }
const actorScope = { authMode: 'enforced', userId: owner.id, role: owner.role, accountKind: owner.accountKind }
const asset = { schemaVersion: 'paper-asset-v1',
  paper: { paperId, title: '2026 年高三英语模拟卷（演示）', assetVersion: 2 },
  content: { blocks: [], groups: {}, questions: {} }, answerKey: { answers: {} } }
const candidate = { revisionId, revisionNumber: 2, finalizedAt: null, bundleDigest: 'sha256:b', rendererBuildId: 'fixture' }
const operationId = '7b0c8a52-7a3e-4d0e-9f54-0d2b8f6f1c11'

const actions = {
  转正: { path: `/revisions/${revisionId}/publish`, state: { pending: true, candidate, rollbackTarget: null },
    reviewRevision: revisionId, ok: { status: 'published' }, done: '已转正，公开页已换成这一版',
    start: async page => { await page.getByRole('button', { name: '转正', exact: true }).click() } },
  撤回: { path: '/withdraw', state: { pending: false, candidate: null, rollbackTarget: null },
    ok: { status: 'withdrawn' }, done: '已撤回，老师现在看不到这张卷',
    start: async page => {
      await page.locator('.topbar').getByRole('button', { name: '更多', exact: true }).click()
      await page.getByRole('menuitem', { name: /撤回为软发布/ }).click()
    } },
  回滚: { path: '/rollbacks/', state: { pending: false, candidate: null, rollbackTarget: { versionName: 'v1', createdAt: null } },
    ok: { status: 'committed' }, done: '已回滚，老师现在看到的是 v1',
    start: async page => { await page.getByRole('button', { name: '回滚', exact: true }).click() } },
}
const answer = (status, code, error, extra) => route => route.fulfill({ status, json: { code, error, ...extra } })
const lost = route => route.abort('connectionreset')
const refused = task => `${task}没成功，公开版没变`
const unknown = task => `${task}结果还在核对，先别重试，稍后刷新看公开版`
const cases = [
  ...Object.keys(actions).flatMap(task => [
    [task, '正常', route => route.fulfill({ json: actions[task].ok }), actions[task].done],
    [task, '回信丢失', lost, unknown(task)],
    [task, '服务器出错 500', answer(500, 'IMPORT_REVIEW_FAILED', '内部错误'), unknown(task)],
    [task, '代理超时 504', route => route.fulfill({ status: 504, contentType: 'text/html', body: '<h1>504</h1>' }), unknown(task)],
    [task, '回信读到一半', route => route.fulfill({ status: 200, contentType: 'application/json', body: '{"status":' }), unknown(task)],
    [task, '服务器答待核实', answer(409, 'IMPORT_REVIEW_PROMOTION_UNKNOWN', '发布结果待核实', { operationId }), unknown(task), '操作编号'],
    [task, '被明确退回', answer(409, 'IMPORT_REVIEW_REVISION_CHANGED', '版本已变化，请刷新状态。'), refused(task), '版本已变化'],
    // 占着发布槽位的可能正是上一次丢了回信的那次，不能说「没变」；编号是占着槽位的那个操作的。
    [task, '发布槽位被占', answer(409, 'IMPORT_REVIEW_PROMOTION_BUSY', '发布服务正忙，请稍后刷新状态。', { operationId }), unknown(task), operationId],
  ]),
  ['转正', '服务器答 500 待确认', answer(500, 'IMPORT_REVIEW_PROMOTION_UNKNOWN', '发布结果待确认。请刷新状态核实。'), unknown('转正')],
  ['转正', '内存紧张', answer(503, 'IMPORT_REVIEW_PROMOTION_MEMORY_BUSY', '服务器内存紧张，这次没有发布。请过几分钟再试。', { retryable: true }),
    refused('转正'), '这次没有发布'],
  ['转正', '核验没完成', answer(503, 'IMPORT_REVIEW_PUBLICATION_COMPATIBILITY_REJECTED', '发布核验尚未完成。请刷新状态后查看审核结果。', { retryable: true }),
    refused('转正'), '发布核验尚未完成'],
]

// 自己的依赖缓存：几个页面检查同时跑、共用一份时会互相作废，页面打不开。
const cacheDir = mkdtempSync(path.join(tmpdir(), 'eqb-publication-notices-'))
const server = await createServer({ root: path.join(root, 'app'), cacheDir, logLevel: 'error', server: { port: 0, host: '127.0.0.1' } })
await server.listen()
const origin = `http://127.0.0.1:${server.httpServer.address().port}`
const browser = await chromium.launch({ headless: true, channel: 'chromium' })

// 机器忙时整卷页要十几秒才打开：等它开好再点，不占点按的时限。
const OPEN_MS = 60_000
const firstButton = { 转正: '转正', 撤回: '更多', 回滚: '回滚' }
async function run([task, name, reply, expected, detail], contextOptions, shotName) {
  const action = actions[task]
  const context = await browser.newContext(contextOptions)
  try {
    const page = await context.newPage()
    page.setDefaultTimeout(30_000)
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    let writes = 0
    await page.route('**/api/**', route => {
      const url = new URL(route.request().url())
      if (route.request().method() === 'POST' && url.pathname.startsWith(`/api/import-reviews/papers/${paperId}`)) {
        assert.ok(url.pathname.includes(action.path), url.pathname)
        writes += 1
        return reply(route)
      }
      if (url.pathname === '/api/auth/me') return route.fulfill({ json: { authRequired: true, user: owner } })
      if (url.pathname.endsWith('/pending-publication')) return route.fulfill({ json: { paperId, publishable: true, unresolvedIssueCount: 0,
        currentPublication: { versionName: 'v2', visibility: 'public' }, ...action.state } })
      return route.fulfill({ status: 404, json: { error: 'Fixture route missing' } })
    })
    await routePaperBrowseOpenScreen(page, () => ({ asset, actorScope,
      productReview: { status: 'ok', detail: { paperId, latest: { id: revisionId }, discussionThreadId: null, published: null } },
      consumption: { disposition: 'ready', paperId, sourceAssetVersion: 2, selections: [] } }))
    await page.goto(`${origin}/?${new URLSearchParams({ view: 'paper-browse', paperId,
      ...(action.reviewRevision ? { reviewRevision: action.reviewRevision } : {}) })}`, { timeout: OPEN_MS })
    await page.getByRole('button', { name: firstButton[task], exact: true }).waitFor({ timeout: OPEN_MS })
    await page.evaluate(() => {
      window.publicationChanges = []
      window.addEventListener('eqb:paper-publication-change', event => window.publicationChanges.push(event.detail))
    })
    await action.start(page)
    await page.getByRole('button', { name: `确认${task}`, exact: true }).click()
    const notice = page.locator('.paper-review-notice').filter({ hasText: expected })
    await notice.waitFor()
    const text = await notice.innerText()
    if (detail) assert.ok(text.includes(detail), `${task} ${name}：${text}`)
    const isRefused = expected === refused(task)
    // 说不准时不许同时说「没变」，也不给重试。
    if (expected === unknown(task)) assert.doesNotMatch(text, /没变|没成功/u)
    assert.equal(await page.getByRole('button', { name: `重试${task}`, exact: true }).count(), isRefused ? 1 : 0, `${task} ${name}：重试键`)
    assert.deepEqual(await page.evaluate(() => window.publicationChanges), isRefused ? [] : [paperId], `${task} ${name}：通知别处重读`)
    assert.equal(writes, 1)
    if (shotName) await page.screenshot({ path: path.join(shots, `${shotName}.png`) })
    if (expected === unknown(task)) {
      await Promise.all([page.waitForURL(url => !url.searchParams.has('reviewRevision') && url.searchParams.get('paperId') === paperId),
        notice.getByRole('button', { name: '刷新', exact: true }).click()])
    }
    assert.deepEqual(errors, [])
  } finally { await context.close() }
}

const desktop = { viewport: { width: 1470, height: 801 }, deviceScaleFactor: shots ? 2 : 1 }
const { defaultBrowserType: _browser, ...phone } = devices['iPhone 13']
const failures = []
async function pool(jobs) {
  const queue = [...jobs]
  await Promise.all(Array.from({ length: 4 }, async () => {
    for (let job = queue.shift(); job; job = queue.shift()) {
      const [item, options, shot] = job
      try { await run(item, options, shot) } catch (error) { failures.push(`${item[0]} · ${item[1]}：${error.message.split('\n')[0]}`) }
    }
  }))
}
try {
  // 先开一次页面，让 Vite 把依赖编好（中途会自己刷新），不算在各项里；真有问题，后面各项会报。
  await run(cases[0], desktop).catch(() => {})
  await pool(cases.map(item => [item, desktop, shots && `电脑-${item[0]}-${item[1]}`]))
  if (shots) await pool(cases.map(item => [item, phone, `手机-${item[0]}-${item[1]}`]))
} finally {
  await browser.close()
  await server.close()
  rmSync(cacheDir, { recursive: true, force: true })
}
if (failures.length) { console.error(`FAIL ${failures.length}/${cases.length}\n${failures.join('\n')}`); process.exit(1) }
console.log(`PASS 转正、撤回、回滚共 ${cases.length} 种回信，提示分得清「没成」和「说不准」`)
