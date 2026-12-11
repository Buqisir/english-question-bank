import { publicationNotFound, requireReadablePublication } from './visibility.mjs'
import { consumerContractRefs, resolveConsumerContract } from '../../shared/paper-canonical/consumers.mjs'
import {
  createCanonicalValidationCache,
  createFileSystemCanonicalPublicationStore,
  loadPaperForConsumptionSync,
  loadPublicationPlaybackBindingSync,
} from './publication.mjs'
import { recordServerPhase, timeServerPhase } from '../serverTiming.mjs'
import {
  selectedFamilyContractIdForGroup,
  selectConsumerGroupMode,
} from '../../shared/paper-canonical/consumerProjection.mjs'

const FAMILY_BY_GROUP_TYPE = new Map([
  ['listening', 'listening'],
  ['cloze', 'cloze'],
  ['grammarFill', 'grammar-fill'],
  ['grammar_cloze', 'grammar-fill'],
  ['sevenChoices', 'seven-choices'],
  ['seven_choices', 'seven-choices'],
  ['reading', 'reading'],
  ['errorCorrection', 'error-correction'],
])
const SAFE_PAPER_ID = /^[a-z0-9][a-z0-9._-]{0,127}$/
const sourceConsumptionsByComposite = new WeakMap()
const sourceConsumptionsByGroup = new WeakMap()
// One per process. Entries are keyed by asset root, paper, consumer and the
// exact selected publication, and are reused only while that version's files
// are unchanged on disk (see loadPaperForConsumptionSync).
const validationCache = createCanonicalValidationCache({ maxEntries: 32 })

export function canonicalValidationCacheStats() {
  return validationCache.stats()
}

function freezeTree(value) {
  if (Array.isArray(value)) return Object.freeze(value.map(freezeTree))
  if (value && typeof value === 'object') {
    return Object.freeze(Object.fromEntries(
      Object.entries(value).map(([key, child]) => [key, freezeTree(child)]),
    ))
  }
  return value
}

function rejected(result) {
  const error = new Error(
    `Canonical consumption unavailable: ${result.diagnostics?.map((item) => item.code).join(', ') || result.disposition}`,
  )
  error.code = 'CANONICAL_CONSUMPTION_REJECTED'
  error.diagnostics = result.diagnostics || []
  return error
}

function isActiveCanonicalItem(item) {
  return FAMILY_BY_GROUP_TYPE.has(item?.detail?.groupType)
    || ['writing', 'continuation'].includes(item?.detail?.groupType)
}

export function canonicalSourceConsumptionForGroup(consumption, groupId) {
  return sourceConsumptionsByGroup.get(consumption)?.get(groupId)
    || consumption
}

export function canonicalSourceConsumptionForPaper(consumption, paperId) {
  const sourceConsumptions = sourceConsumptionsByComposite.get(consumption)
  if (sourceConsumptions) return sourceConsumptions.get(paperId) || null
  return consumption?.paperId === paperId ? consumption : null
}

