#!/usr/bin/env node
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createPaperBrowseDraftClock } from '../app/src/auth/paperBrowseBoot.ts'
import { PaperBrowsePrefetch } from '../app/src/features/paper-browse/paperBrowsePrefetch.ts'
import { DraftPaperPrepare } from '../app/src/services/draftPaperPrepare.ts'
import { ApiError, apiFetch, onProtectedAccessDenied } from '../app/src/services/httpClient.ts'

const MiB = 1024 * 1024
const target = (paperId, version = null, reviewRevision = null) => ({ paperId, version, reviewRevision })
const a = target('a'), b = target('b'), c = target('c')
const human = (controller = new AbortController(), role = 'owner', accountKind = 'human', generationNumber = 1) => ({
  authMode: 'enforced', user: { id: 'test-user', role, accountKind }, generation: controller.signal, generationNumber,
})

function arrange(t) {
  let now = 0
  t.mock.timers.enable({ apis: ['setTimeout'] })
  t.mock.method(performance, 'now', () => now)
  const advance = ms => { now += ms; t.mock.timers.tick(ms) }
  const clock = createPaperBrowseDraftClock()
  const auth = new AbortController()
  const lease = human(auth)
  const requests = []
  const pool = new PaperBrowsePrefetch(clock, (target, lease, signal) =>
    new Promise((resolve, reject) => requests.push({ target, lease, signal, resolve, reject })))
  pool.setLease(lease)
  t.after(() => pool.setLease(null))
  return {
    pool, clock, auth, lease, requests, advance,
    prefetch(target) {
      pool.intent(target, 'row/focus', true)
      advance(80)
      return requests.at(-1)
    },
    claim: (target, signal = new AbortController().signal, actor = lease) => pool.claim(target, actor, signal),
  }
}

test('80 ms intent coalesces focus and pointer, and last exit cancels only an unsent request', t => {
  const { pool, requests, advance, claim } = arrange(t)
  pool.intent(a, 'pointer', true)
  advance(79)
  assert.equal(requests.length, 0)
  pool.intent(a, 'focus', true)
  pool.intent(a, 'pointer', false)
  advance(1)
  assert.equal(requests.length, 1)
  pool.intent(a, 'focus', false)
  assert.equal(requests[0].signal.aborted, false)
  pool.intent(a, 'focus', true)
  pool.intent(b, 'pointer', true)
  pool.intent(b, 'pointer', false)
  advance(80)
  assert.equal(requests.length, 1)
  assert.equal(claim(b), null)
})

test('two unclaimed inflight entries and a single-use transferred response', async t => {
  const { pool, prefetch, claim, clock } = arrange(t)
  const first = prefetch(a)
  const second = prefetch(b)
  const third = prefetch(c)
  assert.equal(first.signal.aborted, true)
  assert.equal(second.signal.aborted, false)
  assert.equal(third.signal.aborted, false)
  const transfer = claim(b)
  assert.ok(transfer)
  assert.equal(claim(b), null)
  assert.equal(transfer.draftRead.revision, 0)
  clock.revision.current++
  clock.pendingWrites++
  pool.invalidateDraft()
  assert.equal(third.signal.aborted, true)
  assert.equal(second.signal.aborted, false)
  const complete = { byteLength: 9 * MiB, body: { complete: 'unsliced' } }
  second.resolve(complete)
  assert.equal(await transfer.result, complete)
  transfer.release()
  first.resolve({ byteLength: 1 })
  await Promise.resolve()
  assert.equal(claim(a), null)
})

test('ready entries expire actively at 2 seconds and are limited by count and byte budget', async t => {
  const { prefetch, claim, advance } = arrange(t)
  const finish = async (target, bytes) => {
    prefetch(target).resolve({ byteLength: bytes, payload: ['all', 'content'] })
    await Promise.resolve()
  }
  const latest = target('latest')
  await finish(a, 1)
  await finish(b, 1)
  await finish(c, 1)
  assert.equal(claim(a), null)
  assert.ok(claim(b))
  await finish(a, 7 * MiB)
  await finish(latest, 7 * MiB)
  assert.equal(claim(a), null)
  const kept = claim(latest)
  assert.deepEqual((await kept.result).payload, ['all', 'content'])
  kept.release()
  assert.equal(claim(latest), null)
  await finish(a, 8 * MiB + 1)
  assert.equal(claim(a), null)
  await finish(b, 8 * MiB)
  advance(1999)
  assert.ok(claim(b))
  await finish(c, 1)
  advance(2000)
  assert.equal(claim(c), null)
})

test('claims bind scope and full target; publication, navigation and auth invalidate in-flight handoffs', t => {
  const { pool, prefetch, claim, auth, lease } = arrange(t)
  const history = target('a', 'v2')
  const review = target('a', null, 'rev-00000000-0000-4000-8000-000000000001')
  const old = prefetch(history)
  assert.equal(claim(a), null)
  assert.equal(claim(review), null)
  assert.equal(claim(history, new AbortController().signal, human(auth, 'member')), null)
  const claimed = claim(history)
  assert.ok(claimed)
  pool.invalidatePaper('a')
  assert.equal(old.signal.aborted, true)
  const draft = prefetch(review)
  const navigation = new AbortController()
  assert.ok(claim(review, navigation.signal))
  navigation.abort()
  assert.equal(draft.signal.aborted, true)
  const other = prefetch(b)
  assert.ok(claim(b))
  auth.abort()
  assert.equal(other.signal.aborted, true)
  pool.setLease(human(new AbortController(), 'member', 'human', 2))
  assert.equal(claim(b, new AbortController().signal, lease), null)
  assert.equal(prefetch(b).lease.user.role, 'member')
  pool.setLease(human(new AbortController(), 'owner', 'import_agent', 3))
  const excluded = prefetch(c)
  assert.equal(excluded.target, b)
})

