#!/usr/bin/env node
// BUB-767（第 3 步乙块）：交一张改动单，服务器自己备好、定稿、发布。配真的审核库、真的定稿和发布，只有备卷程序是假的。
// 网站进程在三个最糟的时刻被强杀：正在备、装到一半、定稿完还没排上队；重启后从头再来，每张单正好发一次，不留半成品。
import './lib/reviewTestLockRoot.mjs'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { createImportReviewStore } from '../server/import-review/importReviewStore.mjs'
import { CHANGE_SHEET_PROGRAMS, changeSheetsRoot, createChangeSheetBuilder, createChangeSheetFiles } from '../server/import-review/changeSheetBuilder.mjs'
import { createPublishQueueStore, publishQueuePath } from '../server/import-review/publishQueueStore.mjs'

const self = fileURLToPath(import.meta.url)
const PROGRAMS = { ...CHANGE_SHEET_PROGRAMS, prepare: fileURLToPath(new URL('../test-fixtures/change-sheet/prepare-one.mjs', import.meta.url)) }
if (process.argv[2] === '--server') await serve(process.argv[3])
else await verify()

/** 网站进程里和改动单有关的那部分：真的审核库、发布服务、队列和接口。 */
async function serve(kill) {
  const { createPromotionWorkerService } = await import('../server/import-review/runPromotionWorker.mjs')
  const { rendererBuildId } = await import('../server/import-review/promotionBootstrap.mjs')
  void rendererBuildId.ready()
  const { createPublishQueue, PUBLISH_QUEUE } = await import('../server/import-review/publishQueue.mjs')
  const { createPublishQueueRoutes } = await import('../server/import-review/publishQueueRoutes.mjs')
  const { configuredBlobStore } = await import('../server/paper-import/blobStore.mjs')
  const { getCurrentCanonicalPublication } = await import('../server/paper-import/publisher.mjs')
  const { deployYield } = await import('../server/deployYield.mjs')
  const importOpsPath = process.env.QUESTION_BANK_IMPORT_OPS_DB, filesRoot = process.env.QUESTION_BANK_IMPORT_OPS_ROOT
  const real = createImportReviewStore({ dbPath: importOpsPath, filesRoot, rendererBuildId: 'fixture-original-renderer', busyTimeoutMs: 0 })
  await real.ready()
  const die = () => process.kill(process.pid, 'SIGKILL')
  let installed = 0
  const store = { ...real,
    completeFileUpload(...args) {
      const status = real.completeFileUpload(...args)
      if (kill === 'installing' && ++installed === 2) die()
      return status
    },
    async finalizeUploadedRevision(...args) {
      const revision = await real.finalizeUploadedRevision(...args)
      if (kill === 'finalized') die()
      return revision
    } }
  const service = createPromotionWorkerService({ getStore: () => real, afterPublish() {} })
  const jobs = createPublishQueueStore({ dbPath: publishQueuePath(importOpsPath) })
  const files = createChangeSheetFiles(changeSheetsRoot(importOpsPath))
  const on = () => existsSync(process.env.EQB_TEST_SHEETS_ON)
  const currentPublication = paperId => {
    const db = new DatabaseSync(process.env.QUESTION_BANK_DB, { readOnly: true, timeout: 5_000 })
    try { return getCurrentCanonicalPublication(db, paperId) } finally { db.close() }
  }
  const builder = createChangeSheetBuilder({ getStore: () => store, getBlobStore: configuredBlobStore, currentPublication, filesRoot, files, programs: PROGRAMS })
  builder.sweep(jobs.sheets.open())
  const queue = createPublishQueue({ store: jobs, service, sheets: { on, builder }, revision: id => real.getRevision(id), windows: [],
    beginLongJob: kind => deployYield.begin(kind), yielding: () => Boolean(deployYield.current()),
    limits: { ...PUBLISH_QUEUE, gapMs: 0, retryMs: 200, pollMs: 100 } })
  setInterval(() => { void service.reconcile().catch(() => {}) }, 500)
  setInterval(() => { void queue.tick() }, 100)
  if (kill === 'building') setInterval(() => { if (existsSync(process.env.EQB_TEST_HANG_MARKER)) die() }, 20)
  const routes = createPublishQueueRoutes({ getStore: () => real, getQueue: () => queue, getQueueStore: () => jobs, getSheets: () => ({ on, files }) })
  const context = { session: { accountKind: 'import_agent', username: 'agent-cloud-import' },
    sendJson(response, status, body) { response.writeHead(status, { 'content-type': 'application/json' }); response.end(JSON.stringify(body)) },
    async readJsonBody(request) { let text = ''; for await (const chunk of request) text += chunk; return JSON.parse(text || '{}') } }
  createServer((request, response) => {
    const { pathname } = new URL(request.url, 'http://local')
    const route = routes.find(entry => entry.method === request.method && entry.pattern.test(pathname))
    void route.handle({ request, response, context, match: route.pattern.exec(pathname) })
  }).listen(0, '127.0.0.1', function listening() { process.send({ port: this.address().port }) })
}

