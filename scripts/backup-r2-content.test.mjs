import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { check, createDigester, openLedger, seed, walk } from './backup-r2-content.mjs'

const md5 = bytes => createHash('md5').update(bytes).digest('hex')

// R2 is a JSON file; the stand-in rclone only lists it.
function setup(context) {
  const root = mkdtempSync(path.join(tmpdir(), 'eqb-r2-content-'))
  const [local, state, bin] = ['local', 'r2.json', 'bin'].map(name => path.join(root, name))
  mkdirSync(local); mkdirSync(bin)
  writeFileSync(path.join(bin, 'rclone'), `#!${process.execPath}
const objects = JSON.parse(require('fs').readFileSync(${JSON.stringify(state)}))
const prefix = process.argv.at(-1) + '/'
const rows = Object.entries(objects).filter(([name]) => name.startsWith(prefix))
if (!rows.length) { console.error('ERROR : error listing: directory not found'); process.exit(3) }
console.log('[')
for (const [name, { size, md5 }] of rows) console.log(JSON.stringify({ Path: name.slice(prefix.length), Size: size, Hashes: { md5 } }) + ',')
console.log(']')
`)
  chmodSync(path.join(bin, 'rclone'), 0o755)
  const before = process.env.PATH
  process.env.PATH = `${bin}:${before}`
  const ledger = openLedger(path.join(root, 'ledger/files.sqlite'))
  context.after(() => { process.env.PATH = before; ledger.close(); rmSync(root, { recursive: true, force: true }) })
  const objects = {}
  const r2 = (name, bytes, over = {}) => { objects[name] = { size: bytes.length, md5: md5(bytes), ...over }; writeFileSync(state, JSON.stringify(objects)) }
  writeFileSync(state, '{}')
  const put = (name, bytes) => { const file = path.join(local, name); mkdirSync(path.dirname(file), { recursive: true }); writeFileSync(file, bytes); return file }
  const digester = (options = {}) => createDigester({ ledger, bytesPerSecond: 1e12, ...options })
  const copier = { copies: [], stop() {}, async copy(srcFs, srcRemote, dstFs, dstRemote) {
    const source = objects[`${srcFs}/${srcRemote}`]
    if (!source || srcRemote === 'gone') throw Object.assign(new Error('404'), { status: 404 })
    copier.copies.push(dstRemote)
    objects[`${dstFs}/${dstRemote}`] = source
    writeFileSync(state, JSON.stringify(objects))
  } }
  return { local, objects, r2, put, digester, copier, start: async () => copier }
}
const lines = []
const log = line => lines.push(line)

test('seed copies known content inside R2 and leaves the rest to be uploaded', async context => {
  const { local, r2, put, digester, copier, start } = setup(context)
  const [audio, image] = [Buffer.from('audio '.repeat(50)), Buffer.from('image '.repeat(40))]
  r2('b/blobs/aa', audio); r2('b/blobs/gone', image); r2('b/files/rev-1/a.mp3', audio)
  linkSync(put('rev-1/a.mp3', audio), path.join(local, 'rev-1/same.mp3'))
  put('rev-2/a.mp3', audio); put('rev-2/new.json', 'new'); put('rev-2/i.png', image)
  put('.review-upload-parts/x', 'part')
  const reads = digester()
  const result = await seed({ local, remote: 'b/files', from: ['b/blobs'], digester: reads, copier: start, log })
  assert.deepEqual(copier.copies.sort(), ['rev-1/same.mp3', 'rev-2/a.mp3'])
  assert.deepEqual(result, { files: 4, copied: 2, copiedBytes: 2 * audio.length, failed: 1, left: 2, leftBytes: 3 + image.length })
  assert.equal(reads.state.readFiles, 4, 'the linked file is read once')
  const again = digester()
  assert.equal((await seed({ local, remote: 'b/files', from: ['b/blobs'], digester: again, copier: start, log })).files, 2)
  assert.equal(again.state.readFiles, 0, 'the next run reads nothing')
})

