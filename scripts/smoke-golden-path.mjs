#!/usr/bin/env node
// golden-path-e2e (docs/cuts/golden-path-e2e/plan.md): the one real-browser E2E that
// walks the golden path (login -> find -> detail -> add to draft -> workbench ->
// export PDF) under ENFORCED login, once as owner and once as member, asserting the
// member-detail-gate (docs/cuts/member-detail-gate) holds end to end. Everything
// else in scripts/ is either a source-grep verify or a smoke that runs in
// bootstrap-open mode (empty users table, no login). This is the only script that
// creates real users and drives the login form.
//
// Skeleton copied from scripts/smoke-c8-draft-paper-composer.mjs (temp dir DB,
// startProcess, waitForHttp, confirmed-Canonical seed, cleanup). Key differences from
// that script:
//   - Two users (e2e-owner / e2e-member) are created in the temp USER_DATA_DB via
//     `scripts/create-user.mjs` BEFORE the API starts, so the users table is
//     non-empty and the server serves enforced-login mode from the first request.
//   - Two independent Playwright browser contexts (cookie-isolated) drive the owner
//     and member sessions respectively.
//   - Uses ports 9899 (api) / 5189 (vite) — not used by any other smoke script, to
//     avoid local port clashes when smokes run in parallel.
import { spawn, spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { existsSync, mkdtempSync, readFileSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'

import { seedConfirmedCanonicalDraftFixture } from './lib/canonicalDraftE2eFixture.mjs'
import { cleanupDraftBrowserFixture } from './lib/cleanupDraftBrowserFixture.mjs'
import { checkDataRoots } from './lib/checkDataRoots.mjs'

// 看得见的那个草稿卷入口：平时是右下角浮着的 .basket-chip；整卷页挑题组时是题组操作条里的键；
// ≥1440 开着讲评时换成讲评栏底固定条里的「草稿卷」（BUB-522）。
const DRAFT_CHIP = ':is(.basket-chip, .paper-browse-lecture-draft, .paper-browse-group-dock-draft):visible'

// 首页没有浮着的草稿卷键（2026-12-23，草稿卷在「接着做」里），回到首页后要看组数就到浏览页看。
const HOME_DRAFT_CHIP_ROUTE = '/?view=browse'

// BUB-376 第 4 步：题组名单收进「目录」浮层，平时不挂；页轨上的 data-draft-order 是同一份顺序。
const draftOrder = (page) => page.evaluate(() => (document.querySelector('.draft-page-rail')?.dataset.draftOrder ?? '').split(' ').filter(Boolean))
const waitForDraftGroup = (page, groupId) => page.waitForFunction((id) => (document.querySelector('.draft-page-rail')?.dataset.draftOrder ?? '').split(' ').includes(id), groupId, { timeout: 10_000 })

// BUB-376 第 2 步：「换篇」在跟着选中走的工具条上，先在卷面上选中一组能换篇的题组。
async function selectSwappableDraftGroup(page) {
  const swap = page.getByRole('button', { name: '换篇：换一篇相似篇章', exact: true })
  const groups = page.frameLocator('.draft-a4-sheet iframe:not(.draft-preview-loader):not(.draft-preview-spare)').locator('[data-group-id]')
  // 换页走过渡以后（BUB-499），卷面 iframe 可能比左栏晚一拍挂上：先等到第一组，再数。
  await groups.first().waitFor()
  const total = await groups.count()
  for (let index = 0; index < total; index += 1) {
    await groups.nth(index).click({ position: { x: 40, y: 12 } })
    if (await swap.count()) return
  }
  throw new Error('no draft group with 换篇 could be selected')
}

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const rootDir = path.resolve(__dirname, '..')
const require = createRequire(import.meta.url)
const playwrightPath = require.resolve('playwright', { paths: [path.join(rootDir, 'app')] })
const { chromium } = require(playwrightPath)

const tempRoot = mkdtempSync(path.join(tmpdir(), 'eqb-golden-path-'))
const dbPath = path.join(tempRoot, 'question-bank.sqlite')
const userDataDbPath = path.join(tempRoot, 'user-data.sqlite')
const paperAssetsDir = path.join(tempRoot, 'paper-assets')
const apiPort = Number(process.env.AMP_ORB_CI_API_PORT || 9899)
const vitePort = Number(process.env.AMP_ORB_CI_VITE_PORT || 5189)
const children = []

const OWNER_USERNAME = 'e2e-owner'
const OWNER_PASSWORD = 'golden-path-owner-pw-1'
const MEMBER_USERNAME = 'e2e-member'
const MEMBER_PASSWORD = 'golden-path-member-pw-1'
const WRONG_PASSWORD = 'definitely-not-the-password'

const OWNER_GROUP_TITLE = '黄金路径E2E专用题组Owner'
const MEMBER_GROUP_TITLE = '黄金路径E2E专用题组Member'
const OWNER_GROUP_ID = 'group-2026-i-reading-a'
const MEMBER_GROUP_ID = 'group-2026-i-reading-b'
const RETRY_GROUP_ID = 'group-2026-i-reading-c'

let passed = 0

function pass(name) {
  passed += 1
  console.log(`PASS ${name}`)
}

function fail(name, details = '') {
  throw new Error(`${name}${details ? `\n${details}` : ''}`)
}

function startProcess(command, args, options) {
  const child = spawn(command, args, {
    ...options,
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  children.push({ child, closed: new Promise(resolve => child.once('close', resolve)) })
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
  fail(`Timed out waiting for ${url}`)
}

function createTestUsers() {
  for (const [username, password, role] of [
    [OWNER_USERNAME, OWNER_PASSWORD, 'owner'],
    [MEMBER_USERNAME, MEMBER_PASSWORD, 'member'],
  ]) {
    const result = spawnSync(
      'node',
      ['scripts/create-user.mjs', '--username', username, '--password', password, '--role', role, '--account-type', 'teacher'],
      {
        cwd: rootDir,
        env: { ...process.env, USER_DATA_DB: userDataDbPath },
        encoding: 'utf8',
      },
    )
    if (result.status !== 0) {
      fail(`Failed to create test user ${username}`, result.stdout + result.stderr)
    }
  }
}

function seedSmokeDatabase() {
  seedConfirmedCanonicalDraftFixture({
    repositoryRoot: rootDir,
    bankDbPath: dbPath,
    paperAssetsDir,
    groupIds: [OWNER_GROUP_ID, MEMBER_GROUP_ID, RETRY_GROUP_ID],
    titlesByGroupId: {
      [OWNER_GROUP_ID]: OWNER_GROUP_TITLE,
      [MEMBER_GROUP_ID]: MEMBER_GROUP_TITLE,
    },
  })
}

async function waitForConciergeDeskReady(page) {
  await page.getByPlaceholder(/找一道|正在连接|比如/).waitFor({ timeout: 15_000 })
  // Guard against the search racing the initial /api/question-groups fetch:
  // wait until both smoke fixture groups are present and addable before searching.
  await page.waitForFunction(async (expectedGroupIds) => {
    const data = await fetch('/api/question-groups').then((response) => response.json())
    const groups = new Map(data.questionGroups.map((group) => [group.id, group]))
    return expectedGroupIds.every((groupId) => groups.get(groupId)?.canAddToDraftPaper)
  }, [OWNER_GROUP_ID, MEMBER_GROUP_ID], { timeout: 15_000 })
}

async function searchAndOpenGroupCard(page, searchText, groupId) {
  await page.getByPlaceholder(/找一道|正在连接|比如/).fill(searchText)
  await page.getByRole('button', { name: '搜索', exact: true }).click()
  // The two smoke fixture groups share one source/paper, so a matching search
  // always returns exactly one paper row, which useConciergeDesk auto-expands
  // (no click needed — clicking "展开题组" here would race the auto-expand
  // effect and could toggle it back closed).
  const card = page.locator(`[data-group-id="${groupId}"]`).first()
  await card.waitFor({ timeout: 15_000 })
  // home-editorial: row actions (详情/配相似/加入草稿卷) reveal on
  // hover/:focus-within — hover the row first, like a real user, so the
  // buttons are visible and clickable.
  await card.hover()
  return card
}

// BUB-631：找题页的搜索、点开、加入都要落到服务器的搜索记录里，且不带账号。上报是发了就不等的，所以这里等文件。
function readSearchLogEntries(accountType) {
  const dir = checkDataRoots(tempRoot).QUESTION_BANK_SEARCH_QUERY_LOG_ROOT
  return (existsSync(dir) ? readdirSync(dir) : [])
    .flatMap(name => readFileSync(path.join(dir, name), 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)))
    .filter(entry => entry.accountType === accountType)
}

async function verifySearchLog({ accountType, query, groupId, username }) {
  const read = () => readSearchLogEntries(accountType)
  const deadline = Date.now() + 5_000
  let entries = read()
  while (!entries.some(entry => entry.event === 'added') && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 100))
    entries = read()
  }
  const search = entries.find(entry => entry.event === 'search' && entry.query === query)
  const events = entries.filter(entry => entry.searchId === search?.searchId && entry.groupId === groupId).map(entry => entry.event)
  if (!search || search.hits < 1 || events.join() !== 'opened,added' || JSON.stringify(entries).includes(username)) {
    fail('The search log must hold the search, the opened group and the added group, without the account', JSON.stringify(entries, null, 2))
  }
}

// 搜索结果「按篇章看」时，篇章卡菜单里的「看整卷」「阅读解析」也算点开（BUB-631）。
async function verifyPassageMenuSearchLog(memberPage, { accountType, query, groupId }) {
  for (const [name, dataAttribute, matches] of [
    ['看整卷', 'data-open-paper-id', entry => entry.paperId === 'golden-paper'],
    ['阅读解析', 'data-ra-entry', entry => entry.groupId === groupId],
  ]) {
    const page = await memberPage.context().newPage()
    try {
      // 黄金路径的题组没有整卷：在题组列表里给它补上整卷和解析入口，看的是菜单、跳转和上报。
      await page.route(url => url.pathname === '/api/question-groups', async route => {
        const response = await route.fetch()
        const data = await response.json()
        const group = data.questionGroups.find(row => row.id === groupId)
        // 同卷再放一组没命中的，不然整卷都中，会改成按卷排。
        data.questionGroups.find(row => row.id === OWNER_GROUP_ID).canonicalPaperId = 'golden-paper'
        Object.assign(group, { canonicalPaperId: 'golden-paper', hasPaperSurfaceAnalysis: true, paperSurfaceLabel: '阅读解析',
          paperSurfaceHref: `/?view=paper-browse&paperId=golden-paper&groupId=${groupId}` })
        await route.fulfill({ response, json: data })
      })
      await page.goto(new URL('/', memberPage.url()).href)
      const seen = readSearchLogEntries(accountType).length
      const card = await searchAndOpenGroupCard(page, query, groupId)
      if (await card.getAttribute('data-layout') !== 'passage') fail('This search should list passages first')
      const from = page.url()
      await card.getByRole('button', { name: '更多操作' }).click()
      const item = page.getByRole('menuitem', { name })
      if (await item.getAttribute(dataAttribute) === null) fail(`${name} is not the passage card entry`)
      await item.click()
      await page.waitForURL(url => url.href !== from && url.searchParams.get('view') === 'paper-browse', { timeout: 10_000 })
      const deadline = Date.now() + 5_000
      let opened = []
      while (!opened.length && Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 100))
        opened = readSearchLogEntries(accountType).slice(seen).filter(entry => entry.event === 'opened')
      }
      if (opened.length !== 1 || !matches(opened[0])) fail(`${name} must write one opened entry`, JSON.stringify(opened))
      pass(`${name} from a passage result opens the paper and is in the search log once`)
    } finally {
      await page.close()
    }
  }
}

async function openGroupDetailFromRow(page, card) {
  // 2026-12-23（BUB-523）：搜索结果篇章在前，点整行就是详情，「更多操作」里不再有「详情」。
  if (await card.getAttribute('data-layout') === 'passage') return card.locator('.eqb-row-hit').click()
  await card.getByRole('button', { name: '更多操作' }).click()
  await page.getByRole('menuitem', { name: '详情' }).click()
}

// 顶栏返回键按来处走（Owner 2026-12-10）：直接打开的个人空间子页（PDF 柜）没有站内来处，先回个人空间首页，
// 首页再「返回找题」。有来处时（从找题点进来）一次就回去。
async function leaveMySpaceForBrowse(page) {
  const back = page.locator('header.topbar .topbar-back')
  if ((await back.textContent())?.includes('返回个人空间')) {
    await back.click()
    await page.locator('header.topbar .topbar-back', { hasText: '返回找题' }).waitFor()
  }
  await back.click()
}

