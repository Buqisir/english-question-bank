import { createPublicationReader, requestPublicationReader } from '../paper-canonical/visibility.mjs'
import path from 'node:path'
import { readFileSync } from 'node:fs'
import { resolvePaperAssetReadPaths } from '../paper-import/assetPaths.mjs'

// Publication validates the complete paper before committing this index.
// Discovery reads that index and its small plan, not a new full-corpus Screen
// validation. Opening a paper and exporting still use canonicalConsumerRuntime.
// Scoped detail calls first reject cross-paper ownership with findPaperAssetGroup.
export function listCanonicalPaperCatalog(options) {
  const steps = canonicalPaperCatalogSteps(options)
  for (;;) {
    const { done, value } = steps.next()
    if (done) return value
  }
}

// The same catalog, yielding after each paper so a caller can give the event loop a turn
// (BUB-487: the full question-group list reads every published paper).
export function* canonicalPaperCatalogSteps({ db, rootDir, paperId = null, publicOnly = false, evidence = null }) {
  if (!db.prepare("SELECT name FROM sqlite_master WHERE name = 'canonical_paper_publications'").get()) return []
  const reader = (!publicOnly && requestPublicationReader()) || createPublicationReader(db, null)
  const refs = db.prepare(`SELECT paper_id, version_name, source_asset_version, publication_digest, created_at
    FROM canonical_paper_publications WHERE is_current = 1${paperId ? ' AND paper_id = ?' : ''}`).all(...(paperId ? [paperId] : []))
  const papers = []
  for (const ref of refs) {
    yield 'catalog-paper'
    try {
      if (!/^[a-z0-9][a-z0-9._-]{0,127}$/.test(ref.paper_id) || ref.paper_id.includes('..') || !/^v\d+$/.test(ref.version_name)) continue
      const row = reader.resolveReadablePublication(ref.paper_id)
      if (row?.version_name !== ref.version_name || row.source_asset_version !== ref.source_asset_version || row.publication_digest !== ref.publication_digest) continue
      const { baseDir, assetPath } = resolvePaperAssetReadPaths(rootDir, ref.paper_id, row.version_name)
      const identityPath = row.visibility === 'staff'
        ? path.join(baseDir, 'publish-report.json')
        : path.join(rootDir, ref.paper_id, 'latest/canonical-paper-publication-ref-v1.json')
      const identity = JSON.parse(readFileSync(identityPath))
      const staff = row.visibility === 'staff'
      if (identity.paperId !== ref.paper_id || identity.versionName !== ref.version_name
        || (staff ? identity.assetVersion : identity.sourceAssetVersion) !== ref.source_asset_version
        || (staff ? identity.canonicalPublicationDigest : identity.publicationDigest) !== ref.publication_digest) continue
      const plan = JSON.parse(readFileSync(path.join(baseDir, 'canonical/canonical-paper-plan-v1.json')))
      if (plan.paperId !== ref.paper_id) continue
      const groupIds = plan.slotBindings.filter(slot => slot.state === 'bound').map(slot => slot.groupRef.groupId)
      const asset = evidence?.binding?.[0] === 'canonical'
        && evidence.binding[1] === row.version_name && evidence.binding[2] === row.publication_digest
        && evidence.baseDir === path.resolve(baseDir)
        ? evidence.sourceAsset : JSON.parse(readFileSync(assetPath))
      if (asset.paper?.paperId !== ref.paper_id || groupIds.some(id => asset.content?.groups?.[id]?.groupId !== id)) continue
      const blockIds = asset.content.blocks.filter(block => block.type === 'group').map(block => block.groupId)
      if (!groupIds.length || blockIds.length !== groupIds.length || new Set(blockIds).size !== groupIds.length || blockIds.some(id => !groupIds.includes(id))) continue
      papers.push({ paperId: ref.paper_id, publishedAt: ref.created_at, asset, groupIds,
        versionName: ref.version_name, publicationDigest: ref.publication_digest })
    } catch {
      // Missing/unreadable projections are not advertised. Deep integrity errors
      // are reported by the authoritative consumption endpoint on open/export.
    }
  }
  const owners = new Map()
  for (const paper of papers) {
    for (const id of paper.groupIds) owners.set(id, (owners.get(id) || 0) + 1)
  }
  // Never pick an arbitrary owner or advertise the remaining part of its paper.
  return papers.filter(paper => paper.groupIds.every(id => owners.get(id) === 1))
}
