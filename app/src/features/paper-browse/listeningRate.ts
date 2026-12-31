/**
 * 听力语速记忆：整卷页播放卡、题本页播放条、伴听连播共用同一个键。
 * 只存本机浏览器（不登录也能记）；值只取 RATES 里的档位，别的都当 1。
 */
export const LISTENING_RATES = [0.75, 1, 1.25] as const
export type ListeningRate = (typeof LISTENING_RATES)[number]
export const LISTENING_RATE_KEY = 'eqb-listening-rate-v1'

export function readListeningRate(): ListeningRate {
  try {
    const value = Number(window.localStorage.getItem(LISTENING_RATE_KEY))
    return (LISTENING_RATES as readonly number[]).includes(value) ? value as ListeningRate : 1
  } catch {
    return 1
  }
}

export function rememberListeningRate(rate: number) {
  if (!(LISTENING_RATES as readonly number[]).includes(rate)) return
  try { window.localStorage.setItem(LISTENING_RATE_KEY, String(rate)) } catch { /* 隐私模式：只在本次有效。 */ }
}

/** 给一条录音套上语速；remember 时同时记下来。 */
export function applyListeningRate(audio: HTMLAudioElement, rate: number, remember = false) {
  audio.defaultPlaybackRate = audio.playbackRate = rate
  if (remember) rememberListeningRate(rate)
}
