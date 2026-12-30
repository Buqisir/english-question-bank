import { existsSync, readFileSync } from 'node:fs'
import { agentSoftPublishInput, assertShippableApproval } from './agentSoftPublish.mjs'
import { prepareAgentHardPublication } from './agentHardPublish.mjs'
import path from 'node:path'
import { restoreSealedReviewPublication } from './sealedPublication.mjs'
import { matchesPublicPromotionSource, promotionOperationError, publicPromotionOutcome } from './promotionOperationStore.mjs'

import {
  createFileSystemCanonicalPublicationStore,
  loadCanonicalOnlyConsumers,
} from '../paper-canonical/publication.mjs'
import {
  materializeNck1CanonicalRequest,
} from '../paper-canonical/nck1MaterializationCanonicalRequest.mjs'
import {
  publishUniversalNck1Import,
  assertPaperImportVisibility,
  promoteStaffPaperToPublic,
  recoverInterruptedPaperImportPublish,
  takeStaffPaperOffline,
  withdrawPublicPaperToStaff,
} from '../paper-import/publisher.mjs'
import {
  assertPaperImportAnalysisSidecars,
  assertPaperImportParagraphSummaries,
  assertPaperImportPublicSearchMetadata,
  assertPaperImportPaginationPlan,
  assertPaperImportSourceReferences,
} from '../paper-import/storage.mjs'
import { buildProductPreviewPayload } from './reviewSubject.mjs'
import { packFromForPublication } from '../paper-import/pdfUpgradePack.mjs'
import { reviewProjectionForTrustedBaseline } from './reviewComparisonProjection.mjs'
import { reviewContentDifferences } from './reviewCompatibility.mjs'
import { inspectSealedReviewFiles } from './sealedReviewFiles.mjs'
import { digestJson, sha256 } from '../../shared/paper-canonical/stable.mjs'
import { PAPER_PAGINATION_PLAN_FILE_NAME } from '../paper-import/paginationPlan.mjs'
import { readSourceReferencePublication } from '../paper-import/sourceReferencePublication.mjs'
import { sourceReferenceFigureEntries } from '../paper-import/sourceReferenceImages.mjs'
import { readPublishedProducts } from '../paper-import/frozenProducts.mjs'
import { archiveReviewFiles, configuredBlobStore } from '../paper-import/blobStore.mjs'
import {
  buildNck1CompatibilityPackage,
  buildNck1SealedReviewProjection,
} from './revisionProjection.mjs'
import { markPublicationStep } from '../paper-canonical/publicationSteps.mjs'

function promotionError(code, message, status = 409) {
  const error = new Error(message)
  error.code = code
  error.status = status
  return error
}

function tableExists(db, name) {
  return Boolean(db.prepare(`
    SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?
  `).get(name))
}

function readJson(filePath, label) {
  if (!existsSync(filePath)) {
    throw promotionError('IMPORT_REVIEW_PROMOTION_ARTIFACT_MISSING', `${label} is missing`)
  }
  try {
    return JSON.parse(readFileSync(filePath, 'utf8'))
  } catch {
    throw promotionError('IMPORT_REVIEW_PROMOTION_ARTIFACT_INVALID', `${label} is invalid`)
  }
}

