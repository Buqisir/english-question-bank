import { usesAlternateAnswerScope } from './sourceReferenceSemantics.mjs'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { rasterPdfRegion } from '../paper-canonical/pdfRegionRaster.mjs'
import { resolveOcrContentVisual } from './nck1OcrContentVisuals.mjs'
import {
  NCK1_IMAGE_BUNDLE_MEDIA_TYPE,
  nck1ImageBundlePage,
  nck1ImagePageRgba,
} from './nck1ImageSourceBundle.mjs'
import {
  digestJson,
  sha256,
  stableStringify,
} from '../../shared/paper-canonical/stable.mjs'
import { contentKey, reuseByContent } from '../paper-canonical/contentReuse.mjs'

export const NCK1_OCR_EVIDENCE_SCHEMA_VERSION = 'nck1-ocr-source-evidence-v1'
export const NCK1_OCR_CONFIRMATION_SCHEMA_VERSION = 'nck1-ocr-source-confirmation-v1'
export const NCK1_OCR_CONFIRMATION_SCHEMA_VERSION_V2 = 'nck1-ocr-source-confirmation-v2'
export const NCK1_OCR_CONFIRMATION_SCHEMA_VERSION_V3 = 'nck1-ocr-source-confirmation-v3'
export const NCK1_OCR_EVIDENCE_FILE_NAME = 'nck1-ocr-source-evidence-v1.json'
export const NCK1_OCR_CONFIRMATION_FILE_NAME = 'nck1-ocr-source-confirmation-v1.json'

// Historical v1 stays text-only and keeps its original Candidate identity.
export function loadNck1OcrSourceEmphasis(paperDir) {
  const directory = path.join(paperDir, 'materialization')
  const confirmationPath = path.join(directory, NCK1_OCR_CONFIRMATION_FILE_NAME)
  if (!existsSync(confirmationPath)) return {}
  const confirmationBytes = new Uint8Array(readFileSync(confirmationPath))
  const { schemaVersion } = JSON.parse(new TextDecoder().decode(confirmationBytes))
  if (schemaVersion === NCK1_OCR_CONFIRMATION_SCHEMA_VERSION) return {}
  if (![NCK1_OCR_CONFIRMATION_SCHEMA_VERSION_V2, NCK1_OCR_CONFIRMATION_SCHEMA_VERSION_V3].includes(schemaVersion)) throw new Error('Unsupported OCR source confirmation version')
  return { ocrSourceBytes: {
    evidenceBytes: new Uint8Array(readFileSync(path.join(directory, NCK1_OCR_EVIDENCE_FILE_NAME))),
    confirmationBytes,
  } }
}

// References may consume retained v1 OCR without adding it to Canonical input
// (and thus without changing the historical Candidate identity).
export function loadReferenceOcrSourceBytes(paperDir, { producerVersion, canonicalOcrSourceBytes } = {}) {
  if (!usesAlternateAnswerScope(producerVersion) || canonicalOcrSourceBytes) return undefined
  const directory = path.join(paperDir, 'materialization')
  const files = [NCK1_OCR_EVIDENCE_FILE_NAME, NCK1_OCR_CONFIRMATION_FILE_NAME]
    .map(file => path.join(directory, file))
  if (files.every(file => !existsSync(file))) return undefined
  if (files.some(file => !existsSync(file))) throw new Error('Reference OCR requires both retained files')
  const [evidenceBytes, confirmationBytes] = files.map(file => new Uint8Array(readFileSync(file)))
  if (!evidenceBytes.byteLength || !confirmationBytes.byteLength) throw new Error('Reference OCR files must be nonempty')
  if (JSON.parse(new TextDecoder().decode(evidenceBytes)).schemaVersion !== NCK1_OCR_EVIDENCE_SCHEMA_VERSION
    || JSON.parse(new TextDecoder().decode(confirmationBytes)).schemaVersion !== NCK1_OCR_CONFIRMATION_SCHEMA_VERSION) {
    throw new Error('Reference-only OCR requires retained v1 evidence and confirmation')
  }
  return { evidenceBytes, confirmationBytes }
}

export const NCK1_OCR_REVIEW_CODES = Object.freeze([
  'NCK1_OCR_TEXT_LAYER_REQUIRED',
  // Kept for compatibility with already-finalized OCR review revisions. New
  // evidence never emits this code: confidence is diagnostic metadata, not a
  // workflow gate. The Agent closes text against the immutable page pixels.
  'NCK1_OCR_CONFIDENCE_REVIEW_REQUIRED',
  'NCK1_OCR_READING_ORDER_AMBIGUOUS',
  'NCK1_OCR_VISUAL_CLASSIFICATION_REQUIRED',
])

const PDF = 'application/pdf'
const RASTER_DENSITY = 144
const FULL_PAGE = Object.freeze({ x: 0, y: 0, width: 1, height: 1 })
const MAX_BUFFER = 50 * 1024 * 1024

// A synchronous Review projection can borrow the raster verification of a
// finalized Candidate after checking the original documents and both retained
// OCR files against the sealed inventory. Other callers still replay pixels.
let retainedOcr = null
const digestOfJsonBytes = bytes => reuseByContent('json-digest', () => contentKey('bytes', [bytes]),
  () => digestJson(JSON.parse(new TextDecoder().decode(bytes))))
const digestOfJson = value => reuseByContent('json-digest', () => contentKey(value), () => digestJson(value))
export function withRetainedNck1OcrEvidence(paperId, evidenceBytes, confirmationBytes, compute, sealedMaterializationBytes = null) {
  const previous = retainedOcr
  retainedOcr = {
    paperId,
    evidence: digestOfJsonBytes(evidenceBytes),
    confirmation: digestOfJsonBytes(confirmationBytes),
    sealedMaterializationBytes,
  }
  try { return compute() } finally { retainedOcr = previous }
}

