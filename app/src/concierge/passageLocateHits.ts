/**
 * 贴一段英文找原卷（F1）：把 /api/passage-locate 的结果换成首页结果列表用的命中行。
 *
 * 一段原文的每个出处是一条命中（题组卡片取首页已经在手的那份，按钮状态跟着草稿卷走）；
 * 首页卡片里没有的题组（读者看不到、或卡片还没刷新）直接跳过，不在前端编卡片。
 * 顺序照服务端：原文按包含度，出处真题在前、年份新的在前。
 */
import type { QuestionGroupCard } from '../domain/questionBank.ts'
import type { ConciergeSearchHit } from './conciergeSearch.ts'
import type { PassageLocateResponse } from '../services/passageLocate.ts'

export function passageLocateHits(
  response: PassageLocateResponse,
  groupById: ReadonlyMap<string, QuestionGroupCard>,
): ConciergeSearchHit[] {
  const hits: ConciergeSearchHit[] = []
  const seen = new Set<string>()
  for (const result of response.results) {
    for (const source of result.sources) {
      const group = groupById.get(source.groupId)
      if (!group || seen.has(group.id)) continue
      seen.add(group.id)
      hits.push({
        group,
        reason: '原文',
        locateKind: result.kind,
        ...(result.excerpt ? { excerpt: result.excerpt } : {}),
        ...(source.visibility === 'staff' ? { unpublished: true } : {}),
      })
    }
  }
  return hits
}

/** 结果栏那一句：一段原文时说「出自几套卷」，几段时先说几段。 */
export function passageLocateSummary(hits: readonly ConciergeSearchHit[], paperCount: number): string {
  if (!hits.length) return ''
  const passages = new Set(hits.map((hit) => hit.excerpt?.text ?? hit.group.id)).size
  return passages > 1 ? `找到 ${passages} 段原文，出自 ${paperCount} 套卷` : `这段原文出自 ${paperCount} 套卷`
}
