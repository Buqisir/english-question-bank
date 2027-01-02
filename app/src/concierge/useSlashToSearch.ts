import { useEffect, type RefObject } from 'react'

/** 焦点在能打字的地方：这时 / 就是一个字。 */
function isTyping(target: EventTarget | null): boolean {
  return target instanceof HTMLElement
    && (target.isContentEditable || target.closest('input, textarea, select, [role="textbox"], [role="combobox"]') !== null)
}

/**
 * 首页和浏览页按 / 进搜索框，原来的字全选（BUB-803，GitHub、YouTube 的通行做法）。
 * 正在打字、输入法组字、按着修饰键、开着弹窗或菜单时不管。中文输入法下这个键可能给「、」，也认。
 */
export function useSlashToSearch(inputRef: RefObject<HTMLInputElement | null>): void {
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== '/' && event.key !== '、') return
      if (event.defaultPrevented || event.isComposing || event.repeat || event.ctrlKey || event.metaKey || event.altKey) return
      if (isTyping(event.target) || document.querySelector('dialog[open], [role="dialog"], [role="alertdialog"], [role="menu"]')) return
      const input = inputRef.current
      if (!input || input.disabled) return
      event.preventDefault()
      input.focus()
      input.select()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [inputRef])
}
