import { AsyncLocalStorage } from 'node:async_hooks'
import { resolvePaperAssetReadPaths } from '../paper-import/storage.mjs'

// Search and draft services share injected callbacks across requests. Keep their
// actor and publication snapshot request-local, including after an await.
const publicationRequest = new AsyncLocalStorage()

export function withPublicationReader(actor, openDatabase, response, action) {
  return publicationRequest.run({ actor, openDatabase, response }, action)
}

export function publicationNotFound() {
  return Object.assign(new Error('Publication not found'), { code: 'PUBLICATION_NOT_FOUND', status: 404 })
}

export function createPublicationReader(db, actor) {
  const staff = actor?.session?.role === 'owner' && actor.session.accountKind === 'human' && !actor.agent
  const versions = new Map()
  const current = new Map()
  const readablePaperIds = new Set()
  function allowed(row) {
    return row?.visibility === 'public' || (staff && row?.visibility === 'staff')
  }
  if (db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'canonical_paper_publications'").get()) {
    for (const row of db.prepare('SELECT * FROM canonical_paper_publications').all()) {
      versions.set(`${row.paper_id}/${row.version_name}`, row)
      if (row.is_current) current.set(row.paper_id, current.has(row.paper_id) ? null : row)
    }
  }
  for (const [paperId, row] of current) if (allowed(row)) readablePaperIds.add(paperId)
  function resolveReadablePublication(paperId, version) {
    if (!readablePaperIds.has(paperId)) return null
    const row = version ? versions.get(`${paperId}/${version}`) : current.get(paperId)
    return allowed(row) ? row : null
  }
  const recorded = new Set([...versions.values()].map(row => row.paper_id))
  const hiddenGroups = new Set()
  if ([...versions.values()].some(row => !allowed(row) || !readablePaperIds.has(row.paper_id))) {
    const rows = db.prepare(`SELECT g.id, s.file_ref FROM question_groups g
      JOIN passages p ON p.id = g.passage_id JOIN sources s ON s.id = p.source_id
      WHERE s.file_ref LIKE '%paper-assets/%'`).all()
    for (const row of rows) {
      const match = /(?:^|\/)paper-assets\/([^/]+)\/(?:latest|versions\/(v\d+))\//.exec(row.file_ref)
      if (match && recorded.has(match[1]) && !resolveReadablePublication(match[1], match[2])) {
        hiddenGroups.add(row.id)
      }
    }
  }
  return {
    readablePaperIds,
    hiddenGroups,
    hasPublication: paperId => recorded.has(paperId),
    currentVersion: paperId => current.get(paperId)?.version_name,
    resolveReadablePublication,
    includesStaff: staff && [...versions.values()].some(row => row.visibility === 'staff'),
  }
}

export function requestPublicationReader() {
  const request = publicationRequest.getStore()
  if (!request) return null
  if (!request.reader) {
    const db = request.openDatabase()
    try {
      request.reader = createPublicationReader(db, request.actor)
      if (request.reader.includesStaff) request.response.setHeader('cache-control', 'private, no-store')
    } finally { db.close() }
  }
  return request.reader
}

export function paperHidden(paperId) {
  const reader = requestPublicationReader()
  return reader?.hasPublication(paperId) && !reader.readablePaperIds.has(paperId)
}

export function groupHidden(groupId) {
  return requestPublicationReader()?.hiddenGroups.has(groupId)
}

export function requireReadablePublication(paperId, version) {
  const reader = requestPublicationReader()
  if (reader && !reader.resolveReadablePublication(paperId, version)) throw publicationNotFound()
}

// Shared search indexes retain all papers and filter by actor when consumed.
// Bind their input to the indexed version even if latest is missing on disk.
export function publishedAssetPaths(root, paperId) {
  const reader = requestPublicationReader()
  if (!reader?.hasPublication(paperId)) return resolvePaperAssetReadPaths(root, paperId)
  const version = reader.currentVersion(paperId)
  return version ? resolvePaperAssetReadPaths(root, paperId, version) : null
}
