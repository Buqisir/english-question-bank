import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { passageFingerprint } from '../../shared/content-fingerprint/fingerprint.mjs'
import { findAnchor, locateReadingCards, READING_CARDS_SCHEMA, readingCardSentenceHash } from '../../shared/reading-cards/cards.mjs'
import { createReadingCardsRoutes } from './routes.mjs'
import { closeTitleFontWorker, titleFontBytes, titleFontId } from './titleFont.mjs'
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
  assert.deepEqual([edited.placed.map(hit => [hit.card.id, hit.byAnchor]), edited.missing.map(({ id }) => id)], [[['c-3', true], ['c-4', true]], ['c-1', 'c-2']])
  assert.equal(locateReadingCards(source([P1.replace('common', 'rare')]), cards, { reattach: false }).placed.length, 0, 'writing new cards never falls back to the phrase')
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

test('after a repair a card follows its unchanged sentence, and only that', () => {
  const text = 'Some laugh at him. But he’ll have the last laugh. He mixes Western medicine–combining both.'
  const anchor = 'the last laugh'
  const own = card({ anchor, textHash: passageFingerprint(text), sentenceHash: readingCardSentenceHash(text, ...findAnchor(text, anchor)) })
  const seen = (paragraphs, overrides = {}) => {
    const src = source(paragraphs)
    const [hit] = locateReadingCards(src, [{ ...own, ...overrides }], { reattach: false }).placed
    return hit ? `${hit.leafId} ${src.streams[0].text.slice(hit.start, hit.end)}` : null
  }
  const repaired = text.replace('medicine–combining', 'medicine – combining')
  assert.equal(seen([text]), 'block:0 the last laugh')
  assert.equal(seen([repaired]), 'block:0 the last laugh', 'another sentence of the paragraph was repaired')
  assert.equal(seen([repaired], { sentenceHash: undefined }), null, 'a card without the sentence is not guessed at')
  assert.equal(seen(['New first paragraph.', repaired]), 'block:1 the last laugh', 'the paragraph moved')
  assert.equal(seen([repaired.replace('But he’ll', 'But  he’ll')]), 'block:0 the last laugh', 'spacing is not wording')
  assert.equal(seen(['He won the last laugh prize once.', repaired]), 'block:1 the last laugh', 'the phrase in another sentence is not this card')
  // 返修最常改的几样，落在它自己那一句里也不掉。
  const plain = 'First one. They called it a "last-ditch" effort - it worked. Then it ended'
  const typo = { anchor: 'last-ditch', textHash: passageFingerprint(plain), sentenceHash: readingCardSentenceHash(plain, ...findAnchor(plain, 'last-ditch')) }
  assert.equal(seen([plain.replace('"last-ditch"', '“last-ditch”').replace('First', 'The first')], typo), 'block:0 last-ditch”', 'straight quotes became curly')
  assert.equal(seen([plain.replace(' - ', '—').replace('last-ditch', 'last–ditch').replace('First', 'The first')], typo), 'block:0 last–ditch"', 'hyphens became dashes')
  assert.equal(seen([`${plain} here. ${text}`], typo), 'block:0 last-ditch"', 'two paragraphs joined into one')
  assert.equal(seen([`${text} ${plain}`]), 'block:0 the last laugh', 'joined, the other half')
  assert.equal(seen(['Now “do you live on a farm?” they ask.'], (text => ({ anchor: 'farm?"', sentenceHash: readingCardSentenceHash(text, ...findAnchor(text, 'farm?"')) }))('Now "do you live on a farm?" they ask')), 'block:0 farm?”', 'the mark stays after the closing punctuation')
  assert.equal(seen([plain.replace('worked', 'failed')], typo), null, 'one word of the sentence changed')
  const locate = paragraphs => locateReadingCards(source(paragraphs), [own]).placed[0].bySentence
  assert.deepEqual([locate([text]), locate([repaired])], [undefined, true], 'the paragraph wins; following a sentence is marked')
  // 反例：都不能自己跟过去。
  assert.equal(seen([repaired.replace('But he’ll', 'But she’ll')]), null, 'the sentence itself was edited')
  assert.equal(seen([repaired.replace('the last laugh', 'the final laugh')]), null, 'the phrase was edited')
  assert.equal(seen([repaired, 'Again. But he’ll have the last laugh. Done.']), null, 'the sentence occurs twice')
  assert.equal(seen([repaired], { groupId: 'group:other' }), null, 'another passage')
  assert.equal(seen([repaired], { leafKind: 'option' }), null, 'another kind of place')
  const twice = 'One. In all the last laugh is the last laugh. Two.'
  assert.equal(seen([`${twice} Three.`], { anchor, sentenceHash: readingCardSentenceHash(twice, ...findAnchor(twice, anchor)) }), null, 'the phrase occurs twice in its sentence')
})

