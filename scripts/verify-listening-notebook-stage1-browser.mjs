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

async function setSession(context, base, cookie) {
  const equals = cookie.indexOf('=')
  await context.addCookies([{ url: base, name: cookie.slice(0, equals), value: cookie.slice(equals + 1), httpOnly: true }])
}

async function newTab(context) {
  const page = await context.newPage()
  page.setDefaultTimeout(7000)
  // Playwright normally emulates focus for every page, even in the background.
  const session = await context.newCDPSession(page)
  await session.send('Emulation.setFocusEmulationEnabled', { enabled: false })
  return page
}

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
  let sharePosts = 0
  first.on('request', request => {
    if (new URL(request.url()).pathname === sharePath && request.method() === 'POST') sharePosts++
  })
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

  await button(shareDialog, '取消').click()
  await first.locator('dialog[open]').waitFor({ state: 'detached' })
  assert.equal(await share.isDisabled(), true, 'closing the refusal must not make the stale notebook shareable again')
  await first.getByText(emptyReason, { exact: true }).waitFor()
  await share.evaluate(element => element.click())
  assert.equal(await shareDialog.isVisible(), false)
  assert.equal(sharePosts, 1)
  await screenshot(first, 'closed-refusal-stays-disabled')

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

async function verifyIdentity(browser, base, { sessionCookie, peerSessionCookie, peerName, authFails }) {
  const context = await browser.newContext()
  const ownName = authFails ? '身份失败账号 A 的题本' : '身份迟到账号 A 的题本'
  try {
    await setSession(context, base, sessionCookie)
    const first = await newTab(context)
    const second = await newTab(context)
    await front(first)
    await first.goto(base + listView)
    await create(first, ownName)
    await first.evaluate((peerName) => {
      const receipt = { exposed: false, rechecks: 0 }
      window.notebookIdentityReceipt = receipt
      new MutationObserver(() => {
        const identity = document.querySelector('.topbar-username')?.textContent
        if (identity !== 'owner' && document.querySelector('.notebook-collection')?.textContent.includes(peerName)) {
          receipt.exposed = true
        }
      }).observe(document.body, { subtree: true, childList: true, characterData: true })
      window.addEventListener('eqb:auth-session-change', () => { receipt.rechecks++ })
    }, peerName)
    const allowIdentity = Promise.withResolvers()
    const listReply = first.waitForResponse(reply => new URL(reply.url()).pathname === notebooksApi && reply.request().method() === 'GET')
    try {
      await first.route('**/api/auth/me', async route => {
        await allowIdentity.promise
        if (authFails) await route.fulfill({ status: 503, json: { error: 'fixture offline' } })
        else await route.continue()
      })
      await front(second)
      await first.waitForFunction(() => !document.hasFocus())
      // Model a legitimate cookie switch in another tab with session broadcasts unavailable.
      await setSession(context, base, peerSessionCookie)
      await front(first)
      const reply = await listReply
      assert.equal(reply.status(), 200)
      assert.ok((await reply.json()).notebooks.some(notebook => notebook.name === peerName), 'server must actually return account B data')
      await first.waitForFunction(() => {
        const { exposed, rechecks } = window.notebookIdentityReceipt
        return exposed || rechecks
      })
      assert.equal(await first.evaluate(() => window.notebookIdentityReceipt.exposed), false, 'B rows rendered before identity was confirmed')
      assert.equal(await first.evaluate(() => window.notebookIdentityReceipt.rechecks), 1)
      assert.equal(await link(first, peerName).count(), 0)
    } finally {
      allowIdentity.resolve()
    }
    if (authFails) {
      await first.getByRole('button', { name: '登录', exact: true }).waitFor()
      assert.equal(await link(first, peerName).count(), 0)
      assert.equal(await first.evaluate(() => window.notebookIdentityReceipt.exposed), false)
    } else {
      await link(first, peerName).waitFor()
      assert.equal(await link(first, ownName).count(), 0)
      assert.equal(await first.evaluate(() => window.notebookIdentityReceipt.exposed), false)
    }
    await screenshot(first, authFails ? 'identity-failed-no-cross-account-rows' : 'identity-confirmed-peer-rows')
    console.log(`PASS browser identity: B list arrives first, auth ${authFails ? 'fails closed' : 'then confirms B'}`)
  } finally {
    await context.close()
  }
}

