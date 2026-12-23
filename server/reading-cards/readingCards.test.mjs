import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { passageFingerprint } from '../../shared/content-fingerprint/fingerprint.mjs'
import { findAnchor, locateReadingCards, READING_CARDS_SCHEMA } from '../../shared/reading-cards/cards.mjs'
import { createReadingCardsRoutes } from './routes.mjs'
import { createReadingCardsStore, validateReadingCards, viewOf } from './store.mjs'

const PAPER = 'paper-test-cards'
const GROUP = `group:${PAPER}:reading.a`
const P1 = 'Boiling hard water made a difference, and hard water is common. The control group drank “soft” water.'
const P2 = 'Fill __ 40(have) the gap on the same page.'

const concepts = () => ({
  'hard-water': { category: '跨学科 · 化学', title: 'hard water', concept: '钙镁多的水。', sources: ['https://example.org/a'] },
  'control-group': { category: '跨学科 · 心理学', title: 'control group', concept: '用来对比的一组。', sources: [] },
})
const card = (overrides = {}) => ({
  id: 'c-1', conceptId: 'hard-water', groupId: GROUP, leafKind: 'paragraph', textHash: passageFingerprint(P1),
  anchor: 'hard water', nth: 0, here: '文中的水样。', questionNo: 33, questionLine: '所以选 A。', testsThis: false, ...overrides,
})
const body = (overrides = {}) => ({ schemaVersion: READING_CARDS_SCHEMA, paperId: PAPER, cards: [card()], concepts: concepts(), ...overrides })

const source = (paragraphs, leafExtra = {}) => {
  let at = 0
  const leaves = paragraphs.map((text, index) => {
    const leaf = { kind: 'paragraph', id: `block:${index}`, start: at, end: at + text.length, ...leafExtra }
    at += text.length + 1
    return leaf
  })
  return { streams: [{ streamId: 's', groupId: GROUP, text: paragraphs.join('\n'), leaves }] }
}

function workspace() {
  const root = mkdtempSync(path.join(tmpdir(), 'reading-cards-'))
  const paperAssetsDir = path.join(root, 'assets')
  const dir = path.join(root, 'cards')
  mkdirSync(path.join(paperAssetsDir, PAPER, 'latest'), { recursive: true })
  writeFileSync(path.join(paperAssetsDir, PAPER, 'latest', 'paper-asset.json'), '{}')
  return { root, dir, paperAssetsDir, store: createReadingCardsStore({ paperAssetsDir, dir, warn: () => {} }) }
}

test('anchor search folds quotes and dashes and counts occurrences', () => {
  assert.deepEqual(findAnchor(P1, 'hard water'), [8, 18])
  assert.deepEqual(findAnchor(P1, 'hard water', 1), [42, 52])
  assert.equal(findAnchor(P1, 'hard water', 2), null)
  assert.deepEqual(findAnchor('Paul Revere’s horse', "Revere's horse"), [5, 19])
})

test('cards are placed by paragraph fingerprint; several in one paragraph; edited text hides them', () => {
  const cards = [card(), card({ id: 'c-2', nth: 1 }), card({ id: 'c-3', anchor: 'The control group' }), card({ id: 'c-4', anchor: '"soft"' })]
  const found = locateReadingCards(source(['Other text.', P1]), cards)
  assert.equal(found.placed.length, 4)
  assert.deepEqual([found.placed[0].leafId, found.placed[0].start, found.placed[0].end], ['block:1', 20, 30])
  const edited = locateReadingCards(source([P1.replace('common', 'rare')]), cards)
  assert.deepEqual([edited.placed.length, edited.missing.length], [0, 4])
  const inWord = locateReadingCards(source([P1]), [card({ anchor: 'The control gro' })]).placed[0]
  assert.equal(P1.slice(inWord.start, inWord.end), 'The control group', 'a mark never splits a word')
  const elsewhere = locateReadingCards(source([P1]), [card({ groupId: 'group:other' })])
  assert.equal(elsewhere.missing.length, 1)
})

test('a paragraph joined after the card was written still matches by its original half', () => {
  const joined = `${P1} ${P2}`
  const found = locateReadingCards(source([joined], { sourceParts: [{ id: 'block:a', start: 0, end: P1.length }, { id: 'block:b', start: P1.length + 1, end: joined.length }] }),
    [card({ textHash: passageFingerprint(P2), anchor: 'on the same page' })])
  assert.equal(joined.slice(found.placed[0].start, found.placed[0].end), 'on the same page')
})

