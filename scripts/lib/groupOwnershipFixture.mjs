import { ensureCanonicalPublicationDatabaseShape } from '../../server/paper-canonical/publicationSchema.mjs'
import { installGroupOwnershipSchema, reconcileGroupOwnership } from '../../server/paper-canonical/groupOwnership.mjs'

// Test databases and asset copies are owned exclusively by the calling fixture.
export function migrateGroupOwnershipFixture(db, root) {
  db.exec('BEGIN IMMEDIATE')
  try {
    ensureCanonicalPublicationDatabaseShape(db)
    installGroupOwnershipSchema(db)
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
  return rebuildGroupOwnershipFixture(db, root)
}

export function rebuildGroupOwnershipFixture(db, root) {
  return reconcileGroupOwnership(db, root, { rebuild: true })
}
