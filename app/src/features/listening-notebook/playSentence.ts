import { clipPlayer, type ClipResult } from '../paper-browse/clipPlayer'
import { listeningAudioRange } from '../paper-browse/ListeningSegmentPlayer'

export const SLOW_RATE = 0.75

/**
 * 只播这一句。速度还原成播放条原来的（playbackRate 和 defaultPlaybackRate 一起，
 * 不然还没加载的录音在 loadedmetadata 时会被播放器改回默认速度）。返回提前停的办法。
 */
export function playSentence(audio: HTMLAudioElement, { start, end }: { start: number; end: number }, rate: number, onStop: (result: ClipResult) => void) {
  const clip = clipPlayer(audio)
  const before = { rate: audio.playbackRate, defaultRate: audio.defaultPlaybackRate }
  let done = false
  const finish = (result: ClipResult) => {
    if (done) return
    done = true
    audio.defaultPlaybackRate = before.defaultRate
    audio.playbackRate = before.rate
    onStop(result)
  }
  setSentenceRate(audio, rate)
  void clip.play({ start, end, floor: listeningAudioRange(audio)?.startSeconds }).then(finish)
  // 当场还原，不等 play() 收场：马上又放一遍时，记下的「原来的速度」不能是这一遍的慢速。
  return () => { if (!done) { clip.pause(); finish('stopped') } }
}

/** 正在放的这一句就地变速，不停下重来。 */
export function setSentenceRate(audio: HTMLAudioElement, rate: number) {
  audio.defaultPlaybackRate = rate
  audio.playbackRate = rate
}
