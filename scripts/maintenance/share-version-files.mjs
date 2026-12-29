#!/usr/bin/env node
// BUB-527: identical files (>= 64 KiB) of one paper's earlier versions become names of one file.
//
//   node scripts/maintenance/share-version-files.mjs --paper <id> --assets <dir> --db <question-bank>
//     --review-db <import-ops> [--apply|--undo --staging <dir> --log <file>]
//
// One paper per run; default is a dry run. Run as the service user (the review lock checks its
// owner). The current version, `latest`, directories starting with `.` and any file with a link
// this run does not know (it could be the current version's) are never touched: a new or removed
// link changes ctime and so drops the validated consumption cache of every version that holds it.
//
// Hashing happens without a lock. Replacing holds only the review leader, never the promotion
// slot (that one survives a killed process and would stop all publishing). Under the lock the
// current version, journals and every file's stat are checked again.
//
// New names are made in --staging/<paper> (same file system, outside the paper tree), so a killed
// run leaves nothing in a version directory; the next run for that paper removes what is left there. Each replacement
// is logged before it happens (--log); `--undo` gives every logged path of the paper its own copy.
import { spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import {
  appendFileSync, chmodSync, closeSync, constants, copyFileSync, createReadStream, existsSync, linkSync, lstatSync, mkdirSync, openSync,
  readdirSync, readFileSync, realpathSync, renameSync, rmSync, statfsSync, unlinkSync, utimesSync,
} from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'

export const MIN_BYTES = 64 * 1024
const stamp = stat => [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs, stat.mode, stat.nlink].join(':')
const refuse = reason => Object.assign(new Error(reason), { refused: true })

function walk(directory, relative = '') {
  return readdirSync(path.join(directory, relative), { withFileTypes: true }).flatMap(entry => {
    const name = path.join(relative, entry.name)
    if (entry.isDirectory()) return walk(directory, name)
    if (!entry.isFile()) throw refuse(`not a regular file: ${name}`)
    return [name]
  }).sort()
}

async function hashFile(file) {
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW)
  const hash = createHash('sha256')
  try { for await (const chunk of createReadStream(null, { fd, autoClose: false, highWaterMark: 1024 * 1024 })) hash.update(chunk) } finally { closeSync(fd) }
  return hash.digest('hex')
}

/** One JSON line per call. A line cut off by a crash stays alone and is skipped by readLog. */
export function appendLog(file, entry) {
  const torn = existsSync(file) && lstatSync(file).size > 0 && !readFileSync(file).subarray(-1).equals(Buffer.from('\n'))
  appendFileSync(file, `${torn ? '\n' : ''}${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`, { mode: 0o600, flush: true })
}

function readLog(file) {
  return readFileSync(file, 'utf8').split('\n').flatMap(line => {
    try { return line ? [JSON.parse(line)] : [] } catch { return [] } // written before the replacement, which then never happened
  })
}

