// 卷子和题组的两维评价（社区共建 C2，T2）：输入、改评、限流、资格、门槛、只数人类成员、分布只给评过的人、
// 可见性（软发布卷、别的卷的题组）、批量汇总、精选候选。
// 独立防住的错：门槛以下出分；汇总带出个人行；没用过的人能评；软发布卷能评或出数；导题 / Agent QA 账号被算进人数；
// 改评被算成多票；没评过的人先看到分布。
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { ensureAuthDatabaseShape } from '../auth/auth.mjs'
import { ensureKeepsakesShape } from '../my-space/keepsakes.mjs'
import { runRoutes } from '../router/index.mjs'
import { createCommunityRoutes } from './communityRoutes.mjs'
import { createCommunityRatingRoutes } from './ratingRoutes.mjs'
import {
  RATING_DAILY_LIMIT, ensureCommunityRatingsShape, normalizeRatingInput, ratingCandidates, readMyRating,
  readRatingSummary, readRatingTarget, shapeRatingSummary, submitRating,
} from './ratings.mjs'
import { ensureCommunityUsageShape, recordCommunityUsage } from './usageStore.mjs'

const NOW = new Date('2026-12-15T12:00:00.000Z')
const PAPER = '2025-n1'
const STAFF_PAPER = '2026-soft'
const GROUP = 'g-n1-a'

function userDatabase() {
  const db = new DatabaseSync(':memory:')
  ensureAuthDatabaseShape(db)
  ensureCommunityUsageShape(db)
  ensureCommunityRatingsShape(db)
  ensureKeepsakesShape(db)
  return db
}

function addUser(db, id, { username = id, kind = 'human', role = 'member' } = {}) {
  db.prepare(`INSERT INTO users (id, username, password_hash, role, account_kind, status, created_at, updated_at)
    VALUES (?, ?, 'x', ?, ?, 'active', ?, ?)`).run(id, username, role, kind, NOW.toISOString(), NOW.toISOString())
}

function bankDatabase() {
  const db = new DatabaseSync(':memory:')
  db.exec(`
    CREATE TABLE canonical_paper_publications (paper_id TEXT, is_current INTEGER, visibility TEXT, source_asset_version INTEGER);
    INSERT INTO canonical_paper_publications VALUES ('${PAPER}', 1, 'public', 3), ('2024-n2', 1, 'public', 2), ('${STAFF_PAPER}', 1, 'staff', 1);
    CREATE TABLE paper_group_ownership_coverage (id INTEGER PRIMARY KEY, paper_id TEXT NOT NULL, source_kind TEXT NOT NULL);
    CREATE TABLE paper_group_ownership_claims (coverage_id INTEGER NOT NULL, group_id TEXT NOT NULL);
    INSERT INTO paper_group_ownership_coverage VALUES (1, '${PAPER}', 'canonical'), (2, '2024-n2', 'canonical'), (3, '${STAFF_PAPER}', 'canonical');
    INSERT INTO paper_group_ownership_claims VALUES (1, '${GROUP}'), (2, 'g-n2-a'), (3, 'g-soft-a');
  `)
  return db
}

const vote = (extra = {}) => normalizeRatingInput({ kind: 'paper', id: PAPER, quality: 2, difficulty: 1, reasons: ['thinking'], ...extra })

test('input: kinds, ids, levels and reasons are checked; reasons are deduped in a fixed order', () => {
  assert.throws(() => normalizeRatingInput({ kind: 'question', id: PAPER, quality: 1, difficulty: 0 }), /对象/)
  assert.throws(() => vote({ id: 'Bad Id' }), /编号/)
  assert.throws(() => vote({ quality: 3 }), /质量/)
  assert.throws(() => vote({ quality: 1.5 }), /质量/)
  assert.throws(() => vote({ difficulty: -3 }), /难度/)
  assert.throws(() => vote({ reasons: ['rude'] }), /原因/)
  assert.throws(() => vote({ reasons: 'thinking' }), /原因/)
  assert.throws(() => normalizeRatingInput({ kind: 'group', id: GROUP, quality: 1, difficulty: 0 }), /卷子/, 'a group rating names its paper')
  assert.deepEqual(vote({ reasons: ['thinking', 'like_gaokao', 'thinking'] }).reasons, ['like_gaokao', 'thinking'])
  assert.equal(vote().paperId, PAPER)
})

