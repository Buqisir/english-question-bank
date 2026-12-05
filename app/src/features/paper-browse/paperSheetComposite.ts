// BUB-325: draw the groups of a draft, taken from several source papers,
// on the paper page's sheet in the draft's order.
//
// Each group keeps the model built from its own source paper (its consumption,
// asset, figures and asset base: buildPaperSheetModels). The cross-group facts
// follow the draft, the same as the draft's 学生卷 print:
// - which groups sit next to each other (the family selections and blocks);
// - the reading passage letters (A, B, C... in draft order, the same rule as
//   DraftPaperRail and the server's draftReadingPassageLetters);
// - the question numbers (DP2-SPEC-3: 1..N in draft order, numberPaperSheet,
//   through the same shared functions as server/print-renderer.mjs);
// - the part headings (「第一部分 听力」..., one per run of a group type, the
//   rule of buildDraftPaperBlocks in server/draft-paper/draftPaperStore.mjs).
// A group the sheet cannot draw keeps its place as a visible placeholder.
import type { PaperAssetV1, PaperContentBlock } from '../../domain/paperAsset'
import type { WholePaperConsumption } from '../paper-intelligence/canonicalConsumptionClient'
import type { GroupModel } from './PaperBrowsePage'
import { findWritingBlockRange } from '../paper-intelligence/writingPageModel.mjs'
import { projectVisibleStructureBlocks } from './paperBrowseCanonicalAssetProjection'
import { draftQuestionNumberById, renumberDraftSelection } from '../../../../shared/paper-canonical/draftQuestionNumbers.mjs'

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

type Occurrence = { groupId: string; familyContractId?: string; numbering: ReadonlyArray<{ questionId: string; number: number }> }

function occurrenceOf(consumption: WholePaperConsumption, groupId: string): Occurrence | undefined {
  for (const selection of consumption.selections) {
    const occurrence = byGroupId(selection.projectedOccurrences as ReadonlyArray<Occurrence> | undefined, groupId)
    if (occurrence && Array.isArray(occurrence.numbering)) return occurrence
  }
  return undefined
}

/**
 * DP2-SPEC-3 on the sheet: every Question of the draft numbered 1..N in draft
 * order, through the same shared functions as the 学生卷 print. Each source
 * slice comes back with its occurrences renumbered, before any group model is
 * built from it, so every family's model (blank numbers, listening cues
 * included) shows the draft numbers. A group whose source did not open has no
 * known Question count: the numbers after it can differ from the print, and
 * `numbersUncertainAfter` names it so the sheet can say so.
 */
export function numberPaperSheet(
  items: ReadonlyArray<PaperSheetItem>,
  slices: ReadonlyMap<string, { consumption: WholePaperConsumption; asset: PaperAssetV1 }>,
) {
  const numberById = new Map<string, number>()
  const seen = new Set<string>()
  let next = 1
  let numbersUncertainAfter: string | null = null
  for (const item of items) {
    if (seen.has(item.groupId)) continue
    seen.add(item.groupId)
    const slice = slices.get(item.sourcePaperId)
    const questionIds = slice && (occurrenceOf(slice.consumption, item.groupId)?.numbering.map(entry => entry.questionId)
      ?? slice.asset.content.groups[item.groupId]?.questionIds)
    if (!questionIds) {
      numbersUncertainAfter ??= item.groupId
      continue
    }
    for (const [questionId, number] of draftQuestionNumberById(questionIds, next)) numberById.set(questionId, number)
    next += questionIds.length
  }
  const consumptions = new Map<string, WholePaperConsumption>()
  for (const [paperId, { consumption }] of slices) {
    consumptions.set(paperId, { ...consumption,
      selections: consumption.selections.map(selection => renumberDraftSelection(selection, numberById)) })
  }
  return { consumptions, numberById, numbersUncertainAfter }
}

// buildDraftPaperBlocks (server/draft-paper/draftPaperStore.mjs): a part
// heading 「第X部分 <题型>」 each time the group type changes, counted over the
// whole draft. The print hides the writing one, because a writing group
// carries its own source part and section headings (its block range below).
const SHEET_PART_LABELS: Record<string, string> = {
  listening: '听力', reading: '阅读理解', sevenChoices: '七选五', cloze: '完形填空', grammarFill: '语法填空', writing: '写作',
}
function chineseSectionNumber(index: number) {
  const numerals = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九', '十']
  if (index <= 10) return numerals[index]
  if (index < 20) return `十${numerals[index - 10]}`
  return String(index)
}

