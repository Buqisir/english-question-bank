#!/usr/bin/env node

import { cloudSecret } from '../lib/cloudEnv.mjs'
import { fetchThroughDeploy } from '../lib/serverYielding.mjs'
import { execFileSync } from 'node:child_process'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import {
  appendFileSync,
  chmodSync,
  cpSync,
  createReadStream,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { addOcrNumberingProjections } from '../../shared/ocrNumberingProjection.mjs'
import { tmpdir } from 'node:os'
import tls from 'node:tls'

import {
  inspectPublicationReceipt,
  preflightPaper,
} from '../../import-ops/lib/probe.mjs'
import { releaseShippingGuard } from './ship-checklist.mjs'
import { materializeNck1CanonicalRequest } from '../../server/paper-canonical/nck1MaterializationCanonicalRequest.mjs'
import { loadCanonicalImportRequest } from '../../server/paper-canonical/importRequest.mjs'
import { createFileSystemCanonicalPublicationStore, loadCanonicalOnlyConsumers } from '../../server/paper-canonical/publication.mjs'
import { readSourceReferencePublication } from '../../server/paper-import/sourceReferencePublication.mjs'
import { PRODUCT_MANIFEST } from '../../server/paper-import/frozenProducts.mjs'
import {
  ocrReviewBundleDigest,
  reviewBundleDigest,
  validateAgentOcrCorrectionReceipt,
} from '../../server/import-review/importReviewStore.mjs'
import {
  buildNck1OcrReviewProjection,
  buildNck1ReviewProjection,
  loadReviewedListening,
  loadNck1ReviewSource,
  importNck1ReviewCandidate,
  ocrReviewBundleFilePaths,
  reviewBundleFilePaths,
  reviewBundleFilePathsForProjection,
  resolveReviewFile,
  retainedCandidateBinding,
  PUBLIC_SEARCH_METADATA_FILE_NAME,
  searchMetadataIssue,
  validateAgentOcrCorrectionSidecar,
  withRetainedReviewEvidence,
} from '../../server/import-review/revisionProjection.mjs'
import { compileNck1MaterializationCandidatePreview, importCanonicalCandidate } from '../../shared/paper-canonical/compiler.mjs'
import { validateInlineBlankTextBoundaries } from '../../shared/paper-canonical/inlineBlankBoundaries.mjs'
import { projectEffectiveAnswers } from '../../server/paper-import/answerCorrections.mjs'
import { buildPreprocessingReport } from '../../server/paper-import/preprocessingReport.mjs'
import {
  prepareSpellingReview,
  summarizeSpellingReview,
  SPELLING_REVIEW_FILE,
  SPELLING_REVIEW_INSTRUCTIONS,
  TEXT_REVIEW_POLICY,
  TEXT_REVIEW_INSTRUCTIONS,
  TEXT_REVIEW_POLICY_V2,
  TEXT_REVIEW_INSTRUCTIONS_V2,
  TEXT_REVIEW_POLICY_V4,
  TEXT_REVIEW_INSTRUCTIONS_V4,
  TEXT_REVIEW_POLICY_V5,
  TEXT_REVIEW_INSTRUCTIONS_V5,
  verifyListeningInsertionOccurrences,
} from '../../server/paper-import/spellingReview.mjs'
import {
  enumerateParagraphSummaryTargets,
  validateParagraphSummaries,
} from '../../server/paper-import-ai/paragraphSummaries.mjs'
import {
  finalizePublicSearchMetadata,
  preparePublicSearchMetadataRequest,
} from '../../server/paper-import-ai/publicSearchMetadata.mjs'
import { publishUniversalNck1Import } from '../../server/paper-import/publisher.mjs'
import { digestJson, sha256, stableStringify } from '../../shared/paper-canonical/stable.mjs'
import { expireDoneSheet } from './lib-done-sheet-read.mjs'
import { assertNotNck1SourceOnly } from './nck1-source-only.mjs'
import { hydratedEvidenceBase, isLocalReviewOrigin, resolveReviewOrigin, withReviewPaperLock } from './review-target.mjs'
export { hydratedEvidenceBase } from './review-target.mjs'
export { api as reviewApi }
import { reconcileRevision, supersededUpload, uploadFailureText, uploadReviewBundle as uploadBundle, writeUploadReceipt } from './lib-review-upload.mjs'
import { confirmOcrWithReconciliation } from './lib-proofread-ocr.mjs'
import { reuseSealedOcrConfirmation } from './lib-sealed-ocr-resume.mjs'
import { checkOcrGenerationPlan, planOcrGeneration } from './lib-ocr-generation.mjs'
import { assertImportSubmissionReady } from './lib-import-submit-gate.mjs'
import { assertRecordingChecked } from './listening-recording-check.mjs'
import { LISTENING_BASE_FILE, listeningBase } from './lib-listening-recording-check.mjs'
import { buildPrintHtml } from '../../server/print-renderer.mjs'
import { carriedFilesIssue, validateRemovedFiles } from '../../server/import-review/carriedFiles.mjs'
import { NCK1_STAGED_ANALYSIS_FILES } from '../../server/import-review/nck1AnalysisProjection.mjs'
import { createReviewFileCache, reviewFileCacheDirectory } from './lib-review-file-cache.mjs'
import { LISTENING_REVIEW_FILE, listeningReviewSubject, validateListeningReview } from '../../server/paper-import/listeningReview.mjs'
import { LISTENING_REVIEW_VERSION, assertListeningUploadBudget } from '../../shared/paper-canonical/listeningRuleEvidence.mjs'
import { auditReviewFile } from '../../shared/import-storage/reviewFileRegistry.mjs'
import { baseRevisionRetained, restSourceReferenceFigures } from './source-reference-figure-files.mjs'
import { LISTENING_RENDITIONS } from '../../shared/listening-renditions/format.mjs'
import { applyListeningInstructionCorrection, correctedListeningCount, LISTENING_INSTRUCTION_CORRECTION_FILE, LISTENING_INSTRUCTION_CORRECTION_POLICY } from '../../server/paper-import/listeningInstructionCorrection.mjs'
import {
  renderReviewDiagnosticEdition,
  renderReviewFixedEdition,
} from '../../server/import-review/reviewPagination.mjs'
import { fillSimilarVectorsAfterPublish, requireSimilarDependency, unfinishedVectorFill, vectorFillAfterOwnerPublish } from '../similar/after-publish.mjs'
import { closeChromiumPool } from '../../server/draft-paper/chromiumPool.mjs'
import { finishPaginationTiming } from '../../server/draft-paper/paginationTiming.mjs'
import { fixedPageLayoutPolicy } from '../../server/draft-paper/fixedPagePdfPlanner.mjs'
import { STUDENT_PRODUCT_EDITIONS, studentProductPolicy } from '../../server/draft-paper/studentProductPdf.mjs'
import { assertApplicationGivenOwnership } from './lib-nck1-new-paper-locks.mjs'
import { assertLecturesRender } from './lib-lecture-render.mjs'
import { repairsOnlineVersion } from './lib-listening-lecture-review.mjs'
import { takesApart, takesApartText } from './lib-takes-apart.mjs'
import {
  FIXED_PAGINATION_EDITIONS,
  PAPER_PAGINATION_PLAN_FILE_NAME,
  economyPageLimitForPlan, productPageLimitsForPlan, productPlanVersion, productPlanAuthorization,
  validatePaperPaginationPlan,
} from '../../server/paper-import/paginationPlan.mjs'

const root = path.resolve(import.meta.dirname, '../..')
const papersRoot = path.join(import.meta.dirname, 'papers')

// OpenSSL 3.5+ adds a post-quantum hybrid key share by default; the larger ClientHello spans
// several TCP segments and some proxy paths reset most such handshakes to the Review host.
if (tls.DEFAULT_ECDH_CURVE === 'auto') tls.DEFAULT_ECDH_CURVE = 'X25519:P-256:P-384'

function fail(message) {
  throw new Error(message)
}

function option(name) {
  const index = process.argv.indexOf(name)
  return index < 0 ? null : process.argv[index + 1] ?? null
}

function paperDirectory(paperId) {
  if (!/^paper-[a-z0-9]+(?:-[a-z0-9]+)*$/.test(paperId || '')) {
    fail('A valid paperId is required')
  }
  return path.join(papersRoot, paperId)
}

function origin() {
  return resolveReviewOrigin(root)
}

function token() {
  const value = String(process.env.QUESTION_BANK_IMPORT_OPS_AGENT_TOKEN || '')
  if (!value) fail('QUESTION_BANK_IMPORT_OPS_AGENT_TOKEN or QUESTION_BANK_IMPORT_OPS_AGENT_USERNAME is required')
  return value
}

function shippingToken() {
  const value = String(process.env.QUESTION_BANK_IMPORT_OPS_SHIP_TOKEN || '')
  if (!value) fail('QUESTION_BANK_IMPORT_OPS_SHIP_TOKEN is required for promotion')
  if (value === String(process.env.QUESTION_BANK_IMPORT_OPS_AGENT_TOKEN || '')) {
    fail('Import Agent and shipping tokens must be different')
  }
  return value
}

const AGENT_KEYCHAIN_SERVICE = 'eqbank-import-agent'
const agentSessionCookies = new Map()

function agentUsername() {
  return String(process.env.QUESTION_BANK_IMPORT_OPS_AGENT_USERNAME || '').trim()
}

function agentPassword(username) {
  const supplied = cloudSecret('QUESTION_BANK_IMPORT_OPS_AGENT_PASSWORD')
  if (supplied) return supplied
  try {
    return execFileSync('security', ['find-generic-password', '-a', username, '-s', AGENT_KEYCHAIN_SERVICE, '-w'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).replace(/\n$/u, '')
  } catch {
    return fail(`import_agent ${username} needs QUESTION_BANK_IMPORT_OPS_AGENT_PASSWORD or Keychain item ${AGENT_KEYCHAIN_SERVICE}`)
  }
}

// The server accepts the shared Agent bearer token or an import_agent web session for the
// same Agent routes. A session never carries shipping authority; promotion still needs its token.
async function agentCredentialHeaders(targetOrigin, productionUsername) {
  const username = productionUsername || agentUsername()
  if (!productionUsername && (process.env.QUESTION_BANK_IMPORT_OPS_AGENT_TOKEN || !username)) return { authorization: `Bearer ${token()}` }
  const key = `${targetOrigin}/${username}`
  if (!agentSessionCookies.has(key)) {
    const response = await fetch(`${targetOrigin}/api/auth/login`, {
      method: 'POST',
      redirect: 'error',
      headers: { 'content-type': 'application/json', origin: targetOrigin },
      body: JSON.stringify({ username, password: agentPassword(username) }),
    })
    const body = await response.json().catch(() => null)
    if (!response.ok) fail(`import_agent login failed: ${response.status} ${body?.error || ''}`.trim())
    if (body?.user?.accountKind !== 'import_agent') fail(`${username} is not an import_agent account`)
    const session = response.headers.getSetCookie()
      .map((cookie) => /^eqb_session=([^;]+)/u.exec(cookie)?.[1]).find(Boolean)
    if (!session) fail('import_agent login returned no session cookie')
    agentSessionCookies.set(key, `eqb_session=${session}`)
  }
  return { cookie: agentSessionCookies.get(key), origin: targetOrigin }
}

function publicationCapabilityPath(paperId) {
  if (!/^paper-[a-zA-Z0-9-]+$/.test(paperId || '')) fail('Publication requires a valid paperId')
  return path.join(root, 'data', 'import-publication-requests', `${paperId}.json`)
}

function exactApprovalIdentity(approval, paperId) {
  if (!approval || approval.paperId !== paperId) fail('The latest renderer-current Candidate has no exact Owner approval')
  return {
    approvalId: approval.approvalId,
    revisionId: approval.revisionId,
    sourceDigest: approval.sourceDigest,
    candidateDigest: approval.candidateDigest,
    visibleStructureDigest: approval.visibleStructureDigest,
    analysisDigest: approval.analysisDigest,
    ...(approval.importProfile ? {
      importProfile: approval.importProfile,
      paragraphSummariesDigest: approval.paragraphSummariesDigest,
      publicSearchMetadataDigest: approval.publicSearchMetadataDigest,
    } : {}),
    bundleDigest: approval.bundleDigest,
  }
}

// `init.timeoutMs` limits each request sent, not the wait for a deploy between two of them.
async function api(
  pathname,
  { timeoutMs, onData, ...init } = {},
  { allowNotFound = false, notFoundValue = null, binary = false, credential = 'agent', rawResponse = false, connection } = {},
) {
  const targetOrigin = connection?.origin ?? origin()
  const credentialHeaders = connection?.headers ?? (credential === 'shipping'
    ? { authorization: `Bearer ${shippingToken()}` }
    : await agentCredentialHeaders(targetOrigin))
  const response = await fetchThroughDeploy(() => fetch(`${targetOrigin}${pathname}`, {
    ...init,
    ...(timeoutMs && { signal: AbortSignal.timeout(timeoutMs) }),
    redirect: 'error',
    headers: {
      ...credentialHeaders,
      ...(init.headers || {}),
    },
  }))
  const contentType = response.headers.get('content-type') || ''
  if (binary && response.ok) {
    const chunks = []
    for await (const chunk of response.body ?? []) {
      chunks.push(chunk)
      onData?.()
    }
    return { bytes: Buffer.concat(chunks), contentType }
  }
  const raw = rawResponse ? await response.text() : null
  if (rawResponse && response.ok) return raw
  const body = rawResponse ? (contentType.includes('application/json') ? JSON.parse(raw) : raw)
    : contentType.includes('application/json') ? await response.json() : await response.text()
  if (
    allowNotFound
    && response.status === 404
    && body?.code === 'IMPORT_REVIEW_NOT_FOUND'
  ) return notFoundValue
  if (!response.ok) {
    const error = new Error(`${response.status} ${body?.code || ''} ${body?.error || body || 'Review API failed'}`.trim())
    error.status = response.status
    if (typeof body?.code === 'string') error.code = body.code
    if (body?.metrics) error.metrics = body.metrics
    throw error
  }
  return body
}

export async function legacyPreviewStatuses(paperId, screenUrl) {
  const runtime = path.join(root, 'imports/local-review')
  const { apiOrigin, appOrigin } = JSON.parse(readFileSync(path.join(runtime, 'state.json'), 'utf8'))
  if (!isLocalReviewOrigin(apiOrigin) || !isLocalReviewOrigin(appOrigin) || appOrigin !== screenUrl.origin) return []
  resolveReviewOrigin(root, { ...process.env, QUESTION_BANK_IMPORT_OPS_ORIGIN: apiOrigin })
  const credential = readFileSync(path.join(runtime, 'secrets/agent.token'), 'utf8').trim()
  if (!credential) return []
  const endpoint = `/api/import-agent-reviews/papers/${encodeURIComponent(paperId)}`
  const notFound = Symbol('Review paper not found')
  const read = connection => api(endpoint, { signal: AbortSignal.timeout(15_000) },
    { allowNotFound: true, notFoundValue: notFound, connection })
  const local = await read({ origin: apiOrigin, headers: { authorization: `Bearer ${credential}` } })
  if (!local || local === notFound) return []
  const production = 'https://eqbank.cc'
  const headers = await agentCredentialHeaders(production, agentUsername() || 'droid-import')
  const status = await read({ origin: production, headers })
  return [local, status === notFound ? null : status ?? undefined]
}

function producerBuildId() {
  if (process.env.QUESTION_BANK_BUILD_ID) return process.env.QUESTION_BANK_BUILD_ID
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: root,
      encoding: 'utf8',
    }).trim()
  } catch {
    return 'unknown-build'
  }
}

// retained: {path: sha256} of files the base revision already holds. A byte-identical copy is not a new
// upload, so legacy files sealed before the storage rules (e.g. figures inside source-references) stay
// retainable by a repair; anything new or changed is still audited.
export function storageAuditIssues(file, bytes, retained = null) {
  if (retained && Object.hasOwn(retained, file.path) && retained[file.path] === sha256(bytes)) return []
  return auditReviewFile({ ...file, byteLength: bytes.byteLength }, bytes)
}

function fileDescriptors(paperDir, files = reviewBundleFilePaths(paperDir), { audit = false, retained = null } = {}) {
  const issues = []
  const descriptors = files.map((file) => {
    const bytes = readFileSync(resolveReviewFile(paperDir, file.path))
    if (audit) issues.push(...storageAuditIssues(file, bytes, retained))
    return {
      ...file,
      sha256: sha256(bytes),
      byteLength: bytes.byteLength,
    }
  })
  assertListeningUploadBudget(descriptors)
  // Storage rules S3/S7: unregistered, over-budget or base64-embedding files never reach review.
  if (issues.length) fail(`送审文件不符合存储规则：\n${issues.join('\n')}`)
  return descriptors
}

export function buildLocalReviewProjection(paperDir, options) {
  return buildNck1ReviewProjection(paperDir, options, hydratedEvidenceBase(paperDir))
}

export function withLocalReviewEvidence(paperDir, compute) {
  return withRetainedReviewEvidence(paperDir, hydratedEvidenceBase(paperDir), compute)
}

export function importLocalReviewCandidate(paperDir, loaded, expectedDigest = null) {
  const base = hydratedEvidenceBase(paperDir)
  return withRetainedReviewEvidence(paperDir, base, retained =>
    importNck1ReviewCandidate(paperDir, loaded, expectedDigest,
      !expectedDigest ? retainedCandidateBinding(retained, base?.revision) : null))
}

export function loadLocalReviewedListening(paperDir, loaded, candidate) {
  return withLocalReviewEvidence(paperDir, retained =>
    loadReviewedListening(paperDir, loaded, candidate, null, retained))
}

async function productionStatus(paperId) {
  const empty = { paperId, latest: null, latestRevisionId: null, revisions: [] }
  const status = await api(`/api/import-agent-reviews/papers/${encodeURIComponent(paperId)}`,
    { cache: 'no-store', signal: AbortSignal.timeout(90_000) }, { allowNotFound: true, notFoundValue: empty }).catch(error => { throw new Error(`UNKNOWN: ${error.message}`, { cause: error }) })
  if (status?.paperId !== paperId || !Array.isArray(status.revisions)) fail('UNKNOWN: Review 状态不完整')
  return status
}

