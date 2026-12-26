#!/usr/bin/env node

import { execFileSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import {
  chmodSync,
  chownSync,
  closeSync,
  constants as fsConstants,
  copyFileSync,
  existsSync,
  fchmodSync,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  statfsSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const EQB_DEPLOY_CONTROLLER_VERSION = 'eqb-deploy-controller-v1'
export const EQB_DEPLOY_RECEIPT_SCHEMA_VERSION = 'eqb-deployment-receipt-v2'
export const EQB_DEPLOY_BOOTSTRAP_RECEIPT_SCHEMA_VERSION = 'eqb-deployment-bootstrap-v1'
export const EQB_REVIEWED_PERSISTENCE_RECEIPT_SCHEMA_VERSION =
  'eqb-reviewed-persistence-receipt-v1'
export const EQB_HOST_CONFIGURATION_RECEIPT_SCHEMA_VERSION =
  'eqb-host-configuration-receipt-v1'
export const CONTROLLED_SSH_PROTOCOL = 'eqb-controlled-ssh-v1'
export const CONTROLLED_TRANSACTION_SCHEMA = 'eqb-controlled-transaction-v1'

const SHA = /^[a-f0-9]{40}$/u
const DIGEST = /^[a-f0-9]{64}$/u
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u
const RELEASE_MARKER = '.eqb-release.json'
const COMMAND_TIMEOUT_MS = 20 * 60 * 1000
const SYSTEMD_OPERATION_TIMEOUT_MS = 2 * 60 * 1000
const HEALTH_ATTEMPTS = 30
const HEALTH_INTERVAL_MS = 1000
const HEALTH_TIMEOUT_MS = 60_000
// BUB-677 (Owner 2026-12-23 22:42 PT): let the long jobs in hand finish before a restart.
const LONG_JOBS_PATH = '/api/health/long-jobs'
const LONG_JOB_WAIT_MS = 5 * 60_000
// A publication's own deadline is 15 minutes. Cutting one off holds the publish slot of the whole bank.
const PUBLICATION_WAIT_MS = 16 * 60_000
const LONG_JOB_POLL_MS = 2_000
const YIELD_LEASE_MS = 3 * 60_000
// BUB-708: how long a page left open can still load the files of the version it came from. One deploy
// adds about 4 MB (measured 2026-12-24), so two weeks take about 0.5 GB; the cap only guards the disk.
const RETAINED_ASSETS_MS = 14 * 24 * 60 * 60_000
const RETAINED_ASSETS_MAX_BYTES = 2 * 1024 * 1024 * 1024
export const HOST_CONFIGURATION_PATHS = Object.freeze([
  'deploy/Caddyfile.release',
  'deploy/eqb-release.service',
  'deploy/eqb-deploy-controller.mjs',
])
export const STABLE_LAUNCHER_PATHS = Object.freeze([
  'deploy/eqb-deploy-transport',
  'deploy/eqb-deploy-controller',
])
// Health check O1 (2026-12-09): every module that runs DDL against the three
// snapshotted databases at startup is listed, so its schema changes are classified
// (scripts/verify-amp-orb-deploy.mjs checks the list stays complete).
export const PERSISTENCE_AUTHORITY_PATHS = Object.freeze([
  'data/sql',
  'server/agent-api/agentSubmissions.mjs',
  'server/agent-api/agentTokens.mjs',
  'server/api.mjs',
  'server/auth/auth.mjs',
  'server/draft-paper/draftPaperStore.mjs',
  'server/import-review/importReviewStore.mjs',
  'server/import-review/promotionOperationStore.mjs',
  'server/import-review/reviewCompatibilitySchema.mjs',
  'server/listening-notebook/store.mjs',
  'server/listening-rec/attempts.mjs',
  'server/my-space/mySpace.mjs',
  'server/paper-canonical/groupOwnership.mjs',
  'server/paper-canonical/groupOwnershipAssets.mjs',
  'server/paper-canonical/publicationSchema.mjs',
  'server/paper-import/publisher.mjs',
  'server/paper-import/storage.mjs',
  'server/search/searchSidecars.mjs',
  'server/source-intake/sourceIntakeStore.mjs',
  'server/user-data',
  'server/vocabulary-notebook/store.mjs',
  'server/vocabulary/vocabularyStore.mjs',
])

export const PRODUCTION_CONFIG = Object.freeze({
  root: '/opt/eqb',
  source: '/opt/eqb/english-question-bank',
  controllerUid: 0,
  controllerGid: 0,
  minimumFreeBytes: 5 * 1024 * 1024 * 1024,
  sourceUser: 'eqb',
  runtimeUser: 'eqb',
  buildUser: 'eqb-build',
  buildGroup: 'eqb-build',
  repositoryUrls: Object.freeze([
    'https://github.com/Buqisir/english-question-bank',
    'https://github.com/Buqisir/english-question-bank.git',
    'git@github.com:Buqisir/english-question-bank',
    'git@github.com:Buqisir/english-question-bank.git',
    'ssh://git@github.com/Buqisir/english-question-bank',
    'ssh://git@github.com/Buqisir/english-question-bank.git',
  ]),
  service: 'eqb',
  caddyService: 'caddy',
  systemdUnitPath: '/etc/systemd/system/eqb.service',
  caddyConfigPath: '/etc/caddy/Caddyfile',
  rootWrapperPath: '/usr/local/libexec/eqb-deploy-controller-v1',
  transportWrapperPath: '/usr/local/libexec/eqb-deploy-transport-v1',
  yieldFile: '/run/eqb-deploy/yield.json',
})

export function formatControllerOutput(output) {
  const marker = new Map([
    [EQB_DEPLOY_RECEIPT_SCHEMA_VERSION, 'EQB_DEPLOY_RECEIPT '],
    [EQB_REVIEWED_PERSISTENCE_RECEIPT_SCHEMA_VERSION, 'EQB_REVIEWED_PERSISTENCE_RECEIPT '],
    [EQB_HOST_CONFIGURATION_RECEIPT_SCHEMA_VERSION, 'EQB_HOST_CONFIGURATION_RECEIPT '],
    [CONTROLLED_TRANSACTION_SCHEMA, 'EQB_CONTROLLED_TRANSACTION '],
  ]).get(output?.schemaVersion) || ''
  return `${marker}${JSON.stringify(output)}\n`
}

function assertSha(value, label = 'deployment SHA') {
  if (!SHA.test(value || '')) throw new Error(`Invalid ${label}`)
  return value
}

function assertAbsolute(directory, label) {
  if (!path.isAbsolute(directory || '')) throw new Error(`${label} must be absolute`)
  return path.resolve(directory)
}

function syncDirectory(directory) {
  const descriptor = openSync(
    directory,
    fsConstants.O_RDONLY | fsConstants.O_DIRECTORY | fsConstants.O_NOFOLLOW,
  )
  try {
    fsyncSync(descriptor)
  } finally {
    closeSync(descriptor)
  }
}

function ensureDirectory(directory, mode) {
  const existed = pathEntryExists(directory)
  mkdirSync(directory, { recursive: true, mode })
  chmodSync(directory, mode)
  syncDirectory(directory)
  if (!existed) syncDirectory(path.dirname(directory))
}

function pathEntryExists(filePath) {
  try {
    lstatSync(filePath)
    return true
  } catch (error) {
    if (error?.code === 'ENOENT') return false
    throw error
  }
}

function privateWrite(filePath, value) {
  const temporary = `${filePath}.tmp-${process.pid}-${randomUUID()}`
  let descriptor = openSync(temporary, 'wx', 0o600)
  try {
    writeFileSync(descriptor, value, 'utf8')
    fchmodSync(descriptor, 0o600)
    fsyncSync(descriptor)
    closeSync(descriptor)
    descriptor = null
    renameSync(temporary, filePath)
    syncDirectory(path.dirname(filePath))
  } finally {
    if (descriptor !== null) closeSync(descriptor)
    rmSync(temporary, { force: true })
  }
}

function sha256(value) {
  return createHash('sha256').update(value).digest('hex')
}

// Health check D8 (2026-12-09): database snapshots are hashed in fixed chunks.
// readFileSync held the whole 1.7 GB import-ops snapshot in memory on every deploy
// and throws ERR_FS_FILE_TOO_LARGE once a file passes 2 GiB.
const FILE_HASH_CHUNK_BYTES = 8 * 1024 * 1024
function sha256File(filePath) {
  const hash = createHash('sha256')
  const buffer = Buffer.allocUnsafe(FILE_HASH_CHUNK_BYTES)
  const descriptor = openSync(filePath, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW)
  try {
    for (;;) {
      const bytes = readSync(descriptor, buffer, 0, buffer.length, null)
      if (bytes === 0) break
      hash.update(bytes === buffer.length ? buffer : buffer.subarray(0, bytes))
    }
  } finally {
    closeSync(descriptor)
  }
  return hash.digest('hex')
}

function changedPathDigest(paths) {
  return sha256(`${paths.join('\n')}\n`)
}

function releaseDirectory(config, sha) {
  return path.join(config.root, 'releases', assertSha(sha))
}

function readReleaseMarker(config, sha) {
  const directory = releaseDirectory(config, sha)
  if (!existsSync(directory) || !lstatSync(directory).isDirectory()) {
    throw new Error(`Prepared release ${sha} is missing`)
  }
  const releaseState = statSync(directory)
  if (releaseState.uid !== config.controllerUid || (releaseState.mode & 0o022) !== 0) {
    throw new Error(`Prepared release ${sha} is not controller-owned and sealed`)
  }
  let marker
  const markerPath = path.join(directory, RELEASE_MARKER)
  try {
    const markerState = lstatSync(markerPath)
    if (
      !markerState.isFile()
      || markerState.uid !== config.controllerUid
      || (markerState.mode & 0o022) !== 0
    ) {
      throw new Error('untrusted marker')
    }
    marker = JSON.parse(readFileSync(markerPath, 'utf8'))
  } catch {
    throw new Error(`Prepared release ${sha} has no valid marker`)
  }
  if (
    marker?.schemaVersion !== 'eqb-release-v1'
    || marker.sha !== sha
  ) {
    throw new Error(`Prepared release ${sha} marker is invalid`)
  }
  return { directory, marker }
}

function currentReleaseSha(config) {
  const currentPath = path.join(config.root, 'current')
  if (!existsSync(currentPath) || !lstatSync(currentPath).isSymbolicLink()) {
    throw new Error('Deployment current pointer is missing or not a symlink')
  }
  if (lstatSync(currentPath).uid !== config.controllerUid) {
    throw new Error('Deployment current pointer is not controller-owned')
  }
  const releases = path.join(config.root, 'releases')
  const target = path.resolve(path.dirname(currentPath), readlinkSync(currentPath))
  const relative = path.relative(releases, target)
  if (!SHA.test(relative) || relative.includes(path.sep)) {
    throw new Error('Deployment current pointer does not name one release SHA')
  }
  readReleaseMarker(config, relative)
  return relative
}

function switchCurrent(config, sha) {
  readReleaseMarker(config, sha)
  const currentPath = path.join(config.root, 'current')
  const temporary = path.join(config.root, `.current-${process.pid}-${randomUUID()}`)
  symlinkSync(path.join('releases', sha), temporary)
  try {
    renameSync(temporary, currentPath)
    syncDirectory(config.root)
  } finally {
    rmSync(temporary, { force: true })
  }
}

function defaultRun(command, args, options = {}) {
  return execFileSync(command, args, {
    cwd: options.cwd,
    encoding: options.encoding ?? 'utf8',
    stdio: options.stdio,
    timeout: options.timeout,
    env: options.env,
  })
}

function productionDependencies(config) {
  const fixedPath = '/usr/local/bin:/usr/bin:/bin'
  const run = defaultRun
  return {
    runSource(command, args, options = {}) {
      return run('/usr/sbin/runuser', [
        '-u', config.sourceUser,
        '--',
        '/usr/bin/env', '-i',
        `HOME=/home/${config.sourceUser}`,
        `PATH=${fixedPath}`,
        'GIT_TERMINAL_PROMPT=0',
        'GCM_INTERACTIVE=never',
        'GIT_SSH_COMMAND=/usr/bin/ssh -F /dev/null -o BatchMode=yes -o PasswordAuthentication=no',
        command,
        ...args,
      ], options)
    },
    runBuild(command, args, { home, release, ...options } = {}) {
      delete options.timeout
      return run('/usr/bin/systemd-run', [
        '--quiet',
        '--wait',
        '--pipe',
        '--collect',
        '--property=Type=exec',
        '--property=RuntimeMaxSec=1200s',
        '--property=KillMode=control-group',
        `--uid=${config.buildUser}`,
        '--',
        '/usr/bin/env', '-i',
        `HOME=${home}`,
        `PATH=${fixedPath}`,
        `PLAYWRIGHT_BROWSERS_PATH=${path.join(release, '.playwright-browsers')}`,
        '/bin/sh', '-c', 'umask 022; exec "$@"', 'eqb-release-build',
        command,
        ...args,
      ], options)
    },
    runSystem: run,
    sleep(milliseconds) {
      return new Promise((resolve) => setTimeout(resolve, milliseconds))
    },
    uid(user) {
      return Number(run('/usr/bin/id', ['-u', user]).trim())
    },
    chown(directory, user, group) {
      const uid = Number(run('/usr/bin/id', ['-u', user]).trim())
      const gid = Number(run('/usr/bin/id', ['-g', group]).trim())
      chownSync(directory, uid, gid)
      run('/usr/bin/chown', ['-hR', `${user}:${group}`, directory], { stdio: 'ignore' })
    },
    seal(directory) {
      run('/usr/bin/chown', ['-hR', 'root:root', directory], { stdio: 'ignore' })
      run('/usr/bin/chmod', ['-R', 'u+rwX,go+rX,go-w', directory], { stdio: 'ignore' })
      chmodSync(directory, 0o755)
    },
  }
}

function assertLayout(config, dependencies, { requireHostConfiguration = true } = {}) {
  const root = assertAbsolute(config.root, 'Deployment root')
  const source = assertAbsolute(config.source, 'Deployment source')
  if (path.dirname(source) !== root || path.basename(source) !== 'english-question-bank') {
    throw new Error('Deployment source is outside the fixed root')
  }
  if (!lstatSync(root).isDirectory()) throw new Error('Deployment root is not a directory')
  const rootState = statSync(root)
  if (rootState.uid !== config.controllerUid || (rootState.mode & 0o022) !== 0) {
    throw new Error('Deployment root is not controller-owned and sealed')
  }
  for (const directory of [
    path.join(root, 'releases'),
    path.join(root, 'deployments'),
  ]) {
    if (!existsSync(directory) || !lstatSync(directory).isDirectory()) {
      throw new Error('Deployment release layout is not bootstrapped')
    }
    const state = statSync(directory)
    if (state.uid !== config.controllerUid || (state.mode & 0o022) !== 0) {
      throw new Error('Deployment controller directory is not sealed')
    }
  }
  if (!existsSync(path.join(root, 'shared')) || !lstatSync(path.join(root, 'shared')).isDirectory()) {
    throw new Error('Deployment release layout is not bootstrapped')
  }
  const shared = statSync(path.join(root, 'shared'))
  if (config.runtimeUser === config.buildUser) {
    throw new Error('Deployment build and runtime users must differ')
  }
  if ((shared.mode & 0o077) !== 0 || shared.uid !== dependencies.uid(config.runtimeUser)) {
    throw new Error('Deployment shared directory must not be accessible to the build user')
  }
  for (const relative of ['data', 'paper-assets', 'exports', 'server-logs']) {
    const target = path.join(root, 'shared', relative)
    if (!existsSync(target) || !lstatSync(target).isDirectory()) {
      throw new Error(`Deployment shared ${relative} directory is missing`)
    }
  }
  const environment = path.join(root, 'shared', '.env')
  if (!existsSync(environment) || !lstatSync(environment).isFile()) {
    throw new Error('Deployment shared environment file is missing')
  }
  const environmentState = statSync(environment)
  if ((environmentState.mode & 0o077) !== 0 || environmentState.uid !== shared.uid) {
    throw new Error('Deployment shared environment file is not private to the runtime user')
  }
  if (requireHostConfiguration) readHostConfigurationMarker(config)
  return { root, source }
}

function assertOrigin(config, dependencies) {
  const origin = String(dependencies.runSource(
    '/usr/bin/git',
    ['-C', config.source, 'remote', 'get-url', 'origin'],
  )).trim()
  if (!config.repositoryUrls.includes(origin)) {
    throw new Error('Production source origin is not the fixed repository')
  }
}

function controllerFailure(code, message) {
  const error = new Error(message)
  error.controllerFailureCode = code
  return error
}

function changedProtectedPaths(config, dependencies, previousSha, targetSha, paths) {
  return String(dependencies.runSystem(
    '/usr/bin/git',
    [
      '-c', `safe.directory=${config.source}`,
      '-C', config.source,
      'diff', '--name-only', '--no-renames',
      previousSha, targetSha,
      '--',
      ...paths,
    ],
    { timeout: COMMAND_TIMEOUT_MS },
  )).trim().split('\n').filter(Boolean).sort()
}

function hostConfigurationRoot(config) {
  return path.join(config.root, 'deployments', 'host-configuration')
}

function readHostConfigurationVersion(config, directory, sha, { requireInstalled = false } = {}) {
  const markerPath = path.join(directory, '.eqb-host-configuration.json')
  const markerState = lstatSync(markerPath)
  if (
    !markerState.isFile()
    || markerState.uid !== config.controllerUid
    || (markerState.mode & 0o022) !== 0
    || markerState.nlink !== 1
  ) throw new Error('Active host configuration marker is unsafe')
  const marker = JSON.parse(readFileSync(markerPath, 'utf8'))
  if (
    marker?.schemaVersion !== 'eqb-host-configuration-v1'
    || marker.sha !== sha
    || !marker.files
    || Object.keys(marker.files).sort().join('\n') !== [...HOST_CONFIGURATION_PATHS].sort().join('\n')
    || !Object.values(marker.files).every((digest) => DIGEST.test(digest || ''))
    || !marker.stableLaunchers
    || Object.keys(marker.stableLaunchers).sort().join('\n')
      !== [...STABLE_LAUNCHER_PATHS].sort().join('\n')
    || !Object.values(marker.stableLaunchers).every((digest) => DIGEST.test(digest || ''))
  ) throw new Error('Active host configuration marker is invalid')
  for (const relativePath of HOST_CONFIGURATION_PATHS) {
    const installed = path.join(directory, relativePath)
    const state = lstatSync(installed)
    if (
      !state.isFile()
      || state.isSymbolicLink()
      || state.uid !== config.controllerUid
      || (state.mode & 0o022) !== 0
      || state.nlink !== 1
      || sha256(readFileSync(installed)) !== marker.files[relativePath]
    ) throw new Error('Active host configuration files do not match their marker')
  }
  if (requireInstalled) {
    for (const [relativePath, installed] of [
      ['deploy/eqb-release.service', config.systemdUnitPath],
      ['deploy/Caddyfile.release', config.caddyConfigPath],
    ]) {
      const state = lstatSync(installed)
      if (
        !state.isFile()
        || state.isSymbolicLink()
        || state.uid !== config.controllerUid
        || (state.mode & 0o022) !== 0
        || state.nlink !== 1
        || sha256(readFileSync(installed)) !== marker.files[relativePath]
      ) throw new Error('Installed service configuration does not match its active marker')
    }
  }
  for (const [relativePath, installed] of [
    ['deploy/eqb-deploy-controller', config.rootWrapperPath],
    ['deploy/eqb-deploy-transport', config.transportWrapperPath],
  ]) {
    const state = lstatSync(installed)
    if (
      !state.isFile()
      || state.isSymbolicLink()
      || state.uid !== config.controllerUid
      || (state.mode & 0o022) !== 0
      || state.nlink !== 1
      || sha256(readFileSync(installed)) !== marker.stableLaunchers[relativePath]
    ) throw new Error('Stable deployment launcher does not match its installed marker')
  }
  return { directory, marker }
}

function readHostConfigurationMarker(config, { optional = false } = {}) {
  const current = path.join(hostConfigurationRoot(config), 'current')
  try {
    const currentState = lstatSync(current)
    if (!currentState.isSymbolicLink() || currentState.uid !== config.controllerUid) {
      throw new Error('Active host configuration pointer is unsafe')
    }
    const root = path.join(hostConfigurationRoot(config), 'versions')
    const target = path.resolve(path.dirname(current), readlinkSync(current))
    const relative = path.relative(root, target)
    if (!SHA.test(relative) || relative.includes(path.sep)) {
      throw new Error('Active host configuration pointer is invalid')
    }
    return readHostConfigurationVersion(config, target, relative, { requireInstalled: true })
  } catch (error) {
    if (optional && error?.code === 'ENOENT') return null
    throw error
  }
}

// An installed controller has its own reviewed Git identity. A later application
// commit need not rewrite that identity when all five installed blobs match.
function hostConfigurationMatchesTarget(config, dependencies, targetSha) {
  const installed = readHostConfigurationMarker(config, { optional: true })
  if (!installed) return false
  if (installed.marker.sha === targetSha) return true
  const hashes = { ...installed.marker.files, ...installed.marker.stableLaunchers }
  try {
    return [...HOST_CONFIGURATION_PATHS, ...STABLE_LAUNCHER_PATHS].every(relative => {
      const bytes = dependencies.runSystem('/usr/bin/git', [
        '-c', `safe.directory=${config.source}`, '-C', config.source,
        'show', `${targetSha}:${relative}`,
      ], { timeout: COMMAND_TIMEOUT_MS, encoding: null })
      return sha256(bytes) === hashes[relative]
    })
  } catch { return false }
}

function assertOrdinaryReleaseBoundary(config, dependencies, previousSha, targetSha, reviewedCodeOnlyDigest = null) {
  const stableLauncherChanges = changedProtectedPaths(
    config,
    dependencies,
    previousSha,
    targetSha,
    STABLE_LAUNCHER_PATHS,
  )
  if (
    stableLauncherChanges.length > 0
    && !hostConfigurationMatchesTarget(config, dependencies, targetSha)
  ) {
    throw controllerFailure(
      'STABLE_LAUNCHER_UPDATE_REQUIRES_ROOT',
      'Target changes the root-installed stable deployment launchers',
    )
  }
  const hostConfigurationChanges = changedProtectedPaths(
    config,
    dependencies,
    previousSha,
    targetSha,
    HOST_CONFIGURATION_PATHS,
  )
  if (
    hostConfigurationChanges.length > 0
    && !hostConfigurationMatchesTarget(config, dependencies, targetSha)
  ) {
    throw controllerFailure(
      'HOST_CONFIGURATION_UPDATE_REQUIRED',
      'Target host configuration has not passed the separately authorized update',
    )
  }
  const persistencePaths = changedProtectedPaths(
    config,
    dependencies,
    previousSha,
    targetSha,
    PERSISTENCE_AUTHORITY_PATHS,
  )
  if (reviewedCodeOnlyDigest !== null
    && (persistencePaths.length === 0 || changedPathDigest(persistencePaths) !== reviewedCodeOnlyDigest)) {
    throw controllerFailure('CODE_ONLY_REVIEW_MISMATCH', 'Protected diff differs from the explicitly reviewed code-only change')
  }
  if (persistencePaths.length > 0 && reviewedCodeOnlyDigest === null) {
    throw controllerFailure(
      'SEPARATE_MUTATION_AUTHORIZATION_REQUIRED',
      'Target changes production persistence authority',
    )
  }
}

function fetchMain(config, dependencies) {
  assertOrigin(config, dependencies)
  dependencies.runSource(
    '/usr/bin/git',
    ['-C', config.source, 'fetch', '--quiet', '--no-tags', 'origin', 'main'],
    { timeout: COMMAND_TIMEOUT_MS },
  )
  return assertSha(String(dependencies.runSource(
    '/usr/bin/git',
    ['-C', config.source, 'rev-parse', 'FETCH_HEAD'],
  )).trim(), 'fetched main SHA')
}

function replaceWithSharedLink(release, relative, target) {
  const destination = path.join(release, relative)
  rmSync(destination, { recursive: true, force: true })
  mkdirSync(path.dirname(destination), { recursive: true })
  symlinkSync(target, destination)
}

function assertCandidateStructure(release) {
  for (const relative of ['app', path.join('app', 'public'), 'server', 'deploy']) {
    const candidatePath = path.join(release, relative)
    if (!existsSync(candidatePath) || !lstatSync(candidatePath).isDirectory()) {
      throw new Error(`Prepared release has an unsafe ${relative} directory`)
    }
  }
}

function generatedDistManifest(dist, verifyModes) {
  const entries = []
  function walk(absolute, relative = '.') {
    const state = lstatSync(absolute)
    if (state.isSymbolicLink() || (!state.isDirectory() && !state.isFile())) {
      throw new Error('Prepared release dist contains a special node')
    }
    if (state.isFile() && state.nlink !== 1) {
      throw new Error('Prepared release dist contains a linked file')
    }
    const type = state.isDirectory() ? 'directory' : 'file'
    const expectedMode = type === 'directory' ? 0o755 : 0o644
    if (verifyModes && (state.mode & 0o7777) !== expectedMode) {
      throw new Error('Prepared release dist mode is invalid')
    }
    entries.push({
      relative,
      type,
      uid: state.uid,
      gid: state.gid,
      dev: state.dev,
      ino: state.ino,
      nlink: state.nlink,
      size: state.size,
      digest: state.isFile()
        ? createHash('sha256').update(readFileSync(absolute)).digest('hex')
        : null,
    })
    if (state.isDirectory()) {
      for (const name of readdirSync(absolute).sort()) {
        walk(path.join(absolute, name), relative === '.' ? name : `${relative}/${name}`)
      }
    }
  }
  walk(dist)
  if (!entries.some((entry) => entry.relative === 'index.html' && entry.type === 'file')) {
    throw new Error('Prepared release is missing the built app')
  }
  return entries
}

function normalizeGeneratedDist(dist) {
  const before = generatedDistManifest(dist, false)
  for (const entry of before) {
    const absolute = entry.relative === '.' ? dist : path.join(dist, entry.relative)
    const expectedMode = entry.type === 'directory' ? 0o755 : 0o644
    const flags = fsConstants.O_RDONLY
      | fsConstants.O_NOFOLLOW
      | fsConstants.O_NONBLOCK
      | (entry.type === 'directory' ? fsConstants.O_DIRECTORY : 0)
    const descriptor = openSync(absolute, flags)
    try {
      const current = fstatSync(descriptor)
      const currentType = current.isDirectory() ? 'directory' : current.isFile() ? 'file' : 'other'
      if (
        currentType !== entry.type
        || current.uid !== entry.uid
        || current.gid !== entry.gid
        || current.dev !== entry.dev
        || current.ino !== entry.ino
        || current.nlink !== entry.nlink
        || current.size !== entry.size
      ) throw new Error('Prepared release dist changed during normalization')
      fchmodSync(descriptor, expectedMode)
    } finally {
      closeSync(descriptor)
    }
  }
  const after = generatedDistManifest(dist, true)
  if (JSON.stringify(before) !== JSON.stringify(after)) {
    throw new Error('Prepared release dist content changed during normalization')
  }
  return after.map(({ relative, type, size, digest }) => ({ relative, type, size, digest }))
}

function restoreTrustedDeployTree(dependencies, release, archive) {
  const deployDirectory = path.join(release, 'deploy')
  rmSync(deployDirectory, { recursive: true, force: true })
  dependencies.runSystem('/usr/bin/tar', [
    '-xf', archive,
    '-C', release,
    'deploy',
  ], {
    timeout: COMMAND_TIMEOUT_MS,
    stdio: 'ignore',
  })
  assertCandidateStructure(release)
  for (const relative of [
    'Caddyfile.release',
    'eqb-release.service',
    'eqb-deploy-transport',
    'eqb-deploy-controller',
    'eqb-deploy-controller.mjs',
  ]) {
    const trustedPath = path.join(deployDirectory, relative)
    if (!existsSync(trustedPath) || !lstatSync(trustedPath).isFile()) {
      throw new Error(`Prepared release has an unsafe deploy/${relative}`)
    }
  }
}

function buildEnvironment(config, dependencies, release) {
  const home = mkdtempSync(path.join(config.root, 'deployments', '.build-home-'))
  const logs = path.join(config.root, 'deployments', 'logs')
  ensureDirectory(logs, 0o700)
  const logPath = path.join(logs, `build-${Date.now()}-${randomUUID()}.log`)
  const logDescriptor = openSync(logPath, 'wx', 0o600)
  dependencies.chown(home, config.buildUser, config.buildGroup)
  const run = (command, args) => dependencies.runBuild(command, args, {
    home,
    release,
    timeout: COMMAND_TIMEOUT_MS,
    stdio: ['ignore', logDescriptor, logDescriptor],
  })
  try {
    run('/usr/bin/pnpm', ['-C', path.join(release, 'app'), 'install', '--frozen-lockfile'])
    run('/usr/bin/npm', ['--prefix', path.join(release, 'server'), 'ci'])
    run('/usr/bin/pnpm', [
      '-C', path.join(release, 'app'),
      'exec', 'playwright', 'install', '--no-shell', 'chromium',
    ])
    run('/usr/bin/node', [path.join(release, 'scripts', 'smoke-production-chromium.mjs')])
    run('/usr/bin/pnpm', ['-C', path.join(release, 'app'), 'build'])
  } finally {
    closeSync(logDescriptor)
    chmodSync(logPath, 0o600)
    rmSync(home, { recursive: true, force: true })
  }
  if (!existsSync(path.join(release, 'app', 'dist', 'index.html'))) {
    throw new Error('Prepared release is missing the built app')
  }
}

function sealRelease(config, dependencies, release, sha) {
  assertCandidateStructure(release)
  replaceWithSharedLink(release, 'data', path.join(config.root, 'shared', 'data'))
  replaceWithSharedLink(
    release,
    path.join('app', 'public', 'paper-assets'),
    path.join(config.root, 'shared', 'paper-assets'),
  )
  replaceWithSharedLink(release, 'exports', path.join(config.root, 'shared', 'exports'))
  replaceWithSharedLink(
    release,
    path.join('server', 'logs'),
    path.join(config.root, 'shared', 'server-logs'),
  )
  replaceWithSharedLink(release, '.env', path.join(config.root, 'shared', '.env'))
  const markerPath = path.join(release, RELEASE_MARKER)
  rmSync(markerPath, { recursive: true, force: true })
  const markerDescriptor = openSync(markerPath, 'wx', 0o444)
  try {
    writeFileSync(markerDescriptor, `${JSON.stringify({
      schemaVersion: 'eqb-release-v1',
      sha,
      controllerVersion: EQB_DEPLOY_CONTROLLER_VERSION,
      preparedAt: new Date().toISOString(),
    }, null, 2)}\n`, 'utf8')
  } finally {
    closeSync(markerDescriptor)
  }
  chmodSync(markerPath, 0o444)
  dependencies.seal(release)
  chmodSync(markerPath, 0o444)
}

// Share trusted activation history between preflight, rollback and pruning.
// Never infer the previous release from directory names or mtimes.
function latestActivation(config, currentSha, progress = () => {}) {
  const invalidReceipt = code => Object.assign(new Error('Invalid release history'), { code })
  const receipts = path.join(config.root, 'deployments', 'receipts')
  if (!pathEntryExists(receipts)) return null
  const successful = readdirSync(receipts).filter(name => name.endsWith('.json')).sort().flatMap(name => {
    progress('receipt-metadata', name)
    const file = path.join(receipts, name)
    const metadata = lstatSync(file)
    if (!metadata.isFile() || metadata.isSymbolicLink() || metadata.uid !== config.controllerUid
      || metadata.gid !== config.controllerGid || (metadata.mode & 0o7777) !== 0o600
      || metadata.nlink !== 1) throw invalidReceipt('UNSAFE_RECEIPT')
    progress('receipt-json', name)
    const receipt = JSON.parse(readFileSync(file, 'utf8'))
    progress('receipt-validation', name)
    if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt)
      || ![EQB_DEPLOY_RECEIPT_SCHEMA_VERSION, EQB_REVIEWED_PERSISTENCE_RECEIPT_SCHEMA_VERSION,
        EQB_HOST_CONFIGURATION_RECEIPT_SCHEMA_VERSION,
        EQB_DEPLOY_BOOTSTRAP_RECEIPT_SCHEMA_VERSION].includes(receipt.schemaVersion)
      || !['success', 'failure'].includes(receipt.conclusion)
      || !SHA.test(receipt.targetSha || '')
      || typeof receipt.finishedAt !== 'string'
      || !Number.isFinite(Date.parse(receipt.finishedAt))) throw invalidReceipt('INVALID_RECEIPT')
    if (receipt.schemaVersion !== EQB_HOST_CONFIGURATION_RECEIPT_SCHEMA_VERSION
      && receipt.conclusion === 'success' && !SHA.test(receipt.previousSha || '')) {
      throw invalidReceipt('INVALID_PREVIOUS_SHA')
    }
    // No-op receipts do not represent an activation and point back to self.
    if (![EQB_DEPLOY_RECEIPT_SCHEMA_VERSION, EQB_REVIEWED_PERSISTENCE_RECEIPT_SCHEMA_VERSION]
      .includes(receipt.schemaVersion) || receipt.conclusion !== 'success'
      || receipt.targetSha !== currentSha || receipt.noOp === true) return []
    return [receipt]
  }).sort((a, b) => Date.parse(b.finishedAt) - Date.parse(a.finishedAt))
  const latest = successful[0]
  if (!latest || !SHA.test(latest.previousSha || '') || latest.previousSha === currentSha
    || successful.some(receipt => Date.parse(receipt.finishedAt) === Date.parse(latest.finishedAt)
      && (receipt.previousSha !== latest.previousSha || receipt.schemaVersion !== latest.schemaVersion))) return null
  return latest
}

