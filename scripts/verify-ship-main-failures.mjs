#!/usr/bin/env node
// What ship-main does with a failed check (scripts/lib/shipMainFailures.mjs, BUB-581): it names the
// failed assertion with its values, reruns only listed timing checks, once, alone on an idle
// machine, and --resume carries a pass over only while nothing the result depends on has changed.
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import {
  candidateKey, dependencyKey, failureLines, PASS_RECORD_HOURS, passRecord, planResume, rerunTimingFailures, TIMING_CHECKS, waitForIdle,
} from './lib/shipMainFailures.mjs'
import { DEPENDENCY_TREES, expectedStamp, writeStamp } from './lib/dependencyStamp.mjs'

const rootDir = path.resolve(import.meta.dirname, '..')
const linesOf = (output) => failureLines(output).lines
let passed = 0
const check = async (name, fn) => {
  await fn()
  passed += 1
  console.log(`PASS ${name}`)
}

await check('a failed line is found with its values however much output follows', () => {
  const output = [
    'PASS desk · one', '\u001b[31mFAIL desk · 100ms 内有回应\u001b[0m', '  first response at 132ms / 118ms', 'PASS desk · two',
    ...Array.from({ length: 200 }, (_, n) => `PASS later ${n}`), '=== Results: 108 passed, 1 failed ===',
  ].join('\n')
  assert.deepEqual(linesOf(output), ['FAIL desk · 100ms 内有回应', '  first response at 132ms / 118ms'])
})
await check('a real AssertionError keeps its message, actual and expected but not its stack', () => {
  const { stderr } = spawnSync(process.execPath, ['--input-type=module', '-e',
    "import assert from 'node:assert/strict'; console.error('noise'); assert.equal(132, 100, 'commit CPU per window')"], { encoding: 'utf8' })
  const lines = linesOf(stderr)
  assert.match(lines[0], /AssertionError.*commit CPU per window/u)
  assert.ok(lines.some((line) => /actual: 132/u.test(line)), lines.join('\n'))
  assert.ok(lines.some((line) => /expected: 100/u.test(line)), lines.join('\n'))
  assert.ok(!lines.some((line) => /^\s+at |noise/u.test(line)), lines.join('\n'))
})
await check('node:test failures are found, passes are not, and long lists are cut', () => {
  assert.deepEqual(linesOf('ok 1 - a\nnot ok 2 - b\n# fail 1'), ['not ok 2 - b'])
  assert.deepEqual(linesOf('✔ a\nℹ Error: A resource generated asynchronous activity\nℹ fail 0'), ['ℹ Error: A resource generated asynchronous activity'])
  assert.deepEqual(linesOf('PASS RENDER_TIMEOUT Error: is fine\nall good'), [])
  assert.deepEqual(linesOf('Error: expected by the check\n    at x\nPASS a\nFAIL b\n  actual 3'),
    ['FAIL b', '  actual 3', 'Error: expected by the check'], 'FAIL lines come before logged errors')
  assert.equal(failureLines('Error: logged noise\n❌ real failure').named, false, 'the caller also prints the end')
  const many = linesOf(Array.from({ length: 99 }, (_, n) => `FAIL ${n}`).join('\n'))
  assert.equal(many.length, 41)
  assert.match(many.at(-1), /另有 59 行/u)
})

const timing = ['t1', 't2']
const rerun = async (scripts, outcomes, options = {}) => {
  const events = []
  const result = await rerunTimingFailures(scripts.map((script) => ({ script, status: 1, output: 'first' })), {
    timing,
    idle: async () => { events.push('idle'); return true },
    runAlone: async (script) => { events.push(script); return outcomes[script] ? null : { script, status: 1, output: 'second' } },
    ...options,
  })
  return { events, failed: result.stillFailed.map(({ script }) => script), recovered: result.recovered.map(({ script }) => script), result }
}
await check('only listed checks get a second run, each once, after waiting for an idle machine', async () => {
  const { events, failed, recovered, result } = await rerun(['x', 't1', 't2'], { x: true, t1: true })
  assert.deepEqual(events, ['idle', 't1', 'idle', 't2'])
  assert.deepEqual(recovered, ['t1'])
  assert.deepEqual(failed, ['x', 't2'])
  assert.deepEqual(result.stillFailed.map(({ rerun: again, output }) => [Boolean(again), output]), [[false, 'first'], [true, 'second']])
})
await check('a light being fixed gets no second run, and an interrupt never turns red into green', async () => {
  assert.deepEqual((await rerun(['t1'], { t1: true }, { except: new Set(['t1']) })).failed, ['t1'])
  assert.deepEqual((await rerun(['t1'], { t1: true }, { aborted: () => true })).failed, ['t1'])
  let stop = false
  const late = await rerun(['t1'], { t1: true }, { aborted: () => stop, idle: async () => { stop = true; return false } })
  assert.deepEqual([late.failed, late.events], [['t1'], []])
})
await check('the wait ends when the CPU is idle, and gives up at its limit', async () => {
  const loads = [0.9, 0.5, 0.1]
  let clock = 0
  const measure = async () => { clock += 2000; return loads.shift() ?? 0.9 }
  assert.equal(await waitForIdle({ measure, now: () => clock }), true)
  assert.equal(clock, 6000)
  assert.equal(await waitForIdle({ measure, now: () => clock, limitMs: 10_000 }), false)
})
await check('every timing check exists, is registered and says what it measures', () => {
  const listing = JSON.parse(execFileSync(process.execPath, ['scripts/verify-ci.mjs', '--list-json'],
    { cwd: rootDir, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }))
  const { checks } = JSON.parse(readFileSync(path.join(rootDir, 'scripts/lib/timingChecks.json'), 'utf8'))
  assert.deepEqual(TIMING_CHECKS, Object.keys(checks))
  for (const [script, measures] of Object.entries(checks)) {
    assert.ok(listing.scripts.includes(script), `${script} is a registered check`)
    assert.ok(measures.length > 20, `${script} says what it measures`)
  }
})

