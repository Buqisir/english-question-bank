// 主线程这边的词典第二档 worker 客户端：第一次用时起 worker，按 id 对上回复。worker 退出时手上的请求都失败，
// 下一次请求再起（两次之间至少隔 RESPAWN_MS，防止一直崩一直起）。主线程只收发消息，不读词条、不按卷算。
import path from 'node:path'
import { Worker } from 'node:worker_threads'
import { LONG_OPS, NO_META_OPS } from './otterEntryProjection.mjs'

const RESPAWN_MS = 60_000
const CALL_TIMEOUT_MS = 30_000
// 等了这么久才答的请求写一行日志，分开排队和执行；全库计算本来就久，不记（BUB-653）。
const SLOW_CALL_MS = 300
// 词条元数据 + 词形表 + 一条只读连接；超了 worker 自己 OOM 退出，不拖垮主进程。
// 12-12 实测（真实词条目录 + 300 卷合成库）：载完元数据堆 53 MB，补算高峰 84 MB，闲 30 s 后 19 MB。
// 12-11 20:57 PT 生产第一次补算（同时开了高频词 time 的词条页）已分配到 164 MB；但那主要是没回收的垃圾：强制完整回收后
// 只剩 18 MB，上限临时设 40 MB 整套测试（补算 + time 的搭配）也跑得完。上限宽了 V8 只会回收得更晚、RSS 更大。
// 合成库最坏情况（time 出现在 300 卷每句听力原文里，补算同时算它的搭配）：GCProfiler 记到完整回收后最高 97 MB，仍在上限内。
// 规划线程 12-12 定 128 MB；出现一次超限退出就告诉它，再放宽。
const MAX_OLD_GENERATION_MB = 128
// 连续这么多次因内存超限退出就不再自动起，接口回到停用状态，等人处理（不无限循环）。
const OOM_HALT_AFTER = 3

// 服务里只起一个词典第二档 worker：词条接口那边（otterInsightRoutes）建好客户端后登记在这里，判义队列接口复用同一个
// （规划线程 12-13：主机内存紧，能合用 worker 就合用）。
let sharedClientFor = null
export function shareInsightsClient(getter) { sharedClientFor = getter }
export function sharedInsightsClient(context) { return sharedClientFor?.(context) ?? null }

export const BAND_CACHE_FILE = 'vocab-bands-cache.json'
export const PRECOMPUTED_FILE = 'otter-insights-precomputed.json'

// 索引文件路径从现有只读连接问出来（PRAGMA database_list 只读元数据，不碰表）。
export function otterIndexFilePath(index) {
  try {
    return index?.db?.prepare('PRAGMA database_list').all().find(row => row.name === 'main')?.file || null
  } catch {
    return null
  }
}

