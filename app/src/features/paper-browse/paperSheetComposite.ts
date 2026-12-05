// BUB-325 trial: draw the groups of a draft, taken from several source papers,
// on the paper page's sheet in the draft's order.
//
// Each group keeps the model built from its own source paper (its consumption,
// asset, figures and asset base: buildPaperSheetModels). Only the cross-group
// facts come from the draft order: which groups sit next to each other (the
// family selections and the group blocks), and the reading passage letters
// (A, B, C... in draft order, the same rule as DraftPaperRail and the server's
// draftReadingPassageLetters). Question numbers stay the source numbers.
import type { PaperAssetV1, PaperContentBlock } from '../../domain/paperAsset'
import type { WholePaperConsumption } from '../paper-intelligence/canonicalConsumptionClient'
import type { GroupModel } from './PaperBrowsePage'
import { findWritingBlockRange } from '../paper-intelligence/writingPageModel.mjs'
import { projectVisibleStructureBlocks } from './paperBrowseCanonicalAssetProjection'

export type PaperSheetItem = { groupId: string; sourcePaperId: string }
export type PaperSheetSource = {
  loadedAsset: PaperAssetV1
  models: Record<string, GroupModel>
  consumption: WholePaperConsumption
}
export type PaperSheetMissing = { groupId: string; sourcePaperId: string; reason: string }

type Selection = WholePaperConsumption['selections'][number]
type StructureNode = NonNullable<WholePaperConsumption['visibleStructure']>[number]

function byGroupId<T>(list: ReadonlyArray<T> | undefined, groupId: string): T | undefined {
  return list?.find(entry => (entry as { groupId?: unknown })?.groupId === groupId)
}

/**
 * The sheet's projection of a paper slice: the paper page's walk over the
 * server's whole-paper visible structure (headings, instructions, page-break
 * hints), keeping only the sliced Group blocks. The paper page's projection
 * (projectAssetBlocksToCanonicalConsumption) also requires every Group of the
 * paper, which a slice does not have; assertScreenSlice has already bound each
 * sliced Group to its slot in that structure.
 */
export function projectPaperSliceAsset(asset: PaperAssetV1, consumption: WholePaperConsumption): PaperAssetV1 {
  const sliced = new Set(consumption.selections.flatMap(selection => selection.groupIds))
  if ([...sliced].some(groupId => !asset.content.groups[groupId])) throw new Error('Paper slice asset does not carry every sliced group')
  if (!Array.isArray(consumption.visibleStructure)) {
    // Plans before visible structure (manifest < 30): the asset's own order.
    return { ...asset, content: { ...asset.content,
      blocks: asset.content.blocks.filter(block => block.type !== 'group' || sliced.has(block.groupId)) } }
  }
  const structureGroupIds = new Set(consumption.visibleStructure.flatMap(node => node.kind === 'group' ? [node.groupId] : []))
  const blocks = projectVisibleStructureBlocks(asset.content.blocks, consumption.visibleStructure, structureGroupIds)
  const kept: PaperContentBlock[] = []
  for (const [index, block] of blocks.entries()) {
    if (block.type === 'group' && !sliced.has(block.groupId)) continue
    if (block.type === 'pageBreakHint') {
      const previous = blocks[index - 1]
      if (previous?.type === 'group' && !sliced.has(previous.groupId)) continue
    }
    kept.push(block)
  }
  return { ...asset, content: { ...asset.content, blocks: kept } }
}

