// 词典第二档的 worker 线程：自己开一条 otter.sqlite 只读连接，读词条元数据、算分档和单卷难度，预算全部词条的搭配、完形同组。
// 一次只做一件；分档一卷一卷算、预算按 10 ms 一片扫，中间先答排队的小请求（词条页不会被全库计算挡几十秒）。
// 消息：{ id, op, args } → { id, ok, value } / { id, ok: false, error }
import { readFileSync } from 'node:fs'
import { GCProfiler, getHeapStatistics } from 'node:v8'
import { parentPort, workerData } from 'node:worker_threads'
import { openOtterIndex } from './otterIndex.mjs'
import { LONG_OPS, NO_META_OPS, createInsightsEngine, metaFromProjection } from './otterInsightsEngine.mjs'
import { CLICK_OPS, senseEntriesFromProjection } from './otterEntryProjection.mjs'
import { encodeSteps, pendingSteps, queuePage, readGaokaoSingleSenseAllow, readSensePriority, staleCountsSteps } from './senseQueue.mjs'
import { readSenseSkipList } from './senseSkipList.mjs'
import { createOtterReads } from './otterReads.mjs'
import { runSteps } from './steps.mjs'

const { rootDir, indexPath, cachePath, precomputedPath = null, paperAssetsDir = null, metaFromMain = false } = workerData
// metaFromMain：服务里词条元数据由主线程从已载好的词典投影过来（'meta' 消息，transfer 的 JSON 字节），worker 不读词条目录。
// 脚本和测试没有主线程词典时照旧自己读。
let projection = null
let projectionArrived = null
const projectionReady = new Promise(resolve => { projectionArrived = resolve })
// 本线程（worker 自己的 V8 isolate）的堆，用 v8.getHeapStatistics。rss 是整个进程的。分档日志带上，上线后看 worker 实际占多少。
// 已用量的高峰大多是还没回收的垃圾（上限越宽 V8 回收越晚；12-12 实测补算加高频词搭配到 97 MB，强制完整回收后 18 MB），
// 所以另记「最近一次完整回收（major GC）后的已用量」，看真实常驻以它为准。
const mb = bytes => Math.round(bytes / 1048576)
// GCProfiler 记下每次回收前后的堆，只在分档补算期间开（记录在 V8 堆外，一直开着会越攒越多）；每算完一卷收一次记录
// （只留最后一次完整回收后的已用量）再接着记。补算以外的时候报的是最近一次补算里的值。
let afterMajorGc = null
let gcProfiler = null
const readMajorGc = ({ restart = true } = {}) => {
  if (!gcProfiler) return
  for (const item of gcProfiler.stop()?.statistics ?? []) {
    if (item.gcType === 'MarkSweepCompact') afterMajorGc = item.afterGC.heapStatistics.usedHeapSize
  }
  gcProfiler = null
  if (restart) {
    gcProfiler = new GCProfiler()
    gcProfiler.start()
  }
}
const heapStats = () => {
  const { used_heap_size: used, total_heap_size: total, external_memory: external } = getHeapStatistics()
  return { heapUsedMb: mb(used), heapTotalMb: mb(total), afterMajorGcMb: afterMajorGc === null ? null : mb(afterMajorGc),
    externalMb: mb(external), processRssMb: mb(process.memoryUsage.rss()), metaSource: metaFromMain ? 'main-thread projection' : 'entries dir' }
}
// 分档补算中每算完一卷记一次堆的高峰（已用、已分配、完整回收后的已用），随分档结果报给主线程写日志。
let peak = null
const notePeak = () => {
  readMajorGc()
  const { used_heap_size: used, total_heap_size: total } = getHeapStatistics()
  peak = { used: Math.max(peak?.used ?? 0, used), total: Math.max(peak?.total ?? 0, total), live: Math.max(peak?.live ?? 0, afterMajorGc ?? 0) }
}
// 本线程读盘量（Linux /proc/thread-self/io）：read_bytes 是真从磁盘读的，rchar 含页缓存命中。SQLite 在本线程同步读。
const ioNow = () => {
  try {
    const text = readFileSync('/proc/thread-self/io', 'utf8')
    const field = name => Number(new RegExp(`^${name}:\\s*(\\d+)`, 'mu').exec(text)?.[1] ?? NaN)
    return { readBytes: field('read_bytes'), rchar: field('rchar') }
  } catch {
    return null
  }
}
// 全库计算（分档、预算）期间开 GCProfiler 记堆高峰和完整回收后的已用量，结果带上 heap（预算另带读盘量）。
async function profiled(work) {
  peak = null
  gcProfiler = new GCProfiler()
  gcProfiler.start()
  const ioBefore = ioNow()
  let result
  try {
    notePeak()
    result = await work()
    notePeak()
  } finally {
    readMajorGc({ restart: false })
  }
  const ioAfter = ioNow()
  const io = ioBefore && ioAfter ? { readMb: mb(ioAfter.readBytes - ioBefore.readBytes), rcharMb: mb(ioAfter.rchar - ioBefore.rchar) } : null
  return result && { ...result, io, heap: { ...heapStats(), peakUsedMb: mb(peak.used), peakTotalMb: mb(peak.total), peakAfterMajorGcMb: mb(peak.live) } }
}
// 判义队列（规划线程 12-13，合用本 worker）：义项投影由主线程送一次（'senses' 消息），单卷清单在这里查库、拼装、编成
// JSON 字节，transfer 回主线程，主线程只转发。每次送来的投影都换上（词典重载时主线程会再送一份）。
// 分步算（BUB-567）：一份大卷冷盘上要 0.7 s，每占满 15 ms 就让出，先答排队的点词。中途写入线程可能提交，所以用一条
// 自己的只读连接，整份清单在同一个读事务里读完；这期间答的别的请求走 indexNow 那条连接，照样读到最新的。
let senses = null
let sensePriority = null
let gaokaoSingle = null
let queueIndex = null
let senseSkip = null
async function senseQueuePaper(args) {
  if (!senses) throw Object.assign(new Error('义项还没送到'), { code: 'OTTER_META_UNAVAILABLE' })
  sensePriority ??= readSensePriority(rootDir)
  gaokaoSingle ??= readGaokaoSingleSenseAllow(rootDir)
  if (!queueIndex?.db) queueIndex = openOtterIndex({ filePath: indexPath, readOnly: true })
  const opened = queueIndex
  if (!opened.ready || !opened.db) throw Object.assign(new Error('獭獭词典出现索引还没启用'), { code: 'OTTER_INDEX_NOT_READY' })
  const entries = senses
  const timing = {}
  function* steps() {
    const pending = yield* pendingSteps(opened, entries, args.paperId, { priority: sensePriority, strays: args.strays === true, gaokaoSingle })
    yield
    const result = queuePage(pending, args)
    yield
    return result && (yield* encodeSteps(result))
  }
  opened.db.exec('BEGIN')
  let bytes
  try {
    bytes = await runSteps(steps(), { timing, pause: drainQuick })
  } finally {
    // 有的错误（读盘失败）SQLite 自己已经回滚；这里再报一次「没有事务」会盖住原来的错误。
    try { opened.db.exec('ROLLBACK') } catch { /* already rolled back */ }
  }
  return bytes ? { status: 200, body: bytes.buffer, timing } : { status: 404, body: null, timing }
}

