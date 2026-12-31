import path from 'node:path'
import { statSync } from 'node:fs'
import { publicationNotFound, requireReadablePublication } from './visibility.mjs'
import { consumerContractRefs, resolveConsumerContract } from '../../shared/paper-canonical/consumers.mjs'
import {
  admitValidatedConsumption,
  canonicalValidationCacheState,
  canonicalVersionDirectory,
  readValidatedSourceRecord,
  createCanonicalValidationCache,
  createFileSystemCanonicalPublicationStore,
  loadPaperForConsumptionSync,
  loadPublicationPlaybackBindingSync,
} from './publication.mjs'
import { recordServerPhase, timeServerPhase } from '../serverTiming.mjs'
import { noteCanonicalSyncCold } from './canonicalSyncCold.mjs'
import { canonicalValidatorIdentityHint, runCanonicalValidationWorker } from './runCanonicalValidationWorker.mjs'
import { readValidatedConsumption, versionStatFingerprint } from './validatedConsumptionCache.mjs'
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

// BUB-504: the on-disk validated-consumption cache directory used by the
// validation worker, or null (the default: every cold open validates in full).
let validatedCacheDir = null

export function configureCanonicalValidatedCache({ dir = null } = {}) {
  validatedCacheDir = typeof dir === 'string' && path.isAbsolute(dir) ? dir : null
}

/**
 * BUB-504: serves a cold paper from the on-disk validated cache on the calling
 * thread. Production measurement (largest paper, 80 MB version directory):
 * reading and checking the 525 KB entry and the source bytes takes ~10 ms, while
 * a fresh validation worker spends ~2 s just importing the validation modules.
 * So a hit never starts a worker. `state` comes from canonicalValidationCacheState.
 * Entries or source bytes over 4 MiB stay with the worker, so a hit never holds
 * the event loop for long (the largest production entry is 525 KB).
 * Returns true when the entry was admitted into `validationCache`; any doubt is
 * false and the caller falls back to the worker (which validates in full).
 */
const SERVING_THREAD_MAX_BYTES = 4 * 1024 * 1024

function compatibilityAssetBytes(versionDir) {
  try {
    return statSync(path.join(versionDir, 'paper-asset.json')).size
  } catch (error) {
    return error?.code === 'ENOENT' ? 0 : Infinity
  }
}

export function admitCanonicalFromDisk({ rootDir, store, validationCache: cache, cacheDir, identity, state, includeSource }) {
  if (!cacheDir || typeof identity !== 'string' || !state?.ref) return false
  try {
    const versionDir = canonicalVersionDirectory(rootDir, state.ref)
    if (!versionDir) return false
    const hit = readValidatedConsumption({ cacheDir, identity, cacheKey: state.key, ref: state.ref, versionDir, maxBytes: SERVING_THREAD_MAX_BYTES })
    if (!hit) return false
    let source = null
    if (includeSource) {
      if (!(hit.publicationSource.byteLength <= SERVING_THREAD_MAX_BYTES)) return false
      // The source file's size is pinned by the fingerprint checked above; the
      // compatibility asset is read and parsed too, so bound it as well.
      if (!(compatibilityAssetBytes(versionDir) <= SERVING_THREAD_MAX_BYTES)) return false
      source = readValidatedSourceRecord(store, state.ref, { sourceAssetDigest: hit.sourceAssetDigest, publicationSource: hit.publicationSource })
      if (!source) return false
    }
    // Nothing changed while the entry and the source bytes were read; admit
    // re-checks the in-memory fingerprint taken when the request was planned.
    if (versionStatFingerprint(versionDir)?.text !== hit.fingerprint) return false
    return admitValidatedConsumption(cache, store, { key: state.key, fingerprint: state.fingerprint, ref: state.ref,
      consumption: hit.consumption, publicationSource: hit.publicationSource, source })
  } catch {
    return false
  }
}

/**
 * BUB-504: computes the validator identity in the validation worker soon after
 * startup, so the first cold open does not pay for it. Never throws.
 */
export async function prewarmCanonicalValidatorIdentity({ runWorker = runCanonicalValidationWorker } = {}) {
  if (!validatedCacheDir || canonicalValidatorIdentityHint()) return canonicalValidatorIdentityHint()
  await runWorker('validator-identity', { identityOnly: true })
  return canonicalValidatorIdentityHint()
}

