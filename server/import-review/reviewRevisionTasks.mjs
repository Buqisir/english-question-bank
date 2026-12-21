// What each Review preview route needs from a revision's projection, computed
// where the projection lives (the projection worker, or in-process when the
// full projection is already cached). Only identity fields plus the task's
// result cross back to the event loop. See reviewDetailView.mjs for the
// 2026-12-07 incident that motivated moving these off the main thread.
import { existsSync, readFileSync } from 'node:fs'
import { sha256 } from '../../shared/paper-canonical/stable.mjs'
import { buildCompanionAnalysisHtml } from '../exports/companionAnalysisRenderer.mjs'
import { rasterPdfRegion } from '../paper-canonical/pdfRegionRaster.mjs'
import { cropNck1SourceImage } from '../paper-import/nck1ImageSourceBundle.mjs'
import { buildPrintHtml } from '../print-renderer.mjs'
import { IDENTITY_FIELDS, projectionDetailView } from './reviewDetailView.mjs'
import { reviewPrintHtml } from './reviewPagination.mjs'
import { buildImportReviewProjection, buildNck1SealedReviewProjection, resolveReviewFile } from './revisionProjection.mjs'

// reviewPrintHtml + renderReviewFixedEdition read only these fields.
export const PRINT_PARTS = ['paperName', 'consumption', 'paperAsset', 'paginationPlan', 'paginationPlanDigest', 'paginationSlotBindings']
// Fixed editions/PDF need these besides the print HTML (built by 'printHtml').
export const FIXED_EDITION_PARTS = ['paginationPlan', 'paginationPlanDigest', 'paginationSlotBindings']
// reviewPaginationMetadata reads only these fields.
export const PAGINATION_PARTS = ['config', 'paginationPlan', 'paginationPlanDigest', 'paginationSlotBindings',
  'sourceReferences', 'sourceReferencesDigest']

// The store's default projector for a stored revision: the projection worker
// and the PDF upgrade-pack child (BUB-553) build the same projection.
export function projectStoredRevisionFiles(directory, revision) {
  const options = { reviewKind: revision.reviewKind, requireAnalyses: false, expectedCandidateDigest: revision.candidateDigest }
  return revision.reviewKind === 'candidate'
    ? buildNck1SealedReviewProjection(directory, revision, options)
    : buildImportReviewProjection(directory, options)
}

function taskError(code, message, status) {
  return Object.assign(new Error(message), { code, status })
}

function identity(projection) {
  const value = {}
  for (const key of IDENTITY_FIELDS) if (Object.hasOwn(projection, key)) value[key] = projection[key]
  return value
}

function pick(projection, keys, mediaId) {
  const value = {}
  for (const key of keys) {
    if (!Object.hasOwn(projection, key)) continue
    value[key] = key === 'mediaDerivations' && mediaId !== undefined
      ? (projection.mediaDerivations || []).filter(item => item.mediaId === mediaId)
      : projection[key]
  }
  return value
}

function sourceVisualImage(projection, directory, visualId) {
  const visual = projection.sourceVisuals?.find((candidate) => candidate.visualId === visualId)
  if (!visual) throw taskError('IMPORT_REVIEW_SOURCE_VISUAL_NOT_FOUND', 'Source visual not found', 404)
  if (
    visual.state !== 'paired'
    || !visual.region
    || !['application/pdf', 'image/png', 'image/jpeg', 'image/webp'].includes(visual.mediaType)
  ) {
    throw taskError('IMPORT_REVIEW_SOURCE_LOCATOR_UNAVAILABLE', 'Source visual has no exact source region', 409)
  }
  const sourcePath = resolveReviewFile(directory, visual.path, 'Source visual document')
  if (!existsSync(sourcePath)) {
    throw taskError('IMPORT_REVIEW_SOURCE_DIGEST_MISMATCH', 'Source visual document is unavailable', 409)
  }
  const sourceBytes = new Uint8Array(readFileSync(sourcePath))
  if (sha256(sourceBytes) !== visual.sourceDigest) {
    throw taskError('IMPORT_REVIEW_SOURCE_DIGEST_MISMATCH',
      'Source visual document no longer matches its immutable digest', 409)
  }
  let crop
  try {
    crop = visual.mediaType === 'application/pdf'
      ? rasterPdfRegion({ pdfBytes: sourceBytes, page: visual.page, region: visual.region, density: 150 })
      : cropNck1SourceImage(sourceBytes, visual.region)
  } catch {
    throw taskError('IMPORT_REVIEW_SOURCE_LOCATOR_UNAVAILABLE', 'Source visual region cannot be rendered', 409)
  }
  return { visual: { visualId: visual.visualId, sourceDigest: visual.sourceDigest, page: visual.page, region: visual.region },
    bytes: crop.bytes, pixelWidth: crop.pixelWidth, pixelHeight: crop.pixelHeight }
}

