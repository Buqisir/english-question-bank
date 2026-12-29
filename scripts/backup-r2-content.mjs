#!/usr/bin/env node
// BUB-752: content-aware steps of scripts/backup-to-r2.sh. The host reaches R2 through a
// 3.5 MB/s uplink shared with the site, and rclone uploads by path, so one recording under
// ten paths went out ten times.
//
//   seed   --local DIR --remote DEST [--from REMOTE]...   files of DIR missing in DEST are copied
//          inside R2 from an object of the same size and MD5 under --from. Prints what is left to upload.
//          Fails, instead of leaving everything to be uploaded, when the copying process is gone
//          or 50 copies in a row fail.
//   check  --local DIR --remote DEST --match FILE [--resend]   compares every file with the MD5 R2 lists and
//          writes the paths that agree. An object without an MD5 does not agree, nor does a
//          local file named by a sha256 it does not have (published blobs).
//   scan   --local DIR...                                 fills the ledger ahead of time
//
// Ledger (--ledger, SQLite): sha256 and MD5 of each local file by device, inode, size, mtime and
// ctime, so a file is read once however many paths and days it has. A new hard link changes
// ctime and costs one more read. Reading is paced (--read-mib-per-second).
//
// Nothing here replaces an object, with one exception: `check --resend`, for the prefix this run
// itself is writing, sends a file again when R2 holds different bytes and the local file, read
// again, still is what an earlier run recorded. In the shared immutable trees a difference only
// fails the backup: the object there may be the last good copy of a file damaged on this disk.
import { spawn, spawnSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { createReadStream, lstatSync, mkdirSync, readdirSync, realpathSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const mib = 1024 * 1024

export function openLedger(file) {
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  const db = new DatabaseSync(file)
  db.exec(`PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;
    CREATE TABLE IF NOT EXISTS files (device TEXT, inode TEXT, size INTEGER, mtime TEXT, ctime TEXT,
      sha256 TEXT NOT NULL, md5 TEXT NOT NULL, read_at TEXT NOT NULL, PRIMARY KEY (device, inode)) WITHOUT ROWID`)
  const get = db.prepare('SELECT * FROM files WHERE device = ? AND inode = ?')
  const put = db.prepare(`INSERT OR REPLACE INTO files VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
  const drop = db.prepare('DELETE FROM files WHERE device = ? AND inode = ?')
  return { get, put, drop, close: () => db.close() }
}

export function createDigester({ ledger, bytesPerSecond }) {
  const state = { readBytes: 0, readFiles: 0 }
  const identity = stat => [String(stat.dev), String(stat.ino), Number(stat.size), String(stat.mtimeNs), String(stat.ctimeNs)]
  const known = stat => {
    const row = ledger.get.get(String(stat.dev), String(stat.ino))
    return row && [row.device, row.inode, row.size, row.mtime, row.ctime].join() === identity(stat).join() ? row : null
  }
  async function read(file) {
    const before = lstatSync(file, { bigint: true })
    const [sha, md5, started] = [createHash('sha256'), createHash('md5'), performance.now()]
    let bytes = 0
    for await (const chunk of createReadStream(file, { highWaterMark: mib })) {
      sha.update(chunk); md5.update(chunk)
      bytes += chunk.length
      const ahead = bytes / bytesPerSecond * 1000 - (performance.now() - started)
      if (ahead > 20) await sleep(ahead)
    }
    state.readBytes += bytes
    state.readFiles += 1
    const after = lstatSync(file, { bigint: true })
    // Linking or replacing meanwhile: no answer now is better than one for other bytes.
    if (identity(before).join() !== identity(after).join()) return null
    return { sha256: sha.digest('hex'), md5: md5.digest('hex'), stat: after }
  }
  return {
    state,
    known,
    forget: stat => { ledger.drop.run(String(stat.dev), String(stat.ino)) },
    read,
    async digest(file, stat = lstatSync(file, { bigint: true })) {
      const row = known(stat)
      if (row) return row
      const fresh = await read(file)
      if (!fresh) return null
      ledger.put.run(...identity(fresh.stat), fresh.sha256, fresh.md5, new Date().toISOString())
      return fresh
    },
  }
}

export function walk(root, relative = '') {
  let entries
  try { entries = readdirSync(path.join(root, relative), { withFileTypes: true }) } catch (error) {
    if (error.code === 'ENOENT' && relative) return [] // publishing swapped the directory
    throw error
  }
  return entries.flatMap(entry => {
    const name = relative ? `${relative}/${entry.name}` : entry.name
    if (entry.isDirectory()) return name === '.review-upload-parts' ? [] : walk(root, name)
    if (!entry.isFile()) return []
    const stat = lstatSync(path.join(root, name), { bigint: true, throwIfNoEntry: false })
    return stat?.isFile() ? [{ name, stat }] : []
  })
}

/** path -> { size, md5 }. A missing directory is empty; any other failure throws. */
export async function listRemote(remote) {
  const child = spawn('rclone', ['lsjson', '--recursive', '--files-only', '--hash', '--no-modtime', '--no-mimetype', '--fast-list', remote])
  const objects = new Map()
  let errors = ''
  child.stderr.on('data', chunk => { errors = (errors + chunk).slice(-4000) })
  const done = new Promise((resolve, reject) => { child.on('error', reject); child.on('close', resolve) })
  for await (const line of createInterface({ input: child.stdout })) {
    const text = line.replace(/,$/, '')
    if (!text.startsWith('{')) continue
    const { Path, Size, Hashes } = JSON.parse(text)
    objects.set(Path, { size: Size, md5: Hashes?.md5 || Hashes?.MD5 || '' })
  }
  const code = await done
  if (code === 3 || /directory not found/.test(errors)) return new Map()
  if (code !== 0) throw new Error(`rclone lsjson failed (${code}): ${errors.trim().split('\n').at(-1)}`)
  return objects
}

/** One rclone process answers all copies; a process per file would not fit this host. */
export async function startCopier() {
  const port = await new Promise((resolve, reject) => {
    const probe = createServer().once('error', reject).listen(0, '127.0.0.1', () => { const { port: free } = probe.address(); probe.close(() => resolve(free)) })
  })
  const [user, pass] = [randomBytes(12).toString('hex'), randomBytes(24).toString('hex')]
  const child = spawn('rclone', ['rcd', '--rc-addr', `127.0.0.1:${port}`], { stdio: 'ignore', env: { ...process.env, RCLONE_RC_USER: user, RCLONE_RC_PASS: pass } })
  let gone = null
  child.on('error', error => { gone = error }); child.on('close', code => { gone ??= new Error(`rclone rcd ended (${code})`) })
  const call = async (method, body) => {
    if (gone) throw gone
    const response = await fetch(`http://127.0.0.1:${port}/${method}`, { method: 'POST', body: JSON.stringify(body), signal: AbortSignal.timeout(300_000),
      headers: { 'content-type': 'application/json', authorization: `Basic ${Buffer.from(`${user}:${pass}`).toString('base64')}` } })
    const text = await response.text()
    if (!response.ok) throw Object.assign(new Error(`${method}: ${response.status}`), { status: response.status, detail: text.slice(0, 300) })
  }
  for (let attempt = 0; ; attempt += 1) {
    try { await call('rc/noop', {}); break } catch (error) { if (gone || attempt > 100) { child.kill(); throw error } await sleep(100) }
  }
  return { copy: (srcFs, srcRemote, dstFs, dstRemote) => call('operations/copyfile', { srcFs, srcRemote, dstFs, dstRemote }), gone: () => gone, stop: () => child.kill() }
}

