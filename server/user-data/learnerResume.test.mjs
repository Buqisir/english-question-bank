// 换设备不丢（个人空间 N5）：表、合并规则、接口校验、页面端队列和两台设备的来回。
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { runRoutes } from '../router/index.mjs'
import { clampTouchedAt, pickNewer } from '../../shared/learner-resume/merge.mjs'
import { deleteLearnerResume, ensureLearnerResumeShape, readLearnerResume, writeLearnerResume } from './learnerResume.mjs'
import { createLearnerResumeRoutes, parseResumeItems } from './learnerResumeRoutes.mjs'

const DIGEST = `sha256:${'a'.repeat(64)}`
const OTHER_DIGEST = `sha256:${'b'.repeat(64)}`
const SCOPE = 'notebook:nb-1'
const answer = (key, choice, touchedAt) => ({ kind: 'listening-answer', scope: SCOPE, key, value: { choice }, touchedAt })
const recent = (key, touchedAt) => ({ kind: 'recent-group', scope: '', key, value: {}, touchedAt })

function database() {
  const db = new DatabaseSync(':memory:')
  ensureLearnerResumeShape(db)
  ensureLearnerResumeShape(db)
  return db
}

const at = minutes => new Date(Date.UTC(2026, 11, 10, 12, minutes)).toISOString()
const NOW = new Date(Date.UTC(2026, 11, 10, 13, 0))

test('merge rule: newer touchedAt wins, ties go to the later server receipt, stored copy keeps a full tie', () => {
  const old = { value: { choice: 'option:A' }, touchedAt: at(1), updatedAt: at(5) }
  const fresh = { value: { choice: 'option:B' }, touchedAt: at(2), updatedAt: at(3) }
  assert.equal(pickNewer(old, fresh), fresh)
  assert.equal(pickNewer(fresh, old), fresh)
  const tieLater = { ...old, value: { choice: 'option:C' }, updatedAt: at(6) }
  assert.equal(pickNewer(old, tieLater), tieLater)
  assert.equal(pickNewer(old, { ...old }), old, 'a full tie keeps the stored copy')
  assert.equal(pickNewer(null, fresh), fresh)
})

test('clock clamp: a client clock far ahead is cut to server time + 5 minutes; garbage means now', () => {
  assert.equal(clampTouchedAt(at(30), NOW), at(30))
  assert.equal(clampTouchedAt('2027-01-01T00:00:00.000Z', NOW), new Date(NOW.getTime() + 5 * 60_000).toISOString())
  assert.equal(clampTouchedAt('nonsense', NOW), NOW.toISOString())
})

test('store: two devices, a draft then a tombstone; an older draft arriving late cannot revive it', () => {
  const db = database()
  const key = `item-1|${DIGEST}`
  writeLearnerResume(db, 'u1', [answer(key, 'option:A', at(1))], NOW)
  // B 设备核对：写墓碑。
  writeLearnerResume(db, 'u1', [answer(key, null, at(3))], NOW)
  // A 设备离线时改过选项（时间更早），恢复网络后补推：不能把墓碑顶掉（反例）。
  const [kept] = writeLearnerResume(db, 'u1', [answer(key, 'option:C', at(2))], NOW)
  assert.deepEqual(kept.value, { choice: null })
  assert.deepEqual(readLearnerResume(db, 'u1', 'listening-answer', SCOPE).map(row => row.value), [{ choice: null }])
  // 重做后在 A 上重新选（更晚）：草稿回来。
  writeLearnerResume(db, 'u1', [answer(key, 'option:D', at(4))], NOW)
  assert.deepEqual(readLearnerResume(db, 'u1', 'listening-answer', SCOPE)[0].value, { choice: 'option:D' })
})

