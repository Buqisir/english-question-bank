// Which installed dependency trees are older than the lock files they came from.
// Each install writes <dir>/node_modules/.eqb-deps.sha256: a hash of the files that decide
// what gets installed plus the Node ABI. The stamp lives inside node_modules, so a fresh
// `npm ci` (which deletes node_modules) also deletes it, and git ignores it.
// Owner 2026-12-10: a cloud environment snapshot kept server/node_modules from an older
// lock file, and local Review answered 500 until someone ran npm ci and restarted it.
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

export const STAMP_NAME = '.eqb-deps.sha256'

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
    install: Object.freeze(['pnpm', ['-C', 'app', 'install', '--frozen-lockfile']]),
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

export function dependencyStatus(root, options = {}) {
  return DEPENDENCY_TREES.map((tree) => {
    const expected = expectedStamp(root, tree, options)
    const installed = installedStamp(root, tree)
    const reason = expected === null ? 'no-inputs'
      : !existsSync(path.join(root, tree.dir, 'node_modules')) ? 'not-installed'
        : installed === null ? 'no-stamp'
          : installed !== expected ? 'changed'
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
