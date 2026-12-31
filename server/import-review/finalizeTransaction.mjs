// The one transaction that finalizes an uploaded revision. The finalize child process runs it (finalizeWorker.mjs), so
// that neither the preview's megabytes nor the commit's wait for the disk hold the server's thread (BUB-712); the
// server runs the same function when the child cannot.
import { digestJson } from '../../shared/paper-canonical/stable.mjs'
import { carriedFilesIssue } from './carriedFiles.mjs'
import { deriveOcrConfirmationRevision } from './finalizeComputation.mjs'
import { lightRevisions, parseJson, reviewKind, revisionRow, shippingGuardRow, storeError } from './revisionRows.mjs'

export function assertPaperNotShipping(db, paperId) {
  const guard = shippingGuardRow(db.prepare(`
    SELECT * FROM import_review_shipping_guards WHERE paper_id = ?
  `).get(paperId))
  if (guard) {
    throw storeError(
      'IMPORT_REVIEW_SHIPPING_IN_PROGRESS',
      `Review state is frozen by active shipping guard ${guard.id}`,
    )
  }
}

// Explicit OCR generations alone use this narrow transaction. Legacy OCR
// bundles retain their existing identity and behavior when the base is absent.
export function assertOcrGenerationBase(db, manifest, ownRevisionId = null) {
  if (reviewKind(manifest) !== 'ocr' || !manifest.expectedBaseRevisionId) return
  const revisions = lightRevisions(db, manifest.paperId).filter(item => !item.voidedUpload)
  const base = revisions.find(item => item.id === manifest.expectedBaseRevisionId)
  const latestId = db.prepare('SELECT latest_revision_id FROM import_review_papers WHERE paper_id = ?')
    .get(manifest.paperId)?.latest_revision_id
  const own = revisions.find(item => item.id === ownRevisionId)
  const completedSame = own && latestId === own.id && own.state !== 'uploading'
    && own.state !== 'superseded' && own.bundleDigest === manifest.bundleDigest
  if (revisions.some(item => item.reviewKind !== 'ocr')
    || !base || base.reviewKind !== 'ocr'
    || (completedSame ? base.state !== 'superseded' : base.state !== 'approved')
    || base.manifest.sourceSetDigest !== manifest.sourceSetDigest
    || (base.manifest.evidenceDigest === manifest.evidenceDigest && !manifest.confirmationRevision)
    || revisions.some(item => item.id !== ownRevisionId && item.id !== base.id && item.state !== 'superseded')) {
    throw storeError('IMPORT_REVIEW_OCR_GENERATION_INVALID',
      'Explicit OCR generation requires an approved OCR base, unchanged sources, new evidence and no Candidate or competing operation')
  }
  if (manifest.confirmationRevision) {
    deriveOcrConfirmationRevision(manifest, revisionRow(db.prepare('SELECT * FROM import_review_revisions WHERE id = ?').get(base.id)))
  }
}

// An out-of-date tool must not drop a reviewed file unseen, so the server compares, not only the tools.
// The base is the newest finished Candidate: an OCR revision may be the latest one in between. Checked at
// registration, and again at finalize for drafts whose base finished, or whose tool registered them, before.
export function assertCarriedFiles(db, manifest) {
  if (reviewKind(manifest) !== 'candidate') return
  const rows = db.prepare(`
    SELECT manifest_json FROM import_review_revisions
    WHERE paper_id = ? AND finalized_at IS NOT NULL AND void_receipt_json IS NULL
    ORDER BY revision_number DESC
  `).iterate(manifest.paperId)
  for (const row of rows) {
    const base = JSON.parse(row.manifest_json)
    if (reviewKind(base) !== 'candidate') continue
    const issue = carriedFilesIssue(base.files ?? [], manifest)
    if (issue) throw storeError('IMPORT_REVIEW_CARRIED_FILE_MISSING', issue)
    return
  }
}

function assertSelectedMediaConfirmations(db, mediaDerivations, revision) {
  for (const derivation of mediaDerivations || []) {
    if (derivation.publication?.selection !== 'human_confirmed_ai_candidate') {
      continue
    }
    const confirmation = derivation.publication.confirmation
    const row = db.prepare(`
      SELECT revision_id, receipt_json
      FROM import_review_media_confirmations
      WHERE id = ? AND paper_id = ? AND media_id = ?
    `).get(
      confirmation?.receiptId,
      revision.paperId,
      derivation.mediaId,
    )
    if (!row || row.revision_id === revision.id) {
      throw storeError(
        'IMPORT_REVIEW_MEDIA_CONFIRMATION_REQUIRED',
        `Media ${derivation.mediaId} requires an Owner confirmation from an earlier revision`,
      )
    }
    const receipt = parseJson(row.receipt_json)
    if (
      receipt?.confirmationId !== confirmation.receiptId
      || receipt.sourceSha256 !== derivation.source?.sha256
      || receipt.candidateSha256 !== derivation.candidate?.sha256
      || receipt.presentationDigest !== derivation.presentationDigest
      || receipt.reviewMethod !== confirmation.reviewMethod
      || digestJson(receipt.checklist) !== digestJson(confirmation.checklist)
    ) {
      throw storeError(
        'IMPORT_REVIEW_MEDIA_CONFIRMATION_STALE',
        `Media ${derivation.mediaId} confirmation no longer matches its source, Candidate, or layout intent`,
      )
    }
  }
}

