// 写作题组是应用文还是读后续写：卷面和讲评栏都按它选样子。
import type { PaperAssetV1 } from '../../domain/paperAsset.ts'
import type { WholePaperConsumption } from '../paper-intelligence/canonicalConsumptionClient.ts'
import { selectedFamilyContractIdForGroup } from '../../../../shared/paper-canonical/consumerProjection.mjs'

export function writingTaskTypeForSurface({
  asset,
  consumption,
  groupId,
}: {
  asset: PaperAssetV1 | null
  consumption: WholePaperConsumption | null
  groupId: string
}): 'application' | 'continuation' | undefined {
  if (consumption) {
    const familyContractId = selectedFamilyContractIdForGroup({
      consumption,
      groupId,
    })
    if (familyContractId === 'application-writing') return 'application'
    if (familyContractId === 'continuation-writing') return 'continuation'
    return undefined
  }
  const group = asset?.content.groups[groupId]
  return group?.writingTaskId
    ? asset?.content.writingTasks?.[group.writingTaskId]?.taskType
    : undefined
}
