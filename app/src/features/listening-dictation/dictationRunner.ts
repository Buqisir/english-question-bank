// 听写单播放器（BUB-483）：提示音 → 句子放 N 遍（遍与遍之间停一下）→ 留写的时间 → 下一句。
// 音频是服务器剪好的一条：每句只剪第一遍，句前垫 0.5 s 静音；第二遍由这里再放一次。
// 苹果设备起播提前量用 sentenceLeadSeconds(audio)（精听播放器同一个值，按音轨取：MP3 0.2 s、AAC 0.17 s），提前的那一点落在垫的静音里。
import { useEffect, useMemo, useSyncExternalStore } from 'react'
import { sentenceLeadSeconds } from '../paper-browse/sentencePlayback'
import type { DictationPlayItem } from './api'

/** 服务器在每句前垫的静音（server/listening-dictation/audio.mjs DICTATION_AUDIO_PAD）。提前量不越过它。 */
const PAD_SECONDS = 0.5
const BETWEEN_PASSES_MS = 1500
const CUE_MS = 160
const CUE_SETTLE_MS = 450

export type GapChoice = 'auto' | '8' | '12' | '16'
export type RunnerSettings = { passes: 1 | 2 | 3; gap: GapChoice; rate: 1 | 0.8 }
/** heard：只放一句（学生点句号）放完了，停在这一句。 */
export type RunnerPhase = 'idle' | 'cue' | 'playing' | 'between' | 'writing' | 'paused' | 'heard' | 'done'
export type RunnerState = {
  phase: RunnerPhase
  /** 当前句在 items 里的下标。 */
  index: number
  /** 第几遍（从 1 数）。 */
  pass: number
  /** 留写还剩几秒（只在 writing 时有）。 */
  remaining: number
  /** 只放一句、不往下走（学生页点句号、课堂「再听一遍」）。 */
  single: boolean
}

const SETTINGS_KEY = 'eqb-listening-dictation-settings-v1'

export function readRunnerSettings(): RunnerSettings {
  try {
    const saved = JSON.parse(window.localStorage.getItem(SETTINGS_KEY) ?? '{}') as Partial<RunnerSettings>
    return {
      passes: saved.passes === 1 || saved.passes === 3 ? saved.passes : 2,
      gap: saved.gap === '8' || saved.gap === '12' || saved.gap === '16' ? saved.gap : 'auto',
      rate: saved.rate === 0.8 ? 0.8 : 1,
    }
  } catch {
    return { passes: 2, gap: 'auto', rate: 1 }
  }
}

export function saveRunnerSettings(settings: RunnerSettings) {
  try { window.localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)) } catch { /* 本机存不了就只管这一次 */ }
}

/** 留写秒数。「自动」按句长：4 秒起，每秒录音再加 2 秒，夹在 8–20 秒（参照 Auto Repeat 一类跟读软件「停顿 = 句长 × 倍数」）。 */
export function writingSeconds(item: DictationPlayItem, gap: GapChoice, rate: number) {
  if (gap !== 'auto') return Number(gap)
  const duration = Math.max(0, (item.end ?? 0) - (item.start ?? 0)) / rate
  return Math.max(8, Math.min(20, Math.round(4 + duration * 2)))
}

class Aborted extends Error {}

function sleep(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) return reject(new Aborted())
    const timer = window.setTimeout(resolve, ms)
    signal.addEventListener('abort', () => { window.clearTimeout(timer); reject(new Aborted()) }, { once: true })
  })
}

export class DictationRunner {
  readonly audio: HTMLAudioElement
  items: DictationPlayItem[] = []
  settings: RunnerSettings
  private state: RunnerState = { phase: 'idle', index: 0, pass: 1, remaining: 0, single: false }
  private listeners = new Set<() => void>()
  private controller: AbortController | null = null
  private context: AudioContext | null = null
  /** 暂停在留写里时，接着数剩下的秒。 */
  private resumeRemaining = 0

