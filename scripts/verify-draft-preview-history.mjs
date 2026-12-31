#!/usr/bin/env node
// BUB-368: the draft workbench preview keeps the web-font form of the last few
// layouts of each draft and product. Going back to a layout already shown
// (move a group back, undo a removal) must return it without a render, and
// what it returns must be byte-identical to a fresh render of that layout.
// Exports keep rendering in full: the history never serves pdfBytes or the
// embedded-font HTML. Also checks the per-draft bound.
//
// Drives the real draft store against a published synthetic NCK1 paper, the
// same world as verify-draft-paper-numbering.mjs.
import assert from 'node:assert/strict'
import './lib/reviewTestLockRoot.mjs'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setFlagsFromString } from 'node:v8'
import { runInNewContext } from 'node:vm'
import { closeChromiumPool } from '../server/draft-paper/chromiumPool.mjs'
import { withWebPaperFonts } from '../server/paper-fonts.mjs'
import { createDraftPreviewHistory } from '../server/draft-paper/draftPreviewHistory.mjs'
import { createDraftPaperRoutes } from '../server/draft-paper/draftPaperRoutes.mjs'
import { createDraftPaperStore, draftPageSpans } from '../server/draft-paper/draftPaperStore.mjs'
import { createCanonicalConsumerRuntime } from '../server/paper-canonical/consumerRuntime.mjs'
import { projectCanonicalConsumerGroup } from '../shared/paper-canonical/consumerProjection.mjs'
import { loadCanonicalImportRequest } from '../server/paper-canonical/importRequest.mjs'
import { publishUniversalNck1Import } from '../server/paper-import/publisher.mjs'
import { reviewBuildIdentityProvider } from '../server/import-review/reviewBuildIdentity.mjs'
import { finalizeReviewFixture, freezeReviewFixture, publicationFixtureInput } from './lib/reviewPublicationFixture.mjs'
import { checkDataRoots } from './lib/checkDataRoots.mjs'

const previous = process.env.EQB_ANALYZED_PACKAGE_FIXTURE_ONLY
process.env.EQB_ANALYZED_PACKAGE_FIXTURE_ONLY = '1'
const { makeReviewRoot } = await import('./verify-universal-nck1-publish.mjs')
if (previous === undefined) delete process.env.EQB_ANALYZED_PACKAGE_FIXTURE_ONLY
else process.env.EQB_ANALYZED_PACKAGE_FIXTURE_ONLY = previous

const rootDir = path.resolve(import.meta.dirname, '..')

function publishFixture(tempRoot, paperId, { listening }) {
  const fixture = makeReviewRoot(path.join(tempRoot, 'review'), paperId, undefined, { listening })
  const db = new DatabaseSync(path.join(tempRoot, 'question-bank.sqlite'))
  try {
    db.exec(readFileSync(path.join(rootDir, 'data/sql/schema.sql'), 'utf8'))
    freezeReviewFixture(fixture.reviewRoot)
    const reviewed = finalizeReviewFixture({ directory: fixture.reviewRoot,
      output: path.join(tempRoot, 'publication-review') })
    publishUniversalNck1Import({ ...publicationFixtureInput(reviewed), reviewRootDir: fixture.reviewRoot,
      approvedManifest: reviewed.manifest, approvedIdentity: { ...reviewed.approval },
      canonicalRequest: loadCanonicalImportRequest(fixture.requestPath), db,
      paperAssetsDir: path.join(tempRoot, 'paper-assets') })
  } finally { db.close() }
}