// 总表的重判处数（BUB-604）：扫一个小索引，和单卷清单共用那条连接，所以也不在它让出时开始。
async function senseQueueStale() {
  if (!senses) throw Object.assign(new Error('义项还没送到'), { code: 'OTTER_META_UNAVAILABLE' })
  if (!queueIndex?.db) queueIndex = openOtterIndex({ filePath: indexPath, readOnly: true })
  // 名单没有或读坏（写入线程会告警）：不数，免得把虚词算进去。
  senseSkip ??= readSenseSkipList(rootDir)
  if (!senseSkip.ids) return { counts: null }
  return { counts: await runSteps(staleCountsSteps(queueIndex, senses, new Set(senseSkip.ids)), { pause: drainQuick }) }
}

const queue = []
let busy = false
let index = null
// 读路径切换的三处查询（契约 §8.3）。看板整表分片建，不进队列（见下），建的时候队列照答。
const reads = createOtterReads({ rootDir })

const indexNow = () => {
  if (!index?.db) index = openOtterIndex({ filePath: indexPath, readOnly: true })
  return index
}

// 分档和全库预算用自己的一条连接：它们让出时手上还开着没读完的查询，SQLite 会让这条连接一直停在旧快照上；
// 和小请求合用的话，这期间答的点词、听里怎么读都是旧数据。
let longIndex = null
const longIndexNow = () => {
  if (!longIndex?.db) longIndex = openOtterIndex({ filePath: indexPath, readOnly: true })
  return longIndex
}
// 词汇报告整份在一个读事务里读，也要自己的连接：让出时答的点词走 indexNow，读得到最新的。
let reportIndex = null
const reportIndexNow = () => {
  if (!reportIndex?.db) reportIndex = openOtterIndex({ filePath: indexPath, readOnly: true })
  return reportIndex
}