test('one vote per person, changeable, only the last counts; an unchanged resubmit writes nothing; daily limit', () => {
  const db = userDatabase()
  addUser(db, 'u1')
  assert.deepEqual(submitRating(db, 'u1', vote(), { now: NOW }), { created: true, changed: true })
  assert.deepEqual(submitRating(db, 'u1', vote(), { now: NOW }), { created: false, changed: false })
  assert.deepEqual(submitRating(db, 'u1', vote({ quality: 0, difficulty: -2, reasons: [] }), { now: NOW }), { created: false, changed: true })
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM community_ratings').get().n, 1)
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM community_rating_events').get().n, 2, 'every change is kept in the event log')
  assert.deepEqual(readMyRating(db, 'u1', 'paper', PAPER).quality, 0)
  assert.equal(readRatingTarget(db, 'paper', PAPER).ratedBy, 1)
  for (let index = 2; index < RATING_DAILY_LIMIT; index += 1) {
    submitRating(db, 'u1', vote({ id: `p-${index}` }), { now: NOW })
  }
  assert.throws(() => submitRating(db, 'u1', vote({ id: 'p-over' }), { now: NOW }), error => error.status === 429)
  assert.equal(readMyRating(db, 'u1', 'paper', 'p-over'), null, 'the refused vote was rolled back')
  const tomorrow = new Date(NOW.getTime() + 86_400_000 + 1000)
  assert.equal(submitRating(db, 'u1', vote({ id: 'p-over' }), { now: tomorrow }).created, true)
})

test('summary: nothing below 5 members, Bayesian shrinkage and 80% lower bound at 5+, import and agent accounts never count', () => {
  const db = userDatabase()
  for (const id of ['u1', 'u2', 'u3', 'u4']) addUser(db, id)
  addUser(db, 'agent', { username: 'agent-cloud-qa' })
  addUser(db, 'imp', { kind: 'import_agent' })
  for (const id of ['u1', 'u2', 'u3', 'u4', 'agent', 'imp']) submitRating(db, id, vote(), { now: NOW })
  assert.deepEqual(readRatingSummary(db, { paperIds: [PAPER] }).papers, {}, '4 counted members stay hidden')
  assert.equal(readRatingTarget(db, 'paper', PAPER).ratedBy, 4)
  assert.equal(readRatingTarget(db, 'paper', PAPER).summary, null)
  addUser(db, 'u5')
  submitRating(db, 'u5', vote({ quality: 1, difficulty: 0 }), { now: NOW })
  const shown = readRatingSummary(db, { paperIds: [PAPER, '2024-n2'] })
  assert.deepEqual(Object.keys(shown.papers), [PAPER])
  const summary = shown.papers[PAPER]
  // (5×0 + 4×1 + 0) / 10 = 0.4 → 「和高考相当」
  assert.deepEqual(summary, { ratedBy: 5, worthShare: 80, difficulty: 0 },
    'only the three list-row fields leave the server: score and bound would let anyone rebuild the distribution')
  assert.deepEqual(readRatingTarget(db, 'paper', PAPER).summary, summary)
  assert.equal(JSON.stringify(shown).includes('u1'), false, 'no user id ever leaves the summary')
})

test('the planning example: 20 votes, 16 worth and 4 usable → 0.84; split difficulty reads as split', () => {
  const stats = { n: 20, quality: [0, 4, 16], difficulty: [0, 0, 20, 0, 0], reasons: {} }
  const priors = { quality: 0.6, difficulty: 0 }
  assert.equal(shapeRatingSummary(stats, priors).qualityScore, 0.84)
  assert.equal(shapeRatingSummary(stats, priors).worthShare, 80)
  const split = { n: 8, quality: [0, 4, 4], difficulty: [2, 1, 2, 1, 2], reasons: {} }
  assert.equal(shapeRatingSummary(split, priors).difficulty, 'split')
  const leaning = { n: 20, quality: [0, 10, 10], difficulty: [0, 1, 2, 12, 5], reasons: {} }
  assert.equal(shapeRatingSummary(leaning, priors).difficulty, 1, 'one easy vote of twenty is not a split')
  // 票少时向「和高考相当」收：5 人里 3 人略难、1 人略易，还写「相当」。
  assert.equal(shapeRatingSummary({ n: 5, quality: [0, 3, 2], difficulty: [0, 1, 1, 3, 0], reasons: {} }, priors).difficulty, 0)
  assert.equal(shapeRatingSummary({ ...stats, n: 4 }, priors), null)
  // 难度四舍五入对称：-1.5 和 1.5 都往外取整。
  const easy = { n: 5, quality: [0, 5, 0], difficulty: [5, 0, 0, 0, 0], reasons: {} }
  const hard = { n: 5, quality: [0, 5, 0], difficulty: [0, 0, 0, 0, 5], reasons: {} }
  assert.equal(shapeRatingSummary(easy, { quality: 0.6, difficulty: -1 }).difficulty, -2)
  assert.equal(shapeRatingSummary(hard, { quality: 0.6, difficulty: 1 }).difficulty, 2)
})

