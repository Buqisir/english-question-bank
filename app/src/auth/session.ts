// M0-2 auth client: fetchMe / login / logout. Thin wrappers over fetch, matching
// the style of app/src/services/*.ts (apiPath + errorMessageFromResponse).
//
// No credentials config is needed: dev goes through the vite proxy so the
// browser sees API calls as same-origin, and cookies are sent by default for
// same-origin requests. Cross-origin deployment is explicitly unsupported
// (docs/adr/0012-invite-login-auth-design.md decision 6) — M1 deployment must
// keep frontend and API same-origin.
import { apiErrorFromResponse, apiFetch, apiPath } from '../services/httpClient.ts'
import type { AccountLimits, AccountType, CapabilityKey } from '../../../shared/capabilities/capabilities.mjs'

export type SessionUser = {
  id: string
  username: string
  role: 'owner' | 'member'
  accountKind?: 'human' | 'import_agent'
  // ADR-0030: computed by the server on every /api/auth/me (account type's pack + active grants).
  // Optional so an older server's response still parses; read them through useCapability.
  accountType?: AccountType | null
  capabilities?: CapabilityKey[]
  limits?: AccountLimits
  // 管理台「按某一档看网站」：Owner 正在预览时，capabilities / limits 是那一档的，这里是档名。
  preview?: { pack: string; label: string } | null
}

export type MeResponse =
  | { authRequired: false; user: null }
  | { authRequired: true; user: SessionUser | null }

export const SESSION_CHANGE_EVENT = 'eqb:auth-session-change'
export const SESSION_RECHECK_EVENT = 'eqb:auth-session-recheck'

let generation = new AbortController()
let generationNumber = 0
const sessionListeners = new Set<() => void>()
let tracking = false

export function currentAuthGeneration() {
  return generation.signal
}

export function currentAuthGenerationNumber() {
  return generationNumber
}

export function invalidateAuthGeneration() {
  const previous = generation
  generation = new AbortController()
  generationNumber += 1
  previous.abort()
}

// The document owns this listener, including the time before AuthGate mounts.
export function trackAuthChanges() {
  if (tracking) return
  tracking = true
  const changed = () => {
    invalidateAuthGeneration()
    for (const listener of sessionListeners) listener()
  }
  window.addEventListener(SESSION_CHANGE_EVENT, changed)
  openSessionChannel()?.addEventListener('message', changed)
}

export function onAuthChange(listener: () => void) {
  trackAuthChanges()
  sessionListeners.add(listener)
  return () => { sessionListeners.delete(listener) }
}

export type AuthLease = {
  generation: AbortSignal
  generationNumber: number
} & (
  | { authMode: 'open'; user: null }
  | { authMode: 'enforced'; user: SessionUser }
)

export function authLeaseScope(lease: AuthLease | null) {
  return lease && JSON.stringify([
    lease.authMode, lease.user?.id ?? null, lease.user?.role ?? null,
    lease.user ? (lease.user.accountKind ?? 'human') : null,
  ])
}

export function openSessionChannel(): BroadcastChannel | null {
  try {
    return new BroadcastChannel(SESSION_CHANGE_EVENT)
  } catch {
    // Focus revalidation also works when this browser disables messaging.
    return null
  }
}

export function refreshSession() {
  window.dispatchEvent(new Event(SESSION_CHANGE_EVENT))
}

export function recheckSession() {
  window.dispatchEvent(new Event(SESSION_RECHECK_EVENT))
}

function notifyOtherTabs() {
  const channel = openSessionChannel()
  channel?.postMessage(null)
  channel?.close()
}

export async function fetchMe(signal?: AbortSignal): Promise<MeResponse> {
  const response = await apiFetch(apiPath('/api/auth/me'), { cache: 'no-store', signal })
  // 401 means forced mode with no valid session — same shape the caller would
  // use to decide "show the login page", so normalize it instead of throwing.
  if (response.status === 401) {
    return { authRequired: true, user: null }
  }
  if (!response.ok) throw await apiErrorFromResponse(response)
  return (await response.json()) as MeResponse
}

export async function login(username: string, password: string): Promise<SessionUser> {
  const response = await apiFetch(apiPath('/api/auth/login'), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, password }),
  })
  // 401 是用户名或密码不对，其余失败（网关 502、断网）都交给登录页按 ApiError 换成中文。
  if (!response.ok) throw await apiErrorFromResponse(response)
  const data = (await response.json()) as { user: SessionUser }
  notifyOtherTabs()
  return data.user
}

export async function logout(): Promise<void> {
  invalidateAuthGeneration()
  const response = await apiFetch(apiPath('/api/auth/logout'), { method: 'POST' })
  if (!response.ok) throw await apiErrorFromResponse(response)
  notifyOtherTabs()
}
