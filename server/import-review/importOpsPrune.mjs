// BUB-378: reclaim disk held by superseded Review revisions and by blobs that
// nothing references any more. Owner 2026-12-07: the server need not keep
// historical revision products; latest revisions and published papers stay.
//
// Design (see the BUB-378 plan doc):
// - Revision directories follow a retention rule read from the database
//   (restic forget style): superseded, not latest, not shipping-guarded, never
//   in a promotion, no open issue, superseded for >= revisionGraceDays.
// - Blobs follow mark-and-sweep (Docker Distribution / Nix style). Roots are
//   every sha256 that a kept revision (files, manifest, approval, preview,
//   sealed-publication/manifest.json), any other import-ops table or any table
//   of the main database mentions. A blob is swept only after blobGraceDays
//   without change (git gc.pruneExpire / GitLab online GC delay) and only if
//   the roots, recomputed just before deletion, still do not mention it.
// - Deletion records the revision as pruned in the database first, then
//   renames the directory into a trash directory and removes it. Bytes are
//   reported per inode, so hard links shared with kept files count as kept.
// - One exclusive lock file serializes the CLI and the in-service daily job.
import {
  closeSync, constants, existsSync, lstatSync, mkdirSync, openSync, readFileSync,
  readdirSync, renameSync, rmSync, statfsSync, unlinkSync, writeSync,
} from 'node:fs'
import { createHash, randomUUID } from 'node:crypto'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { classifyReviewFile } from '../../shared/import-storage/reviewFileRegistry.mjs'
import { reviewFileMayRestCompressed } from './reviewFileAtRest.mjs'

export const PRUNE_DEFAULTS = Object.freeze({ revisionGraceDays: 7, blobGraceDays: 14, orphanGraceDays: 14 })
export const PRUNE_LOCK_FILE = '.prune.lock'
export const PRUNE_TRASH_DIR = '.pruned-trash'
export const PRUNE_POLICY_FILE = '.prune-policy.json'
const DAY = 86400000
const LOCK_STALE_MS = 12 * 60 * 60 * 1000
const REVISION_DIR = /^rev-[a-f0-9-]{36}$/
const SHA = /sha256:([0-9a-f]{64})/g
const BLOB_KEY = /^[0-9a-f]{64}$/

function pruneError(code, message) {
  return Object.assign(new Error(message), { code })
}

function* walkFiles(directory) {
  let entries
  try { entries = readdirSync(directory, { withFileTypes: true }) } catch (error) {
    if (error.code === 'ENOENT') return
    throw error
  }
  for (const entry of entries) {
    const full = path.join(directory, entry.name)
    if (entry.isDirectory()) yield* walkFiles(full)
    else if (entry.isFile()) yield full
  }
}

function openReadOnly(dbPath) {
  if (!existsSync(dbPath)) return null
  const db = new DatabaseSync(dbPath, { readOnly: true })
  db.exec('PRAGMA busy_timeout=5000')
  return db
}

