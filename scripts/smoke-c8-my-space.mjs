#!/usr/bin/env node
// verify-resource: browser-render
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { rebuildGroupOwnershipFixture } from './lib/groupOwnershipFixture.mjs'
import { checkDataRoots } from './lib/checkDataRoots.mjs'
import { seedBankDatabaseWithConfirmedCanonicalGroups } from '../test-fixtures/paper-canonical/confirmedBankFixture.mjs'
import { waitForDictionary } from './lib/dictionaryReady.mjs'
import { ensureUserVocabularyShape } from '../server/vocabulary/vocabularyStore.mjs'

const rootDir = fileURLToPath(new URL('..', import.meta.url))
const { chromium } = createRequire(new URL('../app/package.json', import.meta.url))('playwright')
const tempRoot = mkdtempSync(path.join(tmpdir(), 'eqb-c8-my-space-smoke-'))
const dbPath = path.join(tempRoot, 'question-bank.sqlite')
const userDataDbPath = path.join(tempRoot, 'user-data.sqlite')
const userSpaceRoot = path.join(tempRoot, 'user-space-files')
const paperAssetsDir = path.join(tempRoot, 'paper-assets')
const children = []
const stopping = new Set()
process.once('exit', () => {
  for (const child of children) if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM')
})
const password = 'Only-for-local-smoke-330'
const evidenceDir = process.env.BUB330_SMOKE_ARTIFACT_DIR

async function capture(page, name) {
  if (!evidenceDir) return
  mkdirSync(evidenceDir, { recursive: true })
  await page.screenshot({ path: path.join(evidenceDir, `${name}.png`), animations: 'disabled' })
}

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

function start(command, args, { cwd = rootDir, env = process.env } = {}) {
  const child = spawn(command, args, { cwd, env, stdio: ['ignore', 'inherit', 'inherit'] })
  children.push(child)
  return new Promise((resolve, reject) => {
    child.on('error', reject)
    child.on('exit', (code, signal) => {
      if ((code || signal) && !stopping.has(child)) reject(new Error(`${command}: ${code ?? signal}`))
      else resolve()
    })
  })
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.on('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address()
      server.close(() => resolve(port))
    })
  })
}

async function waitForHttp(url) {
  const deadline = Date.now() + 25_000
  while (Date.now() < deadline) {
    try {
      if ((await fetch(url)).ok) return
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
  throw new Error(`Timed out waiting for ${url}`)
}

async function clickAtNaturalPosition(page, control, touch = false, mayScroll = true) {
  await control.waitFor()
  if (mayScroll && await control.getAttribute('role') !== 'menuitem') await control.scrollIntoViewIfNeeded()
  const hits = await control.evaluate((button) => {
    const { x, y, width, height } = button.getBoundingClientRect()
    const center = { x: x + width / 2, y: y + height / 2 }
    return {
      ...center,
      inside: width > 0 && height > 0 && x >= 0 && y >= 0 && x + width <= innerWidth && y + height <= innerHeight,
      hit: button.contains(document.elementFromPoint(center.x, center.y)),
    }
  })
  assert.ok(hits.inside && hits.hit, JSON.stringify(hits))
  if (touch) await page.touchscreen.tap(hits.x, hits.y)
  else await page.mouse.click(hits.x, hits.y)
}

async function awaitedSignal(signal, label) {
  let timer
  try {
    const result = await Promise.race([
      signal,
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`No signal for ${label}`)), 15_000) }),
    ])
    if (result instanceof Error) throw result
    return result
  } finally {
    clearTimeout(timer)
  }
}

async function holdExchange(page, pattern, { beforeRequest = false, override, dropResponse = false } = {}) {
  const held = Promise.withResolvers()
  const proceed = Promise.withResolvers()
  const delivery = Promise.withResolvers()
  let intercepted = false
  const handler = async (route) => {
    if (intercepted) return route.continue()
    intercepted = true
    try {
      if (beforeRequest) {
        held.resolve()
        if (await proceed.promise === false) {
          await route.abort()
          delivery.resolve(null)
          return
        }
      }
      const reply = override ?? { response: await route.fetch() }
      if (!beforeRequest) {
        held.resolve()
        await proceed.promise
      }
      if (dropResponse) await route.abort()
      else await route.fulfill(reply)
      delivery.resolve(reply.response?.status() ?? null)
    } catch (error) {
      held.resolve(error)
      delivery.resolve(error)
      await route.abort().catch(() => undefined)
    }
  }
  // Keep the interceptor active while Chromium is holding the response.
  await page.route(pattern, handler)
  return {
    held: held.promise,
    release: proceed.resolve,
    delivered: delivery.promise,
    dispose: () => page.unroute(pattern, handler),
  }
}

const holdResponse = (page, pattern, override) => holdExchange(page, pattern, { override })
const holdRequest = (page, pattern, { dropResponse = false } = {}) => holdExchange(page, pattern, { beforeRequest: true, dropResponse })

// 个人空间第一期起，PDF 柜（spaceSection=files）和听力题本（spaceSection=listening-notebooks）是首页的两个子页，
// 不再有页内分页。两页是同一个页面组件，站内切过去再后退回来，组件不卸载，原来分页切换要验的「离开再回来」照旧能验。
const openNotebooksSection = (page) => page.evaluate(() => {
  history.pushState(null, '', '/?view=my-space&spaceSection=listening-notebooks')
  window.dispatchEvent(new PopStateEvent('popstate'))
})
const backToFilesSection = (page) => page.goBack()

async function savePdf(page, origin, groupId, folderName) {
  const add = await page.request.post(`${origin}/api/draft-papers/current/items`, { data: { groupId } })
  assert.ok(add.ok(), await add.text())
  const { draftPaper } = await add.json()
  await page.goto(`${origin}/?view=draft-paper&draftPaperId=${draftPaper.id}`)
  await page.getByRole('button', { name: '导出', exact: true }).click()
  await page.getByRole('menuitem', { name: '学生卷存到个人空间' }).click()
  const save = page.getByRole('dialog', { name: '保存学生卷到个人空间' })
  await save.getByPlaceholder('新建文件夹').fill(folderName)
  await save.getByRole('button', { name: '新建', exact: true }).click()
  await save.getByRole('combobox', { name: '文件夹' }).locator('option').filter({ hasText: folderName }).waitFor({ state: 'attached' })
  const [result] = await Promise.all([
    page.waitForResponse((response) =>
      response.url().endsWith('/api/my-space/artifacts') && response.request().method() === 'POST', { timeout: 60_000 }),
    save.getByRole('button', { name: '保存', exact: true }).click(),
  ])
  assert.ok(result.ok(), await result.text())
  const { artifact } = await result.json()
  await save.waitFor({ state: 'hidden' })
  await page.getByRole('button', { name: '查看个人空间', exact: true }).click()
  await page.waitForURL(/view=my-space/)
  await page.locator(`[data-artifact-id="${artifact.id}"]`).waitFor()
  return artifact
}

async function folderSnapshot(page, origin) {
  const response = await page.request.get(`${origin}/api/my-space`)
  assert.ok(response.ok(), await response.text())
  return response.json()
}