async function holdIdentity(page, fail = false) {
  const release = Promise.withResolvers()
  await page.route('**/api/auth/me', async route => {
    await release.promise
    if (fail) await route.fulfill({ status: 503, json: { error: 'fixture offline' } })
    else await route.continue()
  })
  return release.resolve
}

async function verifyAccountBoundCreate(browser, base, sessionCookie, peerSessionCookie) {
  const context = await browser.newContext()
  try {
    await setSession(context, base, sessionCookie)
    const first = await newTab(context)
    const second = await newTab(context)
    await front(first)
    await first.goto(base + listView)
    await button(first, '新建题本').click()
    const edit = dialog(first, '新建题本')
    const name = '账号 A 未保存的题本'
    await edit.getByRole('textbox').fill(name)
    await first.evaluate(() => {
      window.notebookCreateSessionRefresh = false
      window.addEventListener('eqb:auth-session-change', () => { window.notebookCreateSessionRefresh = true })
    })
    const release = await holdIdentity(first)
    try {
      await front(second)
      await first.waitForFunction(() => !document.hasFocus())
      await setSession(context, base, peerSessionCookie)
      const peerRows = async () => (await (await second.request.get(base + notebooksApi)).json()).notebooks
      const before = await peerRows()
      await front(first)
      const saved = first.waitForResponse(reply => new URL(reply.url()).pathname === notebooksApi && reply.request().method() === 'POST')
      await button(edit, '创建题本').click()
      const reply = await saved
      const body = await reply.json()
      const after = await peerRows()
      console.log(`Account-bound create: status=${reply.status()}, B collection count ${before.length} -> ${after.length}`)
      assert.deepEqual(after, before, 'submitting A’s form must not add a persistent notebook to B')
      assert.equal(reply.status(), 409)
      assert.equal(body.code, 'LISTENING_NOTEBOOK_ACTOR_CHANGED')
      await first.waitForFunction(() => window.notebookCreateSessionRefresh === true)
    } finally {
      release()
    }
    await first.getByRole('heading', { name: '听力题本', exact: true }).waitFor()
    assert.equal(await link(first, name).count(), 0)
    await screenshot(first, 'account-bound-create')
    console.log('PASS browser create: old form refused before writing to B, session refreshed')
  } finally {
    await context.close()
  }
}

async function verifyList401(browser, base, sessionCookie) {
  const context = await browser.newContext()
  try {
    await setSession(context, base, sessionCookie)
    const first = await newTab(context)
    const second = await newTab(context)
    await front(first)
    await first.goto(base + listView)
    const name = '会话失效前的私有题本'
    await create(first, name)
    await first.evaluate(() => {
      window.notebook401SessionRefresh = false
      window.addEventListener('eqb:auth-session-change', () => { window.notebook401SessionRefresh = true })
    })
    const release = await holdIdentity(first, true)
    const listReply = first.waitForResponse(reply => new URL(reply.url()).pathname === notebooksApi && reply.request().method() === 'GET')
    const identity = first.waitForResponse(reply => new URL(reply.url()).pathname === '/api/auth/me')
    try {
      await front(second)
      await first.waitForFunction(() => !document.hasFocus())
      await context.clearCookies()
      await front(first)
      assert.equal((await listReply).status(), 401)
      await first.waitForFunction(() => window.notebook401SessionRefresh
        || document.body.textContent.includes('登录已失效。请重新登录后重试。'))
    } finally {
      release()
    }
    assert.equal((await identity).status(), 503)
    assert.equal(await link(first, name).count(), 0, 'the private row must disappear after a list 401 plus an identity 503')
    assert.equal(await first.evaluate(() => window.notebook401SessionRefresh), true)
    await first.getByRole('button', { name: '登录', exact: true }).waitFor()
    await screenshot(first, 'list-401-clears-private-rows')
    console.log('PASS browser list 401: private rows cleared and failed identity refresh returns to login')
  } finally {
    await context.close()
  }
}

