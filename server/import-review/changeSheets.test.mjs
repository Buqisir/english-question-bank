// 改动单怎么排、怎么备、没成怎么办（BUB-767）。真的备卷、定稿和发布在 scripts/verify-change-sheet-queue.mjs。
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { sha256 } from '../../shared/paper-canonical/stable.mjs'
import { createChangeSheetBuilder, createChangeSheetFiles } from './changeSheetBuilder.mjs'
import { freezeReason } from '../../scripts/import-pipeline/lib-freeze-replan.mjs'
import { createPublishQueue } from './publishQueue.mjs'
import { createPublishQueueRoutes, onceFree, readSheetUpload } from './publishQueueRoutes.mjs'
import { createPublishQueueStore } from './publishQueueStore.mjs'
import { createServerPublishQueue } from './publishQueueServer.mjs'
import { changeSheetWorkerEnv, runChangeSheetWorker } from './runChangeSheetWorker.mjs'

const failure = code => Object.assign(new Error(code), { code })
const NOON = Date.parse('2026-12-29T18:00:00Z')
const REV = n => `rev-00000000-0000-4000-8000-${String(n).padStart(12, '0')}`

/** A real queue file; building and publishing are played by the test. */
function setup(t) {
  const dir = mkdtempSync(path.join(tmpdir(), 'change-sheets-'))
  const world = { dir, at: NOON, on: true, done: [], cleaned: [], notes: [], memory: null, build: null, publish: null }
  const now = () => world.at
  world.open = () => {
    world.store = createPublishQueueStore({ dbPath: path.join(dir, 'queue.sqlite'), now })
    world.queue = createPublishQueue({
      store: world.store, now, log() {}, notify: note => world.notes.push(note.title), windows: [], beginLongJob: () => () => {}, memory: () => world.memory,
      revision: id => ({ id, bundleDigest: `digest-${id}`, rendererBuildId: 'build' }),
      service: {
        async promoteAgentSoft(paperId, revisionId) { world.done.push(`publish ${paperId}`); world.published = revisionId },
        softPublicationRecord: (_paper, revisionId) => world.publish?.(revisionId) ?? { state: 'published', operationId: 'op', versionName: 'v2' },
      },
      sheets: { on: () => world.on, builder: {
        async build(sheet, context) {
          assert.equal(world.store.sheets.building()?.id, sheet.id, 'marked before anything starts')
          world.done.push(`build ${sheet.paperId}`)
          return world.build?.(sheet, context) ?? { buildMs: 1, outcome: 'ready', revisionId: `new-${sheet.paperId}`, bundleDigest: `digest-new-${sheet.paperId}` }
        },
        clean: sheet => world.cleaned.push(sheet.paperId),
      } },
    })
  }
  world.sheet = (paperId, digest = `d-${paperId}`) => world.store.sheets.add({ sheetDigest: digest, batch: 'b', paperId, askedRevisionId: 'asked', actor: 'importer' })
  world.job = paperId => world.store.add({ batch: 'b', target: { kind: 'paper', id: paperId }, revisionId: `rev-${paperId}`, bundleDigest: `digest-rev-${paperId}`, actor: 'importer' }).job
  world.see = ({ sheet }) => world.store.sheets.withJob(world.store.sheets.get(sheet.id))
  world.run = async (turns = 1) => { for (let i = 0; i < turns; i += 1) { await world.queue.tick(); world.at += 60_000 } }
  world.open()
  world.queue.resume('importer')
  t.after(() => { world.store.close(); rmSync(dir, { recursive: true, force: true }) })
  return world
}

test('sheets and papers go out in the order they came; a built sheet is published before the next is built', async t => {
  const world = setup(t)
  const first = world.sheet('a'); world.at += 1
  world.job('b'); world.at += 1
  world.sheet('c')
  await world.run(8)
  assert.deepEqual(world.done, ['build a', 'publish a', 'publish b', 'build c', 'publish c'])
  const { state, job } = world.see(first)
  assert.deepEqual([state, job.state, job.revisionId, world.cleaned], ['ready', 'done', 'new-a', ['a', 'c']])
})