async function visitAppRoute(page, path) {
  await page.evaluate(url => {
    history.pushState(null, '', url)
    window.dispatchEvent(new PopStateEvent('popstate'))
  }, path)
}

async function signInDraftFixture(context, base) {
  const response = await context.request.post(base + '/api/auth/login', {
    data: { username: OWNER_USERNAME, password: OWNER_PASSWORD },
  })
  if (!response.ok()) fail('Draft fixture could not sign in', String(response.status()))
  return (await response.json()).user
}

function setFixtureCurrent(userId, draftId = null) {
  const db = new DatabaseSync(userDataDbPath)
  try {
    db.exec('PRAGMA busy_timeout = 4000')
    db.prepare('UPDATE draft_papers SET current_marker = 0 WHERE user_id = ?').run(userId)
    if (draftId) db.prepare('UPDATE draft_papers SET current_marker = 1 WHERE id = ? AND user_id = ?').run(draftId, userId)
  } finally {
    db.close()
  }
}

async function writeFixtureAdd(request, base, groupId) {
  const response = await request.post(base + '/api/draft-papers/current/items', { data: { groupId } })
  if (!response.ok()) fail('Fixture add did not complete', String(response.status()))
  return (await response.json()).draftPaper
}

async function clickFixtureAdd(page, base, button) {
  const added = page.waitForResponse(response => response.url() === base + '/api/draft-papers/current/items'
    && response.request().method() === 'POST')
  await button.click()
  const response = await added
  if (!response.ok()) fail('Visible add did not complete', String(response.status()))
  return (await response.json()).draftPaper
}

async function drainView(page) {
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
}

async function refreshFromMySpace(page, base) {
  await page.locator('header.topbar').getByRole('link', { name: '个人空间', exact: true }).click()
  const read = path => page.waitForResponse(response => response.url() === base + path && response.ok())
  const summary = read('/api/draft-papers/current?summary=1')
  const cards = read('/api/question-groups')
  await leaveMySpaceForBrowse(page)
  for (const response of await Promise.all([summary, cards])) await response.finished()
  await drainView(page)
}

async function waitForDraftHref(page, surface, draftId) {
  const link = surface.getByRole('link', { name: '已加入，打开草稿卷' })
    .and(page.locator(`a[href*="draftPaperId=${draftId}"]`))
  await link.waitFor()
  const href = new URL(await link.getAttribute('href'), page.url())
  if (href.searchParams.get('draftPaperId') !== draftId || href.searchParams.get('focusGroupId') !== OWNER_GROUP_ID) {
    fail('Draft href must point to the current draft and the original group', href.href)
  }
  return link
}

async function openDraftHrefInNewTab(context, link, draftId) {
  const [opened] = await Promise.all([context.waitForEvent('page'), link.click({ button: 'middle' })])
  try {
    await opened.waitForURL(url => url.searchParams.get('view') === 'draft-paper' && url.searchParams.get('draftPaperId') === draftId)
  } finally {
    await opened.close()
  }
}

async function verifyNoArgumentDraftRefresh(page, context, pendingCorpus, mode) {
  const currentUrl = new URL('/api/draft-papers/current', page.url()).href
  const { draftPaper: current } = await (await context.request.get(currentUrl)).json()
  const item = current.items.find(row => row.groupId === OWNER_GROUP_ID)
  const draftUrl = new URL(`/api/draft-papers/${current.id}`, page.url()).href
  const deleted = await context.request.delete(`${draftUrl}/items/${item.id}`)
  if (!deleted.ok()) fail('External undo fixture must delete the previously added row', String(deleted.status()))
  if (mode === 'absent') {
    const db = new DatabaseSync(userDataDbPath)
    try {
      db.prepare('UPDATE draft_papers SET current_marker = 0 WHERE id = ?').run(current.id)
    } finally {
      db.close()
    }
  }
  const targetedDraft = `${draftUrl}?versionType=student`
  const summaryUrl = `${currentUrl}?summary=1`
  const rejectDetail = route => route.fulfill({ status: 503, json: { error: 'fixture detail unavailable' } })
  let held
  let summaryRequests = 0
  const summaryReady = page.waitForEvent('console', {
    predicate: message => message.text() === 'fixture-held-current-summary',
    timeout: 15_000,
  })
  const holdSummary = async route => {
    summaryRequests += 1
    if (summaryRequests > 1) {
      return mode === 'both-failed'
        ? route.fulfill({ status: 503, json: { error: 'fixture summary retry unavailable' } })
        : route.continue()
    }
    held = { route, response: await route.fetch() }
    await page.evaluate(() => console.log('fixture-held-current-summary'))
  }
  const count = number => page.locator(DRAFT_CHIP).getByText(`草稿卷（${number} 组）`, { exact: true })
  await page.route(targetedDraft, rejectDetail)
  await page.route(summaryUrl, holdSummary)
  try {
    const corpusRequest = page.waitForRequest(request => new URL(request.url()).pathname === '/api/question-groups')
    await page.locator('.detail-view').getByRole('button', { name: '撤回', exact: true }).click()
    await summaryReady
    const corpus = await corpusRequest
    const deadline = Date.now() + 5000
    while (!pendingCorpus.some(route => route.request() === corpus) && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 20))
    }
    if (!pendingCorpus.some(route => route.request() === corpus)) fail('The request for new corpus cards was not held by the fixture')
    if (!(await count(1).isVisible())) fail('An outstanding invalidation must keep the known count')
    const summary = (await held.response.json()).draftSummary
    if (mode === 'superseded') {
      if (summary?.id !== current.id || summary.count !== 0) fail('Expected the real empty current draft summary', JSON.stringify(summary))
      await Promise.allSettled(pendingCorpus.splice(0).map(route => route.continue()))
      await visitAppRoute(page, `/?view=detail&groupId=${MEMBER_GROUP_ID}`)
      await page.locator('.detail-view').getByRole('button', { name: '加入草稿卷' }).click()
      await page.locator('.detail-view').getByRole('button', { name: '撤回', exact: true }).waitFor()
    } else if (mode === 'absent' && summary !== null) {
      fail('The no-current endpoint should explicitly return null', JSON.stringify(summary))
    }
    if (mode === 'failed' || mode === 'both-failed') {
      await held.route.fulfill({ status: 503, json: { error: 'fixture summary unavailable' } })
    } else {
      await held.route.fulfill({ response: held.response })
    }
    held = undefined
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    if (mode === 'superseded') {
      if (!(await count(1).isVisible())) fail('A summary read started before the newer write overrode it')
      pass('No-argument refresh holds the last count and ignores the old response after a new write')
      await page.unroute(targetedDraft, rejectDetail)
      await page.locator('.detail-view').getByRole('button', { name: '撤回', exact: true }).click()
      await count(0).waitFor()
      await visitAppRoute(page, `/?view=detail&groupId=${OWNER_GROUP_ID}`)
      await page.locator('.detail-view').getByRole('button', { name: '加入草稿卷' }).click()
      await page.locator('.detail-view').getByRole('button', { name: '撤回', exact: true }).waitFor()
    } else if (mode === 'both-failed') {
      const retry = page.waitForResponse(response => response.url() === summaryUrl && response.status() === 503)
      await Promise.allSettled(pendingCorpus.splice(0).map(route => route.continue()))
      await retry
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
      if (!(await count(1).isVisible()) || summaryRequests !== 2) {
        fail('Two failed summaries must retain the count and stop retrying', String(summaryRequests))
      }
      if (!(await page.locator('.detail-view').getByRole('link', { name: '已加入，打开草稿卷' }).isVisible())) {
        fail('Double summary failure should preserve the last confirmed member link')
      }
      pass('A summary read and its single failed retry leave the last confirmed count intact')
      await page.unroute(summaryUrl, holdSummary)
      await visitAppRoute(page, '/?view=my-space&spaceSection=files')
      await leaveMySpaceForBrowse(page)
      await visitAppRoute(page, HOME_DRAFT_CHIP_ROUTE)
      await count(0).waitFor()
      await visitAppRoute(page, `/?view=detail&groupId=${OWNER_GROUP_ID}`)
      await page.getByRole('button', { name: '加入草稿卷' }).click()
      await page.locator('.detail-view').getByRole('button', { name: '撤回', exact: true }).waitFor()
    } else if (mode === 'failed') {
      if (!(await count(1).isVisible())) fail('A failed summary erased the last confirmed count')
      pass('A failed no-argument summary retains the last confirmed count')
      await Promise.allSettled(pendingCorpus.splice(0).map(route => route.continue()))
      await count(0).waitFor()
      if (summaryRequests !== 2) fail('Summary and successful corpus should retry the summary once', String(summaryRequests))
      pass('A successful corpus after an unavailable summary triggers exactly one authoritative read')
      await page.getByRole('button', { name: '加入草稿卷' }).click()
      await page.locator('.detail-view').getByRole('button', { name: '撤回', exact: true }).waitFor()
    } else {
      await count(0).waitFor()
      if (await page.locator('.detail-view').getByRole('link', { name: '已加入，打开草稿卷' }).count()) {
        fail('An older corpus card retained a link to a draft the summary no longer exposes')
      }
      pass('Explicit null summary clears the old count and draft links while older corpus cards are present')
      await Promise.allSettled(pendingCorpus.splice(0).map(route => route.continue()))
    }
  } finally {
    if (held) await held.route.fulfill({ response: held.response }).catch(() => {})
    await page.unroute(summaryUrl, holdSummary)
    await page.unroute(targetedDraft, rejectDetail)
  }
}

async function verifyRetiredDraftRead(page, draftId) {
  const url = new URL('/api/draft-papers/' + encodeURIComponent(draftId), page.url()).href
  const similarPath = '**/api/similar-passages'
  const replacePath = '**/api/draft-papers/*/items/*/replace'
  await page.route(similarPath, route => route.fulfill({ json: {
    seedProfile: { groupType: 'reading' },
    results: [{ groupId: MEMBER_GROUP_ID, title: MEMBER_GROUP_TITLE, reasons: [] }],
    poolStats: { totalInPool: 1, returned: 1 },
  } }))
  await page.route(replacePath, route => route.fulfill({ status: 502, json: { error: 'fixture lost the replace result' } }))
  let reads = 0
  let staleRead
  const readReady = page.waitForEvent('console', {
    predicate: message => message.text() === 'fixture-held-retired-draft-read',
    timeout: 15_000,
  })
  const draftRead = async route => {
    reads += 1
    if (reads === 1) return route.fulfill({ status: 502, json: { error: 'fixture automatic verification unavailable' } })
    const snapshot = await route.fetch()
    if (!snapshot.ok()) fail('Old draft snapshot was unavailable', String(snapshot.status()))
    staleRead = { route, snapshot }
    await page.evaluate(() => console.log('fixture-held-retired-draft-read'))
  }
  await page.route(url + '?versionType=student', draftRead)
  try {
    await page.keyboard.press('Escape')
    await selectSwappableDraftGroup(page)
    await page.getByRole('button', { name: '换篇：换一篇相似篇章', exact: true }).first().click()
    await page.getByRole('button', { name: '⇄ 替换这篇', exact: true }).click()
    await page.getByRole('button', { name: '核实保存结果', exact: true }).click()
    await readReady
    await page.locator('header.topbar .topbar-back').click()
    await page.locator('.detail-back').click()
    const memberCard = await searchAndOpenGroupCard(page, MEMBER_GROUP_TITLE, MEMBER_GROUP_ID)
    await openGroupDetailFromRow(page, memberCard)
    await page.getByRole('button', { name: '加入草稿卷' }).click()
    const newCount = page.locator(DRAFT_CHIP).getByText('草稿卷（2 组）', { exact: true })
    await newCount.waitFor()
    await staleRead.route.fulfill({ response: staleRead.snapshot })
    staleRead = undefined
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    if (!(await newCount.isVisible())) fail('A retired manual verification overwrote the new draft chip')
    if (!(await page.getByRole('link', { name: '已加入，打开草稿卷' }).isVisible())) {
      fail('A retired manual verification overwrote a newer group membership')
    }
    pass('Retired manual draft verification cannot publish its old snapshot after another write')
  } finally {
    if (staleRead) await staleRead.route.fulfill({ response: staleRead.snapshot }).catch(() => {})
    await page.unroute(url + '?versionType=student', draftRead)
    await page.unroute(similarPath)
    await page.unroute(replacePath)
  }
}

