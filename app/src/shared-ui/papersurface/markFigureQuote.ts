import { FIGURE_PARAGRAPH_JOIN } from '../../../../shared/papersurface/figureBlockTree.mjs'

/** 在图形块的一个构件里标出引文。引文可以跨加粗的词、跨行，所以一处引文可能是几段高亮，引线连第一段。 */
export function markFigureQuote(part: HTMLElement, quote: string, evidenceId: string, kind: 'support' | 'trap' | null): (() => void) | null {
  // 和数据校验用同一种拼法：段与段之间用 FIGURE_PARAGRAPH_JOIN 连。
  const spans: Array<{ node: Text; start: number }> = []
  let words = ''
  part.querySelectorAll('[data-figure-paragraph]').forEach((paragraph, index) => {
    if (index) words += FIGURE_PARAGRAPH_JOIN
    const walker = document.createTreeWalker(paragraph, NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
      spans.push({ node, start: words.length })
      words += node.data
    }
  })
  const from = words.indexOf(quote)
  if (from < 0) return null
  const to = from + quote.length
  const marks: HTMLElement[] = []
  for (const { node, start } of spans) {
    const cutFrom = Math.max(from - start, 0), cutTo = Math.min(to - start, node.data.length)
    if (cutFrom >= cutTo) continue
    const piece = cutFrom ? node.splitText(cutFrom) : node
    if (cutTo - cutFrom < piece.data.length) piece.splitText(cutTo - cutFrom)
    const mark = document.createElement('mark')
    mark.className = 'ps-evidence-anchor ps-evidence-anchor--active'
    if (!marks.length) {
      mark.setAttribute('data-paper-evidence-id', evidenceId)
      mark.setAttribute('data-paper-browse-evidence-line-anchor', evidenceId)
    }
    if (kind) mark.setAttribute('data-paper-evidence-kind', kind)
    piece.replaceWith(mark)
    mark.append(piece)
    marks.push(mark)
  }
  return () => {
    for (const mark of marks) {
      if (!mark.isConnected) continue
      const parent = mark.parentElement
      mark.replaceWith(...mark.childNodes)
      parent?.normalize()
    }
  }
}
