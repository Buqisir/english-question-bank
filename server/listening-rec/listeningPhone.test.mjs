// 手机听力（BUB-648）：「练会了」的口径、找题、材料长短。
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { ensureListeningAttemptsShape, recordAttemptBatch } from './attempts.mjs'
import { findMaterials } from './finder.mjs'
import { materialLength } from './labelStore.mjs'
import { mistakeBook } from './mistakeBook.mjs'

const LA = 'America/Los_Angeles'

function learner() {
  const db = new DatabaseSync(':memory:')
  ensureListeningAttemptsShape(db)
  const answer = (at, correct, { number = 1, marked = false, revealed = null, choice = correct ? 'C' : 'A' } = {}) => recordAttemptBatch(db, 'u1', [{
    paperId: 'p1', groupId: 'g', questionId: `question:listening:${number}`, segmentId: 's1', sourceAssetVersion: 1, choice, correct, marked,
  }], { now: at, session: { id: randomUUID(), entry: 'mistakes', paperId: 'p1', unitId: 's1', revealed } })
  const read = (now, timeZone = LA) => mistakeBook(db, 'u1', { now: new Date(now), timeZone })
  return { db, answer, read }
}

test('mastered needs a right answer on a later local day; a new mistake brings it back', () => {
  const { answer, read } = learner()
  answer('2026-12-10T20:00:00.000Z', false)
  assert.deepEqual(read('2026-12-10T21:00:00Z').open.map(item => [item.state, item.due]), [['wrong', false]])
  answer('2026-12-10T22:00:00.000Z', true)
  assert.deepEqual(read('2026-12-10T23:00:00Z').open.map(item => [item.state, item.due, item.choice]), [['again', false, 'A']], 'right the same day: not yet, and it still shows the wrong choice')
  assert.deepEqual(read('2026-12-12T20:00:00Z').open.map(item => [item.state, item.due]), [['again', true]], 'two days later it is due')
  answer('2026-12-12T20:00:00.000Z', true)
  const done = read('2026-12-12T21:00:00Z')
  assert.deepEqual([done.open.length, done.mastered.map(item => item.masteredAt)], [0, ['2026-12-12T20:00:00.000Z']])
  answer('2026-12-13T20:00:00.000Z', false)
  assert.deepEqual([read('2026-12-13T21:00:00Z').open[0].state, read('2026-12-13T21:00:00Z').mastered.length], ['wrong', 0])
})

test('the day is the learner’s own day', () => {
  const { answer, read } = learner()
  // 加州 12-10 晚上 11 点错，12-11 早上 7 点对：隔天。按上海算是同一天。
  answer('2026-12-11T07:00:00.000Z', false)
  answer('2026-12-11T15:00:00.000Z', true)
  assert.equal(read('2026-12-11T15:30:00Z').mastered.length, 1)
  assert.equal(read('2026-12-11T15:30:00Z', 'Asia/Shanghai').open[0].state, 'again')
})

test('redone after seeing the review does not count; blank answers count neither way; a late resend counts by when it was answered', () => {
  const { answer, read } = learner()
  answer('2026-12-10T20:00:00.000Z', false, { marked: true, choice: null })
  answer('2026-12-12T20:00:00.000Z', true, { revealed: true })
  answer('2026-12-12T20:10:00.000Z', null, { choice: null })
  assert.deepEqual(read('2026-12-12T21:00:00Z').open.map(item => [item.state, item.marked]), [['wrong', true]])
  // 断网补发：先到的是后答的错，后到的是先答的对。
  answer('2026-12-14T20:00:00.000Z', false)
  answer('2026-12-13T20:00:00.000Z', true)
  assert.equal(read('2026-12-14T21:00:00Z').open.length, 1)
})

