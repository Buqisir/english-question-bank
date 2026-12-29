// 把小卡标记的空壳插进卷面正文（BUB-647）。卷面由 PaperSurface 渲染，这里只在词组后面切开一个文字节点、放一个外壳：
// 外壳里没有文字，段落的 textContent 一个字不变，所以查词、词汇标色、讲评高亮按字位算的地方都不受影响。
// React 之后换掉这段文字（换题高亮线索、换字体重排）时，外壳会掉、切出来的后半段会多出来，sync() 收拾好再放回去；
// 调用方在 MutationObserver 里调它，赶在画出来之前。
import {
  OPTION_BANK_ITEM_SELECTOR, OPTION_BANK_TEXT_SELECTOR, OPTION_TEXT_SELECTOR, TABLE_CELL_SELECTOR,
} from '../../../../../shared/paper-selection/domSelectors.mjs'
import type { PlacedReadingCard } from '../../../../../shared/reading-cards/cards.mjs'

/** 标记放在哪：哪个题组的哪一段，紧跟在第几个字后面。 */
export type MarkPlace = Pick<PlacedReadingCard, 'groupId' | 'kind' | 'leafId' | 'leafStart' | 'end'>

export type CardMarkSpot<P extends MarkPlace = PlacedReadingCard> = {
  placed: P
  /** 这段在卷面上应该显示的文字（选区来源的叶子）。 */
  leafText: string
  host: HTMLElement
}

type AnySpot = CardMarkSpot<MarkPlace>
/** head 是标记前面那个文字节点，headText 是切开后它该有的内容；tail 是切出来的后半段。 */
type Mounted = { root: Element; text: string; head: Text; headText: string; tail: Text | null }

/** 选项字母取同一行的 ps-option-label，和 selection/mapDomSelection.ts 一致。 */
const bankLabel = (text: Element) => text.closest(OPTION_BANK_ITEM_SELECTOR)?.querySelector('.ps-option-label')?.textContent
  ?.trim().replace(/[.．、]$/u, '')

function leafRoot(paper: Element, placed: MarkPlace): Element | null {
  const card = [...paper.querySelectorAll('.paper-browse-group-card[data-paper-browse-anchor]')]
    .find(element => element.getAttribute('data-paper-browse-anchor') === placed.groupId)
  if (!card) return null
  const { kind, leafId } = placed
  const all = (selector: string) => [...card.querySelectorAll(selector)]
  if (kind === 'table-cell') return all(TABLE_CELL_SELECTOR).find(cell => cell.getAttribute('data-canonical-cell-id') === leafId) ?? null
  if (kind === 'paragraph') {
    return all('[data-paper-paragraph-id]').find(el => el.getAttribute('data-paper-paragraph-id') === leafId)
      ?? all('[data-canonical-block-id]:not([data-canonical-block-kind="table"])').find(el => el.getAttribute('data-canonical-block-id') === leafId)
      ?? null
  }
  if (kind === 'question-stem') return all('[data-paper-question-id]').find(el => el.getAttribute('data-paper-question-id') === leafId) ?? null
  if (kind === 'option-bank') {
    return all(OPTION_BANK_TEXT_SELECTOR).find(text => bankLabel(text) === leafId)
      ?? all(OPTION_TEXT_SELECTOR).find(text => !text.closest('[data-paper-question-id]')
        && text.closest('[data-paper-option-label]')?.getAttribute('data-paper-option-label') === leafId)
      ?? null
  }
  return all(OPTION_TEXT_SELECTOR).find(text => {
    const question = text.closest('[data-paper-question-id]')?.getAttribute('data-paper-question-id')
    const label = text.closest('[data-paper-option-label]')?.getAttribute('data-paper-option-label')
    return `${question}:${label}` === leafId
  }) ?? null
}

/** 叶子文字在这个容器里从第几个字开始；卷面可能比叶子少开头的题号。对不上返回 null。 */
function baseOf(shown: string, leafText: string): number | null {
  const at = shown.indexOf(leafText)
  if (at >= 0) return at
  return shown && leafText.endsWith(shown) ? shown.length - leafText.length : null
}

/**
 * 这个标记是一段里最后的东西：后面没有字，也不和另一个标记挨着。小卡和小笔挨在段末时都照旧占宽，不然两个图标叠成一个。
 * 段首句后面会接着印范文，所以看整段，不只看叶子。
 */
function endsParagraph(host: HTMLElement) {
  // 表格格子窄，悬出去会压到格线。
  if (host.closest(`${TABLE_CELL_SELECTOR}, td, th`)) return false
  const paragraph = host.closest('p, li, div')
  if (!paragraph?.lastChild) return false
  const marks = [...paragraph.querySelectorAll('.eqb-card-mark')]
  if (marks.at(-1) !== host) return false
  const between = document.createRange()
  between.setStartAfter(host)
  between.setEndAfter(paragraph.lastChild)
  if (between.toString().trim()) return false
  const previous = marks.at(-2)
  if (!previous) return true
  between.setStartAfter(previous)
  between.setEndBefore(host)
  return Boolean(between.toString().trim())
}