function tableNames(db) {
  return db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`).all().map(row => row.name)
}

// Short statements only. Each SELECT finishes before the next starts, so the
// SHARED lock is held for one small batch at a time and the service's writers
// (busy_timeout 0, rollback journal) are not starved by a long scan. A pause
// between batches keeps the duty cycle low.
const BATCH_MAX_ROWS = 500
const BATCH_TARGET_BYTES = 4 * 1024 * 1024
const BATCH_PAUSE_MS = 10
const pause = new Int32Array(new SharedArrayBuffer(4))
// A value this large is never materialized as one JS string: it arrives as a
// ChunkedValue read in CHUNK_BYTES pieces (substr over its bytes), so one big
// row cannot exhaust the 384 MB heap of the daily pass.
const LARGE_VALUE_BYTES = 8 * 1024 * 1024
const CHUNK_BYTES = 8 * 1024 * 1024
// sha256 hex is 64 ASCII bytes; consecutive chunks overlap so a digest split by
// a chunk edge is still seen whole.
const CHUNK_OVERLAP = 128
const quoteName = name => `"${String(name).replaceAll('"', '""')}"`

class ChunkedValue {
  constructor(read, byteLength) { this.read = read; this.byteLength = byteLength }
  * chunks() {
    for (let start = 0; start < this.byteLength; start += CHUNK_BYTES) {
      const end = Math.min(this.byteLength, start + CHUNK_BYTES + CHUNK_OVERLAP)
      // latin1 keeps one char per byte; the hex digests we look for are ASCII.
      yield Buffer.from(this.read(start, end - start)).toString('latin1')
    }
  }
}

// `sql` selects from one table aliased t and ends in a WHERE clause. Rows go to
// `callback` one batch at a time. A first pass reads only each row's byte size
// (octet_length), so a batch is sized by bytes before any value is loaded; a
// value over LARGE_VALUE_BYTES is passed as a ChunkedValue. Pages by rowid, or
// by OFFSET for WITHOUT ROWID tables.
export function forEachRow(db, sql, params, callback, { pauseMs = BATCH_PAUSE_MS } = {}) {
  let byRowid = true
  try { db.prepare(`${sql} AND t.rowid > ? ORDER BY t.rowid LIMIT 1`) } catch { byRowid = false }
  const names = db.prepare(sql).columns().map(column => column.name)
  const inner = byRowid ? sql.replace(/^SELECT /, 'SELECT t.rowid AS __key, ') : sql
  const sizeList = names.map(name => `coalesce(octet_length(${quoteName(name)}), 0)`).join(', ')
  // LIMIT stays outside the subquery: inside, SQLite reads the 500 rows whole to hand them out, and only then their
  // sizes (31 MB instead of 2 for 60 KB rows), all under one lock (BUB-763).
  const sizesSql = byRowid
    ? `SELECT __key, ${sizeList} FROM (${inner}) WHERE __key > ? ORDER BY __key LIMIT ?`
    : `SELECT ${sizeList} FROM (${inner}) LIMIT ? OFFSET ?`
  const rowsSql = byRowid
    ? `SELECT * FROM (${inner} AND t.rowid >= ? AND t.rowid <= ? ORDER BY t.rowid)`
    : `SELECT * FROM (${inner} LIMIT ? OFFSET ?)`
  const pick = (selectList, key) => byRowid
    ? db.prepare(`SELECT ${selectList} FROM (${inner} AND t.rowid = ?)`).get(...params, key)
    : db.prepare(`SELECT ${selectList} FROM (${inner} LIMIT 1 OFFSET ?)`).get(...params, key)
  const wait = () => { if (pauseMs > 0) Atomics.wait(pause, 0, 0, pauseMs) }

  const emitLarge = (key, sizes) => {
    const row = {}
    names.forEach((name, index) => {
      if (sizes[index] <= LARGE_VALUE_BYTES) { row[name] = pick(quoteName(name), key)[name]; return }
      // substr is 1-based over the value's bytes.
      const sql = byRowid
        ? `SELECT substr(CAST(${quoteName(name)} AS BLOB), ?, ?) AS piece FROM (${inner} AND t.rowid = ?)`
        : `SELECT substr(CAST(${quoteName(name)} AS BLOB), ?, ?) AS piece FROM (${inner} LIMIT 1 OFFSET ?)`
      row[name] = new ChunkedValue((start, length) =>
        db.prepare(sql).get(start + 1, length, ...params, key)?.piece ?? new Uint8Array(0), sizes[index])
    })
    callback(row)
  }

  let last = -Infinity
  let offset = 0
  for (;;) {
    const sizeRows = byRowid
      ? db.prepare(sizesSql).all(...params, last, BATCH_MAX_ROWS)
      : db.prepare(sizesSql).all(...params, BATCH_MAX_ROWS, offset)
    const entries = sizeRows.map((row, index) => {
      const values = Object.values(row)
      const key = byRowid ? values.shift() : offset + index
      return { key, sizes: values, bytes: values.reduce((sum, value) => sum + value, 0) }
    })
    // Group consecutive small rows up to BATCH_TARGET_BYTES; a row with any
    // large value is read on its own.
    let group = []
    let groupBytes = 0
    const flush = () => {
      if (!group.length) return
      const first = group[0].key
      const rows = byRowid
        ? db.prepare(rowsSql).all(...params, first, group.at(-1).key)
        : db.prepare(rowsSql).all(...params, group.length, first)
      for (const row of rows) { delete row.__key; callback(row) }
      group = []
      groupBytes = 0
      wait()
    }
    for (const entry of entries) {
      if (entry.sizes.some(size => size > LARGE_VALUE_BYTES)) {
        flush()
        emitLarge(entry.key, entry.sizes)
        wait()
        continue
      }
      if (group.length && groupBytes + entry.bytes > BATCH_TARGET_BYTES) flush()
      group.push(entry)
      groupBytes += entry.bytes
    }
    flush()
    if (byRowid && entries.length) last = entries.at(-1).key
    offset += entries.length
    if (entries.length < BATCH_MAX_ROWS) return
    wait()
  }
}

function markText(marks, value) {
  if (value instanceof ChunkedValue) {
    for (const chunk of value.chunks()) markText(marks, chunk)
    return
  }
  if (typeof value !== 'string') return
  // A regex match is a slice that keeps its whole source string alive. Copy the
  // 64 hex chars so a kept mark does not pin a multi-MB row in the heap.
  for (const match of value.matchAll(SHA)) marks.add(Buffer.from(match[1], 'latin1').toString('latin1'))
}

// ---- lock -----------------------------------------------------------------

function processAlive(pid) {
  try { process.kill(pid, 0); return true } catch (error) { return error.code === 'EPERM' }
}

// reclaimStale: a run that will delete may take over a lock whose writer died
// or that is older than LOCK_STALE_MS. A dry run passes false, so it only ever
// creates and removes its own lock, and stops on any lock it finds.
export function acquirePruneLock(filesRoot, { owner = 'cli', reclaimStale = true } = {}) {
  const lockPath = path.join(filesRoot, PRUNE_LOCK_FILE)
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const fd = openSync(lockPath, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600)
      const content = JSON.stringify({ pid: process.pid, owner, at: new Date().toISOString(), token: randomUUID() })
      writeSync(fd, content)
      closeSync(fd)
      let released = false
      return () => {
        if (released) return
        released = true
        // Remove the lock only while it is still ours: another run may have taken
        // it over as stale, and its lock must stay.
        let current
        try { current = readFileSync(lockPath, 'utf8') } catch (error) { if (error.code === 'ENOENT') return; throw error }
        if (current !== content) return
        try { unlinkSync(lockPath) } catch (error) { if (error.code !== 'ENOENT') throw error }
      }
    } catch (error) {
      if (error.code !== 'EEXIST') throw error
      let holder = null
      try { holder = JSON.parse(readFileSync(lockPath, 'utf8')) } catch { /* partial write: treat as held */ }
      // Only a lock whose writer is gone on this host is stale.
      // A pid can be reused, so a lock older than LOCK_STALE_MS is stale too.
      const expired = Date.parse(holder?.at) < Date.now() - LOCK_STALE_MS
      if (reclaimStale && attempt === 0 && Number.isInteger(holder?.pid) && (!processAlive(holder.pid) || expired)) {
        try { unlinkSync(lockPath) } catch (unlinkError) { if (unlinkError.code !== 'ENOENT') throw unlinkError }
        continue
      }
      throw pruneError('IMPORT_OPS_PRUNE_LOCKED', `Another prune holds ${lockPath}${holder ? ` (pid ${holder.pid}, ${holder.owner}, since ${holder.at})` : ''}`)
    }
  }
  throw pruneError('IMPORT_OPS_PRUNE_LOCKED', `Another prune holds ${lockPath}`)
}

