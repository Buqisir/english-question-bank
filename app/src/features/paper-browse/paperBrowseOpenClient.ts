import { decodePaperBrowseOpen } from '../../../../shared/paper-browse/mediaTransport.mjs'
import type { PaperAssetV1 } from '../../domain/paperAsset.ts'
import { paperBrowseOpenUrl, requestPaperBrowseOpen, type PaperBrowseTarget } from '../../auth/paperBrowseBoot.ts'
import type { AuthLease } from '../../auth/session.ts'
import { ApiError, apiErrorFromResponse } from '../../services/httpClient.ts'
import { parseScreenConsumption } from '../paper-intelligence/canonicalConsumptionClient.ts'
import type { PaperFigureManifestEntry, ReviewedReadingChoiceAnalysisV1 } from '../paper-intelligence/paperAssetSurfaceAdapter.ts'
import type { ReviewedSevenChoicesAnalysisV1 } from '../paper-intelligence/sevenChoicesSurfaceAdapter.ts'

type PaperOpenPayload = {
  actorScope?: { authMode?: unknown; userId?: unknown; role?: unknown; accountKind?: unknown }
  asset: PaperAssetV1
  assetBase: string
  consumption: unknown
  figures: PaperFigureManifestEntry[]
  legacyAnalysis: {
    'reading-choice-analysis-v1.json'?: ReviewedReadingChoiceAnalysisV1 | null
    'seven-choices-analysis-v1.json'?: ReviewedSevenChoicesAnalysisV1 | null
  }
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
      && scope.role === (lease.user?.role ?? null) && scope.accountKind === expectedAccountKind ? payload : null
  }
  const request = () => requestPaperBrowseOpen(url, signal, ['/api/auth/me'])
  signal.throwIfAborted()
  const first = await read(bootResponse ?? request())
  // The speculative requests may have crossed a cookie change. Only the
  // startup response gets a single recovery read under the confirmed lease.
  signal.throwIfAborted()
  const payload = first ?? (bootResponse ? await read(request()) : null)
  if (!payload) throw new ApiError(409, 'Paper open actor scope does not match the confirmed session', 'PAPER_BROWSE_SCOPE_MISMATCH')
  return {
    sourceAsset: payload.asset,
    canonicalConsumption: parseScreenConsumption(payload.consumption, target.paperId),
    resolvedBase: payload.assetBase,
    loadedFigures: payload.figures,
    readingAnalysis: payload.legacyAnalysis['reading-choice-analysis-v1.json'] ?? null,
    sevenChoicesAnalysis: payload.legacyAnalysis['seven-choices-analysis-v1.json'] ?? null,
    readyUrl: url,
    usedBootResponse: Boolean(first && bootResponse),
  }
}
