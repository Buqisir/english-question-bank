import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { createUnitPackStore, presentUnitPack, validateUnitPack } from './store.mjs'
import { createUnitPackRoutes, readVisibleUnitPack } from './routes.mjs'

const SHOWN = 'paper-shown'
const HIDDEN = 'paper-hidden'

function context(sid, paperId, text = `Sentence ${sid} goes here for the test.`) {
  return { sid, text, level: 'A', target: { surface: 'go', start: 0, end: 2 }, notes: [], source: { paperId, shortTitle: paperId, year: 2025 } }
}

function pack({ unitKey = 'b1-u1', visibility = 'staff', order = 2 } = {}) {
  return {
    schema: 'unit-pack-v1', ruleVersion: 'r1', edition: 'pep-2019', visibility,
    unit: { unitKey, bookKey: 'b1', book: '必修第一册', unit: 'Unit 1', order, title: 'TEENAGE LIFE', structure: 'Noun phrases' },
    built: { at: '2026-12-11T00:00:00Z' }, summary: { words: 1 },
    words: [{
      key: 'w:go', entryId: 'w:go', headword: 'go',
      contexts: [{ ...context('s1', SHOWN), alsoIn: [{ paperId: SHOWN }, { paperId: HIDDEN }, {}] }, context('s2', HIDDEN)],
      exercises: {
        blank: [{ sid: 's1', answer: 'go' }, { sid: 's2', answer: 'go' }, { sid: 'orphan', answer: 'go' }],
        form: [{ sid: 's2', answer: 'went', base: 'go' }, { sid: 's9', answer: 'goes', base: 'go', text: 'He goes home.', source: { paperId: SHOWN } },
          { sid: 's1', answer: 'gone', base: 'go', text: 'Gone.', source: { paperId: HIDDEN } }, { sid: 's1', answer: 'go', base: 'go', source: { paperId: SHOWN } },
          { sid: 's1', answer: 'go', base: 'go', text: 'Own text, no source paper.' }],
        bogus: 'not a list',
        zh: [{ sid: 's1', text: 'Go.', zh: '走。', source: { paperId: SHOWN } }, { sid: 's2', text: 'Go.', zh: '走。', source: { paperId: HIDDEN } }],
      },
    }],
    listening: { status: 'ok', items: [{ headword: 'go', link: { paper: SHOWN, seg: 'listening-text-1', sent: 'listening-text-1:1' } },
      { headword: 'go', link: { paper: HIDDEN, seg: 'listening-text-1', sent: 'listening-text-1:2' } }] },
    topics: { labels: [], picks: { status: 'ok', reading: { status: 'ok', items: [{ paperId: HIDDEN, role: 'main' }, { paperId: SHOWN, role: 'alt' }] },
      listening: { status: 'needs-labels', note: '等话题标签', candidates: [{ paperId: HIDDEN }] } } },
  }
}

const visible = paperId => paperId === SHOWN

test('validation keeps the skeleton the page needs and refuses mismatched keys', () => {
  assert.equal(validateUnitPack(pack()).unit.unitKey, 'b1-u1')
  assert.throws(() => validateUnitPack({ ...pack(), schema: 'x' }), /schema/)
  assert.throws(() => validateUnitPack(pack(), { unitKey: 'b1-u2' }), /unitKey/)
  assert.throws(() => validateUnitPack({ ...pack(), visibility: 'members' }), /visibility/)
  assert.throws(() => validateUnitPack(pack({ unitKey: '../x' })), /unitKey/)
  const broken = pack()
  delete broken.words[0].contexts[0].source.paperId
  assert.throws(() => validateUnitPack(broken), /paperId/)
})

test('every sentence, exercise, listening line and topic pick is filtered by its source paper', () => {
  const shown = presentUnitPack(pack(), visible)
  const word = shown.words[0]
  assert.deepEqual(word.contexts.map(c => c.sid), ['s1'])
  assert.deepEqual(word.exercises.blank.map(e => e.sid), ['s1'], 'hidden and orphan sentences have no stem')
  assert.deepEqual(word.exercises.form.map(e => e.sid), ['s9'], 'self-contained items follow their own source paper and need text')
  assert.deepEqual(word.exercises.bogus, [], 'unknown shapes are dropped, not passed through')
  assert.deepEqual(word.contexts[0].alsoIn, [{ paperId: SHOWN }], 'alsoIn is filtered too')
  assert.deepEqual(shown.topics.picks.listening, { status: 'needs-labels', note: '等话题标签' }, 'picks without items keep only status and note')
  assert.deepEqual(word.exercises.zh.map(e => e.source.paperId), [SHOWN])
  assert.deepEqual(shown.listening.items.map(i => i.link.paper), [SHOWN])
  assert.deepEqual(shown.topics.picks.reading.items.map(i => i.paperId), [SHOWN])
  assert.equal(shown.topics.picks.status, 'ok')
  assert.deepEqual(shown.filtered, { contexts: 1, exercises: 7, listening: 1, topics: 1 })
  const original = pack()
  presentUnitPack(original, () => false)
  assert.equal(original.words[0].contexts.length, 2, 'the cached pack is not changed')
})

