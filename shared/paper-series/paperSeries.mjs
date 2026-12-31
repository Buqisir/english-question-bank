// 找题页模拟卷的特色分类（BUB-570）：每套卷属于哪个系列，按 paperId 记在 paper-series-v1.json。
// 不从卷名推：南开那 9 套卷名里没有「南开」，康德多数卷名里没有「康德」。
import data from './paper-series-v1.json' with { type: 'json' }

/** 第二排的顺序就是文件里的顺序。children 是下一层（大市 → 城市，名校联考 → 联盟）。 */
export const PAPER_SERIES = data.series

const IDS = new Map()
for (const series of PAPER_SERIES) {
  const own = new Set(series.paperIds ?? [])
  for (const child of series.children ?? []) {
    IDS.set(`${series.id}.${child.id}`, new Set(child.paperIds))
    for (const id of child.paperIds) own.add(id)
  }
  IDS.set(series.id, own)
}

export function isPaperSeriesKey(key) { return IDS.has(key) }
export function paperInSeries(paperId, key) { return IDS.get(key)?.has(paperId) ?? false }

/** 「大市精选 · 温州」。 */
export function paperSeriesLabel(key) {
  const [seriesId, childId] = key.split('.')
  const series = PAPER_SERIES.find(item => item.id === seriesId)
  const child = series?.children?.find(item => item.id === childId)
  return child ? `${series.label} · ${child.label}` : series?.label ?? key
}
