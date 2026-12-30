import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { createPublishQueue, lastBackupManifestAt, publishOutcome, publishWindow, readServiceMemory } from './publishQueue.mjs'
import { promotionMemoryGateConfig } from './promotionMemoryGate.mjs'
import { createPublishQueueStore, publishQueuePath } from './publishQueueStore.mjs'
import { createServerPublishQueue } from './publishQueueServer.mjs'
import { createSenseQueueRoutes } from '../paper-dictionary/senseQueueRoutes.mjs'
import { observeRequest, routeTemplate, startEventLoopMonitor } from '../observability.mjs'
import { createPublishQueueRoutes, refusedAtAdmission } from './publishQueueRoutes.mjs'

const NOON = Date.parse('2026-12-29T18:00:00Z') // 10:00 AM Pacific
const failure = (code, more = {}) => Object.assign(new Error(code), { code, ...more })

/** A queue on a real database file, with a fake publication service that keeps durable records like the real one. */
function setup(t, { at = NOON } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'publish-queue-'))
  const dbPath = publishQueuePath(path.join(dir, 'import-ops.sqlite'))
  const world = { at, records: new Map(), calls: [], notes: [], logs: [], gates: {}, jobsRunning: 0, behave: null }
  const now = () => world.at
  world.open = () => {
    world.store = createPublishQueueStore({ dbPath, now })
    world.queue = createPublishQueue({
      store: world.store, now, log: (ev, detail) => world.logs.push({ ev, ...detail }), notify: note => world.notes.push(note.title),
      revision: id => ({ id, bundleDigest: `digest-${id}`, rendererBuildId: 'build' }),
      beginLongJob: () => { if (world.gates.yielding) return null; world.jobsRunning += 1; return () => { world.jobsRunning -= 1 } },
      service: {
        async promoteAgentSoft(paperId, revisionId, input, actor, { onStart }) {
          world.calls.push(paperId)
          assert.deepEqual(input, { intent: 'publish', bundleDigest: `digest-${revisionId}`, rendererBuildId: 'build' })
          assert.equal(actor, 'importer')
          assert.equal(world.store.active()?.target.id, paperId, 'marked running before anything starts')
          world.at += world.memoryWaitMs ?? 0
          const end = onStart()
          if (!end) throw failure('SERVER_YIELDING', { retryable: true })
          try { return await (world.behave ?? world.succeed)(paperId, revisionId) } finally { end() }
        },
        softPublicationRecord: (paperId, revisionId) => { if (world.gates.unreadable) throw new Error('database is locked'); return world.records.get(revisionId) ?? { state: 'none' } },
      },
      busy: () => world.gates.busy ?? null, yielding: () => Boolean(world.gates.yielding), memory: () => world.gates.memory ?? null,
      freeBytes: () => world.gates.free ?? null, indexing: () => Boolean(world.gates.indexing), offFile: () => Boolean(world.gates.off),
      lastSenseWriteAt: () => world.gates.senseWriteAt ?? 0, lastSlowAt: () => world.gates.slowAt ?? 0, backupLog: world.gates.backupLog ?? path.join(dir, 'backup.log'),
    })
  }
  world.succeed = async (paperId, revisionId) => { world.records.set(revisionId, { state: 'published', operationId: `op-${paperId}`, versionName: 'v2' }) }
  world.dir = dir
  world.add = (...names) => names.map(name => world.store.add({ batch: 'b', target: { kind: 'paper', id: name }, revisionId: `rev-${name}`, bundleDigest: `digest-rev-${name}`, actor: 'importer' }).job)
  world.job = job => world.store.get(job.id)
  world.run = async (turns = 1, stepMs = 60_000) => { for (let i = 0; i < turns; i += 1) { await world.queue.tick(); world.at += stepMs } }
  /** The service is killed: nothing the old process still holds may write any more. */
  world.restart = () => { world.queue.stop(); world.store.close(); world.open() }
  world.open()
  t.after(() => { world.store.close(); rmSync(dir, { recursive: true, force: true }) })
  return world
}

test('starts paused; once opened it publishes in order, one at a time, each exactly once', async t => {
  const world = setup(t)
  const jobs = world.add('a', 'b', 'c')
  await world.run(2)
  assert.deepEqual(world.calls, [])
  world.queue.resume('importer')
  await world.run(6)
  assert.deepEqual(world.calls, ['a', 'b', 'c'])
  assert.deepEqual(jobs.map(job => world.job(job).state), ['done', 'done', 'done'])
  assert.equal(world.job(jobs[0]).operationId, 'op-a')
  assert.equal(world.jobsRunning, 0)
  assert.equal(world.store.list({ needsFollowUp: true }).length, 3)
  assert.equal(world.store.followedUp(jobs[0].id), true)
  assert.equal(world.store.list({ needsFollowUp: true }).length, 2)
})

