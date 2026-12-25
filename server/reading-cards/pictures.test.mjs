import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { passageFingerprint } from '../../shared/content-fingerprint/fingerprint.mjs'
import { READING_CARDS_SCHEMA } from '../../shared/reading-cards/cards.mjs'
import { plan, restore, write } from '../../scripts/reading-cards/pictures.mjs'
import { pictureProblem } from './pictures.mjs'
import { createReadingCardsRoutes } from './routes.mjs'
import { createReadingCardsStore, viewOf } from './store.mjs'

const PAPER = 'paper-x'
const svg = (d = 'M0 0h9v9z', inside = '') => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 512"><g fill="#000000" stroke="none">\n<path d="${d}"/></g>${inside}</svg>`
const card = overrides => ({ id: 'c-1', conceptId: 'c-1', groupId: 'group:paper-x:reading-a', leafKind: 'paragraph', textHash: passageFingerprint('x'), anchor: 'x', nth: 0,
  here: '这里。', questionNo: 3, questionLine: '选 A。', testsThis: false, ...overrides })
const concept = title => ({ category: '俗语', title, concept: 'c', sources: [] })
const body = () => ({ schemaVersion: READING_CARDS_SCHEMA, paperId: PAPER, cards: [card(), card({ id: 'c-2', conceptId: 'c-2', nth: 1, testsThis: true })], concepts: { 'c-1': concept('a'), 'c-2': concept('b') } })

function workspace() {
  const root = mkdtempSync(path.join(tmpdir(), 'card-pictures-'))
  const assets = path.join(root, 'assets', PAPER, 'latest')
  mkdirSync(assets, { recursive: true })
  writeFileSync(path.join(assets, 'paper-asset.json'), '{}')
  const store = createReadingCardsStore({ paperAssetsDir: path.join(root, 'assets'), dir: path.join(root, 'cards'), warn: () => {} })
  store.writePaper(PAPER, body())
  return { root, store }
}

test('only drawing gets in: no script, style, text, link or reference, and the canvas is fixed', () => {
  assert.equal(pictureProblem(svg()), null)
  assert.equal(pictureProblem(`<?xml version="1.0" encoding="UTF-8"?>\n${svg()}\n`), null)
  assert.equal(pictureProblem(svg('M0 0', '<metadata><c2pa:manifest>AAAW+/=</c2pa:manifest></metadata>').replace('<svg ', '<svg xmlns:c2pa="http://c2pa.org/manifest" ')), null)
  const bad = [
    svg('M0 0', '<script>alert(1)</script>'), svg('M0 0', '<style>path{}</style>'), svg('M0 0', '<text>hi</text>'), svg('M0 0', 'hi'),
    svg('M0 0', '<image href="https://example.org/a.png"/>'), svg('M0 0', '<use href="#a"/>'), svg('M0 0', '<foreignObject/>'), svg('M0 0', '<metadata>hello, world</metadata>'),
    svg('M0 0', '<path onload="x" d="M0 0"/>'), svg('M0 0', '<path style="fill:red" d="M0 0"/>'), svg('M0 0', '<path fill="url(#a)" d="M0 0"/>'), svg('M0 0', '<path fill="url (https://e.org)" d="M0 0"/>'),
    svg('M0 0', '<path d="&#106;"/>'), svg('M0 0', '<path fill="u\\72l(//e.org/a#b)" d="M0 0"/>'), svg('M0 0', '<path\u00a0d="M0 0"/>'), svg('M0\u0001 0'), svg('M0 0', '<metadata><c2pa:manifest>AAAA</c2pa:manifest></metadata>'), svg('M0 0', '<!-- x -->'), svg('M0 0', '<path d="M0 0">'), svg('M0 0', '</g>'), `<!DOCTYPE svg [<!ENTITY a "b">]>${svg()}`,
    svg('M0 0', svg()), svg() + svg(), svg().replace('0 0 1024 512', '0 0 512 512'), svg().replace('http://www.w3.org/2000/svg', 'http://www.w3.org/1999/xhtml'),
    svg().replace(/<path[^>]*>/, ''), '<svg', '', null, svg('M'.repeat(300_000)),
  ]
  for (const picture of bad) assert.ok(pictureProblem(picture), String(picture).slice(0, 160))
})