export async function seed({ local, remote, from, digester, copier: startWith = startCopier, concurrency = 16, log = console.log }) {
  const present = await listRemote(remote)
  // An object of another size is not missing: leave it alone, `check` reports it.
  const missing = walk(local).filter(({ name }) => !present.has(name))
  const result = { files: missing.length, copied: 0, copiedBytes: 0, failed: 0, left: 0, leftBytes: 0 }
  const leave = ({ stat }) => { result.left += 1; result.leftBytes += Number(stat.size) }
  const sources = new Map() // size:md5 -> { fs, name }
  if (missing.length) for (const fs of from) for (const [name, { size, md5 }] of await listRemote(fs)) if (md5) sources.set(`${size}:${md5}`, { fs, name })
  const queue = []
  for (const file of missing) {
    const digest = sources.size ? await digester.digest(path.join(local, file.name), file.stat).catch(error => { if (error.code === 'ENOENT') return null; throw error }) : null
    const source = digest && sources.get(`${file.stat.size}:${digest.md5}`)
    if (source) queue.push({ ...file, source }); else leave(file)
  }
  if (queue.length) {
    const copier = await startWith()
    let next = 0
    let inARow = 0
    let broken = null
    const worker = async () => {
      while (next < queue.length && !broken) {
        const item = queue[next++]
        let error
        for (let attempt = 1; attempt <= 3; attempt += 1) {
          try { await copier.copy(item.source.fs, item.source.name, remote, item.name); error = null; break } catch (failure) {
            error = failure
            broken ??= copier.gone?.() ?? null
            if (failure.status === 404 || broken) break
            await sleep(1000 * attempt)
          }
        }
        inARow = error ? inARow + 1 : 0
        if (inARow >= 50) broken ??= new Error('50 copies in a row failed')
        if (error) { result.failed += 1; leave(item); if (result.failed <= 5) log(`    not copied inside R2: ${item.name} (${error.message}) ${error.detail ?? ''}`) }
        else { result.copied += 1; result.copiedBytes += Number(item.stat.size) }
      }
    }
    try { await Promise.all(Array.from({ length: concurrency }, worker)) } finally { copier.stop() }
    if (broken) throw new Error(`copying inside R2 stopped after ${result.copied} of ${queue.length} files: ${broken.message}`)
  }
  return result
}