async function verifyAutomaticDraftReadKeepsWriteOrder(page, context, draftId) {
  const detail = new URL(`/?view=detail&groupId=${MEMBER_GROUP_ID}`, page.url()).href
  const draftUrl = new URL(`/api/draft-papers/${draftId}`, page.url()).href
  const document = (await (await context.request.get(draftUrl)).json()).draftPaper
  const item = document.items.find(row => row.groupId === MEMBER_GROUP_ID)
  const removed = await context.request.delete(`${draftUrl}/items/${item.id}`)
  if (!removed.ok()) fail('Automatic reconciliation fixture could not remove its prior item', String(removed.status()))
  await page.goto(detail)
  await page.getByRole('button', { name: '加入草稿卷' }).waitFor()
  await page.locator(DRAFT_CHIP).click()
  await page.waitForURL(/view=draft-paper/)
  await page.locator('.draft-paper-rail').waitFor()

  const similarPath = '**/api/similar-passages'
  const replacePath = '**/api/draft-papers/*/items/*/replace'
  const verifyPath = draftUrl + '?versionType=student'
  let pending
  let addRequests = 0
  const observeAdd = request => {
    if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/draft-papers/current/items') addRequests += 1
  }
  await page.route(similarPath, route => route.fulfill({ json: {
    seedProfile: { groupType: 'reading' },
    results: [{ groupId: MEMBER_GROUP_ID, title: MEMBER_GROUP_TITLE, reasons: [] }],
    poolStats: { totalInPool: 1, returned: 1 },
  } }))
  await page.route(replacePath, route => route.fulfill({ status: 502, json: { error: 'fixture lost the replace result' } }))
  const readHeld = page.waitForEvent('console', {
    predicate: message => message.text() === 'fixture-held-automatic-draft-read',
    timeout: 15_000,
  })
  const holdRead = async route => {
    pending = { route, response: await route.fetch() }
    await page.evaluate(() => console.log('fixture-held-automatic-draft-read'))
  }
  await page.route(verifyPath, holdRead)
  page.on('request', observeAdd)
  try {
    await selectSwappableDraftGroup(page)
    await page.getByRole('button', { name: '换篇：换一篇相似篇章', exact: true }).first().click()
    await page.getByRole('button', { name: '⇄ 替换这篇', exact: true }).click()
    await readHeld
    await page.locator('header.topbar .topbar-back').click()
    await page.locator('.detail-view').getByRole('button', { name: '加入草稿卷' }).click()
    await page.locator('.detail-view [data-draft-add="adding"]').waitFor()
    if (addRequests !== 0) fail('A newer write escaped before the automatic UNKNOWN read settled')
    await pending.route.fulfill({ response: pending.response })
    pending = undefined
    await page.locator(DRAFT_CHIP).getByText('草稿卷（2 组）', { exact: true }).waitFor()
    if (addRequests !== 1) fail('Exactly one newer write should follow the automatic read', String(addRequests))
    pass('Automatic UNKNOWN verification holds the App write queue until its read settles')
  } finally {
    if (pending) await pending.route.fulfill({ response: pending.response }).catch(() => {})
    page.off('request', observeAdd)
    await page.unroute(verifyPath, holdRead)
    await page.unroute(similarPath)
    await page.unroute(replacePath)
  }
}

async function runOwnerFlow(browser) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 920 } })
  const page = await context.newPage()
  const pageErrors = []
  page.on('pageerror', (error) => pageErrors.push(error.message))

  try {
    await page.goto(`http://127.0.0.1:${vitePort}/`, { waitUntil: 'networkidle' })

    // C2: enforced login is actually in effect — the login card must appear first.
    await page.locator('.login-card').waitFor({ timeout: 10_000 })
    await page.locator('#login-username').waitFor()
    pass('Enforced mode shows the login page on first load (owner context)')

    // C2: wrong password is rejected.
    await page.locator('#login-username').fill(OWNER_USERNAME)
    await page.locator('#login-password').fill(WRONG_PASSWORD)
    await page.locator('.login-submit').click()
    await page.locator('.login-error').waitFor({ timeout: 10_000 })
    pass('Wrong password is rejected with a login-error')

    // C2: correct password logs in (full page reload).
    await page.locator('#login-password').fill('')
    await page.locator('#login-password').fill(OWNER_PASSWORD)
    await page.locator('.login-submit').click()
    await page.waitForURL(`http://127.0.0.1:${vitePort}/`)
    await waitForConciergeDeskReady(page)
    pass('Correct password logs owner in and lands on the 找题面')

    // C3: find -> expand -> detail. 详情 lives in the row 「更多操作」 menu
    // as a menuitem (href still carries ?view=detail&groupId=…).
    const ownerCard = await searchAndOpenGroupCard(page, OWNER_GROUP_TITLE, OWNER_GROUP_ID)
    await openGroupDetailFromRow(page, ownerCard)
    await page.locator('.detail-view').waitFor({ timeout: 10_000 })
    pass('Owner opens 题组详情 from the card')

    // Owner-only gate: 编辑/删除 live in the detail 「更多操作」 menu.
    await page.locator('.detail-view .peek-actions-menu').getByRole('button', { name: '更多操作' }).click()
    await page.getByRole('menuitem', { name: '删除' }).waitFor({ timeout: 10_000 })
    await page.getByRole('menuitem', { name: '编辑' }).waitFor({ timeout: 10_000 })
    await page.keyboard.press('Escape')
    pass('Owner detail view shows the owner-only 编辑/删除 menu')

    // Hold the full-corpus GET during add. The visible count must come
    // from the successful write even if the background request cannot return.
    const firstCorpus = []
    const pendingCorpus = []
    let capturedBeforeWrite
    const staleCorpusReady = new Promise(resolve => { capturedBeforeWrite = resolve })
    let captureStaleCorpus = true
    const holdCorpus = async (route) => {
      if (!captureStaleCorpus) {
        pendingCorpus.push(route)
        return
      }
      const snapshot = await route.fetch()
      if (!snapshot.ok()) fail('Pre-write corpus snapshot should be successful', String(snapshot.status()))
      firstCorpus.push({ route, snapshot })
      if (firstCorpus.length === 2) capturedBeforeWrite()
    }
    await page.route('**/api/question-groups', holdCorpus)
    try {
      // The detail endpoint can resolve first on a direct visit. Holding the
      // initial corpus makes a legacy count derived from its list stay unknown.
      await page.reload({ waitUntil: 'domcontentloaded' })
      await page.locator('.detail-view').waitFor({ timeout: 10_000 })
      await Promise.race([
        staleCorpusReady,
        page.waitForTimeout(10_000).then(() => fail('Both strict-mode pre-write corpus snapshots must arrive')),
      ])
      captureStaleCorpus = false
      const ownerAddSaved = page.waitForResponse(
        (response) => response.url().includes('/api/draft-papers/current/items') && response.request().method() === 'POST',
        { timeout: 10_000 },
      )
      await page.getByRole('button', { name: '加入草稿卷' }).click()
      const ownerAddResponse = await ownerAddSaved
      if (!ownerAddResponse.ok()) {
        fail('Owner add-to-draft request should succeed', await ownerAddResponse.text().catch(() => `HTTP ${ownerAddResponse.status()}`))
      }
      const { draftPaper } = await ownerAddResponse.json()
      const confirmedCount = draftPaper.items.length
      await page.locator(DRAFT_CHIP).getByText(`草稿卷（${confirmedCount} 组）`, { exact: true }).waitFor({ timeout: 10_000 })
      pass('Owner adds a group and the draft chip displays its authoritative count while the full corpus is held')
      await Promise.all(firstCorpus.splice(0).map(({ route, snapshot }) => route.fulfill({ response: snapshot })))
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
      if (await page.locator('.detail-view').getByRole('link', { name: '已加入，打开草稿卷' }).count() !== 1) {
        fail('A successful stale corpus response must preserve the confirmed per-group membership')
      }
      pass('The stale successful corpus cannot overwrite the new group membership')

      await page.locator('.detail-view').getByRole('button', { name: '撤回', exact: true }).click()
      await page.locator(DRAFT_CHIP).getByText('草稿卷（0 组）', { exact: true }).waitFor({ timeout: 10_000 })
      await page.getByRole('button', { name: '加入草稿卷' }).click({ clickCount: 2 })
      await page.locator(DRAFT_CHIP).getByText('草稿卷（1 组）', { exact: true }).waitFor({ timeout: 10_000 })
      pass('Undo and repeated add update the chip from the server while the corpus remains blocked')
      await verifyNoArgumentDraftRefresh(page, context, pendingCorpus, 'both-failed')
      await verifyNoArgumentDraftRefresh(page, context, pendingCorpus, 'failed')
      await verifyNoArgumentDraftRefresh(page, context, pendingCorpus, 'superseded')
      await verifyNoArgumentDraftRefresh(page, context, pendingCorpus, 'absent')
      await page.locator('.detail-view').getByRole('button', { name: '加入草稿卷' }).waitFor()
      // Another same-account session adds the group while this page still
      // displays the last confirmed empty draft. Lose the retry's duplicate
      // response to exercise ambiguity rather than an ordinary duplicate ack.
      const currentAddPath = new URL('/api/draft-papers/current/items', page.url()).href
      const external = await context.request.post(currentAddPath, { data: { groupId: OWNER_GROUP_ID } })
      const externalReceipt = await external.json()
      if (!external.ok() || typeof externalReceipt.addedItemId !== 'string') fail('External add must create the row')
      const loseDuplicateAcknowledgement = async route => {
        const duplicate = await route.fetch()
        const receipt = await duplicate.json()
        if (receipt.addedItemId !== null) fail('A deduplicated add must have no new row receipt', JSON.stringify(receipt))
        await route.fulfill({ status: 502, json: { error: 'fixture lost the duplicate add acknowledgement' } })
      }
      await page.route(currentAddPath, loseDuplicateAcknowledgement)
      try {
        await page.getByRole('button', { name: '加入草稿卷' }).click()
        await page.getByRole('link', { name: '已加入，打开草稿卷' }).waitFor()
        await page.locator(DRAFT_CHIP).getByText('草稿卷（1 组）', { exact: true }).waitFor()
        if (await page.locator('.detail-view').getByRole('button', { name: '撤回', exact: true }).count()) {
          fail('UNKNOWN add cannot create an undo receipt for an existing row')
        }
        pass('UNKNOWN add reconciles membership and leaves the other session’s item without an undo action')
      } finally {
        await page.unroute(currentAddPath, loseDuplicateAcknowledgement)
      }


    } finally {
      await page.unroute('**/api/question-groups', holdCorpus)
      await Promise.allSettled([
        ...firstCorpus.map(({ route, snapshot }) => route.fulfill({ response: snapshot })),
        ...pendingCorpus.map(route => route.continue()),
      ])
    }

    // C3: open workbench via basket-chip.
    await page.locator(DRAFT_CHIP).click()
    await page.waitForURL(/view=draft-paper/)
    await page.locator('.draft-workbench-shell').waitFor({ timeout: 10_000 })
    await waitForDraftGroup(page, OWNER_GROUP_ID)
    pass('Owner basket-chip opens the draft workbench with the added group in the outline')

    // Ticket 16: the teacher-facing output matrix is behavioral, not a source
    // inventory. Open the real export menu and prove PDF remains while generated
    // DOCX is no longer discoverable.
    await page.getByRole('button', { name: '导出' }).click()
    await page.getByRole('menuitem', { name: /下载学生卷/ }).waitFor({ timeout: 10_000 })
    const generatedDocxMenuItems = await page.getByRole('menuitem', { name: /DOCX/ }).count()
    if (generatedDocxMenuItems !== 0) {
      fail('Draft workbench export menu must not expose generated DOCX', `found ${generatedDocxMenuItems}`)
    }
    pass('Draft workbench export menu exposes PDF and no generated-DOCX control')

    // C3: export PDF — fetch bytes directly from the page (plan.md 参考实现).
    // The draft PDF comes from the Paged.js + Chromium pipeline: a hard
    // requirement for 200 + %PDF in every environment.
    const draftInfo = await page.evaluate(async () => {
      const response = await fetch('/api/draft-papers/current')
      return response.json()
    })
    const draftPaperId = draftInfo.draftPaper.id

    const pdfResult = await page.evaluate(async (id) => {
      const response = await fetch(`/api/draft-papers/${encodeURIComponent(id)}/print-pdf`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ product: 'student' }),
      })
      const buffer = await response.arrayBuffer()
      const head = new TextDecoder('latin1').decode(new Uint8Array(buffer).slice(0, 4))
      return { status: response.status, head, byteLength: buffer.byteLength }
    }, draftPaperId)

    if (pdfResult.status !== 200 || pdfResult.head !== '%PDF') {
      fail('Owner PDF export should return 200 with a %PDF body', JSON.stringify(pdfResult))
    }
    pass(`Owner PDF export returns 200 with a %PDF body (${pdfResult.byteLength} bytes)`)
    // 找题「不看用过的」（BUB-807）：真导出过才算用过，卷里的题组都记上。
    const usedAfterExport = await page.evaluate(async () => (await fetch('/api/used-groups')).json())
    const exportedGroupIds = draftInfo.draftPaper.items.map((item) => item.groupId)
    if (!exportedGroupIds.length || !exportedGroupIds.every((id) => usedAfterExport.groupIds.includes(id))) {
      fail('Exported draft groups should count as used', JSON.stringify({ exportedGroupIds, usedAfterExport }))
    }
    pass('Exported draft groups count as used')
    await verifyRetiredDraftRead(page, draftPaperId)
    await verifyAutomaticDraftReadKeepsWriteOrder(page, context, draftPaperId)

    if (pageErrors.length > 0) {
      fail('No browser page errors expected in owner flow', pageErrors.join('\n'))
    }
    pass('No page errors in owner flow')

    return { draftPaperId }
  } finally {
    await context.close()
  }
}

