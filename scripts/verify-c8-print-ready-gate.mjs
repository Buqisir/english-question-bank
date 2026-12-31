#!/usr/bin/env node
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { readApiSource } from './lib/apiSource.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const rootDir = path.resolve(__dirname, '..')

let passed = 0
let failed = 0

function read(relPath) {
  return readFileSync(path.join(rootDir, relPath), 'utf8')
}

function assert(name, condition, details = '') {
  if (condition) {
    passed += 1
    console.log(`PASS ${name}`)
  } else {
    failed += 1
    console.error(`FAIL ${name}${details ? `\n  ${details}` : ''}`)
  }
}

console.log('C8 verify: print-ready gate')

const server = readApiSource()
const draftStore = read('server/draft-paper/draftPaperStore.mjs')

assert('server exports shared isGroupPrintReady gate', /export function isGroupPrintReady\(db,\s*groupId\)/.test(server))
assert('print-ready group type allowlist exists', server.includes('PRINT_READY_GROUP_TYPES'))
for (const type of ['reading', 'cloze', 'seven_choices', 'grammar_cloze', 'writing', 'continuation']) {
  assert(`print-ready allows ${type}`, new RegExp(`'${type}'`).test(server))
}
assert('print-ready explicitly rejects listening', /group\.group_type === 'listening'/.test(server))
assert('print-ready validates unsupported types', /PRINT_READY_GROUP_TYPES\.has/.test(server))
assert('print-ready validates missing questions', server.includes('题组没有小题'))
assert('print-ready validates empty stems', server.includes('存在空题干'))
assert('print-ready validates objective options', server.includes('存在空选项'))
assert('print-ready validates writing material', /group\.group_type === 'writing'[\s\S]{0,220}缺少材料/.test(server))
assert('print-ready validates continuation material', /group\.group_type === 'continuation'[\s\S]{0,220}缺少材料/.test(server))
assert('print-ready validates paper-asset dangling questionIds', server.includes('paper-asset 引用了不存在的小题'))
assert('print-ready validates paper-asset source groups', server.includes('getPaperAssetPrintReady'))
assert('search derives print-ready field canAddToDraftPaper', server.includes('canAddToDraftPaper: printReady.ok'))
assert('search derives draftPaperButtonState', server.includes('draftPaperButtonState'))
assert('search derives currentDraftPaperId', server.includes('currentDraftPaperId: draftContext.currentDraftPaperId'))
assert('search derives printUnavailableReason', server.includes('printUnavailableReason: printReady.ok ? null : printReady.reason'))
// M0-1 user-data split: addGroupToDraftPaper now receives { userDb, bankDb } — the
// print-ready check still runs against the shared bank connection, just renamed.
assert('add group reuses print-ready gate before insert', /const ready = isGroupPrintReady\(bankDb,\s*groupId\)/.test(draftStore))
assert('disabled state comes from print-ready failure', /if \(!printReady\.ok\) return 'disabled'/.test(server))
assert('paper-asset detail feeds draft preview', server.includes('applyPaperAssetToQuestionGroupDetail'))
assert('paper-asset detail maps options into print detail', server.includes('buildQuestionDetailsFromPaperAsset') && server.includes('option?.text'))

// print-form (docs/cuts/print-form/plan.md Must Do 2, owner 必答题拍板
// 2026-07-12 "魔法数字整套删除"): the word-count heuristic this block used to
// pin down (buildPageBreakSuggestions/estimateEnglishWords — 600/700/1000
// magic numbers) is retired outright, replaced by a real pagination-derived
// judgment (derivePageBreakSuggestions/evaluatePageBreakAcrossPages — see
// scripts/verify-print-form.mjs for that contract's own behavioral coverage).
// Assert the retirement is real and clean, not just renamed.
assert('word-count heuristic function is gone', !draftStore.includes('function buildPageBreakSuggestions'))
assert('word-count estimator helper is gone', !draftStore.includes('function estimateEnglishWords'))
assert('no residual magic-number heuristic thresholds (600/700/1000 words) in draftPaperStore.mjs', !/materialWords > 600|estimate > 700|previousEstimate \+ estimate > 1000/.test(draftStore))
assert('real pagination-derived suggestion judgment is present instead', draftStore.includes('function evaluatePageBreakAcrossPages') && draftStore.includes('function derivePageBreakSuggestions'))

