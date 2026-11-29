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
import { SOURCE_REFERENCES_FILE } from './sourceReferences.mjs'
import { PRODUCT_MANIFEST, readFrozenProducts } from './frozenProducts.mjs'
import {
  buildPaperNormalizedGroupsSidecar,
  rebindPaperNormalizedGroupsSidecar,
  PAPER_NORMALIZED_GROUPS_FILE_NAME,
  validatePaperNormalizedGroupsSidecar,
} from './normalization.mjs'

const readingChoiceAnalysisFileName = 'reading-choice-analysis-v1.json'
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
const latestSwapJournalFileName = '.latest-swap.json'

export function resolvePaperAssetReadPaths(paperAssetsDir, paperId, version = null, { scanVersions = true } = {}) {
  const paperDir = path.join(paperAssetsDir, paperId)
  if (version === 'latest') return {
    baseDir: path.join(paperDir, 'latest'),
    assetPath: path.join(paperDir, 'latest', 'paper-asset.json'),
    analysisPath: path.join(paperDir, 'latest', 'analyses', readingChoiceAnalysisFileName),
    normalizedGroupsPath: path.join(paperDir, 'latest', PAPER_NORMALIZED_GROUPS_FILE_NAME),
  }
  if (version) {
    return {
      baseDir: path.join(paperDir, 'versions', version),
      assetPath: path.join(paperDir, 'versions', version, 'paper-asset.json'),
      analysisPath: path.join(paperDir, 'versions', version, 'analyses', readingChoiceAnalysisFileName),
      normalizedGroupsPath: path.join(
        paperDir,
        'versions',
        version,
        PAPER_NORMALIZED_GROUPS_FILE_NAME,
      ),
    }
  }
  const latestBaseDir = path.join(paperDir, 'latest')
  if (existsSync(path.join(latestBaseDir, 'paper-asset.json'))) {
    return resolvePaperAssetReadPaths(paperAssetsDir, paperId, 'latest')
  }
  const versions = scanVersions ? listPaperAssetVersions(paperAssetsDir, paperId) : []
  if (versions.length > 0) {
    const latestVersion = `v${versions[versions.length - 1]}`
    return {
      baseDir: path.join(paperDir, 'versions', latestVersion),
      assetPath: path.join(paperDir, 'versions', latestVersion, 'paper-asset.json'),
      analysisPath: path.join(paperDir, 'versions', latestVersion, 'analyses', readingChoiceAnalysisFileName),
      normalizedGroupsPath: path.join(
        paperDir,
        'versions',
        latestVersion,
        PAPER_NORMALIZED_GROUPS_FILE_NAME,
      ),
    }
  }
  return {
    baseDir: paperDir,
    assetPath: path.join(paperDir, 'paper-asset.json'),
    analysisPath: path.join(paperDir, 'analyses', readingChoiceAnalysisFileName),
    normalizedGroupsPath: path.join(
      paperDir,
      PAPER_NORMALIZED_GROUPS_FILE_NAME,
    ),
  }
}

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

export function listPaperAssetVersions(paperAssetsDir, paperId) {
  const versionsDir = path.join(paperAssetsDir, paperId, 'versions')
  if (!existsSync(versionsDir)) return []
  return readdirSync(versionsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && /^v\d+$/.test(entry.name))
    .map((entry) => Number(entry.name.slice(1)))
    .filter((value) => Number.isInteger(value) && value > 0)
    .sort((a, b) => a - b)
}