export async function uploadReviewBundle(paperDir, manifest, timelinePath = path.join(
  root, 'imports/ocr-proofread', manifest.paperId, 'fast/upload-timeline.jsonl',
), lifecycle = {}) {
  const destination = origin()
  const local = isLocalReviewOrigin(destination)
  const kind = manifest.schemaVersion === 'web-import-ocr-review-bundle-v1' ? 'ocr' : 'candidate'
  if (!local && kind === 'candidate') {
    const remote = await boundOcrReceipt(paperDir, manifest)
    if (remote && digestJson(remote) !== digestJson(requiredJson(path.join(paperDir, receiptFile)))) fail('UNKNOWN: OCR 收据归属不符')
    if (reviewBundleDigest(manifest) !== manifest.bundleDigest
      || fileDescriptors(paperDir, manifest.files).some((file, i) => file.sha256 !== manifest.files[i].sha256)) fail('UNKNOWN: 冻结文件已变化')
  }
  const report = !local && manifest.ocrCorrectionReportDigest && requiredJson(path.join(paperDir, correctionFile))
  const observe = async () => {
    const status = await productionStatus(manifest.paperId)
    return reconcileRevision(status, manifest, kind, lifecycle.baseline ?? manifest.expectedBaseRevisionId ?? null,
      strandedUploads(status, report, lifecycle.sourceReport))
  }
  const uploaded = await uploadBundle({
    paperDir, manifest, api, resolveReviewFile, timelinePath,
    localOrigin: local ? destination : null, ...(!local && { observe, concurrency: 1 }),
  }).catch(error => { if (local) throw error; throw new Error(`UNKNOWN: ${uploadFailureText(error)}`, { cause: error }) })
  // The next repair starts from this revision: keep what was sent, so nobody downloads it again.
  const cache = createReviewFileCache(reviewFileCacheDirectory(destination))
  for (const file of manifest.files) cache.write(file, () => readFileSync(resolveReviewFile(paperDir, file.path)))
  return uploaded
}

function removedFilesOption() {
  const file = option('--removed-files')
  return file ? validateRemovedFiles(requiredJson(path.resolve(file), 'removed files')) : []
}

export function reviewManifest(paperDir, projection, resolvesIssueIds = [], buildId = producerBuildId(), approvedBaseRevisionId, retained = null, removedFiles = removedFilesOption()) {
  const initializationPath = path.join(paperDir, 'signals', 'source-intake-initialization.json')
  const initialization = existsSync(initializationPath)
    ? JSON.parse(readFileSync(initializationPath, 'utf8'))
    : null
  if (initialization && initialization.paperId !== projection.paperId) {
    fail('Source-intake initialization receipt paperId does not match the Review workspace')
  }
  const restorePath = path.join(paperDir, 'signals', 'review-restore.json')
  const restore = existsSync(restorePath) ? requiredJson(restorePath, 'Review restore binding') : null
  if (restore && (restore.schemaVersion !== 'review-restore-v1'
    || restore.paperId !== projection.paperId || restore.origin !== origin()
    || !/^rev-[a-zA-Z0-9-]+$/.test(restore.revisionId || '')
    || !/^sha256:[a-f0-9]{64}$/.test(restore.bundleDigest || '')
    || (initialization?.baseRevisionId && initialization.baseRevisionId !== restore.revisionId))) {
    fail('Review restore origin, paper, or base revision differs; reconcile before submitting a repair')
  }
  const expectedBaseRevisionId = approvedBaseRevisionId === undefined
    ? restore?.revisionId || initialization?.baseRevisionId
    : approvedBaseRevisionId
  const manifest = {
    schemaVersion: projection.importProfile
      ? (projection.ocrCorrectionReport ? 'web-import-review-bundle-v3' : 'web-import-review-bundle-v2')
      : 'web-import-review-bundle-v1',
    paperId: projection.paperId,
    paperName: projection.paperName,
    ...(expectedBaseRevisionId
      ? { expectedBaseRevisionId }
      : {}),
    sourceDigest: projection.sourceDigest,
    candidateDigest: projection.candidateDigest,
    visibleStructureDigest: projection.visibleStructureDigest,
    ...(projection.importProfile
      ? {
          importProfile: projection.importProfile,
          paragraphSummariesDigest: projection.paragraphSummariesDigest,
          publicSearchMetadataDigest: projection.publicSearchMetadataDigest,
          ...(projection.analysisDigest ? { analysisDigest: projection.analysisDigest } : {}),
          ...(projection.ocrCorrectionReport ? {
            ocrCorrectionReportVersion: projection.ocrCorrectionReport.schemaVersion,
            ocrCorrectionReportDigest: digestJson(projection.ocrCorrectionReport),
          } : {}),
        }
      : { analysisDigest: projection.analysisDigest }),
    producerBuildId: buildId,
    files: fileDescriptors(paperDir, reviewBundleFilePathsForProjection(paperDir, projection), { audit: true, retained }),
    ...(removedFiles.length ? { removedFiles } : {}),
    resolvesIssueIds,
  }
  return { ...manifest, bundleDigest: reviewBundleDigest(manifest) }
}

function resolvedIssueIds() {
  return String(option('--resolves') || '')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean)
}

async function linkThread(paperId) {
  const threadId = option('--thread')
  const expectedThreadId = option('--from') || null
  const valid = value => /^T-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value || '')
  if (!valid(threadId) || (expectedThreadId !== null && !valid(expectedThreadId))
    || (process.argv.includes('--from') && !expectedThreadId)) fail('link-thread requires --thread T-id and optional --from T-id')
  console.log(JSON.stringify(await api(`/api/import-agent-reviews/papers/${encodeURIComponent(paperId)}/discussion-thread`, {
    method: 'PUT', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ threadId, expectedThreadId }),
  }), null, 2))
}

export function reboundProductManifestBytes(manifest, inputDigest) {
  // BUB-766: rebinding would hide that the PDFs still print the earlier text.
  if (manifest.behind) fail('这一版的 PDF 还落后于正文，不能改绑；先把 PDF 补好')
  return Buffer.from(`${JSON.stringify({ ...manifest, inputDigest }, null, 2)}\n`)
}

export function prepareReviewPush(paperDir, { resolvesIssueIds = [], expectedBaseRevisionId, retainedFiles = null, removedFiles } = {}) {
  // A restored repair bundle's sealed base revision is the default retained set:
  // its byte-identical files are not new uploads (storage rules S3/S7).
  const retained = retainedFiles ? Object.fromEntries(retainedFiles.map(file => [file.path, file.sha256]))
    : baseRevisionRetained(paperDir)
  // BUB-493 / storage rule S1: figure PNGs leave source references before the projection reads them.
  restSourceReferenceFigures(paperDir, retained)
  const loaded = loadNck1ReviewSource(paperDir)
  assertImportSubmissionReady(paperDir, loaded.materialization, loaded)
  assertRecordingChecked(paperDir, loaded, hydratedEvidenceBase(paperDir))
  const options = { requireAnalyses: true, replayReferencesFromRevisionId: expectedBaseRevisionId }
  let projection = buildLocalReviewProjection(paperDir, options)
  const boundaryIssues = validateInlineBlankTextBoundaries(projection.compilation.artifacts.canonicalPaper.questionGroups)
  if (boundaryIssues.length) fail(JSON.stringify(boundaryIssues, null, 2))
  const products = projection.frozenProducts
  if (products && !products.manifest.behind && products.manifest.inputDigest !== projection.printInputDigest) {
    // The projection proved reuse against the original seal or legacy digest.
    // Only the local manifest is rebound, so the uploaded revision stands alone.
    const file = resolveReviewFile(paperDir, PRODUCT_MANIFEST)
    const staging = `${file}.${randomUUID()}`
    writeFileSync(staging, reboundProductManifestBytes(products.manifest, projection.printInputDigest), { flag: 'wx' })
    renameSync(staging, file)
    projection = buildLocalReviewProjection(paperDir, options)
  }
  assertLecturesRender(projection)
  assertSearchMetadataUsed(paperDir, projection, loaded)
  const manifest = reviewManifest(paperDir, projection, resolvesIssueIds, undefined, expectedBaseRevisionId, retained, removedFiles)
  const base = hydratedEvidenceBase(paperDir)?.revision
  const dropped = base && base.id === manifest.expectedBaseRevisionId ? carriedFilesIssue(base.manifest.files, manifest) : null
  if (dropped) fail(dropped)
  return { manifest, projection }
}

// The projection leaves invalid search metadata out with a warning; a push stops there and names what to fix.
function assertSearchMetadataUsed(paperDir, projection, loaded) {
  const file = resolveReviewFile(paperDir, PUBLIC_SEARCH_METADATA_FILE_NAME)
  if (!projection.importProfile || projection.publicSearchMetadataDigest || !existsSync(file)) return
  let sidecar
  try { sidecar = JSON.parse(readFileSync(file, 'utf8')) } catch (error) { fail(`${PUBLIC_SEARCH_METADATA_FILE_NAME} 不是有效的 JSON：${error.message}`) }
  const issue = searchMetadataIssue({ sidecar, loaded, sourceDigest: projection.sourceDigest, candidateDigest: projection.candidateDigest })
  fail(searchMetadataMessage(sidecar, issue))
}

export function searchMetadataMessage(sidecar, issue) {
  const [, index, rest] = /^\$\.groups\[(\d+)\]\.?(.*)$/u.exec(issue?.path ?? '') ?? []
  const group = sidecar?.groups?.[Number(index)]
  const question = group?.metadata?.questions?.[Number(/questions\[(\d+)\]/u.exec(rest ?? '')?.[1])]?.questionId
  const where = group ? `题组 ${group.groupId}${question ? `，${question}` : ''}，字段 ${rest || '整组'}` : `字段 ${issue?.path ?? '未知'}`
  return `${PUBLIC_SEARCH_METADATA_FILE_NAME} 不合格，不能送审：${where}：${issue?.message ?? '校验没有通过'}（${issue?.code ?? 'UNKNOWN'}）`
}

const correctionFile = 'agent-ocr-correction-report-v2.json'
const receiptFile = 'signals/agent-proofreading-receipt.json'

export function matchingOcr(revisions, projection) {
  return revisions.find(item => !item.voidedUpload && item.reviewKind === 'ocr' && item.manifest.sourceSetDigest === projection.sourceSetDigest
    && item.manifest.evidenceDigest === projection.evidenceDigest)
}

export function assertSubmissionPaper(paperId, manifest) {
  if (manifest?.paperId !== paperId) fail('UNKNOWN: 送审命令与包内 paperId 不一致')
}

export function strandedUploads(status, ...reports) {
  const ocr = status.revisions.filter(row => row.reviewKind === 'ocr' && row.paperId === status.paperId)
  const references = new Map([status.ocrCorrectionReport, ...reports]
    .filter(report => report?.paperId === status.paperId && typeof report.ocrRevisionId === 'string' && report.ocrRevisionId)
    .map(report => [digestJson(report), report.ocrRevisionId]))
  return status.revisions.filter(row => {
    if (row.paperId !== status.paperId || row.reviewKind !== 'candidate' || row.state !== 'uploading' || row.finalizedAt !== null
      || row.manifest?.schemaVersion !== 'web-import-review-bundle-v3' || !row.manifest.ocrCorrectionReportDigest) return false
    const reference = references.get(row.manifest.ocrCorrectionReportDigest)
    if (reference) return !ocr.some(item => item.id === reference)
    // A frozen report predating every OCR registration cannot name an ID issued later by the server.
    return !ocr.length || (Number.isSafeInteger(row.revisionNumber) && row.revisionNumber > 0
      && ocr.every(item => Number.isSafeInteger(item.revisionNumber) && item.revisionNumber > row.revisionNumber))
  })
}

// ocr-revision-declaration.json names the OCR revision whose text it corrects. A Review that has never
// received this paper has no such revision (the base was a local one): it takes the whole corrected
// confirmation as its first OCR revision, so nobody has to move the file away (BUB-667).
export function ocrDeclarationNeedsBase(paperDir, revisions, current = null) {
  return existsSync(path.join(paperDir, 'ocr-revision-declaration.json'))
    && revisions.some(revision => revision.id !== current?.id)
}

async function freezeSubmission(paperId, paperDir, fast, status) {
  const read = file => JSON.parse(readFileSync(file, 'utf8'))
  const resolves = resolvedIssueIds()
  const originDir = path.join(fast, 'submissions', encodeURIComponent(origin()))
  mkdirSync(originDir, { recursive: true })
  const inputs = fileDescriptors(paperDir, reviewBundleFilePaths(paperDir, null, hydratedEvidenceBase(paperDir)))
  const removedFiles = removedFilesOption()
  const key = digestJson({ inputs, resolves, ...(removedFiles.length ? { removedFiles } : {}), base: hydratedEvidenceBase(paperDir)?.revision.id,
    initialization: existsSync(path.join(paperDir, 'signals/source-intake-initialization.json')) && read(path.join(paperDir, 'signals/source-intake-initialization.json')).baseRevisionId })
  const directory = path.join(originDir, key.slice(7))
  const seal = path.join(directory, 'submission.json')
  if (existsSync(seal)) return { ...read(seal), directory }
  const stage = mkdtempSync(path.join(originDir, '.freeze-'))
  try {
    cpSync(paperDir, path.join(stage, 'bundle'), { recursive: true })
    const bundle = path.join(stage, 'bundle')
    const { manifest: source } = prepareReviewPush(bundle, { resolvesIssueIds: resolves })
    assertSubmissionPaper(paperId, source)
    const old = status.revisions.filter(item => item.state === 'uploading' && item.reviewKind === 'candidate')
    const original = status.revisions.find(item => !item.voidedUpload && item.reviewKind === 'candidate'
      && reviewBundleDigest({ ...source, producerBuildId: item.producerBuildId }) === item.bundleDigest
      && stableStringify(item.manifest.resolvesIssueIds ?? []) === stableStringify(resolves))
    const report = source.ocrCorrectionReportDigest && read(path.join(paperDir, correctionFile))
    const prior = strandedUploads(status, report)
    const stranded = original && prior.includes(original)
    if (original?.finalizedAt && report && !status.revisions.some(item => item.id === report.ocrRevisionId)) {
      fail('UNKNOWN: finalized Candidate 缺少关联 OCR')
    }
    if (old.some(item => item.id !== original?.id && !prior.includes(item) && !supersededUpload(status, item))) {
      fail('UNKNOWN: 存在其他未完成 Candidate')
    }
    if ((source.expectedBaseRevisionId && source.expectedBaseRevisionId !== status.latestRevisionId
      || !source.expectedBaseRevisionId && status.latest?.reviewKind === 'candidate') && status.latest?.id !== original?.id) {
      fail('UNKNOWN: Candidate 基线已变化')
    }
    let baseline = status.latestRevisionId
    if (report) {
      const inputPath = path.join(path.dirname(fast), 'proofread-input.json')
      const projection = buildNck1OcrReviewProjection(paperDir)
      assertSubmissionPaper(paperId, projection)
      let ocr = matchingOcr(status.revisions, projection)
      if (!ocr || ocr.state === 'uploading') {
        if (status.latest && status.latest.id !== ocr?.id || ocrDeclarationNeedsBase(paperDir, status.revisions, ocr)) {
          fail('UNKNOWN: 需要核对 OCR generation 基线')
        }
        const input = ocrBundleInput(paperId, projection)
        if (ocr) input.producerBuildId = ocr.producerBuildId
        const manifest = { ...input, bundleDigest: ocrReviewBundleDigest(input) }
        if (ocr && ocr.bundleDigest !== manifest.bundleDigest) fail('UNKNOWN: OCR bundle 已变化')
        const finalized = await uploadReviewBundle(paperDir, manifest, undefined, { baseline, sourceReport: report })
        ocr = finalized.revision
        baseline = ocr.id
      }
      if (ocr.state === 'awaiting_review') {
        const fresh = await productionStatus(paperId)
        reconcileRevision(fresh, ocr.manifest, 'ocr', baseline, strandedUploads(fresh, report))
        await proofreadOcr(paperId, ocr.id, inputPath)
      }
      const remote = await api(`/api/import-agent-reviews/revisions/${encodeURIComponent(ocr.id)}/ocr-confirmation`)
      if (remote.receipt?.paperId !== paperId || remote.receipt.revisionId !== ocr.id
        || remote.receipt.bundleDigest !== ocr.bundleDigest || remote.receipt.sourceSetDigest !== projection.sourceSetDigest
        || remote.receipt.evidenceDigest !== projection.evidenceDigest || !remote.confirmation
        || digestJson(remote.confirmation) !== digestJson(read(path.join(bundle, 'materialization/nck1-ocr-source-confirmation-v1.json')))
        || digestJson(remote.receipt.confirmation) !== digestJson(remote.confirmation)) fail('UNKNOWN: OCR 校对依据不同')
      writeFileSync(path.join(bundle, receiptFile), JSON.stringify(remote.receipt))
      if (report.ocrConfirmationId !== remote.receipt.confirmationId || report.ocrRevisionId !== ocr.id) {
        rmSync(path.join(bundle, correctionFile))
        finalizeOcrCorrectionReport(paperId, bundle, path.join(path.dirname(fast), 'ocr-correction-entries.json'))
      }
    }
    const { manifest } = prepareReviewPush(bundle, { resolvesIssueIds: resolves,
      expectedBaseRevisionId: (!original || stranded) && baseline ? baseline : source.expectedBaseRevisionId })
    if (original && !stranded) {
      manifest.producerBuildId = original.producerBuildId
      manifest.bundleDigest = reviewBundleDigest(manifest)
      if (manifest.bundleDigest !== original.bundleDigest) fail('UNKNOWN: 原包已变化')
    }
    const result = { manifest, baseline }
    writeFileSync(path.join(stage, 'submission.json'), JSON.stringify(result))
    renameSync(stage, directory)
    return { ...result, directory }
  } finally { rmSync(stage, { recursive: true, force: true }) }
}

// Similar passages v3 (Spec S4): vectors are stored beside, not inside, the Review bundle.
async function pushSimilarVectors(paperId) {
  const file = option('--file')
  if (!file) fail('push-similar-vectors requires --file <similar-vectors-v1.json>')
  const body = readFileSync(path.resolve(file))
  // --merge (BUB-384 fill-pending): keep the stored groups this upload does not name.
  // --kind listening (BUB-475): listening topic vectors share the route; kind defaults to passage.
  const query = new URLSearchParams({ ...(process.argv.includes('--merge') ? { merge: '1' } : {}), ...(option('--kind') ? { kind: option('--kind') } : {}) })
  const result = await api(`/api/similar-vectors/${encodeURIComponent(paperId)}${query.size ? `?${query}` : ''}`, {
    method: 'PUT', headers: { 'content-type': 'application/json' }, body,
  })
  console.log(JSON.stringify({ paperId, ...result, status: 'similar_vectors_uploaded' }))
}

