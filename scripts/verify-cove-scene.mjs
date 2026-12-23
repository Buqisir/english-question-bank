#!/usr/bin/env node
// 小海湾花田（BUB-574）：shared/keepsakes/coveField.mjs 的种花、添肥、撒种规则，花种不重样、不因名单改动换种，种子随机数，
// 以及 app/src/shared-ui/cove/coveObjects.ts 和品牌定稿物件一致（scripts/brand/cove-objects.mjs --check）。
// 放在 scripts/ 下：CI 计划只认 scripts/*.mjs 的检查（scripts/ci-pr-plan.mjs）。
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { hashSeed, seededOrder, seededRandom } from '../shared/keepsakes/cove.mjs'
import { FIELD_KINDS, FIELD_SPECIES, FOUND_PLANTS, coveField, fieldSpecies } from '../shared/keepsakes/coveField.mjs'

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

const PINNED = [
  'cantuta kpaw adey azalea cosmos platycodon protea siam hydrangea tulip',
  'dandelion kpaw siam balsam sunflower platycodon orchid amaranth cosmos cantuta'
]
const event = (kind, day, id = `${kind}-${day}`) => ({ id, kind, day, occurredAt: `${day}T20:00:00.000Z` })
const dayAfter = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10)

test('one plant per kind; later days feed it, once a day, whatever the order they arrive in', () => {
  const items = [event('word', '2026-12-03'), event('stone', '2026-12-01'), event('word', '2026-12-03', 'again'), event('word', '2026-12-05'), event('kelp', '2026-12-05')]
  const plants = coveField('seed-a', items)
  assert.deepEqual(plants.map(plant => [plant.kind, plant.day, plant.feeds]), [['stone', '2026-12-01', []], ['word', '2026-12-03', ['2026-12-05']]])
  assert.deepEqual(coveField('seed-a', [...items].reverse()), plants)
})

test('later events never change plants that are already there', () => {
  const before = coveField('seed-a', [event('stone', '2026-12-01'), event('flower', '2026-12-02')])
  const after = coveField('seed-a', [event('stone', '2026-12-01'), event('flower', '2026-12-02'), event('clam', '2026-12-09')])
  assert.deepEqual(after.slice(0, 2), before)
})

test('fed for 15 and 31 days, a plant sows a small one of its own kind nearby', () => {
  const items = Array.from({ length: 40 }, (_, i) => event('listen', dayAfter('2026-09-01', i)))
  const plants = coveField('seed-a', items)
  assert.deepEqual(plants.map(plant => plant.parent), [null, 'listen', 'listen'])
  assert.equal(new Set(plants.map(plant => plant.species)).size, 1)
  assert.equal(plants[0].feeds.length, 31)
})

test('nobody gets the same flower twice in one round, and people differ', () => {
  const everyKind = seed => FIELD_KINDS.map(kind => fieldSpecies(seed, kind))
  const seen = new Set()
  for (let i = 0; i < 60; i += 1) {
    const mine = everyKind(`user-${i}`)
    assert.equal(new Set(mine).size, FIELD_KINDS.length)
    mine.forEach(species => seen.add(species))
  }
  assert.equal(seen.size, FIELD_SPECIES.length)
  assert.notDeepEqual(everyKind('user-1'), everyKind('user-2'))
})

// 品种由「种子 + 种类下标 + 名单」算出来，不存。名单中间插一个、换个顺序，老用户坡上的花就全变了，所以把几个人的钉在这里。
test('flowers people already have stay the same (append to the lists only)', () => {
  assert.deepEqual(['00000001', 'a1b2c3d4'].map(seed => FIELD_KINDS.slice(0, 10).map(kind => fieldSpecies(seed, kind)).join(' ')), PINNED)
})

test('every flower on the list can be drawn', () => {
  for (const species of [...FIELD_SPECIES, ...Object.values(FOUND_PLANTS).map(plant => plant.species)]) assert.ok(existsSync(path.join(rootDir, `app/src/shared-ui/cove/field/species/${species}.js`)), species)
})