/**
 * BUB-503: runs a planPrepare() job in the validation worker and admits its
 * result into this process's validation cache. Never throws; the following
 * synchronous load() hits the cache, or validates in full if nothing was admitted.
 */
export async function completeCanonicalPrepare(plan, { runWorker = runCanonicalValidationWorker } = {}) {
  if (!plan) return 'skipped'
  const waited = performance.now()
  const result = await runWorker(plan.key, plan.job)
  recordServerPhase('canonical_worker', performance.now() - waited)
  if (!result) return 'fallback'
  if (result.persisted === 'hit') recordServerPhase('canonical_worker_disk_hit', 0)
  if (result.key !== plan.cacheKey) return 'stale'
  const started = performance.now()
  try {
    const admitted = admitValidatedConsumption(validationCache,
      createFileSystemCanonicalPublicationStore({ rootDir: plan.job.rootDir, db: null }),
      { ...result, ref: plan.ref })
    return admitted ? 'admitted' : 'stale'
  } catch {
    return 'fallback'
  } finally {
    recordServerPhase('canonical_admit', performance.now() - started)
  }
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

export function isActiveCanonicalItem(item) {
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
    const loadStarted = performance.now()
    const result = timeServerPhase('canonical', () => loadPaperForConsumptionSync({
      paperId,
      consumerId,
      ...(version ? { version } : {}),
    }, listeningPlaybackMaxBytes === undefined ? store
      : createFileSystemCanonicalPublicationStore({ rootDir, db, listeningPlaybackMaxBytes }), onValidatedSource,
    validationCache))
    // B8: the request log tells warm (validation cache hit) from cold opens.
    const hit = validationCache.stats().hits > hitsBefore
    recordServerPhase(hit ? 'canonical_hit' : 'canonical_miss', 0)
    // BUB-554: a miss inside a request is a full validation on the main thread; the route
    // should have declared its papers (canonicalTargets) so the worker did it first.
    if (!hit) noteCanonicalSyncCold({ paperId, consumerId, ms: performance.now() - loadStarted })
    if (result.disposition !== 'ready') throw rejected(result)
    if (row && (row.publication_digest !== result.publicationDigest
      || row.source_asset_version !== result.sourceAssetVersion)) throw publicationNotFound()
    return result
  }

  // BUB-503: the synchronous half of an off-thread cold validation. Same id
  // checks and visibility gate as load(): a reader who may not open the paper
  // never starts a validation. Returns null when load() would hit the cache or
  // there is nothing to prepare; errors are left for load() to report.
  function planPrepare({ paperId, consumerId, version = null }, { includeSource = false } = {}) {
    if (typeof paperId !== 'string' || !SAFE_PAPER_ID.test(paperId) || paperId === '.' || paperId === '..') return null
    if (!consumerContractRefs[consumerId]) return null
    const row = requireReadablePublication(paperId, version)
    if (row?.visibility === 'staff') version = row.version_name
    const request = { paperId, consumerId, ...(version ? { version } : {}) }
    const state = canonicalValidationCacheState(request, store, validationCache, { requireSource: includeSource })
    if (!state || state.cached) return null
    // BUB-504: an on-disk hit is admitted here (~10 ms) instead of starting a worker.
    const identity = validatedCacheDir ? canonicalValidatorIdentityHint() : null
    if (identity) {
      const started = performance.now()
      const admitted = admitCanonicalFromDisk({ rootDir, store, validationCache, cacheDir: validatedCacheDir, identity, state, includeSource })
      recordServerPhase(admitted ? 'canonical_disk_hit' : 'canonical_disk_miss', performance.now() - started)
      if (admitted) return null
    }
    return {
      key: `${state.key}\n${includeSource ? 'source' : 'plain'}`,
      ref: state.ref,
      cacheKey: state.key,
      job: { rootDir, request, refs: state.refs, includeSource,
        ...(validatedCacheDir ? { cacheDir: validatedCacheDir, validatorIdentity: canonicalValidatorIdentityHint() } : {}) },
    }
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

  return Object.freeze({ load, loadPlaybackBinding, planPrepare, resolveForItems })
}
