// Runs as a child process (runFinalizeWorker.mjs): one finalize needs several hundred MB, and only a
// process gives all of it back to the system when it ends (BUB-662).
import { serialize } from 'node:v8'
import { finalizeContentSubject, finalizeInventory, finalizeProjection, ocrConfirmationComputation } from './finalizeComputation.mjs'
import { digestJson } from '../../shared/paper-canonical/stable.mjs'
import { buildProductPreviewPayload } from './reviewSubject.mjs'
import { compareReviewSubjects } from './reviewCompatibility.mjs'
import { prepareReviewCompatibilityWrite } from './reviewCompatibilityWrite.mjs'
import { projectionDetailView } from './reviewDetailView.mjs'
import { sealReviewPublication } from './sealedPublication.mjs'

function failure(error) {
  return { message: error.message, code: error.code, status: error.status, stack: error.stack, details: error.details }
}

// The store saves this row last; until then an earlier identity, report or inventory error wins.
function productPreview(revision, projection) {
  try {
    const json = JSON.stringify(buildProductPreviewPayload(revision, projection))
    return { preview: { json, payloadDigest: digestJson(JSON.parse(json)) } }
  } catch (error) { return { previewError: failure(error) } }
}

// Checking and digesting the content subject costs the store's thread about 1 ms per 3 KB of preview: a
// 3.4 MB paper held every request for 1.2 s (BUB-662). A revision still uploading has no earlier rows, so
// the rows can be prepared here. The store uses them only for the release it then confirms.
function compatibilityWrite(revision, contentSubject, targetBuildId) {
  if (!contentSubject || !targetBuildId) return {}
  try {
    const comparison = compareReviewSubjects({ baseline: contentSubject, target: contentSubject, targetBuildId })
    return { compatibility: { targetBuildId, rendererBuildId: revision.rendererBuildId,
      plan: prepareReviewCompatibilityWrite(revision, null, [], contentSubject, comparison) } }
  } catch (error) { return { compatibility: { targetBuildId, rendererBuildId: revision.rendererBuildId, error: failure(error) } } }
}

const post = message => new Promise((resolve, reject) => process.send(message, error => error ? reject(error) : resolve()))
// The API is gone: nobody will read the result, so do not go on writing.
process.once('disconnect', () => process.exit(1))

const workerData = await new Promise(resolve => process.once('message', resolve))
try {
  const { directory, revision, operation, input, reviewerKind, expectedConfirmation, deduplicateSealedFiles, targetBuildId } = workerData
  const projection = finalizeProjection(directory, revision,
    operation === 'ocr-confirmation' ? { requireAnalyses: false } : undefined)
  if (operation === 'ocr-confirmation') {
    // Source bytes stay in this worker. Only identity and the confirmed result
    // cross back to the main thread, avoiding large projection deserialization.
    const identity = Object.fromEntries([
      'paperId', 'reviewKind', 'importProfile', 'sourceSetDigest', 'evidenceDigest', 'reviewStructureDigest',
      'sourceDigest', 'candidateDigest', 'visibleStructureDigest', 'analysisDigest',
      'paragraphSummariesDigest', 'publicSearchMetadataDigest',
    ].map(key => [key, projection[key]]))
    let confirmed
    let confirmationError
    try {
      confirmed = ocrConfirmationComputation(projection, input, reviewerKind, expectedConfirmation)
    } catch (error) {
      // Main-thread projection/paper/bundle identity checks keep their precedence.
      confirmationError = failure(error)
    }
    const bytes = serialize({
      projection: identity,
      ...confirmed, confirmationError,
    })
    await post({ bytes })
  } else {
    await post({ phase: 'inventory' })
    let expectedFiles
    let inventoryError
    try {
      expectedFiles = finalizeInventory(directory, revision, projection)
    } catch (error) {
      // Preserve the existing identity/report-before-inventory error precedence.
      inventoryError = failure(error)
    }
    // v8 serialization preserves Buffer fields, unlike structured clone.
    const contentSubject = revision.id && revision.reviewKind === 'candidate' && !inventoryError
      ? finalizeContentSubject(directory, revision, projection) : null
    let blobStore
    if (contentSubject?.ok && deduplicateSealedFiles && (process.env.QUESTION_BANK_FILE_STORE || 'local') === 'local') {
      const { configuredBlobStore } = await import('../paper-import/blobStore.mjs')
      blobStore = configuredBlobStore()
    }
    const sealedPublicationManifestDigest = contentSubject?.ok
      ? await sealReviewPublication(directory, revision, projection, blobStore) : null
    // Only what the store reads goes back: the original paper and the frozen PDFs (tens of MB) end with
    // this process. detailView is a packet of its own, because the store caches it (runFinalizeWorker.mjs).
    const bytes = serialize({
      detailView: serialize(projectionDetailView(projection)),
      sourceDocuments: projection.manifest?.documents,
      materializationBytes: revision.manifest?.schemaVersion === 'web-import-review-bundle-v3'
        ? projection.sourceInput?.materializationBytes : undefined,
      ...(revision.reviewKind === 'candidate' ? productPreview(revision, projection) : {}),
      expectedFiles, inventoryError, contentSubjectOk: contentSubject ? contentSubject.ok : null,
      contentSubject: contentSubject && serialize(contentSubject),
      ...compatibilityWrite(revision, contentSubject, targetBuildId), sealedPublicationManifestDigest,
    })
    await post({ bytes })
  }
} catch (error) {
  await post({ error: failure(error) })
}
process.exit(0)
