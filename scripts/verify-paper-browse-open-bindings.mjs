import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { withPublicationReader } from '../server/paper-canonical/visibility.mjs'
import { reconcileGroupOwnership } from '../server/paper-canonical/groupOwnership.mjs'
import { createPaperBrowseOpenRoutes } from '../server/paper-browse/paperBrowseOpen.mjs'
import { migrateGroupOwnershipFixture } from './lib/groupOwnershipFixture.mjs'
import { publishPaperImportPackage } from '../server/paper-import/publisher.mjs'
import { readImportPackageFromDirectory } from '../server/paper-import/validator.mjs'
import { makeCanonicalImportAdmissionRequest } from '../test-fixtures/paper-canonical/foundationFixture.mjs'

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

try {
  const { withReadablePaperGroupWorkset, projectPaperBrowseGroupCards } = await import('../server/api.mjs')
  const route = createPaperBrowseOpenRoutes({ projectPaperBrowseGroupCards })[0]
  async function open(version) {
    let result
    const response = { destroyed: false, setHeader() {} }
    await withPublicationReader(actor, () => new DatabaseSync(bankPath, { readOnly: true }), response, () => route.handle({
      response, url: new URL(`http://fixture/api/paper-browse/open?paperId=${paperId}&version=${version}`), context: {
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
  function publish(files, assetVersion) {
    const byName = Object.fromEntries(files.map(({ fileName, buffer }) => [fileName, buffer]))
    const canonicalRequest = makeCanonicalImportAdmissionRequest({ paperId, paperAssetBytes: byName['paper-asset.json'], answerKeyBytes: byName['answer-key.json'] })
    const result = publishPaperImportPackage({ files, canonicalRequest, db, paperAssetsDir: assets })
    assert.equal(result.status, 'published', JSON.stringify(result.failure))
    assert.equal(result.publish.assetVersion, assetVersion)
  }
  publish(fixture, 1)
  publish(fixture, 2)
  assert.equal(JSON.parse(readFileSync(path.join(path.dirname(versionAsset('v2')), 'canonical/source-asset.bin'))).paper.assetVersion, 1)
  const v2 = await ready('v2')
  const archived = await ready('v1')
  assert.notEqual(archived.publicationDigest, v2.publicationDigest)
  const correctV2 = readFileSync(versionAsset('v2'))
  try {
    writeFileSync(versionAsset('v2'), readFileSync(versionAsset('v1')))
    const wrongVersion = await open('v2')
    assert.equal(wrongVersion.payload.code, 'PAPER_BROWSE_ASSET_INVALID')
    const wrongBody = JSON.parse(correctV2)
    wrongBody.paper.title = 'Not the compatibility projection for this version'
    writeFileSync(versionAsset('v2'), JSON.stringify(wrongBody))
    assert.equal((await open('v2')).payload.code, 'PAPER_BROWSE_ASSET_INVALID')
  } finally { writeFileSync(versionAsset('v2'), correctV2) }
  console.log('PASS ordinary writer: sealed v1 input, stamped v2 Screen, archive v1, wrong archive and edited compatibility rejected')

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
      productPreviewForRevision: () => ({ revision: { paperId, manifest },
        preview: { paperAsset: v2.asset, consumption: v2.consumption }, compatibility: { result: 'unknown' } }),
      productReviewSummary: () => ({ paperId }),
      verifiedFileForRead() {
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
} finally {
  db.close()
  rmSync(tmp, { recursive: true, force: true })
}