// One published paper behind the draft store. Group details are the
// Canonical projection with the bank's group types, as in the C8 render model.
const bankGroupTypes = { sevenChoices: 'seven_choices', grammarFill: 'grammar_cloze', continuation: 'writing' }
async function draftWorld(label, { listening }) {
  const tempRoot = path.join(scratchRoot, label)
  const paperId = `paper-preview-history-${label}-2026`
  publishFixture(tempRoot, paperId, { listening })
  const paperAssetsDir = path.join(tempRoot, 'paper-assets')
  const bankDbPath = path.join(tempRoot, 'question-bank.sqlite')
  const runtimeDb = new DatabaseSync(bankDbPath, { readOnly: true })
  openDatabases.push(runtimeDb)
  const runtime = createCanonicalConsumerRuntime({ rootDir: paperAssetsDir, db: runtimeDb })
  const consumption = runtime.load({ paperId, consumerId: 'print_pdf' })
  const details = new Map()
  for (const selection of consumption.selections) for (const groupId of selection.groupIds) {
    const group = projectCanonicalConsumerGroup({ consumption, groupId, familyContractId: selection.familyContractId })
    const groupType = bankGroupTypes[group.groupType] ?? group.groupType
    details.set(groupId, { id: groupId, paperId, title: groupId, groupType, defaultScore: 1,
      passage: { materialText: '', summary: '' },
      questions: (group.questions ?? []).map(question => ({ id: question.questionId, questionNo: question.questionNo,
        stem: question.stem || '', options: (question.options ?? []).map(option => ({ label: option.label, content: option.text })),
        answer: '', explanation: '', note: '' })) })
  }
  const makeStore = (extra = {}) => createDraftPaperStore({
    ...extra,
    rootDir, exportDir: tempRoot, paperAssetsDir,
    getQuestionGroupDetail: groupId => structuredClone(details.get(groupId) ?? null),
    openUserDatabase: api.openUserDatabase,
    openDatabase: ({ readOnly = true } = {}) => new DatabaseSync(bankDbPath, { readOnly }),
    // The bank card only marks the item present; content comes from the detail.
    selectQuestionGroupCards: (_db, _where, groupIds) => groupIds.filter(groupId => details.has(groupId))
      .map(groupId => ({ id: groupId, defaultScore: 1 })),
    isGroupPrintReady: () => ({ ok: true }),
    // Restore re-adds the group; its stored source id matches the fixture's.
    selectStoredSourceFields: (_db, groupId) => details.has(groupId) ? { paperName: paperId } : null,
    groupTypeLabels: {},
    resolveCanonicalConsumption: input => runtime.resolveForItems(input),
  })
  const sourceGroupIds = consumption.selections.flatMap(selection => selection.groupIds)
  return { paperId, sourceGroupIds, makeStore }
}

const scratchRoot = mkdtempSync(path.join(tmpdir(), 'eqb-draft-preview-history-'))
Object.assign(process.env, checkDataRoots(scratchRoot))
process.env.QUESTION_BANK_DB = path.join(scratchRoot, 'unused-bank.sqlite')
process.env.QUESTION_BANK_PAPER_ASSET_ROOT = path.join(scratchRoot, 'unused-assets')
process.env.USER_DATA_DB = path.join(scratchRoot, 'user.sqlite')
const api = await import('../server/api.mjs')
const openDatabases = []
let failures = 0
async function check(name, fn) {
  try {
    await fn()
    console.log(`PASS ${name}`)
  } catch (error) {
    failures += 1
    console.error(`FAIL ${name}\n${error.stack}`)
  }
}

function withUserDb(action) {
  const userDb = api.openUserDatabase()
  try { return action(userDb) } finally { userDb.close() }
}
// Writes the draft's items in this order, each under the given item id.
function setItems(draftId, paperId, entries) {
  withUserDb(userDb => {
    userDb.prepare('DELETE FROM draft_paper_items WHERE draft_paper_id = ?').run(draftId)
    entries.forEach(({ itemId, groupId }, index) => userDb.prepare(`INSERT INTO draft_paper_items
      (id, draft_paper_id, group_id, source_paper_id, order_index) VALUES (?, ?, ?, ?, ?)`)
      .run(itemId, draftId, groupId, paperId, index + 1))
  })
}

