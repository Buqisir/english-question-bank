// 讲评栏的两样小东西：显示不出来时的提示（外壳和讲解内容都用），「整篇」视图的材料（只有外壳用）。
import type { ReactNode } from 'react'
import type { PaperContentGroup } from '../../domain/paperAsset.ts'
import type { ObjectiveTeachingView } from '../paper-intelligence/objectiveTeachingContentAdapter.ts'
import { LECTURE_UNRENDERABLE_TEXT } from './lectureAvailability.ts'
import type { GroupModel } from './paperSheetModels.ts'
import type { LectureAnalysisEntry } from './useLectureAnalysis.ts'

/** 解析在、但这组显示不出来（BUB-629）。data-lecture-state 给走查认。 */
export function renderUnrenderableLecture(): ReactNode {
  return <p className="paper-browse-lecture-empty" role="alert" data-lecture-state="unrenderable">{LECTURE_UNRENDERABLE_TEXT}</p>
}

/** 「整篇」视图的材料：简介、（完形）情感线、篇章结构 / 全文译文 / 长难句。完形和语法填空的解析按需补拉，没到时为空。 */
export function objectiveWholeMaterial(groupId: string, group: PaperContentGroup,
  groupModels: Record<string, GroupModel>, lectureAnalysisByGroupId: Record<string, LectureAnalysisEntry>): {
  overview: string
  arc: string
  teachingContent: ObjectiveTeachingView | null
} | null {
  const entry = groupModels[groupId]
  if (group.groupType === 'reading' && entry?.kind === 'reading') {
    return { overview: entry.model.overview ?? '', arc: '', teachingContent: entry.model.teachingContent ?? null }
  }
  if (group.groupType === 'sevenChoices' && entry?.kind === 'sevenChoices') {
    return { overview: entry.model.overview ?? '', arc: '', teachingContent: entry.model.teachingContent ?? null }
  }
  const lectureEntry = lectureAnalysisByGroupId[groupId]
  if (group.groupType === 'cloze' && lectureEntry?.kind === 'cloze') {
    const view = lectureEntry.model.groupView
    return view ? { overview: view.overview, arc: view.affectiveArc, teachingContent: view.teachingContent } : null
  }
  if (group.groupType === 'grammarFill' && lectureEntry?.kind === 'grammarFill') {
    const view = lectureEntry.model.groupView
    return view ? { overview: view.overview, arc: '', teachingContent: view.teachingContent } : null
  }
  return null
}
