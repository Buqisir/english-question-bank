#!/usr/bin/env node
// verify-resource: browser-render
import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { createServer } from '../app/node_modules/vite/dist/node/index.js'
import { verifyListeningNotebookApi } from '../test-fixtures/listening-notebook-api.mjs'

const { chromium } = createRequire(new URL('../app/package.json', import.meta.url))('playwright')
const notebooksApi = '/api/listening-notebooks'
const listRoute = `**${notebooksApi}`
const listView = '/?view=my-space&spaceSection=listening-notebooks'
const emptyReason = '先收进至少一段材料'
const evidenceDir = process.env.BUB333_ARTIFACT_DIR

async function screenshot(page, name) {
  if (!evidenceDir) return
  mkdirSync(evidenceDir, { recursive: true })
  await page.screenshot({ path: path.join(evidenceDir, `${name}.png`), animations: 'disabled' })
}

const button = (scope, name) => scope.getByRole('button', { name, exact: true })
const link = (page, name) => page.getByRole('link', { name, exact: true })
const dialog = (page, name) => page.getByRole('dialog', { name, exact: true })
const detailView = id => `/?view=listening-notebook&notebookId=${id}`

async function front(page) {
  await page.bringToFront()
  await page.waitForFunction(() => document.visibilityState === 'visible' && document.hasFocus())
}

function awaitGate(signal, message) {
  return Promise.race([signal, delay(7000, undefined, { ref: false }).then(() => { throw new Error(message) })])
}

async function create(page, name) {
  await button(page, '新建题本').click()
  const edit = dialog(page, '新建题本')
  await edit.getByRole('textbox', { name: '题本名称' }).fill(name)
  const response = page.waitForResponse(reply => new URL(reply.url()).pathname === notebooksApi && reply.request().method() === 'POST')
  await button(edit, '创建题本').click()
  const reply = await response
  assert.equal(reply.status(), 201, await reply.text())
  await link(page, name).waitFor()
  return (await reply.json()).notebook.id
}

async function openRename(page, name) {
  await button(page, `${name}的更多操作`).click()
  await page.getByRole('menuitem', { name: '重命名', exact: true }).click()
  return dialog(page, '重命名题本')
}

async function removeOnlyItem(page) {
  await page.goto(page.url())
  await button(page, /的更多操作$/).click()
  await page.getByRole('menuitem', { name: '移出题本', exact: true }).click()
  await page.getByText('题本里还没有题。', { exact: false }).waitFor()
}

async function verifySharing(first, second, base, id, addItem) {
  const url = base + detailView(id)
  const sharePath = `${notebooksApi}/${id}/share`
  const detail = async () => (await first.request.get(base + notebooksApi + '/' + id)).json()
  const share = button(first, '分享题本')
  const shareDialog = dialog(first, '分享题本')
  await front(first)
  await first.goto(url)
  await first.getByText(emptyReason, { exact: true }).waitFor()
  assert.equal(await share.isDisabled(), true)
  assert.equal(await share.getAttribute('aria-describedby'), await first.getByText(emptyReason, { exact: true }).getAttribute('id'))
  await screenshot(first, 'empty-share-disabled')

  await addItem(id)
  await first.reload()
  await share.click()
  await front(second)
  await second.goto(url)
  await removeOnlyItem(second)
  await front(first)
  const denied = first.waitForResponse(reply => new URL(reply.url()).pathname === sharePath && reply.request().method() === 'POST')
  await button(shareDialog, '创建分享').click()
  const refusal = await denied
  assert.equal(refusal.status(), 409)
  assert.deepEqual(await refusal.json(), { error: emptyReason, code: 'LISTENING_NOTEBOOK_EMPTY' })
  await shareDialog.getByText(emptyReason, { exact: true }).waitFor()
  assert.equal(await button(shareDialog, '创建分享').isDisabled(), true)
  assert.equal((await detail()).notebook.shareId, null)
  await screenshot(first, 'last-item-removed-before-confirmation')

  await addItem(id)
  await first.reload()
  await share.click()
  await button(shareDialog, '创建分享').click()
  await shareDialog.getByRole('textbox', { name: '分享链接' }).waitFor()
  const { notebook: { shareId } } = await detail()
  assert.match(shareId, /^[A-Za-z0-9_-]{43}$/)
  const publicUrl = `${base}/api/public/listening-notebooks/${shareId}`
  assert.equal((await (await first.request.get(publicUrl)).json()).items.length, 1)
  await button(shareDialog, '关闭').click()
  await removeOnlyItem(first)
  assert.equal((await detail()).notebook.shareId, shareId)
  assert.deepEqual((await (await first.request.get(publicUrl)).json()).items, [])
  await button(first, '管理分享').click()
  await screenshot(first, 'empty-share-still-manageable')
  await button(shareDialog, '撤销分享').click()
  await button(first.getByRole('alertdialog'), '撤销分享').click()
  await first.getByText(emptyReason, { exact: true }).waitFor()
  assert.equal(await share.isDisabled(), true)
  assert.equal((await first.request.get(publicUrl)).status(), 404)
  console.log('PASS browser share: empty guidance, second-tab last removal before confirmation, nonempty share, retained empty share and revocation')
}

