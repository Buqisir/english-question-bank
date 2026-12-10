// 「按某一档看网站」（管理台能力表，docs/cuts/capability-table/spec.md）。
//
// Owner 在管理台选一档后，服务器发一个会话级 cookie（不设 Max-Age，关浏览器就没了）。
// 只有真人 Owner 会话认它：认了以后这次请求的能力和额度按那一档算（/api/auth/me 和路由的
// requires 检查都用它），role 仍是 owner，所以 ownerOnly 的运营入口（含退出预览）照常能用。
// 别的账号带着这个 cookie 也没用；它只会让 Owner 自己看到的更少，不会多给谁任何东西。
import { parseCookies } from '../auth/auth.mjs'
import { findTier, tierAccess } from './packTable.mjs'

export const PREVIEW_COOKIE_NAME = 'eqb_preview_tier'

export function readPreviewTier(request) {
  const value = parseCookies(request)[PREVIEW_COOKIE_NAME]
  const tier = value ? findTier(value) : null
  return tier?.editable ? tier : null
}

export function buildPreviewCookie(tierKey, { secure = false } = {}) {
  const parts = tierKey
    ? [`${PREVIEW_COOKIE_NAME}=${tierKey}`, 'HttpOnly', 'SameSite=Lax', 'Path=/']
    : [`${PREVIEW_COOKIE_NAME}=`, 'HttpOnly', 'SameSite=Lax', 'Path=/', 'Max-Age=0']
  if (secure) parts.push('Secure')
  return parts.join('; ')
}

/**
 * 会话 + 请求 → 这次请求要用的能力。不是真人 Owner、没有预览 cookie 时原样返回 null（不改）。
 * packs：盖好管理台调整的包（readEffectivePacks）。
 */
export function previewAccessFor(session, request, packs) {
  if (!session || session.role !== 'owner' || (session.accountKind || 'human') !== 'human') return null
  const tier = readPreviewTier(request)
  if (!tier) return null
  const access = tierAccess(tier, packs)
  return { tier: { pack: tier.key, label: tier.label }, capabilities: access.capabilities, limits: access.limits }
}
