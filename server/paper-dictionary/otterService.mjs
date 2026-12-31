import { DatabaseSync } from 'node:sqlite'
import { setHealthCondition } from '../observability.mjs'
import { createSupervisedWorker } from '../workers/supervisedWorker.mjs'
import { emptyOtterIndex, openOtterIndex, otterIndexPath } from './otterIndex.mjs'
import { createOtterWriter } from './otterWriter.mjs'

export { listCurrentPublications, loadPaperForIndex, readScopeExclusions } from './otterPublications.mjs'

// The server's side of otter.sqlite. Reads run here, on read-only connections; every write (the reconcile after
// publishes and every 5 minutes, sense write-backs) runs in the writer worker (otterWriterWorker.mjs), so no
// write's SQLite time, cold-disk page reads included, holds the event loop.
// - The thread itself (requests, restarts, stop) is supervisedWorker.mjs; sense writes time out after 30 s (503), at most 64 wait at once (503 past that).
// - The worker ending unexpectedly fails what was in flight (503) and restarts after 1 s, 5 s, 30 s, 30 s, 30 s;
//   the 5th crash in a row it stays down: reads go on, writes answer 503 and the alert watcher gets the
//   'otter-writer' condition. A crash mid-write leaves the transaction uncommitted, SQLite drops it.
// - stop() asks the worker to end at its next step (an open paper transaction rolls back) and waits up to 10 s.
// - inProcess runs the writer on this thread: tests and nothing else (the server forbids main-thread writes,
//   forbidMainThreadOtterWrites, so in the server it fails at its first write).
// Rollback switch: QUESTION_BANK_OTTER_INDEX_ENABLED=0 stops every write (reads keep the file as it is).
const READ_FUNCTIONS = ['status', 'listPaperOccurrences', 'listPaperOccurrencesSteps', 'listPaperBlocks', 'listBlockOccurrences', 'listPaperStrays', 'getSentence', 'paperTitle', 'entryStats',
  'pageSenseOccurrences', 'senseOccurrencesById', 'frequencyBoard', 'listsReady']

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
  requestTimeoutMs = 30_000, maxPending = 64, stopTimeoutMs = 10_000, restartDelaysMs,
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
  let local = null
  // The writer's last activity event: reconciling or not, and since when.
  let activity = { reconciling: false, since: null }
  const writer = createSupervisedWorker({
    url: new URL('./otterWriterWorker.mjs', import.meta.url), name: 'otter-writer', label: 'otter writer', logger,
    workerData: () => ({ rootDir, bankDbPath, paperAssetsDir, env: { ...env }, options: { ...writerOptions, ...(entries ? { entries } : {}) },
      // A structured clone keeps the Map, not properties set on it.
      entriesSharedForms: entries?.sharedForms ?? null, entriesPointedForms: entries?.pointedForms ?? null, loadPaperModule, quiet: quietWorker }),
    requestTimeoutMs, maxPending, stopTimeoutMs, restartDelaysMs,
    onEvent(message) {
      if (message.event === 'generation') noteGeneration(message.generation)
      else if (message.event === 'condition') onCondition(message.key, message.condition)
      else if (message.event === 'activity') activity = message.activity
    },
    // A write that waited long for the writer thread (behind a paper being indexed, an index build): logged with
    // how long it took in all, queue included (the writer's own line has its parts). Reconcile runs are logged there.
    onAnswer({ op, ms, waiting, message }) {
      if (op !== 'reconcile' && ms > WRITE_WAIT_LOG_MS) logger.info?.(`[otter-writer] ${op} answered in ${ms} ms (${waiting} more waiting)`)
      if (message.ok) noteGeneration(message.value?.generation)
    },
    // A reconcile cut short by the exit is not running any more.
    onExit() { activity = { reconciling: false, since: new Date().toISOString() } },
    // A reconcile cut short is redone from what was committed.
    onRestart() { if (started) notify('start', [{ firstDelayMs: 1000 }]) },
    onGaveUp(crashes) {
      onCondition('otter-writer', { text: `词典写入线程连续 ${crashes} 次退出，已停止重启：读照常，写回义项回 503；重启服务后恢复` })
    },
  })
  function ensureWriter() {
    if (disabled || stopped) return false
    if (inProcess) {
      local ??= createOtterWriter({ rootDir, openDatabase, paperAssetsDir, env, logger, ...writerOptions,
        ...(loadPaper ? { loadPaper } : {}), ...(entries ? { entries } : {}),
        onGeneration: noteGeneration, onCondition, onActivity: next => { activity = next } })
      return true
    }
    return writer.ensure()
  }
  // No reply wanted (schedule after a publish, start).
  function notify(op, args = []) {
    if (!ensureWriter()) return
    if (inProcess) local[op](...args)
    else writer.notify(op, args)
  }
  function request(op, args = [], { timeoutMs = requestTimeoutMs } = {}) {
    if (stopped) return Promise.reject(writerError('otter writer is stopping', 'OTTER_WRITER_STOPPING'))
    if (disabled) return Promise.reject(writerError('otter index is disabled', 'OTTER_INDEX_DISABLED'))
    if (inProcess) {
      ensureWriter()
      return Promise.resolve().then(() => local[op](...args)).then(value => {
        noteGeneration(value?.generation)
        return value
      })
    }
    // The worker drops a write still waiting past this, so timed-out writes do not pile up behind the cap. It is
    // half the reply timeout: a batch that starts by then (5,000 rows: ten chunks of about 0.35 s, each perhaps after
    // one paper write) still answers before the caller gives up.
    if (['writeSenseAnnotations', 'writeSenseMisfits', 'writeNameMarks', 'planNameMarks', 'writeSenseSwitches', 'planSenseSwitches'].includes(op) && Number.isFinite(timeoutMs)) args = [args[0], args[1], { deadline: Date.now() + timeoutMs / 2 }]
    if (op === 'senseMoves' && Number.isFinite(timeoutMs)) args = [args[0], { deadline: Date.now() + timeoutMs / 2 }]
    return writer.request(op, args, { timeoutMs })
  }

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
  facade.planNameMarks = async (rows, options) => {
    if (!readTarget()) throw writerError('otter index is not ready', 'OTTER_INDEX_NOT_READY')
    return request('planNameMarks', [rows, options])
  }
  facade.writeNameMarks = async (rows, options) => {
    if (!readTarget()) throw writerError('otter index is not ready', 'OTTER_INDEX_NOT_READY')
    return request('writeNameMarks', [rows, options])
  }
  for (const op of ['planSenseSwitches', 'writeSenseSwitches']) {
    facade[op] = async (rows, options) => {
      if (!readTarget()) throw writerError('otter index is not ready', 'OTTER_INDEX_NOT_READY')
      return request(op, [rows, options])
    }
  }
  // Longer than a sense write: the first one after a start builds the matcher, a dry run classifies every paper.
  facade.senseMoves = async options => {
    if (!readTarget()) throw writerError('otter index is not ready', 'OTTER_INDEX_NOT_READY')
    return request('senseMoves', [options], { timeoutMs: Math.max(requestTimeoutMs, 120_000) })
  }

  // reconciling: the writer is indexing or recomputing right now (since: when that started or ended); other
  // heavy background work (bands, vectors) can wait for it to end. Also on the facade, for route consumers.
  const writerState = () => {
    const { running, ...state } = writer.state()
    return { inProcess, running: inProcess ? Boolean(local) : running, ...state,
      reconciling: Boolean(activity.reconciling && (running || local)), since: activity.since }
  }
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
    terminateWorkerForTest: () => writer.terminateForTest(),
    async stop() {
      if (stopped) return
      stopped = true
      if (local) await local.stop()
      await writer.stop()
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
