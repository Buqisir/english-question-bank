#!/usr/bin/env node
import { assertPaperTextSelectable } from './lib/selectionCoverage.mjs'
import { routePaperBrowseOpenScreen } from './lib/paperBrowseOpenScreenFixture.mjs'
import { migrateGroupOwnershipFixture, rebuildGroupOwnershipFixture } from './lib/groupOwnershipFixture.mjs'
import { invalidateGroupOwnership } from '../server/paper-canonical/groupOwnership.mjs'

import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { draftEditFingerprint } from '../shared/draftEditFingerprint.mjs'
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

import manifestV17 from '../standards/paper-canonical/manifest-v17.json' with { type: 'json' }
import { compileCanonicalPaper } from '../shared/paper-canonical/compiler.mjs'
import {
  projectCanonicalConsumerGroup,
} from '../shared/paper-canonical/consumerProjection.mjs'
import { consumerContractRefs } from '../shared/paper-canonical/consumers.mjs'
import historicalPrint from '../standards/paper-canonical/consumers/print-pdf-v45.json' with { type: 'json' }
import {
  digestJson,
  sha256,
  stableStringify,
  withoutKey,
} from '../shared/paper-canonical/stable.mjs'
import {
  buildCanonicalConsumptionSurfaceData,
} from '../shared/paper-normalization/canonicalPaperGroupSurfaceAdapter.mjs'
import {
  createFileSystemCanonicalPublicationStore,
  loadPaperForConsumption,
  publishCanonicalPaperPublication,
} from '../server/paper-canonical/publication.mjs'
import {
  createCanonicalConsumerRuntime,
} from '../server/paper-canonical/consumerRuntime.mjs'
import {
  grammarFillRhythmForPaperAuthority,
} from '../shared/paper-canonical/grammarFillRhythm.mjs'
import {
  grammarFillBlankRulingForRhythm,
} from '../shared/papersurface/blankRuling.mjs'
import { clozeRhythm } from '../shared/paper-canonical/clozeRhythm.mjs'
import {
  createPaperCanonicalConsumerRoutes,
} from '../server/paper-canonical/consumerRoutes.mjs'
import {
  loadCanonicalGrammarFillPrintChrome,
} from '../server/paper-canonical/grammarFillPrintSourceBinding.mjs'
import {
  immutablePublicationSourceForConsumption,
} from '../server/paper-canonical/publication.mjs'
import {
  loadPublicationBoundSourceAssetRepresentation,
} from '../server/paper-canonical/sourceAssetRepresentation.mjs'
import { createExportImplementation } from '../server/exports/exportImplementation.mjs'
import {
  SOURCE_CAPTURE_ARTIFACT_PATH,
  SOURCE_CAPTURE_AT_REST_PATH,
} from '../server/paper-canonical/sourceCaptureAtRest.mjs'
import { migrateSourceCaptures } from '../server/import-review/sourceCaptureMigration.mjs'
import { createDraftPaperStore } from '../server/draft-paper/draftPaperStore.mjs'
import { buildPrintHtml } from '../server/print-renderer.mjs'
import { applyStudentProductLayout } from '../server/draft-paper/studentProductPdf.mjs'
import './verify-cloze-proportional-v60.mjs'
import { makeClozeGrammarCanonicalReferenceFixture } from '../test-fixtures/paper-canonical/clozeGrammarReferenceFixture.mjs'
import {
  seedConfirmedCanonicalDraftFixture,
} from './lib/canonicalDraftE2eFixture.mjs'
import { makeSyntheticNck1DocxFixture } from '../test-fixtures/paper-import/nck1-docx-materialization-v1/fixture.mjs'
import { produceNck1DocxMaterialization } from '../server/paper-import/nck1DocxMaterializationProducer.mjs'
import { importCanonicalCandidate } from '../shared/paper-canonical/compiler.mjs'
import { materializeNck1CanonicalRequest } from '../server/paper-canonical/nck1MaterializationCanonicalRequest.mjs'
import { buildNck1CompatibilityPaperAsset } from '../server/import-review/revisionProjection.mjs'
import { checkDataRoots } from './lib/checkDataRoots.mjs'

