#!/usr/bin/env node
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { createServer } from '../app/node_modules/vite/dist/node/index.js'
import { chromium } from '../app/node_modules/playwright/index.mjs'
import { createCanonicalConsumerRuntime } from '../server/paper-canonical/consumerRuntime.mjs'
import { fulfillPaperBrowseOpenScreen } from './lib/paperBrowseOpenScreenFixture.mjs'

const readJson = source => JSON.parse(readFileSync(source))
const paperId = 'paper-2022-ii'
const otherPaperId = 'paper-2023-yi'
const version = 'v1'

function readPaper(id, fixtureName) {
  const store = new URL('../test-fixtures/paper-canonical/publications/' + fixtureName + '/store/', import.meta.url)
  const db = new DatabaseSync(new URL('publication.sqlite', store).pathname, { readOnly: true })
  try {
    const runtime = createCanonicalConsumerRuntime({ rootDir: store.pathname, db })
    const consumption = runtime.load({ paperId: id, consumerId: 'screen', version })
    const capture = readJson(new URL(id + '/versions/' + version + '/paper-asset.json', store))
    const document = capture.documents.find(row => row.roles.includes('asset-projection'))
    return { consumption, asset: JSON.parse(Buffer.from(document.encodedBytes, 'base64')) }
  } finally {
    db.close()
  }
}
const papers = new Map([
  [paperId, readPaper(paperId, 'ticket-32-remaining-v1')],
  [otherPaperId, readPaper(otherPaperId, 'ticket-31-canary-v1')],
])

const owner = { id: 'fixture-owner', username: 'Owner', role: 'owner', accountKind: 'human' }
const member = { id: 'fixture-member', username: 'Member', role: 'member', accountKind: 'human' }
const agent = { ...owner, accountKind: 'import_agent' }
const scope = actor => actor
  ? { authMode: 'enforced', userId: actor.id, role: actor.role, accountKind: actor.accountKind }
  : { authMode: 'open', userId: null, role: null, accountKind: null }

const server = await createServer({
  root: new URL('../app', import.meta.url).pathname,
  server: { host: '127.0.0.1', port: 0 },
})
await server.listen()
const origin = server.resolvedUrls.local[0]
const browser = await chromium.launch({ headless: true, channel: 'chromium' })
const revision = 'rev-00000000-0000-4000-8000-000000000001'
const asset = (title, id = paperId) => {
  const original = papers.get(id).asset
  return { ...original, paper: { ...original.paper, title } }
}
const deferred = () => {
  let resolve
  const promise = new Promise(done => { resolve = done })
  return { promise, resolve }
}
async function within(promise, label) {
  let timeout
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timeout = setTimeout(() => reject(new Error('Timed out waiting for ' + label)), 10000)
    })])
  } finally {
    clearTimeout(timeout)
  }
}
const tick = page => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))))
const cards = page => page.locator('.paper-browse-group-card[data-paper-browse-anchor]')
async function ready(page, title, groupCount = 9) {
  // 全站过渡一期（BUB-499）：换一套卷走过渡更新，旧卷会多留几毫秒；先等顶栏换成这一套的卷名，再数题组。
  await page.waitForFunction(expected => document.querySelector('.topbar-page-title')?.textContent === expected, title)
  await cards(page).first().waitFor()
  assert.equal(await cards(page).count(), groupCount)
  assert.equal(await page.locator('.topbar-page-title').textContent(), title)
}
const fixture = (route, actor, title, data) => {
  const id = new URL(route.request().url()).searchParams.get('paperId')
  return fulfillPaperBrowseOpenScreen(route, {
    asset: asset(title, id), consumption: papers.get(id).consumption, actorScope: scope(actor), ...data,
  })
}

async function navigate(page, target) {
  await page.evaluate(search => {
    history.pushState({}, '', search)
    window.dispatchEvent(new PopStateEvent('popstate'))
  }, target)
}

const reviewOnly = process.env.EQB_BUB356_REPRO
async function scenario(name, arrange, verify, target = { version }) {
  if (reviewOnly && (!/^BUB-\d+ /.test(name)
    || (reviewOnly !== '1' && !reviewOnly.split(',').some(filter => name.includes(filter))))) return
  const context = await browser.newContext()
  const page = await context.newPage()
  page.setDefaultTimeout(10000)
  page.setDefaultNavigationTimeout(60_000) // 冷启动第一次开页要现编译，机器忙时不止几秒（BUB-764）
  const calls = { auth: 0, open: 0, agent: 0 }
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  try {
    const setup = await arrange(page, calls)
    await page.route('**/api/**', async route => {
      const url = new URL(route.request().url())
      if (url.pathname === '/api/auth/me') return setup.auth(route, ++calls.auth)
      if (url.pathname === '/api/auth/logout') return setup.logout(route)
      if (url.pathname === '/api/paper-browse/open') return setup.open(route, ++calls.open)
      if (url.pathname.endsWith('/consumption') && url.pathname.includes('/api/import-review-preview/')) {
        calls.agent += 1
        return route.fulfill({ json: papers.get(paperId).consumption })
      }
      if (url.pathname.endsWith('/asset/paper-asset.json')) return route.fulfill({ json: asset('Agent route') })
      // 抢跑的先备好（BUB-326）不是加入，不算进各场景数的写请求。
      if (url.pathname === '/api/draft-papers/prepare-paper') return route.fulfill({ status: 202, json: { status: 'started' } })
      if (setup.handle && await setup.handle(route, url)) return
      if (url.pathname === '/api/question-groups') return route.fulfill({ json: { questionGroups: [] } })
      if (url.pathname === '/api/draft-papers/current') return route.fulfill({ json: { draftSummary: null } })
      return route.fulfill({ status: 404, json: {} })
    })
    await page.route('**/paper-assets/**', route => route.fulfill({ status: 404, body: '' }))
    const search = typeof target === 'string' ? target : target ? '?' + new URLSearchParams({ view: 'paper-browse', paperId, ...target }) : ''
    await page.goto(origin + search)
    await verify(page, calls, setup)
    assert.deepEqual(errors, [])
    const screenshots = process.env.EQB_PHASE3_SCREENSHOTS
    if (screenshots) {
      mkdirSync(screenshots, { recursive: true })
      await page.screenshot({ path: path.join(screenshots, name.replace(/[^a-z0-9]+/gi, '-').toLowerCase() + '.png') })
    }
    console.log('PASS', name)
  } catch (error) {
    if (!reviewOnly) throw error
    process.exitCode = 1
    console.error('FAIL', name, error)
  } finally {
    await context.close()
  }
}