async function verifyRefocus(first, second, base) {
  const firstReads = []
  first.on('request', request => {
    if (new URL(request.url()).pathname === notebooksApi && request.method() === 'GET') firstReads.push(request)
  })
  const listUrl = base + listView
  await front(first)
  await first.goto(listUrl)
  const id = await create(first, '初始题本')
  await front(second)
  await first.waitForFunction(() => !document.hasFocus())
  await second.goto(listUrl)
  await link(second, '初始题本').waitFor()
  await create(second, '另一标签新建')
  const peerEdit = await openRename(second, '初始题本')
  await peerEdit.getByRole('textbox').fill('另一标签改名')
  await button(peerEdit, '保存名称').click()
  await link(second, '另一标签改名').waitFor()

  const beforeReturn = firstReads.length
  await front(first)
  await first.evaluate(() => {
    document.dispatchEvent(new Event('visibilitychange'))
    window.dispatchEvent(new Event('focus'))
  })
  await link(first, '另一标签改名').waitFor()
  await link(first, '另一标签新建').waitFor()
  assert.equal(firstReads.length, beforeReturn + 1)
  assert.equal(await link(first, '初始题本').count(), 0)

  const captured = Promise.withResolvers()
  const late = Promise.withResolvers()
  const attempt = Promise.withResolvers()
  await first.route(listRoute, async route => {
    try {
      const response = await route.fetch()
      captured.resolve(response)
      await late.promise
      await route.fulfill({ response })
    } catch (error) {
      captured.reject(error)
    } finally {
      attempt.resolve()
    }
  }, { times: 1 })
  try {
    await front(second)
    await front(first)
    await awaitGate(captured.promise, 'No refocus list response was captured')
    const edit = await openRename(first, '另一标签改名')
    const field = edit.getByRole('textbox')
    await field.fill('本标签未完成编辑')
    await front(second)
    await create(second, '编辑期间另一标签新建')
    const whileEditing = firstReads.length
    await front(first)
    assert.equal(await field.inputValue(), '本标签未完成编辑')
    assert.equal(await field.evaluate(element => element === document.activeElement), true)
    assert.equal(firstReads.length, whileEditing)
    await screenshot(first, 'refocus-keeps-editor')

    const writeHeld = Promise.withResolvers()
    const writeAllowed = Promise.withResolvers()
    await first.route(`**${notebooksApi}/${id}`, async route => {
      writeHeld.resolve()
      await writeAllowed.promise
      await route.continue()
    }, { times: 1 })
    try {
      await button(edit, '保存名称').click()
      await awaitGate(writeHeld.promise, 'Rename did not reach the network')
      await front(second)
      await front(first)
      assert.equal(firstReads.length, whileEditing)
      assert.equal(await field.inputValue(), '本标签未完成编辑')
    } finally {
      writeAllowed.resolve()
    }
    await link(first, '本标签未完成编辑').waitFor()
    await link(first, '编辑期间另一标签新建').waitFor()
    late.resolve()
    await awaitGate(attempt.promise, 'Old list response was not released')
    await first.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    assert.equal(await link(first, '另一标签改名').count(), 0)
    assert.equal(await link(first, '本标签未完成编辑').count(), 1)
    assert.equal(firstReads.length, whileEditing + 1)
    await screenshot(first, 'refocused-after-write')

    await first.route(listRoute, route => route.fulfill({ status: 503, json: { error: 'fixture failure' } }), { times: 1 })
    await front(second)
    await create(second, '失败后重试可见')
    await front(first)
    await first.getByText('读取题本失败，请重试。', { exact: true }).waitFor()
    assert.equal(await link(first, '本标签未完成编辑').count(), 1)
    assert.equal(await link(first, '编辑期间另一标签新建').count(), 1)
    assert.equal(await link(first, '失败后重试可见').count(), 0)
    await screenshot(first, 'refresh-failure-keeps-last-list')
    await button(first, '重试').click()
    await link(first, '失败后重试可见').waitFor()
    console.log('PASS browser list: two-tab create and rename, coalesced refocus, protected editor and pending write, late reply discarded, failure preserves rows and retry works')
    return id
  } finally {
    late.resolve()
  }
}

await verifyListeningNotebookApi({ async checkBrowser({ origin, sessionCookie, addItem }) {
  const app = fileURLToPath(new URL('../app/', import.meta.url))
  const proxy = { target: origin, changeOrigin: false }
  const vite = await createServer({ root: app, logLevel: 'warn', server: {
    host: '127.0.0.1', port: 0, hmr: false, proxy: { '/api': proxy, '/paper-assets': proxy },
  } })
  try {
    await vite.listen()
    const base = `http://127.0.0.1:${vite.httpServer.address().port}`
    console.log(`BUB-333 browser fixture API ${origin}, UI ${base}`)
    const browser = await chromium.launch({ headless: true, channel: 'chromium' })
    try {
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
      const equals = sessionCookie.indexOf('=')
      await context.addCookies([{ url: base, name: sessionCookie.slice(0, equals), value: sessionCookie.slice(equals + 1), httpOnly: true }])
      const first = await context.newPage()
      const second = await context.newPage()
      const errors = []
      for (const page of [first, second]) {
        page.setDefaultTimeout(7000)
        page.on('pageerror', error => errors.push(error.message))
        // Playwright normally emulates focus for every page, even in background tabs.
        const session = await context.newCDPSession(page)
        await session.send('Emulation.setFocusEmulationEnabled', { enabled: false })
      }
      const id = await verifyRefocus(first, second, base)
      await verifySharing(first, second, base, id, addItem)
      assert.deepEqual(errors, [])
      console.log('PASS BUB-333 Chromium with real application routes and isolated API')
    } finally {
      await browser.close()
    }
  } finally {
    await vite.close()
  }
} })
