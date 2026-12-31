import { performance } from 'node:perf_hooks'
import { enterBackgroundStage, mainThreadUsage } from '../observability.mjs'

// Operational telemetry only: never part of a revision, digest, or receipt.
export function reviewUploadMetrics(operation, identity, phases, metrics = {}) {
  Object.assign(metrics, {
    operation, outcome: 'running', failedStage: null,
    durationsMs: Object.fromEntries(phases.map(name => [name, 0])), totalMs: 0,
  })
  const started = performance.now()
  let checkpoint = started
  let current = phases[0]
  // BUB-492: each phase is named in a `loop-stall` line while it runs (background `review-<operation>:<phase>`),
  // and its main-thread CPU and disk reads are logged beside its duration (`mainThread`). Awaited phases also
  // count other requests' main-thread work done meanwhile; a phase that holds the loop counts only its own.
  // Null where the counters cannot be read (a worker thread, not Linux), never a misleading 0.
  let usage = mainThreadUsage()
  const readable = Number.isFinite(usage?.readBytes)
  metrics.mainThread = Object.fromEntries(phases.map(name => [name,
    usage ? { cpuMs: 0, readKb: readable ? 0 : null } : { cpuMs: null, readKb: null }]))
  let leave = enterBackgroundStage(`review-${operation}:${current}`)
  function close(now) {
    metrics.durationsMs[current] += now - checkpoint
    leave()
    const next = mainThreadUsage()
    const share = metrics.mainThread[current] ||= { cpuMs: usage ? 0 : null, readKb: readable ? 0 : null }
    if (usage && next) {
      share.cpuMs += next.cpuMs - usage.cpuMs
      if (share.readKb !== null && Number.isFinite(usage.readBytes) && Number.isFinite(next.readBytes)) {
        share.readKb += Math.round((next.readBytes - usage.readBytes) / 1024)
      }
    }
    usage = next
  }
  function phase(name) {
    const now = performance.now()
    close(now)
    current = name
    checkpoint = now
    leave = enterBackgroundStage(`review-${operation}:${current}`)
  }
  return {
    phase,
    finish(error = null) {
      const ended = performance.now()
      close(ended)
      metrics.totalMs = ended - started
      metrics.outcome = error ? 'failed' : 'succeeded'
      metrics.failedStage = error ? current : null
      if (error) error.metrics = metrics
      console.info(JSON.stringify({ event: 'import-review-upload', ...identity, metrics }))
      return metrics
    },
  }
}
