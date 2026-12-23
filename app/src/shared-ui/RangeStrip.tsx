/**
 * 真题区间条（词汇报告 BUB-634，Owner 2026-12-23 同意新建）。
 *
 * 一格 = 一个数 + 它在一段参照区间里的位置 + 区间两端。回答「这个数在同类里算多还是算少」，不打分、不排名。
 *
 * - 浅底是最低到最高，深一点的是中间八成（10%–90%），圆点是这一个。
 * - 出界分两档，不只靠颜色：略微是空心圈加灰字「略超 8」；明显是橙三角（指着出界的方向）加墨色粗字「超出 73 词」。
 *   判哪一档由调用处给（词汇报告在 server/paper-dictionary/vocabReference.mjs 定），这里只画。
 * - 语义色只落在三角这一笔上，不铺底、不做标签（DESIGN.md「色留量减」）。
 * - 图形全部 aria-hidden，读屏念一句完整的话：「原文词数 417 词，真题 267 到 344，超出 73 词」。
 */
import type { CSSProperties } from 'react'
import './rangeStrip.css'

export type RangeStripRange = { min: number; p10: number; p90: number; max: number }
export type RangeStripPlace = { side: 'in' } | { side: 'over' | 'under'; gap: number; clear: boolean }

export type RangeStripProps = {
  /** 这个数量的是什么，给读屏；看得见的标题由调用处放（表头、卡片标题）。 */
  label: string
  value: number
  /** 数后面的单位（「词」「%」），不写就没有。 */
  unit?: string
  /** 表头已经写了单位时，数后面不再写；读屏照念。 */
  hideUnit?: boolean
  /** 超出的那截用什么单位；占比写「个百分点」，不写就同 unit。 */
  gapUnit?: string
  digits?: number
  /** 参照的是什么，默认「真题」。 */
  basis?: string
  range?: RangeStripRange | null
  place?: RangeStripPlace | null
  /** md 放在行里（默认）；lg 放在顶上那排大数字。 */
  size?: 'md' | 'lg'
  className?: string
}

/** 区间占中间一半多，两头各留一截给出界的数；再远就停在边上。 */
function position(value: number, { min, max }: RangeStripRange): number {
  const span = max - min || 1
  return Math.min(1, Math.max(0, (value - min + span * 0.45) / (span * 1.9)))
}

export function RangeStrip({ label, value, unit = '', hideUnit = false, gapUnit = unit, digits = 0, basis = '真题', range, place, size = 'md', className }: RangeStripProps) {
  const say = (number: number) => number.toFixed(digits)
  const out = place && place.side !== 'in' ? place : null
  const spoken = [`${label} ${say(value)}${unit && (unit === '%' ? unit : ` ${unit}`)}`]
  if (range) spoken.push(`${basis} ${say(range.min)} 到 ${say(range.max)}`)
  if (out) spoken.push(`${out.clear ? '' : '略微'}${out.side === 'over' ? '超出' : '低于'} ${say(out.gap)} ${gapUnit}`)
  const tag = out && (out.clear
    ? `${out.side === 'over' ? '超出' : '低于'} ${say(out.gap)}${gapUnit && ` ${gapUnit}`}`
    : `${out.side === 'over' ? '略超' : '略低'} ${say(out.gap)}`)
  return (
    <span className={`eqb-range${className ? ` ${className}` : ''}`} data-size={size}>
      <span className="visually-hidden">{spoken.join('，')}</span>
      <span className="eqb-range-head" aria-hidden="true">
        <span className="eqb-range-value">{say(value)}{unit && !hideUnit && <small data-tight={unit === '%' ? '' : undefined}>{unit}</small>}</span>
        {tag && <span className="eqb-range-tag" data-clear={out?.clear ? '' : undefined}>{tag}</span>}
      </span>
      {range && <>
        <span className="eqb-range-track" aria-hidden="true" style={{
          '--range-min': position(range.min, range), '--range-max': position(range.max, range),
          '--range-p10': position(range.p10, range), '--range-p90': position(range.p90, range), '--range-at': position(value, range),
        } as CSSProperties}>
          <span className="eqb-range-all" /><span className="eqb-range-most" />
          <span className="eqb-range-mark" data-side={place?.side ?? 'in'} data-clear={out?.clear ? '' : undefined} />
        </span>
        <span className="eqb-range-ends" aria-hidden="true">{size === 'lg' && `${basis} `}{say(range.min)}–{say(range.max)}{size === 'lg' && unit && (unit === '%' ? unit : ` ${unit}`)}</span>
      </>}
    </span>
  )
}

/** 图例：和条用同一套记号。 */
export function RangeStripLegend({ basis = '真题' }: { basis?: string }) {
  return (
    <ul className="eqb-range-legend">
      <li><i className="eqb-range-swatch" data-part="all" aria-hidden="true" />{basis}最低到最高</li>
      <li><i className="eqb-range-swatch" data-part="most" aria-hidden="true" />多数{basis}</li>
      <li><i className="eqb-range-mark" data-side="in" aria-hidden="true" />这一篇</li>
      <li><i className="eqb-range-mark" data-side="over" aria-hidden="true" />略微出界</li>
      <li><i className="eqb-range-mark" data-side="over" data-clear="" aria-hidden="true" />明显出界</li>
    </ul>
  )
}
