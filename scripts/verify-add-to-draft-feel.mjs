#!/usr/bin/env node
// add-to-draft-feel (docs/cuts/add-to-draft-feel/plan.md): owner reported a 1-2s
// delay between clicking "加入草稿卷" and the button reflecting it. Two causes,
// two fixes, both pinned down here:
//
//   1. Client: App.tsx's addGroupsToBasket() used to `await refreshQuestionGroups()`
//      (a full /api/question-groups refetch, ~504KB) before the button state ever
//      changed. Fixed to patch draftPaperButtonState/currentDraftPaperId
//      optimistically first, and run refreshQuestionGroups as an unawaited
//      background reconciliation.
//   2. Server: draftPaperStore.mjs's getDraftPaperItems() called
//      selectQuestionGroupCards(...WHERE id = ?...) + isGroupPrintReady(...) once
//      PER draft item — each call re-scans the whole paper-asset directory from
//      scratch, so an N-item draft did 2N full scans. Fixed to one batched
//      selectQuestionGroupCards(...WHERE id IN (...)...) + one
//      getPrintReadyByGroupId(...) call for the whole draft.
//
// This verify proves both fixes behaviorally (not just by source regex):
//   A. source: addGroupsToBasket no longer contains a blocking
//      `await refreshQuestionGroups()` call, and does call it unawaited.
//   B. behavioral: building a real draft with 5 items and calling the real
//      store.getDraftPaper() invokes the injected selectQuestionGroupCards /
//      getPrintReadyByGroupId mocks exactly ONCE each (not once per item), and
//      returns the same per-item printReady/questionGroup shape as before.
import { randomUUID } from 'node:crypto'
import { draftEditFingerprint } from '../shared/draftEditFingerprint.mjs'
import assertStrict from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { withPublicationReader } from '../server/paper-canonical/visibility.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const rootDir = path.resolve(__dirname, '..')

let passed = 0
let failed = 0

function assert(name, condition, details = '') {
  if (condition) {
    passed += 1
    console.log(`PASS ${name}`)
  } else {
    failed += 1
    console.error(`FAIL ${name}${details ? `\n  ${details}` : ''}`)
  }
}

console.log('add-to-draft-feel verify: client optimistic feedback + server batch print-ready')