async function fileWorkflow(page, origin, artifact, prefix, touch) {
  const row = page.locator(`[data-artifact-id="${artifact.id}"]`)
  const heading = (name) => page.getByRole('heading', { name, exact: true })
  const menu = (label) => page.getByRole('menuitem', { name: label, exact: true })
  const trigger = () => row.getByRole('button', { name: /^更多操作/ })
  const openFileMenu = () => clickAtNaturalPosition(page, trigger(), touch)
  const fileRequest = `**/api/my-space/artifacts/${artifact.id}`
  const filePath = path.join(userSpaceRoot, `${artifact.id}.pdf`)
  const originalSha = sha256(readFileSync(filePath))
  let renamed = `${prefix} 已改名`
  const initialFolderName = `${prefix} 起始文件夹`
  const folderButton = (name) => page.getByRole('button', { name: new RegExp(`^${name}(?:\\s|$)`) })
  await folderButton(initialFolderName).click()
  await openNotebooksSection(page)
  const staleSnapshot = await holdResponse(page, '**/api/my-space')
  await backToFilesSection(page)
  await awaitedSignal(staleSnapshot.held, 'old space snapshot')

  await openFileMenu()
  await capture(page, `${touch ? '390' : '1440'}-file-menu`)
  await clickAtNaturalPosition(page, menu('改名'), touch)
  const editor = row.getByRole('textbox', { name: '文件名' })
  assert.equal(await editor.evaluate((el) => el === document.activeElement), true)
  await editor.fill(renamed)
  await page.route(fileRequest, (route) => route.fulfill({
    status: 400, json: { error: '验证保存失败' },
  }), { times: 1 })
  await row.getByRole('button', { name: '保存', exact: true }).click()
  await row.getByText(/验证保存失败/).waitFor()
  assert.equal(await editor.inputValue(), renamed)
  assert.equal((await folderSnapshot(page, origin)).artifacts.find((item) => item.id === artifact.id).title, artifact.title)
  const slowRename = await holdResponse(page, fileRequest)
  await row.getByRole('button', { name: '保存', exact: true }).click()
  await awaitedSignal(slowRename.held, 'rename receipt')
  assert.equal(await page.getByRole('button', { name: '新建文件夹', exact: true }).isDisabled(), true)
  assert.equal(await page.getByRole('button', { name: `管理文件夹：${initialFolderName}` }).isDisabled(), true)
  slowRename.release()
  await row.getByRole('heading', { name: renamed }).waitFor()
  assert.equal(await trigger().evaluate((el) => el === document.activeElement), true)
  const staleReply = page.waitForResponse((response) => response.url().endsWith('/api/my-space'))
  staleSnapshot.release()
  const [staleResponse] = await Promise.all([staleReply, awaitedSignal(staleSnapshot.delivered, 'delivery of old space response')])
  await staleResponse.finished()
  await Promise.all([staleSnapshot.dispose(), slowRename.dispose()])
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  assert.equal(await row.getByRole('heading', { name: renamed }).count(), 1)
  console.log(`PASS ${prefix}: stale snapshot cannot replace rename, and conflicting controls are disabled`)

  if (!touch) {
    const readShelf = (response) => response.url().endsWith('/api/my-space') && response.request().method() === 'GET'
    const submitRename = async (title) => {
      await openFileMenu()
      await menu('改名').click()
      await editor.fill(title)
      await row.getByRole('button', { name: '保存', exact: true }).click()
    }
    const leaveShelf = () => openNotebooksSection(page)
    const returnToShelf = () => backToFilesSection(page)
    const lateTitle = `${prefix} 切回后提交`
    const lateWrite = await holdRequest(page, fileRequest)
    await submitRename(lateTitle)
    await awaitedSignal(lateWrite.held, 'rename before server submission')
    await leaveShelf()
    const [returned] = await Promise.all([page.waitForResponse(readShelf), returnToShelf()])
    assert.equal((await returned.json()).artifacts.find((item) => item.id === artifact.id).title, renamed)
    await row.getByRole('heading', { name: renamed }).waitFor()
    assert.equal((await folderSnapshot(page, origin)).artifacts.find((item) => item.id === artifact.id).title, renamed)
    lateWrite.release()
    await awaitedSignal(lateWrite.delivered, 'rename committed after returning to shelf')
    await row.getByRole('heading', { name: lateTitle }).waitFor()
    await lateWrite.dispose()
    console.log('PASS desktop: commit delayed until after PDF re-entry triggers a fresh shelf read')

    let shelfTitle = lateTitle
    for (const commitOnServer of [true, false]) {
      const attemptedTitle = commitOnServer ? `${prefix} 提交后丢回执` : `${prefix} 提交前断开`
      const lostPatch = await holdRequest(page, fileRequest, { dropResponse: true })
      let patchCount = 0
      const countPatch = (request) => {
        if (request.method() === 'PATCH' && request.url().endsWith(`/artifacts/${artifact.id}`)) patchCount += 1
      }
      page.on('request', countPatch)
      await submitRename(attemptedTitle)
      await awaitedSignal(lostPatch.held, 'rename held before server')
      await leaveShelf()
      const [beforeWrite] = await Promise.all([page.waitForResponse(readShelf), returnToShelf()])
      assert.equal((await beforeWrite.json()).artifacts.find((item) => item.id === artifact.id).title, shelfTitle)
      await row.getByRole('heading', { name: shelfTitle }).waitFor()
      const priorFocus = await page.evaluateHandle(() => document.activeElement)
      const activityRead = page.waitForResponse(readShelf)
      lostPatch.release(commitOnServer)
      const [upstreamStatus, refreshed] = await Promise.all([
        awaitedSignal(lostPatch.delivered, 'rename with lost receipt'), activityRead,
      ])
      assert.equal(upstreamStatus, commitOnServer ? 200 : null)
      if (commitOnServer) shelfTitle = attemptedTitle
      assert.ok(refreshed.ok())
      assert.equal((await refreshed.json()).artifacts.find((item) => item.id === artifact.id).title, shelfTitle)
      assert.equal((await folderSnapshot(page, origin)).artifacts.find((item) => item.id === artifact.id).title, shelfTitle)
      await row.getByRole('heading', { name: shelfTitle }).waitFor()
      await trigger().and(page.locator('button:enabled')).waitFor()
      assert.equal(await editor.count(), 0)
      assert.equal(await page.getByRole('status').filter({ hasText: '文件已改名。' }).count(), 0)
      assert.equal(await priorFocus.evaluate((element) => element === document.activeElement), true)
      await priorFocus.dispose()
      assert.equal(patchCount, 1)
      page.off('request', countPatch)
      await lostPatch.dispose()
      console.log(`PASS desktop: re-entered shelf rereads after one UNKNOWN PATCH, server ${commitOnServer ? 'committed' : 'never received the write'}`)
    }

    await leaveShelf()
    const failedRead = await holdResponse(page, '**/api/my-space', { status: 500, json: { error: '验证后台读取失败' } })
    await returnToShelf()
    await awaitedSignal(failedRead.held, 'failed background read response')
    const goodWrite = await holdResponse(page, fileRequest)
    await submitRename(renamed)
    await awaitedSignal(goodWrite.held, 'committed rename response')
    assert.equal((await folderSnapshot(page, origin)).artifacts.find((item) => item.id === artifact.id).title, renamed)
    failedRead.release()
    const refreshError = page.getByRole('alert').filter({ hasText: '加载个人空间没成功' })
    await refreshError.waitFor()
    await row.waitFor()
    assert.equal(await editor.inputValue(), renamed)
    goodWrite.release()
    await row.getByRole('heading', { name: renamed }).waitFor()
    await page.getByRole('status').filter({ hasText: '文件已改名。' }).waitFor()
    assert.equal(await page.getByRole('alert').filter({ hasText: '文件已改名。' }).count(), 0)
    await Promise.all([failedRead.dispose(), goodWrite.dispose()])
    await page.getByRole('button', { name: '重新读取文件' }).click()
    await refreshError.waitFor({ state: 'hidden' })
    await row.getByRole('heading', { name: renamed }).waitFor()
    console.log('PASS desktop: background read failure keeps old rows and separate error, successful PATCH renders normal status')
  }

  await page.reload()
  await row.getByRole('heading', { name: renamed }).waitFor()
  const [downloadResponse, savedDownload] = await Promise.all([
    page.waitForResponse((response) => response.url().endsWith(artifact.fileUrl) && response.request().method() === 'GET'),
    page.waitForEvent('download'),
    row.getByRole('button', { name: '下载', exact: true }).click(),
  ])
  assert.ok(downloadResponse.ok())
  assert.equal((await downloadResponse.allHeaders())['x-file-name'], encodeURIComponent(`${renamed}.pdf`))
  assert.equal(savedDownload.suggestedFilename(), `${renamed}.pdf`)
  assert.equal(sha256(readFileSync(await savedDownload.path())), originalSha)

  await page.getByRole('button', { name: '新建文件夹', exact: true }).click()
  const newFolder = page.getByRole('dialog', { name: '新建文件夹' })
  await newFolder.getByRole('textbox', { name: '文件夹名称' }).fill(`${prefix} 既有目标`)
  await newFolder.getByRole('button', { name: '保存', exact: true }).click()
  await heading(`${prefix} 既有目标`).waitFor()
  await folderButton(initialFolderName).click()
  await heading(initialFolderName).waitFor()
  await openFileMenu()
  await clickAtNaturalPosition(page, menu('移到…'), touch)
  const move = page.getByRole('dialog', { name: '移动文件' })
  await move.getByRole('combobox', { name: '移到' }).selectOption({ label: `${prefix} 既有目标` })
  await move.getByRole('button', { name: '移动', exact: true }).click()
  await row.waitFor({ state: 'hidden' })
  await folderButton(`${prefix} 既有目标`).click()
  await row.waitFor()

  await openFileMenu()
  await clickAtNaturalPosition(page, menu('移到…'), touch)
  await move.getByRole('combobox', { name: '移到' }).selectOption({ label: '未分类' })
  await move.getByRole('button', { name: '移动', exact: true }).click()
  await row.waitFor({ state: 'hidden' })
  await page.getByRole('button', { name: '未分类', exact: true }).click()
  await row.waitFor()

  await openFileMenu()
  await clickAtNaturalPosition(page, menu('移到…'), touch)
  await move.getByRole('combobox', { name: '移到' }).selectOption({ label: '新建文件夹…' })
  const newName = `${prefix} 移动中新建`
  await move.getByRole('textbox', { name: '文件夹名称' }).fill(newName)
  await move.getByRole('button', { name: '新建文件夹', exact: true }).click()
  await move.getByRole('combobox').locator('option:checked').filter({ hasText: newName }).waitFor({ state: 'attached' })
  await move.getByRole('button', { name: '移动', exact: true }).click()
  await row.waitFor({ state: 'hidden' })
  await page.reload()
  await folderButton(newName).click()
  await row.waitFor()
  await clickAtNaturalPosition(page, page.getByRole('button', { name: `管理文件夹：${newName}` }), touch)
  await clickAtNaturalPosition(page, menu('改名'), touch)
  const renameFolder = page.getByRole('dialog', { name: '文件夹改名' })
  const folderName = `${prefix} 文件夹已改名`
  await renameFolder.getByRole('textbox', { name: '文件夹名称' }).fill(folderName)
  await renameFolder.getByRole('button', { name: '保存', exact: true }).click()
  await heading(folderName).waitFor()
  await page.reload()
  await folderButton(folderName).click()

  await clickAtNaturalPosition(page, page.getByRole('button', { name: `管理文件夹：${folderName}` }), touch)
  await clickAtNaturalPosition(page, menu('删除文件夹'), touch)
  const removeFolder = page.getByRole('alertdialog', { name: '删除文件夹' })
  assert.match(await removeFolder.innerText(), /当前显示 1 份文件/)
  assert.ok((await removeFolder.innerText()).includes(folderName))
  let concurrent
  if (!touch) {
    const folderId = (await folderSnapshot(page, origin)).folders.find((folder) => folder.name === folderName).id
    const peer = await page.context().newPage()
    try {
      const response = await peer.request.post(`${origin}/api/my-space/artifacts`, {
        data: { draftPaperId: artifact.sourceDraftPaperId, product: 'student', folderId, fileName: '同期保存.pdf' },
      })
      assert.ok(response.ok(), await response.text())
      const { artifact: added } = await response.json()
      const diskPath = path.join(userSpaceRoot, `${added.id}.pdf`)
      concurrent = { added, diskPath, digest: sha256(readFileSync(diskPath)) }
    } finally {
      await peer.close()
    }
  }
  const migrationRead = concurrent ? await holdResponse(page, '**/api/my-space') : null
  await removeFolder.getByRole('button', { name: '删除文件夹', exact: true }).click()
  await heading('未分类').waitFor()
  await row.waitFor()
  await page.locator('dialog[open]').waitFor({ state: 'hidden' })
  if (concurrent) {
    const otherRow = page.locator(`[data-artifact-id="${concurrent.added.id}"]`)
    await awaitedSignal(migrationRead.held, 'full read after folder migration')
    assert.equal(await trigger().isDisabled(), true)
    assert.equal(await page.getByRole('button', { name: '新建文件夹', exact: true }).isDisabled(), true)
    assert.equal(await otherRow.count(), 0)
    migrationRead.release()
    await otherRow.waitFor()
    await migrationRead.dispose()
    await openFileMenu()
    await menu('改名').click()
    renamed = `${prefix} 迁移后改名`
    await editor.fill(renamed)
    await row.getByRole('button', { name: '保存', exact: true }).click()
    await row.getByRole('heading', { name: renamed }).waitFor()
    await otherRow.waitFor()
    console.log('PASS desktop: post-migration full read is protected from another local write and retains the concurrently saved file')
    assert.equal(sha256(readFileSync(concurrent.diskPath)), concurrent.digest)
    const stored = (await folderSnapshot(page, origin)).artifacts.find((item) => item.id === concurrent.added.id)
    assert.equal(stored.folderId, null)
    await clickAtNaturalPosition(page, otherRow.getByRole('button', { name: /^更多操作/ }))
    await clickAtNaturalPosition(page, menu('删除文件'))
    await page.getByRole('alertdialog', { name: '删除草稿卷 PDF' })
      .getByRole('button', { name: '删除 PDF', exact: true }).click()
    await page.getByText('文件已删除。').waitFor()
    await page.locator('dialog[open]').waitFor({ state: 'hidden' })
    assert.equal(existsSync(concurrent.diskPath), false)
    console.log('PASS concurrent save: refreshed unclassified shelf contains both UUIDs, pending PDF bytes remain intact')
  }
  await page.reload()
  await page.getByRole('button', { name: '未分类', exact: true }).click()
  await row.waitFor()
  assert.equal(await folderButton(folderName).count(), 0)
  assert.equal(sha256(readFileSync(filePath)), originalSha)
  const after = await folderSnapshot(page, origin)
  assert.equal(after.artifacts.find((item) => item.id === artifact.id).folderId, null)
  console.log(`PASS ${prefix}: rename, move, folders, PDF SHA, status and refresh`)

  return async () => {
    // A definitive failure leaves the item and returns focus to its trigger.
    await page.route(fileRequest, (route) => route.fulfill({
      status: 409, json: { error: '验证删除失败' },
    }), { times: 1 })
    await openFileMenu()
    await clickAtNaturalPosition(page, menu('删除文件'), touch)
    const dialog = page.getByRole('alertdialog', { name: '删除草稿卷 PDF' })
    await dialog.getByRole('button', { name: '删除 PDF', exact: true }).click()
    await page.locator('dialog[open]').waitFor({ state: 'hidden' })
    await page.getByRole('alert').waitFor()
    assert.equal(await trigger().evaluate((el) => el === document.activeElement), true)
    assert.equal(sha256(readFileSync(filePath)), originalSha)

    let deletes = 0
    await page.route(fileRequest, async (route) => {
      assert.equal(route.request().method(), 'DELETE')
      deletes += 1
      if (touch) {
        const committed = await route.fetch()
        assert.ok(committed.ok(), await committed.text())
      }
      await route.abort()
    })
    if (!touch) {
      await page.route('**/api/my-space', (route) => route.abort(), { times: 1 })
    }
    await openFileMenu()
    await clickAtNaturalPosition(page, menu('删除文件'), touch)
    assert.ok((await dialog.innerText()).includes(renamed))
    await dialog.getByRole('button', { name: '删除 PDF', exact: true }).click()
    const unavailable = '当前列表中已没有此文件，无法确认删除结果。'
    if (!touch) {
      // The first DELETE never reached the server and the first GET also failed.
      await dialog.getByText('暂时无法确认操作结果，请核实结果。').waitFor()
      await dialog.getByRole('button', { name: '取消', exact: true }).click()
      await page.locator('dialog[open]').waitFor({ state: 'hidden' })
      await openFileMenu()
      await clickAtNaturalPosition(page, menu('删除文件'))
      await page.route('**/api/my-space', async (route) => {
        const response = await route.fetch()
        const snapshot = await response.json()
        snapshot.artifacts = snapshot.artifacts.filter((item) => item.id !== artifact.id)
        await route.fulfill({ response, json: snapshot })
      }, { times: 1 })
      await dialog.getByRole('button', { name: '核实结果', exact: true }).click()
    }
    await dialog.getByText(unavailable).waitFor()
    await row.waitFor({ state: 'hidden' })
    assert.equal(await page.getByText('文件已删除。').count(), 0)
    assert.equal(deletes, 1)
    assert.equal(existsSync(filePath), !touch)
    await dialog.getByRole('button', { name: '取消', exact: true }).click()
    await page.locator('dialog[open]').waitFor({ state: 'hidden' })

    if (!touch) {
      // The resource is visible again. An ambiguous absence must not have cleared its lock.
      await openNotebooksSection(page)
      await backToFilesSection(page)
      await row.waitFor()
      await openFileMenu()
      await clickAtNaturalPosition(page, menu('删除文件'))
      await dialog.getByRole('button', { name: '核实结果', exact: true }).click()
      await dialog.getByText('暂时无法确认操作结果，请核实结果。').waitFor()
      assert.equal(deletes, 1)
      assert.equal(sha256(readFileSync(filePath)), originalSha)
      await dialog.getByRole('button', { name: '取消', exact: true }).click()
      await page.locator('dialog[open]').waitFor({ state: 'hidden' })
    }
    await page.unroute(fileRequest)
    await page.reload()
    await heading('全部文件').waitFor()
    assert.equal((await folderSnapshot(page, origin)).artifacts.some((item) => item.id === artifact.id), !touch)
    console.log(`PASS ${prefix}: lost DELETE receipt stays read-only and reports ambiguous visibility`)
  }
}