test('seed fails instead of leaving everything to be uploaded when copying breaks down', async context => {
  const { local, r2, put, digester } = setup(context)
  for (let i = 0; i < 200; i += 1) { put(`f${i}`, `content ${i}`); r2(`b/blobs/${i}`, Buffer.from(`content ${i}`)) }
  let calls = 0
  const dying = { stop() {}, gone: () => (calls > 20 ? new Error('ended') : null), async copy() { calls += 1; if (calls > 20) throw new Error('refused') } }
  const started = performance.now()
  await assert.rejects(seed({ local, remote: 'b/files', from: ['b/blobs'], digester: digester(), copier: async () => dying, log }), /stopped after 20 of 200 files: ended/)
  assert(performance.now() - started < 5000, 'no waiting for a process that is gone')
  const refusing = { stop() {}, async copy() { throw Object.assign(new Error('no'), { status: 404 }) } }
  await assert.rejects(seed({ local, remote: 'b/files', from: ['b/blobs'], digester: digester(), copier: async () => refusing, log }), /50 copies in a row failed/)
})

test('check accepts equal bytes only, and never overwrites a good object with a damaged file', async context => {
  const { local, r2, put, digester } = setup(context)
  const good = Buffer.from('good')
  const names = ['ok', 'no-md5', 'absent', 'size', 'r2-damaged', 'local-damaged', 'unknown']
  for (const name of names) put(name, good)
  const reader = digester()
  for (const { name, stat } of walk(local)) if (name !== 'unknown') await reader.digest(path.join(local, name), stat)
  r2('b/t/ok', good); r2('b/t/no-md5', good, { md5: '' }); r2('b/t/size', Buffer.from('longer'))
  r2('b/t/r2-damaged', Buffer.from('baad')); r2('b/t/local-damaged', good); r2('b/t/unknown', Buffer.from('baad'))
  const uploads = []
  const upload = (file, remote, name) => { uploads.push(name); return true }
  const first = await check({ local, remote: 'b/t', digester: digester(), upload, log })
  assert.deepEqual(first.matched.sort(), ['local-damaged', 'ok', 'r2-damaged'])
  assert.deepEqual(uploads, ['r2-damaged'], 'only the object known to be wrong is sent again')
  assert.deepEqual(first.result, { files: 7, matched: 3, absent: 1, noHash: 1, unread: 0, resent: 1, localDamaged: 0, bothDamaged: 0, localUnsure: 0, different: 2 })

  put(`${'a'.repeat(64)}`, good); r2(`b/t/${'a'.repeat(64)}`, good)
  const misnamed = await check({ local, remote: 'b/t', digester: digester(), upload, log })
  assert(!misnamed.matched.includes('a'.repeat(64)) && misnamed.result.bothDamaged === 1, 'a blob must have the sha256 it is named by')
  r2(`b/t/${'a'.repeat(64)}`, Buffer.from('fine'))
  assert.equal((await check({ local, remote: 'b/t', digester: digester(), log })).result.localDamaged, 1)
  r2(`b/t/${'a'.repeat(64)}`, Buffer.from('another size'))
  assert.equal((await check({ local, remote: 'b/t', digester: digester(), log })).result.localUnsure, 1)
  rmSync(path.join(local, 'a'.repeat(64)))
  uploads.length = 0

  // Bytes changed on disk with everything the ledger looks at unchanged, as bad hardware does.
  const reads = digester()
  const damaged = await check({ local, remote: 'b/t', upload, log,
    digester: { ...reads, known: stat => reads.known(stat) && { ...reads.known(stat), md5: 'recorded' }, read: async () => ({ sha256: 'other', md5: 'other' }) } })
  assert.equal(damaged.result.localUnsure, 3)
  assert.deepEqual(uploads, [])
})

test('a file replaced under the same name, size and time is read again', async context => {
  const { put, digester } = setup(context)
  const file = put('a', 'one')
  utimesSync(file, 1000, 1000)
  const first = await digester().digest(file)
  writeFileSync(file, 'two')
  utimesSync(file, 1000, 1000)
  const second = await digester().digest(file)
  assert.notEqual(first.md5, second.md5)
  assert.equal(second.md5, md5(readFileSync(file)))
})

