/**
 * 录音播放模块（BUB-632）：一个 <audio> 一份，管「放这一段、放得怎样、放不出来怎么办」。不依赖 React 组件。
 *
 * 调用处只说放哪一段；选音轨、省流量音轨放不了换回 MP3、断网后重新加载、句首提前量、句末停都在这里。
 * 放第几遍、留写、逐句循环这些流程留在调用处。
 *
 * - play() 返回的 Promise 一定会收场：ended 放到头了，stopped 被停下（暂停、换段、浏览器不让出声、系统打断），failed 放不出来。
 *   起因：听写页原来只等「放完」，录音中途断掉时那个 Promise 永远不收场，画面一直停在「第 1 遍」。
 * - 缓冲满 0.5 秒才报 buffering，短卡顿不闪。缓冲期间不插手重载：断网约 20 秒以内浏览器自己会接上，重载反而丢掉已下的部分。
 * - playOn() 给播放条和逐句键：没有句末，放到哪由调用处管；放不放得出来只看 phase，不返回 Promise。
 * - 别处直接让这个 <audio> 出声（锁屏上的播放）也认，和 playOn() 一样管。
 * - failed 之后不自动出声，等人再按；再按时先 load()（出过错的 <audio> 直接 play() 永远放不出来）。
 */
import { reportAudioBuffering, reportAudioFailure } from '../../services/clientLog.ts'
import { noteOpusFailure, pickListeningAudioSrc, type ListeningAudioSource } from './listeningAudioSource.ts'

/** floor：句首提前量不越过这里（这段材料的起点），不给就是录音开头。 */
export type ClipRange = { start: number; end: number; floor?: number }
export type ClipResult = 'ended' | 'stopped' | 'failed'
export type ClipPhase = 'idle' | 'playing' | 'buffering' | 'failed'
export type ClipState = { phase: ClipPhase }

/**
 * moveTo() 挪了位置就发在 <audio> 上，画进度的地方听它。录音没加载时（preload="none"）改 currentTime 不会有 seeked，
 * 只听 seeked 的话，没播过先拖进度条，时间还停在 0:00。不能拿 seeked 顶替：这里和逐句控制都靠它知道跳转真的到了。
 */
export const clipMovedEvent = 'clip-moved'

/** 放不动满这么久才算缓冲（media-chrome 的加载指示同一个值）。 */
const BUFFERING_DELAY_MS = 500
/**
 * 缓冲着、一个字节也没再来满这么久，就算放不出来。Chromium 自己约 40 秒放弃并报错，走不到这里；
 * 这是给「既不报错也不再来数据」的情况兜底，保证 play() 收场。
 */
const STALLED_LIMIT_MS = 60_000
const ARRIVED_EDGE = 0.05
const HAVE_FUTURE_DATA = 3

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

export class ClipPlayer {
  readonly audio: HTMLAudioElement
  private state: ClipState = { phase: 'idle' }
  private listeners = new Set<() => void>()
  private attached = false
  private source: ListeningAudioSource | null = null
  private src = ''
  private range: ClipRange | null = null
  /** 想放：按了播放、还没放完也没按暂停。换音轨后接不接着放只看它。 */
  private wanted = false
  private unlocking = false
  /**
   * 不是这里让它出声的：媒体键、耳机、来电结束后系统自己接着放。那时没有句末，会一直放进下一句，
   * 有流程的调用处在这里把它接回来。
   */
  onOutsidePlay: (() => void) | null = null
  private settle: ((result: ClipResult) => void) | null = null
  /** 每次 audio.play() 一个号：换了音轨、停过再放之后，上一次 play() 的失败不算数。 */
  private attempt = 0
  /** 要跳到、还没跳到的秒（没加载时设的 currentTime 有的浏览器不认，加载好再跳一次）。 */
  private seekingTo: number | null = null
  /** 跳转生效前 currentTime 还是上一遍的句末：看到它回到句末之前，才开始等句末。 */
  private arrived = false
  /** 放不出来时停在哪（load() 会把 currentTime 清掉）。 */
  private failedAt = 0
  /** 上次没放出来，再放之前要先 load()。 */
  private needsLoad = false
  private frame = 0
  private bufferingSince: number | null = null
  private bufferingTimer: ReturnType<typeof setTimeout> | undefined
  private stalledTimer: ReturnType<typeof setTimeout> | undefined

