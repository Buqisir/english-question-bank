import './listeningPlayer.css'
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react'
import { QuestionMark, type QuestionMarkSegment } from '../paper-intelligence/QuestionMark'
import type { ListeningSentence } from '../../domain/listeningAnalysis'
import { Check } from '../../icons'
import { PlaybackIcon } from '../../icons/MotionIcons'
import { paperSurfaceTokens } from '../../../../shared/papersurface/tokens.mjs'
import { clipMovedEvent, clipPlayer } from './clipPlayer'
import { ListeningTransport, listeningPlayerSeekEvent } from './ListeningSegmentPlayer'
import { useSentencePlayback } from './sentencePlayback'
import { TranscriptLongSentence, TranscriptLongSentenceSpace, TranscriptMarkedRow, type TranscriptLongSentences } from './long-sentences/TranscriptLongSentence.tsx'
import { TranscriptCardWords } from './reading-cards/TranscriptCardMarks.tsx'
import type { TranscriptCards } from './reading-cards/transcriptCards.ts'
import { ConnectedSpeechExplanation, ConnectedSpeechLegend, MarkedSentence, TranscriptMarksInfo } from '../../shared-ui/ConnectedSpeechMarks'
import { describeMarks, marksAtWord, useConnectedSpeechLayer,
  type ConnectedSpeechMark, type ConnectedSpeechMarks, type TranscriptMarkHit } from '../../shared-ui/connectedSpeechMarkRules'

/** 整句的字，带答题依据的标色。 */
function plainText(text: string, runs: QuestionMarkSegment[] | undefined) {
  return runs?.some((run) => run.clue) ? runs.map((run, part) => <QuestionMark key={part} segment={run} />) : text
}

function sentenceStart(sentence: ListeningSentence, repeating: boolean) {
  return (repeating ? sentence.passes[1] ?? sentence.passes[0] : sentence.passes[0]).start
}

function sentenceEnd(sentences: ListeningSentence[], index: number, repeating: boolean) {
  const sentence = sentences[index]
  return (repeating ? sentence.passes[1] ?? sentence.passes[0] : sentence.passes[0]).end
}

export function scrollListeningTarget(target: Element, block: ScrollLogicalPosition) {
  const panel = target.closest<HTMLElement>('.paper-browse-lecture-panel')
  if (!panel || !['auto', 'scroll'].includes(getComputedStyle(panel).overflowY)) {
    target.scrollIntoView({ block, behavior: 'instant' })
    return
  }
  const row = target.getBoundingClientRect()
  const top = panel.getBoundingClientRect().top + panel.clientTop
  const bottom = top + panel.clientHeight
  if (block === 'nearest' && row.top >= top && row.bottom <= bottom) return
  const offset = block === 'center' ? (panel.clientHeight - row.height) / 2
    : block === 'start' ? Number.parseFloat(getComputedStyle(target).scrollMarginBlockStart)
    : row.top < top ? 0 : panel.clientHeight - row.height
  panel.scrollBy({ top: row.top - top - offset, behavior: 'instant' })
}

// Signature motion (DESIGN.md §6): the scroll may exceed 300 ms so readers
// can track the same line of text.
const FOLLOW_BEAT_MS = 150
const FOLLOW_MIN_MS = 620
const FOLLOW_MAX_MS = 880
const FOLLOW_PER_LINE_MS = 100
const FOLLOW_TAIL = 0.6
const FOLLOW_FOCUS = 0.38
const MAX_ANIMATION_FRAME_MS = 34
const readingInset = 0.08
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))

function curveParameter(progress: number, x1: number, x2: number) {
  // Solve x for the requested cubic Bézier, then sample y at the same t.
  let low = 0
  let high = 1
  for (let i = 0; i < 16; i++) {
    const t = (low + high) / 2
    const inverse = 1 - t
    const x = 3 * inverse * inverse * t * x1 + 3 * inverse * t * t * x2 + t ** 3
    if (x < progress) low = t
    else high = t
  }
  const t = (low + high) / 2
  return t
}

