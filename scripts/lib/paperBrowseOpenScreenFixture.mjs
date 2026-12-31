import { preparePaperBrowseOpenBody } from '../../server/paper-browse/paperBrowseMedia.mjs'
import { sha256 } from '../../shared/paper-canonical/stable.mjs'

export const paperBrowseOpenScreenRoute = '**/api/paper-browse/open?*'

// Compiler/Review Screen fixtures do not always represent a committed release.
// Supply the missing outer publication identity while retaining every explicit
// identity and every failure injected by the fixture.
export async function fulfillPaperBrowseOpenScreen(route, { asset, consumption, legacyAnalysis = {}, figures = [], version, status = 200,
  actorScope = { authMode: 'open', userId: null, role: null, accountKind: null },
  draftSummary, groupCards, pdfInventory, productReview,
}) {
  if (status !== 200) return route.fulfill({ status, json: consumption })
  const query = new URL(route.request().url()).searchParams
  const paperId = query.get('paperId')
  const reviewRevision = query.get('reviewRevision')
  const sourceAssetVersion = consumption.sourceAssetVersion ?? asset.paper.assetVersion
  const publicationVersion = reviewRevision ? null : version ?? `v${sourceAssetVersion}`
  const publicationDigest = reviewRevision ? null : consumption.publicationDigest
    ?? sha256(`Screen fixture: ${paperId}, ${publicationVersion}`)
  const screen = reviewRevision ? consumption : { ...consumption, sourceAssetVersion, publicationDigest }
  const payload = { paperId, version: publicationVersion, reviewRevision, consumerId: 'screen', actorScope,
    sourceAssetVersion: reviewRevision ? (consumption.sourceAssetVersion ?? null) : sourceAssetVersion,
    publicationDigest, consumption: screen, asset, figures, legacyAnalysis,
    draftSummary, groupCards, pdfInventory, productReview,
    assetBase: reviewRevision ? `/api/import-review-preview/revisions/${encodeURIComponent(reviewRevision)}/asset`
      : `/paper-assets/${paperId}/versions/${publicationVersion}` }
  const body = preparePaperBrowseOpenBody(payload)
  return body ? route.fulfill({ status, contentType: body.headers.get('content-type'), body: Buffer.from(await body.arrayBuffer()) })
    : route.fulfill({ status, json: payload })
}

export function routePaperBrowseOpenScreen(page, fixture) {
  return page.route(paperBrowseOpenScreenRoute, route => fulfillPaperBrowseOpenScreen(route, fixture()))
}