function composeConsumptions({ candidates, consumptionsByPaperId }) {
  const selectionsByFamily = new Map()
  const consumptionsByGroupId = new Map()
  const mediaIds = new Set()

  for (const item of candidates) {
    const groupId = item.detail.id
    if (consumptionsByGroupId.has(groupId)) throw rejected({
      disposition: 'incompatible',
      diagnostics: [{ code: 'CANONICAL_CONSUMER_GROUP_AMBIGUOUS' }],
    })
    const sourceConsumption = consumptionsByPaperId.get(item.detail.paperId)
    const familyContractId = selectedFamilyContractIdForGroup({
      consumption: sourceConsumption,
      groupId,
    })
    const sourceSelection = selectConsumerGroupMode({
      consumption: sourceConsumption,
      familyContractId,
      groupId,
    })
    const targetSelection = selectionsByFamily.get(familyContractId) || {
      mode: 'canonical',
      familyContractId,
      groupIds: [],
      projectedOccurrences: [],
      projectedOccurrenceDigests: [],
    }
    const occurrence = sourceSelection.projectedOccurrences?.find(
      (candidate) => candidate.groupId === groupId,
    )
    const occurrenceDigest = sourceSelection.projectedOccurrenceDigests?.find(
      (candidate) => candidate.groupId === groupId,
    )
    targetSelection.groupIds.push(groupId)
    if (occurrence) {
      targetSelection.projectedOccurrences.push(structuredClone(occurrence))
      for (const media of occurrence.media || []) mediaIds.add(media.mediaId)
    }
    if (occurrenceDigest) {
      targetSelection.projectedOccurrenceDigests.push(
        structuredClone(occurrenceDigest),
      )
    }
    selectionsByFamily.set(familyContractId, targetSelection)
    consumptionsByGroupId.set(groupId, sourceConsumption)
  }

  const mediaById = new Map()
  for (const sourceConsumption of consumptionsByPaperId.values()) {
    for (const artifact of sourceConsumption.mediaArtifacts || []) {
      if (!mediaIds.has(artifact.mediaId)) continue
      const existing = mediaById.get(artifact.mediaId)
      if (existing && JSON.stringify(existing) !== JSON.stringify(artifact)) {
        throw rejected({
          disposition: 'incompatible',
          diagnostics: [{ code: 'CANONICAL_CONSUMER_MEDIA_AMBIGUOUS' }],
        })
      }
      mediaById.set(artifact.mediaId, structuredClone(artifact))
    }
  }
  const selections = [...selectionsByFamily.values()].map((selection) => ({
    ...selection,
    ...(
      selection.projectedOccurrences.length === selection.groupIds.length
        ? {}
        : { projectedOccurrences: undefined }
    ),
    ...(
      selection.projectedOccurrenceDigests.length > 0
        ? {}
        : { projectedOccurrenceDigests: undefined }
    ),
  }))
  const sourceBindings = [...consumptionsByPaperId.entries()]
    .sort(([leftPaperId], [rightPaperId]) =>
      leftPaperId.localeCompare(rightPaperId),
    )
    .map(([paperId, consumption]) => ({
      paperId,
      sourceAssetVersion: consumption.sourceAssetVersion,
      publicationDigest: consumption.publicationDigest,
      consumerContractRef: consumption.consumerContractRef,
      sourceAssetDigest: consumption.sourceAssetDigest,
      authorityRef: consumption.authorityRef,
      groupIds: candidates
        .filter((item) => item.detail.paperId === paperId)
        .map((item) => item.detail.id),
    }))
  const composite = freezeTree({
    disposition: 'ready',
    selections,
    mediaArtifacts: [...mediaById.values()],
    composition: {
      kind: 'draft-paper',
      sources: sourceBindings,
    },
    diagnostics: [],
  })
  sourceConsumptionsByComposite.set(composite, consumptionsByPaperId)
  sourceConsumptionsByGroup.set(composite, consumptionsByGroupId)
  return composite
}