// The whole of backup-to-r2.sh against a stand-in rclone whose remote is a directory.
const FAKE_RCLONE = String.raw`
const fs = require('fs'), path = require('path'), { createHash } = require('crypto')
const [command, ...rest] = process.argv.slice(2)
const flag = name => rest.includes(name) ? rest[rest.indexOf(name) + 1] : null
const immutable = rest.includes('--immutable')
const valued = new Set(['--exclude', '--copy-dest', '--bwlimit', '--retries', '--retries-sleep', '--checkers', '--match', '--files-from-raw', '--rc-addr'])
const args = rest.filter((arg, i) => !arg.startsWith('--') && !valued.has(rest[i - 1]))
const files = (root, rel = '') => fs.existsSync(root) ? fs.readdirSync(path.join(root, rel), { withFileTypes: true }).flatMap(entry =>
  entry.isDirectory() ? files(root, path.join(rel, entry.name)) : [path.join(rel, entry.name)]) : []
const md5 = file => createHash('md5').update(fs.readFileSync(file)).digest('hex')
const log = row => fs.appendFileSync(process.env.TEST_LOG, JSON.stringify(row) + '\n')
const put = (from, to) => { fs.mkdirSync(path.dirname(to), { recursive: true }); fs.copyFileSync(from, to) }
if (command === 'copy') {
  const [from, to] = args, single = fs.statSync(from).isFile()
  for (const name of single ? [path.basename(from)] : files(from)) {
    const [source, target] = [single ? from : path.join(from, name), path.join(to, name)]
    if (fs.existsSync(target) && fs.statSync(target).size === fs.statSync(source).size) continue
    if (immutable && fs.existsSync(target)) { process.exitCode = 1; continue }
    const seed = flag('--copy-dest') && path.join(flag('--copy-dest'), name)
    const known = seed && fs.existsSync(seed) && md5(seed) === md5(source)
    log({ op: known ? 'inside' : 'upload', to: target, bytes: fs.statSync(source).size, limit: flag('--bwlimit') })
    put(source, target)
  }
  const hook = process.env.TEST_AFTER_COPY
  if (hook && to.endsWith(process.env.TEST_AFTER_COPY_TO)) require('child_process').execSync(hook, { env: { ...process.env, REMOTE: to } })
} else if (command === 'copyto') { log({ op: 'resend', to: args[1] }); put(args[0], args[1]) }
else if (command === 'md5sum') console.log(md5(args[0]) + '  x')
else if (command === 'purge') fs.rmSync(args[0], { recursive: true })
else if (command === 'lsf') { if (rest.includes('--dirs-only')) for (const entry of fs.existsSync(args[0]) ? fs.readdirSync(args[0]) : []) console.log(entry + '/') }
else if (command === 'lsjson') {
  if (!fs.existsSync(args[0])) { console.error('directory not found'); process.exit(3) }
  for (const name of files(args[0])) console.log(JSON.stringify({ Path: name, Size: fs.statSync(path.join(args[0], name)).size, Hashes: name.endsWith('.nohash') ? {} : { md5: md5(path.join(args[0], name)) } }) + ',')
} else if (command === 'check') {
  const names = flag('--files-from-raw') ? fs.readFileSync(flag('--files-from-raw'), 'utf8').split('\n').filter(Boolean) : files(args[0])
  fs.writeFileSync(flag('--match'), names.filter(name => fs.existsSync(path.join(args[1], name)) && md5(path.join(args[0], name)) === md5(path.join(args[1], name))).map(name => name + '\n').join(''))
} else if (command === 'rcd') {
  const [host, port] = flag('--rc-addr').split(':')
  let copies = 0
  const auth = 'Basic ' + Buffer.from(process.env.RCLONE_RC_USER + ':' + process.env.RCLONE_RC_PASS).toString('base64')
  require('http').createServer((request, response) => { let body = ''
    request.on('data', chunk => { body += chunk }).on('end', () => {
      if (request.headers.authorization !== auth) return response.writeHead(401).end()
      if (request.url === '/operations/copyfile') { if (process.env.TEST_KILL_RCD && ++copies > 2) process.exit(9)
        const q = JSON.parse(body); log({ op: 'inside', to: path.join(q.dstFs, q.dstRemote) }); put(path.join(q.srcFs, q.srcRemote), path.join(q.dstFs, q.dstRemote)) }
      response.end('{}') }) }).listen(Number(port), host)
}
`