async function assertMaterializedDraftRoutes() {
  const temp = mkdtempSync(path.join(tmpdir(), 'eqb-materialized-draft-'))
  const source = makeSyntheticNck1DocxFixture()
  const produced = produceNck1DocxMaterialization({ paperId: source.paperId, documents: source.sourceDocuments })
  const input = { kind: 'nck1-source-materialization',
    materializationBytes: new TextEncoder().encode(JSON.stringify(produced.materialization)),
    documents: source.sourceDocuments.map(({ documentId, bytes }) => ({ documentId, bytes })), media: [] }
  const { candidate } = importCanonicalCandidate(input)
  const { request } = materializeNck1CanonicalRequest(input, { schemaVersion: 'teacher-confirmation-v1',
    candidateDigest: candidate.candidateDigest, sourceDigest: candidate.source.sha256, confirmed: true })
  try {
    await withActualDraftApi({ fixtureRoot: temp, paperAssetsRoot: path.join(temp, 'assets'), groupIds: [],
      prepareBank(bankDbPath) {
        cpSync('test-fixtures/paper-canonical/publications/ticket-32-remaining-v1/store/paper-2026-i',
          path.join(temp, 'assets', 'paper-2026-i'), { recursive: true })
        const db = new DatabaseSync(bankDbPath)
        try {
          const result = publishCanonicalPaperPublication({ rootDir: path.join(temp, 'assets'), db, request, sourceAssetVersion: 1 })
          assert.equal(result.status, 'published', JSON.stringify(result))
          const latest = path.join(temp, 'assets', source.paperId, 'latest')
          mkdirSync(latest, { recursive: true })
          const compat = buildNck1CompatibilityPaperAsset({
            config: { paperId: source.paperId, provenance: { paperName: 'Materialized', source: 'E2E' } }, materialization: produced.materialization, sourceAssetVersion: 1 })
          const version = path.join(temp, 'assets', source.paperId, 'versions', result.versionName)
          const sealedSource = readFileSync(path.join(version, 'paper-asset.json'))
          writeFileSync(path.join(version, 'canonical/source-asset.bin'), sealedSource)
          for (const directory of [latest, version]) {
            writeFileSync(path.join(directory, 'paper-asset.json'), JSON.stringify(compat))
          }
          db.prepare("INSERT INTO sources (id, source_type, year, region, paper_name, section, file_ref) VALUES (?, 'self_made', 2026, 'E2E', 'Materialized', '整卷', ?)").run(
            source.paperId, `paper-assets/${source.paperId}/versions/v1/paper-asset.json`)
          const runtime = createCanonicalConsumerRuntime({ rootDir: path.join(temp, 'assets'), db })
          const consumption = runtime.load({ paperId: source.paperId, consumerId: 'print_pdf' })
          for (const group of produced.materialization.groups) {
            const detail = mixedDraftDetail(consumption, group.groupId)
            db.prepare("INSERT INTO passages (id, source_id, title, material_text, difficulty) VALUES (?, ?, ?, 'Canonical source', 'medium')").run(group.groupId, source.paperId, group.groupId)
            db.prepare("INSERT INTO question_groups (id, passage_id, group_type, title, default_score, difficulty) VALUES (?, ?, ?, ?, 1, 'medium')").run(group.groupId, group.groupId, detail.groupType === 'sevenChoices' ? 'seven_choices' : detail.groupType, group.groupId)
            for (const [index, q] of detail.questions.entries()) {
              db.prepare("INSERT INTO questions (id, group_id, question_no, question_type, stem, answer, display_order, difficulty) VALUES (?, ?, ?, 'Canonical', ?, 'word', ?, 'medium')").run(q.id, group.groupId, q.questionNo, q.stem || q.id, index + 1)
              for (const o of q.options) db.prepare("INSERT INTO options (id, question_id, label, content, display_order) VALUES (?, ?, ?, ?, 1)").run(`${q.id}-${o.label}`, q.id, o.label, o.content)
            }
          }
        } finally { db.close() }
      },
    }, async ({ baseUrl, draftPaperId, bankDbPath, userDbPath }) => {
      const draftPath = `/api/draft-papers/${draftPaperId}`
      const groupFor = family => produced.materialization.groups.find(group => group.family === family).groupId
      const groupIds = ['grammar-fill', 'application-writing', 'reading'].map(groupFor)
      async function requestDraft(method, pathname, status, body) {
        const response = await fetchPublic(`${baseUrl}${pathname}`, {
          method,
          headers: body ? { 'content-type': 'application/json' } : undefined,
          body: body ? JSON.stringify(body) : undefined,
        })
        const text = await response.text()
        assert.equal(response.status, status, `${method} ${pathname}: ${text}`)
        const payload = JSON.parse(text)
        if (payload.draftPaper) {
          assert.equal(payload.draftPaper.printHtml, '')
          assert(Buffer.byteLength(text) < 100 * 1024, 'fixture drafts fit the lightweight response budget')
          assert(payload.draftPaper.items.every(item => item.id.startsWith('draft-item-')))
        }
        return payload
      }
      let draft
      for (const groupId of groupIds) {
        draft = (await requestDraft('POST', '/api/draft-papers/current/items', 201, { groupId })).draftPaper
      }
      assert.deepEqual(draft.items.map(item => item.groupId), groupIds)
      const moved = draft.items[2]
      const { removed } = await requestDraft('DELETE', `${draftPath}/items/${moved.id}`, 200)
      assert.deepEqual(removed, { itemId: moved.id, groupId: moved.groupId, orderIndex: 3, pageBreakBefore: false })
      const { draftPaper: restored } = await requestDraft('POST', `${draftPath}/items/restore`, 200, {
        groupId: moved.groupId, orderIndex: 1, pageBreakBefore: true,
      })
      assert.deepEqual(restored.items.map(item => item.groupId), [groupIds[2], ...groupIds.slice(0, 2)])
      assert.equal(restored.items[0].pageBreakBefore, true)
      const { draftPaper: sorted } = await requestDraft('PATCH', draftPath, 200, {
        title: 'Renamed canonical draft',
        items: [...restored.items.slice(1), restored.items[0]],
      })
      assert.deepEqual(sorted.items.map(item => item.groupId), groupIds)
      assert.equal(sorted.title, 'Renamed canonical draft')
      assert.deepEqual((await requestDraft('GET', draftPath, 200)).draftPaper, sorted)
      // Materialized Seven Choices and Cloze blanks carry an empty stem, as
      // Grammar Fill does; all three must pass admission and reach Print.
      const blankGroupIds = ['seven-choices', 'cloze'].map(groupFor)
      for (const groupId of blankGroupIds) {
        await requestDraft('POST', '/api/draft-papers/current/items', 201, { groupId })
      }
      const continuationId = groupFor('continuation-writing')
      await requestDraft('POST', '/api/draft-papers/current/items', 201, { groupId: continuationId })
      const historicalGrammarId = 'group-2026-i-grammar-fill'
      const { draftPaper: compatibleGrammar } = await requestDraft('POST', '/api/draft-papers/current/items', 201, {
        groupId: historicalGrammarId,
      })
      const compatibleOrder = [...groupIds, ...blankGroupIds, continuationId, historicalGrammarId]
      assert.deepEqual(compatibleGrammar.items.map(item => item.groupId), compatibleOrder,
        'v45 and the materialized Grammar Fill have compatible print mappings')
      // draft-paper-v2: a mixed-source draft renders once; keep the generous
      // budget for shared CI runners.
      const previewUrl = `${baseUrl}${draftPath}/print-html?product=student`
      const { status: previewStatus, html } = await fetch(previewUrl, { signal: AbortSignal.timeout(180_000) })
        .then(async response => ({ status: response.status, html: await response.text() }))
        .catch(cause => { throw new Error('Mixed-source draft Print HTML request failed', { cause }) })
      assert.equal(previewStatus, 200, html)
      assert(html.includes('data-canonical-blank-id='), 'grammar blanks remain canonical')
      assert(html.includes('Write a short notice for the reading club.'), 'application prompt survives')
      const publishedGroupOrder = [...new Set([...html.matchAll(/data-canonical-group-id="([^"]+)"/g)].map(match => match[1]))]
      assert.deepEqual(publishedGroupOrder, compatibleOrder)
      writeFileSync('/tmp/eqb-materialized-draft-print.html', html)
      if (process.argv.includes('--materialization-draft-only')) {
        const { chromium } = await import('../app/node_modules/playwright/index.mjs')
        const browser = await chromium.launch({ headless: true, channel: 'chromium' })
        try {
          const page = await browser.newPage({ viewport: { width: 1100, height: 1600 } })
          await page.setContent(html, { waitUntil: 'networkidle' })
          await page.screenshot({ path: '/tmp/eqb-materialized-draft-print.png', fullPage: true })
          await page.pdf({ path: '/tmp/eqb-materialized-draft.pdf', format: 'A4' })
        } finally { await browser.close() }
      }
      await requestDraft('POST', '/api/draft-papers/current/items', 201, { groupId: 'group-2026-i-writing-application' })
      const sourceRuntimeDb = new DatabaseSync(bankDbPath)
      const before = new DatabaseSync(userDbPath)
      try {
        const runtime = createCanonicalConsumerRuntime({ rootDir: path.join(temp, 'assets'), db: sourceRuntimeDb })
        const newGroupId = produced.materialization.groups.filter(g => g.family === 'reading')[1].groupId
        const canonical = runtime.load({ paperId: source.paperId, consumerId: 'print_pdf' })
        let fault = 'questions'
        const resolvedOrder = []
        // Bind the real Consumption Plan but corrupt the detail order for the new
        // group. Resolution succeeds, then the shared Print data gate must reject.
        // Snapshot both parents and children because a failed insertion can also
        // shift indices, update timestamps or change which draft is current.
        const failingStore = createDraftPaperStore({
          groupTypeLabels: { reading: '阅读理解' },
          openDatabase: () => new DatabaseSync(bankDbPath),
          openUserDatabase: () => new DatabaseSync(userDbPath),
          getQuestionGroupDetail: id => {
            const detail = mixedDraftDetail(canonical, id)
            if (fault === 'questions' && id === newGroupId) detail.questions.reverse()
            return detail
          },
          selectQuestionGroupCards: (db, _where, ids) => ids.map(id => db.prepare(
            'SELECT id, group_type AS groupType, default_score AS defaultScore FROM question_groups WHERE id = ?').get(id)),
          // Like the cards above, carry no source fields: the item key stays ''.
          selectStoredSourceFields: () => ({}),
          isGroupPrintReady: () => ({ ok: true }),
          paperAssetsDir: path.join(temp, 'assets'),
          resolveCanonicalConsumption: input => {
            resolvedOrder.push(input.items.map(item => item.detail.id))
            const result = runtime.resolveForItems(input)
            if (fault !== 'visible') return result
            return { ...result, visibleStructure: result.visibleStructure.filter(node => node.groupId !== newGroupId) }
          },
        })
        before.prepare("UPDATE draft_papers SET current_marker = 0 WHERE id = ?").run(draftPaperId)
        before.prepare("INSERT INTO draft_papers (id, user_id, title, subject, status, current_marker) VALUES ('other-draft', 'local', 'Other', 'english', 'active', 1)").run()
        const snapshot = () => ({
          drafts: before.prepare('SELECT * FROM draft_papers ORDER BY id').all(),
          items: before.prepare('SELECT * FROM draft_paper_items ORDER BY id').all(),
        })
        // A different current draft and an occupied target expose changes to
        // both the current marker and an existing item's position on failure.
        before.prepare("INSERT INTO draft_papers (id, user_id, title, subject, status, current_marker) VALUES ('mapping-target', 'local', 'Mapping target', 'english', 'active', 0)").run()
        before.prepare("INSERT INTO draft_paper_items (id, draft_paper_id, group_id, order_index) VALUES ('mapping-first', 'mapping-target', ?, 1)").run(groupIds[2])
        const original = snapshot()
        assert.throws(() => failingStore.insertDraftPaperItem('local', 'mapping-target', newGroupId, { insertIndex: 0 }),
          error => error.code === 'CANONICAL_CONSUMPTION_REJECTED' && error.message === `Canonical Print input does not match ${newGroupId}`)
        assert.deepEqual(snapshot(), original, 'mapping rejection rolls back the inserted item and the current marker')
        assert.deepEqual(resolvedOrder.splice(0), [[newGroupId, groupIds[2]]], 'resolve once in inserted order')

        fault = 'visible'
        assert.throws(() => failingStore.restoreDraftPaperItem('local', 'mapping-target', {
          groupId: newGroupId, orderIndex: 1, pageBreakBefore: true,
        }), error => error.code === 'CANONICAL_CONSUMPTION_REJECTED')
        assert.deepEqual(snapshot(), original, 'visible structure rejection rolls back the restored item')
        assert.deepEqual(resolvedOrder.splice(0), [[newGroupId, groupIds[2]]])

        fault = null
        const inserted = failingStore.insertDraftPaperItem('local', 'mapping-target', newGroupId, { insertIndex: 0 })
        assert.deepEqual(inserted.items.map(item => item.groupId), [newGroupId, groupIds[2]])
        assert.deepEqual(resolvedOrder.splice(0), [[newGroupId, groupIds[2]]])
        const reordered = failingStore.updateDraftPaper('local', 'mapping-target', { items: [...inserted.items].reverse() })
        assert.deepEqual(reordered.items.map(item => item.groupId), [groupIds[2], newGroupId])
        assert.deepEqual(resolvedOrder.splice(0), [[groupIds[2], newGroupId]], 'resolve once in saved reorder')

        const applicationId = groupFor('application-writing')
        const newDraft = before.prepare(`
          INSERT INTO draft_papers (id, user_id, title, subject, status, current_marker)
          VALUES (?, 'local', ?, 'english', 'active', ?)
        `)
        const currentItems = '/api/draft-papers/current/items'
        before.exec('UPDATE draft_papers SET current_marker = 0')
        newDraft.run('writing-append', 'Writing append', 1)
        await requestDraft('POST', currentItems, 201, { groupId: continuationId })
        let previous = snapshot()
        const writingOrderError = /Rendered canonical writing Group order is invalid/
        assert.match((await requestDraft('POST', currentItems, 400, { groupId: applicationId })).error, writingOrderError)
        assert.deepEqual(snapshot(), previous, 'reverse writing append rolls back')

        newDraft.run('writing-order', 'Writing order', 0)
        const writingPath = '/api/draft-papers/writing-order'
        const { draftPaper: firstWriting } = await requestDraft('POST', `${writingPath}/items`, 201, { groupId: applicationId })
        previous = snapshot()
        assert.match((await requestDraft('POST', `${writingPath}/items`, 400, {
          groupId: continuationId, insertIndex: 0,
        })).error, writingOrderError)
        assert.deepEqual(snapshot(), previous, 'reverse positioned writing insert rolls back')

        const { draftPaper: bothWriting } = await requestDraft('POST', `${writingPath}/items`, 201, { groupId: continuationId })
        assert.deepEqual(bothWriting.items.map(item => item.groupId), [applicationId, continuationId])
        assert.equal(bothWriting.items[0].id, firstWriting.items[0].id)
        // An unrelated current draft exposes a leaked marker change.
        before.exec("UPDATE draft_papers SET current_marker = 0 WHERE id = 'writing-order'; UPDATE draft_papers SET current_marker = 1 WHERE id = 'writing-append'")
        previous = snapshot()
        assert.match((await requestDraft('PATCH', writingPath, 400, {
          title: 'Should not persist', items: [...bothWriting.items].reverse(),
        })).error, writingOrderError)
        assert.deepEqual(snapshot(), previous, 'reverse writing reorder rolls back order, title and current marker')

        const { draftPaper: crossSourceWriting } = await requestDraft('POST', '/api/draft-papers/writing-append/items', 201, {
          groupId: 'group-2026-i-writing-application',
        })
        assert.deepEqual(crossSourceWriting.items.map(item => item.groupId), [continuationId, 'group-2026-i-writing-application'])

        const historicalGroupId = 'group-2026-i-reading-b'
        const bank = new DatabaseSync(bankDbPath, { enableForeignKeyConstraints: true })
        try {
          bank.prepare('DELETE FROM question_groups WHERE id = ?').run(historicalGroupId)
          const detail = await fetchPublic(`${baseUrl}/api/question-groups/${historicalGroupId}`)
          assert.equal(detail.status, 200, 'published detail remains readable after bank card removal')
          assert.equal((await detail.json()).questionGroup.id, historicalGroupId)
        } finally { bank.close() }
        newDraft.run('history', 'History', 0)
        const historyPath = '/api/draft-papers/history'
        const seedItem = before.prepare(`
          INSERT INTO draft_paper_items (id, draft_paper_id, group_id, order_index)
          VALUES ('draft-item-history', 'history', ?, 1)
        `)
        seedItem.run(historicalGroupId)
        const { draftPaper: history } = await requestDraft('GET', historyPath, 200)
        assert.equal(history.items[0].groupMissing, true)
        const { draftPaper: renamed } = await requestDraft('PATCH', historyPath, 200, { title: 'Renamed history' })
        assert.equal(renamed.title, 'Renamed history')
        assert.deepEqual(renamed.items, history.items)
        assert.equal(before.prepare("SELECT current_marker FROM draft_papers WHERE id = 'history'").get().current_marker, 1)

        previous = snapshot()
        assert.match((await requestDraft('POST', `${writingPath}/items`, 400, { groupId: historicalGroupId })).error, /questionGroupId not found/)
        assert.deepEqual(snapshot(), previous, 'asset-only detail does not admit a new bank item')
        const { draftPaper: emptyHistory } = await requestDraft('DELETE', `${historyPath}/items/draft-item-history`, 200)
        assert.deepEqual(emptyHistory.items, [])

        seedItem.run('missing-historical-group')
        previous = snapshot()
        assert.match((await requestDraft('PATCH', historyPath, 400, { title: 'Unavailable history' })).error, /questionGroupId not found/)
        assert.deepEqual(snapshot(), previous, 'missing detail still rejects edits')
        const { draftPaper: repairedHistory } = await requestDraft('DELETE', `${historyPath}/items/draft-item-history`, 200)
        assert.deepEqual(repairedHistory.items, [])

        // The archived v43 publication is readable, but its historical rule
        // cannot supply the bottom alignment required by the Print renderer.
        const historicalBank = new DatabaseSync(bankDbPath)
        try {
          const ref = historicalBank.prepare(`
            SELECT paper_id AS paperId, version_name AS versionName,
                   source_asset_version AS sourceAssetVersion, publication_digest AS publicationDigest
            FROM canonical_paper_publications WHERE paper_id = 'paper-2026-i' AND version_name = 'v2'
          `).get()
          assert(ref)
          invalidateGroupOwnership(historicalBank)
          historicalBank.exec(`
            UPDATE canonical_paper_publications SET is_current = (version_name = 'v2')
            WHERE paper_id = 'paper-2026-i';
            UPDATE sources SET file_ref = replace(file_ref, '/versions/v4/', '/versions/v2/')
            WHERE file_ref LIKE 'paper-assets/paper-2026-i/%';
          `)
          writeFileSync(path.join(temp, 'assets', ref.paperId, 'latest', 'canonical-paper-publication-ref-v1.json'), JSON.stringify(ref))
          rebuildGroupOwnershipFixture(historicalBank, path.join(temp, 'assets'))
          assert.equal(runtime.load({ paperId: ref.paperId, consumerId: 'print_pdf' }).authorityRef.manifestVersion, '43')
        } finally { historicalBank.close() }

        newDraft.run('grammar-mapping', 'Grammar mapping', 0)
        const grammarPath = '/api/draft-papers/grammar-mapping'
        const { draftPaper: grammarDraft } = await requestDraft('POST', `${grammarPath}/items`, 201, { groupId: groupIds[0] })
        before.exec("UPDATE draft_papers SET current_marker = 0 WHERE id = 'grammar-mapping'; UPDATE draft_papers SET current_marker = 1 WHERE id = 'history'")
        previous = snapshot()
        const rulingError = /Grammar Fill blank ruling requires a bound bottom-rule authority/
        assert.match((await requestDraft('POST', `${grammarPath}/items`, 400, {
          groupId: historicalGrammarId, insertIndex: 0, pageBreakBefore: true,
        })).error, rulingError)
        assert.deepEqual(snapshot(), previous, 'rejected grammar mapping preserves order, page break and current marker')
        assert.match((await requestDraft('POST', `${grammarPath}/items/restore`, 400, {
          groupId: historicalGrammarId, orderIndex: 1, pageBreakBefore: true,
        })).error, rulingError)
        assert.deepEqual(snapshot(), previous, 'rejected historical grammar restore rolls back')
        assert.match((await requestDraft('POST', `${grammarPath}/items/${grammarDraft.items[0].id}/replace`, 400, {
          targetGroupId: historicalGrammarId,
          replacementItemId: `draft-item-${randomUUID()}`,
          expectedFingerprint: draftEditFingerprint(grammarDraft),
        })).error, rulingError)
        assert.deepEqual(snapshot(), previous, 'atomic replacement preserves the old item and marker when the bound historical authority rejects it')

      } finally {
        before.close()
        sourceRuntimeDb.close()
      }
    })
    console.log('PASS materialized grammar, application and reading draft HTTP routes')
  } finally { rmSync(temp, { recursive: true, force: true }) }
}

if (process.argv.includes('--materialization-draft-only')) {
  await assertMaterializedDraftRoutes()
  process.exit(0)
}

const fixture = makeClozeGrammarCanonicalReferenceFixture()
const compilation = compileCanonicalPaper(fixture.request)
assert.equal(compilation.disposition, 'ready')
const asset = JSON.parse(new TextDecoder().decode(fixture.sourceAsset))
const clozeAnalysis = JSON.parse(readFileSync(
  'test-fixtures/retired-paper-assets/paper-2026-i/latest/analyses/cloze-analysis-v1.json',
  'utf8',
))
const grammarFillAnalysisPath =
  'test-fixtures/retired-paper-assets/paper-2026-i/latest/analyses/grammar-fill-analysis-v1.json'
const grammarFillAnalysisBytes = readFileSync(grammarFillAnalysisPath)
const grammarFillAnalysis = JSON.parse(grammarFillAnalysisBytes)
const officialAnswers = JSON.parse(readFileSync(
  'test-fixtures/paper-import/paper-2026-i-canonical-pilot/answer-key.json',
  'utf8',
))

function grammarFillExplanation(entry) {
  return [
    entry?.reason ? `【${entry.answer}】${entry.reason}` : '',
  ].filter(Boolean).join('\n')
}

function exportItem(groupId) {
  const group = asset.content.groups[groupId]
  return {
    detail: {
      id: groupId,
      paperId: asset.paper.paperId,
      title: group.title,
      source: asset.paper.title,
      groupType: group.groupType === 'grammarFill' ? 'grammar_cloze' : group.groupType,
      passage: {
        title: group.title,
        materialText: group.passage.paragraphs.map((paragraph) => paragraph.text).join('\n'),
      },
      questions: group.questionIds.map((questionId) => {
        const question = asset.content.questions[questionId]
        const grammarFillEntry =
          group.groupType === 'grammarFill'
            ? grammarFillAnalysis.blanks[questionId]
            : null
        return {
          id: questionId,
          questionNo: String(question.questionNo),
          stem: question.stem ?? '',
          answer:
            group.groupType === 'grammarFill'
              ? officialAnswers.answers[questionId].answer
              : 'teacher supplement',
          explanation:
            group.groupType === 'grammarFill'
              ? grammarFillExplanation(grammarFillEntry)
              : 'teacher explanation',
          note: '',
          options: (question.options || []).map((option) => ({
            label: option.label,
            content: option.text,
          })),
        }
      }),
    },
    score: 1.5,
    sectionTitle: '',
    note: '',
  }
}

const items = [
  exportItem('group-2026-i-cloze'),
  exportItem('group-2026-i-grammar-fill'),
]
const blocks = items.map((item) => ({
  type: 'question_group',
  questionGroupId: item.detail.id,
  score: 1.5,
}))
const provisionActualArtifacts = process.argv.includes('--actual-artifacts')
const artifactProof = {}
const EXPECTED_FOUR_COLUMN_STARTS_PT = [0, 110.5, 214.6, 319.25]

async function readBrowserColumnStarts(page, rowSelector, optionSelector) {
  return page.locator(rowSelector).evaluateAll((rows, childSelector) =>
    rows.map((row) => {
      const root = row.getBoundingClientRect()
      const question = row.closest('.ps-question, .question').getBoundingClientRect()
      if (Math.abs(root.right - question.right) > 1) {
        throw new Error('Cloze option tracks must fill the actual passage width')
      }
      const scale = root.width / parseFloat(getComputedStyle(row).width)
      if (Math.abs((root.left - question.left) / scale * 0.75 - 17.3) > 0.1) {
        throw new Error('Cloze A must retain the fixed 17.3pt question-label advance')
      }
      // Compare reference proportions, not fixed points: the qnum retains
      // its advance while the remaining 420.9 reference points fill the row.
      return [...row.querySelectorAll(childSelector)].map((option) =>
        (option.getBoundingClientRect().x - root.x) / root.width * 420.9)
    }), optionSelector)
}

function assertBrowserColumnGates(rows, label, { anchorColumn = 0 } = {}) {
  assert.equal(rows.length, 15, `${label}: all 15 Cloze rows render`)
  for (const [rowIndex, starts] of rows.entries()) {
    assert.equal(starts.length, 4, `${label}: row ${rowIndex + 1} has A-D`)
    starts.forEach((start, column) => {
      if (anchorColumn !== 0 && column === 0) return
      const normalizedStart = start - starts[anchorColumn]
      const normalizedExpected =
        EXPECTED_FOUR_COLUMN_STARTS_PT[column]
        - EXPECTED_FOUR_COLUMN_STARTS_PT[anchorColumn]
      assert.equal(
        Math.abs(normalizedStart - normalizedExpected) <= 1,
        true,
        `${label}: row ${rowIndex + 1} column ${column + 1} stays within 1pt `
        + `(actual ${normalizedStart.toFixed(3)}, expected ${normalizedExpected})`,
      )
    })
  }
  for (let column = 0; column < 4; column += 1) {
    if (anchorColumn !== 0 && column === 0) continue
    const starts = rows.map((row) => row[column] - row[anchorColumn])
    assert.equal(
      Math.max(...starts) - Math.min(...starts) <= 0.5,
      true,
      `${label}: column ${column + 1} spread stays within 0.5pt`,
    )
  }
}

async function waitForPaperBrowseRejection(page, pattern) {
  await page.waitForFunction(
    ({ source, flags }) => {
      const reason = document.querySelector('.paper-browse-error')?.getAttribute('data-error-reason') || ''
      return new RegExp(source, flags).test(reason)
    },
    { source: pattern.source, flags: pattern.flags },
    { timeout: 30000 },
  )
}

async function assertActualPaperBrowseBoundary({
  readyConsumption,
  legacyConsumption,
  invalidConsumption,
  browserAssetSource = asset,
  onReady = null,
  outputDir = null,
  verifyRejection = true,
}) {
  const browserAsset = structuredClone(browserAssetSource)
  const readyGroupIds = new Set(
    readyConsumption.selections.flatMap((selection) => selection.groupIds),
  )
  const familyGroupType = {
    reading: 'reading',
    'seven-choices': 'sevenChoices',
    cloze: 'cloze',
    'grammar-fill': 'grammarFill',
    'application-writing': 'writing',
    'continuation-writing': 'writing',
  }
  const sourceGroups = Object.values(browserAsset.content.groups)
  const alignedGroups = Object.fromEntries(
    Object.entries(browserAsset.content.groups).filter(
      ([groupId, group]) =>
        group.groupType === 'listening' && readyGroupIds.has(groupId),
    ),
  )
  for (const selection of readyConsumption.selections) {
    for (const groupId of selection.groupIds) {
      const template = browserAsset.content.groups[groupId]
        || sourceGroups.find((group) =>
          group.groupType === familyGroupType[selection.familyContractId])
      assert.ok(template, `browser fixture has ${selection.familyContractId}`)
      alignedGroups[groupId] = {
        ...structuredClone(template),
        groupId,
      }
    }
  }
  browserAsset.content.groups = alignedGroups
  browserAsset.content.blocks = browserAsset.content.blocks.filter(
    (block) =>
      block.type !== 'group'
      || browserAsset.content.groups[block.groupId],
  )
  const sourceBlockGroupIds = new Set(
    browserAsset.content.blocks
      .filter((block) => block.type === 'group')
      .map((block) => block.groupId),
  )
  for (const groupId of readyGroupIds) {
    if (!sourceBlockGroupIds.has(groupId)) {
      browserAsset.content.blocks.push({ type: 'group', groupId })
    }
  }
  const browserGroupIds = new Set(
    Object.keys(browserAsset.content.groups),
  )
  const consumptionForBrowserAsset = (input) => {
    const next = structuredClone(input)
    if (!Array.isArray(next.selections)) return next
    next.selections = next.selections
      .map((selection) => ({
        ...selection,
        groupIds: selection.groupIds.filter((groupId) =>
          browserGroupIds.has(groupId)),
        ...(selection.projectedOccurrences
          ? {
              projectedOccurrences: selection.projectedOccurrences.filter(
                (occurrence) => browserGroupIds.has(occurrence.groupId),
              ),
            }
          : {}),
      }))
      .filter((selection) => selection.groupIds.length > 0)
    return next
  }
  const vite = await import('../app/node_modules/vite/dist/node/index.js')
  const viteServer = await vite.createServer({
    root: path.resolve('app'),
    server: { host: '127.0.0.1', port: 0 },
  })
  await viteServer.listen()
  const appUrl = viteServer.resolvedUrls?.local?.[0]
  assert.ok(appUrl, 'Vite exposes the PaperBrowse QA mount')

  const playwright = await import('../app/node_modules/playwright/index.js')
  const browser = await playwright.default.chromium.launch({ headless: true, channel: 'chromium' })
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } })
    let consumption = readyConsumption
    let successfulAnalysisResponses = 0
    let resolveSuccessfulAnalyses
    const successfulAnalyses = new Promise((resolve) => {
      resolveSuccessfulAnalyses = resolve
    })
    const markSuccessfulAnalysis = () => {
      successfulAnalysisResponses += 1
      if (successfulAnalysisResponses === 2) resolveSuccessfulAnalyses()
    }
    await routePaperBrowseOpenScreen(page, () => ({
      consumption: consumptionForBrowserAsset(consumption),
      asset: browserAsset,
    }))
    await page.route('**/paper-assets/**/analyses/**', (route) =>
      route.fulfill({ status: 404, body: '' }))
    await page.route('**/paper-assets/**/analyses/cloze-analysis-v1.json', (route) => {
      markSuccessfulAnalysis()
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(clozeAnalysis),
      })
    })
    await page.route('**/paper-assets/**/analyses/grammar-fill-analysis-v1.json', (route) => {
      markSuccessfulAnalysis()
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(grammarFillAnalysis),
      })
    })
    await page.route('**/paper-assets/**/figures/**', (route) =>
      route.fulfill({ status: 404, body: '' }))

    const qaUrl = new URL('canonical-consumption-qa.html', appUrl)
    qaUrl.searchParams.set('paperId', fixture.source.paperId)
    qaUrl.searchParams.set('lecture', '1')
    qaUrl.searchParams.set('focusGroupId', 'group-2026-i-cloze')
    qaUrl.searchParams.set('questionId', 'q-2026-i-041')
    await page.goto(qaUrl.href)
    try {
      // 整卷页面要先编译再挂上题号。全量包并行时 30 秒不够，页面还是空的。
      await page.locator('[data-paper-question-id]').first().waitFor({ timeout: 90_000 })
    } catch (error) {
      throw new Error(
        `PaperBrowse did not mount canonical Cloze/Grammar: ${
          (await page.locator('body').innerText()).slice(0, 500)
        }`,
        { cause: error },
      )
    }
    await successfulAnalyses
    await assertPaperTextSelectable(page, 'cloze and grammar fill')
    await page.getByText(
      clozeAnalysis.blanks['q-2026-i-041'].correctFit.reason,
      { exact: true },
    ).waitFor({ timeout: 30_000 })
    assert.equal(
      successfulAnalysisResponses,
      2,
      'actual lecture mode consumes successful Cloze and Grammar Analysis responses',
    )
    assert.equal(
      await page.locator(
        '[data-paper-browse-anchor="group-2026-i-cloze"] [data-paper-question-id]',
      ).count(),
      15,
      'actual lecture-mode PaperBrowsePage renders every Cloze question',
    )
    for (const groupId of [
      'group-2026-i-cloze',
      'group-2026-i-grammar-fill',
    ]) {
      assert.equal(
        await page.locator(`[data-paper-browse-anchor="${groupId}"]`).count(),
        1,
        `actual PaperBrowsePage mounts ${groupId}`,
      )
    }
    assert.equal(
      await page.locator(
        '[data-paper-browse-anchor="group-2026-i-cloze"] [data-canonical-placement-signature]',
      ).count(),
      15,
      'successful Analysis preserves every canonical Cloze placement signature',
    )
    assertBrowserColumnGates(
      await readBrowserColumnStarts(
        page,
        '.ps-question-options-inline--four_columns',
        '.ps-question-options-inline-item',
      ),
      'Screen',
    )
    // The check above covers the real reading zoom. Historical 1px ruling and
    // paper geometry comparisons below require a controlled 100% proof scale:
    // Chromium snaps a 1px border to 0.8 CSS px when rendered at 125% zoom.
    await page.addStyleTag({ content: '.paper-browse-zoom { zoom: 1; }' })
    assert.equal(await page.locator('.paper-browse-zoom').evaluate(
      (node) => getComputedStyle(node).zoom,
    ), '1', 'historical geometry is measured at 100% paper scale')
    assertBrowserColumnGates(
      await readBrowserColumnStarts(
        page,
        '.ps-question-options-inline--four_columns',
        '.ps-question-options-inline-item',
      ),
      'Screen at 100%',
    )
    if (onReady) await onReady(page)

    const grammarQaUrl = new URL(qaUrl)
    grammarQaUrl.searchParams.set('focusGroupId', 'group-2026-i-grammar-fill')
    grammarQaUrl.searchParams.set('questionId', 'q-2026-i-056')
    await page.goto(grammarQaUrl.href)
    await page.getByText(
      grammarFillAnalysis.blanks['q-2026-i-056'].reason,
      { exact: true },
    ).waitFor()
    assert.equal(
      successfulAnalysisResponses,
      4,
      'actual lecture mode mounts both successful Analysis models',
    )
    if (outputDir) {
      writeFileSync(path.join(outputDir, 'screen.html'), await page.content())
      await page.screenshot({
        path: path.join(outputDir, 'screen.png'),
        fullPage: true,
      })
      await page.pdf({
        path: path.join(outputDir, 'screen.pdf'),
        format: 'A4',
        printBackground: true,
      })
    }

    if (verifyRejection) {
      consumption = legacyConsumption
      await page.goto(qaUrl.href)
      // 拒绝原因不再显示给老师，原文挂在出错区的 data-error-reason 上。
      await waitForPaperBrowseRejection(
        page,
        /whole-family selection|Family cloze has no unambiguous whole-family selection/,
      )
      assert.equal(
        await page.locator(
          '[data-paper-browse-anchor="group-2026-i-cloze"] [data-paper-question-id]',
        ).count(),
        0,
        'a caller-supplied legacy Screen plan exposes no question output',
      )

      consumption = invalidConsumption
      await page.reload()
      await waitForPaperBrowseRejection(
        page,
        /partial or ambiguous|Canonical visible structure is invalid/,
      )
      assert.equal(
        await page.locator('[data-paper-question-id]').count(),
        0,
        'actual PaperBrowsePage exposes no partial paper after plan rejection',
      )
    }
  } finally {
    await browser.close()
    await viteServer.close()
  }
}