async function selectWordFromPaper(page, group, word, occurrence = 0) {
  const paragraph = group.locator('[data-canonical-block-kind="paragraph"], [data-paper-paragraph-id]')
    .filter({ hasText: new RegExp(`\\b${word}\\b`, 'i') }).first()
  await paragraph.scrollIntoViewIfNeeded()
  // Geometry only. Chrome creates the selection from the actual pointer action.
  const point = await paragraph.evaluate((element, { word, occurrence }) => {
    let remaining = occurrence
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
    while (walker.nextNode()) {
      const node = walker.currentNode
      for (const match of node.textContent.matchAll(new RegExp(`\\b${word}\\b`, 'gi'))) {
        if (remaining-- !== 0) continue
        const range = document.createRange()
        range.setStart(node, match.index)
        range.setEnd(node, match.index + match[0].length)
        const { x, y, width, height } = range.getBoundingClientRect()
        return { x: x + width / 2, y: y + height / 2 }
      }
    }
    return null
  }, { word, occurrence })
  assert.ok(point, `No visible occurrence ${occurrence} of ${word}`)
  // 选中即查：双击后词卡直接出来，不再有「查词」按钮。
  await page.mouse.dblclick(point.x, point.y)
  return page.getByRole('button', { name: /加入生词本|加入此语境/ }).filter({ visible: true })
}

