// draft-desk-b step1 (MF-2/MF-6, plan.md "步1 — 服务器分页渲染器 + 实例池"):
// a single resident headless-Chromium instance shared by every server-side
// pagination render. This cut explicitly does NOT build a real multi-browser
// pool ("本刀=单实例常驻即可，不用真"池"") — that is future scope only if
// render concurrency ever needs it.
//
// Lifecycle contract:
//   - lazy launch: no Chromium process spawns until the first acquire()
//   - crash auto-restart: a `disconnected` browser event (crash / OOM-kill /
//     manual close) drops the cached instance; the NEXT acquire() detects
//     the gap and relaunches. There is no background health-check timer —
//     detection is lazy, on next use, per plan.md "崩溃自动重启（下次请求
//     触发重连）".
//   - process exit cleanup: `process.on('exit', ...)` best-effort closes the
//     browser so no orphaned Chromium process outlives this Node process.
//     Deliberately NOT a SIGINT/SIGTERM handler — this repo's server
//     (server/api.mjs) registers no signal handlers of its own today, and
//     Node's default SIGINT/SIGTERM disposition already routes through
//     `process.exit()` (which fires 'exit'); adding our own SIGINT/SIGTERM
//     listener would override that default and take over process shutdown
//     semantics for the whole server process — out of scope for a
//     self-contained step1 module. `closeChromiumPool()` below is the
//     explicit, awaitable close for callers (route-layer graceful shutdown,
//     verify scripts) that need a clean guaranteed close instead of the
//     best-effort exit hook.
//   - serial render queue: every acquire() ticket runs strictly after the
//     previous one settles (success OR failure) — never concurrently. Two
//     pages of the SAME browser instance running paged.js pagination at once
//     is untested territory this cut deliberately avoids; serializing is a
//     simple, deliberate contract, not a perf ceiling (queue wait time is
//     the real backpressure signal if it ever needs revisiting).
//   - fully async: chromium.launch/newPage/close are all awaited. No
//     execFileSync anywhere in this module — synchronous subprocess calls
//     block the whole Node event loop, which is exactly what this rewrite
//     replaces (draftPaperStore.mjs's Vivliostyle CLI line still uses
//     execFileSync; this module must not repeat that for the new engine).
//
// Latency budget (spike-gate-dp1.md): chromium.launch() cold ~120-265ms;
// this module amortizes that cost across every render after the first by
// keeping the browser resident.

import { createRequire } from 'node:module'
import { milliseconds } from './paginationTiming.mjs'
import { currentRequestFields, currentRequestSignal, errorFields, logError, logEvent } from '../observability.mjs'

const require = createRequire(import.meta.url)

let browser = null // resident Chromium instance, or null if not launched / disconnected
let context = null // resident BrowserContext reused by every render (see launchBrowser() below)
let queue = Promise.resolve() // settles (never rejects) once the previously-enqueued render finishes
let exitHookRegistered = false

// BUB-323 A4: lifecycle state for logs and the deep health check.
let pending = 0 // tickets enqueued and not yet settled (running one included)
const waiting = new Set() // enqueue times (performance.now()) of tickets not yet started
let launchedAt = null
let lastLaunchError = null // { at, code } of the latest failed launch, cleared by a good launch
let lastUnexpectedDisconnectAt = null // cleared by the next good launch
let closingIntentionally = false
// BUB-325: one page kept across draft preview renders. Its paper fonts and
// paged.js stay loaded, which took ~550 ms of every render on a fresh page.
// Replaced after RESIDENT_PAGE_MAX_USES renders, after any failure, and with
// its context. Renders are serialized by `queue`, so one page is enough.
const RESIDENT_PAGE_MAX_USES = 40
let residentPage = null
let residentContext = null
let residentUses = 0

