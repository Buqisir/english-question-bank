#!/usr/bin/env node
// Verification: preflight Verify (BUB-676, scripts/lib/shipMainPreflight.mjs, ship-main --preflight,
// scripts/ci-reuse-preflight.mjs). Two things must never happen: main takes a commit whose preflight
// was not completely green, and main's Verify skips its work for any other commit than the one that passed.
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DEPENDENCY_TREES, expectedStamp, writeStamp } from './lib/dependencyStamp.mjs'
import {
  otherVerifyRunning, preflightBranch, readPreflight, REUSE_HOURS, reusablePreflight, waitForPreflight,
} from './lib/shipMainPreflight.mjs'
import { REGISTRATION_CHECKS } from './lib/registrationChecks.mjs'
import { VERIFY_REQUIRED_JOBS } from './lib/verifyWorkflowJobs.mjs'

const rootDir = path.resolve(import.meta.dirname, '..')
let passed = 0
const check = async (name, fn) => {
  await fn()
  passed += 1
  console.log(`PASS ${name}`)
}
const sha = 'a'.repeat(40)
const branch = preflightBranch(sha)
const finished = '2026-12-24T06:00:00Z'
const allGreen = VERIFY_REQUIRED_JOBS.map((name) => ({ name, conclusion: 'success', completed_at: finished }))
const greenRun = {
  id: 7, run_attempt: 2, head_sha: sha, head_branch: branch, event: 'push', status: 'completed', conclusion: 'success',
  html_url: 'https://github.com/o/r/actions/runs/7', updated_at: finished,
}
const fakeGh = (run, jobs = allGreen) => (endpoint) => {
  if (endpoint.startsWith('actions/workflows/verify.yml/runs?')) return run === null ? null : { workflow_runs: run ? [run] : [] }
  if (endpoint === `actions/runs/${run.id}/attempts/${run.run_attempt}/jobs?per_page=100`) return jobs && { jobs }
  throw new Error(`unexpected ${endpoint}`)
}
const state = (run, jobs) => readPreflight(sha, { ghJson: fakeGh(run, jobs) }).state