  constructor(audio: HTMLAudioElement) {
    this.audio = audio
  }

  getState = () => this.state

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /** 给整份录音（含省流量音轨）；同一份再给一次不重新加载。返回换没换。 */
  setSource(source: ListeningAudioSource): boolean {
    this.attach()
    const same = this.source?.url === source.url
    this.source = source
    if (same) return false
    this.halt('stopped')
    this.set('idle')
    this.range = null
    this.seekingTo = null
    this.changeSrc(pickListeningAudioSrc(source))
    return true
  }

  /** 挪到这一秒，不出声；录音还没加载、或上次没放出来时也管用。 */
  moveTo(seconds: number) {
    this.attach()
    this.recover()
    if (this.state.phase === 'failed') this.set('idle')
    this.seek(seconds)
    this.audio.dispatchEvent(new Event(clipMovedEvent))
  }

  /**
   * 从现在的位置一直放，没有句末。位置在 within 之外（还没开始、已经放到头）就从 within 的开头放。
   * 要在点按里同步调用（iOS Safari 只认这时的 play()）。
   */
  playOn(within?: { startSeconds: number; endSeconds: number }) {
    this.attach()
    // 接过正在放的一段：只让它收场，不停录音。停一下会迟到一个 pause 事件，逐句控制器会当成用户按了暂停，
    // 把刚要放的片段清掉，片段放完就停不下来。
    const { settle } = this
    this.settle = null
    settle?.('stopped')
    this.recover()
    const at = this.position()
    if (within && (at < within.startSeconds || at >= within.endSeconds - ARRIVED_EDGE)) this.seek(within.startSeconds)
    this.wanted = true
    this.start()
  }

  /** 上次没放出来就重新加载，停在断的地方。 */
  private recover() {
    if (this.audio.error || this.needsLoad) this.reload()
  }

  /** 从 start 放到 end。上一段没放完的按 stopped 收场。 */
  play(range: ClipRange): Promise<ClipResult> {
    this.range = range
    const floor = Math.min(range.start, range.floor ?? 0)
    return this.begin(Math.max(0, floor, range.start - sentenceLeadSeconds(this.audio)))
  }

  /** 从停下的地方接着放完这一段。 */
  resume(): Promise<ClipResult> {
    const { range } = this
    if (!range) return Promise.resolve('stopped')
    const at = this.position()
    if (at >= range.end - ARRIVED_EDGE) return this.play(range)
    return this.begin(at)
  }

  pause() {
    this.halt('stopped')
    this.audio.pause()
  }

  /**
   * iOS Safari 只认点按那一下里的 play()。真正放音要等提示音之后的调用处，在点按里先调这个：静音放一下再停。
   * 解锁回来时如果已经在放句子了就不去停它。返回解锁成没成。
   */
  async unlock(): Promise<boolean> {
    this.attach()
    const { audio } = this
    this.recover()
    this.unlocking = true
    audio.muted = true
    try {
      await audio.play()
      if (!this.wanted) audio.pause()
      return true
    } catch {
      return false
    } finally {
      this.unlocking = false
      audio.muted = false
    }
  }

  /** 停下并摘掉监听。之后再用（React 严格模式会卸了又装）会自己重新装上。 */
  dispose() {
    this.halt('stopped')
    if (!this.attached) return
    this.attached = false
    for (const [type, listener] of this.handlers) this.audio.removeEventListener(type, listener)
  }

  private attach() {
    if (this.attached) return
    this.attached = true
    for (const [type, listener] of this.handlers) this.audio.addEventListener(type, listener)
  }

  private set(phase: ClipPhase) {
    if (phase === this.state.phase) return
    this.state = { phase }
    this.noteTrouble(phase)
    this.listeners.forEach(listener => listener())
  }