type FollowCurve = { x1: number; x2: number; control: number; distance: number }

function sampleFollowCurve(curve: FollowCurve, progress: number, duration: number) {
  const { x1, x2, control, distance } = curve
  if (progress === 0) return { offset: 0, velocity: control / (x1 * duration) }
  if (progress === 1) return { offset: distance, velocity: 0 }
  const t = curveParameter(progress, x1, x2)
  const rest = 1 - t
  // Cubic Hermite in Bézier form, with zero velocity at the destination.
  const offset = 3 * rest * rest * t * control + t * t * (3 - 2 * t) * distance
  const dx = rest * rest * x1 + 2 * rest * t * (x2 - x1) + t * t * (1 - x2)
  const dy = rest * rest * control + 2 * rest * t * (distance - control)
  return { offset, velocity: dy / (dx * duration) }
}

// A container may move the focus line with --listening-follow-focus (a 0–1
// ratio), e.g. the phone sheet keeps the current line higher.
function sentenceFocusTop(row: HTMLElement, height: number) {
  const bounds = row.getBoundingClientRect()
  const english = row.querySelector('.listening-follow-sentence')?.getBoundingClientRect() ?? bounds
  const scroller = row.closest<HTMLElement>('.listening-follow-lines')
  const ratio = scroller ? Number.parseFloat(getComputedStyle(scroller).getPropertyValue('--listening-follow-focus')) : Number.NaN
  return english.top - bounds.top + english.height / 2 - height * (Number.isFinite(ratio) ? ratio : FOLLOW_FOCUS)
}

const noSentences: ListeningSentence[] = []

