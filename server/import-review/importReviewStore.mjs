import { reviewCompatibilityEligibility } from './reviewRecoveryPolicy.mjs'
import { sealReviewPublication } from './sealedPublication.mjs'
import { ensurePromotionOperationShape, linkPromotionOperation, operationForExecution,
  promotionOperationError, publicPromotionAncestors, publicPromotionGuardId, readPromotionOperation,
  matchesPublicPromotionGuard, matchesPublicPromotionSource } from './promotionOperationStore.mjs'
import { deserialize } from 'node:v8'
import { createHash, randomUUID } from 'node:crypto'
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  lstatSync,
  statSync,
} from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

import { MEDIA_AI_CONFIRMATION_CHECKS } from '../../shared/paper-canonical/mediaPresentation.mjs'
import { digestJson, sha256 } from '../../shared/paper-canonical/stable.mjs'
import { gunzipReviewFile, readReviewFileSync, reviewFileAtRest } from './reviewFileAtRest.mjs'
import { openVerifiedReviewFile, storedReviewFileDigest } from './verifiedReviewFile.mjs'
import { OCR_NUMBERING_REPORT_VERSION, validateOcrNumberingProjection } from '../../shared/ocrNumberingProjection.mjs'
import { PAPER_PDF_EDITIONS } from '../../shared/paperPdfProducts.mjs'
import { displayPaperRegion } from '../../shared/paperRegion.mjs'
import { nck1OcrSourceSetDigest } from '../paper-import/nck1OcrSourceEvidence.mjs'
import { assertPaperStorageMounted } from '../paper-import/paperStorageMount.mjs'
import { reviewUploadMetrics } from './reviewUploadMetrics.mjs'
import { discardFileParts, discardRevisionParts } from '../import-ops/reviewFileParts.mjs'
import { acquireRevisionUpload, tryRevisionFinalization } from './reviewUploadLocks.mjs'
import { finalizeContentSubject, finalizeInventory, finalizeProjection, ocrConfirmationComputation,
  validateOcrConfirmationRevision, deriveOcrConfirmationRevision, assertOcrConfirmationRevision } from './finalizeComputation.mjs'
import { ensureReviewCompatibilityShape, PREVIEW_CELLS_INDEX_SQL } from './reviewCompatibilitySchema.mjs'
import { previewCells, readPreviewCells } from './previewCells.mjs'
import { readReviewSubjectBackfillStatus } from './reviewSubjectBackfillStatus.mjs'
import { checkedEvidence, checkedPreview, checkedStoredPreview, directEvidence, evidenceChanged, EVIDENCE_CHANGED } from './reviewEvidence.mjs'
import { createReviewEvidenceService } from './reviewEvidenceService.mjs'
import { preparedWriteMatches } from './reviewCompatibilityWrite.mjs'
import { appendReviewCompatibility, appendPreparedReviewCompatibility, retainedReviewDifference, enforceRetainedReviewDifference, getReviewCompatibility, getReviewCompatibilitySummary, getLatestReviewCompatibilities } from './reviewCompatibilityStore.mjs'
import { buildProductPreviewPayload } from './reviewSubject.mjs'
import { assertRevisionPdfsMayFollow, behindOf, compareStoredRevisions } from './pdfFollowCheck.mjs'
import { compareReviewSubjects, REVIEW_COMPARATOR_VERSION } from './reviewCompatibility.mjs'
import { reviewBuildIdentityProvider } from './reviewBuildIdentity.mjs'
import { beginReviewActivity } from './reviewCompatibilityScheduling.mjs'
import { restoreFinalizeError, runFinalizeWorker } from './runFinalizeWorker.mjs'
import { runReviewDetailWorker } from './runReviewDetailWorker.mjs'
import { cacheableRevisionTask, revisionTaskKey, runRevisionTask } from './reviewRevisionTasks.mjs'
import { runReviewListWorker } from './runReviewListWorker.mjs'
import { markLightReceipt, revisionListRows } from './revisionListRows.mjs'
import { logEvent, processMemoryMb, runNamed } from '../observability.mjs'
import { timeTransactions, useConnection, withConnection } from '../sqliteSegments.mjs'
import { carriedFilesIssue, validateRemovedFiles } from './carriedFiles.mjs'
import {
  buildImportReviewProjection,
  buildNck1SealedReviewProjection,
  configuredSourceType,
  resolveReviewFile,
} from './revisionProjection.mjs'

const PAPER_ID = /^paper-[a-z0-9]+(?:-[a-z0-9]+)*$/
const SHA256 = /^sha256:[a-f0-9]{64}$/
const MAX_FILE_BYTES = 64 * 1024 * 1024
const LIST_ANALYSIS_FILES = {
  listening: 'listening-analysis-v1.json',
  reading: 'reading-choice-analysis-v1.json',
  sevenChoice: 'seven-choices-analysis-v1.json',
  cloze: 'cloze-analysis-v1.json',
  grammar: 'grammar-fill-analysis-v1.json',
  writing: 'writing-analysis-v1.json',
}
const MAX_BUNDLE_BYTES = 256 * 1024 * 1024
const MAX_FILES = 200
// BUB-492: how long an issue write waits for the worker-built detail before answering from the database.
export const DETAIL_AFTER_WRITE_WAIT_MS = 10_000
const SURFACES = new Set(['paper', 'screen', 'student_print', 'teacher_print', 'pdf', 'source'])
const UNRESOLVED_ISSUE_STATES = new Set(['open', 'fixed_pending_review'])
const liveExternalListeningReviewProofs = new WeakMap()
const liveSealedPublicationProofs = new WeakMap()

export function sealedPublicationProofIdentity(proof) {
  return liveSealedPublicationProofs.get(proof) || null
}

export function externalListeningReviewProofIdentity(proof) {
  return liveExternalListeningReviewProofs.get(proof) || null
}

function storeError(code, message, status = 409) {
  const error = new Error(message)
  error.code = code
  error.status = status
  return error
}

function matchesMaterializedOcrText(text, entry, materialization, followingText) {
  if (text === entry.after) return true
  const pointer = entry.materializationTarget.jsonPointer
  const stemTarget = /^\/(?:listening|groups\/(\d+))\/questions\/(\d+)\/stem$/.exec(pointer)
  if (stemTarget) {
    const question = stemTarget[1] === undefined
      ? materialization.listening?.questions?.[stemTarget[2]]
      : materialization.groups?.[stemTarget[1]]?.questions?.[stemTarget[2]]
    const number = question?.sourceNumber ?? question?.canonicalNumber
    // A number moved to its structural field is not an OCR text edit.
    return Number.isInteger(number) && number > 0
      && question.stem === entry.after
      && question.source?.documentId === entry.sourceLocator.documentId
      && question.source?.page === entry.sourceLocator.page
      && text === `${number}. ${entry.after}`
  }
  const tableTarget = /^\/groups\/(\d+)\/blocks\/(\d+)\/rows\/(\d+)\/cells\/(\d+)\/content\/(\d+)\/text$/.exec(pointer)
  if (!tableTarget || typeof text !== 'string' || text.endsWith('\n')) return false
  const [, group, blockIndex, row, cell, run] = tableTarget
  const block = materialization.groups?.[group]?.blocks?.[blockIndex]
  const content = block?.rows?.[row]?.cells?.[cell]?.content
  const current = content?.[run]
  const following = content?.[Number(run) + 1]
  // Prove a separator between two complete, consecutive confirmed source
  // items in the same table cell; never trim arbitrary field whitespace.
  return block?.kind === 'table'
    && block.source?.documentId === entry.sourceLocator.documentId
    && block.source?.page === entry.sourceLocator.page
    && current?.kind === 'text' && current.text === entry.after
    && following?.kind === 'text' && typeof followingText === 'string' && followingText.length > 0
    && following.text === followingText
    && entry.after === `${text}\n`
}

export function validateAgentOcrCorrectionReceipt(report, receipt, materialization) {
  if (!['agent-ocr-correction-report-v2', OCR_NUMBERING_REPORT_VERSION].includes(report?.schemaVersion)
    || receipt?.paperId !== report.paperId
    || receipt?.revisionId !== report.ocrRevisionId
    || receipt?.confirmationId !== report.ocrConfirmationId
    || receipt?.reviewerKind !== 'import_agent'
    || receipt?.sourceSetDigest !== report.originalSourceSetDigest
    || receipt?.evidenceDigest !== report.ocrEvidenceDigest
    || receipt?.correctionReport?.sourceSetDigest !== report.originalSourceSetDigest) {
    throw storeError('IMPORT_REVIEW_OCR_CORRECTION_RECEIPT_INVALID', 'Report does not match the exact server-held OCR receipt and original sources')
  }
  const confirmedItems = new Map(receipt.confirmation.documents.flatMap((document) =>
    document.pages.flatMap((page) => page.orderedItems.map((item, index) =>
      [item.itemId, { ...item, documentId: document.documentId, page: page.page,
        followingText: page.orderedItems[index + 1]?.text }]))))
  const ocrNotes = new Map(receipt.correctionReport.entries.map((entry) => [entry.itemId, entry]))
  for (const entry of report.entries) {
    const confirmed = confirmedItems.get(entry.ocrItemId)
    const note = ocrNotes.get(entry.ocrItemId)
    const hasProjection = Object.hasOwn(entry, 'standardizationProjection')
    if (!confirmed || confirmed.documentId !== entry.sourceLocator.documentId
      || confirmed.page !== entry.sourceLocator.page
      || (hasProjection && (!note || note.documentId !== confirmed.documentId
        || note.page !== confirmed.page || note.correctedText !== confirmed.text
        || !validateOcrNumberingProjection(report, entry, materialization, note.correctedText)))
      || (entry.category === 'ocr_misrecognition'
        ? (!note || note.ocrText !== entry.before
          || (!hasProjection
            && !matchesMaterializedOcrText(note.correctedText, entry, materialization, confirmed.followingText)))
        : entry.before !== (note?.sourceText || confirmed.text))) {
      throw storeError('IMPORT_REVIEW_OCR_CORRECTION_RECEIPT_INVALID', 'Report entry does not match its exact historical OCR item')
    }
  }
  return report
}

function requiredString(value, label, maxLength = 500) {
  const text = typeof value === 'string' ? value.trim() : ''
  if (!text || text.length > maxLength) {
    throw storeError('IMPORT_REVIEW_INPUT_INVALID', `${label} is required`, 400)
  }
  return text
}

function optionalString(value, maxLength = 500) {
  const text = typeof value === 'string' ? value.trim() : ''
  if (text.length > maxLength) {
    throw storeError('IMPORT_REVIEW_INPUT_INVALID', 'Input is too long', 400)
  }
  return text || null
}

function validRelativePath(value) {
  return (
    typeof value === 'string'
    && value.length > 0
    && value.length <= 500
    && !value.includes('\\')
    && !path.posix.isAbsolute(value)
    && path.posix.normalize(value) === value
    && value.split('/').every((segment) => segment && segment !== '.' && segment !== '..')
  )
}

function nowIso() {
  return new Date().toISOString()
}

function sha256Bytes(bytes) {
  return `sha256:${createHash('sha256').update(bytes).digest('hex')}`
}

function mintLiveExternalListeningReviewProof({ approval, revision, projection }) {
  const review = approval.externalListeningReview
  const audio = projection.listeningReview.audio
  const audioBytes = projection.listeningAudioBytes
  const v1 = review?.schemaVersion === 'external-listening-owner-review-v1'
  const v2 = review?.schemaVersion === 'external-listening-owner-review-v2'
  const exactReview = review
    && Object.keys(review).sort().join(',') === [
      'audio',
      'reviewMethod',
      'reviewedAt',
      'reviewedBy',
      'schemaVersion',
      'scope',
      ...(v1 ? ['actualAudioContentSuitableAndSafe', 'allSegmentsQuestionsAnswersBelongTogether', 'playbackMatchesSuppliedTranscript'] : []),
    ].sort().join(',')
    && ((v1 && review.reviewMethod === 'owner_playback_against_supplied_transcript'
      && review.playbackMatchesSuppliedTranscript === true
      && review.allSegmentsQuestionsAnswersBelongTogether === true
      && review.actualAudioContentSuitableAndSafe === true)
      || (v2 && review.reviewMethod === 'owner_screen_pdf_approval'))
    && Object.keys(review.scope || {}).sort().join(',')
      === 'answerCount,questionCount,transcriptSegmentCount'
    && Object.keys(review.audio || {}).sort().join(',')
      === 'byteLength,durationSeconds,mediaType,sha256'
  if (
    !exactReview
    || approval.revisionId !== revision.id
    || approval.paperId !== revision.paperId
    || approval.sourceDigest !== revision.sourceDigest
    || approval.candidateDigest !== revision.candidateDigest
    || approval.visibleStructureDigest !== revision.visibleStructureDigest
    || approval.analysisDigest !== revision.manifest.analysisDigest
    || approval.bundleDigest !== revision.bundleDigest
    || approval.rendererBuildId !== revision.rendererBuildId
    || review.reviewedAt !== approval.approvedAt
    || review.reviewedBy !== approval.approvedBy
    || projection.sourceProvenance?.kind !== 'external_analyzed_package'
    || !['pending_external_playback_review', 'included_in_candidate_review'].includes(audio.state)
    || !(audioBytes instanceof Uint8Array)
    || review.audio.sha256 !== audio.playbackAudioSha256
    || review.audio.sha256 !== sha256Bytes(audioBytes)
    || review.audio.byteLength !== audioBytes.byteLength
    || review.audio.mediaType !== audio.mediaType
    || review.audio.durationSeconds !== audio.durationSeconds
    || review.scope.transcriptSegmentCount !== projection.materialization.listening.transcript.length
    || review.scope.questionCount !== projection.materialization.listening.questions.length
    || review.scope.answerCount !== projection.materialization.listening.answers.length
  ) {
    throw storeError(
      'IMPORT_REVIEW_EXTERNAL_LISTENING_PROOF_INVALID',
      'External Listening proof requires the exact persisted Owner review and audio binding',
    )
  }
  const identity = Object.freeze({
    paperId: revision.paperId,
    revisionId: revision.id,
    approvalId: approval.approvalId,
    sourceDigest: revision.sourceDigest,
    candidateDigest: revision.candidateDigest,
    visibleStructureDigest: revision.visibleStructureDigest,
    analysisDigest: revision.manifest.analysisDigest,
    bundleDigest: revision.bundleDigest,
    audioSha256: review.audio.sha256,
    audioByteLength: review.audio.byteLength,
  })
  const proof = Object.freeze({})
  liveExternalListeningReviewProofs.set(proof, identity)
  return proof
}

function parseJson(value, fallback = null) {
  if (typeof value !== 'string' || !value) return fallback
  return JSON.parse(value)
}

function fileDescriptor(file) {
  if (!validRelativePath(file?.path)) {
    throw storeError('IMPORT_REVIEW_PATH_INVALID', 'Review bundle file path is invalid', 400)
  }
  if (!SHA256.test(file?.sha256 || '')) {
    throw storeError('IMPORT_REVIEW_DIGEST_INVALID', `Invalid SHA-256 for ${file.path}`, 400)
  }
  const byteLength = Number(file.byteLength)
  if (!Number.isInteger(byteLength) || byteLength < 0 || byteLength > MAX_FILE_BYTES) {
    throw storeError('IMPORT_REVIEW_SIZE_INVALID', `Invalid byteLength for ${file.path}`, 400)
  }
  return {
    path: file.path,
    sha256: file.sha256,
    byteLength,
    mediaType: requiredString(file.mediaType, `mediaType for ${file.path}`, 200),
    role: requiredString(file.role, `role for ${file.path}`, 100),
  }
}

export function reviewBundleDigest(input) {
  return digestJson({
    schemaVersion: input.schemaVersion,
    paperId: input.paperId,
    paperName: input.paperName,
    ...(input.expectedBaseRevisionId
      ? { expectedBaseRevisionId: input.expectedBaseRevisionId }
      : {}),
    sourceDigest: input.sourceDigest,
    candidateDigest: input.candidateDigest,
    visibleStructureDigest: input.visibleStructureDigest,
    ...(input.analysisDigest ? { analysisDigest: input.analysisDigest } : {}),
    ...(input.importProfile ? { importProfile: input.importProfile } : {}),
    ...(input.paragraphSummariesDigest
      ? { paragraphSummariesDigest: input.paragraphSummariesDigest }
      : {}),
    ...(input.publicSearchMetadataDigest
      ? { publicSearchMetadataDigest: input.publicSearchMetadataDigest }
      : {}),
    ...(input.ocrCorrectionReportDigest
      ? { ocrCorrectionReportVersion: input.ocrCorrectionReportVersion, ocrCorrectionReportDigest: input.ocrCorrectionReportDigest }
      : {}),
    producerBuildId: input.producerBuildId,
    files: input.files.map(fileDescriptor).sort((a, b) => a.path.localeCompare(b.path)),
    ...(input.removedFiles?.length ? { removedFiles: input.removedFiles } : {}),
  })
}

export function ocrReviewBundleDigest(input) {
  return digestJson({
    schemaVersion: input.schemaVersion,
    paperId: input.paperId,
    paperName: input.paperName,
    ...(Object.hasOwn(input, 'expectedBaseRevisionId')
      ? { expectedBaseRevisionId: input.expectedBaseRevisionId }
      : {}),
    ...(Object.hasOwn(input, 'confirmationRevision') ? { confirmationRevision: input.confirmationRevision } : {}),
    sourceSetDigest: input.sourceSetDigest,
    evidenceDigest: input.evidenceDigest,
    reviewStructureDigest: input.reviewStructureDigest,
    producerBuildId: input.producerBuildId,
    files: input.files.map(fileDescriptor).sort((a, b) => a.path.localeCompare(b.path)),
  })
}

export function validateReviewBundleManifest(input) {
  if (!['web-import-review-bundle-v1', 'web-import-review-bundle-v2', 'web-import-review-bundle-v3'].includes(input?.schemaVersion)) {
    throw storeError('IMPORT_REVIEW_SCHEMA_INVALID', 'Unsupported review bundle schema', 400)
  }
  const paperId = requiredString(input.paperId, 'paperId', 160)
  if (!PAPER_ID.test(paperId)) {
    throw storeError('IMPORT_REVIEW_INPUT_INVALID', 'paperId is invalid', 400)
  }
  const files = Array.isArray(input.files) ? input.files.map(fileDescriptor) : []
  if (files.length === 0 || files.length > MAX_FILES) {
    throw storeError('IMPORT_REVIEW_FILES_INVALID', 'Review bundle files are required', 400)
  }
  if (new Set(files.map((file) => file.path)).size !== files.length) {
    throw storeError('IMPORT_REVIEW_FILES_INVALID', 'Review bundle file paths must be unique', 400)
  }
  if (files.reduce((sum, file) => sum + file.byteLength, 0) > MAX_BUNDLE_BYTES) {
    throw storeError('IMPORT_REVIEW_SIZE_INVALID', 'Review bundle is too large', 413)
  }
  const publicPaper = ['web-import-review-bundle-v2', 'web-import-review-bundle-v3'].includes(input.schemaVersion)
  let removedFiles
  try { removedFiles = validateRemovedFiles(input.removedFiles) } catch (error) {
    throw storeError('IMPORT_REVIEW_FILES_INVALID', error.message, 400)
  }
  const manifest = {
    schemaVersion: input.schemaVersion,
    paperId,
    paperName: requiredString(input.paperName, 'paperName', 300),
    ...(input.expectedBaseRevisionId
      ? {
          expectedBaseRevisionId: requiredString(
            input.expectedBaseRevisionId,
            'expectedBaseRevisionId',
            100,
          ),
        }
      : {}),
    sourceDigest: requiredString(input.sourceDigest, 'sourceDigest', 160),
    candidateDigest: requiredString(input.candidateDigest, 'candidateDigest', 160),
    visibleStructureDigest: requiredString(
      input.visibleStructureDigest,
      'visibleStructureDigest',
      160,
    ),
    ...(publicPaper
      ? {
          importProfile: requiredString(input.importProfile, 'importProfile', 100),
          paragraphSummariesDigest: requiredString(
            input.paragraphSummariesDigest,
            'paragraphSummariesDigest',
            160,
          ),
          ...(input.publicSearchMetadataDigest == null ? {} : {
            publicSearchMetadataDigest: requiredString(input.publicSearchMetadataDigest, 'publicSearchMetadataDigest', 160),
          }),
          ...(input.analysisDigest
            ? { analysisDigest: requiredString(input.analysisDigest, 'analysisDigest', 160) }
            : {}),
          ...(input.schemaVersion === 'web-import-review-bundle-v3' ? {
            ocrCorrectionReportVersion: input.ocrCorrectionReportVersion,
            ocrCorrectionReportDigest: requiredString(input.ocrCorrectionReportDigest, 'ocrCorrectionReportDigest', 160),
          } : {}),
        }
      : { analysisDigest: requiredString(input.analysisDigest, 'analysisDigest', 160) }),
    producerBuildId: requiredString(input.producerBuildId, 'producerBuildId', 200),
    files,
    ...(removedFiles.length ? { removedFiles } : {}),
    resolvesIssueIds: Array.isArray(input.resolvesIssueIds)
      ? [...new Set(input.resolvesIssueIds.map((id) => requiredString(id, 'issueId', 100)))]
      : [],
  }
  for (const digest of [
    manifest.sourceDigest,
    manifest.candidateDigest,
    manifest.visibleStructureDigest,
    ...(manifest.analysisDigest ? [manifest.analysisDigest] : []),
    ...(manifest.paragraphSummariesDigest ? [manifest.paragraphSummariesDigest] : []),
    ...(manifest.publicSearchMetadataDigest ? [manifest.publicSearchMetadataDigest] : []),
    ...(manifest.ocrCorrectionReportDigest ? [manifest.ocrCorrectionReportDigest] : []),
  ]) {
    if (!SHA256.test(digest)) {
      throw storeError('IMPORT_REVIEW_DIGEST_INVALID', 'Review identity digest is invalid', 400)
    }
  }
  if (publicPaper && manifest.importProfile !== 'public-paper-v1') {
    throw storeError('IMPORT_REVIEW_PROFILE_INVALID', 'Unsupported public-paper import profile', 400)
  }
  if (input.schemaVersion === 'web-import-review-bundle-v3'
    && !['agent-ocr-correction-report-v2', OCR_NUMBERING_REPORT_VERSION].includes(manifest.ocrCorrectionReportVersion)) {
    throw storeError('IMPORT_REVIEW_OCR_CORRECTION_REPORT_INVALID', 'Unsupported OCR correction report version', 400)
  }
  const computed = reviewBundleDigest(manifest)
  if (input.bundleDigest !== computed) {
    throw storeError('IMPORT_REVIEW_BUNDLE_DIGEST_MISMATCH', 'bundleDigest does not match manifest', 400)
  }
  return { ...manifest, bundleDigest: computed }
}

export function validateOcrReviewBundleManifest(input) {
  if (input?.schemaVersion !== 'web-import-ocr-review-bundle-v1') {
    throw storeError('IMPORT_REVIEW_SCHEMA_INVALID', 'Unsupported OCR review bundle schema', 400)
  }
  const paperId = requiredString(input.paperId, 'paperId', 160)
  if (!PAPER_ID.test(paperId)) {
    throw storeError('IMPORT_REVIEW_INPUT_INVALID', 'paperId is invalid', 400)
  }
  const files = Array.isArray(input.files) ? input.files.map(fileDescriptor) : []
  if (files.length === 0 || files.length > MAX_FILES) {
    throw storeError('IMPORT_REVIEW_FILES_INVALID', 'OCR review bundle files are required', 400)
  }
  if (new Set(files.map((file) => file.path)).size !== files.length) {
    throw storeError('IMPORT_REVIEW_FILES_INVALID', 'OCR review bundle file paths must be unique', 400)
  }
  if (files.reduce((sum, file) => sum + file.byteLength, 0) > MAX_BUNDLE_BYTES) {
    throw storeError('IMPORT_REVIEW_SIZE_INVALID', 'OCR review bundle is too large', 413)
  }
  const manifest = {
    schemaVersion: input.schemaVersion,
    paperId,
    paperName: requiredString(input.paperName, 'paperName', 300),
    ...(Object.hasOwn(input, 'expectedBaseRevisionId')
      ? { expectedBaseRevisionId: requiredString(input.expectedBaseRevisionId, 'expectedBaseRevisionId', 100) }
      : {}),
    ...(Object.hasOwn(input, 'confirmationRevision')
      ? { confirmationRevision: validateOcrConfirmationRevision(input.confirmationRevision) } : {}),
    sourceSetDigest: requiredString(input.sourceSetDigest, 'sourceSetDigest', 160),
    evidenceDigest: requiredString(input.evidenceDigest, 'evidenceDigest', 160),
    reviewStructureDigest: requiredString(
      input.reviewStructureDigest,
      'reviewStructureDigest',
      160,
    ),
    producerBuildId: requiredString(input.producerBuildId, 'producerBuildId', 200),
    files,
    resolvesIssueIds: [],
  }
  if (manifest.confirmationRevision && manifest.confirmationRevision.baseRevisionId !== manifest.expectedBaseRevisionId) {
    throw storeError('IMPORT_REVIEW_OCR_GENERATION_INVALID', 'OCR declaration must bind the explicit base revision')
  }
  for (const digest of [
    manifest.sourceSetDigest,
    manifest.evidenceDigest,
    manifest.reviewStructureDigest,
  ]) {
    if (!SHA256.test(digest)) {
      throw storeError('IMPORT_REVIEW_DIGEST_INVALID', 'OCR review identity digest is invalid', 400)
    }
  }
  const computed = ocrReviewBundleDigest(manifest)
  if (input.bundleDigest !== computed) {
    throw storeError('IMPORT_REVIEW_BUNDLE_DIGEST_MISMATCH', 'bundleDigest does not match OCR manifest', 400)
  }
  return { ...manifest, bundleDigest: computed }
}

function validateAnyReviewBundleManifest(input) {
  return input?.schemaVersion === 'web-import-ocr-review-bundle-v1'
    ? validateOcrReviewBundleManifest(input)
    : validateReviewBundleManifest(input)
}

function reviewKind(manifest) {
  return manifest?.schemaVersion === 'web-import-ocr-review-bundle-v1'
    ? 'ocr'
    : 'candidate'
}

