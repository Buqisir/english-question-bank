import type { DeckElement } from './recipe.d.mts'

/**
 * 改字让一个文本框变高时，下面的内容往下让，不压字。elements 是改字之前的版面。
 * 一行（选项和标签、四张讲解卡）一起动；放得下时行距不变，放不下先收行距，再不够才伸出页外。
 * 页脚、顶条不动；老师自己加的框（u:）不推别人。只让不收：高度变回去时用同一份 elements 再算，就回到原处。
 */
export function flowAfterResize(elements: readonly DeckElement[], id: string, height: number): DeckElement[]
