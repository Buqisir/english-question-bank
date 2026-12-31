#!/usr/bin/env node
/**
 * Verification: Restart cut ③ — teacher-version real analysis (paper-assets join).
 *
 * Hermetic: no `git show main:` / no local `main` ref dependency. Uses only
 * the current worktree's tracked paper-assets fixtures + a direct module
 * import of server/draft-paper/analysisText.mjs.
 *
 * Covers:
 * 1. print-renderer isMetaStub() hides the publisher.mjs metadata stub note,
 *    both source-contract and behavioral (real buildPrintHtml call).
 * 2. Four-family analysis degrader fixture tests (reading/cloze/grammar-fill/
 *    seven-choices) against real tracked paper-zj-2026-jan analysis JSON —
 *    each produces non-empty, ≤600-char Chinese text; writing groups are
 *    excluded (no lookup attempted).
 * 3. findPaperAssetGroup contract regression: valid matches retain { asset,
 *    group, paperId }; identity conflicts fail closed before detail projection.
 * 4. Missing-analysis paper (no writing-analysis-v1.json, e.g. paper-2024-jia
 *    per the plan) does not throat/crash the loader.
 */

import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { offlineGroupOwnership } from '../server/paper-canonical/groupOwnershipReader.mjs'
import { createDraftPaperStore } from '../server/draft-paper/draftPaperStore.mjs'
import { createPublicationReader } from '../server/paper-canonical/visibility.mjs'
import { ensureCanonicalPublicationDatabaseShape } from '../server/paper-canonical/publication.mjs'
import { createCanonicalConsumerRuntime } from '../server/paper-canonical/consumerRuntime.mjs'
import { readApiSource } from './lib/apiSource.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const rootDir = path.resolve(__dirname, '..')

let passed = 0
let failed = 0

function assert(name, condition, detail = '') {
  if (condition) {
    passed++
    console.log(`  ✓ ${name}`)
  } else {
    failed++
    console.error(`  ✗ ${name}${detail ? `: ${detail}` : ''}`)
  }
}

function read(relPath) {
  return readFileSync(path.join(rootDir, relPath), 'utf8')
}

function readJson(relPath) {
  return JSON.parse(read(relPath))
}

console.log('=== Restart cut ③: teacher-version real analysis (paper-assets join) ===\n')

/* ───────────────────── 1. print-renderer stub hiding ───────────────────── */

console.log('-- 1. print-renderer.mjs stub hiding --')

const printRenderer = read('server/print-renderer.mjs')
assert('isMetaStub() helper exists', /function isMetaStub\(text\)/.test(printRenderer))
assert(
  'isMetaStub regex matches publisher.mjs stub shape',
  /\/\^paperId=.\*assetVersion=\//.test(printRenderer),
)
assert(
  'explanation render path checks isMetaStub before showing 解析',
  /const explanation = isMetaStub\(rawExplanation\) \? '' : rawExplanation/.test(printRenderer),
)

const { buildPrintHtml } = await import(path.join(rootDir, 'server', 'print-renderer.mjs'))

function makeDetail(overrides = {}) {
  return {
    id: 'group-x',
    title: 'Group X',
    groupType: 'reading',
    passage: { materialText: 'Some passage text.' },
    questions: [
      {
        id: 'q-1',
        stem: 'What is the answer?',
        answer: 'A',
        explanation: '',
        note: 'paperId=paper-x; assetVersion=3',
        options: [{ label: 'A', content: 'Correct' }],
      },
    ],
    ...overrides,
  }
}

const stubHtml = buildPrintHtml({
  title: 'Stub Test',
  versionType: 'teacher',
  printStyle: 'exam',
  items: [{ detail: makeDetail(), score: 2 }],
  blocks: [{ type: 'question_group', questionGroupId: 'group-x', score: 2 }],
  questionNumberStart: 1,
})

assert('teacher print keeps 【答案】 for stub-note question', stubHtml.includes('【答案】'))
assert('teacher print hides 【解析】 when only a metadata stub note is present', !stubHtml.includes('【解析】'))
assert('teacher print never leaks raw paperId=...assetVersion= text', !/paperId=.*assetVersion=/.test(stubHtml))