test('two papers never start within the gap, and overlapping ticks run one publication', async t => {
  const world = setup(t)
  world.queue.resume('importer')
  world.add('a', 'b')
  let release
  world.behave = (...args) => new Promise(resolve => { release = () => resolve(world.succeed(...args)) })
  const first = world.queue.tick()
  assert.equal(world.queue.tick(), first)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(world.jobsRunning, 1, 'a deploy sees the publication')
  release(); await first
  world.behave = null
  world.at += 29_000
  await world.queue.tick()
  assert.deepEqual(world.calls, ['a'])
  world.at += 1_000
  await world.queue.tick()
  assert.deepEqual(world.calls, ['a', 'b'])
})

test('what never started goes back to its place and does not count as a failure', async t => {
  for (const code of ['SERVER_YIELDING', 'IMPORT_REVIEW_PROMOTION_MEMORY_BUSY', 'IMPORT_REVIEW_PROMOTION_BUSY']) {
    const world = setup(t)
    world.queue.resume('importer')
    const [a, b] = world.add('a', 'b')
    let refusals = 7
    world.behave = async (...args) => { if (refusals-- > 0) throw failure(code, { retryable: true }); return world.succeed(...args) }
    await world.run(12)
    assert.deepEqual([world.job(a).state, world.job(b).state, world.store.state().failures], ['done', 'done', 0], code)
    assert.equal(world.queue.status().paused, false)
  }
})

test('an unclear result is never sent again; nothing else goes out until the record settles', async t => {
  const world = setup(t)
  world.queue.resume('importer')
  const [a, b] = world.add('a', 'b')
  world.behave = async (paperId, revisionId) => {
    world.records.set(revisionId, { state: 'unknown', operationId: 'op-a' })
    throw failure('IMPORT_REVIEW_PROMOTION_UNKNOWN')
  }
  await world.run(15)
  assert.deepEqual(world.calls, ['a'])
  assert.deepEqual([world.job(a).state, world.job(a).operationId, world.job(b).state], ['unclear', 'op-a', 'waiting'])
  assert.equal(world.notes.length, 1, 'told once')
  world.behave = null
  world.records.set('rev-a', { state: 'published', operationId: 'op-a', versionName: 'v2' })
  await world.run(3)
  assert.deepEqual(world.calls, ['a', 'b'])
  assert.deepEqual([world.job(a).state, world.job(b).state], ['done', 'done'])
})

test('killed before, during and after a publication: none lost, none published twice', async t => {
  // before: the row says running, nothing was ever recorded.
  // during: recorded as unresolved, later proven published, or proven never begun.
  // after: published, and only the queue's own row was not written.
  const cases = {
    before: [null, null, ['a', 'a', 'b']],
    'during, then published': [{ state: 'unknown', operationId: 'op' }, { state: 'published', operationId: 'op', versionName: 'v2' }, ['a', 'b']],
    'during, then never begun': [{ state: 'unknown', operationId: 'op' }, { state: 'not-begun', operationId: 'op' }, ['a', 'a', 'b']],
    after: [{ state: 'published', operationId: 'op', versionName: 'v2' }, null, ['a', 'b']],
  }
  for (const [name, [atKill, settled, calls]] of Object.entries(cases)) {
    const world = setup(t)
    world.queue.resume('importer')
    const [a, b] = world.add('a', 'b')
    world.behave = () => { if (atKill) world.records.set('rev-a', atKill); return new Promise(() => {}) }
    void world.queue.tick()
    await new Promise(resolve => setImmediate(resolve))
    world.behave = null
    world.restart()
    assert.equal(world.job(a).state, 'running', name)
    await world.run(2)
    if (settled) {
      assert.deepEqual([world.calls, world.job(a).state], [['a'], 'unclear'], name)
      world.records.set('rev-a', settled)
    }
    await world.run(6)
    assert.deepEqual(world.calls, calls, name)
    assert.deepEqual([world.job(a).state, world.job(b).state], ['done', 'done'], name)
  }
})

