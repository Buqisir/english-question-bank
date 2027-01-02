import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { paperName } from '../../../../shared/paper-title/shortPaperTitle.mjs'
import { refreshSession } from '../../auth/session'
import { AppTopbar, type AppTopbarNav } from '../../components/AppTopbar'
import { ChevronLeft, ChevronRight } from '../../icons'
import { Button } from '../../shared-ui/Button'
import { ChipToggle } from '../../shared-ui/Chip'
import { EmptyState } from '../../shared-ui/EmptyState'
import { InfoButton } from '../../shared-ui/InfoButton'
import { Notice } from '../../shared-ui/Notice'
import { MySpaceBackLink } from '../my-space/MySpaceBackLink'
import { pageColumnProps } from '../../shared-ui/pageColumnProps.ts'
import { Row, RowList } from '../../shared-ui/Row'
import { RowListSkeleton } from '../../shared-ui/RowListSkeleton'
import { Skeleton, SkeletonGate } from '../../shared-ui/Skeleton'
import { surfaceProps } from '../../shared-ui/surfaceProps.ts'
import { NotebookError, readMistakeMaterial, readNotebook } from '../listening-notebook/api'
import { isMaterialEntry, materialHeading, practiceUnits, segmentHeading, type MaterialEntry } from '../listening-notebook/practiceUnits'
import { clipPlayer } from '../paper-browse/clipPlayer'
import { ListeningTransport, playListeningAudio, registerListeningRange } from '../paper-browse/ListeningSegmentPlayer'
import { useSaveData } from '../paper-browse/listeningAudioSource'
import { ListeningSentenceFollow } from '../paper-browse/ListeningSentenceFollow'
import { useMediaSession, type MediaSessionTrack } from '../paper-browse/useMediaSession'
import '../listening-notebook/listeningNotebook.css'
import { readAttemptedKeys, readRecentMaterials, recordReplaySession } from './api'
import { usePhone } from '../listening-notebook/phone/historyLayer'
import './listeningToday.css'
import '../listening-notebook/phone/listeningPhone.css'

/**
 * 伴听连播（听力题本后续规划 E 部分）：把题本里或做过的材料连着听，通勤、睡前、流量少的时候用。
 * - 只放做过题的材料，免得提前听到还没做的题；原文默认遮住，想看再打开。
 * - 一个 <audio> 连着换段：同一套卷换段只跳时间，换卷才换录音地址（iOS 锁屏时换地址最容易断，见 useMediaSession）。
 * - 锁屏、耳机线控走 Media Session：上一段、下一段、播放暂停、前后跳。
 * - 「只听第一遍」：录音里读两遍的材料，第一遍读完就接下一段。
 * 参考：web.dev Media Session 的 playlist 示例（一个 audio 换 src）、AntennaPod 的队列和连续播放、
 * asbplayer 的遮字幕听（上一轮调研）。
 */

/** failed：这段打不开（不在了、放不了）。offline：没连上，网好了再取就行。 */
type Fetched = MaterialEntry[] | 'failed' | 'offline'

class Unplayable extends Error {}

/** 服务器说没有、或给的放不了，才算这段坏了；别的（断网、断在半路、网关 5xx）都是没连上。 */
function missed(error: unknown): 'failed' | 'offline' {
  return error instanceof Unplayable || (error instanceof NotebookError && error.status < 500) ? 'failed' : 'offline'
}

type Track = {
  key: string
  title: string
  detail: string
  load: () => Promise<MaterialEntry[]>
}

type Props = {
  userId: string | undefined
  notebookId: string | null
  shellNav: AppTopbarNav
  onBack: () => void
  onBrowse: () => void
}

const ONE_PASS_KEY = 'eqb-listening-replay-one-pass-v1'

function readOnePass() {
  // 默认只听第一遍；关掉过才记成 '0'。
  try { return window.localStorage.getItem(ONE_PASS_KEY) !== '0' } catch { return true }
}

/** 这段要播到哪：只听第一遍时，到最后一句第一遍读完（多留半秒）。 */
function rangeOf(entries: MaterialEntry[], onePass: boolean) {
  const { audio } = entries[0]
  const sentences = entries[0].material?.segmentId === audio.segmentId ? entries[0].material.sentences ?? [] : []
  const firstPassEnd = Math.max(...sentences.map(sentence => sentence.passes[0]?.end ?? 0))
  const hasSecond = sentences.some(sentence => sentence.passes[1])
  const end = onePass && hasSecond && firstPassEnd > audio.startSeconds ? Math.min(audio.endSeconds, firstPassEnd + 0.5) : audio.endSeconds
  return { source: audio, startSeconds: audio.startSeconds, endSeconds: end }
}

