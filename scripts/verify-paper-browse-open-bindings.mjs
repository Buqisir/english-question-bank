import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { sha256 } from '../shared/paper-canonical/stable.mjs'
import { publishCanonicalPaperPublication } from '../server/paper-canonical/publication.mjs'
import { withPublicationReader } from '../server/paper-canonical/visibility.mjs'
import { reconcileGroupOwnership } from '../server/paper-canonical/groupOwnership.mjs'
import { createPaperBrowseOpenRoutes } from '../server/paper-browse/paperBrowseOpen.mjs'
import { assertScreenSlice, PAPER_SLICE_MAX_GROUPS } from '../shared/paper-browse/paperSlice.mjs'
import { digestJson } from '../shared/paper-canonical/stable.mjs'
import { migrateGroupOwnershipFixture } from './lib/groupOwnershipFixture.mjs'
import { answerCorrectionPublication, validateAnswerCorrections } from '../server/paper-import/answerCorrections.mjs'
import { publishPaperImportPackage } from '../server/paper-import/publisher.mjs'
import { paperAssetForPublishedVersion } from '../server/paper-import/storage.mjs'
import { readImportPackageFromDirectory } from '../server/paper-import/validator.mjs'
import { makeCanonicalImportAdmissionRequest } from '../test-fixtures/paper-canonical/foundationFixture.mjs'

const bindingCase = process.argv[2]
if (!bindingCase) {
  for (const scenario of ['direct', 'ordinary-to-direct', 'standalone-answer', 'answer-corrections', 'ordinary-layout', 'ordinary-published-seal']) {
    execFileSync(process.execPath, [fileURLToPath(import.meta.url), scenario], { stdio: 'inherit' })
  }
}

const tmp = mkdtempSync(path.join(tmpdir(), 'eqb-browse-binding-'))
const assets = path.join(tmp, 'assets')
mkdirSync(assets)
const bankPath = path.join(tmp, 'bank.sqlite')
const db = new DatabaseSync(bankPath)
process.env.QUESTION_BANK_DB = bankPath
process.env.QUESTION_BANK_PAPER_ASSET_ROOT = assets
const paperId = 'paper-2024-jslk-english'
const actor = { authMode: 'enforced', session: { role: 'member', accountKind: 'human', userId: 'fixture-member' } }
const versionAsset = publication => path.join(assets, paperId, 'versions', publication, 'paper-asset.json')

