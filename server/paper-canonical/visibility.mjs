import { closeSync, existsSync, fstatSync, openSync, readFileSync, realpathSync, statSync } from 'node:fs'
import path from 'node:path'
import { AsyncLocalStorage } from 'node:async_hooks'
import { sqliteBatchSize, sqliteBatches } from './sqliteBatches.mjs'
import { resolvePaperAssetReadPaths } from '../paper-import/assetPaths.mjs'

const publicationRequest = new AsyncLocalStorage()
export const publicationSourceRef = fileRef =>
  /(?:^|\/)paper-assets\/([^/]+)\/(?:latest|versions\/(v\d+))\//.exec(fileRef || '')

export async function withPublicationReader(actor, openDatabase, response, action) {
  const request = { actor, openDatabase, response }
  try {
    return await publicationRequest.run(request, action)
  } finally { request.db?.close() }
}

export function publicationNotFound() {
  return Object.assign(new Error('Publication not found'), { code: 'PUBLICATION_NOT_FOUND', status: 404 })
}

export function legacyAssetPublication(row) {
  return row ? {
    version_name: `v${row.asset_version}`, registeredVersionName: row.version_name,
    assetVersion: row.asset_version, visibility: 'public', legacy: true, sourceHash: row.source_file_sha256,
  } : null
}

export function isStaffPublicationActor(actor) {
  return actor?.session?.role === 'owner' && actor.session.accountKind === 'human' && !actor.agent
}

// For response caches keyed by what the reader may see (BUB-477 question-group list).
export function requestPublicationActorIsStaff() {
  return isStaffPublicationActor(publicationRequest.getStore()?.actor)
}

// A staff read marks the response private, no-store (see requestPublicationReader).
export function requestStaffReadMarked() {
  return publicationRequest.getStore()?.response?.getHeader?.('cache-control') === 'private, no-store'
}
export function markRequestStaffRead() {
  publicationRequest.getStore()?.response?.setHeader('cache-control', 'private, no-store')
}

