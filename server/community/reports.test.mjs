import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import {
  MEMBER_REPORT_DAILY_LIMIT,
  countThankedReporters,
  ensureMemberReportsShape,
  listInbox,
  listMine,
  listMyEchoes,
  markEchoesSeen,
  normalizeReportInput,
  resolveMemberReports,
  submitMemberReport,
} from './reports.mjs'
import { createMemberReportRoutes, livePublicVersion } from './reportRoutes.mjs'

const PAPER = 'paper-test-report'
const GROUP = 'group:reading:a'
const Q = 'q-2026-i-021' // 老卷题号格式；新卷是 question:<paperId>:<no>，两种都要收

function userDb() {
  const db = new DatabaseSync(':memory:')
  ensureMemberReportsShape(db)
  return db
}

function bankDb({ visibility = 'public', version = 3 } = {}) {
  const db = new DatabaseSync(':memory:')
  db.exec(`CREATE TABLE canonical_paper_publications (paper_id TEXT, is_current INTEGER, visibility TEXT,
    source_asset_version INTEGER, version_name TEXT, publication_digest TEXT)`)
  db.prepare('INSERT INTO canonical_paper_publications VALUES (?, 1, ?, ?, ?, ?)').run(PAPER, visibility, version, `v${version}`, 'sha256:x')
  db.exec('CREATE TABLE questions (id TEXT PRIMARY KEY, group_id TEXT)')
  db.prepare('INSERT INTO questions VALUES (?, ?)').run(Q, GROUP)
  db.prepare('INSERT INTO questions VALUES (?, ?)').run(`question:${PAPER}:22`, GROUP)
  db.prepare('INSERT INTO questions VALUES (?, ?)').run(`question:${PAPER}:30`, 'group:reading:b')
  db.prepare('INSERT INTO questions VALUES (?, ?)').run(`question:${PAPER}:listening:3`, 'group:listening:1')
  return db
}

const report = (extra = {}) => normalizeReportInput({
  paperId: PAPER, groupId: GROUP, questionId: Q, kind: 'text',
  location: { part: 'option', option: 'B', quote: 'recieve' }, note: '拼错了', label: '2024 全国甲卷 第 21 题', ...extra,
})

test('input: kinds, location fields per kind, lengths', () => {
  assert.throws(() => normalizeReportInput({ paperId: PAPER, groupId: GROUP, kind: 'rude' }), /类型/)
  assert.throws(() => normalizeReportInput({ paperId: '../x', groupId: GROUP, kind: 'text' }), /卷子/)
  assert.throws(() => report({ note: '字'.repeat(201) }), /太长/)
  // 两种题号都收；标签太长截断不拒收。
  assert.equal(report({ questionId: 'question:paper-gaokao-2026-i:22' }).questionId, 'question:paper-gaokao-2026-i:22')
  assert.throws(() => report({ questionId: '../x' }), /题目/)
  assert.equal([...report({ label: '卷'.repeat(120) }).label].length, 80)
  // 只收该类型的自动字段：文字有错不收播放器时间和屏宽。
  const text = report({ location: { part: 'stem', seconds: 12, viewportWidth: 390 } })
  assert.deepEqual(text.location, { part: 'stem' })
  const audio = normalizeReportInput({ paperId: PAPER, groupId: GROUP, kind: 'audio', location: { seconds: 12.345 } })
  assert.deepEqual(audio.location, { seconds: 12.3 })
  const layout = normalizeReportInput({ paperId: PAPER, groupId: GROUP, kind: 'layout', location: { view: 'paper', viewportWidth: 390, seconds: 3 } })
  assert.deepEqual(layout.location, { view: 'paper', viewportWidth: 390 })
  const answer = normalizeReportInput({ paperId: PAPER, groupId: GROUP, questionId: Q, kind: 'answer', location: { suggestedAnswer: 'C' } })
  assert.deepEqual(answer.location, { suggestedAnswer: 'C' })
  assert.equal(report({ note: ' a\u0007b ' }).note, 'ab')
})

test('same person, same question and kind merges; daily limit', () => {
  const db = userDb()
  const first = submitMemberReport(db, 'u1', report(), { sourceAssetVersion: 3 })
  const again = submitMemberReport(db, 'u1', report({ note: '' }), { sourceAssetVersion: 3 })
  assert.equal(again.id, first.id)
  assert.equal(again.merged, true)
  const row = db.prepare('SELECT times, note FROM member_reports WHERE id = ?').get(first.id)
  assert.equal(row.times, 2)
  assert.equal(row.note, '拼错了', '空说明不盖掉原来的')
  // 另一种类型、另一个人各算一条。
  submitMemberReport(db, 'u1', report({ kind: 'answer' }), { sourceAssetVersion: 3 })
  submitMemberReport(db, 'u2', report(), { sourceAssetVersion: 3 })
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM member_reports').get().n, 3)
  for (let index = 0; index < MEMBER_REPORT_DAILY_LIMIT - 2; index += 1) {
    submitMemberReport(db, 'u1', report({ questionId: `question:reading:${30 + index}` }), { sourceAssetVersion: 3 })
  }
  assert.throws(() => submitMemberReport(db, 'u1', report({ questionId: 'question:reading:99' }), { sourceAssetVersion: 3 }),
    error => error.status === 429)
  // 满了也还能并进自己已有的 open 那条（只加次数）；结案不影响名额（只数新开的）。
  assert.equal(submitMemberReport(db, 'u1', report(), { sourceAssetVersion: 3 }).merged, true)
  // 过了 24 小时又能报。
  const later = new Date(Date.now() + 25 * 3600 * 1000)
  assert.ok(submitMemberReport(db, 'u1', report({ questionId: 'question:reading:99' }), { sourceAssetVersion: 3, now: later }).id)
})

