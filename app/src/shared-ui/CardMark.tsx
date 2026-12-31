/**
 * 小卡标记（CardMark，阅读小卡 BUB-647；Owner 2026-12-23 同意新建）：正文里紧跟在一个词组后面的小图标，点开是一张小卡。
 *
 * 它住在卷面正文里，所以规矩比普通按钮多：
 * - 里面没有任何文字节点，读屏名走 aria-label：卷面的 textContent 一个字不变，查词、标色、讲评高亮的位置都不受影响。
 * - display: inline，图标绝对定位在右内边距里：不会掉到行首，也不把后面的标点挤到下一行（inline-block 会）。
 * - 平时是线条，这张卡开着时换成实心（NoteCard 的 fill），一眼看得出开的是哪张。
 * - 大小跟着正文字号（em），投屏和缩放不用另写；选不中、复制不带；打印不出。
 * - 点它只开卡：指针、单击、双击都不往外冒，不触发点题、选题组。
 *
 * 默认是阅读小卡的图标；句尾的长难句标记（BUB-723）换成荧光笔，规矩一样。
 *
 * 卷面由 PaperSurface 渲染，这里不改它：页面用 createCardMarkHost() 建一个空壳插进正文，再把 <CardMark host> 挂上去。
 */

import { useEffect, useRef, type ComponentType } from 'react'
import { createPortal } from 'react-dom'
import { NoteCard, type EqbIconProps } from '../icons'
import './cardMark.css'

export type CardMarkProps = {
  host: HTMLElement
  /** 读屏名：类别 + 词组。 */
  label: string
  open: boolean
  icon?: ComponentType<EqbIconProps>
  /** keyboard：键盘打开的卡不带动效。 */
  onToggle: (input: { keyboard: boolean }) => void
}

const SWALLOWED = ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'dblclick', 'keyup'] as const

export function CardMark({ host, label, open, icon: Icon = NoteCard, onToggle }: CardMarkProps) {
  const toggleRef = useRef(onToggle)
  useEffect(() => { toggleRef.current = onToggle })

  useEffect(() => { host.setAttribute('aria-label', label) }, [host, label])
  useEffect(() => { host.setAttribute('aria-expanded', String(open)) }, [host, open])

  // 原生监听：外壳不是 React 渲染的，React 的合成事件也拦不住卷面上那些监听。
  useEffect(() => {
    const swallow = (event: Event) => event.stopPropagation()
    const onClick = (event: MouseEvent) => {
      event.stopPropagation()
      toggleRef.current({ keyboard: false })
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Enter' && event.key !== ' ') return
      event.preventDefault()
      event.stopPropagation()
      if (!event.repeat) toggleRef.current({ keyboard: true })
    }
    for (const type of SWALLOWED) host.addEventListener(type, swallow)
    host.addEventListener('click', onClick)
    host.addEventListener('keydown', onKeyDown)
    return () => {
      for (const type of SWALLOWED) host.removeEventListener(type, swallow)
      host.removeEventListener('click', onClick)
      host.removeEventListener('keydown', onKeyDown)
    }
  }, [host])

  return createPortal(<Icon size={14} variant={open ? 'fill' : 'line'} aria-hidden />, host)
}
