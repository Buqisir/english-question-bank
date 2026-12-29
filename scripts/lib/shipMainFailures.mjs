// What scripts/ship-main.mjs does with a failed check: say which assertion failed, rerun a
// timing check once on an idle machine, and remember what passed on this exact candidate.
// 起因（BUB-581，2026-12-22）：138 项过了 137 项，只有量动画帧的 verify-site-transitions 在并发里失败
// 1 条，日志没写是哪条；单独重跑全过，却要整套重来，多花约 1 小时。
import { createHash, randomUUID } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { cpus } from 'node:os'
import path from 'node:path'
import { dependencyStatus } from './dependencyStamp.mjs'
import timingList from './timingChecks.json' with { type: 'json' }

export const TIMING_CHECKS = Object.freeze(Object.keys(timingList.checks))
export const PASS_RECORD_HOURS = 6

// ---- which assertion failed ----
const FAILED = /^\s*(?:FAIL(?:ED)?\b|✗|✖|not ok\b|SHIP BLOCKED)/u
// Playwright prints an uncaught error as "locator.click: Timeout …", with no "Error:" in front.
const THROWN = /^\s*(?:(?:<[^>]+>\s*)?(?:[ℹ\w]+:? )?\w*Error(?: \[\w+\])?:|(?:page|locator|frame|browser|browserType|browserContext|elementHandle|jsHandle|keyboard|mouse|request|response|route|worker|apiRequestContext)\.\w+: )/u
const COMPARED = /^\s*[+-]?\s*(?:actual|expected|operator)\b\s*:/u
const plain = (text) => text.replace(/\u001b\[[0-9;]*m/gu, '')

// The lines that name a failed assertion, each with its indented details (actual and expected
// values). A check prints them where they happen, often long before its end. FAIL lines come
// first: a server under test also logs errors that a check expects. `named` is false when only
// such error lines were found, so the caller also shows the end of the output.
export function failureLines(output, { maxLines = 40, maxChars = 600, maxDetails = 12 } = {}) {
  const picked = { failed: [], thrown: [] }
  let into = picked.thrown
  let details = 0
  for (const line of plain(output).split('\n')) {
    if (FAILED.test(line)) { into = picked.failed; details = maxDetails }
    else if (THROWN.test(line)) {
      // Right under a FAIL line it is that assertion's reason, not a separate error.
      if (into !== picked.failed || details === 0) into = picked.thrown
      details = maxDetails
    }
    else if (COMPARED.test(line)) details = Math.max(details, 1)
    // A passing line ends the reason above it: indented ✓ lines are other assertions, not details.
    else if (details > 0 && !PASSED.test(line) && /^\s+\S|^[+-]/u.test(line) && !/^\s+at /u.test(line)) details -= 1
    else { if (line.trim() && !/^\s+at /u.test(line)) details = 0; continue }
    into.push(line.length > maxChars ? `${line.slice(0, maxChars)}…（截断）` : line)
  }
  const all = [...picked.failed, ...picked.thrown]
  const lines = all.length <= maxLines ? all : [...all.slice(0, maxLines), `…另有 ${all.length - maxLines} 行，看完整输出`]
  return { lines, named: picked.failed.length > 0 }
}

// What a check printed apart from its passing lines, for one that names the place before its FAIL line.
export const unpassedLines = (output) => plain(output).split('\n').filter((line) => line.trim() && !PASSED.test(line))

// ---- may a failure be put down to this machine because origin/main fails too ----
// A check that never got to its assertions tested nothing, on either side: 43 of 78 checks failed
// on a missing package here and on main, and were all let through (BUB-614, 2026-12-23).
const NOT_RUN = [
  [/Cannot find (?:package|module) \\?['"]?([^'"\\\s]+)|No module named \\?['"]?([^'"\\\s]+)|\bImportError: (.+)|No native build was found for (\S+)|(\S+ polyfill) not found/u, '缺包或模块', 'anywhere'],
  [/(?:^|\n)(?:\/\S*\/)?(?:ba|da|z)?sh: (?:line )?(?:\d+: )?(\S+): (?:command )?not found/u, '缺程序', 'anywhere'],
  [/heap out of memory/u, '内存不够', 'anywhere'],
  [/spawn(?:Sync)? (\S+) (?:ENOENT|EACCES)|FileNotFoundError: \[Errno 2\] [^:\n]+: '([^'/.]+)'/u, '缺程序'],
  [/Executable doesn't exist at (\S+)|Host system is missing (dependencies)|loading shared libraries: ([^:\s]+)|(\S+): cannot open shared object file/u, '缺浏览器或系统库'],
  [/\bEADDRINUSE\b[^\n]*?(:\d+)?(?:\n|$)/u, '端口被占'],
  [/\b(?:ENOSPC|EMFILE)\b/u, '磁盘或文件监听名额用完'],
  [/\bERR_WORKER_OUT_OF_MEMORY\b|\bENOMEM\b/u, '内存不够'],
  // The server the check talks to never came up; its own log, with the reason, is often not printed.
  [/Timed out waiting for (https?:\S+)|\b(API|[Ss]erver) (?:did not (?:start|come up|become healthy)\b|startup timed out|exited (?:\d+:|before readiness))/u, '服务没起来'],
]
// `ok: false,` is a field in a printed object, not a passing line.
const PASSED = /^\s*(?:PASS(?:ED)?\b|✓|✔|ok\b(?!\s*:))/u

// Why the check did not really run, or null. A missing module, a missing program in a shell and a
// full heap count wherever they are printed, except on a passing line: they often sit inside another
// error's text. The rest count on failure lines only: a server under test may log them on purpose.
export function notRun({ output, signal = null }) {
  const text = plain(output)
  const failure = failureLines(text, { maxLines: Infinity, maxDetails: Infinity, maxChars: Infinity }).lines.join('\n')
  const unpassed = text.split('\n').filter((line) => !PASSED.test(line)).join('\n')
  for (const [pattern, why, anywhere] of NOT_RUN) {
    const found = pattern.exec(anywhere ? unpassed : failure)
    if (found) return [why, found.slice(1).find(Boolean)].filter(Boolean).join(' ')
  }
  return signal ? `中途被 ${signal} 停掉` : null
}

// What failed, comparable between two trees and two runs: every failed line, its details, and every
// error. Paths, ports, ids and measured times differ from run to run; other numbers tell two
// assertions apart (390px and 1280px), so they stay.
function failedAssertions(output) {
  const { lines } = failureLines(output, { maxLines: Infinity, maxDetails: Infinity, maxChars: Infinity })
  return new Set(lines.map((line) => line
    .replace(/(?:file:\/\/)?\/[^\s'"`)]+/gu, '<path>')
    .replace(/\d{4}-\d\d-\d\d[T ][\d:.]+Z?/gu, '#')
    .replace(/(?<=\b(?:pid|port):? )\d+|(?<=(?:^|[\s\w.\]:]):)\d{2,5}\b/gu, '#')
    .replace(/\d+(?:\.\d+)?(?=\s?(?:ms|s|秒|毫秒)\b)|\d+\.\d+/gu, '#')
    .replace(/\b(?=[0-9a-f-]*\d)[0-9a-f-]{6,}\b|\d{5,}/gu, '#').trim())
    .filter((line) => /[\p{L}\d]/u.test(line)))
}

// Whether main fails in the same way. Returns null when it does, otherwise why this failure blocks.
export function whyNotExcused(here, onMain) {
  const missing = notRun(here)
  if (missing) return `没真的跑起来：${missing}`
  if (!onMain) return '只在本分支失败'
  const mainMissing = notRun(onMain)
  if (mainMissing) return `main 上没跑起来（${mainMissing}），比不了`
  const mine = failedAssertions(here.output)
  if (mine.size === 0) return '没说是哪条断言失败，没法确认和 main 上是同一个问题'
  // Another exit code: one of the two stopped at another point (13: an await that never settled).
  if (here.status !== onMain.status) return `main 上也失败，但退出码不同（这里 ${here.status}，main ${onMain.status}）`
  const theirs = failedAssertions(onMain.output)
  const own = [...mine].filter((line) => !theirs.has(line))
  return own.length === 0 ? null : `main 上也失败，但不是这条：${own[0].slice(0, 200)}`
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
// index of its -wal file, and Python rebuilds __pycache__ from the sources. node_modules is covered
// by dependencyKey.
const OUTPUT_ONLY = /^(?:\.amp\/in|\.scratch|data\/logs)\/|\.sqlite-shm$|(?:^|\/)(?:node_modules|__pycache__)(?:\/|$)/u
// Set by the shell or the agent session and different on every call; no check reads them.
const SESSION_ENV = /^(?:PWD|OLDPWD|SHLVL|_|TERM|TERM_\w+|COLUMNS|LINES|TRACEPARENT|AI_AGENT|CLAUDE\w*|CCR_\w+|EQB_SHIP_\w+|EQB_CLOUD_RUN)$/u
const HASH_WHOLE_FILE_UP_TO = 1024 * 1024

// The installer rewrites each of these on every install, by hand or not.
const INSTALL_MARKERS = ['server/node_modules/.package-lock.json', 'app/node_modules/.modules.yaml', 'ops-mcp/node_modules/.package-lock.json']
const STALE = { 'no-inputs': '缺锁文件', 'not-installed': '没装', 'no-stamp': '没有安装标记（手动装的？）', changed: '和锁文件或 Node 版本对不上', incomplete: '缺包' }

// Why this Node or these node_modules cannot give a result that means anything for the candidate;
// each line says what to run. ship-main stops on it before the checks: run anyway, they took up to
// an hour and none of the passes could be kept (BUB-590, 2026-12-22).
export function runtimeProblems(rootDir, { node = process.version } = {}) {
  const wanted = readFileSync(path.join(rootDir, '.nvmrc'), 'utf8').trim()
  // The stamps include the Node ABI, so under another Node they always look stale: only name the Node.
  if (node.replace(/^v/u, '').split('.')[0] !== wanted) {
    return [`要用 Node ${wanted}，现在是 ${node}；先跑 export PATH=$HOME/.local/node-24/bin:$PATH`]
  }
  const problems = dependencyStatus(rootDir).filter(({ reason }) => reason !== 'current')
    .map(({ tree, reason }) => `${tree.dir}/node_modules ${STALE[reason]}；先跑 node scripts/ensure-deps.mjs`)
  for (const marker of INSTALL_MARKERS) {
    const dir = marker.split('/')[0]
    if (existsSync(path.join(rootDir, marker)) || problems.some((line) => line.startsWith(`${dir}/`))) continue
    problems.push(`${dir}/node_modules 没装或没装完；先跑 ${dir === 'app' ? 'node scripts/ensure-deps.mjs' : `npm ci --prefix ${dir}`}`)
  }
  return problems
}

// What is installed in the three node_modules, or null when server/ or app/ does not match its
// lock file, or one of them is not installed: a
// later install would then change results without changing the commit.
export function dependencyKey(rootDir) {
  if (dependencyStatus(rootDir).some(({ reason }) => reason !== 'current')) return null
  const installed = []
  for (const marker of INSTALL_MARKERS) {
    const file = path.join(rootDir, marker)
    const stat = statSync(file, { throwIfNoEntry: false })
    if (!stat) return null
    installed.push([marker, stat.mtimeMs, createHash('sha256').update(readFileSync(file)).digest('hex')])
  }
  return JSON.stringify(installed)
}

// A cloud container that slept comes back with another port for its local proxy and another session
// directory on PATH; comparing them reran 125 passed checks (BUB-614, 2026-12-23). A proxy that
// appears, goes away or moves to another host still counts. The session directory holds the agent's
// guards around rm and git. It is dropped whole, although a check that runs rm or git goes through
// them: some sessions have one guard directory and some two, so keeping them would rerun everything.
const SESSION_PATH = /\/\.claude\/rm-guard\//u
function comparableEnv(env) {
  const ports = new Set(Object.keys(env).filter((name) => /_proxy$/iu.test(name)).map((name) => {
    const url = URL.parse(env[name])
    return url && /^(?:127\.0\.0\.1|localhost|\[::1\])$/u.test(url.hostname) ? url.port : ''
  }).filter(Boolean))
  const proxyPort = ports.size > 0 ? new RegExp(`(?<!\\d)(?:${[...ports].join('|')})(?!\\d)`, 'gu') : null
  return Object.keys(env).filter((name) => !SESSION_ENV.test(name)).sort().map((name) => {
    const value = name === 'PATH' ? env[name].split(path.delimiter).filter((dir) => !SESSION_PATH.test(dir)).join(path.delimiter) : env[name]
    return [name, proxyPort ? value.replace(proxyPort, '<proxy port>') : value]
  })
}

// Everything a check's result can depend on, one entry each: the commit, the main it sits on, Node,
// the installed dependencies, the environment, and the files git ignores (local databases, app/dist,
// .env), which the commit does not cover. Values are digests; env values are never stored or printed.
export function candidateInputs({ rootDir, head, base, dependencies, ignored = [], env = process.env, node = process.version }) {
  const inputs = {}
  const set = (name, value) => { inputs[name] = createHash('sha256').update(`${name}\n${value}`).digest('hex').slice(0, 16) }
  set('提交', head)
  set('main', base)
  set('Node', node)
  set('依赖', dependencies)
  const settings = comparableEnv(env)
  set('环境变量', JSON.stringify(settings))
  // Only to say which one changed, so four digits do; the record file is private (0600).
  for (const [name, value] of settings) { set(`环境变量 ${name}`, value); inputs[`环境变量 ${name}`] = inputs[`环境变量 ${name}`].slice(0, 4) }
  const add = (file) => {
    if (OUTPUT_ONLY.test(file)) return
    const full = path.join(rootDir, file)
    const stat = statSync(full, { throwIfNoEntry: false })
    if (stat?.isDirectory()) {
      let names = []
      try { names = readdirSync(full).sort() } catch (error) { if (error.code !== 'ENOENT') throw error }
      for (const name of names) add(`${file.replace(/\/$/u, '')}/${name}`)
    } else if (stat?.isFile()) {
      if (stat.size === 0 && file.endsWith('.lock')) return // only ever locked, never read
      // A rebuild writes app/dist again with the same bytes, so its times say nothing.
      let content = file.startsWith('app/dist/') ? '' : stat.mtimeMs
      if (stat.size <= HASH_WHOLE_FILE_UP_TO) {
        // A check that is still cleaning up may delete it first: then it is simply not there.
        try { content = createHash('sha256').update(readFileSync(full)).digest('hex') } catch (error) {
          if (error.code === 'ENOENT') return
          throw error
        }
      }
      set(file, `${stat.size} ${content}`)
    }
  }
  for (const file of [...ignored].sort()) add(file)
  return inputs
}

export function changedInputs(before, after) {
  return [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((name) => before[name] !== after[name]).sort()
}

// The checks write here themselves: a full run always leaves data/ different from how it began
// (import-ops.sqlite, published-blobs, tmp), so the next run found nothing to reuse and repeated
// 141 checks for 58 minutes (BUB-590, 2026-12-22).
const WRITTEN_BY_CHECKS = /^(?:data|output|reports)\//u
// Elsewhere a check may leave a new file git ignores (imports/, a lock beside the import scripts). One
// that was not there when the run began is the run's own too, wherever it is, except settings and
// what the site is built from or serves: somebody else put those there.
const NEVER_BY_CHECKS = /^app\/|(?:^|\/)(?:\.env|rclone)[^/]*$|\.local(?:\.[^/]*)?$/u

// One line per finished check, after a line with the inputs it ran on. The newest line decides, so a
// later failure cancels an earlier pass, and passes from before an input changed no longer count.
// Every line names its run, and only the newest run's lines count, with what it took over when it
// opened: an older ship-main still running in the same worktree cannot add its passes to these inputs.
// read() gives script → { rerun }: whether that pass came only from the rerun alone.
export function passRecord({ dir, name, inputs, now = () => Date.now() }) {
  const file = path.join(dir, `passed-${createHash('sha256').update(name).digest('hex').slice(0, 16)}.jsonl`)
  const run = randomUUID()
  const append = (entry) => {
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    // Starts on a new line: an interrupt may have cut the last one short.
    appendFileSync(file, `\n${JSON.stringify({ run, ...entry })}\n`, { mode: 0o600 })
  }
  const load = () => {
    let last = null
    let newest = null
    let scripts = new Map()
    for (const line of existsSync(file) ? readFileSync(file, 'utf8').split('\n') : []) {
      let entry
      try { entry = JSON.parse(line) } catch { continue /* cut short by an interrupt: that check runs again */ }
      if (!entry?.run) continue
      if (entry.opened) {
        if (!entry.from || entry.from !== newest) scripts = new Map()
        newest = entry.run
        last = entry.inputs
      } else if (entry.run !== newest) continue
      else if (entry.inputs) last = entry.inputs
      else if (entry.passed && now() - entry.at < PASS_RECORD_HOURS * 3_600_000) scripts.set(entry.script, { rerun: entry.rerun })
      else scripts.delete(entry.script)
    }
    return { last, newest, scripts }
  }
  const { last, newest } = load()
  // null: no earlier run here. Otherwise what differs from the end of that run.
  const changed = last && changedInputs(last, inputs)
  append({ opened: true, inputs, ...(changed?.length === 0 ? { from: newest } : {}) })
  let current = inputs
  return {
    file,
    changed,
    add(script, passed, { rerun = false } = {}) { append({ script, passed, rerun, at: now() }) },
    // Call when the checks have ended: what they wrote themselves is not a change of input.
    // Anything else that changed meanwhile (app/dist, .env, a file that was already there) stays a
    // change for the next run. Returns the new files outside the usual places.
    settle(after) {
      const created = (name) => !(name in inputs) && !NEVER_BY_CHECKS.test(name)
      const written = changedInputs(current, after).filter((name) => WRITTEN_BY_CHECKS.test(name) || created(name))
      if (written.length === 0) return []
      current = { ...current }
      for (const name of written) {
        if (name in after) current[name] = after[name]
        else delete current[name]
      }
      append({ inputs: current })
      return written.filter((name) => !WRITTEN_BY_CHECKS.test(name))
    },
    read: () => load().scripts,
  }
}

// Why --resume had nothing to skip, from passRecord's `changed`.
export function whyNothingReused(changed) {
  if (changed === null) return '这个工作树没留下上次的记录'
  if (changed.length === 0) return `上次没有通过的，或已超过 ${PASS_RECORD_HOURS} 小时，或读不出 main 红了哪些`
  return `和上次跑完时比，这些变了：${changed.slice(0, 10).join('、')}${changed.length > 10 ? ` 等 ${changed.length} 项` : ''}`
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
