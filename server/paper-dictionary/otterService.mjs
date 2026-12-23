import { DatabaseSync } from 'node:sqlite'
import { Worker } from 'node:worker_threads'
import { setHealthCondition } from '../observability.mjs'
import { emptyOtterIndex, openOtterIndex, otterIndexPath } from './otterIndex.mjs'
import { createOtterWriter } from './otterWriter.mjs'

export { listCurrentPublications, loadPaperForIndex, readScopeExclusions } from './otterPublications.mjs'

// The server's side of otter.sqlite. Reads run here, on read-only connections; every write (the reconcile after
// publishes and every 5 minutes, sense write-backs) runs in the writer worker (otterWriterWorker.mjs), so no
// write's SQLite time, cold-disk page reads included, holds the event loop.
// - Requests carry ids; sense writes time out after 30 s (503), at most 64 wait at once (503 past that).
// - The worker ending unexpectedly fails what was in flight (503) and restarts after 1 s, 5 s, 30 s, 30 s, 30 s;
//   the 5th crash in a row it stays down: reads go on, writes answer 503 and the alert watcher gets the
//   'otter-writer' condition. A crash mid-write leaves the transaction uncommitted, SQLite drops it.
// - stop() asks the worker to end at its next step (an open paper transaction rolls back) and waits up to 10 s.
// - inProcess runs the writer on this thread: tests and nothing else (the server forbids main-thread writes,
//   forbidMainThreadOtterWrites, so in the server it fails at its first write).
// Rollback switch: QUESTION_BANK_OTTER_INDEX_ENABLED=0 stops every write (reads keep the file as it is).
const READ_FUNCTIONS = ['status', 'listPaperOccurrences', 'listPaperBlocks', 'listBlockOccurrences', 'listPaperStrays', 'getSentence', 'entryStats',
  'pageSenseOccurrences', 'senseOccurrencesById', 'frequencyBoard', 'listsReady']
const RESTART_DELAYS_MS = [1000, 5000, 30_000, 30_000, 30_000]
// A worker that stays up this long has recovered: its crash count starts over.
const HEALTHY_AFTER_MS = 5 * 60_000

const writerError = (message, code) => Object.assign(new Error(message), { code, status: 503 })

// A writer reply slower than this is logged (planning thread 12-13: how long sense writes and papers wait).
const WRITE_WAIT_LOG_MS = 1000