const realExplanationDetail = makeDetail({
  questions: [
    {
      id: 'q-2',
      stem: 'What is the answer?',
      answer: 'A',
      explanation: '正答依据：...',
      note: 'paperId=paper-x; assetVersion=3',
      options: [{ label: 'A', content: 'Correct' }],
    },
  ],
})
const realHtml = buildPrintHtml({
  title: 'Real Explanation Test',
  versionType: 'teacher',
  printStyle: 'exam',
  items: [{ detail: realExplanationDetail, score: 2 }],
  blocks: [{ type: 'question_group', questionGroupId: 'group-x', score: 2 }],
  questionNumberStart: 1,
})
assert(
  'teacher print shows a real (non-stub) explanation',
  realHtml.includes('<strong>【解析】</strong>正答依据'),
)

/* ───────────────────── 2. analysisText.mjs degrader fixtures ───────────────────── */

console.log('\n-- 2. analysisText.mjs four-family degrader (real tracked fixtures) --')

const { loadGroupAnalysisTexts, loadGroupOfficialModelAnswers } = await import(
  path.join(rootDir, 'server', 'draft-paper', 'analysisText.mjs')
)

const paperAssetsDir = path.join(rootDir, 'test-fixtures', 'retired-paper-assets')
const legacyRows = new Map(['paper-zj-2026-jan', 'paper-2024-jia'].map(id => {
  const { sourceFileSha256 } = readJson(`test-fixtures/retired-paper-assets/${id}/latest/import-meta.json`)
  return [id, { legacy: true, visibility: 'public', version_name: 'v1', sourceHash: sourceFileSha256 }]
}))
const legacyDeps = { paperAssetsDir, reader: { assetPublication: id => legacyRows.get(id) } }
const zjPaperId = 'paper-zj-2026-jan'
const zjAssetPath = path.join(paperAssetsDir, zjPaperId, 'latest', 'paper-asset.json')
assert('paper-zj-2026-jan fixture asset exists', existsSync(zjAssetPath))

if (existsSync(zjAssetPath)) {
  const zjAsset = readJson(`test-fixtures/retired-paper-assets/${zjPaperId}/latest/paper-asset.json`)

  function detailForGroup(groupId, groupType) {
    const group = zjAsset.content.groups[groupId]
    const questions = (group?.questionIds || []).map((qid) => ({ id: qid, explanation: '' }))
    return { id: groupId, groupType, questions }
  }

  const familyGroups = [
    ['group-zj-2026-jan-reading-a', 'reading'],
    ['group-zj-2026-jan-cloze', 'cloze'],
    ['group-zj-2026-jan-grammar-fill', 'grammar_cloze'],
    ['group-zj-2026-jan-seven-choices', 'seven_choices'],
  ]

  const items = familyGroups.map(([groupId, groupType]) => ({ detail: detailForGroup(groupId, groupType) }))
  const writingGroupId = 'group-zj-2026-jan-writing-application'
  items.push({ detail: detailForGroup(writingGroupId, 'writing') })

  const result = loadGroupAnalysisTexts(items, legacyDeps)

  for (const [groupId, groupType] of familyGroups) {
    const group = zjAsset.content.groups[groupId]
    const questionIds = group?.questionIds || []
    assert(`${groupType} group has question ids to check`, questionIds.length > 0)
    for (const qid of questionIds) {
      const text = result.get(qid)
      assert(`${groupType} ${qid} produced non-empty analysis text`, typeof text === 'string' && text.length > 0)
      assert(`${groupType} ${qid} text is within 600+ellipsis budget`, (text || '').length <= 601)
      assert(`${groupType} ${qid} text is not raw JSON`, text ? !text.trim().startsWith('{') : false)
      assert(`${groupType} ${qid} never exports the retired note section`, !text?.includes('点拨：'))
    }
  }

  const writingGroup = zjAsset.content.groups[writingGroupId]
  const writingQuestionIds = writingGroup?.questionIds || []
  assert(
    'writing group produces no analysis text entries (excluded family)',
    writingQuestionIds.every((qid) => !result.has(qid)),
  )
}

/* ───────────────────── 3. missing/unmatched-group graceful degradation ───────────────────── */