const material = (paperId, segmentId, { length = 'long', theme = '校园', stems = ['detail'] } = {}) => ({
  paperId, segmentId, length, topic: { themeGroup: theme, subtopic: null }, questionIds: stems.map((_, index) => `question:listening:${index}`),
  questions: stems.map(stemType => ({ stemType })),
})

test('finder: pages never repeat or skip, even when the last one shown is practised or withdrawn meanwhile', () => {
  const materials = Array.from({ length: 53 }, (_, index) => material(`p${index}`, 's1', { length: ['short', 'long', 'talk'][index % 3], theme: index % 2 ? '校园' : '旅行' }))
  const snapshot = { materials, recordingKeys: new Map([['p52|s1', 'p51|s1'], ['p51|s1', 'p51|s1']]) }
  const options = { stemType: 'detail', limit: 10, salt: 'u1' }
  const seen = []
  let after = null
  const attempted = new Set()
  const gone = new Set()
  do {
    const page = findMaterials(snapshot, { ...options, after, attempted, readable: id => !gone.has(id) })
    seen.push(...page.materials.map(item => item.paperId))
    const last = page.materials.at(-1).paperId
    if (seen.length === 10) attempted.add(`${last}|s1`)
    if (seen.length === 20) gone.add(last)
    after = page.next
  } while (after)
  assert.equal(seen.length, 52, 'one recording printed in two papers shows once')
  assert.equal(new Set(seen).size, 52)
  assert.notDeepEqual(findMaterials(snapshot, options).materials.map(item => item.paperId), findMaterials(snapshot, { ...options, salt: 'u2' }).materials.map(item => item.paperId))
})

test('finder: counts follow the other filter; practised ones are apart, also through another paper’s copy', () => {
  const snapshot = {
    materials: [material('a', 's1', { length: 'short' }), material('b', 's1', { length: 'long' }), material('c', 's1', { length: 'long', theme: '旅行' }),
      material('d', 's1', { stems: ['reason'] }), material('copy', 's1', { length: 'long', theme: '旅行' })],
    recordingKeys: new Map([['copy|s1', 'c|s1'], ['c|s1', 'c|s1']]),
  }
  const all = findMaterials(snapshot, { stemType: 'detail' })
  assert.deepEqual([all.total, all.facets.lengths, all.facets.themes], [3, { short: 1, long: 2, talk: 0 }, [{ id: '校园', count: 2 }, { id: '旅行', count: 1 }]])
  const long = findMaterials(snapshot, { stemType: 'detail', length: 'long' })
  assert.deepEqual([long.total, long.facets.lengths.short, long.facets.themes.map(item => item.count)], [2, 1, [1, 1]])
  const attempted = new Set(['copy|s1'])
  assert.deepEqual([findMaterials(snapshot, { stemType: 'detail', attempted }).total, findMaterials(snapshot, { stemType: 'detail', attempted }).otherTotal], [2, 1])
  assert.deepEqual(findMaterials(snapshot, { stemType: 'detail', attempted, seen: true }).total, 1)
})

test('material length: one question is a short conversation; otherwise by who speaks', () => {
  const many = { questionIds: ['question:listening:6', 'question:listening:7'] }
  const says = (...speakers) => ({ ...many, sentences: speakers.map(speaker => ({ speaker })) })
  assert.equal(materialLength({ questionIds: ['question:listening:9'], sentences: [{ speaker: 'M' }] }), 'short')
  assert.equal(materialLength(says('M', 'W', 'M')), 'long')
  assert.equal(materialLength(says('W', 'W')), 'talk')
  assert.equal(materialLength({ ...many, transcript: 'W: Hello.\nM: Hi.' }), 'long')
  assert.equal(materialLength({ ...many, transcript: 'Can I help you?\nYes, a ticket.' }), 'long')
  assert.equal(materialLength({ ...many, transcript: 'A big dog celebrates a big birthday.' }), 'talk')
  assert.equal(materialLength({ ...many, transcript: 'Are you ready? Welcome to the show.' }, { last: true }), 'talk')
})
