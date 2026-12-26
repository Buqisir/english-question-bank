// 整卷页每组题的卷面数据：从卷面和 Consumption Plan 算出各题型要的模型。只算，不带界面；题组签名按载入的 Plan 记住，算不出来的题组往控制台报一条。
import type { GrammarFillScreenRuling } from '../../../../shared/papersurface/blankRuling.mjs'
import { errorText, isChineseReason } from '../shared/errorCopy'
import {
  buildPaperAssetSurfaceModel,
  type PaperAssetSurfaceModel,
} from '../paper-intelligence/paperAssetSurfaceAdapter.ts'
import {
  buildCanonicalConsumptionSurfaceData,
  buildCanonicalApplicationWritingConsumptionSurfaceData,
  buildCanonicalContinuationWritingConsumptionSurfaceData,
  buildCanonicalReadingConsumptionSurfaceData,
  type CanonicalApplicationWritingPromptBlock,
  type CanonicalReadingSurfaceBlock,
} from '../../../../shared/paper-normalization/canonicalPaperGroupSurfaceAdapter.mjs'
import {
  projectCanonicalConsumerGroup,
  selectedFamilyContractIdForGroup,
} from '../../../../shared/paper-canonical/consumerProjection.mjs'
import {
  buildSevenChoicesSurfaceModel,
  type SevenChoicesSurfaceModel,
} from '../paper-intelligence/sevenChoicesSurfaceAdapter.ts'
import { buildClozePaperView, type ClozePaperViewModel } from '../paper-intelligence/clozePaperViewAdapter.ts'
import {
  buildGrammarFillPaperView,
  type GrammarFillPaperViewModel,
} from '../paper-intelligence/grammarFillPaperViewAdapter.ts'
import {
  canonicalModeForGroup,
  canonicalConsumptionForGroup,
  type WholePaperConsumption,
} from '../paper-intelligence/canonicalConsumptionClient.ts'
import { buildWritingPaperView, type WritingPaperViewModel } from '../paper-intelligence/writingPaperViewAdapter.ts'
import { projectAssetBlocksToCanonicalConsumption } from './paperBrowseCanonicalAssetProjection.ts'
import type { loadPaperBrowseOpen } from './paperBrowseOpenClient.ts'
import type { PaperAssetV1, PaperContentBlock } from '../../domain/paperAsset.ts'

export type GroupModel =
  | {
      kind: 'reading'
      model: {
        surfaceData: PaperAssetSurfaceModel['surfaceData']
        overview: string
        teachingContent: PaperAssetSurfaceModel['teachingContent']
        analysisByQuestionId: PaperAssetSurfaceModel['analysisByQuestionId']
        evidenceKindById: PaperAssetSurfaceModel['evidenceKindById']
        canonicalReadingBlocks: ReadonlyArray<CanonicalReadingSurfaceBlock>
        canonicalReadingPassageLetter?: 'A' | 'B' | 'C' | 'D'
        canonicalReadingSemanticSignature: string
      }
    }
  | { kind: 'sevenChoices'; model: SevenChoicesSurfaceModel }
  | { kind: 'cloze'; model: ClozePaperViewModel }
  | { kind: 'grammarFill'; model: GrammarFillPaperViewModel }
  | {
      kind: 'listening'
      model: {
        surfaceData: ReturnType<typeof buildCanonicalConsumptionSurfaceData>['surfaceData']
      }
    }
  | {
      kind: 'writing'
      model: Pick<WritingPaperViewModel, 'surfaceData' | 'pageModel'> & {
        multipleApplicationNotices?: true
        canonicalPromptBlocks?: ReadonlyArray<CanonicalApplicationWritingPromptBlock>
        canonicalContinuationMaterialBlocks?: ReadonlyArray<{
          readonly nodeId: string
          readonly inlines: ReadonlyArray<{
            readonly nodeId: string
            readonly text: string
          }>
        }>
      }
    }
  | { kind: 'errorCorrection'; paragraphs: Array<{ paragraphId: string; nodes: Array<{ type: 'text'; text: string }> }> }
  | { kind: 'unsupported'; groupType: string }
  /** openHref (draft sheet only): where the placeholder sends the teacher to see the group. */
  | { kind: 'error'; message: string; openHref?: string }

