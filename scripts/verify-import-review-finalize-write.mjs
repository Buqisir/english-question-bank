// BUB-712: the finalize child process writes the review database itself. The rows are the ones the server wrote before,
// a child stopped at any point leaves all of them or none, and this server's own writes wait for it instead of failing.
import assert from 'node:assert/strict'
import './lib/reviewTestLockRoot.mjs'
import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { createImportReviewStore, reviewBundleDigest } from '../server/import-review/importReviewStore.mjs'
import { whenReviewWritable } from '../server/import-review/reviewWriteGate.mjs'
import { captureLogLines } from '../server/observability.mjs'
import { reviewBuildIdentityProvider } from '../server/import-review/reviewBuildIdentity.mjs'
import { freezeReviewFixture, reviewFixtureManifest } from './lib/reviewPublicationFixture.mjs'

process.env.EQB_REVIEW_WRITE_GATE_STRICT = '1' // a write that does not wait its turn fails this check
process.env.EQB_ANALYZED_PACKAGE_FIXTURE_ONLY = '1'
const { makeReviewRoot } = await import('./verify-universal-nck1-publish.mjs')

const ROOT = path.join(import.meta.dirname, '..')
// Run by the check below: a server that exits while its finalize child writes.
if (process.argv[2] === '--exit-while-writing') {
  const [dir, revisionId] = process.argv.slice(3)
  const store = createImportReviewStore({ dbPath: path.join(dir, 'review.sqlite'), filesRoot: path.join(dir, 'files'),
    rendererBuildId: 'finalize-write-test', busyTimeoutMs: 0 })
  await store.ready()
  setInterval(() => { if (existsSync(process.env.EQB_FINALIZE_WRITE_REACHED)) process.exit(0) }, 5)
  await store.finalizeUploadedRevision(revisionId)
  process.exit(1)
}
const root = mkdtempSync(path.join(tmpdir(), 'eqb-finalize-write-'))
const reachedFile = path.join(root, 'reached')
process.env.EQB_FINALIZE_WRITE_REACHED = reachedFile
const hook = path.join(ROOT, 'test-fixtures/finalize-write/hook.mjs')
const events = []
const stopCapture = captureLogLines(line => events.push(JSON.parse(line)))
const eventsNamed = name => events.filter(event => event.ev === name)

const provider = reviewBuildIdentityProvider()
const open = (dir, extra = {}) => createImportReviewStore({ dbPath: path.join(dir, 'review.sqlite'), filesRoot: path.join(dir, 'files'),
  rendererBuildId: 'finalize-write-test', targetBuildIdentity: provider, busyTimeoutMs: 0, ...extra })
const copyOf = (from, name) => {
  const dir = path.join(root, name)
  mkdirSync(dir)
  const source = new DatabaseSync(path.join(from, 'review.sqlite'))
  try { source.exec(`VACUUM INTO '${path.join(dir, 'review.sqlite')}'`) } finally { source.close() }
  cpSync(path.join(from, 'files'), path.join(dir, 'files'), { recursive: true })
  return dir
}
function tables(dir, { times = true } = {}) {
  const db = new DatabaseSync(path.join(dir, 'review.sqlite'), { readOnly: true })
  try {
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok')
    return Object.fromEntries(db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all()
      .map(({ name }) => [name, db.prepare(`SELECT * FROM "${name}"`).all().map(row => JSON.stringify(
        Object.entries(row).map(([key, value]) => [key, !times && /_at$/.test(key) && value ? 'time' : value]))).sort()]))
  } finally { db.close() }
}
const withFault = async (fault, run) => {
  rmSync(reachedFile, { force: true })
  const options = process.env.NODE_OPTIONS
  process.env.NODE_OPTIONS = `${options ?? ''} --import=${hook}`
  process.env.EQB_FINALIZE_WRITE_FAULT = fault
  try { return await run() } finally {
    delete process.env.EQB_FINALIZE_WRITE_FAULT
    if (options === undefined) delete process.env.NODE_OPTIONS
    else process.env.NODE_OPTIONS = options
  }
}
const until = async (check, what) => {
  const stop = Date.now() + 90_000
  while (!check()) {
    assert(Date.now() < stop, `timed out waiting for ${what}`)
    await new Promise(resolve => setTimeout(resolve, 5))
  }
}
const upload = (store, directory, manifest) => {
  const { revision } = store.createRevision(manifest)
  for (const file of manifest.files) {
    const { destination } = store.fileForUpload(revision.id, file.path)
    mkdirSync(path.dirname(destination), { recursive: true })
    writeFileSync(destination, readFileSync(path.join(directory, file.path)))
    store.completeFileUpload(revision.id, file.path, file)
  }
  return revision
}
const thread = number => `T-0000000${number}-0000-4000-8000-000000000000`
const issue = revisionId => ({ revisionId, surface: 'pdf', pageNumber: 1, message: '定稿时写入的问题' })