// This is evidence for reconciling an existing target, never a new publish
// package. It uses the original preview/subject and exact sealed bytes only.
function originalPromotionEvidence(store, revision, { allowProjection = true } = {}) {
  const commitment = store.sealedPublicationCommitmentForRevision(revision.id)
  if (commitment) return restoreSealedReviewPublication({
    directory: store.revisionDirectory(revision.id), revision, ...commitment,
  }).packageData
  let original
  try { original = store.originalReviewEvidenceForRevision(revision.id) } catch (error) {
    if (!allowProjection) throw error
    const compatibility = store.compatibilityForRevision(revision.id)
    if (!compatibility.fallback || !compatibility.eligible) throw error
    // The pre-fix reconciliation path derives the package from the sealed
    // revision only after the old renderer/file/projection guards pass.
    const { projection } = store.projectionForRevision(revision.id)
    return buildNck1CompatibilityPackage({
      config: projection.config, manifest: projection.manifest,
      materialization: projection.materialization, sourceProvenance: projection.sourceProvenance,
      answerCorrections: projection.answerCorrections, answerCorrectionsJson: projection.answerCorrectionsJson,
      sourceAssetVersion: projection.candidate.interpretation.sourceAssetVersion,
      analysisSidecars: projection.analysisSidecars, paragraphSummariesBytes: projection.paragraphSummariesBytes,
      publicSearchMetadataBytes: projection.publicSearchMetadataBytes, sourceReferencesBytes: projection.sourceReferencesBytes,
      sourceReferenceFigureFiles: projection.sourceReferenceFigureFiles,
      frozenProducts: projection.frozenProducts, paginationPlan: projection.paginationPlan,
      paginationBindingIdentity: projection,
    })
  }
  const { preview, subject } = original
  const bytes = relativePath => {
    const file = revision.manifest.files.find(file => file.path === relativePath)
    if (!file) return null
    const value = readFileSync(store.verifiedFileForRead(revision.id, relativePath).filePath)
    if (value.length !== file.byteLength || sha256(value) !== file.sha256) {
      throw promotionError('IMPORT_REVIEW_FILE_DIGEST_MISMATCH', 'Original promotion evidence changed')
    }
    return value
  }
  const planBytes = bytes(PAPER_PAGINATION_PLAN_FILE_NAME)
  const paginationPlan = planBytes ? JSON.parse(planBytes) : null
  return {
    paperAsset: preview.paperAsset,
    ...Object.fromEntries([
      ['readingAnalysis', 'reading-choice-analysis-v1.json'],
      ['scAnalysis', 'seven-choices-analysis-v1.json'],
      ['clozeAnalysis', 'cloze-analysis-v1.json'],
      ['grammarFillAnalysis', 'grammar-fill-analysis-v1.json'],
      ['writingAnalysis', 'writing-analysis-v1.json'],
      ['listeningAnalysis', 'listening-analysis-v1.json'],
    ].map(([key, file]) => [key, preview.analysisSidecars[file] || null])),
    paragraphSummariesBytes: bytes('paragraph-summaries-v1.json'),
    publicSearchMetadataBytes: bytes('public-search-metadata-v1.json'),
    sourceReferencesBytes: bytes('source-references-v1.json'),
    ...sourceReferenceFigureEntries(revision.manifest.files, bytes),
    frozenProducts: subject.components.products?.manifestFile
      ? { digest: subject.components.products.manifestFile.sha256 } : null,
    paginationPlan,
    paginationPlanBinding: {
      schemaVersion: 'paper-pagination-binding-v1', paperId: revision.paperId,
      sourceDigest: revision.sourceDigest, candidateDigest: revision.candidateDigest,
      canonicalSourceDigest: null, planDigest: paginationPlan ? digestJson(paginationPlan) : null,
    },
  }
}

function promotionTargetAbsent({ db, paperAssetsDir, promotion }) {
  if (!Number.isSafeInteger(promotion.assetVersion) || promotion.assetVersion < 1
    || promotion.versionName !== `v${promotion.assetVersion}`) return false
  const paperDir = path.join(paperAssetsDir, promotion.paperId)
  if (existsSync(path.join(paperDir, '.latest-swap.json'))
    || existsSync(path.join(paperDir, 'versions', promotion.versionName))) return false
  for (const [table, column] of [
    ['paper_asset_versions', 'asset_version'],
    ['canonical_paper_publications', 'source_asset_version'],
  ]) {
    if (tableExists(db, table) && db.prepare(`
      SELECT 1 FROM ${table} WHERE paper_id = ? AND (${column} = ? OR version_name = ?)
    `).get(promotion.paperId, promotion.assetVersion, promotion.versionName)) return false
  }
  if (promotion.targetVisibility === 'staff') return true
  const latestDir = path.join(paperDir, 'latest')
  if (!existsSync(latestDir)) return true
  const latest = readJson(path.join(latestDir, 'paper-asset.json'), 'previous latest paper asset')?.paper
  return latest?.paperId === promotion.paperId
    && Number.isSafeInteger(latest.assetVersion) && latest.assetVersion > 0
    && latest.assetVersion < promotion.assetVersion
}

