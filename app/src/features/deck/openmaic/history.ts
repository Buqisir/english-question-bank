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
import type { DeckSlide } from '../../../../../shared/deck/recipe.d.mts'

export type DeckPageHistory = EditorHistory

export const DECK_EMPTY_SELECTION = EMPTY_SELECTION

export function createDeckPageHistory(slide: DeckSlide): DeckPageHistory {
  return createEditorHistory({ type: 'slide', canvas: slide as unknown as Slide })
}

export function applyDeckTransaction(history: DeckPageHistory, transaction: EditorTransaction): DeckPageHistory {
  const next = applyEditorTransaction(history, transaction)
  // neutral 是编辑器自己补的自动调高，不是老师改的。编辑器会顺手清掉重做：在文本框里连按撤销，
  // 框一变矮就来这么一笔，后面几步就重做不回来了，所以留住重做。
  return transaction.history === 'neutral' && next !== history ? { ...next, future: history.future } : next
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
