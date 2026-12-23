import { settledGivenText, settledPartKeys } from './applicationPromptGivens.mjs'
import { exactKeys, isRecordValue } from './stable.mjs'

function issue(code, disposition, path, message) {
  return { code, disposition, path, message }
}

function contentIndex(content) {
  const blocks = new Map()
  const inlineIdsByBlock = new Map()
  for (const block of content?.blocks || []) {
    blocks.set(block?.nodeId, block)
    inlineIdsByBlock.set(block?.nodeId, (block?.inlines || []).map((inline) => inline?.nodeId))
  }
  return { blocks, inlineIdsByBlock }
}

function contentRefIssues(ref, path, promptBlockIds, index) {
  if (
    !isRecordValue(ref)
    || !exactKeys(ref, ['blockId', 'inlineNodeIds'])
    || typeof ref.blockId !== 'string'
    || !Array.isArray(ref.inlineNodeIds)
    || ref.inlineNodeIds.length === 0
    || new Set(ref.inlineNodeIds).size !== ref.inlineNodeIds.length
  ) {
    return [issue('APPLICATION_CONTENT_REF_INVALID', 'incomplete_source', path, 'Application semantic refs require one prompt block and ordered inline identities')]
  }
  const inlineIds = index.inlineIdsByBlock.get(ref.blockId)
  if (
    !promptBlockIds.has(ref.blockId)
    || !inlineIds
    || ref.inlineNodeIds.some((inlineId) => !inlineIds.includes(inlineId))
    || ref.inlineNodeIds.some((inlineId, position) => position > 0 && inlineIds.indexOf(inlineId) <= inlineIds.indexOf(ref.inlineNodeIds[position - 1]))
  ) {
    return [issue('APPLICATION_CONTENT_REF_UNRESOLVED', 'incomplete_source', path, 'Application semantic refs must resolve in source order inside the complete prompt')]
  }
  return []
}

function observationById(sourceCapture, observationId) {
  return sourceCapture?.observations?.find((observation) => observation.observationId === observationId)
}

function contentRefText(ref, index) {
  const block = index.blocks.get(ref?.blockId)
  const selected = new Set(ref?.inlineNodeIds || [])
  return (block?.inlines || []).filter((inline) => selected.has(inline.nodeId)).map((inline) => inline.text || '').join('')
}

// Text that is not source text (ADR-0032): settled by the prompt, or provided by the Owner.
function settledGivenIssues({ part, path, groupId, promptBlockIds, index, sourceCapture, givenPartIds }) {
  const text = settledGivenText(part, index.blocks)
  const observation = observationById(sourceCapture, part.authorityAssertionRef)
  if (!exactKeys(part, settledPartKeys(part))
    || typeof part.givenPartId !== 'string' || givenPartIds.has(part.givenPartId)
    || (part.source !== 'owner_provided' && !promptBlockIds.has(part.promptRef?.blockRef))
    || text === null) {
    return [issue('APPLICATION_GIVEN_PART_INVALID', 'needs_review', path, 'A given part that is not source text must follow the fixed rule for its role on one prompt range, or carry one line the Owner provided')]
  }
  if (observation?.kind !== 'application_given_part'
    || observation.value?.groupId !== groupId
    || observation.value?.givenPartId !== part.givenPartId
    || observation.value?.role !== part.role
    || observation.value?.placement !== part.placement
    || observation.value?.source !== part.source
    || observation.value?.text !== text
    || JSON.stringify(observation.value?.promptRef) !== JSON.stringify(part.promptRef)) {
    return [issue('APPLICATION_GIVEN_PART_UNPROVEN', 'incomplete_source', path, 'Every fixed-text part needs affirmative source authority')]
  }
  return []
}

