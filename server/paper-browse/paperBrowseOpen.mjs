import { existsSync } from 'node:fs'
import path from 'node:path'
import { TICKET_26_LEGACY_CAPTURE_MEDIA_TYPE } from '../paper-canonical/legacyTicket26SourceAdapter.mjs'
import { isDeepStrictEqual } from 'node:util'
import { defineRoute } from '../router/index.mjs'
import { isHumanReviewOwner, readReviewProductInventory } from '../import-review/importReviewRoutes.mjs'
import { immutablePublicationSourceForConsumption } from '../paper-canonical/publication.mjs'
import { loadPublicationBoundSourceAssetRepresentation } from '../paper-canonical/sourceAssetRepresentation.mjs'
import { committedAssetPaths, publicationNotFound, readCommittedAssetJson } from '../paper-canonical/visibility.mjs'
import { loadStoredProductsFromReport, PRODUCT_MANIFEST, publishedProductReport } from '../paper-import/frozenProducts.mjs'
import { blockPdfProductsEnabled, readPublicationPack, upgradePackEditions } from '../paper-import/pdfUpgradePack.mjs'
import { frozenProductInventory } from '../paper-import/pdfProductSet.mjs'
import { pdfBehindInventory } from '../paper-import/pdfBehind.mjs'
import { pdfBehindState } from '../import-review/pdfFollow.mjs'
import { paperAssetForPublishedVersion } from '../paper-import/storage.mjs'
import { sendPaperBrowseOpen, setPaperOpenVary } from './paperBrowseMedia.mjs'
import { recordServerPhase, timeServerPhase, withServerTiming } from '../serverTiming.mjs'
import { readSliceGroupIds, sliceOpenPayload } from '../../shared/paper-browse/paperSlice.mjs'
import { renderAnswerSheetPdf } from '../exports/answerSheetRenderer.mjs'
import { logError } from '../observability.mjs'
import { projectCanonicalConsumerGroup } from '../../shared/paper-canonical/consumerProjection.mjs'
import { displayPaperRegion } from '../../shared/paperRegion.mjs'
import { paperFontUnavailableResponse } from '../paper-fonts.mjs'
import { transientErrorResponse } from '../renderErrors.mjs'

export const PAPER_BROWSE_OPEN_PATH = '/api/paper-browse/open'
export const PAPER_BROWSE_SLICE_PATH = '/api/paper-browse/slice'
export const PAPER_BROWSE_ANSWER_SHEET_PATH = '/api/paper-browse/answer-sheet'
const INVENTORY_TIMEOUT_MS = 500
const legacySidecars = new Map([
  ['reading', 'reading-choice-analysis-v1.json'],
  ['seven-choices', 'seven-choices-analysis-v1.json'],
])

function requestError(status, code, message) {
  return Object.assign(new Error(message), { status, code })
}

// BUB-503: a cold paper is validated off the serving thread before the
// synchronous workset read, which then hits the canonical validation cache.
function preparedWorkset(context, target, action) {
  return context.withPreparedCanonicalConsumption
    ? context.withPreparedCanonicalConsumption(target, action, { includeScreenSource: true })
    : action()
}

function readTarget(searchParams) {
  const paperId = searchParams.get('paperId')
  const version = searchParams.get('version')
  const reviewRevision = searchParams.get('reviewRevision')
  if (!/^[a-z0-9][a-z0-9._-]{0,127}$/.test(paperId || '')
    || ['paperId', 'version', 'reviewRevision'].some(key => searchParams.getAll(key).length > 1)
    || (version !== null && !/^v[1-9]\d*$/.test(version))
    || (reviewRevision !== null && !/^rev-[a-f0-9-]{36}$/.test(reviewRevision))
    || (version && reviewRevision)) {
    throw requestError(400, 'PAPER_BROWSE_TARGET_INVALID', 'An exact paper target with at most one version or review revision is required')
  }
  return { paperId, version, reviewRevision, consumerId: 'screen' }
}