async function runMemberFlow(browser, ownerDraftPaperId) {
  // C4: independent, cookie-isolated browser context.
  const context = await browser.newContext({ viewport: { width: 1440, height: 920 } })
  const page = await context.newPage()
  const pageErrors = []
  page.on('pageerror', (error) => pageErrors.push(error.message))

  try {
    await page.goto(`http://127.0.0.1:${vitePort}/`, { waitUntil: 'networkidle' })
    await page.locator('.login-card').waitFor({ timeout: 10_000 })
    pass('Enforced mode shows the login page on first load (member context)')

    await page.locator('#login-username').fill(MEMBER_USERNAME)
    await page.locator('#login-password').fill(MEMBER_PASSWORD)
    await page.locator('.login-submit').click()
    await page.waitForURL(`http://127.0.0.1:${vitePort}/`)
    await waitForConciergeDeskReady(page)
    pass('Correct password logs member in and lands on the 找题面')

    // C4: user data isolation — member's current draft paper must not contain the
    // group the owner added. Member has not added anything yet, so a 404 (no
    // current draft paper exists at all) is itself a valid isolation result.
    const memberDraftBeforeAdd = await page.evaluate(async () => {
      const response = await fetch('/api/draft-papers/current')
      return { ok: response.ok, status: response.status, body: await response.json() }
    })
    if (memberDraftBeforeAdd.ok) {
      const hasOwnerGroup = memberDraftBeforeAdd.body.draftPaper.items.some((item) => item.groupId === OWNER_GROUP_ID)
      if (hasOwnerGroup) {
        fail("Member's draft paper must not contain the owner's group", JSON.stringify(memberDraftBeforeAdd))
      }
      if (memberDraftBeforeAdd.body.draftPaper.id === ownerDraftPaperId) {
        fail("Member's current draft paper must be a different record than the owner's", ownerDraftPaperId)
      }
    } else if (memberDraftBeforeAdd.status !== 404) {
      fail('Unexpected error fetching current draft paper for member', JSON.stringify(memberDraftBeforeAdd))
    }
    pass("Member's current draft paper is isolated from the owner's")

    // C4: member walks find -> detail -> add -> workbench with their own group.
    const memberCard = await searchAndOpenGroupCard(page, MEMBER_GROUP_TITLE, MEMBER_GROUP_ID)
    await openGroupDetailFromRow(page, memberCard)
    await page.locator('.detail-view').waitFor({ timeout: 10_000 })
    pass('Member opens 题组详情 from the card')

    // C4: owner-only panels must ALL be absent for the member.
    const ownerAdminMenuCount = await page.locator('.detail-view .peek-actions-menu').count()
    const editButtonCount = await page.getByRole('button', { name: '编辑' }).count()
    const deleteButtonCount = await page.getByRole('menuitem', { name: '删除' }).count()
    const answerCompareCount = await page.locator('.answer-compare-summary').count()
    const verifyListCount = await page.locator('.verify-list').count()
    const manageButtonCount = await page.getByRole('button', { name: /^管理$|^退出管理$/ }).count()
    const goneAway = {
      ownerAdminMenuCount,
      editButtonCount,
      deleteButtonCount,
      answerCompareCount,
      verifyListCount,
      manageButtonCount,
    }
    if (ownerAdminMenuCount !== 0 || editButtonCount !== 0 || deleteButtonCount !== 0 || answerCompareCount !== 0 || verifyListCount !== 0 || manageButtonCount !== 0) {
      fail('Member view must hide all owner-only gate elements', JSON.stringify(goneAway))
    }
    pass('Member detail view hides 编辑/删除/答案对比统计/verify-list/顶栏管理 (member-detail-gate holds)')

    const memberAddSaved = page.waitForResponse(
      (response) => response.url().includes('/api/draft-papers/current/items') && response.request().method() === 'POST',
      { timeout: 10_000 },
    )
    await page.getByRole('button', { name: '加入草稿卷' }).click()
    const memberAddResponse = await memberAddSaved
    if (!memberAddResponse.ok()) {
      fail('Member add-to-draft request should succeed', await memberAddResponse.text().catch(() => `HTTP ${memberAddResponse.status()}`))
    }
    await verifySearchLog({ accountType: 'teacher', query: MEMBER_GROUP_TITLE, groupId: MEMBER_GROUP_ID, username: MEMBER_USERNAME })
    pass('Member search, detail and add are in the search log without the account')
    await page.locator(DRAFT_CHIP).click()
    await page.waitForURL(/view=draft-paper/)
    await page.locator('.draft-workbench-shell').waitFor({ timeout: 10_000 })
    await waitForDraftGroup(page, MEMBER_GROUP_ID)
    if ((await draftOrder(page)).includes(OWNER_GROUP_ID)) {
      fail("Member's workbench outline must not contain the owner's group")
    }
    pass("Member walks find -> detail -> add -> workbench with full user-data isolation")
    await verifyPassageMenuSearchLog(page, { accountType: 'teacher', query: MEMBER_GROUP_TITLE, groupId: MEMBER_GROUP_ID })

    if (pageErrors.length > 0) {
      fail('No browser page errors expected in member flow', pageErrors.join('\n'))
    }
    pass('No page errors in member flow')
  } finally {
    await context.close()
  }
}

async function verifyActiveDraftRefreshAndMySpaceReturn(browser) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 920 } })
  const page = await context.newPage()
  const base = `http://127.0.0.1:${vitePort}`
  const summaryPath = base + '/api/draft-papers/current?summary=1'
  const mySpacePath = base + '/api/my-space'
  try {
    const login = await context.request.post(base + '/api/auth/login', {
      data: { username: OWNER_USERNAME, password: OWNER_PASSWORD },
    })
    if (!login.ok()) fail('Active-draft fixture user could not sign in')
    const { user } = await login.json()
    const inUserDatabase = change => {
      const db = new DatabaseSync(userDataDbPath)
      try {
        db.exec('PRAGMA busy_timeout = 4000')
        return change(db)
      } finally { db.close() }
    }
    const deselect = () => inUserDatabase(db => db.prepare('UPDATE draft_papers SET current_marker = 0 WHERE user_id = ?').run(user.id))
    const insertMissingGroup = (draftId, suffix) => inUserDatabase(db => db.prepare(`
      INSERT INTO draft_paper_items (id, draft_paper_id, group_id, order_index)
      VALUES (?, ?, ?, ?)
    `).run('summary-probe-item-' + suffix, draftId, 'summary-probe-missing-' + suffix, 10 + suffix))
    const getCurrent = async () => (await (await context.request.get(base + '/api/draft-papers/current?create=1')).json()).draftPaper
    const badge = number => page.locator(DRAFT_CHIP).getByText(`草稿卷（${number} 组）`, { exact: true })
    const waitSummary = () => page.waitForResponse(response => response.url() === summaryPath && response.ok())
    const assertSummary = async (response, expected) => {
      const { draftSummary } = await response.json()
      if (JSON.stringify(draftSummary) !== JSON.stringify(expected)) fail('Unexpected current draft summary', JSON.stringify(draftSummary))
    }
    deselect()
    let unavailable = true
    await page.route(base + '/api/question-groups', route => unavailable
      ? route.fulfill({ status: 503, json: { error: 'fixture corpus unavailable' } }) : route.continue())
    const initialSummary = waitSummary()
    await page.goto(base)
    await assertSummary(await initialSummary, null)
    await badge(0).waitFor()
    const first = await getCurrent()
    const add = await context.request.post(base + '/api/draft-papers/current/items', { data: { groupId: OWNER_GROUP_ID } })
    if (!add.ok()) fail('External add for active-draft refresh failed')
    insertMissingGroup(first.id, 1)
    unavailable = false
    const retrySummary = waitSummary()
    await page.locator('.concierge-data-error').getByRole('button', { name: '重试' }).click()
    await assertSummary(await retrySummary, { id: first.id, count: 2 })
    await visitAppRoute(page, HOME_DRAFT_CHIP_ROUTE)
    await badge(2).waitFor()
    pass('Active retry recovers from confirmed null with the actual count including an absent card')

    const openMySpace = () => page.evaluate(() => {
      history.pushState(null, '', '/?view=my-space&spaceSection=files')
      window.dispatchEvent(new PopStateEvent('popstate'))
    })
    const backFromMySpace = () => leaveMySpaceForBrowse(page)
    await openMySpace()
    await page.locator('.my-space-page').waitFor()
    insertMissingGroup(first.id, 2)
    const sameDraftSummary = waitSummary()
    await backFromMySpace()
    await assertSummary(await sameDraftSummary, { id: first.id, count: 3 })
    await visitAppRoute(page, HOME_DRAFT_CHIP_ROUTE)
    await badge(3).waitFor()
    pass('Returning from My Space reads same-draft count changes even when visible cards are unchanged')

    await openMySpace()
    await page.locator('.my-space-page').waitFor()
    deselect()
    const second = await getCurrent()
    insertMissingGroup(second.id, 3)
    const differentDraftSummary = waitSummary()
    await backFromMySpace()
    await assertSummary(await differentDraftSummary, { id: second.id, count: 1 })
    await visitAppRoute(page, HOME_DRAFT_CHIP_ROUTE)
    await badge(1).waitFor()
    await page.locator(DRAFT_CHIP).click()
    await page.waitForURL(url => url.searchParams.get('draftPaperId') === second.id)
    pass('Returning from My Space opens the newly confirmed draft when the previous summary named a different draft')

    const time = '2026-11-20T00:00:00Z'
    const artifacts = Array.from({ length: 75 }, (_, index) => ({
      id: 'scroll-fixture-' + index, title: '返回定位文件 ' + index, folderId: null, artifactType: 'student-paper',
      fileName: 'synthetic-scroll-fixture.pdf', fileUrl: '/unused.pdf', sourceDraftPaperId: first.id,
      sourceDraftTitle: '返回定位用草稿', sourceDraftStudentLabel: '', sourceDraftExists: true,
      pageCount: 1, generatedAt: time, createdAt: time, updatedAt: time,
    }))
    let holdList = false
    let heldList
    await page.route(mySpacePath, route => {
      if (holdList) {
        heldList = route
        return
      }
      return route.fulfill({ json: { folders: [], artifacts } })
    })
    try {
      await openMySpace()
      const deepLink = page.getByRole('button', { name: '打开原草稿' }).nth(64)
      await deepLink.scrollIntoViewIfNeeded()
      await deepLink.click()
      await page.waitForURL(url => url.searchParams.get('view') === 'draft-paper' && url.searchParams.get('draftPaperId') === first.id)
      // 换页走过渡（BUB-499）：地址先换，旧页（个人空间）留到草稿卷能画为止；等草稿卷真换上再点它的返回键。
      await page.locator('.draft-workbench-layout').waitFor()
      const originalTop = await page.evaluate(() => history.state.draftReturnOrigin.top)
      if (originalTop < 2000) fail('My Space artifact did not exercise a deep scroll', String(originalTop))
      await page.evaluate(() => { document.documentElement.style.overflowAnchor = 'auto' })
      holdList = true
      await page.locator('header.topbar .topbar-back').click()
      await page.locator('.my-space-list-skeleton').waitFor()
      if (!heldList) fail('My Space return did not dispatch the held list request')
      const listReceived = page.waitForResponse(response => response.url() === mySpacePath)
      await heldList.fulfill({ json: { folders: [], artifacts } })
      heldList = undefined
      await listReceived
      if (!(await page.locator('.my-space-list-skeleton').isVisible())) fail('Fixture must deliver its response before the mounted skeleton expires')
      await page.waitForFunction(top => window.scrollY === top
        && document.documentElement.style.overflowAnchor === 'auto', originalTop)
      pass('My Space restores the deep artifact position only after the visible file list mounts')
    } finally {
      if (heldList) await heldList.abort()
    }
  } finally {
    await context.close()
  }
}

