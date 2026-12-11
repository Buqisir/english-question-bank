// 侧栏（SidePanel.tsx）钉住还是抽屉：按视口宽度。页面排版要知道这一列占不占位置，所以单独导出。
import { useEffect, useState } from 'react'

export function useWide(minWidth: number) {
  const query = `(min-width: ${minWidth}px)`
  const [wide, setWide] = useState(() => typeof window === 'undefined' || !window.matchMedia || window.matchMedia(query).matches)
  useEffect(() => {
    if (!window.matchMedia) return
    const list = window.matchMedia(query)
    const update = () => setWide(list.matches)
    update()
    list.addEventListener('change', update)
    return () => list.removeEventListener('change', update)
  }, [query])
  return wide
}

/** 侧栏现在是钉住（dock）还是抽屉（overlay）：页面排版要知道这一列占不占位置。 */
export function useSidePanelDocked(dockFrom = 1100) {
  return useWide(dockFrom)
}