async function verifyRetiredForm(browser, base, sessionCookie, peerSessionCookie, peerName, status) {
  const context = await browser.newContext()
  try {
    await setSession(context, base, sessionCookie)
    const first = await newTab(context)
    const second = await newTab(context)
    await front(first)
    await first.goto(base + listView)
    await button(first, '新建题本').click()
    const edit = dialog(first, '新建题本')
    await edit.getByRole('textbox').fill('旧账号仍未保存的题本')
    const releaseIdentity = await holdIdentity(first)
    const committed = Promise.withResolvers()
    const deliverOldWrite = Promise.withResolvers()
    const reply = first.waitForResponse(response => new URL(response.url()).pathname === notebooksApi && response.request().method() === 'POST')
    await first.route(listRoute, async route => {
      if (route.request().method() !== 'POST') return route.continue()
      try {
        const response = await route.fetch()
        committed.resolve(response.status())
        await deliverOldWrite.promise
        await route.fulfill({ response })
      } catch (error) {
        committed.reject(error)
        throw error
      }
    })
    try {
      await front(second)
      await first.waitForFunction(() => !document.hasFocus())
      if (status === 401) await context.clearCookies()
      else await setSession(context, base, peerSessionCookie)
      await front(first)
      await button(edit, '创建题本').click()
      assert.equal(await awaitGate(committed.promise, 'Old write did not reach the server'), status)
      if (status === 401) await setSession(context, base, peerSessionCookie)
      releaseIdentity()
      await link(first, peerName).waitFor()
      await button(first, '新建题本').click()
      const field = edit.getByRole('textbox')
      await field.fill('账号 B 的未保存输入')
      await field.evaluate(element => {
        window.notebookPeerField = element
        window.notebookRetiredRefreshes = 0
        window.addEventListener('eqb:auth-session-change', () => { window.notebookRetiredRefreshes++ })
      })
      deliverOldWrite.resolve()
      assert.equal((await reply).status(), status)
      await (await reply).finished()
      await first.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
      const state = await first.evaluate(() => ({
        refreshes: window.notebookRetiredRefreshes,
        sameField: window.notebookPeerField.isConnected && window.notebookPeerField === document.querySelector('dialog[open] input'),
        text: window.notebookPeerField.value,
      }))
      assert.deepEqual(state, { refreshes: 0, sameField: true, text: '账号 B 的未保存输入' }, `a retired ${status} must not replace B’s editing form`)
      await screenshot(first, `retired-${status}-keeps-peer-editor`)
      console.log(`PASS browser retired ${status}: same B input, same value, no additional session refresh`)
    } finally {
      releaseIdentity()
      deliverOldWrite.resolve()
    }
  } finally {
    await context.close()
  }
}

