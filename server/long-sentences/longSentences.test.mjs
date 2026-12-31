import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { compileFixture } from '../../shared/sentence-analysis/compileFixture.mjs'
import { TOKENIZER_VERSION } from '../../shared/sentence-analysis/constants.mjs'
import { mainSample } from '../../shared/sentence-analysis/fixtures/core-samples.mjs'
import { LONG_SENTENCES_SCHEMA, locateLongSentences, packAnalysis, sentenceKey, unpackAnalysis } from '../../shared/sentence-analysis/premade.mjs'
import { validateSentenceAnalysis } from '../../shared/sentence-analysis/validate.mjs'
import { createLongSentencesRoutes } from './routes.mjs'
import { createLongSentencesStore, validateLongSentences } from './store.mjs'

const PAPER = 'paper-test-long'
const GROUP = `group:${PAPER}:reading.a`
const TEXT = mainSample.sentenceText
const analysis = packAnalysis(compileFixture(mainSample, { id: 'x' }))
const sentence = (overrides = {}) => ({ id: '101-001', text: TEXT, analysis, ...overrides })
const blank = (overrides = {}) => sentence({ id: '101-002', shown: TEXT.replace('postponed', '__56__ (postpone)'), ...overrides })
const body = (overrides = {}) => ({ schemaVersion: LONG_SENTENCES_SCHEMA, tokenizerVersion: TOKENIZER_VERSION, paperId: PAPER, sentences: [sentence(), blank()], ...overrides })

const source = (...paragraphs) => {
  let at = 0
  const leaves = paragraphs.map((text, index) => {
    const leaf = { kind: 'paragraph', id: `block:${index}`, start: at, end: at + text.length }
    at += text.length + 1
    return leaf
  })
  return { streams: [{ streamId: 's', groupId: GROUP, text: paragraphs.join('\n'), leaves }] }
}
const placedText = (from, ...sentences) => locateLongSentences(from, sentences).placed.map(hit => from.streams[0].text.slice(hit.start, hit.end))

test('stored without tokens and source, and comes back as a valid analysis', () => {
  assert.deepEqual(Object.keys(analysis).filter(field => ['tokens', 'source', 'producer'].includes(field)), [])
  const back = unpackAnalysis(sentence(), { paperId: PAPER, sourceRevision: 'r', streamId: 's', start: 3, end: 9 })
  assert.equal(validateSentenceAnalysis(back).ok, true)
  assert.deepEqual([back.source.sentenceText, back.source.start], [TEXT, 3])
})

test('a sentence is found by its letters: quotes, dashes, spaces and case may be repaired, words may not', () => {
  const own = { ...sentence(), text: 'The plan, she said, “isn’t ready – not yet”.' }
  assert.deepEqual(placedText(source('Before.', "It rains. The plan, she said, 'isn't ready—not  yet'. After."), own), ["The plan, she said, 'isn't ready—not  yet'."])
  assert.equal(locateLongSentences(source('The plan, she said, “isn’t ready, not today”.'), [own]).missing.length, 1)
  assert.equal(locateLongSentences(source('Forethe plan, she said, isn’t ready – not yet.'), [own]).missing.length, 1, 'both ends fall on word edges')
  assert.equal(locateLongSentences(source('Go on.'), [{ ...own, text: 'Go on.' }]).missing.length, 1, 'too short to tell apart')
  assert.deepEqual(placedText(source('“We left. The plan, she said, isn’t ready, not yet.”'), { ...own, text: 'The plan, she said, isn’t ready, not yet.' }), ['The plan, she said, isn’t ready, not yet.'])
})

test('a sentence with a blank is matched as printed, with the question number and the hint', () => {
  const own = { ...sentence(), text: 'He slowly walked home, his coat dripping.', shown: '__57__ slowly __58__ (walk) home, his coat dripping.' }
  assert.deepEqual(placedText(source('It ended. 57slowly 58(walk) home, his coat dripping. Then'), own), ['57slowly 58(walk) home, his coat dripping.'])
  assert.equal(locateLongSentences(source('He slowly walked home, his coat dripping.'), [own]).missing.length, 1)
})