async function verifyBatchWriteBoundary(browser, mode) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 920 } })
  const base = `http://127.0.0.1:${vitePort}`
  const firstTab = await context.newPage()
  const secondTab = await context.newPage()
  firstTab.setDefaultTimeout(12_000)
  const addPath = `${base}/api/draft-papers/current/items`
  const writes = []
  let held
  try {
    const login = await context.request.post(base + '/api/auth/login', {
      data: { username: OWNER_USERNAME, password: OWNER_PASSWORD },
    })
    if (!login.ok()) fail('Batch fixture cannot sign in the first user', String(login.status()))
    const ownerDraft = (await (await context.request.get(base + '/api/draft-papers/current')).json()).draftPaper
    for (const item of ownerDraft.items) {
      const removed = await context.request.delete(base + `/api/draft-papers/${ownerDraft.id}/items/${item.id}`)
      if (!removed.ok()) fail('Batch fixture cannot empty existing draft', String(removed.status()))
    }
    await secondTab.goto(base)
    const mixed = mode === 'mixed'
    const unknown = mixed || mode === 'unknown'
    const groupIds = mixed ? [MEMBER_GROUP_ID, OWNER_GROUP_ID, RETRY_GROUP_ID] : [MEMBER_GROUP_ID, OWNER_GROUP_ID]
    await firstTab.route('**/api/similar-questions', route => route.fulfill({ json: {
      seedProfile: { groupType: 'reading' },
      results: groupIds.map(groupId => ({ groupId, title: groupId, sourceLabel: '测试卷', reasons: [], matchedQuestionIds: [] })),
      poolStats: { totalInPool: groupIds.length, returned: groupIds.length },
    } }))
    const firstWriteHeld = Promise.withResolvers()
    const currentDraftGate = Promise.withResolvers()
    const legacyVerificationReads = []
    let currentDraftRequests = 0
    let batchStarted = false
    if (unknown) {
      firstTab.on('request', request => {
        if (batchStarted && [base + '/api/draft-papers/current?summary=1', base + '/api/question-groups'].includes(request.url())) {
          legacyVerificationReads.push(request.url())
        }
      })
      await firstTab.route(base + '/api/draft-papers/current', async route => {
        if (!batchStarted) return route.continue()
        currentDraftRequests += 1
        if (currentDraftRequests === 1) {
          return route.fulfill({ status: 503, json: { error: 'fixture first current draft read unavailable' } })
        }
        if (currentDraftRequests !== 2) return route.continue()
        held = { route, snapshot: await route.fetch() }
        currentDraftGate.resolve()
      })
    }
    await firstTab.route(addPath, async route => {
      writes.push(route.request().postDataJSON().groupId)
      if (unknown) {
        if (mixed && writes.length === 3) return route.fulfill({ status: 400, json: { error: 'fixture definite reject' } })
        if (writes.length !== 2) return route.continue()
        const snapshot = await route.fetch()
        if (!snapshot.ok()) fail('The UNKNOWN fixture must commit', String(snapshot.status()))
        firstWriteHeld.resolve()
        return route.fulfill({ status: 502, json: { error: 'fixture second add acknowledgement lost' } })
      }
      if (writes.length !== 1) return route.continue()
      const snapshot = await route.fetch()
      if (!snapshot.ok()) fail('First batch write must commit in the old account', String(snapshot.status()))
      held = { route, snapshot }
      firstWriteHeld.resolve()
    })
    await firstTab.goto(base + '/?view=paper-browse&paperId=paper-2026-i&focusGroupId=group-2026-i-reading-a&questionId=q-2026-i-021&lecture=1&similar=1')
    const choices = firstTab.locator('.similar-rcard input[type=checkbox]')
    await choices.nth(0).check()
    await choices.nth(1).check()
    if (mixed) await choices.nth(2).check()
    batchStarted = true
    let timeout
    try {
      await Promise.all([
        firstTab.locator('.similar-rail-foot').getByRole('button', { name: '加入草稿卷' }).click(),
        Promise.race([firstWriteHeld.promise, new Promise((_, reject) => {
          timeout = setTimeout(() => reject(new Error('First batch add was not dispatched')), 15_000)
        })]),
      ])
    } finally {
      clearTimeout(timeout)
    }
    if (unknown) {
      await firstTab.getByText(mixed ? /已加入 1 篇，1 篇没加入，1 篇待核实/ : /已加入 1 篇，1 篇待核实/).waitFor()
      await firstTab.locator(DRAFT_CHIP).getByText('草稿卷（1 组）', { exact: true }).waitFor()
      let timer
      try {
        await Promise.race([currentDraftGate.promise, new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error('The second current-draft GET was not dispatched')), 12_000)
        })])
      } finally {
        clearTimeout(timer)
      }
      if (!held.snapshot.ok()) fail('The held current-draft reconciliation must succeed')
      const { draftPaper: confirmedBatch } = await held.snapshot.json()
      if (confirmedBatch.id !== ownerDraft.id
        || JSON.stringify(confirmedBatch.items.map(item => item.groupId).sort()) !== JSON.stringify(groupIds.slice(0, 2).sort())) {
        fail('The held current draft must verify both persisted groups after the lost acknowledgement')
      }
      await held.route.fulfill({ response: held.snapshot })
      held = undefined
      await firstTab.locator(DRAFT_CHIP).getByText('草稿卷（2 组）', { exact: true }).waitFor()
      if (writes.length !== groupIds.length || currentDraftRequests !== 2 || legacyVerificationReads.length
        || await firstTab.getByRole('button', { name: '撤回', exact: true }).count()) {
        fail('UNKNOWN batch must retain G1 and perform only one POST per group with no undo',
          JSON.stringify({ writes, currentDraftRequests, legacyVerificationReads }))
      }
      if (mixed) {
        await firstTab.locator('.similar-toast').getByRole('button', { name: '重试' }).click({ clickCount: 2 })
        await firstTab.locator(DRAFT_CHIP).getByText('草稿卷（3 组）', { exact: true }).waitFor()
        if (JSON.stringify(writes) !== JSON.stringify([...groupIds, RETRY_GROUP_ID])) {
          fail('Mixed retry must dispatch only the definitely failed G3, once', JSON.stringify(writes))
        }
        pass('Real mixed-batch retry submits only the definite failure, never success or UNKNOWN')
      } else {
        pass('Batch UNKNOWN keeps its first confirmed group and the latest current-draft read verifies the second without replay')
      }
      return
    }
    await firstTab.evaluate(() => { window.__batchRailBeforeAccountChange = document.querySelector('.similar-rail-foot') })
    await secondTab.evaluate(async ({ username, password }) => {
      const { login, logout } = await import('/src/auth/session.ts')
      await logout()
      await login(username, password)
    }, { username: MEMBER_USERNAME, password: MEMBER_PASSWORD })
    await firstTab.waitForFunction(async username => {
      const result = await fetch('/api/auth/me')
      return (await result.json()).user?.username === username && window.__batchRailBeforeAccountChange?.isConnected === false
    }, MEMBER_USERNAME, { timeout: 15_000 })
    const delivered = firstTab.waitForResponse(response => response.url() === addPath)
    await held.route.fulfill({ response: held.snapshot })
    held = undefined
    await delivered
    await firstTab.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    if (writes.length !== 1) fail('The retired account dispatched another batch add', JSON.stringify(writes))
    const memberDraft = (await (await context.request.get(base + '/api/draft-papers/current')).json()).draftPaper
    if (!memberDraft || memberDraft.items.some(item => item.groupId === OWNER_GROUP_ID)) {
      fail('The old batch must leave the newly signed-in account’s draft unchanged', JSON.stringify(memberDraft))
    }
    pass('Cross-tab account switch retires a real in-flight batch and never dispatches its remaining group')
  } catch (error) {
    console.error('Cross-tab fixture:', JSON.stringify({
      url: firstTab.url(),
      writes,
      panel: await firstTab.locator('.similar-rcard-list,.similar-rail-error,.similar-rail-foot').allTextContents(),
    }))
    throw error
  } finally {
    if (held) await held.route.fulfill({ response: held.snapshot }).catch(() => {})
    await context.close()
  }
}