async function addWordFromPaper(page, group, word, occurrence = 0) {
  const add = await selectWordFromPaper(page, group, word, occurrence)
  const [result] = await Promise.all([
    page.waitForResponse((response) =>
      response.url().endsWith('/api/vocabulary-notebook/contexts') && response.request().method() === 'POST'),
    add.click(),
  ])
  assert.ok(result.ok(), await result.text())
  await page.mouse.click(4, 125)
  return result.json()
}

async function notebookWorkflow(desktop, mobile, origin, paperId, groupId) {
  const paperUrl = `${origin}/?view=paper-browse&paperId=${paperId}&focusGroupId=${groupId}`
  await desktop.goto(paperUrl)
  const group = desktop.locator(`[data-paper-browse-anchor="${groupId}"]`)
  const delayedFirst = await holdResponse(desktop, '**/api/vocabulary-notebook/contexts')
  const delayedEnrich = await holdResponse(desktop, '**/api/vocabulary-notebook/contexts/*/enrich', {
    status: 503, json: { error: '验证旧译文失败' },
  })
  await (await selectWordFromPaper(desktop, group, 'region')).click()
  await awaitedSignal(delayedFirst.held, 'old word add receipt')
  await desktop.mouse.click(4, 125)
  const enabledButton = desktop.locator('button:not(:disabled):not([aria-disabled="true"])')
  const otherSelection = await selectWordFromPaper(desktop, group, 'calendar')
  await otherSelection.and(enabledButton).waitFor()
  const firstReply = desktop.waitForResponse((response) => response.url().endsWith('/api/vocabulary-notebook/contexts'))
  delayedFirst.release()
  const first = await (await firstReply).json()
  await awaitedSignal(delayedEnrich.held, 'old word enrichment')
  const oldEnrich = desktop.waitForResponse((response) => response.url().endsWith('/enrich'))
  delayedEnrich.release()
  const [enrichResponse] = await Promise.all([oldEnrich, awaitedSignal(delayedEnrich.delivered, 'old enrichment receipt')])
  await enrichResponse.finished()
  await Promise.all([delayedFirst.dispose(), delayedEnrich.dispose()])
  await desktop.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  await otherSelection.and(enabledButton).waitFor()
  assert.equal(await desktop.getByText('译文待补全', { exact: true }).count(), 0)
  console.log('PASS notebook: switched selection stays enabled after the previous add and failed enrichment')
  await desktop.mouse.click(4, 125)

  const second = await addWordFromPaper(desktop, group, 'region', 1)
  const another = await addWordFromPaper(desktop, group, 'calendar')
  const lateWord = await addWordFromPaper(desktop, group, 'dates')
  assert.equal(first.entryId, second.entryId)
  assert.notEqual(first.contextId, second.contextId)
  const detailUrl = `${origin}/?view=vocabulary-notebook&paperId=${paperId}`

  const delayedBroadcast = await holdResponse(desktop, '**/api/vocabulary-notebook/contexts')
  await (await selectWordFromPaper(desktop, group, 'lunar')).click()
  await awaitedSignal(delayedBroadcast.held, 'current word add receipt')
  const peer = await desktop.context().newPage()
  await peer.goto(detailUrl)
  await desktop.evaluate(() => {
    window.notebookSmokeReceived = false
    const receiver = new BroadcastChannel('eqb-vocabulary-notebook')
    receiver.addEventListener('message', () => {
      window.notebookSmokeReceived = true
      receiver.close()
    }, { once: true })
  })
  await peer.getByRole('button', { name: '删除词条 lunar', exact: true }).click()
  await peer.getByRole('alertdialog').getByRole('button', { name: '删除词条', exact: true }).click()
  await peer.getByRole('button', { name: '删除词条 lunar', exact: true }).waitFor({ state: 'hidden' })
  await desktop.waitForFunction(() => window.notebookSmokeReceived === true)
  const recheck = desktop.waitForResponse((response) => response.url().endsWith('/selection-state'))
  delayedBroadcast.release()
  await (await recheck).finished()
  await delayedBroadcast.dispose()
  const addAgain = desktop.getByRole('button', { name: /加入生词本|加入此语境/ }).filter({ visible: true })
  await addAgain.and(enabledButton).waitFor()
  console.log('PASS notebook: same-account deletion during add triggers a current selection reread')
  await peer.close()
  await mobile.goto(detailUrl)
  await mobile.getByText('这一卷还没有生词。').waitFor()
  const memberBDesktop = await mobile.context().browser().newPage({
    storageState: await mobile.context().storageState(), viewport: { width: 1440, height: 900 },
  })
  let memberBWord
  try {
    await memberBDesktop.addInitScript(() => {
      window.BroadcastChannel = class { constructor() { throw new Error('Messaging unavailable') } }
    })
    await memberBDesktop.goto(paperUrl)
    memberBWord = await addWordFromPaper(memberBDesktop, memberBDesktop.locator(`[data-paper-browse-anchor="${groupId}"]`), 'region')
    assert.notEqual(memberBWord.entryId, first.entryId)
  } finally {
    await memberBDesktop.close()
  }
  await mobile.reload()
  const mobileWord = mobile.locator(`[data-entry-id="${memberBWord.entryId}"]`)
  await mobileWord.waitFor()
  assert.equal(await mobile.locator(`[data-entry-id="${first.entryId}"]`).count(), 0)
  await desktop.goto(detailUrl)
  const word = desktop.locator(`[data-entry-id="${first.entryId}"]`)
  const context = (id) => word.locator(`[data-context-id="${id}"]`)
  await word.waitFor()
  await capture(desktop, '1440-notebook')
  const observer = await desktop.context().newPage()
  await observer.goto(detailUrl)
  const observedContext = observer.locator(`[data-context-id="${first.contextId}"]`)
  await observedContext.waitFor()
  const list = await desktop.context().newPage()
  const [initialCatalog] = await Promise.all([
    list.waitForResponse((response) => new URL(response.url()).pathname === '/api/question-groups'),
    list.goto(`${origin}/?view=vocabulary-notebook`, { waitUntil: 'networkidle' }),
  ])
  await initialCatalog.finished()
  // The App's initial catalog can finish before the list's title lookup.
  // Start measuring only after the title supplied by that lookup renders.
  await list.getByRole('button', { name: 'Canonical User Scope Verify', exact: true }).waitFor()
  const catalogReads = []
  const network = await list.context().newCDPSession(list)
  await network.send('Network.enable')
  network.on('Network.requestWillBeSent', ({ request, initiator }) => {
    if (new URL(request.url).pathname === '/api/question-groups') {
      catalogReads.push(initiator.stack?.callFrames?.map(({ url, lineNumber, functionName }) => ({ url, lineNumber, functionName })) ?? [])
    }
  })
  assert.equal(await word.locator('.notebook-delete-context').count(), 2)
  const contextRequest = `**/api/vocabulary-notebook/contexts/${first.contextId}`
  const detailRequest = `**/api/vocabulary-notebook/papers/${paperId}`
  let contextDeletes = 0
  await desktop.route(contextRequest, (route) => {
    contextDeletes += 1
    return route.abort()
  })
  await desktop.route(detailRequest, (route) => route.abort(), { times: 1 })
  await context(first.contextId).locator('.notebook-delete-context').click()
  let confirm = desktop.getByRole('alertdialog')
  assert.match(await confirm.innerText(), /最后一条例句/)
  await confirm.getByRole('button', { name: '删除例句', exact: true }).click()
  await confirm.getByText(/暂时无法确认删除结果/).waitFor()
  await confirm.getByRole('button', { name: '取消', exact: true }).click()
  await confirm.waitFor({ state: 'hidden' })
  await context(first.contextId).locator('.notebook-delete-context').click()
  await desktop.route(detailRequest, async (route) => {
    const response = await route.fetch()
    const next = await response.json()
    const entries = next.revisions.flatMap((revision) => revision.groups).flatMap((group) => group.entries)
    const original = entries.find((entry) => entry.id === first.entryId)
    const reparented = entries.find((entry) => entry.id === another.entryId)
    const found = original.contexts.find((item) => item.id === first.contextId)
    original.contexts = original.contexts.filter((item) => item.id !== found.id)
    reparented.contexts.push({ ...found, entryId: reparented.id })
    await route.fulfill({ response, json: next })
  }, { times: 1 })
  await confirm.getByRole('button', { name: '核实结果', exact: true }).click()
  await confirm.getByText(/暂时无法确认删除结果/).waitFor()
  assert.equal(contextDeletes, 1)

  await observedContext.locator('.notebook-delete-context').click()
  const [listRefresh, crossTabRefresh] = await Promise.all([
    list.waitForResponse((response) => response.url().endsWith('/api/vocabulary-notebook/papers')),
    desktop.waitForResponse((response) => response.url().endsWith(`/api/vocabulary-notebook/papers/${paperId}`)),
    observer.getByRole('alertdialog').getByRole('button', { name: '删除例句', exact: true }).click(),
  ])
  await Promise.all([listRefresh.finished(), crossTabRefresh.finished()])
  await desktop.locator(`[data-context-id="${first.contextId}"]`).waitFor({ state: 'hidden' })
  await confirm.getByRole('button', { name: '核实结果', exact: true }).click()
  await confirm.waitFor({ state: 'hidden' })
  assert.equal(contextDeletes, 1)
  assert.deepEqual(catalogReads, [])
  assert.equal(await word.locator('.notebook-delete-context').count(), 0)
  assert.equal(await word.locator('.notebook-delete-word').evaluate((el) => el === document.activeElement), true)
  await desktop.unroute(contextRequest)
  await list.close()
  await observer.close()
  console.log('PASS notebook: reopen only reads, reparented context keeps the lock, same paper set does not refetch catalog')
  await desktop.reload()
  await context(second.contextId).waitFor()
  await word.locator('.notebook-delete-word').click()
  confirm = desktop.getByRole('alertdialog')
  await confirm.getByRole('button', { name: '删除词条', exact: true }).click()
  await word.waitFor({ state: 'hidden' })
  await confirm.waitFor({ state: 'hidden' })
  const last = desktop.locator(`[data-entry-id="${another.entryId}"] .notebook-delete-word`)
  assert.equal(await last.evaluate((el) => el === document.activeElement), true)
  const latePeer = await desktop.context().newPage()
  await latePeer.goto(detailUrl)
  const remainingPeerWord = latePeer.locator(`[data-entry-id="${lateWord.entryId}"] .notebook-delete-word`)
  await remainingPeerWord.waitFor()
  const oldDetail = await holdResponse(desktop, detailRequest)
  await last.click()
  await confirm.getByRole('button', { name: '删除词条', exact: true }).click()
  await awaitedSignal(oldDetail.held, 'old notebook detail')
  await remainingPeerWord.click()
  await latePeer.getByRole('alertdialog').getByRole('button', { name: '删除词条', exact: true }).click()
  await desktop.getByText('这一卷还没有生词。').waitFor()
  const lateReply = desktop.waitForResponse((response) => response.url().endsWith(`/api/vocabulary-notebook/papers/${paperId}`))
  oldDetail.release()
  await (await lateReply).finished()
  await oldDetail.dispose()
  await confirm.waitFor({ state: 'hidden' })
  assert.equal(await desktop.getByText('这一卷还没有生词。').isVisible(), true)
  assert.equal(await desktop.locator('.notebook-sheet h1').evaluate((el) => el === document.activeElement), true)
  await latePeer.close()
  await desktop.reload()
  await desktop.getByText('这一卷还没有生词。').waitFor()
  console.log('PASS notebook: newer rendered detail settles a confirmed deletion and restores focus')

  const listUrl = `${origin}/?view=vocabulary-notebook`
  const readList = (response) => response.url().endsWith('/api/vocabulary-notebook/papers')
  const listing = (tab) => tab.getByRole('button', { name: 'Canonical User Scope Verify', exact: true })
  // 整行目标是行里的一个透明按钮（shared-ui/Row），行上的字是它的兄弟，数字要到行里找。
  const listingRow = (tab) => tab.locator('.home-row').filter({ has: listing(tab) })
  const entryCount = async (response) => {
    assert.ok(response.ok())
    return (await response.json()).papers.find((paper) => paper.paperId === paperId)?.entryCount ?? 0
  }
  const openLastWord = async (headword) => {
    await desktop.goto(paperUrl)
    const savedWord = await addWordFromPaper(desktop, group, headword)
    await desktop.goto(listUrl)
    const listPeer = await desktop.context().newPage()
    const [initialPeerList] = await Promise.all([listPeer.waitForResponse(readList), listPeer.goto(listUrl)])
    assert.equal(await entryCount(initialPeerList), 1)
    await listingRow(listPeer).getByText('1 个生词', { exact: true }).waitFor()
    await listing(desktop).click()
    // The per-paper page deletes only this paper's occurrences of the word (storage v2: ?paperId=).
    const entryPath = `/api/vocabulary-notebook/entries/${savedWord.entryId}?paperId=${encodeURIComponent(paperId)}`
    const target = desktop.locator(`[data-entry-id="${savedWord.entryId}"] .notebook-delete-word`)
    await target.waitFor()
    return { listPeer, entryPath, target }
  }
  const watchPeerChanges = async (tab) => {
    await tab.evaluate(() => {
      window.notebookVerificationChanges = []
      window.notebookVerificationChannel = new BroadcastChannel('eqb-vocabulary-notebook')
      window.notebookVerificationChannel.onmessage = (event) => window.notebookVerificationChanges.push(event.data)
    })
    return () => tab.evaluate(() => window.notebookVerificationChanges)
  }
  const detailPath = `/api/vocabulary-notebook/papers/${paperId}`

  // Hold the actual verification response until the old sheet has unmounted.
  const verificationCases = [
    { name: 'UNKNOWN with a successful GET' },
    { name: 'UNKNOWN with a lost GET response', loseRead: true },
    { name: 'acknowledged write', acknowledged: true },
    { name: 'mounted verification', stayOnSheet: true },
  ]
  for (const { name, loseRead, acknowledged, stayOnSheet } of verificationCases) {
    const { listPeer, entryPath, target } = await openLastWord('dates')
    const peerMessages = await watchPeerChanges(listPeer)
    let deleteCount = 0
    const countDelete = (request) => {
      if (request.method() === 'DELETE' && request.url().endsWith(entryPath)) deleteCount += 1
    }
    desktop.on('request', countDelete)
    const delayedDelete = await holdRequest(desktop, `**${entryPath}`, { dropResponse: !acknowledged })
    const verification = await holdExchange(desktop, detailRequest, { dropResponse: loseRead })
    let refreshingPeer = acknowledged || stayOnSheet ? listPeer.waitForResponse(readList) : undefined
    const removal = desktop.getByRole('alertdialog')
    await target.click()
    await removal.getByRole('button', { name: '删除词条', exact: true }).click()
    await awaitedSignal(delayedDelete.held, 'DELETE before notebook verification')
    delayedDelete.release()
    assert.equal(await awaitedSignal(delayedDelete.delivered, name), 200)
    await awaitedSignal(verification.held, 'server handled notebook verification GET')
    await removal.waitFor()
    assert.equal(await entryCount(await desktop.request.get(`${origin}/api/vocabulary-notebook/papers`)), 0)
    if (acknowledged) {
      await listing(listPeer).waitFor({ state: 'hidden' })
    } else {
      await listingRow(listPeer).getByText('1 个生词', { exact: true }).waitFor()
      assert.deepEqual(await peerMessages(), [])
    }

    let activeFocus
    if (!stayOnSheet) {
      const [naturalList] = await Promise.all([desktop.waitForResponse(readList), desktop.goBack()])
      assert.equal(await entryCount(naturalList), 0)
      await removal.waitFor({ state: 'hidden' })
      await listing(desktop).waitFor({ state: 'hidden' })
      if (!acknowledged) {
        assert.equal(await listingRow(listPeer).getByText('1 个生词', { exact: true }).isVisible(), true)
        assert.deepEqual(await peerMessages(), [])
        refreshingPeer = listPeer.waitForResponse(readList)
      }
      activeFocus = await desktop.evaluateHandle(() => document.activeElement)
    }
    const detailDelivered = loseRead
      ? desktop.waitForEvent('requestfailed', { predicate: (request) => request.url().endsWith(detailPath) })
      : desktop.waitForResponse((response) => response.url().endsWith(detailPath))
    verification.release()
    const [serverReadStatus] = await Promise.all([awaitedSignal(verification.delivered, name), detailDelivered])
    assert.equal(serverReadStatus, 200)

    assert.equal(await entryCount(await refreshingPeer), 0)
    await listing(listPeer).waitFor({ state: 'hidden' })
    await listPeer.waitForFunction(() => window.notebookVerificationChanges.length > 0)
    if (stayOnSheet) {
      await removal.waitFor({ state: 'hidden' })
      assert.equal(await desktop.locator('.notebook-sheet h1').evaluate((element) => element === document.activeElement), true)
    } else {
      await desktop.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))
      assert.equal(await activeFocus.evaluate((element) => element === document.activeElement), true)
      await activeFocus.dispose()
      assert.equal(await removal.count(), 0)
    }
    assert.deepEqual(await peerMessages(), [{ type: 'changed' }])
    assert.equal(deleteCount, 1)
    desktop.off('request', countDelete)
    await Promise.all([verification.dispose(), delayedDelete.dispose()])
    await listPeer.close()
    console.log(`PASS notebook: ${name} settles a real verification GET with one DELETE attempt and the expected peer notifications`)
  }

  for (const receipt of ['acknowledged', 'lost-after-commit', 'lost-before-submit']) {
    const commitOnServer = receipt !== 'lost-before-submit'
    const expectedCount = commitOnServer ? 0 : 1
    const { listPeer, entryPath, target } = await openLastWord('dates')
    const delayedDelete = await holdRequest(desktop, `**${entryPath}`, { dropResponse: receipt !== 'acknowledged' })
    let detachedDeleteCount = 0
    const countDelete = (request) => {
      if (request.method() === 'DELETE' && request.url().endsWith(entryPath)) detachedDeleteCount += 1
    }
    desktop.on('request', countDelete)
    await target.click()
    const removal = desktop.getByRole('alertdialog')
    await removal.getByRole('button', { name: '删除词条', exact: true }).click()
    await awaitedSignal(delayedDelete.held, 'entry deletion before server submission')
    // Browser back is a same-document navigation even while the sheet modal is open.
    const [beforeDelete] = await Promise.all([desktop.waitForResponse(readList), desktop.goBack()])
    assert.equal(await entryCount(beforeDelete), 1)
    await listingRow(desktop).getByText('1 个生词', { exact: true }).waitFor()
    const refreshedLists = Promise.all([desktop.waitForResponse(readList), listPeer.waitForResponse(readList)])
    delayedDelete.release(commitOnServer)
    const [upstreamStatus, listResponses] = await Promise.all([
      awaitedSignal(delayedDelete.delivered, 'detached deletion decision'), refreshedLists,
    ])
    assert.equal(upstreamStatus, commitOnServer ? 200 : null)
    for (const response of listResponses) assert.equal(await entryCount(response), expectedCount)
    assert.equal(await entryCount(await desktop.request.get(`${origin}/api/vocabulary-notebook/papers`)), expectedCount)

    if (commitOnServer) {
      await Promise.all([listing(desktop).waitFor({ state: 'hidden' }), listing(listPeer).waitFor({ state: 'hidden' })])
      await Promise.all([desktop.waitForResponse(readList), desktop.reload()])
      await listing(desktop).waitFor({ state: 'hidden' })
    } else {
      await Promise.all([desktop, listPeer].map((tab) => listingRow(tab).getByText('1 个生词', { exact: true }).waitFor()))
      await listing(desktop).click()
      await target.click()
      await removal.getByRole('button', { name: '核实结果', exact: true }).click()
      await removal.getByText('暂时无法确认删除结果，请核实结果。').waitFor()
      assert.equal(await removal.getByRole('button', { name: '删除词条', exact: true }).count(), 0)
      await removal.getByRole('button', { name: '取消', exact: true }).click()
      await removal.waitFor({ state: 'hidden' })
      await target.waitFor()
      const peerMessages = await watchPeerChanges(listPeer)
      const manualRead = await holdResponse(desktop, detailRequest)
      await target.click()
      await removal.getByRole('button', { name: '核实结果', exact: true }).click()
      await awaitedSignal(manualRead.held, 'manual notebook verification before leaving')
      const [naturalList] = await Promise.all([desktop.waitForResponse(readList), desktop.goBack()])
      assert.equal(await entryCount(naturalList), 1)
      const readDelivered = desktop.waitForResponse((response) => response.url().endsWith(detailPath))
      manualRead.release()
      assert.equal(await awaitedSignal(manualRead.delivered, 'manual verification response'), 200)
      await (await readDelivered).finished()
      await desktop.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))
      await removal.waitFor({ state: 'hidden' })
      await listingRow(listPeer).getByText('1 个生词', { exact: true }).waitFor()
      assert.deepEqual(await peerMessages(), [])
      await manualRead.dispose()
      console.log('PASS notebook: leaving during a manual verification sends no additional notification')
    }
    assert.equal(detachedDeleteCount, 1)
    desktop.off('request', countDelete)
    await delayedDelete.dispose()
    await listPeer.close()
    console.log(`PASS notebook: one detached DELETE (${receipt}); same-tab and peer lists reread the stored count`)
  }

  await mobile.addInitScript(() => {
    const Channel = window.BroadcastChannel
    window.BroadcastChannel = class extends Channel {
      postMessage(message) {
        if (this.name === 'eqb-vocabulary-notebook') throw new Error('Messaging send unavailable')
        super.postMessage(message)
      }
    }
  })
  await mobile.reload()
  await mobileWord.waitFor()
  await capture(mobile, '390-notebook')
  await clickAtNaturalPosition(mobile, mobileWord.locator('.notebook-delete-word'), true)
  const mobileConfirm = mobile.getByRole('alertdialog')
  await clickAtNaturalPosition(mobile, mobileConfirm.getByRole('button', { name: '删除词条', exact: true }), true)
  await mobile.getByText('这一卷还没有生词。').waitFor()
  await mobileConfirm.waitFor({ state: 'hidden' })
  await mobile.reload()
  await mobile.getByText('这一卷还没有生词。').waitFor()
  console.log('PASS 390 touch: member B same word survives member A deletion; real tap deletion persists')
  console.log('PASS desktop: pointer selection/add, delete one example and entries, focus, refresh, two-account isolation')
}

