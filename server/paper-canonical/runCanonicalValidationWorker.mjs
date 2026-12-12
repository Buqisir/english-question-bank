import { Worker } from 'node:worker_threads'

// BUB-503: one validation worker at a time (the host has 2 cores). A request
// already being validated is joined, not repeated. Callers past the queue limit,
// or whose job fails or times out, get null and fall back to the synchronous
// path, which validates in full exactly as before. The worker is recycled after
// a short idle period so its heap is returned to the OS.
export const CANONICAL_VALIDATION_WORKER_LIMITS = Object.freeze({
  maxWaiting: 8, timeoutMs: 30_000, idleMs: 60_000, jobsPerWorker: 64, heapMb: 256,
})

const inflight = new Map()
const queue = []
let running = false
let current = null
let nextId = 0
// BUB-504: the validator identity the worker computed for this release (it is
// the same files for every worker of this process), so later workers skip
// recomputing it.
let lastValidatorIdentity = null

export function canonicalValidatorIdentityHint() {
  return lastValidatorIdentity
}

/** Tests only: forget the hint. */
export function resetCanonicalValidatorIdentityHint() {
  lastValidatorIdentity = null
}

function retire(entry) {
  if (!entry) return
  clearTimeout(entry.idle)
  if (current === entry) current = null
  entry.worker.terminate().catch(() => {})
}

function workerFor(limits) {
  if (current && !current.exited && current.jobs < limits.jobsPerWorker) {
    clearTimeout(current.idle)
    return current
  }
  retire(current)
  const worker = new Worker(new URL('./canonicalValidationWorker.mjs', import.meta.url), {
    resourceLimits: { maxOldGenerationSizeMb: limits.heapMb },
  })
  worker.unref()
  const entry = { worker, jobs: 0, idle: null, exited: false }
  worker.once('exit', () => {
    entry.exited = true
    if (current === entry) current = null
  })
  // An 'error' (for example the heap limit) also ends the worker; jobs reject via 'exit'.
  worker.on('error', () => {})
  current = entry
  return entry
}

function runOne(job, limits) {
  const entry = workerFor(limits)
  entry.jobs += 1
  const id = ++nextId
  let timer, onMessage, onExit
  return new Promise((resolve, reject) => {
    timer = setTimeout(() => reject(Object.assign(new Error('Canonical validation timed out'), { code: 'CANONICAL_VALIDATION_TIMEOUT' })), limits.timeoutMs)
    onMessage = message => {
      if (message.id !== id) return
      if (typeof message.validatorIdentity === 'string') lastValidatorIdentity = message.validatorIdentity
      if (message.error) reject(Object.assign(new Error(message.error.message), { code: message.error.code }))
      else resolve(message.result ? { ...message.result, persisted: message.persisted ?? null } : null)
    }
    onExit = code => reject(Object.assign(new Error(`Canonical validation worker exited (${code})`), { code: 'CANONICAL_VALIDATION_WORKER_EXIT' }))
    entry.worker.on('message', onMessage)
    entry.worker.once('exit', onExit)
    entry.worker.postMessage({ id, ...job })
  }).finally(() => {
    clearTimeout(timer)
    entry.worker.off('message', onMessage)
    entry.worker.off('exit', onExit)
  }).then(result => {
    if (entry.jobs >= limits.jobsPerWorker) retire(entry)
    else if (current === entry) entry.idle = setTimeout(() => retire(entry), limits.idleMs).unref()
    return result
  }, error => {
    // A timed-out or failed worker may still be computing: never reuse it.
    retire(entry)
    throw error
  })
}

function pump(limits) {
  if (running) return
  const next = queue.shift()
  if (!next) return
  clearTimeout(next.timer)
  running = true
  // A synchronous failure (for example `new Worker` throwing) still settles the job.
  Promise.resolve().then(() => runOne(next.job, limits)).then(next.resolve, next.reject).finally(() => {
    running = false
    pump(limits)
  })
}

/**
 * Validates `job.request` in the worker. `key` identifies the exact cache entry
 * the caller is waiting for. Resolves to the worker's result (or null), never
 * rejects: failures leave the synchronous path to validate.
 */
export function runCanonicalValidationWorker(key, job, limits = CANONICAL_VALIDATION_WORKER_LIMITS) {
  const joined = inflight.get(key)
  if (joined) return joined
  if (queue.length >= limits.maxWaiting) return Promise.resolve(null)
  const promise = new Promise((resolve, reject) => {
    const entry = { job, resolve, reject, timer: null }
    // Waiting is bounded too: past one job's timeout the caller validates synchronously.
    entry.timer = setTimeout(() => {
      const index = queue.indexOf(entry)
      if (index >= 0) queue.splice(index, 1)
      resolve(null)
    }, limits.timeoutMs)
    entry.timer.unref?.()
    queue.push(entry)
    pump(limits)
  }).catch(() => null).finally(() => inflight.delete(key))
  inflight.set(key, promise)
  return promise
}

export function canonicalValidationWorkerState() {
  return { running, waiting: queue.length, inflight: inflight.size, alive: Boolean(current && !current.exited) }
}
