#!/usr/bin/env node
// What ship-main does with a failed check (scripts/lib/shipMainFailures.mjs, BUB-581): it names the
// failed assertion with its values, reruns only listed timing checks, once, alone on an idle
// machine, and --resume carries a pass over only while nothing the result depends on has changed.
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import {
  candidateInputs, changedInputs, dependencyKey, failureLines, notRun, whyNotExcused, PASS_RECORD_HOURS, passRecord, planResume, rerunTimingFailures, TIMING_CHECKS, waitForIdle, runtimeProblems, whyNothingReused,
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
  assert.deepEqual(linesOf('  ✗ FAIL: a\n    add this line\n  ✓ b\n    c'), ['  ✗ FAIL: a', '    add this line'], 'indented passes are not details')
  // The shared field of a printed object must not end the comparison: a new bug would pass as main's old failure.
  const differs = (reason) => ({ status: 1, output: spawnSync(process.execPath, ['--input-type=module', '-e',
    `import assert from 'node:assert/strict'; assert.deepEqual({ ok: false, reason: '${reason}' }, { ok: false, reason: 'fine' })`], { encoding: 'utf8' }).stderr })
  assert.match(whyNotExcused(differs('new bug'), differs('old gap')), /不是这条/u)
  assert.equal(whyNotExcused(differs('old gap'), differs('old gap')), null)
  assert.equal(failureLines('Error: logged noise\n❌ real failure').named, false, 'the caller also prints the end')
  const many = linesOf(Array.from({ length: 99 }, (_, n) => `FAIL ${n}`).join('\n'))
  assert.equal(many.length, 41)
  assert.match(many.at(-1), /另有 59 行/u)
})

