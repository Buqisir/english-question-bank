import { useEffect, useRef } from 'react'
import { clipMovedEvent, clipPlayer } from './clipPlayer'

/**
 * 把一段听力材料接到系统媒体控制（锁屏、控制中心、耳机线控、蓝牙耳机）：Media Session API。
 * 伴听连播（听力题本后续规划 E 部分）先用；整卷页、题本页这一轮不接（和「看原文听和精听播放器」线程约定）。
 *
 * 做法照 web.dev「Customize media notifications」和 Chrome 的 playlist 示例：一个 <audio> 反复换 src，
 * 动作处理器包 try/catch（有的浏览器不支持某些动作），进度按「这一段」报（整卷录音里的一段，不是整条录音）。
 * iOS：锁屏的上一首 / 下一首和 ±10 秒按钮同时出现；独立 PWA 在后台播完一段时接不上下一段（WebKit 261858，未修），
 * Safari 里正常；回到前台会接着播。所以连播页在 Safari 里用，不另做 PWA。
 */
export type MediaSessionTrack = {
  title: string
  artist: string
  album: string
  /** 这一段在整条录音里的起止秒。 */
  startSeconds: number
  endSeconds: number
}

type Handlers = {
  onPrevious?: () => void
  onNext?: () => void
  onPlay: () => void
  onPause: () => void
}

const SEEK_STEP = 5
const ARTWORK = [
  { src: '/brand/mark-32.png', sizes: '32x24', type: 'image/png' },
  { src: '/brand/mark.svg', sizes: 'any', type: 'image/svg+xml' },
]

function session() {
  return typeof navigator !== 'undefined' && 'mediaSession' in navigator ? navigator.mediaSession : null
}

function setHandler(media: MediaSession, action: MediaSessionAction, handler: MediaSessionActionHandler | null) {
  try { media.setActionHandler(action, handler) } catch { /* 这个浏览器不支持这个动作。 */ }
}

export function useMediaSession(audio: HTMLAudioElement | null, track: MediaSessionTrack | null, handlers: Handlers) {
  const latest = useRef(handlers)
  useEffect(() => { latest.current = handlers })
  const range = useRef(track)
  useEffect(() => { range.current = track })

  // 曲目信息：换一段换一次。
  useEffect(() => {
    const media = session()
    if (!media || !track || typeof MediaMetadata === 'undefined') return
    media.metadata = new MediaMetadata({ title: track.title, artist: track.artist, album: track.album, artwork: ARTWORK })
  }, [track?.title, track?.artist, track?.album, track])

  // 动作：挂一次，读最新的回调和区间。
  const hasPrevious = Boolean(handlers.onPrevious)
  const hasNext = Boolean(handlers.onNext)
  useEffect(() => {
    const media = session()
    if (!media || !audio) return
    const seekTo = (seconds: number) => {
      const current = range.current
      if (!current) return
      clipPlayer(audio).moveTo(Math.min(current.endSeconds - 0.1, Math.max(current.startSeconds, seconds)))
    }
    setHandler(media, 'play', () => latest.current.onPlay())
    setHandler(media, 'pause', () => latest.current.onPause())
    setHandler(media, 'stop', () => latest.current.onPause())
    setHandler(media, 'previoustrack', hasPrevious ? () => latest.current.onPrevious?.() : null)
    setHandler(media, 'nexttrack', hasNext ? () => latest.current.onNext?.() : null)
    setHandler(media, 'seekbackward', details => seekTo(clipPlayer(audio).position() - (details.seekOffset || SEEK_STEP)))
    setHandler(media, 'seekforward', details => seekTo(clipPlayer(audio).position() + (details.seekOffset || SEEK_STEP)))
    setHandler(media, 'seekto', details => {
      if (details.seekTime !== undefined && range.current) seekTo(range.current.startSeconds + details.seekTime)
    })
    return () => {
      for (const action of ['play', 'pause', 'stop', 'previoustrack', 'nexttrack', 'seekbackward', 'seekforward', 'seekto'] as const) {
        setHandler(media, action, null)
      }
    }
  }, [audio, hasPrevious, hasNext])

  // 播放状态和进度：按这一段报，锁屏上的进度条从 0 到这段的长度。
  useEffect(() => {
    const media = session()
    if (!media || !audio) return
    let last = -Infinity
    const report = (force = false) => {
      const current = range.current
      media.playbackState = audio.paused ? 'paused' : 'playing'
      if (!current || !media.setPositionState) return
      const now = performance.now()
      if (!force && now - last < 1000) return
      last = now
      const duration = current.endSeconds - current.startSeconds
      if (!(duration > 0)) return
      try {
        media.setPositionState({
          duration,
          playbackRate: audio.playbackRate || 1,
          position: Math.min(duration, Math.max(0, clipPlayer(audio).position() - current.startSeconds)),
        })
      } catch { /* 位置不合法时（还没加载）不报。 */ }
    }
    const onChange = () => report(true)
    const onTime = () => report()
    const events = ['play', 'pause', 'seeked', 'ratechange', 'loadedmetadata', clipMovedEvent] as const
    events.forEach(event => audio.addEventListener(event, onChange))
    audio.addEventListener('timeupdate', onTime)
    report(true)
    return () => {
      events.forEach(event => audio.removeEventListener(event, onChange))
      audio.removeEventListener('timeupdate', onTime)
    }
  }, [audio, track?.startSeconds, track?.endSeconds])

  // 离开页面：锁屏上不再留这页的曲目。
  useEffect(() => () => {
    const media = session()
    if (!media) return
    media.metadata = null
    media.playbackState = 'none'
  }, [])
}
