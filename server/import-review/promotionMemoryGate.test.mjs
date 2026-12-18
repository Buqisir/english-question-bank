// BUB-532: a publication waits for the API's anonymous memory to leave room for
// one promotion process before it reserves a slot.
import assert from 'node:assert/strict'
import test from 'node:test'
import { promotionMemoryGateConfig, promotionMemoryHeadroom, readCgroupMemory,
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
  assert.deepEqual(readCgroupMemory({ read }), { highBytes: high, anonBytes: 1200 * MB })
  files['/sys/fs/cgroup/system.slice/eqb.service/memory.high'] = 'max\n'
  assert.equal(readCgroupMemory({ read }), null)
  assert.equal(readCgroupMemory({ read: () => { throw new Error('ENOENT') } }), null)
  assert.equal(promotionMemoryHeadroom(null, config).skipped, true)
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
