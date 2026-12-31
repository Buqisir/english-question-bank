#!/usr/bin/env node
// Verification: ship-main push queue (scripts/lib/shipMainQueue.mjs).
// Guards the failure that prompted it: on 2026-12-08 9:52 PT ecc24cc8 was mid-deploy when
// af154c75 was pushed, the deploy failed closed and ecc24cc8 never went live on its own.
// Also proves the rule the queue relies on instead of a lock: of two pushes racing to the same
// main, the remote accepts exactly one fast-forward and rejects the other as non-fast-forward.
import assert from 'node:assert/strict'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import {
  isNonFastForward, pipelineInFlight, rebaseOntoMain, STUCK_PACK_MINUTES, waitForQueue,
} from './lib/shipMainQueue.mjs'
import { CHECK_TOOLS, ensureCheckTools, missingTools, needsCloudRun } from './lib/cloudCheckRuntime.mjs'
import { readMainRedScripts } from './lib/mainRedScripts.mjs'

let passed = 0
const check = async (name, fn) => {
  await fn()
  passed += 1
  console.log(`PASS ${name}`)
}
const sha = 'a'.repeat(40)
const now = Date.parse('2026-12-08T18:00:00Z')
const fakeGh = ({ verify, deploys = [] }) => (endpoint) => {
  if (endpoint.startsWith('actions/workflows/verify.yml/')) return verify === null ? null : { workflow_runs: verify ? [verify] : [] }
  if (endpoint.startsWith('actions/workflows/deploy.yml/')) return { workflow_runs: deploys }
  throw new Error(`unexpected ${endpoint}`)
}
const green = { status: 'completed', conclusion: 'success', updated_at: '2026-12-08T17:50:00Z' }