console.log('\n-- 3. missing-analysis / unmatched-group graceful degradation --')

const jiaAssetPath = path.join(paperAssetsDir, 'paper-2024-jia', 'latest', 'paper-asset.json')
const jiaAnalysesDir = path.join(paperAssetsDir, 'paper-2024-jia', 'latest', 'analyses')
assert('paper-2024-jia fixture exists', existsSync(jiaAssetPath))
assert(
  'paper-2024-jia has no writing-analysis-v1.json (plan-cited missing-analysis case)',
  existsSync(jiaAnalysesDir) && !existsSync(path.join(jiaAnalysesDir, 'writing-analysis-v1.json')),
)

if (existsSync(jiaAssetPath)) {
  const jiaAsset = readJson('test-fixtures/retired-paper-assets/paper-2024-jia/latest/paper-asset.json')
  const jiaReadingGroupId = Object.keys(jiaAsset.content.groups).find(
    (groupId) => jiaAsset.content.groups[groupId].groupType === 'reading',
  )
  const jiaGroup = jiaAsset.content.groups[jiaReadingGroupId]
  const jiaItems = [
    {
      detail: {
        id: jiaReadingGroupId,
        groupType: 'reading',
        questions: (jiaGroup?.questionIds || []).map((qid) => ({ id: qid, explanation: '' })),
      },
    },
  ]
  let jiaResult = null
  let jiaThrew = false
  try {
    jiaResult = loadGroupAnalysisTexts(jiaItems, legacyDeps)
  } catch {
    jiaThrew = true
  }
  assert('loader does not throw on a paper missing writing-analysis-v1.json', !jiaThrew)
  assert(
    'loader still returns real reading analysis text for that paper',
    !!jiaResult && (jiaGroup?.questionIds || []).some((qid) => (jiaResult.get(qid) || '').length > 0),
  )
}

let fakeGroupThrew = false
let fakeGroupResult = null
try {
  fakeGroupResult = loadGroupAnalysisTexts(
    [{ detail: { id: 'group-does-not-exist', groupType: 'reading', questions: [{ id: 'q-fake-1', explanation: '' }] } }],
    { paperAssetsDir },
  )
} catch {
  fakeGroupThrew = true
}
assert('loader does not throw for a groupId owned by no paper-asset', !fakeGroupThrew)
assert('loader returns no entry for an unmatched group', !!fakeGroupResult && !fakeGroupResult.has('q-fake-1'))

assert('loader is a safe no-op on empty items', loadGroupAnalysisTexts([], { paperAssetsDir }).size === 0)
assert(
  'loader is a safe no-op when paperAssetsDir is missing from deps',
  loadGroupAnalysisTexts([{ detail: { id: 'g', groupType: 'reading', questions: [] } }], {}).size === 0,
)

