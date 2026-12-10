// 语法单空题的出处一行（找题页、现在练、练习纸预览、草稿卷导出的答案页共用）：
// 「2023 新课标Ⅰ卷 第 62 题」「2026 3月广东高三一模 第 58 题」（年份 卷别 第 N 题），多套卷收录时加「等 N 套」。
// 题库给的卷名是「年份 地区 卷名」（shared/paperRegion.mjs paperSourceLabel），卷名本身多半已带年份和地区，
// 直接拼会结巴（「2020 全国丙卷 2020年全国丙卷」）：卷名带年份时只用卷名。
// 卷名用不了（导题占位名、内部编号、空）时只写「2024 高考真题」「2026 模拟卷」，绝不露内部编号。

const PLACEHOLDER = /^(source|paper|untitled)$/iu
const INTERNAL_ID = /^[a-z0-9][a-z0-9._-]*$/iu
const SUBJECT_TAIL = /英语(?:学科)?(?:试题卷|试卷|试题|卷)?/gu
const BOILERPLATE = /普通高等学校招生(?:全国)?统一考试|普通高等学校招生考试/gu
// 卷名里已经说了是模拟 / 月考 / 联考等，就不再加「模拟」。
const MOCK_WORDS = /模|月考|联考|调研|检测|测试|质量|诊断|练习|适应性/u

/** 来源里挑一套代表：真题优先，再按年份新的。 */
export function primaryGrammarSource(sources) {
  const list = Array.isArray(sources) ? sources : []
  return [...list].sort((a, b) => Number(Boolean(b.real)) - Number(Boolean(a.real)) || (b.year ?? 0) - (a.year ?? 0))[0] ?? null
}

/** 给人看的短卷名「年份 卷别」：「2021 新课标Ⅰ卷」「2026 3月广东高三一模」；用不了时返回 ''。
 * 题库给的标题是「年份 地区 卷名」，卷名多半自带年份（2021年… / 26.3…）和地区：去掉年份写法，年份统一放最前面、后跟一个空格，卷别里不留空格。 */
export function grammarSourcePaperName(source) {
  const raw = String(source?.title ?? '').trim().replace(/[-－—]\s*答案版$/u, '').trim()
  if (!raw || raw === source?.paperId || PLACEHOLDER.test(raw) || INTERNAL_ID.test(raw)) return ''
  const year = source?.year ? String(source.year) : ''
  const tokens = raw.split(/\s+/u)
  let name = raw
  if (tokens.length >= 2 && year && tokens[0] === year) {
    const last = tokens.at(-1)
    const lastHasYear = last.includes(year) || last.startsWith(`${year.slice(2)}.`)
    // 卷名自己带年份时只用卷名；卷名已含地区时去掉地区那段；否则「地区 卷名」。
    if (lastHasYear || (tokens.length >= 3 && last.includes(tokens[1]))) name = last
    else name = tokens.slice(1).join(' ')
  }
  // 卷名里的年份写法：「2021年」「2021」「26.3」（= 2026 年 3 月）。
  if (year) {
    const short = year.slice(2)
    name = name.replace(new RegExp(`^${year}\\s*年?\\s*`, 'u'), '')
      .replace(new RegExp(`^${short}\\.(1[0-2]|[1-9])(?!\\d)\\s*`, 'u'), (_, month) => `${month}月`)
  }
  // 每套都一样的套话去掉：「普通高等学校招生全国统一考试英语（新课标II卷）」→「新课标II卷」。
  const trimmed = name.replace(BOILERPLATE, ' ').replace(SUBJECT_TAIL, ' ').replace(/\s+/gu, '').trim()
    .replace(/^[（(]([^（）()]*?)[）)]$/u, '$1')
  if (trimmed) name = trimmed
  else name = name.replace(/\s+/gu, '')
  if (!name) return ''
  return year ? `${year} ${name}` : name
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