test('store: learners are isolated; recent groups keep the newest 12; answers expire after 90 days', () => {
  const db = database()
  writeLearnerResume(db, 'u1', Array.from({ length: 14 }, (_, index) => recent(`group-${index}`, at(index))), NOW)
  const rows = readLearnerResume(db, 'u1', 'recent-group', '')
  assert.equal(rows.length, 12)
  assert.equal(rows[0].key, 'group-13')
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM learner_resume_items WHERE kind = 'recent-group'").get().n, 12)
  assert.deepEqual(readLearnerResume(db, 'u2', 'recent-group', ''), [])

  writeLearnerResume(db, 'u1', [answer(`item-old|${DIGEST}`, 'option:A', '2026-08-01T00:00:00.000Z')], new Date('2026-08-01T00:00:00Z'))
  writeLearnerResume(db, 'u1', [answer(`item-new|${DIGEST}`, 'option:B', at(1))], NOW)
  assert.deepEqual(readLearnerResume(db, 'u1', 'listening-answer', SCOPE).map(row => row.key), [`item-new|${DIGEST}`])
  assert.equal(deleteLearnerResume(db, 'u1'), 13)
})

test('store: a device offline past the 90-day expiry cannot revive an expired draft or tombstone', () => {
  const db = database()
  const key = `item-1|${DIGEST}`
  const longAgo = new Date('2026-08-01T00:00:00Z')
  writeLearnerResume(db, 'u1', [answer(key, null, longAgo.toISOString())], longAgo)
  // 90 天后另一题写入，顺手清掉过期墓碑。
  writeLearnerResume(db, 'u1', [answer(`item-2|${DIGEST}`, 'option:A', at(1))], NOW)
  assert.deepEqual(readLearnerResume(db, 'u1', 'listening-answer', SCOPE).map(row => row.key), [`item-2|${DIGEST}`])
  // 离线超过 90 天的设备补推更早的草稿：同一次写入里就被清掉，不落库。
  writeLearnerResume(db, 'u1', [answer(key, 'option:C', '2026-07-30T00:00:00.000Z')], NOW)
  assert.deepEqual(readLearnerResume(db, 'u1', 'listening-answer', SCOPE).map(row => row.key), [`item-2|${DIGEST}`])
})

test('store: an unknown kind is refused before anything is written', () => {
  const db = database()
  assert.throws(() => writeLearnerResume(db, 'u1', [recent('group-1', at(1)), { ...recent('group-2', at(1)), kind: 'reading-draft' }], NOW), /unknown learner resume kind/)
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM learner_resume_items').get().n, 0)
})

test('input: kind whitelist, value whitelist, key and scope shapes, batch size', () => {
  const good = parseResumeItems({ items: [answer(`item-1|${DIGEST}`, 'option:A', at(1)), recent('group-1', at(1))] })
  assert.equal(good.length, 2)
  const bad = [
    { ...recent('group-1', at(1)), kind: 'paper-text' },
    { ...answer(`item-1|${DIGEST}`, 'option:A', at(1)), value: { choice: 'option:A', stem: 'What does the man want?' } },
    { ...answer(`item-1|${DIGEST}`, 'option:A', at(1)), value: { choice: 'option:A', checked: true } },
    answer('item-1|sha256:short', 'option:A', at(1)),
    { ...answer(`item-1|${DIGEST}`, 'option:A', at(1)), scope: 'paper:x' },
    { ...recent('group-1', at(1)), scope: SCOPE },
    { ...recent('group-1', at(1)), value: { title: 'x' } },
    recent('../etc', at(1)),
    recent('group-1', 'yesterday'),
    answer(`item-1|${DIGEST}`, 'x'.repeat(70), at(1)),
  ]
  for (const item of bad) assert.throws(() => parseResumeItems({ items: [item] }), { status: 400 }, JSON.stringify(item))
  assert.throws(() => parseResumeItems({ items: [] }), { status: 400 })
  assert.throws(() => parseResumeItems({ items: Array.from({ length: 51 }, () => recent('group-1', at(1))) }), { status: 400 })
})