const versionedAssets = mkdtempSync(path.join(tmpdir(), 'eqb-teacher-analysis-'))
try {
  const paperId = 'paper-versioned-teacher'
  const items = [
    { detail: makeDetail() },
    { detail: makeDetail({ id: 'group-writing', groupType: 'writing' }) },
  ]
  for (const [directory, text] of [['latest', 'Latest'], ['versions/v1', 'Historical'], ['versions/v2', 'Bound']]) {
    const baseDir = path.join(versionedAssets, paperId, directory)
    const analyses = path.join(baseDir, 'analyses')
    mkdirSync(analyses, { recursive: true })
    writeFileSync(path.join(baseDir, 'paper-asset.json'), JSON.stringify({
      content: { groups: { 'group-x': {}, 'group-writing': {} } },
    }))
    writeFileSync(path.join(analyses, 'reading-choice-analysis-v1.json'), JSON.stringify({
      questions: { 'q-1': { questionFocus: `${text} analysis` } },
    }))
    writeFileSync(path.join(analyses, 'writing-analysis-v1.json'), JSON.stringify({
      groups: { 'group-writing': { writing: { officialModelAnswer: `${text} sample` } } },
    }))
  }
  const bank = new DatabaseSync(':memory:')
  bank.exec(`CREATE TABLE canonical_paper_publications (paper_id, version_name, source_asset_version, publication_digest, is_current, visibility)`)
  for (const version of [1, 2]) bank.prepare('INSERT INTO canonical_paper_publications VALUES (?, ?, ?, ?, ?, ?)').run(
    paperId, `v${version}`, version, `digest${version}`, Number(version === 2), 'public')
  writeFileSync(path.join(versionedAssets, paperId, 'latest/canonical-paper-publication-ref-v1.json'),
    JSON.stringify({ paperId, versionName: 'v2', sourceAssetVersion: 2, publicationDigest: 'digest2' }))
  rmSync(path.join(versionedAssets, paperId, 'latest/analyses/reading-choice-analysis-v1.json'))
  for (const [version, analysis, sample] of [[2, 'Bound', 'Latest'], [1, 'Historical', 'Historical']]) {
    const deps = { paperAssetsDir: versionedAssets, reader: createPublicationReader(bank),
      canonicalConsumption: { paperId, sourceAssetVersion: version, publicationDigest: `digest${version}` } }
    assert(`v${version} analysis uses matching file`, loadGroupAnalysisTexts(items, deps).get('q-1') === `${analysis} analysis`)
    assert(`v${version} model answer uses matching file`, loadGroupOfficialModelAnswers(items, deps).get('group-writing') === `${sample} sample`)
  }
  for (const visibility of ['staff', 'withdrawn']) {
    bank.prepare('UPDATE canonical_paper_publications SET visibility = ? WHERE is_current = 1').run(visibility)
    const deps = { paperAssetsDir: versionedAssets, reader: createPublicationReader(bank) }
    assert(`unbound ${visibility} analyses and samples are hidden`,
      !loadGroupAnalysisTexts(items, deps).size && !loadGroupOfficialModelAnswers(items, deps).size)
  }
  bank.exec("UPDATE canonical_paper_publications SET visibility = 'public'")
  const restricted = { paperAssetsDir: versionedAssets }
  assert('unbound reads require a reader', !loadGroupOfficialModelAnswers(items, restricted).size)
  const fs = (await import('node:fs')).default
  const { syncBuiltinESMExports } = await import('node:module')
  const open = fs.openSync
  const latest = path.join(versionedAssets, paperId, 'latest')
  let swapped = false
  try {
    fs.openSync = function(file, ...args) {
      if (!swapped && file === path.join(latest, 'analyses/writing-analysis-v1.json')) {
        swapped = true
        fs.renameSync(latest, latest + '-old')
        fs.renameSync(path.join(versionedAssets, paperId, 'versions/v1'), latest)
      }
      return open(file, ...args)
    }
    syncBuiltinESMExports()
    const value = loadGroupOfficialModelAnswers(items, { paperAssetsDir: versionedAssets, reader: createPublicationReader(bank),
      canonicalConsumption: { paperId, sourceAssetVersion: 2, publicationDigest: 'digest2' } })
    assert('swap between identity check and open falls back to the bound sample', swapped && value.get('group-writing') === 'Bound sample')
  } finally { fs.openSync = open; syncBuiltinESMExports() }
  bank.close()
} finally {
  rmSync(versionedAssets, { recursive: true, force: true })
}

