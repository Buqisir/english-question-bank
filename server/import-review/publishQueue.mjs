// 服务器自己排队发卷（BUB-755 第 2 步）。
//
// 一次只发一份，走现有的软发布（promoteAgentSoft）和发布进程，所以检查、内存门、发布位和清缓存都和
// 单独发一样；这里只管「什么时候发下一份」和「没发成怎么办」。只有网站进程里这一个执行者。
//
// - 没开始的（忙、内存不够、部署让路、版面核对没做完）放回去，过一会再试，不算失败。
// - 结果没弄清的绝不重发：只读发布操作记录，等发布服务自己对完账；在那之前不发别的。
// - 判断发没发成，看发布操作记录，不看报错的字面。重启以后也一样，按「卷号加版本」去查。
// - 版本被别人换了：标 stale（要重备），跳过。
// - 明确没发成的只拿掉那一份；连着两份，或者内存超限次数涨了，整个停下并推手机。
// - 改动单（BUB-767）排在同一条队里：轮到时先备成一版，再照上面发。备和发都在这一个执行者手里，不会同时做。
import { readFileSync, statfsSync } from 'node:fs'
import { logError, logEvent, runNamed } from '../observability.mjs'
import { promotionMemoryGateConfig, promotionMemoryHeadroom } from './promotionMemoryGate.mjs'

export const PUBLISH_QUEUE = Object.freeze({
  pollMs: 5_000,
  gapMs: 30_000,              // 两份之间至少隔这么久（协调 12-28 定的 30 秒）
  retryMs: 45_000,
  maxStarts: 5,               // 版面核对等「可再试」的拒绝，最多试几次；服务器忙、让路不算在内
  maxInterrupted: 3,          // 同一份发到一半进程没了，满这么多次就不再碰它。部署只等 5 分钟，偶尔打断一次是正常的
  maxFaults: 2,               // 同一张改动单，备卷程序自己出错满这么多次就不再试
  failuresToPause: 2,         // 方案（Owner 2026-12-28 批）：连着两份失败就停
  minFreeBytes: 8 * 1024 ** 3, // 试卷存储盘低于 8 GB 不再接
  maxPressure: 5,             // 整组内存压力（some avg60，%）；2026-12-17 那次网站卡死，内存并没有到硬上限
  settleMs: 5 * 60_000,       // 上一份的词典索引最多等这么久
  senseQuietMs: 3 * 60_000,   // 判义写库停下满 3 分钟
  slowQuietMs: 5 * 60_000,    // 网站卡过一次，满 5 分钟没再卡才接着发
  unclearAlertMs: 10 * 60_000,
  stuckAlertMs: 60 * 60_000,
})

// 不发卷的时段，太平洋时间。备份只有开头拷数据库那一段要避开：当天的日志出现「Backup manifest」就提前放开。
export const PUBLISH_WINDOWS = Object.freeze([
  Object.freeze({ name: 'night-pdf', from: '00:00', to: '02:30' }),
  Object.freeze({ name: 'backup', from: '11:15', to: '13:15', releasedByBackup: true }),
])
const PACIFIC = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', hourCycle: 'h23',
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
function pacific(at) {
  const part = Object.fromEntries(PACIFIC.formatToParts(at).map(({ type, value }) => [type, value]))
  return { day: `${part.year}-${part.month}-${part.day}`, clock: `${part.hour}:${part.minute}` }
}

