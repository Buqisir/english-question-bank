import type { VocabReportClass, VocabReportPassage } from '../../services/paperDictionary'

// 词汇报告页的纯函数（BUB-634）。

/** 六项合计 100%：核完的篇最多还剩 2% 没核，也单列，数才对得上（都核完就不出这一列）。
 * 超纲、派生排在前面：手机一屏只放得下四列。 */
export const REPORT_COLUMNS: { key: VocabReportClass; label: string }[] = [
  { key: 'off', label: '超纲' },
  { key: 'derived', label: '派生合成' },
  { key: 'senior', label: '高中' },
  { key: 'junior', label: '初中' },
  { key: 'explained', label: '注释定义' },
  { key: 'pending', label: '待核' },
]

const LABELS: Record<string, string> = {
  'reading-a': '阅读 A', 'reading-b': '阅读 B', 'reading-c': '阅读 C', 'reading-d': '阅读 D',
  'seven-choices': '七选五', cloze: '完形填空', 'grammar-fill': '语法填空', 'writing-continuation': '读后续写',
}
export const passageLabel = (groupId: string) => LABELS[groupId.split(':').at(-1) ?? ''] ?? '其他'

export type ReportItem = { key: string; word: string; base?: string; here?: string; taught?: string; places: string[] }
export type ReportSection = { key: 'off' | 'late' | 'senses' | 'asked' | 'explained' | 'derived'; label: string; items: ReportItem[] }

const SECTIONS: { key: ReportSection['key']; label: string }[] = [
  { key: 'off', label: '超纲词' },
  { key: 'late', label: '只在 3100 词表的词' },
  { key: 'senses', label: '熟词生义' },
  { key: 'asked', label: '猜词题考的词' },
  { key: 'explained', label: '有注释或文中写明意思的词' },
  { key: 'derived', label: '派生、合成词' },
]

function sectionOf(token: VocabReportPassage['tokens'][number]): ReportSection['key'] | null {
  if (token.asked) return 'asked'
  if (token.colour) return token.colour === 'yellow' ? 'late' : 'off'
  return token.class === 'derived' || token.class === 'explained' ? token.class : null
}

/** 同一个词在几篇里出现只列一次，places 写在哪几篇。没核完的篇不列标色词（和卷面标色一致）。 */
export function reportSections(passages: readonly VocabReportPassage[]): ReportSection[] {
  const found = new Map(SECTIONS.map(({ key }) => [key, new Map<string, ReportItem>()]))
  const add = (section: ReportSection['key'], id: string, item: Omit<ReportItem, 'key' | 'places'>, place: string) => {
    const items = found.get(section)!
    const known = items.get(id)
    if (!known) items.set(id, { key: id, ...item, places: [place] })
    else if (!known.places.includes(place)) known.places.push(place)
  }
  for (const passage of passages) {
    const place = passageLabel(passage.groupId)
    for (const token of passage.tokens) {
      const section = sectionOf(token)
      if (!section || (token.colour && passage.status !== 'ready')) continue
      const word = token.word.toLowerCase()
      add(section, word, { word, base: token.base === word ? undefined : token.base }, place)
    }
    for (const sense of passage.senses) add('senses', sense.senseId, {
      word: sense.word.toLowerCase(),
      here: sense.here ?? '',
      taught: sense.taught ? `${sense.by === 'dictionary' ? '常用的意思' : '人教课本'}：${sense.taught}` : undefined,
    }, place)
  }
  return SECTIONS.map(({ key, label }) => ({ key, label, items: [...found.get(key)!.values()] })).filter(section => section.items.length > 0)
}
