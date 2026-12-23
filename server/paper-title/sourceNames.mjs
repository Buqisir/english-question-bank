// 出处怎么写（BUB-646）：收词、复习卡、个人空间只存卷号和题组号，显示时在这里换成「2021 八省联考 1 月」「完形填空」。
// 任何时候都不把卷号、题组号、卷面上的答题说明给学生看。
import { sectionLabel } from '../paper-dictionary/otter.mjs'
import { paperName } from '../../shared/paper-title/shortPaperTitle.mjs'

// Same buckets as the otter index (otterIndexer.groupTypeOf), from the group id alone.
export function groupTypeOf(groupId) {
  const id = String(groupId ?? '')
  const tail = id.split(':').at(-1)
  if (/error-correction/u.test(id)) return 'errorCorrection'
  if (/listening/u.test(tail)) return 'listening'
  if (/grammar-fill|grammar_fill|grammarFill/u.test(tail)) return 'grammarFill'
  if (/seven-choices|seven_choices|sevenChoices/u.test(tail)) return 'sevenChoices'
  if (/cloze/u.test(tail)) return 'cloze'
  if (/reading/u.test(tail)) return 'reading'
  if (/writing/u.test(tail)) return 'writing'
  return 'other'
}

// 导题的题组号（group-2025-i-seven-choices）sectionLabel 不认得，按题型写。
const TYPE_NAMES = { reading: '阅读', sevenChoices: '七选五', cloze: '完形填空', grammarFill: '语法填空', listening: '听力',
  writing: '写作', errorCorrection: '短文改错' }

export const groupName = groupId => sectionLabel(String(groupId ?? '')) ?? TYPE_NAMES[groupTypeOf(groupId)] ?? ''

/**
 * titleOf(paperId)：卷名原文，读不到给 null（索引里没有、已下架）；这时按卷号写年份和卷别。
 */
export function createSourceNames({ titleOf = () => null } = {}) {
  const nameOf = paperId => {
    let title = null
    try {
      title = titleOf(paperId)
    } catch (error) {
      console.warn(`[source-names] title of ${paperId} not read: ${error?.message ?? error}`)
    }
    return paperName(paperId, title)
  }
  return {
    paperName: nameOf,
    groupName,
    /** 「2021 八省联考 1 月 · 完形填空」 */
    sourceLabel: ({ paperId, groupId }) => [nameOf(paperId), groupName(groupId)].filter(Boolean).join(' · '),
  }
}