function apiServer(db) {
  const routes = createLearnerResumeRoutes()
  return async function call(method, pathname, body, { userId = 'u1', session, headers = {} } = {}) {
    let status = null
    let payload = null
    const handled = await runRoutes(routes, {
      request: { method, headers: { origin: 'http://x', host: 'x', 'content-type': 'application/json', ...headers } },
      response: { setHeader() {} },
      url: new URL(`http://x${pathname}`),
      context: {
        authMode: 'enforced',
        session: session === undefined ? { role: 'member', accountKind: 'human', userId } : session,
        readJsonBody: async () => body,
        sendJson: (_response, code, value) => { status = code; payload = value },
        openUserDatabase: () => ({ prepare: sql => db.prepare(sql), exec: sql => db.exec(sql), close() {} }),
        resolveDataUserId: context => context.session.userId,
      },
    })
    return { handled, status, payload }
  }
}

test('routes: signed-in humans only, same origin on writes, round trip per learner', async () => {
  const db = database()
  const call = apiServer(db)
  assert.equal((await call('GET', '/api/learner-resume?kind=recent-group', null, { session: null })).status, 401)
  assert.equal((await call('GET', '/api/learner-resume?kind=recent-group', null, { session: { role: 'member', accountKind: 'import_agent', userId: 'a' } })).status, 401)
  assert.equal((await call('PUT', '/api/learner-resume', { items: [recent('group-1', at(1))] }, { headers: { origin: 'http://evil' } })).status, 403)
  const put = await call('PUT', '/api/learner-resume', { items: [recent('group-1', at(1)), answer(`item-1|${DIGEST}`, 'option:A', at(1))] })
  assert.equal(put.status, 200)
  assert.equal(put.payload.items.length, 2)
  const read = await call('GET', '/api/learner-resume?kind=recent-group')
  assert.deepEqual(read.payload.items.map(item => item.key), ['group-1'])
  assert.deepEqual((await call('GET', '/api/learner-resume?kind=recent-group', null, { userId: 'u2' })).payload.items, [])
  const answers = await call('GET', `/api/learner-resume?kind=listening-answer&scope=${encodeURIComponent(SCOPE)}`)
  assert.deepEqual(answers.payload.items.map(item => item.value), [{ choice: 'option:A' }])
  assert.equal((await call('GET', '/api/learner-resume?kind=listening-answer')).status, 400, 'answers are read one notebook at a time')
  assert.equal((await call('GET', '/api/learner-resume?kind=other')).status, 400)
  const unknownKind = await call('PUT', '/api/learner-resume', { items: [{ ...recent('group-9', at(1)), kind: 'reading-draft' }] })
  assert.equal(unknownKind.status, 400, 'an unknown kind is refused at the route')
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM learner_resume_items WHERE kind = 'reading-draft' OR item_key = 'group-9'").get().n, 0)
})

// ---- 页面端：本机队列、断网补推、和服务器合并 ----