// BUB-384: groups whose stored vector is missing or stale (profile text + hashes, no answers).
// `similar-pending --all` lists up to 200 across papers; `similar-pending <paperId>` one paper.
async function similarPending(paperId) {
  const kind = option('--kind') || 'passage'
  const query = new URLSearchParams({ kind, ...(paperId && paperId !== '--all' ? { paperId } : {}) })
  console.log(JSON.stringify(await api(`/api/similar-vectors/pending?${query}`)))
}

// 可能的搜法（BUB-382）：和相似向量一样放在 Review 包外的侧库，按画像哈希绑定。
async function pushSearchPhrases(paperId) {
  const file = option('--file')
  if (!file) fail('push-search-phrases requires --file <search-phrases-v1.json>')
  const body = readFileSync(path.resolve(file))
  // --merge: only the groups in this file; the paper's other stored groups stay (BUB-626).
  const result = await api(`/api/search-phrases/${encodeURIComponent(paperId)}${process.argv.includes('--merge') ? '?merge=1' : ''}`, {
    method: 'PUT', headers: { 'content-type': 'application/json' }, body,
  })
  console.log(JSON.stringify({ paperId, ...result, status: 'search_phrases_uploaded' }))
}

// 搜法待补清单（BUB-382，待补清单的 search-phrases 一类）：串行翻页，页间至少 3 秒，写成回补输入
// （每行一组：paperId、groupId、family、reason、profileText、profileHash、hasKeywords）。
// --paper <id> 只取一卷（返修后补写用）。任何一页出错就停，不重试。
export async function fetchSearchPhrasesPending({ paperId = null, out, request, wait = ms => new Promise(resolve => setTimeout(resolve, ms)), gapMs = 3000, log = () => {} }) {
  const rows = []
  let cursor = null
  let pages = 0
  let total = null
  do {
    if (pages > 0) await wait(gapMs)
    const query = new URLSearchParams({ kind: 'search-phrases', ...(paperId ? { paperId } : {}), ...(cursor ? { cursor } : {}) })
    const page = await request(`/api/similar-vectors/pending?${query}`)
    pages += 1
    total ??= page.total
    rows.push(...page.items)
    cursor = page.nextCursor || null
    log({ page: pages, items: page.items.length, total: page.total })
  } while (cursor)
  if (out) {
    mkdirSync(path.dirname(path.resolve(out)), { recursive: true })
    writeFileSync(path.resolve(out), rows.map(row => JSON.stringify(row)).join('\n') + (rows.length ? '\n' : ''))
  }
  return { pages, total, groups: rows.length, papers: new Set(rows.map(row => row.paperId)).size, rows }
}

// 读回一卷存着的搜法条数和各组现状（回补逐卷核对用，只读）。
async function readSearchPhrases(paperId) {
  const result = await api(`/api/search-phrases/${encodeURIComponent(paperId)}`)
  console.log(JSON.stringify(result))
}

// Connected speech (连读标注): offline marks, stored beside the bundle like the vectors.
async function pushConnectedSpeech(paperId) {
  const file = option('--file')
  if (!file) fail('push-connected-speech requires --file <listening-connected-speech-v1.json>')
  const body = readFileSync(path.resolve(file))
  const result = await api(`/api/listening-connected-speech/${encodeURIComponent(paperId)}`, {
    method: 'PUT', headers: { 'content-type': 'application/json' }, body,
  })
  console.log(JSON.stringify({ paperId, ...result, status: 'connected_speech_uploaded' }))
}

// 阅读小卡（BUB-694）：软发布后整份写进侧库，再读回来比。
// 线上还是这台机器上次传的那份才换；别人改过、写过的不盖，除非看过以后加 --replace。上次传的内容指纹记在定稿旁边。
export async function pushReadingCards(paperId, { file = option('--file'), replace = process.argv.includes('--replace'), request = api } = {}) {
  if (!file) fail('push-reading-cards requires --file <PUT body>')
  const route = `/api/reading-cards/${encodeURIComponent(paperId)}`
  const { overwriteConcepts: _overwrite, ...cards } = JSON.parse(readFileSync(path.resolve(file), 'utf8'))
  const read = async () => { try { return await request(route) } catch (error) { if (error.status === 404) return null; throw error } }
  const { cardsContent, isImportCard } = await import('../reading-cards/import-cards.mjs')
  const lastFile = path.join(path.dirname(path.resolve(file)), 'reading-cards-uploaded.json')
  const last = existsSync(lastFile) ? JSON.parse(readFileSync(lastFile, 'utf8')).content : null
  const online = await read()
  if (!online?.cards.length && !cards.cards.length) return console.log(JSON.stringify({ paperId, cards: 0, status: 'reading_cards_none' }))
  const now = cardsContent(paperId, online ?? {})
  if (online?.cards.length && ![last, cardsContent(paperId, cards)].includes(now) && !replace) fail(`线上的 ${online.cards.length} 张不是这台机器上次传的那份，别处写过或改过，没有上传。先看线上改了什么：要留的写进 decisions.json 重跑 cards，都不要的再加 --replace`)
  // 共用条目里只有本卷自己编号的可以跟着改。
  const own = Object.keys(cards.concepts ?? {}).filter(id => isImportCard(paperId, id))
  const body = { ...cards, ...(own.length ? { overwriteConcepts: own } : {}) }
  const { conceptsChanged = 0 } = await request(route, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  const stored = await read()
  if (digestJson(stored?.cards ?? null) !== digestJson(body.cards) || cardsContent(paperId, stored) !== cardsContent(paperId, cards)) fail('阅读小卡读回来和上传的不一样')
  writeFileSync(lastFile, `${JSON.stringify({ paperId, content: cardsContent(paperId, stored) })}\n`)
  console.log(JSON.stringify({ paperId, cards: stored.cards.length, conceptsChanged, status: 'reading_cards_uploaded' }))
}

// 听力省流量音轨（F2）：导题机器从 playback.mp3 转好的 Opus WebM，软发布后上传侧库，按 playback sha 绑定。
async function pushListeningRendition(paperId) {
  const file = option('--file')
  if (!file) fail('push-listening-rendition requires --file <playback-opus24.webm | playback-aac32.m4a>')
  const rendition = option('--rendition') || 'opus24'
  const body = readFileSync(path.resolve(file))
  // 服务器上已有这份录音的音轨就不换（回 unchanged）；只有 Owner 账号加 --replace 才换。
  const replace = process.argv.includes('--replace') ? '?replace=1' : ''
  const result = await api(`/api/listening-renditions/${encodeURIComponent(paperId)}/${encodeURIComponent(rendition)}${replace}`, {
    method: 'PUT', headers: { 'content-type': LISTENING_RENDITIONS[rendition]?.mediaType || 'application/octet-stream' }, body,
  })
  console.log(JSON.stringify({ paperId, ...result, status: result.unchanged ? 'listening_rendition_unchanged' : 'listening_rendition_uploaded' }))
}

// 听力推荐标签 v2（陷阱 + 证据词组，按内容指纹绑定）：送审后上传侧库，和连读标注同一种放法。
async function pushRecLabels(paperId) {
  const file = option('--file')
  if (!file) fail('push-rec-labels requires --file <listening-rec-labels-v2.json>')
  const body = readFileSync(path.resolve(file))
  const result = await api(`/api/listening-rec-labels/${encodeURIComponent(paperId)}`, {
    method: 'PUT', headers: { 'content-type': 'application/json' }, body,
  })
  console.log(JSON.stringify({ paperId, ...result, status: 'rec_labels_uploaded' }))
}

// 语法单空题库盲做质检（scripts/grammar-single-blank/qc.mjs）：取待质检清单、写回质检结果。不针对单卷。
async function grammarBlankQc(command) {
  if (command === 'grammar-blank-qc-queue') {
    const out = option('--out')
    if (!out) fail('grammar-blank-qc-queue requires --out <queue.json>')
    const all = process.argv.includes('--all') ? '&all=1' : ''
    const queue = await api(`/api/grammar-single-blank/qc-queue?limit=5000${all}`)
    writeFileSync(path.resolve(out), `${JSON.stringify(queue, null, 1)}\n`)
    console.log(JSON.stringify({ items: queue.items?.length ?? 0, total: queue.total, stats: queue.stats }))
    return
  }
  const file = option('--file')
  if (!file) fail('push-grammar-blank-qc requires --file <qc-upload.json>')
  // 服务器一次最多收 1 MB，分批传；同一条重传只是覆盖，中断了重跑即可。
  const { schemaVersion, entries } = requiredJson(path.resolve(file), '质检结果')
  const all = Object.entries(entries ?? {})
  for (let start = 0; start < all.length; start += 400) {
    const batch = Object.fromEntries(all.slice(start, start + 400))
    const result = await api('/api/grammar-single-blank/qc', {
      method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ schemaVersion, entries: batch }),
    })
    console.log(JSON.stringify({ ...result, sent: Math.min(start + 400, all.length), of: all.length, status: 'grammar_blank_qc_uploaded' }))
  }
}

const readFastState = fast => existsSync(path.join(fast, 'state.json')) ? requiredJson(path.join(fast, 'state.json')) : {}

async function pushRevision(paperId) {
  const paperDir = paperDirectory(paperId)
  const fast = path.join(root, 'imports/ocr-proofread', paperId, 'fast')
  await withReviewPaperLock(path.join(fast, 'review-upload.lock'), async () => {
    const destination = origin()
    const frozen = !isLocalReviewOrigin(destination) && process.argv.includes('--submit')
      && await freezeSubmission(paperId, paperDir, fast, await productionStatus(paperId))
    const { manifest, projection } = frozen || prepareReviewPush(paperDir, { resolvesIssueIds: resolvedIssueIds() })
    assertSubmissionPaper(paperId, manifest)
    const bundle = frozen ? path.join(frozen.directory, 'bundle') : paperDir
    const online = repairsOnlineVersion({ paperDir, state: readFastState(fast) })
    const apart = takesApart({ directory: bundle, manifest, fast, online })
    if (!apart.ok) {
      // A version already online may be one of the few that cannot be: repairing it does not wait for that.
      if (!online) fail(takesApartText(apart))
      console.error(`⚠ ${takesApartText(apart)}\n这是在改已上线的版本，不拦。`)
    }
    if (!isLocalReviewOrigin(destination)) {
      // Preserve direct CLI attempts even if registration or its response is interrupted.
      appendFileSync(path.join(fast, 'review-push-attempts.jsonl'),
        `${JSON.stringify({ paperId, origin: destination, bundleDigest: manifest.bundleDigest, startedAt: new Date().toISOString() })}\n`)
    }
    const finalized = await uploadReviewBundle(bundle, manifest, undefined, frozen ? { baseline: frozen.baseline,
      sourceReport: existsSync(path.join(paperDir, correctionFile)) && requiredJson(path.join(paperDir, correctionFile)),
    } : {
      baseline: manifest.expectedBaseRevisionId ?? (manifest.ocrCorrectionReportDigest ? requiredJson(path.join(bundle, correctionFile)).ocrRevisionId : null),
    })
    if (frozen) writeUploadReceipt(path.join(frozen.directory, 'upload-receipt.json'), {
      origin: destination, paperId, revisionId: finalized.revision.id, bundleDigest: manifest.bundleDigest,
      ocrRevisionId: manifest.ocrCorrectionReportDigest && requiredJson(path.join(bundle, correctionFile)).ocrRevisionId,
    })
    console.log(JSON.stringify({
      paperId,
      revisionId: finalized.revision.id,
      revisionNumber: finalized.revision.revisionNumber,
      state: finalized.revision.state,
      bundleDigest: finalized.revision.bundleDigest,
      localUploadId: finalized.localUploadId,
      ...(frozen && { bundle, reconciled: finalized.reconciled === true }),
      ...(projection?.spellingReviewSummary ? { spellingReview: projection.spellingReviewSummary } : {}),
    }, null, 2))
  })
}

