// 词典第二档的 worker 线程：自己开一条 otter.sqlite 只读连接，读词条元数据、算分档和单卷难度、搭配、完形同组。
// 一次只做一件；分档一卷一卷算，每卷之间先答排队的小请求（词条页不会被全库分档挡几十秒）。
// 消息：{ id, op, args } → { id, ok, value } / { id, ok: false, error }
import { GCProfiler, getHeapStatistics } from 'node:v8'
import { parentPort, workerData } from 'node:worker_threads'
import { openOtterIndex } from './otterIndex.mjs'
import { NO_META_OPS, createInsightsEngine } from './otterInsightsEngine.mjs'

const { rootDir, indexPath, cachePath, paperAssetsDir = null } = workerData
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
    externalMb: mb(external), processRssMb: mb(process.memoryUsage.rss()) }
}
// 分档补算中每算完一卷记一次堆的高峰（已用、已分配、完整回收后的已用），随分档结果报给主线程写日志。
let peak = null
const notePeak = () => {
  readMajorGc()
  const { used_heap_size: used, total_heap_size: total } = getHeapStatistics()
  peak = { used: Math.max(peak?.used ?? 0, used), total: Math.max(peak?.total ?? 0, total), live: Math.max(peak?.live ?? 0, afterMajorGc ?? 0) }
}
const queue = []
let busy = false
let index = null

const indexNow = () => {
  if (!index?.db) index = openOtterIndex({ filePath: indexPath, readOnly: true })
  return index
}

async function answer({ id, op, args = {} }) {
  try {
    let value
    if (op === 'warm') { await engine.warm(); value = { loadedPapers: engine.loadedPapers } }
    else if (op === 'bands') {
      peak = null
      gcProfiler = new GCProfiler()
      gcProfiler.start()
      let result
      try {
        notePeak()
        result = await engine.bands(indexNow())
        notePeak()
      } finally {
        readMajorGc({ restart: false })
      }
      value = result && { ...result, heap: { ...heapStats(), peakUsedMb: mb(peak.used), peakTotalMb: mb(peak.total), peakAfterMajorGcMb: mb(peak.live) } }
    }
    else if (op === 'heard') value = engine.heard(indexNow(), args)
    else if (op === 'paperDifficulty') value = await engine.paperDifficulty(indexNow(), args)
    else if (op === 'collocations') value = await engine.collocations(indexNow(), args)
    else if (op === 'coOptions') value = await engine.coOptions(indexNow(), args)
    else if (op === 'stats') value = heapStats()
    else throw new Error(`unknown op ${op}`)
    parentPort.postMessage({ id, ok: true, value })
  } catch (error) {
    parentPort.postMessage({ id, ok: false, error: { message: error.message, code: error.code ?? null } })
  }
}

// 分档算完一卷让出时，先把排队的小请求答掉（分档本身不会再进队列：主线程同一时刻只发一个分档）。
async function drainSmall() {
  while (queue.length && queue[0].op !== 'bands') await answer(queue.shift())
}

// 元数据加载中让出时，只答不需要元数据的请求（heard、stats）：要元数据的请求在这里答会等同一次加载，转圈。
// 冷盘上加载要几秒（生产 12-11 22:32 PT 重启后第一次 heard 排在它后面 19.8 s）。
async function drainNoMeta() {
  for (let at = queue.findIndex(item => NO_META_OPS.has(item.op)); at >= 0; at = queue.findIndex(item => NO_META_OPS.has(item.op))) {
    await answer(queue.splice(at, 1)[0])
  }
}

const engine = createInsightsEngine({ rootDir, cachePath, paperAssetsDir, pause: async () => {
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
      // 小请求先答，分档排后面。
      const at = queue.findIndex(item => item.op !== 'bands')
      await answer(queue.splice(at >= 0 ? at : 0, 1)[0])
    }
  } finally {
    busy = false
  }
}

parentPort.on('message', message => {
  if (message?.op === 'stop') {
    try { index?.close?.() } catch { /* closing anyway */ }
    process.exit(0)
  }
  queue.push(message)
  pump()
})
