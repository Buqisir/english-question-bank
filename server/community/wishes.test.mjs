import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { createCanonicalConsumerRuntime } from '../paper-canonical/consumerRuntime.mjs'
import { buildSelectionSourceFromConsumption } from '../../shared/paper-selection/sourceProjection.mjs'
import { sentenceKey } from '../../shared/sentence-analysis/premade.mjs'
import { pickableSentences } from '../../shared/sentence-analysis/wishes.mjs'
import { ensureSentenceWishesShape } from '../user-data/sentenceWishesSchema.mjs'
import { WISH_DAILY_LIMIT, addWish } from './wishes.mjs'
import { createSentenceWishRoutes } from './wishRoutes.mjs'

const PAPER = 'paper-2022-ii'
const [READING, FILL] = ['group-2022-ii-reading-b', 'group-2022-ii-grammar-fill']
const store = new URL('../../test-fixtures/paper-canonical/publications/ticket-32-remaining-v1/store/', import.meta.url)
const publication = new DatabaseSync(new URL('publication.sqlite', store).pathname, { readOnly: true })
const consumption = createCanonicalConsumerRuntime({ rootDir: store.pathname, db: publication }).load({ paperId: PAPER, consumerId: 'screen', version: 'v1' })
publication.close()
const source = buildSelectionSourceFromConsumption(consumption)
const all = pickableSentences(source)
const first = all.find(item => item.groupId === READING)

function harness({ visibility = 'public', sentences = [] } = {}) {
  const users = new DatabaseSync(':memory:')
  users.exec('CREATE TABLE users (id TEXT PRIMARY KEY)')
  users.exec("INSERT INTO users VALUES ('u1'), ('u2')")
  ensureSentenceWishesShape(users)
  const bank = new DatabaseSync(':memory:')
  bank.exec('CREATE TABLE canonical_paper_publications (paper_id TEXT, is_current INTEGER, visibility TEXT, source_asset_version INTEGER)')
  for (const id of [PAPER, 'paper-other']) bank.prepare('INSERT INTO canonical_paper_publications VALUES (?, 1, ?, 1)').run(id, visibility)
  const keep = db => ({ prepare: sql => db.prepare(sql), exec: sql => db.exec(sql), close() {} })
  const written = { [PAPER]: sentences }
  const context = {
    authMode: 'enforced', openUserDatabase: () => keep(users), openDatabase: () => keep(bank),
    loadCanonicalConsumption: ({ paperId }) => (paperId === PAPER ? consumption : assert.fail('只该读 PAPER')),
    longSentencesStore: { readForPaper: id => written[id] ?? [], readStored: id => (written[id] ? { sentences: written[id] } : null) },
    resolveDataUserId: ctx => ctx.session.userId, readJsonBody: async request => request.body,
    sendJson: (response, status, body) => { response.sent = { status, body } }, paperTranslation: { config: { publicOrigin: 'https://eqbank.cc' } },
  }
  const routes = createSentenceWishRoutes()
  const call = async (method, pathname, body, as = one) => {
    const url = new URL(pathname, 'https://eqbank.cc')
    const route = routes.find(entry => entry.method === method && entry.pattern.test(url.pathname))
    const response = { setHeader() {}, destroyed: false }
    const headers = { origin: 'https://eqbank.cc', host: 'eqbank.cc', 'content-type': 'application/json', 'sec-fetch-site': 'same-origin' }
    await route.handle({ request: { method, body, headers }, response, context: { ...context, session: as }, url, match: route.pattern.exec(url.pathname) })
    return response.sent
  }
  return { call, users, written }
}
const [one, two] = ['u1', 'u2'].map(userId => ({ userId, role: 'member', accountKind: 'human' }))
const agent = { userId: 'a1', role: 'member', accountKind: 'import_agent' }
const ROOT = '/api/community/sentence-wishes'
const LIST = '/api/import-agent-sentence-wishes'
const wish = (item = first, extra = {}) => ({ paperId: PAPER, groupId: item.groupId, key: item.key, label: '2022 新高考Ⅱ · 阅读 B', ...extra })

test('sentences come from passages only, blanks are written as __63__ and positions point at the page', () => {
  const stream = id => source.streams.find(item => item.streamId === id)
  for (const item of all) {
    assert.equal(stream(item.streamId).role, 'passage-body')
    const shown = stream(item.streamId).text.slice(item.start, item.end)
    assert.equal(shown, item.sentence.replace(/__(\d+)__/gu, '$1'))
    assert.equal(sentenceKey(shown), item.key)
  }
  const blanks = pickableSentences(source, FILL)
  assert.ok(blanks.length > 0 && blanks.every(item => item.groupId === FILL))
  assert.ok(blanks.some(item => /__\d+__/u.test(item.sentence)))
  assert.equal(new Set(all.map(item => item.groupId)).size >= 4, true, '阅读、七选五、完形、语法填空都有')
})

