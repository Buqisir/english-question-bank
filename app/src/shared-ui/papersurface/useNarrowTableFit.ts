import { useLayoutEffect, useRef, type RefObject } from 'react'

/**
 * A table whose words, kept whole, are wider than a narrow column first gets smaller type,
 * tighter cells and pictures that may shrink ("compact"); only when that is not enough may its words break ("break"), so the
 * page never grows sideways. The rules are in PaperSurface.css. At A4 width a table always fits
 * its column and nothing is set (BUB-696).
 */
export function useNarrowTableFit(): RefObject<HTMLTableElement | null> {
  const ref = useRef<HTMLTableElement>(null)
  useLayoutEffect(() => {
    const table = ref.current
    const column = table?.parentElement
    if (!table || !column) return
    const fit = () => {
      delete table.dataset.narrowFit
      const { paddingLeft, paddingRight } = getComputedStyle(column)
      const room = column.clientWidth - parseFloat(paddingLeft) - parseFloat(paddingRight)
      for (const step of ['compact', 'break']) {
        if (table.offsetWidth <= Math.ceil(room)) return
        table.dataset.narrowFit = step
      }
    }
    fit()
    // The column changes with the window, the table with fonts and pictures arriving. fit() ends on
    // the same size it started from when nothing changed, so it does not set itself off again.
    const observer = new ResizeObserver(fit)
    observer.observe(column)
    observer.observe(table)
    return () => observer.disconnect()
  }, [])
  return ref
}
