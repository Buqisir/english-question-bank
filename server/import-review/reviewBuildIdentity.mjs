import { REVIEW_IDENTITY_BUDGET } from './reviewRecoveryPolicy.mjs'
import { createHash } from 'node:crypto'
import { isBuiltin } from 'node:module'
import { lstatSync, readdirSync, readFileSync, realpathSync, existsSync, watch } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parse } from 'acorn'
import { Worker } from 'node:worker_threads'
import { digestJson, stableStringify } from '../../shared/paper-canonical/stable.mjs'

export const REVIEW_TARGET_BUILD_VERSION = 'review-target-build-v1'
const workerUrl = new URL('./reviewCompatibilityWorker.mjs', import.meta.url)
const releaseRoot = realpathSync(fileURLToPath(new URL('../../', workerUrl)))
// Temp directories and Secrets do not affect content. These non-secret values
// select execution behavior, public URLs or source conversion tools.
const runtimeKeys = ['NODE_ENV', 'EQB_ANALYZED_PACKAGE_FIXTURE_ONLY',
  'QUESTION_BANK_PUBLIC_ORIGIN', 'SOFFICE_PATH', 'PDFTOCAIRO_PATH']
const coveredDirectories = ['server', 'shared', 'standards', 'schemas', 'prompts', 'scripts/import-pipeline']
const graphEntries = [
  'server/import-review/reviewCompatibilityWorker.mjs',
  'server/import-review/finalizeWorker.mjs',
  'server/import-review/singlePaperPromotion.mjs',
  'server/paper-import/publisher.mjs',
  'server/api.mjs',
  'server/import-review/reviewBuildIdentityWorker.mjs',
]
// Deliberately narrow exclusions. server/exports is executable code, so it is
// included. Pipeline code and registry JSON stay in the conservative union;
// mutable per-paper workspaces are content inputs, bound by sealed subjects.
export const REVIEW_BUILD_EXCLUSIONS = Object.freeze([
  { rule: 'any node_modules directory', reason: 'Dependency sources use lockfiles and installed package versions instead' },
  { rule: 'any .git, __pycache__ directory or .DS_Store file', reason: 'VCS, interpreter cache and OS metadata are not runtime inputs' },
  { rule: 'server/**/{fixtures,test-fixtures,__fixtures__,testdata}/**', reason: 'Synthetic test data is not deployed content authority' },
  { rule: 'server/**/{data,db,uploads,logs,tmp,.cache,coverage}/**', reason: 'Mutable databases, uploads, logs and generated runtime/test artifacts are bound separately' },
  { rule: 'scripts/import-pipeline/papers/**', reason: 'Mutable import workspaces are bound by revision subjects and sealed-file checks, not release identity' },
  { rule: 'any secrets directory, .env* or *.pem / *.key file', reason: 'Secrets are never fingerprint inputs' },
  { rule: 'server/**/*.sqlite{,-wal,-shm,-journal} and server/**/*.db{,-wal,-shm,-journal}', reason: 'Database bytes are mutable evidence, not a release identity' },
])
function excluded(name) {
  const parts = name.split('/')
  const leaf = parts.at(-1)
  return parts.some(part => ['node_modules', '.git', '__pycache__', 'secrets'].includes(part))
    || leaf === '.DS_Store' || leaf.startsWith('.env') || /\.(?:pem|key)$/.test(leaf)
    || name === 'scripts/import-pipeline/papers' || name.startsWith('scripts/import-pipeline/papers/')
    || (parts[0] === 'server' && (parts.some(part => [
      'fixtures', 'test-fixtures', '__fixtures__', 'testdata', 'data', 'db', 'uploads', 'logs', 'tmp', '.cache', 'coverage',
    ].includes(part)) || /\.(?:sqlite|db)(?:-wal|-shm|-journal)?$/.test(leaf)))
}
const relative = absolute => path.relative(releaseRoot, absolute).split(path.sep).join('/')
const inside = absolute => {
  const value = relative(absolute)
  return value !== '..' && !value.startsWith('../') && !path.isAbsolute(value)
}
function unavailable(reasonCode, message) {
  return Object.assign(new Error(message), { code: 'REVIEW_TARGET_IDENTITY_UNAVAILABLE', reasonCode })
}
function invalid(message) {
  return Object.assign(new Error(message), { code: 'REVIEW_TARGET_IDENTITY_INVALID' })
}