function ensureShape(db) {
  const newPreviews = !db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'import_review_product_previews'").get()
  db.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS import_review_papers (
      paper_id TEXT PRIMARY KEY,
      paper_name TEXT NOT NULL,
      latest_revision_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS import_review_revisions (
      id TEXT PRIMARY KEY,
      paper_id TEXT NOT NULL REFERENCES import_review_papers(paper_id) ON DELETE CASCADE,
      revision_number INTEGER NOT NULL,
      state TEXT NOT NULL CHECK (state IN ('uploading', 'awaiting_review', 'changes_requested', 'approved', 'superseded')),
      source_digest TEXT NOT NULL,
      candidate_digest TEXT NOT NULL,
      visible_structure_digest TEXT NOT NULL,
      bundle_digest TEXT NOT NULL,
      producer_build_id TEXT NOT NULL,
      renderer_build_id TEXT,
      manifest_json TEXT NOT NULL,
      approval_receipt_json TEXT,
      created_at TEXT NOT NULL,
      finalized_at TEXT,
      updated_at TEXT NOT NULL,
      UNIQUE(paper_id, revision_number)
    );
    CREATE TABLE IF NOT EXISTS import_review_files (
      revision_id TEXT NOT NULL REFERENCES import_review_revisions(id) ON DELETE CASCADE,
      path TEXT NOT NULL,
      sha256 TEXT NOT NULL,
      byte_length INTEGER NOT NULL,
      media_type TEXT NOT NULL,
      role TEXT NOT NULL,
      uploaded_at TEXT,
      PRIMARY KEY(revision_id, path)
    );
    CREATE TABLE IF NOT EXISTS import_review_product_previews (
      revision_id TEXT PRIMARY KEY REFERENCES import_review_revisions(id) ON DELETE CASCADE,
      bundle_digest TEXT NOT NULL,
      renderer_build_id TEXT NOT NULL,
      payload_digest TEXT NOT NULL,
      sealed_publication_manifest_digest TEXT,
      payload_json TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS import_review_issues (
      id TEXT PRIMARY KEY,
      paper_id TEXT NOT NULL REFERENCES import_review_papers(paper_id) ON DELETE CASCADE,
      revision_id TEXT NOT NULL REFERENCES import_review_revisions(id),
      surface TEXT NOT NULL,
      edition TEXT,
      group_id TEXT,
      question_id TEXT,
      block_id TEXT,
      media_id TEXT,
      content_node_id TEXT,
      page_number INTEGER,
      rect_json TEXT,
      message TEXT NOT NULL,
      state TEXT NOT NULL CHECK (state IN ('open', 'fixed_pending_review', 'closed', 'dismissed')),
      resolution_revision_id TEXT REFERENCES import_review_revisions(id),
      resolution_note TEXT,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS import_review_issue_messages (
      id TEXT PRIMARY KEY,
      issue_id TEXT NOT NULL REFERENCES import_review_issues(id) ON DELETE CASCADE,
      author_kind TEXT NOT NULL CHECK (author_kind IN ('owner', 'agent')),
      author_name TEXT NOT NULL,
      message TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS import_review_media_confirmations (
      id TEXT PRIMARY KEY,
      paper_id TEXT NOT NULL REFERENCES import_review_papers(paper_id) ON DELETE CASCADE,
      revision_id TEXT NOT NULL REFERENCES import_review_revisions(id) ON DELETE CASCADE,
      media_id TEXT NOT NULL,
      source_sha256 TEXT NOT NULL,
      candidate_sha256 TEXT NOT NULL,
      presentation_digest TEXT NOT NULL,
      receipt_json TEXT NOT NULL,
      confirmed_by TEXT NOT NULL,
      confirmed_at TEXT NOT NULL,
      UNIQUE(revision_id, media_id, source_sha256, candidate_sha256, presentation_digest)
    );
    CREATE TABLE IF NOT EXISTS import_review_shipping_guards (
      id TEXT PRIMARY KEY,
      paper_id TEXT NOT NULL UNIQUE REFERENCES import_review_papers(paper_id) ON DELETE CASCADE,
      revision_id TEXT NOT NULL REFERENCES import_review_revisions(id),
      approval_id TEXT NOT NULL,
      acquired_by TEXT NOT NULL,
      acquired_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS import_review_promotions (
      id TEXT PRIMARY KEY,
      paper_id TEXT NOT NULL REFERENCES import_review_papers(paper_id) ON DELETE CASCADE,
      revision_id TEXT NOT NULL REFERENCES import_review_revisions(id),
      approval_id TEXT NOT NULL UNIQUE,
      target_visibility TEXT NOT NULL DEFAULT 'public' CHECK (target_visibility IN ('staff', 'public')),
      source_digest TEXT NOT NULL,
      candidate_digest TEXT NOT NULL,
      visible_structure_digest TEXT NOT NULL,
      analysis_digest TEXT NOT NULL,
      bundle_digest TEXT NOT NULL,
      guard_id TEXT NOT NULL UNIQUE,
      state TEXT NOT NULL CHECK (state IN ('publishing', 'published', 'failed')),
      attempt_count INTEGER NOT NULL DEFAULT 1,
      requested_by TEXT NOT NULL,
      requested_at TEXT NOT NULL,
      asset_version INTEGER,
      version_name TEXT,
      canonical_publication_digest TEXT,
      analysis_publication_digest TEXT,
      failure_code TEXT,
      failure_message TEXT,
      failed_at TEXT,
      published_at TEXT,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS import_review_publication_requests (
      id TEXT PRIMARY KEY,
      paper_id TEXT NOT NULL REFERENCES import_review_papers(paper_id) ON DELETE CASCADE,
      revision_id TEXT NOT NULL REFERENCES import_review_revisions(id),
      approval_id TEXT,
      source_digest TEXT NOT NULL,
      candidate_digest TEXT NOT NULL,
      visible_structure_digest TEXT NOT NULL,
      analysis_digest TEXT NOT NULL,
      bundle_digest TEXT NOT NULL,
      renderer_build_id TEXT NOT NULL,
      secret_hash TEXT NOT NULL,
      requested_by TEXT NOT NULL,
      amp_thread_id TEXT,
      state TEXT NOT NULL CHECK (state IN ('pending', 'granted', 'consumed', 'revoked')),
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      granted_by TEXT,
      granted_at TEXT,
      revoked_by TEXT,
      revoked_at TEXT,
      consumed_at TEXT,
      promotion_id TEXT REFERENCES import_review_promotions(id),
      updated_at TEXT NOT NULL
    );
    -- Walkthrough agent hard publications (docs/cuts/agent-soft-publish S8 / D8, Owner 2026-12-09):
    -- the server's category decision and the walk report digest, for the Owner's daily list.
    CREATE TABLE IF NOT EXISTS import_review_agent_hard_publications (
      paper_id TEXT NOT NULL,
      revision_id TEXT NOT NULL,
      operation_id TEXT,
      actor TEXT NOT NULL,
      status TEXT NOT NULL,
      classification_json TEXT NOT NULL,
      walk_report_sha256 TEXT NOT NULL,
      walk_report_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (paper_id, revision_id)
    );
    -- Owner withdrawals of a public paper to staff-only (docs/cuts/agent-soft-publish S7, Owner 2026-12-10).
    CREATE TABLE IF NOT EXISTS import_review_paper_withdrawals (
      paper_id TEXT NOT NULL,
      version_name TEXT NOT NULL,
      publication_digest TEXT NOT NULL,
      actor TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (paper_id, version_name, publication_digest)
    );
    CREATE TABLE IF NOT EXISTS import_review_pruned_revisions (
      revision_id TEXT PRIMARY KEY REFERENCES import_review_revisions(id) ON DELETE CASCADE,
      paper_id TEXT NOT NULL,
      pruned_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_import_review_revisions_paper
      ON import_review_revisions(paper_id, revision_number DESC);
    CREATE INDEX IF NOT EXISTS idx_import_review_issues_paper
      ON import_review_issues(paper_id, state, created_at);
    CREATE INDEX IF NOT EXISTS idx_import_review_promotions_paper
      ON import_review_promotions(paper_id, requested_at DESC);
  `)
  const issueColumns = new Set(db.prepare('PRAGMA table_info(import_review_issues)').all()
    .map((column) => column.name))
  if (!issueColumns.has('media_id')) {
    db.exec('ALTER TABLE import_review_issues ADD COLUMN media_id TEXT')
  }
  if (!issueColumns.has('content_node_id')) {
    db.exec('ALTER TABLE import_review_issues ADD COLUMN content_node_id TEXT')
  }
  if (!issueColumns.has('edition')) {
    db.exec('ALTER TABLE import_review_issues ADD COLUMN edition TEXT')
  }
  if (!issueColumns.has('publication_digest')) {
    db.exec('ALTER TABLE import_review_issues ADD COLUMN publication_digest TEXT')
  }
  const paperColumns = new Set(db.prepare('PRAGMA table_info(import_review_papers)').all().map(column => column.name))
  if (!paperColumns.has('discussion_thread_id')) {
    db.exec('ALTER TABLE import_review_papers ADD COLUMN discussion_thread_id TEXT')
  }
  if (newPreviews) db.exec(PREVIEW_CELLS_INDEX_SQL)
  if (!db.prepare('PRAGMA table_info(import_review_product_previews)').all()
    .some(column => column.name === 'sealed_publication_manifest_digest')) {
    db.exec('ALTER TABLE import_review_product_previews ADD COLUMN sealed_publication_manifest_digest TEXT')
  }
  if (!db.prepare('PRAGMA table_info(import_review_revisions)').all().some(column => column.name === 'void_receipt_json')) {
    db.exec('ALTER TABLE import_review_revisions ADD COLUMN void_receipt_json TEXT')
  }
  if (!db.prepare('PRAGMA table_info(import_review_promotions)').all().some(column => column.name === 'target_visibility')) {
    db.exec("ALTER TABLE import_review_promotions ADD COLUMN target_visibility TEXT NOT NULL DEFAULT 'public' CHECK (target_visibility IN ('staff', 'public'))")
  }
  ensureReviewCompatibilityShape(db)
  ensurePromotionOperationShape(db)
}

function revisionRow(row) {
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
function lightRevisions(db, paperId) {
  return revisionListRows(db, paperId).map(row => {
    const revision = revisionRow(row)
    markLightReceipt(revision.approval)
    return revision
  })
}

function issueRow(row) {
  if (!row) return null
  return {
    id: row.id,
    paperId: row.paper_id,
    revisionId: row.revision_id,
    surface: row.surface,
    edition: row.edition,
    publicationDigest: row.publication_digest || null,
    groupId: row.group_id,
    questionId: row.question_id,
    blockId: row.block_id,
    mediaId: row.media_id,
    contentNodeId: row.content_node_id,
    pageNumber: row.page_number,
    rect: parseJson(row.rect_json),
    message: row.message,
    state: row.state,
    resolutionRevisionId: row.resolution_revision_id,
    resolutionNote: row.resolution_note,
    createdBy: row.created_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function issueMessageRow(row) {
  return {
    id: row.id,
    issueId: row.issue_id,
    authorKind: row.author_kind,
    authorName: row.author_name,
    message: row.message,
    createdAt: row.created_at,
  }
}

function fileRow(row) {
  return {
    path: row.path,
    sha256: row.sha256,
    byteLength: row.byte_length,
    mediaType: row.media_type,
    role: row.role,
    uploadedAt: row.uploaded_at,
  }
}

function shippingGuardRow(row) {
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

function promotionRow(db, row) {
  if (!row) return null
  const revision = db.prepare(`
    SELECT manifest_json, approval_receipt_json
    FROM import_review_revisions WHERE id = ? AND paper_id = ?
  `).get(row.revision_id, row.paper_id)
  const manifest = parseJson(revision?.manifest_json, {})
  const approval = parseJson(revision?.approval_receipt_json)
  const exactApproval = approval?.approvalId === row.approval_id
    && approval?.revisionId === row.revision_id
    && approval?.paperId === row.paper_id
    ? approval
    : null
  const publicPaper = ['web-import-review-bundle-v2', 'web-import-review-bundle-v3'].includes(manifest.schemaVersion)
  if (publicPaper) {
    if (
      manifest.importProfile !== 'public-paper-v1'
      || !SHA256.test(manifest.paragraphSummariesDigest || '')
      || (manifest.publicSearchMetadataDigest != null && !SHA256.test(manifest.publicSearchMetadataDigest))
    ) {
      throw storeError(
        'IMPORT_REVIEW_PROMOTION_IDENTITY_MISMATCH',
        'Promotion public profile does not match its immutable revision manifest',
      )
    }
    const immutableIdentity = {
      sourceDigest: row.source_digest,
      candidateDigest: row.candidate_digest,
      visibleStructureDigest: row.visible_structure_digest,
      analysisDigest: row.analysis_digest || undefined,
      bundleDigest: row.bundle_digest,
      importProfile: manifest.importProfile,
      paragraphSummariesDigest: manifest.paragraphSummariesDigest,
      publicSearchMetadataDigest: manifest.publicSearchMetadataDigest,
    }
    for (const key of [
      'sourceDigest',
      'candidateDigest',
      'visibleStructureDigest',
      'analysisDigest',
      'bundleDigest',
      'importProfile',
      'paragraphSummariesDigest',
      'publicSearchMetadataDigest',
    ]) {
      if (!exactApproval || manifest[key] !== immutableIdentity[key] || approval[key] !== immutableIdentity[key]) {
        throw storeError(
          'IMPORT_REVIEW_PROMOTION_IDENTITY_MISMATCH',
          `Promotion ${key} does not match its immutable public approval`,
        )
      }
    }
  }
  return {
    schemaVersion: 'web-import-review-promotion-v1',
    promotionId: row.id,
    targetVisibility: row.target_visibility ?? 'public',
    paperId: row.paper_id,
    revisionId: row.revision_id,
    approvalId: row.approval_id,
    sourceDigest: row.source_digest,
    candidateDigest: row.candidate_digest,
    visibleStructureDigest: row.visible_structure_digest,
    ...(publicPaper
      ? {
          importProfile: manifest.importProfile,
          paragraphSummariesDigest: manifest.paragraphSummariesDigest,
          publicSearchMetadataDigest: manifest.publicSearchMetadataDigest,
          ...(manifest.analysisDigest ? { analysisDigest: manifest.analysisDigest } : {}),
        }
      : { analysisDigest: row.analysis_digest }),
    bundleDigest: row.bundle_digest,
    guardId: row.guard_id,
    state: row.state,
    attemptCount: Number(row.attempt_count),
    requestedBy: row.requested_by,
    requestedAt: row.requested_at,
    assetVersion: row.asset_version == null ? null : Number(row.asset_version),
    versionName: row.version_name,
    canonicalPublicationDigest: row.canonical_publication_digest,
    ...(publicPaper
      ? { paragraphSummariesPublicationDigest: row.analysis_publication_digest }
      : { analysisPublicationDigest: row.analysis_publication_digest }),
    failureCode: row.failure_code,
    failureMessage: row.failure_message,
    failedAt: row.failed_at,
    publishedAt: row.published_at,
    updatedAt: row.updated_at,
  }
}

// Full projections are only for the few revisions being worked on at once.
// Detail views are small (about the size of the detail response).
export const PROJECTION_CACHE_LIMIT = 4
export const DETAIL_VIEW_CACHE_LIMIT = 32
export const PARTS_CACHE_LIMIT = 8

// `packetBytes` is the size of the worker packet a value was deserialized from. A Buffer inside the
// value is a view of that whole packet, so the packet can stay in memory for as long as the value.
function boundedCache(limit) {
  const entries = new Map()
  const packets = new Map()
  return {
    get size() { return entries.size },
    get packetMb() { return Math.round([...entries.keys()].reduce((sum, key) => sum + packets.get(key), 0) / 1024 ** 2) },
    has: key => entries.has(key),
    get(key) {
      if (!entries.has(key)) return undefined
      const value = entries.get(key)
      entries.delete(key)
      entries.set(key, value)
      return value
    },
    set(key, value, packetBytes = 0) {
      entries.delete(key)
      entries.set(key, value)
      packets.set(key, packetBytes)
      while (entries.size > limit) this.delete(entries.keys().next().value)
      return this
    },
    delete: key => { packets.delete(key); return entries.delete(key) },
  }
}

function sha256File(filePath) {
  const descriptor = openSync(filePath, 'r')
  try {
    const hash = createHash('sha256')
    const buffer = Buffer.allocUnsafe(64 * 1024)
    let length
    while ((length = readSync(descriptor, buffer, 0, buffer.length, null)) > 0) {
      hash.update(buffer.subarray(0, length))
    }
    return `sha256:${hash.digest('hex')}`
  } finally { closeSync(descriptor) }
}

// Storage rule S4: digest of a stored revision file's original bytes, whether
// it rests whole or compressed (reviewFileAtRest.mjs).
function storedFileSha(atRest, file) {
  return atRest.compressed
    ? sha256(gunzipReviewFile(readFileSync(atRest.filePath), file.byteLength))
    : sha256File(atRest.filePath)
}

const BACKFILL_STATUS_WAIT_MS = 3000 // a cold count takes 0.6 s
const CHECKED_WRITE_ATTEMPTS = 3

export function createImportReviewStore({
  dbPath,
  filesRoot,
  rendererBuildId,
  projectRevision = buildImportReviewProjection,
  deduplicateSealedFiles = false,
  busyTimeoutMs = 5000,
  initializeSchema = true,
  // B8: the list worker passes the main thread's executing target identity in.
  targetBuildIdentity = null,
  detailAfterWriteWaitMs = DETAIL_AFTER_WRITE_WAIT_MS,
  // BUB-681: starts its thread with the first check, so scripts and the promotion process never pay for it.
  reviewEvidence = createReviewEvidenceService({ dbPath }),
}) {
  if (!Number.isInteger(busyTimeoutMs) || busyTimeoutMs < 0 || busyTimeoutMs > 5000) throw new Error('Invalid Review busy timeout')
  assertPaperStorageMounted([filesRoot])
  let schemaInitialized = false
  function initializeWhenAvailable(waitMs = busyTimeoutMs) {
    if (schemaInitialized || !(typeof initializeSchema === 'function' ? initializeSchema() : initializeSchema)) return
    mkdirSync(path.dirname(dbPath), { recursive: true })
    mkdirSync(filesRoot, { recursive: true })
    const initialize = new DatabaseSync(dbPath)
    try {
      initialize.exec(`PRAGMA busy_timeout=${waitMs}`)
      ensureShape(initialize)
      schemaInitialized = true
    } finally { initialize.close() }
  }
  // While opening, wait for another writer even where requests do not: failing here stops the server's start (BUB-764).
  initializeWhenAvailable(10_000)
  // Bounded LRU caches. A full projection of a real paper retains tens of MB
  // (source bytes, Candidate compilation, frozen PDF bytes); the old unbounded
  // Map kept one per paper ever opened until the 4 GB host OOMed (2026-12-07).
  const projectionCache = boundedCache(PROJECTION_CACHE_LIMIT)
  const detailViewCache = boundedCache(DETAIL_VIEW_CACHE_LIMIT)
  // Route parts (print/pagination/source references) are larger; keep fewer,
  // and apart from detail views so they never evict those.
  const partsCache = boundedCache(PARTS_CACHE_LIMIT)
  const cacheStats = () => ({ projections: projectionCache.size, detailViews: detailViewCache.size, parts: partsCache.size,
    detailPacketMb: detailViewCache.packetMb, partsPacketMb: partsCache.packetMb })
  const detailViewsInFlight = new Map()
  const paperListMetadataCache = new Map()
  const targetBuild = targetBuildIdentity || reviewBuildIdentityProvider()

  function currentRendererBuildId() {
    return requiredString(
      typeof rendererBuildId === 'function' ? rendererBuildId() : rendererBuildId,
      'rendererBuildId',
      200,
    )
  }

  // Historical renderer identities are immutable receipt data. Definitive content
  // results take precedence; unavailable checks retain the accepted legacy guard.
  function eligibility(revision, compatibility) {
    const value = reviewCompatibilityEligibility(compatibility, revision?.rendererBuildId !== currentRendererBuildId())
    // Renderer fallback cannot supply missing frozen products. Check the sealed
    // inventory even when target identity is unavailable and masks that reason.
    if (value.fallback && revision?.reviewKind === 'candidate'
      && (!Array.isArray(revision.manifest?.files)
        || !revision.manifest.files.some(file => file?.path === 'products/manifest-v1.json'))) {
      return { ...value, eligible: false }
    }
    return value
  }
  // `checked`: how the stored subject is checked, in place or by the evidence thread before (reviewEvidence.mjs).
  function compatibilityFor(db, revision, target = null, summary = false, checked = directEvidence) {
    return eligibility(revision, rawCompatibilityFor(db, revision, target, summary, checked))
  }
  function rawCompatibilityFor(db, revision, target, summary, checked) {
    if (!revision) return { result: 'unknown', reasonCode: 'NOT_FOUND', pending: false }
    if (revision.reviewKind === 'ocr') return {
      result: 'unknown', reasonCode: 'OCR_NOT_APPLICABLE', pending: false,
    }
    const sealed = previewCells(db, revision.id)?.sealed
    if (sealed != null) {
      // A summary is read-only status: small cells only, as getReviewCompatibilitySummary does for the rest.
      const baseline = summary ? { row: db.prepare('SELECT subject_digest FROM review_subject WHERE revision_id = ?').get(revision.id) }
        : storedSubject(db, revision.id, checked)
      return { result: 'equal', reasonCode: 'SEALED_PUBLICATION', pending: false,
        sealedPublicationManifestDigest: sealed, subjectDigest: baseline?.row?.subject_digest,
        targetBuildId: sealed, comparatorVersion: REVIEW_COMPARATOR_VERSION }
    }
    const difference = retainedReviewDifference(db, revision.id)
    const finish = value => enforceRetainedReviewDifference(db, revision.id, difference, value, target)
    try {
      target ||= targetBuild()
      const value = (summary ? getReviewCompatibilitySummary : getReviewCompatibility)(db, revision, target, checked)
      return finish({ ...value, result: value.pending ? 'pending' : value.result,
        targetBuildId: target.targetBuildId, comparatorVersion: value.comparatorVersion || REVIEW_COMPARATOR_VERSION })
    } catch (error) {
      if (error.code === EVIDENCE_CHANGED) throw error
      if (error.code === 'REVIEW_TARGET_IDENTITY_PENDING') {
        return finish({ result: 'pending', reasonCode: 'TARGET_IDENTITY_PENDING', pending: true })
      }
      return finish({ result: 'unknown', reasonCode: error.code === 'REVIEW_TARGET_IDENTITY_UNAVAILABLE'
        ? 'TARGET_IDENTITY_UNAVAILABLE' : 'TARGET_IDENTITY_INVALID', pending: false })
    }
  }

  function storedSubject(db, revisionId, checked = directEvidence) {
    return checked.subject(db.prepare(`SELECT ${checked.subjectCells} FROM review_subject WHERE revision_id = ?`).get(revisionId))
  }

  // Registering or granting a publication refuses a sealed revision whose stored subject is damaged. An approval does
  // not depend on current code, so an unsealed one is only checked when it is published.
  function assertSealedSubject(db, revision, checked) {
    if (previewCells(db, revision.id)?.sealed != null) storedSubject(db, revision.id, checked)
  }

  function assertReviewCompatible(db, revision, target = null, checked = directEvidence) {
    const compatibility = compatibilityFor(db, revision, target, false, checked)
    if (compatibility.fallback) console.info(JSON.stringify({ event: 'review-compatibility-fallback',
      revisionId: revision.id, reasonCode: compatibility.fallbackReason, allowed: compatibility.eligible }))
    if (!compatibility.eligible) {
      const error = storeError('IMPORT_REVIEW_RENDERER_STALE', 'Review content compatibility is not equal')
      Object.assign(error, { reasonCode: compatibility.reasonCode, compatibility })
      throw error
    }
    return compatibility
  }

  function compatibilityForRevision(revisionId) {
    const revision = getRevision(revisionId)
    if (!revision) throw storeError('IMPORT_REVIEW_NOT_FOUND', 'Revision not found', 404)
    return withDb(false, db => compatibilityFor(db, revision, null, true))
  }

  function openDb(write) {
    if (write) assertPaperStorageMounted([filesRoot])
    initializeWhenAvailable()
    const db = new DatabaseSync(dbPath, { readOnly: !write })
    db.exec('PRAGMA foreign_keys = ON')
    db.exec(`PRAGMA busy_timeout=${busyTimeoutMs}`)
    return write ? timeTransactions(db, dbPath) : db
  }
  function runWithDb(db, callback) {
    try {
      return callback(db)
    } catch (error) {
      if (error.errcode === 5 || error.code === 'SQLITE_BUSY'
        || /database is locked|database is busy/.test(error.message)) throw promotionOperationError('BUSY')
      throw error
    }
  }
  function withDb(write, callback) {
    return withConnection(`import-ops:${write ? 'write' : 'read'}`, { db: 'import-ops', file: dbPath, write }, () => openDb(write), db => runWithDb(db, callback))
  }

  // BUB-681: the API server checks a revision's stored evidence and files off the main thread. Two shapes:
  // - a read awaits the check, then compares the small cells it reads itself (withCheckedEvidence);
  // - a write (approval, shipping guard, grant, re-registration) runs the same synchronous transaction as ever, with
  //   `gates` that answer from the check done just before (checkedWrite). The promotion process uses directGates.
  async function withCheckedEvidence(revision, options, use) {
    for (let attempt = 1; ; attempt++) {
      const evidence = await reviewEvidence.check(revision, options)
      try { return withDb(false, db => use(db, evidence)) } catch (error) {
        if (error.code !== EVIDENCE_CHANGED) throw error
        if (attempt === 2) throw storeError('BASELINE_UNTRUSTED', 'Stored review evidence does not match its checked cells')
      }
    }
  }
  const compatibleOffThread = revision => withCheckedEvidence(revision, { subject: true },
    (db, evidence) => assertReviewCompatible(db, revision, null, checkedEvidence(evidence)))

  const directGates = Object.freeze({
    write: callback => withDb(true, callback),
    entered() {},
    files: (db, revision) => assertStoredRevisionFiles(revision, db),
    evidence: () => directEvidence,
    approvalPreview: directEvidence.approvalPreview,
  })

  /**
   * `run(gates)` is one synchronous write transaction. Before it: the revision's file digests (`files`), then the
   * evidence `plan(db)` names, both off the main thread. Inside it the checks still hold because
   * - PRAGMA data_version of this one connection, read before the evidence check and again under the write lock, is the
   *   same: nobody committed anything in between, so the checked bytes are the bytes the transaction sees;
   * - each file still has the inode, size, mtime and ctime it had before it was hashed, and the same row.
   * Otherwise the whole check starts over, three times at most. Then the evidence (not the files) is checked in place.
   */
  async function checkedWrite(name, { files = null, plan = () => null }, run) {
    const started = performance.now()
    // Finalized files cannot be uploaded, and nobody else finalizes while this lease is held.
    const release = files ? await acquireRevisionUpload(revisionDirectory(files.id, { mustExist: false })) : null
    try {
      let proof = null
      let changed = null
      for (let attempt = 1; attempt <= CHECKED_WRITE_ATTEMPTS; attempt++) {
        if (files && (!proof || changed === 'files')) proof = await fileProof(files)
        const db = openDb(true)
        try {
          const version = () => db.prepare('PRAGMA data_version').get().data_version
          const before = version()
          const wanted = runWithDb(db, plan)
          const checked = checkedEvidence(wanted ? await reviewEvidence.check(wanted.revision, wanted.options) : null)
          return run({
            write: callback => useConnection(`import-ops:${name}`, 'import-ops', db, () => runWithDb(db, callback)),
            entered() { if (version() !== before) throw evidenceChanged('database') },
            files: (current, revision) => assertProvenFiles(proof, revision, current),
            evidence: () => checked,
            approvalPreview: checked.approvalPreview,
          })
        } catch (error) {
          if (error.code !== EVIDENCE_CHANGED) throw error
          changed = error.what
        } finally { db.close() }
      }
      if (changed === 'files') throw evidenceChanged('files')
      const syncStarted = performance.now()
      try {
        return run({ ...directGates, files: (db, revision) => assertProvenFiles(proof, revision, db) })
      } finally {
        logEvent('review-evidence-sync', { write: name, attempts: CHECKED_WRITE_ATTEMPTS,
          checkMs: Math.round(syncStarted - started), syncMs: Math.round(performance.now() - syncStarted) })
      }
    } catch (error) {
      if (error.code === EVIDENCE_CHANGED) throw storeError('IMPORT_REVIEW_FILES_CHANGING', 'Stored files changed while they were checked; try again', 503)
      throw error
    } finally { release?.() }
  }

  function revisionDirectory(revisionId, { mustExist = true } = {}) {
    if (!/^rev-[a-f0-9-]{36}$/.test(revisionId || '')) {
      throw storeError('IMPORT_REVIEW_REVISION_INVALID', 'revisionId is invalid', 400)
    }
    assertPaperStorageMounted([filesRoot])
    const directory = path.join(filesRoot, revisionId)
    // BUB-378: superseded revisions may have had their files pruned. Only a
    // missing directory pays for the lookup, so live revisions are unaffected.
    if (mustExist && !existsSync(directory) && revisionPruned(revisionId)) {
      throw storeError('IMPORT_REVIEW_REVISION_PRUNED', 'Historical revision files have been pruned', 410)
    }
    return directory
  }

  function revisionPruned(revisionId) {
    return Boolean(withDb(false, db => db.prepare(`
      SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'import_review_pruned_revisions'
    `).get() && db.prepare('SELECT 1 FROM import_review_pruned_revisions WHERE revision_id = ?').get(revisionId)))
  }

  function getRevision(revisionId) {
    return withDb(false, (db) => revisionRow(
      db.prepare('SELECT * FROM import_review_revisions WHERE id = ?').get(revisionId),
    ))
  }

  function assertPaperNotShipping(db, paperId) {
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
  function assertOcrGenerationBase(db, manifest, ownRevisionId = null) {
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

  function createRevision(rawManifest, { actor = 'internal' } = {}) {
    const metrics = {}
    const timer = reviewUploadMetrics('register', { actor }, ['registration', 'reuse'], metrics)
    try {
      const result = createRevisionMeasured(rawManifest)
      timer.finish()
      return { ...result, metrics }
    } catch (error) {
      timer.finish(error)
      throw error
    }
  }

  async function createRevisionUpload(rawManifest, { blobStore = null, actor = 'internal' } = {}) {
    const metrics = {}
    const identity = { actor }
    const timer = reviewUploadMetrics('register', identity, ['registration', 'reuse'], metrics)
    try {
      const result = await checkedWrite('register', { plan: db => reusePlan(db, rawManifest) },
        gates => createRevisionMeasured(rawManifest, gates))
      identity.revisionId = result.revision.id
      timer.phase('reuse')
      await reuseRevisionFiles(result.revision.id, blobStore, actor)
      const missingFiles = uploadStatus(result.revision.id).missingFiles
      timer.finish()
      return { ...result, missingFiles, metrics }
    } catch (error) {
      timer.finish(error)
      throw error
    }
  }

  // An out-of-date tool must not drop a reviewed file unseen, so the server compares, not only the tools.
  // The base is the newest finished Candidate: an OCR revision may be the latest one in between. Checked at
  // registration, and again at finalize for drafts whose base finished, or whose tool registered them, before.
  function assertCarriedFiles(db, manifest) {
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

  // Registering again a bundle that is already the paper's latest finalized Candidate reuses it if it is compatible.
  function reusePlan(db, rawManifest) {
    const row = db.prepare(`SELECT r.* FROM import_review_papers p JOIN import_review_revisions r ON r.id = p.latest_revision_id
      WHERE p.paper_id = ? AND r.bundle_digest = ? AND r.finalized_at IS NOT NULL AND r.void_receipt_json IS NULL`)
      .get(String(rawManifest?.paperId ?? ''), String(rawManifest?.bundleDigest ?? ''))
    const revision = row && revisionRow(row)
    return revision?.reviewKind === 'candidate' ? { revision, options: { subject: true } } : null
  }

  function createRevisionMeasured(rawManifest, gates = directGates) {
    const manifest = validateAnyReviewBundleManifest(rawManifest)
    const kind = reviewKind(manifest)
    const identities = kind === 'ocr'
      ? {
          sourceDigest: manifest.sourceSetDigest,
          candidateDigest: manifest.evidenceDigest,
          visibleStructureDigest: manifest.reviewStructureDigest,
        }
      : {
          sourceDigest: manifest.sourceDigest,
          candidateDigest: manifest.candidateDigest,
          visibleStructureDigest: manifest.visibleStructureDigest,
        }
    const ocrRendererId = kind === 'ocr' ? currentRendererBuildId() : null
    const result = gates.write((db) => {
      const timestamp = nowIso()
      const id = `rev-${randomUUID()}`
      db.exec('BEGIN IMMEDIATE')
      try {
        gates.entered()
        assertPaperNotShipping(db, manifest.paperId)
        const prunedTable = db.prepare(`SELECT 1 FROM sqlite_master
          WHERE type = 'table' AND name = 'import_review_pruned_revisions'`).get()
        // BUB-378: a pruned revision has no files left to reuse.
        const candidates = db.prepare(`
          SELECT * FROM import_review_revisions
          WHERE paper_id = ? AND bundle_digest = ? AND void_receipt_json IS NULL
          ORDER BY revision_number DESC
        `).all(manifest.paperId, manifest.bundleDigest).filter(row => !prunedTable || !db.prepare(
          'SELECT 1 FROM import_review_pruned_revisions WHERE revision_id = ?').get(row.id))
        const latestId = db.prepare('SELECT latest_revision_id FROM import_review_papers WHERE paper_id = ?')
          .get(manifest.paperId)?.latest_revision_id
        const existing = candidates.find(row => row.state === 'uploading'
          || (kind === 'ocr' ? row.renderer_build_id === ocrRendererId
            : row.id === latestId && row.state !== 'superseded'
              && compatibilityFor(db, revisionRow(row), null, false, gates.evidence()).result === 'equal'))
        if (manifest.expectedBaseRevisionId) {
          const current = db.prepare(`
            SELECT latest_revision_id FROM import_review_papers WHERE paper_id = ?
          `).get(manifest.paperId)
          const completedSameUpload = existing?.state !== 'uploading'
            && existing?.id && current?.latest_revision_id === existing.id
          if (current?.latest_revision_id !== manifest.expectedBaseRevisionId && !completedSameUpload) {
            throw storeError(
              'IMPORT_REVIEW_BASE_REVISION_STALE',
              'Review revision changed; rebuild the corrected package upload from the current revision',
            )
          }
        }
        assertOcrGenerationBase(db, manifest, existing?.id)
        if (existing) {
          db.exec('COMMIT')
          return { revision: revisionRow(existing), created: false }
        }
        assertCarriedFiles(db, manifest)
        db.prepare(`
          INSERT INTO import_review_papers (paper_id, paper_name, created_at, updated_at)
          VALUES (?, ?, ?, ?)
          ON CONFLICT(paper_id) DO UPDATE SET
            paper_name = excluded.paper_name,
            updated_at = excluded.updated_at
        `).run(manifest.paperId, manifest.paperName, timestamp, timestamp)
        const revisionNumber = Number(db.prepare(`
          SELECT COALESCE(MAX(revision_number), 0) + 1 AS next
          FROM import_review_revisions WHERE paper_id = ?
        `).get(manifest.paperId).next)
        db.prepare(`
          INSERT INTO import_review_revisions (
            id, paper_id, revision_number, state, source_digest, candidate_digest,
            visible_structure_digest, bundle_digest, producer_build_id,
            manifest_json, created_at, updated_at
          ) VALUES (?, ?, ?, 'uploading', ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          id,
          manifest.paperId,
          revisionNumber,
          identities.sourceDigest,
          identities.candidateDigest,
          identities.visibleStructureDigest,
          manifest.bundleDigest,
          manifest.producerBuildId,
          JSON.stringify(manifest),
          timestamp,
          timestamp,
        )
        const insert = db.prepare(`
          INSERT INTO import_review_files (
            revision_id, path, sha256, byte_length, media_type, role
          ) VALUES (?, ?, ?, ?, ?, ?)
        `)
        for (const file of manifest.files) {
          insert.run(id, file.path, file.sha256, file.byteLength, file.mediaType, file.role)
        }
        db.exec('COMMIT')
        return {
          revision: revisionRow(
            db.prepare('SELECT * FROM import_review_revisions WHERE id = ?').get(id),
          ),
          created: true,
        }
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      }
    })
    mkdirSync(revisionDirectory(result.revision.id, { mustExist: false }), { recursive: true })
    return { ...result, missingFiles: uploadStatus(result.revision.id).missingFiles }
  }

  function voidUpload(revisionId, reason, actor) {
    const receipt = { reason: requiredString(reason, 'reason', 2000), actor: requiredString(actor, 'actor'), at: nowIso() }
    const directory = revisionDirectory(revisionId)
    const release = tryRevisionFinalization(directory)
    try {
      const voided = withDb(true, db => {
        if (!existsSync(path.join(directory, 'sealed-publication')) && db.prepare(`
          UPDATE import_review_revisions SET state = 'superseded', void_receipt_json = ?, updated_at = ?
          WHERE id = ? AND state = 'uploading' AND finalized_at IS NULL AND approval_receipt_json IS NULL
            AND NOT EXISTS (SELECT 1 FROM import_review_papers WHERE latest_revision_id = ?)
            AND NOT EXISTS (SELECT 1 FROM import_review_product_previews WHERE revision_id = ?)
            AND NOT EXISTS (SELECT 1 FROM import_review_promotions WHERE revision_id = ?)
        `).run(JSON.stringify(receipt), receipt.at, revisionId, revisionId, revisionId, revisionId).changes) return receipt
        const row = db.prepare('SELECT void_receipt_json FROM import_review_revisions WHERE id = ?').get(revisionId)
        if (!row) throw storeError('IMPORT_REVIEW_NOT_FOUND', 'Revision not found', 404)
        if (row.void_receipt_json) return parseJson(row.void_receipt_json)
        throw storeError('IMPORT_REVIEW_UPLOAD_NOT_VOIDABLE', 'Only an unsealed, non-current upload can be voided')
      })
      discardRevisionParts(directory)
      return voided
    } finally { release() }
  }

  function uploadStatus(revisionId) {
    const revision = getRevision(revisionId)
    if (!revision) throw storeError('IMPORT_REVIEW_NOT_FOUND', 'Revision not found', 404)
    const files = withDb(false, (db) => db.prepare(`
      SELECT * FROM import_review_files WHERE revision_id = ? ORDER BY path
    `).all(revisionId).map(fileRow))
    return {
      revision,
      files,
      missingFiles: files.filter((file) => !file.uploadedAt).map((file) => file.path),
    }
  }

  async function beginFileUpload(revisionId, relativePath) {
    fileForUpload(revisionId, relativePath)
    const release = await acquireRevisionUpload(revisionDirectory(revisionId), relativePath)
    try {
      return { ...fileForUpload(revisionId, relativePath), release }
    } catch (error) {
      release()
      throw error
    }
  }

  async function reuseRevisionFiles(revisionId, blobStore, actor) {
    const reuse = blobStore?.reuseLocalFileAsync?.bind(blobStore) || blobStore?.reuseLocalFile?.bind(blobStore)
    if (!reuse) return
    const status = uploadStatus(revisionId)
    if (status.revision.state !== 'uploading') return
    for (const file of status.files) {
      if (file.uploadedAt || !/^(audio\/|image\/|application\/(?:pdf|json)$)/.test(file.mediaType)) continue
      const source = withDb(false, db => db.prepare(`
        SELECT f.revision_id, f.path FROM import_review_files f
        JOIN import_review_revisions r ON r.id = f.revision_id
        WHERE r.paper_id = ? AND r.revision_number < ? AND f.uploaded_at IS NOT NULL
          AND f.sha256 = ? AND f.byte_length = ?
        ORDER BY r.revision_number DESC, f.path LIMIT 1
      `).get(status.revision.paperId, status.revision.revisionNumber, file.sha256, file.byteLength))
      if (!source) continue
      const upload = await beginFileUpload(revisionId, file.path)
      try {
        if (upload.file.uploadedAt) continue
        if (!await reuse(upload.destination, file)) continue
        // beginFileUpload's lease prevents finalize while hashing/installing.
        // Recheck state immediately before marking; bytes prove no approval.
        completeFileUpload(revisionId, file.path, file)
        console.info(JSON.stringify({
          event: 'import-review-blob-reused', revisionId, path: file.path,
          sourceRevisionId: source.revision_id, sourcePath: source.path,
          sha256: file.sha256, byteLength: file.byteLength, verifiedAt: nowIso(), actor,
        }))
      } finally { upload.release() }
    }
  }

  function fileForUpload(revisionId, relativePath) {
    if (!validRelativePath(relativePath)) {
      throw storeError('IMPORT_REVIEW_PATH_INVALID', 'Upload path is invalid', 400)
    }
    const revision = getRevision(revisionId)
    if (!revision) throw storeError('IMPORT_REVIEW_NOT_FOUND', 'Revision not found', 404)
    if (revision.state !== 'uploading') {
      throw storeError('IMPORT_REVIEW_REVISION_IMMUTABLE', 'Finalized revision is immutable')
    }
    const file = withDb(false, (db) => fileRow(db.prepare(`
      SELECT * FROM import_review_files WHERE revision_id = ? AND path = ?
    `).get(revisionId, relativePath) || {}))
    if (!file.path) throw storeError('IMPORT_REVIEW_FILE_NOT_LISTED', 'File is not in manifest', 404)
    return {
      revision,
      file,
      directory: revisionDirectory(revisionId),
      destination: resolveReviewFile(revisionDirectory(revisionId), relativePath),
    }
  }

  function completeFileUpload(revisionId, relativePath, { sha256, byteLength }) {
    const expected = fileForUpload(revisionId, relativePath)
    if (expected.file.sha256 !== sha256 || expected.file.byteLength !== byteLength) {
      throw storeError('IMPORT_REVIEW_FILE_DIGEST_MISMATCH', 'Uploaded file does not match manifest', 400)
    }
    // Covers segmented completion, legacy whole PUT and verified blob reuse.
    discardFileParts(expected.directory, expected.file)
    withDb(true, (db) => db.prepare(`
      UPDATE import_review_files SET uploaded_at = ?
      WHERE revision_id = ? AND path = ? AND uploaded_at IS NULL
    `).run(nowIso(), revisionId, relativePath))
    return uploadStatus(revisionId)
  }

  function storedRevisionFiles(revision, currentDb = null) {
    const readFiles = (db) => db.prepare(`
      SELECT * FROM import_review_files WHERE revision_id = ? ORDER BY path
    `).all(revision.id).map(fileRow)
    return currentDb ? readFiles(currentDb) : withDb(false, readFiles)
  }
  // Returns where the file rests ({ compressed, filePath }); a compressed file's
  // size is not its byteLength, so only its digest (checked by callers) counts.
  function storedRevisionFileAtRest(revision, file) {
    const atRest = file.uploadedAt
      ? reviewFileAtRest(resolveReviewFile(revisionDirectory(revision.id), file.path), file.path) : null
    if (!atRest || (!atRest.compressed && statSync(atRest.filePath).size !== file.byteLength)) {
      throw storeError('IMPORT_REVIEW_FILE_DIGEST_MISMATCH', `Stored file changed: ${file.path}`)
    }
    return atRest
  }
  function assertStoredRevisionFiles(revision, currentDb = null) {
    const files = storedRevisionFiles(revision, currentDb)
    for (const file of files) {
      const atRest = storedRevisionFileAtRest(revision, file)
      if (storedFileSha(atRest, file) !== file.sha256) {
        throw storeError('IMPORT_REVIEW_FILE_DIGEST_MISMATCH', `Stored file changed: ${file.path}`)
      }
    }
    return files
  }
  // Any write to a file, even one that puts its old mtime back, changes its ctime.
  function fileStamp({ filePath, compressed }) {
    const { dev, ino, size, mtimeNs, ctimeNs } = lstatSync(filePath, { bigint: true })
    return [filePath, compressed, dev, ino, size, mtimeNs, ctimeNs].join('\0')
  }
  // The digests of a revision's files, taken off the main thread, for a transaction that follows (checkedWrite).
  // A failure is kept: the transaction reports it where it always checked the files, after its own state checks.
  async function fileProof(revision) {
    const proof = { revisionId: revision.id, rows: null, stamps: [], error: null }
    try {
      const files = storedRevisionFiles(revision)
      proof.rows = JSON.stringify(files)
      proof.stamps = files.map(file => fileStamp(storedRevisionFileAtRest(revision, file)))
      await assertStoredRevisionFilesAsync(revision, files)
    } catch (error) { proof.error = error }
    return proof
  }
  function assertProvenFiles(proof, revision, db) {
    if (proof?.revisionId !== revision.id) throw evidenceChanged('files')
    if (proof.error) throw proof.error
    const files = storedRevisionFiles(revision, db)
    if (JSON.stringify(files) !== proof.rows
      || files.some((file, index) => fileStamp(storedRevisionFileAtRest(revision, file)) !== proof.stamps[index])) {
      throw evidenceChanged('files')
    }
    return files
  }
  async function assertStoredRevisionFilesAsync(revision, files = storedRevisionFiles(revision)) {
    for (const file of files) {
      const atRest = storedRevisionFileAtRest(revision, file)
      if (await storedReviewFileDigest(atRest, file) !== file.sha256) {
        throw storeError('IMPORT_REVIEW_FILE_DIGEST_MISMATCH', `Stored file changed: ${file.path}`)
      }
    }
    return files
  }

  function assertProjectionIdentity(projection, revision) {
    const projectedPublicProfile = projection.importProfile === 'public-paper-v1'
    const manifestPublicProfile = ['web-import-review-bundle-v2', 'web-import-review-bundle-v3']
      .includes(revision.manifest.schemaVersion)
    if (projectedPublicProfile !== manifestPublicProfile) {
      throw storeError(
        'IMPORT_REVIEW_PROJECTION_MISMATCH',
        'importProfile does not match server-derived source truth',
      )
    }
    const identities = revision.reviewKind === 'ocr'
      ? [
          [projection.paperId, revision.paperId, 'paperId'],
          [projection.sourceSetDigest, revision.sourceDigest, 'sourceSetDigest'],
          [projection.evidenceDigest, revision.candidateDigest, 'evidenceDigest'],
          [projection.reviewStructureDigest, revision.visibleStructureDigest, 'reviewStructureDigest'],
        ]
      : [
          [projection.paperId, revision.paperId, 'paperId'],
          [projection.sourceDigest, revision.sourceDigest, 'sourceDigest'],
          [projection.candidateDigest, revision.candidateDigest, 'candidateDigest'],
          [projection.visibleStructureDigest, revision.visibleStructureDigest, 'visibleStructureDigest'],
          [projection.analysisDigest || null, revision.manifest.analysisDigest || null, 'analysisDigest'],
          ...(revision.manifest.paragraphSummariesDigest
            ? [
                [projection.importProfile, revision.manifest.importProfile, 'importProfile'],
                [projection.paragraphSummariesDigest, revision.manifest.paragraphSummariesDigest, 'paragraphSummariesDigest'],
                [projection.publicSearchMetadataDigest ?? null, revision.manifest.publicSearchMetadataDigest ?? null, 'publicSearchMetadataDigest'],
              ]
            : []),
        ]
    for (const [actual, expected, label] of identities) {
      if (actual !== expected) {
        throw storeError('IMPORT_REVIEW_PROJECTION_MISMATCH', `${label} does not match server derivation`)
      }
    }
  }

  function assertSelectedMediaConfirmations(db, projection, revision) {
    for (const derivation of projection.mediaDerivations || []) {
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

  function finalizationTimer(revisionId, metrics) {
    return reviewUploadMetrics('finalize', { revisionId }, [
      'status', 'fileHash', 'projection', 'identityAndReport', 'inventory', 'transactionAndPreview',
    ], metrics)
  }

  function finalizedEvidenceBase(revision) {
    if (revision.reviewKind !== 'candidate' || !revision.manifest.expectedBaseRevisionId) return null
    const base = getRevision(revision.manifest.expectedBaseRevisionId)
    if (base?.paperId !== revision.paperId || base.reviewKind !== 'candidate'
      || !base.finalizedAt || base.state === 'uploading') return null
    return { revision: base, directory: revisionDirectory(base.id) }
  }

  // BUB-766: the published revision this one's PDFs were made from, as stored; null when it cannot be had.
  // The checks themselves read and digest its preview, so finalize does that in its own process.
  function pdfSourceRevision(revision) {
    if (revision.reviewKind !== 'candidate') return null
    const typesetFrom = behindOf(revisionDirectory(revision.id), revision.manifest)?.typesetFrom
    const source = typesetFrom && getRevision(typesetFrom.revisionId)
    if (!source?.finalizedAt || source.paperId !== revision.paperId || source.reviewKind !== 'candidate'
      || source.bundleDigest !== typesetFrom.bundleDigest) return null
    return withDb(false, db => {
      const published = db.prepare(`SELECT 1 FROM import_review_promotions
        WHERE revision_id = ? AND bundle_digest = ? AND state = 'published' LIMIT 1`).get(source.id, source.bundleDigest)
      const preview = published && storedPreviewText(db, source)
      return preview ? { directory: revisionDirectory(source.id), manifest: source.manifest, ...preview } : null
    })
  }

  function storedPreviewText(db, revision) {
    const row = db.prepare(`SELECT payload_json, payload_digest FROM import_review_product_previews
      WHERE revision_id = ? AND bundle_digest = ?`).get(revision.id, revision.bundleDigest)
    return row ? { previewJson: row.payload_json, payloadDigest: row.payload_digest } : null
  }

  // { same, later } for two finalized revisions of one paper, or null when either is no longer whole.
  function compareRevisionPrints(beforeId, afterId) {
    const [before, after] = [beforeId, afterId].map(id => {
      const revision = getRevision(id)
      const preview = revision?.finalizedAt && revision.reviewKind === 'candidate' && withDb(false, db => storedPreviewText(db, revision))
      return preview ? { directory: revisionDirectory(id), manifest: revision.manifest, ...preview } : null
    })
    if (!before || !after || before.manifest.paperId !== after.manifest.paperId) return null
    try { return compareStoredRevisions(before, after) } catch (error) {
      if (error.code !== 'PDF_FOLLOW_SOURCE_MISSING') throw error
      return null
    }
  }

  // Publication compares the two stored revisions once more, whatever finalize decided and whenever that was.
  function assertPdfsMayFollowForPublication(revisionId) {
    const revision = finalizedCandidate(revisionId)
    const directory = revisionDirectory(revisionId)
    if (!behindOf(directory, revision.manifest)) return
    const preview = withDb(false, db => storedPreviewText(db, revision))
    if (!preview) throw storeError('IMPORT_REVIEW_PRODUCT_PREVIEW_MISSING', 'The stored preview is missing')
    assertRevisionPdfsMayFollow({ source: pdfSourceRevision(revision), current: { directory, manifest: revision.manifest, ...preview } })
  }

  async function finalizeUploadedRevision(revisionId, { metrics = {} } = {}) {
    const timer = finalizationTimer(revisionId, metrics)
    const finishActivity = beginReviewActivity('finalize')
    // BUB-662: the finalize process's own peak, and what this server still holds afterwards.
    const finalizeUsage = {}
    const recordMemory = () => {
      metrics.memoryMb = { workerPeak: finalizeUsage.peakTreeRssBytes ? Math.round(finalizeUsage.peakTreeRssBytes / 1024 ** 2) : null,
        ...processMemoryMb(), caches: cacheStats() }
    }
    let release
    try {
      release = await acquireRevisionUpload(revisionDirectory(revisionId))
    } catch (error) {
      timer.finish(error)
      finishActivity()
      throw error
    }
    try {
      const status = uploadStatus(revisionId)
      if (!status.revision.voidedUpload && status.revision.state !== 'uploading' && status.revision.reviewKind === 'candidate') {
        // A replay: the checks of prepareProductPreview, off the main thread.
        timer.phase('transactionAndPreview')
        await productPreviewForRevisionAsync(revisionId, { view: 'none' })
        recordMemory()
        timer.finish()
        return status.revision
      }
      let prepared = null
      if (status.revision.state === 'uploading' && status.missingFiles.length === 0
        && projectRevision === buildImportReviewProjection) {
        timer.phase('fileHash')
        await assertStoredRevisionFilesAsync(status.revision)
        timer.phase('projection')
        // Known before the worker starts, so it can prepare the compatibility rows; confirmed again below.
        const expectedTarget = status.revision.reviewKind === 'candidate'
          ? await targetBuild.ready?.().catch(() => null) : null
        prepared = await runFinalizeWorker(revisionDirectory(revisionId), {
          ...status.revision, rendererBuildId: currentRendererBuildId(),
          evidenceBase: finalizedEvidenceBase(status.revision), pdfSource: pdfSourceRevision(status.revision),
        }, {
          onPhase: name => timer.phase(name),
          deduplicateSealedFiles,
          usage: finalizeUsage,
          targetBuildId: expectedTarget?.targetBuildId,
        })
        // The executing-server identity uses its trusted worker too; computing
        // the module graph here synchronously would block concurrent requests.
        if (prepared.contentSubject) prepared.targetBuildId = (await targetBuild.fresh()).targetBuildId
      }
      const revision = finalizeRevisionMeasured(revisionId, timer, prepared, status)
      // Logged: false on a candidate means its content was digested on this server's thread again.
      if (prepared) metrics.workerRows = prepared.usedWorkerRows
      recordMemory()
      timer.finish()
      return revision
    } catch (error) {
      recordMemory()
      timer.finish(error)
      throw error
    } finally { release(); finishActivity() }
  }

  function finalizeRevision(revisionId, { metrics = {} } = {}) {
    return finalizeRevisionWithLease(revisionId, finalizationTimer(revisionId, metrics))
  }

  function finalizeRevisionWithLease(revisionId, timer, release = null) {
    const finishActivity = beginReviewActivity('finalize')
    try {
      if (!getRevision(revisionId)) throw storeError('IMPORT_REVIEW_NOT_FOUND', 'Revision not found', 404)
      release ||= tryRevisionFinalization(revisionDirectory(revisionId))
      const revision = finalizeRevisionMeasured(revisionId, timer)
      timer.finish()
      return revision
    } catch (error) {
      timer.finish(error)
      throw error
    } finally { release?.(); finishActivity() }
  }

  function finalizeRevisionMeasured(...args) {
    return runNamed('review-finalize', () => finalizeRevisionInTurn(...args))
  }

  function finalizeRevisionInTurn(revisionId, timer, prepared = null, status = uploadStatus(revisionId)) {
    if (status.revision.voidedUpload) throw storeError('IMPORT_REVIEW_UPLOAD_VOIDED', 'Upload was voided')
    if (status.revision.state !== 'uploading') {
      // Explicit finalize/replay may prepare a pre-upgrade revision. An ordinary
      // product GET must never cold-run source validation to fill this cache.
      timer.phase('transactionAndPreview')
      if (status.revision.reviewKind === 'candidate') prepareProductPreview(revisionId)
      return status.revision
    }
    if (status.missingFiles.length > 0) {
      throw storeError('IMPORT_REVIEW_UPLOAD_INCOMPLETE', 'Revision upload is incomplete')
    }
    const directory = revisionDirectory(revisionId)
    if (!prepared) {
      timer.phase('fileHash')
      assertStoredRevisionFiles(status.revision)
      timer.phase('projection')
    }
    // BUB-662: the finalize process sends back the detail view, not the full projection.
    const projection = prepared?.detailView || (projectRevision === buildImportReviewProjection
      ? finalizeProjection(directory, status.revision, {
        evidenceBase: finalizedEvidenceBase(status.revision), pdfSource: pdfSourceRevision(status.revision) })
      : projectRevision(directory, {
        reviewKind: status.revision.reviewKind,
        requireAnalyses: status.revision.reviewKind === 'candidate',
        expectedCandidateDigest: status.revision.candidateDigest,
      }))
    const sourceDocuments = prepared ? prepared.sourceDocuments : projection.manifest?.documents
    timer.phase('identityAndReport')
    assertProjectionIdentity(projection, status.revision)
    if (status.revision.reviewKind === 'candidate'
      && projection.importProfile === 'public-paper-v1' && sourceDocuments) {
      const originalSourceDigest = nck1OcrSourceSetDigest(sourceDocuments)
      const requiresReport = withDb(false, (db) => revisionListRows(db, status.revision.paperId).some((row) => {
        if (reviewKind(parseJson(row.manifest_json, {})) !== 'ocr') return false
        const receipt = parseJson(row.approval_receipt_json)
        return receipt?.candidateReportRequired === true && receipt.sourceSetDigest === originalSourceDigest
      }))
      if (requiresReport && status.revision.manifest.schemaVersion !== 'web-import-review-bundle-v3') {
        throw storeError('IMPORT_REVIEW_OCR_CORRECTION_REPORT_INVALID', 'This Agent proofreading receipt requires a Candidate correction report')
      }
    }
    if (status.revision.manifest.schemaVersion === 'web-import-review-bundle-v3') {
      const report = projection.ocrCorrectionReport
      if (!report || report.schemaVersion !== status.revision.manifest.ocrCorrectionReportVersion
        || digestJson(report) !== status.revision.manifest.ocrCorrectionReportDigest) {
        throw storeError('IMPORT_REVIEW_OCR_CORRECTION_REPORT_INVALID', 'Candidate OCR correction report is missing or stale')
      }
      const ocrRevision = withDb(false, (db) => revisionRow(db.prepare(`
        SELECT * FROM import_review_revisions WHERE id = ? AND paper_id = ?
      `).get(report.ocrRevisionId, status.revision.paperId)))
      const receipt = ocrRevision?.approval
      if (ocrRevision?.reviewKind !== 'ocr' || !ocrRevision.finalizedAt) {
        throw storeError('IMPORT_REVIEW_OCR_CORRECTION_RECEIPT_INVALID', 'Report does not match the exact server-held OCR receipt and original sources')
      }
      validateAgentOcrCorrectionReceipt(report, receipt,
        JSON.parse(new TextDecoder().decode(prepared ? prepared.materializationBytes : projection.sourceInput.materializationBytes)))
    }
    timer.phase('inventory')
    if (projectRevision === buildImportReviewProjection) {
      if (prepared?.inventoryError) throw restoreFinalizeError(prepared.inventoryError)
      const expectedFiles = prepared?.expectedFiles || finalizeInventory(directory, status.revision, projection)
      const actualFiles = status.revision.manifest.files
        .map(({ path: filePath, mediaType, role }) => `${filePath}\0${mediaType}\0${role}`)
        .sort()
      if (JSON.stringify(expectedFiles) !== JSON.stringify(actualFiles)) {
        throw storeError(
          'IMPORT_REVIEW_FILES_INVALID',
          'Review manifest inventory does not match the exact projection files',
        )
      }
    }
    timer.phase('transactionAndPreview')
    const timestamp = nowIso()
    const rendererId = currentRendererBuildId()
    const finalizedIdentity = { ...status.revision, rendererBuildId: rendererId, state: 'awaiting_review' }
    // The worker's rows count only for the build this server is still running; otherwise compute them here.
    const written = prepared?.compatibility
    const expectedRows = { revisionId, bundleDigest: status.revision.bundleDigest, rendererBuildId: rendererId,
      targetBuildId: prepared?.targetBuildId }
    const compatibility = written && written.targetBuildId === prepared.targetBuildId && written.rendererBuildId === rendererId
      && (written.error || preparedWriteMatches(written.plan, expectedRows)) ? written : null
    if (written && !compatibility) {
      console.warn(JSON.stringify({ event: 'import-review-finalize-rows-recomputed', revisionId,
        workerTargetBuildId: written.targetBuildId, targetBuildId: prepared.targetBuildId }))
    }
    if (prepared) prepared.usedWorkerRows = Boolean(compatibility)
    const baseline = status.revision.reviewKind === 'candidate' && !compatibility
      ? (prepared?.contentSubject ? deserialize(prepared.contentSubject)
        : finalizeContentSubject(directory, finalizedIdentity, projection)) : null
    const comparison = baseline ? compareReviewSubjects({
      baseline, target: baseline, targetBuildId: prepared?.targetBuildId || targetBuild().targetBuildId,
    }) : null
    const sealedPublicationManifestDigest = (compatibility ? prepared.contentSubjectOk : baseline?.ok) && projectRevision === buildImportReviewProjection
      ? prepared?.sealedPublicationManifestDigest || sealReviewPublication(directory, finalizedIdentity, projection) : null
    withDb(true, (db) => {
      db.exec('BEGIN IMMEDIATE')
      try {
        const current = revisionRow(
          db.prepare('SELECT * FROM import_review_revisions WHERE id = ?').get(revisionId),
        )
        if (!current) throw storeError('IMPORT_REVIEW_NOT_FOUND', 'Revision not found', 404)
        assertPaperNotShipping(db, current.paperId)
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
        assertSelectedMediaConfirmations(db, projection, current)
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
        `).run(timestamp, status.revision.paperId, revisionId)
        db.prepare(`
          UPDATE import_review_revisions
          SET state = 'awaiting_review', renderer_build_id = ?, finalized_at = ?, updated_at = ?
          WHERE id = ? AND state = 'uploading'
        `).run(rendererId, timestamp, timestamp, revisionId)
        db.prepare(`
          UPDATE import_review_papers SET latest_revision_id = ?, updated_at = ?
          WHERE paper_id = ?
        `).run(revisionId, timestamp, status.revision.paperId)
        const manifest = current.manifest
        for (const issueId of manifest.resolvesIssueIds || []) {
          const result = db.prepare(`
            UPDATE import_review_issues
            SET state = 'fixed_pending_review', resolution_revision_id = ?, updated_at = ?
            WHERE id = ? AND paper_id = ? AND state = 'open'
          `).run(revisionId, timestamp, issueId, status.revision.paperId)
          if (result.changes === 0) {
            throw storeError(
              'IMPORT_REVIEW_ISSUE_RESOLUTION_INVALID',
              `Issue cannot be marked fixed: ${issueId}`,
            )
          }
        }
        if (current.reviewKind === 'candidate') {
          if (prepared?.previewError) throw restoreFinalizeError(prepared.previewError)
          saveProductPreview(db, current, rendererId, prepared?.preview || productPreviewRow(current, projection),
            sealedPublicationManifestDigest)
          if (compatibility) appendPreparedReviewCompatibility(db, () => {
            if (compatibility.error) throw restoreFinalizeError(compatibility.error)
            return compatibility.plan
          })
          else appendReviewCompatibility(db, finalizedIdentity, baseline, comparison)
        }
        db.exec('COMMIT')
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      }
    })
    // Opening the paper, or adding an issue, right after finalize reads this instead of rebuilding it.
    if (prepared) detailViewCache.set(taskCacheKey(status.revision, DETAIL_TASK), projection, prepared.detailPacketBytes)
    else projectionCache.set(revisionId, projection)
    return getRevision(revisionId)
  }

  function listAwaitingCandidateRevisions() {
    return withDb(false, db => {
      const latest = new Map()
      for (const row of db.prepare(`SELECT r.id, r.paper_id, r.bundle_digest, r.updated_at,
          json_extract(r.manifest_json, '$.paperName') AS paper_name
        FROM import_review_revisions r
        WHERE r.state = 'awaiting_review'
          AND json_extract(r.manifest_json, '$.schemaVersion') != 'web-import-ocr-review-bundle-v1'
        ORDER BY r.revision_number DESC`).all()) {
        if (!latest.has(row.paper_id)) {
          latest.set(row.paper_id, { id: row.id, paperId: row.paper_id, bundleDigest: row.bundle_digest,
            paperName: row.paper_name, updatedAt: row.updated_at })
        }
      }
      return [...latest.values()]
    })
  }

  function paperListMetadata(db, row, manifest) {
    const cacheKey = `${row.latest_revision_id}:${row.bundle_digest}:${row.preview_digest}`
    const cached = paperListMetadataCache.get(row.paper_id)
    if (cached?.key === cacheKey) return cached.value

    let provenance = null
    let sourceType
    const config = Array.isArray(manifest.files) && manifest.files.find(file => file?.path === 'config.json')
    if (row.bundle_digest && config?.byteLength <= 256 * 1024) {
      try {
        const filePath = resolveReviewFile(revisionDirectory(row.latest_revision_id), config.path)
        if (statSync(filePath).size === config.byteLength) {
          const bytes = readFileSync(filePath)
          if (`sha256:${createHash('sha256').update(bytes).digest('hex')}` === config.sha256) {
            const verifiedConfig = parseJson(bytes.toString('utf8'))
            if (verifiedConfig && typeof verifiedConfig === 'object' && !Array.isArray(verifiedConfig)) {
              provenance = verifiedConfig.provenance
              sourceType = provenance?.sourceType || configuredSourceType(verifiedConfig, row.paper_id)
            }
          }
        }
      } catch {
        // Older or unavailable metadata is optional for this list.
      }
    }
    let sidecars = null
    let cacheable = true
    if (row.preview_digest) {
      try {
        const preview = db.prepare(`SELECT payload_json FROM import_review_product_previews
          WHERE revision_id = ? AND bundle_digest = ? AND renderer_build_id = ?`)
          .get(row.latest_revision_id, row.bundle_digest, row.renderer_build_id)
        sidecars = parseJson(preview?.payload_json)?.analysisSidecars
      } catch {
        cacheable = false
      }
    }
    const year = Number(provenance?.year)
    // provenance.source is an import note, not a region; never list it as one.
    const region = displayPaperRegion(provenance?.region)
    const value = {
      year: Number.isInteger(year) && year >= 1900 && year <= 9999 ? year : 'unknown',
      region: region || 'unknown',
      sourceType: sourceType === '真题' ? '真题' : ['模拟题', '模拟'].includes(sourceType) ? '模拟' : 'unknown',
      analysisCoverage: Object.fromEntries(Object.entries(LIST_ANALYSIS_FILES).map(([section, file]) => [
        section, sidecars && typeof sidecars === 'object' && !Array.isArray(sidecars)
          ? (sidecars[file] ? 'yes' : 'no') : 'unknown',
      ])),
    }
    if (cacheable) paperListMetadataCache.set(row.paper_id, { key: cacheKey, value })
    return value
  }

  function listPapers({ includeMetadata = false } = {}) {
    let target
    let unavailable
    try { target = targetBuild() } catch (error) {
      unavailable = error.code === 'REVIEW_TARGET_IDENTITY_PENDING'
        ? { result: 'pending', reasonCode: 'TARGET_IDENTITY_PENDING', pending: true }
        : { result: 'unknown', reasonCode: error.code === 'REVIEW_TARGET_IDENTITY_UNAVAILABLE'
          ? 'TARGET_IDENTITY_UNAVAILABLE' : 'TARGET_IDENTITY_INVALID', pending: false }
    }
    return withDb(false, (db) => {
      const rows = readPreviewCells(previews => db.prepare(`
      SELECT p.paper_id, p.paper_name, p.latest_revision_id, p.updated_at,
             r.revision_number, COALESCE(r.state, CASE WHEN EXISTS (
               SELECT 1 FROM import_review_revisions u WHERE u.paper_id = p.paper_id AND u.state = 'uploading'
             ) THEN 'uploading' ELSE 'voided' END) AS state, r.bundle_digest, r.manifest_json,
             r.approval_receipt_json, r.renderer_build_id, v.sealed_publication_manifest_digest,
             ${includeMetadata ? `v.payload_digest AS preview_digest,
             (SELECT pr.failure_code FROM import_review_promotions pr
              WHERE pr.paper_id = p.paper_id
              ORDER BY pr.requested_at DESC, pr.rowid DESC LIMIT 1) AS promotion_failure_code,
             EXISTS (SELECT 1 FROM import_review_promotions pr
              WHERE pr.paper_id = p.paper_id AND pr.state = 'published'
                AND pr.revision_id <> p.latest_revision_id) AS has_earlier_publication,` : ''}
             (SELECT pr.state FROM import_review_promotions pr
              WHERE pr.paper_id = p.paper_id
              ORDER BY pr.requested_at DESC, pr.rowid DESC LIMIT 1) AS promotion_state,
             (SELECT pr.approval_id FROM import_review_promotions pr
              WHERE pr.paper_id = p.paper_id
              ORDER BY pr.requested_at DESC, pr.rowid DESC LIMIT 1) AS promotion_approval_id,
             (SELECT COUNT(*) FROM import_review_issues i
              WHERE i.paper_id = p.paper_id AND i.state IN ('open', 'fixed_pending_review')) AS unresolved_count
      FROM import_review_papers p
      LEFT JOIN import_review_revisions r ON r.id = p.latest_revision_id
      LEFT JOIN ${previews} ON v.revision_id = r.id
      ORDER BY
        CASE r.state WHEN 'changes_requested' THEN 0 WHEN 'awaiting_review' THEN 1 WHEN 'approved' THEN 2 ELSE 3 END,
        p.updated_at DESC
    `).all())
      const compatibilities = target ? getLatestReviewCompatibilities(db, rows.map(row => ({
        id: row.latest_revision_id, bundleDigest: row.bundle_digest, rendererBuildId: row.renderer_build_id,
      })), target) : new Map()
      return rows.map((row) => {
      const manifest = parseJson(row.manifest_json, {})
      const kind = reviewKind(manifest)
      const rawCompatibility = kind === 'ocr' ? { result: 'unknown', reasonCode: 'OCR_NOT_APPLICABLE', pending: false }
        : target ? { ...compatibilities.get(row.latest_revision_id),
          result: compatibilities.get(row.latest_revision_id).pending ? 'pending' : compatibilities.get(row.latest_revision_id).result,
          targetBuildId: target.targetBuildId, comparatorVersion: REVIEW_COMPARATOR_VERSION }
          : unavailable
      const compatibility = row.sealed_publication_manifest_digest != null
        ? compatibilityFor(db, { id: row.latest_revision_id, rendererBuildId: row.renderer_build_id, reviewKind: kind, manifest }, null, true)
        : eligibility({ rendererBuildId: row.renderer_build_id, reviewKind: kind, manifest },
        kind === 'ocr' ? rawCompatibility : enforceRetainedReviewDifference(db, row.latest_revision_id,
          retainedReviewDifference(db, row.latest_revision_id), rawCompatibility, target))
      const promotionState = parseJson(row.approval_receipt_json)?.approvalId === row.promotion_approval_id
        ? row.promotion_state : null
      return {
        paperId: row.paper_id,
        paperName: row.paper_name,
        latestRevisionId: row.latest_revision_id,
        revisionNumber: row.revision_number,
        state: row.state,
        reviewKind: kind,
        bundleDigest: row.bundle_digest,
        hasTeachingAnalyses: Boolean(manifest.analysisDigest),
        hasMediaCandidates: Array.isArray(manifest.files)
          && manifest.files.some(file => file?.role === 'content_media_candidate'),
        rendererBuildId: row.renderer_build_id,
        compatibility,
        rendererStale: kind === 'candidate' && !compatibility.eligible,
        promotionState,
        unresolvedCount: Number(row.unresolved_count || 0),
        updatedAt: row.updated_at,
        ...(includeMetadata ? {
          ...paperListMetadata(db, row, manifest),
          hasEarlierPublication: Boolean(row.has_earlier_publication),
          ...(promotionState === 'failed'
            ? { promotionFailureCode: row.promotion_failure_code } : {}),
        } : {}),
      }
      })
    })
  }

  // B8: the same list, built in the list worker so the owner Review page never
  // blocks the event loop students share. The target identity is read here,
  // exactly as listPapers would, and handed to the worker.
  async function listPapersAsync({ includeMetadata = false } = {}) {
    // The worker opens with initializeSchema: false; build the schema here
    // first, as withDb would, in case the list is the first request after a
    // deferred initialization.
    initializeWhenAvailable()
    let target
    try { target = { value: targetBuild() } } catch (error) {
      target = { error: { message: error.message, code: error.code, reasonCode: error.reasonCode } }
    }
    return runReviewListWorker({
      store: { dbPath, filesRoot, rendererBuildId: currentRendererBuildId(), busyTimeoutMs }, target, includeMetadata,
    })
  }

  function linkDiscussionThread(paperId, { threadId, expectedThreadId } = {}) {
    const validThread = value => /^T-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value || '')
    if (!validThread(threadId) || (expectedThreadId !== null && !validThread(expectedThreadId))) {
      throw storeError('IMPORT_REVIEW_THREAD_INVALID', 'Exact new and previous Amp thread ids required (null for unbound)', 400)
    }
    return withDb(true, db => {
      const result = db.prepare(`UPDATE import_review_papers SET discussion_thread_id = ?
        WHERE paper_id = ? AND (discussion_thread_id IS ? OR discussion_thread_id = ?)`)
        .run(threadId, paperId, expectedThreadId, threadId)
      if (result.changes !== 1) {
        throw storeError('IMPORT_REVIEW_THREAD_CONFLICT', 'Paper missing or discussion thread changed; reconcile before linking')
      }
      return { paperId, discussionThreadId: threadId }
    })
  }

  function paperDetail(paperId, { includeProjection = true, cachedProjectionOnly = false, projectionView = null } = {}) {
    const paper = withDb(false, (db) => db.prepare(`
      SELECT * FROM import_review_papers WHERE paper_id = ?
    `).get(paperId))
    if (!paper) throw storeError('IMPORT_REVIEW_NOT_FOUND', 'Paper not found', 404)
    const revisions = withDb(false, db => lightRevisions(db, paperId))
    const issues = withDb(false, (db) => db.prepare(`
      SELECT * FROM import_review_issues WHERE paper_id = ? ORDER BY created_at DESC
    `).all(paperId).map(issueRow))
    const issueMessages = withDb(false, (db) => db.prepare(`
      SELECT m.*
      FROM import_review_issue_messages m
      JOIN import_review_issues i ON i.id = m.issue_id
      WHERE i.paper_id = ?
      ORDER BY m.created_at
    `).all(paperId).map(issueMessageRow))
    const mediaConfirmations = withDb(false, (db) => db.prepare(`
      SELECT receipt_json
      FROM import_review_media_confirmations
      WHERE paper_id = ?
      ORDER BY confirmed_at DESC
    `).all(paperId).map((row) => parseJson(row.receipt_json)))
    const latest = revisions.find((revision) => revision.id === paper.latest_revision_id) || null
    const files = latest
      ? withDb(false, (db) => db.prepare(`
          SELECT * FROM import_review_files WHERE revision_id = ? ORDER BY path
        `).all(latest.id).map(fileRow))
      : []
    const compatibility = latest ? withDb(false, db => compatibilityFor(db, latest, null, true)) : null
    const latestProjection = includeProjection && latest && latest.state !== 'uploading'
      && (latest.reviewKind === 'ocr' || compatibility.result === 'equal')
      ? (projectionView?.revisionId === latest.id ? projectionView.projection
        : cachedProjectionOnly ? projectionCache.get(latest.id) || cachedDetailView(latest) || null
          : projectionOrCachedView(latest.id))
      : null
    // The one confirmation the page may compare with, whole. A status answer keeps the marked light one.
    const historical = revisions.find(revision => revision.id === latestProjection?.ocrCorrectionReport?.ocrRevisionId)
    const historicalOcrReport = (historical && !cachedProjectionOnly
      ? getRevision(historical.id) : historical)?.approval?.correctionReport || null
    const visibleStructure = latestProjection?.consumption?.visibleStructure || []
    const sourceVisuals = latestProjection?.sourceVisuals || []
    const mediaDerivations = (latestProjection?.mediaDerivations || []).map(
      ({ source, candidate, ...derivation }) => ({
        ...derivation,
        source: { ...source, encodedBytes: undefined },
        ...(candidate
          ? { candidate: { ...candidate, encodedBytes: undefined } }
          : {}),
      }),
    )
    const rendererStale = Boolean(
      latest?.reviewKind === 'candidate'
      && !compatibility?.eligible,
    )
    return {
      paperId: paper.paper_id,
      paperName: paper.paper_name,
      discussionThreadId: paper.discussion_thread_id || null,
      latestRevisionId: paper.latest_revision_id,
      latest,
      revisions,
      issues,
      issueMessages,
      files,
      visibleStructure,
      sourceVisuals,
      sourceProvenance: latestProjection?.sourceProvenance || null,
      mediaDerivations,
      listeningReview: latestProjection?.listeningReview || null,
      mediaConfirmations,
      ocrReview: latestProjection?.ocrReview || null,
      ocrCorrectionReport: latestProjection?.ocrCorrectionReport || null,
      historicalOcrReport,
      ocrCorrectionReportBinding: latestProjection?.ocrCorrectionReport ? {
        historical: {
          revisionId: latestProjection.ocrCorrectionReport.ocrRevisionId,
          confirmationId: latestProjection.ocrCorrectionReport.ocrConfirmationId,
          sourceSetDigest: latestProjection.ocrCorrectionReport.originalSourceSetDigest,
          evidenceDigest: latestProjection.ocrCorrectionReport.ocrEvidenceDigest,
        },
        current: {
          revisionId: latest.id,
          sourceDigest: latest.sourceDigest,
          candidateDigest: latest.candidateDigest,
          bundleDigest: latest.bundleDigest,
        },
      } : null,
      promotion: latestPromotion(paperId),
      rendererStale,
      compatibility,
      unresolvedCount: issues.filter((issue) => UNRESOLVED_ISSUE_STATES.has(issue.state)).length,
      updatedAt: paper.updated_at,
    }
  }

  function projectStoredRevision(revision, options) {
    const directory = revisionDirectory(revision.id)
    return projectRevision === buildImportReviewProjection && revision.reviewKind === 'candidate'
      ? buildNck1SealedReviewProjection(directory, revision, options)
      : projectRevision(directory, options)
  }

  function projectionForRevision(revisionId) {
    const revision = getRevision(revisionId)
    if (!revision?.finalizedAt) {
      throw storeError('IMPORT_REVIEW_NOT_FOUND', 'Finalized revision not found', 404)
    }
    if (revision.reviewKind === 'candidate') withDb(false, db => assertReviewCompatible(db, revision))
    assertStoredRevisionFiles(revision)
    if (!projectionCache.has(revisionId)) {
      const projection = projectStoredRevision(
        revision,
        { reviewKind: revision.reviewKind, requireAnalyses: false, expectedCandidateDigest: revision.candidateDigest },
      )
      assertProjectionIdentity(projection, revision)
      projectionCache.set(revisionId, projection)
    }
    return { revision, projection: projectionCache.get(revisionId) }
  }

  const DETAIL_TASK = Object.freeze({ kind: 'detail' })
  const taskCacheKey = (revision, task) => `${revision.id}\0${revision.bundleDigest}\0${revisionTaskKey(task)}`

  function cachedDetailView(revision) {
    return revision ? detailViewCache.get(taskCacheKey(revision, DETAIL_TASK)) || null : null
  }

  // Sync detail callers (issue create/update/message responses) reuse a view
  // the detail route already built, under the same gates projectionForRevision
  // applies, instead of a cold in-process build of the full projection.
  function projectionOrCachedView(revisionId) {
    if (!projectionCache.has(revisionId)) {
      const revision = getRevision(revisionId)
      const view = revision?.finalizedAt ? cachedDetailView(revision) : null
      if (view) {
        if (revision.reviewKind === 'candidate') withDb(false, db => assertReviewCompatible(db, revision))
        assertStoredRevisionFiles(revision)
        return view
      }
    }
    return projectionForRevision(revisionId).projection
  }

  // BUB-553: revisionTask's gates (finalized, compatible, stored file hashes)
  // for a caller that builds the projection in a process of its own (the PDF
  // upgrade-pack child), with the identity check for what that process returns.
  async function revisionTaskSource(revisionId) {
    const revision = getRevision(revisionId)
    if (!revision?.finalizedAt) {
      throw storeError('IMPORT_REVIEW_NOT_FOUND', 'Finalized revision not found', 404)
    }
    if (revision.reviewKind === 'candidate') await compatibleOffThread(revision)
    await assertStoredRevisionFilesAsync(revision)
    return { revision, directory: revisionDirectory(revisionId), assertIdentity: identity => assertProjectionIdentity(identity, revision) }
  }

  // Async, worker-backed twin of projectionForRevision for the Review routes.
  // Same gates (finalized, compatible, stored file hashes, identity) but the
  // hashes are streamed and the projection is built and used off the event
  // loop; only the task's result (reviewRevisionTasks.mjs) comes back.
  // Returns { revision, projection: identity + result, taskError }: callers
  // check the Candidate requirement before surfacing taskError, as before.
  async function revisionTask(revisionId, task) {
    const revision = getRevision(revisionId)
    if (!revision?.finalizedAt) {
      throw storeError('IMPORT_REVIEW_NOT_FOUND', 'Finalized revision not found', 404)
    }
    if (revision.reviewKind === 'candidate') await compatibleOffThread(revision)
    await assertStoredRevisionFilesAsync(revision)
    const directory = revisionDirectory(revisionId)
    const inProcess = projection => {
      const { result, error } = runRevisionTask(projection, task, directory)
      return { revision, projection: result, taskError: error ? restoreFinalizeError(error) : null }
    }
    const cachedProjection = projectionCache.get(revisionId)
    if (cachedProjection) return inProcess(cachedProjection)
    const key = taskCacheKey(revision, task)
    const cacheable = cacheableRevisionTask(task)
    const resultCache = task.kind === 'detail' ? detailViewCache : partsCache
    const cached = cacheable ? resultCache.get(key) : null
    if (cached) return { revision, projection: cached, taskError: null }
    // Injected test projectors run in-process, as before.
    if (projectRevision !== buildImportReviewProjection) return inProcess(projectionForRevision(revisionId).projection)
    let pending = cacheable ? detailViewsInFlight.get(key) : null
    if (!pending) {
      pending = runReviewDetailWorker(directory, revision, task)
        .then(({ result, error, packetBytes }) => {
          assertProjectionIdentity(result, revision)
          if (cacheable && !error) resultCache.set(key, result, packetBytes)
          return { result, error }
        })
      if (cacheable) {
        pending = pending.finally(() => detailViewsInFlight.delete(key))
        detailViewsInFlight.set(key, pending)
      }
    }
    const { result, error } = await pending
    return { revision, projection: result, taskError: error ? restoreFinalizeError(error) : null }
  }

  async function detailViewForRevision(revisionId) {
    const { revision, projection, taskError } = await revisionTask(revisionId, DETAIL_TASK)
    if (taskError) throw taskError
    return { revision, projection }
  }

  async function paperDetailAsync(paperId) {
    const summary = paperDetail(paperId, { includeProjection: false })
    const latest = summary.latest
    if (!latest || latest.state === 'uploading'
      || (latest.reviewKind !== 'ocr' && summary.compatibility?.result !== 'equal')) return summary
    const { projection } = await detailViewForRevision(latest.id)
    return paperDetail(paperId, { projectionView: { revisionId: latest.id, projection } })
  }

  function productPreviewRow(revision, projection) {
    const json = JSON.stringify(buildProductPreviewPayload(revision, projection))
    return { json, payloadDigest: digestJson(JSON.parse(json)) }
  }

  function saveProductPreview(db, revision, rendererId, { json, payloadDigest }, sealedPublicationManifestDigest = null) {
    // Small derived Screen data only: no original documents, MP3/PDF bytes,
    // source rasters or new approval authority. Keep it in the same DB snapshot.
    db.prepare(`INSERT INTO import_review_product_previews
      (revision_id, bundle_digest, renderer_build_id, payload_digest, payload_json, sealed_publication_manifest_digest)
      VALUES (?, ?, ?, ?, ?, ?)`).run(revision.id, revision.bundleDigest, rendererId,
      payloadDigest, json, sealedPublicationManifestDigest)
  }

  function sealedPublicationCommitmentForRevision(revisionId) {
    return withDb(false, db => {
      const cells = previewCells(db, revisionId)
      return cells?.sealed == null ? null : { commitment: cells.sealed, previewDigest: cells.payloadDigest }
    })
  }

  function prepareProductPreview(revisionId) {
    const revision = getRevision(revisionId)
    if (!revision?.finalizedAt || revision.reviewKind !== 'candidate') {
      throw storeError('IMPORT_REVIEW_CANDIDATE_REQUIRED', 'A finalized Candidate is required')
    }
    // GET/prepare never manufactures historical evidence with current code.
    productPreviewForRevision(revisionId)
  }

  // Agent reads the digest-bound preview and only the requested bundle JSON.
  const agentRevisionIdsForGroup = groupId => reviewEvidence.revisionIdsForGroup(groupId)

  async function agentPreview(revisionId, options) {
    const revision = finalizedCandidate(revisionId)
    const { view } = await withCheckedEvidence(revision, options, (db, evidence) => checkedPreview(db, revision, evidence))
    return { revision, view }
  }

  async function agentPaperAssetForRevision(revisionId) {
    const { revision, view } = await agentPreview(revisionId, { view: 'agentAsset' })
    const configFile = revision.manifest.files.find(file => file.role === 'config')
    const config = configFile
      ? JSON.parse(readFileSync(verifiedFileForRead(revisionId, configFile.path).filePath, 'utf8')) : null
    const readJsonRole = (role, basename) => {
      const entry = revision.manifest.files.find(file =>
        file.role === role && (!basename || path.posix.basename(file.path) === basename))
      return entry ? JSON.parse(readFileSync(verifiedFileForRead(revisionId, entry.path).filePath, 'utf8')) : null
    }
    return {
      paperAsset: view.paperAsset,
      meta: config?.provenance,
      media: view.media,
      passageJoins: view.passageJoins,
      readMaterialization: () => readJsonRole('materialization'),
      readAnswerOcr: () => readJsonRole('ocr_source_evidence', 'nck1-ocr-source-evidence-v1.json'),
    }
  }

  async function agentMediaForRevision(revisionId, mediaId) {
    const { view: { encoded } } = await agentPreview(revisionId, { view: 'agentMedia', mediaId })
    return encoded === null ? null : Buffer.from(encoded, 'base64')
  }

  function finalizedCandidate(revisionId) {
    const revision = getRevision(revisionId)
    if (!revision?.finalizedAt || revision.reviewKind !== 'candidate') {
      throw storeError('IMPORT_REVIEW_CANDIDATE_REQUIRED', 'A finalized Candidate is required')
    }
    return revision
  }

  function storedProductPreviewForRevision(revisionId) {
    const revision = finalizedCandidate(revisionId)
    return { revision, preview: withDb(false, db => checkedStoredPreview(db, revision)).preview }
  }

  function productPreviewForRevision(revisionId) {
    const { revision, preview } = storedProductPreviewForRevision(revisionId)
    assertStoredRevisionFiles(revision)
    return { revision, preview, compatibility: withDb(false, db => compatibilityFor(db, revision)) }
  }

  // The request-path twin: the same checks, hashing the revision's files (65 MB
  // median, 160 MB at most in production) without holding the event loop.
  async function productPreviewForRevisionAsync(revisionId, { view = 'full' } = {}) {
    const revision = finalizedCandidate(revisionId)
    // The preview first and on its own, as ever: a missing one is reported before the files are read.
    const stored = await withCheckedEvidence(revision, { view }, (db, evidence) => checkedPreview(db, revision, evidence))
    const preview = view === 'full' ? JSON.parse(stored.view.json) : null
    await assertStoredRevisionFilesAsync(revision)
    const compatibility = await withCheckedEvidence(revision, { subject: true },
      (db, evidence) => compatibilityFor(db, revision, null, false, checkedEvidence(evidence)))
    return { revision, preview, compatibility }
  }

  function originalReviewEvidenceForRevision(revisionId) {
    const { revision, preview } = productPreviewForRevision(revisionId)
    const baseline = withDb(false, db => storedSubject(db, revisionId))
    if (!baseline || baseline.subject.bundleDigest !== revision.bundleDigest
      || baseline.subject.sourceRendererBuildId !== revision.rendererBuildId
      || baseline.row.consumer_digest !== digestJson(preview)) {
      throw storeError('BASELINE_UNTRUSTED', 'Original subject and stored preview disagree')
    }
    return { revision, preview, subject: baseline.subject }
  }

  function finalizedRevisionFile(revisionId, relativePath) {
    const revision = getRevision(revisionId)
    const file = Array.isArray(revision?.manifest?.files)
      ? revision.manifest.files.find(file => file?.path === relativePath)
      : undefined
    if (!revision?.finalizedAt || !file) {
      throw storeError('IMPORT_REVIEW_NOT_FOUND', 'Finalized revision file not found', 404)
    }
    const atRest = reviewFileAtRest(resolveReviewFile(revisionDirectory(revisionId), relativePath), relativePath)
    return { revision, file, atRest }
  }
  const changedRevisionFile = () =>
    storeError('IMPORT_REVIEW_FILE_DIGEST_MISMATCH', 'Revision file is missing or changed')

  // BUB-584: how a request serves or checks a revision file (verifiedReviewFile.mjs).
  // The caller must close() the result unless it streams it.
  async function openVerifiedFile(revisionId, relativePath, { signal, keepBytes } = {}) {
    const { revision, file, atRest } = finalizedRevisionFile(revisionId, relativePath)
    return { revision, file, ...await openVerifiedReviewFile({ atRest, file, changed: changedRevisionFile, signal, keepBytes }) }
  }
  async function readVerifiedFile(revisionId, relativePath) {
    const { revision, file, bytes, close } = await openVerifiedFile(revisionId, relativePath, { keepBytes: true })
    await close()
    return { revision, file, bytes: bytes() }
  }

  // Synchronous: small JSON files and the publication process only. A request
  // that serves a file or checks a large one uses openVerifiedFile.
  function verifiedFileForRead(revisionId, relativePath) {
    const { revision, file, atRest } = finalizedRevisionFile(revisionId, relativePath)
    if (atRest?.compressed) {
      // Storage rule S4: hand out the original bytes; there is no whole file to stream.
      const bytes = gunzipReviewFile(readFileSync(atRest.filePath), file.byteLength)
      if (bytes.byteLength !== file.byteLength || sha256(bytes) !== file.sha256) {
        throw changedRevisionFile()
      }
      return { revision, file, filePath: null, readBytes: () => bytes }
    }
    const filePath = atRest?.filePath
    if (!filePath || statSync(filePath).size !== file.byteLength || sha256File(filePath) !== file.sha256) {
      throw changedRevisionFile()
    }
    return { revision, file, filePath, readBytes: () => readFileSync(filePath) }
  }

  function normalizeRect(rect) {
    if (rect == null) return null
    const result = {}
    for (const key of ['x', 'y', 'width', 'height']) {
      const value = Number(rect[key])
      if (!Number.isFinite(value) || value < 0 || value > 1) {
        throw storeError('IMPORT_REVIEW_RECT_INVALID', 'Issue rectangle must be normalized', 400)
      }
      result[key] = value
    }
    if (result.width <= 0 || result.height <= 0 || result.x + result.width > 1 || result.y + result.height > 1) {
      throw storeError('IMPORT_REVIEW_RECT_INVALID', 'Issue rectangle is outside the surface', 400)
    }
    return result
  }

  function createIssue(paperId, input, actor) {
    createIssueRecord(paperId, input, actor)
    return paperDetail(paperId)
  }

  // BUB-492: the routes answer with the worker-built detail; the sync detail above can rebuild the whole
  // projection on the main thread (5.6 s on prod for one issue PATCH). Issues, revisions and their states are
  // read from the database after the write, so the answer always carries this change.
  // The write above already committed: a busy, slow or failed detail worker must not turn it into an error the
  // client retries (createIssue and messages have no idempotency key, so a retry would write twice). After
  // DETAIL_AFTER_WRITE_WAIT_MS, or on a worker failure, answer with the database rows and only an already-built
  // view (no projection is built on the main thread); the worker job still finishes and fills the cache.
  async function detailAfterWrite(paperId) {
    let timer
    const fallback = new Promise(resolve => { timer = setTimeout(resolve, detailAfterWriteWaitMs, null) })
    try {
      const pending = paperDetailAsync(paperId)
      const detail = await Promise.race([pending.catch(error => {
        if (error?.status && error.status < 500 && error.code !== 'IMPORT_REVIEW_DETAIL_BUSY') throw error
        return null
      }), fallback])
      if (detail) return detail
      pending.catch(() => {}) // finishes in the background and fills the view cache
      return { ...paperDetail(paperId, { cachedProjectionOnly: true }), detailPending: true }
    } finally { clearTimeout(timer) }
  }

  async function createIssueAsync(paperId, input, actor) {
    createIssueRecord(paperId, input, actor)
    return detailAfterWrite(paperId)
  }

  function createIssueRecord(paperId, input, actor) {
    const revisionId = requiredString(input?.revisionId, 'revisionId', 100)
    const surface = requiredString(input.surface, 'surface', 30)
    if (!SURFACES.has(surface)) {
      throw storeError('IMPORT_REVIEW_SURFACE_INVALID', 'Issue surface is invalid', 400)
    }
    const edition = optionalString(input.edition, 30)
    if (edition && (surface !== 'pdf' || ![...PAPER_PDF_EDITIONS, 'friendly8', 'friendly10'].includes(edition))) {
      throw storeError(
        'IMPORT_REVIEW_EDITION_INVALID',
        'edition is only valid for a supported PDF product',
        400,
      )
    }
    const groupId = optionalString(input.groupId, 200)
    const questionId = optionalString(input.questionId, 200)
    const blockId = optionalString(input.blockId, 200)
    const mediaId = optionalString(input.mediaId, 200)
    const contentNodeId = optionalString(input.contentNodeId, 200)
    const pageNumber = input.pageNumber == null || input.pageNumber === ''
      ? null
      : Number(input.pageNumber)
    if (pageNumber !== null && (!Number.isInteger(pageNumber) || pageNumber < 1 || pageNumber > 1000)) {
      throw storeError('IMPORT_REVIEW_PAGE_INVALID', 'Issue page is invalid', 400)
    }
    if (
      surface !== 'paper'
      && !groupId
      && !questionId
      && !blockId
      && !mediaId
      && !contentNodeId
      && pageNumber === null
    ) {
      throw storeError('IMPORT_REVIEW_TARGET_REQUIRED', 'Issue needs a semantic target or page', 400)
    }
    const rect = normalizeRect(input.rect)
    const message = requiredString(input.message, 'message', 4000)
    const publicationDigest = optionalString(input.publicationDigest, 80)
    const timestamp = nowIso()
    const id = `issue-${randomUUID()}`
    withDb(true, (db) => {
      db.exec('BEGIN IMMEDIATE')
      try {
        const current = db.prepare(`
          SELECT p.latest_revision_id, r.state, r.manifest_json, r.bundle_digest
          FROM import_review_papers p
          LEFT JOIN import_review_revisions r ON r.id = p.latest_revision_id
          WHERE p.paper_id = ?
        `).get(paperId)
        if (!current) throw storeError('IMPORT_REVIEW_NOT_FOUND', 'Paper not found', 404)
        assertPaperNotShipping(db, paperId)
        const publication = publicationDigest ? publicationForFeedback(db, paperId, input) : null
        if (publication && publication.revisionId !== revisionId) {
          throw storeError('IMPORT_REVIEW_STALE_REVISION', 'Feedback differs from the viewed publication')
        }
        if (!publication && (current.latest_revision_id !== revisionId || current.state === 'uploading')) {
          throw storeError(
            'IMPORT_REVIEW_STALE_REVISION',
            'Issues must target the latest finalized revision',
          )
        }
        if (surface === 'paper' && (publication || input.bundleDigest !== current.bundle_digest)) {
          throw storeError('IMPORT_REVIEW_STALE_REVISION', '退回的试卷版本已变化，请刷新后核对。')
        }
        if (!publication && reviewKind(parseJson(current.manifest_json, {})) !== 'candidate') {
          throw storeError(
            'IMPORT_REVIEW_CANDIDATE_REQUIRED',
            'OCR review uses exact observation confirmation instead of Candidate issues',
          )
        }
        db.prepare(`
          INSERT INTO import_review_issues (
            id, paper_id, revision_id, surface, edition, group_id, question_id, block_id,
            media_id, content_node_id, page_number, rect_json, message, state,
            created_by, created_at, updated_at, publication_digest
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, ?, ?)
        `).run(
          id,
          paperId,
          revisionId,
          surface,
          edition,
          groupId,
          questionId,
          blockId,
          mediaId,
          contentNodeId,
          pageNumber,
          rect ? JSON.stringify(rect) : null,
          message,
          actor,
          timestamp,
          timestamp,
          publicationDigest,
        )
        // Published evidence and its approval remain immutable. An open issue
        // blocks later approval/promotion but never withdraws the public paper.
        const wasPublished = db.prepare(`SELECT 1 FROM import_review_promotions
          WHERE revision_id = ? AND state = 'published' LIMIT 1`).get(revisionId)
        if (!wasPublished) db.prepare(`
          UPDATE import_review_revisions
          SET state = 'changes_requested', approval_receipt_json = NULL, updated_at = ?
          WHERE id = ?
        `).run(timestamp, revisionId)
        db.prepare(`UPDATE import_review_papers SET updated_at = ? WHERE paper_id = ?`)
          .run(timestamp, paperId)
        db.exec('COMMIT')
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      }
    })
  }

  function publicationForFeedback(db, paperId, input) {
    if (!SHA256.test(input?.publicationDigest || '')
      || !Number.isSafeInteger(input.sourceAssetVersion) || input.sourceAssetVersion < 1) {
      throw storeError('IMPORT_REVIEW_PUBLICATION_INVALID', 'Exact publication identity is required', 400)
    }
    const rows = db.prepare(`SELECT * FROM import_review_promotions
      WHERE paper_id = ? AND canonical_publication_digest = ? AND asset_version = ? AND state = 'published'`)
      .all(paperId, input.publicationDigest, input.sourceAssetVersion)
    if (rows.length !== 1) throw storeError('IMPORT_REVIEW_NOT_FOUND', 'Exact published Review version not found', 404)
    const publication = promotionRow(db, rows[0])
    return { revisionId: publication.revisionId, bundleDigest: publication.bundleDigest,
      publicationDigest: publication.canonicalPublicationDigest, sourceAssetVersion: publication.assetVersion }
  }

  function publishedReview(paperId, input) {
    return withDb(false, db => publicationForFeedback(db, paperId, input))
  }

  function productReviewSummary(paperId, publication = null) {
    return withDb(false, db => {
      db.exec('BEGIN')
      try {
        const paper = db.prepare(`SELECT p.discussion_thread_id, r.id AS latestId
          FROM import_review_papers p LEFT JOIN import_review_revisions r
            ON r.id = p.latest_revision_id AND r.paper_id = p.paper_id
          WHERE p.paper_id = ?`).get(paperId)
        if (!paper) throw storeError('IMPORT_REVIEW_NOT_FOUND', 'Paper not found', 404)
        return { paperId, latest: paper.latestId ? { id: paper.latestId } : null,
          discussionThreadId: paper.discussion_thread_id || null,
          published: publication ? publicationForFeedback(db, paperId, publication) : null }
      } finally { db.exec('ROLLBACK') }
    })
  }

  function currentPublicationReceipts(currents) {
    return withDb(false, db => {
      const lookup = db.prepare(`SELECT id, revision_id FROM import_review_promotions
        WHERE paper_id=? AND version_name=? AND asset_version=?
          AND canonical_publication_digest=? AND state='published'`)
      const receipts = new Map()
      for (const { paperId, visibility, versionName, sourceAssetVersion, publicationDigest } of currents) {
        if (!['staff', 'public', 'withdrawn'].includes(visibility)) continue
        const rows = lookup.all(paperId, versionName, sourceAssetVersion, publicationDigest)
        if (rows.length !== 1) continue
        receipts.set(paperId, { visibility, versionName, assetVersion: sourceAssetVersion,
          canonicalPublicationDigest: publicationDigest, revisionId: rows[0].revision_id, promotionId: rows[0].id })
      }
      return receipts
    })
  }

  async function confirmMediaDerivation(paperId, revisionId, input, actor) {
    const bundleDigest = requiredString(input?.bundleDigest, 'bundleDigest', 160)
    const mediaId = requiredString(input?.mediaId, 'mediaId', 200)
    const sourceSha256 = requiredString(input?.sourceSha256, 'sourceSha256', 80)
    const candidateSha256 = requiredString(input?.candidateSha256, 'candidateSha256', 80)
    const presentationDigest = requiredString(
      input?.presentationDigest,
      'presentationDigest',
      80,
    )
    if (
      !input?.checklist
      || typeof input.checklist !== 'object'
      || Array.isArray(input.checklist)
      || Object.keys(input.checklist).length !== MEDIA_AI_CONFIRMATION_CHECKS.length
      || MEDIA_AI_CONFIRMATION_CHECKS.some((key) => input.checklist[key] !== true)
    ) {
      throw storeError(
        'IMPORT_REVIEW_MEDIA_CHECKLIST_INCOMPLETE',
        'Every media fidelity and source-authority check must be confirmed',
        400,
      )
    }
    const assertReviewable = db => {
      const row = db.prepare(`SELECT r.paper_id, r.bundle_digest, r.state, p.latest_revision_id
        FROM import_review_revisions r JOIN import_review_papers p ON p.paper_id = r.paper_id WHERE r.id = ?`).get(revisionId)
      if (row?.paper_id !== paperId || row.bundle_digest !== bundleDigest || row.latest_revision_id !== revisionId
        || !['awaiting_review', 'changes_requested'].includes(row.state)) {
        throw storeError(
          'IMPORT_REVIEW_MEDIA_REVISION_STALE',
          'Media confirmation must bind the latest reviewable revision',
        )
      }
    }
    withDb(false, assertReviewable)
    // Digests only, which the detail view has.
    const { projection } = await detailViewForRevision(revisionId)
    const derivation = projection.mediaDerivations?.find((candidate) =>
      candidate.mediaId === mediaId)
    if (
      !derivation?.candidate
      || derivation.candidate.kind !== 'ai_assisted_redraw'
      || derivation.publication.selection !== 'source_crop'
      || derivation.source.sha256 !== sourceSha256
      || derivation.candidate.sha256 !== candidateSha256
      || derivation.presentationDigest !== presentationDigest
    ) {
      throw storeError(
        'IMPORT_REVIEW_MEDIA_IDENTITY_MISMATCH',
        'Media confirmation does not match the immutable source, Candidate, and layout intent',
        400,
      )
    }
    const confirmedAt = nowIso()
    const confirmedBy = requiredString(actor, 'actor', 200)
    const confirmationId = `media-confirmation-${randomUUID()}`
    const receipt = {
      schemaVersion: 'web-import-media-confirmation-v1',
      confirmationId,
      paperId,
      revisionId,
      bundleDigest,
      mediaId,
      sourceSha256,
      candidateSha256,
      presentationDigest,
      reviewMethod: 'side_by_side_overlay',
      checklist: Object.fromEntries(MEDIA_AI_CONFIRMATION_CHECKS.map((key) => [key, true])),
      confirmedBy,
      confirmedAt,
    }
    return withDb(true, (db) => {
      db.exec('BEGIN IMMEDIATE')
      try {
        // The digests above were awaited: the revision may have been approved or replaced meanwhile.
        assertReviewable(db)
        const existing = db.prepare(`
          SELECT receipt_json
          FROM import_review_media_confirmations
          WHERE revision_id = ? AND media_id = ? AND source_sha256 = ?
            AND candidate_sha256 = ? AND presentation_digest = ?
        `).get(
          revisionId,
          mediaId,
          sourceSha256,
          candidateSha256,
          presentationDigest,
        )
        if (existing) {
          db.exec('COMMIT')
          return parseJson(existing.receipt_json)
        }
        db.prepare(`
          INSERT INTO import_review_media_confirmations (
            id, paper_id, revision_id, media_id, source_sha256,
            candidate_sha256, presentation_digest, receipt_json,
            confirmed_by, confirmed_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          confirmationId,
          paperId,
          revisionId,
          mediaId,
          sourceSha256,
          candidateSha256,
          presentationDigest,
          JSON.stringify(receipt),
          confirmedBy,
          confirmedAt,
        )
        db.exec('COMMIT')
        return receipt
      } catch (error) { db.exec('ROLLBACK'); throw error }
    })
  }

  function mediaConfirmation(revisionId, mediaId) {
    return withDb(false, (db) => {
      const row = db.prepare(`
        SELECT receipt_json
        FROM import_review_media_confirmations
        WHERE revision_id = ? AND media_id = ?
        ORDER BY confirmed_at DESC
        LIMIT 1
      `).get(revisionId, mediaId)
      if (!row) {
        throw storeError(
          'IMPORT_REVIEW_MEDIA_CONFIRMATION_PENDING',
          'Media confirmation is not available',
          404,
        )
      }
      return parseJson(row.receipt_json)
    })
  }

  function updateIssue(paperId, issueId, input) {
    updateIssueRecord(paperId, issueId, input)
    return paperDetail(paperId)
  }

  // BUB-492: the routes answer with the worker-built detail; the sync detail above can rebuild the whole
  // projection on the main thread (5.6 s on prod for one issue PATCH). Issues, revisions and their states are
  // read from the database after the write, so the answer always carries this change.
  async function updateIssueAsync(paperId, issueId, input) {
    updateIssueRecord(paperId, issueId, input)
    return detailAfterWrite(paperId)
  }

  function updateIssueRecord(paperId, issueId, input) {
    const action = requiredString(input?.action, 'action', 30)
    const nextState = ({ close: 'closed', dismiss: 'dismissed', reopen: 'open' })[action]
    if (!nextState) throw storeError('IMPORT_REVIEW_ACTION_INVALID', 'Issue action is invalid', 400)
    const timestamp = nowIso()
    withDb(true, (db) => {
      db.exec('BEGIN IMMEDIATE')
      try {
        assertPaperNotShipping(db, paperId)
        const issue = db.prepare(`
          SELECT * FROM import_review_issues WHERE id = ? AND paper_id = ?
        `).get(issueId, paperId)
        if (!issue) throw storeError('IMPORT_REVIEW_NOT_FOUND', 'Issue not found', 404)
        const latest = db.prepare(`
          SELECT p.latest_revision_id, r.manifest_json
          FROM import_review_papers p
          LEFT JOIN import_review_revisions r ON r.id = p.latest_revision_id
          WHERE p.paper_id = ?
        `).get(paperId)
        if (input.revisionId !== undefined && latest?.latest_revision_id !== input.revisionId) {
          throw storeError('IMPORT_REVIEW_STALE_REVISION', '反馈对应的待审版本已变化，请刷新后核对。')
        }
        if (reviewKind(parseJson(latest?.manifest_json, {})) !== 'candidate') {
          throw storeError(
            'IMPORT_REVIEW_CANDIDATE_REQUIRED',
            'Candidate issues cannot mutate an OCR review revision',
          )
        }
        if (nextState === 'closed' && issue.state !== 'fixed_pending_review') {
          throw storeError('IMPORT_REVIEW_ISSUE_NOT_FIXED', 'Only an Agent-fixed issue can be closed')
        }
        db.prepare(`
          UPDATE import_review_issues SET state = ?, resolution_note = ?, updated_at = ?
          WHERE id = ?
        `).run(nextState, optionalString(input.note, 2000), timestamp, issueId)
        if (nextState === 'open') {
          db.prepare(`
            UPDATE import_review_revisions
            SET state = 'changes_requested', approval_receipt_json = NULL, updated_at = ?
            WHERE id = ? AND NOT EXISTS (
              SELECT 1 FROM import_review_promotions WHERE revision_id = import_review_revisions.id AND state = 'published'
            )
          `).run(timestamp, latest.latest_revision_id)
        }
        db.prepare(`UPDATE import_review_papers SET updated_at = ? WHERE paper_id = ?`)
          .run(timestamp, paperId)
        db.exec('COMMIT')
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      }
    })
  }

  function addIssueMessage(paperId, issueId, input, actor, authorKind) {
    addIssueMessageRecord(paperId, issueId, input, actor, authorKind)
    return paperDetail(paperId)
  }

  // BUB-492: the routes answer with the worker-built detail; the sync detail above can rebuild the whole
  // projection on the main thread (5.6 s on prod for one issue PATCH). Issues, revisions and their states are
  // read from the database after the write, so the answer always carries this change.
  async function addIssueMessageAsync(paperId, issueId, input, actor, authorKind) {
    addIssueMessageRecord(paperId, issueId, input, actor, authorKind)
    return detailAfterWrite(paperId)
  }

  function addIssueMessageRecord(paperId, issueId, input, actor, authorKind) {
    if (!['owner', 'agent'].includes(authorKind)) {
      throw storeError('IMPORT_REVIEW_AUTHOR_INVALID', 'Issue message author is invalid', 400)
    }
    const message = requiredString(input?.message, 'message', 4000)
    const timestamp = nowIso()
    withDb(true, (db) => {
      const issue = db.prepare(`
        SELECT id FROM import_review_issues WHERE id = ? AND paper_id = ?
      `).get(issueId, paperId)
      if (!issue) throw storeError('IMPORT_REVIEW_NOT_FOUND', 'Issue not found', 404)
      db.prepare(`
        INSERT INTO import_review_issue_messages (
          id, issue_id, author_kind, author_name, message, created_at
        ) VALUES (?, ?, ?, ?, ?, ?)
      `).run(
        `message-${randomUUID()}`,
        issueId,
        authorKind,
        requiredString(actor, 'actor', 200),
        message,
        timestamp,
      )
      db.prepare(`UPDATE import_review_papers SET updated_at = ? WHERE paper_id = ?`)
        .run(timestamp, paperId)
    })
  }

  function approveRevision(paperId, revisionId, input, actor, publicationRequestId = null) {
    return approveWith(directGates, paperId, revisionId, input, actor, publicationRequestId)
  }

  // The API server's approval: file digests and stored evidence are checked before the write lock is taken.
  async function approveRevisionAsync(paperId, revisionId, input, actor, publicationRequestId = null) {
    const revision = getRevision(revisionId)
    if (!revision?.finalizedAt || revision.reviewKind !== 'candidate') {
      return approveRevision(paperId, revisionId, input, actor, publicationRequestId) // refused before any check
    }
    return checkedWrite('approve', { files: revision, plan: () => ({ revision, options: { subject: true, view: 'approval' } }) },
      gates => approveWith(gates, paperId, revisionId, input, actor, publicationRequestId))
  }

  function approveWith(gates, paperId, revisionId, input, actor, publicationRequestId) {
    const approvedAt = nowIso()
    return gates.write((db) => {
      db.exec('BEGIN IMMEDIATE')
      try {
        gates.entered()
        const request = publicationRequestId ? db.prepare(
          'SELECT * FROM import_review_publication_requests WHERE id = ?',
        ).get(publicationRequestId) : null
        if (publicationRequestId) {
          if (!request || request.paper_id !== paperId || request.revision_id !== revisionId
            || request.state !== 'pending') {
            throw storeError('IMPORT_REVIEW_PUBLICATION_REQUEST_NOT_PENDING', 'Publication request is not pending')
          }
          if (Date.parse(request.expires_at) <= Date.now()) {
            throw storeError('IMPORT_REVIEW_PUBLICATION_REQUEST_EXPIRED', 'Publication request expired', 410)
          }
        }
        const paper = db.prepare(`
          SELECT latest_revision_id FROM import_review_papers WHERE paper_id = ?
        `).get(paperId)
        if (!paper) throw storeError('IMPORT_REVIEW_NOT_FOUND', 'Paper not found', 404)
        assertPaperNotShipping(db, paperId)
        if (paper.latest_revision_id !== revisionId) {
          throw storeError('IMPORT_REVIEW_STALE_REVISION', 'Only the latest revision can be approved')
        }
        const revision = revisionRow(db.prepare(`
          SELECT * FROM import_review_revisions WHERE id = ? AND paper_id = ?
        `).get(revisionId, paperId))
        if (!revision) throw storeError('IMPORT_REVIEW_NOT_FOUND', 'Revision not found', 404)
        if (revision.reviewKind !== 'candidate') {
          throw storeError(
            'IMPORT_REVIEW_CANDIDATE_REQUIRED',
            'OCR review must be confirmed before a Candidate revision can be approved',
          )
        }
        if (request && (request.renderer_build_id !== revision.rendererBuildId || request.bundle_digest !== revision.bundleDigest)) {
          throw storeError('IMPORT_REVIEW_PUBLICATION_REQUEST_STALE', 'Publication request identity changed')
        }
        if (request?.approval_id) {
          if (revision.approval?.approvalId !== request.approval_id) {
            throw storeError('IMPORT_REVIEW_PUBLICATION_REQUEST_STALE', 'Publication request approval changed')
          }
          assertCurrentApprovedRevision(db, paperId, revision.approval, { reconciliation: true, gates })
          db.exec('COMMIT')
          return revision.approval
        }
        if (!['awaiting_review', 'changes_requested'].includes(revision.state)) {
          throw storeError('IMPORT_REVIEW_REVISION_NOT_REVIEWABLE', 'Revision is not awaiting review')
        }
        if (input?.approvalTarget !== undefined && input.approvalTarget !== 'staff') {
          throw storeError('IMPORT_REVIEW_APPROVAL_TARGET_INVALID', 'Approval target must be staff when given', 400)
        }
        if (input?.bundleDigest !== revision.bundleDigest) {
          throw storeError('IMPORT_REVIEW_STALE_REVISION', 'Browser revision digest is stale')
        }
        const approvalScope = revision.manifest.analysisDigest ? 'layout_and_analysis' : 'layout_only'
        if (revision.manifest.importProfile && input?.approvalScope !== approvalScope) {
          throw storeError(
            'IMPORT_REVIEW_APPROVAL_SCOPE_INVALID',
            `Public-paper approval requires approvalScope ${approvalScope}`,
            400,
          )
        }
        const unresolvedCount = Number(db.prepare(`
          SELECT COUNT(*) AS count FROM import_review_issues
          WHERE paper_id = ? AND state IN ('open', 'fixed_pending_review')
        `).get(paperId).count)
        if (unresolvedCount > 0) {
          throw storeError('IMPORT_REVIEW_ISSUES_UNRESOLVED', 'Unresolved issues block approval')
        }
        gates.files(db, revision)
        // Approval binds the immutable preview the Owner actually reviewed.
        // Current-code equivalence is checked only when publishing.
        const consumer = gates.approvalPreview(db, revision)
        const baseline = storedSubject(db, revision.id, gates.evidence())
        if (baseline && (baseline.subject.bundleDigest !== revision.bundleDigest
          || baseline.subject.sourceRendererBuildId !== revision.rendererBuildId
          || baseline.row.consumer_digest !== consumer.payloadDigest)) {
          throw storeError('BASELINE_UNTRUSTED', 'Original subject and stored preview disagree')
        }
        const audio = consumer.listeningAudio
        const externalAudio = consumer.provenanceKind === 'external_analyzed_package' && Boolean(audio)
        let externalListeningReview = null
        if (externalAudio) {
          if (input?.externalListeningReview !== undefined) {
            throw storeError(
              'IMPORT_REVIEW_EXTERNAL_LISTENING_NOT_APPLICABLE',
              'Listening is included in ordinary Screen/PDF Candidate approval',
              400,
            )
          }
          let listening
          for (const file of baseline?.subject.components.sidecar || revision.manifest.files) {
            if (baseline ? !file.jsonDigest : !file.path.endsWith('.json')) continue
            const bytes = readReviewFileSync(resolveReviewFile(revisionDirectory(revision.id), file.path), file.path, file)
            if (sha256(bytes) !== file.sha256 || bytes.byteLength !== file.byteLength) {
              throw storeError('IMPORT_REVIEW_FILE_DIGEST_MISMATCH', 'Original listening evidence changed')
            }
            const json = JSON.parse(bytes)
            if (file.jsonDigest && digestJson(json) !== file.jsonDigest) {
              throw storeError('IMPORT_REVIEW_FILE_DIGEST_MISMATCH', 'Original listening JSON changed')
            }
            if (Array.isArray(json?.listening?.transcript) && Array.isArray(json?.listening?.questions)
              && Array.isArray(json?.listening?.answers)) { listening = json.listening; break }
          }
          if (!listening) throw Object.assign(storeError('IMPORT_REVIEW_RENDERER_STALE', 'Original listening evidence is missing'),
            { reasonCode: 'MISSING_BASELINE' })
          externalListeningReview = {
            schemaVersion: 'external-listening-owner-review-v2',
            reviewMethod: 'owner_screen_pdf_approval',
            scope: {
              transcriptSegmentCount: listening.transcript.length,
              questionCount: listening.questions.length,
              answerCount: listening.answers.length,
            },
            audio: {
              sha256: audio.sha256,
              byteLength: audio.byteLength,
              mediaType: audio.mediaType,
              durationSeconds: audio.durationSeconds,
            },
            reviewedAt: approvedAt,
            reviewedBy: actor,
          }
        } else if (input?.externalListeningReview !== undefined) {
          throw storeError(
            'IMPORT_REVIEW_EXTERNAL_LISTENING_NOT_APPLICABLE',
            'External Listening confirmation is not applicable to this revision',
            400,
          )
        }
        const receipt = {
          schemaVersion: 'web-import-review-approval-v1',
          approvalId: `approval-${randomUUID()}`,
          paperId,
          revisionId,
          revisionNumber: revision.revisionNumber,
          sourceDigest: revision.sourceDigest,
          candidateDigest: revision.candidateDigest,
          visibleStructureDigest: revision.visibleStructureDigest,
          analysisDigest: revision.manifest.analysisDigest,
          ...(revision.manifest.importProfile
            ? {
                importProfile: revision.manifest.importProfile,
                paragraphSummariesDigest: revision.manifest.paragraphSummariesDigest,
                publicSearchMetadataDigest: revision.manifest.publicSearchMetadataDigest,
                approvalScope,
              }
            : {}),
          bundleDigest: revision.bundleDigest,
          producerBuildId: revision.producerBuildId,
          rendererBuildId: revision.rendererBuildId,
          approvedAt,
          approvedBy: actor,
          // Approval made for a staff publication (Owner or import account soft
          // publication); the shipping token must not reuse it for public (BUB-379).
          ...(input?.approvalTarget === 'staff' ? { approvalTarget: 'staff' } : {}),
          ...(externalListeningReview ? { externalListeningReview } : {}),
        }
        db.prepare(`
          UPDATE import_review_revisions
          SET state = 'approved', approval_receipt_json = ?, updated_at = ?
          WHERE id = ?
        `).run(JSON.stringify(receipt), approvedAt, revisionId)
        db.prepare(`UPDATE import_review_papers SET updated_at = ? WHERE paper_id = ?`)
          .run(approvedAt, paperId)
        if (request) {
          db.prepare('UPDATE import_review_publication_requests SET approval_id = ?, updated_at = ? WHERE id = ?')
            .run(receipt.approvalId, approvedAt, request.id)
        }
        db.exec('COMMIT')
        return receipt
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      }
    })
  }

  function mintExternalListeningPublicationProof(paperId, expected) {
    return withDb(false, (db) => {
      const { revision, approval } = assertCurrentApprovedRevision(db, paperId, expected)
      assertStoredRevisionFiles(revision, db)
      const projection = projectStoredRevision(revision, {
        reviewKind: revision.reviewKind,
        requireAnalyses: true,
        expectedCandidateDigest: revision.candidateDigest,
      })
      assertProjectionIdentity(projection, revision)
      if (!['pending_external_playback_review', 'included_in_candidate_review']
        .includes(projection?.listeningReview?.audio?.state)) {
        return null
      }
      return mintLiveExternalListeningReviewProof({ approval, revision, projection })
    })
  }

  function confirmOcrRevision(paperId, revisionId, input, actor, { reviewerKind = 'owner' } = {}) {
    const { revision, projection } = projectionForRevision(revisionId)
    return commitOcrConfirmation(paperId, revisionId, input, actor, reviewerKind, revision, projection)
  }

  async function confirmUploadedOcrRevision(paperId, revisionId, input, actor, { reviewerKind = 'owner' } = {}) {
    // Retain the injected synchronous seam for internal fixtures only.
    if (projectRevision !== buildImportReviewProjection) {
      return confirmOcrRevision(paperId, revisionId, input, actor, { reviewerKind })
    }
    const revision = getRevision(revisionId)
    if (!revision?.finalizedAt) {
      throw storeError('IMPORT_REVIEW_NOT_FOUND', 'Finalized revision not found', 404)
    }
    const release = await acquireRevisionUpload(revisionDirectory(revisionId))
    try {
      await assertStoredRevisionFilesAsync(revision)
      const prepared = await runFinalizeWorker(revisionDirectory(revisionId), revision, {
        operation: 'ocr-confirmation', input, reviewerKind,
        expectedConfirmation: expectedOcrConfirmation(revision),
      })
      assertProjectionIdentity(prepared.projection, revision)
      assertOcrConfirmationIdentity(paperId, revision, input)
      if (prepared.confirmationError) throw restoreFinalizeError(prepared.confirmationError)
      // Finalized files cannot be uploaded. Keep the revision lease across both
      // asynchronous integrity passes and the original synchronous transaction.
      // Defer the second pass's error until after the transaction's state checks,
      // matching the old idempotent/stale/shipping error precedence.
      try {
        prepared.verifiedFiles = await assertStoredRevisionFilesAsync(revision)
      } catch (error) { prepared.fileError = error }
      return commitOcrConfirmation(
        paperId, revisionId, input, actor, reviewerKind, revision, prepared.projection, prepared,
      )
    } finally { release() }
  }

  function assertOcrConfirmationIdentity(paperId, revision, input) {
    if (revision.paperId !== paperId || revision.reviewKind !== 'ocr') {
      throw storeError('IMPORT_REVIEW_OCR_REQUIRED', 'OCR review revision not found', 404)
    }
    if (input?.bundleDigest !== revision.bundleDigest) {
      throw storeError('IMPORT_REVIEW_STALE_REVISION', 'Browser OCR revision digest is stale')
    }
  }

  function expectedOcrConfirmation(revision) {
    return revision.manifest.confirmationRevision
      ? deriveOcrConfirmationRevision(revision.manifest, getRevision(revision.manifest.expectedBaseRevisionId))
      : null
  }

  function commitOcrConfirmation(paperId, revisionId, input, actor, reviewerKind, revision, projection, prepared = null) {
    assertOcrConfirmationIdentity(paperId, revision, input)
    const expected = expectedOcrConfirmation(revision)
    assertOcrConfirmationRevision(input?.confirmation, expected)
    const { confirmation, correctionReport } = prepared || ocrConfirmationComputation(projection, input, reviewerKind, expected)
    assertOcrConfirmationRevision(confirmation, expected)
    const confirmedAt = nowIso()
    return withDb(true, (db) => {
      db.exec('BEGIN IMMEDIATE')
      try {
        const paper = db.prepare(`
          SELECT latest_revision_id FROM import_review_papers WHERE paper_id = ?
        `).get(paperId)
        if (!paper) throw storeError('IMPORT_REVIEW_NOT_FOUND', 'Paper not found', 404)
        assertPaperNotShipping(db, paperId)
        if (paper.latest_revision_id !== revisionId) {
          throw storeError('IMPORT_REVIEW_STALE_REVISION', 'Only the latest OCR revision can be confirmed')
        }
        const current = revisionRow(db.prepare(`
          SELECT * FROM import_review_revisions WHERE id = ? AND paper_id = ?
        `).get(revisionId, paperId))
        if (!current || current.reviewKind !== 'ocr') {
          throw storeError('IMPORT_REVIEW_OCR_REQUIRED', 'OCR review revision not found', 404)
        }
        if (current.state === 'approved' && current.approval?.confirmation) {
          db.exec('COMMIT')
          return current.approval
        }
        if (current.state !== 'awaiting_review') {
          throw storeError('IMPORT_REVIEW_REVISION_NOT_REVIEWABLE', 'OCR revision is not awaiting review')
        }
        if (prepared) {
          if (prepared.fileError) throw prepared.fileError
          const files = storedRevisionFiles(current, db)
          // Recheck the exact DB file records and on-disk presence/size in the
          // write transaction; expensive byte hashing already ran asynchronously.
          if (JSON.stringify(files) !== JSON.stringify(prepared.verifiedFiles)) {
            throw storeError('IMPORT_REVIEW_FILE_DIGEST_MISMATCH', 'Stored revision file records changed')
          }
          for (const file of files) storedRevisionFileAtRest(current, file)
        } else {
          assertStoredRevisionFiles(current, db)
        }
        const receipt = {
          schemaVersion: 'web-import-ocr-review-confirmation-v1',
          confirmationId: `ocr-confirmation-${randomUUID()}`,
          paperId,
          revisionId,
          revisionNumber: current.revisionNumber,
          sourceSetDigest: projection.sourceSetDigest,
          evidenceDigest: projection.evidenceDigest,
          bundleDigest: current.bundleDigest,
          producerBuildId: current.producerBuildId,
          confirmedAt,
          confirmedBy: requiredString(actor, 'actor', 200),
          reviewerKind,
          ...(correctionReport ? { correctionReport, candidateReportRequired: true } : {}),
          ...(current.manifest.confirmationRevision ? { confirmationRevision: current.manifest.confirmationRevision } : {}),
          confirmation,
        }
        db.prepare(`
          UPDATE import_review_revisions
          SET state = 'approved', approval_receipt_json = ?, updated_at = ?
          WHERE id = ?
        `).run(JSON.stringify(receipt), confirmedAt, revisionId)
        db.prepare(`UPDATE import_review_papers SET updated_at = ? WHERE paper_id = ?`)
          .run(confirmedAt, paperId)
        db.exec('COMMIT')
        return receipt
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      }
    })
  }

  function promotionVisibility(input) {
    const visibility = input?.targetVisibility === undefined ? 'public' : input.targetVisibility
    if (visibility !== 'staff' && visibility !== 'public') {
      throw storeError('IMPORT_REVIEW_PROMOTION_VISIBILITY_INVALID', 'Invalid publication visibility', 400)
    }
    return visibility
  }

  function promotionIdentity(input) {
    const publicPaper = input?.importProfile === 'public-paper-v1'
    return {
      approvalId: requiredString(input?.approvalId, 'approvalId', 100),
      revisionId: requiredString(input?.revisionId, 'revisionId', 100),
      sourceDigest: requiredString(input?.sourceDigest, 'sourceDigest', 160),
      candidateDigest: requiredString(input?.candidateDigest, 'candidateDigest', 160),
      visibleStructureDigest: requiredString(
        input?.visibleStructureDigest,
        'visibleStructureDigest',
        160,
      ),
      ...(publicPaper
        ? {
            importProfile: input.importProfile,
            paragraphSummariesDigest: requiredString(
              input?.paragraphSummariesDigest,
              'paragraphSummariesDigest',
              160,
            ),
            publicSearchMetadataDigest: input.publicSearchMetadataDigest == null ? undefined
              : requiredString(input.publicSearchMetadataDigest, 'publicSearchMetadataDigest', 160),
            ...(input?.analysisDigest
              ? { analysisDigest: requiredString(input.analysisDigest, 'analysisDigest', 160) }
              : {}),
          }
        : { analysisDigest: requiredString(input?.analysisDigest, 'analysisDigest', 160) }),
      bundleDigest: requiredString(input?.bundleDigest, 'bundleDigest', 160),
      targetVisibility: promotionVisibility(input),
    }
  }

  function assertPromotionIdentity(promotion, expected) {
    if (promotion.targetVisibility !== expected.targetVisibility) {
      throw storeError('IMPORT_REVIEW_PROMOTION_VISIBILITY_CONFLICT', 'The original promotion has a different visibility')
    }
    for (const key of [
      'approvalId',
      'revisionId',
      'sourceDigest',
      'candidateDigest',
      'visibleStructureDigest',
      ...(expected.importProfile ? ['importProfile', 'paragraphSummariesDigest', 'publicSearchMetadataDigest'] : []),
      ...(expected.analysisDigest ? ['analysisDigest'] : []),
      'bundleDigest',
    ]) {
      if (promotion[key] !== expected[key]) {
        throw storeError(
          'IMPORT_REVIEW_PROMOTION_IDENTITY_MISMATCH',
          `Promotion ${key} does not match its immutable approval`,
        )
      }
    }
  }

  function assertCurrentApprovedRevision(db, paperId, expected, { reconciliation = false, target = null, gates = directGates } = {}) {
    const paper = db.prepare(`
      SELECT latest_revision_id FROM import_review_papers WHERE paper_id = ?
    `).get(paperId)
    if (!paper) throw storeError('IMPORT_REVIEW_NOT_FOUND', 'Paper not found', 404)
    const revision = revisionRow(db.prepare(`
      SELECT * FROM import_review_revisions WHERE id = ? AND paper_id = ?
    `).get(paper.latest_revision_id, paperId))
    const approval = revision?.approval
    if (
      revision?.state !== 'approved'
      || revision.reviewKind !== 'candidate'
      || revision.id !== expected?.revisionId
      || !approval
      || approval.rendererBuildId !== revision.rendererBuildId
    ) {
      throw storeError(
        'IMPORT_REVIEW_PROMOTION_STALE',
        'Only the current approved Candidate can be promoted',
      )
    }
    const compatibility = reconciliation ? null : assertReviewCompatible(db, revision, target, gates.evidence())
    for (const key of [
      'approvalId',
      'revisionId',
      'sourceDigest',
      'candidateDigest',
      'visibleStructureDigest',
      ...(expected.importProfile
        ? ['importProfile', 'paragraphSummariesDigest', 'publicSearchMetadataDigest']
        : ['analysisDigest']),
      ...(expected.importProfile && expected.analysisDigest ? ['analysisDigest'] : []),
      'bundleDigest',
    ]) {
      if (approval[key] !== expected[key]) {
        throw storeError(
          'IMPORT_REVIEW_PROMOTION_STALE',
          `Promotion ${key} does not match current approval`,
        )
      }
    }
    const unresolvedCount = Number(db.prepare(`
      SELECT COUNT(*) AS count FROM import_review_issues
      WHERE paper_id = ? AND state IN ('open', 'fixed_pending_review')
    `).get(paperId).count)
    if (unresolvedCount > 0) {
      throw storeError('IMPORT_REVIEW_ISSUES_UNRESOLVED', 'Unresolved issues block promotion')
    }
    gates.files(db, revision)
    return { revision, approval, compatibility }
  }

  function latestPromotion(paperId) {
    return withDb(false, (db) => promotionRow(db, db.prepare(`
      SELECT * FROM import_review_promotions
      WHERE paper_id = ?
      ORDER BY requested_at DESC, rowid DESC
      LIMIT 1
    `).get(paperId)))
  }

  // Small admission facts only. No projections, approvals, consumption, paths
  // or credential hashes cross the process boundary.
  function publicationGrantDigest(row) {
    return digestJson(Object.fromEntries(['id', 'paper_id', 'revision_id', 'approval_id',
      'source_digest', 'candidate_digest', 'visible_structure_digest', 'analysis_digest',
      'bundle_digest', 'renderer_build_id', 'requested_by', 'granted_by', 'granted_at',
      'expires_at'].map(key => [key, row[key]])))
  }
  function preparePromotionOperation(paperId, mode, input, actor, secretHash = null) {
    const principal = requiredString(actor, 'actor', 200)
    return withDb(false, db => {
      db.exec('BEGIN')
      try {
      if (input.intent === 'promote_public' && ['owner_publish', 'retry_ship'].includes(mode)) {
        const promotion = promotionRow(db, db.prepare(
          'SELECT * FROM import_review_promotions WHERE id=? AND paper_id=?',
        ).get(requiredString(input.sourcePromotionId, 'sourcePromotionId', 200), paperId))
        const revision = revisionRow(db.prepare(
          'SELECT * FROM import_review_revisions WHERE id=? AND paper_id=?',
        ).get(input.revisionId, paperId))
        if (!matchesPublicPromotionSource(promotion, { ...input, approvalId: revision?.approval?.approvalId,
          assetVersion: promotion?.assetVersion }) || !revision || revision.bundleDigest !== input.bundleDigest
          || revision.rendererBuildId !== input.rendererBuildId || !SHA256.test(input.canonicalPublicationDigest)
          || !Number.isSafeInteger(promotion.assetVersion) || promotion.versionName !== `v${promotion.assetVersion}`) {
          throw storeError('IMPORT_REVIEW_PROMOTION_STALE', 'Exact staff publication changed')
        }
        return { intent: 'promote_public', targetVisibility: 'public', sourcePromotionId: promotion.promotionId,
          approvalId: promotion.approvalId, revisionId: promotion.revisionId, bundleDigest: promotion.bundleDigest,
          rendererBuildId: revision.rendererBuildId, versionName: promotion.versionName, assetVersion: promotion.assetVersion,
          canonicalPublicationDigest: promotion.canonicalPublicationDigest }
      }
      if (mode === 'scoped') {
        const row = db.prepare('SELECT * FROM import_review_publication_requests WHERE id=?').get(input.requestId)
        if (!row || row.paper_id !== paperId || row.requested_by !== principal
          || !SHA256.test(secretHash || '') || row.secret_hash !== secretHash) {
          throw storeError('IMPORT_REVIEW_PUBLICATION_REQUEST_FORBIDDEN', 'Publication request capability is invalid', 403)
        }
        if (!['granted', 'consumed'].includes(row.state)) throw storeError('IMPORT_REVIEW_PUBLICATION_GRANT_REQUIRED', 'Exact Owner publication grant is required', 403)
        if (row.state !== 'consumed' && Date.parse(row.expires_at) <= Date.now()) throw storeError('IMPORT_REVIEW_PUBLICATION_REQUEST_EXPIRED', 'Publication request expired', 410)
        return { requestId: row.id, revisionId: row.revision_id, grantDigest: publicationGrantDigest(row), targetVisibility: 'public' }
      }
      if (mode === 'owner_publish') {
        const revision = revisionRow(db.prepare('SELECT * FROM import_review_revisions WHERE id=? AND paper_id=?').get(input.revisionId, paperId))
        const paper = db.prepare('SELECT latest_revision_id FROM import_review_papers WHERE paper_id=?').get(paperId)
        if (!paper) throw storeError('IMPORT_REVIEW_NOT_FOUND', 'Paper not found', 404)
        if (input.intent !== 'publish' || !revision || paper?.latest_revision_id !== revision.id
          || revision.reviewKind !== 'candidate' || revision.bundleDigest !== input.bundleDigest
          || revision.rendererBuildId !== input.rendererBuildId) throw storeError('IMPORT_REVIEW_PROMOTION_STALE', 'Exact latest Candidate changed')
        return { revisionId: revision.id, intent: 'publish', bundleDigest: revision.bundleDigest,
          rendererBuildId: revision.rendererBuildId, targetVisibility: promotionVisibility(input) }
      }
      if (!['ship', 'retry_ship'].includes(mode) || input.intent !== mode) throw storeError('IMPORT_REVIEW_PROMOTION_INTENT_INVALID', 'Promotion intent is invalid', 400)
      const expected = promotionIdentity(input)
      if (!db.prepare('SELECT 1 FROM import_review_papers WHERE paper_id=?').get(paperId)) {
        throw storeError('IMPORT_REVIEW_NOT_FOUND', 'Paper not found', 404)
      }
      const revision = db.prepare('SELECT paper_id FROM import_review_revisions WHERE id=?').get(expected.revisionId)
      if (!revision || revision.paper_id !== paperId) throw storeError('IMPORT_REVIEW_PROMOTION_STALE', 'Exact Candidate changed')
      return { ...expected, intent: mode }
      } finally { db.exec('ROLLBACK') }
    })
  }
  function operationPromotion(promotionId) {
    return withDb(false, db => promotionRow(db, db.prepare('SELECT * FROM import_review_promotions WHERE id=?').get(promotionId)))
  }

  function checkedPublicPromotionSource(db, paperId, operation) {
    const { expected } = operation
    const promotion = promotionRow(db, db.prepare(
      'SELECT * FROM import_review_promotions WHERE id=? AND paper_id=?',
    ).get(expected.sourcePromotionId, paperId))
    if (!matchesPublicPromotionSource(promotion, expected)) throw promotionOperationError('UNKNOWN', operation.id)
    const checked = assertCurrentApprovedRevision(db, paperId, promotion)
    if (checked.revision.rendererBuildId !== expected.rendererBuildId) throw promotionOperationError('UNKNOWN', operation.id)
    return { promotion, ...checked }
  }

  function beginPublicPromotion(paperId, actor, context) {
    return withDb(true, db => {
      db.exec('BEGIN IMMEDIATE')
      try {
        const operation = operationForExecution(db, context, paperId, actor)
        if (operation.expected.intent !== 'promote_public') throw promotionOperationError('UNKNOWN', context.id)
        const ancestors = publicPromotionAncestors(db, operation)
        const { promotion } = checkedPublicPromotionSource(db, paperId, operation)
        const guard = db.prepare('SELECT * FROM import_review_shipping_guards WHERE paper_id=?').get(paperId)
        if (guard) {
          const holder = ancestors.slice(1).find(id => publicPromotionGuardId(id) === guard.id)
          if (!holder || !matchesPublicPromotionGuard(guard, readPromotionOperation(db, holder))) {
            throw promotionOperationError('UNKNOWN', context.id)
          }
          db.prepare('DELETE FROM import_review_shipping_guards WHERE id=?').run(guard.id)
        }
        db.prepare(`INSERT INTO import_review_shipping_guards
          (id,paper_id,revision_id,approval_id,acquired_by,acquired_at) VALUES (?,?,?,?,?,?)`)
          .run(publicPromotionGuardId(context.id), paperId, promotion.revisionId, promotion.approvalId, actor, nowIso())
        linkPromotionOperation(db, context, promotion)
        db.exec('COMMIT')
        return ancestors
      } catch (error) { db.exec('ROLLBACK'); throw error }
    })
  }

  function beginPromotion(paperId, input, actor, operation = null) {
    const expected = promotionIdentity(input)
    const intent = requiredString(input?.intent, 'intent', 30)
    if (!['ship', 'retry_ship'].includes(intent)) {
      throw storeError('IMPORT_REVIEW_PROMOTION_INTENT_INVALID', 'Promotion intent is invalid', 400)
    }
    const requestedBy = requiredString(actor, 'actor', 200)
    const requestedAt = nowIso()
    return withDb(true, (db) => {
      db.exec('BEGIN IMMEDIATE')
      try {
        const execution = operationForExecution(db, operation, paperId, requestedBy)
        if (execution) {
          const same = execution.mode === 'owner_publish'
            ? execution.expected.bundleDigest === expected.bundleDigest && execution.revision_id === expected.revisionId
            : execution.mode === intent && digestJson({ ...execution.expected, targetVisibility: promotionVisibility(execution.expected) })
              === digestJson({ ...expected, intent })
          if (!same || promotionVisibility(execution.expected) !== expected.targetVisibility) {
            throw promotionOperationError('UNKNOWN', operation.id)
          }
        }
        const existing = promotionRow(db, db.prepare(`
          SELECT * FROM import_review_promotions WHERE approval_id = ?
        `).get(expected.approvalId))
        if (existing) {
          if (existing.paperId !== paperId) {
            throw storeError(
              'IMPORT_REVIEW_PROMOTION_IDENTITY_MISMATCH',
              'Promotion approval belongs to another paper',
            )
          }
          assertPromotionIdentity(existing, expected)
          if (existing.state === 'published') {
            assertCurrentApprovedRevision(db, paperId, expected, { reconciliation: true })
            linkPromotionOperation(db, operation, existing)
            db.exec('COMMIT')
            return { action: 'already_published', promotion: existing }
          }
          const { compatibility } = assertCurrentApprovedRevision(db, paperId, expected,
            { reconciliation: existing.state === 'publishing' })
          const guard = shippingGuardRow(db.prepare(`
            SELECT * FROM import_review_shipping_guards WHERE paper_id = ?
          `).get(paperId))
          if (existing.state === 'publishing') {
            if (
              !guard
              || guard.id !== existing.guardId
              || guard.revisionId !== existing.revisionId
              || guard.approvalId !== existing.approvalId
            ) {
              throw storeError(
                'IMPORT_REVIEW_PROMOTION_GUARD_MISSING',
                'Publishing receipt has no matching durable shipping guard',
              )
            }
            if (intent !== 'retry_ship') {
              throw storeError(
                'IMPORT_REVIEW_PROMOTION_IN_PROGRESS',
                'Interrupted publishing requires a current retry-ship authorization',
              )
            }
            linkPromotionOperation(db, operation, existing)
            db.exec('COMMIT')
            return { action: 'resume', promotion: existing }
          }
          if (intent !== 'retry_ship') {
            throw storeError(
              'IMPORT_REVIEW_PROMOTION_RETRY_REQUIRED',
              'Failed promotion requires a current retry-ship authorization',
            )
          }
          if (guard) {
            throw storeError(
              'IMPORT_REVIEW_SHIPPING_IN_PROGRESS',
              `Review state is frozen by active shipping guard ${guard.id}`,
            )
          }
          const guardId = `ship-guard-${randomUUID()}`
          db.prepare(`
            INSERT INTO import_review_shipping_guards (
              id, paper_id, revision_id, approval_id, acquired_by, acquired_at
            ) VALUES (?, ?, ?, ?, ?, ?)
          `).run(
            guardId,
            paperId,
            expected.revisionId,
            expected.approvalId,
            requestedBy,
            requestedAt,
          )
          db.prepare(`
            UPDATE import_review_promotions
            SET guard_id = ?, state = 'publishing', attempt_count = attempt_count + 1,
                requested_by = ?, failure_code = NULL, failure_message = NULL,
                failed_at = NULL, updated_at = ?
            WHERE id = ?
          `).run(guardId, requestedBy, requestedAt, existing.promotionId)
          const promotion = promotionRow(db, db.prepare(`
            SELECT * FROM import_review_promotions WHERE id = ?
          `).get(existing.promotionId))
          linkPromotionOperation(db, operation, promotion)
          db.exec('COMMIT')
          return { action: 'retry', promotion, contentBinding: compatibility }
        }
        if (intent !== 'ship') {
          throw storeError(
            'IMPORT_REVIEW_PROMOTION_RETRY_INVALID',
            'Retry-ship requires an existing failed promotion for this approval',
          )
        }
        assertPaperNotShipping(db, paperId)
        const { revision, approval, compatibility } = assertCurrentApprovedRevision(db, paperId, expected)
        const promotionId = `promotion-${randomUUID()}`
        const guardId = `ship-guard-${randomUUID()}`
        db.prepare(`
          INSERT INTO import_review_shipping_guards (
            id, paper_id, revision_id, approval_id, acquired_by, acquired_at
          ) VALUES (?, ?, ?, ?, ?, ?)
        `).run(
          guardId,
          paperId,
          revision.id,
          approval.approvalId,
          requestedBy,
          requestedAt,
        )
        db.prepare(`
          INSERT INTO import_review_promotions (
            id, paper_id, revision_id, approval_id, source_digest,
            candidate_digest, visible_structure_digest, analysis_digest,
            bundle_digest, guard_id, target_visibility, state, requested_by, requested_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'publishing', ?, ?, ?)
        `).run(
          promotionId,
          paperId,
          revision.id,
          approval.approvalId,
          approval.sourceDigest,
          approval.candidateDigest,
          approval.visibleStructureDigest,
          approval.analysisDigest || '',
          approval.bundleDigest,
          guardId,
          expected.targetVisibility,
          requestedBy,
          requestedAt,
          requestedAt,
        )
        const promotion = promotionRow(db, db.prepare(`
          SELECT * FROM import_review_promotions WHERE id = ?
        `).get(promotionId))
        linkPromotionOperation(db, operation, promotion)
        db.exec('COMMIT')
        return { action: 'publish', promotion, contentBinding: compatibility }
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      }
    })
  }

  function publicationRequestRow(db, row) {
    if (!row) return null
    const paper = db.prepare('SELECT paper_name FROM import_review_papers WHERE paper_id = ?').get(row.paper_id)
    const revision = revisionRow(db.prepare('SELECT * FROM import_review_revisions WHERE id = ?').get(row.revision_id))
    const promotion = row.promotion_id ? promotionRow(db, db.prepare(
      'SELECT * FROM import_review_promotions WHERE id = ?',
    ).get(row.promotion_id)) : null
    return {
      requestId: row.id,
      paperId: row.paper_id,
      paperName: paper?.paper_name || row.paper_id,
      revisionId: row.revision_id,
      revisionNumber: revision?.revisionNumber || null,
      compatibility: compatibilityFor(db, revision, null, true),
      approvalId: row.approval_id,
      sourceDigest: row.source_digest,
      candidateDigest: row.candidate_digest,
      visibleStructureDigest: row.visible_structure_digest,
      analysisDigest: row.analysis_digest,
      bundleDigest: row.bundle_digest,
      rendererBuildId: row.renderer_build_id,
      requestedBy: row.requested_by,
      ampThreadId: row.amp_thread_id,
      state: row.state,
      createdAt: row.created_at,
      expiresAt: row.expires_at,
      expired: Date.parse(row.expires_at) <= Date.now(),
      grantedBy: row.granted_by,
      grantedAt: row.granted_at,
      revokedBy: row.revoked_by,
      revokedAt: row.revoked_at,
      consumedAt: row.consumed_at,
      promotion,
      updatedAt: row.updated_at,
    }
  }

  function registerPublicationRequest(paperId, input, actor) {
    return registerRequestWith(directGates, paperId, input, actor)
  }

  async function registerPublicationRequestAsync(paperId, input, actor) {
    const revision = getRevision(String(input?.revisionId ?? ''))
    if (!revision?.finalizedAt || revision.reviewKind !== 'candidate') {
      return registerPublicationRequest(paperId, input, actor) // refused before any check
    }
    return checkedWrite('publication-request', { plan: () => ({ revision, options: { subject: true } }) },
      gates => registerRequestWith(gates, paperId, input, actor))
  }

  function registerRequestWith(gates, paperId, input, actor) {
    const requestId = requiredString(input?.requestId, 'requestId', 100)
    if (!/^publication-request-[0-9a-f-]{36}$/i.test(requestId)) throw storeError('IMPORT_REVIEW_PUBLICATION_REQUEST_ID_INVALID', 'Request ID is invalid', 400)
    const secretHash = requiredString(input?.secretHash, 'secretHash', 80)
    if (!SHA256.test(secretHash)) throw storeError('IMPORT_REVIEW_PUBLICATION_SECRET_INVALID', 'Request secret hash is invalid', 400)
    const revisionId = requiredString(input?.revisionId, 'revisionId', 100)
    const requestedBy = requiredString(actor, 'actor', 200)
    const ampThreadId = optionalString(input?.ampThreadId, 200)
    const ttlSeconds = input?.ttlSeconds === undefined ? 1800 : input.ttlSeconds
    if (!Number.isInteger(ttlSeconds) || ttlSeconds < 60 || ttlSeconds > 3600) {
      throw storeError('IMPORT_REVIEW_PUBLICATION_TTL_INVALID', 'ttlSeconds must be an integer from 60 through 3600', 400)
    }
    return gates.write((db) => {
      db.exec('BEGIN IMMEDIATE')
      try {
        gates.entered()
        const existing = db.prepare('SELECT * FROM import_review_publication_requests WHERE id = ?').get(requestId)
        if (existing) {
          const same = existing.paper_id === paperId && existing.revision_id === revisionId
            && existing.secret_hash === secretHash && existing.requested_by === requestedBy
          if (!same) throw storeError('IMPORT_REVIEW_PUBLICATION_REQUEST_CONFLICT', 'Request ID is already bound to another capability or target', 409)
          const bound = revisionRow(db.prepare('SELECT * FROM import_review_revisions WHERE id = ?').get(existing.revision_id))
          if (bound) assertSealedSubject(db, bound, gates.evidence())
          const result = publicationRequestRow(db, existing)
          db.exec('COMMIT')
          return result
        }
        const paper = db.prepare('SELECT latest_revision_id FROM import_review_papers WHERE paper_id = ?').get(paperId)
        if (!paper) throw storeError('IMPORT_REVIEW_NOT_FOUND', 'Paper not found', 404)
        if (paper.latest_revision_id !== revisionId) throw storeError('IMPORT_REVIEW_STALE_REVISION', 'Publication request must name the latest exact revision')
        const revision = revisionRow(db.prepare('SELECT * FROM import_review_revisions WHERE id = ? AND paper_id = ?').get(revisionId, paperId))
        if (!revision || revision.reviewKind !== 'candidate' || !['awaiting_review', 'approved'].includes(revision.state)) {
          throw storeError('IMPORT_REVIEW_REVISION_NOT_REVIEWABLE', 'Publication request requires the finalized awaiting-review or approved Candidate')
        }
        if (Number(db.prepare("SELECT COUNT(*) count FROM import_review_issues WHERE paper_id = ? AND state IN ('open','fixed_pending_review')").get(paperId).count)) {
          throw storeError('IMPORT_REVIEW_ISSUES_UNRESOLVED', 'Unresolved issues block publication delegation')
        }
        assertSealedSubject(db, revision, gates.evidence())
        const approval = revision.state === 'approved' ? revision.approval : null
        const createdAt = nowIso()
        const expiresAt = new Date(Date.parse(createdAt) + ttlSeconds * 1000).toISOString()
        db.prepare(`INSERT INTO import_review_publication_requests (
          id, paper_id, revision_id, approval_id, source_digest, candidate_digest,
          visible_structure_digest, analysis_digest, bundle_digest, renderer_build_id,
          secret_hash, requested_by, amp_thread_id, state, created_at, expires_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)`)
          .run(requestId, paperId, revision.id, approval?.approvalId || null,
            revision.sourceDigest, revision.candidateDigest, revision.visibleStructureDigest,
            revision.manifest.analysisDigest || '', revision.bundleDigest,
            revision.rendererBuildId, secretHash, requestedBy, ampThreadId,
            createdAt, expiresAt, createdAt)
        const result = publicationRequestRow(db, db.prepare(
          'SELECT * FROM import_review_publication_requests WHERE id = ?',
        ).get(requestId))
        db.exec('COMMIT')
        return result
      } catch (error) { db.exec('ROLLBACK'); throw error }
    })
  }

  function publicationRequest(requestId, actor = null) {
    return withDb(false, (db) => {
      const result = publicationRequestRow(db, db.prepare(
        'SELECT * FROM import_review_publication_requests WHERE id = ?',
      ).get(requestId))
      if (!result) throw storeError('IMPORT_REVIEW_PUBLICATION_REQUEST_NOT_FOUND', 'Publication request not found', 404)
      if (actor && result.requestedBy !== actor) throw storeError('IMPORT_REVIEW_PUBLICATION_REQUEST_FORBIDDEN', 'Publication request belongs to another Agent', 403)
      return result
    })
  }

  function grantPublicationRequest(requestId, actor) {
    return grantWith(directGates, requestId, actor)
  }

  async function grantPublicationRequestAsync(requestId, actor) {
    const revisionId = withDb(false, db => db.prepare(
      'SELECT revision_id FROM import_review_publication_requests WHERE id = ?').get(requestId))?.revision_id
    const revision = revisionId ? getRevision(revisionId) : null
    if (!revision?.finalizedAt) return grantPublicationRequest(requestId, actor) // refused before any check
    return checkedWrite('grant', { files: revision, plan: () => ({ revision, options: { subject: true } }) }, gates => grantWith(gates, requestId, actor))
  }

  function grantWith(gates, requestId, actor) {
    return gates.write((db) => {
      db.exec('BEGIN IMMEDIATE')
      try {
        gates.entered()
        const row = db.prepare('SELECT * FROM import_review_publication_requests WHERE id = ?').get(requestId)
        if (!row) throw storeError('IMPORT_REVIEW_PUBLICATION_REQUEST_NOT_FOUND', 'Publication request not found', 404)
        if (row.state !== 'pending') throw storeError('IMPORT_REVIEW_PUBLICATION_REQUEST_NOT_PENDING', 'Publication request is not pending')
        if (Date.parse(row.expires_at) <= Date.now()) throw storeError('IMPORT_REVIEW_PUBLICATION_REQUEST_EXPIRED', 'Publication request expired', 410)
        const revision = revisionRow(db.prepare('SELECT * FROM import_review_revisions WHERE id = ?').get(row.revision_id))
        assertCurrentApprovedRevision(db, row.paper_id, revision.approval, { reconciliation: true, gates })
        if (revision.rendererBuildId !== row.renderer_build_id || revision.bundleDigest !== row.bundle_digest
          || revision.sourceDigest !== row.source_digest || revision.candidateDigest !== row.candidate_digest
          || revision.visibleStructureDigest !== row.visible_structure_digest
          || (revision.manifest.analysisDigest || '') !== row.analysis_digest
          || !row.approval_id || revision.approval?.approvalId !== row.approval_id) {
          throw storeError('IMPORT_REVIEW_PUBLICATION_REQUEST_STALE', 'Publication request no longer matches the exact approval')
        }
        assertSealedSubject(db, revision, gates.evidence())
        const timestamp = nowIso()
        db.prepare(`UPDATE import_review_publication_requests SET state = 'granted',
          approval_id = ?, granted_by = ?, granted_at = ?, updated_at = ? WHERE id = ? AND state = 'pending'`)
          .run(revision.approval.approvalId, requiredString(actor, 'actor', 200), timestamp, timestamp, requestId)
        const result = publicationRequestRow(db, db.prepare('SELECT * FROM import_review_publication_requests WHERE id = ?').get(requestId))
        db.exec('COMMIT')
        return result
      } catch (error) { db.exec('ROLLBACK'); throw error }
    })
  }

  function revokePublicationRequest(requestId, actor) {
    return withDb(true, (db) => {
      db.exec('BEGIN IMMEDIATE')
      try {
        const row = db.prepare('SELECT * FROM import_review_publication_requests WHERE id = ?').get(requestId)
        if (!row) throw storeError('IMPORT_REVIEW_PUBLICATION_REQUEST_NOT_FOUND', 'Publication request not found', 404)
        if (!['pending', 'granted'].includes(row.state)) throw storeError('IMPORT_REVIEW_PUBLICATION_REQUEST_NOT_REVOCABLE', 'Publication request is not revocable')
        const timestamp = nowIso()
        const changed = db.prepare(`UPDATE import_review_publication_requests SET state = 'revoked',
          revoked_by = ?, revoked_at = ?, updated_at = ? WHERE id = ? AND state IN ('pending','granted')`)
          .run(requiredString(actor, 'actor', 200), timestamp, timestamp, requestId)
        if (changed.changes !== 1) throw storeError('IMPORT_REVIEW_PUBLICATION_REQUEST_NOT_REVOCABLE', 'Publication request is not revocable')
        const result = publicationRequestRow(db, db.prepare('SELECT * FROM import_review_publication_requests WHERE id = ?').get(requestId))
        db.exec('COMMIT')
        return result
      } catch (error) { db.exec('ROLLBACK'); throw error }
    })
  }

  function beginScopedPromotion(paperId, requestId, secretHash, actor, operation = null) {
    const principal = requiredString(actor, 'actor', 200)
    return withDb(true, (db) => {
      db.exec('BEGIN IMMEDIATE')
      try {
        const execution = operationForExecution(db, operation, paperId, principal)
        const row = db.prepare('SELECT * FROM import_review_publication_requests WHERE id = ?').get(requestId)
        if (!row || row.paper_id !== paperId || row.requested_by !== principal || (execution
          ? execution.mode !== 'scoped' || execution.request_id !== requestId
            || promotionVisibility(execution.expected) !== 'public'
            || execution.expected.grantDigest !== publicationGrantDigest(row)
          : !SHA256.test(secretHash || '') || row.secret_hash !== secretHash)) {
          throw storeError('IMPORT_REVIEW_PUBLICATION_REQUEST_FORBIDDEN', 'Publication request capability is invalid', 403)
        }
        if (row.state === 'consumed') {
          const request = publicationRequestRow(db, row)
          linkPromotionOperation(db, operation, request.promotion)
          db.exec('COMMIT')
          return { action: 'consumed', promotion: request.promotion }
        }
        if (row.state !== 'granted') throw storeError('IMPORT_REVIEW_PUBLICATION_GRANT_REQUIRED', 'Exact Owner publication grant is required', 403)
        if (Date.parse(row.expires_at) <= Date.now()) throw storeError('IMPORT_REVIEW_PUBLICATION_REQUEST_EXPIRED', 'Publication request expired', 410)
        const revision = revisionRow(db.prepare('SELECT * FROM import_review_revisions WHERE id = ?').get(row.revision_id))
        const expected = revision?.approval
        if (!expected || expected.approvalId !== row.approval_id || revision.bundleDigest !== row.bundle_digest || revision.rendererBuildId !== row.renderer_build_id) {
          throw storeError('IMPORT_REVIEW_PUBLICATION_REQUEST_STALE', 'Publication request approval or renderer drifted')
        }
        assertPaperNotShipping(db, paperId)
        const checked = assertCurrentApprovedRevision(db, paperId, expected)
        const existing = db.prepare('SELECT id FROM import_review_promotions WHERE approval_id = ?').get(expected.approvalId)
        if (existing) {
          throw storeError('IMPORT_REVIEW_PUBLICATION_ALREADY_ATTEMPTED', 'This approval already has a retained promotion; inspect its status, do not create another attempt')
        }
        const timestamp = nowIso()
        const promotionId = `promotion-${randomUUID()}`
        const guardId = `ship-guard-${randomUUID()}`
        db.prepare(`INSERT INTO import_review_shipping_guards
          (id, paper_id, revision_id, approval_id, acquired_by, acquired_at) VALUES (?, ?, ?, ?, ?, ?)`)
          .run(guardId, paperId, checked.revision.id, checked.approval.approvalId, `publication-request:${requestId}`, timestamp)
        db.prepare(`INSERT INTO import_review_promotions (
          id, paper_id, revision_id, approval_id, source_digest, candidate_digest,
          visible_structure_digest, analysis_digest, bundle_digest, guard_id, state,
          requested_by, requested_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'publishing', ?, ?, ?)`)
          .run(promotionId, paperId, checked.revision.id, checked.approval.approvalId,
            checked.approval.sourceDigest, checked.approval.candidateDigest,
            checked.approval.visibleStructureDigest, checked.approval.analysisDigest || '',
            checked.approval.bundleDigest, guardId, `publication-request:${requestId}`, timestamp, timestamp)
        db.prepare(`UPDATE import_review_publication_requests SET state = 'consumed',
          consumed_at = ?, promotion_id = ?, updated_at = ? WHERE id = ?`)
          .run(timestamp, promotionId, timestamp, requestId)
        const promotion = promotionRow(db, db.prepare('SELECT * FROM import_review_promotions WHERE id = ?').get(promotionId))
        linkPromotionOperation(db, operation, promotion)
        db.exec('COMMIT')
        return { action: 'publish', promotion, contentBinding: checked.compatibility }
      } catch (error) { db.exec('ROLLBACK'); throw error }
    })
  }

  // Internal publication capability: the durable shipping guard freezes Review
  // mutations; the final synchronous writer runs inside this write transaction.
  // Never hold SQLite across the asynchronous blob archive.
  function withPromotionContentGuard(paperId, promotionId, expected, callback, publicOperationId = null) {
    return withDb(true, db => {
      db.exec('BEGIN IMMEDIATE')
      try {
        const promotion = promotionRow(db, db.prepare(
          'SELECT * FROM import_review_promotions WHERE id = ? AND paper_id = ?',
        ).get(promotionId, paperId))
        const guard = shippingGuardRow(db.prepare(
          'SELECT * FROM import_review_shipping_guards WHERE paper_id = ?',
        ).get(paperId))
        const operation = publicOperationId ? readPromotionOperation(db, publicOperationId) : null
        const checked = publicOperationId
          ? operation?.expected.intent === 'promote_public' && operation.promotion_id === promotionId
            && operation.worker_pid === process.pid && ['running', 'unknown'].includes(operation.state)
            && checkedPublicPromotionSource(db, paperId, operation)
          : promotion?.state === 'publishing'
        if (!checked || !guard || guard.id !== (operation ? publicPromotionGuardId(operation.id) : promotion.guardId)
          || guard.revisionId !== promotion.revisionId || guard.approvalId !== promotion.approvalId
          || (operation && guard.acquiredBy !== operation.actor)) {
          throw storeError('IMPORT_REVIEW_PROMOTION_GUARD_MISSING', 'Promotion guard changed')
        }
        const { revision, compatibility } = operation ? checked : assertCurrentApprovedRevision(db, paperId, promotion)
        // An unavailable content check uses precisely the old renderer guard.
        // Freeze the same Review rows across the asynchronous archive; never
        // manufacture or persist a subject from the current projection.
        if (compatibility.fallback) {
          const binding = {
            guard: 'legacy_renderer', rendererBuildId: currentRendererBuildId(),
            tokenDigest: digestJson({
              paper: db.prepare('SELECT * FROM import_review_papers WHERE paper_id = ?').get(paperId),
              revision: db.prepare('SELECT * FROM import_review_revisions WHERE id = ?').get(revision.id),
              preview: db.prepare('SELECT * FROM import_review_product_previews WHERE revision_id = ?').get(revision.id) || null,
              files: db.prepare('SELECT * FROM import_review_files WHERE revision_id = ? ORDER BY path').all(revision.id),
              confirmations: db.prepare('SELECT * FROM import_review_media_confirmations WHERE paper_id = ? ORDER BY rowid').all(paperId),
              issues: db.prepare('SELECT * FROM import_review_issues WHERE paper_id = ? ORDER BY rowid').all(paperId),
              guard,
            }),
          }
          if (expected?.tokenDigest && (expected.guard !== binding.guard
            || expected.rendererBuildId !== binding.rendererBuildId || expected.tokenDigest !== binding.tokenDigest)) {
            throw Object.assign(storeError('IMPORT_REVIEW_PUBLICATION_CONTENT_REJECTED', 'Legacy Review guard changed'),
              { reasonCode: 'CAS_CHANGED' })
          }
          // A context prepared under a definitive subject cannot silently
          // downgrade after archive or during the final writer callback.
          if (expected?.subjectDigest && expected.guard !== 'legacy_renderer') {
            throw Object.assign(storeError('IMPORT_REVIEW_PUBLICATION_CONTENT_REJECTED', 'Publication guard mode changed'),
              { reasonCode: expected.targetBuildId && compatibility.targetBuildId
                && expected.targetBuildId !== compatibility.targetBuildId ? 'TARGET_CHANGED'
                : compatibility.reasonCode === 'TARGET_IDENTITY_PENDING' ? 'TARGET_IDENTITY_PENDING' : 'CAS_CHANGED' })
          }
          const value = callback({ subject: null, binding, revision, promotion, compatibility })
          if (value instanceof Promise) throw storeError('REVIEW_TRANSACTION_ASYNC', 'Publication guard must remain synchronous')
          db.exec('COMMIT')
          return value
        }
        if (expected?.guard === 'legacy_renderer' && expected.tokenDigest) {
          throw Object.assign(storeError('IMPORT_REVIEW_PUBLICATION_CONTENT_REJECTED', 'Publication guard mode changed'),
            { reasonCode: 'CAS_CHANGED' })
        }
        const target = compatibility.sealedPublicationManifestDigest
          ? { targetBuildId: compatibility.sealedPublicationManifestDigest } : targetBuild()
        if (expected && target.targetBuildId !== expected.targetBuildId) {
          const error = storeError('IMPORT_REVIEW_PUBLICATION_CONTENT_REJECTED', 'Publication target changed during preparation')
          error.reasonCode = 'TARGET_CHANGED'
          throw error
        }
        const baseline = storedSubject(db, revision.id)
        if (!baseline || baseline.row.subject_digest !== compatibility.subjectDigest) {
          throw Object.assign(storeError('IMPORT_REVIEW_PUBLICATION_CONTENT_REJECTED', 'Publication subject is missing or untrusted'),
            { reasonCode: 'BASELINE_UNTRUSTED' })
        }
        const preview = db.prepare('SELECT * FROM import_review_product_previews WHERE revision_id = ?').get(revision.id)
        let trustedPreview = false
        try {
          trustedPreview = preview?.bundle_digest === revision.bundleDigest
            && preview.renderer_build_id === revision.rendererBuildId
            && preview.payload_digest === baseline.row.consumer_digest
            && digestJson(JSON.parse(preview.payload_json)) === baseline.row.consumer_digest
        } catch { /* Malformed persisted evidence is never replaced with a fresh preview. */ }
        if (!trustedPreview) {
          const error = storeError('IMPORT_REVIEW_PUBLICATION_CONTENT_REJECTED', 'Stored preview no longer matches the original Review subject')
          error.reasonCode = 'BASELINE_UNTRUSTED'
          throw error
        }
        const binding = {
          subjectDigest: baseline.row.subject_digest, targetBuildId: target.targetBuildId,
          comparatorVersion: compatibility.comparatorVersion,
          tokenDigest: digestJson({
            paper: db.prepare('SELECT * FROM import_review_papers WHERE paper_id = ?').get(paperId),
            revision: db.prepare('SELECT * FROM import_review_revisions WHERE id = ?').get(revision.id),
            preview,
            files: db.prepare('SELECT * FROM import_review_files WHERE revision_id = ? ORDER BY path').all(revision.id),
            confirmations: db.prepare('SELECT * FROM import_review_media_confirmations WHERE paper_id = ? ORDER BY rowid').all(paperId),
            issues: db.prepare('SELECT * FROM import_review_issues WHERE paper_id = ? ORDER BY rowid').all(paperId),
            guard,
          }),
        }
        if (expected && (['subjectDigest', 'targetBuildId', 'comparatorVersion'].some(key => binding[key] !== expected[key])
          || (expected.tokenDigest && binding.tokenDigest !== expected.tokenDigest))) {
          const error = storeError('IMPORT_REVIEW_PUBLICATION_CONTENT_REJECTED', 'Publication Review or target changed')
          error.reasonCode = binding.targetBuildId !== expected.targetBuildId ? 'TARGET_CHANGED' : 'CAS_CHANGED'
          throw error
        }
        let sealedPublicationProof = null
        if (compatibility.sealedPublicationManifestDigest) {
          sealedPublicationProof = Object.freeze({})
          liveSealedPublicationProofs.set(sealedPublicationProof, {
            manifestDigest: compatibility.sealedPublicationManifestDigest,
            previewDigest: preview.payload_digest, revisionId: revision.id,
            paperId: revision.paperId, approvalId: promotion.approvalId,
            bundleDigest: revision.bundleDigest, sourceDigest: revision.sourceDigest, candidateDigest: revision.candidateDigest,
          })
        }
        const value = callback({ subject: baseline.subject, binding, revision, promotion, sealedPublicationProof })
        if (value instanceof Promise) throw storeError('REVIEW_TRANSACTION_ASYNC', 'Publication guard must remain synchronous')
        db.exec('COMMIT')
        return value
      } catch (error) {
        if (db.isTransaction) db.exec('ROLLBACK')
        if (error.code === 'REVIEW_TARGET_IDENTITY_PENDING') {
          Object.assign(error, { code: 'IMPORT_REVIEW_PUBLICATION_CONTENT_REJECTED',
            reasonCode: 'TARGET_IDENTITY_PENDING',
            compatibility: { result: 'pending', reasonCode: 'TARGET_IDENTITY_PENDING', pending: true } })
        }
        if (error.code === 'IMPORT_REVIEW_RENDERER_STALE' && error.compatibility) {
          error.code = 'IMPORT_REVIEW_PUBLICATION_CONTENT_REJECTED'
        }
        throw error
      }
    })
  }

  function recordPromotionTarget(paperId, promotionId, input) {
    const assetVersion = Number(input?.assetVersion)
    const versionName = requiredString(input?.versionName, 'versionName', 30)
    const canonicalPublicationDigest = requiredString(
      input?.canonicalPublicationDigest,
      'canonicalPublicationDigest',
      160,
    )
    if (
      !Number.isInteger(assetVersion)
      || assetVersion < 1
      || versionName !== `v${assetVersion}`
      || !SHA256.test(canonicalPublicationDigest)
    ) {
      throw storeError('IMPORT_REVIEW_PROMOTION_TARGET_INVALID', 'Promotion target is invalid', 400)
    }
    return withDb(true, (db) => {
      db.exec('BEGIN IMMEDIATE')
      try {
        const promotion = promotionRow(db, db.prepare(`
          SELECT * FROM import_review_promotions WHERE id = ? AND paper_id = ?
        `).get(promotionId, paperId))
        if (!promotion || promotion.state !== 'publishing') {
          throw storeError('IMPORT_REVIEW_PROMOTION_NOT_PUBLISHING', 'Promotion is not active')
        }
        const guard = shippingGuardRow(db.prepare(`
          SELECT * FROM import_review_shipping_guards WHERE paper_id = ?
        `).get(paperId))
        if (!guard || guard.id !== promotion.guardId) {
          throw storeError('IMPORT_REVIEW_PROMOTION_GUARD_MISSING', 'Promotion guard is missing')
        }
        if (promotion.assetVersion !== null) {
          if (
            promotion.assetVersion !== assetVersion
            || promotion.versionName !== versionName
            || promotion.canonicalPublicationDigest !== canonicalPublicationDigest
          ) {
            throw storeError(
              'IMPORT_REVIEW_PROMOTION_TARGET_CONFLICT',
              'Promotion retry derived a different immutable publication target',
            )
          }
          db.exec('COMMIT')
          return promotion
        }
        const updatedAt = nowIso()
        db.prepare(`
          UPDATE import_review_promotions
          SET asset_version = ?, version_name = ?, canonical_publication_digest = ?, updated_at = ?
          WHERE id = ?
        `).run(
          assetVersion,
          versionName,
          canonicalPublicationDigest,
          updatedAt,
          promotionId,
        )
        const updated = promotionRow(db, db.prepare(`
          SELECT * FROM import_review_promotions WHERE id = ?
        `).get(promotionId))
        db.exec('COMMIT')
        return updated
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      }
    })
  }

  function markPromotionPublished(paperId, promotionId, input) {
    const publishedAt = nowIso()
    return withDb(true, (db) => {
      db.exec('BEGIN IMMEDIATE')
      try {
        const promotion = promotionRow(db, db.prepare(`
          SELECT * FROM import_review_promotions WHERE id = ? AND paper_id = ?
        `).get(promotionId, paperId))
        if (!promotion) throw storeError('IMPORT_REVIEW_PROMOTION_NOT_FOUND', 'Promotion not found', 404)
        const publicationDigest = requiredString(
          promotion.importProfile
            ? input?.paragraphSummariesPublicationDigest
            : input?.analysisPublicationDigest,
          promotion.importProfile
            ? 'paragraphSummariesPublicationDigest'
            : 'analysisPublicationDigest',
          160,
        )
        if (!SHA256.test(publicationDigest)) {
          throw storeError('IMPORT_REVIEW_DIGEST_INVALID', 'Published artifact digest is invalid', 400)
        }
        if (promotion.state === 'published') {
          const storedDigest = promotion.importProfile
            ? promotion.paragraphSummariesPublicationDigest
            : promotion.analysisPublicationDigest
          if (storedDigest !== publicationDigest) {
            throw storeError(
              'IMPORT_REVIEW_PROMOTION_IDENTITY_MISMATCH',
              'Published analysis digest differs from immutable receipt',
            )
          }
          db.exec('COMMIT')
          return promotion
        }
        if (
          promotion.state !== 'publishing'
          || promotion.assetVersion === null
          || !promotion.canonicalPublicationDigest
        ) {
          throw storeError('IMPORT_REVIEW_PROMOTION_NOT_PUBLISHING', 'Promotion target is incomplete')
        }
        assertCurrentApprovedRevision(db, paperId, promotion, { reconciliation: true })
        const guard = shippingGuardRow(db.prepare(`
          SELECT * FROM import_review_shipping_guards WHERE paper_id = ?
        `).get(paperId))
        if (!guard || guard.id !== promotion.guardId) {
          throw storeError('IMPORT_REVIEW_PROMOTION_GUARD_MISSING', 'Promotion guard is missing')
        }
        db.prepare(`
          UPDATE import_review_promotions
          SET state = 'published', analysis_publication_digest = ?, published_at = ?, updated_at = ?
          WHERE id = ?
        `).run(publicationDigest, publishedAt, publishedAt, promotionId)
        db.prepare(`DELETE FROM import_review_shipping_guards WHERE id = ?`)
          .run(promotion.guardId)
        const updated = promotionRow(db, db.prepare(`
          SELECT * FROM import_review_promotions WHERE id = ?
        `).get(promotionId))
        db.exec('COMMIT')
        return updated
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      }
    })
  }

  function markPromotionFailed(paperId, promotionId, input) {
    const failureCode = requiredString(input?.failureCode, 'failureCode', 160)
    const failureMessage = requiredString(input?.failureMessage, 'failureMessage', 1000)
    const failedAt = nowIso()
    return withDb(true, (db) => {
      db.exec('BEGIN IMMEDIATE')
      try {
        const promotion = promotionRow(db, db.prepare(`
          SELECT * FROM import_review_promotions WHERE id = ? AND paper_id = ?
        `).get(promotionId, paperId))
        if (!promotion) throw storeError('IMPORT_REVIEW_PROMOTION_NOT_FOUND', 'Promotion not found', 404)
        if (promotion.state === 'published') {
          throw storeError('IMPORT_REVIEW_PROMOTION_ALREADY_PUBLISHED', 'Published promotion cannot fail')
        }
        if (promotion.state === 'failed') {
          db.exec('COMMIT')
          return promotion
        }
        const guard = shippingGuardRow(db.prepare(`
          SELECT * FROM import_review_shipping_guards WHERE paper_id = ?
        `).get(paperId))
        if (!guard || guard.id !== promotion.guardId) {
          throw storeError('IMPORT_REVIEW_PROMOTION_GUARD_MISSING', 'Promotion guard is missing')
        }
        db.prepare(`
          UPDATE import_review_promotions
          SET state = 'failed', failure_code = ?, failure_message = ?, failed_at = ?, updated_at = ?
          WHERE id = ?
        `).run(failureCode, failureMessage, failedAt, failedAt, promotionId)
        db.prepare(`DELETE FROM import_review_shipping_guards WHERE id = ?`)
          .run(promotion.guardId)
        const updated = promotionRow(db, db.prepare(`
          SELECT * FROM import_review_promotions WHERE id = ?
        `).get(promotionId))
        db.exec('COMMIT')
        return updated
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      }
    })
  }

  function agentPaperStatus(paperId) {
    return agentPaperStatusWith(paperId, revisionId => withDb(false, db => readReviewSubjectBackfillStatus(db, revisionId)))
  }

  // The progress of the whole database reads thousands of scattered pages, so the thread counts it. It is diagnostics
  // only: with the thread down or slow the status still answers, with null there.
  async function agentPaperStatusAsync(paperId) {
    const status = agentPaperStatusWith(paperId, () => null)
    let timer
    status.subjectBackfill = await Promise.race([
      reviewEvidence.subjectBackfillStatus(status.latestRevisionId).catch(error => {
        console.warn(JSON.stringify({ event: 'review-backfill-status-unavailable', code: error.code ?? null, message: error.message }))
        return null
      }),
      new Promise(resolve => { timer = setTimeout(resolve, BACKFILL_STATUS_WAIT_MS, null) }),
    ]).finally(() => clearTimeout(timer))
    return status
  }

  function agentPaperStatusWith(paperId, subjectBackfill) {
    // Probe consumes status credentials only. Retain already cached diagnostics,
    // but never enter projection/file/subject validation from a status request.
    const detail = paperDetail(paperId, { cachedProjectionOnly: true })
    return {
      paperId: detail.paperId,
      paperName: detail.paperName,
      discussionThreadId: detail.discussionThreadId,
      latestRevisionId: detail.latestRevisionId,
      latest: detail.latest,
      revisions: detail.revisions,
      issues: detail.issues,
      issueMessages: detail.issueMessages,
      files: detail.files,
      visibleStructure: detail.visibleStructure,
      sourceVisuals: detail.sourceVisuals,
      sourceProvenance: detail.sourceProvenance,
      ocrReview: detail.ocrReview,
      ocrCorrectionReport: detail.ocrCorrectionReport,
      historicalOcrReport: detail.historicalOcrReport,
      ocrCorrectionReportBinding: detail.ocrCorrectionReportBinding,
      promotion: detail.promotion,
      rendererStale: detail.rendererStale,
      compatibility: detail.compatibility,
      subjectBackfill: subjectBackfill(detail.latestRevisionId),
      unresolvedCount: detail.unresolvedCount,
      approval: detail.latest?.reviewKind === 'candidate'
        && detail.latest.state === 'approved'
        ? detail.latest.approval
        : null,
      ocrConfirmation: detail.latest?.reviewKind === 'ocr'
        && detail.latest.state === 'approved'
        ? detail.latest.approval
        : null,
    }
  }

  function acquireShippingGuard(paperId, input, actor) {
    return acquireShippingGuardWith(directGates, paperId, input, actor)
  }

  async function acquireShippingGuardAsync(paperId, input, actor) {
    const revision = getRevision(String(input?.revisionId ?? ''))
    if (!revision?.approval || revision.reviewKind !== 'candidate') {
      return acquireShippingGuard(paperId, input, actor) // refused before any check
    }
    return checkedWrite('shipping-guard', { files: revision, plan: () => ({ revision, options: { subject: true } }) },
      gates => acquireShippingGuardWith(gates, paperId, input, actor))
  }

  function acquireShippingGuardWith(gates, paperId, input, actor) {
    const publicPaper = input?.importProfile === 'public-paper-v1'
    const expected = {
      approvalId: requiredString(input?.approvalId, 'approvalId', 100),
      revisionId: requiredString(input?.revisionId, 'revisionId', 100),
      sourceDigest: requiredString(input?.sourceDigest, 'sourceDigest', 160),
      candidateDigest: requiredString(input?.candidateDigest, 'candidateDigest', 160),
      visibleStructureDigest: requiredString(
        input?.visibleStructureDigest,
        'visibleStructureDigest',
        160,
      ),
      ...(publicPaper
        ? {
            importProfile: input.importProfile,
            paragraphSummariesDigest: requiredString(input?.paragraphSummariesDigest, 'paragraphSummariesDigest', 160),
            publicSearchMetadataDigest: input.publicSearchMetadataDigest == null ? undefined
              : requiredString(input.publicSearchMetadataDigest, 'publicSearchMetadataDigest', 160),
            ...(input?.analysisDigest
              ? { analysisDigest: requiredString(input.analysisDigest, 'analysisDigest', 160) }
              : {}),
          }
        : { analysisDigest: requiredString(input?.analysisDigest, 'analysisDigest', 160) }),
      bundleDigest: requiredString(input?.bundleDigest, 'bundleDigest', 160),
    }
    const acquiredAt = nowIso()
    return gates.write((db) => {
      db.exec('BEGIN IMMEDIATE')
      try {
        gates.entered()
        assertPaperNotShipping(db, paperId)
        const paper = db.prepare(`
          SELECT latest_revision_id FROM import_review_papers WHERE paper_id = ?
        `).get(paperId)
        if (!paper) throw storeError('IMPORT_REVIEW_NOT_FOUND', 'Paper not found', 404)
        const revision = revisionRow(db.prepare(`
          SELECT * FROM import_review_revisions WHERE id = ? AND paper_id = ?
        `).get(paper.latest_revision_id, paperId))
        const approval = revision?.approval
        if (
          revision?.state !== 'approved'
          || revision.reviewKind !== 'candidate'
          || revision.id !== expected.revisionId
          || !approval
          || approval.rendererBuildId !== revision.rendererBuildId
        ) {
          throw storeError(
            'IMPORT_REVIEW_SHIPPING_GUARD_STALE',
            'Only the current approved revision can be frozen for shipping',
          )
        }
        assertReviewCompatible(db, revision, null, gates.evidence())
        for (const key of [
          'approvalId',
          'revisionId',
          'sourceDigest',
          'candidateDigest',
          'visibleStructureDigest',
          ...(expected.importProfile
            ? ['importProfile', 'paragraphSummariesDigest', 'publicSearchMetadataDigest']
            : ['analysisDigest']),
          ...(expected.importProfile && expected.analysisDigest ? ['analysisDigest'] : []),
          'bundleDigest',
        ]) {
          if (approval[key] !== expected[key]) {
            throw storeError(
              'IMPORT_REVIEW_SHIPPING_GUARD_STALE',
              `Shipping guard ${key} does not match current approval`,
            )
          }
        }
        const unresolvedCount = Number(db.prepare(`
          SELECT COUNT(*) AS count FROM import_review_issues
          WHERE paper_id = ? AND state IN ('open', 'fixed_pending_review')
        `).get(paperId).count)
        if (unresolvedCount > 0) {
          throw storeError('IMPORT_REVIEW_ISSUES_UNRESOLVED', 'Unresolved issues block shipping')
        }
        gates.files(db, revision)
        const guard = {
          id: `ship-guard-${randomUUID()}`,
          paperId,
          revisionId: revision.id,
          approvalId: approval.approvalId,
          acquiredBy: requiredString(actor, 'actor', 200),
          acquiredAt,
        }
        db.prepare(`
          INSERT INTO import_review_shipping_guards (
            id, paper_id, revision_id, approval_id, acquired_by, acquired_at
          ) VALUES (?, ?, ?, ?, ?, ?)
        `).run(
          guard.id,
          guard.paperId,
          guard.revisionId,
          guard.approvalId,
          guard.acquiredBy,
          guard.acquiredAt,
        )
        db.exec('COMMIT')
        return guard
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      }
    })
  }

  function releaseShippingGuard(paperId, guardId, actor) {
    return withDb(true, (db) => {
      db.exec('BEGIN IMMEDIATE')
      try {
        const guard = shippingGuardRow(db.prepare(`
          SELECT * FROM import_review_shipping_guards WHERE paper_id = ?
        `).get(paperId))
        if (!guard) {
          db.exec('COMMIT')
          return { released: false }
        }
        if (guard.id.startsWith('promote-guard-') || guard.id !== guardId || guard.acquiredBy !== actor) {
          throw storeError(
            'IMPORT_REVIEW_SHIPPING_GUARD_MISMATCH',
            'Shipping guard can only be released by its acquiring Agent',
            403,
          )
        }
        const promotion = promotionRow(db, db.prepare(`
          SELECT * FROM import_review_promotions
          WHERE guard_id = ? AND state = 'publishing'
        `).get(guardId))
        if (promotion) {
          const failedAt = nowIso()
          db.prepare(`
            UPDATE import_review_promotions
            SET state = 'failed', failure_code = 'IMPORT_REVIEW_PROMOTION_ABORTED',
                failure_message = ?, failed_at = ?, updated_at = ?
            WHERE id = ?
          `).run(
            'Promotion was explicitly aborted after the old process and production state were inspected',
            failedAt,
            failedAt,
            promotion.promotionId,
          )
          db.prepare('DELETE FROM import_review_shipping_guards WHERE id = ?').run(guardId)
          const updated = promotionRow(db, db.prepare(`
            SELECT * FROM import_review_promotions WHERE id = ?
          `).get(promotion.promotionId))
          db.exec('COMMIT')
          return { released: true, promotion: updated }
        }
        db.prepare('DELETE FROM import_review_shipping_guards WHERE id = ?').run(guardId)
        db.exec('COMMIT')
        return { released: true }
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      }
    })
  }

  function recordAgentHardPublication(entry) {
    return withDb(true, db => {
      const now = new Date().toISOString()
      // One row per revision: requested before the publication starts, then its outcome.
      db.prepare(`INSERT INTO import_review_agent_hard_publications
        (paper_id, revision_id, operation_id, actor, status, classification_json, walk_report_sha256, walk_report_json, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(paper_id, revision_id) DO UPDATE SET
          status = excluded.status,
          classification_json = excluded.classification_json, walk_report_sha256 = excluded.walk_report_sha256,
          walk_report_json = excluded.walk_report_json,
          operation_id = coalesce(excluded.operation_id, operation_id), updated_at = excluded.updated_at
        -- A published receipt is final: later calls never rewrite what the Owner reviews.
        WHERE import_review_agent_hard_publications.status NOT IN ('published', 'idempotent')`).run(
        entry.paperId, entry.revisionId, entry.operationId ?? null, entry.actor, entry.status,
        JSON.stringify(entry.classification), entry.walkReportSha256, JSON.stringify(entry.walkReport), now, now)
    })
  }

  function agentHardPublications({ since } = {}) {
    return withDb(false, db => db.prepare(`SELECT * FROM import_review_agent_hard_publications
      WHERE updated_at >= ? ORDER BY updated_at DESC LIMIT 200`).all(since || '1970-01-01').map(row => ({
      operationId: row.operation_id, paperId: row.paper_id, revisionId: row.revision_id, actor: row.actor,
      status: row.status, classification: JSON.parse(row.classification_json),
      walkReportSha256: row.walk_report_sha256, walkReport: JSON.parse(row.walk_report_json),
      createdAt: row.created_at, updatedAt: row.updated_at,
    })))
  }

  function recordPaperWithdrawal({ paperId, versionName, publicationDigest, actor }) {
    return withDb(true, db => db.prepare(`INSERT OR IGNORE INTO import_review_paper_withdrawals
      (paper_id, version_name, publication_digest, actor, created_at) VALUES (?, ?, ?, ?, ?)`).run(
      paperId, versionName, publicationDigest, String(actor || 'owner').slice(0, 200), new Date().toISOString()))
  }

  // Take-offline guard: a withdrawal flips the bank row to staff and leaves no public row there,
  // so the review store's history is what says a paper was ever public.
  function paperWasEverPublic(paperId) {
    return withDb(false, db => Boolean(db.prepare(`SELECT 1 FROM import_review_promotions
      WHERE paper_id = ? AND target_visibility = 'public' AND state = 'published'
      UNION ALL SELECT 1 FROM import_review_paper_withdrawals WHERE paper_id = ? LIMIT 1`).get(paperId, paperId)))
  }

  function paperWithdrawal(paperId, versionName, publicationDigest) {
    const row = withDb(false, db => db.prepare(`SELECT * FROM import_review_paper_withdrawals
      WHERE paper_id = ? AND version_name = ? AND publication_digest = ?`).get(paperId, versionName, publicationDigest))
    return row ? { paperId, versionName, actor: row.actor, createdAt: row.created_at } : null
  }

  return {
    recordPaperWithdrawal,
    paperWasEverPublic,
    paperWithdrawal,
    recordAgentHardPublication,
    agentHardPublications,
    createRevisionUpload,
    finalizeUploadedRevision,
    beginFileUpload,
    acquireShippingGuard,
    acquireShippingGuardAsync,
    addIssueMessage,
    addIssueMessageAsync,
    approveRevision,
    approveRevisionAsync,
    ready: targetBuild.ready,
    compatibilityForRevision,
    agentPaperStatus,
    agentPaperStatusAsync,
    preparePromotionOperation,
    beginPublicPromotion,
    currentPublicationReceipts,
    operationPromotion,
    beginPromotion,
    beginScopedPromotion,
    completeFileUpload,
    confirmOcrRevision,
    confirmUploadedOcrRevision,
    confirmMediaDerivation,
    createIssue,
    createIssueAsync,
    createRevision,
    fileForUpload,
    voidUpload,
    finalizeRevision,
    getRevision,
    latestPromotion,
    promotionForApproval(paperId, approvalId) {
      return withDb(false, db => promotionRow(db, db.prepare(
        'SELECT * FROM import_review_promotions WHERE paper_id = ? AND approval_id = ?',
      ).get(paperId, approvalId)))
    },
    linkDiscussionThread,
    listAwaitingCandidateRevisions,
    agentPaperAssetForRevision,
    agentMediaForRevision,
    agentRevisionIdsForGroup,
    listPapers,
    listPapersAsync,
    markPromotionFailed,
    markPromotionPublished,
    mintExternalListeningPublicationProof,
    mediaConfirmation,
    paperDetail,
    paperDetailAsync,
    detailViewForRevision,
    revisionTask,
    revisionTaskSource,
    cacheStats,
    prepareProductPreview,
    productPreviewForRevision,
    productPreviewForRevisionAsync,
    assertPdfsMayFollowForPublication,
    compareRevisionPrints,
    originalReviewEvidenceForRevision,
    sealedPublicationCommitmentForRevision,
    projectionForRevision,
    publishedReview,
    productReviewSummary,
    publicationRequest,
    grantPublicationRequest,
    grantPublicationRequestAsync,
    registerPublicationRequest,
    registerPublicationRequestAsync,
    revokePublicationRequest,
    recordPromotionTarget,
    withPromotionContentGuard,
    releaseShippingGuard,
    verifiedFileForRead,
    openVerifiedFile,
    readVerifiedFile,
    revisionDirectory,
    updateIssue,
    updateIssueAsync,
    uploadStatus,
  }
}