async function availablePort() {
  const net = await import('node:net')
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      server.close((error) => {
        if (error) reject(error)
        else resolve(address.port)
      })
    })
  })
}

async function waitForHttp(url, child, timeoutMs = 20_000) {
  const startedAt = Date.now()
  while (Date.now() - startedAt < timeoutMs) {
    if (child.exitCode !== null) {
      throw new Error(`API exited before readiness (${child.exitCode}): ${child.output}`)
    }
    try {
      const response = await fetch(url)
      if (response.status) return
    } catch {
      // Keep waiting for the real API process.
    }
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  throw new Error(`Timed out waiting for ${url}\n${child.output}`)
}

function seedDraftRows(userDbPath, groupIds = items.map((item) => item.detail.id)) {
  const userId = 'local'
  const draftPaperId = 'draft-paper-canonical-reference'
  const userDb = new DatabaseSync(userDbPath)
  userDb.prepare(`
    INSERT INTO draft_papers (
      id, user_id, title, subject, status, current_marker,
      created_at, updated_at
    ) VALUES (?, ?, ?, 'english', 'active', 1, datetime('now'), datetime('now'))
  `).run(draftPaperId, userId, 'Canonical Draft Paper Reference')
  const insertItem = userDb.prepare(`
    INSERT INTO draft_paper_items (
      id, draft_paper_id, group_id, source_paper_id, order_index,
      page_break_before, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, 0, datetime('now'), datetime('now'))
  `)
  for (const [index, groupId] of groupIds.entries()) {
    insertItem.run(
      `draft-item-${index + 1}`,
      draftPaperId,
      groupId,
      fixture.source.paperId,
      index + 1,
    )
  }
  userDb.close()
  return { userId, draftPaperId }
}

function setCanonicalReference(bankDbPath, reference, { bindSeededSource = false } = {}) {
  const bankDb = new DatabaseSync(bankDbPath, { timeout: 10_000 })
  bankDb.exec(`
    CREATE TABLE IF NOT EXISTS canonical_paper_publications (
      paper_id TEXT NOT NULL,
      version_name TEXT NOT NULL,
      source_asset_version INTEGER NOT NULL,
      publication_digest TEXT NOT NULL,
      is_current INTEGER NOT NULL DEFAULT 0 CHECK (is_current IN (0, 1)),
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (paper_id, version_name),
      UNIQUE (paper_id, source_asset_version, publication_digest)
    );
    DELETE FROM canonical_paper_publications;
  `)
  if (reference) {
    bankDb.prepare(`
      INSERT INTO canonical_paper_publications (
        paper_id, version_name, source_asset_version, publication_digest, is_current
      ) VALUES (?, ?, ?, ?, 1)
    `).run(
      reference.paperId,
      reference.versionName,
      reference.sourceAssetVersion,
      reference.publicationDigest,
    )
    if (bindSeededSource) {
      bankDb.prepare('UPDATE sources SET file_ref = ? WHERE id = ?').run(
        `paper-assets/${reference.paperId}/versions/${reference.versionName}/paper-asset.json`,
        `source-e2e-${reference.paperId}`,
      )
    }
  }
  bankDb.close()
}

async function withActualDraftApi({
  fixtureRoot,
  paperAssetsRoot,
  canonicalReference,
  groupIds,
  prepareBank,
}, callback) {
  mkdirSync(fixtureRoot, { recursive: true })
  const bankDbPath = path.join(fixtureRoot, 'question-bank.sqlite')
  const userDbPath = path.join(fixtureRoot, 'user-data.sqlite')
  seedConfirmedCanonicalDraftFixture({
    repositoryRoot: path.resolve('.'),
    bankDbPath,
    copyPaperAssets: false,
  })
  if (prepareBank) prepareBank(bankDbPath)
  else setCanonicalReference(bankDbPath, canonicalReference, { bindSeededSource: true })
  const ownershipDb = new DatabaseSync(bankDbPath)
  try { migrateGroupOwnershipFixture(ownershipDb, paperAssetsRoot) } finally { ownershipDb.close() }
  const port = await availablePort()
  const baseUrl = `http://127.0.0.1:${port}`
  const child = spawn('node', ['server/api.mjs'], {
    cwd: path.resolve('.'),
    env: {
      ...process.env, ...checkDataRoots(fixtureRoot),
      QUESTION_BANK_API_PORT: String(port),
      QUESTION_BANK_DB: bankDbPath,
      QUESTION_BANK_PAPER_ASSET_ROOT: paperAssetsRoot,
      QUESTION_BANK_USER_SPACE_ROOT: path.join(fixtureRoot, 'user-space'),
      QUESTION_BANK_IMPORT_OPS_ROOT: path.join(fixtureRoot, 'import-ops'),
      QUESTION_BANK_IMPORT_OPS_DB: path.join(fixtureRoot, 'import-review.sqlite'),
      QUESTION_BANK_BLOB_ROOT: path.join(fixtureRoot, 'blobs'),
      USER_DATA_DB: userDbPath,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  child.output = ''
  child.stdout.on('data', (chunk) => { child.output += chunk.toString() })
  child.stderr.on('data', (chunk) => { child.output += chunk.toString() })
  try {
    await waitForHttp(`${baseUrl}/api/health`, child)
    const draft = seedDraftRows(userDbPath, groupIds)
    await callback({ baseUrl, bankDbPath, userDbPath, ...draft })
  } finally {
    child.kill('SIGTERM')
    const closed = new Promise((resolve) => {
      if (child.exitCode !== null) resolve()
      else child.once('close', resolve)
    })
    const exited = await Promise.race([
      closed.then(() => true),
      new Promise((resolve) => setTimeout(() => resolve(false), 3_000)),
    ])
    if (!exited) {
      child.kill('SIGKILL')
      await closed
    }
  }
}

async function readHttpResponse(response) {
  const contentType = response.headers.get('content-type') || ''
  if (contentType.includes('application/json')) {
    return { status: response.status, json: await response.json(), body: null }
  }
  return {
    status: response.status,
    json: null,
    body: Buffer.from(await response.arrayBuffer()),
  }
}

function fetchPublic(url, options = {}) {
  return fetch(url, {
    ...options,
    signal: AbortSignal.timeout(30_000),
  })
}

// DP2-SPEC-3: draft products number Questions from 1 in draft order, so the
// caller names where the 15 Cloze qnums sit in its draft.
function readPdfColumnStarts(pdfBytes, outputRoot, label, [firstClozeNo, lastClozeNo]) {
  const pdfPath = path.join(outputRoot, `${label.replaceAll(' ', '-')}.pdf`)
  const bboxPath = `${pdfPath}.bbox.html`
  writeFileSync(pdfPath, pdfBytes)
  execFileSync('pdftotext', ['-bbox', pdfPath, bboxPath])
  const source = readFileSync(bboxPath, 'utf8')
  const pageWidths = [...source.matchAll(/<page width="([^"]+)"/g)]
    .map((match) => Number(match[1]))
  const words = source.split(/<page\b[^>]*>/).slice(1).flatMap(
    (pageSource, page) => [...pageSource.matchAll(
      /<word xMin="([^"]+)" yMin="([^"]+)" xMax="[^"]+" yMax="[^"]+">([^<]+)<\/word>/g,
    )].map((match) => {
      const combined = match[3].match(/^(?:([0-9]+)\.)?([A-D])\.$/)
      return {
        page,
        x: Number(match[1]),
        y: Number(match[2]),
        text: match[3],
        questionNo: combined?.[1] || match[3].match(/^([0-9]+)\.$/)?.[1] || null,
        label: combined?.[2] || null,
      }
    }),
  )
  const optionWords = words.filter((word) => word.label)
  const rows = []
  const questionStarts = []
  const clozeQuestions = words.filter((word) =>
    Number(word.questionNo) >= firstClozeNo && Number(word.questionNo) <= lastClozeNo,
  )
  assert.equal(clozeQuestions.length, 15, `${label}: all 15 Cloze qnums render`)
  for (const question of clozeQuestions) {
    const candidate = optionWords.filter((word) =>
      word.page === question.page && Math.abs(word.y - question.y) <= 0.5,
    ).sort((left, right) => left.x - right.x)
    assert.deepEqual(
      candidate.map((word) => word.label),
      ['A', 'B', 'C', 'D'],
      `${label}: question ${question.questionNo} retains its A-D option labels`,
    )
    const firstOptionStart = candidate[0].questionNo
      ? question.x + clozeRhythm.horizontalChoiceGeometry.rendererMapping.questionLabelWidthPt
      : candidate[0].x
    assert.equal(
      Math.abs(
        firstOptionStart
        - question.x
        - clozeRhythm.horizontalChoiceGeometry.rendererMapping.questionLabelWidthPt,
      ) <= 1,
      true,
      `${label}: qnum box meets the A anchor with no added layout gap (actual ${firstOptionStart - question.x})`,
    )
    questionStarts.push(question.x)
    // The current question-paper products have symmetric 20mm side margins.
    assert.equal(Math.abs(question.x - 20 * 72 / 25.4) <= 0.5, true,
      `${label}: question labels start at the product's 20mm margin`)
    const optionWidthPt = pageWidths[question.page] - 40 * 72 / 25.4 - 17.3
    rows.push([firstOptionStart, ...candidate.slice(1).map((word) => word.x)]
      .map((x) => (x - firstOptionStart) / optionWidthPt * 420.9))
  }
  assert.equal(
    Math.max(...questionStarts) - Math.min(...questionStarts) <= 0.5,
    true,
    `${label}: all Cloze question labels share the passage left boundary`,
  )
  assertBrowserColumnGates(rows, label, { anchorColumn: 1 })
}

async function assertRejectedPhysicalRoutes({ baseUrl, draftPaperId, label }) {
  for (const request of [
    {
      method: 'GET',
      path: `/api/draft-papers/${draftPaperId}/print-html?product=student`,
    },
    {
      method: 'GET',
      path: `/api/draft-papers/${draftPaperId}/pagination?versionType=student`,
    },
    {
      method: 'POST',
      path: `/api/draft-papers/${draftPaperId}/print-pdf`,
      body: { product: 'student' },
    },
  ]) {
    const response = await fetchPublic(`${baseUrl}${request.path}`, {
      method: request.method,
      headers: request.body ? { 'content-type': 'application/json' } : undefined,
      body: request.body ? JSON.stringify(request.body) : undefined,
    })
    const result = await readHttpResponse(response)
    assert.equal(
      response.ok,
      false,
      `${label}: ${request.method} ${request.path} rejects before exposure`,
    )
    assert.equal(result.body, null, `${label}: no HTML or PDF artifact escapes`)
    assert.equal(
      result.json?.paginatedHtml,
      undefined,
      `${label}: no paginated artifact escapes`,
    )
  }
}

async function assertActualDraftPrintPdfBoundary({
  rootDir,
  paperAssetsRoot,
  canonicalReference,
  partialPaperAssetsRoot,
  partialReference,
  corruptPaperAssetsRoot,
}) {
  await withActualDraftApi({
    fixtureRoot: path.join(rootDir, 'actual-http-ready'),
    paperAssetsRoot,
    canonicalReference,
  }, async ({ baseUrl, bankDbPath, draftPaperId }) => {
    const preview = await fetchPublic(
      `${baseUrl}/api/draft-papers/${draftPaperId}/print-html?product=student`,
    )
    const previewHtml = await preview.text()
    assert.equal(
      preview.status,
      200,
      `real HTTP draft Print preview succeeds: ${previewHtml}`,
    )

    const paginationResponse = await fetchPublic(
      `${baseUrl}/api/draft-papers/${draftPaperId}/pagination?versionType=student`,
    )
    const pagination = await paginationResponse.json()
    assert.equal(paginationResponse.status, 200, 'real HTTP pagination succeeds')
    const playwright = await import('../app/node_modules/playwright/index.js')
    const browser = await playwright.default.chromium.launch({ headless: true, channel: 'chromium' })
    try {
      const page = await browser.newPage()
      await page.setContent(previewHtml, { waitUntil: 'load' })
      assert.equal(await page.locator('.pagedjs_pages [data-canonical-placement-signature]').count(),
        15, 'real product Print preview carries every placement on rendered pages, not the inert source template')
      await page.setContent(pagination.paginatedHtml, { waitUntil: 'load' })
      assertBrowserColumnGates(
        await readBrowserColumnStarts(
          page,
          '.canonical-options--four_columns',
          ':scope > span',
        ),
        'Draft pagination HTML',
      )
    } finally {
      await browser.close()
    }

    const pdfResponse = await fetchPublic(
      `${baseUrl}/api/draft-papers/${draftPaperId}/print-pdf`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ product: 'student' }),
      },
    )
    const pdfBytes = Buffer.from(await pdfResponse.arrayBuffer())
    assert.equal(pdfResponse.status, 200, 'real HTTP draft PDF succeeds')
    assert.equal(pdfBytes.subarray(0, 4).toString(), '%PDF')
    // Draft order: Cloze, Grammar Fill.
    readPdfColumnStarts(pdfBytes, rootDir, 'Draft public PDF', [1, 15])

    copyFileSync(
      path.join(
        paperAssetsRoot,
        canonicalReference.paperId,
        'versions',
        canonicalReference.versionName,
        'paper-asset.json',
      ),
      path.join(paperAssetsRoot, canonicalReference.paperId, 'paper-asset.json'),
    )
    setCanonicalReference(bankDbPath, null)

    await assertRejectedPhysicalRoutes({
      baseUrl,
      draftPaperId,
      label: 'legacy-only raw asset',
    })
  })

  await withActualDraftApi({
    fixtureRoot: path.join(rootDir, 'actual-http-partial'),
    paperAssetsRoot: partialPaperAssetsRoot,
    canonicalReference: partialReference,
  }, ({ baseUrl, draftPaperId }) =>
    assertRejectedPhysicalRoutes({ baseUrl, draftPaperId, label: 'partial Publication' }))

  await withActualDraftApi({
    fixtureRoot: path.join(rootDir, 'actual-http-corrupt'),
    paperAssetsRoot: corruptPaperAssetsRoot,
    canonicalReference,
  }, ({ baseUrl, draftPaperId }) =>
    assertRejectedPhysicalRoutes({ baseUrl, draftPaperId, label: 'corrupt Publication' }))
}

// Ticket 35 Owner QA: a Writing Question Group deliberately owns zero
// Questions. The public draft-add route must therefore reach the canonical
// whole-paper gate instead of rejecting the group as if it were malformed
// objective content. This is deliberately an HTTP assertion: the failed Owner
// QA flow encountered the friendly `题组没有小题` response at this exact seam.
async function assertWritingDraftGateDoesNotRequireQuestions({
  rootDir,
  paperAssetsRoot,
  canonicalReference,
}) {
  await withActualDraftApi({
    fixtureRoot: path.join(rootDir, 'actual-http-writing-readiness'),
    paperAssetsRoot,
    canonicalReference,
  }, async ({ baseUrl }) => {
    for (const groupId of [
      'group-2026-i-writing-application',
      'group-2026-i-writing-continuation',
    ]) {
      const response = await fetchPublic(
        `${baseUrl}/api/draft-papers/current/items`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ groupId }),
        },
      )
      const result = await readHttpResponse(response)
      assert.notEqual(
        result.json?.error,
        '题组没有小题',
        `real public draft add recognizes ${groupId} as a zero-question Writing Task`,
      )
    }
  })
}