test('one sheet is one row; it is taken up again only when nothing came of it', async t => {
  const world = setup(t)
  const first = world.sheet('a')
  assert.deepEqual([first.added, world.sheet('a').added, world.sheet('a').sheet.id === first.sheet.id], [true, false, true])
  await world.run(3)
  assert.equal(world.sheet('a').added, false, 'published: the same sheet again changes nothing')
  assert.equal(world.done.length, 2)
  for (const [paperId, build] of [['r', { outcome: 'returned', reasonCode: 'BASE_CHANGED', reason: '套不上' }], ['f', { outcome: 'fault', reasonCode: 'X', reason: 'x' }]]) {
    world.build = () => build
    const row = world.sheet(paperId)
    await world.run(3)
    assert.equal(world.see(row).state, paperId === 'r' ? 'returned' : 'failed')
    world.build = null
    assert.deepEqual([world.sheet(paperId).added, world.see(row).attempts, world.see(row).reason], [true, 0, null])
    await world.run(2)
    assert.equal(world.see(row).job.state, 'done')
  }
  // Built, but its publication was taken off the queue: the sheet may come again.
  const row = world.sheet('w')
  await world.run(1)
  assert.equal(world.store.cancel(world.see(row).jobId), true)
  assert.equal(world.sheet('w').added, true)
  assert.deepEqual([world.see(row).job, world.see(row).revisionId], [null, null], 'nothing of the cancelled one is shown as its own')
})

test('a paper with a version still on its way is not built yet; others are', async t => {
  const world = setup(t)
  world.publish = () => ({ state: 'unknown', operationId: 'op' })
  world.job('a'); world.at += 1
  world.sheet('a'); world.sheet('b')
  assert.equal(world.store.sheets.next().paperId, 'b')
  await world.run(3)
  assert.deepEqual(world.done, ['publish a'], 'nothing starts, not even a build, while a result is unclear')
})

test('switched off, paused or short of memory: nothing is built', async t => {
  const world = setup(t)
  const row = world.sheet('a')
  world.on = false; await world.run(2)
  assert.equal(world.queue.status().sheets.on, false)
  world.on = true; world.queue.pause('importer', 'x'); await world.run(2)
  world.queue.resume('importer'); world.memory = { tight: true, over: 0, pressure: 0 }; await world.run(2)
  assert.deepEqual([world.done, world.queue.status().waitingFor, world.see(row).attempts], [[], 'memory', 0])
  world.memory = null; await world.run(2)
  assert.deepEqual(world.done, ['build a', 'publish a'])
})

test('not started goes back without counting; its own fault is tried once more; two papers in a row stop the queue', async t => {
  const world = setup(t)
  const row = world.sheet('a')
  world.build = () => ({ outcome: 'later', reasonCode: 'SERVER_YIELDING', reason: '让路' })
  await world.run(5)
  assert.deepEqual([world.see(row).state, world.see(row).faults, world.store.state().failures], ['waiting', 0, 0])
  world.build = () => ({ outcome: 'fault', reasonCode: 'CHANGE_SHEET_BUILD_DIED', reason: '没了' })
  world.sheet('b')
  await world.run(6)
  assert.deepEqual([world.see(row).state, world.store.sheets.counts(), world.queue.status().paused], ['failed', { failed: 2 }, true])
  assert.match(world.queue.status().reason, /b 的改动单（CHANGE_SHEET_BUILD_DIED）/u)
  assert.deepEqual(world.notes, ['EQB 发卷队列停了'])
})

test('a sheet that cannot be applied is the sender\'s business, not a failure of the server', async t => {
  const world = setup(t)
  const row = world.sheet('a')
  world.build = () => ({ outcome: 'returned', reasonCode: 'NOTHING_APPLIED', reason: '一条都没套上', items: { applied: [], returned: [{ key: 'k', reason: '找不到' }] } })
  await world.run(3)
  assert.deepEqual([world.see(row).state, world.see(row).returned, world.see(row).attempts, world.store.state().failures], ['returned', [{ key: 'k', reason: '找不到' }], 1, 0])
})

test('killed while building: from scratch, twice; the third time it stops the queue', async t => {
  const world = setup(t)
  const row = world.sheet('a')
  for (const round of [1, 2, 3]) {
    assert.equal(world.store.sheets.start(row.sheet.id), true)
    world.store.close(); world.open()
    await world.run(1)
    assert.deepEqual([world.see(row).state, world.queue.status().paused], round < 3 ? ['waiting', false] : ['failed', true], `round ${round}`)
  }
  assert.deepEqual(world.done, [])
  assert.match(world.queue.status().reason, /每次备到一半进程就没了/u)
})

test('memory over the limit while building stops the queue, and the paper built stays queued', async t => {
  const world = setup(t)
  const row = world.sheet('a')
  world.memory = { tight: false, over: 0, pressure: 0 }
  world.build = () => { world.memory.over += 1 }
  await world.run(3)
  assert.deepEqual([world.queue.status().paused, world.see(row).job.state], [true, 'waiting'])
})