test('backup-to-r2.sh sends each content once, holds a full copy per day, and fails on any doubt', { timeout: 240_000 }, async context => {
  const root = mkdtempSync(path.join(tmpdir(), 'eqb-r2-run-'))
  context.after(() => rmSync(root, { recursive: true, force: true }))
  const at = (...names) => path.join(root, ...names)
  const put = (name, bytes) => { mkdirSync(path.dirname(at(name)), { recursive: true }); writeFileSync(at(name), bytes); return at(name) }
  put('bin/rclone', `#!${process.execPath}\n${FAKE_RCLONE}`)
  chmodSync(at('bin/rclone'), 0o755)
  spawnSync('sqlite3', [at('q.sqlite'), 'CREATE TABLE t(x); INSERT INTO t VALUES(1)'])
  const remote = at('remote')
  const script = path.resolve(import.meta.dirname, 'backup-to-r2.sh')
  const clean = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(EQB_|QUESTION_BANK_|RCLONE_|USER_DATA)/.test(name)))
  const run = (extra = {}) => {
    rmSync(at('log'), { force: true })
    const days = new Set(existsSync(remote) ? readdirSync(remote) : [])
    spawnSync('sleep', ['1.1']) // dated by the second
    const result = spawnSync('bash', [script], { encoding: 'utf8', env: { ...clean, PATH: `${at('bin')}:${process.env.PATH}`, TEST_LOG: at('log'),
      QUESTION_BANK_DB: at('q.sqlite'), USER_DATA_DB: at('q.sqlite'), QUESTION_BANK_IMPORT_OPS_DB: at('q.sqlite'), QUESTION_BANK_OTTER_INDEX_PATH: at('none'),
      QUESTION_BANK_PAPER_ASSET_ROOT: at('assets'), QUESTION_BANK_USER_SPACE_ROOT: at('users'), QUESTION_BANK_IMPORT_OPS_ROOT: at('ops'), QUESTION_BANK_BLOB_ROOT: at('blobs'),
      QUESTION_BANK_SIMILAR_VECTORS_ROOT: at('v'), QUESTION_BANK_SIMILAR_FEEDBACK_ROOT: at('f'), QUESTION_BANK_LISTENING_REC_ROOT: at('l'), QUESTION_BANK_WORD_AUDIO_ROOT: at('words'),
      QUESTION_BANK_FILE_STORE: 'local', EQB_R2_REMOTE: remote, EQB_APP_ENV_FILE: at('none'), RCLONE_BWLIMIT: '3M', EQB_R2_RETRIES_SLEEP: '1s', ...extra } })
    const day = readdirSync(remote).find(name => /^\d{8}T/.test(name) && !days.has(name))
    const rows = existsSync(at('log')) ? readFileSync(at('log'), 'utf8').trim().split('\n').map(line => JSON.parse(line)) : []
    const named = op => rows.filter(row => row.op === op).map(row => path.relative(remote, row.to).replace(day, 'DAY')).filter(name => !/COMPLETE|\.sqlite|SHA256SUMS/.test(name)).sort()
    return { ...result, day, uploads: named('upload'), inside: named('inside'), resent: named('resend'), limits: new Set(rows.map(row => row.limit).filter(Boolean)), complete: existsSync(path.join(remote, day, 'COMPLETE.txt')) }
  }
  const [audio, page] = [Buffer.from('audio'.repeat(100)), Buffer.from('page'.repeat(100))]
  const blob = bytes => `blobs/sha256/${createHash('sha256').update(bytes).digest('hex')}`
  const audioBlob = put(blob(audio), audio)
  mkdirSync(at('ops/rev-1'), { recursive: true }); mkdirSync(at('ops/rev-2'))
  linkSync(audioBlob, at('ops/rev-1/a.mp3')); linkSync(audioBlob, at('ops/rev-2/a.mp3'))
  put('ops/rev-2/only-here.json', '{"only":"here"}')
  put('assets/p/v1/a.mp3', audio); put('users/u', 'user')
  put('words/0a.mp3', 'a word')

  const first = run()
  assert.equal(first.status, 0, first.stderr)
  assert.deepEqual(first.uploads, ['DAY/user-space/u', 'files/import-ops/files/rev-2/only-here.json', path.join('files/published-blobs', path.relative('blobs', blob(audio))), 'files/word-audio/0a.mp3'].sort())
  assert.deepEqual(first.inside, ['DAY/paper-assets/p/v1/a.mp3', 'files/import-ops/files/rev-1/a.mp3', 'files/import-ops/files/rev-2/a.mp3'])
  assert.deepEqual([...first.limits], ['800k'], 'its own speed limit, not the timetable of the old way')
  assert(first.complete)
  if (spawnSync('zstd', ['--version']).status === 0) {
    assert.deepEqual(readdirSync(path.join(remote, first.day)).filter(name => name.includes('sqlite')).sort(), ['import-ops.sqlite.zst', 'question-bank.sqlite.zst', 'user-data.sqlite.zst'])
    const restored = spawnSync('sh', ['-c', 'mkdir ../restored && cp ./*.zst SHA256SUMS.txt ../restored && cd ../restored && zstd -q -d ./*.zst && sha256sum -c SHA256SUMS.txt && sqlite3 question-bank.sqlite "SELECT x FROM t"'], { cwd: path.join(remote, first.day), encoding: 'utf8' })
    assert.match(restored.stdout, /question-bank\.sqlite: OK[\s\S]*^1$/m, restored.stderr)
    rmSync(at('remote/restored'), { recursive: true })
  }

  put('assets/p/v2/a.mp3', audio); put('assets/p/v2/new.png', page); put('words/0b.mp3', 'one more word')
  const second = run()
  assert.equal(second.status, 0, second.stderr)
  assert.deepEqual(second.uploads, ['DAY/paper-assets/p/v2/new.png', 'files/word-audio/0b.mp3'], 'only new content')
  assert.deepEqual(readFileSync(path.join(remote, second.day, 'paper-assets/p/v1/a.mp3')), audio)

  // An old file gets one more hard link during the run and is then lost in R2.
  const linked = run({ TEST_AFTER_COPY_TO: '/paper-assets', TEST_AFTER_COPY: `ln '${at('assets/p/v1/a.mp3')}' '${at('assets/p/v2/linked.mp3')}'; rm "$REMOTE/p/v1/a.mp3"` })
  assert.equal(linked.status, 1)
  assert.match(linked.stderr, /not in R2: paper-assets\/p\/v1\/a\.mp3/)
  assert(!linked.complete)

  // R2 holds other bytes of the same size: the recorded local file replaces them.
  const wrong = run({ TEST_AFTER_COPY_TO: '/paper-assets', TEST_AFTER_COPY: `printf '%s' '${'x'.repeat(page.length)}' > "$REMOTE/p/v2/new.png"` })
  assert.equal(wrong.status, 0, wrong.stderr)
  assert.deepEqual(wrong.resent, ['DAY/paper-assets/p/v2/new.png'])
  assert.deepEqual(readFileSync(path.join(remote, wrong.day, 'paper-assets/p/v2/new.png')), page)

  // A blob damaged on this disk must not replace the good object, and the run says so.
  // Its hard links in import-ops are the same damaged file under names that prove nothing.
  const shared = [path.join('published-blobs', path.relative('blobs', blob(audio))), 'import-ops/files/rev-1/a.mp3', 'import-ops/files/rev-2/a.mp3']
  const damaged = Buffer.from(audio); damaged[0] ^= 1
  for (const bytes of [damaged, damaged.subarray(0, 100), Buffer.alloc(0)]) for (const day of ['first', 'second']) {
    writeFileSync(audioBlob, bytes)
    const local = run()
    assert.equal(local.status, 1, day)
    assert.match(local.stdout, /the LOCAL file/)
    assert.match(local.stderr, /1 local file\(s\) are damaged on this disk/)
    assert(!local.complete)
    for (const name of shared) assert.deepEqual(readFileSync(path.join(remote, 'files', name)), audio, `${name} stays good (${bytes.length} bytes, ${day} run)`)
  }
  writeFileSync(audioBlob, audio)

  // The copying process dies each time: the day falls back to --copy-dest and uploads nothing known.
  for (let i = 0; i < 40; i += 1) put(`assets/p/v3/f${i}`, `file ${i}`)
  assert.equal(run().status, 0)
  const killed = run({ TEST_KILL_RCD: '1' })
  assert.equal(killed.status, 0, killed.stderr)
  assert.match(killed.stderr, /could not copy known content of .*paper-assets inside R2/)
  assert.deepEqual(killed.uploads, [])
  assert(killed.complete)

  put('users/x.nohash', 'no hash in the listing')
  const unknown = run()
  assert.equal(unknown.status, 1)
  assert.match(unknown.stdout, /R2 lists no MD5: x\.nohash/)
  rmSync(at('users/x.nohash'))

  const ledger = at('backup-ledger/files.sqlite')
  for (const suffix of ['-wal', '-shm']) rmSync(ledger + suffix, { force: true })
  writeFileSync(ledger, 'not a database'.repeat(500))
  const broken = run()
  assert.equal(broken.status, 1)
  assert.match(broken.stderr, /did not run to its end \(ledger/)
  assert(!broken.complete)

  const off = run({ EQB_R2_DEDUPE: 'off' })
  assert.equal(off.status, 0, off.stderr)
  assert.deepEqual([...off.limits], [], 'the timetable applies again')
  assert(existsSync(path.join(remote, off.day, 'question-bank.sqlite')), 'databases as they are')
})
