// What an answer booklet demands of its source before it prints one answer, and the
// record of sources that already passed it in the answer-source worker (BUB-554).
import { authorityAdmitsMultipleWritingNotices } from '../../shared/paper-canonical/authority.mjs'
import { validateNck1SourceMaterialization } from '../../shared/paper-canonical/nck1SourceMaterialization.mjs'
import { digestJson } from '../../shared/paper-canonical/stable.mjs'
import { deriveNck1AnalyzedPackageBundle } from '../paper-canonical/nck1AnalyzedPackageAdapter.mjs'
import { deepFreezeInPlace } from '../paper-canonical/publicationReuse.mjs'
import { assertSourceReferences } from './sourceReferences.mjs'

export function assertAnswerMaterialization(materialization, sourceInput, authorityRef) {
  if (materialization.documents) {
    const issues = validateNck1SourceMaterialization(materialization, { allowMultipleApplicationNotices: authorityAdmitsMultipleWritingNotices(authorityRef) })
    if (issues.length) throw new Error(`Answer source is invalid: ${issues[0].code}`)
  } else {
    const derived = deriveNck1AnalyzedPackageBundle(sourceInput)
    if (derived.issues.length || digestJson(derived.materialization) !== digestJson(materialization)) {
      throw new Error('Answer source differs from the exact sealed analyzed package')
    }
  }
}

// Keyed by the frozen materialization: a booklet builder receives the source spread into its arguments.
const verifiedSources = new WeakMap()

/** Only for a source the worker returned after running every check below on the same bytes. */
export function rememberVerifiedAnswerSource(source) {
  deepFreezeInPlace(source)
  verifiedSources.set(source.materialization, source)
  return source
}

/** Runs the checks, unless this exact frozen source already passed them in the worker. */
export function assertAnswerSource({ materialization, sourceReferences, sourceDigest, candidateDigest, authorityRef,
  sourceDocuments = null, sourceInput = null, onWarning = null }) {
  const verified = verifiedSources.get(materialization)
  if (verified && verified.sourceReferences === sourceReferences && verified.authorityRef === authorityRef
    && verified.sourceDigest === sourceDigest && verified.candidateDigest === candidateDigest) return
  assertAnswerMaterialization(materialization, sourceInput, authorityRef)
  assertSourceReferences({ sidecar: sourceReferences, materialization, sourceDigest, candidateDigest, sourceDocuments, sourceInput, onWarning })
}
