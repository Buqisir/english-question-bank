import { parentPort } from 'node:worker_threads'
import { createImportReviewStore } from './importReviewStore.mjs'

// B8 (health check 2026-12-09): the owner Review list (GET /api/import-reviews)
// ran on the main thread and blocked students' paper opens (22% of 3.8 days'
// loop stalls). This worker runs the unchanged store.listPapers against the same
// database, read-only, with the main thread's executing target identity passed
// in, so the list result is exactly the in-process one. Its store, the list
// metadata cache and the trusted-subject memo live for the worker's lifetime.
const stores = new Map()
let target = null

function targetIdentity() {
  if (target.error) throw Object.assign(new Error(target.error.message), target.error)
  return target.value
}

function storeFor({ dbPath, filesRoot, rendererBuildId, busyTimeoutMs }) {
  const key = JSON.stringify([dbPath, filesRoot, rendererBuildId, busyTimeoutMs])
  if (!stores.has(key)) {
    stores.clear()
    stores.set(key, createImportReviewStore({
      dbPath, filesRoot, rendererBuildId, busyTimeoutMs, initializeSchema: false, targetBuildIdentity: targetIdentity,
    }))
  }
  return stores.get(key)
}

parentPort.on('message', ({ id, store, target: nextTarget, includeMetadata }) => {
  try {
    target = nextTarget
    parentPort.postMessage({ id, papers: storeFor(store).listPapers({ includeMetadata }) })
  } catch (error) {
    parentPort.postMessage({ id, error: { message: error.message, code: error.code, status: error.status } })
  } finally { target = null }
})