  /** 放不出来、缓冲太久记进改进日志（BUB-639）。等不及直接关页面的也算，所以缓冲时听 pagehide。 */
  private noteTrouble(phase: ClipPhase) {
    if (phase === 'buffering') {
      this.bufferingSince = performance.now() - BUFFERING_DELAY_MS
      globalThis.addEventListener?.('pagehide', this.noteBuffered)
    } else this.noteBuffered()
    if (phase === 'failed') reportAudioFailure()
  }

  private noteBuffered = () => {
    if (this.bufferingSince === null) return
    reportAudioBuffering(performance.now() - this.bufferingSince)
    this.bufferingSince = null
    globalThis.removeEventListener?.('pagehide', this.noteBuffered)
  }

  /** 现在在第几秒。跳转还没生效、或上次没放出来时，audio.currentTime 不作准，画进度的地方也读这个。 */
  position() {
    if (this.seekingTo !== null) return this.seekingTo
    return this.needsLoad ? this.failedAt : this.audio.currentTime
  }

  private begin(at: number) {
    this.attach()
    this.halt('stopped')
    this.recover()
    this.wanted = true
    const result = new Promise<ClipResult>(resolve => { this.settle = resolve })
    this.seek(at)
    this.start()
    return result
  }

  private seek(at: number) {
    this.arrived = false
    this.seekingTo = at
    this.audio.currentTime = at
  }

  private start() {
    const { audio } = this
    const attempt = ++this.attempt
    audio.muted = false
    // 正缓冲着又按了一次（playOn）：还是同一次缓冲，提示不闪，记的时长也不从头算。
    if (this.state.phase !== 'buffering' || audio.readyState >= HAVE_FUTURE_DATA) this.set('playing')
    this.waitForData()
    cancelAnimationFrame(this.frame)
    this.frame = requestAnimationFrame(this.watch)
    audio.play().catch((reason: unknown) => {
      if (attempt !== this.attempt || !this.wanted) return
      const name = (reason as { name?: string } | null)?.name
      if (name === 'AbortError' || name === 'NotAllowedError') this.halt('stopped')
      else this.breakdown()
    })
  }

  /** load() 和换 src 都会把语速打回默认值：记下来再还原。 */
  private keepRate(change: () => void) {
    const rate = this.audio.playbackRate
    change()
    this.audio.playbackRate = rate
  }

  private reload() {
    const at = this.position()
    this.needsLoad = false
    this.keepRate(() => this.audio.load())
    this.seek(at)
  }

  private changeSrc(src: string) {
    this.src = src
    this.needsLoad = false
    this.keepRate(() => { this.audio.src = src })
  }

  /** 停下来，按 result 收场。 */
  private halt(result: ClipResult) {
    const { settle } = this
    if (this.wanted) this.audio.pause()
    this.wanted = false
    this.settle = null
    this.attempt += 1
    cancelAnimationFrame(this.frame)
    this.clearTimers()
    // 停着时保留 failed：上次没放出来这件事，要到下次再放才翻篇。
    if (result === 'failed') this.set('failed')
    else if (this.state.phase !== 'failed') this.set('idle')
    settle?.(result)
  }

  /** 这条音轨放不了：省流量音轨换回 MP3，从原处接着放；MP3 也放不了就收场。 */
  private breakdown() {
    const { audio, source } = this
    const at = this.position()
    if (source && this.src !== source.url && noteOpusFailure(audio)) {
      this.changeSrc(source.url)
      this.seek(at)
      if (this.wanted) this.start()
      return
    }
    this.giveUp(at)
  }

  private giveUp(at: number) {
    this.failedAt = at
    this.needsLoad = true
    this.seekingTo = null
    if (this.wanted) this.halt('failed')
  }

  private onError = () => {
    // 换过地址之后，旧地址迟到的 error 事件：这时 audio.error 已经清掉。
    if (!this.audio.error) return
    // 1 = 用户中止，不算放不出来。
    if (this.audio.error.code === 1) { if (this.wanted) this.halt('stopped') }
    else this.breakdown()
  }

