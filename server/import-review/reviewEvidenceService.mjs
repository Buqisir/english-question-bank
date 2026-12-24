import { createSupervisedWorker } from '../workers/supervisedWorker.mjs'

// BUB-681: one resident thread that checks stored review evidence for the API server (reviewEvidence.mjs). It starts
// with the first check. Down, slow or full: 503, never a check on the main thread.
const HEAP_LIMITS = { maxOldGenerationSizeMb: 192, maxYoungGenerationSizeMb: 16 }
export const REVIEW_EVIDENCE_TIMEOUT_MS = 20_000

export function createReviewEvidenceService({ dbPath, timeoutMs = REVIEW_EVIDENCE_TIMEOUT_MS, logger = console, restartDelaysMs }) {
  const worker = createSupervisedWorker({
    url: new URL('./reviewEvidenceWorker.mjs', import.meta.url), name: 'review-evidence', codePrefix: 'IMPORT_REVIEW_EVIDENCE',
    workerData: () => ({ dbPath, busyTimeoutMs: 2000 }), logger,
    resourceLimits: HEAP_LIMITS, requestTimeoutMs: timeoutMs, maxPending: 32, restartDelaysMs,
  })
  return {
    check: ({ id, bundleDigest, rendererBuildId }, options) =>
      worker.request('check', [{ id, bundleDigest, rendererBuildId }, options]),
    revisionIdsForGroup: groupId => worker.request('revisionIdsForGroup', [groupId]),
    subjectBackfillStatus: revisionId => worker.request('subjectBackfillStatus', [revisionId]),
    state: worker.state,
    terminateForTest: worker.terminateForTest,
    stop: worker.stop,
  }
}
