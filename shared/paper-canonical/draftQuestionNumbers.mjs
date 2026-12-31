import { digestJson } from './stable.mjs'

// DP2-SPEC-3 (docs/cuts/draft-paper-v2/spec.md section 1, BUB-320): a teacher
// draft numbers every Canonical Question from 1, continuously, in draft order
// and, inside a Group, in that Group's Question order. The 学生卷 print
// (server/print-renderer.mjs) and the draft sheet on screen (BUB-325,
// app/src/features/paper-browse/paperSheetComposite.ts) both number through
// this module, so the screen and the PDF cannot drift apart.
//
// A listening Group keeps its source lead number (sourceLeadQuestionNo) so its
// short or long-form chrome and the 「听第 N 段材料」 ordinal stay source-keyed
// (projectListeningGroupPresentation); only the cue's 「回答第 X 至 Y 题」 range
// follows the draft numbers.

/** The next `questionIds.length` numbers from `firstNumber`, keyed by Question id. */
export function draftQuestionNumberById(questionIds, firstNumber) {
  if (!Number.isInteger(firstNumber) || firstNumber < 1) throw new Error('Draft question numbers start at a positive integer')
  return new Map(questionIds.map((questionId, index) => [questionId, firstNumber + index]))
}

function draftNumber(numberById, questionId) {
  const number = numberById.get(questionId)
  if (!Number.isInteger(number)) throw new Error(`Draft question number missing for ${questionId}`)
  return number
}

/** A projected Canonical Group (questions[].questionNo) with the draft numbers. */
export function renumberDraftCanonicalGroup(group, numberById) {
  return {
    ...group,
    ...(group.groupType === 'listening'
      ? { sourceLeadQuestionNo: group.sourceLeadQuestionNo ?? group.questions[0]?.questionNo }
      : {}),
    questions: group.questions.map((question) => ({ ...question, questionNo: draftNumber(numberById, question.questionId) })),
  }
}

/**
 * A Consumption Plan occurrence (numbering[].number, and questions[].number
 * where the family carries it) with the draft numbers, before it is projected.
 */
export function renumberDraftOccurrence(occurrence, numberById) {
  return {
    ...occurrence,
    ...(occurrence.familyContractId === 'listening'
      ? { sourceLeadQuestionNo: occurrence.sourceLeadQuestionNo ?? occurrence.numbering?.[0]?.number }
      : {}),
    numbering: occurrence.numbering.map((entry) => ({ ...entry, number: draftNumber(numberById, entry.questionId) })),
    ...(Array.isArray(occurrence.questions)
      ? { questions: occurrence.questions.map((question) => Object.hasOwn(question, 'number')
        ? { ...question, number: draftNumber(numberById, question.questionId) } : question) }
      : {}),
  }
}

/**
 * A Consumption Plan selection with the draft numbers on every occurrence
 * whose Questions all have one. A renumbered occurrence no longer matches its
 * published digest, so its digest is restamped: the caller must have checked
 * the published digests first (the draft sheet's slices pass assertScreenSlice
 * in shared/paper-browse/paperSlice.mjs on load). The restamped plan stays in
 * the browser; nothing renumbered is ever sent back or stored.
 */
export function renumberDraftSelection(selection, numberById) {
  if (!Array.isArray(selection.projectedOccurrences)) return selection
  const projectedOccurrences = selection.projectedOccurrences.map((occurrence) =>
    Array.isArray(occurrence?.numbering) && occurrence.numbering.length > 0
      && occurrence.numbering.every((entry) => numberById.has(entry.questionId))
      ? renumberDraftOccurrence(occurrence, numberById) : occurrence)
  if (projectedOccurrences.every((occurrence, index) => occurrence === selection.projectedOccurrences[index])) return selection
  return {
    ...selection,
    projectedOccurrences,
    ...(Array.isArray(selection.projectedOccurrenceDigests)
      ? { projectedOccurrenceDigests: selection.projectedOccurrenceDigests.map((entry) => {
        const index = selection.projectedOccurrences.findIndex((occurrence) => occurrence?.groupId === entry?.groupId)
        return index >= 0 && projectedOccurrences[index] !== selection.projectedOccurrences[index]
          ? { ...entry, digest: digestJson(projectedOccurrences[index]) } : entry
      }) }
      : {}),
  }
}
