// 旧义项改挂接口（BUB-561，契约 §7.8；只给 Owner 和导题账号）：
//   POST /api/paper-dictionary/sense-moves  { action: move|reattach|requeue|undo, reason, ruleVersion, maxPapers?, rows?, dryRun?, expect? }
// 改哪些行由服务端按 sense-moves.json 的 moves 表推出（undo 按 ruleVersion 读日志），调用方不传行。
// reattach：早先改过字重发的卷，把没跟过来的旧判义按原句挂回（reattach.mjs，BUB-720）。
// requeue：只退点名的几处（BUB-714），只有它收 rows，每行带位置、原义项和块指纹，最多 20 行；有一行对不上整批 409。
// 先 dryRun: true 预演：只读，返回这一批（按卷号最多 maxPapers 份）各类的数、拒收的行和剩下的数；
// 执行时带 expect: { rows, digest }，对不上 409、什么也不写。换词条和退回待判的卷排队重新匹配，一批最多 15 份。
import { publicErrorMessage } from '../publicError.mjs'
import { defineRoute } from '../router/index.mjs'
import { DIGEST_PATTERN, RULE_VERSION_PATTERN, actorOf } from './senseMisfitRoutes.mjs'
import { SENSE_MOVE_ACTIONS, SENSE_MOVE_MAX_PAPERS, SENSE_REQUEUE_MAX_ROWS } from './senseMoves.mjs'

const KEYS = new Set(['action', 'reason', 'ruleVersion', 'maxPapers', 'rows', 'dryRun', 'expect'])
const ROW_TEXT = ['paperId', 'blockKey', 'senseId', 'blockHash']
const ROW_NUMBERS = ['sentence', 'start', 'end']
const bad = message => Object.assign(new Error(message), { status: 400 })

function namedRows(rows) {
  if (!Array.isArray(rows) || !rows.length || rows.length > SENSE_REQUEUE_MAX_ROWS) throw bad(`requeue 要写 rows，1 到 ${SENSE_REQUEUE_MAX_ROWS} 行`)
  return rows.map((row, i) => {
    const whole = row && typeof row === 'object' && ROW_TEXT.every(key => typeof row[key] === 'string' && row[key]) && ROW_NUMBERS.every(key => Number.isInteger(row[key]))
      && row.senseId.includes('#') && Object.keys(row).length === ROW_TEXT.length + ROW_NUMBERS.length
    if (!whole) throw bad(`第 ${i + 1} 行只能写、也都要写：${[...ROW_TEXT, ...ROW_NUMBERS].join('、')}`)
    return Object.fromEntries([...ROW_TEXT, ...ROW_NUMBERS].map(key => [key, row[key]]))
  })
}

export function parseSenseMoveBody(body) {
  const { action, reason, ruleVersion, maxPapers = SENSE_MOVE_MAX_PAPERS, dryRun = false, expect = null } = body ?? {}
  const extra = Object.keys(body ?? {}).filter(key => !KEYS.has(key))
  if (extra.length) throw bad(`不认识的参数：${extra.join('、')}（要改的行由服务端按 sense-moves.json 推出）`)
  if (!SENSE_MOVE_ACTIONS.includes(action)) throw bad('action 只能是 move、reattach、requeue 或 undo')
  if (action !== 'requeue' && body.rows !== undefined) throw bad('rows 只用于 requeue（别的动作要改的行由服务端推出）')
  if (action === 'requeue' && body.maxPapers !== undefined) throw bad('requeue 不分批，不用写 maxPapers')
  if (typeof reason !== 'string' || !reason.trim() || reason.length > 200) throw bad('reason 要写，最多 200 字')
  if (typeof ruleVersion !== 'string' || !RULE_VERSION_PATTERN.test(ruleVersion)) throw bad('ruleVersion 要写，撤回按它找')
  if (!Number.isInteger(maxPapers) || maxPapers < 1 || maxPapers > SENSE_MOVE_MAX_PAPERS) throw bad(`maxPapers 要在 1 到 ${SENSE_MOVE_MAX_PAPERS} 之间`)
  if (typeof dryRun !== 'boolean') throw bad('dryRun 只能是 true 或 false')
  if (!dryRun && !(expect && Number.isInteger(expect.rows) && expect.rows >= 0 && typeof expect.digest === 'string' && DIGEST_PATTERN.test(expect.digest))) {
    throw bad('执行前先 dryRun 预演，并把预演的 { rows, digest } 作为 expect 带上')
  }
  return { action, reason: reason.trim(), ruleVersion, ...(action === 'requeue' ? { rows: namedRows(body.rows) } : { maxPapers }), dryRun, expect: dryRun ? null : { rows: expect.rows, digest: expect.digest } }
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
        const parsed = parseSenseMoveBody(await context.readJsonBody(request, { maxBytes: 30_000 }))
        return context.sendJson(response, 200, { ok: true, ...await index.senseMoves({ ...parsed, actor }) })
      } catch (error) {
        const status = error.status || 500
        if (status === 503) response.setHeader('retry-after', '1')
        return context.sendJson(response, status, { error: status >= 500 ? publicErrorMessage(error) : error.message, ...(error.code ? { code: error.code } : {}) })
      }
    }),
  ]
}