async function verifyRestoreSequence(first, second, base, addItem, order) {
  await front(first)
  await first.goto(base + listView)
  const id = await create(first, `恢复响应排序 ${order}`)
  const { items: [x, y] } = await addItem(id, [6, 7])
  const itemPath = item => `${notebooksApi}/${id}/items/${item.id}`
  const yRow = first.locator(`[data-notebook-item="${y.id}"]`)
  const share = button(first, '分享题本')
  const shareDialog = dialog(first, '分享题本')
  const undo = button(first, '撤销')
  const sharePath = `${notebooksApi}/${id}/share`
  const activeItems = async () => (await (await first.request.get(base + notebooksApi + '/' + id)).json()).items.map(item => item.id)
  const restoreStarted = Promise.withResolvers()
  const sendRestore = Promise.withResolvers()
  const restoreCommitted = Promise.withResolvers()
  const deliverRestore = Promise.withResolvers()
  const shareCommitted = Promise.withResolvers()
  const deliverShare = Promise.withResolvers()
  const confirm = button(shareDialog, '创建分享')
  let shareRequests = 0
  await first.goto(base + detailView(id))
  await button(yRow, /的更多操作$/).click()
  await first.getByRole('menuitem', { name: '移出题本', exact: true }).click()
  await undo.waitFor()

  if (order === 'new-after-refusal') {
    const removed = await second.request.delete(base + itemPath(x), { headers: { origin: base } })
    assert.equal(removed.status(), 200, await removed.text())
    let restoreRequests = 0
    first.on('request', request => {
      if (new URL(request.url()).pathname === `${itemPath(y)}/restore`) restoreRequests++
    })
    const shareFinished = Promise.withResolvers()
    const emptyShare = async route => {
      const response = await route.fetch()
      shareCommitted.resolve(response.status())
      await deliverShare.promise
      await route.fulfill({ response })
      shareFinished.resolve()
    }
    await first.route(`**${sharePath}`, emptyShare)
    try {
      await share.click()
      await confirm.click()
      assert.equal(await awaitGate(shareCommitted.promise, 'Empty share did not reach its transaction'), 409)
      // Programmatic activation reaches the toast handler even while the modal prevents pointer access.
      await first.locator('.eqb-toast-action').evaluate(element => element.click())
      await first.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
      assert.deepEqual(await activeItems(), [])
      assert.equal(restoreRequests, 0, 'a share write must also block a competing restore handler')
    } finally {
      deliverShare.resolve()
      await awaitGate(shareFinished.promise, 'Held share response did not finish')
      await first.unroute(`**${sharePath}`, emptyShare)
    }
    await shareDialog.getByText(emptyReason, { exact: true }).waitFor()
    await button(shareDialog, '取消').click()
    await first.locator('dialog[open]').waitFor({ state: 'detached' })
    assert.equal(await share.isDisabled(), true)
    const restored = first.waitForResponse(reply => new URL(reply.url()).pathname === `${itemPath(y)}/restore`)
    await undo.click()
    assert.equal((await restored).status(), 200)
    assert.deepEqual(await activeItems(), [y.id])
    await yRow.waitFor()
    assert.equal(await share.isEnabled(), true)
    await screenshot(first, 'new-restore-enables-sharing')
    console.log('PASS browser restore: active share blocks the competing handler; fresh restore after 409 reaches DB and restores the DOM')
    return
  }

  const oldAck = first.waitForResponse(reply => new URL(reply.url()).pathname === `${itemPath(y)}/restore`)
  const holdRestore = async route => {
    try {
      restoreStarted.resolve()
      if (order !== 'committed-old-ack') await sendRestore.promise
      const response = await route.fetch()
      restoreCommitted.resolve(response.status())
      await deliverRestore.promise
      await route.fulfill({ response })
    } catch (error) {
      restoreCommitted.reject(error)
      throw error
    }
  }
  await first.route(`**${itemPath(y)}/restore`, holdRestore)
  const holdShare = async route => {
    shareRequests++
    try {
      const response = await route.fetch()
      shareCommitted.resolve(response.status())
      await deliverShare.promise
      await route.fulfill({ response })
    } catch (error) {
      shareCommitted.reject(error)
      throw error
    }
  }
  await first.route(`**${sharePath}`, holdShare)
  async function finishRestore() {
    deliverRestore.resolve()
    const response = await oldAck
    assert.equal(response.status(), 200)
    await response.finished()
    await first.waitForFunction(() => !document.querySelector('.eqb-toast-action[aria-disabled="true"]'))
  }
  try {
    await undo.click()
    await awaitGate(restoreStarted.promise, 'Restore did not leave the UI')
    if (order === 'committed-old-ack') assert.equal(await awaitGate(restoreCommitted.promise, 'Old restore did not commit'), 200)
    for (const item of order === 'committed-old-ack' ? [x, y] : [x]) {
      const removed = await second.request.delete(base + itemPath(item), { headers: { origin: base } })
      assert.equal(removed.status(), 200, await removed.text())
    }
    await share.click()
    await confirm.waitFor()
    if (await confirm.isEnabled()) {
      // Reproduce the unfenced sequence on the reviewed base with real transactions.
      await confirm.click()
      assert.equal(await awaitGate(shareCommitted.promise, 'Overlapping share did not reach the server'), 409)
      sendRestore.resolve()
      assert.equal(await awaitGate(restoreCommitted.promise, 'Delayed restore did not commit'), 200)
      if (order === 'restore-first') {
        await finishRestore()
        await yRow.waitFor({ state: 'attached' })
      }
      deliverShare.resolve()
      await shareDialog.getByText(emptyReason, { exact: true }).waitFor()
      if (order !== 'restore-first') await finishRestore()
      await button(shareDialog, '取消').click()
      await first.locator('dialog[open]').waitFor({ state: 'detached' })
      const dbRows = await activeItems()
      if (order === 'committed-old-ack') {
        assert.deepEqual(dbRows, [])
        assert.equal(await yRow.count(), 0, 'an older restore ACK must not resurrect a deleted item after 409')
      } else {
        assert.deepEqual(dbRows, [y.id])
        assert.equal(await yRow.count(), 1, `${order}: the UI reports empty although a later restore committed`)
      }
      assert.fail(`${order}: share creation reached the server while an item write was active`)
    }

    await confirm.evaluate(element => element.click())
    assert.equal(shareRequests, 0)
    sendRestore.resolve()
    assert.equal(await awaitGate(restoreCommitted.promise, 'Delayed restore did not commit'), 200)
    await finishRestore()
    await confirm.waitFor()
    assert.equal(await confirm.isEnabled(), true)
    assert.equal(shareRequests, 0)

    if (order !== 'committed-old-ack') {
      assert.deepEqual(await activeItems(), [y.id])
      assert.equal(await yRow.count(), 1)
      deliverShare.resolve()
      await confirm.click()
      assert.equal(await awaitGate(shareCommitted.promise, 'Sequential share did not commit'), 200)
      await shareDialog.getByRole('textbox', { name: '分享链接' }).waitFor()
      await screenshot(first, `serial-restore-${order}`)
      console.log(`PASS browser restore ${order}: attempted overlap blocked, real DB and DOM agree, sequential share succeeds`)
      return
    }

    deliverShare.resolve()
    await confirm.click()
    assert.equal(await awaitGate(shareCommitted.promise, 'Sequential empty share did not commit'), 409)
    await shareDialog.getByText(emptyReason, { exact: true }).waitFor()
    await button(shareDialog, '取消').click()
    await first.locator('dialog[open]').waitFor({ state: 'detached' })
    assert.deepEqual(await activeItems(), [])
    assert.equal(await yRow.count(), 0)
    assert.equal(await share.isDisabled(), true)
    await screenshot(first, 'late-restore-remains-empty')

    console.log('PASS browser restore: the old receipt settles before the empty refusal, which clears the DOM')
  } finally {
    sendRestore.resolve()
    deliverRestore.resolve()
    deliverShare.resolve()
    await first.unroute(`**${itemPath(y)}/restore`, holdRestore)
    await first.unroute(`**${sharePath}`, holdShare)
  }
}