export function composePaperSheet({ title, items, sources, unavailable = new Map(), numberById = new Map() }: {
  title: string
  items: ReadonlyArray<PaperSheetItem>
  sources: ReadonlyMap<string, PaperSheetSource>
  unavailable?: ReadonlyMap<string, string>
  /** The draft numbers (numberPaperSheet), also written on the sheet asset's Questions. */
  numberById?: ReadonlyMap<string, number>
}) {
  const missing: PaperSheetMissing[] = []
  // Every draft group in draft order: drawn ones carry their source and
  // selection, the others keep their place for a placeholder.
  const slots: Array<PaperSheetItem & { source?: PaperSheetSource; selection?: Selection }> = []
  for (const item of items) {
    if (slots.some(entry => entry.groupId === item.groupId)) {
      // A draft holds a group once (the print never sees a repeat); a repeated
      // id cannot have a second card on one sheet.
      missing.push({ ...item, reason: '同一组在草稿里出现两次' })
      continue
    }
    const source = sources.get(item.sourcePaperId)
    if (!source) {
      missing.push({ ...item, reason: unavailable.get(item.sourcePaperId) ?? '来源卷没有打开' })
      slots.push({ ...item })
      continue
    }
    const selection = source.consumption.selections.find(entry => entry.groupIds.includes(item.groupId))
    if (!source.loadedAsset.content.groups[item.groupId] || !selection) {
      missing.push({ ...item, reason: '来源卷的整卷页不画这一组' })
      slots.push({ ...item, source })
      continue
    }
    slots.push({ ...item, source, selection })
  }
  const placed = slots.filter((slot): slot is PaperSheetItem & { source: PaperSheetSource; selection: Selection } =>
    Boolean(slot.source && slot.selection))
  const first = placed[0]?.source ?? sources.values().next().value
  if (!first) throw new Error('草稿里没有能画在卷面上的题组')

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

  const visibleStructure: StructureNode[] = placed.flatMap(({ groupId, source }) => {
    const node = source.consumption.visibleStructure?.find(entry => entry.kind === 'group' && entry.groupId === groupId)
    return node ? [node] : []
  })
  const consumption: WholePaperConsumption = {
    ...first.consumption,
    // No publication of its own: keeps the review controls, PDF products and
    // notebook (all bound to one publication) off the draft sheet.
    publicationDigest: undefined,
    // No players on a draft sheet: a source paper's audio and its segment
    // labels are keyed by that paper's numbers and cover its whole listening
    // part, so they cannot follow the draft's numbers or its other sources.
    // The sheet is for composing; the print carries no audio either.
    listeningAudio: undefined,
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
  // on the paper page and in the print; every other group is its group block
  // under the draft's part heading.
  const blocks: PaperContentBlock[] = []
  let previousType = ''
  let partIndex = 0
  for (const slot of slots) {
    const group = slot.source?.loadedAsset.content.groups[slot.groupId]
    if (group && group.groupType !== previousType) {
      partIndex += 1
      previousType = group.groupType
      if (group.groupType !== 'writing') blocks.push({ type: 'partHeading', partId: `sheet-part-${partIndex}`,
        text: `第${chineseSectionNumber(partIndex)}部分 ${SHEET_PART_LABELS[group.groupType] ?? '综合练习'}` })
    }
    const range = group && slot.selection && slot.source?.models[slot.groupId]?.kind === 'writing'
      ? findWritingBlockRange(slot.source.loadedAsset, group) : null
    if (range) blocks.push(...slot.source!.loadedAsset.content.blocks.slice(range.startIdx, range.endIdx + 1))
    else blocks.push({ type: 'group', groupId: slot.groupId })
  }
  const content = { ...first.loadedAsset.content, blocks, groups: {}, questions: {}, blanks: {}, writingTasks: {} } as PaperAssetV1['content']
  for (const source of new Set(placed.map(entry => entry.source))) {
    Object.assign(content.groups, source.loadedAsset.content.groups)
    Object.assign(content.questions, source.loadedAsset.content.questions)
    Object.assign(content.blanks!, source.loadedAsset.content.blanks ?? {})
    Object.assign(content.writingTasks!, source.loadedAsset.content.writingTasks ?? {})
  }
  // The rail's question ranges and anything else that reads the asset show
  // the draft numbers too.
  for (const [questionId, question] of Object.entries(content.questions)) {
    const questionNo = numberById.get(questionId)
    if (questionNo !== undefined) content.questions[questionId] = { ...question, questionNo }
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
      models[groupId] = model ?? { kind: 'error', message: '题组数据缺失', openHref: paperPageHref(source.consumption.paperId, groupId) }
    }
  }
  for (const entry of missing) {
    if (models[entry.groupId]) continue
    models[entry.groupId] = { kind: 'error', message: entry.reason, openHref: paperPageHref(entry.sourcePaperId, entry.groupId) }
  }
  return { asset, consumption, models, missing }
}

/** The source paper page, opened at this group: where a placeholder sends the teacher. */
export function paperPageHref(paperId: string, groupId: string) {
  return `/?view=paper-browse&paperId=${encodeURIComponent(paperId)}&focusGroupId=${encodeURIComponent(groupId)}`
}

/** The glyph the paper fonts lack, read from requiredPaperFontRuns' error. */
export function missingGlyphText(error: unknown) {
  const cause = (error as { cause?: unknown })?.cause
  const match = /U\+([0-9A-F]{4,6})/.exec(String((cause as Error)?.message ?? (error as Error)?.message ?? ''))
  if (!match) return '这组的文字没能对上试卷字体'
  return `试卷字体里没有「${String.fromCodePoint(parseInt(match[1], 16))}」（U+${match[1]}）`
}
