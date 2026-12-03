import { readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { legacyAssetPublication } from './visibility.mjs'
import {
  assertNoOwnershipJournal, inspectBoundOwnership, inspectOwnershipRoot, sameOwnership,
} from './groupOwnershipAssets.mjs'

const deriverVersion = 1
const registry = {
  canonical_paper_publications: ['paper_id', 'version_name', 'source_asset_version', 'publication_digest', 'visibility', 'is_current'],
  paper_asset_versions: ['paper_id', 'asset_version', 'version_name', 'source_file_sha256', 'status'],
}

function tableExists(db, name) {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?").get(name))
}

export function installGroupOwnershipSchema(db) {
  if (!db.isTransaction) throw new Error('Ownership migration requires an explicit transaction')
  const existing = ownershipState(db)
  db.exec(`
    CREATE TABLE IF NOT EXISTS paper_group_ownership_coverage (
      id INTEGER PRIMARY KEY,
      paper_id TEXT NOT NULL,
      source_kind TEXT NOT NULL CHECK (source_kind IN ('canonical', 'legacy')),
      version_name TEXT NOT NULL,
      binding_key TEXT NOT NULL,
      header_paper_id TEXT,
      disposition TEXT NOT NULL CHECK (disposition IN ('parsed', 'absent', 'ignored_invalid')),
      UNIQUE (paper_id, source_kind, version_name, binding_key)
    );
    CREATE TABLE IF NOT EXISTS paper_group_ownership_claims (
      coverage_id INTEGER NOT NULL REFERENCES paper_group_ownership_coverage(id) ON DELETE CASCADE,
      group_id TEXT NOT NULL,
      PRIMARY KEY (coverage_id, group_id)
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS idx_paper_group_ownership_claims_group
      ON paper_group_ownership_claims (group_id, coverage_id);
    CREATE TABLE IF NOT EXISTS paper_group_ownership_state (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      deriver_version INTEGER NOT NULL,
      source_epoch INTEGER NOT NULL,
      verified_epoch INTEGER
    );
    INSERT OR IGNORE INTO paper_group_ownership_state VALUES (1, ${deriverVersion}, 0, NULL);
    UPDATE paper_group_ownership_state SET deriver_version = ${deriverVersion}, verified_epoch = NULL
      WHERE deriver_version <> ${deriverVersion};
    CREATE INDEX IF NOT EXISTS idx_options_question ON options (question_id);
  `)
  if (!existing?.deriver_version) db.exec('UPDATE paper_group_ownership_state SET verified_epoch = NULL WHERE id = 1')
  for (const [table, columns] of Object.entries(registry)) {
    for (const event of ['insert', 'update', 'delete']) {
      const name = `paper_group_ownership_${table}_${event}`
      const exists = db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'trigger' AND name = ?").get(name)
      if (exists) continue
      const changed = event === 'update'
        ? `WHEN ${columns.map(column => `OLD.${column} IS NOT NEW.${column}`).join(' OR ')}`
        : ''
      db.exec(`
        CREATE TRIGGER ${name} AFTER ${event} ON ${table} ${changed}
        BEGIN
          UPDATE paper_group_ownership_state SET source_epoch = source_epoch + 1 WHERE id = 1;
        END;
        UPDATE paper_group_ownership_state SET verified_epoch = NULL WHERE id = 1;
      `)
    }
  }
}

export function ownershipState(db) {
  const tables = db.prepare(`SELECT count(*) AS count FROM sqlite_schema WHERE type = 'table' AND name IN
    ('paper_group_ownership_coverage', 'paper_group_ownership_claims', 'paper_group_ownership_state')`).get()
  if (tables.count === 0) return null
  if (tables.count !== 3) return {}
  return db.prepare('SELECT * FROM paper_group_ownership_state WHERE id = 1').get() ?? {}
}

export function ownershipReady(state) {
  return state?.deriver_version === deriverVersion && state.source_epoch === state.verified_epoch
}

export function invalidateGroupOwnership(db) {
  if (db.isTransaction) throw new Error('Ownership invalidation must commit independently')
  if (tableExists(db, 'paper_group_ownership_state')) {
    db.exec('UPDATE paper_group_ownership_state SET verified_epoch = NULL WHERE id = 1')
  }
}

export function canonicalOwnershipBinding(row) {
  return ['canonical', row.version_name, row.publication_digest]
}

export function legacyOwnershipBinding(paperId, row) {
  return ['legacy', row.registeredVersionName ?? row.version_name, JSON.stringify([paperId, row.assetVersion, row.sourceHash])]
}

function registeredBindings(db, paperId) {
  const where = paperId === undefined ? '' : 'WHERE paper_id = ?'
  const params = paperId === undefined ? [] : [paperId]
  return [
    ...db.prepare(`SELECT * FROM canonical_paper_publications ${where}`).all(...params).map(row => ({
      paperId: row.paper_id, row, binding: canonicalOwnershipBinding(row), current: row.is_current === 1,
    })),
    ...db.prepare(`SELECT * FROM paper_asset_versions ${where} ${where ? 'AND' : 'WHERE'} status = 'published'`)
      .all(...params).map(record => {
        const row = legacyAssetPublication(record)
        return { paperId: record.paper_id, row, binding: legacyOwnershipBinding(record.paper_id, row), current: true }
      }),
  ]
}

function derive(root, entry, metrics) {
  return inspectBoundOwnership(resolve(root), entry.paperId, entry.row, { current: entry.current, reconcile: true, metrics })
}

function persistence(db) {
  const coverage = db.prepare(`
    SELECT * FROM paper_group_ownership_coverage
    WHERE paper_id = ? AND source_kind = ? AND version_name = ? AND binding_key = ?
  `)
  const groups = db.prepare('SELECT group_id FROM paper_group_ownership_claims WHERE coverage_id = ?')
  return {
    lookup(paperId, binding) {
      const row = coverage.get(paperId, ...binding)
      return row && {
        disposition: row.disposition, header: row.header_paper_id,
        groups: groups.all(row.id).map(claim => claim.group_id).sort(),
      }
    },
    record(paperId, binding, evidence) {
      const old = coverage.get(paperId, ...binding)
      if (old) {
        db.prepare('UPDATE paper_group_ownership_coverage SET header_paper_id = ?, disposition = ? WHERE id = ?')
          .run(evidence.header, evidence.disposition, old.id)
        db.prepare('DELETE FROM paper_group_ownership_claims WHERE coverage_id = ?').run(old.id)
      }
      const id = old?.id ?? db.prepare(`
        INSERT INTO paper_group_ownership_coverage
          (paper_id, source_kind, version_name, binding_key, header_paper_id, disposition)
        VALUES (?, ?, ?, ?, ?, ?) RETURNING id
      `).get(paperId, ...binding, evidence.header, evidence.disposition).id
      const claim = db.prepare('INSERT INTO paper_group_ownership_claims VALUES (?, ?)')
      for (const group of evidence.groups) claim.run(id, group)
    },
  }
}

function ownershipStateForWriter(db) {
  const state = ownershipState(db)
  if (state && state.deriver_version !== deriverVersion) {
    throw new Error('Ownership schema is incomplete or incompatible; run the explicit migration')
  }
  return state
}

export function beginOwnershipWrite(db) {
  if (!db.isTransaction) throw new Error('Ownership write must share the bank transaction')
  return ownershipStateForWriter(db)
}

// Capture only bindings whose verified representation depends on the old latest.
export function captureOwnershipSelectorChange(db, root, paperId, initial) {
  if (!initial) return new Map()
  if (!db.isTransaction) throw new Error('Ownership proof must share the bank transaction')
  const store = persistence(db)
  const retirements = new Map()
  for (const entry of registeredBindings(db, paperId)) {
    const old = store.lookup(paperId, entry.binding)
    if (!old && ownershipReady(initial)) throw new Error(`Publication ownership drift for ${paperId}`)
    if (!entry.current || !old) continue
    const evidence = derive(root, entry)
    if (!sameOwnership(old, evidence)) throw new Error(`Publication ownership drift for ${paperId}`)
    if (evidence.missingArchivePath) retirements.set(JSON.stringify(entry.binding), evidence.missingArchivePath)
  }
  return retirements
}

// Both publishers update one paper under their existing writer lock. Compare
// untouched coverage before advancing the epoch and never repair prior staleness.
export function refreshPublishedOwnership(db, root, paperId, initial, retirements) {
  if (!initial) return
  if (!db.isTransaction) throw new Error('Ownership refresh must share the bank transaction')
  const store = persistence(db)
  const bindings = registeredBindings(db, paperId)
  const finalKeys = new Set(bindings.map(entry => JSON.stringify(entry.binding)))
  for (const entry of bindings) {
    const evidence = derive(root, entry)
    const old = store.lookup(paperId, entry.binding)
    if (!old) store.record(paperId, entry.binding, evidence)
    else if (!sameOwnership(old, evidence)) {
      const expectedArchive = retirements?.get(JSON.stringify(entry.binding))
      if (!expectedArchive || evidence.disposition !== 'absent' || evidence.selectedPath !== expectedArchive) {
        throw new Error(`Publication ownership drift for ${paperId}`)
      }
      store.record(paperId, entry.binding, evidence)
    } else if (retirements?.has(JSON.stringify(entry.binding)) && !evidence.missingArchivePath) {
      throw new Error(`Publication ownership drift for ${paperId}`)
    }
  }
  const covered = db.prepare(`
    SELECT id, source_kind, version_name, binding_key FROM paper_group_ownership_coverage WHERE paper_id = ?
  `).all(paperId)
  for (const row of covered) {
    if (finalKeys.has(JSON.stringify([row.source_kind, row.version_name, row.binding_key]))) continue
    db.prepare('DELETE FROM paper_group_ownership_claims WHERE coverage_id = ?').run(row.id)
    db.prepare('DELETE FROM paper_group_ownership_coverage WHERE id = ?').run(row.id)
  }
  if (ownershipReady(initial)) db.exec('UPDATE paper_group_ownership_state SET verified_epoch = source_epoch WHERE id = 1')
}

// Recovery can inspect a dirty index, but cannot certify it. A migrated bank
// needs proof for committed/restored bindings before journal cleanup.
export function verifyPublishedOwnership(db, root, paperId) {
  if (!ownershipStateForWriter(db)) return
  const store = persistence(db)
  for (const entry of registeredBindings(db, paperId)) {
    const actual = derive(root, entry)
    const prior = store.lookup(paperId, entry.binding)
    if (!prior || !sameOwnership(actual, prior)) throw new Error(`Unverified publication ownership for ${paperId}`)
  }
}

export function reconcileGroupOwnership(db, root, { rebuild = false } = {}) {
  if (db.isTransaction) throw new Error('Ownership reconciliation owns its transaction')
  const state = ownershipState(db)
  if (!state || state.deriver_version !== deriverVersion) throw new Error('Run the explicit ownership migration first')
  if (rebuild) invalidateGroupOwnership(db)
  db.exec('BEGIN IMMEDIATE')
  try {
    const before = inspectOwnershipRoot(root)
    const directories = new Set(readdirSync(root, { withFileTypes: true })
      .filter(entry => entry.isDirectory()).map(entry => entry.name))
    for (const paperId of directories) assertNoOwnershipJournal(root, paperId)
    const bindings = registeredBindings(db).sort((left, right) =>
      JSON.stringify([left.paperId, ...left.binding]).localeCompare(JSON.stringify([right.paperId, ...right.binding])))
    if (bindings.length && !bindings.some(entry => directories.has(entry.paperId))) {
      throw new Error('Ownership asset root contains no registered paper directory')
    }
    const metrics = { files: 0, bytes: 0, shaBytes: 0, representations: 0 }
    const store = persistence(db)
    let drift = db.prepare('SELECT count(*) AS count FROM paper_group_ownership_coverage').get().count !== bindings.length
    if (rebuild) {
      db.exec('DELETE FROM paper_group_ownership_claims; DELETE FROM paper_group_ownership_coverage')
    }
    let claims = 0
    for (const entry of bindings) {
      const evidence = derive(root, entry, metrics)
      claims += evidence.groups.length
      if (rebuild) store.record(entry.paperId, entry.binding, evidence)
      else {
        const prior = store.lookup(entry.paperId, entry.binding)
        if (!prior || !sameOwnership(prior, evidence)) drift = true
      }
    }
    const after = inspectOwnershipRoot(root)
    if (['dev', 'ino', 'mtimeNs', 'ctimeNs'].some(key => before[key] !== after[key])) {
      throw new Error('Asset root changed during reconciliation')
    }
    if (rebuild) {
      db.exec('UPDATE paper_group_ownership_state SET verified_epoch = source_epoch WHERE id = 1')
    } else {
      drift ||= db.prepare('SELECT count(*) AS count FROM paper_group_ownership_claims').get().count !== claims
      if (drift) db.exec('UPDATE paper_group_ownership_state SET verified_epoch = NULL WHERE id = 1')
    }
    db.exec('COMMIT')
    return { ready: ownershipReady(ownershipState(db)), drift: !rebuild && drift, bindings: bindings.length, claims, ...metrics }
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK')
    invalidateGroupOwnership(db)
    throw error
  }
}