export function grammarFillScreenRulingFromSurfaceData(
  surfaceData: unknown,
): GrammarFillScreenRuling | undefined {
  if (
    !surfaceData
    || typeof surfaceData !== 'object'
    || !('grammarFillScreenRuling' in surfaceData)
  ) return undefined
  const ruling = surfaceData.grammarFillScreenRuling
  return ruling && typeof ruling === 'object'
    ? ruling as GrammarFillScreenRuling
    : undefined
}

// BUB-325: one paper's group models, built from its own consumption and asset.
// The paper page calls it once; a draft sheet calls it once per source paper.
export function buildPaperSheetModels({ sourceAsset, canonicalConsumption, resolvedBase, loadedFigures,
  readingAnalysis, sevenChoicesAnalysis }: Pick<Awaited<ReturnType<typeof loadPaperBrowseOpen>>,
  'sourceAsset' | 'canonicalConsumption' | 'resolvedBase' | 'loadedFigures' | 'readingAnalysis' | 'sevenChoicesAnalysis'>,
projectAsset: (asset: PaperAssetV1, consumption: WholePaperConsumption) => PaperAssetV1 = projectAssetBlocksToCanonicalConsumption) {
  const loadedAsset = projectAsset(sourceAsset, canonicalConsumption)
  const groupBlocks = loadedAsset.content.blocks.filter(
    (block): block is Extract<PaperContentBlock, { type: 'group' }> => block.type === 'group',
  )
  const renderedGroupIds = groupBlocks.map((block) => block.groupId)
  // Resolve each Consumer Contract-selected family mode before publishing
  // any group model. Canonical mode consumes only its projection; explicit
  // whole-family legacy mode may use the retained legacy renderer.
  const selectedModels = new Map<string, GroupModel>()
  for (const block of groupBlocks) {
    const group = loadedAsset.content.groups[block.groupId]
    const selectedFamilyContractId =
      selectedFamilyContractIdForGroup({
        consumption: canonicalConsumption,
        groupId: block.groupId,
      })
    if (group?.groupType === 'listening') {
      const listening = buildCanonicalConsumptionSurfaceData({
        consumption: canonicalConsumptionForGroup(
          canonicalConsumption,
          'listening',
          block.groupId,
        ),
        familyContractId: 'listening',
        groupId: block.groupId,
      })
      selectedModels.set(block.groupId, {
        kind: 'listening',
        model: { surfaceData: listening.surfaceData },
      })
    } else if (group?.groupType === 'cloze') {
      selectedModels.set(block.groupId, {
        kind: 'cloze',
        model: buildClozePaperView({
          asset: loadedAsset,
          groupId: block.groupId,
          canonicalConsumption: canonicalConsumptionForGroup(
            canonicalConsumption,
            'cloze',
            block.groupId,
          ),
        }),
      })
    } else if (group?.groupType === 'grammarFill') {
      selectedModels.set(block.groupId, {
        kind: 'grammarFill',
        model: buildGrammarFillPaperView({
          asset: loadedAsset,
          groupId: block.groupId,
          canonicalConsumption: canonicalConsumptionForGroup(
            canonicalConsumption,
            'grammar-fill',
            block.groupId,
          ),
        }),
      })
    } else if (group?.groupType === 'sevenChoices') {
      let sevenChoicesMode: 'canonical' | 'legacy'
      try {
        sevenChoicesMode = canonicalModeForGroup(
          canonicalConsumption,
          'seven-choices',
          block.groupId,
        )
      } catch {
        continue
      }
      if (sevenChoicesMode === 'legacy' && !sevenChoicesAnalysis) continue
      selectedModels.set(block.groupId, {
        kind: 'sevenChoices',
        model: buildSevenChoicesSurfaceModel({
          asset: loadedAsset,
          analysis: sevenChoicesAnalysis,
          groupId: block.groupId,
          ...(sevenChoicesMode === 'canonical'
            ? {
                canonicalConsumption: canonicalConsumptionForGroup(
                  canonicalConsumption,
                  'seven-choices',
                  block.groupId,
                ),
              }
            : {}),
        }),
      })
    } else if (group?.groupType === 'reading') {
      const readingMode = canonicalModeForGroup(
        canonicalConsumption,
        'reading',
        block.groupId,
      )
      if (readingMode === 'canonical') {
        const canonicalReading =
          buildCanonicalReadingConsumptionSurfaceData({
            consumption: canonicalConsumptionForGroup(
              canonicalConsumption,
              'reading',
              block.groupId,
            ),
            groupId: block.groupId,
          })
        const analysisModel = readingAnalysis
          ? buildPaperAssetSurfaceModel({
              asset: loadedAsset,
              analysis: readingAnalysis,
              groupId: block.groupId,
              figures: loadedFigures,
              canonicalFigures: canonicalReading.richBlocks.filter(block => block.kind === 'figure'),
              canonicalParagraphs: canonicalReading.richBlocks.flatMap(block => block.kind === 'paragraph' ? [block] : []),
              assetBase: resolvedBase,
            })
          : null
        selectedModels.set(block.groupId, {
          kind: 'reading',
          model: {
            surfaceData: {
              ...canonicalReading.surfaceData,
              evidence: analysisModel?.surfaceData.evidence ?? [],
            },
            overview: analysisModel?.overview ?? '',
            teachingContent: analysisModel?.teachingContent ?? null,
            analysisByQuestionId:
              analysisModel?.analysisByQuestionId ?? {},
            evidenceKindById:
              analysisModel?.evidenceKindById ?? {},
            canonicalReadingBlocks: canonicalReading.richBlocks,
            canonicalReadingPassageLetter:
              canonicalReading.passageLetter,
            canonicalReadingSemanticSignature:
              canonicalReading.semanticDigest,
          },
        })
      } else {
        if (!readingAnalysis) continue
        selectedModels.set(block.groupId, {
          kind: 'reading',
          model: {
            ...buildPaperAssetSurfaceModel({
              asset: loadedAsset,
              analysis: readingAnalysis,
              groupId: block.groupId,
              figures: loadedFigures,
              assetBase: resolvedBase,
            }),
            canonicalReadingBlocks: [],
            canonicalReadingSemanticSignature: '',
          },
        })
      }
    } else if (
      group?.groupType === 'writing'
      && selectedFamilyContractId === 'application-writing'
    ) {
      const writingMode = canonicalModeForGroup(
        canonicalConsumption,
        'application-writing',
        block.groupId,
      )
      if (writingMode === 'canonical') {
        const canonicalWriting =
          buildCanonicalApplicationWritingConsumptionSurfaceData({
            consumption: canonicalConsumptionForGroup(
              canonicalConsumption,
              'application-writing',
              block.groupId,
            ),
            groupId: block.groupId,
            renderedGroupIds,
          })
        selectedModels.set(block.groupId, {
          kind: 'writing',
          model: {
            surfaceData: canonicalWriting.surfaceData,
            pageModel: canonicalWriting.pageModel,
            canonicalPromptBlocks: canonicalWriting.promptBlocks,
            multipleApplicationNotices: canonicalWriting.multipleApplicationNotices,
          },
        })
      } else {
        selectedModels.set(block.groupId, {
          kind: 'writing',
          model: buildWritingPaperView({
            asset: loadedAsset,
            groupId: block.groupId,
          }),
        })
      }
    } else if (
      group?.groupType === 'writing'
      && selectedFamilyContractId === 'continuation-writing'
    ) {
      const writingMode = canonicalModeForGroup(
        canonicalConsumption,
        'continuation-writing',
        block.groupId,
      )
      if (writingMode === 'canonical') {
        const canonicalWriting =
          buildCanonicalContinuationWritingConsumptionSurfaceData({
            consumption: canonicalConsumptionForGroup(
              canonicalConsumption,
              'continuation-writing',
              block.groupId,
            ),
            groupId: block.groupId,
            renderedGroupIds,
          })
        selectedModels.set(block.groupId, {
          kind: 'writing',
          model: {
            surfaceData: canonicalWriting.surfaceData,
            pageModel: canonicalWriting.pageModel,
            canonicalContinuationMaterialBlocks:
              canonicalWriting.materialBlocks,
          },
        })
      } else {
        selectedModels.set(block.groupId, {
          kind: 'writing',
          model: buildWritingPaperView({
            asset: loadedAsset,
            groupId: block.groupId,
          }),
        })
      }
    }
  }

  const models: Record<string, GroupModel> = {}
  for (const block of groupBlocks) {
    const group = loadedAsset.content.groups[block.groupId]
    if (!group) {
      models[block.groupId] = { kind: 'error', message: '题组数据缺失' }
      continue
    }
    try {
      if (selectedFamilyContractIdForGroup({ consumption: canonicalConsumption, groupId: block.groupId }) === 'error-correction') {
        const correction = projectCanonicalConsumerGroup({ consumption: canonicalConsumption,
          groupId: block.groupId, familyContractId: 'error-correction' }) as { paragraphs: Extract<GroupModel, { kind: 'errorCorrection' }>['paragraphs'] }
        models[block.groupId] = { kind: 'errorCorrection', paragraphs: correction.paragraphs }
      } else if (group.groupType === 'listening') {
        const selectedModel = selectedModels.get(block.groupId)
        if (!selectedModel) throw new Error('听力消费计划不完整')
        models[block.groupId] = selectedModel
      } else if (group.groupType === 'reading') {
        const selectedModel = selectedModels.get(block.groupId)
        if (!selectedModel) throw new Error('阅读消费计划不完整')
        models[block.groupId] = selectedModel
      } else if (group.groupType === 'sevenChoices') {
        const selectedModel = selectedModels.get(block.groupId)
        if (!selectedModel) {
          if (!sevenChoicesAnalysis) throw new Error('未找到已审阅七选五解析')
          throw new Error('七选五消费计划不完整')
        }
        models[block.groupId] = selectedModel
      } else if (group.groupType === 'cloze') {
        models[block.groupId] = selectedModels.get(block.groupId)!
      } else if (group.groupType === 'grammarFill') {
        models[block.groupId] = selectedModels.get(block.groupId)!
      } else if (group.groupType === 'writing') {
        const selectedModel = selectedModels.get(block.groupId)
        if (!selectedModel) throw new Error('写作消费计划不完整')
        models[block.groupId] = selectedModel
      } else {
        models[block.groupId] = { kind: 'unsupported', groupType: group.groupType }
      }
    } catch (e) {
      if (!(e instanceof Error && isChineseReason(e.message))) console.error('PaperBrowse group model failed:', block.groupId, e)
      models[block.groupId] = {
        kind: 'error',
        message: errorText(e),
      }
    }
  }
  return { loadedAsset, models }
}