async function verifyCurrentDraftReadAndReceiptBoundaries(browser) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 920 } })
  const page = await context.newPage()
  page.setDefaultTimeout(12_000)
  const base = `http://127.0.0.1:${vitePort}`
  const currentUrl = base + '/api/draft-papers/current'
  const summaryUrl = currentUrl + '?summary=1'
  const groupsUrl = base + '/api/question-groups'
  const detailUrl = `/?view=detail&groupId=${OWNER_GROUP_ID}`
  const browseUrl = `/?view=paper-browse&paperId=paper-2026-i&focusGroupId=${OWNER_GROUP_ID}`
  const badge = page.getByRole('button', { name: /^草稿卷(?:（|$)/ }).last()
  const dock = page.locator('.paper-browse-group-dock')
  const dockAdd = dock.getByRole('button', { name: '加入草稿卷', exact: true })
  const dockUndo = dock.getByRole('button', { name: '撤回', exact: true })
  const dockOpen = dock.getByRole('link', { name: '已加入，打开草稿卷' })
  // BUB-522：≥1440 目录收在「目录」键后面（弹出，选了就收起），先点开再选；选完再打开核一下当前项。
  const tocTrigger = page.locator('.paper-browse-toc-trigger')
  const openToc = async () => {
    if (await tocTrigger.count() && await tocTrigger.getAttribute('aria-expanded') !== 'true') await tocTrigger.click()
  }
  const switchGroup = async groupId => {
    const target = page.locator(`[data-paper-browse-rail-anchor="${groupId}"]`)
    await openToc()
    await target.click()
    await openToc()
    await target.waitFor()
    await page.waitForFunction(selector => document.querySelector(selector)?.getAttribute('aria-current') === 'true',
      `[data-paper-browse-rail-anchor="${groupId}"]`)
    if (await tocTrigger.count()) await tocTrigger.click()
  }
  const activeDraft = async () => (await (await context.request.get(currentUrl + '?create=1')).json()).draftPaper
  const readSummary = async () => (await (await context.request.get(summaryUrl)).json()).draftSummary
  const add = async groupId => {
    const response = await context.request.post(currentUrl + '/items', { data: { groupId } })
    if (!response.ok()) fail('External fixture add did not complete', String(response.status()))
    return (await response.json()).draftPaper
  }
  const clickDockAdd = async () => {
    const saved = page.waitForResponse(response => response.url() === currentUrl + '/items' && response.request().method() === 'POST')
    await dockAdd.click()
    const response = await saved
    if (!response.ok()) fail('Visible button add did not complete', String(response.status()))
    return (await response.json()).draftPaper
  }
  try {
    const login = await context.request.post(base + '/api/auth/login', { data: { username: OWNER_USERNAME, password: OWNER_PASSWORD } })
    if (!login.ok()) fail('The review fixture could not sign in')
    const { user } = await login.json()
    const setCurrent = (draftId = null) => {
      const db = new DatabaseSync(userDataDbPath)
      try {
        db.exec('PRAGMA busy_timeout = 4000')
        db.prepare('UPDATE draft_papers SET current_marker = 0 WHERE user_id = ?').run(user.id)
        if (draftId) db.prepare('UPDATE draft_papers SET current_marker = 1 WHERE id = ? AND user_id = ?').run(draftId, user.id)
      } finally { db.close() }
    }
    setCurrent()
    await page.goto(base + browseUrl)
    await dockAdd.waitFor()
    const d1 = await clickDockAdd()
    await dockUndo.waitFor()
    const trackedButton = await dockOpen.locator('xpath=ancestor::*[@data-draft-add][1]').elementHandle()
    if (!trackedButton) fail('Could not track the existing group button')
    let deletes = 0
    page.on('request', request => {
      if (request.method() === 'DELETE' && request.url().includes('/api/draft-papers/')) deletes += 1
    })

    setCurrent()
    const d2 = await add(OWNER_GROUP_ID)
    await switchGroup(MEMBER_GROUP_ID)
    const d2Receipt = await clickDockAdd()
    if (d2Receipt.id !== d2.id) fail('New write must confirm D2')
    await switchGroup(OWNER_GROUP_ID)
    await dockOpen.waitFor()
    if (!(await trackedButton.evaluate(node => node.isConnected)) || await dockUndo.count()
      || !(await dockOpen.getAttribute('href'))?.includes(d2.id)) {
      fail('Mounted D1 button leaked its obsolete undo or target after confirmation of D2')
    }
    const [openedD2] = await Promise.all([
      context.waitForEvent('page', { timeout: 12_000 }),
      dockOpen.click({ button: 'middle' }),
    ])
    await openedD2.waitForURL(url => url.searchParams.get('view') === 'draft-paper' && url.searchParams.get('draftPaperId') === d2.id)
    await openedD2.close()
    setCurrent(d1.id)
    await switchGroup(RETRY_GROUP_ID)
    const d1Receipt = await clickDockAdd()
    if (d1Receipt.id !== d1.id) fail('New write must confirm D1 again')
    await switchGroup(OWNER_GROUP_ID)
    if (await dockUndo.count() || !(await dockOpen.getAttribute('href'))?.includes(d1.id) || deletes) {
      fail('D1→D2→D1 must not resurrect stale undo')
    }
    const storedD1 = (await (await context.request.get(base + `/api/draft-papers/${d1.id}`)).json()).draftPaper
    if (!storedD1.items.some(item => item.id === d1.items[0].id)) fail('The original D1 row should remain intact')
    pass('The same mounted add button keeps valid first-add undo, then retires it across D1→D2→D1')

    // The real aggregate still carries D1 member cards. With only its summary
    // unavailable, the first load must not infer either a draft ID or zero.
    const unavailableSummary = route => route.fulfill({ status: 503, json: { error: 'fixture summary unavailable' } })
    const openUrl = base + '/api/paper-browse/open?paperId=paper-2026-i'
    const firstLoadReads = []
    const recordFirstLoad = request => {
      if ([openUrl, summaryUrl, currentUrl, groupsUrl].includes(request.url())) firstLoadReads.push(request.url())
    }
    const omitOpenSummary = async route => {
      const response = await route.fetch()
      if (!response.ok()) fail('Fixture requires the real PaperBrowse aggregate', String(response.status()))
      const contentType = response.headers()['content-type']
      const form = contentType.startsWith('multipart/form-data')
        ? await new Response(await response.body(), { headers: { 'Content-Type': contentType } }).formData()
        : null
      const payload = form ? JSON.parse(form.get('meta')) : await response.json()
      if (payload.draftSummary?.id !== d1.id || payload.draftSummary.count !== d1Receipt.items.length
        || !payload.groupCards.some(card => card.id === OWNER_GROUP_ID && card.currentDraftPaperId === d1.id
          && card.draftPaperButtonState === 'in_current_draft')) {
        fail('The aggregate must carry the real D1 summary and member evidence')
      }
      delete payload.draftSummary
      if (!form) return route.fulfill({ json: payload })
      form.set('meta', JSON.stringify(payload))
      const body = new Response(form)
      return route.fulfill({ contentType: body.headers.get('content-type'), body: Buffer.from(await body.arrayBuffer()) })
    }
    await page.route(openUrl, omitOpenSummary)
    page.on('request', recordFirstLoad)
    const firstOpen = page.waitForResponse(response => response.url() === openUrl && response.ok())
    await page.goto(base + browseUrl)
    await firstOpen
    await page.locator('.paper-browse-content').waitFor()
    await badge.waitFor()
    await drainView(page)
    if (JSON.stringify(firstLoadReads) !== JSON.stringify([openUrl])) {
      fail('The first load must use one bound aggregate without fallback draft or corpus reads', JSON.stringify(firstLoadReads))
    }
    if (await badge.getAttribute('aria-label') !== '草稿卷' || !(await badge.isDisabled()) || await dockOpen.count()) {
      fail('Only an authorized summary may establish first draft count or membership')
    }
    page.off('request', recordFirstLoad)
    await page.unroute(openUrl, omitOpenSummary)
    pass('First load with summary unavailable keeps the PaperBrowse badge unknown, disabled and without member links')

    await page.goto(base + detailUrl)
    const detail = page.locator('.detail-view')
    const ownerLink = detail.getByRole('link', { name: '已加入，打开草稿卷' })
    await ownerLink.waitFor()
    setCurrent(d2.id)
    const failCards = route => route.fulfill({ status: 503, json: { error: 'fixture cards unavailable' } })
    await page.route(groupsUrl, failCards)
    await visitAppRoute(page, '/?view=my-space&spaceSection=files')
    await leaveMySpaceForBrowse(page)
    const d2Summary = await readSummary()
    await visitAppRoute(page, HOME_DRAFT_CHIP_ROUTE)
    await page.locator(DRAFT_CHIP).getByText(`草稿卷（${d2Summary.count} 组）`, { exact: true }).waitFor()
    await visitAppRoute(page, detailUrl)
    await detail.getByRole('button', { name: '加入草稿卷' }).waitFor()
    if (await ownerLink.count()) fail('Failed cards must not retain the old D1 member link after D2 confirmation')
    await page.locator(DRAFT_CHIP).click()
    await page.waitForURL(url => url.searchParams.get('draftPaperId') === d2.id)
    pass('D2 summary disarms old D1 links on cards failure while keeping the public detail')
    await page.unroute(groupsUrl, failCards)

    // D2 currently has owner and member. Keep a known unadded RETRY group
    // visible, then add it from another session during an explicit verify.
    await page.goto(base + `/?view=detail&groupId=${RETRY_GROUP_ID}`)
    await detail.getByRole('button', { name: '加入草稿卷' }).waitFor()
    await page.locator(DRAFT_CHIP).getByText('草稿卷（2 组）', { exact: true }).waitFor()
    await add(RETRY_GROUP_ID)
    let denied = 0
    const rejectVerification = route => {
      denied += 1
      return unavailableSummary(route)
    }
    await page.route(summaryUrl, rejectVerification)
    await visitAppRoute(page, '/?view=my-space&spaceSection=files')
    await leaveMySpaceForBrowse(page)
    const deadline = Date.now() + 10_000
    while (denied < 2 && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 25))
    await visitAppRoute(page, `/?view=detail&groupId=${RETRY_GROUP_ID}`)
    await detail.getByRole('button', { name: '加入草稿卷' }).waitFor()
    if (denied !== 2 || await ownerLink.count() || !(await page.locator(DRAFT_CHIP).getByText('草稿卷（2 组）', { exact: true }).isVisible())) {
      fail('Same-ID cards must not promote a new member when both summaries fail', String(denied))
    }
    pass('Same-ID cards cannot promote new membership when both verification summaries fail')
  } finally {
    await context.close()
  }
}

async function verifyQueuedUndoDraftIdentity(browser, mode) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 920 } })
  const page = await context.newPage()
  page.setDefaultTimeout(12_000)
  const pageErrors = []
  page.on('pageerror', error => pageErrors.push(String(error)))
  const base = `http://127.0.0.1:${vitePort}`
  const addUrl = base + '/api/draft-papers/current/items'
  const groupsUrl = base + '/api/question-groups'
  const dock = page.locator('.paper-browse-group-dock')
  const groupIds = [MEMBER_GROUP_ID, RETRY_GROUP_ID]
  const batchWrites = []
  const deletes = []
  const corpusReads = []
  const firstRelease = Promise.withResolvers()
  const secondRelease = Promise.withResolvers()
  try {
    const user = await signInDraftFixture(context, base)
    setFixtureCurrent(user.id)
    const d2 = mode === 'stable' ? null : await writeFixtureAdd(context.request, base, OWNER_GROUP_ID)
    setFixtureCurrent(user.id)
    await page.route('**/api/similar-questions', route => route.fulfill({ json: {
      seedProfile: { groupType: 'reading' },
      results: groupIds.map(groupId => ({ groupId, title: groupId, sourceLabel: '测试卷', reasons: [], matchedQuestionIds: [] })),
      poolStats: { totalInPool: groupIds.length, returned: groupIds.length },
    } }))
    await page.goto(base + `/?view=paper-browse&paperId=paper-2026-i&focusGroupId=${OWNER_GROUP_ID}&questionId=q-2026-i-021&lecture=1&similar=1`)
    const lecture = dock.locator('.paper-browse-group-dock-slot:not([hidden]) .paper-browse-group-dock-lecture')
    const choices = page.locator('.similar-rcard input[type=checkbox]')
    await choices.nth(1).waitFor()
    await page.keyboard.press('Escape')
    const d1 = await clickFixtureAdd(page, base, dock.getByRole('button', { name: '加入草稿卷', exact: true }))
    const undo = dock.getByRole('button', { name: '撤回', exact: true })
    await undo.waitFor()
    const originalItem = d1.items.find(item => item.groupId === OWNER_GROUP_ID)
    if (!originalItem || d1.id === d2?.id) fail('Queued undo fixture needs a distinct D1 item')
    await lecture.click()
    await page.waitForFunction(() => new URL(location.href).searchParams.get('lecture') === '1')
    await drainView(page)
    const reopenedQuery = new URL(page.url()).searchParams
    if (reopenedQuery.has('questionId') || reopenedQuery.has('similar') || await choices.count()
      || await page.locator('.ps-question--active').count()) {
      fail('Reopening the lecture must not replay the retired question or similar deep link')
    }
    const question = page.locator('[data-paper-question-id="q-2026-i-021"] .ps-question-stem-button')
    await question.scrollIntoViewIfNeeded()
    await drainView(page)
    await question.press('Enter')
    await page.getByRole('button', { name: '配相似', exact: true }).click()
    await choices.nth(0).check()
    await choices.nth(1).check()

    await page.route(addUrl, async route => {
      const groupId = route.request().postDataJSON().groupId
      batchWrites.push(groupId)
      if (groupId === MEMBER_GROUP_ID) {
        const response = await route.fetch()
        await firstRelease.promise
        await route.fulfill({ response }).catch(() => {})
      } else {
        await secondRelease.promise
        await route.continue().catch(() => {})
      }
    })
    page.on('request', request => {
      if (request.method() === 'DELETE' && request.url().startsWith(base + '/api/draft-papers/')) deletes.push(request.url())
      if (request.url() === groupsUrl) corpusReads.push(request.url())
    })
    if (d2) setFixtureCurrent(user.id, d2.id)
    const batchButton = page.locator('.similar-rail-foot').getByRole('button', { name: '加入草稿卷' })
    const batchFirst = page.waitForRequest(request => request.url() === addUrl)
    await batchButton.click()
    await batchFirst
    await page.keyboard.press('Escape')
    // 2026-12-28 GitHub 上红过一次（BUB-739），本机几百次没再现：等不到时把当时的页面写进日志。
    await undo.click().catch(async error => {
      const scene = await page.evaluate(() => {
        const dock = document.querySelector('.paper-browse-group-dock')
        return {
          search: location.search, scrollY: Math.round(scrollY), focus: document.activeElement?.outerHTML.slice(0, 160),
          panel: document.querySelector('.paper-browse-lecture-panel')?.outerHTML.slice(0, 160),
          dock: dock && { hidden: dock.hidden, inert: dock.inert, text: dock.innerText },
          undoSlots: [...document.querySelectorAll('.paper-browse-group-dock-slot')].flatMap((slot, index) =>
            slot.querySelector('.eqb-draft-add-undo') ? [{ index, hidden: slot.hidden }] : []),
          body: dock ? undefined : document.body.innerText.slice(0, 300),
        }
      })
      fail(`Queued undo is not reachable after closing the lecture (${mode}): ${error.message.split('\n')[0]}`, JSON.stringify({ ...scene, pageErrors }))
    })
    await dock.locator('[data-draft-add="undoing"]:visible').waitFor()
    if (deletes.length) fail('Undo must be queued while the first batch response is held', JSON.stringify(deletes))

    const batchSecond = page.waitForRequest(request => request.url() === addUrl
      && request.postDataJSON().groupId === RETRY_GROUP_ID)
    firstRelease.resolve()
    await batchSecond
    await page.locator(DRAFT_CHIP).getByText('草稿卷（2 组）', { exact: true }).waitFor()
    await waitForDraftHref(page, dock, d2?.id ?? d1.id)
    if (mode !== 'stable') await lecture.focus()
    if (mode === 'return') setFixtureCurrent(user.id, d1.id)
    const batchReceipt = page.waitForResponse(response => response.url() === addUrl
      && response.request().method() === 'POST' && response.request().postDataJSON().groupId === RETRY_GROUP_ID)
    secondRelease.resolve()
    const receipt = await batchReceipt
    if (!receipt.ok()) fail('The second add must return its authoritative draft', String(receipt.status()))
    const { draftPaper: finalBatchDraft } = await receipt.json()
    if (finalBatchDraft.id !== (mode === 'switch' ? d2.id : d1.id)
      || !finalBatchDraft.items.some(item => item.groupId === RETRY_GROUP_ID)) {
      fail('The second add must confirm the intended active draft and group', JSON.stringify({ mode, draftId: finalBatchDraft.id }))
    }
    if (mode === 'stable') {
      await dock.getByRole('button', { name: '加入草稿卷', exact: true }).waitFor()
    } else {
      await waitForDraftHref(page, dock, mode === 'return' ? d1.id : d2.id)
    }
    await drainView(page)
    const storedResponse = await context.request.get(base + `/api/draft-papers/${d1.id}`)
    const { draftPaper: stored } = await storedResponse.json()
    const hasOriginal = stored.items.some(item => item.id === originalItem.id)
    const expectedGroups = mode === 'stable' ? groupIds
      : mode === 'return' ? [OWNER_GROUP_ID, RETRY_GROUP_ID] : [OWNER_GROUP_ID]
    const expectedDeletes = mode === 'stable' ? [base + `/api/draft-papers/${d1.id}/items/${originalItem.id}`] : []
    if (JSON.stringify(batchWrites) !== JSON.stringify(groupIds)
      || JSON.stringify(deletes) !== JSON.stringify(expectedDeletes)
      || corpusReads.length
      || hasOriginal !== (mode !== 'stable')
      || JSON.stringify(stored.items.map(item => item.groupId).sort()) !== JSON.stringify(expectedGroups.toSorted())
      || await dock.locator('.eqb-draft-add-error').count()
      || (mode !== 'stable' && !await lecture.evaluate(button => button === document.activeElement))) {
      fail(`Unexpected queued undo result for ${mode}`, JSON.stringify({ batchWrites, deletes, corpusReads, items: stored.items }))
    }
    pass(`Queued real undo follows draft identity at dispatch (${mode})`)
  } finally {
    await context.close()
    firstRelease.resolve()
    secondRelease.resolve()
  }
}

