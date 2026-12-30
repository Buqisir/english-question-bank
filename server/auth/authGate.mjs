// 登录和权限闸：每个请求先过这里。
import { logError } from '../observability.mjs'
import { prepareRouteCanonicalTargets } from '../paper-canonical/routeCanonicalTargets.mjs'
import { publicListeningNotebookRoutes } from '../listening-notebook/sharing.mjs'
import { publicListeningDictationRoutes } from '../listening-dictation/routes.mjs'
import { WORD_AUDIO_PATH } from '../../shared/paper-dictionary/audioUrl.mjs'
import { isCapabilityKey } from '../../shared/capabilities/capabilities.mjs'
import { countUsers, readSession, readSessionTokenFromRequest, renewSession, sessionNeedsRenewal } from './auth.mjs'
import { readEffectivePacks } from '../capabilities/packAdjustmentStore.mjs'
import { previewAccessFor } from '../capabilities/preview.mjs'
import { createAgentAuthGate } from '../agent-api/agentTokens.mjs'
import { sendJson } from '../http.mjs'
import { openUserDatabase } from '../user-data/userDatabase.mjs'

// Public paths that stay reachable even in forced-auth mode (plan.md decision 1 /
// ADR-0012 decision 2). Everything else — including /paper-assets/ static files
// and the /user-space/*.pdf route inside mySpaceRoutes — is gated because this
// check runs before both the static special-case and runRoutes.
const AUTH_PUBLIC_ROUTES = [
  { method: 'POST', pattern: /^\/api\/auth\/login$/ },
  { method: 'GET', pattern: /^\/api\/auth\/me$/ },
  { method: 'GET', pattern: /^\/api\/health$/ },
  { method: 'GET', pattern: /^\/api\/health\/deep$/ },
  { method: 'GET', pattern: /^\/api\/health\/ready$/ },
  { method: 'GET', pattern: /^\/api\/health\/long-jobs$/ }, // answers this host only (BUB-677)
  // Health check S3: browsers post CSP Report-Only violations without a session.
  { method: 'POST', pattern: /^\/api\/csp-report$/ },
  // BUB-639: page errors and stalls, also from the student QR pages that have no login (improvement-log/clientLog.mjs).
  { method: 'POST', pattern: /^\/api\/client-log$/ },
  { method: 'GET', pattern: /^\/api\/public\/vocabulary\/listen\/[^/]+$/ },
  { method: 'GET', pattern: /^\/api\/public\/vocabulary\/dictation\/[^/]+$/ },
  // 单词录音（BUB-785）：地址是内容哈希，只有发音，公开分享的页面也要放。
  { method: 'GET', pattern: WORD_AUDIO_PATH },
  { method: 'HEAD', pattern: WORD_AUDIO_PATH },
  ...publicListeningNotebookRoutes,
  ...publicListeningDictationRoutes,
  { method: 'GET', pattern: /^\/api\/import-agent-reviews(?:\/.*)?$/ },
  { method: 'POST', pattern: /^\/api\/import-agent-reviews(?:\/.*)?$/ },
  { method: 'PUT', pattern: /^\/api\/import-agent-reviews(?:\/.*)?$/ },
  { method: 'DELETE', pattern: /^\/api\/import-agent-reviews(?:\/.*)?$/ },
  { method: 'GET', pattern: /^\/api\/import-agent-source-intakes(?:\/.*)?$/ },
  { method: 'POST', pattern: /^\/api\/import-agent-source-intakes(?:\/.*)?$/ },
]

function isAuthPublicRoute(method, pathname) {
  return AUTH_PUBLIC_ROUTES.some((route) => route.method === method && route.pattern.test(pathname))
}

// Single-point auth gate (plan.md decision 2 / ADR-0012 decision 2). Bootstrap-open
// mode (empty users table) never blocks anything — this keeps every existing
// smoke/verify script (each spawning its own temp empty database) green with zero
// changes. Once the first user exists, every non-whitelisted request needs a valid,
// non-expired session for an active user; a session close to expiry is renewed
// (sliding TTL) on a short-lived write connection.
//
// GET /api/auth/me is whitelisted (never 401s here) but still needs the resolved
// session attached to context so its own handler can report authRequired/user —
// so the whitelist only suppresses the "write 401 and stop" behavior below, it
// does not skip session resolution.
//
// Returns `{ session, authMode }` (session is null when unauthenticated/open-mode)
// when the request should proceed, or `null` when this function has already
// written the response and the caller must return without doing anything else.
//
// `authMode` ('open' | 'enforced') is the M0-3 role-gate's positive signal
// (docs/cuts/m0-3-role-gate/plan.md 1a / ADR-0013): it is returned explicitly in
// every branch below (including the whitelist-route-with-no-session branch) so the
// owner-only route gate in server/router/index.mjs never has to infer "open mode"
// from an absent session — a whitelisted auth route with no cookie also has a null
// session, and that must NOT read as bootstrap-open.
const agentAuthGate = createAgentAuthGate({ openUserDatabase, sendJson })