try {
  // Two papers. The first already has a finished revision with an open issue that the new revision resolves, so its
  // finalize touches every table one can touch.
  const seed = path.join(root, 'seed')
  mkdirSync(seed)
  const store = open(seed)
  await provider.ready()
  const papers = ['one', 'two'].map(name => {
    const { reviewRoot } = makeReviewRoot(path.join(root, `source-${name}`), `paper-finalize-write-${name}`, undefined, { listening: true })
    return { directory: reviewRoot, manifest: reviewFixtureManifest(reviewRoot, freezeReviewFixture(reviewRoot)) }
  })
  const base = upload(store, papers[0].directory, papers[0].manifest)
  await store.finalizeUploadedRevision(base.id)
  store.createIssue(base.paperId, issue(base.id), 'owner')
  const issueId = store.paperDetail(base.paperId).issues[0].id
  const second = { ...papers[0].manifest, producerBuildId: 'finalize-write-second', expectedBaseRevisionId: base.id, resolvesIssueIds: [issueId] }
  second.bundleDigest = reviewBundleDigest(second)
  const draft = upload(store, papers[0].directory, second)
  const other = upload(store, papers[1].directory, papers[1].manifest)

  // The same database finalized by the child, and by the server (the switch file).
  const byWorker = copyOf(seed, 'by-worker'), byServer = copyOf(seed, 'by-server')
  events.length = 0
  const first = await open(byWorker).finalizeUploadedRevision(draft.id)
  assert.equal(first.state, 'awaiting_review')
  assert.deepEqual(eventsNamed('review-finalize-write').map(event => event.by), ['worker'])
  const lockMs = eventsNamed('review-finalize-write')[0].lockMs
  writeFileSync(path.join(byServer, 'finalize-write-on-server'), '')
  events.length = 0
  await open(byServer).finalizeUploadedRevision(draft.id)
  const [serverWrite] = eventsNamed('review-finalize-write')
  assert.deepEqual([serverWrite.by, serverWrite.reason], ['server', 'switched-off'])
  const written = tables(byWorker, { times: false })
  assert.deepEqual(written, tables(byServer, { times: false }))
  assert.notDeepEqual(written, tables(seed, { times: false }))
  for (const table of ['import_review_product_previews', 'review_subject', 'review_compatibility']) {
    assert.equal(written[table].length, 2, `${table}: a row for each finished revision`)
  }
  assert(written.import_review_issues[0].includes('fixed_pending_review'))
  console.log(`PASS the child writes the same rows as the server, table by table (child held the lock ${lockMs} ms, server ${serverWrite.totalMs} ms)`)

  for (const fault of ['mid-write', 'before-commit']) {
    const dir = copyOf(seed, fault)
    const before = tables(dir)
    const faulty = open(dir)
    await assert.rejects(withFault(fault, () => faulty.finalizeUploadedRevision(draft.id)), { code: 'IMPORT_REVIEW_FINALIZE_WORKER_EXIT' })
    assert(existsSync(reachedFile), `${fault}: the child got there`)
    assert.deepEqual(tables(dir), before, `${fault}: nothing was written`)
    assert.equal((await faulty.finalizeUploadedRevision(draft.id)).state, 'awaiting_review', `${fault}: the retry finalizes it`)
    assert.deepEqual(tables(dir, { times: false }), written)
  }
  {
    const dir = copyOf(seed, 'after-commit')
    const finished = await withFault('after-commit', () => open(dir).finalizeUploadedRevision(draft.id))
    assert(existsSync(reachedFile))
    assert.equal(finished.state, 'awaiting_review', 'a child killed after its COMMIT has finalized the revision')
    assert.deepEqual(tables(dir, { times: false }), written)
  }
  console.log('PASS a child killed in its transaction leaves nothing and can be retried; killed after COMMIT it counts as done')

  {
    const dir = copyOf(seed, 'writes-meanwhile')
    const busy = open(dir)
    events.length = 0
    let longest = 0, last = performance.now()
    const ticks = setInterval(() => { const now = performance.now(); longest = Math.max(longest, now - last); last = now }, 5)
    // Two papers finalize at once; the server writes while each child holds the lock for 1.2 s.
    let second
    const both = withFault('hold-1200', () => Promise.all([busy.finalizeUploadedRevision(draft.id),
      new Promise((resolve, reject) => { second = () => busy.finalizeUploadedRevision(other.id).then(resolve, reject) })]))
    await until(() => existsSync(reachedFile), 'the first child to hold the lock')
    second()
    longest = 0; last = performance.now()
    assert.throws(() => busy.linkDiscussionThread(base.paperId, { threadId: thread(9), expectedThreadId: null }), /without whenReviewWritable/, 'a write that does not wait is caught')
    const order = []
    const writes = [1, 2].map(number => whenReviewWritable(() => {
      order.push(number)
      busy.linkDiscussionThread(base.paperId, { threadId: thread(number), expectedThreadId: number === 1 ? null : thread(1) })
    }))
    const issued = busy.createIssueAsync(base.paperId, issue(draft.id), 'owner').catch(error => error)
    assert.deepEqual(order, [])
    await Promise.all(writes)
    clearInterval(ticks)
    assert.deepEqual(order, [1, 2], 'the waiting writes run in the order they came')
    assert(!(await issued instanceof Error), `a queued issue is written: ${(await issued)?.message}`)
    assert(longest < 500, `waiting does not hold the server's thread (${Math.round(longest)} ms)`)
    // The queued issue is on the first one, and may be written before its finalize answers.
    assert((await both).every(revision => revision.finalizedAt))
    assert.equal(busy.getRevision(draft.id).state, 'changes_requested')
    assert.equal(busy.getRevision(other.id).state, 'awaiting_review')
    assert.deepEqual(eventsNamed('review-finalize-write').map(event => event.by), ['worker', 'worker'])
    assert(eventsNamed('review-write-queued').length > 0, 'a wait over a second is logged')
    assert.equal(eventsNamed('review-write-busy').length, 0)
    console.log('PASS writes of this server wait for the child without holding its thread, and two papers finalize one after the other')
  }

  {
    // A publication, or the daily prune, is another process: its lock is met in SQLite.
    const dir = copyOf(seed, 'other-process')
    const locked = open(dir)
    const publication = new DatabaseSync(path.join(dir, 'review.sqlite'))
    try {
      const before = tables(dir)
      publication.exec('BEGIN IMMEDIATE')
      const started = performance.now()
      await assert.rejects(locked.finalizeUploadedRevision(draft.id), error => /BUSY/.test(error.code) && error.retryable)
      publication.exec('ROLLBACK')
      assert(performance.now() - started > 10_000)
      assert.deepEqual(tables(dir), before)
      publication.exec('BEGIN IMMEDIATE')
      const release = setTimeout(() => publication.exec('COMMIT'), 20_000)
      let queued = false
      events.length = 0
      const finalize = locked.finalizeUploadedRevision(draft.id)
      // Released a second after the child asked for the lock.
      const probe = setInterval(() => {
        let open = false
        whenReviewWritable(() => { open = true })
        setImmediate(() => { if (!open && !queued) { queued = true; setTimeout(() => { clearTimeout(release); publication.exec('COMMIT') }, 1000) } })
      }, 20)
      assert.equal((await finalize).state, 'awaiting_review')
      clearInterval(probe)
      assert(queued)
      assert(eventsNamed('review-finalize-write')[0].waitMs >= 500, 'the child waited for the other process')
    } finally { publication.close() }
    console.log('PASS the child waits for another process that writes, and answers busy, with nothing written, when that takes too long')
  }

  {
    const dir = copyOf(seed, 'hangs')
    const before = tables(dir)
    const hung = open(dir)
    const failed = withFault('hold-60000', () => assert.rejects(hung.finalizeUploadedRevision(draft.id), { code: 'IMPORT_REVIEW_FINALIZE_TIMEOUT' }))
    await until(() => existsSync(reachedFile), 'the child to hang')
    const started = performance.now()
    await whenReviewWritable(() => assert.deepEqual(tables(dir), before))
    assert(performance.now() - started < 20_000, 'a hung child is stopped at the write limit')
    await failed
    hung.linkDiscussionThread(base.paperId, { threadId: thread(3), expectedThreadId: null })
    console.log('PASS a child that hangs while writing is killed at its limit, and the waiting writes go on')
  }

  {
    const dir = copyOf(seed, 'memory')
    const before = tables(dir)
    const large = open(dir)
    await withFault('grow', () => assert.rejects(large.finalizeUploadedRevision(draft.id), { code: 'IMPORT_REVIEW_FINALIZE_MEMORY_LIMIT' }))
    assert(existsSync(reachedFile))
    await whenReviewWritable(() => assert.deepEqual(tables(dir), before))

    const exits = copyOf(seed, 'server-exits')
    const untouched = tables(exits)
    const { status, stderr } = await withFault('hold-60000', async () => spawnSync(process.execPath,
      [import.meta.filename, '--exit-while-writing', exits, draft.id], { encoding: 'utf8', timeout: 120_000 }))
    assert.equal(status, 0, stderr)
    const child = Number(readFileSync(reachedFile, 'utf8'))
    await until(() => { try { process.kill(child, 0); return /^State:\s+Z/m.test(readFileSync(`/proc/${child}/status`, 'utf8')) } catch { return true } },
      'the child to end with its server')
    assert.deepEqual(tables(exits), untouched)
    assert.equal((await open(exits).finalizeUploadedRevision(draft.id)).state, 'awaiting_review')
    console.log('PASS over its memory limit, or when its server exits, the writing child ends and leaves nothing')
  }

  // The strict gate above only sees the writes this check makes. In the server's code, every call of a store method that
  // writes goes through the gate, except in the publication processes, which have connections of their own.
  {
    const source = readFileSync(path.join(ROOT, 'server/import-review/importReviewStore.mjs'), 'utf8')
    const methods = new Set()
    let current = null
    for (const line of source.split('\n')) {
      current = /^ {2}(?:async )?function (\w+)/.exec(line)?.[1] ?? current
      if (/withDb\(true/.test(line) && !/whenReviewWritable/.test(line) && current) methods.add(current)
    }
    for (const name of ['voidUpload', 'completeFileUpload', 'releaseShippingGuard', 'markPromotionFailed']) assert(methods.has(name), name)
    // Synchronous twins that the server must not call either.
    for (const name of ['createRevision', 'finalizeRevision', 'approveRevision', 'createIssue', 'updateIssue', 'addIssueMessage', 'confirmOcrRevision',
      'registerPublicationRequest', 'grantPublicationRequest', 'acquireShippingGuard']) methods.add(name)
    for (const name of ['reserve', 'unknown', 'finish', 'rejectUnbegun']) methods.add(`operations.${name}`)
    // Inside the store itself, the one synchronous finalize the server can still reach.
    assert.match(source, /await whenReviewWritable\(\(\) => finalizeRevisionMeasured\(/)
    const OWN_PROCESS = ['server/import-review/singlePaperPromotion.mjs', 'server/import-review/promotionSupervisor.mjs',
      'server/import-review/promotionWorker.mjs', 'server/import-review/importReviewStore.mjs']
    const ungated = []
    for (const directory of ['server/import-review', 'server/import-ops', 'server/source-intake', 'server']) {
      for (const entry of readdirSync(path.join(ROOT, directory))) {
        const file = `${directory}/${entry}`
        if (!entry.endsWith('.mjs') || entry.endsWith('.test.mjs') || OWN_PROCESS.includes(file)) continue
        const lines = readFileSync(path.join(ROOT, file), 'utf8').split('\n')
        lines.forEach((line, index) => {
          // Reserving takes the publication slot in the same turn, a few lines up.
          if (line.includes('operations.reserve(') && lines.slice(index - 8, index).some(before => before.includes('await whenReviewWritable(() => {'))) return
          for (const method of methods) {
            const call = method.includes('.') ? `${method}(` : `.${method}(`
            if ((line.includes(call) || line.includes(call.replace('(', '?.('))) && !line.includes('whenReviewWritable') && !line.includes('changes.')) {
              ungated.push(`${file}:${index + 1} ${line.trim()}`)
            }
          }
        })
      }
    }
    assert.deepEqual(ungated, [], 'wrap these in whenReviewWritable (server/import-review/reviewWriteGate.mjs)')
    console.log(`PASS every call of the ${methods.size} writing store methods in the server waits for the finalize child`)
  }
} finally {
  stopCapture()
  rmSync(root, { recursive: true, force: true })
}
