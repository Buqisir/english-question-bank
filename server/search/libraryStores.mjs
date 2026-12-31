// 全库只有一份的内容索引，以及取用、作废它们的小函数。
import { withPublicationReader, paperHidden, groupHidden } from '../paper-canonical/visibility.mjs'
import { createUnitPackStore } from '../unit-pack/store.mjs'
import { createGrammarSingleBlankStore } from '../grammar-single-blank/store.mjs'
import { createPaperSurfaceAnalysisAvailability } from './paperSurfaceAvailability.mjs'
import { createPaperFacetIndexes, visibleFacetIndex } from './paperFacetIndexes.mjs'
import { paperAssetsDir, unitPackDir, grammarSingleBlankDir } from '../config.mjs'
import { openDatabase } from '../user-data/bankDatabase.mjs'

export const paperSurfaceAnalysisAvailability = createPaperSurfaceAnalysisAvailability({ paperAssetsDir })
// Same staff actor the dictionary index uses for its background reads (otterService.mjs).
export const SIMILAR_VECTOR_BUILD_ACTOR = Object.freeze({ session: Object.freeze({ role: 'owner', accountKind: 'human' }) })
// Reads outside a request (background builds, health check, find-questions index) open their own
// staff reader on a read-only DB: production paper dirs hold only versions/<v>/.
export const runWithStaffReader = action => withPublicationReader(SIMILAR_VECTOR_BUILD_ACTOR, () => openDatabase({ readOnly: true }), { setHeader() {} }, action)
// Teaching facets and the raw index of similar search, one read per paper, built in the background (BUB-559).
export const teachingFacetIndex = createPaperFacetIndexes({ paperAssetsDir, runWithReader: runWithStaffReader })
export const unitPackStore = createUnitPackStore({ rootDir: unitPackDir })
export const grammarSingleBlankStore = createGrammarSingleBlankStore({ paperAssetsDir, rootDir: grammarSingleBlankDir, runWithReader: runWithStaffReader })

export function getPaperSurfaceAnalysisAvailabilityByGroupId() {
  return paperSurfaceAnalysisAvailability.getByGroupId()
}

export function invalidatePaperSurfaceAnalysisAvailability() {
  paperSurfaceAnalysisAvailability.invalidate()
}

export function getTeachingFacetIndex() {
  const index = teachingFacetIndex.getIndex()
  return visibleFacetIndex(index, (id, facets) => !groupHidden(id) && !paperHidden(facets.paperId))
}

export function invalidateTeachingFacetIndex() {
  teachingFacetIndex.invalidate()
}