// The service's daily pass runs the CLI as a child. A child killed by a
// restart (SIGTERM/SIGKILL) or by the heap cap cannot remove its own lock, so
// the service removes a lock only when it names that child's pid (after the
// child ended) or, at startup, a 'service' lock whose pid is gone. Any other
// lock (a CLI run, a live process) is left alone. Returns true when removed.
export function removeServiceLock(filesRoot, { pid = null } = {}) {
  const lockPath = path.join(filesRoot, PRUNE_LOCK_FILE)
  let holder
  try { holder = JSON.parse(readFileSync(lockPath, 'utf8')) } catch { return false }
  if (holder?.owner !== 'service' || !Number.isInteger(holder.pid)) return false
  if (pid == null ? processAlive(holder.pid) : holder.pid !== pid) return false
  try { unlinkSync(lockPath) } catch (error) { if (error.code !== 'ENOENT') throw error; return false }
  return true
}

export function pruneFilesRoot(rootDir, env = process.env) {
  return env.QUESTION_BANK_IMPORT_OPS_ROOT || path.join(rootDir, 'data/import-ops/files')
}

// ---- retention ----------------------------------------------------------------

const KEEP_SQL = `
  SELECT r.id, r.paper_id AS paperId, r.state, r.updated_at AS updatedAt,
    CASE
      WHEN p.latest_revision_id = r.id THEN 'latest'
      WHEN r.state <> 'superseded' THEN 'state_' || r.state
      WHEN EXISTS (SELECT 1 FROM import_review_shipping_guards g WHERE g.revision_id = r.id) THEN 'shipping_guard'
      WHEN EXISTS (SELECT 1 FROM import_review_promotions m WHERE m.revision_id = r.id) THEN 'promotion'
      WHEN EXISTS (SELECT 1 FROM import_review_publication_requests q WHERE q.revision_id = r.id
        AND q.state IN ('pending', 'granted')) THEN 'publication_request'
      WHEN EXISTS (SELECT 1 FROM import_review_issues i WHERE (i.revision_id = r.id OR i.resolution_revision_id = r.id)
        AND i.state IN ('open', 'fixed_pending_review')) THEN 'open_issue'
      ELSE NULL
    END AS keepReason
  FROM import_review_revisions r JOIN import_review_papers p ON p.paper_id = r.paper_id`

