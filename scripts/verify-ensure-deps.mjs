#!/usr/bin/env node
// ensure-deps staleness rules (缺口 #7, 2026-12-10): a tree is stale until an install writes its
// stamp; any change to its package.json, lock file or the Node ABI makes it stale again; a tree
// without inputs is never installed; and local Review records the installed stamps it started on.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import {
  DEPENDENCY_TREES, PNPM_VERSION, dependencyStatus, expectedStamp, installedStamps, stampPath, writeStamp,
} from './lib/dependencyStamp.mjs'

const root = mkdtempSync(path.join(tmpdir(), 'eqb-ensure-deps-'))
const write = (file, text) => {
  mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
  writeFileSync(path.join(root, file), text)
}
const reasons = (options) => Object.fromEntries(dependencyStatus(root, options).map((entry) => [entry.tree.name, entry.reason]))
let passed = 0
const check = (name, fn) => {
  fn()
  passed += 1
  console.log(`PASS ${name}`)
}

try {
  check('app installs with the pnpm version CI and the cloud setup scripts pin', () => {
    const app = DEPENDENCY_TREES.find((tree) => tree.name === 'app')
    assert.deepEqual(app.install[1].slice(0, 1), [`pnpm@${PNPM_VERSION}`])
    for (const file of ['.github/workflows/verify.yml', '.agents/setup', '.agents/cloud-import-setup.sh']) {
      const text = readFileSync(path.resolve(import.meta.dirname, '..', file), 'utf8')
      const pins = [...text.matchAll(/corepack prepare pnpm@(\S+) --activate/gu)].map((match) => match[1])
      assert.ok(pins.length > 0, file)
      assert.deepEqual([...new Set(pins)], [PNPM_VERSION], file)
    }
  })

  check('no inputs: nothing to install', () => {
    assert.deepEqual(reasons(), { server: 'no-inputs', app: 'no-inputs' })
    assert.equal(dependencyStatus(root).some((entry) => entry.stale), false)
  })

  write('server/package.json', '{"name":"s"}\n')
  write('server/package-lock.json', '{"lockfileVersion":3}\n')
  write('app/package.json', '{"name":"a"}\n')
  write('app/pnpm-lock.yaml', "lockfileVersion: '9.0'\n")

  check('inputs without node_modules: not installed', () => {
    assert.deepEqual(reasons(), { server: 'not-installed', app: 'not-installed' })
  })

  mkdirSync(path.join(root, 'server/node_modules'))
  mkdirSync(path.join(root, 'app/node_modules'))
  check('node_modules from an older snapshot without a stamp: stale', () => {
    assert.deepEqual(reasons(), { server: 'no-stamp', app: 'no-stamp' })
  })

  for (const entry of dependencyStatus(root)) writeStamp(root, entry.tree, entry.expected)
  check('after install the stamp matches', () => {
    assert.deepEqual(reasons(), { server: 'current', app: 'current' })
    assert.match(readFileSync(stampPath(root, DEPENDENCY_TREES[0]), 'utf8'), /^[0-9a-f]{64}\n$/u)
  })

  check('a package that is not there makes the install incomplete, although its stamp matches', () => {
    const before = readFileSync(path.join(root, 'server/package.json'), 'utf8')
    write('server/package.json', '{"name":"s","dependencies":{"ajv":"8"}}\n')
    const [server] = dependencyStatus(root)
    writeStamp(root, server.tree, server.expected)
    assert.equal(reasons().server, 'incomplete')
    write('server/node_modules/ajv/package.json', '{}\n')
    assert.equal(reasons().server, 'current')
    write('server/package.json', before)
    writeStamp(root, server.tree, expectedStamp(root, server.tree))
  })
  check('a lock file change makes only that tree stale', () => {
    write('server/package-lock.json', '{"lockfileVersion":3,"packages":{}}\n')
    assert.deepEqual(reasons(), { server: 'changed', app: 'current' })
  })

  check('a package.json change makes it stale', () => {
    write('app/package.json', '{"name":"a","version":"2"}\n')
    assert.equal(reasons().app, 'changed')
  })

  check('a different Node ABI makes both stale', () => {
    for (const entry of dependencyStatus(root)) writeStamp(root, entry.tree, entry.expected)
    assert.deepEqual(reasons(), { server: 'current', app: 'current' })
    assert.deepEqual(reasons({ abi: 'other' }), { server: 'changed', app: 'changed' })
  })

  check('the stamp is inside node_modules, which git ignores and npm ci deletes', () => {
    for (const tree of DEPENDENCY_TREES) {
      assert.equal(path.dirname(path.relative(root, stampPath(root, tree))), `${tree.dir}/node_modules`)
    }
  })

  check('installedStamps names each tree, "-" when missing', () => {
    const server = DEPENDENCY_TREES.find((tree) => tree.name === 'server')
    assert.equal(installedStamps(root), `server:${expectedStamp(root, server)} app:${dependencyStatus(root)[1].installed}`)
    rmSync(stampPath(root, server))
    assert.match(installedStamps(root), /^server:- app:[0-9a-f]{64}$/u)
  })

  check('local Review restarts a Review started on other modules and records the stamp', () => {
    const source = readFileSync(path.join(import.meta.dirname, 'import-pipeline/local-review.mjs'), 'utf8')
    assert.match(source, /ensure-deps\.mjs'\), '--no-restart'/u)
    assert.match(source, /previous && previous\.depsStamp !== depsStamp/u)
    assert.match(source, /apiPid, appPid, depsStamp/u)
  })

  check('a linked node_modules is replaced here; the checkout it points at keeps its dependencies', () => {
    const tree = path.join(root, 'linked')
    for (const file of ['ensure-deps.mjs', 'lib/dependencyStamp.mjs']) {
      cpSync(path.join(import.meta.dirname, file), path.join(tree, 'scripts', file), { recursive: true })
    }
    // One dependency from the same directory: npm needs no network for it.
    const own = { name: 's', version: '1.0.0', dependencies: { d: 'file:d' } }
    write('linked/server/package.json', JSON.stringify(own))
    write('linked/server/d/package.json', '{"name":"d","version":"1.0.0"}')
    write('linked/server/package-lock.json', JSON.stringify({ ...own, lockfileVersion: 3,
      packages: { '': own, d: { version: '1.0.0' }, 'node_modules/d': { resolved: 'd', link: true } } }))
    write('other/server/node_modules/kept/index.js', 'kept\n')
    symlinkSync(path.join(root, 'other/server/node_modules'), path.join(tree, 'server/node_modules'), 'dir')
    const result = spawnSync(process.execPath, [path.join(tree, 'scripts/ensure-deps.mjs'), '--no-restart'], { cwd: tree, encoding: 'utf8' })
    assert.equal(result.status, 0, result.stderr)
    assert.equal(existsSync(path.join(root, 'other/server/node_modules/kept/index.js')), true)
    assert.equal(lstatSync(path.join(tree, 'server/node_modules')).isSymbolicLink(), false)
    assert.match(result.stderr, /link to another checkout/u)
  })
} finally {
  rmSync(root, { recursive: true, force: true })
}
console.log(`\n${passed} passed, 0 failed`)
