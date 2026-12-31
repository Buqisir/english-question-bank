// 小海湾纪念物（K1）路由层：清单只给本人、别人的 id 标不了看过；overview 发石头幂等、发放失败不影响首页；
// 纠错新报告递扇贝（响应带 keepsake）、合并进已有报告不递；导题账号不发。
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { createMySpaceRoutes } from './mySpaceRoutes.mjs'
import { ensureKeepsakesShape, grantKeepsake } from './keepsakes.mjs'
import { createMemberReportRoutes } from '../community/reportRoutes.mjs'
import { ensureMemberReportsShape } from '../community/reports.mjs'

const member = { userId: 'u1', username: 'stu', role: 'member', accountKind: 'human' }
const other = { userId: 'u2', username: 'stu2', role: 'member', accountKind: 'human' }
const agent = { userId: 'a1', username: 'agent-cloud-import', role: 'member', accountKind: 'import_agent' }

function userDb({ keepsakes = true } = {}) {
  const db = new DatabaseSync(':memory:')
  ensureMemberReportsShape(db)
  if (keepsakes) ensureKeepsakesShape(db)
  return db
}

function bankDb() {
  const db = new DatabaseSync(':memory:')
  db.exec(`CREATE TABLE canonical_paper_publications (paper_id TEXT, is_current INTEGER, visibility TEXT,
    source_asset_version INTEGER, version_name TEXT, publication_digest TEXT, created_at TEXT)`)
  db.prepare("INSERT INTO canonical_paper_publications VALUES ('p1', 1, 'public', 3, 'v3', 'sha256:x', '2026-12-01 00:00:00')").run()
  db.exec('CREATE TABLE questions (id TEXT PRIMARY KEY, group_id TEXT)')
  db.prepare("INSERT INTO questions VALUES ('q1', 'g1')").run()
  return db
}

function harness({ users = userDb(), failUserWrites = false } = {}) {
  const bank = bankDb()
  const keep = db => ({ prepare: sql => db.prepare(sql), exec: sql => db.exec(sql), close() {} })
  const routes = [...createMySpaceRoutes(), ...createMemberReportRoutes()]
  async function call(method, pathname, { body, as = member, headers = {} } = {}) {
    const url = new URL(pathname, 'https://eqbank.cc')
    const route = routes.find(entry => entry.method === method && entry.pattern.test(url.pathname))
    const response = { setHeader() {}, destroyed: false }
    const request = {
      method, body,
      headers: { origin: 'https://eqbank.cc', host: 'eqbank.cc', 'content-type': 'application/json', 'sec-fetch-site': 'same-origin', ...headers },
    }
    const context = {
      authMode: 'enforced',
      session: as,
      openUserDatabase: ({ readOnly } = {}) => {
        if (failUserWrites && !readOnly) throw new Error('disk full')
        return keep(users)
      },
      openDatabase: () => keep(bank),
      loadCanonicalConsumption: () => ({ selections: [{ groupIds: ['g1'] }] }),
      resolveDataUserId: ctx => ctx.session.userId,
      readJsonBody: async req => req.body,
      sendJson: (res, status, payload) => { res.sent = { status, body: payload } },
      paperTranslation: { config: { publicOrigin: 'https://eqbank.cc' } },
    }
    await route.handle({ request, response, context, url, match: route.pattern.exec(url.pathname) })
    return response.sent
  }
  return { call, users }
}

test('overview grants the first-visit stone once and shows the cove section', async () => {
  const { call, users } = harness()
  const first = await call('GET', '/api/my-space/overview', { headers: { 'x-eqb-time-zone': 'America/Los_Angeles' } })
  assert.equal(first.status, 200)
  assert.equal(first.body.cove.recent.length, 1)
  assert.equal(first.body.cove.recent[0].kind, 'stone')
  assert.deepEqual(first.body.cove.freshIds, [first.body.cove.recent[0].id])
  await call('GET', '/api/my-space/overview')
  assert.equal(users.prepare("SELECT COUNT(*) AS n FROM keepsakes WHERE user_id = 'u1'").get().n, 1, 'idempotent')
  // 导题账号不发。
  const agentView = await call('GET', '/api/my-space/overview', { as: agent })
  assert.equal(agentView.status, 200)
  assert.equal(agentView.body.cove, undefined)
})

