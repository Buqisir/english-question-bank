// BUB-476: production hashes the renderer tree once, off the main thread when ready() runs first.
import assert from 'node:assert/strict'
import test from 'node:test'
import { rendererBuildIdProvider } from './rendererBuildIdProvider.mjs'

test('ready() fills the value from the async hash; the sync getter then never hashes', async () => {
  let sync = 0, async_ = 0
  const provider = rendererBuildIdProvider({ production: true, compute: () => `sha256:sync-${++sync}`,
    computeAsync: async () => `sha256:async-${++async_}` })
  assert.equal(provider.isReady(), false)
  const [first, second] = await Promise.all([provider.ready(), provider.ready()])
  assert.equal(first, 'sha256:async-1')
  assert.equal(second, 'sha256:async-1', 'one hash per process')
  assert.equal(provider(), 'sha256:async-1')
  assert.equal(provider.isReady(), true)
  assert.equal(sync, 0)
})

test('the sync getter still works first, and ready() then reuses its value', async () => {
  let sync = 0
  const provider = rendererBuildIdProvider({ production: true, compute: () => `sha256:sync-${++sync}`,
    computeAsync: async () => 'sha256:async' })
  assert.equal(provider(), 'sha256:sync-1')
  assert.equal(await provider.ready(), 'sha256:sync-1')
})

test('a failed async hash can be retried and leaves the sync fallback', async () => {
  let attempts = 0
  const provider = rendererBuildIdProvider({ production: true, compute: () => 'sha256:sync',
    computeAsync: async () => { if (++attempts === 1) throw new Error('worker failed'); return 'sha256:async' } })
  await assert.rejects(provider.ready(), /worker failed/)
  assert.equal(await provider.ready(), 'sha256:async')
})

test('explicit and development ids are unchanged', () => {
  assert.equal(rendererBuildIdProvider({ explicitBuildId: 'build-x', production: true, compute: () => 'x' }), 'build-x')
  const development = rendererBuildIdProvider({ production: false, compute: () => 'dev' })
  assert.equal(development(), 'dev')
  assert.equal(development.ready, undefined)
})