await check('a just-pushed main with no Verify run yet counts as running', () => {
  assert.equal(pipelineInFlight(sha, { ghJson: fakeGh({ verify: undefined }), now }), 'Verify 待创建')
})
await check('a running Verify or Deploy holds the queue', () => {
  assert.equal(pipelineInFlight(sha, { ghJson: fakeGh({ verify: { status: 'in_progress' } }), now }), 'Verify in_progress')
  assert.equal(pipelineInFlight(sha, { ghJson: fakeGh({ verify: green, deploys: [{ status: 'queued' }] }), now }), 'Deploy queued')
})
await check('a machine whose step stands still is named while waiting', () => {
  const at = (step, minutes, job = {}) => pipelineInFlight(sha, { now, ghJson: (endpoint) => (endpoint === 'actions/runs/5/attempts/2/jobs?per_page=100'
    ? { jobs: [{ name: 'verify-3', status: 'completed', steps: [] }, { name: 'verify-9', status: 'queued' },
      { name: 'verify-4', status: 'in_progress', steps: [{ name: 'Set up job', status: 'completed' },
        { name: step, status: 'in_progress', started_at: minutes ? new Date(now - minutes * 60_000).toISOString() : null }], ...job }] }
    : { workflow_runs: [{ id: 5, run_attempt: 2, status: 'in_progress', html_url: 'https://run/5' }] }) })
  assert.match(at('Run actions/checkout@v4', 35), /^Verify in_progress；像是卡住了：verify-4 停在「Run actions\/checkout@v4」35 分钟。.*https:\/\/run\/5（取消它/u)
  assert.equal(at('Run actions/checkout@v4', 3), 'Verify in_progress')
  assert.equal(at('Run selected verification pack', 20), 'Verify in_progress', 'a long pack is normal')
  assert.equal(at('Run actions/checkout@v4', NaN), 'Verify in_progress', 'no start time')
  assert.match(at('Run selected verification pack', STUCK_PACK_MINUTES), /卡住/u)
})
await check('green Verify waits up to 3 minutes for its Deploy to be created', () => {
  const justGreen = { ...green, updated_at: '2026-12-08T17:59:00Z' }
  assert.equal(pipelineInFlight(sha, { ghJson: fakeGh({ verify: justGreen }), now }), 'Deploy 待创建')
  assert.equal(pipelineInFlight(sha, { ghJson: fakeGh({ verify: green }), now }), false)
})
await check('finished, red and cancelled pipelines release the queue (red is refused by the caller)', () => {
  assert.equal(pipelineInFlight(sha, { ghJson: fakeGh({ verify: green, deploys: [{ status: 'completed' }] }), now }), false)
  assert.equal(pipelineInFlight(sha, { ghJson: fakeGh({ verify: { status: 'completed', conclusion: 'failure' } }), now }), false)
  assert.equal(pipelineInFlight(sha, { ghJson: fakeGh({ verify: { status: 'completed', conclusion: 'cancelled' } }), now }), false)
})
await check('an unreadable CI state queues unless --ci-unknown-ok', () => {
  assert.equal(pipelineInFlight(sha, { ghJson: fakeGh({ verify: null }), now }), 'Verify 状态查不到')
  assert.equal(pipelineInFlight(sha, { ghJson: fakeGh({ verify: null }), ciUnknownOk: true, now }), false)
  const deployUnreadable = (endpoint) => (endpoint.startsWith('actions/workflows/verify.yml/') ? { workflow_runs: [green] } : null)
  assert.equal(pipelineInFlight(sha, { ghJson: deployUnreadable, now }), 'Deploy 状态查不到')
  assert.equal(pipelineInFlight(sha, { ghJson: deployUnreadable, ciUnknownOk: true, now }), false)
})
await check('ship-main treats a main whose Verify run is not created yet as running, not unknown', async () => {
  const { readFileSync } = await import('node:fs')
  const source = readFileSync(new URL('./ship-main.mjs', import.meta.url), 'utf8')
  assert.match(source, /if \(!result\.stdout\.trim\(\)\) return \{ state: 'running'/u)
  assert.match(source, /function restartOnNewMain\(reason\) \{\n[^\n]*\n  if \(git\('rev-parse', 'HEAD'\) !== head\)/u)
})

const clock = () => {
  let t = 0
  return { now: () => t, sleep: async (ms) => { t += ms } }
}
await check('waitForQueue returns idle once the pipeline finishes', async () => {
  const states = ['Verify in_progress', 'Deploy in_progress', false]
  const { now: tick, sleep } = clock()
  const lines = []
  const outcome = await waitForQueue(sha, { inFlight: () => states.shift(), mainHead: () => sha, sleep, now: tick, log: (l) => lines.push(l) })
  assert.deepEqual(outcome, { result: 'idle' })
  assert.equal(lines.length, 2)
})
await check('waitForQueue returns moved when another thread pushes first', async () => {
  const { now: tick, sleep } = clock()
  const outcome = await waitForQueue(sha, { inFlight: () => 'Verify in_progress', mainHead: () => 'b'.repeat(40), sleep, now: tick })
  assert.deepEqual(outcome, { result: 'moved' })
})
await check('waitForQueue times out after the limit instead of pushing', async () => {
  const { now: tick, sleep } = clock()
  const outcome = await waitForQueue(sha, { inFlight: () => 'Deploy in_progress', mainHead: () => sha, sleep, now: tick, pollMs: 60_000, limitMs: 40 * 60_000 })
  assert.deepEqual(outcome, { result: 'timeout', state: 'Deploy in_progress' })
})
await check('no wait when main is already idle', async () => {
  let slept = 0
  const outcome = await waitForQueue(sha, { inFlight: () => false, mainHead: () => sha, sleep: async () => { slept += 1 } })
  assert.deepEqual(outcome, { result: 'idle' })
  assert.equal(slept, 0)
})
await check('push stderr classification', () => {
  assert.equal(isNonFastForward(' ! [rejected]        abc -> main (fetch first)\nerror: failed to push'), true)
  assert.equal(isNonFastForward(' ! [rejected]        abc -> main (non-fast-forward)'), true)
  assert.equal(isNonFastForward(" ! [remote rejected] HEAD -> main (failed to update ref)\nremote: error: cannot lock ref 'refs/heads/main'"), true)
  assert.equal(isNonFastForward(' ! [remote rejected] abc -> main (protected branch hook declined)'), false)
  assert.equal(isNonFastForward(' ! [remote rejected] abc -> main (permission denied)'), false)
  assert.equal(isNonFastForward('fatal: unable to access: Could not resolve host'), false)
})

// Real git: two clones race to push to one bare remote; then the loser rebases.
const root = mkdtempSync(path.join(tmpdir(), 'eqb-ship-queue-'))
const run = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
const env = { ...process.env, GIT_AUTHOR_NAME: 'Fixture', GIT_AUTHOR_EMAIL: 'f@example.invalid', GIT_COMMITTER_NAME: 'Fixture', GIT_COMMITTER_EMAIL: 'f@example.invalid' }
Object.assign(process.env, env)
const push = (cwd) => new Promise((resolve) => {
  const child = spawn('git', ['push', 'origin', 'HEAD:refs/heads/main'], { cwd, env })
  let stderr = ''
  child.stderr.on('data', (chunk) => { stderr += chunk })
  child.on('close', (status) => resolve({ status, stderr }))
})
try {
  const remote = path.join(root, 'remote.git')
  run(root, 'init', '--quiet', '--bare', '--initial-branch=main', remote)
  const seed = path.join(root, 'seed')
  run(root, 'clone', '--quiet', remote, seed)
  writeFileSync(path.join(seed, 'shared.txt'), 'line 1\n')
  run(seed, 'add', '.')
  run(seed, 'commit', '--quiet', '-m', 'seed')
  run(seed, 'push', '--quiet', 'origin', 'HEAD:refs/heads/main')
  const clones = ['a', 'b'].map((name) => {
    const dir = path.join(root, name)
    run(root, 'clone', '--quiet', remote, dir)
    writeFileSync(path.join(dir, `${name}.txt`), `${name}\n`)
    run(dir, 'add', '.')
    run(dir, 'commit', '--quiet', '-m', `change ${name}`)
    return dir
  })
  const results = await Promise.all(clones.map(push))
  await check('two pushes at the same moment: the remote accepts exactly one', () => {
    assert.equal(results.filter((r) => r.status === 0).length, 1, JSON.stringify(results))
    const loser = results.find((r) => r.status !== 0)
    assert.equal(isNonFastForward(loser.stderr), true, loser.stderr)
  })
  const loserDir = clones[results.findIndex((r) => r.status !== 0)]
  await check('the loser rebases onto the new main and then fast-forwards', async () => {
    run(loserDir, 'fetch', '--quiet', 'origin', 'main')
    assert.equal(rebaseOntoMain(loserDir).ok, true)
    run(loserDir, 'merge-base', '--is-ancestor', 'origin/main', 'HEAD')
    assert.equal((await push(loserDir)).status, 0)
  })
  await check('a conflicting rebase is aborted and leaves the branch unchanged', () => {
    const [x, y] = clones
    for (const dir of [x, y]) run(dir, 'fetch', '--quiet', 'origin', 'main')
    run(x, 'reset', '--quiet', '--hard', 'origin/main')
    run(y, 'reset', '--quiet', '--hard', 'origin/main')
    writeFileSync(path.join(x, 'shared.txt'), 'line from x\n')
    run(x, 'commit', '--quiet', '-am', 'x edits shared')
    run(x, 'push', '--quiet', 'origin', 'HEAD:refs/heads/main')
    writeFileSync(path.join(y, 'shared.txt'), 'line from y\n')
    run(y, 'commit', '--quiet', '-am', 'y edits shared')
    const before = run(y, 'rev-parse', 'HEAD')
    run(y, 'fetch', '--quiet', 'origin', 'main')
    const outcome = rebaseOntoMain(y)
    assert.equal(outcome.ok, false)
    assert.equal(run(y, 'rev-parse', 'HEAD'), before)
    assert.equal(run(y, 'status', '--porcelain'), '')
  })
  await check('uncommitted changes are never stashed through the rebase, even with rebase.autoStash', () => {
    const [, y] = clones
    run(y, 'config', 'rebase.autoStash', 'true')
    run(y, 'reset', '--quiet', '--hard', 'origin/main')
    writeFileSync(path.join(y, 'y-only.txt'), 'committed\n')
    run(y, 'add', 'y-only.txt')
    run(y, 'commit', '--quiet', '-m', 'y adds a file')
    const [x] = clones
    run(x, 'fetch', '--quiet', 'origin', 'main')
    run(x, 'reset', '--quiet', '--hard', 'origin/main')
    writeFileSync(path.join(x, 'x-later.txt'), 'x\n')
    run(x, 'add', 'x-later.txt')
    run(x, 'commit', '--quiet', '-m', 'x lands later')
    run(x, 'push', '--quiet', 'origin', 'HEAD:refs/heads/main')
    writeFileSync(path.join(y, 'shared.txt'), 'uncommitted edit\n')
    const before = run(y, 'rev-parse', 'HEAD')
    run(y, 'fetch', '--quiet', 'origin', 'main')
    assert.equal(rebaseOntoMain(y).ok, false)
    assert.equal(run(y, 'rev-parse', 'HEAD'), before)
    assert.equal(run(y, 'status', '--porcelain'), 'M shared.txt')
    assert.equal(run(y, 'stash', 'list'), '')
  })
} finally {
  rmSync(root, { recursive: true, force: true })
}
{
  // --fix-red: what main's CI is really red on. 945942d9b (2026-12) was red only in e2e-seams-2,
  // whose log has no settled rows; an incomplete list must read as null, never as "nothing red".
  const workflowSource = readFileSync(new URL('../.github/workflows/verify.yml', import.meta.url), 'utf8')
  const settled = (script, status) => `x {"event":"settled","index":3,"script":"${script}","status":${status},"elapsedMs":9}\n`
  const failedJob = (name, step) => ({ id: name, name, conclusion: 'failure', steps: [{ name: 'Set up', conclusion: 'success' }, { name: step, conclusion: 'failure' }] })
  const read = (jobs, { log = '', summary = '===== verify summary =====\n', run = {}, total = jobs.length } = {}) => {
    const red = readMainRedScripts(sha, {
      workflowSource, splitChecks: { 'scripts/p.mjs': ['scripts/p-a.mjs', 'scripts/p-b.mjs'] }, jobLog: () => log && log + summary,
      ghJson: (endpoint) => endpoint.startsWith('actions/workflows/')
        ? { workflow_runs: [{ id: 1, status: 'completed', conclusion: 'failure', ...run }] }
        : { total_count: total, jobs },
    })
    return red && [...red].sort()
  }
  await check('fix-red reads failed checks from shard logs, with split checks as parent and parts', () => {
    const log = settled('scripts/ok.mjs', 0) + settled('scripts/skip.mjs', 2) + settled('scripts/p-a.mjs', 1) + settled('scripts/killed.mjs', -1)
    assert.deepEqual(read([failedJob('verify-3', 'Run shard'), failedJob('verify', 'Require every worker')], { log }),
      ['scripts/killed.mjs', 'scripts/p-a.mjs', 'scripts/p-b.mjs', 'scripts/p.mjs'])
  })
  await check('fix-red reads a red e2e seam from its workflow step', () => {
    const job = failedJob('e2e-seams-2', 'Verify A3 imposition')
    assert.deepEqual(read([job]), ['scripts/verify-a3-imposition.mjs'])
    // Later seams never ran, so they may be red too; earlier ones passed.
    job.steps.unshift({ name: 'Verify draft pagination DOM contract', conclusion: 'success' })
    job.steps.push({ name: 'Verify golden path', conclusion: 'skipped' })
    assert.deepEqual(read([job]), ['scripts/smoke-golden-path.mjs', 'scripts/verify-a3-imposition.mjs'])
  })
  await check('fix-red treats an incomplete list as unknown', () => {
    const red = failedJob('verify-3', 'Run shard')
    const log = settled('scripts/x.mjs', 1)
    assert.deepEqual(read([red], { log }), ['scripts/x.mjs'])
    assert.equal(read([red], { log, run: { status: 'in_progress', conclusion: null } }), null)
    assert.equal(read([red], { log, run: { conclusion: 'cancelled' } }), null)
    assert.equal(read([red], { log, total: 101 }), null)
    assert.equal(read([red], { log: null }), null)
    assert.equal(read([red], { log, summary: '' }), null)
    assert.equal(read([red], { log: settled('scripts/x.mjs', 0) }), null)
    assert.equal(read([failedJob('e2e-seams-1', 'Install browser system dependencies')]), null)
    assert.equal(read([red, { ...red, name: 'verify-4', conclusion: 'cancelled' }], { log }), null)
    assert.equal(read([{ ...red, conclusion: 'timed_out' }], { log }), null)
  })
}
await check('a cloud session installs the check tools it lacks and names what is still missing; elsewhere nothing runs', () => {
  assert.deepEqual(missingTools(['node', 'eqb-no-such-tool'], path.dirname(process.execPath)), ['eqb-no-such-tool'])
  assert.deepEqual(missingTools(['node'], ''), ['node'])
  const run = (cloud, answers) => {
    const lines = []
    const installed = []
    const still = ensureCheckTools({ cloud, missing: () => answers.shift(), install: (packages) => installed.push(...packages), log: (line) => lines.push(line) })
    return { still, installed, text: lines.join('\n') }
  }
  const fixed = run(true, [['ssh-keygen', 'ffmpeg', 'ffprobe'], []])
  assert.deepEqual([fixed.still, fixed.installed], [[], ['openssh-client', 'ffmpeg']])
  const stuck = run(true, [['ssh-keygen'], ['ssh-keygen']])
  assert.deepEqual(stuck.still, ['ssh-keygen'])
  assert.match(stuck.text, /没装上：ssh-keygen/u)
  assert.deepEqual(run(true, [[]]), { still: [], installed: [], text: '' })
  assert.deepEqual(run(false, [Object.keys(CHECK_TOOLS)]), { still: [], installed: [], text: '' })
})
await check('only a cloud session outside the wrapper enters cloud-run', () => {
  const cloud = { CLAUDE_CODE_REMOTE: 'true' }
  assert.equal(needsCloudRun({ env: cloud, platform: 'linux' }), true)
  assert.equal(needsCloudRun({ env: { ...cloud, EQB_CLOUD_RUN: '1' }, platform: 'linux' }), false)
  assert.equal(needsCloudRun({ env: {}, platform: 'linux' }), false)
  assert.equal(needsCloudRun({ env: cloud, platform: 'darwin' }), false)
})
if (process.platform === 'linux') {
  const wrapper = path.resolve(import.meta.dirname, 'cloud-run.py')
  const run = (script, env = {}) => spawnSync('python3', [wrapper, process.execPath, '-e', script],
    { encoding: 'utf8', env: { PATH: process.env.PATH, ...env } })
  await check('cloud-run keeps the exit code and supplies a UTF-8 locale', () => {
    const show = "process.stdout.write(`${process.env.LC_ALL || process.env.LC_CTYPE || process.env.LANG}`); process.exit(7)"
    const bare = run(show)
    assert.equal(bare.status, 7, bare.stderr)
    assert.equal(bare.stdout, 'C.UTF-8')
    assert.equal(run(show, { LC_ALL: 'C' }).stdout, 'C.UTF-8')
    assert.equal(run("process.kill(process.pid, 'SIGKILL')").status, 137)
    assert.equal(spawnSync('python3', [wrapper, 'no-such-command-eqb']).status, 127)
  })
  await check('cloud-run collects an orphan at once instead of leaving it to PID 1', () => {
    // The shell exits first, so the sleeper is an orphan; its parent must be the wrapper.
    const result = run(`
      const { execFileSync } = require('node:child_process'), fs = require('node:fs')
      const pid = execFileSync('sh', ['-c', 'sleep 30 >/dev/null 2>&1 & echo $!'], { encoding: 'utf8' }).trim()
      const parent = /^PPid:\\s*(\\d+)/m.exec(fs.readFileSync('/proc/' + pid + '/status', 'utf8'))[1]
      process.kill(Number(pid), 'SIGKILL')
      const end = Date.now() + 20_000
      while (fs.existsSync('/proc/' + pid) && Date.now() < end);
      console.log(JSON.stringify({ adopted: parent === String(process.ppid), gone: !fs.existsSync('/proc/' + pid) }))`)
    assert.equal(result.stdout.trim(), '{"adopted":true,"gone":true}', result.stderr)
  })
  await check('cloud-run passes SIGTERM on and waits for the command to finish', async () => {
    const child = spawn('python3', [wrapper, process.execPath, '-e',
      "process.on('SIGTERM', () => setTimeout(() => { console.log('cleaned'); process.exit(3) }, 200)); setInterval(() => {}, 1000); console.log('ready')"],
    { stdio: ['ignore', 'pipe', 'inherit'] })
    let out = ''
    child.stdout.on('data', chunk => { if (!out) child.kill('SIGTERM'); out += chunk })
    const code = await new Promise(resolve => child.once('close', resolve))
    assert.deepEqual([out, code], ['ready\ncleaned\n', 3])
  })
  await check('kill -9 on cloud-run stops the command too', async () => {
    const child = spawn('python3', [wrapper, process.execPath, '-e',
      'setInterval(() => {}, 1000); console.log(process.pid)'], { stdio: ['ignore', 'pipe', 'inherit'] })
    let pid = 0
    child.stdout.once('data', chunk => { pid = Number(String(chunk)); child.kill('SIGKILL') })
    // stdout closes only once the command itself is gone.
    const closed = await Promise.race([
      new Promise(resolve => child.once('close', () => resolve(true))),
      new Promise(resolve => setTimeout(resolve, 20_000, false).unref()),
    ])
    if (!closed) process.kill(pid, 'SIGKILL')
    assert.equal(closed, true)
  })
}
console.log(`ship-main queue: ${passed} passed`)
