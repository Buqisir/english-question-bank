import type { PaperResult } from './aggregatePaperResults.ts'
import { topicLeaf } from './passageText.ts'

/**
 * Distinct topic-label leaves ("生态环境", not the full
 * "人与自然-自然生态-生态环境" path) across every matched group inside this
 * paper row, in first-seen order. Capped small — this is a scan aid on the
 * collapsed row, not a full topic index.
 */
export function representativeTopics(paper: PaperResult, topicFrequency?: ReadonlyMap<string, number>, max = 3): string[] {
  // 首页找题第二轮（2026-12-07）：取全卷所有篇章的所有子主题（不只每篇第一个），去重；
  // 给了全库出现次数时，少见的排前面（「大型体育赛事」比「个人生活」更能说明这套卷）。同次数保持卷内顺序。
  const leaves: string[] = []
  const seen = new Set<string>()
  for (const { group } of paper.groups) {
    for (const label of group.topicLabels ?? []) {
      const leaf = topicLeaf(label)
      if (leaf && !seen.has(leaf)) {
        seen.add(leaf)
        leaves.push(leaf)
      }
    }
  }
  if (!topicFrequency) return leaves.slice(0, max)
  return leaves
    .map((leaf, index) => ({ leaf, index, count: topicFrequency.get(leaf) ?? 0 }))
    .sort((a, b) => a.count - b.count || a.index - b.index)
    .slice(0, max)
    .map((item) => item.leaf)
}