export function createPublicationReader(db, actor, onStaffRead = () => {}) {
  const staff = isStaffPublicationActor(actor)
  const current = new Map()
  const archivedPublications = new Map()
  const access = new Map()
  const statements = new Map()
  function query(sql) {
    if (!statements.has(sql)) statements.set(sql, db.prepare(sql))
    return statements.get(sql)
  }

  function currentPublication(id) {
    if (!current.has(id)) {
      const rows = query('SELECT * FROM canonical_paper_publications WHERE paper_id = ? AND is_current = 1').all(id)
      // An archived-only or ambiguous canonical paper must not fall back to a legacy asset.
      const recorded = rows.length || query('SELECT 1 FROM canonical_paper_publications WHERE paper_id = ? LIMIT 1').get(id)
      if (!recorded) return { recorded: false }
      current.set(id, { recorded: true, row: rows.length === 1 ? rows[0] : null })
    }
    return current.get(id)
  }
  function allowed(row) {
    if (!row) return false
    // SELECT * describes the same SQLite snapshot as the value. Only an actual
    // pre-migration row lacks the column; NULL or an unknown value stays hidden.
    if (!Object.hasOwn(row, 'visibility') || row.visibility === 'public') return true
    if (row.visibility !== 'staff' || !staff) return false
    onStaffRead()
    return true
  }
  function resolveReadablePublication(id, version) {
    const { row } = currentPublication(id)
    if (!allowed(row)) return null
    if (!version || version === row.version_name) return row
    const key = JSON.stringify([id, version])
    const archived = archivedPublications.has(key) ? archivedPublications.get(key)
      : query('SELECT * FROM canonical_paper_publications WHERE paper_id = ? AND version_name = ?').get(id, version)
    return allowed(archived) ? archived : null
  }
  function resolveReadableBinding(id, sourceAssetVersion, digest) {
    const { row } = currentPublication(id)
    if (!allowed(row)) return null
    if (row.source_asset_version === sourceAssetVersion && row.publication_digest === digest) return row
    const target = query(`SELECT * FROM canonical_paper_publications
      WHERE paper_id = ? AND source_asset_version = ? AND publication_digest = ?`).get(id, sourceAssetVersion, digest)
    return allowed(target) ? target : null
  }
  function legacyAsset(id, version) {
    if (version && !/^v[1-9]\d*$/.test(version)) return null
    const sql = `SELECT asset_version, version_name, source_file_sha256 FROM paper_asset_versions AS asset WHERE paper_id = ? AND status = 'published'
      AND NOT EXISTS (SELECT 1 FROM canonical_paper_publications WHERE paper_id = asset.paper_id)`
    const row = version ? query(`${sql} AND asset_version = ?`).get(id, Number(version.slice(1)))
      : query(`${sql} ORDER BY asset_version DESC LIMIT 1`).get(id)
    return legacyAssetPublication(row)
  }
  function sourceHidden(fileRef) {
    const ref = publicationSourceRef(fileRef)
    if (!ref) return false
    const [, id, version] = ref
    const current = currentPublication(id)
    if (!current.recorded) return false
    const row = resolveReadablePublication(id, version)
    return !row || (row.visibility === 'staff' && row.version_name !== current.row?.version_name)
  }
  const groupSources = `SELECT g.id, s.file_ref FROM question_groups g JOIN passages p ON p.id = g.passage_id
    JOIN sources s ON s.id = p.source_id`
  function preloadCurrent(ids, batchSize) {
    const missing = [...new Set(ids)].filter(id => !current.has(id))
    for (const batch of sqliteBatches(missing, batchSize)) {
      const requested = `WITH requested(id) AS (VALUES ${batch.map(() => '(?)').join(', ')})`
      const records = query(`${requested}
        SELECT requested.id AS requested_id, current.*,
          EXISTS (SELECT 1 FROM canonical_paper_publications p WHERE p.paper_id = requested.id) AS recorded
        FROM requested
        LEFT JOIN canonical_paper_publications current
          ON current.paper_id = requested.id AND current.is_current = 1
      `).all(...batch)
      const canonical = new Map()
      for (const { requested_id: id, recorded, ...row } of records) {
        if (recorded) canonical.set(id, canonical.has(id) || row.paper_id === null ? null : row)
      }
      for (const id of batch) current.set(id, { recorded: canonical.has(id), row: canonical.get(id) ?? null })
    }
  }
  const legacyCurrent = new Map()
  function currentAssetPublications(ids, batchSize = sqliteBatchSize(db)) {
    preloadCurrent(ids, batchSize)
    const result = new Map()
    for (const batch of sqliteBatches(ids, batchSize)) {
      for (const id of batch) {
        const { row } = current.get(id)
        if (allowed(row)) result.set(id, row)
      }
      const legacy = batch.filter(id => !current.get(id).recorded && !legacyCurrent.has(id))
      if (legacy.length) {
        const requestedLegacy = `WITH requested(id) AS (VALUES ${legacy.map(() => '(?)').join(', ')})`
        const rows = query(`${requestedLegacy}
          SELECT a.* FROM requested
          JOIN paper_asset_versions a ON a.paper_id = requested.id AND a.asset_version = (
            SELECT highest.asset_version FROM paper_asset_versions highest
            WHERE highest.paper_id = requested.id AND highest.status = 'published'
            ORDER BY highest.asset_version DESC LIMIT 1
          )
        `).all(...legacy)
        for (const id of legacy) legacyCurrent.set(id, null)
        for (const row of rows) legacyCurrent.set(row.paper_id, legacyAssetPublication(row))
      }
      for (const id of batch) if (legacyCurrent.get(id)) result.set(id, legacyCurrent.get(id))
    }
    return result
  }
  return {
    resolveReadablePublication,
    resolveReadableBinding,
    currentAssetPublications,
    readableSourcePublications(refs, currents, batchSize) {
      const result = []
      const legacy = new Map()
      for (const [, id, version] of refs) {
        const row = currents.get(id)
        if (row) result.push([id, row])
        if (!version || version === row?.version_name) continue
        if (current.get(id)?.recorded) {
          const archived = resolveReadablePublication(id, version)
          if (archived && archived.visibility !== 'staff') result.push([id, archived])
        } else {
          legacy.set(JSON.stringify([id, version]), [id, version])
        }
      }
      for (const batch of sqliteBatches([...legacy.values()], Math.max(1, Math.floor(batchSize / 2)))) {
        const marks = batch.map(() => '(?, ?)').join(', ')
        const rows = query(`WITH requested(paper_id, asset_version) AS (VALUES ${marks})
          SELECT a.* FROM requested r JOIN paper_asset_versions a
          ON a.paper_id = r.paper_id AND a.asset_version = r.asset_version
          WHERE a.status = 'published'`).all(...batch.flatMap(([id, version]) => [id, Number(version.slice(1))]))
        for (const row of rows) result.push([row.paper_id, legacyAssetPublication(row)])
      }
      return result
    },
    sourceHidden,
    preloadSourcePublications(fileRefs, batchSize) {
      const refs = fileRefs.map(publicationSourceRef).filter(Boolean)
      preloadCurrent(refs.map(ref => ref[1]), batchSize)
      const pending = new Map()
      for (const [, id, version] of refs) {
        const row = current.get(id)?.row
        if (!version || !row || row.version_name === version) continue
        const key = JSON.stringify([id, version])
        if (!archivedPublications.has(key)) pending.set(key, [id, version])
      }
      const keysPerBatch = Math.max(1, Math.floor(batchSize / 2))
      for (const batch of sqliteBatches([...pending.values()], keysPerBatch)) {
        const requested = batch.map(() => '(?, ?)').join(', ')
        const rows = query(`WITH requested(id, version) AS (VALUES ${requested})
          SELECT p.* FROM requested
          JOIN canonical_paper_publications p ON p.paper_id = requested.id AND p.version_name = requested.version
        `).all(...batch.flat())
        for (const pair of batch) archivedPublications.set(JSON.stringify(pair), null)
        for (const row of rows) archivedPublications.set(JSON.stringify([row.paper_id, row.version_name]), row)
      }
    },
    preloadCurrent,
    assetPublication(id, version) {
      return currentPublication(id).recorded ? resolveReadablePublication(id, version) : legacyAsset(id, version)
    },
    indexedPublication(id) {
      const canonical = currentPublication(id)
      return canonical.recorded ? canonical.row : legacyAsset(id)
    },
    paperHidden: id => currentPublication(id).recorded && !resolveReadablePublication(id),
    // 卷页面打不打得开（和 assetPublication 同一判断）：open 能打开；closed 打不开但没被撤下
    // （生产里没有这份卷，或软发布卷而读者不是员工）；gone 登记过、已被撤下或作废。
    paperAccess(id) {
      if (!access.has(id)) {
        const canonical = currentPublication(id)
        access.set(id, !canonical.recorded ? (legacyAsset(id) ? 'open' : 'closed')
          : resolveReadablePublication(id) ? 'open' : canonical.row?.visibility === 'staff' ? 'closed' : 'gone')
      }
      return access.get(id)
    },
    // The paper a group's source row names: where to look first for the group's asset (BUB-559).
    groupPaperId: id => publicationSourceRef(query(`${groupSources} WHERE g.id = ?`).get(id)?.file_ref)?.[1] ?? null,
    groupHidden: id => sourceHidden(query(`${groupSources} WHERE g.id = ?`).get(id)?.file_ref),
    get hiddenGroups() {
      return query(`${groupSources} WHERE s.file_ref LIKE '%paper-assets/%'`).all()
        .filter(row => sourceHidden(row.file_ref)).map(row => row.id)
    },
  }
}

