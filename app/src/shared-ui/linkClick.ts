import type { MouseEvent } from 'react'

/**
 * 站内的真链接（<a href>）：普通左键点在本页里切过去，不整页刷新；中键、⌘ / Ctrl / Shift / Alt 点（新标签、新窗口、下载）
 * 交给浏览器照 href 去（BUB-803）。onPlainClick 不传时普通点击什么也不做（已经在这一页）。
 */
export function inAppLinkClick(onPlainClick?: () => void) {
  return (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    event.preventDefault()
    onPlainClick?.()
  }
}