function legacyAnalysis(consumption, readSidecar) {
  const sidecars = {}
  for (const { familyContractId, mode } of consumption.selections) {
    const file = legacySidecars.get(familyContractId)
    if (mode === 'legacy' && file) sidecars[file] = readSidecar(file) ?? null
  }
  return sidecars
}

function publishedAsset(root, db, publication, consumption, screenSource) {
  const { paperId, sourceAssetVersion } = consumption
  const reject = message => { throw requestError(409, 'PAPER_BROWSE_ASSET_INVALID', message) }
  const paths = committedAssetPaths(root, paperId, publication, false)
  if (!paths) reject('The bound paper asset is unavailable')
  const publicationSource = immutablePublicationSourceForConsumption(consumption)
  const representation = loadPublicationBoundSourceAssetRepresentation({
    versionDir: paths.baseDir, publicationSource,
    label: 'Screen paper source', reject, allowMaterialization: true, validatedScreenSource: screenSource,
  })
  const compatibility = screenSource?.compatibilityAsset
  let asset = representation.kind === 'source_materialization'
    ? screenSource?.compatibilityAsset
    : representation.asset
  if (representation.kind === 'source_asset' && publicationSource.mediaType === 'application/json') {
    if (existsSync(path.join(paths.baseDir, 'canonical/source-asset.bin'))) {
      // With a separate sealed source, the display file must be the complete
      // published projection even when its version number already matches.
      if (!isDeepStrictEqual(compatibility, paperAssetForPublishedVersion(asset, sourceAssetVersion))) {
        reject('The Screen compatibility asset differs from the bound publication source')
      }
      asset = compatibility
    } else {
      // A direct publication can use the sealed input itself for Screen. An
      // ordinary registration requires its separate sealed file at every version.
      const hasOrdinaryVersions = db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'paper_asset_versions'").get()
      const ordinary = hasOrdinaryVersions && db.prepare(
        'SELECT 1 FROM paper_asset_versions WHERE paper_id = ? AND asset_version = ?',
      ).get(paperId, sourceAssetVersion)
      if (ordinary || !screenSource?.compatibilityIsSealed || asset.paper?.paperId !== paperId) {
        reject('The publication is missing its bound Screen source representation')
      }
      if (asset.paper.assetVersion !== sourceAssetVersion) {
        asset = { ...asset, paper: { ...asset.paper, assetVersion: sourceAssetVersion } }
      }
    }
  }
  // Ticket 26 may carry the same immutable asset projection through later
  // publications. Its digest-checked evidence keeps the original header.
  if (publicationSource.mediaType === TICKET_26_LEGACY_CAPTURE_MEDIA_TYPE
    && representation.kind === 'legacy_source_capture' && asset.paper?.paperId === paperId
    && asset.paper.assetVersion !== sourceAssetVersion) {
    asset = { ...asset, paper: { ...asset.paper, assetVersion: sourceAssetVersion } }
  }
  if (asset?.paper?.paperId !== paperId || asset?.paper?.assetVersion !== sourceAssetVersion
    || !Array.isArray(asset?.content?.blocks)) reject('The bound Screen compatibility asset is unavailable or has a different identity')
  return asset
}

function retryable(code, error) {
  return { status: 'error', code, error, retryable: true }
}

function inventoryFailure(error) {
  return retryable(error.code || 'PAPER_BROWSE_PDF_INVENTORY_FAILED', '暂时无法读取试卷 PDF 库存')
}

function prepareInventory(db, consumption) {
  try {
    // BUB-524: the publication's upgrade pack, read in the same snapshot.
    const published = publishedProductReport({ db, consumption })
    return { ...published, pack: blockPdfProductsEnabled() ? readPublicationPack(db, consumption.paperId, consumption.publicationDigest, published.report) : null }
  } catch (error) {
    if (error.code !== 'FROZEN_PRODUCTS_INVALID') throw error
    return { failure: retryable(error.code, error.message) }
  }
}

