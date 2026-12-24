import { DatabaseSync } from 'node:sqlite'
import { parentPort, workerData } from 'node:worker_threads'
import { serveWorkerOps } from '../workers/supervisedWorker.mjs'
import { awaitingRevisionIdsForGroup, readReviewEvidence } from './reviewEvidence.mjs'

// The review-evidence thread (started by reviewEvidenceService.mjs). Every check opens its own read-only connection and
// one read transaction, so it always sees the newest commit. Which bytes passed the full check before is remembered here.
const { dbPath, busyTimeoutMs } = workerData

function withDb(use) {
  const db = new DatabaseSync(dbPath, { readOnly: true, timeout: busyTimeoutMs })
  try { return use(db) } finally { db.close() }
}

serveWorkerOps({
  port: parentPort, name: 'review-evidence',
  target: {
    check: (revision, options) => withDb(db => readReviewEvidence(db, revision, options)),
    revisionIdsForGroup: groupId => withDb(db => awaitingRevisionIdsForGroup(db, groupId)),
    stop() {},
  },
  ops: ['check', 'revisionIdsForGroup'],
})