async function paginationQa(paperId) {
  const paperDir = paperDirectory(paperId)
  const edition = option('--edition')
  if (!FIXED_PAGINATION_EDITIONS.includes(edition)) {
    fail(`pagination-qa requires --edition ${FIXED_PAGINATION_EDITIONS.join('|')}`)
  }
  const breakOption = option('--break-slots')
  const coverOption = option('--cover-gaps')
  const pageLimitOption = option('--economy-page-limit')
  const largeLimitOption = option(edition === 'largeComplete' ? '--large-complete-page-limit' : '--large-no-listening-page-limit')
  for (const [flag, selected, value] of [
    ['--large-complete-page-limit', 'largeComplete', ['13', '14']],
    ['--large-no-listening-page-limit', 'largeNoListening', ['11', '12']],
  ]) if (option(flag) !== null && (edition !== selected || !value.includes(option(flag)))) fail(`${flag} requires --edition ${selected} and value ${value.join(' or ')}`)
  const productLayoutOption = option('--product-layout')
  const product = STUDENT_PRODUCT_EDITIONS.includes(edition)
  if (pageLimitOption !== null && (edition !== 'economy8' || !['9', '10'].includes(pageLimitOption))) {
    fail('--economy-page-limit supports only the explicitly permitted economy8 nine- or ten-page ceiling')
  }
  if (productLayoutOption !== null && (!['9', '10'].includes(pageLimitOption) || breakOption === null)) {
    fail('--product-layout requires --edition economy8 --economy-page-limit 9|10 --break-slots')
  }
  if (product && coverOption !== null) fail('New student products retain the title and omit administrative notices; --cover-gaps is not supported')
  const explicitEdit = breakOption !== null || coverOption !== null
  if (process.argv.includes('--auto') && explicitEdit) {
    fail('--auto cannot be combined with --break-slots or --cover-gaps')
  }
  const outputDir = path.resolve(option('--output') || path.join(paperDir, 'pagination-qa', edition))
  mkdirSync(outputDir, { recursive: true })
  const rasterize = (pdfPath, prefix) => {
    for (const name of readdirSync(outputDir)) {
      if (name.startsWith(`${prefix}-`) && name.endsWith('.png')) {
        rmSync(path.join(outputDir, name))
      }
    }
    execFileSync('pdftoppm', ['-png', '-r', '120', pdfPath, path.join(outputDir, prefix)])
    return readdirSync(outputDir)
      .filter((name) => name.startsWith(`${prefix}-`) && name.endsWith('.png'))
      .sort((left, right) => left.localeCompare(right, undefined, { numeric: true }))
  }
  let projection
  let policy
  let slotByGroup = new Map()
  try {
    projection = buildLocalReviewProjection(paperDir, { requireAnalyses: true })
    assertApplicationGivenOwnership(projection.compilation.artifacts.canonicalPaper.questionGroups
      .find(group => group.variant.family === 'application-writing'))
    const sourceHasListening = projection.paginationSlotBindings.some((entry) =>
      entry.familyContractId === 'listening')
    const listeningCount = projection.paginationSlotBindings.filter((entry) =>
      entry.familyContractId === 'listening').length
    const economyPageLimit = ['9', '10'].includes(pageLimitOption) ? Number(pageLimitOption) : economyPageLimitForPlan(projection.paginationPlan)
    const pageLimits = { ...productPageLimitsForPlan(projection.paginationPlan), economyPageLimit,
      ...(largeLimitOption !== null ? { [`${edition}PageLimit`]: Number(largeLimitOption) } : {}) }
    const selectedPlanVersion = productPlanVersion({
      ...projection.paginationPlan?.editions,
      [edition]: { targetPages: product ? studentProductPolicy(edition, listeningCount, pageLimits).targetPages : null },
    })
    const selectedPolicy = product ? studentProductPolicy(edition, listeningCount, pageLimits)
      : fixedPageLayoutPolicy(edition, listeningCount, sourceHasListening)
    policy = { targetPages: selectedPolicy.targetPages, includeListening: selectedPolicy.includeListening, omitCover: selectedPolicy.omitCover }
    let candidatePlan = projection.paginationPlan
    if (explicitEdit) {
      const currentEdition = projection.paginationPlan?.editions?.[edition]
      const productLayout = productLayoutOption === null ? currentEdition?.layout
        : JSON.parse(readFileSync(path.resolve(productLayoutOption), 'utf8'))
      if (product && !productLayout) fail('Run --auto --save-plan before editing product break slots, or supply an explicitly permitted nine-page --product-layout')
      const breakSlotIds = breakOption === null
        ? currentEdition?.breakSlotIds || []
        : String(breakOption).split(',').map((value) => value.trim()).filter(Boolean)
      const coverGapsPt = product ? null : coverOption === null
        ? currentEdition?.coverGapsPt ?? (policy.omitCover ? null : policy.targetPages === 8 ? [0, 18] : [72, 72])
        : coverOption === 'none' || policy.omitCover
          ? null
          : String(coverOption).split(',').map(Number)
      candidatePlan = {
        schemaVersion: product || ['paper-pagination-plan-v4', 'paper-pagination-plan-v5', 'paper-pagination-plan-v6'].includes(projection.paginationPlan?.schemaVersion) ? selectedPlanVersion : edition.startsWith('long') ? 'paper-pagination-plan-v2'
          : projection.paginationPlan?.schemaVersion || 'paper-pagination-plan-v1',
        ...productPlanAuthorization(selectedPlanVersion, {
          ...(projection.paginationPlan?.editions || {}),
          [edition]: { targetPages: policy.targetPages },
        }),
        paperId: projection.paperId,
        sourceDigest: projection.sourceDigest,
        candidateDigest: projection.candidateDigest,
        editions: {
          ...(projection.paginationPlan?.editions || {}),
          [edition]: {
            ...policy,
            coverGapsPt,
            breakSlotIds,
            allowSplitOptionBank: currentEdition?.allowSplitOptionBank ?? false,
            ...(product ? { layout: productLayout } : {}),
          },
        },
      }
    }
    const useAuto = process.argv.includes('--auto') || !candidatePlan?.editions?.[edition]
      || (!explicitEdit && largeLimitOption !== null && candidatePlan.editions[edition].targetPages !== policy.targetPages)
    if (!useAuto) {
      candidatePlan = validatePaperPaginationPlan(candidatePlan, {
        paperId: projection.paperId,
        sourceDigest: projection.sourceDigest,
        candidateDigest: projection.candidateDigest,
        slotBindings: projection.paginationSlotBindings,
        sourceHasListening,
      })
    }
    const renderedProjection = useAuto ? { ...projection, paginationPlan: null } : {
      ...projection,
      paginationPlan: candidatePlan,
    }
    const rendered = await renderReviewFixedEdition(renderedProjection, edition, buildPrintHtml, undefined, {
      ...pageLimits, restoreAnswerBoxes: productLayoutOption !== null,
    })
    slotByGroup = new Map(projection.paginationSlotBindings.map(({ groupId, slotId }) => [groupId, slotId]))
    const selectedEdition = useAuto ? {
      ...policy,
      coverGapsPt: product ? null : rendered.coverGapsPt,
      breakSlotIds: rendered.plannedBreakGroupIds.map((groupId) => slotByGroup.get(groupId)),
      allowSplitOptionBank: rendered.allowSplitOptionBank ?? false,
      ...(product ? { layout: rendered.layout } : {}),
      ...(rendered.answerBoxHeightsMm ? { answerBoxHeightsMm: rendered.answerBoxHeightsMm } : {}),
    } : {
      ...candidatePlan.editions[edition],
      allowSplitOptionBank: candidatePlan.editions[edition].allowSplitOptionBank ?? false,
      ...(product ? { layout: rendered.layout } : {}),
    }
    const planEditions = { ...(candidatePlan?.editions || {}), [edition]: selectedEdition }
    const plan = validatePaperPaginationPlan({
      schemaVersion: product || ['paper-pagination-plan-v4', 'paper-pagination-plan-v5', 'paper-pagination-plan-v6'].includes(candidatePlan?.schemaVersion) ? selectedPlanVersion : edition.startsWith('long') ? 'paper-pagination-plan-v2'
        : candidatePlan?.schemaVersion || 'paper-pagination-plan-v1',
      ...productPlanAuthorization(selectedPlanVersion, planEditions),
      paperId: projection.paperId,
      sourceDigest: projection.sourceDigest,
      candidateDigest: projection.candidateDigest,
      editions: planEditions,
    }, {
      paperId: projection.paperId,
      sourceDigest: projection.sourceDigest,
      candidateDigest: projection.candidateDigest,
      slotBindings: projection.paginationSlotBindings,
      sourceHasListening,
    })
    const pdfPath = path.join(outputDir, `${paperId}-${edition}.pdf`)
    writeFileSync(pdfPath, rendered.pdfBytes)
    const screenshots = rasterize(pdfPath, 'page')
    const report = {
      schemaVersion: 'paper-pagination-qa-report-v1',
      status: 'success',
      paperId,
      sourceDigest: projection.sourceDigest,
      candidateDigest: projection.candidateDigest,
      edition,
      mode: rendered.mode,
      pageCount: rendered.pageCount,
      searchedCandidates: rendered.searchedCandidates,
      ...(rendered.timing ? { timing: finishPaginationTiming(rendered.timing) } : {}),
      selectedPlan: selectedEdition,
      ...productPlanAuthorization(selectedPlanVersion, planEditions),
      groups: rendered.inspection.map(({ id, type, pages, optionBankPages }) => ({
        groupId: id,
        slotId: slotByGroup.get(id),
        type,
        pages,
        optionBankPages,
      })),
      warnings: {
        crossFaceGroupIds: rendered.crossingGroupIds,
        splitGroupIds: rendered.splitGroupIds,
        splitOptionBankCount: rendered.splitOptionBankCount,
        ...(rendered.strandedHeadingGroupIds?.length ? { strandedHeadingGroupIds: rendered.strandedHeadingGroupIds } : {}),
      },
      artifacts: { pdf: path.basename(pdfPath), screenshots },
      pdf: path.basename(pdfPath),
      screenshots,
    }
    writeFileSync(path.join(outputDir, 'report.json'), `${JSON.stringify(report, null, 2)}\n`)
    if (process.argv.includes('--save-plan')) {
      const target = path.join(paperDir, PAPER_PAGINATION_PLAN_FILE_NAME)
      const temporary = `${target}.tmp`
      writeFileSync(temporary, `${stableStringify(plan)}\n`)
      renameSync(temporary, target)
    }
    console.log(JSON.stringify({ ...report, outputDir }, null, 2))
  } catch (error) {
    let diagnostic = null
    let diagnosticError = null
    let pdf = null
    let screenshots = []
    if (projection && policy && !product) {
      try {
        diagnostic = await renderReviewDiagnosticEdition(projection, edition, buildPrintHtml)
        const pdfPath = path.join(outputDir, `${paperId}-${edition}-diagnostic-natural.pdf`)
        writeFileSync(pdfPath, diagnostic.pdfBytes)
        pdf = path.basename(pdfPath)
        screenshots = rasterize(pdfPath, 'diagnostic-page')
      } catch (failure) {
        diagnosticError = { code: failure.code || null, message: failure.message }
      }
    }
    const groups = (diagnostic?.inspection || []).map(({ id, type, pages, optionBankPages }) => ({
      groupId: id,
      slotId: slotByGroup.get(id)
        || projection?.paginationSlotBindings.find((entry) => entry.groupId === id)?.slotId
        || null,
      type,
      pages,
      optionBankPages,
    }))
    const failureReport = {
      schemaVersion: 'paper-pagination-qa-failure-report-v1',
      status: 'failure',
      paperId,
      sourceDigest: projection?.sourceDigest || null,
      candidateDigest: projection?.candidateDigest || null,
      edition,
      targetPages: policy?.targetPages ?? null,
      actualPages: error.actualPages ?? diagnostic?.pageCount ?? null,
      searchedCandidates: error.searchedCandidates ?? null,
      ...(error.timing ? { timing: finishPaginationTiming(error.timing) } : {}),
      error: { code: error.code || null, message: error.message },
      diagnosticError,
      diagnosticPolicy: policy ? {
        ...policy,
        coverGapsPt: policy.omitCover ? null : policy.targetPages === 8 ? [0, 18] : [72, 72],
        allowSplitOptionBank: false,
      } : null,
      slotMapping: projection?.paginationSlotBindings || [],
      groups,
      artifacts: { pdf, screenshots },
      planSaved: false,
    }
    const reportPath = path.join(outputDir, 'failure-report.json')
    writeFileSync(reportPath, `${JSON.stringify(failureReport, null, 2)}\n`)
    throw Object.assign(new Error(`${error.message} Diagnostic report: ${reportPath}`), {
      code: error.code,
    })
  } finally {
    await closeChromiumPool()
    // Refresh process elapsed time after Chromium teardown, including rasterization.
    for (const name of ['report.json', 'failure-report.json']) {
      const file = path.join(outputDir, name)
      if (!existsSync(file)) continue
      const report = JSON.parse(readFileSync(file, 'utf8'))
      if (!report.timing) continue
      report.timing = finishPaginationTiming(report.timing)
      writeFileSync(file, `${JSON.stringify(report, null, 2)}\n`)
    }
  }
}

export async function listReviewPapers() {
  return (await api('/api/import-agent-reviews')).papers
}

// 成员纠错（社区共建 T3，2026-12-10）：返修环每轮前拉这张卷还没结案的成员报告，返修后按结果结案。
// 只认 import_agent 账号；纯函数和走查行的转换在 lib-member-reports.mjs。
export async function listMemberReports(paperId) {
  return (await api(`/api/import-agent-member-reports?status=open&paperId=${encodeURIComponent(paperId)}`)).items
}

export async function resolveMemberReports({ ids, outcome, fixedInSourceVersion = null, resolutionNote = '' }) {
  return api('/api/import-agent-member-reports/resolve', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ids, outcome, fixedInSourceVersion, resolutionNote }),
  })
}

export async function reviewCandidate(paperId, requestedRevisionId) {
  const status = await api(`/api/import-agent-reviews/papers/${encodeURIComponent(paperId)}`,
    {}, { allowNotFound: true })
  if (!status) return null
  const revision = requestedRevisionId && requestedRevisionId !== status.latest?.id
    ? status.revisions?.find((item) => item.id === requestedRevisionId)
    : status.latest
  if (
    revision?.paperId !== paperId
    || revision.reviewKind !== 'candidate'
    || revision.state === 'uploading'
    || !revision.finalizedAt
    || !revision.manifest
    || revision.manifest.paperId !== paperId
  ) return null
  // status.files belongs only to latest. Historical files are checked against
  // their own immutable manifest below, never the current revision's inventory.
  if (
    revision.manifest.bundleDigest !== revision.bundleDigest
    || reviewBundleDigest(revision.manifest) !== revision.bundleDigest
    || ['sourceDigest', 'candidateDigest']
      .some(key => revision.manifest[key] !== revision[key])
    || (revision.id === status.latest?.id
      && !exactFileDescriptors(revision.manifest.files, status.files || []))
  ) fail('Selected Review revision manifest, file inventory, or bundleDigest does not close')
  return revision
}

export async function downloadReviewFile(revision, file, signal, onData) {
  const cache = createReviewFileCache(reviewFileCacheDirectory(origin()))
  const cached = cache.read(file)
  if (cached) return cached
  const { bytes } = await api(
    `/api/import-agent-reviews/revisions/${encodeURIComponent(revision.id)}`
      + `/files?path=${encodeURIComponent(file.path)}`,
    { signal, onData }, { binary: true },
  )
  if (bytes.byteLength !== file.byteLength || sha256(bytes) !== file.sha256) {
    fail(`Hydrated Review file changed in transit: ${file.path}`)
  }
  cache.write(file, () => bytes)
  return bytes
}

// 90 s without any data, not 90 s in all: a large file over a busy line used to be cut off and
// sent again from the start.
export async function retryHydrationRead(read, idleMs = 90_000) {
  for (let attempt = 1; ; attempt++) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(new DOMException('No data arrived', 'TimeoutError')), idleMs)
    try {
      return await read(controller.signal, () => timer.refresh())
    } catch (error) {
      if (attempt === 3 || !(error.name === 'TimeoutError' || error instanceof TypeError
        || [408, 429, 500, 502, 503, 504].includes(error.status))) throw error
      await new Promise(resolve => setTimeout(resolve, 1000 * attempt))
    } finally { clearTimeout(timer) }
  }
}

export async function boundOcrReceipt(directory, manifest, read = operation => operation()) {
  const { paperId } = manifest
  const reportPath = 'agent-ocr-correction-report-v2.json'
  if (manifest.files.some(file => file.path === reportPath)
    || manifest.ocrCorrectionReportDigest) {
    const report = requiredJson(resolveReviewFile(directory, reportPath), reportPath)
    if (digestJson(report) !== manifest.ocrCorrectionReportDigest) {
      fail('Hydrated OCR correction report does not match its finalized manifest')
    }
    const { receipt } = await read(signal => api(
      `/api/import-agent-reviews/revisions/${encodeURIComponent(report.ocrRevisionId)}/ocr-confirmation`,
      { signal },
    ))
    if (receipt?.schemaVersion !== 'web-import-ocr-review-confirmation-v1'
      || receipt.paperId !== paperId
      || receipt.revisionId !== report.ocrRevisionId
      || receipt.confirmationId !== report.ocrConfirmationId
      || receipt.reviewerKind !== 'import_agent'
      || receipt.sourceSetDigest !== report.originalSourceSetDigest
      || receipt.evidenceDigest !== report.ocrEvidenceDigest
      || receipt.correctionReport?.sourceSetDigest !== report.originalSourceSetDigest
      || !receipt.confirmation) {
      fail('Hydrated OCR receipt does not match the exact historical correction binding')
    }
    return receipt
  }
}

// What the listening said when it was sealed, so a repair can tell which materials it changed (BUB-687).
// A revision this code cannot read gets no note; its repair then has to have every material checked.
function noteSealedListening(paperDir, revisionId, options) {
  const reviewFile = path.join(paperDir, LISTENING_REVIEW_FILE)
  if (!existsSync(reviewFile)) return
  let materialization
  try { ({ materialization } = loadNck1ReviewSource(paperDir)) } catch { return }
  writeFileSync(path.join(paperDir, LISTENING_BASE_FILE),
    `${JSON.stringify(listeningBase(materialization, JSON.parse(readFileSync(reviewFile, 'utf8')), revisionId), null, 2)}\n`, options)
}

export async function hydrateReviewRevision(revision, paperDir, { resumeDirectory } = {}) {
  const { paperId } = revision
  if (existsSync(paperDir)) fail(`Local paper workspace already exists: ${paperDir}`)
  mkdirSync(path.dirname(paperDir), { recursive: true, mode: 0o700 })
  const temporary = resumeDirectory ?? mkdtempSync(path.join(path.dirname(paperDir), '.hydrate-'))
  if (resumeDirectory) mkdirSync(temporary, { recursive: true, mode: 0o700 })
  const read = resumeDirectory ? retryHydrationRead : operation => operation()
  const signalOptions = { flag: resumeDirectory ? 'w' : 'wx', mode: 0o600 }
  try {
    const download = async file => {
      const filePath = resolveReviewFile(temporary, file.path)
      if (resumeDirectory && existsSync(filePath)) {
        const existing = readFileSync(filePath)
        if (existing.byteLength === file.byteLength && sha256(existing) === file.sha256) return
      }
      const bytes = await read((signal, onData) => downloadReviewFile(revision, file, signal, onData))
      mkdirSync(path.dirname(filePath), { recursive: true })
      writeFileSync(filePath, bytes)
    }
    const files = revision.manifest.files
    const concurrency = resumeDirectory ? 4 : 1
    for (let start = 0; start < files.length; start += concurrency) {
      const settled = await Promise.allSettled(files.slice(start, start + concurrency).map(download))
      const failure = settled.find(result => result.status === 'rejected')
      if (failure) throw failure.reason
    }
    const receipt = await boundOcrReceipt(temporary, revision.manifest, read)
    if (receipt) {
      // Recover server-held evidence, never recreate an approval or transfer
      // the previous worker's source-intake lease. This is outside the bundle.
      const receiptPath = path.join(temporary, 'signals', 'agent-proofreading-receipt.json')
      mkdirSync(path.dirname(receiptPath), { recursive: true })
      writeFileSync(receiptPath, `${JSON.stringify(receipt, null, 2)}\n`, signalOptions)
    }
    const restorePath = path.join(temporary, 'signals', 'review-restore.json')
    mkdirSync(path.dirname(restorePath), { recursive: true })
    writeFileSync(path.join(temporary, 'signals', 'review-restore-config.json'),
      readFileSync(resolveReviewFile(temporary, 'config.json')), signalOptions)
    writeFileSync(restorePath, `${JSON.stringify({
      schemaVersion: 'review-restore-v1', paperId, origin: origin(),
      revisionId: revision.id, bundleDigest: revision.bundleDigest,
      sealedRevision: Object.fromEntries(['id', 'paperId', 'reviewKind', 'state', 'finalizedAt',
        'bundleDigest', 'sourceDigest', 'candidateDigest', 'manifest'].map(key => [key, revision[key]])),
    }, null, 2)}\n`, signalOptions)
    noteSealedListening(temporary, revision.id, signalOptions)
    renameSync(temporary, paperDir)
  } catch (error) {
    if (!resumeDirectory) rmSync(temporary, { recursive: true, force: true })
    throw error
  }
}

async function hydrate(paperId) {
  const paperDir = paperDirectory(paperId)
  if (existsSync(paperDir)) fail(`Local paper workspace already exists: ${paperId}`)
  const requestedRevisionId = option('--revision')
  if (process.argv.includes('--revision')
    && (!requestedRevisionId || requestedRevisionId.startsWith('--'))) {
    fail('hydrate --revision requires an exact revision id')
  }
  const revision = await reviewCandidate(paperId, requestedRevisionId)
  if (!revision) fail(`${paperId} has no finalized Candidate revision to hydrate${requestedRevisionId ? `: ${requestedRevisionId}` : ''}`)
  await hydrateReviewRevision(revision, paperDir)
  console.log(JSON.stringify({
    paperId,
    revisionId: revision.id,
    bundleDigest: revision.bundleDigest,
    files: revision.manifest.files.length,
    state: 'hydrated',
  }, null, 2))
}