async function verifySearchUsesCurrentDraftCards(browser) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 920 } })
  const page = await context.newPage()
  page.setDefaultTimeout(12_000)
  const base = `http://127.0.0.1:${vitePort}`
  const groupsUrl = base + '/api/question-groups'
  const row = page.locator(`.concierge-results [data-group-id="${OWNER_GROUP_ID}"]`)
  const readingFilter = page.getByRole('button', { name: '阅读理解 1', exact: true })
  const filterToggle = page.getByRole('button', { name: /^筛选(?: · \d+)?$/ })
  try {
    const user = await signInDraftFixture(context, base)
    setFixtureCurrent(user.id)
    const d2 = await writeFixtureAdd(context.request, base, OWNER_GROUP_ID)
    setFixtureCurrent(user.id)
    const d1 = await writeFixtureAdd(context.request, base, OWNER_GROUP_ID)
    const cards = await context.request.get(groupsUrl)
    const { questionGroups } = await cards.json()
    const originalCard = questionGroups.find(group => group.id === OWNER_GROUP_ID)
    if (!originalCard || originalCard.currentDraftPaperId !== d1.id) fail('Search fixture requires a D1 member card')

    await page.goto(base)
    await page.locator('[data-home-section="continue"] a[href*="draftPaperId='+d1.id+'"]').waitFor()
    await page.getByRole('textbox', { name: '自然语言搜索' }).fill(OWNER_GROUP_TITLE)
    await page.getByRole('button', { name: '搜索', exact: true }).click()
    await waitForDraftHref(page, row, d1.id)
    await filterToggle.click()
    await readingFilter.click()
    await waitForDraftHref(page, row, d1.id)
    const originalTitle = await row.locator('.concierge-passage-origin > span, .concierge-group-row-title').first().textContent()

    // 自己选的看法不能被刷新草稿、离开再回来冲掉（2026-12-23 审查发现：原来跟着卡片一更新就回到默认）。
    const viewToggle = page.locator('.concierge-results-view')
    const autoLabel = await viewToggle.textContent()
    await viewToggle.click()
    await page.waitForFunction(label => document.querySelector('.concierge-results-view')?.textContent !== label, autoLabel)
    setFixtureCurrent(user.id, d2.id)
    await refreshFromMySpace(page, base)
    await viewToggle.waitFor()
    if (await viewToggle.textContent() === autoLabel) fail('A refreshed draft must not reset the chosen results view')
    await viewToggle.click()
    const appliedFilter = page.getByRole('button', { name: /题型：阅读理解，移除这个筛选/ })
    await appliedFilter.waitFor()
    let link = await waitForDraftHref(page, row, d2.id)
    await row.hover()
    await openDraftHrefInNewTab(context, link, d2.id)
    await appliedFilter.click()
    await waitForDraftHref(page, row, d2.id)
    await filterToggle.click()
    await readingFilter.click()
    link = await waitForDraftHref(page, row, d2.id)
    await row.hover()
    await openDraftHrefInNewTab(context, link, d2.id)
    pass('Search filter toggles keep the current member href before and after a draft switch')

    const itemId = d2.items.find(item => item.groupId === OWNER_GROUP_ID).id
    const removed = await context.request.delete(base + `/api/draft-papers/${d2.id}/items/${itemId}`)
    if (!removed.ok()) fail('Search fixture could not remove the D2 row', String(removed.status()))
    const nextYear = originalCard.year + 1
    let omitGroup = false
    await page.route(groupsUrl, async route => {
      const response = await route.fetch()
      if (!response.ok()) return route.fulfill({ response })
      const data = await response.json()
      const questionGroups = data.questionGroups.flatMap(group => {
        if (group.id !== OWNER_GROUP_ID) return [group]
        return omitGroup ? [] : [{ ...group, year: nextYear }]
      })
      return route.fulfill({ json: { ...data, questionGroups } })
    })
    await refreshFromMySpace(page, base)
    const currentAdd = row.getByRole('button', { name: '加入草稿卷', exact: true })
    await row.hover()
    await currentAdd.waitFor()
    if (await currentAdd.isDisabled() || await row.getByRole('link', { name: '已加入，打开草稿卷' }).count()) {
      fail('A current nonmember card should remain printable without a stale draft link')
    }
    await page.getByRole('button', { name: /题型：阅读理解，移除这个筛选/ }).click()
    await filterToggle.click()
    const currentYear = page.getByRole('button', { name: `${nextYear} 1`, exact: true })
    await currentYear.click()
    await row.hover()
    await currentAdd.waitFor()
    if (await row.getByRole('link', { name: '已加入，打开草稿卷' }).count()) fail('Current-year filter restored a stale draft link')
    await currentYear.click()

    omitGroup = true
    await refreshFromMySpace(page, base)
    const unavailable = row.getByRole('button', { name: '暂不可组卷' })
    const assertMissing = async () => {
      await row.hover()
      await unavailable.waitFor()
      if (!(await unavailable.isDisabled()) || await row.locator('.concierge-passage-origin > span, .concierge-group-row-title').first().textContent() !== originalTitle
        || await row.getByRole('link', { name: '已加入，打开草稿卷' }).count()
        || await row.getByRole('button', { name: '撤回', exact: true }).count()) {
        fail('A missing current card must keep search text and retire draft actions')
      }
    }
    await assertMissing()
    await filterToggle.click()
    await readingFilter.click()
    await assertMissing()
    pass('Search chips follow current card fields and a missing card keeps public text without draft actions')
  } finally {
    await context.close()
  }
}