test('when its sentence was reworded too, a card goes back to the only place its phrase has', () => {
  const text = 'They found the ferrofluid in 1963. Others laughed.'
  const own = card({ anchor: 'ferrofluid', here: '磁流体。', textHash: '0'.repeat(16), sentenceHash: '1'.repeat(16) })
  const seen = (paragraphs, ...cards) => {
    const src = source(paragraphs)
    return locateReadingCards(src, cards.length ? cards : [own]).placed.map(hit => [hit.leafId, src.streams[0].text.slice(hit.start, hit.end), hit.byAnchor])
  }
  assert.deepEqual(seen(['Another one.', text]), [['block:1', 'ferrofluid', true]])
  assert.deepEqual(seen([text.replace('the ferrofluid', 'the ferrofluids')]), [], 'inside a longer word is not the phrase')
  assert.deepEqual(seen([text, 'More ferrofluid.']), [], 'two places')
  assert.deepEqual(seen([text, 'Ferrofluid again.']), [], 'two places, one of them capitalised')
  assert.deepEqual(seen([text], { ...own, leafKind: 'option' }), [])
  assert.deepEqual(seen([text], { ...own, groupId: 'group:other' }), [])
  for (const field of ['here', 'concept', 'questionLine']) assert.deepEqual(seen([text], { ...own, [field]: '文中写的是 1993 年，实际是 1992 年。' }), [], `${field} tells of a misprint`)
  // 注释改对以后，讲旧注释的说明也过时了；只是提到括号的不算。
  for (const here of ['原文括号里注的“磁铁”只是其中一种。', '卷子括号里注的是 Magnet Oil。']) assert.deepEqual(seen([text], { ...own, here }), [], here)
  assert.equal(seen([text], { ...own, here: '括号里说它和磁场有关。' }).length, 1)
  assert.deepEqual(seen([text], own, { ...own, id: 'c-2', nth: 1 }), [], 'two cards for one remaining place')
  const kept = { ...own, id: 'c-2', textHash: passageFingerprint(text) }
  assert.deepEqual(seen([text], own, kept), [['block:0', 'ferrofluid', undefined]], 'the place already has its card')
})