/** 把外壳放在容器第 offset 个字之后，贴着前一个字。返回前半段和切出来的后半段（没切就是 null）；放不了返回 null。 */
function insertAfter(root: Element, offset: number, host: HTMLElement): { head: Text; tail: Text | null } | null {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  let seen = 0
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    const end = seen + node.data.length
    if (offset > seen && offset <= end) {
      // 题干、完形选项整行就是「选这道题」的按钮：标记放进去是按钮套按钮，读屏（VoiceOver）可能走不到它。先不放。
      if (node.parentElement?.closest('button, [role="button"]')) return null
      const tail = offset < end ? node.splitText(offset - seen) : null
      node.after(host)
      return { head: node, tail }
    }
    seen = end
  }
  return null
}

/**
 * React 换掉了标记前面这个文字节点（写回整段、或摘掉），切出来的后半段就多余了。
 * 讲评高亮也会把它切短，那时它后面跟着的是高亮、不是标记，不算换掉。
 */
function rewritten({ head, headText }: Mounted, host: HTMLElement) {
  if (!head.isConnected) return true
  if (head.data === headText) return false
  return head.nextSibling === host || !headText.startsWith(head.data)
}

/**
 * 一张卷面上放着的全部标记，不管是哪一批放的。小卡和长难句常落在同一段，切的是同一个文字节点：
 * 各记各的，收走一批时会把另一批切出来的那截字也带走。
 */
type Board = { spots: Set<AnySpot>; mounted: Map<AnySpot, Mounted> }
const boards = new WeakMap<Element, Board>()

export function createCardMarkPlacement(paper: Element, own: readonly AnySpot[]) {
  const board = boards.get(paper) ?? { spots: new Set(), mounted: new Map() }
  boards.set(paper, board)
  const { spots, mounted } = board
  for (const spot of own) spots.add(spot)

  const lift = (spot: AnySpot) => {
    const before = spot.host.previousSibling
    const tail = mounted.get(spot)?.tail
    // 切开的两半合回原来那个文字节点。不用 normalize()：它会连 React 自己相邻的文字节点一起并掉。
    if (tail && spot.host.nextSibling === tail && before instanceof Text) {
      // 不用 +=：那等于整段重写，落在这段上的高亮会全没。
      before.appendData(tail.data)
      tail.remove()
      // 这截字后面还跟着别的标记：它前面现在是合好的这一段。
      for (const state of mounted.values()) {
        if (state.head !== tail && state.head !== before) continue
        state.head = before
        state.headText = before.data
      }
    }
    spot.host.remove()
    mounted.delete(spot)
  }

  const place = (spot: AnySpot) => {
    const root = leafRoot(paper, spot.placed)
    if (!root) return
    const text = root.textContent ?? ''
    const base = baseOf(text, spot.leafText)
    if (base === null) return
    const cut = insertAfter(root, base + spot.placed.end - spot.placed.leafStart, spot.host)
    if (!cut) return
    // 切的正好是另一张卡的前半段：那张卡前面现在是这次切出来的后半段。
    for (const state of mounted.values()) {
      if (state.head !== cut.head) continue
      if (cut.tail) state.head = cut.tail
      state.headText = state.head.data
    }
    mounted.set(spot, { root, text, head: cut.head, headText: cut.head.data, tail: cut.tail })
  }

  return {
    /** 缺的放上，掉的放回去；都在就什么都不做。 */
    sync() {
      // 先把坏掉的全收干净再放：一段里有几张卡时，边收边放会拿到还没收完的文字。
      for (const spot of spots) {
        const state = mounted.get(spot)
        if (!state) continue
        const whole = state.root.isConnected && state.root.textContent === state.text
        const present = state.root.isConnected && state.root.contains(spot.host)
        if (whole && present) continue
        // 只收 React 真的换掉的那个节点切出来的后半段；同一段里别处的字变了，标记和正文都不动。
        if (rewritten(state, spot.host)) {
          spot.host.remove()
          state.tail?.remove()
          mounted.delete(spot)
        } else if (present) state.text = state.root.textContent ?? ''
        else mounted.delete(spot)
      }
      for (const spot of spots) if (!mounted.has(spot)) place(spot)
      for (const { host } of mounted.keys()) host.toggleAttribute('data-paragraph-end', endsParagraph(host))
    },
    release() {
      // 倒着合：同一段里后放的那张切的是先放那张留下的半段。
      const gone = new Set(own)
      for (const spot of [...mounted.keys()].reverse()) if (gone.has(spot)) lift(spot)
      for (const spot of own) spots.delete(spot)
    },
  }
}
