import { assertNoOwnershipJournal, observePublicationFile, observePublicationJson, observePublicationJournal, publicationPathStamp, writePublicationJournal } from '../paper-canonical/groupOwnershipAssets.mjs'
import {
  cpSync,
  closeSync,
  constants,
  existsSync,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  rmdirSync,
  writeFileSync,
} from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { digestJson } from '../../shared/paper-canonical/stable.mjs'
import { assertListeningPlaybackUi, PUBLISHED_LISTENING_PLAYBACK_UI_FILE } from '../../shared/paper-canonical/listeningPlayback.mjs'
import { loadBoundPaperPaginationPlan } from './paginationPlan.mjs'
import { SOURCE_REFERENCES_FILE, parseSourceReferencesBytes, sourceReferenceDetachedFigureFiles } from './sourceReferences.mjs'
import { figureFileReader, SOURCE_REFERENCE_FIGURE_DIRECTORY } from './sourceReferenceImages.mjs'
import { PRODUCT_MANIFEST, readFrozenProducts } from './frozenProducts.mjs'
import { createVersionFileSharing } from './sharedVersionFiles.mjs'
import { SOURCE_CAPTURE_ARTIFACT_PATH, SOURCE_CAPTURE_AT_REST_PATH, detachSourceCaptureBytes } from '../paper-canonical/sourceCaptureAtRest.mjs'
import {
  buildPaperNormalizedGroupsSidecar,
  rebindPaperNormalizedGroupsSidecar,
  PAPER_NORMALIZED_GROUPS_FILE_NAME,
  validatePaperNormalizedGroupsSidecar,
} from './normalization.mjs'

import { importOwnershipJournal as latestSwapJournalFileName, readingChoiceAnalysisFileName, resolvePaperAssetReadPaths } from './assetPaths.mjs'
export { resolvePaperAssetReadPaths, listPaperAssetVersions, computeNextPaperAssetVersion } from './assetPaths.mjs'
const sevenChoicesAnalysisFileName = 'seven-choices-analysis-v1.json'
const clozeAnalysisFileName = 'cloze-analysis-v1.json'
const grammarFillAnalysisFileName = 'grammar-fill-analysis-v1.json'
const writingAnalysisFileName = 'writing-analysis-v1.json'
const listeningAnalysisFileName = 'listening-analysis-v1.json'
const paragraphSummariesFileName = 'paragraph-summaries-v1.json'
const publicSearchMetadataFileName = 'public-search-metadata-v1.json'
const analysisArtifacts = Object.freeze([
  ['readingAnalysis', readingChoiceAnalysisFileName],
  ['scAnalysis', sevenChoicesAnalysisFileName],
  ['clozeAnalysis', clozeAnalysisFileName],
  ['grammarFillAnalysis', grammarFillAnalysisFileName],
  ['writingAnalysis', writingAnalysisFileName],
  ['listeningAnalysis', listeningAnalysisFileName],
])

export function readPaperAssetNormalizationBundle(
  paperAssetsDir,
  paperId,
  version = null,
) {
  const paths = resolvePaperAssetReadPaths(paperAssetsDir, paperId, version)
  const paperAsset = JSON.parse(readFileSync(paths.assetPath, 'utf8'))
  if (!existsSync(paths.normalizedGroupsPath)) {
    return {
      ...paths,
      paperAsset,
      normalizedGroupsSidecar: null,
    }
  }

  const normalizedGroupsSidecar = JSON.parse(
    readFileSync(paths.normalizedGroupsPath, 'utf8'),
  )
  const validation = validatePaperNormalizedGroupsSidecar({
    paperAsset,
    sidecar: normalizedGroupsSidecar,
  })
  if (!validation.ok) {
    const error = new Error(
      `Rejected stale paper normalization sidecar: ${JSON.stringify(validation.issues)}`,
    )
    error.code = 'PAPER_NORMALIZED_GROUPS_SIDECAR_REJECTED'
    throw error
  }

  return {
    ...paths,
    paperAsset,
    normalizedGroupsSidecar,
  }
}

