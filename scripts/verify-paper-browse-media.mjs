import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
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

async function verifyPublished() {
  const bankDbPath = path.join(directory, 'bank.sqlite')
  const paperAssetsDir = path.join(directory, 'assets')
  const paperId = 'paper-2026-i'
  seedConfirmedCanonicalDraftFixture({ repositoryRoot: path.resolve(import.meta.dirname, '..'), bankDbPath, paperAssetsDir })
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
        const { payload, figuresByIndex } = await decodePaperBrowseOpen(response, target)
        const expected = runtime.load({ ...target, consumerId: 'screen' })
        assert.deepEqual(payload.consumption, JSON.parse(JSON.stringify(expected)))
        assert.equal(payload.publicationDigest, expected.publicationDigest)
        assert.equal(payload.assetBase, `/paper-assets/${paperId}/versions/${version}`)
        const figure = payload.consumption.mediaArtifacts.find(item => item.mediaId === 'fig-paper-2026-i-reading-a-table-1')
        assert(figure)
        assert.equal(figuresByIndex.size, 0)
        const reading = projectCanonicalConsumerGroup({ consumption: payload.consumption,
          groupId: 'group-2026-i-reading-a', familyContractId: 'reading' })
        assert.ok(JSON.stringify(reading).includes(figure.mediaId))
        wireVersions.set(version, payload.publicationDigest)
        console.log('PASS real publication /open', version, payload.publicationDigest, figure.sha256)
      }
      assert.notEqual(wireVersions.get('v1'), wireVersions.get('v4'))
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
    assert.deepEqual((await decodePaperBrowseOpen(json, payload)).payload, paperPayload())
    const rejected = await fetch(origin, { headers: { 'accept-encoding': '*;q=0' } })
    assert.equal(rejected.status, 406)
  })
  console.log('PASS native multipart and JSON, primary/variant, metadata-only, pad bits, encoding and eight rejection cases')
}

async function verifyExternalFigures() {
  const root = path.join(directory, 'legacy')
  const versionDir = path.join(root, 'versions/v2')
  mkdirSync(path.join(versionDir, 'figures'), { recursive: true })
  const payload = paperPayload()
  payload.legacyAnalysis['reading-choice-analysis-v1.json'] = {}
  payload.consumption.selections.push({ mode: 'legacy', familyContractId: 'reading', groupIds: ['r'] })
  payload.asset.content.blocks.push({ type: 'group', groupId: 'r' })
  payload.asset.content.groups.r = { groupType: 'reading', passage: { paragraphs: [
    { text: '[图:one]' }, { text: '[图:one]' }, { text: '[图:two]' }, { text: 'unchanged [图:unused]' }, { text: '[图:missing]' },
  ] } }
  payload.figures.push({ figureId: 'a', file: 'a.png', placeholderMarker: '[图:one]' },
    { figureId: 'alias', file: 'a.png', placeholderMarker: '[图:two]' },
    { figureId: 'unused', file: 'absent.png', placeholderMarker: '[图:unused]' })
  const file = path.join(versionDir, 'figures/a.png')
  writeFileSync(file, Uint8Array.of(1, 2, 3))
  await serve((request, response) => sendPaperBrowseOpen({ request, response, context: { sendJson } }, payload,
    { root, directory: 'versions/v2' }), async origin => {
    const response = await fetch(origin, { headers: { 'accept-encoding': 'identity' } })
    const form = await response.formData()
    assert.deepEqual([...form.keys()].sort(), ['figure:0', 'meta'])
    const decoded = await decodePaperBrowseOpen(new Response(form), payload)
    assert.deepEqual([...decoded.figuresByIndex.keys()], [0, 1])
    assert.equal(decoded.figuresByIndex.get(0), decoded.figuresByIndex.get(1))
    rmSync(file)
    symlinkSync(path.join(versionDir, 'figures/target.png'), file)
    writeFileSync(path.join(versionDir, 'figures/target.png'), Uint8Array.of(1, 2, 3))
    assert.equal((await fetch(origin)).status, 409)
  })
  console.log('PASS external Screen marker selection, alias deduplication, omitted/unmatched markers and symlink rejection')
}

async function verifyReviewFigures() {
  const revisionId = 'rev-11111111-1111-1111-1111-111111111111'
  const otherId = 'rev-22222222-2222-2222-2222-222222222222'
  const revisionDirectory = id => path.join(directory, id)
  const { paperId, asset, consumption } = paperPayload()
  asset.content.blocks.push({ type: 'group', groupId: 'r' })
  asset.content.groups.r = { groupType: 'reading', passage: { paragraphs: [{ text: '[图:one]' }] } }
  consumption.selections.push({ mode: 'legacy', familyContractId: 'reading', groupIds: ['r'] })
  const file = 'figures/a.png'
  const manifestPath = 'figures/manifest.json'
  const manifest = JSON.stringify({ figures: [{ figureId: 'one', file: 'a.png', placeholderMarker: '[图:one]' }] })
  const primaryBytes = Uint8Array.of(4, 5, 6)
  const otherBytes = Uint8Array.of(7, 8, 9)
  const commitment = (path, bytes, mediaType) => ({ path, sha256: sha256(bytes), byteLength: Buffer.byteLength(bytes), mediaType })
  const commits = [commitment(manifestPath, manifest, 'application/json'), commitment(file, primaryBytes, 'image/png')]
  for (const [id, bytes] of [[revisionId, primaryBytes], [otherId, otherBytes]]) {
    const dir = revisionDirectory(id)
    mkdirSync(path.join(dir, 'figures'), { recursive: true })
    writeFileSync(path.join(dir, manifestPath), manifest)
    writeFileSync(path.join(dir, file), bytes)
  }
  const [route] = createPaperBrowseOpenRoutes({ getReviewStore: () => ({
    revisionDirectory,
    productReviewSummary: () => null,
    productPreviewForRevision: id => ({
      revision: { id, paperId, manifest: { files: commits } }, compatibility: { result: 'compatible' },
      preview: { paperAsset: asset, consumption, analysisSidecars: { 'reading-choice-analysis-v1.json': {} } },
    }),
  }) })
  await serve((request, response) => route.handle({ request, response, url: new URL(request.url, 'http://fixture'),
    context: { ...member, session: { ...member.session, role: request.headers['x-role'] ?? 'owner' },
      draftPaperStore, sendJson, resolveDataUserId: () => 'fixture' },
  }), async origin => {
    const target = { paperId, reviewRevision: revisionId }
    const url = `${origin}/api/paper-browse/open?${new URLSearchParams(target)}`
    const response = await fetch(url)
    assert.equal(response.status, 200, response.ok ? '' : await response.clone().text())
    const { payload, figuresByIndex } = await decodePaperBrowseOpen(response, target)
    assert.equal(payload.publicationDigest, null)
    assert.equal(payload.compatibility.result, 'compatible')
    assert.deepEqual(new Uint8Array(await figuresByIndex.get(0).arrayBuffer()), primaryBytes)
    assert.equal((await fetch(url, { headers: { 'x-role': 'member' } })).status, 403)
    assert.equal((await fetch(url.replace(paperId, 'paper-other'))).status, 404)
    assert.equal((await fetch(url.replace(revisionId, otherId))).status, 409)
    commits.pop()
    assert.equal((await fetch(url)).status, 409)
  })
  console.log('PASS review external media binds revision declaration, rejects sibling bytes and respects ACL')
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
  await verifyExternalFigures()
  await verifyReviewFigures()
  await verifyDisconnect()
  if (!process.argv.includes('--transport-only')) await verifyPublished()
} finally { rmSync(directory, { recursive: true, force: true }) }
