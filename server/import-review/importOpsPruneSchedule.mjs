// BUB-378: the service's daily prune pass. It runs scripts/prune-import-ops.mjs
// --auto in a low-priority child process so the file walk and database scans
// never block the API's event loop or share its heap. The child dry-runs (and
// only logs its plan) until the Owner-authorized `--enable-auto` policy is set.
import { spawn } from 'node:child_process'
import { setPriority } from 'node:os'
import path from 'node:path'
import { runNamed } from '../observability.mjs'
import { pruneFilesRoot, removeServiceLock } from './importOpsPrune.mjs'

export const PRUNE_FIRST_DELAY_MS = 60 * 60 * 1000
export const PRUNE_INTERVAL_MS = 24 * 60 * 60 * 1000
const OUTPUT_LIMIT = 64 * 1024

export function startImportOpsPruneSchedule({
  rootDir, env = process.env, firstDelayMs = PRUNE_FIRST_DELAY_MS, intervalMs = PRUNE_INTERVAL_MS,
  log = line => console.info(line), spawnProcess = spawn,
} = {}) {
  if (env.QUESTION_BANK_IMPORT_OPS_PRUNE === 'off') return { stop() {} }
  const filesRoot = pruneFilesRoot(rootDir, env)
  const dropLock = (pid, reason) => {
    try {
      if (removeServiceLock(filesRoot, { pid })) log(JSON.stringify({ event: 'import-ops-prune-lock-removed', reason, pid }))
    } catch (error) {
      log(JSON.stringify({ event: 'import-ops-prune-lock-remove-failed', reason, message: error.message }))
    }
  }
  // A pass killed with the previous service process left its lock behind.
  dropLock(null, 'startup')
  let timer = null
  let child = null
  let stopped = false
  const schedule = delay => {
    if (stopped) return
    timer = setTimeout(() => runNamed('import-ops-prune', run), delay)
    timer.unref()
  }
  function run() {
    if (child) return schedule(intervalMs)
    let stdout = ''
    let stderr = ''
    // The scan holds one batch at a time; the heap cap keeps a surprise from
    // crowding the API on a small host.
    child = spawnProcess(process.execPath, ['--max-old-space-size=384', path.join(rootDir, 'scripts/prune-import-ops.mjs'), '--auto'], {
      cwd: rootDir, env, stdio: ['ignore', 'pipe', 'pipe'],
    })
    try { setPriority(child.pid, 19) } catch { /* best effort */ }
    child.stdout.on('data', chunk => { if (stdout.length < OUTPUT_LIMIT) stdout += chunk })
    child.stderr.on('data', chunk => { if (stderr.length < OUTPUT_LIMIT) stderr += chunk })
    child.once('error', error => log(JSON.stringify({ event: 'import-ops-prune-failed', message: error.message })))
    const pid = child.pid
    child.once('close', (code, signal) => {
      child = null
      // Killed or out of heap: the child could not remove its own lock.
      if (code !== 0) dropLock(pid, signal || `exit-${code}`)
      let summary = null
      try { summary = JSON.parse(stdout.slice(stdout.indexOf('{'), stdout.lastIndexOf('}') + 1)) } catch { /* keep raw */ }
      log(JSON.stringify({ event: 'import-ops-prune-pass', exitCode: code, signal,
        ...(summary ? { summary } : { stdout: stdout.slice(0, 4096) }), ...(stderr ? { stderr: stderr.slice(-4096) } : {}) }))
      schedule(intervalMs)
    })
  }
  schedule(firstDelayMs)
  return {
    stop() {
      stopped = true
      if (timer) clearTimeout(timer)
      if (child) {
        const pid = child.pid
        child.kill('SIGTERM')
        dropLock(pid, 'service-stop')
      }
    },
  }
}
