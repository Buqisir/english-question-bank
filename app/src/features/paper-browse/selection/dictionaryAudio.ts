import { WORD_AUDIO_PATH, allowedAudioUrl, allowedClipUrl, sentenceClipUrl } from '../../../../../shared/paper-dictionary/audioUrl.mjs'
import type { AudioIconState } from '../../../icons/MotionIcons'
import { trackAudioIconState } from '../../../hooks/useAudioIconState'

let active: HTMLAudioElement | null = null
let detach: (() => void) | null = null

// 查词卡发音按钮的图标状态：哪一个录音（主地址）在等待 / 发声。换备用地址时保持 waiting。
type Snapshot = { key: string; state: AudioIconState }
let snapshot: Snapshot = { key: '', state: 'idle' }
const listeners = new Set<() => void>()
function setSnapshot(next: Snapshot) {
  if (next.key === snapshot.key && next.state === snapshot.state) return
  snapshot = next
  for (const listener of listeners) listener()
}
export function subscribeDictionaryAudio(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
export function getDictionaryAudioSnapshot() {
  return snapshot
}

// 真题录音里的一句（几十 KB）放完留着：再听一遍不重新下载，指上按钮时也先建好放在这里。只留最近几句。
const CLIPS_KEPT = 8
const clips = new Map<string, HTMLAudioElement>()

function clipElement(url: string) {
  let audio = clips.get(url)
  if (audio?.error) audio = undefined
  clips.delete(url)
  if (!audio) {
    audio = new Audio()
    audio.preload = 'auto'
    audio.src = url
  }
  clips.set(url, audio)
  for (const [oldUrl, old] of clips) {
    if (clips.size <= CLIPS_KEPT) break
    if (old === active) continue
    clips.delete(oldUrl)
    old.removeAttribute('src')
    old.load()
  }
  return audio
}

// 每次播放一个号：同一句复用一个 <audio>，上一次 play() 迟到的失败不能停掉这一次。
let attempt = 0

function release() {
  attempt += 1
  detach?.()
  detach = null
  if (!active) return
  active.pause()
  if (clips.get(active.getAttribute('src') ?? '') === active) {
    active = null
    return
  }
  active.removeAttribute('src')
  active.load()
  active = null
}

export function stopDictionaryAudio() {
  release()
  setSnapshot({ key: snapshot.key, state: 'idle' })
}

function playOnce(url: string, key: string, kept?: HTMLAudioElement): Promise<'played' | 'aborted'> {
  release()
  const audio = kept ?? new Audio()
  if (kept) {
    if (audio.currentTime > 0) audio.currentTime = 0
  } else {
    audio.preload = 'none'
    audio.src = url
  }
  active = audio
  const mine = attempt
  setSnapshot({ key, state: 'waiting' })
  // 开播前的加载错误由 play() 的拒绝处理（可能还要换备用地址），这里不提前回到 idle，免得图标闪一下。
  let started = false
  detach = trackAudioIconState(audio, (state) => {
    if (active !== audio) return
    if (state === 'playing') started = true
    if (state === 'idle' && !started) return
    setSnapshot({ key, state })
  })
  return audio.play().then(() => 'played' as const, (error: unknown) => {
    if (mine !== attempt) return 'aborted' as const
    release()
    if (error instanceof DOMException && error.name === 'AbortError') return 'aborted' as const
    throw error
  })
}

/** 指上或按下读音按钮时先取这一条（十几 KB），松手就能响。旧录音照旧点了再取。 */
export function prepareDictionaryAudio(url: string) {
  if (WORD_AUDIO_PATH.test(url)) clipElement(url)
}

export async function playDictionaryAudio(url: string, fallbackUrl?: string): Promise<void> {
  const allowed = allowedAudioUrl(url)
  const fallback = fallbackUrl ? allowedAudioUrl(fallbackUrl) : null
  if (!allowed) throw new Error('暂无录音')
  try {
    await playOnce(allowed, url, WORD_AUDIO_PATH.test(allowed) ? clipElement(allowed) : undefined)
    return
  } catch (error) {
    // 浏览器拒绝自动播放不是录音坏了，换一个文件也一样放不出。
    const blocked = error instanceof DOMException && error.name === 'NotAllowedError'
    if (!fallback || blocked) {
      setSnapshot({ key: url, state: 'idle' })
      throw new Error('暂时无法播放', { cause: error })
    }
  }
  try {
    await playOnce(fallback, url)
  } catch (error) {
    setSnapshot({ key: url, state: 'idle' })
    throw new Error('暂时无法播放', { cause: error })
  }
}

// 词条页「听录音里怎么读」：放已发布听力录音的一句，地址白名单见 allowedClipUrl。和查词发音共用一个播放位，
// 一次只响一个。只向服务器要这一句的字节（sentenceClipUrl）；拿不到时退回跳着放整卷录音。
export async function playDictionaryClip(url: string, start: number, end: number, key: string): Promise<void> {
  const clipUrl = sentenceClipUrl(url, start, end)
  if (!clipUrl) throw new Error('暂无录音')
  const clip = clipElement(clipUrl)
  try {
    await playOnce(clipUrl, key, clip)
  } catch (error) {
    // 走到这里的都是当前这一次（被后来的点击或停止顶掉的不抛错）。浏览器不让出声时换个地址也一样。
    if (error instanceof DOMException && error.name === 'NotAllowedError') {
      setSnapshot({ key, state: 'idle' })
      throw new Error('暂时无法播放', { cause: error })
    }
    await playFromRecording(url, start, end, key, clip)
  }
}

/** 指上或按下「原声」时先取这一句，松手就能响。 */
export function prepareDictionaryClip(url: string, start: number, end: number) {
  const clipUrl = sentenceClipUrl(url, start, end)
  if (clipUrl) clipElement(clipUrl)
}

// 整卷录音里跳到这一句：媒体片段 #t=起,止 让浏览器从句首开始；再用 timeupdate 兜底在句尾停下。
// 沿用点按时放过的那个 <audio>：iPhone 只让点按过的元素在之后再出声。
async function playFromRecording(url: string, start: number, end: number, key: string, tapped: HTMLAudioElement): Promise<void> {
  const allowed = allowedClipUrl(url)
  for (const [kept, element] of clips) if (element === tapped) clips.delete(kept)
  tapped.src = `${allowed}#t=${start.toFixed(2)},${end.toFixed(2)}`
  let result: 'played' | 'aborted'
  try {
    result = await playOnce(tapped.src, key, tapped)
  } catch (error) {
    setSnapshot({ key, state: 'idle' })
    throw new Error('暂时无法播放', { cause: error })
  }
  if (result !== 'played' || active !== tapped) return
  const stopAtEnd = () => {
    if (active !== tapped) return tapped.removeEventListener('timeupdate', stopAtEnd)
    if (tapped.currentTime >= end) stopDictionaryAudio()
  }
  tapped.addEventListener('timeupdate', stopAtEnd)
}
