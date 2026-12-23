/**
 * 致谢时刻（ThanksMoment）：成员为大家做了一件事以后，獭獭递上一样东西、说一句谢谢。
 * 2026-12-10 Owner 同意新建（社区共建规划「致谢时刻」一节；T3「让成员报告题目问题」线程实现）。
 *
 * 什么时候出现（只这四处，都是一个人一周只有几次的事，属于 DESIGN.md「有用才动」的签名时刻档）：
 * - report：提交纠错以后；
 * - fixed：自己报告的问题被修好、在「今天」里点开那一行以后；
 * - rating：提交评价以后（T2）；
 * - shared：自己的题集第一次被人拿去用（二期）。
 *
 * 两种摆法，一个组件：
 * - float：浮在页面下方正中（和底部提示同一个位置，窄屏左右各留 16、加手机安全区），约 4 秒后自己退，不用点关闭；
 *   鼠标停在上面或焦点在里面时不退。纠错用这个。
 * - inline：嵌在调用处（比如评价的 DockedSheet 里），不自己退；演完叫 onPlayed，调用处在下面接着展开别的（评价分布）。
 *
 * 动效（规则照方案，规划线程 2026-12-10 验收要求）：
 * - 卡片走「出现 · 自己占一块的」淡入上浮；獭獭手里的东西从爪子后面升起一小段（约 700ms，ease-out），总共约 1 秒，只演一次；
 *   不循环、不回弹、不撒花、没有音效、没有连击计数。
 * - 当天同一类第一次演完整版；之后同一天再来只给静态的獭獭和一句话（thanksFullToday 记在本机）。
 * - 系统设了「减少动态效果」：只有静态画面和文字。
 *
 * 图形：照「甲」重画的半身（BRAND.md 第 133 条，scripts/brand/scenes.mjs 合成），正面看着你，两爪从两边捧住东西递过来（Owner 2026-12-22），手里拿的东西按贡献种类换（纠错扇贝、评价小花、题集海星），也可用 figure 指定。
 * 獭獭不小于 48px 高（BRAND.md 第 126 条），这里固定 72px。
 * 读屏：整句放进 role="status" 播报；图只是装饰（aria-hidden）。
 */

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import scallopSvg from './thanks/otter-scallop.svg?raw'
import flowerSvg from './thanks/otter-flower.svg?raw'
import starfishSvg from './thanks/otter-starfish.svg?raw'
import {
  THANKS_FLOAT_STAY_MS,
  THANKS_FIGURE_FOR_KIND,
  THANKS_KEPT_IN_COVE,
  THANKS_PLAY_MS,
  claimThanksFullToday,
  prefersReducedMotion,
  thanksLine,
  type ThanksFigure,
  type ThanksKind,
} from './thanksMoment'
import './thanksMoment.css'

const FIGURES: Record<ThanksFigure, string> = { scallop: scallopSvg, flower: flowerSvg, starfish: starfishSvg }

const EXIT_MS = 120

export type ThanksMomentProps = {
  kind: ThanksKind
  /** 换一次就重新演一次（同一页连着提交两次时用）。null / undefined = 不显示。 */
  token: string | number | null | undefined
  placement?: 'float' | 'inline'
  /** 说的话；不给就按 kind 轮换取一句。 */
  message?: string
  /** 第二行小字，比如「2024 全国甲卷第 23 题」。 */
  detail?: ReactNode
  /** 服务器这次真的递了一件纪念物（如纠错的扇贝）：在感谢语下面加一行「收进小海湾了」。没递就别给。 */
  keptInCove?: boolean
  /** 手里拿什么；不给就按 kind 取（THANKS_FIGURE_FOR_KIND）。 */
  figure?: ThanksFigure
  /** 强制演完整版 / 静态，不走「当天第一次」（截图、示例页用）。 */
  play?: 'full' | 'still'
  /** 演完（或静态时立刻）叫一次。 */
  onPlayed?: () => void
  /** float：退场后叫，调用处把 token 设回 null。 */
  onClose?: () => void
}

export function ThanksMoment(props: ThanksMomentProps) {
  if (props.token === null || props.token === undefined) return null
  // 每个 token 一张新卡：入场、演不演完整版都按这一次重新算。
  return <ThanksCard key={String(props.token)} {...props} token={props.token} />
}

function ThanksCard({
  kind, token, placement = 'float', message, detail, keptInCove = false, figure: figureProp, play, onPlayed, onClose,
}: ThanksMomentProps & { token: string | number }) {
  // 当天第一次才演完整版；减少动态效果时一律静态。只在这张卡出生时定一次。
  const [mode] = useState<'full' | 'still'>(() => play
    ?? (prefersReducedMotion() ? 'still' : claimThanksFullToday(kind) ? 'full' : 'still'))
  const [visible, setVisible] = useState(false)
  const [hold, setHold] = useState(false)
  const callbacks = useRef({ onPlayed, onClose })
  useLayoutEffect(() => {
    callbacks.current = { onPlayed, onClose }
  })
  const line = message ?? thanksLine(kind, token)
  const figure = figureProp ?? THANKS_FIGURE_FOR_KIND[kind]

  useEffect(() => {
    const frame = requestAnimationFrame(() => setVisible(true))
    const played = window.setTimeout(() => callbacks.current.onPlayed?.(), mode === 'full' ? THANKS_PLAY_MS : 0)
    return () => {
      cancelAnimationFrame(frame)
      window.clearTimeout(played)
    }
  }, [mode])

  // float：停一会儿自己退（鼠标停着或焦点在里面时不退），退场动画播完再叫 onClose。
  useEffect(() => {
    if (placement !== 'float' || hold) return undefined
    let gone = 0
    const leave = window.setTimeout(() => {
      setVisible(false)
      gone = window.setTimeout(() => callbacks.current.onClose?.(), EXIT_MS)
    }, THANKS_FLOAT_STAY_MS)
    return () => {
      window.clearTimeout(leave)
      window.clearTimeout(gone)
    }
  }, [placement, hold])

  const card = (
    <div
      className={`eqb-thanks eqb-thanks--${placement}`}
      data-play={mode}
      data-visible={visible ? 'true' : 'false'}
      data-kind={kind}
      data-figure={figure}
      role="status"
      onPointerEnter={() => setHold(true)}
      onPointerLeave={() => setHold(false)}
      onFocus={() => setHold(true)}
      onBlur={() => setHold(false)}
    >
      <span
        className="eqb-thanks-figure"
        aria-hidden="true"
        // 品牌定稿 SVG，原样内联才能单独动手里那样东西（#held）；和登录页獭獭同一做法。
        dangerouslySetInnerHTML={{ __html: FIGURES[figure] }}
      />
      <span className="eqb-thanks-text">
        <span className="eqb-thanks-line">{line}</span>
        {detail && <span className="eqb-thanks-detail">{detail}</span>}
        {keptInCove && <span className="eqb-thanks-detail eqb-thanks-kept">{THANKS_KEPT_IN_COVE}</span>}
      </span>
    </div>
  )

  if (placement === 'inline') return card
  return createPortal(<div className="eqb-thanks-region">{card}</div>, document.body)
}