// An upload that names a revision as its base still reads its files at
// finalize. Few uploads are open, so this is one short query.
function uploadBases(db) {
  return new Set(db.prepare(`SELECT json_extract(manifest_json, '$.expectedBaseRevisionId') AS a,
      json_extract(manifest_json, '$.confirmationRevision.baseRevisionId') AS b
    FROM import_review_revisions WHERE state = 'uploading'`).all().flatMap(row => [row.a, row.b]).filter(Boolean))
}

function revisionDecision(row, now, revisionGraceDays, bases = new Set()) {
  if (row.keepReason) return row.keepReason
  if (bases.has(row.id)) return 'base_of_upload'
  const updated = Date.parse(row.updatedAt)
  if (!Number.isFinite(updated) || now - updated < revisionGraceDays * DAY) return 'grace'
  return null
}

function prunedIds(db) {
  const exists = db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'import_review_pruned_revisions'`).get()
  return new Set(exists ? db.prepare('SELECT revision_id FROM import_review_pruned_revisions').all().map(row => row.revision_id) : [])
}

// A PDF upgrade pack is one row that names its manifest; the PDFs are named only inside that manifest, itself a blob
// (BUB-766). Every row counts, also of an earlier publication: a later one may still serve its pack.
function markPackFiles(marks, db, blobRoot) {
  if (!tableNames(db).includes('paper_pdf_upgrade_packs')) return 0
  let missing = 0
  for (const { manifest_sha256: digest } of db.prepare('SELECT DISTINCT manifest_sha256 FROM paper_pdf_upgrade_packs').all()) {
    markText(marks, digest)
    try {
      const bytes = readFileSync(path.join(blobRoot, 'eqb-blobs', 'v1', 'sha256', digest.slice('sha256:'.length)))
      if (`sha256:${createHash('sha256').update(bytes).digest('hex')}` !== digest) throw new Error('its bytes are not the ones recorded')
      markText(marks, bytes.toString('utf8'))
    } catch (error) {
      // No manifest, no pack anyone could be served: counted, so that a loss is seen. Anything else unreadable stops the sweep.
      if (error.code !== 'ENOENT') throw Object.assign(error, { message: `PDF pack manifest ${digest}: ${error.message}` })
      missing += 1
    }
  }
  return missing
}

// Roots for the blob sweep. Revisions listed in `deleting` are treated as gone.
export function collectBlobRoots({ opsDbPath, mainDbPaths = [], filesRoot, blobRoot = null, deleting = new Set() }) {
  const marks = new Set()
  const ops = openReadOnly(opsDbPath)
  if (!ops) throw pruneError('IMPORT_OPS_PRUNE_DB_MISSING', `Review database is missing: ${opsDbPath}`)
  const kept = new Set()
  try {
    const pruned = prunedIds(ops)
    for (const row of ops.prepare(`SELECT id FROM import_review_revisions`).all()) {
      if (!deleting.has(row.id) && !pruned.has(row.id)) kept.add(row.id)
    }
    forEachRow(ops, `SELECT t.id, t.manifest_json, t.approval_receipt_json FROM import_review_revisions t WHERE 1`, [], row => {
      if (!kept.has(row.id)) return
      markText(marks, row.manifest_json); markText(marks, row.approval_receipt_json)
    })
    forEachRow(ops, `SELECT t.revision_id, t.payload_json, t.sealed_publication_manifest_digest FROM import_review_product_previews t WHERE 1`, [], row => {
      if (!kept.has(row.revision_id)) return
      markText(marks, row.payload_json); markText(marks, row.sealed_publication_manifest_digest)
    })
    forEachRow(ops, 'SELECT t.revision_id, t.sha256 FROM import_review_files t WHERE 1', [], row => {
      if (kept.has(row.revision_id)) markText(marks, row.sha256)
    })
    const revisionTables = new Set(['import_review_revisions', 'import_review_files', 'import_review_product_previews'])
    for (const name of tableNames(ops)) {
      if (revisionTables.has(name)) continue
      forEachRow(ops, `SELECT t.* FROM "${name.replaceAll('"', '""')}" t WHERE 1`, [], row => {
        for (const value of Object.values(row)) markText(marks, value)
      })
    }
  } finally { ops.close() }
  // Sealed publication files are not rows of import_review_files; their
  // manifest lives in the kept revision directory.
  let sealedManifests = 0
  for (const id of kept) {
    const manifest = path.join(filesRoot, id, 'sealed-publication', 'manifest.json')
    let text
    try { text = readFileSync(manifest, 'utf8') } catch (error) {
      if (error.code === 'ENOENT' || error.code === 'ENOTDIR') continue
      throw error
    }
    markText(marks, text)
    sealedManifests += 1
  }
  let missingPackManifests = 0
  for (const dbPath of mainDbPaths) {
    const db = openReadOnly(dbPath)
    if (!db) throw pruneError('IMPORT_OPS_PRUNE_DB_MISSING', `Main database is missing: ${dbPath}`)
    try {
      for (const name of tableNames(db)) {
        forEachRow(db, `SELECT t.* FROM "${name.replaceAll('"', '""')}" t WHERE 1`, [], row => {
          for (const value of Object.values(row)) markText(marks, value)
        })
      }
      if (blobRoot) missingPackManifests += markPackFiles(marks, db, blobRoot)
    } finally { db.close() }
  }
  return { marks, keptRevisions: kept.size, sealedManifests, missingPackManifests }
}

