// Dev (Vite proxy) and production (Caddy) both use same-origin API paths.
export function apiPath(path: string) {
  if (typeof window === 'undefined') return path
  return path
}

export function decodeHeaderValue(value: string | null) {
  if (!value) return ''
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

// Extract a server `{ error }` message from a non-ok response body, falling back
// to the provided string. Mirrors the previously inlined/duplicated extraction
// (`(await response.json().catch(() => null)) as { error?: string } | null`).
export async function errorMessageFromResponse(response: Response, fallback: string) {
  const data = (await response.json().catch(() => null)) as { error?: string } | null
  return data?.error || fallback
}

// Same extraction, returned pre-wrapped as an Error (matches the old `parseError`
// helpers in paperImport / paperImportAi).
export async function errorFromResponse(response: Response, fallback: string) {
  return new Error(await errorMessageFromResponse(response, fallback))
}

// 客户端统一的接口报错：带 HTTP 状态、服务器的错误码（有就带）和服务器原话。
// 只给程序判断和控制台用，不给老师看；给老师看的话由 features/shared/errorCopy.ts 按状态、错误码换成中文。
// status 0 表示请求没发出去或没收到回应（断网、代理断开）。
export class ApiError extends Error {
  status: number
  code: string | null
  serverMessage: string
  /** 服务器说再试一次可能就好（正文里的 `retryable: true`，比如数据库正忙、排版超时）。 */
  retryable: boolean

  constructor(status: number, serverMessage = '', code: string | null = null, options: { retryable?: boolean; cause?: unknown } = {}) {
    super(`HTTP ${status}${code ? ` ${code}` : ''}${serverMessage ? `: ${serverMessage}` : ''}`, options.cause === undefined ? undefined : { cause: options.cause })
    this.name = 'ApiError'
    this.status = status
    this.code = code
    this.serverMessage = serverMessage
    this.retryable = options.retryable === true
  }
}

export const NETWORK_ERROR_CODE = 'NETWORK_UNREACHABLE'

// 读失败回应的正文：`{ error, code }`、词汇服务那种 `{ error: 错误码, message: 原话 }`，
// 或者代理给的 HTML 页（不是 JSON 就没有原话）。
export async function apiErrorFromResponse(response: Response): Promise<ApiError> {
  const data = (await response.json().catch(() => null)) as Record<string, unknown> | null
  const error = typeof data?.error === 'string' ? data.error : ''
  const message = typeof data?.message === 'string' ? data.message : ''
  const options = { retryable: data?.retryable === true }
  if (typeof data?.code === 'string' && data.code) return new ApiError(response.status, error || message, data.code, options)
  if (error && message) return new ApiError(response.status, message, error, options)
  return new ApiError(response.status, error || message, null, options)
}

const protectedAccessObservers = new Set<() => void>()

export function onProtectedAccessDenied(observer: () => void) {
  protectedAccessObservers.add(observer)
  return () => { protectedAccessObservers.delete(observer) }
}

// fetch 本身被拒（断网、代理断开）时换成 status 0 的 ApiError；主动中止（AbortError）照原样抛出。
export async function apiFetch(input: RequestInfo | URL, init?: RequestInit,
  options?: { keepNativeNetworkErrors?: boolean }): Promise<Response> {
  // Observers are bound to the lease in effect when this request was sent.
  const observers = protectedAccessObservers.size ? [...protectedAccessObservers] : null
  let response: Response
  try {
    response = await fetch(input, init)
  } catch (error) {
    if (options?.keepNativeNetworkErrors || (error instanceof Error && error.name === 'AbortError')) throw error
    throw new ApiError(0, '', NETWORK_ERROR_CODE, { retryable: true, cause: error })
  }
  if (observers && (response.status === 401 || response.status === 403)) {
    const origin = window.location.origin
    const path = response.url.startsWith(origin + '/') ? response.url.slice(origin.length) : ''
    if (path.startsWith('/paper-assets/')
      || (path.startsWith('/api/') && !/^\/api\/(?:auth\/|public\/|agent\/|import-agent-|health(?:\?|$))/.test(path))) {
      for (const observer of observers) observer()
    }
  }
  return response
}

// Existing callers that present the browser's network error keep it while observing access denials.
export function apiFetchKeepingNetworkErrors(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  return apiFetch(input, init, { keepNativeNetworkErrors: true })
}
