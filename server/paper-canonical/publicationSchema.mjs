export function ensureCanonicalPublicationDatabaseShape(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS canonical_paper_publications (
      paper_id TEXT NOT NULL,
      version_name TEXT NOT NULL,
      source_asset_version INTEGER NOT NULL,
      publication_digest TEXT NOT NULL,
      visibility TEXT NOT NULL DEFAULT 'public' CHECK (visibility IN ('staff','public','withdrawn')),
      is_current INTEGER NOT NULL DEFAULT 0 CHECK (is_current IN (0, 1)),
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (paper_id, version_name),
      UNIQUE (paper_id, source_asset_version, publication_digest)
    );
    CREATE INDEX IF NOT EXISTS idx_canonical_paper_publications_current
      ON canonical_paper_publications (paper_id, is_current);
  `)
  if (!db.prepare('PRAGMA table_info(canonical_paper_publications)').all().some(column => column.name === 'visibility')) {
    db.exec("ALTER TABLE canonical_paper_publications ADD COLUMN visibility TEXT NOT NULL DEFAULT 'public' CHECK (visibility IN ('staff','public','withdrawn'))")
  }
}