await check('green needs this commit, its preflight branch, a push and all 20 jobs of the latest attempt', () => {
  assert.equal(state(greenRun), 'green')
  assert.equal(state(undefined), 'missing')
  assert.equal(state(null), 'unknown')
  assert.equal(state({ ...greenRun, status: 'in_progress', conclusion: null }), 'running')
  assert.equal(state(greenRun, null), 'unknown', 'unreadable jobs')
  for (const wrong of [{ head_sha: 'b'.repeat(40) }, { head_branch: 'main' }, { event: 'pull_request' }]) {
    assert.deepEqual(readPreflight(sha, { ghJson: fakeGh({ ...greenRun, ...wrong }) }), { state: 'unknown', failedJobs: [] }, `no run id to cancel: ${JSON.stringify(wrong)}`)
  }
  assert.equal(state({ ...greenRun, conclusion: 'cancelled' }), 'red')
  assert.equal(state(greenRun, allGreen.slice(1)), 'red', 'a missing job')
  assert.equal(state(greenRun, [...allGreen.slice(1), allGreen[1]]), 'red', 'a job counted twice')
  for (const conclusion of ['failure', 'skipped', 'cancelled', null]) {
    const jobs = [{ ...allGreen[0], conclusion }, ...allGreen.slice(1)]
    assert.deepEqual(readPreflight(sha, { ghJson: fakeGh(greenRun, jobs) }).failedJobs, [allGreen[0].name], String(conclusion))
    assert.equal(state(greenRun, jobs), 'red', String(conclusion))
  }
})
await check(`main reuses only a green preflight at most ${REUSE_HOURS} hours old`, () => {
  const reuse = (hours, run, jobs) => reusablePreflight(sha, { ghJson: fakeGh(run, jobs), now: Date.parse(finished) + hours * 3_600_000 })
  assert.deepEqual(reuse(1, greenRun), { hit: true, url: greenRun.html_url })
  assert.equal(reuse(REUSE_HOURS + 1, greenRun).hit, false)
  const later = new Date(Date.parse(finished) + REUSE_HOURS * 3_600_000).toISOString()
  const rerun = [allGreen[0], ...allGreen.slice(1).map((job) => ({ ...job, completed_at: later }))]
  assert.equal(reuse(REUSE_HOURS + 1, { ...greenRun, updated_at: later }, rerun).hit, false, 're-running one job does not refresh the others')
  assert.equal(reuse(1, greenRun, [{ ...allGreen[0], completed_at: undefined }, ...allGreen.slice(1)]).hit, false, 'unknown age')
  assert.equal(reuse(1, undefined).hit, false)
  assert.equal(reuse(1, null).hit, false)
  assert.equal(reuse(1, greenRun, allGreen.slice(1)).hit, false)
})
await check('one full Verify at a time: any other run holds the machines, the own preflight does not', () => {
  const list = (runs) => (endpoint) => ({ workflow_runs: endpoint.includes('status=in_progress') ? runs : [] })
  const own = { head_sha: sha, head_branch: branch }
  assert.equal(otherVerifyRunning(sha, { ghJson: list([own]) }), false)
  assert.match(otherVerifyRunning(sha, { ghJson: list([own, { head_sha: sha, head_branch: 'main' }]) }), /^main a{9} /u)
  assert.match(otherVerifyRunning(sha, { ghJson: list([{ head_sha: 'b'.repeat(40), head_branch: 'preflight/bbb' }]) }), /^preflight\/bbb /u)
  assert.match(otherVerifyRunning(sha, { ghJson: () => null }), /查不到/u)
})
await check('waiting never turns silence into a pass', async () => {
  const wait = (results, options = {}) => {
    let clock = 0
    return waitForPreflight(sha, {
      read: () => ({ failedJobs: [], state: results.length > 1 ? results.shift() : results[0] }),
      sleep: async () => { clock += 60_000 }, now: () => clock, ...options,
    })
  }
  assert.equal((await wait(['missing', 'running', 'unknown', 'running', 'green'])).state, 'green')
  assert.equal((await wait(['running', 'red'])).state, 'red')
  assert.equal((await wait(['missing'])).state, 'missing')
  assert.equal((await wait(['running'])).state, 'timeout')
  assert.equal((await wait(['unknown'])).state, 'timeout')
  assert.equal((await wait(['running'], { aborted: () => true })).state, 'aborted')
  assert.equal((await wait(['running'], { moved: () => true })).state, 'moved')
  assert.equal((await wait(['green'], { moved: () => true })).state, 'green')
})
await check('a running preflight names its stuck machine', () => {
  const jobs = [{ name: 'verify-4', status: 'in_progress', steps: [{ name: 'Run actions/checkout@v4', status: 'in_progress', started_at: finished }] }]
  const running = { ...greenRun, status: 'in_progress', conclusion: null }
  const read = (jobList) => readPreflight(sha, { ghJson: fakeGh(running, jobList), now: Date.parse(finished) + 20 * 60_000 })
  assert.match(read(jobs).stuck, /verify-4 停在「Run actions\/checkout@v4」20 分钟/u)
  assert.deepEqual([read(null).state, read(null).stuck], ['running', ''], 'unreadable jobs')
})
await check('a stuck machine is reported once while waiting, not at every poll', async () => {
  let clock = 0
  const lines = []
  const reads = ['', '', '；卡住 10 分钟', '；卡住 11 分钟'].map((stuck) => ({ state: 'running', failedJobs: [], stuck }))
  await waitForPreflight(sha, {
    read: () => reads.shift() ?? { state: 'red', failedJobs: [] }, sleep: async () => { clock += 60_000 }, now: () => clock, log: (line) => lines.push(line),
  })
  assert.deepEqual(lines, ['running', 'running；卡住 10 分钟'])
})
await check('a preflight run cannot deploy, and main still starts its own Verify', () => {
  const read = (file) => readFileSync(path.join(rootDir, '.github/workflows', file), 'utf8')
  const deploy = read('deploy.yml')
  assert.match(deploy, /^ {2}workflow_run:\n {4}workflows: \[Verify\]\n {4}types: \[completed\]\n {4}branches: \[main\]$/mu)
  assert.match(deploy, /github\.ref == 'refs\/heads\/main'/u)
  assert.match(read('verify.yml'), /^ {2}push:\n {4}branches: \[main, 'preflight\/\*\*'\]$/mu)
})
await check('every check run before a preflight is in the verify-ci registry and starts no browser', () => {
  const { scripts } = JSON.parse(execFileSync(process.execPath, ['scripts/verify-ci.mjs', '--list-json'], { cwd: rootDir, encoding: 'utf8', maxBuffer: 1 << 26 }))
  assert.deepEqual(Object.keys(REGISTRATION_CHECKS).filter((script) => !scripts.includes(script)), [], 'one that is renamed or dropped would be skipped without a word')
  assert.deepEqual(Object.keys(REGISTRATION_CHECKS).filter((script) => /chromium\.launch|withChromiumPage\(/u.test(readFileSync(path.join(rootDir, script), 'utf8'))), [])
})

const root = mkdtempSync(path.join(tmpdir(), 'eqb-ship-preflight-'))
try {
  const env = {
    ...process.env, EQB_CLOUD_RUN: '1', EQB_SHIP_POLL_MS: '20', EQB_SHIP_PREFLIGHT_LIMIT_MS: '3000', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com',
    PATH: `${path.join(root, 'bin')}${path.delimiter}${process.env.PATH}`,
  }
  // A stand-in GitHub: a run exists for every preflight/ branch in the bare repository, main is always green.
  mkdirSync(path.join(root, 'bin'))
  writeFileSync(path.join(root, 'bin/gh'), `#!${process.execPath}
const { execFileSync } = require('node:child_process')
const { existsSync, readFileSync, writeFileSync, appendFileSync, renameSync } = require('node:fs')
const plan = JSON.parse(readFileSync(${JSON.stringify(path.join(root, 'plan.json'))}, 'utf8'))
const endpoint = process.argv.find((arg) => arg.startsWith('repos/o/r/')).replace('repos/o/r/', '')
appendFileSync(plan.remote + '/calls', process.argv.slice(3).join(' ').replace('repos/o/r/', '') + '\\n')
if (existsSync(plan.remote + '/HEAD.away')) renameSync(plan.remote + '/HEAD.away', plan.remote + '/HEAD')
const moveMain = () => execFileSync('git', ['--git-dir', plan.remote, 'update-ref', 'refs/heads/main', plan.moveMain])
const seen = plan.remote + '/seen'
const jobs = ${JSON.stringify(VERIFY_REQUIRED_JOBS)}
const reply = (value) => { process.stdout.write(typeof value === 'string' ? value : JSON.stringify(value)); process.exit(0) }
const query = new URLSearchParams(endpoint.split('?')[1])
const green = { status: 'completed', conclusion: 'success', updated_at: new Date().toISOString() }
if (endpoint.startsWith('actions/workflows/deploy.yml')) reply({ workflow_runs: [{ status: 'completed' }] })
if (query.get('status')) {
  const busy = existsSync(plan.remote + '/busy') ? Number(readFileSync(plan.remote + '/busy', 'utf8')) : plan.busy
  if (busy > 0 && query.get('status') === 'in_progress') {
    writeFileSync(plan.remote + '/busy', String(busy - 1))
    if (plan.moveMain) moveMain()
    reply({ workflow_runs: [{ head_sha: 'f'.repeat(40), head_branch: 'main' }] })
  }
  reply({ workflow_runs: [] })
}
if (endpoint.startsWith('actions/workflows/verify.yml')) {
  const branch = query.get('branch'), sha = query.get('head_sha')
  if (!branch) process.exit(1) // one commit can have a preflight run and a main run: every reader must say which
  if (branch === 'main') reply(process.argv.includes('--jq') ? 'completed\\tsuccess\\turl' : { workflow_runs: [green] })
  let at = ''
  try { at = execFileSync('git', ['--git-dir', plan.remote, 'rev-parse', '--verify', '-q', 'refs/heads/' + branch], { encoding: 'utf8' }).trim() } catch {}
  if (at !== sha) reply({ workflow_runs: [] })
  const first = !existsSync(seen + sha) || plan.stuck === true || plan.stuck === sha
  writeFileSync(seen + sha, '')
  if (plan.stuck === sha) moveMain()
  if (plan.landsWhileRunning && first) moveMain()
  if (plan.offline && first) renameSync(plan.remote + '/HEAD', plan.remote + '/HEAD.away') // git cannot reach it until the next call here
  reply({ workflow_runs: [{ ...green, ...(first ? { status: 'in_progress', conclusion: null } : { conclusion: plan.red ? 'failure' : 'success' }),
    id: 5, run_attempt: 1, head_sha: sha, head_branch: branch, event: 'push', html_url: 'https://runs/' + sha }] })
}
if (endpoint.endsWith('/cancel')) reply({})
if (endpoint.includes('/logs')) reply('x {"event":"settled","index":1,"script":"scripts/verify-broken.mjs","status":1,"elapsedMs":1}\\n===== verify summary =====\\n')
if (endpoint.includes('/jobs')) reply({ total_count: jobs.length, jobs: jobs.map((name, id) => ({ id, name, steps: [], completed_at: green.updated_at, conclusion: plan.red && ['verify', 'verify-3'].includes(name) ? 'failure' : 'success' })) })
process.exit(1)
`, { mode: 0o755 })
  // mainMoves: 'waiting' = someone else's commit lands while waiting for machines, 'running' = while the
  // preflight runs, 'stack' and 'stack-running' = the commit below this one lands at those two moments.
  // registration: what the one registration check prints, on main and in the candidate; it fails when that is not empty.
  const registrationCheck = 'scripts/verify-architecture-housekeeping.mjs'
  const scenario = (name, { stack = 1, args = ['--preflight', '--push'], mainMoves = null, registration = null, ...plan } = {}) => {
    const work = path.join(root, name, 'work')
    const remote = path.join(root, name, 'o/r.git')
    const git = (...parts) => execFileSync('git', parts, { cwd: work, env, encoding: 'utf8' }).trim()
    mkdirSync(path.join(work, 'scripts'), { recursive: true })
    for (const file of ['ship-main.mjs', 'cloud-run.py', 'lib']) cpSync(path.join(rootDir, 'scripts', file), path.join(work, 'scripts', file), { recursive: true })
    writeFileSync(path.join(work, 'scripts/verify-ci.mjs'), "console.log(JSON.stringify({ scripts: ['scripts/verify-broken.mjs', 'scripts/verify-architecture-housekeeping.mjs'], splitChecks: {} }))\n")
    const registrationSource = (missing) => `const missing = ${JSON.stringify(missing)}\nif (missing) { console.log('FAIL every check is registered\\n  ' + missing); process.exit(1) }\n`
    writeFileSync(path.join(work, registrationCheck), registrationSource(registration?.main ?? ''))
    writeFileSync(path.join(work, 'scripts/verify-broken.mjs'), "throw new Error('--preflight must not run checks on this machine')\n")
    cpSync(path.join(rootDir, '.github/workflows/verify.yml'), path.join(work, '.github/workflows/verify.yml'))
    writeFileSync(path.join(work, '.nvmrc'), `${process.versions.node.split('.')[0]}\n`)
    writeFileSync(path.join(work, '.gitignore'), 'node_modules\n')
    for (const tree of DEPENDENCY_TREES) for (const input of tree.inputs) {
      mkdirSync(path.dirname(path.join(work, input)), { recursive: true })
      writeFileSync(path.join(work, input), input.endsWith('package.json') ? '{}' : input)
    }
    mkdirSync(path.join(work, 'ops-mcp'), { recursive: true })
    writeFileSync(path.join(work, 'ops-mcp/package.json'), '{}')
    for (const marker of ['server/node_modules/.package-lock.json', 'app/node_modules/.modules.yaml', 'ops-mcp/node_modules/.package-lock.json']) {
      mkdirSync(path.dirname(path.join(work, marker)), { recursive: true })
      writeFileSync(path.join(work, marker), 'one')
    }
    for (const tree of DEPENDENCY_TREES) writeStamp(work, tree, expectedStamp(work, tree))
    execFileSync('git', ['init', '-q', '--bare', remote], { env })
    git('init', '-q', '-b', 'main')
    git('add', '-A')
    git('commit', '-qm', 'base')
    git('remote', 'add', 'origin', remote)
    git('push', '-q', 'origin', 'main')
    const commit = (file) => { writeFileSync(path.join(work, file), file); git('add', file); git('commit', '-qm', file); return git('rev-parse', 'HEAD') }
    let moveMain
    if (['waiting', 'running'].includes(mainMoves)) {
      moveMain = commit('someone-else.md')
      git('push', '-q', 'origin', 'HEAD:refs/heads/spare')
      git('reset', '-q', '--hard', 'HEAD~1')
    }
    git('checkout', '-qb', 'topic')
    if (registration && registration.candidate !== registration.main) {
      writeFileSync(path.join(work, registrationCheck), registrationSource(registration.candidate))
      git('commit', '-qam', 'candidate registration')
    }
    const heads = Array.from({ length: stack }, (_, n) => commit(`note-${n}.md`))
    if (mainMoves?.startsWith('stack')) moveMain = heads[0]
    if (mainMoves === 'stack-running') plan.landsWhileRunning = true
    if (mainMoves === 'running') plan.stuck = heads.at(-1)
    writeFileSync(path.join(root, 'plan.json'), JSON.stringify({ busy: 0, ...plan, remote, moveMain }))
    const run = (...extra) => {
      const { status, stdout, stderr } = spawnSync(process.execPath, ['scripts/ship-main.mjs', ...(extra.length ? extra : args)], { cwd: work, env, encoding: 'utf8', timeout: 60_000 })
      return { status, output: stdout + stderr }
    }
    const refs = () => Object.fromEntries(execFileSync('git', ['--git-dir', remote, 'for-each-ref', '--format=%(refname:short) %(objectname)', 'refs/heads'], { env, encoding: 'utf8' })
      .trim().split('\n').map((line) => line.split(' ')))
    const calls = () => readFileSync(path.join(remote, 'calls'), 'utf8').split('\n')
    return { run, refs, heads, git, remote, moveMain, calls }
  }
  await check('ship-main waits for free machines, preflights, then main gets the very same commit', () => {
    const { run, refs, heads } = scenario('green', { busy: 2 })
    const { status, output } = run()
    assert.equal(status, 0, output)
    assert.match(output, /排队：main f{9} 的 Verify[\s\S]*已推到 preflight\/[\s\S]*预检全绿/u)
    assert.deepEqual(refs(), { main: heads[0], [preflightBranch(heads[0])]: heads[0] }, 'main is the preflighted commit')
  })
  await check('a missing registration stops here: no preflight branch, and the line to add is printed', () => {
    const { run, refs, git } = scenario('unregistered', { registration: { main: '', candidate: 'scripts/README.md is missing verify-new.mjs' } })
    const before = git('rev-parse', 'origin/main')
    const { status, output } = run()
    assert.equal(status, 1, output)
    assert.match(output, /scripts\/README\.md is missing verify-new\.mjs[\s\S]*SHIP BLOCKED: 1 项漏登记[\s\S]*没有开 GitHub 预检[\s\S]*manualChecks\.json/u)
    assert.deepEqual(refs(), { main: before }, 'GitHub was not asked for a run')
  })
  await check('a registration check that fails the same way on main does not stop the preflight, another line does', () => {
    const same = scenario('same-on-main', { registration: { main: 'old gap', candidate: 'old gap' } })
    const passes = same.run()
    assert.equal(passes.status, 0, passes.output)
    assert.match(passes.output, /origin\/main 上同样失败/u)
    assert.equal(same.refs().main, same.heads[0])
    const other = scenario('other-gap', { registration: { main: 'old gap', candidate: 'new gap' } })
    const stops = other.run()
    assert.equal(stops.status, 1, stops.output)
    assert.match(stops.output, /new gap[\s\S]*SHIP BLOCKED: 1 项漏登记/u)
  })
  await check('a red preflight stops the push and names the red check', () => {
    const { run, refs, heads, git } = scenario('red', { red: true })
    const before = git('rev-parse', 'origin/main')
    const { status, output } = run()
    assert.equal(status, 1, output)
    assert.match(output, /SHIP BLOCKED: 预检 Verify 没过[\s\S]*scripts\/verify-broken\.mjs[\s\S]*actions\/runs\/5\/rerun-failed-jobs/u)
    assert.deepEqual(refs(), { main: before, [preflightBranch(heads[0])]: heads[0] })
  })
  await check('without --push main stays put, and a later push reuses that preflight', () => {
    const { run, refs, heads, git } = scenario('later', { args: ['--preflight'] })
    const before = git('rev-parse', 'origin/main')
    const first = run()
    assert.equal(first.status, 0, first.output)
    assert.equal(refs().main, before)
    const second = run('--preflight', '--push')
    assert.equal(second.status, 0, second.output)
    assert.match(second.output, /这个提交已有预检：green/u)
    assert.equal(refs().main, heads[0])
  })
  await check('main moved while waiting: the candidate is rebased and the new commit gets its own preflight', () => {
    const { run, refs, heads, git, moveMain } = scenario('moved', { busy: 1, mainMoves: 'waiting' })
    const { status, output } = run()
    assert.equal(status, 0, output)
    const pushed = refs().main
    assert.notEqual(pushed, heads[0])
    assert.equal(git('rev-parse', `${pushed}^`), moveMain)
    assert.match(output, new RegExp(`已推到 ${preflightBranch(pushed)}`, 'u'))
    assert.doesNotMatch(output, new RegExp(`已推到 ${preflightBranch(heads[0])}`, 'u'), 'the outdated commit never took the machines')
  })
  await check('main moved while the preflight runs: that run is cancelled and the rebased commit is verified instead', () => {
    const { run, refs, heads, git, moveMain, calls } = scenario('moved-running', { mainMoves: 'running' })
    const { status, output } = run()
    assert.equal(status, 0, output)
    assert.match(output, /已停掉旧提交的预检[\s\S]*预检期间 main 已前进/u)
    assert.equal(git('rev-parse', `${refs().main}^`), moveMain)
    assert.notEqual(refs().main, heads[0])
    assert.equal(calls().filter((call) => call === '-X POST actions/runs/5/cancel').length, 1, 'only the outdated run')
  })
  await check('the commit below lands first: the stacked commit keeps its preflight and reaches main unchanged', () => {
    for (const mainMoves of ['stack', 'stack-running']) {
      const { run, refs, heads, calls } = scenario(mainMoves, { stack: 2, busy: mainMoves === 'stack' ? 1 : 0, mainMoves })
      const { status, output } = run()
      assert.equal(status, 0, output)
      assert.equal(refs().main, heads[1], mainMoves)
      assert.equal(output.split('已推到 preflight/').length - 1, 1, `${mainMoves}: verified once`)
      assert(!calls().some((call) => call.includes('/cancel')), `${mainMoves}: nothing cancelled`)
    }
  })
  await check('losing the connection while waiting does not count as main moving', () => {
    const { run, refs, heads, calls } = scenario('offline', { offline: true })
    const { status, output } = run()
    assert.equal(status, 0, output)
    assert.equal(refs().main, heads[0])
    assert(!calls().some((call) => call.includes('/cancel')))
  })
  await check('a preflight that never finishes is not a pass', () => {
    const { run, refs, git } = scenario('stuck', { stuck: true })
    const before = git('rev-parse', 'origin/main')
    const { status, output } = run()
    assert.equal(status, 1, output)
    assert.match(output, /SHIP BLOCKED: 等预检 Verify 超时/u)
    assert.equal(refs().main, before)
  })
  await check('ci-reuse-preflight reports a hit only for a green preflight and never fails the job', () => {
    const { git, heads, refs, remote } = scenario('reuse')
    git('push', '-q', 'origin', `HEAD:refs/heads/${preflightBranch(heads[0])}`)
    const reuse = (commit) => {
      const output = path.join(root, `out-${commit?.slice(0, 5)}-${Math.random()}`)
      const run = spawnSync(process.execPath, [path.join(rootDir, 'scripts/ci-reuse-preflight.mjs')],
        { env: { ...env, GITHUB_REPOSITORY: 'o/r', GITHUB_SHA: commit, GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: '' }, encoding: 'utf8' })
      assert.equal(run.status, 0, run.stderr)
      return existsSync(output) ? readFileSync(output, 'utf8') : ''
    }
    assert.equal(reuse(heads[0]), 'hit=false\n', 'still running')
    assert.equal(reuse(heads[0]), 'hit=true\n')
    assert.equal(reuse('b'.repeat(40)), 'hit=false\n', 'another commit')
    assert.equal(reuse('nonsense'), 'hit=false\n')
    writeFileSync(path.join(root, 'plan.json'), JSON.stringify({ busy: 0, red: true, remote }))
    assert.equal(reuse(heads[0]), 'hit=false\n', 'red')
    assert.ok(refs().main)
  })
} finally {
  rmSync(root, { recursive: true, force: true })
}
console.log(`ship-main preflight: ${passed} passed`)
