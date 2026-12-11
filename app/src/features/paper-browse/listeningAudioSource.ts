/**
 * 听力省流量（F2，线程「做省流量听力音轨」）：选哪条音轨、出错怎么退、省流量偏好。
 *
 * - 服务器在开关打开、侧库有这份录音的 Opus 时，在 listeningAudio 上多给 renditions；
 *   这里挑能放的那条，挑不出就用原来的 MP3。<audio> 仍只有一个 src，别处直接写 audio.src 的代码不用改。
 * - 苹果的 WebKit（iPhone、iPad 上所有浏览器，Mac 上的 Safari）先一律走 MP3：网上有 Safari 播 WebM Opus
 *   不稳的报告（WebKit bug 238546），等 Owner 真机测试的结果再放开，只改 OPUS_ON_APPLE_WEBKIT 这一行。
 * - Opus 播放出错（不支持或解码失败）→ 播放器换回 MP3 接着放，本次会话以后都用 MP3，并报一次给服务器（带 UA）。
 * - 省流量是全站一个偏好：存本机；没设过时跟随浏览器的 Save-Data（只有 Chromium 有，iPhone 没有，
 *   所以整卷播放条的「⋯」里有手动开关）。题本页、今日听力、伴听连播只读 prefersSaveData()。
 */
import { useSyncExternalStore } from 'react'
import { apiFetch, apiPath } from '../../services/httpClient.ts'

export type ListeningRendition = {
  id: string
  url: string
  /** 带 codecs 的类型，直接给 canPlayType。 */
  mediaType: string
  byteLength: number
}

export type ListeningAudioSource = {
  url: string
  byteLength?: number
  renditions?: ReadonlyArray<ListeningRendition>
}

/** Owner 真机测试通过后改成 true，苹果设备也用 Opus。 */
export const OPUS_ON_APPLE_WEBKIT = false

const FAILED_KEY = 'eqb-listening-opus-failed-v1'
const SAVE_DATA_KEY = 'eqb-listening-save-data-v1'

export function isAppleWebKit(nav: Pick<Navigator, 'userAgent' | 'maxTouchPoints'> | undefined = globalThis.navigator): boolean {
  if (!nav) return false
  const ua = nav.userAgent || ''
  if (/iPhone|iPad|iPod/.test(ua)) return true
  // iPadOS 默认报桌面 Mac 的 UA，靠触点数认出来。
  if (/Macintosh/.test(ua) && (nav.maxTouchPoints ?? 0) > 1) return true
  // Mac 上的 Safari：有 AppleWebKit 和 Safari，没有 Chromium 系或 Firefox 的标记。
  return /AppleWebKit/.test(ua) && /Safari\//.test(ua) && !/Chrome|Chromium|Edg\/|OPR\/|Firefox/.test(ua)
}

function sessionFlag(key: string): boolean {
  try { return globalThis.sessionStorage?.getItem(key) === '1' } catch { return false }
}

let probe: HTMLAudioElement | null = null
function canPlay(type: string): boolean {
  if (typeof document === 'undefined') return false
  probe ??= document.createElement('audio')
  return probe.canPlayType(type) === 'probably'
}

/** 能用的省流量音轨；没有就 null（用 MP3）。 */
export function pickListeningRendition(audio: ListeningAudioSource | null | undefined): ListeningRendition | null {
  const opus = audio?.renditions?.find(entry => entry.id === 'opus24')
  if (!opus) return null
  if (!OPUS_ON_APPLE_WEBKIT && isAppleWebKit()) return null
  if (sessionFlag(FAILED_KEY)) return null
  return canPlay(opus.mediaType) ? opus : null
}

/** <audio> 的 src：能用 Opus 就用 Opus，否则 MP3。 */
export function pickListeningAudioSrc(audio: ListeningAudioSource): string
export function pickListeningAudioSrc(audio: ListeningAudioSource | null | undefined): string | undefined
export function pickListeningAudioSrc(audio: ListeningAudioSource | null | undefined): string | undefined {
  if (!audio) return undefined
  return pickListeningRendition(audio)?.url ?? audio.url
}

/** 一条录音实际要下载多少字节（用于「约 x MB」）。 */
/**
 * 正在放的那条音轨的大小：src 是某条 rendition 就用它的大小，否则就是 MP3 本身。
 * iPhone 走 MP3、Opus 出错换回 MP3 时都显示 MP3 的真实大小，不显示 Opus 的。
 */
export function listeningAudioBytes(audio: ListeningAudioSource | null | undefined, src: string | null | undefined): number | null {
  if (!audio || !src) return null
  const rendition = audio.renditions?.find(item => item.url === src)
  if (rendition) return rendition.byteLength
  return src === audio.url ? audio.byteLength ?? null : null
}