test('lucky plants are already grown when found, never fed, and never move or change the others', () => {
  const mine = [event('stone', '2026-12-01'), event('word', '2026-12-03')]
  const lucky = [event('moonflower', '2026-12-30'), event('clover', '2026-12-30'), event('clover', '2027-01-30')]
  const plants = coveField('seed-a', [...mine, ...lucky])
  assert.deepEqual(plants.filter(plant => !plant.found), coveField('seed-a', mine))
  assert.deepEqual(plants.filter(plant => plant.found).map(plant => [plant.species, plant.day, plant.found, plant.feeds.length]).sort(),
    [['clover', '2026-12-21', '2026-12-30', 0], ['epiphyllum', '2026-12-09', '2026-12-30', 0]])
  for (const { species } of Object.values(FOUND_PLANTS)) assert.ok(!FIELD_SPECIES.includes(species), 'lucky species stay out of the random list')
})

test('only seedlings a lupine sows itself can be white, about one in three', () => {
  let sown = 0; let white = 0
  for (let i = 0; i < 1200; i += 1) {
    const plants = coveField(`user-${i}`, Array.from({ length: 34 }, (_, n) => event('listen', dayAfter('2026-09-01', n))))
    for (const plant of plants) {
      if (plant.white) assert.ok(plant.parent && plant.species === 'lupine')
      if (plant.parent && plant.species === 'lupine') { sown += 1; if (plant.white) white += 1 }
    }
  }
  assert.ok(sown > 60 && white / sown > 0.2 && white / sown < 0.47, `${white}/${sown}`)
})

test('seeded helpers are deterministic', () => {
  assert.equal(hashSeed('x', 1), hashSeed('x', 1))
  assert.notEqual(hashSeed('x', 1), hashSeed('x', 2))
  const a = seededRandom(5); const b = seededRandom(5)
  assert.equal(a(), b())
  const order = seededOrder(9, 10)
  assert.deepEqual([...order].sort((x, y) => x - y), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9])
  assert.deepEqual(order, seededOrder(9, 10))
})

test('cove objects match the brand objects', () => {
  const result = spawnSync(process.execPath, ['scripts/brand/cove-objects.mjs', '--check'], { cwd: rootDir, encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr || result.stdout)
})

// —— 2026-12-23 推前审查补的几条 ——

test('an overview cached before the hillside, or sent by the old server, never reaches the painter', async () => {
  const saved = new Map([
    ['eqb.my-space.overview.v2:u1', JSON.stringify({ schemaVersion: 1, today: { rows: [] }, shelf: {}, cove: { coveSeed: 's', today: '2026-12-22', recent: [], freshIds: [] } })],
  ])
  const oldServer = { schemaVersion: 1, today: { rows: [] }, shelf: {}, items: [], cove: { coveSeed: 's', today: '2026-12-22', recent: [], freshIds: [] } }
  const before = { window: globalThis.window, fetch: globalThis.fetch }
  globalThis.window = { localStorage: { getItem: key => saved.get(key) ?? null, setItem: (key, value) => saved.set(key, value), removeItem: key => saved.delete(key) } }
  globalThis.fetch = async () => new Response(JSON.stringify(oldServer), { status: 200, headers: { 'content-type': 'application/json' } })
  try {
    const { fetchMySpaceOverview, readCachedOverview } = await import('../app/src/services/mySpaceOverview.ts')
    const { readKeepsakes } = await import('../app/src/features/cove/coveApi.ts')
    assert.equal(readCachedOverview('u1'), null)
    assert.equal(saved.size, 0, 'the retired copy is removed')
    assert.equal((await fetchMySpaceOverview()).cove, undefined)
    const list = await readKeepsakes()
    assert.deepEqual([list.plants, list.pool, list.finds], [[], [], []])
  } finally {
    Object.assign(globalThis, before)
  }
})

test('a batch that saved no word plants nothing', async () => {
  const { keepWord } = await import('../server/vocabulary-notebook/routes.mjs')
  let opened = 0
  const context = { openUserDatabase() { opened += 1; throw new Error('not here') } }
  const failed = { results: [{ index: 0, error: { code: 'NOTEBOOK_REQUEST_INVALID' } }] }
  assert.equal(await keepWord({ headers: {} }, context, 'u1', async () => failed), failed)
  assert.equal(opened, 0)
})
