import './listeningPlayer.css'
import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode, type KeyboardEvent, type PointerEvent } from 'react'
import { Headphones } from '../../icons'
import { PlaybackIcon } from '../../icons/MotionIcons'
import { iconMotionInput } from '../../icons/motionInput'
import { EqbIcon } from '../../icons/EqbIcon'
import { ChevronLeft, ChevronRight, PauseCircle, RefreshCw, RotateCcw } from '../../icons'
import { Button } from '../../shared-ui/Button'
import { Menu } from '../../shared-ui/Menu'
import { Tooltip } from '../../shared-ui/Tooltip'
import { WaitDots } from '../../shared-ui/WaitDots'
import { useDelayedBusy } from '../../shared-ui/useDelayedBusy'
import { LISTENING_RATES, applyListeningRate, readListeningRate } from './listeningRate'
import { clipMovedEvent, clipPlayer, type ClipPhase } from './clipPlayer'
import { LOOP_STEPS, useSentencePlayback } from './sentencePlayback'
import { formatAudioSize, listeningAudioBytes, pickListeningRendition, saveDataToggleAvailable, setSaveDataPreference, useSaveData } from './listeningAudioSource'
import type { ListeningAudioSource } from './listeningAudioSource'

type Props = {
  /** 这份录音（含省流量音轨）；挑哪条、放不了换回 MP3 都归录音播放模块。不给时由 onActivate 在点按里设地址（分享页）。 */
  source: ListeningAudioSource | undefined
  label: string
  startSeconds: number
  endSeconds: number
  onActivate: (audio: HTMLAudioElement) => void
  playerId: string
  onPlayerAudio: (id: string, audio: HTMLAudioElement | null) => void
  lecture?: boolean
  /** Whole-recording player gets a longer track. */
  size?: 'segment' | 'full'
  /** Question-segment starts drawn over the whole-recording track. */
  marks?: ReadonlyArray<{ label: string; startSeconds: number; endSeconds: number }>
  /** 整卷播放条：卡片里多一个「⋯」，放全站的省流量开关；打开时显示正在放的那条要下载多大。 */
  dataSaver?: boolean
}

export const listeningPlayerSeekEvent = 'listening-player-seek'
export const listeningPlayerSwitchEvent = 'listening-player-switch'

const audioRanges = new WeakMap<HTMLAudioElement, Pick<Props, 'startSeconds' | 'endSeconds' | 'label' | 'marks'>>()

/** 这个 audio 当前播放条的起止秒（没登记给 undefined）。 */
export function listeningAudioRange(audio: HTMLAudioElement) { return audioRanges.get(audio) }
/**
 * 自己管 <audio> 的页面（伴听连播：一个 <audio> 连着换段）把这一段登记上，ListeningTransport 就按这一段画进度、
 * 播放键从段首播。不登记时 ListeningTransport 不出进度。
 */
export function registerListeningRange(audio: HTMLAudioElement, range: Pick<Props, 'startSeconds' | 'endSeconds' | 'label'>) {
  audioRanges.set(audio, range)
}

/** 按播放：从停下的地方接着放，不在这一段里就从段首放。放不放得出来看录音播放模块的 phase。 */
export function playListeningAudio(audio: HTMLAudioElement) {
  clipPlayer(audio).playOn(audioRanges.get(audio))
}

function useClipPhase(audio: HTMLAudioElement | null | undefined): ClipPhase {
  const clip = audio ? clipPlayer(audio) : null
  return useSyncExternalStore(clip?.subscribe ?? noSubscription, () => clip?.getState().phase ?? 'idle')
}
const noSubscription = () => () => {}

/** 播放条上的时间；录音下不来时原地换成「正在缓冲」，时间留着占位，进度条和后面的键不挪。 */
function PlayerClock({ buffering, children }: { buffering: boolean; children: string }) {
  const wait = useDelayedBusy(buffering)
  return <span className="listening-player-time" aria-live="off" data-buffering={wait === 'idle' ? undefined : ''}>
    <span className="listening-player-clock">{children}</span>
    {wait !== 'idle' && <span className="listening-player-buffering" role="status">正在缓冲<WaitDots size="sm"
      active={wait === 'waiting'} leaving={wait === 'leaving'} /></span>}
  </span>
}

