// BUB-553: builds one paper's PDF upgrade products in a child process, so the
// planner's ~30 trial renders, block HTML and PDF checks never sit in the
// API process's heap or stall its event loop. The parent (runUpgradePackChild)
// writes the two student print HTMLs into a private temp directory; this child
// reads them, plans and renders, writes each PDF back into the directory, sends
// the plans and page counts over IPC, closes its own Chromium and exits.
import { fork } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { readdir, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const UPGRADE_PACK_TEMP_PREFIX = 'eqb-pdf-pack-'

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
export function childUpgradePlanner({ heapMb, deadlineMs }) {
  return async ({ plain, full }) => runUpgradePackChild({ plain, full, heapMb, deadlineMs })
}

export async function runUpgradePackChild({ plain, full, heapMb, deadlineMs, root = tmpdir() }) {
  const directory = mkdtempSync(path.join(root, UPGRADE_PACK_TEMP_PREFIX))
  try {
    writeFileSync(path.join(directory, 'plain.html'), plain, { mode: 0o600 })
    writeFileSync(path.join(directory, 'full.html'), full, { mode: 0o600 })
    const results = await new Promise((resolve, reject) => {
      const child = fork(fileURLToPath(import.meta.url), ['--child', directory], {
        execArgv: [`--max-old-space-size=${heapMb}`, '--expose-gc'], detached: true,
        stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
      })
      let stderr = ''
      let reply = null
      let settled = false
      const killGroup = () => { try { process.kill(-child.pid, 'SIGKILL') } catch {} }
      const onParentExit = () => killGroup()
      process.once('exit', onParentExit)
      const finish = (error, value) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        process.removeListener('exit', onParentExit)
        if (error) { killGroup(); reject(error) } else resolve(value)
      }
      const timer = setTimeout(() => finish(childError(`超过 ${Math.round(deadlineMs / 1000)} 秒未完成`, { timedOut: true })), deadlineMs)
      child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-4_000) })
      child.on('message', message => { reply = message })
      child.on('error', error => finish(childError(error.message)))
      child.on('exit', (code, signal) => {
        // Chromium belongs to the child's process group: nothing outlives it.
        killGroup()
        if (reply?.ok && code === 0) { finish(null, reply.results); return }
        if (reply && !reply.ok) {
          finish(Object.assign(new Error(reply.error.message), { code: reply.error.code, status: reply.error.status ?? 500 }))
          return
        }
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
export async function sweepUpgradePackTempDirs({ root = tmpdir(), olderThanMs = upgradePackChildConfig().deadlineMs, now = Date.now() } = {}) {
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
    await new Promise(resolve => process.send({ ok: false, error: { message: error.message, code: error.code, status: error.status } }, resolve))
  } finally {
    await closeChromiumPool()
  }
}

if (process.argv[2] === '--child' && process.send) {
  await childMain(process.argv[3])
  process.disconnect()
}
