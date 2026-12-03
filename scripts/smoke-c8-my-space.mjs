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
import { seedBankDatabaseWithConfirmedCanonicalGroups } from '../test-fixtures/paper-canonical/confirmedBankFixture.mjs'

const rootDir = fileURLToPath(new URL('..', import.meta.url))
const { chromium } = createRequire(new URL('../app/package.json', import.meta.url))('playwright')
const tempRoot = mkdtempSync(path.join(tmpdir(), 'eqb-c8-my-space-smoke-'))
const dbPath = path.join(tempRoot, 'question-bank.sqlite')
const userDataDbPath = path.join(tempRoot, 'user-data.sqlite')
const userSpaceRoot = path.join(tempRoot, 'user-space-files')
const paperAssetsDir = path.join(tempRoot, 'paper-assets')
const children = []
const stopping = new Set()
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

async function clickAtNaturalPosition(page, control, touch = false) {
  await control.waitFor()
  if (await control.getAttribute('role') !== 'menuitem') await control.scrollIntoViewIfNeeded()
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
  const response = page.waitForResponse((result) =>
    result.url().endsWith('/api/my-space/artifacts') && result.request().method() === 'POST', { timeout: 60_000 })
  await save.getByRole('button', { name: '保存', exact: true }).click()
  const result = await response
  assert.ok(result.ok(), await result.text())
  const { artifact } = await result.json()
  await save.waitFor({ state: 'hidden' })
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
  const renamed = `${prefix} 已改名`

  await page.goto(`${origin}/?view=my-space`)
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
  await row.getByRole('button', { name: '保存', exact: true }).click()
  await row.getByRole('heading', { name: renamed }).waitFor()
  assert.equal(await trigger().evaluate((el) => el === document.activeElement), true)

  await page.reload()
  await row.getByRole('heading', { name: renamed }).waitFor()
  const downloadReply = page.waitForResponse((result) => result.url().endsWith(artifact.fileUrl))
  await row.getByRole('button', { name: '下载', exact: true }).click()
  const download = await downloadReply
  assert.ok(download.ok())
  assert.equal(sha256(await download.body()), originalSha)
  assert.equal((await download.allHeaders())['x-file-name'], encodeURIComponent(`${renamed}.pdf`))

  const initialFolderName = `${prefix} 起始文件夹`
  const folderButton = (name) => page.getByRole('button', { name: new RegExp(`^${name}(?:\\s|$)`) })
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
  await removeFolder.getByRole('button', { name: '删除文件夹', exact: true }).click()
  await heading('未分类').waitFor()
  await row.waitFor()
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

    // Real DELETE commits before its browser receipt is dropped.
    let deletes = 0
    await page.route(fileRequest, async (route) => {
      assert.equal(route.request().method(), 'DELETE')
      deletes += 1
      const committed = await route.fetch()
      assert.ok(committed.ok(), await committed.text())
      await route.abort()
    })
    await openFileMenu()
    await clickAtNaturalPosition(page, menu('删除文件'), touch)
    assert.ok((await dialog.innerText()).includes(renamed))
    await dialog.getByRole('button', { name: '删除 PDF', exact: true }).click()
    await page.getByText('文件已删除。').waitFor()
    await row.waitFor({ state: 'hidden' })
    await dialog.waitFor({ state: 'hidden' })
    assert.equal(deletes, 1)
    assert.equal(existsSync(filePath), false)
    await page.unroute(fileRequest)
    await page.reload()
    await heading('全部文件').waitFor()
    assert.ok(!(await folderSnapshot(page, origin)).artifacts.some((item) => item.id === artifact.id))
    console.log(`PASS ${prefix}: lost DELETE receipt reconciles without replay`)
  }
}