export function ListeningSentenceFollow({ sentences = noSentences, marks, audio, onActivate, onQuestion, reviewedSentence, children,
  precision = false, connected: connectedMarks, cues = false, renderLookup,
  transcriptCollapsed = false, onShowTranscript, onLookupWord, longSentences, longSwitch, cards }: {
  sentences?: ListeningSentence[]
  /** Per sentence, its text cut into question-mark runs (shared/analysis/questionMarks.mjs). */
  marks?: QuestionMarkSegment[][]
  audio?: HTMLAudioElement | null
  onActivate: (audio: HTMLAudioElement) => void
  onQuestion: (question: number) => void
  reviewedSentence: { index: number } | null
  children?: ReactNode
  /** 题本页：播放条带逐句精听键（上一句、回句首、下一句、循环 N 遍、句末停）和键盘操作。整卷页讲评栏不开，保持原样。 */
  precision?: boolean
  /** 连读弱读标注（GET /api/listening-connected-speech），按句 id。没有就不显示这一层。 */
  connected?: ConnectedSpeechMarks
  /** 标出转折和否定词。 */
  cues?: boolean
  /** 逐句录音稿里选词查词（词典点词线程的 useTextWordLookup）；host 是逐句录音稿的滚动容器。 */
  renderLookup?: (host: RefObject<HTMLElement | null>) => ReactNode
  /** 投屏先藏后显：录音稿先收着（行仍挂着，只是藏起来，跟读和滚动的 ref 不变）。 */
  transcriptCollapsed?: boolean
  onShowTranscript?: () => void
  /** 连读说明行里的「查这个词」：点在带连读标记的词上只出说明，查词由这个键打开（点词查词给 open(word)）。 */
  onLookupWord?: (word: string) => void
  /** 长难句的小笔和分析卡（BUB-723）。不给就没有。 */
  longSentences?: TranscriptLongSentences
  /** 手机上「长难句」开关放在录音稿标题旁：那时栏头没有工具。 */
  longSwitch?: ReactNode
  /** 小卡（BUB-818）：标记跟在句子里的词组后面。不给就没有。 */
  cards?: TranscriptCards
}) {
  const [current, setCurrent] = useState(-1)
  const { controller, state: playback } = useSentencePlayback(audio, sentences)
  const loop = Boolean(playback.loop)
  const [markHit, setMarkHit] = useState<TranscriptMarkHit | null>(null)
  /** 点句子前的播放状态：这一下若是双击的第一下，第二下来时还原。 */
  const firstClick = useRef<{ paused: boolean; time: number; markHit: TranscriptMarkHit | null } | null>(null)
  const [layerShown, setLayerShown] = useConnectedSpeechLayer()
  const hasConnected = Boolean(connectedMarks && Object.values(connectedMarks).some(list => list.length))
  const connected = hasConnected && layerShown ? connectedMarks : undefined
  const describedBy = useId()
  const [following, setFollowing] = useState(true)
  const [focused, setFocused] = useState(false)
  const follows = useRef(true)
  const list = useRef<HTMLDivElement>(null)
  const jumpToCurrent = useRef<() => void>(() => {})
  const repeatStart = sentences[0]?.passes[1]?.start ?? Infinity

  const findLong = longSentences?.find
  const longOf = useMemo(() => sentences.map(sentence => findLong?.(sentence.en) ?? null), [findLong, sentences])

  const setFollow = useCallback((enabled: boolean) => {
    follows.current = enabled
    setFollowing(enabled)
  }, [])

  const positionList = useCallback((top: number) => {
    const scroller = list.current
    if (!scroller) return
    scroller.scrollTop = top
  }, [])

  useLayoutEffect(() => {
    positionList(0)
  }, [audio, sentences, positionList])

  useLayoutEffect(() => {
    const scroller = list.current
    const last = scroller?.lastElementChild as HTMLElement | null
    if (!scroller || !last) return
    const measure = () => {
      const height = scroller.clientHeight
      scroller.style.paddingBottom = `${Math.max(0, height + sentenceFocusTop(last, height) - last.offsetHeight)}px`
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(scroller, { box: 'border-box' })
    observer.observe(last)
    return () => observer.disconnect()
  }, [sentences])

  useEffect(() => {
    const scroller = list.current
    if (!audio || !controller || !scroller || !sentences.length) return
    const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)')
    let frame = 0
    let animTime = 0
    let lastFrameTime: number | undefined
    let lastAudioTime: number | undefined
    let lastIndex = -1
    let lastRepeating = false
    let focusTimeout: number | undefined
    let motion: { from: number; index: number; start: number; duration: number; automatic: boolean; curve: FollowCurve } | null = null
    let pending: { index: number; start: number } | null = null
    const center = (index: number) => {
      const row = scroller.children[index] as HTMLElement | undefined
      if (!row) return scroller.scrollTop
      const top = row.offsetTop + sentenceFocusTop(row, scroller.clientHeight)
      return Math.max(0, Math.min(top, scroller.scrollHeight - scroller.clientHeight))
    }
    const startMotion = (index: number, now: number, automatic: boolean) => {
      const to = center(index)
      if (motion?.index === index && to === motion.from + motion.curve.distance) {
        motion.automatic = automatic
        return
      }
      let from = scroller.scrollTop
      let velocity = 0
      if (motion) {
        const sample = sampleFollowCurve(motion.curve, clamp((now - motion.start) / motion.duration, 0, 1), motion.duration)
        from = motion.from + sample.offset
        velocity = sample.velocity
      }
      const distance = to - from
      if (!distance && !velocity) return
      const english = scroller.children[index].querySelector('.listening-follow-sentence')!
      const lineHeight = Number.parseFloat(getComputedStyle(english).lineHeight)
      const duration = clamp(FOLLOW_MIN_MS + FOLLOW_PER_LINE_MS * Math.max(0, Math.abs(distance) / lineHeight - 2),
        FOLLOW_MIN_MS, FOLLOW_MAX_MS)
      const x2 = 0.2 - FOLLOW_TAIL * 0.12 * (duration - FOLLOW_MIN_MS) / (FOLLOW_MAX_MS - FOLLOW_MIN_MS)
      // The first control point sets the exact incoming velocity. For a close
      // forward target, shorten its time coordinate to keep all points monotonic.
      const x1 = velocity * distance > 0 ? Math.min(0.4, Math.abs(distance / (velocity * duration))) : 0.4
      motion = { from, index, start: now, duration, automatic,
        curve: { x1, x2, control: velocity * x1 * duration, distance } }
    }
    const isShortAndVisible = (index: number) => {
      const { start, end } = sentences[index].passes[0]
      if (end - start >= 1) return false
      const row = scroller.children[index] as HTMLElement
      const top = row.offsetTop - scroller.scrollTop
      const height = scroller.clientHeight
      return top >= height * readingInset && top + row.offsetHeight <= height * (1 - readingInset)
    }
    const sync = (now: number, jump = false) => {
      // 单句循环由 sentencePlayback 执行（跳回句首、数遍数），这里只让跟读停在循环的那句上。
      const target = controller.state.loop && sentences[controller.state.loop.index] ? controller.state.loop.index : -1
      const reportedTime = audio.currentTime
      const rollback = !jump && !audio.seeking && lastAudioTime !== undefined
        && reportedTime < lastAudioTime && lastAudioTime - reportedTime < 0.5
      // Keep the last accepted time until playback catches up or a seek resets it.
      const time = rollback ? lastAudioTime! : reportedTime
      lastAudioTime = time
      const repeating = time + 0.025 >= repeatStart
      const leading = controller.leadIndex(time)
      const index = target >= 0 ? target
        : leading >= 0 && sentences[leading] ? leading
        : sentences.findLastIndex((sentence) => sentenceStart(sentence, repeating) <= time + 0.025)
      if (index < 0 || !follows.current) {
        pending = null
        motion = null
      } else if (reducedMotion.matches) {
        if (jump || (!audio.paused && index !== lastIndex) || motion || pending) positionList(center(index))
        pending = null
        motion = null
      } else {
        if (jump || (!audio.paused && (index < lastIndex || repeating !== lastRepeating))) {
          pending = null
          startMotion(index, now, false)
        } else {
          if (index !== lastIndex && !audio.paused) {
            const short = isShortAndVisible(index)
            pending = short ? null : { index, start: now }
            if (short && motion?.automatic) motion = null
          }
          if (audio.paused || (target < 0 && time >= sentenceEnd(sentences, index, repeating))) {
            pending = null
            if (motion?.automatic) motion = null
          }
          if (pending && now - pending.start >= FOLLOW_BEAT_MS) {
            startMotion(pending.index, now, true)
            pending = null
          }
        }
        if (motion) {
          const progress = clamp((now - motion.start) / motion.duration, 0, 1)
          const { offset } = sampleFollowCurve(motion.curve, progress, motion.duration)
          positionList(motion.from + offset)
          if (progress === 1) motion = null
        }
      }
      if (index !== lastIndex) setCurrent(index)
      lastIndex = index
      lastRepeating = repeating
      if (!audio.paused || motion) {
        lastFrameTime ??= performance.now()
        frame = requestAnimationFrame(onFrame)
      } else {
        lastFrameTime = undefined
      }
    }
    const onFrame = (timestamp: number) => {
      frame = 0
      const elapsed = clamp(timestamp - (lastFrameTime ?? timestamp), 0, MAX_ANIMATION_FRAME_MS)
      lastFrameTime = Math.max(timestamp, lastFrameTime ?? timestamp)
      animTime += elapsed
      sync(animTime)
    }
    const update = (jump = false) => {
      cancelAnimationFrame(frame)
      frame = 0
      sync(animTime, jump)
    }
    const onPlay = () => {
      window.clearTimeout(focusTimeout)
      setFocused(true)
      update()
    }
    const onPause = () => {
      window.clearTimeout(focusTimeout)
      focusTimeout = window.setTimeout(() => setFocused(false), 300)
      update()
    }
    const onPlayerSeek = () => {
      setFollow(true)
      update(true)
    }
    const onMediaUpdate = () => { if (!frame) update() }
    const onSeeking = () => {
      lastAudioTime = undefined
    }
    const playbackEvents = ['timeupdate', 'seeked', clipMovedEvent] as const
    audio.addEventListener('play', onPlay)
    audio.addEventListener('pause', onPause)
    audio.addEventListener('ended', onPause)
    audio.addEventListener('seeking', onSeeking)
    playbackEvents.forEach(event => audio.addEventListener(event, onMediaUpdate))
    audio.addEventListener(listeningPlayerSeekEvent, onPlayerSeek)
    const unsubscribe = controller.subscribe(() => { if (!frame) update() })
    jumpToCurrent.current = () => update(true)
    setCurrent(-1)
    setFocused(!audio.paused)
    update()
    return () => {
      cancelAnimationFrame(frame)
      window.clearTimeout(focusTimeout)
      audio.removeEventListener('play', onPlay)
      audio.removeEventListener('pause', onPause)
      audio.removeEventListener('ended', onPause)
      audio.removeEventListener('seeking', onSeeking)
      playbackEvents.forEach(event => audio.removeEventListener(event, onMediaUpdate))
      audio.removeEventListener(listeningPlayerSeekEvent, onPlayerSeek)
      unsubscribe()
      jumpToCurrent.current = () => {}
    }
  }, [audio, controller, sentences, repeatStart, positionList, setFollow])

  useEffect(() => {
    const row = reviewedSentence && list.current?.children[reviewedSentence.index] as HTMLElement | undefined
    if (!row) return
    setFollow(false)
    const scroller = list.current
    if (scroller) {
      positionList(row.offsetTop + sentenceFocusTop(row, scroller.clientHeight))
      scrollListeningTarget(scroller, 'nearest')
    }
    row.querySelector('button')?.focus({ preventScroll: true })
    // 底色闪一下再淡掉，告诉老师刚才点的是哪一句。只变颜色，减少动态效果时照常（motion.css：颜色变化不算「动」）。
    const duration = Number.parseFloat(getComputedStyle(row).getPropertyValue('--motion-fast'))
    const flash = row.animate([{ backgroundColor: 'var(--eqb-color-state-selected)' }, {}], {
      duration,
      delay: 480, fill: 'backwards',
    })
    return () => flash.cancel()
  }, [reviewedSentence, positionList, setFollow])

  function playSentence(index: number) {
    if (!audio || !controller) return
    onActivate(audio)
    setFollow(true)
    controller.play(index)
    jumpToCurrent.current()
  }

  function toggleLoop() {
    if (!controller) return
    controller.cycleLoop([0, Infinity])
    jumpToCurrent.current()
  }

  // 点了一处连读：只播那一小段（一个词上有几处就播它们合起来那段），原文上方出说明。
  function playMarks(marks: ConnectedSpeechMark[]) {
    const times = marks.flatMap(mark => mark.at ?? [])
    if (!audio || !controller || !times.length) return
    onActivate(audio)
    controller.playClip(Math.min(...times), Math.max(...times))
  }

  function undoFirstClick() {
    const before = firstClick.current
    firstClick.current = null
    if (!before || !audio) return
    if (before.paused) audio.pause()
    clipPlayer(audio).moveTo(before.time)
    setMarkHit(before.markHit)
  }

  function showMarks(hit: TranscriptMarkHit, play: boolean) {
    setMarkHit(hit)
    if (play) playMarks(hit.marks)
  }

  const heading = <h6>录音稿{precision && <TranscriptMarksInfo sentences={sentences.map(sentence => sentence.en)} runs={marks}
        connected={connected} cues={cues} />}</h6>

  return <>
    {precision ? <ListeningTransport audio={audio} onActivate={onActivate} precision={sentences.length > 0} />
    : <ListeningTransport audio={audio} onActivate={onActivate} sentenceControls={sentences.length ? <>
      <button className="listening-quiet-control" type="button" disabled={!audio || current <= 0} onClick={() => playSentence(current - 1)}>上一句</button>
      <button className="listening-quiet-control" type="button" disabled={!audio || current >= sentences.length - 1} onClick={() => playSentence(current + 1)}>下一句</button>
      <button className="listening-quiet-control" type="button" disabled={!audio} aria-pressed={loop} onClick={toggleLoop}>
        {loop && <Check size={16} aria-hidden />}单句循环
      </button>
    </> : undefined} />}
    {sentences.length > 0 && <section className="listening-transcript" aria-label="录音稿">
      {!transcriptCollapsed && longSwitch ? <div className="listening-transcript-head">{heading}{longSwitch}</div> : heading}
      {transcriptCollapsed && <button type="button" className="listening-quiet-control" onClick={onShowTranscript}>显示录音稿</button>}
      {!transcriptCollapsed && hasConnected && connectedMarks && (markHit && connected
        ? <ConnectedSpeechExplanation hit={markHit} onPlay={(mark) => playMarks([mark])} onClose={() => setMarkHit(null)}
          onLookup={onLookupWord} />
        : <ConnectedSpeechLegend marks={connectedMarks} shown={layerShown} onShownChange={(shown) => { setLayerShown(shown); setMarkHit(null) }} />)}
      <div className="listening-follow-lines" ref={list} tabIndex={0} role="region" aria-label="逐句录音稿" hidden={transcriptCollapsed}
        data-focused={focused || undefined} data-auto-follow={focused && following || undefined}
        onWheel={(event) => { if (event.deltaY) setFollow(false) }}
        onTouchMove={() => setFollow(false)}
        onPointerDown={(event) => {
          const scroller = event.currentTarget
          const gutterStart = scroller.getBoundingClientRect().left + scroller.clientWidth
          if (event.target === scroller && event.clientX >= gutterStart) setFollow(false)
        }}
        onKeyDown={(event) => {
          // A focus change can scroll the list without a scroll gesture.
          // Suspend only on keys that actually request scrolling.
          if (!event.defaultPrevented && (['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End'].includes(event.key)
            || (event.key === ' ' && event.target === event.currentTarget))) setFollow(false)
        }}>
        {sentences.map((sentence, index) => {
          const questionNumbers = sentence.questionNumbers ?? []
          const previous = sentences[index - 1]
          const speakerChange = previous?.speaker !== sentence.speaker
          const cardSpots = !precision && cards && !transcriptCollapsed ? cards.find(sentence) : []
          const words = cards && cardSpots.length
            ? <TranscriptCardWords sentence={sentence} runs={marks?.[index]} spots={cardSpots}
              cards={{ ...cards, onToggle: input => { setFollow(false); cards.onToggle(input) } }} />
            : <span aria-hidden>{plainText(sentence.en, marks?.[index])}</span>
          const long = !precision && longSentences?.marksShown && !transcriptCollapsed ? longOf[index] : null
          return <div key={sentence.id} className="listening-follow-line" data-sentence-id={sentence.id}
            data-speaker-change={previous && speakerChange ? true : undefined}
            data-speaker-long={speakerChange && (sentence.speaker?.length ?? 0) > 2 ? true : undefined}
            data-distance={current < 0 ? undefined : Math.min(4, Math.abs(index - current))}
            data-playable={audio ? '' : undefined} aria-current={audio && current === index ? 'true' : undefined}>
            <span className="listening-follow-speaker" style={{ fontFamily: paperSurfaceTokens.paperFontStack }}>
              {speakerChange && sentence.speaker && `${sentence.speaker}:`}
            </span>
            <div>
              {precision ? <span className="listening-follow-text">
                <button type="button" className="listening-follow-play" disabled={!audio}
                  aria-label={`播放第 ${index + 1} 句`} aria-describedby={`${describedBy}-${index}`} onClick={() => playSentence(index)}>
                  <PlaybackIcon playing={false} size={12} variant="fill" />
                </button>
                {/* 文字可以选中（点词查词）；没选中东西时点一下照旧播这句，点在连读标记的词上只播那一处。 */}
                <span className="listening-follow-sentence" lang="en" data-playable={audio ? '' : undefined}
                  style={{ fontFamily: paperSurfaceTokens.paperFontStack }}
                  onClick={(event) => {
                    if (!audio) return
                    // 双击选词：第二下到来时撤回第一下（停播、回到原位置、说明行复原），只留下选中的词。
                    if (event.detail >= 2) { undoFirstClick(); return }
                    if (!window.getSelection()?.isCollapsed) return
                    firstClick.current = { paused: audio.paused, time: audio.currentTime, markHit }
                    const list = connected?.[sentence.id]
                    const atom = list?.length ? (event.target as Element).closest?.('[data-at]') : null
                    const found = atom && list ? marksAtWord(sentence.en, list, Number(atom.getAttribute('data-at'))) : null
                    if (found?.marks.length) showMarks({ sentence: sentence.en, sentenceId: sentence.id, ...found }, true)
                    else playSentence(index)
                  }}>
                  <MarkedSentence text={sentence.en} runs={marks?.[index]} connected={connected?.[sentence.id]} cues={cues}
                    active={markHit?.sentenceId === sentence.id ? markHit : null} />
                </span>
              </span> : long && longSentences ? <TranscriptLongSentence key={long.id} sentence={long} text={sentence.en} zh={sentence.zh}
                fontFamily={paperSurfaceTokens.paperFontStack} disabled={!audio} onPlay={() => playSentence(index)}
                long={{ ...longSentences, onToggle: input => { setFollow(false); longSentences.onToggle(input) } }}>
                {words}
              </TranscriptLongSentence> : cardSpots.length ? <TranscriptMarkedRow text={sentence.en} zh={sentence.zh}
                fontFamily={paperSurfaceTokens.paperFontStack} disabled={!audio} onPlay={() => playSentence(index)}>
                {words}
                {longOf[index] && <TranscriptLongSentenceSpace />}
              </TranscriptMarkedRow> : <button className="listening-follow-sentence" type="button" lang="en" disabled={!audio}
                aria-description={sentence.zh} style={{ fontFamily: paperSurfaceTokens.paperFontStack }}
                onClick={() => playSentence(index)}>
                {plainText(sentence.en, marks?.[index])}
                {!precision && longOf[index] && <TranscriptLongSentenceSpace />}
              </button>}
              {precision && <span id={`${describedBy}-${index}`} className="visually-hidden">
                {[sentence.zh, connected?.[sentence.id]?.length && `本句标记：${describeMarks(sentence.en, connected[sentence.id])}`]
                  .filter(Boolean).join('。')}
              </span>}
              {connected?.[sentence.id]?.length && (current === index || markHit?.sentenceId === sentence.id) ? <button type="button" className="listening-quiet-control ts-sentence-marks"
                aria-pressed={markHit?.sentenceId === sentence.id && !markHit.word}
                onClick={() => showMarks({ sentence: sentence.en, sentenceId: sentence.id, marks: connected[sentence.id] }, false)}>
                本句连读 {connected[sentence.id].length}
              </button> : null}
              {questionNumbers.length > 0 && <span className="listening-follow-evidence">
                {questionNumbers.map((question) => <button key={question} type="button" className="listening-quiet-control"
                  onClick={() => { setFollow(false); onQuestion(question) }}>第 {question} 题</button>)}
              </span>}
              {sentence.zh && <p className="listening-follow-translation">{sentence.zh}</p>}
            </div>
          </div>
        })}
      </div>
      {renderLookup?.(list)}
    </section>}
    {!following && audio && current >= 0 && <div className="listening-follow-return">
      <button type="button" className="listening-quiet-control" onClick={() => {
        const scroller = list.current
        if (scroller) {
          scrollListeningTarget(scroller, 'nearest')
          scroller.focus({ preventScroll: true })
        }
        setFollow(true)
        jumpToCurrent.current()
      }}>回到当前句</button>
    </div>}
    {children}
  </>
}