/** The builder on real folders, with a review store and a build process played by the test. */
function shop(t, more = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'change-sheet-builder-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const digest = sha256('sheet')
  const files = createChangeSheetFiles(path.join(dir, 'sheets'))
  files.save(digest, 'sheet', [])
  const revision = (id, extra = {}) => ({ id: REV(id), paperId: 'paper-a', reviewKind: 'candidate', state: 'awaiting_review', finalizedAt: 'x', bundleDigest: `b${id}`, rendererBuildId: 'r', manifest: { files: [] }, ...extra })
  const world = { dir, digest, files, seen: [], revisions: new Map([[REV(1), revision(1)]]), latest: REV(1), live: { revisionId: REV(1), visibility: 'staff' },
    voided: [], log: [], ran: null, runs: 0, revision, released: 0, ended: 0, result: {}, manifest: {}, unspoken: [] }
  mkdirSync(path.join(dir, 'files', REV(1)), { recursive: true })
  const store = {
    getRevision: id => world.revisions.get(id) ?? null,
    latestPromotion: () => ({ state: 'published', revisionId: REV(1), targetVisibility: 'staff' }),
    currentPublicationReceipts: ([current]) => new Map(current.revisionId ? [['paper-a', current]] : []),
    agentPaperStatusAsync: async paperId => ({ paperId, latestRevisionId: world.latest, revisions: [...world.revisions.values()] }),
    voidUpload(id) { world.voided.push(id); if (world.sealedHalf) throw Object.assign(new Error('x'), { code: 'IMPORT_REVIEW_UPLOAD_NOT_VOIDABLE' }) },
    async createRevisionUpload(manifest) { if (world.refuseRegister) throw world.refuseRegister; world.revisions.set(REV(2), revision(2, { bundleDigest: manifest.bundleDigest })); return { revision: { id: REV(2) }, missingFiles: [] } },
    async finalizeUploadedRevision(id) { world.latest = id; world.finalizing?.(); return world.revisions.get(id) },
    preparePromotionOperation(_paper, _mode, { revisionId }) { if (world.replaced || revisionId !== world.latest) throw Object.assign(new Error('x'), { code: 'IMPORT_REVIEW_PROMOTION_STALE' }) },
  }
  const builder = createChangeSheetBuilder({ getStore: () => store, currentPublication: () => world.live, filesRoot: path.join(dir, 'files'), files,
    begin: () => world.yielding ? null : () => { world.ended += 1 },
    waitForMemory: async options => { assert.equal(options.heavy, 'change-sheet'); world.log.push(`gate ${options.config.reserveMb}`); world.gate?.(options.config.reserveMb); return { release() { world.released += 1; world.log.push('release') } } },
    run: async (job, { ocrReceipt }) => {
      world.ran = job
      world.runs += 1
      world.log.push(`build ${job.pdf}`); world.preparing?.(job.pdf)
      world.receipt = world.askReceipt && ocrReceipt(world.askReceipt)
      assert.equal(existsSync(job.work), false, 'starts from an empty folder')
      if (world.dies) throw world.dies
      mkdirSync(path.join(job.work, 'out/ready/bundle'), { recursive: true })
      writeFileSync(path.join(job.work, 'out/ready/manifest.json'), JSON.stringify({ paperId: 'paper-a', expectedBaseRevisionId: REV(1), bundleDigest: 'b2', files: [], ...world.manifest }))
      return { result: { outcome: 'ready', paperId: 'paper-a', sheetSha256: digest, applied: ['k'], returned: [], notApart: '早年的格式', ready: { bundleDigest: 'b2' }, ...world.result }, unspoken: world.unspoken, peakMb: 9 }
    }, ...more })
  const rows = { step() {}, built: (_id, built) => world.seen.push(built), forgetBuilt: () => world.seen.push('forgot') }
  world.clean = () => builder.clean({ sheetDigest: digest })
  world.build = (sheet = {}, mayStart = () => null) => builder.build({ id: 's', sheetDigest: digest, paperId: 'paper-a', askedRevisionId: REV(1), actor: 'importer', ...sheet }, { rows, mayStart })
  return world
}

test('the builder: the live version is the base, the digest is noted before anything is registered', async t => {
  const world = shop(t)
  mkdirSync(path.join(world.files.work(world.digest)), { recursive: true })
  writeFileSync(path.join(world.files.work(world.digest), 'old'), '')
  const { outcome, revisionId } = await world.build()
  assert.deepEqual([outcome, revisionId, world.released, world.ended], ['ready', REV(2), 1, 1])
  assert.deepEqual(world.seen, [{ baseRevisionId: REV(1), bundleDigest: 'b2', items: { applied: ['k'], returned: [], pdfBehind: false, notApart: '早年的格式' }, peakMb: 9 }])
  assert.deepEqual([world.ran.base.revision.id, world.ran.asked], [REV(1), null])
})

