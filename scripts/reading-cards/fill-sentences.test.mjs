import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { createReadingCardsStore } from '../../server/reading-cards/store.mjs'
import { passageFingerprint } from '../../shared/content-fingerprint/fingerprint.mjs'
import { locateReadingCards, READING_CARDS_SCHEMA } from '../../shared/reading-cards/cards.mjs'
import { addSentences, restore, write } from './fill-sentences.mjs'

const PAPER = 'paper-x'
const GROUP = 'group:paper-x:reading-a'
const TEXT = 'Some laugh. But he will have the last laugh. The end is near.'
const source = text => ({ streams: [{ streamId: 's', groupId: GROUP, text, leaves: [{ kind: 'paragraph', id: 'b', start: 0, end: text.length }] }] })
const card = (id, anchor, text = TEXT) => ({ id, conceptId: 'k', groupId: GROUP, leafKind: 'paragraph', textHash: passageFingerprint(text), anchor, nth: 0,
  here: '这里。', questionNo: null, questionLine: '', testsThis: false })
const body = () => ({ schemaVersion: READING_CARDS_SCHEMA, paperId: PAPER, cards: [card('c-1', 'last laugh'), card('c-2', 'The end'), card('c-3', 'gone', 'An older text, gone.')],
  concepts: { k: { category: '俗语', title: 't', concept: 'c', sources: ['https://example.org'] } } })

test('only the sentence is added; a card that has lost its place is left alone and named', () => {
  const stored = body()
  const { document, added, missing } = addSentences(stored, source(TEXT))
  assert.deepEqual([added, missing], [2, ['c-3']])
  assert.deepEqual(document.cards.map(({ sentenceHash: _hash, ...rest }) => rest), stored.cards)
  assert.equal('sentenceHash' in document.cards[2], false)
  assert.equal(addSentences(document, source(TEXT)).added, 0, 'running it again adds nothing')
  assert.equal(locateReadingCards(source(TEXT.replace('Some laugh', 'Some smile')), document.cards).placed.length, 2)
})

test('write and restore: refuse a paper somebody changed, resume after a stop, touch no shared entry', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'fill-sentences-'))
  try {
    const store = createReadingCardsStore({ paperAssetsDir: root, dir: path.join(root, 'cards') })
    store.writePaper(PAPER, body())
    const before = store.readStored(PAPER)
    const { document: after } = addSentences(before, source(TEXT))
    for (const [when, value] of [['before', before], ['after', after]]) {
      mkdirSync(path.join(root, 'work', when), { recursive: true })
      writeFileSync(path.join(root, 'work', when, `${PAPER}.json`), JSON.stringify(value))
    }
    let puts = 0
    const get = async () => ({ status: 200, body: store.readStored(PAPER) })
    get.put = async (_target, value) => { puts += 1; assert.equal('concepts' in value, false); return { status: 200, body: store.writePaper(PAPER, value) } }
    const run = (action, extra = {}) => action({ dir: path.join(root, 'work'), get, wait: async () => {}, log: () => {}, ...extra })
    await run(write)
    assert.deepEqual(store.readStored(PAPER), after)
    await run(write)
    assert.equal(puts, 1, 'a paper already written is skipped')
    await run(restore, { papers: [PAPER] })
    assert.deepEqual(store.readStored(PAPER), before)
    store.writePaper(PAPER, { ...body(), cards: body().cards.slice(1) })
    await assert.rejects(run(write), /有人改过/)
    assert.equal(store.readStored(PAPER).cards.length, 2)
  } finally { rmSync(root, { recursive: true, force: true }) }
})
