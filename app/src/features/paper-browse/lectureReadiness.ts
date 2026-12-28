// 一组（或一道题）的讲评做好了没有：讲评栏空着时獭獭牌子上的字、打开后写不写「还没做好」都按它（BUB-739）。
// 不能骗人去点：没读到之前是 unknown，不说「看讲评」；读到了但显示不出来的（unrenderable）也算 unknown，打开后另有说法（BUB-629）。
import type { PaperContentGroup } from '../../domain/paperAsset.ts'
import type { GroupModel } from './paperSheetModels.ts'
import type { LectureAnalysisEntry } from './useLectureAnalysis.ts'

export type LectureReadiness = 'ready' | 'none' | 'unknown'

export function lectureReadiness({ group, model, entry, settled, writingReady, questionId }: {
  group: PaperContentGroup
  model: GroupModel | undefined
  entry: LectureAnalysisEntry | undefined
  /** 讲评文件都答复过了（有没有都算），再没有就是真的没有。 */
  settled: boolean
  /** 写作的解析在，但不一定排得出来（应用文老格式）；由调用处判断。 */
  writingReady: () => boolean
  /** 给了就问这一道题；写作一组一篇，不分题。 */
  questionId?: string
}): LectureReadiness {
  if (entry?.kind === 'unrenderable') return 'unknown'
  const missing: LectureReadiness = entry?.kind === 'unavailable' || settled ? 'none' : 'unknown'
  if (group.groupType === 'reading' && model?.kind === 'reading') {
    const { analysisByQuestionId, overview, teachingContent } = model.model
    if (questionId) return analysisByQuestionId[questionId] ? 'ready' : missing
    return Object.keys(analysisByQuestionId).length > 0 || overview || teachingContent ? 'ready' : missing
  }
  if (group.groupType === 'sevenChoices' && model?.kind === 'sevenChoices') {
    const { chains, overview, teachingContent } = model.model
    if (questionId) return chains.some((chain) => chain.questionId === questionId) ? 'ready' : missing
    return chains.length > 0 || overview || teachingContent ? 'ready' : missing
  }
  if (entry?.kind === 'cloze' || entry?.kind === 'grammarFill') {
    return !questionId || entry.model.analysisByQuestionId[questionId] ? 'ready' : 'none'
  }
  if (entry?.kind === 'writing') return writingReady() ? 'ready' : 'none'
  if (entry?.kind === 'listening') {
    const asked = questionId ? [questionId] : group.questionIds
    return Object.values(entry.analysis.materials ?? {}).some((material) =>
      material.questionIds.some((id) => asked.includes(id))) ? 'ready' : 'none'
  }
  return missing
}
