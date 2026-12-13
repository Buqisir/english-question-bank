// 主线程这边的判义队列 worker 客户端（规划线程 12-13：单卷待判清单冷读时主线程卡 146–221 ms，挪进 worker）。
// 第一次用时起 worker，送一次词条义项投影；按 id 对上回复。闲 IDLE_MS 没有请求就停掉 worker（判义只在凌晨成批调），
// 下次请求再起。worker 退出时手上的请求都失败（503，调用方重试）。主线程不查库、不拼、不序列化清单。
import { Worker } from 'node:worker_threads'

const CALL_TIMEOUT_MS = 30_000
const IDLE_MS = 5 * 60_000
const RESPAWN_MS = 5_000
// 义项投影（约 6,200 条）+ 一份卷的清单（模拟卷最大约 3.5 MB JSON）+ 一条只读连接。
const MAX_OLD_GENERATION_MB = 128

/**
 * 义项投影：[entryId, kind, headword, [[senseId, pos, glossZh, folded], ...]] 的 JSON 字节。主线程分片编（每 sliceMs 让出一次）。
 * 和 senseEntryOf 的字段一一对应，worker 里还原成同样的 Map（senseEntriesFromProjection）。
 */
export async function senseProjectionOf(senseEntries, { sliceMs = 5, pause = () => new Promise(resolve => setImmediate(resolve)), stats = {} } = {}) {
  const started = performance.now()
  const parts = []
  let sliceStart = performance.now()
  let worstSlice = 0
  for (const entry of senseEntries.values()) {
    parts.push(JSON.stringify([entry.entryId, entry.kind, entry.headword,
      entry.senses.map(sense => [sense.senseId, sense.pos ?? null, sense.glossZh ?? '', sense.folded ? 1 : 0])]))
    if (performance.now() - sliceStart >= sliceMs) {
      worstSlice = Math.max(worstSlice, performance.now() - sliceStart)
      await pause()
      sliceStart = performance.now()
    }
  }
  const bytes = Buffer.from(`[${parts.join(',')}]`, 'utf8')
  worstSlice = Math.max(worstSlice, performance.now() - sliceStart)
  Object.assign(stats, { entries: parts.length, bytes: bytes.length, ms: Math.round(performance.now() - started), worstSliceMs: Math.round(worstSlice) })
  return bytes
}

export function senseEntriesFromProjection(bytes) {
  const map = new Map()
  for (const [entryId, kind, headword, senses] of JSON.parse(Buffer.from(bytes).toString('utf8'))) {
    map.set(entryId, { entryId, kind, headword, senses: senses.map(([senseId, pos, glossZh, folded]) =>
      ({ senseId, pos, glossZh, folded: Boolean(folded) })) })
  }
  return map
}

// projection：() → Promise<Buffer>，本次词典的义项投影（调用方按词典对象缓存）。
export function createSenseQueueWorkerClient({ rootDir, logger = console, now = () => Date.now(),
  workerUrl = new URL('./senseQueueWorker.mjs', import.meta.url), idleMs = IDLE_MS, timeoutMs = CALL_TIMEOUT_MS,
  maxOldGenerationMb = MAX_OLD_GENERATION_MB } = {}) {
  let worker = null
  let workerIndexPath = null
  let workerProjection = null
  let lastSpawn = -Infinity
  let idleTimer = null
  let nextId = 1
  const pending = new Map()

  const failAll = error => {
    for (const [id, request] of pending) {
      clearTimeout(request.timer)
      request.reject(error)
      pending.delete(id)
    }
  }
  const end = target => {
    if (!target) return
    if (worker === target) worker = null
    target.terminate().catch(() => {})
  }
  const armIdle = () => {
    clearTimeout(idleTimer)
    idleTimer = null
    if (!worker) return
    if (pending.size) { worker.ref(); return }
    worker.unref()
    const target = worker
    idleTimer = setTimeout(() => { if (worker === target && !pending.size) end(target) }, idleMs)
    idleTimer.unref?.()
  }

  function spawn(indexPath) {
    if (now() - lastSpawn < RESPAWN_MS) throw Object.assign(new Error('判义队列线程刚退出，稍后再试'), { code: 'SENSE_QUEUE_WORKER_DOWN' })
    lastSpawn = now()
    const spawned = new Worker(workerUrl, { name: 'sense-queue', workerData: { rootDir, indexPath },
      resourceLimits: { maxOldGenerationSizeMb: maxOldGenerationMb } })
    spawned.on('message', message => {
      const request = pending.get(message?.id)
      if (!request) return
      pending.delete(message.id)
      clearTimeout(request.timer)
      armIdle()
      if (message.ok) request.resolve(message.value)
      else request.reject(Object.assign(new Error(message.error?.message ?? 'sense queue failed'), { code: message.error?.code }))
    })
    spawned.on('error', error => logger.warn?.(`[sense-queue] worker error: ${error?.code === 'ERR_WORKER_OUT_OF_MEMORY'
      ? `out of memory (cap ${maxOldGenerationMb} MB)` : error?.stack ?? error?.message}`))
    spawned.on('exit', code => {
      if (worker !== spawned) return
      worker = null
      if (code) logger.warn?.(`[sense-queue] worker ended (code ${code})`)
      failAll(Object.assign(new Error('判义队列线程退出了'), { code: 'SENSE_QUEUE_WORKER_DOWN' }))
    })
    spawned.unref()
    worker = spawned
    workerIndexPath = indexPath
    workerProjection = null
    return spawned
  }

  // args: { paperId, kind, limit, cursor } → { status: 200, body: JSON 字符串 } / { status: 404, body: null }
  async function paper(indexPath, projection, args) {
    if (worker && workerIndexPath !== indexPath) {
      const ending = worker
      worker = null
      failAll(Object.assign(new Error('词典索引换了文件'), { code: 'SENSE_QUEUE_WORKER_DOWN' }))
      end(ending)
    }
    if (!worker) spawn(indexPath)
    const target = worker
    if (workerProjection !== projection) {
      let bytes
      try { bytes = await projection } catch (error) { armIdle(); throw error }
      if (worker !== target) throw Object.assign(new Error('判义队列线程退出了'), { code: 'SENSE_QUEUE_WORKER_DOWN' })
      if (workerProjection !== projection) {
        // 送一份副本（transfer 之后主线程这边缓存的那份还在）。
        const copy = new Uint8Array(bytes).buffer
        target.postMessage({ op: 'entries', bytes: copy }, [copy])
        workerProjection = projection
      }
    }
    const id = nextId++
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id)
        armIdle()
        reject(Object.assign(new Error('判义队列计算超时'), { code: 'SENSE_QUEUE_TIMEOUT' }))
      }, timeoutMs)
      timer.unref?.()
      pending.set(id, { resolve, reject, timer })
      armIdle()
      target.postMessage({ id, op: 'paper', args })
    })
  }

  return {
    paper,
    running: () => Boolean(worker),
    async stop() {
      clearTimeout(idleTimer)
      const ending = worker
      worker = null
      failAll(Object.assign(new Error('stopped'), { code: 'SENSE_QUEUE_WORKER_DOWN' }))
      if (ending) await ending.terminate()
    },
  }
}
