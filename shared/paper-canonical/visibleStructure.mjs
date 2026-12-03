import { digestJson } from './stable.mjs'
import { validCanonicalSourcePresentation } from './sourcePresentation.mjs'
import { visibleStructureProfile } from './visibleStructureProfiles.mjs'

function reject(message) {
  const error = new Error(`Canonical visible structure is invalid: ${message}`)
  error.name = 'CanonicalVisibleStructureError'
  error.code = 'CANONICAL_CONSUMPTION_REJECTED'
  throw error
}

function profileVisibleStructure(profile, expectedGroups, instructionOverrides) {
  const groupBySlotId = new Map(
    expectedGroups.map((group) => [group.slotId, group]),
  )
  if (groupBySlotId.size !== expectedGroups.length) {
    reject('the expected Profile Group ownership is duplicated')
  }
  const nodes = []
  for (const part of profile.parts) {
    const visibleSections = part.sections.filter((section) =>
      section.slots.some((slot) =>
        slot.activation === 'canonical_group'
        && groupBySlotId.has(slot.slotId)))
    if (visibleSections.length === 0) continue
    const partInstruction = { ...profile.instructions[part.titleInstructionRef] }
    const partKey = `heading\0${part.titleInstructionRef}`
    if (instructionOverrides.has(partKey)) { partInstruction.text = instructionOverrides.get(partKey); instructionOverrides.delete(partKey) }
    nodes.push({
      kind: 'part',
      partId: part.partId,
      instructionId: part.titleInstructionRef,
    })
    nodes.push({
      kind: 'instruction',
      instructionId: partInstruction.instructionId,
      placement: partInstruction.placement,
      text: partInstruction.text,
      renderPolicy: partInstruction.renderPolicy ?? 'render',
    })
    for (const section of visibleSections) {
      const sectionInstruction = { ...profile.instructions[section.titleInstructionRef] }
      const sectionKey = `heading\0${section.titleInstructionRef}`
      if (instructionOverrides.has(sectionKey)) { sectionInstruction.text = instructionOverrides.get(sectionKey); instructionOverrides.delete(sectionKey) }
      nodes.push({
        kind: 'section',
        sectionId: section.sectionId,
        instructionId: section.titleInstructionRef,
      })
      nodes.push({
        kind: 'instruction',
        instructionId: sectionInstruction.instructionId,
        placement: sectionInstruction.placement,
        text: sectionInstruction.text,
        renderPolicy: sectionInstruction.renderPolicy ?? 'render',
      })
      for (const slot of section.slots) {
        if (slot.activation !== 'canonical_group') continue
        if (slot.presence === 'optional' && !groupBySlotId.has(slot.slotId)) {
          continue
        }
        for (const instructionId of slot.instructionRefs) {
          const instruction = profile.instructions[instructionId]
          const overrideKey = `${slot.slotId}\0${instructionId}`
          const text = instructionOverrides.has(overrideKey)
            ? instructionOverrides.get(overrideKey)
            : instruction.text
          instructionOverrides.delete(overrideKey)
          nodes.push({
            kind: 'instruction',
            instructionId: instruction.instructionId,
            placement: instruction.placement,
            text,
            renderPolicy: instruction.renderPolicy ?? 'render',
          })
        }
        const group = groupBySlotId.get(slot.slotId)
        if (
          !group
          || group.familyContractId !== slot.familyContractRef.id
        ) {
          reject(
            `Profile slot ${slot.slotId} lacks its exact family-owned Group`,
          )
        }
        nodes.push({
          kind: 'group',
          slotId: slot.slotId,
          groupId: group.groupId,
          familyContractId: group.familyContractId,
        })
        groupBySlotId.delete(slot.slotId)
      }
    }
  }
  if (groupBySlotId.size > 0) {
    reject('Consumption Plan carries Groups outside the registered Profile')
  }
  if (instructionOverrides.size > 0) {
    reject('Consumption Plan carries source instructions outside the registered Profile')
  }
  return nodes
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function hasExactKeys(value, expected) {
  return (
    isRecord(value)
    && Object.keys(value).sort().join('\0')
      === [...expected].sort().join('\0')
  )
}

function isIdentity(value) {
  return typeof value === 'string' && value.length > 0
}

function sourceInstructionOverrides(consumption) {
  const overrides = new Map()
  for (const selection of consumption.selections) {
    const occurrences = selection?.projectedOccurrences || []
    const continuationV49 =
      ['49', '50', '51', '52', '54', '55', '57', '58', '59', '61', '62', '64', '66', '67', '68', '69', '71', '73', '74', '75', '76', '77', '78', '79', '80', '81', '82', '83', '84', '85'].includes(consumption.authorityRef?.manifestVersion)
      && selection?.mode === 'canonical'
      && selection?.familyContractId === 'continuation-writing'
    const digestByGroupId = new Map(
      (selection?.projectedOccurrenceDigests || []).map((entry) => [
        entry?.groupId,
        entry?.digest,
      ]),
    )
    for (const occurrence of occurrences) {
      if (occurrence.sourcePresentation !== undefined) {
        const presentation = occurrence.sourcePresentation
        const instruction = presentation?.instruction
        if (!['62', '64', '66', '67', '68', '69', '71', '73', '74', '75', '76', '77', '78', '79', '80', '81', '82', '83', '84', '85'].includes(consumption.authorityRef?.manifestVersion) || selection.mode !== 'canonical'
          || !validCanonicalSourcePresentation(presentation)
          || digestByGroupId.get(occurrence.groupId) !== digestJson(occurrence)) {
          reject('source-backed presentation proof is invalid')
        }
        if (instruction) {
          const key = `${occurrence.slotId}\0${instruction.instructionId}`
          if (overrides.has(key)) reject('source-backed presentation proof is duplicated')
          overrides.set(key, instruction.text)
        }
        if ((presentation.headings || presentation.opening) && !['82', '83', '84'].includes(consumption.authorityRef?.manifestVersion)) {
          reject('source headings and opening require the legacy successor')
        }
        for (const heading of presentation.headings || []) {
          const key = `heading\0${heading.instructionId}`
          if (overrides.has(key)) reject('source heading is duplicated')
          overrides.set(key, heading.text)
        }
      }
      const sourceInstruction = occurrence?.sourceInstruction
      if (!continuationV49 && sourceInstruction === undefined) continue
      const chromeInstructions = occurrence?.paperChrome?.instructions
      const matchingChrome = Array.isArray(chromeInstructions)
        ? chromeInstructions.filter((instruction) =>
            instruction?.instructionId === sourceInstruction?.instructionId)
        : []
      const valid = (
        continuationV49
        && hasExactKeys(sourceInstruction, [
          'instructionId',
          'placement',
          'text',
          'authorityObservationRef',
        ])
        && sourceInstruction.instructionId === 'writing.continuation.prompt'
        && sourceInstruction.placement === 'group_instruction'
        && isIdentity(sourceInstruction.text)
        && isIdentity(sourceInstruction.authorityObservationRef)
        && matchingChrome.length === 1
        && matchingChrome[0].placement === sourceInstruction.placement
        && matchingChrome[0].text === sourceInstruction.text
        && digestByGroupId.get(occurrence.groupId) === digestJson(occurrence)
      )
      if (!valid) {
        reject('source-backed Profile instruction proof is invalid')
      }
      const key = `${occurrence.slotId}\0${sourceInstruction.instructionId}`
      if (overrides.has(key)) {
        reject('source-backed Profile instruction proof is duplicated')
      }
      overrides.set(key, sourceInstruction.text)
    }
  }
  return overrides
}

/**
 * Strict shared Screen/Print boundary for the renderer-neutral public
 * structure. It validates both exact node shapes and the projected
 * part -> heading -> section -> heading -> instruction* -> Group order.
 */
export function assertCanonicalVisibleStructure(value, expectedGroups = null) {
  if (!Array.isArray(value) || value.length === 0) {
    reject('one non-empty node array is required')
  }
  if (
    expectedGroups !== null
    && (
      !Array.isArray(expectedGroups)
      || expectedGroups.length === 0
      || expectedGroups.some((group) =>
        !hasExactKeys(group, [
          'slotId',
          'groupId',
          'familyContractId',
        ])
        || !isIdentity(group.slotId)
        || !isIdentity(group.groupId)
        || !isIdentity(group.familyContractId))
    )
  ) reject('the expected Group order is invalid')

  const partIds = new Set()
  const sectionIds = new Set()
  const instructionIds = new Set()
  const slotIds = new Set()
  const groupIds = new Set()
  let activePart = false
  let partHasSection = false
  let activeSection = false
  let sectionHasGroup = false
  let pendingHeading = null
  let pendingGroupInstruction = false
  let groupIndex = 0

  for (const [index, node] of value.entries()) {
    if (!isRecord(node) || typeof node.kind !== 'string') {
      reject(`node ${index} is not one registered object`)
    }

    if (node.kind === 'part') {
      if (
        !hasExactKeys(node, ['kind', 'partId', 'instructionId'])
        || !isIdentity(node.partId)
        || !isIdentity(node.instructionId)
        || partIds.has(node.partId)
      ) reject(`node ${index} has an invalid or duplicate part identity`)
      if (
        pendingHeading
        || pendingGroupInstruction
        || (activePart && !partHasSection)
        || (activeSection && !sectionHasGroup)
      ) reject(`node ${index} starts a part before the prior structure closes`)
      partIds.add(node.partId)
      activePart = true
      partHasSection = false
      activeSection = false
      sectionHasGroup = false
      pendingHeading = {
        instructionId: node.instructionId,
        placement: 'part_heading',
      }
      continue
    }

    if (node.kind === 'section') {
      if (
        !hasExactKeys(node, ['kind', 'sectionId', 'instructionId'])
        || !isIdentity(node.sectionId)
        || !isIdentity(node.instructionId)
        || sectionIds.has(node.sectionId)
      ) reject(`node ${index} has an invalid or duplicate section identity`)
      if (
        !activePart
        || pendingHeading
        || pendingGroupInstruction
        || (activeSection && !sectionHasGroup)
      ) reject(`node ${index} starts a section outside one closed part`)
      sectionIds.add(node.sectionId)
      partHasSection = true
      activeSection = true
      sectionHasGroup = false
      pendingHeading = {
        instructionId: node.instructionId,
        placement: 'section_heading',
      }
      continue
    }

    if (node.kind === 'instruction') {
      if (
        !hasExactKeys(node, [
          'kind',
          'instructionId',
          'placement',
          'renderPolicy',
          'text',
        ])
        || !isIdentity(node.instructionId)
        || typeof node.text !== 'string'
        || node.text.length === 0
        || node.renderPolicy !== 'render'
        || ![
          'part_heading',
          'section_heading',
          'group_instruction',
        ].includes(node.placement)
        || instructionIds.has(node.instructionId)
      ) reject(`node ${index} has an invalid or duplicate instruction`)
      if (node.placement === 'group_instruction') {
        if (!activeSection || pendingHeading) {
          reject(`node ${index} has an orphaned Group instruction`)
        }
        pendingGroupInstruction = true
      } else if (
        pendingHeading?.instructionId !== node.instructionId
        || pendingHeading?.placement !== node.placement
      ) {
        reject(`node ${index} does not close its declared heading`)
      } else {
        pendingHeading = null
      }
      instructionIds.add(node.instructionId)
      continue
    }

    if (node.kind === 'group') {
      if (
        !hasExactKeys(node, [
          'kind',
          'slotId',
          'groupId',
          'familyContractId',
        ])
        || !isIdentity(node.slotId)
        || !isIdentity(node.groupId)
        || !isIdentity(node.familyContractId)
        || slotIds.has(node.slotId)
        || groupIds.has(node.groupId)
      ) reject(`node ${index} has an invalid or duplicate Group identity`)
      if (!activeSection || pendingHeading) {
        reject(`node ${index} places a Group outside one closed section`)
      }
      const expectedGroup = expectedGroups?.[groupIndex]
      if (
        expectedGroups !== null
        && (
          !expectedGroup
          || expectedGroup.slotId !== node.slotId
          || expectedGroup.groupId !== node.groupId
          || expectedGroup.familyContractId !== node.familyContractId
        )
      ) reject(`node ${index} disagrees with ordered Consumption Plan Groups`)
      slotIds.add(node.slotId)
      groupIds.add(node.groupId)
      groupIndex += 1
      sectionHasGroup = true
      pendingGroupInstruction = false
      continue
    }

    reject(`node ${index} uses unknown kind ${node.kind}`)
  }

  if (
    pendingHeading
    || pendingGroupInstruction
    || !activePart
    || !partHasSection
    || !activeSection
    || !sectionHasGroup
    || (
      expectedGroups !== null
      && groupIndex !== expectedGroups.length
    )
  ) reject('the final part, section, heading, or Group instruction is open')

  return value
}

export function assertCanonicalConsumptionVisibleStructure(consumption) {
  if (!isRecord(consumption) || !Array.isArray(consumption.selections)) {
    reject('Consumption Plan selections are unavailable')
  }
  const expectedGroups = []
  const seenGroupIds = new Set()
  for (const [selectionIndex, selection] of consumption.selections.entries()) {
    if (!isRecord(selection) || selection.mode !== 'canonical') continue
    if (
      !isIdentity(selection.familyContractId)
      || !Array.isArray(selection.groupIds)
      || !Array.isArray(selection.projectedOccurrences)
      || selection.groupIds.length !== selection.projectedOccurrences.length
    ) reject(`canonical selection ${selectionIndex} is incomplete`)
    for (const [groupIndex, groupId] of selection.groupIds.entries()) {
      const occurrence = selection.projectedOccurrences[groupIndex]
      if (
        !isIdentity(groupId)
        || seenGroupIds.has(groupId)
        || !isRecord(occurrence)
        || occurrence.kind !== 'group'
        || occurrence.groupId !== groupId
        || occurrence.familyContractId !== selection.familyContractId
        || !isIdentity(occurrence.slotId)
      ) reject(`canonical selection ${selectionIndex} Group order is invalid`)
      seenGroupIds.add(groupId)
      expectedGroups.push({
        slotId: occurrence.slotId,
        groupId,
        familyContractId: selection.familyContractId,
      })
    }
  }
  const visibleStructure = assertCanonicalVisibleStructure(
    consumption.visibleStructure,
    expectedGroups,
  )
  const profileRef = consumption.profileRef
  if (Number(consumption.authorityRef?.manifestVersion) >= 31) {
    if (
      !hasExactKeys(profileRef, [
        'profileId',
        'profileVersion',
        'profileDigest',
      ])
    ) reject('the registered Profile reference is unavailable')
    const profile = visibleStructureProfile(consumption.authorityRef, profileRef)
    if (!profile) reject('the registered Profile reference is outside the declared Manifest closure or is stale')
    const expectedStructure = profileVisibleStructure(
      profile,
      expectedGroups,
      sourceInstructionOverrides(consumption),
    )
    if (
      consumption.visibleStructureDigest !== digestJson(visibleStructure)
      || digestJson(visibleStructure) !== digestJson(expectedStructure)
    ) {
      reject(
        'visible nodes, text, placement, ownership, or order disagree with the registered Profile',
      )
    }
  }
  return visibleStructure
}