/**
 * Digests some record names other than a revision's own file list or manifest:
 * publish receipts, approval receipts, previews, ops rows and every main
 * database row. A blob such a digest names is formal storage, not only an
 * upload dedupe link (storage step 3 keeps it).
 */
export function collectRecordedBlobDigests({ opsDbPath, mainDbPaths = [] }) {
  const marks = new Set()
  const ops = openReadOnly(opsDbPath)
  if (!ops) throw pruneError('IMPORT_OPS_PRUNE_DB_MISSING', `Review database is missing: ${opsDbPath}`)
  try {
    forEachRow(ops, 'SELECT t.id, t.approval_receipt_json FROM import_review_revisions t WHERE 1', [], row => {
      markText(marks, row.approval_receipt_json)
    })
    for (const name of tableNames(ops)) {
      // A revision's own inventories (file rows, manifest, review subject) list
      // every file it holds; they are not formal-storage records.
      if (['import_review_revisions', 'import_review_files', 'review_subject'].includes(name)) continue
      forEachRow(ops, `SELECT t.* FROM "${name.replaceAll('"', '""')}" t WHERE 1`, [], row => {
        for (const value of Object.values(row)) markText(marks, value)
      })
    }
  } finally { ops.close() }
  for (const dbPath of mainDbPaths) {
    const db = openReadOnly(dbPath)
    if (!db) throw pruneError('IMPORT_OPS_PRUNE_DB_MISSING', `Main database is missing: ${dbPath}`)
    try {
      for (const name of tableNames(db)) {
        forEachRow(db, `SELECT t.* FROM "${name.replaceAll('"', '""')}" t WHERE 1`, [], row => {
          for (const value of Object.values(row)) markText(marks, value)
        })
      }
    } finally { db.close() }
  }
  return marks
}

