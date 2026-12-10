#!/usr/bin/env node
// 小海湾（K2，2026-12-10）：shared/keepsakes/cove.mjs 的花品种、种子随机数、日历日号，
// 以及 app/src/shared-ui/cove/coveObjects.ts 和品牌定稿物件一致（scripts/brand/cove-objects.mjs --check）。
// 放在 scripts/ 下：CI 计划只认 scripts/*.mjs 的检查（scripts/ci-pr-plan.mjs）。
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { FLOWER_SPECIES, calendarDayNumber, flowerSpeciesIndex, hashSeed, seededOrder, seededRandom } from '../shared/keepsakes/cove.mjs'

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

test('species is stable per seed + id and covers all four', () => {
  assert.equal(flowerSpeciesIndex('u1', 7), flowerSpeciesIndex('u1', 7))
  const seen = new Set()
  for (let id = 0; id < 200; id += 1) seen.add(flowerSpeciesIndex('u1', id))
  assert.equal(seen.size, FLOWER_SPECIES.length)
})

test('different users get different species for the same id somewhere', () => {
  let differs = 0
  for (let id = 0; id < 50; id += 1) if (flowerSpeciesIndex('a', id) !== flowerSpeciesIndex('b', id)) differs += 1
  assert.ok(differs > 10)
})

test('calendar day number counts from 1970-01-01', () => {
  assert.equal(calendarDayNumber('1970-01-02'), 1)
  assert.equal(calendarDayNumber('2027-01-01') - calendarDayNumber('2026-12-31'), 1)
  assert.equal(calendarDayNumber('bad'), 0)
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
