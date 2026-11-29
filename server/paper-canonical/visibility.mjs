import { AsyncLocalStorage } from 'node:async_hooks'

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
      if (row.is_current) current.set(row.paper_id, row)
    }
  }
  for (const [paperId, row] of current) if (allowed(row)) readablePaperIds.add(paperId)
  const recorded = new Set([...versions.values()].map(row => row.paper_id))
  return {
    readablePaperIds,
    hasPublication: paperId => recorded.has(paperId),
    resolveReadablePublication(paperId, version) {
      if (!readablePaperIds.has(paperId)) return null
      const row = version ? versions.get(`${paperId}/${version}`) : current.get(paperId)
      return allowed(row) ? row : null
    },
    includesStaff: staff && [...current.values()].some(row => row.visibility === 'staff'),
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