test('one failure drops that paper only; two in a row pause the queue, also across a restart', async t => {
  const world = setup(t)
  world.queue.resume('importer')
  const jobs = world.add('a', 'b', 'c', 'd', 'e')
  const bad = new Set(['a', 'c', 'd'])
  world.behave = async (paperId, revisionId) => {
    if (!bad.has(paperId)) return world.succeed(paperId, revisionId)
    world.records.set(revisionId, { state: 'refused', operationId: `op-${paperId}`, retryable: false, reasonCode: 'BROKEN' })
    throw failure('BROKEN')
  }
  await world.run(3)
  world.restart()
  await world.run(6)
  assert.deepEqual(jobs.map(job => world.job(job).state), ['failed', 'done', 'failed', 'failed', 'waiting'])
  assert.equal(world.queue.status().paused, true)
  assert.match(world.queue.status().reason, /连着 2 份/u)
  assert.equal(world.notes.length, 1)
  bad.clear()
  world.queue.resume('importer')
  await world.run(2)
  assert.equal(world.job(jobs[4]).state, 'done')
})

test('a paper somebody replaced is set aside for a new preparation and counts as nothing', async t => {
  const world = setup(t)
  world.queue.resume('importer')
  const jobs = world.add('a', 'b', 'c')
  world.behave = async (paperId, revisionId) => {
    if (paperId === 'c') return world.succeed(paperId, revisionId)
    throw failure(paperId === 'a' ? 'IMPORT_REVIEW_PROMOTION_STALE' : 'IMPORT_REVIEW_PROMOTION_VISIBILITY_CONFLICT', { status: 409 })
  }
  await world.run(6)
  assert.deepEqual(jobs.map(job => world.job(job).state), ['stale', 'stale', 'done'])
  assert.deepEqual(world.calls, ['a', 'b', 'c'])
  assert.equal(world.queue.status().paused, false)
})

test('a replaced paper between two failures does not hide that they came in a row', async t => {
  const world = setup(t)
  world.queue.resume('importer')
  world.add('a', 'b', 'c', 'd')
  world.behave = async paperId => { throw failure(paperId === 'b' ? 'IMPORT_REVIEW_PROMOTION_STALE' : 'BROKEN', { status: 409 }) }
  await world.run(8)
  assert.deepEqual([world.calls, world.queue.status().paused], [['a', 'b', 'c'], true])
})

test('a version whose content is not what was queued is never sent', async t => {
  const world = setup(t)
  world.queue.resume('importer')
  const { job } = world.store.add({ batch: 'b', target: { kind: 'paper', id: 'a' }, revisionId: 'rev-a', bundleDigest: 'something else', actor: 'importer' })
  await world.run(1)
  assert.deepEqual([world.calls, world.job(job).state, world.job(job).reasonCode], [[], 'stale', 'PUBLISH_QUEUE_REVISION_CHANGED'])
})

test('a check that could not finish is tried again, but not forever', async t => {
  const world = setup(t)
  world.queue.resume('importer')
  const [a] = world.add('a')
  world.behave = async (paperId, revisionId) => {
    world.records.set(revisionId, { state: 'refused', operationId: 'op', retryable: true, reasonCode: 'IMPORT_REVIEW_PUBLICATION_COMPATIBILITY_REJECTED' })
    throw failure('IMPORT_REVIEW_PUBLICATION_COMPATIBILITY_REJECTED', { retryable: true })
  }
  await world.run(12)
  assert.deepEqual([world.job(a).state, world.calls.length], ['failed', 5])
})

test('a version that already failed answers with the old failure: it ends as failed, not tried for ever', async t => {
  const world = setup(t)
  world.queue.resume('importer')
  const [a, b] = world.add('a', 'b')
  world.behave = async paperId => paperId === 'a' ? { status: 'failed', promotion: { failureCode: 'OLD_FAILURE' } } : { status: 'published', promotion: { versionName: 'v3' } }
  await world.run(3)
  assert.deepEqual([world.job(a).state, world.job(a).reasonCode, world.job(b).state, world.job(b).versionName], ['failed', 'OLD_FAILURE', 'done', 'v3'])
  assert.deepEqual(world.calls, ['a', 'b'])
})

test('a busy server does not use up the tries of a check that could not finish; an hour without progress is told', async t => {
  const world = setup(t)
  world.queue.resume('importer')
  const [a] = world.add('a')
  const busy = async () => { throw failure('IMPORT_REVIEW_PROMOTION_BUSY', { retryable: true }) }
  world.behave = busy
  await world.run(50)
  assert.deepEqual([world.job(a).state, world.calls.length, world.notes.length], ['waiting', 50, 0])
  world.behave = async (paperId, revisionId) => {
    world.records.set(revisionId, { state: 'refused', operationId: 'op', retryable: true, reasonCode: 'COMPATIBILITY' })
    throw failure('COMPATIBILITY', { retryable: true })
  }
  await world.run(1)
  assert.deepEqual([world.job(a).state, world.job(a).retries], ['waiting', 1])
  world.records.clear()
  world.behave = busy
  await world.run(20)
  assert.deepEqual(world.notes, ['EQB 发卷队列一个小时没发出一份'])
})