async function verifyFixture() {
  const { withReadablePaperGroupWorkset, projectPaperBrowseGroupCards } = await import('../server/api.mjs')
  const [route, sliceRoute, answerSheetRoute] = createPaperBrowseOpenRoutes({ projectPaperBrowseGroupCards })
  // 练习用答题卡: the same visibility gate as the paper page, a PDF out.
  async function answerSheet(version, query = '') {
    let result = null
    const chunks = []
    const response = { destroyed: false, setHeader() {},
      writeHead(status, headers) { result = { status, headers } }, end(body) { if (body) chunks.push(body) } }
    await withPublicationReader(actor, () => new DatabaseSync(bankPath, { readOnly: true }), response, () => answerSheetRoute.handle({
      response, url: new URL(`http://fixture/api/paper-browse/answer-sheet?paperId=${paperId}&version=${version}${query}`), context: {
        ...actor, paperAssetsDir: assets, withReadablePaperGroupWorkset,
        sendJson: (_response, status, payload) => { result = { status, payload } },
      },
    }))
    return { ...result, body: Buffer.concat(chunks) }
  }
  async function open(version, { target = route, query = '' } = {}) {
    let result
    const response = { destroyed: false, setHeader() {} }
    const routePath = target === route ? 'open' : 'slice'
    await withPublicationReader(actor, () => new DatabaseSync(bankPath, { readOnly: true }), response, () => target.handle({
      response, url: new URL(`http://fixture/api/paper-browse/${routePath}?paperId=${paperId}&version=${version}${query}`), context: {
        ...actor, paperAssetsDir: assets, resolveDataUserId: () => actor.session.userId, withReadablePaperGroupWorkset,
        draftPaperStore: { readCurrentDraftPaperRefs: () => ({}), projectCurrentDraftPaper: () => ({
          summary: null, draftContext: { currentDraftPaperId: null, groupIds: new Set() },
        }) }, sendJson: (_response, status, payload) => { result = { status, payload } },
      },
    }))
    return result
  }
  async function ready(version) {
    const { status, payload } = await open(version)
    assert.equal(status, 200, JSON.stringify(payload))
    assert.equal(payload.version, version)
    assert.equal(payload.asset.paper.assetVersion, Number(version.slice(1)))
    assert.equal(payload.publicationDigest, db.prepare(`SELECT publication_digest AS digest FROM canonical_paper_publications
      WHERE paper_id = ? AND version_name = ?`).get(paperId, version).digest)
    return payload
  }

  db.exec(readFileSync(new URL('../data/sql/schema.sql', import.meta.url), 'utf8'))
  migrateGroupOwnershipFixture(db, assets)
  const fixture = readImportPackageFromDirectory(new URL(`../test-fixtures/paper-import/${paperId}`, import.meta.url).pathname)
  function publicationInput(files) {
    const byName = Object.fromEntries(files.map(({ fileName, buffer }) => [fileName, buffer]))
    const sourceAsset = byName['paper-asset.json']
    const request = makeCanonicalImportAdmissionRequest({ paperId, paperAssetBytes: sourceAsset, answerKeyBytes: byName['answer-key.json'] })
    return { request, sourceAsset }
  }
  function publish(files, assetVersion) {
    const { request: canonicalRequest } = publicationInput(files)
    const result = publishPaperImportPackage({ files, canonicalRequest, db, paperAssetsDir: assets })
    assert.equal(result.status, 'published', JSON.stringify(result.failure))
    assert.equal(result.publish.assetVersion, assetVersion)
  }
  function publishDirect(files, sourceAssetVersion) {
    const input = publicationInput(files)
    const result = publishCanonicalPaperPublication({
      rootDir: assets, db, sourceAssetVersion, ...input,
    })
    assert.equal(result.status, 'published', JSON.stringify({ code: result.code, version: result.versionName }))
    assert.equal(result.versionName, `v${sourceAssetVersion}`)
    assert.equal(existsSync(path.join(path.dirname(versionAsset(result.versionName)), 'canonical/source-asset.bin')), false)
    assert.deepEqual(readFileSync(versionAsset(result.versionName)), input.sourceAsset)
    assert.equal(db.prepare('SELECT 1 FROM paper_asset_versions WHERE paper_id = ? AND asset_version = ?')
      .get(paperId, sourceAssetVersion), undefined)
    return result
  }

  // BUB-325: the sheet reads only the Groups a draft uses. The server
  // validates the whole paper, then cuts the Groups out; the sheet checks the
  // slice on its own (a slice cannot pass the whole-paper Profile check).
  async function verifySlice(whole) {
    const slice = groupIds => open('v2', { target: sliceRoute, query: groupIds.map(id => `&groupId=${encodeURIComponent(id)}`).join('') })
    const allGroupIds = whole.consumption.selections.flatMap(selection => selection.groupIds)
    // The last Group, then cloze (its occurrence carries a digest) and one
    // reading Group (occurrence only), in an order unlike the paper's.
    const familyGroup = family => whole.consumption.selections.find(item => item.familyContractId === family).groupIds.at(-1)
    const picked = [allGroupIds.at(-1), familyGroup('cloze'), familyGroup('reading')]
    const { status, payload } = await slice(picked)
    assert.equal(status, 200, JSON.stringify(payload))
    assert.deepEqual(payload.slice.groupIds, picked)
    assert.equal(payload.publicationDigest, whole.publicationDigest)
    for (const key of ['draftSummary', 'groupCards', 'pdfInventory', 'productReview']) assert.equal(key in payload, false, key)
    const consumption = assertScreenSlice(payload.consumption, paperId, picked)
    assert.deepEqual(consumption.selections.flatMap(selection => selection.groupIds).sort(), [...picked].sort())
    assert.deepEqual(Object.keys(payload.asset.content.groups).sort(), [...picked].sort())
    assert.deepEqual(payload.asset.content.blocks, whole.asset.content.blocks)
    for (const question of Object.values(payload.asset.content.questions)) assert.ok(picked.includes(question.groupId))
    const questionIds = new Set(Object.keys(payload.asset.content.questions))
    for (const questionId of Object.keys(payload.asset.answerKey?.answers ?? {})) assert.ok(questionIds.has(questionId))
    assert.equal(consumption.visibleStructureDigest, whole.consumption.visibleStructureDigest)

    // The sheet rejects a slice that is not exactly the requested Groups, or
    // whose occurrence no longer matches its digest or its slot.
    assert.throws(() => assertScreenSlice(payload.consumption, paperId, [picked[0]]), /exactly the requested Groups/)
    assert.throws(() => assertScreenSlice(payload.consumption, 'paper-other', picked), /not a ready plan/)
    const moved = family => {
      const tampered = structuredClone(payload.consumption)
      const selection = tampered.selections.find(item => item.familyContractId === family)
      selection.projectedOccurrences[0].slotId += '-moved'
      return { tampered, selection }
    }
    const cloze = moved('cloze')
    assert.equal(cloze.selection.projectedOccurrenceDigests.length, 1)
    assert.throws(() => assertScreenSlice(cloze.tampered, paperId, picked), /differs from its digest/)
    cloze.selection.projectedOccurrenceDigests[0].digest = digestJson(cloze.selection.projectedOccurrences[0])
    assert.throws(() => assertScreenSlice(cloze.tampered, paperId, picked), /not in its slot/)
    assert.throws(() => assertScreenSlice(moved('reading').tampered, paperId, picked), /not in its slot/)

    const rejected = async (groupIds, code, expectedStatus = 400) => {
      const result = await slice(groupIds)
      assert.equal(result.status, expectedStatus, JSON.stringify(result.payload))
      assert.equal(result.payload.code, code)
    }
    await rejected([], 'PAPER_BROWSE_SLICE_TARGET_INVALID')
    await rejected([picked[0], picked[0]], 'PAPER_BROWSE_SLICE_TARGET_INVALID')
    await rejected(['bad id'], 'PAPER_BROWSE_SLICE_TARGET_INVALID')
    await rejected(Array.from({ length: PAPER_SLICE_MAX_GROUPS + 1 }, (_, index) => `g${index}`), 'PAPER_BROWSE_SLICE_TARGET_INVALID')
    await rejected(['group-not-in-paper'], 'PAPER_BROWSE_SLICE_GROUP_UNKNOWN')
    console.log(`PASS slice: ${picked.length} of ${allGroupIds.length} Groups, sheet check accepts it and rejects a moved occurrence`)
  }

  async function verifyDirectWriter() {
    if (bindingCase === 'direct') {
      publishDirect(fixture, 1)
      const publication = publishDirect(fixture, 2)
      assert.equal(JSON.parse(readFileSync(versionAsset('v2'))).paper.assetVersion, 1)
      console.log('DIRECT writer published v1 and v2 with unmodified sealed JSON declaring v1')
      const whole = await ready('v2')
      assert.equal(whole.publicationDigest, publication.publicationDigest)
      await verifySlice(whole)
      const sheet = await answerSheet('v2')
      assert.equal(sheet.status, 200, JSON.stringify(sheet.payload))
      assert.equal(sheet.headers['content-type'], 'application/pdf')
      assert.equal(sheet.body.subarray(0, 5).toString(), '%PDF-')
      assert.equal((sheet.body.toString('latin1').match(/\/Type\s*\/Page[^s]/g) || []).length, 2)
      assert.equal((await answerSheet('v9')).status >= 400, true)
      for (const query of ['&listening=maybe', '&color=blue', '&listening=with&listening=without', '&reviewRevision=rev-00000000-0000-0000-0000-000000000000']) {
        const refused = await answerSheet('v2', query)
        assert.equal(refused.status, 400, query)
        assert.equal(refused.payload.code, 'PAPER_ANSWER_SHEET_TARGET_INVALID', query)
      }
      console.log('PASS answer sheet: published paper renders a two-page PDF; an unknown version is refused')
      await ready('v1')
      for (const version of ['v1', 'v2']) {
        const displayPath = versionAsset(version)
        const sealed = readFileSync(displayPath)
        const stamped = paperAssetForPublishedVersion(JSON.parse(sealed), Number(version.slice(1)))
        const separatePath = path.join(path.dirname(displayPath), 'canonical/source-asset.bin')
        try {
          writeFileSync(displayPath, JSON.stringify(stamped))
          assert.equal((await open(version)).status, 409, `Unsealed direct replacement ${version}`)
          writeFileSync(separatePath, sealed)
          assert.equal((await ready(version)).asset.paper.status, 'published')
        } finally {
          rmSync(separatePath, { force: true })
          writeFileSync(displayPath, sealed)
        }
      }
      const sealed = readFileSync(versionAsset('v2'))
      const altered = JSON.parse(sealed)
      altered.paper.title += ' (tampered)'
      try {
        writeFileSync(versionAsset('v2'), JSON.stringify(altered))
        assert.equal((await open('v2')).status, 409)
      } finally { writeFileSync(versionAsset('v2'), sealed) }
      console.log('PASS direct v1/v2: exact seals accepted, replacements rejected, split backfill projections accepted')
      return
    }

    assert.equal(bindingCase, 'ordinary-to-direct')
    publish(fixture, 1)
    const original = await ready('v1')
    const reading = Object.values(original.asset.content.groups).find(group => group.groupType === 'reading')
    const groupId = reading.groupId
    const questionId = reading.questionIds[0]
    const originalStem = original.asset.content.questions[questionId].stem
    const changedStem = 'Which venue hosts the Wonderland Illustrated exhibition?'
    const revision = fixture.map(file => {
      if (file.fileName !== 'paper-asset.json') return file
      const asset = JSON.parse(file.buffer)
      asset.paper.assetVersion = 2
      asset.content.questions[questionId].stem = changedStem
      return { ...file, buffer: Buffer.from(JSON.stringify(asset)) }
    })
    db.prepare("UPDATE question_groups SET title = 'Teacher annotation', difficulty = 'high' WHERE id = ?").run(groupId)
    const publication = publishDirect(revision, 2)
    assert.equal(db.prepare('SELECT stem FROM questions WHERE id = ?').get(questionId).stem, originalStem)
    const current = await ready('v2')
    const card = current.groupCards.find(row => row.id === groupId)
    assert.equal(current.publicationDigest, publication.publicationDigest)
    assert.equal(current.asset.content.questions[questionId].stem, changedStem)
    assert.equal(card.canAddToDraftPaper, true)
    assert.equal(card.title, 'Teacher annotation')
    assert.equal(card.difficulty, 'high')
    console.log('MIXED writer: sealed v2 question differs from unchanged bank v1; current claim permits draft')
    assert.equal(card.hit, changedStem)
    assert.equal(card.answerPreview, current.asset.answerKey.answers[questionId].answer)
    assert.equal(card.questionCount, reading.questionIds.length)
    const historical = await ready('v1')
    assert.equal(historical.asset.content.questions[questionId].stem, originalStem)
    assert.equal(historical.groupCards.find(row => row.id === groupId).draftPaperButtonState, 'disabled')
    console.log('PASS ordinary v1 to direct v2: current card content comes from v2 and keeps bank editing metadata')
  }

  if (bindingCase === 'standalone-answer') {
    const official = [
      ['q-2024-jslk-021', 'C', 21, 2.5],
      ['q-2024-jslk-036', 'A', 36, 2.5],
      ['q-2024-jslk-041', 'A', 41, 1],
      ['q-2024-jslk-056', 'A', 56, 1.5],
    ]
    const revised = fixture.map(file => {
      if (file.fileName === 'paper-asset.json') {
        const asset = JSON.parse(file.buffer)
        for (const [questionId] of official) delete asset.answerKey.answers[questionId]
        return { ...file, buffer: Buffer.from(JSON.stringify(asset)) }
      }
      if (file.fileName === 'answer-key.json') {
        const answerKey = JSON.parse(file.buffer)
        for (const [questionId, answer, questionNo, score] of official) {
          answerKey.answers[questionId] = { questionId, answer, questionNo, score }
        }
        return { ...file, buffer: Buffer.from(JSON.stringify(answerKey)) }
      }
      return file
    })
    publish(revised, 1)
    const current = await ready('v1')
    assert.equal(Object.hasOwn(current.consumption, 'officialAnswers'), false)
    const cases = official.map(([questionId, answer]) => {
      assert.equal(current.asset.answerKey.answers[questionId], undefined)
      assert.equal(db.prepare('SELECT answer FROM questions WHERE id = ?').get(questionId).answer, answer)
      const groupId = current.asset.content.questions[questionId].groupId
      assert.equal(current.asset.content.groups[groupId].questionIds[0], questionId)
      return { questionId, groupId, answer }
    })
    const selectedCards = payload => cases.map(({ groupId }) => payload.groupCards.find(card => card.id === groupId))
    const previews = payload => selectedCards(payload).map(card => card.answerPreview)
    const expected = cases.map(({ answer }) => answer)
    console.log('Published standalone official answers (Reading, Seven Choices, Cloze, Grammar Fill):', { expected, cards: previews(current) })
    assert.deepEqual(previews(current), expected)
    const updateAnswer = db.prepare("UPDATE questions SET answer = 'B' WHERE id = ?")
    for (const { questionId } of cases) updateAnswer.run(questionId)
    assert.deepEqual(previews(await ready('v1')), expected)
    const clozeQuestionId = 'q-2024-jslk-041'
    const changedAnswer = revised.map(file => {
      if (file.fileName !== 'answer-key.json') return file
      const answerKey = JSON.parse(file.buffer)
      answerKey.answers[clozeQuestionId].answer = 'D'
      return { ...file, buffer: Buffer.from(JSON.stringify(answerKey)) }
    })
    publish(changedAnswer, 2)
    const expectedV2 = cases.map(({ questionId, answer }) => questionId === clozeQuestionId ? 'D' : answer)
    assert.deepEqual(previews(await ready('v2')), expectedV2)
    const historical = await ready('v1')
    assert.deepEqual(previews(historical), expected)
    assert.ok(selectedCards(historical).every(card => card.draftPaperButtonState === 'disabled'))
    const removeGroup = db.prepare('DELETE FROM question_groups WHERE id = ?')
    for (const { groupId } of cases) removeGroup.run(groupId)
    const unpromoted = await ready('v2')
    assert.deepEqual(previews(unpromoted), expectedV2)
    assert.ok(selectedCards(unpromoted).every(card => card.printUnavailableReason === '题组尚未入库，暂不可加入草稿卷'))
    for (const group of Object.values(unpromoted.asset.content.groups).filter(group => group.groupType === 'writing')) {
      assert.equal(unpromoted.groupCards.find(card => card.id === group.groupId).answerPreview, '')
    }
    console.log('PASS publication answers in current, historical and asset-only cards; writing without questions stays empty')
    return
  }

  if (bindingCase === 'answer-corrections') {
    const questionId = 'q-2024-jslk-041'
    const views = fixture.map(file => {
      if (file.fileName === 'paper-asset.json') {
        const asset = JSON.parse(file.buffer)
        asset.answerKey.answers[questionId] = { questionId, questionNo: 41, officialAnswer: 'A', answer: 'C' }
        return { ...file, buffer: Buffer.from(JSON.stringify(asset)) }
      }
      if (file.fileName === 'answer-key.json') {
        const answerKey = JSON.parse(file.buffer)
        answerKey.answers[questionId] = { questionId, questionNo: 41, answer: 'A', score: 1 }
        return { ...file, buffer: Buffer.from(JSON.stringify(answerKey)) }
      }
      return file
    })
    const cardAnswer = payload => {
      const groupId = payload.asset.content.questions[questionId].groupId
      return payload.groupCards.find(card => card.id === groupId).answerPreview
    }
    const commitApprovedCorrection = (version, correctedAnswer) => {
      const run = db.prepare(`SELECT id, publish_report_json FROM paper_import_runs
        WHERE paper_id = ? AND asset_version = ? AND status = 'published'`).get(paperId, version)
      const report = JSON.parse(run.publish_report_json)
      assert.equal(report.versionName, `v${version}`)
      const { sourceAsset: sourceBytes } = publicationInput(views)
      const sourceAsset = JSON.parse(sourceBytes)
      const source = {
        paperId, listening: {}, answers: [{ questionId, value: 'A' }],
        groups: [{ questions: [sourceAsset.content.questions[questionId]] }],
      }
      const sourceDigest = sha256(sourceBytes)
      const declaration = validateAnswerCorrections({ paperId, sourceDigest,
        corrections: [{ questionId, officialAnswer: 'A', correctedAnswer, reason: 'fixture evidence' }],
      }, source, sourceDigest)
      // Use a real writer's registration, then attach the approved declaration
      // in the same persisted report shape used by Universal publication.
      report.answerCorrections = answerCorrectionPublication(JSON.stringify(declaration), {
        approvalId: `fixture-approval-${version}`, revisionId: `fixture-revision-${version}`,
        bundleDigest: sourceDigest, approvedBy: 'fixture-owner', approvedAt: '2026-01-01T00:00:00Z',
      })
      db.prepare('UPDATE paper_import_runs SET publish_report_json = ? WHERE id = ?')
        .run(JSON.stringify(report), run.id)
    }
    publish(views, 1)
    assert.equal(cardAnswer(await ready('v1')), 'A', 'Unauthorised asset marker must not override official A')
    commitApprovedCorrection(1, 'B')
    assert.equal(cardAnswer(await ready('v1')), 'B')
    publish(views, 2)
    commitApprovedCorrection(2, 'D')
    assert.equal(cardAnswer(await ready('v2')), 'D')
    assert.equal(cardAnswer(await ready('v1')), 'B')
    console.log('PASS approved corrections follow exact archive: v1 B, v2 D; unapproved marker C ignored')
    return
  }

  if (bindingCase === 'ordinary-published-seal') {
    const revised = fixture.map(file => {
      if (file.fileName !== 'paper-asset.json') return file
      const publishedHead = paperAssetForPublishedVersion(JSON.parse(file.buffer), 1)
      return { ...file, buffer: Buffer.from(`${JSON.stringify(publishedHead, null, 2)}\n`) }
    })
    publish(revised, 1)
    const sealedPath = path.join(path.dirname(versionAsset('v1')), 'canonical/source-asset.bin')
    assert.ok(readFileSync(sealedPath).equals(readFileSync(versionAsset('v1'))), 'published input and display bytes differ')
    await ready('v1')
    renameSync(sealedPath, `${sealedPath}.fixture-backup`)
    try {
      assert.equal((await open('v1')).status, 409)
    } finally { renameSync(`${sealedPath}.fixture-backup`, sealedPath) }
    console.log('PASS ordinary byte-identical published projection needs its independent seal')
    return
  }

  if (bindingCase && bindingCase !== 'ordinary-layout') return verifyDirectWriter()
  publish(fixture, 1)
  publish(fixture, 2)
  if (bindingCase === 'ordinary-layout') {
    const results = []
    for (const version of ['v1', 'v2']) {
      const compatibilityPath = versionAsset(version)
      const sealedPath = path.join(path.dirname(compatibilityPath), 'canonical/source-asset.bin')
      const sealed = readFileSync(sealedPath)
      const original = readFileSync(compatibilityPath)
      assert.equal(JSON.parse(sealed).paper.assetVersion, 1)
      assert.equal(JSON.parse(sealed).paper.status, 'draft')
      assert.equal((await ready(version)).asset.paper.status, 'published')
      try {
        writeFileSync(compatibilityPath, sealed)
        results.push({ version, separateSource: true, status: (await open(version)).status })
        renameSync(sealedPath, `${sealedPath}.fixture-backup`)
        try {
          results.push({ version, separateSource: false, status: (await open(version)).status })
        } finally { renameSync(`${sealedPath}.fixture-backup`, sealedPath) }
      } finally { writeFileSync(compatibilityPath, original) }
    }
    console.log('Ordinary layout with raw draft bytes substituted for the compatibility file:', JSON.stringify(results))
    assert.deepEqual(results.map(result => result.status), [409, 409, 409, 409])
    return
  }
  const sealedPath = path.join(path.dirname(versionAsset('v2')), 'canonical/source-asset.bin')
  const sealedV2 = readFileSync(sealedPath)
  assert.equal(JSON.parse(sealedV2).paper.assetVersion, 1)
  const v2 = await ready('v2')
  const archived = await ready('v1')
  assert.notEqual(archived.publicationDigest, v2.publicationDigest)
  const correctV2 = readFileSync(versionAsset('v2'))
  try {
    writeFileSync(versionAsset('v2'), readFileSync(versionAsset('v1')))
    const wrongVersion = await open('v2')
    assert.equal(wrongVersion.status, 409)
    assert.equal(wrongVersion.payload.code, 'PAPER_BROWSE_ASSET_INVALID')
    writeFileSync(versionAsset('v2'), sealedV2)
    assert.equal((await open('v2')).payload.code, 'PAPER_BROWSE_ASSET_INVALID')
    renameSync(sealedPath, `${sealedPath}.fixture-backup`)
    try {
      const aliased = await open('v2')
      assert.equal(aliased.status, 409)
      assert.equal(aliased.payload.code, 'PAPER_BROWSE_ASSET_INVALID')
    } finally { renameSync(`${sealedPath}.fixture-backup`, sealedPath) }
    const wrongBody = JSON.parse(correctV2)
    wrongBody.paper.title = 'Not the compatibility projection for this version'
    writeFileSync(versionAsset('v2'), JSON.stringify(wrongBody))
    assert.equal((await open('v2')).payload.code, 'PAPER_BROWSE_ASSET_INVALID')
  } finally { writeFileSync(versionAsset('v2'), correctV2) }
  console.log('PASS ordinary writer: stamped v2, archive v1, and rejection of wrong archive, sealed alias and edited compatibility')

  const reading = Object.values(v2.asset.content.groups).find(group => group.groupType === 'reading')
  const groupId = reading.groupId
  const firstQuestion = reading.questionIds[0]
  const changedStem = 'Which venue hosts the Wonderland Illustrated exhibition?'
  const changedRevision = fixture.map(file => {
    if (file.fileName !== 'paper-asset.json') return file
    const asset = JSON.parse(file.buffer)
    asset.content.questions[firstQuestion].stem = changedStem
    return { ...file, buffer: Buffer.from(JSON.stringify(asset)) }
  })
  publish(changedRevision, 3)
  const current = await ready('v3')
  const history = await ready('v1')
  assert.notEqual(history.asset.content.questions[firstQuestion].stem, changedStem)
  assert.equal(current.asset.content.questions[firstQuestion].stem, changedStem)
  const card = (payload, id = groupId) => payload.groupCards.find(row => row.id === id)
  assert.equal(card(current).canAddToDraftPaper, true)
  assert.equal(card(history).draftPaperButtonState, 'disabled')
  assert.equal(card(history).canonicalPaperId, paperId)
  assert.doesNotMatch(JSON.stringify(card(history)), /Which venue hosts/)
  console.log('PASS same binding add, different-version content remains readable with archive card disabled')

  const assetOnlyId = Object.values(current.asset.content.groups).find(group => group.groupType === 'cloze').groupId
  db.prepare('DELETE FROM question_groups WHERE id = ?').run(assetOnlyId)
  const assetOnly = card(await ready('v3'), assetOnlyId)
  assert.equal(assetOnly.draftPaperButtonState, 'disabled')
  assert.equal(assetOnly.printUnavailableReason, '题组尚未入库，暂不可加入草稿卷')

  // Register B's real indexed claim without altering the existing bank source.
  const b = 'paper-probe-b'
  const bDir = path.join(assets, b, 'versions/v1')
  mkdirSync(bDir, { recursive: true })
  writeFileSync(path.join(bDir, 'paper-asset.json'), JSON.stringify({ paper: { paperId: b, assetVersion: 1 },
    content: { blocks: [], groups: { [groupId]: { groupId, title: 'other paper' } } } }))
  db.prepare("INSERT INTO paper_asset_versions(id,paper_id,asset_version,version_name,version_dir,status) VALUES ('b1',?,1,'v1',?,'published')").run(b, bDir)
  reconcileGroupOwnership(db, assets, { rebuild: true })
  const conflict = card(await ready('v3'))
  assert.equal(conflict.draftPaperButtonState, 'disabled')
  assert.equal(conflict.printUnavailableReason, '试卷资产身份不一致')
  const a3 = JSON.parse(readFileSync(versionAsset('v3')))
  delete a3.content.groups[groupId]
  for (const file of [versionAsset('v3'), path.join(assets, paperId, 'latest/paper-asset.json')]) {
    writeFileSync(file, JSON.stringify(a3))
  }
  reconcileGroupOwnership(db, assets, { rebuild: true })
  const transferred = card(await ready('v1'))
  assert.equal(transferred.draftPaperButtonState, 'disabled')
  assert.notEqual(transferred.passageTitle, 'other paper')
  assert.equal(transferred.printUnavailableReason, '题组的当前试卷版本与本卷不一致')
  console.log('PASS asset-only, competing claim, and source A / sole claim B remain target-bound and disabled')

  // The legacy finalize contract can preserve a verified preview without any
  // PDF declaration. A declared but damaged manifest still reaches integrity checks.
  const revisionId = 'rev-304b367c-3cea-4227-a2dc-735b34555d37'
  let reads = 0
  for (const manifest of [{ files: [] }, { files: [{ path: 'products/manifest-v1.json' }] }]) {
    let result
    const reviewRoute = createPaperBrowseOpenRoutes({ getReviewStore: () => ({
      productPreviewForRevisionAsync: async () => ({ revision: { paperId, manifest },
        preview: { paperAsset: v2.asset, consumption: v2.consumption }, compatibility: { result: 'unknown' } }),
      productReviewSummary: () => ({ paperId }),
      async readVerifiedFile() {
        reads++
        throw Object.assign(new Error('fixture integrity failure'), { code: 'IMPORT_REVIEW_FILE_DIGEST_MISMATCH' })
      },
    }) })[0]
    await reviewRoute.handle({ response: {}, url: new URL(`http://fixture/api/paper-browse/open?paperId=${paperId}&reviewRevision=${revisionId}`), context: {
      ...actor, session: { ...actor.session, role: 'owner' }, resolveDataUserId: () => actor.session.userId,
      draftPaperStore: { readCurrentDraftPaperRefs: () => ({ itemRefs: [] }), projectCurrentDraftPaper: () => ({ summary: null }) },
      sendJson: (_response, status, payload) => { result = { status, payload } },
    } })
    assert.equal(result.status, 200)
    if (!manifest.files.length) assert.deepEqual(result.payload.pdfInventory, { status: 'unavailable' })
    else assert.equal(result.payload.pdfInventory.code, 'IMPORT_REVIEW_FILE_DIGEST_MISMATCH')
  }
  assert.equal(reads, 1)
  console.log('PASS absent review inventory skips storage; a declared damaged manifest stays an error')
}

try {
  await verifyFixture()
} finally {
  await (await import('../server/draft-paper/chromiumPool.mjs')).closeChromiumPool()
  db.close()
  rmSync(tmp, { recursive: true, force: true })
}
