/**
 * 獭獭指黑板（OtterBoard）：一块地方空着、等人选一样东西看时，小獭獭站在左边拿教鞭，指着右边的黑板；
 * 黑板上的键是真的键。Owner 2026-12-28 定的样子（BUB-739），用在整卷页空着的讲评栏，BRAND.md 第 138 条。
 *
 * - 黑板从上到下：title；main 主键（看整组）；items 每样一个键。不多于 5 个时一行一个，写 label 和 note；
 *   再多换成一行 5 个的小格，只写 short（读屏名都是「label：note」）。
 * - 不给 main 就只写一句 say（比如「还没做好」），一个键也没有。
 * - activeId：别处正停在哪一样上，教鞭转过去，那个键亮起来；没有就指着主键。
 * - 黑板的高定死，换一组内容时不跳。下面一句 caption 说还能怎么做，獭獭不用第一人称说话。
 *
 * 图由 scripts/brand/scenes.mjs 从 body-card 合成，是装饰，读屏不念。教鞭夹在黑板和獭獭中间：前头压在黑板上，后头藏在身子后面。
 * 动效：进场时教鞭抬起来点到主键，只演一次；之后只有转向。减少动态效果时直接到位。
 */

import { useLayoutEffect, useRef, type CSSProperties } from 'react'
import otterSvg from './otterBoard/otter.svg?raw'
import { Button } from './Button.tsx'
import './otterBoard.css'

export type OtterBoardItem = { id: string; label: string; short: string; note: string; onOpen: () => void }

export type OtterBoardProps = {
  title: string
  main?: { text: string; label: string; onOpen: () => void }
  /** 没有 main 时黑板上写的一句。 */
  say?: string
  items?: readonly OtterBoardItem[]
  activeId?: string | null
  caption: string
  className?: string
}

/** 一行一个最多放几个，再多用小格。 */
const MAX_ROWS = 5
/** 举着的那只爪在獭獭画布上的位置（占宽、高的几成）。 */
const GRIP = { x: 0.815, y: 0.275 }
/** 教鞭在爪子后面露多长：斜着往上指时后头贴着胳膊，可以长一点；放平、朝下时会伸到下巴底下，只留一点点。 */
const TAIL = { steep: 14, flat: 4 }
const STEEP = -0.6
/** 品牌定稿 SVG 原样内联。对象要是同一个：每次新建一个，整卷页每重画一次，React 就把整张图拆了重装一遍。 */
const OTTER = { __html: otterSvg }

export function OtterBoard({ title, main, say, items = [], activeId, caption, className }: OtterBoardProps) {
  const stage = useRef<HTMLDivElement>(null)
  const lit = main && items.some((item) => item.id === activeId) ? activeId : null
  const rows = items.length <= MAX_ROWS

  // 教鞭从爪子指到目标：量出角度和伸出的长度，只写成变量，转动交给 CSS。
  // 只在 ResizeObserver 里量：它一挂上就会叫一次，正好在排完版、画出来之前；在这里直接量会逼整卷多排一次版。
  useLayoutEffect(() => {
    const node = stage.current
    if (!node) return
    const aim = () => {
      const otter = node.querySelector<HTMLElement>('.eqb-otter-board-otter')
      const target = node.querySelector<HTMLElement>('[data-lit]') ?? node.querySelector<HTMLElement>('.eqb-otter-board-main, .eqb-otter-board-say')
      const face = node.querySelector<HTMLElement>('.eqb-otter-board-face')
      if (!otter || !target || !face || !node.offsetWidth) return
      const box = node.getBoundingClientRect()
      // 讲评栏停靠时整栏 zoom：量到的是放大后的像素，先除回去。
      const zoom = box.width / node.offsetWidth
      const at = (rect: DOMRect) => ({ left: (rect.left - box.left) / zoom, top: (rect.top - box.top) / zoom, width: rect.width / zoom, height: rect.height / zoom })
      const body = at(otter.getBoundingClientRect())
      const goal = at(target.getBoundingClientRect())
      const board = at(face.getBoundingClientRect())
      const x = body.left + body.width * GRIP.x
      const y = body.top + body.height * GRIP.y
      const isMain = target.classList.contains('eqb-otter-board-main')
      // 主键点在左下角；小题只点到那一行的左边，不盖住字。
      const dx = (isMain ? goal.left + 6 : board.left + 9) - x
      const dy = (isMain ? goal.top + goal.height - 5 : goal.top + goal.height / 2) - y
      const reach = Math.hypot(dx, dy)
      const turn = Math.atan2(dy, dx)
      node.style.setProperty('--otter-board-x', `${x}px`)
      node.style.setProperty('--otter-board-y', `${y}px`)
      node.style.setProperty('--otter-board-turn', `${turn}rad`)
      node.style.setProperty('--otter-board-tail', String(turn < STEEP ? TAIL.steep : TAIL.flat))
      node.style.setProperty('--otter-board-reach', String(reach))
    }
    const observer = new ResizeObserver(aim)
    observer.observe(node)
    return () => observer.disconnect()
  }, [title, lit, main?.text, say, items.length])

  return (
    <div className={className ? `eqb-otter-board ${className}` : 'eqb-otter-board'}>
      <div className="eqb-otter-board-stage" ref={stage}>
        <div className="eqb-otter-board-face" data-still={main ? undefined : ''}>
          <b className="eqb-otter-board-title" key={title}>{title}</b>
          {main ? (
            <>
              <Button tone="primary" size="md" className="eqb-otter-board-main" aria-label={main.label} onClick={main.onOpen}>{main.text}</Button>
              {items.length > 0 && (
                <div className={rows ? 'eqb-otter-board-rows' : 'eqb-otter-board-cells'}
                  style={rows ? undefined : { '--otter-board-lines': Math.ceil(items.length / 5) } as CSSProperties}>
                  {items.map((item) => (
                    <button key={item.id} type="button" className="eqb-otter-board-item" data-lit={item.id === lit ? '' : undefined}
                      aria-label={`${item.label}：${item.note}`} onClick={item.onOpen}>
                      {rows ? <><span>{item.label}</span><span className="eqb-otter-board-note">{item.note}</span></> : item.short}
                    </button>
                  ))}
                </div>
              )}
            </>
          ) : <p className="eqb-otter-board-say">{say}</p>}
        </div>
        <span className="eqb-otter-board-pointer" aria-hidden="true" />
        <span className="eqb-otter-board-tip" aria-hidden="true" />
        <span className="eqb-otter-board-otter" aria-hidden="true" dangerouslySetInnerHTML={OTTER} />
      </div>
      <p className="eqb-otter-board-caption">{caption}</p>
    </div>
  )
}
