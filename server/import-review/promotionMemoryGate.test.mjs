// BUB-532: a publication waits for the API's anonymous memory to leave room for
// one promotion process before it reserves a slot.
import assert from 'node:assert/strict'
import test from 'node:test'
import { createImportReviewRoutes } from './importReviewRoutes.mjs'
import { finalizeTurn, heavyWorkHolder, promotionMemoryGateConfig, promotionMemoryHeadroom, readCgroupMemory,
  waitForPromotionMemoryHeadroom } from './promotionMemoryGate.mjs'

const MB = 1024 ** 2
const config = { reserveMb: 800, cacheFloorMb: 350, waitMs: 10_000, pollMs: 2_000 }
const high = 2611 * MB // production MemoryHigh; limit = 2611 - 1150 = 1461 MB of anon

function clock() {
  let t = 0
  return { now: () => t, sleep: async ms => { t += ms } }
}

test('reads anon and memory.high of its own cgroup; no limit or no cgroup means no gate', () => {
  const files = {
    '/proc/self/cgroup': '0::/system.slice/eqb.service\n',
    '/sys/fs/cgroup/system.slice/eqb.service/memory.high': `${high}\n`,
    '/sys/fs/cgroup/system.slice/eqb.service/memory.stat': `anon ${1200 * MB}\nfile ${900 * MB}\n`,
  }
  const read = path => { if (!(path in files)) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); return files[path] }
  assert.deepEqual(readCgroupMemory({ read }), { highBytes: high, anonBytes: 1200 * MB, cgroup: '/system.slice/eqb.service' })
  files['/sys/fs/cgroup/system.slice/eqb.service/memory.high'] = 'max\n'
  assert.equal(readCgroupMemory({ read }), null)
  assert.equal(readCgroupMemory({ read: () => { throw new Error('ENOENT') } }), null)
  assert.equal(promotionMemoryHeadroom(null, config).skipped, true)
})

test('BUB-553 C: from eqb.service/main the gate reads the parent limit and the whole unit\'s anon', () => {
  const files = {
    '/proc/self/cgroup': '0::/system.slice/eqb.service/main\n',
    '/sys/fs/cgroup/system.slice/eqb.service/main/memory.high': 'max\n',
    '/sys/fs/cgroup/system.slice/eqb.service/main/memory.stat': `anon ${700 * MB}\n`,
    '/sys/fs/cgroup/system.slice/eqb.service/memory.high': `${high}\n`,
    '/sys/fs/cgroup/system.slice/eqb.service/memory.stat': `anon ${1900 * MB}\nfile ${300 * MB}\n`,
    '/sys/fs/cgroup/system.slice/memory.high': 'max\n',
  }
  const read = path => { if (!(path in files)) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); return files[path] }
  assert.deepEqual(readCgroupMemory({ read }), { highBytes: high, anonBytes: 1900 * MB, cgroup: '/system.slice/eqb.service' })
})

test('BUB-553 C: a level without memory.high (controller not enabled yet) is skipped, not a silent no-op', () => {
  const files = {
    '/proc/self/cgroup': '0::/system.slice/eqb.service/main\n',
    '/sys/fs/cgroup/system.slice/eqb.service/memory.high': `${high}\n`,
    '/sys/fs/cgroup/system.slice/eqb.service/memory.stat': `anon ${1500 * MB}\n`,
  }
  const read = path => { if (!(path in files)) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); return files[path] }
  assert.deepEqual(readCgroupMemory({ read }), { highBytes: high, anonBytes: 1500 * MB, cgroup: '/system.slice/eqb.service' })
  // Any other read failure still turns the gate off rather than guessing.
  assert.equal(readCgroupMemory({ read: path => {
    if (path === '/proc/self/cgroup') return files[path]
    throw Object.assign(new Error('EACCES'), { code: 'EACCES' })
  } }), null)
})