  constructor(audio: HTMLAudioElement, settings: RunnerSettings) {
    this.audio = audio
    this.settings = settings
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  getState = () => this.state

  private set(patch: Partial<RunnerState>) {
    this.state = { ...this.state, ...patch }
    this.listeners.forEach(listener => listener())
  }

  setItems(items: DictationPlayItem[]) {
    this.items = items
  }

  setSettings(settings: RunnerSettings) {
    this.settings = settings
    this.audio.playbackRate = settings.rate
    saveRunnerSettings(settings)
  }

  private playable(index: number) {
    const item = this.items[index]
    return Boolean(item?.available && item.start !== undefined && item.end !== undefined)
  }

  private nextPlayable(from: number) {
    for (let index = from; index < this.items.length; index += 1) if (this.playable(index)) return index
    return -1
  }

  /** 从第 index 句连着放到最后。 */
  start(index = this.nextPlayable(0)) {
    if (index < 0) return
    this.run(index, false)
  }

  /** 只放这一句（放 N 遍，不留写、不往下走）。 */
  playOne(index: number) {
    if (!this.playable(index)) return
    this.run(index, true)
  }

  /** 课堂「再听一遍」：当前句只放一遍，放完回到原来的地方（暂停着）。 */
  replay() {
    const { index } = this.state
    if (!this.playable(index)) return
    this.stop('paused')
    this.resumeRemaining = 0
    const controller = this.begin()
    void this.passOnce(index, controller.signal)
      .then(() => this.set({ phase: 'paused', single: false }))
      .catch(error => { if (!(error instanceof Aborted)) this.set({ phase: 'paused' }) })
  }

  pause() {
    if (this.state.phase === 'idle' || this.state.phase === 'done' || this.state.phase === 'paused' || this.state.phase === 'heard') return
    this.resumeRemaining = this.state.phase === 'writing' ? this.state.remaining : 0
    this.stop('paused')
  }

  /** 暂停后接着放：停在留写里就接着数，停在放音里就从这句第一遍重放。 */
  resume() {
    const { index, single } = this.state
    if (this.resumeRemaining > 0 && !single) {
      const remaining = this.resumeRemaining
      this.resumeRemaining = 0
      const controller = this.begin()
      void this.write(index, remaining, controller.signal)
        .then(() => this.continueFrom(index + 1, controller.signal))
        .catch(error => this.fail(error))
      return
    }
    this.run(index, single)
  }

  go(index: number) {
    if (index < 0 || index >= this.items.length) return
    const wasRunning = ['cue', 'playing', 'between', 'writing'].includes(this.state.phase) && !this.state.single
    this.stop('paused')
    this.resumeRemaining = 0
    this.set({ index, pass: 1, remaining: 0, single: false })
    if (wasRunning) this.run(index, false)
  }

  dispose() {
    this.stop('idle')
    void this.context?.close().catch(() => {})
    this.context = null
  }

  private begin() {
    this.controller?.abort()
    const controller = new AbortController()
    this.controller = controller
    this.audio.playbackRate = this.settings.rate
    // 提示音要在点按这一下里建好 AudioContext，苹果设备才肯出声。
    if (!this.context && typeof AudioContext !== 'undefined') {
      try { this.context = new AudioContext() } catch { this.context = null }
    }
    void this.context?.resume().catch(() => {})
    this.unlockAudio()
    return controller
  }

  private unlocked = false
  /**
   * iOS Safari 只认点按那一下里的 play()：真正放音要等 0.45 s 提示音之后，已经不在点按里了。
   * 第一次点按时先静音 play 一下再停，把这个 audio 解锁；解锁回来时如果已经在放句子了就不去停它。
   */
  private unlockAudio() {
    if (this.unlocked) return
    this.unlocked = true
    const audio = this.audio
    audio.muted = true
    audio.play().then(() => {
      if (this.state.phase === 'cue') audio.pause()
    }, () => { this.unlocked = false }).finally(() => { audio.muted = false })
  }

  private stop(phase: RunnerPhase) {
    this.controller?.abort()
    this.controller = null
    this.audio.pause()
    this.set({ phase, remaining: phase === 'paused' ? this.state.remaining : 0 })
  }

  private fail(error: unknown) {
    if (error instanceof Aborted) return
    this.audio.pause()
    this.set({ phase: 'paused' })
  }

  private run(index: number, single: boolean) {
    const controller = this.begin()
    this.resumeRemaining = 0
    this.set({ index, pass: 1, remaining: 0, single })
    void (single ? this.sentence(index, controller.signal).then(() => this.set({ phase: 'heard' }))
      : this.continueFrom(index, controller.signal)).catch(error => this.fail(error))
  }

  private async continueFrom(from: number, signal: AbortSignal) {
    for (let index = this.nextPlayable(from); index >= 0; index = this.nextPlayable(index + 1)) {
      await this.sentence(index, signal)
      await this.write(index, writingSeconds(this.items[index], this.settings.gap, this.settings.rate), signal)
    }
    this.set({ phase: 'done', remaining: 0 })
  }

  private async sentence(index: number, signal: AbortSignal) {
    this.set({ index, pass: 1, phase: 'cue' })
    await this.cue(signal)
    for (let pass = 1; pass <= this.settings.passes; pass += 1) {
      if (pass > 1) {
        this.set({ phase: 'between' })
        await sleep(BETWEEN_PASSES_MS, signal)
      }
      this.set({ pass })
      await this.passOnce(index, signal)
    }
  }

  private async write(index: number, seconds: number, signal: AbortSignal) {
    for (let remaining = seconds; remaining > 0; remaining -= 1) {
      this.set({ index, phase: 'writing', remaining })
      await sleep(1000, signal)
    }
    this.set({ remaining: 0 })
  }

  private async cue(signal: AbortSignal) {
    const context = this.context
    if (context) {
      const oscillator = context.createOscillator()
      const gain = context.createGain()
      oscillator.frequency.value = 880
      gain.gain.setValueAtTime(0.0001, context.currentTime)
      gain.gain.exponentialRampToValueAtTime(0.25, context.currentTime + 0.02)
      gain.gain.exponentialRampToValueAtTime(0.0001, context.currentTime + CUE_MS / 1000)
      oscillator.connect(gain).connect(context.destination)
      oscillator.start()
      oscillator.stop(context.currentTime + CUE_MS / 1000)
    }
    await sleep(CUE_SETTLE_MS, signal)
  }

  /** 放一遍：从句首（减提前量，不越过垫的静音）放到句末。句末用逐帧看 currentTime，比 timeupdate 准。 */
  private passOnce(index: number, signal: AbortSignal) {
    const item = this.items[index]
    const start = item.start ?? 0
    const end = item.end ?? 0
    const audio = this.audio
    this.set({ index, phase: 'playing' })
    return new Promise<void>((resolve, reject) => {
      let frame = 0
      let done = false
      // 跳转还没生效时 currentTime 还是上一遍的句末：先看到它回到句末之前，再开始等句末（WebKit 上跳转是异步的）。
      let arrived = false
      const finish = (error?: Error) => {
        if (done) return
        done = true
        window.cancelAnimationFrame(frame)
        audio.removeEventListener('ended', onEnded)
        audio.removeEventListener('timeupdate', check)
        audio.pause()
        if (error) reject(error)
        else resolve()
      }
      const onEnded = () => finish()
      function check() {
        if (audio.currentTime < end - 0.05) arrived = true
        else if (arrived && audio.currentTime >= end) finish()
      }
      const watch = () => {
        check()
        if (!done) frame = window.requestAnimationFrame(watch)
      }
      signal.addEventListener('abort', () => finish(new Aborted()), { once: true })
      audio.addEventListener('ended', onEnded)
      // rAF 在后台或节流时会停，timeupdate 兜底（约 4 次/秒，多放的一点落在下一句前垫的静音里）。
      audio.addEventListener('timeupdate', check)
      audio.currentTime = Math.max(0, start - Math.min(sentenceLeadSeconds(audio), PAD_SECONDS))
      audio.playbackRate = this.settings.rate
      audio.muted = false
      frame = window.requestAnimationFrame(watch)
      audio.play().catch(error => finish(error instanceof Error ? error : new Error(String(error))))
    })
  }
}

/** 播放区那一行状态字。 */
/**
 * 播放区那一行状态字。留写时不出秒数（DESIGN.md §9 关怀：不放倒计时），快到下一句前约 2 秒预告「下一句」。
 * student：学生页（默认一句一句听）。
 */
export function phaseText(state: RunnerState, settings: RunnerSettings, item: DictationPlayItem | undefined, student = false) {
  if (item && !item.available) return '这一句的录音找不到了'
  switch (state.phase) {
    case 'idle': return student ? '点句号听那一句，写好了再听下一句' : '点「开始」，听到提示音后开始放'
    case 'cue': return '注意听'
    case 'playing': return settings.passes > 1 ? `第 ${state.pass} 遍` : '正在放'
    case 'between': return `马上放第 ${state.pass + 1} 遍`
    case 'writing': return state.remaining > 0 && state.remaining <= 2 ? '下一句' : '请写'
    case 'paused': return '已暂停'
    case 'heard': return '写好了点「下一句」'
    case 'done': return '全部放完了'
  }
}

export function useDictationRunner(audio: HTMLAudioElement | null, items: DictationPlayItem[]) {
  const runner = useMemo(() => (audio ? new DictationRunner(audio, readRunnerSettings()) : null), [audio])
  useEffect(() => () => runner?.dispose(), [runner])
  useEffect(() => { runner?.setItems(items) }, [runner, items])
  const state = useSyncExternalStore(
    runner?.subscribe ?? noopSubscribe,
    runner?.getState ?? idleState,
  )
  return { runner, state }
}

const IDLE: RunnerState = { phase: 'idle', index: 0, pass: 1, remaining: 0, single: false }
const idleState = () => IDLE
const noopSubscribe = () => () => {}