/** 「约 4 MB」：1 MB 以下写一位小数，以上取整。 */
export function formatAudioSize(bytes: number): string {
  const mb = bytes / (1024 * 1024)
  return `约 ${mb < 1 ? Math.max(0.1, Math.round(mb * 10) / 10).toFixed(1) : Math.round(mb)} MB`
}

/**
 * 播放出错时调用：当前放的是 Opus 音轨（不是用户中止）就记下「本次会话不再用 Opus」、报一次给服务器，
 * 返回 true，由播放器换回 MP3；别的错误返回 false，照旧显示「录音未能播放」。
 */
export function noteOpusFailure(element: HTMLAudioElement): boolean {
  if (!/\.webm(?:$|[?#])/.test(element.currentSrc || element.getAttribute('src') || '')) return false
  const code = element.error?.code ?? null
  // 1 = 用户中止，不算格式问题。
  if (code === 1) return false
  // 2 = 网络断了：这次换回 MP3，但不记会话标记（Opus 本身能放，别让其它播放器跟着换）。
  if (code !== 2 && !sessionFlag(FAILED_KEY)) {
    try { globalThis.sessionStorage?.setItem(FAILED_KEY, '1') } catch { /* 存不了就每次都先试 Opus，不影响播放 */ }
    void apiFetch(apiPath('/api/listening-renditions/fallback'), {
      method: 'POST', headers: { 'content-type': 'application/json' }, keepalive: true,
      body: JSON.stringify({ rendition: 'opus24', mediaError: code }),
    }).catch(() => {})
  }
  return true
}

// ---- 省流量偏好 ----

const listeners = new Set<() => void>()

function storedSaveData(): boolean | null {
  try {
    const value = globalThis.localStorage?.getItem(SAVE_DATA_KEY)
    return value === 'on' ? true : value === 'off' ? false : null
  } catch { return null }
}

function browserSaveData(): boolean {
  const connection = (globalThis.navigator as Navigator & { connection?: { saveData?: boolean } } | undefined)?.connection
  return connection?.saveData === true
}

/**
 * 「省流量」开关在这台设备上有没有用。苹果 WebKit 现在只有 MP3 一条，开了也照样下整卷 MP3，
 * 所以先不出现（Fable 12-10 定）；苹果专用省流量轨上线时把 OPUS_ON_APPLE_WEBKIT 或这里放开。
 */
export function saveDataToggleAvailable(nav: Pick<Navigator, 'userAgent' | 'maxTouchPoints'> | undefined = globalThis.navigator): boolean {
  return OPUS_ON_APPLE_WEBKIT || !isAppleWebKit(nav)
}

/** 现在是不是省流量模式：本机设过就按设的，没设过跟随浏览器 Save-Data（Chromium 才有）。苹果上恒为 false。 */
export function prefersSaveData(): boolean {
  if (!saveDataToggleAvailable()) return false
  return storedSaveData() ?? browserSaveData()
}

export function setSaveDataPreference(on: boolean) {
  try { globalThis.localStorage?.setItem(SAVE_DATA_KEY, on ? 'on' : 'off') } catch { /* 存不了就只在这一页生效 */ }
  cached = on
  for (const listener of listeners) listener()
}

let cached: boolean | null = null
function subscribe(listener: () => void) {
  listeners.add(listener)
  const onStorage = (event: StorageEvent) => {
    if (event.key === SAVE_DATA_KEY) { cached = null; listener() }
  }
  globalThis.addEventListener?.('storage', onStorage)
  return () => {
    listeners.delete(listener)
    globalThis.removeEventListener?.('storage', onStorage)
  }
}
function snapshot() {
  cached ??= prefersSaveData()
  return cached
}

/** 组件里读省流量偏好；别处改了（包括别的标签页）会跟着变。 */
export function useSaveData(): boolean {
  return useSyncExternalStore(subscribe, snapshot, () => false)
}

// 省流量 Opus 放不了、正在换回 MP3 的元素：这期间 play() 的失败不算录音坏了（整卷条和题本页播放键都看它）。
export const fallingBack = new WeakSet<HTMLAudioElement>()
// 最近一次按播放的时间：Opus 在第一次加载时就失败（还没开始放），换回 MP3 后据此决定接着放。
export const playRequestedAt = new WeakMap<HTMLAudioElement, number>()

/** 这个元素正在从 Opus 换回 MP3（换好后会自己接着放）：调用处别把这次 play() 失败当成录音坏了。 */
export function isFallingBackToMp3(audio: HTMLAudioElement) {
  return fallingBack.has(audio)
}