function writeJson(filePath, value) {
  mkdirSync(path.dirname(filePath), { recursive: true })
  writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`)
}

function sha256(buffer) {
  return createHash('sha256').update(buffer).digest('hex')
}

function collectDocxSourceCapture(sourceDocx, paperId, add, addJson) {
  const capture = sourceDocx.mediaCapture
  if (!capture) return
  if (capture.sourceSha256 !== sourceDocx.sha256) {
    throw new Error('DOCX source media capture does not match the immutable source digest')
  }

  const embeddedImages = []
  for (const image of capture.embeddedImages || []) {
    const fileName = path.basename(String(image.fileName || ''))
    if (!fileName || fileName !== image.fileName || !Buffer.isBuffer(image.buffer)) {
      throw new Error('DOCX source image capture is invalid')
    }
    if (image.sha256 !== sha256(image.buffer)) {
      throw new Error(`DOCX source image digest mismatch: ${fileName}`)
    }
    const relativePath = path.join('docx-media', fileName)
    add(`raw/${relativePath}`, image.buffer, 'sourceDocx.mediaCapture.embeddedImages')
    embeddedImages.push({
      fileName,
      mediaType: image.mediaType,
      sha256: image.sha256,
      relativePath: relativePath.split(path.sep).join('/'),
    })
  }

  let shapeCapture = null
  if (capture.shapeCapture) {
    if (
      !Buffer.isBuffer(capture.shapeCapture.buffer)
      || capture.shapeCapture.sha256 !== sha256(capture.shapeCapture.buffer)
    ) {
      throw new Error('DOCX source shape capture digest mismatch')
    }
    add('raw/docx-shapes.pdf', capture.shapeCapture.buffer, 'sourceDocx.mediaCapture.shapeCapture')
    shapeCapture = {
      fileName: 'docx-shapes.pdf',
      mediaType: 'application/pdf',
      sha256: capture.shapeCapture.sha256,
      relativePath: 'docx-shapes.pdf',
      sourceParts: [...new Set(capture.shapeCapture.sourceParts || [])].sort(),
      figures: [],
    }

    const manifestFigures = []
    const usedFigureIds = new Set()
    const usedFileNames = new Set()
    for (const figure of capture.shapeCapture.figures || []) {
      const fileName = path.basename(String(figure.fileName || ''))
      if (
        !fileName
        || fileName !== figure.fileName
        || !fileName.endsWith('.png')
        || usedFileNames.has(fileName)
        || usedFigureIds.has(figure.figureId)
        || !Buffer.isBuffer(figure.buffer)
        || figure.sha256 !== sha256(figure.buffer)
      ) {
        throw new Error('DOCX source shape figure capture is invalid')
      }
      usedFileNames.add(fileName)
      usedFigureIds.add(figure.figureId)
      add(`figures/${fileName}`, figure.buffer, 'sourceDocx.mediaCapture.figures')
      const manifestFigure = {
        figureId: figure.figureId,
        groupId: figure.groupId,
        kind: figure.kind,
        file: fileName,
        sha256: figure.sha256,
        pixelWidth: figure.pixelWidth,
        pixelHeight: figure.pixelHeight,
        caption: figure.caption,
        sourceDocument: sourceDocx.fileName,
        sourcePage: figure.sourcePage,
        sourcePageOrder: figure.sourcePageOrder,
        sourcePart: figure.sourcePart,
        sourceShapeId: figure.sourceShapeId,
        placeholderMarker: figure.placeholderMarker,
        paragraphId: figure.paragraphId,
      }
      manifestFigures.push(manifestFigure)
      shapeCapture.figures.push({
        ...manifestFigure,
        versionRelativePath: `figures/${fileName}`,
      })
    }
    if (manifestFigures.length === 0) {
      throw new Error('DOCX source shape capture has no cropped figures')
    }
    addJson('figures/manifest.json', {
      schemaVersion: 'paper-figures-manifest-v1',
      paperId,
      sourceSha256: sourceDocx.sha256,
      figures: manifestFigures,
    }, 'sourceDocx.mediaCapture.figuresManifest')
  }

  addJson('raw/docx-source-capture.json', {
    schemaVersion: 'docx-source-media-capture-v1',
    sourceFileName: sourceDocx.fileName,
    sourceSha256: sourceDocx.sha256,
    embeddedImages,
    shapeCapture,
  }, 'sourceDocx.mediaCapture.manifest')
}

// Also used by committed reconciliation: only the historical version envelope
// changes, without invoking the current paper compiler or normalization.
function makeVersionedAnalysisSidecars(packageData, version) {
  const result = Object.fromEntries(analysisArtifacts.map(([key]) => {
    const analysis = packageData[key] ? JSON.parse(JSON.stringify(packageData[key])) : null
    if (analysis && key !== 'writingAnalysis') analysis.sourceAssetVersion = version
    return [key, analysis]
  }))
  const { readingAnalysis, scAnalysis, clozeAnalysis, grammarFillAnalysis } = result
  for (const analysis of [readingAnalysis, scAnalysis, clozeAnalysis, grammarFillAnalysis]) {
    for (const group of Object.values(analysis?.groups || {})) {
      if (group.teachingContent?.schemaVersion === 'objective-teaching-content-v1') {
        group.teachingContent.sourceAssetVersion = version
      }
    }
  }

  return result
}

export function paperAssetForPublishedVersion(asset, version) {
  return { ...asset, paper: { ...asset.paper, assetVersion: version, status: 'published' } }
}

function makeVersionedArtifacts(packageData, version, sealedNormalizedGroupsSidecar) {
  const paperAsset = paperAssetForPublishedVersion(JSON.parse(JSON.stringify(packageData.paperAsset)), version)
  const answerKey = JSON.parse(JSON.stringify(packageData.answerKey))
  const importMeta = JSON.parse(JSON.stringify(packageData.importMeta))
  answerKey.sourceAssetVersion = version
  const { readingAnalysis, scAnalysis, clozeAnalysis, grammarFillAnalysis,
    writingAnalysis, listeningAnalysis } = makeVersionedAnalysisSidecars(packageData, version)
  const paginationPlan = packageData.paginationPlan
    ? JSON.parse(JSON.stringify(packageData.paginationPlan))
    : null
  if (packageData.paginationPlanBinding) {
    importMeta.paginationPlanBinding = {
      ...JSON.parse(JSON.stringify(packageData.paginationPlanBinding)),
      sourceAssetVersion: version,
    }
  }

  const normalization = sealedNormalizedGroupsSidecar
    ? { status: 'ready', sidecar: rebindPaperNormalizedGroupsSidecar(paperAsset, sealedNormalizedGroupsSidecar) }
    : buildPaperNormalizedGroupsSidecar(paperAsset)
  if (normalization.status !== 'ready') {
    throw new Error(
      `Versioned paper normalization failed: ${JSON.stringify(normalization.issues)}`,
    )
  }
  const normalizedGroupsSidecar = normalization.sidecar
  const sidecarValidation = sealedNormalizedGroupsSidecar ? { ok: true } : validatePaperNormalizedGroupsSidecar({
    paperAsset,
    sidecar: normalizedGroupsSidecar,
  })
  if (!sidecarValidation.ok) {
    throw new Error(
      `Versioned normalization sidecar validation failed: ${JSON.stringify(sidecarValidation.issues)}`,
    )
  }

  return {
    paperAsset,
    answerKey,
    importMeta,
    readingAnalysis,
    scAnalysis,
    clozeAnalysis,
    grammarFillAnalysis,
    writingAnalysis,
    listeningAnalysis,
    paragraphSummariesBytes: packageData.paragraphSummariesBytes
      ? Buffer.from(packageData.paragraphSummariesBytes)
      : null,
    publicSearchMetadataBytes: packageData.publicSearchMetadataBytes
      ? Buffer.from(packageData.publicSearchMetadataBytes)
      : null,
    sourceReferencesBytes: packageData.sourceReferencesBytes
      ? Buffer.from(packageData.sourceReferencesBytes)
      : null,
    normalizedGroupsSidecar,
    paginationPlan,
  }
}

function sourceReferenceFigureOutputs(packageData) {
  const supplied = packageData.sourceReferenceFigureFiles ?? {}
  if (!packageData.sourceReferencesBytes) {
    if (Object.keys(supplied).length) outputRejected('UNDECLARED_PUBLICATION_OUTPUT', Object.keys(supplied)[0])
    return {}
  }
  let expected
  try {
    expected = sourceReferenceDetachedFigureFiles(parseSourceReferencesBytes(packageData.sourceReferencesBytes),
      figureFileReader(supplied))
  } catch { outputRejected('PUBLICATION_OUTPUT_DESCRIPTOR_MISMATCH', SOURCE_REFERENCES_FILE) }
  const extra = Object.keys(supplied).find(file => !Object.hasOwn(expected, file))
  if (extra) outputRejected('UNDECLARED_PUBLICATION_OUTPUT', extra)
  return expected
}

function outputRejected(reasonCode, relativePath) {
  throw Object.assign(new Error(`Publication output rejected: ${reasonCode}: ${relativePath}`), {
    code: 'PAPER_IMPORT_OUTPUT_REJECTED', reasonCode, differences: [relativePath],
  })
}

// One namespace/descriptor validator for snapshots and writer revalidation.
// The visitor sees current bytes one at a time; only small metadata is retained.
function enumeratePaperImportOutputs({
  packageData, version, validationReport, publishReport, canonicalPublication = null,
  sealedNormalizedGroupsSidecar = null,
}, visit, ownBytes = false) {
  const artifacts = makeVersionedArtifacts(packageData, version, sealedNormalizedGroupsSidecar)
  const files = []
  const paths = new Map()
  function add(relativePath, bytes, source) {
    if (typeof relativePath !== 'string' || relativePath.includes('\\') || relativePath.includes('\0')
      || relativePath.split('/').some(part => !part || part === '.' || part === '..')) {
      outputRejected('INVALID_PUBLICATION_OUTPUT_PATH', String(relativePath))
    }
    // Also reject aliases on case-insensitive, Unicode-normalizing filesystems.
    const key = relativePath.normalize('NFC').toLowerCase()
    if ([...paths.keys()].some(existing => existing === key
      || existing.startsWith(`${key}/`) || key.startsWith(`${existing}/`))) {
      outputRejected('PUBLICATION_OUTPUT_PATH_CONFLICT', relativePath)
    }
    if (!(bytes instanceof Uint8Array)) outputRejected('PUBLICATION_OUTPUT_DESCRIPTOR_MISMATCH', relativePath)
    // Inventory descriptors commit to their owned snapshot, as before. Writer
    // revalidation instead hashes the current source view without copying it.
    if (ownBytes) bytes = Buffer.from(bytes)
    const file = { path: relativePath, source, byteLength: bytes.length, sha256: `sha256:${sha256(bytes)}` }
    paths.set(key, source)
    files.push(file)
    if (source === 'sealed.playbackDerivatives') {
      if (relativePath !== PUBLISHED_LISTENING_PLAYBACK_UI_FILE) outputRejected('UNDECLARED_PUBLICATION_OUTPUT', relativePath)
      try {
        const { digest, ...value } = JSON.parse(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength))
        const manifest = canonicalPublication.manifest
        if (!manifest.listeningAudio || digest !== digestJson(value)) throw new Error('Invalid playback commitment')
        assertListeningPlaybackUi(value, manifest.listeningAudio.sha256, manifest.listeningAudio.durationSeconds)
      } catch { outputRejected('PUBLICATION_OUTPUT_DESCRIPTOR_MISMATCH', relativePath) }
    }
    visit(file, bytes)
  }
  const addJson = (file, value, source) => add(file, Buffer.from(`${JSON.stringify(value, null, 2)}\n`), source)
  if (packageData.sourceDocx) {
    add(`raw/${packageData.sourceDocx.fileName}`, packageData.sourceDocx.buffer, 'sourceDocx')
    collectDocxSourceCapture(packageData.sourceDocx, packageData.paperAsset.paper.paperId, add, addJson)
  }
  addJson('paper-asset.json', artifacts.paperAsset, 'package.paperAsset')
  addJson('answer-key.json', artifacts.answerKey, 'package.answerKey')
  for (const [key, file] of [
    ['paragraphSummariesBytes', paragraphSummariesFileName],
    ['publicSearchMetadataBytes', publicSearchMetadataFileName],
    ['sourceReferencesBytes', SOURCE_REFERENCES_FILE],
  ]) if (artifacts[key]) add(file, artifacts[key], `package.${key}`)
  // BUB-493: figure PNGs stored by hash beside the sidecar, exactly the set it
  // names (each SHA/size-checked), published in the same version directory.
  for (const [file, bytes] of Object.entries(sourceReferenceFigureOutputs(packageData))) {
    add(file, bytes, 'package.sourceReferenceFigureFiles')
  }
  if (packageData.frozenProducts) {
    for (const [file, bytes] of Object.entries(packageData.frozenProducts.bytes)) add(file, bytes, 'package.frozenProducts')
  }
  addJson('import-meta.json', artifacts.importMeta, 'package.importMeta')
  if (artifacts.paginationPlan) addJson('pagination-plan.json', artifacts.paginationPlan, 'package.paginationPlan')
  for (const [key, file] of analysisArtifacts) {
    if (artifacts[key]) addJson(`analyses/${file}`, artifacts[key], `package.${key}`)
  }
  addJson(PAPER_NORMALIZED_GROUPS_FILE_NAME, artifacts.normalizedGroupsSidecar, 'generated.normalizedGroups')
  addJson('validation-report.json', validationReport, 'generated.validationReport')
  addJson('publish-report.json', publishReport, 'generated.publishReport')
  if (canonicalPublication) {
    const sealed = canonicalPublication
    const { manifest } = sealed
    add('canonical/source-asset.bin', sealed.sourceAsset, 'sealed.sourceAsset')
    for (const collection of ['artifacts', 'sourceEvidence', 'playbackDerivatives']) {
      const values = sealed[collection] ?? (collection === 'playbackDerivatives' ? {} : null)
      if (!values || typeof values !== 'object' || Array.isArray(values)) {
        outputRejected('PUBLICATION_OUTPUT_DESCRIPTOR_MISMATCH', collection)
      }
      for (const [file, bytes] of Object.entries(values)) add(file, bytes, `sealed.${collection}`)
    }
    addJson(`canonical/canonical-paper-publication-v${manifest.authority.manifestVersion}.json`,
      manifest, 'sealed.manifest')
    const bound = (file, descriptor) => {
      if (!descriptor || file.sha256 !== descriptor.sha256 || file.byteLength !== descriptor.byteLength) {
        outputRejected('PUBLICATION_OUTPUT_DESCRIPTOR_MISMATCH', file.path)
      }
    }
    const checkCollection = (collection, descriptors) => {
      if (!Array.isArray(descriptors)) outputRejected('PUBLICATION_OUTPUT_DESCRIPTOR_MISMATCH', collection)
      const declared = new Map()
      for (const descriptor of descriptors) {
        if (typeof descriptor?.relativePath !== 'string' || declared.has(descriptor.relativePath)) {
          outputRejected('PUBLICATION_OUTPUT_PATH_CONFLICT', descriptor?.relativePath || collection)
        }
        declared.set(descriptor.relativePath, descriptor)
      }
      const actual = files.filter(file => file.source === `sealed.${collection}`)
      for (const file of actual) {
        if (!declared.has(file.path)) outputRejected('UNDECLARED_PUBLICATION_OUTPUT', file.path)
        bound(file, declared.get(file.path))
        declared.delete(file.path)
      }
      if (declared.size) outputRejected('MISSING_PUBLICATION_OUTPUT', declared.keys().next().value)
    }
    checkCollection('artifacts', manifest.artifacts)
    checkCollection('sourceEvidence', [
      ...manifest.sourceEvidence,
      ...(manifest.listeningAudio ? [manifest.listeningAudio] : []),
    ])
    const source = files.find(file => file.source === 'sealed.sourceAsset')
    if (source.sha256 !== manifest.sourceAssetDigest) outputRejected('PUBLICATION_OUTPUT_DESCRIPTOR_MISMATCH', source.path)

  }
  return { artifacts, files }
}

// Every caller receives owned bytes; freezing a wrapper cannot freeze backing.
export function buildPaperImportOutputInventory(input) {
  const files = []
  const { artifacts } = enumeratePaperImportOutputs(input, (file, bytes) => {
    files.push({ ...file, bytes })
  }, true)
  return { artifacts, files }
}

export function assertPaperImportPaginationPlan({ baseDir, packageData, version = null }) {
  const paperAsset = JSON.parse(readFileSync(path.join(baseDir, 'paper-asset.json'), 'utf8'))
  const sourceAssetVersion = version ?? Number(paperAsset?.paper?.assetVersion)
  const expectedBinding = packageData.paginationPlanBinding
  const canonicalSourceDigest = expectedBinding
    ? expectedBinding.canonicalSourceDigest
      || `sha256:${sha256(readFileSync(path.join(baseDir, 'canonical', 'source-asset.bin')))}`
    : null
  const loaded = loadBoundPaperPaginationPlan(baseDir, {
    paperId: packageData.paperAsset.paper.paperId,
    sourceAssetVersion,
    sourceDigest: canonicalSourceDigest,
    slotBindings: [],
    sourceHasListening: false,
    validatePlanIdentity: false,
  })
  if (!expectedBinding) {
    if (packageData.paginationPlan || loaded) throw new Error('Published pagination plan was not approved')
    return null
  }
  if (!loaded?.binding
    || digestJson(loaded.binding) !== digestJson({
      ...expectedBinding,
      canonicalSourceDigest,
      sourceAssetVersion,
    })) {
    throw new Error('Published pagination binding differs from Review projection')
  }
  if (digestJson(loaded.plan) !== digestJson(packageData.paginationPlan)) {
    throw new Error('Published pagination plan differs from Review projection')
  }
  return loaded.digest
}

export function assertPaperImportAnalysisSidecars({ baseDir, packageData, version }) {
  const expected = makeVersionedAnalysisSidecars(packageData, version)
  const expectedFiles = analysisArtifacts.filter(([key]) => expected[key])
  const actual = {}
  for (const [key, fileName] of expectedFiles) {
    const filePath = path.join(baseDir, 'analyses', fileName)
    if (!existsSync(filePath)) {
      throw new Error(`Published analysis sidecar is missing: ${fileName}`)
    }
    actual[fileName] = JSON.parse(readFileSync(filePath, 'utf8'))
    if (digestJson(actual[fileName]) !== digestJson(expected[key])) {
      throw new Error(`Published analysis sidecar differs from Review projection: ${fileName}`)
    }
  }
  return digestJson(actual)
}

export function assertPaperImportParagraphSummaries({ baseDir, packageData }) {
  if (!packageData.paragraphSummariesBytes) {
    throw new Error('Public-paper publication requires paragraph summaries')
  }
  const filePath = path.join(baseDir, paragraphSummariesFileName)
  if (!existsSync(filePath)) throw new Error('Published paragraph summaries are missing')
  const actual = readFileSync(filePath)
  const expected = Buffer.from(packageData.paragraphSummariesBytes)
  if (!actual.equals(expected)) {
    throw new Error('Published paragraph summaries differ from Review projection')
  }
  return `sha256:${createHash('sha256').update(actual).digest('hex')}`
}

export function assertPaperImportPublicSearchMetadata({ baseDir, packageData }) {
  const filePath = path.join(baseDir, publicSearchMetadataFileName)
  let publicSearchMetadataDigest = null
  if (packageData.publicSearchMetadataBytes) {
    if (!existsSync(filePath)) throw new Error('Published public search metadata is missing')
    const actual = readFileSync(filePath)
    if (!actual.equals(Buffer.from(packageData.publicSearchMetadataBytes))) {
      throw new Error('Published public search metadata differs from Review projection')
    }
    publicSearchMetadataDigest = `sha256:${createHash('sha256').update(actual).digest('hex')}`
  } else if (existsSync(filePath)) {
    throw new Error('Published public search metadata was not in Review')
  }
  return digestJson({
    paragraphSummariesDigest: assertPaperImportParagraphSummaries({ baseDir, packageData }),
    publicSearchMetadataDigest,
  })
}

export function assertPaperImportSourceReferences({ baseDir, packageData }) {
  const filePath = path.join(baseDir, SOURCE_REFERENCES_FILE)
  if (!packageData.sourceReferencesBytes) {
    if (existsSync(filePath)) throw new Error('Unreviewed source references appeared in the published version')
    return null
  }
  if (!existsSync(filePath) || !readFileSync(filePath).equals(Buffer.from(packageData.sourceReferencesBytes))) {
    throw new Error('Published source references differ from the exact Review bytes')
  }
  for (const [file, bytes] of Object.entries(sourceReferenceFigureOutputs(packageData))) {
    const figurePath = path.join(baseDir, ...file.split('/'))
    if (!existsSync(figurePath) || !readFileSync(figurePath).equals(bytes)) {
      throw new Error(`Published source reference figure differs from the exact Review bytes: ${file}`)
    }
  }
  return `sha256:${createHash('sha256').update(packageData.sourceReferencesBytes).digest('hex')}`
}

export function writePaperImportVersion({
  paperAssetsDir,
  packageData,
  validationReport,
  publishReport,
  version,
  canonicalPublication = null,
  outputInventory = null,
  sealedNormalizedGroupsSidecar = null,
  forceFailureAt = null,
  beforeVersionCommit = null,
}) {
  // Validate the complete namespace before creating even a staging directory.
  const input = { packageData, validationReport, publishReport, version, canonicalPublication, sealedNormalizedGroupsSidecar }
  let artifacts
  let files
  if (outputInventory) {
    const actual = outputInventory.files
    if (!Array.isArray(actual)) outputRejected('PUBLICATION_OUTPUT_INVENTORY_CHANGED', '/outputInventory')
    let index = 0
    ;({ artifacts } = enumeratePaperImportOutputs(input, (file, bytes) => {
      const checked = actual[index++]
      if (!checked || checked.path !== file.path || checked.source !== file.source
        || checked.sha256 !== file.sha256 || checked.byteLength !== file.byteLength
        || !(checked.bytes instanceof Uint8Array)
        || !Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).equals(checked.bytes)) {
        outputRejected('PUBLICATION_OUTPUT_INVENTORY_CHANGED', '/outputInventory')
      }
    }))
    if (index !== actual.length) outputRejected('PUBLICATION_OUTPUT_INVENTORY_CHANGED', '/outputInventory')
    files = actual
  } else {
    ;({ artifacts, files } = buildPaperImportOutputInventory(input))
  }
  const paperId = packageData.paperAsset.paper.paperId
  const paperDir = path.join(paperAssetsDir, paperId)
  const versionsDir = path.join(paperDir, 'versions')
  mkdirSync(versionsDir, { recursive: true })
  const versionName = `v${version}`
  const versionDir = path.join(versionsDir, versionName)
  if (existsSync(versionDir)) throw new Error(`${paperId} ${versionName} already exists`)
  const tempDir = path.join(versionsDir, `.tmp-${versionName}-${randomUUID()}`)
  mkdirSync(tempDir)
  const tempVersionIdentity = directoryIdentity(tempDir)
  let journalReserved = false

  try {
    let corrupted = false
    // Storage rule S1: the inventory stays logical (whole bytes, descriptor
    // checked above); on disk the Source Capture rests detached when its
    // evidence, written beside it, rebuilds it byte for byte.
    const evidence = new Map(files.filter(file => file.source === 'sealed.sourceEvidence')
      .map(file => [file.path, file.bytes]))
    const share = createVersionFileSharing({ versionsDir, version })
    for (const file of files) {
      if (file.source === 'generated.normalizedGroups' && forceFailureAt === 'sidecar-write') {
        throw new Error('Forced sidecar-write failure')
      }
      // The explicit failure hook corrupts only an already inventoried artifact.
      const corrupt = forceFailureAt === 'canonical-stage-corrupt'
        && file.source === 'sealed.artifacts' && !corrupted
      const atRest = !corrupt && file.source === 'sealed.artifacts' && file.path === SOURCE_CAPTURE_ARTIFACT_PATH
        ? detachSourceCaptureBytes(file.bytes, evidence) : null
      const relative = atRest ? SOURCE_CAPTURE_AT_REST_PATH : file.path
      const target = path.join(tempDir, relative)
      const bytes = corrupt ? '{"corrupt":true}\n' : atRest || file.bytes
      mkdirSync(path.dirname(target), { recursive: true })
      if (!share(relative, target, bytes)) writeFileSync(target, bytes, { flag: 'wx' })
      if (corrupt) corrupted = true
      if (file.path === 'paper-asset.json' && forceFailureAt === 'version-write') {
        throw new Error('Forced version-write failure')
      }
    }
    if (packageData.frozenProducts
      && readFrozenProducts(tempDir, { required: true }).digest !== packageData.pdfProductApproval?.manifestDigest) {
      throw new Error(`${PRODUCT_MANIFEST} differs from the approved product commitment`)
    }
    if (beforeVersionCommit) {
      beforeVersionCommit({ tempDir, versionDir, versionName, tempVersionIdentity })
      journalReserved = true
    }
    assertDirectoryRole(tempDir, tempVersionIdentity)
    assertDirectoryRole(versionDir, null)
    renamePublicationDirectory(tempDir, versionDir, tempVersionIdentity)
    assertDirectoryRole(versionDir, tempVersionIdentity)
    assertDirectoryRole(tempDir, null)
  } catch (error) {
    if (!journalReserved && !error.journalInstalled && !error.preserveRecoveryState) {
      try {
        if (directoryIdentity(tempDir) === tempVersionIdentity) rmSync(tempDir, { recursive: true })
        else error.preserveRecoveryState = true
      } catch (cause) {
        error.preserveRecoveryState = true
        if (!error.cause) error.cause = cause
      }
    }
    if (journalReserved) error.preserveRecoveryState = true
    throw error
  }
  return { versionName, versionDir, artifacts }
}

export function beginPaperImportPublish({
  paperAssetsDir,
  paperId,
  versionName,
  tempVersionDir,
  tempVersionIdentity = directoryIdentity(tempVersionDir),
  staffDigest = null,
}) {
  const paperDir = path.join(paperAssetsDir, paperId)
  const journalPath = path.join(paperDir, latestSwapJournalFileName)
  if (
    !/^v[1-9]\d*$/.test(versionName)
    || path.dirname(tempVersionDir) !== path.join(paperDir, 'versions')
    || !new RegExp(`^\\.tmp-${versionName}-[a-f0-9-]+$`).test(
      path.basename(tempVersionDir),
    )
  ) {
    throw new Error(`Invalid staged paper-import identity for ${paperId}`)
  }
  if (lstatSync(journalPath, { throwIfNoEntry: false })) {
    throw new Error(`Interrupted latest swap must be recovered before publishing ${paperId}`)
  }
  assertDirectoryRole(tempVersionDir, tempVersionIdentity)
  if (!tempVersionIdentity) throw new Error('Missing private publication version')
  const journal = {
    schemaVersion: 'paper-import-latest-swap-v1',
    phase: 'version_staged',
    operation: staffDigest ? 'version_only' : 'publish',
    targetVersion: versionName,
    tempVersion: path.basename(tempVersionDir),
    stagedDirectory: tempVersionIdentity,
    ...(staffDigest ? {
      targetVisibility: 'staff',
      publicationDigest: staffDigest,
    } : {}),
  }
  const observation = writePublicationJournal(journalPath, journal)
  return { ...observation, journal }
}

function directoryIdentity(directory) {
  const stat = lstatSync(directory, { bigint: true, throwIfNoEntry: false })
  if (!stat) return null
  if (!stat.isDirectory()) throw new Error('Unexpected version staging path')
  return `${stat.dev}:${stat.ino}`
}

function assertDirectoryRole(directory, identity) {
  if (directoryIdentity(directory) !== identity) {
    throw Object.assign(new Error(`Publication directory changed: ${directory}`), { preserveRecoveryState: true })
  }
}

function publicationNaming(action) {
  try { return action() }
  catch (error) {
    // A failed naming syscall may have changed either name. Keep the
    // journal and both observations for the same operation to reconcile.
    error.preserveRecoveryState = true
    throw error
  }
}

function renamePublicationDirectory(source, target, identity, confirmNoMove) {
  try { renameSync(source, target) }
  catch (error) {
    try {
      const before = directoryIdentity(source)
      const after = directoryIdentity(target)
      if (before === identity && after === null && confirmNoMove) {
        confirmNoMove()
      } else error.preserveRecoveryState = true
    } catch (cause) {
      error.preserveRecoveryState = true
      if (!error.cause) error.cause = cause
    }
    throw error
  }
}

export function recoverPaperImportVersionOnly({ paperAssetsDir, paperId, versionName, publicationDigest, inspect, observation }) {
  const paperDir = path.join(paperAssetsDir, paperId)
  const journalPath = path.join(paperDir, latestSwapJournalFileName)
  const { journal, assertUnchanged } = observation
  if (!journal) return { recovered: false }
  if (journal.operation !== 'version_only' || journal.targetVersion !== versionName
    || journal.publicationDigest !== publicationDigest) {
    throw new Error(`Unmatched version-only publication journal for ${paperId}`)
  }
  const versions = path.join(paperDir, 'versions')
  const stage = path.join(versions, journal.tempVersion)
  const version = path.join(versions, versionName)
  const staged = directoryIdentity(stage), installed = directoryIdentity(version)
  if ((staged && installed) || [staged, installed].some(id => id && id !== journal.stagedDirectory)) {
    throw new Error(`Version directory does not match the publication journal for ${paperId}`)
  }
  const targetVersion = Number(versionName.slice(1))
  const committed = inspect(targetVersion)
  if (committed && !installed) throw new Error(`Committed version directory is missing for ${paperId}`)
  assertUnchanged()
  assertDirectoryRole(stage, staged)
  assertDirectoryRole(version, installed)
  if (!committed && installed) publicationNaming(() => rmSync(version, { recursive: true }))
  if (staged) publicationNaming(() => rmSync(stage, { recursive: true }))
  assertDirectoryRole(stage, null)
  assertDirectoryRole(version, committed ? installed : null)
  assertUnchanged()
  publicationNaming(() => rmSync(journalPath))
  return { recovered: !committed, finalized: committed, targetVersion }
}

export function removePaperImportVersion({ paperAssetsDir, paperId, versionName }) {
  const paperDir = path.join(paperAssetsDir, paperId)
  const versionsDir = path.join(paperDir, 'versions')
  const versionDir = path.join(paperAssetsDir, paperId, 'versions', versionName)
  if (existsSync(versionDir)) {
    rmSync(versionDir, { recursive: true, force: true })
  }
  if (existsSync(versionsDir) && readdirSync(versionsDir).length === 0) {
    rmSync(versionsDir, { recursive: true, force: true })
  }
  if (existsSync(paperDir) && readdirSync(paperDir).length === 0) {
    rmSync(paperDir, { recursive: true, force: true })
  }
  if (existsSync(paperAssetsDir) && readdirSync(paperAssetsDir).length === 0) {
    rmSync(paperAssetsDir, { recursive: true, force: true })
  }
}

export function isRollbackBackupName(name) {
  return typeof name === 'string' && /^\.rollback-backups\/[a-f0-9-]+$/u.test(name)
}

// Under the writer lock, a stage is disposable only if its original
// directory is still there and neither protocol can reference it.
function discardUnreferencedLatest(paperAssetsDir, paperId, directory, identity) {
  if (!identity) return false
  try {
    if (directoryIdentity(directory) !== identity) return false
    assertNoOwnershipJournal(paperAssetsDir, paperId, latestSwapJournalFileName)
    const journal = readLatestSwapJournal(paperAssetsDir, paperId)
    if (journal && journal.phase !== 'version_staged') return false
    if (directoryIdentity(directory) !== identity) return false
    publicationNaming(() => rmSync(directory, { recursive: true }))
    return true
  } catch {
    return false
  }
}

export function swapPaperImportLatest({
  paperAssetsDir,
  paperId,
  versionDir,
  canonicalRef = null,
  previous,
  unregisteredPrevious,
  deferCleanup = false,
  forceFailureAt = null,
  operation = 'publish',
  reservedStage = null,
  reservedObservation,
  onJournalReserved,
}) {
  const paperDir = path.join(paperAssetsDir, paperId)
  const tempLatest = path.join(paperDir, `.latest-tmp-${randomUUID()}`)
  const latestDir = path.join(paperDir, 'latest')
  const keepPrevious = operation === 'rollback'
  const previousName = keepPrevious ? `.rollback-backups/${randomUUID()}` : `.latest-prev-${randomUUID()}`
  const previousLatest = path.join(paperDir, previousName)
  const journalPath = path.join(paperDir, latestSwapJournalFileName)

  const targetVersion = path.basename(versionDir)
  function verifyStagedJournal() {
    try {
      const marker = readLatestSwapJournal(paperAssetsDir, paperId)
      reservedObservation?.assertUnchanged()
      // The reader verifies schemaVersion. The caller provides the version
      // and staging basename from its own successful reservation.
      const matches = reservedStage
        ? operation === 'publish' && marker?.phase === 'version_staged' && marker.operation === 'publish'
          && marker.targetVersion === targetVersion && marker.tempVersion === reservedStage
        : marker === null
      if (!matches) {
        throw new Error(`Staged publication journal missing or changed for ${paperId}`)
      }
    } catch (error) {
      error.preserveRecoveryState = true
      throw error
    }
  }

  verifyStagedJournal()
  let createdTemp = false
  let tempIdentity = null
  let movedPrevious = false
  let journalReserved = false
  let observation
  let preparedJournal
  let previousProof
  let targetProof
  let createdBackupDir
  let hadLatest
  let writerTreeProof
  try {
    mkdirSync(tempLatest)
    createdTemp = true
    tempIdentity = directoryIdentity(tempLatest)
    for (const fileName of ['paper-asset.json', 'answer-key.json', 'import-meta.json']) {
      writeFileSync(path.join(tempLatest, fileName), readFileSync(path.join(versionDir, fileName)))
    }
    const paragraphSummariesPath = path.join(versionDir, paragraphSummariesFileName)
    if (existsSync(paragraphSummariesPath)) {
      writeFileSync(
        path.join(tempLatest, paragraphSummariesFileName),
        readFileSync(paragraphSummariesPath),
      )
    }
    const publicSearchMetadataPath = path.join(versionDir, publicSearchMetadataFileName)
    if (existsSync(publicSearchMetadataPath)) {
      writeFileSync(
        path.join(tempLatest, publicSearchMetadataFileName),
        readFileSync(publicSearchMetadataPath),
      )
    }
    const sourceReferencesPath = path.join(versionDir, SOURCE_REFERENCES_FILE)
    if (existsSync(sourceReferencesPath)) {
      writeFileSync(path.join(tempLatest, SOURCE_REFERENCES_FILE), readFileSync(sourceReferencesPath))
      // BUB-493: the sidecar's figure PNGs (named by SHA) stay beside it.
      const figureDirectory = path.join(versionDir, ...SOURCE_REFERENCE_FIGURE_DIRECTORY.split('/'))
      if (existsSync(figureDirectory)) {
        mkdirSync(path.join(tempLatest, ...SOURCE_REFERENCE_FIGURE_DIRECTORY.split('/')), { recursive: true })
        for (const name of readdirSync(figureDirectory).sort()) {
          const relative = `${SOURCE_REFERENCE_FIGURE_DIRECTORY}/${name}`
          writeFileSync(path.join(tempLatest, ...relative.split('/')), readFileSync(path.join(versionDir, ...relative.split('/'))))
        }
      }
    }
    const paginationPlanPath = path.join(versionDir, 'pagination-plan.json')
    if (existsSync(paginationPlanPath)) {
      writeFileSync(path.join(tempLatest, 'pagination-plan.json'), readFileSync(paginationPlanPath))
    }
    const readingAnalysisPath = path.join(versionDir, 'analyses', readingChoiceAnalysisFileName)
    if (existsSync(readingAnalysisPath)) {
      mkdirSync(path.join(tempLatest, 'analyses'), { recursive: true })
      writeFileSync(
        path.join(tempLatest, 'analyses', readingChoiceAnalysisFileName),
        readFileSync(readingAnalysisPath),
      )
    }
    const scAnalysisPath = path.join(versionDir, 'analyses', sevenChoicesAnalysisFileName)
    if (existsSync(scAnalysisPath)) {
      mkdirSync(path.join(tempLatest, 'analyses'), { recursive: true })
      writeFileSync(
        path.join(tempLatest, 'analyses', sevenChoicesAnalysisFileName),
        readFileSync(scAnalysisPath),
      )
    }
    const clozeAnalysisPath = path.join(versionDir, 'analyses', clozeAnalysisFileName)
    if (existsSync(clozeAnalysisPath)) {
      mkdirSync(path.join(tempLatest, 'analyses'), { recursive: true })
      writeFileSync(
        path.join(tempLatest, 'analyses', clozeAnalysisFileName),
        readFileSync(clozeAnalysisPath),
      )
    }
    const grammarFillAnalysisPath = path.join(versionDir, 'analyses', grammarFillAnalysisFileName)
    if (existsSync(grammarFillAnalysisPath)) {
      mkdirSync(path.join(tempLatest, 'analyses'), { recursive: true })
      writeFileSync(
        path.join(tempLatest, 'analyses', grammarFillAnalysisFileName),
        readFileSync(grammarFillAnalysisPath),
      )
    }
    const writingAnalysisPath = path.join(versionDir, 'analyses', writingAnalysisFileName)
    if (existsSync(writingAnalysisPath)) {
      mkdirSync(path.join(tempLatest, 'analyses'), { recursive: true })
      writeFileSync(
        path.join(tempLatest, 'analyses', writingAnalysisFileName),
        readFileSync(writingAnalysisPath),
      )
    }
    const listeningAnalysisPath = path.join(versionDir, 'analyses', listeningAnalysisFileName)
    if (existsSync(listeningAnalysisPath)) {
      mkdirSync(path.join(tempLatest, 'analyses'), { recursive: true })
      writeFileSync(
        path.join(tempLatest, 'analyses', listeningAnalysisFileName),
        readFileSync(listeningAnalysisPath),
      )
    }
    writeFileSync(
      path.join(tempLatest, PAPER_NORMALIZED_GROUPS_FILE_NAME),
      readFileSync(path.join(versionDir, PAPER_NORMALIZED_GROUPS_FILE_NAME)),
    )
    const figuresPath = path.join(versionDir, 'figures')
    if (existsSync(figuresPath)) {
      cpSync(figuresPath, path.join(tempLatest, 'figures'), { recursive: true })
    }
    const canonicalPath = path.join(versionDir, 'canonical')
    if (existsSync(canonicalPath)) {
      cpSync(canonicalPath, path.join(tempLatest, 'canonical'), {
        recursive: true,
      })
    }
    if (canonicalRef) {
      writeJson(
        path.join(tempLatest, 'canonical-paper-publication-ref-v1.json'),
        canonicalRef,
      )
    }

    if (keepPrevious) {
      if (!directoryIdentity(latestDir)) throw new Error('Rollback requires an existing latest directory')
      createdBackupDir = mkdirSync(path.dirname(previousLatest), { recursive: true })
    }
    const latestIdentity = directoryIdentity(latestDir)
    hadLatest = Boolean(latestIdentity)
    previousProof = unregisteredPrevious ?? (previous
      ? observeImportCopy(latestDir, paperId, previous.versionName, previous, { predecessor: true })
      : { assertUnchanged: (location = latestDir) => assertDirectoryRole(location, latestIdentity) })
    if (keepPrevious) {
      writerTreeProof = canonicalRef
        ? proveRollbackTree(paperDir, 'latest', paperId, { backupName: previousName })
        : observeRollbackTree(paperDir, 'latest', paperId, { backupName: previousName, metadataOnly: true })
      if (canonicalRef && ['paperId', 'versionName', 'sourceAssetVersion', 'publicationDigest']
        .some(key => previous?.[key] !== writerTreeProof.tree.ref[key])) {
        throw new Error('Rollback original tree disagrees with current Publication')
      }
      previousProof = writerTreeProof
    }
    if (operation === 'publish' && previous !== undefined && Boolean(previous) !== hadLatest) {
      throw new Error(`Publication predecessor changed for ${paperId}`)
    }
    targetProof = canonicalRef && observeImportCopy(tempLatest, paperId, targetVersion, canonicalRef)
    preparedJournal = {
      schemaVersion: 'paper-import-latest-swap-v1',
      phase: 'latest_prepared',
      operation,
      targetVersion,
      tempVersion: reservedStage,
      tempLatest: path.basename(tempLatest),
      tempLatestIdentity: tempIdentity,
      ...(reservedObservation?.journal.stagedDirectory && {
        stagedDirectory: reservedObservation.journal.stagedDirectory,
      }),
      previousLatest: previousName,
      hadLatest,
      ...(keepPrevious && canonicalRef && {
        rollbackTree: {
          rootIdentity: writerTreeProof.tree.rootIdentity, digest: writerTreeProof.tree.digest,
          metadataDigest: writerTreeProof.tree.metadataDigest, ref: writerTreeProof.tree.ref,
        },
      }),
      ...(operation === 'publish' && previous !== undefined ? { previous } : {}),
    }
    observation = writePublicationJournal(journalPath, preparedJournal, reservedStage
      ? { ...reservedObservation, assertUnchanged: verifyStagedJournal } : null)
    journalReserved = true
    const backupRoot = createdBackupDir && directoryIdentity(createdBackupDir)
    onJournalReserved?.(observation, backupRoot ? () => {
      if (directoryIdentity(createdBackupDir) === backupRoot && readdirSync(createdBackupDir).length === 0) {
        rmdirSync(createdBackupDir)
      }
    } : undefined, writerTreeProof)
    observation.assertUnchanged()
    targetProof?.assertUnchanged()
    previousProof.assertUnchanged()
    assertDirectoryRole(previousLatest, null)
    if (hadLatest) {
      renamePublicationDirectory(latestDir, previousLatest, latestIdentity, keepPrevious ? () => {
        observation.assertUnchanged()
        previousProof.assertUnchanged()
        assertDirectoryRole(tempLatest, tempIdentity)
        targetProof?.assertUnchanged()
      } : null)
      movedPrevious = true
    }
    if (forceFailureAt === 'latest-swap') throw new Error('Forced latest-swap failure')
    observation.assertUnchanged()
    if (hadLatest) previousProof.assertUnchanged(previousLatest)
    else assertDirectoryRole(previousLatest, null)
    targetProof?.assertUnchanged()
    assertDirectoryRole(tempLatest, tempIdentity)
    assertDirectoryRole(latestDir, null)
    renamePublicationDirectory(tempLatest, latestDir, tempIdentity)
    assertDirectoryRole(latestDir, tempIdentity)
    assertDirectoryRole(tempLatest, null)
    if (!deferCleanup) {
      const assertInstalled = () => {
        observation.assertUnchanged()
        assertDirectoryRole(latestDir, tempIdentity)
        targetProof?.assertUnchanged(latestDir)
        assertDirectoryRole(tempLatest, null)
      }
      if (movedPrevious && !keepPrevious) {
        previousProof.assertUnchanged(previousLatest)
        assertInstalled()
        publicationNaming(() => rmSync(previousLatest, { recursive: true }))
      }
      if (keepPrevious) previousProof.assertUnchanged(previousLatest)
      else assertDirectoryRole(previousLatest, null)
      assertInstalled()
      publicationNaming(() => rmSync(journalPath))
    }
  } catch (error) {
    if (error.journalInstalled || error.preserveRecoveryState) throw error
    try {
      if (journalReserved) {
        observation.assertUnchanged()
        if (movedPrevious) {
          assertDirectoryRole(latestDir, null)
          previousProof.assertUnchanged(previousLatest)
          renamePublicationDirectory(previousLatest, latestDir, directoryIdentity(previousLatest))
        }
        previousProof.assertUnchanged()
        assertDirectoryRole(previousLatest, null)
      }
      if (!deferCleanup && journalReserved) {
        observation.assertUnchanged()
        publicationNaming(() => rmSync(journalPath))
        journalReserved = false
      }
      if (!journalReserved) {
        error.previousJournalObservation?.assertUnchanged()
        if (createdTemp && !discardUnreferencedLatest(paperAssetsDir, paperId, tempLatest, tempIdentity)) {
          error.preserveRecoveryState = true
        }
        if (createdBackupDir && !error.preserveRecoveryState) rmdirSync(createdBackupDir)
      }
    } catch {
      error.preserveRecoveryState = true
    }
    throw error
  }

  if (!deferCleanup) return latestDir
  return {
    latestDir,
    previousLatest,
    movedPrevious,
    keepPrevious,
    createdBackupDir,
    journalPath,
    observation,
    previousProof,
    targetProof,
    tempLatest,
    tempIdentity,
    writerTreeProof,
    backupName: previousName,
  }
}

export function commitPaperImportLatestSwap(swap, beforeMarkerCleanup) {
  if (!swap) return
  const assertCommitted = () => {
    swap.observation.assertUnchanged()
    swap.targetProof.assertUnchanged(swap.latestDir)
    assertDirectoryRole(swap.latestDir, swap.tempIdentity)
    assertDirectoryRole(swap.tempLatest, null)
  }
  if (swap.movedPrevious && !swap.keepPrevious) {
    assertCommitted()
    swap.previousProof.assertUnchanged(swap.previousLatest)
    assertCommitted()
    publicationNaming(() => rmSync(swap.previousLatest, { recursive: true }))
  }
  const assertTail = () => {
    if (swap.keepPrevious) swap.previousProof.assertUnchanged(swap.previousLatest)
    else assertDirectoryRole(swap.previousLatest, null)
    assertCommitted()
  }
  assertTail()
  const assertWitness = beforeMarkerCleanup?.(swap.backupName, swap.writerTreeProof)
  assertWitness?.()
  assertTail()
  publicationNaming(() => rmSync(swap.journalPath))
  if (beforeMarkerCleanup) syncFileOrDirectory(path.dirname(swap.journalPath))
}

const publicPromotionRefFile = 'canonical-paper-publication-ref-v1.json'

function syncFileOrDirectory(target) {
  const fd = openSync(target, 'r')
  try { fsyncSync(fd) } finally { closeSync(fd) }
}

function latestTreeDigest(directory, { omitRef = false, sync = false, observe = null } = {}) {
  const hash = createHash('sha256')
  function visit(relative = '') {
    const target = path.join(directory, relative)
    const stat = lstatSync(target, { bigint: Boolean(observe) })
    if (stat.isDirectory()) {
      const children = readdirSync(target).sort()
      observe?.(target, stat, relative, null, children)
      hash.update(JSON.stringify([relative, 'directory']))
      for (const name of children) {
        if (omitRef && relative === '' && name === publicPromotionRefFile) continue
        visit(path.join(relative, name))
      }
    } else if (stat.isFile()) {
      let bytes
      if (observe) {
        const fd = openSync(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
        try {
          const stamp = publicationPathStamp(stat)
          if (publicationPathStamp(fstatSync(fd, { bigint: true })) !== stamp) {
            throw new Error(`Rollback evidence changed: ${target}`)
          }
          bytes = readFileSync(fd)
          if (publicationPathStamp(fstatSync(fd, { bigint: true })) !== stamp) {
            throw new Error(`Rollback evidence changed: ${target}`)
          }
        } finally { closeSync(fd) }
        observe(target, stat, relative, bytes)
      } else {
        bytes = readFileSync(target)
      }
      hash.update(JSON.stringify([relative, bytes.length])).update(bytes)
    } else throw new Error(`Unexpected file in publication directory: ${target}`)
    if (sync) syncFileOrDirectory(target)
  }
  visit()
  return hash.digest('hex')
}

function observeRollbackTree(paperDir, relative, paperId, { backupName, metadataOnly = false } = {}) {
  const backup = backupName ?? (relative === 'latest' ? null : relative)
  const backupDir = backup && path.join(paperDir, backup)
  const latest = path.join(paperDir, 'latest')
  const directory = path.join(paperDir, relative)
  if (directory !== latest && directory !== backupDir) throw new Error('Invalid rollback evidence location')
  const assets = path.dirname(paperDir)
  const commonParents = [assets, paperDir].map(name => [name, directoryIdentity(name)])
  const backupParent = backupDir && path.dirname(backupDir)
  const backupParentId = backupParent && directoryIdentity(backupParent)
  if (commonParents.some(([, id]) => !id) || (backupDir && !backupParentId && relative !== 'latest')) {
    throw new Error('Missing rollback evidence ancestor')
  }
  const assertParents = location => {
    for (const [name, id] of commonParents) assertDirectoryRole(name, id)
    if (location === backupDir) assertDirectoryRole(backupParent, backupParentId)
  }
  assertParents(directory)
  const required = new Map([[publicPromotionRefFile, null], ['paper-asset.json', null],
    ['answer-key.json', null], ['import-meta.json', null]])
  const entries = new Map()
  function capture(stat, name, bytes, children) {
    entries.set(name, stat.isDirectory()
      ? { directory: `${stat.dev}:${stat.ino}`, children }
      : { file: publicationPathStamp(stat) })
    if (bytes && required.has(name)) required.set(name, JSON.parse(bytes))
  }
  function visitMetadata(name = '') {
    const target = path.join(directory, name)
    const stat = lstatSync(target, { bigint: true })
    if (stat.isDirectory()) {
      const children = readdirSync(target).sort()
      capture(stat, name, null, children)
      for (const child of children) visitMetadata(path.join(name, child))
    } else if (stat.isFile()) capture(stat, name)
    else throw new Error(`Unexpected rollback tree entry: ${target}`)
  }
  let digest
  if (metadataOnly) visitMetadata()
  else digest = latestTreeDigest(directory, { observe(_target, stat, name, bytes, children) {
    capture(stat, name, bytes, children)
  } })
  const rootIdentity = entries.get('')?.directory
  const metadataDigest = createHash('sha256').update(JSON.stringify([...entries])).digest('hex')
  const assertUnchanged = (location = directory) => {
    if (location !== latest && location !== backupDir) throw new Error('Unrelated rollback evidence location')
    assertParents(location)
    assertDirectoryRole(location, rootIdentity)
    for (const [relativePath, expected] of entries) {
      const name = path.join(location, relativePath)
      const stat = lstatSync(name, { bigint: true, throwIfNoEntry: false })
      if (expected.directory) {
        if (!stat?.isDirectory() || `${stat.dev}:${stat.ino}` !== expected.directory
          || JSON.stringify(readdirSync(name).sort()) !== JSON.stringify(expected.children)) {
          throw new Error(`Rollback evidence changed: ${name}`)
        }
      } else if (!stat?.isFile() || publicationPathStamp(stat) !== expected.file) {
        throw new Error(`Rollback evidence changed: ${name}`)
      }
    }
    assertDirectoryRole(location, rootIdentity)
    assertParents(location)
  }
  const ref = required.get(publicPromotionRefFile)
  const paper = required.get('paper-asset.json')?.paper
  const answers = required.get('answer-key.json')
  const meta = required.get('import-meta.json')
  if (!metadataOnly && (!validRollbackTreeRef(ref, paperId) || paper?.paperId !== paperId
    || paper.assetVersion !== ref.sourceAssetVersion || answers?.paperId !== paperId
    || answers.sourceAssetVersion !== ref.sourceAssetVersion
    || !answers.answers || typeof answers.answers !== 'object' || Array.isArray(answers.answers)
    || meta?.paperId !== paperId)) throw new Error(`Incomplete rollback tree: ${directory}`)
  assertUnchanged()
  return { tree: { relative, rootIdentity, digest, metadataDigest, ref }, assertUnchanged }
}

function validRollbackTreeRef(ref, paperId) {
  return ref?.paperId === paperId && Number.isSafeInteger(ref.sourceAssetVersion) && ref.sourceAssetVersion > 0
    && /^v[1-9]\d*$/u.test(ref.versionName) && /^sha256:[a-f0-9]{64}$/u.test(ref.publicationDigest)
}

export function proveRollbackTree(paperDir, relative, paperId, { backupName, baseline } = {}) {
  const proof = observeRollbackTree(paperDir, relative, paperId, { backupName })
  if (baseline && (proof.tree.rootIdentity !== baseline.rootIdentity || proof.tree.digest !== baseline.digest
    || proof.tree.metadataDigest !== baseline.metadataDigest || digestJson(proof.tree.ref) !== digestJson(baseline.ref))) {
    throw new Error(`Rollback tree disagrees with its original journal: ${paperId}`)
  }
  return proof
}

export function observeLatestSwapJournal(paperAssetsDir, paperId) {
  const observation = observePublicationJournal(path.join(paperAssetsDir, paperId, latestSwapJournalFileName))
  if (!observation.journal) return observation
  const raw = observation.journal
  const phase = Object.hasOwn(raw, 'phase') ? raw.phase : 'latest_prepared'
  const operation = Object.hasOwn(raw, 'operation') ? raw.operation : phase === 'latest_prepared' ? 'publish' : null
  const invalid = () => { throw new Error(`Invalid latest swap journal for ${paperId}`) }
  if (raw.schemaVersion !== 'paper-import-latest-swap-v1' || typeof raw.targetVersion !== 'string'
    || !/^v[1-9]\d*$/.test(raw.targetVersion)) invalid()

  const validVersion = ref => ref?.paperId === paperId && Number.isSafeInteger(ref.sourceAssetVersion)
    && ref.sourceAssetVersion > 0 && /^v[1-9]\d*$/u.test(ref.versionName)
  if (Object.hasOwn(raw, 'previous')) {
    const previous = raw.previous
    if (operation !== 'publish' || phase !== 'latest_prepared') invalid()
    if (previous === null) {
      if (raw.hadLatest !== false) invalid()
    } else if (previous?.kind === 'unregistered-original') {
      if (!raw.hadLatest || previous.paperId !== paperId || !Number.isSafeInteger(previous.assetVersion)
        || previous.assetVersion < 1 || !/^\d+:\d+$/u.test(previous.directoryIdentity)
        || !/^\d+:\d+:\d+:-?\d+:-?\d+$/u.test(previous.assetStamp)
        || !/^sha256:[a-f0-9]{64}$/u.test(previous.assetSha256)) invalid()
    } else if (raw.hadLatest !== true || !validVersion(previous)
      || (previous.legacy === true ? previous.versionName !== `v${previous.sourceAssetVersion}`
        || typeof previous.sourceHash !== 'string' || !previous.sourceHash
        : Object.hasOwn(previous, 'legacy') || !/^sha256:[a-f0-9]{64}$/u.test(previous.publicationDigest))) invalid()
  }
  const versionStage = typeof raw.tempVersion === 'string'
    && new RegExp(`^\\.tmp-${raw.targetVersion}-[a-f0-9-]+$`).test(raw.tempVersion)
  if (operation !== 'version_only'
    && ['targetVisibility', 'publicationDigest'].some(key => Object.hasOwn(raw, key))) invalid()
  const validIdentity = key => typeof raw[key] === 'string' && /^\d+:\d+$/u.test(raw[key])
  if (Object.hasOwn(raw, 'stagedDirectory') && (!validIdentity('stagedDirectory')
    || !['publish', 'version_only'].includes(operation) || !versionStage)) invalid()
  if (Object.hasOwn(raw, 'tempLatestIdentity') && (!validIdentity('tempLatestIdentity')
    || phase !== 'latest_prepared' || !['publish', 'rollback'].includes(operation))) invalid()
  if (Object.hasOwn(raw, 'rollbackTree')) {
    const tree = raw.rollbackTree
    if (operation !== 'rollback' || phase !== 'latest_prepared' || !isRollbackBackupName(raw.previousLatest)
      || typeof tree?.rootIdentity !== 'string' || !/^\d+:\d+$/u.test(tree.rootIdentity)
      || !/^[a-f0-9]{64}$/u.test(tree.digest) || !/^[a-f0-9]{64}$/u.test(tree.metadataDigest)
      || !validRollbackTreeRef(tree.ref, paperId) || tree.ref.versionName === raw.targetVersion) invalid()
  }
  if (operation !== 'promote_public'
    && ['operationId', 'identity', 'stagedIdentity', 'versionDigest', 'previousIdentity', 'previousDigest']
      .some(key => Object.hasOwn(raw, key))) invalid()
  if (phase === 'version_staged') {
    if (!['publish', 'version_only'].includes(operation) || !versionStage
      || ['tempLatest', 'previousLatest', 'hadLatest'].some(key => Object.hasOwn(raw, key))) invalid()
    if (operation === 'version_only' && (raw.targetVisibility !== 'staff'
      || typeof raw.publicationDigest !== 'string' || !/^sha256:[a-f0-9]{64}$/.test(raw.publicationDigest)
      || typeof raw.stagedDirectory !== 'string' || !/^\d+:\d+$/.test(raw.stagedDirectory))) invalid()
  } else {
    if (phase !== 'latest_prepared' || !['publish', 'rollback', 'promote_public'].includes(operation)
      || typeof raw.tempLatest !== 'string' || !/^\.latest-tmp-[a-f0-9-]+$/.test(raw.tempLatest)
      || typeof raw.previousLatest !== 'string'
      || (!/^\.latest-prev-[a-f0-9-]+$/.test(raw.previousLatest)
        && !(operation === 'rollback' && isRollbackBackupName(raw.previousLatest)))
      || typeof raw.hadLatest !== 'boolean' || (operation === 'rollback' && !raw.hadLatest)
      || (raw.tempVersion != null && !(operation === 'publish' && versionStage))) invalid()
    if (operation === 'promote_public' && (typeof raw.operationId !== 'string' || !raw.operationId
      || !raw.identity || typeof raw.identity !== 'object' || Array.isArray(raw.identity)
      || typeof raw.stagedIdentity !== 'string' || !/^\d+:\d+$/.test(raw.stagedIdentity)
      || typeof raw.versionDigest !== 'string' || !/^[a-f0-9]{64}$/.test(raw.versionDigest)
      || (raw.hadLatest
        ? typeof raw.previousIdentity !== 'string' || !/^\d+:\d+$/.test(raw.previousIdentity)
          || typeof raw.previousDigest !== 'string' || !/^[a-f0-9]{64}$/.test(raw.previousDigest)
        : raw.previousIdentity !== null || raw.previousDigest !== null))) invalid()
  }
  return { ...observation, journal: { ...raw, phase, operation } }
}

export function readLatestSwapJournal(paperAssetsDir, paperId) {
  return observeLatestSwapJournal(paperAssetsDir, paperId).journal
}

// Both the initial swap and explicit recovery run under the bank writer lock.
// The original journal also covers a successor that reuses this staged tree.
export function publicPromotionLatest({ paperAssetsDir, ref, identity, operationIds, action, reservedObservation }) {
  const paperDir = path.join(paperAssetsDir, ref.paperId)
  const journalPath = path.join(paperDir, latestSwapJournalFileName)
  const versionDir = path.join(paperDir, 'versions', ref.versionName)
  const latest = path.join(paperDir, 'latest')
  const conflict = () => { throw new Error(`Ambiguous public promotion latest swap for ${ref.paperId}`) }
  let observation = reservedObservation ?? observeLatestSwapJournal(paperAssetsDir, ref.paperId)
  observation.assertUnchanged()
  let { journal } = observation
  if (!journal) {
    if (action === 'cleanup' || action === 'restore') return
    if (action === 'committed') return conflict()
    const previousIdentity = directoryIdentity(latest)
    if (previousIdentity) {
      const previousPaper = JSON.parse(readFileSync(path.join(latest, 'paper-asset.json'), 'utf8'))?.paper
      if (previousPaper?.paperId !== ref.paperId || !Number.isSafeInteger(previousPaper.assetVersion)
        || previousPaper.assetVersion < 1 || previousPaper.assetVersion >= ref.sourceAssetVersion) return conflict()
    }
    if (action === 'inspect_staff') return
    const tempLatest = `.latest-tmp-${randomUUID()}`
    const temp = path.join(paperDir, tempLatest)
    let createdTemp = false
    let tempIdentity = null
    try {
      const versionDigest = latestTreeDigest(versionDir)
      mkdirSync(temp)
      createdTemp = true
      tempIdentity = directoryIdentity(temp)
      for (const entry of readdirSync(versionDir)) {
        cpSync(path.join(versionDir, entry), path.join(temp, entry), { recursive: true, errorOnExist: true, force: false })
      }
      writeJson(path.join(temp, publicPromotionRefFile), ref)
      if (latestTreeDigest(temp, { omitRef: true, sync: true }) !== versionDigest) return conflict()
      syncFileOrDirectory(path.join(temp, publicPromotionRefFile))
      journal = { schemaVersion: 'paper-import-latest-swap-v1', phase: 'latest_prepared',
        operation: 'promote_public', operationId: operationIds[0], identity, targetVersion: ref.versionName,
        tempLatest, previousLatest: `.latest-prev-${randomUUID()}`, hadLatest: previousIdentity !== null,
        previousIdentity, previousDigest: previousIdentity ? latestTreeDigest(latest) : null,
        stagedIdentity: tempIdentity, versionDigest }
      observation = writePublicationJournal(journalPath, journal)
    } catch (error) {
      if (!error.journalInstalled && !error.preserveRecoveryState && createdTemp
        && !discardUnreferencedLatest(paperAssetsDir, ref.paperId, temp, tempIdentity)) {
        error.preserveRecoveryState = true
      }
      throw error
    }
  }
  if (journal.operation !== 'promote_public' || !operationIds.includes(journal.operationId)
    || digestJson(journal.identity) !== digestJson(identity) || journal.targetVersion !== ref.versionName
    || (action !== 'cleanup' && journal.versionDigest !== latestTreeDigest(versionDir))) return conflict()
  const temp = path.join(paperDir, journal.tempLatest)
  const previous = path.join(paperDir, journal.previousLatest)
  const latestId = directoryIdentity(latest)
  const tempId = directoryIdentity(temp)
  const previousId = directoryIdentity(previous)
  function assertStaged(directory) {
    const actualRef = JSON.parse(readFileSync(path.join(directory, publicPromotionRefFile), 'utf8'))
    if (digestJson(actualRef) !== digestJson(ref)
      || (action !== 'cleanup' && latestTreeDigest(directory, { omitRef: true }) !== journal.versionDigest)) conflict()
  }
  function assertRoles(expectedLatest, expectedTemp, expectedPrevious) {
    observation.assertUnchanged()
    assertDirectoryRole(latest, expectedLatest)
    assertDirectoryRole(temp, expectedTemp)
    assertDirectoryRole(previous, expectedPrevious)
  }
  if (action === 'committed' || action === 'cleanup') {
    if (latestId !== journal.stagedIdentity || tempId !== null
      || (previousId !== journal.previousIdentity && !(action === 'cleanup' && previousId === null))) return conflict()
    assertStaged(latest)
    if (action === 'cleanup') {
      assertRoles(latestId, tempId, previousId)
      if (previousId !== null) publicationNaming(() => rmSync(previous, { recursive: true }))
      syncFileOrDirectory(paperDir)
      assertStaged(latest)
      assertRoles(latestId, tempId, null)
      publicationNaming(() => rmSync(journalPath))
      syncFileOrDirectory(paperDir)
    } else if (previousId !== null && latestTreeDigest(previous) !== journal.previousDigest) return conflict()
    return observation
  }
  const swapped = latestId === journal.stagedIdentity && tempId === null && previousId === journal.previousIdentity
  const moved = journal.hadLatest && latestId === null && tempId === journal.stagedIdentity
    && previousId === journal.previousIdentity
  const restored = latestId === journal.previousIdentity && tempId === journal.stagedIdentity && previousId === null
  if (!swapped && !moved && !restored) return conflict()
  assertStaged(swapped ? latest : temp)
  if (journal.hadLatest && latestTreeDigest(restored ? latest : previous) !== journal.previousDigest) return conflict()
  if (action === 'inspect_staff') return observation
  assertRoles(latestId, tempId, previousId)
  if (action === 'restore') {
    if (swapped) {
      renamePublicationDirectory(latest, temp, latestId)
      syncFileOrDirectory(paperDir)
    }
    if (journal.hadLatest && !restored) {
      assertRoles(null, journal.stagedIdentity, journal.previousIdentity)
      renamePublicationDirectory(previous, latest, journal.previousIdentity)
      syncFileOrDirectory(paperDir)
    }
    assertRoles(journal.previousIdentity, journal.stagedIdentity, null)
    return observation
  }
  if (!restored) return conflict()
  if (journal.hadLatest) {
    renamePublicationDirectory(latest, previous, latestId)
    syncFileOrDirectory(paperDir)
  }
  assertRoles(null, journal.stagedIdentity, journal.previousIdentity)
  renamePublicationDirectory(temp, latest, journal.stagedIdentity)
  syncFileOrDirectory(paperDir)
  assertRoles(journal.stagedIdentity, null, journal.previousIdentity)
  return observation
}

export function captureUnregisteredImportLatest(directory, paperId) {
  const invalid = () => { throw new Error(`Ambiguous unregistered original latest for ${paperId}`) }
  const identity = directoryIdentity(directory)
  const expectPaths = location => {
    if (!identity || directoryIdentity(location) !== identity
      || lstatSync(path.join(location, publicPromotionRefFile), { throwIfNoEntry: false })
      || lstatSync(path.join(location, 'import-meta.json'), { throwIfNoEntry: false })) invalid()
  }
  expectPaths(directory)
  const header = observePublicationJson(path.join(directory, 'paper-asset.json'))
  const paper = header.value?.paper
  const assetVersion = Number(paper?.assetVersion)
  if (paper?.paperId !== paperId || !Number.isSafeInteger(assetVersion) || assetVersion < 1) invalid()
  const binding = { kind: 'unregistered-original', paperId, assetVersion,
    directoryIdentity: identity, assetStamp: header.identity,
    assetSha256: `sha256:${createHash('sha256').update(header.bytes).digest('hex')}` }
  const proof = {
    binding,
    assertUnchanged(location = directory) {
      expectPaths(location)
      if (publicationPathStamp(lstatSync(path.join(location, 'paper-asset.json'), {
        bigint: true, throwIfNoEntry: false,
      })) !== header.identity) invalid()
    },
  }
  proof.assertUnchanged()
  return proof
}

function proveUnregisteredImportLatest(directory, paperId, expected) {
  const proof = captureUnregisteredImportLatest(directory, paperId)
  const { binding } = proof
  if (binding.directoryIdentity !== expected.directoryIdentity || binding.assetVersion !== expected.assetVersion
    || binding.assetStamp !== expected.assetStamp || binding.assetSha256 !== expected.assetSha256) {
    throw new Error(`Ambiguous interrupted latest swap for ${paperId}: original latest changed`)
  }
  return proof
}

function observeImportCopy(directory, paperId, versionName, binding, { headerOnly = false, predecessor = false } = {}) {
  const invalid = () => { throw new Error(`Ambiguous interrupted latest swap for ${paperId}: asset identity disagrees at ${directory}`) }
  const identity = directoryIdentity(directory)
  if (!identity) invalid()
  // Independent Canonical publishes a ref-only latest. Its optional
  // compatibility head participates in stability, not in its ref identity.
  const canonicalPredecessor = predecessor && binding?.publicationDigest && !binding.legacy
  const assetName = 'paper-asset.json'
  const header = (canonicalPredecessor ? observePublicationFile : observePublicationJson)(path.join(directory, assetName))
  const sourceAssetVersion = binding?.sourceAssetVersion ?? Number(versionName.slice(1))
  if (canonicalPredecessor && header.bytes) {
    let paper
    try { paper = JSON.parse(header.bytes)?.paper }
    catch (error) { if (!(error instanceof SyntaxError)) throw error }
    if (paper && typeof paper === 'object' && !Array.isArray(paper)
      && ((Object.hasOwn(paper, 'paperId') && paper.paperId !== binding.paperId)
        || (Object.hasOwn(paper, 'assetVersion') && paper.assetVersion !== sourceAssetVersion))) invalid()
  }
  if (!canonicalPredecessor && (header.value?.paper?.paperId !== paperId
    || header.value?.paper?.assetVersion !== sourceAssetVersion)) invalid()
  const observed = [[assetName, header]]
  if (!headerOnly) {
    const ref = observePublicationJson(path.join(directory, publicPromotionRefFile))
    observed.push([publicPromotionRefFile, ref])
    if (binding?.legacy) {
      const metaName = 'import-meta.json'
      const meta = observePublicationJson(path.join(directory, metaName))
      observed.push([metaName, meta])
      if (ref.value || meta.value?.paperId !== paperId || meta.value?.sourceFileSha256 !== binding.sourceHash) invalid()
    } else if (!ref.value || ref.value.paperId !== paperId || ref.value.versionName !== versionName
      || ref.value.sourceAssetVersion !== sourceAssetVersion
      || !/^sha256:[a-f0-9]{64}$/u.test(ref.value.publicationDigest)
      || (binding && ref.value.publicationDigest !== binding.publicationDigest)) invalid()
  }
  return {
    assertUnchanged(location = directory) {
      if (directoryIdentity(location) !== identity) invalid()
      for (const [name, entry] of observed) {
        if (location === directory) entry.assertUnchanged()
        else if ((publicationPathStamp(lstatSync(path.join(location, name), {
          bigint: true, throwIfNoEntry: false,
        })) ?? null) !== entry.identity) invalid()
      }
    },
  }
}

/**
 * Reconcile a durable latest-swap journal against SQLite after a restart.
 * SQLite is the commit authority: an uncommitted target is removed and the
 * byte-preserved previous latest directory is restored.
 */
export function recoverPaperImportLatestSwap({
  paperAssetsDir,
  paperId,
  publishedVersions,
  registeredTarget = false,
  targetBinding: rollbackTarget,
  currentBinding,
  hasRegistrations,
  previousBinding,
  currentCanonicalVersion = null,
  validateCommitted = null,
  validateRestored = null,
  observation,
  validateBeforeMutation,
  cleanupWriterBackupRoot,
  beforeRollbackMarkerCleanup,
}) {
  const paperDir = path.join(paperAssetsDir, paperId)
  const journalPath = path.join(paperDir, latestSwapJournalFileName)
  const { journal, assertUnchanged } = observation
  if (!journal) return { recovered: false }
  const { operation } = journal
  if (!['publish', 'rollback'].includes(operation)) throw new Error(`Invalid interrupted latest-swap journal for ${paperId}`)

  const targetVersion = Number(journal.targetVersion.slice(1))
  const published = new Set(publishedVersions)
  const latestDir = path.join(paperDir, 'latest')
  const previousLatest = journal.previousLatest
    ? path.join(paperDir, journal.previousLatest)
    : null
  const tempLatest = journal.tempLatest
    ? path.join(paperDir, journal.tempLatest)
    : null
  const tempVersion = journal.tempVersion
    ? path.join(paperDir, 'versions', journal.tempVersion)
    : null
  const versionDir = path.join(paperDir, 'versions', journal.targetVersion)
  const committed = currentCanonicalVersion === journal.targetVersion
    || (
      currentCanonicalVersion === null
      && operation === 'publish'
      && published.has(targetVersion)
    )

  const ambiguous = () => { throw new Error(`Ambiguous interrupted latest swap for ${paperId}`) }
  const remove = candidate => {
    if (candidate) publicationNaming(() => rmSync(candidate, { recursive: true }))
  }
  function assertDirectory(candidate, identity) {
    if (directoryIdentity(candidate) !== identity) ambiguous()
  }
  const cleanupMarker = (assertRetained = () => {}, retainedPath) => {
    assertRetained()
    assertUnchanged()
    const assertWitness = beforeRollbackMarkerCleanup?.(retainedPath, committed)
    assertWitness?.()
    assertRetained()
    assertUnchanged()
    publicationNaming(() => rmSync(journalPath))
    if (beforeRollbackMarkerCleanup) syncFileOrDirectory(paperDir)
  }

  if (journal.phase === 'version_staged') {
    const staged = directoryIdentity(tempVersion)
    const installed = directoryIdentity(versionDir)
    if (committed || registeredTarget || published.has(targetVersion) || (staged && installed)
      || (journal.stagedDirectory && [staged, installed].some(id => id && id !== journal.stagedDirectory))) ambiguous()
    const owned = installed ? versionDir : staged ? tempVersion : null
    if (owned) {
      const proof = observeImportCopy(owned, paperId, journal.targetVersion, null, { headerOnly: true })
      validateRestored?.()
      assertUnchanged()
      proof.assertUnchanged()
    }
    if (!owned) validateRestored?.()
    assertUnchanged()
    assertDirectory(tempVersion, staged)
    assertDirectory(versionDir, installed)
    remove(owned)
    cleanupMarker(() => {
      assertDirectory(tempVersion, null)
      assertDirectory(versionDir, null)
    })
    return { recovered: true, targetVersion, targetVersionName: journal.targetVersion, operation }
  }

  if (operation === 'rollback' && !validateBeforeMutation) ambiguous()
  const latest = directoryIdentity(latestDir)
  const backup = directoryIdentity(previousLatest)
  const prepared = directoryIdentity(tempLatest)
  const stagedVersion = tempVersion && directoryIdentity(tempVersion)
  const installedVersion = operation === 'publish' && directoryIdentity(versionDir)
  if ((backup && !journal.hadLatest) || (stagedVersion && installedVersion)
    || (journal.tempLatestIdentity && prepared && prepared !== journal.tempLatestIdentity)
    || (journal.stagedDirectory && [stagedVersion, installedVersion].some(id => id && id !== journal.stagedDirectory))) ambiguous()

  const ordinary = operation === 'publish'
  const original = journal.previous?.kind === 'unregistered-original' ? journal.previous : null
  if (original && ((!committed && hasRegistrations?.())
    || ((committed || backup) && latest === original.directoryIdentity))) ambiguous()
  const provePrevious = directory => {
    if (original) return proveUnregisteredImportLatest(directory, paperId, original)
    const proof = previousBinding?.(committed, journal.previous)
    if (!proof || (journal.previous && digestJson(journal.previous) !== digestJson(proof))) ambiguous()
    return observeImportCopy(directory, paperId, proof.versionName, proof, { predecessor: true })
  }
  if (committed) {
    if (operation === 'rollback' && isRollbackBackupName(journal.previousLatest) && !backup) ambiguous()
    if (!latest || prepared || (journal.tempLatestIdentity && latest !== journal.tempLatestIdentity)) ambiguous()
    const target = observeImportCopy(latestDir, paperId, journal.targetVersion, currentBinding)
    const predecessor = ordinary && backup ? provePrevious(previousLatest) : null
    const stage = stagedVersion
      ? observeImportCopy(tempVersion, paperId, journal.targetVersion, null, { headerOnly: true })
      : null
    validateCommitted?.(targetVersion)
    const retainedPath = backup ? previousLatest : latestDir
    validateBeforeMutation?.(retainedPath)
    const assertTarget = () => {
      assertUnchanged()
      target.assertUnchanged()
      validateBeforeMutation?.(backup && isRollbackBackupName(journal.previousLatest) ? retainedPath : undefined)
    }
    assertTarget()
    predecessor?.assertUnchanged()
    stage?.assertUnchanged()
    assertDirectory(previousLatest, backup)
    if (backup && !isRollbackBackupName(journal.previousLatest)) {
      assertTarget()
      remove(previousLatest)
    }
    if (stage) {
      stage.assertUnchanged()
      assertTarget()
      remove(tempVersion)
    }
    cleanupMarker(() => {
      assertTarget()
      assertDirectory(tempLatest, null)
      if (tempVersion) assertDirectory(tempVersion, null)
      assertDirectory(previousLatest, isRollbackBackupName(journal.previousLatest) ? backup : null)
    }, retainedPath)
    return { recovered: false, finalized: true, targetVersion, targetVersionName: journal.targetVersion, operation }
  }

  // After the predecessor has been restored, its version number alone says
  // nothing about who owns latest. Before installation, the prepared tree
  // still occupies its own name.
  const installed = latest && !prepared && (backup || !journal.hadLatest)
  if ((installed && journal.tempLatestIdentity && latest !== journal.tempLatestIdentity)
    || (backup && latest && !installed)
    || (journal.hadLatest && !backup && !latest)
    || (latest && !journal.hadLatest && !installed)
    || (operation === 'publish' && (registeredTarget || published.has(targetVersion)))) ambiguous()

  let targetReport
  let targetBinding = rollbackTarget
  if (ordinary && (installed || prepared)) {
    const targetDirectory = installedVersion ? versionDir : stagedVersion ? tempVersion : null
    if (!targetDirectory) ambiguous()
    targetReport = observePublicationJson(path.join(targetDirectory, 'publish-report.json'))
    const report = targetReport.value
    if (report?.paperId !== paperId || report.versionName !== journal.targetVersion
      || report.assetVersion !== targetVersion || !/^sha256:[a-f0-9]{64}$/u.test(report.canonicalPublicationDigest)) ambiguous()
    targetBinding = { publicationDigest: report.canonicalPublicationDigest }
  }
  const target = installed ? observeImportCopy(latestDir, paperId, journal.targetVersion, targetBinding) : null
  const predecessorPath = backup ? previousLatest : latestDir
  let predecessor
  let unboundRef
  if (journal.hadLatest) {
    if (!ordinary) {
      if (!currentBinding) ambiguous()
      predecessor = observeImportCopy(predecessorPath, paperId, currentBinding.versionName, currentBinding)
    } else if (backup || original || !prepared || Object.hasOwn(journal, 'previous') || hasRegistrations?.()) {
      predecessor = provePrevious(predecessorPath)
    } else {
      // Old prepared marker, untouched unregistered latest. The new copy is
      // still under its private name and cannot provide evidence for latest.
      unboundRef = observePublicationJson(path.join(latestDir, publicPromotionRefFile))
      if (unboundRef.value || latest === prepared) ambiguous()
    }
  }
  const preparedProof = prepared ? observeImportCopy(tempLatest, paperId, journal.targetVersion, targetBinding) : null
  const stage = stagedVersion || installedVersion
    ? observeImportCopy(stagedVersion ? tempVersion : versionDir, paperId, journal.targetVersion, null, { headerOnly: true })
    : null
  validateBeforeMutation?.(predecessorPath)
  const assertBefore = () => {
    assertUnchanged()
    targetReport?.assertUnchanged()
    preparedProof?.assertUnchanged()
    stage?.assertUnchanged()
    validateBeforeMutation?.(predecessorPath)
  }
  assertBefore()
  assertDirectory(latestDir, latest)
  assertDirectory(previousLatest, backup)
  predecessor?.assertUnchanged()
  unboundRef?.assertUnchanged()
  target?.assertUnchanged()
  assertUnchanged()
  if (installed) remove(latestDir)
  if (backup) {
    assertBefore()
    assertDirectory(latestDir, null)
    predecessor.assertUnchanged()
    renamePublicationDirectory(previousLatest, latestDir, backup)
  }
  const assertRestored = () => {
    assertUnchanged()
    validateBeforeMutation?.(latestDir)
    if (predecessor) predecessor.assertUnchanged(latestDir)
    else {
      assertDirectory(latestDir, journal.hadLatest ? latest : null)
      unboundRef?.assertUnchanged()
    }
  }
  validateRestored?.()
  if (preparedProof) {
    assertRestored()
    targetReport?.assertUnchanged()
    stage?.assertUnchanged()
    preparedProof.assertUnchanged()
    assertRestored()
    remove(tempLatest)
  }
  if (stage) {
    assertRestored()
    targetReport?.assertUnchanged()
    stage.assertUnchanged()
    assertRestored()
    remove(stagedVersion ? tempVersion : versionDir)
  }
  if (cleanupWriterBackupRoot) {
    assertRestored()
    cleanupWriterBackupRoot()
  }
  cleanupMarker(() => {
    assertRestored()
    assertDirectory(previousLatest, null)
    assertDirectory(tempLatest, null)
    if (tempVersion) assertDirectory(tempVersion, null)
    if (ordinary) assertDirectory(versionDir, null)
  }, latestDir)
  return { recovered: true, targetVersion, targetVersionName: journal.targetVersion, operation }
}

export function cleanupPaperImportTempArtifacts(paperAssetsDir, paperId = null) {
  if (!existsSync(paperAssetsDir)) return []
  const removed = []
  for (const paperEntry of readdirSync(paperAssetsDir, { withFileTypes: true })) {
    if (!paperEntry.isDirectory() || (paperId && paperEntry.name !== paperId)) continue
    const paperDir = path.join(paperAssetsDir, paperEntry.name)
    if (existsSync(path.join(paperDir, latestSwapJournalFileName))) continue
    for (const entry of readdirSync(paperDir, { withFileTypes: true })) {
      if (entry.isDirectory() && (/^\.latest-tmp-/.test(entry.name) || /^\.latest-prev-/.test(entry.name))) {
        const target = path.join(paperDir, entry.name)
        rmSync(target, { recursive: true, force: true })
        removed.push(target)
      }
    }
    const versionsDir = path.join(paperDir, 'versions')
    if (!existsSync(versionsDir)) continue
    for (const entry of readdirSync(versionsDir, { withFileTypes: true })) {
      if (entry.isDirectory() && /^\.tmp-/.test(entry.name)) {
        const target = path.join(versionsDir, entry.name)
        rmSync(target, { recursive: true, force: true })
        removed.push(target)
      }
    }
  }
  return removed
}
