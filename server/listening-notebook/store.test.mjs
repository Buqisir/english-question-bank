// 题本整理（BUB-648）：整本重排、换题本和撤销、列表进度。
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { ensureListeningAttemptsShape, recordAttemptBatch } from '../listening-rec/attempts.mjs'
import { createListeningRecRoutes } from '../listening-rec/routes.mjs'
import { runRoutes } from '../router/index.mjs'
import { createListeningNotebookRoutes } from './routes.mjs'
import { ensureListeningNotebookDatabaseShape, listeningNotebookStore } from './store.mjs'

function fixture() {
  const db = new DatabaseSync(':memory:')
  db.exec('PRAGMA foreign_keys = ON')
  ensureListeningAttemptsShape(db)
  ensureListeningNotebookDatabaseShape(db)
  const store = listeningNotebookStore(db, 'u1')
  const pick = (number, segmentId = `s${number}`, paperId = 'p1') => ({
    source: { paperId, groupId: 'g', questionId: `question:listening:${number}`, versionName: 'v1', sourceAssetVersion: 1, publicationDigest: 'd' },
    question: { questionId: `question:listening:${number}` }, paperTitle: '甲卷', audio: segmentId ? { segmentId } : null, material: null,
  })
  const book = (name, ...numbers) => {
    const { id } = store.create(name)
    if (numbers.length) store.add(id, numbers.map(number => pick(number)))
    return id
  }
  const ids = id => store.detail(id).rows.map(row => row.id)
  const numbers = id => store.detail(id).rows.map(row => Number(row.question_id.split(':').at(-1)))
  return { db, store, pick, book, ids, numbers }
}

async function call(db, method, pathname, body, { userId = 'u1' } = {}) {
  let status = null
  let payload = null
  await runRoutes([...createListeningNotebookRoutes(), ...createListeningRecRoutes()], {
    request: { method, headers: { origin: 'http://localhost:5173', 'content-type': 'application/json' } }, response: { setHeader() {} }, url: new URL(`http://x${pathname}`),
    context: {
      session: { role: 'member', accountKind: 'human' }, resolveDataUserId: () => userId, readJsonBody: async () => body,
      openUserDatabase: () => ({ prepare: sql => db.prepare(sql), exec: sql => db.exec(sql), close() {} }),
      sendJson: (_response, code, value) => { status = code; payload = value },
    },
  })
  return { status, payload }
}

test('reorder: exact set only; removed items keep their place; another device wins', () => {
  const { store, book, ids, numbers } = fixture()
  const id = book('甲', 1, 2, 3, 4)
  const [a, b, c, d] = ids(id)
  store.remove(id, b)
  store.reorder(id, [d, a, c])
  assert.deepEqual(numbers(id), [4, 1, 3])
  store.restore(id, b)
  assert.deepEqual(numbers(id), [4, 2, 1, 3], 'the removed item comes back to the place it held')
  for (const stale of [[a, b, c], [a, b, c, randomUUID()]]) {
    assert.throws(() => store.reorder(id, stale), error => error.status === 409 && error.code === 'LISTENING_NOTEBOOK_ORDER_CONFLICT')
  }
  assert.deepEqual(numbers(id), [4, 2, 1, 3], 'a conflict changes nothing')
})

test('transfer: keeps the order, skips what the target already holds, all or nothing', () => {
  const { store, book, ids, numbers } = fixture()
  const from = book('甲', 1, 2, 3, 4)
  const to = book('乙', 9, 3)
  const [a, , c, d] = ids(from)
  const receipt = store.transfer(from, [d, c, a], { notebookId: to })
  assert.deepEqual([numbers(from), numbers(to)], [[2], [9, 3, 1, 4]], 'in the order they had, whatever order they were ticked in')
  assert.deepEqual([receipt.created, receipt.notebook.itemCount, receipt.moved.find(item => item.itemId === c).newItemId], [false, 4, null])
  for (let round = 0; round < 2; round += 1) {
    assert.deepEqual(store.undoTransfer(from, { ...receipt, notebookId: to }).deleted, false)
    assert.deepEqual([numbers(from), numbers(to)], [[1, 2, 3, 4], [9, 3]], 'undo twice is the same as once')
  }
  const before = [numbers(from), numbers(to)]
  assert.throws(() => store.transfer(from, [a, randomUUID()], { notebookId: to }), error => error.status === 409)
  assert.throws(() => store.transfer(from, [a], { notebookId: from }), error => error.status === 400)
  assert.throws(() => store.transfer(from, [a], { notebookId: randomUUID() }), error => error.status === 404)
  assert.throws(() => listeningNotebookStore(fixture().db, 'u2').transfer(from, [a], { name: '丙' }), error => error.status === 404)
  assert.deepEqual([numbers(from), numbers(to)], before)
})