test('a full disk is told once, and so is the hour it lasts', async t => {
  const world = setup(t)
  world.queue.resume('importer')
  world.add('a')
  world.gates = { free: 7e9 }
  await world.run(200)
  assert.deepEqual(world.notes, ['EQB 发卷队列在等存储盘', 'EQB 发卷队列一个小时没发出一份'])
})

test('told to stop while it waits for memory, a paper goes back instead of starting', async t => {
  const world = setup(t)
  world.queue.resume('importer')
  const [a] = world.add('a')
  const open = world.gates
  world.gates = { ...open, get off() { return world.calls.length > 0 } }
  await world.queue.tick()
  assert.deepEqual([world.job(a).state, world.jobsRunning], ['waiting', 0])
  world.gates = open
  world.at += 60_000
  await world.queue.tick()
  assert.equal(world.job(a).state, 'done')
})

test('a wait for memory that runs into the quiet hours ends with nothing started', async t => {
  const world = setup(t, { at: Date.parse('2026-12-29T07:59:00Z') }) // 11:59 PM Pacific
  world.queue.resume('importer')
  const [a] = world.add('a')
  world.memoryWaitMs = 2 * 60_000
  await world.queue.tick()
  assert.deepEqual([world.calls, world.job(a).state, world.jobsRunning], [['a'], 'waiting', 0])
  world.memoryWaitMs = 0
  world.at = Date.parse('2026-12-29T10:31:00Z') // 2:31 AM
  await world.queue.tick()
  assert.equal(world.job(a).state, 'done')
})

test('every gate holds the next paper back, and lets it go afterwards', async t => {
  const gates = {
    'off-file': { off: true }, deploying: { yielding: true }, publication: { busy: 'publication' }, disk: { free: 7e9 },
    memory: { memory: { tight: true, over: 0 } }, 'memory-pressure': { memory: { tight: false, over: 0, pressure: 5 } }, 'sense-write': { senseWriteAt: NOON - 60_000 }, slow: { slowAt: NOON - 4 * 60_000 },
  }
  for (const [name, gate] of Object.entries(gates)) {
    const world = setup(t)
    world.queue.resume('importer')
    world.add('a')
    world.gates = gate
    await world.queue.tick()
    assert.deepEqual([world.calls.length, world.queue.status().waitingFor], [0, name])
    world.gates = {}
    await world.queue.tick()
    assert.deepEqual(world.calls, ['a'], name)
  }
  const world = setup(t)
  world.queue.resume('importer')
  world.add('a', 'b')
  await world.run(1)
  world.gates = { indexing: true }
  await world.queue.tick()
  assert.equal(world.queue.status().waitingFor, 'indexing')
  world.at += 5 * 60_000
  await world.queue.tick()
  assert.deepEqual(world.calls, ['a', 'b'], 'an index that never settles holds it five minutes at most')
})

test('the kernel counting memory over the limit pauses the queue only when it grew during our own publication', async t => {
  const world = setup(t)
  world.queue.resume('importer')
  world.add('a', 'b', 'c')
  world.gates = { memory: { tight: false, over: 4 } }
  await world.run(1)
  // Grown between two papers: PDF work or a page, not us.
  world.gates = { memory: { tight: false, over: 5 } }
  world.behave = (...args) => { if (world.calls.length === 2) world.gates = { memory: { tight: false, over: 6 } }; return world.succeed(...args) }
  await world.run(4)
  assert.deepEqual(world.calls, ['a', 'b'])
  assert.equal(world.queue.status().paused, true)
  assert.equal(world.store.counts().done, 2, 'the paper itself went out')
  assert.deepEqual(world.notes, ['EQB 发卷队列停了'])
  world.queue.resume('importer')
  await world.run(1)
  assert.deepEqual(world.calls, ['a', 'b', 'c'], 'the old count is not held against it again')
})