test('validation refuses bad cards and does not cap how many there are', () => {
  assert.throws(() => validateReadingCards(body(), 'paper-other'), /地址/)
  assert.throws(() => validateReadingCards(body({ cards: [card({ textHash: 'x' })] })), /指纹/)
  assert.throws(() => validateReadingCards(body({ cards: [card(), card({ id: 'c-2' })] })), /同一处/)
  assert.throws(() => validateReadingCards(body({ cards: [card({ testsThis: true, questionNo: null, questionLine: '' })] })), /哪道题/)
  assert.throws(() => validateReadingCards(body({ concepts: { x: { ...concepts()['hard-water'], category: '跨学科' } } })), /类别/)
  const many = Array.from({ length: 40 }, (_, nth) => card({ id: `m-${nth}`, nth }))
  assert.equal(validateReadingCards(body({ cards: many })).document.cards.length, 40)
})

test('upload: unknown concept refused, changed concept needs an explicit overwrite, nothing written on refusal', () => {
  const { root, dir, store } = workspace()
  try {
    assert.throws(() => store.writePaper(PAPER, body({ concepts: {} })), /不存在/)
    assert.equal(existsSync(dir), false)
    assert.deepEqual(store.writePaper(PAPER, body()), { paperId: PAPER, cards: 1, conceptsAdded: 2, conceptsChanged: 0 })
    assert.equal(store.writePaper(PAPER, body({ concepts: {} })).cards, 1, 'a stored concept can be referenced without sending it again')
    const before = readFileSync(path.join(dir, 'concepts.json'), 'utf8')
    const changed = concepts()
    changed['hard-water'].concept = '改过。'
    assert.throws(() => store.writePaper(PAPER, body({ concepts: changed, cards: [] })), error => error.status === 409 && /hard-water/.test(error.message))
    assert.equal(readFileSync(path.join(dir, 'concepts.json'), 'utf8'), before)
    assert.equal(store.readForPaper(PAPER).length, 1)
    assert.equal(store.writePaper(PAPER, body({ concepts: changed, overwriteConcepts: ['hard-water'] })).conceptsChanged, 1)
    assert.equal(store.readForPaper(PAPER)[0].concept, '改过。')
    assert.deepEqual(readdirSync(dir).sort(), ['concepts.json', `${PAPER}.json`], 'no temp files left')
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('reading: no sources; answers only when the paper answers are readable; broken file means no cards', () => {
  const { root, dir, paperAssetsDir, store } = workspace()
  try {
    assert.deepEqual(store.readForPaper(PAPER), [])
    store.writePaper(PAPER, body({ cards: [card(), card({ id: 'c-2', nth: 1, testsThis: true })] }))
    const served = store.readForPaper(PAPER)
    assert.equal(JSON.stringify(served).includes('example.org'), false)
    assert.deepEqual([served[0].questionLine, served[1].concept], ['所以选 A。', '钙镁多的水。'])
    // 答案文件读不到：不给 questionLine；考的就是它的那张不给解释。
    rmSync(path.join(paperAssetsDir, PAPER, 'latest', 'paper-asset.json'))
    const closed = store.readForPaper(PAPER)
    assert.equal(JSON.stringify(closed).includes('所以选 A'), false)
    assert.deepEqual([closed[0].concept, closed[1].concept, closed[1].here], ['钙镁多的水。', undefined, undefined])
    writeFileSync(path.join(dir, `${PAPER}.json`), '{broken')
    assert.deepEqual(store.readForPaper(PAPER), [])
  } finally { rmSync(root, { recursive: true, force: true }) }
  const view = viewOf(card({ testsThis: true }), concepts()['hard-water'], false)
  assert.equal('here' in view || 'questionLine' in view || 'conceptId' in view, false)
})

test('routes: only Owner and the import agent may upload; reading never errors for a paper without cards', async () => {
  const { root, store } = workspace()
  try {
    const [get, put] = createReadingCardsRoutes()
    const call = async (route, session, extra = {}) => {
      let sent
      await route.handle({ request: {}, response: { setHeader() {} }, match: [null, PAPER], url: new URL(`http://x/api/reading-cards?paperId=${PAPER}`),
        context: { session, authMode: 'enforced', readingCardsStore: store, readJsonBody: async () => body(), sendJson: (_response, status, value) => { sent = { status, value } }, ...extra } })
      return sent
    }
    assert.deepEqual(await call(get, { role: 'member', accountKind: 'human' }), { status: 200, value: { paperId: PAPER, cards: [] } })
    assert.equal((await call(put, { role: 'member', accountKind: 'human' })).status, 403)
    assert.equal((await call(put, null)).status, 403)
    assert.equal((await call(put, { role: 'member', accountKind: 'import_agent' })).status, 200)
    assert.equal((await call(put, { role: 'owner', accountKind: 'human' })).status, 200)
    assert.equal((await call(get, { role: 'member', accountKind: 'human' })).value.cards.length, 1)
  } finally { rmSync(root, { recursive: true, force: true }) }
})