test('candidates: groups with 5+ new counted ratings in the window, by lower bound, excluding earlier picks', () => {
  const db = userDatabase()
  for (let index = 0; index < 6; index += 1) addUser(db, `u${index}`)
  for (let index = 0; index < 6; index += 1) {
    submitRating(db, `u${index}`, normalizeRatingInput({ kind: 'group', id: 'g-good', paperId: PAPER, quality: 2, difficulty: 0 }), { now: NOW })
    submitRating(db, `u${index}`, normalizeRatingInput({ kind: 'group', id: 'g-ok', paperId: PAPER, quality: 1, difficulty: 0 }), { now: NOW })
  }
  for (let index = 0; index < 4; index += 1) {
    submitRating(db, `u${index}`, normalizeRatingInput({ kind: 'group', id: 'g-few', paperId: PAPER, quality: 2, difficulty: 0 }), { now: NOW })
  }
  const window = { since: '2026-12-01T00:00:00.000Z', until: '2027-01-01T00:00:00.000Z', now: NOW }
  assert.deepEqual(ratingCandidates(db, window).map(entry => entry.id), ['g-good', 'g-ok'])
  assert.deepEqual(ratingCandidates(db, { ...window, exclude: ['g-good'] }).map(entry => entry.id), ['g-ok'])
  assert.deepEqual(ratingCandidates(db, { ...window, since: '2027-01-01T00:00:00.000Z', until: '2027-02-01T00:00:00.000Z' }), [])
})

function harness() {
  const users = userDatabase()
  const bank = bankDatabase()
  const keep = db => ({ prepare: sql => db.prepare(sql), exec: sql => db.exec(sql), close() {} })
  const context = {
    authMode: 'enforced',
    openUserDatabase: () => keep(users),
    openDatabase: () => keep(bank),
    resolveDataUserId: ctx => ctx.session.userId,
    readJsonBody: async request => request.body,
    sendJson: (response, status, body) => { response.sent = { status, body } },
    paperTranslation: { config: { publicOrigin: 'https://eqbank.cc' } },
  }
  const routes = createCommunityRatingRoutes()
  async function call(method, pathname, { body, as } = {}) {
    const url = new URL(pathname, 'https://eqbank.cc')
    const response = { setHeader() {}, destroyed: false }
    const request = {
      method, body,
      headers: { origin: 'https://eqbank.cc', host: 'eqbank.cc', 'content-type': 'application/json', 'sec-fetch-site': 'same-origin' },
    }
    const handled = await runRoutes(routes, { request, response, url, context: { ...context, session: as } })
    assert.ok(handled)
    return response.sent
  }
  return { call, users, bank }
}

const member = id => ({ userId: id, username: id, role: 'member', accountKind: 'human' })