// BUB-718: a job that runs for hours (the R2 backup, a build) keeps files of the version it started
// from open. Returns the names under releases/ that any running process has open, runs or stands in.
// A node script started by hand from elsewhere is not seen: node closes a script after reading it.
// An unreadable process list throws, and then nothing is pruned.
function releasesInUse(releases, processes = '/proc') {
  const prefix = `${realpathSync(releases)}${path.sep}`
  const names = new Set()
  const unlessGone = read => {
    try { return read() } catch (error) {
      if (['ENOENT', 'ESRCH'].includes(error.code)) return null
      throw error
    }
  }
  for (const pid of readdirSync(processes).filter(name => /^\d+$/u.test(name))) {
    const directory = path.join(processes, pid)
    const descriptors = unlessGone(() => readdirSync(path.join(directory, 'fd'))) || []
    for (const link of ['cwd', 'exe', ...descriptors.map(name => path.join('fd', name))]) {
      const target = unlessGone(() => readlinkSync(path.join(directory, link)))
      if (target?.startsWith(prefix)) names.add(target.slice(prefix.length).split(path.sep)[0])
    }
  }
  return names
}

function pruneReleases(config, dependencies, currentSha, targetSha) {
  const result = { pruned: [] }
  let stage = 'history-directory'
  let filename = 'receipts'
  try {
    const latest = latestActivation(config, currentSha, (nextStage, name) => {
      stage = nextStage
      filename = name
    })
    if (!latest) {
      result.pruneSkipped = 'PREVIOUS_RELEASE_UNKNOWN'
      return result
    }
    const keep = new Set([currentSha, latest.previousSha, targetSha])
    stage = 'release-directory'
    filename = 'releases'
    const releases = path.join(config.root, 'releases')
    const filesystem = dependencies.releaseFilesystem || { lstatSync, rmSync }
    stage = 'releases-in-use'
    const inUse = releasesInUse(releases, dependencies.processes)
    for (const name of readdirSync(releases).sort()) {
      if (keep.has(name) || !(SHA.test(name) || name.startsWith('.staging-')
        || name.startsWith('.candidate-health-'))) continue
      if (inUse.has(name)) {
        result.inUse = [...(result.inUse || []), name]
        continue
      }
      filename = name
      stage = 'release-metadata'
      const directory = path.join(releases, name)
      const metadata = filesystem.lstatSync(directory)
      if (!metadata.isDirectory() || metadata.isSymbolicLink() || metadata.uid !== config.controllerUid) continue
      stage = 'release-remove'
      filesystem.rmSync(directory, { recursive: true, force: false })
      result.pruned.push(name)
    }
  } catch (error) {
    result.pruneFailed = true
    result.pruneSkipped = result.pruned.length === 0 ? 'PRUNING_ABORTED' : undefined
    result.pruneStage = stage
    result.pruneFile = filename
    result.pruneErrorCode = error instanceof SyntaxError ? 'INVALID_JSON'
      : /^[A-Z][A-Z0-9_]{0,63}$/u.test(error.code || '') ? error.code : 'PRUNE_ERROR'
  }
  return result
}

