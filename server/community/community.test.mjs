// 社区「N 人用过」底座（ADR-0029）：记数、门槛、排除账号、回填、汇总接口。
// 独立防住的错：汇总接口泄露个人行或门槛以下的人数；同一人重复使用被算成多人；
// 导题账号和 Agent QA 账号被算进成员；回填重复插行。
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { runRoutes } from '../router/index.mjs'
import { ensureAuthDatabaseShape } from '../auth/auth.mjs'
import { ensureListeningNotebookDatabaseShape } from '../listening-notebook/store.mjs'
import { createCommunityRoutes } from './communityRoutes.mjs'
import {
  backfillCommunityUsage, ensureCommunityUsageShape, hasUsedGroup, hasUsedPaper,
  readCommunityUsageSummary, recordCommunityUsage, recordCommunityUsageSafely, resolveGroupPaperIds,
} from './usageStore.mjs'

const NOW = new Date('2026-12-10T12:00:00.000Z')

function userDatabase() {
  const db = new DatabaseSync(':memory:')
  ensureAuthDatabaseShape(db)
  ensureListeningNotebookDatabaseShape(db)
  db.exec(`
    CREATE TABLE draft_papers (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, title TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'active');
    CREATE TABLE draft_paper_items (id TEXT PRIMARY KEY, draft_paper_id TEXT NOT NULL, group_id TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')));
  `)
  ensureCommunityUsageShape(db)
  return db
}

function addUser(db, id, { username = id, kind = 'human', role = 'member' } = {}) {
  db.prepare(`INSERT INTO users (id, username, password_hash, role, account_kind, status, created_at, updated_at)
    VALUES (?, ?, 'x', ?, ?, 'active', ?, ?)`).run(id, username, role, kind, NOW.toISOString(), NOW.toISOString())
}

function bankDatabase(claims, { ready = true } = {}) {
  const db = new DatabaseSync(':memory:')
  db.exec(`
    CREATE TABLE paper_group_ownership_coverage (id INTEGER PRIMARY KEY, paper_id TEXT NOT NULL, source_kind TEXT NOT NULL);
    CREATE TABLE paper_group_ownership_claims (coverage_id INTEGER NOT NULL, group_id TEXT NOT NULL);
    CREATE TABLE paper_group_ownership_state (id INTEGER PRIMARY KEY, deriver_version INTEGER, source_epoch INTEGER, verified_epoch INTEGER);
    INSERT INTO paper_group_ownership_state VALUES (1, 1, 0, ${ready ? 0 : 'NULL'});
  `)
  let id = 0
  for (const [paperId, groups, kind = 'canonical'] of claims) {
    id += 1
    db.prepare('INSERT INTO paper_group_ownership_coverage VALUES (?, ?, ?)').run(id, paperId, kind)
    for (const groupId of groups) db.prepare('INSERT INTO paper_group_ownership_claims VALUES (?, ?)').run(id, groupId)
  }
  return db
}

const bank = () => bankDatabase([
  ['2025-n1', ['g-n1-a', 'g-n1-b']],
  ['2024-n2', ['g-n2-a']],
  ['legacy-key', ['g-n1-a'], 'legacy'],
])

test('group → paper resolution uses canonical claims only and tolerates a bank without the index', () => {
  const owners = resolveGroupPaperIds(bank(), ['g-n1-a', 'g-n2-a', 'g-unknown', 'bad id!'])
  assert.deepEqual(owners.get('g-n1-a'), ['2025-n1'])
  assert.deepEqual(owners.get('g-n2-a'), ['2024-n2'])
  assert.equal(owners.has('g-unknown'), false)
  assert.equal(resolveGroupPaperIds(new DatabaseSync(':memory:'), ['g-n1-a']).size, 0)
  assert.equal(resolveGroupPaperIds(null, ['g-n1-a']).size, 0)
})

test('one member counts once per paper and group, however often they use it', () => {
  const db = userDatabase()
  const bankDb = bank()
  for (const id of ['u1', 'u2', 'u3']) addUser(db, id)
  for (let round = 0; round < 3; round += 1) {
    recordCommunityUsage(db, { userId: 'u1', entries: [{ groupId: 'g-n1-a' }, { groupId: 'g-n1-b' }], source: 'draft', bankDb, now: NOW })
  }
  recordCommunityUsage(db, { userId: 'u2', entries: [{ groupId: 'g-n1-a' }], source: 'draft', bankDb, now: NOW })
  const two = readCommunityUsageSummary(db, { paperIds: ['2025-n1'], groupIds: ['g-n1-a'], now: NOW })
  assert.deepEqual(two.papers, {}, 'two members stay below the threshold of 3')
  assert.deepEqual(two.groups, {})
  recordCommunityUsage(db, { userId: 'u3', entries: [{ paperId: '2025-n1' }], source: 'pdf', now: NOW })
  const three = readCommunityUsageSummary(db, { paperIds: ['2025-n1', '2024-n2'], groupIds: ['g-n1-a', 'g-n1-b'], now: NOW })
  assert.deepEqual(three.papers, { '2025-n1': { usedBy: 3, usedByRecent: 3 } })
  assert.deepEqual(three.groups, {}, 'the PDF download is a whole-paper action, not a group one')
  assert.equal(three.threshold, 3)
  assert.equal(JSON.stringify(three).includes('u1'), false, 'no user id in the summary')
})

