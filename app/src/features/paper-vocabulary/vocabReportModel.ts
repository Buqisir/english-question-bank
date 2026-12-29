import type { PaperVocabReport, VocabCompareItem, VocabMetric, VocabReportPassage, VocabReportSpot, VocabReportStat } from '../../services/paperDictionary'
import { offWordsAmongPeers } from '../shared/offWords.ts'
import type { BarSegment } from '../../shared-ui/SegmentBar'

// 词汇报告页的纯函数（BUB-634）。界线和分档都在接口里定，这里只排次序、拼句子。

const LABELS: Record<string, string> = {
  'reading-a': '阅读 A', 'reading-b': '阅读 B', 'reading-c': '阅读 C', 'reading-d': '阅读 D',
  'seven-choices': '七选五', cloze: '完形填空', 'grammar-fill': '语法填空', 'writing-continuation': '读后续写',
}
export const passageLabel = (family: string) => LABELS[family] ?? '其他'

/** 色条的几段，合计 100%。核完的篇最多还剩 2% 没核，单列一段。 */
const SEGMENTS: (Omit<BarSegment, 'value' | 'key'> & { key: keyof VocabReportStat['pct'] })[] = [
  { key: 'junior', label: '初中', tone: 'soft' },
  { key: 'senior', label: '高中', tone: 'mid' },
  { key: 'derived', label: '派生合成', tone: 'strong' },
  { key: 'explained', label: '有注释', tone: 'outline' },
  { key: 'off', label: '超纲', tone: 'danger' },
  { key: 'pending', label: '待核', tone: 'waiting' },
]
export const segmentsOf = ({ pct }: VocabReportStat): BarSegment[] => SEGMENTS.map(segment => ({ ...segment, value: pct[segment.key] }))
export const legendSegments = (waiting: boolean) => SEGMENTS.filter(segment => waiting || segment.key !== 'pending')

export type MetricView = { label: string; unit: string; gapUnit?: string; digits: number }
export const METRICS: Record<VocabMetric | 'load', MetricView> = {
  words: { label: '原文词数', unit: '词', digits: 0 },
  choices: { label: '选项平均词数', unit: '词', digits: 1 },
  sentence: { label: '平均句长', unit: '词', digits: 1 },
  derived: { label: '派生合成', unit: '%', gapUnit: '个百分点', digits: 1 },
  offWords: { label: '超纲词', unit: '个', digits: 0 },
  load: { label: '总词数', unit: '词', digits: 0 },
}
/** 一篇的某个数：没有选项的题型、没录全、没核完时是 null。 */
export function metricValue({ status, stat }: Pick<VocabReportPassage, 'status' | 'stat'>, metric: VocabMetric): number | null {
  if (metric === 'words') return stat.words ?? null
  if (metric === 'choices') return stat.choices?.average ?? null
  if (metric === 'sentence') return stat.avgSentence
  if (status !== 'ready') return null
  return metric === 'offWords' ? stat.offWords : stat.pct[metric]
}

export type OutItem = { key: string; place: string; metric: VocabMetric | 'load'; item: VocabCompareItem & { side: 'over' | 'under' } }
/** 出界的几项，明显的和略微的分开；次序照卷面。 */
export function outOfRange(report: PaperVocabReport): { clear: OutItem[]; slight: OutItem[] } {
  const all: OutItem[] = []
  const add = (place: string, metric: OutItem['metric'], item?: VocabCompareItem) => {
    if (item && item.side !== 'in') all.push({ key: `${place} ${metric}`, place, metric, item })
  }
  add('四篇阅读', 'load', report.compare?.paper.load)
  for (const { family } of report.passages) {
    for (const metric of ['words', 'choices', 'sentence', 'derived', 'offWords'] as const) add(passageLabel(family), metric, report.compare?.slots[family]?.[metric])
  }
  return { clear: all.filter(({ item }) => item.clear), slight: all.filter(({ item }) => !item.clear) }
}
export function outText({ metric, item }: OutItem): string {
  const { label, unit, gapUnit = unit, digits } = METRICS[metric]
  const tight = unit === '%' ? unit : ` ${unit}`
  if (metric === 'offWords') return `${label} ${item.value} 个，${offWordsAmongPeers(item) ?? '少于所有真题'}`
  return `${label} ${item.value.toFixed(digits)}${tight}，${item.side === 'over' ? '超出' : '低于'}真题区间 ${item.gap.toFixed(digits)} ${gapUnit}`
}
export const yearsText = ({ from, to }: { from: number; to: number }) => from === to ? `${from} 年` : `${from}–${to} 年`

