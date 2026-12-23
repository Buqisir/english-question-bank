import { playListeningAudio } from '../paper-browse/ListeningSegmentPlayer'
import { leadInSeconds } from '../paper-browse/sentencePlayback'

/**
 * 只播这一句：到句尾就停，速度还原成播放条原来的（playbackRate 和 defaultPlaybackRate 一起，
 * 不然还没加载的录音在 loadedmetadata 时会被播放器改回默认速度）。返回提前停的办法。
 * 句尾靠 rAF 看得准；页面在后台时 rAF 停了，timeupdate 兜底。
 */
export function playClip(audio: HTMLAudioElement, { start, end }: { start: number; end: number }, rate: number, onStop: () => void) {
  let frame = 0
  let done = false
  const before = { rate: audio.playbackRate, defaultRate: audio.defaultPlaybackRate }
  const check = () => { if (audio.currentTime >= end) audio.pause() }
  const stop = () => {
    if (done) return
    done = true
    cancelAnimationFrame(frame)
    audio.removeEventListener('pause', stop)
    audio.removeEventListener('timeupdate', check)
    audio.defaultPlaybackRate = before.defaultRate
    audio.playbackRate = before.rate
    onStop()
  }
  const watch = () => {
    check()
    if (!done) frame = requestAnimationFrame(watch)
  }
  audio.currentTime = leadInSeconds(audio, start)
  audio.defaultPlaybackRate = rate
  audio.playbackRate = rate
  audio.addEventListener('pause', stop)
  audio.addEventListener('timeupdate', check)
  void playListeningAudio(audio).then(() => { if (!done) frame = requestAnimationFrame(watch) }).catch(stop)
  return () => { if (!done) { audio.pause(); stop() } }
}