const ticket35PublicationStore = path.resolve(
  'test-fixtures/paper-canonical/publications/ticket-32-remaining-v1/store',
)

function mixedDraftDetail(consumption, groupId) {
  const familyContractId = consumption.selections.find(
    (selection) => selection.groupIds.includes(groupId),
  )?.familyContractId
  assert.ok(familyContractId, `${groupId} has one canonical family`)
  const group = projectCanonicalConsumerGroup({
    consumption,
    familyContractId,
    groupId,
  })
  return {
    id: groupId,
    paperId: consumption.paperId,
    title: groupId,
    source: consumption.paperId,
    groupType: group.groupType === 'grammarFill'
      ? 'grammar_cloze'
      : group.groupType,
    defaultScore: 1,
    passage: { title: groupId, materialText: '', summary: '' },
    questions: group.questions.map((question) => ({
      id: question.questionId,
      questionNo: String(question.questionNo),
      stem: question.stem || '',
      answer: '',
      explanation: '',
      note: '',
      options: (question.options || []).map((option) => ({
        label: option.label,
        content: option.text,
      })),
    })),
  }
}

// ADR-0028: a republished version dir keeps Source Capture at rest
// (canonical/source-capture-v1.at-rest.json). The Grammar Fill Print reader
// must rebuild it byte-exactly, and fail closed when the at-rest file is tampered.
function assertGrammarFillPrintChromeReadsAtRestCapture({
  exportItems,
  canonicalConsumption,
  expected,
}) {
  const copyRoot = mkdtempSync(path.join(tmpdir(), 'eqb-grammar-at-rest-'))
  try {
    cpSync(ticket35PublicationStore, copyRoot, { recursive: true })
    // ADR-0028 step 2: the one-off migration rests every published Capture
    // detached; a dry run changes nothing, a rerun finds nothing left to do.
    const wholeCaptures = () => readdirSync(path.join(copyRoot, canonicalConsumption.paperId, 'versions'))
      .filter((version) => existsSync(path.join(copyRoot, canonicalConsumption.paperId, 'versions', version,
        SOURCE_CAPTURE_ARTIFACT_PATH)))
    const wholeBefore = wholeCaptures().length
    // A paper with an open public-promotion journal is never touched.
    const journalPaper = readdirSync(copyRoot, { withFileTypes: true }).find((entry) => entry.isDirectory()
      && entry.name !== canonicalConsumption.paperId && existsSync(path.join(copyRoot, entry.name, 'versions')))?.name
    assert.ok(journalPaper, 'fixture store has a second paper')
    const journalPaperWhole = () => readdirSync(path.join(copyRoot, journalPaper, 'versions'))
      .filter((version) => existsSync(path.join(copyRoot, journalPaper, 'versions', version, SOURCE_CAPTURE_ARTIFACT_PATH)))
    const journalPaperBefore = journalPaperWhole()
    writeFileSync(path.join(copyRoot, journalPaper, '.latest-swap.json'), '{}')
    const dryRun = migrateSourceCaptures({ paperAssetsDir: copyRoot })
    assert.equal(dryRun['version:skip_latest_swap_in_progress']?.directories, 1)
    assert.ok(dryRun['version:would_migrate']?.directories > 0, JSON.stringify(dryRun))
    assert.ok(dryRun['version:would_migrate'].savedBytes > 0)
    assert.equal(wholeCaptures().length, wholeBefore, 'dry run changes nothing')
    const tamperTargets = []
    const applied = migrateSourceCaptures({
      paperAssetsDir: copyRoot,
      apply: true,
      onResult: (result) => {
        if (result.status === 'migrated') {
          tamperTargets.push(path.join(copyRoot, result.directory, SOURCE_CAPTURE_AT_REST_PATH))
        }
      },
    })
    assert.equal(applied['version:migrated']?.directories, dryRun['version:would_migrate'].directories)
    assert.ok(tamperTargets.length > 0, 'fixture Source Capture detaches to at-rest form')
    assert.deepEqual(journalPaperWhole(), journalPaperBefore, 'journal paper keeps its whole Captures')
    assert.equal(
      migrateSourceCaptures({ paperAssetsDir: copyRoot })['version:would_migrate'],
      undefined,
      'a rerun finds nothing left to migrate',
    )
    const migratedDb = new DatabaseSync(path.join(copyRoot, 'publication.sqlite'), { readOnly: true })
    try {
      const migratedConsumption = createCanonicalConsumerRuntime({ rootDir: copyRoot, db: migratedDb })
        .load({ paperId: canonicalConsumption.paperId, consumerId: 'print_pdf' })
      assert.deepEqual(
        migratedConsumption,
        canonicalConsumption,
        'published consumption is identical after the migration',
      )
    } finally {
      migratedDb.close()
    }
    const atRestChrome = loadCanonicalGrammarFillPrintChrome({
      exportItems,
      canonicalConsumption,
      paperAssetsDir: copyRoot,
      versionType: 'student',
    })
    assert.deepEqual(
      atRestChrome.sourceBinding,
      expected.sourceBinding,
      'Grammar Fill Print chrome is identical from at-rest Source Capture',
    )
    for (const target of tamperTargets) {
      const atRest = JSON.parse(readFileSync(target, 'utf8'))
      atRest.target.byteLength += 1
      rmSync(target)
      writeFileSync(target, JSON.stringify(atRest))
    }
    assert.throws(
      () => loadCanonicalGrammarFillPrintChrome({
        exportItems,
        canonicalConsumption,
        paperAssetsDir: copyRoot,
        versionType: 'student',
      }),
      /Source Capture is unavailable/,
      'tampered at-rest Source Capture fails closed',
    )
  } finally {
    rmSync(copyRoot, { recursive: true, force: true })
  }
}

function assertMixedSourceDraftCanonicalComposition() {
  const mixedDb = new DatabaseSync(
    path.join(ticket35PublicationStore, 'publication.sqlite'),
    { readOnly: true },
  )
  try {
    const runtime = createCanonicalConsumerRuntime({
      rootDir: ticket35PublicationStore,
      db: mixedDb,
    })
    const sourceGroups = [
      ['paper-2023-i', 'group-2023-i-grammar-fill'],
      ['paper-2026-i', 'group-2026-i-grammar-fill'],
    ]
    const details = new Map(sourceGroups.map(([paperId, groupId]) => {
      const consumption = runtime.load({ paperId, consumerId: 'print_pdf' })
      return [groupId, mixedDraftDetail(consumption, groupId)]
    }))
    const publicGrammarConsumption = runtime.load({
      paperId: 'paper-2026-i',
      consumerId: 'print_pdf',
    })
    const publicGrammarDetail = details.get('group-2026-i-grammar-fill')
    const publicGrammarChrome = loadCanonicalGrammarFillPrintChrome({
      exportItems: [{ detail: publicGrammarDetail }],
      canonicalConsumption: publicGrammarConsumption,
      paperAssetsDir: ticket35PublicationStore,
      versionType: 'student',
    })
    assertGrammarFillPrintChromeReadsAtRestCapture({
      exportItems: [{ detail: publicGrammarDetail }],
      canonicalConsumption: publicGrammarConsumption,
      expected: publicGrammarChrome,
    })
    for (const supplement of publicGrammarChrome.sourceBinding.questionSupplements) {
      const question = publicGrammarDetail.questions.find(
        (candidate) => candidate.id === supplement.questionId,
      )
      question.answer = supplement.answer
      question.explanation = supplement.explanation || ''
    }
    const mixedExportItems = sourceGroups.map(([, groupId]) => ({
      detail: details.get(groupId),
    }))
    const mixedConsumption = runtime.resolveForItems({
      consumerId: 'print_pdf',
      items: mixedExportItems,
    })
    assert.equal(mixedConsumption.composition.kind, 'draft-paper')
    assert.equal(mixedConsumption.paperId, undefined)
    assert.equal(mixedConsumption.authorityRef, undefined)
    assert.deepEqual(
      mixedConsumption.composition.sources.map((source) => ({
        paperId: source.paperId,
        groupIds: source.groupIds,
      })),
      sourceGroups.map(([paperId, groupId]) => ({
        paperId,
        groupIds: [groupId],
      })),
    )
    for (const source of mixedConsumption.composition.sources) {
      const original = runtime.load({
        paperId: source.paperId,
        consumerId: 'print_pdf',
      })
      assert.equal(source.publicationDigest, original.publicationDigest)
      assert.equal(source.sourceAssetDigest, original.sourceAssetDigest)
      assert.deepEqual(source.authorityRef, original.authorityRef)
    }
    const changedSecondarySource = structuredClone(mixedConsumption)
    changedSecondarySource.composition.sources[0].publicationDigest =
      'sha256:ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff'
    assert.notEqual(
      sha256(JSON.stringify(mixedConsumption)),
      sha256(JSON.stringify(changedSecondarySource)),
      'a secondary Publication digest invalidates the Draft pagination signature',
    )
    const store = createDraftPaperStore({
      exportDir: path.join(tmpdir(), 'eqb-mixed-source-draft-export'),
      getQuestionGroupDetail: (groupId) => details.get(groupId) || null,
      groupTypeLabels: { grammar_cloze: '语法填空' },
      isGroupPrintReady: () => ({ ok: true, reason: null }),
      openDatabase: () => {
        throw new Error('mixed-source render fixture does not open the bank DB')
      },
      paperAssetsDir: ticket35PublicationStore,
      resolveCanonicalConsumption: runtime.resolveForItems,
      rootDir,
      selectQuestionGroupCards: () => [],
    })
    const draftPaper = {
      id: 'draft-paper-mixed-source',
      title: 'Mixed source draft',
      items: sourceGroups.map(([, groupId], index) => ({
        id: `item-${index + 1}`,
        groupId,
        sourcePaperId: details.get(groupId).paperId,
        orderIndex: index + 1,
        pageBreakBefore: false,
        groupType: 'grammar_cloze',
        defaultScore: 1,
        questionGroup: { groupType: 'grammar_cloze', defaultScore: 1 },
      })),
    }
    const html = store.buildDraftPrintHtml(draftPaper)
    for (const [, groupId] of sourceGroups) {
      assert.match(
        html,
        new RegExp(`data-canonical-group-id="${groupId}"`),
        `mixed-source Draft Paper renders ${groupId} canonically`,
      )
    }
  } finally {
    mixedDb.close()
  }
}

// draft-paper-v2 (Owner decision 2026-12-02): a draft honours only the
// teacher's 前置分页. The source page-break hint that import put before
// 应用文 (paper-2026-i: after Grammar Fill) stays on the standard and assembly
// paths, which pass sourcePageBreakHints: true; a single-source draft that
// keeps Grammar Fill → 应用文 adjacent must not get the forced break back.
function assertSingleSourceDraftIgnoresImportPageBreakHint() {
  const hintDb = new DatabaseSync(
    path.join(ticket35PublicationStore, 'publication.sqlite'),
    { readOnly: true },
  )
  try {
    const runtime = createCanonicalConsumerRuntime({
      rootDir: ticket35PublicationStore,
      db: hintDb,
    })
    const consumption = runtime.load({ paperId: 'paper-2026-i', consumerId: 'print_pdf' })
    const groupIds = ['group-2026-i-grammar-fill', 'group-2026-i-writing-application']
    const details = new Map(groupIds.map((groupId) => [groupId, mixedDraftDetail(consumption, groupId)]))
    const grammarDetail = details.get('group-2026-i-grammar-fill')
    const grammarChrome = loadCanonicalGrammarFillPrintChrome({
      exportItems: [{ detail: grammarDetail }],
      canonicalConsumption: consumption,
      paperAssetsDir: ticket35PublicationStore,
      versionType: 'student',
    })
    for (const supplement of grammarChrome.sourceBinding.questionSupplements) {
      const question = grammarDetail.questions.find((candidate) => candidate.id === supplement.questionId)
      question.answer = supplement.answer
      question.explanation = supplement.explanation || ''
    }
    const store = createDraftPaperStore({
      exportDir: path.join(tmpdir(), 'eqb-single-source-hint-draft-export'),
      getQuestionGroupDetail: (groupId) => details.get(groupId) || null,
      groupTypeLabels: { grammar_cloze: '语法填空', writing: '写作' },
      isGroupPrintReady: () => ({ ok: true, reason: null }),
      openDatabase: () => {
        throw new Error('single-source hint fixture does not open the bank DB')
      },
      paperAssetsDir: ticket35PublicationStore,
      resolveCanonicalConsumption: runtime.resolveForItems,
      rootDir,
      selectQuestionGroupCards: () => [],
    })
    const draftPaper = {
      id: 'draft-paper-single-source-hint',
      title: 'Single source hint draft',
      items: groupIds.map((groupId, index) => ({
        id: `item-${index + 1}`,
        groupId,
        sourcePaperId: 'paper-2026-i',
        orderIndex: index + 1,
        pageBreakBefore: false,
        groupType: details.get(groupId).groupType,
        defaultScore: 1,
        questionGroup: { groupType: details.get(groupId).groupType, defaultScore: 1 },
      })),
    }
    // The page breaks between the Grammar Fill group and the 应用文 group.
    const breaksBeforeApplication = (html) => {
      const grammar = html.indexOf('data-canonical-group-id="group-2026-i-grammar-fill"')
      const application = html.indexOf('data-canonical-group-id="group-2026-i-writing-application"')
      assert.ok(grammar >= 0 && application > grammar, 'the draft renders Grammar Fill, then 应用文')
      return html.slice(grammar, application).split('<div class="page-break"></div>').length - 1
    }
    assert.equal(
      breaksBeforeApplication(store.buildDraftPrintHtml(draftPaper)),
      0,
      'a single-source draft ignores the import page-break hint before 应用文',
    )
    assert.equal(
      breaksBeforeApplication(store.buildDraftPrintHtml(draftPaper, { sourcePageBreakHints: true })),
      1,
      'the same draft with sourcePageBreakHints keeps the import page break before 应用文',
    )
  } finally {
    hintDb.close()
  }
}

function assertDocxSourcedGrammarFillPrintChromeSkipsJsonDigest() {
  const docxMediaType =
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  const synthRoot = path.join(tmpdir(), `eqb-docx-gf-synth-${process.pid}`)
  const synthVersionDir = path.join(synthRoot, 'paper-docx-synth', 'versions', 'v1')
  mkdirSync(path.join(synthVersionDir, 'canonical'), { recursive: true })
  const synthBin = Buffer.from('PK-fake-docx-source-asset')
  const synthPaperAsset = {
    content: { blocks: [{ type: 'pageBreakHint', afterGroupId: 'g1' }] },
  }
  writeFileSync(path.join(synthVersionDir, 'canonical', 'source-asset.bin'), synthBin)
  writeFileSync(path.join(synthVersionDir, 'paper-asset.json'), JSON.stringify(synthPaperAsset))
  const synthDigest = sha256(synthBin)
  assert.notEqual(
    digestJson(synthPaperAsset),
    synthDigest,
    'DOCX fixture keeps paper-asset.json distinct from the sealed Publication source',
  )
  assert.equal(
    sha256(readFileSync(path.join(synthVersionDir, 'canonical', 'source-asset.bin'))),
    synthDigest,
    'DOCX fixture binds Publication source to canonical/source-asset.bin',
  )
  try {
    const pageBreakSource = loadPublicationBoundSourceAssetRepresentation({
      versionDir: synthVersionDir,
      publicationSource: {
        mediaType: docxMediaType,
        sha256: synthDigest,
        byteLength: synthBin.byteLength,
      },
      reject: (message) => {
        throw new Error(message)
      },
      label: 'Canonical visible page-break source',
    })
    assert.equal(
      pageBreakSource.kind,
      'source_asset',
      'DOCX page-break binding reads derived paper-asset.json after sealed source verification',
    )
    assert.ok(
      pageBreakSource.asset.content.blocks.some(
        (block) => block.type === 'pageBreakHint',
      ),
      'DOCX page-break binding exposes pageBreakHint blocks from the derived representation',
    )
  } finally {
    rmSync(synthRoot, { recursive: true, force: true })
  }

  const docxPaperId = 'paper-mock-gd-2026-m1'
  const docxAssetsRoot = path.resolve('app/public/paper-assets')
  const versionDir = path.join(
    docxAssetsRoot,
    docxPaperId,
    'versions',
    'v2',
  )
  const liveManifestPath = path.join(
    versionDir,
    'canonical',
    'canonical-paper-publication-v37.json',
  )
  if (!existsSync(liveManifestPath)) return
  const publicationManifest = JSON.parse(readFileSync(liveManifestPath, 'utf8'))
  const paperAssetBytes = readFileSync(path.join(versionDir, 'paper-asset.json'))
  const sourceAssetBytes = readFileSync(
    path.join(versionDir, 'canonical', 'source-asset.bin'),
  )
  assert.notEqual(
    digestJson(JSON.parse(paperAssetBytes.toString('utf8'))),
    publicationManifest.sourceAssetDigest,
    'DOCX fixture keeps paper-asset.json distinct from the sealed Publication source',
  )
  assert.equal(
    sha256(sourceAssetBytes),
    publicationManifest.sourceAssetDigest,
    'DOCX fixture binds Publication source to canonical/source-asset.bin',
  )
  const docxDbPath = path.join(tmpdir(), `eqb-docx-gf-chrome-${process.pid}.sqlite`)
  setCanonicalReference(docxDbPath, {
    paperId: docxPaperId,
    versionName: 'v2',
    sourceAssetVersion: publicationManifest.sourceAssetVersion,
    publicationDigest: publicationManifest.publicationDigest,
  })
  const docxDbLive = new DatabaseSync(docxDbPath)
  try {
    const runtime = createCanonicalConsumerRuntime({
      rootDir: docxAssetsRoot,
      db: docxDbLive,
    })
    const consumption = runtime.load({
      paperId: docxPaperId,
      consumerId: 'print_pdf',
    })
    const readingDetail = mixedDraftDetail(
      consumption,
      'group-mock-gd-2026-m1-reading-c',
    )
    assert.equal(
      loadCanonicalGrammarFillPrintChrome({
        exportItems: [{ detail: readingDetail }],
        canonicalConsumption: consumption,
        paperAssetsDir: docxAssetsRoot,
        versionType: 'student',
      }),
      null,
      'DOCX-sourced Publication skips grammar-fill chrome without JSON digest rejection',
    )
    const publicationSource = immutablePublicationSourceForConsumption(consumption)
    const pageBreakSource = loadPublicationBoundSourceAssetRepresentation({
      versionDir,
      publicationSource,
      reject: (message) => {
        throw new Error(message)
      },
      label: 'Canonical visible page-break source',
    })
    assert.equal(
      pageBreakSource.kind,
      'source_asset',
      'DOCX page-break binding reads derived paper-asset.json after sealed source verification',
    )
    assert.ok(
      pageBreakSource.asset.content.blocks.some(
        (block) => block.type === 'pageBreakHint',
      ),
      'DOCX page-break binding exposes pageBreakHint blocks from the derived representation',
    )
  } finally {
    docxDbLive.close()
    rmSync(docxDbPath, { force: true })
  }
}

