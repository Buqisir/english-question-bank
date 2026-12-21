// BUB-553: builds one paper's PDF upgrade products in a child process, so the
// planner's ~30 trial renders, block HTML and PDF checks never sit in the
// API process's heap or stall its event loop. The parent (runUpgradePackChild)
// writes the two student print HTMLs into a private temp directory; this child
// reads them, plans and renders, writes each PDF back into the directory, sends
// the plans and page counts over IPC, closes its own Chromium and exits.
import { fork } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { readdir, rm, stat } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { logEvent } from '../observability.mjs'

export const UPGRADE_PACK_TEMP_PREFIX = 'eqb-pdf-pack-'
// On disk under data/ (linked to the host's shared data), not /tmp: a tmpfs
// /tmp would count the two ~33 MB HTML files against eqb's cgroup memory.
export function upgradePackTempRoot(env = process.env) {
  return env.EQB_PDF_PACK_TMP_ROOT
    || path.join(path.dirname(fileURLToPath(import.meta.url)), '../../data/tmp/pdf-upgrade-pack')
}

function childError(message, details = {}) {
  return Object.assign(new Error(`PDF 升级包制作进程失败：${message}`), { code: 'PDF_UPGRADE_PACK_CHILD_FAILED', status: 500, ...details })
}

function budget(env, name, fallback, min, max) {
  const value = Number(env[name] ?? fallback)
  if (!Number.isInteger(value) || value < min || value > max) throw new Error(`Invalid ${name}`)
  return value
}

// Trusted server configuration only; HTTP never supplies these.
export function upgradePackChildConfig(env = process.env) {
  return Object.freeze({
    heapMb: budget(env, 'EQB_PDF_PACK_HEAP_MB', 768, 128, 2048),
    deadlineMs: budget(env, 'EQB_PDF_PACK_DEADLINE_MS', 1_200_000, 1_000, 3_600_000),
  })
}

// planProducts for buildUpgradePack: same results as planUpgradeProducts.
// The configuration is read per build, so a bad value fails that build only.
export function childUpgradePlanner(config = () => upgradePackChildConfig()) {
  return async ({ plain, full }) => runUpgradePackChild({ plain, full, ...config() })
}

// Fields a route needs to answer as it did in-process (status, transient and
// font mappings, planner log); only what survives JSON.
const ERROR_FIELDS = ['name', 'code', 'status', 'retryable', 'details', 'errcode', 'reasonCode', 'log', 'actualPages']
function revive(error) {
  const revived = new Error(error.message)
  for (const field of ERROR_FIELDS) if (error[field] !== undefined) revived[field] = error[field]
  return revived
}

const STOP_GRACE_MS = 10_000