function ocrPageImage(projection, directory, documentId, pageNumber) {
  const page = projection.reviewKind === 'ocr'
    ? projection.ocrReview?.documents
      ?.find((document) => document.documentId === documentId)
      ?.pages?.find((candidate) => candidate.page === pageNumber)
    : null
  if (!page) throw taskError('IMPORT_REVIEW_OCR_PAGE_NOT_FOUND', 'OCR source page not found', 404)
  const sourcePath = resolveReviewFile(directory, page.source.path, 'OCR source page')
  if (!existsSync(sourcePath)) {
    throw taskError('IMPORT_REVIEW_SOURCE_DIGEST_MISMATCH', 'OCR source page is unavailable', 409)
  }
  const sourceBytes = new Uint8Array(readFileSync(sourcePath))
  if (sha256(sourceBytes) !== page.source.sha256) {
    throw taskError('IMPORT_REVIEW_SOURCE_DIGEST_MISMATCH', 'OCR source page no longer matches its immutable digest', 409)
  }
  const source = { sha256: page.source.sha256, mediaType: page.source.mediaType, page: page.page }
  if (page.source.mediaType === 'application/pdf') {
    const raster = rasterPdfRegion({ pdfBytes: sourceBytes, page: page.page, region: { x: 0, y: 0, width: 1, height: 1 }, density: 150 })
    return { source, raster: true, bytes: raster.bytes, pixelWidth: raster.pixelWidth, pixelHeight: raster.pixelHeight }
  }
  return { source, raster: false, bytes: sourceBytes }
}

function taskOutput(projection, task, directory) {
  switch (task.kind) {
    case 'detail': return projectionDetailView(projection)
    case 'parts': return pick(projection, task.keys, task.mediaId)
    // Large HTML (embedded fonts) crosses back as UTF-8 bytes: a copy, not a
    // main-thread string deserialization.
    case 'teaching': return { teachingHtml: Buffer.from(buildCompanionAnalysisHtml({ projection })) }
    // Only with the production buildPrintHtml; routes with an injected one
    // build in-process from PRINT_PARTS.
    case 'printHtml': return { printHtml: Buffer.from(reviewPrintHtml(projection, task.version, buildPrintHtml,
      { includeListening: task.includeListening })) }
    case 'sourceVisual': return { sourceVisualImage: sourceVisualImage(projection, directory, task.visualId) }
    case 'ocrPage': return { ocrPageImage: ocrPageImage(projection, directory, task.documentId, task.pageNumber) }
    default: throw new Error(`Unknown review revision task: ${task.kind}`)
  }
}

// Identity is always returned so the caller can check it (and the Candidate
// requirement) before surfacing a task error, as the in-process routes did.
export function runRevisionTask(projection, task, directory) {
  const base = identity(projection)
  try {
    return { result: { ...taskOutput(projection, task, directory), ...base } }
  } catch (error) {
    return { result: base, error: { message: error.message, code: error.code, status: error.status, details: error.details } }
  }
}

export function revisionTaskKey(task) {
  return JSON.stringify([task.kind, task.keys ?? null, task.mediaId ?? null, task.visualId ?? null,
    task.documentId ?? null, task.pageNumber ?? null, task.version ?? null, task.includeListening ?? null])
}

// Only small, reusable results are cached in the main process.
export function cacheableRevisionTask(task) {
  return task.kind === 'detail' || (task.kind === 'parts' && !task.keys.includes('mediaDerivations'))
}