test('the builder: PDFs are only ever made behind their own, higher gate', async t => {
  const before = process.env.EQB_PDF_FOLLOWS
  t.after(() => { if (before === undefined) delete process.env.EQB_PDF_FOLLOWS; else process.env.EQB_PDF_FOLLOWS = before })
  const refusal = Object.assign(new Error('缺少文件'), { code: 'PDF_FOLLOW_SOURCE_MISSING' })
  delete process.env.EQB_PDF_FOLLOWS
  const off = shop(t)
  await off.build()
  assert.deepEqual(off.log, ['gate 1300', 'build now', 'release'], 'switched off: straight to the PDFs')
  process.env.EQB_PDF_FOLLOWS = '1'
  const follows = shop(t)
  assert.equal((await follows.build()).outcome, 'ready')
  assert.deepEqual(follows.log, ['gate 800', 'build later', 'release'])
  const both = ['gate 800', 'build later', 'release', 'gate 1300', 'build now', 'release']
  const byProgram = world => { world.preparing = pdf => { world.result = pdf === 'later' ? { outcome: 'print', reason: '缺少文件' } : {} } }
  const byServer = world => { world.finalizing = () => { world.latest = REV(1); if (world.ran.pdf !== 'now') throw refusal; world.latest = REV(2) } }
  for (const [ask, voided] of [[byProgram, []], [byServer, [REV(2)]]]) {
    const world = shop(t)
    ask(world)
    const { outcome, revisionId } = await world.build()
    assert.deepEqual([outcome, revisionId, world.log, world.voided, world.ended, world.seen.at(-1).items.pdfNow], ['ready', REV(2), both, voided, 2, '缺少文件'])

    // No room for the PDFs: not a fault, and the next time it waits for them at once.
    const short = shop(t)
    ask(short)
    short.gate = mb => { if (mb === 1300) throw Object.assign(new Error('x'), { code: 'IMPORT_REVIEW_PROMOTION_MEMORY_BUSY', retryable: true }) }
    const busy = await short.build()
    assert.deepEqual([busy.outcome, busy.reasonCode, short.log, short.seen.at(-1) ?? 'forgot'], ['later', 'IMPORT_REVIEW_PROMOTION_MEMORY_BUSY', both.slice(0, 4), 'forgot'])
    short.gate = null; short.log.length = 0
    assert.equal((await short.build()).outcome, 'ready')
    assert.deepEqual(short.log, both.slice(3))

    // While it waited, another version went live, or came in without being published yet.
    const passed = shop(t), left = shop(t)
    for (const [other, live] of [[passed, true], [left, false]]) {
      ask(other)
      other.gate = mb => {
        if (mb !== 1300) return
        other.revisions.set(REV(3), other.revision(3)); other.latest = REV(3)
        if (live) { other.live = { ...other.live, revisionId: REV(3) }; other.manifest = { expectedBaseRevisionId: REV(3) } }
      }
    }
    if (ask === byServer) passed.finalizing = () => { if (passed.ran.pdf !== 'now') { passed.latest = REV(1); throw refusal } }
    assert.deepEqual([(await passed.build()).outcome, passed.ran.base.revision.id, passed.ran.pdf], ['ready', REV(3), 'now'])
    const { reasonCode } = await left.build()
    assert.deepEqual([reasonCode, left.runs, left.log.at(-1)], ['CHANGE_SHEET_UNPUBLISHED_REVISION', 1, 'release'])
  }
  // Once the sheet is done with, the same one handed in again is tried without PDFs first.
  const again = shop(t)
  byProgram(again)
  await again.build()
  again.clean(); again.latest = REV(1); again.log.length = 0
  await again.build()
  assert.deepEqual(again.log, both)
  // Refused with its PDFs as well: that is a fault, not a third round.
  const stuck = shop(t)
  stuck.result = { outcome: 'print', reason: '缺少文件' }
  const { outcome: ended, reasonCode: code } = await stuck.build()
  assert.deepEqual([ended, code, stuck.log], ['fault', 'CHANGE_SHEET_BUILD_FAILED', both])
  const twice = shop(t)
  twice.finalizing = () => { twice.latest = REV(1); throw refusal }
  assert.deepEqual([(await twice.build()).outcome, twice.voided.length, twice.log], ['fault', 2, both])
})