// 「听真题里怎么读」「在卷子里」：常用词冷盘上要读几秒到二十几秒，也分步算、中途让出，同样要自己的连接，整次在一个读事务里读。
// 让出时只答点词（drainClicks），所以同一时间只有一个在用它。
let slowIndex = null
async function slowRead(work) {
  if (!slowIndex?.db) slowIndex = openOtterIndex({ filePath: indexPath, readOnly: true })
  const opened = slowIndex
  if (!opened.db) return work(opened)
  opened.db.exec('BEGIN')
  try {
    return await work(opened)
  } finally {
    try { opened.db.exec('ROLLBACK') } catch { /* already rolled back */ }
  }
}

// 每个请求记下几点发出、几点开始、几点答完、读了多少盘，还有排队时前面答的是谁（BUB-653）；主线程只把慢的写进日志。
// 长的请求会中途让出来先答小的：ahead 里带「running」的是还没答完、正让着的那个；nested 是它让出时答掉的几个，
// 它们的时间和读盘也算在它的 runMs、readMb 里。
const clock = () => performance.timeOrigin + performance.now()
const RECENT_ANSWERS = 8
const recent = []
const running = new Set()
function traceOf({ op, sentAt }) {
  const startedAt = clock()
  const io = ioNow()
  const self = { op, startedAt, nested: 0 }
  const waitedBehind = [...running].map(item => `${item.op} running ${Math.round(startedAt - item.startedAt)}`)
  running.add(self)
  return () => {
    const endedAt = clock()
    running.delete(self)
    for (const item of running) if (item.startedAt <= startedAt) item.nested += 1
    const ahead = recent.filter(item => item.endedAt > (sentAt ?? startedAt) && item.startedAt < startedAt)
      .map(item => `${item.op} ${Math.round(item.endedAt - item.startedAt)}`).concat(waitedBehind)
    recent.push({ op, startedAt, endedAt })
    if (recent.length > RECENT_ANSWERS) recent.shift()
    const readBytes = io ? (ioNow()?.readBytes ?? NaN) - io.readBytes : NaN
    return { op, queueMs: Math.max(0, Math.round(startedAt - (sentAt ?? startedAt))), runMs: Math.round(endedAt - startedAt),
      readMb: Number.isFinite(readBytes) ? Math.round(readBytes / 104857.6) / 10 : null, ahead, ...(self.nested ? { nested: self.nested } : {}) }
  }
}

async function answer({ id, op, args = {}, sentAt = null }) {
  const trace = traceOf({ op, sentAt })
  try {
    let value
    if (op === 'warm') { await engine.warm(); value = { loadedPapers: engine.loadedPapers } }
    else if (op === 'bands') value = await profiled(() => engine.bands(longIndexNow()))
    else if (op === 'bandsCached') value = engine.bandsCached(indexNow())
    else if (op === 'precompute') value = await profiled(() => engine.precompute(longIndexNow(), args))
    else if (op === 'heard') value = await slowRead(opened => engine.heard(opened, args, { pause: drainClicks }))
    else if (op === 'paperDifficulty') value = await engine.paperDifficulty(indexNow(), args)
    else if (op === 'vocabReport') value = await engine.vocabReport(reportIndexNow(), args, { pause: drainQuick })
    else if (op === 'collocations') value = engine.collocations(null, args)
    else if (op === 'coOptions') value = engine.coOptions(null, args)
    else if (op === 'precomputeStatus') value = engine.precomputeStatus()
    else if (op === 'stats') value = heapStats()
    else if (op === 'senseQueuePaper') value = await senseQueuePaper(args)
    else if (op === 'senseQueueStale') value = await senseQueueStale()
    else if (op === 'otterSummary') value = reads.summary(indexNow(), args)
    else if (op === 'otterAt') value = reads.at(indexNow(), args)
    else if (op === 'nameNear') value = reads.nameNear(indexNow(), args)
    else if (op === 'otterPassages') value = await slowRead(opened => runSteps(reads.passagesSteps(opened, args), { pause: drainClicks }))
    else if (op === 'otterBoard') value = await reads.board(indexNow(), args)
    else throw new Error(`unknown op ${op}`)
    parentPort.postMessage({ id, ok: true, value, trace: trace() }, value?.body instanceof ArrayBuffer ? [value.body] : [])
  } catch (error) {
    parentPort.postMessage({ id, ok: false, error: { message: error.message, code: error.code ?? null }, trace: trace() })
  }
}