test('overview still answers when granting fails or the table is missing', async () => {
  const failing = harness({ failUserWrites: true })
  const sent = await failing.call('GET', '/api/my-space/overview')
  assert.equal(sent.status, 200)
  assert.equal(sent.body.cove, undefined)
  const noTable = harness({ users: userDb({ keepsakes: false }) })
  const plain = await noTable.call('GET', '/api/my-space/overview')
  assert.equal(plain.status, 200)
  assert.equal(plain.body.cove, undefined)
})

test('overview carries what happened to my own reports and sentences until I have seen it', async () => {
  const { call, users } = harness()
  const add = users.prepare(`INSERT INTO member_reports (id, user_id, paper_id, group_id, question_id, kind, location_json, note, label, source_asset_version, status, fixed_in_source_version, created_at, updated_at, resolved_at)
    VALUES (?, ?, 'p1', 'g1', 'q1', 'text', '{}', '', '第 1 题', 3, ?, ?, '2026-12-27T00:00:00.000Z', '2026-12-28T00:00:00.000Z', '2026-12-28T00:00:00.000Z')`)
  const ids = ['1', '2', '3'].map(digit => `${digit.repeat(8)}-0000-4000-8000-000000000000`)
  add.run(ids[0], 'u1', 'fixed', 3)
  add.run(ids[1], 'u1', 'fixed', 4) // 改好的那一版还没公开
  add.run(ids[2], 'u2', 'declined', null)
  // 句子的表还不在，也不挡报告的回音。
  const first = await call('GET', '/api/my-space/overview')
  assert.deepEqual(first.body.echoes.reports.map(row => row.id), [ids[0]])
  assert.equal(first.body.echoes.wishes, undefined)
  await call('POST', '/api/community/reports/echoes/seen', { body: { ids: [ids[0]] } })
  assert.equal((await call('GET', '/api/my-space/overview')).body.echoes, undefined)
})

test('keepsakes list is only ever the caller’s own; others cannot mark them seen', async () => {
  const { call, users } = harness()
  const mine = grantKeepsake(users, 'u1', { kind: 'stone', sourceKey: 'first-visit' })
  grantKeepsake(users, 'u2', { kind: 'stone', sourceKey: 'first-visit' })
  const list = await call('GET', '/api/my-space/keepsakes?learner=u2&userId=u2')
  assert.equal(list.status, 200)
  assert.deepEqual(list.body.items.map(item => item.id), [mine.id], 'query parameters cannot switch the user')
  assert.equal(list.body.total, undefined)
  const otherSeen = await call('POST', '/api/my-space/keepsakes/seen', { body: { ids: [mine.id] }, as: other })
  assert.deepEqual(otherSeen, { status: 200, body: { changed: 0 } })
  const otherList = await call('GET', '/api/my-space/keepsakes', { as: other })
  assert.equal(otherList.body.items.some(item => item.id === mine.id), false)
  assert.equal((await call('POST', '/api/my-space/keepsakes/seen', { body: { ids: ['x'] } })).status, 400)
  assert.deepEqual((await call('POST', '/api/my-space/keepsakes/seen', { body: { ids: [mine.id] } })).body, { changed: 1 })
  // 跨站来的写被拒。
  const cross = await call('POST', '/api/my-space/keepsakes/seen', { body: { ids: [mine.id] }, headers: { origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' } })
  assert.equal(cross.status, 403)
})

test('a new member report hands a scallop; a merged one does not; a failed grant keeps the report', async () => {
  const { call, users } = harness()
  const body = { paperId: 'p1', groupId: 'g1', questionId: 'q1', kind: 'text', location: { part: 'stem' }, note: '', label: '2024 全国甲卷 第 21 题', paperTitle: '2024 全国甲卷' }
  const first = await call('POST', '/api/community/reports', { body })
  assert.equal(first.status, 200)
  assert.deepEqual(first.body.keepsake, { kind: 'scallop' })
  assert.deepEqual(JSON.parse(users.prepare("SELECT detail_json FROM keepsakes WHERE kind = 'scallop'").get().detail_json),
    { paperTitle: '2024 全国甲卷', label: '第 21 题' })
  const merged = await call('POST', '/api/community/reports', { body })
  assert.equal(merged.body.merged, true)
  assert.equal(merged.body.keepsake, null)

  const broken = harness({ users: userDb({ keepsakes: false }) })
  const sent = await broken.call('POST', '/api/community/reports', { body })
  assert.equal(sent.status, 200)
  assert.equal(sent.body.keepsake, null)
})