function assertExecutionRoot({ repoRoot, workerModuleUrl } = {}) {
  if (repoRoot !== undefined && realpathSync(repoRoot) !== releaseRoot) {
    throw Object.assign(new Error('Target root differs from the executing worker release'), { code: 'REVIEW_TARGET_ROOT_MISMATCH' })
  }
  if (workerModuleUrl !== undefined && new URL(workerModuleUrl).href !== workerUrl.href) {
    throw Object.assign(new Error('Target worker URL differs from the executing worker module'), { code: 'REVIEW_TARGET_ROOT_MISMATCH' })
  }
}

function moduleSpecifiers(source, file) {
  const ast = parse(source, { ecmaVersion: 'latest', sourceType: 'module', allowHashBang: true })
  const specifiers = []
  const pending = [ast]
  while (pending.length) {
    const node = pending.pop()
    if (!node || typeof node !== 'object') continue
    if (['ImportDeclaration', 'ExportNamedDeclaration', 'ExportAllDeclaration'].includes(node.type) && node.source) {
      specifiers.push(node.source.value)
    } else if (node.type === 'ImportExpression') {
      const value = node.source.type === 'Literal' && typeof node.source.value === 'string'
        ? node.source.value
        : node.source.type === 'TemplateLiteral' && node.source.expressions.length === 0
          ? node.source.quasis[0].value.cooked : null
      if (value === null) throw invalid(`Non-literal dynamic import in ${file}`)
      specifiers.push(value)
    }
    for (const value of Object.values(node)) {
      if (Array.isArray(value)) pending.push(...value)
      else if (value && typeof value === 'object') pending.push(value)
    }
  }
  return specifiers
}

const vanished = error => error?.code === 'ENOENT' || error?.code === 'ENOTDIR'
// What tells that a file is still the one that was read. ctime cannot be set back by a program that restores mtime.
function fileMark(absolute) {
  try {
    const found = lstatSync(absolute, { bigint: true }), { dev, ino, mode, size, mtimeNs, ctimeNs } = found
    if (found.isSymbolicLink()) return 'link' // says nothing about what it points to: never remembered
    return `${dev} ${ino} ${mode} ${size} ${mtimeNs} ${ctimeNs}`
  } catch (error) {
    if (vanished(error)) return 'none'
    throw error
  }
}
/**
 * BUB-767: a server process runs one release directory from start to end, and reading it whole takes that server
 * 5-8 s of each finalize. So it is read whole once; afterwards this only asks whether every file in it is still
 * the same one: all covered directories listed again, and `others`, what was read, or looked for in vain, elsewhere.
 */
function releaseMarks(others) {
  const marks = new Map(others.map(name => [name, fileMark(path.join(releaseRoot, name))]))
  function list(directory) {
    for (const item of readdirSync(path.join(releaseRoot, directory), { withFileTypes: true })) {
      const name = `${directory}/${item.name}`
      if (excluded(name)) continue
      if (item.isDirectory()) list(name)
      else marks.set(name, fileMark(path.join(releaseRoot, name)))
    }
  }
  for (const directory of coveredDirectories) list(directory)
  return marks
}
const marksDigest = marks => createHash('sha256').update(JSON.stringify([...marks].sort(([a], [b]) => a < b ? -1 : 1))).digest('hex')
/** `known` is what an earlier whole read in this process left: { digest, others }. */
export function releaseUnchanged(known) {
  try { return marksDigest(releaseMarks(known.others)) === known.digest } catch { return false } // then it is read whole
}
// A file changed again within one clock tick keeps its ctime, so one changed this recently is not trusted.
const SETTLED_MS = 2_000

