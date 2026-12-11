// BUB-323 A: server-side logs, one JSON object per line on stdout/stderr
// (systemd journald keeps them: `journalctl -u eqb -o cat | grep '"ev":"req"'`).
//
// What is logged, and what never is:
// - Each request: time, method, route template (never the raw path or query
//   string, which can carry ids and share tokens), status, duration, response
//   bytes, request id. Never bodies, cookies, Authorization or other headers.
// - Errors: the message, code and stack of the thrown error, with the request id.
//   Callers must not put request bodies into error messages they log.
// - Event loop stalls, Chromium lifecycle, process lifecycle.
//
// Every line carries `ev` (event kind) and `t` (ISO time) so a line can be
// filtered by kind and lined up with Caddy and deploy timestamps.

import { responsePhaseFields as phaseFields } from './serverTiming.mjs'
import { AsyncLocalStorage } from 'node:async_hooks'
import { randomBytes } from 'node:crypto'
import { realpathSync } from 'node:fs'
import path from 'node:path'
import { monitorEventLoopDelay, performance } from 'node:perf_hooks'

const requestStore = new AsyncLocalStorage()
const inflight = new Map() // id -> { method, route, startedAt }
const recentlyFinished = [] // [{ id, method, route, endedAt }] newest last, for stall attribution
const RECENT_FINISHED_MAX = 32
// Background work (not a request) that runs on the event loop, named for stall attribution: `${task}:${stage}`.
const backgroundStages = new Map() // token -> { stage, startedAt }
const recentBackground = [] // [{ stage, endedAt }] newest last

let writeLine = (stream, line) => stream.write(`${line}\n`)
// Event lines (logEvent) go to stdout only in the API server process, which
// turns them on at startup. Library code shared with CLI tools (the Chromium
// pool, renderers) must not print to a tool's stdout, which callers parse.
// Error lines (logError) always go to stderr, where console.error went before.
let eventsEnabled = false

export function enableServerEventLogs() {
  eventsEnabled = true
}

/** Test seam: capture log lines (events included) instead of writing them. Returns a restore function. */
export function captureLogLines(sink) {
  const previous = writeLine
  const previousEnabled = eventsEnabled
  writeLine = (_stream, line) => sink(line)
  eventsEnabled = true
  return () => {
    writeLine = previous
    eventsEnabled = previousEnabled
  }
}

function emit(stream, ev, fields) {
  let line
  try {
    line = JSON.stringify({ t: new Date().toISOString(), ev, ...fields })
  } catch {
    line = JSON.stringify({ t: new Date().toISOString(), ev, unserializable: true })
  }
  try {
    writeLine(stream, line)
  } catch {
    // Logging never breaks a request.
  }
}

export function logEvent(ev, fields = {}) {
  if (!eventsEnabled) return
  emit(process.stdout, ev, fields)
}

export function errorFields(error) {
  if (!(error instanceof Error)) return { error: String(error) }
  return {
    error: error.message,
    ...(error.code !== undefined ? { code: String(error.code) } : {}),
    ...(error.name && error.name !== 'Error' ? { name: error.name } : {}),
    ...(error.renderStep ? { renderStep: error.renderStep } : {}),
    stack: error.stack,
  }
}

export function logError(ev, error, fields = {}) {
  emit(process.stderr, ev, { ...currentRequestFields(), ...fields, ...errorFields(error) })
}

// 体检 B2/S7: the alert watcher (server/monitoring/alertWatcher.mjs) counts
// finished requests and loop stalls through these hooks. A listener sees only
// method, route template, status and timings; a throwing listener is ignored.
const requestListeners = new Set()
const stallListeners = new Set()

function notify(listeners, payload) {
  for (const listener of listeners) {
    try { listener(payload) } catch { /* a listener never breaks logging */ }
  }
}

/** Calls `listener({ method, route, status, ms, aborted })` for every finished request. Returns unsubscribe. */
export function onRequestFinished(listener) {
  requestListeners.add(listener)
  return () => requestListeners.delete(listener)
}

/** Calls `listener({ ms })` for every event-loop stall startEventLoopMonitor detects. Returns unsubscribe. */
export function onLoopStall(listener) {
  stallListeners.add(listener)
  return () => stallListeners.delete(listener)
}

function newRequestId() {
  return randomBytes(6).toString('hex')
}

/** `{ reqId, route }` of the request this async context belongs to, or {}. */
// B9: aborted when the client goes away before the response finished, so a
// queued render (chromiumPool.mjs) for a closed tab is dropped, not run.
export function currentRequestSignal() {
  return requestStore.getStore()?.controller?.signal ?? null
}

