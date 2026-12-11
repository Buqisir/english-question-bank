/**
 * Pure text helpers for passage rows (browse cards, home rows). Kept out of
 * the component files so React Fast Refresh sees component-only modules.
 */
import { type QuestionGroupCard } from '../domain/questionBank.ts'
import { groupDisplayName, groupSlot, groupSlotName } from '../domain/groupDisplayName.ts'
import { displayGroupSummary } from '../../../shared/groupSummaryPlaceholder.mjs'

function isDisplayTag(tag: string | undefined): tag is string {
  const value = (tag || '').trim()
  if (!value) return false
  if (/^[a-z0-9]+(?:[-_.][a-z0-9]+)+$/i.test(value)) return false
  if (/^[\x21-\x7E]+$/.test(value) && value.length > 16) return false
  return !/(deepseek|steward|parse|eval|import|reading-parse|source-gap|gap-fill|导入草稿|管家规则|待审阅)/i.test(value)
}

export function compactPassageTitle(group: QuestionGroupCard): string {
  // 统一叫法见 domain/groupDisplayName.ts（Owner 2026-12-02）：认得出卷面位置就用全站同一个名字。
  const slot = groupSlot(group)
  if (slot) return groupSlotName(slot)
  if (group.groupType !== 'reading' && group.groupType !== 'other') return groupDisplayName(group)
  const passageTitle = (group.passageTitle || '').trim()
  if (passageTitle && isDisplayTag(passageTitle)) return passageTitle
  const title = (group.title || '').trim()
  if (title && isDisplayTag(title)) return title
  return group.groupType === 'reading' ? groupDisplayName(group) : '篇章题组'
}

export function compactSummary(group: QuestionGroupCard): string {
  const summary = displayGroupSummary(group.summary)
  // 无真摘要的题组（完形/语法常见）summary 就是题组名本身——同词复读
  // 不渲，目录行只留名称。
  if (summary === compactPassageTitle(group) || summary === (group.passageTitle || '').trim()) return ''
  return summary
}

/**
 * Topic labels are stored as a full `theme-themeGroup-subtopic` path (e.g.
 * "人与自然-自然生态-生态环境"). The row shows only the leaf subtopic — the
 * specific, teacher-recognizable phrase — not the whole path.
 */
function topicLeafLabel(group: QuestionGroupCard): string | null {
  const first = group.topicLabels?.[0]
  if (!first) return null
  const leaf = (first.subtopic || first.label.split('-').pop() || '').trim()
  return leaf || null
}

/** Falls back to the first display-worthy free tag when no topic leaf is usable. */
export function buildTopicText(group: QuestionGroupCard): string | null {
  const topic = topicLeafLabel(group)
  if (topic && isDisplayTag(topic)) return topic
  const tag = group.tags?.find(isDisplayTag)
  return tag || null
}


/** 一个主题标签的叶子（「人与自然-自然生态-生态环境」→「生态环境」）。卷行挑代表性主题、全库计数共用。 */
export function topicLeaf(label: { subtopic?: string | null; label: string }): string {
  return (label.subtopic || label.label.split('-').pop() || '').trim()
}

/** 检索词高亮时不标的泛词（一标满屏都是）。首页卷行命中摘要和展开后的篇章摘要共用。 */
export const HIGHLIGHT_STOP_WORDS: ReadonlySet<string> = new Set(['主题', '话题', '题型', '一道', '一篇', '文章', '阅读', '相关'])