export function createCanonicalConsumerRuntime({ rootDir, db }) {
  const store = {
    ...createFileSystemCanonicalPublicationStore({ rootDir, db }),
  }
  function load({ paperId, consumerId, version = null, listeningPlaybackMaxBytes }, onValidatedSource) {
    if (
      typeof paperId !== 'string'
      || !SAFE_PAPER_ID.test(paperId)
      || paperId === '.'
      || paperId === '..'
    ) throw rejected({
      disposition: 'incompatible',
      diagnostics: [{ code: 'CANONICAL_PUBLICATION_PAPER_ID_INVALID' }],
    })
    const row = requireReadablePublication(paperId, version)
    if (row?.visibility === 'staff') version = row.version_name
    const consumerContract = consumerContractRefs[consumerId]
    if (!consumerContract) throw rejected({
      disposition: 'incompatible',
      diagnostics: [{ code: 'CONSUMER_CONTRACT_UNAVAILABLE' }],
    })
    const hitsBefore = validationCache.stats().hits
    const result = timeServerPhase('canonical', () => loadPaperForConsumptionSync({
      paperId,
      consumerId,
      ...(version ? { version } : {}),
    }, listeningPlaybackMaxBytes === undefined ? store
      : createFileSystemCanonicalPublicationStore({ rootDir, db, listeningPlaybackMaxBytes }), onValidatedSource,
    validationCache))
    // B8: the request log tells warm (validation cache hit) from cold opens.
    recordServerPhase(validationCache.stats().hits > hitsBefore ? 'canonical_hit' : 'canonical_miss', 0)
    if (result.disposition !== 'ready') throw rejected(result)
    if (row && (row.publication_digest !== result.publicationDigest
      || row.source_asset_version !== result.sourceAssetVersion)) throw publicationNotFound()
    return result
  }

  // BUB-481: playback bytes only. Same id checks, visibility gate and digest binding
  // to the readable row as load(), without validating the whole publication.
  function loadPlaybackBinding({ paperId, version = null }) {
    if (typeof paperId !== 'string' || !SAFE_PAPER_ID.test(paperId) || paperId === '.' || paperId === '..') {
      throw rejected({ disposition: 'incompatible', diagnostics: [{ code: 'CANONICAL_PUBLICATION_PAPER_ID_INVALID' }] })
    }
    const row = requireReadablePublication(paperId, version)
    if (row?.visibility === 'staff') version = row.version_name
    const binding = timeServerPhase('playback_binding', () => loadPublicationPlaybackBindingSync({ paperId, ...(version ? { version } : {}) }, store))
    if (!binding) throw publicationNotFound()
    if (binding.retryable) throw rejected({ disposition: 'retryable_unavailable', diagnostics: [{ code: binding.retryable }] })
    if (row && (row.publication_digest !== binding.publicationDigest
      || row.source_asset_version !== binding.sourceAssetVersion)) throw publicationNotFound()
    return binding
  }

  function resolveForItems({ consumerId, items }) {
    const candidates = items.filter(isActiveCanonicalItem)
    if (candidates.length === 0) return null
    if (candidates.some(
      (item) =>
        typeof item.detail?.paperId !== 'string'
        || !SAFE_PAPER_ID.test(item.detail.paperId)
        || !item.detail?.id,
    )) throw rejected({
      disposition: 'incompatible',
      diagnostics: [{ code: 'CANONICAL_SOURCE_PAPER_ID_UNAVAILABLE' }],
    })
    const paperIds = [...new Set(
      candidates.map((item) => item.detail.paperId),
    )]
    const consumptionsByPaperId = new Map(paperIds.map((paperId) => [
      paperId,
      load({ paperId, consumerId }),
    ]))
    for (const item of candidates) {
      const consumption = consumptionsByPaperId.get(item.detail.paperId)
      const selectedFamilyContractId = selectedFamilyContractIdForGroup({
        consumption,
        groupId: item.detail.id,
      })
      const expectedFamilyContractId = FAMILY_BY_GROUP_TYPE.get(
        item.detail.groupType,
      )
      if (
        !selectedFamilyContractId
        || (
          expectedFamilyContractId
          && selectedFamilyContractId !== expectedFamilyContractId
        )
        || (
          !expectedFamilyContractId
          && ![
            'application-writing',
            'continuation-writing',
          ].includes(selectedFamilyContractId)
        )
      ) throw rejected({
        disposition: 'incompatible',
        diagnostics: [{ code: 'CANONICAL_CONSUMER_GROUP_UNAVAILABLE' }],
      })
      selectConsumerGroupMode({
        consumption,
        familyContractId: selectedFamilyContractId,
        groupId: item.detail.id,
      })
    }
    if (paperIds.length === 1) return consumptionsByPaperId.get(paperIds[0])
    return composeConsumptions({ candidates, consumptionsByPaperId })
  }

  return Object.freeze({ load, loadPlaybackBinding, resolveForItems })
}
