import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties, MutableRefObject, ReactNode } from 'react'
import { copyText, difficulties, restoreLayout, unitText, unitDisplayLabel } from '../../../../../../shared/sentence-analysis/derive.mjs'
import { shortenLayout, shortenedAnalysis, shortenSteps } from '../../../../../../shared/sentence-analysis/shorten.mjs'
import type { LayoutItem, SentenceAnalysisV1 } from '../../../../../../shared/sentence-analysis/types.d.mts'
import { useSentenceInteraction } from './useSentenceInteraction'
import { sentenceCardView } from './sentenceCardView'
import { translationMarks } from './translationHighlight'
import { ChevronLeft, ChevronRight, RefreshCw, Target, X } from '../../../../icons'
import { CopyFeedbackIcon } from '../../../../icons/MotionIcons'
import { iconMotionInput } from '../../../../icons/motionInput'
import { useClipboardCopy } from '../../../../hooks/useClipboardCopy'
import { Button } from '../../../../shared-ui/Button.tsx'
import { InlineWaitDots } from '../../../../shared-ui/WaitDots.tsx'
import { Skeleton, SkeletonGate } from '../../../../shared-ui/Skeleton.tsx'
import { useSlowWait } from '../../../../shared-ui/useDelayedBusy.ts'
import { AnnotatedSentence } from './AnnotatedSentence'
import { TranslationBlock } from './TranslationBlock'
import { GrammarLegend } from './GrammarLegend'
import { visibleFlags } from './sentencePresentation'
import { detailCandidates, measureDetailHeight } from './detailSpace'
import { growFrame } from './frameGrowth'
import './sentenceAnalysis.css'

export type SentenceAnalysisCardStatus = 'loading' | 'ok' | 'partial' | 'unavailable' | 'invalid' | 'error' | 'rejected'

const REJECT_TEXT = {
  'cross-sentence': '请只选一句',
  'cross-stream': '请只选一句',
  'too-long': '句子过长，暂不分析',
} as const

/** 路径里只写这一层是什么；形式（不定式、现在分词）在说明栏里已经说过。 */
const layerName = (label: string) => label.split('（')[0].trim()