test('transfer into a new notebook: undo deletes it only when nothing else is in it', () => {
  const { db, store, book, ids, numbers, pick } = fixture()
  const from = book('甲', 1, 2, 3)
  const undo = receipt => store.undoTransfer(from, { notebookId: receipt.notebook.id, created: receipt.created, moved: receipt.moved })
  const first = store.transfer(from, ids(from).slice(0, 2), { name: '新本' })
  assert.equal(first.created, true)
  assert.equal(undo(first).deleted, true)
  assert.deepEqual(numbers(from), [1, 2, 3])
  assert.equal(undo(first).deleted, false, 'again: nothing left to do, no error')
  assert.equal(store.list().length, 1)

  const second = store.transfer(from, ids(from).slice(0, 1), { name: '新本' })
  store.add(second.notebook.id, [pick(8)])
  assert.equal(undo(second).deleted, false, 'something was added since: the notebook stays')
  assert.deepEqual([numbers(from), numbers(second.notebook.id)], [[1, 2, 3], [8]])

  // 谎报 created 也删不掉原来就有的题本。
  const old = book('乙')
  db.prepare("UPDATE listening_notebooks SET created_at = '2026-12-01T00:00:00.000Z' WHERE id = ?").run(old)
  const third = store.transfer(from, ids(from).slice(0, 1), { notebookId: old })
  assert.equal(undo({ ...third, created: true }).deleted, false)
  assert.ok(store.notebook(old))

  const fourth = store.transfer(from, ids(from).slice(0, 1), { notebookId: old })
  store.add(from, [pick(1)])
  assert.throws(() => undo(fourth), error => error.status === 409)
  assert.deepEqual(numbers(old), [1], 'a refused undo changes nothing')
})

test('progress: the shelf and the notebook page read the same units', async () => {
  const { db, store, pick } = fixture()
  const { id } = store.create('甲')
  // 第 6、7 题一段；第 8 题一段；旧条目（没记段）一题。
  store.add(id, [pick(1), pick(6, 's6'), pick(7, 's6'), pick(8, 's7'), pick(9, null)])
  const attempt = (number, segmentId, correct) => ({ paperId: 'p1', groupId: 'g', questionId: `question:listening:${number}`, segmentId, sourceAssetVersion: 1, choice: 'A', correct })
  recordAttemptBatch(db, 'u1', [attempt(6, 's6', true), attempt(7, 's6', false)], { now: '2026-12-10T01:00:00.000Z' })
  recordAttemptBatch(db, 'u1', [attempt(8, 's7', true)], { now: '2026-12-10T02:00:00.000Z' })
  const { payload } = await call(db, 'GET', '/api/listening-notebooks')
  assert.deepEqual(payload.notebooks[0].progress, { units: 4, practised: 2, wrong: 1, marks: ['new', 'wrong', 'right', 'new'] })
  const page = (await call(db, 'GET', `/api/listening-progress/units?notebookId=${id}`)).payload
  const wrongs = Object.fromEntries(store.detail(id).rows.map(row => [row.question_id.split(':').at(-1), page.units[page.items[row.id]]?.lastWrongs]))
  assert.deepEqual(wrongs, { 1: undefined, 6: 1, 7: 1, 8: 0, 9: undefined })
  // 逐段对：格子是「有错」的，题本页写的也是有错。
  const seen = new Map()
  for (const row of store.detail(id).rows) seen.set(page.items[row.id] ?? row.id, page.units[page.items[row.id]])
  assert.deepEqual([...seen.values()].map(unit => !unit?.sessions ? 'new' : unit.lastWrongs ? 'wrong' : 'right'), payload.notebooks[0].progress.marks)
})

test('routes: input is checked, other people see nothing', async () => {
  const { db, book, ids } = fixture()
  const id = book('甲', 1, 2)
  const [a, b] = ids(id)
  const path = `/api/listening-notebooks/${id}`
  assert.deepEqual((await call(db, 'PUT', `${path}/order`, { itemIds: [b, a] })).payload.positions.map(item => item.id), [b, a])
  assert.equal((await call(db, 'PUT', `${path}/order`, { itemIds: [a, a] })).status, 400)
  assert.equal((await call(db, 'PUT', `${path}/order`, { itemIds: [a] })).status, 409)
  assert.equal((await call(db, 'PUT', `${path}/order`, { itemIds: [b, a] }, { userId: 'u2' })).status, 404)
  assert.equal((await call(db, 'POST', `${path}/transfer`, { itemIds: [a], to: { name: ' ' } })).status, 400)
  assert.equal((await call(db, 'POST', `${path}/transfer`, { itemIds: [a], to: { name: '乙', notebookId: id } })).status, 400)
  const moved = await call(db, 'POST', `${path}/transfer`, { itemIds: [a], to: { name: '乙' } })
  assert.equal(moved.status, 200)
  const receipt = { notebookId: moved.payload.notebook.id, created: moved.payload.created, moved: moved.payload.moved }
  assert.equal((await call(db, 'POST', `${path}/transfer/undo`, receipt, { userId: 'u2' })).status, 404)
  assert.equal((await call(db, 'POST', `${path}/transfer/undo`, { ...receipt, moved: [{ itemId: a }] })).status, 400)
  assert.deepEqual((await call(db, 'POST', `${path}/transfer/undo`, receipt)).payload, { restored: [a], deleted: true })
})
