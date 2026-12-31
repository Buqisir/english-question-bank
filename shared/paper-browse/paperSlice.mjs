// A paper slice carries only some Groups of one published paper, for the
// draft sheet (BUB-325). The whole-paper checks of the paper page cannot pass
// on a slice: the paper's Profile requires every reading slot, so a slice with
// only reading C is not a valid whole paper. The server therefore validates the
// whole publication as for the paper page, then cuts the requested Groups out
// with sliceOpenPayload. The sheet checks the slice with assertScreenSlice,
// which closes the slice on itself and binds it to the server's whole-paper
// structure. The paper page's own checks are not used or changed here.
import { digestJson } from '../paper-canonical/stable.mjs'
import { assertScreenContractBindings } from '../paper-canonical/screenContractBindings.mjs'

export const PAPER_SLICE_MAX_GROUPS = 24

function sliceError(message, status = 409, code = 'PAPER_BROWSE_SLICE_INVALID') {
  return Object.assign(new Error(`Paper slice is invalid: ${message}`), { status, code })
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function pickByGroup(record, keep) {
  if (!isRecord(record)) return record
  return Object.fromEntries(Object.entries(record).filter(([, value]) => keep(value?.groupId)))
}

function pickByKey(record, keys) {
  if (!isRecord(record)) return record
  return Object.fromEntries(Object.entries(record).filter(([key]) => keys.has(key)))
}

/** Reads and checks the requested Group ids; order and duplicates are the caller's error. */
export function readSliceGroupIds(values) {
  if (!Array.isArray(values) || values.length < 1 || values.length > PAPER_SLICE_MAX_GROUPS
    || values.some(value => typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9:._-]{0,191}$/u.test(value))
    || new Set(values).size !== values.length) {
    throw sliceError(`between 1 and ${PAPER_SLICE_MAX_GROUPS} distinct Group ids are required`, 400, 'PAPER_BROWSE_SLICE_TARGET_INVALID')
  }
  return values
}

/**
 * Cuts the requested Groups out of a validated whole-paper open payload.
 * Selections keep their order; each keeps only the requested Groups with
 * their own occurrence and occurrence digest. Media follow the kept
 * occurrences, as in the server's draft composite (consumerRuntime.mjs).
 */
export function sliceOpenPayload({ consumption, asset, figures }, requestedGroupIds) {
  const requested = new Set(readSliceGroupIds(requestedGroupIds))
  const known = new Set(consumption.selections.flatMap(selection => selection.groupIds))
  const unknown = [...requested].filter(groupId => !known.has(groupId))
  if (unknown.length) throw sliceError(`Groups are not in this paper: ${unknown.join(', ')}`, 400, 'PAPER_BROWSE_SLICE_GROUP_UNKNOWN')

  const mediaIds = new Set()
  const selections = []
  for (const selection of consumption.selections) {
    const groupIds = selection.groupIds.filter(groupId => requested.has(groupId))
    if (!groupIds.length) continue
    const sliced = { ...selection, groupIds }
    if (Array.isArray(selection.projectedOccurrences)) {
      sliced.projectedOccurrences = selection.projectedOccurrences.filter(occurrence => requested.has(occurrence?.groupId))
      for (const occurrence of sliced.projectedOccurrences) {
        for (const media of occurrence.media || []) mediaIds.add(media.mediaId)
      }
    }
    if (Array.isArray(selection.projectedOccurrenceDigests)) {
      sliced.projectedOccurrenceDigests = selection.projectedOccurrenceDigests.filter(entry => requested.has(entry?.groupId))
    }
    selections.push(sliced)
  }
  const slicedConsumption = { ...consumption, selections }
  if (Array.isArray(consumption.mediaArtifacts)) {
    slicedConsumption.mediaArtifacts = consumption.mediaArtifacts.filter(artifact => mediaIds.has(artifact.mediaId))
  }

  const content = asset.content
  const questions = pickByGroup(content.questions, groupId => requested.has(groupId))
  const questionIds = new Set(Object.keys(questions ?? {}))
  const slicedContent = {
    ...content,
    // Blocks stay whole (about 1 KB): they carry the page-break hints that
    // follow each Group, and the sheet drops the unsliced Group blocks itself.
    blocks: content.blocks,
    groups: pickByKey(content.groups, requested),
    questions,
    ...(content.blanks !== undefined && { blanks: pickByGroup(content.blanks, groupId => requested.has(groupId)) }),
    ...(content.writingTasks !== undefined && { writingTasks: pickByGroup(content.writingTasks, groupId => requested.has(groupId)) }),
  }
  const slicedAsset = { ...asset, content: slicedContent }
  if (isRecord(asset.answerKey) && isRecord(asset.answerKey.answers)) {
    slicedAsset.answerKey = { ...asset.answerKey, answers: pickByKey(asset.answerKey.answers, questionIds) }
  }
  if (isRecord(asset.analysis)) {
    slicedAsset.analysis = {
      ...asset.analysis,
      ...(isRecord(asset.analysis.groups) && { groups: pickByKey(asset.analysis.groups, requested) }),
      ...(isRecord(asset.analysis.questions) && { questions: pickByKey(asset.analysis.questions, questionIds) }),
    }
  }
  const slicedFigures = Array.isArray(figures)
    ? figures.filter(figure => typeof figure?.groupId !== 'string' || requested.has(figure.groupId))
    : figures
  return { consumption: slicedConsumption, asset: slicedAsset, figures: slicedFigures, groupIds: [...requested] }
}