// 滚动时 scrollspy 换高亮会让整页重渲；每张题卡原来都重新投影一遍、对整组算 sha256，
// 只为拿两个签名（Owner 2026-12-05「整卷页上下拉有阻尼感」）。按载入的 consumption 对象记住。
// The loaded consumption is not deep-frozen, so the projection module's own cache does not apply.
// Precondition: a consumption is replaced whole (reload, slice, renumber all make new objects), never
// mutated in place; an in-place edit would leave stale signatures here.
const groupSignatureCache = new WeakMap<object, Map<string, { semanticSignature?: string; occurrenceSignature?: string }>>()
export function canonicalGroupSignatures(consumption: object, familyContractId: string, groupId: string) {
  let byGroup = groupSignatureCache.get(consumption)
  if (!byGroup) {
    byGroup = new Map()
    groupSignatureCache.set(consumption, byGroup)
  }
  const key = `${familyContractId}\u0000${groupId}`
  let signatures = byGroup.get(key)
  if (!signatures) {
    const projected = projectCanonicalConsumerGroup({
      consumption: consumption as Parameters<typeof projectCanonicalConsumerGroup>[0]['consumption'],
      familyContractId,
      groupId,
    }) as { semanticSignature?: string; occurrenceSignature?: string }
    signatures = { semanticSignature: projected.semanticSignature, occurrenceSignature: projected.occurrenceSignature }
    byGroup.set(key, signatures)
  }
  return signatures
}
