/**
 * 一份一点（词汇报告的超纲词，BUB-634）：参照的每一份画一个点，一样多的往上摞，这一份用区间条的记号标出来。
 *
 * 和区间条（RangeStrip）分工：分布均匀、看「在不在区间里」用区间条；有一两份特别多、两端说明不了问题时用这个，每一份都看得见。
 * - 横轴从 0 起、等距，不截断：多出多少倍就画多远。
 * - 比哪一份都多时记号换成橙三角，和区间条的「明显出界」同一个。
 * - 图形全部 aria-hidden，数和结论由调用处写成字。
 */
import type { CSSProperties } from 'react'
import './rangeStrip.css'
import './peerDots.css'

export type PeerDotsProps = {
  value: number
  /** 参照的每一份各是多少，次序不限。 */
  values: readonly number[]
  /** 点是什么，比如「24 份真题，一份一点」。 */
  caption: string
  /** 记号是什么，比如「这份卷 99 个」。 */
  mark: string
}

export function PeerDots({ value, values, caption, mark }: PeerDotsProps) {
  const most = Math.max(...values)
  const over = value > most
  const end = Math.max(value, most * 1.25, 1)
  const place = (at: number) => ({ '--peer-at': at / end }) as CSSProperties
  const stacked = new Map<number, number>()
  const dots = [...values].sort((a, b) => a - b).map(at => {
    const level = stacked.get(at) ?? 0
    stacked.set(at, level + 1)
    return { at, level }
  })
  return (
    <span className="eqb-peers" aria-hidden="true">
      <span className="eqb-peers-plot" style={{ '--peer-rows': Math.max(...stacked.values()) } as CSSProperties}>
        {dots.map(({ at, level }) => <i key={`${at}-${level}`} className="eqb-peers-dot" style={{ ...place(at), '--peer-level': level } as CSSProperties} />)}
        <i className="eqb-range-mark" data-side={over ? 'over' : 'in'} data-clear={over ? '' : undefined} style={place(value)} />
      </span>
      <span className="eqb-peers-legend">
        <span><i className="eqb-peers-dot" />{caption}</span>
        <span><i className="eqb-range-mark" data-side={over ? 'over' : 'in'} data-clear={over ? '' : undefined} />{mark}</span>
      </span>
    </span>
  )
}