// ---- plan -------------------------------------------------------------------

function addInode(inodes, stat, group) {
  const key = `${stat.dev}:${stat.ino}`
  const node = inodes.get(key) || { size: stat.size, blocks: stat.blocks * 512, nlink: stat.nlink, links: new Map() }
  node.links.set(group, (node.links.get(group) || 0) + 1)
  inodes.set(key, node)
}

function diskUsage(target) {
  try {
    const stat = statfsSync(target)
    return { totalBytes: stat.blocks * stat.bsize, freeBytes: stat.bavail * stat.bsize }
  } catch { return null }
}

export function planImportOpsPrune({
  opsDbPath, mainDbPaths = [], filesRoot, blobRoot = null, now = Date.now(),
  revisionGraceDays = PRUNE_DEFAULTS.revisionGraceDays, blobGraceDays = PRUNE_DEFAULTS.blobGraceDays,
  orphanGraceDays = PRUNE_DEFAULTS.orphanGraceDays, includeOrphans = false, includeBlobs = true,
}) {
  const ops = openReadOnly(opsDbPath)
  if (!ops) throw pruneError('IMPORT_OPS_PRUNE_DB_MISSING', `Review database is missing: ${opsDbPath}`)
  const rows = new Map()
  let pruned
  let bases
  try {
    pruned = prunedIds(ops)
    bases = uploadBases(ops)
    for (const row of ops.prepare(KEEP_SQL).all()) rows.set(row.id, row)
  } finally { ops.close() }

  const keptByReason = {}
  const storage = { counted: new Set(), byCategory: {} }
  const revisions = []
  const orphans = []
  const inodes = new Map()
  const directories = existsSync(filesRoot) ? readdirSync(filesRoot, { withFileTypes: true }) : []
  for (const entry of directories) {
    if (!entry.isDirectory() || !REVISION_DIR.test(entry.name)) continue
    const directory = path.join(filesRoot, entry.name)
    const row = rows.get(entry.name)
    let group
    let reason
    if (!row) {
      const age = now - lstatSync(directory).mtimeMs
      reason = pruned.has(entry.name) ? null : (!includeOrphans ? 'orphan_not_requested' : age < orphanGraceDays * DAY ? 'orphan_grace' : null)
      group = reason ? 'keep' : 'orphan'
      if (!reason) orphans.push({ id: entry.name, directory })
    } else {
      reason = pruned.has(entry.name) ? null : revisionDecision(row, now, revisionGraceDays, bases)
      group = reason ? 'keep' : 'revision'
      if (!reason) revisions.push({ id: row.id, paperId: row.paperId, updatedAt: row.updatedAt, directory })
    }
    if (reason) keptByReason[reason] = (keptByReason[reason] || 0) + 1
    for (const file of walkFiles(directory)) {
      const stat = lstatSync(file)
      addInode(inodes, stat, group)
      if (group === 'keep') countStorage(storage, stat, path.relative(directory, file))
    }
  }
  // Everything else under filesRoot (source intakes, upload parts) holds its links.
  for (const entry of directories) {
    if (entry.isDirectory() && REVISION_DIR.test(entry.name)) continue
    if (entry.name === PRUNE_TRASH_DIR) continue
    const full = path.join(filesRoot, entry.name)
    if (entry.isDirectory()) for (const file of walkFiles(full)) addInode(inodes, lstatSync(file), 'keep')
  }

  const blobs = []
  const blobSummary = { total: 0, referenced: 0, grace: 0, unreferenced: 0, skipped: null }
  let roots = null
  if (includeBlobs && blobRoot && existsSync(blobRoot)) {
    const deleting = new Set([...revisions.map(item => item.id), ...orphans.map(item => item.id)])
    roots = collectBlobRoots({ opsDbPath, mainDbPaths, filesRoot, blobRoot, deleting })
    for (const file of walkFiles(blobRoot)) {
      const stat = lstatSync(file)
      const name = path.basename(file)
      blobSummary.total += 1
      if (!BLOB_KEY.test(name) || path.basename(path.dirname(file)) !== 'sha256') {
        addInode(inodes, stat, 'keep'); blobSummary.referenced += 1; continue
      }
      if (roots.marks.has(name)) { addInode(inodes, stat, 'keep'); blobSummary.referenced += 1; continue }
      if (now - Math.max(stat.mtimeMs, stat.ctimeMs) < blobGraceDays * DAY) {
        addInode(inodes, stat, 'keep'); blobSummary.grace += 1; continue
      }
      addInode(inodes, stat, 'blob')
      blobSummary.unreferenced += 1
      blobs.push({ sha256: `sha256:${name}`, file, byteLength: stat.size })
    }
  } else if (includeBlobs && blobRoot) blobSummary.skipped = 'blob root is absent'
  else blobSummary.skipped = 'blob sweep disabled'

  // Freed space per inode: only when every link sits in a deleted group.
  const estimate = { apparentBytes: 0, allocatedBytes: 0, pinnedApparentBytes: 0 }
  for (const node of inodes.values()) {
    const deleted = (node.links.get('revision') || 0) + (node.links.get('orphan') || 0) + (node.links.get('blob') || 0)
    if (!deleted) continue
    if (deleted >= node.nlink) { estimate.apparentBytes += node.size; estimate.allocatedBytes += node.blocks }
    else estimate.pinnedApparentBytes += node.size
  }
  const disk = diskUsage(filesRoot)
  return {
    schemaVersion: 'import-ops-prune-plan-v1', at: new Date(now).toISOString(),
    policy: { revisionGraceDays, blobGraceDays, orphanGraceDays, includeOrphans, includeBlobs },
    revisions, orphans, blobs, keptByReason, blobSummary,
    roots: roots && { distinct: roots.marks.size, keptRevisions: roots.keptRevisions, sealedManifests: roots.sealedManifests,
      missingPackManifests: roots.missingPackManifests },
    estimate, disk, storage: storageReport(storage, disk),
  }
}