test('routes: used-it-first, public papers only, group must belong to the paper, distribution only after voting, a flower once', async () => {
  const { call, users, bank } = harness()
  for (let index = 1; index <= 6; index += 1) addUser(users, `u${index}`)
  const body = { kind: 'paper', id: PAPER, quality: 2, difficulty: 1, reasons: ['like_gaokao'], paperTitle: '2025 全国一卷' }
  assert.equal((await call('PUT', '/api/community/ratings', { body, as: null })).status, 401)
  assert.equal((await call('PUT', '/api/community/ratings', { body, as: { ...member('a'), accountKind: 'import_agent' } })).status, 401)
  const refused = await call('PUT', '/api/community/ratings', { body, as: member('u1') })
  assert.equal(refused.status, 403)
  assert.equal(refused.body.code, 'COMMUNITY_RATING_NOT_USED')
  const before = await call('GET', `/api/community/ratings?kind=paper&id=${PAPER}`, { as: member('u1') })
  assert.equal(before.body.eligible, false)

  for (let index = 1; index <= 6; index += 1) {
    recordCommunityUsage(users, { userId: `u${index}`, entries: [{ groupId: GROUP }], source: 'draft', bankDb: bank, now: NOW })
  }
  const first = await call('PUT', '/api/community/ratings', { body, as: member('u1') })
  assert.equal(first.status, 200)
  assert.equal(first.body.created, true)
  assert.deepEqual(first.body.keepsake, { kind: 'flower' })
  assert.equal(first.body.ratedBy, 1)
  assert.equal(first.body.summary, null)
  assert.equal(first.body.distribution, null, 'no distribution below 5')
  const changed = await call('PUT', '/api/community/ratings', { body: { ...body, quality: 1 }, as: member('u1') })
  assert.equal(changed.body.created, false)
  assert.equal(changed.body.keepsake, null, 'changing a vote plants nothing')
  for (let index = 2; index <= 5; index += 1) await call('PUT', '/api/community/ratings', { body, as: member(`u${index}`) })
  const rater = await call('GET', `/api/community/ratings?kind=paper&id=${PAPER}`, { as: member('u2') })
  assert.equal(rater.body.ratedBy, 5)
  assert.deepEqual(rater.body.distribution.quality, { notRecommended: 0, usable: 1, worth: 4 })
  assert.deepEqual(rater.body.distribution.reasons, [{ key: 'like_gaokao', count: 5 }])
  const notYet = await call('GET', `/api/community/ratings?kind=paper&id=${PAPER}`, { as: member('u6') })
  assert.equal(notYet.body.eligible, true)
  assert.equal(notYet.body.mine, null)
  assert.equal(notYet.body.distribution, null, 'the distribution waits until you have voted')
  assert.equal(notYet.body.summary.ratedBy, 5)

  // 题组：要属于带来的那份卷；软发布卷的卷和题组都不行。
  const groupBody = { kind: 'group', id: GROUP, paperId: PAPER, quality: 2, difficulty: 0 }
  assert.equal((await call('PUT', '/api/community/ratings', { body: groupBody, as: member('u1') })).status, 200)
  assert.equal((await call('PUT', '/api/community/ratings', { body: { ...groupBody, paperId: '2024-n2' }, as: member('u1') })).status, 404)
  assert.equal((await call('PUT', '/api/community/ratings', { body: { ...body, id: STAFF_PAPER }, as: member('u1') })).status, 404)
  assert.equal((await call('GET', `/api/community/ratings?kind=group&id=g-soft-a&paperId=${STAFF_PAPER}`, { as: member('u1') })).status, 404)
  assert.equal((await call('GET', `/api/community/ratings?kind=group&id=${GROUP}`, { as: member('u1') })).status, 400)
  assert.equal(users.prepare("SELECT COUNT(*) AS n FROM keepsakes WHERE kind = 'flower' AND user_id = 'u1'").get().n, 1,
    'one flower a day: the group rating right after the paper rating plants nothing')
})

test('batch summary route carries ratings through the same visibility filter', async () => {
  const db = userDatabase()
  for (let index = 1; index <= 5; index += 1) {
    addUser(db, `u${index}`)
    submitRating(db, `u${index}`, vote(), { now: NOW })
    submitRating(db, `u${index}`, vote({ id: STAFF_PAPER }), { now: NOW })
    submitRating(db, `u${index}`, normalizeRatingInput({ kind: 'group', id: 'g-soft-a', paperId: STAFF_PAPER, quality: 2, difficulty: 0 }), { now: NOW })
  }
  const visibility = { paperHidden: id => id === STAFF_PAPER, groupHidden: () => false }
  const routes = createCommunityRoutes({ openUserDatabase: () => ({ close() {}, prepare: sql => db.prepare(sql) }), now: () => NOW, visibility })
  let payload = null
  await runRoutes(routes, {
    request: { method: 'GET', headers: {} }, response: { setHeader() {} },
    url: new URL(`http://x/api/community/summary?papers=${PAPER},${STAFF_PAPER}&groups=g-soft-a`),
    context: { authMode: 'enforced', session: member('u1'), sendJson: (_response, _code, value) => { payload = value } },
  })
  assert.deepEqual(Object.keys(payload.ratings.papers), [PAPER])
  assert.deepEqual(payload.ratings.groups, {}, 'a group rated from a staff-only paper is hidden')
  assert.equal(payload.ratings.threshold, 5)
  // 有人评了：汇总不等缓存过期，下一次就是新人数。
  addUser(db, 'u6')
  submitRating(db, 'u6', vote(), { now: NOW })
  await runRoutes(routes, {
    request: { method: 'GET', headers: {} }, response: { setHeader() {} },
    url: new URL(`http://x/api/community/summary?papers=${PAPER},${STAFF_PAPER}&groups=g-soft-a`),
    context: { authMode: 'enforced', session: member('u1'), sendJson: (_response, _code, value) => { payload = value } },
  })
  assert.equal(payload.ratings.papers[PAPER].ratedBy, 6)
})
