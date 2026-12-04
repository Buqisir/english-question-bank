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

async function scenario(name, arrange, verify, target = { version }) {
  const page = await browser.newPage()
  page.setDefaultTimeout(10000)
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
      if (setup.handle && await setup.handle(route, url)) return
      if (url.pathname === '/api/question-groups') return route.fulfill({ json: { questionGroups: [] } })
      if (url.pathname === '/api/draft-papers/current') return route.fulfill({ json: { draftSummary: null } })
      return route.fulfill({ status: 404, json: {} })
    })
    await page.route('**/paper-assets/**', route => route.fulfill({ status: 404, body: '' }))
    const search = target ? '?' + new URLSearchParams({ view: 'paper-browse', paperId, ...target }) : ''
    await page.goto(origin + search)
    await verify(page, calls, setup)
    assert.deepEqual(errors, [])
    const screenshots = process.env.EQB_PHASE3_SCREENSHOTS
    if (screenshots) {
      mkdirSync(screenshots, { recursive: true })
      await page.screenshot({ path: path.join(screenshots, name.replace(/[^a-z0-9]+/gi, '-').toLowerCase() + '.png') })
    }
    console.log('PASS', name)
  } finally {
    await page.close()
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
      await page.getByRole('button', { name: '退出', exact: true }).click()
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

  await scenario('scoped first open, draft add and undo, explicit PDF and review retry', () => {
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
          assert.equal(url.searchParams.get('publicationDigest'), papers.get(paperId).consumption.publicationDigest)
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
    await page.getByRole('button', { name: '刷新', exact: true }).click()
    await page.getByRole('button', { name: '复制试卷信息', exact: true }).waitFor()
    await tick(page)
    assert.deepEqual(setup.retries.sort(), ['pdf', 'review'])
    assert.deepEqual(setup.legacyReads, [])
    assert.deepEqual(calls, { auth: 1, open: 1, agent: 0 })
  }, { version, focusGroupId: groupId })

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

    const lectureToggle = page.getByRole('button', { name: '讲评', exact: true })
    const lecturePanel = page.locator('.paper-browse-lecture-panel')
    await lectureToggle.click()
    await lecturePanel.waitFor({ state: 'hidden' })
    assert.equal(new URL(page.url()).searchParams.has('lecture'), false)
    assert.equal(new URL(page.url()).searchParams.has('questionId'), false)
    assert.equal(new URL(page.url()).searchParams.has('similar'), false)
    await lectureToggle.click()
    await lecturePanel.getByText('点左边的题目后，这里显示讲评', { exact: true }).waitFor()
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
    await lecturePanel.getByText('点左边的题目后，这里显示讲评', { exact: true }).waitFor()
    assert.equal(setup.reads.length, 1)
    assert.equal(calls.open, 3)
  }, { version, focusGroupId: groupId, lecture: '1', questionId })

} finally {
  await browser.close()
  await server.close()
}