// What a computation inside withRetainedNck1OcrEvidence may borrow, as part of the key of a reused result.
export function retainedNck1OcrIdentity() {
  if (!retainedOcr) return null
  const { sealedMaterializationBytes, ...identity } = retainedOcr
  return { ...identity, sealedMaterialization: sealedMaterializationBytes && sha256(sealedMaterializationBytes) }
}

// A boundary-only revision may retain previous adjudications. Neither a source
// edit nor removal of an existing relation can inherit that adjudication.
export function retainedParagraphJoinBaseline(materialization, evidence, confirmation) {
  if (!materialization.paragraphJoins || retainedOcr?.paperId !== materialization.paperId
    || !retainedOcr.sealedMaterializationBytes
    || retainedOcr.evidence !== digestJson(evidence)
    || retainedOcr.confirmation !== digestJson(confirmation)) return null
  const { schemaVersion, paragraphJoins, ...proposed } = materialization
  const sealed = JSON.parse(new TextDecoder().decode(retainedOcr.sealedMaterializationBytes))
  const { schemaVersion: sealedVersion, paragraphJoins: sealedJoins = [], ...original } = sealed
  return digestJson(proposed) === digestJson(original)
    && sealedJoins.every(join => paragraphJoins.some(proposal => digestJson(join) === digestJson(proposal)))
    ? sealed : null
}

