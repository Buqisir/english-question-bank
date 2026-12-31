// The paper detail page (GET /api/import-reviews/papers/:p) needs only these
// projection fields. A full projection also carries source bytes, the Candidate
// compilation and frozen PDF bytes (tens of MB per real paper), so the detail
// route builds it in a worker and only this view crosses back.
// 2026-12-07 incident: a 348-paper serial walk of this route blocked the event
// loop for 2–75 s per paper and kept every full projection resident until the
// 4 GB host OOMed and swap-thrashed.

export const IDENTITY_FIELDS = [
  'paperId', 'reviewKind', 'importProfile', 'sourceSetDigest', 'evidenceDigest', 'reviewStructureDigest',
  'sourceDigest', 'candidateDigest', 'visibleStructureDigest', 'analysisDigest',
  'paragraphSummariesDigest', 'publicSearchMetadataDigest',
]

const DETAIL_FIELDS = [
  'sourceVisuals', 'sourceProvenance', 'listeningReview', 'ocrReview', 'ocrCorrectionReport',
  'publicSearchMetadata', 'publicSearchMetadataBytes', 'paragraphSummaries',
]

export function projectionDetailView(projection) {
  const view = { detailView: true }
  for (const key of [...IDENTITY_FIELDS, ...DETAIL_FIELDS]) {
    if (Object.hasOwn(projection, key)) view[key] = projection[key]
  }
  // paperDetail drops encodedBytes from each derivation; drop them here so the
  // media bytes never leave the worker.
  if (Object.hasOwn(projection, 'mediaDerivations')) {
    view.mediaDerivations = (projection.mediaDerivations || []).map(({ source, candidate, ...derivation }) => ({
      ...derivation,
      source: { ...source, encodedBytes: undefined },
      ...(candidate ? { candidate: { ...candidate, encodedBytes: undefined } } : {}),
    }))
  }
  if (projection.consumption) view.consumption = { visibleStructure: projection.consumption.visibleStructure }
  if (projection.materialization) view.materialization = { groups: projection.materialization.groups }
  return view
}