export async function runUpgradePackChild({ plain, full, heapMb, deadlineMs, root = upgradePackTempRoot() }) {
  mkdirSync(root, { recursive: true, mode: 0o700 })
  const directory = mkdtempSync(path.join(root, UPGRADE_PACK_TEMP_PREFIX))
  try {
    writeFileSync(path.join(directory, 'plain.html'), plain, { mode: 0o600 })
    writeFileSync(path.join(directory, 'full.html'), full, { mode: 0o600 })
    const results = await new Promise((resolve, reject) => {
      // stdout (logEvent lines) goes to the service log like the parent's own.
      const child = fork(fileURLToPath(import.meta.url), ['--child', directory], {
        execArgv: [`--max-old-space-size=${heapMb}`, '--expose-gc'], detached: true,
        stdio: ['ignore', 'inherit', 'pipe', 'ipc'],
      })
      let stderr = ''
      let reply = null
      let settled = false
      const killGroup = () => { try { process.kill(-child.pid, 'SIGKILL') } catch {} }
      // Chromium is launched detached by Playwright (its own process group), so
      // the child must close it: SIGTERM lets the child close its pool, and only
      // after a grace period is the child's group killed. Chromium also exits
      // when its DevTools pipe to the killed child closes.
      let graceTimer = null
      const stop = () => {
        try { process.kill(child.pid, 'SIGTERM') } catch {}
        graceTimer = setTimeout(killGroup, STOP_GRACE_MS)
        graceTimer.unref?.()
      }
      const onParentExit = () => killGroup()
      process.once('exit', onParentExit)
      const finish = (error, value) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        process.removeListener('exit', onParentExit)
        if (error) reject(error); else resolve(value)
      }
      // On the deadline the build answers once the child (and its Chromium) is
      // gone, so a retry never overlaps it; the group kill bounds the wait.
      let timedOut = false
      const timeoutError = () => childError(`超过 ${Math.round(deadlineMs / 1000)} 秒未完成`, { timedOut: true })
      const timer = setTimeout(() => {
        timedOut = true
        stop()
        setTimeout(() => finish(timeoutError()), STOP_GRACE_MS + 5_000).unref?.()
      }, deadlineMs)
      child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-4_000) })
      child.on('message', message => { reply = message })
      child.on('error', error => { stop(); finish(childError(error.message)) })
      // close: after exit and after the IPC channel delivered every message.
      child.on('close', (code, signal) => {
        clearTimeout(graceTimer)
        killGroup()
        if (timedOut) { finish(timeoutError()); return }
        if (reply?.ok && code === 0) {
          // Chromium / Node warnings of a good build still reach the log.
          const warnings = stderr.split('\n').filter(line => line.trim() && !/ExperimentalWarning|--trace-warnings/.test(line)).join('\n')
          if (warnings) logEvent('pdf-upgrade-pack-child-stderr', { tail: warnings.slice(-1_000) })
          finish(null, reply.results); return
        }
        if (reply && !reply.ok) { finish(revive(reply.error)); return }
        finish(childError(`退出码 ${code ?? signal}`, { stderrTail: stderr.trim().slice(-1_000) }))
      })
    })
    return results.map(result => ({ ...result, pdfBytes: readFileSync(path.join(directory, result.file)) }))
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

// At start-up: directories left by a crashed API process. Only ones older than
// any build may run (the deadline), so a concurrent build is never touched.
export async function sweepUpgradePackTempDirs({ root = upgradePackTempRoot(), olderThanMs = upgradePackChildConfig().deadlineMs, now = Date.now() } = {}) {
  let removed = 0
  for (const name of await readdir(root).catch(() => [])) {
    if (!name.startsWith(UPGRADE_PACK_TEMP_PREFIX)) continue
    const full = path.join(root, name)
    const info = await stat(full).catch(() => null)
    if (!info?.isDirectory() || now - info.mtimeMs < olderThanMs) continue
    await rm(full, { recursive: true, force: true })
    removed += 1
  }
  return removed
}

async function childMain(directory) {
  const { planUpgradeProducts, pdfOnlyRender } = await import('./pdfUpgradePack.mjs')
  const { renderPaginatedPaper } = await import('../draft-paper/paginationRenderer.mjs')
  const { closeChromiumPool } = await import('../draft-paper/chromiumPool.mjs')
  try {
    const results = await planUpgradeProducts({
      plain: readFileSync(path.join(directory, 'plain.html'), 'utf8'),
      full: readFileSync(path.join(directory, 'full.html'), 'utf8'),
      render: pdfOnlyRender(renderPaginatedPaper),
    })
    const out = results.map(({ edition, pageCount, plan, pdfBytes }) => {
      const file = `${edition}.pdf`
      writeFileSync(path.join(directory, file), pdfBytes, { mode: 0o600 })
      return { edition, pageCount, plan, file }
    })
    await new Promise(resolve => process.send({ ok: true, results: out }, resolve))
  } catch (error) {
    const fields = Object.fromEntries(ERROR_FIELDS.filter(field => error?.[field] !== undefined).map(field => [field, error[field]]))
    let payload = { message: error?.message ?? String(error), ...fields }
    try { JSON.stringify(payload) } catch { payload = { message: payload.message, code: error?.code, name: error?.name } }
    await new Promise(resolve => process.send({ ok: false, error: payload }, resolve))
  } finally {
    await closeChromiumPool()
  }
}

if (process.argv[2] === '--child' && process.send) {
  // SIGTERM (deadline): close Chromium, then go.
  process.once('SIGTERM', async () => {
    const { closeChromiumPool } = await import('../draft-paper/chromiumPool.mjs')
    await closeChromiumPool().catch(() => {})
    process.exit(143)
  })
  await childMain(process.argv[3])
  process.disconnect()
}
