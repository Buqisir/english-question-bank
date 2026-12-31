import { findQuoteRange } from '../../../../shared/paper-selection/indexText.mjs'
import { markFigureQuote } from '../../shared-ui/papersurface/markFigureQuote.ts'
import { markTextRange, textNodesOf } from '../../shared-ui/papersurface/markTextRange.ts'

const compact = (value: string) => value.replace(/\s+/g, ' ').trim()

/**
 * 引文落在哪个候选元素的哪一段。candidates 是每个元素里各文字节点的字，按优先顺序；返回的区间按那个元素
 * 全部文字连起来算。有一字不差的就用它；都没有，才认注释括号写法不同的（解析抄的是导题原文「word（中文）」，
 * 卷面排成「word (中文)」，BUB-633）。
 */
export function locateReadingQuote(
  candidates: readonly (readonly string[])[],
  quote: string,
): { index: number; start: number; end: number } | null {
  const target = compact(quote)
  if (!target) return null
  const index = candidates.findIndex((parts) => compact(parts.join('')).includes(target))
  if (index >= 0) {
    let offset = 0
    for (const part of candidates[index]) {
      const start = part.indexOf(quote)
      if (start >= 0) return { index, start: offset + start, end: offset + start + quote.length }
      offset += part.length
    }
    const range = findQuoteRange(candidates[index].join(''), quote)
    return range && { index, start: range[0], end: range[1] }
  }
  for (const [at, parts] of candidates.entries()) {
    const range = findQuoteRange(parts.join(''), quote)
    if (range) return { index: at, start: range[0], end: range[1] }
  }
  return null
}

export function mountCanonicalReadingEvidenceAnchor(
  card: HTMLElement,
  input: {
    evidenceId: string
    kind: 'support' | 'trap' | null
    quote: string
    paragraphId?: string | null
    figureRegion?: { figureId?: string; mediaId?: string; regionId: string; quote?: string } | null
  },
): (() => void) | null {
  if (input.figureRegion) {
    const reference = input.figureRegion
    const figure = [...card.querySelectorAll<HTMLElement>('[data-canonical-block-kind="figure"]')]
      .find(element => reference.figureId ? element.dataset.canonicalBlockId === reference.figureId
        : element.dataset.canonicalMediaId === reference.mediaId)
    const anchor = figure && [...figure.querySelectorAll<HTMLElement>('[data-canonical-figure-region-id]')]
      .find(element => element.dataset.canonicalFigureRegionId === reference.regionId)
    if (!anchor) return null // A region reference never falls back to a quote.
    // 图形块的文字构件：标到引用的那几个词。旧图的文字框里没有字，仍整框高亮。
    if (reference.quote && anchor.querySelector('[data-figure-paragraph]')) {
      return markFigureQuote(anchor, reference.quote, input.evidenceId, input.kind)
    }
    anchor.setAttribute('data-paper-evidence-id', input.evidenceId)
    anchor.setAttribute('data-paper-browse-evidence-line-anchor', input.evidenceId)
    if (input.kind) anchor.setAttribute('data-paper-evidence-kind', input.kind)
    return () => {
      anchor.removeAttribute('data-paper-evidence-id')
      anchor.removeAttribute('data-paper-browse-evidence-line-anchor')
      anchor.removeAttribute('data-paper-evidence-kind')
    }
  }
  const inlineCandidates = [...card.querySelectorAll<HTMLElement>(
    '.ps-canonical-reading [data-canonical-content-node-id]',
  )]
  const blockCandidates = [...card.querySelectorAll<HTMLElement>(
    '.ps-canonical-reading [data-canonical-block-id]',
  )]
  const source = input.paragraphId
    ? [...card.querySelectorAll<HTMLElement>(
        '.ps-canonical-reading [data-canonical-cell-id], .ps-canonical-reading [data-canonical-block-id]',
      )].find((element) =>
        element.dataset.canonicalCellId === input.paragraphId
        || element.dataset.canonicalBlockId === input.paragraphId)
    : null
  // Cell quotes often repeat (prices, dates). Scope before matching text.
  const candidates = source
    ? [...source.querySelectorAll<HTMLElement>('[data-canonical-content-node-id]'), source]
    : [...inlineCandidates, ...blockCandidates]
  const texts = candidates.map(textNodesOf)
  const found = locateReadingQuote(texts.map((nodes) => nodes.map((node) => node.data)), input.quote)
  return found && markTextRange(texts[found.index], found.start, found.end, input.evidenceId, input.kind)
}
