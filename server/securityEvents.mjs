// Health check S7 (2026-12-09): aggregate security signals for alerting.
// Counts only — never usernames, addresses, tokens or paths — and writes one
// `security-counts` event line per minute when anything happened. Alert rules
// on these lines belong to the monitoring work (B2), not here.

import { logEvent } from './observability.mjs'

export const SECURITY_EVENT_NAMES = Object.freeze([
  'unauthenticated', // 401 from any route
  'forbidden', // 403 from any route
  'rate-limited', // 429 from any route
  'login-failed',
  'login-throttled',
  'csp-violation', // CSP Report-Only report received (S3)
])

export function createSecurityEventCounter({ intervalMs = 60_000, log = logEvent } = {}) {
  let counts = Object.create(null)
  let timer = null

  function note(name) {
    if (!SECURITY_EVENT_NAMES.includes(name)) return
    counts[name] = (counts[name] || 0) + 1
  }

  function noteResponseStatus(status) {
    if (status === 401) note('unauthenticated')
    else if (status === 403) note('forbidden')
    else if (status === 429) note('rate-limited')
  }

  function flush() {
    const snapshot = counts
    counts = Object.create(null)
    if (Object.keys(snapshot).length === 0) return null
    const fields = { windowMs: intervalMs, ...snapshot }
    log('security-counts', fields)
    return fields
  }

  function start() {
    if (timer) return
    timer = setInterval(flush, intervalMs)
    timer.unref?.()
  }

  function stop() {
    if (timer) clearInterval(timer)
    timer = null
    flush()
  }

  return { note, noteResponseStatus, flush, start, stop }
}