function pruneReleasesAndLog(config, dependencies, currentSha, targetSha) {
  const pruning = pruneReleases(config, dependencies, currentSha, targetSha)
  // Receipt readers reject unknown fields, so retain diagnostics in the
  // controller journal without changing the wire receipt or rollback path.
  try {
    const message = `EQB_RELEASE_PRUNE ${JSON.stringify({ targetSha, ...pruning })}\n`
    if (dependencies.log) dependencies.log(message)
    else process.stderr.write(message)
  } catch { /* Logging failure must not affect activation or rollback. */ }
}

// BUB-708: `current` moves to the new version at once, so a page opened before a deploy asked for files
// that were gone and went blank. Caddy looks here when the current version lacks a file. The modified
// time of a stored file is the last deploy whose old or new version had it: age counts from then.
// These are copies because a sealed release must not contain linked files. The caller holds the deploy
// lock. A failure is logged and never stops the deploy.
function retainAssets(config, dependencies, shas) {
  const result = { copied: 0, removed: 0, files: 0, bytes: 0 }
  try {
    const now = dependencies.now?.() ?? Date.now()
    const store = path.join(config.root, 'retained-assets')
    const top = path.join(store, 'assets')
    const ownDirectory = directory => {
      if (!pathEntryExists(directory)) mkdirSync(directory)
      const state = lstatSync(directory)
      if (!state.isDirectory() || state.uid !== config.controllerUid) {
        throw Object.assign(new Error('Retained assets directory is unsafe'), { code: 'UNSAFE_DIRECTORY' })
      }
      chmodSync(directory, 0o755)
    }
    ownDirectory(store)
    // A copy cut off by a crash stays outside the served directory and is replaced by the next one.
    const temporary = path.join(store, '.copying')
    const inUse = new Set()
    const keep = (source, target) => {
      ownDirectory(target)
      for (const name of readdirSync(source)) {
        const from = path.join(source, name)
        const to = path.join(target, name)
        const state = lstatSync(from)
        if (state.isDirectory()) { keep(from, to); continue }
        if (!state.isFile()) continue
        if (!pathEntryExists(to) || lstatSync(to).size !== state.size) {
          rmSync(temporary, { force: true })
          copyFileSync(from, temporary)
          chmodSync(temporary, 0o644)
          renameSync(temporary, to)
          result.copied += 1
        }
        utimesSync(to, now / 1000, now / 1000)
        inUse.add(to)
      }
    }
    for (const sha of new Set(shas)) {
      const assets = path.join(releaseDirectory(config, sha), 'app', 'dist', 'assets')
      if (existsSync(assets)) keep(assets, top)
    }

    const stored = []
    const list = directory => {
      for (const name of readdirSync(directory)) {
        const file = path.join(directory, name)
        const state = lstatSync(file)
        if (state.isDirectory()) list(file)
        else stored.push({ file, size: state.size, usedAt: state.mtimeMs })
      }
    }
    if (pathEntryExists(top)) list(top)
    result.files = stored.length
    result.bytes = stored.reduce((sum, { size }) => sum + size, 0)
    for (const { file, size, usedAt } of stored.sort((a, b) => a.usedAt - b.usedAt)) {
      if (inUse.has(file)) continue
      if (now - usedAt <= RETAINED_ASSETS_MS
        && result.bytes <= (config.retainedAssetsMaxBytes ?? RETAINED_ASSETS_MAX_BYTES)) break
      rmSync(file)
      result.removed += 1
      result.files -= 1
      result.bytes -= size
    }
  } catch (error) {
    result.failed = /^[A-Z][A-Z0-9_]{0,63}$/u.test(error.code || '') ? error.code : 'RETAIN_ERROR'
  }
  try {
    const message = `EQB_RETAINED_ASSETS ${JSON.stringify({ targetSha: shas.at(-1), ...result })}\n`
    if (dependencies.log) dependencies.log(message)
    else process.stderr.write(message)
  } catch { /* Logging failure must not affect activation or rollback. */ }
}

function prepareRelease(config, dependencies, sha) {
  const finalDirectory = releaseDirectory(config, sha)
  if (existsSync(finalDirectory)) {
    readReleaseMarker(config, sha)
    return { release: finalDirectory, staged: false }
  }
  const filesystem = (dependencies.releaseFilesystem?.statfsSync || statfsSync)(config.root)
  const availableBytes = filesystem.bavail * filesystem.bsize
  if (availableBytes < config.minimumFreeBytes) {
    throw new Error('Production filesystem has insufficient space to stage a release')
  }

  const staging = mkdtempSync(path.join(config.root, 'releases', `.staging-${sha}-`))
  const archiveDirectory = mkdtempSync(path.join(config.root, 'deployments', '.source-archive-'))
  const archive = path.join(archiveDirectory, `${sha}.tar`)
  try {
    dependencies.chown(staging, config.buildUser, config.buildGroup)
    const archiveDescriptor = openSync(archive, 'wx', 0o600)
    try {
      dependencies.runSystem(
        '/usr/bin/git',
        [
          '-c', `safe.directory=${config.source}`,
          '-C', config.source,
          'archive', '--format=tar', sha,
        ],
        {
          timeout: COMMAND_TIMEOUT_MS,
          stdio: ['ignore', archiveDescriptor, 'inherit'],
        },
      )
    } finally {
      closeSync(archiveDescriptor)
    }
    dependencies.runSystem('/usr/bin/tar', ['-xf', archive, '-C', staging], {
      timeout: COMMAND_TIMEOUT_MS,
      stdio: 'ignore',
    })
    dependencies.chown(staging, config.buildUser, config.buildGroup)
    buildEnvironment(config, dependencies, staging)
    const builtDist = normalizeGeneratedDist(path.join(staging, 'app', 'dist'))
    restoreTrustedDeployTree(dependencies, staging, archive)
    sealRelease(config, dependencies, staging, sha)
    const sealedDist = normalizeGeneratedDist(path.join(staging, 'app', 'dist'))
    if (JSON.stringify(builtDist) !== JSON.stringify(sealedDist)) {
      throw new Error('Prepared release dist content changed while sealing')
    }
    renameSync(staging, finalDirectory)
    syncDirectory(path.dirname(finalDirectory))
    readReleaseMarker(config, sha)
    return { release: finalDirectory, staged: true }
  } finally {
    rmSync(archiveDirectory, { recursive: true, force: true })
    rmSync(staging, { recursive: true, force: true })
  }
}

function databasePaths(config) {
  return [
    'question-bank.sqlite',
    'user-data.sqlite',
    'import-ops.sqlite',
  ].map((name) => ({ name, filePath: path.join(config.root, 'shared', 'data', name) }))
}

function assertRegularPrivateDatabase(filePath) {
  const state = lstatSync(filePath)
  if (!state.isFile() || state.isSymbolicLink() || state.nlink !== 1) {
    throw new Error('Production database path is unsafe')
  }
  return state
}

// SQLite sidecars of a database file. A rollback journal or WAL left by an
// interrupted writer is replayed onto whatever file next sits at that path.
function databaseSidecarPaths(filePath) {
  return ['-journal', '-wal', '-shm'].map(suffix => `${filePath}${suffix}`)
}

// A snapshot is a quiescent private copy: open it immutable so the check never
// leaves -wal/-shm beside it (a WAL-mode source yields a WAL-mode backup file).
function verifySqliteDatabase(dependencies, filePath, { immutable = false } = {}) {
  if (typeof dependencies.verifyDatabase === 'function') {
    return dependencies.verifyDatabase(filePath, { immutable })
  }
  const script = `
    import { pathToFileURL } from 'node:url'
    import { DatabaseSync } from 'node:sqlite'
    const target = process.argv[2] === 'immutable'
      ? pathToFileURL(process.argv[1]).href + '?mode=ro&immutable=1'
      : process.argv[1]
    const db = new DatabaseSync(target, { readOnly: true })
    try {
      // A live store opens and closes its connection per call; closing the last one locks the file briefly.
      db.exec('PRAGMA busy_timeout = 30000')
      const integrity = db.prepare('PRAGMA integrity_check').all()
      if (integrity.length !== 1 || Object.values(integrity[0])[0] !== 'ok') process.exitCode = 2
      else if (db.prepare('PRAGMA foreign_key_check').all().length !== 0) process.exitCode = 2
    } catch (error) {
      // SQLITE_CORRUPT and SQLITE_NOTADB: damage can stop the check instead of being listed by it.
      if (![11, 26].includes(error.errcode & 255)) throw error
      process.exitCode = 2
    } finally { db.close() }
  `
  dependencies.runSystem('/usr/bin/node', [
    '--no-warnings', '--input-type=module', '-e', script, filePath, immutable ? 'immutable' : 'shared',
  ], { timeout: COMMAND_TIMEOUT_MS, stdio: 'ignore' })
  return true
}

// BUB-609 (2026-12-22): checking import-ops (2.1 GB) takes about 45 s, and three of those
// checks made up most of the 194 s a reviewed-persistence deploy kept traffic closed. The
// full copies made before the stop are now checked both as copied and after the target
// release has migrated them; the live import-ops file is checked once, after traffic
// reopens. That check is a long read, and only WAL readers never block writers, so any
// other journal mode keeps the checks inside the closed window.
const DEFERRED_CHECK_DATABASE = 'import-ops.sqlite'

function databaseUsesWal(filePath) {
  const header = Buffer.alloc(20)
  const descriptor = openSync(filePath, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW)
  try {
    if (readSync(descriptor, header, 0, header.length, 0) !== header.length) return false
  } finally {
    closeSync(descriptor)
  }
  // File format: bytes 18 and 19 are the write and read versions; 2 means WAL.
  return header.toString('latin1', 0, 16) === 'SQLite format 3\0' && header[18] === 2 && header[19] === 2
}

function verifyLiveDatabases(config, dependencies) {
  let deferred = false
  for (const { name, filePath } of databasePaths(config)) {
    if (name === DEFERRED_CHECK_DATABASE && databaseUsesWal(filePath)) deferred = true
    else verifySqliteDatabase(dependencies, filePath)
  }
  return deferred
}

// Exit code 2 is the check's own verdict on the file. Anything else (still locked, timed
// out, killed) means there is no verdict, which a person must be able to tell apart.
function verifyDeferredDatabase(config, dependencies) {
  const { filePath } = databasePaths(config).find(({ name }) => name === DEFERRED_CHECK_DATABASE)
  try {
    verifySqliteDatabase(dependencies, filePath)
  } catch (error) {
    throw controllerFailure(error.status === 2
      ? 'POST_TRAFFIC_DATABASE_CHECK_FAILED' : 'POST_TRAFFIC_DATABASE_CHECK_UNFINISHED',
    'The import-ops check after traffic reopened did not pass')
  }
}

// The snapshot must be one self-contained file: copyFileSync/restore and the digest
// see only the main file. Readers of a WAL-mode backup leave an empty -wal and a
// -shm behind; a non-empty -wal would mean the copy is incomplete.
function removeSnapshotSidecars(snapshot) {
  for (const sidecar of databaseSidecarPaths(snapshot)) {
    let state
    try {
      state = lstatSync(sidecar)
    } catch (error) {
      if (error.code === 'ENOENT') continue
      throw error
    }
    if (!state.isFile() || (!sidecar.endsWith('-shm') && state.size !== 0)) {
      throw new Error(`Database snapshot has unexpected sidecar: ${path.basename(sidecar)}`)
    }
    rmSync(sidecar, { force: true })
  }
}

// `verifiedDigests` names copies that already passed the check. The same bytes give the same
// result, so only a file that has changed since is checked again.
function snapshotDatabases(config, dependencies, directory, verifiedDigests = {}) {
  ensureDirectory(directory, 0o700)
  const snapshots = {}
  for (const { name, filePath } of databasePaths(config)) {
    const before = assertRegularPrivateDatabase(filePath)
    const snapshot = path.join(directory, name)
    if (typeof dependencies.snapshotDatabase === 'function') {
      dependencies.snapshotDatabase(filePath, snapshot)
    } else {
      dependencies.runSystem('/usr/bin/sqlite3', ['-readonly', filePath, `.backup '${snapshot}'`], {
        timeout: COMMAND_TIMEOUT_MS,
        stdio: 'ignore',
      })
    }
    const after = assertRegularPrivateDatabase(filePath)
    if (before.dev !== after.dev || before.ino !== after.ino) {
      throw new Error(`Production database changed during snapshot: ${name}`)
    }
    removeSnapshotSidecars(snapshot)
    chmodSync(snapshot, 0o600)
    chownSync(snapshot, config.controllerUid, config.controllerGid)
    const snapshotState = assertRegularPrivateDatabase(snapshot)
    const digest = sha256File(snapshot)
    if (digest !== verifiedDigests[name]) {
      verifySqliteDatabase(dependencies, snapshot, { immutable: true })
      removeSnapshotSidecars(snapshot)
    }
    const descriptor = openSync(
      snapshot,
      fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW,
    )
    try {
      fsyncSync(descriptor)
    } finally {
      closeSync(descriptor)
    }
    snapshots[name] = {
      digest,
      gid: before.gid,
      mode: before.mode & 0o7777,
      path: snapshot,
      size: snapshotState.size,
      uid: before.uid,
    }
  }
  syncDirectory(directory)
  return snapshots
}