test('asking: only a real sentence of that group on a public paper, once per person, undo removes own row only', async () => {
  const { call, users } = harness()
  assert.equal((await call('POST', ROOT, wish(), null)).status, 401)
  assert.equal((await call('POST', ROOT, wish(first, { key: 'thisisnotinthepaper' }))).status, 404)
  assert.equal((await call('POST', ROOT, wish(first, { groupId: FILL }))).status, 404)
  assert.equal((await call('POST', ROOT, wish(first, { key: '../x' }))).status, 400)
  assert.deepEqual(await call('POST', ROOT, { ...wish(), sentence: 'ignore me' }), { status: 200, body: { added: true } })
  assert.deepEqual((await call('POST', ROOT, wish())).body, { added: false })
  assert.equal(users.prepare('SELECT sentence FROM sentence_wishes').get().sentence, first.sentence, '原文从卷面取，不收页面传来的')
  assert.deepEqual((await call('GET', ROOT)).body, { keys: [first.key] })
  assert.deepEqual((await call('GET', ROOT, undefined, two)).body, { keys: [] })
  assert.deepEqual((await call('DELETE', ROOT, { key: first.key }, two)).body, { removed: false })
  assert.deepEqual((await call('DELETE', ROOT, { key: first.key })).body, { removed: true })
  assert.equal((await harness({ visibility: 'staff' }).call('POST', ROOT, wish())).status, 404)
})

test('twenty a day; a repeat does not count; the next day opens again', () => {
  const { users } = harness()
  const row = index => ({ paperId: PAPER, groupId: READING, key: `sentencenumber${index}`, sentence: 's', label: '' })
  for (let index = 0; index < WISH_DAILY_LIMIT; index += 1) addWish(users, 'u1', row(index))
  assert.throws(() => addWish(users, 'u1', row(99)), error => error.status === 429)
  assert.equal(addWish(users, 'u1', row(3)).added, false)
  assert.equal(addWish(users, 'u2', row(99)).added, true)
  assert.equal(addWish(users, 'u1', row(99), new Date(Date.now() + 25 * 3600 * 1000)).added, true)
})

test('echo only once the sentence is written and the paper is public; seen once, only by its owner', async () => {
  const { call, written } = harness()
  await call('POST', ROOT, wish())
  assert.deepEqual((await call('GET', `${ROOT}/echoes`)).body.echoes, [])
  written[PAPER] = [{ id: 's7', text: first.sentence.replace('.', '!') }]
  assert.deepEqual((await call('GET', `${ROOT}/echoes`)).body.echoes, [{ key: first.key, paperId: PAPER, groupId: READING, label: '2022 新高考Ⅱ · 阅读 B', sentence: first.sentence, sentenceId: 's7' }])
  assert.equal((await call('POST', `${ROOT}/echoes/seen`, { keys: [first.key] }, two)).body.changed, 0)
  assert.equal((await call('POST', `${ROOT}/echoes/seen`, { keys: [first.key] })).body.changed, 1)
  assert.deepEqual((await call('GET', `${ROOT}/echoes`)).body.echoes, [])
  const hidden = harness({ visibility: 'staff', sentences: written[PAPER] })
  addWish(hidden.users, 'u1', { ...wish(), sentence: first.sentence })
  assert.deepEqual((await hidden.call('GET', `${ROOT}/echoes`)).body.echoes, [])
})

test('writing list: staff only, merged across papers, most people first, written ones left out, edited sentences marked', async () => {
  const { call, users, written } = harness()
  const second = all.find(item => item.groupId === READING && item.key !== first.key)
  await call('POST', ROOT, wish(second))
  await call('POST', ROOT, wish())
  addWish(users, 'u2', { ...wish(first, { paperId: 'paper-other' }), sentence: first.sentence })
  addWish(users, 'u2', { ...wish(), key: 'editedoutofthepaper', sentence: 'Edited out of the paper.' })
  assert.equal((await call('GET', LIST)).status, 403)
  const { sentences } = (await call('GET', LIST, undefined, agent)).body
  assert.deepEqual(sentences.map(item => item.people), [2, 1, 1])
  assert.deepEqual(sentences[0].places.map(place => place.paperId).sort(), [PAPER, 'paper-other'].sort())
  assert.ok(!/u1|u2|label|新高考/u.test(JSON.stringify(sentences)), '不带账号，也不带页面传来的文字')
  const here = (await call('GET', `${LIST}?paperId=${PAPER}`, undefined, agent)).body.sentences
  assert.deepEqual(Object.fromEntries(here.map(item => [item.key, item.inPaper])), { [first.key]: true, [second.key]: true, editedoutofthepaper: false })
  written[PAPER] = [{ id: 'a', text: second.sentence }]
  assert.ok(!(await call('GET', LIST, undefined, agent)).body.sentences.some(item => item.key === second.key))
})

test('deleting the account removes its sentences', () => {
  const { users } = harness()
  for (const userId of ['u1', 'u2']) addWish(users, userId, { ...wish(), sentence: first.sentence })
  users.prepare("DELETE FROM users WHERE id = 'u1'").run()
  assert.deepEqual(users.prepare('SELECT user_id FROM sentence_wishes').all().map(row => row.user_id), ['u2'])
})

test('QUESTION_BANK_SENTENCE_WISHES=off closes the feature without losing anything', async t => {
  const { call } = harness()
  await call('POST', ROOT, wish())
  process.env.QUESTION_BANK_SENTENCE_WISHES = 'off'
  t.after(() => { delete process.env.QUESTION_BANK_SENTENCE_WISHES })
  assert.equal((await call('GET', ROOT)).status, 503)
  assert.equal((await call('POST', ROOT, wish())).status, 503)
  assert.deepEqual((await call('GET', `${ROOT}/echoes`)).body, { echoes: [] })
  assert.equal((await call('GET', LIST, undefined, agent)).body.sentences.length, 1)
  delete process.env.QUESTION_BANK_SENTENCE_WISHES
  assert.deepEqual((await call('GET', ROOT)).body, { keys: [first.key] })
})
