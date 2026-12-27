// 旧义项改挂接口（BUB-561，契约 §7.8；只给 Owner 和导题账号）：
//   POST /api/paper-dictionary/sense-moves  { action: move|reattach|undo, reason, ruleVersion, maxPapers?, dryRun?, expect? }
// 改哪些行由服务端按 sense-moves.json 的 moves 表推出（undo 按 ruleVersion 读日志），调用方不传行。
// reattach：早先改过字重发的卷，把没跟过来的旧判义按原句挂回（reattach.mjs，BUB-720）。
// 先 dryRun: true 预演：只读，返回这一批（按卷号最多 maxPapers 份）各类的数、拒收的行和剩下的数；
// 执行时带 expect: { rows, digest }，对不上 409、什么也不写。换词条和退回待判的卷排队重新匹配，一批最多 15 份。
import { publicErrorMessage } from '../publicError.mjs'
import { defineRoute } from '../router/index.mjs'
import { DIGEST_PATTERN, RULE_VERSION_PATTERN, actorOf } from './senseMisfitRoutes.mjs'
import { SENSE_MOVE_ACTIONS, SENSE_MOVE_MAX_PAPERS } from './senseMoves.mjs'

const KEYS = new Set(['action', 'reason', 'ruleVersion', 'maxPapers', 'dryRun', 'expect'])
const bad = message => Object.assign(new Error(message), { status: 400 })

export function parseSenseMoveBody(body) {
  const { action, reason, ruleVersion, maxPapers = SENSE_MOVE_MAX_PAPERS, dryRun = false, expect = null } = body ?? {}
  const extra = Object.keys(body ?? {}).filter(key => !KEYS.has(key))
  if (extra.length) throw bad(`不认识的参数：${extra.join('、')}（要改的行由服务端按 sense-moves.json 推出）`)
  if (!SENSE_MOVE_ACTIONS.includes(action)) throw bad('action 只能是 move、reattach 或 undo')
  if (typeof reason !== 'string' || !reason.trim() || reason.length > 200) throw bad('reason 要写，最多 200 字')
  if (typeof ruleVersion !== 'string' || !RULE_VERSION_PATTERN.test(ruleVersion)) throw bad('ruleVersion 要写，撤回按它找')
  if (!Number.isInteger(maxPapers) || maxPapers < 1 || maxPapers > SENSE_MOVE_MAX_PAPERS) throw bad(`maxPapers 要在 1 到 ${SENSE_MOVE_MAX_PAPERS} 之间`)
  if (typeof dryRun !== 'boolean') throw bad('dryRun 只能是 true 或 false')
  if (!dryRun && !(expect && Number.isInteger(expect.rows) && expect.rows >= 0 && typeof expect.digest === 'string' && DIGEST_PATTERN.test(expect.digest))) {
    throw bad('执行前先 dryRun 预演，并把预演的 { rows, digest } 作为 expect 带上')
  }
  return { action, reason: reason.trim(), ruleVersion, maxPapers, dryRun, expect: dryRun ? null : { rows: expect.rows, digest: expect.digest } }
}

export function createSenseMoveRoutes() {
  return [
    defineRoute('POST', /^\/api\/paper-dictionary\/sense-moves$/, async ({ request, response, context }) => {
      response.setHeader('cache-control', 'private, no-store')
      const actor = actorOf(context)
      if (!actor) return context.sendJson(response, 403, { error: 'forbidden' })
      const index = context.otterIndex
      if (!index?.ready || typeof index.senseMoves !== 'function') {
        return context.sendJson(response, 503, { error: '獭獭词典出现索引还没启用', code: 'OTTER_INDEX_NOT_READY' })
      }
      try {
        const parsed = parseSenseMoveBody(await context.readJsonBody(request, { maxBytes: 10_000 }))
        return context.sendJson(response, 200, { ok: true, ...await index.senseMoves({ ...parsed, actor }) })
      } catch (error) {
        const status = error.status || 500
        if (status === 503) response.setHeader('retry-after', '1')
        return context.sendJson(response, status, { error: status >= 500 ? publicErrorMessage(error) : error.message, ...(error.code ? { code: error.code } : {}) })
      }
    }),
  ]
}
