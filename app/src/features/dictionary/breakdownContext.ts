// 拆词卡要的点词上下文（BUB-518 侧表原文义）。
const BLOCK = '[data-paper-paragraph-id], [data-canonical-block-id], [data-paper-question-id], p, li'

/** 点词所在段落（或句子）的文字：侧表原文义按它挑「本文」那条。词被单独包在 span 里时往上找到够长的一层。 */
export function breakdownContextOf(range: Range | null | undefined): string {
  const node = range?.commonAncestorContainer
  let element = node instanceof Element ? node : node?.parentElement ?? null
  const block = element?.closest(BLOCK)
  if (block) element = block
  for (let up = 0; element && up < 6 && (element.textContent?.trim().length ?? 0) < 60 && element.parentElement; up++) {
    element = element.parentElement
  }
  return element?.textContent?.replace(/\s+/gu, ' ').trim().slice(0, 1500) ?? ''
}

/** 选区所在段落（或句子）的文字和选区在里面的位置：只看选中的几个字认不出 two-week 的 two、author’s 的 author 是半个词。 */
export function textAround(range: Range): { text: string; start: number; end: number } {
  const selected = range.toString()
  const node = range.commonAncestorContainer
  const element = node instanceof Element ? node : node.parentElement
  const block = element?.closest(BLOCK) ?? element
  if (!block) return { text: selected, start: 0, end: selected.length }
  const head = document.createRange()
  head.selectNodeContents(block)
  head.setEnd(range.startContainer, range.startOffset)
  const tail = document.createRange()
  tail.selectNodeContents(block)
  tail.setStart(range.endContainer, range.endOffset)
  const before = head.toString()
  return { text: before + selected + tail.toString(), start: before.length, end: before.length + selected.length }
}

/** 选区前紧挨着的那个英文词（同一段/句里）：快卡按它给 experienced 这类词形排形容词义还是动词义。 */
export function precedingWordOf(range: Range | null | undefined): string {
  if (!range) return ''
  const node = range.startContainer
  const element = node instanceof Element ? node : node.parentElement
  const block = element?.closest(BLOCK) ?? element
  if (!block) return ''
  const head = document.createRange()
  head.setStart(block, 0)
  try { head.setEnd(range.startContainer, range.startOffset) } catch { return '' }
  return head.toString().match(/([A-Za-z]+(?:['’]s|s['’])?)[^A-Za-z]*$/u)?.[1] ?? ''
}
