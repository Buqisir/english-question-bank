/**
 * 一次写入没拿到「成了」的回信时，到底算「没成」还是「说不准」（BUB-630）。
 *
 * - refused：服务器明确说没动。可以说「没成功，东西没变」，可以给「重试」。
 * - unknown：也许已经改了，只是回信没收到，或服务器自己也不确定。先核实，不说「没变」，不让人照着重试。
 *
 * 只有两种算 refused：收到 HTTP 4xx（408 除外）且错误码不以 `_UNKNOWN` 结尾；或错误码在 notDone 里。
 * 其余一律 unknown：没有回信、5xx、2xx 但正文读不出、不认识的异常。
 *
 * notDone 只放「服务器确实在动手之前就退回、却用 5xx 答」的错误码，放之前先在服务器代码里确认。
 *
 * 只按字段认报错（status、code），ApiError 和 ReviewRequestError 都能用。本文件不 import 任何东西，
 * 校验脚本 scripts/verify-write-outcome.mjs 直接载入它。
 */

export type WriteOutcome = 'refused' | 'unknown'

export function writeOutcome(error: unknown, { notDone = [] }: { notDone?: readonly string[] } = {}): WriteOutcome {
  if (!error || typeof error !== 'object') return 'unknown'
  const { status, code } = error as { status?: unknown; code?: unknown }
  // 没有状态码就是没收到服务器的回信，这时的 code 是客户端自己写的，不能当服务器的话。
  if (typeof status !== 'number' || status < 400) return 'unknown'
  if (typeof code === 'string') {
    if (notDone.includes(code)) return 'refused'
    if (code.endsWith('_UNKNOWN')) return 'unknown'
  }
  return status < 500 && status !== 408 ? 'refused' : 'unknown'
}
