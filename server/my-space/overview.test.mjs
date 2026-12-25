// 个人空间首页汇总（第一期）：缺模块就缺段、只许 self、今天三行的口径、草稿卷软删除后不再出现。
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { ensureMySpaceDatabaseShape } from './mySpace.mjs'
import { readDraftPreview } from './draftPreview.mjs'
import { ensureVocabularyNotebookShape } from '../vocabulary-notebook/store.mjs'
import { ensureUserVocabularyShape } from '../vocabulary/vocabularyStore.mjs'
import { buildMySpaceOverview, isoTime, listDraftShelf, resolveLearner } from './overview.mjs'
import { createSourceNames } from '../paper-title/sourceNames.mjs'
import { ensureListeningAttemptsShape, recordAttempts, recordDictation } from '../listening-rec/attempts.mjs'
import { ensureListeningNotebookDatabaseShape } from '../listening-notebook/store.mjs'
import { listeningSummary } from '../listening-rec/summary.mjs'
import { ensureFreshState } from '../listening-rec/state.mjs'
import { createWorkshopDocument, ensureWorkshopDocumentsShape } from '../user-data/workshopDocuments.mjs'
import { defaultCopybookRecipe, validateCopybookRecipe } from '../../shared/copybook/copybookRecipe.mjs'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

function draftTables(db) {
  db.exec(`
    CREATE TABLE draft_papers (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, title TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'deleted')),
      current_marker INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL);
    CREATE TABLE draft_paper_items (id TEXT PRIMARY KEY, draft_paper_id TEXT NOT NULL, group_id TEXT NOT NULL);
  `)
}

function addDraft(db, id, userId, updatedAt, items = 0, status = 'active') {
  db.prepare('INSERT INTO draft_papers (id, user_id, title, status, updated_at) VALUES (?, ?, ?, ?, ?)').run(id, userId, `卷 ${id}`, status, updatedAt)
  for (let index = 0; index < items; index += 1) {
    db.prepare('INSERT INTO draft_paper_items (id, draft_paper_id, group_id) VALUES (?, ?, ?)').run(`${id}-${index}`, id, `g${index}`)
  }
}

const base = { paperId: 'p1', groupId: 'g1', segmentId: 's1', sourceAssetVersion: 1 }
const snapshot = {
  labels: new Map([['p1', { sourceAssetVersion: 1, questions: {
    'question:listening:1': { traps: { A: 'zhang_guan_li_dai' } },
    'question:listening:2': { traps: { B: 'zhang_guan_li_dai' } },
    'question:listening:3': { traps: { C: 'other' } },
    'question:listening:4': { traps: { C: 'other' } },
  } }]]),
}

test('only self is allowed as learner', () => {
  assert.equal(resolveLearner('u1'), 'u1')
  assert.equal(resolveLearner('u1', 'self'), 'u1')
  assert.throws(() => resolveLearner('u1', 'u2'), error => error.status === 403 && error.code === 'learner_not_allowed')
})

test('an empty database gives no today rows and no shelf boards', () => {
  const db = new DatabaseSync(':memory:')
  const overview = buildMySpaceOverview({ db, learnerId: 'u1', now: new Date('2026-12-10T00:00:00Z') })
  assert.deepEqual(overview.today.rows, [])
  assert.deepEqual(overview.shelf, {})
  assert.deepEqual(overview.progress, {})
  assert.equal(overview.learner, 'self')
  assert.ok(JSON.stringify(overview).length < 2048)
})

test('drafts: counts only own active papers, continue picks the latest one with items', () => {
  const db = new DatabaseSync(':memory:')
  draftTables(db)
  addDraft(db, 'd1', 'u1', '2026-12-01 10:00:00', 3)
  addDraft(db, 'd2', 'u1', '2026-12-02 10:00:00', 0)
  addDraft(db, 'd3', 'u1', '2026-12-03 10:00:00', 2, 'deleted')
  addDraft(db, 'd4', 'u2', '2026-12-04 10:00:00', 5)
  const overview = buildMySpaceOverview({ db, learnerId: 'u1' })
  assert.equal(overview.shelf.drafts.count, 2)
  assert.deepEqual(overview.shelf.drafts.recent.map(row => row.id), ['d2', 'd1'])
  assert.equal(overview.shelf.drafts.lastUsedAt, '2026-12-02T10:00:00Z')
  assert.deepEqual(overview.today.rows, [{ module: 'drafts', kind: 'continue', source: 'draft-paper', id: 'd1', title: '卷 d1', itemCount: 3, at: '2026-12-01T10:00:00Z' }])
  assert.deepEqual(listDraftShelf(db, 'u1').draftPapers.map(row => [row.id, row.itemCount]), [['d2', 0], ['d1', 3]])
  assert.deepEqual(listDraftShelf(db, 'u2').draftPapers.map(row => row.id), ['d4'])
})

