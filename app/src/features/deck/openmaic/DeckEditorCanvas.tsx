// 课件台的编辑画布（清华 @openmaic/editor 的唯一入口）。页面用 React.lazy 按需加载本文件，
// 首页、题组详情页不下载编辑器代码块。规矩见 shared/deck/README.md「接清华编辑器」。
import { useCallback, useRef } from 'react'
import { EditableSlideCanvasWithUI } from '@openmaic/editor/ui'
import type { EditorTransaction } from '@openmaic/editor/core'
import type { Selection } from '@openmaic/editor/react'
import type { Slide } from '@openmaic/dsl'
import { userElementId } from '../../../../../shared/deck/recipe.mjs'
import type { DeckSlide } from '../../../../../shared/deck/recipe.d.mts'
import type { DeckEditorTransaction } from './history.ts'
import './deck-editor.css'

/** 一期只开这四种插入（规格第 4 节第 9 条）。 */
const INSERT_ITEMS = ['text', 'table', 'line', 'background'] as const

const HOST = {
  locale: 'zh-CN',
  // 老师加的元素 id 一律 u:<随机串>，和生成的 g:<角色>:<序号> 分开（配方 v1）。
  createElementId: () => userElementId(),
} as const

export type DeckEditorSelection = Selection
export type { DeckEditorTransaction }

export type DeckEditorCanvasProps = {
  slide: DeckSlide
  selection: DeckEditorSelection
  onSelectionChange: (selection: DeckEditorSelection) => void
  onTransaction: (transaction: DeckEditorTransaction) => void
  /** 藏起来的元素 id（藏答案时传本页 answerElementIds）。 */
  hiddenElementIds?: readonly string[]
  className?: string
}

/** 元素 id 前缀：同页还有缩略图时防止 id 重复，浮动工具条锚错位置（规格第 4 节第 6 条）。 */
export const DECK_EDITOR_ELEMENT_ID_PREFIX = 'eqb-deck-edit-'

export default function DeckEditorCanvas({ slide, selection, onSelectionChange, onTransaction, hiddenElementIds, className }: DeckEditorCanvasProps) {
  const rootRef = useRef<HTMLDivElement>(null)
  // 正在编辑的文本框上一次记进历史时的内容。调高时框里的内容和它不同，就是字还没记、高度先到了。
  const committed = useRef<{ id: string; html: string } | null>(null)
  const handleTransaction = useCallback((transaction: EditorTransaction) => {
    const liveHtml = (id: string) => rootRef.current?.querySelector(`[data-renderer-text-editor="${CSS.escape(id)}"]`)?.innerHTML
    for (const operation of transaction.operations) {
      if (operation.type !== 'text.updateContent') continue
      const html = liveHtml(operation.elementId)
      committed.current = html === undefined ? null : { id: operation.elementId, html }
    }
    const aheadOfText = transaction.origin === 'system' && transaction.history === 'neutral' && transaction.operations.some(operation => {
      if (operation.type !== 'element.update' || committed.current?.id !== operation.elementId) return false
      const html = liveHtml(operation.elementId)
      return html !== undefined && html !== committed.current.html
    })
    onTransaction(aheadOfText ? { ...transaction, aheadOfText } : transaction)
  }, [onTransaction])
  return (
    // 编辑器按容器自动缩放画布：容器要有宽高，这里撑满父元素（父元素决定编辑区大小）。
    <div ref={rootRef} className={['eqb-deck-scope', className].filter(Boolean).join(' ')} style={{ width: '100%', height: '100%' }}>
      <EditableSlideCanvasWithUI
        slide={slide as unknown as Slide}
        host={HOST}
        selection={selection}
        onSelectionChange={onSelectionChange}
        onTransaction={handleTransaction}
        insertItems={INSERT_ITEMS}
        elementIdPrefix={DECK_EDITOR_ELEMENT_ID_PREFIX}
        hiddenElementIds={hiddenElementIds ? [...hiddenElementIds] : undefined}
        snapping
      />
    </div>
  )
}
