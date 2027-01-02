// BUB-554: reads and checks one paper's sealed answer source off the serving thread and
// returns only what a booklet prints. The source documents (up to 29 MB a paper) stay here.
import { parentPort } from 'node:worker_threads'
import { loadSourceReferencePublication } from './sourceReferencePublication.mjs'
import { assertAnswerMaterialization } from './verifiedAnswerSource.mjs'

parentPort.on('message', ({ id, paperAssetsDir, plan }) => {
  try {
    const source = loadSourceReferencePublication({ paperAssetsDir, plan })
    assertAnswerMaterialization(source.materialization, source.sourceInput, source.authorityRef)
    const { canonicalPlan, paperName, materialization, sourceReferences, reviewedEssays, sourceDigest, candidateDigest, answerCorrections } = source
    parentPort.postMessage({ id, source: { canonicalPlan, paperName, materialization, sourceReferences,
      ...(reviewedEssays === undefined ? {} : { reviewedEssays }), sourceDigest, candidateDigest, answerCorrections } })
  } catch (error) {
    parentPort.postMessage({ id, error: { message: error?.message || String(error), ...(error?.code ? { code: error.code } : {}) } })
  }
})