test('import agents, agent QA accounts and deleted accounts are not members', () => {
  const db = userDatabase()
  addUser(db, 'u1')
  addUser(db, 'u2')
  addUser(db, 'importer', { kind: 'import_agent' })
  addUser(db, 'qa', { username: 'agent-cloud', role: 'owner' })
  for (const userId of ['importer', 'qa', 'u1', 'u2', 'gone', 'local']) {
    recordCommunityUsage(db, { userId, entries: [{ paperId: '2025-n1' }], source: 'pdf', now: NOW })
  }
  assert.deepEqual(readCommunityUsageSummary(db, { paperIds: ['2025-n1'], now: NOW }).papers, {},
    'with accounts present, rows of a deleted account or the open-mode local user do not count')
  addUser(db, 'u3')
  recordCommunityUsage(db, { userId: 'u3', entries: [{ paperId: '2025-n1' }], source: 'pdf', now: NOW })
  assert.equal(readCommunityUsageSummary(db, { paperIds: ['2025-n1'], now: NOW }).papers['2025-n1'].usedBy, 3)
  db.prepare("UPDATE users SET status = 'disabled' WHERE id = 'u3'").run()
  assert.deepEqual(readCommunityUsageSummary(db, { paperIds: ['2025-n1'], now: NOW }).papers, {}, 'a disabled account does not count')
  db.prepare("UPDATE users SET status = 'active' WHERE id = 'u3'").run()
  db.prepare("DELETE FROM users WHERE id = 'u3'").run()
  assert.deepEqual(readCommunityUsageSummary(db, { paperIds: ['2025-n1'], now: NOW }).papers, {})
})

test('open mode (no accounts at all): the local user counts as one member', () => {
  const db = userDatabase()
  for (const userId of ['local', 'u1', 'u2']) {
    recordCommunityUsage(db, { userId, entries: [{ paperId: '2025-n1' }], source: 'pdf', now: NOW })
  }
  assert.equal(readCommunityUsageSummary(db, { paperIds: ['2025-n1'], now: NOW }).papers['2025-n1'].usedBy, 3)
})

test('recent count looks at the last use in the past 90 days and hides itself below the threshold', () => {
  const db = userDatabase()
  const old = new Date('2026-06-01T00:00:00.000Z')
  for (const userId of ['u1', 'u2', 'u3', 'u4']) {
    recordCommunityUsage(db, { userId, entries: [{ paperId: '2025-n1' }], source: 'pdf', now: old })
  }
  assert.deepEqual(readCommunityUsageSummary(db, { paperIds: ['2025-n1'], now: NOW }).papers['2025-n1'], { usedBy: 4, usedByRecent: null })
  for (const userId of ['u1', 'u2', 'u3']) {
    recordCommunityUsage(db, { userId, entries: [{ paperId: '2025-n1' }], source: 'pdf', now: NOW })
  }
  assert.deepEqual(readCommunityUsageSummary(db, { paperIds: ['2025-n1'], now: NOW }).papers['2025-n1'], { usedBy: 4, usedByRecent: 3 })
})

test('eligibility checks read only the caller\'s own rows', () => {
  const db = userDatabase()
  recordCommunityUsage(db, { userId: 'u1', entries: [{ groupId: 'g-n1-a' }], source: 'draft', bankDb: bank(), now: NOW })
  recordCommunityUsage(db, { userId: 'u2', entries: [{ groupId: 'g-orphan' }], source: 'draft', bankDb: bank(), now: NOW })
  assert.equal(hasUsedPaper(db, 'u1', '2025-n1'), true)
  assert.equal(hasUsedGroup(db, 'u1', 'g-n1-a'), true)
  assert.equal(hasUsedPaper(db, 'u2', '2025-n1'), false)
  assert.equal(hasUsedGroup(db, 'u2', 'g-orphan'), true, 'a group with no known paper still counts for itself')
  assert.equal(hasUsedPaper(db, 'u1', 'not a paper'), false)
})