const ticket35GroupIds = [
  'group-2026-i-reading-a',
  'group-2026-i-reading-b',
  'group-2026-i-reading-c',
  'group-2026-i-reading-d',
  'group-2026-i-seven-choices',
  'group-2026-i-cloze',
  'group-2026-i-grammar-fill',
  'group-2026-i-writing-application',
  'group-2026-i-writing-continuation',
]
const ownerQaOzoneText = 'ground-level ozone (臭氧)—a major factor'
const ownerQaLegacyOzoneText = 'ground-level ozone (臭氧) 一a major factor'
const ownerQaApplicationTitle = 'Ranking My College Life Essentials'
const ownerQaBlankWidthsEm = Object.freeze({
  q36: 4.6,
  q41: 3.3,
  q56: 3.3,
})

function ticket35V4Source() {
  return ticket35Source('v4')
}

function ticket35V2Source() {
  return ticket35Source('v2')
}

function ticket35Source(versionName) {
  const versionRoot = path.join(
    ticket35PublicationStore,
    fixture.source.paperId,
    'versions',
    versionName,
  )
  const sourceCaptureBytes = readFileSync(path.join(versionRoot, 'paper-asset.json'))
  const sourceCapture = JSON.parse(sourceCaptureBytes)
  const assetObservation = sourceCapture.observations.find(
    (observation) => observation?.value?.role === 'asset-projection',
  )
  const assetDocument = sourceCapture.documents.find(
    (document) => document.documentId === assetObservation?.documentId,
  )
  assert.ok(assetDocument?.encodedBytes, 'Ticket 35 v3 has one sealed asset-projection document')
  const assetBytes = Buffer.from(assetDocument.encodedBytes, 'base64')
  assert.equal(assetBytes.byteLength, assetDocument.byteLength)
  assert.equal(sha256(assetBytes), assetDocument.sha256)
  const paperAsset = JSON.parse(assetBytes)
  assert.equal(paperAsset.schemaVersion, 'paper-asset-v1')
  return { versionRoot, paperAsset }
}

function ticket35V4Reference() {
  const db = new DatabaseSync(path.join(ticket35PublicationStore, 'publication.sqlite'), {
    readOnly: true,
  })
  try {
    const row = db.prepare(`
      SELECT paper_id, version_name, source_asset_version, publication_digest
      FROM canonical_paper_publications
      WHERE paper_id = ? AND is_current = 1
    `).get(fixture.source.paperId)
    assert.ok(row, 'Ticket 35 v4 Publication is current in its immutable fixture store')
    assert.equal(row.version_name, 'v4')
    assert.equal(row.source_asset_version, 4)
    return {
      paperId: row.paper_id,
      versionName: row.version_name,
      sourceAssetVersion: row.source_asset_version,
      publicationDigest: row.publication_digest,
    }
  } finally {
    db.close()
  }
}

function ticket35WritingSourceText(paperAsset) {
  const blocks = paperAsset.content.blocks
  const application = blocks.findIndex(
    (block) => block.type === 'group' && block.groupId === 'group-2026-i-writing-application',
  )
  const notice = blocks[application + 1]?.text
  const continuation = blocks.find(
    (block) => block.type === 'instruction' && String(block.text).startsWith('Paragraph 1:'),
  )?.text
  assert.equal(typeof notice, 'string', 'Ticket 35 source owns the Application Writing notice')
  const starters = String(continuation || '')
    .split(/\n\s*\n/)
    .map((line) => line.replace(/^Paragraph \d+:\s*/, '').trim())
    .filter(Boolean)
  assert.deepEqual(starters.length, 2, 'Ticket 35 source owns two Continuation starters')
  return { notice, starters }
}

// Both list rendering and the public draft-add route must reject an immutable
// Paper Asset whose internal paper identity conflicts with the directory that
// contains it.  Use an otherwise DB-ready Cloze group: a zero-question Writing
// group would hide a batch fallback behind its ordinary readiness failure.
async function assertTicket35BatchAssetIdentity({
  rootDir,
  paperAsset,
  canonicalReference,
}) {
  const mismatchedAssetsRoot = path.join(rootDir, 'ticket-35-batch-paper-id-mismatch')
  const directoryPaperId = paperAsset.paper.paperId
  const groupId = 'group-2026-i-cloze'
  const mismatchedAsset = structuredClone(paperAsset)
  mismatchedAsset.paper.paperId = 'paper-2026-i-conflicting-asset'
  const assetPath = path.join(
    mismatchedAssetsRoot,
    directoryPaperId,
    'versions',
    canonicalReference.versionName,
    'paper-asset.json',
  )
  mkdirSync(path.dirname(assetPath), { recursive: true })
  const mismatchedAssetBytes = `${stableStringify(mismatchedAsset)}\n`
  writeFileSync(assetPath, mismatchedAssetBytes)

  const previousPaperAssetsRoot = process.env.QUESTION_BANK_PAPER_ASSET_ROOT
  process.env.QUESTION_BANK_PAPER_ASSET_ROOT = mismatchedAssetsRoot
  try {
    const { getPrintReadyByGroupId, isGroupPrintReady } = await import('../server/api.mjs')
    const bankDbPath = path.join(rootDir, 'ticket-35-batch-question-bank.sqlite')
    seedConfirmedCanonicalDraftFixture({
      repositoryRoot: path.resolve('.'),
      bankDbPath,
      groupIds: [groupId],
      copyPaperAssets: false,
    })
    const bankDb = new DatabaseSync(bankDbPath, {
      readOnly: true,
    })
    try {
      const single = isGroupPrintReady(bankDb, groupId)
      const batch = getPrintReadyByGroupId(bankDb, [groupId]).get(groupId)
      assert.deepEqual(
        single,
        { ok: false, reason: '试卷资产身份不一致' },
        'a directory/asset identity conflict makes the DB-ready single Cloze group fail closed',
      )
      assert.deepEqual(
        batch,
        single,
        'the batch path reports the same explicit identity conflict instead of falling back to DB readiness',
      )
      assert.equal(
        readFileSync(assetPath, 'utf8'),
        mismatchedAssetBytes,
        'batch identity rejection mutates no mismatched source asset',
      )
    } finally {
      bankDb.close()
    }

    await withActualDraftApi({
      fixtureRoot: path.join(rootDir, 'ticket-35-batch-paper-id-http'),
      paperAssetsRoot: mismatchedAssetsRoot,
      canonicalReference,
      groupIds: [],
    }, async ({ baseUrl, userDbPath, draftPaperId }) => {
      const before = new DatabaseSync(userDbPath, { readOnly: true })
      const beforeItems = before.prepare(
        'SELECT group_id FROM draft_paper_items WHERE draft_paper_id = ? ORDER BY order_index ASC',
      ).all(draftPaperId)
      before.close()

      const detailResponse = await fetchPublic(
        `${baseUrl}/api/question-groups/${groupId}`,
      )
      const detail = await readHttpResponse(detailResponse)
      assert.equal(
        detailResponse.status,
        404,
        'public question-group detail fails closed instead of projecting a conflicting Cloze asset',
      )
      assert.equal(
        detail.json?.error,
        'Question group not found',
        'conflicting Cloze detail exposes no partial canonical projection',
      )

      const addResponse = await fetchPublic(
        `${baseUrl}/api/draft-papers/current/items`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ groupId }),
        },
      )
      const add = await readHttpResponse(addResponse)
      assert.equal(addResponse.ok, false, 'public draft add rejects a conflicting DB-ready Cloze asset')
      assert.equal(add.json?.error, '试卷资产身份不一致', 'public draft add exposes the carried identity conflict')

      const after = new DatabaseSync(userDbPath, { readOnly: true })
      const afterItems = after.prepare(
        'SELECT group_id FROM draft_paper_items WHERE draft_paper_id = ? ORDER BY order_index ASC',
      ).all(draftPaperId)
      after.close()
      assert.deepEqual(afterItems, beforeItems, 'identity conflict rejects before the draft write')

      const htmlResponse = await fetchPublic(
        `${baseUrl}/api/draft-papers/${draftPaperId}/print-html?product=student`,
      )
      const html = await htmlResponse.text()
      assert.equal(htmlResponse.ok, false, 'identity conflict leaves no public Print HTML output')
      assert.equal(JSON.parse(html).error, '请先添加题组', 'rejected identity conflict leaves the draft empty before Print HTML')
      const pdfResponse = await fetchPublic(
        `${baseUrl}/api/draft-papers/${draftPaperId}/print-pdf`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ product: 'student' }),
        },
      )
      const pdfBytes = Buffer.from(await pdfResponse.arrayBuffer())
      assert.notEqual(pdfBytes.subarray(0, 4).toString(), '%PDF', 'identity conflict leaves no PDF export output')
      assert.equal(
        readFileSync(assetPath, 'utf8'),
        mismatchedAssetBytes,
        'public identity rejection preserves source asset bytes',
      )
    })
  } finally {
    if (previousPaperAssetsRoot === undefined) delete process.env.QUESTION_BANK_PAPER_ASSET_ROOT
    else process.env.QUESTION_BANK_PAPER_ASSET_ROOT = previousPaperAssetsRoot
    rmSync(mismatchedAssetsRoot, { recursive: true, force: true })
  }
}

async function assertTicket35Screen(page, paperAsset, outputDir) {
  const { notice, starters } = ticket35WritingSourceText(paperAsset)
  const observation = await page.evaluate(({
    noticeText,
    starterLines,
    ozoneText,
    legacyOzoneText,
    applicationTitle,
  }) => {
    const application = document.querySelector('[data-paper-browse-anchor="group-2026-i-writing-application"]')
    const continuation = document.querySelector('[data-paper-browse-anchor="group-2026-i-writing-continuation"]')
    const grammarBlank = document.querySelector('[data-canonical-group-type="grammarFill"] .ps-paper-blank')
    const clozeOptions = document.querySelector('[data-canonical-group-type="cloze"] .ps-question-options-inline--four_columns')
    const clozeRow = clozeOptions?.closest('.ps-question-stem-button')
    const clozeNumber = clozeRow?.querySelector('.ps-question-no')
    const clozeFirstLabel = clozeRow?.querySelector('[data-canonical-cloze-rhythm-role="choice_label"]')
    const clozePassage = document.querySelector('[data-canonical-group-type="cloze"] [data-canonical-cloze-rhythm-role="passage_body_line"]')
    const part = [...document.querySelectorAll('h1, h2, h3')].find((node) => node.textContent?.includes('第四部分'))
    const peer = [...document.querySelectorAll('h1, h2, h3')].find((node) => node.textContent?.includes('第三部分'))
    const font = (node) => node ? (() => {
      const style = getComputedStyle(node)
      return [style.fontFamily, style.fontSize, style.fontWeight, style.fontVariantNumeric]
    })() : null
    const normalize = (value) => value.replace(/\s+/g, ' ').trim()
    const prompt = application?.querySelector('.pi-writing-passage')
    const response = application?.querySelector('[data-canonical-answer-region-ref]')
    const continuationResponse = continuation?.querySelector('[data-canonical-answer-region-ref]')
    const starterOccurrences = starterLines.map((starter) => {
      const matches = [...(continuation?.querySelectorAll('p') || [])]
        .filter((node) => normalize(node.textContent || '').includes(normalize(starter)))
      const inside = matches.filter((node) => continuationResponse?.contains(node)).length
      return { total: matches.length, inside, outside: matches.length - inside }
    })
    return {
      applicationNoticeBeforeResponse: Boolean(
        application && prompt && response
        && normalize(application.innerText).includes(normalize(noticeText))
        && prompt.getBoundingClientRect().bottom <= response.getBoundingClientRect().top,
      ),
      startersInResponse: starterLines.every((starter) => Boolean(
        [...document.querySelectorAll('[data-canonical-starter-id]')]
          .find((node) => node.textContent?.trim() === starter)
          ?.closest('[data-canonical-answer-region-ref]'),
      )),
      starterOccurrences,
      figureCaptions: [...document.querySelectorAll('figcaption')].map((node) => node.textContent?.trim()),
      publicProvenanceAttributes: [...document.querySelectorAll(
        '[data-canonical-media-sha256], [data-canonical-source-artifact-id]',
      )].map((node) => node.getAttributeNames().filter((name) => name.startsWith('data-canonical-'))),
      grammarRhythm: grammarBlank?.getAttribute('data-canonical-grammar-fill-rhythm') || null,
      grammarRuleWidth: grammarBlank
        ? getComputedStyle(grammarBlank).getPropertyValue('--ps-paper-blank-rule-width').trim()
        : null,
      grammarRuleAlignItems: grammarBlank
        ? getComputedStyle(grammarBlank).getPropertyValue('--ps-paper-blank-rule-align-items').trim()
        : null,
      grammarBorder: grammarBlank ? getComputedStyle(grammarBlank).borderBottomWidth : null,
      grammarAlignItems: grammarBlank ? getComputedStyle(grammarBlank).alignItems : null,
      grammarPseudo: grammarBlank ? getComputedStyle(grammarBlank, '::after').content : null,
      clozeNumberOffset: clozeRow && clozeNumber
        ? clozeNumber.getBoundingClientRect().left - clozeRow.getBoundingClientRect().left
        : Number.NaN,
      clozeNumberToFirstLabelGap: clozeNumber && clozeFirstLabel
        ? clozeFirstLabel.getBoundingClientRect().left - clozeNumber.getBoundingClientRect().right
        : Number.NaN,
      clozeNumberToPassageContinuationOffset: clozeNumber && clozePassage
        ? clozeNumber.getBoundingClientRect().left - clozePassage.getBoundingClientRect().left
        : Number.NaN,
      writingHeading: font(part),
      peerHeading: font(peer),
      applicationPresent: Boolean(application),
      continuationPresent: Boolean(continuation),
      ownerQaContent: {
        hasOzoneEmDash: document.body.innerText.includes(ozoneText),
        hasLegacyOzoneText: document.body.innerText.includes(legacyOzoneText),
        applicationTitleOccurrences: application
          ? application.innerText.split(applicationTitle).length - 1
          : 0,
        applicationTitleInsideResponse: response
          ? response.innerText.split(applicationTitle).length - 1
          : 0,
        screenQ36BlankBottomRelation: document.querySelector(
          '[data-canonical-group-type="sevenChoices"] .ps-paper-blank[data-canonical-question-id="q-2026-i-036"]',
        )
          ? {
              alignItems: getComputedStyle(document.querySelector(
                '[data-canonical-group-type="sevenChoices"] .ps-paper-blank[data-canonical-question-id="q-2026-i-036"]',
              )).alignItems,
              borderBottomWidth: getComputedStyle(document.querySelector(
                '[data-canonical-group-type="sevenChoices"] .ps-paper-blank[data-canonical-question-id="q-2026-i-036"]',
              )).borderBottomWidth,
            }
          : null,
      },
    }
  }, {
    noticeText: notice,
    starterLines: starters,
    ozoneText: ownerQaOzoneText,
    legacyOzoneText: ownerQaLegacyOzoneText,
    applicationTitle: ownerQaApplicationTitle,
  })
  assert.equal(observation.applicationPresent, true, 'v3 Screen contains Application Writing')
  assert.equal(observation.continuationPresent, true, 'v3 Screen contains Continuation Writing')
  assert.equal(observation.applicationNoticeBeforeResponse, true, `v3 Screen keeps the exact Application notice before the response box: ${JSON.stringify(observation)}`)
  assert.equal(observation.startersInResponse, true, `v3 Screen puts both Continuation starters inside the response box: ${JSON.stringify(observation)}`)
  assert.deepEqual(
    observation.starterOccurrences,
    starters.map(() => ({ total: 1, inside: 1, outside: 0 })),
    `v3 Screen renders each Continuation starter exactly once inside its response box: ${JSON.stringify(observation)}`,
  )
  assert.deepEqual(observation.figureCaptions, [], 'v3 Screen hides internal figure provenance captions')
  assert.deepEqual(observation.publicProvenanceAttributes, [], 'v3 Screen emits no public provenance attributes')
  assert.equal(observation.grammarRhythm, 'grammar-fill-rhythm-v7', 'v3 Screen derives Grammar Fill from the digest-bound v44/v7 authority')
  assert.equal(observation.grammarRuleWidth, '1px', 'v3 Screen receives the v7 rule thickness through its rendered blank')
  assert.equal(observation.grammarRuleAlignItems, 'flex-end', 'v3 Screen receives the v7 blank-bottom relation through its rendered blank')
  assert.equal(observation.grammarBorder, '1px', 'v3 Screen uses the shared inline blank rule for Grammar Fill')
  assert.equal(observation.grammarAlignItems, 'flex-end', 'v3 Screen consumes the authority-derived blank-bottom alignment in CSS')
  assert.equal(observation.grammarPseudo, 'none', 'v3 Screen has no independent Grammar Fill rule lift')
  assert.equal(Math.abs(observation.clozeNumberOffset) <= 0.5, true, 'v3 Screen starts Cloze question labels at the passage boundary')
  assert.equal(Math.abs(observation.clozeNumberToPassageContinuationOffset) <= 0.5, true, 'v3 Screen aligns the Cloze qnum box with the passage continuation boundary')
  assert.equal(Math.abs(observation.clozeNumberToFirstLabelGap) <= 0.5, true, 'v3 Screen has no added qnum-box→A layout gap')
  assert.deepEqual(observation.writingHeading, observation.peerHeading, 'v3 Screen gives every part score run one typographic treatment')
  if (outputDir) {
    writeFileSync(path.join(outputDir, 'screen.html'), await page.content())
    await page.screenshot({ path: path.join(outputDir, 'screen.png'), fullPage: true })
  }
  return observation
}

