// ADR-0030: the one place the frontend asks "may this account do X?".
// Ask for a capability, never for a role or account type: which pack grants it
// can change without touching any page.
//
// Same open-mode rule as useIsOwnerView (ADR-0013 decision 2): bootstrap-open
// mode, an owner, and a harness that never reached AuthGate all see everything.
// The server's 403 stays the only security boundary; hiding is for experience.
import type { CapabilityKey, LimitKey } from '../../../shared/capabilities/capabilities.mjs'
import { useCurrentUser, useIsOwnerView } from './AuthGate.tsx'

// 管理台「按某一档看网站」：Owner 预览时按服务器给的那一档能力算，不再全给。
export function useCapability(key: CapabilityKey): boolean {
  const isOwnerView = useIsOwnerView()
  const user = useCurrentUser()
  if (isOwnerView && !user?.preview) return true
  return user?.capabilities?.includes(key) === true
}

// null = unlimited; undefined = the account does not have the capability the
// limit belongs to (or the server predates ADR-0030). Nothing enforces limits yet.
export function useCapabilityLimit(key: LimitKey): number | null | undefined {
  const isOwnerView = useIsOwnerView()
  const user = useCurrentUser()
  if (isOwnerView && !user?.preview) return null
  const limits = user?.limits
  return limits && Object.hasOwn(limits, key) ? limits[key] : undefined
}
