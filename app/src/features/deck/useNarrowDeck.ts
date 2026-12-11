import { useSyncExternalStore } from 'react'

/** 宽度 ≤ 900px：只读预览，不加载编辑器代码块（规格第 7 节）。 */
export const DECK_NARROW_QUERY = '(max-width: 900px)'

function subscribe(onChange: () => void) {
  const query = window.matchMedia(DECK_NARROW_QUERY)
  query.addEventListener('change', onChange)
  return () => query.removeEventListener('change', onChange)
}

export function useNarrowDeck() {
  return useSyncExternalStore(subscribe, () => window.matchMedia(DECK_NARROW_QUERY).matches, () => false)
}
