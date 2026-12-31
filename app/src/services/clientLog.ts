/**
 * clientLog — 页面报错和卡顿报给服务器（BUB-639，POST /api/client-log）。不记账号，学生扫码页不登录也报。
 *
 * 报五种：没接住的报错、代码块加载失败、接口没连上、超标的慢（LCP / INP / 接口）、录音放不出来或缓冲太久（播放模块 clipPlayer 报）。
 * 同一件事一次打开只报一次，一次打开最多 20 条。断网时先留在内存里，连上再发，不写 localStorage。
 * 只在 main.tsx 里装上才工作；这里出任何错都不能影响页面。报错信息由服务器只留固定句式。
 *
 * 做法参考 Sentry 浏览器端（两个全局入口、去重、噪音名单）；LCP / INP 用 web-vitals，门槛是它定的「差」。
 */
import { randomId } from './randomId.ts'

const MAX_EVENTS = 20
const SEND_DELAY_MS = 1_000
const RETRY_FIRST_MS = 15_000
const MAX_FAILURES = 5
export const SLOW_LCP_MS = 4_000
export const SLOW_INP_MS = 500
// 没有依据数据，上线两周后看记录再调。
export const SLOW_API_MS = 8_000
export const LONG_BUFFER_MS = 5_000
const LOG_PATH = '/api/client-log'

type Detail =
  | { event: 'error'; name: string; message: string; at?: string }
  | { event: 'chunk'; file?: string }
  | { event: 'network'; path: string }
  | { event: 'slow'; kind: 'lcp' | 'inp' | 'api'; ms: number; path?: string }
  | { event: 'audio'; kind: 'failed' }
  | { event: 'audio'; kind: 'buffering'; ms: number }

let installed = false
let stopped = false
let leaving = false
let visit = ''
let reported = 0
let failures = 0
let pending: object[] = []
let timer: ReturnType<typeof setTimeout> | undefined
const seen = new Set<string>()

const CHUNK_FAILURE = /dynamically imported module|Importing a module script failed|Unable to preload CSS/i
const NOISE = /^Script error\.?$|ResizeObserver loop/
const EXTENSION = /\b(?:chrome|moz|safari|safari-web|ms-browser)-extension:\/\//

/** 只取页面名和卷号，别的参数（分享码、题本编号）不带。 */
function place() {
  const { pathname, search } = window.location
  const params = new URLSearchParams(search)
  const vocabulary = /^\/vocabulary\/(listen|dictation)\//.exec(pathname)
  return { view: vocabulary ? `vocabulary-${vocabulary[1]}` : params.get('view') || 'home', paperId: params.get('paperId') || undefined }
}

const isPhone = () => window.matchMedia('(pointer: coarse)').matches && Math.min(window.screen.width, window.screen.height) <= 600

function schedule(delay: number) {
  clearTimeout(timer)
  timer = setTimeout(() => { void send() }, delay)
}

async function send() {
  clearTimeout(timer)
  if (stopped || !pending.length || navigator.onLine === false) return
  const events = pending
  pending = []
  try {
    // 不走 apiFetch：它失败了会再记一条，401 还会弹登录。
    const response = await fetch(LOG_PATH, {
      method: 'POST', keepalive: true, headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ visit, device: isPhone() ? 'phone' : 'desktop', events }),
    })
    if (response.status >= 500) throw new Error(`HTTP ${response.status}`)
    // 4xx（含限速）不重发。总开关关着时服务器回 enabled: false，这次打开就不再发。
    failures = 0
    if (response.ok && (await response.json().catch(() => null))?.enabled === false) stopped = true
  } catch {
    pending = [...events, ...pending]
    failures += 1
    if (failures < MAX_FAILURES) schedule(RETRY_FIRST_MS * 2 ** (failures - 1))
  }
}

function report(key: string, detail: Detail) {
  if (!installed || stopped || reported >= MAX_EVENTS || seen.has(key)) return
  seen.add(key)
  reported += 1
  pending.push({ ...detail, ...place() })
  // 页面正要关或切到后台：等不了，马上发（keepalive）。
  if (document.visibilityState === 'hidden') void send()
  else if (!failures) schedule(SEND_DELAY_MS)
}

const quietly = (run: () => void) => {
  try { run() } catch { /* 报不出去就算了 */ }
}