// B9 (health check 2026-12-09): the queue had no length limit, no wait limit
// and no cancellation. A ticket that has not started yet is now refused when
// too many are waiting, given up after waiting too long, and dropped when its
// request's client disconnects (the request signal from observability.mjs, or
// an explicit `signal`); all three fail as a retryable 503 (RENDERER_BUSY /
// RENDERER_CANCELLED) without touching the browser. A render that has started
// always runs to the end, so writes the caller already accepted keep their
// durable state. A long export (vocabulary ZIP) takes one ticket per render so
// others interleave; its later tickets drop once its client leaves.
export const CHROMIUM_QUEUE_LIMITS = Object.freeze({ maxWaiting: 16, waitTimeoutMs: 60_000 })
let queueLimits = CHROMIUM_QUEUE_LIMITS
// Test seam: adjust the limits (verify scripts), or restore the defaults with null.
export function setChromiumQueueLimits(limits) {
  queueLimits = limits ? Object.freeze({ ...CHROMIUM_QUEUE_LIMITS, ...limits }) : CHROMIUM_QUEUE_LIMITS
}
function queueError(code, message) {
  // No `status`: routes map these through renderErrors.mjs (503, Chinese, retryable).
  return Object.assign(new Error(message), { code, retryable: true })
}

async function dropResidentPage() {
  const page = residentPage
  residentPage = null
  residentContext = null
  residentUses = 0
  if (page) await page.close().catch(() => {})
}

function registerExitHookOnce() {
  if (exitHookRegistered) return
  exitHookRegistered = true
  process.on('exit', () => {
    // 'exit' handlers are synchronous-only — the event loop is already torn
    // down, so browser.close() (async) cannot be awaited here. This is a
    // best-effort safety net against orphaned Chromium processes, not a
    // substitute for callers using closeChromiumPool() during a controlled
    // shutdown.
    if (browser) {
      try {
        browser.close()
      } catch {
        // best-effort only
      }
    }
  })
}

// BUB-554: the first require of playwright-core compiles its bundle on the
// main thread (~400 ms measured): done at the first PDF, it stalls every request
// in flight. The server calls this once after startup settles instead.
export function preloadChromiumModule() {
  require('playwright-core')
}

async function launchBrowser() {
  const { chromium } = require('playwright-core')
  // All browser-backed routes use the same pinned full Chromium. The explicit
  // channel prevents Playwright from selecting the separately downloaded
  // headless-shell build.
  let launched
  const startedAt = performance.now()
  try {
    // BUB-323 B4: Playwright by default closes the browser as soon as this
    // process gets SIGTERM/SIGINT/SIGHUP, failing in-flight renders with
    // RENDERER_DISCONNECTED. api.mjs's shutdown closes the pool itself after
    // in-flight requests finish. Playwright still kills the browser on process
    // exit. Under systemd this is only half of it: with the default
    // KillMode=control-group, `systemctl restart` also sends SIGTERM to
    // Chromium directly, so deploy/eqb-release.service sets KillMode=mixed.
    // On a host still running the older unit such a render fails as a
    // retryable 503.
    launched = await chromium.launch({
      headless: true, channel: 'chromium', handleSIGTERM: false, handleSIGINT: false, handleSIGHUP: false,
    })
  } catch (error) {
    lastLaunchError = { at: new Date().toISOString(), code: error?.code || error?.name || 'LAUNCH_FAILED' }
    logError('chromium-launch-failed', error, { ms: Math.round(performance.now() - startedAt) })
    // Mark launch failures (missing Chromium binary, crashed before ready, etc.)
    // with the typed renderer-missing code so route handlers (draftPaperRoutes.mjs
    // sendDraftMutationError) map them to 503 "renderer unavailable" rather than
    // 400 "client/data error". The original message (and any Playwright-supplied
    // code) is preserved in the message; only the classifier code is added.
    if (error && typeof error === 'object') error.code = 'RENDERER_MISSING'
    throw error
  }
  launchedAt = Date.now()
  lastLaunchError = null
  lastUnexpectedDisconnectAt = null
  logEvent('chromium-launch', { ms: Math.round(performance.now() - startedAt), queue: pending })
  const thisLaunchAt = launchedAt
  launched.on('disconnected', () => {
    const expected = closingIntentionally || browser !== launched
    if (!expected) lastUnexpectedDisconnectAt = new Date().toISOString()
    logEvent('chromium-disconnected', {
      expected, upS: Math.round((Date.now() - thisLaunchAt) / 1000), queue: pending,
    })
    if (browser === launched) {
      browser = null
      context = null
    }
  })
  registerExitHookOnce()
  return launched
}

