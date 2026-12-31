// 听写单播放器（BUB-483）：提示音 → 句子放 N 遍（遍与遍之间停一下）→ 留写的时间 → 下一句。
// 音频是服务器剪好的一条：每句只剪第一遍，句前垫 0.5 s 静音；第二遍由这里再放一次。
// 放一段、换音轨、断网、句首提前量都交给录音播放模块（paper-browse/clipPlayer.ts）；提前量最多 0.2 s，落在垫的静音里。
import { useEffect, useMemo, useSyncExternalStore } from 'react'
import { clipPlayer, type ClipPlayer } from '../paper-browse/clipPlayer'
import type { DictationPlay, DictationPlayItem } from './api'

const BETWEEN_PASSES_MS = 1500
const CUE_MS = 160
const CUE_SETTLE_MS = 450

export type GapChoice = 'auto' | '8' | '12' | '16'
export type RunnerSettings = { passes: 1 | 2 | 3; gap: GapChoice; rate: 1 | 0.8 }
/** heard：只放一句（学生点句号）放完了，停在这一句。failed：录音放不出来，停在这一句等人再按。 */
export type RunnerPhase = 'idle' | 'cue' | 'playing' | 'between' | 'writing' | 'paused' | 'failed' | 'heard' | 'done'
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
  /** 正在放这一句，但录音还没下来（只在 playing 时有）。 */
  buffering: boolean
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
class PlaybackFailed extends Error {}

function sleep(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) return reject(new Aborted())
    const timer = window.setTimeout(resolve, ms)
    signal.addEventListener('abort', () => { window.clearTimeout(timer); reject(new Aborted()) }, { once: true })
  })
}

export class DictationRunner {
  readonly audio: HTMLAudioElement
  private readonly clip: ClipPlayer
  items: DictationPlayItem[] = []
  settings: RunnerSettings
  private state: RunnerState = { phase: 'idle', index: 0, pass: 1, remaining: 0, single: false, buffering: false }
  private listeners = new Set<() => void>()
  private controller: AbortController | null = null
  private context: AudioContext | null = null
  /** 暂停在留写里时，接着数剩下的秒。 */
  private resumeRemaining = 0

  constructor(audio: HTMLAudioElement, settings: RunnerSettings) {
    this.audio = audio
    this.clip = clipPlayer(audio)
    this.clip.subscribe(() => {
      const buffering = this.state.phase === 'playing' && this.clip.getState().phase === 'buffering'
      if (buffering !== this.state.buffering) this.set({ buffering })
    })
    this.settings = settings
  }

  /** 暂停后从媒体键、耳机恢复：等于按「接着放」。别的时候（留写、放完了）不让它自己往下放。 */
  private onOutsidePlay = () => {
    if (isHalted(this.state.phase)) this.resume()
    else this.audio.pause()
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

  setSource(source: DictationPlay['audio']) {
    this.clip.setSource(source)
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
      .catch(error => this.fail(error))
  }

  pause() {
    if (!isRunning(this.state.phase)) return
    this.resumeRemaining = this.state.phase === 'writing' ? this.state.remaining : 0
    this.stop('paused')
  }

  /** 暂停或没放出来之后接着放：停在留写里就接着数，停在放音里就从这句第一遍重放。 */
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
    const wasRunning = isRunning(this.state.phase) && !this.state.single
    this.stop('paused')
    this.resumeRemaining = 0
    this.set({ index, pass: 1, remaining: 0, single: false })
    if (wasRunning) this.run(index, false)
  }

  dispose() {
    this.stop('idle')
    this.clip.dispose()
    void this.context?.close().catch(() => {})
    this.context = null
  }

  private begin() {
    this.controller?.abort()
    const controller = new AbortController()
    this.controller = controller
    // 在这里接而不在构造里：React 严格模式会给同一个 <audio> 多造一个用不上的 runner。
    this.clip.onOutsidePlay = this.onOutsidePlay
    this.clip.pause()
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
  /** 真正放音要等 0.45 s 提示音之后，已经不在点按里了：第一次点按时先给 iOS Safari 解锁。 */
  private unlockAudio() {
    if (this.unlocked) return
    this.unlocked = true
    void this.clip.unlock().then(ok => { this.unlocked = ok })
  }

  private stop(phase: RunnerPhase) {
    this.controller?.abort()
    this.controller = null
    this.clip.pause()
    this.set({ phase, buffering: false, remaining: phase === 'paused' ? this.state.remaining : 0 })
  }

  private fail(error: unknown) {
    if (error instanceof Aborted) return
    this.set({ phase: error instanceof PlaybackFailed ? 'failed' : 'paused', buffering: false })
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

  private async passOnce(index: number, signal: AbortSignal) {
    const { start = 0, end = 0 } = this.items[index]
    this.set({ index, phase: 'playing', buffering: false })
    const result = await this.clip.play({ start, end })
    if (signal.aborted) throw new Aborted()
    if (result === 'failed') throw new PlaybackFailed()
    // 不是我们停的：拔耳机、来电话、浏览器不让出声。停在这一句，等人再按。
    if (result === 'stopped') throw new Error('stopped')
  }
}

const RUNNING_PHASES: ReadonlySet<RunnerPhase> = new Set(['cue', 'playing', 'between', 'writing'])
/** 正在走（放着、等下一遍、留写）：主键是「暂停」。 */
export const isRunning = (phase: RunnerPhase) => RUNNING_PHASES.has(phase)
/** 停在半路，主键是「接着放」。 */
export const isHalted = (phase: RunnerPhase) => phase === 'paused' || phase === 'failed'

/**
 * 播放区那一行状态字。留写时不出秒数（DESIGN.md §9 关怀：不放倒计时），快到下一句前约 2 秒预告「下一句」。
 * student：学生页（默认一句一句听）。
 */
export function phaseText(state: RunnerState, settings: RunnerSettings, item: DictationPlayItem | undefined, student = false) {
  if (item && !item.available) return '这一句的录音找不到了'
  switch (state.phase) {
    case 'idle': return student ? '点句号听那一句，写好了再听下一句' : '点「开始」，听到提示音后开始放'
    case 'cue': return '注意听'
    case 'playing':
      if (state.buffering) return '正在缓冲'
      return settings.passes > 1 ? `第 ${state.pass} 遍` : '正在放'
    case 'between': return `马上放第 ${state.pass + 1} 遍`
    case 'writing': return state.remaining > 0 && state.remaining <= 2 ? '下一句' : '请写'
    case 'paused': return '已暂停'
    case 'failed': return `录音没放出来，检查网络后点「${student && state.single ? '听这一句' : '接着放'}」`
    case 'heard': return '写好了点「下一句」'
    case 'done': return '全部放完了'
  }
}

export function useDictationRunner(audio: HTMLAudioElement | null, items: DictationPlayItem[], source: DictationPlay['audio'] | undefined) {
  const runner = useMemo(() => (audio ? new DictationRunner(audio, readRunnerSettings()) : null), [audio])
  useEffect(() => () => runner?.dispose(), [runner])
  useEffect(() => { runner?.setItems(items) }, [runner, items])
  useEffect(() => { if (source) runner?.setSource(source) }, [runner, source])
  const state = useSyncExternalStore(
    runner?.subscribe ?? noopSubscribe,
    runner?.getState ?? idleState,
  )
  return { runner, state }
}

const IDLE: RunnerState = { phase: 'idle', index: 0, pass: 1, remaining: 0, single: false, buffering: false }
const idleState = () => IDLE
const noopSubscribe = () => () => {}
