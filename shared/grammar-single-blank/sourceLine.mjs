// 语法单空题的出处一行（找题页、现在练、练习纸预览、草稿卷导出的答案页共用）：「2021 新课标 I 卷 第 61 题」，
// 多套卷收录时加「等 N 套」。卷名短形式不在这里算：单空题库的 sources[].title 已经是全站共用的
// shared/paper-title/shortPaperTitle 给的短名（真题「2025 新课标 I 卷」、模拟「2026 太原二模」），这里只拼题号。
// 卷名用不了（占位名、内部编号、空、只有年份 / 地区的兜底）时只写「2024 高考真题」「2026 模拟卷」，绝不露内部编号。

const PLACEHOLDER = /^(source|paper|untitled|试卷)$/iu
const INTERNAL_ID = /^[a-z0-9][a-z0-9._-]*$/iu
// 卷名里已经说了是模拟 / 月考 / 联考等，就不再加「模拟」。
const MOCK_WORDS = /模|月考|联考|调研|检测|测试|质量|诊断|练习|适应性|期中|期末|摸底|训练/u

/** 来源里挑一套代表：真题优先，再按年份新的。 */
export function primaryGrammarSource(sources) {
  const list = Array.isArray(sources) ? sources : []
  return [...list].sort((a, b) => Number(Boolean(b.real)) - Number(Boolean(a.real)) || (b.year ?? 0) - (a.year ?? 0))[0] ?? null
}

/** 给人看的短卷名（就是题库给的 title）；用不了时返回 ''。 */
export function grammarSourcePaperName(source) {
  const title = String(source?.title ?? '').trim()
  if (!title || title === source?.paperId || PLACEHOLDER.test(title) || INTERNAL_ID.test(title)) return ''
  if (/^(?:19|20)\d{2}$/u.test(title)) return ''
  return title
}

export function grammarSourceLine(sources) {
  const source = primaryGrammarSource(sources)
  if (!source) return ''
  const more = sources.length > 1 ? ` 等 ${sources.length} 套` : ''
  const blank = Number.isSafeInteger(source.blankNo) ? ` 第 ${source.blankNo} 题` : ''
  const name = grammarSourcePaperName(source)
  if (!name) return `${source.year ? `${source.year} ` : ''}${source.real ? '高考真题' : '模拟卷'}${blank}${more}`
  const mock = !source.real && !MOCK_WORDS.test(name) ? ' 模拟' : ''
  return `${name}${mock}${blank}${more}`
}
