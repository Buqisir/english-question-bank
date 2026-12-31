// BUB-504: the service's daily pass over the on-disk validated canonical
// consumption cache. Like the import-ops prune (BUB-378), it runs
// scripts/prune-canonical-validated-cache.mjs in a low-priority child process,
// so its walk and its audit (full validations, up to a few hundred MB on the
// largest paper) never block the API's event loop or share its heap.
// An audit mismatch means a cached entry no longer matched a full validation of
// unchanged files: the pass already deleted it; this reports it as an alert.
import { spawn } from 'node:child_process'
import { setPriority } from 'node:os'
import path from 'node:path'
import { runNamed } from '../observability.mjs'

export const VALIDATED_CACHE_FIRST_DELAY_MS = 90 * 60 * 1000
export const VALIDATED_CACHE_INTERVAL_MS = 24 * 60 * 60 * 1000
const OUTPUT_LIMIT = 64 * 1024

export function startValidatedCacheSchedule({
  rootDir, env = process.env, firstDelayMs = VALIDATED_CACHE_FIRST_DELAY_MS, intervalMs = VALIDATED_CACHE_INTERVAL_MS,
  log = line => console.info(line), onMismatch = () => {}, spawnProcess = spawn,
} = {}) {
  if (env.QUESTION_BANK_CANONICAL_VALIDATED_CACHE === 'off') return { stop() {} }
  let timer = null
  let child = null
  let stopped = false
  const schedule = delay => {
    if (stopped) return
    timer = setTimeout(() => runNamed('validated-cache-pass', run), delay)
    timer.unref()
  }
  function run() {
    if (child) return schedule(intervalMs)
    let stdout = ''
    let stderr = ''
    child = spawnProcess(process.execPath, ['--max-old-space-size=512', path.join(rootDir, 'scripts/prune-canonical-validated-cache.mjs')], {
      cwd: rootDir, env, stdio: ['ignore', 'pipe', 'pipe'],
    })
    try { setPriority(child.pid, 19) } catch { /* best effort */ }
    child.stdout.on('data', chunk => { if (stdout.length < OUTPUT_LIMIT) stdout += chunk })
    child.stderr.on('data', chunk => { if (stderr.length < OUTPUT_LIMIT) stderr += chunk })
    child.once('error', error => log(JSON.stringify({ event: 'canonical-validated-cache-failed', message: error.message })))
    child.once('close', (code, signal) => {
      child = null
      let summary = null
      try { summary = JSON.parse(stdout.slice(stdout.indexOf('{'), stdout.lastIndexOf('}') + 1)) } catch { /* keep raw */ }
      log(JSON.stringify({ event: 'canonical-validated-cache-pass', exitCode: code, signal,
        ...(summary ? { summary } : { stdout: stdout.slice(0, 4096) }), ...(stderr ? { stderr: stderr.slice(-4096) } : {}) }))
      if (summary?.audit?.mismatched > 0) {
        try { onMismatch(summary.audit) } catch { /* logging above is enough */ }
      }
      schedule(intervalMs)
    })
  }
  schedule(firstDelayMs)
  return {
    stop() {
      stopped = true
      if (timer) clearTimeout(timer)
      if (child) child.kill('SIGTERM')
    },
  }
}