// Real runs: the same check in two directories, as ship-main runs it here and on origin/main.
const runIn = (dir, source, options = {}) => {
  mkdirSync(dir, { recursive: true })
  writeFileSync(path.join(dir, 'check.mjs'), source)
  const { stdout, stderr, signal } = spawnSync(process.execPath, [...(options.args ?? []), path.join(dir, 'check.mjs')], { cwd: dir, encoding: 'utf8' })
  return { output: stdout + stderr, signal }
}
await check('a check that never ran blocks, also when main fails the same way', () => {
  const trees = mkdtempSync(path.join(tmpdir(), 'eqb-excuse-'))
  try {
    for (const [source, named, options] of [
      ["import 'eqb-no-such-package'", /缺包或模块 eqb-no-such-package/u],
      ["import './gone.mjs'", /缺包或模块 .*gone\.mjs/u],
      ["import { execFileSync } from 'node:child_process'; execFileSync('eqb-no-such-tool')", /缺程序 eqb-no-such-tool/u],
      ["import { spawnSync } from 'node:child_process'; process.stderr.write(spawnSync('sh', ['-c', 'eqb-no-such-tool'], { encoding: 'utf8' }).stderr); process.exit(1)", /缺程序 eqb-no-such-tool/u],
      ["import { spawnSync } from 'node:child_process'; const r = spawnSync('python3', ['-c', 'import eqb_no_such'], { encoding: 'utf8' }); console.error(r.stderr); process.exit(1)", /缺包或模块 eqb_no_such/u],
      ["import net from 'node:net'; const a = net.createServer().listen(0, () => net.createServer().listen(a.address().port))", /端口被占/u],
      ["const all = []; for (;;) all.push(new Array(1e5).fill({}).map(() => ({ a: 1 })))", /内存不够/u, { args: ['--max-old-space-size=20'] }],
      ["process.kill(process.pid, 'SIGKILL')", /中途被 SIGKILL 停掉/u],
      ["console.log('no word about what failed'); process.exit(1)", /没说是哪条断言失败/u],
    ]) {
      const [here, onMain] = ['here', 'main'].map((side) => runIn(path.join(trees, side), source, options))
      assert.match(whyNotExcused(here, onMain) ?? 'let through', named, source)
    }
    for (const [output, named] of [
      ["browserType.launch: Executable doesn't exist at /ms/chrome\n╔═══", /缺浏览器或系统库 \/ms\/chrome/u],
      ['Error: write ENOSPC', /名额用完/u],
      ["AssertionError [ERR_ASSERTION]: The input did not match. Input:\n\n'node:internal\\n' +\n  \"Error [ERR_MODULE_NOT_FOUND]: Cannot find package 'ajv' imported\"", /模块 ajv/u],
      ["  actual: 'Error: Cannot find package \\'ajv\\' imported from'", /模块 ajv/u],
      ["  File \"a.py\", line 1\nImportError: cannot import name '_ccallback_c'", /模块 cannot import name/u],
      ["FileNotFoundError: [Errno 2] No such file or directory: 'ffmpeg'", /缺程序 ffmpeg/u],
      ['Error: Timed out waiting for http://127.0.0.1:9892/api/health', /服务没起来 http/u],
      ...['API did not start:', 'server did not come up on port 9321', 'API startup timed out: x', 'API exited 1: x', 'API exited before readiness (1): x']
        .map((text) => [`Error: ${text}`, /服务没起来 (?:API|server)/u]),
      ['Error: spawn /x/chrome EACCES', /缺程序 \/x\/chrome/u],
      ['chrome: error\nError: loading shared libraries: libnss3.so: cannot open', /系统库 libnss3\.so/u],
      ['Error: pagedjs polyfill not found (dist/x)', /pagedjs polyfill/u],
    ]) assert.match(notRun({ output }) ?? 'ran', named, output)
    assert.equal(notRun({ output: "PASS says Cannot find package 'x' when it is missing\nFAIL title\n  got 2" }), null, 'an expected message of a passing line')
  } finally { rmSync(trees, { recursive: true, force: true }) }
})
await check('main excuses only the same failed assertion, whatever the paths, numbers and ids', () => {
  const trees = mkdtempSync(path.join(tmpdir(), 'eqb-excuse-'))
  try {
    const at = (side, source) => runIn(path.join(trees, side), source)
    const thrown = (actual, message = '') => `import assert from 'node:assert/strict'; const at = import.meta.dirname; assert.equal(${actual}, 'x'${message && `, \`${message}\``})`
    assert.equal(whyNotExcused(at('here', thrown('`${at}/a-${process.pid}`')), at('main', thrown('`${at}/a-${process.pid}`'))), null)
    assert.match(whyNotExcused(at('here', thrown("'left'")), at('main', thrown("'right'"))), /不是这条/u, 'the generic message alone does not make them the same')
    assert.match(whyNotExcused(at('here', thrown("'y'", 'title is shown')), at('main', "import 'eqb-no-such-package'")), /main 上没跑起来（缺包/u)
    const play = { output: '    ^\n\nlocator.click: Timeout 300ms exceeded.\nCall log:\n    at /a/b.mjs:3:4 {\n  name: \'TimeoutError\'\n}' }
    assert.equal(whyNotExcused(play, play), null, 'Playwright errors have no "Error:" in front')
    for (const [mine, theirs] of [
      ['FAIL ipv6\nTypeError: x is null', 'FAIL ipv6'],
      ['FAIL harness\n  TypeError: x is null', 'FAIL harness\n  Error: page.goto timeout'],
      ['FAIL harness\nTypeError: x is null', 'FAIL harness\nError: page.goto timeout'],
      ['FAIL 390px: menu', 'FAIL 1280px: menu'],
      ['FAIL a\n  got 1', 'FAIL a\n  got 2'],
      ['FAIL a {"width":390}', 'FAIL a {"width":128}'],
    ]) assert.match(whyNotExcused({ output: mine }, { output: theirs }) ?? 'let through', /不是这条/u, mine)
    assert.match(whyNotExcused(at('here', thrown('3')), at('main', thrown('7'))), /不是这条/u)
    assert.equal(whyNotExcused({ output: 'FAIL reply\n  took 412 ms, score 0.61, port :41235\n  pid: 7123, port 8123, :::8123, at 2026-12-23T09:01:02.123Z' }, { output: 'FAIL reply\n  took 398 ms, score 0.59, port :50001\n  pid: 812, port 912, :::9123, at 2026-12-23T10:11:12.456Z' }), null)
    assert.equal(notRun({ output: 'FAIL glide did not start on tap\nError: Timed out waiting for the browse promise' }), null)
    assert.match(whyNotExcused({ output: 'FAIL a', status: 13 }, { output: 'FAIL a', status: 1 }), /退出码不同/u)
    const lines = (...names) => ({ output: names.map((name) => `FAIL ${name}`).join('\n') })
    assert.equal(whyNotExcused(lines('ipv6 listen 41235'), lines('ipv6 listen 50001', 'other')), null)
    assert.match(whyNotExcused(lines('ipv6 listen', 'new regression'), lines('ipv6 listen')), /不是这条：FAIL new regression/u)
    assert.equal(whyNotExcused(lines('a'), undefined), '只在本分支失败')
  } finally { rmSync(trees, { recursive: true, force: true }) }
  const source = readFileSync(path.join(rootDir, 'scripts/ship-main.mjs'), 'utf8')
  assert.match(source, /const why = whyNotExcused\(failure, baseFailures\.get\(failure\.script\)\)\n\s+if \(why \|\| redOnMain\.has\(failure\.script\)\) blocking\.push/u)
  assert.match(source, /onSignal: \(name\) => \{ signal = name \}/u)
  assert.match(source, /failures\.push\(\{ script: item\.script, status, output, signal \}\)/u)
  assert.match(source, /if \(stillMissing\.length > 0\) fail\(/u)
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
  const inputs = candidateInputs(base)
  const changes = (options = base) => changedInputs(inputs, candidateInputs(options))
  await check('the inputs are stable, and name anything a result depends on that changed', () => {
    assert.deepEqual(changes({ ...base, env: { PATH: '/a', PWD: '/b', CLAUDE_PID: '2', EQB_SHIP_ROUND: '2', EQB_CLOUD_RUN: '1', EQB_X: 'secret' } }), [])
    for (const [change, named] of [[{ head: 'h2' }, ['提交']], [{ base: 'b2' }, ['main']], [{ dependencies: 'server:2 app:1' }, ['依赖']], [{ node: 'v26' }, ['Node']],
      [{ env: { PATH: '/a' } }, ['环境变量', '环境变量 EQB_X']], [{ env: { ...base.env, EQB_X: 'other' } }, ['环境变量', '环境变量 EQB_X']],
      [{ env: { ...base.env, MENU_VERIFY_BASELINE_REF: 'x' } }, ['环境变量', '环境变量 MENU_VERIFY_BASELINE_REF']]]) {
      assert.deepEqual(changes({ ...base, ...change }), named)
    }
    const container = (port, session, more = {}) => candidateInputs({ ...base, env: {
      HTTPS_PROXY: `http://127.0.0.1:${port}`, npm_config_https_proxy: `http://127.0.0.1:${port}/`, CLOUDSDK_PROXY_PORT: `${port}`,
      JAVA_TOOL_OPTIONS: `-Dhttps.proxyHost=127.0.0.1 -Dhttps.proxyPort=${port}`, PATH: `/root/.claude/rm-guard/${session}/refuse:/root/.claude/rm-guard/${session}:/n24/bin:/bin`, ...more } })
    const before = container(41001, 'a1')
    const remote = (port) => candidateInputs({ ...base, env: { HTTPS_PROXY: `http://proxy.example:${port}` } })
    assert.deepEqual(changedInputs(remote(41001), remote(39002)), ['环境变量', '环境变量 HTTPS_PROXY'], 'only a proxy on this machine')
    assert.deepEqual(changedInputs(container(41001, 'a1', { EQB_ID: '141001' }), container(39002, 'a1', { EQB_ID: '139002' })), ['环境变量', '环境变量 EQB_ID'], 'whole numbers only')
    const after = (more) => changedInputs(before, container(39002, 'b2', more))
    assert.deepEqual(after(), [], 'a container that slept has another proxy port and session directory')
    for (const [more, name] of [[{ HTTPS_PROXY: 'http://proxy.example:41001' }, 'HTTPS_PROXY'], [{ HTTPS_PROXY: '' }, 'HTTPS_PROXY'],
      [{ JAVA_TOOL_OPTIONS: '-Xmx1g -Dhttps.proxyPort=39002' }, 'JAVA_TOOL_OPTIONS'], [{ PATH: '/n22/bin:/bin' }, 'PATH'], [{ PATH: '/bin:/n24/bin' }, 'PATH'],
      [{ PATH: '/repo/.claude/worktrees/w/bin:/n24/bin:/bin' }, 'PATH'], [{ EQB_PORT: '39002' }, 'EQB_PORT']]) assert.deepEqual(after(more), ['环境变量', `环境变量 ${name}`])
    assert.ok(!JSON.stringify(inputs).includes('secret'))
    put('data/logs/run.log', 'two')
    put('app/dist/index.html', 'one')
    assert.deepEqual(changes(), [], 'check output and an identical rebuild do not count')
    const more = [...base.ignored, 'scripts/inbox/', 'scripts/judge/__pycache__/']
    put('scripts/inbox/paper-22366.continue.lock', '')
    put('scripts/judge/__pycache__/rules.cpython-313.pyc', 'one')
    assert.deepEqual(changes({ ...base, ignored: more }), [], 'empty lock files and Python bytecode are never read')
    put('scripts/inbox/paper-22366.continue.lock', 'claimed')
    assert.deepEqual(changes({ ...base, ignored: more }), ['scripts/inbox/paper-22366.continue.lock'])
    for (const file of ['data/sub/bank.sqlite', 'app/dist/index.html', 'server/.env']) {
      put(file, 'two')
      assert.deepEqual(changes(), [file])
      put(file, 'one')
    }
    assert.deepEqual(changes(), [])
    utimesSync(path.join(root, 'data/big.sqlite'), new Date(0), new Date(0))
    assert.deepEqual(changes(), ['data/big.sqlite'], 'a large local data file was rewritten')
  })
  const dir = path.join(root, 'record')
  let clock = 1_000_000
  const open = (now, name = 'tree') => passRecord({ dir, name, inputs: now, now: () => clock })
  await check('passes are read back for the same inputs only, expire, and a later failure cancels them', () => {
    const record = open({ main: '1' })
    assert.equal(record.changed, null)
    assert.deepEqual([...record.read()], [])
    record.add('a', true)
    record.add('b', true, { rerun: true })
    record.add('d', true)
    record.add('d', false)
    appendFileSync(record.file, '{"script":"c","a')
    record.add('e', true)
    const again = open({ main: '1' })
    assert.deepEqual(again.changed, [])
    assert.deepEqual([...again.read()], [['a', { rerun: false }], ['b', { rerun: true }], ['e', { rerun: false }]])
    assert.equal(open({ main: '1' }, 'another tree').changed, null)
    const moved = open({ main: '2' })
    assert.deepEqual([moved.changed, [...moved.read()]], [['main'], []])
    assert.deepEqual([...open({ main: '1' }).read()], [], 'going back does not bring old passes back')
    const last = open({ main: '1' })
    last.add('a', true)
    clock += PASS_RECORD_HOURS * 3_600_000
    assert.deepEqual([...open({ main: '1' }).read()], [])
  })
  await check('what the checks wrote themselves keeps their passes; a rebuild or an edit meanwhile does not', () => {
    const start = { main: '1', 'data/import-ops.sqlite': 'a', 'data/tmp/old': 'a', 'app/dist/index.html': 'a' }
    const end = { main: '1', 'data/import-ops.sqlite': 'b', 'data/published-blobs/x': 'a', 'app/dist/index.html': 'a' }
    const record = open(start, 'writes')
    record.add('a', true)
    record.settle(end)
    record.add('t', true, { rerun: true })
    record.settle({ ...end, 'data/import-ops.sqlite': 'c' })
    const next = open({ ...end, 'data/import-ops.sqlite': 'c' }, 'writes')
    assert.deepEqual([next.changed, [...next.read().keys()]], [[], ['a', 't']])
    next.settle({ ...end, 'data/import-ops.sqlite': 'c', 'app/dist/index.html': 'b' })
    const rebuilt = open({ ...end, 'data/import-ops.sqlite': 'c', 'app/dist/index.html': 'b' }, 'writes')
    assert.deepEqual([rebuilt.changed, [...rebuilt.read()]], [['app/dist/index.html'], []])
    rebuilt.add('a', true)
    const between = open({ ...end, 'data/import-ops.sqlite': 'd', 'app/dist/index.html': 'b' }, 'writes')
    assert.deepEqual([between.changed, [...between.read()]], [['data/import-ops.sqlite'], []], 'written between two runs')
  })
  await check('a new file is the run\'s own wherever it is; one that was there, a setting or a build is not', () => {
    const start = { main: '1', '.env': 'a', 'imports/paper/source.json': 'a', 'imports/paper/old.json': 'a' }
    const timeline = { 'imports/paper-29859/upload-timeline.jsonl': 'a' }
    const record = open(start, 'created')
    record.add('a', true)
    assert.deepEqual(record.settle({ ...start, ...timeline, 'data/x': 'a' }), Object.keys(timeline), 'named, for the log')
    record.add('t', true, { rerun: true })
    timeline['imports/paper-29859/upload-timeline.jsonl'] = 'b'
    record.settle({ ...start, ...timeline, 'data/x': 'a' })
    const now = { ...start, ...timeline, 'data/x': 'a' }
    const next = open(now, 'created')
    assert.deepEqual([next.changed, [...next.read().keys()]], [[], ['a', 't']])
    for (const [name, value] of [['imports/paper/source.json', 'b'], ['imports/paper/old.json', undefined], ['.env', 'b'],
      ['server/.env.local', 'a'], ['app/dist/index.html', 'a'], ['app/public/paper-assets/p/latest/ref.json', 'a'], ['rclone.conf', 'a'], ['server/config.local.json', 'a']]) {
      const changed = { ...now, [name]: value }
      if (value === undefined) delete changed[name]
      const during = open(now, `during ${name}`)
      during.add('a', true)
      during.settle(changed)
      const after = open(changed, `during ${name}`)
      assert.deepEqual([after.changed, [...after.read()]], [[name], []], name)
    }
    const between = open({ ...now, 'imports/other.json': 'a' }, 'created')
    assert.deepEqual([between.changed, [...between.read()]], [['imports/other.json'], []], 'new between two runs')
  })
  await check('two overlapping runs: the older one adds nothing to what the newer one recorded', () => {
    const older = open({ '.env': '1' }, 'overlap')
    older.add('before', true)
    const newer = open({ '.env': '2' }, 'overlap')
    older.add('under the old .env', true)
    newer.add('new', true)
    older.settle({ '.env': '1', 'data/x': '1' })
    const next = open({ '.env': '2' }, 'overlap')
    assert.deepEqual([next.changed, [...next.read().keys()]], [[], ['new']])
    assert.deepEqual([...open({ '.env': '1' }, 'overlap').read()], [], 'going back to the older inputs')
  })
  await check('ship-main settles after the checks, also when interrupted, and after the reruns', () => {
    const source = readFileSync(path.join(rootDir, 'scripts/ship-main.mjs'), 'utf8')
    assert.match(source, /try \{ failed = await runChecks\(toRun, [^\n]+\} finally \{ settleRecord\(\) \}/u)
    assert.match(source, /settleRecord\(\)\nif \(abort\.signal\.aborted\) fail/u)
  })
  await check('ship-main itself stops at once under another Node or without dependencies; --plan does not', () => {
    const copy = path.join(root, 'copy')
    for (const file of ['ship-main.mjs', 'cloud-run.py', 'lib']) cpSync(path.join(rootDir, 'scripts', file), path.join(copy, 'scripts', file), { recursive: true })
    const run = (nvmrc, ...args) => {
      writeFileSync(path.join(copy, '.nvmrc'), nvmrc)
      const { status, stdout, stderr } = spawnSync(process.execPath, [path.join(copy, 'scripts/ship-main.mjs'), ...args], { cwd: copy, encoding: 'utf8' })
      return { status, output: stdout + stderr }
    }
    const other = run('1\n')
    assert.equal(other.status, 1)
    assert.match(other.output, /^\s*SHIP BLOCKED: [^\n]*没有开始检查：\n  要用 Node 1，现在是 v[^\n]+\s*$/u)
    const bare = run(`${process.versions.node.split('.')[0]}\n`, '--resume')
    assert.equal(bare.status, 1)
    assert.match(bare.output, /ops-mcp\/node_modules 没装/u)
    assert.doesNotMatch(run('1\n', '--plan').output, /要用 Node/u)
  })
  await check('what changed is printed by name', () => {
    assert.match(whyNothingReused(null), /没留下上次的记录/u)
    assert.match(whyNothingReused([]), /上次没有通过的/u)
    assert.match(whyNothingReused(['Node', 'server/.env']), /：Node、server\/\.env$/u)
    assert.match(whyNothingReused(Array.from({ length: 12 }, (_, n) => `f${n}`)), /f9 等 12 项$/u)
    const source = readFileSync(path.join(rootDir, 'scripts/ship-main.mjs'), 'utf8')
    assert.match(source, /全部重跑：\$\{whyNothingReused\(record\.changed\)\}/u)
  })
  await check('installing anything changes the dependency key, and node_modules that do not match give none', () => {
    const deps = path.join(root, 'deps')
    const at = (file, content) => put(`deps/${file}`, content)
    for (const tree of DEPENDENCY_TREES) for (const input of tree.inputs) at(input, input.endsWith('package.json') ? '{}' : input)
    const markers = ['server/node_modules/.package-lock.json', 'app/node_modules/.modules.yaml', 'ops-mcp/node_modules/.package-lock.json']
    at('.nvmrc', '24\n')
    const problems = (node = 'v24.1.0') => runtimeProblems(deps, { node }).join('\n')
    assert.match(problems(), /^server\/node_modules 没装；[^\n]*\napp\/node_modules 没装；[^\n]*\nops-mcp\/node_modules 没装[^\n]*npm ci --prefix ops-mcp$/u)
    for (const marker of markers) at(marker, 'one')
    assert.equal(dependencyKey(deps), null, 'no stamp')
    assert.match(problems(), /^server\/node_modules 没有安装标记[^\n]*ensure-deps\.mjs\napp\/node_modules 没有安装标记[^\n]*$/u)
    assert.match(problems('v22.20.0'), /^要用 Node 24，现在是 v22\.20\.0；[^\n]+$/u, 'another Node is the only thing named')
    for (const tree of DEPENDENCY_TREES) writeStamp(deps, tree, expectedStamp(deps, tree))
    const installed = dependencyKey(deps)
    assert.ok(installed)
    assert.equal(problems(), '')
    for (const marker of markers) {
      at(marker, 'two')
      assert.notEqual(dependencyKey(deps), installed, marker)
    }
    at('server/package-lock.json', 'newer')
    assert.equal(dependencyKey(deps), null, 'lock file newer than the install')
    assert.match(problems(), /^server\/node_modules 和锁文件或 Node 版本对不上；[^\n]+$/u)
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