export async function check({ local, remote, digester, upload, log = console.log }) {
  const present = await listRemote(remote)
  const [matched, result] = [[], { files: 0, matched: 0, absent: 0, noHash: 0, unread: 0, resent: 0, localDamaged: 0, bothDamaged: 0, localUnsure: 0, different: 0 }]
  for (const { name, stat } of walk(local)) {
    result.files += 1
    const object = present.get(name)
    if (!object) { result.absent += 1; continue }
    const file = path.join(local, name)
    const named = /^[a-f0-9]{64}$/.exec(path.posix.basename(name))?.[0]
    if (object.size !== Number(stat.size)) {
      const damaged = named && (await digester.read(file).catch(() => null))?.sha256 !== named
      result[damaged ? 'localUnsure' : 'different'] += 1
      log(`    ${damaged ? 'the LOCAL file does not have the content it is named by, and R2 has another size' : 'R2 and the local file differ in size'}: ${name}`)
      continue
    }
    if (!object.md5) { result.noHash += 1; log(`    R2 lists no MD5: ${name}`); continue }
    const recorded = digester.known(stat)
    let digest = recorded
    // A second try: a hard link made during the first read changes ctime.
    for (let attempt = 0; !digest && attempt < 2; attempt += 1) {
      digest = await digester.digest(file).catch(error => { if (error.code !== 'ENOENT') log(`    could not read ${name}: ${error.code}`); return null })
    }
    if (!digest) { result.unread += 1; continue }
    if (named && named !== digest.sha256) {
      // Equal bytes: the file was damaged before its first upload, so R2 has nothing better.
      const both = digest.md5 === object.md5
      result[both ? 'bothDamaged' : 'localDamaged'] += 1
      log(`    the LOCAL file does not have the content it is named by${both ? ', and R2 holds the same bytes' : ''}: ${name}`)
      continue
    }
    if (digest.md5 === object.md5) { matched.push(name); continue }
    const again = await digester.read(file).catch(() => null)
    // Without an earlier record nothing says which of the two is right, today or tomorrow.
    if (!recorded) digester.forget(stat)
    if (!recorded || !again || again.sha256 !== recorded.sha256) {
      result[recorded && again ? 'localUnsure' : 'different'] += 1
      log(`    ${recorded && again ? 'the LOCAL file changed on disk, and R2 does not hold the bytes recorded before' : 'R2 and the local file differ'}: ${name}`)
      continue
    }
    if (upload?.(file, remote, name)) { result.resent += 1; matched.push(name) } else { result.different += 1; log(`    R2 holds other bytes and was not replaced: ${name}`) }
  }
  result.matched = matched.length
  return { result, matched }
}

const uploadAgain = limit => (file, remote, name) => {
  const target = `${remote}/${name}`
  if (spawnSync('rclone', ['copyto', '--ignore-times', ...(limit ? ['--bwlimit', limit] : []), file, target], { stdio: ['ignore', 'ignore', 'inherit'] }).status !== 0) return false
  const listed = spawnSync('rclone', ['md5sum', target], { encoding: 'utf8' })
  const local = spawnSync('md5sum', [file], { encoding: 'utf8' })
  return listed.status === 0 && /^[0-9a-f]{32}/.test(listed.stdout) && listed.stdout.slice(0, 32) === local.stdout.slice(0, 32)
}

async function main() {
  const { values, positionals: [command] } = parseArgs({ allowPositionals: true, options: {
    local: { type: 'string', multiple: true }, remote: { type: 'string' }, from: { type: 'string', multiple: true, default: [] }, match: { type: 'string' },
    ledger: { type: 'string' }, resend: { type: 'boolean' }, bwlimit: { type: 'string' }, 'read-mib-per-second': { type: 'string', default: '40' },
  } })
  const [local] = values.local ?? []
  if (!['seed', 'check', 'scan'].includes(command) || !local || !values.ledger || (command !== 'scan' && !values.remote) || (command === 'check' && !values.match)) {
    throw new Error('Usage: see the head of this file')
  }
  const ledger = openLedger(values.ledger)
  const digester = createDigester({ ledger, bytesPerSecond: Number(values['read-mib-per-second']) * mib })
  try {
    let result
    if (command === 'seed') result = await seed({ local, remote: values.remote, from: values.from, digester })
    else if (command === 'check') {
      const { result: counts, matched } = await check({ local, remote: values.remote, digester, upload: values.resend ? uploadAgain(values.bwlimit) : null })
      writeFileSync(values.match, matched.map(name => `${name}\n`).join(''))
      result = counts
    } else for (const root of values.local) for (const { name, stat } of walk(root)) await digester.digest(path.join(root, name), stat).catch(error => { if (error.code !== 'ENOENT') throw error })
    console.log(JSON.stringify({ command, local, ...result, ...digester.state }))
  } finally { ledger.close() }
}

// realpath: production runs this through the /opt/eqb/current link, where the plain path never matches.
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(error); process.exitCode = 1 })
}
