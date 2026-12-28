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
import { reflow } from '../../../../../shared/deck/flow.mjs'
import type { DeckFlowRest } from '../../../../../shared/deck/flow.d.mts'
import type { DeckSlide } from '../../../../../shared/deck/recipe.d.mts'

/** aheadOfText：框已经按新字调好高，新字却还没记进历史（编辑器停手 0.3 秒才记字）。 */
export type DeckEditorTransaction = EditorTransaction & { aheadOfText?: boolean }

type Snapshot = EditorHistory['present']
/** beforeText：抢在文字前面调高之前的那一页。 */
export type DeckPageHistory = EditorHistory & { beforeText?: Snapshot }

export const DECK_EMPTY_SELECTION = EMPTY_SELECTION

export function createDeckPageHistory(slide: DeckSlide): DeckPageHistory {
  return createEditorHistory({ type: 'slide', canvas: slide as unknown as Slide })
}

const slideOf = (content: Snapshot): DeckSlide | null => content.type === 'slide' ? content.canvas as unknown as DeckSlide : null
const withSlide = (content: Snapshot, slide: DeckSlide): Snapshot => ({ ...content, canvas: slide } as unknown as Snapshot)

function withRest(slide: DeckSlide, rest: DeckFlowRest): DeckSlide {
  const next: DeckSlide = { ...slide, flowRest: rest }
  if (!Object.keys(rest).length) delete next.flowRest
  return next
}

/** 自动调高的那个文本框和它的新高度；不是这种改动就是 null。 */
function autoSized(transaction: DeckEditorTransaction): { id: string; height: number } | null {
  const [operation] = transaction.operations
  if (transaction.operations.length !== 1 || operation.type !== 'element.update') return null
  const height = (operation.patch as { height?: unknown }).height
  return typeof height === 'number' ? { id: operation.elementId, height } : null
}

/** 框变高，下面的内容往下让（shared/deck/flow.mjs）。原来的位置记在 slide.flowRest，跟着撤销和保存走。 */
function pushDown(before: Snapshot, box: { id: string; height: number }): Snapshot | null {
  const slide = slideOf(before)
  if (!slide) return null
  const { elements, rest } = reflow(slide.elements, slide.flowRest as DeckFlowRest | undefined, box.id, box.height)
  return withSlide(before, withRest({ ...slide, elements }, rest))
}

const TEXT_OPERATIONS = new Set(['text.updateContent', 'shape.updateTextContent', 'table.updateCell'])

/** 老师动了版面（拖动、删除、加框）：现在的位置就是他要的，忘掉原来的。只改字不算。 */
function settleLayout(content: Snapshot, transaction: DeckEditorTransaction): Snapshot {
  const slide = slideOf(content)
  if (!slide?.flowRest || transaction.operations.every(operation => TEXT_OPERATIONS.has(operation.type))) return content
  return withSlide(content, withRest(slide, {}))
}

export function applyDeckTransaction(history: DeckPageHistory, transaction: DeckEditorTransaction): DeckPageHistory {
  const next = applyEditorTransaction({ past: history.past, present: history.present, future: history.future } as EditorHistory, transaction)
  if (next.present === history.present && next.past === history.past) return history
  if (transaction.history === 'neutral') {
    // neutral 是编辑器自己补的自动调高，不是老师改的。编辑器会顺手清掉重做：在文本框里连按撤销，
    // 框一变矮就来这么一笔，后面几步就重做不回来了，所以留住重做。
    const box = autoSized(transaction)
    return {
      ...next,
      future: history.future,
      present: (box && pushDown(history.present, box)) ?? next.present,
      beforeText: transaction.aheadOfText ? history.beforeText ?? history.present : undefined,
    }
  }
  const present = settleLayout(next.present, transaction)
  const early = history.beforeText
  if (!early) return { ...next, present }
  // 新字这才记进来：退进历史的那一步还是旧字，要配调高之前的版面，不然撤销、重做后框高会差一行（BUB-742）。
  const settle = (steps: readonly Snapshot[]) => steps.map(step => step === history.present ? early : step)
  return { past: settle(next.past), present, future: settle(next.future) }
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