try {
  await reviewBuildIdentityProvider().ready()
  const world = await draftWorld('student', { listening: false })
  const groups = world.sourceGroupIds.slice(0, 4)
  assert.ok(groups.length >= 3, `fixture needs at least three groups, got ${groups.length}`)
  const draftId = 'draft-preview-history-1'
  withUserDb(userDb => userDb.prepare("INSERT INTO draft_papers (id, user_id, title) VALUES (?, 'tester', ?)").run(draftId, '预览历史'))
  const layoutA = groups.map((groupId, index) => ({ itemId: `item-a-${index}`, groupId }))
  const layoutB = [layoutA[1], layoutA[0], ...layoutA.slice(2)]
  const history = createDraftPreviewHistory()
  const store = world.makeStore({ previewHistory: history })

  setItems(draftId, world.paperId, layoutA)
  const firstA = await store.getDraftPaperProductPreview('tester', draftId, 'student')
  setItems(draftId, world.paperId, layoutB)
  const firstB = await store.getDraftPaperProductPreview('tester', draftId, 'student')

  await check('a first preview of each layout renders', () => {
    assert.equal(firstA.reused, false)
    assert.equal(firstB.reused, false)
    assert.notEqual(firstA.paginatedHtml, firstB.paginatedHtml)
  })

  await check('the preview is the web-font form (no embedded fonts)', () => {
    assert.ok(!firstA.paginatedHtml.includes('data:font/'), 'web preview must not embed font data')
    assert.ok(firstA.paginatedHtml.length < 8 * 1024 * 1024, `web preview is ${firstA.paginatedHtml.length} chars`)
    assert.equal(firstA.pdfBytes, undefined, 'the preview never carries PDF bytes')
  })

  setItems(draftId, world.paperId, layoutA)
  const backToA = await store.getDraftPaperProductPreview('tester', draftId, 'student')
  await check('moving back to a layout already shown hits the history', () => {
    assert.equal(backToA.previewHistory, true)
    assert.equal(backToA.paginatedHtml, firstA.paginatedHtml)
    assert.equal(backToA.pageCount, firstA.pageCount)
  })

  // Undo of a removal through the store's own delete and restore: the group
  // comes back in place under a new item id.
  const deletion = store.deleteDraftPaperItem('tester', draftId, layoutA[2].itemId)
  const removed = await store.getDraftPaperProductPreview('tester', draftId, 'student')
  store.restoreDraftPaperItem('tester', draftId, deletion.removed)
  const undone = withUserDb(userDb => userDb.prepare(
    'SELECT id AS itemId, group_id AS groupId FROM draft_paper_items WHERE draft_paper_id = ? ORDER BY order_index').all(draftId))
    .map(row => ({ ...row }))
  assert.deepEqual(undone.map(entry => entry.groupId), groups, 'restore puts the group back in place')
  assert.notEqual(undone[2].itemId, layoutA[2].itemId, 'restore issues a new item id')
  const afterUndo = await store.getDraftPaperProductPreview('tester', draftId, 'student')
  await check('remove then undo (new item id) hits the history', () => {
    assert.equal(removed.reused, false)
    assert.equal(afterUndo.previewHistory, true)
    assert.equal(afterUndo.paginatedHtml, firstA.paginatedHtml)
  })
  await check('suggestions after a history hit name the current item ids', () => {
    const named = afterUndo.pageBreakSuggestions.map(suggestion => suggestion.itemId)
    assert.ok(!named.includes('item-a-2'), `stale item id in ${JSON.stringify(named)}`)
    for (const suggestion of afterUndo.pageBreakSuggestions) {
      assert.equal(undone.find(entry => entry.groupId === suggestion.groupId)?.itemId, suggestion.itemId)
    }
  })

  // paged.js gives every render fresh random data-ref ids (see
  // verify-draft-pagination-renderer.mjs); everything else must match.
  const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g
  const normalizeRefs = html => html.replace(UUID_RE, 'UUID')
  await check('a history hit is byte-identical to a fresh render of that layout (paged.js ids aside)', async () => {
    const fresh = await world.makeStore().getDraftPaperProduct('tester', draftId, 'student')
    assert.equal(fresh.reused, false)
    assert.ok(normalizeRefs(withWebPaperFonts(fresh.paginatedHtml)) === normalizeRefs(afterUndo.paginatedHtml),
      'history HTML differs from a fresh render')
    assert.equal(fresh.pageCount, afterUndo.pageCount)
  })

  await check('the export path still returns the full render with PDF bytes', async () => {
    const product = await store.getDraftPaperProduct('tester', draftId, 'student')
    assert.ok(product.pdfBytes?.length > 1000, 'export carries PDF bytes')
    assert.ok(product.paginatedHtml.includes('data:font/'), 'export HTML embeds its fonts')
  })

  await check('the history keeps at most four layouts per draft and product', async () => {
    for (let shift = 1; shift < groups.length + 2; shift += 1) {
      const order = layoutA.map((_, index) => layoutA[(index + shift) % layoutA.length])
      setItems(draftId, world.paperId, shift % 2 ? order : order.slice(1))
      await store.getDraftPaperProductPreview('tester', draftId, 'student')
    }
    const stats = history.stats()
    assert.equal(stats.keys, 1)
    assert.ok(stats.entries <= stats.perKey, JSON.stringify(stats))
    assert.ok(stats.bytes <= stats.maxBytes, JSON.stringify(stats))
    console.log(`  history: ${stats.entries} entries, ${(stats.bytes / 1024 / 1024).toFixed(2)} MB`)
  })

  await check('another user cannot read the draft through the preview', async () => {
    await assert.rejects(store.getDraftPaperProductPreview('someone-else', draftId, 'student'), /not found/i)
  })

  await check('the answer booklet preview has its own history and no suggestions', async () => {
    setItems(draftId, world.paperId, layoutA)
    const first = await store.getDraftPaperProductPreview('tester', draftId, 'answerOnly')
    const again = await store.getDraftPaperProductPreview('tester', draftId, 'answerOnly')
    assert.equal(again.previewHistory, true)
    assert.equal(again.paginatedHtml, first.paginatedHtml)
    assert.deepEqual(again.pageBreakSuggestions, [])
    assert.ok(!again.paginatedHtml.includes('data:font/'))
    assert.equal(history.stats().keys, 2)
  })

  await check('history: eviction across drafts keeps the byte count exact and the newest entry', () => {
    const small = createDraftPreviewHistory({ perKey: 3, maxBytes: 100 })
    const add = (key, signature, length) => small.add(key, { signature, pageCount: 1, pageSpans: [] }, () => 'x'.repeat(length))
    // 20 characters are 40 bytes: the third entry crosses 100 bytes, and 'a'
    // (least recently used) loses its oldest entry.
    add('a', 'a1', 20); add('a', 'a2', 20); add('b', 'b1', 20)
    assert.deepEqual(small.stats(), { keys: 2, entries: 2, bytes: 80, maxBytes: 100, perKey: 3 })
    assert.equal(small.find('a', 'a1'), undefined)
    assert.ok(small.find('a', 'a2'))
    // Now 'b' is least recently used; a large entry for 'c' evicts b1 and a2.
    add('c', 'c1', 45)
    assert.equal(small.find('b', 'b1'), undefined)
    assert.equal(small.find('a', 'a2'), undefined)
    assert.ok(small.find('c', 'c1'))
    assert.deepEqual(small.stats(), { keys: 1, entries: 1, bytes: 90, maxBytes: 100, perKey: 3 })
    // A single entry over the bound is kept (it is what the user is looking at).
    add('d', 'd1', 80)
    assert.ok(small.find('d', 'd1'))
    assert.equal(small.stats().bytes, 160)
  })

  await check('history: an existing layout is returned without building its HTML again', () => {
    const small = createDraftPreviewHistory()
    let built = 0
    const make = () => { built += 1; return '<p>web</p>' }
    const first = small.add('k', { signature: 's', pageCount: 2, pageSpans: [] }, make)
    const second = small.add('k', { signature: 's', pageCount: 2, pageSpans: [] }, make)
    assert.equal(built, 1)
    assert.equal(second, first)
    assert.equal(first.html, '<p>web</p>')
  })

  await check('history: a stored entry does not keep the render it was cut from alive', () => {
    // BUB-365 load test: page-span keys matched out of the ~32 MB render
    // (V8 sliced strings) kept a whole render per entry, ~64 MB, unbounded by
    // maxBytes. Ids of 13+ characters are sliced rather than copied by V8.
    setFlagsFromString('--expose-gc')
    const gc = runInNewContext('gc')
    const small = createDraftPreviewHistory()
    const settle = () => { gc(); gc(); return process.memoryUsage().heapUsed }
    const addRender = index => {
      const render = `<div class="preview-page"><section data-group-id="group:retention-check-${index}">`
        + 'x'.repeat(16 * 1024 * 1024) + `${index}</section></div>`
      const pageSpans = draftPageSpans(render)
      assert.deepEqual([...pageSpans], [[`group:retention-check-${index}`, [1]]])
      small.add(`draft-${index}`, { signature: `s${index}`, pageCount: 1, pageSpans }, () => '<p>web</p>')
    }
    // Measured from the first entry on: the most recent render can stay
    // reachable once outside the history; what matters is growth per entry.
    addRender(0)
    const before = settle()
    for (let index = 1; index < 4; index += 1) addRender(index)
    const retainedMb = (settle() - before) / 1024 / 1024
    assert.ok(retainedMb < 8, `three more 16 MB renders left ${retainedMb.toFixed(1)} MB held by the history`)
    assert.deepEqual([...small.find('draft-3', 's3').pageSpans], [['group:retention-check-3', [1]]])
  })

  await check('route: only ?product=&fonts=web reads the preview history', async () => {
    const calls = []
    const reply = (name, extra = {}) => async () => {
      calls.push(name)
      return { paginatedHtml: `<html>${name}</html>`, pageCount: 1, reused: true, draftPaper: { items: [] },
        pageSpans: [], pageBreakSuggestions: [], ...extra }
    }
    const routes = createDraftPaperRoutes()
    const pathname = '/api/draft-papers/draft-route/pagination'
    const route = routes.find(entry => entry.method === 'GET' && pathname.match(entry.pattern))
    const run = async query => {
      const headers = new Map()
      const response = { statusCode: 0, body: null, headersSent: false,
        setHeader(name, value) { headers.set(name.toLowerCase(), value) }, getHeader(name) { return headers.get(name.toLowerCase()) },
        writeHead(statusCode) { this.statusCode = statusCode; this.headersSent = true }, end(body) { this.body = body } }
      const context = { resolveDataUserId: () => 'user-self',
        sendJson(res, statusCode, body) { res.writeHead(statusCode); res.end(JSON.stringify(body)) },
        draftPaperStore: { getDraftPaperProductPreview: reply('preview', { previewHistory: true }),
          getDraftPaperProduct: reply('product'), getDraftPaperPagination: reply('pagination') } }
      await route.handle({ request: {}, response, url: new URL(`http://localhost${pathname}?${query}`),
        match: pathname.match(route.pattern), context })
      return { status: response.statusCode, body: JSON.parse(response.body), timing: headers.get('server-timing') ?? '' }
    }
    const web = await run('product=student&fonts=web')
    assert.equal(web.status, 200)
    assert.deepEqual(calls, ['preview'])
    assert.equal(web.body.paginatedHtml, '<html>preview</html>')
    assert.ok(web.body.pageBreakSuggestionsByForm, 'web preview carries both forms\' suggestions')
    assert.match(web.timing, /product-history/)
    await run('product=student')
    await run('versionType=student&fonts=web')
    assert.deepEqual(calls, ['preview', 'product', 'pagination'])
  })
} finally {
  await closeChromiumPool()
  for (const db of openDatabases) db.close()
  rmSync(scratchRoot, { recursive: true, force: true })
}

if (failures) {
  console.error(`Draft preview history verify failed: ${failures} failing check(s)`)
  process.exit(1)
}
console.log('Draft preview history verify passed')