export function SentenceAnalysisCard({
  status,
  analysis,
  sentenceText,
  rejectReason,
  errorMessage,
  onRetry,
  onClose,
  onAnnounce,
  bindEscapeRef,
  textSize,
  phrases,
}: {
  status: SentenceAnalysisCardStatus
  analysis: SentenceAnalysisV1 | null
  sentenceText: string
  expanded: boolean
  rejectReason?: keyof typeof REJECT_TEXT
  errorMessage?: string
  onRetry?: () => void
  onClose?: () => void
  onAnnounce?: (message: string) => void
  bindEscapeRef?: MutableRefObject<(() => boolean) | null>
  textSize?: number | null
  phrases?: ReactNode
}) {
  const ready = (status === 'ok' || status === 'partial') && analysis?.status !== 'unavailable' ? analysis : null
  const interaction = useSentenceInteraction(ready)
  const { scopePath, scopeId, focus, mainActive, logicalSubjectActive, selectedRole, open, restored, shortened, keyboard, locate, send } = interaction
  const clipboard = useClipboardCopy()
  // 等待第四轮（2026-11-15）：句子分析等过 10 秒，「分析中」那一行多说一句。
  const analysisSlow = useSlowWait(status === 'loading')
  const [detailHost, setDetailHost] = useState<HTMLDivElement | null>(null)
  const cardRef = useRef<HTMLDivElement>(null)
  const refitRef = useRef<(() => void) | null>(null)
  const refit = useCallback(() => refitRef.current?.(), [])
  const hasPhrases = Boolean(phrases)
  useLayoutEffect(() => {
    const card = cardRef.current
    if (!card) return
    card.style.height = ''
    if (!ready) return
    let width = -1
    // 比第一次量的多占的高；floor 是整句平时就要的那部分（见 fit）。
    let added = 0
    let floor = 0
    let growing: Animation | null = null
    const lines = detailCandidates(ready)
    const sizeFrame = () => {
      const row = card.querySelector<HTMLElement>('.sa-detail-row')
      const slot = row?.querySelector<HTMLElement>('.sa-detail-slot')
      // Keyed on the slot at its narrowest, with every legend item any layer
      // can bring in: entering a layer then never changes the frame.
      row?.setAttribute('data-measuring', '')
      const next = slot?.clientWidth ?? card.offsetWidth
      if (width === next) {
        row?.removeAttribute('data-measuring')
        return
      }
      width = next
      added = 0
      floor = 0
      growing?.cancel()
      // The explanation slot keeps one height for the whole sentence, so a
      // selection never resizes it; most sentences need a single line.
      if (row && slot) slot.style.height = `${measureDetailHeight(row, slot, lines)}px`
      row?.removeAttribute('data-measuring')
      card.style.height = ''
      // Keep the frame steady during inspection. Only the analysis pane
      // scrolls; the translation keeps its own space below it. A restore
      // rewrites the sentence and may add a line, so it is measured anew
      // (see the deps) instead of cutting that line in half.
      // Rounded up: half a pixel short leaves the sentence scrolling by one.
      card.style.height = `${Math.ceil(Number.parseFloat(getComputedStyle(card).height))}px`
    }
    sizeFrame()
    const observer = new ResizeObserver(sizeFrame)
    observer.observe(card)
    const slot = card.querySelector<HTMLElement>('.sa-detail-row .sa-detail-slot')
    if (slot) observer.observe(slot)
    // 外框平时不动。进了内部、还原、收短后，偶尔有标签要多占一点高：补上缺的，回到整句再收回来，
    // 不出滚动条，也不切掉半行字。只会比整句高，不会比整句矮。
    const pane = card.querySelector<HTMLElement>('.sa-analysis-scroll')
    const sentence = pane?.querySelector<HTMLElement>('.sa-sentence-wrap')
    const fit = () => {
      const last = pane?.lastElementChild
      growing?.cancel()
      if (!pane || !sentence || !last || added === floor && pane.scrollHeight <= pane.clientHeight) return
      const scale = card.getBoundingClientRect().width / card.offsetWidth || 1
      const content = Math.ceil((last.getBoundingClientRect().bottom - sentence.getBoundingClientRect().top) / scale)
      const missing = Math.max(floor - added, content - pane.clientHeight)
      if (!missing) return
      const before = card.offsetHeight
      card.style.height = `${before + missing}px`
      // 到了卡片的最高限就不再加，留给句子区自己滚。
      const after = card.offsetHeight
      added += after - before
      card.style.height = `${after}px`
      if (!card.querySelector('.sa-reading-nav, [data-sa-restored]') && added > floor) {
        floor = added
        return
      }
      growing = growFrame(card, pane, before, after)
    }
    const grow = new ResizeObserver(fit)
    // 第一行多出胶囊时变的是上边距，所以看整个外框，不只看里面。
    if (sentence) grow.observe(sentence, { box: 'border-box' })
    // From the word card this one opens at the word card's width and then
    // widens; the sentence places its labels again a frame later, so the frame
    // is sized from that layout, not the narrow one.
    refitRef.current = () => { width = -1; sizeFrame() }
    return () => {
      observer.disconnect()
      grow.disconnect()
      growing?.cancel()
      refitRef.current = null
      card.style.height = ''
    }
  }, [ready, textSize, hasPhrases])
  const flags = useMemo(() => {
    if (!ready) return []
    return visibleFlags(ready, difficulties(ready), scopeId)
  }, [ready, scopeId])
  const steps = useMemo(() => (ready ? shortenSteps(ready).length : 0), [ready])
  // 收短后标签、划线、讲解都照眼前剩下的词来；整句的分析留给译文和难点切换。
  const shown = useMemo(() => (ready && shortened ? shortenedAnalysis(ready, shortened) : ready), [ready, shortened])
  const layout = useMemo<LayoutItem[]>(() => (!ready ? [] : shortened ? shortenLayout(ready, shortened) : restoreLayout(ready, restored)), [ready, restored, shortened])

  const { flagIndex, bubble, announcement, activeRestore } = sentenceCardView(ready, shown, flags, interaction)
  const reset = () => send({ type: 'reset' })
  const selectUnit = (unitId: string) => send({ type: 'select-unit', unitId })
  const enter = (unitId: string) => send({ type: 'enter', unitId })
  const back = () => send({ type: 'back' })
  const selectFlag = (flagId: string) => {
    const flag = flags.find(item => item.id === flagId)
    if (flag) send({ type: 'select-flag', unitId: flag.unitId, flagId })
  }
  const step = (delta: number) => {
    if (!flags.length) return
    const from = flagIndex < 0 ? (delta > 0 ? -1 : 0) : flagIndex
    const next = flags[(from + delta + flags.length) % flags.length]
    send({ type: 'select-flag', unitId: next.unitId, flagId: next.id, step: true })
  }
  useEffect(() => {
    if (!bindEscapeRef) return
    bindEscapeRef.current = interaction.escape
    return () => { bindEscapeRef.current = null }
  })

  useEffect(() => {
    if (announcement && onAnnounce) onAnnounce(announcement)
  }, [announcement, onAnnounce])

  const copy = () => { void clipboard.copy(ready ? copyText(ready) : sentenceText) }

  return (
    <div
      ref={cardRef}
      className="paper-selection-card paper-sentence-analysis"
      data-sa-status={status}
      style={textSize ? { '--sa-text-size': `${textSize}px` } as CSSProperties : undefined}
    >
      <div className="sa-head">
        {/* 左上角只说「现在在看哪儿」：整句时是卡名，进了内部换成路径，点前面一级就回去。 */}
        {ready && scopePath.length > 0 ? <nav className="sa-reading-nav" aria-label="阅读层级">
          <div className="sa-reading-trail">
            <button type="button" onClick={() => send({ type: 'path', depth: 0 })}>原句</button>
            {scopePath.map((id, index) => {
              const unit = ready.units.find(item => item.id === id)
              return <span key={id}><span aria-hidden="true">›</span><button type="button"
                aria-current={index === scopePath.length - 1 ? 'location' : undefined}
                title={unit ? unitText(ready, unit) : ''}
                onClick={() => send({ type: 'path', depth: index + 1 })}>
                {unit ? layerName(unitDisplayLabel(ready, unit)) : '内部'}</button></span>
            })}

          </div>
        </nav> : <span className="sa-kicker">句子分析</span>}
        <div className="sa-head-actions">
          {status === 'loading' ? (
            // 等待构件（2026-11-15，DESIGN.md §5 Waiting）：原来字前面一个转圈，换成字后面跟所以点。
            <span className="sa-loading">
              {analysisSlow ? '分析中，比平时慢，可以先去做别的' : '分析中'}
              <InlineWaitDots pending size="sm" />
            </span>
          ) : null}
          {/* 只有一处难点时，句子里那枚标签就是入口，卡头不再重复一枚。 */}
          {ready && flags.length > 1 ? (
            <div className="sa-stepper" role="group" aria-label="难点切换">
              <Button tone="subtle" size="sm" icon={<ChevronLeft size={16} />} label="上一个难点" onMouseDown={(event) => event.preventDefault()} onClick={() => step(-1)} />
              {/* 还没打开难点时只报总数，不写「–/3」。 */}
              <span className="sa-stepper-count" aria-live="off">{flagIndex >= 0 ? `难点 ${flagIndex + 1}/${flags.length}` : `${flags.length} 处难点`}</span>
              <Button tone="subtle" size="sm" icon={<ChevronRight size={16} />} label="下一个难点" onMouseDown={(event) => event.preventDefault()} onClick={() => step(1)} />
            </div>
          ) : null}
          {/* 收的是整句，进了内部就不出这枚。一个位置管到底：一步步收，收到主干后同一处再点放回来。
              三个名字都是两个字，换名字键不变宽，悬停灰底里字总在正中。 */}
          {ready && steps > 0 && !scopeId ? (
            <Button
              tone="subtle"
              size="sm"
              className="sa-shorten-btn"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => send({ type: 'shorten', to: shortened < steps ? shortened + 1 : 0 })}
            >
              {!shortened ? '收短' : shortened < steps ? '再收' : '放回'}
            </Button>
          ) : null}
          {ready ? (
            <Button
              tone="subtle"
              size="sm"
              className="sa-main-btn"
              selected={mainActive}
              icon={<Target size={16} variant={mainActive ? 'fill' : 'line'} />}
              aria-pressed={mainActive}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => send({ type: 'main' })}
            >
              定位主句
            </Button>
          ) : null}
          <Button tone="subtle" size="sm" {...iconMotionInput} onMouseDown={(event) => event.preventDefault()} onClick={copy}
            busy={clipboard.state === 'pending'} iconShowsBusy icon={<CopyFeedbackIcon size={16} state={clipboard.state} />}
            title={clipboard.error || undefined} label={clipboard.copied ? '已复制' : clipboard.error ? '复制未成功，重试' : '复制'} />
          {onClose ? (
            <Button tone="subtle" size="sm" icon={<X size={16} />} label="关闭" onMouseDown={(event) => event.preventDefault()} onClick={onClose} />
          ) : null}
        </div>
      </div>

      {status === 'loading' ? (
        <>
          <div className="sa-sentence-wrap"><p className="sa-sentence sa-sentence-plain">{sentenceText}</p></div>
          {/* 共用灰块（2026-11-15 第二轮，DESIGN.md §5 Waiting）：原来两条自己画的灰条（字色 10%、不动），换成 Skeleton
              （桌色、一起呼吸），宽度照旧 100% / 64%、高 12。走 300ms 门槛；读屏靠上面那行「分析中」，这里不再念。
              译文到了是另画的，分析完就卸掉，不留够 500ms。 */}
          <SkeletonGate
            pending
            className="sa-translation sa-translation-skeleton"
            skeleton={<><Skeleton width="100%" height={12} /><Skeleton width="64%" height={12} /></>}
          />
        </>
      ) : null}

      {status === 'rejected' ? <p className="sa-status">{REJECT_TEXT[rejectReason || 'cross-sentence']}</p> : null}

      {status === 'error' ? (
        <div className="sa-status">
          <p className="paper-selection-card-error">{errorMessage || '分析失败，请重试'}</p>
          {onRetry ? <Button tone="strong" size="sm" className="paper-selection-retry" icon={<RefreshCw size={16} />} onMouseDown={(event) => event.preventDefault()} onClick={onRetry}>重试</Button> : null}
        </div>
      ) : null}

      {ready ? (
        <>
          <div className="sa-analysis-scroll" role="region" aria-label="句子分析内容" tabIndex={0}>
          <AnnotatedSentence
            analysis={shown || ready}
            focus={focus}
            mainActive={mainActive}
            logicalSubjectActive={logicalSubjectActive}
            onToggleLogicalSubject={() => send({ type: 'logical-subject' })}
            selectedRole={selectedRole}
            scopeId={scopeId}
            onEnter={enter}
            onBack={back}
            onSelect={selectUnit}
            onReset={reset}
            onMove={(next) => send({ type: 'move', focus: next })}
            keyboard={keyboard}
            onKeyboard={(active) => send({ type: 'keyboard', active })}
            locate={focus.kind === 'main' ? locate : 0}
            layout={layout}
            layoutKey={restored || (shortened ? `shorten:${shortened}` : '')}
            flags={flags}
            openFlagId={open?.kind === 'flag' ? open.id : null}
            onFlag={selectFlag}
            localRestoreScopeId={activeRestore?.kind === 'antecedent' ? activeRestore.scopeId : null}
            detailHost={detailHost}
            onRelayout={refit}
            bubble={bubble}
            onBubbleAction={() => (bubble?.resting ? send({ type: 'shorten', to: 0 }) : interaction.toggleRestore(bubble?.model.restore?.id))}
          />
          {status === 'partial' && ready.gaps && ready.gaps.length > 0 ? (
            <p className="sa-status">部分结构未能分析：{ready.gaps.join('、')}</p>
          ) : null}
          </div>
          <div className="sa-detail-row">
            <GrammarLegend sentence={ready} analysis={shown || ready} scopeId={scopeId} selected={selectedRole}
              focused={interaction.focus.kind === 'unit' ? interaction.focus.unitId : null}
              onSelect={(role) => send({ type: 'role', role })} />
            <div ref={setDetailHost} className="sa-detail-slot" />
          </div>
          {ready.translation ? <TranslationBlock analysis={ready} text={ready.translation.textZh} marks={translationMarks(ready, interaction, shortened ? shortenSteps(ready).slice(0, shortened).flat() : [])} /> : null}
        </>
      ) : null}

      {status === 'unavailable' || status === 'invalid' ? (
        <>
          <div className="sa-sentence-wrap"><p className="sa-sentence sa-sentence-plain">{sentenceText}</p></div>
          <p className="sa-status">{status === 'invalid' ? '分析数据无效' : (analysis?.unavailableReason || '该句暂时无法分析')}</p>
        </>
      ) : null}
      {phrases}
    </div>
  )
}
