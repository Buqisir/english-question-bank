// BUB-554: a synchronous canonical load that misses the validation cache while a
// request is running validates the whole publication on the main thread (2–8 s on
// a large paper, 2026-12-21 answer sheet 3045 ms stall). Routes avoid it by
// declaring their papers (defineRoute canonicalTargets, prepared in the worker
// before the handler runs). Each such miss is logged as `canonical-sync-cold`
// with the route, so one that slips through shows up in production logs, and
// listeners (scripts/verify-heavy-routes-main-thread.mjs) can fail on it.
import { currentRequestFields, logEvent } from '../observability.mjs'

const listeners = new Set()

/** Calls `listener({ paperId, consumerId, ms, route })` for each cold synchronous load inside a request. */
export function onCanonicalSyncCold(listener) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function noteCanonicalSyncCold({ paperId, consumerId, ms }) {
  const request = currentRequestFields()
  if (!request.reqId) return
  const entry = { ...request, paperId, consumerId, ms: Math.round(ms) }
  logEvent('canonical-sync-cold', entry)
  for (const listener of listeners) {
    try {
      listener(entry)
    } catch {
      // A listener never breaks the load.
    }
  }
}
