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

/** aheadOfText：框已经按新字调好高，新字却还没记进历史（编辑器停手 0.3 秒才记字）。 */
export type DeckEditorTransaction = EditorTransaction & { aheadOfText?: boolean }

type BoxSize = { width: number; height: number }
/** sizeBeforeText：抢在文字前面调过高的框，调高前的大小。 */
export type DeckPageHistory = EditorHistory & { sizeBeforeText?: Readonly<Record<string, BoxSize>> }

export const DECK_EMPTY_SELECTION = EMPTY_SELECTION

export function createDeckPageHistory(slide: DeckSlide): DeckPageHistory {
  return createEditorHistory({ type: 'slide', canvas: slide as unknown as Slide })
}

type Snapshot = EditorHistory['present']

const boxSize = (content: Snapshot, id: string): BoxSize | null => {
  const element = content.type === 'slide' ? content.canvas.elements.find(item => item.id === id) : undefined
  return element && 'height' in element ? { width: element.width, height: element.height } : null
}

function withBoxSizes(content: Snapshot, sizes: Readonly<Record<string, BoxSize>>): Snapshot {
  if (content.type !== 'slide') return content
  const elements = content.canvas.elements.map(item => sizes[item.id] ? { ...item, ...sizes[item.id] } as typeof item : item)
  return { ...content, canvas: { ...content.canvas, elements } }
}

export function applyDeckTransaction(history: DeckPageHistory, transaction: DeckEditorTransaction): DeckPageHistory {
  const next: DeckPageHistory = applyEditorTransaction(history, transaction)
  if (next === history) return history
  const early = history.sizeBeforeText
  if (transaction.history === 'neutral') {
    // neutral 是编辑器自己补的自动调高，不是老师改的。编辑器会顺手清掉重做：在文本框里连按撤销，
    // 框一变矮就来这么一笔，后面几步就重做不回来了，所以留住重做。
    const kept = { ...next, future: history.future }
    if (!transaction.aheadOfText) return kept
    const sizes = { ...early }
    for (const operation of transaction.operations) {
      if (operation.type !== 'element.update' || sizes[operation.elementId]) continue
      const size = boxSize(history.present, operation.elementId)
      if (size) sizes[operation.elementId] = size
    }
    return { ...kept, sizeBeforeText: sizes }
  }
  if (!early) return next
  // 新字这才记进来：退进历史的那一步还是旧字，要配调高之前的框，不然撤销、重做后框高会差一行（BUB-742）。
  const before = withBoxSizes(history.present, early)
  const settle = (steps: readonly Snapshot[]) => steps.map(step => step === history.present ? before : step)
  return { past: settle(next.past), present: next.present, future: settle(next.future) }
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