/** 本站脚本的第一帧：assets/App-x.js:1:234。没有就不带。 */
function ownFrame(stack: string): string | undefined {
  for (const line of stack.split('\n')) {
    const from = line.indexOf(`${window.location.origin}/`)
    if (from < 0) continue
    const match = /^([^\s?#:)]+)[^\s:)]*:(\d+):(\d+)/.exec(line.slice(from + window.location.origin.length + 1))
    if (match) return `${match[1]}:${match[2]}:${match[3]}`
  }
  return undefined
}

/** 没接住的报错。启动失败页（main.tsx）自己接住了，也从这里报。 */
export function reportPageError(error: unknown, fallbackMessage = '') {
  quietly(() => {
    if (!installed || leaving) return
    const known = error instanceof Error ? error : null
    const name = known?.name || 'Error'
    // 服务器原话里可能有标题、姓名，接口报错只报状态和错误码。服务器只认固定句式，300 字够认了。
    const api = name === 'ApiError' ? error as { status?: number; code?: string | null } : null
    const message = (api ? `HTTP ${api.status}${api.code ? ` ${api.code}` : ''}`
      : known ? known.message : typeof error === 'string' ? error : fallbackMessage).slice(0, 300)
    const stack = known?.stack ?? ''
    // 主动中止的不算错；没连上的 apiFetch 已经记过 network。
    if (name === 'AbortError' || (name === 'ApiError' && (error as { status?: number }).status === 0)) return
    if (NOISE.test(message) || EXTENSION.test(stack)) return
    if (CHUNK_FAILURE.test(message)) {
      const file = /([\w.-]+\.(?:m?js|css|tsx?))(?:[?#\s]|$)/.exec(message)?.[1]
      report(`chunk:${file ?? ''}`, { event: 'chunk', file })
      return
    }
    const at = ownFrame(stack)
    report(`error:${name}:${message}:${at ?? ''}`, { event: 'error', name, message, at })
  })
}

function apiPathOf(input: RequestInfo | URL): string | null {
  const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, window.location.href)
  return url.origin === window.location.origin ? url.pathname : null
}

/** apiFetch 没连上（断网、代理断开）。 */
export function reportNetworkFailure(input: RequestInfo | URL) {
  quietly(() => {
    const path = installed && !leaving ? apiPathOf(input) : null
    if (path) report(`network:${path}`, { event: 'network', path })
  })
}

/** apiFetch 收到回应用了多久；没超过门槛不记。切到后台时计时不准，不算。 */
export function reportApiTime(input: RequestInfo | URL, ms: number) {
  if (!installed || ms <= SLOW_API_MS) return
  quietly(() => {
    const path = document.visibilityState === 'hidden' ? null : apiPathOf(input)
    if (path) report(`slow:api:${path}`, { event: 'slow', kind: 'api', ms: Math.round(ms), path })
  })
}

/** 录音放不出来。 */
export function reportAudioFailure() {
  quietly(() => report('audio:failed', { event: 'audio', kind: 'failed' }))
}

/** 录音缓冲了多久（放上、放弃、停下或关页面时报）；没超过门槛不记。 */
export function reportAudioBuffering(ms: number) {
  if (ms <= LONG_BUFFER_MS) return
  quietly(() => report('audio:buffering', { event: 'audio', kind: 'buffering', ms: Math.round(ms) }))
}

async function watchVitals() {
  const { onINP, onLCP } = await import('web-vitals')
  const over = (kind: 'lcp' | 'inp', limit: number) => ({ value }: { value: number }) => quietly(() => {
    if (value > limit) report(`slow:${kind}`, { event: 'slow', kind, ms: Math.round(value) })
  })
  onLCP(over('lcp', SLOW_LCP_MS))
  onINP(over('inp', SLOW_INP_MS))
}

export function installClientLog() {
  if (installed || typeof window === 'undefined') return
  quietly(() => {
    visit = randomId()
    installed = true
    // React 19 没接住的渲染报错也走 window 的 error 事件（createRoot 默认的 reportError），不用另接 onUncaughtError。
    window.addEventListener('error', (event) => reportPageError(event.error, event.message))
    window.addEventListener('unhandledrejection', (event) => reportPageError(event.reason))
    window.addEventListener('vite:preloadError', (event) => reportPageError((event as Event & { payload?: unknown }).payload))
    window.addEventListener('online', () => { failures = 0; void send() })
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') void send() })
    // 离开页面时浏览器会掐断没回来的请求，那不是断网；超标的慢照样报（INP 到离开才定）。
    window.addEventListener('beforeunload', () => { leaving = true; setTimeout(() => { leaving = false }, 3_000) })
    window.addEventListener('pageshow', () => { leaving = false })
    const idle = window.requestIdleCallback ?? ((run: () => void) => setTimeout(run, 2_000))
    window.addEventListener('load', () => idle(() => { void watchVitals().catch(() => {}) }), { once: true })
  })
}
