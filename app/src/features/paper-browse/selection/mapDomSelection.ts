import {
  OPTION_BANK_ITEM_SELECTOR, OPTION_BANK_TEXT_SELECTOR, OPTION_TEXT_SELECTOR, PARAGRAPH_SELECTOR, QUESTION_SELECTOR,
  SELECTION_FORBIDDEN_SELECTOR, TABLE_CELL_SELECTOR,
} from '../../../../../shared/paper-selection/domSelectors.mjs'
import type { IndexBlank } from '../../../../../shared/paper-selection/indexText.mjs'

type SourceLeaf = {
  kind: string
  id: string
  start: number
  end: number
  sourceParts?: Array<{ id: string; start: number; end: number }>
  blanks?: IndexBlank[]
}

type SourceStream = {
  streamId: string
  text: string
  role: string
  groupId: string | null
  leaves: SourceLeaf[]
}

export type PaperSelectionSourceView = {
  paperId: string
  sourceRevision: string
  streams: readonly SourceStream[]
}

export type MappedSegment = {
  streamId: string
  start: number
  end: number
  selectedText: string
}

const FORBIDDEN_SELECTOR = SELECTION_FORBIDDEN_SELECTOR

function closestElement(node: Node): Element | null {
  if (node.nodeType === Node.ELEMENT_NODE) return node as Element
  return node.parentElement
}

function textOf(el: Element): string {
  return el.textContent ?? ''
}

function isForbidden(node: Node): boolean {
  const el = closestElement(node)
  if (!el) return true
  return Boolean(el.closest(FORBIDDEN_SELECTOR))
}

function groupIdNear(el: Element): string | null {
  const card = el.closest('.paper-browse-group-card')
  return card?.getAttribute('data-paper-browse-anchor') || null
}

function leafTarget(el: Element): { kind: string; id: string; root: Element } | null {
  const optionText = el.closest(OPTION_TEXT_SELECTOR)
  if (optionText) {
    const option = optionText.closest('[data-paper-option-label]')
    const question = optionText.closest('[data-paper-question-id]')
    const label = option?.getAttribute('data-paper-option-label')
    const questionId = question?.getAttribute('data-paper-question-id')
    if (label && questionId) {
      return { kind: 'option', id: `${questionId}:${label}`, root: optionText }
    }
    if (label) return { kind: 'option-bank', id: label, root: optionText }
  }
  // 七选五等共用选项库：PaperSurface 的 ps-option-bank-item 不带选项字母属性，字母取同一行的 ps-option-label。
  const bankText = el.closest(OPTION_BANK_TEXT_SELECTOR)
  if (bankText) {
    const label = bankText.closest(OPTION_BANK_ITEM_SELECTOR)?.querySelector('.ps-option-label')?.textContent
      ?.trim().replace(/[.．、]$/u, '')
    if (label) return { kind: 'option-bank', id: label, root: bankText }
  }
  const cell = el.closest(TABLE_CELL_SELECTOR)
  if (cell) {
    return { kind: 'table-cell', id: cell.getAttribute('data-canonical-cell-id') || '', root: cell }
  }
  const paragraph = el.closest(PARAGRAPH_SELECTOR)
  if (paragraph && paragraph.getAttribute('data-canonical-block-kind') !== 'table') {
    const id = paragraph.getAttribute('data-paper-paragraph-id')
      || paragraph.getAttribute('data-canonical-block-id')
      || ''
    return { kind: 'paragraph', id, root: paragraph }
  }
  const question = el.closest(QUESTION_SELECTOR)
  if (question && !el.closest('[data-paper-option-label]')) {
    const id = question.getAttribute('data-paper-question-id') || ''
    return { kind: 'question-stem', id, root: question }
  }
  return null
}

function findStream(source: PaperSelectionSourceView, target: { kind: string; id: string }, groupId: string | null) {
  return source.streams.find((stream) => (
    (groupId == null || stream.groupId === groupId)
    && stream.leaves.some((leaf) => leaf.kind === target.kind && leaf.id === target.id)
  )) || source.streams.find((stream) => (
    stream.leaves.some((leaf) => leaf.kind === target.kind && leaf.id === target.id)
  )) || null
}

function offsetInRoot(root: Element, node: Node, offset: number): number {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  let count = 0
  let current = walker.nextNode()
  while (current) {
    if (current === node) return count + offset
    count += current.textContent?.length ?? 0
    current = walker.nextNode()
  }
  return -1
}