async function getContext(timing) {
  if (browser && browser.isConnected() && context) return context
  // Only launch when no live browser is held. Overwriting a still-connected
  // `browser` would drop the module's only reference to a running Chromium
  // process — unreachable by closeChromiumPool(), the exit hook, and the
  // 'disconnected' handler — an orphan that outlives the render that made it.
  if (!browser || !browser.isConnected()) {
    const started = performance.now()
    try {
      browser = await launchBrowser()
    } finally {
      if (timing) timing.chromiumLaunchMs = milliseconds(performance.now() - started)
    }
    context = null
  }
  const active = browser
  try {
    // A resident BrowserContext (created once, reused by every render) instead
    // of calling browser.newPage() per render measurably cuts per-render
    // overhead on the `channel: 'chromium'` build (~150-195ms -> ~85-95ms per
    // page, measured locally) — see paginationRenderer.mjs's latency note.
    // Every render still gets its own fresh Page (created/closed per render by
    // withChromiumPage below); only the context — and with it, the underlying
    // browser-process-level setup cost — is shared. Renders never touch
    // cookies/storage/navigation to a real origin (setContent() on inert
    // HTML strings only), so a shared context has no cross-render leakage.
    context = await active.newContext()
  } catch (error) {
    // A connection-preserving newContext() failure (method-level CDP errors
    // such as Target.createBrowserContext) never fires 'disconnected' and
    // leaves `active` alive with no context. Close it here so the process is
    // never orphaned; the next acquire relaunches cleanly.
    if (browser === active) browser = null
    context = null
    await active.close().catch(() => {})
    throw error
  }
  return context
}

// The failed task's message, code, name and render step; the stack stays with
// the route's own error log.
function failureFields(error) {
  const { error: message, code, name, renderStep } = errorFields(error)
  return { error: message, code, name, renderStep }
}

// Runs `task(page)` against a fresh Chromium page from the resident
// browser/context, serialized behind every previously-enqueued render.
// `task` owns the page for the duration of the call (set content, paginate,
// serialize, PDF — draft-desk-b's locked single-page-produces-both-
// artifacts contract lives in paginationRenderer.mjs, not here); this
// module closes the page afterward regardless of success or failure, except
// a `resident` page (BUB-325), which it keeps for the next draft preview.
export function withChromiumPage(task, {
  timing: callerTiming = null, resident = false, signal = currentRequestSignal(),
} = {}) {
  // BUB-323 A4: every task logs one `chromium-task` line (queue wait, phases,
  // outcome) tagged with the request that enqueued it. Callers that pass their
  // own timing object keep getting it filled in as before.
  const timing = callerTiming || {}
  const requestFields = currentRequestFields()
  const limits = queueLimits
  if (waiting.size >= limits.maxWaiting) {
    logEvent('chromium-task', { ...requestFields, queueAhead: pending, totalMs: 0, ok: false, code: 'RENDERER_BUSY' })
    return Promise.reject(queueError('RENDERER_BUSY', 'Renderer queue is full'))
  }
  if (signal?.aborted) return Promise.reject(queueError('RENDERER_CANCELLED', 'Render request was cancelled'))
  const queuedAt = performance.now()
  const queueAhead = pending
  pending += 1
  waiting.add(queuedAt)
  let ok = false
  let failure = null
  // Set while the ticket waits; settles it early (timeout or cancellation).
  let giveUp = null
  let started = false
  const gaveUp = new Promise((resolve) => { giveUp = resolve })
  const waitTimer = setTimeout(() => giveUp(queueError('RENDERER_BUSY', 'Renderer queue wait timed out')), limits.waitTimeoutMs)
  waitTimer.unref?.()
  const onAbort = () => giveUp(queueError('RENDERER_CANCELLED', 'Render request was cancelled'))
  signal?.addEventListener('abort', onAbort, { once: true })
  const stopWaiting = () => {
    clearTimeout(waitTimer)
    signal?.removeEventListener('abort', onAbort)
  }
  let abandoned = null
  void gaveUp.then((error) => { if (!started) abandoned = error })
  const run = async () => {
    stopWaiting()
    waiting.delete(queuedAt)
    if (abandoned) throw abandoned
    started = true
    timing.queueWaitMs = milliseconds(performance.now() - queuedAt)
    const setupAt = performance.now()
    const activeContext = await getContext(timing)
    let page
    if (resident) {
      if (residentPage && (residentContext !== activeContext || residentPage.isClosed()
        || residentUses >= RESIDENT_PAGE_MAX_USES)) await dropResidentPage()
      if (!residentPage) {
        residentPage = await activeContext.newPage()
        residentContext = activeContext
      }
      residentUses += 1
      page = residentPage
    } else {
      page = await activeContext.newPage()
    }
    timing.pageSetupMs = milliseconds(performance.now() - setupAt - (timing.chromiumLaunchMs || 0))
    const renderAt = performance.now()
    try {
      const result = await task(page)
      ok = true
      return result
    } catch (error) {
      failure = error
      // A failed render may leave the page in any state: never reuse it. A data
      // error raised after a clean layout (the paper overflows) leaves it intact.
      if (resident && page === residentPage && error?.code !== 'PAPER_LAYOUT_OVERFLOW') await dropResidentPage()
      throw error
    } finally {
      // Task time includes pagination, inspection and serialization; the
      // renderer records its nested PDF phase separately.
      timing.renderMs = milliseconds(performance.now() - renderAt - (timing.pdfMs || 0))
      if (!resident) await page.close().catch(() => {})
    }
  }
  const logTask = (error) => {
    pending -= 1
    waiting.delete(queuedAt)
    const failed = error || failure
    const phases = {}
    for (const [key, value] of Object.entries(timing)) {
      if (typeof value === 'number' && /Ms$/.test(key)) phases[key] = Math.round(value)
    }
    logEvent('chromium-task', {
      ...requestFields,
      queueAhead,
      totalMs: Math.round(performance.now() - queuedAt),
      ...phases,
      ok: ok && !error,
      ...(failed && !ok ? failureFields(failed) : {}),
    })
  }
  const queued = queue.then(run, run)
  // The caller hears about a timeout or cancellation at once; the queue slot
  // itself is released when its turn comes (run() returns without rendering).
  const ticket = Promise.race([queued, gaveUp.then((error) => {
    if (started) return queued
    waiting.delete(queuedAt)
    throw error
  })])
  queued.then(() => logTask(null), error => logTask(error))
  ticket.catch(() => {})
  // Keep the queue chain alive for the NEXT caller even when this render
  // fails — `ticket` (returned below) still carries the real rejection to
  // THIS call's caller; only the internal chain is failure-swallowing so one
  // bad render can't wedge everyone queued behind it.
  queue = queued.then(
    () => undefined,
    () => undefined,
  )
  return ticket
}

