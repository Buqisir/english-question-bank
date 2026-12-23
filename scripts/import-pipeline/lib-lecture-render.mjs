// Does the paper page actually show each lecture this bundle carries? (BUB-629)
// The page builds a group's lecture from three files (paper-asset.json, the analysis, the Canonical
// consumption) and, when they disagree, shows no lecture at all. This runs the page's own adapters on
// the bundle about to be uploaded, so such a lecture stops the submission instead of reaching the site.
// The four objective families only: writing and listening lectures quote no passage offsets, and their
// shape is already checked when the analysis is staged.
import { selectConsumerGroupMode } from '../../shared/paper-canonical/consumerProjection.mjs'
import { buildCanonicalReadingConsumptionSurfaceData } from '../../shared/paper-normalization/canonicalPaperGroupSurfaceAdapter.mjs'
import { analysisCoversGroup } from '../../shared/analysis/analysisCoversGroup.mjs'
import { buildClozeAnalysisSurfaceModel } from '../../app/src/features/paper-intelligence/clozeAnalysisSurfaceAdapter.ts'
import { buildGrammarFillAnalysisSurfaceModel } from '../../app/src/features/paper-intelligence/grammarFillAnalysisSurfaceAdapter.ts'
import { buildPaperAssetSurfaceModel } from '../../app/src/features/paper-intelligence/paperAssetSurfaceAdapter.ts'
import { buildSevenChoicesSurfaceModel } from '../../app/src/features/paper-intelligence/sevenChoicesSurfaceAdapter.ts'

const FAMILIES = {
  reading: { file: 'reading-choice-analysis-v1.json', familyContractId: 'reading' },
  sevenChoices: { file: 'seven-choices-analysis-v1.json', familyContractId: 'seven-choices' },
  cloze: { file: 'cloze-analysis-v1.json', familyContractId: 'cloze', build: buildClozeAnalysisSurfaceModel },
  grammarFill: { file: 'grammar-fill-analysis-v1.json', familyContractId: 'grammar-fill', build: buildGrammarFillAnalysisSurfaceModel },
}

function buildLecture(group, input) {
  const { asset, analysis, groupId, canonicalConsumption } = input
  if (group.groupType === 'reading') {
    const { richBlocks } = buildCanonicalReadingConsumptionSurfaceData({ consumption: canonicalConsumption, groupId })
    const model = buildPaperAssetSurfaceModel({ asset, analysis, groupId,
      canonicalFigures: richBlocks.filter(block => block.kind === 'figure'),
      canonicalParagraphs: richBlocks.filter(block => block.kind === 'paragraph') })
    if (model.teachingContent?.unavailable) throw new Error('篇章结构、全文译文和长难句对不上卷面')
  } else if (group.groupType === 'sevenChoices') {
    const model = buildSevenChoicesSurfaceModel(input)
    if (model.teachingContent?.unavailable) throw new Error('篇章结构、全文译文和长难句对不上卷面')
    if (!model.chains.length) throw new Error('逐题讲解对不上卷面')
  } else FAMILIES[group.groupType].build(input)
}

/** One entry per group whose lecture exists but would not show: `{ groupId, title, message }`. */
export function unrenderableLectures({ paperAsset, consumption, analysisSidecars }) {
  const issues = []
  for (const [groupId, group] of Object.entries(paperAsset?.content?.groups ?? {})) {
    const family = FAMILIES[group.groupType]
    const analysis = family && analysisSidecars?.[family.file]
    if (!analysis || !analysisCoversGroup(analysis, groupId, group.questionIds)) continue
    if (selectConsumerGroupMode({ consumption, familyContractId: family.familyContractId, groupId }).mode !== 'canonical') continue
    // The adapters log what they could not place; the message below carries what matters here.
    const { warn, error } = console
    const logged = []
    console.warn = console.error = (...args) => logged.push(args.map(item => item?.message ?? String(item)).join(' '))
    try {
      buildLecture(group, { asset: paperAsset, analysis, groupId, canonicalConsumption: consumption })
    } catch (failure) {
      issues.push({ groupId, title: group.title, message: [failure.message, ...logged].join('；') })
    } finally {
      Object.assign(console, { warn, error })
    }
  }
  return issues
}

export function assertLecturesRender(projection) {
  const issues = unrenderableLectures(projection)
  if (!issues.length) return
  throw new Error(`LECTURE_UNRENDERABLE: 有解析但整卷页显示不出来，不能送审（共 ${issues.length} 组）：\n`
    + issues.map(({ groupId, title, message }) => `- ${title}（${groupId}）：${message}`).join('\n')
    + '\n处理：按当前卷面重做这几组解析（lecture-redo prepare/merge）；解析本身没错的，是页面代码问题，先修代码。')
}
