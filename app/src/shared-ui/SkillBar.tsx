/**
 * 技能条（个人空间方案二期 N4；Owner 2026-12-10 同意新建这个共享组件。方案「六条版面规矩」第 5 条）。
 *
 * 一行 = 标签 + 条 + 「做对 N / 做过 M」文字 + 可选的下一步键。只讲掌握、只和自己比：不排名、不打分、不用红绿。
 *
 * 做法（调研：Primer ProgressBar、W3C APG meter、MDN meter、Khan Academy 掌握度、Lichess 谜题看板）：
 * - 文字兜底：数字永远写出来，条只是同一件事的图（Primer「Do not rely on color alone」「Default to pairing with text」）。
 * - 条只画给眼睛看（aria-hidden）：旁边的字已经说了同样的数，再挂 role="meter" 读屏会念两遍（Primer 无障碍页「Redundancy」）。
 *   读屏按行念：「细节事实，做对 12，做过 20」。
 * - 做过不满 minAttempts（默认 5）道不画条，只写「还没练够」：三道题对两道画成 67% 的条是噪声
 *   （Lichess：做得少的谜题评分「not yet fully settled」）。
 * - 颜色：填充用石板墨，底槽用桌色，同一个色的深浅；不用点睛色（DESIGN.md §2「不用点睛色的：…进度条」），也不用成功/危险色。
 *   系统高对比模式下底槽画边、填充用 CanvasText。
 * - 动效：条长不做动画（数是读出来的，不是演出来的），减少动效设置下也就无需处理。
 *
 * 版面：SkillBarList（<ul>）里放若干 SkillBar（<li>）。桌面一行四格，标签列宽一致，条的起点对齐；
 * 窄屏（≤ 520px）标签和数字一行、条占满第二行，下一步键跟在数字后面，用中号 Button（触屏点击区扩到 44）。
 */

import type { ReactNode } from 'react'
import './skillBar.css'

export type SkillBarProps = {
  /** 这条量的是什么，比如「细节事实」。 */
  label: string
  correct: number
  attempted: number
  /** 做过不满这个数不画条（默认 5）。 */
  minAttempts?: number
  /** 下一步，通常是一个中号（触屏扩到 44）带箭头的 ButtonLink / Button。 */
  action?: ReactNode
}

export function SkillBar({ label, correct, attempted, minAttempts = 5, action }: SkillBarProps) {
  const enough = attempted >= minAttempts && attempted > 0
  const ratio = enough ? Math.min(1, Math.max(0, correct / attempted)) : 0
  return (
    <li className="eqb-skill-bar" data-enough={enough ? 'true' : 'false'}>
      <span className="eqb-skill-bar-label">{label}</span>
      {enough ? (
        <span className="eqb-skill-bar-track" aria-hidden="true">
          <span className="eqb-skill-bar-fill" style={{ transform: `scaleX(${ratio})` }} />
        </span>
      ) : (
        <span className="eqb-skill-bar-short">还没练够</span>
      )}
      <span className="eqb-skill-bar-count">
        {enough ? (
          <>
            <span className="visually-hidden">，</span>做对 {correct}
            <span aria-hidden="true"> / </span>
            <span className="visually-hidden">，</span>做过 {attempted}
          </>
        ) : (
          <><span className="visually-hidden">，</span>做过 {attempted}</>
        )}
      </span>
      {action ? <span className="eqb-skill-bar-action">{action}</span> : null}
    </li>
  )
}

export type SkillBarListProps = {
  /** 读屏给这组条的名字，比如「听力按设问类型」。 */
  'aria-label'?: string
  'aria-labelledby'?: string
  className?: string
  children: ReactNode
}

export function SkillBarList({ className, children, ...named }: SkillBarListProps) {
  return (
    // 外面这层是容器查询的容器：容器自己不能按自己的宽度换版，列表要两列时得问它的父层。
    <div className="eqb-skill-bar-scope">
      <ul className={className ? `eqb-skill-bar-list ${className}` : 'eqb-skill-bar-list'} {...named}>
        {children}
      </ul>
    </div>
  )
}