// No caller-supplied root can label a different release. The worker also calls
// this using its own import.meta.url, independently of the supervising process.
export function computeReviewBuildIdentity(options = {}) {
  assertExecutionRoot(options)
  const started = performance.now(), startedAt = Date.now()
  try {
    const files = new Map()
    // Taken before each read and compared with all of them at the end: nothing was edited while it was being read.
    const before = new Map()
    const mark = absolute => { if (!before.has(relative(absolute))) before.set(relative(absolute), fileMark(absolute)) }
    const installedPackages = new Map()
    const importedPackages = new Map()
    function addFile(absolute) {
      if (!inside(absolute) || !inside(realpathSync(absolute))) throw invalid('Module escaped the executing release')
      const name = relative(absolute)
      if (excluded(name)) throw invalid(`Excluded runtime dependency: ${name}`)
      if (files.has(name)) return false
      mark(absolute)
      if (lstatSync(absolute).isSymbolicLink()) throw invalid(`Symlink in target build: ${name}`)
      const bytes = readFileSync(absolute)
      files.set(name, { repoRelativePosixPath: name,
        sha256: `sha256:${createHash('sha256').update(bytes).digest('hex')}`, byteLength: bytes.length })
      return bytes
    }
    function packageFor(absolute) {
      let directory = path.dirname(absolute)
      while (directory !== path.dirname(directory)) {
        const manifest = path.join(directory, 'package.json')
        mark(manifest)
        if (existsSync(manifest)) return JSON.parse(readFileSync(manifest, 'utf8'))
        directory = path.dirname(directory)
      }
      throw invalid('Imported package has no installed manifest')
    }
    function follow(specifier, importer) {
      if (isBuiltin(specifier)) return
      let absolute
      if (specifier.startsWith('.') || specifier.startsWith('file:')) {
        absolute = fileURLToPath(new URL(specifier, pathToFileURL(importer)))
      } else if (path.isAbsolute(specifier)) absolute = specifier
      else {
        const name = specifier.startsWith('@') ? specifier.split('/').slice(0, 2).join('/') : specifier.split('/')[0]
        let directory = path.dirname(importer)
        while (directory !== path.dirname(directory)) {
          const manifest = path.join(directory, 'node_modules', name, 'package.json')
          mark(manifest)
          if (existsSync(manifest)) {
            const installed = JSON.parse(readFileSync(manifest, 'utf8'))
            importedPackages.set(installed.name, installed.version)
            return
          }
          directory = path.dirname(directory)
        }
        throw invalid(`Unresolved module ${specifier} from ${relative(importer)}`)
      }
      absolute = path.resolve(absolute)
      if (absolute.split(path.sep).includes('node_modules')) {
        const installed = packageFor(absolute)
        importedPackages.set(installed.name, installed.version)
        return
      }
      const name = relative(absolute)
      if (/^app\/(?:src|dist)\//.test(name)) {
        // Frontend code is not implicitly content authority. If a future
        // comparator imports it, require an explicit reviewed content reason.
        throw invalid(`Undeclared frontend content dependency: ${relative(importer)} -> ${name}`)
      }
      visit(absolute)
    }
    function visit(absolute) {
      const bytes = addFile(absolute)
      if (/\.(?:[cm]?ts|tsx|jsx)$/.test(absolute)) throw invalid(`Unsupported module grammar: ${relative(absolute)}`)
      if (bytes === false || !/\.(?:mjs|js|cjs)$/.test(absolute)) return
      for (const specifier of moduleSpecifiers(bytes.toString('utf8'), relative(absolute))) follow(specifier, absolute)
    }
    // Multiple execution entries extend the broad directory union with actual
    // repository dependencies outside it. Parsing does not execute API/publisher.
    for (const entry of graphEntries) visit(path.join(releaseRoot, entry))
    // BUB-486: an entry that vanishes while the covered trees are walked (a concurrent verifier's
    // temp directory) is simply not part of this identity. In dev its removal is a watched event
    // that bumps the generation, so this result is discarded and recomputed. Production has no
    // watcher, so this also relaxes it: a deploy in place during the walk drops the vanished
    // entry instead of failing (that tree is mixed either way; releases are not changed in place). Graph imports stay strict: a missing module still fails.
    function data(directory, nested = false) {
      let items
      try { items = readdirSync(directory, { withFileTypes: true }) } catch (error) {
        if (vanished(error) && nested) return
        throw error
      }
      for (const item of items) {
        const absolute = path.join(directory, item.name)
        if (excluded(relative(absolute))) continue
        if (item.isSymbolicLink()) throw invalid(`Symlink in runtime data: ${relative(absolute)}`)
        if (item.isDirectory()) data(absolute, true)
        else if (item.isFile()) {
          try { addFile(absolute) } catch (error) { if (!vanished(error)) throw error }
        }
      }
    }
    for (const directory of coveredDirectories) data(path.join(releaseRoot, directory))
    // Packages are represented by the runtime lock plus every installed locked
    // version (including transitive dependencies); dependency bytes remain
    // under the trusted lockfile/install/deployment boundary.
    const lockPath = path.join(releaseRoot, 'server/package-lock.json')
    addFile(path.join(releaseRoot, 'server/package.json'))
    addFile(lockPath)
    const lock = JSON.parse(readFileSync(lockPath, 'utf8'))
    for (const [packagePath, entry] of Object.entries(lock.packages)) {
      if (!packagePath.includes('node_modules/') || !entry.version) continue
      const manifest = path.join(path.dirname(lockPath), packagePath, 'package.json')
      mark(manifest)
      if (!existsSync(manifest)) continue // Optional/platform-specific installs.
      const installed = JSON.parse(readFileSync(manifest, 'utf8'))
      if (installed.version !== entry.version) throw invalid(`Installed package differs from lock: ${installed.name}`)
      installedPackages.set(`${installed.name}@${installed.version}`, {
        packagePath: `server/${packagePath}`, name: installed.name, version: installed.version,
      })
    }
    for (const [name, version] of importedPackages) {
      if (!installedPackages.has(`${name}@${version}`)) throw invalid(`Imported package is not locked: ${name}`)
    }
    const descriptor = { schemaVersion: REVIEW_TARGET_BUILD_VERSION, moduleGraphVersion: 'review-target-union-import-graph-v3',
      coveredDirectories, graphEntries, exclusions: REVIEW_BUILD_EXCLUSIONS,
      files: [...files.values()].sort((a, b) => a.repoRelativePosixPath < b.repoRelativePosixPath ? -1 : a.repoRelativePosixPath > b.repoRelativePosixPath ? 1 : 0),
      installedPackages: [...installedPackages.values()].sort((a, b) => a.packagePath < b.packagePath ? -1 : a.packagePath > b.packagePath ? 1 : 0),
      nodeVersion: process.version, runtimeConfig: Object.fromEntries(runtimeKeys.map(key => [key, process.env[key] ?? null])) }
    const serialized = stableStringify(descriptor)
    function unchangedSince() {
      const others = [...before.keys()].filter(name => excluded(name) || !coveredDirectories.some(directory => name.startsWith(`${directory}/`)))
      let after
      try { after = releaseMarks(others) } catch { return null }
      const latest = BigInt(startedAt - SETTLED_MS) * 1_000_000n
      for (const [name, value] of after) {
        if (before.get(name) !== value || value === 'link' || (value !== 'none' && BigInt(value.split(' ').at(-1)) > latest)) return null
      }
      return before.size === after.size ? { digest: marksDigest(after), others } : null
    }
    return Object.freeze({ ...descriptor, targetBuildId: digestJson(descriptor), releaseRoot,
      ...(options.remember ? { known: unchangedSince() } : {}),
      metrics: { fileCount: files.size, inputBytes: [...files.values()].reduce((sum, file) => sum + file.byteLength, 0),
        descriptorBytes: Buffer.byteLength(serialized), computeMs: performance.now() - started } })
  } catch (error) {
    if (error.code === 'REVIEW_TARGET_IDENTITY_INVALID') throw error
    if (['EIO', 'EBUSY', 'EAGAIN', 'EMFILE', 'ENFILE', 'ETIMEDOUT'].includes(error.code)) {
      throw unavailable('IO_ERROR', 'Unable to read executing release')
    }
    throw invalid(`Unable to fingerprint executing release: ${error.message}`)
  }
}

