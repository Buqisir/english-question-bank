/**
 * 频次条（Owner 2026-12-10 定，獭獭词典第一档「真题词频看板」；点词线程的频次徽章 FrequencyBadge 也用它）。
 *
 * 一排细竖条，一年一根，高低是这一年在真题里出现的次数，看「这个词是不是年年考、最近是升是降」。
 * 借鉴 Voyant Tools「Corpus Terms」表里每行一条走势小图（trend 列），但压成几根竖条：老师只要看出趋势，
 * 不需要坐标轴；具体数字放在读屏名字和悬停提示（共享 Tooltip）里。
 * - 有次数的年用石板墨（--eqb-color-action），没出现的年画一道 2px 的底线占位，年份不缺位，空年也看得出来。
 * - 每一排按自己这一页的最大值算高（max 由调用方给：看板一页共用一个 max，行和行之间才比得了）。
 * - 不可点，不加动画；读屏念「2022 年 3 次，2023 年 0 次……」。外层已经念整句时（点词线程的频次徽章：数字 + 竖条）
 *   传 decorative，竖条对读屏隐身。
 * - 三档：xs 高 12（跟 12px 字同一行，词条卡和词条页标题下配数字用）、sm 高 20（看板每行）、md 高 32（词条页「真题里的分量」）。
 */
import { useEffect, useRef, useState } from 'react'
import { Tooltip } from './Tooltip'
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
  /** 外层组合已经把次数念给读屏了：竖条只给眼睛看（悬停提示照样有）。 */
  decorative?: boolean
  className?: string
}

/**
 * 悬停（Owner 2026-12-10：「留悬停的时候显示一下」）：鼠标停 400ms、键盘聚焦立刻，出共享 Tooltip，
 * 里面一年一格「年份 / 次数」，和竖条同序；手机点一下竖条出、再点或点别处收。
 * 借鉴 GitHub 贡献图（每格悬停给「几次 · 哪天」）和 npm 包页周下载小图（悬停给数），
 * 但竖条只有 3–10px 宽，逐根悬停点不准，所以整排一个提示、把七年都列出来。
 */
export function FrequencyBars({ years, values, max, label, size = 'sm', decorative = false, className }: FrequencyBarsProps) {
  const top = Math.max(1, max ?? Math.max(0, ...years.map(year => values[year] ?? 0)))
  const description = `${label}：${years.map(year => `${year} 年 ${values[year] ?? 0} 次`).join('，')}`
  const [element, setElement] = useState<HTMLSpanElement | null>(null)
  const [pinned, setPinned] = useState(false)
  // 触屏的那一下：抬手后浏览器先发 pointerleave（Tooltip 会收），再发 click，所以在 click 里开关。
  const touchRef = useRef(false)
  // 手机点出来的提示：点别处、滚动就收。
  useEffect(() => {
    if (!pinned) return undefined
    const close = (event: Event) => {
      if (event.type === 'pointerdown' && element?.contains(event.target as Node)) return
      setPinned(false)
    }
    document.addEventListener('pointerdown', close, true)
    window.addEventListener('scroll', close, true)
    return () => {
      document.removeEventListener('pointerdown', close, true)
      window.removeEventListener('scroll', close, true)
    }
  }, [pinned, element])
  const tip = (
    <span className="eqb-frequency-tip">
      {years.map(year => (
        <span key={year} className="eqb-frequency-tip-year" data-empty={values[year] ? undefined : ''}>
          <span>{year}</span><b>{values[year] ?? 0}</b>
        </span>
      ))}
    </span>
  )
  return (
    <Tooltip content={tip} placement="top" className="eqb-frequency-tooltip" request={pinned ? 'focus' : null} anchorElement={element}>
      <span ref={setElement} className={className ? `eqb-frequency-bars ${className}` : 'eqb-frequency-bars'} data-size={size}
        tabIndex={decorative ? undefined : 0}
        onPointerDown={event => { touchRef.current = event.pointerType === 'touch' }}
        onClick={() => { if (touchRef.current) setPinned(open => !open) }}
        {...(decorative ? { 'aria-hidden': true } : { role: 'img', 'aria-label': description })}>
        {years.map(year => {
          const value = values[year] ?? 0
          return <span key={year} className="eqb-frequency-bar" data-empty={value ? undefined : ''}
            style={value ? { blockSize: `${Math.max(12, Math.round((value / top) * 100))}%` } : undefined} />
        })}
      </span>
    </Tooltip>
  )
}
