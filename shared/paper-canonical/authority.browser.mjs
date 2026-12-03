import data from 'virtual:eqb-paper-contracts'

export const { canonicalAuthorityRef, paper2026ISuccessorCandidateAuthorityRef } = data
const byDigest = new Map(data.authorities.map(closure => [closure.authorityRef.manifestDigest, closure]))

export function authorityRefForManifestDigest(digest) {
  return byDigest.get(digest)?.authorityRef ?? null
}

export function authorityArtifactDigest(closure, id) {
  return closure?.artifactDigests?.[id] ?? null
}

export function resolveCanonicalAuthority(ref) {
  const closure = byDigest.get(ref?.manifestDigest)
  if (!closure || closure.authorityRef.manifestId !== ref.manifestId
    || closure.authorityRef.manifestVersion !== ref.manifestVersion) {
    return { ok: false, issues: [{
      code: 'AUTHORITY_UNAVAILABLE', path: '$.authority',
      message: 'Unknown, missing, or digest-mismatched manifest',
    }] }
  }
  return { ok: true, closure }
}

export const closureAdmitsInImageOptionLabelMeasurements = closure => closure?.inImageOptionLabelMeasurements === true
export const closureAdmitsReadingStemFigures = closure => closure?.readingStemFigures === true

export const authorityAdmitsApplicationDrawingArea = ref =>
  resolveCanonicalAuthority(ref).closure?.applicationDrawingArea === true

export const authorityAdmitsApplicationPromptFigures = ref =>
  resolveCanonicalAuthority(ref).closure?.applicationPromptFigures === true

export const authorityAdmitsMultipleWritingNotices = ref =>
  resolveCanonicalAuthority(ref).closure?.multipleWritingNotices === true