export function mapDomRangeToSegments(
  range: Range,
  source: PaperSelectionSourceView,
  host: Element,
): MappedSegment[] | null {
  if (!host.contains(range.commonAncestorContainer) && range.commonAncestorContainer !== host) {
    return null
  }
  if (isForbidden(range.startContainer) || isForbidden(range.endContainer)) return null

  const startEl = closestElement(range.startContainer)
  const endEl = closestElement(range.endContainer)
  if (!startEl || !endEl) return null

  const startTarget = leafTarget(startEl)
  const endTarget = leafTarget(endEl)
  if (!startTarget || !endTarget) return null

  const walkRoot = range.commonAncestorContainer.nodeType === Node.ELEMENT_NODE
    ? range.commonAncestorContainer
    : range.commonAncestorContainer.parentNode
  if (!walkRoot) return null
  let crossedForbidden = false
  const walker = document.createTreeWalker(
    walkRoot,
    NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT,
    {
      acceptNode(node) {
        if (!range.intersectsNode(node)) return NodeFilter.FILTER_REJECT
        // 图下面的「放大看」不是卷面的字：从图前选到图后，跳过它，前后照常选。
        if (closestElement(node)?.closest('.ps-figure-view')) return NodeFilter.FILTER_REJECT
        if (isForbidden(node)) {
          // Number/option labels are presentation-only, as before. A private or
          // editable region is not: do not silently translate the remainder.
          if (!closestElement(node)?.closest('.ps-question-no, .ps-option-label')) {
            crossedForbidden = true
          }
          return NodeFilter.FILTER_REJECT
        }
        return node.nodeType === Node.TEXT_NODE ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP
      },
    },
  )

  type Piece = {
    streamId: string
    streamStart: number
    streamEnd: number
    text: string
  }
  const pieces: Piece[] = []
  let node = walker.nextNode()
  while (node) {
    if (isForbidden(node)) return null
    const el = closestElement(node)
    if (!el) return null
    const target = leafTarget(el)
    if (!target || !target.id) return null
    const groupId = groupIdNear(el)
    const stream = findStream(source, target, groupId)
    if (!stream) return null
    const leaf = stream.leaves.find((item) => item.kind === target.kind && item.id === target.id)
    if (!leaf) return null
    const rootText = textOf(target.root)
    const leafText = stream.text.slice(leaf.start, leaf.end)
    // Display may drop a leading source question number ("66. "), so the DOM
    // can show only a suffix of the leaf; a negative base skips that prefix.
    const localBase = rootText === leafText ? 0
      : rootText.includes(leafText) ? rootText.indexOf(leafText)
        : rootText && leafText.endsWith(rootText) ? rootText.length - leafText.length
          : null
    if (localBase === null) return null

    const nodeStart = offsetInRoot(target.root, node, 0)
    const selectedStart = node === range.startContainer
      ? offsetInRoot(target.root, node, range.startOffset)
      : nodeStart
    const selectedEnd = node === range.endContainer
      ? offsetInRoot(target.root, node, range.endOffset)
      : nodeStart + (node.textContent?.length ?? 0)
    if (selectedStart < 0 || selectedEnd < 0) return null
    const overlapStart = Math.max(selectedStart, localBase)
    const overlapEnd = Math.min(selectedEnd, localBase + leafText.length)
    if (overlapEnd <= overlapStart) {
      node = walker.nextNode()
      continue
    }
    const streamStart = leaf.start + (overlapStart - localBase)
    const streamEnd = leaf.start + (overlapEnd - localBase)
    pieces.push({
      streamId: stream.streamId,
      streamStart,
      streamEnd,
      text: stream.text.slice(streamStart, streamEnd),
    })
    node = walker.nextNode()
  }

  if (crossedForbidden || pieces.length === 0) return null
  const segments: MappedSegment[] = []
  for (const piece of pieces) {
    const last = segments[segments.length - 1]
    if (last && last.streamId === piece.streamId && last.end === piece.streamStart) {
      last.end = piece.streamEnd
      last.selectedText += piece.text
    } else if (last && last.streamId !== piece.streamId) {
      segments.push({
        streamId: piece.streamId,
        start: piece.streamStart,
        end: piece.streamEnd,
        selectedText: piece.text,
      })
    } else if (!last) {
      segments.push({
        streamId: piece.streamId,
        start: piece.streamStart,
        end: piece.streamEnd,
        selectedText: piece.text,
      })
    } else {
      // Only bridge the newline inserted by flushBody between adjacent leaves.
      // An arbitrary offset gap, omitted leaf, or forbidden DOM region is NOT safe.
      const stream = source.streams.find((item) => item.streamId === last.streamId)
      const previousIndex = stream?.leaves.findIndex((leaf) => leaf.end === last.end) ?? -1
      const previous = stream?.leaves[previousIndex]
      const next = stream?.leaves[previousIndex + 1]
      if (!stream || previousIndex < 0 || previous?.kind !== 'paragraph'
        || next?.kind !== 'paragraph' || next.start !== piece.streamStart
        || stream.text.slice(last.end, piece.streamStart) !== '\n') return null
      last.end = piece.streamEnd
      last.selectedText = stream.text.slice(last.start, last.end)
    }
  }
  if (segments.some((segment) => !segment.selectedText)) return null
  return segments
}

