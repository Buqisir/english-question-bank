// BUB-504 (BUB-503 phase 2): an on-disk cache of validated canonical consumptions.
//
// A cold paper open validates the whole publication (rebuild the Source Capture
// from its evidence files, hash, parse, schema/lineage checks, project). On the
// largest paper that is ~2.6 s of CPU and ~410 MB in the validation worker, and
// before this cache it was paid again after every restart. This layer keeps the
// result of a successful full validation (the same entry the in-memory cache
// holds) so a restarted process can reuse it.
//
// Rules (from the import storage rules thread, 2026-12-12):
// - Derived layer only. Never inside a version directory, never backed up, never
//   on R2. Deleting the directory at any time just means full validation again.
// - Written only after a full validation succeeded, through a temp file and a
//   rename, with its own sha256. Any doubt when reading (self hash, key,
//   validator identity, file fingerprint, parse error) is a miss, never an error.
// - Key = the in-memory cache key (scope, paper, consumer, contract, version,
//   publication digest, source asset version) + the validator identity: a digest
//   of every module the validation imports (static import graph from
//   publication.mjs), the schema/standard trees, imported package versions and
//   the Node version. Computed from the running release; no build id, no
//   hand-maintained version number.
// - Fingerprint = every entry of the version directory (the only place the
//   validation reads from): path, type, dev, ino, size, mtime_ns, ctime_ns. Any
//   symlink makes the version uncacheable. Racy rule (git racy-git): when any
//   entry changed less than 2 s before the fingerprint was taken, nothing is written.
// - Callers that need the source bytes still read and hash them (see the worker).
// - One directory per host; hosts never share it.
import { createHash, randomBytes } from 'node:crypto'
import { isBuiltin } from 'node:module'
import {
  closeSync, existsSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, realpathSync, renameSync, rmSync,
  statSync, utimesSync, writeFileSync,
} from 'node:fs'
import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parse } from 'acorn'

export const VALIDATED_CACHE_FORMAT = 'eqb-canonical-validated-v1'
export const VALIDATED_CACHE_LIMITS = Object.freeze({
  // One entry larger than this is not written (the largest consumption is a few MB).
  maxEntryBytes: 64 * 1024 * 1024,
  // git racy-git: a file changed this recently may change again within the same timestamp tick.
  racyNs: 2_000_000_000n,
  budgetBytes: 1024 * 1024 * 1024,
  maxAgeDays: 30,
})

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
// The validation entry points. Everything they import, transitively, is part of the identity.
const IDENTITY_ENTRIES = [
  'server/paper-canonical/publication.mjs',
  'server/paper-canonical/canonicalValidationWorker.mjs',
  'server/paper-canonical/validatedConsumptionCache.mjs',
]
// Whole trees read by data-driven validation (closures, schemas, standards), also
// when a module reads them by a computed path the import graph cannot see.
const IDENTITY_TREES = ['schemas', 'standards']

