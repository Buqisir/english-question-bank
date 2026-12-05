import { decodePaperBrowseOpen } from '../../../../shared/paper-browse/mediaTransport.mjs'
import { assertScreenSlice } from '../../../../shared/paper-browse/paperSlice.mjs'
import type { PaperAssetV1 } from '../../domain/paperAsset.ts'
import type { QuestionGroupCard } from '../../domain/questionBank.ts'
import { paperBrowseOpenUrl, paperSliceUrl, requestPaperBrowseOpen, type PaperBrowseTarget } from '../../auth/paperBrowseBoot.ts'
import type { AuthLease } from '../../auth/session.ts'
import { ApiError, apiErrorFromResponse } from '../../services/httpClient.ts'
import { parseCurrentDraftPaperSummary } from '../../services/draftPapers.ts'
import { onPaperPublicationChange } from './paperPublicationNotice.ts'
import { parseScreenConsumption, type WholePaperConsumption } from '../paper-intelligence/canonicalConsumptionClient.ts'
import type { PaperFigureManifestEntry, ReviewedReadingChoiceAnalysisV1 } from '../paper-intelligence/paperAssetSurfaceAdapter.ts'
import type { ReviewedSevenChoicesAnalysisV1 } from '../paper-intelligence/sevenChoicesSurfaceAdapter.ts'

type PaperOpenPayload = {
  actorScope?: { authMode?: unknown; userId?: unknown; role?: unknown; accountKind?: unknown }
  draftSummary?: unknown
  groupCards?: unknown
  pdfInventory?: unknown
  productReview?: unknown
  asset: PaperAssetV1
  assetBase: string
  consumption: unknown
  figures: PaperFigureManifestEntry[]
  legacyAnalysis: {
    'reading-choice-analysis-v1.json'?: ReviewedReadingChoiceAnalysisV1 | null
    'seven-choices-analysis-v1.json'?: ReviewedSevenChoicesAnalysisV1 | null
  }
}

export type PaperBrowseOpenData = {
  draftSummary: { id: string; count: number } | null | undefined
  groupCards: QuestionGroupCard[]
}

function readOpenData(payload: PaperOpenPayload): PaperBrowseOpenData {
  let draftSummary
  if (Object.hasOwn(payload, 'draftSummary')) {
    try { draftSummary = parseCurrentDraftPaperSummary(payload.draftSummary) }
    catch { /* Unavailable summary must not prevent reading the paper. */ }
  }
  const cards = Array.isArray(payload.groupCards) ? payload.groupCards as QuestionGroupCard[] : []
  const groups = payload.asset.content.groups
  const groupCards = cards.filter(card => card && typeof card.id === 'string' && Object.hasOwn(groups, card.id)
    && card.canonicalPaperId === payload.asset.paper.paperId && typeof card.paperName === 'string'
    && typeof card.canAddToDraftPaper === 'boolean'
    && ['add', 'in_current_draft', 'disabled'].includes(card.draftPaperButtonState))
  return { draftSummary, groupCards }
}

export async function loadPaperBrowseOpen(
  target: PaperBrowseTarget,
  lease: AuthLease,
  signal: AbortSignal,
  bootResponse?: Promise<Response>,
) {
  const url = paperBrowseOpenUrl(target)
  const expectedAccountKind = lease.user ? (lease.user.accountKind ?? 'human') : null
  const read = async (responsePromise: Promise<Response>) => {
    const response = await responsePromise
    signal.throwIfAborted()
    if (!response.ok) throw await apiErrorFromResponse(response)
    const decoded = await decodePaperBrowseOpen(response, target, signal)
    signal.throwIfAborted()
    const payload = decoded.payload as PaperOpenPayload
    const scope = payload.actorScope
    return scope?.authMode === lease.authMode && scope.userId === (lease.user?.id ?? null)
      && scope.role === (lease.user?.role ?? null) && scope.accountKind === expectedAccountKind
      ? { payload, byteLength: decoded.byteLength } : null
  }
  const request = () => requestPaperBrowseOpen(url, signal, ['/api/auth/me'])
  signal.throwIfAborted()
  const first = await read(bootResponse ?? request())
  // The speculative requests may have crossed a cookie change. Only the
  // startup response gets a single recovery read under the confirmed lease.
  signal.throwIfAborted()
  const decoded = first ?? (bootResponse ? await read(request()) : null)
  if (!decoded) throw new ApiError(409, 'Paper open actor scope does not match the confirmed session', 'PAPER_BROWSE_SCOPE_MISMATCH')
  const { payload, byteLength } = decoded
  return {
    byteLength,
    sourceAsset: payload.asset,
    canonicalConsumption: parseScreenConsumption(payload.consumption, target.paperId),
    resolvedBase: payload.assetBase,
    loadedFigures: payload.figures,
    readingAnalysis: payload.legacyAnalysis['reading-choice-analysis-v1.json'] ?? null,
    sevenChoicesAnalysis: payload.legacyAnalysis['seven-choices-analysis-v1.json'] ?? null,
    readyUrl: url,
    usedBootResponse: Boolean(first && bootResponse),
    openData: readOpenData(payload),
    pdfInventory: payload.pdfInventory,
    productReview: payload.productReview,
  }
}

