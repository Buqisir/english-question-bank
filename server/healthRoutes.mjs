// BUB-323 A6: a deep health check next to the light `/api/health` that deploy
// probes keep using. It opens both SQLite databases read-only and reports the
// shared Chromium's state without launching it or joining its render queue,
// so it answers in milliseconds even while a 35-second render is running.
//
// Public (no login) so it can be curled on the server. The body names only
// check states and counts; failure details go to the server log.

import { defineRoute } from './router/index.mjs'
import { chromiumPoolStatus } from './draft-paper/chromiumPool.mjs'
import { logError } from './observability.mjs'

function checkDatabase(name, open) {
  let db
  try {
    db = open({ readOnly: true })
    db.prepare('SELECT 1 AS ok').get()
    return { ok: true }
  } catch (error) {
    logError('health-check-failed', error, { check: name })
    return { ok: false }
  } finally {
    try { db?.close() } catch { /* already failed */ }
  }
}

export const DEEP_HEALTH_PATH = '/api/health/deep'

export function createHealthRoutes({ openDatabase, openUserDatabase, chromiumStatus = chromiumPoolStatus, authReadiness = () => ({ ok: true }) }) {
  return [
    defineRoute('GET', /^\/api\/health\/deep$/, ({ response, context }) => {
      const checks = {
        questionBankDb: checkDatabase('questionBankDb', openDatabase),
        userDb: checkDatabase('userDb', openUserDatabase),
        chromium: chromiumStatus(),
        // Health check S1: in production an empty or unreadable user database is not ready.
        auth: authReadiness(),
      }
      const ok = Object.values(checks).every(check => check.ok)
      response.setHeader('cache-control', 'no-store')
      context.sendJson(response, ok ? 200 : 503, { ok, checks })
    }),
  ]
}
