import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'

const PHONE = '(max-width: 700px)'
const KEY = 'eqbListeningLayer'

/** 手机宽（和 listeningNotebook.css 的窄屏断点一致）。 */
export function usePhone() {
  return useSyncExternalStore(
    notify => {
      const query = window.matchMedia(PHONE)
      query.addEventListener('change', notify)
      return () => query.removeEventListener('change', notify)
    },
    () => window.matchMedia(PHONE).matches,
    () => false,
  )
}

/**
 * 同一个地址里往里走一层（题本首页 → 做题，听力首页 → 找题）：推一条历史，
 * 手机的返回手势和页面上的「退出」走同一条路，不会一下退出整页。onLeft：退出这一层以后叫一次。
 */
export function useHistoryLayer(name: string, onLeft?: () => void) {
  const [open, setOpen] = useState(() => window.history.state?.[KEY] === name)
  const left = useRef(onLeft)
  useLayoutEffect(() => { left.current = onLeft })
  useEffect(() => {
    const sync = (event: PopStateEvent) => {
      const inside = event.state?.[KEY] === name
      setOpen(inside)
      if (!inside) left.current?.()
    }
    window.addEventListener('popstate', sync)
    return () => window.removeEventListener('popstate', sync)
  }, [name])
  const enter = useCallback(() => {
    if (window.history.state?.[KEY] !== name) window.history.pushState({ ...window.history.state, [KEY]: name }, '')
    setOpen(true)
    window.scrollTo({ top: 0 })
  }, [name])
  const leave = useCallback(() => {
    if (window.history.state?.[KEY] === name) window.history.back()
    else setOpen(false)
  }, [name])
  return { open, enter, leave }
}
