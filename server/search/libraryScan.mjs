// BUB-559: indexes that read every published paper (300+ papers, 0.3–0.9 s of main-thread
// CPU each in production). They are dropped on every publish, so building one inside the
// request that needs it stalls everyone. Build them with runSliced() outside the request
// and let requests await that build; a build that still runs in one go inside a request
// goes through syncLibraryScan(), which logs it as `library-scan-sync` with the route.
// scripts/verify-library-scans.mjs pins every whole-library loop in server/.
import { setImmediate as yieldToEventLoop } from 'node:timers/promises'
import { currentRequestFields, logEvent } from '../observability.mjs'
import { backgroundTurns } from './backgroundTurns.mjs'

export const LIBRARY_SCAN_SLICE_MS = 8
/** How long a request waits for an index before it is asked to retry. */
export const LIBRARY_SCAN_WAIT_MS = 10_000

const listeners = new Set()

/** Calls `listener({ index, ms, route })` for each one-go build inside a request. */
export function onLibraryScanSync(listener) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Runs `build` in one go, logging it when a request is waiting on it. */
export function syncLibraryScan(index, build) {
  const request = currentRequestFields()
  if (!request.reqId) return build()
  const started = performance.now()
  try {
    return build()
  } finally {
    const entry = { ...request, index, ms: Math.round(performance.now() - started) }
    logEvent('library-scan-sync', entry)
    for (const listener of listeners) {
      try { listener(entry) } catch { /* a listener never breaks the build */ }
    }
  }
}

export function drainSteps(steps) {
  for (;;) {
    const { done, value } = steps.next()
    if (done) return value
  }
}

/**
 * Drains a step generator as the background task `task`: one task at a time has the main
 * thread (backgroundTurns.mjs), and it hands the event loop back whenever a slice has held it
 * for `sliceMs`. Returns null as soon as `isStale()` says the result would be outdated.
 * Each finished build is logged as `background-build` with { ms, waitedMs, longestSliceMs,
 * longestStepMs, longestStepLabel }, and `report` receives the same. A step's label is the
 * string it yields; the last step is named by `lastStep`.
 */
export async function runSliced(steps, {
  task, sliceMs = LIBRARY_SCAN_SLICE_MS, isStale = () => false, urgent = false, report = null, lastStep = 'finish',
  now = () => performance.now(), turns = backgroundTurns,
}) {
  const ticket = turns.enter(task, { urgent })
  const longestStep = { ms: 0, label: '' }
  let longestSlice = 0
  let sliceStep = { longestStepMs: 0, step: '' }
  try {
    const queued = now()
    await ticket.turn()
    const started = now()
    let sliceStart = started
    for (;;) {
      if (isStale()) {
        steps.return()
        return null
      }
      const stepStart = now()
      const { done, value } = steps.next()
      const stepMs = now() - stepStart
      const label = done ? lastStep : String(value ?? 'step')
      if (stepMs > longestStep.ms) Object.assign(longestStep, { ms: stepMs, label })
      if (stepMs > sliceStep.longestStepMs) sliceStep = { longestStepMs: stepMs, step: label.replace(/^paper-[^:]+/, 'paper') } // which kind of step, not which paper
      if (done) {
        const stats = {
          ms: Math.round(now() - started), waitedMs: Math.round(started - queued),
          longestSliceMs: Math.round(Math.max(longestSlice, now() - sliceStart)),
          longestStepMs: Math.round(longestStep.ms), longestStepLabel: longestStep.label,
        }
        logEvent('background-build', { task, ...stats, upS: Number(process.uptime().toFixed(1)) })
        report?.(stats)
        return value
      }
      if (now() - sliceStart >= sliceMs) {
        longestSlice = Math.max(longestSlice, now() - sliceStart)
        await ticket.turn(sliceStep)
        sliceStep = { longestStepMs: 0, step: '' }
        sliceStart = now()
      }
    }
  } finally {
    ticket.leave(sliceStep)
  }
}

// Requests that waited for the same build would all resume in the same event-loop turn and
// run their searches back to back: three added up to a 0.3-0.4 s stall. One resumes per turn.
let resumeTurn = Promise.resolve()
function nextResumeTurn() {
  resumeTurn = resumeTurn.then(() => yieldToEventLoop())
  return resumeTurn
}

/**
 * Waits until every index is built: 'ready', 'timeout' or 'failed'. An index is
 * { isWarm(), build(), task } where build() shares one build among its callers and `task`
 * names its background task: a request is waiting, so that task goes first. A publish
 * while waiting drops an index again, so the check repeats until the deadline.
 */
export async function awaitLibraryIndexes(indexes, waitMs = LIBRARY_SCAN_WAIT_MS) {
  if (indexes.every(index => index.isWarm())) return 'ready'
  let timer
  const deadline = new Promise(resolve => { timer = setTimeout(resolve, waitMs, 'timeout') })
  try {
    for (;;) {
      const cold = indexes.filter(index => !index.isWarm())
      if (!cold.length) return 'ready'
      for (const index of cold) if (index.task) backgroundTurns.hurry(index.task)
      const outcome = await Promise.race([
        Promise.all(cold.map(index => index.build())).then(() => 'built', () => 'failed'),
        deadline,
      ])
      if (outcome !== 'built') return outcome
    }
  } finally { clearTimeout(timer) }
}

/**
 * `routes`: [method pattern, path pattern, auth => index or null]. A request that reads one of these
 * stores while it is cold (just started, just written to) waits for the background build here.
 * After `waitMs`, or when the build failed, it goes on and builds in one go, logged as before.
 */
export async function awaitRouteLibraryIndexes(routes, method, pathname, auth = {}, waitMs = LIBRARY_SCAN_WAIT_MS) {
  const cold = routes.filter(([methods, paths]) => methods.test(method) && paths.test(pathname))
    .map(([, , index]) => index(auth)).filter(index => index && !index.isWarm())
  if (cold.length && await awaitLibraryIndexes(cold, waitMs) === 'ready') await nextResumeTurn()
}

export const LIBRARY_INDEX_BUSY = Object.freeze({
  error: '检索索引正在准备，请稍后再试', code: 'SEARCH_INDEX_LOADING', retryable: true,
})

/** Sends the retryable 503 and returns false unless the indexes are ready. */
export async function libraryIndexesReady(indexes, { response, context }, waitMs = LIBRARY_SCAN_WAIT_MS) {
  const deadline = performance.now() + waitMs
  for (;;) {
    if (indexes.every(index => index.isWarm())) return true
    const left = deadline - performance.now()
    if (left <= 0 || await awaitLibraryIndexes(indexes, left) !== 'ready') break
    await nextResumeTurn() // a publish may land here: look again
  }
  response.setHeader?.('retry-after', '2')
  context.sendJson(response, 503, LIBRARY_INDEX_BUSY)
  return false
}
