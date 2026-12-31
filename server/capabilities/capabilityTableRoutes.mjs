// 管理台「能力表」接口（Owner 专用；docs/cuts/capability-table/spec.md）。
//
//   GET  /api/admin/capability-table               矩阵、改动记录、当前预览
//   POST /api/admin/capability-table/cell          改一格 { pack, capability, has, limit } 或 { pack, capability, reset: true }
//   POST /api/admin/capability-table/reset-all     全部恢复默认
//   POST /api/admin/capability-table/log/:id/revert 把一条改动改回改之前的值
//   GET  /api/admin/capability-table/accounts?username=  查一个账号
//   POST /api/admin/capability-table/preview       { pack | null } 设 / 清「按某一档看网站」
//
// 和 Agent 口令一样只认真人 Owner 会话（不认本地免登录的开放模式），读写都在用户库。
import { ACCOUNT_TYPES, CAPABILITIES, CAPABILITY_KEYS, GRANT_SOURCES, normalizeAccountType } from '../../shared/capabilities/capabilities.mjs'
import { findUserByUsername, isRequestSecure, listAccountGrants } from '../auth/auth.mjs'
import { defineRoute, readJsonRouteBody } from '../router/index.mjs'
import {
  CapabilityTableError, changeCell, countAccountsByType, listLog, readAdjustments, readEffectivePacks, readLogEntry, resetAll,
} from './packAdjustmentStore.mjs'
import {
  LIMIT_OF_CAPABILITY, TIERS, buildCells, capabilityGroup, describeTable, explainAccountAccess, findTier,
  grantInactiveReason, grantTargetLabel, limitPresentation,
} from './packTable.mjs'
import { PREVIEW_COOKIE_NAME, buildPreviewCookie, readPreviewTier } from './preview.mjs'