async function verifyIsolatedDetailDraftEvidence(browser, scenario) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 920 } })
  const page = await context.newPage()
  page.setDefaultTimeout(12_000)
  const base = `http://127.0.0.1:${vitePort}`
  const groupsUrl = base + '/api/question-groups'
  const currentUrl = base + '/api/draft-papers/current'
  const summaryUrl = currentUrl + '?summary=1'
  const paperId = 'paper-2026-i'
  const passageBlockId = 'para-2026-i-reading-a-1'
  const consumptionUrl = base + `/api/paper-canonical/consumption?paperId=${paperId}`
  const detail = page.locator('.detail-view')
  const draftControlSelector = '.detail-view .peek-add[data-draft-add]'
  const draftControl = page.locator(draftControlSelector)
  const add = draftControl.getByRole('button', { name: '加入草稿卷', exact: true })
  const undo = draftControl.getByRole('button', { name: '撤回', exact: true })
  const memberLink = draftControl.getByRole('link', { name: '已加入，打开草稿卷' })
  const unavailable = draftControl.getByRole('button', { name: '暂不可组卷', exact: true })
  const triggerIds = [MEMBER_GROUP_ID, RETRY_GROUP_ID]
  const printReason = '测试夹具：当前公开卡不可组卷'
  const cardsRelease = Promise.withResolvers()
  const posts = []
  const completedRounds = []
  let verification
  let detailReads = 0
  let original
  let monitor
  try {
    const user = await signInDraftFixture(context, base)
    setFixtureCurrent(user.id)
    page.on('request', request => {
      if (request.method() === 'POST' && request.url() === currentUrl + '/items') posts.push(request.postDataJSON().groupId)
      if (request.url() === groupsUrl + '/' + OWNER_GROUP_ID) detailReads += 1
      if (verification && request.method() === 'GET') {
        if (request.url() === currentUrl) verification.reads += 1
        if ([summaryUrl, groupsUrl].includes(request.url())) verification.fallback.push(request.url())
      }
    })
    // The fixture's source-capture publication is readable by the consumer,
    // but its detail response lacks the catalog binding and analysis link.
    // Supply the binding only. The real consumer must provide the passage.
    await page.route(groupsUrl + '/' + OWNER_GROUP_ID, async route => {
      const response = await route.fetch()
      if (!response.ok()) return route.fulfill({ response })
      const data = await response.json()
      const questionGroup = { ...data.questionGroup,
        canonicalPaperId: paperId,
        paperUnavailableReason: null,
        paperSurfaceHref: data.questionGroup.paperSurfaceHref
          || `/?view=paper-browse&paperId=${paperId}&focusGroupId=${OWNER_GROUP_ID}` }
      return route.fulfill({ json: { ...data, questionGroup } })
    })
    const similarCorpus = await context.request.get(groupsUrl)
    if (!similarCorpus.ok()) fail('Expected real fixture cards for similar results')
    const { questionGroups: fixtureCards } = await similarCorpus.json()
    const similarCards = fixtureCards.filter(card => triggerIds.includes(card.id))
    if (similarCards.length !== triggerIds.length || similarCards.some(card => !card.canAddToDraftPaper)) {
      fail('The similar fixture requires the two eligible real cards')
    }
    await page.route('**/api/similar-passages', route => route.fulfill({ json: {
      seedProfile: { groupType: 'reading' },
      results: triggerIds.map(groupId => ({ groupId, title: groupId, sourceLabel: '测试卷', reasons: [] })),
      groupCards: similarCards,
      poolStats: { totalInPool: triggerIds.length, returned: triggerIds.length },
    } }))
    await page.route(currentUrl + '/items', route => {
      if (route.request().postDataJSON().groupId !== verification?.groupId) return route.continue()
      return route.fulfill({ status: 502, json: { error: 'fixture similar add unconfirmed' } })
    })
    await page.route(currentUrl, async route => {
      const round = verification
      if (!round) return route.continue()
      const response = round.available ? await route.fetch() : null
      await round.release.promise
      if (page.isClosed()) return
      if (response) return route.fulfill({ response })
      return route.fulfill({ status: 503, json: { error: 'fixture current draft unavailable' } })
    })
    await page.route(groupsUrl, async route => {
      await cardsRelease.promise
      if (page.isClosed()) return
      const response = await route.fetch()
      if (!response.ok()) return route.fulfill({ response })
      const data = await response.json()
      const questionGroups = data.questionGroups.flatMap(group => {
        if (group.id !== OWNER_GROUP_ID) return [group]
        if (scenario === 'positive') return []
        return [{ ...group, canAddToDraftPaper: false, printUnavailableReason: printReason,
          draftPaperButtonState: group.draftPaperButtonState === 'in_current_draft' ? 'in_current_draft' : 'disabled' }]
      })
      return route.fulfill({ json: { ...data, questionGroups } })
    })
    const initialCorpus = page.waitForRequest(request => request.url() === groupsUrl)
    const consumptionResponse = page.waitForResponse(response => response.url() === consumptionUrl)
    await page.goto(base + `/?view=detail&groupId=${OWNER_GROUP_ID}`)
    await initialCorpus
    await add.waitFor()
    const detailTitle = await detail.locator('.peek-title').textContent()
    const response = await consumptionResponse
    if (!response.ok()) fail('The real Canonical Screen consumption request must succeed', String(response.status()))
    const consumption = await response.json()
    const reading = consumption.selections?.find(selection => selection.familyContractId === 'reading' && selection.mode === 'canonical')
    const group = reading?.projectedOccurrences?.find(occurrence => occurrence.groupId === OWNER_GROUP_ID)
    const paragraph = group?.content?.blocks?.find(block => block.kind === 'paragraph' && block.nodeId === passageBlockId)
    const passageText = paragraph?.inlines.map(inline => inline.text ?? '').join('').trim()
    const identity = { url: response.url(), status: response.status(), paperId: consumption.paperId,
      sourceAssetVersion: consumption.sourceAssetVersion, publicationDigest: consumption.publicationDigest,
      groupId: group?.groupId, passageBlockId: paragraph?.nodeId }
    console.log('Golden detail Canonical identity:', JSON.stringify(identity))
    if (consumption.disposition !== 'ready' || consumption.paperId !== paperId || consumption.sourceAssetVersion !== 4 || !passageText) {
      fail('Canonical consumption must identify the fixture paper, version, group and passage', JSON.stringify(identity))
    }
    const detailBody = detail.locator(`.peek-paper--ready p[data-canonical-block-id="${passageBlockId}"]`)
    await detailBody.waitFor({ state: 'visible' })
    const detailBodyText = (await detailBody.innerText()).trim()
    if (detailBodyText !== passageText) fail('The original detail must render the real Canonical passage text')
    const readsAtOpen = detailReads
    const afterAdd = page.waitForRequest(request => request.url() === groupsUrl)
    const d1 = await clickFixtureAdd(page, base, add)
    const addedCards = await afterAdd
    await waitForDraftHref(page, draftControl, d1.id)
    await undo.waitFor()
    original = await draftControl.elementHandle()
    monitor = await original.evaluateHandle(node => {
      let removed = false
      const inspect = records => {
        for (const record of records) {
          if (Array.from(record.removedNodes).some(ancestor => ancestor === node || ancestor.contains(node))) removed = true
        }
      }
      const observer = new MutationObserver(inspect)
      observer.observe(document, { childList: true, subtree: true })
      return {
        kept(selector) {
          inspect(observer.takeRecords())
          return !removed && node.isConnected && document.querySelector(selector) === node
        },
        stop() { observer.disconnect() },
      }
    })

    const assertSameDetail = async () => {
      if (!await monitor.evaluate((watch, selector) => watch.kept(selector), draftControlSelector)
        || await detail.locator('.peek-title').textContent() !== detailTitle || detailReads !== readsAtOpen) {
        fail('The original detail control and content must stay mounted through verification')
      }
      if (!await detailBody.isVisible() || (await detailBody.innerText()).trim() !== detailBodyText) {
        fail('The original Canonical passage must stay visible and unchanged through verification')
      }
    }
    const assertPostCounts = () => {
      const expected = [OWNER_GROUP_ID, ...completedRounds]
      if (JSON.stringify(posts) !== JSON.stringify(expected)) {
        fail('Each H may issue one POST; G must issue only its original POST', JSON.stringify({ posts, expected }))
      }
    }
    const assertIneligible = async () => {
      await assertSameDetail()
      await unavailable.waitFor()
      if (!await unavailable.isDisabled() || await unavailable.getAttribute('title') !== printReason
        || await memberLink.count() || await undo.count()) {
        fail('The original detail must retain its print restriction and no old draft action')
      }
      await unavailable.click({ force: true })
      await drainView(page)
      await assertSameDetail()
      assertPostCounts()
    }
    const releaseInitialCards = async request => {
      cardsRelease.resolve()
      const response = await request.response()
      if (!response?.ok()) fail('Expected a successful initial public cards response')
      await response.finished()
      await drainView(page)
    }

    const similarToggle = detail.getByRole('button', { name: '相似篇章', exact: true })
    const verifyFromSimilar = async (groupId, available, expectedCount, beforeRead) => {
      const round = { groupId, available, release: Promise.withResolvers(), reads: 0, fallback: [] }
      verification = round
      try {
        const current = page.waitForRequest(request => request.method() === 'GET' && request.url() === currentUrl)
        const similarCard = detail.locator(`.similar-rcard[data-group-id="${groupId}"]`)
        await similarCard.getByRole('button', { name: '加入草稿卷', exact: true }).click()
        const request = await current
        await assertSameDetail()
        if (beforeRead) await beforeRead()
        round.release.resolve()
        const response = await request.response()
        if (response?.status() !== (available ? 200 : 503)) {
          fail('The scoped current-draft verification must settle with the intended status', String(response?.status()))
        }
        if (available) {
          const { draftPaper } = await response.json()
          if (draftPaper?.id !== d1.id || draftPaper.items.length !== expectedCount
            || draftPaper.items.some(item => item.groupId === groupId)) {
            fail('The real current draft must confirm its identity and that the rejected add did not commit')
          }
        } else {
          await response.finished()
          const disabled = similarCard.getByRole('button', { name: '暂不可组卷', exact: true })
          await disabled.waitFor()
          await similarToggle.click()
          await similarCard.waitFor({ state: 'hidden' })
          await similarToggle.click()
          await disabled.waitFor()
          if (!await disabled.isDisabled() || await similarCard.getByRole('link', { name: '已加入，打开草稿卷' }).count()
            || await similarCard.getByRole('button', { name: '撤回', exact: true }).count()) {
            fail('A 503 leaves scoped draft membership unknown and disabled')
          }
        }
        await drainView(page)
        await assertSameDetail()
        if (round.reads !== 1 || round.fallback.length) {
          fail('Detail verification must read the current draft once without a summary or corpus fallback',
            JSON.stringify({ reads: round.reads, fallback: round.fallback }))
        }
        const stored = await context.request.get(base + `/api/draft-papers/${d1.id}`)
        if (!stored.ok() || (await stored.json()).draftPaper.items.length !== expectedCount) {
          fail('Reconciliation must not alter the stored draft')
        }
        completedRounds.push(groupId)
        assertPostCounts()
      } finally {
        round.release.resolve()
        verification = undefined
      }
    }

    const originalItem = d1.items.find(item => item.groupId === OWNER_GROUP_ID)
    const deleteUrl = base + `/api/draft-papers/${d1.id}/items/${originalItem.id}`
    if (scenario === 'undo') {
      const afterUndo = page.waitForRequest(request => request.url() === groupsUrl)
      const deleted = page.waitForResponse(response => response.url() === deleteUrl && response.request().method() === 'DELETE')
      await undo.click()
      const response = await deleted
      if (!response.ok()) fail('Real detail undo did not remove the original item')
      const { draftPaper } = await response.json()
      if (draftPaper.id !== d1.id || draftPaper.items.length !== 0) fail('Undo should leave the same empty draft')
      await add.waitFor()
      await releaseInitialCards(await afterUndo)
      await assertIneligible()
    } else {
      await releaseInitialCards(addedCards)
      const publicLink = await waitForDraftHref(page, draftControl, d1.id)
      await undo.waitFor()
      await openDraftHrefInNewTab(context, publicLink, d1.id)
      await assertSameDetail()
    }

    // 2026-12-07 详情页改版：相似篇章在侧栏里打开页面就自动展开，键只在收着时点开。
    if (await similarToggle.getAttribute('aria-expanded') !== 'true') await similarToggle.click()
    if (scenario === 'positive') {
      await verifyFromSimilar(triggerIds[0], true, 1)
      await undo.waitFor()
      const link = await waitForDraftHref(page, draftControl, d1.id)
      await openDraftHrefInNewTab(context, link, d1.id)
      await assertSameDetail()
      assertPostCounts()
      pass('A mounted member ACK retains its real href and undo when the current draft confirms it')
      return
    }
    if (scenario === 'undo') {
      await verifyFromSimilar(triggerIds[0], false, 0)
      await assertIneligible()
      pass('A mounted, undone detail retains its public print restriction and a 503 does not enable similar draft actions')
      return
    }

    const removed = await context.request.delete(deleteUrl)
    if (!removed.ok()) fail('External detail fixture remove failed', String(removed.status()))
    const { draftPaper } = await removed.json()
    if (draftPaper.id !== d1.id || draftPaper.items.length !== 0) fail('External removal should leave the same empty draft')
    await verifyFromSimilar(triggerIds[0], true, 0, async () => {
      await waitForDraftHref(page, draftControl, d1.id)
      await undo.waitFor()
    })
    await assertIneligible()
    await verifyFromSimilar(triggerIds[1], true, 0)
    await assertIneligible()
    pass('A confirmed external removal retires the mounted detail href and undo without changing its print restriction')
  } finally {
    if (monitor) {
      await monitor.evaluate(watch => watch.stop()).catch(() => {})
      await monitor.dispose()
    }
    if (original) await original.dispose()
    await context.close()
    cardsRelease.resolve()
  }
}

async function main() {
  seedSmokeDatabase()
  createTestUsers()

  startProcess(process.execPath, ['server/api.mjs'], {
    cwd: rootDir,
    name: 'api',
    env: {
      ...process.env, ...checkDataRoots(tempRoot),
      QUESTION_BANK_DB: dbPath,
      USER_DATA_DB: userDataDbPath,
      QUESTION_BANK_PAPER_ASSET_ROOT: paperAssetsDir,
      QUESTION_BANK_API_PORT: String(apiPort),
    },
  })
  await waitForHttp(`http://127.0.0.1:${apiPort}/api/health`)
  pass('API started with temp DB and enforced-mode users')

  const viteConfig = process.env.DRAFT_VERIFY_VITE_CONFIG
  startProcess(process.execPath, ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', String(vitePort),
    ...(viteConfig ? ['--config', viteConfig] : [])], {
    cwd: path.join(rootDir, 'app'),
    name: 'vite',
    env: {
      ...process.env,
      QUESTION_BANK_API_PORT: String(apiPort),
    },
  })
  await waitForHttp(`http://127.0.0.1:${vitePort}/`)
  pass('Vite app started')

  const browser = await chromium.launch({ headless: true, channel: 'chromium' })
  try {
    const { draftPaperId } = await runOwnerFlow(browser)
    await runMemberFlow(browser, draftPaperId)
    await verifyActiveDraftRefreshAndMySpaceReturn(browser)
    await verifyCurrentDraftReadAndReceiptBoundaries(browser)
    for (const mode of ['stable', 'switch', 'return']) await verifyQueuedUndoDraftIdentity(browser, mode)
    await verifySearchUsesCurrentDraftCards(browser)
    for (const scenario of ['undo', 'external', 'positive']) await verifyIsolatedDetailDraftEvidence(browser, scenario)
    await verifyBatchWriteBoundary(browser, 'unknown')
    await verifyBatchWriteBoundary(browser, 'mixed')
    await verifyBatchWriteBoundary(browser, 'account-change')
  } finally {
    await browser.close()
  }

  console.log(`\nGolden path E2E passed: ${passed} checks`)
}

main()
  .catch((error) => {
    console.error(error)
    process.exitCode = 1
  })
  .finally(async () => {
    try {
      await cleanupDraftBrowserFixture(children, tempRoot)
    } catch (error) {
      console.error(error)
      process.exitCode = 1
    }
    // Explicit exit is the actual fix for the CI hang (PR #276): detached
    // process groups can still leave dangling fds/handles referenced by this
    // process even after every child is killed, which keeps Node's event loop
    // alive indefinitely instead of returning from main(). Don't rely on
    // natural process exit — force it with the exit code already computed above.
    process.exit(process.exitCode || 0)
  })
