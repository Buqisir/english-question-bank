// verify-resource: browser-render
import './lib/reviewTestLockRoot.mjs'
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { AUTH_COOKIE_NAME, createSession, createUser, ensureAuthDatabaseShape, hashToken } from '../server/auth/auth.mjs'
import { createAgentToken, ensureAgentTokenShape } from '../server/agent-api/agentTokens.mjs'
import { acquireReviewCompatibilityLeader } from '../server/import-review/reviewCompatibilityScheduling.mjs'
import { createPublicationReader, publishedAssetPaths, withPublicationReader } from '../server/paper-canonical/visibility.mjs'
import { persistWritingAnalysisGroup } from '../server/writing-analysis/writingAnalysisBackfillService.mjs'
import { readCurrentListeningMaterialProjection } from '../server/search/listeningMaterialProjection.mjs'
import { createImportReviewStore } from '../server/import-review/importReviewStore.mjs'
import { createSinglePaperPromotionService } from '../server/import-review/singlePaperPromotion.mjs'
import { createBlobStore } from '../server/paper-import/blobStore.mjs'
import { migrateGroupOwnershipFixture, rebuildGroupOwnershipFixture } from './lib/groupOwnershipFixture.mjs'
import { beginOwnershipWrite, invalidateGroupOwnership, refreshPublishedOwnership } from '../server/paper-canonical/groupOwnership.mjs'
import { seedConfirmedCanonicalDraftFixture } from './lib/canonicalDraftE2eFixture.mjs'
import { finalizeReviewFixture, freezeReviewFixture } from './lib/reviewPublicationFixture.mjs'
import { decodePaperBrowseOpen } from '../shared/paper-browse/mediaTransport.mjs'
import { waitForDictionary } from './lib/dictionaryReady.mjs'
import { checkDataRoots } from './lib/checkDataRoots.mjs'
import { webm } from '../test-fixtures/listening-renditions/webm.mjs'