export function currentRequestFields() {
  const state = requestStore.getStore()
  return state ? { reqId: state.id, route: state.route } : {}
}

export function currentRequestId() {
  return requestStore.getStore()?.id || null
}

// `^\/api\/draft-papers\/([^/]+)\/items$` -> `/api/draft-papers/:p/items`.
// Only for logging: a readable, stable key per route, never the raw path.
export function routeTemplate(pattern) {
  let source = pattern instanceof RegExp ? pattern.source : String(pattern)
  source = source.replace(/^\^/, '').replace(/\$$/, '')
  let out = ''
  let depth = 0
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index]
    if (char === '\\' && index + 1 < source.length) {
      if (depth === 0) out += source[index + 1]
      index += 1
      continue
    }
    if (char === '(') {
      // Non-capturing groups that only hold literal alternatives still become a param:
      // the point is a stable key, not reconstructing the URL.
      if (depth === 0) out += ':p'
      depth += 1
      continue
    }
    if (char === ')') {
      depth = Math.max(0, depth - 1)
      continue
    }
    if (depth === 0) out += char
  }
  return out.replace(/\[\^\/\]\+|\.\*|\.\+/g, ':p').replace(/[?*+]/g, '') || '/'
}

/** Records the matched route template on the current request (router calls this). */
export function setRequestRoute(template) {
  const state = requestStore.getStore()
  if (!state) return
  state.route = template
  const entry = inflight.get(state.id)
  if (entry) entry.route = template
}

function fallbackRoute(pathname) {
  if (pathname.startsWith('/paper-assets/')) return '/paper-assets/*'
  if (pathname.startsWith('/user-space/')) return '/user-space/*'
  return 'unmatched'
}

function chunkBytes(chunk, encoding) {
  if (chunk == null || typeof chunk === 'function') return 0
  if (typeof chunk === 'string') return Buffer.byteLength(chunk, typeof encoding === 'string' ? encoding : 'utf8')
  return chunk.byteLength ?? chunk.length ?? 0
}

/**
 * Wraps one request: assigns a request id (also sent as `x-request-id`), counts
 * response bytes and logs one `req` line when the response finishes or the
 * connection closes first (`aborted: true`).
 */
export function observeRequest(request, response, handler) {
  const id = newRequestId()
  const startedAt = performance.now()
  const method = request.method || '?'
  const pathname = String(request.url || '').split('?')[0]
  const state = { id, route: null, controller: new AbortController() }
  let bytes = 0
  let logged = false

  try { response.setHeader('x-request-id', id) } catch { /* headers already sent */ }

  const write = response.write
  response.write = function writeCounted(chunk, encoding, ...rest) {
    bytes += chunkBytes(chunk, encoding)
    return write.call(this, chunk, encoding, ...rest)
  }
  const end = response.end
  response.end = function endCounted(chunk, encoding, ...rest) {
    bytes += chunkBytes(chunk, encoding)
    return end.call(this, chunk, encoding, ...rest)
  }

  inflight.set(id, { method, route: null, startedAt })
  const finish = aborted => {
    if (logged) return
    logged = true
    inflight.delete(id)
    const route = state.route || fallbackRoute(pathname)
    recentlyFinished.push({ id, method, route, endedAt: performance.now() })
    if (recentlyFinished.length > RECENT_FINISHED_MAX) recentlyFinished.shift()
    const ms = Math.round(performance.now() - startedAt)
    logEvent('req', {
      reqId: id,
      method,
      route,
      status: response.statusCode,
      ms,
      bytes,
      ...(aborted ? { aborted: true } : {}),
      ...(phaseFields(response) ? { phases: phaseFields(response) } : {}),
    })
    notify(requestListeners, { method, route, status: response.statusCode, ms, aborted })
  }
  response.once('finish', () => finish(false))
  response.once('close', () => {
    if (!response.writableFinished) state.controller.abort(new Error('Client disconnected'))
    finish(!response.writableFinished)
  })

  return requestStore.run(state, () => handler())
}

export function inflightRequests() {
  const now = performance.now()
  return [...inflight].map(([id, entry]) => ({
    reqId: id, method: entry.method, route: entry.route || 'unmatched', ageMs: Math.round(now - entry.startedAt),
  }))
}

// Problems a component reports about itself until it clears them (key -> { text, urgent }). The alert watcher
// turns each into a breach. The text leaves the host: counts and sizes only, never a path, id or account.
const conditions = new Map()

