// 找题「不看用过的」（BUB-807）。独立防住的错：只放进草稿卷、没导出的题被当成用过；看到别人用过的题；
// 上线前导出过的草稿卷没补上，或把导出以后才放进去的题也补成用过；重复启动补出重复行；记不上时导出跟着失败。
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { runRoutes } from '../router/index.mjs'
import { recordCommunityUsage } from '../community/usageStore.mjs'
import { ensureUserDatabaseShape } from '../user-data/userDatabase.mjs'
import { backfillExportedGroups } from '../user-data/exportedGroupsSchema.mjs'
import { createUsedGroupRoutes } from './usedGroupRoutes.mjs'
import { readUsedGroups, recordExportedGroupsSafely } from './usedGroups.mjs'

function userDatabase() {
  const db = new DatabaseSync(':memory:')
  ensureUserDatabaseShape(db)
  return db
}

function draft(db, id, userId, { printed = null, status = 'active', items }) {
  db.prepare('INSERT INTO draft_papers (id, user_id, title, status, last_printed_at) VALUES (?, ?, ?, ?, ?)').run(id, userId, id, status, printed)
  for (const [groupId, addedAt] of items) {
    db.prepare('INSERT INTO draft_paper_items (id, draft_paper_id, group_id, created_at) VALUES (?, ?, ?, ?)').run(`${id}-${groupId}`, id, groupId, addedAt)
  }
}

test('exported groups and downloaded papers are used; a group that only sits in a draft or notebook is not', () => {
  const db = userDatabase()
  draft(db, 'd1', 'u1', { items: [['g-draft-only', '2026-12-20 08:00:00']] })
  recordCommunityUsage(db, { userId: 'u1', entries: [{ groupId: 'g-draft-only' }], source: 'draft' })
  recordCommunityUsage(db, { userId: 'u1', entries: [{ paperId: '2025-n1', groupId: 'g-listen' }], source: 'notebook' })
  assert.deepEqual(readUsedGroups(db, 'u1'), { groupIds: [], paperIds: [] })
  recordCommunityUsage(db, { userId: 'u1', entries: [{ paperId: '2024-n2' }], source: 'pdf' })
  recordExportedGroupsSafely(db, { userId: 'u1', groupIds: ['g-b', 'g-a', 'g-a', undefined] })
  recordExportedGroupsSafely(db, { userId: 'u1', groupIds: ['g-a'] })
  assert.deepEqual(readUsedGroups(db, 'u1'), { groupIds: ['g-a', 'g-b'], paperIds: ['2024-n2'] })
  assert.deepEqual(readUsedGroups(db, 'u2'), { groupIds: [], paperIds: [] }, 'another person sees none of it')
})

test('backfill takes what was in a draft at its last export, deleted drafts too, and can run again', () => {
  const db = userDatabase()
  draft(db, 'd1', 'u1', { printed: '2026-12-20 08:00:00', items: [['g-before', '2026-12-19 08:00:00'], ['g-after', '2026-12-21 08:00:00']] })
  draft(db, 'd2', 'u1', { printed: '2026-12-22 08:00:00', status: 'deleted', items: [['g-before', '2026-12-21 08:00:00'], ['g-deleted', '2026-12-21 08:00:00']] })
  draft(db, 'd3', 'u1', { items: [['g-never', '2026-12-19 08:00:00']] })
  draft(db, 'd4', 'u2', { printed: '2026-12-20 08:00:00', items: [['g-other', '2026-12-19 08:00:00']] })
  assert.equal(backfillExportedGroups(db), 3)
  assert.deepEqual(readUsedGroups(db, 'u1').groupIds, ['g-before', 'g-deleted'])
  assert.deepEqual(readUsedGroups(db, 'u2').groupIds, ['g-other'])
  assert.deepEqual({ ...db.prepare("SELECT first_at, last_at FROM exported_groups WHERE group_id = 'g-before'").get() },
    { first_at: '2026-12-20T08:00:00.000Z', last_at: '2026-12-22T08:00:00.000Z' })
  assert.equal(backfillExportedGroups(db), 0)
})

test('a failed record only warns', t => {
  const warn = t.mock.method(console, 'warn', () => {})
  recordExportedGroupsSafely(new DatabaseSync(':memory:'), { userId: 'u1', groupIds: ['g-a'] })
  assert.equal(warn.mock.callCount(), 1)
})

test('GET /api/used-groups answers for the signed-in person only', async () => {
  const db = userDatabase()
  recordExportedGroupsSafely(db, { userId: 'u1', groupIds: ['g-a'] })
  const call = async userId => {
    let sent
    const headers = {}
    const context = {
      authMode: 'enforced', session: { role: 'member', accountKind: 'human', userId },
      resolveDataUserId: value => value.session.userId,
      openUserDatabase: () => ({ prepare: sql => db.prepare(sql), close() {} }),
      sendJson: (_response, status, payload) => { sent = { status, payload } },
    }
    await runRoutes(createUsedGroupRoutes(), {
      request: { method: 'GET', headers: {} }, response: { setHeader: (name, value) => { headers[name] = value } },
      url: new URL('http://x/api/used-groups?user=u1'), context,
    })
    return { ...sent, headers }
  }
  const mine = await call('u1')
  assert.deepEqual(mine.payload, { groupIds: ['g-a'], paperIds: [] })
  assert.match(mine.headers['cache-control'], /no-store/)
  assert.deepEqual((await call('u2')).payload, { groupIds: [], paperIds: [] })
})