async function assertTicket35V43Screen(page) {
  const observation = await page.locator(
    '[data-canonical-group-type="grammarFill"] .ps-paper-blank',
  ).first().evaluate((blank) => ({
    rhythm: blank.getAttribute('data-canonical-grammar-fill-rhythm'),
    ruleWidth: getComputedStyle(blank).getPropertyValue('--ps-paper-blank-rule-width').trim(),
    ruleAlignItems: getComputedStyle(blank).getPropertyValue('--ps-paper-blank-rule-align-items').trim(),
    border: getComputedStyle(blank).borderBottomWidth,
    alignItems: getComputedStyle(blank).alignItems,
  }))
  assert.deepEqual(
    observation,
    {
      rhythm: null,
      ruleWidth: '',
      ruleAlignItems: '',
      border: '1px',
      alignItems: 'flex-end',
    },
    'v43 Screen retains its historical static Grammar Fill ruling instead of receiving the v44/v7 successor projection',
  )
}

async function assertTicket35CompletePublication({ rootDir }) {
  const { paperAsset } = ticket35V4Source()
  const { paperAsset: v43PaperAsset } = ticket35V2Source()
  const canonicalReference = ticket35V4Reference()
  const grammarFillAuthority = grammarFillRhythmForPaperAuthority({
    paperId: canonicalReference.paperId,
    manifestVersion: 45,
  })
  assert.equal(grammarFillAuthority.version, '7', 'Ticket 35 selects the bound Grammar Fill v7 authority')
  assert.equal(
    grammarFillAuthority.ruleVerticalGeometry.verticalAlignment,
    'blank-bottom',
    'Ticket 35 Grammar Fill v7 retires the independent upward lift into the shared bottom rule relation',
  )
  assert.equal(
    Object.hasOwn(grammarFillAuthority.ruleVerticalGeometry, 'rendererMapping'),
    false,
    'Ticket 35 Grammar Fill v7 has no independent Screen/Print rule lift',
  )
  assert.throws(
    () => grammarFillBlankRulingForRhythm(grammarFillRhythmForPaperAuthority({
      paperId: canonicalReference.paperId,
      manifestVersion: 43,
    })),
    /bound bottom-rule authority/,
    'the contradictory v6 lift cannot fall through to an unversioned shared blank ruling',
  )
  const v4Root = path.join(rootDir, 'ticket-35-v4-publication')
  cpSync(
    path.join(ticket35PublicationStore, fixture.source.paperId),
    path.join(v4Root, fixture.source.paperId),
    { recursive: true },
  )
  // This test verifies content/geometry, not the separately tested searcher.
  // Add a bound plan only to its disposable copy; preserve the historical store.
  const candidate = JSON.parse(readFileSync(
    'test-fixtures/paper-import/paper-canonical-ticket-35-owner-qa-content-successor/paper-2026-i-v1/import-candidate-v1.json', 'utf8'))
  const versionDir = path.join(v4Root, canonicalReference.paperId, 'versions', `v${canonicalReference.sourceAssetVersion}`)
  assert.equal(sha256(readFileSync(path.join(versionDir, 'paper-asset.json'))), candidate.source.sha256)
  const plan = { schemaVersion: 'paper-pagination-plan-v4', paperId: canonicalReference.paperId,
    sourceDigest: candidate.source.sha256, candidateDigest: candidate.candidateDigest,
    editions: { largeNoListening: { targetPages: 10, includeListening: false, omitCover: false,
      coverGapsPt: null, allowSplitOptionBank: false, breakSlotIds: ['writing.application', 'writing.continuation'],
      layout: { profile: 'student-friendly-v1', fontSizePt: 12, figureLayout: 'natural',
        answerBoxHeightsMm: { application: 65, continuation: 57 } } } } }
  writeFileSync(path.join(versionDir, 'pagination-plan.json'), `${stableStringify(plan)}\n`)
  writeFileSync(path.join(versionDir, 'import-meta.json'), `${stableStringify({ paginationPlanBinding: {
    schemaVersion: 'paper-pagination-binding-v1', paperId: canonicalReference.paperId,
    sourceAssetVersion: canonicalReference.sourceAssetVersion, sourceDigest: candidate.source.sha256,
    canonicalSourceDigest: candidate.source.sha256, candidateDigest: candidate.candidateDigest, planDigest: digestJson(plan),
  } })}\n`)
  const outputDir = provisionActualArtifacts
    ? path.resolve('.scratch', 'ticket-35-owner-qa', execFileSync(
        'git', ['rev-parse', '--short=12', 'HEAD'], { encoding: 'utf8' },
      ).trim())
    : null
  if (outputDir) mkdirSync(outputDir, { recursive: true })

  const v43Root = path.join(rootDir, 'ticket-35-v43-publication')
  cpSync(ticket35PublicationStore, v43Root, { recursive: true })
  const v43Publication = JSON.parse(readFileSync(path.join(
    v43Root,
    fixture.source.paperId,
    'versions',
    'v2',
    'canonical',
    'canonical-paper-publication-v43.json',
  ), 'utf8'))
  writeFileSync(path.join(
    v43Root,
    fixture.source.paperId,
    'latest',
    'canonical-paper-publication-ref-v1.json',
  ), `${stableStringify({
    paperId: fixture.source.paperId,
    publicationDigest: v43Publication.publicationDigest,
    sourceAssetVersion: 2,
    versionName: 'v2',
  })}\n`)
  const v43Db = new DatabaseSync(path.join(v43Root, 'publication.sqlite'))
  try {
    v43Db.prepare(
      'UPDATE canonical_paper_publications SET is_current = 0 WHERE paper_id = ?',
    ).run(fixture.source.paperId)
    v43Db.prepare(
      'UPDATE canonical_paper_publications SET is_current = 1 WHERE paper_id = ? AND version_name = ?',
    ).run(fixture.source.paperId, 'v2')
  } finally {
    v43Db.close()
  }

  let screenObservation
  const fixtureDb = new DatabaseSync(path.join(ticket35PublicationStore, 'publication.sqlite'), {
    readOnly: true,
  })
  try {
    let publicationScanAttempted = false
    const unboundRuntime = createCanonicalConsumerRuntime({
      rootDir: ticket35PublicationStore,
      db: new Proxy(fixtureDb, {
        get(target, property, receiver) {
          if (property !== 'prepare') return Reflect.get(target, property, receiver)
          return (sql) => {
            if (/SELECT\s+paper_id\s+FROM\s+canonical_paper_publications/i.test(String(sql))) {
              publicationScanAttempted = true
            }
            return target.prepare(sql)
          }
        },
      }),
    })
    const unboundItems = ticket35GroupIds.map((groupId) => exportItem(groupId))
    for (const item of unboundItems) delete item.detail.paperId
    const unboundItemsBefore = stableStringify(unboundItems)
    assert.throws(
      () => unboundRuntime.resolveForItems({ consumerId: 'print_pdf', items: unboundItems }),
      { code: 'CANONICAL_CONSUMPTION_REJECTED' },
      'unbound public draft items fail closed instead of inferring a current Publication by group ID',
    )
    assert.equal(publicationScanAttempted, false, 'an unbound draft cannot scan another current Publication for identity')
    assert.equal(stableStringify(unboundItems), unboundItemsBefore, 'unbound identity rejection mutates no draft input')
    const runtime = createCanonicalConsumerRuntime({
      rootDir: ticket35PublicationStore,
      db: fixtureDb,
    })
    const v43RuntimeDb = new DatabaseSync(path.join(v43Root, 'publication.sqlite'), {
      readOnly: true,
    })
    try {
      const v43Consumption = createCanonicalConsumerRuntime({
        rootDir: v43Root,
        db: v43RuntimeDb,
      }).load({ paperId: fixture.source.paperId, consumerId: 'screen' })
      assert.equal(v43Consumption.disposition, 'ready')
      assert.equal(v43Consumption.sourceAssetVersion, 2)
      assert.equal(v43Consumption.authorityRef?.manifestVersion, '43')
      const v43GrammarFillSurface = buildCanonicalConsumptionSurfaceData({
        consumption: v43Consumption,
        familyContractId: 'grammar-fill',
        groupId: 'group-2026-i-grammar-fill',
      })
      assert.equal(
        Object.hasOwn(v43GrammarFillSurface.surfaceData, 'grammarFillScreenRuling'),
        false,
        'v43 carries no v44/v7 Screen ruling projection',
      )
      await assertActualPaperBrowseBoundary({
        readyConsumption: v43Consumption,
        browserAssetSource: {
          ...v43PaperAsset,
          paper: { ...v43PaperAsset.paper, assetVersion: v43Consumption.sourceAssetVersion },
        },
        legacyConsumption: null,
        invalidConsumption: null,
        outputDir: null,
        verifyRejection: false,
        onReady: assertTicket35V43Screen,
      })
    } finally {
      v43RuntimeDb.close()
    }
    const screenConsumption = runtime.load({ paperId: fixture.source.paperId, consumerId: 'screen' })
    assert.equal(screenConsumption.disposition, 'ready')
    assert.equal(screenConsumption.sourceAssetVersion, 4)
    assert.equal(screenConsumption.authorityRef?.manifestVersion, '45')
    const grammarFillScreenSurface = buildCanonicalConsumptionSurfaceData({
      consumption: screenConsumption,
      familyContractId: 'grammar-fill',
      groupId: 'group-2026-i-grammar-fill',
    })
    assert.equal(
      grammarFillScreenSurface.surfaceData.grammarFillScreenRuling?.rhythmSchemaVersion,
      'grammar-fill-rhythm-v7',
      'the v44 Screen surface derives its rule from the exact bound v7 authority before PaperSurface receives it',
    )
    await assertActualPaperBrowseBoundary({
      readyConsumption: screenConsumption,
      // The fixture reads the sealed Ticket 26 compatibility evidence, whose
      // historical header predates the exact publication returned by /open.
      browserAssetSource: {
        ...paperAsset,
        paper: { ...paperAsset.paper, assetVersion: screenConsumption.sourceAssetVersion },
      },
      legacyConsumption: null,
      invalidConsumption: null,
      outputDir: null,
      verifyRejection: false,
      onReady: async (page) => {
        screenObservation = await assertTicket35Screen(page, paperAsset, outputDir)
      },
    })
  } finally {
    fixtureDb.close()
  }

  await assertTicket35BatchAssetIdentity({ rootDir, paperAsset, canonicalReference })

  await withActualDraftApi({
    fixtureRoot: path.join(rootDir, 'ticket-35-v4-http'),
    paperAssetsRoot: v4Root,
    canonicalReference,
    groupIds: ticket35GroupIds,
  }, async ({ baseUrl, draftPaperId }) => {
    const playwright = await import('../app/node_modules/playwright/index.js')
    const browser = await playwright.default.chromium.launch({ headless: true, channel: 'chromium' })
    try {
      const page = await browser.newPage()
      const { notice, starters } = ticket35WritingSourceText(paperAsset)
      const ownerQaPrintObservations = []
      for (const edition of ['student']) {
        const htmlResponse = await fetchPublic(
          `${baseUrl}/api/draft-papers/${draftPaperId}/print-html?product=${edition}`,
        )
        const html = await htmlResponse.text()
        assert.equal(htmlResponse.status, 200, `v3 complete ${edition} public Print HTML succeeds: ${html}`)
        await page.setContent(html, { waitUntil: 'load' })
        const observation = await page.evaluate(({
          noticeText,
          starterLines,
          ozoneText,
          legacyOzoneText,
          applicationTitle,
        }) => {
          const application = document.querySelector('[data-canonical-group-id="group-2026-i-writing-application"]')
          const continuation = document.querySelector('[data-canonical-group-id="group-2026-i-writing-continuation"]')
          const grammarBlank = document.querySelector('[data-canonical-group-type="grammarFill"] .print-blank')
          const clozeRow = document.querySelector('[data-canonical-group-type="cloze"] .options-inline--numbered')
          const clozeNumber = clozeRow?.querySelector('.qnum')
          const clozeFirstLabel = clozeRow?.querySelector('[data-canonical-cloze-rhythm-role="choice_label"]')
          const clozePassage = document.querySelector('[data-canonical-group-type="cloze"] [data-canonical-cloze-rhythm-role="passage_body_line"]')
          const headingNodes = [...document.querySelectorAll(
            '.section-header, [data-canonical-writing-chrome-role="part_heading"]',
          )]
          const part = headingNodes.find((node) => node.textContent?.includes('第四部分'))
          const peer = headingNodes.find((node) => node.textContent?.includes('第三部分'))
          const font = (node) => node ? (() => {
            const style = getComputedStyle(node)
            return [style.fontFamily, style.fontSize, style.fontWeight, style.fontVariantNumeric]
          })() : null
          const normalize = (value) => value.replace(/\s+/g, ' ').trim()
          const response = application?.querySelector('[data-canonical-answer-region-ref]')
          const continuationResponse = continuation?.querySelector('[data-canonical-answer-region-ref]')
          // draft-paper-v2: the draft 学生卷 is one natural render, so the
          // Continuation material may continue onto the next page as a second
          // fragment. Spec section 3 rule 5 still holds: the material's last
          // block and the whole answer box share one page (one fragment).
          const continuationFragments = [...document.querySelectorAll('[data-canonical-group-id="group-2026-i-writing-continuation"]')]
          const continuationResponses = continuationFragments.flatMap((fragment) => [...fragment.querySelectorAll('[data-canonical-answer-region-ref]')])
          const starterOccurrences = starterLines.map((starter) => {
            const matches = continuationFragments.flatMap((fragment) => [...fragment.querySelectorAll('p')])
              .filter((node) => normalize(node.textContent || '').includes(normalize(starter)))
            const inside = matches.filter((node) => continuationResponses.some((region) => region.contains(node))).length
            return { total: matches.length, inside, outside: matches.length - inside }
          })
          const blankGeometry = Object.fromEntries([
            ['q36', 'q-2026-i-036'],
            ['q41', 'q-2026-i-041'],
            ['q56', 'q-2026-i-056'],
          ].map(([key, questionId]) => {
            const blank = document.querySelector(`[data-canonical-question-id="${questionId}"] .print-blank`)
            const number = blank?.querySelector('.print-blank-num')
            const blankStyle = blank ? getComputedStyle(blank) : null
            const numberStyle = number ? getComputedStyle(number) : null
            const blankRect = blank?.getBoundingClientRect()
            const numberRect = number?.getBoundingClientRect()
            const fontSize = Number.parseFloat(numberStyle?.fontSize || '')
            return [key, {
              fontSizePx: fontSize,
              blankWidthEm: (blankRect?.width ?? Number.NaN) / fontSize,
              blankLineHeightRatio: Number.parseFloat(blankStyle?.lineHeight || '') / fontSize,
              numberLineHeightRatio: Number.parseFloat(numberStyle?.lineHeight || '') / fontSize,
              numberBoxBottomGapPx: blankRect && numberRect
                ? blankRect.bottom - numberRect.bottom
                : Number.NaN,
            }]
          }))
          return {
            groupIds: [...document.querySelectorAll('[data-canonical-group-id]')]
              .map((node) => node.getAttribute('data-canonical-group-id'))
              .filter((id, index, ids) => index === 0 || id !== ids[index - 1]),
            partHeadings: headingNodes.map((node) => node.textContent?.trim()),
            applicationNoticeBeforeResponse: Boolean(
              application && response
              && normalize(application.innerText).includes(normalize(noticeText))
              && application.querySelector('.canonical-application-prompt, .canonical-legacy-opaque-source')?.getBoundingClientRect().bottom
                <= response.getBoundingClientRect().top,
            ),
            startersInResponse: starterLines.every((starter) => Boolean(
              [...document.querySelectorAll('[data-canonical-starter-id]')]
                .find((node) => node.textContent?.trim() === starter)
                ?.closest('[data-canonical-answer-region-ref]'),
            )),
            starterOccurrences,
            continuationBoxFragments: continuationFragments.filter((fragment) =>
              fragment.querySelector('[data-canonical-answer-region-ref]')).length,
            // The tail is one unbroken block: it sits in exactly one page fragment,
            // and that fragment also holds the answer box.
            continuationTailFragments: continuationFragments.filter((fragment) =>
              fragment.querySelector('[data-draft-continuation-tail]')).length,
            continuationTailWithBox: continuationFragments
              .filter((fragment) => fragment.querySelector('[data-draft-continuation-tail]'))
              .every((fragment) => fragment.querySelector('[data-canonical-answer-region-ref]')),
            figureCaptions: [...document.querySelectorAll('figcaption')].map((node) => node.textContent?.trim()),
            publicProvenanceAttributes: [...document.querySelectorAll(
              '[data-canonical-media-sha256], [data-canonical-source-artifact-id]',
            )].map((node) => node.getAttributeNames().filter((name) => name.startsWith('data-canonical-'))),
            grammarRule: grammarBlank ? getComputedStyle(grammarBlank).backgroundImage : '',
            grammarStroke: grammarBlank?.querySelector('.print-blank-rule path')?.getAttribute('stroke-width'),
            grammarPseudo: grammarBlank ? getComputedStyle(grammarBlank, '::after').content : null,
            clozeNumberOffset: clozeRow && clozeNumber ? clozeNumber.getBoundingClientRect().left - clozeRow.getBoundingClientRect().left : Number.NaN,
            clozeNumberToFirstLabelGap: clozeNumber && clozeFirstLabel
              ? clozeFirstLabel.getBoundingClientRect().left - clozeNumber.getBoundingClientRect().right
              : Number.NaN,
            clozeNumberToPassageContinuationOffset: clozeNumber && clozePassage
              ? clozeNumber.getBoundingClientRect().left - clozePassage.getBoundingClientRect().left
              : Number.NaN,
            writingHeading: font(part),
            peerHeading: font(peer),
            ownerQaContent: {
              hasOzoneEmDash: document.body.innerText.includes(ozoneText),
              hasLegacyOzoneText: document.body.innerText.includes(legacyOzoneText),
              applicationTitleOccurrences: application
                ? application.innerText.split(applicationTitle).length - 1
                : 0,
              applicationTitleInsideResponse: response
                ? response.innerText.split(applicationTitle).length - 1
                : 0,
              blankGeometry,
            },
          }
        }, {
          noticeText: notice,
          starterLines: starters,
          ozoneText: ownerQaOzoneText,
          legacyOzoneText: ownerQaLegacyOzoneText,
          applicationTitle: ownerQaApplicationTitle,
        })
        assert.deepEqual(observation.groupIds.filter(Boolean), ticket35GroupIds, `v3 complete ${edition} document retains all canonical groups in source order`)
        assert.equal(observation.partHeadings.some((text) => text?.includes('第二部分')), true, `v3 complete ${edition} document retains Reading chrome`)
        assert.equal(observation.partHeadings.some((text) => text?.includes('第三部分')), true, `v3 complete ${edition} document retains Language chrome`)
        assert.equal(observation.partHeadings.some((text) => text?.includes('第四部分')), true, `v3 complete ${edition} document retains Writing chrome: ${JSON.stringify(observation)}`)
        assert.equal(observation.applicationNoticeBeforeResponse, true, `v3 complete ${edition} Print keeps the exact Application notice before its response box`)
        assert.equal(observation.startersInResponse, true, `v3 complete ${edition} Print puts both Continuation starters inside the response box`)
        assert.deepEqual(
          observation.starterOccurrences,
          starters.map(() => ({ total: 1, inside: 1, outside: 0 })),
          `v3 complete ${edition} Print renders each Continuation starter exactly once inside its response box: ${JSON.stringify(observation)}`,
        )
        assert.equal(observation.continuationBoxFragments, 1, `v3 complete ${edition} Print keeps the Continuation answer box on one page`)
        assert.equal(observation.continuationTailFragments, 1,
          `v3 complete ${edition} Print keeps the Continuation material's last block in one page fragment`)
        assert.equal(observation.continuationTailWithBox, true,
          `v3 complete ${edition} Print keeps the Continuation material's last block on the answer box's page`)
        assert.deepEqual(observation.figureCaptions, [], `v3 complete ${edition} Print hides internal figure provenance captions`)
        assert.deepEqual(observation.publicProvenanceAttributes, [], `v3 complete ${edition} Print emits no public provenance attributes`)
        assert.equal(observation.grammarRule, 'none', `v3 complete ${edition} PDF uses a vector rule rather than a background rectangle`)
        assert.equal(observation.grammarStroke, '1', `v3 complete ${edition} PDF retains the shared inline blank stroke`)
        assert.equal(observation.grammarPseudo, 'none', `v3 complete ${edition} Print has no independent Grammar Fill rule lift`)
        assert.equal(Math.abs(observation.clozeNumberOffset) <= 0.5, true, `v3 complete ${edition} Print starts Cloze question labels at the passage boundary`)
        assert.equal(Math.abs(observation.clozeNumberToPassageContinuationOffset) <= 0.5, true, `v3 complete ${edition} Print aligns the Cloze qnum box with the passage continuation boundary`)
        assert.equal(Math.abs(observation.clozeNumberToFirstLabelGap) <= 0.5, true, `v3 complete ${edition} Print has no added qnum-box→A layout gap`)
        assert.deepEqual(observation.writingHeading, observation.peerHeading, `v3 complete ${edition} Print gives every part score run one typographic treatment`)
        ownerQaPrintObservations.push({
          edition,
          ...observation.ownerQaContent,
        })
        const pdfResponse = await fetchPublic(
          `${baseUrl}/api/draft-papers/${draftPaperId}/print-pdf`,
          {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ product: edition }),
          },
        )
        const pdfBytes = Buffer.from(await pdfResponse.arrayBuffer())
        assert.equal(pdfResponse.status, 200, `v3 complete ${edition} public Print PDF succeeds: ${pdfBytes.toString('utf8')}`)
        assert.equal(pdfBytes.subarray(0, 4).toString(), '%PDF')
        readPdfColumnStarts(
          pdfBytes,
          outputDir || rootDir,
          `v3 complete ${edition} public Print PDF`,
          // Four Reading Groups (15) and Seven Choices (5) precede Cloze.
          [21, 35],
        )
        if (outputDir) {
          writeFileSync(path.join(outputDir, `print-${edition}.html`), html)
          writeFileSync(path.join(outputDir, `print-${edition}.pdf`), pdfBytes)
        }
      }
      const compactBlankGeometry = (geometry) => Object.entries(geometry).every(([key, value]) => (
        Math.abs(value.fontSizePx - 16) <= 0.02
        && Math.abs(value.blankWidthEm - ownerQaBlankWidthsEm[key]) <= 0.002
        && Math.abs(value.blankLineHeightRatio - 1.05) <= 0.02
        && Math.abs(value.numberLineHeightRatio - 1.05) <= 0.02
        && Math.abs(value.numberBoxBottomGapPx) <= 0.02
      ))
      const sharedPrintLineHeight = (geometry) => {
        const ratios = Object.values(geometry).map((value) => value.numberLineHeightRatio)
        return Math.max(...ratios) - Math.min(...ratios) <= 0.001
      }
      assert.deepEqual(
        {
          screen: {
            hasOzoneEmDash: screenObservation.ownerQaContent.hasOzoneEmDash,
            hasLegacyOzoneText: screenObservation.ownerQaContent.hasLegacyOzoneText,
            applicationTitleOccurrences: screenObservation.ownerQaContent.applicationTitleOccurrences,
            applicationTitleInsideResponse: screenObservation.ownerQaContent.applicationTitleInsideResponse,
            q36BottomRule: screenObservation.ownerQaContent.screenQ36BlankBottomRelation,
          },
          print: ownerQaPrintObservations.map((entry) => ({
            edition: entry.edition,
            hasOzoneEmDash: entry.hasOzoneEmDash,
            hasLegacyOzoneText: entry.hasLegacyOzoneText,
            applicationTitleOccurrences: entry.applicationTitleOccurrences,
            applicationTitleInsideResponse: entry.applicationTitleInsideResponse,
            compactBlankGeometry: compactBlankGeometry(entry.blankGeometry),
            sharedPrintLineHeight: sharedPrintLineHeight(entry.blankGeometry),
          })),
        },
        {
          screen: {
            hasOzoneEmDash: true,
            hasLegacyOzoneText: false,
            applicationTitleOccurrences: 1,
            applicationTitleInsideResponse: 1,
            q36BottomRule: { alignItems: 'flex-end', borderBottomWidth: '1px' },
          },
          print: ['student'].map((edition) => ({
            edition,
            hasOzoneEmDash: true,
            hasLegacyOzoneText: false,
            applicationTitleOccurrences: 1,
            applicationTitleInsideResponse: 1,
            compactBlankGeometry: true,
            sharedPrintLineHeight: true,
          })),
        },
        'Ticket 35 Owner QA content and shared Print blank geometry are source-true on every public surface',
      )
    } finally {
      await browser.close()
    }
  })
}