test('a picture goes with the shared entry, only next to an explanation, and survives a new upload of the cards', () => {
  const { root, store } = workspace()
  try {
    store.writePictures({ pictures: { 'c-1': svg(), 'c-2': svg() } })
    const id = store.listPictures()['c-1']
    assert.equal(readdirSync(path.join(root, 'cards/pictures')).length, 1, 'the same drawing is kept once')
    assert.equal(store.readPicture(id).toString(), svg())
    assert.equal(store.readPicture('../concepts'), null)
    assert.deepEqual(store.readForPaper(PAPER).map(view => view.picture), [id, id])
    store.writePaper(PAPER, body())
    assert.deepEqual(store.readForPaper(PAPER).map(view => view.picture), [id, id])
    assert.deepEqual(store.listPapers().map(paper => paper.paperId), [PAPER])
    assert.throws(() => store.writePaper('pictures', { ...body(), paperId: 'pictures' }), /paperId/)
    assert.deepEqual([card(), card({ testsThis: true })].map(own => viewOf(own, concept('a'), false, id).picture), [id, undefined], 'nothing drawn for the word the question asks about')
    writeFileSync(path.join(root, 'cards/pictures.json'), '{')
    assert.deepEqual(store.readForPaper(PAPER).map(view => ['picture' in view, view.concept]), [[false, 'c'], [false, 'c']], 'a broken list costs the pictures, not the cards')
    assert.equal(store.listPictures(), null)
    assert.throws(() => store.writePictures({ pictures: { 'c-1': svg() } }), 'a broken list is never written over')
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('upload: all or nothing, a different picture has to be named, unknown entries are refused', () => {
  const { root, store } = workspace()
  try {
    assert.throws(() => store.writePictures({ pictures: { 'c-1': svg(), 'c-2': svg('M0 0', '<text>x</text>') } }), /c-2 的图不行/)
    assert.throws(() => store.writePictures({ pictures: { nobody: svg() } }), /nobody/)
    assert.throws(() => store.writePictures({}), /没有要写/)
    assert.throws(() => store.writePictures({ pictures: { 'c-1': svg() }, remove: ['c-1'] }), /又写又撤/)
    assert.deepEqual(store.listPictures(), {})
    store.writePictures({ pictures: { 'c-1': svg() } })
    assert.throws(() => store.writePictures({ pictures: { 'c-1': svg('M1 1') } }), error => error.status === 409)
    assert.deepEqual(store.writePictures({ pictures: { 'c-1': svg('M1 1') }, from: { 'c-1': store.listPictures()['c-1'] } }), { written: 1, changed: 1, removed: 0 })
    assert.throws(() => store.writePictures({ remove: ['c-1'], from: { 'c-1': '0'.repeat(32) } }), error => error.status === 409)
    assert.deepEqual(store.writePictures({ remove: ['c-1'], from: store.listPictures() }), { written: 0, changed: 0, removed: 1 })
    assert.deepEqual(store.listPictures(), {})
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('routes: only Owner and the import agent write; a picture is served as an inert, long-cached file', async () => {
  const { root, store } = workspace()
  try {
    const routes = createReadingCardsRoutes()
    const call = async (method, pathname, session) => {
      const route = routes.find(item => item.method === method && item.pattern.test(pathname))
      const sent = {}
      const response = { setHeader() {}, writeHead(status, headers) { Object.assign(sent, { status, headers }) }, end(bytes) { sent.bytes = bytes } }
      await route.handle({ request: {}, response, match: route.pattern.exec(pathname), url: new URL(`http://x${pathname}`), context: { session, authMode: 'enforced', readingCardsStore: store,
        readJsonBody: async () => ({ pictures: { 'c-1': svg() } }), sendJson: (_response, status, value) => Object.assign(sent, { status, value }) } })
      return sent
    }
    const member = { role: 'member', accountKind: 'human' }
    assert.equal((await call('PUT', '/api/reading-cards/pictures', member)).status, 403)
    assert.equal((await call('PUT', '/api/reading-cards/pictures', { role: 'member', accountKind: 'import_agent' })).status, 200)
    const id = store.listPictures()['c-1']
    const served = await call('GET', `/api/reading-cards/pictures/${id}.svg`, member)
    assert.deepEqual([served.status, served.headers['content-type'], served.bytes.toString()], [200, 'image/svg+xml; charset=utf-8', svg()])
    assert.match(served.headers['cache-control'], /immutable/)
    assert.match(served.headers['content-security-policy'], /default-src 'none'/)
    assert.equal((await call('GET', `/api/reading-cards/pictures/${'0'.repeat(32)}.svg`, member)).status, 404)
    assert.deepEqual((await call('GET', '/api/reading-cards/papers', { role: 'owner', accountKind: 'human' })).value.pictures, { 'c-1': id })
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('the upload command: matches by card id and alsoOn, writes, resumes, refuses what others changed, and restores', async () => {
  const { root, store } = workspace()
  try {
    const svgs = path.join(root, 'svgs')
    mkdirSync(svgs)
    writeFileSync(path.join(svgs, 'c-1--one.svg'), svg('M5 5'))
    writeFileSync(path.join(svgs, 'c-9--not-online.svg'), svg('M9 9'))
    writeFileSync(path.join(root, 'list.json'), JSON.stringify([{ cardId: 'c-1', alsoOn: ['c-2', 'gone'] }, { cardId: 'c-9', alsoOn: [] }]))
    store.writePictures({ pictures: { 'c-2': svg('M2 2') } })
    const before = store.listPictures()
    let puts = 0
    const get = async () => ({ status: 200, body: { concepts: store.readConcepts(), pictures: store.listPictures() } })
    get.file = async (target, file) => writeFileSync(file, store.readPicture(/([0-9a-f]{32})\.svg$/.exec(target)[1]))
    get.put = async (_target, value) => { puts += 1; return { status: 200, body: store.writePictures(value) } }
    const run = (action, extra = {}) => action({ dir: path.join(root, 'work'), svgDirs: [svgs], lists: [path.join(root, 'list.json')], get, wait: async () => {}, log: () => {}, ...extra })
    assert.deepEqual(await run(plan), { files: 2, add: 1, change: 1, same: 0, absent: 1 })
    await assert.rejects(run(plan), /已经有一次计划/)
    await assert.rejects(run(write), /--replace/)
    await run(write, { replace: true })
    const after = store.listPictures()
    assert.equal(after['c-1'], after['c-2'])
    assert.equal(store.readPicture(after['c-1']).toString(), readFileSync(path.join(svgs, 'c-1--one.svg'), 'utf8'))
    assert.deepEqual(await run(write, { replace: true }), { entries: 2, written: 0 })
    assert.equal(puts, 1)
    await run(restore)
    assert.deepEqual(store.listPictures(), before)
    store.writePictures({ pictures: { 'c-1': svg('M7 7') } })
    await assert.rejects(run(write, { replace: true }), /被改过/)
    store.writePictures({ remove: ['c-1'], from: store.listPictures() })
    const other = svg('M8 8')
    // One picture a request; somebody changes the second entry in between.
    await assert.rejects(run(write, { replace: true, batchBytes: 1, wait: async () => { store.writePictures({ pictures: { 'c-2': other }, from: store.listPictures() }) } }), /现在是别的图/)
    assert.equal(store.readPicture(store.listPictures()['c-2']).toString(), other)
  } finally { rmSync(root, { recursive: true, force: true }) }
})
