import { createHash } from 'node:crypto'
import { existsSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import v8 from 'node:v8'
import { enterBackgroundStage } from '../observability.mjs'
import { createStrayLemmatizerAsync, fillStrayLemmasSteps, readExtraEntries, syncExtraEntriesSteps } from './extraEntries.mjs'
import { OTTER_STATS_VERSION, openOtterIndex, otterIndexPath, planSenseMisfits } from './otterIndex.mjs'
import { planNameMarkSteps } from './nameMarks.mjs'
import { planSenseSwitchSteps, sharedFormEntries } from './senseSwitch.mjs'
import { createEditionReader, createReattachPlanner } from './reattach.mjs'
import { REHOMED_BEFORE_RECORD, createSenseMovePlanner, createSenseMoveUndoPlanner, planSenseRequeue, senseMoveBatchSteps, senseMoveCounts, senseMoveDigest } from './senseMoves.mjs'
import { SENSE_SKIP_LIST_FILE, readSenseSkipList } from './senseSkipList.mjs'
import { OTTER_GRAMMAR_FILL_INPUT_VERSION, OTTER_LISTENING_INPUT_VERSION, OTTER_MATCHER_VERSION, WRITING_PROMPT_RULE, changedMatchKeys, createIndexMatcherSteps, indexPaperSliced, matchKeysSteps,
  matcherVersionFor, readMatchEntriesAsync } from './otterIndexer.mjs'
import { listCurrentPublications, loadPaperForIndex, readScopeExclusions } from './otterPublications.mjs'

// 卷子发布（软发布、硬发布、返修新版本、回滚）后，以及每 5 分钟，写入方把 otter.sqlite 和当前发布对账：
// 新卷、换了版本或可见范围的卷整份重建，撤下的卷删掉，按受影响的词条增量重算计数。
// 词典库还没补录（文件不存在或 index_enabled 不是 1）时什么也不做；补录要 Owner 授权（AGENTS.md）。
// 建索引失败只记日志和 paper_index.status，不影响发布。
// 这么多份要写才算一大批。一大批里新卷占多数（首建），或者统计本来就要全部重算时，整卷写、最后统一重算；
// 其余（改了词条或匹配规则的重建）和发一份卷一样，只写有变化的行，统计按差额更新（BUB-788）。
const BULK_THRESHOLD = 20
// A reconcile step gives the thread back after this much work; one page of rows is the longest single step.
const RECOMPUTE_SLICE_MS = 5
// A step of the reconcile that holds the thread longer than this, without giving it back, gets a log line.
const SLOW_STEP_MS = 100
// The list tables backfill (keys, indexes, entries) runs at most this long per reconcile, then the next reconcile
// (a second later) goes on: a publish waits for one budget, not for the whole backfill.
const LIST_TABLES_BUDGET_MS = 60_000
// Bytes this thread has read from disk (Linux), for the slow-step line: a cold read and a CPU-bound step look alike
// by time alone.
function threadReadBytes() {
  try { return Number(/read_bytes:\s*(\d+)/.exec(readFileSync('/proc/thread-self/io', 'utf8'))[1]) } catch { return null }
}
// After each slice the writer rests as long as the slice ran, at most this long: a reconcile takes up to twice
// as long, and its disk reads and writes are spread out instead of crowding the server's own reads (12-11
// withdraw on prod: 18 s of full IO pressure in 4 minutes while the main thread stalled 442 and 867 ms).
const SLICE_REST_MAX_MS = 50
// Disk reads after which a step yields early (12-13 prod: cold steps read 6–12 MB at about 12 MB/s, 0.66–1.0 s).
const HEAVY_STEP_BYTES = 2 * 1024 * 1024
// An entry dirty this long raises an alert (planning 12-13); one left after a reconcile brings the next one this soon.
const DIRTY_ALERT_MS = 10 * 60_000
const DIRTY_RETRY_MS = 30_000
const DIRTY_RETRY_LIMIT = 3
// A long reconcile (a full rebuild runs for minutes) copies the WAL back this often, between steps with no write
// transaction open, so the WAL does not grow until the end (12-11 prod: 1.8 GB after a 14-minute rebuild that a
// deploy cut short before its closing checkpoint).
const MID_CHECKPOINT_INTERVAL_MS = 60_000
// ...and sooner once the WAL file grows past this (journal_size_limit cuts it back to 64 MB at each restart): a
// full rebuild writes 500–770 MiB a minute (12-15 prod, 306 papers: 60 s alone let the WAL reach about 774 MiB).
const MID_CHECKPOINT_WAL_BYTES = 96 * 1024 * 1024
// The WAL size checks look at the file at most this often (one stat call).
const WAL_SIZE_CHECK_MS = 500
// The stop line of contract §8.1 (planning 12-15): past it a second, louder alert, naming a full rebuild if one runs.
const WAL_STOP_BYTES = 512 * 1024 * 1024
// A writer slice past this holds the write lock long enough to be an alert, not only a slow-step line (planning 12-15).
const LONG_SLICE_ALERT_MS = 1000
// A WAL file past this size, a failed checkpoint, or three incomplete ones in a row get an alert and a
// TRUNCATE checkpoint right after the reconcile.
const WAL_ALERT_BYTES = 256 * 1024 * 1024
const AUDIT_HOUR_PT = 4
// Sense write-back rows per transaction.
const SENSE_WRITE_ROWS = 500
// 误配写入每个事务最多这么多份卷：每份卷都要同步 captureScope + 差额，几百份卷挤在一个事务里会到秒级（存储线程审查 12-15）。
export const MISFIT_CHUNK_PAPERS = 4
// 把一批误配行按卷分块：每块 ≤ maxRows 行、≤ maxPapers 份卷，同一份卷的行尽量在同一块。
export function misfitChunks(rows, { maxRows = SENSE_WRITE_ROWS, maxPapers = MISFIT_CHUNK_PAPERS } = {}) {
  const byPaper = new Map()
  for (const row of rows) byPaper.set(row?.paperId, [...byPaper.get(row?.paperId) ?? [], row])
  const chunks = []
  let chunk = [], papers = 0
  for (const group of byPaper.values()) {
    for (let at = 0; at < group.length;) {
      if (chunk.length >= maxRows || papers >= maxPapers) { chunks.push(chunk); chunk = []; papers = 0 }
      const take = group.slice(at, at + maxRows - chunk.length)
      chunk.push(...take)
      papers++
      at += take.length
    }
  }
  if (chunk.length || !chunks.length) chunks.push(chunk)
  return chunks
}
const AUDIT_ENTRIES = 200
const AUDIT_FULL_EVERY_MS = 7 * 24 * 60 * 60_000
const PT_PARTS = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit',
  day: '2-digit', hour: '2-digit', hourCycle: 'h23' })
function pacificClock(ms) {
  const parts = Object.fromEntries(PT_PARTS.formatToParts(new Date(ms)).map(part => [part.type, part.value]))
  return { day: `${parts.year}-${parts.month}-${parts.day}`, hour: Number(parts.hour) }
}
const INCOMPLETE_CHECKPOINTS_ALERT = 3

