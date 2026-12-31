import { randomBytes } from 'node:crypto'

import { runtimeState } from '../runtimeState.mjs'

// A print job is written by the request that renders a PDF and read by the
// Chromium page's own request, which another API process may serve (B4): the
// job lives in the host-wide runtime state, not in this process.
const JOB_TTL_MS = 2 * 60 * 1000
const KIND = 'vocabulary-print-job'

export function createVocabularyPrintJob(userId, payload) {
  const id = randomBytes(24).toString('base64url')
  runtimeState().putRecord(KIND, id, userId, payload, JOB_TTL_MS)
  return id
}

export function readVocabularyPrintJob(userId, id) {
  return runtimeState().readRecord(KIND, id, userId)
}

export function deleteVocabularyPrintJob(id) {
  runtimeState().deleteRecord(KIND, id)
}