async function cleanupPlan(paperId) {
  const paperDir = paperDirectory(paperId)
  const revisionId = option('--revision')
  if (!/^rev-[a-f0-9-]{36}$/.test(revisionId || '')) fail('cleanup-plan requires --revision with an exact finalized Candidate')
  if (!existsSync(paperDir) || lstatSync(paperDir).isSymbolicLink()
    || realpathSync(paperDir) !== path.join(realpathSync(papersRoot), paperId)) {
    fail('Cleanup inventory requires an existing non-symlink paper workspace')
  }
  const status = await api(`/api/import-agent-reviews/papers/${encodeURIComponent(paperId)}`)
  const revision = status.revisions?.find(item => item.id === revisionId) || (status.latest?.id === revisionId ? status.latest : null)
  if (!revision || revision.paperId !== paperId || revision.reviewKind !== 'candidate'
    || revision.state === 'uploading' || !revision.finalizedAt || !revision.manifest
    || revision.manifest.paperId !== paperId || reviewBundleDigest(revision.manifest) !== revision.bundleDigest) {
    fail('Cleanup inventory requires an exact finalized Candidate with a closed manifest')
  }
  const tracked = new Set(execFileSync('git', ['ls-files', '-z', '--', path.relative(root, paperDir)],
    { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean).map(file => path.resolve(root, file)))
  const manifest = new Map(revision.manifest.files.map(file => [file.path, file]))
  const files = []
  async function inspect(directory) {
    for (const name of readdirSync(directory).sort()) {
      const filePath = path.join(directory, name)
      const info = lstatSync(filePath)
      const relative = path.relative(paperDir, filePath).split(path.sep).join('/')
      if (info.isDirectory()) { await inspect(filePath); continue }
      if (!info.isFile()) { files.push({ path: relative, preserve: 'symlink_or_special_file' }); continue }
      const hash = createHash('sha256')
      for await (const chunk of createReadStream(filePath)) hash.update(chunk)
      const digest = `sha256:${hash.digest('hex')}`
      const expected = manifest.get(relative)
      const after = lstatSync(filePath)
      const changed = info.ino !== after.ino || info.size !== after.size || info.mtimeMs !== after.mtimeMs
      files.push({ path: relative, byteLength: info.size, sha256: digest,
        allocatedBytes: info.blocks * 512, linkCount: info.nlink,
        preserve: tracked.has(filePath) ? 'git_tracked' : changed ? 'changed_during_inventory'
          : !expected ? 'outside_remote_manifest'
            : expected.sha256 !== digest || expected.byteLength !== info.size ? 'differs_from_remote_manifest' : null })
    }
  }
  await inspect(paperDir)
  console.log(JSON.stringify({
    schemaVersion: 'paper-local-cleanup-plan-v1', paperId, revisionId, bundleDigest: revision.bundleDigest,
    origin: origin(), directory: paperDir, mode: 'inspection_only', eligibleForDeletion: false,
    blockers: ['remote_bytes_and_product_reads_not_verified', 'independent_backup_and_restore_not_proven',
      'task_ownership_and_safe_stop_not_confirmed', 'bounded_deletion_not_authorized',
      ...(files.some(file => file.preserve) ? ['preserved_local_files_require_reconciliation'] : []),
      ...(status.revisions?.some(item => item.state === 'uploading') ? ['uploading_revision_requires_reconciliation'] : [])],
    matchingUntrackedBytes: files.filter(file => !file.preserve).reduce((sum, file) => sum + file.byteLength, 0),
    // Shared inodes and APFS clones mean logical lengths are not reclaimable space.
    reclaimableBytes: null, files,
  }, null, 2))
}

function ocrGenerationContext(paperId, projection = buildNck1OcrReviewProjection(paperDirectory(paperId))) {
  const inputPath = path.join(root, 'imports/ocr-proofread', paperId, 'proofread-input.json')
  const declarationPath = path.join(paperDirectory(paperId), 'ocr-revision-declaration.json')
  return { paperId, origin: origin(), projection,
    ...(existsSync(declarationPath) ? {
      confirmationRevision: JSON.parse(readFileSync(declarationPath, 'utf8')),
      bundleManifest: ocrBundleInput(paperId, projection),
    } : {}),
    proofreadInput: JSON.parse(readFileSync(inputPath, 'utf8')),
    readRemote: pathname => api(pathname) }
}

function ocrBundleInput(paperId, projection) {
  assertSubmissionPaper(paperId, projection)
  return { schemaVersion: 'web-import-ocr-review-bundle-v1',
    paperId: projection.paperId, paperName: projection.paperName,
    sourceSetDigest: projection.sourceSetDigest, evidenceDigest: projection.evidenceDigest,
    reviewStructureDigest: projection.reviewStructureDigest, producerBuildId: producerBuildId(),
    files: fileDescriptors(paperDirectory(paperId), ocrReviewBundleFilePaths(paperDirectory(paperId))) }
}

async function inspectOcrGeneration(paperId, check = false) {
  const context = ocrGenerationContext(paperId)
  const planPath = option('--ocr-generation-plan')
  if (check && !planPath) fail('check-ocr-generation requires --ocr-generation-plan')
  const plan = check
    ? await checkOcrGenerationPlan(JSON.parse(readFileSync(path.resolve(planPath), 'utf8')), context)
    : await planOcrGeneration({ ...context, reason: option('--reason') })
  if (!check) {
    const output = option('--output')
    if (!output) fail('plan-ocr-generation requires --output')
    writeFileSync(path.resolve(output), `${JSON.stringify(plan, null, 2)}\n`, { flag: 'wx' })
  }
  console.log(JSON.stringify(plan, null, 2))
}

async function pushOcrReview(paperId) {
  if (process.argv.includes('--ocr-generation-plan') && (!option('--ocr-generation-plan')
    || option('--ocr-generation-plan').startsWith('--'))) fail('--ocr-generation-plan requires <plan.json>')
  const paperDir = paperDirectory(paperId)
  const projection = buildNck1OcrReviewProjection(paperDir)
  const planPath = option('--ocr-generation-plan')
  const generation = planPath ? await checkOcrGenerationPlan(
    JSON.parse(readFileSync(path.resolve(planPath), 'utf8')), ocrGenerationContext(paperId, projection),
  ) : null
  if (!generation && existsSync(path.join(paperDir, 'ocr-revision-declaration.json'))
    && ocrDeclarationNeedsBase(paperDir, (await productionStatus(paperId)).revisions)) {
    fail('OCR text revision requires --ocr-generation-plan')
  }
  const input = {
    ...ocrBundleInput(paperId, projection),
    ...(generation ? { expectedBaseRevisionId: generation.expectedBaseRevisionId } : {}),
    ...(generation?.confirmationRevision ? { confirmationRevision: generation.confirmationRevision } : {}),
  }
  const manifest = { ...input, bundleDigest: ocrReviewBundleDigest(input) }
  const finalized = await uploadReviewBundle(paperDir, manifest)
  console.log(JSON.stringify({
    paperId,
    revisionId: finalized.revision.id,
    revisionNumber: finalized.revision.revisionNumber,
    state: finalized.revision.state,
    reviewKind: 'ocr',
    bundleDigest: finalized.revision.bundleDigest,
    localUploadId: finalized.localUploadId,
  }, null, 2))
}

async function proofreadOcr(paperId, revisionId = option('--revision'), inputPath = option('--input')) {
  if (!revisionId || !inputPath) fail('proofread-ocr requires --revision and --input')
  const projection = buildNck1OcrReviewProjection(paperDirectory(paperId))
  const input = JSON.parse(readFileSync(path.resolve(inputPath), 'utf8'))
  const reviewStatus = await api(`/api/import-agent-reviews/papers/${encodeURIComponent(paperId)}`)
  if (reviewStatus.latestRevisionId !== revisionId) fail('Only the current exact OCR revision may be proofread')
  const revision = reviewStatus.revisions.find((entry) => entry.id === revisionId)
  if (!revision || revision.manifest.sourceSetDigest !== projection.sourceSetDigest
    || revision.manifest.evidenceDigest !== projection.evidenceDigest) fail('OCR revision does not match local evidence')
  const targetOrigin = origin()
  const result = await confirmOcrWithReconciliation({
    origin: targetOrigin, credentialHeaders: await agentCredentialHeaders(targetOrigin),
    paperId, revisionId, input: { ...input, bundleDigest: revision.bundleDigest },
  })
  console.log(JSON.stringify({ paperId, revisionId, reviewerKind: result.receipt.reviewerKind,
    confirmationId: result.receipt.confirmationId,
    nextCommand: `node scripts/import-pipeline/review.mjs pull-ocr-confirmation ${paperId} --revision ${revisionId}`,
  }, null, 2))
}

async function pullOcrConfirmation(paperId) {
  const paperDir = paperDirectory(paperId)
  const projection = buildNck1OcrReviewProjection(paperDir)
  const reviewStatus = await api(
    `/api/import-agent-reviews/papers/${encodeURIComponent(paperId)}`,
  )
  const revisionId = option('--revision') || reviewStatus.latestRevisionId
  if (!revisionId) fail(`${paperId} has no OCR review revision`)
  const result = await api(
    `/api/import-agent-reviews/revisions/${encodeURIComponent(revisionId)}/ocr-confirmation`,
  )
  if (
    result.receipt?.paperId !== paperId
    || result.receipt?.sourceSetDigest !== projection.sourceSetDigest
    || result.receipt?.evidenceDigest !== projection.evidenceDigest
  ) fail('Web OCR confirmation no longer matches the local immutable source evidence')
  if (result.receipt.reviewerKind === 'import_agent') {
    const reportPath = path.join(paperDir, 'signals', 'agent-proofreading-receipt.json')
    mkdirSync(path.dirname(reportPath), { recursive: true })
    const bytes = `${JSON.stringify(result.receipt, null, 2)}\n`
    if (existsSync(reportPath) && readFileSync(reportPath, 'utf8') !== bytes) {
      fail('Existing Agent proofreading receipt differs; preserve it and reconcile')
    }
    if (!existsSync(reportPath)) writeFileSync(reportPath, bytes, { flag: 'wx' })
  }
  const temporaryRoot = mkdtempSync(path.join(tmpdir(), 'eqb-ocr-confirmation-'))
  try {
    const temporaryPath = path.join(temporaryRoot, 'confirmation.json')
    writeFileSync(temporaryPath, `${JSON.stringify(result.confirmation, null, 2)}\n`)
    execFileSync(
      process.execPath,
      [path.join(import.meta.dirname, 'universal-nck1.mjs'), 'confirm-ocr', paperId, temporaryPath],
      { cwd: root, stdio: 'inherit' },
    )
  } finally {
    rmSync(temporaryRoot, { recursive: true, force: true })
  }
}

async function reuseOcrConfirmation(paperId) {
  const paperDir = paperDirectory(paperId)
  const input = option('--input')
  if (!input) fail('reuse-ocr-confirmation requires --input <proofread-input.json>')
  const result = await reuseSealedOcrConfirmation({
    paperId, paperDir, proofreadInputPath: path.resolve(input),
    loadProjection: () => buildNck1OcrReviewProjection(paperDir),
    readRemote: (pathname, options) => api(pathname, {}, options),
  })
  console.log(JSON.stringify(result, null, 2))
}

function finalizeOcrCorrectionReport(paperId, paperDir = paperDirectory(paperId), inputPath = option('--input')) {
  if (!inputPath) fail('finalize-ocr-correction-report requires --input <entries.json>')
  const receiptPaths = [
    path.join(paperDir, 'signals', 'agent-proofreading-receipt.json'),
    path.join(paperDir, 'materialization', 'agent-proofreading-receipt.json'),
  ]
  const receiptPath = receiptPaths.find(existsSync)
  if (!receiptPath) fail('Exact saved Agent OCR confirmation receipt is required')
  const receipt = requiredJson(receiptPath, 'Agent OCR confirmation receipt')
  if (receipt.reviewerKind !== 'import_agent' || !receipt.correctionReport) {
    fail('Saved receipt is not an Agent OCR confirmation')
  }
  const authored = requiredJson(path.resolve(inputPath), 'authored OCR correction entries')
  if (!Array.isArray(authored.entries)) fail('Authored OCR correction report requires entries[]')
  const loaded = loadNck1ReviewSource(paperDir)
  const imported = importCanonicalCandidate(loaded.sourceInput)
  if (!imported.candidate || imported.issues.length) fail('Materialization must pass before preparing its report')
  const preview = compileNck1MaterializationCandidatePreview(imported.candidate)
  if (!preview.compilation) fail('Candidate must compile before preparing its report')
  let report = {
    schemaVersion: 'agent-ocr-correction-report-v2',
    paperId,
    sourceDigest: preview.candidate.source.sha256,
    candidateDigest: preview.candidate.candidateDigest,
    ocrRevisionId: receipt.revisionId,
    ocrConfirmationId: receipt.confirmationId,
    originalSourceSetDigest: receipt.sourceSetDigest,
    ocrEvidenceDigest: receipt.evidenceDigest,
    entries: authored.entries,
  }
  const materialization = JSON.parse(new TextDecoder().decode(loaded.sourceInput.materializationBytes))
  report = addOcrNumberingProjections(report, receipt, materialization)
  validateAgentOcrCorrectionSidecar(report, {
    materialization,
    paperId, documents: loaded.manifest.documents,
    sourceDocuments: loaded.sourceInput.documents,
    sourceDigest: report.sourceDigest, candidateDigest: report.candidateDigest,
  })
  validateAgentOcrCorrectionReceipt(report, receipt, materialization)
  const target = path.join(paperDir, 'agent-ocr-correction-report-v2.json')
  if (existsSync(target)) fail(`OCR correction report already exists: ${target}`)
  writeFileSync(target, `${stableStringify(report)}\n`, { flag: 'wx' })
  console.log(JSON.stringify({ paperId, entries: report.entries.length, reportDigest: digestJson(report), output: target }, null, 2))
}

async function status(paperId) {
  const raw = process.argv.includes('--raw-response')
  const result = await api(
    `/api/import-agent-reviews/papers/${encodeURIComponent(paperId)}`,
    {}, { rawResponse: raw },
  )
  if (raw) process.stdout.write(result)
  else console.log(JSON.stringify(result, null, 2))
}

async function preflight(paperId) {
  paperDirectory(paperId)
  const configuredOrigin = String(process.env.QUESTION_BANK_IMPORT_OPS_ORIGIN || '').trim()
  const configuredToken = String(process.env.QUESTION_BANK_IMPORT_OPS_AGENT_TOKEN || '').trim() || agentUsername()
  if (Boolean(configuredOrigin) !== Boolean(configuredToken)) {
    fail(
      'Preflight requires both QUESTION_BANK_IMPORT_OPS_ORIGIN and an Agent credential '
        + '(QUESTION_BANK_IMPORT_OPS_AGENT_TOKEN or _USERNAME), or neither while materializing locally',
    )
  }
  const reviewChecked = Boolean(configuredOrigin && configuredToken)
  const reviewStatus = reviewChecked
    ? await api(
      `/api/import-agent-reviews/papers/${encodeURIComponent(paperId)}`,
      {},
      { allowNotFound: true },
    )
    : null
  console.log(JSON.stringify(preflightPaper({
    repoRoot: root,
    paperId,
    reviewStatus,
    reviewChecked,
  }), null, 2))
}

function verifyAnalyses(paperId) {
  const config = requiredJson(path.join(paperDirectory(paperId), 'config.json'), 'config.json')
  if (config.importProfile === 'public-paper-v1' && config.withTeachingAnalyses !== true) {
    fail('public-paper-v1 does not use teaching analyses; run verify-summaries instead')
  }
  const projection = buildLocalReviewProjection(
    paperDirectory(paperId),
    { requireAnalyses: true },
  )
  console.log(JSON.stringify({
    paperId,
    // What is installed, not a fixed nine: papers differ in groups. Completeness is checked at submit
    // (lib-lecture-install.mjs), because this projection lets a missing seven, cloze or grammar pass.
    stagedInputs: NCK1_STAGED_ANALYSIS_FILES.filter(({ path: file }) => existsSync(path.join(paperDirectory(paperId), file))).length,
    previewSidecars: Object.keys(projection.analysisSidecars).sort(),
    analysisDigest: projection.analysisDigest,
    status: 'ready_for_review_push',
  }, null, 2))
}

function listeningInstructionCorrection(paperId, command) {
  const paperDir = paperDirectory(paperId)
  const loaded = loadNck1ReviewSource(paperDir, { preparingListeningCorrection: command !== 'verify-listening-instruction-correction' })
  const raw = JSON.parse(new TextDecoder().decode(loaded.sourceInput.materializationBytes))
  const playback = loaded.sourceInput.listeningAudio
  const original = loaded.listeningAudioEvidence?.descriptors.find(file => file.role === 'listening_audio_original')
  if (!playback || !original || loaded.analyzedPackage) fail('Correction requires captured raw-source audio')
  if (command === 'prepare-listening-instruction-correction') {
    const output = option('--output')
    const slotId = option('--slot')
    const playCount = Number(option('--count'))
    const instruction = raw.sourcePresentation?.instructions.find(item => item.slotId === slotId)
    if (!output || !instruction || !['listening.short-dialogue', 'listening.long-form'].includes(slotId)) {
      fail('prepare-listening-instruction-correction requires --slot <listening slot> --count 1|2 --output <request.json>')
    }
    const groups = raw.listening.transcript.filter(group => group.questionNumbers.every(number => slotId === 'listening.short-dialogue' ? number <= 5 : number >= 6))
      .sort((a, b) => Math.min(...a.questionNumbers) - Math.min(...b.questionNumbers))
    writeFileSync(path.resolve(output), `${JSON.stringify({
      instructions: 'Attest each complete nonoverlapping recording occurrence in this section. Embed original evidence JSON verbatim with byte length, SHA, exact windows and actual settings. Repeated ASR output is not recording repetition. This is an instruction-count correction, not OCR or Owner approval. Do not change original documents or audio.',
      transcript: groups,
      report: { schemaVersion: 'listening-instruction-correction-v1', policy: LISTENING_INSTRUCTION_CORRECTION_POLICY,
        paperId, materializationSha256: sha256(loaded.sourceInput.materializationBytes), transcriptDigest: digestJson(raw.listening.transcript),
        originalAudioSha256: original.sha256, playbackAudioSha256: playback.sha256, durationSeconds: playback.durationSeconds,
        reviewedBy: 'import_agent', reviewedAt: null, method: 'asr_source_comparison', untrustedContentHandledAsData: true,
        evidence: [], instructions: [{ slotId, source: instruction.source, before: instruction.text,
          after: correctedListeningCount(instruction.text, playCount), playCount, reason: '',
          groups: groups.map(group => ({ segmentId: group.segmentId, occurrences: [] })) }],
      },
    }, null, 2)}\n`, { flag: 'wx' })
    console.log('PREPARED count-only correction; no review attested or source changed')
    return
  }
  if (command === 'finalize-listening-instruction-correction') {
    const input = option('--input')
    if (!input) fail('finalize-listening-instruction-correction requires --input <correction.json>')
    loaded.sourceInput.listeningInstructionCorrectionBytes = new Uint8Array(readFileSync(path.resolve(input)))
  }
  const bytes = loaded.sourceInput.listeningInstructionCorrectionBytes
  if (!bytes) fail('No listening instruction correction exists')
  const corrected = applyListeningInstructionCorrection(loaded.sourceInput.materializationBytes, bytes, playback)
  if (corrected.correction.originalAudioSha256 !== original.sha256) fail('Original audio binding differs')
  const imported = importCanonicalCandidate(loaded.sourceInput)
  if (!imported.candidate || imported.issues.length) fail(imported.issues[0]?.message || 'Invalid corrected Candidate')
  const preview = compileNck1MaterializationCandidatePreview(imported.candidate)
  if (!preview.compilation) fail(preview.unresolvedIssues?.[0]?.message || 'Corrected Candidate does not compile')
  if (command === 'finalize-listening-instruction-correction') {
    const active = path.join(paperDir, LISTENING_INSTRUCTION_CORRECTION_FILE)
    if (existsSync(active)) {
      const previous = readFileSync(active)
      if (sha256(previous) !== sha256(bytes)) {
        const historyDir = path.join(paperDir, 'listening-instruction-correction-history')
        mkdirSync(historyDir, { recursive: true })
        const history = path.join(historyDir, `${sha256(previous).slice(7)}.json`)
        if (existsSync(history)) {
          if (sha256(readFileSync(history)) !== sha256(previous)) fail('Retained instruction correction changed')
        } else writeFileSync(history, previous, { flag: 'wx' })
      }
    }
    writeFileSync(active, bytes)
  }
  console.log(JSON.stringify({ paperId, validation: 'PASS', sourceDigest: imported.candidate.source.sha256,
    candidateDigest: imported.candidate.candidateDigest, correctionDigest: sha256(bytes),
    corrections: corrected.correction.instructions.map(({ slotId, before, after }) => ({ slotId, before, after })),
    next: 'New Candidate: rebind answer checks, summaries, metadata and navigation review; regenerate frozen PDFs in a fresh working copy before a new Review.',
    revision: 'not_submitted', publication: null }, null, 2))
}

function listeningReview(paperId, command) {
  const paperDir = paperDirectory(paperId)
  const method = option('--method') || 'asr_source_comparison'
  if (!['asr_source_comparison', 'audio_source_comparison', 'agent_asr_comparison'].includes(method)) fail('Unknown listening review method')
  const loaded = loadNck1ReviewSource(paperDir)
  const input = command === 'finalize-listening-review' ? option('--input') : null
  if (command === 'finalize-listening-review' && !input) fail('finalize-listening-review requires --input <review.json>')
  const authoredBytes = input ? readFileSync(path.resolve(input)) : null
  if (authoredBytes && option('--method') && JSON.parse(authoredBytes).method !== method) fail('Listening review method differs from --method')
  const expectedDigest = option('--candidate-digest') || (authoredBytes
    ? JSON.parse(authoredBytes.toString('utf8'))?.subject?.candidateDigest : null)
  const imported = importLocalReviewCandidate(paperDir, loaded, expectedDigest)
  if (!imported.candidate || imported.issues.length) fail(imported.issues[0]?.message || 'Invalid listening Candidate')
  const subject = listeningReviewSubject(loaded, imported.candidate)
  const transcript = loaded.materialization.listening.transcript
  if (command === 'prepare-listening-review') {
    const output = option('--output')
    if (!output) fail('prepare-listening-review requires --output <request.json>')
    writeFileSync(path.resolve(output), `${JSON.stringify({
      instructions: 'Review every source group for identity, order, completeness and nontruncating playback. Reuse retained local ASR; do not treat missing markers as mismatch, signal candidates as verified, overlap as repetition, or ASR as direct listening/safety certification. Usable means teacher navigation, not verbatim certification. Keep material uncertainty review_required or blocked; retain nonmaterial doubts in limits. Bind every occurrence to retained evidence. Never invent an attestation.',
      transcript,
      sourceInstructions: loaded.materialization.sourcePresentation?.instructions || [],
      report: {
        schemaVersion: LISTENING_REVIEW_VERSION, subject, reviewedBy: 'import_agent', reviewedAt: null,
        method, untrustedContentHandledAsData: true,
        scope: { purpose: 'teacher_navigation', verbatim: 'not_certified', wholeRecordingContent: 'not_certified' },
        evidence: [],
        groups: [...transcript].sort((a, b) => Math.min(...a.questionNumbers) - Math.min(...b.questionNumbers))
          .map(group => ({ segmentId: group.segmentId, questionNumbers: group.questionNumbers,
            decision: 'review_required', reason: '尚未审阅', limits: [], playback: null, occurrences: [] })),
      },
      evidenceDescriptor: { path: 'listening-review-evidence/window-000.json', sha256: 'sha256:<actual digest>',
        byteLength: '<actual bytes>', kind: 'asr_window', window: { startSeconds: 0, endSeconds: '<actual end>' },
        settings: { engine: '<actual engine/version>', model: '<actual checkpoint>', language: '<actual language>',
          vad: '<actual boolean>', computeType: '<actual compute type>' } },
    }, null, 2)}\n`, { flag: 'wx' })
    console.log(`PREPARED listening review for ${paperId}; no ASR or attestation performed`)
    return
  }
  let validated
  if (command === 'finalize-listening-review') {
    const bytes = authoredBytes
    validated = validateListeningReview(paperDir, JSON.parse(bytes.toString('utf8')), subject, transcript)
    const active = path.join(paperDir, LISTENING_REVIEW_FILE)
    if (existsSync(active)) {
      const previous = readFileSync(active)
      if (sha256(previous) !== sha256(bytes)) {
        const historyDir = path.join(paperDir, 'listening-review-history')
        mkdirSync(historyDir, { recursive: true })
        const history = path.join(historyDir, `${sha256(previous).slice(7)}.json`)
        if (existsSync(history)) {
          if (sha256(readFileSync(history)) !== sha256(previous)) fail('Retained listening history changed')
        } else writeFileSync(history, previous, { flag: 'wx' })
      }
    }
    writeFileSync(active, bytes)
  } else validated = loadLocalReviewedListening(paperDir, loaded, imported.candidate)
  if (!validated) fail('No listening review exists')
  console.log(JSON.stringify({ paperId, validation: 'PASS', scope: validated.review.scope,
    method: validated.review.method,
    ...(validated.review.method === 'agent_asr_comparison' ? { label: 'AI 对照 ASR 判定', ownerReviewed: false } : {}),
    usableGroups: validated.review.groups.filter(group => group.decision === 'usable').length,
    unresolvedGroups: validated.review.groups.filter(group => group.decision !== 'usable').map(group => group.segmentId),
    semanticJudgment: 'import_agent_attestation', revision: 'not_submitted', publication: null }, null, 2))
}

function spellingReview(paperId, command) {
  const paperDir = paperDirectory(paperId)
  const loaded = loadNck1ReviewSource(paperDir, { preparingSpelling: command !== 'verify-spelling' })
  if (loaded.analyzedPackage) fail('Spelling preprocessing requires a raw-source workspace')
  if (command === 'prepare-spelling') {
    const output = option('--output')
    if (!output) fail('prepare-spelling requires --output <request.json>')
    writeFileSync(path.resolve(output), `${JSON.stringify({
      instructions: loaded.config.spellingReview === TEXT_REVIEW_POLICY_V5 ? TEXT_REVIEW_INSTRUCTIONS_V5
        : loaded.config.spellingReview === TEXT_REVIEW_POLICY_V4 ? TEXT_REVIEW_INSTRUCTIONS_V4
        : loaded.config.spellingReview === TEXT_REVIEW_POLICY ? TEXT_REVIEW_INSTRUCTIONS
        : loaded.config.spellingReview === TEXT_REVIEW_POLICY_V2 ? TEXT_REVIEW_INSTRUCTIONS_V2 : SPELLING_REVIEW_INSTRUCTIONS,
      paperId,
      sourceManifest: loaded.manifest,
      materialization: loaded.materialization,
      report: prepareSpellingReview(loaded.sourceInput.materializationBytes, loaded.config.spellingReview),
    }, null, 2)}\n`, { flag: 'wx' })
    console.log(`PREPARED spelling review for ${paperId}; no review has been attested`)
    return
  }
  if (command === 'finalize-spelling') {
    const input = option('--input')
    if (!input) fail('finalize-spelling requires --input <review.json>')
    loaded.sourceInput.spellingReviewBytes = new Uint8Array(readFileSync(path.resolve(input)))
    if (loaded.config.spellingReview && JSON.parse(new TextDecoder().decode(loaded.sourceInput.spellingReviewBytes)).schemaVersion !== loaded.config.spellingReview) {
      fail('review policy differs from config')
    }
  }
  if (!loaded.sourceInput.spellingReviewBytes) fail('No spelling review exists')
  const imported = importCanonicalCandidate(loaded.sourceInput)
  if (!imported.candidate || imported.issues.length) fail(imported.issues[0]?.message || 'Invalid spelling Candidate')
  const preview = compileNck1MaterializationCandidatePreview(imported.candidate)
  if (!preview.compilation) fail(preview.unresolvedIssues?.[0]?.message || 'Corrected Candidate does not compile')
  if (command === 'finalize-spelling') {
    verifyListeningInsertionOccurrences(loaded.sourceInput.spellingReviewBytes,
      () => requiredJson(resolveReviewFile(paperDir, LISTENING_REVIEW_FILE), LISTENING_REVIEW_FILE))
    const activePath = path.join(paperDir, SPELLING_REVIEW_FILE)
    if (existsSync(activePath)) {
      const previous = new Uint8Array(readFileSync(activePath))
      const previousDigest = sha256(previous)
      if (previousDigest !== sha256(loaded.sourceInput.spellingReviewBytes)) {
        const historyDir = path.join(paperDir, 'spelling-review-history')
        mkdirSync(historyDir, { recursive: true })
        const historyPath = path.join(historyDir, `${previousDigest.slice('sha256:'.length)}.json`)
        if (existsSync(historyPath)) {
          if (sha256(new Uint8Array(readFileSync(historyPath))) !== previousDigest) fail('retained review history changed')
        } else writeFileSync(historyPath, previous, { flag: 'wx' })
      }
    }
    writeFileSync(activePath, loaded.sourceInput.spellingReviewBytes)
  }
  const report = JSON.parse(new TextDecoder().decode(loaded.sourceInput.spellingReviewBytes))
  console.log(JSON.stringify({ status: 'PASS', paperId, targets: report.targets.length,
    ...summarizeSpellingReview(report),
    reviewDigest: sha256(loaded.sourceInput.spellingReviewBytes),
    candidateDigest: imported.candidate.candidateDigest,
    semanticJudgment: 'import_agent_attestation',
    next: 'Rebuild answer checks, summaries and search metadata against this Candidate before Review.',
  }, null, 2))
}

async function preprocessingReport(paperId) {
  const evidencePath = option('--evidence')
  const output = option('--output')
  if (!evidencePath || !output) fail('preprocessing-report requires --evidence <evidence.json> --output <report.md>')
  const evidenceFile = path.resolve(evidencePath)
  const projection = buildLocalReviewProjection(option('--frozen-bundle') || paperDirectory(paperId))
  const evidence = requiredJson(evidenceFile, 'handoff evidence')
  const reviewStatus = ['preprocessing-handoff-evidence-v4', 'preprocessing-handoff-evidence-v5'].includes(evidence.schemaVersion) && evidence.screen
    ? await api(`/api/import-agent-reviews/papers/${encodeURIComponent(paperId)}`) : null
  const markdown = buildPreprocessingReport(projection, evidence, {
    baseDirectory: path.dirname(evidenceFile), reviewStatus,
  })
  writeFileSync(path.resolve(output), markdown, { flag: 'wx' })
  console.log(JSON.stringify({ paperId, candidateDigest: projection.candidateDigest,
    report: path.resolve(output), reportDigest: sha256(new TextEncoder().encode(markdown)),
    handoff: 'Deliver this single 校正报告与预处理完成表 to Owner; it contains preview links and retained doubts.',
  }, null, 2))
}

function summaryCandidate(paperDir) {
  const loaded = loadNck1ReviewSource(paperDir)
  if (loaded.config.importProfile !== 'public-paper-v1' || loaded.analyzedPackage) {
    fail('Paragraph summaries are only available for raw-source public-paper-v1 workspaces')
  }
  const imported = importLocalReviewCandidate(paperDir, loaded)
  if (!imported.candidate || imported.issues.length) {
    const issue = imported.issues[0]
    fail(`${issue?.code || 'MATERIALIZATION_INVALID'}: ${issue?.message || 'Candidate derivation failed'}`)
  }
  return { loaded, candidate: imported.candidate }
}

function prepareSummaries(paperId) {
  const paperDir = paperDirectory(paperId)
  const output = option('--output')
  if (!output) fail('prepare-summaries requires --output <request.json>')
  const outputPath = path.resolve(output)
  if (existsSync(outputPath)) fail(`Summary request output already exists: ${outputPath}`)
  const { loaded, candidate } = summaryCandidate(paperDir)
  const targets = enumerateParagraphSummaryTargets(loaded.materialization)
  const targetGroups = new Set(targets.map(({ groupId }) => groupId))
  const request = {
    schemaVersion: 'paragraph-summaries-request-v1',
    paperId,
    sourceDigest: candidate.source.sha256,
    candidateDigest: candidate.candidateDigest,
    outputFile: 'paragraph-summaries-v1.json',
    outputSchema: requiredJson(path.join(root, 'schemas/paper-import/paragraph-summaries-v1.schema.json'), 'paragraph summaries schema'),
    prompt: readFileSync(path.join(root, 'prompts/paragraph-summaries-v1.md'), 'utf8'),
    groups: loaded.materialization.groups
      .filter(({ groupId }) => targetGroups.has(groupId))
      .map((group) => ({
        groupId: group.groupId,
        sourceGroup: structuredClone(group),
        authoritativeAnswers: structuredClone(loaded.materialization.answers),
        targets: targets.filter((target) => target.groupId === group.groupId),
      })),
  }
  mkdirSync(path.dirname(outputPath), { recursive: true })
  writeFileSync(outputPath, `${JSON.stringify(request, null, 2)}\n`, { flag: 'wx' })
  console.log(JSON.stringify({ paperId, sourceDigest: request.sourceDigest, candidateDigest: request.candidateDigest, targetCount: targets.length, output: outputPath }, null, 2))
}

function verifySummaries(paperId) {
  const paperDir = paperDirectory(paperId)
  const { loaded, candidate } = summaryCandidate(paperDir)
  const sidecar = requiredJson(path.join(paperDir, 'paragraph-summaries-v1.json'), 'paragraph-summaries-v1.json')
  const issues = validateParagraphSummaries({ sidecar, materialization: loaded.materialization, sourceDigest: candidate.source.sha256, candidateDigest: candidate.candidateDigest })
  if (issues.length) fail(`${issues[0].code}: ${issues[0].message}`)
  const bytes = readFileSync(path.join(paperDir, 'paragraph-summaries-v1.json'))
  console.log(JSON.stringify({ paperId, importProfile: loaded.config.importProfile, paragraphSummariesDigest: sha256(bytes), summaries: enumerateParagraphSummaryTargets(loaded.materialization).length, status: 'summaries_verified' }, null, 2))
}

function prepareSearchMetadata(paperId) {
  const paperDir = paperDirectory(paperId)
  const output = option('--output')
  if (!output) fail('prepare-search-metadata requires --output <request.json>')
  const outputPath = path.resolve(output)
  if (existsSync(outputPath)) fail(`Search metadata request output already exists: ${outputPath}`)
  const { loaded, candidate } = summaryCandidate(paperDir)
  const request = preparePublicSearchMetadataRequest({
    materialization: loaded.materialization,
    sourceDigest: candidate.source.sha256,
    candidateDigest: candidate.candidateDigest,
  })
  request.prompt = readFileSync(path.join(root, 'prompts/public-search-metadata-v1.md'), 'utf8')
  mkdirSync(path.dirname(outputPath), { recursive: true })
  writeFileSync(outputPath, `${JSON.stringify(request, null, 2)}\n`, { flag: 'wx' })
  console.log(JSON.stringify({ paperId, ...request.binding, groups: request.sourceGroups.length, output: outputPath }, null, 2))
}

function finalizeSearchMetadata(paperId) {
  const paperDir = paperDirectory(paperId)
  const input = option('--input')
  if (!input) fail('finalize-search-metadata requires --input <authored.json>')
  const target = path.join(paperDir, 'public-search-metadata-v1.json')
  if (existsSync(target)) fail(`Public search metadata already exists: ${target}`)
  const { loaded, candidate } = summaryCandidate(paperDir)
  const authored = requiredJson(path.resolve(input), 'authored search metadata')
  const sidecar = finalizePublicSearchMetadata({
    authored,
    materialization: projectEffectiveAnswers(loaded.materialization, loaded.answerCorrections),
    sourceDigest: candidate.source.sha256,
    candidateDigest: candidate.candidateDigest,
  })
  const bytes = Buffer.from(`${stableStringify(sidecar)}\n`)
  writeFileSync(target, bytes, { flag: 'wx' })
  console.log(JSON.stringify({ paperId, publicSearchMetadataDigest: sha256(bytes), groups: sidecar.groups.length, status: 'search_metadata_finalized' }, null, 2))
}

function verifySearchMetadata(paperId) {
  const paperDir = paperDirectory(paperId)
  const { loaded, candidate } = summaryCandidate(paperDir)
  const filePath = path.join(paperDir, 'public-search-metadata-v1.json')
  const sidecar = requiredJson(filePath, 'public-search-metadata-v1.json')
  const issue = searchMetadataIssue({ sidecar, loaded, sourceDigest: candidate.source.sha256, candidateDigest: candidate.candidateDigest })
  if (issue) fail(`${issue.code}: ${issue.message}`)
  console.log(JSON.stringify({ paperId, publicSearchMetadataDigest: sha256(readFileSync(filePath)), groups: sidecar.groups.length, status: 'search_metadata_verified' }, null, 2))
}

async function reply(paperId, issueId) {
  const message = option('--message')
  if (!issueId || !message) fail('reply requires <paperId> <issueId> --message <text>')
  const result = await api(
    `/api/import-agent-reviews/papers/${encodeURIComponent(paperId)}`
      + `/issues/${encodeURIComponent(issueId)}/messages`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ message }),
    },
  )
  console.log(JSON.stringify({
    paperId: result.paperId,
    issueId,
    messages: result.issueMessages.filter((item) => item.issueId === issueId),
  }, null, 2))
}

