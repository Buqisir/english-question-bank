// BUB-325 trial rig (scratch, not committed): local site with the 28 real papers of the
// ticket-32 Canonical store + one synthetic listening paper, the group-ownership index,
// one owner account, API on 9922 and Vite (with HMR) on 5309.
// Usage (repo root): node <this> [--reuse]   (--reuse keeps the seeded data dir)
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, rmSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { DatabaseSync } from 'node:sqlite'

const ROOT = '/home/user/english-question-bank'
const DATA = process.env.BUB325_DATA || path.join(path.dirname(new URL(import.meta.url).pathname), 'data')
const API_PORT = 9922, WEB_PORT = 5309
export const OWNER = { username: 'owner', password: 'bub325-owner-pw-1' }
const imp = p => import(pathToFileURL(path.join(ROOT, p)).href)
const db = path.join(DATA, 'qb.sqlite'), udb = path.join(DATA, 'ud.sqlite'), assets = path.join(DATA, 'assets')

if (!(process.argv.includes('--reuse') && existsSync(db))) {
  rmSync(DATA, { recursive: true, force: true }); mkdirSync(DATA, { recursive: true })
  const { seedFullCanonicalStore } = await imp('scripts/lib/canonicalFullSeed.mjs')
  const seeded = seedFullCanonicalStore({ repositoryRoot: ROOT, bankDbPath: db, paperAssetsDir: assets })
  console.log('[seed] real papers', seeded.papers.filter(p => !p.skipped).length)
  // Synthetic listening paper (the only local Canonical paper with listening).
  await imp('scripts/lib/reviewTestLockRoot.mjs')
  const { reviewBuildIdentityProvider } = await imp('server/import-review/reviewBuildIdentity.mjs')
  await reviewBuildIdentityProvider().ready()
  process.env.EQB_ANALYZED_PACKAGE_FIXTURE_ONLY = '1'
  const { makeReviewRoot } = await imp('scripts/verify-universal-nck1-publish.mjs')
  delete process.env.EQB_ANALYZED_PACKAGE_FIXTURE_ONLY
  const { finalizeReviewFixture, freezeReviewFixture, publicationFixtureInput } = await imp('scripts/lib/reviewPublicationFixture.mjs')
  const { publishUniversalNck1Import } = await imp('server/paper-import/publisher.mjs')
  const { loadCanonicalImportRequest } = await imp('server/paper-canonical/importRequest.mjs')
  const paperId = 'paper-mock-listening-2026'
  const fixture = makeReviewRoot(path.join(DATA, 'review-listening'), paperId, undefined, { listening: true })
  freezeReviewFixture(fixture.reviewRoot)
  const reviewed = finalizeReviewFixture({ directory: fixture.reviewRoot, output: path.join(DATA, 'pub-listening') })
  const bank = new DatabaseSync(db)
  publishUniversalNck1Import({ ...publicationFixtureInput(reviewed), reviewRootDir: fixture.reviewRoot,
    approvedManifest: reviewed.manifest, approvedIdentity: { ...reviewed.approval },
    canonicalRequest: loadCanonicalImportRequest(fixture.requestPath), db: bank, paperAssetsDir: assets })
  bank.close()
  console.log('[seed] listening fixture', paperId)
  for (const command of ['migrate', 'backfill', 'check']) {
    const r = spawnSync('node', ['scripts/paper-group-ownership.mjs', command, `--db=${db}`, `--assets=${assets}`, '--exclusive'], { cwd: ROOT, encoding: 'utf8' })
    console.log(`[ownership ${command}]`, r.status, (r.stdout + r.stderr).trim().split('\n').slice(-2).join(' | '))
    if (r.status !== 0) process.exit(1)
  }
  const u = spawnSync('node', ['scripts/create-user.mjs', '--username', OWNER.username, '--password', OWNER.password, '--role', 'owner'],
    { cwd: ROOT, env: { ...process.env, USER_DATA_DB: udb }, encoding: 'utf8' })
  if (u.status !== 0) { console.error(u.stderr); process.exit(1) }
}

const env = { ...process.env, QUESTION_BANK_DB: db, USER_DATA_DB: udb, QUESTION_BANK_PAPER_ASSET_ROOT: assets, QUESTION_BANK_API_PORT: String(API_PORT) }
const api = spawn('node', ['server/api.mjs'], { cwd: ROOT, env, stdio: 'inherit', detached: true })
process.env.QUESTION_BANK_API_PORT = String(API_PORT)
const vite = await import(pathToFileURL(path.join(ROOT, 'app/node_modules/vite/dist/node/index.js')).href)
const server = await vite.createServer({ configFile: path.join(ROOT, 'app/vite.config.ts'), root: path.join(ROOT, 'app'),
  logLevel: 'warn', server: { host: '127.0.0.1', port: WEB_PORT, strictPort: true } })
await server.listen()
for (let i = 0; i < 60; i++) {
  try { const r = await fetch(`http://127.0.0.1:${API_PORT}/api/health`); if (r.status < 500) break } catch {}
  await new Promise(r => setTimeout(r, 500))
}
console.log(`rig ready http://127.0.0.1:${WEB_PORT}`)
const bye = async () => { try { process.kill(-api.pid, 'SIGKILL') } catch {} await server.close(); process.exit(0) }
process.on('SIGINT', bye); process.on('SIGTERM', bye)