/** 回到卷子并标出这个词（参数口径见 paper-browse/selection/focusWord.ts）。 */
export function wordHref({ paperId, version }: { paperId: string; version: string | null }, passage: VocabReportPassage, spot: VocabReportSpot): string {
  const params = new URLSearchParams({ view: 'paper-browse', paperId, ...(version && { version }), focusGroupId: passage.groupId, focusParagraphId: passage.blocks[spot.block].paragraphId })
  if (spot.sentence && spot.sentenceStart !== undefined) {
    params.set('focusSentence', String(spot.sentence))
    params.set('focusStart', String(spot.start - spot.sentenceStart))
    params.set('focusEnd', String(spot.end - spot.sentenceStart))
    params.set('focusWord', spot.word)
  }
  return `?${params}`
}

export type ReportItem = { key: string; word: string; href: string; /** 同一家的别的写法（超纲词和只在 3100 的词并成一家） */ more: { word: string; href: string }[]; base?: string; here?: string; taught?: string; quote?: [string, string]; places: string[]; /** 出现几处 */ spots: number }
export type ReportSection = { key: 'off' | 'late' | 'senses' | 'asked' | 'explained' | 'derived'; label: string; count: number; items: ReportItem[] }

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

/** 按类列词，次序照卷面；同一个词只列一次，跳到第一处；超纲词、只在 3100 的词同一家的并成一条（和 stat.offWords、卷面显色一样数）。count：熟词生义数处，其余数词。没核完的篇不列标色词（和卷面标色一致）。 */
export function reportSections(paper: { paperId: string; version: string | null }, passages: readonly VocabReportPassage[]): ReportSection[] {
  const found = new Map(SECTIONS.map(({ key }) => [key, new Map<string, ReportItem>()]))
  let senseSpots = 0
  const add = (section: ReportSection['key'], id: string, place: string, make: () => Omit<ReportItem, 'key' | 'places' | 'spots' | 'more'>) => {
    const items = found.get(section)!
    const known = items.get(id)
    if (!known) items.set(id, { key: id, ...make(), more: [], places: [place], spots: 1 })
    else {
      known.spots += 1
      const { word, href } = make()
      if ((section === 'off' || section === 'late') && word !== known.word && !known.more.some(form => form.word === word)) known.more.push({ word, href })
      if (!known.places.includes(place)) known.places.push(place)
    }
  }
  for (const passage of passages) {
    const place = passageLabel(passage.family)
    for (const token of passage.tokens) {
      const section = sectionOf(token)
      if (!section || (token.colour && passage.status !== 'ready')) continue
      const word = token.word.toLowerCase()
      add(section, token.colour ? token.kin ?? word : word, place, () => ({ word, base: token.base, href: wordHref(paper, passage, token) }))
    }
    for (const sense of passage.senses) {
      senseSpots += 1
      add('senses', sense.senseId, place, () => ({
        word: sense.word.toLowerCase(),
        here: sense.here ?? '',
        taught: sense.taught ? `${sense.by === 'dictionary' ? '常用的意思是' : '课本教的是'}「${sense.taught}」` : undefined,
        quote: sense.quote,
        href: wordHref(paper, passage, sense),
      }))
    }
  }
  return SECTIONS.map(({ key, label }) => {
    const items = [...found.get(key)!.values()]
    return { key, label, count: key === 'senses' ? senseSpots : items.length, items }
  }).filter(section => section.items.length > 0)
}