async function keyActivate(page, target) {
  await target.focus()
  await page.keyboard.press('Enter')
}

async function assertFits(page, target) {
  const rect = await target.boundingBox()
  assert.ok(rect && rect.width > 0 && rect.x >= 0 && rect.x + rect.width <= 390, 'control or text overflows the 390px viewport')
  assert.deepEqual(await page.evaluate(() => [innerWidth, document.documentElement.scrollWidth]), [390, 390])
}

async function verifyKeyboardAndNarrow(browser, base, sessionCookie, addItem) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
  try {
    await setSession(context, base, sessionCookie)
    const page = await newTab(context)
    const title = 'W'.repeat(100)
    await page.goto(base + listView)
    const id = await create(page, title)
    const url = base + detailView(id)
    const share = button(page, '分享题本')
    const manage = button(page, '管理分享')
    const shareDialog = dialog(page, '分享题本')
    const heading = page.getByRole('heading', { name: title, exact: true })
    const reason = page.getByText(emptyReason, { exact: true })
    await page.goto(url)
    await reason.waitFor()
    await assertFits(page, reason)
    await assertFits(page, heading)
    await assertFits(page, share)
    assert.equal(await share.isDisabled(), true)
    await screenshot(page, '390-long-title-empty-share')

    await addItem(id)
    async function publish() {
      await page.reload()
      await keyActivate(page, share)
      await keyActivate(page, button(shareDialog, '创建分享'))
      await shareDialog.getByRole('textbox', { name: '分享链接' }).waitFor()
      await keyActivate(page, button(shareDialog, '关闭'))
      await page.locator('dialog[open]').waitFor({ state: 'detached' })
    }
    async function revoke() {
      await assertFits(page, manage)
      await keyActivate(page, manage)
      const revokeButton = button(shareDialog, '撤销分享')
      await revokeButton.waitFor()
      await assertFits(page, revokeButton)
      await keyActivate(page, revokeButton)
      const alert = page.getByRole('alertdialog')
      const confirm = button(alert, '撤销分享')
      await confirm.waitFor()
      await assertFits(page, confirm)
      await screenshot(page, '390-keyboard-revoke')
      await keyActivate(page, confirm)
      await page.locator('dialog[open]').waitFor({ state: 'detached' })
    }

    await publish()
    await revoke()
    assert.equal(await share.evaluate(element => document.activeElement === element), true, 'nonempty revocation restores the active trigger')
    await publish()
    await removeOnlyItem(page)
    await revoke()
    assert.equal(await share.isDisabled(), true)
    assert.equal(await heading.evaluate(element => document.activeElement === element), true, 'empty revocation restores the notebook heading')
    await assertFits(page, reason)
    await screenshot(page, '390-empty-revocation-focus')
    console.log('PASS browser 390: long title, complete guidance, reachable buttons and keyboard focus after both revocations')
  } finally {
    await context.close()
  }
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