async function readInventory({ request, response }, prepared, consumption) {
  if (prepared.failure) return prepared.failure
  if (!prepared.report) return { status: 'unavailable' }
  const controller = new AbortController()
  const { signal } = controller
  function disconnect() { controller.abort(new Error('Paper open client disconnected')) }
  function close() { if (!response.writableEnded) disconnect() }
  const timer = setTimeout(() => controller.abort(new Error('Paper product inventory timed out')), INVENTORY_TIMEOUT_MS)
  function cleanup() {
    clearTimeout(timer)
    request.off('aborted', disconnect)
    response.off('close', close)
    response.off('finish', cleanup)
  }
  request.once('aborted', disconnect)
  response.once('close', close)
  response.once('finish', cleanup)
  try {
    if (request.aborted || response.destroyed) disconnect()
    signal.throwIfAborted()
    const { manifest } = await loadStoredProductsFromReport({ report: prepared.report, consumption, signal })
    const blockEditions = upgradePackEditions(prepared.pack)
    return { status: 'ok', inventory: { paperId: consumption.paperId, publicationDigest: consumption.publicationDigest,
      ...frozenProductInventory(manifest.files), ...(blockEditions.length ? { blockEditions } : {}), 
      ...pdfBehindInventory(manifest, { packBehind: prepared.pack?.behind, blockEditions,
        state: () => pdfBehindState(consumption.paperId, consumption.publicationDigest) }) } }
  } catch (error) {
    if (signal.aborted) return retryable('PAPER_BROWSE_PDF_INVENTORY_TIMEOUT', '读取试卷 PDF 库存超时')
    return inventoryFailure(error)
  } finally { cleanup() }
}

function ownerReviewSummary(getStore, paperId, publication) {
  try {
    return { status: 'ok', detail: getStore().productReviewSummary(paperId, publication) }
  } catch (error) {
    if (error.code === 'IMPORT_REVIEW_NOT_FOUND') {
      return { status: 'ok', detail: { paperId, latest: null, discussionThreadId: null, published: null } }
    }
    return retryable('PAPER_BROWSE_PRODUCT_REVIEW_FAILED', '暂时无法读取试卷审阅信息')
  }
}

function sendRouteError(context, response, error) {
  if (response.destroyed) return
  const status = error.status || (error.code === 'CANONICAL_CONSUMPTION_REJECTED' ? 409 : 0)
  if (!status) throw error
  context.sendJson(response, status, { error: error.message, code: error.code,
    ...(error.diagnostics && { diagnostics: error.diagnostics }),
    ...(error.reasonCode && { reasonCode: error.reasonCode }),
    ...(error.compatibility && { compatibility: error.compatibility }) })
}

