import type { WholePaperConsumption } from '../paper-intelligence/canonicalConsumptionClient.ts'
import type { PaperAssetV1, PaperContentBlock } from '../../domain/paperAsset.ts'

/** 各题型前后的标题、说明归谁，下一组是谁。五种题型的写法几乎一样，这里原样放着，还没合成一套。 */
export function paperBlockPlan(asset: PaperAssetV1 | null, canonicalConsumption: WholePaperConsumption | null) {
  const canonicalReadingGroupIds =
    canonicalConsumption?.selections.find(
      (selection) =>
        selection.familyContractId === 'reading'
        && selection.mode === 'canonical',
    )?.groupIds ?? []
  const nextReadingGroupIdByPredecessorGroupId = new Map(
    canonicalReadingGroupIds.slice(0, -1).map((groupId, index) => [
      groupId,
      canonicalReadingGroupIds[index + 1],
    ]),
  )
  const firstReadingGroupBlockIndex = asset
    ? asset.content.blocks.findIndex(
        (block) =>
          block.type === 'group'
          && block.groupId === canonicalReadingGroupIds[0],
      )
    : -1
  const lastReadingGroupBlockIndex = asset
    ? asset.content.blocks.findLastIndex(
        (block) =>
          block.type === 'group'
          && block.groupId
            === canonicalReadingGroupIds[canonicalReadingGroupIds.length - 1],
      )
    : -1
  const nextSectionAfterReading =
    asset && lastReadingGroupBlockIndex >= 0
      ? asset.content.blocks
          .slice(lastReadingGroupBlockIndex + 1)
          .find((block) => block.type === 'sectionHeading')
      : undefined
  let firstReadingPredecessorBlockIndex = -1
  let readingChromeStartBlockIndex = firstReadingGroupBlockIndex
  if (asset && firstReadingGroupBlockIndex >= 0) {
    for (let index = firstReadingGroupBlockIndex - 1; index >= 0; index -= 1) {
      const block = asset.content.blocks[index]
      if (
        block.type === 'instruction'
        || block.type === 'sectionHeading'
        || block.type === 'partHeading'
      ) {
        if (firstReadingPredecessorBlockIndex < 0) {
          firstReadingPredecessorBlockIndex = index
        }
        readingChromeStartBlockIndex = index
        continue
      }
      if (block.type === 'pageBreakHint') continue
      if (block.type === 'group') break
      break
    }
  }
  const isReadingChromeBlock = (index: number) =>
    index >= readingChromeStartBlockIndex
    && index < firstReadingGroupBlockIndex
  const canonicalSevenChoicesGroupIds =
    canonicalConsumption?.selections.find(
      (selection) =>
        selection.familyContractId === 'seven-choices'
        && selection.mode === 'canonical',
    )?.groupIds ?? []
  const firstSevenChoicesGroupBlockIndex = asset
    ? asset.content.blocks.findIndex(
        (block) =>
          block.type === 'group'
          && block.groupId === canonicalSevenChoicesGroupIds[0],
      )
    : -1
  const lastSevenChoicesGroupBlockIndex = asset
    ? asset.content.blocks.findLastIndex(
        (block) =>
          block.type === 'group'
          && block.groupId
            === canonicalSevenChoicesGroupIds[
              canonicalSevenChoicesGroupIds.length - 1
            ],
      )
    : -1
  const nextHeadingAfterSevenChoices = (() => {
    if (!asset || lastSevenChoicesGroupBlockIndex < 0) return undefined
    const block = asset.content.blocks
      .slice(lastSevenChoicesGroupBlockIndex + 1)
      .find(
        (candidate) =>
          candidate.type === 'partHeading'
          || candidate.type === 'sectionHeading',
      )
    if (!block) return undefined
    return block.type === 'partHeading'
      ? { id: block.partId, block }
      : { id: block.sectionId, block }
  })()
  const canonicalClozeGroupIds =
    canonicalConsumption?.selections.find(
      (selection) =>
        selection.familyContractId === 'cloze'
        && selection.mode === 'canonical',
    )?.groupIds ?? []
  const firstClozeGroupBlockIndex = asset
    ? asset.content.blocks.findIndex(
        (block) =>
          block.type === 'group'
          && block.groupId === canonicalClozeGroupIds[0],
      )
    : -1
  const lastClozeGroupBlockIndex = asset
    ? asset.content.blocks.findLastIndex(
        (block) =>
          block.type === 'group'
          && block.groupId
            === canonicalClozeGroupIds[
              canonicalClozeGroupIds.length - 1
            ],
      )
    : -1
  const nextHeadingAfterCloze = (() => {
    if (!asset || lastClozeGroupBlockIndex < 0) return undefined
    const block = asset.content.blocks
      .slice(lastClozeGroupBlockIndex + 1)
      .find(
        (candidate) =>
          candidate.type === 'partHeading'
          || candidate.type === 'sectionHeading',
      )
    if (!block) return undefined
    return block.type === 'partHeading'
      ? { id: block.partId, block }
      : { id: block.sectionId, block }
  })()
  let firstClozePredecessorBlockIndex = -1
  let clozeChromeStartBlockIndex = firstClozeGroupBlockIndex
  if (asset && firstClozeGroupBlockIndex >= 0) {
    for (
      let index = firstClozeGroupBlockIndex - 1;
      index >= 0;
      index -= 1
    ) {
      const block = asset.content.blocks[index]
      if (
        block.type === 'instruction'
        || block.type === 'sectionHeading'
        || block.type === 'partHeading'
      ) {
        if (firstClozePredecessorBlockIndex < 0) {
          firstClozePredecessorBlockIndex = index
        }
        clozeChromeStartBlockIndex = index
        continue
      }
      if (block.type === 'pageBreakHint') continue
      if (block.type === 'group') break
      break
    }
  }
  const isClozeChromeBlock = (index: number) =>
    index >= clozeChromeStartBlockIndex
    && index < firstClozeGroupBlockIndex
  const canonicalGrammarFillGroupIds =
    canonicalConsumption?.selections.find(
      (selection) =>
        selection.familyContractId === 'grammar-fill'
        && selection.mode === 'canonical',
    )?.groupIds ?? []
  const canonicalApplicationWritingGroupIds =
    canonicalConsumption?.selections.find(
      (selection) =>
        selection.familyContractId === 'application-writing'
        && selection.mode === 'canonical',
    )?.groupIds ?? []
  const lastApplicationWritingGroupBlockIndex = asset
    ? asset.content.blocks.findLastIndex(
        (block) =>
          block.type === 'group'
          && block.groupId
            === canonicalApplicationWritingGroupIds[
              canonicalApplicationWritingGroupIds.length - 1
            ],
      )
    : -1
  const followingApplicationWritingGroupId = (() => {
    if (!asset || lastApplicationWritingGroupBlockIndex < 0) return undefined
    const block = asset.content.blocks
      .slice(lastApplicationWritingGroupBlockIndex + 1)
      .find((candidate) => candidate.type === 'group')
    return block?.type === 'group' ? block.groupId : undefined
  })()
  const firstGrammarFillGroupBlockIndex = asset
    ? asset.content.blocks.findIndex(
        (block) =>
          block.type === 'group'
          && block.groupId === canonicalGrammarFillGroupIds[0],
      )
    : -1
  const lastGrammarFillGroupBlockIndex = asset
    ? asset.content.blocks.findLastIndex(
        (block) =>
          block.type === 'group'
          && block.groupId
            === canonicalGrammarFillGroupIds[
              canonicalGrammarFillGroupIds.length - 1
            ],
      )
    : -1
  const nextHeadingAfterGrammarFill = (() => {
    if (!asset || lastGrammarFillGroupBlockIndex < 0) return undefined
    const block = asset.content.blocks
      .slice(lastGrammarFillGroupBlockIndex + 1)
      .find(
        (candidate) =>
          candidate.type === 'partHeading'
          || candidate.type === 'sectionHeading',
      )
    if (!block) return undefined
    return block.type === 'partHeading'
      ? { id: block.partId, block }
      : { id: block.sectionId, block }
  })()
  const followingGrammarFillGroupId = (() => {
    if (!asset || lastGrammarFillGroupBlockIndex < 0) return undefined
    const block = asset.content.blocks
      .slice(lastGrammarFillGroupBlockIndex + 1)
      .find((candidate) => candidate.type === 'group')
    return block?.type === 'group' ? block.groupId : undefined
  })()
  let firstGrammarFillPredecessorBlockIndex = -1
  let grammarFillChromeStartBlockIndex = firstGrammarFillGroupBlockIndex
  if (asset && firstGrammarFillGroupBlockIndex >= 0) {
    for (
      let index = firstGrammarFillGroupBlockIndex - 1;
      index >= 0;
      index -= 1
    ) {
      const block = asset.content.blocks[index]
      if (
        block.type === 'instruction'
        || block.type === 'sectionHeading'
      ) {
        if (firstGrammarFillPredecessorBlockIndex < 0) {
          firstGrammarFillPredecessorBlockIndex = index
        }
        grammarFillChromeStartBlockIndex = index
        continue
      }
      if (block.type === 'pageBreakHint') continue
      if (block.type === 'group') break
      break
    }
  }
  const isGrammarFillChromeBlock = (index: number) =>
    index >= grammarFillChromeStartBlockIndex
    && index < firstGrammarFillGroupBlockIndex
  const grammarFillPartContext = (
    asset
    && grammarFillChromeStartBlockIndex >= 0
  )
    ? asset.content.blocks
      .slice(0, grammarFillChromeStartBlockIndex)
      .findLast(
        (block): block is Extract<PaperContentBlock, { type: 'partHeading' }> =>
          block.type === 'partHeading',
      )
    : undefined
  let firstSevenChoicesPredecessorBlockIndex = -1
  let sevenChoicesChromeStartBlockIndex = firstSevenChoicesGroupBlockIndex
  if (asset && firstSevenChoicesGroupBlockIndex >= 0) {
    for (
      let index = firstSevenChoicesGroupBlockIndex - 1;
      index >= 0;
      index -= 1
    ) {
      const block = asset.content.blocks[index]
      if (
        block.type === 'instruction'
        || block.type === 'sectionHeading'
        || block.type === 'partHeading'
      ) {
        if (firstSevenChoicesPredecessorBlockIndex < 0) {
          firstSevenChoicesPredecessorBlockIndex = index
        }
        sevenChoicesChromeStartBlockIndex = index
        continue
      }
      if (block.type === 'pageBreakHint') continue
      break
    }
  }
  const isSevenChoicesChromeBlock = (index: number) =>
    index >= sevenChoicesChromeStartBlockIndex
    && index < firstSevenChoicesGroupBlockIndex

  return {
    canonicalReadingGroupIds,
    nextReadingGroupIdByPredecessorGroupId,
    nextSectionAfterReading,
    firstReadingPredecessorBlockIndex,
    isReadingChromeBlock,
    canonicalSevenChoicesGroupIds,
    nextHeadingAfterSevenChoices,
    canonicalClozeGroupIds,
    nextHeadingAfterCloze,
    firstClozePredecessorBlockIndex,
    isClozeChromeBlock,
    canonicalGrammarFillGroupIds,
    canonicalApplicationWritingGroupIds,
    followingApplicationWritingGroupId,
    nextHeadingAfterGrammarFill,
    followingGrammarFillGroupId,
    firstGrammarFillPredecessorBlockIndex,
    isGrammarFillChromeBlock,
    grammarFillPartContext,
    firstSevenChoicesPredecessorBlockIndex,
    isSevenChoicesChromeBlock,
  }
}
