import { FIGURE_PARAGRAPH_JOIN } from '../../../../shared/papersurface/figureBlockTree.mjs'
import { markTextRange, textNodesOf } from './markTextRange.ts'

/** 在图形块的一个构件里标出引文。引文可以跨加粗的词、跨行，所以一处引文可能是几段高亮，引线连第一段。 */
export function markFigureQuote(part: HTMLElement, quote: string, evidenceId: string, kind: 'support' | 'trap' | null): (() => void) | null {
  // 和数据校验用同一种拼法：段与段之间用 FIGURE_PARAGRAPH_JOIN 连。
  const nodes: Text[] = []
  const starts: number[] = []
  let words = ''
  part.querySelectorAll('[data-figure-paragraph]').forEach((paragraph, index) => {
    if (index) words += FIGURE_PARAGRAPH_JOIN
    for (const node of textNodesOf(paragraph)) {
      nodes.push(node)
      starts.push(words.length)
      words += node.data
    }
  })
  const from = words.indexOf(quote)
  return from < 0 ? null : markTextRange(nodes, from, from + quote.length, evidenceId, kind, starts)
}
