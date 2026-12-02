/**
 * 报错换成老师看得懂的中文：全站一处（DESIGN.md §9「错误 = 发生了什么 + 下一步」）。
 *
 * 接口报错统一是 services/httpClient.ts 的 ApiError（HTTP 状态、错误码、服务器原话）。这里按状态和错误码分成五类：
 * - not-found：东西已经不在了。不给「重试」，再试也找不到。
 * - permission：登录过期或账号没有权限。
 * - rejected：服务器有理由地拒了（校验不过、不允许）。服务器原话是中文时照登（比如「存在空选项」、听力成对的规则），
 *   英文原话不登，换成一句通用的话。不给「重试」，原样再点一次结果一样。
 * - temporary：5xx、超时、限流、断网。说「暂时没连上，稍后再试」，给「重试」。
 * - unknown：认不出来的。不登原文，给「重试」。
 * 英文原话和裸状态码从不给老师看，原始报错只进控制台。
 *
 * 本文件不 import 任何东西（按字段认 ApiError），校验脚本 scripts/verify-error-copy-mainline.mjs 直接载入它。
 */

export type ErrorKind = 'not-found' | 'permission' | 'rejected' | 'temporary' | 'unknown'

export type ErrorCopy = {
  kind: ErrorKind
  /** 一句话，不带句号，也不带「：」，可以直接接在 Notice 的 detail 上，或者接在「XX没成功：」后面。 */
  text: string
  /** 再试一次有没有可能好：只有这时候才给「重试」。 */
  retryable: boolean
}

export type ErrorCopyOptions = {
  /** not-found 时说的是什么东西，比如「这个题组」「这份卷」。默认「要找的内容」。 */
  subject?: string
}

const TEMPORARY_TEXT = '暂时没连上，稍后再试'
const UNKNOWN_TEXT = '出了点意外，可以再试一次'
const REJECTED_TEXT = '这一步做不了'

// 服务器用错误码标明「不存在」的。
const NOT_FOUND_CODES = new Set(['PUBLICATION_NOT_FOUND', 'IMPORT_REVIEW_NOT_FOUND'])

// 服务器还在用英文原话说「不存在」的（server/ 里的 404 和几处 400，比如草稿卷加题组时题组已经没了）。
// 只认这几句整句或前缀，不拿 /not found/ 去泛匹配。
const NOT_FOUND_MESSAGES = new Set([
  'Question group not found',
  'Question not found',
  'Draft paper not found',
  'Draft item not found',
  'Current draft paper not found',
  'Paper set not found',
  'PDF file not found',
  'Publication not found',
  'Published listening materials not found',
  'Paper asset file not found',
])
const NOT_FOUND_PREFIXES = ['questionGroupId not found: ']

// 服务器的英文错误码（不是给人看的话）。
const PERMISSION_TOKENS = new Set(['not_authenticated', 'forbidden', 'agent_account_scope_forbidden'])

type ApiErrorLike = { status: number; code: string | null; serverMessage: string }

function asApiError(error: unknown): ApiErrorLike | null {
  if (!error || typeof error !== 'object') return null
  const candidate = error as Record<string, unknown>
  if (typeof candidate.status !== 'number') return null
  const serverMessage = typeof candidate.serverMessage === 'string'
    ? candidate.serverMessage
    : typeof candidate.message === 'string' ? candidate.message : ''
  return {
    status: candidate.status,
    code: typeof candidate.code === 'string' && candidate.code ? candidate.code : null,
    serverMessage,
  }
}

/**
 * 这句话是写给老师看的中文吗：有汉字，而且没有成句的英文（两个以上用空格隔开的英文词）。
 * 句子里夹一个编号（application-writing、group-2026-i-reading-a）或 PDF 这类词不算英文句子。
 */
export function isChineseReason(text: string): boolean {
  const trimmed = text.trim()
  if (!trimmed || !/[一-鿿]/.test(trimmed)) return false
  return !/[A-Za-z]{2,}\s+[A-Za-z]{2,}/.test(trimmed)
}

function reasonText(text: string): string {
  return text.trim().replace(/[。.！!]+$/u, '')
}

function isNotFoundMessage(message: string): boolean {
  return NOT_FOUND_MESSAGES.has(message) || NOT_FOUND_PREFIXES.some((prefix) => message.startsWith(prefix))
}

function notFound(options?: ErrorCopyOptions): ErrorCopy {
  return { kind: 'not-found', text: `${options?.subject || '要找的内容'}已经不在了，可能已被删除或下架`, retryable: false }
}

const temporary: ErrorCopy = { kind: 'temporary', text: TEMPORARY_TEXT, retryable: true }
const unknown: ErrorCopy = { kind: 'unknown', text: UNKNOWN_TEXT, retryable: true }

// 浏览器在断网时给 fetch 的报错（Chrome、Safari、Firefox 各一种）。只认这几句，代码自己摔的 TypeError 不算断网。
function isBrowserNetworkFailure(error: Error): boolean {
  return error.name === 'TypeError'
    && (error.message === 'Failed to fetch' || error.message === 'Load failed' || error.message.startsWith('NetworkError'))
}

/** 把任意报错分类并换成一句中文。 */
export function errorCopy(error: unknown, options?: ErrorCopyOptions): ErrorCopy {
  const api = asApiError(error)
  if (api) {
    const { status, code, serverMessage } = api
    if (status === 0) return temporary
    if ((code && NOT_FOUND_CODES.has(code)) || isNotFoundMessage(serverMessage) || status === 404) return notFound(options)
    if (status === 401) return { kind: 'permission', text: '登录已过期，重新登录后再试', retryable: false }
    if (status === 403 || PERMISSION_TOKENS.has(serverMessage)) {
      return { kind: 'permission', text: isChineseReason(serverMessage) ? reasonText(serverMessage) : '这个账号没有权限做这件事', retryable: false }
    }
    // 限流里服务器专门写了中文原因的（比如 AI 今日额度用完）照登，不叫老师马上重试。
    if (status === 429 && isChineseReason(serverMessage)) return { kind: 'rejected', text: reasonText(serverMessage), retryable: false }
    if (status === 408 || status === 429 || status >= 500) return temporary
    if (status >= 400) {
      return { kind: 'rejected', text: isChineseReason(serverMessage) ? reasonText(serverMessage) : REJECTED_TEXT, retryable: false }
    }
    return unknown
  }
  if (error instanceof Error) {
    if (isBrowserNetworkFailure(error)) return temporary
    // 前端自己写给老师的中文（比如「没找到这份卷面…」）照登；代码异常和英文原文不登。
    if (isChineseReason(error.message)) return { kind: 'unknown', text: reasonText(error.message), retryable: true }
  }
  return unknown
}

/** 只要那一句话（接在 Notice 的 detail 上，或者放进只装得下一个字符串的地方）。 */
export function errorText(error: unknown, options?: ErrorCopyOptions): string {
  return errorCopy(error, options).text
}

/** 「XX没成功：原因。」一句说完；原始报错交给 console 供排查。认不出的报错照旧说「XX没成功，可以再试一次。」 */
export function describeError(task: string, error: unknown, options?: ErrorCopyOptions): string {
  console.error(task, error)
  const copy = errorCopy(error, options)
  if (copy.kind === 'unknown' && copy.text === UNKNOWN_TEXT) return `${task}没成功，可以再试一次。`
  return `${task}没成功：${copy.text}。`
}
