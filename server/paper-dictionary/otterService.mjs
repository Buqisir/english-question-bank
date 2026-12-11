import { mergeLineWrappedAnalysis } from '../../shared/listening-sentences/lineWraps.mjs'
import { existsSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as sleep } from 'node:timers/promises'
import { Worker } from 'node:worker_threads'
import { agentPaperDetail } from '../agent-api/agentCatalog.mjs'
import { publishedAgentSource } from '../agent-api/agentSources.mjs'
import { withPublicationReader } from '../paper-canonical/visibility.mjs'
import { resolvePaperAssetReadPaths } from '../paper-import/storage.mjs'
import { listCanonicalPaperCatalog } from '../search/canonicalPaperCatalog.mjs'
import { enterBackgroundStage, setHealthCondition } from '../observability.mjs'
import { createStrayLemmatizerAsync, fillStrayLemmasSteps, readExtraEntries, syncExtraEntriesSteps } from './extraEntries.mjs'
import { emptyOtterIndex, OTTER_STATS_VERSION, openOtterIndex, otterIndexPath } from './otterIndex.mjs'
import { createIndexMatcherSteps, indexPaperSliced, matcherVersionFor, readMatchEntriesAsync } from './otterIndexer.mjs'

// 卷子发布（软发布、硬发布、返修新版本、回滚）后，以及每 5 分钟，服务器把 otter.sqlite 和当前发布对账：
// 新卷、换了版本或可见范围的卷整份重建，撤下的卷删掉，按受影响的词条增量重算计数。
// 词典库还没补录（文件不存在或 index_enabled 不是 1）时什么也不做；补录要 Owner 授权（AGENTS.md）。
// 建索引失败只记日志和 paper_index.status，不影响发布。
const READ_FUNCTIONS = ['status', 'listPaperOccurrences', 'listPaperStrays', 'getSentence', 'entryStats', 'listEntryOccurrences',
  'listEntryPassages', 'frequencyBoard', 'listsReady']
const STAFF_ACTOR = Object.freeze({ session: Object.freeze({ role: 'owner', accountKind: 'human' }) })
const SOURCE_TYPES = { '真题': 'gaokao', '高考真题': 'gaokao', real: 'gaokao', real_exam: 'gaokao',
  '模拟题': 'mock', '模拟': 'mock', mock: 'mock', mock_exam: 'mock' }
const BULK_THRESHOLD = 20
// A recompute gives the event loop back after this much work; one page of rows is the longest single step.
const RECOMPUTE_SLICE_MS = 5
// A step of the reconcile that holds the event loop longer than this, without giving it back, gets a log line.
const SLOW_STEP_MS = 100
// A WAL file past this size, a failed checkpoint, or three incomplete ones in a row get an alert line and a
// TRUNCATE checkpoint right after the reconcile (the service holds its writes meanwhile).
const WAL_ALERT_BYTES = 256 * 1024 * 1024
const INCOMPLETE_CHECKPOINTS_ALERT = 3

// Copies the WAL into the database file on its own connection in a worker thread. The server's connection never
// checkpoints itself (manualCheckpoint): a checkpoint on a commit copied every page written since the last one
// with the event loop held, seconds on production's 1.3 GB file. PASSIVE never waits for or blocks a writer or
// reader; TRUNCATE (the fallback when the WAL grew too big) waits for readers and holds writers off, so the
// service writes nothing while it runs, and then cuts the WAL file to zero bytes.
export function checkpointOffThread(filePath, { mode = 'PASSIVE' } = {}) {
  if (!['PASSIVE', 'TRUNCATE'].includes(mode)) throw new Error(`checkpoint mode ${mode}`)
  return new Promise((resolve, reject) => {
    const worker = new Worker(`
      const { DatabaseSync } = require('node:sqlite')
      const { existsSync } = require('node:fs')
      const { workerData, parentPort } = require('node:worker_threads')
      // Opening a missing file would create an empty one.
      if (!existsSync(workerData.filePath)) parentPort.postMessage({ missing: true, ms: 0 })
      else {
        const db = new DatabaseSync(workerData.filePath)
        db.exec(workerData.mode === 'TRUNCATE' ? 'PRAGMA busy_timeout = 10000' : 'PRAGMA busy_timeout = 1000')
        const started = Date.now()
        const result = db.prepare('PRAGMA wal_checkpoint(' + workerData.mode + ')').get()
        const pageSize = db.prepare('PRAGMA page_size').get().page_size
        db.close()
        parentPort.postMessage({ ...result, pageSize, ms: Date.now() - started })
      }
    `, { eval: true, workerData: { filePath, mode } })
    let result = null
    worker.once('message', value => { result = value })
    worker.once('error', reject)
    worker.once('exit', code => code === 0 && result ? resolve(result) : reject(new Error(`checkpoint exited ${code}`)))
  })
}

