// Retry-once for known-flaky browser checks (Owner 2026-12-08 定). Why: on 2026-12-08 main went
// red twice on browser checks that passed on a rerun (af154c75: draft-workbench-motion and
// shared-menu-scroll; e24eaa82: draft-workbench-selection, all waiting-timeouts on a busy
// 2-vCPU runner). Only checks listed in retryOnceChecks.json are retried, once, after the
// whole shard has finished, one at a time so the rerun does not compete for CPU again.
// Every retry is logged: a passed retry is green but never silent.
import retryList from './retryOnceChecks.json' with { type: 'json' }

export const RETRY_ONCE_CHECKS = Object.freeze(Object.keys(retryList.checks))
export const RETRY_ANNOTATION_TITLE = 'EQB retried check'

// results: [{ script, status }] as returned by the scheduler. runOnce(script) -> exit status.
// Mutates nothing; returns new results plus the retries that happened.
export async function retryFlakyFailures(results, {
  runOnce, retryOnce = RETRY_ONCE_CHECKS, skipExitCode = 2, log = () => {}, aborted = () => false,
  now = () => performance.now(),
}) {
  const listed = new Set(retryOnce)
  const retries = []
  const next = []
  for (const result of results) next.push({ ...result })
  for (const result of next) {
    if (result.status === 0 || result.status === skipExitCode || !listed.has(result.script)) continue
    if (aborted()) break
    log({ event: 'retry', script: result.script, firstStatus: result.status })
    const started = now()
    const status = await runOnce(result.script)
    const retry = { script: result.script, firstStatus: result.status, status, elapsedMs: Math.round(now() - started) }
    log({ event: 'retried', ...retry })
    retries.push(retry)
    result.retry = { firstStatus: result.status }
    result.status = status
  }
  return { results: next, retries }
}

// One GitHub Actions annotation line per retry, so the weekly often-red refresh can count
// retries in green runs without downloading every job log.
export function retryAnnotation({ script, firstStatus, status }) {
  const outcome = status === 0 ? 'passed on retry' : `failed again (exit ${status})`
  return `::warning title=${RETRY_ANNOTATION_TITLE}::${script} failed (exit ${firstStatus}) and ${outcome}`
}
