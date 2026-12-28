// 每页一份撤销历史（宿主掌握）：@openmaic/editor/core 的历史函数，包一层 EQB 的类型。
// Ctrl/⌘+Z 和 Shift 重做由页面接，焦点在输入框或正在编辑文字时不拦（规格第 4 节第 5 条）。
import {
  applyEditorTransaction,
  createEditorHistory,
  redoEditorTransaction,
  undoEditorTransaction,
  type EditorHistory,
  type EditorTransaction,
} from '@openmaic/editor/core'
import { EMPTY_SELECTION } from '@openmaic/editor/react'
import type { Slide } from '@openmaic/dsl'
import { flowAfterResize } from '../../../../../shared/deck/flow.mjs'
import type { DeckElement, DeckSlide } from '../../../../../shared/deck/recipe.d.mts'

/** aheadOfText：框已经按新字调好高，新字却还没记进历史（编辑器停手 0.3 秒才记字）。 */
export type DeckEditorTransaction = EditorTransaction & { aheadOfText?: boolean }

type Snapshot = EditorHistory['present']
/**
 * beforeText：抢在文字前面调高之前的那一页。
 * flow：正在改的文本框变高、把下面的内容往下推之前的那一页；高度再变都从它算起，删回去就回到原处。
 */
export type DeckPageHistory = EditorHistory & { beforeText?: Snapshot; flow?: { id: string; before: Snapshot } }

export const DECK_EMPTY_SELECTION = EMPTY_SELECTION

export function createDeckPageHistory(slide: DeckSlide): DeckPageHistory {
  return createEditorHistory({ type: 'slide', canvas: slide as unknown as Slide })
}

const elementsOf = (content: Snapshot) => (content.type === 'slide' ? content.canvas.elements : []) as unknown as DeckElement[]

/** 自动调高的那个文本框的 id；不是这种改动就是 null。 */
function autoSizedId(transaction: DeckEditorTransaction): string | null {
  const [operation] = transaction.operations
  return transaction.operations.length === 1 && operation.type === 'element.update' && 'height' in operation.patch ? operation.elementId : null
}

/** content 是框刚调过高的那一页：下面的内容按 before 的版面往下让（shared/deck/flow.mjs）。 */
function pushDown(content: Snapshot, before: Snapshot, id: string): Snapshot {
  const height = elementsOf(content).find(element => element.id === id)?.height
  if (content.type !== 'slide' || typeof height !== 'number') return content
  const placed = new Map(flowAfterResize(elementsOf(before), id, height).map(element => [element.id, element]))
  const elements = elementsOf(content).map(element => {
    const at = placed.get(element.id)
    if (!at || element.id === id) return element
    const { top, height: tall, start, end, cubic } = at
    return { ...element, top, ...(tall === undefined ? {} : { height: tall }), ...(start ? { start, end } : {}), ...(cubic ? { cubic } : {}) }
  })
  return { ...content, canvas: { ...content.canvas, elements: elements as unknown as typeof content.canvas.elements } }
}

export function applyDeckTransaction(history: DeckPageHistory, transaction: DeckEditorTransaction): DeckPageHistory {
  const next = applyEditorTransaction({ past: history.past, present: history.present, future: history.future } as EditorHistory, transaction)
  if (next.present === history.present && next.past === history.past) return history
  if (transaction.history === 'neutral') {
    // neutral 是编辑器自己补的自动调高，不是老师改的。编辑器会顺手清掉重做：在文本框里连按撤销，
    // 框一变矮就来这么一笔，后面几步就重做不回来了，所以留住重做。
    const kept = { ...next, future: history.future }
    const id = autoSizedId(transaction)
    const flow = id === null ? history.flow : history.flow?.id === id ? history.flow : { id, before: history.present }
    return {
      ...kept,
      present: id === null || !flow ? next.present : pushDown(next.present, flow.before, id),
      flow,
      beforeText: transaction.aheadOfText ? history.beforeText ?? history.present : undefined,
    }
  }
  // 还在改同一个框的字，就接着从推之前的版面算；做了别的改动（拖动、删除、加框）就以现在的版面为准。
  const sameBox = transaction.operations.every(operation => operation.type === 'text.updateContent' && operation.elementId === history.flow?.id)
  const flow = sameBox ? history.flow : undefined
  const early = history.beforeText
  if (!early) return { ...next, flow }
  // 新字这才记进来：退进历史的那一步还是旧字，要配调高之前的版面，不然撤销、重做后框高会差一行（BUB-742）。
  const settle = (steps: readonly Snapshot[]) => steps.map(step => step === history.present ? early : step)
  return { past: settle(next.past), present: next.present, future: settle(next.future), flow }
}

export const undoDeck = (history: DeckPageHistory): DeckPageHistory => undoEditorTransaction(history)
export const redoDeck = (history: DeckPageHistory): DeckPageHistory => redoEditorTransaction(history)
export const canUndoDeck = (history: DeckPageHistory) => history.past.length > 0
export const canRedoDeck = (history: DeckPageHistory) => history.future.length > 0

/** 历史里当前这一页的画布（存配方、导出用）。 */
export function currentDeckSlide(history: DeckPageHistory): DeckSlide {
  const present = history.present
  if (present.type !== 'slide') throw new TypeError('课件台只编辑幻灯片页')
  return present.canvas as unknown as DeckSlide
}
