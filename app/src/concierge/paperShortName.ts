/**
 * 卷行上的短卷名（首页找题改版第 3 条，2026-12-07）：把官方卷名里每套都一样的套话去掉，
 * 只留能把这套卷和别的卷区分开的部分。年份已在年份组头或行首，月份和「真题」已有小标签。
 *
 *   「（全国I卷）英语学科试题卷」            → 「全国I卷」
 *   「普通高等学校招生全国统一考试英语（新课标II卷）」 → 「新课标II卷」
 *   「1月普通高等学校招生全国统一考试英语试卷」  → 「全国统一考试」（stripMonth）
 *   「高考综合改革适应性演练英语」          → 「高考综合改革适应性演练」
 *
 * 去完什么也不剩（或只剩月份）时退回一个能读的名字，绝不显示空字；完整卷名由调用处放进 title。
 * 输入是已经去掉年份前缀的卷名（paperHeadline 的结果）。纯函数，不碰 React。
 */
const BOILERPLATE = /普通高等学校招生(?:全国)?统一考试|普通高等学校招生考试/g
const SUBJECT_TAIL = /英语(?:学科)?(?:试题卷|试卷|试题|卷)?/g
const LEADING_MONTH = /^\s*(?:1[0-2]|[1-9])\s*月\s*/

export function shortPaperName(headline: string, options: { stripMonth?: boolean } = {}): string {
  const original = headline.trim()
  if (!original) return original
  const hadBoilerplate = BOILERPLATE.test(original)
  BOILERPLATE.lastIndex = 0
  let text = original.replace(BOILERPLATE, ' ').replace(SUBJECT_TAIL, ' ')
  // 去掉只剩外壳的括号：「（全国I卷）」→「全国I卷」。
  text = text.replace(/[（(]\s*([^（）()]*?)\s*[）)]/g, ' $1 ')
  text = text.replace(/\s+/g, ' ').trim()
  const monthMatch = text.match(LEADING_MONTH)
  const withoutMonth = monthMatch ? text.slice(monthMatch[0].length).trim() : text
  if (!withoutMonth) {
    // 只剩月份或空：说出考试本身，不留一个孤零零的「1月」。
    const exam = hadBoilerplate ? '全国统一考试' : original
    return options.stripMonth || !monthMatch ? exam : `${monthMatch[0].trim()}${exam}`
  }
  return options.stripMonth ? withoutMonth : text
}