function inspectCommittedPromotion({ db, paperAssetsDir, promotion, packageData }) {
  if (
    promotion.assetVersion === null
    || !promotion.versionName
    || !promotion.canonicalPublicationDigest
  ) return null
  if (
    !tableExists(db, 'canonical_paper_publications')
    || !tableExists(db, 'paper_asset_versions')
  ) return null
  const rows = db.prepare(`
    SELECT *
    FROM canonical_paper_publications
    WHERE paper_id = ? AND is_current = 1
  `).all(promotion.paperId)
  if (rows.length > 1) {
    throw promotionError('IMPORT_REVIEW_PROMOTION_COMMITTED_IDENTITY_CONFLICT', 'Promotion has ambiguous Canonical current rows')
  }
  const canonical = rows[0]
  if (!canonical) return null
  const expected = {
    paperId: promotion.paperId,
    versionName: promotion.versionName,
    sourceAssetVersion: promotion.assetVersion,
    publicationDigest: promotion.canonicalPublicationDigest,
  }
  if (
    canonical.paper_id !== expected.paperId
    || canonical.version_name !== expected.versionName
    || Number(canonical.source_asset_version) !== expected.sourceAssetVersion
    || canonical.publication_digest !== expected.publicationDigest
    || (Object.hasOwn(canonical, 'visibility') ? canonical.visibility : 'public') !== (promotion.targetVisibility ?? 'public')
  ) {
    const target = db.prepare(`
      SELECT status FROM paper_asset_versions
      WHERE paper_id = ? AND asset_version = ?
    `).get(promotion.paperId, promotion.assetVersion)
    if (target) {
      throw promotionError(
        'IMPORT_REVIEW_PROMOTION_COMMITTED_IDENTITY_CONFLICT',
        'Promotion target exists but is not the exact Canonical current publication',
      )
    }
    return null
  }
  const asset = db.prepare(`
    SELECT asset_version, version_name, status
    FROM paper_asset_versions
    WHERE paper_id = ? AND asset_version = ?
  `).get(promotion.paperId, promotion.assetVersion)
  if (
    !asset
    || Number(asset.asset_version) !== promotion.assetVersion
    || asset.version_name !== promotion.versionName
    || asset.status !== 'published'
  ) {
    throw promotionError(
      'IMPORT_REVIEW_PROMOTION_ASSET_IDENTITY_CONFLICT',
      'Canonical current publication has no matching published paper asset',
    )
  }
  const versionDir = path.join(
    paperAssetsDir,
    promotion.paperId,
    'versions',
    promotion.versionName,
  )
  const latestDir = path.join(paperAssetsDir, promotion.paperId, 'latest')
  const staff = promotion.targetVisibility === 'staff'
  const versionPublicationDigest = promotion.importProfile
    ? assertPaperImportPublicSearchMetadata({ baseDir: versionDir, packageData })
    : assertPaperImportAnalysisSidecars({
        baseDir: versionDir,
        packageData,
        version: promotion.assetVersion,
      })
  const latestPublicationDigest = staff ? versionPublicationDigest : promotion.importProfile
    ? assertPaperImportPublicSearchMetadata({ baseDir: latestDir, packageData })
    : assertPaperImportAnalysisSidecars({
        baseDir: latestDir,
        packageData,
        version: promotion.assetVersion,
      })
  if (promotion.importProfile && promotion.analysisDigest) {
    for (const baseDir of staff ? [versionDir] : [versionDir, latestDir]) {
      assertPaperImportAnalysisSidecars({ baseDir, packageData, version: promotion.assetVersion })
    }
  }
  const versionPlanDigest = assertPaperImportPaginationPlan({ baseDir: versionDir, packageData })
  const latestPlanDigest = staff ? versionPlanDigest : assertPaperImportPaginationPlan({ baseDir: latestDir, packageData })
  if (versionPlanDigest !== latestPlanDigest) {
    throw promotionError(
      'IMPORT_REVIEW_PROMOTION_PAGINATION_IDENTITY_CONFLICT',
      'Version and latest pagination plans disagree',
    )
  }
  if (versionPublicationDigest !== latestPublicationDigest) {
    throw promotionError(
      'IMPORT_REVIEW_PROMOTION_ARTIFACT_IDENTITY_CONFLICT',
      'Version and latest publication artifact digests disagree',
    )
  }
  const assetDir = staff ? versionDir : latestDir
  const publishedAsset = readJson(path.join(assetDir, 'paper-asset.json'), 'published paper asset')
  if (
    publishedAsset?.paper?.paperId !== promotion.paperId
    || Number(publishedAsset?.paper?.assetVersion) !== promotion.assetVersion
  ) {
    throw promotionError(
      'IMPORT_REVIEW_PROMOTION_ASSET_IDENTITY_CONFLICT',
      'Published paper asset differs from the promotion target',
    )
  }
  const consumers = loadCanonicalOnlyConsumers({
    ref: expected,
    store: createFileSystemCanonicalPublicationStore({ rootDir: paperAssetsDir, db }),
  })
  const products = readPublishedProducts({ db, paperAssetsDir, consumption: Object.values(consumers)[0],
    required: Boolean(packageData.frozenProducts) })
  if (products?.digest !== packageData.frozenProducts?.digest) {
    throw promotionError('IMPORT_REVIEW_PROMOTION_PRODUCT_CONFLICT', 'Published PDFs differ from the approved Review')
  }
  readSourceReferencePublication({ db, paperAssetsDir, consumption: Object.values(consumers)[0],
    expected: packageData.sourceReferencesBytes ? {
      approvalId: promotion.approvalId, revisionId: promotion.revisionId, bundleDigest: promotion.bundleDigest,
      sourceDigest: promotion.sourceDigest, candidateDigest: promotion.candidateDigest,
      sourceReferencesDigest: sha256(packageData.sourceReferencesBytes),
    } : null })
  assertPaperImportSourceReferences({ baseDir: versionDir, packageData })
  if (!staff) assertPaperImportSourceReferences({ baseDir: latestDir, packageData })
  return promotion.importProfile
    ? { paragraphSummariesPublicationDigest: versionPublicationDigest, consumers }
    : { analysisPublicationDigest: versionPublicationDigest, consumers }
}