test('drafts: content blocks (unit practice, grammar single-blank) count as groups; removed blocks do not', () => {
  const db = new DatabaseSync(':memory:')
  draftTables(db)
  db.exec(`CREATE TABLE draft_paper_blocks (id TEXT PRIMARY KEY, draft_paper_id TEXT NOT NULL, removed_at TEXT)`)
  addDraft(db, 'd1', 'u1', '2026-12-01 10:00:00', 2)
  addDraft(db, 'd2', 'u1', '2026-12-02 10:00:00', 0)
  db.prepare('INSERT INTO draft_paper_blocks (id, draft_paper_id) VALUES (?, ?)').run('b1', 'd2')
  db.prepare('INSERT INTO draft_paper_blocks (id, draft_paper_id, removed_at) VALUES (?, ?, ?)').run('b2', 'd2', '2026-12-02 11:00:00')
  db.prepare('INSERT INTO draft_paper_blocks (id, draft_paper_id) VALUES (?, ?)').run('b3', 'd1')
  assert.deepEqual(listDraftShelf(db, 'u1').draftPapers.map(row => [row.id, row.itemCount]), [['d2', 1], ['d1', 3]])
  const overview = buildMySpaceOverview({ db, learnerId: 'u1' })
  assert.deepEqual(overview.today.rows.map(row => [row.id, row.itemCount]), [['d2', 1]])
})

test('listening: due counts undictated mistakes; weakness is not a today row (it sits beside the weakest skill bar)', () => {
  const db = new DatabaseSync(':memory:')
  ensureListeningAttemptsShape(db)
  ensureListeningNotebookDatabaseShape(db)
  recordAttempts(db, 'u1', [{ ...base, questionId: 'question:listening:1', choice: 'A', correct: false }], '2026-12-08T01:00:00.000Z')
  recordAttempts(db, 'u1', [{ ...base, questionId: 'question:listening:3', choice: 'C', correct: false }], '2026-12-08T01:30:00.000Z')
  recordAttempts(db, 'u1', [{ ...base, questionId: 'question:listening:4', choice: 'C', correct: false }], '2026-12-08T01:40:00.000Z')
  let summary = listeningSummary(db, 'u1', snapshot)
  assert.equal(summary.mistakes, 3)
  recordAttempts(db, 'u1', [{ ...base, questionId: 'question:listening:2', choice: 'B', correct: false }], '2026-12-08T02:00:00.000Z')
  recordDictation(db, 'u1', { paperId: 'p1', questionId: 'question:listening:2', sourceAssetVersion: 1, mode: 'sentence', asked: 5, correct: 4,
    missed: [{ word: 'bus', kind: 'content' }], unknown: [], cause: 'sound' }, '2026-12-08T02:05:00.000Z')
  summary = listeningSummary(db, 'u1', snapshot)
  assert.equal(summary.mistakes, 4)
  assert.equal(summary.undictated, 3)
  assert.equal('topTrap' in summary, false, 'no weakness in the summary any more')
  // 当天改对还算错题，隔天改对才不算（和「我的错题」页同一个函数）。
  recordAttempts(db, 'u1', [{ ...base, questionId: 'question:listening:1', choice: 'C', correct: true }], '2026-12-08T03:00:00.000Z')
  assert.equal(listeningSummary(db, 'u1', snapshot).mistakes, 4)
  recordAttempts(db, 'u1', [{ ...base, questionId: 'question:listening:1', choice: 'C', correct: true }], '2026-12-09T03:00:00.000Z')
  assert.equal(listeningSummary(db, 'u1', snapshot).mistakes, 3)

  // 听力一行：没有题本没做的题时给「该听写」；都听写了就没有听力这一行（弱点在「我的进展」里）。
  let overview = buildMySpaceOverview({ db, learnerId: 'u1', labelSnapshot: snapshot })
  assert.deepEqual(overview.today.rows.map(row => [row.module, row.kind]), [['listening', 'due']])
  assert.equal(overview.today.rows[0].count, 2)
  for (const questionId of ['question:listening:3', 'question:listening:4']) {
    recordDictation(db, 'u1', { paperId: 'p1', questionId, sourceAssetVersion: 1, mode: 'sentence', asked: 5, correct: 4,
      missed: [{ word: 'bus', kind: 'content' }], unknown: [], cause: 'sound' }, '2026-12-09T04:00:00.000Z')
  }
  recordAttempts(db, 'u1', [{ ...base, questionId: 'question:listening:1', choice: 'A', correct: false }], '2026-12-09T05:00:00.000Z')
  recordDictation(db, 'u1', { paperId: 'p1', questionId: 'question:listening:1', sourceAssetVersion: 1, mode: 'sentence', asked: 5, correct: 4,
    missed: [{ word: 'bus', kind: 'content' }], unknown: [], cause: 'sound' }, '2026-12-09T05:05:00.000Z')
  overview = buildMySpaceOverview({ db, learnerId: 'u1', labelSnapshot: snapshot })
  assert.deepEqual(overview.today.rows, [])
  assert.equal(overview.shelf.notebooks.mistakes, 4)
  // 别人看不到。
  assert.deepEqual(buildMySpaceOverview({ db, learnerId: 'u2', labelSnapshot: snapshot }).shelf, {})
  // 导题账号不带听力。
  assert.equal(buildMySpaceOverview({ db, learnerId: 'u1', listening: false }).shelf.notebooks, undefined)
})

