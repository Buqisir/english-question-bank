import { useLayoutEffect, useRef } from 'react'
import './selectionOverlay.css'
import type { PaperTranslationResultItem } from '../../../services/paperTranslation'
import { autoUpdate, computePosition, flip, offset, shift, size, type Placement } from '@floating-ui/react-dom'
import type { ReactNode } from 'react'
import { AlertTriangle, Check, DictionaryLookup, RefreshCw, SentenceAnalysis, Translate, WordBubble, X } from '../../../icons'
import { CopyFeedbackIcon } from '../../../icons/MotionIcons'
import { iconMotionInput } from '../../../icons/motionInput'
import { useClipboardCopy } from '../../../hooks/useClipboardCopy'
import type { WishState } from '../sentence-wishes/useSentenceWishes.tsx'
import { Button } from '../../../shared-ui/Button.tsx'
import { InfoButton } from '../../../shared-ui/InfoButton.tsx'
import { FirstUseTip, firstUseTipBody } from '../../../shared-ui/FirstUseTip.tsx'
import { FIRST_USE_TIPS } from '../../../shared-ui/firstUseTips.ts'
import { InlineWaitDots } from '../../../shared-ui/WaitDots.tsx'
import { useSlowWait } from '../../../shared-ui/useDelayedBusy.ts'

export type SelectionOverlayPhase = 'toolbar' | 'lookup' | 'loading' | 'result' | 'error' | 'dictionary' | 'sentence-analysis'

export type SelectionOverlayProps = {
  phase: SelectionOverlayPhase
  range: Range
  anchor?: { x: number; y: number } | null
  taskMode?: 'contextual-fragment' | 'selected-text'
  translation?: string
  results?: readonly PaperTranslationResultItem[]
  errorMessage?: string
  liveMessage: string
  onTranslate: () => void
  onLookup?: () => void
  onRetry: () => void
  onClose?: () => void
  onPointerInsideChange: (inside: boolean) => void
  dictionary?: ReactNode
  phrases?: ReactNode
  focusLookup?: boolean
  showTranslate?: boolean
  showAnalyze?: boolean
  analyzeLabel?: string
  onAnalyze?: () => void
  /** 选中的是一句还没有分析的话：「想看这句的分析」（BUB-739）。不给就不放。 */
  wish?: { state: WishState; onAsk: () => void }
  /** 多词选区工具条上的「报告这里有错」（成员纠错，T3）；单词走查词卡的 ⋯。不给就不放。 */
  onReport?: () => void
  analysis?: ReactNode
}

const scrolls = (element: Element) => element.scrollHeight > element.clientHeight && /auto|scroll/.test(getComputedStyle(element).overflowY)

/** 录音稿自己是一个小滚动框：句子要整句留在框里，下面还要放得下分析卡。先滚框里的，不够再滚外面的讲评栏。 */
const TRANSCRIPT_CARD_ROOM = 360
function reserveRoomInTranscript(range: Range, list: Element, room = TRANSCRIPT_CARD_ROOM) {
  const row = range.getBoundingClientRect()
  const top = list.getBoundingClientRect().top + 4
  const missing = row.bottom + room - window.innerHeight
  if (row.top < top || missing > 0) list.scrollTop += Math.min(row.top - top, Math.max(missing, 0))
  let panel = list.parentElement
  while (panel && !scrolls(panel)) panel = panel.parentElement
  const left = range.getBoundingClientRect().bottom + room - window.innerHeight
  // 栏头钉在上面，别把句子滚到它底下。
  if (panel && left > 0) panel.scrollTop += Math.max(0, Math.min(left, list.getBoundingClientRect().top - panel.getBoundingClientRect().top - 72))
}

function reserveRoomBelow(range: Range, contextElement: Element | null) {
  const rect = range.getBoundingClientRect()
  const targetBottom = Math.max(window.innerHeight * .32, rect.height + 96)
  const distance = rect.bottom - targetBottom
  if (distance <= 0) return
  let scroller = contextElement
  while (scroller && !scrolls(scroller)) scroller = scroller.parentElement
  const target = scroller || document.scrollingElement
  if (target) target.scrollTop += distance
}

