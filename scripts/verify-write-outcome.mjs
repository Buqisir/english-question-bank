#!/usr/bin/env node
// BUB-630：写入没拿到「成了」的回信时，「没成」和「说不准」只有一条规矩（app/src/features/shared/writeOutcome.ts）。
// 起因：转正、撤回没收到回信也说「没成功，公开版没变」，而服务器上其实已经改了。
import assert from 'node:assert/strict'
import { writeOutcome } from '../app/src/features/shared/writeOutcome.ts'
import { ApiError } from '../app/src/services/httpClient.ts'

const reply = (status, code) => Object.assign(new Error('服务器原话'), { status, code })
const busy = 'IMPORT_REVIEW_PROMOTION_MEMORY_BUSY'
const cases = [
  // 服务器明确退回
  ...[400, 401, 403, 404, 409, 413, 422, 429].map(status => [`HTTP ${status}`, reply(status), 'refused']),
  ['409 带普通错误码', reply(409, 'IMPORT_REVIEW_PROMOTION_BUSY'), 'refused'],
  ['ApiError 404，没有错误码', new ApiError(404, 'Draft item not found'), 'refused'],
  // 服务器自己也不确定
  ['409 带 _UNKNOWN', reply(409, 'IMPORT_REVIEW_PROMOTION_UNKNOWN'), 'unknown'],
  ...[408, 500, 502, 503, 504].map(status => [`HTTP ${status}`, reply(status), 'unknown']),
  ['503，错误码没登记', reply(503, busy), 'unknown'],
  // 没有可信的回信
  ['断网（浏览器原生报错）', new TypeError('Failed to fetch'), 'unknown'],
  ['断网（ApiError status 0）', new ApiError(0, '', 'NETWORK_UNREACHABLE'), 'unknown'],
  ['2xx 但正文读不出', new ApiError(200, '', 'INVALID_RESPONSE'), 'unknown'],
  ['主动中止', new DOMException('aborted', 'AbortError'), 'unknown'],
  ['undefined', undefined, 'unknown'], ['null', null, 'unknown'], ['字符串', 'boom', 'unknown'],
]
for (const [name, error, expected] of cases) assert.equal(writeOutcome(error), expected, name)

assert.equal(writeOutcome(reply(503, busy), { notDone: [busy] }), 'refused', '登记过的错误码算没动')
assert.equal(writeOutcome(reply(503, 'OTHER'), { notDone: [busy] }), 'unknown', '没登记的不受影响')
assert.equal(writeOutcome(new ApiError(0, '', 'NETWORK_UNREACHABLE'), { notDone: ['NETWORK_UNREACHABLE'] }), 'unknown',
  '没有回信时，客户端自己写的错误码不能当成服务器的话')
console.log(`PASS writeOutcome：${cases.length + 3} 种回信分得清「没成」和「说不准」`)
