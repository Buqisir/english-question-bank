import { Worker } from 'node:worker_threads'
import { deserialize } from 'node:v8'
import { restoreFinalizeError } from './runFinalizeWorker.mjs'

// One projection worker at a time: the host has 2 cores and Chromium renders
// share them. Excess callers get a retryable 503 instead of an unbounded queue,
// so a bulk walk of the Review routes cannot pile up work (2026-12-07 incident).
// The queue allows one open Review page's parallel image/print requests; the
// worker keeps that page's projection, so those are quick after the first.
// The worker is kept for a short idle period and recycled after a few jobs, so
// its memory is returned to the OS and module-level caches cannot accumulate.
// Its heap is capped so a runaway projection fails this request, not the server.
export const REVIEW_DETAIL_WORKER_LIMITS = Object.freeze({
  concurrency: 1, maxWaiting: 64, timeoutMs: 120_000, idleMs: 60_000, jobsPerWorker: 256, heapMb: 1024,
})

let running = 0
const waiting = []
let current = null
let nextId = 0

function busyError() {
  return Object.assign(new Error('Review detail is busy; retry shortly'), {
    code: 'IMPORT_REVIEW_DETAIL_BUSY', status: 503, retryable: true,
  })
}

async function acquireSlot(limits) {
  if (running < limits.concurrency) {
    running += 1
    return
  }
  if (waiting.length >= limits.maxWaiting) throw busyError()
  // Waiting is bounded too: a caller never queues longer than one job may run.
  await new Promise((resolve, reject) => {
    const entry = () => { clearTimeout(timer); resolve() }
    const timer = setTimeout(() => {
      const index = waiting.indexOf(entry)
      if (index >= 0) waiting.splice(index, 1)
      reject(busyError())
    }, limits.timeoutMs)
    timer.unref?.()
    waiting.push(entry)
  })
}

function releaseSlot() {
  const next = waiting.shift()
  if (next) next()
  else running -= 1
}

function retire(entry) {
  if (!entry) return Promise.resolve()
  clearTimeout(entry.idle)
  if (current === entry) current = null
  // Bounded: a worker stuck in native code must not hold the slot forever.
  let timer
  return Promise.race([
    entry.worker.terminate().catch(() => {}),
    new Promise(resolve => { timer = setTimeout(resolve, 5_000).unref() }),
  ]).finally(() => clearTimeout(timer))
}

function workerFor(limits) {
  // `exited` is defensive; a job racing an exit is rejected by its onExit.
  if (current && !current.exited && current.jobs < limits.jobsPerWorker) {
    clearTimeout(current.idle)
    return current
  }
  retire(current)
  const worker = new Worker(new URL('./reviewDetailWorker.mjs', import.meta.url), {
    resourceLimits: { maxOldGenerationSizeMb: limits.heapMb },
  })
  worker.unref()
  const entry = { worker, jobs: 0, idle: null, exited: false }
  // A crash or heap-limit exit retires this worker; the pending job rejects below.
  worker.once('exit', () => {
    entry.exited = true
    if (current === entry) current = null
  })
  current = entry
  return entry
}

export async function runReviewDetailWorker(directory, revision, task = { kind: 'detail' }, limits = REVIEW_DETAIL_WORKER_LIMITS) {
  await acquireSlot(limits)
  let entry
  try { entry = workerFor(limits) } catch (error) { releaseSlot(); throw error }
  entry.jobs += 1
  const id = ++nextId
  let timeout
  let responded = false
  let onMessage, onError, onExit
  try {
    return await new Promise((resolve, reject) => {
      timeout = setTimeout(() => reject(Object.assign(new Error('Review detail computation timed out'), {
        code: 'IMPORT_REVIEW_DETAIL_TIMEOUT', status: 503, retryable: true,
      })), limits.timeoutMs)
      onMessage = message => {
        if (message.id !== id) return
        responded = true
        try {
          if (message.error) reject(restoreFinalizeError(message.error))
          else {
            const bytes = message.bytes
            resolve({ ...deserialize(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)), packetBytes: bytes.byteLength })
          }
        } catch (error) { reject(error) }
      }
      onError = reject
      onExit = code => reject(Object.assign(
        new Error(`Review detail worker exited without a result (${code})`),
        { code: 'IMPORT_REVIEW_DETAIL_WORKER_EXIT', status: 500 },
      ))
      entry.worker.on('message', onMessage)
      entry.worker.once('error', onError)
      entry.worker.once('exit', onExit)
      entry.worker.postMessage({ id, directory, revision, task })
    })
  } finally {
    clearTimeout(timeout)
    entry.worker.off('message', onMessage)
    entry.worker.off('error', onError)
    entry.worker.off('exit', onExit)
    // A timed-out or crashed worker may still be computing: never reuse it, and
    // do not admit the next job until it has stopped (at most one worker alive).
    try {
      if (!responded || entry.jobs >= limits.jobsPerWorker) await retire(entry)
      else if (current === entry) entry.idle = setTimeout(() => retire(entry), limits.idleMs).unref()
    } finally { releaseSlot() }
  }
}