function failureFromResult(result) {
  const diagnostic = result?.canonicalAdmission?.diagnostics?.[0]
    || result?.validation?.blockingIssues?.[0]
  return {
    failureCode: diagnostic?.code || `IMPORT_REVIEW_PROMOTION_${String(result?.status || 'FAILED').toUpperCase()}`,
    failureMessage: String(
      diagnostic?.message || `Single-paper publisher returned ${result?.status || 'failure'}`,
    ).slice(0, 1000),
  }
}

// End the complete projection/materialization activation before archiving or
// entering publisher. Only the second (or non-archiving) pass owns write inputs.
function preparePromotionContent({ store, paperId, promotion, revision, reviewRootDir, contentBinding, fileStorage }) {
  const sealedPublicationCommitment = store.sealedPublicationCommitmentForRevision(revision.id)
  if (sealedPublicationCommitment) {
    return store.withPromotionContentGuard(paperId, promotion.promotionId, contentBinding, context => {
      const restored = restoreSealedReviewPublication({
        directory: reviewRootDir, revision, ...sealedPublicationCommitment,
      })
      const archiveRequired = Boolean(restored.packageData.frozenProducts && !fileStorage)
      return { context, binding: context.binding, archiveRequired, packageData: restored.packageData,
        sealedPublicationCommitment, profileIdentity: restored.manifest.importProfile ? {
          importProfile: restored.manifest.importProfile,
          paragraphSummariesDigest: revision.manifest.paragraphSummariesDigest,
          publicSearchMetadataDigest: revision.manifest.publicSearchMetadataDigest,
        } : {} }
    })
  }
  const projection = buildNck1SealedReviewProjection(reviewRootDir, revision, {
    requireAnalyses: true, expectedCandidateDigest: revision.candidateDigest,
  })
  const materialized = materializeNck1CanonicalRequest(projection.sourceInput, {
    schemaVersion: 'teacher-confirmation-v1',
    candidateDigest: promotion.candidateDigest,
    sourceDigest: promotion.sourceDigest,
    confirmed: true,
  })
  const packageData = buildNck1CompatibilityPackage({
    config: projection.config,
    manifest: projection.manifest,
    materialization: projection.materialization,
    answerCorrections: projection.answerCorrections,
    answerCorrectionsJson: projection.answerCorrectionsJson,
    sourceProvenance: projection.sourceProvenance,
    sourceAssetVersion: projection.candidate.interpretation.sourceAssetVersion,
    analysisSidecars: projection.analysisSidecars,
    paragraphSummariesBytes: projection.paragraphSummariesBytes,
    publicSearchMetadataBytes: projection.publicSearchMetadataBytes,
    sourceReferencesBytes: projection.sourceReferencesBytes,
    sourceReferenceFigureFiles: projection.sourceReferenceFigureFiles,
    frozenProducts: projection.frozenProducts,
    paginationPlan: projection.paginationPlan,
    paginationBindingIdentity: projection,
  })
  const context = store.withPromotionContentGuard(paperId, promotion.promotionId, contentBinding, value => {
    const differences = value.subject ? reviewContentDifferences(value.subject.components.consumer,
      buildProductPreviewPayload(revision, reviewProjectionForTrustedBaseline(value.subject, projection))).differences : []
    const evidence = inspectSealedReviewFiles(reviewRootDir, revision.manifest.files)
    const changed = evidence.find(file => {
      const expected = revision.manifest.files.find(item => item.path === file.path)
      return file.sha256 !== expected.sha256 || file.byteLength !== expected.byteLength
    })
    if (changed || differences.length) {
      const error = promotionError('IMPORT_REVIEW_PUBLICATION_CONTENT_REJECTED', 'Projected content differs from the approved Review')
      error.reasonCode = changed ? 'SEALED_FILE_CHANGED' : 'SUBJECT_CHANGED'
      error.publicationNotWritten = true
      throw error
    }
    return value
  })
  const archiveRequired = Boolean(projection.frozenProducts && !fileStorage)
  if (archiveRequired) return { binding: context.binding, archiveRequired }
  return {
    context, archiveRequired, packageData, canonicalRequest: materialized.request,
    profileIdentity: projection.importProfile ? {
      importProfile: projection.importProfile,
      paragraphSummariesDigest: projection.paragraphSummariesDigest,
      publicSearchMetadataDigest: projection.publicSearchMetadataDigest,
    } : {},
  }
}

