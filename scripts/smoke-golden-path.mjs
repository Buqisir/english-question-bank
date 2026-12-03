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
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { seedConfirmedCanonicalDraftFixture } from './lib/canonicalDraftE2eFixture.mjs'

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
    // detached: true puts the child in its own process group. On Linux, `npm
    // run dev:vite` spawns vite as a grandchild; a plain SIGTERM to the npm
    // wrapper does not reach that grandchild, and its still-open stdio pipes
    // keep our event loop alive even after main() has returned (CI
    // hang/timeout observed on PR #276 — did not repro on macOS, where the
    // wrapper happens to forward the signal). Killing the whole group with
    // `-pid` in cleanup() below is what actually reaps the grandchild too.
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  children.push(child)
  child.stdout.on('data', (chunk) => process.stdout.write(`[${options.name}] ${chunk}`))
  child.stderr.on('data', (chunk) => process.stderr.write(`[${options.name}] ${chunk}`))
  return child
}

function cleanup() {
  for (const child of children.reverse()) {
    try {
      // Negative pid targets the whole process group created by detached: true,
      // which is what reaches grandchildren (e.g. vite under `npm run dev:vite`).
      process.kill(-child.pid, 'SIGTERM')
    } catch {
      // Process (group) may already be gone — nothing to do.
    }
  }
  if (existsSync(tempRoot)) rmSync(tempRoot, { recursive: true, force: true })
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
      ['scripts/create-user.mjs', '--username', username, '--password', password, '--role', role],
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
    groupIds: [OWNER_GROUP_ID, MEMBER_GROUP_ID],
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

async function openGroupDetailFromRow(page, card) {
  await card.getByRole('button', { name: '更多操作' }).click()
  await page.getByRole('menuitem', { name: '详情' }).click()
}

// Exercise the real input/reset controls and hook, delaying only the AI HTTP
// boundary. No external provider, API key, production data or arbitrary sleeps.
async function verifySearchResetRaces(page) {
  const statusPattern = '**/api/ai/status'
  const stewardPattern = '**/api/ai/question-bank-steward'
  const heldRoutes = new Set()
  let receiveRoute
  await page.route(statusPattern, route => route.fulfill({
    json: { serverKeyAvailable: true, dailyLimit: { exceeded: false } },
  }))
  await page.route(stewardPattern, route => {
    heldRoutes.add(route)
    receiveRoute?.(route)
  })

  const input = page.getByRole('textbox', { name: '自然语言搜索' })
  async function begin(query) {
    let timer
    const routed = new Promise((resolve, reject) => {
      receiveRoute = resolve
      timer = setTimeout(() => reject(new Error('Search did not reach the mocked steward')), 15_000)
    })
    routed.catch(() => {})
    try {
      await input.fill(query)
      await page.getByRole('button', { name: '搜索', exact: true }).click()
      const route = await routed
      await page.locator('.concierge-loading').waitFor({ timeout: 10_000 })
      return route
    } finally {
      clearTimeout(timer)
      receiveRoute = undefined
    }
  }

  async function settle(route, json, status = 200) {
    const received = page.waitForResponse(response => response.request() === route.request())
    await route.fulfill({ status, json })
    heldRoutes.delete(route)
    await (await received).finished()
    // Drain the completed response's promise chain and React commit before
    // negative assertions about a discarded result.
    await page.evaluate(() => new Promise(resolve => {
      requestAnimationFrame(() => requestAnimationFrame(resolve))
    }))
  }

  async function assertIdle(label) {
    const stale = await page.locator([
      '.concierge-assistant', '.concierge-notice', '.concierge-clarification',
      '.concierge-loading', '.concierge-error', '.concierge-results .concierge-empty',
      '.concierge-results .concierge-paper-list',
    ].join(',')).count()
    if (await input.inputValue() !== '' || stale !== 0
      || !await page.getByRole('button', { name: /浏览全部/ }).isVisible()) {
      fail(label, `stale search elements: ${stale}; input: ${await input.inputValue()}`)
    }
    pass(label)
  }

  try {
    await page.reload({ waitUntil: 'networkidle' })
    await waitForConciergeDeskReady(page)
    const group = await page.evaluate(async id => {
      const data = await fetch('/api/question-groups').then(response => response.json())
      return data.questionGroups.find(item => item.id === id)
    }, OWNER_GROUP_ID)
    if (!group) fail('Search race fixture must be an actual listed question group')
    const result = message => ({
      assistantMessage: message,
      needsClarification: false,
      matches: [{ questionGroupId: group.id, questionGroup: group, score: 0.95, reason: message }],
    })
    const clarification = { needsClarification: true, clarificationQuestion: '你想找哪一类生态主题？' }
    const firstQuery = '找一篇海洋生态保护的阅读'
    const secondQuery = '找一篇太空农业的阅读'

    const cleared = await begin(firstQuery)
    await page.getByRole('button', { name: '清除搜索' }).click()
    await settle(cleared, result('已被清除的旧搜索结果'))
    await assertIdle('Clear during an in-flight search ignores its late results')

    const escaped = await begin(firstQuery)
    await input.press('Escape')
    await settle(escaped, clarification)
    await assertIdle('Escape during an in-flight search ignores its late clarification')

    const failed = await begin(firstQuery)
    await page.getByRole('button', { name: '清除搜索' }).click()
    await settle(failed, { error: 'controlled unavailable provider' }, 503)
    await assertIdle('A cleared search cannot restore the API-error fallback notice')

    for (const oldFinishesFirst of [true, false]) {
      const old = await begin(firstQuery)
      await input.press('Escape')
      const current = await begin(secondQuery)
      if (oldFinishesFirst) {
        await settle(old, result('过时结果'))
        if (!(await page.locator('.concierge-loading').textContent())?.includes(secondQuery)) {
          fail('Old response must not replace the newer loading state')
        }
      }
      await settle(current, result('当前太空农业搜索结果'))
      await page.getByText('当前太空农业搜索结果', { exact: true }).first().waitFor()
      if (!oldFinishesFirst) await settle(old, clarification)
      if (await input.inputValue() !== secondQuery
        || await page.locator('.concierge-assistant').textContent() !== '当前太空农业搜索结果'
        || await page.locator('.concierge-clarification').count() !== 0) {
        fail('Latest search must retain both its input and results')
      }
      pass(oldFinishesFirst
        ? 'An old response cannot overwrite a newer pending search'
        : 'An old clarification cannot overwrite newer completed results')
      await page.getByRole('button', { name: '清除搜索' }).click()
    }

    // Positive control: current clarification and its pending context survive.
    const current = await begin(firstQuery)
    await settle(current, clarification)
    await page.locator('.concierge-clarification').waitFor()
    const followUp = await begin('主旨概括')
    const message = followUp.request().postDataJSON().message
    if (!message.includes(firstQuery) || !message.includes('主旨概括')) {
      fail('Current clarification must preserve its follow-up query context', message)
    }
    await settle(followUp, result('澄清后搜索结果'))
    await page.locator('.concierge-assistant').getByText('澄清后搜索结果', { exact: true }).waitFor()
    pass('Current clarification and follow-up remain functional')
  } finally {
    for (const route of heldRoutes) await route.abort().catch(() => {})
    await page.unroute(stewardPattern)
    await page.unroute(statusPattern)
    // Restore real status/network behavior for the existing golden path.
    await page.reload({ waitUntil: 'networkidle' })
    await waitForConciergeDeskReady(page)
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

    await verifySearchResetRaces(page)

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
    const holdCorpus = async route => pendingCorpus.push(route)
    const pendingCorpus = []
    await page.route('**/api/question-groups', holdCorpus)
    try {
      // The detail endpoint can resolve first on a direct visit. Holding the
      // initial corpus makes a legacy count derived from its list stay unknown.
      await page.reload({ waitUntil: 'domcontentloaded' })
      await page.locator('.detail-view').waitFor({ timeout: 10_000 })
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
      await page.locator('.basket-chip').getByText(`草稿卷（${confirmedCount} 组）`, { exact: true }).waitFor({ timeout: 10_000 })
      pass('Owner adds a group and the draft chip displays its authoritative count while the full corpus is held')
      await page.locator('.detail-view').getByRole('button', { name: '撤回', exact: true }).click()
      await page.locator('.basket-chip').getByText('草稿卷（0 组）', { exact: true }).waitFor({ timeout: 10_000 })
      await page.getByRole('button', { name: '加入草稿卷' }).click({ clickCount: 2 })
      await page.locator('.basket-chip').getByText('草稿卷（1 组）', { exact: true }).waitFor({ timeout: 10_000 })
      pass('Undo and repeated add update the chip from the server while the corpus remains blocked')

    } finally {
      await page.unroute('**/api/question-groups', holdCorpus)
      await Promise.allSettled(pendingCorpus.map(route => route.continue()))
    }

    // C3: open workbench via basket-chip.
    await page.locator('.basket-chip').click()
    await page.waitForURL(/view=draft-paper/)
    await page.locator('.draft-workbench-shell').waitFor({ timeout: 10_000 })
    await page.locator(`[data-draft-group-id="${OWNER_GROUP_ID}"]`).waitFor({ timeout: 10_000 })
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
    // CI has confirmed vivliostyle is available in Actions (PR #276), so the
    // pre-approved 503 degrade path is no longer needed — this is a hard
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
    await page.locator('.basket-chip').click()
    await page.waitForURL(/view=draft-paper/)
    await page.locator('.draft-workbench-shell').waitFor({ timeout: 10_000 })
    await page.locator(`[data-draft-group-id="${MEMBER_GROUP_ID}"]`).waitFor({ timeout: 10_000 })
    const memberOutlineHasOwnerGroup = await page.locator(`[data-draft-group-id="${OWNER_GROUP_ID}"]`).count()
    if (memberOutlineHasOwnerGroup !== 0) {
      fail("Member's workbench outline must not contain the owner's group")
    }
    pass("Member walks find -> detail -> add -> workbench with full user-data isolation")

    if (pageErrors.length > 0) {
      fail('No browser page errors expected in member flow', pageErrors.join('\n'))
    }
    pass('No page errors in member flow')
  } finally {
    await context.close()
  }
}

async function main() {
  seedSmokeDatabase()
  createTestUsers()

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
  pass('API started with temp DB and enforced-mode users')

  const viteConfig = process.env.DRAFT_VERIFY_VITE_CONFIG
  startProcess('npm', ['run', 'dev:vite', '--', '--host', '127.0.0.1', '--port', String(vitePort),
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

  const browser = await chromium.launch({ headless: true, channel: process.env.DRAFT_VERIFY_CHROME_CHANNEL || 'chromium' })
  try {
    const { draftPaperId } = await runOwnerFlow(browser)
    await runMemberFlow(browser, draftPaperId)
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
  .finally(() => {
    cleanup()
    // Explicit exit is the actual fix for the CI hang (PR #276): detached
    // process groups can still leave dangling fds/handles referenced by this
    // process even after every child is killed, which keeps Node's event loop
    // alive indefinitely instead of returning from main(). Don't rely on
    // natural process exit — force it with the exit code already computed above.
    process.exit(process.exitCode || 0)
  })
