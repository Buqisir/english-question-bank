import { decodePaperBrowseOpen } from '../../../../shared/paper-browse/mediaTransport.mjs'
import type { PaperAssetV1 } from '../../domain/paperAsset.ts'
import { apiErrorFromResponse, apiFetch } from '../../services/httpClient.ts'
import { parseScreenConsumption } from '../paper-intelligence/canonicalConsumptionClient.ts'
import type { PaperFigureManifestEntry, ReviewedReadingChoiceAnalysisV1 } from '../paper-intelligence/paperAssetSurfaceAdapter.ts'
import type { ReviewedSevenChoicesAnalysisV1 } from '../paper-intelligence/sevenChoicesSurfaceAdapter.ts'

type PaperOpenPayload = {
  asset: PaperAssetV1
  assetBase: string
  consumption: unknown
  figures: PaperFigureManifestEntry[]
  legacyAnalysis: {
    'reading-choice-analysis-v1.json'?: ReviewedReadingChoiceAnalysisV1 | null
    'seven-choices-analysis-v1.json'?: ReviewedSevenChoicesAnalysisV1 | null
  }
}

export function paperBrowseOpenUrl(target: { paperId: string; reviewRevision?: string | null }) {
  const params = new URLSearchParams({ paperId: target.paperId })
  if (target.reviewRevision) params.set('reviewRevision', target.reviewRevision)
  return `/api/paper-browse/open?${params}`
}

export async function loadPaperBrowseOpen(
  target: { paperId: string; reviewRevision?: string | null },
  signal: AbortSignal,
  url = paperBrowseOpenUrl(target),
) {
  const response = await apiFetch(url, { signal })
  if (!response.ok) throw await apiErrorFromResponse(response)
  const decoded = await decodePaperBrowseOpen(response, target, signal)
  const payload = decoded.payload as PaperOpenPayload
  return {
    sourceAsset: payload.asset,
    canonicalConsumption: parseScreenConsumption(payload.consumption, target.paperId),
    resolvedBase: payload.assetBase,
    loadedFigures: payload.figures,
    readingAnalysis: payload.legacyAnalysis['reading-choice-analysis-v1.json'] ?? null,
    sevenChoicesAnalysis: payload.legacyAnalysis['seven-choices-analysis-v1.json'] ?? null,
    figuresByIndex: decoded.figuresByIndex,
    readyUrl: url,
  }
}