function useTracks(userId: string | undefined, notebookId: string | null) {
  const [state, setState] = useState<{ title: string; tracks: Track[] } | { error: true } | null>(null)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (!userId) return
    const controller = new AbortController()
    const load = async () => {
      if (notebookId) {
        const [{ notebook, items }, attempted] = await Promise.all([readNotebook(notebookId), readAttemptedKeys(controller.signal)])
        const tracks = practiceUnits(items).flatMap(unit => {
          const entries = unit.items.filter(isMaterialEntry)
          if (!entries.length || entries.length !== unit.items.length) return []
          const first = entries[0]
          if (!attempted.has(`${first.source.paperId}|${first.audio.segmentId}`)) return []
          return [{ key: unit.id, title: paperName(first.source.paperId, first.paperTitle), detail: materialHeading(entries), load: async () => entries }]
        })
        return { title: notebook.name, tracks }
      }
      const { items } = await readRecentMaterials(controller.signal)
      return {
        title: '做过的材料',
        tracks: items.map(item => ({
          key: `${item.paperId}|${item.segmentId}`, title: paperName(item.paperId, item.paperTitle),
          detail: [segmentHeading(item.segmentId, item.questionNumbers ?? []), item.topic?.subtopic].filter(Boolean).join(' · '),
          load: async () => {
            const entries = (await readMistakeMaterial(item)).filter(isMaterialEntry)
            if (!entries.length) throw new Unplayable()
            return entries
          },
        })),
      }
    }
    load().then(result => { if (!controller.signal.aborted) setState(result) }).catch(error => {
      if (controller.signal.aborted) return
      if (error instanceof NotebookError && error.status === 401) refreshSession()
      else setState({ error: true })
    })
    return () => controller.abort()
  }, [userId, notebookId, attempt])
  return { state, retry: () => { setState(null); setAttempt(value => value + 1) } }
}

