// 学习记录待发箱（app/src/services/studyOutbox.ts，BUB-654）的请求带 x-eqb-owner：这条记录是谁的。
// 同一个浏览器在别的标签页换了登录的人，cookie 已经是新的人，旧标签页发来的记录不能记到新的人名下。
// 不带这个头的请求（旧页面、别的调用方）照旧。
import { resolveDataUserId } from './auth.mjs'

export function assertStudyOwner(request, context) {
  const owner = request.headers['x-eqb-owner']
  if (owner === undefined || owner === resolveDataUserId(context)) return
  throw Object.assign(new Error('登录的账号已经换了，这条记录没有存。'), { status: 409, code: 'study_owner_changed' })
}