// Health check S1 (Owner 2026-12-09): bootstrap-open mode (no users -> no login,
// owner routes open) exists only for local development and the verify scripts.
// In production a missing, empty or unreadable user database refuses every
// request except the two health probes, instead of silently opening the site.
export const AUTH_OPEN_MODE_ALLOWED = process.env.NODE_ENV !== 'production'
const AUTH_HEALTH_PATHS = new Set(['/api/health', '/api/health/deep'])

// 'ready' (users exist) | 'empty' (no users) | 'unavailable' (cannot be read).
// Health check D2: the auth gate passes its own read connection so one request opens
// the user database once for both the store state and the session lookup.
function readAuthStoreState(sharedDb = null) {
  let readDb
  try {
    readDb = sharedDb ?? openUserDatabase({ readOnly: true })
    return countUsers(readDb) > 0 ? 'ready' : 'empty'
  } catch (error) {
    // A busy database is transient: let the request's normal 409 path answer it.
    if (AUTH_OPEN_MODE_ALLOWED || error?.errcode === 5 || error?.errcode === 6 || /database (table )?is (locked|busy)/.test(String(error?.message))) throw error
    logError('auth-store-unavailable', error)
    return 'unavailable'
  } finally {
    if (!sharedDb) try { readDb?.close() } catch { /* open failed */ }
  }
}

// Deep health reports auth readiness so a probe catches a production server
// that would refuse every login.
export function authReadiness() {
  try {
    return { ok: AUTH_OPEN_MODE_ALLOWED || readAuthStoreState() === 'ready' }
  } catch {
    return { ok: false }
  }
}

export function applyAuthGate(request, response, pathname) {
  if (pathname.startsWith('/api/agent/v1/')) return agentAuthGate(request, response, pathname)
  const isPublic = isAuthPublicRoute(request.method, pathname)

  // One read connection serves the store state and the session lookup. An open that
  // fails is handled by readAuthStoreState exactly as before (it opens on its own).
  let readDb = null
  try { readDb = openUserDatabase({ readOnly: true }) } catch { readDb = null }
  let authState
  let session
  let preview = null
  try {
    authState = readAuthStoreState(readDb)
    if (authState === 'ready') session = readSession(readDb, readSessionTokenFromRequest(request))
    // 管理台「按某一档看网站」：只有真人 Owner 会话认预览 cookie，这次请求的能力按那一档算。
    if (session) preview = previewAccessFor(session, request, readEffectivePacks(readDb))
  } finally {
    try { readDb?.close() } catch { /* already closed */ }
  }
  if (authState !== 'ready') {
    if (AUTH_OPEN_MODE_ALLOWED) {
      // Bootstrap-open mode (development only): behave like the pre-M0-2 server.
      return { session: null, authMode: 'open' }
    }
    // Routes that are public at this gate (health, login, CSP reports, the
    // import-agent routes that check their own bearer token) behave exactly as
    // they do for a visitor without a session; only session-only routes refuse.
    if (isPublic || (request.method === 'GET' && AUTH_HEALTH_PATHS.has(pathname))) return { session: null, authMode: 'enforced' }
    sendJson(response, 503, { error: 'auth_not_ready', retryable: true })
    return null
  }

  if (!session) {
    if (isPublic) return { session: null, authMode: 'enforced' }
    sendJson(response, 401, { error: 'not_authenticated' })
    return null
  }

  if (sessionNeedsRenewal(session)) {
    const writeDb = openUserDatabase({ readOnly: false })
    try {
      renewSession(writeDb, session.tokenHash)
    } finally {
      writeDb.close()
    }
  }

  return {
    session: {
      userId: session.userId,
      username: session.username,
      role: session.role,
      accountKind: session.accountKind || 'human',
      // ADR-0030: computed for this request by readSession; never cached across requests.
      accountType: session.accountType,
      capabilities: preview ? preview.capabilities : session.capabilities,
      limits: preview ? preview.limits : session.limits,
      preview: preview ? preview.tier : null,
    },
    authMode: 'enforced',
  }
}

