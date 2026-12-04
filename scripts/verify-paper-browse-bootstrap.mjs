#!/usr/bin/env node
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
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
const fixture = (route, actor, title) => {
  const id = new URL(route.request().url()).searchParams.get('paperId')
  return fulfillPaperBrowseOpenScreen(route, {
    asset: asset(title, id), consumption: papers.get(id).consumption, actorScope: scope(actor),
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
      if (url.pathname === '/api/question-groups') return route.fulfill({ json: { questionGroups: [] } })
      if (url.pathname === '/api/draft-papers/current') return route.fulfill({ json: { draftSummary: null } })
      return route.fulfill({ status: 404, json: {} })
    })
    await page.route('**/paper-assets/**', route => route.fulfill({ status: 404, body: '' }))
    const search = target ? '?' + new URLSearchParams({ view: 'paper-browse', paperId, ...target }) : ''
    await page.goto(origin + search)
    await verify(page, calls, setup)
    assert.deepEqual(errors, [])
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
} finally {
  await browser.close()
  await server.close()
}
