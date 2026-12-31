import { parentPort, workerData } from 'node:worker_threads'
import { DatabaseSync } from 'node:sqlite'
import { computeReviewBuildIdentity, releaseUnchanged } from './reviewBuildIdentity.mjs'
import { reviewCompatibilityAttempts, prepareReviewCompatibilityWrite } from './reviewCompatibilityWrite.mjs'

try {
  const { remember, known } = workerData ?? {}
  let output
  if (known && releaseUnchanged(known)) {
    const { targetBuildId, releaseRoot, metrics, paths } = known
    output = { targetBuildId, releaseRoot, metrics, paths, reused: true }
  } else {
    const identity = computeReviewBuildIdentity({ remember })
    output = { targetBuildId: identity.targetBuildId, releaseRoot: identity.releaseRoot, metrics: identity.metrics,
      paths: identity.files.map(file => file.repoRelativePosixPath), known: identity.known }
  }
  const { targetBuildId } = output
  const request = workerData?.prepareWrite
  if (request?.expectedTargetBuildId === targetBuildId) {
    const db = new DatabaseSync(request.dbPath, { readOnly: true })
    try {
      db.exec('PRAGMA busy_timeout = 5000')
      output.previous = reviewCompatibilityAttempts(db, request.revision.id, targetBuildId)
    } finally { db.close() }
    output.writePlan = prepareReviewCompatibilityWrite(request.revision, request.subject, output.previous,
      request.baseline, request.comparison)
  }
  parentPort.postMessage(output)
} catch (error) {
  parentPort.postMessage({ error: error.message, code: error.code || 'REVIEW_TARGET_IDENTITY_INVALID', reasonCode: error.reasonCode })
}