export function setHealthCondition(key, condition) {
  if (condition) conditions.set(key, { text: String(condition.text), urgent: Boolean(condition.urgent) })
  else conditions.delete(key)
}

export function healthConditions() {
  return [...conditions].map(([key, condition]) => ({ key, ...condition }))
}

/**
 * Marks background work as running until the returned function is called, so a `loop-stall` line can
 * name it (`background` while it runs, `backgroundEndedDuringStall` when it blocked and then ended).
 */
export function enterBackgroundStage(stage) {
  const token = Symbol(stage)
  backgroundStages.set(token, { stage, startedAt: performance.now() })
  return () => {
    if (!backgroundStages.delete(token)) return
    recentBackground.push({ stage, endedAt: performance.now() })
    if (recentBackground.length > RECENT_FINISHED_MAX) recentBackground.shift()
  }
}

export function inflightCount() {
  return inflight.size
}

/**
 * Logs a `loop-stall` line whenever a timer fires more than `logThresholdMs` (default `thresholdMs`) late,
 * naming the requests in flight then and those that finished during the stall
 * (a synchronous handler that blocked and then answered is in the latter).
 * Also logs a `loop-delay` summary from perf_hooks.monitorEventLoopDelay once
 * per `summaryMs` when its max went over the threshold.
 */
export function startEventLoopMonitor({ thresholdMs = 200, logThresholdMs = thresholdMs, intervalMs = 100, summaryMs = 60_000 } = {}) {
  let expected = performance.now() + intervalMs
  const tick = setInterval(() => {
    const now = performance.now()
    const lateMs = now - expected
    expected = now + intervalMs
    if (lateMs < Math.min(thresholdMs, logThresholdMs)) return
    const since = now - lateMs - intervalMs
    // Listeners (the alert watcher) count stalls from thresholdMs; the log line starts at logThresholdMs.
    if (lateMs >= thresholdMs) notify(stallListeners, { ms: Math.round(lateMs) })
    if (lateMs < logThresholdMs) return
    logEvent('loop-stall', {
      ms: Math.round(lateMs),
      inflight: inflightRequests(),
      finishedDuringStall: recentlyFinished.filter(entry => entry.endedAt >= since)
        .map(entry => ({ reqId: entry.id, method: entry.method, route: entry.route })),
      background: [...backgroundStages.values()].map(entry => ({ stage: entry.stage, ageMs: Math.round(now - entry.startedAt) })),
      backgroundEndedDuringStall: [...new Set(recentBackground.filter(entry => entry.endedAt >= since).map(entry => entry.stage))],
    })
  }, intervalMs)
  tick.unref()

  const histogram = monitorEventLoopDelay({ resolution: 20 })
  histogram.enable()
  const summary = setInterval(() => {
    const maxMs = histogram.max / 1e6
    if (maxMs >= thresholdMs) {
      logEvent('loop-delay', {
        windowS: Math.round(summaryMs / 1000),
        p50Ms: Math.round(histogram.percentile(50) / 1e6),
        p99Ms: Math.round(histogram.percentile(99) / 1e6),
        maxMs: Math.round(maxMs),
      })
    }
    histogram.reset()
  }, summaryMs)
  summary.unref()

  return () => {
    clearInterval(tick)
    clearInterval(summary)
    histogram.disable()
  }
}

function releaseName() {
  try {
    return path.basename(realpathSync(process.cwd()))
  } catch {
    return null
  }
}

/**
 * Process lifecycle lines: `process-start`, `process-signal`, `process-exit`,
 * `process-crash`. A deploy restart shows `process-signal` SIGTERM before
 * `process-exit`; a crash shows `process-crash` (uncaught exception or
 * unhandled rejection) instead. Uses `uncaughtExceptionMonitor`, which observes
 * without changing Node's default crash behavior.
 */
export function installProcessLifecycleLogging() {
  const startedAt = Date.now()
  let signal = null
  logEvent('process-start', {
    pid: process.pid, node: process.version, release: releaseName(),
  })
  process.on('uncaughtExceptionMonitor', (error, origin) => {
    emit(process.stderr, 'process-crash', { origin, uptimeS: Math.round((Date.now() - startedAt) / 1000), ...errorFields(error) })
  })
  process.on('exit', code => {
    logEvent('process-exit', { code, signal, uptimeS: Math.round((Date.now() - startedAt) / 1000) })
  })
  return {
    noteSignal(name) {
      signal = name
      logEvent('process-signal', { signal: name, inflight: inflightCount(), uptimeS: Math.round((Date.now() - startedAt) / 1000) })
    },
  }
}