const rootKey = (kind: string, id: string) => `${kind} ${id}`

/** 卷面 stream 区间 → DOM Range（段落、题干、选项）。标一批词用这个：元素只查一遍，每段的文字节点只走一遍。卷面改过要重新建。 */
export function domRangeLocator(source: PaperSelectionSourceView, host: Element) {
  const roots = new Map<string, Element>()
  for (const element of host.querySelectorAll('[data-paper-paragraph-id], [data-canonical-block-id]')) {
    if (element.getAttribute('data-canonical-block-kind') === 'table') continue
    const id = element.getAttribute('data-paper-paragraph-id') || element.getAttribute('data-canonical-block-id')
    if (id && !roots.has(rootKey('paragraph', id))) roots.set(rootKey('paragraph', id), element)
  }
  for (const question of host.querySelectorAll(QUESTION_SELECTOR)) {
    const id = question.getAttribute('data-paper-question-id')
    if (!id || roots.has(rootKey('question-stem', id))) continue
    roots.set(rootKey('question-stem', id), question)
    for (const optionText of question.querySelectorAll(OPTION_TEXT_SELECTOR)) {
      const label = optionText.closest('[data-paper-option-label]')?.getAttribute('data-paper-option-label')
      if (label) roots.set(rootKey('option', `${id}:${label}`), optionText)
    }
  }
  const texts = new Map<Element, { text: string; nodes: { node: Node; from: number; to: number }[] }>()
  const textsOf = (root: Element) => {
    const known = texts.get(root)
    if (known) return known
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    const nodes: { node: Node; from: number; to: number }[] = []
    let from = 0
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const to = from + (node.textContent?.length ?? 0)
      nodes.push({ node, from, to })
      from = to
    }
    const made = { text: root.textContent ?? '', nodes }
    texts.set(root, made)
    return made
  }
  return (streamId: string, start: number, end: number): Range | null => {
    const stream = source.streams.find((item) => item.streamId === streamId)
    if (!stream || end <= start) return null
    const leaf = stream.leaves.find((item) => item.start <= start && end <= item.end && roots.has(rootKey(item.kind, item.id)))
    const root = leaf && roots.get(rootKey(leaf.kind, leaf.id))
    if (!root) return null
    const { text: rootText, nodes } = textsOf(root)
    const leafText = stream.text.slice(leaf.start, leaf.end)
    // 题干外面还有题号和选项：先找到题干从哪里开始；卷面上没有原样这段字就不标，免得标到别的字上。
    const shownFrom = leaf.kind === 'paragraph' ? 0 : rootText.indexOf(leafText)
    if (shownFrom < 0) return null
    const hiddenPrefix = shownFrom > 0 ? -shownFrom
      : rootText !== leafText && rootText && leafText.endsWith(rootText) ? leafText.length - rootText.length : 0
    const localStart = Math.max(0, start - leaf.start - hiddenPrefix)
    const localEnd = end - leaf.start - hiddenPrefix
    if (localEnd <= localStart) return null
    const first = nodes.find((item) => item.to >= localStart)
    const last = nodes.find((item) => item.to >= localEnd)
    if (!first || !last) return null
    const range = document.createRange()
    range.setStart(first.node, localStart - first.from)
    range.setEnd(last.node, localEnd - last.from)
    return range
  }
}

export function streamRangeToDomRange(
  source: PaperSelectionSourceView,
  host: Element,
  streamId: string,
  start: number,
  end: number,
): Range | null {
  return domRangeLocator(source, host)(streamId, start, end)
}

export function selectionRange(): Range | null {
  const selection = window.getSelection()
  if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return null
  return selection.getRangeAt(0)
}
