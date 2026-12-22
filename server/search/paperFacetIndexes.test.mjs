// BUB-559: the facet indexes behind similar search are built off the request path, re-read only
// what a publish changed, and never return a paper the reader may not see.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { findOwningPaper } from '../figures/owningPaper.mjs'
import { groupHidden, paperHidden, withPublicationReader } from '../paper-canonical/visibility.mjs'
import { backgroundTurns } from './backgroundTurns.mjs'
import { awaitLibraryIndexes, libraryIndexesReady } from './libraryScan.mjs'
import { createPaperFacetIndexes, visibleFacetIndex } from './paperFacetIndexes.mjs'
import { createSimilarQuestionsStore } from './similarQuestions.mjs'
import { createSimilarVectorStore, listPendingVectors } from './similarVectors.mjs'
import { createTeachingFacetIndex } from './teachingFacets.mjs'

const STAFF = { session: { role: 'owner', accountKind: 'human' } }
const MEMBER = { session: { role: 'member', accountKind: 'human' } }

function fixture(t, papers = ['a', 'b', 'c']) {
  const root = mkdtempSync(path.join(tmpdir(), 'paper-facets-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const assets = path.join(root, 'assets')
  const file = path.join(root, 'bank.sqlite')
  const db = new DatabaseSync(file)
  db.exec(`CREATE TABLE canonical_paper_publications (paper_id TEXT, version_name TEXT, is_current INTEGER,
    visibility TEXT, publication_digest TEXT, source_asset_version INTEGER);
    CREATE TABLE sources (id TEXT, file_ref TEXT); CREATE TABLE passages (id TEXT, source_id TEXT);
    CREATE TABLE question_groups (id TEXT, passage_id TEXT)`)
  const publish = (id, version = 1, skill = 'detail') => {
    const paperId = `paper-${id}`
    const groupId = `group:${paperId}:reading`
    const dir = path.join(assets, paperId, 'versions', `v${version}`)
    mkdirSync(path.join(dir, 'analyses'), { recursive: true })
    writeFileSync(path.join(dir, 'paper-asset.json'), JSON.stringify({
      paper: { paperId, title: `卷 ${id}` },
      content: { groups: { [groupId]: { groupType: 'reading', title: '阅读', questionIds: [`${id}-q1`] } } },
    }))
    writeFileSync(path.join(dir, 'analyses/reading-choice-analysis-v1.json'), JSON.stringify({
      schemaVersion: 'reading-choice-analysis-v1', paperId, questions: { [`${id}-q1`]: { skill: { primary: skill } } },
    }))
    db.prepare('DELETE FROM canonical_paper_publications WHERE paper_id = ?').run(paperId)
    db.prepare("INSERT INTO canonical_paper_publications VALUES (?, ?, 1, 'public', ?, ?)")
      .run(paperId, `v${version}`, `sha256:${paperId}:${version}`, version)
    for (const [table, row] of [['sources', [id, `paper-assets/${paperId}/versions/v${version}/x`]], ['passages', [id, id]], ['question_groups', [groupId, id]]]) {
      db.prepare(`DELETE FROM ${table} WHERE id = ?`).run(row[0])
      db.prepare(`INSERT INTO ${table} VALUES (?, ?)`).run(...row)
    }
    return groupId
  }
  const ids = papers.map(id => publish(id))
  const setVisibility = (id, visibility) =>
    db.prepare('UPDATE canonical_paper_publications SET visibility = ? WHERE paper_id = ?').run(visibility, `paper-${id}`)
  const as = (actor, action) => withPublicationReader(actor, () => new DatabaseSync(file, { readOnly: true }), { setHeader() {} }, action)
  const create = (options = {}) => createPaperFacetIndexes({ paperAssetsDir: assets, runWithReader: action => as(STAFF, action), warn() {}, ...options })
  // The request's view, wired as api.mjs getTeachingFacetIndex does.
  const visibleIds = (index, actor) => as(actor, () =>
    [...visibleFacetIndex(index.getIndex(), (id, facets) => !groupHidden(id) && !paperHidden(facets.paperId))].map(([id]) => id).sort())
  t.after(() => db.close())
  return { assets, ids, publish, setVisibility, as, create, visibleIds }
}

test('one build holds the same rows as the one-go builders', async t => {
  const { assets, as, create, ids } = fixture(t)
  const index = create()
  assert.equal(index.isWarm(), false)
  await index.build()
  const expected = await as(STAFF, () => createTeachingFacetIndex({ paperAssetsDir: assets, warn() {} }).getIndex())
  assert.deepEqual(index.getIndex(), expected)
  assert.deepEqual([...index.getRawIndex().paperMetaByGroupId.keys()], ids)
  assert.equal(index.getRawIndex().questionFacetById.get('a-q1').skill.primary, 'detail')
  assert.deepEqual(index.stats(), { papers: 3, read: 3 })
})

test('callers share one build, and a publish re-reads only the changed paper', async t => {
  const f = fixture(t)
  let readers = 0
  const index = f.create({ runWithReader: action => { readers += 1; return f.as(STAFF, action) } })
  await Promise.all([index.build(), index.build(), index.build()])
  assert.equal(readers, 1)
  const before = index.getIndex()
  f.publish('b', 2, 'inference')
  index.invalidate()
  await index.build()
  assert.deepEqual(index.stats(), { papers: 3, read: 1 })
  assert.notEqual(index.getIndex(), before, 'the index is replaced whole')
  assert.deepEqual([...before.get('group:paper-b:reading').skills], ['detail'], 'the old index is not edited in place')
  assert.deepEqual([...index.getIndex().get('group:paper-b:reading').skills], ['inference'])
})

test('a publish during a build starts it over instead of keeping the outdated index', async t => {
  const f = fixture(t)
  let builds = 0
  let index
  index = f.create({
    sliceMs: 0,
    runWithReader: action => {
      builds += 1
      if (builds === 1) setImmediate(() => { f.publish('c', 2, 'title'); index.invalidate() })
      return f.as(STAFF, action)
    },
  })
  await index.build()
  assert.equal(builds, 2)
  assert.deepEqual([...index.getIndex().get('group:paper-c:reading').skills], ['title'])
})

test('papers published while the build stands in line after a start are all in the index', async t => {
  const { create, publish, visibleIds } = fixture(t)
  const index = create()
  const ahead = backgroundTurns.enter('otter-dictionary') // first in line, as after a restart
  await ahead.turn()
  const building = index.build()
  await new Promise(resolve => setTimeout(resolve, 5))
  assert.equal(index.isWarm(), false, 'it waits for its turn')
  publish('d')
  index.rewarm()
  publish('a', 2, 'inference')
  index.rewarm()
  ahead.leave()
  await building
  if (!index.isWarm()) await index.build()
  assert.deepEqual(await visibleIds(index, MEMBER), ['a', 'b', 'c', 'd'].map(id => `group:paper-${id}:reading`))
  assert.equal(index.getRawIndex().questionFacetById.get('a-q1').skill.primary, 'inference')
})

test('a withdrawn or staff-only paper is never returned, not even from an index built before', async t => {
  const f = fixture(t)
  const [a, b, c] = f.ids
  const index = f.create()
  await index.build()
  assert.deepEqual(await f.visibleIds(index, MEMBER), [a, b, c])
  f.setVisibility('a', 'withdrawn')
  f.setVisibility('b', 'staff')
  // Nothing was invalidated: this is the moment between the withdrawal and the rebuild.
  assert.equal(index.isWarm(), true)
  assert.deepEqual(await f.visibleIds(index, MEMBER), [c])
  assert.deepEqual(await f.visibleIds(index, STAFF), [b, c])
  await f.as(MEMBER, () => {
    const view = visibleFacetIndex(index.getIndex(), (id, facets) => !groupHidden(id) && !paperHidden(facets.paperId))
    assert.deepEqual([view.has(a), view.get(b), view.has(c), view.has('group:none')], [false, undefined, true, false])
    const store = createSimilarQuestionsStore({ getTeachingFacetIndex: () => view, paperAssetsDir: f.assets, facetIndexes: index, engineMode: 'rules' })
    assert.throws(() => store.findSimilarPassages(null, { groupId: a }), error => error.status === 404)
  })
  index.invalidate()
  await index.build()
  assert.deepEqual(await f.visibleIds(index, MEMBER), [c])
  assert.deepEqual(await f.visibleIds(index, STAFF), [b, c])
})

test('a failed build is not kept: the next caller builds again', async t => {
  const f = fixture(t)
  let calls = 0
  const index = f.create({ runWithReader: action => { calls += 1; if (calls === 1) throw new Error('disk'); return f.as(STAFF, action) } })
  assert.equal(await awaitLibraryIndexes([index]), 'failed')
  assert.equal(index.isWarm(), false)
  assert.equal(await awaitLibraryIndexes([index]), 'ready')
  assert.equal(index.getIndex().size, 3)
})

test('a search waits a bounded time for its index, then answers a retryable 503', async () => {
  const sent = []
  const headers = {}
  const context = { sendJson: (_response, status, body) => sent.push([status, body]) }
  const response = { setHeader: (name, value) => { headers[name] = value } }
  const never = { isWarm: () => false, build: () => new Promise(() => {}) }
  const started = performance.now()
  assert.equal(await libraryIndexesReady([never], { response, context }, 30), false)
  assert.ok(performance.now() - started < 1000)
  assert.equal(sent[0][0], 503)
  assert.deepEqual([sent[0][1].code, sent[0][1].retryable, headers['retry-after']], ['SEARCH_INDEX_LOADING', true, '2'])
  assert.match(sent[0][1].error, /稍后再试/u)
  assert.equal(await libraryIndexesReady([{ isWarm: () => true }], { response, context }, 30), true)
  assert.equal(sent.length, 1)
})

test('a paper whose file could not be read is read again by the next build', async t => {
  const f = fixture(t)
  const file = path.join(f.assets, 'paper-b/versions/v1/paper-asset.json')
  const good = readFileSync(file)
  writeFileSync(file, '{')
  const index = f.create()
  await index.build()
  assert.equal(index.getIndex().has('group:paper-b:reading'), false)
  writeFileSync(file, good)
  index.invalidate()
  await index.build()
  assert.equal(index.getIndex().has('group:paper-b:reading'), true)
  assert.equal(index.stats().read, 1)
})

test('a vector index that cannot be built lets the search go on with the rules result', async t => {
  const f = fixture(t)
  const index = f.create()
  let builds = 0
  let requestBuilds = 0
  const vectorStore = {
    isWarm: () => false,
    buildInBackground: async () => { builds += 1; throw new Error('EACCES') },
    getSnapshot: () => { requestBuilds += 1; throw new Error('EACCES') },
  }
  const store = createSimilarQuestionsStore({
    getTeachingFacetIndex: () => index.getIndex(), paperAssetsDir: f.assets, facetIndexes: index, vectorStore, engineMode: 'vector', warn() {},
  })
  const io = { response: {}, context: { sendJson: () => assert.fail('no 503 expected') } }
  assert.equal(await libraryIndexesReady(store.searchIndexes('findSimilarPassages'), io), true)
  assert.equal(await libraryIndexesReady(store.searchIndexes('findSimilarPassages'), io), true)
  assert.equal(builds, 1)
  // The rules path runs next and asks the database for the seed; the vector path neither answers nor rebuilds here.
  assert.throws(() => store.findSimilarPassages({ prepare: () => ({ get: () => null, all: () => [] }) }, { groupId: f.ids[0] }), /未找到题组/u)
  assert.equal(requestBuilds, 0)
})

test('a vector build overtaken by a publish starts over with a reader that sees the new version', async t => {
  const f = fixture(t)
  const vectorsDir = path.join(f.assets, '../vectors')
  let readers = 0
  let store
  const write = (id, version) => {
    const paperId = `paper-${id}`
    const dir = path.join(f.assets, paperId, 'versions', `v${version}`)
    const groups = [{ groupId: `group:${paperId}:reading`, paragraphs: [{ summary: `${id} 第 ${version} 版` }] }]
    writeFileSync(path.join(dir, 'paragraph-summaries-v1.json'), JSON.stringify({ schemaVersion: 'paragraph-summaries-v1', paperId, groups }))
    writeFileSync(path.join(dir, 'public-search-metadata-v1.json'), JSON.stringify({
      schemaVersion: 'public-search-metadata-v1', paperId, groups: [{ groupId: groups[0].groupId, family: 'reading', genre: '说明', topicLabels: ['a-b-c'] }],
    }))
  }
  for (const id of ['a', 'b', 'c']) write(id, 1)
  store = createSimilarVectorStore({
    paperAssetsDir: f.assets, vectorsDir, autoWarm: false, warn() {}, buildSliceMs: 0,
    runWithReader: action => {
      readers += 1
      if (readers === 1) setImmediate(() => { for (const id of ['a', 'b', 'c']) { f.publish(id, 2); write(id, 2) } store.invalidate() })
      return f.as(STAFF, action)
    },
  })
  const { items } = listPendingVectors(await store.buildInBackground())
  assert.equal(readers, 2)
  assert.equal(items.length, 3)
  for (const item of items) assert.match(item.profileText, /第 2 版/u)
})

test('searches that waited for one build resume one per event-loop turn', async t => {
  const index = fixture(t).create()
  const io = { response: {}, context: { sendJson: () => assert.fail('no 503 expected') } }
  let turn = 0
  let counting = true
  setImmediate(function count() { turn += 1; if (counting) setImmediate(count) })
  const resumedAt = await Promise.all([1, 2, 3].map(async () => { assert.equal(await libraryIndexesReady([index], io), true); return turn }))
  counting = false
  assert.equal(new Set(resumedAt).size, 3, `resumed in turns ${resumedAt}`)
})

test('the paper a group\'s source row names is read first; only an unknown group scans', async t => {
  const f = fixture(t)
  await f.as(STAFF, () => {
    const probed = []
    const probe = owner => name => { probed.push(name); return name === owner ? { name } : null }
    assert.deepEqual(findOwningPaper(f.assets, f.ids[2], probe('paper-c')), { name: 'paper-c' })
    assert.deepEqual(probed, ['paper-c'])
    probed.length = 0
    assert.equal(findOwningPaper(f.assets, 'group:none', probe('x')), null)
    assert.deepEqual(probed.sort(), ['paper-a', 'paper-b', 'paper-c'])
  })
})