export function importAgentAccountRouteAllowed(method, pathname) {
  return (
    (pathname === '/api/auth/me' && method === 'GET')
    || (pathname === '/api/auth/logout' && method === 'POST')
    || pathname.startsWith('/api/import-agent-reviews')
    || pathname.startsWith('/api/import-agent-source-intakes')
    || (method === 'GET' && pathname.startsWith('/api/import-review-preview/'))
    // Similar passages v3: the import agent uploads offline-computed vectors.
    || (method === 'PUT' && /^\/api\/similar-vectors\/[^/]+$/.test(pathname))
    // BUB-384: read which groups still need a vector (profile text + hashes only).
    || (method === 'GET' && pathname === '/api/similar-vectors/pending')
    // 导题时写的「可能的搜法」（BUB-382），按卷上传侧库、读回核对。
    || ((method === 'PUT' || method === 'GET') && /^\/api\/search-phrases\/[^/]+$/.test(pathname))
    // Connected-speech marks computed offline at import (连读标注).
    || (method === 'PUT' && /^\/api\/listening-connected-speech\/[^/]+$/.test(pathname))
    // Reading cards written offline (阅读小卡, BUB-647); read back as stored (BUB-694).
    || ((method === 'PUT' || method === 'GET') && /^\/api\/reading-cards\/[^/]+$/.test(pathname))
    || (method === 'GET' && /^\/api\/reading-cards\/pictures\/[0-9a-f]{32}\.svg$/.test(pathname))
    // Long-sentence analyses written offline (长难句分析, BUB-723); read back as stored.
    || ((method === 'PUT' || method === 'GET') && /^\/api\/long-sentences\/[^/]+$/.test(pathname))
    // Listening Opus renditions transcoded on the import machine (省流量音轨).
    || (method === 'PUT' && /^\/api\/listening-renditions\/[^/]+\/[^/]+$/.test(pathname))
    // Listening recommendation labels v2 (traps + evidence pairs, bound by content fingerprint).
    || ((method === 'PUT' || method === 'GET') && /^\/api\/listening-rec-labels\/[^/]+$/.test(pathname))
    // Grammar single-blank bank: blind-QC queue and verdict write-back (语法单空题库预制质检).
    || (method === 'GET' && pathname === '/api/grammar-single-blank/qc-queue')
    || (method === 'PUT' && pathname === '/api/grammar-single-blank/qc')
    // Textbook unit packs (教材单元包, BUB-385): prebuilt per unit, uploaded after Owner approval.
    || (method === 'PUT' && /^\/api\/unit-packs\/[^/]+$/.test(pathname))
    // Otter dictionary sense judging (獭獭词典判义队列): read the pending list, write senses back.
    || (method === 'GET' && /^\/api\/paper-dictionary\/sense-queue(?:\/[^/]+)?$/.test(pathname))
    || (method === 'POST' && pathname === '/api/paper-dictionary/sense-annotations')
    // Member reports (成员纠错): the walk/repair flow reads the inbox and closes reports.
    || (method === 'GET' && pathname === '/api/import-agent-member-reports')
    || (method === 'POST' && pathname === '/api/import-agent-member-reports/resolve')
    // Sentences members asked to have analysed (想看某句的分析, BUB-739): the writing agent reads the list.
    || (method === 'GET' && pathname === '/api/import-agent-sentence-wishes')
  )
}

// M0-3 owner/member route gate (docs/cuts/m0-3-role-gate/plan.md 1a, PM revision
// 2026-07-03): the runRoutes `beforeHandle` hook — this is where the 403 policy
// actually lives (router/index.mjs stays a pure dispatch skeleton with no auth
// vocabulary; see verify-h1-router-skeleton.mjs's forbidden-term guard).
//
// Uses a POSITIVE check (`authMode === 'enforced'`) rather than `!== 'open'` on
// purpose (PA MF-3): any future authMode value, or a context that forgot to set
// authMode at all, must fail OPEN here (no gate) rather than accidentally 403-ing
// bootstrap-open mode. `applyAuthGate` above is responsible for making sure
// authMode is always one of the two known strings in every reachable branch —
// this function only trusts what it's given.
//
// ADR-0030: the same hook also checks a route's `requires` capability, in the
// same place and with the same positive authMode check (open mode = Owner view,
// every capability). ownerOnly is checked first and keeps its exact 403 body.
// A missing capability answers 403 { error: 'capability_required', capability }
// so the frontend can tell which one is missing.
export function ownerGateBeforeHandle(route, { response, context }) {
  if (context?.authMode !== 'enforced') return false
  if (route.ownerOnly && context?.session?.role !== 'owner') {
    sendJson(response, 403, { error: 'forbidden' })
    return true
  }
  if (route.requires && !context?.session?.capabilities?.includes(route.requires)) {
    sendJson(response, 403, { error: 'capability_required', capability: route.requires })
    return true
  }
  return false
}

// BUB-554: the gate first (a refused caller never starts a validation), then the
// route's canonical papers are prepared off the main thread.
export async function serverRouteBeforeHandle(route, input) {
  if (ownerGateBeforeHandle(route, input)) return true
  await prepareRouteCanonicalTargets(route, input)
  return false
}

// ADR-0030: a typo in `requires` must fail at boot, not silently 403 every caller.
export function assertRouteCapabilitiesKnown(routes) {
  for (const route of routes) {
    if (route.requires !== null && !isCapabilityKey(route.requires)) {
      throw new Error(`route ${route.method} ${route.pattern} requires unknown capability: ${route.requires}`)
    }
  }
}
