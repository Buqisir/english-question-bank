import { readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { createPublicationReader, publicationSourceRef } from './visibility.mjs'
import { canonicalOwnershipBinding, legacyOwnershipBinding, ownershipReady, ownershipState } from './groupOwnership.mjs'
import {
  assertNoOwnershipJournal, inspectBoundOwnership, inspectOfflineOwnership,
  inspectOwnershipRoot, mergeGroupClaim, ownershipUnavailable,
} from './groupOwnershipAssets.mjs'
import { placeholders, sqliteBatches } from './sqliteBatches.mjs'

export function offlineGroupOwnership(db, root, ids) {
  const matches = new Map()
  if (!ids.length) return matches
  root = resolve(root)
  let directories
  try {
    directories = readdirSync(root, { withFileTypes: true })
  } catch (error) {
    if (error.code === 'ENOENT') return matches
    throw error
  }
  const registered = db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'canonical_paper_publications'").get()
  const reader = registered ? createPublicationReader(db) : null
  const wanted = new Set(ids)
  for (const entry of directories) {
    if (!entry.isDirectory()) continue
    const paperId = entry.name
    const row = reader?.resolveReadablePublication(paperId)
    if (!row && reader?.paperHidden(paperId)) continue
    const evidence = row ? inspectBoundOwnership(root, paperId, row, { current: true })
      : inspectOfflineOwnership(root, paperId)
    for (const id of evidence.groups) if (wanted.has(id)) mergeGroupClaim(matches, id, paperId, evidence)
  }
  return matches
}

function ensureReady(db, root) {
  if (!ownershipReady(ownershipState(db))) throw new Error('Ownership epoch is unverified')
  inspectOwnershipRoot(root)
}

const publicationBinding = (paperId, row) =>
  row.legacy ? legacyOwnershipBinding(paperId, row) : canonicalOwnershipBinding(row)

export function assertPublishedGroupCoverage({ db, root, paperId, row }) {
  try {
    ensureReady(db, root)
    assertNoOwnershipJournal(root, paperId)
    const covered = db.prepare(`SELECT 1 FROM paper_group_ownership_coverage
      WHERE paper_id = ? AND source_kind = ? AND version_name = ? AND binding_key = ?`)
      .get(paperId, ...publicationBinding(paperId, row))
    if (!covered) throw new Error('No ownership coverage for readable publication')
  } catch (error) { throw ownershipUnavailable(error) }
}

function assertCoveredBindings(db, bindings, batchSize) {
  for (const batch of sqliteBatches(bindings, Math.max(1, Math.floor(batchSize / 4)))) {
    const missing = db.prepare(`WITH requested(paper_id, kind, version, binding) AS
      (VALUES ${batch.map(() => '(?, ?, ?, ?)').join(', ')})
      SELECT 1 FROM requested r WHERE NOT EXISTS (
        SELECT 1 FROM paper_group_ownership_coverage c
        WHERE c.paper_id = r.paper_id AND c.source_kind = r.kind AND c.version_name = r.version AND c.binding_key = r.binding
      ) LIMIT 1`).get(...batch.flat())
    if (missing) throw new Error('No coverage for a related readable publication')
  }
}

export function indexedGroupOwnership({ db, reader, root, ids, sourceRefs = [], batchSize, metrics, representations = new Map() }) {
  const matches = new Map()
  if (!ids.length) return matches
  root = resolve(root)
  try {
    ensureReady(db, root)
    const candidates = new Map()
    for (const batch of sqliteBatches(ids, batchSize)) {
      const rows = db.prepare(`
        SELECT claim.group_id, cover.paper_id, cover.source_kind, cover.version_name,
          cover.binding_key, cover.disposition, cover.header_paper_id
        FROM paper_group_ownership_claims claim
        JOIN paper_group_ownership_coverage cover ON cover.id = claim.coverage_id
        WHERE claim.group_id IN (${placeholders(batch)})
      `).all(...batch)
      metrics.claimHits += rows.length
      for (const row of rows) {
        if (!candidates.has(row.paper_id)) candidates.set(row.paper_id, [])
        candidates.get(row.paper_id).push(row)
      }
    }
    metrics.papers += candidates.size
    const refs = [...new Set(sourceRefs)].map(publicationSourceRef).filter(Boolean)
    const publications = reader.currentAssetPublications([...new Set([
      ...candidates.keys(), ...refs.map(ref => ref[1]),
    ])], batchSize)
    const sourceBindings = new Map()
    const claimless = new Map()
    for (const [paperId, row] of reader.readableSourcePublications(refs, publications, batchSize)) {
      const binding = [paperId, ...publicationBinding(paperId, row)]
      sourceBindings.set(JSON.stringify(binding), binding)
    }
    metrics.sourceBindings += sourceBindings.size
    const journalPapers = new Set([...sourceBindings.values()].map(binding => binding[0]))
    for (const [paperId] of publications) if (candidates.has(paperId)) journalPapers.add(paperId)
    metrics.journalPapers += journalPapers.size
    for (const paperId of journalPapers) assertNoOwnershipJournal(root, paperId)
    for (const [paperId, row] of publications) {
      if (!candidates.has(paperId)) continue
      const [kind, version, key] = publicationBinding(paperId, row)
      const binding = JSON.stringify([paperId, kind, version, key])
      const claims = candidates.get(paperId).filter(claim => claim.source_kind === kind
        && claim.version_name === version && claim.binding_key === key)
      if (!claims.length) {
        claimless.set(binding, [paperId, kind, version, key])
        continue
      }
      sourceBindings.delete(binding)
      if (!representations.has(binding)) {
        const evidence = inspectBoundOwnership(root, paperId, row, { current: true, metrics })
        representations.set(binding, { ...evidence, binding: [kind, version, key] })
      }
      const evidence = representations.get(binding)
      const groups = new Set(evidence.groups)
      for (const claim of claims) {
        if (claim.disposition !== evidence.disposition || claim.header_paper_id !== evidence.header || !groups.has(claim.group_id)) {
          throw new Error(`Published ownership disagrees with the selected representation for ${paperId}`)
        }
        mergeGroupClaim(matches, claim.group_id, paperId, evidence)
      }
    }
    for (const [key, binding] of sourceBindings) claimless.set(key, binding)
    assertCoveredBindings(db, [...claimless.values()], batchSize)
    for (const paperId of journalPapers) assertNoOwnershipJournal(root, paperId)
    return matches
  } catch (error) {
    throw ownershipUnavailable(error)
  }
}
