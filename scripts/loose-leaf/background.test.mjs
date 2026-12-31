// 后台拆活页和装回比对（BUB-759）：用真的拆页结果、真的 blob 存储和真的清理脚本，在一个小服务器目录里跑。
import { deepStrictEqual, equal, match, ok, rejects, throws } from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { cpSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import test, { after, before } from 'node:test'

import { frozenSample, sealPaperBundle, smallServer } from '../../test-fixtures/loose-leaf/sealed.mjs'
import { capturePaper } from '../../test-fixtures/paper-import/repair-whole-v1/fixture.mjs'
import { workshop } from '../../test-fixtures/paper-import/repair-whole-v1/run.mjs'
import { acquirePruneLock } from '../../server/import-review/importOpsPrune.mjs'
import { createPublishQueueStore } from '../../server/import-review/publishQueueStore.mjs'
import { sha256 } from '../../shared/paper-canonical/stable.mjs'
import { currentRevisions, runBackground, status, toSplit } from './background.mjs'
import { LOOSE_LEAF_PROGRAM, catalogBytes, tableDigest } from './bind.mjs'
import { LOOSE_LEAF_MARKER, looseLeafDbPath, openLedger } from './ledger.mjs'
import { OWNERSHIP_TABLE_VERSION } from './ownership-table.mjs'
import { assertOwnPlace, blockedBy, ownGroupLimit, serverPaths, serviceEnvironment } from './quiet.mjs'

const repo = path.resolve(import.meta.dirname, '../..')
const root = mkdtempSync(path.join(tmpdir(), 'loose-leaf-background-'))
const shop = workshop()
const sample = frozenSample()
// Today's table is named in the catalog; the pages stay the frozen ones (frozen.test.mjs).
const CATALOG = sha256(catalogBytes({ ...JSON.parse(sample.catalogBytes), ownershipTable: { version: OWNERSHIP_TABLE_VERSION, sha256: tableDigest } }))
let other
before(async () => { other = await sealPaperBundle({ shop, root }, 'old-references', capturePaper(), { oldReferences: true }) })
after(() => { shop.close(); rmSync(root, { recursive: true, force: true }) })

let servers = 0
/** A server with the frozen paper published, and one run of the command on it. */
function server({ publish = true } = {}) {
  const made = smallServer(path.join(root, `server-${servers += 1}`))
  const alerts = [], logs = []
  const run = (command, more = {}) => runBackground({ command, paths: made.paths, workRoot: made.workRoot, env: { PATH: process.env.PATH },
    blocked: async () => null, alert: async message => { alerts.push(message) }, log: entry => logs.push(entry), pollMs: 20, waitMs: 200, ...more })
  const book = revisionId => { const ledger = openLedger(made.paths); try { return ledger.get(revisionId) } finally { ledger.close() } }
  const blob = digest => path.join(made.paths.blobRoot, 'eqb-blobs/v1/sha256', digest.slice(7))
  const edit = (sql, ...values) => made.using(looseLeafDbPath(made.paths.opsDbPath), db => db.prepare(sql).run(...values))
  return { ...made, alerts, logs, run, book, blob, edit, first: publish ? made.publish(sample) : null }
}
/** Every stored byte: comparing changes nothing, whatever it finds. */
const everything = ({ paths }) => Object.fromEntries([paths.blobRoot, paths.filesRoot].flatMap(directory => readdirSync(directory, { recursive: true, withFileTypes: true })
  .filter(entry => entry.isFile()).map(entry => path.join(entry.parentPath, entry.name)).map(file => [file, sha256(readFileSync(file))])))
// The clean-up goes by a blob's change time, which cannot be set back; its clock runs 15 days ahead instead.
const LATER = "data:text/javascript,const now = Date.now; Date.now = () => now() + 15 * 86400000"
const script = (name, { paths }, ...args) => spawnSync(process.execPath, ['--import', LATER, path.join(repo, 'scripts', name), ...args], { encoding: 'utf8', env: { ...process.env,
  QUESTION_BANK_IMPORT_OPS_DB: paths.opsDbPath, QUESTION_BANK_IMPORT_OPS_ROOT: paths.filesRoot, QUESTION_BANK_BLOB_ROOT: paths.blobRoot, QUESTION_BANK_DB: paths.mainDbPath, QUESTION_BANK_FILE_STORE: 'local' } })
const stored = ({ paths }) => readdirSync(path.join(paths.blobRoot, 'eqb-blobs/v1/sha256')).sort()

test('a current version is split once, compared, and survives the real daily clean-up', async () => {
  const site = server()
  deepStrictEqual(await site.run('split'), { counts: { split: 1 }, stopped: null })
  const { revisionId } = site.first
  const { needs, catalog, program, state } = site.book(revisionId)
  equal(state, 'split'); equal(program, LOOSE_LEAF_PROGRAM)
  equal(catalog.sha256, CATALOG)
  const { pages } = JSON.parse(sample.catalogBytes)
  for (const { sha256: digest } of [catalog, ...pages]) ok(needs.some(need => need.sha256 === digest))
  // Not the whole bundle: a page's own JSON files are not kept once they are pages.
  const material = sample.manifest.files.find(file => file.path === 'materialization/nck1-source-materialization-v1.json')
  ok(!needs.some(need => need.sha256 === material.sha256))
  deepStrictEqual(readdirSync(site.workRoot), [])
  deepStrictEqual(await site.run('split'), { counts: {}, stopped: null })

  const stray = Buffer.from('nobody names this')
  writeFileSync(site.blob(sha256(stray)), stray)
  const kept = stored(site).filter(name => name !== sha256(stray).slice(7))
  // The bundle's own rows go, so that only the ledger still names what the paper needs.
  site.using(site.paths.opsDbPath, db => db.exec("UPDATE import_review_revisions SET manifest_json = '{}'"))
  const pruned = script('prune-import-ops.mjs', site, '--apply')
  equal(pruned.status, 0, pruned.stderr)
  equal(JSON.parse(pruned.stdout).applied.blobs, 1)
  deepStrictEqual(stored(site), kept)
  site.using(site.paths.opsDbPath, db => db.prepare('UPDATE import_review_revisions SET manifest_json = ?').run(JSON.stringify(sample.manifest)))
  deepStrictEqual(await site.run('check'), { counts: { ok: 1 }, stopped: null })
  equal(site.book(revisionId).checkResult, 'ok')
  deepStrictEqual(site.alerts, [])
})

test('compressing old rule evidence leaves a blob that only the ledger names', async () => {
  const site = server()
  await site.run('split')
  const rule = Buffer.alloc(1024 * 1024 + 1, 'rule '), digest = sha256(rule), file = path.join(site.paths.filesRoot, site.first.revisionId, 'listening-review-evidence/a-rule.json')
  mkdirSync(path.dirname(file), { recursive: true })
  const seed = () => { rmSync(`${file}.gz`, { force: true }); writeFileSync(file, rule); linkSync(file, site.blob(digest)) }
  seed()
  site.using(site.paths.opsDbPath, db => { db.exec('PRAGMA foreign_keys = OFF'); db.prepare("INSERT INTO import_review_files (revision_id, path, sha256, byte_length, media_type, role, uploaded_at) VALUES (?, 'listening-review-evidence/a-rule.json', ?, ?, 'application/json', 'evidence', '2026-01-01')")
    .run(site.first.revisionId, digest, rule.length) })
  const compress = () => { const done = script('compress-legacy-listening-rules.mjs', site, '--apply'); equal(done.status, 0, done.stderr) }
  compress()
  ok(existsSync(`${file}.gz`)); ok(!existsSync(site.blob(digest)), 'nobody names it, so it goes: the case is a real one')
  seed()
  site.edit('UPDATE loose_leaf_books SET needs_json = ?', JSON.stringify([...site.book(site.first.revisionId).needs, { sha256: digest, byteLength: rule.length }]))
  compress()
  ok(existsSync(site.blob(digest)))
})

test('with the marker there and the ledger gone, both clean-ups stop and nothing starts a new ledger', async () => {
  const site = server()
  equal(script('prune-import-ops.mjs', site, '--apply').status, 0, 'no pages were ever stored: the clean-up runs as before')
  await site.run('split')
  const kept = stored(site)
  rmSync(looseLeafDbPath(site.paths.opsDbPath))
  for (const name of ['prune-import-ops.mjs', 'compress-legacy-listening-rules.mjs']) {
    const stopped = script(name, site, '--apply')
    equal(stopped.status, 1); match(stopped.stderr, /LOOSE_LEAF_LEDGER_MISSING/)
  }
  deepStrictEqual(stored(site), kept)
  await rejects(site.run('split'), { code: 'LOOSE_LEAF_LEDGER_MISSING' })
  rmSync(path.join(site.paths.filesRoot, LOOSE_LEAF_MARKER))
  equal(script('prune-import-ops.mjs', site).status, 0)
})

test('whatever is wrong with the stored pages is reported to the phone, and nothing is changed', async t => {
  const site = server()
  const second = site.publish(other, { paperId: 'paper-other' })
  await site.run('split')
  const { needs, catalog } = site.book(site.first.revisionId)
  const page = JSON.parse(sample.catalogBytes).pages[0].sha256
  const others = site.book(second.revisionId)
  const cases = {
    'a page with one byte changed': () => { const file = site.blob(page), bytes = readFileSync(file); bytes[bytes.length - 2] ^= 1; unlinkSync(file); writeFileSync(file, bytes) },
    'a page that is gone': () => unlinkSync(site.blob(page)),
    'a page the list leaves out': () => site.edit('UPDATE loose_leaf_books SET needs_json = ? WHERE revision_id = ?', JSON.stringify(needs.filter(need => need.sha256 !== page)), site.first.revisionId),
    'a page too many': () => site.edit('UPDATE loose_leaf_books SET needs_json = ? WHERE revision_id = ?', JSON.stringify([...needs, others.catalog]), site.first.revisionId),
    'the pages of another version': () => site.edit('UPDATE loose_leaf_books SET needs_json = ?, catalog_sha256 = ?, catalog_bytes = ? WHERE revision_id = ?',
      JSON.stringify(others.needs), others.catalog.sha256, others.catalog.byteLength, site.first.revisionId),
    'a sealed bundle that changed': () => writeFileSync(path.join(site.paths.filesRoot, site.first.revisionId, 'spelling-review-v1.json'), '{}'),
  }
  const whole = `${site.paths.blobRoot}.whole`
  cpSync(site.paths.blobRoot, whole, { recursive: true })
  const spelling = readFileSync(path.join(site.paths.filesRoot, site.first.revisionId, 'spelling-review-v1.json'))
  for (const [name, spoil] of Object.entries(cases)) await t.test(name, async () => {
    spoil()
    // A program of another version excuses none of these but a binding that fails.
    const before = everything(site)
    site.alerts.length = 0
    const { counts, stopped } = await site.run('check', { papers: [sample.manifest.paperId] })
    deepStrictEqual(counts, { mismatch: 1 }); match(stopped, /对不上/)
    equal(site.alerts.length, 1)
    deepStrictEqual(everything(site), before)
    equal(site.book(site.first.revisionId).checkResult, 'mismatch')
    rmSync(site.paths.blobRoot, { recursive: true }); cpSync(whole, site.paths.blobRoot, { recursive: true })
    writeFileSync(path.join(site.paths.filesRoot, site.first.revisionId, 'spelling-review-v1.json'), spelling)
    site.edit('UPDATE loose_leaf_books SET needs_json = ?, catalog_sha256 = ?, catalog_bytes = ? WHERE revision_id = ?', JSON.stringify(needs), catalog.sha256, catalog.byteLength, site.first.revisionId)
  })
  deepStrictEqual((await site.run('check')).counts, { ok: 2 })
  await t.test('the paper after it is not compared', async () => {
    unlinkSync(site.blob(page))
    site.edit('UPDATE loose_leaf_books SET checked_at = NULL WHERE revision_id = ?', site.first.revisionId)
    const { checkedAt } = site.book(second.revisionId)
    deepStrictEqual((await site.run('check')).counts, { mismatch: 1 })
    equal(site.logs.at(-1).revisionId, site.first.revisionId)
    equal(site.book(second.revisionId).checkedAt, checkedAt)
  })
})

test('status leaves import-ops alone while anything is being published', async () => {
  const site = server()
  deepStrictEqual(await status(site.paths, async () => null), { books: {} })
  ok(!existsSync(looseLeafDbPath(site.paths.opsDbPath)))
  await site.run('split')
  const { current, currentBooks, books } = await status(site.paths, async () => null)
  deepStrictEqual({ current, currentBooks, books }, { current: 1, currentBooks: { split: 1 }, books: { split: 1 } })
  // Reading it at all would throw now.
  writeFileSync(site.paths.opsDbPath, 'not a database')
  const busy = await status(site.paths, async () => 'long-job')
  deepStrictEqual([busy.books, busy.current], [{ split: 1 }, '没查当前版：long-job'])
})

test('pages of another ownership table are still tried: they pass, or are split again, without waking anyone', async () => {
  const site = server()
  await site.run('split')
  const { revisionId } = site.first
  // The same pages under a catalog that names another table: what is there after the table gains a field.
  const store = value => { const bytes = Buffer.from(JSON.stringify(value)), at = { sha256: sha256(bytes), byteLength: bytes.length }; writeFileSync(site.blob(at.sha256), bytes); return at }
  const { needs, catalog } = site.book(revisionId)
  const under = (value, program) => {
    const at = store(value), list = [at, ...needs.filter(need => need.sha256 !== catalog.sha256)]
    site.edit('UPDATE loose_leaf_books SET program = ?, needs_json = ?, catalog_sha256 = ?, catalog_bytes = ?', program, JSON.stringify(list), at.sha256, at.byteLength)
  }
  const older = { ...JSON.parse(sample.catalogBytes), ownershipTable: { version: 'an-older-table', sha256: `sha256:${'0'.repeat(64)}` } }
  under(older, 'older')
  deepStrictEqual((await site.run('check')).counts, { ok: 1 })
  under({ ...older, counts: {} }, 'older')
  deepStrictEqual(await site.run('check'), { counts: { resplit: 1 }, stopped: null })
  unlinkSync(site.blob(needs.at(-1).sha256))
  deepStrictEqual((await site.run('check')).counts, { mismatch: 1 }, 'a page that is gone is not excused by the version')
  site.edit("UPDATE loose_leaf_books SET check_result = 'resplit'")
  site.alerts.length = 0
  deepStrictEqual((await site.run('split')).counts, { split: 1 })
  deepStrictEqual(site.book(revisionId), { ...site.book(revisionId), program: LOOSE_LEAF_PROGRAM, needs, catalog, checkResult: null })
  under({ ...older, counts: {} }, LOOSE_LEAF_PROGRAM)
  deepStrictEqual((await site.run('check')).counts, { mismatch: 1 }, 'the same version has no such excuse')
  equal(site.alerts.length, 1)
})

test('killed in the middle, a split leaves no half paper and comes out the same next time', async () => {
  const site = server()
  const release = acquirePruneLock(site.paths.filesRoot, { owner: 'cli' })
  const workDir = mkdtempSync(path.join(site.workRoot, 'paper-'))
  const job = { mode: 'split', ...site.first, manifest: sample.manifest, ...site.paths, workDir }
  writeFileSync(path.join(workDir, 'job.json'), JSON.stringify(job))
  const child = spawn(process.execPath, [path.join(repo, 'scripts/loose-leaf/one-paper.mjs'), path.join(workDir, 'job.json')], { env: { ...process.env, TMPDIR: workDir }, stdio: 'ignore' })
  const ended = new Promise(resolve => { child.once('close', (_code, signal) => resolve(signal)) })
  // The clean-up holds the lock, so it waits with every page made and none stored.
  while (!existsSync(looseLeafDbPath(site.paths.opsDbPath))) await pause(20)
  await pause(500)
  equal(child.exitCode, null)
  ok(!existsSync(path.join(site.paths.blobRoot, 'eqb-blobs')))
  // Killed among the stored pages: some are there, the row is not.
  release()
  while (!existsSync(site.blob(CATALOG)) && child.exitCode === null) await pause(1)
  child.kill('SIGKILL'); equal(await ended, 'SIGKILL')
  equal(site.book(site.first.revisionId), null)
  deepStrictEqual(await site.run('split'), { counts: { split: 1 }, stopped: null })
  equal(site.book(site.first.revisionId).catalog.sha256, CATALOG)
  deepStrictEqual(readdirSync(site.workRoot), [])
  deepStrictEqual((await site.run('check')).counts, { ok: 1 })
})

test('it takes the version that is current now, also after going back to an older one', async () => {
  const site = server()
  const second = site.publish(other, { paperId: sample.manifest.paperId })
  const now = () => currentRevisions(site.paths).map(({ revisionId }) => revisionId)
  deepStrictEqual(now(), [second.revisionId])
  site.using(site.paths.mainDbPath, db => db.prepare('UPDATE canonical_paper_publications SET is_current = (publication_digest = ?)').run(site.first.digest))
  deepStrictEqual(now(), [site.first.revisionId])
  site.using(site.paths.mainDbPath, db => db.exec("UPDATE canonical_paper_publications SET visibility = 'withdrawn'"))
  deepStrictEqual(now(), [])
  const books = { new: null, refused: { state: 'refused', program: LOOSE_LEAF_PROGRAM }, refusedByAnOlder: { state: 'refused', program: 'older' }, failed: { state: 'failed' },
    split: { state: 'split', checkResult: 'ok' }, again: { state: 'split', checkResult: 'resplit' }, broken: { state: 'split', checkResult: 'mismatch' } }
  const due = toSplit([...Object.keys(books), null].map(revisionId => ({ paperId: revisionId, revisionId })), id => books[id])
  deepStrictEqual(due.map(({ paperId }) => paperId), ['new', 'refusedByAnOlder', 'again', 'failed'])
})

test('a paper that cannot be split is written down once; two that go wrong stop the run', async () => {
  const site = server({ publish: false })
  const publish = (paperId, manifest) => site.publish({ directory: sample.directory, manifest: { ...sample.manifest, ...manifest } }, { paperId })
  publish('paper-a', { schemaVersion: 'web-import-review-bundle-v2' })
  publish('paper-b', { files: [...sample.manifest.files, { path: 'listening-review-evidence/a-rule.json', byteLength: 40 * 1024 * 1024 }] })
  deepStrictEqual(await site.run('split'), { counts: { refused: 2 }, stopped: null })
  deepStrictEqual(await site.run('split'), { counts: {}, stopped: null })
  deepStrictEqual(site.alerts, [])
  for (const paperId of ['paper-c', 'paper-d', 'paper-e']) rmSync(path.join(site.paths.filesRoot, publish(paperId).revisionId), { recursive: true })
  const { counts, stopped } = await site.run('split')
  deepStrictEqual(counts, { failed: 2 }); match(stopped, /连着 2 份/); equal(site.alerts.length, 1)
  deepStrictEqual((await site.run('split', { limit: 1 })).counts, { failed: 1 }, 'tried again, after the one never tried')
  deepStrictEqual(site.logs.at(-1).paperId, 'paper-e')
})

test('one run at a time, and only while the site is quiet', async () => {
  const site = server()
  const release = acquirePruneLock(site.workRoot, { owner: 'loose-leaf' })
  await rejects(site.run('split'), { code: 'LOOSE_LEAF_NOT_STARTED' })
  release()
  deepStrictEqual(await site.run('split', { blocked: async () => 'long-job' }), { counts: {}, stopped: '一直在等 long-job' })
  ok(!existsSync(looseLeafDbPath(site.paths.opsDbPath)))
  let asked = 0
  deepStrictEqual((await site.run('split', { blocked: async () => (asked += 1) < 4 ? 'long-job' : null })).counts, { split: 1 })
  mkdirSync(path.join(site.workRoot, 'paper-left-behind'))
  await site.run('check')
  deepStrictEqual(readdirSync(site.workRoot), [])
})

test('what makes it wait', async () => {
  const site = server({ publish: false })
  const files = { log: '', '/proc/meminfo': 'MemTotal: 3900000 kB\nMemAvailable:    2000000 kB\n', '/proc/77/cgroup': '0::/system.slice/eqb.service/main\n',
    '/sys/fs/cgroup/system.slice/eqb.service/memory.high': '2800000000\n', '/sys/fs/cgroup/system.slice/eqb.service/memory.stat': 'anon 900000000\n',
    '/sys/fs/cgroup/system.slice/eqb.service/memory.events': 'max 0\noom 0\n', '/sys/fs/cgroup/system.slice/eqb.service/memory.pressure': 'some avg10=0.00 avg60=0.10 avg300=0.00 total=1\n' }
  const noon = Date.parse('2026-01-05T17:00:00Z') // 9:00 AM Pacific
  const ask = ({ now = noon, change = {}, answer = { yieldId: null, jobs: [] }, free = 20 * 1024 ** 3 } = {}) => blockedBy({ servicePid: 77, port: 1, opsDbPath: site.paths.opsDbPath, blobRoot: site.paths.blobRoot, backupLog: 'log' }, {
    now, read: file => ({ ...files, ...change })[file] ?? (() => { throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }) })(), freeBytes: () => free,
    fetchImpl: async url => { equal(url, 'http://127.0.0.1:1/api/health/long-jobs'); if (answer instanceof Error) throw answer; return { ok: true, json: async () => answer } } })
  equal(await ask(), null)
  equal(await ask({ now: Date.parse('2026-01-05T09:00:00Z') }), 'night-pdf')
  equal(await ask({ now: Date.parse('2026-01-05T19:30:00Z') }), 'backup')
  equal(await ask({ now: Date.parse('2026-01-05T19:30:00Z'), change: { log: '==> Backup manifest 20260105T191600Z\n' } }), null)
  equal(await ask({ answer: { yieldId: 'x', jobs: [] } }), 'deploying')
  equal(await ask({ answer: { yieldId: null, jobs: [{ kind: 'publication' }] } }), 'long-job')
  equal(await ask({ answer: new Error('refused') }), 'site-unreachable')
  equal(await ask({ change: { '/proc/meminfo': 'MemAvailable: 1000000 kB\n' } }), 'host-memory')
  equal(await ask({ change: { '/sys/fs/cgroup/system.slice/eqb.service/memory.pressure': 'some avg10=0 avg60=6.00 avg300=0 total=1\n' } }), 'memory-pressure')
  equal(await ask({ change: { '/proc/77/cgroup': undefined } }), 'memory-pressure', 'what cannot be read counts as busy')
  equal(await ask({ free: 7 * 1024 ** 3 }), 'disk')
  const queue = createPublishQueueStore({ dbPath: path.join(path.dirname(site.paths.opsDbPath), 'publish-queue.sqlite') })
  const { job } = queue.add({ batch: 'b', target: { kind: 'paper', id: 'paper-a' }, revisionId: 'r', bundleDigest: 'd', actor: 'a' })
  equal(await ask(), null, 'the queue is paused')
  queue.resume('a'); equal(await ask(), 'publish-queue')
  queue.start(job.id); queue.pause('a', 'later'); equal(await ask(), 'publish-queue', 'one is still going out')
  queue.close()
})

