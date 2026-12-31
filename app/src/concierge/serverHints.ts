// 找题检索第一期（BUB-502）：服务器检索放宽了哪些条件、查询里有词面索引不收的板块时，结果上方各说一句。
import type { ConciergeSearchHints } from './conciergeSearch.ts'

const FAMILY_LABEL: Record<string, string> = {
  reading: '阅读理解',
  cloze: '完形填空',
  'seven-choices': '七选五',
  'grammar-fill': '语法填空',
  'continuation-writing': '读后续写',
  'application-writing': '应用文写作',
}

const GENRE_LABEL: Record<string, string> = { 说明: '说明文', 记叙: '记叙文', 议论: '议论文', 新闻: '新闻报道' }

function relaxedConditionText(hints: ConciergeSearchHints, condition: ConciergeSearchHints['relaxed'][number]): string {
  const { parsed } = hints
  if (condition === 'year') return parsed.year ? `${parsed.year} 年` : ''
  if (condition === 'genre') return parsed.genre ? GENRE_LABEL[parsed.genre] ?? parsed.genre : ''
  if (condition === 'section') return parsed.sectionLetters.length ? `${parsed.sectionLetters.join('、')} 篇` : ''
  return parsed.family ? FAMILY_LABEL[parsed.family] ?? '' : ''
}

const RELAXED_DIMENSION: Record<ConciergeSearchHints['relaxed'][number], string> = {
  year: '年份',
  genre: '体裁',
  section: '篇位',
  family: '题型',
}

/** 放宽了条件（规划线程定的说法）：「没有 2019 年的，下面是其他年份的」。共用 Notice 只排一行。 */
export function relaxedHintLine(hints: ConciergeSearchHints | undefined): string {
  if (!hints?.relaxed.length) return ''
  const dropped = hints.relaxed
    .map((condition) => ({ name: relaxedConditionText(hints, condition), dimension: RELAXED_DIMENSION[condition] }))
    .filter((entry) => entry.name)
  if (!dropped.length) return ''
  const names = dropped.map((entry) => entry.name).join('、')
  // 「没有 2019 年的」「没有 C 篇的」：数字、字母开头时和「没有」之间空一格。
  return `没有${/^[0-9A-Za-z]/.test(names) ? ' ' : ''}${names}的，下面是其他${dropped.map((entry) => entry.dimension).join('、')}的`
}

/** 查询里提到听力：这里的检索不收听力材料，指去筛选。 */
export function unsupportedHintLine(hints: ConciergeSearchHints | undefined): string {
  if (hints?.parsed.unsupported !== 'listening') return ''
  return '找听力请在筛选里选「题型：听力」'
}
