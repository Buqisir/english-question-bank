// Which installed dependency trees are older than the lock files they came from.
// Each install writes <dir>/node_modules/.eqb-deps.sha256: a hash of the files that decide
// what gets installed plus the Node ABI. The stamp lives inside node_modules, so a fresh
// `npm ci` (which deletes node_modules) also deletes it, and git ignores it.
// Owner 2026-12-10: a cloud environment snapshot kept server/node_modules from an older
// lock file, and local Review answered 500 until someone ran npm ci and restarted it.
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'

export const STAMP_NAME = '.eqb-deps.sha256'

// Same pnpm as CI (verify.yml). A bare `pnpm` from corepack means "latest": pnpm 12 ignores
// package.json's pnpm.overrides and refuses our lock file (2026-12-22).
export const PNPM_VERSION = '10.34.9'
const appInstall = Object.freeze(['-C', 'app', 'install', '--frozen-lockfile'])

export const DEPENDENCY_TREES = Object.freeze([
  Object.freeze({
    name: 'server',
    dir: 'server',
    inputs: Object.freeze(['server/package.json', 'server/package-lock.json']),
    install: Object.freeze(['npm', ['ci', '--prefix', 'server', '--no-audit', '--no-fund']]),
  }),
  Object.freeze({
    name: 'app',
    dir: 'app',
    inputs: Object.freeze(['app/package.json', 'app/pnpm-lock.yaml']),
    install: Object.freeze(['corepack', [`pnpm@${PNPM_VERSION}`, ...appInstall]]),
    // A Node without corepack (Homebrew): whatever pnpm is installed.
    fallback: Object.freeze(['pnpm', appInstall]),
  }),
])

export function stampPath(root, tree) {
  return path.join(root, tree.dir, 'node_modules', STAMP_NAME)
}

// Hash of the inputs; null when an input is missing (nothing to install from).
export function expectedStamp(root, tree, { abi = process.versions.modules } = {}) {
  const hash = createHash('sha256')
  for (const input of tree.inputs) {
    const file = path.join(root, input)
    if (!existsSync(file)) return null
    hash.update(`${input}\0`).update(readFileSync(file)).update('\0')
  }
  hash.update(`node-abi ${abi}\n`)
  return hash.digest('hex')
}

export function installedStamp(root, tree) {
  const file = stampPath(root, tree)
  return existsSync(file) ? readFileSync(file, 'utf8').trim() : null
}

// Packages package.json names that are not there, although an install left its stamp: an install cut
// short, or a directory somebody removed.
function missingPackages(root, tree) {
  const { dependencies = {}, devDependencies = {} } = JSON.parse(readFileSync(path.join(root, tree.dir, 'package.json'), 'utf8'))
  return Object.keys({ ...dependencies, ...devDependencies })
    .filter((name) => !existsSync(path.join(root, tree.dir, 'node_modules', name, 'package.json')))
}

export function dependencyStatus(root, options = {}) {
  return DEPENDENCY_TREES.map((tree) => {
    const expected = expectedStamp(root, tree, options)
    const installed = installedStamp(root, tree)
    const reason = expected === null ? 'no-inputs'
      : !existsSync(path.join(root, tree.dir, 'node_modules')) ? 'not-installed'
        : installed === null ? 'no-stamp'
          : installed !== expected ? 'changed'
            : missingPackages(root, tree).length > 0 ? 'incomplete'
              : 'current'
    return { tree, expected, installed, reason, stale: reason !== 'current' && reason !== 'no-inputs' }
  })
}

export function writeStamp(root, tree, expected) {
  writeFileSync(stampPath(root, tree), `${expected}\n`)
}

// One value for "the dependencies a process was started with", recorded by local Review.
export function installedStamps(root) {
  return DEPENDENCY_TREES.map((tree) => `${tree.name}:${installedStamp(root, tree) ?? '-'}`).join(' ')
}

// .agents/setup installs Node 24 under ~/.local/node-24 and builds node_modules with it, while
// some cloud shells still put Node 22 first on PATH. The stamp includes the Node ABI, so running
// under another Node would reinstall back and forth (review 2026-12-10): re-run under Node 24.
export function preferredNodeBin(home = homedir()) {
  const bin = path.join(home, '.local/node-24/bin')
  return existsSync(path.join(bin, 'node')) ? bin : null
}

// Re-executes the current script under the preferred Node, with its bin first on PATH (npm, pnpm,
// corepack). Returns only when already running under it or when there is none.
export function reexecUnderPreferredNode(script, args) {
  const bin = preferredNodeBin()
  if (!bin || realpathSync(process.execPath) === realpathSync(path.join(bin, 'node'))) {
    if (bin && !(process.env.PATH || '').split(path.delimiter).includes(bin)) {
      process.env.PATH = `${bin}${path.delimiter}${process.env.PATH || ''}`
    }
    return
  }
  const result = spawnSync(path.join(bin, 'node'), [script, ...args], {
    stdio: 'inherit',
    env: { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH || ''}` },
  })
  process.exit(result.status ?? 1)
}
