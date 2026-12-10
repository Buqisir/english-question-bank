import { apiErrorFromResponse, apiFetchKeepingNetworkErrors } from '../../services/httpClient.ts'
import {
  assertCanonicalConsumptionVisibleStructure,
} from '../../../../shared/paper-canonical/visibleStructure.mjs'
import { assertScreenContractBindings } from '../../../../shared/paper-canonical/screenContractBindings.mjs'

export type WholePaperConsumption = {
  disposition: 'ready'
  paperId: string
  paperSourceType?: string
  paperHeaderTitle?: string
  sourceAssetVersion: number | null
  sourceAssetDigest?: string
  publicationDigest?: string
  listeningAudio?: {
    relativePath: string
    sha256: string
    byteLength: number
    durationSeconds: number
    mediaType: 'audio/mpeg'
    url: string
    /** 省流量音轨（F2，开关打开且有 Opus 时才有）：listeningAudioSource 挑。 */
    renditions?: ReadonlyArray<{ id: string; url: string; mediaType: string; byteLength: number }>
    segments?: ReadonlyArray<{
      segmentId: string
      questionNumbers: ReadonlyArray<number>
      firstQuestionId: string
      startSeconds: number
      endSeconds: number
    }>
  }
  authorityRef?: {
    manifestId: string
    manifestVersion: string
    manifestDigest: string
  }
  profileRef?: {
    profileId: string
    profileVersion: string
    profileDigest: string
  }
  visibleStructureDigest?: string
  consumerContractRef?: {
    id: string
    version: string
    digest: string
  }
  visibleStructure?: ReadonlyArray<
    | {
        kind: 'part'
        partId: string
        instructionId: string
      }
    | {
        kind: 'section'
        sectionId: string
        instructionId: string
      }
    | {
        kind: 'instruction'
        instructionId: string
        placement: 'part_heading' | 'section_heading' | 'group_instruction'
        text: string
        renderPolicy: 'render'
      }
    | {
        kind: 'group'
        slotId: string
        groupId: string
        familyContractId: string
      }
  >
  selections: ReadonlyArray<{
    mode: 'canonical' | 'legacy'
    familyContractId: string
    groupIds: ReadonlyArray<string>
    projectedOccurrences?: ReadonlyArray<unknown>
    projectedOccurrenceDigests?: ReadonlyArray<{
      groupId: string
      digest: string
    }>
  }>
}

export async function loadScreenConsumption(
  paperId: string,
  fetchImpl: typeof fetch = apiFetchKeepingNetworkErrors,
  reviewRevision?: string | null,
): Promise<WholePaperConsumption> {
  const endpoint = reviewRevision
    ? `/api/import-review-preview/revisions/${encodeURIComponent(reviewRevision)}/consumption`
    : `/api/paper-canonical/consumption?paperId=${encodeURIComponent(paperId)}`
  const response = await fetchImpl(endpoint)
  if (!response.ok) throw await apiErrorFromResponse(response)
  return parseScreenConsumption(await response.json(), paperId)
}

export function parseScreenConsumption(payload: unknown, paperId: string): WholePaperConsumption {
  const consumption = payload as WholePaperConsumption
  if (
    consumption?.disposition !== 'ready'
    || consumption.paperId !== paperId
    || !Array.isArray(consumption.selections)
    || (
      Number(consumption.authorityRef?.manifestVersion) >= 30
      && !Array.isArray(consumption.visibleStructure)
    )
    || (
      Number(consumption.authorityRef?.manifestVersion) >= 31
      && (
        !consumption.profileRef
        || typeof consumption.visibleStructureDigest !== 'string'
      )
    )
  ) throw new Error('Canonical consumption response is incomplete')
  assertScreenContractBindings(consumption)
  if (
    Array.isArray(consumption.visibleStructure)
    || Number(consumption.authorityRef?.manifestVersion) >= 30
  ) assertCanonicalConsumptionVisibleStructure(consumption)
  return consumption
}

export function canonicalConsumptionForGroup(
  consumption: WholePaperConsumption,
  familyContractId: 'cloze' | 'grammar-fill' | 'seven-choices' | 'reading' | 'application-writing' | 'continuation-writing' | 'listening',
  groupId: string,
): WholePaperConsumption {
  selectConsumerGroupMode({ consumption, familyContractId, groupId })
  return consumption
}

export function canonicalModeForGroup(
  consumption: WholePaperConsumption,
  familyContractId: 'cloze' | 'grammar-fill' | 'seven-choices' | 'reading' | 'application-writing' | 'continuation-writing' | 'listening',
  groupId: string,
): 'canonical' | 'legacy' {
  return selectConsumerGroupMode({
    consumption,
    familyContractId,
    groupId,
  }).mode
}
import { selectConsumerGroupMode } from '../../../../shared/paper-canonical/consumerProjection.mjs'
