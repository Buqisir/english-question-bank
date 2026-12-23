#!/usr/bin/env node
// Review-published papers stored an import note in sources.region. Reads now
// hide it (shared/paperRegion.mjs), but two places must still see the raw
// stored bytes:
//   1. a draft item's source_paper_id is built from the raw region, so keys
//      written before and after the read-side fix stay identical;
//   2. the owner's edit form shows the hidden region as '', and saving that
//      form without touching the field must leave sources.region unchanged.
// Runs the real API server against temp databases.
import assertStrict from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { createServer as createHttpServer } from 'node:http'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { migrateGroupOwnershipFixture } from './lib/groupOwnershipFixture.mjs'
import { checkDataRoots } from './lib/checkDataRoots.mjs'

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const { regionForSave } = await import(path.join(rootDir, 'app/src/workbench/entryRegion.ts'))

let passed = 0
let failed = 0
async function check(name, fn) {
  try {
    await fn()
    passed += 1
    console.log(`  ✓ ${name}`)
  } catch (error) {
    failed += 1
    console.error(`  ✗ ${name}\n    ${error?.message || error}`)
  }
}

// A real note shape from the live list, with the doubled space the publisher
// keeps byte-for-byte.
const NOTE = 'Owner 提供本地 PDF；按  source-selection.json 选卷'
const SPACED_REGION = '新课标  I'

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = createServer()
    probe.once('error', reject)
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address()
      probe.close(() => resolve(port))
    })
  })
}

const tempRoot = mkdtempSync(path.join(realpathSync(tmpdir()), 'eqb-region-roundtrip-'))
const bankPath = path.join(tempRoot, 'question-bank.sqlite')
const userPath = path.join(tempRoot, 'user-data.sqlite')
const paperAssetsDir = path.join(tempRoot, 'paper-assets')
const userSpaceDir = path.join(tempRoot, 'user-space')
mkdirSync(paperAssetsDir, { recursive: true })
mkdirSync(userSpaceDir, { recursive: true })
{
  const db = new DatabaseSync(bankPath)
  db.exec(readFileSync(path.join(rootDir, 'data/sql/schema.sql'), 'utf8'))
  migrateGroupOwnershipFixture(db, paperAssetsDir)
  db.close()
}

// Startup cannot tell these unowned names apart from the staging and the
// only previous latest of an active CLI publisher.
const startupFiles = [
  '.latest-prev-00000000-0000-0000-0000-000000000001/paper-asset.json',
  'versions/.tmp-v2-00000000-0000-0000-0000-000000000002/paper-asset.json',
].map(relative => {
  const file = path.join(paperAssetsDir, 'paper-cli-in-flight', relative)
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, relative)
  return [file, relative]
})

// api.mjs reads its paths at import, so point every one at the temp root
// before importing it here and before starting the server from it.
Object.assign(process.env, checkDataRoots(tempRoot), {
  QUESTION_BANK_DB: bankPath,
  USER_DATA_DB: userPath,
  QUESTION_BANK_PAPER_ASSET_ROOT: paperAssetsDir,
  QUESTION_BANK_USER_SPACE_ROOT: userSpaceDir,
  QUESTION_BANK_IMPORT_OPS_DB: path.join(tempRoot, 'import-ops.sqlite'),
  // Own lock root, so the server always runs the bank schema upgrade.
  EQB_REVIEW_COMPATIBILITY_TEST_LOCK_ROOT: path.join(tempRoot, 'review-locks'),
})
const { ensureUserDatabaseShape, selectStoredSourceFields } = await import(path.join(rootDir, 'server/api.mjs'))
const { createDraftPaperStore } = await import(path.join(rootDir, 'server/draft-paper/draftPaperStore.mjs'))

const modelSummary = '模型生成的本地测试摘要'
let beforeModelResponse = () => {}
let modelRequests = 0
let modelError
const modelServer = createHttpServer((request, response) => {
  request.resume()
  request.on('end', () => {
    modelRequests += 1
    try {
      beforeModelResponse()
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ summary: modelSummary }) } }] }))
    } catch (error) {
      modelError = error
      response.writeHead(500).end()
    }
  })
})
modelServer.listen(0, '127.0.0.1')
await once(modelServer, 'listening')
const port = await freePort()
const base = `http://127.0.0.1:${port}`
let log = ''
const child = spawn(process.execPath, ['server/api.mjs'], {
  cwd: rootDir,
  stdio: ['ignore', 'pipe', 'pipe'],
  env: {
    ...process.env,
    QUESTION_BANK_API_PORT: String(port),
    DEEPSEEK_API_URL: `http://127.0.0.1:${modelServer.address().port}/chat/completions`,
    DEEPSEEK_API_KEY: '',
  },
})
child.stdout.on('data', (chunk) => { log += chunk })
child.stderr.on('data', (chunk) => { log += chunk })

