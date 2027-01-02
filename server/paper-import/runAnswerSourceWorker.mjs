import { Worker } from 'node:worker_threads'
import { rememberVerifiedAnswerSource } from './verifiedAnswerSource.mjs'

// BUB-554: one answer-source worker at a time (the host has 2 cores). Requests for the same
// paper version share one job. There is no synchronous fallback: that is the stall this
// removes, so a full queue, a timeout or a crash is a retryable 503 (renderErrors.mjs).
// The worker leaves after a idle minute and returns its memory.
export const ANSWER_SOURCE_WORKER_LIMITS = Object.freeze({
  maxWaiting: 16, waitTimeoutMs: 60_000, timeoutMs: 45_000, idleMs: 60_000, jobsPerWorker: 32, heapMb: 256,
})

const inflight = new Map()
const waiting = []
let running = false
let current = null
let nextId = 0

const unavailable = (code, message) => Object.assign(new Error(message), { code })

function retire(entry) {
  if (!entry) return Promise.resolve()
  clearTimeout(entry.idle)
  if (current === entry) current = null
  return entry.worker.terminate().catch(() => {})
}

function workerFor(limits) {
  if (current) {
    clearTimeout(current.idle)
    return current
  }
  const worker = new Worker(new URL('./answerSourceWorker.mjs', import.meta.url), {
    name: 'answer-source', resourceLimits: { maxOldGenerationSizeMb: limits.heapMb },
  })
  const entry = { worker, jobs: 0, idle: null }
  worker.once('exit', () => { if (current === entry) current = null })
  // An 'error' (the heap limit, for example) also ends the worker; its job rejects on 'exit'.
  worker.on('error', error => console.warn(`[answer-source] worker error: ${error.message}`))
  worker.unref()
  current = entry
  return entry
}

async function runOne(job, limits) {
  const entry = workerFor(limits)
  entry.jobs += 1
  const id = ++nextId
  let timer, onMessage, onExit
  let answered = false
  try {
    return await new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(unavailable('RENDER_TIMEOUT', `Reading the answer source of ${job.plan.paperId} timed out`)), limits.timeoutMs)
      onMessage = message => {
        if (message.id !== id) return
        answered = true
        if (message.error) reject(Object.assign(new Error(message.error.message), message.error.code ? { code: message.error.code } : {}))
        else resolve(message.source)
      }
      onExit = code => reject(unavailable('RENDERER_BUSY', `Answer source worker exited (${code})`))
      entry.worker.on('message', onMessage)
      entry.worker.once('exit', onExit)
      entry.worker.postMessage({ id, ...job })
    })
  } finally {
    clearTimeout(timer)
    entry.worker.off('message', onMessage)
    entry.worker.off('exit', onExit)
    // One that timed out may still be computing: end it before the next job starts.
    if (!answered || entry.jobs >= limits.jobsPerWorker) await retire(entry)
    else if (current === entry) entry.idle = setTimeout(() => retire(entry), limits.idleMs).unref()
  }
}

function pump() {
  if (running) return
  const next = waiting.shift()
  if (!next) return
  clearTimeout(next.timer)
  running = true
  runOne(next.job, next.limits).then(next.resolve, next.reject).finally(() => { running = false; pump() })
}

/**
 * The checked answer source of `plan` (planSourceReferencePublication), frozen and accepted by
 * the booklet builders without a second check. Rejects with the checks' own message and code.
 */
export function loadAnswerSource({ paperAssetsDir, plan }, limits = ANSWER_SOURCE_WORKER_LIMITS) {
  const key = JSON.stringify([paperAssetsDir, plan])
  const joined = inflight.get(key)
  if (joined) return joined
  if (waiting.length >= limits.maxWaiting) return Promise.reject(unavailable('RENDERER_BUSY', 'Answer source queue is full'))
  const promise = new Promise((resolve, reject) => {
    const entry = { job: { paperAssetsDir, plan }, limits, resolve, reject, timer: null }
    entry.timer = setTimeout(() => {
      waiting.splice(waiting.indexOf(entry), 1)
      reject(unavailable('RENDERER_BUSY', 'Answer source queue wait timed out'))
    }, limits.waitTimeoutMs)
    entry.timer.unref()
    waiting.push(entry)
    pump()
  }).then(source => rememberVerifiedAnswerSource({ ...source, authorityRef: plan.authorityRef, commitment: plan.commitment }))
    .finally(() => inflight.delete(key))
  inflight.set(key, promise)
  return promise
}

/** Tests: what is running, and a way to end the worker as a crash would. */
export const answerSourceWorkerState = () => ({ running, waiting: waiting.length, alive: Boolean(current), terminate: () => current?.worker.terminate() })