function restoreDatabaseSnapshots(config, dependencies, snapshots) {
  for (const { name, filePath } of databasePaths(config)) {
    const snapshot = snapshots[name]
    const snapshotState = snapshot ? assertRegularPrivateDatabase(snapshot.path) : null
    if (
      !snapshot
      || snapshotState.uid !== config.controllerUid
      || (snapshotState.mode & 0o7777) !== 0o600
      || snapshotState.size !== snapshot.size
      || sha256File(snapshot.path) !== snapshot.digest
    ) {
      throw new Error(`Database snapshot is unavailable or changed: ${name}`)
    }
    verifySqliteDatabase(dependencies, snapshot.path, { immutable: true })
    const temporary = `${filePath}.restore-${process.pid}-${randomUUID()}`
    try {
      copyFileSync(snapshot.path, temporary, fsConstants.COPYFILE_EXCL)
      chmodSync(temporary, snapshot.mode)
      chownSync(temporary, snapshot.uid, snapshot.gid)
      const descriptor = openSync(temporary, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW)
      try {
        fsyncSync(descriptor)
      } finally {
        closeSync(descriptor)
      }
      // Services are stopped. A hot journal or WAL from the interrupted candidate
      // belongs to the replaced file; left in place it would be replayed onto the
      // restored snapshot (D8). Remove it before the snapshot takes the path.
      for (const sidecar of databaseSidecarPaths(filePath)) rmSync(sidecar, { force: true })
      syncDirectory(path.dirname(filePath))
      renameSync(temporary, filePath)
      syncDirectory(path.dirname(filePath))
      verifySqliteDatabase(dependencies, filePath)
    } finally {
      rmSync(temporary, { force: true })
    }
  }
}

// 2026-12-10: every migration deploy left a full copy of the three databases here and
// nothing removed them; 24 copies (24 GiB, import-ops alone is 1.7 GiB) filled the
// system disk to 85%. Automatic rollback uses only the copy of its own deploy; keep one more
// (BUB-718) so that two deploys in a day can still be compared by hand. The daily R2 backup
// keeps 14 days of all three databases. Never prune while a transaction is pending,
// because its state file points at its snapshot.
const RETAINED_DATABASE_SNAPSHOTS = 2
const DATABASE_SNAPSHOT_DIRECTORY = /^snapshots-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u

function pruneDatabaseSnapshots(stateRoot, keep = RETAINED_DATABASE_SNAPSHOTS) {
  if (existsSync(path.join(stateRoot, 'active.json'))) return []
  const candidates = readdirSync(stateRoot, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && DATABASE_SNAPSHOT_DIRECTORY.test(entry.name))
    .map(entry => ({ name: entry.name, mtimeMs: lstatSync(path.join(stateRoot, entry.name)).mtimeMs }))
    .sort((left, right) => right.mtimeMs - left.mtimeMs || left.name.localeCompare(right.name))
  const removed = []
  for (const { name } of candidates.slice(keep)) {
    rmSync(path.join(stateRoot, name), { recursive: true, force: true })
    removed.push(name)
  }
  if (removed.length > 0) syncDirectory(stateRoot)
  return removed
}

function pruneDatabaseSnapshotsAfterTransaction(stateRoot) {
  // Best effort: a failed cleanup must not change the deployment outcome or receipt.
  try {
    pruneDatabaseSnapshots(stateRoot)
  } catch (error) {
    process.stderr.write(`EQB database snapshot cleanup skipped: ${error?.message || error}\n`)
  }
}

// Exposed for scripts/lib/verifyControllerDatabaseFiles.mjs only: real SQLite files,
// real hashing, no production wiring.
export const DATABASE_FILE_OPERATIONS_FOR_VERIFICATION = Object.freeze({
  databaseUsesWal,
  sha256File,
  snapshotDatabases,
  restoreDatabaseSnapshots,
  pruneDatabaseSnapshots,
  verifySqliteDatabase,
})

// Runs in the target release's directory against the disposable copy in argv[1].
const IMPORT_OPS_COPY_ENSURES = `
  import { createImportReviewStore } from './server/import-review/importReviewStore.mjs'
  import { createSourceIntakeStore } from './server/source-intake/sourceIntakeStore.mjs'
  const dbPath = process.argv[1] + '/import-ops.sqlite'
  const filesRoot = process.argv[1] + '/import-files'
  for (let attempt = 0; attempt < 2; attempt += 1) {
    createImportReviewStore({ dbPath, filesRoot, rendererBuildId: 'deployment-maintenance' })
    createSourceIntakeStore({ dbPath, filesRoot })
  }
`

function runImportOpsPersistenceEnsures(config, dependencies, sha) {
  const release = readReleaseMarker(config, sha).directory
  const script = `
    import { realpathSync } from 'node:fs'
    import path from 'node:path'
    import { createImportReviewStore } from './server/import-review/importReviewStore.mjs'
    import { createSourceIntakeStore } from './server/source-intake/sourceIntakeStore.mjs'
    const root = process.cwd()
    const dbPath = path.join(root, 'data/import-ops.sqlite')
    const filesRoot = path.join(root, 'data/import-ops/files')
    const configured = [
      [process.env.QUESTION_BANK_DB, path.join(root, 'data/question-bank.sqlite')],
      [process.env.USER_DATA_DB, path.join(root, 'data/user-data.sqlite')],
      [process.env.QUESTION_BANK_IMPORT_OPS_DB, dbPath],
    ]
    if (configured.some(([value, fallback]) => realpathSync(value || fallback) !== realpathSync(fallback))) {
      throw new Error('Production database override is outside the reviewed shared-data contract')
    }
    createImportReviewStore({ dbPath, filesRoot, rendererBuildId: 'deployment-maintenance' })
    createSourceIntakeStore({ dbPath, filesRoot })
  `
  for (let attempt = 0; attempt < 2; attempt += 1) {
    if (typeof dependencies.runRuntime === 'function') {
      dependencies.runRuntime('/usr/bin/node', [
        '--env-file-if-exists=/opt/eqb/shared/.env',
        '--input-type=module', '-e', script,
      ], { cwd: release, timeout: COMMAND_TIMEOUT_MS, stdio: 'ignore' })
    } else {
      dependencies.runSystem('/usr/sbin/runuser', [
        '-u', config.runtimeUser, '--',
        '/usr/bin/env', '-i',
        'HOME=/opt/eqb/shared',
        'PATH=/usr/local/bin:/usr/bin:/bin',
        '/usr/bin/node',
        '--env-file-if-exists=/opt/eqb/shared/.env',
        '--input-type=module', '-e', script,
      ], { cwd: release, timeout: COMMAND_TIMEOUT_MS, stdio: 'ignore' })
    }
  }
}

function serviceAction(config, dependencies, action, service) {
  dependencies.runSystem('/usr/bin/systemctl', [action, service], {
    timeout: SYSTEMD_OPERATION_TIMEOUT_MS,
    stdio: 'ignore',
  })
}

async function localHealthCheck(config, dependencies) {
  const deadline = Date.now() + HEALTH_TIMEOUT_MS
  for (let attempt = 1; attempt <= HEALTH_ATTEMPTS; attempt += 1) {
    const healthy = commandHealthy(
      dependencies,
      '/usr/bin/systemctl',
      ['is-active', '--quiet', config.service],
    ) && commandHealthy(
      dependencies,
      '/usr/bin/curl',
      ['--fail', '--silent', '--show-error', '--max-time', '10', '--output', '/dev/null',
        'http://127.0.0.1:8787/api/health'],
    ) && readinessHealthy(dependencies, ['--max-time', '10', `http://127.0.0.1:8787${READINESS_PATH}`])
    if (healthy) return true
    if (attempt < HEALTH_ATTEMPTS && Date.now() < deadline) {
      await dependencies.sleep(Math.min(HEALTH_INTERVAL_MS, deadline - Date.now()))
    }
  }
  return false
}

// Health check O2 (2026-12-09): /api/health only proves the process answers. The
// readiness route also proves login is enforced (users exist, so the auth gate is
// not bootstrap-open), the three databases open, and the newest public paper's PDF
// manifest and audio are in storage. A release older than the route does not know it:
// its auth gate answers 401 before routing (login enforced) or, without users, 404.
// Both keep the previous liveness-only standard, so rolling back to it stays possible.
const READINESS_PATH = '/api/health/ready'
function readinessHealthy(dependencies, args, timeout = 15_000) {
  try {
    const status = String(dependencies.runSystem('/usr/bin/curl', [
      '--silent', '--show-error', '--output', '/dev/null', '--write-out', '%{http_code}', ...args,
    ], { timeout, stdio: ['ignore', 'pipe', 'ignore'] }) ?? '').trim()
    return status === '200' || status === '401' || status === '404'
  } catch {
    return false
  }
}

function commandHealthy(dependencies, command, args, timeout = 15_000) {
  try {
    dependencies.runSystem(command, args, {
      timeout,
      stdio: 'ignore',
    })
    return true
  } catch {
    return false
  }
}

async function healthCheck(config, dependencies) {
  const deadline = Date.now() + HEALTH_TIMEOUT_MS
  const boundedCommandHealthy = (command, args, maximumTimeout = 15_000) => {
    const remaining = deadline - Date.now()
    if (remaining <= 0) return false
    return commandHealthy(
      dependencies,
      command,
      args,
      Math.max(1, Math.min(maximumTimeout, Math.ceil(remaining))),
    )
  }
  const ready = (args) => {
    const remaining = deadline - Date.now()
    if (remaining <= 0) return false
    return readinessHealthy(dependencies, [
      '--max-time', Math.max(0.001, Math.min(10, remaining / 1000)).toFixed(3), ...args,
    ], Math.max(1, Math.min(15_000, Math.ceil(remaining))))
  }
  const curl = (args) => {
    const remaining = deadline - Date.now()
    if (remaining <= 0) return false
    return boundedCommandHealthy('/usr/bin/curl', [
      '--fail',
      '--silent',
      '--show-error',
      '--max-time', Math.max(0.001, Math.min(10, remaining / 1000)).toFixed(3),
      '--output', '/dev/null',
      ...args,
    ], remaining)
  }
  for (let attempt = 1; attempt <= HEALTH_ATTEMPTS; attempt += 1) {
    if (Date.now() >= deadline) return false
    const healthy = boundedCommandHealthy(
      '/usr/bin/systemctl',
      ['is-active', '--quiet', config.service],
    ) && boundedCommandHealthy(
      '/usr/bin/systemctl',
      ['is-active', '--quiet', config.caddyService],
    ) && curl(['http://127.0.0.1:8787/api/health'])
      && ready([`http://127.0.0.1:8787${READINESS_PATH}`])
      && curl(['--resolve', 'eqbank.cc:443:127.0.0.1', 'https://eqbank.cc/api/health'])
      && ready(['--resolve', 'eqbank.cc:443:127.0.0.1', `https://eqbank.cc${READINESS_PATH}`])
      && curl(['--resolve', 'eqbank.cc:443:127.0.0.1', 'https://eqbank.cc/'])
      && curl(['https://eqbank.cc/api/health'])
      && curl(['https://eqbank.cc/'])
      && curl(['https://eqbank.cc/ops/'])
      && curl(['https://eqbank.cc/ops/?view=review'])
    if (healthy) return true
    if (attempt < HEALTH_ATTEMPTS && Date.now() < deadline) {
      await dependencies.sleep(Math.min(HEALTH_INTERVAL_MS, deadline - Date.now()))
    } else {
      return false
    }
  }
  return false
}

function readLongJobs(dependencies, id) {
  let answer
  try {
    answer = String(dependencies.runSystem('/usr/bin/curl', [
      '--silent', '--show-error', '--max-time', '10', '--write-out', '\n%{http_code}', `http://127.0.0.1:8787${LONG_JOBS_PATH}`,
    ], { timeout: 15_000, stdio: ['ignore', 'pipe', 'ignore'] }) ?? '')
  } catch { return { state: 'unreachable' } }
  const split = answer.lastIndexOf('\n')
  const status = answer.slice(split + 1).trim()
  // A release older than the route: its sign-in gate answers 401 before routing (404 without users).
  if (status === '401' || status === '404') return { state: 'unsupported' }
  try {
    const body = JSON.parse(answer.slice(0, split))
    if (status === '200' && Array.isArray(body.jobs)) return { state: body.yieldId === id ? 'yielding' : 'not-yielding', jobs: body.jobs }
  } catch { /* not this route's answer */ }
  return { state: 'unreachable' }
}

// Asks the running release to start no new long job (server/deployYield.mjs) and waits for those in hand:
// up to 5 minutes; a publication until it ends, 16 minutes at most, and if it is still alive then the deploy
// fails here, before anything has changed. A PDF pack or a finalize records only at its end, so after
// 5 minutes it is cut off and simply done again. A release without the route, or one that does not answer,
// is restarted as before, unless its last answer named a publication: a stalled or just restarted server may
// still have it in hand. The returned function ends the request; if this process dies, the lease lapses.
// To deploy without waiting: `touch /opt/eqb/deployments/yield-off` (remove it to wait again).
// `earlierMs`: what an earlier wait of the same deploy took, so that two waits stay within one 16-minute limit
// and the transport's 30 minutes.
export async function yieldLongJobs(config, dependencies, earlierMs = 0) {
  if (!config.yieldFile) return () => {}
  const now = () => dependencies.now?.() ?? Date.now()
  const started = now()
  let id = randomUUID()
  let requestedAt = started
  let leaseUntil = 0
  let kinds = []
  const release = () => { try { rmSync(config.yieldFile, { force: true }) } catch { /* the lease lapses */ } }
  const report = (outcome) => {
    try {
      const message = `EQB_DEPLOY_YIELD ${JSON.stringify({ outcome, waitedMs: now() - started, jobs: kinds })}\n`
      if (dependencies.log) dependencies.log(message)
      else process.stderr.write(message)
    } catch { /* Logging failure must not affect activation or rollback. */ }
  }
  const renew = (always = false) => {
    if (!always && leaseUntil - now() > YIELD_LEASE_MS / 2) return
    leaseUntil = now() + YIELD_LEASE_MS
    const directory = path.dirname(config.yieldFile)
    mkdirSync(directory, { recursive: true, mode: 0o755 })
    chmodSync(directory, 0o755)
    const temporary = `${config.yieldFile}.${id}`
    writeFileSync(temporary, JSON.stringify({ id, requestedAt, expiresAt: leaseUntil }))
    chmodSync(temporary, 0o644)
    renameSync(temporary, config.yieldFile)
  }
  if (existsSync(path.join(config.root, 'deployments', 'yield-off'))) { report('switched-off'); return release }
  let failures = 0
  try {
    while (true) {
      renew()
      const { state, jobs } = readLongJobs(dependencies, id)
      if (state === 'unsupported') { report(state); return release }
      if (jobs) kinds = jobs.map(job => String(job?.kind))
      failures = state === 'yielding' ? 0 : failures + 1
      if (state === 'not-yielding') {
        // It started after this request was made, so it ignores it: ask again.
        id = randomUUID()
        requestedAt = now()
        renew(true)
      }
      const waited = now() - started
      if (kinds.includes('publication')) {
        if (waited + earlierMs >= PUBLICATION_WAIT_MS) {
          report('publication-still-running')
          throw controllerFailure('PUBLICATION_STILL_RUNNING', 'A publication is still running; nothing was changed')
        }
      } else if (failures >= 3) { report('unreachable'); return release }
      else if (state === 'yielding' && (!kinds.length || waited >= LONG_JOB_WAIT_MS)) {
        // A full lease for the steps between here and the restart.
        renew(true)
        report(kinds.length ? 'timed-out' : 'idle')
        return release
      }
      await dependencies.sleep(LONG_JOB_POLL_MS)
    }
  } catch (error) {
    release()
    if (error.controllerFailureCode) throw error
    // Never let the yield itself stop a deploy.
    report('failed')
    return release
  }
}

function restart(config, dependencies) {
  serviceAction(config, dependencies, 'restart', config.service)
}