test('a paper that takes the service down every time is given up after three starts, and the queue stops', async t => {
  const world = setup(t)
  world.queue.resume('importer')
  const [a, b] = world.add('a', 'b')
  for (let start = 1; start <= 3; start += 1) {
    world.behave = () => new Promise(() => {})
    void world.queue.tick()
    await new Promise(resolve => setImmediate(resolve))
    world.restart()
    world.at += 60_000
    await world.queue.tick() // the record says nothing began
    assert.deepEqual([world.job(a).attempts, world.job(a).interrupted], [start, Math.min(start, 2)])
    world.at += 60_000
  }
  assert.deepEqual([world.job(a).state, world.job(a).reasonCode], ['failed', 'PUBLISH_QUEUE_INTERRUPTED'])
  assert.deepEqual([world.queue.status().paused, world.notes], [true, ['EQB 发卷队列停了']])
  world.behave = null
  world.queue.resume('importer')
  await world.run(1)
  assert.deepEqual([world.calls, world.job(b).state], [['a', 'a', 'a', 'b'], 'done'])
})

test('three papers in a row with the service down under each: the queue stops, though all got out; a clean one starts the count again', async t => {
  const world = setup(t)
  world.queue.resume('importer')
  const jobs = world.add('a', 'b', 'c', 'd', 'e', 'f')
  const killed = async () => {
    world.behave = (...args) => { void world.succeed(...args); return new Promise(() => {}) }
    void world.queue.tick()
    await new Promise(resolve => setImmediate(resolve))
    world.restart()
    world.at += 60_000
    await world.queue.tick() // the record says it is out
    world.at += 60_000
  }
  await killed(); await killed()
  world.behave = null
  await world.run(1)
  await killed(); await killed()
  assert.equal(world.queue.status().paused, false)
  await killed()
  assert.deepEqual([world.queue.status().paused, world.notes, world.calls], [true, ['EQB 发卷队列停了'], ['a', 'b', 'c', 'd', 'e', 'f']])
  assert.deepEqual(jobs.map(job => [world.job(job).state, world.job(job).interrupted]), [1, 1, 0, 1, 1, 1].map(count => ['done', count]))
  world.at += 1
  world.queue.resume('importer')
  assert.equal(world.store.interruptedInARow(), 0, 'opened again after a look: counted anew')
})

test('killed once and out on the second start, three papers in a row: the queue stops; a replaced paper in between hides nothing', async t => {
  const world = setup(t)
  world.queue.resume('importer')
  const jobs = world.add('a', 'b', 'gone', 'c', 'd')
  const killedThenOut = async () => {
    world.behave = () => new Promise(() => {})
    void world.queue.tick()
    await new Promise(resolve => setImmediate(resolve))
    world.restart()
    world.behave = null
    world.at += 60_000
    await world.run(2) // nothing on record: put back, then sent again
  }
  await killedThenOut(); await killedThenOut()
  world.behave = async () => { throw failure('IMPORT_REVIEW_PROMOTION_STALE') }
  await world.run(1)
  assert.equal(world.queue.status().paused, false)
  await killedThenOut()
  assert.deepEqual(jobs.map(job => world.job(job).state), ['done', 'done', 'stale', 'done', 'waiting'])
  assert.deepEqual([world.queue.status().paused, world.notes], [true, ['EQB 发卷队列停了']])
})

test('a record that cannot be read for a moment is no interruption, and what the call said is kept', async t => {
  const world = setup(t)
  world.queue.resume('importer')
  const [a, b] = world.add('a', 'b')
  world.behave = async () => { world.gates.unreadable = true; throw failure('IMPORT_REVIEW_PROMOTION_MEMORY_BUSY', { retryable: true }) }
  await world.queue.tick()
  assert.equal(world.job(a).state, 'running')
  world.gates.unreadable = false
  world.at += 60_000
  await world.queue.tick()
  assert.deepEqual([world.job(a).state, world.job(a).interrupted, world.job(a).reasonCode], ['waiting', 0, 'IMPORT_REVIEW_PROMOTION_MEMORY_BUSY'])
  world.at += 60_000
  world.behave = null
  await world.run(3)
  assert.deepEqual([world.job(a).state, world.job(b).state, world.calls], ['done', 'done', ['a', 'a', 'b']])
})

test('quiet hours in Pacific time; the backup lets go once its databases are copied today', t => {
  const at = clock => Date.parse(`2026-12-29T${clock}:00-08:00`)
  assert.equal(publishWindow(at('00:00')), 'night-pdf')
  assert.equal(publishWindow(at('02:29')), 'night-pdf')
  assert.equal(publishWindow(at('02:30')), null)
  assert.equal(publishWindow(at('11:14')), null)
  assert.equal(publishWindow(Date.parse('2026-07-01T11:15:00-07:00')), 'backup', 'summer time too')
  const line = stamp => `==> Backup manifest (-> r2:bucket/eqb/${stamp}):`
  const read = log => () => lastBackupManifestAt(log)
  assert.equal(publishWindow(at('11:50'), { backupManifestAt: read(line('20261228T193001Z')) }), 'backup', 'yesterday’s line')
  assert.equal(publishWindow(at('11:50'), { backupManifestAt: read(`${line('20261228T193001Z')}\nnoise\n${line('20261229T193001Z')}\n`) }), null)
  assert.equal(publishWindow(at('11:50'), { backupManifestAt: read('nothing here') }), 'backup')
  assert.equal(publishWindow(at('13:15'), { backupManifestAt: read('') }), null)
})

