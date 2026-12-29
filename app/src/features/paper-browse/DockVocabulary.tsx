/**
 * 跟随卡片的「词汇显色」（BUB-739，Owner 2026-12-28）：开关，和打开后往下展开的两选一、几个数。
 * 只在 ≥1440 的竖排卡片上用；窄窗口和手机在「⋯」里勾（dockVocab.ts）。画在卷面上的颜色见 selection/focusWord.ts。
 */
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { Palette } from '../../icons'
import { Button } from '../../shared-ui/Button.tsx'
import { SegmentedField } from '../../shared-ui/OptionField.tsx'
import { OffWordsInfo } from '../shared/OffWordsInfo.tsx'
import type { DockVocabCounts } from './dockVocab.ts'
import type { VocabLit } from './selection/vocabMarks.ts'
import './dockVocabulary.css'

/** 离窗口上下边至少留这么多。 */
const EDGE = 16

/**
 * 卡片按没展开时的高度居中（--dock-top），展开只往下长，键不动；窗口矮、展开会碰到底边时整张往上让（--dock-lift）。
 */
export function DockPlace() {
  const ref = useRef<HTMLSpanElement>(null)
  useLayoutEffect(() => {
    const dock = ref.current?.closest<HTMLElement>('.paper-browse-group-dock')
    if (!dock) return undefined
    const place = () => {
      const height = dock.getBoundingClientRect().height
      if (!height) return
      const fold = dock.querySelector<HTMLElement>('.paper-browse-dock-vocab-fold')
      const base = height - (fold?.getBoundingClientRect().height ?? 0)
      const open = fold?.hasAttribute('data-open') ? fold.firstElementChild!.scrollHeight : 0
      const top = Math.max(EDGE, Math.round(window.innerHeight * 0.54 - base / 2))
      const lift = Math.min(0, Math.max(EDGE - top, Math.floor(window.innerHeight - EDGE - base - open - top)))
      dock.style.setProperty('--dock-top', `${top}px`)
      dock.style.setProperty('--dock-lift', `${lift}px`)
    }
    place()
    const observer = new ResizeObserver(place)
    observer.observe(dock)
    window.addEventListener('resize', place)
    // 开合的那一下高度还没变，尺寸观察器要晚一拍才知道：跟着 data-open 立刻算，往上让和展开同时起步。
    const opened = new MutationObserver(place)
    opened.observe(dock, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-open'] })
    return () => {
      observer.disconnect()
      opened.disconnect()
      window.removeEventListener('resize', place)
      dock.style.removeProperty('--dock-top')
      dock.style.removeProperty('--dock-lift')
    }
  }, [])
  return <span ref={ref} hidden />
}

export function DockVocabulary({ counts, lit, kind, onLit }: {
  counts: DockVocabCounts
  lit: VocabLit | null
  /** 上次看的那一类；关着时也记着。 */
  kind: VocabLit
  onLit: (next: VocabLit | null) => void
}) {
  const on = lit !== null
  const foldId = useId()
  const foldRef = useRef<HTMLDivElement>(null)
  const [shown, setShown] = useState(on)
  const [gliding, setGliding] = useState(false)
  // 整卷上色要占住一帧：等它画完（两个 rAF）再起步，不然一露面就已经走了三分之一。键盘触发、换篇时直接到位。
  if (!gliding && shown !== on) setShown(on)
  useEffect(() => {
    if (!gliding || shown === on) return undefined
    let frame = requestAnimationFrame(() => { frame = requestAnimationFrame(() => setShown(on)) })
    return () => cancelAnimationFrame(frame)
  }, [gliding, on, shown])
  useEffect(() => {
    const fold = foldRef.current
    if (!gliding || !fold) return undefined
    const done = (event: TransitionEvent) => { if (event.target === fold && event.propertyName === 'grid-template-rows') setGliding(false) }
    fold.addEventListener('transitionend', done)
    return () => fold.removeEventListener('transitionend', done)
  }, [gliding])
  const { off, late, sense, among, basis, where } = counts
  const info = <OffWordsInfo basis={basis} placement="bottom-end" />
  return (
    <>
      <Button tone="quiet" size="md" selected={on} aria-pressed={on} aria-controls={foldId}
        icon={<Palette size={16} variant={on ? 'fill' : 'line'} aria-hidden="true" />}
        onClick={event => {
          setGliding(event.detail > 0)
          onLit(on ? null : kind)
        }}>
        词汇显色
      </Button>
      <div ref={foldRef} id={foldId} className="paper-browse-dock-vocab-fold" data-open={shown || undefined} data-gliding={gliding || undefined} inert={!shown}>
        <div>
          <div className="paper-browse-dock-vocab">
            <SegmentedField<VocabLit> label="看哪一类词" hideLabel size="sm" value={kind} onChange={onLit}
              options={[{ value: 'off', label: '超纲' }, { value: 'sense', label: '生义' }]} />
            {kind === 'off' ? (
              <p key="off">
                <span data-mark="off">超纲 {off} 个</span>
                {where?.off
                  ? <><span className="paper-browse-dock-vocab-info">{info}</span><small>{where.off}</small></>
                  : <small>{among ?? '怎么数的'}{info}</small>}
                <span data-mark="late">3100 词 {late} 个</span>
              </p>
            ) : (
              <p key="sense">
                <span data-mark="sense">熟词生义 {sense} 个</span>
                <small>{where?.sense || '点词看这里的意思'}</small>
              </p>
            )}
          </div>
        </div>
      </div>
    </>
  )
}
