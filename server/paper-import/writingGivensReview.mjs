// ADR-0032: writing-givens review overlay. The notice promises printed text for an application writing
// box, only the original answer sheet carried it, and the prompt settles it: a title it states word
// for word, or a letter's salutation and ending composed from the names it gives. The overlay points
// at those prompt ranges. Text the Owner found and supplied is the other kind: stored as typed, with
// `ownerRef` naming where the Owner gave it. The materialization bytes never change; this file binds them by digest,
// and one bad group rejects the whole file. A paper whose sources DO carry the fixed text uses
// `ocr-proofread.mjs writing-givens` instead; one group can never use both.
//
// `placed` (BUB-615) is for a box that does carry fixed text: the reviewed role of every printed line,
// when the import put a line in the wrong half of the box or stored several lines as one. It names the
// source paragraph (and the line inside it) and never holds text. `role: 'prompt'` gives a whole source
// paragraph back to the prompt when the original prints it there, above the writing room (BUB-655:
// a vocabulary note after 注意 was stored as the box's title).
import { blockText, givenPlacement, PROMPT_GIVENS, settledGivenText } from '../../shared/paper-canonical/applicationPromptGivens.mjs'
import { exactKeys, sha256 } from '../../shared/paper-canonical/stable.mjs'

export const WRITING_GIVENS_REVIEW_FILE = 'writing-givens-review-v1.json'
export const WRITING_GIVENS_REVIEW_SCHEMA_VERSION = 'writing-givens-review-v1'
export const WRITING_GIVENS_REVIEW_INPUT_KEY = 'writing_givens_review'