test('upload: every sentence is checked, unknown fields dropped, anything wrong refuses the paper', () => {
  assert.deepEqual(validateLongSentences(body({ note: 'x', sentences: [sentence({ ty: [1] })] })).sentences, [sentence()])
  const bad = [
    body({ schemaVersion: 'x' }), body({ tokenizerVersion: 'x' }), body({ paperId: '../x' }), body({ paperId: 'papers' }), body({ sentences: {} }),
    body({ sentences: [sentence(), sentence()] }), body({ sentences: [sentence(), sentence({ id: 'b' })] }), body({ sentences: [sentence({ id: 'A B' })] }),
    body({ sentences: [sentence({ text: TEXT.replace('decision', '__1__') })] }), body({ sentences: [sentence({ shown: TEXT })] }), body({ sentences: [sentence({ analysis: null })] }),
    body({ sentences: [sentence({ text: 'The committee waits.' })] }),
  ]
  for (const [index, one] of bad.entries()) assert.throws(() => validateLongSentences(one), error => error.status === 400, `bad ${index}`)
  assert.throws(() => validateLongSentences(body(), 'paper-other'), /地址/)
})

function workspace() {
  const root = mkdtempSync(path.join(tmpdir(), 'long-sentences-'))
  const latest = path.join(root, 'assets', PAPER, 'latest')
  mkdirSync(latest, { recursive: true })
  writeFileSync(path.join(latest, 'paper-asset.json'), '{}')
  const dir = path.join(root, 'long')
  return { root, latest, dir, store: createLongSentencesStore({ paperAssetsDir: path.join(root, 'assets'), dir, warn: () => {} }) }
}

test('read: only a visible paper, never an answer without the answers, and nothing after the tokenizer changed', () => {
  const { root, latest, dir, store } = workspace()
  try {
    assert.deepEqual([store.readForPaper(PAPER), store.readStored(PAPER), store.listPapers()], [[], null, []])
    assert.deepEqual(store.writePaper(PAPER, body()), { paperId: PAPER, sentences: 2 })
    assert.deepEqual(store.readForPaper(PAPER).map(one => one.id), ['101-001', '101-002'])
    assert.deepEqual(store.listPapers(), [{ paperId: PAPER, sentences: 2, withBlanks: 1 }])
    assert.deepEqual(store.readStored(PAPER), body())
    rmSync(path.join(latest, 'paper-asset.json'))
    assert.ok(!JSON.stringify(store.readForPaper(PAPER)).includes('101-002'))
    writeFileSync(path.join(latest, 'paper-asset.json'), '{}')
    const file = path.join(dir, `${PAPER}.json`)
    writeFileSync(file, readFileSync(file, 'utf8').replace(TOKENIZER_VERSION, 'older'))
    assert.deepEqual(store.readForPaper(PAPER), [])
    assert.throws(() => store.readForPaper('../x'), /paperId/)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('routes: anyone who sees the paper reads, only Owner and the import agent write or list', async () => {
  const { root, store } = workspace()
  try {
    const routes = createLongSentencesRoutes()
    const call = async (method, target, session) => {
      const url = new URL(`http://x${target}`)
      const route = routes.find(item => item.method === method && item.pattern.test(url.pathname))
      const sent = {}
      await route.handle({ request: {}, response: { setHeader() {} }, match: route.pattern.exec(url.pathname), url, context: { session, authMode: 'enforced', longSentencesStore: store,
        readJsonBody: async () => body(), sendJson: (_response, status, value) => Object.assign(sent, { status, value }) } })
      return sent
    }
    const member = { role: 'member', accountKind: 'human' }
    const agent = { role: 'member', accountKind: 'import_agent' }
    assert.equal((await call('PUT', `/api/long-sentences/${PAPER}`, member)).status, 403)
    assert.deepEqual((await call('PUT', `/api/long-sentences/${PAPER}`, agent)).value, { ok: true, paperId: PAPER, sentences: 2 })
    assert.equal((await call('PUT', '/api/long-sentences/paper-other', agent)).status, 400)
    assert.equal((await call('GET', `/api/long-sentences?paperId=${PAPER}`, member)).value.sentences.length, 2)
    assert.equal((await call('GET', '/api/long-sentences?paperId=../x', member)).status, 400)
    assert.equal((await call('GET', '/api/long-sentences/papers', member)).status, 403)
    assert.equal((await call('GET', '/api/long-sentences/papers', { role: 'owner', accountKind: 'human' })).value.papers.length, 1)
    assert.equal((await call('GET', `/api/long-sentences/${PAPER}`, agent)).value.sentences.length, 2)
    assert.equal((await call('GET', '/api/long-sentences/paper-none', agent)).status, 404)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('the key folds nothing but case and marks', () => {
  assert.equal(sentenceKey('It’s 3 p.m. — Go!'), sentenceKey("it's 3 p.m. - go"))
  assert.notEqual(sentenceKey('a café'), sentenceKey('a cafe'))
})