// The draft sheet (BUB-325) reads only the Groups it draws. The whole
// publication is loaded and validated exactly as for the paper page; only the
// response is cut down. No draft data, cards, PDF inventory or review summary.
function paperSliceRoute() {
  return defineRoute('GET', /^\/api\/paper-browse\/slice$/, input => withServerTiming(input.response, async () => {
    const { context, response, url } = input
    const { paperAssetsDir, session, authMode } = context
    try {
      response.setHeader('cache-control', 'private, no-store')
      setPaperOpenVary(response)
      if (url.searchParams.has('reviewRevision')) {
        throw requestError(400, 'PAPER_BROWSE_SLICE_TARGET_INVALID', 'A paper slice reads published papers only')
      }
      const target = readTarget(url.searchParams)
      const groupIds = readSliceGroupIds(url.searchParams.getAll('groupId'))
      const actorScope = { authMode, userId: session?.userId ?? null, role: session?.role ?? null, accountKind: session?.accountKind ?? null }
      const payload = await preparedWorkset(context, target, () => context.withReadablePaperGroupWorkset(target, ({ db, consumption, publication, screenSource }) => {
        const { paperId } = target
        const asset = publishedAsset(paperAssetsDir, db, publication, consumption, screenSource)
        const read = file => readCommittedAssetJson(paperAssetsDir, paperId, publication, file, { preferLatest: false })
        const figures = read('figures/manifest.json')?.figures
        const slice = sliceOpenPayload({ consumption, asset, figures: Array.isArray(figures) ? figures : [] }, groupIds)
        return { ...target, version: publication.version_name, actorScope,
          consumption: slice.consumption, asset: slice.asset,
          sourceAssetVersion: consumption.sourceAssetVersion, publicationDigest: consumption.publicationDigest,
          assetBase: `/paper-assets/${paperId}/versions/${publication.version_name}`,
          legacyAnalysis: legacyAnalysis(slice.consumption, file => read(`analyses/${file}`)),
          figures: slice.figures, slice: { groupIds: slice.groupIds } }
      }, { includeScreenSource: true }))
      if (!response.destroyed) await sendPaperBrowseOpen(input, payload)
    } catch (error) {
      sendRouteError(context, response, error)
    }
  }))
}

// The paper's province from its sources row (cleaned), '' when unknown. One
// indexed lookup through the paper's first group.
function paperRegion(db, asset) {
  const groupId = Object.keys(asset?.content?.groups || {})[0]
  if (!groupId) return ''
  try {
    const row = db.prepare(`SELECT s.region FROM question_groups qg JOIN passages p ON p.id = qg.passage_id
      JOIN sources s ON s.id = p.source_id WHERE qg.id = ?`).get(groupId)
    return displayPaperRegion(row?.region)
  } catch {
    return ''
  }
}

// What each application writing box prints on the paper (title, salutation,
// given first sentence; sign-off, signature), from the same canonical
// projection the paper PDF draws, so the answer sheet copies the box as is.
function applicationGivenParts(consumption) {
  const given = {}
  const parts = list => (list ?? []).map(part => ({ role: part.role, text: part.text }))
  for (const selection of consumption?.selections ?? []) {
    if (selection.familyContractId !== 'application-writing' || selection.mode !== 'canonical') continue
    for (const groupId of selection.groupIds ?? []) {
      // A group that does not project prints no given text; the sheet still renders.
      try {
        const region = projectCanonicalConsumerGroup({ consumption, familyContractId: 'application-writing', groupId }).answerRegion
        given[groupId] = { top: parts(region?.givenTop), bottom: parts(region?.givenBottom), drawing: region?.drawingArea?.text ?? null }
      } catch (error) {
        logError('answer_sheet_given_projection_failed', error, { paperId: consumption.paperId, groupId })
      }
    }
  }
  return given
}

