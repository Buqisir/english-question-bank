/**
 * launch-deploy cut verify — Slice 1 (prod same-origin addressing) +
 * Slice 2 (deploy scaffolding: Caddy topology, systemd unit, .nvmrc, deploy.sh).
 *
 * Regression gate for the launch-critical fix: the frontend must never again
 * ship an absolute `http://127.0.0.1:8787` API origin (which broke the prod
 * build off localhost), and the Caddy reverse-proxy / SPA-fallback topology
 * must stay structurally correct.
 *
 * Slice 3 (R2 backup) has landed: VA6 below covers scripts/backup-to-r2.sh
 * (bash -n, rclone copy-not-sync, SQLite integrity, and Review copy arguments
 * with a temp fixture — no rclone binary required).
 * Slice 4 (pull-run-push) has landed: VA5 below covers
 * scripts/pull-run-push.mjs (node --check, a real abort-triggering
 * check-manifest run, and a full fake-remote push round-trip that proves
 * user-data.sqlite is byte-for-byte untouched, the question-bank swap is an
 * atomic rename (inode change, no leftover temp file), and the service stop
 * genuinely happens before the swap).
 *
 * Behavioral browser QA (LAN-host Caddy topology, relative addressing, SPA
 * deep-link fallback) was run manually at Slice 1/2 acceptance; this script is
 * the durable static/structural regression net around that result.
 */

import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { resolve, join } from 'node:path'
import { createVerifier, readText, repoRootFrom } from './lib/verifyScope.mjs'

const ROOT = repoRootFrom(import.meta.url)
const { assert, section, summary } = createVerifier('launch-deploy verify (Slice 1+2+3+4)')

const ABSOLUTE_ORIGIN = 'http://127.0.0.1:8787'
const MAX_PUBLIC_BOOTSTRAP_BYTES = 450_000

// Exclude historical comments from token checks.
function stripComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '')
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

// ── Slice 1: production same-origin addressing ──────────────────────────────
section('Slice 1 — httpClient same-origin relative addressing')

// The independent H11 verifier covers the real browser/SSR helper in both
// security and feature packs; do not execute that entire verifier twice in all.

// No service file may reintroduce the absolute origin in code.
const servicesDir = resolve(ROOT, 'app/src/services')
const serviceFiles = readdirSync(servicesDir).filter((f) => f.endsWith('.ts'))
let offenders = []
for (const f of serviceFiles) {
  if (stripComments(readFileSync(resolve(servicesDir, f), 'utf8')).includes(ABSOLUTE_ORIGIN)) offenders.push(f)
}
assert(offenders.length === 0, `no app/src/services/*.ts code contains ${ABSOLUTE_ORIGIN} (offenders: ${offenders.join(', ') || 'none'})`)

// Bonus artifact check: if a prod build exists, the shipped bundle is clean.
const distAssets = resolve(ROOT, 'app/dist/assets')
if (existsSync(distAssets)) {
  const bundleOffenders = readdirSync(distAssets)
    .filter((f) => f.endsWith('.js'))
    .filter((f) => readFileSync(resolve(distAssets, f), 'utf8').includes('127.0.0.1:8787'))
  assert(bundleOffenders.length === 0, `built bundle free of 127.0.0.1:8787 (offenders: ${bundleOffenders.join(', ') || 'none'})`)
} else {
  console.log('  · app/dist absent — skipping shipped-bundle grep (built in CI preflight)')
}

// Public vocabulary URLs are scanned from paper on mobile devices. Keep
// their bootstrap isolated from the authenticated workbench: a static
// App/AuthGate import collapses every route back into one multi-MB entry
// chunk and leaves cold Android WebViews blank while unrelated modules load.
section('Slice 1 — public vocabulary bootstrap isolation')

const mainEntry = readText(ROOT, 'app/src/main.tsx')
for (const staticModule of [
  './App.tsx',
  './auth/AuthGate.tsx',
  './features/vocabulary-listen/VocabularyListenPage.tsx',
  './features/vocabulary-dictation/VocabularyDictationPage.tsx',
]) {
  assert(
    !new RegExp(`^import\\s+(?!type\\b)[^\\n]+from\\s+['"]${escapeRegExp(staticModule)}['"]`, 'm').test(mainEntry),
    `main.tsx does not statically import ${staticModule}`,
  )
  assert(
    mainEntry.includes(`import('${staticModule}')`),
    `main.tsx dynamically imports ${staticModule}`,
  )
}

const distIndexPath = resolve(ROOT, 'app/dist/index.html')
if (existsSync(distIndexPath) && existsSync(distAssets)) {
  const distIndex = readFileSync(distIndexPath, 'utf8')
  const entryMatch = distIndex.match(/<script[^>]+src="\/(assets\/index-[^"]+\.js)"/)
  const entryAssetPath = entryMatch ? resolve(ROOT, 'app/dist', entryMatch[1]) : null
  assert(Boolean(entryAssetPath && existsSync(entryAssetPath)), 'production build exposes one hashed index bootstrap')
  if (entryAssetPath && existsSync(entryAssetPath)) {
    const entryBytes = statSync(entryAssetPath).size
    assert(
      entryBytes <= MAX_PUBLIC_BOOTSTRAP_BYTES,
      `public bootstrap stays under ${MAX_PUBLIC_BOOTSTRAP_BYTES} raw bytes (found ${entryBytes})`,
    )
  }
  const dictationChunks = readdirSync(distAssets).filter((name) => /^VocabularyDictationPage-.*\.js$/.test(name))
  assert(
    dictationChunks.length === 1,
    `production build emits one lazy VocabularyDictationPage chunk (found ${dictationChunks.length})`,
  )
} else {
  console.log('  · app/dist absent — skipping public bootstrap artifact checks (built in CI preflight)')
}

// ── Slice 2: Caddy reverse-proxy + SPA fallback topology ─────────────────────
section('Slice 2 — deploy/Caddyfile topology')

const caddyfile = readText(ROOT, 'deploy/Caddyfile')
for (const p of ['/api/*', '/paper-assets/*', '/user-space/*']) {
  assert(caddyfile.includes(`handle ${p}`), `Caddyfile routes ${p} in its own handle block`)
}
const reverseProxyCount = (caddyfile.match(/reverse_proxy 127\.0\.0\.1:8787/g) || []).length
assert(reverseProxyCount === 3, `Caddyfile has exactly 3 reverse_proxy → 127.0.0.1:8787 (found ${reverseProxyCount})`)
// deploy/Caddyfile.release is the one installed on the host.
assert((readText(ROOT, 'deploy/Caddyfile.release').match(/reverse_proxy 127\.0\.0\.1:8787 \{\s+lb_try_duration 30s\s+lb_try_interval 250ms\s+lb_retry_match method NONE\s+\}/g) || []).length === 3,
  'BUB-677: every proxied path waits through an API restart, and repeats only requests that were never sent')
assert(caddyfile.includes('try_files {path} /index.html'), 'Caddyfile SPA fallback: try_files {path} /index.html')
assert(caddyfile.includes('file_server'), 'Caddyfile serves static via file_server')
assert(caddyfile.includes('handle_path /ops/*'), 'Caddyfile serves the Import Review Workbench at /ops/')
assert(
  caddyfile.includes('import-ops/public'),
  'Caddyfile /ops/ root is the review workbench public directory',
)
assert(
  /handle \/assets\/\* \{[\s\S]*?header Cache-Control "public, max-age=31536000, immutable"[\s\S]*?file_server[\s\S]*?\}/.test(caddyfile),
  'hashed /assets/* files carry a one-year immutable browser cache contract',
)
// SW-3: reverse_proxy handles must precede the SPA fallback, or try_files swallows /api.
assert(
  caddyfile.lastIndexOf('reverse_proxy 127.0.0.1:8787') < caddyfile.indexOf('try_files'),
  'SW-3: reverse_proxy handles ordered before the SPA try_files fallback',
)
assert(/eqbank\.cc/.test(caddyfile), 'Caddyfile site address targets eqbank.cc')

// ── Slice 2: systemd unit + node pin + deploy script ─────────────────────────
section('Slice 2 — systemd unit / .nvmrc / deploy.sh')

const unit = readText(ROOT, 'deploy/eqb.service')
assert(/^User=eqb$/m.test(unit), 'eqb.service runs as User=eqb')
assert(/^Restart=/m.test(unit), 'eqb.service sets Restart=')
assert(unit.includes('--env-file-if-exists='), 'eqb.service loads .env via --env-file-if-exists')
assert(/ExecStart=.*server\/api\.mjs/.test(unit), 'eqb.service ExecStart launches server/api.mjs')
assert(unit.includes('WorkingDirectory=/opt/eqb/english-question-bank'), 'eqb.service WorkingDirectory pinned')

// 2026-12-07 incident: the production unit caps its cgroup so a runaway Node
// is OOM-killed and restarted instead of swap-thrashing the 4 GB host.
const releaseUnit = readText(ROOT, 'deploy/eqb-release.service')
assert(/^ExecStart=\/usr\/bin\/node --max-semi-space-size=16 .*server\/api\.mjs$/m.test(releaseUnit), 'eqb-release.service keeps the young generation small')
for (const line of ['MemoryHigh=2611M', 'MemoryMax=2700M', 'MemorySwapMax=256M', 'OOMPolicy=continue', 'Restart=always', 'Environment=MALLOC_ARENA_MAX=2',
  'Environment=MALLOC_TRIM_THRESHOLD_=131072', 'Environment=MALLOC_MMAP_THRESHOLD_=131072']) {
  assert(new RegExp(`^${line}$`, 'm').test(releaseUnit), `eqb-release.service sets ${line}`)
}

