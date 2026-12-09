import { Worker } from 'node:worker_threads'

// B8: one long-lived list worker, one job at a time. Identical concurrent list
// requests share one run (an owner page and its refresh); a bounded number of
// different ones wait, the rest get a retryable 503 instead of a queue. The
// worker is kept while the Review page is in use (its caches make warm lists
// cheap), recycled after an idle period or a job count, and its heap is capped
// so a runaway list fails the request, not the server. A timed-out worker is
// terminated before the next job starts.
export const REVIEW_LIST_WORKER_LIMITS = Object.freeze({
  maxWaiting: 4, timeoutMs: 120_000, idleMs: 10 * 60_000, jobsPerWorker: 512, heapMb: 512,
})

let current = null
let chain = Promise.resolve()
let waitingJobs = 0
const shared = new Map()
let nextId = 0

const failure = (message, code, status = 503) => Object.assign(new Error(message), { code, status, retryable: status === 503 })

function retire(entry) {
  if (!entry) return Promise.resolve()
  clearTimeout(entry.idle)
  if (current === entry) current = null
  let timer
  return Promise.race([
    entry.worker.terminate().catch(() => {}),
    new Promise(resolve => { timer = setTimeout(resolve, 5_000).unref() }),
  ]).finally(() => clearTimeout(timer))
}

function workerFor(limits) {
  if (current && !current.exited && current.jobs < limits.jobsPerWorker) {
    clearTimeout(current.idle)
    return current
  }
  void retire(current)
  const worker = new Worker(new URL('./reviewListWorker.mjs', import.meta.url), {
    resourceLimits: { maxOldGenerationSizeMb: limits.heapMb },
  })
  worker.unref()
  const entry = { worker, jobs: 0, idle: null, exited: false }
  worker.once('exit', () => {
    entry.exited = true
    if (current === entry) current = null
  })
  current = entry
  return entry
}

async function runOnce(request, limits) {
  const entry = workerFor(limits)
  entry.jobs += 1
  const id = ++nextId
  let timeout, onMessage, onError, onExit
  let responded = false
  try {
    return await new Promise((resolve, reject) => {
      timeout = setTimeout(() => reject(failure('Review list timed out', 'IMPORT_REVIEW_LIST_TIMEOUT')), limits.timeoutMs)
      onMessage = message => {
        if (message.id !== id) return
        responded = true
        if (message.error) reject(Object.assign(new Error(message.error.message), message.error))
        else resolve(message.papers)
      }
      onError = reject
      onExit = code => reject(failure(`Review list worker exited without a result (${code})`, 'IMPORT_REVIEW_LIST_WORKER_EXIT', 500))
      entry.worker.on('message', onMessage)
      entry.worker.once('error', onError)
      entry.worker.once('exit', onExit)
      entry.worker.postMessage({ id, ...request })
    })
  } finally {
    clearTimeout(timeout)
    entry.worker.off('message', onMessage)
    entry.worker.off('error', onError)
    entry.worker.off('exit', onExit)
    if (!responded || entry.jobs >= limits.jobsPerWorker) await retire(entry)
    else if (current === entry) entry.idle = setTimeout(() => retire(entry), limits.idleMs).unref()
  }
}

// request: { store: { dbPath, filesRoot, rendererBuildId, busyTimeoutMs },
//   target: { value } | { error: { message, code, reasonCode } }, includeMetadata }
export function runReviewListWorker(request, limits = REVIEW_LIST_WORKER_LIMITS) {
  const key = JSON.stringify(request)
  if (shared.has(key)) return shared.get(key)
  if (waitingJobs > limits.maxWaiting) { // one running plus maxWaiting queued
    return Promise.reject(failure('Review list is busy; retry shortly', 'IMPORT_REVIEW_LIST_BUSY'))
  }
  waitingJobs += 1
  const run = chain.then(() => runOnce(request, limits)).finally(() => {
    waitingJobs -= 1
    shared.delete(key)
  })
  chain = run.then(() => undefined, () => undefined)
  shared.set(key, run)
  return run
}

export function closeReviewListWorker() {
  return retire(current)
}
