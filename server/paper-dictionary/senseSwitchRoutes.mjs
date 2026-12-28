// 换词条接口（BUB-401，契约 §7.10；只给 Owner 和导题账号）：
//   POST /api/paper-dictionary/sense-switches  { action: switch|revoke, reason, ruleVersion, rows?, dryRun?, expect? }
// 先 dryRun: true 预演（只读，写入线程上算）；执行必须带 expect: { rows, digest }，对不上 409、什么也不写。
// switch 每行带 from（现在的义项）和 to（另一个词条的义项），一批最多 20 行，一个事务做完；revoke 不传 rows，按 ruleVersion 整批撤。
import { publicErrorMessage } from '../publicError.mjs'
import { defineRoute } from '../router/index.mjs'
import { DIGEST_PATTERN, RULE_VERSION_PATTERN, actorOf } from './senseMisfitRoutes.mjs'
import { SWITCH_ACTIONS } from './senseSwitch.mjs'

const WRITE_MAX_BYTES = 200_000
const MAX_ROWS = 20
const bad = message => Object.assign(new Error(message), { status: 400 })

export function parseSenseSwitchBody(body) {
  const { action, reason, ruleVersion, rows = null, dryRun = false, expect = null } = body ?? {}
  if (!SWITCH_ACTIONS.includes(action)) throw bad('action 只能是 switch 或 revoke')
  if (typeof reason !== 'string' || !reason.trim() || reason.length > 200) throw bad('reason 要写，最多 200 字')
  if (typeof ruleVersion !== 'string' || !RULE_VERSION_PATTERN.test(ruleVersion)) throw bad('ruleVersion 要写，按它整批撤')
  if (action === 'revoke' && rows !== null) throw bad('revoke 按 ruleVersion 整批撤，不传 rows')
  if (action === 'switch' && (!Array.isArray(rows) || rows.length === 0 || rows.length > MAX_ROWS)) throw bad(`rows 要有 1 到 ${MAX_ROWS} 行`)
  if (typeof dryRun !== 'boolean') throw bad('dryRun 只能是 true 或 false')
  if (!dryRun && !(Number.isInteger(expect?.rows) && expect.rows >= 0 && typeof expect.digest === 'string' && DIGEST_PATTERN.test(expect.digest))) {
    throw bad('执行前先 dryRun 预演，并把预演的 { rows, digest } 作为 expect 带上')
  }
  return { action, reason: reason.trim(), ruleVersion, rows, dryRun, expect: dryRun ? null : { rows: expect.rows, digest: expect.digest } }
}

export function createSenseSwitchRoutes() {
  return [
    defineRoute('POST', /^\/api\/paper-dictionary\/sense-switches$/, async ({ request, response, context }) => {
      response.setHeader('cache-control', 'private, no-store')
      const actor = actorOf(context)
      if (!actor) {
        context.sendJson(response, 403, { error: 'forbidden' })
        return
      }
      const index = context.otterIndex
      if (!index?.ready || !index.db) {
        context.sendJson(response, 503, { error: '獭獭词典出现索引还没启用', code: 'OTTER_INDEX_NOT_READY' })
        return
      }
      try {
        const { rows, dryRun, ...options } = parseSenseSwitchBody(await context.readJsonBody(request, { maxBytes: WRITE_MAX_BYTES }))
        const result = dryRun ? await index.planSenseSwitches(rows, options) : await index.writeSenseSwitches(rows, { ...options, actor })
        context.sendJson(response, 200, { ok: true, dryRun, ...result })
      } catch (error) {
        const status = error.status ?? 500
        if (status === 503) response.setHeader('retry-after', '1')
        context.sendJson(response, status, { error: status >= 500 ? publicErrorMessage(error) : error.message, ...(error.code ? { code: error.code } : {}) })
      }
    }),
  ]
}
