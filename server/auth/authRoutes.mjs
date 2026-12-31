// M0-2 login/logout/me routes. Kept separate from the auth gate (server/api.mjs
// main handler) per plan.md decision 6 — these are ordinary routes appended to
// serverRoutes; the gate in the main handler already whitelists them so they
// are reachable pre-auth.
import {
  buildExpiredSessionCookie,
  buildSessionCookie,
  createSession,
  destroySessionByToken,
  findUserByUsername,
  hashPassword,
  isRequestSecure,
  purgeExpiredSessions,
  readSessionTokenFromRequest,
  rowToUser,
  verifyPassword,
} from './auth.mjs'
import { defineRoute } from '../router/index.mjs'
import { createLoginThrottle, loginSourceAddress } from './loginThrottle.mjs'
import { randomBytes } from 'node:crypto'

// Health check S11: an unknown or disabled username still pays for one argon2
// verify against this throwaway hash, so response time does not reveal which
// usernames exist.
let dummyHashPromise = null
function dummyPasswordHash() {
  dummyHashPromise ||= hashPassword(randomBytes(24).toString('base64url'))
  return dummyHashPromise
}

// sendJson() (server/api.mjs) hardcodes its header set and has no room for
// Set-Cookie without changing its signature for every existing caller (plan.md
// decision 6: "keep sendJson current callers zero-change"). These three routes
// write their own JSON responses instead, echoing sendJson's CORS/content-type
// headers plus Set-Cookie where needed.
function sendAuthJson(response, status, body, { setCookie } = {}) {
  const headers = {
    'content-type': 'application/json; charset=utf-8',
  }
  if (setCookie) headers['set-cookie'] = setCookie
  response.writeHead(status, headers)
  response.end(JSON.stringify(body))
}

export function createAuthRoutes({ loginThrottle = createLoginThrottle() } = {}) {
  void dummyPasswordHash()
  return [
    defineRoute('POST', /^\/api\/auth\/login$/, async ({ request, response, context }) => {
      const input = await context.readJsonBody(request, { maxBytes: 10_000 })
      const username = String(input?.username || '').trim()
      const password = String(input?.password || '')
      const note = event => context.noteSecurityEvent?.(event)

      // Health check S2: per-source, per-account and global budgets.
      const source = loginSourceAddress(request)
      const blocked = loginThrottle.admit({ source, username })
      if (blocked) {
        note('login-throttled')
        response.setHeader('retry-after', String(Math.max(1, Math.ceil(blocked.retryAfterMs / 1000))))
        sendAuthJson(response, 429, { error: 'too_many_attempts', retryable: true })
        return
      }
      if (!username || !password) {
        loginThrottle.recordFailure({ source, username })
        note('login-failed')
        sendAuthJson(response, 401, { error: 'invalid_credentials' })
        return
      }

      // Look up and verify on a read-only connection: an unauthenticated
      // login never opens the database for writing unless it succeeds.
      const readDb = context.openUserDatabase({ readOnly: true })
      let userRow
      try {
        userRow = findUserByUsername(readDb, username)
      } finally {
        readDb.close()
      }
      // Same 401 body whether the user doesn't exist or the password is
      // wrong — avoids leaking which case it was (plan.md decision 6) — and,
      // since S11, the same argon2 cost too.
      const usable = Boolean(userRow) && userRow.status === 'active'
      let passwordOk
      try {
        passwordOk = await loginThrottle.withHashSlot(async () => {
          if (!usable) {
            await verifyPassword(await dummyPasswordHash(), password)
            return false
          }
          return verifyPassword(userRow.password_hash, password)
        })
      } catch (error) {
        if (error?.code !== 'LOGIN_BUSY') throw error
        note('login-throttled')
        response.setHeader('retry-after', '2')
        sendAuthJson(response, 503, { error: 'login_busy', retryable: true })
        return
      }
      if (!passwordOk) {
        loginThrottle.recordFailure({ source, username })
        note('login-failed')
        sendAuthJson(response, 401, { error: 'invalid_credentials' })
        return
      }
      loginThrottle.recordSuccess({ source, username })

      const db = context.openUserDatabase({ readOnly: false })
      try {
        purgeExpiredSessions(db)
        const token = createSession(db, userRow.id)
        const cookie = buildSessionCookie(token, { secure: isRequestSecure(request) })
        sendAuthJson(response, 200, { user: rowToUser(userRow) }, { setCookie: cookie })
      } finally {
        db.close()
      }
    }),

    defineRoute('POST', /^\/api\/auth\/logout$/, ({ request, response, context }) => {
      const token = readSessionTokenFromRequest(request)
      const db = context.openUserDatabase({ readOnly: false })
      try {
        destroySessionByToken(db, token)
      } finally {
        db.close()
      }
      const cookie = buildExpiredSessionCookie({ secure: isRequestSecure(request) })
      sendAuthJson(response, 200, { ok: true }, { setCookie: cookie })
    }),

    defineRoute('GET', /^\/api\/auth\/me$/, ({ request, response, context }) => {
      // The auth gate (server/api.mjs main handler) has already run by the
      // time this route is reached and put a resolved session on
      // context.session when one is valid. In bootstrap-open mode (empty
      // users table) the gate never attaches a session and never 401s —
      // this route is the only place that reports authRequired: false.
      const db = context.openUserDatabase({ readOnly: true })
      let usersExist
      try {
        usersExist = db.prepare('SELECT 1 FROM users LIMIT 1').get() != null
      } finally {
        db.close()
      }

      if (!usersExist) {
        sendAuthJson(response, 200, { authRequired: false, user: null })
        return
      }

      if (context.session) {
        sendAuthJson(response, 200, {
          authRequired: true,
          user: {
            id: context.session.userId,
            username: context.session.username,
            role: context.session.role,
            accountKind: context.session.accountKind || 'human',
            // ADR-0030: computed for this request (account type's pack + active grants).
            accountType: context.session.accountType,
            capabilities: context.session.capabilities || [],
            limits: context.session.limits || {},
            // 管理台「按某一档看网站」：正在预览时是 { pack, label }，前端每页顶上出一条提示。
            preview: context.session.preview || null,
          },
        })
        return
      }

      // Reached only if the gate let this request through without a session —
      // that only happens because /api/auth/me is itself whitelisted so the
      // frontend can probe login state. No session means "not authenticated".
      sendAuthJson(response, 401, { error: 'not_authenticated' })
    }),
  ]
}