function sha256Hex(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

function moduleReferences(source, file) {
  const ast = parse(source, { ecmaVersion: 'latest', sourceType: 'module', allowHashBang: true })
  const imports = []
  const urls = []
  const pending = [ast]
  while (pending.length) {
    const node = pending.pop()
    if (!node || typeof node !== 'object') continue
    if (['ImportDeclaration', 'ExportNamedDeclaration', 'ExportAllDeclaration'].includes(node.type) && node.source) {
      imports.push(node.source.value)
    } else if (node.type === 'ImportExpression') {
      if (node.source.type !== 'Literal' || typeof node.source.value !== 'string') {
        throw new Error(`Non-literal dynamic import in ${file}`)
      }
      imports.push(node.source.value)
    } else if (node.type === 'NewExpression' && node.callee?.type === 'Identifier' && node.callee.name === 'URL'
      && node.arguments[0]?.type === 'Literal' && typeof node.arguments[0].value === 'string'
      && node.arguments[1]?.type === 'MemberExpression' && node.arguments[1].object?.type === 'MetaProperty') {
      // new URL('./x.json', import.meta.url): a file the module reads (or a worker it starts).
      urls.push(node.arguments[0].value)
    }
    for (const value of Object.values(node)) {
      if (Array.isArray(value)) pending.push(...value)
      else if (value && typeof value === 'object') pending.push(value)
    }
  }
  return { imports, urls }
}

function installedPackage(specifier, importer) {
  const name = specifier.startsWith('@') ? specifier.split('/').slice(0, 2).join('/') : specifier.split('/')[0]
  let directory = path.dirname(importer)
  while (directory !== path.dirname(directory)) {
    const manifest = path.join(directory, 'node_modules', name, 'package.json')
    if (existsSync(manifest)) {
      const installed = JSON.parse(readFileSync(manifest, 'utf8'))
      return `${installed.name}@${installed.version}`
    }
    directory = path.dirname(directory)
  }
  throw new Error(`Unresolved package ${specifier}`)
}

/**
 * The validator identity of this release: sha256 over the import graph of the
 * validation entry points (file bytes), the schema and standard trees, the
 * imported package versions and the Node version. Any change to code or data
 * the validation can reach yields a different identity, so entries written by
 * another release are never read.
 */
export function computeValidatorIdentity({ root = repositoryRoot } = {}) {
  const files = new Map()
  const packages = new Set()
  const relative = absolute => path.relative(root, absolute).split(path.sep).join('/')
  const addFile = absolute => {
    const name = relative(absolute)
    if (name.startsWith('../') || path.isAbsolute(name)) throw new Error(`Validation module outside the release: ${absolute}`)
    if (files.has(name)) return null
    const bytes = readFileSync(absolute)
    files.set(name, sha256Hex(bytes))
    return bytes
  }
  const visit = absolute => {
    const bytes = addFile(absolute)
    if (!bytes || !/\.(?:mjs|js|cjs)$/.test(absolute)) return
    const { imports, urls } = moduleReferences(bytes.toString('utf8'), relative(absolute))
    for (const specifier of imports) {
      if (isBuiltin(specifier)) continue
      if (specifier.startsWith('.')) visit(fileURLToPath(new URL(specifier, pathToFileURL(absolute))))
      else packages.add(installedPackage(specifier, absolute))
    }
    for (const reference of urls) {
      const target = fileURLToPath(new URL(reference, pathToFileURL(absolute)))
      // Directory roots (for example the repository root) are covered by the trees below.
      let stat = null
      try { stat = statSync(target) } catch { continue }
      if (stat.isFile()) visit(target)
    }
  }
  for (const entry of IDENTITY_ENTRIES) visit(path.join(root, entry))
  // Data a module reads by a computed path (path.join(import.meta.dirname, 'x.json'))
  // is invisible to the graph: every data file beside a graph module counts too.
  // validatedConsumptionCache.test.mjs traces a full validation's reads to keep this complete.
  // Only server/ and shared/ modules: scripts/ directories hold docs and run configuration.
  const moduleDirs = new Set([...files.keys()].filter(name => /\.(?:mjs|js|cjs)$/.test(name) && /^(?:server|shared)\//.test(name))
    .map(name => path.dirname(path.join(root, name))))
  for (const directory of moduleDirs) {
    for (const item of readdirSync(directory, { withFileTypes: true })) {
      if (item.isFile() && /\.(?:json|md|txt|csv|tsv)$/.test(item.name)) addFile(path.join(directory, item.name))
    }
  }
  const walk = directory => {
    for (const item of readdirSync(directory, { withFileTypes: true })) {
      const absolute = path.join(directory, item.name)
      if (item.isDirectory()) walk(absolute)
      else if (item.isFile()) addFile(absolute)
    }
  }
  for (const tree of IDENTITY_TREES) walk(path.join(root, tree))
  // Package name@version misses transitive dependency upgrades: the lock covers them.
  for (const lock of ['server/package-lock.json', 'package-lock.json']) {
    if (existsSync(path.join(root, lock))) addFile(path.join(root, lock))
  }
  const descriptor = [
    VALIDATED_CACHE_FORMAT,
    process.version,
    ...[...packages].sort(),
    ...[...files].sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0)).map(([name, hash]) => `${name}\0${hash}`),
  ].join('\n')
  return { identity: `sha256:${sha256Hex(descriptor)}`, fileCount: files.size, files: [...files.keys()].sort(), packages: [...packages].sort() }
}

let memoIdentity = null
/** The identity, computed once per thread. */
export function validatorIdentity() {
  memoIdentity ??= computeValidatorIdentity().identity
  return memoIdentity
}

/**
 * Stat fingerprint of one version directory and every entry below it:
 * relative path, type, dev, ino, size, mtime_ns and ctime_ns (bigint lstat).
 * Returns null when the directory cannot be read or holds a symlink or an
 * entry that is neither a file nor a directory (a link target could change
 * without the link's own stat changing). `newestNs` is the latest mtime/ctime
 * seen, for the racy rule.
 */