test('the backup log is read for real', async t => {
  const world = setup(t, { at: Date.parse('2026-12-29T19:50:00Z') })
  world.queue.resume('importer')
  world.add('a')
  await world.queue.tick()
  assert.equal(world.queue.status().waitingFor, 'backup')
  writeFileSync(path.join(world.dir, 'backup.log'), '==> Backup manifest (-> r2:b/20261229T193001Z):\n')
  await world.queue.tick()
  assert.deepEqual(world.calls, ['a'])
})

test('the record decides, not the wording of the error', () => {
  assert.equal(publishOutcome({ state: 'published' }, failure('API_ACK_LOST')).kind, 'done')
  assert.equal(publishOutcome({ state: 'unknown' }, failure('IMPORT_REVIEW_PROMOTION_BUSY')).kind, 'unclear')
  assert.equal(publishOutcome({ state: 'refused', retryable: false }, failure('IMPORT_REVIEW_PROMOTION_BUSY')).kind, 'failed')
  assert.equal(publishOutcome({ state: 'none' }, failure('SOMETHING_NEW')).kind, 'failed')
  assert.equal(publishOutcome({ state: 'refused', reasonCode: 'IMPORT_REVIEW_PROMOTION_VISIBILITY_CONFLICT' }).kind, 'stale')
  assert.equal(publishOutcome({ state: 'none' }).kind, 'retry')
})

test('one open job per paper: the same version is the same job, another version is a conflict', t => {
  const world = setup(t)
  const [a] = world.add('a')
  const again = world.store.add({ batch: 'x', target: { kind: 'paper', id: 'a' }, revisionId: 'rev-a', bundleDigest: 'digest-rev-a', actor: 'importer' })
  assert.deepEqual([again.added, again.conflict, again.job.id], [false, false, a.id])
  assert.equal(world.store.add({ batch: 'x', target: { kind: 'paper', id: 'a' }, revisionId: 'rev-new', bundleDigest: 'd', actor: 'importer' }).conflict, true)
  assert.equal(world.store.cancel(a.id), true)
  assert.equal(world.store.cancel(a.id), false)
})

test('memory counts and pressure come from the group that sets the limit, and room from the publication gate itself', () => {
  const group = anonBytes => () => ({ cgroup: '/system.slice/eqb.service', anonBytes, highBytes: 2560 * 1024 ** 2 })
  const files = {
    '/sys/fs/cgroup/system.slice/eqb.service/memory.events': 'low 0\nhigh 90\nmax 3\noom 1\noom_kill 1\n',
    '/sys/fs/cgroup/system.slice/eqb.service/memory.pressure': 'some avg10=9.00 avg60=6.25 avg300=1.00 total=1\nfull avg10=8.00 avg60=2.00 avg300=0.50 total=1\n',
  }
  const none = () => { throw new Error('ENOENT') }
  const config = promotionMemoryGateConfig({})
  assert.deepEqual(readServiceMemory(group(5), file => files[file], config), { tight: false, over: 4, pressure: 6.25 })
  assert.deepEqual(readServiceMemory(group(5), none, config), { tight: false, over: null, pressure: null })
  assert.equal(readServiceMemory(() => null), null)
  // The gate lets a publication start up to 2560 - 800 - 350 = 1410 MiB; the queue no longer has a lower line of its own.
  const tight = (mib, gate = config) => readServiceMemory(group(mib * 1024 ** 2), none, gate).tight
  assert.deepEqual([tight(1200), tight(1300), tight(1410), tight(1411)], [false, false, false, true])
  assert.equal(tight(1300, promotionMemoryGateConfig({ EQB_PROMOTION_MEMORY_RESERVE_MB: '1000' })), true, 'moved together with the gate')
  assert.equal(tight(2000, promotionMemoryGateConfig({ EQB_PROMOTION_MEMORY_GATE: 'off' })), false)
})

