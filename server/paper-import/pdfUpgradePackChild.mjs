// BUB-553: builds one paper's PDF upgrade products in a child process, so the
// planner's ~30 trial renders, block HTML and PDF checks never sit in the
// API process's heap or stall its event loop. The parent (runUpgradePackChild)
// writes the job into a private temp directory: the stored revision to build
// the two student print HTMLs from (step 0, 12-21: the projection and those
// ~33 MB HTMLs, ~0.6 GB, left the API process too), or the two HTMLs
// themselves. This child plans and renders, writes each PDF back into the
// directory, sends the plans, page counts and input digests over IPC, closes
// its own Chromium and exits.
import { fork } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { readdir, rm, stat } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { deserialize, serialize } from 'node:v8'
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
    heapMb: budget(env, 'EQB_PDF_PACK_HEAP_MB', 1536, 128, 4096),
    deadlineMs: budget(env, 'EQB_PDF_PACK_DEADLINE_MS', 1_200_000, 1_000, 3_600_000),
  })
}

// Memory a build needs free under the unit's memory.high before it starts.
// With a leaf, never less than the leaf's memory.max: the API's anon plus a
// full leaf must still fit under the unit's limit.
export function upgradePackReserveMb(env = process.env) {
  let leafMaxMb = 0
  try { leafMaxMb = upgradePackCgroupLimits(env)?.maxMb ?? 0 } catch {}
  return Math.max(budget(env, 'EQB_PDF_PACK_MEMORY_RESERVE_MB', leafMaxMb || 1400, 0, 8192), leafMaxMb)
}

// BUB-553 C: with the unit's memory delegated (Delegate=memory,
// DelegateSubgroup=main) the API runs in <unit>/main; a build runs in the
// sibling leaf <unit>/pdf-pack with its own memory.high/max and no swap, so
// reclaim and an OOM kill stay inside the build and never reach main. Any
// failure to set it up leaves the build where it is (the path before C).
// Defaults (production, 2026-12-22, 3 large papers): one build peaked at 0.80–0.85 GB
// anon (node 0.65, Chromium 0.22), about 0.95 GB with page cache; high is that x 1.2 and more.
export function upgradePackCgroupLimits(env = process.env) {
  if (String(env.EQB_PDF_PACK_CGROUP ?? 'on').trim() === 'off') return null
  const highMb = budget(env, 'EQB_PDF_PACK_CGROUP_HIGH_MB', 1280, 256, 8192)
  const maxMb = budget(env, 'EQB_PDF_PACK_CGROUP_MAX_MB', 1536, 256, 8192)
  if (highMb >= maxMb) throw new Error('Invalid EQB_PDF_PACK_CGROUP_HIGH_MB: must be below EQB_PDF_PACK_CGROUP_MAX_MB')
  return Object.freeze({ highMb, maxMb })
}

const LEAF = 'pdf-pack'
export function prepareUpgradePackCgroup({ limits = upgradePackCgroupLimits(), root = '/sys/fs/cgroup',
  read = file => readFileSync(file, 'utf8'), write = (file, text) => writeFileSync(file, text), mkdir = dir => mkdirSync(dir, { recursive: true }) } = {}) {
  if (!limits) return null
  const line = read('/proc/self/cgroup').split('\n').find(entry => entry.startsWith('0::'))
  const own = line?.slice(3).trim()
  if (!own || path.posix.basename(own) !== 'main') return null // not delegated: no leaf
  const unit = `${root}${path.posix.dirname(own)}`
  const controllers = read(`${unit}/cgroup.subtree_control`).split(/\s+/)
  if (!controllers.includes('memory')) write(`${unit}/cgroup.subtree_control`, '+memory')
  const dir = `${unit}/${LEAF}`
  mkdir(dir)
  write(`${dir}/memory.max`, String(limits.maxMb * 2 ** 20))
  write(`${dir}/memory.high`, String(limits.highMb * 2 ** 20))
  write(`${dir}/memory.swap.max`, '0')
  write(`${dir}/memory.oom.group`, '1') // the child and its Chromium go together
  const oomKills = () => Number(/^oom_kill (\d+)$/mu.exec(read(`${dir}/memory.events`))?.[1] ?? 0)
  return { dir, limits, oomKills, enter: pid => write(`${dir}/cgroup.procs`, String(pid)) }
}

function upgradePackCgroup() {
  try {
    const leaf = prepareUpgradePackCgroup()
    if (leaf) logEvent('pdf-upgrade-pack-cgroup', { dir: leaf.dir, ...leaf.limits })
    return leaf
  } catch (error) {
    logEvent('pdf-upgrade-pack-cgroup-unavailable', { error: error.message, code: error.code })
    return null
  }
}

// planProducts for buildUpgradePack: same results as planUpgradeProducts.
// The configuration is read per build, so a bad value fails that build only.
export function childUpgradePlanner(config = () => upgradePackChildConfig()) {
  return async ({ plain, full }) => (await runUpgradePackChild({ plain, full, ...config() })).results
}