function saveProductPreview(db, revision, rendererId, { json, payloadDigest }, sealedPublicationManifestDigest = null) {
  // Small derived Screen data only: no original documents, MP3/PDF bytes,
  // source rasters or new approval authority. Keep it in the same DB snapshot.
  db.prepare(`INSERT INTO import_review_product_previews
    (revision_id, bundle_digest, renderer_build_id, payload_digest, payload_json, sealed_publication_manifest_digest)
    VALUES (?, ?, ?, ?, ?, ?)`).run(revision.id, revision.bundleDigest, rendererId,
    payloadDigest, json, sealedPublicationManifestDigest)
}

/**
 * `preview(revision)` gives { json, payloadDigest } and `appendCompatibility(db)` adds the verdict rows. Both are called
 * for a candidate only, after every check, so their errors come last.
 */
export function writeFinalizedRevision(db, { revisionId, rendererId, timestamp, mediaDerivations, preview,
  sealedPublicationManifestDigest = null, appendCompatibility }) {
  db.exec('BEGIN IMMEDIATE')
  try {
    const current = revisionRow(
      db.prepare('SELECT * FROM import_review_revisions WHERE id = ?').get(revisionId),
    )
    if (!current) throw storeError('IMPORT_REVIEW_NOT_FOUND', 'Revision not found', 404)
    assertPaperNotShipping(db, current.paperId)
    // Voiding changes the state too, and it cannot happen while a finalize holds the revision's lease.
    if (current.voidedUpload) throw storeError('IMPORT_REVIEW_UPLOAD_VOIDED', 'Upload was voided')
    if (current.state !== 'uploading') {
      db.exec('COMMIT')
      return
    }
    if (current.manifest.expectedBaseRevisionId) {
      const paper = db.prepare(`
        SELECT latest_revision_id FROM import_review_papers WHERE paper_id = ?
      `).get(current.paperId)
      if (paper?.latest_revision_id !== current.manifest.expectedBaseRevisionId) {
        throw storeError(
          'IMPORT_REVIEW_BASE_REVISION_STALE',
          'Review revision changed during upload; reconcile before finalizing this repair',
        )
      }
    }
    assertOcrGenerationBase(db, current.manifest, current.id)
    assertSelectedMediaConfirmations(db, mediaDerivations, current)
    const newerFinalized = db.prepare(`
      SELECT id FROM import_review_revisions
      WHERE paper_id = ? AND revision_number > ? AND finalized_at IS NOT NULL
      ORDER BY revision_number DESC
      LIMIT 1
    `).get(current.paperId, current.revisionNumber)
    if (newerFinalized) {
      db.prepare(`
        UPDATE import_review_revisions
        SET state = 'superseded', renderer_build_id = ?, finalized_at = ?, updated_at = ?
        WHERE id = ? AND state = 'uploading'
      `).run(rendererId, timestamp, timestamp, revisionId)
      db.exec('COMMIT')
      return
    }
    assertCarriedFiles(db, current.manifest)
    db.prepare(`
      UPDATE import_review_revisions
      SET state = 'superseded', updated_at = ?
      WHERE paper_id = ? AND id <> ? AND finalized_at IS NOT NULL
    `).run(timestamp, current.paperId, revisionId)
    db.prepare(`
      UPDATE import_review_revisions
      SET state = 'awaiting_review', renderer_build_id = ?, finalized_at = ?, updated_at = ?
      WHERE id = ? AND state = 'uploading'
    `).run(rendererId, timestamp, timestamp, revisionId)
    db.prepare(`
      UPDATE import_review_papers SET latest_revision_id = ?, updated_at = ?
      WHERE paper_id = ?
    `).run(revisionId, timestamp, current.paperId)
    const manifest = current.manifest
    for (const issueId of manifest.resolvesIssueIds || []) {
      const result = db.prepare(`
        UPDATE import_review_issues
        SET state = 'fixed_pending_review', resolution_revision_id = ?, updated_at = ?
        WHERE id = ? AND paper_id = ? AND state = 'open'
      `).run(revisionId, timestamp, issueId, current.paperId)
      if (result.changes === 0) {
        throw storeError(
          'IMPORT_REVIEW_ISSUE_RESOLUTION_INVALID',
          `Issue cannot be marked fixed: ${issueId}`,
        )
      }
    }
    if (current.reviewKind === 'candidate') {
      saveProductPreview(db, current, rendererId, preview(current), sealedPublicationManifestDigest)
      appendCompatibility(db)
    }
    db.exec('COMMIT')
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK')
    throw error
  }
}
