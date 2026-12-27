// 讲评栏里的讲解内容：按题型选解析面板，没有解析、显示不出来时说明。
// 栏顶的标题、切题条、换题过渡、灰块、投屏的「显示答案」留在 PaperBrowsePage.tsx 的 renderLecturePanel：它要从页面拿四十多样，搬出来只是把线拉长（BUB-670）。
import type { ReactNode } from 'react'
import type { PaperAssetV1, PaperContentGroup } from '../../domain/paperAsset.ts'
import type { WholePaperConsumption } from '../paper-intelligence/canonicalConsumptionClient.ts'
import { SevenChoicesAnalysisPanel } from '../paper-intelligence/SevenChoicesAnalysisPanel'
import { PaperAssetAnalysisPanel } from '../paper-intelligence/PaperAssetAnalysisPanel'
import { ClozeAnalysisPanel } from '../paper-intelligence/ClozeAnalysisPanel'
import { GrammarFillAnalysisPanel } from '../paper-intelligence/GrammarFillAnalysisPanel'
import { ContinuationAnalysisPanel } from './ContinuationAnalysisPanel'
import { getRetainedWritingLecture, RetainedReviewCard } from './RetainedWritingLecture.tsx'
import { getWritingLectureV4, WritingLectureV4Rail, type EssayVariant } from './WritingLectureV4.tsx'
import { renderUnrenderableLecture } from './lectureMaterial.tsx'
import type { GroupModel } from './paperSheetModels.ts'
import type { LectureAnalysisEntry } from './useLectureAnalysis.ts'
import { writingTaskTypeForSurface } from './writingTaskType.ts'