try {
  for (const early of ['open', 'auth']) {
    await scenario(early + ' resolves before its sibling', async () => {
      const both = deferred(), release = deferred()
      let started = 0
      async function ordered(kind, respond) {
        if (++started === 2) both.resolve()
        await within(both.promise, 'both cold requests')
        if (kind !== early) await release.promise
        return respond()
      }
      return { both, release,
        auth: route => ordered('auth', () => route.fulfill({ json: { authRequired: true, user: owner } })),
        open: route => ordered('open', () => {
          assert.equal(new URL(route.request().url()).searchParams.get('version'), version)
          return fixture(route, owner, 'Confirmed history')
        }),
      }
    }, async (page, calls, { both, release }) => {
      try {
        await within(both.promise, 'both cold requests')
        await tick(page)
        assert.equal(await cards(page).count(), 0)
      } finally { release.resolve() }
      await ready(page, 'Confirmed history')
      assert.deepEqual(calls, { auth: 1, open: 1, agent: 0 })
    })
  }

  await scenario('startup scope mismatch recovers exactly once', () => ({
    auth: route => route.fulfill({ json: { authRequired: true, user: member } }),
    open: (route, attempt) => fixture(route, attempt === 1 ? owner : member, attempt === 1 ? 'Old owner' : 'Confirmed member'),
  }), async (page, calls) => {
    await ready(page, 'Confirmed member')
    assert.deepEqual(calls, { auth: 1, open: 2, agent: 0 })
  })

  await scenario('persistent scope mismatch fails closed without looping', () => ({
    auth: route => route.fulfill({ json: { authRequired: true, user: member } }),
    open: route => fixture(route, owner, 'Must stay private'),
  }), async (page, calls) => {
    await page.locator('[data-error-reason*="PAPER_BROWSE_SCOPE_MISMATCH"]').waitFor()
    await tick(page)
    assert.equal(await cards(page).count(), 0)
    assert.equal(calls.open, 2)
  })

  await scenario('cross-tab scope change retires a delayed old role response', () => {
    const firstOpen = deferred(), release = deferred()
    let actor = owner
    return { firstOpen, release, switchRole() { actor = { ...owner, role: 'member' } },
      auth: route => route.fulfill({ json: { authRequired: true, user: actor } }),
      open: async (route, attempt) => {
        if (attempt !== 1) return fixture(route, actor, 'New role')
        firstOpen.resolve()
        await release.promise
        // The old request can already be gone from Chromium when it is released.
        await fixture(route, owner, 'Retired role').catch(() => {})
      },
    }
  }, async (page, calls, setup) => {
    try {
      await within(setup.firstOpen.promise, 'owner paper open')
      await page.locator('.paper-browse-skeleton-shell').waitFor()
      setup.switchRole()
      await page.evaluate(() => {
        const channel = new BroadcastChannel('eqb:auth-session-change')
        channel.postMessage(null)
        channel.close()
      })
      await ready(page, 'New role')
    } finally { setup.release.resolve() }
    await tick(page)
    assert.equal(await page.locator('.topbar-page-title').textContent(), 'New role')
    assert.deepEqual(calls, { auth: 2, open: 2, agent: 0 })
  })

  for (const change of ['role', 'accountKind']) {
    const next = change === 'role' ? { ...owner, role: 'member' } : agent
    const target = change === 'role' ? { version } : { reviewRevision: revision }
    await scenario('focus recheck changes the same user ' + change, () => {
      const firstOpen = deferred(), release = deferred(), responseDone = deferred()
      let actor = owner
      return { firstOpen, release, responseDone, changeScope() { actor = next },
        auth: route => route.fulfill({ json: { authRequired: true, user: actor } }),
        open: async (route, attempt) => {
          if (attempt !== 1) return fixture(route, actor, 'New focus scope')
          firstOpen.resolve()
          await release.promise
          try { await fixture(route, owner, 'Old focus scope').catch(() => {}) }
          finally { responseDone.resolve() }
        },
      }
    }, async (page, calls, setup) => {
      const expectedTitle = change === 'role' ? 'New focus scope' : 'Agent route'
      try {
        await within(setup.firstOpen.promise, 'old scope open')
        await page.locator('.paper-browse-skeleton-shell').waitFor()
        setup.changeScope()
        await page.evaluate(() => window.dispatchEvent(new Event('focus')))
        await ready(page, expectedTitle)
      } finally { setup.release.resolve() }
      await within(setup.responseDone.promise, 'old scope release')
      assert.equal(await page.locator('.topbar-page-title').textContent(), expectedTitle)
      assert.deepEqual(calls, { auth: 2, open: change === 'role' ? 2 : 1, agent: change === 'role' ? 0 : 1 })
    }, target)
  }

  await scenario('logout immediately retires the open while logout HTTP is pending', () => {
    const openStarted = deferred(), releaseOpen = deferred(), openDone = deferred()
    const logoutStarted = deferred(), releaseLogout = deferred()
    return { openStarted, releaseOpen, openDone, logoutStarted, releaseLogout,
      auth: route => route.fulfill({ json: { authRequired: true, user: owner } }),
      open: async route => {
        openStarted.resolve()
        await releaseOpen.promise
        try { await fixture(route, owner, 'Retired during logout').catch(() => {}) }
        finally { openDone.resolve() }
      },
      logout: async route => {
        logoutStarted.resolve()
        await releaseLogout.promise
        await route.fulfill({ json: { ok: true } }).catch(() => {})
      },
    }
  }, async (page, calls, setup) => {
    try {
      await within(setup.openStarted.promise, 'open before logout')
      const retired = page.waitForEvent('requestfailed', {
        predicate: request => new URL(request.url()).pathname === '/api/paper-browse/open',
      })
      // 整卷页的「退出」在头像菜单里（BUB-739）。
      await page.getByRole('button', { name: /^账号：/ }).click()
      await page.getByRole('menuitem', { name: '退出登录' }).click()
      await within(setup.logoutStarted.promise, 'pending logout')
      setup.releaseOpen.resolve()
      await within(setup.openDone.promise, 'late signed response')
      await retired
      await tick(page)
      assert.equal(await cards(page).count(), 0)
      assert.deepEqual(calls, { auth: 1, open: 1, agent: 0 })
    } finally {
      setup.releaseOpen.resolve()
      setup.releaseLogout.resolve()
    }
  })

  for (const [status, code] of [[401, 'not_authenticated'], [403, 'forbidden'], [404, 'PUBLICATION_NOT_FOUND']]) {
    await scenario('confirmed route ' + status + ' does not retry the target', () => ({
      auth: (route, attempt) => route.fulfill({ json: { authRequired: true,
        user: status === 401 && attempt > 1 ? null : owner,
      } }),
      open: route => route.fulfill({ status, json: { code, error: code } }),
    }), async (page, calls) => {
      await page.getByRole('button', { name: '退出', exact: true }).waitFor()
      await navigate(page, '?view=paper-browse&paperId=' + paperId)
      if (status === 401) await page.locator('input[type=password]').waitFor()
      else await page.locator('[data-error-reason*="' + code + '"]').waitFor()
      await tick(page)
      assert.equal(await cards(page).count(), 0)
      assert.deepEqual(calls, { auth: status === 401 ? 2 : 1, open: 1, agent: 0 })
    }, null)
  }

  await scenario('leaving and opening another target discards the old boot response', () => {
    const firstOpen = deferred(), release = deferred(), responseDone = deferred()
    return { firstOpen, release, responseDone,
      auth: route => route.fulfill({ json: { authRequired: true, user: owner } }),
      open: async (route, attempt) => {
        if (attempt > 1) return fixture(route, owner, 'Different target')
        firstOpen.resolve()
        await release.promise
        try { await fixture(route, owner, 'Retired target').catch(() => {}) }
        finally { responseDone.resolve() }
      },
    }
  }, async (page, calls, setup) => {
    try {
      await within(setup.firstOpen.promise, 'old target open')
      await page.locator('.paper-browse-skeleton-shell').waitFor()
      await navigate(page, '?')
      await page.locator('.app-shell.home-mode-ai').waitFor()
      await navigate(page, '?view=paper-browse&paperId=' + otherPaperId)
      await ready(page, 'Different target', 7)
    } finally { setup.release.resolve() }
    await within(setup.responseDone.promise, 'retired target release')
    assert.equal(await page.locator('.topbar-page-title').textContent(), 'Different target')
    assert.deepEqual(calls, { auth: 1, open: 2, agent: 0 })
  })

  await scenario('enforced unauthenticated response never mounts paper', () => ({
    auth: route => route.fulfill({ json: { authRequired: true, user: null } }),
    open: route => fixture(route, owner, 'Must never appear'),
  }), async (page, calls) => {
    await page.locator('input[type=password]').waitFor()
    assert.equal(await cards(page).count(), 0)
    assert.equal(calls.auth, 1)
  })

  await scenario('positive open-mode scope opens without owner review controls', () => ({
    auth: route => route.fulfill({ json: { authRequired: false, user: null } }),
    open: route => fixture(route, null, 'Public open mode'),
  }), async (page, calls) => {
    await ready(page, 'Public open mode')
    assert.equal(await page.locator('.paper-review-controls').count(), 0)
    assert.deepEqual(calls, { auth: 1, open: 1, agent: 0 })
  })

  await scenario('agent ignores speculative 403 and uses original review preview', () => ({
    auth: route => route.fulfill({ json: { authRequired: true, user: agent } }),
    open: route => route.fulfill({ status: 403, json: { code: 'agent_account_scope_forbidden' } }),
  }), async (page, calls) => {
    await cards(page).first().waitFor()
    assert.deepEqual(calls, { auth: 1, open: 1, agent: 1 })
  }, { reviewRevision: revision })
  const reading = papers.get(paperId).consumption.visibleStructure.find(node => node.kind === 'group')
  const groupId = reading.groupId
  const questionId = papers.get(paperId).asset.content.groups[groupId].questionIds[0]
  const otherGroup = papers.get(otherPaperId).consumption.visibleStructure.find(node => node.kind === 'group')
  const groupCard = (id, sourcePaperId, title) => ({
    id, canonicalPaperId: sourcePaperId, paperName: title, title,
    currentDraftPaperId: null, canAddToDraftPaper: true, draftPaperButtonState: 'add',
    printUnavailableReason: null, groupType: 'reading',
  })
  const reviewDetail = { paperId, latest: null, discussionThreadId: null, published: null }
  const reviewOk = { status: 'ok', detail: reviewDetail }
  const unavailable = { status: 'unavailable' }
  const error = { status: 'error', retryable: true }
  const draftId = 'draft-phase3'
  const firstItem = { id: 'draft-item-one', groupId: 'different-existing-group' }
  const addedItem = { id: 'draft-item-two', groupId }
  const draft = (...items) => ({ id: draftId, isCurrent: true, items })
  const isLegacyRead = url => url.pathname === '/api/question-groups'
    || url.pathname === '/api/ai/status' || url.pathname === '/api/draft-papers/current'
  const initialData = {
    draftSummary: { id: draftId, count: 1 },
    groupCards: [groupCard(groupId, paperId, 'Scoped paper title')],
  }

  await scenario('scoped first open, draft add and undo, explicit PDF retry', () => {
    const legacyReads = [], retries = []
    return { legacyReads, retries,
      auth: route => route.fulfill({ json: { authRequired: true, user: owner } }),
      open: route => fixture(route, owner, 'Asset title', { ...initialData, pdfInventory: error, productReview: error }),
      async handle(route, url) {
        if (isLegacyRead(url)) legacyReads.push(url.pathname)
        if (url.pathname === '/api/draft-papers/current/items') {
          assert.equal(route.request().postDataJSON().groupId, groupId)
          await route.fulfill({ json: { draftPaper: draft(firstItem, addedItem), addedItemId: addedItem.id } })
        } else if (url.pathname === '/api/draft-papers/' + draftId + '/items/' + addedItem.id) {
          assert.equal(route.request().method(), 'DELETE')
          await route.fulfill({ json: { draftPaper: draft(firstItem) } })
        } else if (url.pathname.endsWith('/products')) {
          retries.push('pdf')
          assert.equal(url.searchParams.get('publicationDigest'), papers.get(paperId).consumption.publicationDigest)
          await route.fulfill({ json: { paperId, publicationDigest: url.searchParams.get('publicationDigest'), editions: ['largeNoListening'] } })
        } else if (url.pathname.endsWith('/product-review')) {
          retries.push('review')
          await route.fulfill({ json: reviewDetail })
        } else return false
        return true
      },
    }
  }, async (page, calls, setup) => {
    await ready(page, 'Scoped paper title')
    const dock = page.locator('.paper-browse-group-dock')
    await page.waitForFunction(() => document.querySelector('.paper-browse-group-dock-draft-full')?.textContent === '草稿卷（1 组）')
    assert.deepEqual(setup.legacyReads, [])
    assert.deepEqual(setup.retries, [])
    await dock.getByRole('button', { name: '加入草稿卷', exact: true }).click()
    await dock.getByRole('button', { name: '撤回', exact: true }).waitFor()
    await page.waitForFunction(() => document.querySelector('.paper-browse-group-dock-draft-full')?.textContent === '草稿卷（2 组）')
    await dock.getByRole('button', { name: '撤回', exact: true }).click()
    await dock.getByRole('button', { name: '加入草稿卷', exact: true }).waitFor()
    await page.waitForFunction(() => document.querySelector('.paper-browse-group-dock-draft-full')?.textContent === '草稿卷（1 组）')
    await page.getByRole('button', { name: '刷新 PDF 版本', exact: true }).click()
    await tick(page)
    // 看公开版不读检查记录，读不到也不出提示；「复制试卷信息」已去掉（BUB-739）。
    assert.equal(await page.getByRole('button', { name: '刷新', exact: true }).count(), 0)
    assert.equal(await page.getByRole('button', { name: /复制试卷信息|Amp/ }).count(), 0)
    assert.equal(await page.locator('.paper-review-controls').isVisible(), false)
    assert.deepEqual(setup.retries, ['pdf'])
    assert.deepEqual(setup.legacyReads, [])
    assert.deepEqual(calls, { auth: 1, open: 1, agent: 0 })
  }, { version, focusGroupId: groupId })

  // 加入、撤回没收到「成了」的回信：重新读卷对一遍再说成没成，和草稿卷工作台同一套（BUB-628）。
  for (const [name, lost] of [
    ['a dropped connection', route => route.abort('connectionreset')],
    ['a request timeout answer', route => route.fulfill({ status: 408, json: { error: 'timeout' } })],
  ]) {
    await scenario('BUB-628 draft add and undo are reconciled after ' + name, () => {
      const setup = { items: [firstItem], stored: true, writes: [] }
      return Object.assign(setup, {
        auth: route => route.fulfill({ json: { authRequired: true, user: owner } }),
        open: route => fixture(route, owner, 'Asset title', { ...initialData, pdfInventory: unavailable, productReview: reviewOk }),
        async handle(route, url) {
          const method = route.request().method()
          if (!url.pathname.startsWith('/api/draft-papers/')) return false
          if (method === 'GET') {
            await route.fulfill({ json: url.searchParams.has('summary') ? { draftSummary: { id: draftId, count: setup.items.length } } : { draftPaper: draft(...setup.items) } })
            return true
          }
          setup.writes.push(method)
          const items = method === 'POST' ? [firstItem, addedItem] : [firstItem]
          if (setup.stored) setup.items = items
          if (setup.answer) await route.fulfill({ json: { draftPaper: draft(...items), addedItemId: addedItem.id } })
          else await lost(route)
          return true
        },
      })
    }, async (page, calls, setup) => {
      await ready(page, 'Scoped paper title')
      const dock = page.locator('.paper-browse-group-dock')
      const add = dock.getByRole('button', { name: '加入草稿卷', exact: true })
      const undo = dock.getByRole('button', { name: '撤回', exact: true })
      const count = (n) => page.waitForFunction((text) => document.querySelector('.paper-browse-group-dock-draft-full')?.textContent === text, `草稿卷（${n} 组）`)
      // 没存上：说没成功，还能再点。
      setup.stored = false
      await add.click()
      await page.getByText(/加入草稿卷没成功/).first().waitFor()
      assert.deepEqual([setup.writes, await undo.count()], [['POST'], 0])
      // 存上了：就是加入了，不说没成功。
      setup.stored = true
      await add.click()
      await dock.getByRole('link', { name: '已加入，打开草稿卷' }).waitFor()
      await count(2)
      assert.equal(await page.getByText(/加入草稿卷没成功/).count(), 0)
      // 撤回同理：正常加一次，再丢掉撤回的回信。
      setup.items = [firstItem]
      setup.answer = true
      await page.reload()
      await add.click()
      await undo.waitFor()
      setup.answer = false
      await undo.click()
      await add.waitFor()
      await count(1)
      assert.deepEqual(setup.writes, ['POST', 'POST', 'POST', 'DELETE'])
    }, { version, focusGroupId: groupId })
  }

  await scenario('open started during a draft write retains the confirmed count', () => {
    const writeStarted = deferred(), release = deferred()
    return { writeStarted, release,
      auth: route => route.fulfill({ json: { authRequired: true, user: owner } }),
      open: (route, attempt) => fixture(route, owner, 'Asset title', {
        ...initialData, pdfInventory: unavailable, productReview: reviewOk,
        ...(attempt > 1 && {
          draftSummary: { id: 'stale-draft', count: 999 },
          groupCards: [groupCard(groupId, paperId, 'Second target')],
        }),
      }),
      async handle(route, url) {
        if (url.pathname !== '/api/draft-papers/current/items') return false
        writeStarted.resolve()
        await release.promise
        await route.fulfill({ json: { draftPaper: draft(firstItem, addedItem), addedItemId: addedItem.id } })
        return true
      },
    }
  }, async (page, calls, setup) => {
    await ready(page, 'Scoped paper title')
    const dock = page.locator('.paper-browse-group-dock')
    try {
      await dock.getByRole('button', { name: '加入草稿卷', exact: true }).click()
      await within(setup.writeStarted.promise, 'queued draft write')
      await navigate(page, '?view=paper-browse&paperId=' + paperId + '&focusGroupId=' + groupId)
      await ready(page, 'Second target')
      await page.waitForFunction(() => document.querySelector('.paper-browse-group-dock-draft-full')?.textContent === '草稿卷（1 组）')
    } finally { setup.release.resolve() }
    await page.waitForFunction(() => document.querySelector('.paper-browse-group-dock-draft-full')?.textContent === '草稿卷（2 组）')
    await dock.getByRole('link', { name: '已加入，打开草稿卷' }).waitFor()
    assert.deepEqual(calls, { auth: 1, open: 2, agent: 0 })
  }, { version, focusGroupId: groupId })

  await scenario('cross-paper similar results use scoped cards only after explicit click', () => {
    const reads = [], writes = [], legacy = []
    return { reads, writes, legacy,
      auth: route => route.fulfill({ json: { authRequired: true, user: owner } }),
      open: route => {
        const targetPaperId = new URL(route.request().url()).searchParams.get('paperId')
        const openData = targetPaperId === paperId ? initialData : {
          ...initialData,
          groupCards: [groupCard(otherGroup.groupId, otherPaperId, 'Next paper title')],
        }
        return fixture(route, owner, 'Asset title', { ...openData, pdfInventory: unavailable, productReview: reviewOk })
      },
      async handle(route, url) {
        if (isLegacyRead(url)) legacy.push(url.pathname)
        if (url.pathname === '/api/similar-questions') {
          reads.push(route.request().postDataJSON())
          await route.fulfill({ json: {
            seedProfile: { groupType: 'reading', facets: [], topicLabels: [] },
            results: [{ groupId: otherGroup.groupId, paperId: otherPaperId, title: 'Cross-paper result',
              sourceLabel: 'Other fixture', score: 1, reasons: [], matchedQuestionIds: [] }],
            poolStats: { totalInPool: 1, returned: 1 },
            groupCards: [groupCard(otherGroup.groupId, otherPaperId, 'Other fixture')],
          } })
        } else if (url.pathname === '/api/draft-papers/current/items') {
          writes.push(route.request().postDataJSON().groupId)
          const otherItem = { ...addedItem, groupId: otherGroup.groupId }
          await route.fulfill({ json: { draftPaper: draft(firstItem, otherItem), addedItemId: otherItem.id } })
        } else return false
        return true
      },
    }
  }, async (page, calls, setup) => {
    await ready(page, 'Scoped paper title')
    assert.equal(questionId, 'q-2022-ii-021')
    await page.locator(`.ps-question--active[data-paper-question-id="${questionId}"]`).waitFor()
    assert.equal(new URL(page.url()).searchParams.get('questionId'), questionId)
    assert.deepEqual(setup.reads, [])
    await page.getByRole('button', { name: '配相似', exact: true }).click()
    const result = page.locator('.similar-rcard').filter({ hasText: 'Cross-paper result' })
    await result.getByRole('checkbox').check()
    await page.locator('.similar-rail').getByRole('button', { name: '加入草稿卷', exact: true }).click()
    await page.getByText('已把 1 篇加入草稿卷，题目一并带上', { exact: true }).waitFor()
    assert.equal(setup.reads.length, 1)
    assert.deepEqual(setup.writes, [otherGroup.groupId])
    assert.deepEqual(setup.legacy, [])
    assert.equal(calls.open, 1)

    const lecturePanel = page.locator('.paper-browse-lecture-panel')
    await page.getByRole('button', { name: '关闭讲评', exact: true }).click()
    await lecturePanel.waitFor({ state: 'hidden' })
    assert.equal(new URL(page.url()).searchParams.has('lecture'), false)
    assert.equal(new URL(page.url()).searchParams.has('questionId'), false)
    assert.equal(new URL(page.url()).searchParams.has('similar'), false)
    // 讲评从跟随卡片开，直接到正在看的组；「回到黑板」回到獭獭（BUB-739）。
    await page.locator('.paper-browse-group-dock-slot:not([hidden]) .paper-browse-group-dock-lecture').click()
    await page.getByRole('button', { name: '回到黑板', exact: true }).click()
    await lecturePanel.locator('.eqb-otter-board-main').waitFor()
    assert.equal(new URL(page.url()).searchParams.get('lecture'), '1')
    assert.equal(new URL(page.url()).searchParams.has('questionId'), false)

    const nextQuestionId = papers.get(paperId).asset.content.groups[groupId].questionIds[1]
    const nextQuestion = page.locator(`[data-paper-question-id="${nextQuestionId}"]`).first()
    await nextQuestion.click()
    await page.locator(`.ps-question--active[data-paper-question-id="${nextQuestionId}"]`).waitFor()
    assert.equal(new URL(page.url()).searchParams.get('questionId'), nextQuestionId)
    assert.equal(setup.reads.length, 1)

    await navigate(page, '?view=paper-browse&paperId=' + otherPaperId + '&version=' + version)
    await ready(page, 'Next paper title', 7)
    assert.equal(await lecturePanel.count(), 0)
    assert.equal(new URL(page.url()).searchParams.has('lecture'), false)
    assert.equal(new URL(page.url()).searchParams.has('questionId'), false)
    assert.equal(calls.open, 2)

    const conflictingEntry = new URLSearchParams({
      view: 'paper-browse', paperId, version, focusGroupId: otherGroup.groupId, lecture: '1', questionId,
    })
    await navigate(page, '?' + conflictingEntry)
    await ready(page, 'Scoped paper title')
    await page.waitForURL(url => url.searchParams.get('paperId') === paperId && !url.searchParams.has('questionId'))
    await lecturePanel.locator('.eqb-otter-board-main').waitFor()
    assert.equal(setup.reads.length, 1)
    assert.equal(calls.open, 3)
  }, { version, focusGroupId: groupId, lecture: '1', questionId })

  const approveAuth = actor => route => route.fulfill({ json: { authRequired: true, user: actor } })
  const reviewOpen = { pdfInventory: unavailable, productReview: reviewOk }
  const listPaper = '[data-open-paper-id="' + paperId + '"]'
  async function handleList(route, url) {
    if (url.pathname === '/api/question-groups') {
      await route.fulfill({ json: { questionGroups: [{ ...initialData.groupCards[0],
        year: 2022, canonicalPublishedAt: '2026-11-01T00:00:00.000Z' }] } })
    } else return false
    return true
  }
  for (const [intent, entry, surface, actor] of [
    ['hover', '?view=browse', '.concierge-feed-groups', owner],
    ['focus', '', '[aria-label="最近上新"]', owner],
    ['hover', '', '.concierge-results', member],
    ['click', '?view=browse', '.concierge-feed-groups', owner],
  ]) {
    await scenario('BUB-356 Phase 4 main-list ' + intent + ' ' + surface, () => ({
      auth: approveAuth(actor),
      open: route => fixture(route, actor, 'List-open asset', { ...initialData, ...reviewOpen }),
      handle: handleList,
    }), async (page, calls) => {
      if (actor === member) {
        const input = page.locator('input.concierge-intent-input')
        await input.fill('Scoped paper title')
        await input.press('Enter')
      }
      // 首页「最近上新」整行就是进整卷的链接（2026-12-23）；浏览、搜索的卷行还是行尾「看整卷」。
      const button = page.locator(surface + ' ' + listPaper + (surface === '[aria-label="最近上新"]' ? ' .eqb-row-hit' : ''))
      await button.waitFor()
      const fonts = []
      page.on('request', request => { if (request.resourceType() === 'font') fonts.push(request.url()) })
      if (intent !== 'click') {
        await button[intent]()
        await page.waitForTimeout(350)
      }
      const prefetch = calls.open
      assert.equal(prefetch, Number(intent !== 'click'), 'requests before clicking')
      assert.deepEqual(fonts, [], 'no prefetch font')
      await button.evaluate(element => element.click())
      await ready(page, 'Scoped paper title')
      assert.equal(calls.open - prefetch, Number(intent === 'click'), 'requests after clicking')
      assert.equal(calls.auth, 1)
    }, entry)
  }
  await scenario('BUB-356 Phase 4 in-flight open follows publication notice', () => {
    const started = deferred(), release = deferred()
    return {
      started, release, auth: approveAuth(owner), handle: handleList,
      async open(route, attempt) {
        if (attempt === 1) {
          started.resolve()
          await release.promise
        }
        await fixture(route, owner, 'List-open asset', {
          ...initialData, ...reviewOpen,
          draftSummary: { id: draftId, count: attempt === 1 ? 27 : 1 }, groupCards: [{
            ...initialData.groupCards[0], title: attempt === 1 ? 'Stale candidate' : 'Fresh fixture',
          }],
        }).catch(() => {})
      },
    }
  }, async (page, calls, setup) => {
    const button = page.locator(listPaper)
    try {
      await button.hover()
      await within(setup.started.promise, 'prefetch request is in flight')
      await button.evaluate(element => element.click())
      await page.waitForURL(url => url.searchParams.get('view') === 'paper-browse')
      await tick(page)
      assert.equal(calls.open, 1, 'click shares the in-flight request')
      const opened = page.waitForResponse(response => new URL(response.url()).pathname === '/api/paper-browse/open')
      await page.evaluate(id => {
        const channel = new BroadcastChannel('eqb:paper-publication-change')
        channel.postMessage(id)
        channel.close()
      }, paperId)
      await opened
      await ready(page, 'Scoped paper title')
      await page.getByRole('button', { name: '草稿卷（1 组）：打开草稿卷' }).waitFor()
      assert.equal(calls.open, 2)
      assert.equal(calls.auth, 1)
    } finally { setup.release.resolve() }
  }, '?view=browse')

  await scenario('BUB-356 Phase 4 import agent does not prefetch', () => ({
    auth: approveAuth(agent),
    open: route => route.fulfill({ status: 403, json: { code: 'FORBIDDEN' } }),
    handle: handleList,
  }), async (page, calls) => {
    const button = page.locator(listPaper)
    await button.hover()
    await button.focus()
    await page.waitForTimeout(350)
    assert.equal(calls.open, 0)
  }, '?view=browse')

  await scenario('BUB-356 Phase 4 ready claim is single-use', () => ({
    auth: approveAuth(owner), handle: handleList,
    open: route => fixture(route, owner, 'List-open asset', { ...initialData, ...reviewOpen }),
  }), async (page, calls) => {
    const button = page.locator(listPaper)
    const completed = page.waitForResponse(response => new URL(response.url()).pathname === '/api/paper-browse/open')
    await button.hover()
    assert.equal(await (await completed).finished(), null)
    await page.waitForTimeout(350)
    const count = calls.open
    assert.equal(count, 1)
    await button.evaluate(element => element.click())
    await ready(page, 'Scoped paper title')
    assert.equal(calls.open, 1)
    await navigate(page, '?view=browse')
    await button.evaluate(element => element.click())
    await ready(page, 'Scoped paper title')
    assert.equal(calls.open, 2)
  }, '?view=browse')

  await scenario('BUB-356 Phase 4 expired hover waits for a new open', () => ({
    auth: approveAuth(owner), handle: handleList,
    open: route => fixture(route, owner, 'List-open asset', { ...initialData, ...reviewOpen }),
  }), async (page, calls) => {
    const button = page.locator(listPaper)
    const completed = page.waitForResponse(response => new URL(response.url()).pathname === '/api/paper-browse/open')
    await button.hover()
    assert.equal(await (await completed).finished(), null)
    await page.waitForTimeout(2200)
    assert.equal(calls.open, 1)
    await button.evaluate(element => element.click())
    await ready(page, 'Scoped paper title')
    assert.equal(calls.open, 2)
  }, '?view=browse')

  await scenario('BUB-356 Astra Phase 4 list denial retires a ready open', () => ({
    auth: approveAuth(owner),
    async open(route, attempt) {
      if (attempt > 1) return route.fulfill({ status: 401, json: { error: 'not_authenticated' } })
      return fixture(route, owner, 'Prefetched private asset', {
        ...initialData, ...reviewOpen,
        groupCards: [{ ...initialData.groupCards[0], paperName: 'Prefetched private title' }],
      })
    },
    async handle(route, url) {
      if (url.pathname !== '/api/similar-passages') return handleList(route, url)
      await route.fulfill({ status: 401, json: { error: 'not_authenticated' } })
      return true
    },
  }), async (page, calls) => {
    const button = page.locator(listPaper)
    const row = page.locator('.concierge-paper-row').filter({ has: button })
    await row.locator('.concierge-paper-row-head .eqb-row-hit').click()
    const completed = page.waitForResponse(response => new URL(response.url()).pathname === '/api/paper-browse/open')
    await button.hover()
    assert.equal(await (await completed).finished(), null)
    const prefetchAt = await page.evaluate(() => performance.now())
    await page.waitForTimeout(150)
    assert.equal(calls.open, 1)
    await row.getByRole('button', { name: '更多操作' }).click()
    await page.getByRole('menuitem', { name: '相似篇章', exact: true }).click()
    await row.getByText(/相似篇章没加载出来/).waitFor()
    await page.evaluate(() => {
      const observed = []
      new MutationObserver(() => {
        if (document.querySelector('.paper-browse-content')) observed.push('paper body')
        if (document.querySelector('.topbar-page-title')?.textContent?.includes('Prefetched private title')) observed.push('private title')
      }).observe(document.body, { subtree: true, childList: true, characterData: true })
      window.__eqbAstraPrivatePaint = observed
    })
    assert.ok(await page.evaluate(start => performance.now() - start, prefetchAt) < 2000)
    await button.evaluate(element => element.click())
    // 全站过渡一期（BUB-499）：点了以后列表页会留到整卷页能画，列表上相似篇章那条「登录后再试」不算，要等整卷页自己的提示。
    await page.waitForFunction(() => document.querySelector('.paper-browse-content')
      || document.querySelector('.paper-browse-error')?.textContent.includes('登录后再试'))
    assert.equal(calls.open, 2, 'click after the protected 401 should send a fresh open')
    assert.deepEqual(await page.evaluate(() => window.__eqbAstraPrivatePaint), [])
  }, '?view=browse')

  await scenario('BUB-356 Astra Phase 4 static asset denial retires a ready open', () => ({
    auth: approveAuth(owner),
    async open(route, attempt) {
      if (attempt > 1) return route.fulfill({ status: 401, json: { error: 'not_authenticated' } })
      return fixture(route, owner, 'Prefetched static-asset body', {
        ...initialData, ...reviewOpen,
        groupCards: [{ ...initialData.groupCards[0], paperName: 'Prefetched static-asset title' }],
      })
    },
    handle: handleList,
  }), async (page, calls) => {
    const assetPath = `/paper-assets/${paperId}/latest/paper-asset.json`
    await page.route(new URL(assetPath, origin).href, route => route.fulfill({ status: 401, json: { error: 'not_authenticated' } }))
    const button = page.locator(listPaper)
    const completed = page.waitForResponse(response => new URL(response.url()).pathname === '/api/paper-browse/open')
    await button.hover()
    assert.equal(await (await completed).finished(), null)
    const prefetchAt = await page.evaluate(() => performance.now())
    await page.waitForTimeout(150)
    assert.equal(calls.open, 1)
    const status = await page.evaluate(async url => {
      const { apiFetchKeepingNetworkErrors } = await import('/src/services/httpClient.ts')
      return (await apiFetchKeepingNetworkErrors(url)).status
    }, assetPath)
    assert.equal(status, 401)
    await page.evaluate(() => {
      const observed = []
      new MutationObserver(() => {
        if (document.querySelector('.paper-browse-content')) observed.push('paper body')
        if (document.querySelector('.topbar-page-title')?.textContent?.includes('Prefetched static-asset title')) {
          observed.push('private title')
        }
      }).observe(document.body, { subtree: true, childList: true, characterData: true })
      window.__eqbAstraAssetPaint = observed
    })
    assert.ok(await page.evaluate(start => performance.now() - start, prefetchAt) < 2000)
    await button.evaluate(element => element.click())
    // 全站过渡一期（BUB-499）：点了以后列表页会留到整卷页能画，列表上相似篇章那条「登录后再试」不算，要等整卷页自己的提示。
    await page.waitForFunction(() => document.querySelector('.paper-browse-content')
      || document.querySelector('.paper-browse-error')?.textContent.includes('登录后再试'))
    assert.equal(calls.open, 2, 'click after the protected asset 401 should send a fresh open')
    assert.deepEqual(await page.evaluate(() => window.__eqbAstraAssetPaint), [])
  }, '?view=browse')

  await scenario('BUB-356 Astra Phase 4 edit broadcasts the original paper binding', async page => {
    const editor = await page.context().newPage()
    let paperName = 'Scoped paper title'
    const newName = 'Renamed fixture paper'
    const { canonicalPaperId, ...base } = initialData.groupCards[0]
    const baseCard = () => ({ ...base, paperName, year: 2022, region: '全国', section: '阅读理解',
      source: 'Fixture', sourceType: 'real_exam', questionCount: 1, difficulty: 'medium', defaultScore: 2, tags: [] })
    const detail = () => ({ ...baseCard(), canonicalPaperId, canEdit: true, summary: 'Fixture summary', instruction: '',
      passage: { title: 'Fixture passage', wordCount: 3, materialText: 'Fixture passage text', theme: '', discourseType: '' },
      questions: [{ id: questionId, questionNo: '21', questionType: '阅读理解', stem: 'Fixture question?', options: [],
        answer: 'A', explanation: '' }], sourceDetail: { fileRef: '' } })
    const writes = []
    await editor.route('**/api/**', async route => {
      const url = new URL(route.request().url())
      if (url.pathname === '/api/auth/me') return approveAuth(owner)(route)
      if (url.pathname === '/api/question-groups/' + groupId) {
        if (route.request().method() === 'PUT') {
          paperName = route.request().postDataJSON().paperName
          writes.push(paperName)
          return route.fulfill({ json: { questionGroup: baseCard() } })
        }
        return route.fulfill({ json: { questionGroup: detail() } })
      }
      if (url.pathname === '/api/paper-canonical/consumption') {
        return route.fulfill({ json: papers.get(paperId).consumption })
      }
      if (url.pathname === '/api/draft-papers/current') return route.fulfill({ json: { draftSummary: null } })
      if (await handleList(route, url)) return
      return route.fulfill({ status: 404, json: {} })
    })
    return {
      editor, newName, writes, auth: approveAuth(owner), handle: handleList,
      open: route => fixture(route, owner, 'Asset title', {
        ...initialData, ...reviewOpen, groupCards: [{ ...baseCard(), canonicalPaperId }],
      }),
    }
  }, async (page, calls, setup) => {
    const { editor, newName, writes } = setup
    try {
      await editor.goto(origin + '?view=detail&groupId=' + groupId)
      await editor.getByRole('button', { name: '更多操作' }).click()
      await editor.getByRole('menuitem', { name: '编辑', exact: true }).click()
      const dialog = editor.getByRole('dialog', { name: '编辑题组' })
      await dialog.getByLabel('卷别/资料名').fill(newName)
      const button = page.locator(listPaper)
      const completed = page.waitForResponse(response => new URL(response.url()).pathname === '/api/paper-browse/open')
      await button.hover()
      assert.equal(await (await completed).finished(), null)
      const prefetchAt = await page.evaluate(() => performance.now())
      await page.waitForTimeout(150)
      const put = editor.waitForResponse(response => response.request().method() === 'PUT'
        && new URL(response.url()).pathname === '/api/question-groups/' + groupId)
      await dialog.getByRole('button', { name: '保存修改' }).click()
      const reply = await put
      assert.equal(reply.status(), 200)
      assert.equal(Object.hasOwn((await reply.json()).questionGroup, 'canonicalPaperId'), false)
      await dialog.waitFor({ state: 'hidden' })
      assert.deepEqual(writes, [newName])
      assert.equal(calls.open, 1)
      assert.ok(await page.evaluate(start => performance.now() - start, prefetchAt) < 2000)
      await button.evaluate(element => element.click())
      await cards(page).first().waitFor()
      assert.deepEqual({ opens: calls.open, title: await page.locator('.topbar-page-title').textContent() },
        { opens: 2, title: newName })
    } finally { await editor.close() }
  }, '?view=browse')
  const currentGroup = { ...groupCard(groupId, paperId, 'Scoped paper title'), currentDraftPaperId: draftId }
  const secondId = papers.get(otherPaperId).consumption.visibleStructure.filter(node => node.kind === 'group')[1].groupId
  const similarResult = (id, title) => ({ groupId: id, paperId: otherPaperId, title, sourceLabel: 'Fixture', score: 1,
    reasons: [], matchedQuestionIds: [] })
  const resultCards = [groupCard(otherGroup.groupId, otherPaperId, 'Live candidate'), groupCard(secondId, otherPaperId, 'Missing candidate')]
  const resultItems = resultCards.map(({ id }, index) => ({ id: 'similar-item-' + index, groupId: id }))
  // 详情页侧栏的相似卡片用题组名当标题（多篇会同名），按题组 id 找；打开详情就列出来，「相似篇章」键只管收起、展开。
  const similarCard = (page, id) => page.locator('.similar-passages-panel .similar-rcard[data-group-id="' + id + '"]')
  const fulfilledDraft = groups => ({ draftPaper: draft(firstItem, ...groups) })

  await scenario('BUB-356 lazy route preserves in-flight batch', async page => {
    const firstStarted = deferred(), writeRelease = deferred(), chunkStarted = deferred(), chunkRelease = deferred(), secondWritten = deferred()
    const writes = []
    await page.route('**/src/features/my-space/MySpaceHome.tsx*', async route => {
      chunkStarted.resolve()
      await chunkRelease.promise
      await route.continue()
    })
    return { writes, firstStarted, writeRelease, chunkStarted, chunkRelease, secondWritten,
      auth: approveAuth(owner),
      open: route => fixture(route, owner, 'Asset title', { ...initialData, ...reviewOpen }),
      async handle(route, url) {
        if (url.pathname === '/api/similar-questions') {
          await route.fulfill({ json: { seedProfile: { groupType: 'reading', facets: [], topicLabels: [] },
            results: [similarResult(resultCards[0].id, 'Batch first'), similarResult(resultCards[1].id, 'Batch second')],
            poolStats: { totalInPool: 2, returned: 2 }, groupCards: resultCards } })
        } else if (url.pathname === '/api/draft-papers/current/items') {
          const index = writes.length
          writes.push(route.request().postDataJSON().groupId)
          if (index === 0) {
            firstStarted.resolve()
            await writeRelease.promise
          }
          await route.fulfill({ json: { ...fulfilledDraft(resultItems.slice(0, index + 1)), addedItemId: resultItems[index].id } })
          if (index === 1) secondWritten.resolve()
        } else return false
        return true
      },
    }
  }, async (page, calls, setup) => {
    try {
      await ready(page, 'Scoped paper title')
      await page.getByRole('button', { name: '配相似', exact: true }).click()
      for (const name of ['Batch first', 'Batch second']) await page.locator('.similar-rcard').filter({ hasText: name }).getByRole('checkbox').check()
      await page.locator('.similar-rail').getByRole('button', { name: '加入草稿卷', exact: true }).click()
      await within(setup.firstStarted.promise, 'first batch POST')
      await page.locator('header.topbar').getByRole('link', { name: '个人空间', exact: true }).press('Enter')
      await within(setup.chunkStarted.promise, 'first lazy chunk')
      // 全站过渡（BUB-499）：新页的代码没到之前旧页留着，不再露出整页的等待画面。
      await tick(page)
      // Suspense 退回 fallback 时旧页还在 DOM 里、只是藏起来，所以数看得见的。
      assert.equal(await cards(page).filter({ visible: true }).count(), 9, '新页的代码没到，旧页就不见了')
      setup.writeRelease.resolve()
      await within(setup.secondWritten.promise, 'second batch POST while the page chunk loads')
      assert.deepEqual(setup.writes, resultCards.map(card => card.id))
    } finally {
      setup.writeRelease.resolve()
      setup.chunkRelease.resolve()
    }
  }, { version, focusGroupId: groupId, lecture: '1', questionId })

  await scenario('BUB-356 detail similar cards keep live and missing membership', () => {
    let storedItems = []
    const writes = [], reads = []
    const detail = { ...currentGroup, source: 'Fixture', sourceType: 'real_exam', questionCount: 3,
      paperSurfaceHref: '?view=paper-intelligence&paperId=' + paperId + '&groupId=' + groupId,
      canEdit: false, questions: [], passage: { title: 'Fixture passage', wordCount: 0, materialText: '' },
      sourceDetail: { fileRef: '' } }
    return { reads, writes, auth: approveAuth(owner),
      async handle(route, url) {
        if (url.pathname === '/api/question-groups/' + groupId) {
          await route.fulfill({ json: { questionGroup: detail } })
        } else if (url.pathname === '/api/question-groups') {
          const live = resultCards[0]
          const added = storedItems.some(item => item.groupId === live.id)
          await route.fulfill({ json: { questionGroups: [{ ...live, currentDraftPaperId: draftId,
            draftPaperButtonState: added ? 'in_current_draft' : 'add', canAddToDraftPaper: !added }] } })
        } else if (url.pathname === '/api/paper-canonical/consumption') {
          await route.fulfill({ json: papers.get(paperId).consumption })
        } else if (url.pathname === '/api/draft-papers/current') {
          await route.fulfill({ json: url.searchParams.get('summary') ? { draftSummary: { id: draftId, count: storedItems.length + 1 } }
            : fulfilledDraft(storedItems) })
        } else if (url.pathname === '/api/similar-passages') {
          reads.push(url.pathname)
          await route.fulfill({ json: { results: resultCards.map(card => similarResult(card.id, card.title)), groupCards: resultCards,
            poolStats: { totalInPool: resultCards.length, returned: resultCards.length } } })
        } else if (url.pathname === '/api/draft-papers/current/items') {
          const { groupId: id } = route.request().postDataJSON()
          const item = resultItems.find(row => row.groupId === id)
          writes.push(['add', id])
          storedItems = [...storedItems, item]
          await route.fulfill({ json: { ...fulfilledDraft(storedItems), addedItemId: item.id } })
        } else if (route.request().method() === 'DELETE' && url.pathname.startsWith('/api/draft-papers/')) {
          const item = storedItems.find(row => url.pathname.endsWith('/' + row.id))
          writes.push(['undo', item.groupId])
          storedItems = storedItems.filter(row => row !== item)
          await route.fulfill({ json: fulfilledDraft(storedItems) })
        } else return false
        return true
      },
    }
  }, async (page, calls, setup) => {
    const toggle = page.getByRole('button', { name: '相似篇章', exact: true })
    await similarCard(page, resultCards[0].id).waitFor()
    // 开发模式（StrictMode）打开详情会读两次、头一次随即取消；这里管的是收起再展开不重读。
    const similarReads = setup.reads.length
    for (const candidate of resultCards) {
      const card = similarCard(page, candidate.id)
      await card.getByRole('button', { name: '加入草稿卷', exact: true }).click()
      await card.getByRole('link', { name: '已加入，打开草稿卷' }).waitFor()
      await card.getByRole('button', { name: '撤回', exact: true }).click()
      await card.getByRole('button', { name: '加入草稿卷', exact: true }).waitFor()
      await toggle.click()
      await card.waitFor({ state: 'detached' })
      await toggle.click()
      await card.getByRole('button', { name: '加入草稿卷', exact: true }).waitFor()
    }
    assert.equal(setup.reads.length, similarReads, '收起再展开又读了一次相似篇章')
    assert.deepEqual(setup.writes, resultCards.flatMap(card => [['add', card.id], ['undo', card.id]]))
  }, '?view=detail&groupId=' + groupId)

  for (const [parameter, value] of [['version', version], ['reviewRevision', revision]]) {
    await scenario('BUB-356 second dictionary word retains ' + parameter, () => ({
      auth: approveAuth(owner),
      open: route => fixture(route, owner, 'Original sentence paper', reviewOpen),
      async handle(route, url) {
        if (url.pathname !== '/api/paper-dictionary/search') return false
        await route.fulfill({ json: { entryId: 'fixture-second-word' } })
        return true
      },
    }), async (page, calls) => {
      await page.getByRole('textbox', { name: '查单词或短语' }).fill('second')
      await page.getByRole('button', { name: '查词', exact: true }).click()
      await page.waitForURL(url => url.searchParams.get('w') === 'fixture-second-word')
      assert.equal(new URL(page.url()).searchParams.get(parameter), value)
      const back = page.getByRole('link', { name: '回到原句' })
      assert.equal(new URL(await back.getAttribute('href'), page.url()).searchParams.get(parameter), value)
      await back.click()
      await ready(page, 'Original sentence paper')
      assert.equal(calls.open, 1)
    }, '?' + new URLSearchParams({ view: 'word', w: 'fixture-first-word', paperId, [parameter]: value, focusGroupId: groupId }))
  }

  await scenario('BUB-356 rejected add reconciles stale membership without corpus', () => {
    const started = deferred(), release = deferred(), reads = []
    const existingItem = { id: 'existing-other-item', groupId: otherGroup.groupId }
    const existing = { ...groupCard(otherGroup.groupId, otherPaperId, 'Existing member'), currentDraftPaperId: draftId,
      draftPaperButtonState: 'in_current_draft', canAddToDraftPaper: false }
    return { started, release, reads, auth: approveAuth(owner),
      open: (route, attempt) => fixture(route, owner, 'Asset title', { ...reviewOpen,
        draftSummary: { id: draftId, count: 1 }, groupCards: attempt === 1 ? [currentGroup] : [existing] }),
      async handle(route, url) {
        if (url.pathname === '/api/draft-papers/current/items') {
          started.resolve()
          await release.promise
          await route.fulfill({ status: 422, json: { code: 'group_unavailable' } })
        } else if (url.pathname === '/api/draft-papers/current') {
          reads.push(url.search)
          await route.fulfill({ json: { draftPaper: draft(existingItem) } })
        } else if (url.pathname === '/api/question-groups') {
          reads.push('unexpected corpus')
          await route.fulfill({ json: { questionGroups: [] } })
        } else return false
        return true
      },
    }
  }, async (page, calls, setup) => {
    const dock = page.locator('.paper-browse-group-dock')
    let offeredAdd
    try {
      await ready(page, 'Scoped paper title')
      await dock.getByRole('button', { name: '加入草稿卷', exact: true }).click()
      await within(setup.started.promise, 'pending write that will fail')
      await navigate(page, '?' + new URLSearchParams({ view: 'paper-browse', paperId: otherPaperId, version, focusGroupId: otherGroup.groupId }))
      await ready(page, 'Existing member', 7)
      await tick(page)
      const add = dock.getByRole('button', { name: '加入草稿卷', exact: true })
      offeredAdd = await add.count() === 1 && await add.isEnabled()
    } finally { setup.release.resolve() }
    assert.equal(offeredAdd, false, 'an unknown membership must not offer add')
    await dock.getByRole('link', { name: '已加入，打开草稿卷' }).waitFor()
    assert.equal(setup.reads.length, 1)
    assert.notEqual(setup.reads[0], 'unexpected corpus')
  }, { version, focusGroupId: groupId })

  await scenario('BUB-356 revision change isolates previous screen and does not fetch products', page => {
    const started = deferred(), release = deferred(), products = []
    page.on('request', request => {
      const uri = new URL(request.url())
      if (/\/(product-review|products|pdf-products)$/.test(uri.pathname)) products.push(uri.pathname)
    })
    return { started, release, products, auth: approveAuth(owner),
      open: async (route, attempt) => {
        if (attempt === 1) return fixture(route, owner, 'First revision content', reviewOpen)
        started.resolve()
        await release.promise
        return route.fulfill({ status: 404, json: { code: 'PUBLICATION_NOT_FOUND' } })
      },
    }
  }, async (page, calls, setup) => {
    try {
      await ready(page, 'First revision content')
      await navigate(page, '?' + new URLSearchParams({ view: 'paper-browse', paperId,
        reviewRevision: 'rev-00000000-0000-4000-8000-000000000002' }))
      await within(setup.started.promise, 'second revision open')
      await tick(page)
      assert.equal(await cards(page).count(), 0)
      assert.deepEqual(setup.products, [])
    } finally { setup.release.resolve() }
    await page.locator('[data-error-reason*="PUBLICATION_NOT_FOUND"]').waitFor()
    assert.equal(await cards(page).count(), 0)
  }, { reviewRevision: revision })

  for (const entry of ['?view=admin', '?view=paper-browse']) {
    await scenario('BUB-356 home fallback starts its own reads ' + entry, () => {
      const groups = deferred()
      return { groups, auth: approveAuth(member),
        async handle(route, url) {
          if (url.pathname === '/api/question-groups') {
            await route.fulfill({ json: { questionGroups: [] } })
            groups.resolve()
          } else return false
          return true
        },
      }
    }, async (page, calls, setup) => {
      await page.locator('.app-shell.home-mode-ai').waitFor()
      await within(setup.groups.promise, 'fallback corpus read for ' + entry)
      await page.locator('input.concierge-intent-input:not([disabled])').waitFor()
      assert.equal(calls.open, 0)
    }, entry)
  }

  await scenario('BUB-356 detail existing member before its draft summary', () => {
    const summaryStarted = deferred(), releaseSummary = deferred()
    const releaseCurrent = deferred()
    const reads = []
    const candidate = { ...resultCards[1], currentDraftPaperId: draftId,
      draftPaperButtonState: 'in_current_draft', canAddToDraftPaper: false }
    const detail = { ...currentGroup, source: 'Fixture', sourceType: 'real_exam', questionCount: 3,
      paperSurfaceHref: '?view=paper-intelligence&paperId=' + paperId + '&groupId=' + groupId,
      canEdit: false, questions: [], passage: { title: 'Fixture passage', wordCount: 0, materialText: '' },
      sourceDetail: { fileRef: '' } }
    return { summaryStarted, releaseSummary, releaseCurrent, reads, auth: approveAuth(owner),
      async handle(route, url) {
        if (url.pathname === '/api/question-groups/' + groupId) {
          await route.fulfill({ json: { questionGroup: detail } })
        } else if (url.pathname === '/api/question-groups') {
          reads.push('corpus')
          await route.fulfill({ json: { questionGroups: [] } })
        } else if (url.pathname === '/api/paper-canonical/consumption') {
          await route.fulfill({ json: papers.get(paperId).consumption })
        } else if (url.pathname === '/api/draft-papers/current' && url.searchParams.get('summary') === '1') {
          reads.push('summary')
          summaryStarted.resolve()
          await releaseSummary.promise
          await route.fulfill({ json: { draftSummary: { id: draftId, count: 1 } } }).catch(() => {})
        } else if (url.pathname === '/api/draft-papers/current') {
          reads.push('current')
          await releaseCurrent.promise
          await route.fulfill({ json: { draftPaper: draft(resultItems[1]) } }).catch(() => {})
        } else if (url.pathname === '/api/similar-passages') {
          reads.push('similar')
          await route.fulfill({ json: { results: [similarResult(candidate.id, candidate.title)], groupCards: [candidate],
            poolStats: { totalInPool: 1, returned: 1 } } })
        } else return false
        return true
      },
    }
  }, async (page, calls, setup) => {
    const toggle = page.getByRole('button', { name: '相似篇章', exact: true })
    const card = similarCard(page, resultCards[1].id)
    let offeredAdd = false
    let corpusReads = 0
    try {
      await within(setup.summaryStarted.promise, 'draft summary first request')
      await card.waitFor()
      corpusReads = setup.reads.filter(item => item === 'corpus').length
      offeredAdd = await card.getByRole('button', { name: '加入草稿卷', exact: true }).count() > 0
      // Before the summary, the fallback must also avoid opening an unconfirmed draft.
      assert.equal(await card.getByRole('link', { name: '已加入，打开草稿卷' }).count(), 0)
    } finally {
      setup.releaseSummary.resolve()
      setup.releaseCurrent.resolve()
    }
    await page.getByRole('button', { name: '草稿卷（1 组）：打开草稿卷' }).waitFor()
    assert.equal(offeredAdd, false, 'unconfirmed detail result offered to add an existing member')
    await card.getByRole('link', { name: '已加入，打开草稿卷' }).waitFor()
    const similarReads = setup.reads.filter(item => item === 'similar').length
    await toggle.click()
    await card.waitFor({ state: 'detached' })
    await toggle.click()
    await card.getByRole('link', { name: '已加入，打开草稿卷' }).waitFor()
    assert.equal(setup.reads.filter(item => item === 'similar').length, similarReads)
    assert.equal(setup.reads.filter(item => item === 'current').length, 1)
    assert.ok(corpusReads > 0)
    assert.equal(setup.reads.filter(item => item === 'corpus').length, corpusReads)
  }, '?view=detail&groupId=' + groupId)

  await scenario('BUB-356 late open respects already confirmed empty draft', () => {
    const writeStarted = deferred(), releaseWrite = deferred(), openStarted = deferred(), releaseOpen = deferred()
    const reads = []
    return { writeStarted, releaseWrite, openStarted, releaseOpen, reads, auth: approveAuth(owner),
      open: async (route, attempt) => {
        const data = { ...reviewOpen, draftSummary: null,
          groupCards: attempt === 1 ? initialData.groupCards : [groupCard(otherGroup.groupId, otherPaperId, 'Late empty open')] }
        if (attempt > 1) {
          openStarted.resolve()
          await releaseOpen.promise
        }
        return fixture(route, owner, 'Asset title', data)
      },
      async handle(route, url) {
        if (url.pathname === '/api/draft-papers/current/items') {
          writeStarted.resolve()
          await releaseWrite.promise
          await route.fulfill({ status: 404, json: { code: 'group_unavailable' } })
        } else if (url.pathname === '/api/draft-papers/current') {
          if (url.searchParams.get('summary') === '1') {
            reads.push('summary')
            await route.fulfill({ json: { draftSummary: null } })
          } else {
            reads.push('current')
            await route.fulfill({ status: 404, json: { code: 'draft_not_found' } })
          }
        } else if (url.pathname === '/api/question-groups') {
          reads.push('unexpected corpus')
          await route.fulfill({ json: { questionGroups: [] } })
        } else return false
        return true
      },
    }
  }, async (page, calls, setup) => {
    const dock = page.locator('.paper-browse-group-dock')
    try {
      await ready(page, 'Scoped paper title')
      await dock.getByRole('button', { name: '加入草稿卷', exact: true }).click()
      await within(setup.writeStarted.promise, 'first write about to fail')
      await navigate(page, '?' + new URLSearchParams({ view: 'paper-browse', paperId: otherPaperId, version, focusGroupId: otherGroup.groupId }))
      await within(setup.openStarted.promise, 'slow in-write open')
      const summary = page.waitForResponse(response => {
        const url = new URL(response.url())
        return url.pathname === '/api/draft-papers/current' && url.searchParams.get('summary') === '1'
      })
      setup.releaseWrite.resolve()
      assert.equal(await (await summary).finished(), null)
      await tick(page)
      assert.deepEqual(setup.reads, ['current', 'summary'])
    } finally {
      setup.releaseWrite.resolve()
      setup.releaseOpen.resolve()
    }
    await ready(page, 'Late empty open', 7)
    const add = dock.getByRole('button', { name: '加入草稿卷', exact: true })
    await add.waitFor()
    assert.equal(await add.isEnabled(), true)
    assert.deepEqual(setup.reads, ['current', 'summary'])
    assert.deepEqual(calls, { auth: 1, open: 2, agent: 0 })
  }, { version, focusGroupId: groupId })

  for (const [order, label] of [
    ['corpus-first', 'unconfirmed corpus cannot expose add'],
    ['similar-first', 'rejected detail add reconciles its pending member'],
    ['rejection-first', 'direct-read reconciles a similar result arriving after rejection'],
    ['removed-elsewhere', 'direct-read rejects a similar snapshot taken before external removal'],
    ['confirmed-first', 'direct-read keeps the confirmed summary fast path'],
    ['temporary-read', 'direct-read leaves temporary failure disabled without retry'],
  ]) {
    const addFails = order === 'similar-first' || order === 'rejection-first'
    await scenario('BUB-356 BUB-357 ' + label, () => {
      const summaryStarted = deferred(), releaseSummary = deferred(), releaseCorpus = deferred()
      const similarStarted = deferred(), releaseSimilar = deferred()
      const currentStarted = deferred(), releaseCurrent = deferred()
      const reads = []
      let member = true
      const candidate = { ...resultCards[1], currentDraftPaperId: draftId,
        draftPaperButtonState: 'in_current_draft', canAddToDraftPaper: false }
      const detail = { ...currentGroup, currentDraftPaperId: null, source: 'Fixture', sourceType: 'real_exam', questionCount: 3,
        paperSurfaceHref: '?view=paper-intelligence&paperId=' + paperId + '&groupId=' + groupId,
        canEdit: false, questions: [], passage: { title: 'Fixture passage', wordCount: 0, materialText: '' },
        sourceDetail: { fileRef: '' } }
      return { reads, summaryStarted, releaseSummary, releaseCorpus, similarStarted, releaseSimilar,
        currentStarted, releaseCurrent,
        removeElsewhere: () => { member = false }, auth: approveAuth(owner),
        async handle(route, url) {
          if (url.pathname === '/api/question-groups/' + groupId) {
            await route.fulfill({ json: { questionGroup: detail } })
          } else if (url.pathname === '/api/question-groups') {
            reads.push('corpus')
            await releaseCorpus.promise
            const live = member ? candidate : { ...candidate, draftPaperButtonState: 'add', canAddToDraftPaper: true }
            await route.fulfill({ json: { questionGroups: addFails ? [] : [live] } }).catch(() => {})
          } else if (url.pathname === '/api/paper-canonical/consumption') {
            await route.fulfill({ json: papers.get(paperId).consumption })
          } else if (url.pathname === '/api/draft-papers/current') {
            if (url.searchParams.get('summary') === '1') {
              reads.push('summary')
              summaryStarted.resolve()
              await releaseSummary.promise
              await route.fulfill({ json: { draftSummary: { id: draftId, count: Number(member) } } }).catch(() => {})
            } else {
              reads.push('current')
              currentStarted.resolve()
              await releaseCurrent.promise
              await route.fulfill(order === 'temporary-read'
                ? { status: 503, json: { code: 'temporarily_unavailable' } }
                : { json: { draftPaper: draft(...(member ? [resultItems[1]] : [])) } }).catch(() => {})
            }
          } else if (url.pathname === '/api/similar-passages') {
            reads.push('similar')
            similarStarted.resolve()
            if (order === 'rejection-first' || order === 'removed-elsewhere') await releaseSimilar.promise
            await route.fulfill({ json: { results: [similarResult(candidate.id, candidate.title)], groupCards: [candidate],
              poolStats: { totalInPool: 1, returned: 1 } } })
          } else if (url.pathname === '/api/draft-papers/current/items' && addFails) {
            assert.equal(route.request().postDataJSON().groupId, groupId)
            reads.push('write')
            await route.fulfill({ status: 422, json: { code: 'group_unavailable' } })
          } else return false
          return true
        },
      }
    }, async (page, calls, setup) => {
      const toggle = page.getByRole('button', { name: '相似篇章', exact: true })
      const card = similarCard(page, resultCards[1].id)
      const disabled = card.getByRole('button', { name: '暂不可组卷', exact: true })
      const opened = card.getByRole('link', { name: '已加入，打开草稿卷' })
      const add = card.getByRole('button', { name: '加入草稿卷', exact: true })
      let temporaryRead
      let corpusCount
      async function rejectAdd() {
        const rejected = page.waitForResponse(response => new URL(response.url()).pathname === '/api/draft-papers/current/items')
        const topAdd = page.locator('.peek-actions').getByRole('button', { name: '加入草稿卷', exact: true })
        await topAdd.click()
        const response = await rejected
        assert.equal(response.status(), 422)
        assert.equal(await response.finished(), null)
        await page.locator('.peek-actions [role="alert"]').waitFor()
      }
      try {
        await within(setup.summaryStarted.promise, 'initial summary held')
        if (order === 'confirmed-first') {
          setup.releaseSummary.resolve()
          await page.getByRole('button', { name: '草稿卷（1 组）：打开草稿卷' }).waitFor()
        }
        if (order === 'rejection-first' || order === 'removed-elsewhere') {
          await within(setup.similarStarted.promise, 'old similar read is in flight')
          if (order === 'rejection-first') await rejectAdd()
          else setup.removeElsewhere()
          setup.releaseSimilar.resolve()
        }
        if (order === 'confirmed-first') await opened.waitFor()
        else {
          await disabled.waitFor()
          assert.equal(await disabled.isDisabled(), true)
          await within(setup.currentStarted.promise, 'first bounded current-draft read')
        }
        const corpus = page.waitForResponse(response => new URL(response.url()).pathname === '/api/question-groups')
        corpusCount = setup.reads.filter(read => read === 'corpus').length
        setup.releaseCorpus.resolve()
        assert.equal(await (await corpus).finished(), null)
        await tick(page)
        if (order === 'similar-first') {
          await rejectAdd()
        } else if (order !== 'confirmed-first') {
          assert.equal(await disabled.count(), 1, 'unconfirmed corpus hid the protected disabled action')
          assert.equal(await card.getByRole('button', { name: '加入草稿卷', exact: true }).count(), 0)
          assert.equal(await opened.count(), 0)
        }
        if (order === 'temporary-read') temporaryRead = page.waitForResponse(response => {
          const url = new URL(response.url())
          return url.pathname === '/api/draft-papers/current' && !url.searchParams.has('summary')
        })
      } finally {
        setup.releaseSimilar.resolve()
        setup.releaseCorpus.resolve()
        setup.releaseSummary.resolve()
        setup.releaseCurrent.resolve()
      }
      if (temporaryRead) {
        const response = await temporaryRead
        assert.equal(response.status(), 503)
        assert.equal(await response.finished(), null)
      }
      const expectedAction = order === 'temporary-read' ? disabled : order === 'removed-elsewhere' ? add : opened
      await expectedAction.waitFor()
      const similarReads = setup.reads.filter(read => read === 'similar').length
      await toggle.click()
      await card.waitFor({ state: 'detached' })
      await toggle.click()
      await expectedAction.waitFor()
      if (temporaryRead) {
        assert.equal(await add.count(), 0)
        assert.equal(await opened.count(), 0)
      }
      assert.equal(setup.reads.filter(read => read === 'corpus').length, corpusCount)
      assert.equal(setup.reads.filter(read => read === 'similar').length, similarReads)
      const currentCount = order === 'similar-first' ? 2 : order === 'confirmed-first' ? 0 : 1
      assert.equal(setup.reads.filter(read => read === 'current').length, currentCount)
    }, '?view=detail&groupId=' + groupId)
  }

} finally {
  await browser.close()
  await server.close()
}