const base = '/api/admin/capability-table'
const escaped = base.replace(/\//g, '\\/')

function logEntry(row) {
  const value = (has, limit) => (has === null ? null : { has: has === 1, limit: limit ?? null })
  return {
    id: row.id,
    pack: row.pack,
    capability: row.capability,
    action: row.action,
    before: value(row.before_has, row.before_limit),
    after: value(row.after_has, row.after_limit),
    actor: row.actor_username,
    createdAt: row.created_at,
  }
}

function tableState(db, request) {
  const counts = countAccountsByType(db)
  const accountCount = { free_student: counts.student ?? 0, teacher: counts.teacher ?? 0 }
  const { capabilities, tiers } = describeTable()
  const previewTier = readPreviewTier(request)
  return {
    capabilities,
    packs: tiers.map(tier => ({ ...tier, accountCount: accountCount[tier.key] ?? null })),
    cells: buildCells(readAdjustments(db)),
    log: listLog(db).map(logEntry),
    preview: previewTier ? { pack: previewTier.key, label: previewTier.label } : null,
  }
}

function lookupAccount(db, username) {
  const user = findUserByUsername(db, username)
  if (!user) return null
  const grants = listAccountGrants(db, user.id)
  const now = Date.now()
  const accountType = normalizeAccountType(user.account_type)
  const { items, access } = explainAccountAccess({
    role: user.role, accountKind: user.account_kind || 'human', accountType, grants, now, packs: readEffectivePacks(db),
  })
  const typeLabel = user.account_kind === 'import_agent'
    ? '导题 Agent（没有能力）'
    : `${ACCOUNT_TYPES[accountType].label}${user.role === 'owner' ? '（Owner 角色：全部能力）' : ''}`
  return {
    user: {
      username: user.username, role: user.role, accountKind: user.account_kind || 'human',
      accountType: user.account_type ?? null, accountTypeLabel: typeLabel, status: user.status,
    },
    grants: grants.slice().reverse().map(grant => {
      const reason = grantInactiveReason(grant, grants, now)
      return {
        id: grant.id, kind: grant.kind, target: grant.target, targetLabel: grantTargetLabel(grant),
        startsAt: grant.starts_at, endsAt: grant.ends_at, source: GRANT_SOURCES[grant.source] || grant.source, note: grant.note || null,
        createdAt: grant.created_at, active: reason === null, inactiveReason: reason,
      }
    }),
    capabilities: CAPABILITY_KEYS.map(key => {
      const item = items[key]
      const limitKey = LIMIT_OF_CAPABILITY[key]
      const limit = item.has && limitKey ? access.limits[limitKey] ?? null : null
      const words = limitKey ? limitPresentation(limitKey) : null
      return {
        key, label: CAPABILITIES[key].label, group: capabilityGroup(key), has: item.has, limit,
        limitLabel: item.has && words ? (limit === null ? '不限' : `${words.per} ${limit} ${words.unit}`) : null,
        sources: item.sources, deniedBy: item.deniedBy,
      }
    }),
  }
}

export function createCapabilityTableRoutes() {
  const owner = (method, pattern, action) => defineRoute(method, pattern, async input => {
    const { context, response } = input
    // 真人 Owner 会话才行：开放模式（本地免登录）和导题 Agent 都不给。
    if (context.session?.role !== 'owner' || context.session.accountKind === 'import_agent') {
      context.sendJson(response, 403, { error: 'forbidden' }); return
    }
    response.setHeader('Cache-Control', 'no-store')
    let body = null
    if (method === 'POST') {
      try { body = await readJsonRouteBody(input.request, { maxBytes: 4096 }) }
      catch { context.sendJson(response, 400, { error: 'invalid_body' }); return }
    }
    const db = context.openUserDatabase({ readOnly: method === 'GET' })
    try { await action(input, db, body) }
    catch (error) {
      if (error instanceof CapabilityTableError) context.sendJson(response, error.status, { error: error.code, message: error.message })
      else throw error
    } finally { db.close() }
  }, { ownerOnly: true })

  const actorOf = context => ({ userId: context.session.userId, username: context.session.username })
  const record = value => value && typeof value === 'object' && !Array.isArray(value)

  return [
    owner('GET', new RegExp(`^${escaped}$`), ({ context, request, response }, db) =>
      context.sendJson(response, 200, tableState(db, request))),

    owner('POST', new RegExp(`^${escaped}/cell$`), ({ context, request, response }, db, body) => {
      if (!record(body) || typeof body.pack !== 'string' || typeof body.capability !== 'string') {
        return context.sendJson(response, 400, { error: 'invalid_fields' })
      }
      if (body.reset === true) {
        changeCell(db, { tier: body.pack, capability: body.capability, action: 'reset', actor: actorOf(context) })
      } else {
        if (typeof body.has !== 'boolean' || !(body.limit === null || body.limit === undefined || Number.isSafeInteger(body.limit))) {
          return context.sendJson(response, 400, { error: 'invalid_fields' })
        }
        changeCell(db, { tier: body.pack, capability: body.capability, value: { has: body.has, limit: body.limit ?? null }, actor: actorOf(context) })
      }
      context.sendJson(response, 200, tableState(db, request))
    }),

    owner('POST', new RegExp(`^${escaped}/reset-all$`), ({ context, request, response }, db) => {
      resetAll(db, { actor: actorOf(context) })
      context.sendJson(response, 200, tableState(db, request))
    }),

    owner('POST', new RegExp(`^${escaped}/log/([^/]+)/revert$`), ({ context, request, response, match }, db) => {
      let id
      try { id = decodeURIComponent(match[1]) } catch { return context.sendJson(response, 404, { error: 'not_found' }) }
      const entry = readLogEntry(db, id)
      if (!entry || entry.before_has === null) return context.sendJson(response, 404, { error: 'not_found' })
      changeCell(db, {
        tier: entry.pack, capability: entry.capability, action: 'revert', actor: actorOf(context),
        value: { has: entry.before_has === 1, limit: entry.before_limit ?? null },
      })
      context.sendJson(response, 200, tableState(db, request))
    }),

    owner('GET', new RegExp(`^${escaped}/accounts$`), ({ context, response, url }, db) => {
      const username = String(url.searchParams.get('username') || '').trim()
      if (!username || username.length > 200) return context.sendJson(response, 400, { error: 'invalid_fields' })
      const result = lookupAccount(db, username)
      if (!result) return context.sendJson(response, 404, { error: 'not_found' })
      context.sendJson(response, 200, result)
    }),

    owner('POST', new RegExp(`^${escaped}/preview$`), ({ context, request, response }, _db, body) => {
      const key = record(body) ? body.pack : undefined
      if (key !== null && !(typeof key === 'string' && findTier(key)?.editable)) {
        return context.sendJson(response, 400, { error: 'invalid_fields' })
      }
      response.setHeader('Set-Cookie', buildPreviewCookie(key, { secure: isRequestSecure(request) }))
      const tier = key ? findTier(key) : null
      context.sendJson(response, 200, { preview: tier ? { pack: tier.key, label: tier.label } : null })
    }),
  ]
}

export { PREVIEW_COOKIE_NAME, TIERS }
