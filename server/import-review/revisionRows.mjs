// How the review store reads its revision and guard rows. Apart from the store, so that the finalize child process
// (finalizeWorker.mjs) checks the same rows without loading the store.
import { markLightReceipt, revisionListRows } from './revisionListRows.mjs'

export function storeError(code, message, status = 409) {
  const error = new Error(message)
  error.code = code
  error.status = status
  return error
}

export function parseJson(value, fallback = null) {
  if (typeof value !== 'string' || !value) return fallback
  return JSON.parse(value)
}

export function reviewKind(manifest) {
  return manifest?.schemaVersion === 'web-import-ocr-review-bundle-v1'
    ? 'ocr'
    : 'candidate'
}

export function revisionRow(row) {
  if (!row) return null
  const manifest = parseJson(row.manifest_json, {})
  return {
    id: row.id,
    paperId: row.paper_id,
    revisionNumber: row.revision_number,
    state: row.state,
    ...(row.void_receipt_json ? { voidedUpload: parseJson(row.void_receipt_json) } : {}),
    reviewKind: reviewKind(manifest),
    sourceDigest: row.source_digest,
    candidateDigest: row.candidate_digest,
    visibleStructureDigest: row.visible_structure_digest,
    bundleDigest: row.bundle_digest,
    producerBuildId: row.producer_build_id,
    rendererBuildId: row.renderer_build_id,
    manifest,
    approval: parseJson(row.approval_receipt_json),
    createdAt: row.created_at,
    finalizedAt: row.finalized_at,
    updatedAt: row.updated_at,
  }
}

// Every revision of a paper, newest first, without the two long lists of an OCR receipt.
export function lightRevisions(db, paperId) {
  return revisionListRows(db, paperId).map(row => {
    const revision = revisionRow(row)
    markLightReceipt(revision.approval)
    return revision
  })
}

export function shippingGuardRow(row) {
  if (!row) return null
  return {
    id: row.id,
    paperId: row.paper_id,
    revisionId: row.revision_id,
    approvalId: row.approval_id,
    acquiredBy: row.acquired_by,
    acquiredAt: row.acquired_at,
  }
}