test('it refuses to start as another user, with other paths, or outside its own memory group', () => {
  const site = server({ publish: false }), uid = statSync(site.workRoot).uid
  const place = { uid: uid || 1001, serviceUid: uid || 1001, workRoot: site.workRoot, blobRoot: site.paths.blobRoot, group: 900 * 1024 ** 2 }
  const starts = more => () => assertOwnPlace({ ...place, ...more })
  if (uid) starts({})()
  for (const [more, why] of [[{ uid: 0, serviceUid: 0 }, /同一个用户/], [{ serviceUid: 5 }, /同一个用户/], [{ group: null }, /内存组/], [{ group: 2 * 1024 ** 3 }, /内存组/],
    [{ workRoot: path.join(root, 'none') }, /不在/]]) throws(starts(more), error => error.code === 'LOOSE_LEAF_NOT_STARTED' && why.test(error.message))
  const read = file => ({ '/proc/9/environ': 'QUESTION_BANK_BLOB_ROOT=/disk/blobs\0A=unit\0', env: 'A=file\nQUESTION_BANK_DB=/data/bank.sqlite\n' })[file] ?? (() => { throw Object.assign(new Error('no'), { code: 'EACCES' }) })()
  const env = serviceEnvironment(9, { read, envFile: 'env' })
  equal(env.A, 'unit', 'node --env-file never replaces what systemd gave')
  deepStrictEqual(serverPaths('/release', env), { opsDbPath: '/release/data/import-ops.sqlite', mainDbPath: '/data/bank.sqlite', filesRoot: '/release/data/import-ops/files', blobRoot: '/disk/blobs' })
  throws(() => serviceEnvironment(8, { read, envFile: 'env' }), { code: 'LOOSE_LEAF_NOT_STARTED' })
  throws(() => serverPaths('/release', { QUESTION_BANK_FILE_STORE: 'r2' }), { code: 'LOOSE_LEAF_NOT_STARTED' })
  equal(ownGroupLimit(file => ({ '/proc/self/cgroup': '0::/a/b\n', '/sys/fs/cgroup/a/b/memory.max': 'max', '/sys/fs/cgroup/a/memory.max': '943718400\n' })[file]), 943718400)
  equal(ownGroupLimit(() => { throw new Error('none') }), null)
})