{
  const root = mkdtempSync(path.join(tmpdir(), 'eqb-teacher-answer-version-'))
  const env = { QUESTION_BANK_DB: path.join(root, 'bank.sqlite'), QUESTION_BANK_PAPER_ASSET_ROOT: root }
  const previous = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]))
  try {
    const archive = path.join(rootDir, 'test-fixtures/paper-canonical/publications/ticket-32-remaining-v1/store')
    cpSync(path.join(archive, 'publication.sqlite'), env.QUESTION_BANK_DB)
    const db = new DatabaseSync(env.QUESTION_BANK_DB)
    db.exec(read('data/sql/schema.sql'))
    ensureCanonicalPublicationDatabaseShape(db)
    Object.assign(process.env, env)
    const { getQuestionGroupDetail } = await import('../server/api.mjs')
    const paperId = 'paper-2024-i'
    const groupId = 'group-2024-i-reading-a'
    const bank = new DatabaseSync(env.QUESTION_BANK_DB, { readOnly: true })
    let canonicalConsumption
    try { canonicalConsumption = createCanonicalConsumerRuntime({ rootDir: archive, db: bank }).load({ paperId, consumerId: 'print_pdf' }) }
    finally { bank.close() }
    const questionIds = ['q-2024-i-021', 'q-2024-i-022', 'q-2024-i-023']
    function publish(assetVersion, answer) {
      const latest = path.join(root, paperId, 'latest')
      const analyses = path.join(root, paperId, 'versions', `v${assetVersion}`, 'analyses')
      mkdirSync(latest, { recursive: true })
      mkdirSync(analyses, { recursive: true })
      const asset = JSON.stringify({
        paper: { paperId, assetVersion },
        content: { blocks: [], groups: { [groupId]: { groupId, groupType: 'reading', questionIds } } },
        answerKey: { answers: Object.fromEntries(questionIds.map(id => [id, { answer }])) },
      })
      writeFileSync(path.join(latest, 'paper-asset.json'), asset)
      writeFileSync(path.join(analyses, '..', 'paper-asset.json'), asset)
      writeFileSync(path.join(analyses, 'reading-choice-analysis-v1.json'), JSON.stringify({
        questions: { [questionIds[0]]: { questionFocus: `Explanation for ${answer}` } },
      }))
    }
    const store = createDraftPaperStore({ getQuestionGroupDetail, openDatabase: () => new DatabaseSync(env.QUESTION_BANK_DB), groupTypeLabels: { reading: '阅读理解' }, paperAssetsDir: root })
    const draft = { title: 'Teacher version test', items: [{ groupId, questionGroup: { groupType: 'reading' } }] }
    const options = { versionType: 'teacher', canonicalConsumption }
    for (const key of ['sourceAssetVersion', 'paperId', 'publicationDigest']) {
      let failure
      try { store.buildDraftPrintHtml(draft, { ...options, canonicalConsumption: { ...canonicalConsumption, [key]: undefined } }) }
      catch (error) { failure = error }
      assert(`selected group with missing ${key} rejects export`, failure?.code === 'PUBLICATION_NOT_FOUND')
    }
    publish(1, 'C')
    cpSync(path.join(archive, paperId, 'versions/v1'), path.join(root, paperId, 'versions/v1'), { recursive: true })
    const html = store.buildDraftPrintHtml(draft, options)
    assert('teacher draft renders the answer and explanation from version 1 together',
      html.includes('【答案】</strong>C</p>') && html.includes('【解析】</strong>Explanation for C'))
    publish(2, 'B')
    assert('real detail keeps committed answer C while version 2 is not committed', getQuestionGroupDetail(groupId).questions[0].answer === 'C')
    db.prepare('UPDATE canonical_paper_publications SET is_current = 0 WHERE paper_id = ?').run(paperId)
    db.prepare(`INSERT INTO canonical_paper_publications (paper_id,version_name,source_asset_version,publication_digest,is_current)
      VALUES (?, 'v2', 2, 'new-digest', 1)`).run(paperId)
    assert('real detail now reads the corrected answer B', getQuestionGroupDetail(groupId).questions[0].answer === 'B')
    const report = { paperId, assetVersion: 1, versionName: 'v1', canonicalPublicationDigest: canonicalConsumption.publicationDigest,
      answerCorrections: { approvalId: 'approval', revisionId: 'revision', bundleDigest: 'bundle', approvedBy: 'owner',
        approvedAt: new Date().toISOString(), declaration: { paperId, corrections: [{ questionId: questionIds[0], correctedAnswer: 'A' }] } } }
    // The copied Canonical store has no ordinary import row until this fixture adds the report.
    db.prepare(`INSERT INTO paper_asset_versions (id, paper_id, asset_version, version_name, version_dir)
      VALUES ('teacher-correction-v1', ?, 1, 'v1', ?)`).run(paperId, path.join(root, paperId, 'versions/v1'))
    db.prepare(`INSERT INTO paper_import_runs (id,paper_id,asset_version,status,publish_report_json) VALUES ('run',?,1,'published',?)`)
      .run(paperId, JSON.stringify(report))
    const pinnedHtml = store.buildDraftPrintHtml(draft, options)
    assert('a concurrent publication leaves the bound teacher answer and analysis on version 1',
      pinnedHtml.includes('【答案】</strong>A</p>') && pinnedHtml.includes('【解析】</strong>Explanation for C'))
    for (const visibility of ['staff', 'withdrawn']) {
      db.prepare("UPDATE canonical_paper_publications SET visibility = ? WHERE paper_id = ? AND version_name = 'v1'").run(visibility, paperId)
      let error
      try { store.buildDraftPrintHtml(draft, options) } catch (caught) { error = caught }
      assert(`teacher cannot export ${visibility} bound version`, error?.code === 'PUBLICATION_NOT_FOUND')
    }
    db.close()
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    rmSync(root, { recursive: true, force: true })
  }
}

