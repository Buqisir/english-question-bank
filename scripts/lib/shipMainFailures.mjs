// What scripts/ship-main.mjs does with a failed check: say which assertion failed, rerun a
// timing check once on an idle machine, and remember what passed on this exact candidate.
// 起因（BUB-581，2026-12-22）：138 项过了 137 项，只有量动画帧的 verify-site-transitions 在并发里失败
// 1 条，日志没写是哪条；单独重跑全过，却要整套重来，多花约 1 小时。
import { createHash } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { cpus } from 'node:os'
import path from 'node:path'
import { dependencyStatus } from './dependencyStamp.mjs'
import timingList from './timingChecks.json' with { type: 'json' }

export const TIMING_CHECKS = Object.freeze(Object.keys(timingList.checks))
export const PASS_RECORD_HOURS = 6

// ---- which assertion failed ----
const FAILED = /^\s*(?:FAIL(?:ED)?\b|✗|✖|not ok\b|SHIP BLOCKED)/u
const THROWN = /^\s*(?:[ℹ\w]+:? )?\w*Error(?: \[\w+\])?:/u
const COMPARED = /^\s*[+-]?\s*(?:actual|expected|operator)\b\s*:/u
const plain = (text) => text.replace(/\u001b\[[0-9;]*m/gu, '')

// The lines that name a failed assertion, each with its indented details (actual and expected
// values). A check prints them where they happen, often long before its end. FAIL lines come
// first: a server under test also logs errors that a check expects. `named` is false when only
// such error lines were found, so the caller also shows the end of the output.
export function failureLines(output, { maxLines = 40, maxChars = 600 } = {}) {
  const picked = { failed: [], thrown: [] }
  let into = picked.thrown
  let details = 0
  for (const line of plain(output).split('\n')) {
    if (FAILED.test(line)) { into = picked.failed; details = 12 }
    else if (THROWN.test(line) && !(into === picked.failed && details > 0)) { into = picked.thrown; details = 12 }
    else if (COMPARED.test(line)) details = Math.max(details, 1)
    else if (details > 0 && /^\s+\S|^[+-]/u.test(line) && !/^\s+at /u.test(line)) details -= 1
    else { if (line.trim() && !/^\s+at /u.test(line)) details = 0; continue }
    into.push(line.length > maxChars ? `${line.slice(0, maxChars)}…（截断）` : line)
  }
  const all = [...picked.failed, ...picked.thrown]
  const lines = all.length <= maxLines ? all : [...all.slice(0, maxLines), `…另有 ${all.length - maxLines} 行，看完整输出`]
  return { lines, named: picked.failed.length > 0 }
}

// ---- rerun a timing check alone ----
const cpuTimes = () => cpus().reduce((sum, { times }) => {
  const total = Object.values(times).reduce((a, b) => a + b, 0)
  return { total: sum.total + total, idle: sum.idle + times.idle }
}, { total: 0, idle: 0 })

// Share of the CPU in use over the next `ms`.
export async function busyShare(ms = 2000) {
  const from = cpuTimes()
  await new Promise((resolve) => setTimeout(resolve, ms))
  const to = cpuTimes()
  const total = to.total - from.total
  return total > 0 ? 1 - (to.idle - from.idle) / total : 0
}

// Waits until the machine is idle; false when it stayed busy for the whole limit (another
// session's work): the rerun still happens, and its result still decides.
export async function waitForIdle({ measure = busyShare, below = 0.2, limitMs = 120_000, now = () => performance.now(), aborted = () => false } = {}) {
  const from = now()
  while (!aborted()) {
    if (await measure() < below) return true
    if (now() - from >= limitMs) return false
  }
  return false
}

// failures: [{ script, ... }]. Reruns the listed ones once each, one at a time, and splits them.
// `except` holds checks that get no second chance (--fix-red: the light being fixed).
export async function rerunTimingFailures(failures, {
  runAlone, timing = TIMING_CHECKS, except = new Set(), idle = waitForIdle, aborted = () => false, log = () => {},
}) {
  const listed = new Set(timing)
  const stillFailed = []
  const recovered = []
  for (const failure of failures) {
    if (!listed.has(failure.script) || except.has(failure.script) || aborted()) {
      stillFailed.push(failure)
      continue
    }
    const wasIdle = await idle()
    log(`  ↻ ${failure.script}：量时间或动画帧，单独重跑一次${wasIdle ? '' : '（等了两分钟机器仍忙）'}`)
    const again = aborted() ? failure : await runAlone(failure.script)
    if (again === null) recovered.push(failure)
    else stillFailed.push({ ...again, rerun: true })
  }
  return { stillFailed, recovered }
}

// ---- what already passed on this exact candidate ----
// Where checks leave screenshots and logs; nothing reads them back. -shm is SQLite's rebuildable
// index of its -wal file. node_modules is covered by dependencyKey.
const OUTPUT_ONLY = /^(?:\.amp\/in|\.scratch|data\/logs)\/|\.sqlite-shm$|(?:^|\/)node_modules(?:\/|$)/u
// Set by the shell or the agent session and different on every call; no check reads them.
const SESSION_ENV = /^(?:PWD|OLDPWD|SHLVL|_|TERM|TERM_\w+|COLUMNS|LINES|TRACEPARENT|AI_AGENT|CLAUDE\w*|CCR_\w+|EQB_SHIP_\w+|EQB_CLOUD_RUN)$/u
const HASH_WHOLE_FILE_UP_TO = 1024 * 1024

// What is installed in the three node_modules, or null when server/ or app/ does not match its
// lock file, or one of them is not installed: a
// later install would then change results without changing the commit. The installer rewrites
// `marker` on every install, by hand or not.
export function dependencyKey(rootDir) {
  if (dependencyStatus(rootDir).some(({ reason }) => reason !== 'current')) return null
  const installed = []
  for (const marker of ['server/node_modules/.package-lock.json', 'app/node_modules/.modules.yaml', 'ops-mcp/node_modules/.package-lock.json']) {
    const file = path.join(rootDir, marker)
    const stat = statSync(file, { throwIfNoEntry: false })
    if (!stat) return null
    installed.push([marker, stat.mtimeMs, createHash('sha256').update(readFileSync(file)).digest('hex')])
  }
  return JSON.stringify(installed)
}

// Everything a check's result can depend on: the commit, the main it sits on, Node, the installed
// dependencies, the environment, and the files git ignores (local databases, app/dist, .env),
// which the commit does not cover. Any change is another key, so nothing carries over. Env values
// go into the hash only and are never printed.
export function candidateKey({ rootDir, head, base, dependencies, ignored = [], env = process.env, node = process.version }) {
  const hash = createHash('sha256')
  const settings = Object.keys(env)
    .filter((name) => !SESSION_ENV.test(name)).sort()
  hash.update(JSON.stringify([head, base, node, dependencies, settings.map((name) => [name, env[name]])]))
  const add = (file) => {
    if (OUTPUT_ONLY.test(file)) return
    const full = path.join(rootDir, file)
    const stat = statSync(full, { throwIfNoEntry: false })
    if (stat?.isDirectory()) {
      for (const name of readdirSync(full).sort()) add(`${file.replace(/\/$/u, '')}/${name}`)
    } else if (stat?.isFile()) {
      // A rebuild writes app/dist again with the same bytes, so its times say nothing.
      const content = stat.size <= HASH_WHOLE_FILE_UP_TO ? createHash('sha256').update(readFileSync(full)).digest('hex')
        : file.startsWith('app/dist/') ? '' : stat.mtimeMs
      hash.update(`${JSON.stringify([file, stat.size, content])}\n`)
    }
  }
  for (const file of [...ignored].sort()) add(file)
  return hash.digest('hex')
}

// One line per finished check. The newest line decides, so a later failure cancels an earlier pass.
// read() gives script → { rerun }: whether that pass came only from the rerun alone.
export function passRecord({ dir, key, now = () => Date.now() }) {
  const file = path.join(dir, `passed-${key}.jsonl`)
  return {
    file,
    add(script, passed, { rerun = false } = {}) {
      mkdirSync(dir, { recursive: true, mode: 0o700 })
      appendFileSync(file, `${JSON.stringify({ script, passed, rerun, at: now() })}\n`)
    },
    read() {
      const scripts = new Map()
      if (!existsSync(file)) return scripts
      for (const line of readFileSync(file, 'utf8').split('\n')) {
        try {
          const { script, passed, rerun, at } = JSON.parse(line)
          if (passed && now() - at < PASS_RECORD_HOURS * 3_600_000) scripts.set(script, { rerun })
          else scripts.delete(script)
        } catch { /* a line cut short by an interrupt: that check runs again */ }
      }
      return scripts
    },
  }
}

// Which selected checks --resume may skip. `red` is what --fix-red has to fix: those always run
// again, and null (main's red list could not be read) means nothing is carried over.
export function planResume({ selected, earlier, red = new Set() }) {
  const usable = red === null ? new Map() : earlier
  const reused = selected.filter((script) => usable.has(script) && !red.has(script))
  return {
    reused,
    toRun: selected.filter((script) => !reused.includes(script)),
    recoveredEarlier: reused.filter((script) => usable.get(script).rerun),
  }
}