function setup() {
  const root = mkdtempSync(path.join(tmpdir(), 'unit-pack-'))
  return { root, store: createUnitPackStore({ rootDir: root, warn: () => {}, maxCachedPacks: 1 }) }
}

test('store writes atomically, lists light catalog entries in order and ignores broken files', () => {
  const { root, store } = setup()
  try {
    assert.deepEqual(store.list('pep-2019'), [])
    assert.equal(store.read('pep-2019', 'b1-u1'), null)
    store.write('pep-2019', 'b1-u2', pack({ unitKey: 'b1-u2', order: 3 }))
    assert.equal(store.write('pep-2019', 'b1-u1', pack()).words, 1)
    const catalog = store.list('pep-2019')
    assert.deepEqual(catalog.map(u => u.unitKey), ['b1-u1', 'b1-u2'])
    assert.equal(catalog[0].words, 1)
    assert.equal(catalog[0].contexts, undefined)
    assert.equal(store.read('pep-2019', 'b1-u1').words[0].contexts.length, 2)
    assert.equal(store.read('pep-2019', 'b1-u2').unit.order, 3)
    assert.throws(() => store.write('pep-2019', 'b1-u1', pack({ unitKey: 'b1-u2' })), /unitKey/)
    assert.throws(() => store.read('other', 'b1-u1'), /版本/)
    writeFileSync(path.join(root, 'pep-2019', 'b1-u2.json'), '{"schema":"broken"}')
    assert.deepEqual(store.list('pep-2019').map(u => u.unitKey), ['b1-u1'])
    assert.equal(store.read('pep-2019', 'b1-u2'), null)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

async function call(store, { method = 'GET', url, session = null, body = null, reader = { assetPublication: id => (visible(id) ? {} : null) } }) {
  const sent = {}
  const ctx = {
    authMode: 'enforced', session, unitPackStore: store, unitPackPublicationReader: () => reader,
    sendJson: (response, status, payload) => Object.assign(sent, { status, payload }),
    readJsonBody: async () => body,
  }
  const parsed = new URL(url, 'http://local')
  const route = createUnitPackRoutes().find(r => r.method === method && r.pattern.test(parsed.pathname))
  await route.handle({ request: {}, response: { setHeader() {} }, context: ctx, url: parsed, match: route.pattern.exec(parsed.pathname) })
  return { ...sent, ctx }
}

const owner = { role: 'owner', accountKind: 'human' }
const member = { role: 'member', accountKind: 'human' }
const agent = { role: 'member', accountKind: 'import_agent' }

test('routes: staff packs only for staff, public packs for members, all filtered; upload by Owner or import agent', async () => {
  const { root, store } = setup()
  try {
    assert.equal((await call(store, { method: 'PUT', url: '/api/unit-packs/b1-u1', session: member, body: pack() })).status, 403)
    assert.equal((await call(store, { method: 'PUT', url: '/api/unit-packs/b1-u1', session: agent, body: pack() })).status, 200)
    assert.equal((await call(store, { method: 'PUT', url: '/api/unit-packs/b1-u2', session: owner, body: pack({ unitKey: 'b1-u2', visibility: 'public', order: 3 }) })).status, 200)
    assert.equal((await call(store, { method: 'PUT', url: '/api/unit-packs/b1-u3', session: owner, body: pack() })).status, 400)

    const staffCatalog = await call(store, { url: '/api/unit-packs', session: owner })
    assert.deepEqual(staffCatalog.payload.units.map(u => u.unitKey), ['b1-u1', 'b1-u2'])
    const memberCatalog = await call(store, { url: '/api/unit-packs', session: member })
    assert.deepEqual(memberCatalog.payload.units.map(u => u.unitKey), ['b1-u2'])

    assert.equal((await call(store, { url: '/api/unit-packs/b1-u1', session: member })).status, 404)
    const staffUnit = await call(store, { url: '/api/unit-packs/b1-u1', session: owner })
    assert.equal(staffUnit.status, 200)
    assert.deepEqual(staffUnit.payload.pack.words[0].contexts.map(c => c.sid), ['s1'])
    const memberUnit = await call(store, { url: '/api/unit-packs/b1-u2', session: member })
    assert.deepEqual(memberUnit.payload.pack.listening.items.map(i => i.link.paper), [SHOWN])
    assert.equal(readVisibleUnitPack(memberUnit.ctx, 'b1-u1'), null)

    assert.equal((await call(store, { url: '/api/unit-packs/nope', session: owner })).status, 404)
    assert.equal((await call(store, { url: '/api/unit-packs?edition=x', session: owner })).status, 404)
    assert.equal((await call(store, { url: '/api/unit-packs/b1-u1', session: owner, reader: { assetPublication: () => null } })).payload.pack.words[0].contexts.length, 0)
    assert.equal((await call(store, { url: '/api/unit-packs/b1-u1', session: owner, reader: null })).payload.pack.words[0].contexts.length, 0,
      'no publication reader means nothing is visible (fail closed)')
    assert.equal((await call(store, { url: '/api/unit-packs/%E0', session: owner })).status, 404, 'undecodable unit key is a 404, not a 500')
  } finally { rmSync(root, { recursive: true, force: true }) }
})
