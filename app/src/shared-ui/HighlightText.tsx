/**
 * 命中词高亮（2026-12-07，首页找题改版提出，Owner 规则「共享组件里没有就建一个」）。
 *
 * 一段字里把检索词标出来：<mark> 垫一层淡强调色底（highlight.css），字色不变。用在搜索结果的命中摘要、
 * 卷行展开后命中篇章的摘要；以后站内搜索（生词本、听力题本）也用它，不各写一份。
 *
 * - terms：检索词。短于 2 个字的、stopWords 里的不标（「阅读」「主题」这种泛词一标满屏都是）。长词先配，
 *   「生态环境」不会被拆成「生态」+「环境」两块。不分大小写。
 * - snippet：给了就先截成这么多字，从第一个命中词前面一点开始截，前后被截掉时补「…」，保证命中词看得见。
 * - 不改读屏：<mark> 读屏一般不念「高亮」，字照原样念。
 */
import type { ReactNode } from 'react'
import './highlight.css'

export type HighlightTextProps = {
  text: string
  terms: readonly string[]
  /** 不标的泛词。 */
  stopWords?: ReadonlySet<string>
  /** 给了就截成这么多字，围着第一个命中词。 */
  snippet?: number
  className?: string
}

function usableTerms(terms: readonly string[], stopWords?: ReadonlySet<string>): string[] {
  return terms.map((term) => term.trim()).filter((term) => term.length >= 2 && !stopWords?.has(term))
}

function snippetAround(text: string, terms: readonly string[], max: number): string {
  if (text.length <= max) return text
  const lower = text.toLowerCase()
  let first = -1
  for (const term of terms) {
    const at = lower.indexOf(term.toLowerCase())
    if (at >= 0 && (first < 0 || at < first)) first = at
  }
  const start = first > 12 ? first - 12 : 0
  const slice = text.slice(start, start + max)
  return `${start > 0 ? '…' : ''}${slice}${start + max < text.length ? '…' : ''}`
}

export function HighlightText({ text, terms, stopWords, snippet, className }: HighlightTextProps): ReactNode {
  const usable = usableTerms(terms, stopWords)
  const shown = snippet ? snippetAround(text, usable, snippet) : text
  if (usable.length === 0) return <span className={className}>{shown}</span>
  const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const pattern = new RegExp(`(${[...usable].sort((a, b) => b.length - a.length).map(escape).join('|')})`, 'gi')
  return (
    <span className={className}>
      {shown.split(pattern).map((part, index) =>
        index % 2 === 1 ? <mark key={index} className="eqb-highlight">{part}</mark> : part,
      )}
    </span>
  )
}