test('recording is a side channel: bad input is skipped, a missing table never throws from the safe wrapper', () => {
  const db = userDatabase()
  assert.equal(recordCommunityUsage(db, { userId: 'u1', entries: [{ groupId: 'bad id!' }, {}, null], source: 'draft', now: NOW }), 0)
  assert.throws(() => recordCommunityUsage(db, { userId: '', entries: [], source: 'draft' }))
  assert.throws(() => recordCommunityUsage(db, { userId: 'u1', entries: [], source: 'rating' }))
  const bare = new DatabaseSync(':memory:')
  const warn = console.warn
  console.warn = () => {}
  try {
    assert.equal(recordCommunityUsageSafely(bare, { userId: 'u1', entries: [{ paperId: '2025-n1' }], source: 'pdf' }), 0)
  } finally {
    console.warn = warn
  }
  assert.deepEqual(readCommunityUsageSummary(bare, { paperIds: ['2025-n1'] }).papers, {})
})

test('backfill brings in drafts (deleted ones too) and listening notebooks once, without duplicates', () => {
  const db = userDatabase()
  db.exec(`
    INSERT INTO draft_papers (id, user_id, status) VALUES ('d1', 'u1', 'active'), ('d2', 'u2', 'deleted'), ('d3', 'u1', 'active');
    INSERT INTO draft_paper_items (id, draft_paper_id, group_id, created_at) VALUES
      ('i1', 'd1', 'g-n1-a', '2026-11-01 08:00:00'), ('i2', 'd2', 'g-n1-b', '2026-11-02 08:00:00'),
      ('i3', 'd3', 'g-n1-a', '2026-11-03 08:00:00');
    INSERT INTO listening_notebooks (id, user_id, name, created_at, updated_at) VALUES ('n1', 'u3', 'n', 'x', 'x');
    INSERT INTO listening_notebook_items (id, notebook_id, paper_id, group_id, question_id, version_name, source_asset_version,
      publication_digest, snapshot_json, position, added_at, removed_at)
      VALUES ('l1', 'n1', '2025-n1', 'g-n1-b', 'q1', 'v1', 1, 'sha256:x', '{}', 0, '2026-11-05T00:00:00.000Z', '2026-11-06T00:00:00.000Z');
  `)
  recordCommunityUsage(db, { userId: 'u1', entries: [{ groupId: 'g-n1-a' }], source: 'draft', bankDb: bank(), now: NOW })
  const first = backfillCommunityUsage(db, bank(), { now: NOW })
  assert.equal(first.skipped, false)
  assert.equal(first.inserted, 2, 'u1/g-n1-a already recorded live; u2 deleted draft and u3 notebook are new')
  const row = db.prepare("SELECT first_at FROM community_usage WHERE user_id = 'u2'").get()
  assert.equal(row.first_at, '2026-11-02T08:00:00.000Z')
  assert.deepEqual(backfillCommunityUsage(db, bank(), { now: NOW }), { skipped: true, inserted: 0 })
  assert.equal(readCommunityUsageSummary(db, { paperIds: ['2025-n1'], now: NOW }).papers['2025-n1'].usedBy, 3)
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM community_usage').get().n, 3)
})

const openVisibility = { paperHidden: () => false, groupHidden: () => false }

async function call(pathname, { session = { accountKind: 'human', role: 'member', userId: 'u9' }, authMode = 'enforced', db, routes } = {}) {
  let status = null
  let payload = null
  const headers = {}
  routes ??= createCommunityRoutes({ openUserDatabase: () => ({ close() {}, prepare: sql => db.prepare(sql) }), now: () => NOW, visibility: openVisibility })
  const handled = await runRoutes(routes, {
    request: { method: 'GET', headers: {} }, response: { setHeader(name, value) { headers[name] = value } }, url: new URL(`http://x${pathname}`),
    context: { authMode, session, sendJson: (_response, code, value) => { status = code; payload = value } },
  })
  return { handled, status, payload, headers }
}