// 刀 2: 讲评栏身体 —— 当前题组 groupType 对应的解析面板，复用解析页
// harness 同款五面板 + adapter。旧的"跳解析页"深读链接已退役（入口带态
// 迁移是刀 3），身体不再只是速览+跳转，而是完整解析内容。
export function LectureAnalysisBody({ groupId, group, hasActiveQuestion, activeQuestionId, activeEvidenceId, activeOptionLabel,
  asset, lectureOpen, panelGroupId, groupModels, lectureAnalysisByGroupId, analysisLoadError, consumptionForGroup, essayVariantByGroupId, answerHidden,
  handleLectureSelectOption, handleLectureSelectEvidence }: {
  groupId: string
  group: PaperContentGroup
  hasActiveQuestion: boolean
  activeQuestionId: string | null
  activeEvidenceId: string | null
  activeOptionLabel: string | null
  asset: PaperAssetV1
  lectureOpen: boolean
  /** 讲评栏现在讲的题组，写作的两种讲法按它判断。 */
  panelGroupId: string | null
  groupModels: Record<string, GroupModel>
  lectureAnalysisByGroupId: Record<string, LectureAnalysisEntry>
  analysisLoadError: string
  consumptionForGroup: (groupId: string) => WholePaperConsumption | null
  essayVariantByGroupId: Record<string, EssayVariant>
  answerHidden: (questionId: string | null | undefined) => boolean
  handleLectureSelectOption: (optionLabel: string, evidenceId: string | null) => void
  handleLectureSelectEvidence: (evidenceId: string) => void
}): ReactNode {
  const entry = groupModels[groupId]
  const lectureEntry = lectureAnalysisByGroupId[groupId]

  if (analysisLoadError && !lectureEntry
    && ['listening', 'writing', 'cloze', 'grammarFill'].includes(group.groupType)) {
    return <p className="paper-browse-lecture-empty" role="alert">{analysisLoadError}</p>
  }

  if (lectureEntry?.kind === 'unrenderable') return renderUnrenderableLecture()

  if (group.groupType === 'sevenChoices' && entry?.kind === 'sevenChoices') {
    const chains = entry.model.chains
    if (chains.length === 0) {
      return <p className="paper-browse-lecture-empty">解析未发布</p>
    }
    return (
      <SevenChoicesAnalysisPanel
        options={entry.model.options}
        chain={activeQuestionId ? chains.find((chain) => chain.questionId === activeQuestionId) ?? null : null}
        hasActiveQuestion={hasActiveQuestion}
        activeOptionLabel={activeOptionLabel}
        onSelectOption={(label) => handleLectureSelectOption(label, null)}
        answerHidden={answerHidden}
      />
    )
  }

  if (group.groupType === 'reading' && entry?.kind === 'reading') {
    const analysis = activeQuestionId ? entry.model.analysisByQuestionId[activeQuestionId] ?? null : null
    return (
      <PaperAssetAnalysisPanel
        // BUB-522：整篇材料挪到「整篇」视图，单题视图只讲这道题。
        teachingContent={null}
        analysis={analysis}
        hasActiveQuestion={hasActiveQuestion}
        activeOptionLabel={activeOptionLabel}
        activeEvidenceId={activeEvidenceId}
        onSelectOption={handleLectureSelectOption}
        onSelectEvidence={handleLectureSelectEvidence}
      />
    )
  }

  if (group.groupType === 'cloze') {
    if (lectureEntry?.kind === 'cloze') {
      const analysis = activeQuestionId
        ? lectureEntry.model.analysisByQuestionId[activeQuestionId] ?? null
        : null
      return (
        <ClozeAnalysisPanel
          analysis={analysis}
          hasActiveQuestion={hasActiveQuestion}
          activeOptionLabel={activeOptionLabel}
          activeEvidenceId={activeEvidenceId}
          onSelectOption={handleLectureSelectOption}
          onSelectEvidence={handleLectureSelectEvidence}
        />
      )
    }
    return (
      // 加载中由调用处的 SkeletonGate 画灰块（2026-11-15 第二轮，原来这里写「解析加载中…」）。
      <p className="paper-browse-lecture-empty">解析未发布</p>
    )
  }

  if (group.groupType === 'grammarFill') {
    if (lectureEntry?.kind === 'grammarFill') {
      const analysis = activeQuestionId
        ? lectureEntry.model.analysisByQuestionId[activeQuestionId] ?? null
        : null
      return (
        <GrammarFillAnalysisPanel
          analysis={analysis}
          hasActiveQuestion={hasActiveQuestion}
          activeEvidenceId={activeEvidenceId}
          onSelectEvidence={handleLectureSelectEvidence}
        />
      )
    }
    return (
      // 加载中由调用处的 SkeletonGate 画灰块（2026-11-15 第二轮，原来这里写「解析加载中…」）。
      <p className="paper-browse-lecture-empty">解析未发布</p>
    )
  }

  if (group.groupType === 'writing') {
    if (lectureEntry?.kind === 'writing') {
      const sourceTaskType = writingTaskTypeForSurface({
        asset,
        consumption: consumptionForGroup(groupId),
        groupId,
      })
      const retainedLecture = getRetainedWritingLecture({
        lectureOpen,
        panelGroupId,
        groupId,
        sourceTaskType,
        analysis: lectureEntry.analysis,
      })
      const writingLectureV4 = getWritingLectureV4({
        lectureOpen,
        panelGroupId,
        groupId,
        sourceTaskType,
        analysis: lectureEntry.analysis,
      })
      if (writingLectureV4) {
        return (
          <WritingLectureV4Rail
            lecture={writingLectureV4}
            variant={essayVariantByGroupId[groupId] ?? 'standard'}
          />
        )
      }
      if (retainedLecture?.reviewCard) {
        return <RetainedReviewCard reviewCard={retainedLecture.reviewCard} />
      }
      if (sourceTaskType === 'application' || lectureEntry.analysis.taskType === 'application') {
        return <p className="paper-browse-lecture-empty">解析未发布</p>
      }
      return <ContinuationAnalysisPanel analysis={lectureEntry.analysis} />
    }
    return (
      // 加载中由调用处的 SkeletonGate 画灰块（2026-11-15 第二轮，原来这里写「解析加载中…」）。
      <p className="paper-browse-lecture-empty">解析未发布</p>
    )
  }

  return <p className="paper-browse-lecture-empty">解析未发布</p>
}