function sameActor(payload: PaperOpenPayload, lease: AuthLease) {
  const expectedAccountKind = lease.user ? (lease.user.accountKind ?? 'human') : null
  const scope = payload.actorScope
  return scope?.authMode === lease.authMode && scope.userId === (lease.user?.id ?? null)
    && scope.role === (lease.user?.role ?? null) && scope.accountKind === expectedAccountKind
}

/**
 * BUB-325: only the given Groups of one published paper, for the draft sheet.
 * The server validates the whole publication before cutting the slice; the
 * slice gets the sheet's own check (assertScreenSlice), not the paper page's
 * whole-paper check, which a slice cannot pass.
 */
export async function loadPaperSlice(paperId: string, groupIds: ReadonlyArray<string>, lease: AuthLease, signal: AbortSignal,
  bootResponse?: Promise<Response>) {
  const url = paperSliceUrl(paperId, groupIds)
  const read = async (responsePromise: Promise<Response>) => {
    const response = await responsePromise
    signal.throwIfAborted()
    if (!response.ok) throw await apiErrorFromResponse(response)
    const decoded = await decodePaperBrowseOpen(response, { paperId }, signal)
    signal.throwIfAborted()
    const payload = decoded.payload as PaperOpenPayload & { slice?: { groupIds?: unknown } }
    return sameActor(payload, lease) ? { payload, byteLength: decoded.byteLength } : null
  }
  const request = () => requestPaperBrowseOpen(url, signal)
  signal.throwIfAborted()
  const first = await read(bootResponse ?? request())
  // A startup slice may have crossed a cookie change: one recovery read under
  // the confirmed lease, as for the paper page's startup open.
  signal.throwIfAborted()
  const decoded = first ?? (bootResponse ? await read(request()) : null)
  if (!decoded) throw new ApiError(409, 'Paper slice actor scope does not match the confirmed session', 'PAPER_BROWSE_SCOPE_MISMATCH')
  const { payload } = decoded
  const sliceGroupIds = payload.slice?.groupIds
  if (!Array.isArray(sliceGroupIds) || sliceGroupIds.length !== groupIds.length
    || groupIds.some(groupId => !sliceGroupIds.includes(groupId))) {
    throw new ApiError(409, 'Paper slice does not carry the requested groups', 'PAPER_BROWSE_SLICE_INVALID')
  }
  return {
    byteLength: decoded.byteLength,
    usedBootResponse: Boolean(first && bootResponse),
    sourceAsset: payload.asset,
    canonicalConsumption: assertScreenSlice(payload.consumption as WholePaperConsumption, paperId, groupIds),
    resolvedBase: payload.assetBase,
    loadedFigures: payload.figures,
    readingAnalysis: payload.legacyAnalysis['reading-choice-analysis-v1.json'] ?? null,
    sevenChoicesAnalysis: payload.legacyAnalysis['seven-choices-analysis-v1.json'] ?? null,
  }
}

// BUB-325: the draft workbench draws its sheet from slices and redraws it on
// every edit. A reorder asks for the same groups of each source paper again,
// so keep the decoded slices of the confirmed session and reuse them. Keyed by
// paper and the set of groups (a slice does not depend on their order). A
// failed read is dropped, so the next edit asks again.
type PaperSlice = Awaited<ReturnType<typeof loadPaperSlice>>
const SLICE_CACHE_LIMIT = 24
let sliceCacheLease: AuthLease | null = null
const sliceCache = new Map<string, Promise<PaperSlice>>()

export function cachedPaperSlice(paperId: string, groupIds: ReadonlyArray<string>, lease: AuthLease, signal: AbortSignal) {
  if (sliceCacheLease !== lease) {
    sliceCache.clear()
    sliceCacheLease = lease
  }
  const key = JSON.stringify([paperId, [...groupIds].sort()])
  let read = sliceCache.get(key)
  if (read) {
    // Most recently used last.
    sliceCache.delete(key)
    sliceCache.set(key, read)
  } else {
    read = loadPaperSlice(paperId, groupIds, lease, lease.generation)
    sliceCache.set(key, read)
    const settled = read
    settled.catch(() => {
      if (sliceCache.get(key) === settled) sliceCache.delete(key)
    })
    while (sliceCache.size > SLICE_CACHE_LIMIT) sliceCache.delete(sliceCache.keys().next().value!)
  }
  return abortable(read, signal)
}

// A paper's publication changed (edited or published here or in another tab):
// drop its slices, as App does for the paper page's prefetch.
onPaperPublicationChange(invalidatePaperSlices)

function invalidatePaperSlices(paperId: string) {
  for (const key of [...sliceCache.keys()]) {
    if ((JSON.parse(key) as [string, string[]])[0] === paperId) sliceCache.delete(key)
  }
}

function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted()
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason)
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort))
  })
}