// Behavioral gate over the real NCK1 compatibility paper asset. The DOCX
// materialization producer gives Seven Choices, Cloze and Grammar Fill blanks
// an empty stem (the blank number is in the passage), so every such group on a
// materialized paper used to read as「存在空题干」and could not be added to a
// draft. Blank families are identified by their blank; Reading still needs a
// stem, and the option, option bank and material gates stay in force.
async function verifyPrintReadyBehavior() {
  const { mkdtempSync, mkdirSync, rmSync, writeFileSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { DatabaseSync } = await import('node:sqlite')
  const { makeSyntheticNck1DocxFixture } = await import('../test-fixtures/paper-import/nck1-docx-materialization-v1/fixture.mjs')
  const { produceNck1DocxMaterialization } = await import('../server/paper-import/nck1DocxMaterializationProducer.mjs')
  const { buildNck1CompatibilityPaperAsset } = await import('../server/import-review/revisionProjection.mjs')

  const temp = mkdtempSync(path.join(tmpdir(), 'eqb-print-ready-gate-'))
  const assetsRoot = path.join(temp, 'assets')
  process.env.QUESTION_BANK_PAPER_ASSET_ROOT = assetsRoot
  const { isGroupPrintReady, getPrintReadyByGroupId } = await import('../server/api.mjs')
  const db = new DatabaseSync(':memory:')
  try {
    db.exec(`
      CREATE TABLE passages (id TEXT PRIMARY KEY, material_text TEXT, summary TEXT);
      CREATE TABLE question_groups (id TEXT PRIMARY KEY, passage_id TEXT, group_type TEXT, instruction TEXT);
      CREATE TABLE questions (id TEXT PRIMARY KEY, group_id TEXT, stem TEXT);
      CREATE TABLE options (id TEXT PRIMARY KEY, question_id TEXT, content TEXT);
    `)
    const source = makeSyntheticNck1DocxFixture()
    const produced = produceNck1DocxMaterialization({ paperId: source.paperId, documents: source.sourceDocuments })
    const pristine = buildNck1CompatibilityPaperAsset({
      config: { paperId: source.paperId, provenance: { paperName: 'Materialized', source: 'Gate' } },
      materialization: produced.materialization,
      sourceAssetVersion: 1,
    })
    const groupFor = (family) => produced.materialization.groups.find((group) => group.family === family).groupId
    const dbGroupType = { reading: 'reading', 'seven-choices': 'seven_choices', cloze: 'cloze', 'grammar-fill': 'grammar_cloze' }
    const families = Object.keys(dbGroupType)
    // Bank rows mirror publisher.mjs: an empty compatibility stem lands as ''.
    for (const family of families) {
      const groupId = groupFor(family)
      db.prepare('INSERT INTO passages VALUES (?, ?, ?)').run(groupId, 'Canonical source', '')
      db.prepare('INSERT INTO question_groups VALUES (?, ?, ?, ?)').run(groupId, groupId, dbGroupType[family], '')
      for (const questionId of pristine.content.groups[groupId].questionIds) {
        const question = pristine.content.questions[questionId]
        db.prepare('INSERT INTO questions VALUES (?, ?, ?)').run(questionId, groupId, question.stem || '')
        for (const option of question.options || []) {
          db.prepare('INSERT INTO options VALUES (?, ?, ?)').run(`${questionId}-${option.label}`, questionId, option.text)
        }
      }
    }
    const firstQuestion = (asset, family) => asset.content.questions[asset.content.groups[groupFor(family)].questionIds[0]]
    const judge = (mutate, family) => {
      const asset = structuredClone(pristine)
      mutate?.(asset)
      const latest = path.join(assetsRoot, source.paperId, 'latest')
      mkdirSync(latest, { recursive: true })
      writeFileSync(path.join(latest, 'paper-asset.json'), JSON.stringify(asset))
      const single = isGroupPrintReady(db, groupFor(family))
      const batch = getPrintReadyByGroupId(db, [groupFor(family)]).get(groupFor(family))
      assert(`batch and single print-ready agree for ${family}`, JSON.stringify(single) === JSON.stringify(batch),
        `${JSON.stringify(single)} vs ${JSON.stringify(batch)}`)
      return single
    }
    const expectJudgment = (name, actual, expected) => assert(name,
      actual.ok === expected.ok && actual.reason === expected.reason, `got ${JSON.stringify(actual)}`)

    for (const family of ['seven-choices', 'cloze', 'grammar-fill']) {
      assert(`materialized ${family} blanks carry an empty stem`, firstQuestion(pristine, family).stem === '')
      expectJudgment(`materialized ${family} group is print-ready`, judge(null, family), { ok: true, reason: null })
      expectJudgment(`${family} blank outside the group's blank list is rejected`, judge((asset) => {
        firstQuestion(asset, family).blankId = 'blank:bogus'
      }, family), { ok: false, reason: '存在空题干' })
      expectJudgment(`${family} blank without a blankId is rejected when the group lists blanks`, judge((asset) => {
        delete firstQuestion(asset, family).blankId
      }, family), { ok: false, reason: '存在空题干' })
      // Older assets without a blank list keep their numbered stems.
      expectJudgment(`${family} legacy blank with a numbered stem and no blank list is print-ready`, judge((asset) => {
        const group = asset.content.groups[groupFor(family)]
        delete group.blankIds
        for (const questionId of group.questionIds) {
          const question = asset.content.questions[questionId]
          question.stem = String(question.questionNo)
          delete question.blankId
        }
      }, family), { ok: true, reason: null })
    }
    expectJudgment('grammar fill without passage material is rejected', judge((asset) => {
      asset.content.groups[groupFor('grammar-fill')].passage.paragraphs = []
    }, 'grammar-fill'), { ok: false, reason: '题组缺少材料或提示' })
    expectJudgment('legacy grammar fill text still counts as material', judge((asset) => {
      const group = asset.content.groups[groupFor('grammar-fill')]
      group.grammarText = group.passage.paragraphs.map((paragraph) => paragraph.text).join('\n')
      group.passage.paragraphs = []
    }, 'grammar-fill'), { ok: true, reason: null })
    const readingId = groupFor('reading')
    db.prepare('DELETE FROM options WHERE question_id IN (SELECT id FROM questions WHERE group_id = ?)').run(readingId)
    expectJudgment('materialized reading uses asset options even when the bank has none',
      judge(null, 'reading'), { ok: true, reason: null })
    expectJudgment('reading question with an empty stem is still rejected', judge((asset) => {
      firstQuestion(asset, 'reading').stem = '  '
    }, 'reading'), { ok: false, reason: '存在空题干' })
    expectJudgment('cloze blank with an empty option is still rejected', judge((asset) => {
      firstQuestion(asset, 'cloze').options[1].text = ''
    }, 'cloze'), { ok: false, reason: '存在空选项' })
    expectJudgment('seven choices with an empty option bank entry is still rejected', judge((asset) => {
      asset.content.groups[groupFor('seven-choices')].optionBank[0].text = ''
    }, 'seven-choices'), { ok: false, reason: '存在空选项' })
    expectJudgment('cloze without passage material is still rejected', judge((asset) => {
      asset.content.groups[groupFor('cloze')].passage.paragraphs = []
    }, 'cloze'), { ok: false, reason: '题组缺少材料或提示' })

    // Without a paper asset the bank rows decide. Older papers stored the blank
    // number as the stem, so their Cloze rows are not empty-stem rows.
    db.prepare('INSERT INTO passages VALUES (?, ?, ?)').run('legacy-cloze', 'Legacy passage', '')
    db.prepare('INSERT INTO question_groups VALUES (?, ?, ?, ?)').run('legacy-cloze', 'legacy-cloze', 'cloze', '')
    db.prepare('INSERT INTO questions VALUES (?, ?, ?)').run('legacy-cloze-41', 'legacy-cloze', '41')
    db.prepare('INSERT INTO options VALUES (?, ?, ?)').run('legacy-cloze-41-A', 'legacy-cloze-41', 'word')
    expectJudgment('legacy bank-only cloze row with a numbered stem is print-ready',
      isGroupPrintReady(db, 'legacy-cloze'), { ok: true, reason: null })

    // A single binding can select different compatible bytes for current and
    // historical views. The old gate must judge material from the selected bytes.
    const { migrateGroupOwnershipFixture, rebuildGroupOwnershipFixture } = await import('./lib/groupOwnershipFixture.mjs')
    const { invalidateGroupOwnership } = await import('../server/paper-canonical/groupOwnership.mjs')
    const { withPublicationReader } = await import('../server/paper-canonical/visibility.mjs')
    const compatibilityBank = new DatabaseSync(':memory:')
    try {
      compatibilityBank.exec(read('data/sql/schema.sql'))
      const paperId = source.paperId
      const latest = path.join(assetsRoot, paperId, 'latest')
      const archived = path.join(assetsRoot, paperId, 'versions', 'v7')
      mkdirSync(archived, { recursive: true })
      const invalidArchive = structuredClone(pristine)
      firstQuestion(invalidArchive, 'reading').options = []
      writeFileSync(path.join(archived, 'paper-asset.json'), JSON.stringify(invalidArchive))
      writeFileSync(path.join(latest, 'paper-asset.json'), JSON.stringify(pristine))
      const refPath = path.join(latest, 'canonical-paper-publication-ref-v1.json')
      writeFileSync(refPath, JSON.stringify({ paperId, versionName: 'v7', sourceAssetVersion: 1, publicationDigest: 'same-binding' }))
      migrateGroupOwnershipFixture(compatibilityBank, assetsRoot)
      compatibilityBank.exec(`
        INSERT INTO sources (id, source_type) VALUES ('binding', 'other');
        INSERT INTO passages (id, source_id, title, difficulty) VALUES ('binding', 'binding', 'Reading', 'low');
      `)
      compatibilityBank.prepare("INSERT INTO question_groups(id,passage_id,title,group_type,difficulty) VALUES (?,'binding','A','reading','low')").run(readingId)
      compatibilityBank.prepare(`INSERT INTO canonical_paper_publications
        (paper_id,version_name,source_asset_version,publication_digest,is_current)
        VALUES (?,'v7',1,'same-binding',1)`).run(paperId)
      rebuildGroupOwnershipFixture(compatibilityBank, assetsRoot)
      const run = () => withPublicationReader(null, () => { throw new Error('duplicate bank connection') },
        { setHeader() {} }, () => getPrintReadyByGroupId(compatibilityBank, [readingId]).get(readingId))
      expectJudgment('current binding judges complete latest compatibility bytes', await run(), { ok: true, reason: null })
      invalidateGroupOwnership(compatibilityBank)
      writeFileSync(refPath, '{}')
      rebuildGroupOwnershipFixture(compatibilityBank, assetsRoot)
      expectJudgment('same binding falls back to version bytes with empty options', await run(), { ok: false, reason: '存在空选项' })
    } finally { compatibilityBank.close() }
  } finally {
    db.close()
    rmSync(temp, { recursive: true, force: true })
  }
}

await verifyPrintReadyBehavior()

if (failed > 0) {
  console.error(`\nC8 print-ready gate verify FAILED: ${passed} passed, ${failed} failed`)
  process.exit(1)
}

console.log(`\nC8 print-ready gate verify passed: ${passed} passed, 0 failed`)