// Submission revalidation and optional evidence preparation run in a bounded
// thread. The main thread receives IDs, measurements and precomputed SQL values.
export async function computeReviewBuildIdentityAsync(options = {}) {
  assertExecutionRoot(options)
  const worker = new Worker(new URL('./reviewBuildIdentityWorker.mjs', import.meta.url), {
    resourceLimits: { maxOldGenerationSizeMb: REVIEW_IDENTITY_BUDGET.heapMb },
    workerData: { prepareWrite: options.prepareWrite, remember: options.remember, known: options.known },
  })
  let timer
  let onAbort
  try {
    const result = await new Promise((resolve, reject) => {
      onAbort = () => reject(Object.assign(new Error('Identity check aborted'), { name: 'AbortError' }))
      if (options.signal?.aborted) return onAbort()
      options.signal?.addEventListener('abort', onAbort, { once: true })
      timer = setTimeout(() => reject(unavailable('WORKER_TIMEOUT', 'Build identity worker deadline exceeded')), REVIEW_IDENTITY_BUDGET.deadlineMs)
      worker.once('message', message => message.error
        ? reject(message.code === 'REVIEW_TARGET_IDENTITY_UNAVAILABLE'
          ? unavailable(message.reasonCode, message.error) : invalid(message.error)) : resolve(message))
      worker.once('error', failure => reject(unavailable(failure.code === 'ERR_WORKER_OUT_OF_MEMORY' ? 'WORKER_OOM' : 'WORKER_EXIT', 'Build identity worker failed')))
      worker.once('exit', () => reject(unavailable('WORKER_EXIT', 'Build identity worker exited without a result')))
    })
    if (result.releaseRoot !== releaseRoot || !/^sha256:[a-f0-9]{64}$/.test(result.targetBuildId)) {
      throw invalid('Build identity worker returned a different executing release')
    }
    return result
  } finally {
    clearTimeout(timer)
    options.signal?.removeEventListener('abort', onAbort)
    await worker.terminate()
  }
}