test('validation refuses bad cards and does not cap how many there are', () => {
  assert.throws(() => validateReadingCards(body(), 'paper-other'), /地址/)
  assert.throws(() => validateReadingCards(body({ cards: [card({ textHash: 'x' })] })), /指纹/)
  assert.throws(() => validateReadingCards(body({ cards: [card({ sentenceHash: 'x' })] })), /句子指纹/)
  assert.equal(validateReadingCards(body({ cards: [card({ sentenceHash: '0123456789abcdef' })] })).document.cards[0].sentenceHash, '0123456789abcdef')
  assert.equal('sentenceHash' in validateReadingCards(body()).document.cards[0], false)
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
    store.writePaper(PAPER, body({ cards: [card(), card({ id: 'c-2', nth: 1, testsThis: true }), card({ id: 'c-3', leafKind: 'option' }), card({ id: 'c-4', leafKind: 'option-bank' })] }))
    const served = store.readForPaper(PAPER)
    assert.equal(JSON.stringify(served).includes('example.org'), false)
    assert.deepEqual([served[0].questionLine, served[1].concept], ['所以选 A。', '钙镁多的水。'])
    assert.deepEqual(served.map(item => item.id), ['c-1', 'c-2', 'c-3', 'c-4'])
    // 答案文件读不到：不给 questionLine；考的就是它的那张不给解释；标在选项里的整张不给。
    rmSync(path.join(paperAssetsDir, PAPER, 'latest', 'paper-asset.json'))
    const closed = store.readForPaper(PAPER)
    assert.equal(JSON.stringify(closed).includes('所以选 A'), false)
    assert.deepEqual(closed.map(item => item.id), ['c-1', 'c-2'])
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
    const [get, list, , , stored, put] = createReadingCardsRoutes()
    const call = async (route, session, extra = {}) => {
      let sent
      await route.handle({ request: {}, response: { setHeader() {} }, match: [null, PAPER], url: new URL(`http://x/api/reading-cards?paperId=${PAPER}`),
        context: { session, authMode: 'enforced', readingCardsStore: store, readJsonBody: async () => body(), sendJson: (_response, status, value) => { sent = { status, value } }, ...extra } })
      return sent
    }
    assert.deepEqual(await call(get, { role: 'member', accountKind: 'human' }), { status: 200, value: { paperId: PAPER, cards: [] } })
    assert.equal((await call(put, { role: 'member', accountKind: 'human' })).status, 403)
    assert.equal((await call(put, null)).status, 403)
    const agent = { role: 'member', accountKind: 'import_agent' }
    for (const route of [list, stored]) assert.equal((await call(route, { role: 'member', accountKind: 'human' })).status, 403)
    assert.equal((await call(stored, agent)).status, 404)
    assert.deepEqual((await call(list, agent)).value, { papers: [], concepts: {}, pictures: {} })
    assert.equal((await call(put, { role: 'member', accountKind: 'import_agent' })).status, 200)
    assert.equal((await call(put, { role: 'owner', accountKind: 'human' })).status, 200)
    assert.equal((await call(get, { role: 'member', accountKind: 'human' })).value.cards.length, 1)
    // 读回的原样能直接再 PUT 回去：出处、共用条目编号都在，没用到的条目不带。
    const kept = (await call(stored, agent)).value
    assert.deepEqual(kept, { ...body(), concepts: { 'hard-water': concepts()['hard-water'] } })
    assert.deepEqual((await call(list, agent)).value, { papers: [{ paperId: PAPER, cards: 1, withoutSentence: 1 }], concepts: concepts(), pictures: {} })
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('the title font holds the bold characters of the titles this viewer may see, under a name of its own', async () => {
  const { root, paperAssetsDir, store } = workspace()
  try {
    const han = { ...concepts(), 'control-group': { ...concepts()['control-group'], title: 'control group 对照组' } }
    store.writePaper(PAPER, body({ concepts: han, cards: [card(), card({ id: 'c-2', conceptId: 'control-group', leafKind: 'option-bank' })] }))
    const routes = createReadingCardsRoutes()
    const get = async (target, cacheControl) => {
      const url = new URL(target, 'http://x')
      const sent = {}
      const response = { setHeader() {}, getHeader: () => cacheControl, writeHead(status, headers) { Object.assign(sent, { status, headers }) }, end(bytes) { sent.bytes = bytes } }
      const context = { readingCardsStore: store, sendJson: (_response, status, value) => Object.assign(sent, { status, value }) }
      const route = routes.find(item => item.method === 'GET' && item.pattern.test(url.pathname))
      await route.handle({ request: {}, response, context, url, match: url.pathname.match(route.pattern) })
      return sent
    }
    const { value } = await get(`/api/reading-cards?paperId=${PAPER}`)
    assert.match(value.titleFont, /^[0-9a-f]{32}$/)
    const font = await get(`/api/reading-cards/title-font/${value.titleFont}.otf?paperId=${PAPER}`)
    assert.equal(font.status, 200)
    assert.match(font.headers['cache-control'], /immutable/)
    assert.equal(font.bytes.toString('latin1', 0, 4), 'OTTO')
    // 切字体在 worker 里（BUB-712）：同一编号同时来只切一次；闲下来停掉的 worker，下次照样切出一样的。
    const titles = [{ title: '对照组' }]
    const first = titleFontBytes(titles)
    assert.equal(titleFontBytes([{ title: '组对照' }]), first)
    const before = await first
    await closeTitleFontWorker()
    assert.ok(before.equals(await titleFontBytes(titles)))
    // 员工读还没公开的卷：读卡那一步写了不许存，字体也不许存。
    assert.equal((await get(`/api/reading-cards/title-font/${value.titleFont}.otf?paperId=${PAPER}`, 'private, no-store')).headers['cache-control'], 'private, no-store')
    // 上下标不归它管：照卷面的规则由 Termes 的那一片画。
    assert.equal(titleFontId([{ title: 'CO₂ 对照组' }]), titleFontId([{ title: '对照组 10⁴' }]))
    assert.equal(titleFontId([{ title: 'CO₂' }]), null)
    assert.ok(font.bytes.length < 20_000, `${font.bytes.length}`)
    assert.ok(font.bytes.includes('EQBWebHanSerif') && !font.bytes.includes('SourceHanSerif'))
    assert.equal((await get(`/api/reading-cards/title-font/${'0'.repeat(32)}.otf?paperId=${PAPER}`)).status, 404)
    // 答案读不到的人看不到选项里的那张卡，它标题的字也不给。
    rmSync(path.join(paperAssetsDir, PAPER, 'latest', 'paper-asset.json'))
    const closed = await get(`/api/reading-cards?paperId=${PAPER}`)
    assert.equal(closed.value.titleFont, undefined)
    assert.equal((await get(`/api/reading-cards/title-font/${value.titleFont}.otf?paperId=${PAPER}`)).status, 404)
  } finally { rmSync(root, { recursive: true, force: true }) }
})
