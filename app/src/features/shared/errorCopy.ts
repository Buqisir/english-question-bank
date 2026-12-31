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

type ApiErrorLike = { status: number; code: string | null; serverMessage: string; retryable: boolean }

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
    retryable: candidate.retryable === true,
  }
}

// 服务器的中文原因里夹着编号或内部字段时，换成老师的话（不登题组号、块号、版式记号）。
const REASON_REWRITES: Array<[RegExp, string]> = [
  [/^(试卷内容超出排版区域|选项文字超出列宽|绑定版本缺少题目答案)：[\s\S]*$/u, '$1'],
  [/^无法生成指定页数的友好 PDF：[^。]*。/u, '无法生成指定页数的友好 PDF。'],
  [/^paper-asset 引用了不存在的小题[\s\S]*$/u, '卷面引用了不存在的小题'],
  [/^无法定位题组 \S+ 的 PDF 分页锚点$/u, '有题组在 PDF 里定位不到'],
]
// 中文原因里夹的西文词：产品名、选项字母、单位、文件后缀（PDF、DeepSeek、A-G、5MB、10.5pt、.docx、YYYY-MM-DD）照登；
// 像代码字段的不登：小写开头（edition、check、paper-asset、versionType）、带点或下划线的（groups.overview）、
// 字母夹数字（economy8），以及工程上的叫法 Canonical。
const PRODUCT_WORDS = new Set(['pdf', 'docx', 'html', 'word', 'ai', 'a3', 'a4', 'json'])
const INTERNAL_WORDS = new Set(['Canonical'])

function isInternalWord(word: string): boolean {
  if (PRODUCT_WORDS.has(word.toLowerCase())) return false
  if (INTERNAL_WORDS.has(word)) return true
  if (/^[A-Z0-9_-]+$/.test(word)) return false
  // 大写开头的驼峰是产品名（DeepSeek），小写开头的才是字段（versionType）。
  return /^[a-z]/.test(word) || /[._]/.test(word) || /[a-z]\d|\d[a-z]/.test(word)
}

/**
 * 能直接给老师看的中文原因；不是就返回 null。
 * 去掉不含汉字的括号（编号、内部原因），套上面的改写；还剩产品名以外的西文词就不算。
 */