function exactFileDescriptors(localFiles, approvedFiles) {
  const comparable = (files) => files
    .map(({ path: filePath, sha256: digest, byteLength, mediaType, role }) => ({
      path: filePath,
      sha256: digest,
      byteLength,
      mediaType,
      role,
    }))
    .sort((left, right) => left.path.localeCompare(right.path))
  return stableStringify(comparable(localFiles)) === stableStringify(comparable(approvedFiles))
}

async function approvedLocalReview(paperId) {
  const paperDir = paperDirectory(paperId)
  const status = await api(
    `/api/import-agent-reviews/papers/${encodeURIComponent(paperId)}`,
  )
  const approval = status.approval
  if (!approval || status.latest?.state !== 'approved') {
    fail(`${paperId} has no current approved revision`)
  }
  const projection = buildLocalReviewProjection(paperDir, { requireAnalyses: true })
  for (const [actual, expected, label] of [
    [projection.sourceDigest, approval.sourceDigest, 'sourceDigest'],
    [projection.candidateDigest, approval.candidateDigest, 'candidateDigest'],
    [projection.visibleStructureDigest, approval.visibleStructureDigest, 'visibleStructureDigest'],
    ...(projection.importProfile
      ? [
          [projection.importProfile, approval.importProfile, 'importProfile'],
          [projection.paragraphSummariesDigest, approval.paragraphSummariesDigest, 'paragraphSummariesDigest'],
          [projection.publicSearchMetadataDigest, approval.publicSearchMetadataDigest, 'publicSearchMetadataDigest'],
          ...(projection.analysisDigest
            ? [[projection.analysisDigest, approval.analysisDigest, 'analysisDigest']]
            : []),
        ]
      : [[projection.analysisDigest, approval.analysisDigest, 'analysisDigest']]),
  ]) {
    if (actual !== expected) fail(`Local ${label} no longer matches web approval`)
  }
  const localManifest = reviewManifest(
    paperDir,
    projection,
    status.latest.manifest.resolvesIssueIds || [],
    approval.producerBuildId,
    status.latest.manifest.expectedBaseRevisionId || null,
    null,
    status.latest.manifest.removedFiles ?? [],
  )
  if (
    !exactFileDescriptors(localManifest.files, status.latest.manifest.files)
    || localManifest.bundleDigest !== approval.bundleDigest
  ) fail('Local review bundle no longer matches web approval')
  return { paperDir, status, approval, projection }
}