test('the builder: another asked version is handed over when its files are still there', async t => {
  const world = shop(t)
  world.revisions.set(REV(0), world.revision(0))
  await world.build({ askedRevisionId: REV(0) })
  assert.equal(world.ran.asked, null, 'its files are gone')
  world.latest = REV(1); mkdirSync(path.join(world.dir, 'files', REV(0)))
  await world.build({ askedRevisionId: REV(0) })
  assert.equal(world.ran.asked.revision.id, REV(0))
})

test('the builder leaves a paper alone that is public, unpublished, or has a version waiting', async t => {
  for (const [change, code] of [
    [world => { world.live = { ...world.live, visibility: 'public' } }, 'CHANGE_SHEET_PAPER_PUBLIC'],
    [world => { world.live = null }, 'CHANGE_SHEET_NOT_PUBLISHED'],
    [world => { world.live = { visibility: 'staff' } }, 'CHANGE_SHEET_NOT_PUBLISHED'],
    [world => { world.live = { ...world.live, visibility: 'withdrawn' } }, 'CHANGE_SHEET_WITHDRAWN'],
    [world => { world.latest = REV(3); world.revisions.set(REV(3), world.revision(3)) }, 'CHANGE_SHEET_UNPUBLISHED_REVISION'],
  ]) {
    const world = shop(t)
    change(world)
    const { outcome, reasonCode } = await world.build()
    assert.deepEqual([outcome, reasonCode, world.ran], ['returned', code, null])
  }
})

test('the builder after a kill: a finished version is queued as it is, a half one is dropped and built anew', async t => {
  const finished = shop(t)
  finished.latest = REV(2); finished.revisions.set(REV(2), finished.revision(2))
  assert.deepEqual([(await finished.build({ bundleDigest: 'b2' })).revisionId, finished.ran], [REV(2), null])
  // Somebody finished another version after it: that one is not queued again and again, the paper is left alone.
  const passed = shop(t)
  passed.revisions.set(REV(2), passed.revision(2)); passed.revisions.set(REV(3), passed.revision(3)); passed.latest = REV(3)
  assert.equal((await passed.build({ bundleDigest: 'b2' })).reasonCode, 'CHANGE_SHEET_UNPUBLISHED_REVISION')
  for (const sealedHalf of [false, true]) {
    const half = shop(t)
    half.sealedHalf = sealedHalf
    half.revisions.set(REV(5), half.revision(5, { bundleDigest: 'b2', state: 'uploading', finalizedAt: null }))
    assert.equal((await half.build({ bundleDigest: 'b2' })).outcome, 'ready')
    assert.deepEqual([half.voided, half.seen[0]], [[REV(5)], 'forgot'])
  }
})

test('the builder hands over the receipt of a confirmed recognition, and of nothing else', async t => {
  const approval = { schemaVersion: 'web-import-ocr-review-confirmation-v1' }
  const confirmed = { reviewKind: 'ocr', state: 'approved', approval }
  for (const [change, given] of [[{}, true], [{ state: 'superseded' }, true], [{ reviewKind: 'candidate' }, false], [{ state: 'awaiting_review' }, false],
    [{ finalizedAt: null }, false], [{ approval: { schemaVersion: 'other' } }, false]]) {
    const world = shop(t)
    world.askReceipt = REV(8)
    world.revisions.set(REV(8), world.revision(8, { ...confirmed, ...change }))
    const { outcome, reasonCode } = await world.build()
    assert.deepEqual([outcome, world.receipt === approval], [given ? 'ready' : 'fault', given], JSON.stringify(change))
    if (!given) assert.equal(reasonCode, 'CHANGE_SHEET_OCR_RECEIPT_MISSING')
  }
})

