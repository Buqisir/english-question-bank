// A sidecar may declare that the whole answer document holds no writing samples, with an independent review
// of its pages (sourceReferenceWholeDocumentAbsence.mjs). The review names a digest that also covers the
// materialization, so any repair of the paper leaves it stale. The reviewer read the answer pages only: while
// those pages, their OCR and both writing tasks stay as they were, the finding still stands and is carried over.
import { isDeepStrictEqual } from 'node:util'
import { wholeDocumentAbsenceSubject } from '../../server/paper-import/sourceReferenceWholeDocumentAbsence.mjs'

// What a repair of the question side may change. Everything else in the reviewed subject is about the answer document.
const REPAIRED = ['sourceDigest', 'candidateDigest', 'materializationDigest']
const writingTasks = materialization => materialization.groups.filter(group => group.writingTask).map(({ groupId, writingTask }) => ({ groupId, writingTask }))

/**
 * `before` and `after` are { sidecar, materialization, sourceInput, sourceDigest, candidateDigest }; the digests in
 * `after.sidecar` are already those of the repaired paper. Returns null without such a declaration, otherwise the
 * record for the receipt; throws when the review cannot be carried over.
 */
export function carryAbsenceReview(before, after) {
  if (!before.sidecar?.wholeDocumentWritingAbsence) return null
  const attempt = (what, run) => {
    try { return run() } catch (error) { throw new Error(`「整份答案卷没有写作范文」的独立复核不能沿用，要重新复核：${what}（${error.message}）`, { cause: error }) }
  }
  const old = attempt('返修前就对不上', () => wholeDocumentAbsenceSubject(before))
  const next = attempt('返修后的检查没过', () => wholeDocumentAbsenceSubject({ ...after, requireReview: false }))
  attempt('复核过的内容变了', () => {
    const moved = [...new Set([...Object.keys(old.subject), ...Object.keys(next.subject)])]
      .filter(key => !REPAIRED.includes(key) && !isDeepStrictEqual(old.subject[key], next.subject[key]))
    if (!isDeepStrictEqual(writingTasks(before.materialization), writingTasks(after.materialization))) moved.push('writingTask')
    if (moved.length) throw new Error(moved.join('、'))
  })
  const sidecar = structuredClone(after.sidecar)
  const { review } = sidecar.wholeDocumentWritingAbsence
  review.reviewedSubjectDigest = next.subjectDigest
  attempt('换上新摘要后没过', () => wholeDocumentAbsenceSubject({ ...after, sidecar }))
  return { kind: 'carried-over', newReview: false, reviewerSessionId: review.reviewerSessionId,
    subjectDigestBefore: old.subjectDigest, subjectDigestAfter: next.subjectDigest,
    basis: '沿用原来的独立复核，没有重新复核：答案卷各页、OCR 证据和确认、两道写作题都和返修前一样，只有材料摘要变了' }
}