// BUB-532: memory-pressure watchdog started by the unit (see the script header).
assert(/^ExecStartPost=-\/bin\/bash \/opt\/eqb\/current\/deploy\/eqb-pressure-watchdog\.sh start \$MAINPID$/m.test(releaseUnit),
  'eqb-release.service starts the memory-pressure watchdog without failing eqb')
{
  const watchdog = resolve(ROOT, 'deploy/eqb-pressure-watchdog.sh')
  assert(spawnSync('bash', ['-n', watchdog]).status === 0, 'eqb-pressure-watchdog.sh parses')
  const dir = mkdtempSync(join(tmpdir(), 'eqb-pressure-watchdog-'))
  const pressure = join(dir, 'memory.pressure')
  const stat = join(dir, 'stat')
  const setPressure = fullAvg60 => writeFileSync(pressure,
    `some avg10=0.00 avg60=99.00 avg300=0.00 total=1\nfull avg10=99.00 avg60=${fullAvg60} avg300=0.00 total=1\n`)
  const setMain = state => writeFileSync(stat, `4242 (MainThread) ${state} 1 4242 4242 0 -1\n`)
  const zombieOrGone = pid => {
    // spawnSync blocks reaping, so a killed victim is a zombie until later.
    try { return /^\S+ \(.*\) Z /.test(readFileSync(`/proc/${pid}/stat`, 'utf8')) } catch { return true }
  }
  const env = extra => ({ ...process.env, EQB_PRESSURE_WATCHDOG_FILE: pressure, EQB_PRESSURE_WATCHDOG_STAT: stat,
    EQB_PRESSURE_WATCHDOG_INTERVAL: '0.1', ...extra })
  // SIGKILL is only delivered once the victim is scheduled: on a busy runner its /proc
  // state still read R right after the watcher returned (2026-12-21, verify-8 three
  // times; reproduced with 16 CPU burners on 4 cores). After a logged kill, wait for it.
  const KILL_BOUND_MS = 30_000
  // Victims must outlive KILL_BOUND_MS by far, or their own exit would pass for a kill.
  const victims = []
  const spawnVictim = () => {
    const victim = spawn('sleep', ['600'], { stdio: 'ignore' })
    victims.push(victim)
    return victim
  }
  process.once('exit', () => { for (const victim of victims) victim.kill('SIGKILL') })
  const goneWithin = (pid, ms) => {
    for (let waited = 0; waited < ms && !zombieOrGone(pid); waited += 50) spawnSync('sleep', ['0.05'])
    return zombieOrGone(pid)
  }
  const watch = (fullAvg60, mainState, extra = {}, timeout = 6000) => {
    setPressure(fullAvg60); setMain(mainState)
    const victim = spawnVictim()
    const run = spawnSync('bash', [watchdog, 'run', String(victim.pid)], { encoding: 'utf8', timeout, env: env(extra) })
    const alive = !goneWithin(victim.pid, run.stderr?.includes('"action":"kill-main"') ? KILL_BOUND_MS : 0)
    if (alive) victim.kill('SIGKILL')
    return { run, alive }
  }
  const high = watch('65.10', 'D')
  assert(!high.alive && high.run.status === 0, 'watchdog kills the main process after 3 checks at >= 50 % full avg60 with the main thread stuck')
  assert(/"action":"watching"/.test(high.run.stderr), 'watchdog logs when it starts watching')
  assert(/"ev":"memory-pressure-watchdog","action":"kill-main".*"fullAvg60":65,/.test(high.run.stderr), 'watchdog logs one JSON line before the kill')
  assert(!watch('50.00', 'D').alive, 'watchdog threshold is inclusive (50.00)')
  const low = watch('49.99', 'D', { EQB_PRESSURE_WATCHDOG_STREAK: '2' }, 3000)
  assert(low.alive && low.run.signal === 'SIGTERM' && !low.run.stderr.includes('kill-main'), 'watchdog leaves eqb alone below the threshold')
  const idle = watch('99.00', 'S', {}, 4000)
  assert(idle.alive && !idle.run.stderr.includes('kill-main'), 'watchdog leaves eqb alone when only other tasks are stalled (main thread not in D)')
  const off = watch('99.00', 'D', { EQB_PRESSURE_WATCHDOG: 'off' })
  assert(off.alive && off.run.status === 0, 'EQB_PRESSURE_WATCHDOG=off disables the watchdog')
  const unreadable = watch('99.00', 'D', { EQB_PRESSURE_WATCHDOG_FILE: join(dir, 'missing') })
  assert(unreadable.alive && unreadable.run.status === 0 && /no readable memory.pressure/.test(unreadable.run.stderr),
    'watchdog exits quietly when memory.pressure is unreadable')
  {
    // A low reading resets the streak (streak 2). The test follows the watcher's own
    // per-check trace lines instead of fixed sleeps, so a slow runner cannot shift a
    // reading across a window (it used to assume reads at 2.0, 4.8, 7.6 s). Interval 1 s
    // leaves ~1.8 s between checks to change the reading after each trace line.
    setMain('D'); setPressure('90.00')
    const trace = join(dir, 'reset-trace.log')
    const traceFd = openSync(trace, 'w')
    const victim = spawnVictim()
    const child = spawn('bash', [watchdog, 'run', String(victim.pid)], {
      env: env({ EQB_PRESSURE_WATCHDOG_INTERVAL: '1', EQB_PRESSURE_WATCHDOG_STREAK: '2', EQB_PRESSURE_WATCHDOG_TRACE: '1' }), stdio: ['ignore', 'ignore', traceFd] })
    const checks = () => [...readFileSync(trace, 'utf8').matchAll(/"action":"check","fullAvg60":(\d+),"streak":(\d+)/g)]
      .map(match => ({ avg60: Number(match[1]), streak: Number(match[2]) }))
    const waitFor = (test, label) => {
      for (let waited = 0; waited < KILL_BOUND_MS; waited += 50) {
        if (test(checks())) return
        spawnSync('sleep', ['0.05'])
      }
      throw new Error(`watchdog trace never showed ${label}: ${JSON.stringify(checks())}`)
    }
    waitFor(list => list.some(check => check.streak === 1), 'a first high check')
    setPressure('10.00')
    waitFor(list => list.some(check => check.avg60 === 10 && check.streak === 0), 'the low reading')
    setPressure('90.00')
    const lowAt = checks().findIndex(check => check.avg60 === 10)
    waitFor(list => list.slice(lowAt).some(check => check.streak === 1), 'the first high check after the low one')
    assert(!zombieOrGone(victim.pid), 'a low reading resets the streak')
    assert(goneWithin(victim.pid, KILL_BOUND_MS), 'the streak rebuilds after the reset and the watchdog then kills')
    closeSync(traceFd)
    child.kill('SIGKILL'); victim.kill('SIGKILL')
  }
  {
    setMain('D'); setPressure('90.00')
    const victim = spawnVictim()
    const started = spawnSync('bash', [watchdog, 'start', String(victim.pid)], { encoding: 'utf8', timeout: 3000, env: env({}) })
    assert(started.status === 0, 'watchdog start returns at once with status 0')
    // Poll instead of a fixed 3 s wait: the detached watcher needs ~2.7 s, more on a busy runner.
    assert(goneWithin(victim.pid, KILL_BOUND_MS), 'the detached watcher started by "start" does the kill')
    victim.kill('SIGKILL')
  }
  // BUB-553: with Delegate=memory/DelegateSubgroup=main the watcher reads the unit's cgroup from the
  // main process and strips the delegated subgroup; without delegation it reads the unit as before.
  for (const [cgroupLine, expected] of [
    ['0::/system.slice/eqb.service/main', '/sys/fs/cgroup/system.slice/eqb.service/memory.pressure'],
    ['0::/system.slice/eqb.service', '/sys/fs/cgroup/system.slice/eqb.service/memory.pressure'],
  ]) {
    const proc = mkdtempSync(join(tmpdir(), 'eqb-watchdog-proc-'))
    mkdirSync(join(proc, '4242'))
    writeFileSync(join(proc, '4242', 'cgroup'), `${cgroupLine}\n`)
    const printed = spawnSync('bash', [watchdog, 'pressure-file', '4242'], { encoding: 'utf8',
      env: { ...process.env, EQB_PRESSURE_WATCHDOG_FILE: '', EQB_PRESSURE_WATCHDOG_PROC: proc } })
    assert(printed.stdout.trim() === expected, `watchdog reads the unit cgroup for ${cgroupLine} (got ${printed.stdout.trim()})`)
    rmSync(proc, { recursive: true, force: true })
  }
  assert(/^Delegate=memory$/m.test(releaseUnit) && /^DelegateSubgroup=main$/m.test(releaseUnit),
    'eqb-release.service delegates the memory controller with the processes in eqb.service/main (BUB-553)')
  const badPid = spawnSync('bash', [watchdog, 'start', ''], { encoding: 'utf8' })
  assert(badPid.status === 0, 'watchdog never fails eqb start on a bad MAINPID')
  rmSync(dir, { recursive: true, force: true })
}

const nvmrc = readText(ROOT, '.nvmrc').trim()
assert(nvmrc === '24', `.nvmrc pins Node 24 (found "${nvmrc}")`)

const deploySh = readText(ROOT, 'scripts/deploy.sh')
const deployRemoteSh = readText(ROOT, 'scripts/deploy-remote.sh')
const chromiumSmoke = readText(ROOT, 'scripts/smoke-production-chromium.mjs')
const deployRunbook = readText(ROOT, 'docs/cuts/launch-deploy/runbook.md')
assert(deploySh.includes('/api/health'), 'deploy.sh smoke-checks /api/health after restart')
assert(/systemctl restart eqb/.test(deploySh), 'deploy.sh restarts the eqb service')
assert(/pnpm -C .*app.* build/.test(deploySh), 'deploy.sh builds the app')
assert(
  deploySh.includes('playwright install --no-shell chromium'),
  'deploy.sh installs the Playwright-matched full Chromium',
)
assert(
  deploySh.includes('smoke-production-chromium.mjs'),
  'deploy.sh launches Chromium and checks PDF bytes before restart',
)
assert(
  deploySh.includes('id -un') && deploySh.includes('!= "eqb"'),
  'deploy.sh requires the same eqb user that runs the systemd service',
)
assert(
  deployRemoteSh.includes('runuser -u eqb -- pnpm -C app exec playwright install --no-shell chromium'),
  'deploy-remote.sh installs Chromium as the eqb service user',
)
assert(
  deployRemoteSh.includes('runuser -u eqb -- node scripts/smoke-production-chromium.mjs'),
  'deploy-remote.sh runs the production Chromium smoke as the eqb service user',
)
const canonicalReadinessIndex = deployRemoteSh.indexOf(
  'node scripts/backfill-production-canonical-publications.mjs --runtime-only',
)
const remoteRestartIndex = deployRemoteSh.indexOf('systemctl restart eqb')
assert(
  canonicalReadinessIndex >= 0 && canonicalReadinessIndex < remoteRestartIndex,
  'deploy-remote.sh fails closed on Canonical publication readiness before service restart',
)
assert(
  chromiumSmoke.includes("from '../server/draft-paper/chromiumPool.mjs'") &&
    chromiumSmoke.includes('page.pdf(') &&
    chromiumSmoke.includes("'%PDF-'"),
  'production Chromium smoke exercises the real pool and verifies PDF bytes',
)
assert(
  deployRunbook.includes('playwright install-deps chromium'),
  'first-time runbook installs Chromium system dependencies',
)
const runbookAppInstall = deployRunbook.indexOf('pnpm -C app install --frozen-lockfile')
const runbookSystemDeps = deployRunbook.indexOf('playwright install-deps chromium')
const runbookEqbBrowserSession = deployRunbook.lastIndexOf('sudo -iu eqb')
const runbookBrowserInstall = deployRunbook.indexOf('playwright install --no-shell chromium')
const runbookBrowserSmoke = deployRunbook.indexOf('node scripts/smoke-production-chromium.mjs')
assert(
  runbookAppInstall >= 0 &&
    runbookAppInstall < runbookSystemDeps &&
    runbookSystemDeps < runbookEqbBrowserSession &&
    runbookEqbBrowserSession < runbookBrowserInstall &&
    runbookBrowserInstall < runbookBrowserSmoke,
  'first-time runbook installs system deps, then downloads and smokes Chromium in an eqb login shell',
)
const bashCheck = spawnSync('bash', ['-n', resolve(ROOT, 'scripts/deploy.sh')], { encoding: 'utf8' })
assert(bashCheck.status === 0, `deploy.sh passes bash -n${bashCheck.stderr ? ' — ' + bashCheck.stderr.trim() : ''}`)
const remoteBashCheck = spawnSync('bash', ['-n', resolve(ROOT, 'scripts/deploy-remote.sh')], { encoding: 'utf8' })
assert(remoteBashCheck.status === 0, `deploy-remote.sh passes bash -n${remoteBashCheck.stderr ? ' — ' + remoteBashCheck.stderr.trim() : ''}`)