// Storage rule S7: the daily pass reports what the kept revisions hold, by
// registered category (each inode once), and flags low free space.
const LOW_FREE_BYTES = 20 * 1024 ** 3
function storageCategory(relativePath) {
  if (relativePath.startsWith('sealed-publication/')) {
    const name = path.basename(relativePath)
    if (name === 'source-capture-v1.json') return 'sealed_source_capture_whole'
    if (name === 'source-capture-v1.at-rest.json') return 'sealed_source_capture_at_rest'
    return relativePath.includes('/source-evidence/') ? 'sealed_source_evidence' : 'sealed_other'
  }
  // Storage rule S4: a compressed legacy rule file rests as `<path>.gz`.
  if (relativePath.endsWith('.gz') && reviewFileMayRestCompressed(relativePath.slice(0, -3))) return 'listening_rule_compressed'
  return classifyReviewFile({ path: relativePath })?.category || 'unregistered'
}
function countStorage(storage, stat, relativePath) {
  const key = `${stat.dev}:${stat.ino}`
  if (storage.counted.has(key)) return
  storage.counted.add(key)
  const category = storageCategory(relativePath)
  const entry = storage.byCategory[category] || (storage.byCategory[category] = { files: 0, allocatedBytes: 0 })
  entry.files += 1
  entry.allocatedBytes += stat.blocks * 512
}
function storageReport(storage, disk) {
  return { byCategory: storage.byCategory, lowFreeSpace: Boolean(disk && disk.freeBytes < LOW_FREE_BYTES) }
}

// ---- apply ------------------------------------------------------------------

function recordPruned(db, revisionId, now, revisionGraceDays) {
  // Re-check the retention rule inside the write transaction; any change since
  // the plan (new latest, new issue, promotion) keeps the revision.
  const row = db.prepare(`${KEEP_SQL} WHERE r.id = ?`).get(revisionId)
  if (!row || revisionDecision(row, now, revisionGraceDays, uploadBases(db))) return false
  db.prepare(`INSERT OR IGNORE INTO import_review_pruned_revisions (revision_id, paper_id, pruned_at)
    VALUES (?, ?, ?)`).run(revisionId, row.paperId, new Date(now).toISOString())
  return true
}

