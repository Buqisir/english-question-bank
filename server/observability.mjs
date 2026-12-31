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

import { memoryPressureSince } from './memoryPressure.mjs'
import { responsePhaseFields as phaseFields } from './serverTiming.mjs'
import { AsyncLocalStorage } from 'node:async_hooks'
import { randomBytes } from 'node:crypto'
import { readFileSync, realpathSync } from 'node:fs'
import path from 'node:path'
import { monitorEventLoopDelay, performance, PerformanceObserver } from 'node:perf_hooks'
import { isMainThread } from 'node:worker_threads'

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

// BUB-662: what this process itself holds, in MB. `anon` is what the publication memory gate counts;
// `external` is Buffers and other memory outside the V8 heap.
// Never throws: it describes work that is already done.
export function processMemoryMb() {
  try {
    const mb = bytes => Math.round(bytes / 1024 ** 2)
    const { heapUsed, external } = process.memoryUsage()
    const anonKb = process.platform === 'linux'
      ? Number(/^RssAnon:\s+(\d+) kB$/m.exec(readFileSync('/proc/self/status', 'utf8'))[1]) : null
    return { anon: anonKb === null ? null : Math.round(anonKb / 1024), heapUsed: mb(heapUsed), external: mb(external) }
  } catch { return null }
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
  return state ? { reqId: state.id, route: knownRoute(state) } : {}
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
}