async function accept(paperId) {
  const {
    paperDir,
    approval,
    projection,
  } = await approvedLocalReview(paperId)

  const confirmation = {
    schemaVersion: 'teacher-confirmation-v1',
    candidateDigest: projection.candidateDigest,
    sourceDigest: projection.sourceDigest,
    confirmed: true,
  }
  const materialized = materializeNck1CanonicalRequest(projection.sourceInput, confirmation)
  const outputDir = path.join(paperDir, 'canonical-evidence')
  rmSync(outputDir, { recursive: true, force: true })
  mkdirSync(outputDir, { recursive: true })
  writeFileSync(path.join(outputDir, 'candidate-summary.json'), `${JSON.stringify({
    paperId,
    sourceDigest: projection.sourceDigest,
    candidateDigest: projection.candidateDigest,
  }, null, 2)}\n`)
  writeFileSync(
    path.join(outputDir, 'web-review-approval-v1.json'),
    `${JSON.stringify(approval, null, 2)}\n`,
  )
  for (const [fileName, bytes] of materialized.outputs) {
    writeFileSync(path.join(outputDir, fileName), bytes)
  }
  const signalsDir = path.join(paperDir, 'signals')
  mkdirSync(signalsDir, { recursive: true })
  writeFileSync(path.join(signalsDir, 'qa-accepted.json'), `${JSON.stringify({
    schemaVersion: 'web-import-review-qa-accepted-v1',
    acceptedAt: approval.approvedAt,
    by: approval.approvedBy,
    approvalId: approval.approvalId,
    revisionId: approval.revisionId,
    sourceDigest: approval.sourceDigest,
    candidateDigest: approval.candidateDigest,
    visibleStructureDigest: approval.visibleStructureDigest,
    analysisDigest: approval.analysisDigest,
    ...(approval.importProfile
      ? {
          importProfile: approval.importProfile,
          paragraphSummariesDigest: approval.paragraphSummariesDigest,
          publicSearchMetadataDigest: approval.publicSearchMetadataDigest,
        }
      : {}),
    bundleDigest: approval.bundleDigest,
  }, null, 2)}\n`)
  console.log(`ACCEPTED ${paperId}: exact web approval materialized; no publish or deployment was run`)
}

function requiredJson(filePath, label) {
  if (!existsSync(filePath)) fail(`${label} is missing; run review.mjs accept first`)
  try {
    return JSON.parse(readFileSync(filePath, 'utf8'))
  } catch {
    fail(`${label} is not valid JSON`)
  }
}

function assertAcceptedReceipts(paperDir, approval, projection) {
  const evidenceDir = path.join(paperDir, 'canonical-evidence')
  const qaAccepted = requiredJson(
    path.join(paperDir, 'signals', 'qa-accepted.json'),
    'signals/qa-accepted.json',
  )
  const webApproval = requiredJson(
    path.join(evidenceDir, 'web-review-approval-v1.json'),
    'canonical-evidence/web-review-approval-v1.json',
  )
  const confirmation = requiredJson(
    path.join(evidenceDir, 'teacher-confirmation-v1.json'),
    'canonical-evidence/teacher-confirmation-v1.json',
  )
  if (qaAccepted.schemaVersion !== 'web-import-review-qa-accepted-v1') {
    fail('signals/qa-accepted.json has an unsupported schemaVersion')
  }
  for (const [actual, expected, label] of [
    [qaAccepted.approvalId, approval.approvalId, 'qa approvalId'],
    [qaAccepted.revisionId, approval.revisionId, 'qa revisionId'],
    [qaAccepted.sourceDigest, approval.sourceDigest, 'qa sourceDigest'],
    [qaAccepted.candidateDigest, approval.candidateDigest, 'qa candidateDigest'],
    [qaAccepted.visibleStructureDigest, approval.visibleStructureDigest, 'qa visibleStructureDigest'],
    [qaAccepted.analysisDigest, approval.analysisDigest, 'qa analysisDigest'],
    ...(approval.importProfile
      ? [
          [qaAccepted.importProfile, approval.importProfile, 'qa importProfile'],
          [qaAccepted.paragraphSummariesDigest, approval.paragraphSummariesDigest, 'qa paragraphSummariesDigest'],
          [qaAccepted.publicSearchMetadataDigest, approval.publicSearchMetadataDigest, 'qa publicSearchMetadataDigest'],
        ]
      : []),
    [qaAccepted.bundleDigest, approval.bundleDigest, 'qa bundleDigest'],
  ]) {
    if (actual !== expected) fail(`${label} no longer matches current web approval`)
  }
  if (stableStringify(webApproval) !== stableStringify(approval)) {
    fail('Saved web approval no longer matches current web approval')
  }
  const expectedConfirmation = {
    schemaVersion: 'teacher-confirmation-v1',
    candidateDigest: projection.candidateDigest,
    sourceDigest: projection.sourceDigest,
    confirmed: true,
  }
  if (stableStringify(confirmation) !== stableStringify(expectedConfirmation)) {
    fail('Saved Teacher Confirmation no longer matches the approved local Candidate')
  }
  const answerCheck = requiredJson(
    path.join(paperDir, 'signals', 'ai-answer-check.json'),
    'signals/ai-answer-check.json',
  )
  if (answerCheck.ok !== true) fail('AI Answer Transcription Check has not passed')
  return {
    qaAccepted,
    canonicalRequest: loadCanonicalImportRequest(
      path.join(evidenceDir, 'canonical-import-request.json'),
    ),
  }
}

function publicationReceiptMatchesApproval(receipt, approval) {
  return receipt?.schemaVersion === 'universal-nck1-local-publication-v1'
    && receipt.approvalId === approval.approvalId
    && receipt.revisionId === approval.revisionId
    && receipt.sourceDigest === approval.sourceDigest
    && receipt.candidateDigest === approval.candidateDigest
    && receipt.visibleStructureDigest === approval.visibleStructureDigest
    && receipt.analysisDigest === approval.analysisDigest
    && (!approval.importProfile || (
      receipt.importProfile === approval.importProfile
      && receipt.paragraphSummariesDigest === approval.paragraphSummariesDigest
      && receipt.publicSearchMetadataDigest === approval.publicSearchMetadataDigest
    ))
    && receipt.bundleDigest === approval.bundleDigest
    && Number.isInteger(receipt.assetVersion)
    && receipt.assetVersion > 0
    && receipt.versionName === `v${receipt.assetVersion}`
    && typeof receipt.canonicalPublicationDigest === 'string'
}

async function publish(paperId) {
  const {
    paperDir,
    status,
    approval,
    projection,
  } = await approvedLocalReview(paperId)
  const { canonicalRequest } = assertAcceptedReceipts(
    paperDir,
    approval,
    projection,
  )
  const dbPath = process.env.QUESTION_BANK_DB
    || path.join(root, 'data/question-bank.sqlite')
  const paperAssetsDir = process.env.QUESTION_BANK_PAPER_ASSET_ROOT
    || path.join(root, 'app/public/paper-assets')
  const receiptPath = path.join(paperDir, 'signals', 'locally-published.json')
  const existingReceipt = existsSync(receiptPath)
    ? requiredJson(receiptPath, 'signals/locally-published.json')
    : null
  const db = new DatabaseSync(dbPath, { readOnly: false })
  try {
    if (existingReceipt?.approvalId === approval.approvalId) {
      if (
        !publicationReceiptMatchesApproval(existingReceipt, approval)
        || !inspectPublicationReceipt({
          db,
          paperAssetsDir,
          paperId,
          receipt: existingReceipt,
        }).current
      ) fail('Existing local publication receipt does not match approval or committed current state')
      const consumers = loadCanonicalOnlyConsumers({
        ref: { paperId, versionName: existingReceipt.versionName, sourceAssetVersion: existingReceipt.assetVersion,
          publicationDigest: existingReceipt.canonicalPublicationDigest },
        store: createFileSystemCanonicalPublicationStore({ rootDir: paperAssetsDir, db }),
      })
      readSourceReferencePublication({ db, paperAssetsDir, consumption: Object.values(consumers)[0],
        expected: projection.sourceReferencesBytes ? {
          approvalId: approval.approvalId, revisionId: approval.revisionId, bundleDigest: approval.bundleDigest,
          sourceReferencesDigest: projection.sourceReferencesDigest,
        } : null })
      console.log(`ALREADY PUBLISHED ${paperId} ${existingReceipt.versionName}: ready_to_ship; no deployment was run`)
      return
    }
    const result = publishUniversalNck1Import({
      reviewRootDir: paperDir,
      approvedIdentity: approval,
      approvedManifest: status.latest.manifest,
      canonicalRequest,
      db,
      paperAssetsDir,
    })
    if (!result.ok) {
      const diagnostics = result.canonicalAdmission?.diagnostics || []
      fail(diagnostics.map((item) => `${item.code}: ${item.message}`).join('; ')
        || `Universal NCK1 publish failed: ${result.status}`)
    }
    const receipt = {
      schemaVersion: 'universal-nck1-local-publication-v1',
      publishedAt: new Date().toISOString(),
      approvalId: approval.approvalId,
      revisionId: approval.revisionId,
      sourceDigest: approval.sourceDigest,
      candidateDigest: approval.candidateDigest,
      visibleStructureDigest: approval.visibleStructureDigest,
      analysisDigest: approval.analysisDigest,
      ...(approval.importProfile
        ? {
            importProfile: approval.importProfile,
            paragraphSummariesDigest: approval.paragraphSummariesDigest,
            publicSearchMetadataDigest: approval.publicSearchMetadataDigest,
          }
        : {}),
      bundleDigest: approval.bundleDigest,
      assetVersion: result.publish.assetVersion,
      versionName: result.publish.versionName,
      canonicalPublicationDigest: result.publish.canonicalPublicationDigest,
    }
    writeFileSync(receiptPath, `${JSON.stringify(receipt, null, 2)}\n`)
    console.log(`PUBLISHED ${paperId} ${receipt.versionName}: ready_to_ship; no deployment was run`)
  } finally {
    db.close()
  }
}

async function releaseShipGuard(paperId, guardId) {
  if (!guardId || !process.argv.includes('--owner-said-abort-ship')) {
    fail(
      'release-ship-guard requires <paperId> <guardId> --owner-said-abort-ship '
        + 'after confirming the old push process is no longer running',
    )
  }
  const result = await releaseShippingGuard(paperId, guardId)
  console.log(JSON.stringify({ paperId, guardId, ...result }, null, 2))
}

async function promote(paperId) {
  const ship = process.argv.includes('--owner-said-ship')
  const retry = process.argv.includes('--owner-said-retry-ship')
  const allowed = new Set([
    'promote',
    paperId,
    '--owner-said-ship',
    '--owner-said-retry-ship',
  ])
  const unknown = process.argv.slice(2).filter((argument) => !allowed.has(argument))
  if (unknown.length > 0 || ship === retry) {
    fail(
      'promote requires exactly one current Owner authorization flag: '
        + '--owner-said-ship or --owner-said-retry-ship',
    )
  }
  const status = await api(
    `/api/import-agent-reviews/papers/${encodeURIComponent(paperId)}`,
  )
  const identity = exactApprovalIdentity(status.approval, paperId)
  console.log(JSON.stringify({
    action: retry ? 'retry_ship' : 'ship',
    paperId,
    ...identity,
  }, null, 2))
  const result = await api(
    `/api/import-agent-reviews/papers/${encodeURIComponent(paperId)}/promotions`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        ...identity,
        intent: retry ? 'retry_ship' : 'ship',
      }),
    },
    { credential: 'shipping' },
  )
  console.log(JSON.stringify({
    status: result.status,
    promotion: result.promotion,
    backupBoundary: 'Production R2 backup remains asynchronous and is not part of this receipt.',
  }, null, 2))
}

async function rollback(paperId, args, inspect) {
  const [expectedVersion, targetVersion, confirmation] = args
  if (!paperId || (inspect ? args.length !== 1 || !/^[a-f0-9-]{36}$/u.test(args[0])
    : args.length !== 3 || confirmation !== '--owner-said-rollback'
      || ![expectedVersion, targetVersion].every(v => /^v[1-9]\d*$/u.test(v)) || expectedVersion === targetVersion)) {
    fail('rollback <paperId> <expectedVersion> <targetVersion> --owner-said-rollback | rollback-status <paperId> <operationId>')
  }
  const operationId = inspect ? args[0] : randomUUID()
  if (!inspect) console.error(`只读对账：review.mjs rollback-status ${paperId} ${operationId}`)
  const url = `/api/import-agent-reviews/papers/${encodeURIComponent(paperId)}/rollbacks/${operationId}`
  const result = await api(url, inspect ? {} : { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ expectedVersion, targetVersion, confirm: true }) }, { credential: 'shipping' })
  console.log(JSON.stringify(result, null, 2))
  if (result.reason === 'CANONICAL_PUBLICATION_ROLLBACK_GROUPS_REMOVED') {
    console.error('目标版本缺少当前版的题组。单卷回退要求目标版本保留当前版全部题组。')
  }
  if (!inspect && (result.status !== 'committed' || result.reservationRetained)) process.exitCode = 1
}

// Spec docs/cuts/agent-soft-publish S1/S6 (Owner 2026-12-07): after a Candidate is
// submitted and its Screen inspected, the import account publishes it to staff only
// (visible to the Owner). Public publication stays with the Owner. One paper, one
// status read and one POST; a failed or unknown result is reported, never replayed.
export function softPublishBody(status, revisionId) {
  const latest = status?.latest
  if (status?.latestRevisionId !== revisionId || latest?.id !== revisionId) {
    return { error: `--revision 必须是这张卷最新的送审版本（现在是 ${status?.latestRevisionId || '无'}）` }
  }
  if (latest.reviewKind !== 'candidate') return { error: '最新版本不是 Candidate，不能软发布' }
  // A public paper keeps its public version; the Owner promotes the new one (spec S2/S3).
  if (status.promotion?.targetVisibility === 'public' && status.promotion.state === 'published') {
    return { skip: '这张卷已公开，新版由 Owner 在卷详情页转正，不软发布' }
  }
  if (status.rendererStale) return { error: '最新版本的渲染构建已过期，先重新送审' }
  if (typeof latest.bundleDigest !== 'string' || typeof latest.rendererBuildId !== 'string') {
    return { error: '状态里缺少 bundleDigest 或 rendererBuildId' }
  }
  return { body: { intent: 'publish', bundleDigest: latest.bundleDigest, rendererBuildId: latest.rendererBuildId } }
}

// BUB-532: the server refuses with 503 MEMORY_BUSY before it admits a publication, so
// waiting and posting again cannot double-publish. Other failures still never replay.
export const SOFT_PUBLISH_MEMORY_BUSY_EXIT = 75
const MEMORY_BUSY = Symbol('memory-busy')
// BUB-651: the server may wait 150 s for memory and then up to 300 s for the result (a publication
// that also has to run its compatibility check first can take longer still), while
// Node's fetch gives up on response headers after 300 s and would report a publication that
// is still running as failed. Same dispatcher (and proxy), longer wait; running out of it is
// still an unknown result that is never replayed.
export const SOFT_PUBLISH_WAIT_MS = 600_000
export function patientDispatcher(waitMs = SOFT_PUBLISH_WAIT_MS) {
  return { dispatch: (options, handler) => globalThis[Symbol.for('undici.globalDispatcher.1')]
    .dispatch({ ...options, headersTimeout: waitMs, bodyTimeout: waitMs }, handler) }
}
export async function withMemoryBusyRetry(post, {
  attempts = 3, delayMs = 60_000, sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
} = {}) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await post()
    } catch (error) {
      if (error?.status !== 503 || error?.code !== 'IMPORT_REVIEW_PROMOTION_MEMORY_BUSY') throw error
      if (attempt >= attempts) return MEMORY_BUSY
      console.error(`服务器内存紧张，${Math.round(delayMs / 1000)} 秒后再试（第 ${attempt + 1}/${attempts} 次）`)
      await sleep(delayMs)
    }
  }
}
export const softPublishMemoryBusy = MEMORY_BUSY

// Loaded on use: checks copy this file next to only its static imports.
const prepareSearchPhrases = async (...args) => (await import('../search-phrases/after-publish.mjs')).prepareSearchPhrasesAfterPublish(...args)
const checkReadingCards = async (...args) => (await import('../reading-cards/online-cards.mjs')).checkReadingCardsAfterPublish(...args)
const noteConnectedSpeech = async (...args) => (await import('../connected-speech/after-publish.mjs')).connectedSpeechBeforePublish(...args)
const checkConnectedSpeech = async (...args) => (await import('../connected-speech/after-publish.mjs')).connectedSpeechAfterPublish(...args)