/** 日志里最近一次备份拷完数据库的那一行，它的目录名就是那次备份开始的时刻（UTC）。 */
export function lastBackupManifestAt(log) {
  const stamps = [...log.matchAll(/^==> Backup manifest\b.*?(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z/gmu)]
  const last = stamps.at(-1)
  return last ? Date.parse(`${last[1]}-${last[2]}-${last[3]}T${last[4]}:${last[5]}:${last[6]}Z`) : null
}

export function publishWindow(at, { windows = PUBLISH_WINDOWS, backupManifestAt = () => null } = {}) {
  const { day, clock } = pacific(at)
  const window = windows.find(({ from, to }) => clock >= from && clock < to)
  if (!window) return null
  if (window.releasedByBackup) {
    const manifest = backupManifestAt()
    if (manifest !== null && manifest <= at) {
      const taken = pacific(manifest)
      if (taken.day === day && taken.clock >= window.from) return null
    }
  }
  return window.name
}

function tailOf(file, bytes = 256 * 1024) {
  try { return readFileSync(file).subarray(-bytes).toString('utf8') } catch { return '' }
}

const NOT_STARTED = new Set(['SERVER_YIELDING', 'IMPORT_REVIEW_PROMOTION_MEMORY_BUSY', 'IMPORT_REVIEW_PROMOTION_BUSY'])
const REPLACED = new Set(['IMPORT_REVIEW_PROMOTION_STALE', 'IMPORT_REVIEW_NOT_FOUND', 'IMPORT_REVIEW_PROMOTION_VISIBILITY_CONFLICT',
  'PAPER_IMPORT_VISIBILITY_CONFLICT'])

/**
 * 一次发布以后（或重启以后）这件任务到底怎样了。
 * `record` 是发布操作记录里这一版的情形；`error` 是这次调用抛出的错，`result` 是它的答复（重启后都没有）。
 */
export function publishOutcome(record, error = null, result = null) {
  if (record.state === 'published') return { kind: 'done', operationId: record.operationId, versionName: record.versionName }
  if (record.state === 'unknown') return { kind: 'unclear', operationId: record.operationId, reasonCode: error?.code ?? 'IMPORT_REVIEW_PROMOTION_UNKNOWN', reason: error?.message }
  const detail = { operationId: record.operationId ?? error?.operationId ?? null, reasonCode: record.reasonCode ?? error?.code ?? null, reason: record.reason ?? error?.message ?? null }
  if (record.state === 'refused' && REPLACED.has(detail.reasonCode)) return { kind: 'stale', ...detail }
  if (record.state === 'refused') return record.retryable ? { kind: 'retry', limited: true, ...detail } : { kind: 'failed', ...detail }
  if (record.state === 'not-begun') return { kind: 'retry', limited: true, ...detail }
  // It answered without starting anything: this exact version already ended earlier, and will answer the same again.
  if (result) {
    const promotion = result.promotion ?? {}
    return ['published', 'idempotent'].includes(result.status)
      ? { kind: 'done', operationId: result.operationId ?? null, versionName: promotion.versionName }
      : { kind: 'failed', operationId: result.operationId ?? null, reasonCode: promotion.failureCode ?? 'PUBLISH_QUEUE_ENDED_EARLIER', reason: `这一版以前发过，结果是 ${result.status}，要重新送审一版` }
  }
  // Nothing on record: the publication never began.
  if (!error || NOT_STARTED.has(error.code)) return { kind: 'retry', limited: false, ...detail }
  if (REPLACED.has(error.code)) return { kind: 'stale', ...detail }
  return error.retryable ? { kind: 'retry', limited: true, ...detail } : { kind: 'failed', ...detail }
}

/**
 * `sheets` 收改动单时才有：{ on(), builder }，没有就只发卷。
 * `store` 任务表；`service` 发布服务；`beginLongJob` 是 deployYield.begin；`busy()` 说出别的重活，没有就是 null；
 * `memory()` 给整组内存 { tight, over, pressure }，tight 是发布自己的内存门现在不放行，over 是超限次数之和；`freeBytes()` 是试卷存储盘剩余。
 */
export function createPublishQueue({
  store, service, revision, sheets = null, beginLongJob, yielding = () => false, busy = () => null, memory = () => null,
  freeBytes = () => null, indexing = () => false, lastSenseWriteAt = () => 0, lastSlowAt = () => 0, backupLog = null, offFile = () => false,
  notify = () => {}, limits = PUBLISH_QUEUE, windows = PUBLISH_WINDOWS, now = () => Date.now(), log = logEvent,
}) {
  let timer = null
  let working = null
  let stopped = false
  let lastEndedAt = 0
  let waitingSince = null
  const told = new Set()
  let blocked = null
  // For the log: how long each reason held the next paper back since the last one ended, in this process's lifetime.
  let waits = { ms: {}, at: null, reason: null }
  let unread = null // our own call came back, but its record could not be read yet: { id, error, result }

  const tell = (key, title, text) => {
    if (told.has(key)) return
    told.add(key)
    try { void Promise.resolve(notify({ title, text })).catch(() => {}) } catch { /* the log line is enough */ }
  }
  function pause(reason) {
    store.pause('publish-queue', reason)
    log('publish-queue-paused', { reason })
    tell(`pause:${reason}`, 'EQB 发卷队列停了', `${reason}。查清后再打开队列。`)
  }

  function noteWait(reason) {
    const at = now()
    // The stretch belongs to what was found when it began; right after a paper ends, to what is found first.
    const held = waits.reason ?? reason
    if (waits.at !== null && held) waits.ms[held] = (waits.ms[held] ?? 0) + at - waits.at
    waits.at = at
    waits.reason = reason
  }

  const quietWindow = () => publishWindow(now(), { windows, backupManifestAt: () => backupLog && lastBackupManifestAt(tailOf(backupLog)) })

  /** 现在为什么不发下一份；能发就是 null。 */
  function blockedBy() {
    const state = store.state()
    if (state.paused) return 'paused'
    if (offFile()) return 'off-file'
    if (yielding()) return 'deploying'
    const at = now()
    const window = quietWindow()
    if (window) return window
    if (at - lastEndedAt < limits.gapMs) return 'gap'
    if (lastEndedAt && at - lastEndedAt < limits.settleMs && indexing()) return 'indexing'
    if (at - lastSenseWriteAt() < limits.senseQuietMs) return 'sense-write'
    if (at - lastSlowAt() < limits.slowQuietMs) return 'slow'
    const other = busy()
    if (other) return other
    const free = freeBytes()
    if (free !== null && free < limits.minFreeBytes) return 'disk'
    const reading = memory()
    if (reading?.tight) return 'memory'
    if (reading && reading.pressure >= limits.maxPressure) return 'memory-pressure'
    return null
  }

  /** `interrupted`：不是这次调用回来的，是进程没了以后查记录得出的。 */
  function settle(job, outcome, { interrupted = false } = {}) {
    const { kind, ...detail } = outcome
    log('publish-queue-job', { job: job.id, paperId: job.target.id, revisionId: job.revisionId, outcome: kind,
      operationId: detail.operationId ?? undefined, reasonCode: detail.reasonCode ?? undefined, attempts: job.attempts, waitedMs: waits.ms })
    waits = { ms: {}, at: now(), reason: null }
    if (kind === 'unclear') return store.unclear(job.id, detail)
    lastEndedAt = now()
    const givenUp = interrupted && job.interrupted + 1 >= limits.maxInterrupted
    if (kind === 'retry' && !givenUp && (!detail.limited || job.retries + 1 < limits.maxStarts)) {
      return store.putBack(job.id, { ...detail, interrupted, delayMs: limits.retryMs })
    }
    waitingSince = null
    told.delete('disk')
    store.finish(job.id, kind === 'retry' ? 'failed' : kind, givenUp && kind === 'retry' ? { ...detail, reasonCode: 'PUBLISH_QUEUE_INTERRUPTED', reason: '每次发到一半进程就没了' } : { ...detail, interrupted })
    if (kind === 'stale') return
    if (kind === 'retry' && givenUp) return pause(`${job.target.id} 发了 ${limits.maxInterrupted} 次，每次发到一半进程就没了`)
    // Each paper got out in the end, but the service went down under every one of them. Asked after every end: the
    // start that finally succeeded was itself not interrupted.
    if (store.interruptedInARow() >= limits.maxInterrupted) return pause(`连着 ${limits.maxInterrupted} 份卷，都是发到一半进程就没了`)
    const { failures } = store.state()
    if (failures >= limits.failuresToPause) pause(`连着 ${failures} 份没发成，最后一份是 ${job.target.id}（${detail.reasonCode ?? '没有原因'}）`)
  }

  const putSheetBack = (sheet, detail) => store.sheets.putBack(sheet.id, { ...detail, delayMs: limits.retryMs })
  function sheetEnded(sheet, state, detail = {}) {
    if (state === 'failed') {
      store.sheets.failed(sheet.id, detail)
      const { failures } = store.state()
      if (detail.interrupted) pause(`${sheet.paperId} 的改动单备了 ${limits.maxInterrupted} 次，每次备到一半进程就没了`)
      else if (failures >= limits.failuresToPause) pause(`连着 ${failures} 份没做成，最后一份是 ${sheet.paperId} 的改动单（${detail.reasonCode ?? '没有原因'}）`)
    } else if (state === 'returned') store.sheets.returned(sheet.id, detail)
    waitingSince = null
    try { sheets?.builder.clean(sheet) } catch (error) { logError('change-sheet-clean-failed', error, { paperId: sheet.paperId }) }
  }

  /** 网站进程没了，这张单停在「正在备」：还没有发，从头再备。 */
  function sheetInterrupted(sheet) {
    const givenUp = sheet.interrupted + 1 >= limits.maxInterrupted
    log('change-sheet', { sheet: sheet.id, paperId: sheet.paperId, outcome: givenUp ? 'failed' : 'interrupted', step: sheet.step, attempts: sheet.attempts })
    if (givenUp) sheetEnded(sheet, 'failed', { interrupted: true, reasonCode: 'CHANGE_SHEET_INTERRUPTED', reason: '每次备到一半进程就没了' })
    else putSheetBack(sheet, { interrupted: true, reasonCode: 'CHANGE_SHEET_INTERRUPTED', reason: `备到 ${sheet.step} 时进程没了` })
  }

  async function buildSheet(waiting) {
    if (!store.sheets.start(waiting.id)) return
    const sheet = store.sheets.get(waiting.id)
    const overBefore = memory()?.over ?? null
    const mayStart = () => store.state().paused ? 'paused' : offFile() ? 'off-file' : !sheets.on() ? 'sheets-off' : quietWindow()
    const { outcome, error, ...detail } = await sheets.builder.build(sheet, { rows: store.sheets, mayStart })
    if (error && outcome === 'fault') logError('change-sheet-fault', error, { paperId: sheet.paperId })
    let ended = outcome
    if (outcome === 'ready') {
      if (store.sheets.ready(sheet.id, detail)) sheetEnded(sheet, 'ready')
      else { ended = 'later'; putSheetBack(sheet, { reasonCode: 'PUBLISH_QUEUE_CONFLICT', reason: '这份卷排着另一版，等它发完再备' }) }
    } else if (outcome === 'later') putSheetBack(sheet, detail)
    else if (outcome === 'returned') sheetEnded(sheet, 'returned', detail)
    else if (sheet.faults + 1 < limits.maxFaults) putSheetBack(sheet, { ...detail, fault: true })
    else { ended = 'failed'; sheetEnded(sheet, 'failed', detail) }
    const { state, peakMb } = store.sheets.get(sheet.id)
    log('change-sheet', { sheet: sheet.id, paperId: sheet.paperId, outcome: ended, state, revisionId: detail.revisionId, reasonCode: detail.reasonCode ?? undefined,
      attempts: sheet.attempts, buildMs: detail.buildMs, peakMb: detail.peakMb ?? peakMb ?? undefined })
    if (overBefore !== null && (memory()?.over ?? 0) > overBefore) pause(`备 ${sheet.paperId} 的时候，服务器内存超限次数涨了`)
  }

  /** 正在发或没弄清的那一份：只查记录，不重发。 */
  function reconcile(job) {
    const record = service.softPublicationRecord(job.target.id, job.revisionId, { since: job.startedAt })
    if (record.state === 'unknown') {
      if (job.state !== 'unclear') store.unclear(job.id, { operationId: record.operationId, reasonCode: 'IMPORT_REVIEW_PROMOTION_UNKNOWN', reason: '发布中断过，等发布服务对账' })
      if (now() - Date.parse(job.startedAt) > limits.unclearAlertMs) {
        tell(`unclear:${job.id}`, 'EQB 有一份卷发布结果没弄清', `${job.target.id}，操作号 ${record.operationId}。队列等它对完账，不会重发。`)
      }
      return
    }
    const own = unread?.id === job.id ? unread : null
    unread = null
    settle(job, publishOutcome(record, own?.error, own?.result), { interrupted: !own })
  }

  async function publish(job) {
    const current = revision(job.revisionId)
    if (!current || current.bundleDigest !== job.bundleDigest) {
      if (store.start(job.id)) settle(store.get(job.id), { kind: 'stale', reasonCode: 'PUBLISH_QUEUE_REVISION_CHANGED', reason: '这一版不在了，或内容和排队时不同' })
      return
    }
    // 先记「正在发」再动手：中途断了，重启后凭这一行去查记录。
    if (!store.start(job.id)) return
    const started = store.get(job.id)
    let error = null
    let result = null
    // Counted by the kernel for the whole service, PDF work included: only growth during our own publication is ours.
    const overBefore = memory()?.over ?? null
    // Waiting for memory can take minutes: whatever says stop meanwhile is asked again just before the start.
    const onStart = () => store.state().paused || offFile() || quietWindow() ? null : beginLongJob('publication')
    try {
      result = await service.promoteAgentSoft(job.target.id, job.revisionId,
        { intent: 'publish', bundleDigest: job.bundleDigest, rendererBuildId: current.rendererBuildId }, job.actor, { onStart })
    } catch (caught) { error = caught }
    let record
    try { record = service.softPublicationRecord(job.target.id, job.revisionId, { since: started.startedAt }) } catch (failure) {
      // The record cannot be read now: say nothing about the outcome, look again on the next turn.
      logError('publish-queue-record-unreadable', failure, { paperId: job.target.id })
      unread = { id: job.id, error, result }
      return
    }
    settle(started, publishOutcome(record, error, result))
    if (overBefore !== null && (memory()?.over ?? 0) > overBefore) pause(`发 ${job.target.id} 的时候，服务器内存超限次数涨了`)
  }

  async function turn() {
    const active = store.active()
    if (active) { blocked = 'reconciling'; return reconcile(active) }
    // Nothing is built while this turn starts, so a sheet still marked "building" lost its process.
    const lost = store.sheets.building()
    if (lost) return sheetInterrupted(lost)
    const job = store.next()
    const sheet = sheets?.on() ? store.sheets.next() : null
    const work = sheet && !(job?.createdAt <= sheet.createdAt) ? sheet : job
    const left = store.counts().waiting || (sheets?.on() && store.sheets.counts().waiting)
    blocked = work ? blockedBy() : null
    if (work || left) noteWait(work ? blocked ?? (work === sheet ? 'building' : null) : 'retry')
    else waits = { ms: {}, at: null, reason: null }
    if (!work || blocked === 'paused') {
      // A paper put back is not due for a moment, and still waits.
      if (work || !left) waitingSince = null
      return
    }
    // Counted since the last paper that ended, so one turned away again and again is noticed too.
    waitingSince = windows.some(({ name }) => name === blocked) ? now() : waitingSince ?? now()
    if (now() - waitingSince > limits.stuckAlertMs) {
      tell(`stuck:${waitingSince}`, 'EQB 发卷队列一个小时没发出一份', `一直在等：${blocked ?? work.reasonCode ?? '没有原因'}。`)
    }
    if (blocked) {
      if (blocked === 'disk') tell('disk', 'EQB 发卷队列在等存储盘', '试卷存储盘剩余低于 8 GB，队列不再接下一份。')
      return
    }
    await (work === sheet ? buildSheet(sheet) : publish(job))
  }

  function tick() {
    if (stopped || working) return working
    working = Promise.resolve(runNamed('publish-queue', turn))
      .catch(error => logError('publish-queue-failed', error))
      .finally(() => { working = null })
    return working
  }
  return {
    tick,
    start() {
      timer ||= setInterval(tick, limits.pollMs)
      timer.unref()
    },
    stop() { stopped = true; clearInterval(timer) },
    status: () => ({ ...store.state(), waitingFor: blocked, counts: store.counts(), active: store.active(),
      sheets: { on: Boolean(sheets?.on()), counts: store.sheets.counts(), building: store.sheets.building() } }),
    resume(by) { told.clear(); store.resume(by) },
    pause: (by, reason) => store.pause(by, reason),
  }
}

/** 整组内存够不够再发一份（和发布自己的内存门同一条线）、超限次数和内存压力；不在 cgroup 里（开发、测试）就是 null。 */
export function readServiceMemory(sample, read = file => readFileSync(file, 'utf8'), config = promotionMemoryGateConfig()) {
  const reading = sample()
  if (!reading) return null
  let over = null
  try {
    const events = read(`/sys/fs/cgroup${reading.cgroup}/memory.events`)
    const count = name => Number(new RegExp(`^${name} (\\d+)$`, 'mu').exec(events)?.[1] ?? 0)
    over = count('max') + count('oom')
  } catch { /* no events file */ }
  let pressure = null
  try {
    const some = /^some .*\bavg60=([\d.]+)/mu.exec(read(`/sys/fs/cgroup${reading.cgroup}/memory.pressure`))
    if (some) pressure = Number(some[1])
  } catch { /* the kernel keeps no pressure numbers */ }
  return { tight: !promotionMemoryHeadroom(reading, config).ok, over, pressure }
}

export function freeBytesOf(directory) {
  try { const { bavail, bsize } = statfsSync(directory); return bavail * bsize } catch { return null }
}