// 练习用答题卡 (2026-12-10): a printable A4 answer sheet for one published
// paper, drawn from its question numbers, option counts and writing tasks.
// Same visibility as the paper page; the sheet carries no answers.
function paperAnswerSheetRoute() {
  return defineRoute('GET', /^\/api\/paper-browse\/answer-sheet$/, input => withServerTiming(input.response, async () => {
    const { context, response, url } = input
    const { paperAssetsDir } = context
    try {
      response.setHeader('cache-control', 'private, no-store')
      if (url.searchParams.has('reviewRevision')) {
        throw requestError(400, 'PAPER_ANSWER_SHEET_TARGET_INVALID', 'An answer sheet reads published papers only')
      }
      const listening = url.searchParams.get('listening') ?? 'auto'
      if (!['auto', 'with', 'without'].includes(listening) || url.searchParams.getAll('listening').length > 1) {
        throw requestError(400, 'PAPER_ANSWER_SHEET_TARGET_INVALID', 'listening must be auto, with or without')
      }
      const color = url.searchParams.get('color') ?? 'ink'
      if (!['ink', 'red'].includes(color) || url.searchParams.getAll('color').length > 1) {
        throw requestError(400, 'PAPER_ANSWER_SHEET_TARGET_INVALID', 'color must be ink or red')
      }
      const target = readTarget(url.searchParams)
      // BUB-554: prepared off the main thread by canonicalTargets below.
      const { asset, region, applicationGiven } = context.withReadablePaperGroupWorkset(target, ({ db, consumption, publication, screenSource }) => {
        const published = publishedAsset(paperAssetsDir, db, publication, consumption, screenSource)
        return { asset: published, region: paperRegion(db, published), applicationGiven: applicationGivenParts(consumption) }
      }, { includeScreenSource: true })
      const { pdfBytes, fileName, fit, model } = await renderAnswerSheetPdf(asset, { region, listening, color, applicationGiven })
      if (response.destroyed) return
      response.writeHead(200, {
        'content-type': 'application/pdf',
        'content-length': pdfBytes.length,
        'content-disposition': `inline; filename*=UTF-8''${encodeURIComponent(fileName)}`,
        'x-file-name': encodeURIComponent(fileName),
        'x-answer-sheet-fit': `${model.layout};listening=${model.listening};line=${fit.linePitch}mm;compact=${fit.compact};color=${model.color}`,
      })
      response.end(pdfBytes)
    } catch (error) {
      if (response.destroyed) return
      if (error.code === 'ANSWER_SHEET_EMPTY') return context.sendJson(response, 409, { error: error.message, code: error.code })
      const font = paperFontUnavailableResponse(error)
      if (font) return context.sendJson(response, font.status, font.body)
      const transient = transientErrorResponse(error, { lane: 'exports' })
      if (transient) return context.sendJson(response, transient.status, transient.body)
      sendRouteError(context, response, error)
    }
  }), { canonicalTargets: answerSheetTargets })
}

// BUB-554: the answer sheet opens one published paper with its screen source;
// a cold one validated here on the main thread for 2.4 s (2026-12-21).
function answerSheetTargets({ url }) {
  if (url.searchParams.has('reviewRevision')) return []
  return [{ ...readTarget(url.searchParams), includeSource: true }]
}

