// The copybook's A4 pages on screen. The page markup comes from
// shared/copybook/copybookHtml.mjs — the same function the server PDF uses —
// so what the teacher sees is what prints. React only lays a selection
// layer over each block (a real button per block, and the object toolbar).
import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { COPYBOOK_CSS, copybookFontFaceCss, renderCopybookPagesHtml } from '../../../../shared/copybook/copybookHtml.mjs'
import { COPYBOOK_PAGE, type CopybookLayoutResult } from '../../../../shared/copybook/copybookLayout.mjs'
import { ArrowDown, ArrowUp, Trash } from '../../icons'
import { Button } from '../../shared-ui/Button.tsx'
import { ObjectToolbar } from '../../shared-ui/ObjectToolbar.tsx'

/** CSS px per mm at 96 dpi. */
const PX_PER_MM = 96 / 25.4
const PAGE_WIDTH_PX = COPYBOOK_PAGE.width * PX_PER_MM
const PAGE_HEIGHT_PX = COPYBOOK_PAGE.height * PX_PER_MM

const STYLE = `${copybookFontFaceCss()}\n${COPYBOOK_CSS}`

type Props = {
  layout: CopybookLayoutResult
  selectedId: string | null
  describeBlock: (blockId: string) => string
  onSelect: (blockId: string) => void
  onMove: (blockId: string, delta: -1 | 1) => void
  onRemove: (blockId: string) => void
  /** Desktop: move/delete float in the page's right margin. Phone: they live in the sheet. */
  showToolbar?: boolean
  /** 挖空 on a computer: the selected block's words become buttons that blank or restore them. */
  onToggleWord?: (index: number) => void
}

/** The paper shrinks to fit narrow columns; on a phone, pinch-zoom enlarges it. */
function usePaperScale() {
  const ref = useRef<HTMLDivElement | null>(null)
  const [scale, setScale] = useState(1)
  useLayoutEffect(() => {
    const element = ref.current
    if (!element) return
    const measure = () => setScale(Math.min(1, Math.max(0.3, element.clientWidth / PAGE_WIDTH_PX)))
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  return { ref, scale }
}

export function CopybookPaper({ layout, selectedId, describeBlock, onSelect, onMove, onRemove, showToolbar = true, onToggleWord }: Props) {
  const { ref, scale } = usePaperScale()
  const pagesHtml = useMemo(() => layout.pages.map(page => renderCopybookPagesHtml({ ...layout, pages: [page] })), [layout])
  const order = layout.recipe.blocks.map(block => block.id)
  return (
    <div className="copybook-paper" ref={ref}>
      <style>{STYLE}</style>
      {layout.pages.map((page, index) => {
        const firstOfSelected = page.blocks.find(extent => extent.blockId === selectedId)
        const isFirstPageOfSelected = firstOfSelected && layout.pages.findIndex(each => each.blocks.some(extent => extent.blockId === selectedId)) === index
        return (
          <section
            key={page.number}
            className="copybook-page-frame"
            aria-label={`第 ${page.number} 页`}
            style={{ width: PAGE_WIDTH_PX * scale, height: PAGE_HEIGHT_PX * scale }}
          >
            <div
              className="copybook-sheet copybook-page-scale"
              style={{ transform: `scale(${scale})` }}
              // Markup from the shared renderer; every text value is escaped there.
              dangerouslySetInnerHTML={{ __html: pagesHtml[index] }}
            />
            <div className="copybook-hit-layer">
              {page.blocks.map(extent => {
                const selected = extent.blockId === selectedId
                const position = order.indexOf(extent.blockId)
                return (
                  <div
                    key={extent.blockId}
                    className="copybook-hit"
                    data-selected={selected || undefined}
                    style={{
                      top: (extent.top - 2) * PX_PER_MM * scale,
                      height: (extent.bottom - extent.top + 4) * PX_PER_MM * scale,
                      left: (COPYBOOK_PAGE.contentLeft - 3) * PX_PER_MM * scale,
                      width: (COPYBOOK_PAGE.contentWidth + 6) * PX_PER_MM * scale,
                    }}
                  >
                    <button
                      type="button"
                      className="copybook-hit-button"
                      aria-pressed={selected}
                      aria-label={`第 ${position + 1} 段 · ${describeBlock(extent.blockId)}`}
                      onClick={() => onSelect(extent.blockId)}
                    />
                    {showToolbar && selected && isFirstPageOfSelected && firstOfSelected === extent && (
                      <ObjectToolbar label={`第 ${position + 1} 段的工具`} placement="outside" className="copybook-toolbar">
                        <Button size="sm" icon={<ArrowUp size={16} aria-hidden="true" />} label="上移" disabled={position === 0} onClick={() => onMove(extent.blockId, -1)} />
                        <Button size="sm" icon={<ArrowDown size={16} aria-hidden="true" />} label="下移" disabled={position === order.length - 1} onClick={() => onMove(extent.blockId, 1)} />
                        <Button size="sm" tone="danger" icon={<Trash size={16} aria-hidden="true" />} label="删除这一段" onClick={() => onRemove(extent.blockId)} />
                      </ObjectToolbar>
                    )}
                  </div>
                )
              })}
              {onToggleWord && page.items.map((item, at) => item.type === 'word' && item.blockId === selectedId && (
                <button
                  key={`w${at}`}
                  type="button"
                  className="copybook-word-hit"
                  aria-pressed={item.blank}
                  aria-label={`${item.blank ? '补回' : '挖掉'} ${item.text}`}
                  title={item.blank ? `补回 ${item.text}` : `挖掉 ${item.text}`}
                  style={{
                    left: (item.x - 0.6) * PX_PER_MM * scale,
                    top: item.y * PX_PER_MM * scale,
                    width: (item.width + 1.2) * PX_PER_MM * scale,
                    height: item.height * PX_PER_MM * scale,
                  }}
                  onClick={() => onToggleWord(item.index)}
                />
              ))}
            </div>
          </section>
        )
      })}
    </div>
  )
}
