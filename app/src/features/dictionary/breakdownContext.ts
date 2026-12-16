// 拆词卡要的点词上下文（BUB-518 侧表原文义）。
/** 点词所在段落的文字：侧表原文义按它挑「本文」那条。 */
export function breakdownContextOf(range: Range | null | undefined): string {
  const node = range?.commonAncestorContainer
  const element = node instanceof Element ? node : node?.parentElement
  const block = element?.closest('[data-paper-paragraph-id], [data-canonical-block-id], [data-paper-question-id], p, li') ?? element
  return block?.textContent?.replace(/\s+/gu, ' ').trim().slice(0, 1500) ?? ''
}