// Exercise startup ensures on disposable online copies, never on live databases.
// A private network makes the health port independent of the serving release;
// the mount sandbox allows writes only to this preparation directory.
// Returns the digests of the copies as taken, all of which passed the integrity check.
function checkCandidate(config, dependencies, sha, { verifyMigrated = false } = {}) {
  const directory = mkdtempSync(path.join(config.root, 'releases', '.candidate-health-'))
  try {
    const copies = snapshotDatabases(config, dependencies, directory)
    dependencies.chown(directory, config.runtimeUser, config.runtimeUser)
    const release = readReleaseMarker(config, sha).directory
    const sandboxed = (seconds, script, ...args) => dependencies.runSystem('/usr/bin/systemd-run', [
      '--quiet', '--wait', '--collect', '--pipe',
      '--property=Type=exec', `--property=RuntimeMaxSec=${seconds}s`,
      '--property=KillMode=control-group', '--property=PrivateNetwork=yes',
      '--property=ProtectSystem=strict', '--property=ProtectHome=yes',
      '--property=PrivateTmp=yes', '--property=NoNewPrivileges=yes',
      `--property=ReadWritePaths=${directory}`, `--property=WorkingDirectory=${release}`,
      `--uid=${config.runtimeUser}`, '--', '/usr/bin/env', '-i',
      'PATH=/usr/local/bin:/usr/bin:/bin', 'NODE_ENV=production',
      '/usr/bin/node', '--input-type=module', '-e', script, directory, ...args,
    ], { timeout: (seconds + 30) * 1000, stdio: 'ignore' })
    // The app builds the source-intake store only on its first request, so starting it does
    // not migrate those tables: run the same shape owners the live database will get.
    if (verifyMigrated) sandboxed(600, IMPORT_OPS_COPY_ENSURES)
    const script = `
      import { spawn } from 'node:child_process'
      import { setTimeout } from 'node:timers/promises'
      const directory = process.argv[1]
      const child = spawn('/usr/bin/node', ['server/api.mjs'], {
        stdio: 'ignore', env: { ...process.env,
          QUESTION_BANK_DB: directory + '/question-bank.sqlite',
          USER_DATA_DB: directory + '/user-data.sqlite',
          QUESTION_BANK_IMPORT_OPS_DB: directory + '/import-ops.sqlite',
          QUESTION_BANK_IMPORT_OPS_ROOT: directory + '/import-files',
          QUESTION_BANK_USER_SPACE_ROOT: directory + '/user-files',
          QUESTION_BANK_PAPER_ASSET_ROOT: directory + '/paper-assets',
          AI_DAILY_USAGE_SNAPSHOT_PATH: directory + '/ai-usage.json',
          QUESTION_BANK_API_PORT: '8787',
        },
      })
      let failed = false
      child.on('error', () => { failed = true })
      let healthy = false
      try {
        for (let attempt = 0; attempt < 30 && child.exitCode === null && !failed; attempt++) {
          try {
            const response = await fetch('http://127.0.0.1:8787/api/health', { signal: AbortSignal.timeout(1000) })
            if (response.ok && (await response.json()).ok === true) { healthy = true; break }
          } catch {}
          await setTimeout(1000)
        }
      } finally {
        // Let it close its databases: a rollback journal left behind would fail the check below.
        const exited = child.exitCode !== null || failed ? null : new Promise(resolve => child.once('exit', resolve))
        child.kill('SIGTERM')
        await Promise.race([exited, setTimeout(8_000)])
      }
      process.exit(healthy ? 0 : 1)
    `
    sandboxed(75, script)
    if (verifyMigrated) {
      try {
        for (const { name } of databasePaths(config)) {
          assertRegularPrivateDatabase(path.join(directory, name))
          verifySqliteDatabase(dependencies, path.join(directory, name))
        }
      } catch {
        throw controllerFailure('CANDIDATE_DATABASE_CHECK_FAILED', 'Migrated database copy failed its integrity check')
      }
    }
    return Object.fromEntries(Object.entries(copies).map(([name, copy]) => [name, copy.digest]))
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}

// Each recovery action is independent: a timed-out stop/start must not skip
// restoring the other service. Call only when previous DB compatibility holds.
async function restorePreviousServices(config, dependencies, previousSha) {
  const failed = []
  let pointerChanged = false
  const attempt = (stage, action) => {
    try { action() } catch { failed.push(stage) }
  }
  attempt('POINTER', () => {
    pointerChanged = currentReleaseSha(config) !== previousSha
    if (pointerChanged) switchCurrent(config, previousSha)
  })
  let previousSelected = false
  attempt('POINTER_VERIFY', () => { previousSelected = currentReleaseSha(config) === previousSha })
  if (previousSelected) {
    attempt('START_APP', () => serviceAction(config, dependencies, pointerChanged ? 'restart' : 'start', config.service))
    attempt('START_CADDY', () => serviceAction(config, dependencies, 'start', config.caddyService))
  }
  const healthy = previousSelected && await healthCheck(config, dependencies)
  if (!healthy) failed.push('HEALTH')
  return { previousSelected, healthy, failed }
}

function writeReceipt(config, receipt) {
  const receipts = path.join(config.root, 'deployments', 'receipts')
  ensureDirectory(receipts, 0o700)
  const timestamp = receipt.finishedAt.replaceAll(/[^0-9]/gu, '')
  const receiptPath = path.join(receipts, `${timestamp}-${receipt.targetSha}-${randomUUID()}.json`)
  privateWrite(receiptPath, `${JSON.stringify(receipt, null, 2)}\n`)
  return receiptPath
}

function terminalReceipt({
  targetSha,
  previousSha,
  staged,
  noOp,
  rolledBack,
  rollbackHealthy,
  failureCode,
  startedAt,
}) {
  return {
    schemaVersion: EQB_DEPLOY_RECEIPT_SCHEMA_VERSION,
    controllerVersion: EQB_DEPLOY_CONTROLLER_VERSION,
    state: 'reported',
    conclusion: failureCode ? 'failure' : 'success',
    targetSha,
    previousSha,
    staged,
    noOp,
    rolledBack,
    rollbackHealthy,
    failureCode,
    startedAt,
    finishedAt: new Date().toISOString(),
  }
}

async function deploy(config, dependencies, targetSha, reviewedCodeOnlyDigest = null) {
  const startedAt = new Date().toISOString()
  let previousSha = null
  let staged = false
  let noOp = false
  let rolledBack = false
  let rollbackHealthy = null
  let failureCode = null
  let phase = 'PREPARATION'
  let rolledBackFrom
  let endYield = () => {}

  assertLayout(config, dependencies)
  try {
    previousSha = currentReleaseSha(config)
    let activation
    try { activation = latestActivation(config, previousSha) } catch { /* No rollback authority. */ }
    if (reviewedCodeOnlyDigest === null && targetSha !== previousSha && activation?.previousSha === targetSha) {
      if (activation.schemaVersion === EQB_REVIEWED_PERSISTENCE_RECEIPT_SCHEMA_VERSION) {
        throw controllerFailure('ROLLBACK_AFTER_MIGRATION_REFUSED', 'Current activation migrated persistence')
      }
      readReleaseMarker(config, targetSha)
      rolledBackFrom = previousSha
      retainAssets(config, dependencies, [previousSha, targetSha])
      endYield = await yieldLongJobs(config, dependencies)
    } else {
      const fetchedSha = fetchMain(config, dependencies)
      if (fetchedSha !== targetSha) throw new Error('Production source main does not match target SHA')
      assertOrdinaryReleaseBoundary(config, dependencies, previousSha, targetSha, reviewedCodeOnlyDigest)
      pruneReleasesAndLog(config, dependencies, previousSha, targetSha)
      staged = prepareRelease(config, dependencies, targetSha).staged
      retainAssets(config, dependencies, [previousSha, targetSha])
      if (previousSha !== targetSha) {
        checkCandidate(config, dependencies, targetSha)
        endYield = await yieldLongJobs(config, dependencies)
      }
      const recheckedSha = fetchMain(config, dependencies)
      if (recheckedSha !== targetSha) throw new Error('GitHub main changed while preparing release')
    }

    if (previousSha === targetSha) {
      noOp = true
      if (!await healthCheck(config, dependencies)) throw controllerFailure('CURRENT_RELEASE_UNHEALTHY', 'Current release is unhealthy')
    } else {
      phase = 'SWITCH_CURRENT'
      switchCurrent(config, targetSha)
      phase = 'RESTART_APP'
      restart(config, dependencies)
      phase = 'PUBLIC_HEALTH'
      if (!await healthCheck(config, dependencies)) throw controllerFailure('HEALTH_CHECK_FAILED', 'Candidate is unhealthy')
    }
  } catch (error) {
    failureCode ||= error.controllerFailureCode
      || (error.message === 'GitHub main changed while preparing release'
        ? 'MAIN_CHANGED'
        : `${phase}_FAILED`)
    if (previousSha !== null && (phase !== 'PREPARATION' || !await healthCheck(config, dependencies))) {
      const restored = await restorePreviousServices(config, dependencies, previousSha)
      rolledBack = restored.previousSelected && phase !== 'PREPARATION'
      rollbackHealthy = restored.healthy
      if (restored.failed.length) failureCode += `__ROLLBACK_${restored.failed.join('_')}_FAILED`
    }
  } finally { endYield() }

  const receipt = terminalReceipt({
    targetSha,
    previousSha,
    staged,
    noOp,
    rolledBack,
    rollbackHealthy,
    failureCode,
    startedAt,
  })
  if (rolledBackFrom) receipt.rolledBackFrom = rolledBackFrom
  const receiptPath = writeReceipt(config, receipt)
  return { receipt, receiptPath }
}

function maintenanceStateRoot(config, kind) {
  return path.join(config.root, 'deployments', kind)
}

function readJsonFile(filePath) {
  return JSON.parse(readFileSync(filePath, 'utf8'))
}

function readPrivateMaintenanceState(config, statePath) {
  const metadata = lstatSync(statePath)
  if (
    !metadata.isFile()
    || metadata.isSymbolicLink()
    || metadata.uid !== config.controllerUid
    || (metadata.mode & 0o7777) !== 0o600
    || metadata.nlink !== 1
  ) throw new Error('Maintenance transaction state is unsafe')
  return readJsonFile(statePath)
}

function writeMaintenanceState(statePath, state) {
  privateWrite(statePath, `${JSON.stringify(state, null, 2)}\n`)
}

function maintenanceReceiptPath(config, kind, targetSha) {
  const receipts = path.join(config.root, 'deployments', 'receipts')
  ensureDirectory(receipts, 0o700)
  return path.join(
    receipts,
    `${new Date().toISOString().replaceAll(/[^0-9]/gu, '')}-${kind}-${targetSha}-${randomUUID()}.json`,
  )
}

function writeMaintenanceReceipt(config, kind, receipt) {
  const receiptPath = maintenanceReceiptPath(config, kind, receipt.targetSha)
  privateWrite(receiptPath, `${JSON.stringify(receipt, null, 2)}\n`)
  return receiptPath
}

function reviewedPersistenceReceipt({
  targetSha,
  previousSha,
  staged,
  changedPaths,
  changedPathsDigest,
  snapshots,
  trafficReopened,
  rolledBack,
  databasesRestored,
  rollbackHealthy,
  recovered,
  failureCode,
  startedAt,
}) {
  return {
    schemaVersion: EQB_REVIEWED_PERSISTENCE_RECEIPT_SCHEMA_VERSION,
    controllerVersion: EQB_DEPLOY_CONTROLLER_VERSION,
    state: 'reported',
    conclusion: failureCode ? 'failure' : 'success',
    targetSha,
    previousSha,
    staged,
    changedPersistencePaths: changedPaths,
    changedPersistencePathsDigest: changedPathsDigest,
    databaseSnapshots: Object.fromEntries(Object.entries(snapshots || {})
      .map(([name, snapshot]) => [name, snapshot.digest])),
    trafficReopened,
    rolledBack,
    databasesRestored,
    rollbackHealthy,
    recovered,
    failureCode,
    startedAt,
    finishedAt: new Date().toISOString(),
  }
}

async function recoverReviewedPersistence(config, dependencies, statePath, expected) {
  const state = readPrivateMaintenanceState(config, statePath)
  const snapshotNames = Object.keys(state.snapshots || {}).sort()
  const expectedSnapshotNames = databasePaths(config).map(({ name }) => name).sort()
  if (
    state?.schemaVersion !== 'eqb-reviewed-persistence-state-v1'
    || state.targetSha !== expected.targetSha
    || state.changedPathsDigest !== expected.changedPathsDigest
    || !SHA.test(state.previousSha || '')
    || !Array.isArray(state.changedPaths)
    || state.changedPaths.length === 0
    || changedPathDigest(state.changedPaths) !== state.changedPathsDigest
    || typeof state.staged !== 'boolean'
    || typeof state.trafficReopened !== 'boolean'
    || typeof state.startedAt !== 'string'
    || (snapshotNames.length !== 0
      && snapshotNames.join('\n') !== expectedSnapshotNames.join('\n'))
    || Object.entries(state.snapshots || {}).some(([name, snapshot]) => (
      !snapshot
      || !DIGEST.test(snapshot.digest || '')
      || !Number.isSafeInteger(snapshot.uid)
      || !Number.isSafeInteger(snapshot.gid)
      || !Number.isSafeInteger(snapshot.mode)
      || !Number.isSafeInteger(snapshot.size)
      || path.resolve(snapshot.path || '') !== path.join(path.dirname(snapshot.path || ''), name)
      || path.dirname(path.resolve(snapshot.path || '')).startsWith(
        `${path.resolve(path.dirname(statePath))}${path.sep}`,
      ) === false
    ))
  ) throw new Error('A different or invalid reviewed-persistence transaction is pending')

  let failureCode = 'INTERRUPTED_BEFORE_TRAFFIC'
  let rolledBack = false
  let databasesRestored = false
  let rollbackHealthy = null
  if (state.trafficReopened) {
    const targetHealthy = currentReleaseSha(config) === state.targetSha
      && await healthCheck(config, dependencies)
    failureCode = targetHealthy ? null : 'POST_TRAFFIC_MANUAL_RECOVERY_REQUIRED'
    if (targetHealthy) {
      // The interruption may have come before, or been, the deferred check. Without WAL that
      // check was already done before traffic reopened.
      try {
        const { filePath } = databasePaths(config).find(({ name }) => name === DEFERRED_CHECK_DATABASE)
        if (databaseUsesWal(filePath)) verifyDeferredDatabase(config, dependencies)
      } catch (error) {
        failureCode = error.controllerFailureCode || 'POST_TRAFFIC_DATABASE_CHECK_UNFINISHED'
      }
    }
  } else {
    try {
      serviceAction(config, dependencies, 'stop', config.caddyService)
      serviceAction(config, dependencies, 'stop', config.service)
      if (Object.keys(state.snapshots || {}).length > 0) {
        restoreDatabaseSnapshots(config, dependencies, state.snapshots)
        databasesRestored = true
      }
      switchCurrent(config, state.previousSha)
      rolledBack = true
      serviceAction(config, dependencies, 'start', config.service)
      serviceAction(config, dependencies, 'start', config.caddyService)
      rollbackHealthy = await healthCheck(config, dependencies)
    } catch {
      rollbackHealthy = false
      failureCode = 'PRE_TRAFFIC_ROLLBACK_FAILED'
    }
  }
  const receipt = reviewedPersistenceReceipt({
    targetSha: state.targetSha,
    previousSha: state.previousSha,
    staged: state.staged,
    changedPaths: state.changedPaths,
    changedPathsDigest: state.changedPathsDigest,
    snapshots: state.snapshots,
    trafficReopened: state.trafficReopened,
    rolledBack,
    databasesRestored,
    rollbackHealthy,
    recovered: true,
    failureCode,
    startedAt: state.startedAt,
  })
  const receiptPath = writeMaintenanceReceipt(config, 'reviewed-persistence', receipt)
  if (failureCode === null || rollbackHealthy === true) {
    rmSync(statePath)
    syncDirectory(path.dirname(statePath))
    pruneDatabaseSnapshotsAfterTransaction(path.dirname(statePath))
  }
  return { receipt, receiptPath }
}

async function deployReviewedPersistence(
  config,
  dependencies,
  targetSha,
  expectedChangedPathsDigest,
) {
  const startedAt = new Date().toISOString()
  assertLayout(config, dependencies)
  const stateRoot = maintenanceStateRoot(config, 'reviewed-persistence')
  ensureDirectory(stateRoot, 0o700)
  const statePath = path.join(stateRoot, 'active.json')
  if (existsSync(statePath)) {
    return recoverReviewedPersistence(config, dependencies, statePath, {
      targetSha,
      changedPathsDigest: expectedChangedPathsDigest,
    })
  }

  let previousSha = null
  let staged = false
  let changedPaths = []
  let snapshots = {}
  let trafficReopened = false
  let rolledBack = false
  let databasesRestored = false
  let rollbackHealthy = null
  let failureCode = null
  let state = null
  let persistenceStarted = false
  let endYield = () => {}
  let phase = 'PREPARATION'
  try {
    previousSha = currentReleaseSha(config)
    const fetchedSha = fetchMain(config, dependencies)
    if (fetchedSha !== targetSha) throw new Error('Production source main does not match target SHA')
    const stableLauncherChanges = changedProtectedPaths(
      config, dependencies, previousSha, targetSha, STABLE_LAUNCHER_PATHS,
    )
    if (
      stableLauncherChanges.length > 0
      && !hostConfigurationMatchesTarget(config, dependencies, targetSha)
    ) {
      throw controllerFailure(
        'STABLE_LAUNCHER_UPDATE_REQUIRES_ROOT',
        'Target changes the root-installed stable deployment launchers',
      )
    }
    const hostConfigurationChanges = changedProtectedPaths(
      config, dependencies, previousSha, targetSha, HOST_CONFIGURATION_PATHS,
    )
    if (
      hostConfigurationChanges.length > 0
      && !hostConfigurationMatchesTarget(config, dependencies, targetSha)
    ) throw controllerFailure('HOST_CONFIGURATION_UPDATE_REQUIRED', 'Target host configuration is not installed')
    changedPaths = changedProtectedPaths(
      config, dependencies, previousSha, targetSha, PERSISTENCE_AUTHORITY_PATHS,
    )
    if (changedPaths.length === 0) {
      throw controllerFailure(
        'REVIEWED_PERSISTENCE_DIFF_REQUIRED',
        'Reviewed-persistence deploy requires a non-empty protected diff',
      )
    }
    if (changedPathDigest(changedPaths) !== expectedChangedPathsDigest) {
      throw controllerFailure('REVIEWED_PERSISTENCE_DIFF_MISMATCH', 'Protected diff is not the reviewed diff')
    }
    staged = prepareRelease(config, dependencies, targetSha).staged
    retainAssets(config, dependencies, [previousSha, targetSha])
    // Before the candidate check: a publication after it would change the bank, and the changed snapshot
    // would be verified again while the site is stopped. The check can outlast the lease (a publication that
    // slips in then costs only that second verification), so ask once more.
    const yieldedAt = dependencies.now?.() ?? Date.now()
    endYield = await yieldLongJobs(config, dependencies)
    const yieldedMs = (dependencies.now?.() ?? Date.now()) - yieldedAt
    const verifiedDigests = checkCandidate(config, dependencies, targetSha, { verifyMigrated: true })
    endYield = await yieldLongJobs(config, dependencies, yieldedMs)
    if (fetchMain(config, dependencies) !== targetSha) {
      throw controllerFailure('MAIN_CHANGED', 'GitHub main changed while preparing release')
    }
    state = {
      schemaVersion: 'eqb-reviewed-persistence-state-v1',
      targetSha,
      previousSha,
      changedPaths,
      changedPathsDigest: expectedChangedPathsDigest,
      staged,
      snapshots,
      trafficReopened,
      startedAt,
    }
    phase = 'SAVE_MAINTENANCE'
    writeMaintenanceState(statePath, state)
    phase = 'STOP_CADDY'
    serviceAction(config, dependencies, 'stop', config.caddyService)
    phase = 'STOP_APP'
    serviceAction(config, dependencies, 'stop', config.service)
    phase = 'SNAPSHOT_DATABASES'
    snapshots = snapshotDatabases(config, dependencies, path.join(stateRoot, `snapshots-${randomUUID()}`), verifiedDigests)
    state = { ...state, snapshots }
    phase = 'SAVE_SNAPSHOTS'
    writeMaintenanceState(statePath, state)
    phase = 'SWITCH_CURRENT'
    switchCurrent(config, targetSha)
    phase = 'ENSURE_DATABASES'
    persistenceStarted = true
    runImportOpsPersistenceEnsures(config, dependencies, targetSha)
    phase = 'START_APP'
    serviceAction(config, dependencies, 'start', config.service)
    if (!await localHealthCheck(config, dependencies)) {
      throw controllerFailure('LOCAL_MIGRATION_HEALTH_FAILED', 'Candidate failed local migration health')
    }
    verifyLiveDatabases(config, dependencies)

    phase = 'SECOND_START'
    serviceAction(config, dependencies, 'stop', config.service)
    serviceAction(config, dependencies, 'start', config.service)
    if (!await localHealthCheck(config, dependencies)) {
      throw controllerFailure('MIGRATION_IDEMPOTENCY_FAILED', 'Candidate failed second-start health')
    }
    const checkDeferred = verifyLiveDatabases(config, dependencies)

    trafficReopened = true
    state = { ...state, trafficReopened }
    phase = 'REOPEN_TRAFFIC'
    writeMaintenanceState(statePath, state)
    serviceAction(config, dependencies, 'start', config.caddyService)
    if (!await healthCheck(config, dependencies)) {
      throw controllerFailure('POST_TRAFFIC_HEALTH_FAILED', 'Candidate failed after traffic reopened')
    }
    // Users may have written since: a failure here keeps the site up, reports the deploy as
    // failed and leaves the state file, which blocks every later deploy until a person
    // looks. It never restores the snapshot.
    phase = 'POST_TRAFFIC_DATABASE_CHECK'
    if (checkDeferred) verifyDeferredDatabase(config, dependencies)
  } catch (error) {
    failureCode = error.controllerFailureCode || `${phase}_FAILED`
    if (state && !trafficReopened) {
      let previousDatabasesSafe = !persistenceStarted
      if (!previousDatabasesSafe) {
        try {
          serviceAction(config, dependencies, 'stop', config.caddyService)
          serviceAction(config, dependencies, 'stop', config.service)
          restoreDatabaseSnapshots(config, dependencies, snapshots)
          databasesRestored = true
          previousDatabasesSafe = true
        } catch {
          failureCode += '__ROLLBACK_DATABASES_FAILED'
        }
      }
      if (previousDatabasesSafe) {
        const restored = await restorePreviousServices(config, dependencies, previousSha)
        rolledBack = restored.previousSelected
        rollbackHealthy = restored.healthy
        if (restored.failed.length) failureCode += `__ROLLBACK_${restored.failed.join('_')}_FAILED`
      } else {
        // Never start previous code against an incompletely restored schema.
        rollbackHealthy = false
      }
    }
  } finally { endYield() }

  const receipt = reviewedPersistenceReceipt({
    targetSha,
    previousSha,
    staged,
    changedPaths,
    changedPathsDigest: expectedChangedPathsDigest,
    snapshots,
    trafficReopened,
    rolledBack,
    databasesRestored,
    rollbackHealthy,
    recovered: false,
    failureCode,
    startedAt,
  })
  const receiptPath = writeMaintenanceReceipt(config, 'reviewed-persistence', receipt)
  if (
    existsSync(statePath)
    && (failureCode === null || rollbackHealthy === true)
  ) {
    rmSync(statePath)
    syncDirectory(path.dirname(statePath))
    pruneDatabaseSnapshotsAfterTransaction(stateRoot)
  }
  // BUB-718: three such deploys in a row left four unused 3.3 GB versions behind. Only after a success,
  // whose receipt above names the version to keep for a rollback; a failed deploy removes nothing.
  if (failureCode === null) pruneReleasesAndLog(config, dependencies, targetSha, targetSha)
  return { receipt, receiptPath }
}

function switchHostConfiguration(config, sha) {
  const prepared = path.join(hostConfigurationRoot(config), 'versions', assertSha(sha))
  if (!lstatSync(prepared).isDirectory()) throw new Error('Prepared host configuration is missing')
  const current = path.join(hostConfigurationRoot(config), 'current')
  const temporary = path.join(hostConfigurationRoot(config), `.current-${randomUUID()}`)
  symlinkSync(path.join('versions', sha), temporary)
  try {
    renameSync(temporary, current)
    syncDirectory(hostConfigurationRoot(config))
  } finally {
    rmSync(temporary, { force: true })
  }
  readHostConfigurationMarker(config)
}

function validateHostConfiguration(config, dependencies, directory) {
  if (
    readdirSync(directory).join('\n') !== 'deploy'
    || readdirSync(path.join(directory, 'deploy')).sort().join('\n')
      !== HOST_CONFIGURATION_PATHS.map((relative) => path.basename(relative)).sort().join('\n')
  ) throw new Error('Candidate host configuration file set is not exact')
  const paths = Object.fromEntries(HOST_CONFIGURATION_PATHS.map((relative) => [
    relative,
    path.join(directory, relative),
  ]))
  for (const filePath of Object.values(paths)) {
    const state = lstatSync(filePath)
    if (!state.isFile() || state.isSymbolicLink() || state.nlink !== 1) {
      throw new Error('Candidate host configuration contains an unsafe file')
    }
  }
  dependencies.runSystem('/usr/bin/node', ['--check', paths['deploy/eqb-deploy-controller.mjs']], {
    timeout: COMMAND_TIMEOUT_MS,
    stdio: 'ignore',
  })
  dependencies.runSystem('/usr/bin/systemd-analyze', [
    'verify', paths['deploy/eqb-release.service'],
  ], { timeout: COMMAND_TIMEOUT_MS, stdio: 'ignore' })
  dependencies.runSystem('/usr/bin/caddy', [
    'validate', '--config', paths['deploy/Caddyfile.release'],
  ], { timeout: COMMAND_TIMEOUT_MS, stdio: 'ignore' })
  return paths
}

function prepareHostConfiguration(config, dependencies, sha) {
  const root = hostConfigurationRoot(config)
  const versions = path.join(root, 'versions')
  ensureDirectory(root, 0o700)
  ensureDirectory(versions, 0o700)
  const finalDirectory = path.join(versions, sha)
  if (existsSync(finalDirectory)) {
    return { ...readHostConfigurationVersion(config, finalDirectory, sha), staged: false }
  }
  const staging = mkdtempSync(path.join(versions, `.staging-${sha}-`))
  const archiveDirectory = mkdtempSync(path.join(config.root, 'deployments', '.host-config-archive-'))
  const archive = path.join(archiveDirectory, `${sha}.tar`)
  try {
    const descriptor = openSync(archive, 'wx', 0o600)
    try {
      dependencies.runSystem('/usr/bin/git', [
        '-c', `safe.directory=${config.source}`,
        '-C', config.source,
        'archive', '--format=tar', sha,
        ...HOST_CONFIGURATION_PATHS,
      ], { timeout: COMMAND_TIMEOUT_MS, stdio: ['ignore', descriptor, 'inherit'] })
    } finally {
      closeSync(descriptor)
    }
    dependencies.runSystem('/usr/bin/tar', ['-xf', archive, '-C', staging], {
      timeout: COMMAND_TIMEOUT_MS,
      stdio: 'ignore',
    })
    validateHostConfiguration(config, dependencies, staging)
    const files = Object.fromEntries(HOST_CONFIGURATION_PATHS.map((relative) => [
      relative,
      sha256(readFileSync(path.join(staging, relative))),
    ]))
    const previousMarker = readHostConfigurationMarker(config).marker
    const stableLaunchers = previousMarker.stableLaunchers
    const marker = path.join(staging, '.eqb-host-configuration.json')
    privateWrite(marker, `${JSON.stringify({
      schemaVersion: 'eqb-host-configuration-v1',
      sha,
      files,
      stableLaunchers,
      ...(previousMarker.controlledSsh ? { controlledSsh: previousMarker.controlledSsh } : {}),
      preparedAt: new Date().toISOString(),
    }, null, 2)}\n`)
    dependencies.seal(staging)
    renameSync(staging, finalDirectory)
    syncDirectory(versions)
    return { directory: finalDirectory, staged: true }
  } finally {
    rmSync(archiveDirectory, { recursive: true, force: true })
    rmSync(staging, { recursive: true, force: true })
  }
}

function atomicInstall(source, destination, mode, config) {
  const temporary = path.join(path.dirname(destination), `.${path.basename(destination)}-${randomUUID()}`)
  try {
    copyFileSync(source, temporary, fsConstants.COPYFILE_EXCL)
    chmodSync(temporary, mode)
    chownSync(temporary, config.controllerUid, config.controllerGid)
    const descriptor = openSync(temporary, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW)
    try {
      fsyncSync(descriptor)
    } finally {
      closeSync(descriptor)
    }
    renameSync(temporary, destination)
    syncDirectory(path.dirname(destination))
  } finally {
    rmSync(temporary, { force: true })
  }
}

function hostConfigurationReceipt({
  targetSha,
  previousSha,
  changedPaths,
  changedPathsDigest,
  staged,
  installed,
  noOp,
  rolledBack,
  rollbackHealthy,
  recovered,
  failureCode,
  startedAt,
}) {
  return {
    schemaVersion: EQB_HOST_CONFIGURATION_RECEIPT_SCHEMA_VERSION,
    controllerVersion: EQB_DEPLOY_CONTROLLER_VERSION,
    state: 'reported',
    conclusion: failureCode ? 'failure' : 'success',
    targetSha,
    previousHostConfigurationSha: previousSha,
    changedHostConfigurationPaths: changedPaths,
    changedHostConfigurationPathsDigest: changedPathsDigest,
    staged,
    installed,
    noOp,
    rolledBack,
    rollbackHealthy,
    recovered,
    failureCode,
    startedAt,
    finishedAt: new Date().toISOString(),
  }
}

function installHostConfigurationFiles(config, sourceDirectory) {
  atomicInstall(
    path.join(sourceDirectory, 'deploy/eqb-release.service'),
    config.systemdUnitPath,
    0o644,
    config,
  )
  atomicInstall(
    path.join(sourceDirectory, 'deploy/Caddyfile.release'),
    config.caddyConfigPath,
    0o644,
    config,
  )
}

function hostRecoveryControllerPath(statePath) {
  return path.join(path.dirname(statePath), 'recovery-controller.mjs')
}

function assertHostRecoveryController(config, statePath) {
  const recoveryController = hostRecoveryControllerPath(statePath)
  const metadata = lstatSync(recoveryController)
  if (
    !metadata.isFile()
    || metadata.isSymbolicLink()
    || metadata.uid !== config.controllerUid
    || (metadata.mode & 0o7777) !== 0o600
    || metadata.nlink !== 1
  ) throw new Error('Host-configuration recovery controller is unsafe')
  return recoveryController
}

function clearHostConfigurationState(statePath) {
  rmSync(statePath)
  rmSync(hostRecoveryControllerPath(statePath), { force: true })
  syncDirectory(path.dirname(statePath))
}

async function recoverHostConfiguration(config, dependencies, statePath, expected) {
  const state = readPrivateMaintenanceState(config, statePath)
  assertHostRecoveryController(config, statePath)
  const stateRoot = path.dirname(statePath)
  const backupDirectory = path.resolve(state.backupDirectory || '')
  if (
    state?.schemaVersion !== 'eqb-host-configuration-state-v1'
    || state.targetSha !== expected.targetSha
    || state.changedPathsDigest !== expected.changedPathsDigest
    || !SHA.test(state.previousSha || '')
    || !Array.isArray(state.changedPaths)
    || state.changedPaths.length === 0
    || changedPathDigest(state.changedPaths) !== state.changedPathsDigest
    || typeof state.staged !== 'boolean'
    || typeof state.startedAt !== 'string'
    || path.dirname(backupDirectory) !== path.resolve(stateRoot)
    || !path.basename(backupDirectory).startsWith(`backup-${state.targetSha}-`)
  ) throw new Error('A different or invalid host-configuration transaction is pending')
  const backupState = lstatSync(backupDirectory)
  if (
    !backupState.isDirectory()
    || backupState.isSymbolicLink()
    || backupState.uid !== config.controllerUid
    || (backupState.mode & 0o7777) !== 0o700
  ) throw new Error('Host-configuration rollback evidence is unsafe')
  for (const relative of ['deploy/eqb-release.service', 'deploy/Caddyfile.release']) {
    const backupFile = lstatSync(path.join(backupDirectory, relative))
    if (
      !backupFile.isFile()
      || backupFile.isSymbolicLink()
      || backupFile.uid !== config.controllerUid
      || (backupFile.mode & 0o7777) !== 0o600
      || backupFile.nlink !== 1
    ) throw new Error('Host-configuration rollback file is unsafe')
  }
  let failureCode = 'INTERRUPTED_HOST_CONFIGURATION_UPDATE'
  let installed = false
  let rolledBack = false
  let rollbackHealthy = null
  let targetHealthy = false
  try {
    targetHealthy = readHostConfigurationMarker(config).marker.sha === state.targetSha
      && await healthCheck(config, dependencies)
  } catch {
    targetHealthy = false
  }
  if (targetHealthy) {
    failureCode = null
    installed = true
  } else {
    try {
      installHostConfigurationFiles(config, state.backupDirectory)
      switchHostConfiguration(config, state.previousSha)
      dependencies.runSystem('/usr/bin/systemctl', ['daemon-reload'], { stdio: 'ignore' })
      dependencies.runSystem('/usr/bin/caddy', ['reload', '--config', config.caddyConfigPath], {
        timeout: 30_000,
        stdio: 'ignore',
      })
      rolledBack = true
      rollbackHealthy = await healthCheck(config, dependencies)
    } catch {
      failureCode = 'HOST_CONFIGURATION_ROLLBACK_FAILED'
      rollbackHealthy = false
    }
  }
  const receipt = hostConfigurationReceipt({
    targetSha: state.targetSha,
    previousSha: state.previousSha,
    changedPaths: state.changedPaths,
    changedPathsDigest: state.changedPathsDigest,
    staged: state.staged,
    installed,
    noOp: false,
    rolledBack,
    rollbackHealthy,
    recovered: true,
    failureCode,
    startedAt: state.startedAt,
  })
  const receiptPath = writeMaintenanceReceipt(config, 'host-configuration', receipt)
  if (failureCode === null || rollbackHealthy === true) clearHostConfigurationState(statePath)
  return { receipt, receiptPath }
}

async function updateHostConfiguration(
  config,
  dependencies,
  targetSha,
  expectedChangedPathsDigest,
) {
  const startedAt = new Date().toISOString()
  const stateRoot = maintenanceStateRoot(config, 'host-configuration-update')
  ensureDirectory(stateRoot, 0o700)
  const statePath = path.join(stateRoot, 'active.json')
  const recoveryController = hostRecoveryControllerPath(statePath)
  if (!existsSync(statePath) && existsSync(recoveryController)) {
    assertHostRecoveryController(config, statePath)
    rmSync(recoveryController)
  }
  assertLayout(config, dependencies, { requireHostConfiguration: !existsSync(statePath) })
  if (existsSync(statePath)) {
    return recoverHostConfiguration(config, dependencies, statePath, {
      targetSha,
      changedPathsDigest: expectedChangedPathsDigest,
    })
  }
  const previous = readHostConfigurationMarker(config)
  if (previous.marker.sha === targetSha) {
    const receipt = hostConfigurationReceipt({
      targetSha,
      previousSha: targetSha,
      changedPaths: [],
      changedPathsDigest: expectedChangedPathsDigest,
      staged: false,
      installed: true,
      noOp: true,
      rolledBack: false,
      rollbackHealthy: null,
      recovered: false,
      failureCode: null,
      startedAt,
    })
    return {
      receipt,
      receiptPath: writeMaintenanceReceipt(config, 'host-configuration', receipt),
    }
  }

  let changedPaths = []
  let staged = false
  let installed = false
  let rolledBack = false
  let rollbackHealthy = null
  let failureCode = null
  let state = null
  let prepared = null
  try {
    if (fetchMain(config, dependencies) !== targetSha) {
      throw new Error('Production source main does not match target SHA')
    }
    const stableLauncherChanges = changedProtectedPaths(
      config, dependencies, previous.marker.sha, targetSha, STABLE_LAUNCHER_PATHS,
    )
    if (stableLauncherChanges.length > 0) {
      throw controllerFailure(
        'STABLE_LAUNCHER_UPDATE_REQUIRES_ROOT',
        'Stable launcher changes require the one-time root installer',
      )
    }
    changedPaths = changedProtectedPaths(
      config, dependencies, previous.marker.sha, targetSha, HOST_CONFIGURATION_PATHS,
    )
    if (changedPaths.length === 0) {
      throw controllerFailure('HOST_CONFIGURATION_DIFF_REQUIRED', 'No host configuration change requires installation')
    }
    if (changedPathDigest(changedPaths) !== expectedChangedPathsDigest) {
      throw controllerFailure('HOST_CONFIGURATION_DIFF_MISMATCH', 'Host configuration diff is not the reviewed diff')
    }
    prepared = prepareHostConfiguration(config, dependencies, targetSha)
    staged = prepared.staged
    if (fetchMain(config, dependencies) !== targetSha) {
      throw controllerFailure('MAIN_CHANGED', 'GitHub main changed while preparing host configuration')
    }
    const backupDirectory = mkdtempSync(path.join(stateRoot, `backup-${targetSha}-`))
    chmodSync(backupDirectory, 0o700)
    mkdirSync(path.join(backupDirectory, 'deploy'), { recursive: true })
    chmodSync(path.join(backupDirectory, 'deploy'), 0o700)
    copyFileSync(config.systemdUnitPath, path.join(backupDirectory, 'deploy/eqb-release.service'))
    copyFileSync(config.caddyConfigPath, path.join(backupDirectory, 'deploy/Caddyfile.release'))
    chmodSync(path.join(backupDirectory, 'deploy/eqb-release.service'), 0o600)
    chmodSync(path.join(backupDirectory, 'deploy/Caddyfile.release'), 0o600)
    for (const backupFile of ['deploy/eqb-release.service', 'deploy/Caddyfile.release']) {
      const descriptor = openSync(
        path.join(backupDirectory, backupFile),
        fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW,
      )
      try {
        fsyncSync(descriptor)
      } finally {
        closeSync(descriptor)
      }
    }
    syncDirectory(path.join(backupDirectory, 'deploy'))
    syncDirectory(backupDirectory)
    atomicInstall(
      path.join(previous.directory, 'deploy/eqb-deploy-controller.mjs'),
      recoveryController,
      0o600,
      config,
    )
    state = {
      schemaVersion: 'eqb-host-configuration-state-v1',
      targetSha,
      previousSha: previous.marker.sha,
      changedPaths,
      changedPathsDigest: expectedChangedPathsDigest,
      staged,
      backupDirectory,
      startedAt,
    }
    writeMaintenanceState(statePath, state)
    installHostConfigurationFiles(config, prepared.directory)
    switchHostConfiguration(config, targetSha)
    dependencies.runSystem('/usr/bin/systemctl', ['daemon-reload'], { stdio: 'ignore' })
    dependencies.runSystem('/usr/bin/caddy', ['reload', '--config', config.caddyConfigPath], {
      timeout: 30_000,
      stdio: 'ignore',
    })
    if (!await healthCheck(config, dependencies)) {
      throw controllerFailure('HOST_CONFIGURATION_HEALTH_FAILED', 'Host configuration failed health')
    }
    installed = true
  } catch (error) {
    failureCode = error.controllerFailureCode || 'HOST_CONFIGURATION_UPDATE_FAILED'
    if (state) {
      try {
        installHostConfigurationFiles(config, state.backupDirectory)
        switchHostConfiguration(config, state.previousSha)
        dependencies.runSystem('/usr/bin/systemctl', ['daemon-reload'], { stdio: 'ignore' })
        dependencies.runSystem('/usr/bin/caddy', ['reload', '--config', config.caddyConfigPath], {
          timeout: 30_000,
          stdio: 'ignore',
        })
        rolledBack = true
        rollbackHealthy = await healthCheck(config, dependencies)
      } catch {
        failureCode = 'HOST_CONFIGURATION_ROLLBACK_FAILED'
        rollbackHealthy = false
      }
    }
  }
  const receipt = hostConfigurationReceipt({
    targetSha,
    previousSha: previous.marker.sha,
    changedPaths,
    changedPathsDigest: expectedChangedPathsDigest,
    staged,
    installed,
    noOp: false,
    rolledBack,
    rollbackHealthy,
    recovered: false,
    failureCode,
    startedAt,
  })
  const receiptPath = writeMaintenanceReceipt(config, 'host-configuration', receipt)
  if (
    existsSync(statePath)
    && (failureCode === null || rollbackHealthy === true)
  ) clearHostConfigurationState(statePath)
  else if (!existsSync(statePath)) rmSync(recoveryController, { force: true })
  return { receipt, receiptPath }
}

function legacyProductionSha(config, dependencies) {
  return assertSha(String(dependencies.runSource(
    '/usr/bin/git',
    ['-C', config.source, 'rev-parse', 'HEAD'],
  )).trim(), 'production SHA')
}

function preflight(config, dependencies) {
  const layoutEntries = ['current', 'releases', 'shared', 'deployments']
    .map((relative) => pathEntryExists(path.join(config.root, relative)))
  const releaseLayout = layoutEntries.every(Boolean)
  if (!releaseLayout && layoutEntries.some(Boolean)) {
    throw new Error('Deployment release layout is partial')
  }
  if (releaseLayout) assertLayout(config, dependencies)
  const productionSha = releaseLayout
    ? currentReleaseSha(config)
    : legacyProductionSha(config, dependencies)
  return {
    schemaVersion: 'eqb-deployment-preflight-v2',
    controllerVersion: EQB_DEPLOY_CONTROLLER_VERSION,
    productionSha,
    previousSha: (() => {
      try {
        const activation = releaseLayout && latestActivation(config, productionSha)
        if (!activation || activation.schemaVersion === EQB_REVIEWED_PERSISTENCE_RECEIPT_SCHEMA_VERSION) return null
        readReleaseMarker(config, activation.previousSha)
        return activation.previousSha
      } catch { return null }
    })(),
    eqb: String(dependencies.runSystem(
      '/usr/bin/systemctl',
      ['is-active', config.service],
    )).trim(),
    caddy: String(dependencies.runSystem(
      '/usr/bin/systemctl',
      ['is-active', config.caddyService],
    )).trim(),
    layout: releaseLayout ? 'release' : 'legacy',
  }
}

export function parseControllerCommand(originalCommand) {
  if (originalCommand === 'preflight') return { command: 'preflight', sha: null }
  const classified = /^deploy ([a-f0-9]{40}) (code-only|migrate) ([a-f0-9]{64})$/u.exec(originalCommand || '')
  if (classified) return { command: classified[2] === 'migrate' ? 'deploy-reviewed-persistence' : 'deploy',
    sha: classified[1], digest: classified[3] }
  const deployMatch = /^deploy ([a-f0-9]{40})$/u.exec(originalCommand || '')
  if (deployMatch) return { command: 'deploy', sha: deployMatch[1], digest: null }
  const maintenanceMatch = /^(deploy-reviewed-persistence|update-host-config) ([a-f0-9]{40}) ([a-f0-9]{64})$/u
    .exec(originalCommand || '')
  if (maintenanceMatch) {
    return {
      command: maintenanceMatch[1],
      sha: maintenanceMatch[2],
      digest: maintenanceMatch[3],
    }
  }
  throw new Error('Deployment controller command is not allowed')
}

export async function runController({
  originalCommand,
  config = PRODUCTION_CONFIG,
  dependencies,
} = {}) {
  const parsed = parseControllerCommand(originalCommand)
  const runtimeDependencies = dependencies || productionDependencies(config)
  if (parsed.command === 'preflight') {
    return { output: preflight(config, runtimeDependencies), exitCode: 0 }
  }
  // Both legacy and gated wrappers open this selected module after acquiring
  // deploy.lock. This also fences delayed legacy systemd submissions; process
  // and job snapshots alone cannot prove that their IPC has drained.
  const admissionDirectory = path.join(config.root, 'deployments')
  const admissionState = lstatSync(admissionDirectory)
  if (!admissionState.isDirectory() || admissionState.isSymbolicLink()
    || admissionState.uid !== config.controllerUid || admissionState.gid !== config.controllerGid
    || (admissionState.mode & 0o022)) throw new Error('Unsafe barrier directory')
  let barrierAbsent = false
  try { lstatSync(path.join(admissionDirectory, 'root-dispatch-barrier.json')) }
  catch (error) { if (error.code !== 'ENOENT') throw error; barrierAbsent = true }
  if (!barrierAbsent) throw new Error('ROOT_DISPATCH_BARRIER_PRESENT')
  const result = parsed.command === 'deploy'
    ? await deploy(config, runtimeDependencies, parsed.sha, parsed.digest)
    : parsed.command === 'deploy-reviewed-persistence'
      ? await deployReviewedPersistence(config, runtimeDependencies, parsed.sha, parsed.digest)
      : await updateHostConfiguration(config, runtimeDependencies, parsed.sha, parsed.digest)
  return {
    output: { ...result.receipt, receiptPath: result.receiptPath },
    exitCode: result.receipt.conclusion === 'success' ? 0 : 1,
  }
}

export function parseControlledCommand(originalCommand) {
  if (originalCommand === 'preflight') return { command: 'preflight' }
  if (typeof originalCommand !== 'string') throw new Error('COMMAND_INVALID')
  const parts = originalCommand.split(' ')
  const [command, transactionId, sha, digest] = parts
  if (!UUID.test(transactionId || '')) throw new Error('TRANSACTION_INVALID')
  if (command === 'status' && parts.length === 2) return { command, transactionId }
  if (!SHA.test(sha || '')) throw new Error('TARGET_INVALID')
  if (command === 'deploy' && parts.length === 3) {
    return { command, transactionId, sha, digest: null }
  }
  if (['deploy-reviewed-persistence', 'update-host-config'].includes(command)
    && parts.length === 4 && DIGEST.test(digest || '')) {
    return { command, transactionId, sha, digest }
  }
  throw new Error('COMMAND_INVALID')
}

function controlledRoot(config) {
  const directory = path.join(config.root, 'deployments', 'controlled-ssh')
  const metadata = lstatSync(directory)
  if (!metadata.isDirectory() || metadata.isSymbolicLink()
    || metadata.uid !== config.controllerUid || metadata.gid !== config.controllerGid
    || (metadata.mode & 0o7777) !== 0o700) throw new Error('TRANSACTION_DIRECTORY_UNSAFE')
  return directory
}

export function legacyMaintenancePresent(config) {
  return [
    'root-dispatch-barrier.json',
    'reviewed-persistence/active.json',
    'host-configuration-update/active.json',
    'host-configuration-update/recovery-controller.mjs',
  ].some(relative => pathEntryExists(path.join(config.root, 'deployments', relative)))
}

// The fixed launcher owns deploy.lock for this entire call. It opens the selected
// module only after locking. In particular the entrypoint never accepts the old
// SHA-only mutation grammar, even when submitted by an old queued launcher.
export async function runControlledController({
  originalCommand, config = PRODUCTION_CONFIG, dependencies,
} = {}) {
  const parsed = parseControlledCommand(originalCommand)
  const runtime = dependencies || productionDependencies(config)
  if (parsed.command === 'preflight') {
    return { exitCode: 0, output: {
      ...preflight(config, runtime),
      protocol: CONTROLLED_SSH_PROTOCOL,
      hostConfigurationSha: readHostConfigurationMarker(config).marker.sha,
    } }
  }
  const directory = controlledRoot(config)
  const recordPath = path.join(directory, `${parsed.transactionId}.json`)
  const activePath = path.join(directory, 'active.json')
  if (parsed.command === 'status') {
    const output = readPrivateMaintenanceState(config,
      pathEntryExists(recordPath) ? recordPath : activePath)
    if (output.schemaVersion !== CONTROLLED_TRANSACTION_SCHEMA
      || output.transactionId !== parsed.transactionId) throw new Error('TRANSACTION_INVALID')
    if (pathEntryExists(activePath)) {
      const active = readPrivateMaintenanceState(config, activePath)
      if (active.transactionId === parsed.transactionId) {
        output.state = 'unknown'
        output.failureCode = 'OPERATION_UNKNOWN'
      }
    }
    return { output, exitCode: output.state === 'success' ? 0 : 70 }
  }
  // Validate the full root layout before admission writes or source activity.
  assertLayout(config, runtime)
  // No implicit recovery, even for identical input. Existing engine recovery
  // entrypoints remain internal and cannot be reached by replaying a request.
  if (pathEntryExists(recordPath)) throw new Error('TRANSACTION_CONSUMED')
  if (pathEntryExists(activePath) || legacyMaintenancePresent(config)) {
    throw new Error('MAINTENANCE_ACTIVE')
  }
  const installed = readHostConfigurationMarker(config)
  if (installed.marker.controlledSsh !== CONTROLLED_SSH_PROTOCOL) {
    throw new Error('CONTROLLED_ENTRY_NOT_INSTALLED')
  }
  // A later app-only target need not exist in the host clone yet. Fetch through
  // the existing source boundary before comparing its installed-control blobs.
  if (fetchMain(config, runtime) !== parsed.sha) throw new Error('MAIN_CHANGED')
  if (parsed.command !== 'update-host-config'
    && !hostConfigurationMatchesTarget(config, runtime, parsed.sha)) {
    throw new Error('HOST_CONFIGURATION_MISMATCH')
  }
  const output = {
    schemaVersion: CONTROLLED_TRANSACTION_SCHEMA,
    transactionId: parsed.transactionId,
    command: parsed.command,
    targetSha: parsed.sha,
    changedPathsDigest: parsed.digest,
    previousSha: currentReleaseSha(config),
    state: 'unknown',
    retryAllowed: false,
    failureCode: 'OPERATION_UNKNOWN',
    receipt: null,
  }
  // Write admission first: a crash between these writes blocks other IDs too.
  writeMaintenanceState(activePath, output)
  writeMaintenanceState(recordPath, output)
  try {
    const result = parsed.command === 'deploy'
      ? await deploy(config, runtime, parsed.sha)
      : parsed.command === 'deploy-reviewed-persistence'
        ? await deployReviewedPersistence(config, runtime, parsed.sha, parsed.digest)
        : await updateHostConfiguration(config, runtime, parsed.sha, parsed.digest)
    output.receipt = { ...result.receipt, receiptPath: result.receiptPath }
    if (result.receipt.conclusion === 'success' && !legacyMaintenancePresent(config)) {
      output.state = 'success'
    } else if (!legacyMaintenancePresent(config)
      && result.receipt.rollbackHealthy !== false
      && currentReleaseSha(config) === output.previousSha
      && readHostConfigurationMarker(config).marker.sha === installed.marker.sha
      && await healthCheck(config, runtime)) {
      output.state = 'failure'
    }
    output.failureCode = output.state === 'success' ? null : 'OPERATION_FAILED'
  } catch {
    output.failureCode = 'OPERATION_UNKNOWN'
  }
  writeMaintenanceState(recordPath, output)
  if (output.state !== 'unknown') {
    rmSync(activePath)
    syncDirectory(directory)
  }
  return { output, exitCode: output.state === 'success' ? 0 : 70 }
}

// Root-console only. The shipped shell entry owns the existing lock throughout;
// neither this operation nor caller-selected files are exposed by forced SSH.
export async function installControlledEntry({ plan, planDigest, payloadDirectory,
  config = PRODUCTION_CONFIG, dependencies } = {}) {
  const runtime = dependencies || productionDependencies(config)
  const check = (condition) => { if (!condition) throw new Error('ENTRY_MIGRATION_PRECONDITION') }
  const trustedAncestors = file => {
    const relative = path.relative(config.root, path.resolve(file))
    check(file === path.resolve(file) && relative && !relative.startsWith('..') && !path.isAbsolute(relative))
    for (let parent = path.dirname(file); ; parent = path.dirname(parent)) {
      const metadata = lstatSync(parent)
      check(metadata.isDirectory() && !metadata.isSymbolicLink() && metadata.uid === config.controllerUid
        && metadata.gid === config.controllerGid && !(metadata.mode & 0o022))
      if (parent === config.root) break
    }
  }
  const keys = ['schemaVersion', 'transactionId', 'targetSha', 'productionSha', 'hostConfigurationSha',
    'transportUser', 'priorTransactionId', 'priorTerminalFile', 'priorTerminalDigest', 'priorFiles']
  check(plan && Object.keys(plan).sort().join('\n') === keys.sort().join('\n')
    && plan.schemaVersion === 'eqb-controlled-entry-plan-v1'
    && typeof plan.transactionId === 'string' && UUID.test(plan.transactionId)
    && typeof plan.priorTransactionId === 'string' && UUID.test(plan.priorTransactionId)
    && plan.transactionId !== plan.priorTransactionId
    && ['targetSha', 'productionSha', 'hostConfigurationSha'].every(k => typeof plan[k] === 'string' && SHA.test(plan[k]))
    && plan.targetSha !== plan.hostConfigurationSha
    && typeof plan.transportUser === 'string' && /^[a-z_][a-z0-9_-]*$/u.test(plan.transportUser)
    && plan.transportUser !== 'root' && runtime.uid(plan.transportUser) > 0
    && typeof planDigest === 'string' && DIGEST.test(planDigest)
    && typeof plan.priorTerminalFile === 'string' && path.isAbsolute(plan.priorTerminalFile)
    && typeof plan.priorTerminalDigest === 'string' && DIGEST.test(plan.priorTerminalDigest))
  const readPrivate = file => {
    trustedAncestors(file)
    const metadata = lstatSync(file)
    check(metadata.isFile() && !metadata.isSymbolicLink() && metadata.nlink === 1
      && metadata.uid === config.controllerUid && metadata.gid === config.controllerGid
      && (metadata.mode & 0o7777) === 0o600 && metadata.size <= 2 * 1024 * 1024)
    return readFileSync(file)
  }
  const terminalBytes = readPrivate(plan.priorTerminalFile)
  check(sha256(terminalBytes) === plan.priorTerminalDigest)
  const terminal = JSON.parse(terminalBytes)
  check(terminal.invocationStatus === 'FAILED' && terminal.taskStatus === 'FAILED'
    && terminal.exitCode === 70 && typeof terminal.commandId === 'string'
    && /^cmd-[a-z0-9]{8,64}$/u.test(terminal.commandId)
    && typeof terminal.invocationId === 'string' && /^inv-[a-z0-9]{8,64}$/u.test(terminal.invocationId)
    && typeof terminal.invocationTaskId === 'string' && /^invt-[a-z0-9]{8,64}$/u.test(terminal.invocationTaskId))
  const base = path.join(config.root, 'deployments')
  const directory = path.join(base, 'controlled-ssh')
  check(!pathEntryExists(directory) && !legacyMaintenancePresent(config))
  const priorNames = ['payload.json', 'readiness.json', 'eqb-barrier-bootstrap.mjs', 'eqb-deploy-barrier.mjs']
  check(plan.priorFiles && Object.keys(plan.priorFiles).sort().join('\n') === priorNames.sort().join('\n'))
  const retained = {}
  for (const name of priorNames) {
    check(typeof plan.priorFiles[name] === 'string' && DIGEST.test(plan.priorFiles[name]))
    retained[name] = readPrivate(path.join(base, `barrier-dispatch-${plan.priorTransactionId}`, name))
    check(sha256(retained[name]) === plan.priorFiles[name])
  }
  const oldPayload = JSON.parse(retained['payload.json'])
  const oldReadiness = JSON.parse(retained['readiness.json'])
  check(typeof oldPayload.targetSha === 'string' && SHA.test(oldPayload.targetSha)
    && oldPayload.targetSha !== plan.targetSha
    && oldReadiness.previousSha === plan.hostConfigurationSha && oldReadiness.productionSha === plan.productionSha)
  for (const relative of [`barrier-install-${plan.priorTransactionId}`,
    `root-dispatch-${plan.priorTransactionId}.json`, `host-configuration/versions/${oldPayload.targetSha}`,
    `host-configuration/versions/${plan.targetSha}`]) check(!pathEntryExists(path.join(base, relative)))
  check(!pathEntryExists(path.join(path.dirname(config.rootWrapperPath), 'eqb-deploy-barrier-v1.mjs')))
  const unitText = String(runtime.runSystem('/usr/bin/systemctl', ['show',
    `eqb-barrier-install-${plan.priorTransactionId}.service`, '--no-pager',
    '--property=LoadState,ActiveState,SubState,MainPID,ControlPID,Job']))
  const lines = unitText.trim().split('\n')
  const unit = Object.fromEntries(lines.map(line => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]))
  check(lines.length === 6 && Object.keys(unit).sort().join(',') === 'ActiveState,ControlPID,Job,LoadState,MainPID,SubState'
    && ['loaded', 'not-found'].includes(unit.LoadState) && unit.MainPID === '0' && unit.ControlPID === '0'
    && ['', '0'].includes(unit.Job)
    && ((unit.ActiveState === 'inactive' && unit.SubState === 'dead')
      || (unit.LoadState === 'loaded' && unit.ActiveState === 'failed' && unit.SubState === 'failed')))
  const jobs = String(runtime.runSystem('/usr/bin/systemctl', ['list-jobs', '--no-legend', '--no-pager']))
  check(!jobs.split('\n').some(line => /\beqb(?:-|\.)/u.test(line)))
  const units = String(runtime.runSystem('/usr/bin/systemctl', ['list-units', '--all', '--plain', '--no-legend', '--no-pager', 'eqb-*']))
  check(!units.trim().split('\n').filter(Boolean).some(line => {
    const fields = line.trim().split(/\s+/u)
    return fields.length < 4 || !['inactive', 'failed'].includes(fields[2])
  }))
  assertLayout(config, runtime)
  const previous = readHostConfigurationMarker(config)
  check(previous.marker.sha === plan.hostConfigurationSha && currentReleaseSha(config) === plan.productionSha
    && previous.marker.controlledSsh === undefined && await healthCheck(config, runtime))
  check(fetchMain(config, runtime) === plan.targetSha)
  const bytes = {}
  for (const relative of [...HOST_CONFIGURATION_PATHS, ...STABLE_LAUNCHER_PATHS]) {
    const file = path.join(payloadDirectory, path.basename(relative))
    trustedAncestors(file)
    const metadata = lstatSync(file)
    check(metadata.isFile() && !metadata.isSymbolicLink() && metadata.nlink === 1
      && metadata.uid === config.controllerUid && metadata.gid === config.controllerGid && !(metadata.mode & 0o022))
    bytes[relative] = readFileSync(file)
    const gitBytes = runtime.runSystem('/usr/bin/git', ['-c', `safe.directory=${config.source}`, '-C', config.source,
      'show', `${plan.targetSha}:${relative}`], { encoding: null })
    check(sha256(bytes[relative]) === sha256(gitBytes))
  }
  // Initial cutover changes only the entry/module. Service/Caddy/app/data and
  // SSH identity/sudo/authorized_keys remain frozen, not implicitly upgraded.
  for (const name of ['deploy/Caddyfile.release', 'deploy/eqb-release.service']) {
    check(sha256(bytes[name]) === previous.marker.files[name])
  }
  check(sha256(bytes['deploy/eqb-deploy-controller.mjs']) !== previous.marker.files['deploy/eqb-deploy-controller.mjs'])
  const proof = (controlled) => {
    const text = runtime.runSystem('/usr/sbin/runuser', ['-u', plan.transportUser, '--',
      '/usr/bin/env', '-i', 'SSH_ORIGINAL_COMMAND=preflight', 'PATH=/usr/local/bin:/usr/bin:/bin', config.transportWrapperPath])
    const report = JSON.parse(text)
    check(report.schemaVersion === 'eqb-deployment-preflight-v2' && report.productionSha === plan.productionSha
      && report.eqb === 'active' && report.caddy === 'active' && report.layout === 'release'
      && (controlled ? report.protocol === CONTROLLED_SSH_PROTOCOL && report.hostConfigurationSha === plan.targetSha
        : report.protocol === undefined))
  }
  ensureDirectory(directory, 0o700)
  const active = path.join(directory, 'active.json')
  const record = path.join(directory, `${plan.transactionId}.json`)
  const output = { schemaVersion: CONTROLLED_TRANSACTION_SCHEMA, transactionId: plan.transactionId,
    command: 'install-entry', targetSha: plan.targetSha, changedPathsDigest: planDigest,
    previousSha: plan.productionSha, state: 'unknown', retryAllowed: false, failureCode: 'OPERATION_UNKNOWN',
    receipt: { schemaVersion: 'eqb-controlled-entry-receipt-v1', conclusion: 'failure', historical: 'unknown',
      priorTransactionId: plan.priorTransactionId, priorTerminalDigest: plan.priorTerminalDigest,
      previousHostConfigurationSha: previous.marker.sha, rollbackHealthy: null } }
  writeMaintenanceState(active, output)
  writeMaintenanceState(record, output)
  const backup = path.join(directory, 'backup')
  const version = path.join(hostConfigurationRoot(config), 'versions', plan.targetSha)
  let changed = false
  try {
    ensureDirectory(backup, 0o700)
    privateWrite(path.join(backup, 'controller'), readFileSync(config.rootWrapperPath))
    privateWrite(path.join(backup, 'transport'), readFileSync(config.transportWrapperPath))
    ensureDirectory(path.join(version, 'deploy'), 0o700)
    for (const relative of HOST_CONFIGURATION_PATHS) privateWrite(path.join(version, relative), bytes[relative])
    privateWrite(path.join(version, '.eqb-host-configuration.json'), JSON.stringify({
      schemaVersion: 'eqb-host-configuration-v1', sha: plan.targetSha,
      files: Object.fromEntries(HOST_CONFIGURATION_PATHS.map(name => [name, sha256(bytes[name])])),
      stableLaunchers: Object.fromEntries(STABLE_LAUNCHER_PATHS.map(name => [name, sha256(bytes[name])])),
      controlledSsh: CONTROLLED_SSH_PROTOCOL, preparedAt: new Date().toISOString(),
    }))
    runtime.seal(version)
    check(fetchMain(config, runtime) === plan.targetSha)
    changed = true
    atomicInstall(path.join(payloadDirectory, 'eqb-deploy-controller'), config.rootWrapperPath, 0o755, config)
    atomicInstall(path.join(payloadDirectory, 'eqb-deploy-transport'), config.transportWrapperPath, 0o755, config)
    switchHostConfiguration(config, plan.targetSha)
    check(hostConfigurationMatchesTarget(config, runtime, plan.targetSha) && await healthCheck(config, runtime))
    proof(true)
    output.state = 'success'
    output.failureCode = null
    output.receipt.conclusion = 'success'
  } catch {
    if (changed) {
      try {
        atomicInstall(path.join(backup, 'controller'), config.rootWrapperPath, 0o755, config)
        atomicInstall(path.join(backup, 'transport'), config.transportWrapperPath, 0o755, config)
        switchHostConfiguration(config, previous.marker.sha)
        check(currentReleaseSha(config) === plan.productionSha && readHostConfigurationMarker(config).marker.sha === previous.marker.sha
          && await healthCheck(config, runtime))
        // The old launcher takes the same lock, so prove its module locally;
        // outside SSH verification is independent and cannot authorize replay.
        const restored = JSON.parse(runtime.runSystem('/usr/bin/env', ['-i', 'SSH_ORIGINAL_COMMAND=preflight',
          'PATH=/usr/local/bin:/usr/bin:/bin', '/usr/bin/node', '--no-addons',
          path.join(previous.directory, 'deploy/eqb-deploy-controller.mjs')]))
        check(restored.productionSha === plan.productionSha && restored.eqb === 'active' && restored.caddy === 'active')
        output.receipt.rollbackHealthy = true
        output.state = 'failure'
        output.failureCode = 'OPERATION_FAILED'
      } catch { output.receipt.rollbackHealthy = false }
    }
  }
  writeMaintenanceState(record, output)
  if (output.state !== 'unknown') { rmSync(active); syncDirectory(directory) }
  return { output, exitCode: output.state === 'success' ? 0 : 70 }
}

