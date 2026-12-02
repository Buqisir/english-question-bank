// M0-2 auth client: fetchMe / login / logout. Thin wrappers over fetch, matching
// the style of app/src/services/*.ts (apiPath + errorMessageFromResponse).
//
// No credentials config is needed: dev goes through the vite proxy so the
// browser sees API calls as same-origin, and cookies are sent by default for
// same-origin requests. Cross-origin deployment is explicitly unsupported
// (docs/adr/0012-invite-login-auth-design.md decision 6) — M1 deployment must
// keep frontend and API same-origin.
import { apiErrorFromResponse, apiFetch, apiPath } from '../services/httpClient.ts'

export type SessionUser = {
  id: string
  username: string
  role: 'owner' | 'member'
  accountKind?: 'human' | 'import_agent'
}

export type MeResponse =
  | { authRequired: false; user: null }
  | { authRequired: true; user: SessionUser | null }

export const SESSION_CHANGE_EVENT = 'eqb:auth-session-change'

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

function notifyOtherTabs() {
  const channel = openSessionChannel()
  channel?.postMessage(null)
  channel?.close()
}

export async function fetchMe(): Promise<MeResponse> {
  const response = await apiFetch(apiPath('/api/auth/me'), { cache: 'no-store' })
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
  const response = await apiFetch(apiPath('/api/auth/logout'), { method: 'POST' })
  if (!response.ok) throw await apiErrorFromResponse(response)
  notifyOtherTabs()
}
