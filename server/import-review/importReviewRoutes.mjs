import { agentSoftPublishActor } from './agentSoftPublish.mjs'
import { createHash, timingSafeEqual } from 'node:crypto'
import {
  existsSync,
  readFileSync,
} from 'node:fs'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'

import { stripPrintedQuestionMarks } from '../../shared/listening-sentences/printedQuestionMarks.mjs'
import { digestJson, sha256, stableStringify } from '../../shared/paper-canonical/stable.mjs'
import { defineRoute } from '../router/index.mjs'
import { recordServerPhase, timeServerPhase, withServerTiming } from '../serverTiming.mjs'
import { sealedSearchSidecarGenerationInput } from '../search/searchSidecars.mjs'
import { withChromiumPage } from '../draft-paper/chromiumPool.mjs'
import { renderPaginatedPaper } from '../draft-paper/paginationRenderer.mjs'
import {
  buildUpgradePack, pdfOnlyRender, loadUpgradePackProductForReview, readUpgradePackManifest, readUpgradePackRow, recordUpgradePack,
  readPublicationPack, setUpgradePackStatus, upgradePackPlanSummary, upgradePackSource,
} from '../paper-import/pdfUpgradePack.mjs'
import { childRevisionBuilder, childUpgradePlanner, sweepUpgradePackTempDirs, upgradePackReserveMb } from '../paper-import/pdfUpgradePackChild.mjs'
import { paperFontUnavailableResponse, setPaperContent } from '../paper-fonts.mjs'
import { transientErrorResponse } from '../renderErrors.mjs'
import { getCurrentCanonicalPublication } from '../paper-import/publisher.mjs'
import { receiveVerifiedUpload } from '../import-ops/receiveVerifiedUpload.mjs'
import { decodedUploadBody, UPLOAD_ENCODINGS } from '../import-ops/decodedUploadBody.mjs'
import { reviewFileAtRest } from './reviewFileAtRest.mjs'
import { storedReviewFileDigest } from './verifiedReviewFile.mjs'
import { FILE_PART_BYTES, receiveReviewFilePart } from '../import-ops/reviewFileParts.mjs'
import { reviewUploadMetrics } from './reviewUploadMetrics.mjs'
import { sendListeningAudio } from '../paper-import/paperAssetStatic.mjs'
import { FIXED_PAGINATION_EDITIONS } from '../paper-import/paginationPlan.mjs'
import { frozenProductResult, PRODUCT_MANIFEST } from '../paper-import/frozenProducts.mjs'
import { frozenProductInventory, frozenProductLabel, manifestProductFiles } from '../paper-import/pdfProductSet.mjs'
import { pdfBehindInventory } from '../paper-import/pdfBehind.mjs'
import { SOURCE_REFERENCES_FILE } from '../paper-import/sourceReferences.mjs'
import { ANSWER_CORRECTIONS_FILE, answerCorrectionChanges } from '../paper-import/answerCorrections.mjs'
import { SPELLING_REVIEW_FILE } from '../paper-import/spellingReview.mjs'
import { FIXED_EDITION_PARTS, PAGINATION_PARTS, PRINT_PARTS, runRevisionTask } from './reviewRevisionTasks.mjs'
import { buildPrintHtml as defaultBuildPrintHtml } from '../print-renderer.mjs'
import { logError, logEvent } from '../observability.mjs'
import { whenReviewWritable } from './reviewWriteGate.mjs'
import { finalizeTurn, promotionMemoryGateConfig, waitForPromotionMemoryHeadroom } from './promotionMemoryGate.mjs'
import { inspectPromotionReservation } from './reviewCompatibilityScheduling.mjs'
import { SERVER_YIELDING } from '../deployYield.mjs'
import {
  renderReviewFixedEdition,
  reviewPaginationMetadata,
  reviewPrintHtml,
} from './reviewPagination.mjs'

function safeEqual(left, right) {
  const leftBytes = Buffer.from(String(left || ''))
  const rightBytes = Buffer.from(String(right || ''))
  return leftBytes.length === rightBytes.length && timingSafeEqual(leftBytes, rightBytes)
}

function bearerToken(request) {
  const match = /^Bearer\s+(.+)$/i.exec(String(request.headers.authorization || ''))
  return match?.[1] || ''
}

function sendError(response, context, error) {
  const font = paperFontUnavailableResponse(error)
  if (font) return context.sendJson(response, font.status, font.body)
  // BUB-323 B2: 只接管没有自带 status 的错误（导卷审核自己的 reviewError 照旧）。
  if (!error?.status) {
    const transient = transientErrorResponse(error, { lane: 'import-review' })
    if (transient) return context.sendJson(response, transient.status, transient.body)
  }
  context.sendJson(response, Number(error?.status || 500), {
    error: error instanceof Error ? error.message : String(error),
    code: error?.code || 'IMPORT_REVIEW_FAILED',
    ...(error?.details ? { details: error.details } : {}),
    ...(error?.reasonCode ? { reasonCode: error.reasonCode } : {}),
    ...(error?.compatibility ? { compatibility: error.compatibility } : {}),
    ...(error?.metrics ? { metrics: error.metrics } : {}),
    ...(error?.operationId ? { operationId: error.operationId } : {}),
    ...(error?.retryable !== undefined ? { retryable: error.retryable } : {}),
  })
}

const ownerPublicationErrors = new Map([
  ['PUBLICATION_MANIFEST_MISSING', '找不到该版本的发布清单。请联系维护者核对本版发布文件及格式支持。'],
  ['PUBLICATION_SOURCE_ASSET_MISSING', '找不到该版本的源文件。请联系维护者核对发布文件。'],
  ['PUBLICATION_LATEST_REF_MISSING', '当前版本缺少生效记录。请刷新状态，若仍出现请联系维护者核对。'],
  ['PUBLICATION_VERSION_REF_MISMATCH', '题库版本与生效记录不一致。请刷新状态，若仍出现请联系维护者核对。'],
  ['CANONICAL_PUBLICATION_DIGEST_INVALID', '发布清单的内容摘要校验失败。请联系维护者核对该版本的发布文件。'],
  ['CANONICAL_PUBLICATION_AUTHORITY_INVALID', '无法校验该版本的发布格式。请联系维护者核对格式支持。'],
  ['CANONICAL_PUBLICATION_SCHEMA_INVALID', '发布清单未通过格式校验。请联系维护者核对该版本的发布文件。'],
  ['IMPORT_REVIEW_PROMOTION_STALE', '发布涉及的版本已变化。请刷新状态并核对当前版本。'],
  ['IMPORT_REVIEW_PROMOTION_VISIBILITY_CONFLICT', '本次发布范围与原发布记录冲突。请刷新状态并核对当前发布范围。'],
  ['IMPORT_REVIEW_PROMOTION_BUSY', '发布服务正忙，请稍后刷新状态。'],
  ['IMPORT_REVIEW_PROMOTION_MEMORY_BUSY', '服务器内存紧张，这次没有发布。请过几分钟再试。'],
  ['SERVER_YIELDING', '网站正在更新，这次没有发布。请过几分钟再试。'],
  ['IMPORT_REVIEW_PROMOTION_WITHDRAWN', '这一版已撤回。请让 Agent 返修后软发布新版，再转正。'],
  ['IMPORT_REVIEW_PUBLICATION_CONTENT_REJECTED', '发布内容与已审核内容不一致。请联系维护者核对原审核记录。'],
  ['IMPORT_REVIEW_APPROVAL_IDENTITY_MISMATCH', '发布内容未能匹配原审核记录。请刷新状态并联系维护者核对。'],
  ['IMPORT_REVIEW_SEALED_PUBLICATION_INVALID', '原审核内容未通过发布校验。请联系维护者核对原审核记录。'],
])

function ownerPublicationErrorCode(code) {
  return typeof code === 'string' && /^[A-Z][A-Z0-9_]{0,159}$/.test(code) ? code : 'IMPORT_REVIEW_FAILED'
}

function ownerPublicationFailure(code) {
  code = ownerPublicationErrorCode(code)
  return ownerPublicationErrors.get(code)
    || `发布失败。请保留原发布记录，并将错误编号 ${code} 提供给维护者核实。`
}

// BUB-476/477: every Review route collects phases, so slow parts show in the request log.
function route(handler) {
  return (input) => withServerTiming(input.response, async () => {
    try {
      await handler(input)
    } catch (error) {
      sendError(input.response, input.context, error)
    }
  })
}

export function isHumanReviewOwner(context) {
  return context.session?.role === 'owner' && context.session?.accountKind !== 'import_agent'
}

export async function readReviewProductInventory(store, revisionId) {
  const { revision, bytes } = await store.readVerifiedFile(revisionId, PRODUCT_MANIFEST)
  if (revision.reviewKind !== 'candidate') {
    throw reviewError('IMPORT_REVIEW_CANDIDATE_REQUIRED', 'A finalized Candidate is required', 409)
  }
  const manifest = JSON.parse(bytes)
  const expectedFiles = manifestProductFiles(manifest)
  if (manifest.paperId !== revision.manifest.paperId || manifest.files?.length !== expectedFiles.length) {
    throw reviewError('FROZEN_PRODUCTS_INVALID', 'Frozen product inventory differs from its revision', 409)
  }
  for (const [index, expected] of expectedFiles.entries()) {
    const { file, close } = await store.openVerifiedFile(revisionId, expected.path)
    await close()
    const product = manifest.files[index]
    if (product.path !== expected.path || product.sha256 !== file.sha256 || product.byteLength !== file.byteLength) {
      throw reviewError('IMPORT_REVIEW_FILE_DIGEST_MISMATCH', 'Frozen product differs from its revision', 409)
    }
  }
  return { paperId: manifest.paperId, revisionId, ...frozenProductInventory(expectedFiles), ...pdfBehindInventory(manifest) }
}

function requireOwner(response, context) {
  if (isHumanReviewOwner(context)) {
    return true
  }
  context.sendJson(response, 403, { error: 'forbidden' })
  return false
}

function ownerCurrentPublications(store, openDatabase, paperId = null) {
  let db
  try {
    db = openDatabase?.({ readOnly: true })
    if (!db) return {}
    const rows = db.prepare(`SELECT *
      FROM canonical_paper_publications WHERE is_current=1 AND (? IS NULL OR paper_id=?)`)
      .all(paperId, paperId)
    const counts = new Map()
    for (const row of rows) counts.set(row.paper_id, (counts.get(row.paper_id) || 0) + 1)
    const currents = rows.filter(row => counts.get(row.paper_id) === 1).map(row => ({
      paperId: row.paper_id, versionName: row.version_name, sourceAssetVersion: row.source_asset_version,
      publicationDigest: row.publication_digest, visibility: Object.hasOwn(row, 'visibility') ? row.visibility : 'public',
    }))
    db.close()
    db = null
    return { counts, receipts: store.currentPublicationReceipts(currents) }
  } catch {
    return {}
  } finally { db?.close() }
}

// Spec docs/cuts/agent-soft-publish S7 (Owner 2026-12-07): the newest earlier public
// version a public paper can roll back to, or null. One paper, one read.
export function ownerRollbackTarget(openDatabase, paperId, current) {
  if (current?.visibility !== 'public' || !/^v[1-9]\d*$/u.test(current.versionName || '')) return null
  let db
  try {
    db = openDatabase?.({ readOnly: true })
    if (!db) return null
    const currentNumber = Number(current.versionName.slice(1))
    const rows = db.prepare(`SELECT * FROM canonical_paper_publications WHERE paper_id = ? AND is_current = 0`).all(paperId)
    const earlier = rows
      .filter(row => (Object.hasOwn(row, 'visibility') ? row.visibility : 'public') === 'public')
      .map(row => ({ versionName: row.version_name, number: Number(String(row.version_name).slice(1)), createdAt: row.created_at }))
      .filter(row => /^v[1-9]\d*$/u.test(row.versionName) && row.number < currentNumber)
      .sort((a, b) => b.number - a.number)[0]
    return earlier ? { versionName: earlier.versionName, createdAt: earlier.createdAt } : null
  } catch {
    return null // No button is safer than a wrong one; the rollback itself rechecks everything.
  } finally { db?.close() }
}

