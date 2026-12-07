import { parentPort } from 'node:worker_threads'
import { serialize } from 'node:v8'
import { buildImportReviewProjection, buildNck1SealedReviewProjection } from './revisionProjection.mjs'
import { projectionDetailView } from './reviewDetailView.mjs'

// Same constructor as the store's projectStoredRevision with the default
// projector. Source bytes, the compilation and PDF bytes stay in this worker;
// only the detail view crosses back (see reviewDetailView.mjs). The worker is
// reused for a few jobs so module loading is not paid per request.
parentPort.on('message', ({ id, directory, revision }) => {
  try {
    const options = { reviewKind: revision.reviewKind, requireAnalyses: false, expectedCandidateDigest: revision.candidateDigest }
    const projection = revision.reviewKind === 'candidate'
      ? buildNck1SealedReviewProjection(directory, revision, options)
      : buildImportReviewProjection(directory, options)
    const bytes = serialize(projectionDetailView(projection))
    parentPort.postMessage({ id, bytes }, [bytes.buffer])
  } catch (error) {
    parentPort.postMessage({ id, error: { message: error.message, code: error.code, status: error.status, details: error.details } })
  }
})