export function teacherReason(text: string): string | null {
  let reason = text.trim()
  for (const [pattern, replacement] of REASON_REWRITES) reason = reason.replace(pattern, replacement)
  reason = reason.replace(/[（(][^（）()一-鿿]*[）)]/gu, '').replace(/[。.！!]+$/u, '').trim()
  if (!reason || !/[一-鿿]/u.test(reason)) return null
  const words = reason
    .replace(/\d+(?:\.\d+)?\s*(?:pt|px|mm|cm|KB|MB|GB)\b/g, '')
    .replace(/(^|[\s、，,（(])\.[a-z0-9]{2,5}\b/g, '$1')
    .match(/[A-Za-z][A-Za-z0-9_.-]*[A-Za-z0-9]|[A-Za-z]/g) || []
  if (words.some(isInternalWord)) return null
  return reason
}

/** 这句话是写给老师看的中文吗（见 teacherReason）。 */
export function isChineseReason(text: string): boolean {
  return teacherReason(text) !== null
}

function isNotFoundMessage(message: string): boolean {
  return NOT_FOUND_MESSAGES.has(message) || NOT_FOUND_PREFIXES.some((prefix) => message.startsWith(prefix))
}

/**
 * 服务器说的是什么东西不在了：题组、草稿卷、原卷还是文件。认不出来返回 null，调用处用自己的默认说法。
 * 草稿卷工作台用它，免得「题组已经没了」被说成「这份草稿卷已经不在了」。
 */
export function notFoundSubject(error: unknown): string | null {
  const api = asApiError(error)
  if (!api) return null
  const { code, serverMessage } = api
  if (serverMessage === 'Question group not found' || serverMessage.startsWith('questionGroupId not found: ')) return '这个题组'
  if (code === 'PUBLICATION_NOT_FOUND' || serverMessage === 'Publication not found') return '原卷'
  if (serverMessage === 'Draft paper not found' || serverMessage === 'Current draft paper not found') return '这份草稿卷'
  if (serverMessage === 'Draft item not found') return '这一组'
  if (serverMessage === 'PDF file not found') return '这个文件'
  return null
}

/** 要移除的那一组本来就不在草稿卷里了（服务器回 Draft item not found）：等于已经移除，不算失败。 */
export function isDraftItemAlreadyGone(error: unknown): boolean {
  return asApiError(error)?.serverMessage === 'Draft item not found'
}

function notFound(options?: ErrorCopyOptions): ErrorCopy {
  return { kind: 'not-found', text: `${options?.subject || '要找的内容'}已经不在了，可能已被删除或下架`, retryable: false }
}

const temporary: ErrorCopy = { kind: 'temporary', text: TEMPORARY_TEXT, retryable: true }
const unknown: ErrorCopy = { kind: 'unknown', text: UNKNOWN_TEXT, retryable: true }

// 服务器标了 retryable 的暂时性失败（数据库正忙、排版超时、排版服务断开）。
const BUSY_CODES = new Set(['DATABASE_BUSY'])

/** 浏览器在断网时给 fetch 的报错（Chrome、Safari、Firefox 各一种）。只认这几句，代码自己摔的 TypeError 不算断网。 */
export function isBrowserNetworkFailure(error: unknown): boolean {
  return error instanceof Error && error.name === 'TypeError'
    && (error.message === 'Failed to fetch' || error.message === 'Load failed' || error.message.startsWith('NetworkError'))
}

/** 把任意报错分类并换成一句中文。 */
export function errorCopy(error: unknown, options?: ErrorCopyOptions): ErrorCopy {
  const api = asApiError(error)
  if (api) {
    const { status, code, serverMessage, retryable } = api
    if (status === 0) return temporary
    if (retryable || (code && BUSY_CODES.has(code))) {
      // 「数据库」是工程话，统一说「系统正忙」；排版超时这类有中文原因的照登。
      if (code && BUSY_CODES.has(code)) return { kind: 'temporary', text: '系统正忙，稍后再试', retryable: true }
      return { kind: 'temporary', text: teacherReason(serverMessage) ?? TEMPORARY_TEXT, retryable: true }
    }
    if ((code && NOT_FOUND_CODES.has(code)) || isNotFoundMessage(serverMessage) || status === 404) return notFound(options)
    if (status === 401) return { kind: 'permission', text: '登录已过期，重新登录后再试', retryable: false }
    if (status === 403 || PERMISSION_TOKENS.has(serverMessage)) {
      return { kind: 'permission', text: teacherReason(serverMessage) ?? '这个账号没有权限做这件事', retryable: false }
    }
    // 限流里服务器专门写了中文原因的（比如 AI 今日额度用完）照登，不叫老师马上重试。
    const reason = teacherReason(serverMessage)
    if (status === 429 && reason) return { kind: 'rejected', text: reason, retryable: false }
    if (status === 408 || status === 429 || status >= 500) return temporary
    if (status >= 400) return { kind: 'rejected', text: reason ?? REJECTED_TEXT, retryable: false }
    return unknown
  }
  if (error instanceof Error) {
    if (isBrowserNetworkFailure(error)) return temporary
    // 前端自己写给老师的中文（比如「没找到这份卷面…」）照登；代码异常和英文原文不登。
    const reason = teacherReason(error.message)
    if (reason) return { kind: 'unknown', text: reason, retryable: true }
  }
  return unknown
}

/**
 * 登录页这类「连不上」要分清是哪一头的（BUB-332）：断网说「网络没连上」，服务器出错说「服务器出了点问题」。
 * 别的报错照 errorText。
 */
export const NETWORK_DOWN_TEXT = '网络没连上，检查网络后再试'
export const SERVER_DOWN_TEXT = '服务器出了点问题，稍后再试'

export function connectionErrorText(error: unknown): string {
  const api = asApiError(error)
  if (api ? api.status === 0 : isBrowserNetworkFailure(error)) return NETWORK_DOWN_TEXT
  if (api && api.status >= 500) return SERVER_DOWN_TEXT
  return errorText(error)
}

/** 登录过期时登录页顶上那一句（BUB-332）。 */
export const SESSION_EXPIRED_TEXT = '登录已过期，请重新登录'

/**
 * 「XX失败。」这类原有提示接上原因（BUB-332，词汇模块原来直接显示 error.message 的地方用）：
 * 「认词记录加载失败：暂时没连上，稍后再试。」认不出原因时只说原来那句。原始报错交给 console。
 */
export function failureText(summary: string, error: unknown, options?: ErrorCopyOptions): string {
  console.error(summary, error)
  const copy = errorCopy(error, options)
  if (copy.kind === 'unknown' && copy.text === UNKNOWN_TEXT) return summary
  const head = summary.replace(/[。.！!]+$/u, '').replace(/，请(?:稍后)?重试.*$/u, '')
  return `${head}：${copy.text}。`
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
