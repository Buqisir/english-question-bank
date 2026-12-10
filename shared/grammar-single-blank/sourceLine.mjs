// 语法单空题的出处一行（找题页、现在练、练习纸预览、草稿卷导出的答案页共用）：
// 「2023年新课标Ⅰ卷 第 62 题」「2026年3月广东高三一模 第 58 题」，多套卷收录时加「等 N 套」。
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

/** 给人看的卷名；用不了时返回 ''。 */
export function grammarSourcePaperName(source) {
  const raw = String(source?.title ?? '').trim().replace(/[-－—]\s*答案版$/u, '').trim()
  if (!raw || raw === source?.paperId || PLACEHOLDER.test(raw) || INTERNAL_ID.test(raw)) return ''
  const year = source?.year ? String(source.year) : ''
  const tokens = raw.split(/\s+/u)
  const last = tokens.at(-1)
  const lastHasYear = Boolean(year) && (last.includes(year) || last.startsWith(`${year.slice(2)}.`))
  let name = raw
  if (tokens.length >= 2 && year && tokens[0] === year) {
    // 「年份 地区 卷名」：卷名自己带年份（2020年… / 26.3…）时只用卷名；卷名已含地区时去掉地区那段。
    if (lastHasYear) name = last
    else if (tokens.length >= 3 && last.includes(tokens[1])) name = `${year} ${last}`
  }
  // 每套都一样的套话去掉：「普通高等学校招生全国统一考试英语（新课标II卷）」→「新课标II卷」。
  const carriesYear = lastHasYear && name === last
  const trimmed = name.replace(BOILERPLATE, ' ').replace(SUBJECT_TAIL, ' ').replace(/\s+/gu, ' ').trim()
    .replace(/^[（(]\s*([^（）()]*?)\s*[）)]$/u, '$1')
  if (trimmed && trimmed !== year) name = trimmed
  if (year && !carriesYear && !name.includes(year)) name = `${year} ${name}`
  return name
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
