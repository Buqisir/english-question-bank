/**
 * 频次条（Owner 2026-12-10 定，獭獭词典第一档「真题词频看板」；点词线程的频次徽章 FrequencyBadge 也用它）。
 *
 * 一排细竖条，一年一根，高低是这一年在真题里出现的次数，看「这个词是不是年年考、最近是升是降」。
 * 借鉴 Voyant Tools「Corpus Terms」表里每行一条走势小图（trend 列），但压成几根竖条：老师只要看出趋势，
 * 不需要坐标轴；具体数字放在读屏名字和悬停提示里。
 * - 有次数的年用石板墨（--eqb-color-action），没出现的年画一道 2px 的底线占位，年份不缺位，空年也看得出来。
 * - 每一排按自己这一页的最大值算高（max 由调用方给：看板一页共用一个 max，行和行之间才比得了）。
 * - 不可点，不加动画；读屏念「2022 年 3 次，2023 年 0 次……」。外层已经念整句时（点词线程的频次徽章：数字 + 竖条）
 *   传 decorative，竖条对读屏隐身。
 * - 三档：xs 高 12（跟 12px 字同一行，词条卡和词条页标题下配数字用）、sm 高 20（看板每行）、md 高 32（词条页「真题里的分量」）。
 */
import './frequencyBars.css'

export type FrequencyBarsProps = {
  /** 从早到晚的年份。 */
  years: number[]
  values: Record<string, number>
  /** 满格对应的次数；不给就取这一排自己的最大值。 */
  max?: number
  /** 读屏名字前缀，如「近五年真题」。 */
  label: string
  size?: 'xs' | 'sm' | 'md'
  /** 外层组合已经把次数念给读屏了：竖条只给眼睛看。 */
  decorative?: boolean
  className?: string
}

export function FrequencyBars({ years, values, max, label, size = 'sm', decorative = false, className }: FrequencyBarsProps) {
  const top = Math.max(1, max ?? Math.max(0, ...years.map(year => values[year] ?? 0)))
  const description = `${label}：${years.map(year => `${year} 年 ${values[year] ?? 0} 次`).join('，')}`
  return (
    <span className={className ? `eqb-frequency-bars ${className}` : 'eqb-frequency-bars'} data-size={size}
      {...(decorative ? { 'aria-hidden': true } : { role: 'img', 'aria-label': description, title: description })}>
      {years.map(year => {
        const value = values[year] ?? 0
        return <span key={year} className="eqb-frequency-bar" data-empty={value ? undefined : ''}
          style={value ? { blockSize: `${Math.max(12, Math.round((value / top) * 100))}%` } : undefined} />
      })}
    </span>
  )
}