// The only code that opens otter.sqlite for writing. In the server it runs in the writer worker
// (otterWriterWorker.mjs) behind createOtterIndexService; the backfill script and the tests run it in-process.
// onGeneration(generation) after commits, onCondition(key, condition | null) for the alert watcher.
export function createOtterWriter({
  rootDir, openDatabase, paperAssetsDir, env = process.env, logger = console, pauseMs = 300,
  sliceRestMaxMs = SLICE_REST_MAX_MS, midCheckpointIntervalMs = MID_CHECKPOINT_INTERVAL_MS,
  intervalMs = 5 * 60_000, loadPaper = loadPaperForIndex, entries: givenEntries = null,
  // Only the backfill script: it fills a file that is not enabled yet, then enables it.
  ignoreEnabled = false, walAlertBytes = WAL_ALERT_BYTES, walStopBytes = WAL_STOP_BYTES,
  midCheckpointWalBytes = MID_CHECKPOINT_WAL_BYTES,
  onGeneration = () => {}, onCondition = () => {},
  // onActivity({ reconciling, since }) when a reconcile starts and ends: other background work can wait for it.
  onActivity = () => {},
  // Drift audit of the position-delta counts: once a day in this Pacific hour (low traffic, after the 3:00 sense
  // job), AUDIT_ENTRIES entries in rotation; the whole library once a week.
  auditHourPt = AUDIT_HOUR_PT, clock = () => Date.now(),
}) {
  const filePath = otterIndexPath(rootDir, env)
  const disabled = ['0', 'false', 'off', 'no'].includes(String(env.QUESTION_BANK_OTTER_INDEX_ENABLED ?? '').toLowerCase())
  let index = null
  // Set by stop(): the running reconcile ends at its next step (an open paper transaction rolls back).
  let stopping = false
  const stopped = () => Object.assign(new Error('otter writer is stopping'), { code: 'OTTER_WRITER_STOPPING', status: 503 })
  let lastGeneration = null
  function announce(force = false) {
    if (!index) return
    const generation = index.generation
    if (force || generation !== lastGeneration) {
      lastGeneration = generation
      onGeneration(generation)
    }
  }
  let announcedAt = 0
  const failedAt = new Map()
  let entries = givenEntries
  let extraDoc = null
  let lemmatize = null
  let match = null
  // Papers carry the matching algorithm's version; entry changes reach papers through the match keys instead.
  const matcherVersion = OTTER_MATCHER_VERSION
  let entriesDigest = null
  let matchKeys = null
  // A reconcile that would rebuild every paper only alerts and waits, unless QUESTION_BANK_OTTER_HOLD_FULL_REBUILD=0
  // releases it (a full rebuild holds the writer for about 13 minutes on production: someone picks a quiet hour).
  const holdFullRebuild = !['0', 'false', 'off', 'no'].includes(String(env.QUESTION_BANK_OTTER_HOLD_FULL_REBUILD ?? '').toLowerCase())
  let running = null
  let again = false
  // planMatchChanges 上一次的结果：全量重建等放行时 true（误配撤销/清理据此告诉调用方重新匹配要等放行）；
  // 启动后第一次对账前不知道，开了「等放行」就按会等报。
  let rebuildHeld = null
  let timer = null
  let interval = null

  let checkedAt = -Infinity
  let buildingIndexes = false
  let queueIndexFailed = false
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
    index.setHeavyStep?.(heavyStep)
    return index
  }

  // Each phase of a reconcile runs under a background stage name (otter:<phase>) that the event-loop monitor's
  // loop-stall line prints, and records its time and its longest stretch without giving the event loop back.
  let phases = null
  function note(name, ms, sliceMs, slow = null) {
    if (phases) {
      const entry = phases[name] ??= { ms: 0, maxSliceMs: 0 }
      entry.ms += ms
      entry.maxSliceMs = Math.max(entry.maxSliceMs, sliceMs)
    }
    if (sliceMs > SLOW_STEP_MS) {
      const detail = slow ? `${slow.readKb === null ? '' : `, read ${slow.readKb} KB`}${slow.sql ? `, last statement: ${slow.sql}` : ''}` : ''
      logger.warn?.(`[otter-index] slow step ${name}: ${Math.round(sliceMs)} ms without yielding${detail}`)
    }
    if (sliceMs > LONG_SLICE_ALERT_MS) {
      logger.warn?.(`[otter-index] ALERT writer slice ${name}: ${Math.round(sliceMs)} ms > ${LONG_SLICE_ALERT_MS} ms in one step`)
    }
  }
  // The longest slice's disk reads and the statement fetched last before it ended.
  function sliceDetail(readAt) {
    const read = threadReadBytes()
    const sql = index?.lastSql?.()
    return { readKb: read === null || readAt === null ? null : Math.round((read - readAt) / 1024),
      sql: sql ? sql.replace(/\s+/g, ' ').trim().slice(0, 200) : null }
  }
  function track(name) {
    const leave = enterBackgroundStage(`otter:${name}`)
    const started = performance.now()
    let resumed = started
    let readAt = threadReadBytes()
    let maxSlice = 0
    let slow = null
    const endSlice = () => {
      const slice = performance.now() - resumed
      if (slice > SLOW_STEP_MS && slice > maxSlice) slow = sliceDetail(readAt)
      maxSlice = Math.max(maxSlice, slice)
      return slice
    }
    return {
      async pause() {
        const slice = endSlice()
        await sleep(Math.min(sliceRestMaxMs, Math.round(slice)))
        if (stopping) throw stopped()
        midCheckpoint()
        // Lists show a reconcile's progress: the read side hears of new generations a few times a second.
        if (performance.now() - announcedAt > 250) {
          announcedAt = performance.now()
          announce()
        }
        resumed = performance.now()
        readAt = threadReadBytes()
      },
      // An awaited read came back: the wait was not time on the event loop.
      waited() { resumed = performance.now(); readAt = threadReadBytes() },
      done() {
        endSlice()
        leave()
        note(name, performance.now() - started, maxSlice, slow)
      },
    }
  }
  function syncStep(name, action) {
    const phase = track(name)
    try { return action() } finally { phase.done() }
  }
  // Drives a generator, giving the event loop back after each RECOMPUTE_SLICE_MS of steps.
  // Steps yield early once HEAVY_STEP_BYTES have been read from disk since the last such yield (the index checks this
  // between rows; every 16th call reads /proc). The count starts lazily, so every way a step is driven (sliced phases,
  // indexPaperSliced, drains) is bounded the same: at least one yield per 2 MB read. Reads between steps and yields
  // for time also count, which only makes the next yield come earlier.
  let heavyFrom = null
  let heavyCalls = 0
  const heavyStep = () => {
    if (++heavyCalls % 16) return false
    const now = threadReadBytes()
    if (now === null) return false
    if (heavyFrom === null) { heavyFrom = now; return false }
    if (now - heavyFrom <= HEAVY_STEP_BYTES) return false
    heavyFrom = null
    return true
  }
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
    entriesDigest ??= syncStep('matcher-version', () => matcherVersionFor(entries))
    matchKeys ??= await sliced('match-keys', matchKeysSteps(entries))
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
  // After every reconcile, on this connection (in the writer worker, so off the server's event loop): a PASSIVE
  // checkpoint, one log line with the WAL size, and a TRUNCATE when the WAL would otherwise keep growing.
  function checkpoint(target) {
    let before = walBytes()
    let result = null
    let failure = null
    const started = performance.now()
    try { result = target.db.prepare('PRAGMA wal_checkpoint(PASSIVE)').get() } catch (error) { failure = error }
    const ms = Math.round(performance.now() - started)
    // Frames, not the file: a file cut back at a restart can be smaller than what this reconcile wrote since.
    if (result) before = Math.max(before, frameBytes(result.log))
    walLines(before)
    const peak = Math.max(walPeakBytes, before)
    if (walPeakBytes) logger.info?.(`[otter-index] wal peak this reconcile ${mb(peak)} MB`)
    walPeakBytes = 0
    // Stays set through the reconcile that crossed it (the watcher sees it), cleared by the next one that did not.
    if (peak <= walStopBytes) onCondition('otter-wal-stop', null)
    const incomplete = result && result.log > result.checkpointed
    incompleteRuns = incomplete ? incompleteRuns + 1 : 0
    logger.info?.(`[otter-index] wal ${mb(before)} MB, checkpoint ${failure ? `failed: ${failure.message}`
      : `${result.checkpointed}/${result.log} frames in ${ms} ms`}`)
    // A read connection that keeps an old snapshot open stops the copy at its frame.
    if (incomplete) logger.warn?.(`[otter-index] checkpoint incomplete: ${result.checkpointed} of ${result.log} frames copied; a read connection holds an old snapshot (${incompleteRuns} in a row)`)
    const reasons = [failure && 'checkpoint failed', before > walAlertBytes && `WAL ${mb(before)} MB > ${mb(walAlertBytes)} MB`,
      incompleteRuns >= INCOMPLETE_CHECKPOINTS_ALERT && `${incompleteRuns} incomplete checkpoints`].filter(Boolean)
    // The alert watcher pushes the condition while it is set: it stays until a round's checkpoint is clean.
    if (!reasons.length) {
      onCondition('otter-wal', null)
      return
    }
    onCondition('otter-wal', { text: `词典库 WAL：${[failure && 'checkpoint 失败', before > walAlertBytes && `${mb(before)} MB（线 ${mb(walAlertBytes)} MB）`,
      incompleteRuns >= INCOMPLETE_CHECKPOINTS_ALERT && `连续 ${incompleteRuns} 次没拷完（有读连接拿着旧快照）`].filter(Boolean).join('，')}；服务在跑 TRUNCATE 兜底` })
    logger.warn?.(`[otter-index] ALERT otter WAL: ${reasons.join(', ')}; running a TRUNCATE checkpoint`)
    try {
      const strongStarted = performance.now()
      const strong = target.db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get()
      logger.info?.(`[otter-index] TRUNCATE checkpoint ${strong.checkpointed}/${strong.log} frames, busy ${strong.busy}, in ${Math.round(performance.now() - strongStarted)} ms; wal now ${mb(walBytes())} MB`)
      if (!strong.busy) incompleteRuns = 0
      else logger.warn?.('[otter-index] ALERT otter WAL: TRUNCATE checkpoint was blocked by a reader; next reconcile tries again')
    } catch (error) {
      logger.warn?.(`[otter-index] ALERT otter WAL: TRUNCATE checkpoint failed: ${error.message}`)
    }
  }

  // PASSIVE only (never blocks a reader): every midCheckpointIntervalMs, or sooner once the WAL file passes
  // midCheckpointWalBytes. Each one logs the WAL it copied, from its frame count (the file size after a
  // restart says nothing of what was written since), and raises the WAL alerts mid-rebuild, not only after it.
  let midCheckpointAt = 0
  let walCheckedAt = 0
  let walPeakBytes = 0
  // Set while a reconcile rebuilds more than half of the papers: the WAL alerts name it.
  let rebuildNote = null
  let framePageBytes = null
  const frameBytes = frames => {
    if (framePageBytes === null) {
      try { framePageBytes = Number(index.db.prepare('PRAGMA page_size').get().page_size) + 24 } catch { framePageBytes = 4096 + 24 }
    }
    return frames * framePageBytes
  }
  function midCheckpoint() {
    if (!phases || !index || index.writeOpen()) return
    const now = performance.now()
    let due = now - midCheckpointAt >= midCheckpointIntervalMs
    if (!due && now - walCheckedAt >= WAL_SIZE_CHECK_MS) {
      walCheckedAt = now
      due = walBytes() > midCheckpointWalBytes
    }
    if (!due) return
    midCheckpointAt = now
    const started = performance.now()
    try {
      const result = index.db.prepare('PRAGMA wal_checkpoint(PASSIVE)').get()
      const ms = Math.round(performance.now() - started)
      const bytes = frameBytes(result.log)
      walPeakBytes = Math.max(walPeakBytes, bytes)
      const line = `[otter-index] mid-reconcile checkpoint ${result.checkpointed}/${result.log} frames (${mb(bytes)} MB) in ${ms} ms`
      // Not part of a slice (the writer thread only): a long one still gets a warning line.
      if (ms > SLOW_STEP_MS) logger.warn?.(line)
      else logger.info?.(line)
      walLines(bytes)
    } catch (error) {
      logger.warn?.(`[otter-index] mid-reconcile checkpoint failed: ${error.message}`)
    }
  }
  // The two WAL lines of contract §8.1, on the size a checkpoint found: the alert line, and the stop line.
  function walLines(bytes) {
    const context = rebuildNote ? `；${rebuildNote}` : ''
    if (bytes > walStopBytes) {
      logger.warn?.(`[otter-index] ALERT otter WAL stop line: ${mb(bytes)} MB > ${mb(walStopBytes)} MB${rebuildNote ? ` during ${rebuildNote}` : ''}`)
      onCondition('otter-wal-stop', { text: `词典库 WAL 越过停止线：${mb(bytes)} MB（线 ${mb(walStopBytes)} MB）${context}。按契约 §8.1 报规划，不要重启服务` })
    } else if (bytes > walAlertBytes) {
      logger.warn?.(`[otter-index] ALERT otter WAL: ${mb(bytes)} MB > ${mb(walAlertBytes)} MB at a checkpoint${rebuildNote ? ` during ${rebuildNote}` : ''}`)
    }
  }

  async function reconcile(options) {
    if (stopping) return { skipped: 'stopping' }
    checkedAt = -Infinity
    const target = syncStep('open', current)
    if (!target) return { skipped: disabled ? 'disabled' : 'not-ready' }
    phases = {}
    midCheckpointAt = performance.now()
    const started = performance.now()
    let result = null
    onActivity({ reconciling: true, since: new Date().toISOString() })
    try {
      result = await reconcileWith(target, options)
      return result
    } finally {
      onActivity({ reconciling: false, since: new Date().toISOString() })
      const total = performance.now() - started
      const worst = Math.max(0, ...Object.values(phases).map(phase => phase.maxSliceMs))
      if (result?.indexed || result?.removed || result?.failed || worst > 50) {
        const summary = Object.fromEntries(Object.entries(phases).filter(([, phase]) => phase.ms >= 1)
          .map(([name, phase]) => [name, { ms: Math.round(phase.ms), maxSliceMs: Math.round(phase.maxSliceMs) }]))
        logger.info?.(`[otter-index] reconcile ${Math.round(total)} ms, longest slice ${Math.round(worst)} ms ${JSON.stringify(summary)}`)
      }
      phases = null
      // The WAL starts over (and is cut back to journal_size_limit) once it is copied.
      if (index && !stopping) checkpoint(index)
      rebuildNote = null
      announce()
    }
  }

  // Which papers an entry change reaches (contract §8.1). Entry files change only with a deployment, so the
  // keys read at start are the projection the whole process works with: a paper published meanwhile is built
  // with the same entries and needs no scan. Returns true while a needed full rebuild is held.
  async function planMatchChanges(target) {
    let full = null
    const keptByWriter = target.hasMatchKeys()
    if (!target.hasMatchKeys()) {
      const papers = target.indexedPapers().size
      if (!papers || target.meta('matcher_version') === entriesDigest) {
        // The papers were built with exactly these entries: they move to the algorithm version as they are.
        syncStep('apply-match-keys', () => target.applyMatchKeys(matchKeys, { algorithm: matcherVersion, restamp: entriesDigest }))
        if (papers) logger.info?.(`[otter-index] match keys written for ${matchKeys.size} entries; ${papers} papers kept, no rebuild`)
      } else {
        full = `no match keys, and the index was built with entries ${target.meta('matcher_version')}, not ${entriesDigest}`
      }
    } else if (target.meta('match_algorithm') !== matcherVersion) {
      full = `matcher algorithm ${target.meta('match_algorithm')} -> ${matcherVersion}`
    } else {
      const { changed, sets } = changedMatchKeys(target.matchKeys(), matchKeys)
      if (changed.length) {
        // The old keys cover every row an old form left (a row needs its tokens in the text), the new keys every
        // row a new form makes: the scan alone is a superset of the papers whose rows change.
        const reached = await sliced('affected-papers', target.papersWithTokensSteps(sets))
        syncStep('apply-match-keys', () => target.applyMatchKeys(matchKeys, { algorithm: matcherVersion, stale: [...reached] }))
        const total = target.indexedPapers().size
        logger.info?.(`[otter-index] ${changed.length} entries changed the matcher: rebuilding ${reached.size} of ${total} papers`)
        if (reached.size * 2 > total) rebuildNote = `全卷重建中（${reached.size}/${total} 卷）`
      }
    }
    if (full) {
      target.setMeta('full_rebuild_reason', full)
      if (holdFullRebuild) {
        logger.warn?.(`[otter-index] ALERT full rebuild held (release with QUESTION_BANK_OTTER_HOLD_FULL_REBUILD=0): ${full}`)
        // Set again every reconcile (5 minutes) while held: the alert watcher reminds every 2 hours until it is released.
        onCondition('otter-full-rebuild', { text: `词典索引等待放行全量重建（约 15–30 分钟，有导题并发时取上限）：${full}。放行：低峰在生产 .env 设 QUESTION_BANK_OTTER_HOLD_FULL_REBUILD=0 并重启服务，对账跑完后去掉再重启` })
        return true
      }
      logger.warn?.(`[otter-index] ALERT full rebuild of every paper: ${full}`)
      rebuildNote = `全卷重建中（${target.indexedPapers().size} 卷）`
      syncStep('apply-match-keys', () => target.applyMatchKeys(matchKeys, { algorithm: matcherVersion, stale: [...target.indexedPapers().keys()] }))
    }
    onCondition('otter-full-rebuild', null)
    // A new listening input version rebuilds the papers with transcript blocks only. A file from before the
    // version existed takes the current one as it is.
    const listening = target.meta('listening_input_version')
    if (listening !== OTTER_LISTENING_INPUT_VERSION) {
      if (listening !== null) {
        const papers = syncStep('transcript-papers', () => target.transcriptPapers())
        syncStep('apply-match-keys', () => target.applyMatchKeys(matchKeys, { algorithm: matcherVersion, stale: papers }))
        logger.info?.(`[otter-index] listening input ${listening} -> ${OTTER_LISTENING_INPUT_VERSION}: rebuilding ${papers.length} papers`)
      }
      target.setMeta('listening_input_version', OTTER_LISTENING_INPUT_VERSION)
    }
    // 语法填空含空句的规则版本变了：只重建有语法填空题组的卷（规划 12-19）。没有这项 meta、但已有匹配键的库，是规则
    // 之前的写入线程一直在维护的（生产就是），那时含空的句子整句没建行，也要重建；没有匹配键的库是刚用现行代码直接
    // 建的（迁移、工具），照现状记版本。空库没有卷，等于只记版本。
    const grammarFill = target.meta('grammar_fill_input_version')
    if (grammarFill !== OTTER_GRAMMAR_FILL_INPUT_VERSION) {
      const papers = grammarFill === null && !keptByWriter ? [] : syncStep('grammar-fill-papers', () => target.grammarFillPapers())
      if (papers.length) {
        syncStep('apply-match-keys', () => target.applyMatchKeys(matchKeys, { algorithm: matcherVersion, stale: papers }))
        logger.info?.(`[otter-index] grammar-fill input ${grammarFill} -> ${OTTER_GRAMMAR_FILL_INPUT_VERSION}: rebuilding ${papers.length} papers`)
        if (papers.length * 2 > target.indexedPapers().size) rebuildNote = `全卷重建中（${papers.length}/${target.indexedPapers().size} 卷）`
      }
      target.setMeta('grammar_fill_input_version', OTTER_GRAMMAR_FILL_INPUT_VERSION)
    }
    return false
  }

  const senseMovesFile = path.join(rootDir, 'server', 'paper-dictionary', 'otter-data', 'sense-moves.json')
  // sense-moves.json 变了（按内容摘要）才跑：只处理 rehome 表（词条合并）里新加的键，先把被并义项的标注换到保留词条，
  // 再做同一轮的增量重建，重建出来的保留词条新行直接是已判（otterIndex rehomePlans）。moves 表不在这里自动执行：
  // 走 senseMoves()，先预演再执行。处理过的键记在 meta sense_moves_rehomed；以前的库没有这份记录时，REHOMED_BEFORE_RECORD
  // 里的键算处理过（那时是复制，旧行还留着，那些行不动）。
  // One paper per transaction, yielding between papers, without count deltas: these rows belong to an entry that left
  // the matcher, so the rebuild this same reconcile runs rewrites their papers and moves the counts (12-15 prod wrote
  // 176 rows in one 15.7 s step that read 298 MB for count deltas and held the write lock throughout).
  async function applySenseMoves(target) {
    const text = existsSync(senseMovesFile) ? readFileSync(senseMovesFile, 'utf8') : null
    const digest = text === null ? 'none' : createHash('sha256').update(text).digest('hex').slice(0, 16)
    if (target.meta('sense_moves_digest') === digest) return 0
    let rehome = {}
    try {
      rehome = text === null ? {} : JSON.parse(text).rehome ?? {}
    } catch (error) {
      // 坏文件不拦对账（新卷照常建）；摘要不写，修好后下一轮再跑。
      logger.warn?.(`[otter-index] ALERT sense-moves.json unreadable, re-homing skipped: ${error.message}`)
      return 0
    }
    const done = JSON.parse(target.meta('sense_moves_rehomed') ?? 'null')
      ?? (target.meta('sense_moves_digest') === null ? [] : REHOMED_BEFORE_RECORD)
    const added = Object.fromEntries(Object.entries(rehome).filter(([from]) => !done.includes(from)))
    // 找一份写一份，中间让出：找和写之间不隔别的写入，拿到的不会是旧行；中断了摘要没写，下一轮接着做。
    const phase = track('sense-moves')
    let rows = 0
    try {
      for (const paperId of Object.keys(added).length ? target.annotatedPapers() : []) {
        const plans = target.rehomePlans(added, paperId)
        if (plans.length) {
          target.writeSenseMoves(plans, { actor: 'auto:rehome', reason: 'sense-moves.json rehome', ruleVersion: `rehome-${digest}` })
          rows += plans[0].items.length
        }
        await phase.pause()
      }
    } finally { phase.done() }
    target.setMeta('sense_moves_rehomed', JSON.stringify([...new Set([...done, ...Object.keys(rehome)])].sort()))
    target.setMeta('sense_moves_digest', digest)
    if (rows) logger.info?.(`[otter-index] sense-moves ${digest}: ${rows} annotations re-homed, rule version rehome-${digest}`)
    return rows
  }

  async function reconcileWith(target, { only = null } = {}) {
    const all = await matchEntries()
    await applySenseMoves(target)
    // Rows from before the writing-prompt rule go once, without rebuilding the papers (12-15 prod: 563 rows of
    // w:paragraph in 282 of 306 papers; a rebuild of those would take about half an hour).
    if (target.meta('writing_prompt_rule') !== WRITING_PROMPT_RULE) {
      const dropped = await sliced('writing-prompts', target.dropWritingPromptRowsSteps())
      target.setMeta('writing_prompt_rule', WRITING_PROMPT_RULE)
      if (dropped.rows) logger.info?.(`[otter-index] writing prompts ${WRITING_PROMPT_RULE}: ${dropped.rows} rows of ${dropped.entries} entries dropped in ${dropped.papers} papers`)
    }
    const held = await planMatchChanges(target)
    rebuildHeld = held
    // The entry table (headwords, lists) follows every entry change; the old whole-set version stays in meta
    // as its digest, written only after the papers it reaches are marked.
    if (!held && target.meta('matcher_version') !== entriesDigest) {
      await sliced('sync-entries', target.syncEntriesSteps(all))
      target.setMeta('matcher_version', entriesDigest)
    }
    const excluded = readScopeExclusions(rootDir)
    const refs = syncStep('list-publications', () => listCurrentPublications(openDatabase)).filter(ref => !excluded.has(ref.paper_id))
    const live = new Set(refs.map(ref => ref.paper_id))
    const indexed = syncStep('indexed-papers', () => target.indexedPapers())
    const removed = [...indexed.keys()].filter(id => !live.has(id) && (!only || only.has(id)))
    // Per-paper sense-queue counts for papers indexed before they were kept (once per file), first: until then the
    // sense queue's paper list answers null for them.
    const counts = await sliced('fill-paper-counts', target.fillPaperCountsSteps())
    if (counts?.filled) logger.info?.(`[otter-index] paper counts filled for ${counts.filled} papers`)
    // 实词待判（规划 12-16）：判义虚词名单变了才整列重算，一卷一个事务；名单没有或读坏，这一列保持 NULL。
    const skipList = readSenseSkipList(rootDir)
    // 发布包里本来就有这个文件：不在和读坏一样告警（各记一次）。
    const skipProblem = skipList.missing ? 'missing' : skipList.error ?? ''
    if (skipProblem && target.meta('sense_skip_error') !== skipProblem) {
      logger.warn?.(`[otter-index] ALERT ${SENSE_SKIP_LIST_FILE} ${skipList.missing ? 'missing' : 'unreadable'}, content pending counts left null${skipList.error ? `: ${skipList.error}` : ''}`)
      target.setMeta('sense_skip_error', skipProblem)
    } else if (!skipProblem && target.meta('sense_skip_error')) target.setMeta('sense_skip_error', '')
    const skip = await sliced('sense-skip', target.syncSenseSkipSteps(skipList.digest ? skipList : null))
    if (skip?.filled) logger.info?.(`[otter-index] content pending counts (${skipList.digest}) filled for ${skip.filled} papers`)
    // List indexes a file from before them still lacks, before any write here (seconds on a big file: this
    // thread is the writer's own, sense writes wait in their queue meanwhile).
    const pending = target.pendingIndexes()
    if (pending.length) {
      buildingIndexes = true
      const started = Date.now()
      try { syncStep('build-indexes', () => { for (const sql of pending) target.db.exec(sql) }) } finally { buildingIndexes = false }
      target.indexesBuilt()
      logger.info?.(`[otter-index] built ${pending.length} list indexes in ${Date.now() - started} ms`)
    }
    // 建不成（磁盘满、锁超时）只少了 stale 计数，不能挡住对账；这次运行不再试，重启后再建。
    const queueIndexes = queueIndexFailed ? [] : target.pendingQueueIndexes()
    if (queueIndexes.length) {
      buildingIndexes = true
      const started = Date.now()
      try {
        syncStep('build-queue-index', () => { for (const sql of queueIndexes) target.db.exec(sql) })
        logger.info?.(`[otter-index] built the single-sense index in ${Date.now() - started} ms`)
      } catch (error) {
        queueIndexFailed = true
        logger.warn?.(`[otter-index] single-sense index not built: ${error.message}`)
      } finally { buildingIndexes = false }
    }
    // Catch up on counts a restart or an error left behind.
    await recomputeInChunks(target, target.dirtyEntryIds())
    for (const paperId of removed) await sliced('remove-paper', target.removePaperSteps(paperId))
    const todo = refs.filter(ref => {
      if (only && !only.has(ref.paper_id)) return false
      const have = indexed.get(ref.paper_id)
      const same = have && have.versionName === ref.version_name && have.publicationDigest === ref.publication_digest
        && (held || have.matcherVersion === matcherVersion)
      if (same && have.status === 'failed') {
        // A failed paper is retried at most once an hour until its version changes.
        const key = `${ref.paper_id}@${ref.version_name}@${ref.publication_digest}`
        if (Date.now() - (failedAt.get(key) ?? 0) < 60 * 60_000) return false
        failedAt.set(key, Date.now())
        return true
      }
      return !same || have.visibility !== ref.visibility
    })
    const large = todo.length > BULK_THRESHOLD
    const countsStale = () => Number(target.meta('stats_from_year')) !== target.recentFrom()
      || target.meta('stats_version') !== OTTER_STATS_VERSION
    const bulk = large && (countsStale() || todo.filter(ref => !indexed.has(ref.paper_id)).length > BULK_THRESHOLD)
    // Counts that had drifted before a large run stay drifted when it only moves deltas: the next daily audit then
    // checks the whole library instead of its rotation. Set before the first paper, so a restart half way does not lose it.
    if (large && !bulk) target.setMeta('stat_audit_full_at', '')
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
        // One paper at a time: its counts move by position deltas in its own transaction. A bulk run (first build, new
        // counting rules) marks entries dirty instead and recomputes every entry once at the end.
        const written = await indexPaperSliced(target, paper, { match, matcherVersion, lemmatize, pause: phase.pause,
          sliceMs: RECOMPUTE_SLICE_MS, stillCurrent, recompute: !bulk }).finally(() => phase.done())
        if (!written) { result.skipped++; again = true; continue }
        result.indexed++
        const { reworded = 0, behind = 0, blanks = [] } = written.places ?? {}
        if (reworded || behind) logger.info?.(`[otter-index] ${ref.paper_id}: reworded, ${reworded} judged places carried, ${behind} left behind`)
        for (const blank of blanks) logger.info?.(`[otter-index] ${ref.paper_id}: blank sentence changed, check its options ${JSON.stringify(blank)}`)
        if (written.changed) {
          const { inserted, updated, removed: gone, stored } = written.changed
          logger.info?.(`[otter-index] ${ref.paper_id}: ${inserted} rows in, ${updated} updated, ${gone} out of ${stored} stored; writer held ${written.heldMs} ms`)
        }
      } catch (error) {
        if (error.code === 'OTTER_WRITER_STOPPING') throw error
        result.failed++
        failedAt.set(`${ref.paper_id}@${ref.version_name}@${ref.publication_digest}`, Date.now())
        logger.warn?.(`[otter-index] ${ref.paper_id} ${ref.version_name}: ${error.message}`)
      }
      if (!bulk) await recomputeInChunks(target, target.dirtyEntryIds())
      await sleep(pauseMs)
    }
    if (!bulk) await recomputeInChunks(target, target.dirtyEntryIds())
    // A new year or a new counting rule (OTTER_STATS_VERSION) recomputes every entry, in chunks.
    if (bulk || countsStale()) {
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
      if (error.code === 'OTTER_WRITER_STOPPING') throw error
      logger.warn?.(`[otter-index] extra entries: ${error.message}`)
    }
    await fillListTables(target)
    if (!listTablesOff) await dropObsoleteIndexes(target)
    await auditIfDue(target)
    // Deltas that would have gone negative (counts already drifted): counted in meta, raised until the audit clears it.
    const drift = JSON.parse(target.meta('stat_drift') ?? 'null')
    if (drift && drift.count !== lastDriftCount) {
      lastDriftCount = drift.count
      logger.warn?.(`[otter-index] ALERT stats drift: ${drift.count} delta(s) went below zero, entries marked dirty: ${drift.recent.map(item => item.entryId).join(', ')}`)
      onCondition('otter-stats-drift', { text: `词典统计差额出现负数 ${drift.count} 次（已夹到 0 并整条重算）：${drift.recent.slice(-5).map(item => item.entryId).join('、')}` })
    }
    // The same for the list facets (list tables, contract §8.3).
    const listDrift = JSON.parse(target.meta('list_drift') ?? 'null')
    if (listDrift && listDrift.count !== lastListDriftCount) {
      lastListDriftCount = listDrift.count
      logger.warn?.(`[otter-index] ALERT list tables drift: ${listDrift.count} facet delta(s) went below zero, entries marked dirty: ${listDrift.recent.map(item => item.entryId).join(', ')}`)
      onCondition('otter-stats-drift', { text: `词典列表小表差额出现负数 ${listDrift.count} 次（已夹到 0 并整条重算）：${listDrift.recent.slice(-5).map(item => item.entryId).join('、')}` })
    }
    if (result.indexed || result.removed || result.failed) logger.info?.(`[otter-index] ${JSON.stringify(result)}`)
    return result
  }

  // Read side step 2 (contract §8.3): the rows' list keys, the list indexes, then every entry's list rows, at most
  // LIST_TABLES_BUDGET_MS per reconcile; an unfinished backfill schedules the next reconcile. Off with
  // QUESTION_BANK_OTTER_LIST_TABLES=off (the tables then stay as they are and deltas keep the filled entries).
  const listTablesOff = ['0', 'false', 'off', 'no'].includes(String(env.QUESTION_BANK_OTTER_LIST_TABLES ?? '').toLowerCase())
  async function fillListTables(target) {
    if (listTablesOff || !target.listsReady() || target.tablesReady()) return
    const deadline = performance.now() + LIST_TABLES_BUDGET_MS
    const keys = await sliced('list-keys', target.fillListKeysSteps({ deadline }))
    if (keys.reset) logger.info?.('[otter-index] list tables reset: the generation moved without them; refilling')
    if (keys.keyed) logger.info?.(`[otter-index] list keys written for ${keys.keyed} papers`)
    if (!keys.done) { again = true; return }
    const pending = target.pendingListIndexes()
    if (pending.length) {
      buildingIndexes = true
      const started = Date.now()
      try { syncStep('build-list-indexes', () => { for (const sql of pending) target.db.exec(sql) }) } finally { buildingIndexes = false }
      logger.info?.(`[otter-index] built ${pending.length} list table indexes in ${Date.now() - started} ms`)
      if (performance.now() > deadline) { again = true; return }
    }
    const tables = await sliced('list-tables', target.fillListTablesSteps({ deadline }))
    if (tables.entries || tables.done) {
      logger.info?.(`[otter-index] list tables: ${tables.entries} entries written${tables.done ? ', backfill done' : ', continuing'} (cursor ${target.meta('list_tables_cursor') ?? '-'})`)
    }
    if (!tables.done) again = true
  }
  // The indexes the list table indexes replaced (contract §8.3): one per reconcile, read into the page cache in slices
  // first, then dropped on this thread (sense writes wait for the drop only, not for the reading).
  async function dropObsoleteIndexes(target) {
    const [name, ...rest] = target.obsoleteIndexes()
    if (!name) return
    const started = Date.now()
    const rows = await sliced('warm-old-index', target.warmIndexSteps(name))
    const warmed = Date.now() - started
    buildingIndexes = true
    const dropStart = Date.now()
    try { syncStep('drop-old-index', () => target.db.exec(`DROP INDEX IF EXISTS ${name}`)) } finally { buildingIndexes = false }
    logger.info?.(`[otter-index] dropped ${name} (${rows} rows read in ${warmed} ms, drop ${Date.now() - dropStart} ms)`)
    if (rest.length) again = true
  }

  // Recomputes a rotating batch of entries whole and compares them with the stored counts; a difference is fixed,
  // logged by entry and raised as a condition. Sliced like any other step.
  let lastDriftCount = null
  let lastListDriftCount = null
  async function auditIfDue(target) {
    const { day, hour } = pacificClock(clock())
    if (hour !== auditHourPt || target.meta('stat_audit_day') === day) return
    const whole = !(clock() - Date.parse(target.meta('stat_audit_full_at') ?? '') < AUDIT_FULL_EVERY_MS)
    const started = performance.now()
    let checked = 0
    const fixed = []
    const listsFixed = []
    if (whole) target.setMeta('stat_audit_cursor', '')
    for (;;) {
      const batch = await sliced('stats-audit', target.auditStatsSteps({ limit: whole ? 1000 : AUDIT_ENTRIES }))
      checked += batch.checked
      fixed.push(...batch.fixed)
      listsFixed.push(...(batch.listsFixed ?? []))
      if (!whole || batch.wrapped) break
    }
    target.setMeta('stat_audit_day', day)
    if (whole) target.setMeta('stat_audit_full_at', new Date(clock()).toISOString())
    const scope = whole ? 'whole library' : 'rotation'
    if (fixed.length) {
      logger.warn?.(`[otter-index] ALERT stats audit (${scope}): ${fixed.length} of ${checked} entries differed and were fixed: ${fixed.slice(0, 50).join(', ')}`)
      onCondition('otter-stats-drift', { text: `词典统计自检（${whole ? '整库' : '轮转'}）发现 ${fixed.length} 个词条和整条重算不一致，已修正：${fixed.slice(0, 10).join('、')}` })
    } else {
      logger.info?.(`[otter-index] stats audit (${scope}): ${checked} entries match in ${Math.round(performance.now() - started)} ms`)
      onCondition('otter-stats-drift', null)
    }
    // The list tables (filled entries only): a difference is fixed the same way; logged, and raised with the stats.
    if (listsFixed.length) {
      logger.warn?.(`[otter-index] ALERT list tables audit (${scope}): ${listsFixed.length} of ${checked} entries differed and were fixed: ${listsFixed.slice(0, 50).join(', ')}`)
      onCondition('otter-stats-drift', { text: `词典列表小表自检（${whole ? '整库' : '轮转'}）发现 ${listsFixed.length} 个词条和整条重算不一致，已修正：${listsFixed.slice(0, 10).join('、')}` })
    } else if (target.tablesReady()) {
      logger.info?.(`[otter-index] list tables audit (${scope}): ${checked} entries match`)
    }
  }

  // Dirty entries answer `updating` on the list reads until their recompute (contract §8.3), so they must not stay:
  // every reconcile redoes them, one left at its end brings the next reconcile in 30 s, and any entry dirty for more
  // than DIRTY_ALERT_MS raises an alert with the count (first seen per entry, in this worker's memory).
  const dirtySince = new Map()
  function watchDirty() {
    const target = current()
    if (!target) return 0
    let ids
    try { ids = target.dirtyEntryIds() } catch { return 0 }
    const now = clock()
    const live = new Set(ids)
    for (const id of dirtySince.keys()) if (!live.has(id)) dirtySince.delete(id)
    for (const id of ids) if (!dirtySince.has(id)) dirtySince.set(id, now)
    const stale = ids.filter(id => now - dirtySince.get(id) > DIRTY_ALERT_MS)
    if (stale.length) {
      logger.warn?.(`[otter-index] ALERT dirty entries: ${stale.length} entries dirty for over ${DIRTY_ALERT_MS / 60_000} minutes (${ids.length} dirty): ${stale.slice(0, 20).join(', ')}`)
      onCondition('otter-stat-dirty', { text: `词典有 ${stale.length} 个词条超过 ${DIRTY_ALERT_MS / 60_000} 分钟还在「更新中」（共 ${ids.length} 个待重算）：${stale.slice(0, 5).join('、')}` })
    } else {
      // Cleared unconditionally (like otter-wal): a restarted worker does not know it had raised it.
      onCondition('otter-stat-dirty', null)
    }
    return ids.length
  }

  function run(options) {
    if (running) {
      again = true
      return running
    }
    running = reconcile(options)
      .catch(error => {
        if (error.code === 'OTTER_WRITER_STOPPING') return { stopped: true }
        logger.warn?.(`[otter-index] reconcile failed: ${error.message}`)
        return { error: error.message }
      })
      .finally(() => {
        running = null
        const dirtyLeft = stopping ? 0 : watchDirty()
        if (again && !stopping) {
          again = false
          schedule(1000)
        } else {
          retryDirty(dirtyLeft)
        }
      })
    return running
  }

  let timerDue = null
  function schedule(delayMs = 5000) {
    if (disabled || stopping) return
    clearTimeout(timer)
    timerDue = Date.now() + delayMs
    timer = setTimeout(() => { timerDue = null; run() }, delayMs)
    timer.unref?.()
  }
  // A dirty retry only ever brings a reconcile forward: a sooner one already set (a publish) is kept. After
  // DIRTY_RETRY_LIMIT retries that cleared nothing it stops; the 5-minute interval goes on and the alert shows it.
  let dirtyRetries = 0
  let dirtyBefore = Infinity
  function retryDirty(count) {
    if (!count) { dirtyRetries = 0; dirtyBefore = Infinity; return }
    dirtyRetries = count < dirtyBefore ? 1 : dirtyRetries + 1
    dirtyBefore = count
    if (dirtyRetries > DIRTY_RETRY_LIMIT) return
    if (timerDue !== null && timerDue <= Date.now() + DIRTY_RETRY_MS) return
    schedule(DIRTY_RETRY_MS)
  }

  // A sense write waits until no paper transaction is open and no index is being built (the reconcile gives the
  // thread back between its steps), then runs whole. The caller gets the generation it committed.
  // A batch is written SENSE_WRITE_ROWS rows per transaction (about 0.35 s each on a production-size file), giving
  // the thread back in between, so a paper being published waits for one chunk, not for the whole batch. The deadline
  // only bounds the wait before the first chunk: once a batch has started it is finished, so a caller's timeout never
  // leaves half a batch behind on purpose (sense writes are upserts, a retry after a timeout is safe anyway).
  async function writeSenseAnnotations(rows, options, { deadline = Infinity } = {}) {
    const total = { accepted: 0, added: 0, rejudged: 0, same: 0, rejected: [], touched: 0 }
    let target = null
    // 一批的耗时分解（规划线程 12-13：写回一次 3.6 s 在等什么）：等写入口的时间、各块事务的时间。超过 1 s 记一行。
    const started = performance.now()
    let waited = 0
    let worstChunk = 0
    let chunks = 0
    for (let at = 0; at < rows.length || at === 0; at += SENSE_WRITE_ROWS) {
      const waitStart = performance.now()
      for (;;) {
        if (stopping) throw stopped()
        if (at === 0 && Date.now() > deadline) throw Object.assign(new Error('otter sense write waited past its deadline'), { code: 'OTTER_WRITER_TIMEOUT', status: 503 })
        target = current()
        if (!target) throw Object.assign(new Error('otter index is not ready'), { code: 'OTTER_INDEX_NOT_READY', status: 503 })
        if (!buildingIndexes && !target.writeOpen()) break
        await sleep(5)
      }
      waited += performance.now() - waitStart
      const chunkStart = performance.now()
      const result = target.writeSenseAnnotations(rows.slice(at, at + SENSE_WRITE_ROWS), options)
      worstChunk = Math.max(worstChunk, performance.now() - chunkStart)
      chunks++
      for (const key of ['accepted', 'added', 'rejudged', 'same', 'touched']) total[key] += result[key]
      total.rejected.push(...result.rejected)
      announce()
      if (at + SENSE_WRITE_ROWS < rows.length) await sleep(0)
    }
    // A write-back whose delta went below zero leaves its entries dirty: the next reconcile redoes them.
    if (!running) { const left = watchDirty(); if (left && timerDue === null) retryDirty(left) }
    const ms = performance.now() - started
    if (ms > 1000) {
      logger.info?.(`[otter-index] sense write ${rows.length} rows (${total.touched} touched) in ${Math.round(ms)} ms: ${chunks} chunks, worst ${Math.round(worstChunk)} ms, waited ${Math.round(waited)} ms for the writer`)
    }
    return { ...total, generation: target.generation }
  }

  // 误配标记 / 撤销：等同 writeSenseAnnotations 的空档；先对整批重算预演、和 expect 对不上就不写；然后每 500 行一个事务，
  // 中间让出。撤销的卷置空了 matcher_version，写完排一次对账重新匹配（每份卷只重排一次，5–9 s）。
  async function writeSenseMisfits(rows, options, { deadline = Infinity } = {}) {
    const total = { action: options?.action, accepted: 0, rejected: [], removed: 0, rematch: [] }
    let target = null
    const chunks = misfitChunks(rows)
    for (let i = 0; i < chunks.length; i++) {
      for (;;) {
        if (stopping) throw stopped()
        if (i === 0 && Date.now() > deadline) throw Object.assign(new Error('otter misfit write waited past its deadline'), { code: 'OTTER_WRITER_TIMEOUT', status: 503 })
        target = current()
        if (!target) throw Object.assign(new Error('otter index is not ready'), { code: 'OTTER_INDEX_NOT_READY', status: 503 })
        if (!buildingIndexes && !target.writeOpen()) break
        await sleep(5)
      }
      // expect 只在第一块前对整批核对；之后的块若被同时发卷改掉，那部分拒收，不会写得比预演多（契约 §7.5）。
      if (i === 0 && options?.expect) {
        const plan = planSenseMisfits(target.db, rows, options.action, { sources: options.sources })
        if (plan.rows !== options.expect.rows || plan.digest !== options.expect.digest) {
          throw Object.assign(new Error(`误配预演对不上：现在 ${plan.rows} 行，预演 ${options.expect.rows} 行，请重新预演`),
            { status: 409, code: 'OTTER_MISFIT_PLAN_CHANGED' })
        }
      }
      const result = target.writeSenseMisfits(chunks[i], { ...options, expect: null })
      total.accepted += result.accepted
      total.rejected.push(...result.rejected)
      total.removed += result.removed
      total.rematch.push(...result.rematch)
      announce()
      if (i + 1 < chunks.length) await sleep(0)
    }
    total.rematch = [...new Set(total.rematch)]
    if (total.rematch.length) schedule(0)
    // 差额减到 0 以下会标 dirty：同 writeSenseAnnotations，没在对账时看一眼，留下的提前再对账。
    else if (!running) { const left = watchDirty(); if (left && timerDue === null) retryDirty(left) }
    // 等待放行全量重建（held）时对账不比 matcher_version，这些卷要等放行后才重新匹配。
    const rematchHeld = total.rematch.length > 0 && (rebuildHeld ?? holdFullRebuild)
    return { ...total, pendingRematch: total.rematch.length > 0, rematchHeld, generation: target.generation }
  }

  // 专名标记的预演，只读。在这条线程上算：几百行要翻几百个冷页，放主线程上整个网站跟着停。
  // 每 20 行让一次；对账可能正把一份卷分步重写，每片开始前等写口空出来。
  async function planNames(rows, options, { deadline = Infinity } = {}, planSteps = planNameMarkSteps) {
    const steps = planSteps((await writable(false, deadline)).db, rows, options)
    for (;;) {
      await writable(false, deadline)
      const step = steps.next()
      if (step.done) return step.value
      await sleep(0)
    }
  }
  const nameOptions = options => options.action === 'revoke' ? { ...options, senseUsable: senseUsable() } : options
  async function planNameMarks(rows, options, limits) {
    const { accepted: _, ...plan } = await planNames(rows, nameOptions(options), limits)
    return plan
  }

  // 专名标记 / 替换 / 整批撤（契约 §7.9）：先对整批重算预演、和 expect 对不上就不写；然后每个事务最多 4 份卷，中间让出。
  // 之后的块若被同时发卷改掉，那部分拒收。替换（一批最多 20 行）放在一个事务里，中途出错整批退回。
  async function writeNameMarks(rows, given, { deadline = Infinity } = {}) {
    const options = nameOptions(given)
    const plan = await planNames(rows, options, { deadline })
    if (plan.rows !== options.expect.rows || plan.digest !== options.expect.digest) {
      throw Object.assign(new Error(`专名标记预演对不上：现在 ${plan.rows} 行，预演 ${options.expect.rows} 行，请重新预演`),
        { status: 409, code: 'OTTER_NAME_PLAN_CHANGED' })
    }
    const total = { action: options.action, accepted: 0, rejected: [...plan.rejected], senses: 0, ...(plan.notRestored ? { notRestored: [] } : {}) }
    for (const [i, chunk] of (options.action === 'replace' ? [plan.accepted] : misfitChunks(plan.accepted)).entries()) {
      if (!chunk.length) break
      if (i) await sleep(0)
      const result = (await writable(true, deadline)).writeNameMarks(chunk, options)
      total.accepted += result.accepted
      total.senses += result.senses
      total.rejected.push(...result.rejected)
      total.notRestored?.push(...result.notRestored)
      if (result.senses) announce()
    }
    // 换义项是差额更新统计：同 writeSenseAnnotations，差额减到 0 以下留下的提前再对账。
    if (total.senses && !running) { const left = watchDirty(); if (left && timerDue === null) retryDirty(left) }
    return { ...total, generation: current()?.generation ?? null }
  }

  // 换词条（契约 §7.10，senseSwitch.mjs）：预演、对指纹、写都和专名标记一样；一批最多 20 行，一个事务。
  const switchOptions = options => ({ ...options, senseUsable: senseUsable(), shared: sharedFormEntries(path.dirname(senseMovesFile)) })
  async function planSenseSwitches(rows, options, limits) {
    const { accepted: _, ...plan } = await planNames(rows, switchOptions(options), limits, planSenseSwitchSteps)
    return plan
  }
  async function writeSenseSwitches(rows, given, { deadline = Infinity } = {}) {
    const options = switchOptions(given)
    const plan = await planNames(rows, options, { deadline }, planSenseSwitchSteps)
    if (plan.rows !== options.expect.rows || plan.digest !== options.expect.digest) {
      throw Object.assign(new Error(`换词条预演对不上：现在 ${plan.rows} 行，预演 ${options.expect.rows} 行，请重新预演`),
        { status: 409, code: 'OTTER_SWITCH_PLAN_CHANGED' })
    }
    const total = { action: options.action, accepted: 0, rejected: [...plan.rejected], ...(plan.notRestored ? { notRestored: [...plan.notRestored] } : {}) }
    // 撤回的一批可能是好几次换的，也按 20 行一个事务；每次再核的只有这几处。
    for (const [i, chunk] of misfitChunks(plan.accepted, { maxRows: 20 }).entries()) {
      if (i) await sleep(0)
      const result = (await writable(true, deadline)).writeSenseSwitches(chunk, options)
      total.accepted += result.accepted
      total.rejected.push(...result.rejected)
      total.notRestored?.push(...result.notRestored)
      if (result.accepted) announce()
    }
    if (total.accepted && !running) { const left = watchDirty(); if (left && timerDue === null) retryDirty(left) }
    return { ...total, generation: current()?.generation ?? null }
  }

  // 义项改挂 / 撤回（BUB-561，senseMoves.mjs）。行由这里按 sense-moves.json 的 moves 表推出，调用方不传行；
  // 只有 requeue 由调用方点名（requeueNamed）。
  // 预演只读，给这一批和剩下的数；执行必须带预演的 expect，对不上就 409、什么也不写。写入每个事务最多 4 份卷，写之前在同一个
  // 同步步骤里按卷再归类一次，和这一批的预演不一样的卷跳过（changed），下一批再来。
  async function writable(started, deadline) {
    for (;;) {
      if (stopping) throw stopped()
      if (!started && Date.now() > deadline) throw Object.assign(new Error('otter sense move waited past its deadline'), { code: 'OTTER_WRITER_TIMEOUT', status: 503 })
      const target = current()
      if (!target) throw Object.assign(new Error('otter index is not ready'), { code: 'OTTER_INDEX_NOT_READY', status: 503 })
      if (!buildingIndexes && !target.writeOpen()) return target
      await sleep(5)
    }
  }
  // 撤回要放回去的旧义项得还能用：词条文件里有它，词条也没被并掉。
  function senseUsable() {
    const dataDir = path.dirname(senseMovesFile)
    const redirectFile = path.join(dataDir, 'entry-redirects.json')
    const redirects = existsSync(redirectFile) ? JSON.parse(readFileSync(redirectFile, 'utf8')).redirects ?? {} : {}
    const senses = new Map()
    return senseId => {
      const entryId = senseId.split('#')[0]
      if (Object.hasOwn(redirects, entryId)) return false
      if (!senses.has(entryId)) {
        const file = path.join(dataDir, 'entries', `${entryId.replace(':', '-')}.json`)
        senses.set(entryId, new Set(existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')).senses.map(sense => sense.senseId) : []))
      }
      return senses.get(entryId).has(senseId)
    }
  }
  // 只退指定行：归类、核对预演、写入在同一个同步步骤、同一个事务里，有一行对不上就一行也不写。
  async function requeueNamed({ rows, actor, reason, ruleVersion, dryRun, expect }, deadline) {
    const target = await writable(false, deadline)
    const { plans, ...summary } = planSenseRequeue(target.db, rows, { ruleVersion })
    const paperIds = plans.map(plan => plan.paperId)
    if (dryRun) return { ...summary, dryRun: true, paperIds, generation: target.generation }
    if (summary.rejected.length) {
      const { row, reason: why } = summary.rejected[0]
      throw Object.assign(new Error(`有 ${summary.rejected.length} 行对不上，整批没退（第一行：${row.paperId} ${row.senseId} ${why}），请重新预演`),
        { status: 409, code: 'OTTER_SENSE_REQUEUE_REJECTED' })
    }
    if (!expect || summary.rows !== expect.rows || summary.digest !== expect.digest) {
      throw Object.assign(new Error(`退回预演对不上：现在 ${summary.rows} 处，预演 ${expect?.rows} 处，请重新预演`), { status: 409, code: 'OTTER_SENSE_MOVE_PLAN_CHANGED' })
    }
    const { accepted, rematch } = target.writeSenseMoves(plans, { actor, reason, ruleVersion })
    announce()
    if (rematch.length) schedule(0)
    logger.info?.(`[otter-index] sense moves requeue ${ruleVersion}: ${accepted} named places in ${plans.length} papers`)
    return { ...summary, dryRun: false, accepted, paperIds, changed: [], rematch, pendingRematch: rematch.length > 0,
      rematchHeld: rematch.length > 0 && (rebuildHeld ?? holdFullRebuild), generation: target.generation }
  }
  async function senseMoves({ action, actor, reason = null, ruleVersion, maxPapers, rows = null, dryRun = false, expect = null }, { deadline = Infinity } = {}) {
    if (action === 'requeue') return requeueNamed({ rows, actor, reason, ruleVersion, dryRun, expect }, deadline)
    let target = await writable(false, deadline)
    let planner
    if (action === 'undo') {
      planner = createSenseMoveUndoPlanner(target.db, { ruleVersion, senseExists: senseUsable() })
      if (planner.missingSenses.length) {
        throw Object.assign(new Error(`要放回的旧义项词条里没有了（${planner.missingSenses.slice(0, 5).join('、')}${planner.missingSenses.length > 5 ? ` 等 ${planner.missingSenses.length} 个` : ''}），先把词条那一笔回退再撤回`),
          { status: 409, code: 'OTTER_SENSE_MOVE_OLD_SENSE_GONE' })
      }
    } else if (action === 'reattach') {
      const { moves = {} } = JSON.parse(readFileSync(senseMovesFile, 'utf8'))
      planner = createReattachPlanner(target.db, { editions: createEditionReader({ openDatabase, paperAssetsDir }), moves,
        fixes: JSON.parse(readFileSync(path.join(path.dirname(senseMovesFile), 'reattach-fixes.json'), 'utf8')).places, senseUsable: senseUsable(), ruleVersion })
    } else {
      const all = await matchEntries()
      match ??= await sliced('build-matcher', createIndexMatcherSteps(all))
      const { moves = {} } = JSON.parse(readFileSync(senseMovesFile, 'utf8'))
      target = await writable(false, deadline)
      planner = createSenseMovePlanner(target.db, { moves, match })
    }
    // 对账可能正把一份卷分步重写在没提交的事务里（同一条连接看得到写了一半的块）：每份卷归类之前都等写口空出来。
    const steps = senseMoveBatchSteps(target.db, planner, { action, ruleVersion, maxPapers, all: dryRun })
    const phase = track('sense-moves-plan')
    let batch
    try {
      for (;;) {
        await writable(false, deadline)
        phase.waited()
        const step = steps.next()
        if (step.done) { batch = step.value; break }
        await phase.pause()
      }
    } finally { phase.done() }
    const { plans, ...summary } = batch
    if (dryRun) return { ...summary, dryRun: true, paperIds: plans.map(plan => plan.paperId), generation: target.generation }
    if (!expect || summary.rows !== expect.rows || summary.digest !== expect.digest) {
      throw Object.assign(new Error(`改挂预演对不上：现在 ${summary.rows} 处，预演 ${expect?.rows} 处，请重新预演`),
        { status: 409, code: 'OTTER_SENSE_MOVE_PLAN_CHANGED' })
    }
    const written = []
    const changed = []
    const rematch = []
    let accepted = 0
    // 挂回要拿旧版原文再比一遍，一份卷一步。
    const chunk = action === 'reattach' ? 1 : MISFIT_CHUNK_PAPERS
    for (let at = 0; at < plans.length; at += chunk) {
      target = await writable(at > 0, deadline)
      const now = plans.slice(at, at + chunk).filter(plan => {
        const same = senseMoveDigest(action, ruleVersion, [planner.plan(plan.paperId)]) === senseMoveDigest(action, ruleVersion, [plan])
        if (!same) changed.push(plan.paperId)
        return same
      })
      const result = target.writeSenseMoves(now, { actor, reason, ruleVersion, undo: action === 'undo' })
      accepted += result.accepted
      rematch.push(...result.rematch)
      written.push(...now)
      announce()
      if (at + chunk < plans.length) await sleep(0)
    }
    if (rematch.length) schedule(0)
    else if (!running) { const left = watchDirty(); if (left && timerDue === null) retryDirty(left) }
    logger.info?.(`[otter-index] sense moves ${action} ${ruleVersion}: ${accepted} places in ${written.length} papers, ${rematch.length} to re-match, ${changed.length} changed`)
    return { ...summary, counts: senseMoveCounts(written), dryRun: false, accepted, paperIds: written.map(plan => plan.paperId), changed, rematch,
      pendingRematch: rematch.length > 0, rematchHeld: rematch.length > 0 && (rebuildHeld ?? holdFullRebuild), generation: target.generation }
  }

  return {
    schedule,
    reconcile: run,
    writeSenseAnnotations,
    writeSenseMisfits,
    planNameMarks,
    writeNameMarks,
    planSenseSwitches,
    writeSenseSwitches,
    senseMoves,
    // The generation the read side should key its caches on (null before the file is open).
    generation() { return current()?.generation ?? null },
    memory() {
      const heap = v8.getHeapStatistics()
      return { usedHeapMb: Math.round(heap.used_heap_size / 1048576), totalHeapMb: Math.round(heap.total_heap_size / 1048576),
        externalMb: Math.round(process.memoryUsage().external / 1048576) }
    },
    start({ firstDelayMs = 60_000 } = {}) {
      if (disabled) return
      schedule(firstDelayMs)
      interval = setInterval(() => run(), intervalMs)
      interval.unref?.()
    },
    // Ends the running reconcile at its next step (rolling back an open paper transaction), then closes.
    async stop() {
      stopping = true
      clearTimeout(timer)
      clearInterval(interval)
      await running
      // A reconcile cut short skipped its closing checkpoint: copy what it committed before the file closes
      // (the server gives the worker stopTimeoutMs in all, then terminates it; the WAL stays valid either way).
      if (index) {
        const started = performance.now()
        try {
          const result = index.db.prepare('PRAGMA wal_checkpoint(PASSIVE)').get()
          logger.info?.(`[otter-index] checkpoint on stop ${result.checkpointed}/${result.log} frames in ${Math.round(performance.now() - started)} ms`)
        } catch (error) {
          logger.warn?.(`[otter-index] checkpoint on stop failed: ${error.message}`)
        }
      }
      index?.close()
      index = null
      onCondition('otter-wal', null)
      onCondition('otter-wal-stop', null)
      onCondition('otter-stat-dirty', null)
    },
  }
}