function seedSmokeDatabase() {
  mkdirSync(paperAssetsDir)
  const fixture = seedBankDatabaseWithConfirmedCanonicalGroups(dbPath, paperAssetsDir)
  const { paperId } = fixture.sourcePublication
  const corpus = path.join(rootDir, 'test-fixtures/paper-canonical/publications/ticket-32-remaining-v1/store')
  const sourceDb = new DatabaseSync(path.join(corpus, 'publication.sqlite'), { readOnly: true })
  const bank = new DatabaseSync(dbPath)
  try {
    const ready = sourceDb.prepare('SELECT * FROM canonical_paper_publications WHERE paper_id = ? AND is_current = 1').get(paperId)
    assert.ok(ready)
    const source = path.join(corpus, paperId, 'versions', ready.version_name)
    const target = path.join(paperAssetsDir, paperId, 'versions', ready.version_name)
    cpSync(source, target, { recursive: true })
    // The sealed publication source and the browser mirror serve different contracts.
    cpSync(path.join(source, 'paper-asset.json'), path.join(target, 'canonical/source-asset.bin'))
    cpSync(path.join(rootDir, 'test-fixtures/retired-paper-assets', paperId, 'latest/paper-asset.json'), path.join(target, 'paper-asset.json'))
    cpSync(path.join(corpus, paperId, 'latest'), path.join(paperAssetsDir, paperId, 'latest'), { recursive: true, force: true })
    bank.prepare('DELETE FROM canonical_paper_publications WHERE paper_id = ?').run(paperId)
    bank.prepare(`INSERT INTO canonical_paper_publications
      (paper_id, version_name, source_asset_version, publication_digest, is_current, created_at)
      VALUES (?, ?, ?, ?, 1, ?)`)
      .run(paperId, ready.version_name, ready.source_asset_version, ready.publication_digest, ready.created_at)
    assert.equal(rebuildGroupOwnershipFixture(bank, paperAssetsDir).ready, true)
    return { paperId, groupIds: fixture.groupIds }
  } finally {
    bank.close()
    sourceDb.close()
  }
}

