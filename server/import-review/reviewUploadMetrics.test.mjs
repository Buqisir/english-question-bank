// BUB-492: import-review phase metrics name the running phase in loop-stall lines and log each phase's own
// main-thread CPU and disk reads, so a slow finalize shows which phase held the loop and why.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { captureLogLines, mainThreadUsage, startEventLoopMonitor } from '../observability.mjs'
import { reviewUploadMetrics } from './reviewUploadMetrics.mjs'

const busy = ms => { const end = performance.now() + ms; while (performance.now() < end) { /* hold the loop */ } }
const quiet = () => {
  const originalInfo = console.info
  console.info = () => {}
  return () => { console.info = originalInfo }
}

test('each phase logs its own main-thread share and closes over total time', async () => {
  const restore = quiet()
  try {
    const metrics = {}
    const timer = reviewUploadMetrics('finalize', { revisionId: 'rev-test' }, ['status', 'projection', 'inventory'], metrics)
    timer.phase('projection')
    busy(120)
    timer.phase('inventory')
    await new Promise(resolve => setTimeout(resolve, 30))
    timer.finish()
    assert.deepEqual(Object.keys(metrics.mainThread), ['status', 'projection', 'inventory'])
    if (mainThreadUsage()) {
      assert.ok(metrics.mainThread.projection.cpuMs >= 60, `busy phase CPU ${metrics.mainThread.projection.cpuMs} ms`)
      assert.ok(metrics.mainThread.inventory.cpuMs < 60, `idle phase CPU ${metrics.mainThread.inventory.cpuMs} ms`)
      for (const share of Object.values(metrics.mainThread)) assert.ok(Number.isFinite(share.readKb) && share.readKb >= 0)
    }
    const sum = Object.values(metrics.durationsMs).reduce((total, value) => total + value, 0)
    assert.ok(Math.abs(sum - metrics.totalMs) < 0.001)
  } finally { restore() }
})

test('a stall inside a phase names that phase', async () => {
  const restore = quiet()
  const stalls = []
  const release = captureLogLines(line => { if (line.includes('"loop-stall"')) stalls.push(JSON.parse(line)) })
  const stopMonitor = startEventLoopMonitor({ thresholdMs: 50, intervalMs: 10, summaryMs: 60_000 })
  try {
    const timer = reviewUploadMetrics('finalize', { revisionId: 'rev-stall' }, ['status', 'transactionAndPreview'])
    await new Promise(resolve => setTimeout(resolve, 30))
    timer.phase('transactionAndPreview')
    busy(150)
    await new Promise(resolve => setTimeout(resolve, 40))
    timer.finish()
  } finally {
    stopMonitor(); release(); restore()
  }
  const named = stalls.filter(stall => JSON.stringify(stall).includes('review-finalize:transactionAndPreview'))
  assert.ok(named.length >= 1, `stalls: ${JSON.stringify(stalls).slice(0, 400)}`)
})