export function createOtterIndexService({
  rootDir, openDatabase, paperAssetsDir, bankDbPath = null, env = process.env, logger = console, pauseMs = 300,
  intervalMs = 5 * 60_000, walAlertBytes, ignoreEnabled = false,
  // Tests: run the writer on this thread, with an injected loadPaper / entries.
  inProcess = false, loadPaper, entries,
  // Tests with a real worker: a module URL that exports loadPaper; entries cross as a structured clone.
  loadPaperModule = null, quietWorker = false,
  requestTimeoutMs = 30_000, maxPending = 64, stopTimeoutMs = 10_000, restartDelaysMs = RESTART_DELAYS_MS,
}) {
  const filePath = otterIndexPath(rootDir, env)
  const disabled = ['0', 'false', 'off', 'no'].includes(String(env.QUESTION_BANK_OTTER_INDEX_ENABLED ?? '').toLowerCase())
  const writerOptions = { pauseMs, intervalMs, ignoreEnabled, ...(walAlertBytes ? { walAlertBytes } : {}) }
  if (!inProcess && loadPaper) throw new Error('loadPaper is a function: pass loadPaperModule, or inProcess for tests')
  let latestGeneration = 0
  const noteGeneration = generation => { if (Number.isFinite(generation)) latestGeneration = Math.max(latestGeneration, generation) }
  const onCondition = (key, condition) => setHealthCondition(key, condition)

  // ---- the writer: in a worker thread (the server), or on this thread (tests) ----
  let stopped = false
  let started = null
  let worker = null
  let local = null
  // The writer's last activity event: reconciling or not, and since when.
  let activity = { reconciling: false, since: null }
  let nextId = 1
  const pending = new Map()
  let crashes = 0
  let healthyTimer = null
  let restartTimer = null
  let gaveUp = false

  function failPending(error) {
    for (const [id, request] of pending) {
      clearTimeout(request.timer)
      request.reject(error)
      pending.delete(id)
    }
  }
  // The worker keeps the process alive only while a reply is awaited: a script that imports api.mjs
  // for its helpers must still exit, and the HTTP server keeps the service process up on its own.
  function holdWhilePending() {
    if (!worker) return
    if (pending.size > 0) worker.ref()
    else worker.unref()
  }
  function spawn() {
    const spawned = new Worker(new URL('./otterWriterWorker.mjs', import.meta.url), {
      workerData: { rootDir, bankDbPath, paperAssetsDir, env: { ...env }, options: { ...writerOptions, ...(entries ? { entries } : {}) },
        // A structured clone keeps the Map, not properties set on it.
        entriesSharedForms: entries?.sharedForms ?? null, loadPaperModule, quiet: quietWorker },
      name: 'otter-writer',
    })
    spawned.on('message', message => {
      if (message.event === 'generation') noteGeneration(message.generation)
      else if (message.event === 'condition') onCondition(message.key, message.condition)
      else if (message.event === 'activity') activity = message.activity
      else if (message.id !== undefined) {
        const request = pending.get(message.id)
        if (!request) return
        pending.delete(message.id)
        clearTimeout(request.timer)
        holdWhilePending()
        // A write that waited long for the writer thread (behind a paper being indexed, an index build): logged with
        // how long it took in all, queue included (the writer's own line has its parts). Reconcile runs are logged there.
        const tookMs = Date.now() - request.sentAt
        if (request.op !== 'reconcile' && tookMs > WRITE_WAIT_LOG_MS) logger.info?.(`[otter-writer] ${request.op} answered in ${tookMs} ms (${pending.size} more waiting)`)
        if (message.ok) {
          noteGeneration(message.value?.generation)
          request.resolve(message.value)
        } else request.reject(Object.assign(new Error(message.error.message), { code: message.error.code, status: message.error.status }))
      }
    })
    spawned.on('error', error => logger.warn?.(`[otter-writer] worker error: ${error.stack ?? error.message}`))
    // After the listeners: adding a 'message' listener refs the port again.
    spawned.unref()
    spawned.on('exit', code => {
      if (worker !== spawned) return
      worker = null
      // A reconcile cut short by the exit is not running any more.
      activity = { reconciling: false, since: new Date().toISOString() }
      clearTimeout(healthyTimer)
      failPending(writerError('otter writer ended', 'OTTER_WRITER_DOWN'))
      if (stopped) return
      crashes++
      if (crashes >= restartDelaysMs.length) {
        gaveUp = true
        logger.warn?.(`[otter-writer] ALERT worker ended ${crashes} times in a row (last code ${code}); writes stay off until a restart`)
        onCondition('otter-writer', { text: `词典写入线程连续 ${crashes} 次退出，已停止重启：读照常，写回义项回 503；重启服务后恢复` })
        return
      }
      const delay = restartDelaysMs[crashes - 1]
      logger.warn?.(`[otter-writer] worker ended (code ${code}); restart ${crashes} in ${delay} ms`)
      restartTimer = setTimeout(() => {
        restartTimer = null
        if (stopped) return
        worker = spawn()
        // A reconcile cut short is redone from what was committed.
        if (started) notify('start', [{ firstDelayMs: 1000 }])
      }, delay)
      restartTimer.unref?.()
    })
    clearTimeout(healthyTimer)
    healthyTimer = setTimeout(() => { crashes = 0 }, HEALTHY_AFTER_MS)
    healthyTimer.unref?.()
    return spawned
  }
  function ensureWriter() {
    if (disabled || stopped) return false
    if (inProcess) {
      local ??= createOtterWriter({ rootDir, openDatabase, paperAssetsDir, env, logger, ...writerOptions,
        ...(loadPaper ? { loadPaper } : {}), ...(entries ? { entries } : {}),
        onGeneration: noteGeneration, onCondition, onActivity: next => { activity = next } })
      return true
    }
    if (!worker && !restartTimer && !gaveUp) worker = spawn()
    return Boolean(worker)
  }
  // No reply wanted (schedule after a publish, start).
  function notify(op, args = []) {
    if (!ensureWriter()) return
    if (inProcess) local[op](...args)
    else worker.postMessage({ op, args })
  }
  function request(op, args = [], { timeoutMs = requestTimeoutMs } = {}) {
    if (stopped) return Promise.reject(writerError('otter writer is stopping', 'OTTER_WRITER_STOPPING'))
    if (disabled) return Promise.reject(writerError('otter index is disabled', 'OTTER_INDEX_DISABLED'))
    if (!ensureWriter()) return Promise.reject(writerError('otter writer is down', 'OTTER_WRITER_DOWN'))
    if (inProcess) {
      return Promise.resolve().then(() => local[op](...args)).then(value => {
        noteGeneration(value?.generation)
        return value
      })
    }
    if (pending.size >= maxPending) return Promise.reject(writerError('otter writer queue is full', 'OTTER_WRITER_BUSY'))
    return new Promise((resolve, reject) => {
      const id = nextId++
      // The worker drops a write still waiting past this, so timed-out writes do not pile up behind the cap. It is
      // half the reply timeout: a batch that starts by then (5,000 rows: ten chunks of about 0.35 s, each perhaps after
      // one paper write) still answers before the caller gives up.
      if ((op === 'writeSenseAnnotations' || op === 'writeSenseMisfits') && Number.isFinite(timeoutMs)) args = [args[0], args[1], { deadline: Date.now() + timeoutMs / 2 }]
      if (op === 'senseMoves' && Number.isFinite(timeoutMs)) args = [args[0], { deadline: Date.now() + timeoutMs / 2 }]
      const timer = Number.isFinite(timeoutMs) ? setTimeout(() => {
        pending.delete(id)
        holdWhilePending()
        // The write may still commit after this: sense writes are upserts, a retry is safe.
        reject(writerError(`otter writer did not answer ${op} in ${timeoutMs} ms`, 'OTTER_WRITER_TIMEOUT'))
      }, timeoutMs) : null
      pending.set(id, { resolve, reject, timer, op, sentAt: Date.now() })
      holdWhilePending()
      worker.postMessage({ id, op, args })
    })
  }
  const clearRestart = () => { clearTimeout(restartTimer); restartTimer = null }

  // ---- reads: read-only connections on this thread ----
  let view = null
  let viewCheckedAt = -Infinity
  let readDb = null
  function readView() {
    if (disabled) return null
    if (view?.available) return view
    // Until the backfill creates the file, look again at most every 30 seconds.
    if (Date.now() - viewCheckedAt < 30_000) return null
    viewCheckedAt = Date.now()
    view?.close?.()
    view = openOtterIndex({ filePath, readOnly: true })
    return view.available ? view : null
  }
  function readTarget() {
    const target = readView()
    if (!target?.ready) return null
    // The writer changes the stats rules and builds indexes on its own connection: listsReady is read fresh.
    target.indexesBuilt?.()
    return target
  }
  const facade = Object.fromEntries(READ_FUNCTIONS.map(name => [name, (...args) => {
    const target = readTarget() ?? emptyOtterIndex(disabled ? 'disabled' : 'not-ready')
    return target[name](...args)
  }]))
  Object.defineProperty(facade, 'ready', { get: () => Boolean(readTarget()) })
  // What the reads see, and never less than a write this process already got back.
  Object.defineProperty(facade, 'generation', { get: () => Math.max(readTarget()?.generation ?? 0, latestGeneration) })
  // Consumers' own read-only connection (sense queue validation reads blocks and entries).
  Object.defineProperty(facade, 'db', { get: () => {
    if (!readTarget()) return null
    if (!readDb) {
      readDb = new DatabaseSync(filePath, { readOnly: true, timeout: 2000 })
      readDb.exec('PRAGMA query_only = ON')
    }
    return readDb
  } })
  // Resolves after the commit with { accepted, rejected, …, generation }; 503 when the writer is down, busy or slow.
  facade.writeSenseAnnotations = async (rows, options) => {
    if (!readTarget()) throw writerError('otter index is not ready', 'OTTER_INDEX_NOT_READY')
    return request('writeSenseAnnotations', [rows, options])
  }
  facade.writeSenseMisfits = async (rows, options) => {
    if (!readTarget()) throw writerError('otter index is not ready', 'OTTER_INDEX_NOT_READY')
    return request('writeSenseMisfits', [rows, options])
  }
  // Longer than a sense write: the first one after a start builds the matcher, a dry run classifies every paper.
  facade.senseMoves = async options => {
    if (!readTarget()) throw writerError('otter index is not ready', 'OTTER_INDEX_NOT_READY')
    return request('senseMoves', [options], { timeoutMs: Math.max(requestTimeoutMs, 120_000) })
  }

  // reconciling: the writer is indexing or recomputing right now (since: when that started or ended); other
  // heavy background work (bands, vectors) can wait for it to end. Also on the facade, for route consumers.
  const writerState = () => ({ inProcess, running: inProcess ? Boolean(local) : Boolean(worker), crashes, gaveUp, pending: pending.size,
    reconciling: Boolean(activity.reconciling && (worker || local)), since: activity.since })
  facade.writerState = writerState

  return {
    index: facade,
    schedule: delayMs => notify('schedule', delayMs === undefined ? [] : [delayMs]),
    reconcile: options => request('reconcile', options === undefined ? [] : [options], { timeoutMs: Infinity })
      .catch(error => (['OTTER_INDEX_DISABLED'].includes(error.code) ? { skipped: 'disabled' } : Promise.reject(error))),
    start(options = {}) {
      started = options
      notify('start', [options])
    },
    // The writer thread's heap, for the rollout note and the health page.
    memory: () => request('memory', [], { timeoutMs: 5000 }),
    writerState,
    // Tests: end the worker the way a crash would.
    terminateWorkerForTest: () => worker?.terminate(),
    async stop() {
      if (stopped) return
      stopped = true
      clearRestart()
      clearTimeout(healthyTimer)
      if (local) await local.stop()
      if (worker) {
        const ending = worker
        const exited = new Promise(resolve => ending.once('exit', resolve))
        ending.postMessage({ id: 0, op: 'stop' })
        const timer = setTimeout(() => {
          logger.warn?.(`[otter-writer] worker did not stop in ${stopTimeoutMs} ms; terminating`)
          ending.terminate()
        }, stopTimeoutMs)
        await exited
        clearTimeout(timer)
      }
      failPending(writerError('otter writer is stopping', 'OTTER_WRITER_STOPPING'))
      view?.close?.()
      readDb?.close()
      view = null
      readDb = null
      onCondition('otter-wal', null)
      onCondition('otter-wal-stop', null)
      onCondition('otter-stat-dirty', null)
      onCondition('otter-writer', null)
    },
  }
}