function moveToTrash(trash, source, name) {
  mkdirSync(trash, { recursive: true, mode: 0o700 })
  const destination = path.join(trash, `${name}-${process.pid}-${Date.now()}`)
  renameSync(source, destination)
  return destination
}

export function applyImportOpsPrune(plan, {
  opsDbPath, mainDbPaths = [], filesRoot, blobRoot = null, now = Date.now(), log = () => {},
}) {
  const trash = path.join(filesRoot, PRUNE_TRASH_DIR)
  const before = diskUsage(filesRoot)
  const result = { revisions: 0, revisionsKept: 0, orphans: 0, blobs: 0, blobsKept: 0, errors: [] }
  const db = new DatabaseSync(opsDbPath)
  try {
    db.exec('PRAGMA busy_timeout=5000')
    for (const item of plan.revisions) {
      const directory = path.join(filesRoot, item.id)
      try {
        db.exec('BEGIN IMMEDIATE')
        let recorded
        try {
          recorded = recordPruned(db, item.id, now, plan.policy.revisionGraceDays)
          db.exec('COMMIT')
        } catch (error) { db.exec('ROLLBACK'); throw error }
        if (!recorded) { result.revisionsKept += 1; continue }
        // The database says pruned before the bytes go; a crash here leaves a
        // directory that the next run removes as an already-pruned revision.
        if (existsSync(directory)) rmSync(moveToTrash(trash, directory, item.id), { recursive: true, force: true })
        result.revisions += 1
        log({ event: 'import-ops-prune-revision', revisionId: item.id, paperId: item.paperId })
      } catch (error) {
        result.errors.push({ revisionId: item.id, message: error.message })
      }
    }
  } finally { db.close() }
  for (const item of plan.orphans) {
    try {
      const directory = path.join(filesRoot, item.id)
      if (existsSync(directory)) rmSync(moveToTrash(trash, directory, item.id), { recursive: true, force: true })
      result.orphans += 1
      log({ event: 'import-ops-prune-orphan', revisionId: item.id })
    } catch (error) { result.errors.push({ revisionId: item.id, message: error.message }) }
  }
  if (plan.blobs.length && blobRoot) {
    // Recompute the roots now: anything referenced since the plan stays.
    const roots = collectBlobRoots({ opsDbPath, mainDbPaths, filesRoot, blobRoot })
    for (const blob of plan.blobs) {
      const hex = blob.sha256.slice(7)
      const file = path.join(blobRoot, 'eqb-blobs', 'v1', 'sha256', hex)
      try {
        if (roots.marks.has(hex)) { result.blobsKept += 1; continue }
        const stat = lstatSync(file)
        if (!stat.isFile() || now - Math.max(stat.mtimeMs, stat.ctimeMs) < plan.policy.blobGraceDays * DAY) { result.blobsKept += 1; continue }
        unlinkSync(file)
        result.blobs += 1
      } catch (error) {
        if (error.code === 'ENOENT') continue
        result.errors.push({ sha256: blob.sha256, message: error.message })
      }
    }
  }
  if (existsSync(trash)) rmSync(trash, { recursive: true, force: true })
  const after = diskUsage(filesRoot)
  return { ...result, disk: { before, after, freedBytes: before && after ? after.freeBytes - before.freeBytes : null } }
}

// ---- policy switch for the in-service job -------------------------------------

export function readPrunePolicy(filesRoot) {
  try {
    const value = JSON.parse(readFileSync(path.join(filesRoot, PRUNE_POLICY_FILE), 'utf8'))
    return value?.mode === 'apply' ? 'apply' : 'dry-run'
  } catch { return 'dry-run' }
}

export function summarizePrunePlan(plan) {
  return {
    at: plan.at, policy: plan.policy, revisions: plan.revisions.length, orphans: plan.orphans.length,
    blobs: plan.blobs.length, keptByReason: plan.keptByReason, blobSummary: plan.blobSummary, roots: plan.roots,
    estimate: plan.estimate, disk: plan.disk, storage: plan.storage,
  }
}
