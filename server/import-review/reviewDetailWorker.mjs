import { parentPort } from 'node:worker_threads'
import { serialize } from 'node:v8'
import { buildImportReviewProjection, buildNck1SealedReviewProjection } from './revisionProjection.mjs'
import { runRevisionTask } from './reviewRevisionTasks.mjs'

// Builds projections with the same constructor as the store's
// projectStoredRevision (default projector) and runs one route task on them.
// Source bytes, the compilation and PDF bytes stay in this worker; only the
// task result crosses back (see reviewRevisionTasks.mjs). The two most recent
// projections are kept here so the many image/print requests of one open
// Review page do not rebuild it; the worker itself is recycled by its runner.
const PROJECTIONS_KEPT = 2
const projections = new Map()

function projectionFor(directory, revision) {
  const key = `${revision.id}\0${revision.bundleDigest}\0${directory}`
  if (projections.has(key)) {
    const value = projections.get(key)
    projections.delete(key)
    projections.set(key, value)
    return value
  }
  // Evict first so at most PROJECTIONS_KEPT projections exist at once.
  while (projections.size >= PROJECTIONS_KEPT) projections.delete(projections.keys().next().value)
  const options = { reviewKind: revision.reviewKind, requireAnalyses: false, expectedCandidateDigest: revision.candidateDigest }
  const projection = revision.reviewKind === 'candidate'
    ? buildNck1SealedReviewProjection(directory, revision, options)
    : buildImportReviewProjection(directory, options)
  projections.set(key, projection)
  return projection
}

parentPort.on('message', ({ id, directory, revision, task }) => {
  try {
    const bytes = serialize(runRevisionTask(projectionFor(directory, revision), task, directory))
    parentPort.postMessage({ id, bytes }, [bytes.buffer])
  } catch (error) {
    parentPort.postMessage({ id, error: { message: error.message, code: error.code, status: error.status, details: error.details } })
  }
})
