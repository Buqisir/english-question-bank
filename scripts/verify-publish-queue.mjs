#!/usr/bin/env node
// BUB-755 第 2 步：发布队列配真的发布服务。网站进程（这里是子进程）在三个最糟的时刻被强杀，
// 重启后都接着发；部署让路时不发，让路结束后自己接上。最后每份卷正好发了一次。
import './lib/reviewTestLockRoot.mjs'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { createImportReviewStore } from '../server/import-review/importReviewStore.mjs'
import { createPublishQueueStore, publishQueuePath } from '../server/import-review/publishQueueStore.mjs'

const self = fileURLToPath(import.meta.url)
if (process.argv[2] === '--server') await serve(process.argv[3])
else await verify()

/** 网站进程里和队列有关的那部分：真的发布服务、真的队列、同样每隔几秒对一次账。 */
async function serve(kill) {
  const { createPromotionWorkerService } = await import('../server/import-review/runPromotionWorker.mjs')
  const { rendererBuildId } = await import('../server/import-review/promotionBootstrap.mjs')
  const { captureLogLines } = await import('../server/observability.mjs')
  captureLogLines(line => { if (line.includes('"promotion-finished"')) appendFileSync(process.env.EQB_TEST_PUBLICATION_LOG, `${line}\n`) })
  void rendererBuildId.ready() // As api.mjs does at boot; publications started right away must wait for it.
  const { createServerPublishQueue } = await import('../server/import-review/publishQueueServer.mjs')
  const { createPublishQueue, PUBLISH_QUEUE } = await import('../server/import-review/publishQueue.mjs')
  const { deployYield } = await import('../server/deployYield.mjs')
  const importOpsPath = process.env.QUESTION_BANK_IMPORT_OPS_DB
  const store = createImportReviewStore({ dbPath: importOpsPath, filesRoot: process.env.QUESTION_BANK_IMPORT_OPS_ROOT,
    rendererBuildId: 'fixture-original-renderer', busyTimeoutMs: 0 })
  await store.ready()
  const real = createPromotionWorkerService({ getStore: () => store, afterPublish() {} })
  const die = () => process.kill(process.pid, 'SIGKILL')
  const service = { ...real, async promoteAgentSoft(...args) {
    if (kill === 'before') die()
    if (kill === 'during') {
      const watch = setInterval(() => {
        if (real.softPublicationRecord(args[0], args[1], { since: '' }).state === 'unknown') { clearInterval(watch); die() }
      }, 5)
    }
    const result = await real.promoteAgentSoft(...args)
    if (kill === 'after') die()
    return result
  } }
  // The production wiring opens and closes cleanly beside this review database.
  const wired = createServerPublishQueue({ importOpsPath, paperAssetsDir: process.env.QUESTION_BANK_PAPER_ASSET_ROOT,
    getStore: () => store, service, busy: () => 'verify-wiring-only', indexing: () => false })
  assert.ok(wired); wired.stop()
  const jobs = createPublishQueueStore({ dbPath: publishQueuePath(importOpsPath) })
  const queue = createPublishQueue({ store: jobs, service, revision: id => store.getRevision(id), windows: [],
    beginLongJob: kind => deployYield.begin(kind), yielding: () => Boolean(deployYield.current()),
    limits: { ...PUBLISH_QUEUE, gapMs: 0, retryMs: 200, pollMs: 100 } })
  setInterval(() => { void real.reconcile().catch(() => {}) }, 500)
  setInterval(() => { void queue.tick() }, 100)
  process.on('message', () => process.send({ longJobs: deployYield.list() }))
  process.send?.('ready')
}