// entryProjection：() → Promise<Buffer | null>，主线程已载好的词典的词条投影（见 otterInsightsEngine entryProjectionOf）。
// 给了它，worker 就不读词条目录；要元数据的请求先把投影送过去（每个 worker 一次）。拿不到投影（词典停用、没载好）时
// 这些请求失败（code OTTER_META_UNAVAILABLE），接口按止血处理回 503。
export function createInsightsWorkerClient({ rootDir, slowCallMs = SLOW_CALL_MS, paperAssetsDir = null, now = () => Date.now(), logger = console,
  workerUrl = new URL('./otterInsightsWorker.mjs', import.meta.url), maxOldGenerationMb = MAX_OLD_GENERATION_MB, entryProjection = null } = {}) {
  let metaSent = null
  let metaWorker = null
  // 判义队列义项投影。sensesPosted：worker 最后收到的是哪一份（postMessage 那一刻记）。sendChain：所有送按发起顺序
  // 排成一串，后发起的一定后到，worker 最后拿到的就是最近一次发起的那份（词典重载后的新投影）。
  // sendFor：正在排队的同一 worker、同一份投影只送一次。
  let sensesPosted = null
  let sendChain = Promise.resolve()
  let sendFor = null
  let worker = null
  let workerIndexPath = null
  let lastSpawn = -Infinity
  let nextId = 1
  const pending = new Map()
  let oomExits = 0
  let halted = false

  const failAll = error => {
    for (const [id, request] of pending) {
      clearTimeout(request.timer)
      request.reject(error)
      pending.delete(id)
    }
  }
  const hold = () => { if (worker) { if (pending.size) worker.ref(); else worker.unref() } }

  function spawn(indexPath) {
    if (halted) throw Object.assign(new Error('词典计算线程多次内存超限，已停用'), { code: 'OTTER_INSIGHTS_HALTED' })
    if (now() - lastSpawn < RESPAWN_MS) throw Object.assign(new Error('词典计算线程刚退出，稍后再试'), { code: 'OTTER_INSIGHTS_DOWN' })
    lastSpawn = now()
    const spawned = new Worker(workerUrl, {
      name: 'otter-insights',
      workerData: { rootDir, paperAssetsDir, indexPath, cachePath: path.join(path.dirname(indexPath), BAND_CACHE_FILE),
        precomputedPath: path.join(path.dirname(indexPath), PRECOMPUTED_FILE), metaFromMain: Boolean(entryProjection) },
      resourceLimits: { maxOldGenerationSizeMb: maxOldGenerationMb },
    })
    spawned.on('message', message => {
      // 点词等 300 ms 就不等了，答案晚到时 pending 里已经没有它：在查 pending 之前记，才看得到它为什么慢。
      const trace = message?.trace
      if (trace && !LONG_OPS.has(trace.op) && trace.queueMs + trace.runMs >= slowCallMs) {
        logger.info?.(`[otter-insights] slow ${JSON.stringify({ ...trace, upS: Math.round(process.uptime()) })}`)
      }
      const request = pending.get(message?.id)
      if (!request) return
      pending.delete(message.id)
      clearTimeout(request.timer)
      hold()
      // 全库计算跑完才算这个 worker 撑住了，连续超限计数清零。
      if (message.ok && (request.op === 'bands' || request.op === 'precompute')) oomExits = 0
      if (message.ok) request.resolve(message.value)
      else request.reject(Object.assign(new Error(message.error?.message ?? 'otter insights failed'), { code: message.error?.code }))
    })
    spawned.on('error', error => {
      if (error?.code !== 'ERR_WORKER_OUT_OF_MEMORY') return logger.warn?.(`[otter-insights] worker error: ${error.stack ?? error.message}`)
      oomExits += 1
      if (oomExits >= OOM_HALT_AFTER) halted = true
      logger.warn?.(`[otter-insights] ALERT worker out of memory (cap ${maxOldGenerationMb} MB), ${oomExits} time(s) in a row${halted
        ? '; no more restarts, collocations / difficulty routes paused until the service restarts' : ''}`)
    })
    spawned.on('exit', code => {
      if (worker !== spawned) return
      worker = null
      if (code) logger.warn?.(`[otter-insights] worker ended (code ${code})`)
      failAll(Object.assign(new Error('词典计算线程退出了'), { code: 'OTTER_INSIGHTS_DOWN' }))
    })
    spawned.unref()
    worker = spawned
    workerIndexPath = indexPath
    metaSent = null
    return spawned
  }

  // op 见 otterInsightsWorker.mjs；timeoutMs: Infinity 给分档（全库首算可能要几十秒）。
  // senses：判义队列用的义项投影（Promise<Buffer>，调用方按词典缓存）；每个 worker、每份投影送一次。
  function call(index, op, args = {}, { timeoutMs = CALL_TIMEOUT_MS, senses = null } = {}) {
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
      if (entryProjection && metaWorker !== worker && !NO_META_OPS.has(op)) {
        const target = worker
        // 每个 worker 送一次（失败了下次再试）；送的是一份副本，transfer 之后主线程这边的缓存还在。
        metaSent ??= Promise.resolve(entryProjection()).then(bytes => {
          if (!bytes) throw Object.assign(new Error('词典还没载好，词条元数据暂不可用'), { code: 'OTTER_META_UNAVAILABLE' })
          if (worker !== target) return
          const copy = new Uint8Array(bytes).buffer
          target.postMessage({ op: 'meta', bytes: copy }, [copy])
          metaWorker = target
        }).catch(error => { if (worker === target) metaSent = null; throw error })
        const sending = metaSent
        return sending.then(() => call(index, op, args, { timeoutMs }))
      }
      if (senses && !(sensesPosted?.worker === worker && sensesPosted.senses === senses)) {
        const target = worker
        if (!(sendFor?.worker === target && sendFor.senses === senses)) {
          const send = { worker: target, senses, promise: null }
          send.promise = sendChain.catch(() => {}).then(() => senses).then(bytes => {
            if (worker !== target) return
            const copy = new Uint8Array(bytes).buffer
            target.postMessage({ op: 'senses', bytes: copy }, [copy])
            sensesPosted = { worker: target, senses }
          }).finally(() => { if (sendFor === send) sendFor = null })
          sendChain = send.promise
          sendFor = send
        }
        // 送完直接发请求，不再回头比投影（并发两份时不互抢）；送完之前 worker 换了就让调用方重试（503）。
        // 两份几乎同时送到时，先发起的请求可能按后一份算：以 worker 最后收到的为准。
        return sendFor.promise.then(() => {
          if (worker !== target) throw Object.assign(new Error('词典计算线程退出了'), { code: 'OTTER_INSIGHTS_DOWN' })
          return post(op, args, timeoutMs)
        })
      }
      return post(op, args, timeoutMs)
  }

  function post(op, args, timeoutMs) {
      const id = nextId++
      return new Promise((resolve, reject) => {
        const timer = Number.isFinite(timeoutMs)
          // 主线程刚忙完时先轮到定时器，worker 的回包可能早就到了：收完这一轮消息还没有，才算超时（BUB-587）。
          ? setTimeout(() => setImmediate(() => {
            if (!pending.delete(id)) return
            hold()
            reject(Object.assign(new Error('词典计算超时'), { code: 'OTTER_INSIGHTS_TIMEOUT' }))
          }), timeoutMs)
          : null
        timer?.unref?.()
        pending.set(id, { resolve, reject, timer, op })
        hold()
        worker.postMessage({ id, op, args, sentAt: performance.timeOrigin + performance.now() })
      })
  }

  return {
    call,
    // 正在等 worker 答的方法（排查用：点词超时时记下 worker 当时手上有什么）。
    inFlight: () => [...pending.values()].map(request => request.op),
    // 多次内存超限后为真：路由按停用处理（503 paused，不带 Retry-After）。
    halted: () => halted,
    async stop() {
      const ending = worker
      worker = null
      failAll(Object.assign(new Error('stopped'), { code: 'OTTER_INSIGHTS_DOWN' }))
      if (ending) await ending.terminate()
    },
  }
}