function requireReviewer(response, context) {
  if (
    context.session?.role === 'owner'
    || context.session?.accountKind === 'import_agent'
  ) return true
  context.sendJson(response, 403, { error: 'forbidden' })
  return false
}

function agentIdentity(request, context, agentToken) {
  if (context.session?.accountKind === 'import_agent') {
    return context.session.username
  }
  if (agentToken && safeEqual(bearerToken(request), agentToken)) return 'import-agent-token'
  return null
}

function shippingIdentity(request, shipToken) {
  if (shipToken && safeEqual(bearerToken(request), shipToken)) {
    return 'ship-authorizer-token'
  }
  return null
}

function sendHtml(response, html) {
  response.writeHead(200, {
    'cache-control': 'no-store',
    'content-type': 'text/html; charset=utf-8',
  })
  response.end(html)
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (character) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[character])
}

function renderListeningEdit(edit) {
  const heading = `${escapeHtml(edit.segmentId)} · ${edit.startSeconds.toFixed(2)}–${edit.endSeconds.toFixed(2)} 秒`
  const reason = escapeHtml(edit.reason)
  if (edit.scope === 'speaker') {
    return `<li><strong>${heading} · 说话人更正</strong><dl>
<dt>更正前</dt><dd><pre class="transcript">${escapeHtml(edit.before)}</pre></dd>
<dt>更正后</dt><dd><pre class="transcript">${escapeHtml(edit.after)}</pre></dd>
<dt>证据路径</dt><dd><code>${escapeHtml(edit.evidence.path)}</code></dd>
<dt>SHA-256</dt><dd><code>${escapeHtml(edit.evidence.sha256)}</code></dd>
</dl><p>${reason}</p></li>`
  }
  return `<li><strong>${heading}</strong><p>${escapeHtml(edit.before || '（缺文）')} → ${escapeHtml(edit.after || '（删除）')}</p><p>${reason}</p><ul>${Object.entries(edit.evidence).map(([engine, words]) =>
    `<li>${escapeHtml(engine)}：${escapeHtml(words)}</li>`).join('')}</ul></li>`
}

function requireSameOrigin(request, response, context, trustedPublicOrigin, csrf = 'scoped-publication') {
  const origin = String(request.headers.origin || '')
  const host = String(request.headers.host || '')
  const trusted = trustedPublicOrigin ? new URL(trustedPublicOrigin).origin : ''
  if (request.headers['x-eqb-csrf'] === csrf
    && origin && ((host && [`https://${host}`, `http://${host}`].includes(origin)) || origin === trusted)) return true
  context.sendJson(response, 403, { error: 'same_origin_required' })
  return false
}

// Hashes like a blob store but keeps nothing (upgrade-pack dry runs).
function dryRunBlobStore() {
  return { identity: 'dry-run', async put(bytes) {
    return { sha256: `sha256:${createHash('sha256').update(bytes).digest('hex')}`, byteLength: bytes.length }
  } }
}

function sendBinary(
  response,
  body,
  contentType,
  fileName,
  disposition = 'inline',
  headers = {},
) {
  response.writeHead(200, {
    'cache-control': 'no-store',
    'content-disposition': `${disposition}; filename*=UTF-8''${encodeURIComponent(fileName)}`,
    'content-type': contentType,
    ...headers,
  })
  response.end(body)
}

/** sendBinary for a readable: same headers; a failure after them cuts the response. */
async function sendBinaryStream(response, open, contentType, fileName) {
  response.writeHead(200, {
    'cache-control': 'no-store',
    'content-disposition': `inline; filename*=UTF-8''${encodeURIComponent(fileName)}`,
    'content-type': contentType,
  })
  // Opened after the headers: a header that cannot be written leaves the file to its owner.
  await pipeline(open(), response).catch(() => response.destroy())
}

function reviewError(code, message, status) {
  const error = new Error(message)
  error.code = code
  error.status = status
  return error
}

function candidateProjectionForRevision(store, revisionId) {
  return assertCandidateProjection(store.projectionForRevision(revisionId))
}

// Worker results may deserialize as plain Uint8Array; String() of that is not text.
const asBuffer = bytes => Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)

// Off-event-loop projection use (2026-12-07 incident): the store builds the
// projection in a worker and returns only what the task needs.
// Stores without revisionTask (route-level test doubles) run the same task in-process.
async function storeRevisionTask(store, revisionId, task) {
  if (typeof store.revisionTask === 'function') return store.revisionTask(revisionId, task)
  const { revision, projection: full } = store.projectionForRevision(revisionId)
  const directory = ['sourceVisual', 'ocrPage'].includes(task.kind)
    ? store.revisionDirectory?.(revision?.id ?? revisionId) : undefined
  const { result, error } = runRevisionTask(full, task, directory)
  return { revision, projection: result, taskError: error ? Object.assign(new Error(error.message), error) : null }
}

async function revisionTaskResult(store, revisionId, task, { candidate = true } = {}) {
  const result = await storeRevisionTask(store, revisionId, task)
  if (candidate) assertCandidateProjection(result)
  if (result.taskError) throw result.taskError
  return result
}

function assertCandidateProjection(result) {
  if (result.revision?.reviewKind === 'ocr' || result.projection.reviewKind === 'ocr') {
    throw reviewError(
      'IMPORT_REVIEW_CANDIDATE_REQUIRED',
      'OCR review has no Candidate Screen, Print, or PDF surface',
      409,
    )
  }
  return result
}

async function frozenProductForRevision(store, revisionId, edition) {
  frozenProductLabel(edition)
  const { revision, bytes: manifestBytes } = await store.readVerifiedFile(revisionId, PRODUCT_MANIFEST)
  if (revision.reviewKind !== 'candidate') {
    throw reviewError('IMPORT_REVIEW_CANDIDATE_REQUIRED', 'A finalized Candidate is required', 409)
  }
  const manifest = JSON.parse(manifestBytes)
  const relativePath = `products/${edition}.pdf`
  const { file, bytes } = await store.readVerifiedFile(revisionId, relativePath)
  const expected = manifest.files.find(file => file.path === relativePath)
  if (expected?.sha256 !== file.sha256 || expected?.byteLength !== file.byteLength) {
    throw reviewError('IMPORT_REVIEW_FILE_DIGEST_MISMATCH', 'Frozen product differs from its revision', 409)
  }
  return { revision,
    sourceReferencesDigest: revision.manifest.files.find(file => file.path === SOURCE_REFERENCES_FILE)?.sha256 || '',
    rendered: frozenProductResult({
    manifest, bytes: { [relativePath]: bytes },
  }, edition) }
}

function paragraphText(block) {
  if (!block || typeof block !== 'object') return ''
  if (block.kind === 'paragraph') {
    return (block.content || [])
      .filter((item) => item?.kind === 'text')
      .map((item) => item.text || '')
      .join('')
  }
  if (block.kind === 'framed_columns') {
    return (block.columns || [])
      .flatMap((column) => column.blocks || [])
      .map(paragraphText)
      .filter(Boolean)
      .join('\n')
  }
  return ''
}

function needsPublicPaperProjection(detail) {
  return !(
    !detail.latestRevisionId
    || detail.latest?.state === 'uploading'
    || detail.latest?.reviewKind === 'ocr'
    || detail.rendererStale
  )
}

export function publicPaperReviewDetail(store, paperId) {
  const detail = store.paperDetail(paperId)
  if (!needsPublicPaperProjection(detail)) return detail
  const { projection } = candidateProjectionForRevision(store, detail.latestRevisionId)
  return withPublicPaperSummaries(detail, projection)
}

// Route version: the projection is built in a worker and only the detail view
// returns to the event loop (2026-12-07 incident, see reviewDetailView.mjs).
export async function publicPaperReviewDetailAsync(store, paperId) {
  const detail = await store.paperDetailAsync(paperId)
  if (!needsPublicPaperProjection(detail)) return detail
  const { projection } = assertCandidateProjection(await store.detailViewForRevision(detail.latestRevisionId))
  return withPublicPaperSummaries(detail, projection)
}

function withPublicPaperSummaries(detail, projection) {
  if (projection.importProfile !== 'public-paper-v1') return detail

  const sourceParagraphs = new Map()
  for (const group of projection.materialization?.groups || []) {
    const visit = (blocks = []) => {
      for (const block of blocks) {
        if (block?.kind === 'framed_columns') {
          for (const column of block.columns || []) visit(column.blocks)
        } else if (block?.kind === 'paragraph') {
          sourceParagraphs.set(`${group.groupId}\0${block.blockId}`, paragraphText(block))
        }
      }
    }
    visit(group.blocks)
  }

  return {
    ...detail,
    importProfile: projection.importProfile,
    paragraphSummariesDigest: projection.paragraphSummariesDigest,
    publicSearchMetadata: projection.publicSearchMetadata,
    publicSearchMetadataBytes: projection.publicSearchMetadataBytes,
    publicSearchMetadataDigest: projection.publicSearchMetadataDigest,
    paragraphSummaryBinding: {
      sourceDigest: projection.sourceDigest,
      candidateDigest: projection.candidateDigest,
    },
    paragraphSummaries: {
      ...projection.paragraphSummaries,
      groups: (projection.paragraphSummaries?.groups || []).map((group) => ({
        ...group,
        paragraphs: group.paragraphs.map((paragraph) => ({
          ...paragraph,
          sourceText: sourceParagraphs.get(`${group.groupId}\0${paragraph.paragraphId}`) || '',
        })),
      })),
    },
  }
}

