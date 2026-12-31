import { CARD_MARK_SELECTOR } from '../cardMarkHost.ts'

/** 元素里的文字节点，按阅读顺序。 */
export function textNodesOf(element: Element): Text[] {
  const nodes: Text[] = []
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) nodes.push(node)
  return nodes
}

/** 挪动小卡标记会丢掉停在它上面的键盘焦点：挪完放回去，页面不滚。 */
function keepingMarkFocus(move: () => void) {
  const focused = document.activeElement
  move()
  if (focused instanceof HTMLElement && focused.matches(CARD_MARK_SELECTOR) && focused.isConnected && document.activeElement !== focused) {
    focused.focus({ preventScroll: true })
  }
}

/**
 * 标出几个文字节点连起来的 [from, to)（UTF-16）。区间跨加粗、斜体的词时是几段高亮，引线连第一段。
 * starts 给各节点在整段文字里的起点；不给就是首尾相接。返回收回高亮的函数。
 */
export function markTextRange(
  nodes: readonly Text[], from: number, to: number, evidenceId: string, kind: 'support' | 'trap' | null,
  starts?: readonly number[],
): (() => void) | null {
  const marks: HTMLElement[] = []
  const cardMarks = new Set(nodes.flatMap(node => [...node.parentElement?.querySelectorAll(CARD_MARK_SELECTOR) ?? []]))
  let offset = 0
  nodes.forEach((node, index) => {
    const start = starts?.[index] ?? offset
    offset = start + node.data.length
    const cutFrom = Math.max(from - start, 0), cutTo = Math.min(to - start, node.data.length)
    if (cutFrom >= cutTo) return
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
  })
  if (!marks.length) return null
  // 只隔着小卡标记（CardMark，没有文字）的两段并成一段，连标记一起包进去：不断开，引线也还是从句尾出发。
  keepingMarkFocus(() => {
    for (let index = marks.length - 2; index >= 0; index -= 1) {
      const [mark, next] = [marks[index], marks[index + 1]]
      let between = mark.nextSibling
      while (between instanceof Element && between.matches(CARD_MARK_SELECTOR)) between = between.nextSibling
      if (between !== next) continue
      while (mark.nextSibling !== next) mark.append(mark.nextSibling!)
      mark.append(...next.childNodes)
      next.remove()
      marks.splice(index + 1, 1)
    }
  })
  // 同一句的几段之间不留空，折行和没标时一样。
  marks.slice(1).forEach((mark) => mark.classList.add('ps-evidence-anchor--continued'))
  marks.slice(0, -1).forEach((mark) => mark.classList.add('ps-evidence-anchor--continues'))
  return () => keepingMarkFocus(() => {
    for (const mark of marks) {
      if (!mark.isConnected) continue
      const parent = mark.parentElement
      mark.replaceWith(...mark.childNodes)
      // 高亮期间才放上的小卡标记，正好会隔在高亮切出来的两段之间，这两段就并不回去。先摘掉，小卡那边会按整段重新放。
      for (const child of [...parent?.children ?? []]) if (child.matches(CARD_MARK_SELECTOR) && !cardMarks.has(child)) child.remove()
      parent?.normalize()
    }
  })
}
