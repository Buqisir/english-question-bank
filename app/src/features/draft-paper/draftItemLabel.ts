import { groupDisplayName, readingLetter } from '../../domain/groupDisplayName'
import type { DraftPaperItem } from '../../domain/questionBank'

/** 一项在目录里的名字（阅读按草稿顺序编 A、B…，缺失题组不占字母）。工作台给工具条起读屏名字也用它。 */
export function draftItemLabel(items: ReadonlyArray<DraftPaperItem>, item: DraftPaperItem): string {
  if (item.groupWithdrawn) return '原卷已下线，这一组暂不可用'
  if (item.groupMissing) return '题组已从题库中移除'
  if (item.contentBlock) return item.contentBlock.label
  const group = item.questionGroup
  if (!group) return item.groupId
  const readings = items.filter((entry) => !entry.groupMissing && entry.questionGroup?.groupType === 'reading')
  const at = readings.findIndex((entry) => entry.id === item.id)
  return at >= 0 && readingLetter(group) ? `阅读 ${String.fromCharCode(65 + at)}` : groupDisplayName(group)
}

/** 一项有几道题：题组看 questionGroup，内容块看还能出的题数（下线的不算）。 */
export function draftItemQuestionCount(item: DraftPaperItem): number {
  if (item.groupMissing) return 0
  return item.contentBlock ? item.contentBlock.questionCount : item.questionGroup?.questionCount || 0
}