// Builds indexes on its own connection in a worker thread, so seconds of index building on a big file never
// block requests. WAL readers keep reading meanwhile; the caller writes nothing until it settles.
export function buildIndexesOffThread(filePath, statements) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(`
      const { DatabaseSync } = require('node:sqlite')
      const { workerData, parentPort } = require('node:worker_threads')
      const db = new DatabaseSync(workerData.filePath)
      db.exec('PRAGMA busy_timeout = 30000')
      const started = Date.now()
      for (const sql of workerData.statements) db.exec(sql)
      db.close()
      parentPort.postMessage(Date.now() - started)
    `, { eval: true, workerData: { filePath, statements } })
    let ms = null
    worker.once('message', value => { ms = value })
    worker.once('error', reject)
    worker.once('exit', code => code === 0 && ms !== null ? resolve(ms) : reject(new Error(`index build exited ${code}`)))
  })
}

function readJson(file) {
  try { return JSON.parse(readFileSync(file, 'utf8')) } catch { return null }
}

export function readScopeExclusions(rootDir) {
  const scope = readJson(path.join(rootDir, 'scripts', 'paper-dictionary', 'dict-update', 'scope.json'))
  const include = new Set(scope?.include ?? [])
  return new Set((scope?.exclude ?? []).filter(id => !include.has(id)))
}

export function listCurrentPublications(openDatabase) {
  const db = openDatabase({ readOnly: true })
  try {
    if (!db.prepare("SELECT name FROM sqlite_master WHERE name = 'canonical_paper_publications'").get()) return []
    const columns = new Set(db.prepare('PRAGMA table_info(canonical_paper_publications)').all().map(column => column.name))
    const visibility = columns.has('visibility') ? 'visibility' : "'public' AS visibility"
    return db.prepare(`SELECT paper_id, version_name, publication_digest, ${visibility}
      FROM canonical_paper_publications WHERE is_current = 1`).all()
      .filter(row => row.visibility === 'public' || row.visibility === 'staff')
  } finally { db.close() }
}

function tierFor(paperId, sourceType) {
  if (SOURCE_TYPES[sourceType]) return SOURCE_TYPES[sourceType]
  if (/^paper-(gaokao-)?\d{4}-/u.test(paperId)) return 'gaokao'
  return 'mock'
}

// The same projection the dictionary tool read through the Agent API (view=dictionary), so the
// locators of the occurrence rows and the sense annotations kept from git agree.
export async function loadPaperForIndex({ openDatabase, paperAssetsDir }, ref) {
  return withPublicationReader(STAFF_ACTOR, () => openDatabase({ readOnly: true }), { setHeader() {} }, () => {
    const db = openDatabase({ readOnly: true })
    try {
      const [entry] = listCanonicalPaperCatalog({ db, rootDir: paperAssetsDir, paperId: ref.paper_id })
      if (!entry || entry.versionName !== ref.version_name || entry.publicationDigest !== ref.publication_digest) return null
      const { baseDir } = resolvePaperAssetReadPaths(paperAssetsDir, ref.paper_id, entry.versionName)
      const meta = readJson(path.join(baseDir, 'import-meta.json'))?.paper ?? null
      let sourceType = meta?.sourceType
      if (!sourceType && db.prepare("SELECT name FROM sqlite_master WHERE name = 'sources'").get()) {
        const rows = db.prepare('SELECT DISTINCT source_type FROM sources WHERE file_ref = ?')
          .all(`paper-assets/${ref.paper_id}/latest/paper-asset.json`)
        if (rows.length === 1) sourceType = rows[0].source_type
      }
      const title = meta?.paperName || entry.asset.paper?.title || ref.paper_id
      const detail = agentPaperDetail({ paperId: ref.paper_id, title, asset: entry.asset, groupIds: entry.groupIds,
        readSource: () => publishedAgentSource(baseDir, entry.publicationDigest) })
      const analysis = readJson(path.join(baseDir, 'analyses', 'listening-analysis-v1.json'))
      return {
        paperId: ref.paper_id, title, groups: detail.groups, versionName: entry.versionName,
        publicationDigest: entry.publicationDigest, visibility: ref.visibility, tier: tierFor(ref.paper_id, sourceType),
        // 逐句和题本、整卷页读到的一样：印刷折行拆开的句子合回一句（BUB-478）。
        year: meta?.year ?? null, listeningAnalysis: analysis?.paperId === ref.paper_id ? mergeLineWrappedAnalysis(analysis) : null,
      }
    } finally { db.close() }
  })
}

