import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { NEXT_SCHEMA, WORKER_EFFORT, WORKER_TIERS, askedWorkerRoles, createNextFeed, proofreadTier, enqueue, logFromMessage, mainEffortProblem, resolveWorkerRoles, round2Item, setNext, withAgent, writeNextFile } from './lib-next-queue.mjs'

test('next.json carries the queue and the one next command', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'eqb-next-'))
  try {
    const feed = createNextFeed()
    enqueue(feed, { kind: 'worker', round: 1, tier: WORKER_TIERS['ocr-proofread'], outputs: ['a.json'], prompt: 'p' })
    setNext(feed, 'node scripts/import-pipeline/fast-import.mjs after-proofread paper-x')
    const file = writeNextFile(dir, { paperId: 'paper-x', command: 'prep', status: 'ready', feed, workerRoles: 'light', now: new Date('2026-12-07T11:00:00.123Z') })
    const document = JSON.parse(readFileSync(file, 'utf8'))
    assert.equal(document.schemaVersion, NEXT_SCHEMA)
    assert.equal(document.writtenAt, '2026-12-07T11:00:00Z')
    assert.equal(document.queue.length, 1)
    assert.equal(document.queue[0].tier, 'small')
    assert.equal(document.queue[0].agent, 'import-proofreader')
    assert.equal(proofreadTier(['question-source-1-p01', 'question-source-1-p02']), 'small')
    assert.equal(proofreadTier(['question-source-1-p08', 'official-answers-2-p01']), 'medium')
    assert.match(document.next, /after-proofread paper-x$/u)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('done clears next; failed keeps the log path; unknown status and kindless items are refused', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'eqb-next-'))
  try {
    const feed = createNextFeed()
    setNext(feed, 'anything')
    const done = JSON.parse(readFileSync(writeNextFile(dir, { paperId: 'paper-x', command: 'report', status: 'done', feed }), 'utf8'))
    assert.equal(done.next, null)
    const message = 'freeze 失败（exit 1），日志 imports/ocr-proofread/paper-x/fast/logs/freeze.log\nboom'
    assert.equal(logFromMessage(message), 'imports/ocr-proofread/paper-x/fast/logs/freeze.log')
    const failed = JSON.parse(readFileSync(writeNextFile(dir, { paperId: 'paper-x', command: 'finish', status: 'failed', feed,
      message, log: logFromMessage(message) }), 'utf8'))
    assert.equal(failed.log, 'imports/ocr-proofread/paper-x/fast/logs/freeze.log')
    assert.throws(() => writeNextFile(dir, { paperId: 'paper-x', command: 'prep', status: 'odd', feed }), /unknown/u)
    assert.throws(() => enqueue(feed, {}), /kind/u)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('each dispatched kind names a role that exists; a paper without the record stays on general subagents', () => {
  const items = [{ kind: 'worker', round: 1 }, { kind: 'worker', round: 2 }, { kind: 'worker' }, { kind: 'lecture' }, { kind: 'lecture-review' },
    { kind: 'reading-cards' }, { kind: 'reading-cards-check' }]
  const roles = items.map(item => withAgent(item, 'light').agent)
  assert.deepEqual(roles, ['import-proofreader', 'import-writer', 'import-writer', 'import-writer', 'import-reviewer', 'import-writer', 'import-fact-checker'])
  for (const role of roles) {
    const text = readFileSync(new URL(`../../.claude/agents/${role}.md`, import.meta.url), 'utf8')
    assert.match(text, new RegExp(`^name: ${role}$`, 'mu'))
    // Without a tools line the role inherits every connector and the background comes back.
    assert.match(text, /^tools: \S/mu)
    assert.match(text, /\.agents\/worker\.md/u)
    // A redo is sent by hand, without a next.json item to copy the effort from.
    assert.match(text, new RegExp(`^effort: ${WORKER_EFFORT}$`, 'mu'))
    // Only the card checker reads the web, and no import role can edit through anything else.
    assert.equal(/^tools: .*Web/mu.test(text), role === 'import-fact-checker')
  }
  assert.notEqual(WORKER_TIERS['reading-cards'], WORKER_TIERS['reading-cards-check'])
  for (const recorded of ['general', undefined]) for (const item of items) assert.equal(withAgent(item, recorded).agent, 'general-purpose')
  // Measured worse in the light role, so it never uses it.
  assert.ok(WORKER_TIERS['listening-analysis'])
  assert.equal(withAgent(round2Item({ kind: 'listening-analysis' }), 'light').agent, 'general-purpose')
  assert.equal(withAgent(round2Item({ kind: 'summaries' }), 'light').agent, 'import-writer')
  // A stop can carry the worker it asks for; the orchestrator's own items name no agent.
  assert.deepEqual(withAgent({ kind: 'judgement', worker: { kind: 'worker', round: 2 } }, 'light'),
    { kind: 'judgement', worker: { kind: 'worker', round: 2, agent: 'import-writer', effort: 'medium' } })
  assert.deepEqual(withAgent({ kind: 'inspect' }, 'light'), { kind: 'inspect' })
})

test('everything handed to a subagent says its effort, whichever roles the paper uses', () => {
  const dispatched = [{ kind: 'worker', round: 1 }, { kind: 'worker', label: '写搜法 1' }, ...Object.keys(WORKER_TIERS).map(kind => round2Item({ kind })),
    { kind: 'lecture' }, { kind: 'lecture-review' }, { kind: 'reading-cards' }, { kind: 'reading-cards-check' }]
  for (const roles of ['light', 'general', 'light-except-proofread+lecture', undefined]) {
    for (const item of dispatched) assert.equal(withAgent(item, roles).effort, 'medium', `${roles} ${item.work ?? item.kind}`)
  }
  assert.throws(() => enqueue(createNextFeed(), { kind: 'translate' }), /不认识 translate/u)
})

test('the main thread imports at the same effort; a shell that does not say is let through', () => {
  assert.equal(mainEffortProblem({ CLAUDE_EFFORT: 'medium' }), null)
  assert.equal(mainEffortProblem({}), null)
  assert.match(mainEffortProblem({ CLAUDE_EFFORT: 'high' }), /现在是 high.*medium/u)
})

test('--general-workers takes a whole paper or one kind of work back to general subagents', () => {
  assert.equal(askedWorkerRoles(['--audio', 'a.mp3']), null)
  assert.equal(askedWorkerRoles(['--general-workers']), 'general')
  assert.equal(askedWorkerRoles(['--general-workers', '--audio', 'a.mp3']), 'general')
  assert.equal(askedWorkerRoles(['--general-workers', '校对']), 'light-except-proofread')
  assert.equal(askedWorkerRoles(['--general-workers', '讲评，校对']), 'light-except-proofread+lecture')
  for (const wrong of [['--general-workers', '摘要'], ['--general-workers', '校对', '讲评'], ['--general-workers=讲评'],
    ['--general-workers', '校对', '--general-workers', '讲评']]) {
    assert.throws(() => askedWorkerRoles(wrong), /只收「校对」「讲评」/u, wrong.join(' '))
  }
  for (const roles of ['light', 'light-except-lecture', 'light-except-proofread+lecture']) {
    assert.equal(withAgent({ kind: 'worker', round: 2, work: 'listening-analysis' }, roles).agent, 'general-purpose')
  }
  const agents = (roles) => [{ kind: 'worker', round: 1 }, { kind: 'worker', round: 2 }, { kind: 'lecture' }, { kind: 'lecture-review' }]
    .map(item => withAgent(item, roles).agent)
  assert.deepEqual(agents('light-except-proofread'), ['general-purpose', 'import-writer', 'import-writer', 'import-reviewer'])
  assert.deepEqual(agents('light-except-lecture'), ['import-proofreader', 'import-writer', 'general-purpose', 'import-reviewer'])
  assert.deepEqual(agents('light-except-proofread+lecture'), ['general-purpose', 'import-writer', 'general-purpose', 'import-reviewer'])
})

test('the recorded roles change only until the proofreaders are handed out', () => {
  const resolve = (fields) => resolveWorkerRoles({ asked: null, initialized: false, dispatched: false, ...fields })
  const handedOut = { initialized: true, dispatched: true }
  assert.equal(resolve({}), 'light')
  assert.equal(resolve({ asked: 'general' }), 'general')
  assert.equal(resolve({ recorded: 'light', asked: 'light-except-lecture', initialized: true }), 'light-except-lecture')
  assert.throws(() => resolve({ recorded: 'light', asked: 'general', ...handedOut }), /不能再改成 general/u)
  assert.throws(() => resolve({ recorded: 'general', asked: 'light-except-lecture', ...handedOut }), /不能再改成/u)
  // Leaving the flag out on a rerun never switches a paper back.
  assert.equal(resolve({ recorded: 'general' }), 'general')
  assert.equal(resolve({ recorded: 'general', asked: 'general', ...handedOut }), 'general')
  assert.equal(resolve({ recorded: 'light', ...handedOut }), 'light')
  // A paper handed out before the roles existed has no record.
  assert.equal(resolve(handedOut), 'general')
  assert.throws(() => resolve({ asked: 'light-except-lecture', ...handedOut }), /不能再改成/u)
})

test('prep records the roles and next.json repeats them', (t) => {
  const paperId = `paper-worker-roles-${process.pid}`
  const work = path.resolve(import.meta.dirname, '../../imports/ocr-proofread', paperId)
  t.after(() => rmSync(work, { recursive: true, force: true }))
  // Without init arguments prep stops at init, before it touches a source, a service or the paper directory.
  const run = (effort, ...args) => spawnSync(process.execPath, [path.join(import.meta.dirname, 'fast-import.mjs'), 'prep', paperId, ...args], { encoding: 'utf8', env: { ...process.env, CLAUDE_EFFORT: effort } })
  const prep = (...args) => {
    const result = run('medium', ...args)
    assert.match(result.stderr, /universal-nck1 init 参数/u)
    const read = (name) => JSON.parse(readFileSync(path.join(work, 'fast', name), 'utf8'))
    return [read('state.json').data.workerRoles, read('next.json').workerRoles]
  }
  assert.match(run('high').stderr, /主线程现在是 high/u)
  assert.deepEqual(prep(), ['light', 'light'])
  assert.deepEqual(prep('--general-workers', '讲评'), ['light-except-lecture', 'light-except-lecture'])
  assert.deepEqual(prep('--general-workers'), ['general', 'general'])
  assert.deepEqual(prep(), ['general', 'general'])
})
