// 判义队列的 worker 线程（规划线程 12-13）：单卷待判清单在这里查库、拼句子、序列化，主线程只转发字节。
// 自己开一条 otter.sqlite 只读连接；词条义项由主线程从已载好的词典投影过来（'entries' 消息，transfer 的 JSON 字节），
// 不读词条目录。一次答一个请求。
// 消息：{ id, op: 'paper', args: { paperId, kind, limit, cursor } } → { id, ok, value: { status, body } } / { id, ok: false, error }
import { parentPort, workerData } from 'node:worker_threads'
import { openOtterIndex } from './otterIndex.mjs'
import { pendingForPaper, queuePage, readSensePriority } from './senseQueue.mjs'
import { senseEntriesFromProjection } from './senseQueueWorkerClient.mjs'

const { rootDir, indexPath } = workerData
let entries = null
let entriesArrived = null
const entriesReady = new Promise(resolve => { entriesArrived = resolve })
let priority = null
let index = null

const indexNow = () => {
  if (!index?.db) index = openOtterIndex({ filePath: indexPath, readOnly: true })
  return index
}

async function answer({ id, op, args = {} }) {
  try {
    if (op !== 'paper') throw new Error(`unknown op ${op}`)
    const all = entries ?? await entriesReady
    priority ??= readSensePriority(rootDir)
    const opened = indexNow()
    if (!opened.ready || !opened.db) throw Object.assign(new Error('獭獭词典出现索引还没启用'), { code: 'OTTER_INDEX_NOT_READY' })
    const result = queuePage(pendingForPaper(opened, all, args.paperId, { priority }), args)
    const value = result ? { status: 200, body: JSON.stringify(result) } : { status: 404, body: null }
    parentPort.postMessage({ id, ok: true, value })
  } catch (error) {
    parentPort.postMessage({ id, ok: false, error: { message: error.message, code: error.code ?? null } })
  }
}

const queue = []
let busy = false
async function pump() {
  if (busy) return
  busy = true
  try {
    while (queue.length) await answer(queue.shift())
  } finally {
    busy = false
  }
}

parentPort?.on('message', message => {
  if (message?.op === 'entries') {
    entries ??= senseEntriesFromProjection(message.bytes)
    entriesArrived(entries)
    return
  }
  if (message?.op === 'stop') {
    try { index?.close?.() } catch { /* closing anyway */ }
    process.exit(0)
  }
  queue.push(message)
  pump()
})