class MemoryStorage {
  #data = new Map()
  getItem(key) { return this.#data.has(key) ? this.#data.get(key) : null }
  setItem(key, value) { this.#data.set(key, String(value)) }
  removeItem(key) { this.#data.delete(key) }
}

function browser(call, userId) {
  const storage = new MemoryStorage()
  const state = { online: true, requests: 0, fail: false }
  return {
    storage, state,
    install() {
      globalThis.window = { localStorage: storage, addEventListener() {}, dispatchEvent() { return true }, location: { origin: 'http://x' } }
      globalThis.document = { addEventListener() {}, visibilityState: 'visible' }
      Object.defineProperty(globalThis, 'navigator', { value: { get onLine() { return state.online } }, configurable: true })
      globalThis.fetch = async (input, init = {}) => {
        state.requests += 1
        if (!state.online || state.fail) throw new TypeError('Failed to fetch')
        const url = new URL(String(input), 'http://x')
        const result = await call(init.method ?? 'GET', `${url.pathname}${url.search}`, init.body ? JSON.parse(init.body) : null, { userId })
        return new Response(JSON.stringify(result.payload), { status: result.status })
      }
    },
  }
}

const notebookKey = (userId, itemId, digest) => `eqb:listening-notebook:${JSON.stringify([userId, 'nb-1', itemId, digest])}`
const item = (id, digest = DIGEST) => ({ id, publication: { publicationDigest: digest } })

test('client: queue merges per item, survives offline, pushes after reconnect; 400 drops the batch', async () => {
  const db = database()
  const call = apiServer(db)
  const device = browser(call, 'u1')
  device.install()
  const sync = await import('../../app/src/features/learner-resume/resumeSync.ts')
  const answers = await import('../../app/src/features/learner-resume/notebookAnswers.ts')
  sync.setResumeLearner('u1')

  device.state.online = false
  answers.queueNotebookAnswer('nb-1', item('item-1'), { choice: 'option:A', checked: false }, new Date(at(1)))
  answers.queueNotebookAnswer('nb-1', item('item-1'), { choice: 'option:B', checked: false }, new Date(at(2)))
  await sync.flushResume()
  assert.equal(device.state.requests, 0, 'offline: nothing is sent and nothing piles up')
  assert.equal(sync.pendingResume('listening-answer', SCOPE).size, 1, 'one pending copy per question')

  device.state.online = true
  device.state.fail = true
  await sync.flushResume()
  assert.equal(sync.pendingResume('listening-answer', SCOPE).size, 1, 'a failed send keeps the queue')

  device.state.fail = false
  await sync.flushResume()
  assert.equal(sync.pendingResume('listening-answer', SCOPE).size, 0)
  assert.deepEqual(readLearnerResume(db, 'u1', 'listening-answer', SCOPE).map(row => row.value), [{ choice: 'option:B' }])

  // 本机存着一条旧格式的坏数据：服务器回 400，这批丢掉，不卡住后面的。
  device.storage.setItem('eqb-resume-pending:u1', JSON.stringify([{ ...recent('group-1', at(1)), value: { title: 'x' } }]))
  await sync.flushResume()
  assert.equal(device.storage.getItem('eqb-resume-pending:u1'), null)

  // 换了账号：上一个人的队列不发出去。
  answers.queueNotebookAnswer('nb-1', item('item-9'), { choice: 'option:A', checked: false }, new Date(at(3)))
  sync.setResumeLearner('u2')
  await sync.flushResume()
  assert.equal(readLearnerResume(db, 'u2', 'listening-answer', SCOPE).length, 0)
  sync.setResumeLearner(null)
})

test('client: two devices hand a notebook draft over; a check on one device clears the draft on the other', async () => {
  const db = database()
  const call = apiServer(db)
  const sync = await import('../../app/src/features/learner-resume/resumeSync.ts')
  const answers = await import('../../app/src/features/learner-resume/notebookAnswers.ts')
  const keyOf = (itemId, digest) => notebookKey('u1', itemId, digest)

  // 手机：选了 B，没核对。
  const phone = browser(call, 'u1')
  phone.install()
  sync.setResumeLearner('u1')
  phone.storage.setItem(keyOf('item-1', DIGEST), JSON.stringify({ choice: 'option:B', checked: false, at: at(1) }))
  answers.queueNotebookAnswer('nb-1', item('item-1'), { choice: 'option:B', checked: false }, new Date(at(1)))
  await sync.flushResume()
  sync.setResumeLearner(null)

  // 学校电脑：打开同一本题本，草稿到了。
  const desk = browser(call, 'u1')
  desk.install()
  sync.setResumeLearner('u1')
  let server = await answers.readNotebookAnswers('nb-1')
  assert.equal(answers.applyNotebookAnswers('nb-1', server, keyOf, desk.storage), 1)
  assert.deepEqual(JSON.parse(desk.storage.getItem(keyOf('item-1', DIGEST))), { choice: 'option:B', checked: false, at: at(1) })

  // 电脑上核对：本机已核对，服务器写墓碑。
  desk.storage.setItem(keyOf('item-1', DIGEST), JSON.stringify({ choice: 'option:B', checked: true, at: at(5) }))
  answers.queueNotebookAnswer('nb-1', item('item-1'), { choice: 'option:B', checked: true }, new Date(at(5)))
  await sync.flushResume()
  // 反例 1：电脑本机已核对，服务器上的（任何）草稿或墓碑都不能把它改回未核对。
  server = await answers.readNotebookAnswers('nb-1')
  assert.equal(answers.applyNotebookAnswers('nb-1', [{ ...server[0], value: { choice: 'option:C' }, touchedAt: at(9) }], keyOf, desk.storage), 0)
  assert.equal(JSON.parse(desk.storage.getItem(keyOf('item-1', DIGEST))).checked, true)
  sync.setResumeLearner(null)

  // 回到手机：墓碑更新，把手机上的旧草稿清掉。
  phone.install()
  sync.setResumeLearner('u1')
  server = await answers.readNotebookAnswers('nb-1')
  assert.deepEqual(server[0].value, { choice: null })
  assert.equal(answers.applyNotebookAnswers('nb-1', server, keyOf, phone.storage), 1)
  assert.equal(phone.storage.getItem(keyOf('item-1', DIGEST)), null)

  // 反例 2：手机离线时在旧版本上又选过（比墓碑早），补推后墓碑仍在，电脑不会看到旧草稿。
  answers.queueNotebookAnswer('nb-1', item('item-1'), { choice: 'option:A', checked: false }, new Date(at(3)))
  await sync.flushResume()
  assert.deepEqual(readLearnerResume(db, 'u1', 'listening-answer', SCOPE).map(row => row.value), [{ choice: null }])

  // 本机还有没发出去的改动时，不拿服务器的覆盖它。
  phone.state.online = false
  phone.storage.setItem(keyOf('item-2', DIGEST), JSON.stringify({ choice: 'option:D', checked: false, at: at(20) }))
  answers.queueNotebookAnswer('nb-1', item('item-2'), { choice: 'option:D', checked: false }, new Date(at(20)))
  const stale = [{ key: `item-2|${DIGEST}`, value: { choice: 'option:A' }, touchedAt: at(30), updatedAt: at(30) }]
  assert.equal(answers.applyNotebookAnswers('nb-1', stale, keyOf, phone.storage), 0)
  // 另一版本的同一题互不影响。
  assert.equal(answers.applyNotebookAnswers('nb-1', [{ ...stale[0], key: `item-2|${OTHER_DIGEST}` }], keyOf, phone.storage), 1)
  sync.setResumeLearner(null)
})

test('client: recently opened merges by passage, uploads what the server lacks, keeps 12', async () => {
  const db = database()
  const call = apiServer(db)
  const sync = await import('../../app/src/features/learner-resume/resumeSync.ts')
  const recentModule = await import('../../app/src/concierge/recentlyOpened.ts')
  const device = browser(call, 'u1')
  device.install()
  sync.setResumeLearner('u1')
  writeLearnerResume(db, 'u1', [recent('group-a', at(10)), recent('group-b', at(1))], NOW)
  device.storage.setItem('eqb-recent-groups:u1', JSON.stringify([
    { id: 'group-b', at: at(5) }, { id: 'group-c', at: at(3) }, { id: 'group-a', at: at(2) },
  ]))
  const server = await sync.fetchResume('recent-group')
  const merged = recentModule.mergeRecentlyOpened('u1', server)
  assert.deepEqual(merged.map(entry => entry.id), ['group-a', 'group-b', 'group-c'])
  assert.equal(merged[0].at, at(10), 'the server copy is newer for group-a')
  await sync.flushResume()
  assert.deepEqual(readLearnerResume(db, 'u1', 'recent-group', '').map(row => [row.key, row.touchedAt]),
    [['group-a', at(10)], ['group-b', at(5)], ['group-c', at(3)]])

  for (let index = 0; index < 15; index += 1) recentModule.recordRecentlyOpened('u1', `group-n${index}`, new Date(at(20 + index)))
  await sync.flushResume()
  assert.equal(readLearnerResume(db, 'u1', 'recent-group', '').length, 12)
  assert.equal(recentModule.readRecentlyOpened('u1').length, 12)
  sync.setResumeLearner(null)
})
