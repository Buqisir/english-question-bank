#!/usr/bin/env node
// B9 (health check 2026-12-09): the shared Chromium render queue had no length
// limit, no wait limit and no cancellation. Independently guards, with a fake
// browser: a full queue refuses at once; a ticket waiting too long gives up and
// never renders; a ticket whose client disconnected (request signal from
// observability.mjs, or an explicit signal) is dropped and never renders; a
// render that already started finishes even if its client leaves; refusals map
// to a retryable 503 in Chinese; the queue counters return to zero.
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'

const require = createRequire(new URL('../server/package.json', import.meta.url))
const playwright = require('playwright-core')
const browser = {
  isConnected: () => true,
  on() {},
  async newContext() { return { newPage: async () => ({ close: async () => {}, isClosed: () => false }) } },
  async close() {},
}
playwright.chromium = { launch: async () => browser }
const { withChromiumPage, closeChromiumPool, chromiumPoolStatus, setChromiumQueueLimits } =
  await import('../server/draft-paper/chromiumPool.mjs')
const { transientErrorResponse } = await import('../server/renderErrors.mjs')
const { observeRequest, currentRequestSignal } = await import('../server/observability.mjs')

const deferred = () => {
  let resolve
  const promise = new Promise((done) => { resolve = done })
  return { promise, resolve }
}
const code = error => error?.code
let passed = 0
const check = (name, condition) => { assert.ok(condition, name); passed += 1; console.log(`ok - ${name}`) }
const originalLog = console.log
const quiet = async (action) => {
  console.log = (line, ...rest) => { if (!String(line).startsWith('{')) originalLog(line, ...rest) }
  try { return await action() } finally { console.log = originalLog }
}

// The pool's wait timers are unref'd (they never hold a server open); keep this script alive.
const keepAlive = setInterval(() => {}, 1_000)
try {
  await quiet(async () => {
    // 1. A full queue refuses at once.
    setChromiumQueueLimits({ maxWaiting: 2, waitTimeoutMs: 10_000 })
    const gate = deferred()
    const ran = []
    const running = withChromiumPage(async () => { ran.push('running'); await gate.promise; return 'done' })
    await new Promise(resolve => setTimeout(resolve, 20))
    const queued = [1, 2].map(index => withChromiumPage(async () => { ran.push(index); return index }))
    const refused = await withChromiumPage(async () => { ran.push('refused') }).catch(error => error)
    check('a full queue refuses with RENDERER_BUSY', code(refused) === 'RENDERER_BUSY')
    check('the status shows the waiting tickets', chromiumPoolStatus().queue === 3)
    gate.resolve()
    check('queued tickets still run in order', (await running) === 'done' && (await Promise.all(queued)).join() === '1,2')
    check('the refused ticket never ran', !ran.includes('refused'))

    // 2. Waiting too long gives up; the ticket never renders and the queue moves on.
    setChromiumQueueLimits({ maxWaiting: 4, waitTimeoutMs: 50 })
    const slow = deferred()
    const blocker = withChromiumPage(async () => { await slow.promise })
    const started = performance.now()
    const late = await withChromiumPage(async () => { ran.push('late') }).catch(error => error)
    check('a ticket waiting past its limit fails as RENDERER_BUSY', code(late) === 'RENDERER_BUSY')
    check('the caller hears at the time limit, not when the queue drains', performance.now() - started < 1_000)
    slow.resolve()
    await blocker
    check('the timed-out ticket never rendered', !ran.includes('late'))
    check('the next ticket runs after a timed-out one', (await withChromiumPage(async () => 'next')) === 'next')

    // 3. An explicit signal drops a waiting ticket; a started render finishes.
    setChromiumQueueLimits({ maxWaiting: 4, waitTimeoutMs: 10_000 })
    const hold = deferred()
    const controller = new AbortController()
    const startedTask = withChromiumPage(async () => { controller.abort(); await hold.promise; return 'kept' }, { signal: controller.signal })
    const other = new AbortController()
    const waitingTask = withChromiumPage(async () => { ran.push('cancelled') }, { signal: other.signal })
    other.abort()
    check('a waiting ticket whose client left fails as RENDERER_CANCELLED', code(await waitingTask.catch(error => error)) === 'RENDERER_CANCELLED')
    hold.resolve()
    check('a render that started finishes even if its client leaves', (await startedTask) === 'kept')
    check('the cancelled ticket never rendered', !ran.includes('cancelled'))
    check('an already-aborted signal is refused at once',
      code(await withChromiumPage(async () => {}, { signal: AbortSignal.abort() }).catch(error => error)) === 'RENDERER_CANCELLED')

    // 4. Without an explicit signal, the request's own disconnect drops the ticket.
    const block = deferred()
    const busy = withChromiumPage(async () => { await block.promise })
    let settled
    let shared
    const server = createServer((request, response) => observeRequest(request, response, async () => {
      check('a request has a signal', currentRequestSignal() instanceof AbortSignal)
      settled = withChromiumPage(async () => { ran.push('disconnected') }).then(() => 'ran', error => code(error))
      // A render other requests join (draft preview) opts out with signal: null.
      shared = withChromiumPage(async () => { ran.push('shared') }, { signal: null }).then(() => 'ran', error => code(error))
      await settled
      if (!response.destroyed) response.end('ok')
    }))
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
    const abort = new AbortController()
    const fetching = fetch(`http://127.0.0.1:${server.address().port}/`, { signal: abort.signal }).catch(() => null)
    await new Promise(resolve => setTimeout(resolve, 100))
    abort.abort()
    await fetching
    for (let i = 0; i < 50 && !settled; i++) await new Promise(resolve => setTimeout(resolve, 10))
    check('a client disconnect drops its queued render', (await settled) === 'RENDERER_CANCELLED')
    block.resolve()
    await busy
    server.close()
    check('the disconnected ticket never rendered', !ran.includes('disconnected'))
    check('a shared render (signal: null) survives its first caller leaving', (await shared) === 'ran' && ran.includes('shared'))
    await withChromiumPage(async () => {}) // the dropped tickets release their slots when their turn comes
    check('the queue is empty afterwards', chromiumPoolStatus().queue === 0 && chromiumPoolStatus().oldestWaitMs === 0)
  })

  // 5. Routes answer a retryable 503 in Chinese.
  for (const errorCode of ['RENDERER_BUSY', 'RENDERER_CANCELLED']) {
    const response = await quiet(() => transientErrorResponse(Object.assign(new Error('x'), { code: errorCode })))
    check(`${errorCode} maps to a retryable 503`, response?.status === 503 && response.body.retryable === true
      && response.body.code === errorCode && /[一-鿿]/.test(response.body.error))
  }
  console.log(`PASS chromium queue limits (${passed} checks)`)
} finally {
  clearInterval(keepAlive)
  setChromiumQueueLimits(null)
  await closeChromiumPool()
}
