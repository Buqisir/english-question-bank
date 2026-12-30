// Runs as a child process (runFinalizeWorker.mjs): one finalize needs several hundred MB, and only a
// process gives all of it back to the system when it ends (BUB-662).
import { serialize } from 'node:v8'
import { DatabaseSync } from 'node:sqlite'
import { finalizeContentSubject, finalizeInventory, finalizeProjection, ocrConfirmationComputation } from './finalizeComputation.mjs'
import { digestJson } from '../../shared/paper-canonical/stable.mjs'
import { buildProductPreviewPayload } from './reviewSubject.mjs'
import { compareReviewSubjects } from './reviewCompatibility.mjs'
import { prepareReviewCompatibilityWrite, preparedWriteMatches } from './reviewCompatibilityWrite.mjs'
import { appendPreparedReviewCompatibility } from './reviewCompatibilityStore.mjs'
import { writeFinalizedRevision } from './finalizeTransaction.mjs'
import { projectionDetailView } from './reviewDetailView.mjs'
import { sealReviewPublication } from './sealedPublication.mjs'
import { contentReuseEnabled, withContentReuse } from '../paper-canonical/contentReuse.mjs'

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

const restore = error => Object.assign(new Error(error.message), error)

// The server has checked this result and lets no write of its own start before this process has exited. Another
// process (a publication, the daily prune) can still hold the lock: wait for that, a little less than the server does.
// The caller judges the outcome from the stored row; what is posted here only says why there is none, and for the log.
async function writeRevision({ revision, projection, preview, previewError, compatibility, sealedPublicationManifestDigest },
  { dbPath, waitMs, rendererId, timestamp }) {
  const started = performance.now()
  const db = new DatabaseSync(dbPath, { timeout: waitMs })
  let begun, committing
  const exec = db.exec.bind(db)
  db.exec = sql => {
    if (sql === 'COMMIT') committing = performance.now()
    exec(sql)
    if (sql === 'BEGIN IMMEDIATE') begun = performance.now()
  }
  const times = () => ({ waitMs: Math.round((begun ?? performance.now()) - started),
    lockMs: begun && Math.round(performance.now() - begun), commitMs: committing && Math.round(performance.now() - committing) })
  try {
    db.exec('PRAGMA foreign_keys = ON')
    writeFinalizedRevision(db, { revisionId: revision.id, rendererId, timestamp, sealedPublicationManifestDigest,
      mediaDerivations: projection.mediaDerivations,
      preview() {
        if (previewError) throw restore(previewError)
        return preview
      },
      appendCompatibility: db => appendPreparedReviewCompatibility(db, () => {
        if (compatibility.error) throw restore(compatibility.error)
        return compatibility.plan
      }),
    })
  } catch (error) {
    await post({ written: { ...times(), error: { ...failure(error), busy: error.errcode === 5 } } })
    return
  }
  await post({ written: times() })
  // Copy the pages into the main file here, without the write lock, or the server's next write does it on its thread.
  db.exec('PRAGMA wal_checkpoint(PASSIVE)')
  db.close()
}

const post = message => new Promise((resolve, reject) => process.send(message, error => error ? reject(error) : resolve()))
// The API is gone: nobody will read the result, so do not go on writing.
process.once('disconnect', () => process.exit(1))

const workerData = await new Promise(resolve => process.once('message', resolve))

async function compute() {
  const { directory, revision, operation, input, reviewerKind, expectedConfirmation } = workerData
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
    return { confirmation: serialize({
      projection: identity,
      ...confirmed, confirmationError,
    }) }
  }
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
  return { projection, contentSubject, expectedFiles, inventoryError }
}

try {
  const { directory, revision, deduplicateSealedFiles, targetBuildId, writes } = workerData
  // This process works out the same recording, scan and source over and over; inside this scope each is worked out
  // once from the bytes on disk. What it kept goes before the publication is sealed below, where memory peaks (BUB-767).
  const { confirmation, projection, contentSubject, expectedFiles, inventoryError } = contentReuseEnabled()
    ? await withContentReuse(compute) : await compute()
  if (confirmation) await post({ bytes: confirmation })
  else {
    let blobStore
    if (contentSubject?.ok && deduplicateSealedFiles && (process.env.QUESTION_BANK_FILE_STORE || 'local') === 'local') {
      const { configuredBlobStore } = await import('../paper-import/blobStore.mjs')
      blobStore = configuredBlobStore()
    }
    const sealedPublicationManifestDigest = contentSubject?.ok
      ? await sealReviewPublication(directory, revision, projection, blobStore) : null
    // Only what the store reads goes back: the original paper and the frozen PDFs (tens of MB) end with
    // this process. detailView is a packet of its own, because the store caches it (runFinalizeWorker.mjs).
    const needed = {
      detailView: serialize(projectionDetailView(projection)),
      sourceDocuments: projection.manifest?.documents,
      materializationBytes: revision.manifest?.schemaVersion === 'web-import-review-bundle-v3'
        ? projection.sourceInput?.materializationBytes : undefined,
      expectedFiles, inventoryError, contentSubjectOk: contentSubject ? contentSubject.ok : null,
      sealedPublicationManifestDigest,
    }
    const rows = {
      ...(revision.reviewKind === 'candidate' ? productPreview(revision, projection) : {}),
      ...compatibilityWrite(revision, contentSubject, targetBuildId),
    }
    const { compatibility } = rows
    const answered = writes ? new Promise(resolve => process.once('message', resolve)) : null
    // The preview and the verdict rows (megabytes) stay here; the server is told which build they are for.
    if (writes) await post({ computed: serialize({ ...needed, rows: compatibility && {
      targetBuildId: compatibility.targetBuildId, rendererBuildId: compatibility.rendererBuildId,
      whole: Boolean(compatibility.error) || preparedWriteMatches(compatibility.plan, { revisionId: revision.id,
        bundleDigest: revision.bundleDigest, rendererBuildId: revision.rendererBuildId, targetBuildId }),
    } }) })
    const order = await answered
    if (order?.write) {
      await writeRevision({ revision, projection, ...rows, sealedPublicationManifestDigest: contentSubject?.ok ? sealedPublicationManifestDigest : null }, order.write)
    } else await post({ bytes: serialize({ ...needed, ...rows, contentSubject: contentSubject && serialize(contentSubject) }) })
  }
} catch (error) {
  await post({ error: failure(error) })
}
process.exit(0)