test('the builder: what each ending means', async t => {
  const stale = Object.assign(new Error('stale'), { code: 'IMPORT_REVIEW_BASE_REVISION_STALE' })
  for (const [name, change, expected, mayStart] of [
    ['a deploy came', world => { world.yielding = true }, ['later', 'SERVER_YIELDING']],
    ['paused while waiting for memory', () => {}, ['later', 'SERVER_YIELDING'], () => 'paused'],
    ['somebody else finished a version meanwhile', world => { world.refuseRegister = stale }, ['later', 'IMPORT_REVIEW_BASE_REVISION_STALE']],
    ['somebody else was quicker at the very end', world => { world.replaced = true }, ['later', 'PUBLISH_QUEUE_REVISION_REPLACED']],
    ['the process died', world => { world.dies = Object.assign(new Error('gone'), { code: 'CHANGE_SHEET_BUILD_DIED' }) }, ['fault', 'CHANGE_SHEET_BUILD_DIED']],
    ['the program failed', world => { world.result = { outcome: 'failed', code: 'ODD', reason: 'x', paperId: undefined, sheetSha256: undefined } }, ['fault', 'ODD']],
    ['the sheet does not fit', world => { world.result = { outcome: 'returned', code: 'BASE_CHANGED', reason: 'x' } }, ['returned', 'BASE_CHANGED']],
    ['the recording lacks a printed sentence', world => { world.unspoken = [{ segmentId: 's1', en: 'Hi.' }] }, ['returned', 'CHANGE_SHEET_UNSPOKEN_LEFT']],
    ['the answer is about another sheet', world => { world.result = { sheetSha256: 'other' } }, ['fault', 'CHANGE_SHEET_RESULT_INVALID']],
    ['withdrawn while it was built', world => { world.finalizing = () => { world.live = { ...world.live, visibility: 'withdrawn' } } }, ['returned', 'CHANGE_SHEET_WITHDRAWN']],
    ['the package is not the one reported', world => { world.manifest = { bundleDigest: 'other' } }, ['fault', 'CHANGE_SHEET_RESULT_INVALID']],
    ['the package does not say what it was built on', world => { world.manifest = { expectedBaseRevisionId: undefined } }, ['fault', 'CHANGE_SHEET_RESULT_INVALID']],
  ]) {
    const world = shop(t)
    change(world)
    const { outcome, reasonCode } = await world.build({}, mayStart)
    assert.deepEqual([outcome, reasonCode, world.released], [...expected, 1], name)
    assert.ok(world.runs <= 1, `${name}: built once`)
  }
})

const sheetBytes = more => Buffer.from(JSON.stringify({ schemaVersion: 'walk-findings-v1', paperId: 'paper-a', revisionId: REV(1), findings: [{ key: 'k', ruleId: 'r', route: 'repair', ...more }] }))

test('a sheet is read before it is taken: every attachment there, unchanged, and none besides', () => {
  const picture = Buffer.from('<svg/>'), name = `${sha256(picture).slice(7)}.svg`
  const sheet = sheetBytes({ detail: { redrawn: { file: name } } }).toString('base64')
  const code = input => { try { readSheetUpload(input); return null } catch (error) { return [error.code, error.status] } }
  const file = { name, content: picture.toString('base64') }
  assert.equal(readSheetUpload({ sheet, files: [file] }).attachments[0].bytes.toString(), '<svg/>')
  assert.deepEqual(code({ sheet, files: [] }), ['CHANGE_SHEET_FILE_MISSING', 400])
  assert.deepEqual(code({ sheet, files: [{ name, content: 'AAAA' }] }), ['CHANGE_SHEET_FILE_CHANGED', 400])
  assert.deepEqual(code({ sheet, files: [file, { name: '../x', content: 'AAAA' }] }), ['CHANGE_SHEET_FILE_UNKNOWN', 400])
  assert.deepEqual(code({ sheet: 'AAAA' }), ['CHANGE_SHEET_REFUSED', 400])
  assert.deepEqual(code({}), ['CHANGE_SHEET_INPUT_INVALID', 400])
})