/** Every path of a version directory with its stat: what the consumption cache compares. */
export function fingerprint(directory) {
  return walk(directory).map(name => {
    const stat = lstatSync(path.join(directory, name), { bigint: true })
    return [name, stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join('\0')
  }).join('\n')
}

export async function contents(directory) {
  const result = {}
  for (const name of walk(directory)) result[name] = await hashFile(path.join(directory, name))
  return result
}

function readState(db, paperDir, paperId) {
  const rows = db.prepare('SELECT version_name, is_current FROM canonical_paper_publications WHERE paper_id = ?').all(paperId)
  const current = rows.filter(row => row.is_current === 1).map(row => row.version_name)
  if (current.length !== 1) throw refuse(`${current.length} current versions`)
  // A rollback keeps the directory it replaced; anything else hidden is work in progress.
  const hidden = readdirSync(paperDir).find(name => name.startsWith('.') && name !== '.rollback-backups')
  if (hidden) throw refuse(`unfinished publication: ${hidden}`)
  const names = readdirSync(path.join(paperDir, 'versions'))
  const known = new Set(rows.map(row => row.version_name))
  const unknown = names.find(name => !known.has(name))
  if (unknown) throw refuse(`unregistered version directory: ${unknown}`)
  return { current: current[0], earlier: names.filter(name => name !== current[0]).sort((a, b) => b.slice(1) - a.slice(1)) }
}

const currentInodes = plan => new Set(walk(path.join(plan.versionsDir, plan.current))
  .map(name => lstatSync(path.join(plan.versionsDir, plan.current, name), { bigint: true }).ino))

/** Second names a killed run made; the files keep their real names in the versions. */
export function clearStaging(staging, plan) {
  const live = currentInodes(plan)
  for (const name of readdirSync(staging)) {
    const file = path.join(staging, name)
    if (!/^share-[0-9a-f-]{36}$/.test(name)) throw refuse(`not ours in staging: ${name}`)
    if (live.has(lstatSync(file, { bigint: true }).ino)) throw refuse(`the current version holds the file left in staging: ${name}`)
    unlinkSync(file)
  }
}

function assertNoUnfinishedPromotion(reviewDb) {
  const { count } = reviewDb.prepare(`SELECT COUNT(*) AS count FROM import_review_promotion_operations
    WHERE state IN ('reserved', 'running', 'unknown')`).get()
  if (count) throw refuse('a publication has no final result')
}

/** A new link changes ctime; the daily backup fails when over 500 old files look newly written. */
export function backupWindow(now = new Date(), unitState = spawnSync('systemctl', ['is-active', 'eqb-paper-backup.service'], { encoding: 'utf8' }).stdout?.trim()) {
  const time = now.toLocaleTimeString('en-GB', { timeZone: 'America/Los_Angeles', hour: '2-digit', minute: '2-digit' })
  if (time >= '11:15' && time < '12:00') return 'the daily backup is about to start'
  return ['inactive', 'failed'].includes(unitState) ? null : `the backup service is ${unitState || 'not readable'}`
}

export async function planPaper({ db, assetsDir, paperId }) {
  const paperDir = path.join(assetsDir, paperId)
  const versionsDir = path.join(paperDir, 'versions')
  const { current, earlier } = readState(db, paperDir, paperId)
  const files = earlier.flatMap(version => walk(path.join(versionsDir, version))
    .map(name => ({ version, file: path.join(versionsDir, version, name) })))
    .map(entry => ({ ...entry, stat: lstatSync(entry.file, { bigint: true }) }))
    .filter(entry => entry.stat.size >= BigInt(MIN_BYTES))
  const names = Map.groupBy(files, entry => entry.stat.ino)
  const own = files.filter(entry => BigInt(names.get(entry.stat.ino).length) === entry.stat.nlink)
  const groups = new Map()
  for (const sameSize of Map.groupBy(own, entry => entry.stat.size).values()) {
    if (new Set(sameSize.map(entry => entry.stat.ino)).size < 2) continue
    const hashes = new Map()
    for (const entry of sameSize) {
      if (!hashes.has(entry.stat.ino)) hashes.set(entry.stat.ino, await hashFile(entry.file))
      entry.sha256 = hashes.get(entry.stat.ino)
      const key = [entry.sha256, entry.stat.uid, entry.stat.gid].join(':')
      groups.set(key, [...(groups.get(key) ?? []), entry])
    }
  }
  const replacements = []
  for (const group of groups.values()) {
    // `earlier` is newest first, so equal link counts keep the newest version's file.
    const source = group.reduce((best, entry) => (entry.stat.nlink > best.stat.nlink ? entry : best))
    for (const entry of group) if (entry.stat.ino !== source.stat.ino) replacements.push({ source, target: entry })
  }
  const freed = new Map(replacements.map(({ target }) => [target.stat.ino, Number(target.stat.blocks) * 512]))
  return { paperId, paperDir, versionsDir, current, earlier, replacements, skippedLinked: files.length - own.length,
    bytes: [...freed.values()].reduce((sum, bytes) => sum + bytes, 0) }
}

function withReviewLeader(plan, { db, reviewDb, acquireLeader, busy, blocked }, work) {
  const held = acquireLeader()
  if (!held) throw refuse('the review lock is taken')
  const started = performance.now()
  try {
    const reason = blocked() // again: hashing a large paper takes minutes
    if (reason) throw refuse(reason)
    if (busy()) throw refuse('a review or publication is running')
    assertNoUnfinishedPromotion(reviewDb)
    const now = readState(db, plan.paperDir, plan.paperId)
    if (now.current !== plan.current || now.earlier.join() !== plan.earlier.join()) throw refuse('versions changed since the plan')
    const replaced = work()
    return { replaced, lockMs: Math.round(performance.now() - started) }
  } finally { held.release() }
}

export function applyPlan(plan, context) {
  const { staging, log, beforeReplace = () => {} } = context
  return withReviewLeader(plan, context, () => {
    const involved = new Map(plan.replacements.flatMap(({ source, target }) => [source, target]).map(entry => [entry.file, entry.stat]))
    for (const [file, stat] of involved) {
      const actual = lstatSync(file, { bigint: true })
      if (stamp(actual) !== stamp(stat)) throw refuse(`changed since the plan: ${file}`)
    }
    for (const { source, target } of plan.replacements) {
      const temporary = path.join(staging, `share-${randomUUID()}`)
      log({ paperId: plan.paperId, path: path.relative(plan.versionsDir, target.file), source: path.relative(plan.versionsDir, source.file),
        sha256: target.sha256, mode: Number(target.stat.mode & 0o777n).toString(8), mtimeNs: String(target.stat.mtimeNs) })
      chmodSync(source.file, 0o400) // before it is shared: a write in place would reach every version
      linkSync(source.file, temporary)
      try {
        beforeReplace(target)
        if (lstatSync(temporary, { bigint: true }).ino !== source.stat.ino) throw refuse(`changed: ${source.file}`)
        renameSync(temporary, target.file)
      } catch (error) { unlinkSync(temporary); throw error }
    }
    return plan.replacements.length
  })
}

/**
 * Gives each logged path its own copy again, with its old mode and time (within 2 ms). A path whose
 * file the current version has come to hold stays shared: unlinking it would change that ctime.
 */
export async function undoPaper(plan, context) {
  const logged = new Map(readLog(context.logFile)
    .filter(entry => entry.paperId === plan.paperId && plan.earlier.includes(entry.path.split('/')[0])).reverse().map(entry => [entry.path, entry]))
  const entries = [...logged.values()].filter(entry => lstatSync(path.join(plan.versionsDir, entry.path)).nlink > 1)
  for (const entry of entries) {
    entry.copy = path.join(context.staging, `share-${randomUUID()}`)
    copyFileSync(path.join(plan.versionsDir, entry.path), entry.copy, constants.COPYFILE_EXCL)
    if (await hashFile(entry.copy) !== entry.sha256) throw new Error(`Content differs from the log: ${entry.path}`)
    const time = Number(BigInt(entry.mtimeNs) / 1000000n) / 1000
    chmodSync(entry.copy, 0o600)
    utimesSync(entry.copy, time, time)
    chmodSync(entry.copy, Number.parseInt(entry.mode, 8))
  }
  return withReviewLeader(plan, context, () => {
    const live = currentInodes(plan)
    const free = entries.filter(entry => !live.has(lstatSync(path.join(plan.versionsDir, entry.path), { bigint: true }).ino))
    for (const entry of free) renameSync(entry.copy, path.join(plan.versionsDir, entry.path))
    for (const entry of entries) rmSync(entry.copy, { force: true })
    return free.length
  })
}

async function main() {
  const { values } = parseArgs({ options: {
    paper: { type: 'string' }, assets: { type: 'string' }, db: { type: 'string' }, 'review-db': { type: 'string' },
    staging: { type: 'string' }, log: { type: 'string' }, cache: { type: 'string' }, apply: { type: 'boolean' }, undo: { type: 'boolean' },
    app: { type: 'string', default: path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..') },
  } })
  const write = values.apply || values.undo
  if (!/^[a-z0-9][a-z0-9-]*$/.test(values.paper ?? '') || !values.assets || !values.db || !values['review-db']
    || (values.apply && values.undo) || (write && !(values.log && values.staging))) throw new Error('Usage: see the head of this file')
  if (write) {
    const reason = backupWindow()
    if (reason) throw refuse(reason)
    const { bavail, bsize } = statfsSync(values.assets)
    if (values.undo && bavail * bsize < 6 * 2 ** 30) throw refuse('less than 6 GiB is free')
    if (lstatSync(values.staging).dev !== lstatSync(values.assets).dev) throw refuse('staging is on another file system')
    values.staging = path.join(values.staging, values.paper)
    mkdirSync(values.staging, { recursive: true, mode: 0o700 })
  }
  const db = new DatabaseSync(values.db, { readOnly: true })
  const reviewDb = new DatabaseSync(values['review-db'], { readOnly: true })
  try {
    const makePlan = () => planPaper({ db, assetsDir: values.assets, paperId: values.paper })
    let plan = await makePlan()
    if (write && readdirSync(values.staging).length) { clearStaging(values.staging, plan); plan = await makePlan() }
    const summary = { paperId: plan.paperId, current: plan.current, earlier: plan.earlier, files: plan.replacements.length,
      bytes: plan.bytes, skippedLinked: plan.skippedLinked,
      cached: values.cache && plan.earlier.filter(version => existsSync(path.join(values.cache, values.paper, version))) }
    if (!write) { console.log(JSON.stringify({ mode: 'dry-run', ...summary })); return }
    const directory = version => path.join(plan.versionsDir, version)
    const currentBefore = fingerprint(directory(plan.current))
    const allContents = async () => JSON.stringify(await Promise.all(plan.earlier.map(version => contents(directory(version)))))
    const before = await allContents()
    const scheduling = await import(pathToFileURL(path.join(values.app, 'server/import-review/reviewCompatibilityScheduling.mjs')))
    const context = { db, reviewDb, staging: values.staging, logFile: values.log, blocked: backupWindow,
      acquireLeader: scheduling.acquireReviewCompatibilityLeader, busy: scheduling.reviewCompatibilityBusy,
      log: entry => appendLog(values.log, entry) }
    const result = values.undo ? await undoPaper(plan, context) : applyPlan(plan, context)
    const contentsSame = await allContents() === before
    const currentUntouched = fingerprint(directory(plan.current)) === currentBefore
    console.log(JSON.stringify({ mode: values.undo ? 'undo' : 'apply', ...summary, ...result, contentsSame, currentUntouched }))
    if (!contentsSame || !currentUntouched) process.exitCode = 1
  } finally { db.close(); reviewDb.close() }
}

// realpath: production runs this through the /opt/eqb/current link, where the plain path never matches.
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(error.refused ? `refused: ${error.message}` : error); process.exitCode = error.refused ? 3 : 1 })
}