function validateOpaqueApplicationWritingContract({ content, variant }) {
  const issues = []
  if (
    !isRecordValue(variant)
    || !exactKeys(variant, [
      'family',
      'mode',
      'writingTaskId',
      'sourceTaskType',
      'contentBlockRefs',
      'wordCountTarget',
      'wordCountTargetCertainty',
      'wordCountScope',
      'choiceOwnership',
      'response',
    ])
    || variant.family !== 'application-writing'
    || variant.mode !== 'legacy_opaque'
    || typeof variant.writingTaskId !== 'string'
    || variant.writingTaskId.length === 0
    || variant.sourceTaskType !== 'application'
    || !Number.isInteger(variant.wordCountTarget)
    || variant.wordCountTarget < 1
    || variant.wordCountTargetCertainty !== 'explicit_legacy_field'
    || variant.wordCountScope !== 'unspecified'
  ) {
    return [issue('APPLICATION_OPAQUE_VARIANT_INVALID', 'needs_review', '$.variant', 'Opaque legacy Application Writing preserves only explicit source task metadata')]
  }

  const sourceBlockIds = (content?.blocks || []).map((block) => block?.nodeId)
  if (
    sourceBlockIds.length === 0
    || sourceBlockIds.some((blockId) => typeof blockId !== 'string')
    || !Array.isArray(variant.contentBlockRefs)
    || variant.contentBlockRefs.join('\u0000') !== sourceBlockIds.join('\u0000')
  ) {
    issues.push(issue('APPLICATION_OPAQUE_CONTENT_ORDER_INVALID', 'incomplete_source', '$.variant.contentBlockRefs', 'Opaque legacy Application Writing must retain every complete source block in source order'))
  }
  if (
    !isRecordValue(variant.choiceOwnership)
    || !exactKeys(variant.choiceOwnership, ['ownership'])
    || variant.choiceOwnership.ownership !== 'none'
  ) {
    issues.push(issue('APPLICATION_CHOICES_FORBIDDEN', 'needs_review', '$.variant.choiceOwnership', 'Application Writing owns no choices'))
  }
  if (
    !isRecordValue(variant.response)
    || !exactKeys(variant.response, ['kind', 'answerRegionRef', 'ownership'])
    || variant.response.kind !== 'generic_response_box'
    || variant.response.answerRegionRef !== 'writing.application-box'
    || variant.response.ownership !== 'product'
  ) {
    issues.push(issue('APPLICATION_OPAQUE_RESPONSE_INVALID', 'needs_review', '$.variant.response', 'Opaque legacy Application Writing uses one explicit product-owned generic response box'))
  }
  return issues
}

// Registered prompt-figure capability: the complete prompt stream may own
// source-backed figures; every group media item is placed exactly once and no
// figure follows fixed text. Textual semantic refs still require paragraphs.
function promptFigureIssues(content, promptBlockIds, media) {
  const issues = []
  const blocks = content?.blocks || []
  const placed = []
  let fixedTextSeen = false
  for (const block of blocks) {
    if (!promptBlockIds.has(block?.nodeId)) {
      fixedTextSeen = true
      continue
    }
    if (block?.kind === 'paragraph') continue
    if (block?.kind !== 'figure' || fixedTextSeen) {
      issues.push(issue('APPLICATION_PROMPT_BLOCK_UNSUPPORTED', 'unsupported', '$.variant.promptBlockRefs', 'Application prompts own only paragraphs and source figures before fixed text'))
      continue
    }
    placed.push(block.mediaId)
  }
  const mediaIds = (media || []).map((item) => item?.mediaId)
  if (
    new Set(placed).size !== placed.length
    || placed.length !== mediaIds.length
    || placed.some((mediaId) => !mediaIds.includes(mediaId))
  ) {
    issues.push(issue('APPLICATION_PROMPT_MEDIA_OWNERSHIP_INVALID', 'incomplete_source', '$.media', 'Every Application Writing media item is placed by exactly one prompt figure'))
  }
  return issues
}