const root = mkdtempSync(path.join(tmpdir(), 'eqb-ship-failures-'))
try {
  const put = (file, content) => {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
    writeFileSync(path.join(root, file), content)
  }
  put('data/sub/bank.sqlite', 'one')
  put('data/big.sqlite', Buffer.alloc(1024 * 1024 + 1))
  put('data/logs/run.log', 'one')
  put('app/dist/index.html', 'one')
  put('server/.env', 'one')
  const base = { rootDir: root, head: 'h', base: 'b', dependencies: 'server:1 app:1', ignored: ['data/', 'app/dist/', 'server/.env'], env: { EQB_X: 'secret', PATH: '/a', PWD: '/a', CLAUDE_PID: '1' }, node: 'v24' }
  const key = candidateKey(base)
  await check('the key is stable, and changes with anything a result depends on', () => {
    assert.equal(candidateKey({ ...base, env: { PATH: '/a', PWD: '/b', CLAUDE_PID: '2', EQB_SHIP_ROUND: '2', EQB_CLOUD_RUN: '1', EQB_X: 'secret' } }), key)
    for (const change of [{ head: 'h2' }, { base: 'b2' }, { dependencies: 'server:2 app:1' }, { node: 'v26' }, { env: {} }, { env: { ...base.env, EQB_X: 'other' } },
      { env: { ...base.env, PATH: '/b' } }, { env: { ...base.env, MENU_VERIFY_BASELINE_REF: 'x' } }]) {
      assert.notEqual(candidateKey({ ...base, ...change }), key, JSON.stringify(change))
    }
    assert.ok(!key.includes('secret'))
    put('data/logs/run.log', 'two')
    put('app/dist/index.html', 'one')
    assert.equal(candidateKey(base), key, 'check output and an identical rebuild do not count')
    for (const file of ['data/sub/bank.sqlite', 'app/dist/index.html', 'server/.env']) {
      put(file, 'two')
      assert.notEqual(candidateKey(base), key, file)
      put(file, 'one')
    }
    assert.equal(candidateKey(base), key)
    utimesSync(path.join(root, 'data/big.sqlite'), new Date(0), new Date(0))
    assert.notEqual(candidateKey(base), key, 'a large local data file was rewritten')
  })
  await check('passes are read back for the same key only, expire, and a later failure cancels them', () => {
    const dir = path.join(root, 'record')
    let clock = 1_000_000
    const record = passRecord({ dir, key, now: () => clock })
    assert.deepEqual([...record.read()], [])
    record.add('a', true)
    record.add('b', true, { rerun: true })
    record.add('d', true)
    record.add('d', false)
    appendFileSync(record.file, '{"script":"c","a')
    assert.deepEqual([...record.read()], [['a', { rerun: false }], ['b', { rerun: true }]])
    assert.deepEqual([...passRecord({ dir, key: 'other', now: () => clock }).read()], [])
    clock += PASS_RECORD_HOURS * 3_600_000
    assert.deepEqual([...record.read()], [])
  })
  await check('installing anything changes the dependency key, and node_modules that do not match give none', () => {
    const deps = path.join(root, 'deps')
    const at = (file, content) => put(`deps/${file}`, content)
    for (const tree of DEPENDENCY_TREES) for (const input of tree.inputs) at(input, input)
    const markers = ['server/node_modules/.package-lock.json', 'app/node_modules/.modules.yaml', 'ops-mcp/node_modules/.package-lock.json']
    for (const marker of markers) at(marker, 'one')
    assert.equal(dependencyKey(deps), null, 'no stamp')
    for (const tree of DEPENDENCY_TREES) writeStamp(deps, tree, expectedStamp(deps, tree))
    const installed = dependencyKey(deps)
    assert.ok(installed)
    for (const marker of markers) {
      at(marker, 'two')
      assert.notEqual(dependencyKey(deps), installed, marker)
    }
    at('server/package-lock.json', 'newer')
    assert.equal(dependencyKey(deps), null, 'lock file newer than the install')
  })
} finally {
  rmSync(root, { recursive: true, force: true })
}
await check('--resume reruns what did not pass, always the light being fixed, and keeps saying what passed on a rerun', () => {
  const selected = ['a', 'b', 'c']
  const earlier = new Map([['a', { rerun: false }], ['b', { rerun: true }], ['old', { rerun: false }]])
  assert.deepEqual(planResume({ selected, earlier }), { reused: ['a', 'b'], toRun: ['c'], recoveredEarlier: ['b'] })
  assert.deepEqual(planResume({ selected, earlier, red: new Set(['b']) }), { reused: ['a'], toRun: ['b', 'c'], recoveredEarlier: [] })
  assert.deepEqual(planResume({ selected, earlier, red: null }), { reused: [], toRun: selected, recoveredEarlier: [] })
})
assert.equal(existsSync(root), false)
console.log(`ship-main failures: ${passed} passed`)