test('summary route: signed-in humans only, bounded and validated input, thresholded output', async () => {
  const db = userDatabase()
  for (const userId of ['u1', 'u2', 'u3']) {
    recordCommunityUsage(db, { userId, entries: [{ groupId: 'g-n1-a' }], source: 'draft', bankDb: bank(), now: NOW })
  }
  const ok = await call('/api/community/summary?papers=2025-n1,2024-n2&groups=g-n1-a', { db })
  assert.equal(ok.status, 200)
  assert.equal(ok.headers['cache-control'], 'private, no-store')
  assert.deepEqual(ok.payload.papers, { '2025-n1': { usedBy: 3, usedByRecent: 3 } })
  assert.deepEqual(ok.payload.groups, { 'g-n1-a': { usedBy: 3, usedByRecent: 3 } })
  assert.equal((await call('/api/community/summary?papers=2025-n1', { db, session: null })).status, 401)
  assert.equal((await call('/api/community/summary?papers=2025-n1', { db, session: { accountKind: 'import_agent', role: 'member' } })).status, 401)
  assert.equal((await call('/api/community/summary?papers=2025-n1', { db, session: null, authMode: 'open' })).status, 200)
  assert.equal((await call('/api/community/summary?papers=Bad%20Id', { db })).status, 400)
  const many = Array.from({ length: 121 }, (_, index) => `p-${index}`).join(',')
  assert.equal((await call(`/api/community/summary?papers=${many}`, { db })).status, 400)
  assert.deepEqual((await call('/api/community/summary', { db })).payload.papers, {})
})

test('whole-paper PDF: a GET download records the paper for the signed-in member, HEAD does not', async () => {
  const { createExportRoutes } = await import('../exports/exportRoutes.mjs')
  const { PAPER_PDF_PRODUCTS } = await import('../../shared/paperPdfProducts.mjs')
  const edition = Object.keys(PAPER_PDF_PRODUCTS)[0]
  const db = userDatabase()
  const routes = createExportRoutes({ sendPdf() {} })
  async function download(method) {
    const response = { writeHead() {}, end() {}, setHeader() {} }
    await runRoutes(routes, {
      request: { method, headers: {} }, response, url: new URL(`http://x/api/exports/papers/2025-n1/pdf?edition=${edition}`),
      context: {
        authMode: 'enforced', session: { userId: 'u1' },
        resolveDataUserId: context => context.session.userId,
        openUserDatabase: () => ({ close() {}, prepare: sql => db.prepare(sql) }),
        draftPaperStore: { getPublishedPaperProduct: async () => ({ draftPaper: { title: 't' }, pdfBytes: Buffer.from('%PDF') }) },
        sendJson() { throw new Error('unexpected error response') },
      },
    })
  }
  await download('HEAD')
  assert.equal(hasUsedPaper(db, 'u1', '2025-n1'), false)
  await download('GET')
  assert.equal(hasUsedPaper(db, 'u1', '2025-n1'), true)
  assert.equal(db.prepare("SELECT source FROM community_usage WHERE user_id = 'u1'").get().source, 'pdf')
})

test('summary route: a staff-only (soft-published) paper and its groups give no count to a member, even after the owner looked', async () => {
  const db = userDatabase()
  for (const userId of ['u1', 'u2', 'u3']) {
    recordCommunityUsage(db, { userId, entries: [{ groupId: 'g-n1-a' }, { groupId: 'g-n2-a' }], source: 'draft', bankDb: bank(), now: NOW })
  }
  let staff = false
  const visibility = { paperHidden: id => id === '2025-n1' && !staff, groupHidden: () => false }
  const routes = createCommunityRoutes({ openUserDatabase: () => ({ close() {}, prepare: sql => db.prepare(sql) }), now: () => NOW, visibility })
  const path = '/api/community/summary?papers=2025-n1,2024-n2&groups=g-n1-a,g-n2-a'
  staff = true
  const owner = await call(path, { db, routes, session: { accountKind: 'human', role: 'owner', userId: 'o' } })
  assert.deepEqual(Object.keys(owner.payload.papers).sort(), ['2024-n2', '2025-n1'])
  assert.deepEqual(Object.keys(owner.payload.groups).sort(), ['g-n1-a', 'g-n2-a'])
  staff = false
  const member = await call(path, { db, routes })
  assert.deepEqual(Object.keys(member.payload.papers), ['2024-n2'], 'the cached owner result does not leak the staff paper')
  assert.deepEqual(Object.keys(member.payload.groups), ['g-n2-a'], 'a group of a staff-only paper is hidden too')
})

test('backfill waits for a ready group ownership index instead of writing group-only rows once', () => {
  const db = userDatabase()
  db.exec(`INSERT INTO draft_papers (id, user_id) VALUES ('d1', 'u1');
    INSERT INTO draft_paper_items (id, draft_paper_id, group_id) VALUES ('i1', 'd1', 'g-n1-a');`)
  const stale = bankDatabase([['2025-n1', ['g-n1-a']]], { ready: false })
  assert.deepEqual(backfillCommunityUsage(db, stale, { now: NOW }), { skipped: true, deferred: true, inserted: 0 })
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM community_usage').get().n, 0)
  assert.equal(backfillCommunityUsage(db, bank(), { now: NOW }).inserted, 1)
  assert.equal(hasUsedPaper(db, 'u1', '2025-n1'), true)
})
