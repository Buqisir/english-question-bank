import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { ensureCanonicalPublicationDatabaseShape } from '../server/paper-canonical/publicationSchema.mjs'
import {
  installGroupOwnershipSchema, invalidateGroupOwnership, reconcileGroupOwnership,
} from '../server/paper-canonical/groupOwnership.mjs'

const [command, ...args] = process.argv.slice(2)
const option = name => args.find(arg => arg.startsWith(`--${name}=`))?.slice(name.length + 3)
const filename = option('db')
const root = option('assets')
if (!['migrate', 'backfill', 'check', 'invalidate'].includes(command)
  || !filename || (['backfill', 'check'].includes(command) && !root)
  || !args.includes('--exclusive') || new Set(args.map(arg => arg.split('=')[0])).size !== args.length
  || args.some(arg => !/^--(?:db=.+|assets=.+|exclusive)$/.test(arg))) {
  console.error('Usage: node scripts/paper-group-ownership.mjs <migrate|backfill|check|invalidate> --db=<bank.sqlite> [--assets=<paper-assets>] --exclusive')
  console.error('--exclusive confirms the actual bank and asset root are isolated from all other file writers and readers.')
  process.exit(2)
}

const db = new DatabaseSync(resolve(filename), { open: false })
try {
  if (command !== 'migrate' && !existsSync(resolve(filename))) throw new Error('Bank database does not exist')
  db.open()
  db.exec('PRAGMA foreign_keys = ON')
  if (command === 'migrate') {
    db.exec('BEGIN IMMEDIATE')
    if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'paper_asset_versions'").get()) {
      db.exec(readFileSync(new URL('../data/sql/schema.sql', import.meta.url), 'utf8'))
    }
    ensureCanonicalPublicationDatabaseShape(db)
    installGroupOwnershipSchema(db)
    db.exec('COMMIT')
    console.log(JSON.stringify({ migrated: true }))
  } else if (command === 'invalidate') {
    invalidateGroupOwnership(db)
    console.log(JSON.stringify({ invalidated: true }))
  } else {
    const result = reconcileGroupOwnership(db, resolve(root), { rebuild: command === 'backfill' })
    console.log(JSON.stringify(result))
    if (!result.ready) process.exitCode = 1
  }
} catch (error) {
  if (db.isOpen && db.isTransaction) db.exec('ROLLBACK')
  console.error(error)
  process.exitCode = 1
} finally {
  if (db.isOpen) db.close()
}
