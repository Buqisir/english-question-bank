// 小海湾的碰巧（BUB-574）：鲸、四叶草、昙花、海石竹各自的条件，以及不满足时什么都不发。
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { ensureKeepsakesShape, grantClam, grantKeepsake, grantKeepsakeSafely, grantReadingFinds, listKeepsakes } from './keepsakes.mjs'
import { isEvening, isSeaAnimalArticle, moonflowerGrantFor, readingFindsFor } from './luckyFinds.mjs'
import { ensureVocabularyNotebookShape } from '../vocabulary-notebook/store.mjs'

const timeZone = 'America/Los_Angeles'
const at = (day, hour = 20) => new Date(Date.parse(`${day}T00:00:00Z`) + (hour + 8) * 3600_000) // 冬令时：本地 = UTC-8
const WHALES = 'Humpback whales travel far across the ocean. A whale sings, other whales answer, and dolphins follow the whales along the coast.'

function freshDb() {
  const db = new DatabaseSync(':memory:')
  ensureKeepsakesShape(db)
  ensureVocabularyNotebookShape(db)
  return db
}
const kinds = db => db.prepare('SELECT kind FROM keepsakes ORDER BY occurred_at, rowid').all().map(row => row.kind)
const place = (over = {}) => ({ paperId: 'paper-b', paperTitle: '2024 全国甲卷', groupId: 'group:b:reading-c', text: () => '', entryIds: () => new Set(), inSyllabus: () => true, ...over })

test('sea-animal article: several animals and the sea, not one passing mention or an AI called lobster', () => {
  assert.equal(isSeaAnimalArticle(WHALES), true)
  assert.equal(isSeaAnimalArticle('She saw a whale once. The ocean was blue.'), false)
  assert.equal(isSeaAnimalArticle('Lobster is an AI agent. People raise lobsters. Lobsters work. Lobsters rest by the sea and the ocean.'), false)
  assert.equal(isSeaAnimalArticle(undefined), false)
})

test('moonflower: three weeks away, back in the evening, once', () => {
  const db = freshDb()
  grantKeepsake(db, 'u1', { kind: 'stone', sourceKey: 'first-visit' }, { now: at('2026-11-20', 10), timeZone })
  assert.equal(moonflowerGrantFor(db, 'u1', { now: at('2026-12-10'), timeZone }), null, 'twenty days')
  assert.equal(moonflowerGrantFor(db, 'u1', { now: at('2026-12-11', 15), timeZone }), null, 'afternoon')
  assert.equal(moonflowerGrantFor(db, 'u1', { now: at('2026-12-11', 23.5), timeZone }), null, 'too late at night')
  assert.equal(moonflowerGrantFor(db, 'u2', { now: at('2026-12-11'), timeZone }), null, 'never been here')
  // 回来第一件事是收词，也要在记下这件事之前看到他隔了多久。
  grantKeepsakeSafely(db, 'u1', { kind: 'word', sourceKey: 'word:2026-12-11' }, { now: at('2026-12-11'), timeZone })
  assert.deepEqual(kinds(db), ['stone', 'moonflower', 'word'])
  grantKeepsakeSafely(db, 'u1', { kind: 'word', sourceKey: 'word:2027-02-01' }, { now: at('2027-02-01'), timeZone })
  assert.equal(kinds(db).filter(kind => kind === 'moonflower').length, 1)
  const plant = listKeepsakes(db, 'u1', { now: at('2026-12-11'), timeZone }).plants.find(item => item.kind === 'moonflower')
  assert.deepEqual([plant.species, plant.day, plant.found], ['epiphyllum', '2026-11-20', '2026-12-11'])
})

test('someone else using a set is not the learner coming back', () => {
  const db = freshDb()
  grantKeepsake(db, 'u1', { kind: 'stone', sourceKey: 'first-visit' }, { now: at('2026-11-01'), timeZone })
  grantKeepsakeSafely(db, 'u1', { kind: 'starfish', sourceKey: 'starfish:1' }, { now: at('2026-12-11'), timeZone })
  assert.deepEqual(kinds(db), ['stone', 'starfish'])
  assert.ok(moonflowerGrantFor(db, 'u1', { now: at('2026-12-12'), timeZone }))
})

test('evening follows the local clock', () => {
  assert.equal(isEvening(at('2026-12-11', 19), timeZone), true)
  assert.equal(isEvening(at('2026-12-11', 19), 'Asia/Shanghai'), false)
})

