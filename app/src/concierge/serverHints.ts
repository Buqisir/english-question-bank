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

/** 放宽了条件：「没有「2019 年」的，已放宽这个条件」。共用 Notice 只排一行，手机上也要放得下。 */
export function relaxedHintLine(hints: ConciergeSearchHints | undefined): string {
  if (!hints?.relaxed.length) return ''
  const names = hints.relaxed.map((condition) => relaxedConditionText(hints, condition)).filter(Boolean)
  if (!names.length) return ''
  return `没有「${names.join(' ')}」的，已放宽${names.length > 1 ? '这些条件' : '这个条件'}`
}

/** 查询里提到听力：这里的检索不收听力材料，指去筛选。 */
export function unsupportedHintLine(hints: ConciergeSearchHints | undefined): string {
  if (hints?.parsed.unsupported !== 'listening') return ''
  return '找听力请在筛选里选「题型：听力」'
}
