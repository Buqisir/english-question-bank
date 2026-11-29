import { closeSync, existsSync, fstatSync, openSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { AsyncLocalStorage } from 'node:async_hooks'
import { resolvePaperAssetReadPaths } from '../paper-import/storage.mjs'

const publicationRequest = new AsyncLocalStorage()

export async function withPublicationReader(actor, openDatabase, response, action) {
  const request = { actor, openDatabase, response }
  try {
    return await publicationRequest.run(request, action)
  } finally { request.db?.close() }
}

export function publicationNotFound() {
  return Object.assign(new Error('Publication not found'), { code: 'PUBLICATION_NOT_FOUND', status: 404 })
}

export function createPublicationReader(db, actor, onStaffRead = () => {}) {
  const staff = actor?.session?.role === 'owner' && actor.session.accountKind === 'human' && !actor.agent
  const current = new Map()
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
    const archived = query('SELECT * FROM canonical_paper_publications WHERE paper_id = ? AND version_name = ?').get(id, version)
    return allowed(archived) ? archived : null
  }
  function legacyAsset(id, version) {
    if (version && !/^v[1-9]\d*$/.test(version)) return null
    const sql = `SELECT asset_version, source_file_sha256 FROM paper_asset_versions AS asset WHERE paper_id = ? AND status = 'published'
      AND NOT EXISTS (SELECT 1 FROM canonical_paper_publications WHERE paper_id = asset.paper_id)`
    const row = version ? query(`${sql} AND asset_version = ?`).get(id, Number(version.slice(1)))
      : query(`${sql} ORDER BY asset_version DESC LIMIT 1`).get(id)
    return row ? { version_name: `v${row.asset_version}`, visibility: 'public', legacy: true, sourceHash: row.source_file_sha256 } : null
  }
  function sourceHidden(fileRef) {
    const ref = /(?:^|\/)paper-assets\/([^/]+)\/(?:latest|versions\/(v\d+))\//.exec(fileRef || '')
    if (!ref) return false
    const [, id, version] = ref
    const current = currentPublication(id)
    if (!current.recorded) return false
    const row = resolveReadablePublication(id, version)
    return !row || (row.visibility === 'staff' && row.version_name !== current.row?.version_name)
  }
  const groupSources = `SELECT g.id, s.file_ref FROM question_groups g JOIN passages p ON p.id = g.passage_id
    JOIN sources s ON s.id = p.source_id`
  return {
    resolveReadablePublication,
    assetPublication(id, version) {
      return currentPublication(id).recorded ? resolveReadablePublication(id, version) : legacyAsset(id, version)
    },
    indexedPublication(id) {
      const canonical = currentPublication(id)
      return canonical.recorded ? canonical.row : legacyAsset(id)
    },
    paperHidden: id => currentPublication(id).recorded && !resolveReadablePublication(id),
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

export function matchesReadablePublication(reader, { paperId, versionName, publicationDigest }) {
  return Boolean(reader && versionName && publicationDigest
    && reader.resolveReadablePublication(paperId, versionName)?.publication_digest === publicationDigest)
}

export function paperHidden(id) {
  return requestPublicationReader()?.paperHidden(id)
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

function matchesLatestPublication(latest, paperId, row) {
  try {
    if (row.legacy) {
      const { paper } = JSON.parse(readFileSync(latest.assetPath, 'utf8'))
      const meta = JSON.parse(readFileSync(path.join(latest.baseDir, 'import-meta.json'), 'utf8'))
      return paper?.paperId === paperId && `v${paper.assetVersion}` === row.version_name &&
        meta.paperId === paperId && row.sourceHash && meta.sourceFileSha256 === row.sourceHash
    }
    const ref = JSON.parse(readFileSync(path.join(latest.baseDir, 'canonical-paper-publication-ref-v1.json'), 'utf8'))
    return ref.paperId === paperId && ref.versionName === row.version_name &&
      ref.sourceAssetVersion === row.source_asset_version && ref.publicationDigest === row.publication_digest
  } catch { return false }
}

export function committedAssetPaths(root, paperId, row, currentRequest) {
  if (!row) return null
  if (currentRequest && (row.visibility === 'public' || !Object.hasOwn(row, 'visibility'))) {
    const latest = resolvePaperAssetReadPaths(root, paperId, 'latest')
    if (existsSync(latest.assetPath) && matchesLatestPublication(latest, paperId, row)) return latest
  }
  const version = resolvePaperAssetReadPaths(root, paperId, row.version_name)
  return existsSync(version.baseDir) ? version : null
}

export function boundPublicationPaths(root, source, reader = requestPublicationReader()) {
  const { paperId, sourceAssetVersion, publicationDigest } = source
  if (!paperId || !Number.isInteger(sourceAssetVersion) || !publicationDigest) throw publicationNotFound()
  const version = `v${sourceAssetVersion}`
  const row = reader?.resolveReadablePublication(paperId, version)
  if (!row || row.source_asset_version !== sourceAssetVersion || row.publication_digest !== publicationDigest) {
    throw publicationNotFound()
  }
  const sealed = committedAssetPaths(root, paperId, row, false)
  if (!sealed) throw publicationNotFound()
  return { sealed, row }
}

// latest is replaced by rename. Check the opened file and the directory on both
// sides of the read, including the case where the original directory comes back.
export function readCommittedAssetJson(root, paperId, row, relative) {
  const current = row.legacy || row.is_current === 1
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
  try { return JSON.parse(readFileSync(path.join(archive.baseDir, relative))) }
  catch (error) { if (error.code === 'ENOENT' || error instanceof SyntaxError) return null; throw error }
}

export function publishedAssetPaths(root, paperId, { indexed = false } = {}) {
  const reader = requestPublicationReader()
  if (!reader) return resolvePaperAssetReadPaths(root, paperId, null, { scanVersions: false })
  // Shared search caches apply their request visibility filters to the indexed rows.
  const row = indexed ? reader.indexedPublication(paperId) : reader.assetPublication(paperId)
  return committedAssetPaths(root, paperId, row, true)
}