function assertInstalledController() {
  if (typeof process.getuid !== 'function' || process.getuid() !== 0 || process.getgid() !== 0) {
    throw new Error('Deployment controller must run as root')
  }
  const installedPath = fileURLToPath(import.meta.url)
  const installed = statSync(installedPath)
  if (installed.uid !== 0 || (installed.mode & 0o022) !== 0) {
    throw new Error('Deployment controller must be root-owned and not group/world writable')
  }
}

const isEntrypoint = process.argv[1]
  && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))

if (isEntrypoint) {
  try {
    assertInstalledController()
    let result
    if (process.argv[2] === '--install-controlled' && process.argv.length === 5) {
      const lock = lstatSync(path.join(PRODUCTION_CONFIG.root, 'deployments/deploy.lock'))
      const held = fstatSync(9)
      if (!lock.isFile() || lock.isSymbolicLink() || lock.uid !== 0 || lock.gid !== 0
        || (lock.mode & 0o7777) !== 0o600 || lock.nlink !== 1 || held.dev !== lock.dev || held.ino !== lock.ino) {
        throw new Error('LOCK_INVALID')
      }
      const bytes = readFileSync(process.argv[3])
      readPrivateMaintenanceState(PRODUCTION_CONFIG, process.argv[3])
      if (sha256(bytes) !== process.argv[4]) throw new Error('PLAN_DIGEST_INVALID')
      result = await installControlledEntry({ plan: JSON.parse(bytes), planDigest: process.argv[4],
        payloadDirectory: path.dirname(fileURLToPath(import.meta.url)) })
    } else {
      const originalCommand = process.env.SSH_ORIGINAL_COMMAND
      if (originalCommand !== 'preflight') {
        if (!/^deploy [a-f0-9]{40}(?: (?:code-only|migrate) [a-f0-9]{64})?$/u.test(originalCommand || '')) {
          throw new Error('COMMAND_INVALID')
        }
        // Retained incident evidence is not a resumable deployment. Its admission
        // may only be retired by the separately reviewed incident closeout.
        if (legacyMaintenancePresent(PRODUCTION_CONFIG)
          || pathEntryExists(path.join(PRODUCTION_CONFIG.root, 'deployments/controlled-ssh/active.json'))) {
          throw new Error('UNRESOLVED_MAINTENANCE_PRESENT')
        }
      }
      result = await runController({ originalCommand })
    }
    process.stdout.write(formatControllerOutput(result.output))
    process.exitCode = result.exitCode
  } catch {
    process.stderr.write('EQB deployment controller failed closed; outcome unknown, do not retry\n')
    process.exitCode = 1
  }
}