test('BUB-553: passing the gate and taking the heavy-work lock are one step; the other kind waits until release', async () => {
  const room = () => ({ highBytes: high, anonBytes: 500 * MB })
  // Two gates checked in the same tick: only the first gets through.
  const [first, second] = await Promise.allSettled([
    waitForPromotionMemoryHeadroom({ config, sample: room, heavy: 'pdf-upgrade-pack' }),
    waitForPromotionMemoryHeadroom({ config: { ...config, waitMs: 10, pollMs: 5 }, sample: room, heavy: 'publication',
      ...clock() }),
  ])
  assert.equal(first.status, 'fulfilled')
  assert.equal(heavyWorkHolder(), 'pdf-upgrade-pack')
  assert.equal(second.status, 'rejected')
  assert.equal(second.reason.status, 503)
  assert.equal(second.reason.memory.blockedBy, 'pdf-upgrade-pack')
  assert.match(second.reason.message, /另一项发布或 PDF 制作正在进行/)
  // A publication waiting while the build runs goes through once it ends.
  let t = 0
  const waiting = waitForPromotionMemoryHeadroom({ config, sample: room, heavy: 'publication', now: () => t,
    sleep: async ms => { t += ms; if (t >= 4_000) first.value.release() } })
  const publication = await waiting
  assert.equal(publication.ok, true)
  assert.equal(publication.waitedMs, 4_000)
  assert.equal(heavyWorkHolder(), 'publication')
  publication.release(); publication.release()
  assert.equal(heavyWorkHolder(), null)
  // With the memory gate off the lock still holds, and memory is not read.
  const off = await waitForPromotionMemoryHeadroom({ config: null, heavy: 'pdf-upgrade-pack', sample: () => { throw new Error('not read') } })
  assert.equal(heavyWorkHolder(), 'pdf-upgrade-pack')
  await assert.rejects(waitForPromotionMemoryHeadroom({ config: null, heavy: 'publication', ...clock() }),
    error => error.memory.blockedBy === 'pdf-upgrade-pack')
  off.release()
  // An outside blocker (a slot reserved by a promotion that outlived its request) also blocks.
  await assert.rejects(waitForPromotionMemoryHeadroom({ config: { ...config, waitMs: 10, pollMs: 5 }, sample: room,
    heavy: 'pdf-upgrade-pack', blocked: () => 'publication', ...clock() }), error => error.memory.blockedBy === 'publication')
  assert.equal(heavyWorkHolder(), null)
})

test('BUB-755: a finalize waits for a publication in hand, none starts under it, and a busy server never costs an upload', async () => {
  const publication = await waitForPromotionMemoryHeadroom({ config: null, heavy: 'publication' })
  let t = 0
  const release = await finalizeTurn({ now: () => t, sleep: async ms => { t += ms; if (t >= 6_000) publication.release() } })
  assert.deepEqual([t, heavyWorkHolder()], [6_000, 'finalize'])
  await assert.rejects(waitForPromotionMemoryHeadroom({ config: null, heavy: 'publication', ...clock() }), error => error.memory.blockedBy === 'finalize')
  release()
  assert.equal(heavyWorkHolder(), null)
  // A build that holds the lock for longer: the finalize goes on, and leaves the other's lock alone.
  const build = await waitForPromotionMemoryHeadroom({ config: null, heavy: 'pdf-upgrade-pack' })
  const c = clock()
  const without = await finalizeTurn(c)
  assert.equal(c.now(), 120_000)
  without()
  assert.equal(heavyWorkHolder(), 'pdf-upgrade-pack')
  build.release()
})

test('BUB-767: behind a paper built on the server a finalize waits longer, and what it waited for is written down', async () => {
  const run = async (kind, releaseAt, next = null) => {
    let t = 0, asked = 0, seen
    const hold = async what => (await waitForPromotionMemoryHeadroom({ config: null, heavy: what })).release
    let release = await hold(kind)
    const mine = await finalizeTurn({ now: () => { assert.ok(++asked < 1_000, 'goes round without waiting'); return t }, log: entry => { seen = entry }, sleep: async ms => {
      t += ms
      if (t >= releaseAt) { release(); if (next && releaseAt < 1e6) { release = await hold(next); releaseAt = 1e6 } }
    } }).finally(() => { if (seen === undefined) release() })
    mine(); release()
    assert.equal(heavyWorkHolder(), null)
    return seen
  }
  assert.deepEqual(await run('change-sheet', 180_000), { ev: 'finalize-turn', waitedMs: 180_000, behind: 'change-sheet', heldBy: null, unlocked: false })
  assert.deepEqual(await run('change-sheet', 1e9), { ev: 'finalize-turn', waitedMs: 220_000, behind: 'change-sheet', heldBy: 'change-sheet', unlocked: true })
  assert.deepEqual(await run('publication', 1e9), { ev: 'finalize-turn', waitedMs: 120_000, behind: 'publication', heldBy: 'publication', unlocked: true })
  // A build that took the lock while this one waited behind a publication.
  assert.equal((await run('publication', 60_000, 'change-sheet')).waitedMs, 220_000)
  let quiet = true
  ;(await finalizeTurn({ log: () => { quiet = false } }))()
  assert.equal(quiet, true)
})