test('continue row prefers whichever of notebook or draft moved last', () => {
  const db = new DatabaseSync(':memory:')
  ensureListeningAttemptsShape(db)
  ensureListeningNotebookDatabaseShape(db)
  draftTables(db)
  db.prepare('INSERT INTO listening_notebooks (id, user_id, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
    .run('n1', 'u1', '错题精练', '2026-12-05T00:00:00.000Z', '2026-12-05T00:00:00.000Z')
  const item = db.prepare(`INSERT INTO listening_notebook_items (id, notebook_id, paper_id, group_id, question_id, version_name,
    source_asset_version, publication_digest, snapshot_json, position, added_at) VALUES (?, 'n1', 'p1', 'g1', ?, 'v', 1, 'd', '{}', ?, '2026-12-05')`)
  item.run('i1', 'question:listening:1', 1)
  item.run('i2', 'question:listening:2', 2)
  recordAttempts(db, 'u1', [{ ...base, questionId: 'question:listening:1', choice: 'A', correct: true }], '2026-12-06T00:00:00.000Z')
  addDraft(db, 'd1', 'u1', '2026-12-04 00:00:00', 2)
  let overview = buildMySpaceOverview({ db, learnerId: 'u1' })
  // 每个模块一行，按最近动过排。
  assert.deepEqual(overview.today.rows.map(row => row.module), ['listening', 'drafts'])
  assert.deepEqual(overview.today.rows[0], { module: 'listening', kind: 'continue', source: 'listening-notebook', id: 'n1', title: '错题精练', remaining: 1, at: '2026-12-05T00:00:00.000Z' })
  assert.deepEqual(overview.shelf.notebooks.recent, [{ id: 'n1', name: '错题精练', itemCount: 2 }])
  db.prepare("UPDATE draft_papers SET updated_at = '2026-12-07 00:00:00' WHERE id = 'd1'").run()
  overview = buildMySpaceOverview({ db, learnerId: 'u1' })
  assert.deepEqual(overview.today.rows.map(row => row.module), ['drafts', 'listening'])
  // 题本做完了、也没有错题：只剩草稿卷一行。
  recordAttempts(db, 'u1', [{ ...base, questionId: 'question:listening:2', choice: 'A', correct: true }], '2026-12-08T00:00:00.000Z')
  assert.deepEqual(buildMySpaceOverview({ db, learnerId: 'u1' }).today.rows.map(row => row.source), ['draft-paper'])
  // 今日听力给了数就用它当听力那一行；做完了（null）就不出听力行。
  const todayRow = { module: 'listening', kind: 'due', source: 'listening-today', remaining: 2, total: 3, at: '2026-12-09T00:00:00.000Z' }
  assert.deepEqual(buildMySpaceOverview({ db, learnerId: 'u1', listeningToday: todayRow }).today.rows, [todayRow, overview.today.rows[0]])
  assert.deepEqual(buildMySpaceOverview({ db, learnerId: 'u1', listeningToday: null }).today.rows.map(row => row.source), ['draft-paper'])
})

function addWord(db, id, headword, at, pronunciations = [], deletedAt = null) {
  db.prepare(`INSERT INTO vocabulary_notebook_words (id, user_id, word_key, headword, pronunciation_json, created_at, updated_at, last_added_at, deleted_at)
    VALUES (?, 'u1', ?, ?, ?, ?, ?, ?, ?)`).run(id, id, headword, JSON.stringify(pronunciations), at, at, at, deletedAt)
}

function addOccurrence(db, wordId, paperId, paperTitle, at, deletedAt = null) {
  db.prepare(`INSERT INTO vocabulary_notebook_occurrences (id, user_id, word_id, paper_id, paper_title, group_id, group_label, sentence_text,
      sentence_digest, surface, policy_version, created_at, updated_at, deleted_at) VALUES (?, 'u1', ?, ?, ?, 'g', '阅读 A', 's', 'd', 'x', 'v', ?, ?, ?)`)
    .run(`${wordId}-${paperId}`, wordId, paperId, paperTitle, at, at, deletedAt)
}

test('pdf and vocabulary boards summarise counts and the latest two', () => {
  const db = new DatabaseSync(':memory:')
  ensureMySpaceDatabaseShape(db)
  const pdf = db.prepare(`INSERT INTO my_space_artifacts (id, user_id, title, file_name, file_path, source_draft_paper_id, page_count, generated_at)
    VALUES (?, ?, ?, ?, 'x', 'd', 2, ?)`)
  pdf.run('a1', 'u1', '一模', 'a1.pdf', '2026-12-01 00:00:00')
  pdf.run('a2', 'u1', '', 'a2.pdf', '2026-12-03 00:00:00')
  pdf.run('a3', 'u1', '三模', 'a3.pdf', '2026-12-02 00:00:00')
  pdf.run('a4', 'u2', '别人', 'a4.pdf', '2026-12-09 00:00:00')
  ensureVocabularyNotebookShape(db)
  addWord(db, 'w1', 'reluctant', '2026-12-01T00:00:00Z')
  addWord(db, 'w2', 'grasp', '2026-12-05T00:00:00Z', [{ pos: '动词', items: [{ dialect: '英', ipa: 'ɡrɑːsp' }] }])
  addWord(db, 'w3', 'deleted', '2026-12-06T00:00:00Z', [], '2026-12-07T00:00:00Z')
  addWord(db, 'w4', 'orphan', '2026-12-04T00:00:00Z')
  addOccurrence(db, 'w1', 'paper-gaokao-2024-ii', '卷一', '2026-12-01T00:00:00Z')
  addOccurrence(db, 'w2', 'paper-gaokao-2024-ii', '卷一', '2026-12-05T00:00:00Z')
  addOccurrence(db, 'w1', 'paper-mock-x-2026-03', '卷二', '2026-12-02T00:00:00Z')
  addOccurrence(db, 'w4', 'p3', '卷三', '2026-12-04T00:00:00Z', '2026-12-05T00:00:00Z')
  addOccurrence(db, 'w3', 'p4', '卷四', '2026-12-06T00:00:00Z')
  // 出处里存的卷名不用；卷名在显示时按卷号读（BUB-646）。
  const names = { 'paper-gaokao-2024-ii': '2024 年普通高等学校招生全国统一考试（新课标 II 卷）' }
  const sourceNames = createSourceNames({ titleOf: paperId => names[paperId] ?? null })
  const overview = buildMySpaceOverview({ db, learnerId: 'u1', sourceNames })
  assert.equal(overview.shelf.pdfs.count, 3)
  assert.deepEqual(overview.shelf.pdfs.recent.map(row => row.title), ['a2.pdf', '三模'])
  // 同一个词在两份卷里收过只算一个词；删掉的词和出处不算。
  assert.equal(overview.shelf.vocabulary.count, 2)
  assert.deepEqual(overview.shelf.vocabulary.latest, { headword: 'grasp', ipa: 'ɡrɑːsp' })
  assert.equal(overview.shelf.vocabulary.paperCount, 2)
  assert.deepEqual(overview.shelf.vocabulary.recent, [{ paperId: 'paper-gaokao-2024-ii', paperTitle: '2024 新课标 II 卷', entryCount: 2 }, { paperId: 'paper-mock-x-2026-03', paperTitle: '2026 模拟卷', entryCount: 1 }])
  assert.equal(isoTime('2026-12-01T00:00:00Z'), '2026-12-01T00:00:00Z')
})

test('过生词 has its own shelf entry: all students of the account, never another account, no student names', () => {
  const db = new DatabaseSync(':memory:')
  assert.equal(buildMySpaceOverview({ db, learnerId: 'u1' }).shelf.vocabularyReview, undefined)
  ensureUserVocabularyShape(db)
  assert.equal(buildMySpaceOverview({ db, learnerId: 'u1' }).shelf.vocabularyReview, undefined)
  const student = db.prepare('INSERT INTO vocabulary_students (id, user_id, display_name, name_key, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
  const at = '2026-12-01T00:00:00Z'
  student.run('s1', 'u1', '小林', '小林', at, at); student.run('s2', 'u1', '小周', '小周', at, at); student.run('s3', 'u2', '别人', '别人', at, at)
  const set = db.prepare(`INSERT INTO vocabulary_sets (id, user_id, student_id, program_id, review_run_id, title, entry_count, created_at) VALUES (?, ?, ?, 'p', NULL, ?, 1, ?)`)
  const entry = db.prepare('INSERT INTO vocabulary_set_entries (set_id, entry_id, order_index, snapshot_json) VALUES (?, ?, ?, ?)')
  set.run('a', 'u1', 's1', '第一组', '2026-12-02T00:00:00Z'); entry.run('a', 'e1', 0, JSON.stringify({ headword: 'grasp' }))
  set.run('b', 'u1', 's2', '第二组', '2026-12-03T00:00:00Z')
  entry.run('b', 'e2', 1, JSON.stringify({ headword: 'later' })); entry.run('b', 'e1', 0, JSON.stringify({ headword: 'reluctant' }))
  set.run('c', 'u2', 's3', '别人的', '2026-12-09T00:00:00Z'); entry.run('c', 'e1', 0, '{}')
  const overview = buildMySpaceOverview({ db, learnerId: 'u1' })
  assert.deepEqual(overview.shelf.vocabularyReview, { count: 2, lastUsedAt: '2026-12-03T00:00:00Z',
    latest: { id: 'b', title: '第二组', createdAt: '2026-12-03T00:00:00Z', headword: 'reluctant' } })
  assert.doesNotMatch(JSON.stringify(overview), /小周|小林/)
  db.prepare("UPDATE vocabulary_set_entries SET snapshot_json = 'broken' WHERE set_id = 'b'").run()
  assert.equal(buildMySpaceOverview({ db, learnerId: 'u1' }).shelf.vocabularyReview.latest.headword, null)
  // 读失败：说「没读出来」，不当成没有；首页其余照常。
  db.exec('ALTER TABLE vocabulary_sets RENAME COLUMN title TO title_moved')
  assert.deepEqual(buildMySpaceOverview({ db, learnerId: 'u1' }).shelf.vocabularyReview, { count: null, lastUsedAt: null, latest: null })
})

test('deleteDraftPaper soft-deletes only the owner\'s active draft and clears the current marker', async () => {
  const { mkdtempSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { createDraftPaperStore } = await import('../draft-paper/draftPaperStore.mjs')
  const dir = mkdtempSync(join(tmpdir(), 'eqb-overview-delete-'))
  const dbPath = join(dir, 'user.sqlite')
  try {
    const setup = new DatabaseSync(dbPath)
    draftTables(setup)
    setup.exec('ALTER TABLE draft_papers ADD COLUMN subject TEXT; ALTER TABLE draft_papers ADD COLUMN last_printed_at TEXT;')
    addDraft(setup, 'd1', 'u1', '2026-12-01 10:00:00', 2)
    addDraft(setup, 'd2', 'u2', '2026-12-02 10:00:00', 1)
    setup.prepare('UPDATE draft_papers SET current_marker = 1').run()
    setup.close()
    const store = createDraftPaperStore({
      groupTypeLabels: {},
      isGroupPrintReady: () => ({ ok: true }),
      getQuestionGroupDetail: () => null,
      openDatabase: () => ({ close() {} }),
      openUserDatabase: options => new DatabaseSync(dbPath, { readOnly: options?.readOnly ?? false }),
    })
    assert.throws(() => store.deleteDraftPaper('u2', 'd1'), /Draft paper not found/)
    assert.deepEqual(store.deleteDraftPaper('u1', 'd1'), { id: 'd1' })
    assert.throws(() => store.deleteDraftPaper('u1', 'd1'), /Draft paper not found/)
    const db = new DatabaseSync(dbPath)
    try {
      assert.deepEqual({ ...db.prepare("SELECT status, current_marker FROM draft_papers WHERE id = 'd1'").get() }, { status: 'deleted', current_marker: 0 })
      assert.equal(store.getCurrentDraftPaperRow(db, 'u1'), null)
      assert.equal(store.getCurrentDraftPaperRow(db, 'u2')?.id, 'd2')
      assert.deepEqual(listDraftShelf(db, 'u1').draftPapers, [])
      assert.equal(buildMySpaceOverview({ db, learnerId: 'u1' }).shelf.drafts, undefined)
    } finally {
      db.close()
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('progress: listening counts by stem type appear only after a practice attempt', () => {
  const db = new DatabaseSync(':memory:')
  ensureListeningAttemptsShape(db)
  ensureListeningNotebookDatabaseShape(db)
  const labelled = { labels: new Map([['p1', { sourceAssetVersion: 1, questions: {
    'question:listening:1': { stemType: 'detail', traps: {} }, 'question:listening:2': { stemType: 'detail', traps: {} },
  } }]]) }
  assert.deepEqual(buildMySpaceOverview({ db, learnerId: 'u1', labelSnapshot: labelled }).progress, {})
  recordAttempts(db, 'u1', [{ ...base, questionId: 'question:listening:1', choice: 'A', correct: true },
    { ...base, questionId: 'question:listening:2', choice: 'B', correct: false }], '2026-12-08T01:00:00.000Z')
  // 路由在汇总前先按当前标签刷新派生状态（mySpaceRoutes.mjs），这里照做。
  ensureFreshState(db, 'u1', labelled, () => ({ prepare: sql => db.prepare(sql), exec: sql => db.exec(sql) }))
  assert.deepEqual(buildMySpaceOverview({ db, learnerId: 'u1', labelSnapshot: labelled }).progress, {
    listening: { attempted: 2, correct: 1, stemTypes: [{ id: 'detail', label: '细节事实', attempted: 2, correct: 1 }] },
  })
  assert.deepEqual(buildMySpaceOverview({ db, learnerId: 'u1', listening: false, labelSnapshot: labelled }).progress, {}, 'import accounts have no listening')
  assert.deepEqual(buildMySpaceOverview({ db, learnerId: 'u2', labelSnapshot: labelled }).progress, {}, 'another learner sees nothing of u1')
})

test('copybooks: board only once the account has a 字帖, own rows only, latest two first', () => {
  const db = new DatabaseSync(':memory:')
  assert.equal(buildMySpaceOverview({ db, learnerId: 'u1' }).shelf.copybooks, undefined)
  ensureWorkshopDocumentsShape(db)
  assert.equal(buildMySpaceOverview({ db, learnerId: 'u1' }).shelf.copybooks, undefined)
  const recipe = defaultCopybookRecipe('字帖')
  const make = (userId, title) => createWorkshopDocument(db, userId, { tool: 'copybook', title, recipe: { ...recipe, title } }, { validateRecipe: validateCopybookRecipe })
  const first = make('u1', '第一份')
  make('u2', '别人的')
  const second = make('u1', '第二份')
  const third = make('u1', '第三份')
  db.prepare('UPDATE workshop_documents SET updated_at = ? WHERE id = ?').run('2026-12-10T01:00:00.000Z', first.id)
  db.prepare('UPDATE workshop_documents SET updated_at = ? WHERE id = ?').run('2026-12-10T02:00:00.000Z', second.id)
  db.prepare('UPDATE workshop_documents SET updated_at = ? WHERE id = ?').run('2026-12-10T03:00:00.000Z', third.id)
  const shelf = buildMySpaceOverview({ db, learnerId: 'u1' }).shelf.copybooks
  assert.deepEqual(shelf, {
    count: 3,
    lastUsedAt: '2026-12-10T03:00:00.000Z',
    recent: [
      { id: third.id, title: '第三份', updatedAt: '2026-12-10T03:00:00.000Z' },
      { id: second.id, title: '第二份', updatedAt: '2026-12-10T02:00:00.000Z' },
    ],
  })
  assert.equal(buildMySpaceOverview({ db, learnerId: 'u2' }).shelf.copybooks.count, 1)
})

test('copybooks: a read-only user database is enough (the overview never creates the table)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'my-space-copybook-'))
  const file = join(dir, 'user.db')
  const writer = new DatabaseSync(file)
  ensureWorkshopDocumentsShape(writer)
  createWorkshopDocument(writer, 'u1', { tool: 'copybook', title: '字帖', recipe: defaultCopybookRecipe('字帖') }, { validateRecipe: validateCopybookRecipe })
  writer.close()
  const reader = new DatabaseSync(file, { readOnly: true })
  try {
    assert.equal(buildMySpaceOverview({ db: reader, learnerId: 'u1' }).shelf.copybooks.count, 1)
  } finally {
    reader.close()
    rmSync(dir, { recursive: true, force: true })
  }
  const empty = mkdtempSync(join(tmpdir(), 'my-space-copybook-'))
  const emptyFile = join(empty, 'user.db')
  new DatabaseSync(emptyFile).close()
  const emptyReader = new DatabaseSync(emptyFile, { readOnly: true })
  try {
    assert.equal(buildMySpaceOverview({ db: emptyReader, learnerId: 'u1' }).shelf.copybooks, undefined)
  } finally {
    emptyReader.close()
    rmSync(empty, { recursive: true, force: true })
  }
})

test('copybooks: a read-only database whose table predates the index drops only this board', () => {
  const dir = mkdtempSync(join(tmpdir(), 'my-space-copybook-'))
  const file = join(dir, 'user.db')
  const writer = new DatabaseSync(file)
  ensureWorkshopDocumentsShape(writer)
  createWorkshopDocument(writer, 'u1', { tool: 'copybook', title: '字帖', recipe: defaultCopybookRecipe('字帖') }, { validateRecipe: validateCopybookRecipe })
  writer.exec('DROP INDEX idx_workshop_documents_user_updated')
  draftTables(writer)
  addDraft(writer, 'd1', 'u1', '2026-12-01 10:00:00', 1)
  writer.close()
  const reader = new DatabaseSync(file, { readOnly: true })
  const warn = console.warn
  console.warn = () => {}
  try {
    const overview = buildMySpaceOverview({ db: reader, learnerId: 'u1' })
    assert.equal(overview.shelf.copybooks, undefined)
    assert.equal(overview.shelf.drafts.count, 1)
  } finally {
    console.warn = warn
    reader.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

function bankWith(groups) {
  const bank = new DatabaseSync(':memory:')
  bank.exec(`CREATE TABLE passages (id TEXT PRIMARY KEY, material_text TEXT NOT NULL);
    CREATE TABLE question_groups (id TEXT PRIMARY KEY, passage_id TEXT NOT NULL, group_type TEXT NOT NULL);
    CREATE TABLE questions (id TEXT PRIMARY KEY, group_id TEXT NOT NULL, question_no TEXT NOT NULL, stem TEXT NOT NULL, display_order INTEGER NOT NULL)`)
  for (const [id, type, text, stems = []] of groups) {
    bank.prepare('INSERT INTO passages VALUES (?, ?)').run(`p-${id}`, text)
    bank.prepare('INSERT INTO question_groups VALUES (?, ?, ?)').run(id, `p-${id}`, type)
    stems.forEach((stem, index) => bank.prepare('INSERT INTO questions VALUES (?, ?, ?, ?, ?)').run(`${id}-q${index}`, id, String(index + 1), stem, index))
  }
  return bank
}

function previewDrafts(db) {
  db.exec(`CREATE TABLE draft_papers (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, title TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'active',
      current_marker INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL);
    CREATE TABLE draft_paper_items (id TEXT PRIMARY KEY, draft_paper_id TEXT NOT NULL, group_id TEXT NOT NULL, source_paper_id TEXT,
      order_index INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT '')`)
  const add = (id, updatedAt, groups) => {
    db.prepare('INSERT INTO draft_papers (id, user_id, title, updated_at) VALUES (?, ?, ?, ?)').run(id, 'u1', id, updatedAt)
    groups.forEach((group, index) => db.prepare('INSERT INTO draft_paper_items (id, draft_paper_id, group_id, source_paper_id, order_index) VALUES (?, ?, ?, ?, ?)')
      .run(`${id}-${index}`, id, group, 'paper-x', index))
  }
  return add
}

test('draft preview: opening text of the first readable group, blanks as numbers, listening shows stems only', () => {
  const db = new DatabaseSync(':memory:')
  const add = previewDrafts(db)
  add('d1', '2026-12-01 10:00:00', ['gone', 'hidden', 'cloze'])
  add('d2', '2026-12-01 11:00:00', ['listen'])
  const bank = bankWith([['hidden', 'reading', 'secret'], ['cloze', 'cloze', `[表: fig-paper-x-table-1]\nThe __41__ of it.\n\n${'x'.repeat(3000)}`],
    ['listen', 'listening', 'W: The answer is on Friday.', ['When will they meet?', '']]])
  const visibility = { paperHidden: () => false, groupHidden: id => id === 'hidden' }
  const preview = readDraftPreview({ userDb: db, bankDb: bank, draftPaperId: 'd1', visibility })
  assert.equal(preview.groupType, 'cloze')
  assert.equal(preview.paragraphs[0], 'The \u00a041\u00a0 of it.')
  assert.ok(JSON.stringify(preview).length < 1300)
  assert.deepEqual(readDraftPreview({ userDb: db, bankDb: bank, draftPaperId: 'd2', visibility }),
    { groupType: 'listening', paragraphs: [], stems: [{ no: '1', stem: 'When will they meet?' }] })
  assert.equal(readDraftPreview({ userDb: db, bankDb: bank, draftPaperId: 'd1', visibility: { ...visibility, paperHidden: () => true } }), null)
})

test('overview carries the preview of the draft on the desk and of the one on the shelf, and the review row', () => {
  const db = new DatabaseSync(':memory:')
  const add = previewDrafts(db)
  add('d1', '2026-12-01 10:00:00', ['a'])
  add('d2', '2026-12-02 10:00:00', ['b'])
  const bankDb = bankWith([['a', 'reading', 'Text A'], ['b', 'reading', 'Text B']])
  const overview = buildMySpaceOverview({ db, learnerId: 'u1', bankDb, wordStudy: { today: 12, studied: true, bookWords: 1499, notebookWords: 0 } })
  assert.deepEqual(overview.today.rows.map(row => [row.source, row.preview?.paragraphs[0] ?? row.count]), [['draft-paper', 'Text B'], ['word-review', 12]])
  assert.deepEqual(overview.shelf.drafts.recent.map(row => [row.id, row.preview?.paragraphs[0]]), [['d2', undefined], ['d1', 'Text A']])
  // 没背过：只介绍，不报今天几个；没有可背的就没有这一行。
  const rowsOf = wordStudy => buildMySpaceOverview({ db, learnerId: 'u1', wordStudy }).today.rows.filter(row => row.source === 'word-review')
  assert.deepEqual(rowsOf({ today: 10, studied: false, bookWords: 1499, notebookWords: 3, firstWord: 'paragraph' }), [{ module: 'vocabulary', kind: 'intro', source: 'word-review', bookWords: 1499, notebookWords: 3, firstWord: 'paragraph', at: null }])
  assert.deepEqual(rowsOf({ today: 0, studied: false, bookWords: 0, notebookWords: 0 }), [])
  assert.deepEqual(rowsOf({ today: 0, studied: true, bookWords: 1499, notebookWords: 0 }), [])
  // 题库读不出来：没有小样，首页照常。
  bankDb.close()
  const plain = buildMySpaceOverview({ db, learnerId: 'u1', bankDb })
  assert.equal(plain.today.rows[0].id, 'd2')
  assert.equal('preview' in plain.today.rows[0], false)
})
