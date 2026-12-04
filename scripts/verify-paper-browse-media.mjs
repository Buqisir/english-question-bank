import assert from 'node:assert/strict'
import { once } from 'node:events'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, get } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { createPaperBrowseOpenRoutes } from '../server/paper-browse/paperBrowseOpen.mjs'
import { negotiatePaperOpenEncoding, sendPaperBrowseOpen } from '../server/paper-browse/paperBrowseMedia.mjs'
import { createCanonicalConsumerRuntime } from '../server/paper-canonical/consumerRuntime.mjs'
import { withPublicationReader } from '../server/paper-canonical/visibility.mjs'
import { decodePaperBrowseOpen } from '../shared/paper-browse/mediaTransport.mjs'
import { projectCanonicalConsumerGroup } from '../shared/paper-canonical/consumerProjection.mjs'
import { sha256 } from '../shared/paper-canonical/stable.mjs'
import { rebuildGroupOwnershipFixture } from './lib/groupOwnershipFixture.mjs'
import { seedConfirmedCanonicalDraftFixture } from './lib/canonicalDraftE2eFixture.mjs'

const directory = mkdtempSync(path.join(tmpdir(), 'eqb-media-transport-'))
const sendJson = (response, status, body) => {
  response.writeHead(status, { 'content-type': 'application/json' })
  response.end(JSON.stringify(body))
}