// 下一个答谁：点词的几个插队（BUB-765），其余先来先答。答一个只要一两毫秒，不会饿着别的。
const nextAt = allowed => {
  const click = queue.findIndex(item => CLICK_OPS.has(item.op) && allowed(item))
  return click >= 0 ? click : queue.findIndex(allowed)
}
const small = item => !LONG_OPS.has(item.op)

// 分档、预算让出时，先把排队的小请求答掉（全库计算不在这里开始：一次只跑一个）。
async function drainSmall() {
  for (let at = nextAt(small); at >= 0; at = nextAt(small)) await answer(queue.splice(at, 1)[0])
}

// 听、在卷子里让出时：先收消息，只答点词，别的（包括另一个听）等它答完。
async function drainClicks() {
  await new Promise(resolve => setImmediate(resolve))
  const click = item => CLICK_OPS.has(item.op)
  for (let at = queue.findIndex(click); at >= 0; at = queue.findIndex(click)) await answer(queue.splice(at, 1)[0])
}

// 元数据加载中让出时，只答不需要元数据的请求（heard、stats）：要元数据的请求在这里答会等同一次加载，转圈。
// 冷盘上加载要几秒（生产 12-11 22:32 PT 重启后第一次 heard 排在它后面 19.8 s）。
async function drainNoMeta() {
  const noMeta = item => NO_META_OPS.has(item.op)
  for (let at = nextAt(noMeta); at >= 0; at = nextAt(noMeta)) await answer(queue.splice(at, 1)[0])
}

// 判义清单让出时：先收消息，再答点词这类不要元数据的小请求。别的判义清单不在这里开始（一次只算一份，共用那条连接）。
async function drainQuick() {
  await new Promise(resolve => setImmediate(resolve))
  const quick = item => NO_META_OPS.has(item.op) && !item.op.startsWith('senseQueue')
  for (let at = nextAt(quick); at >= 0; at = nextAt(quick)) await answer(queue.splice(at, 1)[0])
}

const engine = createInsightsEngine({ rootDir, cachePath, precomputedPath, paperAssetsDir,
  ...(metaFromMain ? { loadMeta: async (_rootDir, { pause }) => metaFromProjection(projection ?? await projectionReady, { pause }) } : {}),
  pause: async () => {
  notePeak()
  await drainSmall()
  await new Promise(resolve => setImmediate(resolve))
}, metaPause: async () => {
  await drainNoMeta()
  await new Promise(resolve => setImmediate(resolve))
} })

async function pump() {
  if (busy) return
  busy = true
  try {
    while (queue.length) {
      // 小请求先答，全库计算排后面。
      const at = nextAt(small)
      await answer(queue.splice(at >= 0 ? at : 0, 1)[0])
      // 收一下这期间到的消息：一串小请求连着答时，后到的点词才插得进来。
      await new Promise(resolve => setImmediate(resolve))
    }
  } finally {
    busy = false
  }
}

parentPort.on('message', message => {
  // 词条投影不进队列：要元数据的请求可能已经在等它。
  if (message?.op === 'meta') {
    projection ??= message.bytes
    projectionArrived(projection)
    return
  }
  if (message?.op === 'senses') {
    senses = senseEntriesFromProjection(message.bytes)
    return
  }
  if (message?.op === 'stop') {
    try { index?.close?.(); queueIndex?.close?.(); longIndex?.close?.(); reportIndex?.close?.(); slowIndex?.close?.() } catch { /* closing anyway */ }
    process.exit(0)
  }
  // 看板：有整表时立刻答；第一次要建整表（冷盘一两秒），在旁边分片建，不占着队列。
  if (message?.op === 'otterBoard') {
    answer(message)
    return
  }
  queue.push(message)
  pump()
})