async function addWordFromPaper(page, group, word, occurrence = 0) {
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
  await page.mouse.dblclick(point.x, point.y)
  await page.getByRole('button', { name: '查词', exact: true }).click()
  const add = page.getByRole('button', { name: /加入生词本|加入此语境/ }).filter({ visible: true })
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
  const first = await addWordFromPaper(desktop, group, 'region')
  const second = await addWordFromPaper(desktop, group, 'region', 1)
  const another = await addWordFromPaper(desktop, group, 'calendar')
  assert.equal(first.entryId, second.entryId)
  assert.notEqual(first.contextId, second.contextId)
  const detailUrl = `${origin}/?view=vocabulary-notebook&paperId=${paperId}`
  await mobile.goto(detailUrl)
  await mobile.getByText('这一卷还没有生词。').waitFor()
  const memberBDesktop = await mobile.context().browser().newPage({
    storageState: await mobile.context().storageState(), viewport: { width: 1440, height: 900 },
  })
  let memberBWord
  try {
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
  assert.equal(await word.locator('.notebook-delete-context').count(), 2)
  await context(first.contextId).locator('.notebook-delete-context').click()
  let confirm = desktop.getByRole('alertdialog')
  assert.match(await confirm.innerText(), /最后一条例句/)
  await confirm.getByRole('button', { name: '删除例句', exact: true }).click()
  await context(first.contextId).waitFor({ state: 'hidden' })
  await observedContext.waitFor({ state: 'hidden' })
  await observer.close()
  await confirm.waitFor({ state: 'hidden' })
  assert.equal(await word.locator('.notebook-delete-context').count(), 0)
  assert.equal(await word.locator('.notebook-delete-word').evaluate((el) => el === document.activeElement), true)
  await desktop.reload()
  await context(second.contextId).waitFor()
  await word.locator('.notebook-delete-word').click()
  confirm = desktop.getByRole('alertdialog')
  await confirm.getByRole('button', { name: '删除词条', exact: true }).click()
  await word.waitFor({ state: 'hidden' })
  await confirm.waitFor({ state: 'hidden' })
  const last = desktop.locator(`[data-entry-id="${another.entryId}"] .notebook-delete-word`)
  assert.equal(await last.evaluate((el) => el === document.activeElement), true)
  await last.click()
  await confirm.getByRole('button', { name: '删除词条', exact: true }).click()
  await desktop.getByText('这一卷还没有生词。').waitFor()
  await confirm.waitFor({ state: 'hidden' })
  assert.equal(await desktop.locator('.notebook-sheet h1').evaluate((el) => el === document.activeElement), true)
  await desktop.reload()
  await desktop.getByText('这一卷还没有生词。').waitFor()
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
    return { paperId, groupIds: fixture.groupIds }
  } finally {
    bank.close()
    sourceDb.close()
  }
}

async function main() {
  const fixture = seedSmokeDatabase()
  const [apiPort, vitePort] = await Promise.all([freePort(), freePort()])
  const origin = `http://127.0.0.1:${vitePort}`
  const env = {
    ...process.env,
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
    await start('node', ['scripts/create-user.mjs', '--username', username, '--password', password, '--role', 'member'], { env })
  }
  void start('pnpm', ['exec', 'vite', '--host', '127.0.0.1', '--port', String(vitePort), '--strictPort'], {
    cwd: path.join(rootDir, 'app'), env,
  }).catch((error) => console.error(error))
  await waitForHttp(origin)

  const browser = await chromium.launch({ headless: true, channel: 'chrome' })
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
      if (notebookOnly) continue
      await page.goto(origin)
      const topbar = page.locator('header.topbar')
      const listening = topbar.getByRole('button', { name: '听力题本', exact: true })
      await listening.waitFor()
      await capture(page, `${index ? '390' : '1440'}-home`)
      await clickAtNaturalPosition(page, listening, index === 1)
      await page.waitForURL(/view=my-space.*spaceSection=listening-notebooks/)
      await topbar.locator('[aria-current="page"]').getByText('听力题本').waitFor({ state: 'attached' })
      assert.equal(await listening.getAttribute('aria-current'), 'page')
      assert.equal(await topbar.getByRole('button', { name: '个人空间', exact: true }).getAttribute('aria-current'), null)
      await page.getByRole('main', { name: '听力题本' }).getByRole('button', { name: '新建题本', exact: true }).waitFor()
      assert.equal(await page.locator('.my-space-workspace').isVisible(), false)
      console.log(`PASS ${index ? '390 touch' : '1440 desktop'}: home listening shortcut and current navigation`)

      const prefix = index ? '手机' : '桌面'
      const artifact = await savePdf(page, origin, fixture.groupIds[1], `${prefix} 起始文件夹`)
      artifacts.push(artifact)
      deletes.push(await fileWorkflow(page, origin, artifact, prefix, index === 1))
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
