// 误配标记接口（「不是这个词条」，獭獭词典第 4 期，契约 §7.5；只给 Owner 和导题账号）：
//   POST /api/paper-dictionary/sense-misfits  { action: mark|revoke|clear, reason, ruleVersion?, rows, dryRun?, expect?, sources? }
// sources 只用于 clear：省略 = neighbor + single-sense；要清旧数据 legacy 必须显式写进来，同时 ruleVersion 必填；agent、editor 不能清。
// 先 dryRun: true 预演（只读，不进写入线程，不改 generation），返回会处理的行数、卷数、指纹和拒收原因；
// 执行时必须带 expect: { rows, digest }（预演的结果），写入线程重算后对不上就 409，什么也不写。
// 标记：这一处的这个词条退出索引（统计、出处、例句、搭配、分级都从出现行来，一起退出）；撤销：记录改 revoked，
// 这份卷排队重新匹配，重排完以前读侧仍是误配状态（返回 pendingRematch: true）。每次标记和撤销都记进只追加的日志。
import { publicErrorMessage } from '../publicError.mjs'
import { defineRoute } from '../router/index.mjs'
import { MISFIT_ACTIONS, OPT_IN_CLEARABLE_SOURCES, clearSourcesOf, planSenseMisfits } from './otterIndex.mjs'

const WRITE_MAX_BYTES = 2_000_000
const MAX_ROWS = 2000
export const RULE_VERSION_PATTERN = /^[a-z0-9][a-z0-9.:_-]{0,63}$/
export const DIGEST_PATTERN = /^sha256:[0-9a-f]{64}$/

export function actorOf(context) {
  const session = context.session
  if (context.authMode !== 'enforced') return 'local'
  if (session?.role === 'owner' && session?.accountKind === 'human') return `owner:${session.userId ?? session.id ?? 'unknown'}`
  if (session?.accountKind === 'import_agent') return `import:${session.userId ?? session.id ?? 'unknown'}`
  return null
}

export function parseMisfitBody(body) {
  const { action, reason, ruleVersion = null, rows, dryRun = false, expect = null, sources: rawSources = null } = body ?? {}
  if (!MISFIT_ACTIONS.includes(action)) throw Object.assign(new Error('action 只能是 mark、revoke 或 clear'), { status: 400 })
  if (typeof reason !== 'string' || !reason.trim() || reason.length > 200) throw Object.assign(new Error('reason 要写，最多 200 字'), { status: 400 })
  if (ruleVersion !== null && (typeof ruleVersion !== 'string' || !RULE_VERSION_PATTERN.test(ruleVersion))) {
    throw Object.assign(new Error('ruleVersion 格式不对'), { status: 400 })
  }
  if (!Array.isArray(rows) || rows.length === 0 || rows.length > MAX_ROWS) throw Object.assign(new Error(`rows 要有 1 到 ${MAX_ROWS} 行`), { status: 400 })
  if (typeof dryRun !== 'boolean') throw Object.assign(new Error('dryRun 只能是 true 或 false'), { status: 400 })
  if (!dryRun && !(expect && Number.isInteger(expect.rows) && expect.rows >= 0 && typeof expect.digest === 'string' && DIGEST_PATTERN.test(expect.digest))) {
    throw Object.assign(new Error('执行前先 dryRun 预演，并把预演的 { rows, digest } 作为 expect 带上'), { status: 400 })
  }
  if (action !== 'clear' && rawSources !== null) throw Object.assign(new Error('sources 只用于 clear'), { status: 400 })
  const sources = action === 'clear' ? clearSourcesOf(rawSources) : null
  if (sources?.some(source => OPT_IN_CLEARABLE_SOURCES.includes(source)) && ruleVersion === null) {
    throw Object.assign(new Error('清 legacy 要写 ruleVersion（这次按哪条规则清）'), { status: 400 })
  }
  return { action, reason: reason.trim(), ruleVersion, rows, dryRun, sources,
    expect: dryRun ? null : { rows: expect.rows, digest: expect.digest } }
}

export function createSenseMisfitRoutes() {
  return [
    defineRoute('POST', /^\/api\/paper-dictionary\/sense-misfits$/, async ({ request, response, context }) => {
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
        let parsed
        try {
          parsed = parseMisfitBody(await context.readJsonBody(request, { maxBytes: WRITE_MAX_BYTES }))
        } catch (error) {
          context.sendJson(response, error.status ?? 400, { error: error.message || '请求不对' })
          return
        }
        if (parsed.dryRun) {
          const generation = index.generation
          const plan = planSenseMisfits(index.db, parsed.rows, parsed.action, { sources: parsed.sources })
          context.sendJson(response, 200, { ok: true, dryRun: true, action: plan.action, rows: plan.rows, papers: plan.papers,
            digest: plan.digest, rejected: plan.rejected, generation, ...(plan.sources ? { sources: plan.sources } : {}) })
          return
        }
        const result = await index.writeSenseMisfits(parsed.rows, { action: parsed.action, actor, reason: parsed.reason,
          ruleVersion: parsed.ruleVersion, expect: parsed.expect, sources: parsed.sources })
        context.sendJson(response, 200, { ok: true, dryRun: false, ...result })
      } catch (error) {
        const status = error.status || (error.code === 'OTTER_MISFIT_PLAN_CHANGED' ? 409 : 500)
        if (status === 503) response.setHeader('retry-after', '1')
        context.sendJson(response, status, { error: status >= 500 ? publicErrorMessage(error) : error.message, ...(error.code ? { code: error.code } : {}) })
      }
    }),
  ]
}
