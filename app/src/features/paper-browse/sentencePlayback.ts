/**
 * 逐句精听的播放状态（听力题本规划 C「播放器精听操作」，2026-12-10）。
 *
 * 一个 <audio> 一份：同一段录音在页面上可能同时有两条播放条（手机底部面板收起时的那条、面板里的那条）
 * 和一份跟读原文，它们都读写这一份状态，单句循环和句末停只由这里执行一次，不会各管各的。
 *
 * - 单句循环 N 遍：loop = { index, total, played }，播到本句末尾 played+1，没满 N 遍就跳回句首，
 *   满了停在句末并退出循环。total = Infinity 是一直循环（整卷页讲评栏原来的「单句循环」就是这个）。
 * - 句末自动停：每句播到末尾停一次；再按播放从停的地方接着播，播到下一句末尾再停。记在本机。
 * - 片段：点一处连读只播那零点几秒（前后各留一点，太短听不出来）。
 * 考场录音每段读两遍：句子的 passes[0] 是第一遍、passes[1] 是第二遍；播到第二遍时上一句、下一句、循环都按第二遍算。
 */
import { useCallback, useLayoutEffect, useSyncExternalStore } from 'react'
import type { ListeningSentence } from '../../domain/listeningAnalysis'
import { listeningAudioRange, listeningPlayerSeekEvent, listeningPlayerSwitchEvent, playListeningAudio } from './ListeningSegmentPlayer'
import { isFallingBackToMp3 } from './listeningAudioSource'

export const LOOP_STEPS = [0, 3, 5, Infinity] as const
const AUTO_STOP_KEY = 'eqb-listening-autostop-v1'
const EDGE = 0.025
const CLIP_MIN_SECONDS = 0.7
const CLIP_PAD_SECONDS = 0.12
/**
 * 苹果 WebKit（iPhone/iPad 上所有浏览器、Mac Safari）跳到某秒起播时，开头约 0.15–0.18 秒听不到
 * （Owner iPhone Safari 实测 6 次：平均晚 150 ms，最多 184 ms；Chromium 平均 26 ms）。
 * 句子从句首起播时在这些浏览器上提前一点，句首不被吞；只挪起点，句末停、循环终点不变。
 * 按正在放的音轨分：省流量的 AAC 32k（m4a）每次都正好少 0.16 s（Owner iPhone 12-11 实测 20 次，160.8–161.6 ms），
 * 提前 0.17 s；MP3 少 0.15–0.18 s 且有波动，提前 0.2 s。
 */
const WEBKIT_LEAD_SECONDS = 0.2
const WEBKIT_AAC_LEAD_SECONDS = 0.17

