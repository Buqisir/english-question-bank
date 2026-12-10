import { validateNck1SourceMaterialization } from '../../shared/paper-canonical/nck1SourceMaterialization.mjs'

// An explicit Agent edit, like the existing source-presentation edits. It does
// not rewrite producer receipts, resolve other review issues or confirm a Candidate.
export function confirmMaterializationWritingGivens(materialization, { groupId, givenBlockRefs, confirmed }) {
  if (confirmed !== true) throw new Error('Writing givens require explicit Agent confirmation')
  if (!/^nck1-source-materialization-v(?:[1-9]|1[0126])$/u.test(materialization?.schemaVersion)) {
    throw new Error(`Unsupported materialization schema: ${materialization?.schemaVersion}`)
  }
  const result = structuredClone(materialization)
  const groups = result.groups?.filter(group => group.groupId === groupId) || []
  if (groups.length !== 1 || groups[0].family !== 'application-writing' || !groups[0].writingTask) {
    throw new Error('Writing givens require exactly one application-writing group')
  }
  if (!Array.isArray(givenBlockRefs) || !givenBlockRefs.length) {
    throw new Error('Writing givens require the complete ordered source block IDs')
  }
  if (!['nck1-source-materialization-v8', 'nck1-source-materialization-v9', 'nck1-source-materialization-v10', 'nck1-source-materialization-v11', 'nck1-source-materialization-v12', 'nck1-source-materialization-v16'].includes(result.schemaVersion)) result.schemaVersion = 'nck1-source-materialization-v7'
  groups[0].writingTask.givenBlockRefs = [...givenBlockRefs]
  // The confirmation is the answer to the producer's own ambiguity issue for this group; leaving
  // it in place made the command refuse the very stop that sends the Agent here (2026-12-10,
  // 太原 2025 二模 端到端实跑). Every other issue still blocks.
  if (groups[0].slotId === 'writing.application' && Array.isArray(result.issues)) {
    result.issues = result.issues.filter(item => !(/^NCK1_(?:OCR|DOCX|PDF)_WRITING_SKELETON_AMBIGUOUS$/u.test(item?.code)
      && item.path === 'groups.writing.application.writingTask.givenSkeleton'))
  }
  const issues = validateNck1SourceMaterialization(result, { allowMultipleApplicationNotices: true })
  if (issues.length) throw new Error(`Confirmed writing givens are invalid: ${JSON.stringify(issues)}`)
  return result
}