test('the routes: off means off, taken once, cancelled while it waits; the disk keeps only what is still to be done', async t => {
  const world = setup(t)
  let on = false, locked = 0
  const files = createChangeSheetFiles(path.join(world.dir, 'sheets'))
  const routes = createPublishQueueRoutes({ getStore: () => ({ getRevision(id) {
    if (locked > 0) { locked -= 1; throw failure('IMPORT_REVIEW_PROMOTION_BUSY') }
    return id === REV(1) ? { paperId: 'paper-a' } : null
  } }), getQueue: () => world.queue, getQueueStore: () => world.store, getSheets: () => ({ on: () => on, files }) })
  const send = async (method, target, body, session = { accountKind: 'import_agent', username: 'importer' }) => {
    let answer
    const url = `/api/import-agent-reviews/publish-queue/change-sheets${target}`, pathname = url.split('?')[0]
    const route = routes.find(entry => entry.method === method && entry.pattern.test(pathname))
    await route.handle({ request: { url }, response: { setHeader() {}, getHeader() {} }, match: route.pattern.exec(pathname),
      context: { session, sendJson: (_response, status, value) => { answer = { status, value } }, readJsonBody: async () => body } })
    return answer
  }
  const upload = { batch: '第一批', sheet: sheetBytes().toString('base64') }
  assert.equal((await send('POST', '', upload)).value.code, 'CHANGE_SHEETS_OFF')
  on = true
  assert.equal((await send('POST', '', upload, { accountKind: 'human', role: 'owner', username: 'o' })).status, 401)
  assert.equal((await send('POST', '', { ...upload, sheet: Buffer.from(sheetBytes().toString('utf8').replace(REV(1), REV(2))).toString('base64') })).value.code, 'CHANGE_SHEET_REVISION_NOT_FOUND', 'a version nobody has')
  assert.equal((await send('POST', '', { ...upload, sheet: Buffer.from(sheetBytes().toString('utf8').replace('paper-a', 'paper-b')).toString('base64') })).value.code, 'CHANGE_SHEET_REVISION_NOT_FOUND', 'the version of another paper')
  locked = 3 // another paper is writing its publication down at this very moment
  const { value } = await send('POST', '', upload)
  assert.deepEqual([value.status, locked], ['queued', 0])
  assert.equal((await send('POST', '', upload)).value.status, 'already_there')
  assert.deepEqual([(await send('GET', '?batch=x')).value.changeSheets.length, (await send('GET', '')).value.changeSheets.length], [0, 1])
  const { id, sheetDigest } = value.changeSheet
  assert.equal(existsSync(files.sheetFile(sheetDigest)), true)
  files.save(sha256('left over'), 'x', [])
  files.keepOnly(world.store.sheets.open().map(sheet => sheet.sheetDigest))
  assert.deepEqual(readdirSync(path.join(world.dir, 'sheets')), [sheetDigest.slice(7)])
  assert.equal((await send('POST', `/${id}/cancel`)).value.changeSheet.state, 'cancelled')
  assert.deepEqual([(await send('POST', `/${id}/cancel`)).status, readdirSync(path.join(world.dir, 'sheets'))], [409, []])
})

test('a look at the review records waits out a write, not for ever, and passes every other error on', async () => {
  const busy = () => { throw failure('IMPORT_REVIEW_PROMOTION_BUSY') }
  await assert.rejects(onceFree(busy, { waitMs: 30, pollMs: 5 }), { code: 'IMPORT_REVIEW_PROMOTION_BUSY' })
  let asked = 0
  await assert.rejects(onceFree(() => { asked += 1; throw failure('OTHER') }), { code: 'OTHER' })
  assert.equal(asked, 1)
})

test('the build process is handed no secret and no database', () => {
  const env = changeSheetWorkerEnv('/sheets/tmp', { PATH: '/bin', PLAYWRIGHT_BROWSERS_PATH: '/browsers', QUESTION_BANK_DB: '/db', QUESTION_BANK_IMPORT_OPS_SHIP_TOKEN: 'secret', AWS_SECRET_ACCESS_KEY: 'secret' })
  assert.deepEqual(env, { PATH: '/bin', PLAYWRIGHT_BROWSERS_PATH: '/browsers', TMPDIR: '/sheets/tmp', EQB_FREEZE_PARALLEL: '1', NODE_OPTIONS: '--max-old-space-size=320 --max-semi-space-size=8',
    MALLOC_ARENA_MAX: '2', MALLOC_TRIM_THRESHOLD_: '131072', MALLOC_MMAP_THRESHOLD_: '131072' })
})

/** The real child process, with a program that does what the test says. */
async function work(t, program, limits = {}, more = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'change-sheet-run-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  writeFileSync(path.join(dir, 'base-folder.mjs'), "import { mkdirSync } from 'node:fs'\nexport const layOutRevision = ({ out }) => mkdirSync(out)\n")
  writeFileSync(path.join(dir, 'prepare.mjs'), `import { spawn } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
const jobFile = process.argv[2], finish = result => writeFileSync(path.join(path.dirname(jobFile), 'result.json'), JSON.stringify(result))
const child = spawn('sleep', ['300'], { stdio: 'ignore' })
writeFileSync(${JSON.stringify(path.join(dir, 'pids'))}, [process.pid, child.pid].join(' '))
${program}`)
  const started = Date.now()
  const outcome = await runChangeSheetWorker({ work: path.join(dir, 'build'), tmp: path.join(dir, 'tmp'), base: { directory: dir, revision: { id: REV(1), manifest: { files: [] } } }, asked: null,
    sheetFile: 'sheet', attachmentsDirectory: null, programs: { baseFolder: path.join(dir, 'base-folder.mjs'), prepare: path.join(dir, 'prepare.mjs') }, ...more },
  { ocrReceipt: () => null, limits: { treeMb: 4_000, sampleMs: 100, timeoutMs: 30_000, ...limits } }).catch(error => ({ code: error.code }))
  assert.equal(existsSync(path.join(dir, 'tmp')), false, 'the temporary folder goes with the build')
  const left = () => readFileSync(path.join(dir, 'pids'), 'utf8').split(' ').filter(pid => { try { return !/^State:\s+Z/mu.test(readFileSync(`/proc/${pid}/status`, 'utf8')) } catch { return false } })
  // Killed is not gone yet: a large process takes a moment to hand its memory back.
  let alive = left()
  for (const end = Date.now() + 5_000; alive.length && Date.now() < end; alive = left()) await new Promise(resolve => setTimeout(resolve, 50))
  return { ...outcome, alive, ms: Date.now() - started }
}

