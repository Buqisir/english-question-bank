import { existsSync } from 'node:fs'
import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { defineRoute } from '../router/index.mjs'
import { isHumanReviewOwner, readReviewProductInventory } from '../import-review/importReviewRoutes.mjs'
import { immutablePublicationSourceForConsumption } from '../paper-canonical/publication.mjs'
import { loadPublicationBoundSourceAssetRepresentation } from '../paper-canonical/sourceAssetRepresentation.mjs'
import { committedAssetPaths, publicationNotFound, readCommittedAssetJson } from '../paper-canonical/visibility.mjs'
import { loadStoredProductsFromReport, PRODUCT_MANIFEST, publishedProductReport } from '../paper-import/frozenProducts.mjs'
import { frozenProductInventory } from '../paper-import/pdfProductSet.mjs'
import { paperAssetForPublishedVersion } from '../paper-import/storage.mjs'

export const PAPER_BROWSE_OPEN_PATH = '/api/paper-browse/open'
const INVENTORY_TIMEOUT_MS = 500
const legacySidecars = new Map([
  ['reading', 'reading-choice-analysis-v1.json'],
  ['seven-choices', 'seven-choices-analysis-v1.json'],
])

function requestError(status, code, message) {
  return Object.assign(new Error(message), { status, code })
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

function validateTextConsumption(consumption) {
  // Phase 2 will carry the bytes out-of-band and preserve the full contract.
  if (consumption.mediaArtifacts?.some(media => media.encodedBytes != null || media.displayVariant?.encodedBytes != null)) {
    throw requestError(409, 'PAPER_BROWSE_MEDIA_TRANSPORT_REQUIRED', 'This publication requires the paper media transport')
  }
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
  // The ordinary writer keeps the admitted JSON intact and separately stamps
  // the displayed package. Accept only that documented change to the source.
  if (representation.kind === 'source_asset' && publicationSource.mediaType === 'application/json'
    && compatibility && compatibility !== asset) {
    if (!isDeepStrictEqual(compatibility, paperAssetForPublishedVersion(asset, sourceAssetVersion))) {
      reject('The Screen compatibility asset differs from the bound publication source')
    }
    asset = compatibility
  }
  if (representation.kind === 'source_asset' && publicationSource.mediaType === 'application/json'
    && screenSource?.compatibilityIsSealed && asset.paper?.paperId === paperId
    && asset.paper.assetVersion !== sourceAssetVersion
    && !existsSync(path.join(paths.baseDir, 'canonical/source-asset.bin'))) {
    // The direct Canonical writer puts the immutable input at paper-asset.json
    // without an ordinary version registration. Its original header can predate
    // this publication. A missing separate source in an ordinary archive is
    // damage, even if the remaining file has the correct sealed digest.
    const hasOrdinaryVersions = db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'paper_asset_versions'").get()
    const ordinary = hasOrdinaryVersions && db.prepare(
      'SELECT 1 FROM paper_asset_versions WHERE paper_id = ? AND asset_version = ?',
    ).get(paperId, sourceAssetVersion)
    if (!ordinary) asset = { ...asset, paper: { ...asset.paper, assetVersion: sourceAssetVersion } }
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
    return publishedProductReport({ db, consumption })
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
    return { status: 'ok', inventory: { paperId: consumption.paperId, publicationDigest: consumption.publicationDigest,
      ...frozenProductInventory(manifest.files) } }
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

export function createPaperBrowseOpenRoutes({ getReviewStore, projectPaperBrowseGroupCards }) {
  return [defineRoute('GET', /^\/api\/paper-browse\/open$/, async input => {
    const { context, response, url } = input
    const { draftPaperStore, paperAssetsDir, sendJson, session, authMode } = context
    try {
      const target = readTarget(url.searchParams)
      const { paperId, reviewRevision } = target
      const owner = isHumanReviewOwner(context)
      if (reviewRevision && !owner) throw requestError(403, 'forbidden', 'forbidden')
      const actorScope = { authMode, userId: session?.userId ?? null, role: session?.role ?? null, accountKind: session?.accountKind ?? null }
      const draftRefs = draftPaperStore.readCurrentDraftPaperRefs(context.resolveDataUserId(context))

      if (reviewRevision) {
        const draftSummary = draftRefs.itemRefs.length
          ? context.withQuestionGroupWorkset(null, workset => draftPaperStore.projectCurrentDraftPaper(draftRefs, workset).summary)
          : draftPaperStore.projectCurrentDraftPaper(draftRefs).summary
        const store = getReviewStore()
        const { revision, preview, compatibility } = store.productPreviewForRevision(reviewRevision)
        if (revision.paperId !== paperId || preview.consumption?.paperId !== paperId || preview.paperAsset?.paper?.paperId !== paperId) {
          throw publicationNotFound()
        }
        validateTextConsumption(preview.consumption)
        const productReview = ownerReviewSummary(() => store, paperId, null)
        let pdfInventory = { status: 'unavailable' }
        const files = revision.manifest?.files
        const noFrozenInventory = Array.isArray(files)
          && files.every(file => typeof file?.path === 'string' && file.path !== PRODUCT_MANIFEST)
        if (!noFrozenInventory) {
          try { pdfInventory = { status: 'ok', inventory: readReviewProductInventory(store, reviewRevision) } }
          catch (error) { pdfInventory = inventoryFailure(error) }
        }
        return sendJson(response, 200, { ...target, actorScope, compatibility, draftSummary,
          consumption: preview.consumption, asset: preview.paperAsset,
          sourceAssetVersion: preview.consumption.sourceAssetVersion ?? null, publicationDigest: null,
          assetBase: `/api/import-review-preview/revisions/${encodeURIComponent(reviewRevision)}/asset`,
          legacyAnalysis: legacyAnalysis(preview.consumption, file => preview.analysisSidecars?.[file]),
          figures: [], groupCards: [], pdfInventory, productReview })
      }

      const { payload, inventory } = context.withReadablePaperGroupWorkset(target, ({ db, workset, consumption, publication, screenSource }) => {
        validateTextConsumption(consumption)
        const asset = publishedAsset(paperAssetsDir, db, publication, consumption, screenSource)
        const { summary: draftSummary, draftContext } = draftPaperStore.projectCurrentDraftPaper(draftRefs, workset)
        const groupIds = [...new Set(consumption.selections.flatMap(selection => selection.groupIds))]
        const read = file => readCommittedAssetJson(paperAssetsDir, paperId, publication, file, { preferLatest: false })
        const groupCards = projectPaperBrowseGroupCards({ db, workset, asset, publication, groupIds, draftContext, read })
        const figures = read('figures/manifest.json')?.figures
        return {
          payload: { ...target, version: publication.version_name, actorScope, consumption, asset, draftSummary, groupCards,
            sourceAssetVersion: consumption.sourceAssetVersion, publicationDigest: consumption.publicationDigest,
            assetBase: `/paper-assets/${paperId}/versions/${publication.version_name}`,
            legacyAnalysis: legacyAnalysis(consumption, file => read(`analyses/${file}`)),
            figures: Array.isArray(figures) ? figures : [] },
          inventory: prepareInventory(db, consumption),
        }
      }, { includeScreenSource: true })
      const { consumption } = payload
      if (owner) {
        payload.productReview = ownerReviewSummary(getReviewStore, paperId, {
          sourceAssetVersion: consumption.sourceAssetVersion, publicationDigest: consumption.publicationDigest,
        })
      }
      const pdfInventory = await readInventory(input, inventory, consumption)
      if (!response.destroyed) sendJson(response, 200, { ...payload, pdfInventory })
    } catch (error) {
      if (response.destroyed) return
      const status = error.status || (error.code === 'CANONICAL_CONSUMPTION_REJECTED' ? 409 : 0)
      if (!status) throw error
      sendJson(response, status, { error: error.message, code: error.code,
        ...(error.diagnostics && { diagnostics: error.diagnostics }),
        ...(error.reasonCode && { reasonCode: error.reasonCode }),
        ...(error.compatibility && { compatibility: error.compatibility }) })
    }
  })]
}