// Explicit, awaitable close for controlled shutdown (route-layer graceful
// shutdown, verify scripts that must not leave a Node process hanging on an
// open browser handle). Safe to call when nothing was ever launched.
export async function closeChromiumPool() {
  if (!browser) return
  const toClose = browser
  browser = null
  context = null
  closingIntentionally = true
  try {
    await toClose.close().catch(() => {})
  } finally {
    closingIntentionally = false
  }
}

// BUB-323 A6: state for the deep health check. Lazy launch means "idle" (never
// launched, or closed on purpose) is healthy; an unexpected disconnect or a
// failed launch is unhealthy until the next good launch, and so is a queue
// whose oldest waiting task has waited longer than `stuckMs`.
export function chromiumPoolStatus({ stuckMs = 120_000 } = {}) {
  const connected = Boolean(browser && browser.isConnected())
  const oldestWaitMs = waiting.size ? Math.round(performance.now() - Math.min(...waiting)) : 0
  const state = connected ? 'connected'
    : lastLaunchError ? 'launch-failed'
      : lastUnexpectedDisconnectAt ? 'disconnected'
        : 'idle'
  return {
    ok: (state === 'connected' || state === 'idle') && oldestWaitMs < stuckMs,
    state,
    queue: pending,
    oldestWaitMs,
    ...(connected && launchedAt ? { upS: Math.round((Date.now() - launchedAt) / 1000) } : {}),
    ...(lastUnexpectedDisconnectAt && !connected ? { disconnectedAt: lastUnexpectedDisconnectAt } : {}),
    ...(lastLaunchError ? { launchError: lastLaunchError } : {}),
  }
}

// Test/inspection seam only — not part of the render contract.
export function isChromiumPoolWarm() {
  return Boolean(browser && browser.isConnected() && context)
}