async function verify() {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'eqb-change-sheets-')))
  // 线上的库是经过软链接打开的（每个版本的 data/ 指向共享目录），这里也这样。
  const linked = `${root}-linked`
  symlinkSync(root, linked)
  const marker = path.join(root, 'hang.pid'), switchFile = path.join(root, 'change-sheets-on')
  const env = { ...process.env, QUESTION_BANK_DB: path.join(root, 'bank.sqlite'),
    QUESTION_BANK_IMPORT_OPS_DB: path.join(linked, 'review.sqlite'), QUESTION_BANK_IMPORT_OPS_ROOT: path.join(root, 'files'),
    QUESTION_BANK_PAPER_ASSET_ROOT: path.join(root, 'assets'), QUESTION_BANK_BLOB_ROOT: path.join(root, 'blobs'),
    QUESTION_BANK_FILE_STORE: 'local', NODE_ENV: 'production', EQB_TEST_SHEETS_ON: switchFile, EQB_TEST_HANG_MARKER: marker,
    EQB_REVIEW_COMPATIBILITY_AUTORUN: '0', EQB_PROMOTION_MEMORY_GATE: 'off', EQB_DEPLOY_YIELD_FILE: path.join(root, 'yield.json') }
  Object.assign(process.env, env)
  let child = null
  try {
    process.env.EQB_ANALYZED_PACKAGE_FIXTURE_ONLY = '1'
    const { makeReviewRoot } = await import('./verify-universal-nck1-publish.mjs')
    const { freezeReviewFixture, finalizeReviewFixture } = await import('./lib/reviewPublicationFixture.mjs')
    const { migrateGroupOwnershipFixture } = await import('./lib/groupOwnershipFixture.mjs')
    delete process.env.EQB_ANALYZED_PACKAGE_FIXTURE_ONLY
    const store = createImportReviewStore({ dbPath: env.QUESTION_BANK_IMPORT_OPS_DB, filesRoot: env.QUESTION_BANK_IMPORT_OPS_ROOT,
      rendererBuildId: 'fixture-original-renderer', busyTimeoutMs: 0 })
    await store.ready()
    const papers = Object.fromEntries(['plain', 'building', 'installing', 'finalized'].map(name => {
      const fixture = makeReviewRoot(path.join(root, `source-${name}`), `paper-change-sheet-${name}`)
      return [name, finalizeReviewFixture({ directory: fixture.reviewRoot, output: root, projection: freezeReviewFixture(fixture.reviewRoot), store, approve: false }).revision]
    }))
    mkdirSync(env.QUESTION_BANK_PAPER_ASSET_ROOT)
    const bank = new DatabaseSync(env.QUESTION_BANK_DB)
    bank.exec(readFileSync(new URL('../data/sql/schema.sql', import.meta.url), 'utf8'))
    migrateGroupOwnershipFixture(bank, env.QUESTION_BANK_PAPER_ASSET_ROOT)
    bank.close()

    const jobs = createPublishQueueStore({ dbPath: publishQueuePath(env.QUESTION_BANK_IMPORT_OPS_DB) })
    for (const revision of Object.values(papers)) jobs.add({ batch: 'v1', target: { kind: 'paper', id: revision.paperId }, revisionId: revision.id, bundleDigest: revision.bundleDigest, actor: 'agent-cloud-import' })
    jobs.resume('verify')

    let port = null
    const run = async kill => {
      child = spawn(process.execPath, [self, '--server', kill], { env, stdio: ['ignore', 'inherit', 'inherit', 'ipc'] })
      const exit = new Promise(resolve => child.once('exit', (code, signal) => resolve(signal ?? code)))
      ;({ port } = await new Promise((resolve, reject) => { child.once('message', resolve); child.once('exit', reject) }))
      return { exit, async stop() { child.kill('SIGKILL'); await exit } }
    }
    const until = async (check, what) => {
      for (const end = Date.now() + 90_000; Date.now() < end; await new Promise(resolve => setTimeout(resolve, 100))) if (await check()) return
      assert.fail(`等不到：${what} ${JSON.stringify([jobs.state(), jobs.list(), jobs.sheets.list()])}`)
    }
    const call = async (method, target = '', body) => {
      const response = await fetch(`http://127.0.0.1:${port}/api/import-agent-reviews/publish-queue/change-sheets${target}`, { method, ...(body ? { body: JSON.stringify(body) } : {}) })
      return { status: response.status, body: await response.json() }
    }
    const sheetFor = (revision, ...findings) => Buffer.from(JSON.stringify({ schemaVersion: 'walk-findings-v1', paperId: revision.paperId, revisionId: revision.id,
      findings: findings.map((finding, index) => ({ key: `k${index}`, ruleId: 'fixture', route: 'repair', ...finding })) })).toString('base64')
    const submit = async (sheet, status = 200) => {
      const answer = await call('POST', '', { batch: 'verify', sheet })
      assert.equal(answer.status, status, `交单的回应：${JSON.stringify(answer.body)}`)
      return answer
    }
    const row = id => jobs.sheets.withJob(jobs.sheets.get(id))
    const published = (paperId, sql = '') => {
      const db = new DatabaseSync(env.QUESTION_BANK_DB, { readOnly: true, timeout: 5_000 })
      try { return db.prepare(`SELECT version_name, visibility, is_current FROM canonical_paper_publications WHERE paper_id = ? ${sql} ORDER BY source_asset_version`).all(paperId).map(entry => ({ ...entry })) } finally { db.close() }
    }
    const V1_V2 = [{ version_name: 'v1', visibility: 'staff', is_current: 0 }, { version_name: 'v2', visibility: 'staff', is_current: 1 }]
    const essay = revisionId => JSON.parse(readFileSync(path.join(env.QUESTION_BANK_IMPORT_OPS_ROOT, revisionId, 'materialization/nck1-source-materialization-v1.json')))
      .groups.find(({ slotId }) => slotId === 'writing.application').writingTask.officialModelAnswer
    const sheetsRoot = changeSheetsRoot(env.QUESTION_BANK_IMPORT_OPS_DB)

    // Off by default: nothing is taken, nothing is built.
    let server = await run('none')
    await until(() => Object.values(papers).every(({ paperId }) => published(paperId).length === 1) && jobs.list().every(({ state }) => state === 'done'), '四份卷先各发一版')
    const plain = sheetFor(papers.plain, { suggestion: 'A sentence from the sheet.' }, { suggestion: 'Never applied.', detail: { fake: 'returned' } })
    assert.deepEqual([(await submit(plain, 503)).status, jobs.sheets.list(), existsSync(sheetsRoot)], [503, [], false])
    console.log('PASS 开关没开时不收改动单')

    // One sheet, one new version; the same sheet again, before and after, is the same one.
    writeFileSync(switchFile, '')
    // At this very moment another paper's publication is being written down: the sheet waits for it instead of coming back.
    const writing = new DatabaseSync(env.QUESTION_BANK_IMPORT_OPS_DB, { timeout: 5_000 })
    writing.exec('BEGIN EXCLUSIVE')
    const written = new Promise(resolve => setTimeout(() => { writing.exec('COMMIT'); writing.close(); resolve() }, 400))
    const [first] = await Promise.all([submit(plain), written])
    assert.deepEqual([first.status, first.body.status], [200, 'queued'])
    const id = first.body.changeSheet.id
    assert.deepEqual([(await submit(plain)).body.status, (await submit(plain)).body.changeSheet.id], ['already_there', id])
    await until(() => row(id).job?.state === 'done', '改动单备好并发成')
    const done = row(id)
    assert.deepEqual([done.state, done.applied, done.returned, done.baseRevisionId, done.job.versionName], ['ready', ['k0'], [{ key: 'k1', reason: '假的：这一条套不上' }], papers.plain.id, 'v2'])
    assert.ok(done.peakMb > 50 && done.buildMs > 0, JSON.stringify(done))
    assert.deepEqual((await submit(plain)).body, { ...(await submit(plain)).body, status: 'already_there' })
    assert.deepEqual(published(papers.plain.paperId), V1_V2)
    assert.equal(essay(done.revisionId), `${essay(papers.plain.id)} A sentence from the sheet.`)
    await until(() => readdirSync(sheetsRoot).length === 0, '盘上的单子清掉')
    console.log('PASS 交一张单，服务器自己备好发成 v2；同一张单交了五次只做一遍')

    // A sheet the paper cannot take: said why, the paper untouched.
    const refused = await submit(sheetFor(store.getRevision(done.revisionId), { suggestion: 'x', detail: { fake: 'sheet-returned' } }))
    await until(() => row(refused.body.changeSheet.id).state === 'returned', '整张退回')
    assert.deepEqual([row(refused.body.changeSheet.id).reasonCode, published(papers.plain.paperId), jobs.state().failures], ['BASE_CHANGED', V1_V2, 0])
    // The program itself fails: tried once more from scratch, then given up.
    const broken = await submit(sheetFor(store.getRevision(done.revisionId), { suggestion: 'y', detail: { fake: 'die' } }))
    await until(() => row(broken.body.changeSheet.id).state === 'failed', '备卷程序两次都没了')
    assert.deepEqual([row(broken.body.changeSheet.id).attempts, jobs.state().failures, published(papers.plain.paperId)], [2, 1, V1_V2])
    await until(() => readdirSync(sheetsRoot).length === 0, '盘上的单子清掉')
    jobs.resume('verify')
    // Taken off the site since: its last publication still says published, and a sheet does not bring it back.
    const db = new DatabaseSync(env.QUESTION_BANK_DB, { timeout: 5_000 })
    db.prepare("UPDATE canonical_paper_publications SET visibility = 'withdrawn' WHERE paper_id = ? AND is_current = 1").run(papers.plain.paperId)
    db.close()
    const gone = await submit(sheetFor(store.getRevision(done.revisionId), { suggestion: 'z' }))
    await until(() => row(gone.body.changeSheet.id).state === 'returned', '撤下的卷退回')
    assert.deepEqual([row(gone.body.changeSheet.id).reasonCode, published(papers.plain.paperId).map(({ visibility }) => visibility)], ['CHANGE_SHEET_WITHDRAWN', ['staff', 'withdrawn']])
    await server.stop()
    console.log('PASS 套不上的整张退回并说明原因；备卷程序自己坏了只多试一次；撤下的卷不会又上线；线上的卷都没动')

    // The site process is killed at the worst moments. The sheet starts over and goes out exactly once.
    for (const [moment, name] of [['building', '正在备'], ['installing', '装到一半'], ['finalized', '定稿完还没排上队']]) {
      server = await run(moment)
      const sheet = sheetFor(papers[moment], { suggestion: `Written while ${moment}.`, ...(moment === 'building' ? { detail: { fake: 'hang-once', marker } } : {}) })
      const { body } = await submit(sheet)
      assert.equal(await server.exit, 'SIGKILL', moment)
      assert.equal(row(body.changeSheet.id).state, 'building', moment)
      assert.equal(published(papers[moment].paperId).length, 1, moment)
      if (moment === 'building') {
        const pid = Number(readFileSync(marker, 'utf8'))
        await until(() => { try { process.kill(pid, 0); return false } catch { return true } }, '备卷程序跟着停')
      }
      server = await run('none')
      await until(() => row(body.changeSheet.id).job?.state === 'done', `${name}被强杀后接着做完`)
      await server.stop()
      const { revisionId, attempts, interrupted } = row(body.changeSheet.id)
      assert.deepEqual([attempts, interrupted, published(papers[moment].paperId)], [2, 1, V1_V2])
      assert.equal(essay(revisionId), `${essay(papers[moment].id)} Written while ${moment}.`)
      const review = new DatabaseSync(env.QUESTION_BANK_IMPORT_OPS_DB, { readOnly: true })
      try {
        assert.equal(review.prepare("SELECT COUNT(*) n FROM import_review_revisions WHERE paper_id = ? AND state = 'uploading' AND void_receipt_json IS NULL").get(papers[moment].paperId).n, 0, '没有半成品')
        assert.equal(review.prepare("SELECT COUNT(*) n FROM import_review_promotions WHERE paper_id = ? AND state = 'published'").get(papers[moment].paperId).n, 2)
      } finally { review.close() }
      await until(() => readdirSync(sheetsRoot).length === 0, '盘上的单子清掉')
      console.log(`PASS 在「${name}」被强杀，重启后从头再来，正好发一次`)
    }
  } finally {
    child?.kill('SIGKILL')
    rmSync(linked, { force: true })
    rmSync(root, { recursive: true, force: true })
  }
}