/* ───────────────────── 4. Ownership resolution ───────────────────── */
console.log('\n-- 4. Scoped asset ownership --')
const ownershipRoot = mkdtempSync(path.join(tmpdir(), 'eqb-analysis-ownership-'))
const ownershipDb = new DatabaseSync(':memory:')
try {
  function writeOwner(directory, header) {
    const base = path.join(ownershipRoot, directory, 'latest')
    mkdirSync(base, { recursive: true })
    writeFileSync(path.join(base, 'paper-asset.json'), JSON.stringify({
      paper: { paperId: header },
      content: { blocks: [], groups: { reading: { groupId: 'different-nested-key' } } },
    }))
  }
  writeOwner('paper-a', 'paper-a')
  const readOwner = () => offlineGroupOwnership(ownershipDb, ownershipRoot, ['reading']).get('reading')
  const match = readOwner()
  assert('valid match carries asset, group and owning directory',
    match.asset.paper.paperId === 'paper-a' && match.group.groupId === 'different-nested-key' && match.paperId === 'paper-a')
  writeOwner('paper-b', 'paper-b')
  assert('two valid owners fail closed', readOwner().identityConflict === true)
  writeOwner('paper-b', 'wrong-header')
  assert('a wrong owning header poisons the group before detail projection', readOwner().identityConflict === true)
  rmSync(path.join(ownershipRoot, 'paper-b'), { recursive: true })
  assert('removing the conflicting owner restores the valid match', readOwner().paperId === 'paper-a')
} finally {
  ownershipDb.close()
  rmSync(ownershipRoot, { recursive: true, force: true })
}

const apiSource = readApiSource()
assert(
  'paperAssetsDir is injected into the draftPaperStore factory call',
  /createDraftPaperStore\(\{[\s\S]{0,400}paperAssetsDir,[\s\S]{0,400}\}\)/.test(apiSource),
)

/* ───────────────────── 5. draftPaperStore wiring contract ───────────────────── */

console.log('\n-- 5. draftPaperStore wiring contract --')

const draftStoreSource = read('server/draft-paper/draftPaperStore.mjs')
assert(
  'draftPaperStore imports loadGroupAnalysisTexts',
  /import\s*\{[^}]*\bloadGroupAnalysisTexts\b[^}]*\}\s*from '\.\/analysisText\.mjs'/.test(
    draftStoreSource,
  ),
)
assert(
  'draftPaperStore imports loadGroupOfficialModelAnswers',
  /import\s*\{[^}]*\bloadGroupOfficialModelAnswers\b[^}]*\}\s*from '\.\/analysisText\.mjs'/.test(
    draftStoreSource,
  ),
)
assert('draftPaperStore factory accepts paperAssetsDir', /createDraftPaperStore\(\{[^}]*\bpaperAssetsDir,/.test(draftStoreSource))
assert(
  'buildDraftPrintHtml only joins analysis for teacher version',
  /input\.versionType === 'teacher' && paperAssetsDir/.test(draftStoreSource),
)
assert(
  'buildDraftPrintHtml never overwrites an existing (non-empty) explanation',
  /if \(question\.explanation\) continue/.test(draftStoreSource),
)
assert(
  'analysisText.mjs never writes the DB (no db.prepare/UPDATE/INSERT calls)',
  !/\bdb\.(prepare|exec)\(/.test(read('server/draft-paper/analysisText.mjs')),
)

/* ───────────────────── summary ───────────────────── */

console.log(`\nRestart cut ③ verify: ${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