export function ListeningReplayPage({ userId, notebookId, shellNav, onBack, onBrowse }: Props) {
  const phone = usePhone()
  const { state, retry } = useTracks(userId, notebookId)
  const tracks = useMemo(() => state && 'tracks' in state ? state.tracks : [], [state])
  const [index, setIndex] = useState(0)
  const [loaded, setLoaded] = useState<Map<string, Fetched>>(new Map())
  const [onePass, setOnePass] = useState(readOnePass)
  const [showText, setShowText] = useState(false)
  const [audioNode, setAudioNode] = useState<HTMLAudioElement | null>(null)
  // 换段时直接改这个 <audio>（地址、时间）：走 ref，不改 state 里的对象。
  const audioRef = useRef<HTMLAudioElement | null>(null)
  const attachAudio = useCallback((node: HTMLAudioElement | null) => { audioRef.current = node; setAudioNode(node) }, [])
  const audio = audioNode
  const pending = useRef(new Map<string, Promise<Fetched>>())
  // 自动接下一段：播完一段（或锁屏上点「下一段」）时为真，取到下一段后接着播。
  const autoplay = useRef(false)
  // 这次进页已记过练习的段：暂停再放、来回切都不重记。
  const recorded = useRef(new Set<string>())
  const saveData = useSaveData()

  const fetchTrack = useCallback((track: Track | undefined) => {
    if (!track) return Promise.resolve('failed' as const)
    let promise = pending.current.get(track.key)
    if (!promise) {
      promise = track.load().catch(missed)
      pending.current.set(track.key, promise)
      void promise.then(result => {
        if (result === 'offline') pending.current.delete(track.key)
        setLoaded(value => new Map(value).set(track.key, result))
      })
    }
    return promise
  }, [])

  const track = tracks[index]
  const entries = track ? loaded.get(track.key) : undefined
  const ready = Array.isArray(entries) ? entries : null
  const range = useMemo(() => ready && rangeOf(ready, onePass), [ready, onePass])

  // 当前这段和下一段先取（弱网：进一段时预取下一段，规划「手机端硬要求」）；省流量时只取当前这段。
  useEffect(() => {
    void fetchTrack(track)
    if (!saveData) void fetchTrack(tracks[index + 1])
  }, [fetchTrack, track, tracks, index, saveData])

  // 一段打不开就跳过（自动连播时），不卡住。没连上的不跳：后面几段一样取不到，会一路跳到最后。
  useEffect(() => {
    if (entries === 'failed' && autoplay.current && index < tracks.length - 1) setIndex(value => value + 1)
  }, [entries, index, tracks.length])

  // 换段：同一条录音只跳时间，不同录音换地址；在锁屏上也能接上。
  useLayoutEffect(() => {
    const audio = audioRef.current
    if (!audio || !range || !track || !ready) return
    registerListeningRange(audio, { startSeconds: range.startSeconds, endSeconds: range.endSeconds, label: `${track.title} ${track.detail}` })
    const clip = clipPlayer(audio)
    if (clip.setSource(range.source) || audio.currentTime < range.startSeconds || audio.currentTime >= range.endSeconds - 0.05) {
      clip.moveTo(range.startSeconds)
    }
    if (autoplay.current) {
      autoplay.current = false
      playListeningAudio(audio)
    }
  }, [audioNode, range, track, ready])

  // 一段真正开始放时记一次「只听」练习（数据底座 practice_sessions，入口 replay）。
  useEffect(() => {
    if (!audio || !track || !ready) return
    const onPlaying = () => {
      if (recorded.current.has(track.key)) return
      recorded.current.add(track.key)
      recordReplaySession({ paperId: ready[0].source.paperId, segmentId: ready[0].audio.segmentId, notebookId })
    }
    audio.addEventListener('playing', onPlaying)
    if (!audio.paused) onPlaying()
    return () => audio.removeEventListener('playing', onPlaying)
  }, [audio, track, ready, notebookId])

  /** 正在听：放着，或者正等着接下一段、放到一半没放出来（这时换段也是要接着听）。 */
  const listening = () => autoplay.current || Boolean(audio && (!audio.paused || clipPlayer(audio).getState().phase === 'failed'))

  const go = useCallback((next: number, play: boolean) => {
    if (next < 0 || next >= tracks.length) return
    autoplay.current = play
    setIndex(next)
  }, [tracks.length])

  // 播到这段的头：接下一段；最后一段就停。前台用 rAF 看得准，后台（锁屏）rAF 停了，timeupdate 兜底。
  useEffect(() => {
    if (!audio || !range) return
    let frame = 0
    const check = () => {
      if (audio.currentTime < range.endSeconds) return false
      if (index < tracks.length - 1) {
        go(index + 1, true)
        // 换地址前先停住，别把下一段之前的录音播出来。
        audio.pause()
      } else {
        audio.pause()
        audio.currentTime = range.endSeconds
      }
      return true
    }
    const tick = () => { if (!check() && !audio.paused) frame = requestAnimationFrame(tick) }
    const onPlay = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(tick) }
    const onTime = () => { check() }
    audio.addEventListener('play', onPlay)
    audio.addEventListener('timeupdate', onTime)
    audio.addEventListener('ended', onTime)
    if (!audio.paused) onPlay()
    return () => {
      cancelAnimationFrame(frame)
      audio.removeEventListener('play', onPlay)
      audio.removeEventListener('timeupdate', onTime)
      audio.removeEventListener('ended', onTime)
    }
  }, [audio, range, index, tracks.length, go])

  const mediaTrack: MediaSessionTrack | null = track && range
    ? { title: track.detail, artist: track.title, album: state && 'title' in state ? state.title : '伴听连播', startSeconds: range.startSeconds, endSeconds: range.endSeconds }
    : null
  useMediaSession(audio, mediaTrack, {
    onPlay: () => { if (audio) playListeningAudio(audio) },
    onPause: () => audio?.pause(),
    onPrevious: index > 0 ? () => go(index - 1, true) : undefined,
    onNext: index < tracks.length - 1 ? () => go(index + 1, true) : undefined,
  })

  useEffect(() => () => { if (audio) clipPlayer(audio).dispose() }, [audio])

  const sentences = ready && ready[0].material?.segmentId === ready[0].audio.segmentId ? ready[0].material.sentences : undefined
  // 这一页只有一个名字「连着听」（顶栏、页题、入口都是它，BUB-523）；放的是哪些材料写在右边。
  const scope = state && 'title' in state ? state.title : ''

  return <div className="notebook-page listening-replay-page">
    <AppTopbar {...shellNav} pageTitle="连着听" onBack={onBrowse} onOpenMySpace={onBack} mySpaceHref="/?view=my-space&spaceSection=listening-notebooks" pageWidth="wide" />
    <main {...pageColumnProps('wide', 'notebook-shell listening-replay')}>
      <div className="notebook-title-block">
        {shellNav.onOpenMySpace && <MySpaceBackLink onOpenHome={shellNav.onOpenMySpace} />}
      <div className="notebook-heading">
        <h1>连着听</h1>
        {tracks.length > 0 && <span className="notebook-muted">{scope} · {tracks.length} 段
          <InfoButton question="放哪些材料？" topic="连着听">
            <p>只放你做过题的材料，没做过的不放，免得提前听到答案。</p>
            <p>锁屏和耳机上可以暂停、换上一段下一段。原文默认遮住，想看再打开。</p>
          </InfoButton></span>}
      </div>
      </div>
      {!userId ? <Notice kind="info">登录后可以连着听</Notice>
        : <SkeletonGate pending={!state} label="正在排材料" skeleton={<ReplaySkeleton />}>{!state ? null
        : 'error' in state ? <EmptyState scene="offline" role="alert" action={{ label: '重试', onClick: retry }}>材料没取到。</EmptyState>
        : !tracks.length ? <EmptyState scene="listening" action={{ label: '去选听力题', onClick: onBrowse }}>
          {notebookId ? '这本题本里还没有做过的材料。' : '还没有做过的材料。'}
        </EmptyState>
        : <>
          <audio ref={attachAudio} preload={saveData ? 'none' : 'metadata'} hidden />
          <section {...surfaceProps({ padding: 'md' }, 'listening-replay-now')} aria-label="正在听">
            <p className="listening-replay-position notebook-muted">第 {index + 1} / {tracks.length} 段</p>
            <h2 className="listening-replay-title">{track?.title}</h2>
            <p className="notebook-muted">{track?.detail}</p>
            {entries === 'failed' ? <Notice kind="error" action={index < tracks.length - 1 ? { label: '下一段', onClick: () => go(index + 1, false) } : undefined}>
              这段暂时打不开。</Notice>
              : entries === 'offline' ? <Notice kind="error" action={{ label: '再试一次', onClick: () => void fetchTrack(track) }}>这段没取到，检查网络后再试。</Notice>
              : !ready ? <Notice kind="waiting">正在取录音</Notice>
              : !(showText && sentences?.length) && <ListeningTransport audio={audio} onActivate={() => {}} lead={phone ? 'primary' : undefined} stage={phone ? {
                start: <Button tone="strong" size="lg" icon={<ChevronLeft size={16} />} disabled={index === 0} onClick={() => go(index - 1, listening())}>上一段</Button>,
                end: <Button tone="strong" size="lg" icon={<ChevronRight size={16} />} disabled={index >= tracks.length - 1} onClick={() => go(index + 1, listening())}>下一段</Button>,
              } : undefined} />}
            <div className="listening-replay-controls">
              {!phone && <>
              <Button tone="strong" icon={<ChevronLeft size={16} />} disabled={index === 0} onClick={() => go(index - 1, listening())}>上一段</Button>
              <Button tone="strong" icon={<ChevronRight size={16} />} disabled={index >= tracks.length - 1} onClick={() => go(index + 1, listening())}>下一段</Button>
              </>}
              <ChipToggle pressed={onePass} onClick={() => {
                const next = !onePass
                setOnePass(next)
                try { window.localStorage.setItem(ONE_PASS_KEY, next ? '1' : '0') } catch { /* Storage may be off. */ }
              }}>只听第一遍</ChipToggle>
              <ChipToggle pressed={showText} onClick={() => setShowText(value => !value)}>看原文</ChipToggle>
            </div>
            {/* 看原文时跟读原文自带播放条（上一句、下一句、单句循环），上面那条就不重复出。 */}
            {showText && ready && (sentences?.length
              ? <ListeningSentenceFollow sentences={sentences} audio={audio} onActivate={() => {}} onQuestion={() => {}} reviewedSentence={null} />
              : ready[0].transcript && <p className="notebook-paper notebook-transcript" lang="en">{ready[0].transcript}</p>)}
          </section>
          <RowList aria-label="连播列表" className="listening-replay-list">
            {tracks.map((item, position) => <Row key={item.key} aria-current={position === index || undefined}
              data-current={position === index || undefined}
              action={{ kind: 'button', label: `${item.title} ${item.detail}`, onClick: () => go(position, true) }}>
              <span className="listening-replay-item">
                <span className="notebook-row-title">{item.title}</span>
                <span className="notebook-muted">{item.detail}</span>
              </span>
              {position === index && <span className="notebook-muted listening-replay-now-tag">正在听</span>}
            </Row>)}
          </RowList>
        </>}</SkeletonGate>}
    </main>
  </div>
}

/** 照「正在听」那块板和下面的连播列表画。 */
function ReplaySkeleton() {
  return <div className="eqb-skeleton-stack">
    <div {...surfaceProps({ padding: 'md' }, 'listening-replay-now')} aria-hidden="true">
      <Skeleton width={72} height={12} />
      <Skeleton width={220} height={18} />
      <Skeleton width={160} height={12} />
      <Skeleton width="100%" height={36} />
    </div>
    <RowListSkeleton detail className="listening-replay-list" />
  </div>
}