// One trusted target per executing release/runtime, shared by reads and scans.
// Synchronous transactions only consume a completed worker result.
const providers = new Map()
export function reviewBuildIdentityProvider(options = {}) {
  assertExecutionRoot(options)
  const production = options.production ?? process.env.NODE_ENV === 'production'
  if (providers.has(production)) return providers.get(production)
  let cached
  let active
  let failure
  let failureAt = 0
  let watchFailure
  let generation = 0
  let runtime = runtimeSignature()
  // Production only: the last whole read, and what tells that the release is still the one it read.
  let known = null
  const remember = production && process.env.EQB_REVIEW_IDENTITY_REUSE !== 'off'
  let paths = new Set()
  let onPathsChanged = () => {}
  function runtimeSignature() { return JSON.stringify(runtimeKeys.map(key => process.env[key] ?? null)) }
  function invalidate() { generation++; cached = undefined; failure = undefined; known = null }
  function currentRuntime() {
    const next = runtimeSignature()
    if (next !== runtime) { runtime = next; invalidate() }
  }
  const pending = () => Object.assign(new Error('Executing target identity is being checked'), {
    code: 'REVIEW_TARGET_IDENTITY_PENDING', reasonCode: 'TARGET_IDENTITY_PENDING',
  })
  function publish(result, epoch) {
    currentRuntime()
    if (watchFailure) throw watchFailure
    if (epoch !== generation) throw pending()
    paths = new Set(result.paths)
    onPathsChanged()
    cached = Object.freeze({ targetBuildId: result.targetBuildId, releaseRoot: result.releaseRoot, metrics: result.metrics })
    failure = undefined
  }
  function retryAllowed() {
    return !failure || (failure.code === 'REVIEW_TARGET_IDENTITY_UNAVAILABLE'
      && Date.now() >= failureAt + REVIEW_IDENTITY_BUDGET.retryMs)
  }
  function run(prepareWrite) {
    const epoch = generation
    active = computeReviewBuildIdentityAsync({ ...options, prepareWrite, remember, known: remember ? known : null }).then(result => {
      currentRuntime()
      if (remember && epoch === generation && !result.reused) {
        known = result.known && { ...result.known, targetBuildId: result.targetBuildId, releaseRoot: result.releaseRoot, metrics: result.metrics, paths: [] }
      }
      // A delayed watcher notification invalidates the shared cache, not the
      // independently computed fresh result used by the caller's exact CAS.
      if (epoch === generation) publish(result, epoch)
      return result
    }).catch(error => {
      if (epoch === generation) { failure = error; failureAt = Date.now() }
      throw error
    }).finally(() => { active = undefined })
    return active
  }
  function initialize() {
    currentRuntime()
    if (!active && retryAllowed()) void run().catch(() => {})
    return active
  }
  if (!production) {
    // Watching metadata is cheap; traversal, parsing and hashing stay off-thread.
    // Include the conservative union and actual graph edges outside that union.
    const onChange = (_event, filename) => {
      const name = String(filename || '').split(path.sep).join('/')
      if (!name || (!excluded(name) && (paths.has(name) || [...paths].some(file => file.startsWith(`${name}/`))
        || coveredDirectories.some(directory => name === directory || name.startsWith(`${directory}/`))))) {
        invalidate()
        void initialize()
      }
    }
    // BUB-486: watch directories, not every file. Node's recursive watch on Linux adds one
    // inotify watch per file and directory under the whole repository (~72k here, app and
    // node_modules included). The per-user budget (fs.inotify.max_user_watches, 128k in the cloud
    // container) then runs out once two or three dev servers or verifiers run at the same time,
    // and the next directory it adds fails with ENOSPC: "Target file watcher failed" whenever
    // ship-main ran checks in parallel. It also emitted ENOENT when a temp directory vanished
    // between being listed and being watched. One watch per directory reports every file event
    // inside it, so watching the covered trees (minus excluded parts) plus the directories of
    // graph files costs ~90 watches. A new directory is watched before the change is reported,
    // and the recomputation that the report starts reads files only after that, so no edit is
    // missed. A vanished directory just drops its watch. Any other watch error still fails closed.
    const watchers = new Map()
    const recursiveRoots = coveredDirectories.map(directory => path.join(releaseRoot, directory))
    const inRecursiveRoot = absolute => recursiveRoots.some(root => absolute === root || absolute.startsWith(`${root}${path.sep}`))
    const gone = error => error?.code === 'ENOENT' || error?.code === 'ENOTDIR'
    const fail = error => {
      if (watchFailure) return
      for (const watcher of watchers.values()) watcher.close()
      watchers.clear()
      invalidate()
      watchFailure = failure = invalid(`Target file watcher failed (${error?.code || 'no code'})`)
    }
    const unwatch = absolute => {
      for (const [directory, watcher] of watchers) {
        if (directory === absolute || directory.startsWith(`${absolute}${path.sep}`)) {
          watcher.close()
          watchers.delete(directory)
        }
      }
    }
    const watchDirectory = (absolute, recursive) => {
      if (watchFailure) return
      const name = relative(absolute)
      if (name && excluded(name)) return
      if (!watchers.has(absolute)) {
        let watcher
        try {
          watcher = watch(absolute, { persistent: false }, (event, filename) => onDirectoryEvent(absolute, event, filename))
        } catch (error) {
          if (gone(error)) return
          return fail(error)
        }
        watcher.on('error', error => {
          if (watchers.get(absolute) !== watcher) return
          if (!gone(error)) return fail(error)
          unwatch(absolute)
          invalidate()
          void initialize()
        })
        watchers.set(absolute, watcher)
      }
      if (!recursive) return
      let entries
      try {
        entries = readdirSync(absolute, { withFileTypes: true })
      } catch (error) {
        if (gone(error)) return unwatch(absolute)
        return fail(error)
      }
      for (const entry of entries) {
        if (entry.isDirectory() && !entry.isSymbolicLink()) watchDirectory(path.join(absolute, entry.name), true)
      }
    }
    const watchAll = () => {
      watchDirectory(releaseRoot, false)
      for (const root of recursiveRoots) {
        for (let directory = path.dirname(root); directory.startsWith(releaseRoot) && directory !== releaseRoot; directory = path.dirname(directory)) {
          watchDirectory(directory, false)
        }
        watchDirectory(root, true)
      }
      // ~9.8k graph files share a few hundred directories: visit each directory once. Walking
      // every file up to the root ran on each identity publish and cost 20-30 ms of main-thread
      // CPU in development (the CI cold-budget flake of 12-19); watches are unchanged.
      const visited = new Set()
      for (const file of paths) {
        for (let directory = path.dirname(path.join(releaseRoot, file)); directory.startsWith(releaseRoot) && directory !== releaseRoot; directory = path.dirname(directory)) {
          if (visited.has(directory)) break
          visited.add(directory)
          if (!inRecursiveRoot(directory)) watchDirectory(directory, false)
        }
      }
    }
    const onDirectoryEvent = (directory, event, filename) => {
      if (watchFailure) return
      if (!filename) return onChange(event, '')
      const absolute = path.join(directory, String(filename))
      if (event === 'rename') {
        let stats
        try { stats = lstatSync(absolute) } catch { /* removed */ }
        if (stats?.isDirectory()) {
          // A directory removed and recreated under the same name (rm + mkdir, git checkout)
          // leaves the old watch silently attached to the deleted inode: replace it.
          unwatch(absolute)
          if (inRecursiveRoot(absolute)) watchDirectory(absolute, true)
          else watchAll() // a covered root or a graph directory came back
        } else {
          unwatch(absolute)
        }
      }
      onChange(event, relative(absolute))
    }
    onPathsChanged = watchAll
    watchAll()
  }
  const provider = () => {
    currentRuntime()
    if (watchFailure) throw watchFailure
    if (failure) {
      if (retryAllowed()) void initialize()
      throw failure
    }
    if (cached) return cached
    void initialize()
    throw pending()
  }
  provider.ready = async ({ signal } = {}) => {
    while (true) {
      signal?.throwIfAborted()
      currentRuntime()
      if (watchFailure) throw watchFailure
      if (failure && !retryAllowed()) throw failure
      if (cached && !failure) return cached
      // A shared initialization is never cancelled by one consumer.
      // Its bounded worker still owns termination; callers can stop waiting.
      const work = initialize()
      if (!signal) {
        try { await work } catch (error) { if (error.code !== 'REVIEW_TARGET_IDENTITY_PENDING') throw error }
      } else await new Promise((resolve, reject) => {
        const aborted = () => reject(signal.reason)
        signal.addEventListener('abort', aborted, { once: true })
        work.then(value => { signal.removeEventListener('abort', aborted); resolve(value) },
          error => { signal.removeEventListener('abort', aborted); reject(error) })
      })
    }
  }
  provider.fresh = async prepareWrite => {
    currentRuntime()
    // Fresh writes carry different SQL inputs, so serialize rather than share
    // their results. Initialization and fresh checks use the same single flight.
    while (active) await active.catch(() => {})
    if (watchFailure) throw watchFailure
    if (!retryAllowed()) throw failure
    // A transient failure retains the last valid descriptor internally, but
    // provider()/ready() cannot serve it until a successful refresh. Runtime
    // or file invalidation still clears it; stale equal can never be authorized.
    return run(prepareWrite)
  }
  providers.set(production, provider)
  void initialize()
  return provider
}