test('the log says what each paper waited for, and for how long', async t => {
  const world = setup(t)
  world.queue.resume('importer')
  const waited = () => world.logs.filter(({ ev }) => ev === 'publish-queue-job').map(({ paperId, outcome, waitedMs }) => [paperId, outcome, waitedMs])
  await world.run(3, 5_000) // nothing to publish: nothing waits
  world.add('a', 'b', 'c')
  await world.run(1, 5_000)
  await world.run(2, 10_000) // 5 and 15 s after the end: the gap
  world.gates = { memory: { tight: true, over: 0 } }
  await world.run(1, 10_000) // 25 s: still the gap
  await world.run(2, 10_000) // 35 and 45 s: memory
  world.gates = {}
  world.behave = async () => { throw failure('SERVER_YIELDING', { retryable: true }) }
  await world.run(1, 5_000) // 55 s: starts, and is turned away
  world.behave = null
  assert.deepEqual(waited(), [['a', 'done', {}], ['b', 'retry', { gap: 35_000, memory: 20_000 }]])
  world.store.cancel(world.store.list().find(({ target }) => target.id === 'c').id)
  await world.run(20, 5_000)
  const [,, last] = waited()
  assert.deepEqual([last[0], last[1], Object.keys(last[2])], ['b', 'done', ['retry']])
  world.add('d')
  await world.run(2, 10_000) // done, then nothing left
  world.add('e')
  await world.run(2, 10_000)
  assert.deepEqual(waited().at(-1), ['e', 'done', { gap: 10_000 }], 'the time before it was queued is not its wait')
})

test('the wiring on the real server: a sense write, a stalled main thread and the off file each hold the queue', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: NOON })
  const dir = mkdtempSync(path.join(tmpdir(), 'publish-queue-server-'))
  const wire = () => createServerPublishQueue({ importOpsPath: path.join(dir, 'import-ops.sqlite'), paperAssetsDir: dir,
    getStore: () => ({ getRevision: () => assert.fail('nothing may start') }), service: {}, busy: () => 'nothing-may-start', indexing: () => false,
    env: { EQB_BACKUP_LOG: path.join(dir, 'backup.log') } })
  let server = wire()
  t.after(() => { server.stop(); rmSync(dir, { recursive: true, force: true }) })
  server.store.add({ batch: 'b', target: { kind: 'paper', id: 'a' }, revisionId: 'rev-a', bundleDigest: 'x', actor: 'importer' })
  server.queue.resume('importer')
  const waitingFor = async () => { await server.queue.tick(); return server.queue.status().waitingFor }
  assert.equal(await waitingFor(), 'nothing-may-start')

  const route = createSenseQueueRoutes({}).find(entry => entry.method === 'POST' && entry.pattern.test('/api/paper-dictionary/sense-annotations'))
  const response = Object.assign(new EventEmitter(), { setHeader() {}, write() {}, end() {}, statusCode: 200, writableFinished: true })
  observeRequest({ method: 'POST', url: '/api/paper-dictionary/sense-annotations' }, response, () => {}, { findRoute: () => routeTemplate(route.pattern) })
  response.emit('finish')
  assert.equal(await waitingFor(), 'sense-write')

  server.stop()
  server = wire()
  const stopMonitor = startEventLoopMonitor()
  t.after(stopMonitor)
  await new Promise(resolve => setTimeout(resolve, 150))
  for (const end = performance.now() + 1_400; performance.now() < end;);
  await new Promise(resolve => setTimeout(resolve, 150))
  assert.equal(await waitingFor(), 'slow')

  writeFileSync(path.join(dir, 'publish-queue-off'), '')
  assert.equal(await waitingFor(), 'off-file')
})

