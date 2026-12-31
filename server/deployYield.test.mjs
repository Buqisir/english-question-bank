// BUB-677: while a deploy waits to restart, no long job starts and those in hand are named; the request
// lapses by itself; only this host can read the list.
import assert from 'node:assert/strict'
import test from 'node:test'
import { createDeployYield, createLongJobsRoute, SERVER_YIELDING } from './deployYield.mjs'
import { heavyWorkHolder, heavyWorkWaiting, waitForPromotionMemoryHeadroom } from './import-review/promotionMemoryGate.mjs'
import { createImportReviewRoutes } from './import-review/importReviewRoutes.mjs'
import { createSenseQueueRoutes } from './paper-dictionary/senseQueueRoutes.mjs'
import { fetchThroughDeploy } from '../scripts/lib/serverYielding.mjs'

const T = 1_000_000
function yielding(request, at = T) {
  const state = { request, at }
  return { state, yields: createDeployYield({ now: () => state.at, startedAt: T - 1000,
    read: () => { if (state.request === undefined) throw new Error('ENOENT'); return typeof state.request === 'string' ? state.request : JSON.stringify(state.request) } }) }
}
const valid = { id: 'one', requestedAt: T, expiresAt: T + 60_000 }

test('a job in hand is listed until it ends, and none starts while yielding', () => {
  const { state, yields } = yielding(undefined)
  const end = yields.begin('publication')
  state.request = valid
  assert.equal(yields.begin('finalize'), null)
  assert.throws(() => yields.assertNotYielding(), { code: SERVER_YIELDING, status: 503, retryable: true })
  state.at += 500
  assert.deepEqual(yields.list(), [{ kind: 'publication', ageMs: 500 }])
  end(); end()
  assert.deepEqual(yields.list(), [])
  state.request = undefined
  assert.equal(typeof yields.begin('finalize'), 'function')
})

test('a lapsed, foreign or broken request does not hold the server back', () => {
  for (const [name, request] of Object.entries({
    'the deploy died': { ...valid, expiresAt: T },
    'made before this process started': { ...valid, requestedAt: T - 1001 },
    'a lease too long to be real': { ...valid, expiresAt: T + 3_600_000 },
    'not JSON': '{', 'null': 'null', 'no id': { ...valid, id: '' }, 'no times': { id: 'one' },
  })) assert.equal(yielding(request).yields.current(), null, name)
  assert.equal(yielding(valid).yields.current().id, 'one')
})

test('the list answers this host only', async () => {
  const { yields } = yielding(valid)
  const ask = async ({ headers = {}, remoteAddress = '127.0.0.1', running = false } = {}) => {
    let answer
    await createLongJobsRoute({ yielding: yields, publicationRunning: async () => running }).handle({
      request: { headers, socket: { remoteAddress } }, response: { setHeader() {} },
      context: { sendJson: (_response, status, body) => { answer = { status, body } } } })
    return answer
  }
  assert.deepEqual(await ask(), { status: 200, body: { yieldId: 'one', jobs: [] } })
  assert.deepEqual((await ask({ running: true })).body.jobs, [{ kind: 'publication', ageMs: null }], 'a publication that outlived its request')
  assert.equal((await ask({ headers: { 'x-forwarded-for': '1.2.3.4' } })).status, 404)
  assert.equal((await ask({ remoteAddress: '10.0.0.8' })).status, 404)
})

test('a job waiting for memory gives way without starting, and counts as waiting meanwhile', async () => {
  let yields = false
  const waiting = waitForPromotionMemoryHeadroom({ heavy: 'publication', blocked: () => 'pdf-upgrade-pack',
    config: { reserveMb: 0, cacheFloorMb: 0, waitMs: 60_000, pollMs: 1 }, sample: () => null,
    assertMayStart: () => { if (yields) throw Object.assign(new Error('yield'), { code: SERVER_YIELDING }) },
    sleep: async () => { assert.equal(heavyWorkWaiting(), true); yields = true } })
  await assert.rejects(waiting, { code: SERVER_YIELDING })
  assert.equal(heavyWorkWaiting(), false)
  assert.equal(heavyWorkHolder(), null)
})

test('the scripts send again only when nothing was started', async () => {
  const answer = (status, code) => new Response(JSON.stringify({ code }), { status })
  let at = 0
  const run = (answers, options = {}) => {
    let calls = 0
    return fetchThroughDeploy(async () => { calls += 1; return answers.length > 1 ? answers.shift() : answers[0].clone() },
      { now: () => at, sleep: async ms => { at += ms }, log() {}, ...options }).then(response => ({ status: response.status, calls }))
  }
  assert.deepEqual(await run([answer(503, 'SERVER_YIELDING'), answer(503, 'SERVER_RESTARTING'), answer(200)]), { status: 200, calls: 3 })
  for (const [status, code] of [[503, 'IMPORT_REVIEW_PROMOTION_MEMORY_BUSY'], [503, undefined], [502, 'SERVER_YIELDING'], [409, 'IMPORT_REVIEW_PROMOTION_UNKNOWN']]) {
    assert.deepEqual(await run([answer(status, code)]), { status, calls: 1 }, `${status} ${code}`)
  }
  assert.deepEqual(await run([new Response('<html>', { status: 503 })]), { status: 503, calls: 1 })
  assert.deepEqual(await run([answer(503, 'SERVER_YIELDING')], { waitMs: 60_000 }), { status: 503, calls: 5 })
})

test('every route that a restart must not cut off says so', () => {
  const path = route => route.pattern.source.replace(/\([^)]*\)/g, ':').replace(/[\\^$]/g, '')
  const routes = [...createImportReviewRoutes({ getStore: () => ({}), agentToken: 'agent', shipToken: 'ship', buildPrintHtml() {}, scopedPublicationEnabled: true }),
    ...createSenseQueueRoutes({ rootDir: '.' })]
  assert.deepEqual(routes.filter(route => route.longJob).map(route => `${route.longJob} ${route.method} ${path(route)}`).sort(), [
    'finalize POST /api/import-agent-reviews/papers/:/revisions/:/proofread-ocr',
    'finalize POST /api/import-agent-reviews/revisions/:/finalize',
    'finalize POST /api/import-reviews/papers/:/revisions/:/confirm-media',
    'finalize POST /api/import-reviews/papers/:/revisions/:/confirm-ocr',
    'pdf-upgrade-pack POST /api/import-agent-reviews/papers/:/pdf-upgrade-pack',
    'publication POST /api/import-agent-reviews/papers/:/promotions',
    'publication POST /api/import-agent-reviews/papers/:/publication-requests/:/redeem',
    'publication POST /api/import-agent-reviews/papers/:/revisions/:/agent-hard-publish',
    'publication POST /api/import-agent-reviews/papers/:/revisions/:/soft-publish',
    'publication POST /api/import-agent-reviews/papers/:/rollbacks/:',
    'publication POST /api/import-reviews/papers/:/revisions/:/publish',
    'publication POST /api/import-reviews/papers/:/rollbacks/:',
    'publication POST /api/import-reviews/papers/:/take-offline',
    'publication POST /api/import-reviews/papers/:/withdraw',
    'sense-write POST /api/paper-dictionary/sense-annotations',
  ])
})
