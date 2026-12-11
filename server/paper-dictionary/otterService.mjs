import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as sleep } from 'node:timers/promises'
import { Worker } from 'node:worker_threads'
import { agentPaperDetail } from '../agent-api/agentCatalog.mjs'
import { publishedAgentSource } from '../agent-api/agentSources.mjs'
import { withPublicationReader } from '../paper-canonical/visibility.mjs'
import { resolvePaperAssetReadPaths } from '../paper-import/storage.mjs'
import { listCanonicalPaperCatalog } from '../search/canonicalPaperCatalog.mjs'
import { createStrayLemmatizer, fillStrayLemmas, readExtraEntries, syncExtraEntries } from './extraEntries.mjs'
import { emptyOtterIndex, OTTER_STATS_VERSION, openOtterIndex, otterIndexPath } from './otterIndex.mjs'
import { createIndexMatcher, indexPaperSliced, matcherVersionFor, readMatchEntries } from './otterIndexer.mjs'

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
        year: meta?.year ?? null, listeningAnalysis: analysis?.paperId === ref.paper_id ? analysis : null,
      }
    } finally { db.close() }
  })
}

export function createOtterIndexService({
  rootDir, openDatabase, paperAssetsDir, env = process.env, logger = console, pauseMs = 300,
  intervalMs = 5 * 60_000, loadPaper = loadPaperForIndex, entries: givenEntries = null,
  // Only the backfill script: it fills a file that is not enabled yet, then enables it.
  ignoreEnabled = false,
}) {
  const filePath = otterIndexPath(rootDir, env)
  const disabled = ['0', 'false', 'off', 'no'].includes(String(env.QUESTION_BANK_OTTER_INDEX_ENABLED ?? '').toLowerCase())
  let index = null
  let readDb = null
  const failedAt = new Map()
  let entries = givenEntries
  let extraDoc = null
  let lemmatize = null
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
    index = openOtterIndex({ filePath })
    return index
  }

  function matchEntries() {
    // Entry files change only with a deployment, which restarts the process.
    entries ??= readMatchEntries(rootDir)
    return entries
  }

  // Time-sliced: never holds the event loop much past RECOMPUTE_SLICE_MS (one page of rows, or one entry's write).
  async function recomputeInChunks(target, ids) {
    let sliceStart = performance.now()
    for (const _ of target.recomputeStatsSteps(ids)) {
      if (performance.now() - sliceStart < RECOMPUTE_SLICE_MS) continue
      await sleep(0)
      sliceStart = performance.now()
    }
  }

  async function reconcile({ only = null } = {}) {
    checkedAt = -Infinity
    const target = current()
    if (!target) return { skipped: disabled ? 'disabled' : 'not-ready' }
    const all = matchEntries()
    const matcherVersion = matcherVersionFor(all)
    if (target.meta('matcher_version') !== matcherVersion) {
      target.syncEntries(all)
      target.setMeta('matcher_version', matcherVersion)
    }
    const excluded = readScopeExclusions(rootDir)
    const refs = listCurrentPublications(openDatabase).filter(ref => !excluded.has(ref.paper_id))
    const live = new Set(refs.map(ref => ref.paper_id))
    const indexed = target.indexedPapers()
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
    for (const paperId of removed) target.removePaper(paperId, { recompute: false })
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
    const match = todo.length ? createIndexMatcher(all) : null
    const result = { indexed: 0, removed: removed.length, failed: 0, skipped: 0 }
    for (const ref of todo) {
      try {
        const paper = await loadPaper({ openDatabase, paperAssetsDir }, ref)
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
        const written = await indexPaperSliced(target, paper, { match, matcherVersion, pause: () => sleep(0),
          sliceMs: RECOMPUTE_SLICE_MS, stillCurrent })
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
      // 超纲词条随部署更新；游离词原形每轮最多补 5000 个词形，新卷的下一轮就补上。
      const extra = syncExtraEntries(target, extraDoc ??= readExtraEntries())
      if (extra.written) logger.info?.(`[otter-index] extra entries ${extra.written}`)
      fillStrayLemmas(target, lemmatize ??= createStrayLemmatizer(all))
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

  const facade = Object.fromEntries(READ_FUNCTIONS.map(name => [name, (...args) => {
    const target = current() ?? emptyOtterIndex(disabled ? 'disabled' : 'not-ready')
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
    if (!target || buildingIndexes) throw Object.assign(new Error('otter index is not ready'), { code: 'OTTER_INDEX_NOT_READY', status: 503 })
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
      readDb?.close()
      index = null
      readDb = null
    },
  }
}
