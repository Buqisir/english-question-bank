/**
 * 频次徽章（獭獭词典第 2、3 期提议，待 Owner 敲定后才算定稿）。
 *
 * 「真题 8 · 模拟 157」加一排近几年真题次数的小竖条。词条卡、词条页、本卷词汇表、词频看板共用。
 * 只是告诉老师一件事，按「提议是轻的」做：次要灰字、12px，没有边和底；竖条用墨色的淡档，当年没出现留一条底线。
 * 读屏念一整句：「真题 8 次，模拟 157 次；近 7 年真题：2025 年 2 次，……」。
 */
import './frequencyBadge.css'

export type FrequencyBadgeProps = {
  gaokao: number
  mock: number
  /** 真题按年份的次数；不给就不画竖条。 */
  byYear?: Record<string, number> | null
  /** 画最近几年，默认 7。 */
  years?: number
  /** 竖条截止的年份，默认取 byYear 里最大的年份。 */
  lastYear?: number
  className?: string
}

export function FrequencyBadge({ gaokao, mock, byYear, years = 7, lastYear, className }: FrequencyBadgeProps) {
  const known = byYear ? Object.keys(byYear).map(Number).filter(Number.isFinite) : []
  const end = lastYear ?? (known.length ? Math.max(...known) : null)
  const span = byYear && end ? Array.from({ length: years }, (_, i) => end - years + 1 + i) : []
  const peak = Math.max(1, ...span.map(year => byYear?.[year] ?? 0))
  const spoken = `真题 ${gaokao} 次，模拟 ${mock} 次${span.length
    ? `；近 ${years} 年真题：${span.map(year => `${year} 年 ${byYear?.[year] ?? 0} 次`).join('，')}` : ''}`
  return (
    <span className={className ? `eqb-frequency ${className}` : 'eqb-frequency'} role="img" aria-label={spoken} title={spoken}>
      <span className="eqb-frequency-count"><b>{gaokao}</b> 真题</span>
      <span className="eqb-frequency-dot" aria-hidden>·</span>
      <span className="eqb-frequency-count"><b>{mock}</b> 模拟</span>
      {span.length > 0 && (
        <span className="eqb-frequency-bars" aria-hidden>
          {span.map(year => {
            const n = byYear?.[year] ?? 0
            return <span key={year} data-empty={n === 0 ? '' : undefined}
              style={{ height: `${n === 0 ? 1 : 3 + Math.round((n / peak) * 9)}px` }} />
          })}
        </span>
      )}
    </span>
  )
}