// 个人空间第一期：首页桌面、草稿卷列表的改名和删除（软删除），用真草稿卷（savePdf 时组的那份）走一遍。
async function homeAndDraftShelf(page, origin, username, artifact) {
  const db = new DatabaseSync(userDataDbPath)
  try {
    const userId = db.prepare('SELECT id FROM users WHERE username = ?').get(username).id
    db.prepare("INSERT INTO draft_papers (id, user_id, title, status, current_marker) VALUES ('draft-smoke-delete', ?, '要删的空卷', 'active', 0)").run(userId)
    // 过生词一组：首页要数得出来，点最近一组要带着那一组的 id 打开。
    ensureUserVocabularyShape(db)
    const at = new Date().toISOString()
    db.prepare("INSERT INTO vocabulary_students (id, user_id, display_name, name_key, created_at, updated_at) VALUES ('student-smoke', ?, '冒烟学生', '冒烟学生', ?, ?)").run(userId, at, at)
    db.prepare("INSERT INTO vocabulary_sets (id, user_id, student_id, program_id, review_run_id, title, entry_count, created_at) VALUES ('set-smoke', ?, 'student-smoke', 'p', NULL, '冒烟生词组', 1, ?)").run(userId, at)
    db.prepare("INSERT INTO vocabulary_set_entries (set_id, entry_id, order_index, snapshot_json) VALUES ('set-smoke', 'e1', 0, '{\"id\":\"e1\",\"headword\":\"grasp\"}')").run()
  } finally {
    db.close()
  }
  const overview = await page.request.get(`${origin}/api/my-space/overview`)
  assert.ok(overview.ok(), await overview.text())
  const summary = await overview.json()
  assert.equal(summary.learner, 'self')
  assert.equal(summary.shelf.pdfs.count >= 1, true)
  assert.equal((await page.request.get(`${origin}/api/my-space/overview?learner=someone-else`)).status(), 403)
  await page.goto(`${origin}/?view=my-space`)
  await page.getByRole('heading', { name: '个人空间', level: 1 }).waitFor()
  // 首页改成桌面（BUB-571）：最上面「正在做的」摊着草稿卷；「我的东西」六样固定位置，名字后面跟着数量。
  await page.getByRole('region', { name: '正在做的' }).getByRole('link', { name: /^接着组卷/ }).waitFor()
  await page.getByRole('link', { name: /^已保存的 PDF，\d+ 份$/ }).waitFor()
  // 过生词自己占一件，不能再缩成别的东西下面的一行小字（2026-12-23 Owner 找不到它）。
  const reviewEntry = page.locator('.my-space-thing-head').getByRole('link', { name: '过生词，1 组', exact: true })
  await reviewEntry.waitFor()
  assert.equal(await reviewEntry.getAttribute('href'), '?view=vocabulary-review')
  await page.getByRole('link', { name: '冒烟生词组', exact: true }).click()
  await page.waitForURL((url) => url.searchParams.get('view') === 'vocabulary-review' && url.searchParams.get('setId') === 'set-smoke')
  await page.goBack()
  await page.getByRole('link', { name: /^草稿卷，\d+ 份$/ }).click()
  await page.waitForURL(/spaceSection=drafts/)
  await page.getByRole('heading', { name: '草稿卷', level: 1 }).waitFor()
  const row = (title) => page.locator('.my-space-draft-row').filter({ hasText: title })
  const sourceTitle = artifact.sourceDraftTitle || (await (await page.request.get(`${origin}/api/my-space/drafts`)).json())
    .draftPapers.find((draft) => draft.id === artifact.sourceDraftPaperId).title
  await row(sourceTitle).getByRole('button', { name: /^更多操作/ }).click()
  await page.getByRole('menuitem', { name: '改名', exact: true }).click()
  const renamed = '个人空间冒烟 改名后'
  await page.getByRole('textbox', { name: '草稿卷名称' }).fill(renamed)
  await page.getByRole('dialog').getByRole('button', { name: '保存', exact: true }).click()
  await row(renamed).waitFor()
  await page.getByText('草稿卷已改名。').waitFor()
  const afterRename = (await (await page.request.get(`${origin}/api/my-space/drafts`)).json()).draftPapers
  assert.equal(afterRename.find((draft) => draft.id === artifact.sourceDraftPaperId).title, renamed)
  await capture(page, '1440-draft-shelf-renamed')
  await row('要删的空卷').getByRole('button', { name: /^更多操作/ }).click()
  await page.getByRole('menuitem', { name: '删除草稿卷', exact: true }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: '删除', exact: true }).click()
  await row('要删的空卷').waitFor({ state: 'detached' })
  const afterDelete = (await (await page.request.get(`${origin}/api/my-space/drafts`)).json()).draftPapers
  assert.equal(afterDelete.some((draft) => draft.id === 'draft-smoke-delete'), false)
  assert.equal((await page.request.delete(`${origin}/api/draft-papers/draft-smoke-delete`)).status(), 404)
  await page.getByRole('link', { name: '个人空间', exact: true }).first().click()
  await page.waitForURL((url) => url.searchParams.get('view') === 'my-space' && !url.searchParams.get('spaceSection'))
  // 第一版小海湾先只给 Owner 看：成员直接打开地址，出的是个人空间首页。
  await page.goto(`${origin}/?view=my-space&spaceSection=cove`)
  await page.getByRole('heading', { name: '个人空间', level: 1 }).waitFor()
  assert.equal(await page.getByRole('heading', { name: '小海湾', level: 1 }).count(), 0)
  // Later steps reload into the PDF cabinet, so leave the page there.
  await page.goto(`${origin}/?view=my-space&spaceSection=files`)
  await page.getByRole('heading', { name: '已保存的 PDF', level: 1 }).waitFor()
  console.log('PASS desktop: home desk, draft shelf rename and soft delete')
}