function cloneCanonicalPaperRoot(sourceRoot, targetRoot) {
  mkdirSync(targetRoot, { recursive: true })
  cpSync(
    path.join(sourceRoot, fixture.source.paperId),
    path.join(targetRoot, fixture.source.paperId),
    { recursive: true },
  )
}

function createPartialPublicationRoot(sourceRoot, targetRoot, reference) {
  cloneCanonicalPaperRoot(sourceRoot, targetRoot)
  const versionRoot = path.join(
    targetRoot,
    reference.paperId,
    'versions',
    reference.versionName,
  )
  const groupsPath = path.join(
    versionRoot,
    'canonical',
    'canonical-question-groups-v1.json',
  )
  const groups = JSON.parse(readFileSync(groupsPath, 'utf8'))
  groups.groups = groups.groups.filter(
    (group) => group.identity.groupId !== 'group-2026-i-grammar-fill',
  )
  const groupsBytes = Buffer.from(`${stableStringify(groups)}\n`)
  writeFileSync(groupsPath, groupsBytes)

  const canonicalDir = path.join(versionRoot, 'canonical')
  const manifestName = readdirSync(canonicalDir).find(
    (name) => /^canonical-paper-publication-v\d+\.json$/.test(name),
  )
  assert.ok(manifestName, 'partial fixture finds the sealed Publication manifest')
  const manifestPath = path.join(canonicalDir, manifestName)
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  const descriptor = manifest.artifacts.find(
    (artifact) => artifact.role === 'question_groups',
  )
  descriptor.byteLength = groupsBytes.byteLength
  descriptor.sha256 = sha256(groupsBytes)
  manifest.publicationDigest = digestJson(withoutKey(manifest, 'publicationDigest'))
  writeFileSync(manifestPath, `${stableStringify(manifest)}\n`)

  const latestDir = path.join(targetRoot, reference.paperId, 'latest')
  const latestName = readdirSync(latestDir).find((name) => name.endsWith('.json'))
  assert.ok(latestName, 'partial fixture finds the latest Publication reference')
  const latestPath = path.join(latestDir, latestName)
  const latest = JSON.parse(readFileSync(latestPath, 'utf8'))
  latest.publicationDigest = manifest.publicationDigest
  writeFileSync(latestPath, `${stableStringify(latest)}\n`)
  return { ...reference, publicationDigest: manifest.publicationDigest }
}

function createCorruptPublicationRoot(sourceRoot, targetRoot, reference) {
  cloneCanonicalPaperRoot(sourceRoot, targetRoot)
  const groupsPath = path.join(
    targetRoot,
    reference.paperId,
    'versions',
    reference.versionName,
    'canonical',
    'canonical-question-groups-v1.json',
  )
  writeFileSync(groupsPath, `${readFileSync(groupsPath, 'utf8')} `)
}

if (process.argv.includes('--ticket35-asset-identity-only')) {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'eqb-canonical-asset-identity-'))
  try {
    await assertTicket35BatchAssetIdentity({
      rootDir,
      paperAsset: ticket35V4Source().paperAsset,
      canonicalReference: ticket35V4Reference(),
    })
    console.log('PASS Ticket 35 immutable asset identity in single, batch and public draft admission')
  } finally {
    rmSync(rootDir, { recursive: true, force: true })
  }
  process.exit(0)
}

const rootDir = mkdtempSync(path.join(tmpdir(), 'eqb-canonical-consumption-'))
const db = new DatabaseSync(path.join(rootDir, 'publication.sqlite'))

