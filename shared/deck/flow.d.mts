import type { DeckElement } from './recipe.d.mts'

/** 被推过的元素原来的位置和大小，按元素 id；存在这一页的 slide.flowRest 里。 */
export type DeckFlowRest = Record<string, Partial<Pick<DeckElement, 'top' | 'height'>> & Record<string, unknown>>

/**
 * id 这个文本框自动调成 height 高时，下面的内容往下让，不压字。elements 是调高之前的这一页，rest 是这一页的 flowRest。
 * 一行（选项和标签、四张讲解卡）一起动；放得下时行距不变，放不下先收行距，再不够才伸出页外。
 * 页脚、顶条不动；老师自己加的框（u:）不推别人。每次从原来的版面重新推，高度变回去就回到原处。
 */
export function reflow(elements: readonly DeckElement[], rest: DeckFlowRest | undefined, id: string, height: number): { elements: DeckElement[]; rest: DeckFlowRest }