// --- A. source assertion: addGroupsToBasket no longer blocks on refreshQuestionGroups ---
const appSrc = readFileSync(path.join(rootDir, 'app/src/App.tsx'), 'utf8')
const fnStart = appSrc.indexOf('async function addGroupsToBasket(')
// 走查第四节第 6 条（Owner 2026-11-14）起 addToBasket 退役，单组加入走共用加入键的 addGroupToDraft；
// addGroupsToBasket 的函数体到它后面第一个同级函数为止。
const fnEnd = appSrc.slice(fnStart + 1).search(/\n  (?:async )?function /) + fnStart + 1
assert('addGroupsToBasket found in App.tsx', fnStart !== -1 && fnEnd !== -1 && fnEnd > fnStart)
const fnBody = appSrc.slice(fnStart, fnEnd)
assert(
  'addGroupsToBasket no longer awaits refreshQuestionGroups (blocking fetch removed)',
  !/await refreshQuestionGroups\(/.test(fnBody),
  fnBody,
)
assert(
  'addGroupsToBasket publishes the authoritative draft without waiting on the corpus',
  /await addToCurrentDraft\(/.test(fnBody) && /observe\(draftPaper\)/.test(fnBody) && /refreshAfterDraftChange\(!hasAuthoritativeDraft\)/.test(fnBody),
)
assert(
  'addGroupsToBasket patches draftPaperButtonState optimistically before the add request resolves',
  /patchDraftButtonState\(/.test(fnBody) && fnBody.indexOf('patchDraftButtonState(') < fnBody.indexOf('return queueDraftWrite('),
)

// 单组加入（共用加入键）按 Owner 定的「键先忙、服务器确认后才算加入」走，不乐观翻状态；
// 但同样不能卡在刷新题组列表上。
const singleStart = appSrc.indexOf('function addGroupToDraft(')
const singleBody = singleStart === -1 ? '' : appSrc.slice(singleStart, appSrc.slice(singleStart + 1).search(/\n  (?:async )?function /) + singleStart + 1)
assert('addGroupToDraft found in App.tsx', singleBody.length > 0)
assert('addGroupToDraft confirms with the write response and does not await refreshQuestionGroups',
  !/await refreshQuestionGroups\(/.test(singleBody) && /onDraftChanged\(draftPaper\)/.test(singleBody), singleBody)

const { fetchCurrentDraftPaperSummary } = await import('../app/src/services/draftPapers.ts')
const originalFetch = globalThis.fetch
try {
  const provide = (body, status = 200) => {
    globalThis.fetch = async (url) => {
      assertStrict.equal(url, '/api/draft-papers/current?summary=1')
      return Response.json(body, { status })
    }
  }
  for (const summary of [null, { id: 'readable-empty', count: 0 }, { id: 'readable-populated', count: 2 }]) {
    provide({ draftSummary: summary })
    assertStrict.deepEqual(await fetchCurrentDraftPaperSummary(), summary)
  }
  for (const invalid of [
    { draftPaper: { id: 'legacy', items: [] } },
    { draftSummary: null, draftPaper: {} },
    { draftSummary: { id: ' ', count: 1 } },
    { draftSummary: { id: 'draft', count: -1 } },
    { draftSummary: { id: 'draft', count: 1.5 } },
    { draftSummary: { id: 'draft', count: Number.MAX_SAFE_INTEGER + 1 } },
    { draftSummary: { id: 'draft', count: '1' } },
    { draftSummary: { id: 'draft', count: 1, extra: true } },
  ]) {
    provide(invalid)
    await assertStrict.rejects(fetchCurrentDraftPaperSummary, /草稿卷摘要回执无效/)
  }
  provide({ error: 'fixture unavailable' }, 503)
  await assertStrict.rejects(fetchCurrentDraftPaperSummary, { status: 503 })
  assert('summary client distinguishes explicit absence from every invalid or failed acknowledgement', true)
} finally {
  globalThis.fetch = originalFetch
}

// --- B. behavioral: getDraftPaper -> getDraftPaperItems batches print-ready lookups ---
const { createDraftPaperStore, DRAFT_BATCH_MAX } = await import(path.join(rootDir, 'server/draft-paper/draftPaperStore.mjs'))

const tempRoot = mkdtempSync(path.join(tmpdir(), 'eqb-verify-add-to-draft-feel-'))
try {
  const { ensureUserDatabaseShape } = await import(path.join(rootDir, 'server/api.mjs'))
  const userDbPath = path.join(tempRoot, 'user-data.sqlite')
  const userDb = new DatabaseSync(userDbPath)
  ensureUserDatabaseShape(userDb)

  const draftPaperId = 'draft-1'
  const userId = 'local'
  const now = new Date().toISOString()
  userDb
    .prepare(
      `INSERT INTO draft_papers (id, user_id, title, subject, status, current_marker, created_at, updated_at)
       VALUES (?, ?, 'Test Draft', 'english', 'active', 1, ?, ?)`,
    )
    .run(draftPaperId, userId, now, now)

  const groupIds = ['group-1', 'group-2', 'group-3', 'group-4', 'group-5']
  const insertItem = userDb.prepare(
    `INSERT INTO draft_paper_items (id, draft_paper_id, group_id, source_paper_id, order_index, page_break_before, created_at, updated_at)
     VALUES (?, ?, ?, '', ?, 0, ?, ?)`,
  )
  groupIds.forEach((groupId, index) => {
    insertItem.run(`item-${index + 1}`, draftPaperId, groupId, index + 1, now, now)
  })

  let selectQuestionGroupCardsCalls = 0
  let getPrintReadyByGroupIdCalls = 0
  const cardsByGroupId = new Map(
    groupIds.map((groupId) => [
      groupId,
      { id: groupId, groupType: 'reading', questionCount: 4, title: `Group ${groupId}` },
    ]),
  )
  const printReadyByGroupId = new Map(groupIds.map((groupId) => [groupId, { ok: true, reason: null }]))

  const store = createDraftPaperStore({
    exportDir: tempRoot,
    getPrintReadyByGroupId: (_db, ids) => {
      getPrintReadyByGroupIdCalls += 1
      const result = new Map()
      for (const id of ids) result.set(id, printReadyByGroupId.get(id) || { ok: false, reason: '题组不存在' })
      return result
    },
    getQuestionGroupDetail: () => null,
    groupTypeLabels: { reading: '阅读' },
    isGroupPrintReady: () => {
      throw new Error('isGroupPrintReady must not be called on the batched getDraftPaperItems path when getPrintReadyByGroupId is injected')
    },
    openDatabase: () => {
      throw new Error('openDatabase should not be called — bankDb is passed explicitly in this fixture')
    },
    openUserDatabase: () => userDb,
    paperAssetsDir: tempRoot,
    rootDir: tempRoot,
    selectQuestionGroupCards: (_db, whereClause, params) => {
      selectQuestionGroupCardsCalls += 1
      assert('selectQuestionGroupCards called with a WHERE id IN (...) batch clause', /WHERE id IN \(/.test(whereClause), whereClause)
      assert('selectQuestionGroupCards batch call receives all 5 group ids', params.length === groupIds.length, JSON.stringify(params))
      return params.map((id) => cardsByGroupId.get(id)).filter(Boolean)
    },
  })

  const dummyBankDb = {}
  const draftPaper = store.getDraftPaper({ userDb, bankDb: dummyBankDb }, userId, draftPaperId)

  assert('getDraftPaper returned a draft paper', Boolean(draftPaper), JSON.stringify(draftPaper))
  assert('getDraftPaper returned all 5 items', draftPaper?.items?.length === 5, JSON.stringify(draftPaper?.items?.length))
  assert(
    'every item resolved its questionGroup from the batch card fetch',
    draftPaper.items.every((item) => item.questionGroup && item.questionGroup.id === item.groupId),
  )
  assert(
    'every item resolved printReady: true from the batch print-ready map',
    draftPaper.items.every((item) => item.printReady === true && item.printUnavailableReason === null),
  )
  assert(
    'selectQuestionGroupCards called exactly ONCE for a 5-item draft (was once per item)',
    selectQuestionGroupCardsCalls === 1,
    `called ${selectQuestionGroupCardsCalls} times`,
  )
  assert(
    'getPrintReadyByGroupId called exactly ONCE for a 5-item draft (was once per item via isGroupPrintReady)',
    getPrintReadyByGroupIdCalls === 1,
    `called ${getPrintReadyByGroupIdCalls} times`,
  )

  userDb.close()

  const legacyDbPath = path.join(tempRoot, 'legacy-draft.sqlite')
  const legacyDb = new DatabaseSync(legacyDbPath)
  try {
    ensureUserDatabaseShape(legacyDb)
    const drafts = () => legacyDb.prepare('SELECT * FROM draft_papers ORDER BY id').all()
    const items = () => legacyDb.prepare('SELECT * FROM draft_paper_items ORDER BY id').all()
    const group = {
      id: 'legacy-cloze', groupType: 'cloze', defaultScore: 1, questionCount: 2,
      passage: { materialText: 'First __41__.' },
      questions: [{ id: 'q41' }, { id: 'q42' }],
    }
    const badReplacement = { ...group, id: 'legacy-invalid-replacement', passage: { materialText: 'No blanks' } }
    const validReplacement = { ...group, id: 'legacy-valid-replacement', passage: { materialText: 'First __41__. Second __42__.' } }
    const groups = new Map([group, badReplacement, validReplacement].map(entry => [entry.id, entry]))
    let detailReads = 0
    let resolutions = 0
    const legacyStore = createDraftPaperStore({
      getQuestionGroupDetail: (id) => {
        detailReads += 1
        return groups.get(id)
      },
      groupTypeLabels: { cloze: '完形填空' },
      isGroupPrintReady: () => ({ ok: true }),
      openDatabase: () => ({ close() {} }),
      openUserDatabase: options => new DatabaseSync(legacyDbPath, { readOnly: options?.readOnly ?? false }),
      resolveCanonicalConsumption: () => {
        resolutions += 1
        return null
      },
      selectQuestionGroupCards: (_db, _where, ids) => ids.map(id => groups.get(id)).filter(Boolean),
      selectStoredSourceFields: (_db, id) => (groups.has(id)
        ? { year: group.year, region: group.region, paperName: group.paperName }
        : null),
    })
    const coldUser = 'cold-replace-user'
    const coldDraft = 'cold-replace-draft'
    const coldItem = 'cold-replace-item'
    legacyDb.prepare('INSERT INTO draft_papers (id, user_id, title) VALUES (?, ?, ?)').run(coldDraft, coldUser, 'Cold draft')
    legacyDb.prepare(`
      INSERT INTO draft_paper_items (id, draft_paper_id, group_id, source_paper_id, order_index, page_break_before)
      VALUES (?, ?, ?, 'stored-historical-source', 1, 1)
    `).run(coldItem, coldDraft, group.id)
    assertStrict(!legacyDb.prepare('PRAGMA table_info(draft_papers)').all().some(row => row.name === 'print_form'))
    const coldFingerprint = draftEditFingerprint({
      title: 'Cold draft', studentLabel: null, printForm: 'a4',
      items: [{ id: coldItem, groupId: group.id, orderIndex: 1, pageBreakBefore: true }],
    })
    const coldRequest = {
      targetGroupId: validReplacement.id,
      replacementItemId: `draft-item-${randomUUID()}`,
      expectedFingerprint: coldFingerprint,
    }
    assertStrict.throws(() => legacyStore.replaceDraftPaperItem(userId, coldDraft, coldItem, {
      ...coldRequest, expectedFingerprint: 'unrelated',
    }), /Draft paper not found/)
    // Owner 2026-12-10 (spec S7): an item whose old source went staff-only is offline and may be
    // replaced; the replacement target must still be readable.
    const staffReader = (staffIds, hiddenTarget = false) => () => ({
      prepare(sql) {
        if (sql.startsWith('SELECT * FROM canonical_paper_publications')) {
          return { all: id => staffIds(id) ? [{ visibility: 'staff' }] : [] }
        }
        if (hiddenTarget && sql.includes('JOIN sources s ON s.id = p.source_id')) {
          return { get: id => id === validReplacement.id
            ? { id, file_ref: 'paper-assets/paper-hidden-target/versions/v1/paper-asset.json' } : undefined }
        }
        return { get: () => undefined }
      },
      close() {},
    })
    const beforeHidden = { items: items(), drafts: drafts() }
    await withPublicationReader({}, staffReader(() => true, true), {}, async () => {
      assertStrict.throws(() => legacyStore.replaceDraftPaperItem(coldUser, coldDraft, coldItem, coldRequest), {
        code: 'PUBLICATION_NOT_FOUND',
      })
    })
    assertStrict.deepEqual({ items: items(), drafts: drafts() }, beforeHidden,
      'a hidden replacement target leaves both the original row and current marker unchanged')
    const coldReplacement = await withPublicationReader({}, staffReader(id => id === 'stored-historical-source'), {},
      async () => legacyStore.replaceDraftPaperItem(coldUser, coldDraft, coldItem, coldRequest))
    assertStrict.equal(coldReplacement.printForm, 'a4')
    assertStrict.equal(coldReplacement.studentLabel, null)
    assertStrict.deepEqual(coldReplacement.items.map(row => [row.id, row.groupId, row.orderIndex, row.pageBreakBefore]),
      [[coldRequest.replacementItemId, validReplacement.id, 1, true]])
    assert('cold replace handles both lazy columns; an offline item is replaced, a hidden target is refused', true)
    assertStrict.deepEqual(legacyStore.getCurrentDraftPaperSummary(coldUser), { id: coldDraft, count: 1 })
    assertStrict.equal(legacyStore.getCurrentDraftPaperSummary('no-current-user'), null)
    const brokenReader = new Error('fixture cannot open the publication database')
    await assertStrict.rejects(withPublicationReader({}, () => { throw brokenReader }, {}, async () =>
      legacyStore.getCurrentDraftPaperSummary(coldUser)), error => error === brokenReader)
    assert('summary distinguishes bank failures from the absence of a readable current draft', true)
    legacyDb.prepare('DELETE FROM draft_paper_items WHERE draft_paper_id = ?').run(coldDraft)
    legacyDb.prepare('DELETE FROM draft_papers WHERE id = ?').run(coldDraft)
    detailReads = 0
    resolutions = 0

    // Force the legacy renderer branch so its actual pattern check runs, even
    // though live Canonical-only active families are rejected earlier.
    assertStrict.throws(() => legacyStore.addGroupToCurrentDraftPaper(userId, group.id), /in-text blank count/)
    assertStrict.deepEqual(drafts(), [], 'bad first add creates no current draft')
    assertStrict.deepEqual(items(), [], 'bad first add inserts no item')
    assertStrict.equal(detailReads, 1)
    assertStrict.equal(resolutions, 1, 'reuse the first-group admission result')

    group.passage.materialText += ' Second __42__.'
    const initial = legacyStore.addGroupToCurrentDraftPaper(userId, group.id)
    const valid = legacyStore.patchDraftPaperItem(userId, initial.id, initial.items[0].id, { pageBreakBefore: true })
    assertStrict.equal(valid.printHtml, '')
    assertStrict.equal(valid.items.length, 1)
    const seed = valid.items[0]
    const beforeReplacement = items()
    const beforeReplacementDrafts = drafts()
    const replaceRequest = targetGroupId => ({
      targetGroupId,
      expectedFingerprint: draftEditFingerprint(valid),
      replacementItemId: `draft-item-${randomUUID()}`,
    })
    assertStrict.throws(() => legacyStore.replaceDraftPaperItem(userId, valid.id, seed.id, replaceRequest(badReplacement.id)), /in-text blank count/)
    assertStrict.deepEqual(items(), beforeReplacement, 'final validation failure rolls back the replacement DELETE and INSERT')
    assertStrict.deepEqual(drafts(), beforeReplacementDrafts, 'final validation failure rolls back draft metadata')
    const replaced = legacyStore.replaceDraftPaperItem(userId, valid.id, seed.id, replaceRequest(validReplacement.id))
    const added = replaced.items[0]
    assertStrict.notEqual(added.id, seed.id)
    assertStrict.equal(added.groupId, validReplacement.id)
    assertStrict.equal(added.orderIndex, seed.orderIndex)
    assertStrict.equal(added.pageBreakBefore, seed.pageBreakBefore)
    legacyStore.patchDraftPaperItem(userId, valid.id, added.id, { pageBreakBefore: false })
    // Simulate identical SQLite second-resolution timestamps deterministically.
    legacyDb.prepare('UPDATE draft_papers SET updated_at = ? WHERE id = ?').run(replaced.updatedAt, valid.id)
    legacyDb.prepare('UPDATE draft_paper_items SET updated_at = ? WHERE id = ?').run(added.updatedAt, added.id)
    const afterLaterEdit = items()
    assertStrict.throws(() => legacyStore.replaceDraftPaperItem(userId, valid.id, added.id, {
      ...replaceRequest(group.id),
      expectedFingerprint: draftEditFingerprint(replaced),
    }), { code: 'DRAFT_EDIT_CONFLICT' })
    assertStrict.deepEqual(items(), afterLaterEdit, 'undo fingerprint rejects a later page-break edit, independent of wall-clock resolution')
    const restoredState = legacyStore.patchDraftPaperItem(userId, valid.id, added.id, { pageBreakBefore: true })
    assertStrict.equal(draftEditFingerprint(restoredState), draftEditFingerprint(replaced),
      'explicitly restoring all persisted edit fields restores the original fingerprint')
    const reverted = legacyStore.replaceDraftPaperItem(userId, valid.id, added.id, {
      ...replaceRequest(group.id),
      expectedFingerprint: draftEditFingerprint(replaced),
    })
    assertStrict.equal(reverted.items[0].groupId, group.id)
    assertStrict.equal(reverted.items[0].pageBreakBefore, true)
    // BUB-326 整卷加入：追加到最后、跳过已有、一个事务、一次撤销。
    const batchUser = 'batch-user'
    const batchDraftIds = () => legacyDb.prepare('SELECT id FROM draft_papers WHERE user_id = ?').all(batchUser).map(row => row.id)
    for (const groupIds of [undefined, [], 'x', [''], [group.id, group.id], Array.from({ length: DRAFT_BATCH_MAX + 1 }, (_, i) => `g-${i}`)]) {
      assertStrict.throws(() => legacyStore.addGroupsToCurrentDraftPaper(batchUser, { groupIds }), /groupIds is invalid/)
    }
    const beforeBatch = items()
    assertStrict.throws(() => legacyStore.addGroupsToCurrentDraftPaper(batchUser, { groupIds: [group.id, badReplacement.id] }), /in-text blank count/)
    assertStrict.deepEqual(batchDraftIds(), [], 'a failed first batch creates no draft')
    assertStrict.deepEqual(items(), beforeBatch, 'a failed batch leaves no half-added items')
    const firstBatch = legacyStore.addGroupsToCurrentDraftPaper(batchUser, { groupIds: [validReplacement.id] })
    assertStrict.equal(batchDraftIds().length, 1, 'the first batch creates the current draft')
    const secondBatch = legacyStore.addGroupsToCurrentDraftPaper(batchUser, { groupIds: [group.id, validReplacement.id] })
    assertStrict.equal(secondBatch.draftPaper.id, firstBatch.draftPaper.id)
    assertStrict.deepEqual(secondBatch.draftPaper.items.map(item => [item.groupId, item.orderIndex]),
      [[validReplacement.id, 1], [group.id, 2]], 'new groups go last, the one already there keeps its place')
    assertStrict.deepEqual(secondBatch.added.map(item => item.groupId), [group.id])
    assertStrict.equal(secondBatch.added[0].itemId, secondBatch.draftPaper.items[1].id)
    assertStrict.deepEqual(secondBatch.skippedGroupIds, [validReplacement.id])
    const repeat = legacyStore.addGroupsToCurrentDraftPaper(batchUser, { groupIds: [group.id, validReplacement.id] })
    assertStrict.deepEqual(repeat.added, [], 'adding the same paper again adds nothing')
    assertStrict.equal(repeat.draftPaper.items.length, 2)
    const batchItemIds = secondBatch.added.map(item => item.itemId)
    assertStrict.throws(() => legacyStore.removeDraftPaperItems(userId, firstBatch.draftPaper.id, { itemIds: batchItemIds }), /Draft paper not found/)
    assertStrict.throws(() => legacyStore.removeDraftPaperItems(batchUser, firstBatch.draftPaper.id, { itemIds: [] }), /itemIds is invalid/)
    const undone = legacyStore.removeDraftPaperItems(batchUser, firstBatch.draftPaper.id, { itemIds: [...batchItemIds, 'draft-item-gone', seed.id] })
    assertStrict.deepEqual(undone.removedGroupIds, [group.id], 'undo ignores items already gone and items of another draft')
    assertStrict.deepEqual(undone.draftPaper.items.map(item => [item.groupId, item.orderIndex]), [[validReplacement.id, 1]])
    legacyDb.prepare('DELETE FROM draft_paper_items WHERE draft_paper_id = ?').run(firstBatch.draftPaper.id)
    legacyDb.prepare('DELETE FROM draft_papers WHERE id = ?').run(firstBatch.draftPaper.id)
    assert('whole-paper add appends in order, skips existing groups, rolls back as one and undoes as one', true)

    group.passage.materialText = 'Invalid legacy source with no blanks'
    const original = drafts()
    assertStrict.throws(() => legacyStore.updateDraftPaper(userId, valid.id, { title: 'Invalid rename' }), /in-text blank count/)
    assertStrict.deepEqual(drafts(), original, 'invalid metadata edit rolls back')
    const result = legacyStore.deleteDraftPaperItem(userId, valid.id, reverted.items[0].id)
    assertStrict.deepEqual(result.draftPaper.items, [], 'deleting invalid data leaves a legal empty draft')
    assertStrict.equal(result.removed.itemId, reverted.items[0].id)

    const migrated = legacyStore.migrateAssemblyBasketToDraftPaper('migration-test', { groupIds: [group.id] })
    assertStrict.equal(migrated.migratedCount, 0)
    assertStrict.equal(migrated.skippedCount, 1)
    assertStrict.deepEqual(migrated.draftPaper.items, [])
    assert('legacy blank mismatch rolls back, schema retry succeeds, deletion and basket skip preserve empty drafts', true)
  } finally {
    legacyDb.close()
  }
} finally {
  rmSync(tempRoot, { recursive: true, force: true })
}

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