test('inbox groups by question and kind, most reporters first; resolve and echoes', () => {
  const db = userDb()
  const a = submitMemberReport(db, 'u1', report(), { sourceAssetVersion: 3 })
  const b = submitMemberReport(db, 'u2', report(), { sourceAssetVersion: 3 })
  const c = submitMemberReport(db, 'u3', report({ questionId: 'question:reading:22', kind: 'answer' }), { sourceAssetVersion: 3 })
  const inbox = listInbox(db)
  assert.equal(inbox[0].reporters, 2)
  assert.equal(inbox[0].reports[0].note, '拼错了')
  assert.ok(!JSON.stringify(inbox).includes('u1'), '收件箱不带报告人账号')
  assert.throws(() => resolveMemberReports(db, { ids: [a.id], outcome: 'fixed', resolvedBy: 'agent' }), /版本号/)
  assert.equal(resolveMemberReports(db, { ids: [a.id, b.id], outcome: 'fixed', fixedInSourceVersion: 4, resolvedBy: 'agent' }).changed, 2)
  assert.equal(resolveMemberReports(db, { ids: [c.id], outcome: 'declined', resolutionNote: '原卷如此', resolvedBy: 'agent' }).changed, 1)
  assert.equal(resolveMemberReports(db, { ids: [a.id], outcome: 'declined', resolvedBy: 'agent' }).changed, 0, '只动 open 的')
  // 修好的版本还没上线（线上还是 3）：不回音、不算致谢。
  assert.deepEqual(listMyEchoes(db, 'u1', { livePublicVersion: () => 3 }), [])
  assert.equal(countThankedReporters(db, PAPER, 3), 0)
  // 上线了。
  const echoes = listMyEchoes(db, 'u1', { livePublicVersion: () => 4 })
  assert.equal(echoes.length, 1)
  assert.equal(echoes[0].outcome, 'fixed')
  assert.equal(countThankedReporters(db, PAPER, 4), 2)
  // 核对后没改的也回一行，不用等上线。
  assert.equal(listMyEchoes(db, 'u3', { livePublicVersion: () => 3 })[0].outcome, 'declined')
  // 看过就不再出；别人的看不了。
  assert.equal(markEchoesSeen(db, 'u2', [a.id]).changed, 0)
  assert.equal(markEchoesSeen(db, 'u1', [a.id]).changed, 1)
  assert.deepEqual(listMyEchoes(db, 'u1', { livePublicVersion: () => 4 }), [])
  assert.equal(listMine(db, 'u1').length, 1)
  assert.equal(listMine(db, 'u9').length, 0)

  // changed（新版本里找不到引用的原文）：同样要那个版本成为公开版本才回音；不算进致谢人数。
  const d = submitMemberReport(db, 'u4', report({ questionId: 'question:reading:23' }), { sourceAssetVersion: 4 })
  assert.throws(() => resolveMemberReports(db, { ids: [d.id], outcome: 'changed', resolvedBy: 'agent' }), /版本号/)
  assert.equal(resolveMemberReports(db, { ids: [d.id], outcome: 'changed', fixedInSourceVersion: 5, resolvedBy: 'agent' }).changed, 1)
  assert.deepEqual(listMyEchoes(db, 'u4', { livePublicVersion: () => 4 }), [], '软发布的 5 还没公开：不回音')
  assert.equal(listMyEchoes(db, 'u4', { livePublicVersion: () => 5 })[0].outcome, 'changed')
  assert.equal(countThankedReporters(db, PAPER, 5), 2)
})

test('live public version ignores staff (soft-published) papers', () => {
  assert.equal(livePublicVersion(bankDb(), PAPER), 3)
  assert.equal(livePublicVersion(bankDb({ visibility: 'staff' }), PAPER), null)
  assert.equal(livePublicVersion(bankDb(), 'paper-other'), null)
})

