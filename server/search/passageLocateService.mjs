import { setHealthCondition } from '../observability.mjs'
import { createSupervisedWorker } from '../workers/supervisedWorker.mjs'
import { readablePapers } from './passageLocateIndex.mjs'
import { createPassageLocateWriter, passageLocateEnabled } from './passageLocateWriter.mjs'

// 贴一段英文找原卷（F1），服务端这一侧：建库、对账和查询都在自己的线程里（passageLocateWorker.mjs，BUB-650）；
// 这里只转话，并按读者此刻的发布版本过滤，所以撤下、改成仅员工可见的卷不等对账就看不到了。
// 线程不可用、排满或 3 秒没答都是 503（前端走原来的找题），请求里不退回主线程查。
// 默认关：QUESTION_BANK_PASSAGE_LOCATE_ENABLED=1 才起线程、建库。inProcess 只给测试用。
const LOCATE_TIMEOUT_MS = 3_000
const LOCATE_MAX_PENDING = 16
const HEAP_LIMITS = { maxOldGenerationSizeMb: 96, maxYoungGenerationSizeMb: 8 }

export function createPassageLocateService({
  rootDir, openDatabase, paperAssetsDir, bankDbPath = null, env = process.env, logger = console, pauseMs, intervalMs,
  inProcess = false, loadPaper, loadPaperModule = null, restartDelaysMs, locateTimeoutMs = LOCATE_TIMEOUT_MS,
}) {
  const enabled = passageLocateEnabled(env)
  const options = { ...(pauseMs === undefined ? {} : { pauseMs }), ...(intervalMs === undefined ? {} : { intervalMs }) }
  if (!inProcess && loadPaper) throw new Error('loadPaper is a function: pass loadPaperModule, or inProcess for tests')
  let started = false
  const local = inProcess ? createPassageLocateWriter({ rootDir, openDatabase, paperAssetsDir, env, logger, ...options, ...(loadPaper ? { loadPaper } : {}) }) : null
  const worker = inProcess ? null : createSupervisedWorker({
    url: new URL('./passageLocateWorker.mjs', import.meta.url), name: 'passage-locate', logger,
    workerData: () => ({ rootDir, bankDbPath, paperAssetsDir, env: { ...env }, options, loadPaperModule }),
    resourceLimits: HEAP_LIMITS, maxPending: LOCATE_MAX_PENDING, restartDelaysMs,
    onRestart() { if (started) worker.notify('start', [{ firstDelayMs: 1000 }]) },
    onGaveUp: crashes => setHealthCondition('passage-locate', { text: `找原卷线程连续 ${crashes} 次退出，已停止重启：贴原文找题走原来的找题；重启服务后恢复` }),
  })
  const request = async (op, args, limits) => (local ? local[op](...args) : worker.request(op, args, limits))
  const notify = (op, args) => { if (enabled) local ? local[op](...args) : worker.notify(op, args) }

  // canRead(ref) 决定这位读者能不能看到这套卷（全站同一读者规则，且必须是当前发布版本）。
  async function locate(text, { canRead }) {
    if (!enabled) return { state: 'disabled', results: [] }
    const deadline = Date.now() + locateTimeoutMs
    const ask = (op, args) => request(op, [...args, { deadline }], { timeoutMs: Math.max(1, deadline - Date.now()) })
    const { state, tooShort, unitIds, papers } = await ask('candidates', [text])
    if (tooShort) return { state, tooShort, results: [] }
    const readable = readablePapers(papers, canRead)
    return { state, ...(readable.length ? await ask('results', [text, unitIds, readable]) : { results: [] }) }
  }

  return {
    enabled,
    locate,
    status: async () => (enabled ? request('status', []) : { state: 'disabled' }),
    memory: () => request('memory', []),
    // 发布之后只告诉线程一声，读发布列表和读卷都在那边。
    schedule: delayMs => notify('schedule', delayMs === undefined ? [] : [delayMs]),
    reconcile: async () => (enabled ? request('reconcile', [], { timeoutMs: Infinity }) : { skipped: 'disabled' }),
    start(startOptions = {}) {
      started = true
      notify('start', [startOptions])
    },
    workerState: () => worker?.state() ?? null,
    terminateWorkerForTest: () => worker?.terminateForTest(),
    async stop() {
      await local?.stop()
      await worker?.stop()
      setHealthCondition('passage-locate', null)
    },
  }
}
