import { groupDisplayName, readingLetter } from '../../domain/groupDisplayName'
import type { DraftPaperItem } from '../../domain/questionBank'

/** 一项在目录里的名字（阅读按草稿顺序编 A、B…，缺失题组不占字母）。工作台给工具条起读屏名字也用它。 */
export function draftItemLabel(items: ReadonlyArray<DraftPaperItem>, item: DraftPaperItem): string {
  if (item.groupWithdrawn) return '原卷已下线，这一组暂不可用'
  if (item.groupMissing) return '题组已从题库中移除'
  const group = item.questionGroup
  if (!group) return item.groupId
  const readings = items.filter((entry) => !entry.groupMissing && entry.questionGroup?.groupType === 'reading')
  const at = readings.findIndex((entry) => entry.id === item.id)
  return at >= 0 && readingLetter(group) ? `阅读 ${String.fromCharCode(65 + at)}` : groupDisplayName(group)
}