async function api(method, pathname, body) {
  const response = await fetch(`${base}${pathname}`, {
    method,
    headers: body ? { 'content-type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  })
  const text = await response.text()
  let json = null
  try { json = JSON.parse(text) } catch { json = text }
  return { status: response.status, json }
}

function storedAnalysis(groupId) {
  const db = new DatabaseSync(bankPath, { readOnly: true })
  try {
    return {
      parse: db.prepare('SELECT * FROM reading_parse_results WHERE question_group_id=?').get(groupId),
      passage: db.prepare(`SELECT p.summary, p.updated_at FROM passages p JOIN question_groups g ON g.passage_id=p.id
        WHERE g.id=?`).get(groupId),
      questions: db.prepare('SELECT id, ai_difficulty_score FROM questions WHERE group_id=? ORDER BY id').all(groupId),
    }
  } finally { db.close() }
}

function setOwnershipReady(ready) {
  const db = new DatabaseSync(bankPath)
  try {
    db.exec('BEGIN IMMEDIATE')
    db.exec(`UPDATE paper_group_ownership_state SET verified_epoch=${ready ? 'source_epoch' : 'NULL'} WHERE id=1`)
    db.exec('COMMIT')
  } finally { db.close() }
}

function storedRegion(groupId) {
  const db = new DatabaseSync(bankPath, { readOnly: true })
  try {
    return db.prepare(`
      SELECT s.region AS region FROM question_groups qg
      JOIN passages p ON p.id = qg.passage_id
      JOIN sources s ON s.id = p.source_id
      WHERE qg.id = ?`).get(groupId)?.region
  } finally {
    db.close()
  }
}

function setStoredRegion(groupId, region) {
  const db = new DatabaseSync(bankPath)
  try {
    db.prepare(`
      UPDATE sources SET region = ? WHERE id = (
        SELECT p.source_id FROM question_groups qg JOIN passages p ON p.id = qg.passage_id WHERE qg.id = ?)`)
      .run(region, groupId)
  } finally {
    db.close()
  }
}

function payload(paperName) {
  return {
    sourceType: 'mock_exam', groupType: 'reading', difficulty: 'medium', year: 2025,
    region: '浙江', paperName, section: '阅读理解',
    passageTitle: 'A short passage', materialText: 'Tom likes reading books in the library every day.',
    summary: 'Tom 每天在图书馆读书的短文', groupTitle: '阅读 A', instruction: '',
    defaultScore: 2, questionCount: 1,
    questions: [{
      questionNo: '1', questionType: '细节理解', stem: 'Where does Tom read?',
      answer: 'A', explanation: '', options: [
        { label: 'A', content: 'In the library' }, { label: 'B', content: 'At home' },
        { label: 'C', content: 'In class' }, { label: 'D', content: 'In the park' },
      ],
    }],
    tags: [],
  }
}

// What EntryModal sends on save: the loaded detail's fields, region filtered
// through regionForSave. Mirrors createEntryFormFromDetail + handleEntrySubmit.
function editInput(detail, formRegion = detail.region) {
  const question = detail.questions[0]
  return {
    sourceType: detail.sourceType, year: detail.year, paperName: detail.paperName, section: detail.section,
    passageTitle: detail.passage.title, materialText: detail.passage.materialText, summary: detail.summary,
    theme: detail.passage.theme, discourseType: detail.passage.discourseType,
    groupTitle: detail.title, groupType: detail.groupType, instruction: detail.instruction,
    difficulty: detail.difficulty, defaultScore: detail.defaultScore, questionCount: detail.questions.length,
    questions: detail.questions.map((q) => ({
      questionNo: q.questionNo, questionType: q.questionType, stem: q.stem, answer: q.answer,
      explanation: q.explanation, options: q.options,
    })),
    questionType: question.questionType, questionStem: question.stem, answer: question.answer,
    explanation: question.explanation, tags: detail.tags,
    region: regionForSave('edit', detail.region, formRegion),
  }
}

console.log('Paper region raw round-trip (draft key + edit form)')
try {
  const deadline = Date.now() + 20000
  for (;;) {
    try {
      const ready = await fetch(`${base}/api/question-groups/none`)
      if (ready.status) break
    } catch {
      if (Date.now() > deadline) throw new Error(`API did not start:\n${log}`)
      await new Promise((resolve) => setTimeout(resolve, 150))
    }
  }

  await check('API startup leaves unknown private staging and latest backup bytes intact', () => {
    for (const [file, bytes] of startupFiles) assertStrict.equal(readFileSync(file, 'utf8'), bytes)
  })

  await check('regionForSave keeps the stored value unless the owner types a new region', () => {
    assertStrict.equal(regionForSave('edit', '', ''), undefined)
    assertStrict.equal(regionForSave('edit', '', '   '), undefined)
    assertStrict.equal(regionForSave('edit', '浙江', '浙江'), undefined)
    assertStrict.equal(regionForSave('edit', '浙江', ''), undefined)
    assertStrict.equal(regionForSave('edit', '', '江苏'), '江苏')
    assertStrict.equal(regionForSave('edit', '浙江', '江苏'), '江苏')
    assertStrict.equal(regionForSave('create', '', '浙江'), '浙江')
  })

  const noteGroup = await api('POST', '/api/question-groups', payload('2025 名校联考卷'))
  assertStrict.equal(noteGroup.status, 201, JSON.stringify(noteGroup.json))
  const noteId = noteGroup.json.questionGroup.id
  setStoredRegion(noteId, NOTE)

  await check('the API hides the stored note from the detail view', async () => {
    const { json } = await api('GET', `/api/question-groups/${encodeURIComponent(noteId)}`)
    assertStrict.equal(json.questionGroup.region, '')
    assertStrict.equal(JSON.stringify(json).includes('Owner'), false)
  })

  await check('adding a note-region group stores source_paper_id from the raw region', async () => {
    // The HTTP add route first needs a Canonical paper, which this temp bank
    // has none of, so drive the draft store with the API's own stored-source
    // reader against the same bank DB.
    const { json } = await api('GET', `/api/question-groups/${encodeURIComponent(noteId)}`)
    const detail = json.questionGroup
    const setupDb = new DatabaseSync(userPath)
    ensureUserDatabaseShape(setupDb)
    setupDb.close()
    const store = createDraftPaperStore({
      getQuestionGroupDetail: (id) => (id === noteId ? detail : null),
      groupTypeLabels: { reading: '阅读理解' },
      isGroupPrintReady: () => ({ ok: true }),
      openDatabase: () => new DatabaseSync(bankPath, { readOnly: true }),
      openUserDatabase: () => new DatabaseSync(userPath),
      selectQuestionGroupCards: (_db, _where, ids) => ids.filter((id) => id === noteId).map(() => detail),
      selectStoredSourceFields,
    })
    const draft = store.addGroupToCurrentDraftPaper('local', noteId)
    const leaks = []
    JSON.stringify(draft, (key, value) => {
      if (typeof value === 'string' && value.includes('Owner')) leaks.push(key)
      return value
    })
    // sourcePaperId stays the raw stored key (it is matched, never shown);
    // no other field of the draft response may carry the note.
    assertStrict.deepEqual([...new Set(leaks)], ['sourcePaperId'])
    const userDb = new DatabaseSync(userPath, { readOnly: true })
    try {
      const row = userDb.prepare('SELECT source_paper_id FROM draft_paper_items WHERE group_id = ?').get(noteId)
      assertStrict.equal(row?.source_paper_id, `2025__${NOTE}__2025 名校联考卷`)
    } finally {
      userDb.close()
    }
  })

  await check('saving the edit form untouched keeps a hidden note region byte-for-byte', async () => {
    const { json } = await api('GET', `/api/question-groups/${encodeURIComponent(noteId)}`)
    const input = editInput(json.questionGroup)
    assertStrict.equal('region' in JSON.parse(JSON.stringify(input)), false, 'region is left out of the request')
    const saved = await api('PUT', `/api/question-groups/${encodeURIComponent(noteId)}`, input)
    assertStrict.equal(saved.status, 200, JSON.stringify(saved.json))
    assertStrict.equal(storedRegion(noteId), NOTE)
  })

  const spacedGroup = await api('POST', '/api/question-groups', payload('2024 新课标卷'))
  const spacedId = spacedGroup.json.questionGroup.id
  setStoredRegion(spacedId, SPACED_REGION)

  await check('saving untouched keeps a real region whose display form was tidied', async () => {
    const { json } = await api('GET', `/api/question-groups/${encodeURIComponent(spacedId)}`)
    assertStrict.equal(json.questionGroup.region, '新课标 I')
    const saved = await api('PUT', `/api/question-groups/${encodeURIComponent(spacedId)}`, editInput(json.questionGroup))
    assertStrict.equal(saved.status, 200, JSON.stringify(saved.json))
    assertStrict.equal(storedRegion(spacedId), SPACED_REGION)
  })

  await check('typing a new region in the edit form still saves it', async () => {
    const { json } = await api('GET', `/api/question-groups/${encodeURIComponent(noteId)}`)
    const saved = await api('PUT', `/api/question-groups/${encodeURIComponent(noteId)}`, editInput(json.questionGroup, '浙江宁波十校'))
    assertStrict.equal(saved.status, 200, JSON.stringify(saved.json))
    assertStrict.equal(storedRegion(noteId), '浙江宁波十校')
  })
  await check('reading parse response and writes commit together', async () => {
    const url = `/api/question-groups/${encodeURIComponent(noteId)}/reading-parse`
    const payloadFor = (passageSummary, finalScore) => ({
      passageSummary, questions: [{ questionNo: '1', answer: 'A', difficultyProfile: { finalScore } }],
    })
    const initial = await api('PUT', url, payloadFor('初次解析摘要', 6))
    assertStrict.equal(initial.status, 200, JSON.stringify(initial.json))
    assertStrict.equal(initial.json.questionGroup.summary, '初次解析摘要')
    const before = storedAnalysis(noteId)
    assertStrict.equal(before.questions[0].ai_difficulty_score, 6)
    setOwnershipReady(false)
    try {
      const rejected = await api('PUT', url, payloadFor('应回滚的解析摘要', 8))
      assertStrict.equal(rejected.status, 503, JSON.stringify(rejected.json))
      assertStrict.deepEqual(storedAnalysis(noteId), before)
    } finally { setOwnershipReady(true) }
    const accepted = await api('PUT', url, payloadFor('更新后的解析摘要', 8))
    assertStrict.equal(accepted.status, 200, JSON.stringify(accepted.json))
    assertStrict.equal(accepted.json.questionGroup.summary, '更新后的解析摘要')
    assertStrict.equal(accepted.json.readingParseResult.passageSummary, '更新后的解析摘要')
    assertStrict.equal(storedAnalysis(noteId).questions[0].ai_difficulty_score, 8)
  })

  await check('summary waits outside its bank write and rolls back on ownership failure', async () => {
    const url = `/api/question-groups/${encodeURIComponent(noteId)}/summary`
    const before = storedAnalysis(noteId)
    const requestsBefore = modelRequests
    // The separate bank writer runs while the API awaits the local model.
    beforeModelResponse = () => setOwnershipReady(false)
    try {
      const rejected = await api('POST', url, { apiKey: 'local-fixture-key' })
      if (modelError) throw modelError
      assertStrict.equal(modelRequests, requestsBefore + 1)
      assertStrict.equal(rejected.status, 503, JSON.stringify(rejected.json))
      assertStrict.deepEqual(storedAnalysis(noteId), before)
    } finally {
      beforeModelResponse = () => {}
      setOwnershipReady(true)
    }
    const accepted = await api('POST', url, { apiKey: 'local-fixture-key' })
    assertStrict.equal(accepted.status, 200, JSON.stringify(accepted.json))
    assertStrict.equal(accepted.json.questionGroup.summary, modelSummary)
    assertStrict.equal(storedAnalysis(noteId).passage.summary, modelSummary)
  })
} catch (error) {
  failed += 1
  console.error(`  ✗ setup: ${error?.stack || error}\n${log.slice(-2000)}`)
} finally {
  child.kill()
  modelServer.close()
  rmSync(tempRoot, { recursive: true, force: true })
}

console.log(`\n=== Results: ${passed} passed, ${failed} failed ===`)
process.exit(failed ? 1 : 0)