export function versionStatFingerprint(versionDir) {
  const lines = []
  let newestNs = 0n
  const record = (relative, stat, type) => {
    lines.push([relative, type, stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join('\0'))
    if (stat.mtimeNs > newestNs) newestNs = stat.mtimeNs
    if (stat.ctimeNs > newestNs) newestNs = stat.ctimeNs
  }
  const walk = (directory, prefix) => {
    const names = readdirSync(directory).sort((left, right) => (left < right ? -1 : left > right ? 1 : 0))
    for (const name of names) {
      const relative = prefix ? `${prefix}/${name}` : name
      const full = path.join(directory, name)
      const stat = lstatSync(full, { bigint: true })
      if (stat.isDirectory()) {
        record(relative, stat, 'd')
        if (!walk(full, relative)) return false
      } else if (stat.isFile()) {
        record(relative, stat, 'f')
      } else {
        return false
      }
    }
    return true
  }
  try {
    const root = lstatSync(versionDir, { bigint: true })
    if (!root.isDirectory()) return null
    record('.', root, 'd')
    if (!walk(versionDir, '')) return null
  } catch {
    return null
  }
  return { text: lines.join('\n'), newestNs }
}

function nowNs() {
  return BigInt(Date.now()) * 1_000_000n
}

/** Takes a fingerprint and the wall-clock time it was taken at. */
export function takeVersionFingerprint(versionDir) {
  const takenAtNs = nowNs()
  const fingerprint = versionStatFingerprint(versionDir)
  return fingerprint ? { ...fingerprint, takenAtNs } : null
}

function safeSegment(value) {
  return typeof value === 'string' && /^[A-Za-z0-9._-]+$/.test(value) && value !== '.' && value !== '..'
}

/** Where the entry for one in-memory cache key lives, or null when the ref is not storable. */
export function validatedEntryPath(cacheDir, ref, cacheKey) {
  if (typeof cacheDir !== 'string' || !path.isAbsolute(cacheDir)) return null
  if (!ref || !safeSegment(ref.paperId) || !/^v\d+$/.test(String(ref.versionName ?? '')) || typeof cacheKey !== 'string') return null
  return path.join(cacheDir, ref.paperId, ref.versionName, `${sha256Hex(cacheKey).slice(0, 32)}.json`)
}

function headerLine(bodySha, identity) {
  return `${VALIDATED_CACHE_FORMAT} ${bodySha} ${identity}\n`
}

/** Reads and checks the first line only (the daily pass does not need the body). */
export function readValidatedEntryHeader(file) {
  let fd
  try {
    fd = openSync(file, 'r')
    const buffer = Buffer.alloc(256)
    const count = readSync(fd, buffer, 0, buffer.length, 0)
    const text = buffer.subarray(0, count).toString('utf8')
    const end = text.indexOf('\n')
    if (end < 0) return null
    const [format, bodySha, identity, ...rest] = text.slice(0, end).split(' ')
    if (format !== VALIDATED_CACHE_FORMAT || !/^[a-f0-9]{64}$/.test(bodySha || '') || !/^sha256:[a-f0-9]{64}$/.test(identity || '') || rest.length) return null
    return { bodySha, identity, headerBytes: Buffer.byteLength(text.slice(0, end + 1)) }
  } catch {
    return null
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

/** Parses a whole entry file and checks its own digest. Returns the body or null. */
export function readValidatedEntryFile(file, { maxBytes = VALIDATED_CACHE_LIMITS.maxEntryBytes } = {}) {
  let bytes
  try {
    const stat = statSync(file)
    if (!stat.isFile() || stat.size > maxBytes + 512) return null
    bytes = readFileSync(file)
  } catch {
    return null
  }
  const newline = bytes.indexOf(0x0a)
  if (newline < 0 || newline > 256) return null
  const [format, bodySha, identity, ...rest] = bytes.subarray(0, newline).toString('utf8').split(' ')
  if (format !== VALIDATED_CACHE_FORMAT || rest.length) return null
  const body = bytes.subarray(newline + 1)
  if (sha256Hex(body) !== bodySha) return null
  try {
    const value = JSON.parse(body.toString('utf8'))
    if (!value || value.format !== VALIDATED_CACHE_FORMAT || value.identity !== identity) return null
    return value
  } catch {
    return null
  }
}

function sameRef(left, right) {
  return Boolean(left && right) && left.paperId === right.paperId && left.versionName === right.versionName
    && left.sourceAssetVersion === right.sourceAssetVersion && left.publicationDigest === right.publicationDigest
}

/**
 * Looks up the entry for (cacheKey, identity). Returns { consumption,
 * publicationSource, sourceAssetDigest, file } only when every check passes and
 * the version directory's current fingerprint equals the stored one; else null.
 */
export function readValidatedConsumption({ cacheDir, identity, cacheKey, ref, versionDir, maxBytes }) {
  const file = validatedEntryPath(cacheDir, ref, cacheKey)
  if (!file || typeof identity !== 'string') return null
  const body = readValidatedEntryFile(file, maxBytes ? { maxBytes } : undefined)
  if (!body || body.identity !== identity || body.cacheKey !== cacheKey || !sameRef(body.ref, ref)) return null
  const current = versionStatFingerprint(versionDir)
  if (!current || current.text !== body.fingerprint) return null
  const { consumption, publicationSource } = body
  if (!consumption || consumption.disposition !== 'ready' || consumption.paperId !== ref.paperId
    || consumption.publicationDigest !== ref.publicationDigest || consumption.sourceAssetVersion !== ref.sourceAssetVersion) return null
  if (!publicationSource || publicationSource.paperId !== ref.paperId || publicationSource.versionName !== ref.versionName
    || publicationSource.publicationDigest !== ref.publicationDigest) return null
  // Least recently used order for the daily budget pass. Best effort.
  try {
    const now = new Date()
    utimesSync(file, now, now)
  } catch { /* still a hit */ }
  return { consumption, publicationSource, sourceAssetDigest: body.sourceAssetDigest ?? null, fingerprint: body.fingerprint, file }
}

/**
 * Stores one fully validated entry. `before` is the fingerprint taken (with
 * takeVersionFingerprint) before the validation started. Nothing is written
 * when the directory changed since, when any entry is too recent (racy rule),
 * when the payload does not survive a JSON round trip unchanged, or when the
 * entry would be too large. Returns the reason, never throws.
 */
export function writeValidatedConsumption({ cacheDir, identity, cacheKey, ref, request, versionDir, before,
  consumption, publicationSource, sourceAssetDigest }) {
  try {
    const file = validatedEntryPath(cacheDir, ref, cacheKey)
    if (!file || typeof identity !== 'string' || !before) return 'unstorable'
    if (before.newestNs > before.takenAtNs - VALIDATED_CACHE_LIMITS.racyNs) return 'racy'
    const after = versionStatFingerprint(versionDir)
    if (!after || after.text !== before.text) return 'changed'
    if (!consumption || consumption.disposition !== 'ready' || !publicationSource) return 'not_ready'
    const payload = { consumption, publicationSource }
    const payloadJson = JSON.stringify(payload)
    // The serving thread gets the structured clone of these values; a value JSON
    // cannot carry exactly (undefined, Map, -0, typed arrays) would differ.
    if (!isDeepStrictEqual(JSON.parse(payloadJson), payload)) return 'not_json'
    const body = Buffer.from(JSON.stringify({
      format: VALIDATED_CACHE_FORMAT, identity, cacheKey, ref, request: request ?? null, fingerprint: before.text,
      writtenAt: new Date().toISOString(), sourceAssetDigest: sourceAssetDigest ?? null, consumption, publicationSource,
    }), 'utf8')
    if (body.byteLength > VALIDATED_CACHE_LIMITS.maxEntryBytes) return 'too_large'
    mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
    const temp = `${file}.tmp-${process.pid}-${randomBytes(6).toString('hex')}`
    try {
      writeFileSync(temp, Buffer.concat([Buffer.from(headerLine(sha256Hex(body), identity)), body]), { mode: 0o600, flag: 'wx' })
      renameSync(temp, file)
    } catch (error) {
      rmSync(temp, { force: true })
      throw error
    }
    return 'written'
  } catch {
    return 'error'
  }
}

/** Deletes one entry file; missing is fine. */
export function removeValidatedEntry(file) {
  try {
    rmSync(file, { force: true })
    return true
  } catch {
    return false
  }
}

/**
 * The cache directory for a release root: QUESTION_BANK_CANONICAL_VALIDATED_CACHE
 * (an absolute path, or 'off' to disable), else <root>/data/cache/canonical-validated
 * (in production release/data links to the shared data directory, outside backups).
 */
export function validatedCacheDirFromEnv(rootDir, env = process.env) {
  const value = String(env.QUESTION_BANK_CANONICAL_VALIDATED_CACHE ?? '').trim()
  if (value === 'off') return null
  const dir = value ? (path.isAbsolute(value) ? path.resolve(value) : null) : path.join(rootDir, 'data/cache/canonical-validated')
  if (!dir) return null
  // The daily pass deletes whatever it does not recognise under the cache: never
  // let it overlap the paper assets (a misconfiguration disables the cache).
  // Resolved like server/api.mjs does (a relative env value is relative to the working directory).
  const assets = env.QUESTION_BANK_PAPER_ASSET_ROOT ? path.resolve(env.QUESTION_BANK_PAPER_ASSET_ROOT) : path.join(rootDir, 'app/public/paper-assets')
  // Compare real paths where they exist (a symlinked assets root must not hide an overlap).
  const real = value => {
    let probe = value
    const rest = []
    while (probe !== path.dirname(probe)) {
      try { return path.join(realpathSync(probe), ...rest.reverse()) } catch { rest.push(path.basename(probe)); probe = path.dirname(probe) }
    }
    return value
  }
  const within = (child, parent) => child === parent || child.startsWith(`${parent}${path.sep}`)
  for (const [left, right] of [[dir, assets], [real(dir), real(assets)]]) {
    if (within(left, right) || within(right, left)) return null
  }
  return dir
}