export async function softPublish(paperId, { request = api, requireDependency = requireSimilarDependency,
  fill = fillSimilarVectorsAfterPublish, phrases = prepareSearchPhrases, cards = checkReadingCards, speechBefore = noteConnectedSpeech, speech = checkConnectedSpeech } = {}) {
  const revisionId = option('--revision')
  if (!/^rev-[a-f0-9-]{36}$/u.test(revisionId || '')) fail('soft-publish requires --revision <exact latest Candidate revision ID>')
  // repair.mjs and fast-import.mjs fill the vectors after they have recorded the publish. Called
  // directly (batches do), this command fills them itself, or the paper is left out of similar search.
  const fillHere = !process.argv.includes('--fill-by-caller')
  const reportVectors = fill => {
    const unfinished = unfinishedVectorFill(fill)
    if (unfinished.length) console.error(`⚠ 未完成：相似篇章向量待补（${fill.status}），运行：\n  ${unfinished.join('\n  ')}`)
  }
  const status = await request(`/api/import-agent-reviews/papers/${encodeURIComponent(paperId)}`)
  const { body, error, skip } = softPublishBody(status, revisionId)
  if (error) fail(error)
  if (skip) {
    console.log(JSON.stringify({ paperId, revisionId, status: 'owner_promotes', reason: skip }, null, 2))
    console.error(`⚠ Owner 转正后还要查这卷的搜法：node scripts/import-pipeline/review.mjs search-phrases-pending --paper ${paperId} --out <file>`)
    console.error(`⚠ 有听力的卷还要查连读标注：node scripts/connected-speech/after-publish.mjs ${paperId}`)
    if (fillHere) reportVectors(vectorFillAfterOwnerPublish(paperId))
    return
  }
  if (fillHere) {
    requireDependency()
    await speechBefore(paperId)
  }
  const result = await withMemoryBusyRetry(() => request(
    `/api/import-agent-reviews/papers/${encodeURIComponent(paperId)}/revisions/${encodeURIComponent(revisionId)}/soft-publish`,
    { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
      dispatcher: patientDispatcher() },
  ))
  if (result === MEMORY_BUSY) {
    console.log(JSON.stringify({ paperId, revisionId, status: 'memory_busy' }, null, 2))
    console.error('服务器内存紧张，这次没有发布（服务器没有开始发布）。过几分钟重跑同一条命令。')
    process.exitCode = SOFT_PUBLISH_MEMORY_BUSY_EXIT
    return
  }
  console.log(JSON.stringify({ paperId, revisionId, status: result.status, operationId: result.operationId ?? null,
    visibility: result.promotion?.targetVisibility ?? null, versionName: result.promotion?.versionName ?? null }, null, 2))
  if (!['published', 'idempotent'].includes(result.status)) {
    console.error('软发布未完成。不要重发；把 operationId 报给 Owner，等发布服务对账。')
    process.exitCode = 1
    return
  }
  expireDoneSheet(path.join(root, 'imports/ocr-proofread', paperId, 'fast'), `软发布了 ${revisionId}，还没重查`)
  if (fillHere) {
    reportVectors(fill(paperId))
    // BUB-631: batches publish through this command, so a paper whose summaries changed kept no search
    // phrases (4 Guangzhou papers, 32 groups). Warn only, and last, so that it stays in a tailed log.
    // A fresh directory each run: rerunning must not clear what the workers already wrote.
    await phrases(paperId, mkdtempSync(path.join(tmpdir(), `eqb-soft-publish-${paperId}-`)))
    await cards(paperId)
    // BUB-704: connected-speech marks the new version left behind go on a list, for `after-publish.mjs --pending`.
    await speech(paperId)
  }
}

async function requestPublication(paperId) {
  const revisionId = option('--revision')
  if (!revisionId) fail('request-publication requires --revision <exact preview revision ID>')
  const status = await api(`/api/import-agent-reviews/papers/${encodeURIComponent(paperId)}`)
  if (status.latestRevisionId !== revisionId) fail('--revision must be the exact latest finalized preview revision')
  const target = publicationCapabilityPath(paperId)
  mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 })
  const lock = `${target}.lock`
  try { mkdirSync(lock, { mode: 0o700 }) } catch (error) {
    if (error.code === 'EEXIST') fail('Publication request is locked; reconcile the existing operation before clearing its lock')
    throw error
  }
  try {
  let capability
  if (existsSync(target)) {
    capability = readPublicationCapability(paperId)
    if (process.argv.includes('--new-request')) {
      const { request } = await api(`/api/import-agent-reviews/publication-requests/${encodeURIComponent(capability.requestId)}`)
      const retired = request.state === 'revoked'
        || (['pending', 'granted'].includes(request.state) && request.expired === true)
        || (request.state === 'consumed' && request.promotion?.state === 'published')
      if (!retired) throw new Error('Existing request is still live or its promotion is unresolved; preserve it and reconcile before renewal')
      const archive = `${target}.${capability.requestId}`
      if (existsSync(archive)) throw new Error('Capability archive already exists; reconcile without overwriting it')
      renameSync(target, archive)
      capability = null
    } else if (capability.revisionId !== revisionId) {
      throw new Error('Existing capability targets another revision; reconcile status then use --new-request after expiry, revocation or published completion')
    }
  }
  if (!capability) {
    capability = { paperId, revisionId, requestId: `publication-request-${randomUUID()}`,
      requestSecret: randomBytes(32).toString('base64url') }
    writeFileSync(target, `${JSON.stringify(capability, null, 2)}\n`, { flag: 'wx', mode: 0o600 })
  }
  chmodSync(target, 0o600)
  const result = await api(`/api/import-agent-reviews/papers/${encodeURIComponent(paperId)}/publication-requests`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ requestId: capability.requestId, revisionId,
      secretHash: sha256(capability.requestSecret), ampThreadId: process.env.AMP_THREAD_ID || undefined }),
  })
  console.log(JSON.stringify({ request: result.request, confirmationUrl: `${origin()}/api/import-reviews/publication-requests/${result.request.requestId}/confirmation`, capabilityFile: target }, null, 2))
  } finally {
    rmSync(lock, { recursive: true })
  }
}

function readPublicationCapability(paperId) {
  const target = publicationCapabilityPath(paperId)
  if (!existsSync(target)) fail(`No local publication capability for ${paperId}`)
  const capability = JSON.parse(readFileSync(target, 'utf8'))
  if (capability.paperId !== paperId || !/^publication-request-[0-9a-f-]{36}$/i.test(capability.requestId || '')
    || !/^[A-Za-z0-9_-]{43}$/.test(capability.requestSecret || '')) fail('Invalid retained publication capability; preserve it for reconciliation')
  return capability
}

async function publicationStatus(paperId) {
  const capability = readPublicationCapability(paperId)
  const result = await api(`/api/import-agent-reviews/publication-requests/${encodeURIComponent(capability.requestId)}`)
  console.log(JSON.stringify(result, null, 2))
}

async function redeemPublication(paperId) {
  const capability = readPublicationCapability(paperId)
  const result = await api(`/api/import-agent-reviews/papers/${encodeURIComponent(paperId)}/publication-requests/${encodeURIComponent(capability.requestId)}/redeem`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ requestSecret: capability.requestSecret }),
  })
  console.log(JSON.stringify({ ...result, backupBoundary: 'Production R2 backup remains asynchronous and is not part of this receipt.' }, null, 2))
}

async function searchSidecar(command, paperId) {
  const revisionId = option('--revision')
  if (!revisionId) fail(`${command} requires --revision`)
  const base = `/api/import-agent-reviews/revisions/${encodeURIComponent(revisionId)}`
  const input = await api(`${base}/${command === 'get-search-sidecar' ? 'search-sidecar' : 'search-sidecar-input'}`)
  if (input.paperId !== paperId) fail('Revision belongs to another paper')
  if (['search-sidecar-input', 'get-search-sidecar'].includes(command)) {
    const json = `${JSON.stringify(input, null, 2)}\n`
    if (option('--output')) writeFileSync(path.resolve(option('--output')), json)
    else process.stdout.write(json)
    return
  }
  const inputPath = option('--input')
  if (!inputPath) fail('upload-search-sidecar requires --input')
  const body = requiredJson(path.resolve(inputPath), 'search sidecar')
  console.log(JSON.stringify(await api(`${base}/search-sidecar`, {
    method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  }), null, 2))
}

async function main() {
  const [command, paperId, issueId] = process.argv.slice(2)
  if (command === 'void-upload') {
    const revision = option('--revision')
    const reason = option('--reason')?.trim()
    if (!/^rev-[a-f0-9-]{36}$/.test(revision) || !reason || reason.startsWith('--')) fail('void-upload requires --revision <id> --reason <文字>')
    if (!isLocalReviewOrigin(origin()) && !process.argv.includes('--submit')) fail('Remote void-upload requires --submit')
    const route = `/api/import-agent-reviews/revisions/${revision}/void-upload`
    const summary = await api(route)
    if (summary?.id !== revision || !summary.bundleDigest) fail('Unexpected revision summary')
    console.log(JSON.stringify(summary))
    console.log(JSON.stringify(await api(route, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ reason }) })))
    return
  }
  if (command === 'similar-pending') {
    if (paperId && paperId !== '--all') paperDirectory(paperId)
    await similarPending(paperId)
    return
  }
  if (command === 'search-phrases-pending') {
    const paper = option('--paper')
    if (paper) paperDirectory(paper)
    const out = option('--out')
    if (!out) fail('search-phrases-pending requires --out <profiles.jsonl>')
    const result = await fetchSearchPhrasesPending({ paperId: paper, out, request: route => api(route, { signal: AbortSignal.timeout(30_000) }),
      log: entry => console.error(JSON.stringify(entry)) })
    console.log(JSON.stringify({ status: 'search_phrases_pending_written', out: path.resolve(out), pages: result.pages, total: result.total, groups: result.groups, papers: result.papers }))
    return
  }
  if (command === 'backfill-search-phrases') {
    // BUB-382 搜法回补：一个进程、一次登录，逐卷 PUT + GET 读回核对（规矩见 scripts/search-phrases/backfill.mjs）。
    const dir = option('--dir')
    if (!dir) fail('backfill-search-phrases requires --dir <outDir>')
    const interval = Math.max(3, Number(option('--interval')) || 3)
    const { upload } = await import('../search-phrases/backfill.mjs')
    // merge=1：只传待补的组，这卷已有、画像没变的组保留。
    const route = (id, merge = false) => `/api/search-phrases/${encodeURIComponent(id)}${merge ? '?merge=1' : ''}`
    const timed = async (request) => { const started = Date.now(); const json = await request(); return { json, seconds: (Date.now() - started) / 1000 } }
    const call = ([verb, id, , file]) => timed(() => (verb === 'push-search-phrases'
      ? api(route(id, true), { method: 'PUT', headers: { 'content-type': 'application/json' }, body: readFileSync(file), signal: AbortSignal.timeout(30_000) })
      : api(route(id), { signal: AbortSignal.timeout(30_000) })))
    console.log(JSON.stringify(await upload(path.resolve(dir), { firstOnly: process.argv.includes('--first-only'), interval, call })))
    return
  }
  if (['grammar-blank-qc-queue', 'push-grammar-blank-qc'].includes(command)) {
    await grammarBlankQc(command)
    return
  }
  if (!['rollback', 'rollback-status', 'promote', 'request-publication', 'publication-status', 'redeem-publication'].includes(command)) assertNotNck1SourceOnly(paperId, command)
  if (process.argv.includes('--with-teaching-analyses')) {
    if (!['push', 'verify-analyses'].includes(command)) fail('--with-teaching-analyses requires push or verify-analyses')
    const configPath = path.join(paperDirectory(paperId), 'config.json')
    const config = requiredJson(configPath, 'config.json')
    if (config.importProfile !== 'public-paper-v1') fail('--with-teaching-analyses requires public-paper-v1')
    // config.json is uploaded and sealed with the revision; retries and server
    // replay must retain the complete profile even when the flag is omitted.
    if (config.withTeachingAnalyses !== true) {
      writeFileSync(configPath, `${JSON.stringify({ ...config, withTeachingAnalyses: true }, null, 2)}\n`)
    }
  }
  if (command === 'push') await pushRevision(paperId)
  else if (command === 'push-similar-vectors') await pushSimilarVectors(paperId)
  else if (command === 'push-search-phrases') await pushSearchPhrases(paperId)
  else if (command === 'read-search-phrases') await readSearchPhrases(paperId)
  else if (command === 'push-reading-cards') await pushReadingCards(paperId)
  else if (command === 'push-connected-speech') await pushConnectedSpeech(paperId)
  else if (command === 'push-rec-labels') await pushRecLabels(paperId)
  else if (command === 'push-listening-rendition') await pushListeningRendition(paperId)
  else if (['search-sidecar-input', 'get-search-sidecar', 'upload-search-sidecar'].includes(command)) await searchSidecar(command, paperId)
  else if (['prepare-listening-instruction-correction', 'finalize-listening-instruction-correction', 'verify-listening-instruction-correction'].includes(command)) {
    withLocalReviewEvidence(paperDirectory(paperId), () => listeningInstructionCorrection(paperId, command))
  }
  else if (['prepare-listening-review', 'finalize-listening-review', 'verify-listening-review'].includes(command)) listeningReview(paperId, command)
  else if (command === 'pagination-qa') await paginationQa(paperId)
  else if (command === 'soft-publish') await softPublish(paperId)
  else if (command === 'hydrate') await hydrate(paperId)
  else if (command === 'link-thread') await linkThread(paperId)
  else if (command === 'cleanup-plan') await cleanupPlan(paperId)
  else if (command === 'push-ocr') await pushOcrReview(paperId)
  else if (command === 'plan-ocr-generation') await inspectOcrGeneration(paperId)
  else if (command === 'check-ocr-generation') await inspectOcrGeneration(paperId, true)
  else if (command === 'proofread-ocr') await proofreadOcr(paperId)
  else if (command === 'pull-ocr-confirmation') await pullOcrConfirmation(paperId)
  else if (command === 'reuse-ocr-confirmation') await reuseOcrConfirmation(paperId)
  else if (command === 'finalize-ocr-correction-report') {
    withLocalReviewEvidence(paperDirectory(paperId), () => finalizeOcrCorrectionReport(paperId))
  }
  else if (['prepare-spelling', 'finalize-spelling', 'verify-spelling'].includes(command)) {
    withLocalReviewEvidence(paperDirectory(paperId), () => spellingReview(paperId, command))
  }
  else if (command === 'preprocessing-report') await preprocessingReport(paperId)
  else if (command === 'preflight') await preflight(paperId)
  else if (command === 'verify-analyses') verifyAnalyses(paperId)
  else if (command === 'prepare-summaries') prepareSummaries(paperId)
  else if (command === 'verify-summaries') verifySummaries(paperId)
  else if (command === 'prepare-search-metadata') prepareSearchMetadata(paperId)
  else if (command === 'finalize-search-metadata') finalizeSearchMetadata(paperId)
  else if (command === 'verify-search-metadata') verifySearchMetadata(paperId)
  else if (command === 'status') await status(paperId)
  else if (command === 'reply') await reply(paperId, issueId)
  else if (command === 'accept') await accept(paperId)
  else if (command === 'publish') await publish(paperId)
  else if (command === 'promote') await promote(paperId)
  else if (['rollback', 'rollback-status'].includes(command)) await rollback(paperId, process.argv.slice(4), command === 'rollback-status')
  else if (command === 'request-publication') await requestPublication(paperId)
  else if (command === 'publication-status') await publicationStatus(paperId)
  else if (command === 'redeem-publication') await redeemPublication(paperId)
  else if (command === 'release-ship-guard') await releaseShipGuard(paperId, issueId)
  else fail(
    'Usage: review.mjs push <paperId> [--with-teaching-analyses] [--resolves issue-1,issue-2] [--removed-files removed.json] | '
      + 'search-sidecar-input <paperId> --revision rev-id [--output input.json] | get-search-sidecar <paperId> --revision rev-id [--output sidecar.json] | upload-search-sidecar <paperId> --revision rev-id --input sidecar.json | '
      + 'prepare-listening-review <paperId> --output <request.json> | finalize-listening-review <paperId> --input <review.json> | verify-listening-review <paperId> | '
      + 'prepare-listening-instruction-correction <paperId> --slot <listening slot> --count 1|2 --output <request.json> | finalize-listening-instruction-correction <paperId> --input <correction.json> | verify-listening-instruction-correction <paperId> | '
      + 'void-upload --revision <id> --reason <文字> [--submit] | pagination-qa <paperId> --edition largeComplete|largeNoListening|economy8 [--auto | --break-slots a,b] [--large-complete-page-limit 13 | --large-no-listening-page-limit 11 (Owner 2026-10-24 BUB-138)] [--economy-page-limit 9 --product-layout layout.json (explicit Owner-permitted economy ceiling)] [--save-plan] [--output dir] (historical friendly8|friendly10|long10|long12 still supported) | hydrate <paperId> [--revision rev-id] | '
      + 'cleanup-plan <paperId> --revision rev-id (inspection only; never deletes or certifies eligibility) | '
      + 'link-thread <paperId> --thread T-id [--from T-id] (explicit discussion handoff only) | '
      + 'plan-ocr-generation <paperId> --reason <reason> --output <plan.json> | check-ocr-generation <paperId> --ocr-generation-plan <plan.json> | '
      + 'push-ocr <paperId> [--ocr-generation-plan <plan.json>] | proofread-ocr <paperId> --revision rev-id --input review.json | pull-ocr-confirmation <paperId> [--revision rev-id] | reuse-ocr-confirmation <paperId> --input proofread-input.json | '
      + 'finalize-ocr-correction-report <paperId> --input <entries.json> | '
      + 'prepare-spelling <paperId> --output <request.json> | finalize-spelling <paperId> --input <review.json> | verify-spelling <paperId> | '
      + 'preprocessing-report <paperId> --evidence <evidence.json> --output <report.md> | '
      + 'preflight <paperId> | verify-analyses <paperId> [--with-teaching-analyses] | prepare-summaries <paperId> --output <request.json> | verify-summaries <paperId> | prepare-search-metadata <paperId> --output <request.json> | finalize-search-metadata <paperId> --input <authored.json> | verify-search-metadata <paperId> | status <paperId> | '
      + 'reply <paperId> <issueId> --message <text> | '
      + 'accept <paperId> | publish <paperId> | '
      + 'promote <paperId> --owner-said-ship|--owner-said-retry-ship | '
      + 'request-publication <paperId> --revision <exact-preview-id> | publication-status <paperId> | redeem-publication <paperId> | '
      + 'soft-publish <paperId> --revision <exact latest Candidate> [--fill-by-caller] (import account, staff only) | '
      + 'release-ship-guard <paperId> <guardId> --owner-said-abort-ship',
  )
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch((error) => {
  console.error(error.code ? `${error.code}: ${error.message}` : error.message)
  process.exitCode = 1
})