const PROMPT_LINE = 'prompt'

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
    const placed = Object.hasOwn(entry ?? {}, 'placed')
    if (!exactKeys(entry, ['groupId', placed ? 'placed' : 'givens', 'reason']) || !nonempty(groupId) || !nonempty(entry.reason)) {
      fail('G1.shape', 'group must be { groupId, givens, reason } or { groupId, placed, reason }')
    }
    if (seen.has(groupId)) fail('G2.unique', 'group repeats')
    seen.add(groupId)
    const groups = (materialization.groups ?? []).filter(group => group.groupId === groupId)
    if (groups.length !== 1 || groups[0].family !== 'application-writing' || !groups[0].writingTask) {
      fail('G3.group', 'not exactly one application-writing group')
    }
    if (placed) {
      if (!groups[0].writingTask.givenSkeleton?.length) fail('G5.empty', 'the materialization carries no fixed text to place')
      const lines = entry.placed
      if (!Array.isArray(lines) || !lines.length || !lines.every(line => (givenPlacement(line?.role) || (line?.role === PROMPT_LINE && !Object.hasOwn(line, 'line')))
        && (Object.hasOwn(line, 'line') ? exactKeys(line, ['blockId', 'line', 'role']) && Number.isInteger(line.line) && line.line >= 0
          : exactKeys(line, ['blockId', 'role']))
        && groups[0].blocks.some(block => block.blockId === line.blockId && block.source))
        || new Set(lines.map(line => `${line.blockId}#${line.line ?? ''}`)).size !== lines.length) {
        fail('L1.shape', 'placed must be { blockId, role } or { blockId, line, role } on source paragraphs of the group, each once')
      }
      if (lines.some((line, index) => line.role === PROMPT_LINE && index > 0 && lines[index - 1].role !== PROMPT_LINE)) {
        fail('L2.prompt', 'lines given back to the prompt come before every line of the box')
      }
      continue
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
  for (const { groupId, givens, placed } of groups) {
    const fail = (rule, message) => { throw rejection(rule, message, groupId) }
    const group = source.groups.find(candidate => candidate.groupId === groupId)
    const variant = group?.variant
    if (placed) {
      placeGivenLines(source, group, placed, observe, fail)
      continue
    }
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

/** The printed lines of a paragraph block, each with its own inlines. */
function printedLines(block) {
  const lines = [[]]
  for (const inline of block.inlines) {
    for (const [index, text] of (inline.text ?? '').split('\n').entries()) {
      if (index) lines.push([])
      lines.at(-1).push({ ...inline, text })
    }
  }
  return lines.map(inlines => inlines.filter(inline => inline.text)).filter(inlines => inlines.some(inline => inline.text.trim()))
}

// The parts are rebuilt from the same source paragraphs: every fixed-text paragraph stays, in source
// order, and a paragraph that glued several printed lines becomes one paragraph per line.
// Paragraphs given back to the prompt join it whole, where they already stand.
function placeGivenLines(source, group, placed, observe, fail) {
  const variant = group?.variant
  const parts = variant?.givenSkeleton?.parts
  if (variant?.family !== 'application-writing' || variant.givenSkeleton?.presence !== 'provided' || parts.some(part => part.source !== undefined)) {
    fail('C3.box', 'the derived writing box holds no source text to place')
  }
  const blocks = new Map(group.content.blocks.map(block => [block.nodeId, block]))
  const wanted = parts.flatMap(({ blockRef }) => {
    const lines = printedLines(blocks.get(blockRef))
    return lines.length > 1 ? lines.map((inlines, line) => ({ blockRef, line, inlines })) : [{ blockRef }]
  })
  if (wanted.length !== placed.length || wanted.some((line, index) => line.blockRef !== placed[index].blockId || line.line !== placed[index].line)) {
    fail('C4.lines', `placed must name the ${wanted.length} printed lines of the box, once each and in source order`)
  }
  const old = new Map(parts.map(part => [part.blockRef, source.observations.find(observation => observation.observationId === part.authorityAssertionRef)]))
  if ([...old.values()].includes(undefined)) fail('C3.box', 'a fixed-text part has no observation')
  source.observations = source.observations.filter(observation => ![...old.values()].includes(observation))
  const returned = placed.filter(({ role }) => role === PROMPT_LINE).map(({ blockId }) => blockId)
  // What an answer box prints for the student is English: a title, 「Dear Smith,」, 「Li Hua」.
  if (returned.some(blockId => !/\p{Script=Han}/u.test(blockText(blocks.get(blockId))))) {
    fail('C5.prompt', 'only a line with Chinese in it can go back to the prompt; an English line belongs to the box')
  }
  if (returned.length) {
    for (const block of group.content.blocks) if (returned.includes(block.nodeId)) delete block.role
    const prompt = new Set([...variant.promptBlockRefs, ...returned])
    variant.promptBlockRefs = group.content.blocks.map(block => block.nodeId).filter(id => prompt.has(id))
    variant.contentRequirements.push(...returned.map((blockId, index) => ({
      requirementId: `requirement:${group.groupId}:${variant.contentRequirements.length + index + 1}`,
      contentRef: { blockId, inlineNodeIds: blocks.get(blockId).inlines.map(inline => inline.nodeId).filter(Boolean) } })))
  }
  if (returned.length === placed.length) {
    const absenceRef = `observation:application:${group.groupId}:answer-region-empty`
    observe(absenceRef, 'application_answer_region_absence', { groupId: group.groupId, answerRegionRef: 'writing.application-box' },
      variant.promptBlockRefs[0], old.get(returned[0]))
    variant.givenSkeleton = { presence: 'none', answerRegionAbsenceAssertionRef: absenceRef }
    return
  }
  const split = new Map()
  const next = wanted.slice(returned.length).map(({ blockRef, line, inlines }, index) => {
    const { role } = placed[returned.length + index]
    const nodeId = line === undefined ? blockRef : `${blockRef}:line-${line + 1}`
    if (line !== undefined) {
      const block = { ...blocks.get(blockRef), nodeId,
        inlines: inlines.map((inline, part) => ({ ...inline, ...(inline.nodeId ? { nodeId: `${inline.nodeId}:line-${line + 1}${part ? `-${part + 1}` : ''}` } : {}) })) }
      if (block.role === 'title' && role !== 'title') delete block.role
      split.set(blockRef, [...(split.get(blockRef) ?? []), block])
    }
    const part = { givenPartId: `given-part:${group.groupId}:${index + 1}`, role, placement: givenPlacement(role), blockRef: nodeId }
    const authorityAssertionRef = `observation:application:${group.groupId}:given:${index + 1}`
    observe(authorityAssertionRef, 'application_given_part', { groupId: group.groupId, ...part }, blockRef, old.get(blockRef))
    return { ...part, authorityAssertionRef }
  })
  group.content.blocks = group.content.blocks.flatMap(block => split.get(block.nodeId) ?? [block])
  variant.givenSkeleton = { presence: 'provided', parts: next }
}