export function validateApplicationWritingContract({
  groupId,
  questionIds,
  blankIds,
  content,
  variant,
  sourceCapture,
  media = [],
  allowPromptFigures = false,
  allowDrawingArea = false,
}) {
  const issues = []
  if ((questionIds || []).length > 0 || (blankIds || []).length > 0) {
    issues.push(issue('APPLICATION_MEMBER_CARDINALITY_INVALID', 'needs_review', '$.groups', 'Application Writing has zero Questions and zero Blanks'))
  }
  if (variant?.mode === 'legacy_opaque') {
    return [...issues, ...validateOpaqueApplicationWritingContract({ content, variant })]
  }
  if (
    !isRecordValue(variant)
    || !exactKeys(variant, [
      'family',
      'writingTaskId',
      'promptBlockRefs',
      'situation',
      'contentRequirements',
      'wordCountRuling',
      'givenSkeleton',
      'choiceOwnership',
      'response',
    ])
    || variant.family !== 'application-writing'
    || typeof variant.writingTaskId !== 'string'
    || variant.writingTaskId.length === 0
  ) {
    return [issue('APPLICATION_VARIANT_INVALID', 'needs_review', '$.variant', 'Application Writing variant fields and Writing Task identity are closed')]
  }

  const index = contentIndex(content)
  const promptBlockRefs = variant.promptBlockRefs
  if (
    !Array.isArray(promptBlockRefs)
    || promptBlockRefs.length === 0
    || promptBlockRefs.some((blockId) => typeof blockId !== 'string' || !index.blocks.has(blockId))
  ) {
    issues.push(issue('APPLICATION_PROMPT_INCOMPLETE', 'incomplete_source', '$.variant.promptBlockRefs', 'Application Writing needs one complete source-backed prompt stream'))
  } else if (new Set(promptBlockRefs).size !== promptBlockRefs.length) {
    issues.push(issue('APPLICATION_PROMPT_ORDER_AMBIGUOUS', 'needs_review', '$.variant.promptBlockRefs', 'Prompt blocks must occur exactly once in source order'))
  }
  const promptBlockIds = new Set(promptBlockRefs || [])
  if (allowPromptFigures) issues.push(...promptFigureIssues(content, promptBlockIds, media))
  const sourcePromptOrder = (content?.blocks || []).map((block) => block?.nodeId).filter((blockId) => promptBlockIds.has(blockId))
  if (Array.isArray(promptBlockRefs) && promptBlockRefs.join('\u0000') !== sourcePromptOrder.join('\u0000')) {
    issues.push(issue('APPLICATION_PROMPT_ORDER_AMBIGUOUS', 'needs_review', '$.variant.promptBlockRefs', 'Prompt block refs must retain source order'))
  }

  if (!isRecordValue(variant.situation) || !exactKeys(variant.situation, ['writerRole', 'audienceOrDestination', 'deliverable', 'communicativePurpose'])) {
    issues.push(issue('APPLICATION_SITUATION_INCOMPLETE', 'incomplete_source', '$.variant.situation', 'Application Writing requires all communicative-situation roles'))
  } else {
    for (const key of ['writerRole', 'audienceOrDestination', 'deliverable', 'communicativePurpose']) {
      issues.push(...contentRefIssues(variant.situation[key], `$.variant.situation.${key}`, promptBlockIds, index))
    }
  }

  const requirements = variant.contentRequirements
  if (!Array.isArray(requirements) || requirements.length === 0) {
    issues.push(issue('APPLICATION_REQUIREMENTS_INCOMPLETE', 'incomplete_source', '$.variant.contentRequirements', 'Application Writing needs ordered source-backed content requirements'))
  } else {
    const requirementIds = new Set()
    for (const [position, requirement] of requirements.entries()) {
      const path = `$.variant.contentRequirements[${position}]`
      if (
        !isRecordValue(requirement)
        || !exactKeys(requirement, ['requirementId', 'contentRef'])
        || typeof requirement.requirementId !== 'string'
        || requirementIds.has(requirement.requirementId)
      ) {
        issues.push(issue('APPLICATION_REQUIREMENT_IDENTITY_AMBIGUOUS', 'needs_review', path, 'Content requirements need unique stable identities in source order'))
        continue
      }
      requirementIds.add(requirement.requirementId)
      issues.push(...contentRefIssues(requirement.contentRef, `${path}.contentRef`, promptBlockIds, index))
    }
  }

  const ruling = variant.wordCountRuling
  if (!isRecordValue(ruling) || !exactKeys(ruling, ['kind', 'target', 'countScope', 'sourceRef', 'authorityObservationRef'])) {
    issues.push(issue('APPLICATION_WORD_RULING_INCOMPLETE', 'incomplete_source', '$.variant.wordCountRuling', 'Application Writing requires one exact source-backed word-count ruling'))
  } else if (ruling.kind !== 'approximate_target' || ruling.countScope !== 'student_authored_only') {
    issues.push(issue('APPLICATION_WORD_RULING_UNSUPPORTED', 'unsupported', '$.variant.wordCountRuling', 'Only an approximate student-authored-only word target is representable'))
  } else {
    if (!Number.isInteger(ruling.target) || ruling.target < 1) issues.push(issue('APPLICATION_WORD_RULING_AMBIGUOUS', 'needs_review', '$.variant.wordCountRuling.target', 'Word-count target must be one positive source value'))
    issues.push(...contentRefIssues(ruling.sourceRef, '$.variant.wordCountRuling.sourceRef', promptBlockIds, index))
    const observation = observationById(sourceCapture, ruling.authorityObservationRef)
    if (
      typeof ruling.authorityObservationRef !== 'string'
      || !observation
      || observation.kind !== 'application_word_count_ruling'
      || observation.value?.groupId !== groupId
    ) {
      issues.push(issue('APPLICATION_WORD_RULING_UNPROVEN', 'incomplete_source', '$.variant.wordCountRuling', 'Word-count semantics require one reviewed source observation'))
    } else if (observation.value?.target !== ruling.target || observation.value?.countScope !== ruling.countScope) {
      issues.push(issue('APPLICATION_WORD_RULING_CONFLICT', 'needs_review', '$.variant.wordCountRuling', 'Canonical and reviewed source word-count rulings conflict'))
    }
    if (!contentRefText(ruling.sourceRef, index).includes(String(ruling.target))) {
      issues.push(issue('APPLICATION_WORD_RULING_UNPROVEN', 'incomplete_source', '$.variant.wordCountRuling.sourceRef', 'The prompt source range does not contain the word-count target'))
    }
  }

  const skeleton = variant.givenSkeleton
  const givenBlockIds = []
  if (!isRecordValue(skeleton) || !['none', 'provided'].includes(skeleton.presence)) {
    issues.push(issue('APPLICATION_GIVEN_SKELETON_INCOMPLETE', 'incomplete_source', '$.variant.givenSkeleton', 'Given Skeleton needs affirmative absence or source-provided parts'))
  } else if (skeleton.presence === 'none') {
    if (!exactKeys(skeleton, ['presence', 'answerRegionAbsenceAssertionRef']) || typeof skeleton.answerRegionAbsenceAssertionRef !== 'string') {
      issues.push(issue('APPLICATION_GIVEN_ABSENCE_UNPROVEN', 'incomplete_source', '$.variant.givenSkeleton', 'An absent Given Skeleton requires affirmative answer-region evidence'))
    } else {
      const observation = observationById(sourceCapture, skeleton.answerRegionAbsenceAssertionRef)
      if (
        observation?.kind !== 'application_answer_region_absence'
        || observation.value?.groupId !== groupId
        || observation.value?.answerRegionRef !== 'writing.application-box'
      ) {
        issues.push(issue('APPLICATION_GIVEN_ABSENCE_UNPROVEN', 'incomplete_source', '$.variant.givenSkeleton', 'Genre or missing parsed fields do not prove an empty answer region'))
      }
    }
  } else if (!exactKeys(skeleton, ['presence', 'parts']) || !Array.isArray(skeleton.parts) || skeleton.parts.length === 0) {
    issues.push(issue('APPLICATION_GIVEN_PARTS_INCOMPLETE', 'incomplete_source', '$.variant.givenSkeleton.parts', 'A provided Given Skeleton needs ordered source parts'))
  } else {
    const roleOrder = new Map(['title', 'salutation', 'opening', 'closing', 'signature'].map((role, indexValue) => [role, indexValue]))
    const givenPartIds = new Set()
    let previousRole = -1
    for (const [position, part] of skeleton.parts.entries()) {
      const path = `$.variant.givenSkeleton.parts[${position}]`
      if (isRecordValue(part) && typeof part.role === 'string' && !roleOrder.has(part.role)) {
        issues.push(issue('APPLICATION_GIVEN_ROLE_UNSUPPORTED', 'unsupported', path, 'The source Given Skeleton role is not representable in v1'))
        continue
      }
      if (isRecordValue(part) && Object.hasOwn(part, 'source')) {
        issues.push(...settledGivenIssues({ part, path, groupId, promptBlockIds, index, sourceCapture, givenPartIds }))
        if (roleOrder.get(part.role) <= previousRole) issues.push(issue('APPLICATION_GIVEN_PART_ORDER_AMBIGUOUS', 'needs_review', path, 'Given parts must retain title-to-signature source order'))
        previousRole = roleOrder.get(part.role)
        givenPartIds.add(part.givenPartId)
        continue
      }
      const expectedPlacement = ['title', 'salutation', 'opening'].includes(part?.role) ? 'answer_region_top' : 'answer_region_bottom'
      const observation = observationById(sourceCapture, part?.authorityAssertionRef)
      if (
        !isRecordValue(part)
        || !exactKeys(part, ['givenPartId', 'role', 'placement', 'blockRef', 'authorityAssertionRef'])
        || typeof part.givenPartId !== 'string'
        || givenPartIds.has(part.givenPartId)
        || !roleOrder.has(part.role)
        || part.placement !== expectedPlacement
        || typeof part.blockRef !== 'string'
        || !index.blocks.has(part.blockRef)
        || index.blocks.get(part.blockRef)?.kind !== 'paragraph'
        || promptBlockIds.has(part.blockRef)
      ) {
        issues.push(issue('APPLICATION_GIVEN_PART_INVALID', 'needs_review', path, 'Given parts require unique source-backed identities, roles, placement, and fixed-text blocks'))
        continue
      }
      if (roleOrder.get(part.role) < previousRole) issues.push(issue('APPLICATION_GIVEN_PART_ORDER_AMBIGUOUS', 'needs_review', path, 'Given parts must retain title-to-signature source order'))
      previousRole = roleOrder.get(part.role)
      if (
        observation?.kind !== 'application_given_part'
        || observation.value?.groupId !== groupId
        || observation.value?.givenPartId !== part.givenPartId
        || observation.value?.role !== part.role
        || observation.value?.placement !== part.placement
        || observation.value?.blockRef !== part.blockRef
      ) {
        issues.push(issue('APPLICATION_GIVEN_PART_UNPROVEN', 'incomplete_source', path, 'Every fixed-text part needs affirmative source authority'))
      }
      givenPartIds.add(part.givenPartId)
      givenBlockIds.push(part.blockRef)
    }
    if (new Set(givenBlockIds).size !== givenBlockIds.length) issues.push(issue('APPLICATION_GIVEN_TEXT_DUPLICATE', 'needs_review', '$.variant.givenSkeleton.parts', 'Fixed-text blocks must be owned exactly once'))
  }

  const drawing = variant.response?.drawingArea
  const drawingLabelIds = []
  if (Object.hasOwn(variant.response || {}, 'drawingArea')) {
    const block = index.blocks.get(drawing?.labelBlockRef)
    const observation = observationById(sourceCapture, drawing?.authorityObservationRef)
    if (!allowDrawingArea) {
      issues.push(issue('APPLICATION_DRAWING_AREA_UNSUPPORTED', 'unsupported', '$.variant.response.drawingArea', 'This authority does not admit drawing areas'))
    }
    if (!isRecordValue(drawing)
      || !exactKeys(drawing, ['drawingAreaId', 'placement', 'labelBlockRef', 'authorityObservationRef'])
      || drawing.drawingAreaId !== `drawing-area:${groupId}:1`
      || drawing.placement !== 'top_right'
      || drawing.authorityObservationRef !== `observation:application:${groupId}:drawing-area`
      || block?.kind !== 'paragraph'
      || !(block.inlines || []).map(inline => inline.text || '').join('').trim()
      || promptBlockIds.has(drawing.labelBlockRef) || givenBlockIds.includes(drawing.labelBlockRef)) {
      issues.push(issue('APPLICATION_DRAWING_AREA_INVALID', 'needs_review', '$.variant.response.drawingArea', 'One nonempty source label must belong exclusively to the top-right drawing area'))
    } else drawingLabelIds.push(drawing.labelBlockRef)
    if (observation?.kind !== 'application_drawing_area'
      || observation.value?.groupId !== groupId
      || observation.value?.drawingAreaId !== drawing?.drawingAreaId
      || observation.value?.placement !== drawing?.placement
      || observation.value?.labelBlockRef !== drawing?.labelBlockRef
      || typeof observation.sourceSpanId !== 'string'
      || !sourceCapture?.sourceSpans?.some(span => span.sourceSpanId === observation.sourceSpanId)) {
      issues.push(issue('APPLICATION_DRAWING_AREA_UNPROVEN', 'incomplete_source', '$.variant.response.drawingArea', 'Drawing area requires its own source observation and resolved source span'))
    }
  }
  const ownedBlocks = [...promptBlockIds, ...givenBlockIds, ...drawingLabelIds]
  if (ownedBlocks.length !== index.blocks.size || new Set(ownedBlocks).size !== index.blocks.size) {
    issues.push(issue('APPLICATION_CONTENT_OWNERSHIP_INCOMPLETE', 'needs_review', '$.content.blocks', 'Prompt and fixed-text blocks must each be owned exactly once'))
  }
  const sourceGivenOrder = (content?.blocks || []).map((block) => block?.nodeId).filter((blockId) => !promptBlockIds.has(blockId) && !drawingLabelIds.includes(blockId))
  if (givenBlockIds.join('\u0000') !== sourceGivenOrder.join('\u0000')) {
    issues.push(issue('APPLICATION_GIVEN_PART_ORDER_AMBIGUOUS', 'needs_review', '$.variant.givenSkeleton.parts', 'Given parts must retain their fixed-text source order'))
  }
  if (!isRecordValue(variant.choiceOwnership) || !exactKeys(variant.choiceOwnership, ['ownership']) || variant.choiceOwnership.ownership !== 'none') {
    issues.push(issue('APPLICATION_CHOICES_FORBIDDEN', 'needs_review', '$.variant.choiceOwnership', 'Application Writing owns no choices'))
  }
  if (
    !isRecordValue(variant.response)
    || !exactKeys(variant.response, ['kind', 'answerRegionRef', 'authorityObservationRef',
      ...(allowDrawingArea && Object.hasOwn(variant.response, 'drawingArea') ? ['drawingArea'] : [])])
    || variant.response.kind !== 'group_level_written_response'
    || variant.response.answerRegionRef !== 'writing.application-box'
  ) {
    issues.push(issue('APPLICATION_RESPONSE_BINDING_INVALID', 'needs_review', '$.variant.response', 'Application Writing binds one Profile answer region'))
  } else {
    const responseObservation = observationById(sourceCapture, variant.response.authorityObservationRef)
    if (
      responseObservation?.kind !== 'application_response_binding'
      || responseObservation.value?.groupId !== groupId
      || responseObservation.value?.writingTaskId !== variant.writingTaskId
      || responseObservation.value?.answerRegionRef !== variant.response.answerRegionRef
    ) {
      issues.push(issue('APPLICATION_RESPONSE_BINDING_UNPROVEN', 'incomplete_source', '$.variant.response', 'The response binding requires one reviewed source observation'))
    }
  }
  return issues
}
