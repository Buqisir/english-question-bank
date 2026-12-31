// 整卷页目录的跟随：高亮块滑到当前题组（railActivePlate），目录放得下时上下居中。画面在 PaperRailPanel.tsx。
import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import type { PaperAssetV1 } from '../../domain/paperAsset.ts'
import { cssAttr } from './cssAttr.ts'
import type { PaperRailParts } from './paperRailModel.ts'

export function usePaperRail({ railParts, effectiveActiveAnchor, asset, loading, dockedLecture, tocShown }: {
  railParts: PaperRailParts
  effectiveActiveAnchor: string | null
  asset: PaperAssetV1 | null
  loading: boolean
  /** 这两样只用来在目录换样子时重量一次。 */
  dockedLecture: boolean
  tocShown: boolean
}) {
  const railNavRef = useRef<HTMLElement | null>(null)
  const railPanelRef = useRef<HTMLDivElement | null>(null)
  const [railVerticallyCentered, setRailVerticallyCentered] = useState(true)
  const previousRailPlateAnchorRef = useRef<string | null>(null)
  const [railActivePlate, setRailActivePlate] = useState<{
    top: number
    left: number
    width: number
    height: number
    motion: 'none' | 'adjacent' | 'relocate'
    revision: number
  } | null>(null)
  const effectiveRailAnchorRef = useRef(effectiveActiveAnchor)
  effectiveRailAnchorRef.current = effectiveActiveAnchor

  const updateRailActivePlate = useCallback((animate = false): void => {
    const panel = railPanelRef.current
    const anchor = effectiveRailAnchorRef.current
    if (!panel || !anchor) {
      setRailActivePlate(null)
      return
    }
    const activeButton = panel.querySelector<HTMLButtonElement>(
      `[data-paper-browse-rail-anchor="${cssAttr(anchor)}"]`,
    )
    if (!activeButton) {
      setRailActivePlate(null)
      return
    }
    const panelRect = panel.getBoundingClientRect()
    const buttonRect = activeButton.getBoundingClientRect()
    const anchors = railParts.flatMap((part) => part.groups.map((group) => group.anchor))
    const previousIndex = previousRailPlateAnchorRef.current
      ? anchors.indexOf(previousRailPlateAnchorRef.current)
      : -1
    const nextIndex = anchors.indexOf(anchor)
    const previousButton = previousIndex >= 0
      ? panel.querySelector<HTMLButtonElement>(
          `[data-paper-browse-rail-anchor="${cssAttr(anchors[previousIndex])}"]`,
        )
      : null
    // Wrapped sections are separate columns: consecutive groups there are
    // not visual neighbours, so do not sweep the plate diagonally across them.
    const sameColumn = previousButton !== null
      && Math.abs(previousButton.getBoundingClientRect().left - buttonRect.left) < 1
    const motion = animate && previousIndex >= 0 && nextIndex >= 0
      ? Math.abs(previousIndex - nextIndex) === 1 && sameColumn ? 'adjacent' : 'relocate'
      : 'none'
    previousRailPlateAnchorRef.current = anchor
    setRailActivePlate((previous) => ({
      top: buttonRect.top - panelRect.top + panel.scrollTop,
      left: buttonRect.left - panelRect.left + panel.scrollLeft,
      width: buttonRect.width,
      height: buttonRect.height,
      motion,
      revision: motion === 'relocate' ? (previous?.revision ?? 0) + 1 : previous?.revision ?? 0,
    }))
  }, [railParts])

  useLayoutEffect(() => {
    if (loading || !asset) return
    updateRailActivePlate(true)
  }, [effectiveActiveAnchor, asset, loading, updateRailActivePlate, tocShown])

  useLayoutEffect(() => {
    if (loading || !asset) return
    const panel = railPanelRef.current
    const rail = railNavRef.current
    if (!panel) return

    const syncGeometry = (): void => updateRailActivePlate(false)
    const observer = new ResizeObserver(syncGeometry)
    observer.observe(panel)
    if (rail) observer.observe(rail)

    window.addEventListener('resize', syncGeometry)
    panel.addEventListener('scroll', syncGeometry, { passive: true })

    return (): void => {
      observer.disconnect()
      window.removeEventListener('resize', syncGeometry)
      panel.removeEventListener('scroll', syncGeometry)
    }
  }, [asset, dockedLecture, loading, railParts, updateRailActivePlate, tocShown])

  useLayoutEffect(() => {
    const rail = railNavRef.current
    if (!rail) return

    // 同一个值不再设一遍：开讲评时目录的宽在变，这里会连着叫，设一样的值 React 也可能把整页多画一次。
    let centered: boolean | null = null
    const syncRailVerticalCenter = (): void => {
      const next = rail.scrollHeight <= window.innerHeight - 48
      if (next === centered) return
      centered = next
      setRailVerticallyCentered(next)
    }

    syncRailVerticalCenter()
    const observer = new ResizeObserver(syncRailVerticalCenter)
    observer.observe(rail)
    window.addEventListener('resize', syncRailVerticalCenter)

    return (): void => {
      observer.disconnect()
      window.removeEventListener('resize', syncRailVerticalCenter)
    }
  }, [asset, dockedLecture, railParts])

  return { railNavRef, railPanelRef, railVerticallyCentered, railActivePlate }
}