async function main() {
  const fixture = seedSmokeDatabase()
  const [apiPort, vitePort] = await Promise.all([freePort(), freePort()])
  const origin = `http://127.0.0.1:${vitePort}`
  const env = {
    ...process.env, ...checkDataRoots(tempRoot),
    QUESTION_BANK_DB: dbPath,
    USER_DATA_DB: userDataDbPath,
    QUESTION_BANK_API_PORT: String(apiPort),
    QUESTION_BANK_PUBLIC_ORIGIN: origin,
    QUESTION_BANK_PAPER_ASSET_ROOT: paperAssetsDir,
    QUESTION_BANK_USER_SPACE_ROOT: userSpaceRoot,
    EQB_REVIEW_COMPATIBILITY_TEST_LOCK_ROOT: path.join(tempRoot, 'review-locks'),
  }
  void start('node', ['server/api.mjs'], { env }).catch((error) => console.error(error))
  await waitForHttp(`http://127.0.0.1:${apiPort}/api/health`)
  const users = ['short-member-a', 'a-long-local-member-username-for-mobile-b']
  for (const username of users) {
    await start('node', ['scripts/create-user.mjs', '--username', username, '--password', password, '--role', 'member', '--account-type', 'teacher'], { env })
  }
  void start('node', ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', String(vitePort), '--strictPort'], {
    cwd: path.join(rootDir, 'app'), env,
  }).catch((error) => console.error(error))
  await waitForHttp(origin)

  const browser = await chromium.launch({ headless: true, channel: 'chromium' })
  const errors = []
  const notebookOnly = process.argv.includes('--notebook-only')
  try {
    const desktop = await browser.newContext({ viewport: { width: 1440, height: 900 } })
    const mobile = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })
    const pages = [await desktop.newPage(), await mobile.newPage()]
    const artifacts = []
    const deletes = []
    for (const [index, page] of pages.entries()) {
      page.setDefaultTimeout(15_000)
      page.on('pageerror', (error) => errors.push(error.message))
      const login = await page.request.post(`${origin}/api/auth/login`, { data: { username: users[index], password } })
      assert.ok(login.ok(), await login.text())
      if (index === 0) {
        const cookies = await page.context().cookies(origin)
        await waitForDictionary(origin, { cookie: cookies.map(({ name, value }) => `${name}=${value}`).join('; ') })
      }
      if (notebookOnly) continue
      await page.goto(origin)
      const topbar = page.locator('header.topbar')
      // 顶栏合并（Owner 2026-12-10 定）：顶栏个人入口只剩「个人空间」，听力题本从个人空间首页的题本板进；
      // 首页上「个人空间」是 aria-current="page"，进了题本子页是 "true"（在这一区里）。
      const space = topbar.getByRole('button', { name: '个人空间', exact: true })
      await space.waitFor()
      assert.equal(await topbar.getByRole('button', { name: '听力题本', exact: true }).count(), 0)
      await capture(page, `${index ? '390' : '1440'}-home`)
      await clickAtNaturalPosition(page, space, index === 1, false)
      await page.waitForURL(/view=my-space(?!.*spaceSection)/)
      // 全站过渡一期（BUB-499）：地址先变，旧页留到个人空间能画才换，所以等顶栏换成个人空间这一页的样子再看。
      await topbar.locator('button[aria-current="page"]').filter({ hasText: '个人空间' }).waitFor()
      assert.equal(await space.getAttribute('aria-current'), 'page')
      const listening = page.getByRole('link', { name: /^听力题本，/ }).first()
      await clickAtNaturalPosition(page, listening, index === 1)
      await page.waitForURL(/view=my-space.*spaceSection=listening-notebooks/)
      await page.getByRole('main', { name: '听力题本' }).getByRole('button', { name: '新建题本', exact: true }).waitFor()
      assert.equal(await space.getAttribute('aria-current'), 'true')
      assert.equal(await page.locator('.my-space-workspace').isVisible(), false)
      console.log(`PASS ${index ? '390 touch' : '1440 desktop'}: topbar 个人空间 → home board → listening notebooks, current navigation`)

      const prefix = index ? '手机' : '桌面'
      const artifact = await savePdf(page, origin, fixture.groupIds[1], `${prefix} 起始文件夹`)
      artifacts.push(artifact)
      deletes.push(await fileWorkflow(page, origin, artifact, prefix, index === 1))
      if (index === 0) await homeAndDraftShelf(page, origin, users[0], artifact)
    }
    if (!notebookOnly) {
      for (const [index, page] of pages.entries()) {
        const other = artifacts[1 - index]
        const own = artifacts[index]
        const snapshot = await folderSnapshot(page, origin)
        assert.ok(snapshot.artifacts.some((artifact) => artifact.id === own.id))
        assert.ok(!snapshot.artifacts.some((artifact) => artifact.id === other.id))
        assert.equal((await page.request.get(`${origin}${other.fileUrl}`)).status(), 404)
      }
      const db = new DatabaseSync(userDataDbPath)
      try {
        db.prepare("UPDATE draft_papers SET status = 'deleted' WHERE id = ?").run(artifacts[0].sourceDraftPaperId)
      } finally {
        db.close()
      }
      await pages[0].reload()
      await pages[0].getByRole('button', { name: '打开原草稿' }).click()
      await pages[0].getByText('原草稿卷已删除，PDF 仍可下载').waitFor()
      for (const remove of deletes) await remove()
    }
    await notebookWorkflow(pages[0], pages[1], origin, fixture.paperId, fixture.groupIds[1])
    assert.deepEqual(errors, [])
    console.log('PASS no unhandled page errors')
  } finally {
    await browser.close()
  }
}

try {
  await main()
} finally {
  await Promise.all(children.filter((child) => child.exitCode === null && child.signalCode === null).map((child) =>
    new Promise((resolve) => {
      stopping.add(child)
      child.once('exit', resolve)
      if (!child.kill('SIGTERM')) resolve()
    })))
  rmSync(tempRoot, { recursive: true, force: true })
}