// ── Slice 3: backup-to-r2.sh (R2 daily backup) ───────────────────────────────
section('Slice 3 — backup-to-r2.sh')

const backupScriptPath = resolve(ROOT, 'scripts/backup-to-r2.sh')
const backupSh = readText(ROOT, 'scripts/backup-to-r2.sh')

const backupBashCheck = spawnSync('bash', ['-n', backupScriptPath], { encoding: 'utf8' })
assert(backupBashCheck.status === 0, `backup-to-r2.sh passes bash -n${backupBashCheck.stderr ? ' — ' + backupBashCheck.stderr.trim() : ''}`)

// SW-1: copy only adds; sync would let a local mis-delete propagate to the
// off-site copy. Strip full-line comments before checking so narrative
// mentions of "sync" in prose don't produce false positives/negatives.
const backupShCodeLines = backupSh
  .split('\n')
  .filter((line) => !/^\s*#/.test(line))
const backupShCode = backupShCodeLines.join('\n')
assert(/rclone\s+copy/.test(backupShCode), 'backup-to-r2.sh uses rclone copy (code, not just comments)')
assert(!/rclone\s+sync/.test(backupShCode), 'backup-to-r2.sh does not use rclone sync anywhere in code (SW-1)')

// Behavioral integrity_check: run the script's --dry-run path against a
// throwaway fixture (temp sqlite db + temp dirs) with no rclone installed,
// and confirm the snapshot IT wrote passes PRAGMA integrity_check.
const fixtureDir = mkdtempSync(join(tmpdir(), 'eqb-backup-verify-'))
try {
  const fixtureDb = join(fixtureDir, 'fixture.sqlite')
  const snapshotDir = join(fixtureDir, 'snapshots')
  const backupRemote = join(fixtureDir, 'remote')
  const paperAssetRoot = join(fixtureDir, 'paper-assets')
  const userSpaceRoot = join(fixtureDir, 'user-space')
  const importOpsRoot = join(fixtureDir, 'import ops files')
  const blobRoot = join(fixtureDir, 'private-blobs')
  const bin = join(fixtureDir, 'bin')
  mkdirSync(bin)
  // Make the no-rclone case deterministic without hiding backup dependencies.
  for (const command of ['bash', 'cat', 'comm', 'date', 'dirname', 'env', 'find', 'grep', 'mkdir', 'mktemp', 'mv', 'node', 'sed', 'sort', 'sqlite3', 'tail', 'timeout', 'wc']) {
    const executable = execFileSync('sh', ['-c', 'command -v "$1"', 'sh', command], { encoding: 'utf8' }).trim()
    symlinkSync(executable, join(bin, command))
  }
  // rm runs with the caller's own PATH: some sandboxes put a guard in front of it that looks for the next one.
  writeFileSync(join(bin, 'rm'), `#!/bin/sh\nPATH='${process.env.PATH}' exec rm "$@"\n`, { mode: 0o755 })
  for (const dir of [paperAssetRoot, userSpaceRoot, importOpsRoot, blobRoot]) mkdirSync(dir)
  writeFileSync(join(importOpsRoot, 'revision.bin'), 'review fixture')
  writeFileSync(join(blobRoot, 'blob.bin'), 'immutable object fixture')

  const seed = spawnSync('sqlite3', [fixtureDb, 'CREATE TABLE t(x); INSERT INTO t VALUES(1);'], { encoding: 'utf8' })
  assert(seed.status === 0, `fixture sqlite db created for VA6 (${seed.stderr ? seed.stderr.trim() : 'ok'})`)

  const backupEnv = {
    ...process.env,
    PATH: bin,
    QUESTION_BANK_DB: fixtureDb,
    USER_DATA_DB: fixtureDb,
    QUESTION_BANK_PAPER_ASSET_ROOT: paperAssetRoot,
    QUESTION_BANK_USER_SPACE_ROOT: userSpaceRoot,
    QUESTION_BANK_IMPORT_OPS_DB: fixtureDb,
    QUESTION_BANK_IMPORT_OPS_ROOT: importOpsRoot,
    QUESTION_BANK_BLOB_ROOT: blobRoot,
    // Optional roots default to this checkout's data/, where other checks may have written (data/logs/similar-feedback).
    QUESTION_BANK_SIMILAR_VECTORS_ROOT: join(fixtureDir, 'no-similar-vectors'),
    QUESTION_BANK_SIMILAR_FEEDBACK_ROOT: join(fixtureDir, 'no-similar-feedback'),
    QUESTION_BANK_LISTENING_REC_ROOT: join(fixtureDir, 'no-listening-rec'),
    QUESTION_BANK_FILE_STORE: 'local',
    QUESTION_BANK_PAPER_STORAGE_UUID: '',
    QUESTION_BANK_PAPER_STORAGE_MOUNT: '',
    EQB_R2_REMOTE: backupRemote,
    EQB_SNAPSHOT_DIR: snapshotDir,
    EQB_R2_BWLIMIT: '2M',
    // These cases hold the way back; the default is covered by backup-r2-content.test.mjs (BUB-752).
    EQB_R2_DEDUPE: 'off',
    EQB_TEST_RCLONE_MISSING: '^$',
    // Never let a host's real app env file redirect fixture paths.
    EQB_APP_ENV_FILE: join(fixtureDir, 'no-app.env'),
    // Not backfilled yet: the optional dictionary index is skipped, not an error.
    QUESTION_BANK_OTTER_INDEX_PATH: join(fixtureDir, 'no-otter.sqlite'),
  }
  const run = spawnSync(backupScriptPath, ['--dry-run'], { encoding: 'utf8', env: backupEnv })
  assert(
    run.status === 0,
    `backup-to-r2.sh --dry-run exits 0 against temp fixture (no rclone required)${run.status !== 0 ? ' — stderr: ' + (run.stderr || '').trim() : ''}`,
  )
  assert(run.stdout.includes(`${importOpsRoot}/ (import-review files) -> ${backupRemote}/files/import-ops/files`),
    'backup inventory places Review revisions under the shared files prefix')
  assert(run.stdout.includes(`${blobRoot}/ (private immutable blobs) -> ${backupRemote}/files/published-blobs`),
    'backup inventory places the immutable blobs under the shared files prefix')
  assert(
    run.stdout.includes('Plan (would run when rclone is present):')
      && run.stdout.split('\n').some((line) => line.startsWith('  rclone copy ')
        && line.includes('import\\ ops\\ files ')
        && line.trimEnd().endsWith(' --exclude /.review-upload-parts/\\*\\*')),
    'without rclone, the printed Import Ops command quotes the source and root staging exclusion',
  )

  // D5 (2026-12-09): the live paper-asset root comes from the app env file even when
  // the backup unit names another directory; small mutable app data is included.
  const livePaperAssets = join(fixtureDir, 'live paper assets')
  const similarVectors = join(fixtureDir, 'similar-vectors')
  mkdirSync(livePaperAssets)
  mkdirSync(similarVectors)
  const appEnv = join(fixtureDir, 'app.env')
  writeFileSync(appEnv, `export QUESTION_BANK_PAPER_ASSET_ROOT="${livePaperAssets}" # live\r\nQUESTION_BANK_SIMILAR_VECTORS_ROOT=${similarVectors}\nQUESTION_BANK_BLOB_ROOT=/elsewhere\nOTHER_SECRET=not-read\n`)
  const appEnvRun = spawnSync(backupScriptPath, ['--dry-run'], { encoding: 'utf8', env: { ...backupEnv, EQB_APP_ENV_FILE: appEnv } })
  assert(appEnvRun.status === 0
    && appEnvRun.stdout.includes(`${livePaperAssets}/ (paper-assets, incl. versions/)`)
    && !appEnvRun.stdout.includes(`${paperAssetRoot}/ (paper-assets`)
    && appEnvRun.stdout.includes(`${similarVectors}/ (similar-vectors)`)
    && appEnvRun.stderr.includes('QUESTION_BANK_PAPER_ASSET_ROOT follows the app env file')
    && !`${appEnvRun.stdout}${appEnvRun.stderr}`.includes('not-read')
    && appEnvRun.stdout.includes(`${blobRoot}/ (private immutable blobs)`),
  `D5: backup follows the app env file's paper-asset root and adds similar-vector data${appEnvRun.status !== 0 ? ` — ${appEnvRun.stderr}` : ''}`)
  rmSync(livePaperAssets, { recursive: true })
  const missingRun = spawnSync(backupScriptPath, ['--dry-run'], { encoding: 'utf8', env: { ...backupEnv, EQB_APP_ENV_FILE: appEnv } })
  assert(missingRun.status !== 0 && missingRun.stderr.includes('is not a directory'),
    'D5: a missing live paper-asset root fails the backup instead of skipping it')
  rmSync(similarVectors, { recursive: true })

  writeFileSync(join(bin, 'rclone'), String.raw`#!/bin/sh
{
  printf '%s\000' "$@"
  printf '\000'
} >> "$EQB_TEST_RCLONE_ARGS"
# check: everything matches except names listed in EQB_TEST_RCLONE_MISSING; a paper published
# meanwhile appears on disk during the copy (EQB_TEST_PUBLISH).
if [ "$1" = copy ] && [ -n "$EQB_TEST_PUBLISH" ] && [ "$2" = "$QUESTION_BANK_PAPER_ASSET_ROOT" ]; then
  i=0; while [ "$i" -lt "$EQB_TEST_PUBLISH" ]; do i=$((i + 1)); echo new > "$2/new-$i.bin"; done
fi
if [ "$1" = copy ] && [ "$2" = "$QUESTION_BANK_PAPER_ASSET_ROOT" ]; then eval "$EQB_TEST_ON_ASSETS"; fi
case "$1:$2" in copy:*/import-ops.sqlite) eval "$EQB_TEST_ON_SNAPSHOTS" ;; esac
case "$1:$3" in copy:*"$EQB_TEST_RCLONE_FAIL_DEST"*) [ -n "$EQB_TEST_RCLONE_FAIL_DEST" ] && exit 1 ;; esac
if [ "$1" = check ]; then
  (cd "$2" && find . -type f) | sed 's|^\./||' | grep -vE "$EQB_TEST_RCLONE_MISSING" > "$6"
  exit 1
fi
[ "$1" = lsf ] && [ -n "$EQB_TEST_RCLONE_LSF_FAIL" ] && exit 5
[ "$1" = lsf ] && [ -n "$EQB_TEST_RCLONE_LSF" ] && printf '%b' "$EQB_TEST_RCLONE_LSF"
exit 0
`, { mode: 0o755 })
  // Check copy completion independently of the later Bash mapfile retention step.
  for (const [mode, invocation, copyFlags, completion] of [
    ['dry run', ['--dry-run'], ['--dry-run'], '==> Dry run complete.'],
    ['real run', [], ['--bwlimit', '2M', '--retries', '10', '--retries-sleep', '60s'], '==> Push complete.'],
  ]) {
    const argsPath = join(fixtureDir, `${mode}.args`)
    const result = spawnSync(backupScriptPath, invocation, {
      encoding: 'utf8',
      env: { ...backupEnv, EQB_TEST_RCLONE_ARGS: argsPath },
    })
    assert(result.stdout?.includes(completion), `backup ${mode} completes copies with the fixture rclone`)
    const calls = existsSync(argsPath) ? readFileSync(argsPath, 'utf8').split('\0\0') : []
    const copies = calls.filter((call) => call.startsWith('copy\0') && !call.includes('/COMPLETE.txt\0'))
    const expected = ['copy', importOpsRoot, `${backupRemote}/files/import-ops/files`,
      '--exclude', '/.review-upload-parts/**', ...copyFlags].join('\0')
    assert(copies.length === 7 && copies.filter((call) => call.includes('\0--exclude\0')).length === 1
      && copies.includes(expected), `backup ${mode} passes the exact root-anchored exclusion to only the Import Ops copy`)
  }

  {
    // 2026-12-17: R2 501s left a few immutable files behind and the run stopped before any
    // database snapshot went out, three nights in a row. Snapshots must still go out.
    const argsPath = join(fixtureDir, 'immutable-fail.args')
    const result = spawnSync(backupScriptPath, [], { encoding: 'utf8',
      env: { ...backupEnv, EQB_TEST_RCLONE_ARGS: argsPath, EQB_TEST_RCLONE_FAIL_DEST: '/files/published-blobs' } })
    const copies = (existsSync(argsPath) ? readFileSync(argsPath, 'utf8').split('\0\0') : [])
      .filter((call) => call.startsWith('copy\0') && !call.includes('/COMPLETE.txt\0')).map((call) => call.split('\0'))
    assert(result.status !== 0 && result.stdout.includes('==> Push complete.')
      && copies.some((call) => call[1].endsWith('/question-bank.sqlite'))
      && copies.some((call) => call[1].endsWith('/INCOMPLETE-immutable-files.txt') && /\/\d{8}T\d{6}Z\/$/.test(call[2]))
      && result.stderr.includes('some immutable files did not reach R2'),
    `backup: a failed immutable-file copy still pushes the snapshots, marks the prefix incomplete and fails the run (${copies.length} copies)`)
  }
  {
    // BUB-705 (2026-12-24): one failed tree ended the run, so user files, vectors, feedback and
    // listening labels were never copied, and nobody was told. Now every step runs, old files
    // must match in R2, files written meanwhile are only listed, and a failure reaches the phone.
    const papers = join(fixtureDir, 'bub705-papers')
    const users = join(fixtureDir, 'bub705-users')
    const appEnv = join(fixtureDir, 'bub705.env')
    const alerts = join(fixtureDir, 'bub705-alerts')
    writeFileSync(appEnv, 'EQB_ALERT_NTFY_TOPIC=fixture\n')
    const preload = join(fixtureDir, 'bub705-fetch.mjs')
    writeFileSync(preload, `import { appendFileSync } from 'node:fs'
globalThis.fetch = async (url, init) => { appendFileSync(${JSON.stringify(alerts)}, url + ' ' + init.body + '\\n'); return new Response('ok') }
`)
    const run = (name, extra = {}) => {
      for (const dir of [papers, users]) { rmSync(dir, { recursive: true, force: true }); mkdirSync(dir) }
      writeFileSync(join(papers, 'old.bin'), 'old')
      for (let i = 0; i < 25; i += 1) writeFileSync(join(papers, `paper-${i}.bin`), 'paper')
      writeFileSync(join(users, 'user.bin'), 'user')
      rmSync(alerts, { force: true })
      const argsPath = join(fixtureDir, `bub705-${name}.args`)
      const result = spawnSync(backupScriptPath, [], { encoding: 'utf8', env: { ...backupEnv, EQB_APP_ENV_FILE: appEnv,
        NODE_OPTIONS: `--import=${preload}`, QUESTION_BANK_PAPER_ASSET_ROOT: papers, QUESTION_BANK_USER_SPACE_ROOT: users,
        EQB_TEST_RCLONE_LSF: '20260101T000000Z/\n20260102T000000Z/\n', EQB_BACKUP_RETENTION_COUNT: '1',
        EQB_TEST_RCLONE_ARGS: argsPath, ...extra } })
      const calls = (existsSync(argsPath) ? readFileSync(argsPath, 'utf8').split('\0\0') : []).map((call) => call.split('\0'))
      return { result, calls, alert: existsSync(alerts) ? readFileSync(alerts, 'utf8') : '',
        copied: (suffix) => calls.some((call) => call[0] === 'copy' && (call[1].endsWith(suffix) || call[2].endsWith(suffix))),
        purged: calls.some((call) => call[0] === 'purge') }
    }
    const good = run('good')
    assert(good.result.status === 0 && good.result.stdout.includes('==> Backup complete.') && good.purged && !good.alert
      && good.copied('/COMPLETE.txt') && !good.copied('/DEFERRED-new-files.txt') && !good.copied('/INCOMPLETE-dated-files.txt'),
    `BUB-705: a complete run prunes and sends no note (${good.result.stderr.trim()})`)
    const raced = run('raced', { EQB_TEST_PUBLISH: '3', EQB_TEST_RCLONE_MISSING: 'new-', EQB_TEST_RCLONE_FAIL_DEST: '/paper-assets' })
    assert(raced.result.status === 0 && raced.purged && !raced.alert && raced.copied('/user-space') && raced.copied('/DEFERRED-new-files.txt')
      && raced.result.stderr.includes('3 file(s) written during this run')
      && raced.calls.some((call) => call[0] === 'check' && call[1] === papers && !call.includes('--size-only')),
    `BUB-705: papers published during the run do not fail it; they are listed, and contents are compared after an rclone error (${raced.result.stderr.trim()})`)
    const lost = run('lost', { EQB_TEST_PUBLISH: '3', EQB_TEST_RCLONE_MISSING: 'new-|old' })
    assert(lost.result.status !== 0 && !lost.purged && lost.copied('/user-space') && lost.copied('/INCOMPLETE-dated-files.txt') && !lost.copied('/COMPLETE.txt')
      && lost.result.stderr.includes('not in R2: paper-assets/old.bin') && lost.alert.includes('paper-assets 有 1 个旧文件没有传上')
      && !lost.alert.includes('old.bin'),
    `BUB-705: one missing old file fails the run even when rclone reports success, after the later steps, without pruning, with a phone note (${lost.result.stderr.trim()})`)
    const flood = run('flood', { EQB_TEST_PUBLISH: '4', EQB_TEST_RCLONE_MISSING: 'new-', EQB_BACKUP_MAX_DEFERRED: '3' })
    assert(flood.result.status !== 0 && !flood.purged && flood.alert.includes('数量不正常'), 'BUB-705: too many new files left out still fails the run')
    const snapshotLost = run('snapshot', { EQB_TEST_RCLONE_MISSING: '^user-data\\.sqlite$' })
    assert(snapshotLost.result.status !== 0 && snapshotLost.copied('/user-space') && snapshotLost.alert.includes('database-snapshots 有 1 个'),
      'BUB-705: a database snapshot missing from R2 fails the run and later steps still run')
    const replaced = run('replaced', { EQB_TEST_ON_ASSETS: 'echo republished > "$2/old.bin"', EQB_TEST_RCLONE_MISSING: 'old' })
    assert(replaced.result.status === 0 && replaced.copied('/COMPLETE.txt') && replaced.copied('/DEFERRED-new-files.txt'),
      `BUB-705: an existing paper republished during the run is deferred, not reported lost (${replaced.result.stderr.trim()})`)
    const emptied = run('emptied', { EQB_TEST_ON_ASSETS: 'rm -r "$2"; mkdir "$2"' })
    const gone = run('gone', { EQB_TEST_ON_ASSETS: 'rm -r "$2"' })
    const noSnapshot = run('no-snapshot', { EQB_TEST_ON_SNAPSHOTS: 'rm "${2%/*}/user-data.sqlite"' })
    assert([emptied, gone, noSnapshot].every(({ result, purged, copied, alert }) => result.status !== 0 && !purged && alert
      && !copied('/COMPLETE.txt') && copied('/user-space')),
    `BUB-705: a tree that empties or disappears, or a local snapshot that is gone, fails the run and keeps the older backups (${[emptied, gone, noSnapshot].map(({ result }) => result.status)})`)
    const corruptIndex = join(fixtureDir, 'bub705-otter.sqlite')
    writeFileSync(corruptIndex, 'not a database'.repeat(300))
    const index = run('index', { QUESTION_BANK_OTTER_INDEX_PATH: corruptIndex })
    assert(index.result.status !== 0 && !index.copied('/COMPLETE.txt') && !index.purged && index.alert.includes('词典索引'),
      'BUB-705: older backups are pruned only by a run that left COMPLETE.txt, so not after a dictionary index failure')
    const killed = run('killed', { EQB_TEST_ON_ASSETS: 'kill -TERM "$PPID"' })
    assert(killed.result.status === 143 && killed.alert.includes('中途退出') && !killed.copied('/COMPLETE.txt') && !killed.purged,
      `BUB-705: a run stopped by TERM sends the note and leaves no COMPLETE marker (${killed.result.status})`)
    const realFind = execFileSync('sh', ['-c', 'command -v find'], { encoding: 'utf8' }).trim()
    const findRun = (name, message) => {
      rmSync(join(bin, 'find'))
      writeFileSync(join(bin, 'find'), `#!/bin/sh\n'${realFind}' "$@"\n[ "$1" = . ] || { echo "find: 'x': ${message}" >&2; exit 1; }\n`, { mode: 0o755 })
      const outcome = run(name)
      rmSync(join(bin, 'find'))
      symlinkSync(realFind, join(bin, 'find'))
      return outcome
    }
    const renamed = findRun('find-race', 'No such file or directory')
    const unreadable = findRun('find-denied', 'Permission denied')
    assert(renamed.result.status === 0 && renamed.copied('/COMPLETE.txt')
      && unreadable.result.status !== 0 && unreadable.copied('/user-space') && !unreadable.copied('/COMPLETE.txt') && unreadable.alert.includes('没能完整列出文件'),
    'BUB-705: a directory renamed while it is listed is fine; any other listing error fails the run at the end')
    const relative = run('relative', { QUESTION_BANK_USER_SPACE_ROOT: 'data/users' })
    assert(relative.result.status !== 0 && relative.result.stderr.includes('not an absolute path'), 'BUB-705: a relative root is refused, not skipped')
    const early = run('early', { USER_DATA_DB: join(fixtureDir, 'no-such.sqlite') })
    assert(early.result.status !== 0 && early.alert.includes('中途退出'), 'BUB-705: a run that stops before the push also sends the note')
  }
  {
    // The host unit's RCLONE_BWLIMIT day/night timetable must not be overridden by a flag.
    const argsPath = join(fixtureDir, 'timetable.args')
    const env = { ...backupEnv, EQB_TEST_RCLONE_ARGS: argsPath, RCLONE_BWLIMIT: '08:00,1M 23:30,3M' }
    delete env.EQB_R2_BWLIMIT
    const result = spawnSync(backupScriptPath, [], { encoding: 'utf8', env })
    const copies = (existsSync(argsPath) ? readFileSync(argsPath, 'utf8').split('\0\0') : []).filter((call) => call.startsWith('copy\0') && !call.includes('/COMPLETE.txt\0'))
    assert(result.stdout.includes('==> Push complete.') && copies.length === 7 && copies.every((call) => !call.includes('\0--bwlimit\0')),
      'backup: with RCLONE_BWLIMIT set and no EQB_R2_BWLIMIT, no --bwlimit flag overrides the timetable')
    // 2026-12-18: paper assets needed rclone's last default pass; every copy retries longer.
    assert(copies.every((call) => call.includes(['--retries', '10', '--retries-sleep', '60s'].join('\0'))),
      'backup: every R2 copy (snapshots, assets, immutable files) uses the longer retry')
  }

  {
    // BUB-540: dated trees are seeded from the newest earlier dated prefix by --copy-dest
    // (copied inside R2), never from a later or unrelated prefix; snapshots stay plain copies.
    const run = (name, extra) => {
      const argsPath = join(fixtureDir, `copy-dest-${name}.args`)
      const result = spawnSync(backupScriptPath, [], { encoding: 'utf8', env: { ...backupEnv, ...extra, EQB_TEST_RCLONE_ARGS: argsPath } })
      const copies = (existsSync(argsPath) ? readFileSync(argsPath, 'utf8').split('\0\0') : [])
        .filter((call) => call.startsWith('copy\0') && !call.includes('/COMPLETE.txt\0')).map((call) => call.split('\0'))
      return { result, copies }
    }
    const listing = '20261216T193001Z/\n20261217T193001Z/\nfiles/\notter-annotations/\n29991231T000000Z/\n'
    const seeded = run('seeded', { EQB_TEST_RCLONE_LSF: listing })
    const assets = seeded.copies.find((call) => call[2].endsWith('/paper-assets'))
    const seedOf = (call) => call && call.includes('--copy-dest') ? call[call.indexOf('--copy-dest') + 1] : null
    const snapshots = seeded.copies.filter((call) => call[1].endsWith('.sqlite'))
    assert(seeded.result.status === 0 && seedOf(assets) === `${backupRemote}/20261217T193001Z/paper-assets`
      && seeded.copies.filter((call) => call.includes('--copy-dest')).length === 2
      && seeded.copies.filter((call) => call.includes('--copy-dest')).every((call) => seedOf(call) === `${backupRemote}/20261217T193001Z/${call[2].split('/').pop()}`)
      && snapshots.length > 0 && snapshots.every((call) => !call.includes('--copy-dest'))
      && !seeded.copies.some((call) => call[2].includes('/files/') && call.includes('--copy-dest')),
    `backup: dated trees copy-dest from the newest earlier prefix only (${seeded.result.stderr.trim()})`)
    const first = run('first', { EQB_TEST_RCLONE_LSF: 'files/\n' })
    const listFailed = run('list-failed', { EQB_TEST_RCLONE_LSF: listing, EQB_TEST_RCLONE_LSF_FAIL: '1' })
    const off = run('off', { EQB_TEST_RCLONE_LSF: listing, EQB_R2_COPY_DEST: 'off' })
    assert([first, listFailed].every(({ result, copies }) => result.status === 0 && result.stdout.includes('==> Push complete.')
      && copies.length === 7 && copies.every((call) => !call.includes('--copy-dest'))
      && result.stderr.includes('dated trees upload in full'))
      && off.result.status === 0 && off.copies.every((call) => !call.includes('--copy-dest'))
      && !off.result.stderr.includes('dated trees upload in full'),
    'backup: no earlier dated prefix or a failed listing warns and uploads in full; EQB_R2_COPY_DEST=off uploads in full quietly')
  }

  {
    // Otter dictionary index (WAL): snapshotted with the other dbs; on the export day its
    // sense annotations are exported from the snapshot and copied outside the dated prefixes.
    const otterDb = join(fixtureDir, 'otter.sqlite')
    const seedOtter = spawnSync('sqlite3', [otterDb, 'PRAGMA journal_mode=WAL; CREATE TABLE sense_annotation(x); INSERT INTO sense_annotation VALUES(1);'], { encoding: 'utf8' })
    assert(seedOtter.status === 0, 'otter fixture database created')
    const exportScript = join(fixtureDir, 'export-annotations.mjs')
    writeFileSync(exportScript, `import { writeFileSync } from 'node:fs'
if (process.env.EQB_TEST_OTTER_EXPORT_FAIL) process.exit(3)
writeFileSync(process.argv[process.argv.indexOf('--out') + 1], JSON.stringify({ db: process.env.QUESTION_BANK_OTTER_INDEX_PATH }) + '\\n')
`)
    const otterEnv = { ...backupEnv, QUESTION_BANK_OTTER_INDEX_PATH: otterDb, EQB_OTTER_EXPORT_SCRIPT: exportScript }
    const runOtter = (name, extra) => {
      const argsPath = join(fixtureDir, `otter-${name}.args`)
      const result = spawnSync(backupScriptPath, [], { encoding: 'utf8', env: { ...otterEnv, ...extra, EQB_TEST_RCLONE_ARGS: argsPath } })
      const copies = (existsSync(argsPath) ? readFileSync(argsPath, 'utf8').split('\0\0') : [])
        .filter((call) => call.startsWith('copy\0') && !call.includes('/COMPLETE.txt\0')).map((call) => call.split('\0'))
      return { result, copies }
    }
    const exported = runOtter('export', { EQB_OTTER_EXPORT_FORCE: '1' })
    const otterSnap = join(snapshotDir, 'otter.sqlite')
    const exportCopy = exported.copies.find((call) => call[2] === `${backupRemote}/otter-annotations/`)
    const exportBody = exportCopy && existsSync(exportCopy[1]) ? readFileSync(exportCopy[1], 'utf8') : ''
    assert(exported.result.status === 0 && exported.copies.length === 9
      && exported.copies.some((call) => call[1] === otterSnap && /\/\d{8}T\d{6}Z\/$/.test(call[2]))
      && spawnSync('sqlite3', [otterSnap, 'PRAGMA integrity_check'], { encoding: 'utf8' }).stdout.trim() === 'ok'
      && JSON.parse(exportBody || '{}').db === otterSnap,
    `otter: the index snapshot goes to the dated prefix and the annotation export (read from the snapshot) to otter-annotations/ (${exported.result.stderr.trim()})`)
    const offDay = runOtter('off-day', { EQB_OTTER_EXPORT_WEEKDAY: '9' })
    assert(offDay.result.status === 0 && offDay.copies.length === 8
      && !offDay.copies.some((call) => call[2].includes('otter-annotations')),
    'otter: off the export weekday only the index snapshot is copied')
    const noScript = runOtter('no-script', { EQB_OTTER_EXPORT_FORCE: '1', EQB_OTTER_EXPORT_SCRIPT: join(fixtureDir, 'missing.mjs') })
    assert(noScript.result.status === 0 && noScript.copies.length === 8 && noScript.result.stderr.includes('not in this release'),
      'otter: a release without the export script skips the export')
    const failed = runOtter('fail', { EQB_OTTER_EXPORT_FORCE: '1', EQB_TEST_OTTER_EXPORT_FAIL: '1' })
    assert(failed.result.status !== 0 && failed.copies.length === 8 && failed.result.stdout.includes('==> Push complete.')
      && failed.result.stderr.includes('otter annotation export failed'),
    'otter: a failed export still pushes the rest of the backup, then fails the run')
    writeFileSync(join(fixtureDir, 'empty-export.mjs'), `import { writeFileSync } from 'node:fs'
writeFileSync(process.argv[process.argv.indexOf('--out') + 1], '')
`)
    const empty = runOtter('empty', { EQB_OTTER_EXPORT_FORCE: '1', EQB_OTTER_EXPORT_SCRIPT: join(fixtureDir, 'empty-export.mjs') })
    assert(empty.result.status === 0 && empty.copies.length === 9, 'otter: an empty annotation table exports an empty file without failing')
    const corrupt = join(fixtureDir, 'corrupt-otter.sqlite')
    writeFileSync(corrupt, 'not a sqlite database at all, just bytes'.repeat(200))
    const broken = runOtter('corrupt', { EQB_OTTER_EXPORT_FORCE: '1', QUESTION_BANK_OTTER_INDEX_PATH: corrupt })
    assert(broken.result.status !== 0 && broken.copies.length === 7 && broken.result.stdout.includes('==> Push complete.')
      && broken.result.stderr.includes('the rest of the backup continues'),
    `otter: an unreadable index still pushes the other dbs and files, then fails the run (${broken.copies.length} copies)`)
    const dryFailed = spawnSync(backupScriptPath, ['--dry-run'], { encoding: 'utf8',
      env: { ...otterEnv, EQB_OTTER_EXPORT_FORCE: '1', EQB_TEST_OTTER_EXPORT_FAIL: '1', EQB_TEST_RCLONE_ARGS: join(fixtureDir, 'otter-dry.args') } })
    assert(dryFailed.status !== 0 && dryFailed.stdout.includes('==> Dry run complete.'), 'otter: a dry run reports a failed export with a non-zero exit')
  }

  const snapPath = join(snapshotDir, 'question-bank.sqlite')
  const importOpsSnapPath = join(snapshotDir, 'import-ops.sqlite')
  const snapExists = existsSync(snapPath)
  assert(snapExists, `script wrote a snapshot to EQB_SNAPSHOT_DIR (${snapPath})`)
  assert(existsSync(importOpsSnapPath), 'script snapshots the Import Review SQLite database')

  if (snapExists) {
    const integrityCheck = spawnSync('sqlite3', [snapPath, 'PRAGMA integrity_check'], { encoding: 'utf8' })
    assert(
      integrityCheck.stdout.trim() === 'ok',
      `snapshot passes PRAGMA integrity_check (got: ${integrityCheck.stdout.trim() || integrityCheck.stderr.trim()})`,
    )
  } else {
    assert(false, 'snapshot passes PRAGMA integrity_check (skipped — snapshot file missing)')
  }
} finally {
  rmSync(fixtureDir, { recursive: true, force: true })
}

// ── Slice 4: pull-run-push.mjs (import transport) ────────────────────────────
section('Slice 4 — pull-run-push.mjs')

const pullRunPushPath = resolve(ROOT, 'scripts/pull-run-push.mjs')

{
  // Health check D1: before a rename replaces a database, idle sidecars are removed
  // and a non-empty -wal/-journal (unflushed data) refuses the swap.
  const { discardIdleSidecarsCommand } = await import(resolve(ROOT, 'scripts/lib/sqliteSidecars.mjs'))
  const dir = mkdtempSync(join(tmpdir(), "eqb-sidecars-it's-"))
  const db = join(dir, 'question-bank.sqlite')
  writeFileSync(db, 'x'); writeFileSync(`${db}-wal`, ''); writeFileSync(`${db}-shm`, 'shm'); writeFileSync(`${db}-journal`, '')
  const idle = spawnSync('sh', ['-c', discardIdleSidecarsCommand(db)], { encoding: 'utf8' })
  assert(idle.status === 0 && !existsSync(`${db}-wal`) && !existsSync(`${db}-shm`) && !existsSync(`${db}-journal`) && existsSync(db),
    'D1: idle -wal/-shm/-journal are removed before a database swap (quoted path)')
  // A WAL database whose last connection was read-only keeps committed pages in -wal.
  const live = join(dir, 'live.sqlite')
  const { DatabaseSync } = await import('node:sqlite')
  const writer = new DatabaseSync(live)
  writer.exec("PRAGMA journal_mode = WAL; CREATE TABLE t (v TEXT); INSERT INTO t VALUES ('committed')")
  const reader = new DatabaseSync(live, { readOnly: true })
  reader.prepare('SELECT COUNT(*) AS n FROM t').get()
  writer.close(); reader.close()
  const walLeft = existsSync(`${live}-wal`) && statSync(`${live}-wal`).size > 0
  const flushed = spawnSync('sh', ['-c', discardIdleSidecarsCommand(live)], { encoding: 'utf8' })
  const copy = join(dir, 'copy.sqlite')
  writeFileSync(copy, readFileSync(live))
  const copied = new DatabaseSync(copy, { readOnly: true })
  const rows = copied.prepare('SELECT COUNT(*) AS n FROM t').get().n
  copied.close()
  assert(walLeft && flushed.status === 0 && !existsSync(`${live}-wal`) && rows === 1,
    `D1: a leftover non-empty -wal is checkpointed before the copy/swap, so the plain copy has the data (walLeft=${walLeft}, rows=${rows}, ${flushed.stderr.trim()})`)
  writeFileSync(`${db}-journal`, 'pages')
  const busy = spawnSync('sh', ['-c', discardIdleSidecarsCommand(db)], { encoding: 'utf8' })
  assert(busy.status !== 0 && existsSync(`${db}-journal`) && /refusing/.test(busy.stderr), 'D1: a non-empty hot -journal refuses the database swap')
  rmSync(dir, { recursive: true, force: true })
}

const pullRunPushCheck = spawnSync('node', ['--check', pullRunPushPath], { encoding: 'utf8' })
assert(pullRunPushCheck.status === 0, `pull-run-push.mjs passes node --check${pullRunPushCheck.status !== 0 ? ' — ' + pullRunPushCheck.stderr.trim() : ''}`)

// Abort真触发: feeding a user-data-shaped path must exit non-zero BEFORE any
// transfer; a clean path list must exit 0. This is the MF-2 manifest guard.
const abortRun = spawnSync(
  'node',
  [pullRunPushPath, 'check-manifest', 'data/question-bank.sqlite,data/user-data.sqlite'],
  { encoding: 'utf8' },
)
assert(abortRun.status !== 0, `check-manifest exits non-zero when a user-data-shaped path is present (got status ${abortRun.status})`)

const cleanRun = spawnSync(
  'node',
  [pullRunPushPath, 'check-manifest', 'data/question-bank.sqlite'],
  { encoding: 'utf8' },
)
assert(cleanRun.status === 0, `check-manifest exits 0 for a clean path list (got status ${cleanRun.status}${cleanRun.status !== 0 ? ' — ' + cleanRun.stderr.trim() : ''})`)

const ungatedPushRun = spawnSync('node', [pullRunPushPath, 'push'], { encoding: 'utf8' })
assert(
  ungatedPushRun.status !== 0 && ungatedPushRun.stderr.includes('push requires <paperId>'),
  'bare push is rejected before remote resolution; paperId and current owner authorization are mandatory',
)
const unauthorizedPushRun = spawnSync(
  'node',
  [pullRunPushPath, 'push', 'paper-mock-launch-gate'],
  { encoding: 'utf8' },
)
assert(
  unauthorizedPushRun.status !== 0
    && unauthorizedPushRun.stderr.includes('requires exactly one current owner authorization flag'),
  'paperId alone cannot reach remote resolution; exactly one current owner authorization flag is mandatory',
)

// Fake-remote push round-trip: proves (1) user-data.sqlite is never touched,
// (2) the question-bank swap lands via atomic rename (inode changes, no
// leftover *.incoming.* temp file), and (3) EQB_SERVICE_STOP genuinely runs
// BEFORE the swap (it captures the OLD content's sha while it runs) while
// EQB_SERVICE_START runs after.
const va5Dir = mkdtempSync(join(tmpdir(), 'eqb-pull-run-push-verify-'))
let reviewServer = null
try {
  const remoteDir = join(va5Dir, 'fake-remote')
  const localDir = join(va5Dir, 'fake-local')
  const stopLog = join(va5Dir, 'stop-start.log')
  const reviewStatusPath = join(va5Dir, 'review-status.json')
  const reviewOriginPath = join(va5Dir, 'review-origin.txt')
  const reviewGuardPath = join(va5Dir, 'shipping-guard.json')
  const reviewServerPath = join(va5Dir, 'review-server.mjs')
  const paperId = 'paper-mock-launch-gate'

  const remoteDataDir = join(remoteDir, 'data')
  const remoteAssetsDir = join(remoteDir, 'app', 'public', 'paper-assets', 'bundle-remote', 'latest')
  const localDataDir = join(localDir, 'data')
  const localAssetsDir = join(localDir, 'app', 'public', 'paper-assets', 'bundle-local', 'latest')
  const paperDir = join(localDir, 'scripts', 'import-pipeline', 'papers', paperId)
  const evidenceDir = join(paperDir, 'canonical-evidence')
  const signalsDir = join(paperDir, 'signals')
  const paperLatestDir = join(localDir, 'app', 'public', 'paper-assets', paperId, 'latest')
  for (const dir of [
    remoteDataDir,
    remoteAssetsDir,
    localDataDir,
    localAssetsDir,
    evidenceDir,
    signalsDir,
    paperLatestDir,
  ]) {
    execFileSync('mkdir', ['-p', dir], { encoding: 'utf8' })
  }

  const remoteDb = join(remoteDataDir, 'question-bank.sqlite')
  const remoteUserData = join(remoteDataDir, 'user-data.sqlite')
  const localDb = join(localDataDir, 'question-bank.sqlite')

  // Seed: fake-remote question-bank = content A, fake-remote user-data =
  // distinct content, fake-local question-bank = DISTINCT content B.
  const seedRemoteDb = spawnSync('sqlite3', [remoteDb, "CREATE TABLE t(x); INSERT INTO t VALUES('CONTENT-A');"], { encoding: 'utf8' })
  const seedRemoteUserData = spawnSync('sqlite3', [remoteUserData, "CREATE TABLE u(x); INSERT INTO u VALUES('remote-user-data-must-not-move');"], { encoding: 'utf8' })
  const seedLocalDb = spawnSync('sqlite3', [localDb, "CREATE TABLE t(x); INSERT INTO t VALUES('CONTENT-B');"], { encoding: 'utf8' })
  execFileSync('sh', ['-c', `echo remote-asset > ${JSON.stringify(join(remoteAssetsDir, 'remote.json'))}`], { encoding: 'utf8' })
  execFileSync('sh', ['-c', `echo local-asset > ${JSON.stringify(join(localAssetsDir, 'local.json'))}`], { encoding: 'utf8' })
  assert(
    seedRemoteDb.status === 0 && seedRemoteUserData.status === 0 && seedLocalDb.status === 0,
    'VA5 fixture: fake-remote db + fake-remote user-data + fake-local db seeded',
  )

  const sourceDigest = `sha256:${'1'.repeat(64)}`
  const candidateDigest = `sha256:${'2'.repeat(64)}`
  const visibleStructureDigest = `sha256:${'3'.repeat(64)}`
  const analysisDigest = `sha256:${'7'.repeat(64)}`
  const bundleDigest = `sha256:${'4'.repeat(64)}`
  const approvalId = 'approval-launch-gate'
  const revisionId = 'rev-launch-gate'
  const webApproval = {
    schemaVersion: 'web-import-review-approval-v1',
    approvalId,
    paperId,
    revisionId,
    sourceDigest,
    candidateDigest,
    visibleStructureDigest,
    analysisDigest,
    bundleDigest,
  }
  const qaReceipt = {
    schemaVersion: 'web-import-review-qa-accepted-v1',
    approvalId,
    revisionId,
    sourceDigest,
    candidateDigest,
    visibleStructureDigest,
    analysisDigest,
    bundleDigest,
  }
  const localPublication = {
    schemaVersion: 'universal-nck1-local-publication-v1',
    approvalId,
    revisionId,
    sourceDigest,
    candidateDigest,
    visibleStructureDigest,
    analysisDigest,
    bundleDigest,
    assetVersion: 1,
    versionName: 'v1',
    canonicalPublicationDigest: `sha256:${'6'.repeat(64)}`,
  }
  const seedLocalPublication = spawnSync('sqlite3', [localDb, `
    CREATE TABLE paper_asset_versions (
      paper_id TEXT NOT NULL,
      asset_version INTEGER NOT NULL,
      version_name TEXT NOT NULL,
      status TEXT NOT NULL
    );
    INSERT INTO paper_asset_versions (paper_id, asset_version, version_name, status)
    VALUES ('${paperId}', 1, 'v1', 'published');
    CREATE TABLE canonical_paper_publications (
      paper_id TEXT NOT NULL,
      version_name TEXT NOT NULL,
      source_asset_version INTEGER NOT NULL,
      publication_digest TEXT NOT NULL,
      is_current INTEGER NOT NULL
    );
    INSERT INTO canonical_paper_publications
      (paper_id, version_name, source_asset_version, publication_digest, is_current)
    VALUES ('${paperId}', 'v1', 1, '${localPublication.canonicalPublicationDigest}', 1);
  `], { encoding: 'utf8' })
  assert(
    seedLocalPublication.status === 0,
    'VA5 fixture: local DB contains published asset and current Canonical publication',
  )
  const approvedReviewStatus = {
    paperId,
    latestRevisionId: revisionId,
    latest: { id: revisionId, state: 'approved', reviewKind: 'candidate', bundleDigest },
    approval: webApproval,
  }
  writeFileSync(join(paperDir, 'config.json'), JSON.stringify({
    paperId,
    format: 'universal-nck1',
  }))
  writeFileSync(join(signalsDir, 'ai-answer-check.json'), JSON.stringify({ ok: true }))
  writeFileSync(join(signalsDir, 'qa-accepted.json'), JSON.stringify(qaReceipt))
  writeFileSync(
    join(signalsDir, 'locally-published.json'),
    JSON.stringify(localPublication),
  )
  writeFileSync(
    join(paperLatestDir, 'paper-asset.json'),
    JSON.stringify({ paper: { paperId, assetVersion: 1 } }),
  )
  writeFileSync(join(evidenceDir, 'candidate-summary.json'), JSON.stringify({
    paperId,
    sourceDigest,
    candidateDigest,
  }))
  writeFileSync(join(evidenceDir, 'teacher-confirmation-v1.json'), JSON.stringify({
    schemaVersion: 'teacher-confirmation-v1',
    sourceDigest,
    candidateDigest,
    confirmed: true,
  }))
  writeFileSync(join(evidenceDir, 'web-review-approval-v1.json'), JSON.stringify(webApproval))
  writeFileSync(reviewStatusPath, JSON.stringify(approvedReviewStatus))
  writeFileSync(reviewServerPath, `
    import { createServer } from 'node:http'
    import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
    const [statusPath, originPath, guardPath] = process.argv.slice(2)
    const send = (response, status, body) => {
      response.writeHead(status, { 'content-type': 'application/json' })
      response.end(JSON.stringify(body))
    }
    const server = createServer(async (request, response) => {
      const status = JSON.parse(readFileSync(statusPath, 'utf8'))
      const guardRequest = request.url.includes('/shipping-guards')
      const expectedAuthorization = guardRequest
        ? 'Bearer test-ship-token'
        : 'Bearer test-agent-token'
      if (request.headers.authorization !== expectedAuthorization) {
        send(response, 401, { error: 'wrong_review_credential' })
        return
      }
      if (request.method === 'POST' && request.url.endsWith('/shipping-guards')) {
        let raw = ''
        for await (const chunk of request) raw += chunk
        const expected = JSON.parse(raw)
        const approval = status.approval
        const keys = ['approvalId', 'revisionId', 'sourceDigest', 'candidateDigest', 'visibleStructureDigest', 'analysisDigest', 'bundleDigest']
        if (
          existsSync(guardPath)
          || status.latest?.state !== 'approved'
          || !approval
          || keys.some((key) => approval[key] !== expected[key])
        ) {
          send(response, 409, {
            code: 'IMPORT_REVIEW_SHIPPING_GUARD_STALE',
            error: 'Review status changed before shipping guard acquisition',
          })
          return
        }
        const guard = {
          id: 'ship-guard-launch-test',
          paperId: status.paperId,
          revisionId: approval.revisionId,
          approvalId: approval.approvalId,
        }
        writeFileSync(guardPath, JSON.stringify(guard))
        send(response, 201, { guard })
        return
      }
      if (request.method === 'DELETE' && request.url.includes('/shipping-guards/')) {
        const released = existsSync(guardPath)
        if (released) rmSync(guardPath)
        send(response, 200, { released })
        return
      }
      send(response, 200, status)
    })
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address()
      writeFileSync(originPath, \`http://127.0.0.1:\${port}\`)
    })
  `)
  reviewServer = spawn('node', [
    reviewServerPath,
    reviewStatusPath,
    reviewOriginPath,
    reviewGuardPath,
  ], {
    stdio: 'ignore',
  })
  const sleeper = new Int32Array(new SharedArrayBuffer(4))
  for (let attempt = 0; attempt < 100 && !existsSync(reviewOriginPath); attempt += 1) {
    Atomics.wait(sleeper, 0, 0, 20)
  }
  const reviewOrigin = existsSync(reviewOriginPath)
    ? readFileSync(reviewOriginPath, 'utf8').trim()
    : ''
  assert(Boolean(reviewOrigin), 'VA5 fixture: isolated Review status server started')

  function sha256Of(path) {
    return createHash('sha256').update(readFileSync(path)).digest('hex')
  }

  const recordedUserDataSnapshot = { size: statSync(remoteUserData).size, mtimeMs: statSync(remoteUserData).mtimeMs, sha256: sha256Of(remoteUserData) }
  const recordedQuestionBank = { ino: statSync(remoteDb).ino, sha256A: sha256Of(remoteDb) }
  const contentBSha = sha256Of(localDb)

  // EQB_SERVICE_STOP captures the CURRENT sha of the remote db at the moment
  // it runs (proves stop happens while the db is still OLD content, i.e.
  // BEFORE the swap) and appends a STOP marker; EQB_SERVICE_START appends a
  // START marker.
  const stopCmd = `sh -c "test -f ${JSON.stringify(reviewGuardPath)} || exit 97; echo GUARD >> ${JSON.stringify(stopLog)}; shasum -a 256 ${JSON.stringify(remoteDb)} >> ${JSON.stringify(stopLog)}; echo STOP >> ${JSON.stringify(stopLog)}"`
  const startCmd = `sh -c "echo START >> ${JSON.stringify(stopLog)}"`

  const retiredPushRun = spawnSync(
    'node',
    [pullRunPushPath, 'push', paperId, '--owner-said-ship'],
    {
      encoding: 'utf8',
      env: {
        ...process.env,
        EQB_REMOTE: `local:${remoteDir}`,
        EQB_LOCAL_REPO: localDir,
        EQB_SERVICE_STOP: stopCmd,
        EQB_SERVICE_START: startCmd,
        QUESTION_BANK_IMPORT_OPS_ORIGIN: reviewOrigin,
        QUESTION_BANK_IMPORT_OPS_AGENT_TOKEN: 'test-agent-token',
        QUESTION_BANK_IMPORT_OPS_SHIP_TOKEN: 'test-ship-token',
      },
    },
  )
  assert(
    retiredPushRun.status !== 0
      && retiredPushRun.stderr.includes('whole-DB push is retired for Review-backed paper'),
    'VA5.0a: Review-backed Candidate whole-DB push refuses and points to single-paper promotion',
  )
  assert(
    sha256Of(remoteDb) === recordedQuestionBank.sha256A
      && statSync(remoteDb).ino === recordedQuestionBank.ino
      && !existsSync(reviewGuardPath)
      && !existsSync(stopLog),
    'VA5.0b: Review-backed refusal happens before guard, STOP, backup, transfer, or swap',
  )

  // Keep the historical swap recipe covered through an explicit legacy
  // compatibility seam. Current Review API Candidates always identify their
  // review kind and therefore never reach this path.
  writeFileSync(reviewStatusPath, JSON.stringify({
    ...approvedReviewStatus,
    latest: { ...approvedReviewStatus.latest, reviewKind: 'legacy' },
  }))

  const pushRun = spawnSync(
    'node',
    [pullRunPushPath, 'push', paperId, '--owner-said-ship'],
    {
      encoding: 'utf8',
      env: {
        ...process.env,
        EQB_REMOTE: `local:${remoteDir}`,
        EQB_LOCAL_REPO: localDir,
        EQB_SERVICE_STOP: stopCmd,
        EQB_SERVICE_START: startCmd,
        QUESTION_BANK_IMPORT_OPS_ORIGIN: reviewOrigin,
        QUESTION_BANK_IMPORT_OPS_AGENT_TOKEN: 'test-agent-token',
        QUESTION_BANK_IMPORT_OPS_SHIP_TOKEN: 'test-ship-token',
      },
    },
  )
  assert(pushRun.status === 0, `legacy push exits 0 against the fake-remote fixture${pushRun.status !== 0 ? ' — stderr: ' + (pushRun.stderr || '').trim() + ' / stdout: ' + (pushRun.stdout || '').trim() : ''}`)

  // (1) fake-remote user-data.sqlite identical (size + mtime + sha256).
  const afterUserDataStat = statSync(remoteUserData)
  const afterUserDataSha = sha256Of(remoteUserData)
  assert(
    afterUserDataStat.size === recordedUserDataSnapshot.size &&
      afterUserDataStat.mtimeMs === recordedUserDataSnapshot.mtimeMs &&
      afterUserDataSha === recordedUserDataSnapshot.sha256,
    'VA5.1: fake-remote user-data.sqlite is byte-for-byte + mtime unchanged (Slice 4 never touches user-data)',
  )

  // (2) fake-remote question-bank.sqlite now has content B's sha (swap landed).
  const afterQuestionBankSha = sha256Of(remoteDb)
  assert(afterQuestionBankSha === contentBSha, 'VA5.2: fake-remote question-bank.sqlite now matches local content B (swap landed)')

  // (3) inode changed (proves rename-replace, not an in-place write).
  const afterQuestionBankIno = statSync(remoteDb).ino
  assert(afterQuestionBankIno !== recordedQuestionBank.ino, `VA5.3: fake-remote question-bank.sqlite inode changed (before ${recordedQuestionBank.ino}, after ${afterQuestionBankIno}) — proves atomic rename, not in-place write`)

  // (4) no leftover *.incoming.* temp file in <rem>/data/.
  const leftoverIncoming = readdirSync(remoteDataDir).filter((f) => f.includes('.incoming.'))
  assert(leftoverIncoming.length === 0, `VA5.4: no leftover *.incoming.* temp file in fake-remote data/ (found: ${leftoverIncoming.join(', ') || 'none'})`)

  // (5) STOP log recorded content A's sha (stop ran before the swap) and a
  // START marker is present.
  const logContents = existsSync(stopLog) ? readFileSync(stopLog, 'utf8') : ''
  const stopSawContentA = logContents.includes(recordedQuestionBank.sha256A)
  const hasGuardMarker = /^GUARD$/m.test(logContents)
  const hasStopMarker = /^STOP$/m.test(logContents)
  const hasStartMarker = /^START$/m.test(logContents)
  assert(
    hasGuardMarker && stopSawContentA && hasStopMarker && hasStartMarker,
    `VA5.5: Review shipping guard existed before STOP, STOP saw content A (${recordedQuestionBank.sha256A.slice(0, 12)}…), and START followed (log: ${JSON.stringify(logContents.trim())})`,
  )
  assert(
    !existsSync(reviewGuardPath)
      && pushRun.stdout.includes('acquired Review shipping guard')
      && pushRun.stdout.includes('released Review shipping guard'),
    'VA5.6: actual push holds the Review shipping guard across all remote mutations and releases it after START',
  )

  // A revision finalized after an earlier checklist must invalidate the local
  // receipt inside the actual push process, before STOP or any remote write.
  writeFileSync(reviewStatusPath, JSON.stringify({
    paperId,
    latestRevisionId: 'rev-launch-gate-newer',
    latest: {
      id: 'rev-launch-gate-newer',
      state: 'awaiting_review',
      bundleDigest: `sha256:${'5'.repeat(64)}`,
    },
    approval: null,
  }))
  const beforeBlockedPush = {
    dbSha: sha256Of(remoteDb),
    dbIno: statSync(remoteDb).ino,
    dataFiles: readdirSync(remoteDataDir).sort().join('\n'),
    stopLog: readFileSync(stopLog, 'utf8'),
  }
  const blockedPushRun = spawnSync(
    'node',
    [pullRunPushPath, 'push', paperId, '--owner-said-ship'],
    {
      encoding: 'utf8',
      env: {
        ...process.env,
        EQB_REMOTE: `local:${remoteDir}`,
        EQB_LOCAL_REPO: localDir,
        EQB_SERVICE_STOP: stopCmd,
        EQB_SERVICE_START: startCmd,
        QUESTION_BANK_IMPORT_OPS_ORIGIN: reviewOrigin,
        QUESTION_BANK_IMPORT_OPS_AGENT_TOKEN: 'test-agent-token',
        QUESTION_BANK_IMPORT_OPS_SHIP_TOKEN: 'test-ship-token',
      },
    },
  )
  assert(
    blockedPushRun.status !== 0 && blockedPushRun.stderr.includes('网页审核收据不再是'),
    'VA5.7: a newer Review revision makes the actual push entrypoint fail closed',
  )
  assert(
    sha256Of(remoteDb) === beforeBlockedPush.dbSha
      && statSync(remoteDb).ino === beforeBlockedPush.dbIno
      && readdirSync(remoteDataDir).sort().join('\n') === beforeBlockedPush.dataFiles
      && readFileSync(stopLog, 'utf8') === beforeBlockedPush.stopLog,
    'VA5.8: stale Review approval is rejected before guard acquisition, STOP, backup, transfer, or swap',
  )
} finally {
  if (reviewServer) reviewServer.kill()
  rmSync(va5Dir, { recursive: true, force: true })
}

// ── Slice 4: pull round-trip (MF-A — the push test alone left pull unproven) ──
// The plan's Slice-4 验收 called for a pull→push round-trip; the initial VA5
// drove only push, leaving pull's own swap surface (remote .backup, local
// temp→data/ mv, snapshot cleanup, user-data avoidance) with zero assertion.
// Fake-remote pull proving: (1) remote user-data untouched, (2) remote
// question-bank content lands locally, (3) old local db backed up before the
// swap, (4) atomic same-dir rename (inode changes, no leftover *.incoming.*),
// (5) the remote .backup snapshot temp is cleaned up.
const va5PullDir = mkdtempSync(join(tmpdir(), 'eqb-pull-verify-'))
try {
  const remoteDir = join(va5PullDir, 'fake-remote')
  const localDir = join(va5PullDir, 'fake-local')
  const remoteDataDir = join(remoteDir, 'data')
  const remoteAssetsDir = join(remoteDir, 'app', 'public', 'paper-assets', 'bundle-remote', 'latest')
  const localDataDir = join(localDir, 'data')
  const localAssetsDir = join(localDir, 'app', 'public', 'paper-assets', 'bundle-local', 'latest')
  for (const dir of [remoteDataDir, remoteAssetsDir, localDataDir, localAssetsDir]) {
    execFileSync('mkdir', ['-p', dir], { encoding: 'utf8' })
  }

  const remoteDb = join(remoteDataDir, 'question-bank.sqlite')
  const remoteUserData = join(remoteDataDir, 'user-data.sqlite')
  const localDb = join(localDataDir, 'question-bank.sqlite')

  // Seed: fake-remote question-bank = content R, fake-remote user-data =
  // distinct, fake-local question-bank = OLD content L (replaced + backed up).
  const seedRemoteDb = spawnSync('sqlite3', [remoteDb, "CREATE TABLE t(x); INSERT INTO t VALUES('CONTENT-R');"], { encoding: 'utf8' })
  const seedRemoteUserData = spawnSync('sqlite3', [remoteUserData, "CREATE TABLE u(x); INSERT INTO u VALUES('remote-user-data-must-not-move');"], { encoding: 'utf8' })
  const seedLocalDb = spawnSync('sqlite3', [localDb, "CREATE TABLE t(x); INSERT INTO t VALUES('CONTENT-L');"], { encoding: 'utf8' })
  execFileSync('sh', ['-c', `echo remote-asset > ${JSON.stringify(join(remoteAssetsDir, 'remote.json'))}`], { encoding: 'utf8' })
  assert(
    seedRemoteDb.status === 0 && seedRemoteUserData.status === 0 && seedLocalDb.status === 0,
    'VA5-pull fixture: fake-remote db + fake-remote user-data + fake-local db seeded',
  )

  const sha256OfPull = (p) => createHash('sha256').update(readFileSync(p)).digest('hex')
  const recordedRemoteUserData = { size: statSync(remoteUserData).size, mtimeMs: statSync(remoteUserData).mtimeMs, sha256: sha256OfPull(remoteUserData) }
  const contentLSha = sha256OfPull(localDb)
  const localDbInoBefore = statSync(localDb).ino

  const pullRun = spawnSync(
    'node',
    [pullRunPushPath, 'pull'],
    { encoding: 'utf8', env: { ...process.env, EQB_REMOTE: `local:${remoteDir}`, EQB_LOCAL_REPO: localDir } },
  )
  assert(pullRun.status === 0, `pull exits 0 against the fake-remote fixture${pullRun.status !== 0 ? ' — stderr: ' + (pullRun.stderr || '').trim() + ' / stdout: ' + (pullRun.stdout || '').trim() : ''}`)

  // (1) remote user-data untouched (size + mtime + sha256).
  const afterRemoteUserData = statSync(remoteUserData)
  assert(
    afterRemoteUserData.size === recordedRemoteUserData.size &&
      afterRemoteUserData.mtimeMs === recordedRemoteUserData.mtimeMs &&
      sha256OfPull(remoteUserData) === recordedRemoteUserData.sha256,
    'VA5-pull.1: remote user-data.sqlite byte-for-byte + mtime unchanged (pull never touches user-data)',
  )

  // (2) local db now carries remote content R (pull landed). Compare the
  // LOGICAL content, not raw bytes: pull lands a sqlite `.backup` snapshot,
  // which is data-identical but not necessarily byte-identical to the source
  // (freelist/page layout can differ) — a raw sha compare would false-fail.
  const localVal = spawnSync('sqlite3', [localDb, 'SELECT x FROM t'], { encoding: 'utf8' }).stdout.trim()
  assert(localVal === 'CONTENT-R', `VA5-pull.2: local question-bank.sqlite now carries remote content R (pull landed; got "${localVal}")`)

  // (3) the old local db (content L) was backed up before the swap.
  const localBaks = readdirSync(localDataDir).filter((f) => /^question-bank\.sqlite\.bak\./.test(f))
  const bakHasContentL = localBaks.some((f) => sha256OfPull(join(localDataDir, f)) === contentLSha)
  assert(bakHasContentL, `VA5-pull.3: old local db backed up before swap (a *.bak.* with content L's sha; found: ${localBaks.join(', ') || 'none'})`)

  // (4) atomic same-dir rename (inode changed) + no leftover *.incoming.* temp.
  const localDbInoAfter = statSync(localDb).ino
  assert(localDbInoAfter !== localDbInoBefore, `VA5-pull.4a: local db inode changed (before ${localDbInoBefore}, after ${localDbInoAfter}) — same-dir rename swap`)
  const leftoverPullIncoming = readdirSync(localDataDir).filter((f) => f.includes('.incoming.'))
  assert(leftoverPullIncoming.length === 0, `VA5-pull.4b: no leftover *.incoming.* in local data/ (found: ${leftoverPullIncoming.join(', ') || 'none'})`)

  // (5) remote .backup snapshot temp cleaned up.
  const leftoverSnapshots = readdirSync(remoteDataDir).filter((f) => f.includes('.snapshot.'))
  assert(leftoverSnapshots.length === 0, `VA5-pull.5: remote .backup snapshot temp cleaned up (found: ${leftoverSnapshots.join(', ') || 'none'})`)
} finally {
  rmSync(va5PullDir, { recursive: true, force: true })
}

summary()