export function requestPublicationReader({ refresh = false, session } = {}) {
  const request = publicationRequest.getStore()
  if (!request) return null
  if (!request.reader || refresh || session !== undefined) {
    request.db ??= request.openDatabase()
    const actor = session === undefined ? request.actor : { ...request.actor, session }
    const reader = createPublicationReader(request.db, actor,
      () => request.response.setHeader('cache-control', 'private, no-store'))
    if (session === undefined) request.reader = reader
    return reader
  }
  return request.reader
}

/** 本次请求的读者（{session, authMode}；/api/public/ 下是 null）；不在请求里也是 null。草稿卷内容块现取单元包时用。 */
export function requestPublicationActor() {
  return publicationRequest.getStore()?.actor ?? null
}

export function runSynchronousBankRead(action, ...args) {
  if (action.constructor.name === 'AsyncFunction') throw new TypeError('Bank read callback must be synchronous')
  const result = action(...args)
  if (result && typeof result.then === 'function') throw new TypeError('Bank read callback must be synchronous')
  return result
}

export function withBankPublicationSnapshot(db, action) {
  const request = publicationRequest.getStore()
  if (!request) return runSynchronousBankRead(action, null)
  if (request.snapshot?.db === db) return runSynchronousBankRead(action, request.snapshot)
  const borrowed = db.isTransaction
  if (!borrowed) db.exec('BEGIN')
  try {
    const snapshot = {
      db,
      reader: createPublicationReader(db, request.actor,
        () => request.response.setHeader('cache-control', 'private, no-store')),
    }
    return publicationRequest.run({ ...request, db, reader: snapshot.reader, snapshot },
      () => runSynchronousBankRead(action, snapshot))
  } finally {
    if (!borrowed) db.exec('ROLLBACK')
  }
}