await verifyListeningNotebookApi({ async checkBrowser({ origin, sessionCookie, peerSessionCookie, createPeerNotebook, addItem }) {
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
      await setSession(context, base, sessionCookie)
      const first = await newTab(context)
      const second = await newTab(context)
      const errors = []
      for (const page of [first, second]) {
        page.on('pageerror', error => errors.push(error.message))
      }
      const id = await verifyRefocus(first, second, base)
      const peerName = '仅账号 B 拥有的题本'
      await createPeerNotebook(peerName)
      const cases = [
        ['identity delay', () => verifyIdentity(browser, base, { sessionCookie, peerSessionCookie, peerName, authFails: false })],
        ['identity failure', () => verifyIdentity(browser, base, { sessionCookie, peerSessionCookie, peerName, authFails: true })],
        ['persistent empty refusal', () => verifySharing(first, second, base, id, addItem)],
        ['keyboard revocation and 390 layout', () => verifyKeyboardAndNarrow(browser, base, sessionCookie, addItem)],
        ['account-bound create', () => verifyAccountBoundCreate(browser, base, sessionCookie, peerSessionCookie)],
        ['list 401 and identity 503', () => verifyList401(browser, base, sessionCookie)],
        ['retired create 409', () => verifyRetiredForm(browser, base, sessionCookie, peerSessionCookie, peerName, 409)],
        ['retired create 401', () => verifyRetiredForm(browser, base, sessionCookie, peerSessionCookie, peerName, 401)],
        ...['share-first', 'restore-first', 'committed-old-ack', 'new-after-refusal']
          .map(order => [order, () => verifyRestoreSequence(first, second, base, addItem, order)]),
      ]
      const failed = []
      for (const [name, run] of cases) {
        try { await run() }
        catch (error) {
          console.error(`FAIL ${name}`, error)
          failed.push(name)
        }
      }
      assert.deepEqual(failed, [])
      assert.deepEqual(errors, [])
      console.log('PASS BUB-333 Chromium with real application routes and isolated API')
    } finally {
      await browser.close()
    }
  } finally {
    await vite.close()
  }
} })