test('the build process: its answer, its peak, and nobody left behind however it ends', { skip: process.platform !== 'linux' && 'reads /proc' }, async t => {
  const done = await work(t, "finish({ outcome: 'returned' }); setTimeout(() => process.exit(0), 400)")
  assert.deepEqual([done.result, done.alive, done.peakMb > 30], [{ outcome: 'returned' }, [], true])
  assert.deepEqual(await work(t, 'process.exit(3)').then(({ code, alive }) => [code, alive]), ['CHANGE_SHEET_BUILD_FAILED', []])
  const late = await work(t, 'setTimeout(() => process.exit(0), 25_000)', { timeoutMs: 10_000 })
  assert.deepEqual([late.code, late.alive, late.ms < 24_000], ['CHANGE_SHEET_TIMEOUT', [], true])
  const big = await work(t, 'const held = Buffer.alloc(400e6, 1); setTimeout(() => process.exit(held.length && 0), 25_000)', { treeMb: 400 })
  assert.deepEqual([big.code, big.alive], ['CHANGE_SHEET_MEMORY_LIMIT', []])
})

test('on the server the browser that prints the PDFs has room for its socket', () => {
  const { tmp } = createChangeSheetFiles('/opt/eqb/shared/data/change-sheets')
  // org.chromium.Chromium.XXXXXX/SingletonSocket: a longer path and Chromium ends at once (107 bytes on Linux).
  assert.ok(Buffer.byteLength(path.join(tmp, 'org.chromium.Chromium.XXXXXX/SingletonSocket')) <= 107)
  assert.equal(freezeReason('largeComplete: browserType.launch: closed\n[err] FATAL:x.cc Socket path too long\n'), '[err] FATAL:x.cc Socket path too long')
  const logged = '{"t":"2026-12-30T11:00:00.000Z","ev":"chromium-launch-failed","message":"FATAL:x.cc Socket path too long"}'
  assert.equal(freezeReason(`(node:7) ExperimentalWarning: SQLite\n(Use \`node --trace-warnings ...\`)\nlargeComplete: ${logged}\n${logged}\n[err] FATAL:x.cc Socket path too long\n`), '[err] FATAL:x.cc Socket path too long')
  assert.equal(freezeReason('economy8: 字体缺字\nmore'), 'economy8: 字体缺字')
})

test('on the server: off until the switch file is there; a start drops the sheets nobody needs any more', async t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'change-sheet-server-'))
  const files = createChangeSheetFiles(path.join(dir, 'change-sheets'))
  const prepare = path.join(dir, 'prepare.mjs')
  const start = () => createServerPublishQueue({ importOpsPath: path.join(dir, 'review.sqlite'), paperAssetsDir: dir, filesRoot: dir, getBlobStore: () => null, getStore: () => ({}),
    openDatabase: () => { throw new Error('not asked') }, service: {}, busy: () => null, indexing: () => false, env: {}, sheetPrograms: { prepare } })
  files.save(sha256('kept'), 'x', []); files.save(sha256('done'), 'x', [])
  let server = start()
  t.after(() => { server.stop(); rmSync(dir, { recursive: true, force: true }) })
  assert.deepEqual(readdirSync(path.join(dir, 'change-sheets')), [])
  server.store.sheets.add({ sheetDigest: sha256('kept'), batch: 'b', paperId: 'paper-a', askedRevisionId: REV(1), actor: 'importer' })
  files.save(sha256('kept'), 'x', []); files.save(sha256('done'), 'x', [])
  server.stop(); server = start()
  assert.deepEqual(readdirSync(path.join(dir, 'change-sheets')), [sha256('kept').slice(7)])
  assert.equal(server.sheets.on(), false)
  writeFileSync(path.join(dir, 'change-sheets-on'), '')
  assert.equal(server.sheets.on(), false, 'and never without the program')
  writeFileSync(prepare, '')
  assert.equal(server.sheets.on(), true)
  rmSync(path.join(dir, 'change-sheets-on'))
  assert.equal(server.sheets.on(), false)
})
