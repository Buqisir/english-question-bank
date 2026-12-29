// The heap of the site process is collected before its garbage piles up (BUB-774), in its workers too.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import test from 'node:test'
import { promisify } from 'node:util'
import { collectEarly } from './startMemoryAccounting.mjs'

test('collected at 40 percent growth unless the setting says otherwise; 0 leaves it to V8', () => {
  for (const [env, percent] of [[{}, 40], [{ EQB_HEAP_GROWING_PERCENT: '80' }, 80], [{ EQB_HEAP_GROWING_PERCENT: 'lots' }, 40], [{ EQB_HEAP_GROWING_PERCENT: '-1' }, 40], [{ EQB_HEAP_GROWING_PERCENT: '0' }, 0]]) {
    const flags = []
    assert.deepEqual(collectEarly({ ...env, MALLOC_ARENA_MAX: '2', OTHER: 'x' }, flag => flags.push(flag)), { heapGrowingPercent: percent, node: [], malloc: { MALLOC_ARENA_MAX: '2' } })
    assert.deepEqual(flags, percent ? [`--heap-growing-percent=${percent}`] : [])
  }
})

// A worker started after it keeps many small objects alive, as the site does, and lets eight times as much go by; it answers the
// most its heap held against the least, over the second half. V8 left alone answers anything from 1.6 to 5.2, so 300 is the other side.
const churn = `Promise.all([import('node:worker_threads'), import('node:v8')]).then(([{ parentPort }, v8]) => {
  const page = i => Array.from({ length: 1000 }, (_, k) => ({ id: i + k, text: 't' + k, next: { k } }))
  const live = Array.from({ length: 700 }, (_, i) => page(i)), passing = Array(100)
  let most = 0, least = Infinity
  for (let i = 0; i < 6000; i += 1) {
    passing[i % 100] = page(i)
    if (i > 3000 && i % 20 === 0) { const { used_heap_size: used } = v8.getHeapStatistics(); most = Math.max(most, used); least = Math.min(least, used) }
  }
  parentPort.postMessage(live.length && most / least)
})`
const program = `const { mainMemoryAccounting } = await import(${JSON.stringify(new URL('./startMemoryAccounting.mjs', import.meta.url).href)})
const { Worker } = await import('node:worker_threads')
new Worker(${JSON.stringify(churn)}, { eval: true }).once('message', grown => console.log(JSON.stringify({ percent: mainMemoryAccounting.heapGrowingPercent, grown })))`
const run = async env => JSON.parse((await promisify(execFile)(process.execPath, ['--input-type=module', '-e', program],
  { env: { PATH: process.env.PATH, EQB_PDF_PACK_CGROUP: 'off', ...env } })).stdout)

test('importing it is enough, and a worker started afterwards follows', async t => {
  const [early, late] = await Promise.all([run({}), run({ EQB_HEAP_GROWING_PERCENT: '300' })])
  t.diagnostic(JSON.stringify([early, late]))
  assert.deepEqual([early.percent, late.percent], [40, 300])
  assert.ok(early.grown < 3.2 && late.grown > 3.6, JSON.stringify([early, late]))
})