export function SelectionOverlay({
  phase,
  range,
  anchor,
  taskMode,
  translation,
  results = [],
  errorMessage,
  liveMessage,
  onTranslate,
  onLookup,
  onRetry,
  onClose,
  onPointerInsideChange,
  dictionary,
  phrases,
  focusLookup = false,
  showTranslate = true,
  showAnalyze = false,
  analyzeLabel = '分析此句',
  onAnalyze,
  wish,
  onReport,
  analysis,
}: SelectionOverlayProps) {
  const floatingRef = useRef<HTMLDivElement | null>(null)
  const privacyRef = useRef<HTMLParagraphElement | null>(null)
  const clipboard = useClipboardCopy()
  // 等待第四轮（2026-11-15）：翻译等过 10 秒，「正在翻译」那一行多说一句。
  const translateSlow = useSlowWait(phase === 'loading')
  const copied = clipboard.copied
  const lockedPlacementRef = useRef<Placement | null>(null)

  useLayoutEffect(() => {
    const floating = floatingRef.current
    if (!floating) return undefined
    lockedPlacementRef.current = null
    const sentence = phase === 'sentence-analysis'
    const contextElement = range.startContainer instanceof Element
      ? range.startContainer : range.startContainer.parentElement
    const paragraph = contextElement?.closest('[data-paper-paragraph-id], [data-canonical-block-id]')
    // 录音稿里的句子：卡和讲评栏一样宽，不挡旁边正对着看的卷面。
    const transcript = contextElement?.closest('.listening-follow-lines')
    const textColumn = transcript?.closest('.paper-browse-lecture-panel') ?? paragraph ?? contextElement?.closest('.ps-page')
    // Reserve room below the whole sentence on entry. Subsequent scrolling
    // follows the source; the card never flips over the sentence being read.
    floating.toggleAttribute('data-narrow', Boolean(sentence && transcript))
    // 卡的高度要按栏宽量过才知道：先按常见的高留，头几下量准了再补，之后不再动。
    let settle: ResizeObserver | null = null
    let settled = 0
    if (sentence && transcript) {
      reserveRoomInTranscript(range, transcript)
      settle = new ResizeObserver(() => reserveRoomInTranscript(range, transcript, floating.offsetHeight + 24))
      settle.observe(floating)
      settled = window.setTimeout(() => settle?.disconnect(), 250)
    } else if (sentence) reserveRoomBelow(range, contextElement)
    const virtual = {
      contextElement: contextElement || undefined,
      getBoundingClientRect: () => {
        const rects = [...range.getClientRects()]
        if (rects.length === 0) return range.getBoundingClientRect()
        if (sentence) {
          const bottom = Math.max(...rects.map(rect => rect.bottom))
          const column = textColumn?.getBoundingClientRect() ?? range.getBoundingClientRect()
          // Anchor to the text column, not the selected word or a short last line.
          return new DOMRect(column.left, bottom, column.width, 0)
        }
        if (!anchor) return rects.at(-1)!
        const line = rects.find((r) => anchor.y >= r.top && anchor.y <= r.bottom)
          ?? rects.reduce((best, r) => Math.abs((r.top + r.bottom) / 2 - anchor.y) < Math.abs((best.top + best.bottom) / 2 - anchor.y) ? r : best)
        const x = Math.min(Math.max(anchor.x, line.left), line.right)
        return new DOMRect(x, line.top, 0, line.height)
      },
    }
    const update = () => {
      const locked = lockedPlacementRef.current
      void computePosition(virtual, floating, {
        strategy: 'fixed',
        placement: locked ?? (sentence ? 'bottom' : 'bottom-start'),
        middleware: [
          offset({ mainAxis: sentence ? 12 : 6, crossAxis: 0 }),
          ...(sentence || locked ? [] : [flip({ padding: 12 })]),
          shift({ padding: 12 }),
          size({
            padding: 12,
            apply({ availableWidth, availableHeight, elements }) {
              if (phase === 'sentence-analysis') {
                const width = Math.min(760, availableWidth, transcript && textColumn ? textColumn.getBoundingClientRect().width : Infinity)
                Object.assign(elements.floating.style, {
                  width: `${width}px`,
                  maxWidth: `${width}px`,
                  maxHeight: '',
                  '--sa-available-height': `${Math.max(0, Math.min(availableHeight, window.innerHeight * 0.85))}px`,
                })
                return
              }
              Object.assign(elements.floating.style, {
                maxWidth: `${Math.min(340, availableWidth)}px`,
                maxHeight: `${Math.min(380, availableHeight, window.innerHeight * 0.55)}px`,
              })
            },
          }),
        ],
      }).then(({ x, y, placement }) => {
        lockedPlacementRef.current ??= placement
        floating.style.setProperty(
          '--paper-selection-origin',
          placement.startsWith('top') ? 'bottom left' : 'top left',
        )
        Object.assign(floating.style, {
          left: `${x}px`,
          top: `${y}px`,
        })
      })
    }
    update()
    const stop = autoUpdate(virtual, floating, update)
    return () => {
      stop()
      window.clearTimeout(settled)
      settle?.disconnect()
    }
  }, [range, phase, anchor])

  const kicker = taskMode === 'selected-text' ? '参考译文' : '本文参考译法'
  const hasErrors = results.some((item) => item.status === 'error')
  const partial = hasErrors && results.some((item) => item.status === 'ok')

  const canCopy = phase === 'result'
    || (results.length > 0 && results.some((item) => item.status === 'ok'))

  const handleCopy = () => {
    const textToCopy = results.length > 0
      ? results.filter((item) => item.status === 'ok').map((item) => item.translation).join('\n')
      : (translation ?? '')
    if (!textToCopy) return
    void clipboard.copy(textToCopy)
  }

  return (
    <div
      ref={floatingRef}
      className="paper-selection-overlay"
      role={phase === 'dictionary' ? 'dialog' : 'region'}
      aria-modal={phase === 'dictionary' ? false : undefined}
      aria-label={phase === 'sentence-analysis' ? '句子分析' : phase === 'dictionary' || phase === 'lookup' ? '查词' : '选区翻译'}
      onMouseDown={(event) => {
        if (phase === 'sentence-analysis') return
        event.preventDefault()
      }}
      onPointerEnter={() => onPointerInsideChange(true)}
      onPointerLeave={() => onPointerInsideChange(false)}
    >
      <div className="paper-selection-live" aria-live="polite">{liveMessage}</div>
      {phase === 'toolbar' || phase === 'lookup' ? (
        <>
        {(phase === 'lookup' || showTranslate || showAnalyze || (phase === 'toolbar' && (onReport || wish))) && <div className="paper-selection-toolbar">
          {phase === 'lookup' ? (
            <button
              type="button"
              className="paper-selection-lookup"
              autoFocus={focusLookup}
              onClick={onLookup}
            >
              <DictionaryLookup size={16} className="paper-selection-btn-icon" />
              <span>查词</span>
            </button>
          ) : showTranslate ? (
            <button
              type="button"
              className="paper-selection-translate"
              autoFocus={focusLookup}
              onClick={onTranslate}
            >
              <Translate size={16} className="paper-selection-btn-icon" />
              <span>翻译</span>
            </button>
          ) : null}
          {showAnalyze ? (
            <button
              type="button"
              className="paper-selection-analyze"
              autoFocus={phase === 'toolbar' && !showTranslate && focusLookup}
              onMouseDown={(event) => event.preventDefault()}
              onClick={onAnalyze}
            >
              <SentenceAnalysis size={16} className="paper-selection-btn-icon" />
              <span>{analyzeLabel}</span>
            </button>
          ) : null}
          {phase === 'toolbar' && wish ? (
            // 点完键还在原处、换成「已记下」：提过了再点没有用，留着焦点不禁用。
            <button
              type="button"
              className="paper-selection-analyze paper-selection-wish"
              autoFocus={!showTranslate && focusLookup}
              aria-disabled={wish.state !== 'ask' || undefined}
              aria-busy={wish.state === 'saving' || undefined}
              onMouseDown={(event) => event.preventDefault()}
              onClick={wish.state === 'ask' ? wish.onAsk : undefined}
            >
              {wish.state === 'done' ? <Check size={16} className="paper-selection-btn-icon" /> : <WordBubble size={16} className="paper-selection-btn-icon" />}
              <span aria-live="polite">{wish.state === 'done' ? '已记下，写好会告诉你' : wish.state === 'saving' ? '正在记下' : '想看这句的分析'}</span>
            </button>
          ) : null}
          {phase === 'toolbar' && onReport ? (
            <button
              type="button"
              className="paper-selection-report"
              onMouseDown={(event) => event.preventDefault()}
              onClick={onReport}
            >
              <AlertTriangle size={16} className="paper-selection-btn-icon" />
              <span>报告这里有错</span>
            </button>
          ) : null}
        </div>}
        {phase === 'toolbar' && phrases}
        </>
      ) : phase === 'sentence-analysis' ? analysis : phase === 'dictionary' ? dictionary : (
        <div className="paper-selection-card">
          <div className="paper-selection-card-header">
            <span className="paper-selection-card-kicker">
              <Translate size={12} className="paper-selection-kicker-icon" />
              {kicker}
            </span>
            <div className="paper-selection-card-actions">
              {canCopy && (
                <button
                  type="button"
                  className="paper-selection-action-btn"
                  {...iconMotionInput}
                  onClick={handleCopy}
                  disabled={clipboard.state === 'pending'}
                  aria-busy={clipboard.state === 'pending'}
                  title={copied ? '已复制' : '复制译文'}
                  aria-label={copied ? '已复制' : '复制译文'}
                >
                  <CopyFeedbackIcon size={16} state={clipboard.state} />
                </button>
              )}
              {onClose && (
                <button
                  type="button"
                  className="paper-selection-action-btn"
                  onClick={onClose}
                  title="关闭"
                  aria-label="关闭"
                >
                  <X size={16} />
                </button>
              )}
            </div>
          </div>

          {clipboard.error && <p className="paper-selection-card-error" role="alert">{clipboard.error}</p>}

          {phase === 'loading' ? (
            // 等待构件（2026-11-15，DESIGN.md §5 Waiting）：原来字前面一个转圈，换成字后面跟所以点。
            <p className="paper-selection-card-status">
              <span>{translateSlow ? '正在翻译，比平时慢，可以先去做别的' : '正在翻译'}</span>
              <InlineWaitDots pending size="sm" />
            </p>
          ) : null}

          {partial ? (
            <p className="paper-selection-card-error">部分内容未完成，请重试失败段落。</p>
          ) : null}

          {results.map((item) => (
            <div
              key={item.segmentIndex}
              data-selection-segment-index={item.segmentIndex}
              className="paper-selection-segment-row"
            >
              {item.selectedText ? (
                <p className="paper-selection-segment-source">{item.selectedText}</p>
              ) : null}
              {item.status === 'ok' ? (
                <p className="paper-selection-card-body">{item.translation}</p>
              ) : (
                <p className="paper-selection-card-error">
                  第 {item.segmentIndex + 1} 段：{item.message || '暂时未能正确翻译'}
                </p>
              )}
            </div>
          ))}

          {results.length === 0 && phase === 'result' ? (
            <p className="paper-selection-card-body">{translation}</p>
          ) : null}

          {results.length === 0 && phase === 'error' ? (
            <p className="paper-selection-card-error">{errorMessage}</p>
          ) : null}

          {phase !== 'loading' && (hasErrors || phase === 'error') ? (
            // 描边键不再单做一种（Owner 2026-11-14 决定 #2）：墨字小号，类名留着给 CSS 和检查脚本当挂钩。
            <Button
              tone="strong"
              size="sm"
              className="paper-selection-retry"
              icon={<RefreshCw size={16} className="paper-selection-retry-icon" />}
              onClick={onRetry}
            >
              {partial ? '重试失败段落' : '重试'}
            </Button>
          ) : null}

          {phrases}
          {phase !== 'loading' ? (
            // 来源和外发声明（H2）缩成一个小标签；发了什么收进 ⓘ（H4），第一次出译文时提示一次（H5）。
            // docs/cuts/ui-hint-layers/spec.md 第 3 节 #5。
            <>
              <p className="paper-selection-privacy" ref={privacyRef}>
                机器译文
                <InfoButton question={FIRST_USE_TIPS['selection-translation'].title} topic="翻译发送的内容" placement="top-start">
                  {firstUseTipBody('selection-translation')}
                </InfoButton>
              </p>
              <FirstUseTip id="selection-translation" anchorRef={privacyRef} when={phase === 'result'} variant="inline" />
            </>
          ) : null}
        </div>
      )}
    </div>
  )
}