// A request answered before the router (a gate, a restart) or still waiting there has no route yet. Its template is
// then looked up, so that a 503 tells a lookup from a write; the raw path never goes into the log.
function knownRoute(state) {
  if (!state.route && state.findRoute) {
    const { findRoute } = state
    state.findRoute = null // once
    try { state.route = findRoute() ?? null } catch { /* stays without a name */ }
  }
  return state.route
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
 * connection closes first (`aborted: true`). `findRoute` (optional) names the route of a request that
 * no route handled (a gate, a static file, a 404), called at most once.
 */
export function observeRequest(request, response, handler, { findRoute = null } = {}) {
  const id = newRequestId()
  const startedAt = performance.now()
  const method = request.method || '?'
  const pathname = String(request.url || '').split('?')[0]
  const state = { id, route: null, findRoute, controller: new AbortController() }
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

  inflight.set(id, { method, state, startedAt })
  const finish = aborted => {
    if (logged) return
    logged = true
    inflight.delete(id)
    const route = knownRoute(state) || fallbackRoute(pathname)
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
    reqId: id, method: entry.method, route: knownRoute(entry.state) || 'unmatched', ageMs: Math.round(now - entry.startedAt),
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

// Stretches of the main thread whose owner is known, newest last (BUB-650). A stage above can be open while its
// task only waits: paper-facets was blamed for a 0.9 s stall in which it ran 8 ms. These are time spent running.
const NAMED_WORK_MIN_MS = 10 // shorter ones explain no stall and would push the long ones out
const namedWork = []

export function noteNamedWork(stage, startedAt, endedAt = performance.now(), thread = null) {
  if (!isMainThread || endedAt - startedAt < NAMED_WORK_MIN_MS) return
  namedWork.push({ stage, startedAt, endedAt, thread })
  if (namedWork.length > RECENT_FINISHED_MAX) namedWork.shift()
}

/**
 * Starts one synchronous stretch of the main thread under a name; call the returned function when it ends, before
 * any await. Its own CPU time, page faults and disk reads go into the stall line with it.
 * From SLOW_SEGMENT_MS it also gets a `slow-segment` line of its own (BUB-712): the stage, the database it reads (`db`),
 * the counters, the service's page cache and I/O pressure (`memory`, read only then), and `parts`, where the caller
 * measured what took how long (`…Ms`, those under 1 ms left out) or counted something.
 */
const SLOW_SEGMENT_MS = 100
export function startNamed(stage, { db = null } = {}) {
  const startedAt = performance.now()
  const before = mainThreadCounters()
  return ({ parts = null } = {}) => {
    const endedAt = performance.now()
    if (endedAt - startedAt < NAMED_WORK_MIN_MS) return
    const thread = threadDelta(before, mainThreadCounters())
    noteNamedWork(stage, startedAt, endedAt, thread)
    if (endedAt - startedAt < SLOW_SEGMENT_MS || !isMainThread || !eventsEnabled) return
    const { id: reqId, route } = requestStore.getStore() ?? {}
    const shown = Object.entries(parts ?? {}).filter(([key, value]) => !key.endsWith('Ms') || value >= 1)
      .map(([key, value]) => [key, typeof value === 'number' ? Math.round(value) : value])
    logEvent('slow-segment', {
      stage, ...(db ? { db } : {}), ms: Math.round(endedAt - startedAt), ...(reqId ? { reqId, route } : {}), upS: Math.round(process.uptime()),
      ...(shown.length ? { parts: Object.fromEntries(shown) } : {}), thread, memory: memoryPressureSince(startedAt),
    })
  }
}

/** Runs work under a name for `loop-stall` lines (`ran`). Of an async function: the part before its first await. */
export function runNamed(stage, work, options) {
  const end = startNamed(stage, options)
  try { return work() } finally { end() }
}

function namedWorkBetween(since, until) {
  const ran = new Map()
  for (const { stage, startedAt, endedAt, thread } of namedWork) {
    const ms = Math.min(endedAt, until) - Math.max(startedAt, since)
    if (ms <= 0) continue
    const sum = ran.get(stage) ?? { ms: 0, thread: null }
    sum.ms += ms
    for (const [key, value] of Object.entries(thread ?? {})) (sum.thread ??= {})[key] = (sum.thread[key] ?? 0) + value
    ran.set(stage, sum)
  }
  return [...ran].map(([stage, { ms, thread }]) => ({ stage, ms: Math.round(ms), ...(thread ? { thread } : {}) })).sort((a, b) => b.ms - a.ms)
}

export function inflightCount() {
  return inflight.size
}

// The main thread's own counters (Linux procfs; null elsewhere): CPU time, major page faults, bytes read from
// disk. Across a stall they tell its kind: CPU close to the stall is JS or GC; a stall with little CPU and with
// faults or disk reads is a synchronous read waiting on the disk. Which kind of read: `fileKb` is what read calls
// returned (a file, from cache or disk; across a whole stall also request bodies and replies), so much `readKb` with little `fileKb` came in through page faults; `swapKb`
// (of the whole process) going down with them means memory brought back from swap (BUB-653).
const THREAD_DIR = `/proc/self/task/${process.pid}`
// utime/stime count clock ticks: USER_HZ is 100 on Linux (getconf CLK_TCK).
const CLOCK_TICK_MS = 10
function mainThreadCounters() {
  if (!isMainThread) return null
  let counters
  try {
    const stat = readFileSync(`${THREAD_DIR}/stat`, 'utf8')
    const fields = stat.slice(stat.lastIndexOf(') ') + 2).split(' ')
    counters = { cpuMs: (Number(fields[11]) + Number(fields[12])) * CLOCK_TICK_MS, majorFaults: Number(fields[9]), readBytes: null, fileBytes: null, swapKb: null }
  } catch { return null }
  try {
    const io = readFileSync(`${THREAD_DIR}/io`, 'utf8')
    counters.readBytes = Number(/^read_bytes: (\d+)$/m.exec(io)?.[1] ?? NaN)
    counters.fileBytes = Number(/^rchar: (\d+)$/m.exec(io)?.[1] ?? NaN)
  } catch {}
  try { counters.swapKb = Number(/^VmSwap:\s+(\d+) kB$/m.exec(readFileSync('/proc/self/status', 'utf8'))?.[1] ?? NaN) } catch {}
  return counters
}
// Bytes the main thread has read from disk so far (null off Linux): the question-group list
// build names its slowest step with it (BUB-488).
export function mainThreadReadBytes() {
  const readBytes = mainThreadCounters()?.readBytes
  return Number.isFinite(readBytes) ? readBytes : null
}
function threadDelta(before, after) {
  if (!before || !after) return null
  const delta = { cpuMs: after.cpuMs - before.cpuMs, majorFaults: after.majorFaults - before.majorFaults }
  if (Number.isFinite(before.readBytes) && Number.isFinite(after.readBytes)) delta.readKb = Math.round((after.readBytes - before.readBytes) / 1024)
  if (Number.isFinite(before.fileBytes) && Number.isFinite(after.fileBytes)) delta.fileKb = Math.round((after.fileBytes - before.fileBytes) / 1024)
  if (Number.isFinite(before.swapKb) && Number.isFinite(after.swapKb)) delta.swapKb = after.swapKb - before.swapKb
  return delta
}
const GC_KINDS = { 1: 'minor', 2: 'major', 4: 'incremental', 8: 'weakcb' }
// The main thread's CPU time and disk reads so far (null off Linux or in a worker): import-review phases log
// their own share with it, so a slow phase shows whether it computed or waited on the disk (BUB-492).
export function mainThreadUsage() {
  return mainThreadCounters()
}

/**
 * Logs a `loop-stall` line whenever a timer fires more than `logThresholdMs` (default `thresholdMs`) late,
 * naming the requests in flight then and those that finished during the stall
 * (a synchronous handler that blocked and then answered is in the latter), the main thread's CPU time, major
 * page faults and disk reads across the stall (`thread`), and the GC pauses inside it (`gc`).
 * Also logs a `loop-delay` summary from perf_hooks.monitorEventLoopDelay once
 * per `summaryMs` when its max went over the threshold.
 */
export function startEventLoopMonitor({ thresholdMs = 200, logThresholdMs = thresholdMs, intervalMs = 100, summaryMs = 60_000 } = {}) {
  let expected = performance.now() + intervalMs
  let counters = mainThreadCounters()
  const gcPauses = [] // [{ startTime, ms, kind }] newest last
  const gcObserver = new PerformanceObserver(list => {
    for (const entry of list.getEntries()) {
      // Only pauses worth naming: a busy stall runs dozens of sub-millisecond scavenges that would push them out.
      if (entry.duration < 5) continue
      gcPauses.push({ startTime: entry.startTime, ms: entry.duration, kind: GC_KINDS[entry.detail?.kind] ?? 'other' })
      if (gcPauses.length > RECENT_FINISHED_MAX) gcPauses.shift()
    }
  })
  gcObserver.observe({ entryTypes: ['gc'] })
  const tick = setInterval(() => {
    const now = performance.now()
    const lateMs = now - expected
    expected = now + intervalMs
    const before = counters
    counters = mainThreadCounters()
    if (lateMs < Math.min(thresholdMs, logThresholdMs)) return
    const since = now - lateMs - intervalMs
    // Listeners (the alert watcher) count stalls from thresholdMs; the log line starts at logThresholdMs.
    if (lateMs >= thresholdMs) notify(stallListeners, { ms: Math.round(lateMs) })
    if (lateMs < logThresholdMs) return
    const entry = {
      ms: Math.round(lateMs),
      inflight: inflightRequests(),
      finishedDuringStall: recentlyFinished.filter(item => item.endedAt >= since)
        .map(item => ({ reqId: item.id, method: item.method, route: item.route })),
      background: [...backgroundStages.values()].map(item => ({ stage: item.stage, ageMs: Math.round(now - item.startedAt) })),
      backgroundEndedDuringStall: [...new Set(recentBackground.filter(item => item.endedAt >= since).map(item => item.stage))],
      // How long each named background job really ran in it; much less than `ms` means someone without a name did.
      ran: namedWorkBetween(since, now),
      thread: threadDelta(before, counters),
    }
    // GC entries reach the observer after the stall's own callbacks: read them on the next turn.
    setImmediate(() => {
      entry.gc = gcPauses.filter(pause => pause.startTime + pause.ms >= since && pause.startTime <= now)
        .map(pause => ({ kind: pause.kind, ms: Math.round(pause.ms) }))
      logEvent('loop-stall', entry)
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
    gcObserver.disconnect()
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
