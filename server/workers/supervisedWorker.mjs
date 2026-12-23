import { Worker } from 'node:worker_threads'

// One long-lived worker thread that owns a database file (the otter writer, the passage-locate index): the caller's
// side (createSupervisedWorker) and the message loop inside the worker (serveWorkerOps).
// - Requests carry ids; each times out after its own limit, at most `maxPending` wait at once. All refusals are 503.
// - A worker that ends unexpectedly fails what was in flight and is started again after restartDelaysMs[n]; the last
//   crash in a row leaves it down (onGaveUp). One that stays up for 5 minutes has recovered: the count starts over.
// - stop() asks the worker to end at its next step and terminates it after stopTimeoutMs.
// Messages in: { id?, op, args } (no id: no reply). Out: { id, ok, value | error } or { event, ... } (onEvent).
export const WORKER_RESTART_DELAYS_MS = [1000, 5000, 30_000, 30_000, 30_000]
const HEALTHY_AFTER_MS = 5 * 60_000

export function createSupervisedWorker({
  url, name, workerData = () => ({}), resourceLimits, logger = console,
  // "otter writer is down" / OTTER_WRITER_DOWN; log lines start with [name].
  label = name, codePrefix = name.replaceAll('-', '_').toUpperCase(),
  requestTimeoutMs = 30_000, maxPending = 64, stopTimeoutMs = 10_000, restartDelaysMs = WORKER_RESTART_DELAYS_MS,
  onEvent = () => {}, onAnswer = () => {}, onExit = () => {}, onRestart = () => {}, onGaveUp = () => {},
}) {
  let stopped = false
  let worker = null
  let nextId = 1
  const pending = new Map()
  let crashes = 0
  let healthyTimer = null
  let restartTimer = null
  let gaveUp = false

  const failure = (message, code) => Object.assign(new Error(message), { code: `${codePrefix}_${code}`, status: 503 })

  function failPending(error) {
    for (const [id, request] of pending) {
      clearTimeout(request.timer)
      request.reject(error)
      pending.delete(id)
    }
  }
  // The worker keeps the process alive only while a reply is awaited: a script that imports api.mjs
  // for its helpers must still exit, and the HTTP server keeps the service process up on its own.
  function holdWhilePending() {
    if (!worker) return
    if (pending.size > 0) worker.ref()
    else worker.unref()
  }
  function spawn() {
    const spawned = new Worker(url, { workerData: workerData(), name, ...(resourceLimits ? { resourceLimits } : {}) })
    spawned.on('message', message => {
      if (message.event) return onEvent(message)
      if (message.id === undefined) return
      const request = pending.get(message.id)
      if (!request) return
      pending.delete(message.id)
      clearTimeout(request.timer)
      holdWhilePending()
      onAnswer({ op: request.op, ms: Date.now() - request.sentAt, waiting: pending.size, message })
      if (message.ok) request.resolve(message.value)
      else request.reject(Object.assign(new Error(message.error.message), { code: message.error.code, status: message.error.status }))
    })
    spawned.on('error', error => logger.warn?.(`[${name}] worker error: ${error.stack ?? error.message}`))
    // After the listeners: adding a 'message' listener refs the port again.
    spawned.unref()
    spawned.on('exit', code => {
      if (worker !== spawned) return
      worker = null
      onExit()
      clearTimeout(healthyTimer)
      failPending(failure(`${label} ended`, 'DOWN'))
      if (stopped) return
      crashes++
      if (crashes >= restartDelaysMs.length) {
        gaveUp = true
        logger.warn?.(`[${name}] ALERT worker ended ${crashes} times in a row (last code ${code}); it stays down until a restart`)
        onGaveUp(crashes)
        return
      }
      const delay = restartDelaysMs[crashes - 1]
      logger.warn?.(`[${name}] worker ended (code ${code}); restart ${crashes} in ${delay} ms`)
      restartTimer = setTimeout(() => {
        restartTimer = null
        if (stopped) return
        worker = spawn()
        onRestart()
      }, delay)
      restartTimer.unref?.()
    })
    clearTimeout(healthyTimer)
    healthyTimer = setTimeout(() => { crashes = 0 }, HEALTHY_AFTER_MS)
    healthyTimer.unref?.()
    return spawned
  }

  function ensure() {
    if (stopped) return false
    if (!worker && !restartTimer && !gaveUp) worker = spawn()
    return Boolean(worker)
  }

  return {
    ensure,
    /** No reply wanted; dropped while the worker is down. */
    notify(op, args = []) {
      if (ensure()) worker.postMessage({ op, args })
    },
    request(op, args = [], { timeoutMs = requestTimeoutMs } = {}) {
      if (stopped) return Promise.reject(failure(`${label} is stopping`, 'STOPPING'))
      if (!ensure()) return Promise.reject(failure(`${label} is down`, 'DOWN'))
      if (pending.size >= maxPending) return Promise.reject(failure(`${label} queue is full`, 'BUSY'))
      return new Promise((resolve, reject) => {
        const id = nextId++
        const timer = Number.isFinite(timeoutMs) ? setTimeout(() => {
          pending.delete(id)
          holdWhilePending()
          // A write may still commit after this.
          reject(failure(`${label} did not answer ${op} in ${timeoutMs} ms`, 'TIMEOUT'))
        }, timeoutMs) : null
        pending.set(id, { resolve, reject, timer, op, sentAt: Date.now() })
        holdWhilePending()
        worker.postMessage({ id, op, args })
      })
    },
    state: () => ({ running: Boolean(worker), crashes, gaveUp, pending: pending.size }),
    // Tests: end the worker the way a crash would.
    terminateForTest: () => worker?.terminate(),
    async stop() {
      if (stopped) return
      stopped = true
      clearTimeout(restartTimer)
      restartTimer = null
      clearTimeout(healthyTimer)
      if (worker) {
        const ending = worker
        const exited = new Promise(resolve => ending.once('exit', resolve))
        ending.postMessage({ id: 0, op: 'stop' })
        const timer = setTimeout(() => {
          logger.warn?.(`[${name}] worker did not stop in ${stopTimeoutMs} ms; terminating`)
          ending.terminate()
        }, stopTimeoutMs)
        await exited
        clearTimeout(timer)
      }
      failPending(failure(`${label} is stopping`, 'STOPPING'))
    },
  }
}

/** Inside the worker: runs target[op](...args) for the ops listed and answers. After 'stop' the thread ends. */
export function serveWorkerOps({ port, name, target, ops }) {
  const allowed = new Set([...ops, 'stop'])
  port.on('message', async ({ id = null, op, args = [] }) => {
    try {
      if (!allowed.has(op)) throw new Error(`unknown ${name} op ${op}`)
      const value = await target[op](...args)
      if (id !== null) port.postMessage({ id, ok: true, value: value ?? null })
    } catch (error) {
      if (id !== null) port.postMessage({ id, ok: false, error: { message: error.message, code: error.code ?? null, status: error.status ?? null } })
      else console.warn(`[${name}] ${op}: ${error.message}`)
    }
    // After stop the connection is closed: let the thread end.
    if (op === 'stop') port.close()
  })
}