export function computeNextPaperAssetVersion(paperAssetsDir, paperId) {
  const versions = listPaperAssetVersions(paperAssetsDir, paperId)
  return versions.length > 0 ? versions[versions.length - 1] + 1 : 1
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

function makeVersionedArtifacts(packageData, version, sealedNormalizedGroupsSidecar) {
  const paperAsset = JSON.parse(JSON.stringify(packageData.paperAsset))
  const answerKey = JSON.parse(JSON.stringify(packageData.answerKey))
  const importMeta = JSON.parse(JSON.stringify(packageData.importMeta))
  paperAsset.paper.assetVersion = version
  paperAsset.paper.status = 'published'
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
  mkdirSync(tempDir, { recursive: true })

  try {
    let corrupted = false
    for (const file of files) {
      if (file.source === 'generated.normalizedGroups' && forceFailureAt === 'sidecar-write') {
        throw new Error('Forced sidecar-write failure')
      }
      const target = path.join(tempDir, file.path)
      mkdirSync(path.dirname(target), { recursive: true })
      // The explicit failure hook corrupts only an already inventoried artifact.
      const corrupt = forceFailureAt === 'canonical-stage-corrupt'
        && file.source === 'sealed.artifacts' && !corrupted
      writeFileSync(target, corrupt ? '{"corrupt":true}\n' : file.bytes, { flag: 'wx' })
      if (corrupt) corrupted = true
      if (file.path === 'paper-asset.json' && forceFailureAt === 'version-write') {
        throw new Error('Forced version-write failure')
      }
    }
    if (packageData.frozenProducts
      && readFrozenProducts(tempDir, { required: true }).digest !== packageData.pdfProductApproval?.manifestDigest) {
      throw new Error(`${PRODUCT_MANIFEST} differs from the approved product commitment`)
    }
    if (beforeVersionCommit) beforeVersionCommit({ tempDir, versionDir, versionName })
    renameSync(tempDir, versionDir)
  } catch (error) {
    if (existsSync(tempDir)) rmSync(tempDir, { recursive: true, force: true })
    throw error
  }
  return { versionName, versionDir, artifacts }
}

export function beginPaperImportPublish({
  paperAssetsDir,
  paperId,
  versionName,
  tempVersionDir,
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
  if (existsSync(journalPath)) {
    throw new Error(`Interrupted latest swap must be recovered before publishing ${paperId}`)
  }
  const journal = {
    schemaVersion: 'paper-import-latest-swap-v1',
    phase: 'version_staged',
    operation: staffDigest ? 'version_only' : 'publish',
    targetVersion: versionName,
    tempVersion: path.basename(tempVersionDir),
    ...(staffDigest ? {
      targetVisibility: 'staff',
      publicationDigest: staffDigest,
      stagedDirectory: directoryIdentity(tempVersionDir),
    } : {}),
  }
  if (staffDigest) writeFileSync(journalPath, JSON.stringify(journal), { flag: 'wx' })
  else writeJson(journalPath, journal)
  return journalPath
}

function directoryIdentity(directory) {
  const stat = lstatSync(directory, { bigint: true, throwIfNoEntry: false })
  if (!stat) return null
  if (!stat.isDirectory()) throw new Error('Unexpected version staging path')
  return `${stat.dev}:${stat.ino}`
}

export function recoverPaperImportVersionOnly({ paperAssetsDir, paperId, versionName, publicationDigest, inspect }) {
  const paperDir = path.join(paperAssetsDir, paperId)
  const journalPath = path.join(paperDir, latestSwapJournalFileName)
  const entry = lstatSync(journalPath, { throwIfNoEntry: false })
  if (!entry) return { recovered: false }
  if (!entry.isFile()) throw new Error(`Invalid version-only journal path for ${paperId}`)
  const journal = JSON.parse(readFileSync(journalPath, 'utf8'))
  if (!/^v[1-9]\d*$/.test(versionName) || journal.schemaVersion !== 'paper-import-latest-swap-v1'
    || journal.operation !== 'version_only' || journal.phase !== 'version_staged'
    || journal.targetVisibility !== 'staff' || journal.targetVersion !== versionName
    || !/^sha256:[a-f0-9]{64}$/.test(publicationDigest) || journal.publicationDigest !== publicationDigest
    || !/^\d+:\d+$/.test(journal.stagedDirectory)
    || !new RegExp(`^\\.tmp-${versionName}-[a-f0-9-]+$`).test(journal.tempVersion)) {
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
  if (!committed && installed) rmSync(version, { recursive: true })
  if (staged) rmSync(stage, { recursive: true })
  rmSync(journalPath)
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

export function swapPaperImportLatest({
  paperAssetsDir,
  paperId,
  versionDir,
  canonicalRef = null,
  deferCleanup = false,
  forceFailureAt = null,
  operation = 'publish',
}) {
  const paperDir = path.join(paperAssetsDir, paperId)
  const tempLatest = path.join(paperDir, `.latest-tmp-${randomUUID()}`)
  const latestDir = path.join(paperDir, 'latest')
  const keepPrevious = operation === 'rollback'
  const previousName = keepPrevious ? `.rollback-backups/${randomUUID()}` : `.latest-prev-${randomUUID()}`
  const previousLatest = path.join(paperDir, previousName)
  const journalPath = path.join(paperDir, latestSwapJournalFileName)

  let stagedJournal = null
  if (existsSync(journalPath)) {
    stagedJournal = JSON.parse(readFileSync(journalPath, 'utf8'))
    if (
      stagedJournal?.schemaVersion !== 'paper-import-latest-swap-v1'
      || stagedJournal.phase !== 'version_staged'
      || stagedJournal.operation !== 'publish'
      || operation !== 'publish'
      || stagedJournal.targetVersion !== path.basename(versionDir)
    ) {
      throw new Error(`Interrupted latest swap must be recovered before publishing ${paperId}`)
    }
  }

  mkdirSync(tempLatest, { recursive: true })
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

  let movedPrevious = false
  let createdBackupDir
  try {
    if (keepPrevious) {
      if (!existsSync(latestDir)) throw new Error('Rollback requires an existing latest directory')
      createdBackupDir = mkdirSync(path.dirname(previousLatest), { recursive: true })
    }
    writeJson(journalPath, {
      schemaVersion: 'paper-import-latest-swap-v1',
      phase: 'latest_prepared',
      operation,
      targetVersion: path.basename(versionDir),
      tempVersion: stagedJournal?.tempVersion || null,
      tempLatest: path.basename(tempLatest),
      previousLatest: previousName,
      hadLatest: existsSync(latestDir),
    })
    if (keepPrevious || existsSync(latestDir)) {
      renameSync(latestDir, previousLatest)
      movedPrevious = true
    }
    if (forceFailureAt === 'latest-swap') {
      throw new Error('Forced latest-swap failure')
    }
    renameSync(tempLatest, latestDir)
    if (!deferCleanup && movedPrevious && !keepPrevious) {
      rmSync(previousLatest, { recursive: true, force: true })
    }
    if (!deferCleanup) {
      rmSync(journalPath, { force: true })
    }
  } catch (error) {
    try {
      if (existsSync(tempLatest)) rmSync(tempLatest, { recursive: true, force: true })
      if (movedPrevious && existsSync(previousLatest) && !existsSync(latestDir)) {
        renameSync(previousLatest, latestDir)
      }
      if (createdBackupDir) rmdirSync(createdBackupDir)
      if (existsSync(journalPath)) rmSync(journalPath, { force: true })
    } catch {
      // Preserve the original swap failure.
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
  }
}

export function commitPaperImportLatestSwap(swap) {
  if (swap?.movedPrevious && !swap.keepPrevious && existsSync(swap.previousLatest)) {
    rmSync(swap.previousLatest, { recursive: true, force: true })
  }
  if (swap?.journalPath && existsSync(swap.journalPath)) {
    rmSync(swap.journalPath, { force: true })
  }
}

const publicPromotionRefFile = 'canonical-paper-publication-ref-v1.json'

function syncFileOrDirectory(target) {
  const fd = openSync(target, 'r')
  try { fsyncSync(fd) } finally { closeSync(fd) }
}

function latestTreeDigest(directory, { omitRef = false, sync = false } = {}) {
  const hash = createHash('sha256')
  function visit(relative = '') {
    const target = path.join(directory, relative)
    const stat = lstatSync(target)
    if (stat.isDirectory()) {
      hash.update(JSON.stringify([relative, 'directory']))
      for (const name of readdirSync(target).sort()) {
        if (omitRef && relative === '' && name === publicPromotionRefFile) continue
        visit(path.join(relative, name))
      }
    } else if (stat.isFile()) {
      const bytes = readFileSync(target)
      hash.update(JSON.stringify([relative, bytes.length])).update(bytes)
    } else throw new Error(`Unexpected file in publication directory: ${target}`)
    if (sync) syncFileOrDirectory(target)
  }
  visit()
  return hash.digest('hex')
}

export function readLatestSwapJournal(paperAssetsDir, paperId) {
  const journalPath = path.join(paperAssetsDir, paperId, latestSwapJournalFileName)
  let fd
  try { fd = openSync(journalPath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK) }
  catch (error) { if (error.code === 'ENOENT') return null; throw error }
  try {
    if (!fstatSync(fd).isFile()) throw new Error(`Invalid latest swap journal path for ${paperId}`)
    const journal = JSON.parse(readFileSync(fd, 'utf8'))
    if (!journal || typeof journal !== 'object' || Array.isArray(journal)
      || journal.schemaVersion !== 'paper-import-latest-swap-v1') {
      throw new Error(`Invalid latest swap journal for ${paperId}`)
    }
    return journal
  } finally {
    closeSync(fd)
  }
}

// Both the initial swap and explicit recovery run under the bank writer lock.
// The original journal also covers a successor that reuses this staged tree.
export function publicPromotionLatest({ paperAssetsDir, ref, identity, operationIds, action }) {
  const paperDir = path.join(paperAssetsDir, ref.paperId)
  const journalPath = path.join(paperDir, latestSwapJournalFileName)
  const versionDir = path.join(paperDir, 'versions', ref.versionName)
  const latest = path.join(paperDir, 'latest')
  const conflict = () => { throw new Error(`Ambiguous public promotion latest swap for ${ref.paperId}`) }
  let journal = readLatestSwapJournal(paperAssetsDir, ref.paperId)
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
    const versionDigest = latestTreeDigest(versionDir)
    cpSync(versionDir, temp, { recursive: true, errorOnExist: true, force: false })
    writeJson(path.join(temp, publicPromotionRefFile), ref)
    if (latestTreeDigest(temp, { omitRef: true, sync: true }) !== versionDigest) return conflict()
    syncFileOrDirectory(path.join(temp, publicPromotionRefFile))
    journal = { schemaVersion: 'paper-import-latest-swap-v1', phase: 'latest_prepared',
      operation: 'promote_public', operationId: operationIds[0], identity, targetVersion: ref.versionName,
      tempLatest, previousLatest: `.latest-prev-${randomUUID()}`, hadLatest: previousIdentity !== null,
      previousIdentity, previousDigest: previousIdentity ? latestTreeDigest(latest) : null,
      stagedIdentity: directoryIdentity(temp), versionDigest }
    const stagedJournal = `${temp}.json`
    writeFileSync(stagedJournal, JSON.stringify(journal), { flag: 'wx' })
    syncFileOrDirectory(stagedJournal)
    renameSync(stagedJournal, journalPath)
    syncFileOrDirectory(paperDir)
  }
  if (journal.phase !== 'latest_prepared'
    || journal.operation !== 'promote_public' || !operationIds.includes(journal.operationId)
    || digestJson(journal.identity) !== digestJson(identity) || journal.targetVersion !== ref.versionName
    || !/^\.latest-tmp-[a-f0-9-]+$/.test(journal.tempLatest) || !/^\.latest-prev-[a-f0-9-]+$/.test(journal.previousLatest)
    || typeof journal.hadLatest !== 'boolean' || (journal.previousIdentity !== null) !== journal.hadLatest
    || !/^\d+:\d+$/.test(journal.stagedIdentity)
    || (journal.hadLatest && !/^\d+:\d+$/.test(journal.previousIdentity))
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
  if (action === 'committed' || action === 'cleanup') {
    if (latestId !== journal.stagedIdentity || tempId !== null
      || (previousId !== journal.previousIdentity && !(action === 'cleanup' && previousId === null))) return conflict()
    assertStaged(latest)
    if (action === 'cleanup') {
      if (previousId !== null) rmSync(previous, { recursive: true })
      syncFileOrDirectory(paperDir)
      rmSync(journalPath)
      syncFileOrDirectory(paperDir)
    } else if (previousId !== null && latestTreeDigest(previous) !== journal.previousDigest) return conflict()
    return
  }
  const swapped = latestId === journal.stagedIdentity && tempId === null && previousId === journal.previousIdentity
  const moved = journal.hadLatest && latestId === null && tempId === journal.stagedIdentity
    && previousId === journal.previousIdentity
  const restored = latestId === journal.previousIdentity && tempId === journal.stagedIdentity && previousId === null
  if (!swapped && !moved && !restored) return conflict()
  assertStaged(swapped ? latest : temp)
  if (journal.hadLatest && latestTreeDigest(restored ? latest : previous) !== journal.previousDigest) return conflict()
  if (action === 'inspect_staff') return
  if (action === 'restore') {
    if (swapped) {
      renameSync(latest, temp)
      syncFileOrDirectory(paperDir)
    }
    if (journal.hadLatest && !restored) {
      renameSync(previous, latest)
      syncFileOrDirectory(paperDir)
    }
    return
  }
  if (!restored) return conflict()
  if (journal.hadLatest) {
    renameSync(latest, previous)
    syncFileOrDirectory(paperDir)
  }
  renameSync(temp, latest)
  syncFileOrDirectory(paperDir)
}

export function rollbackPaperImportLatestSwap(swap) {
  if (!swap) return
  if (existsSync(swap.latestDir)) {
    rmSync(swap.latestDir, { recursive: true, force: true })
  }
  if (swap.movedPrevious && existsSync(swap.previousLatest)) {
    renameSync(swap.previousLatest, swap.latestDir)
  }
  if (swap.createdBackupDir) rmdirSync(swap.createdBackupDir)
  if (swap.journalPath && existsSync(swap.journalPath)) {
    rmSync(swap.journalPath, { force: true })
  }
}

function readVersionFromAssetDir(dirPath) {
  const assetPath = path.join(dirPath, 'paper-asset.json')
  if (!existsSync(assetPath)) return null
  const version = Number(JSON.parse(readFileSync(assetPath, 'utf8'))?.paper?.assetVersion)
  return Number.isInteger(version) && version > 0 ? version : null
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
  currentCanonicalVersion = null,
  validateCommitted = null,
}) {
  const paperDir = path.join(paperAssetsDir, paperId)
  const journalPath = path.join(paperDir, latestSwapJournalFileName)
  if (!existsSync(journalPath)) return { recovered: false }

  const journal = JSON.parse(readFileSync(journalPath, 'utf8'))
  const phase = journal.phase || 'latest_prepared'
  const operation = journal.operation || 'publish'
  if (
    journal?.schemaVersion !== 'paper-import-latest-swap-v1'
    || !/^v[1-9]\d*$/.test(journal.targetVersion)
    || !['version_staged', 'latest_prepared'].includes(phase)
    || !['publish', 'rollback'].includes(operation)
    || (
      journal.tempVersion !== null
      && journal.tempVersion !== undefined
      && !new RegExp(`^\\.tmp-${journal.targetVersion}-[a-f0-9-]+$`).test(
        journal.tempVersion,
      )
    )
    || (
      phase === 'latest_prepared'
      && (
        !/^\.latest-tmp-[a-f0-9-]+$/.test(journal.tempLatest)
        || (!/^\.latest-prev-[a-f0-9-]+$/.test(journal.previousLatest)
          && !(operation === 'rollback' && isRollbackBackupName(journal.previousLatest)))
        || typeof journal.hadLatest !== 'boolean'
      )
    )
  ) {
    throw new Error(`Invalid interrupted latest-swap journal for ${paperId}`)
  }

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
  const committed = currentCanonicalVersion === targetVersion
    || (
      currentCanonicalVersion === null
      && operation === 'publish'
      && published.has(targetVersion)
    )

  if (committed) {
    if (readVersionFromAssetDir(latestDir) !== targetVersion) {
      throw new Error(`Committed latest swap is incomplete for ${paperId}`)
    }
    if (validateCommitted) validateCommitted(targetVersion)
    if (!isRollbackBackupName(journal.previousLatest) && previousLatest && existsSync(previousLatest)) {
      rmSync(previousLatest, { recursive: true, force: true })
    }
    if (tempLatest && existsSync(tempLatest)) rmSync(tempLatest, { recursive: true, force: true })
    if (tempVersion && existsSync(tempVersion)) rmSync(tempVersion, { recursive: true, force: true })
    rmSync(journalPath, { force: true })
    return { recovered: false, finalized: true, targetVersion }
  }

  const latestVersion = readVersionFromAssetDir(latestDir)
  if (latestVersion === targetVersion) {
    rmSync(latestDir, { recursive: true, force: true })
  } else if (latestVersion !== null && previousLatest && existsSync(previousLatest)) {
    throw new Error(`Ambiguous interrupted latest swap for ${paperId}`)
  }

  if (!existsSync(latestDir) && previousLatest && existsSync(previousLatest)) {
    renameSync(previousLatest, latestDir)
  }
  if (tempLatest && existsSync(tempLatest)) rmSync(tempLatest, { recursive: true, force: true })
  if (tempVersion && existsSync(tempVersion)) rmSync(tempVersion, { recursive: true, force: true })
  if (operation === 'publish' && existsSync(versionDir)) {
    rmSync(versionDir, { recursive: true, force: true })
  }
  rmSync(journalPath, { force: true })
  return { recovered: true, targetVersion }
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