export function createImportReviewRoutes({
  getStore,
  openDatabase = null,
  searchSidecars = null,
  getBlobStore = null,
  agentToken,
  shipToken,
  buildPrintHtml,
  promotionService = null,
  scopedPublicationEnabled = false,
  trustedPublicOrigin = '',
  upgradePackMemoryGate = null,
  renderUpgradePackPdf = renderPaginatedPaper,
  getPdfFollow = () => null,
}) {
  if (agentToken && shipToken && agentToken === shipToken) {
    throw new Error('Import Review Agent and shipping tokens must be different')
  }
  const store = new Proxy({}, {
    get(_target, property) {
      const current = getStore()
      const value = current[property]
      return typeof value === 'function' ? value.bind(current) : value
    },
  })
  const routes = []
  // Print HTML is built in the projection worker with the production renderer.
  // An injected renderer (tests) builds in-process from PRINT_PARTS, as before.
  const workerPrintHtml = buildPrintHtml === defaultBuildPrintHtml
  async function printProjection(revisionId) {
    return (await revisionTaskResult(store, revisionId,
      { kind: 'parts', keys: workerPrintHtml ? FIXED_EDITION_PARTS : PRINT_PARTS })).projection
  }
  // String or UTF-8 bytes of the same HTML.
  async function printHtml(revisionId, projection, version, includeListening = true) {
    if (!workerPrintHtml) return reviewPrintHtml(projection, version, buildPrintHtml, { includeListening })
    return asBuffer((await revisionTaskResult(store, revisionId, { kind: 'printHtml', version, includeListening })).projection.printHtml)
  }
  const fixedEdition = (revisionId, projection, edition) => renderReviewFixedEdition(projection, edition, buildPrintHtml,
    undefined, { studentHtml: async includeListening => String(await printHtml(revisionId, projection, 'student', includeListening)) })

  async function correctionSummary(paperId, revisionId) {
    const detail = store.paperDetail(paperId, { includeProjection: false })
    const revisions = detail.revisions.filter(revision => revision.reviewKind === 'candidate' && revision.finalizedAt)
    const current = revisions.find(revision => revision.id === revisionId)
    if (!current) throw reviewError('IMPORT_REVIEW_NOT_FOUND', 'Finalized revision not found', 404)
    const previous = revisions.find(revision => revision.revisionNumber < current.revisionNumber)
    // BUB-378 prunes superseded revisions' files. An older revision whose files
    // are gone counts as declaring nothing: the live publish report below still
    // carries what was published. A pruned current revision still answers 410.
    const olderFile = (revision, relativePath) => {
      if (!revision?.manifest.files.some(file => file.path === relativePath)) return null
      try {
        return JSON.parse(readFileSync(store.verifiedFileForRead(revision.id, relativePath).filePath, 'utf8'))
      } catch (error) {
        if (revision.id !== revisionId && error?.code === 'IMPORT_REVIEW_REVISION_PRUNED') return null
        throw error
      }
    }
    const read = revision => olderFile(revision, ANSWER_CORRECTIONS_FILE)
    const before = new Map((read(previous)?.corrections || []).map(entry => [entry.questionId, entry]))
    if (openDatabase && revisions.some(revision => revision.revisionNumber < current.revisionNumber
      && revision.manifest.files.some(file => file.path === ANSWER_CORRECTIONS_FILE))) {
      const db = openDatabase({ readOnly: true })
      try {
        const tables = db.prepare(`SELECT COUNT(*) AS count FROM sqlite_schema
          WHERE type = 'table' AND name IN ('paper_import_runs', 'canonical_paper_publications')`).get()
        const live = tables.count === 2 ? db.prepare(`SELECT runs.publish_report_json FROM paper_import_runs runs
          JOIN canonical_paper_publications live ON live.paper_id = runs.paper_id AND live.source_asset_version = runs.asset_version
          WHERE runs.paper_id = ? AND runs.status = 'published' AND live.is_current = 1`).get(paperId) : null
        const committed = live && JSON.parse(live.publish_report_json).answerCorrections
        if (committed?.revisionId !== revisionId) {
          for (const entry of committed?.declaration.corrections || []) before.set(entry.questionId, entry)
        }
      } finally { db.close() }
    }
    const declaration = read(current)
    for (const entry of declaration?.corrections || []) before.delete(entry.questionId)
    const currentAnswers = before.size
      ? (await store.productPreviewForRevisionAsync(revisionId)).preview.paperAsset.answerKey.answers
      : undefined
    const edits = revision => olderFile(revision, SPELLING_REVIEW_FILE)?.listeningEdits ?? []
    const currentEdits = edits(current)
    const baseline = revisions.find(revision => revision.id === current.manifest.expectedBaseRevisionId) ?? previous
    const editKey = ({ segmentId, start, before, after }) => digestJson({ segmentId, start, before, after })
    const baseEdits = new Set(currentEdits.length ? edits(baseline).map(editKey) : [])
    return {
      corrections: answerCorrectionChanges(declaration, { corrections: [...before.values()] }, currentAnswers),
      listeningEdits: currentEdits.filter(edit => !baseEdits.has(editKey(edit))),
    }
  }

  routes.push(defineRoute('POST', /^\/api\/import-agent-reviews\/papers\/([^/]+)\/publication-requests$/, route(async ({ request, response, context, match }) => {
    if (!scopedPublicationEnabled) throw reviewError('IMPORT_REVIEW_SCOPED_PUBLICATION_DISABLED', 'Scoped publication is disabled', 404)
    const actor = agentIdentity(request, context, agentToken)
    if (!actor) { context.sendJson(response, 401, { error: 'agent_auth_required' }); return }
    const input = await context.readJsonBody(request, { maxBytes: 4_096 })
    context.sendJson(response, 201, { request: await store.registerPublicationRequestAsync(
      decodeURIComponent(match[1]), input, actor,
    ) })
  })))

  routes.push(defineRoute('GET', /^\/api\/import-agent-reviews\/publication-requests\/([^/]+)$/, route(({ request, response, context, match }) => {
    if (!scopedPublicationEnabled) throw reviewError('IMPORT_REVIEW_SCOPED_PUBLICATION_DISABLED', 'Scoped publication is disabled', 404)
    const actor = agentIdentity(request, context, agentToken)
    if (!actor) { context.sendJson(response, 401, { error: 'agent_auth_required' }); return }
    context.sendJson(response, 200, { request: store.publicationRequest(match[1], actor) })
  })))

  routes.push(defineRoute('POST', /^\/api\/import-agent-reviews\/papers\/([^/]+)\/publication-requests\/([^/]+)\/redeem$/, route(async ({ request, response, context, match }) => {
    if (!scopedPublicationEnabled) throw reviewError('IMPORT_REVIEW_SCOPED_PUBLICATION_DISABLED', 'Scoped publication is disabled', 404)
    const actor = agentIdentity(request, context, agentToken)
    if (!actor) { context.sendJson(response, 401, { error: 'agent_auth_required' }); return }
    if (!promotionService?.promoteScoped) throw reviewError('IMPORT_REVIEW_PROMOTION_UNAVAILABLE', 'Single-paper promotion service is unavailable', 503)
    const input = await context.readJsonBody(request, { maxBytes: 1_024 })
    if (!/^[A-Za-z0-9_-]{43}$/.test(String(input?.requestSecret || ''))) {
      throw reviewError('IMPORT_REVIEW_PUBLICATION_SECRET_INVALID', 'Publication capability is invalid', 400)
    }
    const result = await promotionService.promoteScoped(
      decodeURIComponent(match[1]), match[2], sha256(String(input?.requestSecret || '')), actor,
    )
    context.sendJson(response, result.status === 'published' ? 201 : 200, result)
  }), { longJob: 'publication' }))

  routes.push(defineRoute('GET', /^\/api\/import-reviews\/publication-requests\/([^/]+)\/confirmation$/, route(async ({ response, context, match }) => {
    if (!scopedPublicationEnabled) throw reviewError('IMPORT_REVIEW_SCOPED_PUBLICATION_DISABLED', 'Scoped publication is disabled', 404)
    if (!requireOwner(response, context)) return
    const subject = store.publicationRequest(match[1])
    const { corrections, listeningEdits } = await correctionSummary(subject.paperId, subject.revisionId)
    // Read again: the summary may take a moment and the request can change state meanwhile.
    const request = store.publicationRequest(match[1])
    const hasAnalyses = Boolean(request.analysisDigest)
    const expired = Date.parse(request.expiresAt) <= Date.now()
    const disabled = expired || request.state !== 'pending'
    const preview = `/?view=paper-browse&paperId=${encodeURIComponent(request.paperId)}&reviewRevision=${encodeURIComponent(request.revisionId)}`
    sendHtml(response, `<!doctype html><html lang="zh-CN"><head>
<meta name="viewport" content="width=device-width,initial-scale=1"><title>确认试卷与发布</title>
<style>:root{color-scheme:light}*{box-sizing:border-box}body{margin:0;background:#F3F6F0;color:#191D18;font:14px/1.55 Inter,'PingFang SC',system-ui,sans-serif}.page{max-width:680px;margin:0 auto;padding:64px 24px 80px}.eyebrow{font-size:12px;color:#60665C}.sheet{margin-top:16px;padding:32px;background:#FAFCF8;border:1px solid #D5DACF;border-radius:12px}h1{font-size:24px;line-height:1.25;margin:8px 0}a{color:#191D18;text-underline-offset:3px}.steps{display:grid;gap:24px;margin-top:32px}.step{padding-top:24px;border-top:1px solid #E3E8DF}.step h2{font-size:16px;margin:0 0 8px}.muted{color:#60665C}button{font:inherit;font-weight:600;padding:9px 16px;border:1px solid #191D18;border-radius:8px;background:#191D18;color:#FAFCF8}button:disabled{border-color:#D5DACF;background:#E5EAE1;color:#60665C}details{margin-top:28px;color:#60665C}code{font-size:12px;overflow-wrap:anywhere}.state{margin-top:20px}#revoke{background:transparent;color:#60665C;border-color:#D5DACF}@media(max-width:560px){.page{padding:24px 16px}.sheet{padding:24px 20px}}</style>
<style>.transcript{font:inherit;white-space:pre-wrap;overflow-wrap:anywhere}</style>
</head><body><main class="page"><div class="eyebrow">单卷确认</div><section class="sheet">
<h1>${escapeHtml(request.paperName || request.paperId)}</h1>
<p>R${escapeHtml(request.revisionNumber || request.revisionId)} · <a href="${escapeHtml(preview)}" target="_blank" rel="noopener">查看这个精确预览</a></p>
<p class="muted">查看不会写入。审阅认可与发布委托是两项独立确认。</p>
${corrections.length ? `<section class="step"><h2>答案更正</h2><ul>${corrections.map(change =>
  `<li><strong>${change.withdrawn ? '撤销更正 · ' : ''}${escapeHtml(change.label)}：${escapeHtml(change.from)} → ${escapeHtml(change.to)}</strong><p>${escapeHtml(change.reason)}</p></li>`).join('')}</ul></section>` : ''}
${listeningEdits.length ? `<section class="step"><h2>听力原文更正</h2><p>请核对涉及这些句子的译文和讲解。</p><ul>${listeningEdits.map(renderListeningEdit).join('')}</ul></section>` : ''}
${hasAnalyses ? `<p><a href="${escapeHtml(preview)}&amp;lecture=1" target="_blank" rel="noopener">查看这版讲评</a>。认可时一并将讲评选为精选官方参考。</p>` : ''}
<div class="steps"><section class="step"><h2>1. ${hasAnalyses ? '认可版式与讲评' : '认可版式'}</h2><p>确认网页预览与 PDF 中的这一版布局${hasAnalyses ? '，并已审阅附带讲评' : ''}。</p>
<button id="approve" ${request.approvalId || disabled ? 'disabled' : ''}>${hasAnalyses ? '认可版式与讲评' : '认可这个版式'}</button></section>
<section class="step"><h2>2. 委托发布</h2><p>另行允许导题 Agent 仅发布上面这一份精确版本。</p>
<button id="grant" ${!request.approvalId || disabled ? 'disabled' : ''}>授予这一次发布权限</button></section></div>
<p class="state" id="result" role="status">${request.state === 'consumed' ? `权限已使用。发布状态：${escapeHtml(request.promotion?.state || '待核实')}。` : request.state === 'revoked' ? '权限已撤销。' : expired ? '请求已过期，不能再确认。' : request.state === 'granted' ? '发布权限已授予，等待 Agent 兑换。' : request.approvalId ? '版式已认可，等待单独的发布委托。' : '等待确认。'}</p>
<button id="revoke" ${['pending', 'granted'].includes(request.state) ? '' : 'disabled hidden'}>撤销这次请求</button>
<details><summary>技术绑定</summary><p><code>${escapeHtml(request.paperId)} · ${escapeHtml(request.revisionId)} · ${escapeHtml(request.bundleDigest)} · ${escapeHtml(request.rendererBuildId)}</code></p></details>
</section></main><script>
const result=document.querySelector('#result');
async function act(kind){
  document.querySelectorAll('button').forEach(b=>b.disabled=true);
  try{
    const r=await fetch('/api/import-reviews/publication-requests/${encodeURIComponent(request.requestId)}/'+kind,{method:'POST',headers:{'content-type':'application/json','x-eqb-csrf':'scoped-publication'},body:'{}'});
    const v=await r.json();if(!r.ok)throw new Error(v.error||'确认失败');
    window.location.reload();
  }catch(e){result.textContent=e.message+'。请刷新页面核实状态，不要重复提交。'}
}
for(const kind of ['approve','grant','revoke'])document.querySelector('#'+kind).onclick=()=>act(kind);
</script></body></html>`)
  })))

  routes.push(defineRoute('POST', /^\/api\/import-reviews\/publication-requests\/([^/]+)\/approve$/, route(async ({ request, response, context, match }) => {
    if (!scopedPublicationEnabled) throw reviewError('IMPORT_REVIEW_SCOPED_PUBLICATION_DISABLED', 'Scoped publication is disabled', 404)
    if (!requireOwner(response, context) || !requireSameOrigin(request, response, context, trustedPublicOrigin)) return
    const pending = store.publicationRequest(match[1])
    const approval = await store.approveRevisionAsync(pending.paperId, pending.revisionId,
      { bundleDigest: pending.bundleDigest, approvalScope: pending.analysisDigest ? 'layout_and_analysis' : 'layout_only' },
      context.session.username, pending.requestId)
    context.sendJson(response, 200, { approval, compatibility: store.compatibilityForRevision(pending.revisionId) })
  })))

  routes.push(defineRoute('POST', /^\/api\/import-reviews\/publication-requests\/([^/]+)\/grant$/, route(async ({ request, response, context, match }) => {
    if (!scopedPublicationEnabled) throw reviewError('IMPORT_REVIEW_SCOPED_PUBLICATION_DISABLED', 'Scoped publication is disabled', 404)
    if (!requireOwner(response, context) || !requireSameOrigin(request, response, context, trustedPublicOrigin)) return
    context.sendJson(response, 200, { request: await store.grantPublicationRequestAsync(match[1], context.session.username) })
  })))

  routes.push(defineRoute('POST', /^\/api\/import-reviews\/publication-requests\/([^/]+)\/revoke$/, route(async ({ request, response, context, match }) => {
    if (!scopedPublicationEnabled) throw reviewError('IMPORT_REVIEW_SCOPED_PUBLICATION_DISABLED', 'Scoped publication is disabled', 404)
    if (!requireOwner(response, context) || !requireSameOrigin(request, response, context, trustedPublicOrigin)) return
    context.sendJson(response, 200, { request: await whenReviewWritable(() => store.revokePublicationRequest(match[1], context.session.username)) })
  })))

  routes.push(defineRoute('GET', /^\/api\/import-agent-reviews$/, route(async ({
    request,
    response,
    context,
  }) => {
    if (!agentIdentity(request, context, agentToken)) {
      context.sendJson(response, 401, { error: 'agent_auth_required' })
      return
    }
    context.sendJson(response, 200, { papers: typeof store.listPapersAsync === 'function'
      ? await store.listPapersAsync() : store.listPapers() })
  })))

  routes.push(defineRoute('GET', /^\/api\/import-agent-reviews\/papers\/([^/]+)$/, route(async ({
    request,
    response,
    context,
    match,
  }) => {
    if (!agentIdentity(request, context, agentToken)) {
      context.sendJson(response, 401, { error: 'agent_auth_required' })
      return
    }
    const paperId = decodeURIComponent(match[1])
    const status = await store.agentPaperStatusAsync(paperId)
    if (openDatabase && status.latest?.state === 'approved' && status.unresolvedCount > 0) {
      const db = openDatabase({ readOnly: true })
      try {
        const current = getCurrentCanonicalPublication(db, paperId)
        if (current?.visibility === 'public') {
          try { status.currentPublishedReview = store.publishedReview(paperId, current) }
          catch (error) { if (error.code !== 'IMPORT_REVIEW_NOT_FOUND') throw error }
        }
      } finally { db.close() }
    }
    context.sendJson(response, 200, status)
  })))

  routes.push(defineRoute('GET', /^\/api\/import-agent-reviews\/revisions\/([^/]+)\/search-sidecar-input$/, route(({ request, response, context, match }) => {
    if (!agentIdentity(request, context, agentToken)) {
      context.sendJson(response, 401, { error: 'agent_auth_required' }); return
    }
    const input = sealedSearchSidecarGenerationInput(store, decodeURIComponent(match[1]))
    context.sendJson(response, 200, input)
  })))

  routes.push(defineRoute('GET', /^\/api\/import-agent-reviews\/revisions\/([^/]+)\/search-sidecar$/, route(({ request, response, context, match }) => {
    if (!agentIdentity(request, context, agentToken)) {
      context.sendJson(response, 401, { error: 'agent_auth_required' }); return
    }
    const sidecar = searchSidecars.get(sealedSearchSidecarGenerationInput(store, decodeURIComponent(match[1])))
    context.sendJson(response, sidecar ? 200 : 404, sidecar || { error: 'search_sidecar_not_found' })
  })))

  routes.push(defineRoute('PUT', /^\/api\/import-agent-reviews\/revisions\/([^/]+)\/search-sidecar$/, route(async ({ request, response, context, match }) => {
    if (!agentIdentity(request, context, agentToken)) {
      context.sendJson(response, 401, { error: 'agent_auth_required' }); return
    }
    const input = sealedSearchSidecarGenerationInput(store, decodeURIComponent(match[1]))
    const body = await context.readJsonBody(request)
    if (['paperId', 'sourceDigest', 'candidateDigest'].some(key => body?.[key] !== input[key])) {
      throw reviewError('SEARCH_SIDECAR_BINDING_MISMATCH', 'Sidecar binding differs from the revision', 409)
    }
    context.sendJson(response, 200, searchSidecars.upsert(input, { groups: body.groups, segments: body.segments }))
  })))

  for (const method of ['GET', 'POST']) {
    routes.push(defineRoute(method, /^\/api\/import-agent-reviews\/papers\/([^/]+)\/rollbacks\/([a-f0-9-]{36})$/, route(async ({
      request, response, context, match,
    }) => {
      if (!shippingIdentity(request, shipToken)) {
        context.sendJson(response, 401, { error: 'shipping_auth_required' }); return
      }
      const paperId = decodeURIComponent(match[1]), operationId = match[2]
      const result = method === 'GET' ? promotionService.rollbackStatus(paperId, operationId)
        : promotionService.rollback(paperId, operationId, await context.readJsonBody(request, { maxBytes: 1024 }))
      context.sendJson(response, 200, result)
    }), method === 'POST' ? { longJob: 'publication' } : {}))
  }

  routes.push(defineRoute('POST', /^\/api\/import-agent-reviews\/papers\/([^/]+)\/promotions$/, route(async ({
    request,
    response,
    context,
    match,
  }) => {
    const actor = shippingIdentity(request, shipToken)
    if (!actor) {
      context.sendJson(response, 401, { error: 'shipping_auth_required' })
      return
    }
    if (!promotionService) {
      throw reviewError(
        'IMPORT_REVIEW_PROMOTION_UNAVAILABLE',
        'Single-paper promotion service is unavailable',
        503,
      )
    }
    const input = await context.readJsonBody(request, { maxBytes: 20_000 })
    if (input?.targetVisibility !== undefined && input.targetVisibility !== 'public') {
      throw reviewError('IMPORT_REVIEW_PROMOTION_VISIBILITY_FORBIDDEN', 'Shipping token only supports public publication', 403)
    }
    const result = await promotionService.promote(
      decodeURIComponent(match[1]),
      input,
      actor,
    )
    if (result.status === 'failed') {
      context.sendJson(response, 409, {
        status: result.status,
        promotion: result.promotion,
        code: result.failure.failureCode,
        error: result.failure.failureMessage,
      })
      return
    }
    context.sendJson(response, result.status === 'published' ? 201 : 200, {
      status: result.status,
      promotion: result.promotion,
      ...(result.operationId ? { operationId: result.operationId } : {}),
    })
  }), { longJob: 'publication' }))

  routes.push(defineRoute('POST', /^\/api\/import-agent-reviews\/papers\/([^/]+)\/shipping-guards$/, route(async ({
    request,
    response,
    context,
    match,
  }) => {
    const actor = shippingIdentity(request, shipToken)
    if (!actor) {
      context.sendJson(response, 401, { error: 'shipping_auth_required' })
      return
    }
    const input = await context.readJsonBody(request, { maxBytes: 20_000 })
    context.sendJson(response, 201, { guard: await store.acquireShippingGuardAsync(
      decodeURIComponent(match[1]),
      input,
      actor,
    ) })
  })))

  routes.push(defineRoute('DELETE', /^\/api\/import-agent-reviews\/papers\/([^/]+)\/shipping-guards\/([^/]+)$/, route(async ({
    request,
    response,
    context,
    match,
  }) => {
    const actor = shippingIdentity(request, shipToken)
    if (!actor) {
      context.sendJson(response, 401, { error: 'shipping_auth_required' })
      return
    }
    context.sendJson(response, 200, await whenReviewWritable(() => store.releaseShippingGuard(
      decodeURIComponent(match[1]),
      match[2],
      actor,
    )))
  })))

  routes.push(defineRoute('PUT', /^\/api\/import-agent-reviews\/papers\/([^/]+)\/discussion-thread$/, route(async ({
    request, response, context, match,
  }) => {
    if (!agentIdentity(request, context, agentToken)) {
      context.sendJson(response, 401, { error: 'agent_auth_required' })
      return
    }
    const input = await context.readJsonBody(request, { maxBytes: 1000 })
    context.sendJson(response, 200, await whenReviewWritable(() => store.linkDiscussionThread(decodeURIComponent(match[1]), input)))
  })))

  routes.push(defineRoute('POST', /^\/api\/import-agent-reviews\/revisions$/, route(async ({
    request,
    response,
    context,
  }) => {
    const actor = agentIdentity(request, context, agentToken)
    if (!actor) {
      context.sendJson(response, 401, { error: 'agent_auth_required' })
      return
    }
    const input = await context.readJsonBody(request, { maxBytes: 2_000_000 })
    const result = await store.createRevisionUpload(input, { blobStore: getBlobStore?.(), actor })
    context.sendJson(response, 201, { ...result, filePartBytes: FILE_PART_BYTES, uploadEncodings: UPLOAD_ENCODINGS })
  })))

  for (const method of ['GET', 'POST']) {
    routes.push(defineRoute(method, /^\/api\/import-agent-reviews\/revisions\/([^/]+)\/void-upload$/, route(async ({ request, response, context, match }) => {
      const actor = context.session?.role === 'owner' ? context.session.username : agentIdentity(request, context, agentToken)
      if (!actor) { context.sendJson(response, 401, { error: 'agent_auth_required' }); return }
      if (method === 'GET') {
        const revision = store.getRevision(match[1])
        if (!revision) throw reviewError('IMPORT_REVIEW_NOT_FOUND', 'Revision not found', 404)
        const { id, paperId, revisionNumber, state, bundleDigest, finalizedAt, voidedUpload } = revision
        context.sendJson(response, 200, { id, paperId, revisionNumber, state, bundleDigest, finalizedAt, voidedUpload })
        return
      }
      const input = await context.readJsonBody(request, { maxBytes: 16_384 })
      context.sendJson(response, 200, { voidedUpload: await whenReviewWritable(() => store.voidUpload(match[1], input?.reason, actor)) })
    })))
  }

  routes.push(defineRoute('PUT', /^\/api\/import-agent-reviews\/revisions\/([^/]+)\/files$/, route(async ({
    request,
    response,
    url,
    context,
    match,
  }) => {
    if (!agentIdentity(request, context, agentToken)) {
      context.sendJson(response, 401, { error: 'agent_auth_required' })
      return
    }
    const revisionId = match[1]
    const relativePath = url.searchParams.get('path') || ''
    const timer = reviewUploadMetrics('put', { revisionId, path: relativePath },
      ['status', 'receive', 'adoption', 'installationAndMark'])
    let upload
    try {
      upload = await store.beginFileUpload(revisionId, relativePath)
      if (upload.file.uploadedAt && existsSync(upload.destination)) {
        const status = store.uploadStatus(revisionId)
        const metrics = timer.finish()
        context.sendJson(response, 200, { ...status, metrics })
        return
      }
      // BUB-738: a brief database lock can refuse the mark after the checked file was installed. The next
      // request for it finishes from that file; without this the whole file had to be sent again.
      const installed = reviewFileAtRest(upload.destination, relativePath)
      if (installed && !installed.compressed
        && await storedReviewFileDigest(installed, upload.file) === upload.file.sha256) {
        timer.phase('installationAndMark')
        const status = await whenReviewWritable(() => store.completeFileUpload(revisionId, relativePath, upload.file))
        const metrics = timer.finish()
        context.sendJson(response, 200, { ...status, metrics })
        return
      }
      const reusable = /^(audio\/|image\/|application\/(?:pdf|json)$)/.test(upload.file.mediaType)
      const blobStore = reusable ? getBlobStore?.() : null
      timer.phase('receive')
      async function validateTemporaryFile(temporary, expected) {
        if (blobStore?.adoptLocalFile) {
          timer.phase('adoption')
          await blobStore.adoptLocalFile(temporary, expected)
        }
        timer.phase('installationAndMark')
      }
      const received = request.headers['content-range'] !== undefined
        ? await receiveReviewFilePart(request, upload, { validateTemporaryFile })
        : await receiveVerifiedUpload(await decodedUploadBody(request, upload.file.byteLength, FILE_PART_BYTES), upload.destination, upload.file, { validateTemporaryFile })
      if (received.filePart) {
        context.sendJson(response, 200, { ...received, metrics: timer.finish() })
        return
      }
      const status = await whenReviewWritable(() => store.completeFileUpload(revisionId, relativePath, received))
      const metrics = timer.finish()
      context.sendJson(response, 200, { ...status, metrics })
    } catch (error) {
      timer.finish(error)
      throw error
    } finally { upload?.release() }
  })))

  routes.push(defineRoute('POST', /^\/api\/import-agent-reviews\/revisions\/([^/]+)\/finalize$/, route(async ({
    request,
    response,
    context,
    match,
  }) => {
    if (!agentIdentity(request, context, agentToken)) {
      context.sendJson(response, 401, { error: 'agent_auth_required' })
      return
    }
    const metrics = {}
    const release = await finalizeTurn({ log: ({ ev, ...fields }) => logEvent(ev, { revisionId: match[1], ...fields }) })
    try {
      const revision = await store.finalizeUploadedRevision(match[1], { metrics })
      context.sendJson(response, 200, { revision, metrics })
    } finally { release() }
  }), { longJob: 'finalize' }))

  routes.push(defineRoute('POST', /^\/api\/import-agent-reviews\/papers\/([^/]+)\/revisions\/([^/]+)\/proofread-ocr$/, route(async ({
    request, response, context, match,
  }) => {
    const actor = agentIdentity(request, context, agentToken)
    if (!actor) {
      context.sendJson(response, 401, { error: 'agent_auth_required' })
      return
    }
    const input = await context.readJsonBody(request, { maxBytes: 5_000_000 })
    const release = await finalizeTurn({ log: ({ ev, ...fields }) => logEvent(ev, { revisionId: match[2], ...fields }) })
    try {
      context.sendJson(response, 200, { receipt: await store.confirmUploadedOcrRevision(
        decodeURIComponent(match[1]), match[2], input, actor, { reviewerKind: 'import_agent' },
      ) })
    } finally { release() }
  }), { longJob: 'finalize' }))

  routes.push(defineRoute('GET', /^\/api\/import-agent-reviews\/revisions\/([^/]+)\/ocr-confirmation$/, route(({
    request,
    response,
    context,
    match,
  }) => {
    if (!agentIdentity(request, context, agentToken)) {
      context.sendJson(response, 401, { error: 'agent_auth_required' })
      return
    }
    const revision = store.getRevision(match[1])
    if (
      !revision
      || revision.reviewKind !== 'ocr'
      || !['approved', 'superseded'].includes(revision.state)
      || !revision.finalizedAt
      || revision.approval?.schemaVersion !== 'web-import-ocr-review-confirmation-v1'
    ) {
      throw reviewError(
        'IMPORT_REVIEW_OCR_CONFIRMATION_PENDING',
        'OCR confirmation is not available',
        404,
      )
    }
    context.sendJson(response, 200, {
      receipt: revision.approval,
      confirmation: revision.approval.confirmation,
    })
  })))

  routes.push(defineRoute('GET', /^\/api\/import-agent-reviews\/revisions\/([^/]+)\/media-confirmations\/([^/]+)$/, route(({
    request,
    response,
    context,
    match,
  }) => {
    if (!agentIdentity(request, context, agentToken)) {
      context.sendJson(response, 401, { error: 'agent_auth_required' })
      return
    }
    context.sendJson(response, 200, {
      receipt: store.mediaConfirmation(
        match[1],
        decodeURIComponent(match[2]),
      ),
    })
  })))

  routes.push(defineRoute('POST', /^\/api\/import-agent-reviews\/papers\/([^/]+)\/issues\/([^/]+)\/messages$/, route(async ({
    request,
    response,
    context,
    match,
  }) => {
    const actor = agentIdentity(request, context, agentToken)
    if (!actor) {
      context.sendJson(response, 401, { error: 'agent_auth_required' })
      return
    }
    const input = await context.readJsonBody(request, { maxBytes: 20_000 })
    context.sendJson(response, 200, await store.addIssueMessageAsync(
      decodeURIComponent(match[1]),
      match[2],
      input,
      actor,
      'agent',
    ))
  })))

  routes.push(defineRoute('GET', /^\/api\/import-reviews$/, route(async ({ response, context }) => {
    if (!requireOwner(response, context)) return
    // B8: built off the main thread where the store supports it (test doubles do not).
    const papers = typeof store.listPapersAsync === 'function'
      ? await store.listPapersAsync({ includeMetadata: true }) : store.listPapers({ includeMetadata: true })
    const { counts, receipts } = ownerCurrentPublications(store, openDatabase)
    for (const paper of papers) {
      if (paper.promotionState === 'failed') {
        paper.promotionFailure = ownerPublicationFailure(paper.promotionFailureCode)
        delete paper.promotionFailureCode
      }
      paper.currentPublication = receipts?.get(paper.paperId) ?? null
      if (paper.state === 'awaiting_review' && !paper.promotionState) {
        paper.hasEarlierPublication = counts?.has(paper.paperId) ?? 'unknown'
      }
    }
    context.sendJson(response, 200, { papers })
  })))

  // Spec docs/cuts/agent-soft-publish S2 (Owner 2026-12-07): a public paper keeps
  // its public version while a newer finalized Candidate waits for the Owner to
  // promote it. One paper, no projection; the paper page asks only for its own paper.
  routes.push(defineRoute('GET', /^\/api\/import-reviews\/papers\/([^/]+)\/pending-publication$/, route(({
    response, context, match,
  }) => {
    if (!requireOwner(response, context)) return
    const paperId = decodeURIComponent(match[1])
    const detail = timeServerPhase('detail', () => store.paperDetail(paperId, { includeProjection: false }))
    // An unreadable publication record must not read as "nothing pending".
    const { receipts } = timeServerPhase('receipts', () => ownerCurrentPublications(store, openDatabase, paperId))
    if (!receipts) throw reviewError('IMPORT_REVIEW_PUBLICATION_UNREADABLE', '发布记录暂时读不到，请稍后刷新。', 503)
    const current = receipts.get(paperId) ?? null
    const latest = detail.latest
    const unresolvedIssueCount = detail.issues.filter(issue => ['open', 'fixed_pending_review'].includes(issue.state)).length
    const candidate = latest?.reviewKind === 'candidate' && ['awaiting_review', 'approved'].includes(latest.state) ? latest : null
    const pending = Boolean(current?.visibility === 'public' && candidate && candidate.id !== current.revisionId)
    context.sendJson(response, 200, {
      paperId,
      currentPublication: current,
      pending,
      publishable: pending && unresolvedIssueCount === 0 && detail.compatibility?.result === 'equal',
      unresolvedIssueCount,
      rollbackTarget: ownerRollbackTarget(openDatabase, paperId, current),
      // Withdrawn to staff-only by the Owner (S7): the page says so instead of offering a promotion.
      withdrawn: current?.visibility === 'staff' && current.versionName && current.canonicalPublicationDigest
        ? store.paperWithdrawal?.(paperId, current.versionName, current.canonicalPublicationDigest) ?? null : null,
      candidate: pending ? {
        revisionId: candidate.id, revisionNumber: candidate.revisionNumber, finalizedAt: candidate.finalizedAt,
        bundleDigest: candidate.bundleDigest, rendererBuildId: candidate.rendererBuildId,
      } : null,
    })
  })))

  // Spec S7 (Owner 2026-12-07): the Owner rolls a public paper back to an earlier
  // public version from the paper page. Same rollback service as the shipping
  // token; an Owner human session and same origin instead of a token.
  for (const method of ['GET', 'POST']) {
    routes.push(defineRoute(method, /^\/api\/import-reviews\/papers\/([^/]+)\/rollbacks\/([a-f0-9-]{36})$/, route(async ({
      request, response, context, match,
    }) => {
      if (!requireOwner(response, context)
        || (method === 'POST' && !requireSameOrigin(request, response, context, trustedPublicOrigin, 'owner-review'))) return
      if (!promotionService?.rollback) throw reviewError('IMPORT_REVIEW_PROMOTION_UNAVAILABLE', '回滚服务暂不可用。', 503)
      const paperId = decodeURIComponent(match[1]), operationId = match[2]
      const result = method === 'GET' ? promotionService.rollbackStatus(paperId, operationId)
        : promotionService.rollback(paperId, operationId, await context.readJsonBody(request, { maxBytes: 1024 }))
      context.sendJson(response, 200, result)
    }), method === 'POST' ? { longJob: 'publication' } : {}))
  }

  // Spec S7 (Owner 2026-12-10): a paper with no earlier public version cannot roll
  // back; the Owner withdraws it to staff-only. Teachers get 404, the Owner still sees
  // it, and an agent repair is soft-published and promoted as usual.
  routes.push(defineRoute('POST', /^\/api\/import-reviews\/papers\/([^/]+)\/withdraw$/, route(async ({
    request, response, context, match,
  }) => {
    if (!requireOwner(response, context)
      || !requireSameOrigin(request, response, context, trustedPublicOrigin, 'owner-review')) return
    if (!promotionService?.withdraw) throw reviewError('IMPORT_REVIEW_PROMOTION_UNAVAILABLE', '撤回服务暂不可用。', 503)
    const input = await context.readJsonBody(request, { maxBytes: 1024 })
    context.sendJson(response, 200, await promotionService.withdraw(decodeURIComponent(match[1]), input, context.session.username))
  }), { longJob: 'publication' }))

  // Owner 2026-12-10: a soft-published paper that was never public (one paper imported twice)
  // is taken offline for everyone, the Owner included; a later soft publication brings it back.
  routes.push(defineRoute('POST', /^\/api\/import-reviews\/papers\/([^/]+)\/take-offline$/, route(async ({
    request, response, context, match,
  }) => {
    if (!requireOwner(response, context)
      || !requireSameOrigin(request, response, context, trustedPublicOrigin, 'owner-review')) return
    if (!promotionService?.takeOffline) throw reviewError('IMPORT_REVIEW_PROMOTION_UNAVAILABLE', '撤下服务暂不可用。', 503)
    const input = await context.readJsonBody(request, { maxBytes: 1024 })
    context.sendJson(response, 200, promotionService.takeOffline(decodeURIComponent(match[1]), input))
  }), { longJob: 'publication' }))

  routes.push(defineRoute('GET', /^\/api\/import-reviews\/papers\/([^/]+)\/review-state$/, route(({
    response, context, match,
  }) => {
    if (!requireOwner(response, context)) return
    const detail = store.paperDetail(decodeURIComponent(match[1]), { includeProjection: false })
    context.sendJson(response, 200, {
      paperId: detail.paperId, latestRevisionId: detail.latestRevisionId,
      issues: detail.issues, discussionThreadId: detail.discussionThreadId,
    })
  })))

  routes.push(defineRoute('GET', /^\/api\/import-reviews\/papers\/([^/]+)\/revisions\/([^/]+)\/answer-corrections$/, route(async ({
    response, context, match,
  }) => {
    if (!requireOwner(response, context)) return
    context.sendJson(response, 200, await correctionSummary(decodeURIComponent(match[1]), match[2]))
  })))

  // Spec docs/cuts/agent-soft-publish S1 (Owner 2026-12-07): an import account
  // soft-publishes the latest Candidate to staff only; public stays with the Owner.
  routes.push(defineRoute('POST', /^\/api\/import-agent-reviews\/papers\/([^/]+)\/revisions\/([^/]+)\/soft-publish$/, route(async ({
    request, response, context, match,
  }) => {
    const actor = agentSoftPublishActor(context)
    if (!actor) { context.sendJson(response, 401, { error: 'import_agent_session_required' }); return }
    if (!promotionService?.promoteAgentSoft) {
      throw reviewError('IMPORT_REVIEW_PROMOTION_UNAVAILABLE', 'Soft publication service is unavailable', 503)
    }
    const input = await context.readJsonBody(request, { maxBytes: 2_048 })
    const result = await promotionService.promoteAgentSoft(decodeURIComponent(match[1]), match[2], input, actor)
    if (result.status === 'failed') {
      const { failureMessage: _internalMessage, ...promotion } = result.promotion ?? {}
      context.sendJson(response, 409, {
        status: result.status, promotion,
        code: result.failure?.failureCode ?? result.promotion?.failureCode,
        ...(result.operationId ? { operationId: result.operationId } : {}),
      })
      return
    }
    context.sendJson(response, result.status === 'publishing' ? 202 : 200, {
      status: result.status, promotion: result.promotion,
      ...(result.operationId ? { operationId: result.operationId } : {}),
    })
  }), { longJob: 'publication' }))

  // Spec S8 / D8 (Owner 2026-12-09): the walkthrough agent, signed in as an import
  // account, hard-publishes a repair of a public paper only when the server finds that
  // it changed lecture, layout or spelling alone. Everything else stays with the Owner.
  routes.push(defineRoute('POST', /^\/api\/import-agent-reviews\/papers\/([^/]+)\/revisions\/([^/]+)\/agent-hard-publish$/, route(async ({
    request, response, context, match,
  }) => {
    const actor = agentSoftPublishActor(context)
    if (!actor) { context.sendJson(response, 401, { error: 'import_agent_session_required' }); return }
    if (!promotionService?.promoteAgentHard) {
      throw reviewError('IMPORT_REVIEW_PROMOTION_UNAVAILABLE', 'Hard publication service is unavailable', 503)
    }
    const input = await context.readJsonBody(request, { maxBytes: 24_576 })
    const result = await promotionService.promoteAgentHard(decodeURIComponent(match[1]), match[2], input, actor)
    const { failureMessage: _internalMessage, ...promotion } = result.promotion ?? {}
    context.sendJson(response, result.status === 'failed' ? 409 : result.status === 'publishing' ? 202 : 200, {
      status: result.status, promotion, classification: result.classification,
      ...(result.status === 'failed' ? { code: result.failure?.failureCode ?? result.promotion?.failureCode ?? 'IMPORT_REVIEW_PROMOTION_FAILED' } : {}),
      ...(result.operationId ? { operationId: result.operationId } : {}),
    })
  }), { longJob: 'publication' }))

  // The Owner's daily list of agent hard publications (S8), newest first.
  routes.push(defineRoute('GET', /^\/api\/import-reviews\/agent-hard-publications$/, route(({
    request, response, context,
  }) => {
    if (!requireOwner(response, context)) return
    const since = new URL(request.url || '/', 'http://local').searchParams.get('since') || ''
    if (since && Number.isNaN(Date.parse(since))) throw reviewError('IMPORT_REVIEW_INPUT_INVALID', 'since must be a date', 400)
    context.sendJson(response, 200, { publications: store.agentHardPublications({ since: since ? new Date(since).toISOString() : '' }) })
  })))

  routes.push(defineRoute('POST', /^\/api\/import-reviews\/papers\/([^/]+)\/revisions\/([^/]+)\/publish$/, route(async ({
    request, response, context, match,
  }) => {
    if (!requireOwner(response, context)
      || !requireSameOrigin(request, response, context, trustedPublicOrigin, 'owner-review')) return
    if (!promotionService?.promoteOwner) {
      throw reviewError('IMPORT_REVIEW_PROMOTION_UNAVAILABLE', '发布服务暂不可用。', 503)
    }
    try {
      const input = await context.readJsonBody(request, { maxBytes: 2_048 })
      const started = performance.now()
      const result = await promotionService.promoteOwner(
        decodeURIComponent(match[1]), match[2], input, context.session.username,
      )
      recordServerPhase('promote', performance.now() - started)
      if (result.status === 'failed') {
        const code = ownerPublicationErrorCode(result.failure?.failureCode ?? result.promotion?.failureCode)
        const { failureMessage: _internalMessage, ...promotion } = result.promotion ?? {}
        context.sendJson(response, 409, {
          status: result.status, promotion: { ...promotion, failureCode: code }, code, error: ownerPublicationFailure(code),
          ...(result.operationId ? { operationId: result.operationId } : {}),
        })
        return
      }
      context.sendJson(response, result.status === 'publishing' ? 202 : 200, {
        status: result.status, promotion: result.promotion,
        ...(result.operationId ? { operationId: result.operationId } : {}),
      })
    } catch (error) {
      const status = Number(error?.status || 500)
      const code = ownerPublicationErrorCode(error?.code)
      const compatibility = code === 'IMPORT_REVIEW_PUBLICATION_COMPATIBILITY_REJECTED' ? error.compatibility : null
      const notStarted = code === 'IMPORT_REVIEW_PROMOTION_MEMORY_BUSY' || code === SERVER_YIELDING
      const message = compatibility
        ? (error.retryable ? '发布核验尚未完成。请刷新状态后查看审核结果。'
          : '发布预览有变化。请核对差异后重新送审。')
        : notStarted ? ownerPublicationFailure(code)
        : status >= 500 || code === 'IMPORT_REVIEW_PROMOTION_UNKNOWN'
          ? `发布结果待确认。请刷新状态核实。错误编号 ${code}。`
          : ownerPublicationFailure(code)
      context.sendJson(response, status, {
        error: message, code,
        ...(error?.operationId ? { operationId: error.operationId } : {}),
        ...(compatibility ? { compatibility, retryable: error.retryable } : {}),
        ...(notStarted ? { retryable: true } : {}),
      })
    }
  }), { longJob: 'publication' }))

  routes.push(defineRoute('GET', /^\/api\/import-reviews\/papers\/([^/]+)$/, route(async ({
    response,
    context,
    match,
  }) => {
    if (!requireOwner(response, context)) return
    const paperId = decodeURIComponent(match[1])
    const detail = await publicPaperReviewDetailAsync(store, paperId)
    const { receipts } = ownerCurrentPublications(store, openDatabase, paperId)
    context.sendJson(response, 200, { ...detail, currentPublication: receipts?.get(paperId) ?? null })
  })))

  routes.push(defineRoute('GET', /^\/api\/import-reviews\/papers\/([^/]+)\/revisions\/([^/]+)\/teaching$/, route(async ({
    response,
    context,
    match,
  }) => {
    if (!requireOwner(response, context)) return
    const paperId = decodeURIComponent(match[1])
    const result = assertCandidateProjection(await storeRevisionTask(store, match[2], { kind: 'teaching' }))
    if (result.projection.paperId !== paperId) {
      context.sendJson(response, 404, { error: 'Review revision not found for paper' })
      return
    }
    if (result.taskError) throw result.taskError
    sendHtml(response, asBuffer(result.projection.teachingHtml))
  })))

  routes.push(defineRoute('GET', /^\/api\/import-reviews\/papers\/([^/]+)\/product-review$/, route(({
    response, context, match, url,
  }) => {
    if (!requireOwner(response, context)) return
    const paperId = decodeURIComponent(match[1])
    const publication = url.searchParams.has('publicationDigest') ? {
      publicationDigest: url.searchParams.get('publicationDigest'),
      sourceAssetVersion: Number(url.searchParams.get('sourceAssetVersion')),
    } : null
    context.sendJson(response, 200, store.productReviewSummary(paperId, publication))
  })))

  routes.push(defineRoute('POST', /^\/api\/import-reviews\/papers\/([^/]+)\/issues$/, route(async ({
    request,
    response,
    context,
    match,
  }) => {
    if (!requireOwner(response, context)) return
    const input = await context.readJsonBody(request, { maxBytes: 20_000 })
    if (input.surface === 'paper'
      && !requireSameOrigin(request, response, context, trustedPublicOrigin, 'owner-review')) return
    context.sendJson(response, 201, await store.createIssueAsync(
      decodeURIComponent(match[1]),
      input,
      context.session.username,
    ))
  })))

  routes.push(defineRoute('POST', /^\/api\/import-reviews\/papers\/([^/]+)\/issues\/([^/]+)\/messages$/, route(async ({
    request,
    response,
    context,
    match,
  }) => {
    if (!requireOwner(response, context)) return
    const input = await context.readJsonBody(request, { maxBytes: 20_000 })
    context.sendJson(response, 200, await store.addIssueMessageAsync(
      decodeURIComponent(match[1]),
      match[2],
      input,
      context.session.username,
      'owner',
    ))
  })))

  routes.push(defineRoute('PATCH', /^\/api\/import-reviews\/papers\/([^/]+)\/issues\/([^/]+)$/, route(async ({
    request,
    response,
    context,
    match,
  }) => {
    if (!requireOwner(response, context)) return
    const input = await context.readJsonBody(request, { maxBytes: 20_000 })
    if (input.revisionId !== undefined
      && !requireSameOrigin(request, response, context, trustedPublicOrigin, 'owner-review')) return
    context.sendJson(response, 200, await store.updateIssueAsync(
      decodeURIComponent(match[1]),
      match[2],
      input,
    ))
  })))

  routes.push(defineRoute('POST', /^\/api\/import-reviews\/papers\/([^/]+)\/revisions\/([^/]+)\/approve$/, route(async ({
    request,
    response,
    context,
    match,
  }) => {
    if (!requireOwner(response, context)) return
    const input = await context.readJsonBody(request, { maxBytes: 20_000 })
    const approval = await store.approveRevisionAsync(
      decodeURIComponent(match[1]),
      match[2],
      input,
      context.session.username,
    )
    context.sendJson(response, 200, { approval, compatibility: store.compatibilityForRevision(match[2]) })
  })))

  routes.push(defineRoute('POST', /^\/api\/import-reviews\/papers\/([^/]+)\/revisions\/([^/]+)\/confirm-ocr$/, route(async ({
    request,
    response,
    context,
    match,
  }) => {
    if (!requireOwner(response, context)) return
    const input = await context.readJsonBody(request, { maxBytes: 5_000_000 })
    context.sendJson(response, 200, { receipt: await store.confirmUploadedOcrRevision(
      decodeURIComponent(match[1]),
      match[2],
      input,
      context.session.username,
    ) })
  }), { longJob: 'finalize' }))

  routes.push(defineRoute('POST', /^\/api\/import-reviews\/papers\/([^/]+)\/revisions\/([^/]+)\/confirm-media$/, route(async ({
    request,
    response,
    context,
    match,
  }) => {
    if (!requireOwner(response, context)) return
    const input = await context.readJsonBody(request, { maxBytes: 30_000 })
    context.sendJson(response, 200, { receipt: await store.confirmMediaDerivation(
      decodeURIComponent(match[1]),
      match[2],
      input,
      context.session.username,
    ) })
  }), { longJob: 'finalize' }))

  routes.push(defineRoute('GET', /^\/api\/import-review-preview\/revisions\/([^/]+)\/consumption$/, route(async ({
    response,
    context,
    match,
  }) => {
    if (!requireReviewer(response, context)) return
    const { preview, compatibility } = await store.productPreviewForRevisionAsync(match[1])
    response.setHeader?.('x-eqb-review-compatibility', compatibility.result)
    response.setHeader?.('x-eqb-review-reason', compatibility.reasonCode)
    context.sendJson(response, 200, preview.consumption)
  })))

  routes.push(defineRoute('GET', /^\/api\/import-review-preview\/revisions\/([^/]+)\/media\/([^/]+)\/(source|candidate)$/, route(async ({
    response,
    context,
    match,
  }) => {
    if (!requireReviewer(response, context)) return
    const mediaId = decodeURIComponent(match[2])
    const { projection } = await revisionTaskResult(store, match[1], { kind: 'parts', keys: ['mediaDerivations'], mediaId })
    const rendition = match[3]
    const derivation = projection.mediaDerivations?.find((candidate) =>
      candidate.mediaId === mediaId)
    const image = derivation?.[rendition]
    if (!image?.encodedBytes || !['image/png', 'image/jpeg', 'image/webp'].includes(image.mimeType)) {
      throw reviewError(
        'IMPORT_REVIEW_MEDIA_RENDITION_NOT_FOUND',
        'Media rendition not found',
        404,
      )
    }
    const bytes = Buffer.from(image.encodedBytes, 'base64')
    if (sha256(bytes) !== image.sha256) {
      throw reviewError(
        'IMPORT_REVIEW_MEDIA_DIGEST_MISMATCH',
        'Media rendition no longer matches its immutable digest',
        409,
      )
    }
    const extension = ({
      'image/png': 'png',
      'image/jpeg': 'jpg',
      'image/webp': 'webp',
    })[image.mimeType]
    sendBinary(
      response,
      bytes,
      image.mimeType,
      `review-media-${rendition}.${extension}`,
      'inline',
      {
        'x-eqb-media-id': mediaId,
        'x-eqb-media-rendition': rendition,
        'x-eqb-media-digest': image.sha256,
      },
    )
  })))

  routes.push(defineRoute('GET', /^\/api\/import-review-preview\/revisions\/([^/]+)\/source-visuals\/([^/]+)$/, route(async ({
    response,
    context,
    match,
  }) => {
    if (!requireReviewer(response, context)) return
    const visualId = decodeURIComponent(match[2])
    let result
    try {
      result = assertCandidateProjection(await storeRevisionTask(store, match[1], { kind: 'sourceVisual', visualId }))
    } catch (error) {
      if (error?.code === 'IMPORT_REVIEW_FILE_DIGEST_MISMATCH') {
        throw reviewError(
          'IMPORT_REVIEW_SOURCE_DIGEST_MISMATCH',
          'Revision bytes changed; source proof is unavailable',
          409,
        )
      }
      throw error
    }
    if (result.taskError) throw result.taskError
    // Lookup, digest check and raster run where the projection lives.
    const { visual, bytes, pixelWidth, pixelHeight } = result.projection.sourceVisualImage
    sendBinary(
      response,
      Buffer.from(bytes),
      'image/png',
      `${visual.visualId.replaceAll(':', '-')}.png`,
      'inline',
      {
        'x-eqb-source-digest': visual.sourceDigest,
        'x-eqb-source-page': String(visual.page),
        'x-eqb-source-region': JSON.stringify(visual.region),
        'x-eqb-pixel-width': String(pixelWidth),
        'x-eqb-pixel-height': String(pixelHeight),
      },
    )
  })))

  routes.push(defineRoute('GET', /^\/api\/import-review-preview\/revisions\/([^/]+)\/ocr\/pages\/([^/]+)\/(\d+)$/, route(async ({
    response,
    context,
    match,
  }) => {
    if (!requireReviewer(response, context)) return
    const documentId = decodeURIComponent(match[2])
    const pageNumber = Number(match[3])
    const { projection } = await revisionTaskResult(store, match[1],
      { kind: 'ocrPage', documentId, pageNumber }, { candidate: false })
    const { source, raster, bytes, pixelWidth, pixelHeight } = projection.ocrPageImage
    const headers = {
      'x-eqb-source-digest': source.sha256,
      'x-eqb-source-page': String(source.page),
    }
    if (raster) {
      sendBinary(
        response,
        Buffer.from(bytes),
        'image/png',
        `${documentId}-page-${source.page}.png`,
        'inline',
        {
          ...headers,
          'x-eqb-pixel-width': String(pixelWidth),
          'x-eqb-pixel-height': String(pixelHeight),
        },
      )
      return
    }
    sendBinary(
      response,
      Buffer.from(bytes),
      source.mediaType,
      `${documentId}-page-${source.page}`,
      'inline',
      headers,
    )
  })))

  routes.push(defineRoute('GET', /^\/api\/import-review-preview\/revisions\/([^/]+)\/asset\/(.+)$/, route(async ({
    response,
    context,
    match,
  }) => {
    if (!requireReviewer(response, context)) return
    if (match[2] === 'source-references-v1.json') {
      const { projection } = await revisionTaskResult(store, match[1], { kind: 'parts', keys: ['sourceReferences'] })
      context.sendJson(response, 200, projection.sourceReferences)
      return
    }
    const { preview, compatibility } = await store.productPreviewForRevisionAsync(match[1])
    response.setHeader?.('x-eqb-review-compatibility', compatibility.result)
    response.setHeader?.('x-eqb-review-reason', compatibility.reasonCode)
    if (match[2] === 'paper-asset.json') {
      context.sendJson(response, 200, preview.paperAsset)
      return
    }
    const sidecarMatch = /^analyses\/([^/]+\.json)$/.exec(match[2])
    const sidecar = sidecarMatch
      ? preview.analysisSidecars?.[sidecarMatch[1]]
      : null
    if (!sidecar) {
      context.sendJson(response, 404, { error: 'Review asset not found' })
      return
    }
    // 听力原文里印着的题号和学生看到的一样去掉（BUB-638）；存着的讲评不动。
    context.sendJson(response, 200, sidecarMatch[1] === 'listening-analysis-v1.json' ? stripPrintedQuestionMarks(sidecar) : sidecar)
  })))

  routes.push(defineRoute('GET', /^\/api\/import-review-preview\/revisions\/([^/]+)\/products$/, route(async ({
    response, context, match,
  }) => {
    if (!requireReviewer(response, context)) return
    const revisionId = decodeURIComponent(match[1])
    context.sendJson(response, 200, await readReviewProductInventory(store, revisionId))
  })))

  routes.push(defineRoute('GET', /^\/api\/import-review-preview\/revisions\/([^/]+)\/pagination$/, route(async ({
    response,
    context,
    match,
  }) => {
    if (!requireReviewer(response, context)) return
    const { projection } = await revisionTaskResult(store, match[1], { kind: 'parts', keys: PAGINATION_PARTS })
    context.sendJson(response, 200, reviewPaginationMetadata(projection))
  })))

  routes.push(defineRoute('GET', /^\/api\/import-review-preview\/revisions\/([^/]+)\/print$/, route(async ({
    response,
    url,
    context,
    match,
  }) => {
    if (!requireReviewer(response, context)) return
    if (url.searchParams.has('edition')) {
      if (url.searchParams.has('version') || url.searchParams.has('pageLayout')) {
        throw reviewError('IMPORT_REVIEW_EDITION_INVALID', 'edition 不与旧 version/pageLayout 混用', 400)
      }
      const { rendered } = await frozenProductForRevision(store, match[1], url.searchParams.get('edition'))
      sendHtml(response, rendered.paginatedHtml)
      return
    }
    const projection = await printProjection(match[1])
    const pageLayout = url.searchParams.get('pageLayout') || 'natural'
    if (pageLayout === 'natural') {
      sendHtml(response, await printHtml(match[1], projection, url.searchParams.get('version')))
      return
    }
    if (!FIXED_PAGINATION_EDITIONS.includes(pageLayout) || url.searchParams.get('version') !== 'student') {
      throw reviewError('IMPORT_REVIEW_PAGE_LAYOUT_INVALID', 'Fixed editions require a supported student page layout', 400)
    }
    const rendered = await fixedEdition(match[1], projection, pageLayout)
    sendHtml(response, rendered.paginatedHtml)
  })))

  routes.push(defineRoute('GET', /^\/api\/import-review-preview\/revisions\/([^/]+)\/pdf$/, route(async ({
    response,
    url,
    context,
    match,
  }) => {
    if (!requireReviewer(response, context)) return
    if (url.searchParams.has('edition')) {
      if (url.searchParams.has('version') || url.searchParams.has('pageLayout')) {
        throw reviewError('IMPORT_REVIEW_EDITION_INVALID', 'edition 不与旧 version/pageLayout 混用', 400)
      }
      const edition = url.searchParams.get('edition')
      const { revision, sourceReferencesDigest, rendered } = await frozenProductForRevision(store, match[1], edition)
      const title = revision.manifest.paperName.replace(/[\\/:*?"<>|]/g, '-')
      sendBinary(response, rendered.pdfBytes, 'application/pdf', `${title}-${frozenProductLabel(edition)}.pdf`, 'inline', {
        'x-eqb-pagination-edition': edition,
        'x-eqb-pagination-mode': rendered.mode,
        'x-eqb-pagination-pages': String(rendered.pageCount),
        'x-eqb-source-references-digest': edition === 'answerOnly' ? sourceReferencesDigest : '',
      })
      return
    }
    const projection = await printProjection(match[1])
    const version = url.searchParams.get('version')
    const pageLayout = url.searchParams.get('pageLayout') || 'natural'
    if (pageLayout !== 'natural') {
      if (!FIXED_PAGINATION_EDITIONS.includes(pageLayout) || version !== 'student') {
        throw reviewError('IMPORT_REVIEW_PAGE_LAYOUT_INVALID', 'Fixed editions require a supported student page layout', 400)
      }
      const rendered = await fixedEdition(match[1], projection, pageLayout)
      const fileName = `${projection.paperId}-${pageLayout}${rendered.fontSizePt ? `-${rendered.fontSizePt}pt-${rendered.pageCount}页` : pageLayout.startsWith('long') ? `-${rendered.pageCount}页` : ''}.pdf`
      sendBinary(response, rendered.pdfBytes, 'application/pdf', fileName, 'inline', {
        'x-eqb-pagination-edition': pageLayout,
        'x-eqb-pagination-mode': rendered.mode,
        'x-eqb-pagination-pages': String(rendered.pageCount),
        ...(rendered.fontSizePt ? { 'x-paper-font-size-pt': String(rendered.fontSizePt) } : {}),
        'x-eqb-pagination-plan-digest': projection.paginationPlanDigest || '',
      })
      return
    }
    const html = String(await printHtml(match[1], projection, version))
    const pdf = await withChromiumPage(async (page) => {
      await setPaperContent(page, html)
      return page.pdf({ format: 'A4', printBackground: true, preferCSSPageSize: true })
    })
    sendBinary(response, pdf, 'application/pdf', `${projection.paperId}-${version}.pdf`)
  })))

  routes.push(defineRoute('GET', /^\/api\/(?:import-agent-reviews|import-review-preview)\/revisions\/([^/]+)\/files$/, route(async ({
    request,
    response,
    url,
    context,
    match,
  }) => {
    // The Agent namespace passes the session gate, so authenticate it here.
    // Owner previews retain their existing cookie gate and reviewer policy.
    if (url.pathname.startsWith('/api/import-agent-reviews/')
      && !agentIdentity(request, context, agentToken)) {
      context.sendJson(response, 401, { error: 'agent_auth_required' })
      return
    }
    const reviewer = context.session?.role === 'owner'
      || context.session?.accountKind === 'import_agent'
      || agentIdentity(request, context, agentToken)
    if (!reviewer) {
      context.sendJson(response, 403, { error: 'forbidden' })
      return
    }
    if (response.destroyed) return
    const relativePath = url.searchParams.get('path') || ''
    // BUB-584: the whole file is checked before the first header; a client that
    // leaves stops the reading, and every way out closes the file.
    const gone = new AbortController()
    const leave = () => gone.abort()
    response.once?.('close', leave)
    let verified
    try {
      verified = await store.openVerifiedFile(match[1], relativePath, { signal: gone.signal })
      const { file, stream } = verified
      if (!verified.compressed && file.role === 'listening_audio_playback' && file.mediaType === 'audio/mpeg') {
        await sendListeningAudio(request, response, { byteLength: file.byteLength, open: stream },
          { cacheControl: 'private, no-store' })
        return
      }
      // Storage rule S4: a compressed file is served as its original bytes.
      await sendBinaryStream(response, stream, file.mediaType, path.basename(file.path))
    } catch (error) {
      if (!gone.signal.aborted) throw error
    } finally {
      response.off?.('close', leave)
      await verified?.close()
    }
  })))

  // BUB-524 stage B: build / roll back one paper's PDF upgrade pack (the three
  // A3-sheet products). Agent or human Owner; one build at a time per process.
  // Serving stays behind EQB_BLOCK_PDF_PRODUCTS (exports and paper pages).
  let upgradePackBusy = false
  const renderPackPdf = pdfOnlyRender(renderUpgradePackPdf) // BUB-542
  // BUB-553: with the production renderer a build runs in a child process with
  // its own heap cap; an injected renderer (tests) plans in this process.
  const packInChild = renderUpgradePackPdf === renderPaginatedPaper
  const planProducts = packInChild ? childUpgradePlanner() : null
  // BUB-553 step 0 (12-21): with the production print HTML builder and store
  // the child also makes the two student print HTMLs from the stored revision,
  // so the projection (~0.6 GB) never enters this process; the store's gates
  // run here first. Otherwise the HTMLs are made here as before.
  const childFromRevision = packInChild && workerPrintHtml
    ? childRevisionBuilder({ source: revisionId => store.revisionTaskSource(revisionId),
      check: (identity, revision) => assertCandidateProjection({ revision, projection: identity }) })
    : null
  // Read per build: the store is created lazily (test doubles lack the method).
  const revisionProducts = revisionId => childFromRevision && typeof store.revisionTaskSource === 'function'
    ? childFromRevision(revisionId) : null
  if (packInChild) sweepUpgradePackTempDirs().catch(error => logEvent('pdf-upgrade-pack-sweep-failed', { error: error.message }))
  const upgradePackActor = (request, context) => agentIdentity(request, context, agentToken)
    || (isHumanReviewOwner(context) ? 'owner' : null)
  const withBankDatabase = (readOnly, action) => {
    if (!openDatabase) throw reviewError('PDF_UPGRADE_PACK_UNAVAILABLE', 'Bank database is not configured', 503)
    const db = openDatabase({ readOnly })
    try { return action(db) } finally { db.close() }
  }
  // The pack readers get: the publication's own, or the earlier one its report names.
  const publicationPack = (db, source) => readPublicationPack(db, source.paperId, source.publicationDigest, { pdfPackFrom: source.packFrom })
  // Status, or with ?edition= the PDF itself: Agent/Owner check every pack
  // before the switch opens, so this read ignores the switch and active/disabled.
  routes.push(defineRoute('GET', /^\/api\/import-agent-reviews\/papers\/([^/]+)\/pdf-upgrade-pack$/, route(async ({ request, response, context, match, url }) => {
    if (!upgradePackActor(request, context)) { context.sendJson(response, 401, { error: 'agent_auth_required' }); return }
    const result = withBankDatabase(true, db => {
      const source = upgradePackSource(db, decodeURIComponent(match[1]))
      const pack = readUpgradePackRow(db, source.paperId, source.publicationDigest)
      // BUB-766: no pack of its own yet, an earlier publication's stays in use.
      return { source, pack, ...(!pack && source.packFrom ? { borrowed: publicationPack(db, source) } : {}) }
    })
    const edition = url.searchParams.get('edition')
    const blobStore = result.pack && getBlobStore?.()
    if (result.pack && !blobStore) throw reviewError('PDF_UPGRADE_PACK_UNAVAILABLE', 'File storage is not configured', 503)
    if (edition !== null) {
      const product = await loadUpgradePackProductForReview({ row: result.pack, edition, blobStore })
      sendBinary(response, product.pdfBytes, 'application/pdf', `${result.source.paperId}-${edition}.pdf`, 'inline', {
        'x-eqb-pagination-edition': edition,
        'x-eqb-pagination-pages': String(product.pageCount),
        'x-eqb-publication-digest': result.source.publicationDigest,
      })
      return
    }
    const plans = result.pack ? upgradePackPlanSummary(await readUpgradePackManifest({ row: result.pack, blobStore })) : null
    context.sendJson(response, 200, { ...result, plans })
  })))
  routes.push(defineRoute('POST', /^\/api\/import-agent-reviews\/papers\/([^/]+)\/pdf-upgrade-pack$/, route(async ({ request, response, context, match }) => {
    const actor = upgradePackActor(request, context)
    if (!actor) { context.sendJson(response, 401, { error: 'agent_auth_required' }); return }
    if (actor === 'owner' && !requireSameOrigin(request, response, context, trustedPublicOrigin, 'owner-review')) return
    const input = await context.readJsonBody(request, { maxBytes: 1_024 })
    const paperId = decodeURIComponent(match[1])
    // A status change during a build would be overwritten when the build records.
    if (upgradePackBusy) throw reviewError('PDF_UPGRADE_PACK_BUSY', 'Another upgrade pack is being built', 409)
    if (input?.status !== undefined) {
      const pack = withBankDatabase(false, db => {
        const source = upgradePackSource(db, paperId)
        return setUpgradePackStatus(db, paperId, publicationPack(db, source)?.publicationDigest ?? source.publicationDigest, input.status)
      })
      context.sendJson(response, 200, { pack }); return
    }
    upgradePackBusy = true
    let endPack = null
    // BUB-766: how the work goes for a paper whose text went live first. Never in the way of the pack itself.
    const follow = async action => {
      const papers = input?.dryRun === true ? null : getPdfFollow()
      if (papers) await Promise.resolve(action(papers)).catch(error => logError('pdf-follow-unrecorded', error, { paperId }))
    }
    try {
      await follow(papers => papers.mark(paperId, 'making'))
      // BUB-542 (2026-12-18 23:32 PT OOM during the pagination regression): wait for
      // room before a build like a publication does; a refusal starts nothing.
      // BUB-553: room for one whole build (~1.3 GB) under the unit's limit. The
      // gate also takes the heavy-work lock in the tick it passes, so a build and
      // a publication in this process never overlap; a slot still reserved by a
      // promotion that outlived its request (or an earlier API) blocks us too.
      const gate = promotionMemoryGateConfig()
      const passed = await (upgradePackMemoryGate ?? waitForPromotionMemoryHeadroom)({
        config: gate && { ...gate, waitMs: Math.min(gate.waitMs, 60_000), reserveMb: upgradePackReserveMb(), cacheFloorMb: 0 },
        heavy: 'pdf-upgrade-pack', heavyOnlyWaitMs: 60_000,
        blocked: () => inspectPromotionReservation().state === 'reserved' ? 'publication' : null,
        code: 'PDF_UPGRADE_PACK_MEMORY_BUSY', message: '服务器内存紧张，这次没有制作 PDF 升级包。请过一会再试。',
        log: ({ ev, ...fields }) => logEvent(ev.replace('promotion-', 'pdf-upgrade-pack-'), { paperId, ...fields }),
      })
      endPack = passed?.release ?? null
      const source = withBankDatabase(true, db => upgradePackSource(db, paperId))
      const blobStore = getBlobStore?.()
      if (!blobStore) throw reviewError('PDF_UPGRADE_PACK_UNAVAILABLE', 'File storage is not configured', 503)
      const studentHtml = async includeListening => printHtml(source.revisionId,
        workerPrintHtml ? null : await printProjection(source.revisionId), 'student', includeListening)
      if (input?.dryRun === true) {
        // Plans only: nothing is stored or recorded. Compares with the
        // recorded pack's plans so a planner change can be checked per paper.
        const { manifest } = await buildUpgradePack({ source, blobStore: dryRunBlobStore(), render: renderPackPdf, studentHtml, planProducts,
          buildProducts: revisionProducts(source.revisionId) })
        const current = withBankDatabase(true, db => readUpgradePackRow(db, source.paperId, source.publicationDigest))
        const recorded = current ? await readUpgradePackManifest({ row: current, blobStore }) : null
        const plans = Object.fromEntries(manifest.files.map(file => [file.edition, file.plan]))
        const samePlans = recorded ? Object.fromEntries(manifest.files.map(file => [file.edition,
          stableStringify(file.plan) === stableStringify(recorded.files.find(entry => entry.edition === file.edition)?.plan ?? null)])) : null
        // BUB-553 step 0: the print HTMLs (now made in the child) against the recorded pack's inputs.
        const sameInputs = recorded ? Object.fromEntries(manifest.files.map(file => [file.edition,
          file.inputSha256 === (recorded.files.find(entry => entry.edition === file.edition)?.inputSha256 ?? null)])) : null
        context.sendJson(response, 200, { dryRun: true, source, pageCounts: manifest.pageCounts, plans, samePlans, sameInputs,
          recordedPlans: recorded ? Object.fromEntries(recorded.files.map(file => [file.edition, file.plan])) : null })
        return
      }
      const { manifest, manifestFile } = await buildUpgradePack({ source, blobStore, render: renderPackPdf, studentHtml, planProducts,
        buildProducts: revisionProducts(source.revisionId) })
      const pack = withBankDatabase(false, db => recordUpgradePack(db, { manifest, manifestFile, store: blobStore.identity,
        acceptMorePages: input?.acceptMorePages === true }))
      await follow(papers => papers.refresh(paperId))
      context.sendJson(response, 201, { pack, actor, pageCounts: manifest.pageCounts,
        tiers: Object.fromEntries(manifest.files.map(file => [file.edition, file.plan.tier])) })
    } catch (error) {
      // A busy server says nothing about the PDFs; one page more waits for the Owner.
      const state = { PDF_UPGRADE_PACK_MORE_PAGES: 'held', PDF_UPGRADE_PACK_MEMORY_BUSY: 'waiting', SERVER_YIELDING: 'waiting' }[error.code] ?? 'failed'
      await follow(papers => papers.mark(paperId, state, state === 'waiting' ? null : error.message))
      throw error
    } finally { endPack?.(); upgradePackBusy = false }
  }), { longJob: 'pdf-upgrade-pack' }))

  return routes
}