  private onLoadedMetadata = () => {
    // 加载前设的位置浏览器没认（还在开头）才补跳；停在别处的是用户后来拖的，不动它。
    if (this.seekingTo !== null && this.seekingTo > 0.25 && this.audio.currentTime < 0.25) this.audio.currentTime = this.seekingTo
  }

  private onSeeked = () => {
    if (this.audio.seeking) return
    this.seekingTo = null
    this.arrived = true
  }

  /** 别处让它出声的：有人接（onOutsidePlay）就交给他；没人接就当成想放，没有句末，放到哪由那边管。 */
  private onPlay = () => {
    if (this.wanted || this.unlocking || this.audio.paused) return
    // 没报错、只是等太久收了场，又被媒体键放起来：录音是好的，位置回到看 currentTime。
    if (!this.audio.error) this.needsLoad = false
    if (this.onOutsidePlay) return this.onOutsidePlay()
    this.wanted = true
    this.set('playing')
    if (this.audio.readyState < HAVE_FUTURE_DATA) this.waitForData()
  }

  private onPause = () => {
    // 放到录音末尾也会先来一个 pause，留给 ended。自己停的已经收过场，停了又放的 paused 是 false。
    if (this.wanted && this.audio.paused && !this.audio.ended) this.halt('stopped')
  }

  private onEnded = () => {
    if (this.wanted && this.audio.ended) this.halt('ended')
  }

  private onWaiting = () => {
    if (this.wanted) this.waitForData()
  }

  private onPlaying = () => {
    if (!this.wanted) return
    // 从 0 秒放起时浏览器可能不报 seeked。
    if (!this.audio.seeking) this.seekingTo = null
    this.clearTimers()
    this.set('playing')
  }

  private onProgress = () => {
    if (this.stalledTimer !== undefined) this.watchStalled()
  }

  /** 句末用逐帧看 currentTime，比 timeupdate 准；后台标签页里 rAF 停了，timeupdate 兜底。 */
  private check = () => {
    const { audio, range } = this
    if (!this.settle || !range || audio.seeking) return
    const time = audio.currentTime
    if (time < range.end - ARRIVED_EDGE) this.arrived = true
    else if (this.arrived && time >= range.end) this.halt('ended')
  }

  private watch = () => {
    this.check()
    if (this.settle) this.frame = requestAnimationFrame(this.watch)
  }

  private waitForData() {
    if (this.bufferingTimer !== undefined || this.state.phase === 'buffering') return
    this.bufferingTimer = setTimeout(() => {
      this.bufferingTimer = undefined
      // stalled、waiting 之后手里又有存货了就不算。
      if (!this.wanted || this.audio.readyState >= HAVE_FUTURE_DATA) return
      this.set('buffering')
      this.watchStalled()
    }, BUFFERING_DELAY_MS)
  }

  private watchStalled() {
    clearTimeout(this.stalledTimer)
    this.stalledTimer = setTimeout(() => this.giveUp(this.position()), STALLED_LIMIT_MS)
  }

  private clearTimers() {
    clearTimeout(this.bufferingTimer)
    clearTimeout(this.stalledTimer)
    this.bufferingTimer = undefined
    this.stalledTimer = undefined
  }

  private readonly handlers: ReadonlyArray<readonly [string, () => void]> = [
    ['error', this.onError],
    ['loadedmetadata', this.onLoadedMetadata],
    ['seeked', this.onSeeked],
    ['play', this.onPlay],
    ['pause', this.onPause],
    ['ended', this.onEnded],
    ['waiting', this.onWaiting],
    ['playing', this.onPlaying],
    ['progress', this.onProgress],
    ['timeupdate', this.check],
  ]
}

const players = new WeakMap<HTMLAudioElement, ClipPlayer>()

export function clipPlayer(audio: HTMLAudioElement) {
  let player = players.get(audio)
  if (!player) {
    player = new ClipPlayer(audio)
    players.set(audio, player)
  }
  return player
}