// withBankPublicationSnapshot for an async action that yields between synchronous slices
// (BUB-487): one read transaction stays open until the action settles, so every slice
// sees the same bank state. Only the action's own continuations see the snapshot.
export async function withBankPublicationSnapshotAsync(db, action) {
  const request = publicationRequest.getStore()
  if (!request) return action(null)
  db.exec('BEGIN')
  try {
    const snapshot = {
      db,
      reader: createPublicationReader(db, request.actor,
        () => request.response.setHeader('cache-control', 'private, no-store')),
    }
    return await publicationRequest.run({ ...request, db, reader: snapshot.reader, snapshot }, () => action(snapshot))
  } finally {
    db.exec('ROLLBACK')
  }
}

export function requestBankPublicationSnapshot() {
  return publicationRequest.getStore()?.snapshot ?? null
}

export function hasPublicationRequest() {
  return Boolean(publicationRequest.getStore())
}

export function matchesReadablePublication(reader, { paperId, versionName, publicationDigest }) {
  return Boolean(reader && versionName && publicationDigest
    && reader.resolveReadablePublication(paperId, versionName)?.publication_digest === publicationDigest)
}

export function paperHidden(id) {
  return requestPublicationReader()?.paperHidden(id)
}

/** 词典出处用：卷页面对当前读者 open / closed / gone；没有读者上下文（本地、测试）一律 open。 */
export function paperAccess(id) {
  return requestPublicationReader()?.paperAccess(id) ?? 'open'
}

export function groupHidden(id) {
  return requestPublicationReader()?.groupHidden(id)
}

export function requireReadablePublication(id, version) {
  const reader = requestPublicationReader()
  if (!reader) return null
  const row = reader.resolveReadablePublication(id, version)
  if (!row) throw publicationNotFound()
  return row
}

export function latestPublicationMatches(latest, paperId, row, readJson) {
  if (row.legacy) {
    const paper = readJson(latest.assetPath)?.paper
    const meta = readJson(path.join(latest.baseDir, 'import-meta.json'))
    return paper?.paperId === paperId && `v${paper.assetVersion}` === row.version_name &&
      meta?.paperId === paperId && row.sourceHash && meta.sourceFileSha256 === row.sourceHash
  }
  const ref = readJson(path.join(latest.baseDir, 'canonical-paper-publication-ref-v1.json'))
  return ref?.paperId === paperId && ref.versionName === row.version_name &&
    ref.sourceAssetVersion === row.source_asset_version && ref.publicationDigest === row.publication_digest
}

