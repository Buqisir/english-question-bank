// ADR-0032: writing-givens review overlay. The notice promises printed text for an application writing
// box, only the original answer sheet carried it, and the prompt settles it: a title it states word
// for word, or a letter's salutation and ending composed from the names it gives. The overlay points
// at those prompt ranges. Text the Owner found and supplied is the other kind: stored as typed, with
// `ownerRef` naming where the Owner gave it. The materialization bytes never change; this file binds them by digest,
// and one bad group rejects the whole file. A paper whose sources DO carry the fixed text uses
// `ocr-proofread.mjs writing-givens` instead; one group can never use both.
import { givenPlacement, PROMPT_GIVENS, settledGivenText } from '../../shared/paper-canonical/applicationPromptGivens.mjs'
import { exactKeys, sha256 } from '../../shared/paper-canonical/stable.mjs'

export const WRITING_GIVENS_REVIEW_FILE = 'writing-givens-review-v1.json'
export const WRITING_GIVENS_REVIEW_SCHEMA_VERSION = 'writing-givens-review-v1'
export const WRITING_GIVENS_REVIEW_INPUT_KEY = 'writing_givens_review'

const nonempty = value => typeof value === 'string' && value.trim().length > 0

function rejection(rule, message, groupId = null) {
  return Object.assign(new Error(`Writing givens review${groupId ? ` group ${groupId}` : ''}: rule ${rule}: ${message}`),
    { code: 'WRITING_GIVENS_REVIEW_INVALID', rule, groupId })
}

/** Verify the overlay against the exact materialization it binds; returns its groups. */
export function verifyWritingGivensReview({ reviewBytes, materializationBytes, materialization }) {
  let review
  try { review = JSON.parse(new TextDecoder().decode(reviewBytes)) } catch { throw rejection('R1.json', 'file is not readable JSON') }
  if (!exactKeys(review, ['schemaVersion', 'paperId', 'materializationSha256', 'reviewedBy', 'groups'])
    || review.schemaVersion !== WRITING_GIVENS_REVIEW_SCHEMA_VERSION || review.reviewedBy !== 'import_agent'
    || !Array.isArray(review.groups) || !review.groups.length) {
    throw rejection('R2.envelope', 'closed envelope (schemaVersion, paperId, materializationSha256, reviewedBy import_agent, nonempty groups) is invalid')
  }
  if (review.paperId !== materialization.paperId) throw rejection('R3.paper', `paperId ${review.paperId} is not ${materialization.paperId}`)
  if (review.materializationSha256 !== sha256(materializationBytes)) throw rejection('R3.materialization', 'materialization bytes changed since review')
  const seen = new Set()
  for (const entry of review.groups) {
    const groupId = entry?.groupId
    const fail = (rule, message) => { throw rejection(rule, message, nonempty(groupId) ? groupId : '?') }
    if (!exactKeys(entry, ['groupId', 'givens', 'reason']) || !nonempty(groupId) || !nonempty(entry.reason)) {
      fail('G1.shape', 'group must be { groupId, givens, reason }')
    }
    if (seen.has(groupId)) fail('G2.unique', 'group repeats')
    seen.add(groupId)
    const groups = (materialization.groups ?? []).filter(group => group.groupId === groupId)
    if (groups.length !== 1 || groups[0].family !== 'application-writing' || !groups[0].writingTask) {
      fail('G3.group', 'not exactly one application-writing group')
    }
    if (groups[0].writingTask.givenSkeleton?.length || Object.hasOwn(groups[0].writingTask, 'givenBlockRefs')) {
      fail('G4.owned', 'the materialization already carries fixed text for this box')
    }
    const parts = entry.givens
    if (!Array.isArray(parts) || !parts.length || new Set(parts.map(part => part?.role)).size !== parts.length
      || !parts.every(part => nonempty(part?.text) && (Object.hasOwn(part, 'ownerRef')
        ? exactKeys(part, ['role', 'text', 'ownerRef']) && givenPlacement(part.role) && nonempty(part.ownerRef)
        : exactKeys(part, ['role', 'blockId', 'start', 'end', 'text']) && PROMPT_GIVENS.has(part.role)
          && groups[0].blocks.some(block => block.blockId === part.blockId && block.source)))) {
      fail('P1.shape', 'givens must be { role, blockId, start, end, text } on source paragraphs of the group or { role, text, ownerRef }, one per role')
    }
  }
  return review.groups
}

/**
 * Replace the adapter's empty-region assertion with the reviewed parts. Runs on the derived source,
 * after spelling and paragraph joins, so ranges address the text the paper prints. `observe(id,
 * kind, value, blockId, like)` appends an observation located at that source paragraph.
 */
export function applyWritingGivensReview(source, groups, observe) {
  for (const { groupId, givens } of groups) {
    const fail = (rule, message) => { throw rejection(rule, message, groupId) }
    const group = source.groups.find(candidate => candidate.groupId === groupId)
    const variant = group?.variant
    const absenceRef = variant?.givenSkeleton?.answerRegionAbsenceAssertionRef
    const absence = source.observations.find(observation => observation.observationId === absenceRef)
    if (variant?.family !== 'application-writing' || variant.givenSkeleton?.presence !== 'none' || !absence) {
      fail('C1.box', 'the derived writing box is not empty')
    }
    const blocks = new Map(group.content.blocks.map(block => [block.nodeId, block]))
    const parts = givens.map(({ role, blockId, start, end, text, ownerRef }) => {
      const part = { givenPartId: `given-part:${groupId}:settled-${role}`, role, placement: givenPlacement(role),
        ...(ownerRef ? { source: 'owner_provided', text } : { source: PROMPT_GIVENS.get(role).source, promptRef: { blockRef: blockId, start, end } }) }
      if ((!ownerRef && !variant.promptBlockRefs.includes(blockId)) || settledGivenText(part, blocks) !== text) {
        fail('C2.text', `the ${role} is not what the prompt gives at that range, or not one line of English`)
      }
      const authorityAssertionRef = `observation:application:${groupId}:given:settled-${role}`
      // The Owner's text has no place in the source; its observation sits at the task it belongs to.
      observe(authorityAssertionRef, 'application_given_part', { groupId, ...structuredClone(part), text, ...(ownerRef ? { ownerRef } : {}) },
        blockId ?? variant.promptBlockRefs[0], absence)
      return { ...part, authorityAssertionRef }
    })
    variant.givenSkeleton = { presence: 'provided', parts }
    source.observations.splice(source.observations.indexOf(absence), 1)
  }
}
