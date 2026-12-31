/**
 * 「第一次用到」提示（H5，docs/cuts/ui-hint-layers/spec.md 第 2 节；DESIGN.md §5「Hints 说明文字分层」）。
 *
 * - 只在功能真的用到时（when 为真）、这一条没看过、且轮到它时出现；同一时刻全站只一条。
 * - 默认贴着 anchorRef 出一个非模态小卡（variant="inline" 时就地占一块，给小浮层用），带「知道了」。点「知道了」、点外面、按 Esc 都算看过，以后不再出。
 * - 不抢焦点、不锁页面；正文用 role=status 播报一次。
 * - 文字从 firstUseTips.ts 取；同一处另放一个 InfoButton 用同一段文字，关掉后还能点 ⓘ 重看。
 * - 首页不用它（首页是「归来」，BRAND.md §1.1）。
 */

import { useEffect, type RefObject } from 'react'
import type { Placement } from '@floating-ui/react-dom'
import { Button } from './Button.tsx'
import { Popover } from './Popover.tsx'
import { FIRST_USE_TIPS, type FirstUseTipId } from './firstUseTips.ts'
import { useSeenTips } from './useSeenTips.ts'
import './infoButton.css'

export type FirstUseTipProps = {
  id: FirstUseTipId
  anchorRef: RefObject<HTMLElement | null>
  /** 功能真的用到了（比如第一次出了译文）才为真。 */
  when: boolean
  placement?: Placement
  /** inline：不浮起来，就地占一块（小浮层里用，比如选文翻译卡，浮起来会盖住正文）。默认 floating。 */
  variant?: 'floating' | 'inline'
}

export function FirstUseTip({ id, anchorRef, when, placement = 'bottom-start', variant = 'floating' }: FirstUseTipProps) {
  const tips = useSeenTips()
  const { request, release } = tips
  useEffect(() => {
    if (!when) return undefined
    request(id)
    return () => release(id)
  }, [when, id, request, release])

  const entry = FIRST_USE_TIPS[id]
  // 手机宽度下左右没地方，一律放到下面（Popover 只在同一轴上翻面，放右边会出屏）。
  const narrow = typeof window !== 'undefined' && window.matchMedia('(max-width: 640px)').matches
  const side: Placement = narrow ? 'bottom-start' : placement
  if (variant === 'inline') {
    if (!(when && tips.isShowing(id))) return null
    return (
      <div className="eqb-first-use-tip-inline">
        <div role="status">
          <p className="eqb-info-popover-title">{entry.title}</p>
          <p className="eqb-info-popover-body">{entry.body}</p>
        </div>
        <div className="eqb-first-use-tip-actions">
          <Button tone="strong" size="sm" onClick={() => tips.markSeen(id)}>知道了</Button>
        </div>
      </div>
    )
  }
  const open = when && tips.isShowing(id) && Boolean(anchorRef.current)
  return (
    <Popover
      open={open}
      onClose={() => tips.markSeen(id)}
      anchorRef={anchorRef}
      label={entry.title}
      placement={side}
      takeFocus={false}
      className="eqb-info-popover eqb-first-use-tip"
    >
      <div role="status">
        <p className="eqb-info-popover-title">{entry.title}</p>
        <p className="eqb-info-popover-body">{entry.body}</p>
      </div>
      <div className="eqb-first-use-tip-actions">
        <Button tone="strong" size="sm" onClick={() => tips.markSeen(id)}>知道了</Button>
      </div>
    </Popover>
  )
}

/** 同一段文字的 ⓘ 正文（提示关掉以后从这里重看）。 */
export function firstUseTipBody(id: FirstUseTipId) {
  return FIRST_USE_TIPS[id].body
}
