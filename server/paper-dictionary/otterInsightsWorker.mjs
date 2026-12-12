// 词典第二档的 worker 线程：自己开一条 otter.sqlite 只读连接，读词条元数据、算分档和单卷难度、搭配、完形同组。
// 一次只做一件；分档一卷一卷算，每卷之间先答排队的小请求（词条页不会被全库分档挡几十秒）。
// 消息：{ id, op, args } → { id, ok, value } / { id, ok: false, error }
import { parentPort, workerData } from 'node:worker_threads'
import { openOtterIndex } from './otterIndex.mjs'
import { createInsightsEngine } from './otterInsightsEngine.mjs'

const { rootDir, indexPath, cachePath } = workerData
// 本线程的 V8 堆（不含主线程）；rss 是整个进程的。分档日志带上，上线后看 worker 实际占多少。
const heapStats = () => {
  const { heapUsed, heapTotal, external, arrayBuffers, rss } = process.memoryUsage()
  const mb = bytes => Math.round(bytes / 1048576)
  return { heapUsedMb: mb(heapUsed), heapTotalMb: mb(heapTotal), externalMb: mb(external + arrayBuffers), processRssMb: mb(rss) }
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
    if (op === 'warm') { engine.warm(); value = { loadedPapers: engine.loadedPapers } }
    else if (op === 'bands') value = { ...await engine.bands(indexNow()), heap: heapStats() }
    else if (op === 'paperDifficulty') value = engine.paperDifficulty(indexNow(), args)
    else if (op === 'collocations') value = engine.collocations(indexNow(), args)
    else if (op === 'coOptions') value = engine.coOptions(indexNow(), args)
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

const engine = createInsightsEngine({ rootDir, cachePath, pause: async () => {
  await drainSmall()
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
