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
import { paperBlankPattern } from '../../../shared/papersurface/blankPattern.mjs'

/**
 * 只有侧库建好（ready）且找到了出处，才用找原卷的结果。侧库没开（disabled）、首建还没完（building，
 * 生产约 2 分钟）或 0 命中时照旧走原来的找题：老师也会用英文长句描述要找的题（规划线程 12-10 定）。
 */
export function shouldUsePassageLocate(response: PassageLocateResponse, hits: readonly ConciergeSearchHit[]): boolean {
  return response.state === 'ready' && hits.length > 0
}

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

export type ExcerptSegment = { kind: 'text'; text: string } | { kind: 'blank'; number: string }

// 卷面空位标记：完形/语法填空 __41__、七选五 _____36_____（全站同一条 paperBlankPattern），
// 少数卷的 56._____，以及没编号的 ______。摘录里一律换成卷面样式的空位，不露原始标记。
const EXCERPT_BLANK = new RegExp(`${paperBlankPattern.source}|(\\d{1,3})\\._{2,}|_{3,}`, 'g')

export function excerptSegments(text: string): ExcerptSegment[] {
  const segments: ExcerptSegment[] = []
  let cursor = 0
  for (const match of text.matchAll(EXCERPT_BLANK)) {
    const at = match.index ?? 0
    if (at > cursor) segments.push({ kind: 'text', text: text.slice(cursor, at) })
    segments.push({ kind: 'blank', number: match[1] ?? match[2] ?? '' })
    cursor = at + match[0].length
  }
  if (cursor < text.length) segments.push({ kind: 'text', text: text.slice(cursor) })
  return segments
}

/** 高亮片段里如果跨过空位，就在空位处断开，各段分别去标。 */
export function excerptHighlightTerms(highlights: readonly string[]): string[] {
  return highlights.flatMap((part) => part.split(EXCERPT_BLANK).filter((piece): piece is string => typeof piece === 'string'))
    .map((piece) => piece.trim()).filter((piece) => piece.length >= 2 && !/^\d+$/.test(piece))
}