process.env.EQB_ANALYZED_PACKAGE_FIXTURE_ONLY = '1'
const { makeReviewRoot } = await import('./verify-universal-nck1-publish.mjs')
const root = path.resolve(import.meta.dirname, '..')
execFileSync(process.execPath, ['scripts/verify-paper-browse-open-bindings.mjs'], { cwd: root, stdio: 'inherit' })
execFileSync(process.execPath, ['scripts/verify-paper-browse-media.mjs', '--transport-only'], { cwd: root, stdio: 'inherit' })
const directory = realpathSync(mkdtempSync(path.join(tmpdir(), 'eqb-read-gate-')))
const assets = path.join(directory, 'assets')
const bankPath = path.join(directory, 'bank.sqlite')
const usersPath = path.join(directory, 'users.sqlite')
const space = path.join(directory, 'space')
const demotionMarker = path.join(directory, 'demote-during-render')
const metricMarker = path.join(directory, 'measure-request')
const metricFile = path.join(directory, 'request-sql.jsonl')
const db = new DatabaseSync(bankPath)
const users = new DatabaseSync(usersPath)
// The API process also writes these files (startup reconcile, sessions); wait for it instead of failing at once.
for (const connection of [db, users]) connection.exec('PRAGMA busy_timeout = 5000')
const paperId = 'paper-visibility-probe'
let child
const prompts = []
const provider = createServer(async (req, res) => {
  let body = ''
  for await (const chunk of req) body += chunk
  const { messages } = JSON.parse(body)
  prompts.push(messages.at(-1).content)
  const content = messages[0].content.includes('管家') ? { intent: 'search', rewrittenQuery: '阅读' } : { rankings: [] }
  res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(content) } }] }))
})
try {
  const publicPaper = seedConfirmedCanonicalDraftFixture({ repositoryRoot: root, bankDbPath: bankPath, paperAssetsDir: assets })
  const fixture = makeReviewRoot(directory, paperId, undefined, { listening: true })
  const projection = freezeReviewFixture(fixture.reviewRoot)
  const output = path.join(directory, 'ops')
  const store = createImportReviewStore({ dbPath: path.join(output, 'review.sqlite'), filesRoot: path.join(output, 'files'), rendererBuildId: 'fixture' })
  await store.ready()
  const reviewed = finalizeReviewFixture({ directory: fixture.reviewRoot, output, projection, store })
  const promotion = createSinglePaperPromotionService({
    getStore: () => store, openDatabase: () => new DatabaseSync(bankPath),
    paperAssetsDir: assets, blobStore: createBlobStore({ rootDir: path.join(output, 'blobs') }),
  })
  const result = await promotion.promoteOwner(paperId, reviewed.revision.id, { intent: 'publish',
    bundleDigest: reviewed.revision.bundleDigest, rendererBuildId: reviewed.revision.rendererBuildId,
    targetVisibility: 'staff' }, 'synthetic-owner')
  assert.equal(result.status, 'published', JSON.stringify(result.failure))
  const staffRoot = path.join(assets, paperId)
  const latest = path.join(staffRoot, 'latest')
  assert.equal(existsSync(latest), false)
  assert.equal(existsSync(publishedAssetPaths(assets, paperId).assetPath), false)
  function reconcileOwnership() {
    assert.equal(rebuildGroupOwnershipFixture(db, assets).ready, true)
  }
  function setVisibility(value) {
    db.prepare('UPDATE canonical_paper_publications SET visibility = ? WHERE paper_id = ?').run(value, paperId)
    reconcileOwnership()
  }
  const publicationRef = id => ({ ...db.prepare(`SELECT paper_id AS paperId, version_name AS versionName,
    publication_digest AS publicationDigest FROM canonical_paper_publications WHERE paper_id = ? AND is_current = 1`).get(id) })
  const source = publicationRef(paperId)
  const reading = Object.values(projection.paperAsset.content.groups).find(group => group.groupType === 'reading')
  const groupId = reading.groupId
  const traceLog = path.join(directory, 'audit.jsonl')
  const events = [{ traceId: 'probe', questionGroupId: publicPaper.groupIds[0] },
    { traceId: 'probe', questionGroupId: groupId, reason: 'fixture-reason', correctAnswer: 'fixture-answer' }]
  writeFileSync(traceLog, events.map(event => JSON.stringify(event)).join('\n'))

  db.prepare("INSERT INTO paper_sets(id, title) VALUES ('probe', 'Probe')").run()
  db.prepare("INSERT INTO paper_items(id,paper_set_id,item_type,item_id) VALUES ('item','probe','question_group',?)").run(groupId)
  ensureAuthDatabaseShape(users)
  ensureAgentTokenShape(users)
  function session(role) {
    const user = createUser(users, { username: role, passwordHash: 'unused', role })
    return { cookie: `${AUTH_COOKIE_NAME}=${createSession(users, user.id)}` }
  }
  const owner = session('owner'), member = session('member')
  const importer = createUser(users, { username: 'agent', passwordHash: 'unused', role: 'member' })
  users.prepare("UPDATE users SET account_kind = 'import_agent' WHERE id = ?").run(importer.id)
  const agent = { cookie: `${AUTH_COOKIE_NAME}=${createSession(users, importer.id)}` }
  const bearer = { authorization: `Bearer ${createAgentToken(users, { name: 'probe' }).token}` }
  await new Promise(resolve => provider.listen(0, '127.0.0.1', resolve))
  const reservation = createServer()
  await new Promise(resolve => reservation.listen(0, '127.0.0.1', resolve))
  const port = reservation.address().port
  await new Promise(resolve => reservation.close(resolve))
  const sqliteProbe = String.raw`
    export * from 'node:sqlite'
    import { DatabaseSync as RealDatabase } from 'node:sqlite'
    import { appendFileSync, existsSync } from 'node:fs'
    const bank = ${JSON.stringify(bankPath)}
    const users = ${JSON.stringify(usersPath)}
    const review = ${JSON.stringify(path.join(output, 'review.sqlite'))}
    const marker = ${JSON.stringify(metricMarker)}
    const log = ${JSON.stringify(metricFile)}
    globalThis.fixtureOpenBanks = new Set()
    function record(database, action) {
      if (database && existsSync(marker)) appendFileSync(log, JSON.stringify({ database, action }) + '\n')
    }
    export class DatabaseSync extends RealDatabase {
      constructor(...args) {
        super(...args)
        const [file] = args
        this.database = file === bank ? 'bank' : file === users ? 'user' : file === review ? 'review' : null
        if (this.database === 'bank') globalThis.fixtureOpenBanks.add(this)
        record(this.database, 'open')
      }
      close() {
        super.close()
        globalThis.fixtureOpenBanks.delete(this)
        record(this.database, 'close')
      }
      exec(sql) {
        record(this.database, 'exec')
        return super.exec(sql)
      }
      prepare(sql) {
        const statement = super.prepare(sql)
        const database = this.database
        return new Proxy(statement, { get(target, property) {
          const value = Reflect.get(target, property, target)
          if (typeof value !== 'function') return value
          return (...args) => {
            if (['all', 'get', 'run', 'iterate'].includes(property)) record(database, property)
            return value.apply(target, args)
          }
        } })
      }
    }
  `
  // Change authorization only after the real render receives its bound input.
  const preload = `
    import assert from 'node:assert/strict'
    import { existsSync, readFileSync, unlinkSync } from 'node:fs'
    import { registerHooks } from 'node:module'
    import { DatabaseSync } from 'node:sqlite'
    const marker = ${JSON.stringify(demotionMarker)}
    globalThis.mutateFixtureAuthorization = () => {
      if (!existsSync(marker)) return
      assert.equal(globalThis.fixtureOpenBanks.size, 0, 'no bank connection survives into the PDF wait')
      const db = new DatabaseSync(${JSON.stringify(usersPath)})
      try {
        const { kind, value } = JSON.parse(readFileSync(marker, 'utf8'))
        const mutations = {
          demote: "UPDATE users SET role = 'member' WHERE id = ? AND role = 'owner'",
          revoke: "DELETE FROM sessions WHERE token_hash = ?",
          agent: "UPDATE users SET account_kind = 'import_agent' WHERE id = ? AND account_kind = 'human'",
        }
        assert.equal(db.prepare(mutations[kind]).run(value).changes, 1)
        unlinkSync(marker)
      } finally { db.close() }
    }
    registerHooks({
      resolve(specifier, context, next) {
        if (specifier === 'node:sqlite' && context.parentURL?.startsWith(${JSON.stringify(new URL('../server/', import.meta.url).href)})) {
          return { url: ${JSON.stringify(`data:text/javascript,${encodeURIComponent(sqliteProbe)}`)}, shortCircuit: true }
        }
        return next(specifier, context)
      },
      load(url, context, next) {
      const loaded = next(url, context)
      if (url !== ${JSON.stringify(new URL('../server/draft-paper/paginationRenderer.mjs', import.meta.url).href)}) return loaded
      const source = String(loaded.source)
      const pdfCall = 'pdfBytes = await page.pdf('
      assert.ok(source.includes(pdfCall), 'missing Chromium PDF step')
      return { ...loaded, source: source.replaceAll(pdfCall, 'globalThis.mutateFixtureAuthorization()\\n      ' + pdfCall) }
    } })
  `
  // Background bank readers the server starts on a timer after listening, by the event each logs when done.
  const startupWarmUps = ['question-groups-prewarm', 'listening-rec-labels-prewarm']
  let warmedUp
  let pendingWarmUps
  async function startApi(overrides = {}) {
    child = spawn(process.execPath, ['--import', `data:text/javascript,${encodeURIComponent(preload)}`, 'server/api.mjs'], { cwd: root, env: {
      ...process.env, ...checkDataRoots(directory), QUESTION_BANK_VERIFY_AUDIT_LOG: traceLog, QUESTION_BANK_DB: bankPath, USER_DATA_DB: usersPath, QUESTION_BANK_PAPER_ASSET_ROOT: assets,
      QUESTION_BANK_API_PORT: String(port), QUESTION_BANK_USER_SPACE_ROOT: space,
      QUESTION_BANK_IMPORT_OPS_ROOT: path.join(directory, 'api-ops'), QUESTION_BANK_IMPORT_OPS_DB: path.join(directory, 'api.sqlite'),
      QUESTION_BANK_BLOB_ROOT: path.join(directory, 'ops/blobs'), QUESTION_BANK_FILE_STORE: 'local',
      QUESTION_BANK_BUILD_ID: 'fixture', QUESTION_BANK_QUESTION_GROUPS_PREWARM_MS: '0',
      QUESTION_BANK_LISTENING_OPUS: 'on', QUESTION_BANK_LISTENING_REC_ROOT: path.join(directory, 'listening-rec'),
      DEEPSEEK_API_URL: `http://127.0.0.1:${provider.address().port}`, DEEPSEEK_API_KEY: 'fixture',
      ...overrides,
    }, stdio: ['ignore', 'pipe', 'inherit'] })
    const pending = pendingWarmUps = new Set(startupWarmUps)
    let output = ''
    warmedUp = new Promise(resolve => child.stdout.on('data', chunk => {
      output += chunk
      for (const event of pending) if (output.includes(`"ev":"${event}"`)) pending.delete(event)
      output = output.slice(-500)
      if (!pending.size) resolve()
    }))
    let startup = ''
    await Promise.race([new Promise(resolve => child.stdout.on('data', chunk => {
      startup = (startup + chunk).slice(-500)
      if (startup.includes('Question bank API listening')) resolve()
    })), once(child, 'exit').then(() => { throw new Error('API exited during startup') })])
  }
  async function stopApi() {
    const stopped = once(child, 'exit')
    child.kill()
    await stopped
  }
  await startApi()

  async function check(headers, route, status, { body, method = body ? 'POST' : 'GET', range, cacheControl } = {}) {
    const response = await fetch(`http://127.0.0.1:${port}${route}`, {
      headers: { ...headers, ...(range && { range }), ...(body && { 'content-type': 'application/json' }) },
      method, body: body && JSON.stringify(body),
    })
    const text = await response.text()
    assert.equal(response.status, status, `${route} ${text.slice(0, 250)}`)
    if (cacheControl) assert.equal(response.headers.get('cache-control'), cacheControl, route)
    if (headers === owner && status < 300 && db.prepare('SELECT 1 FROM canonical_paper_publications WHERE visibility = ?').get('staff')) {
      assert.equal(response.headers.get('cache-control'), 'private, no-store', route)
    }
    return text
  }
  let lastMeasurement
  // The server starts background bank readers on timers after listening (2, 4 and 8 s).
  // A measured request yields while it waits (BUB-503 canonical worker), so one of them
  // could open the bank inside the measurement. Measure only after the logged warm-ups
  // are done and the bank has then been quiet for three seconds.
  async function waitForQuietBank() {
    let timer
    await Promise.race([warmedUp, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`startup warm-ups did not finish: ${[...pendingWarmUps].join(', ')}`)), 60_000)
    })]).finally(() => clearTimeout(timer))
    const deadline = Date.now() + 30_000
    writeFileSync(metricMarker, 'quiet')
    try {
      let quiet = 0
      while (Date.now() < deadline) {
        writeFileSync(metricFile, '')
        await new Promise(resolve => setTimeout(resolve, 500))
        quiet = readFileSync(metricFile, 'utf8').includes('"bank"') ? 0 : quiet + 1
        if (quiet >= 6) return
      }
      throw new Error('bank never went quiet before the measured request')
    } finally {
      rmSync(metricMarker, { force: true })
    }
  }
  // One bank connection per request, unless the caller states why it takes more; never two at once.
  async function measure(label, action, { bankOpens = 1 } = {}) {
    await waitForQuietBank()
    writeFileSync(metricFile, '')
    writeFileSync(metricMarker, label)
    try {
      const result = await action()
      const events = readFileSync(metricFile, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line))
      const totals = Object.fromEntries(['bank', 'user', 'review'].map(database => {
        const selected = events.filter(event => event.database === database)
        return [database, { opened: selected.filter(event => event.action === 'open').length,
          closed: selected.filter(event => event.action === 'close').length,
          exec: selected.filter(event => event.action === 'exec').length,
          statements: selected.filter(event => !['open', 'close', 'exec'].includes(event.action)).length }]
      }))
      assert.equal(totals.bank.opened, bankOpens, label)
      assert.equal(totals.bank.closed, bankOpens, label)
      const bankTurns = events.filter(event => event.database === 'bank' && ['open', 'close'].includes(event.action))
      assert.ok(bankTurns.every((event, at) => event.action === (at % 2 ? 'close' : 'open')), `${label}: overlapping bank connections`)
      assert.equal(totals.user.opened, totals.user.closed, label)
      assert.equal(totals.review.opened, totals.review.closed, label)
      console.log(JSON.stringify({ ownershipRequest: label, ...totals }))
      lastMeasurement = totals
      return result
    } finally {
      rmSync(metricMarker, { force: true })
    }
  }
  const openCache = { cacheControl: 'private, no-store' }
  const browseOpen = id => `/api/paper-browse/open?paperId=${id}`
  const staffOpen = browseOpen(paperId)
  const publicOpen = browseOpen(publicPaper.paperId)
  const reviewOpen = `${staffOpen}&reviewRevision=${reviewed.revision.id}`
  await check({}, publicOpen, 401, openCache)
  await check(agent, publicOpen, 403, openCache)
  await check(member, staffOpen, 404, openCache)
  await check(member, reviewOpen, 403, openCache)
  await check(owner, `${reviewOpen}&version=v1`, 400, openCache)
  await check(owner, `${staffOpen}&version=v99`, 404, openCache)
  const staffOverview = JSON.parse(await measure('paper browse open staff', () => check(owner, staffOpen, 200, openCache)))
  assert.equal(staffOverview.publicationDigest, source.publicationDigest)
  assert.equal(staffOverview.assetBase, `/paper-assets/${paperId}/versions/v1`)
  assert.equal(staffOverview.asset.paper.paperId, paperId)
  assert.equal(staffOverview.draftSummary, null)
  assert.equal(staffOverview.pdfInventory.status, 'ok')
  assert.equal(staffOverview.actorScope.role, 'owner')
  assert.deepEqual(staffOverview.productReview, { status: 'ok', detail: { paperId, latest: null, discussionThreadId: null, published: null } })
  assert.ok(staffOverview.groupCards.some(card => card.id === groupId && card.canonicalPaperId === paperId))
  assert.ok(staffOverview.groupCards.every(card => card.canonicalPaperId === paperId))
  const initialBrowseReads = lastMeasurement
  db.exec(`WITH RECURSIVE extra(n) AS (VALUES(1) UNION ALL SELECT n + 1 FROM extra WHERE n < 128)
    INSERT INTO question_groups(id, passage_id, group_type, title, difficulty)
    SELECT 'unrelated-browse-' || n, (SELECT passage_id FROM question_groups LIMIT 1), 'other', 'Unrelated', 'low' FROM extra;
    INSERT INTO questions(id, group_id, difficulty)
      SELECT id || '-q', id, 'low' FROM question_groups WHERE id GLOB 'unrelated-browse-*';
    INSERT INTO options(id, question_id, label)
      SELECT id || '-a', id, 'A' FROM questions WHERE id GLOB 'unrelated-browse-*';`)
  try {
    assert.deepEqual(JSON.parse(await measure('paper browse open with unrelated groups', () => check(owner, staffOpen, 200, openCache))), staffOverview)
    assert.deepEqual(lastMeasurement, initialBrowseReads)
    for (const [table, key, value] of [
      ['question_groups', 'id', groupId], ['questions', 'group_id', groupId], ['options', 'question_id', reading.questionIds[0]],
    ]) {
      const plan = db.prepare(`EXPLAIN QUERY PLAN SELECT * FROM ${table} WHERE ${key} IN (?)`).get(value).detail
      assert.match(plan, /^SEARCH /, plan)
      console.log('PASS paper browse bounded plan', plan)
    }
  } finally {
    db.exec("DELETE FROM options WHERE id GLOB 'unrelated-browse-*'; DELETE FROM questions WHERE id GLOB 'unrelated-browse-*'; DELETE FROM question_groups WHERE id GLOB 'unrelated-browse-*'")
  }
  const sealedFile = path.join(staffRoot, 'versions/v1/canonical/source-asset.bin')
  const undamagedFile = `${sealedFile}.fixture-original`
  renameSync(sealedFile, undamagedFile)
  try {
    writeFileSync(sealedFile, 'damaged fixture')
    assert.equal(JSON.parse(await check(owner, staffOpen, 409, openCache)).code, 'CANONICAL_CONSUMPTION_REJECTED')
    await check(member, staffOpen, 404, openCache)
  } finally { renameSync(undamagedFile, sealedFile) }
  assert.deepEqual(JSON.parse(await check(owner, `${staffOpen}&version=v1`, 200, openCache)), staffOverview)
  const mediaResponse = await fetch(`http://127.0.0.1:${port}${publicOpen}&version=v4`, { headers: member })
  assert.equal(mediaResponse.status, 200, mediaResponse.ok ? '' : await mediaResponse.clone().text())
  assert.equal(mediaResponse.headers.get('cache-control'), openCache.cacheControl)
  assert.match(mediaResponse.headers.get('content-type'), /^multipart\/form-data;/u)
  const opened = await decodePaperBrowseOpen(mediaResponse, { paperId: publicPaper.paperId, version: 'v4' })
  const screen = JSON.parse(await check(member, `/api/paper-canonical/consumption?paperId=${publicPaper.paperId}&version=v4`, 200))
  assert.equal(opened.payload.publicationDigest, createPublicationReader(db, null).resolveReadablePublication(publicPaper.paperId, 'v4').publication_digest)
  assert.deepEqual(opened.payload.consumption.mediaArtifacts, screen.mediaArtifacts)
  assert.equal(opened.payload.actorScope.role, 'member')
  assert.equal(Object.hasOwn(opened.payload, 'productReview'), false)
  setVisibility('public')
  // Before the legacy-latest fixture below, the promoted staff version has no
  // public latest pointer. Exercise the now-public bound archive explicitly.
  const publicOverview = JSON.parse(await check(member, `${staffOpen}&version=v1`, 200, openCache))
  assert.equal(publicOverview.actorScope.role, 'member')
  assert.equal(publicOverview.asset.paper.paperId, paperId)
  assert.equal(Object.hasOwn(publicOverview, 'productReview'), false)
  assert.equal(publicOverview.draftSummary, null)
  assert.ok(!JSON.stringify(publicOverview).includes('source-references-v1.json'))
  setVisibility('staff')

  // 省流量 Opus 音轨：侧库按 playback sha 挂上，跟 MP3 同一可见性、同缓存头、同样支持 Range。
  let opusBytes
  // 卷还只有 Owner 可见时由导题账号传（BUB-667）：它能传，但仍打不开这份卷；普通账号既看不到也传不了。
  async function uploadOpus() {
    const screen = JSON.parse(await check(owner, `/api/paper-canonical/consumption?paperId=${paperId}`, 200))
    opusBytes = Buffer.from(webm({ durationMs: screen.listeningAudio.durationSeconds * 1000 }))
    const put = async (headers, id = paperId) => {
      const response = await fetch(`http://127.0.0.1:${port}/api/listening-renditions/${id}/opus24`, { method: 'PUT', headers, body: opusBytes })
      return [response.status, await response.json()]
    }
    assert.equal(createPublicationReader(db, null).resolveReadablePublication(paperId), null)
    assert.deepEqual(await put(member), [403, { error: 'forbidden' }])
    assert.equal((await put(agent, 'paper-unknown'))[0], 404)
    const [status, meta] = await put(agent)
    assert.deepEqual([status, meta.ok, meta.playbackSha256], [200, true, screen.listeningAudio.sha256], JSON.stringify(meta))
    for (const route of [`/api/paper-canonical/consumption?paperId=${paperId}`, `/paper-assets/${paperId}/latest/listening/playback-opus24.webm`]) {
      assert.ok([403, 404].includes((await fetch(`http://127.0.0.1:${port}${route}`, { headers: agent })).status), route)
    }
  }
  async function verifyOpus(headers, visible) {
    if (visible && !opusBytes) await uploadOpus()
    if (!opusBytes) return
    const opus = `/paper-assets/${paperId}/latest/listening/playback-opus24.webm`
    if (visible) {
      const screen = JSON.parse(await check(headers, `/api/paper-canonical/consumption?paperId=${paperId}`, 200))
      assert.deepEqual(screen.listeningAudio.renditions, [{ id: 'opus24', url: screen.listeningAudio.url.replace(/playback\.mp3$/u, 'playback-opus24.webm'),
        mediaType: 'audio/webm; codecs="opus"', byteLength: opusBytes.length }])
    }
    const response = await fetch(`http://127.0.0.1:${port}${opus}`, { headers: { ...headers, range: 'bytes=1-4' } })
    const body = Buffer.from(await response.arrayBuffer())
    assert.equal(response.status, visible ? 206 : 404, opus)
    if (!visible) return
    assert.equal(response.headers.get('content-type'), 'audio/webm')
    assert.equal(response.headers.get('cache-control'), headers === owner ? 'private, no-store' : 'private, no-cache')
    assert.deepEqual(body, opusBytes.subarray(1, 5))
    await check(headers, `/paper-assets/${paperId}/versions/v1/listening/playback-opus24.webm`, 200, { method: 'HEAD' })
  }

  async function verify(headers, visible) {
    const status = visible ? 200 : 404
    const list = JSON.parse(await check(headers, '/api/question-groups', 200)).questionGroups
    assert.equal(list.find(group => group.id === groupId)?.canonicalPaperId, visible ? paperId : undefined)
    assert.ok(list.some(group => group.id === publicPaper.groupIds[0]))
    await check(headers, `/api/question-groups/${groupId}`, status)
    if (visible && headers === owner) {
      await measure('whole canonical screen', () => check(headers, `/api/paper-canonical/consumption?paperId=${paperId}`, status))
    } else await check(headers, `/api/paper-canonical/consumption?paperId=${paperId}`, status)
    await verifyOpus(headers, visible)
    await check(headers, `/api/papers/${paperId}/listening-materials`, status)
    const facets = JSON.parse(await check(headers, '/api/teaching-facets', 200)).groups
    assert.equal(Object.hasOwn(facets, groupId), visible)
    await check(headers, '/api/similar-passages', status, { body: { groupId } })
    await check(headers, '/api/similar-questions', status, { body: { seeds: [{ questionId: reading.questionIds[0] }] } })
    assert.equal(JSON.parse(await check(headers, '/api/paper-sets', 200)).paperSets.some(set => set.id === 'probe'), visible)
    await check(headers, '/api/paper-sets/probe', status)
    for (const edition of ['largeComplete', 'largeNoListening', 'economy8', 'answerOnly']) {
      await check(headers, `/api/exports/papers/${paperId}/pdf?edition=${edition}&publicationDigest=${source.publicationDigest}`, status)
    }
    await check(headers, `/paper-assets/${paperId}/latest/paper-asset.json`, status)
    await check(headers, `/paper-assets/${paperId}/latest/analyses/reading-choice-analysis-v1.json`, status)
    await check(headers, `/paper-assets/${paperId}/latest/listening/playback.mp3`, visible ? 206 : 404, {
      range: 'bytes=1-4', cacheControl: visible && (headers === owner ? 'private, no-store' : 'private, no-cache'),
    })
    await check(headers, `/paper-assets/${paperId}/versions/v1/listening/playback.mp3`, status, { method: 'HEAD' })
    await check(headers, `/paper-assets/${paperId}/versions/v1/listening/playback.mp3`, visible ? 206 : 404, { range: 'bytes=1-4' })
    const addItem = () => check(headers, '/api/draft-papers/current/items', visible ? 201 : 404, { body: { groupId } })
    // Four short connections, one after another (BUB-495): the draft's papers, the added group's paper and their
    // publications are looked up first, the papers are validated off the main thread with no bank open, then the write.
    const add = visible && headers === owner ? await measure('first group into draft', addItem, { bankOpens: 4 }) : await addItem()
    if (visible) return JSON.parse(add).draftPaper.id
  }
  const legacyId = 'paper-legacy-probe'
  const versionDir = path.join(assets, legacyId, 'versions/v1')
  mkdirSync(versionDir, { recursive: true })
  writeFileSync(path.join(versionDir, 'paper-asset.json'), JSON.stringify({
    schemaVersion: 'paper-asset-v1', paper: { paperId: legacyId },
    content: { blocks: [{ type: 'group', groupId: 'pending-probe' }],
      groups: { 'pending-probe': { groupId: 'pending-probe', title: 'Pending', groupType: 'reading' } } },
  }))
  // Files exist while the publisher's rows are still invisible to a second connection.
  db.exec('BEGIN IMMEDIATE')
  const beforeLegacyPublish = beginOwnershipWrite(db)
  db.prepare(`INSERT INTO paper_asset_versions (id,paper_id,asset_version,version_name,version_dir,status)
    VALUES ('legacy-row',?,1,'v1',?,'published')`).run(legacyId, versionDir)
  await check(member, '/api/question-groups/pending-probe', 404)
  await check(member, `/paper-assets/${legacyId}/latest/paper-asset.json`, 404)
  refreshPublishedOwnership(db, assets, legacyId, beforeLegacyPublish)
  db.exec('COMMIT')
  const committedGroup = JSON.parse(await check(member, '/api/question-groups/pending-probe', 200))
  assert.equal(committedGroup.questionGroup.paperId, legacyId)
  for (const version of ['latest', 'versions/v1']) {
    await check(member, `/paper-assets/${legacyId}/${version}/paper-asset.json`, 200)
  }
  await check(member, `/paper-assets/${legacyId}/versions/v2/paper-asset.json`, 404)

  const word = '/api/paper-dictionary/entry?w=town'
  await waitForDictionary(`http://127.0.0.1:${port}`, member)
  const examples = entry => JSON.parse(entry).senses.flatMap(sense => sense.examples)
  // Entry examples (BUB-479): the sentence itself may show, but a paper the reader cannot open gives only its label,
  // never an id, title or locator; a withdrawn paper gives no example at all.
  const examplePaper = 'paper-gaokao-2020-national-iii'
  const setExamplePaper = db.prepare(`INSERT OR REPLACE INTO canonical_paper_publications
    (paper_id,version_name,source_asset_version,publication_digest,is_current,visibility)
    VALUES (?,'v1',1,'fixture-example',?,?)`)
  setExamplePaper.run(examplePaper, 1, 'staff')
  const sample = examples(await check(owner, word, 200)).find(item => item.source.paperId === examplePaper)
  assert.ok(sample?.source.linkable && sample.source.paperTitle && sample.source.groupId, 'staff opens the soft-published source')
  const labelOnly = async () => {
    const text = await check(member, word, 200)
    const seen = examples(text).find(item => item.exampleId === sample.exampleId)
    assert.deepEqual(seen.source, { label: sample.source.label, linkable: false })
    for (const privateValue of [examplePaper, sample.source.paperTitle, sample.source.groupId]) assert.ok(!text.includes(privateValue))
  }
  await labelOnly()
  setExamplePaper.run(examplePaper, 1, 'public')
  assert.deepEqual(examples(await check(member, word, 200)).find(item => item.exampleId === sample.exampleId).source, sample.source)
  setExamplePaper.run(examplePaper, 0, 'public')
  assert.ok(!examples(await check(member, word, 200)).some(item => item.exampleId === sample.exampleId))
  db.prepare('DELETE FROM canonical_paper_publications WHERE paper_id = ?').run(examplePaper)
  await labelOnly()
  reconcileOwnership()

  const queries = []
  const reader = createPublicationReader({ prepare(sql) { queries.push(sql); return db.prepare(sql) } }, null)
  reader.assetPublication(publicPaper.paperId, 'v1')
  reader.assetPublication(publicPaper.paperId, 'v999')
  reader.assetPublication(legacyId)
  reader.groupHidden(groupId)
  for (const sql of queries) {
    const args = Array.from(sql.matchAll(/\?/g), () => publicPaper.paperId)
    const plan = db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...args).map(row => row.detail)
    assert.ok(plan.every(step => !step.startsWith('SCAN ')), plan.join(', '))
  }
  invalidateGroupOwnership(db)
  const hiddenWholePaper = `/api/paper-canonical/consumption?paperId=${paperId}`
  const draftItem = '/api/draft-papers/current/items'
  assert.equal(JSON.parse(await check(member, staffOpen, 404, openCache)).code, 'PUBLICATION_NOT_FOUND')
  assert.equal(JSON.parse(await check(owner, staffOpen, 503, openCache)).code, 'PAPER_GROUP_OWNERSHIP_UNAVAILABLE')
  await check(member, hiddenWholePaper, 404)
  await check(member, `/api/question-groups/${groupId}`, 404)
  await check(member, draftItem, 404, { body: { groupId } })
  await check({}, draftItem, 401, { body: { groupId } })
  const unavailable = JSON.parse(await check(owner, draftItem, 503, { body: { groupId } }))
  assert.deepEqual(unavailable, { error: 'Paper group ownership is unavailable', code: 'PAPER_GROUP_OWNERSHIP_UNAVAILABLE' })
  const ownerWholePaper = JSON.parse(await check(owner, hiddenWholePaper, 503))
  assert.equal(ownerWholePaper.code, unavailable.code)
  assert.equal(users.prepare('SELECT count(*) AS n FROM draft_papers').get().n, 0, 'failed ownership admission did not write a draft')
  reconcileOwnership()
  const draft = await verify(owner, true)
  const activeOpen = JSON.parse(await check(owner, staffOpen, 200, openCache))
  assert.deepEqual(activeOpen.draftSummary, { id: draft, count: 1 })
  assert.equal(activeOpen.groupCards.find(card => card.id === groupId)?.draftPaperButtonState, 'in_current_draft')
  assert.equal(users.prepare('SELECT count(*) AS n FROM draft_paper_items WHERE draft_paper_id = ?').get(draft).n, 1)
  await verify(member, false)
  assert.ok(!(await check(bearer, '/api/agent/v1/papers', 200)).includes(paperId))
  await check(bearer, `/api/agent/v1/papers/${paperId}`, 404)
  // draft-paper-v2 step 1: the pdf-editions read is retired; drafts export 学生卷 / 答案.
  await check(owner, `/api/draft-papers/${draft}/pdf-editions`, 404)
  const preview = `/api/draft-papers/${draft}/print-html?product=student`
  const mixed = JSON.parse(await check(owner, '/api/draft-papers/current/items', 201,
    { body: { groupId: publicPaper.groupIds[0] } })).draftPaper
  assert.equal(mixed.id, draft)
  const folder = JSON.parse(await check({ ...owner }, '/api/my-space/folders', 201,
    { body: { name: 'Saved PDFs' } })).folder
  const save = (headers = owner, status = 201) => check(headers, '/api/my-space/artifacts', status, {
    body: { draftPaperId: draft, product: 'student', folderId: folder.id },
  }).then(JSON.parse)
  invalidateGroupOwnership(db)
  assert.deepEqual(await save(owner, 503), unavailable)
  assert.equal(users.prepare('SELECT count(*) AS n FROM my_space_artifacts').get().n, 0)
  reconcileOwnership()
  const first = await save()
  assert.equal(first.reusedRecentPdf, false)
  await check(owner, preview, 200)
  const saved = await save()
  assert.equal(saved.reusedRecentPdf, true)
  {
    // draft-paper-v2 step 1: 学生卷 includes every group, listening too.
    const listeningIds = Object.values(projection.paperAsset.content.groups)
      .filter(group => group.groupType === 'listening').map(group => group.groupId)
    assert.equal(listeningIds.length, 2)
    const added = []
    for (const id of listeningIds) {
      added.push(JSON.parse(await check(owner, '/api/draft-papers/current/items', 201, { body: { groupId: id } }))
        .draftPaper.items.find(item => item.groupId === id).id)
    }
    const student = JSON.parse(await check(owner, `/api/draft-papers/${draft}/pagination?product=student`, 200))
    for (const id of listeningIds) assert.ok(student.paginatedHtml.includes(`data-canonical-group-id="${id}"`), id)
    for (const itemId of added) await check(owner, `/api/draft-papers/${draft}/items/${itemId}`, 200, { method: 'DELETE' })
  }
  {
    // draft-paper-v2 step 1: 答案 renders once for a draft whose groups carry reviewed source answers.
    const mixedItem = mixed.items.find(item => item.groupId === publicPaper.groupIds[0])
    await check(owner, `/api/draft-papers/${draft}/items/${mixedItem.id}`, 200, { method: 'DELETE' })
    const answers = JSON.parse(await check(owner, `/api/draft-papers/${draft}/pagination?product=answerOnly`, 200))
    assert.ok(answers.pageCount >= 1)
    const response = await fetch(`http://127.0.0.1:${port}/api/draft-papers/${draft}/print-pdf`, { method: 'POST',
      headers: { ...owner, 'content-type': 'application/json' }, body: JSON.stringify({ product: 'answerOnly' }) })
    const bytes = Buffer.from(await response.arrayBuffer())
    assert.equal(response.status, 200, bytes.toString().slice(0, 250))
    assert.equal(bytes.subarray(0, 5).toString(), '%PDF-')
    assert.equal(Number(response.headers.get('x-paper-page-count')), answers.pageCount)
    await check(owner, '/api/draft-papers/current/items', 201, { body: { groupId: publicPaper.groupIds[0] } })
  }
  const artifactRow = users.prepare('SELECT * FROM my_space_artifacts WHERE id = ?')
  const savedRow = artifactRow.get(saved.artifact.id)
  assert.deepEqual(JSON.parse(savedRow.source_publications_json), [source, publicationRef(publicPaper.paperId)])
  assert.equal(artifactRow.get(first.artifact.id).source_publications_json, savedRow.source_publications_json)
  await check({ ...owner }, `/api/my-space/artifacts/${first.artifact.id}`, 200, { method: 'DELETE' })
  assert.match(await check(owner, saved.artifact.fileUrl, 200), /^%PDF-/)
  await check(member, saved.artifact.fileUrl, 404, { cacheControl: 'private, no-store' })

  // The printed title changes the render signature while preserving the same sources.
  await check({ ...owner }, `/api/draft-papers/${draft}`, 200, { method: 'PATCH', body: { title: 'Demotion during PDF render' } })
  const countArtifacts = users.prepare('SELECT COUNT(*) AS count FROM my_space_artifacts')
  const artifactsBefore = countArtifacts.get().count
  const filesBefore = readdirSync(space).sort()
  writeFileSync(demotionMarker, JSON.stringify({ kind: 'demote', value: savedRow.user_id }))
  assert.deepEqual(await save(owner, 404), { error: 'Publication not found' })
  assert.equal(existsSync(demotionMarker), false, 'the real render must reach the demotion step')
  assert.equal(countArtifacts.get().count, artifactsBefore)
  assert.deepEqual(readdirSync(space).sort(), filesBefore)
  users.prepare("UPDATE users SET role = 'owner' WHERE id = ?").run(savedRow.user_id)

  const ownerToken = owner.cookie.slice(AUTH_COOKIE_NAME.length + 1)
  const tokenHash = hashToken(ownerToken)
  const sessionRow = users.prepare('SELECT * FROM sessions WHERE token_hash = ?').get(tokenHash)
  const lastPrinted = () => users.prepare('SELECT last_printed_at FROM draft_papers WHERE id = ?').get(draft).last_printed_at
  for (const [kind, value, status, error] of [
    ['revoke', tokenHash, 401, 'not_authenticated'],
    ['agent', savedRow.user_id, 403, 'agent_account_scope_forbidden'],
  ]) {
    await check(owner, `/api/draft-papers/${draft}`, 200, { method: 'PATCH', body: { title: `Auth changes during ${kind}` } })
    users.prepare("UPDATE draft_papers SET last_printed_at = '2000-01-01 00:00:00' WHERE id = ?").run(draft)
    writeFileSync(demotionMarker, JSON.stringify({ kind, value }))
    assert.deepEqual(await save(owner, status), { error })
    assert.equal(existsSync(demotionMarker), false)
    assert.equal(countArtifacts.get().count, artifactsBefore)
    assert.deepEqual(readdirSync(space).sort(), filesBefore)
    assert.notEqual(lastPrinted(), '2000-01-01 00:00:00', 'the PDF export happened before the save authorization check')
    if (kind === 'revoke') {
      users.prepare('INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
        .run(sessionRow.token_hash, sessionRow.user_id, sessionRow.created_at, sessionRow.expires_at)
    } else {
      users.prepare("UPDATE users SET account_kind = 'human' WHERE id = ?").run(savedRow.user_id)
    }
  }

  const legacyPdfPath = path.join(space, 'artifact-legacy.pdf')
  writeFileSync(legacyPdfPath, '%PDF-1.4\n%%EOF')
  users.prepare(`INSERT INTO my_space_artifacts (id, user_id, folder_id, title, file_name, file_path, source_draft_paper_id)
    VALUES ('artifact-legacy', ?, ?, 'Legacy PDF', 'legacy.pdf', ?, ?)`)
    .run(savedRow.user_id, folder.id, legacyPdfPath, draft)
  const staffItem = mixed.items.find(item => item.groupId === groupId)
  await check({ ...owner }, `/api/draft-papers/${draft}/items/${staffItem.id}`, 200, { method: 'DELETE' })

  async function verifySavedPdf(visible, sourceDraftExists = true) {
    const headers = { ...owner }
    const cache = { cacheControl: 'private, no-store' }
    const list = JSON.parse(await check(headers, `/api/my-space?folderId=${folder.id}`, 200, cache))
    assert.equal(list.artifacts.some(artifact => artifact.id === saved.artifact.id), visible)
    assert.ok(list.artifacts.every(artifact => artifact.sourceDraftExists === sourceDraftExists))
    assert.equal(list.folders[0].artifactCount, visible ? 2 : 1)
    assert.deepEqual(JSON.parse(await check(headers, '/api/my-space/artifacts', 200, cache)).artifacts, list.artifacts)
    assert.deepEqual(JSON.parse(await check(headers, '/api/my-space/folders', 200, cache)).folders, list.folders)
    assert.ok(list.artifacts.some(artifact => artifact.id === 'artifact-legacy'))
    await check(headers, saved.artifact.fileUrl, visible ? 200 : 404, cache)
    await check(headers, '/user-space/files/artifact-legacy.pdf', 200, cache)
  }
  await verifySavedPdf(true)
  db.prepare('UPDATE canonical_paper_publications SET is_current = 0 WHERE paper_id = ?').run(paperId)
  db.prepare(`INSERT INTO canonical_paper_publications
    (paper_id, version_name, source_asset_version, publication_digest, is_current, visibility)
    VALUES (?, 'v99', 99, 'newer-public-version', 1, 'public')`).run(paperId)
  reconcileOwnership()
  const history = JSON.parse(await check(owner, `${staffOpen}&version=v1`, 200, openCache))
  assert.equal(history.publicationDigest, source.publicationDigest)
  assert.equal(history.assetBase, `/paper-assets/${paperId}/versions/v1`)
  await check(member, `${staffOpen}&version=v1`, 404, openCache)
  await verifySavedPdf(true)
  users.prepare("UPDATE users SET role = 'member' WHERE id = ?").run(savedRow.user_id)
  await verifySavedPdf(false)
  const savedPublic = await save({ ...owner })
  assert.deepEqual(JSON.parse(artifactRow.get(savedPublic.artifact.id).source_publications_json), [publicationRef(publicPaper.paperId)])
  assert.match(await check({ ...owner }, savedPublic.artifact.fileUrl, 200), /^%PDF-/)
  await check({ ...owner }, `/api/my-space/artifacts/${savedPublic.artifact.id}`, 200, { method: 'DELETE' })
  users.prepare("UPDATE users SET role = 'owner' WHERE id = ?").run(savedRow.user_id)
  db.prepare("DELETE FROM canonical_paper_publications WHERE paper_id = ? AND version_name = 'v99'").run(paperId)
  db.prepare('UPDATE canonical_paper_publications SET is_current = 1 WHERE paper_id = ?').run(paperId)
  db.prepare("UPDATE canonical_paper_publications SET publication_digest = 'mismatch' WHERE paper_id = ?").run(paperId)
  await verifySavedPdf(false)
  db.prepare('UPDATE canonical_paper_publications SET publication_digest = ? WHERE paper_id = ?').run(source.publicationDigest, paperId)
  reconcileOwnership()
  await check(owner, '/api/draft-papers/current/items', 201, { body: { groupId } })
  setVisibility('withdrawn')
  await verifySavedPdf(false)
  for (const actor of [member, owner]) await verify(actor, false)
  // Owner 2026-12-10 (spec S7): a hidden paper's group no longer fails the whole draft.
  // It is listed offline with no card, and print and pagination leave it out.
  const offline = JSON.parse(await check(owner, `/api/draft-papers/${draft}`, 200)).draftPaper
    ?? JSON.parse(await check(owner, `/api/draft-papers/${draft}`, 200))
  const offlineItem = offline.items.find(item => item.groupId === groupId)
  assert.equal(offlineItem.groupWithdrawn, true)
  assert.equal(offlineItem.groupMissing, true)
  assert.equal(offlineItem.questionGroup, null)
  const hiddenText = reading.passage?.paragraphs?.[0]?.text ?? reading.passage?.text
  assert.ok(hiddenText && hiddenText.length > 20, 'fixture passage text to look for')
  // The editing preview leaves it out; a product is never silently incomplete.
  assert.ok(!(await check(owner, `/api/draft-papers/${draft}/pagination`, 200)).includes(hiddenText.slice(0, 40)))
  for (const route of ['pagination?product=student', 'print-html?product=student']) {
    const body = await check(owner, `/api/draft-papers/${draft}/${route}`, 400)
    assert.match(body, /原卷已下线/, route)
    assert.ok(!body.includes(hiddenText.slice(0, 40)), `${route} leaves the offline group out`)
  }
  // Other writes to the draft go on: the offline item is skipped, not resolved.
  {
    const current = JSON.parse(await check(owner, `/api/draft-papers/${draft}`, 200))
    const present = new Set((current.draftPaper ?? current).items.map(item => item.groupId))
    const extra = publicPaper.groupIds.find(id => !present.has(id))
    assert.ok(extra, 'a public group not yet in the draft')
    const withExtra = JSON.parse(await check(owner, '/api/draft-papers/current/items', 201, { body: { groupId: extra } })).draftPaper
    assert.ok(withExtra.items.some(item => item.groupId === groupId && item.groupWithdrawn), 'the offline item stays')
    await check(owner, `/api/draft-papers/${draft}/items/${withExtra.items.find(item => item.groupId === extra).id}`, 200,
      { method: 'DELETE' })
  }
  users.prepare("UPDATE draft_papers SET status = 'deleted', current_marker = 0 WHERE id = ?").run(draft)
  await verifySavedPdf(false, false)
  // The following legacy read checks model a public row and its matching snapshot.
  cpSync(path.join(staffRoot, 'versions/v1'), latest, { recursive: true })
  writeFileSync(path.join(latest, 'canonical-paper-publication-ref-v1.json'),
    JSON.stringify({ ...source, sourceAssetVersion: 1 }))
  setVisibility('public')
  await verifySavedPdf(true, false)
  const memberDraft = await verify(member, true)
  assert.deepEqual(JSON.parse(await check(member, staffOpen, 200, openCache)).draftSummary, { id: memberDraft, count: 1 })
  await check(bearer, `/api/agent/v1/papers/${paperId}`, 200)
  const archive = path.join(assets, paperId, 'versions/v2')
  mkdirSync(archive)
  writeFileSync(path.join(archive, 'archive.txt'), 'staff archive')
  db.prepare(`INSERT INTO canonical_paper_publications
    (paper_id, version_name, source_asset_version, publication_digest, visibility)
    VALUES (?, 'v2', 2, 'archive', 'staff')`).run(paperId)
  await check(member, `/paper-assets/${paperId}/latest/archive.txt`, 404)
  await check(member, `/paper-assets/${paperId}/versions/v2/archive.txt`, 404)
  await check(owner, `/paper-assets/${paperId}/versions/v2/archive.txt`, 200)
  db.prepare("UPDATE canonical_paper_publications SET visibility = 'withdrawn' WHERE paper_id = ? AND version_name = 'v2'").run(paperId)
  await check(owner, `/paper-assets/${paperId}/versions/v2/archive.txt`, 404)
  // Commit the first publication after the reader has observed an empty catalog.
  db.prepare('DELETE FROM canonical_paper_publications WHERE paper_id=?').run(paperId)
  const raceConnection = new DatabaseSync(bankPath, { readOnly: true })
  await withPublicationReader(null, () => ({
    prepare(sql) {
      const stmt = raceConnection.prepare(sql)
      if (!sql.startsWith('SELECT 1 FROM canonical_paper_publications')) return stmt
      return { get(id) {
        const row = stmt.get(id)
        assert.equal(row, undefined)
        db.prepare(`INSERT INTO canonical_paper_publications
          (paper_id,version_name,source_asset_version,publication_digest,is_current,visibility)
          VALUES (?,'v1',1,?,1,'staff')`).run(id, source.publicationDigest)
        return row
      } }
    },
    close() { raceConnection.close() },
  }), {}, () => {
    assert.equal(readCurrentListeningMaterialProjection({ db, paperAssetsDir: assets, paperId }), null)
  })
  assert.equal(db.prepare('SELECT visibility FROM canonical_paper_publications WHERE paper_id=?').get(paperId).visibility, 'staff')

  for (const id of ['paper-960d0f8d', 'paper-mock-gd-2026-m1', 'paper-mock-sz-2026-m1']) {
    const latest = path.join(assets, id, 'latest')
    cpSync(path.join(root, 'app/public/paper-assets', id, 'latest'), latest, { recursive: true })
    // Registration rows built from the marker files in the repository.
    const readLatest = name => JSON.parse(readFileSync(path.join(latest, name), 'utf8'))
    const refName = 'canonical-paper-publication-ref-v1.json'
    const pub = existsSync(path.join(latest, refName)) ? readLatest(refName) : null
    const assetVersion = readLatest('paper-asset.json').paper.assetVersion
    const versionName = `v${assetVersion}`
    db.prepare('INSERT INTO paper_asset_versions(id,paper_id,asset_version,version_name,version_dir,source_file_sha256) VALUES(?,?,?,?,?,?)')
      .run(`${id}-${versionName}`, id, assetVersion, versionName, path.join(assets, id, 'versions', versionName), readLatest('import-meta.json').sourceFileSha256)
    if (pub) db.prepare('INSERT INTO canonical_paper_publications(paper_id,version_name,source_asset_version,publication_digest,is_current) VALUES(?,?,?,?,1)')
      .run(id, pub.versionName, pub.sourceAssetVersion, pub.publicationDigest)
    reconcileOwnership()
    const route = `/paper-assets/${id}/latest/paper-asset.json`
    const current = JSON.parse(await check(member, route, 200))
    assert.equal(current.paper.paperId, id)
    assert.equal(current.paper.assetVersion, assetVersion)
    const group = Object.keys(current.content.groups)[0]
    assert.equal(JSON.parse(await check(member, `/api/question-groups/${group}`, 200)).questionGroup.paperId, id)
    const marker = path.join(latest, pub ? refName : 'import-meta.json')
    const originalMarker = readFileSync(marker)
    writeFileSync(marker, '{}')
    await check(member, route, 404)
    writeFileSync(marker, originalMarker)

    const version = path.join(assets, id, 'versions', versionName)
    mkdirSync(version, { recursive: true })
    const snapshot = JSON.stringify(current)
    writeFileSync(path.join(version, 'paper-asset.json'), snapshot)
    mkdirSync(path.join(version, 'raw'))
    writeFileSync(path.join(version, 'raw/source.docx'), 'version-only source')
    assert.equal(await check(member, `/paper-assets/${id}/latest/raw/source.docx`, 200,
      { cacheControl: 'private, no-cache' }), 'version-only source')
    await check(member, `/paper-assets/${id}/latest/raw/absent.docx`, 404)
    current.content.groups[group].title = 'Latest editorial correction'
    const corrected = JSON.stringify(current)
    invalidateGroupOwnership(db)
    writeFileSync(path.join(latest, 'paper-asset.json'), corrected)
    const { filePath } = persistWritingAnalysisGroup({ paperAssetsDir: assets }, { paperId: id, groupId: group },
      { taskType: 'application', modelAnswer: 'Latest backfill' })
    const analysis = `analyses/writing-analysis-v1.json`
    assert.equal(filePath, path.join(latest, analysis))
    assert.equal(await check(member, `/paper-assets/${id}/latest/${analysis}`, 200), readFileSync(filePath, 'utf8'))
    reconcileOwnership()
    assert.equal(await check(member, route, 200, { cacheControl: 'private, no-cache' }), corrected)
    assert.equal(JSON.parse(await check(member, `/api/question-groups/${group}`, 200)).questionGroup.passage.title, current.content.groups[group].title)
    assert.equal(await check(member, `/paper-assets/${id}/versions/${versionName}/paper-asset.json`, 200,
      { cacheControl: 'private, max-age=31536000, immutable' }), snapshot)

    writeFileSync(marker, '{}')
    assert.equal(await check(member, route, 200), snapshot)
    await check(member, `/paper-assets/${id}/latest/${analysis}`, 404)
  }

  await stopApi()
  const lease = acquireReviewCompatibilityLeader()
  assert.ok(lease)
  try {
    db.exec('DROP TRIGGER paper_group_ownership_canonical_paper_publications_update')
    db.exec('ALTER TABLE canonical_paper_publications DROP COLUMN visibility')
    assert.ok(createPublicationReader(db, null).resolveReadablePublication(publicPaper.paperId))
    await startApi()
    assert.equal(db.prepare('SELECT visibility FROM canonical_paper_publications WHERE paper_id=? AND is_current=1').get(publicPaper.paperId).visibility, 'public')
    // Complete the explicit ownership migration for the old-column fixture.
    migrateGroupOwnershipFixture(db, assets)
    await check(member, `/api/paper-canonical/consumption?paperId=${publicPaper.paperId}`, 200)
  } finally { lease.release() }

  // The same registered revision is read through the real owner API. Keeping
  // both API processes serial avoids comparing a different local data scope.
  await stopApi()
  const reviewEnv = { QUESTION_BANK_IMPORT_OPS_DB: path.join(output, 'review.sqlite'),
    QUESTION_BANK_IMPORT_OPS_ROOT: path.join(output, 'files') }
  await startApi(reviewEnv)
  const previewOpen = JSON.parse(await check(owner, reviewOpen, 200, openCache))
  assert.equal(previewOpen.reviewRevision, reviewed.revision.id)
  assert.equal(previewOpen.publicationDigest, null)
  assert.equal(previewOpen.compatibility.result, 'equal')
  assert.equal(previewOpen.pdfInventory.status, 'ok')
  assert.deepEqual(previewOpen.groupCards, [])
  assert.deepEqual(previewOpen.figures, [])
  const wrongPaperReview = `${publicOpen}&reviewRevision=${reviewed.revision.id}`
  await check(owner, wrongPaperReview, 404, openCache)
  const reportOverview = JSON.parse(await measure('paper browse open with review summary', () => check(owner, staffOpen, 200, openCache)))
  assert.equal(reportOverview.productReview.detail.latest.id, reviewed.revision.id)
  assert.equal(reportOverview.productReview.detail.published.publicationDigest, source.publicationDigest)
  assert.equal(reportOverview.pdfInventory.status, 'ok')
  assert.deepEqual(JSON.parse(await check(owner, `/api/import-reviews/papers/${paperId}/product-review?publicationDigest=${source.publicationDigest}&sourceAssetVersion=1`, 200)), reportOverview.productReview.detail)

  await stopApi()
  setVisibility('public')
  await startApi({ USER_DATA_DB: path.join(directory, 'open-users.sqlite') })
  const publicBootstrap = JSON.parse(await check({}, staffOpen, 200, openCache))
  assert.deepEqual(publicBootstrap.actorScope, { authMode: 'open', userId: null, role: null, accountKind: null })
  assert.equal(publicBootstrap.draftSummary, null)
  assert.equal(Object.hasOwn(publicBootstrap, 'productReview'), false)
  await check({}, reviewOpen, 403, openCache)
  setVisibility('staff')
  await check({}, staffOpen, 404, openCache)

  await stopApi()
  const frozenReport = db.prepare(`SELECT publish_report_json FROM paper_import_runs
    WHERE paper_id = ? AND asset_version = 1 AND status = 'published'`).get(paperId)
  const report = JSON.parse(frozenReport.publish_report_json)
  const descriptor = report.fileStorage.files['products/manifest-v1.json']
  const bytes = readFileSync(path.join(output, 'blobs/eqb-blobs/v1/sha256', descriptor.sha256.slice(7)))
  let hold = false
  let requestArrived
  let transportClosed
  const snapshotsAtBlob = []
  const remote = createServer((request, response) => {
    if (!request.url.split('?')[0].endsWith(descriptor.sha256.slice(7))) {
      response.writeHead(404).end()
      return
    }
    if (existsSync(metricMarker)) {
      const events = readFileSync(metricFile, 'utf8').trim().split('\n').map(line => JSON.parse(line))
      snapshotsAtBlob.push(events.filter(event => ['open', 'close'].includes(event.action)))
    }
    response.once('close', () => transportClosed?.(response.writableEnded))
    response.writeHead(200, { 'content-length': bytes.length })
    if (hold) response.write(bytes.subarray(0, 4))
    else response.end(bytes)
    requestArrived?.()
  })
  try {
    await new Promise(resolve => remote.listen(0, '127.0.0.1', resolve))
    const host = `127.0.0.1:${remote.address().port}`
    report.fileStorage.store = `r2:${host}/fixture`
    db.prepare(`UPDATE paper_import_runs SET publish_report_json = ?
      WHERE paper_id = ? AND asset_version = 1 AND status = 'published'`).run(JSON.stringify(report), paperId)
    await startApi({ ...reviewEnv, QUESTION_BANK_FILE_STORE: 'r2', QUESTION_BANK_R2_BUCKET: 'fixture',
      QUESTION_BANK_R2_ENDPOINT: `http://${host}`, QUESTION_BANK_R2_ACCESS_KEY_ID: 'fixture', QUESTION_BANK_R2_SECRET_ACCESS_KEY: 'fixture' })
    const remoteOpen = JSON.parse(await measure('paper browse open before remote manifest', () => check(owner, staffOpen, 200, openCache)))
    assert.equal(remoteOpen.pdfInventory.status, 'ok', JSON.stringify(remoteOpen.pdfInventory))
    // The auth gate reads the session and scope in one user connection (d6f0f012f); the bank is closed before the blob read.
    assert.deepEqual(snapshotsAtBlob[0].map(({ database, action }) => `${database}:${action}`), [
      'user:open', 'user:close', 'user:open', 'user:close',
      'bank:open', 'bank:close', 'review:open', 'review:close',
    ])
    console.log('PASS paper browse snapshots closed before remote blob I/O', JSON.stringify(snapshotsAtBlob[0]))

    hold = true
    let closed = new Promise(resolve => { transportClosed = resolve })
    const timeout = JSON.parse(await check(owner, staffOpen, 200, openCache))
    assert.equal(timeout.pdfInventory.code, 'PAPER_BROWSE_PDF_INVENTORY_TIMEOUT')
    assert.equal(timeout.pdfInventory.retryable, true)
    assert.equal(await closed, false, 'deadline closes the incomplete remote body')
    const controller = new AbortController()
    const arrived = new Promise(resolve => { requestArrived = resolve })
    closed = new Promise(resolve => { transportClosed = resolve })
    const disconnected = fetch(`http://127.0.0.1:${port}${staffOpen}`, { headers: owner, signal: controller.signal })
    await arrived
    controller.abort()
    await assert.rejects(disconnected, { name: 'AbortError' })
    assert.equal(await closed, false, 'real client socket disconnect closes the incomplete remote body')
    hold = false
    assert.equal(JSON.parse(await check(owner, staffOpen, 200, openCache)).pdfInventory.status, 'ok')
    console.log('PASS paper browse product stock timeout and real client socket disconnect cancel remote body; normal GET succeeds')
  } finally {
    if (child.exitCode === null && child.signalCode === null) await stopApi()
    remote.closeAllConnections()
    await new Promise(resolve => remote.close(resolve))
  }
  console.log('PASS paper browse open role, publication/revision, draft, media and inventory contracts')
  console.log('PASS migration under compatibility lock, legacy and pending assets, point query plans and dictionary examples')
  console.log('PASS publication read gate across discovery, search, canonical, drafts, products, token catalog and audio')
  console.log('PASS saved PDF binds cold and cached renders, rejects in-flight demotion without writing, and retains public and legacy access')
} finally {
  if (child && child.exitCode === null && child.signalCode === null) {
    const exited = once(child, 'exit')
    child.kill()
    await exited
  }
  provider.close()
  users.close()
  db.close()
  rmSync(directory, { recursive: true, force: true })
}