test('whale: once per article', () => {
  const db = freshDb()
  const [grant] = readingFindsFor(db, 'u1', place({ text: () => WHALES }), { now: at('2026-12-11') })
  assert.equal(grant.kind, 'whale')
  assert.equal(grantKeepsake(db, 'u1', grant, { now: at('2026-12-11'), timeZone }).granted, true)
  assert.deepEqual(readingFindsFor(db, 'u1', place({ text: () => WHALES }), { now: at('2026-12-20') }), [])
  assert.deepEqual(listKeepsakes(db, 'u1', { now: at('2026-12-20'), timeZone }).finds, [{ kind: 'whale', day: '2026-12-11' }])
})

function saveWord(db, userId, entryId, headword, paperId, createdAt) {
  db.prepare(`INSERT INTO vocabulary_notebook_words (id, user_id, word_key, entry_id, headword, created_at, updated_at, last_added_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(`${userId}-${entryId}`, userId, entryId, entryId, headword, createdAt, createdAt, createdAt)
  db.prepare(`INSERT INTO vocabulary_notebook_occurrences (id, user_id, word_id, paper_id, paper_title, group_id, group_label, sentence_text, sentence_digest, surface, policy_version, created_at, updated_at)
    VALUES (?, ?, ?, ?, '', 'g', '', '', ?, ?, 'v', ?, ?)`).run(`o-${userId}-${entryId}`, userId, `${userId}-${entryId}`, paperId, entryId, headword, createdAt, createdAt)
}

test('clover: an old syllabus word met again in another paper, in about one passage out of six', () => {
  const now = at('2026-12-11')
  const db = freshDb()
  const passages = Array.from({ length: 300 }, (_, i) => place({ groupId: `group:b:${i}`, entryIds: () => new Set(['w:wander']) }))
  const found = (options = {}) => passages.map(item => readingFindsFor(db, 'u1', { ...item, ...options }, { now })).flat()
  assert.equal(found().length, 0, 'nothing saved yet')
  saveWord(db, 'u1', 'w:wander', 'wander', 'paper-a', at('2026-11-20').toISOString())
  assert.equal(found().length, 0, 'saved three weeks ago')
  db.exec("UPDATE vocabulary_notebook_occurrences SET created_at = '2026-11-01T00:00:00.000Z'")
  const hits = found()
  assert.ok(hits.length > 30 && hits.length < 75, `${hits.length}/300`)
  assert.equal(hits[0].detail.word, 'wander')
  assert.deepEqual(found().length, hits.length, 'the same passage always answers the same')
  assert.equal(found({ inSyllabus: () => false }).length, 0, 'off-syllabus words do not count')
  assert.equal(found({ paperId: 'paper-a' }).length, 0, 'same paper does not count')
  assert.equal(found({ entryIds: () => new Set(['w:other']) }).length, 0)
  grantKeepsake(db, 'u1', hits[0], { now, timeZone })
  assert.equal(found().length, 0, 'one clover each')
  assert.equal(listKeepsakes(db, 'u1', { now, timeZone }).items[0].detail.word, 'wander')
})

test('thrift: a mistake from over a month ago put right, once', () => {
  const db = freshDb()
  const clam = (n, wrongAt) => ({ kind: 'clam', sourceKey: `clam:p:${n}`, paperId: 'p', groupId: 'g', questionId: `${n}`, detail: { paperTitle: 'x', label: 'y' }, dailyLimit: 1, wrongAt })
  grantClam(db, 'u1', clam(1, at('2026-11-20').toISOString()), { now: at('2026-12-11'), timeZone })
  assert.deepEqual(kinds(db), ['clam'])
  grantClam(db, 'u1', clam(2, at('2026-11-05').toISOString()), { now: at('2026-12-12'), timeZone })
  grantClam(db, 'u1', clam(3, at('2026-11-05').toISOString()), { now: at('2026-12-13'), timeZone })
  assert.deepEqual(kinds(db), ['clam', 'clam', 'thrift', 'clam'])
})

test('saving a word grants through the request, and a failing check never reaches the learner', () => {
  const db = freshDb()
  const context = { openUserDatabase: () => ({ prepare: sql => db.prepare(sql), exec: sql => db.exec(sql), close() {} }) }
  const request = { headers: { 'x-eqb-time-zone': timeZone } }
  grantReadingFinds(context, request, 'u1', place({ text: () => WHALES }), { now: at('2026-12-10') })
  assert.deepEqual(kinds(db), ['whale'])
  grantReadingFinds(context, request, 'u1', place({ groupId: 'group:b:reading-d', text: () => { throw new Error('gone') } }), { now: at('2026-12-11') })
  assert.deepEqual(kinds(db), ['whale'])
})