function isAppleWebKit() {
  if (typeof navigator === 'undefined') return false
  const ua = navigator.userAgent
  if (/(CriOS|FxiOS|EdgiOS|OPiOS)\//.test(ua)) return true
  return /AppleWebKit\//.test(ua) && !/(Chrome|Chromium|Edg|OPR|Android)\//.test(ua) && !/Android/.test(ua)
}

export function sentenceLeadSeconds(audio?: HTMLAudioElement | null) {
  if (!isAppleWebKit()) return 0
  const src = audio ? audio.currentSrc || audio.getAttribute('src') || '' : ''
  return /\.m4a(?:$|[?#])/.test(src) ? WEBKIT_AAC_LEAD_SECONDS : WEBKIT_LEAD_SECONDS
}

/** 从 seconds（句首）起播时实际该跳到的秒：减去提前量，但不退出本段材料的起点、不到 0 之前。 */
export function leadInSeconds(audio: HTMLAudioElement, seconds: number, lead = sentenceLeadSeconds(audio)) {
  const floor = Math.min(seconds, listeningAudioRange(audio)?.startSeconds ?? 0)
  return Math.max(0, floor, seconds - lead)
}

export type SentenceLoop = { index: number; repeating: boolean; total: number; played: number }
export type SentencePlaybackState = {
  current: number
  loop: SentenceLoop | null
  autoStop: boolean
  /** 只播一个片段（点连读）时的起止秒。 */
  clip: { start: number; end: number } | null
}

function readAutoStop() {
  try { return window.localStorage.getItem(AUTO_STOP_KEY) === '1' } catch { return false }
}

export class SentencePlayback {
  readonly audio: HTMLAudioElement
  sentences: ListeningSentence[] = []
  state: SentencePlaybackState = { current: -1, loop: null, autoStop: readAutoStop(), clip: null }
  private listeners = new Set<() => void>()
  private frame = 0
  /** 句末停：这一句已经停过，接着播不再停。 */
  private stoppedAt = -1
  /** 自己改 currentTime 时不当成用户拖进度。 */
  private ownSeek = false
  /** 提前起播时，到句首之前仍算这一句（不让上一句的句末停、高亮抢走）。 */
  private lead: { index: number; until: number } | null = null
  /** 每次现算：同一个元素可能从 AAC 换回 MP3。 */
  private get leadSeconds() { return sentenceLeadSeconds(this.audio) }

  constructor(audio: HTMLAudioElement) {
    this.audio = audio
    audio.addEventListener('play', this.onPlay)
    audio.addEventListener('pause', this.onPause)
    audio.addEventListener('timeupdate', this.onTime)
    audio.addEventListener('seeked', this.onSeeked)
    audio.addEventListener(listeningPlayerSeekEvent, this.onUserSeek)
    audio.addEventListener(listeningPlayerSwitchEvent, this.stopLoop)
  }

  subscribe(listener: () => void) {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  private set(next: Partial<SentencePlaybackState>) {
    this.state = { ...this.state, ...next }
    this.listeners.forEach(listener => listener())
  }

  setSentences(sentences: ListeningSentence[]) {
    if (sentences === this.sentences) return
    this.sentences = sentences
    this.stoppedAt = -1
    this.set({ loop: null, clip: null, current: this.indexAt(this.audio.currentTime) })
  }

  get repeatStart() { return this.sentences[0]?.passes[1]?.start ?? Infinity }

  private pass(index: number, repeating: boolean) {
    const sentence = this.sentences[index]
    return repeating ? sentence.passes[1] ?? sentence.passes[0] : sentence.passes[0]
  }

  isRepeating(time = this.audio.currentTime) { return time + EDGE >= this.repeatStart }

  indexAt(time: number) {
    const repeating = this.isRepeating(time)
    return this.sentences.findLastIndex(sentence => (repeating ? sentence.passes[1] ?? sentence.passes[0] : sentence.passes[0]).start <= time + EDGE)
  }

  sentenceStart(index: number, repeating = this.isRepeating()) { return this.pass(index, repeating).start }

  private seek(seconds: number) {
    this.ownSeek = true
    this.audio.currentTime = seconds
  }

  /** 跳到第 index 句句首（WebKit 上提前一点起播）。 */
  private seekSentence(index: number, repeating: boolean) {
    const start = this.sentenceStart(index, repeating)
    this.seekWithLead(start, index)
  }

  /** 从某句句首（seconds）开始播：WebKit 上提前一点，提前的这截仍算那一句。听原句等外部跳转也走这里。 */
  seekWithLead(seconds: number, index = this.indexAt(seconds)) {
    this.lead = this.leadSeconds > 0 ? { index, until: seconds } : null
    this.seek(leadInSeconds(this.audio, seconds, this.leadSeconds))
  }

  /** 此刻算第几句：提前起播还没到句首时，算要去的那一句。 */
  private here() {
    const time = this.audio.currentTime
    const lead = this.leadIndex(time)
    return lead >= 0 ? lead : this.indexAt(time)
  }

  /** 提前起播、还没到句首时要去的那一句；不在这段里给 -1。跟读原文用它让高亮不先落到上一句。 */
  leadIndex(time = this.audio.currentTime) {
    const lead = this.lead
    return lead && time < lead.until - EDGE && time >= lead.until - this.leadSeconds - 0.5 ? lead.index : -1
  }

  private async start() {
    try { await playListeningAudio(this.audio) } catch (reason) {
      if (isFallingBackToMp3(this.audio)) return
      if (!(reason instanceof DOMException && ['AbortError', 'NotAllowedError'].includes(reason.name))) throw reason
    }
  }

  /** 从第 index 句句首开始播。循环开着时循环跟到这一句。 */
  play(index: number) {
    if (!this.sentences[index]) return Promise.resolve()
    const repeating = this.isRepeating()
    this.stoppedAt = -1
    const loop = this.state.loop && { ...this.state.loop, index, repeating, played: 0 }
    this.seekSentence(index, repeating)
    this.set({ loop, clip: null, current: index })
    return this.start()
  }

  restart() { return this.play(Math.max(0, this.here())) }
  previous() { return this.play(Math.max(0, this.here() - 1)) }
  next() {
    const index = this.here()
    return this.play(Math.min(this.sentences.length - 1, index + 1))
  }

  /** 关 → 3 遍 → 5 遍 → 一直 → 关。steps 可只给 [0, Infinity]（整卷页讲评栏的开关）。 */
  cycleLoop(steps: readonly number[] = LOOP_STEPS) {
    const total = this.state.loop?.total ?? 0
    const nextTotal = steps[(steps.indexOf(total) + 1) % steps.length] ?? 0
    if (!nextTotal) { this.stopLoop(); return }
    const index = Math.max(0, this.state.loop?.index ?? this.here())
    const repeating = this.state.loop?.repeating ?? this.isRepeating(Math.max(this.audio.currentTime, this.lead?.until ?? 0))
    const { start, end } = this.pass(index, repeating)
    if (this.audio.currentTime < start - this.leadSeconds - EDGE || this.audio.currentTime >= end) this.seekSentence(index, repeating)
    this.set({ loop: { index, repeating, total: nextTotal, played: this.state.loop?.played ?? 0 }, current: index })
  }

  stopLoop = () => {
    if (this.state.loop) this.set({ loop: null })
  }

  toggleAutoStop() {
    const autoStop = !this.state.autoStop
    try { window.localStorage.setItem(AUTO_STOP_KEY, autoStop ? '1' : '0') } catch { /* 只在本次有效。 */ }
    this.stoppedAt = autoStop ? this.here() : -1
    this.set({ autoStop })
  }

  /** 只播 [start, end] 这一小段（点一处连读）。 */
  playClip(start: number, end: number) {
    const middle = (start + end) / 2
    const half = Math.max(CLIP_MIN_SECONDS, end - start + 2 * CLIP_PAD_SECONDS) / 2
    const clip = { start: leadInSeconds(this.audio, Math.max(0, middle - half), this.leadSeconds), end: middle + half }
    this.seek(clip.start)
    this.set({ clip })
    return this.start()
  }

  private onPlay = () => {
    cancelAnimationFrame(this.frame)
    const tick = () => {
      this.enforce()
      if (!this.audio.paused) this.frame = requestAnimationFrame(tick)
    }
    this.frame = requestAnimationFrame(tick)
  }

  private onPause = () => {
    cancelAnimationFrame(this.frame)
    if (this.state.clip) this.set({ clip: null })
  }

  // 后台标签页里 rAF 停了，靠 timeupdate 兜底。
  private onTime = () => { if (!this.audio.paused) this.enforce() }

  private onSeeked = () => {
    if (this.ownSeek) { this.ownSeek = false; return }
    this.lead = null
    this.stoppedAt = -1
  }

  /** 用户拖了进度条：拖出循环的那句就退出循环。 */
  private onUserSeek = () => {
    const { loop, clip } = this.state
    const time = this.audio.currentTime
    // 题本页一按播放也会发这个事件（让原文重新跟上），这时位置没变，片段和循环都留着。
    if (clip && time >= clip.start - EDGE && time <= clip.end) return
    if (clip) this.set({ clip: null })
    this.stoppedAt = -1
    if (!loop || !this.sentences[loop.index]) return
    const { start, end } = this.pass(loop.index, loop.repeating)
    if (time < start - this.leadSeconds - EDGE || time >= end) this.stopLoop()
  }

  private enforce() {
    if (!this.sentences.length) return
    const time = this.audio.currentTime
    const { clip, loop, autoStop } = this.state
    if (clip) {
      if (time >= clip.end) {
        this.audio.pause()
        this.set({ clip: null })
      }
      return
    }
    if (loop && this.sentences[loop.index]) {
      const { end } = this.pass(loop.index, loop.repeating)
      if (time >= end && !this.audio.seeking) {
        const played = loop.played + 1
        if (played >= loop.total) {
          this.audio.pause()
          this.stoppedAt = loop.index
          this.set({ loop: null })
        } else {
          this.seekSentence(loop.index, loop.repeating)
          this.set({ loop: { ...loop, played } })
        }
      }
      if (this.state.current !== loop.index) this.set({ current: loop.index })
      return
    }
    const index = this.here()
    if (index !== this.state.current) this.set({ current: index })
    if (this.lead && time >= this.lead.until - EDGE) this.lead = null
    if (autoStop && index >= 0 && index !== this.stoppedAt && time >= this.pass(index, this.isRepeating(time)).end - EDGE) {
      this.stoppedAt = index
      this.audio.pause()
    }
  }
}

const controllers = new WeakMap<HTMLAudioElement, SentencePlayback>()

export function sentencePlayback(audio: HTMLAudioElement) {
  let controller = controllers.get(audio)
  if (!controller) {
    controller = new SentencePlayback(audio)
    controllers.set(audio, controller)
  }
  return controller
}

const idleState: SentencePlaybackState = { current: -1, loop: null, autoStop: false, clip: null }

/** 读这份状态；sentences 给了就登记进去（跟读原文给，播放条只读）。 */
export function useSentencePlayback(audio: HTMLAudioElement | null | undefined, sentences?: ListeningSentence[]) {
  const controller = audio ? sentencePlayback(audio) : null
  useLayoutEffect(() => {
    if (controller && sentences) controller.setSentences(sentences)
  }, [controller, sentences])
  const state = useSyncExternalStore(
    useCallback((listener: () => void) => controller?.subscribe(listener) ?? (() => {}), [controller]),
    () => controller?.state ?? idleState,
  )
  return { controller, state }
}