try {
  publishCanonicalPaperPublication({
    rootDir,
    db,
    request: fixture.request,
    sourceAssetVersion: 1,
    sourceAsset: fixture.sourceAsset,
  })
  const publishedGrammarFillAnalysisDir = path.join(
    rootDir,
    fixture.source.paperId,
    'latest',
    'analyses',
  )
  mkdirSync(publishedGrammarFillAnalysisDir, { recursive: true })
  writeFileSync(
    path.join(
      publishedGrammarFillAnalysisDir,
      'grammar-fill-analysis-v1.json',
    ),
    grammarFillAnalysisBytes,
  )
  const store = {
    ...createFileSystemCanonicalPublicationStore({ rootDir, db }),
    projectLegacyFamily: async ({ familyContractId }) => [
      { kind: 'legacy_family', familyContractId },
    ],
  }
  const runtime = createCanonicalConsumerRuntime({ rootDir, db })
  const screenConsumption = runtime.load({
    paperId: fixture.source.paperId,
    consumerId: 'screen',
  })
  assert.equal(screenConsumption.disposition, 'ready')
  assert.equal(
    screenConsumption.selections.find(
      (selection) => selection.familyContractId === 'cloze',
    )?.mode,
    'canonical',
  )
  const screenRoute = createPaperCanonicalConsumerRoutes()[0]
  let screenRouteResult = null
  await screenRoute.handle({
    response: { setHeader() {} },
    url: new URL(
      `http://eqb.test/api/paper-canonical/consumption?paperId=${fixture.source.paperId}`,
    ),
    context: {
      loadCanonicalConsumption: runtime.load,
      sendJson: (_response, status, body) => {
        screenRouteResult = { status, body }
      },
    },
  })
  assert.equal(screenRouteResult.status, 200)
  assert.equal(screenRouteResult.body.publicationDigest, screenConsumption.publicationDigest)
  const publicExports = createExportImplementation({
    rootDir,
    exportDir: path.join(rootDir, 'exports'),
    getQuestionGroupDetail: (groupId) =>
      items.find((item) => item.detail.id === groupId)?.detail || null,
    buildPrintHtml,
    paperAssetsDir: rootDir,
    resolveCanonicalConsumption: runtime.resolveForItems,
  })
  const publicInput = {
    title: asset.paper.title,
    versionType: 'student',
    printStyle: 'exam',
    items: items.map((item) => ({
      questionGroupId: item.detail.id,
      score: item.score,
    })),
    blocks,
    questionNumberStart: 41,
  }
  const publicPrint = publicExports.exportPrintHtml(publicInput)
  const publicTeacherPrint = publicExports.exportPrintHtml({
    ...publicInput,
    versionType: 'teacher',
  })
  assert.equal(
    publicPrint.normalizationDiagnostics.filter(
      (diagnostic) => diagnostic.source === 'whole-paper-consumption',
    ).length,
    2,
  )
  assert.equal(
    (publicPrint.body.match(/data-canonical-placement-signature=/g) || []).length,
    15,
  )
  const signatures = new Map()
  for (const [consumerId, consumerContract] of Object.entries(consumerContractRefs)) {
    const consumption = await loadPaperForConsumption({
      paperId: fixture.source.paperId,
      consumerContract,
    }, store)
    assert.equal(consumption.disposition, 'ready')

    const cloze = projectCanonicalConsumerGroup({
      consumption,
      familyContractId: 'cloze',
      groupId: 'group-2026-i-cloze',
    })
    const grammar = projectCanonicalConsumerGroup({
      consumption,
      familyContractId: 'grammar-fill',
      groupId: 'group-2026-i-grammar-fill',
    })
    assert.equal(cloze.questions.length, 15)
    assert.equal(grammar.questions.length, 10)
    assert.equal(cloze.paragraphs.flatMap((paragraph) => paragraph.nodes).filter((node) => node.type === 'blank').length, 15)
    assert.equal(grammar.paragraphs.flatMap((paragraph) => paragraph.nodes).filter((node) => node.type === 'blank').length, 10)
    assert.equal(cloze.questions.every((question) => question.layoutPlan?.status === 'selected'), true)
    signatures.set(consumerId, {
      semantic: [cloze.semanticSignature, grammar.semanticSignature],
      placement: cloze.questions.map((question) => question.placementSignature),
    })

    if (consumerId === 'screen') {
      const screenArtifact = buildCanonicalConsumptionSurfaceData({
        consumption: screenRouteResult.body,
        familyContractId: 'cloze',
        groupId: 'group-2026-i-cloze',
      })
      assert.equal(screenArtifact.surfaceData.semanticParagraphs.length, 4)
      assert.deepEqual(
        screenArtifact.placementSignatures,
        cloze.questions.map((question) => question.placementSignature),
      )
      assert.equal(
        screenArtifact.surfaceData.questions.every(
          (question) => question.canonicalPlacement?.mode === 'four_columns',
        ),
        true,
      )
      assert.deepEqual(
        screenArtifact.surfaceData.questions[0].canonicalPlacement,
        {
          mode: 'four_columns',
          signature: cloze.questions[0].placementSignature,
          rowWidthPt: 438.2,
          columnStartsPt: [17.3, 127.8, 231.9, 336.55],
          columnWidthsPt: [110.5, 104.1, 104.65, 101.65],
        },
      )
      artifactProof.screen = {
        cloze: screenArtifact,
        grammar: buildCanonicalConsumptionSurfaceData({
          consumption: screenRouteResult.body,
          familyContractId: 'grammar-fill',
          groupId: 'group-2026-i-grammar-fill',
        }),
      }
    }
    if (consumerId === 'print_pdf') {
      const studentGrammarFillChrome =
        loadCanonicalGrammarFillPrintChrome({
          exportItems: items,
          canonicalConsumption: consumption,
          paperAssetsDir: rootDir,
          versionType: 'student',
        })
      const teacherGrammarFillChrome =
        loadCanonicalGrammarFillPrintChrome({
          exportItems: items,
          canonicalConsumption: consumption,
          paperAssetsDir: rootDir,
          versionType: 'teacher',
        })
      const student = buildPrintHtml({
        title: asset.paper.title,
        versionType: 'student',
        printStyle: 'exam',
        items,
        blocks,
        questionNumberStart: 41,
        canonicalConsumption: consumption,
        grammarFillChrome: studentGrammarFillChrome,
      })
      artifactProof.historicalPrint = buildPrintHtml({
        title: asset.paper.title, versionType: 'student', printStyle: 'exam',
        items, blocks, questionNumberStart: 41,
        canonicalConsumption: { ...consumption, consumerContractRef: {
          id: 'print_pdf', version: historicalPrint.version, digest: historicalPrint.contractDigest,
        } },
        grammarFillChrome: studentGrammarFillChrome,
      })
      const teacher = buildPrintHtml({
        title: asset.paper.title,
        versionType: 'teacher',
        printStyle: 'exam',
        items,
        blocks,
        questionNumberStart: 41,
        canonicalConsumption: consumption,
        grammarFillChrome: teacherGrammarFillChrome,
      })
      assert.equal(student.includes('teacher supplement'), false)
      assert.equal(student.includes('teacher explanation'), false)
      assert.equal(teacher.includes('teacher supplement'), true)
      assert.equal((student.match(/class="print-blank-num"/g) || []).length, 25)
      const oldContract = JSON.parse(readFileSync(new URL('../standards/paper-canonical/consumers/print-pdf-v44.json', import.meta.url), 'utf8'))
      const historical = buildPrintHtml({
        title: asset.paper.title, versionType: 'student', printStyle: 'exam', items, blocks,
        questionNumberStart: 41, grammarFillChrome: studentGrammarFillChrome,
        canonicalConsumption: { ...consumption, consumerContractRef: {
          id: oldContract.consumerId, version: oldContract.version, digest: oldContract.contractDigest,
        } },
      })
      const { chromium } = await import('../app/node_modules/playwright/index.mjs')
      const spacingBrowser = await chromium.launch({ headless: true, channel: 'chromium' })
      try {
        const spacingPage = await spacingBrowser.newPage()
        for (const [html, legacy] of [[student, false], [teacher, false], [historical, true]]) {
          await spacingPage.setContent(html)
          const measured = await spacingPage.locator('.print-blank-unit').evaluateAll(units => units.map(unit => {
            const blank = unit.querySelector('.print-blank')
            const hint = unit.querySelector('.print-blank-hint')
            const rule = blank.querySelector('.print-blank-rule')
            const stroke = rule?.querySelector('path')
            return {
              rule: rule ? {
                thicknessPt: Number(stroke.getAttribute('stroke-width')) * stroke.getScreenCTM().d * 0.75,
                bottomDifference: rule.getBoundingClientRect().bottom - blank.getBoundingClientRect().bottom,
                widthDifference: rule.getBoundingClientRect().width - blank.getBoundingClientRect().width,
                background: getComputedStyle(blank).backgroundImage,
              } : null,
              sourceSpacing: unit.dataset.blankSpacing,
              grammar: unit.hasAttribute('data-canonical-grammar-fill-unit'),
              hint: !!hint,
              margin: [getComputedStyle(blank).marginLeft, getComputedStyle(blank).marginRight],
              widthDifference: unit.getBoundingClientRect().width - blank.getBoundingClientRect().width,
              gap: parseFloat(getComputedStyle(unit).columnGap),
              fontSize: parseFloat(getComputedStyle(unit).fontSize),
            }
          }))
          assert.equal(measured.length, 25)
          if (legacy) {
            assert(measured.every(row => row.rule === null), 'historical consumers retain their original ruling')
            assert(measured.every(row => row.sourceSpacing === undefined))
            assert(measured.every(row => row.margin.every(value => Math.abs(parseFloat(value) / row.fontSize - (row.grammar ? 0 : 0.15)) < 0.001)), 'old consumer keeps external margins')
          } else {
            assert(measured.every(row => row.rule && Math.abs(row.rule.thicknessPt - 0.5) < 0.001
              && Math.abs(row.rule.bottomDifference) < 0.01 && Math.abs(row.rule.widthDifference) < 0.01
              && row.rule.background === 'none'), 'each current blank has one bottom-aligned 0.5pt vector rule, not a snapped background rectangle')
            assert(measured.every(row => row.sourceSpacing === 'source-text' && row.margin.every(value => value === '0px')))
          }
          const hintless = measured.filter(row => row.grammar && !row.hint)
          const hinted = measured.filter(row => row.grammar && row.hint)
          assert(hintless.length > 0 && hinted.length > 0, 'exercise both grammar states')
          assert(hintless.every(row => Math.abs(row.widthDifference - (legacy ? row.fontSize * 0.5 : 0)) < 0.1
            && Math.abs(row.gap - (legacy ? row.fontSize * 0.5 : 0)) < 0.1), 'hintless geometry follows the bound consumer, not latest policy')
          assert(hinted.every(row => Math.abs(row.gap / row.fontSize - 0.5) < 0.001), 'real hint retains 0.5em gap')
        }
      } finally {
        await spacingBrowser.close()
      }
      assert.equal(
        (student.match(/data-canonical-placement-signature=/g) || []).length,
        15,
      )
      assert.equal(
        (
          student.match(
            /grid-template-columns:minmax\(0, 110\.5fr\) minmax\(0, 104\.1fr\) minmax\(0, 104\.65fr\) minmax\(0, 101\.65fr\)/g,
          ) || []
        ).length,
        15,
      )
      assert.equal(
        (
          student.match(
            /data-canonical-column-starts-pt="17\.3,127\.8,231\.9,336\.55"/g,
          ) || []
        ).length,
        0,
      )
      artifactProof.print = { student, teacher }
    }

  }
  assert.deepEqual(signatures.get('screen'), signatures.get('print_pdf'))
  artifactProof.print = {
    student: publicPrint.body,
    teacher: publicTeacherPrint.body,
  }

  const complete = await loadPaperForConsumption({
    paperId: fixture.source.paperId,
    consumerContract: consumerContractRefs.screen,
  }, store)
  const oneColumnConsumption = structuredClone(await loadPaperForConsumption({
    paperId: fixture.source.paperId,
    consumerContract: consumerContractRefs.print_pdf,
  }, store))
  const oneColumnOccurrence = oneColumnConsumption.selections
    .find((selection) => selection.familyContractId === 'cloze')
    .projectedOccurrences[0]
  for (const option of oneColumnOccurrence.choices.sets[0].options) {
    option.content[0].text = Array.from({ length: 24 }, () => 'word').join(' ')
  }
  assert.throws(
    () => projectCanonicalConsumerGroup({
      consumption: oneColumnConsumption,
      familyContractId: 'cloze',
      groupId: 'group-2026-i-cloze',
    }),
    { code: 'CANONICAL_CONSUMPTION_REJECTED' },
    'post-loader Cloze text mutation cannot manufacture a valid long-option variant',
  )
  assert.throws(
    () => buildPrintHtml({
      title: asset.paper.title,
      versionType: 'student',
      printStyle: 'exam',
      items: [items[0]],
      blocks: [blocks[0]],
      questionNumberStart: 41,
      canonicalConsumption: oneColumnConsumption,
    }),
    { code: 'CANONICAL_CONSUMPTION_REJECTED' },
    'Print rejects the poisoned Cloze occurrence before rendering',
  )
  const partial = structuredClone(complete)
  partial.selections.find((selection) => selection.familyContractId === 'cloze').projectedOccurrences.pop()
  assert.throws(
    () => projectCanonicalConsumerGroup({
      consumption: partial,
      familyContractId: 'cloze',
      groupId: 'group-2026-i-cloze',
    }),
    { code: 'CANONICAL_CONSUMPTION_REJECTED' },
  )
  const fakePreV18Consumption = structuredClone(complete)
  fakePreV18Consumption.authorityRef = {
    manifestId: manifestV17.manifestId,
    manifestVersion: manifestV17.version,
    manifestDigest: digestJson(manifestV17),
  }
  const fakePreV18Selection = fakePreV18Consumption.selections.find(
    (selection) => selection.familyContractId === 'cloze',
  )
  delete fakePreV18Selection.projectedOccurrenceDigests
  fakePreV18Selection.projectedOccurrences[0]
    .choices.sets[0].options[0].content[0].text =
      'POISONED FAKE PRE-V18 CLOZE OPTION'
  const fakePreV18Before = stableStringify(fakePreV18Consumption)
  assert.throws(
    () => projectCanonicalConsumerGroup({
      consumption: fakePreV18Consumption,
      familyContractId: 'cloze',
      groupId: 'group-2026-i-cloze',
    }),
    { code: 'CANONICAL_CONSUMPTION_REJECTED' },
    'a current Cloze Plan cannot downgrade integrity through a registered v17 authorityRef',
  )
  assert.throws(
    () => buildCanonicalConsumptionSurfaceData({
      consumption: fakePreV18Consumption,
      familyContractId: 'cloze',
      groupId: 'group-2026-i-cloze',
    }),
    { code: 'CANONICAL_CONSUMPTION_REJECTED' },
    'Screen exposes no artifact for a fake pre-v18 Cloze integrity downgrade',
  )
  assert.throws(
    () => buildPrintHtml({
      title: asset.paper.title,
      versionType: 'student',
      printStyle: 'exam',
      items: [items[0]],
      blocks: [blocks[0]],
      questionNumberStart: 41,
      canonicalConsumption: fakePreV18Consumption,
    }),
    { code: 'CANONICAL_CONSUMPTION_REJECTED' },
    'Print exposes no artifact for a fake pre-v18 Cloze integrity downgrade',
  )
  assert.equal(
    stableStringify(fakePreV18Consumption),
    fakePreV18Before,
    'failed Screen/Print projection does not mutate the poisoned Consumption Plan',
  )
  const legacyRoot = path.join(rootDir, 'legacy-only')
  mkdirSync(path.join(legacyRoot, fixture.source.paperId), { recursive: true })
  writeFileSync(
    path.join(legacyRoot, fixture.source.paperId, 'paper-asset.json'),
    fixture.sourceAsset,
  )
  const legacyDb = new DatabaseSync(path.join(legacyRoot, 'publication.sqlite'))
  const legacyRuntime = createCanonicalConsumerRuntime({
    rootDir: legacyRoot,
    db: legacyDb,
  })
  assert.throws(
    () => legacyRuntime.resolveForItems({
      consumerId: 'screen',
      items,
    }),
    { code: 'CANONICAL_CONSUMPTION_REJECTED' },
    'legacy-only raw fields do not create a Screen plan',
  )
  const databaseLegacyItems = structuredClone(items)
  for (const item of databaseLegacyItems) {
    delete item.detail.paperId
    item.sourcePaperId = 'legacy-paper-ticket-05'
  }
  assert.throws(
    () => legacyRuntime.resolveForItems({
      consumerId: 'print_pdf',
      items: databaseLegacyItems,
    }),
    { code: 'CANONICAL_CONSUMPTION_REJECTED' },
    'DB-only legacy groups do not create a Print/PDF plan',
  )
  const legacyExports = createExportImplementation({
    rootDir,
    exportDir: path.join(rootDir, 'legacy-exports'),
    getQuestionGroupDetail: (groupId) =>
      items.find((item) => item.detail.id === groupId)?.detail || null,
    buildPrintHtml,
    resolveCanonicalConsumption: legacyRuntime.resolveForItems,
  })
  assert.throws(
    () => legacyExports.exportPrintHtml(publicInput),
    { code: 'CANONICAL_CONSUMPTION_REJECTED' },
    'public Print HTML exposes no artifact for legacy-only input',
  )
  const actualOutputDir = provisionActualArtifacts
    ? path.resolve(
        '.scratch',
        'paper-canonical-ticket-05-qa',
        execFileSync('git', ['rev-parse', '--short=12', 'HEAD'], {
          encoding: 'utf8',
        }).trim(),
      )
    : null
  if (actualOutputDir) mkdirSync(actualOutputDir, { recursive: true })
  const browserLegacyConsumption = {
    disposition: 'ready',
    paperId: fixture.source.paperId,
    selections: [
      {
        familyContractId: 'cloze',
        mode: 'legacy',
        groupIds: ['group-2026-i-cloze'],
      },
      {
        familyContractId: 'grammar-fill',
        mode: 'legacy',
        groupIds: ['group-2026-i-grammar-fill'],
      },
    ],
  }
  for (const selection of screenRouteResult.body.selections) {
    if (browserLegacyConsumption.selections.some(
      (candidate) =>
        candidate.familyContractId === selection.familyContractId,
    )) continue
    browserLegacyConsumption.selections.push({
      familyContractId: selection.familyContractId,
      mode: 'legacy',
      groupIds: [...selection.groupIds],
    })
  }
  await assertActualPaperBrowseBoundary({
    readyConsumption: screenRouteResult.body,
    legacyConsumption: browserLegacyConsumption,
    invalidConsumption: partial,
    outputDir: actualOutputDir,
  })
  const canonicalReferenceRow = db.prepare(`
    SELECT paper_id, version_name, source_asset_version, publication_digest
    FROM canonical_paper_publications
    WHERE paper_id = ? AND is_current = 1
  `).get(fixture.source.paperId)
  const canonicalReference = {
    paperId: canonicalReferenceRow.paper_id,
    versionName: canonicalReferenceRow.version_name,
    sourceAssetVersion: canonicalReferenceRow.source_asset_version,
    publicationDigest: canonicalReferenceRow.publication_digest,
  }
  const httpPaperAssetsRoot = path.join(rootDir, 'actual-http-assets')
  const partialPaperAssetsRoot = path.join(rootDir, 'partial-http-assets')
  const corruptPaperAssetsRoot = path.join(rootDir, 'corrupt-http-assets')
  cloneCanonicalPaperRoot(rootDir, httpPaperAssetsRoot)
  const partialReference = createPartialPublicationRoot(
    rootDir,
    partialPaperAssetsRoot,
    canonicalReference,
  )
  createCorruptPublicationRoot(
    rootDir,
    corruptPaperAssetsRoot,
    canonicalReference,
  )
  await assertActualDraftPrintPdfBoundary({
    rootDir,
    paperAssetsRoot: httpPaperAssetsRoot,
    canonicalReference,
    partialPaperAssetsRoot,
    partialReference,
    corruptPaperAssetsRoot,
  })
  await assertWritingDraftGateDoesNotRequireQuestions({
    rootDir,
    paperAssetsRoot: httpPaperAssetsRoot,
    canonicalReference,
  })
  await assertTicket35CompletePublication({ rootDir })
  assertMixedSourceDraftCanonicalComposition()
  assertSingleSourceDraftIgnoresImportPageBreakHint()
  console.log('PASS single-source draft ignores the import page-break hint before 应用文; sourcePageBreakHints keeps it')
  await assertMaterializedDraftRoutes()
  assertDocxSourcedGrammarFillPrintChromeSkipsJsonDigest()
  legacyDb.close()
  const mismatchedBlankJoin = structuredClone(complete)
  const clozeOccurrence = mismatchedBlankJoin.selections
    .find((selection) => selection.familyContractId === 'cloze')
    .projectedOccurrences[0]
  clozeOccurrence.blanks[1].questionId = clozeOccurrence.blanks[0].questionId
  assert.throws(
    () => projectCanonicalConsumerGroup({
      consumption: mismatchedBlankJoin,
      familyContractId: 'cloze',
      groupId: 'group-2026-i-cloze',
    }),
    { code: 'CANONICAL_CONSUMPTION_REJECTED' },
  )
  for (const disposition of ['not_found', 'retryable_unavailable', 'incompatible']) {
    assert.throws(
      () => projectCanonicalConsumerGroup({
        consumption: { disposition },
        familyContractId: 'cloze',
        groupId: 'group-2026-i-cloze',
      }),
      { code: 'CANONICAL_CONSUMPTION_REJECTED' },
    )
  }

  if (provisionActualArtifacts) {
    const outputDir = actualOutputDir
    const printStudentPath = path.join(outputDir, 'print-student.html')
    const printTeacherPath = path.join(outputDir, 'print-teacher.html')
    writeFileSync(printStudentPath, artifactProof.print.student)
    writeFileSync(printTeacherPath, artifactProof.print.teacher)

    const playwright = await import('../app/node_modules/playwright/index.js')
    const browser = await playwright.default.chromium.launch({ headless: true, channel: 'chromium' })
    try {
      const printPage = await browser.newPage()
      await printPage.goto(new URL(`file://${printStudentPath}`).href)
      assert.equal(
        await printPage.locator('.print-blank-num').count(),
        25,
      )
      assert.equal(
        await printPage.locator('.options-inline--canonical').evaluateAll(
          (rows) => rows.every((row) => row.scrollWidth <= row.clientWidth + 1),
        ),
        true,
      )
      assertBrowserColumnGates(
        await readBrowserColumnStarts(
          printPage,
          '.canonical-options--four_columns',
          ':scope > span',
        ),
        'Print',
      )
      // Both narrower and wider than the old 438.2pt row: fixed-width or
      // equal-quarter replacements must fail, even with short option text.
      for (const widthPt of [360, 482]) {
        await printPage.evaluate((width) => { document.body.style.width = `${width}pt` }, widthPt)
        assertBrowserColumnGates(
          await readBrowserColumnStarts(printPage, '.canonical-options--four_columns', ':scope > span'),
          `Print at ${widthPt}pt`,
        )
      }
      await printPage.evaluate(() => { document.body.style.width = '' })
      await printPage.screenshot({
        path: path.join(outputDir, 'print-student.png'),
        fullPage: true,
      })
      await printPage.pdf({
        path: path.join(outputDir, 'print-student.pdf'),
        format: 'A4',
        printBackground: true,
      })
      for (const fontSizePt of [10.5, 12]) {
        const productHtml = applyStudentProductLayout(artifactProof.print.student, {
          profile: 'student-friendly-v1', fontSizePt, figureLayout: 'natural',
          answerBoxHeightsMm: { application: 65, continuation: 57 },
        }, fontSizePt === 12 ? 'largeNoListening' : 'economy8')
        await printPage.setContent(productHtml)
        await printPage.evaluate(() => document.fonts.ready)
        assertBrowserColumnGates(await readBrowserColumnStarts(printPage,
          '.canonical-options--four_columns', ':scope > span'), `Student product ${fontSizePt}pt`)
        assert.equal(await printPage.locator('.canonical-options--four_columns').evaluateAll(rows =>
          rows.every(row => row.scrollWidth <= row.clientWidth + 1)), true)
      }
      await printPage.setContent(artifactProof.historicalPrint)
      await printPage.evaluate(() => document.fonts.ready)
      for (const width of [360, 482]) {
        await printPage.evaluate(value => { document.body.style.width = `${value}pt` }, width)
        const historicalRows = await printPage.locator('.options-inline--canonical').evaluateAll(rows => rows.map(row => ({
          width: row.getBoundingClientRect().width * 0.75,
          starts: [...row.querySelectorAll('.canonical-options > span')].map(option =>
            (option.getBoundingClientRect().left - row.getBoundingClientRect().left) * 0.75),
        })))
        assert.equal(historicalRows.length, 15)
        for (const row of historicalRows) {
          assert(Math.abs(row.width - 438.2) < 0.1, 'historical row stays fixed')
          row.starts.forEach((start, i) => assert(Math.abs(start - [17.3, 127.8, 231.9, 336.55][i]) < 0.1))
        }
      }
    } finally {
      await browser.close()
    }

    writeFileSync(
      path.join(outputDir, 'HEAD.txt'),
      `${execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()}\n`,
    )
    execFileSync(
      process.execPath,
      ['scripts/verify-paper-canonical-abcd-layout.mjs', '--actual-artifacts'],
      { stdio: 'inherit' },
    )
    console.log(`QA artifacts: ${outputDir}`)
  }
} finally {
  db.close()
  rmSync(rootDir, { recursive: true, force: true })
}

console.log('PASS Cloze and Grammar Fill canonical consumption')