test('admission refuses at once what could never go out; routes take the import account only', async t => {
  const world = setup(t)
  const revision = { paperId: 'paper-a', bundleDigest: 'd', reviewKind: 'candidate', rendererBuildId: 'b' }
  const store = { getRevision: id => id === 'rev-a' ? revision : null, latestPromotion: () => null, preparePromotionOperation() {} }
  const ask = (more = {}, input = {}) => refusedAtAdmission({ ...store, ...more }, { paperId: 'paper-a', revisionId: 'rev-a', bundleDigest: 'd', ...input }, 'importer')?.[0] ?? null
  assert.equal(ask(), null)
  assert.equal(ask({}, { revisionId: 'rev-b' }), 'PUBLISH_QUEUE_REVISION_NOT_FOUND')
  assert.equal(ask({}, { bundleDigest: 'x' }), 'PUBLISH_QUEUE_REVISION_CHANGED')
  assert.equal(ask({ preparePromotionOperation() { throw failure('IMPORT_REVIEW_PROMOTION_STALE') } }), 'PUBLISH_QUEUE_REVISION_REPLACED')
  assert.equal(ask({ latestPromotion: () => ({ state: 'published', targetVisibility: 'public' }) }), 'PUBLISH_QUEUE_OWNER_PROMOTES')
  assert.equal(ask({ latestPromotion: () => ({ state: 'published', targetVisibility: 'staff', revisionId: 'rev-a' }) }), 'PUBLISH_QUEUE_ALREADY_PUBLISHED')
  assert.equal(ask({ latestPromotion: () => ({ state: 'failed', targetVisibility: 'staff', revisionId: 'rev-a' }) }), 'PUBLISH_QUEUE_ALREADY_FAILED')

  let locked = 0
  const read = id => { if (locked > 0) { locked -= 1; throw failure('IMPORT_REVIEW_PROMOTION_BUSY') } return store.getRevision(id) }
  const routes = createPublishQueueRoutes({ getStore: () => ({ ...store, getRevision: read }), getQueue: () => world.queue, getQueueStore: () => world.store })
  const send = async (method, url, body, session = { accountKind: 'import_agent', username: 'importer' }) => {
    let answer
    const pathname = url.split('?')[0]
    const route = routes.find(item => item.method === method && item.pattern.test(pathname))
    await route.handle({ request: { url }, response: { setHeader() {}, getHeader() {}, writeHead() {} }, match: route.pattern.exec(pathname),
      context: { session, sendJson: (_response, status, value) => { answer = { status, value } }, readJsonBody: async () => body } })
    return answer
  }
  const base = '/api/import-agent-reviews/publish-queue'
  assert.equal((await send('GET', base, null, { accountKind: 'human', role: 'owner', username: 'o' })).status, 401)
  locked = 2 // another paper is writing its publication down at this very moment
  const { value } = await send('POST', `${base}/jobs`, { batch: '第一批', jobs: [{ paperId: 'paper-a', revisionId: 'rev-a', bundleDigest: 'd' }, { paperId: 'paper-b', revisionId: 'rev-b' }] })
  assert.deepEqual(value.results.map(item => item.status), ['queued', 'refused'])
  assert.equal(value.paused, true)
  assert.equal((await send('POST', `${base}/resume`, {})).value.paused, false)
  assert.equal((await send('POST', `${base}/pause`, { reason: '清盘' })).value.reason, '清盘')
  const id = value.results[0].job.id
  assert.equal((await send('POST', `${base}/jobs/${id}/followed-up`, {})).status, 409)
  assert.equal((await send('POST', `${base}/jobs/${id}/cancel`, {})).value.job.state, 'cancelled')
  assert.equal((await send('GET', `${base}?batch=x`)).value.jobs.length, 0)
})

test('BUB-766: papers whose PDFs are behind can be listed and marked by the import account, also with the queue off', async () => {
  const marks = []
  const follow = { behind: () => [{ paperId: 'paper-a' }], async mark(paperId, state, reason) { marks.push([paperId, state, reason]); return paperId === 'paper-a' ? { paperId, state } : null } }
  const ask = async (getPdfFollow, method, url, body, session = { accountKind: 'import_agent', username: 'importer' }) => {
    let answer
    const route = createPublishQueueRoutes({ getStore: () => null, getQueue: () => null, getQueueStore: () => null, getPdfFollow })
      .find(item => item.method === method && item.pattern.test(url))
    await route.handle({ request: { url }, response: { setHeader() {}, getHeader() {}, writeHead() {} }, match: route.pattern.exec(url),
      context: { session, sendJson: (_response, status, value) => { answer = { status, value } }, readJsonBody: async () => body } })
    return answer
  }
  const base = '/api/import-agent-reviews/pdf-follow'
  assert.deepEqual((await ask(() => follow, 'GET', base)).value.papers, [{ paperId: 'paper-a' }])
  assert.equal((await ask(() => follow, 'POST', `${base}/paper-a`, { state: 'held', reason: '8 → 9' })).status, 200)
  assert.deepEqual(marks, [['paper-a', 'held', '8 → 9']])
  assert.equal((await ask(() => follow, 'POST', `${base}/paper-b`, { state: 'failed' })).status, 404)
  assert.equal((await ask(() => null, 'GET', base)).status, 503)
  assert.equal((await ask(() => follow, 'GET', base, null, { accountKind: 'human', role: 'member', username: 'x' })).status, 401)
  assert.equal((await ask(() => follow, 'GET', '/api/import-agent-reviews/publish-queue')).status, 503)
})