// buildProducts for buildUpgradePack (step 0): the child makes the student
// print HTMLs from the stored revision itself. `source(revisionId)` runs the
// store's gates here first and gives { revision, directory, assertIdentity };
// `check(identity, revision)` adds the route's own (Candidate) requirement.
export function childRevisionBuilder({ source, check = () => {}, config = () => upgradePackChildConfig() }) {
  return revisionId => async () => {
    const job = await source(revisionId)
    // The revision's own kind is known here: refuse before any build.
    check({}, job.revision)
    return runUpgradePackChild({ job: { directory: job.directory, revision: job.revision },
      check: identity => { job.assertIdentity(identity); check(identity, job.revision) }, ...config() })
  }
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

// Returns { results, inputSha256 }. With `job` the child builds the HTMLs;
// `check` then sees each HTML's projection identity before anything returns.
export async function runUpgradePackChild({ plain, full, job = null, check = () => {}, heapMb, deadlineMs, root = upgradePackTempRoot(),
  cgroup = upgradePackCgroup }) {
  mkdirSync(root, { recursive: true, mode: 0o700 })
  const directory = mkdtempSync(path.join(root, UPGRADE_PACK_TEMP_PREFIX))
  try {
    if (job) writeFileSync(path.join(directory, 'job.bin'), serialize(job), { mode: 0o600 })
    else {
      writeFileSync(path.join(directory, 'plain.html'), plain, { mode: 0o600 })
      writeFileSync(path.join(directory, 'full.html'), full, { mode: 0o600 })
    }
    const reply = await new Promise((resolve, reject) => {
      // stdout (logEvent lines) goes to the service log like the parent's own.
      const child = fork(fileURLToPath(import.meta.url), ['--child', directory], {
        execArgv: [`--max-old-space-size=${heapMb}`, '--expose-gc'], detached: true,
        stdio: ['ignore', 'inherit', 'pipe', 'ipc'],
      })
      // Into the build's own leaf before it can launch Chromium (which inherits it).
      let leaf = null
      let oomBefore = 0
      try {
        leaf = cgroup?.() ?? null
        if (leaf) { oomBefore = leaf.oomKills(); leaf.enter(child.pid) }
      } catch (error) {
        logEvent('pdf-upgrade-pack-cgroup-unavailable', { error: error.message, code: error.code })
        leaf = null
      }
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
          finish(null, reply); return
        }
        if (reply && !reply.ok) { finish(null, reply); return }
        let cgroupOom = false
        try { cgroupOom = Boolean(leaf) && leaf.oomKills() > oomBefore } catch {}
        finish(cgroupOom
          ? childError(`内存不够，被系统终止（cgroup oom；PDF 制作上限 ${leaf.limits.maxMb} MB，或整个服务的上限）`, { reason: 'cgroup-oom', stderrTail: stderr.trim().slice(-1_000) })
          : childError(`退出码 ${code ?? signal}`, { stderrTail: stderr.trim().slice(-1_000) }))
      })
    })
    // The projection's identity (and the Candidate requirement) is checked
    // before a task error surfaces, as the in-process routes do.
    // A revision job must come back with both HTMLs' identities (fail closed).
    if (job && reply.ok && reply.identities?.length !== 2) throw childError('子进程没有交回投影身份')
    for (const identity of reply.identities ?? []) check(identity)
    if (!reply.ok) throw revive(reply.error)
    return { inputSha256: reply.inputSha256,
      results: reply.results.map(result => ({ ...result, pdfBytes: readFileSync(path.join(directory, result.file)) })) }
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

function errorPayload(error) {
  const fields = Object.fromEntries(ERROR_FIELDS.filter(field => error?.[field] !== undefined).map(field => [field, error[field]]))
  const payload = { message: error?.message ?? String(error), ...fields }
  try { JSON.stringify(payload); return payload } catch { return { message: payload.message, code: error?.code, name: error?.name } }
}

// The student print HTMLs: built here from the stored revision with the
// projection worker's own projector and task (byte-identical output), or read.
async function childInputs(directory) {
  const jobFile = path.join(directory, 'job.bin')
  if (!existsSync(jobFile)) {
    return { plain: readFileSync(path.join(directory, 'plain.html')), full: readFileSync(path.join(directory, 'full.html')) }
  }
  return revisionStudentHtmls(deserialize(readFileSync(jobFile)))
}

// The two student print HTMLs (without, with listening) of a stored revision,
// exactly as the projection worker's 'printHtml' task makes them.
export async function revisionStudentHtmls({ directory, revision }) {
  const { projectStoredRevisionFiles, runRevisionTask } = await import('../import-review/reviewRevisionTasks.mjs')
  const projection = projectStoredRevisionFiles(directory, revision)
  const tasks = [false, true].map(includeListening =>
    runRevisionTask(projection, { kind: 'printHtml', version: 'student', includeListening }, directory))
  const identities = tasks.map(({ result: { printHtml, ...identity } }) => identity)
  const failed = tasks.find(task => task.error)
  if (failed) return { identities, taskError: failed.error }
  return { identities, plain: tasks[0].result.printHtml, full: tasks[1].result.printHtml }
}

async function childMain(directory) {
  const { planUpgradeProducts, pdfOnlyRender, upgradeInputDigests } = await import('./pdfUpgradePack.mjs')
  const { renderPaginatedPaper } = await import('../draft-paper/paginationRenderer.mjs')
  const { closeChromiumPool } = await import('../draft-paper/chromiumPool.mjs')
  let identities
  try {
    const inputs = await childInputs(directory)
    identities = inputs.identities
    if (inputs.taskError) {
      await new Promise(resolve => process.send({ ok: false, identities, error: errorPayload(inputs.taskError) }, resolve))
      return
    }
    const inputSha256 = upgradeInputDigests(inputs.plain, inputs.full)
    // The projection is gone once the HTMLs exist; the planner works on strings.
    globalThis.gc?.()
    const results = await planUpgradeProducts({ plain: inputs.plain, full: inputs.full, render: pdfOnlyRender(renderPaginatedPaper) })
    const out = results.map(({ edition, pageCount, plan, pdfBytes }) => {
      const file = `${edition}.pdf`
      writeFileSync(path.join(directory, file), pdfBytes, { mode: 0o600 })
      return { edition, pageCount, plan, file }
    })
    await new Promise(resolve => process.send({ ok: true, identities, inputSha256, results: out }, resolve))
  } catch (error) {
    await new Promise(resolve => process.send({ ok: false, identities, error: errorPayload(error) }, resolve))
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
