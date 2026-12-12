// 主线程这边的词典第二档 worker 客户端：第一次用时起 worker，按 id 对上回复。worker 退出时手上的请求都失败，
// 下一次请求再起（两次之间至少隔 RESPAWN_MS，防止一直崩一直起）。主线程只收发消息，不读词条、不按卷算。
import path from 'node:path'
import { Worker } from 'node:worker_threads'

const RESPAWN_MS = 60_000
const CALL_TIMEOUT_MS = 30_000
// 词条元数据 + 词形表 + 一条只读连接；超了 worker 自己 OOM 退出，不拖垮主进程。
const MAX_OLD_GENERATION_MB = 768

export const BAND_CACHE_FILE = 'vocab-bands-cache.json'

// 索引文件路径从现有只读连接问出来（PRAGMA database_list 只读元数据，不碰表）。
export function otterIndexFilePath(index) {
  try {
    return index?.db?.prepare('PRAGMA database_list').all().find(row => row.name === 'main')?.file || null
  } catch {
    return null
  }
}

export function createInsightsWorkerClient({ rootDir, now = () => Date.now(), logger = console,
  workerUrl = new URL('./otterInsightsWorker.mjs', import.meta.url) } = {}) {
  let worker = null
  let workerIndexPath = null
  let lastSpawn = -Infinity
  let nextId = 1
  const pending = new Map()

  const failAll = error => {
    for (const [id, request] of pending) {
      clearTimeout(request.timer)
      request.reject(error)
      pending.delete(id)
    }
  }
  const hold = () => { if (worker) { if (pending.size) worker.ref(); else worker.unref() } }

  function spawn(indexPath) {
    if (now() - lastSpawn < RESPAWN_MS) throw Object.assign(new Error('词典计算线程刚退出，稍后再试'), { code: 'OTTER_INSIGHTS_DOWN' })
    lastSpawn = now()
    const spawned = new Worker(workerUrl, {
      name: 'otter-insights',
      workerData: { rootDir, indexPath, cachePath: path.join(path.dirname(indexPath), BAND_CACHE_FILE) },
      resourceLimits: { maxOldGenerationSizeMb: MAX_OLD_GENERATION_MB },
    })
    spawned.on('message', message => {
      const request = pending.get(message?.id)
      if (!request) return
      pending.delete(message.id)
      clearTimeout(request.timer)
      hold()
      if (message.ok) request.resolve(message.value)
      else request.reject(Object.assign(new Error(message.error?.message ?? 'otter insights failed'), { code: message.error?.code }))
    })
    spawned.on('error', error => logger.warn?.(`[otter-insights] worker error: ${error.stack ?? error.message}`))
    spawned.on('exit', code => {
      if (worker !== spawned) return
      worker = null
      if (code) logger.warn?.(`[otter-insights] worker ended (code ${code})`)
      failAll(Object.assign(new Error('词典计算线程退出了'), { code: 'OTTER_INSIGHTS_DOWN' }))
    })
    spawned.unref()
    worker = spawned
    workerIndexPath = indexPath
    return spawned
  }

  return {
    // op 见 otterInsightsWorker.mjs；timeoutMs: Infinity 给分档（全库首算可能要几十秒）。
    call(index, op, args = {}, { timeoutMs = CALL_TIMEOUT_MS } = {}) {
      const indexPath = otterIndexFilePath(index)
      if (!indexPath) return Promise.reject(Object.assign(new Error('词典索引还没启用'), { code: 'OTTER_INDEX_NOT_READY' }))
      if (worker && workerIndexPath !== indexPath) {
        // 换了索引文件：旧 worker 的退出回调认不出它，手上的请求在这里先失败（不然分档 running 永远不清）。
        const ending = worker
        worker = null
        failAll(Object.assign(new Error('词典索引换了文件'), { code: 'OTTER_INSIGHTS_DOWN' }))
        ending.terminate()
      }
      try {
        if (!worker) spawn(indexPath)
      } catch (error) {
        return Promise.reject(error)
      }
      const id = nextId++
      return new Promise((resolve, reject) => {
        const timer = Number.isFinite(timeoutMs)
          ? setTimeout(() => { pending.delete(id); hold(); reject(Object.assign(new Error('词典计算超时'), { code: 'OTTER_INSIGHTS_TIMEOUT' })) }, timeoutMs)
          : null
        timer?.unref?.()
        pending.set(id, { resolve, reject, timer })
        hold()
        worker.postMessage({ id, op, args })
      })
    },
    async stop() {
      const ending = worker
      worker = null
      failAll(Object.assign(new Error('stopped'), { code: 'OTTER_INSIGHTS_DOWN' }))
      if (ending) await ending.terminate()
    },
  }
}