/** Slow → fast; the gauge needle points left, up, right. */
const RATES = LISTENING_RATES
const NEEDLE_DEGREES = { 0.75: -50, 1: 0, 1.25: 50 } as const
/** One click steps in this order, so the needle sweeps right, then returns. */
const CLICK_NEXT = { 1: 1.25, 1.25: 0.75, 0.75: 1 } as const
const WAVE_WIDTH = { segment: 216, full: 384 } as const
const MARK_CHAR_PX = 8
const MARK_LABEL_MAX_SHIFT_PX = 12
const HEADER_CLEARANCE = 72
const PROGRESS_UPDATE_MS = 250

function clock(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds))
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`
}

export function ListeningSegmentPlayer({ source, label, startSeconds, endSeconds, onActivate, playerId, onPlayerAudio, lecture = false, size = 'segment', marks, dataSaver = false }: Props) {
  const [audioNode, setAudioNode] = useState<HTMLAudioElement | null>(null)
  const phase = useClipPhase(audioNode)
  // 正在放的那条的地址：放不了换回 MP3 时跟着变，⋯ 里的大小看它。
  const [currentSrc, setCurrentSrc] = useState<string | null>(null)
  const activeBytes = dataSaver ? listeningAudioBytes(source, currentSrc) : null
  const saveData = useSaveData()
  const rootRef = useRef<HTMLSpanElement>(null)
  const audioRef = useRef<HTMLAudioElement>(null)
  // 同一份录音再给一次不重新加载：别的播放器记了「本会话不用 Opus」后父组件重渲染，这里正常放着的不跟着换。
  useLayoutEffect(() => {
    if (audioRef.current && source) clipPlayer(audioRef.current).setSource(source)
  }, [source])
  const attachAudio = useCallback((audio: HTMLAudioElement | null) => {
    audioRef.current = audio
    setAudioNode(audio)
    // 记住的语速（整卷页、题本页、伴听连播共用）。
    if (audio) applyListeningRate(audio, readListeningRate())
    onPlayerAudio(playerId, audio)
  }, [playerId, onPlayerAudio])
  useLayoutEffect(() => {
    const audio = audioRef.current
    if (audio) audioRanges.set(audio, { startSeconds, endSeconds, label, marks })
  }, [startSeconds, endSeconds, label, marks])
  const cardRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  const [placement, setPlacement] = useState<'above' | 'below'>('above')
  const [shift, setShift] = useState(0)
  const [waveWidth, setWaveWidth] = useState<number>(WAVE_WIDTH[size])
  const [playing, setPlaying] = useState(false)
  const [position, setPosition] = useState(0)
  const [rate, setRate] = useState<number>(1)
  // Before the first play the single clock shows the length; afterwards, elapsed time.
  const [started, setStarted] = useState(false)
  const error = phase === 'failed'
  const duration = Math.max(0, endSeconds - startSeconds)

  const stopAtEnd = useCallback((audio: HTMLAudioElement) => {
    if (audio.currentTime < endSeconds) return false
    audio.pause()
    if (audio.currentTime !== endSeconds) audio.currentTime = endSeconds
    setPosition(duration)
    return true
  }, [endSeconds, duration])

  useEffect(() => {
    const audio = audioRef.current
    return () => {
      if (!audio) return
      audio.pause()
      clipPlayer(audio).dispose()
    }
  }, [])

  useEffect(() => {
    if (!playing) return
    let frame: number
    let lastUpdate = -Infinity
    const tick = (now: number) => {
      const audio = audioRef.current
      if (!audio) return
      if (stopAtEnd(audio)) return
      if (!lecture && open && now - lastUpdate >= PROGRESS_UPDATE_MS) {
        lastUpdate = now
        setPosition(Math.max(0, clipPlayer(audio).position() - startSeconds))
      }
      frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [playing, lecture, open, startSeconds, stopAtEnd])

  useEffect(() => {
    if (!open || lecture) return
    const onPointerDown = (event: globalThis.PointerEvent) => {
      // 「⋯」菜单的面板挂在 body 上：点菜单里的项不算点外面。
      const target = event.target as Element | null
      if (!rootRef.current?.contains(target) && !target?.closest?.('[role="menu"]')) setOpen(false)
    }
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape') return
      // 菜单开着时 Esc 只关菜单（菜单自己处理），卡片留着。
      if ((event.target as Element | null)?.closest?.('[role="menu"]')) return
      setOpen(false)
      triggerRef.current?.focus()
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open, lecture])

  // Keep the floating card inside the paper and below the sticky header.
  // Rects are in zoomed viewport pixels; the shift is in local CSS pixels.
  useLayoutEffect(() => {
    const card = cardRef.current
    const trigger = triggerRef.current
    const root = rootRef.current
    if (!open || lecture || !card || !trigger || !root) return
    const container = root.closest('.paper-browse-zoom') ?? document.body
    const place = () => {
      // Measure the unanimated root, not the card's entrance transform.
      const zoom = root.getBoundingClientRect().width / (root.offsetWidth || 1) || 1
      const triggerRect = trigger.getBoundingClientRect()
      const bounds = container.getBoundingClientRect()
      const left = Math.max(8, bounds.left + 8)
      const right = Math.min(document.documentElement.clientWidth - 8, bounds.right - 8)
      const chrome = card.offsetWidth - waveWidth
      const width = Math.max(3, Math.min(WAVE_WIDTH[size], Math.floor((right - left) / zoom - chrome)))
      setWaveWidth(width)
      const cardWidth = (chrome + width) * zoom
      const desiredLeft = Math.max(left, Math.min(triggerRect.left - 10 * zoom, right - cardWidth))
      setShift((desiredLeft - triggerRect.left) / zoom + 10)
      setPlacement(triggerRect.top - card.offsetHeight * zoom - 8 < HEADER_CLEARANCE ? 'below' : 'above')
    }
    place()
    const observer = new ResizeObserver(place)
    observer.observe(container)
    observer.observe(card)
    // Text wrapping moves the absolutely positioned trail after resize without
    // resizing the player. Reposition when that host commits its new anchor.
    const trail = root.closest('.ps-text-trail')
    const anchorObserver = new MutationObserver(place)
    if (trail) anchorObserver.observe(trail, { attributes: true, attributeFilter: ['style'] })
    window.addEventListener('resize', place)
    return () => {
      observer.disconnect()
      anchorObserver.disconnect()
      window.removeEventListener('resize', place)
    }
  }, [open, lecture, size, waveWidth])

  // 没播过先拖进度条：录音还没加载，浏览器不报 seeked。
  useEffect(() => {
    const audio = audioRef.current
    if (!audio || lecture) return
    const onMoved = () => {
      const moved = Math.min(duration, Math.max(0, clipPlayer(audio).position() - startSeconds))
      setPosition(moved)
      if (moved > 0) setStarted(true)
    }
    audio.addEventListener(clipMovedEvent, onMoved)
    return () => audio.removeEventListener(clipMovedEvent, onMoved)
  }, [lecture, duration, startSeconds])

  function play() {
    const audio = audioRef.current
    if (!audio) return
    onActivate(audio)
    playListeningAudio(audio)
  }

  function togglePlayback() {
    const audio = audioRef.current
    if (!audio) return
    if (audio.paused) play()
    else audio.pause()
  }

  function changeRate(speed: number) {
    if (audioRef.current) applyListeningRate(audioRef.current, speed, true)
  }

  function onTrigger() {
    if (lecture) { togglePlayback(); return }
    if (open) { setOpen(false); return }
    setShift(0)
    setOpen(true)
    if (audioRef.current?.paused) play()
    else if (audioRef.current) onActivate(audioRef.current)
  }

  return <span ref={rootRef} className="listening-player" data-size={size} data-paper-ui=""
    {...iconMotionInput}
    data-playing={playing || undefined} data-open={!lecture && open || undefined}
    onClick={(event) => event.stopPropagation()}>
    <audio ref={attachAudio} preload="none"
      onLoadStart={() => setCurrentSrc(audioRef.current!.getAttribute('src'))}
      onPlay={() => { setPlaying(true); setStarted(true); onActivate(audioRef.current!) }}
      onPause={() => setPlaying(false)}
      onEnded={() => setPlaying(false)}
      onRateChange={() => { if (!lecture) setRate(audioRef.current!.playbackRate) }}
      onLoadedMetadata={() => {
        const audio = audioRef.current!
        audio.playbackRate = audio.defaultPlaybackRate
      }}
      onTimeUpdate={() => {
        const audio = audioRef.current!
        // Media events still enforce the boundary when background tabs suspend rAF.
        if (stopAtEnd(audio)) return
        if (!playing) setPosition(Math.min(duration, Math.max(0, clipPlayer(audio).position() - startSeconds)))
      }}
      onSeeked={() => {
        if (!lecture) setPosition(Math.min(duration, Math.max(0, clipPlayer(audioRef.current!).position() - startSeconds)))
      }}
    />
    <button ref={triggerRef} type="button" className="listening-player-trigger"
      aria-expanded={lecture ? undefined : open} aria-label={`${label}录音${playing ? '（播放中）' : ''}`} title={`${label}录音`}
      onClick={onTrigger}>
      <Headphones size={16} variant={playing || (!lecture && open) ? 'fill' : 'line'} aria-hidden="true" />
    </button>
    {lecture && error && <span className="listening-player-audio-error" role="alert">录音未能播放，请重试</span>}
    {!lecture && open && <div ref={cardRef} className="listening-player-card" role="group" aria-label={`${label}录音`}
      data-placement={placement} style={{ '--listening-card-shift': `${shift}px` } as CSSProperties}>
      <button type="button" className="listening-player-play" aria-label={playing ? '暂停' : '播放'}
        onClick={togglePlayback}>
        <PlaybackIcon playing={playing} size={14} variant="fill" />
      </button>
      <ListeningProgress key={label} {...{ label, startSeconds, endSeconds, marks, position, started }} width={waveWidth} buffering={phase === 'buffering'}
        readPosition={() => (audioRef.current ? clipPlayer(audioRef.current).position() : startSeconds) - startSeconds}
        onSeek={(seconds) => seekAudio(audioRef.current, startSeconds, endSeconds, seconds)}
        jumpTo={(seconds) => {
          seekAudio(audioRef.current, startSeconds, endSeconds, seconds)
          if (audioRef.current?.paused) play()
        }} />
      <button type="button" className="listening-player-speed" data-label={`${rate}×`}
        data-changed={rate === 1 ? undefined : ''}
        aria-label={`播放速度 ${rate} 倍，点击切换`}
        onClick={() => changeRate(CLICK_NEXT[rate as (typeof RATES)[number]])}
        onKeyDown={(event) => {
          const index = RATES.indexOf(rate as (typeof RATES)[number])
          const step = { ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1 }[event.key]
          if (step === undefined) return
          event.preventDefault()
          const next = RATES[index + step]
          if (next !== undefined) changeRate(next)
        }}>
        <EqbIcon size={20} aria-hidden="true">
          <path d="M4.5 17a8.1 8.1 0 1 1 15 0" />
          <g className="listening-player-needle"
            style={{ transform: `rotate(${NEEDLE_DEGREES[rate as (typeof RATES)[number]]}deg)` }}>
            <path d="M12 14V8.75" />
          </g>
          <circle cx="12" cy="14" r="1.6" fill="currentColor" stroke="none" />
        </EqbIcon>
      </button>
      {/* 只在这份录音真有这台设备能用的省流量音轨时出现：功能开关关着（没有 renditions）时播放条和原来一样宽。 */}
      {dataSaver && saveDataToggleAvailable() && pickListeningRendition(source) ? <Menu label="录音的更多设置" triggerClassName="listening-player-more" triggerSize="md" gapClick={false} items={[{
        key: 'save-data', label: '省流量', checked: saveData,
        // 只在打开时说这条录音要下载多大（规划线程验收：平时不显示大小小字）。
        ...(saveData && activeBytes ? { description: `整卷录音${formatAudioSize(activeBytes)}` } : {}),
        onSelect: () => setSaveDataPreference(!saveData),
      }]} /> : null}
      {error && <span className="listening-player-error" role="alert">录音未能播放，点 ▶ 重试</span>}
    </div>}
  </span>
}

function seekAudio(audio: HTMLAudioElement | null, start: number, end: number, seconds: number) {
  if (!audio) return
  clipPlayer(audio).moveTo(Math.min(end, Math.max(start, start + seconds)))
  audio.dispatchEvent(new Event(listeningPlayerSeekEvent))
}

function ListeningProgress({ label, startSeconds, endSeconds, marks, position, started = true, width, showDuration, buffering, readPosition, onSeek, jumpTo }: {
  label: string
  startSeconds: number
  endSeconds: number
  marks?: Props['marks']
  position: number
  started?: boolean
  width?: number
  showDuration?: boolean
  /** 想放，但录音还没下来。 */
  buffering: boolean
  readPosition: () => number
  onSeek: (seconds: number) => void
  jumpTo: (seconds: number) => void
}) {
  const trackRef = useRef<HTMLSpanElement>(null)
  const [trackWidth, setTrackWidth] = useState(0)
  const [dragPosition, setDragPosition] = useState<number | null>(null)
  const duration = Math.max(0, endSeconds - startSeconds)
  const shownPosition = dragPosition ?? position
  const progress = duration > 0 ? Math.min(1, shownPosition / duration) : 0
  const waveWidth = width ?? trackWidth

  useLayoutEffect(() => {
    if (width !== undefined || !trackRef.current) return
    const track = trackRef.current
    const resize = () => setTrackWidth(track.clientWidth)
    resize()
    const observer = new ResizeObserver(resize)
    observer.observe(track)
    return () => observer.disconnect()
  }, [width])

  function pointerSeconds(event: PointerEvent<HTMLDivElement>) {
    const rect = event.currentTarget.getBoundingClientRect()
    return Math.min(duration, Math.max(0, ((event.clientX - rect.left) / rect.width) * duration))
  }

  function onWaveKey(event: KeyboardEvent<HTMLDivElement>) {
    const step = event.shiftKey ? 15 : 5
    const moves: Record<string, number> = { ArrowLeft: -step, ArrowDown: -step, ArrowRight: step, ArrowUp: step }
    if (event.key in moves) onSeek(readPosition() + moves[event.key])
    else if (event.key === 'Home') onSeek(0)
    else if (event.key === 'End') onSeek(duration)
    else return
    event.preventDefault()
  }

  // Each question segment owns its span of the track; its label is centred
  // over that span, nudged right past the previous label when short adjacent
  // segments crowd together, and dropped only if that nudge would drift too far.
  const toX = (seconds: number) => duration > 0
    ? Math.min(waveWidth, Math.max(0, ((seconds - startSeconds) / duration) * waveWidth)) : 0
  const nowSeconds = startSeconds + shownPosition
  const markItems = (marks ?? []).reduce<{
    items: Array<{ label: string; startSeconds: number; x: number; width: number; showLabel: boolean; labelShift: number; current: boolean }>
    labelEnd: number
  }>((layout, mark) => {
    const x = toX(mark.startSeconds)
    const width = Math.max(4, toX(mark.endSeconds) - x)
    const halfLabel = (mark.label.length * MARK_CHAR_PX) / 2
    const centredLeft = x + width / 2 - halfLabel
    const labelLeft = Math.max(centredLeft, layout.labelEnd + 2)
    const labelShift = labelLeft - centredLeft
    const showLabel = labelShift <= MARK_LABEL_MAX_SHIFT_PX
    const current = (started || dragPosition !== null)
      && nowSeconds >= mark.startSeconds && nowSeconds < mark.endSeconds
    return {
      items: [...layout.items, { ...mark, x, width, showLabel, labelShift, current }],
      labelEnd: showLabel ? labelLeft + halfLabel * 2 : layout.labelEnd,
    }
  }, { items: [], labelEnd: -Infinity }).items
  // Real time spans only: silence/instructions remain empty, never equal divisions.
  // Without segment timestamps the honest fallback is one continuous progress line.
  const lineSpans = (marks?.length ? marks : [{ startSeconds, endSeconds }])
    .map((mark) => ({ x: toX(mark.startSeconds), width: toX(mark.endSeconds) - toX(mark.startSeconds) }))
    .filter((span) => span.width > 0)

  return <>
      <span className="listening-player-track" style={width === undefined ? undefined : { width }} ref={trackRef}>
      {markItems.length > 0 && <span className="listening-player-marks">
        {markItems.map((mark) => <button key={mark.startSeconds} type="button"
          className="listening-player-mark" style={{ left: mark.x, width: mark.width }}
          aria-label={`跳到第 ${mark.label} 题`} aria-current={mark.current ? 'true' : undefined}
          data-label={`第 ${mark.label} 题`} data-current={mark.current || undefined}
          onClick={() => jumpTo(mark.startSeconds - startSeconds)}>
          {mark.showLabel && <span className="listening-player-mark-label" aria-hidden="true"
            style={mark.labelShift > 0 ? { left: mark.labelShift } : undefined}>{mark.label}</span>}
        </button>)}
      </span>}
      <div className="listening-player-progress" role="slider" tabIndex={0}
        aria-label={`${label}播放进度`} aria-valuemin={0} aria-valuemax={Math.round(duration)}
        aria-valuenow={Math.round(shownPosition)} aria-valuetext={`${clock(shownPosition)} / ${clock(duration)}`}
        data-dragging={dragPosition === null ? undefined : ''}
        onKeyDown={onWaveKey}
        onPointerDown={(event) => {
          setDragPosition(pointerSeconds(event))
          try { event.currentTarget.setPointerCapture(event.pointerId) } catch { /* pointer already gone */ }
        }}
        onPointerMove={(event) => {
          if (dragPosition !== null) setDragPosition(pointerSeconds(event))
        }}
        onPointerUp={(event) => {
          if (dragPosition === null) return
          onSeek(pointerSeconds(event))
          setDragPosition(null)
        }}
        onPointerCancel={() => setDragPosition(null)}>
        <>
          <span className="listening-player-line-spans" aria-hidden="true">
            {lineSpans.map((span, index) => <span key={index} className="listening-player-line"
              style={{ left: span.x, width: span.width }} />)}
          </span>
          <span className="listening-player-line-spans listening-player-line-spans--played" aria-hidden="true"
            style={{ clipPath: `inset(0 ${(1 - progress) * 100}% 0 0)` }}>
            {lineSpans.map((span, index) => <span key={index} className="listening-player-line"
              style={{ left: span.x, width: span.width }} />)}
          </span>
          <span className="listening-player-line-head" aria-hidden="true"
            style={{ left: progress * waveWidth }}>
            <span className="listening-player-line-thumb" />
          </span>
        </>
      </div>
      </span>
      <PlayerClock buffering={buffering}>
        {showDuration ? `${clock(shownPosition)} / ${clock(duration)}` : started || dragPosition !== null ? clock(shownPosition) : clock(duration)}
      </PlayerClock>
  </>
}

export function ListeningTransport({ audio, onActivate, sentenceControls, onPlaybackError, precision = false, lead, stage }: {
  audio: HTMLAudioElement | null | undefined
  onActivate: Props['onActivate']
  sentenceControls?: ReactNode
  onPlaybackError?: () => void
  /** 逐句精听键（上一句、回句首、下一句、循环 N 遍、句末停）和键盘操作 ← → ↑ 空格 R。
   *  句子由同一段录音的跟读原文登记（ListeningSentenceFollow），这里只读；没登记句子时不显示。 */
  precision?: boolean
  /** 播放是这一屏的主角（听力练习作答时）：播放键换成大号按钮。primary 雾薄荷（每页一处），strong 墨字。 */
  lead?: 'primary' | 'strong'
  /** 手机做题的底部控制台：上面一行进度，下面一行正中是大圆播放键，左右两格由调用处放键。 */
  stage?: { start?: ReactNode; end?: ReactNode }
}) {
  const range = audio && audioRanges.get(audio)
  const [time, setTime] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [rate, setRate] = useState<number>(1)
  const phase = useClipPhase(audio)
  const error = phase === 'failed'

  useEffect(() => {
    if (!audio) return
    let lastUpdate = -Infinity
    const syncProgress = () => {
      lastUpdate = performance.now()
      setTime(clipPlayer(audio).position())
    }
    const onTimeUpdate = () => {
      if (performance.now() - lastUpdate >= PROGRESS_UPDATE_MS) syncProgress()
    }
    const sync = () => {
      syncProgress()
      setPlaying(!audio.paused)
      setRate(audio.playbackRate)
    }
    const events = ['play', 'pause', 'ended', 'seeked', 'ratechange', 'loadstart', clipMovedEvent] as const
    // 记住的语速：这条录音还没开始播时套上（播放中别人调过的不改）。
    if (audio.paused && audio.currentTime === 0) applyListeningRate(audio, readListeningRate())
    events.forEach(event => audio.addEventListener(event, sync))
    audio.addEventListener('timeupdate', onTimeUpdate)
    sync()
    return () => {
      events.forEach(event => audio.removeEventListener(event, sync))
      audio.removeEventListener('timeupdate', onTimeUpdate)
    }
  }, [audio])

  useEffect(() => {
    if (error) onPlaybackError?.()
  }, [error, onPlaybackError])

  function play() {
    if (!audio) return
    onActivate(audio)
    playListeningAudio(audio)
  }

  function changeRate() {
    if (!audio) return
    applyListeningRate(audio, CLICK_NEXT[rate as (typeof RATES)[number]] ?? 1, true)
  }

  const toggle = () => {
    if (audio && !audio.paused) audio.pause()
    else play()
  }

  return <div className="listening-transport" role="group" aria-label="录音播放控制" data-precision={precision || undefined} data-stage={stage ? '' : undefined}>
    <div className="listening-transport-main">
      {stage ? null : lead ? <Button tone={lead} size="lg" className="listening-transport-lead" disabled={!range} onClick={toggle}
        icon={<PlaybackIcon playing={Boolean(range && playing)} size={16} variant="fill" />}>{range && playing ? '暂停' : '播放'}</Button>
      : <button type="button" className="listening-quiet-control" disabled={!range} onClick={toggle}>
        <PlaybackIcon playing={Boolean(range && playing)} size={16} variant="fill" />
        {range && playing ? '暂停' : '播放'}
      </button>}
      {range && <ListeningProgress key={range.label} {...range} showDuration buffering={phase === 'buffering'}
        position={Math.min(range.endSeconds - range.startSeconds, Math.max(0, time - range.startSeconds))}
        readPosition={() => (audio ? clipPlayer(audio).position() : range.startSeconds) - range.startSeconds}
        onSeek={(seconds) => seekAudio(audio ?? null, range.startSeconds, range.endSeconds, seconds)}
        jumpTo={(seconds) => {
          seekAudio(audio ?? null, range.startSeconds, range.endSeconds, seconds)
          if (audio?.paused) play()
        }} />}
      {range && <button type="button" className="listening-quiet-control listening-transport-speed"
        aria-label={`播放速度 ${rate} 倍，点击切换`}
        onClick={changeRate}>
        {rate}×
      </button>}
    </div>
    {stage && <div className="listening-transport-stage">
      <span>{stage.start}</span>
      <Button tone={lead === 'primary' ? 'primary' : 'solid'} size="pill" disabled={!range} onClick={toggle}
        label={range && playing ? '暂停' : '播放'} icon={<PlaybackIcon playing={Boolean(range && playing)} size={24} variant="fill" />} />
      <span>{stage.end}</span>
    </div>}
    {precision && audio && <SentenceKeys audio={audio} onActivate={onActivate} />}
    {sentenceControls && <div className="listening-transport-secondary">{sentenceControls}</div>}
    {audio && error && !onPlaybackError && <p className="listening-audio-error" role="status">录音未能播放，请重试</p>}
  </div>
}

/** 手机上图标下面的短字（读屏读的是完整的那份，这份不读）。 */
const KeyShort = ({ children }: { children: string }) => <span className="listening-sentence-key-short" aria-hidden="true">{children}</span>

const loopLabel = (total: number) => total === Infinity ? '一直循环' : `循环 ${total} 遍`

/** 键盘上不抢这些地方的键：输入框（听写）、可编辑区、滑块（进度条自己用方向键）、打开着的对话框里。 */
function keyBelongsElsewhere(event: globalThis.KeyboardEvent) {
  if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.isComposing) return true
  const target = event.target as HTMLElement | null
  if (!target || !(target instanceof HTMLElement)) return false
  if (target.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"], [role="slider"], [role="dialog"], dialog')) return true
  // 空格在键上就是按那个键。
  return event.key === ' ' && Boolean(target.closest('button, a, summary, [role="button"]'))
}

/** 逐句精听：一排键，宽屏带字、窄屏只留图标（读屏名字照旧）；键盘 ← → ↑ 空格 R。 */
function SentenceKeys({ audio, onActivate }: {
  audio: HTMLAudioElement
  onActivate: Props['onActivate']
}) {
  const { controller, state } = useSentencePlayback(audio)
  const ready = Boolean(controller?.sentences.length)
  const total = state.loop?.total ?? 0

  const act = useCallback((run: () => void) => {
    onActivate(audio)
    run()
    // 让跟读原文跟上（它听这个事件重新跟随）。
    audio.dispatchEvent(new Event(listeningPlayerSeekEvent))
  }, [audio, onActivate])

  // 页面藏起来时（切走、锁屏）退出「一直循环」，回来不会还在原地打转。
  useEffect(() => {
    if (!controller) return
    const onHidden = () => { if (document.hidden && controller.state.loop?.total === Infinity) controller.stopLoop() }
    document.addEventListener('visibilitychange', onHidden)
    return () => document.removeEventListener('visibilitychange', onHidden)
  }, [controller])

  useEffect(() => {
    if (!controller || !ready) return
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (keyBelongsElsewhere(event)) return
      const key = event.key.length === 1 ? event.key.toLowerCase() : event.key
      if (key === ' ') {
        if (audio.paused) act(() => playListeningAudio(audio))
        else audio.pause()
      } else if (key === 'ArrowLeft') act(() => controller.previous())
      else if (key === 'ArrowRight') act(() => controller.next())
      else if (key === 'ArrowUp') act(() => controller.restart())
      else if (key === 'r') controller.cycleLoop()
      else return
      event.preventDefault()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [audio, controller, ready, act])

  if (!controller || !ready) return null
  const atFirst = state.current <= 0
  const atLast = state.current >= controller.sentences.length - 1
  return <div className="listening-sentence-keys" role="group" aria-label="逐句精听">
    <Tooltip content="上一句 · 快捷键 ←" placement="top">
      <Button size="sm" tone="subtle" icon={<ChevronLeft size={16} aria-hidden="true" />} disabled={atFirst}
      aria-keyshortcuts="ArrowLeft" onClick={() => act(() => controller.previous())}>
      <span className="listening-sentence-key-label">上一句</span><KeyShort>上一句</KeyShort>
    </Button>
    </Tooltip>
    <Tooltip content="回到本句开头 · 快捷键 ↑" placement="top">
      <Button size="sm" tone="subtle" icon={<RotateCcw size={16} aria-hidden="true" />} disabled={state.current < 0}
      aria-keyshortcuts="ArrowUp" onClick={() => act(() => controller.restart())}>
      <span className="listening-sentence-key-label">本句开头</span><KeyShort>句首</KeyShort>
    </Button>
    </Tooltip>
    <Tooltip content="下一句 · 快捷键 →" placement="top">
      <Button size="sm" tone="subtle" icon={<ChevronRight size={16} aria-hidden="true" />} disabled={atLast}
      aria-keyshortcuts="ArrowRight" onClick={() => act(() => controller.next())}>
      <span className="listening-sentence-key-label">下一句</span><KeyShort>下一句</KeyShort>
    </Button>
    </Tooltip>
    <Tooltip content="单句循环：关 → 3 遍 → 5 遍 → 一直 · 快捷键 R" placement="top">
      <Button size="sm" tone="subtle" icon={<RefreshCw size={16} variant={total > 0 ? 'fill' : 'line'} aria-hidden="true" />} selected={total > 0} aria-pressed={total > 0}
      aria-keyshortcuts="R"
      data-loop={total ? (total === Infinity ? '∞' : total) : undefined}
      onClick={() => controller.cycleLoop(LOOP_STEPS)}>
      <span className="listening-sentence-key-label">{total ? loopLabel(total) : '单句循环'}</span><KeyShort>循环</KeyShort>
    </Button>
    </Tooltip>
    <Tooltip content="每句读完自动停" placement="top">
      <Button size="sm" tone="subtle" icon={<PauseCircle size={16} variant={state.autoStop ? 'fill' : 'line'} aria-hidden="true" />} selected={state.autoStop} aria-pressed={state.autoStop}
      onClick={() => controller.toggleAutoStop()}>
      <span className="listening-sentence-key-label">句末停</span><KeyShort>句末停</KeyShort>
    </Button>
    </Tooltip>
    <span className="visually-hidden" aria-live="polite">{total ? `${loopLabel(total)}，已听 ${state.loop?.played ?? 0} 遍` : ''}</span>
  </div>
}