export function createPaperBrowseOpenRoutes({ getReviewStore, projectPaperBrowseGroupCards }) {
  // The open route stays first: callers and verify scripts take it as [0].
  // B8: Server-Timing and the request log split each open into phases.
  return [defineRoute('GET', /^\/api\/paper-browse\/open$/, input => withServerTiming(input.response, async () => {
    const { context, response, url } = input
    const { draftPaperStore, paperAssetsDir, session, authMode } = context
    try {
      setPaperOpenVary(response)
      const target = readTarget(url.searchParams)
      const { paperId, reviewRevision } = target
      const owner = isHumanReviewOwner(context)
      if (reviewRevision && !owner) throw requestError(403, 'forbidden', 'forbidden')
      const actorScope = { authMode, userId: session?.userId ?? null, role: session?.role ?? null, accountKind: session?.accountKind ?? null }
      const draftRefs = draftPaperStore.readCurrentDraftPaperRefs(context.resolveDataUserId(context))

      if (reviewRevision) {
        const store = getReviewStore()
        const { revision, preview, compatibility } = await store.productPreviewForRevisionAsync(reviewRevision)
        if (revision.paperId !== paperId || preview.consumption?.paperId !== paperId || preview.paperAsset?.paper?.paperId !== paperId) {
          throw publicationNotFound()
        }
        const legacy = legacyAnalysis(preview.consumption, file => preview.analysisSidecars?.[file])
        const productReview = ownerReviewSummary(() => store, paperId, null)
        let pdfInventory = { status: 'unavailable' }
        const files = revision.manifest?.files
        const noFrozenInventory = Array.isArray(files)
          && files.every(file => typeof file?.path === 'string' && file.path !== PRODUCT_MANIFEST)
        if (!noFrozenInventory) {
          try { pdfInventory = { status: 'ok', inventory: await readReviewProductInventory(store, reviewRevision) } }
          catch (error) { pdfInventory = inventoryFailure(error) }
        }
        // Read after the file checks, so an edit made meanwhile is in the answer.
        const currentRefs = draftPaperStore.readCurrentDraftPaperRefs(context.resolveDataUserId(context))
        const draftSummary = currentRefs.itemRefs.length
          ? context.withQuestionGroupWorkset(null, workset => draftPaperStore.projectCurrentDraftPaper(currentRefs, workset).summary)
          : draftPaperStore.projectCurrentDraftPaper(currentRefs).summary
        return await sendPaperBrowseOpen(input, { ...target, actorScope, compatibility, draftSummary,
          consumption: preview.consumption, asset: preview.paperAsset,
          sourceAssetVersion: preview.consumption.sourceAssetVersion ?? null, publicationDigest: null,
          assetBase: `/api/import-review-preview/revisions/${encodeURIComponent(reviewRevision)}/asset`,
          legacyAnalysis: legacy, figures: [], groupCards: [], pdfInventory, productReview })
      }

      const { payload, inventory, audioDir } = await preparedWorkset(context, target, () => context.withReadablePaperGroupWorkset(target, ({ db, workset, consumption, publication, screenSource }) => {
        const asset = timeServerPhase('screen_asset', () => publishedAsset(paperAssetsDir, db, publication, consumption, screenSource))
        const { summary: draftSummary, draftContext } = timeServerPhase('draft',
          () => draftPaperStore.projectCurrentDraftPaper(draftRefs, workset))
        const groupIds = [...new Set(consumption.selections.flatMap(selection => selection.groupIds))]
        const read = file => readCommittedAssetJson(paperAssetsDir, paperId, publication, file, { preferLatest: false })
        const figures = read('figures/manifest.json')?.figures
        const groupCards = timeServerPhase('group_cards',
          () => projectPaperBrowseGroupCards({ db, workset, asset, consumption, publication, groupIds, draftContext, read }))
        return {
          payload: { ...target, version: publication.version_name, actorScope, consumption, asset, draftSummary, groupCards,
            sourceAssetVersion: consumption.sourceAssetVersion, publicationDigest: consumption.publicationDigest,
            assetBase: `/paper-assets/${paperId}/versions/${publication.version_name}`,
            legacyAnalysis: legacyAnalysis(consumption, file => read(`analyses/${file}`)),
            figures: Array.isArray(figures) ? figures : [] },
          inventory: prepareInventory(db, consumption),
          audioDir: committedAssetPaths(paperAssetsDir, paperId, publication, false)?.baseDir,
        }
      }, { includeScreenSource: true }))
      const { consumption } = payload
      if (owner) {
        payload.productReview = ownerReviewSummary(getReviewStore, paperId, {
          sourceAssetVersion: consumption.sourceAssetVersion, publicationDigest: consumption.publicationDigest,
        })
      }
      const started = performance.now()
      const pdfInventory = await readInventory(input, inventory, consumption)
      recordServerPhase('inventory', performance.now() - started)
      // The rest of the request's total is encoding and sending the body.
      // 单段放到哪（BUB-740）：和题本、分享同一处算，不改缓存里的 consumption。
      const listeningAudio = context.listeningEdges?.enabled ? context.listeningEdges.playedAudio(audioDir, consumption.listeningAudio) : consumption.listeningAudio
      if (listeningAudio !== consumption.listeningAudio) payload.consumption = { ...consumption, listeningAudio }
      if (!response.destroyed) await sendPaperBrowseOpen(input, { ...payload, pdfInventory })
    } catch (error) {
      sendRouteError(context, response, error)
    }
  })), paperSliceRoute(), paperAnswerSheetRoute()]
}