export function createOtterIndexService({
  rootDir, openDatabase, paperAssetsDir, env = process.env, logger = console, pauseMs = 300,
  intervalMs = 5 * 60_000, loadPaper = loadPaperForIndex, entries: givenEntries = null,
  // Only the backfill script: it fills a file that is not enabled yet, then enables it.
  ignoreEnabled = false, walAlertBytes = WAL_ALERT_BYTES,
}) {
  const filePath = otterIndexPath(rootDir, env)
  const disabled = ['0', 'false', 'off', 'no'].includes(String(env.QUESTION_BANK_OTTER_INDEX_ENABLED ?? '').toLowerCase())
  let index = null
  // While a paper's write transaction is open between steps, the read functions use this read-only connection.
  let readView = null
  let readDb = null
  // True while a TRUNCATE checkpoint holds writers off: a write here would wait on its lock with the loop held.
  let holdingWrites = false
  const failedAt = new Map()
  let entries = givenEntries
  let extraDoc = null
  let lemmatize = null
  let match = null
  let matcherVersion = null
  let running = null
  let again = false
  let timer = null
  let interval = null

  let checkedAt = -Infinity
  let buildingIndexes = false
  function current() {
    if (index || disabled) return index
    // Until the backfill creates and enables the file, look again at most every 30 seconds.
    if (Date.now() - checkedAt < 30_000) return null
    checkedAt = Date.now()
    if (!existsSync(filePath)) return null
    // Check readiness read-only first, so a file the backfill is still filling is never locked here.
    if (!ignoreEnabled) {
      const probe = openOtterIndex({ filePath, readOnly: true })
      const ready = probe.ready
      probe.close()
      if (!ready) return null
    }
    index = openOtterIndex({ filePath, manualCheckpoint: true })
    return index
  }

  // Each phase of a reconcile runs under a background stage name (otter:<phase>) that the event-loop monitor's
  // loop-stall line prints, and records its time and its longest stretch without giving the event loop back.
  let phases = null
  function note(name, ms, sliceMs) {
    if (phases) {
      const entry = phases[name] ??= { ms: 0, maxSliceMs: 0 }
      entry.ms += ms
      entry.maxSliceMs = Math.max(entry.maxSliceMs, sliceMs)
    }
    if (sliceMs > SLOW_STEP_MS) logger.warn?.(`[otter-index] slow step ${name}: ${Math.round(sliceMs)} ms without yielding`)
  }
  function track(name) {
    const leave = enterBackgroundStage(`otter:${name}`)
    const started = performance.now()
    let resumed = started
    let maxSlice = 0
    return {
      async pause() {
        maxSlice = Math.max(maxSlice, performance.now() - resumed)
        await sleep(0)
        resumed = performance.now()
      },
      // An awaited read came back: the wait was not time on the event loop.
      waited() { resumed = performance.now() },
      done() {
        maxSlice = Math.max(maxSlice, performance.now() - resumed)
        leave()
        note(name, performance.now() - started, maxSlice)
      },
    }
  }
  function syncStep(name, action) {
    const phase = track(name)
    try { return action() } finally { phase.done() }
  }
  // Drives a generator, giving the event loop back after each RECOMPUTE_SLICE_MS of steps.
  async function sliced(name, steps) {
    const phase = track(name)
    try {
      let sliceStart = performance.now()
      for (;;) {
        const step = steps.next()
        if (step.done) return step.value
        if (performance.now() - sliceStart < RECOMPUTE_SLICE_MS) continue
        await phase.pause()
        sliceStart = performance.now()
      }
    } finally {
      steps.return?.()
      phase.done()
    }
  }

  // Entry files change only with a deployment, which restarts the process: read and built once, in slices.
  async function matchEntries() {
    if (!entries) {
      const phase = track('read-entries')
      try {
        entries = await readMatchEntriesAsync(rootDir, { pause: phase.pause, sliceMs: RECOMPUTE_SLICE_MS, waited: phase.waited })
      } finally { phase.done() }
    }
    matcherVersion ??= syncStep('matcher-version', () => matcherVersionFor(entries))
    return entries
  }
  async function strayLemmatizer(all) {
    if (!lemmatize) {
      const phase = track('build-lemmatizer')
      try { lemmatize = await createStrayLemmatizerAsync(all, { pause: phase.pause, waited: phase.waited }) } finally { phase.done() }
    }
    return lemmatize
  }

  // Time-sliced: never holds the event loop much past RECOMPUTE_SLICE_MS (one page of rows, or one entry's write).
  const recomputeInChunks = (target, ids) => sliced('recompute', target.recomputeStatsSteps(ids))

  const walBytes = () => {
    try { return statSync(`${filePath}-wal`).size } catch { return 0 }
  }
  const mb = bytes => Math.round(bytes / 1024 / 1024 * 10) / 10
  let incompleteRuns = 0
  // After every reconcile (awaited inside it, so no reconcile write overlaps): a PASSIVE checkpoint in a worker,
  // one log line with the WAL size, and the TRUNCATE fallback when the WAL would otherwise keep growing.
  async function checkpoint() {
    if (!index) return
    const before = walBytes()
    let result = null
    let failure = null
    try { result = await checkpointOffThread(filePath) } catch (error) { failure = error }
    if (!index) return
    const incomplete = result && result.log > result.checkpointed
    incompleteRuns = incomplete ? incompleteRuns + 1 : 0
    logger.info?.(`[otter-index] wal ${mb(before)} MB, checkpoint ${failure ? `failed: ${failure.message}`
      : `${result.checkpointed}/${result.log} frames in ${result.ms} ms`}`)
    // A read connection that keeps an old snapshot open stops the copy at its frame.
    if (incomplete) logger.warn?.(`[otter-index] checkpoint incomplete: ${result.checkpointed} of ${result.log} frames copied; a read connection holds an old snapshot (${incompleteRuns} in a row)`)
    const reasons = [failure && 'checkpoint failed', before > walAlertBytes && `WAL ${mb(before)} MB > ${mb(walAlertBytes)} MB`,
      incompleteRuns >= INCOMPLETE_CHECKPOINTS_ALERT && `${incompleteRuns} incomplete checkpoints`].filter(Boolean)
    // The alert watcher pushes the condition while it is set: it stays until a round's checkpoint is clean.
    if (!reasons.length) {
      setHealthCondition('otter-wal', null)
      return
    }
    setHealthCondition('otter-wal', { text: `词典库 WAL：${[failure && 'checkpoint 失败', before > walAlertBytes && `${mb(before)} MB（线 ${mb(walAlertBytes)} MB）`,
      incompleteRuns >= INCOMPLETE_CHECKPOINTS_ALERT && `连续 ${incompleteRuns} 次没拷完（有读连接拿着旧快照）`].filter(Boolean).join('，')}；服务在跑 TRUNCATE 兜底` })
    logger.warn?.(`[otter-index] ALERT otter WAL: ${reasons.join(', ')}; running a TRUNCATE checkpoint`)
    holdingWrites = true
    try {
      const strong = await checkpointOffThread(filePath, { mode: 'TRUNCATE' })
      logger.info?.(`[otter-index] TRUNCATE checkpoint ${strong.checkpointed}/${strong.log} frames, busy ${strong.busy}, in ${strong.ms} ms; wal now ${mb(walBytes())} MB`)
      if (!strong.busy) incompleteRuns = 0
      else logger.warn?.('[otter-index] ALERT otter WAL: TRUNCATE checkpoint was blocked by a reader; next reconcile tries again')
    } catch (error) {
      if (index) logger.warn?.(`[otter-index] ALERT otter WAL: TRUNCATE checkpoint failed: ${error.message}`)
    } finally {
      holdingWrites = false
    }
  }

  async function reconcile(options) {
    checkedAt = -Infinity
    const target = syncStep('open', current)
    if (!target) return { skipped: disabled ? 'disabled' : 'not-ready' }
    phases = {}
    const started = performance.now()
    let result = null
    try {
      result = await reconcileWith(target, options)
      return result
    } finally {
      const total = performance.now() - started
      const worst = Math.max(0, ...Object.values(phases).map(phase => phase.maxSliceMs))
      if (result?.indexed || result?.removed || result?.failed || worst > 50) {
        const summary = Object.fromEntries(Object.entries(phases).filter(([, phase]) => phase.ms >= 1)
          .map(([name, phase]) => [name, { ms: Math.round(phase.ms), maxSliceMs: Math.round(phase.maxSliceMs) }]))
        logger.info?.(`[otter-index] reconcile ${Math.round(total)} ms, longest slice ${Math.round(worst)} ms ${JSON.stringify(summary)}`)
      }
      phases = null
      // Off the main thread; the WAL starts over (and is cut back to journal_size_limit) once it is copied.
      await checkpoint()
    }
  }

  async function reconcileWith(target, { only = null } = {}) {
    const all = await matchEntries()
    if (target.meta('matcher_version') !== matcherVersion) {
      await sliced('sync-entries', target.syncEntriesSteps(all))
      target.setMeta('matcher_version', matcherVersion)
    }
    const excluded = readScopeExclusions(rootDir)
    const refs = syncStep('list-publications', () => listCurrentPublications(openDatabase)).filter(ref => !excluded.has(ref.paper_id))
    const live = new Set(refs.map(ref => ref.paper_id))
    const indexed = syncStep('indexed-papers', () => target.indexedPapers())
    const removed = [...indexed.keys()].filter(id => !live.has(id) && (!only || only.has(id)))
    // List indexes a file from before them still lacks are built off the main thread, before any write here.
    const pending = target.pendingIndexes()
    if (pending.length) {
      buildingIndexes = true
      const ms = await buildIndexesOffThread(filePath, pending).finally(() => { buildingIndexes = false })
      target.indexesBuilt()
      logger.info?.(`[otter-index] built ${pending.length} list indexes in ${ms} ms`)
    }
    // Catch up on counts a restart or an error left behind.
    await recomputeInChunks(target, target.dirtyEntryIds())
    for (const paperId of removed) await sliced('remove-paper', target.removePaperSteps(paperId, { recompute: false }))
    const todo = refs.filter(ref => {
      if (only && !only.has(ref.paper_id)) return false
      const have = indexed.get(ref.paper_id)
      const same = have && have.versionName === ref.version_name && have.publicationDigest === ref.publication_digest
        && have.matcherVersion === matcherVersion
      if (same && have.status === 'failed') {
        // A failed paper is retried at most once an hour until its version changes.
        const key = `${ref.paper_id}@${ref.version_name}@${ref.publication_digest}`
        if (Date.now() - (failedAt.get(key) ?? 0) < 60 * 60_000) return false
        failedAt.set(key, Date.now())
        return true
      }
      return !same || have.visibility !== ref.visibility
    })
    const bulk = todo.length > BULK_THRESHOLD
    if (todo.length) {
      match ??= await sliced('build-matcher', createIndexMatcherSteps(all))
      await strayLemmatizer(all)
    }
    const result = { indexed: 0, removed: removed.length, failed: 0, skipped: 0 }
    for (const ref of todo) {
      try {
        const load = track('load-paper')
        const paper = await loadPaper({ openDatabase, paperAssetsDir }, ref).finally(() => load.done())
        if (!paper) { result.skipped++; continue }
        // Matching yields, so the publication is checked again right before the write; a changed paper is
        // left to the reconcile its publish already scheduled.
        // A failed recheck is not a reason to drop a valid paper's rows: write, the next reconcile corrects.
        const stillCurrent = () => {
          try {
            return listCurrentPublications(openDatabase).some(row => row.paper_id === ref.paper_id
              && row.version_name === ref.version_name && row.publication_digest === ref.publication_digest
              && row.visibility === ref.visibility)
          } catch { return true }
        }
        // Strays get their lemma while the paper is matched, so fillStrayLemmas has nothing left for them.
        const phase = track('index-paper')
        const written = await indexPaperSliced(target, paper, { match, matcherVersion, lemmatize, pause: phase.pause,
          sliceMs: RECOMPUTE_SLICE_MS, stillCurrent }).finally(() => phase.done())
        if (!written) { result.skipped++; again = true; continue }
        result.indexed++
      } catch (error) {
        result.failed++
        failedAt.set(`${ref.paper_id}@${ref.version_name}@${ref.publication_digest}`, Date.now())
        logger.warn?.(`[otter-index] ${ref.paper_id} ${ref.version_name}: ${error.message}`)
      }
      if (!bulk) await recomputeInChunks(target, target.dirtyEntryIds())
      await sleep(pauseMs)
    }
    if (!bulk) await recomputeInChunks(target, target.dirtyEntryIds())
    // A new year or a new counting rule (OTTER_STATS_VERSION) recomputes every entry, in chunks.
    const yearChanged = Number(target.meta('stats_from_year')) !== target.recentFrom()
    const rulesChanged = target.meta('stats_version') !== OTTER_STATS_VERSION
    if (bulk || yearChanged || rulesChanged) {
      await recomputeInChunks(target, target.statEntryIds())
      // Entries a concurrent write interrupted were left dirty: redo them before the lists switch to the flags.
      await recomputeInChunks(target, target.dirtyEntryIds())
      if (!target.dirtyEntryIds().length) {
        target.setMeta('stats_from_year', target.recentFrom())
        target.setMeta('stats_version', OTTER_STATS_VERSION)
      }
    }
    try {
      // 超纲词条随部署更新；游离词原形每轮最多补 5000 个词形（新卷的游离词进库时已带原形）。都分片写。
      extraDoc ??= syncStep('read-extra-entries', readExtraEntries)
      const extra = await sliced('sync-extra-entries', syncExtraEntriesSteps(target, extraDoc))
      if (extra.written) logger.info?.(`[otter-index] extra entries ${extra.written}`)
      await sliced('fill-stray-lemmas', fillStrayLemmasSteps(target, await strayLemmatizer(all)))
    } catch (error) {
      logger.warn?.(`[otter-index] extra entries: ${error.message}`)
    }
    if (result.indexed || result.removed || result.failed) logger.info?.(`[otter-index] ${JSON.stringify(result)}`)
    return result
  }

  function run(options) {
    if (running) {
      again = true
      return running
    }
    running = reconcile(options)
      .catch(error => {
        logger.warn?.(`[otter-index] reconcile failed: ${error.message}`)
        return { error: error.message }
      })
      .finally(() => {
        running = null
        if (again) {
          again = false
          schedule(1000)
        }
      })
    return running
  }

  function schedule(delayMs = 5000) {
    if (disabled) return
    clearTimeout(timer)
    timer = setTimeout(() => run(), delayMs)
    timer.unref?.()
  }

  function readTarget() {
    const target = current()
    if (!target?.writeOpen?.()) return target
    readView ??= openOtterIndex({ filePath, readOnly: true })
    readView.indexesBuilt?.()
    return readView
  }
  const facade = Object.fromEntries(READ_FUNCTIONS.map(name => [name, (...args) => {
    const target = readTarget() ?? emptyOtterIndex(disabled ? 'disabled' : 'not-ready')
    return target[name](...args)
  }]))
  Object.defineProperty(facade, 'ready', { get: () => Boolean(current()?.ready) })
  Object.defineProperty(facade, 'generation', { get: () => current()?.generation ?? 0 })
  // Consumers get a separate read-only connection for their own SQL.
  Object.defineProperty(facade, 'db', { get: () => {
    if (!current()) return null
    if (!readDb) {
      readDb = new DatabaseSync(filePath, { readOnly: true, timeout: 2000 })
      readDb.exec('PRAGMA query_only = ON')
    }
    return readDb
  } })
  facade.writeSenseAnnotations = (rows, options) => {
    const target = current()
    // While another connection builds indexes, a write here would wait on its lock with the event loop held.
    // A paper's write transaction open between its steps (writeOpen) also holds this connection.
    if (!target || buildingIndexes || holdingWrites || target.writeOpen?.()) throw Object.assign(new Error('otter index is not ready'), { code: 'OTTER_INDEX_NOT_READY', status: 503 })
    return target.writeSenseAnnotations(rows, options)
  }

  return {
    index: facade,
    schedule,
    reconcile: run,
    start({ firstDelayMs = 60_000 } = {}) {
      if (disabled) return
      schedule(firstDelayMs)
      interval = setInterval(() => run(), intervalMs)
      interval.unref?.()
    },
    stop() {
      clearTimeout(timer)
      clearInterval(interval)
      index?.close()
      readView?.close()
      readDb?.close()
      index = null
      readView = null
      readDb = null
      setHealthCondition('otter-wal', null)
    },
  }
}