function harness({ session, visibility = 'public', groups = [GROUP, 'group:listening:1', 'group:legacy:x'] } = {}) {
  const users = userDb()
  const bank = bankDb({ visibility })
  const keep = db => ({ prepare: sql => db.prepare(sql), exec: sql => db.exec(sql), close() {} })
  const context = {
    authMode: 'enforced',
    session,
    openUserDatabase: () => keep(users),
    openDatabase: () => keep(bank),
    loadCanonicalConsumption: () => ({ selections: [{ groupIds: groups }] }),
    resolveDataUserId: ctx => ctx.session.userId,
    readJsonBody: async request => request.body,
    sendJson: (response, status, body) => { response.sent = { status, body } },
    paperTranslation: { config: { publicOrigin: 'https://eqbank.cc' } },
  }
  const routes = createMemberReportRoutes()
  async function call(method, pathname, { body, as = session } = {}) {
    const url = new URL(pathname, 'https://eqbank.cc')
    const route = routes.find(entry => entry.method === method && entry.pattern.test(url.pathname))
    const response = { setHeader() {}, destroyed: false }
    const request = {
      method, body,
      headers: { origin: 'https://eqbank.cc', host: 'eqbank.cc', 'content-type': 'application/json', 'sec-fetch-site': 'same-origin' },
    }
    await route.handle({ request, response, context: { ...context, session: as }, url, match: route.pattern.exec(url.pathname) })
    return response.sent
  }
  return { call, users }
}

const member = { userId: 'u1', username: 'stu', role: 'member', accountKind: 'human' }
const other = { userId: 'u2', username: 'stu2', role: 'member', accountKind: 'human' }
const agent = { userId: 'a1', username: 'agent-cloud-import', role: 'member', accountKind: 'import_agent' }
const owner = { userId: 'o1', username: 'owner', role: 'owner', accountKind: 'human' }
const body = { paperId: PAPER, groupId: GROUP, questionId: Q, kind: 'text', location: { part: 'stem' }, note: '只给编辑看' }

test('routes: members report public papers only; only Owner and import agent read the inbox and notes', async () => {
  const { call } = harness({ session: member })
  assert.equal((await call('POST', '/api/community/reports', { body, as: null })).status, 401)
  const sent = await call('POST', '/api/community/reports', { body })
  assert.equal(sent.status, 200)
  assert.equal(sent.body.merged, false)
  assert.equal((await call('POST', '/api/community/reports', { body: { ...body, groupId: 'group:reading:zz' } })).status, 404)
  // 题必须属于这组：别组的题、不存在的题都拒。
  assert.equal((await call('POST', '/api/community/reports', { body: { ...body, questionId: `question:${PAPER}:30` } })).status, 404)
  assert.equal((await call('POST', '/api/community/reports', { body: { ...body, questionId: `question:${PAPER}:22` } })).status, 200)
  assert.equal((await call('GET', '/api/community/papers/%E0%A4%A/thanks')).status, 400)
  // 听力：整卷页发资产题号 question:listening:N，详情页发题库题号 question:<paper>:listening:N，存成同一个、并成一条。
  const listen = { ...body, groupId: 'group:listening:1', kind: 'audio', location: { seconds: 4 } }
  const fromPaper = await call('POST', '/api/community/reports', { body: { ...listen, questionId: 'question:listening:3' } })
  assert.equal(fromPaper.status, 200)
  const fromDetail = await call('POST', '/api/community/reports', { body: { ...listen, questionId: `question:${PAPER}:listening:3` } })
  assert.equal(fromDetail.body.id, fromPaper.body.id)
  assert.equal(fromDetail.body.merged, true)
  assert.equal((await call('POST', '/api/community/reports', { body: { ...listen, questionId: 'question:listening:9' } })).status, 404)
  // 老数据：这组题在题库里没有题行时不核对题号。
  assert.equal((await call('POST', '/api/community/reports', { body: { ...body, groupId: 'group:legacy:x', questionId: 'q-legacy-1' } })).status, 200)
  // 普通成员读不到别人的报告：收件箱 403，自己的列表里没有别人的。
  assert.equal((await call('GET', '/api/import-agent-member-reports', { as: other })).status, 403)
  assert.equal((await call('GET', '/api/import-agent-member-reports', { as: member })).status, 403)
  assert.deepEqual((await call('GET', '/api/community/reports/mine', { as: other })).body.items, [])
  assert.equal((await call('POST', '/api/import-agent-member-reports/resolve', { as: other, body: { ids: [sent.body.id], outcome: 'declined' } })).status, 403)
  // Owner 和导题 Agent 读得到说明并能结案。
  const inbox = await call('GET', '/api/import-agent-member-reports', { as: agent })
  assert.equal(inbox.status, 200)
  assert.equal(inbox.body.items[0].reports[0].note, '只给编辑看')
  assert.equal((await call('GET', '/api/import-agent-member-reports', { as: owner })).status, 200)
  const resolved = await call('POST', '/api/import-agent-member-reports/resolve', {
    as: agent, body: { ids: [sent.body.id], outcome: 'fixed', fixedInSourceVersion: 3 } })
  assert.deepEqual(resolved.body, { changed: 1 })
  const echoes = await call('GET', '/api/community/reports/echoes')
  assert.equal(echoes.body.echoes.length, 1)
  assert.deepEqual((await call('GET', `/api/community/papers/${PAPER}/thanks`)).body, { paperId: PAPER, reporters: 1 })
  assert.equal((await call('POST', '/api/community/reports/echoes/seen', { body: { ids: [sent.body.id] } })).body.changed, 1)
})

test('routes: soft-published (staff) papers take no reports', async () => {
  const { call } = harness({ session: owner, visibility: 'staff' })
  assert.equal((await call('POST', '/api/community/reports', { body })).status, 404)
})