async function serve(handle, action) {
  const server = createServer((request, response) => {
    Promise.resolve(handle(request, response)).catch(error => {
      if (!response.destroyed) sendJson(response, error.status || 500, { error: error.message, code: error.code })
    })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try { return await action(`http://127.0.0.1:${server.address().port}`) }
  finally { await new Promise(resolve => server.close(resolve)) }
}

const member = { authMode: 'enforced', session: { role: 'member', accountKind: 'human', userId: 'fixture' } }
const draftPaperStore = { readCurrentDraftPaperRefs: () => ({ itemRefs: [] }), projectCurrentDraftPaper: () => ({
  summary: null, draftContext: { currentDraftPaperId: null, groupIds: new Set() },
}) }

function seedCheckedDocxArchive(paperAssetsDir, bankDbPath) {
  const latest = path.resolve('app/public/paper-assets/paper-mock-gd-2026-m1/latest')
  const ref = JSON.parse(readFileSync(path.join(latest, 'canonical-paper-publication-ref-v1.json')))
  const versionDir = path.join(paperAssetsDir, ref.paperId, 'versions', ref.versionName)
  cpSync(latest, versionDir, { recursive: true })
  const capture = JSON.parse(readFileSync(path.join(latest, 'canonical/source-capture-v1.json')))
  mkdirSync(path.join(versionDir, 'source-evidence'), { recursive: true })
  for (const { immutableArtifactRef: committed, encodedBytes } of capture.documents) {
    if (!committed || !encodedBytes) continue
    const bytes = Buffer.from(encodedBytes, 'base64')
    assert.equal(bytes.length, committed.byteLength)
    assert.equal(sha256(bytes), committed.sha256)
    writeFileSync(path.join(versionDir, committed.relativePath), bytes)
  }
  const db = new DatabaseSync(bankDbPath)
  try {
    db.prepare(`INSERT INTO canonical_paper_publications(paper_id, version_name, source_asset_version, publication_digest, is_current, created_at)
      VALUES(?, ?, ?, ?, 1, '2026-01-01T00:00:00Z')`).run(ref.paperId, ref.versionName, ref.sourceAssetVersion, ref.publicationDigest)
    assert.equal(rebuildGroupOwnershipFixture(db, paperAssetsDir).ready, true)
  } finally { db.close() }
  return { ...ref, versionDir }
}

async function verifyPublished() {
  const bankDbPath = path.join(directory, 'bank.sqlite')
  const paperAssetsDir = path.join(directory, 'assets')
  const paperId = 'paper-2026-i'
  seedConfirmedCanonicalDraftFixture({ repositoryRoot: path.resolve(import.meta.dirname, '..'), bankDbPath, paperAssetsDir })
  const docx = seedCheckedDocxArchive(paperAssetsDir, bankDbPath)
  process.env.QUESTION_BANK_DB = bankDbPath
  process.env.QUESTION_BANK_PAPER_ASSET_ROOT = paperAssetsDir
  const { withReadablePaperGroupWorkset, projectPaperBrowseGroupCards } = await import('../server/api.mjs')
  const [route] = createPaperBrowseOpenRoutes({ projectPaperBrowseGroupCards })
  const db = new DatabaseSync(bankDbPath, { readOnly: true })
  try {
    const runtime = createCanonicalConsumerRuntime({ rootDir: paperAssetsDir, db })
    await serve((request, response) => withPublicationReader(member, () => new DatabaseSync(bankDbPath, { readOnly: true }), response,
      () => route.handle({
        request, response, url: new URL(request.url, 'http://fixture'),
        context: { ...member, draftPaperStore, paperAssetsDir, sendJson, withReadablePaperGroupWorkset, resolveDataUserId: () => 'fixture' },
      })), async origin => {
      const wireVersions = new Map()
      for (const version of ['v4', 'v1']) {
        const target = { paperId, version }
        const response = await fetch(`${origin}/api/paper-browse/open?${new URLSearchParams(target)}`, {
          headers: { 'accept-encoding': version === 'v4' ? 'gzip' : 'identity' },
        })
        assert.equal(response.status, 200, response.ok ? '' : await response.clone().text())
        assert.equal(response.headers.get('vary'), 'Accept-Encoding')
        assert.equal(response.headers.get('content-encoding'), version === 'v4' ? 'gzip' : null)
        const body = response.clone().arrayBuffer()
        const { payload, byteLength } = await decodePaperBrowseOpen(response, target)
        assert.equal(byteLength, (await body).byteLength)
        if (version === 'v4') assert.ok(byteLength > Number(response.headers.get('content-length')))
        const expected = runtime.load({ ...target, consumerId: 'screen' })
        assert.deepEqual(payload.consumption, JSON.parse(JSON.stringify(expected)))
        assert.equal(payload.publicationDigest, expected.publicationDigest)
        assert.equal(payload.assetBase, `/paper-assets/${paperId}/versions/${version}`)
        const figure = payload.consumption.mediaArtifacts.find(item => item.mediaId === 'fig-paper-2026-i-reading-a-table-1')
        assert(figure)
        const reading = projectCanonicalConsumerGroup({ consumption: payload.consumption,
          groupId: 'group-2026-i-reading-a', familyContractId: 'reading' })
        assert.ok(JSON.stringify(reading).includes(figure.mediaId))
        wireVersions.set(version, payload.publicationDigest)
        console.log('PASS real publication /open', version, payload.publicationDigest, figure.sha256)
      }
      assert.notEqual(wireVersions.get('v1'), wireVersions.get('v4'))

      const target = { paperId, version: 'v4' }
      const v4Url = `${origin}/api/paper-browse/open?${new URLSearchParams(target)}`
      const manifest = path.join(paperAssetsDir, paperId, 'versions/v4/figures/manifest.json')
      mkdirSync(path.dirname(manifest), { recursive: true })
      const figures = [{ figureId: 'fixture-figure', file: 'fixture.png', placeholderMarker: '[图: fixture]' }]
      for (const [source, expected] of [[JSON.stringify({ figures }), figures], ['{}', []], ['{', []]]) {
        writeFileSync(manifest, source)
        const response = await fetch(v4Url)
        assert.equal(response.status, 200, response.ok ? '' : await response.clone().text())
        const { payload } = await decodePaperBrowseOpen(response, target)
        assert.deepEqual(payload.figures, expected)
        assert.equal(payload.assetBase, `/paper-assets/${paperId}/versions/v4`)
      }
      console.log('PASS valid exact-archive figure metadata, optional invalid manifest, no external attachment')

      const docxTarget = { paperId: docx.paperId, version: docx.versionName }
      const docxUrl = `${origin}/api/paper-browse/open?${new URLSearchParams(docxTarget)}`
      const original = await fetch(docxUrl)
      assert.equal(original.status, 200, original.ok ? '' : await original.clone().text())
      assert.equal((await decodePaperBrowseOpen(original, docxTarget)).payload.sourceAssetVersion, docx.sourceAssetVersion)
      const file = path.join(docx.versionDir, 'paper-asset.json')
      const originalBytes = readFileSync(file)
      const oldAsset = JSON.parse(originalBytes)
      oldAsset.paper.assetVersion -= 1
      const bytes = Buffer.from(JSON.stringify(oldAsset))
      const relativePath = 'source-evidence/scratch-old-compatibility.bin'
      const digest = sha256(bytes)
      writeFileSync(path.join(docx.versionDir, relativePath), bytes)
      writeFileSync(file, JSON.stringify({ schemaVersion: 'source-capture-v1', documents: [{
        roles: ['asset-projection'], sha256: digest, immutableArtifactRef: { relativePath, sha256: digest, byteLength: bytes.length },
      }] }))
      try {
        const rejected = await fetch(docxUrl)
        assert.equal(rejected.status, 409, rejected.ok ? 'wrong DOCX compatibility head was accepted' : await rejected.clone().text())
        assert.equal((await rejected.json()).code, 'PAPER_BROWSE_ASSET_INVALID')
      } finally { writeFileSync(file, originalBytes) }
      console.log('PASS committed DOCX exact version; same-paper old capture wrapper cannot replace its compatibility identity')
    })
  } finally { db.close() }
}

function paperPayload({ version = 'v2', paperId = 'paper-fixture' } = {}) {
  const publicationDigest = sha256(version)
  return { paperId, version, reviewRevision: null, consumerId: 'screen', publicationDigest, sourceAssetVersion: Number(version.slice(1)),
    assetBase: `/paper-assets/${paperId}/versions/${version}`,
    asset: { paper: { paperId, assetVersion: Number(version.slice(1)) }, content: { blocks: [], groups: {} } },
    consumption: { paperId, publicationDigest, sourceAssetVersion: Number(version.slice(1)), selections: [] }, figures: [], legacyAnalysis: {} }
}

async function verifyWire() {
  assert.equal(negotiatePaperOpenEncoding('gzip;q=0, *;q=1'), 'identity')
  assert.equal(negotiatePaperOpenEncoding('gzip;q=1, identity;q=0'), 'gzip')
  assert.equal(negotiatePaperOpenEncoding('gzip;q=0.1, identity;q=0.5'), 'identity')
  assert.equal(negotiatePaperOpenEncoding('gzip;q=0, identity;q=0'), null)
  assert.equal(negotiatePaperOpenEncoding('*;q=0'), null)
  const primary = { encodedBytes: 'AB==', mimeType: 'image/png', sha256: sha256(Uint8Array.of(0)),
    sourceArtifactRef: { artifactId: 'primary' }, pixelWidth: 1, pixelHeight: 1 }
  const displayVariant = { ...primary, encodedBytes: 'AQL=', byteLength: 2, sha256: sha256(Uint8Array.of(1, 2)),
    sourceArtifactRef: { artifactId: 'variant' } }
  const payload = paperPayload()
  payload.consumption.mediaArtifacts = [{ mediaId: 'one', ...primary, displayVariant },
    { mediaId: 'metadata-only', mimeType: 'image/png', sourceArtifactRef: { artifactId: 'meta' } }]
  await serve((request, response) => sendPaperBrowseOpen({ request, response, context: { sendJson } },
    request.url === '/text' ? paperPayload() : payload), async origin => {
    const options = { headers: { 'accept-encoding': 'gzip;q=0, *;q=1' } }
    const response = await fetch(origin, options)
    assert.equal(response.headers.get('content-encoding'), null)
    const form = await response.formData()
    const meta = JSON.parse(form.get('meta'))
    assert.doesNotMatch(form.get('meta'), /encodedBytes/u)
    assert.deepEqual((await decodePaperBrowseOpen(new Response(form), payload)).payload, payload)
    await assert.rejects(decodePaperBrowseOpen(new Response(form), { ...payload, version: 'v1' }), /target/)
    const corruptions = [
      ['missing', alternate => alternate.delete('canonical:0:primary')],
      ['extra', alternate => alternate.set('figure:0', new Blob(['x'], { type: 'image/png' }))],
      ['duplicate', alternate => alternate.append('canonical:0:primary', form.get('canonical:0:primary'))],
      ['different media', alternate => alternate.set('canonical:0:primary', new Blob([Uint8Array.of(3)], { type: 'image/png' }))],
      ['truncated', alternate => alternate.set('canonical:0:primary', new Blob([], { type: 'image/png' }))],
      ['same bytes wrong MIME', alternate => alternate.set('canonical:0:primary', new Blob([Uint8Array.of(0)], { type: 'image/jpeg' }))],
      ['swapped roles', alternate => {
        alternate.set('canonical:0:primary', form.get('canonical:0:variant'))
        alternate.set('canonical:0:variant', form.get('canonical:0:primary'))
      }],
      ['cross-version binding', alternate => alternate.set('meta', JSON.stringify({ ...meta, mediaBinding: [payload.paperId, 'v1'] }))],
    ]
    for (const [label, corrupt] of corruptions) {
      const mutated = new FormData()
      for (const [key, value] of form) mutated.append(key, value)
      corrupt(mutated)
      await assert.rejects(decodePaperBrowseOpen(new Response(mutated), payload), undefined, label)
    }
    const json = await fetch(`${origin}/text`, options)
    const body = json.clone().arrayBuffer()
    const decoded = await decodePaperBrowseOpen(json, payload)
    assert.deepEqual(decoded.payload, paperPayload())
    assert.equal(decoded.byteLength, (await body).byteLength)
    const rejected = await fetch(origin, { headers: { 'accept-encoding': '*;q=0' } })
    assert.equal(rejected.status, 406)
  })
  console.log('PASS native multipart and JSON, primary/variant, metadata-only, pad bits, encoding and eight rejection cases')
}

async function verifyDisconnect() {
  const payload = paperPayload()
  const bytes = Buffer.alloc(8 * 1024 * 1024)
  payload.consumption.mediaArtifacts = [{ mediaId: 'large', mimeType: 'image/png',
    encodedBytes: bytes.toString('base64'), sha256: sha256(bytes), sourceArtifactRef: { artifactId: 'large' } }]
  let finish
  const completion = new Promise(resolve => { finish = resolve })
  await serve(async (request, response) => {
    try {
      await sendPaperBrowseOpen({ request, response, context: { sendJson } }, payload)
      finish({ ended: response.writableEnded, closed: response.destroyed })
    }
    catch (error) { finish({ code: error.code, ended: response.writableEnded, closed: response.destroyed }) }
  }, async origin => {
    await new Promise((resolve, reject) => {
      const request = get(origin, { signal: AbortSignal.timeout(5000) }, response => {
        response.once('data', () => { response.destroy(); resolve() })
        response.once('error', reject)
      })
      request.once('error', reject)
    })
    const result = await completion
    assert.deepEqual(result, { code: 'ABORT_ERR', ended: false, closed: true })
  })
  console.log('PASS HTTP disconnect aborts active multipart stream')
}

try {
  await verifyWire()
  await verifyDisconnect()
  if (!process.argv.includes('--transport-only')) await verifyPublished()
} finally { rmSync(directory, { recursive: true, force: true }) }
