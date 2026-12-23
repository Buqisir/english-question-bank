/**
 * 出处行（獭獭词典第 2 期提议，待 Owner 敲定后才算定稿）。
 *
 * 一句原文 + 出处标签，关键词加粗。词条页「在卷子里」、生词本、本卷词汇表共用。
 * 两种摆法，同一份 DOM：
 * - 对齐（kwic，宽屏默认）：关键词排在同一条竖线上，左右各留一截上下文，一行一句，扫一眼就能比用法。
 *   语料检索的老做法（BlackLab Frontend 的 before / match / after）。点这一行展开成整句。
 * - 整句（sentence，窄屏一律用它）：整句换行显示，关键词加粗。
 * 出处标签是一个链接（正文色 + 向右小箭头，手机上没有悬停也看得出能点），点了回到卷子并标出这个词；href 为 null（卷子当前读者打不开，比如生产里还没有这份卷）时
 * 只出同样样式的文字，不做成链接（BUB-479）。
 */
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { missingQuotes } from '../../../shared/paper-dictionary/halfQuotes.mjs'
import { ChevronRight } from '../icons'
import { ButtonLink } from './Button'
import './sourceLine.css'

export type SourceLineProps = {
  /** 原句。 */
  text: string
  /** 关键词在原句里的区间，单位 code point；不给就不加粗。 */
  span?: [start: number, end: number] | null
  /** 整句摆法里要加粗的多段区间（可分开的短语，如 as many … as）；给了就代替 span 加粗。 */
  ranges?: [start: number, end: number][] | null
  /** 出处，比如「2024 新课标 II 卷 · 阅读 D」。 */
  label: ReactNode
  /** 回到卷子的地址；null = 打不开，出处只给文字。 */
  href: string | null
  /** 出处前面的小标记，比如「真题」。 */
  tag?: ReactNode
  layout?: 'kwic' | 'sentence'
  lang?: string
  /** 出处后面的操作或小字，比如「本篇 3 处」、加入草稿卷键。 */
  actions?: ReactNode
}

/**
 * 对齐摆法左边那截：放不下时从前面按整词去掉，前面加「…」，不在词中间切开（规划线程 2026-12-10 截图里的「c entre」）。
 * 量的是真实宽度（字号、栏宽都会变），栏宽变了重新量。
 */
function FitBefore({ text, active }: { text: string; active: boolean }) {
  const outerRef = useRef<HTMLSpanElement | null>(null)
  const innerRef = useRef<HTMLSpanElement | null>(null)
  useLayoutEffect(() => {
    const outer = outerRef.current
    const inner = innerRef.current
    if (!outer || !inner) return undefined
    const fit = () => {
      inner.textContent = text
      // 窄栏里容器查询把这截改成行内（整句换行），行内元素量出来宽 0，不能拿来裁。
      if (!active || getComputedStyle(outer).display === 'inline' || inner.offsetWidth <= outer.clientWidth) return
      // 词的起点（空白之后）。二分找能放下的最靠前的一个。
      const starts: number[] = []
      for (let i = 1; i < text.length; i += 1) if (/\s/.test(text[i - 1]) && !/\s/.test(text[i])) starts.push(i)
      let lo = 0
      let hi = starts.length - 1
      let best = starts.length ? starts[starts.length - 1] : text.length
      while (lo <= hi) {
        const mid = (lo + hi) >> 1
        inner.textContent = `…${text.slice(starts[mid])}`
        if (inner.offsetWidth <= outer.clientWidth) { best = starts[mid]; hi = mid - 1 } else lo = mid + 1
      }
      inner.textContent = best < text.length ? `…${text.slice(best)}` : '…'
    }
    fit()
    const observer = new ResizeObserver(fit)
    observer.observe(outer)
    return () => observer.disconnect()
  }, [text, active])
  return <span ref={outerRef} className="eqb-source-line-before"><span ref={innerRef} /></span>
}

export function SourceLine({ text, span, ranges, label, href, tag, layout = 'kwic', lang = 'en', actions }: SourceLineProps) {
  const [open, setOpen] = useState(false)
  const points = [...text]
  const [from, to] = span ?? [0, 0]
  // 从引语中间切出来的句子只剩半边引号：缺的那半只在这里画，不进 text，区间也不用挪（BUB-572）。
  const quotes = missingQuotes(text)
  const before = quotes.before + points.slice(0, from).join('')
  const match = points.slice(from, to).join('')
  const after = points.slice(to).join('') + quotes.after
  const kwic = layout === 'kwic' && Boolean(match) && !open
  return (
    <div className="eqb-source-line" role="listitem" data-layout={kwic ? 'kwic' : 'sentence'}>
      <p className="eqb-source-line-text" lang={lang}
        {...(layout === 'kwic' && match ? {
          role: 'button', tabIndex: 0, 'aria-expanded': open,
          onClick: (event: React.MouseEvent<HTMLElement>) => {
            // 在句子里拖选文字时不展开收起（出处行里也能选词查词）。
            const selection = window.getSelection()
            if (selection && !selection.isCollapsed && event.currentTarget.contains(selection.anchorNode)) return
            setOpen(!open)
          },
          onKeyDown: (event: React.KeyboardEvent) => {
            if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); setOpen(!open) }
          },
        } : {})}>
        {!kwic && ranges && ranges.length > 1 ? ranges.map(([start, end], index) => (
          <span key={start}>{index === 0 && quotes.before}{points.slice(ranges[index - 1]?.[1] ?? 0, start).join('')}<strong>{points.slice(start, end).join('')}</strong>
            {index === ranges.length - 1 && points.slice(end).join('') + quotes.after}</span>
        )) : <>
          <FitBefore text={before} active={kwic} />
          {/* 对齐版式里前后两截各自成块，贴着关键词的空格会被吞掉：只在原文真有空格的一侧补留白，后面跟标点就不补。 */}
          {match && <strong data-gap-before={/\s$/u.test(before) || undefined} data-gap-after={/^\s/u.test(after) || undefined}>{match}</strong>}
          <span className="eqb-source-line-after">{after}</span>
        </>}
      </p>
      <span className="eqb-source-line-source">
        {tag}
        {href === null
          ? <span className="eqb-source-line-label" title={typeof label === 'string' ? label : undefined}>{label}</span>
          : <ButtonLink size="sm" href={href} title={typeof label === 'string' ? label : undefined}
            icon={<ChevronRight size={12} aria-hidden />}>{label}</ButtonLink>}
        {actions}
      </span>
    </div>
  )
}

/** 一组出处行。宽屏对齐摆法要靠它把每行的出处列拉成同宽，关键词才在同一条竖线上（CSS subgrid）。 */
export function SourceLineList({ children, label }: { children: ReactNode; label?: string }) {
  return <div className="eqb-source-lines" role="list" aria-label={label}>{children}</div>
}