async function verify() {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'eqb-publish-queue-')))
  const yieldFile = path.join(root, 'yield.json')
  const env = { ...process.env, QUESTION_BANK_DB: path.join(root, 'bank.sqlite'),
    QUESTION_BANK_IMPORT_OPS_DB: path.join(root, 'review.sqlite'), QUESTION_BANK_IMPORT_OPS_ROOT: path.join(root, 'files'),
    QUESTION_BANK_PAPER_ASSET_ROOT: path.join(root, 'assets'), QUESTION_BANK_BLOB_ROOT: path.join(root, 'blobs'),
    QUESTION_BANK_FILE_STORE: 'local', NODE_ENV: 'production', EQB_TEST_RENDERER_HASH_LOG: path.join(root, 'renderer-hash.log'),
    EQB_TEST_PUBLICATION_LOG: path.join(root, 'publications.log'),
    EQB_REVIEW_COMPATIBILITY_AUTORUN: '0', EQB_PROMOTION_MEMORY_GATE: 'off', EQB_DEPLOY_YIELD_FILE: yieldFile }
  // As on the server: no build id in the environment, so every process that wants one hashes the whole renderer tree.
  delete env.QUESTION_BANK_BUILD_ID; delete process.env.QUESTION_BANK_BUILD_ID
  Object.assign(process.env, env)
  const probe = new URL('../test-fixtures/promotion-worker/renderer-hash-probe.mjs', import.meta.url).pathname
  const serverEnv = { ...env, NODE_OPTIONS: `${process.env.NODE_OPTIONS || ''} --import=${probe}` }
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
    const papers = ['before', 'during', 'after', 'yield', 'locked'].map(name => {
      const fixture = makeReviewRoot(path.join(root, `source-${name}`), `paper-publish-queue-${name}`)
      return finalizeReviewFixture({ directory: fixture.reviewRoot, output: root, projection: freezeReviewFixture(fixture.reviewRoot), store, approve: false }).revision
    })
    mkdirSync(env.QUESTION_BANK_PAPER_ASSET_ROOT)
    const bank = new DatabaseSync(env.QUESTION_BANK_DB)
    bank.exec(readFileSync(new URL('../data/sql/schema.sql', import.meta.url), 'utf8'))
    migrateGroupOwnershipFixture(bank, env.QUESTION_BANK_PAPER_ASSET_ROOT)
    bank.close()

    const jobs = createPublishQueueStore({ dbPath: publishQueuePath(env.QUESTION_BANK_IMPORT_OPS_DB) })
    const submit = revision => jobs.add({ batch: 'verify', target: { kind: 'paper', id: revision.paperId },
      revisionId: revision.id, bundleDigest: revision.bundleDigest, actor: 'agent-cloud-import' })
    jobs.resume('verify')
    const run = kill => {
      child = spawn(process.execPath, [self, '--server', kill], { env: serverEnv, stdio: ['ignore', 'inherit', 'inherit', 'ipc'] })
      const exit = new Promise(resolve => child.once('exit', (code, signal) => resolve(signal ?? code)))
      return { exit, ready: new Promise((resolve, reject) => { child.once('message', resolve); child.once('exit', reject) }).catch(() => {}) }
    }
    const until = async (check, what) => {
      for (const end = Date.now() + 240_000; Date.now() < end; await new Promise(resolve => setTimeout(resolve, 100))) if (check()) return
      assert.fail(`等不到：${what} ${JSON.stringify(jobs.list())}`)
    }
    const jobFor = revision => jobs.list().find(job => job.revisionId === revision.id)

    for (const [index, moment] of ['before', 'during', 'after'].entries()) {
      submit(papers[index])
      assert.equal(await run(moment).exit, 'SIGKILL', moment)
      // Killed with the row still saying "running": nothing else may start until it is settled.
      assert.equal(jobFor(papers[index]).state, 'running', moment)
      const next = run('none')
      await until(() => jobFor(papers[index]).state === 'done', `${moment} 强杀后接着发完`)
      const job = jobFor(papers[index])
      assert.equal(job.attempts, moment === 'after' ? 1 : job.attempts)
      if (moment === 'before') assert.equal(job.attempts, 2)
      assert.equal(job.versionName, 'v1')
      child.kill('SIGKILL'); await next.exit
      console.log(`PASS 在「${{ before: '动手之前', during: '正在发', after: '发完还没记下' }[moment]}」被强杀，重启后接着发完（开了 ${job.attempts} 次）`)
    }

    // Three papers in a row had the process killed under them: the queue stops by itself, though all three got out.
    assert.deepEqual([jobs.state().paused, jobs.state().reason], [true, '连着 3 份卷，都是发到一半进程就没了'])
    jobs.resume('verify')
    console.log('PASS 连着 3 份发的时候进程都没了，队列自己停下，等人打开')

    // The review database is locked exactly while the log line is written: published stays published.
    {
      const { createPromotionWorkerService, publicationStageMs } = await import('../server/import-review/runPromotionWorker.mjs')
      let lock = null
      const real = createPromotionWorkerService({ getStore: () => store, afterPublish() {}, waitForMemory: async () => ({
        ok: true,
        get waitedMs() { // read for that log line, nowhere else
          lock = new DatabaseSync(env.QUESTION_BANK_IMPORT_OPS_DB)
          lock.exec('PRAGMA locking_mode=EXCLUSIVE; BEGIN EXCLUSIVE')
          return 0
        },
        release() { lock?.exec('ROLLBACK'); lock?.close() },
      }) })
      const { paperId, id, bundleDigest } = papers[4]
      const answer = await real.promoteAgentSoft(paperId, id, { intent: 'publish', bundleDigest, rendererBuildId: 'fixture-original-renderer' }, 'agent-cloud-import')
      assert.ok(lock, '写日志时库确实锁着')
      assert.equal(answer.status, 'published')
      assert.equal(publicationStageMs({ get() { throw new Error('database is locked') } }, 'any'), undefined)
      console.log('PASS 写日志时库被锁住，发成的照样回发成')
    }

    // The deploy comes while a paper waits for memory: refused before anything is reserved, nothing left registered.
    {
      const { createPromotionWorkerService } = await import('../server/import-review/runPromotionWorker.mjs')
      const { createDeployYield } = await import('../server/deployYield.mjs')
      const yields = createDeployYield({ file: yieldFile })
      let released = 0
      const real = createPromotionWorkerService({ getStore: () => store, afterPublish() {}, async waitForMemory() {
        writeFileSync(yieldFile, JSON.stringify({ id: 'deploy-0', requestedAt: Date.now(), expiresAt: Date.now() + 300_000 }))
        return { ok: true, waitedMs: 0, release() { released += 1 } }
      } })
      const { paperId, id, bundleDigest } = papers[3]
      await assert.rejects(real.promoteAgentSoft(paperId, id, { intent: 'publish', bundleDigest, rendererBuildId: 'fixture-original-renderer' },
        'agent-cloud-import', { onStart: () => yields.begin('publication') }), { code: 'SERVER_YIELDING' })
      assert.deepEqual([real.softPublicationRecord(paperId, id, { since: '' }), released, yields.list()], [{ state: 'none' }, 1, []])
      rmSync(yieldFile)

      // A refusal from before this start (an earlier try by hand) says nothing about this one.
      const at = new Date(Date.now() - 3_600_000).toISOString()
      const review = new DatabaseSync(env.QUESTION_BANK_IMPORT_OPS_DB)
      try {
        review.prepare(`INSERT INTO import_review_promotion_operations (id, paper_id, revision_id, mode, actor, expected_json, request_digest, state,
          launch_nonce_hash, host_slot_token, owner_boot_id, owner_pid, owner_start_id, release_identity, created_at, deadline_at, finished_at, outcome_json)
          VALUES ('old-refusal', ?, ?, 'owner_publish', 'agent-cloud-import', '{}', 'old', 'rejected', 'x', 'x', 'x', 1, 'x', 'x', ?, ?, ?, '{"reasonCode":"BROKEN"}')`)
          .run(paperId, id, at, at, at)
        assert.equal(real.softPublicationRecord(paperId, id, { since: at }).state, 'refused')
        assert.deepEqual(real.softPublicationRecord(paperId, id, { since: new Date().toISOString() }), { state: 'none' })
        review.exec("DELETE FROM import_review_promotion_operations WHERE id = 'old-refusal'")
      } finally { review.close() }
      console.log('PASS 等内存时来了部署就不开始；开始之前的旧失败不算这一次的')
    }

    // A deploy that yields: the queue holds, stays registered nowhere, and goes on by itself afterwards.
    const last = run('none')
    await last.ready
    writeFileSync(yieldFile, JSON.stringify({ id: 'deploy-1', requestedAt: Date.now(), expiresAt: Date.now() + 300_000 }))
    submit(papers[3])
    await new Promise(resolve => setTimeout(resolve, 3_000))
    assert.deepEqual([jobFor(papers[3]).state, jobFor(papers[3]).attempts], ['waiting', 0])
    assert.equal(store.latestPromotion(papers[3].paperId), null)
    rmSync(yieldFile)
    await until(() => jobFor(papers[3]).state === 'done', '让路结束后自己接着发')
    const answer = new Promise(resolve => child.once('message', resolve))
    child.send('long-jobs')
    assert.deepEqual((await answer).longJobs, [], '发完就不再拦着部署')
    child.kill('SIGKILL'); await last.exit
    console.log('PASS 部署让路时一份也不开始，让路结束后自己接着发')

    // Exactly once each, staff only.
    const after = new DatabaseSync(env.QUESTION_BANK_DB, { readOnly: true })
    const review = new DatabaseSync(env.QUESTION_BANK_IMPORT_OPS_DB, { readOnly: true })
    try {
      for (const { paperId } of papers) {
        assert.deepEqual(after.prepare('SELECT version_name, visibility, is_current FROM canonical_paper_publications WHERE paper_id=?').all(paperId)
          .map(row => ({ ...row })), [{ version_name: 'v1', visibility: 'staff', is_current: 1 }], paperId)
        assert.equal(review.prepare("SELECT COUNT(*) n FROM import_review_promotions WHERE paper_id=? AND state='published'").get(paperId).n, 1, paperId)
        assert.equal(existsSync(path.join(env.QUESTION_BANK_PAPER_ASSET_ROOT, paperId, 'versions/v2')), false)
      }
    } finally { after.close(); review.close() }
    assert.equal(jobs.state().failures, 0)
    jobs.close()
    console.log('PASS 五份卷各发一次：不漏、不重，都只给员工看')

    let withSteps = 0
    for (const line of readFileSync(env.EQB_TEST_PUBLICATION_LOG, 'utf8').trim().split('\n')) {
      const { status, stageMs, publishMs, writeSteps } = JSON.parse(line)
      assert.equal(status, 'published')
      const spent = Object.values(stageMs)
      assert.deepEqual([Object.keys(stageMs), spent.every(ms => ms >= 0)], [['start', 'check', 'write', 'close'], true], line)
      assert.ok(spent.reduce((sum, ms) => sum + ms) <= publishMs, line)
      // The steps inside those stages (BUB-767). A publication ending under a killed process may lack them, never misstate them.
      if (!writeSteps) continue
      withSteps += 1
      for (const name of ['prepare', 'version_files', 'bank_rows', 'commit', 'final_check', 'receipt', 'rest']) assert.ok(writeSteps[name]?.ms >= 0, `${name}：${line}`)
      const steps = Object.values(writeSteps).reduce((sum, step) => sum + step.ms, 0)
      assert.ok(steps <= publishMs && steps >= stageMs.write - 50, line)
    }
    assert.ok(withSteps > 0, '日志里要有「写」那一段的分步用时')
    console.log(`PASS 日志里写清每一份发布四段各用了多少毫秒，${withSteps} 份带分步用时`)

    const hashed = readFileSync(env.EQB_TEST_RENDERER_HASH_LOG, 'utf8').trim().split('\n')
    assert.ok(hashed.includes('worker'), `网站进程自己该算过：${hashed}`)
    assert.deepEqual(hashed.filter(name => name !== 'worker'), [], '网站主线程和发布进程不许自己算排版程序的版本号')
    console.log('PASS 排版程序的版本号只在网站进程的旁线程里算，发布进程用传下来的')
  } finally {
    child?.kill('SIGKILL')
    rmSync(root, { recursive: true, force: true })
  }
}
