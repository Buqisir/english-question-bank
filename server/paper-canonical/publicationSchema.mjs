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
    -- BUB-524: the three A3-sheet PDF products for a publication (upgrade pack,
    -- server/paper-import/pdfUpgradePack.mjs). Additive: dropping it serves the
    -- reviewed products again. 'disabled' is the per-paper rollback.
    CREATE TABLE IF NOT EXISTS paper_pdf_upgrade_packs (
      paper_id TEXT NOT NULL,
      publication_digest TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','disabled')),
      manifest_sha256 TEXT NOT NULL,
      manifest_byte_length INTEGER NOT NULL,
      store TEXT NOT NULL,
      page_counts_json TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (paper_id, publication_digest)
    );
  `)
  if (!db.prepare('PRAGMA table_info(canonical_paper_publications)').all().some(column => column.name === 'visibility')) {
    db.exec("ALTER TABLE canonical_paper_publications ADD COLUMN visibility TEXT NOT NULL DEFAULT 'public' CHECK (visibility IN ('staff','public','withdrawn'))")
  }
}
