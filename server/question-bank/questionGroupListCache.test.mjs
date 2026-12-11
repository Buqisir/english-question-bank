// BUB-477: the full question-group list is rebuilt only when the bank changes.
import assert from 'node:assert/strict'
import { closeSync, mkdtempSync, openSync, rmSync, statSync, utimesSync, writeSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { createQuestionGroupListCache, personalizeQuestionGroupCards } from './questionGroupListCache.mjs'

function withBank(journalMode, run) {
  const root = mkdtempSync(path.join(tmpdir(), 'qg-cache-'))
  const file = path.join(root, 'bank.sqlite')
  const db = new DatabaseSync(file)
  db.exec(`PRAGMA journal_mode = ${journalMode}; CREATE TABLE t (v INTEGER)`)
  try { return run(db, file) } finally { db.close(); rmSync(root, { recursive: true, force: true }) }
}

for (const journalMode of ['WAL', 'DELETE']) {
  test(`every bank write rebuilds the list (${journalMode})`, () => withBank(journalMode, (db, file) => {
    let builds = 0
    const cache = createQuestionGroupListCache({ files: [file, `${file}-wal`] })
    const read = () => cache.read('reader', () => ({ value: [++builds] }))
    assert.deepEqual(read(), { value: [1], hit: false, meta: null })
    assert.equal(read().hit, true)
    for (let i = 0; i < 20; i++) {
      // Back-to-back writes, well inside one mtime tick.
      db.prepare('INSERT INTO t VALUES (?)').run(i)
      const after = read()
      assert.equal(after.hit, false, `write ${i} is seen`)
      assert.equal(after.value[0], builds)
      assert.equal(read().hit, true)
    }
  }))
}

test('a WAL restarted by a checkpoint at the same size and mtime is still seen', () => withBank('WAL', (db, file) => {
  db.prepare('INSERT INTO t VALUES (1)').run()
  const wal = `${file}-wal`
  let builds = 0
  const cache = createQuestionGroupListCache({ files: [file, wal] })
  const read = () => cache.read('reader', () => ({ value: ++builds }))
  utimesSync(wal, 1_000_000, 1_000_000) // whole seconds, so the mtime can be put back exactly
  read()
  assert.equal(read().hit, true)
  // A restarted WAL keeps its length but gets a new checkpoint sequence and salts (bytes 12–23).
  const { size } = statSync(wal)
  const fd = openSync(wal, 'r+')
  try { writeSync(fd, Buffer.from('0123456789ab'), 0, 12, 12) } finally { closeSync(fd) }
  utimesSync(wal, 1_000_000, 1_000_000)
  assert.equal(statSync(wal).size, size)
  assert.equal(read().hit, false)
}))

test('visibility classes are separate; an unchanged bank never rebuilds; capacity is bounded', () => withBank('WAL', (db, file) => {
  const cache = createQuestionGroupListCache({ files: [file], maxEntries: 2 })
  const staff = cache.read('staff', () => ({ value: 'staff', meta: { staffRead: true } }))
  assert.equal(cache.read('reader', () => ({ value: 'reader' })).value, 'reader')
  assert.deepEqual(cache.read('staff', () => assert.fail('cached')), { ...staff, hit: true })
  assert.equal(cache.read('reader', () => assert.fail('cached')).value, 'reader')
  cache.read('other', () => ({ value: 'x' }))
  assert.equal(cache.size(), 2)
  cache.clear()
  assert.equal(cache.read('reader', () => ({ value: 'after clear' })).hit, false)
}))

test('personalizing matches building with the draft context', () => {
  const cards = [
    { id: 'g1', draftPaperButtonState: 'add', canAddToDraftPaper: true, currentDraftPaperId: null },
    { id: 'g2', draftPaperButtonState: 'disabled', canAddToDraftPaper: false, currentDraftPaperId: null },
    { id: 'g3', draftPaperButtonState: 'disabled', canAddToDraftPaper: false, currentDraftPaperId: null },
  ]
  assert.equal(personalizeQuestionGroupCards(cards, { currentDraftPaperId: null, groupIds: new Set() }), cards)
  const out = personalizeQuestionGroupCards(cards, { currentDraftPaperId: 'd1', groupIds: new Set(['g1', 'g3']) })
  assert.deepEqual(out, [
    { id: 'g1', draftPaperButtonState: 'in_current_draft', canAddToDraftPaper: false, currentDraftPaperId: 'd1' },
    { id: 'g2', draftPaperButtonState: 'disabled', canAddToDraftPaper: false, currentDraftPaperId: 'd1' },
    { id: 'g3', draftPaperButtonState: 'in_current_draft', canAddToDraftPaper: false, currentDraftPaperId: 'd1' },
  ])
  assert.equal(cards[0].draftPaperButtonState, 'add', 'the cached cards are never changed')
})