export function canSelectLatest(row) {
  return row.visibility === 'public' || !Object.hasOwn(row, 'visibility')
}

function matchesLatestPublication(latest, paperId, row) {
  try {
    return latestPublicationMatches(latest, paperId, row, file => JSON.parse(readFileSync(file, 'utf8')))
  } catch { return false }
}

export function committedAssetPaths(root, paperId, row, currentRequest) {
  if (!row) return null
  if (currentRequest && canSelectLatest(row)) {
    const latest = resolvePaperAssetReadPaths(root, paperId, 'latest')
    if (existsSync(latest.assetPath) && matchesLatestPublication(latest, paperId, row)) return latest
  }
  const version = resolvePaperAssetReadPaths(root, paperId, row.version_name)
  return existsSync(version.baseDir) ? version : null
}

export function boundPublicationPaths(root, source, reader = requestPublicationReader()) {
  const { paperId, sourceAssetVersion, publicationDigest } = source
  if (!paperId || !Number.isInteger(sourceAssetVersion) || !publicationDigest) throw publicationNotFound()
  const row = reader?.resolveReadableBinding(paperId, sourceAssetVersion, publicationDigest)
  if (!row || row.source_asset_version !== sourceAssetVersion || row.publication_digest !== publicationDigest) {
    throw publicationNotFound()
  }
  const sealed = committedAssetPaths(root, paperId, row, false)
  if (!sealed) throw publicationNotFound()
  return { sealed, row }
}

// latest is replaced by rename. Check the opened file and the directory on both
// sides of the read, including the case where the original directory comes back.
export function readCommittedAssetJson(root, paperId, row, relative, { preferLatest = true } = {}) {
  const current = preferLatest && (row.legacy || row.is_current === 1)
  const paths = committedAssetPaths(root, paperId, row, current)
  if (!paths) return null
  const file = path.join(paths.baseDir, relative)
  if (paths.baseDir === path.join(root, paperId, 'latest')) {
    let fd
    try {
      const before = statSync(paths.baseDir, { bigint: true })
      if (matchesLatestPublication(paths, paperId, row)) {
        fd = openSync(file, 'r')
        const bytes = readFileSync(fd)
        const opened = fstatSync(fd, { bigint: true })
        const named = statSync(file, { bigint: true })
        const after = statSync(paths.baseDir, { bigint: true })
        if (before.dev === after.dev && before.ino === after.ino && before.ctimeNs === after.ctimeNs && opened.dev === named.dev && opened.ino === named.ino
          && matchesLatestPublication(paths, paperId, row)) return JSON.parse(bytes)
      }
    } catch (error) {
      if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error
    } finally { if (fd !== undefined) closeSync(fd) }
  }
  const archive = resolvePaperAssetReadPaths(root, paperId, row.version_name)
  try {
    let file = path.join(archive.baseDir, relative)
    if (!preferLatest) {
      const expectedDir = path.resolve(realpathSync(root), paperId, 'versions', row.version_name)
      file = realpathSync(file)
      if (!file.startsWith(`${expectedDir}${path.sep}`)) return null
    }
    return JSON.parse(readFileSync(file))
  }
  catch (error) { if (error.code === 'ENOENT' || error instanceof SyntaxError) return null; throw error }
}

export function publishedAssetPaths(root, paperId, { indexed = false } = {}) {
  const reader = requestPublicationReader()
  if (!reader) return resolvePaperAssetReadPaths(root, paperId, null, { scanVersions: false })
  // Shared search caches apply their request visibility filters to the indexed rows.
  const row = indexed ? reader.indexedPublication(paperId) : reader.assetPublication(paperId)
  return committedAssetPaths(root, paperId, row, true)
}