test('known permission or paper failures retire associated work, late responses cannot refill', async t => {
  const { pool, prefetch, claim, lease } = arrange(t)
  const first = prefetch(a)
  const second = prefetch(b)
  first.reject(new ApiError(404))
  await Promise.resolve()
  assert.equal(claim(a), null)
  assert.equal(second.signal.aborted, false)
  const transfer = claim(b)
  pool.noteFailure(lease, 'other', new ApiError(403))
  assert.equal(transfer.signal.aborted, true)
  second.resolve({ byteLength: 1 })
  await Promise.resolve()
  assert.equal(claim(b), null)
  const third = prefetch(c)
  pool.noteFailure(lease, 'other', new ApiError(401))
  assert.equal(third.signal.aborted, true)
  const stale = prefetch(b)
  pool.leaveList(null)
  stale.resolve({ byteLength: 1 })
  await Promise.resolve()
  assert.equal(claim(b), null)
})

test('an old draft revision is never retained, and pending writes suppress intent', async t => {
  const { clock, pool, prefetch, requests, claim } = arrange(t)
  const old = prefetch(a)
  clock.revision.current++
  old.resolve({ byteLength: 1 })
  await Promise.resolve()
  assert.equal(claim(a), null)
  clock.pendingWrites++
  prefetch(b)
  assert.equal(requests.length, 1)
  clock.pendingWrites--
  prefetch(b)
  assert.equal(requests.length, 2)
  pool.invalidateDraft()
  assert.equal(requests[1].signal.aborted, true)
})

test('access denial uses the lease when the HTTP request began', async t => {
  const { pool, lease, prefetch } = arrange(t)
  const origin = 'https://app.example'
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window')
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { location: { origin } } })
  t.after(() => {
    if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow)
    else delete globalThis.window
  })
  const approvals = []
  t.mock.method(globalThis, 'fetch', () => new Promise(resolve => approvals.push(resolve)))
  function deny(status, url) {
    const response = new Response(null, { status })
    Object.defineProperty(response, 'url', { value: url })
    approvals.shift()(response)
  }

  const stopOld = onProtectedAccessDenied(() => pool.invalidateAccess(lease))
  const older = apiFetch('/api/similar-passages')
  stopOld()
  const member = human(new AbortController(), 'member', 'human', 2)
  pool.setLease(member)
  t.after(onProtectedAccessDenied(() => pool.invalidateAccess(member)))
  const fresh = prefetch(a)
  deny(401, origin + '/api/similar-passages')
  assert.equal((await older).status, 401)
  assert.equal(fresh.signal.aborted, false, 'a rejected request from the previous lease cannot clear the fresh pool')

  for (const url of [origin + '/api/public/listening-notebooks/fixture', origin + '/api/auth/me',
    'https://elsewhere.example/api/question-groups']) {
    const excluded = apiFetch(url)
    deny(403, url)
    assert.equal((await excluded).status, 403)
    assert.equal(fresh.signal.aborted, false)
  }

  const rejected = apiFetch('/api/similar-passages')
  deny(403, origin + '/api/similar-passages')
  assert.equal((await rejected).status, 403)
  assert.equal(fresh.signal.aborted, true)
})

// 先备好一套卷（BUB-326）：只问眼前这一套，服务器忙时过一会儿再问，不成也不出声。
function arrangePrepare(t, answer) {
  let now = 0
  t.mock.timers.enable({ apis: ['setTimeout'] })
  t.mock.method(Date, 'now', () => now)
  const asked = []
  const prepare = new DraftPaperPrepare(async paperId => { asked.push(paperId); return answer(asked.length) })
  const advance = async ms => { now += ms; t.mock.timers.tick(ms); for (let n = 0; n < 5; n += 1) await Promise.resolve() }
  return { prepare, asked, advance }
}

test('opening many papers in a row asks the server only for the one that stays open', async t => {
  const { prepare, asked, advance } = arrangePrepare(t, () => 'started')
  for (const id of ['a', 'b', 'c']) { const leave = prepare.want(id); await advance(200); leave() }
  const leave = prepare.want('d')
  await advance(400)
  assert.deepEqual(asked, ['d'])
  leave()
  prepare.want('d')
  await advance(5_000)
  assert.deepEqual(asked, ['d'], 'asked again while still fresh')
  prepare.want('d')
  await advance(10 * 60_000)
  prepare.want('d')
  await advance(400)
  assert.deepEqual(asked, ['d', 'd'])
})

test('a busy server is asked again only while the paper stays open, and not forever', async t => {
  const { prepare, asked, advance } = arrangePrepare(t, () => 'busy')
  const leave = prepare.want('a')
  await advance(400)
  await advance(1_500)
  assert.equal(asked.length, 2)
  leave()
  await advance(10_000)
  assert.equal(asked.length, 2)
  prepare.want('b')
  for (let n = 0; n < 20; n += 1) await advance(1_500)
  assert.equal(asked.filter(id => id === 'b').length, 6)
})

test('a failed ask stays quiet and is tried again next time the paper opens', async t => {
  const { prepare, asked, advance } = arrangePrepare(t, n => { if (n === 1) throw new Error('offline'); return 'started' })
  prepare.want('a')()
  const leave = prepare.want('a')
  await advance(400)
  leave()
  prepare.want('a')
  await advance(400)
  assert.deepEqual(asked, ['a', 'a'])
})