function isRecord(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function exactKeys(value, keys) {
  return isRecord(value)
    && Object.keys(value).sort().join('\n') === [...keys].sort().join('\n')
}

function nonEmpty(value) {
  return typeof value === 'string' && value.trim().length > 0
}

function normalizedRegion(region) {
  return Boolean(
    exactKeys(region, ['x', 'y', 'width', 'height'])
    && ['x', 'y', 'width', 'height'].every((key) =>
      typeof region[key] === 'number' && Number.isFinite(region[key]))
    && region.x >= 0
    && region.y >= 0
    && region.width > 0
    && region.height > 0
    && region.x + region.width <= 1.000001
    && region.y + region.height <= 1.000001,
  )
}

function source(documentId, page = 1, region = FULL_PAGE) {
  return {
    documentId: documentId || 'unresolved-source',
    page: Number.isInteger(page) && page > 0 ? page : 1,
    region: normalizedRegion(region) ? structuredClone(region) : structuredClone(FULL_PAGE),
  }
}

function issue(code, path, message, documentId, page = 1, region = FULL_PAGE) {
  return { code, path, message, source: source(documentId, page, region) }
}

function firstSource(documents) {
  const document = documents?.[0]
  return source(document?.documentId, 1, FULL_PAGE)
}

function evidenceWithoutDigest(evidence) {
  if (!isRecord(evidence)) return evidence
  const { evidenceDigest: _evidenceDigest, ...record } = evidence
  return record
}

export function nck1OcrSourceSetDigest(documents) {
  return digestJson({
    schemaVersion: 'nck1-ocr-source-set-v1',
    documents: nck1OcrSourceDocuments(documents).map((document) => ({
      documentId: document.documentId,
      role: document.role,
      mediaType: document.mediaType,
      sha256: document.sha256,
      byteLength: document.byteLength,
      pageCount: document.pageCount,
    })),
  })
}

export function nck1OcrEvidenceDigest(evidence) {
  return digestJson(evidenceWithoutDigest(evidence))
}

// Retain only small successful raster descriptors, never PDF/PNG/RGBA bytes.
// Each lookup hashes the current bytes (not a claimed digest or object identity)
// and fingerprints the executable tool versions. Independent callers still
// reopen/verify their inputs and compare the resulting descriptor to evidence.
const pdfRasterMemo = new Map()
const PDF_RASTER_MEMO_LIMIT = 256

function pdfRasterToolchain() {
  const toolchain = []
  for (const [command, args] of [['pdftoppm', ['-v']], ['magick', ['-version']]]) {
    const result = spawnSync(command, args, { encoding: 'utf8', timeout: 5000, maxBuffer: 64 * 1024 })
    // An unavailable fingerprint disables reuse; it must not create a new
    // admission failure for a page that the ordinary raster path can replay.
    if (result.status !== 0 || result.error) return null
    const version = `${result.stdout || ''}${result.stderr || ''}`.trim()
    if (!version) return null
    toolchain.push(version)
  }
  return toolchain
}

function pdfRasterKey(bytes, page) {
  const toolchain = pdfRasterToolchain()
  if (!toolchain) return null
  return digestJson({
    recipe: 'ocr-pdf-page-raster-v1',
    pdf: sha256(bytes), page, density: RASTER_DENSITY, region: FULL_PAGE,
    toolchain,
  })
}

const pdfPageRecipe = () => ({ kind: 'pdf_page_region_v1', density: RASTER_DENSITY, region: structuredClone(FULL_PAGE) })

// An import runs some two dozen programs that each redraw every page of the paper (BUB-745: over four
// minutes of waiting). With EQB_OCR_RASTER_CACHE_DIR set they share what the first one drew: the digest
// and size, one small file a page. A server has no such setting, so what is submitted is redrawn there.
const keptRasterFile = key => process.env.EQB_OCR_RASTER_CACHE_DIR
  ? path.join(process.env.EQB_OCR_RASTER_CACHE_DIR, `${key.replace(/^sha256:/u, '')}.json`) : null

function readKeptRaster(key) {
  const file = keptRasterFile(key)
  if (!file) return null
  try {
    const kept = JSON.parse(readFileSync(file, 'utf8'))
    const { recipe, sha256: digest, pixelWidth, pixelHeight } = kept.raster
    return kept.key === key && stableStringify(recipe) === stableStringify(pdfPageRecipe()) && /^sha256:[0-9a-f]{64}$/u.test(digest)
      && [pixelWidth, pixelHeight].every(side => Number.isInteger(side) && side > 0)
      ? { recipe, sha256: digest, pixelWidth, pixelHeight } : null
  } catch { return null }
}

// Renamed into place, because the programs run side by side. Not being able to keep it costs only time.
function keepRaster(key, raster) {
  const file = keptRasterFile(key)
  if (!file) return
  const partial = `${file}.${process.pid}.tmp`
  try {
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(partial, JSON.stringify({ key, raster }))
    renameSync(partial, file)
  } catch {
    try { rmSync(partial, { force: true }) } catch { /* the folder is not one */ }
  }
}

function rasterPage(document, page) {
  if (document.mediaType === NCK1_IMAGE_BUNDLE_MEDIA_TYPE) return replayImagePage(document, page)
  const key = pdfRasterKey(document.bytes, page)
  if (key && pdfRasterMemo.has(key)) {
    const raster = pdfRasterMemo.get(key)
    pdfRasterMemo.delete(key)
    pdfRasterMemo.set(key, raster)
    return structuredClone(raster)
  }
  const kept = key && readKeptRaster(key)
  const raster = kept || replayPdfPage(document, page)
  if (key) {
    if (!kept) keepRaster(key, raster)
    pdfRasterMemo.set(key, structuredClone(raster))
    if (pdfRasterMemo.size > PDF_RASTER_MEMO_LIMIT) pdfRasterMemo.delete(pdfRasterMemo.keys().next().value)
  }
  return raster
}

function replayImagePage(document, page) {
  if (document.mediaType === NCK1_IMAGE_BUNDLE_MEDIA_TYPE) {
    const sourcePage = nck1ImageBundlePage(document, page)
    return {
      recipe: {
        kind: 'image_page_v1',
        region: structuredClone(FULL_PAGE),
      },
      ...nck1ImagePageRgba(sourcePage),
    }
  }
}

function replayPdfPage(document, page) {
  const raster = rasterPdfRegion({
    pdfBytes: document.bytes,
    page,
    region: FULL_PAGE,
    density: RASTER_DENSITY,
  })
  const temp = mkdtempSync(path.join(tmpdir(), 'eqb-ocr-page-pixels-'))
  try {
    // Large scanned PNGs can stall ImageMagick's stdin spool on macOS.
    const imagePath = path.join(temp, 'page.png')
    writeFileSync(imagePath, raster.bytes)
    const pixels = execFileSync('magick', [imagePath, 'rgba:-'], {
      maxBuffer: MAX_BUFFER,
    })
    return {
      recipe: pdfPageRecipe(),
      sha256: sha256(pixels),
      pixelWidth: raster.pixelWidth,
      pixelHeight: raster.pixelHeight,
    }
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
}

export function nck1OcrSourceDocuments(documents) {
  return (documents || []).filter((document) => !document.renditionOf && document.role !== 'unofficial_listening')
}

// Reference-only identity proof. The manifest already travels in the Review
// bundle; materialization bytes deliberately remain unchanged for retained v1.
const verifiedReferenceDocuments = new WeakSet()
const referenceIdentityKeys = ['documentId', 'role', 'mediaType', 'sha256', 'byteLength', 'pageCount']

export function resolveReferenceSourceDocuments(materialization, supplied, manifest) {
  const fail = message => { throw Object.assign(new Error(`Invalid reference rendition: ${message}`),
    { code: 'SOURCE_REFERENCES_RENDITION_INVALID' }) }
  const inventory = materialization.documents ?? []
  const declared = manifest?.documents
  if (manifest?.paperId !== materialization.paperId || !Array.isArray(declared)
    || !Array.isArray(supplied) || !inventory.length
    || declared.length !== inventory.length || supplied.length !== inventory.length) {
    fail('complete original Source Manifest and supplied inventory required')
  }
  for (const list of [inventory, declared, supplied]) {
    if (new Set(list.map(doc => doc.documentId)).size !== list.length
      || list.some(doc => !nonEmpty(doc.documentId))) fail('duplicate or missing document ID')
  }
  const result = inventory.map(document => {
    const declaration = declared.find(doc => doc.documentId === document.documentId)
    const bytes = supplied.find(doc => doc.documentId === document.documentId)?.bytes
    if (!declaration || referenceIdentityKeys.some(key => declaration[key] !== document[key])
      || !(bytes instanceof Uint8Array) || bytes.byteLength !== document.byteLength
      || sha256(bytes) !== document.sha256 || !Number.isInteger(document.pageCount) || document.pageCount < 1) {
      fail(`manifest/materialization/supplied bytes differ for ${document.documentId}`)
    }
    if (Object.hasOwn(document, 'renditionOf') && document.renditionOf !== declaration.renditionOf) {
      fail(`conflicting rendition target for ${document.documentId}`)
    }
    if (Object.hasOwn(declaration, 'renditionOf') && !nonEmpty(declaration.renditionOf)) {
      fail(`empty rendition target for ${document.documentId}`)
    }
    return Object.freeze({ ...document, ...(declaration.renditionOf ? { renditionOf: declaration.renditionOf } : {}) })
  })
  for (const document of result) {
    if (!document.renditionOf) {
      if (document.mediaType !== NCK1_IMAGE_BUNDLE_MEDIA_TYPE) fail(`independent PDF or unsupported original ${document.documentId}`)
      continue
    }
    const target = result.find(doc => doc.documentId === document.renditionOf)
    if (document.mediaType !== PDF || !target || target.renditionOf
      || target.mediaType !== NCK1_IMAGE_BUNDLE_MEDIA_TYPE
      || target.role !== document.role || target.pageCount !== document.pageCount) {
      fail(`target must be an original image carrier with matching role/pages: ${document.documentId}`)
    }
  }
  Object.freeze(result)
  verifiedReferenceDocuments.add(result)
  return result
}

export function nck1ReferenceOcrSourceDocuments(documents, confirmation, referenceSourceDocuments) {
  if (confirmation?.schemaVersion !== NCK1_OCR_CONFIRMATION_SCHEMA_VERSION
    || !(documents || []).some(document => document.mediaType === NCK1_IMAGE_BUNDLE_MEDIA_TYPE)) {
    return nck1OcrSourceDocuments(documents)
  }
  if (!verifiedReferenceDocuments.has(referenceSourceDocuments)
    || documents.some(document => {
      const bound = referenceSourceDocuments.find(doc => doc.documentId === document.documentId)
      return !bound || referenceIdentityKeys.some(key => bound[key] !== document[key])
        || (Object.hasOwn(document, 'renditionOf') && document.renditionOf !== bound.renditionOf)
    })) {
    throw Object.assign(new Error('Retained v1 image references require verified Source Manifest rendition relationships'),
      { code: 'SOURCE_REFERENCES_RENDITION_INVALID' })
  }
  return documents.filter(document => !referenceSourceDocuments.find(doc => doc.documentId === document.documentId).renditionOf)
}

export function captureNck1OcrPageRasters(documents) {
  if (!Array.isArray(documents) || documents.length === 0) {
    throw new TypeError('OCR page raster capture requires immutable source documents')
  }
  return nck1OcrSourceDocuments(documents).map((document) => {
    if (
      ![PDF, NCK1_IMAGE_BUNDLE_MEDIA_TYPE].includes(document.mediaType)
      || !(document.bytes instanceof Uint8Array)
      || sha256(document.bytes) !== document.sha256
      || document.bytes.byteLength !== document.byteLength
      || !Number.isInteger(document.pageCount)
      || document.pageCount < 1
    ) throw new TypeError(`OCR page raster capture cannot close ${document.documentId}`)
    return {
      documentId: document.documentId,
      pages: Array.from({ length: document.pageCount }, (_, index) => ({
        page: index + 1,
        raster: rasterPage(document, index + 1),
      })),
    }
  })
}

export function buildNck1OcrSourceEvidence({
  paperId,
  documents,
  engine,
  confidenceThreshold,
  engineDocuments,
}) {
  if (!nonEmpty(paperId) || !exactKeys(engine, ['name', 'version'])
    || !nonEmpty(engine.name) || !nonEmpty(engine.version)) {
    throw new TypeError('OCR evidence requires paper and engine identity')
  }
  if (typeof confidenceThreshold !== 'number'
    || confidenceThreshold <= 0 || confidenceThreshold > 1) {
    throw new TypeError('OCR evidence confidence threshold must be within 0..1')
  }
  const supplied = new Map((engineDocuments || []).map((document) => [
    document.documentId,
    document,
  ]))
  const rasterDocuments = captureNck1OcrPageRasters(documents)
  const evidence = {
    schemaVersion: NCK1_OCR_EVIDENCE_SCHEMA_VERSION,
    paperId,
    sourceSetDigest: nck1OcrSourceSetDigest(documents),
    engine: structuredClone(engine),
    confidenceThreshold,
    documents: rasterDocuments.map((document) => {
      const engineDocument = supplied.get(document.documentId)
      if (!engineDocument || !Array.isArray(engineDocument.pages)) {
        throw new TypeError(`OCR engine output is missing ${document.documentId}`)
      }
      const pages = new Map(engineDocument.pages.map((page) => [page.page, page]))
      return {
        documentId: document.documentId,
        pages: document.pages.map(({ page, raster }) => {
          const output = pages.get(page)
          if (!output) throw new TypeError(`OCR engine output is missing ${document.documentId} page ${page}`)
          return {
            page,
            raster,
            regions: structuredClone(output.regions),
            observations: structuredClone(output.observations),
            readingOrderEdges: structuredClone(output.readingOrderEdges),
          }
        }),
      }
    }),
  }
  return { ...evidence, evidenceDigest: nck1OcrEvidenceDigest(evidence) }
}

function uniqueTopologicalOrder(observationIds, edges) {
  const outgoing = new Map(observationIds.map((id) => [id, []]))
  const indegree = new Map(observationIds.map((id) => [id, 0]))
  for (const edge of edges) {
    if (!outgoing.has(edge.before) || !outgoing.has(edge.after) || edge.before === edge.after) {
      return null
    }
    outgoing.get(edge.before).push(edge.after)
    indegree.set(edge.after, indegree.get(edge.after) + 1)
  }
  const ordered = []
  while (ordered.length < observationIds.length) {
    const available = observationIds.filter((id) =>
      indegree.get(id) === 0 && !ordered.includes(id))
    if (available.length !== 1) return null
    const [current] = available
    ordered.push(current)
    indegree.set(current, -1)
    for (const target of outgoing.get(current)) {
      indegree.set(target, indegree.get(target) - 1)
    }
  }
  return ordered
}

function inspectEvidencePage({
  evidencePage,
  document,
  issues,
  observationIds,
  regionIds,
  includeReviewFindings,
  retainRaster,
}) {
  const page = evidencePage?.page
  const pageSource = source(document.documentId, page, FULL_PAGE)
  if (!exactKeys(evidencePage, [
    'page', 'raster', 'regions', 'observations', 'readingOrderEdges',
  ]) || !Number.isInteger(page) || page < 1 || page > document.pageCount) {
    issues.push(issue(
      'NCK1_OCR_PAGE_COVERAGE_INCOMPLETE',
      `documents.${document.documentId}.pages`,
      'OCR page evidence is malformed or outside the immutable source',
      pageSource.documentId,
      pageSource.page,
      pageSource.region,
    ))
    return
  }
  let expectedRaster = evidencePage.raster
  try {
    if (!retainRaster) expectedRaster = rasterPage(document, page)
  } catch {
    issues.push(issue(
      'NCK1_OCR_PAGE_COVERAGE_INCOMPLETE',
      `documents.${document.documentId}.pages.${page}.raster`,
      'OCR source page pixels no longer replay from the immutable source',
      document.documentId,
      page,
    ))
    return
  }
  if (
    !exactKeys(evidencePage.raster, ['recipe', 'sha256', 'pixelWidth', 'pixelHeight'])
    || stableStringify(evidencePage.raster) !== stableStringify(expectedRaster)
  ) {
    const toolchain = retainRaster ? null : pdfRasterToolchain()
    issues.push({ ...issue(
      'NCK1_OCR_PAGE_COVERAGE_INCOMPLETE',
      `documents.${document.documentId}.pages.${page}.raster`,
      'OCR page raster no longer replays from the immutable source',
      document.documentId,
      page,
    ), details: {
      expected: Object.fromEntries(['recipe', 'sha256', 'pixelWidth', 'pixelHeight']
        .map(key => [key, evidencePage.raster?.[key] ?? null])),
      actual: expectedRaster,
      toolchain: Object.fromEntries(['pdftoppm', 'magick']
        .map((name, index) => [name, toolchain?.[index]?.split(/\r?\n/)[0] ?? null])),
    } })
  }
  if (!Array.isArray(evidencePage.regions) || evidencePage.regions.length === 0
    || !Array.isArray(evidencePage.observations)
    || !Array.isArray(evidencePage.readingOrderEdges)) {
    issues.push(issue(
      'NCK1_OCR_PAGE_COVERAGE_INCOMPLETE',
      `documents.${document.documentId}.pages.${page}`,
      'Every OCR page needs a closed region, observation, and reading-order inventory',
      document.documentId,
      page,
    ))
    return
  }
  const regions = new Map()
  for (const [index, region] of evidencePage.regions.entries()) {
    if (
      !exactKeys(region, ['regionId', 'kind', 'region'])
      || !nonEmpty(region.regionId)
      || regionIds.has(region.regionId)
      || !['text', 'visual', 'unclassified'].includes(region.kind)
      || !normalizedRegion(region.region)
    ) {
      issues.push(issue(
        'NCK1_OCR_PAGE_COVERAGE_INCOMPLETE',
        `documents.${document.documentId}.pages.${page}.regions[${index}]`,
        'OCR regions need unique identity, a known kind, and normalized geometry',
        document.documentId,
        page,
        region?.region,
      ))
      continue
    }
    regionIds.add(region.regionId)
    regions.set(region.regionId, region)
    if (includeReviewFindings && region.kind !== 'text') {
      issues.push(issue(
        'NCK1_OCR_VISUAL_CLASSIFICATION_REQUIRED',
        `documents.${document.documentId}.pages.${page}.regions.${region.regionId}`,
        'A non-text source region requires explicit content-vs-furniture confirmation',
        document.documentId,
        page,
        region.region,
      ))
    }
  }
  const pageObservations = []
  const observedRegions = new Set()
  for (const [index, observation] of evidencePage.observations.entries()) {
    const region = regions.get(observation?.regionId)
    const validAlternatives = Array.isArray(observation?.alternatives)
      && observation.alternatives.every((alternative) =>
        exactKeys(alternative, ['text', 'confidence'])
        && nonEmpty(alternative.text)
        && typeof alternative.confidence === 'number'
        && alternative.confidence >= 0
        && alternative.confidence <= 1)
    if (
      !exactKeys(observation, [
        'observationId', 'regionId', 'region', 'text', 'confidence', 'alternatives',
      ])
      || !nonEmpty(observation.observationId)
      || observationIds.has(observation.observationId)
      || region?.kind !== 'text'
      || !normalizedRegion(observation.region)
      || !nonEmpty(observation.text)
      || typeof observation.confidence !== 'number'
      || observation.confidence < 0
      || observation.confidence > 1
      || !validAlternatives
    ) {
      issues.push(issue(
        'NCK1_OCR_PAGE_COVERAGE_INCOMPLETE',
        `documents.${document.documentId}.pages.${page}.observations[${index}]`,
        'OCR observations need unique identity, source geometry, text, confidence, and alternatives',
        document.documentId,
        page,
        observation?.region || region?.region,
      ))
      continue
    }
    observationIds.add(observation.observationId)
    observedRegions.add(observation.regionId)
    pageObservations.push(observation.observationId)
  }
  for (const region of regions.values()) {
    if (region.kind === 'text' && !observedRegions.has(region.regionId)) {
      issues.push(issue(
        'NCK1_OCR_PAGE_COVERAGE_INCOMPLETE',
        `documents.${document.documentId}.pages.${page}.regions.${region.regionId}`,
        'Every text region must contain at least one OCR observation',
        document.documentId,
        page,
        region.region,
      ))
    }
  }
  const edges = evidencePage.readingOrderEdges
  if (edges.some((edge) =>
    !exactKeys(edge, ['before', 'after'])
    || !pageObservations.includes(edge.before)
    || !pageObservations.includes(edge.after))) {
    issues.push(issue(
      'NCK1_OCR_PAGE_COVERAGE_INCOMPLETE',
      `documents.${document.documentId}.pages.${page}.readingOrderEdges`,
      'OCR reading-order edges must bind observations on the same immutable page',
      document.documentId,
      page,
    ))
  } else if (includeReviewFindings && !uniqueTopologicalOrder(pageObservations, edges)) {
    const first = evidencePage.observations[0]
    issues.push(issue(
      'NCK1_OCR_READING_ORDER_AMBIGUOUS',
      `documents.${document.documentId}.pages.${page}.readingOrderEdges`,
      'OCR region graph does not establish one source reading order',
      document.documentId,
      page,
      first?.region,
    ))
  }
}

export function validateNck1OcrSourceEvidence(input) {
  return inspectNck1OcrSourceEvidence(input, false)
}

function inspectNck1OcrSourceEvidence({
  paperId,
  documents,
  evidence,
  includeReviewFindings = true,
}, retainRaster) {
  const issues = []
  const fallback = firstSource(documents)
  if (!exactKeys(evidence, [
    'schemaVersion', 'paperId', 'sourceSetDigest', 'evidenceDigest',
    'engine', 'confidenceThreshold', 'documents',
  ]) || evidence.schemaVersion !== NCK1_OCR_EVIDENCE_SCHEMA_VERSION
    || evidence.paperId !== paperId
    || !exactKeys(evidence.engine, ['name', 'version'])
    || !nonEmpty(evidence.engine.name)
    || !nonEmpty(evidence.engine.version)
    || typeof evidence.confidenceThreshold !== 'number'
    || evidence.confidenceThreshold <= 0
    || evidence.confidenceThreshold > 1
    || !Array.isArray(evidence.documents)) {
    return [issue(
      'NCK1_OCR_PAGE_COVERAGE_INCOMPLETE',
      'ocrEvidence',
      'OCR evidence does not match the registered versioned shape',
      fallback.documentId,
      fallback.page,
      fallback.region,
    )]
  }
  if (
    evidence.sourceSetDigest !== nck1OcrSourceSetDigest(documents)
    || evidence.evidenceDigest !== nck1OcrEvidenceDigest(evidence)
  ) {
    return [issue(
      'NCK1_OCR_PAGE_COVERAGE_INCOMPLETE',
      'ocrEvidence.evidenceDigest',
      'OCR evidence is not bound to the current immutable source and observations',
      fallback.documentId,
      fallback.page,
      fallback.region,
    )]
  }
  const evidenceDocuments = new Map(evidence.documents.map((document) => [
    document.documentId,
    document,
  ]))
  const sourceDocuments = nck1OcrSourceDocuments(documents)
  const observationIds = new Set()
  const regionIds = new Set()
  for (const document of sourceDocuments) {
    const evidenceDocument = evidenceDocuments.get(document.documentId)
    if (
      ![PDF, NCK1_IMAGE_BUNDLE_MEDIA_TYPE].includes(document.mediaType)
      || !(document.bytes instanceof Uint8Array)
      || sha256(document.bytes) !== document.sha256
      || document.bytes.byteLength !== document.byteLength
      || !Number.isInteger(document.pageCount)
      || document.pageCount < 1
      || !exactKeys(evidenceDocument, ['documentId', 'pages'])
      || !Array.isArray(evidenceDocument.pages)
      || evidenceDocument.pages.length !== document.pageCount
      || evidenceDocument.pages.some((page, index) => page.page !== index + 1)
    ) {
      issues.push(issue(
        'NCK1_OCR_PAGE_COVERAGE_INCOMPLETE',
        `documents.${document.documentId}`,
        'OCR evidence must cover every immutable PDF page exactly once in source order',
        document.documentId,
      ))
      continue
    }
    for (const evidencePage of evidenceDocument.pages) {
      inspectEvidencePage({
        evidencePage,
        document,
        issues,
        observationIds,
        regionIds,
        includeReviewFindings,
        retainRaster: retainRaster && document.mediaType === PDF,
      })
    }
  }
  if (evidenceDocuments.size !== sourceDocuments.length
    || evidence.documents.some((document) =>
      !sourceDocuments.some((sourceDocument) =>
        sourceDocument.documentId === document.documentId))) {
    issues.push(issue(
      'NCK1_OCR_PAGE_COVERAGE_INCOMPLETE',
      'ocrEvidence.documents',
      'OCR evidence contains a missing, duplicate, or foreign source document',
      fallback.documentId,
      fallback.page,
      fallback.region,
    ))
  }
  return issues
}

export function unionRegion(observations) {
  const left = Math.min(...observations.map((observation) => observation.region.x))
  const top = Math.min(...observations.map((observation) => observation.region.y))
  const right = Math.max(...observations.map((observation) =>
    observation.region.x + observation.region.width))
  const bottom = Math.max(...observations.map((observation) =>
    observation.region.y + observation.region.height))
  return { x: left, y: top, width: right - left, height: bottom - top }
}

export function resolveConfirmedNck1OcrEvidence(input) {
  const { paperId, documents, evidence, confirmation, retainItemIds = false, ...unknown } = input
  const retainRaster = retainedOcr?.paperId === paperId
    && retainedOcr.evidence === digestOfJson(evidence)
    && retainedOcr.confirmation === digestOfJson(confirmation)
  // Whether the page pixels are replayed or borrowed from the finalized Candidate is part of the answer.
  return reuseByContent('ocr-evidence', () => Object.keys(unknown).length || !Array.isArray(documents) ? null
    : contentKey([paperId, evidence, confirmation, retainItemIds, retainRaster, documents.map(({ bytes: _, ...document }) => document)],
      documents.map(({ bytes }) => bytes ?? null)),
  () => resolveConfirmedEvidence({ paperId, documents, evidence, confirmation, retainItemIds, retainRaster }), { keep: 8, passed: ({ issues }) => !issues.length })
}

function resolveConfirmedEvidence({ paperId, documents, evidence, confirmation, retainItemIds, retainRaster }) {
  const structuralIssues = inspectNck1OcrSourceEvidence({
    paperId,
    documents,
    evidence,
    includeReviewFindings: false,
  }, retainRaster)
  if (structuralIssues.length > 0) {
    return { issues: structuralIssues, structures: new Map(), sourceVisuals: [] }
  }
  const fallback = firstSource(documents)
  if (!exactKeys(confirmation, [
    'schemaVersion', 'paperId', 'sourceSetDigest', 'evidenceDigest', 'confirmed', 'documents',
  ]) || ![NCK1_OCR_CONFIRMATION_SCHEMA_VERSION, NCK1_OCR_CONFIRMATION_SCHEMA_VERSION_V2, NCK1_OCR_CONFIRMATION_SCHEMA_VERSION_V3].includes(confirmation.schemaVersion)
    || confirmation.paperId !== paperId
    || confirmation.sourceSetDigest !== evidence.sourceSetDigest
    || confirmation.evidenceDigest !== evidence.evidenceDigest
    || confirmation.confirmed !== true
    || !Array.isArray(confirmation.documents)) {
    return {
      issues: [issue(
        'NCK1_OCR_CONFIRMATION_STALE',
        'ocrConfirmation',
        'Agent-verified transcription closure is absent, incomplete, or bound to different source evidence',
        fallback.documentId,
        fallback.page,
        fallback.region,
      )],
      structures: new Map(),
      sourceVisuals: [],
    }
  }
  const evidenceDocuments = new Map(evidence.documents.map((document) => [
    document.documentId,
    document,
  ]))
  const confirmationDocuments = new Map(confirmation.documents.map((document) => [
    document.documentId,
    document,
  ]))
  const issues = []
  const structures = new Map()
  const sourceVisuals = []
  const contentMedia = []
  const referenceFigures = []
  const contentVisuals = confirmation.schemaVersion === NCK1_OCR_CONFIRMATION_SCHEMA_VERSION_V3
  const seenItemIds = new Set()
  const sourceDocuments = nck1OcrSourceDocuments(documents)
  for (const document of sourceDocuments) {
    const evidenceDocument = evidenceDocuments.get(document.documentId)
    const confirmedDocument = confirmationDocuments.get(document.documentId)
    if (!exactKeys(confirmedDocument, ['documentId', 'pages'])
      || !Array.isArray(confirmedDocument.pages)
      || confirmedDocument.pages.length !== evidenceDocument.pages.length
      || confirmedDocument.pages.some((page, index) => page.page !== index + 1)) {
      issues.push(issue(
        'NCK1_OCR_CONFIRMATION_STALE',
        `ocrConfirmation.documents.${document.documentId}`,
        'Agent-verified transcription closure does not cover every evidence page exactly once',
        document.documentId,
      ))
      continue
    }
    const body = []
    for (const [pageIndex, evidencePage] of evidenceDocument.pages.entries()) {
      const confirmedPage = confirmedDocument.pages[pageIndex]
      if (!exactKeys(confirmedPage, [
        'page', 'orderedItems', 'furnitureObservationIds', 'visualClassifications',
      ]) || !Array.isArray(confirmedPage.orderedItems)
        || !Array.isArray(confirmedPage.furnitureObservationIds)
        || !Array.isArray(confirmedPage.visualClassifications)) {
        issues.push(issue(
          'NCK1_OCR_CONFIRMATION_STALE',
          `ocrConfirmation.documents.${document.documentId}.pages.${pageIndex + 1}`,
          'OCR page confirmation does not match the registered shape',
          document.documentId,
          pageIndex + 1,
        ))
        continue
      }
      const observations = new Map(evidencePage.observations.map((observation) => [
        observation.observationId,
        observation,
      ]))
      const regions = new Map(evidencePage.regions.map((region) => [region.regionId, region]))
      const claimedObservations = new Set()
      const pageBody = []
      for (const [itemIndex, item] of confirmedPage.orderedItems.entries()) {
        const itemObservations = Array.isArray(item?.observationIds)
          ? item.observationIds.map((id) => observations.get(id)).filter(Boolean)
          : []
        const ranges = item?.sourceEmphasis
        const allowsEmphasis = contentVisuals || confirmation.schemaVersion === NCK1_OCR_CONFIRMATION_SCHEMA_VERSION_V2
        const validRanges = ranges === undefined || (allowsEmphasis && Array.isArray(ranges)
          && ranges.length > 0 && ranges.every((range, index) =>
            exactKeys(range, ['start', 'end', 'marks'])
            && Number.isInteger(range.start) && Number.isInteger(range.end)
            && range.start >= (index ? ranges[index - 1].end : 0)
            && range.end > range.start && range.end <= item.text?.length
            && ['["bold"]', '["underline"]', '["bold","underline"]'].includes(JSON.stringify(range.marks))))
        if (
          !exactKeys(item, ['itemId', 'observationIds', 'text',
            ...(allowsEmphasis && ranges !== undefined ? ['sourceEmphasis'] : []),
          ])
          || !validRanges
          || !nonEmpty(item.itemId)
          || seenItemIds.has(item.itemId)
          || !Array.isArray(item.observationIds)
          || item.observationIds.length === 0
          || itemObservations.length !== item.observationIds.length
          || new Set(item.observationIds).size !== item.observationIds.length
          || item.observationIds.some((id) => claimedObservations.has(id))
          || !nonEmpty(item.text)
        ) {
          issues.push(issue(
            'NCK1_OCR_CONFIRMATION_STALE',
            `ocrConfirmation.documents.${document.documentId}.pages.${confirmedPage.page}.orderedItems[${itemIndex}]`,
            'Confirmed OCR items need unique identity, source observations, text, and source order',
            document.documentId,
            confirmedPage.page,
            itemObservations[0]?.region,
          ))
          continue
        }
        seenItemIds.add(item.itemId)
        item.observationIds.forEach((id) => claimedObservations.add(id))
        pageBody.push({
          kind: 'paragraph',
          ...(retainItemIds ? { itemId: item.itemId } : {}),
          text: item.text,
          containsDrawing: false,
          ...(ranges ? { sourceEmphasis: structuredClone(ranges) } : {}),
          sourceIndex: {
            kind: 'page_region',
            documentId: document.documentId,
            page: confirmedPage.page,
            region: unionRegion(itemObservations),
          },
        })
      }
      for (const observationId of confirmedPage.furnitureObservationIds) {
        const observation = observations.get(observationId)
        if (!observation || claimedObservations.has(observationId)) {
          issues.push(issue(
            'NCK1_OCR_CONFIRMATION_STALE',
            `ocrConfirmation.documents.${document.documentId}.pages.${confirmedPage.page}.furnitureObservationIds`,
            'Furniture text confirmation must bind one unclaimed observation on this page',
            document.documentId,
            confirmedPage.page,
            observation?.region,
          ))
        } else claimedObservations.add(observationId)
      }
      for (const observation of observations.values()) {
        if (!claimedObservations.has(observation.observationId)) {
          issues.push(issue(
            'NCK1_OCR_CONFIRMATION_STALE',
            `ocrConfirmation.documents.${document.documentId}.pages.${confirmedPage.page}.observations.${observation.observationId}`,
            'Every OCR observation must be confirmed as content or furniture exactly once',
            document.documentId,
            confirmedPage.page,
            observation.region,
          ))
        }
      }
      const expectedVisuals = evidencePage.regions.filter((region) => region.kind !== 'text')
      const classified = new Set()
      const claimedItems = new Set()
      const replacements = []
      for (const [visualIndex, visual] of confirmedPage.visualClassifications.entries()) {
        const region = regions.get(visual?.regionId)
        if (contentVisuals && visual?.classification !== 'furniture'
          && region && region.kind !== 'text' && !classified.has(visual.regionId)) {
          try {
            if (pageBody.length !== confirmedPage.orderedItems.length) throw new Error('Content layout cannot use invalid confirmed text')
            const replacement = resolveOcrContentVisual({ paperId, document,
              page: { ...confirmedPage, observations: evidencePage.observations }, visual, region, claimedItems })
            replacements.push(replacement)
            replacement.itemIds.forEach(id => claimedItems.add(id))
            if (replacement.media) contentMedia.push(replacement.media)
            if (replacement.visual) sourceVisuals.push(replacement.visual)
            if (replacement.referenceFigure) referenceFigures.push(replacement.referenceFigure)
            classified.add(visual.regionId)
          } catch (error) {
            issues.push(issue('NCK1_OCR_VISUAL_CLASSIFICATION_REQUIRED',
              `ocrConfirmation.documents.${document.documentId}.pages.${confirmedPage.page}.visualClassifications[${visualIndex}]`,
              error.message, document.documentId, confirmedPage.page, region.region))
          }
          continue
        }
        if (
          !exactKeys(visual, ['regionId', 'classification'])
          || !region
          || region.kind === 'text'
          || classified.has(visual.regionId)
          || visual.classification !== 'furniture'
        ) {
          issues.push(issue(
            'NCK1_OCR_VISUAL_CLASSIFICATION_REQUIRED',
            `ocrConfirmation.documents.${document.documentId}.pages.${confirmedPage.page}.visualClassifications[${visualIndex}]`,
            'Ticket 06 only promotes explicitly confirmed furniture; tables and content media remain fail closed',
            document.documentId,
            confirmedPage.page,
            region?.region,
          ))
          continue
        }
        classified.add(visual.regionId)
        if (['question_source', 'question_and_answers'].includes(document.role)) {
          sourceVisuals.push({
            visualId: `visual:${paperId}:ocr-${visual.regionId}`,
            page: confirmedPage.page,
            region: structuredClone(region.region),
            disposition: 'furniture',
            targetId: null,
          })
        }
      }
      for (const region of expectedVisuals) {
        if (!classified.has(region.regionId)) {
          issues.push(issue(
            'NCK1_OCR_VISUAL_CLASSIFICATION_REQUIRED',
            `ocrConfirmation.documents.${document.documentId}.pages.${confirmedPage.page}.regions.${region.regionId}`,
            'Every non-text source region requires explicit classification',
            document.documentId,
            confirmedPage.page,
            region.region,
          ))
        }
      }
      for (const replacement of replacements) {
        const anchor = confirmedPage.orderedItems[replacement.insertAt - 1]?.itemId
        // A semantic table replaces its cell prose but survives as one object.
        // Only its exact final boundary can anchor a following image; interior
        // cell IDs remain illegal anchors.
        const afterTable = replacements.some(table => table.item?.kind === 'table'
          && table.itemIds.at(-1) === anchor && table.insertAt + table.itemIds.length === replacement.insertAt)
        // Only a resolved question-PDF image may expose its exact final item
        // as the boundary of another nonempty, disjoint image on this page.
        const owners = replacements.filter(item => item.itemIds.includes(anchor))
        const predecessor = owners.length === 1 ? owners[0] : null
        const first = predecessor?.media?.source
        const second = replacement.media?.source
        const exactItems = item => item.itemIds.length > 0
          && item.itemIds.every((id, offset) => confirmedPage.orderedItems[item.insertAt + offset]?.itemId === id)
        const a = first?.region, b = second?.region
        const disjoint = a && b && (a.x + a.width <= b.x + 0.000001 || b.x + b.width <= a.x + 0.000001
          || a.y + a.height <= b.y + 0.000001 || b.y + b.height <= a.y + 0.000001)
        const afterImage = document.role === 'question_source' && document.mediaType === 'application/pdf'
          && first?.documentId === document.documentId && second?.documentId === document.documentId
          && first?.page === confirmedPage.page && second?.page === confirmedPage.page
          && predecessor.itemIds.at(-1) === anchor && exactItems(predecessor) && exactItems(replacement)
          && predecessor.insertAt + predecessor.itemIds.length === replacement.insertAt && disjoint
        if ((replacement.media || replacement.referenceFigure) && claimedItems.has(anchor) && !afterTable && !afterImage) {
          issues.push(issue('NCK1_OCR_VISUAL_CLASSIFICATION_REQUIRED', 'ocrConfirmation',
            'Image placement anchor cannot be consumed by another visual', document.documentId, confirmedPage.page))
        }
      }
      for (let index = 0; index <= pageBody.length; index += 1) {
        body.push(...replacements.filter(item => item.insertAt === index && item.item).map(item => item.item))
        if (index < pageBody.length && !claimedItems.has(confirmedPage.orderedItems[index]?.itemId)) body.push(pageBody[index])
      }
    }
    structures.set(document.documentId, {
      body,
      paragraphs: body.filter(item => item.kind === 'paragraph'),
      tables: body.filter(item => item.kind === 'table'),
      unsupportedParagraphCount: 0,
    })
  }
  if (confirmationDocuments.size !== sourceDocuments.length) {
    issues.push(issue(
      'NCK1_OCR_CONFIRMATION_STALE',
      'ocrConfirmation.documents',
      'Agent-verified transcription closure contains a missing, duplicate, or foreign source document',
      fallback.documentId,
      fallback.page,
      fallback.region,
    ))
  }
  return { issues, structures, sourceVisuals, contentMedia, referenceFigures }
}