export function composePaperSheet({ title, items, sources, unavailable = new Map() }: {
  title: string
  items: ReadonlyArray<PaperSheetItem>
  sources: ReadonlyMap<string, PaperSheetSource>
  unavailable?: ReadonlyMap<string, string>
}) {
  const missing: PaperSheetMissing[] = []
  const placed: Array<PaperSheetItem & { source: PaperSheetSource; selection: Selection }> = []
  for (const item of items) {
    const source = sources.get(item.sourcePaperId)
    if (!source) {
      missing.push({ ...item, reason: unavailable.get(item.sourcePaperId) ?? '来源卷没有打开' })
      continue
    }
    const selection = source.consumption.selections.find(entry => entry.groupIds.includes(item.groupId))
    if (!source.loadedAsset.content.groups[item.groupId] || !selection) {
      missing.push({ ...item, reason: '来源卷的整卷页不画这一组' })
      continue
    }
    if (placed.some(entry => entry.groupId === item.groupId)) {
      missing.push({ ...item, reason: '同一组在草稿里出现两次' })
      continue
    }
    placed.push({ ...item, source, selection })
  }
  if (!placed.length) throw new Error('草稿里没有能画在卷面上的题组')

  // Family selections in draft order (what the paper page uses to find a
  // group's neighbours, rhythm and grid lines).
  const selections = new Map<string, { mode: Selection['mode']; familyContractId: string; groupIds: string[];
    projectedOccurrences: unknown[]; projectedOccurrenceDigests: Array<{ groupId: string; digest: string }> }>()
  for (const { groupId, selection } of placed) {
    const key = `${selection.familyContractId}:${selection.mode}`
    const target = selections.get(key) ?? { mode: selection.mode, familyContractId: selection.familyContractId,
      groupIds: [], projectedOccurrences: [], projectedOccurrenceDigests: [] }
    target.groupIds.push(groupId)
    const occurrence = byGroupId(selection.projectedOccurrences, groupId)
    if (occurrence) target.projectedOccurrences.push(occurrence)
    const digest = byGroupId(selection.projectedOccurrenceDigests, groupId)
    if (digest) target.projectedOccurrenceDigests.push(digest)
    selections.set(key, target)
  }

  const first = placed[0].source
  const listeningSource = placed.find(entry => entry.selection.familyContractId === 'listening')?.source
  const visibleStructure: StructureNode[] = placed.flatMap(({ groupId, source }) => {
    const node = source.consumption.visibleStructure?.find(entry => entry.kind === 'group' && entry.groupId === groupId)
    return node ? [node] : []
  })
  const consumption: WholePaperConsumption = {
    ...first.consumption,
    // No publication of its own: keeps the review controls, PDF products and
    // notebook (all bound to one publication) off the draft sheet.
    publicationDigest: undefined,
    listeningAudio: listeningSource?.consumption.listeningAudio,
    visibleStructure,
    selections: [...selections.values()].map(selection => ({
      ...selection,
      projectedOccurrences: selection.projectedOccurrences.length === selection.groupIds.length
        ? selection.projectedOccurrences : undefined,
      projectedOccurrenceDigests: selection.projectedOccurrenceDigests.length
        ? selection.projectedOccurrenceDigests : undefined,
    })),
  }

  // A writing group is drawn as its own page from its source block range
  // (part heading, section heading, the group, the answer box), the same as
  // on the paper page; other groups are just their group block.
  const blocks: PaperContentBlock[] = placed.flatMap(({ groupId, source }) => {
    const sourceBlocks = source.loadedAsset.content.blocks
    const group = source.loadedAsset.content.groups[groupId]
    const range = source.models[groupId]?.kind === 'writing' ? findWritingBlockRange(source.loadedAsset, group) : null
    return range ? sourceBlocks.slice(range.startIdx, range.endIdx + 1)
      : [{ type: 'group', groupId } as PaperContentBlock]
  })
  const content = { ...first.loadedAsset.content, blocks, groups: {}, questions: {}, blanks: {}, writingTasks: {} } as PaperAssetV1['content']
  for (const source of new Set(placed.map(entry => entry.source))) {
    Object.assign(content.groups, source.loadedAsset.content.groups)
    Object.assign(content.questions, source.loadedAsset.content.questions)
    Object.assign(content.blanks!, source.loadedAsset.content.blanks ?? {})
    Object.assign(content.writingTasks!, source.loadedAsset.content.writingTasks ?? {})
  }
  const asset: PaperAssetV1 = { ...first.loadedAsset, paper: { ...first.loadedAsset.paper, title }, content }

  const models: Record<string, GroupModel> = {}
  let readingIndex = 0
  for (const { groupId, source, selection } of placed) {
    const model = source.models[groupId]
    if (model?.kind === 'reading' && selection.familyContractId === 'reading' && selection.mode === 'canonical') {
      const letter = String.fromCharCode(65 + readingIndex++) as 'A' | 'B' | 'C' | 'D'
      models[groupId] = { ...model, model: { ...model.model, canonicalReadingPassageLetter: letter } }
    } else {
      models[groupId] = model ?? { kind: 'error', message: '题组数据缺失' }
    }
  }
  return { asset, consumption, models, missing }
}