test('BUB-755: both routes that run the finalize process hold the lock, and let go when it fails', async () => {
  const held = []
  const work = async () => { held.push(heavyWorkHolder()); throw Object.assign(new Error('no'), { code: 'IMPORT_REVIEW_NOT_FOUND', status: 404 }) }
  const routes = createImportReviewRoutes({ getStore: () => ({ finalizeUploadedRevision: work, confirmUploadedOcrRevision: work }), agentToken: 'token' })
  for (const url of ['/api/import-agent-reviews/revisions/rev-a/finalize', '/api/import-agent-reviews/papers/paper-a/revisions/rev-a/proofread-ocr']) {
    const route = routes.find(entry => entry.method === 'POST' && entry.pattern.test(url))
    let status = null
    await route.handle({ request: { headers: { authorization: 'Bearer token' } }, response: { setHeader() {}, getHeader() {} }, match: route.pattern.exec(url), url: new URL(url, 'http://local'),
      context: { session: { accountKind: 'import_agent', username: 'importer' }, readJsonBody: async () => ({}), sendJson: (_response, code) => { status = code } } })
    assert.deepEqual([status, heavyWorkHolder()], [404, null], url)
  }
  assert.deepEqual(held, ['finalize', 'finalize'])
})

test('page cache does not count: only anon against memory.high minus reserve and cache floor', () => {
  assert.equal(promotionMemoryHeadroom({ highBytes: high, anonBytes: 1461 * MB }, config).ok, true)
  const tight = promotionMemoryHeadroom({ highBytes: high, anonBytes: 1900 * MB }, config)
  assert.equal(tight.ok, false)
  assert.equal(tight.limitMb, 1461)
})

test('enough room: no wait and no log', async () => {
  const logs = []
  const result = await waitForPromotionMemoryHeadroom({ config, ...clock(), log: e => logs.push(e),
    sample: () => ({ highBytes: high, anonBytes: 1000 * MB }) })
  assert.equal(result.ok, true)
  assert.equal(result.waitedMs, 0)
  assert.deepEqual(logs, [])
})

test('the 2026-12-17 overlap waits until finalize memory falls back, then proceeds', async () => {
  const readings = [1900, 1700, 1500, 1300].map(mb => ({ highBytes: high, anonBytes: mb * MB }))
  const logs = []
  const result = await waitForPromotionMemoryHeadroom({ config, ...clock(), log: e => logs.push(e.ev),
    sample: () => readings.shift() })
  assert.equal(result.ok, true)
  assert.equal(result.waitedMs, 6_000)
  assert.deepEqual(logs, ['promotion-memory-wait', 'promotion-memory-ready'])
})

test('memory that never falls back refuses the publication as a retryable 503 within the budget', async () => {
  const logs = []
  const c = clock()
  await assert.rejects(waitForPromotionMemoryHeadroom({ config, ...c, log: e => logs.push(e.ev),
    sample: () => ({ highBytes: high, anonBytes: 2000 * MB }) }), error => {
    assert.equal(error.code, 'IMPORT_REVIEW_PROMOTION_MEMORY_BUSY')
    assert.equal(error.status, 503)
    assert.equal(error.retryable, true)
    return true
  })
  assert.equal(c.now(), 10_000)
  assert.deepEqual(logs, ['promotion-memory-wait', 'promotion-memory-refused'])
})

test('EQB_PROMOTION_MEMORY_GATE=off disables it; out-of-range settings fall back to defaults', async () => {
  assert.equal(promotionMemoryGateConfig({ EQB_PROMOTION_MEMORY_GATE: 'off' }), null)
  const result = await waitForPromotionMemoryHeadroom({ config: null, sample: () => { throw new Error('not read') } })
  assert.equal(result.skipped, true)
  assert.equal(promotionMemoryGateConfig({ EQB_PROMOTION_MEMORY_RESERVE_MB: '-5' }).reserveMb, 800)
  assert.equal(promotionMemoryGateConfig({ EQB_PROMOTION_MEMORY_RESERVE_MB: '600' }).reserveMb, 600)
})