export function createSinglePaperPromotionService({
  getStore,
  openDatabase,
  paperAssetsDir,
  publish = publishUniversalNck1Import,
  afterPublish = null,
  blobStore = null,
}) {
  function publicPromotion(row, operationIds, action, promotion, revision) {
    const store = getStore()
    if (promotion?.paperId !== row.paper_id || !matchesPublicPromotionSource(promotion, row.expected)
      || revision?.rendererBuildId !== row.expected.rendererBuildId) throw promotionOperationError('UNKNOWN', row.id)
    const packageData = originalPromotionEvidence(store, revision, { allowProjection: false })
    const db = openDatabase({ readOnly: action === 'inspect' })
    try {
      return promoteStaffPaperToPublic({ db, paperAssetsDir, paperId: row.paper_id, expected: row.expected,
        operationIds, action, verify(visibility) {
          const exact = visibility === 'staff' ? promotion : { ...promotion, targetVisibility: 'public' }
          const committed = inspectCommittedPromotion({ db, paperAssetsDir, promotion: exact, packageData })
          const digest = committed?.paragraphSummariesPublicationDigest ?? committed?.analysisPublicationDigest
          if (!committed || digest !== (promotion.paragraphSummariesPublicationDigest ?? promotion.analysisPublicationDigest)) {
            throw promotionOperationError('UNKNOWN', row.id)
          }
        } })
    } finally { db.close() }
  }

  function execute(paperId, begun, fileStorage = null, contentBinding = null) {
      if (fileStorage) markPublicationStep('archive')
      contentBinding ||= begun.contentBinding
      const store = getStore()
      let promotion = begun.promotion
      if (begun.action === 'consumed') {
        return { status: promotion?.state || 'consumed', promotion }
      }
      const revision = store.getRevision(promotion.revisionId)
      if (
        revision.paperId !== paperId
        || revision.reviewKind !== 'candidate'
        || revision.state !== 'approved'
      ) {
        throw promotionError(
          'IMPORT_REVIEW_PROMOTION_STALE',
          'Promotion revision is no longer the exact approved Candidate',
        )
      }
      const reviewRootDir = store.revisionDirectory(revision.id)
      const db = openDatabase({ readOnly: false })
      try {
        const targetVisibility = promotion.targetVisibility ?? 'public'
        const staff = targetVisibility === 'staff'
        assertPaperImportVisibility(db, paperId, targetVisibility)
        // The durable target is recorded before publisher writes. Bound targets
        // are also reconciled when a previous rollback already removed its journal.
        let uncommitted = promotion.assetVersion === null
          && !existsSync(path.join(paperAssetsDir, paperId, '.latest-swap.json'))
        const evidence = promotion.assetVersion !== null ? originalPromotionEvidence(store, revision) : null
        if (promotion.assetVersion !== null) {
          const recovery = recoverInterruptedPaperImportPublish({
            db,
            paperAssetsDir,
            paperId,
            staffTarget: staff ? promotion : null,
            validateCommittedAssets(targetVersion) {
              if (targetVersion !== promotion.assetVersion) {
                throw promotionError(
                  'IMPORT_REVIEW_PROMOTION_RECOVERY_TARGET_CONFLICT',
                  'Publisher journal target differs from the durable promotion target',
                )
              }
              const versionDir = path.join(paperAssetsDir, paperId, 'versions', promotion.versionName)
              const dirs = staff ? [versionDir] : [versionDir, path.join(paperAssetsDir, paperId, 'latest')]
              for (const baseDir of dirs) {
                if (promotion.importProfile) {
                  assertPaperImportParagraphSummaries({ baseDir, packageData: evidence })
                  assertPaperImportPublicSearchMetadata({ baseDir, packageData: evidence })
                }
                if (!promotion.importProfile || promotion.analysisDigest) {
                  assertPaperImportAnalysisSidecars({
                    baseDir,
                    packageData: evidence,
                    version: promotion.assetVersion,
                  })
                }
                assertPaperImportPaginationPlan({ baseDir, packageData: evidence })
                assertPaperImportSourceReferences({ baseDir, packageData: evidence })
              }
              // This runs before the publisher clears committed journal evidence.
              inspectCommittedPromotion({ db, paperAssetsDir, promotion, packageData: evidence })
            },
          })
          if (
            recovery.targetVersion !== undefined
            && recovery.targetVersion !== promotion.assetVersion
          ) {
            throw promotionError(
              'IMPORT_REVIEW_PROMOTION_RECOVERY_TARGET_CONFLICT',
              'Recovered publisher journal differs from the durable promotion target',
            )
          }
          uncommitted = recovery.recovered === true
        }
        const committed = inspectCommittedPromotion({
          db,
          paperAssetsDir,
          promotion,
          packageData: evidence,
        })
        if (committed) {
          const receipt = store.markPromotionPublished(paperId, promotion.promotionId, committed)
          return { status: 'idempotent', promotion: receipt, consumers: committed.consumers }
        }
        if (staff && !uncommitted && !promotionTargetAbsent({ db, paperAssetsDir, promotion })) {
          throw promotionError('IMPORT_REVIEW_PROMOTION_RECOVERY_TARGET_CONFLICT', 'Cannot reconcile the exact staff publication target')
        }
        if (begun.action === 'resume' && begun.requireCurrentEqual
          && (uncommitted || promotionTargetAbsent({ db, paperAssetsDir, promotion }))) {
          // beginPromotion matched the guard and linked this worker operation;
          // markPromotionFailed rechecks that same guard before releasing it.
          const compatibility = store.compatibilityForRevision(revision.id)
          if (compatibility.result !== 'equal' || compatibility.pending) {
            const failure = { failureCode: compatibility.reasonCode || 'NOT_CHECKED',
              failureMessage: '旧发布未提交或已安全回滚。请再次明确重试，核验当前内容后发布。' }
            const receipt = store.markPromotionFailed(paperId, promotion.promotionId, failure)
            return { status: 'failed', promotion: receipt, failure }
          }
        }
        // Reconciliation cannot authorize a new write. Require current content
        // eligibility before running any current projection or compiler.
        store.withPromotionContentGuard(paperId, promotion.promotionId, contentBinding, ({ subject, compatibility }) => {
          if (begun.requireCurrentEqual && !subject) {
            throw Object.assign(promotionError('IMPORT_REVIEW_PUBLICATION_COMPATIBILITY_REJECTED',
              '本次核验未完成，未发布。请稍后重试。', 503), { compatibility, retryable: true })
          }
        })
        markPublicationStep('begin')
        // BUB-766: before anything is written. A target already recorded means this same revision passed here before.
        if (promotion.assetVersion === null) store.assertPdfsMayFollowForPublication(revision.id)
        const { context, binding, archiveRequired, packageData, canonicalRequest, profileIdentity,
          sealedPublicationCommitment } = preparePromotionContent({
          store, paperId, promotion, revision, reviewRootDir, contentBinding, fileStorage,
        })
        markPublicationStep(fileStorage ? 'prepare_again' : 'prepare')
        const externalListeningReviewProof = sealedPublicationCommitment ? null
          : store.mintExternalListeningPublicationProof(paperId, promotion)
        // The first context is captured before the asynchronous archive. A
        // second pass must match it exactly, including target and confirmations.
        if (archiveRequired) {
          return archiveReviewFiles({ rootDir: reviewRootDir, manifest: revision.manifest,
            blobStore: blobStore || configuredBlobStore() })
            .then(storage => execute(paperId, begun, storage, binding))
        }
        const pdfPackFrom = packFromForPublication(db, { paperId, revisionId: revision.id, compare: store.compareRevisionPrints })
        markPublicationStep('pdf_pack')
        const result = publish({
          ...(pdfPackFrom ? { pdfPackFrom } : {}),
          targetVisibility,
          sealedPublicationProof: context.sealedPublicationProof,
          approvedReviewSubject: context.subject,
          legacyRendererBuildId: context.binding.guard === 'legacy_renderer' ? context.binding.rendererBuildId : null,
          withPreparedReviewSubject(snapshot, write) {
            return store.withPromotionContentGuard(paperId, promotion.promotionId, context.binding, current => {
              if (current.promotion.assetVersion !== snapshot.version
                || current.promotion.targetVisibility !== targetVisibility
                || current.promotion.canonicalPublicationDigest !== snapshot.admission.sealed.manifest.publicationDigest
                || snapshot.reviewGuard !== (current.subject ? 'content_binding' : 'legacy_renderer')) {
                const error = promotionError('IMPORT_REVIEW_PUBLICATION_CONTENT_REJECTED', 'Prepared publication target changed')
                error.reasonCode = 'CAS_CHANGED'
                throw error
              }
              return write()
            })
          },
          reviewRootDir,
          approvedManifest: revision.manifest,
          fileStorage,
          approvedIdentity: {
            ...promotion,
            approvedBy: revision.approval?.approvedBy,
            approvedAt: revision.approval?.approvedAt,
            rendererBuildId: revision.rendererBuildId,
            ...profileIdentity,
          },
          canonicalRequest,
          sealedPublicationCommitment,
          externalListeningReviewProof,
          db,
          paperAssetsDir,
          onPrepared(target) {
            promotion = store.recordPromotionTarget(
              paperId,
              promotion.promotionId,
              target,
            )
          },
        })
        if (!result.ok) {
          const failure = failureFromResult(result)
          const receipt = store.markPromotionFailed(
            paperId,
            promotion.promotionId,
            failure,
          )
          return { status: 'failed', promotion: receipt, failure }
        }
        if (afterPublish) afterPublish({ result, promotion })
        const committedAfterPublish = inspectCommittedPromotion({
          db,
          paperAssetsDir,
          promotion,
          packageData,
        })
        if (!committedAfterPublish) {
          throw promotionError(
            'IMPORT_REVIEW_PROMOTION_COMMIT_MISSING',
            'Publisher returned success without the exact committed promotion target',
          )
        }
        markPublicationStep('final_check')
        const receipt = store.markPromotionPublished(
          paperId,
          promotion.promotionId,
          committedAfterPublish,
        )
        markPublicationStep('receipt')
        return {
          status: result.status === 'idempotent' ? 'idempotent' : 'published',
          promotion: receipt,
          consumers: committedAfterPublish.consumers,
        }
      } catch (error) {
        if (error.code === 'IMPORT_REVIEW_PROMOTION_VISIBILITY_CONFLICT'
          && error.publicationNotWritten && promotion.assetVersion === null) {
          const failure = { failureCode: error.code, failureMessage: error.message }
          const receipt = store.markPromotionFailed(paperId, promotion.promotionId, failure)
          return { status: 'failed', promotion: receipt, failure }
        }
        if ((error.code === 'IMPORT_REVIEW_SEALED_PUBLICATION_INVALID' || error.code?.startsWith('PDF_FOLLOW_'))
          && error.publicationNotWritten === true && promotion.assetVersion === null) {
          const failure = { failureCode: error.code, failureMessage: error.message }
          const receipt = store.markPromotionFailed(paperId, promotion.promotionId, failure)
          return { status: 'failed', promotion: receipt, failure }
        }
        // Only a comparator's explicit pre-write rejection proves this attempt
        // wrote no assets. Races, I/O failures and lost responses retain the
        // publishing state/guard for reconciliation.
        if (error.code === 'IMPORT_REVIEW_PUBLICATION_CONTENT_REJECTED' && error.publicationNotWritten === true) {
          try {
            store.markPromotionFailed(paperId, promotion.promotionId, {
              failureCode: error.reasonCode, failureMessage: error.message,
            })
          } catch {
            // Preserve both the original rejection and any still-held guard.
          }
        }
        throw error
      } finally {
        db.close()
      }
  }
  const service = {
    inspectPublicPromotion(row, operationIds) {
      const store = getStore()
      const promotion = store.operationPromotion(row.expected.sourcePromotionId)
      return publicPromotion(row, operationIds, 'inspect', promotion, store.getRevision(row.revision_id))
        ? publicPromotionOutcome(row) : null
    },
    promotePublic(row, execution) {
      const store = getStore()
      const ancestors = store.beginPublicPromotion(row.paper_id, row.actor, execution)
      return store.withPromotionContentGuard(row.paper_id, row.expected.sourcePromotionId, null, ({ promotion, revision }) => {
        publicPromotion(row, ancestors, row.mode === 'retry_ship' ? 'recover' : 'publish', promotion, revision)
        return publicPromotionOutcome(row)
      }, row.id)
    },
    // Read-only, independent reconciliation. In particular this MUST NOT call
    // recoverInterruptedPaperImportPublish (which can mutate journal/files).
    inspectReceipt(paperId, promotionId) {
      const store = getStore()
      const promotion = store.operationPromotion(promotionId)
      if (!promotion || promotion.paperId !== paperId || promotion.state !== 'published') return null
      const revision = store.getRevision(promotion.revisionId)
      const db = openDatabase({ readOnly: true })
      try {
        const committed = inspectCommittedPromotion({ db, paperAssetsDir, promotion,
          packageData: originalPromotionEvidence(store, revision) })
        return committed ? { status: 'idempotent', promotion } : null
      } finally { db.close() }
    },
    promoteOwner(paperId, revisionId, input, actor, operation = null) {
      const store = getStore()
      const detail = store.paperDetail(paperId, { includeProjection: false })
      const revision = detail.latest
      if (input?.intent !== 'publish') {
        throw promotionError('IMPORT_REVIEW_PROMOTION_INTENT_INVALID', '请明确确认发布这份卷。', 400)
      }
      if (!revision || revision.id !== revisionId || revision.reviewKind !== 'candidate'
        || revision.bundleDigest !== input.bundleDigest
        || revision.rendererBuildId !== input.rendererBuildId) {
        throw promotionError('IMPORT_REVIEW_PROMOTION_STALE', '待审版本已变化，请刷新并查看当前版本。')
      }
      // A second click is a status read, never a recovery authorization. Keep
      // interrupted/failed attempts and their guards for explicit reconciliation.
      if (detail.promotion?.revisionId === revisionId) {
        if (detail.promotion.targetVisibility !== (input.targetVisibility ?? 'public')) {
          throw promotionError('IMPORT_REVIEW_PROMOTION_VISIBILITY_CONFLICT', '发布目标与原回执不同。')
        }
        return { status: detail.promotion.state, promotion: detail.promotion }
      }
      const approval = revision.approval || store.approveRevision(paperId, revisionId, {
        bundleDigest: input.bundleDigest,
        ...(input.targetVisibility === 'staff' ? { approvalTarget: 'staff' } : {}),
        ...(revision.manifest.importProfile ? {
          approvalScope: revision.manifest.analysisDigest ? 'layout_and_analysis' : 'layout_only',
        } : {}),
      }, actor)
      // Both calls are synchronous until the durable guard is acquired. The
      // store rechecks latest revision, content compatibility, approval and issues in its
      // transaction, including races with another process.
      return execute(paperId, { ...store.beginPromotion(paperId, {
        ...approval, intent: 'ship', targetVisibility: input.targetVisibility,
      }, actor, operation),
        requireCurrentEqual: Boolean(operation) })
    },
    promoteAgentSoft(paperId, revisionId, input, actor, operation = null) {
      const expected = agentSoftPublishInput(input)
      // Refuse a public paper before promoteOwner records an approval or a staff
      // receipt, which would block the Owner's later public publication of it.
      const db = openDatabase({ readOnly: true })
      try { assertPaperImportVisibility(db, paperId, 'staff') } finally { db.close() }
      return service.promoteOwner(paperId, revisionId, expected, actor, operation)
    },
    async promoteAgentHard(paperId, revisionId, input, actor) {
      const prepared = await prepareAgentHardPublication({ store: getStore(), openDatabase, paperId, revisionId, input, actor })
      const bank = openDatabase({ readOnly: true })
      try { prepared.precondition(bank) } finally { bank.close() }
      let result
      try { result = await service.promoteOwner(paperId, revisionId, prepared.publish, actor) }
      catch (error) { await prepared.settle({ status: error.code || 'failed', operationId: error.operationId }); throw error }
      await prepared.settle(result)
      return { ...result, classification: prepared.classification }
    },
    // Spec S7 withdrawal, for in-process services. Production runs it in the worker
    // service under the review-compatibility leader; here the bank write lock serializes it.
    withdraw(paperId, input, actor) {
      const { expectedVersion, confirm } = input || {}
      if (confirm !== true || typeof expectedVersion !== 'string' || !/^v[1-9]\d*$/u.test(expectedVersion)) {
        throw Object.assign(new Error('Invalid or unconfirmed withdrawal'), { status: 400 })
      }
      const db = openDatabase({ readOnly: false })
      let result
      try { result = withdrawPublicPaperToStaff({ db, paperAssetsDir, paperId, expectedVersion }) } finally { db.close() }
      if (result.status === 'withdrawn' || (result.status === 'unchanged'
        && getStore().latestPromotion?.(paperId)?.versionName === result.versionName
        && getStore().latestPromotion(paperId).targetVisibility === 'public')) {
        getStore().recordPaperWithdrawal?.({ paperId, versionName: result.versionName,
          publicationDigest: result.publicationDigest, actor })
      }
      return { paperId, ...result }
    },
    // Owner take-offline of a never-public soft publication, for in-process services.
    takeOffline(paperId, input) {
      const { expectedVersion, confirm } = input || {}
      if (confirm !== true || typeof expectedVersion !== 'string' || !/^v[1-9]\d*$/u.test(expectedVersion)) {
        throw Object.assign(new Error('Invalid or unconfirmed take-offline'), { status: 400 })
      }
      if (getStore().paperWasEverPublic?.(paperId) !== false) {
        throw Object.assign(new Error('这张卷公开过，不能撤下，请用回滚或撤回。'),
          { code: 'IMPORT_REVIEW_OFFLINE_WAS_PUBLIC', status: 409 })
      }
      const db = openDatabase({ readOnly: false })
      try { return { paperId, ...takeStaffPaperOffline({ db, paperAssetsDir, paperId, expectedVersion }) } } finally { db.close() }
    },
    promote(paperId, input, actor, operation = null) {
      const store = getStore()
      if (!operation) assertShippableApproval(store, input)
      return execute(paperId, { ...store.beginPromotion(paperId, input, actor, operation),
        requireCurrentEqual: Boolean(operation) })
    },
    promoteScoped(paperId, requestId, secretHash, actor, operation = null) {
      const store = getStore()
      return execute(paperId, { ...store.beginScopedPromotion(paperId, requestId, secretHash, actor, operation),
        requireCurrentEqual: Boolean(operation) })
    },
  }
  return service
}
