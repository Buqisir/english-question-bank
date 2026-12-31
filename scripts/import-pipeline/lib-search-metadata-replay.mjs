// Search metadata carries values the program computes from the reviewed text and the effective answers
// (word counts, grammar answer forms). A repair replays the writer's own fields on the repaired bundle.
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { loadNck1ReviewSource } from '../../server/import-review/revisionProjection.mjs'
import { finalizePublicSearchMetadata } from '../../server/paper-import-ai/publicSearchMetadata.mjs'
import { projectEffectiveAnswers } from '../../server/paper-import/answerCorrections.mjs'
import { stableStringify } from '../../shared/paper-canonical/stable.mjs'
import { importLocalReviewCandidate } from './review.mjs'

export const SEARCH_METADATA_FILE = 'public-search-metadata-v1.json'
const pick = (object, keys) => Object.fromEntries(keys.filter(key => Object.hasOwn(object, key)).map(key => [key, object[key]]))
const AUTHORED_QUESTION_KEYS = {
  reading: ['questionId', 'similarityProfile'],
  'seven-choices': ['questionId', 'positionFacet', 'roleFacet', 'primaryMechanismFacet'],
  cloze: ['questionId', 'pos', 'signatureFacet'],
  'grammar-fill': ['questionId', 'facetKey', 'role', 'similarityProfile', 'contextParagraphIds'],
}
// The writer's fields of a finalized sidecar (keywords/gist from the summary writer ride along).
export function authoredSearchMetadata(sidecar) {
  return { groups: sidecar.groups.map(group => {
    const metadata = group.metadata ?? {}
    const keys = AUTHORED_QUESTION_KEYS[group.family]
    return { ...pick(group, ['groupId', 'family', 'topicLabels', 'genre', 'keywords', 'gist']),
      metadata: keys ? { ...pick(metadata, ['slot']), questions: (metadata.questions ?? []).map(question => pick(question, keys)) } : metadata }
  }) }
}

// Answers count as the Owner corrected them: a blank whose key went from "a" to "featuring" is a -ing blank.
export function replayedSearchMetadata(sidecar, { materialization, answerCorrections, sourceDigest, candidateDigest }) {
  return finalizePublicSearchMetadata({ authored: authoredSearchMetadata(sidecar),
    materialization: projectEffectiveAnswers(materialization, answerCorrections), sourceDigest, candidateDigest })
}

// Rewrites the bundle's sidecar in place; true when its bytes changed.
export function replaySearchMetadata(bundle) {
  const file = path.join(bundle, SEARCH_METADATA_FILE)
  if (!existsSync(file)) return false
  const bytes = readFileSync(file, 'utf8')
  const loaded = loadNck1ReviewSource(bundle)
  const { candidate } = importLocalReviewCandidate(bundle, loaded)
  let replayed
  try {
    replayed = replayedSearchMetadata(JSON.parse(bytes), { materialization: loaded.materialization,
      answerCorrections: loaded.answerCorrections, sourceDigest: candidate.source.sha256, candidateDigest: candidate.candidateDigest })
  } catch (error) {
    throw new Error(`${SEARCH_METADATA_FILE} 和改后的正文或答案对不上，考点分类要先重写：${error.message}`, { cause: error })
  }
  const text = `${stableStringify(replayed)}\n`
  if (text === bytes) return false
  writeFileSync(file, text)
  return true
}
