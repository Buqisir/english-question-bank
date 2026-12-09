import { AsyncLocalStorage } from 'node:async_hooks'
import { performance } from 'node:perf_hooks'

// Per-request phase timings, reported in a Server-Timing response header so
// production latency can be split into phases from the browser's network panel.
const requestTimings = new AsyncLocalStorage()
// The request log (observability.mjs) reads a response's phases from here, so
// production `req` lines carry the same split as the Server-Timing header.
export const RESPONSE_PHASES = Symbol('eqb.responsePhases')

function timingName(name) {
  return String(name).replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 40) || 'phase'
}

/** Runs `action` with timing collection; headers are added on writeHead. */
export function withServerTiming(response, action) {
  const phases = new Map()
  const start = performance.now()
  try { response[RESPONSE_PHASES] = phases } catch { /* diagnostic only */ }
  const writeHead = response.writeHead
  response.writeHead = function writeHeadWithServerTiming(...args) {
    try {
      if (!response.headersSent && !response.getHeader?.('Server-Timing')) {
        const parts = [...phases].map(([name, { dur, count }]) =>
          `${name};dur=${dur.toFixed(1)}${count > 1 ? `;desc="${count}x"` : ''}`)
        parts.push(`total;dur=${(performance.now() - start).toFixed(1)}`)
        response.setHeader('Server-Timing', parts.join(', '))
      }
    } catch {
      // Timing is diagnostic only and never blocks a response.
    }
    return writeHead.apply(this, args)
  }
  return requestTimings.run(phases, action)
}

/** Times one synchronous phase of the current request (no-op outside one). */
export function timeServerPhase(name, action) {
  const phases = requestTimings.getStore()
  if (!phases) return action()
  const start = performance.now()
  try {
    return action()
  } finally {
    const key = timingName(name)
    const entry = phases.get(key) || { dur: 0, count: 0 }
    entry.dur += performance.now() - start
    entry.count += 1
    phases.set(key, entry)
  }
}

/** Adds a precomputed duration in milliseconds to the current request. */
export function recordServerPhase(name, durationMs) {
  const phases = requestTimings.getStore()
  if (!phases) return
  const key = timingName(name)
  const entry = phases.get(key) || { dur: 0, count: 0 }
  entry.dur += durationMs
  entry.count += 1
  phases.set(key, entry)
}

/** Phases recorded for a response, rounded to whole ms, for the request log. */
export function responsePhaseFields(response) {
  const phases = response?.[RESPONSE_PHASES]
  if (!phases?.size) return null
  return Object.fromEntries([...phases].map(([name, { dur }]) => [name, Math.round(dur)]))
}