/**
 * The sheet's check of a slice. It does not re-run the whole-paper Profile
 * check (a slice cannot pass it); it checks that the slice is exactly the
 * requested Groups, that each kept occurrence matches its digest, and that each
 * Group sits in the server's whole-paper visible structure in its own slot.
 */
export function assertScreenSlice(consumption, paperId, groupIds) {
  if (!isRecord(consumption) || consumption.disposition !== 'ready' || consumption.paperId !== paperId
    || !Array.isArray(consumption.selections)) throw sliceError('the slice is not a ready plan for this paper')
  assertScreenContractBindings(consumption)
  const manifestVersion = Number(consumption.authorityRef?.manifestVersion)
  const structure = consumption.visibleStructure
  if (manifestVersion >= 30 && !Array.isArray(structure)) throw sliceError('the visible structure is missing')
  if (manifestVersion >= 31 && (typeof consumption.visibleStructureDigest !== 'string'
    || consumption.visibleStructureDigest !== digestJson(structure))) throw sliceError('the visible structure digest differs')
  const structureGroups = new Map()
  for (const node of Array.isArray(structure) ? structure : []) {
    if (node?.kind !== 'group') continue
    if (structureGroups.has(node.groupId)) throw sliceError(`Group ${node.groupId} occurs twice in the visible structure`)
    structureGroups.set(node.groupId, node)
  }
  const seen = new Set()
  for (const [index, selection] of consumption.selections.entries()) {
    if (!isRecord(selection) || !Array.isArray(selection.groupIds) || !selection.groupIds.length
      || typeof selection.familyContractId !== 'string') throw sliceError(`selection ${index} is incomplete`)
    const occurrences = selection.projectedOccurrences
    const digests = selection.projectedOccurrenceDigests
    if (selection.mode === 'canonical') {
      if (!Array.isArray(occurrences) || occurrences.length !== selection.groupIds.length) {
        throw sliceError(`selection ${index} does not close its Groups`)
      }
      if (digests !== undefined && (!Array.isArray(digests) || digests.length !== occurrences.length)) {
        throw sliceError(`selection ${index} digests do not close its Groups`)
      }
    } else if (selection.mode !== 'legacy') throw sliceError(`selection ${index} has an unknown mode`)
    for (const [groupIndex, groupId] of selection.groupIds.entries()) {
      if (seen.has(groupId)) throw sliceError(`Group ${groupId} occurs twice`)
      seen.add(groupId)
      if (selection.mode !== 'canonical') continue
      const occurrence = occurrences[groupIndex]
      if (!isRecord(occurrence) || occurrence.kind !== 'group' || occurrence.groupId !== groupId
        || occurrence.familyContractId !== selection.familyContractId || typeof occurrence.slotId !== 'string') {
        throw sliceError(`Group ${groupId} occurrence is out of order`)
      }
      if (digests !== undefined && (digests[groupIndex]?.groupId !== groupId || digests[groupIndex]?.digest !== digestJson(occurrence))) {
        throw sliceError(`Group ${groupId} occurrence differs from its digest`)
      }
      const node = structureGroups.get(groupId)
      if (Array.isArray(structure) && (!node || node.slotId !== occurrence.slotId || node.familyContractId !== selection.familyContractId)) {
        throw sliceError(`Group ${groupId} is not in its slot of the visible structure`)
      }
    }
  }
  if (seen.size !== groupIds.length || groupIds.some(groupId => !seen.has(groupId))) {
    throw sliceError('the slice is not exactly the requested Groups')
  }
  return consumption
}
