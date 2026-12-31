#!/usr/bin/env node
import './lib/reviewTestLockRoot.mjs'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs, { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { performance } from 'node:perf_hooks'
import { setTimeout as yieldFor } from 'node:timers/promises'
import { makeReviewRelease } from '../test-fixtures/review-compatibility/release.mjs'

const directory = mkdtempSync(path.join(realpathSync(tmpdir()), 'eqb-review-build-'))
let failures = 0
async function check(label, callback) {
  try { await callback(); console.log(`PASS ${label}`) }
  catch (error) { failures++; console.log(`FAIL ${label}: ${error.message}`) }
}
try {
  const release = makeReviewRelease(path.join(directory, 'release'))
  const { computeReviewBuildIdentity, computeReviewBuildIdentityAsync, reviewBuildIdentityProvider } = await import(
    pathToFileURL(path.join(release, 'server/import-review/reviewBuildIdentity.mjs')).href)
  const baseline = computeReviewBuildIdentity()
  await check('bounded identity worker returns the same identity and descriptor measurements', async () => {
    const start = performance.now()
    const threaded = await computeReviewBuildIdentityAsync()
    assert.equal(threaded.targetBuildId, baseline.targetBuildId)
    assert.equal(threaded.metrics.fileCount, baseline.files.length)
    assert.equal(threaded.metrics.inputBytes, baseline.files.reduce((sum, file) => sum + file.byteLength, 0))
    console.log(JSON.stringify({ check: 'review-build-identity', ...baseline.metrics,
      asyncComputeMs: threaded.metrics.computeMs, asyncWallMs: performance.now() - start }))
  })
  const parser = path.join(release, 'scripts/import-pipeline/lib.mjs')
  const original = readFileSync(parser, 'utf8')
  for (const file of [
    'server/paper-import-ai/grammar-fill-facets-v2.json',
    'server/paper-import-ai/grammar-fill-similarity-v1.json',
    'server/paper-import/publisher.mjs',
    'server/answer-renderer.mjs',
    'server/import-review/singlePaperPromotion.mjs',
  ]) {
    await check(`changing only ${file} changes the fingerprint`, () => {
      const absolute = path.join(release, file)
      const bytes = readFileSync(absolute)
      try {
        writeFileSync(absolute, Buffer.concat([bytes, Buffer.from('\n')]))
        assert.notDeepEqual(readFileSync(absolute), bytes)
        assert.notEqual(computeReviewBuildIdentity().targetBuildId, baseline.targetBuildId)
      } finally { writeFileSync(absolute, bytes) }
    })
  }
  await check('real execution graph includes the DOCX parsing pipeline', () => {
    assert(baseline.files.some(file => file.repoRelativePosixPath === 'scripts/import-pipeline/lib.mjs'))
    assert(baseline.files.some(file => file.repoRelativePosixPath === 'scripts/import-pipeline/lib-docx-pair.mjs'))
  })
  await check('changing only pipeline lib.mjs changes the actual release fingerprint', () => {
    try {
      writeFileSync(parser, `${original}\n// fingerprint counterexample\n`)
      assert.notEqual(readFileSync(parser, 'utf8'), original)
      assert.notEqual(computeReviewBuildIdentity().targetBuildId, baseline.targetBuildId)
    } finally { writeFileSync(parser, original) }
  })
  await check('changing only a frontend file leaves the fingerprint unchanged', () => {
    const frontend = path.join(release, 'app/src/fingerprint-only.css')
    writeFileSync(frontend, 'body { color: red }')
    const first = readFileSync(frontend, 'utf8')
    const identity = computeReviewBuildIdentity().targetBuildId
    writeFileSync(frontend, 'body { color: green }')
    assert.notEqual(readFileSync(frontend, 'utf8'), first)
    assert.equal(computeReviewBuildIdentity().targetBuildId, identity)
  })
  await check('a foreign repository root cannot label this executing release', () => {
    const foreign = path.join(directory, 'foreign')
    mkdirSync(path.join(foreign, 'server'), { recursive: true })
    writeFileSync(path.join(foreign, 'server/entry.mjs'), 'export const unrelated = true')
    assert.throws(() => computeReviewBuildIdentity({ repoRoot: foreign }), { code: 'REVIEW_TARGET_ROOT_MISMATCH' })
    assert.throws(() => reviewBuildIdentityProvider({ repoRoot: foreign }), { code: 'REVIEW_TARGET_ROOT_MISMATCH' })
  })
  await check('literal dynamic imports are followed; unresolved dynamic imports fail closed', () => {
    const extra = path.join(release, 'fingerprint-literal.mjs')
    writeFileSync(extra, 'export const literal = 1')
    try {
      writeFileSync(parser, `${original}\nvoid import('../../fingerprint-literal.mjs')\n`)
      const first = computeReviewBuildIdentity()
      assert(first.files.some(file => file.repoRelativePosixPath === 'fingerprint-literal.mjs'))
      writeFileSync(extra, 'export const literal = 2')
      assert.notEqual(computeReviewBuildIdentity().targetBuildId, first.targetBuildId)
      writeFileSync(parser, `${original}\nexport const dynamic = value => import(value)\n`)
      assert.throws(() => computeReviewBuildIdentity(), { code: 'REVIEW_TARGET_IDENTITY_INVALID' })
    } finally { writeFileSync(parser, original) }
  })
  await check('export-from dependencies are followed; a frontend graph edge fails explicitly', () => {
    const extra = path.join(release, 'fingerprint-export.mjs')
    const frontend = path.join(release, 'app/src/fingerprint-frontend.mjs')
    writeFileSync(extra, 'export const reexported = 1')
    writeFileSync(frontend, 'export const frontend = 1')
    try {
      writeFileSync(parser, `${original}\nexport * from '../../fingerprint-export.mjs'\n`)
      const first = computeReviewBuildIdentity().targetBuildId
      writeFileSync(extra, 'export const reexported = 2')
      assert.notEqual(computeReviewBuildIdentity().targetBuildId, first)
      writeFileSync(parser, `${original}\nimport '../../app/src/fingerprint-frontend.mjs'\n`)
      assert.throws(() => computeReviewBuildIdentity(), {
        code: 'REVIEW_TARGET_IDENTITY_INVALID', message: /Undeclared frontend content dependency/,
      })
    } finally { writeFileSync(parser, original) }
  })
  await check('every runtime entry follows repository imports outside the covered directories', () => {
    for (const entry of baseline.graphEntries) {
      const absolute = path.join(release, entry)
      const source = readFileSync(absolute, 'utf8')
      const extra = path.join(release, 'fingerprint-entry-extra.mjs')
      const specifier = path.relative(path.dirname(absolute), extra).split(path.sep).join('/')
      try {
        writeFileSync(extra, 'export const outside = 1')
        writeFileSync(absolute, `${source}\nimport '${specifier}'\n`)
        const first = computeReviewBuildIdentity()
        assert(first.files.some(file => file.repoRelativePosixPath === 'fingerprint-entry-extra.mjs'), entry)
        writeFileSync(extra, 'export const outside = 2')
        assert.notEqual(computeReviewBuildIdentity().targetBuildId, first.targetBuildId, entry)
      } finally { writeFileSync(absolute, source) }
    }
  })
  await check('explicit runtime/test/secret exclusions do not change the fingerprint', () => {
    const before = computeReviewBuildIdentity().targetBuildId
    for (const file of ['server/data/review.sqlite', 'server/uploads/source.json', 'server/logs/audit.json',
      'server/test-fixtures/fixture.json', 'server/.env.local']) {
      const absolute = path.join(release, file)
      mkdirSync(path.dirname(absolute), { recursive: true })
      writeFileSync(absolute, 'synthetic excluded fixture')
    }
    assert.equal(computeReviewBuildIdentity().targetBuildId, before)
  })
  await check('an executable import cannot hide inside an excluded paper workspace', () => {
    const entry = path.join(release, 'scripts/import-pipeline/papers/paper-code-probe/entry.mjs')
    mkdirSync(path.dirname(entry), { recursive: true })
    writeFileSync(entry, 'export const runtime = true')
    try {
      writeFileSync(parser, `${original}\nimport './papers/paper-code-probe/entry.mjs'\n`)
      assert.throws(() => computeReviewBuildIdentity(),
        { code: 'REVIEW_TARGET_IDENTITY_INVALID', message: /Excluded runtime dependency/ })
    } finally { writeFileSync(parser, original) }
  })
  await check('mutable paper workspaces and CLI symlinks leave cached and fresh target identities unchanged', async () => {
    const provider = reviewBuildIdentityProvider({ production: false })
    await provider.ready()
    const before = provider()
    const live = path.join(directory, 'live-paper')
    mkdirSync(live)
    const linked = path.join(release, 'scripts/import-pipeline/papers/paper-signal-verification-probe')
    symlinkSync(live, linked)
    try {
      writeFileSync(path.join(live, 'config.json'), '{"mutable":true}')
      await yieldFor(30)
      assert.equal(provider(), before, 'workspace events must not put a ready identity into pending')
      assert.equal(computeReviewBuildIdentity().targetBuildId, before.targetBuildId)
      assert.equal((await provider.fresh()).targetBuildId, before.targetBuildId)
    } finally { rmSync(linked) }
  })
  // BUB-486: concurrent verifiers create and delete temp trees inside the repo, and several dev
  // servers / verifiers watch it at once. Node's recursive watch added one inotify watch per file
  // (~72k for this repo), so two or three processes ran out of the per-user budget (ENOSPC) and it
  // also reported ENOENT for a directory that vanished before it was watched; both failed the
  // target for the rest of the process ("Target file watcher failed"). The watcher now keeps one
  // watch per covered directory, follows new directories and drops vanished ones.
  await check('directory churn inside and outside covered trees does not fail the watched target', async () => {
    const provider = reviewBuildIdentityProvider({ production: false })
    await provider.ready()
    const churnRoots = [path.join(release, '.scratch', 'watch-churn'), path.join(release, 'server', 'watch-churn')]
    const until = Date.now() + 3000
    for (let index = 0; Date.now() < until; index += 1) {
      for (const churn of churnRoots) {
        const leaf = path.join(churn, `d${index}`, 'a', 'b')
        mkdirSync(leaf, { recursive: true })
        writeFileSync(path.join(leaf, 'f.json'), 'x')
        rmSync(churn, { recursive: true, force: true })
      }
      if (index % 50 === 0) await yieldFor(1)
    }
    await yieldFor(200)
    assert.equal((await provider.ready()).targetBuildId, computeReviewBuildIdentity().targetBuildId)
  })
  await check('a file edited in a directory created after start still changes the watched target', async () => {
    const provider = reviewBuildIdentityProvider({ production: false })
    const before = (await provider.ready()).targetBuildId
    const probe = path.join(release, 'server', 'watch-probe', 'deep')
    try {
      mkdirSync(probe, { recursive: true })
      await yieldFor(100)
      assert.equal((await provider.ready()).targetBuildId, before, 'empty directories carry no identity')
      writeFileSync(path.join(probe, 'rule.json'), '{"edited":1}')
      await yieldFor(100)
      const created = (await provider.ready()).targetBuildId
      assert.notEqual(created, before, 'a file created in the new directory is seen')
      writeFileSync(path.join(probe, 'rule.json'), '{"edited":2}')
      await yieldFor(100)
      assert.notEqual((await provider.ready()).targetBuildId, created, 'an edit inside the new directory is seen')
    } finally { rmSync(path.join(release, 'server', 'watch-probe'), { recursive: true, force: true }) }
    await yieldFor(100)
    assert.equal((await provider.ready()).targetBuildId, before, 'removing it restores the identity')
  })
  await check('a directory deleted and recreated under the same name is still watched', async () => {
    const provider = reviewBuildIdentityProvider({ production: false })
    const before = (await provider.ready()).targetBuildId
    const probe = path.join(release, 'server', 'watch-recreate')
    try {
      mkdirSync(probe, { recursive: true })
      writeFileSync(path.join(probe, 'rule.json'), '{"v":1}')
      await yieldFor(100)
      await provider.ready()
      rmSync(probe, { recursive: true, force: true })
      mkdirSync(probe)
      await yieldFor(100)
      await provider.ready()
      writeFileSync(path.join(probe, 'rule.json'), '{"v":2}')
      await yieldFor(100)
      assert.equal((await provider.ready()).targetBuildId, computeReviewBuildIdentity().targetBuildId,
        'the cached identity matches a fresh computation after the edit')
    } finally { rmSync(probe, { recursive: true, force: true }) }
    await yieldFor(100)
    assert.equal((await provider.ready()).targetBuildId, before)
  })
  await check('the watched target costs one inotify watch per covered directory, not one per file', async () => {
    const { readdirSync: list, readFileSync: read } = await import('node:fs')
    let fdinfo
    try { fdinfo = list('/proc/self/fdinfo') } catch { return console.log('  (no /proc: skipped)') }
    let watches = 0
    for (const fd of fdinfo) {
      try { watches += read(`/proc/self/fdinfo/${fd}`, 'utf8').split('\n').filter(line => line.startsWith('inotify ')).length } catch {}
    }
    console.log(JSON.stringify({ check: 'review-build-identity-watches', inotifyWatches: watches }))
    assert.ok(watches > 0 && watches < 1000, `${watches} inotify watches`)
  })
  // BUB-767: in production the release is read whole once per process; later checks only ask whether any file moved.
  {
    const modules = path.join(release, 'server/node_modules'), real = realpathSync(modules)
    rmSync(modules); mkdirSync(modules)
    for (const name of readdirSync(real)) if (name !== 'acorn') symlinkSync(path.join(real, name), path.join(modules, name))
    cpSync(path.join(real, 'acorn'), path.join(modules, 'acorn'), { recursive: true, dereference: true })
    const provider = reviewBuildIdentityProvider({ production: true })
    const settled = async () => { await yieldFor(2_100); await provider.fresh(); return provider.fresh() }
    const at = name => path.join(release, name)
    const rule = at('shared/paper-canonical/stable.mjs'), manifest = path.join(modules, 'acorn/package.json')
    const nearer = at('server/import-review/node_modules')
    const edit = (file, change) => { const bytes = readFileSync(file); writeFileSync(file, change(bytes)); return () => writeFileSync(file, bytes) }
    const INVALID = 'REVIEW_TARGET_IDENTITY_INVALID'
    utimesSync(rule, 1_700_000_000, 1_700_000_000) // whole seconds, so that a test can put it back exactly
    const start = await settled()
    await check('production: an untouched release is not read again', async () => {
      assert.deepEqual([start.reused, start.targetBuildId], [true, computeReviewBuildIdentity().targetBuildId])
      assert.equal(provider().targetBuildId, start.targetBuildId)
    })
    for (const [name, change, ends] of [
      ['one byte, same size, old mtime put back', () => {
        const before = statSync(rule, { bigint: true })
        const undo = edit(rule, bytes => { const next = Buffer.from(bytes); next[next.indexOf('//') + 3] ^= 1; return next })
        utimesSync(rule, 1_700_000_000, 1_700_000_000)
        const now = statSync(rule, { bigint: true })
        assert.deepEqual([now.size, now.mtimeNs, now.ino], [before.size, before.mtimeNs, before.ino])
        return () => { undo(); utimesSync(rule, 1_700_000_000, 1_700_000_000) }
      }, 'other'],
      ['a file added', () => { writeFileSync(at('standards/added.json'), '{}'); return () => rmSync(at('standards/added.json')) }, 'other'],
      ['a file deleted', () => { const file = at('server/paper-import-ai/grammar-fill-facets-v2.json'); renameSync(file, at('app/kept')); return () => renameSync(at('app/kept'), file) }, 'other'],
      ['a file turned into a link to the same bytes', () => { const file = at('server/paper-import-ai/grammar-fill-facets-v2.json')
        renameSync(file, at('app/kept')); symlinkSync(at('app/kept'), file); return () => { rmSync(file); renameSync(at('app/kept'), file) } }, INVALID],
      ['only the version of an installed package', () => edit(manifest, bytes => bytes.toString().replace(/"version": "[^"]+"/u, '"version": "0.0.1"')), INVALID],
      ['a nearer package that an import would find first', () => { cpSync(path.join(modules, 'acorn'), path.join(nearer, 'acorn'), { recursive: true })
        edit(path.join(nearer, 'acorn/package.json'), bytes => bytes.toString().replace(/"version": "[^"]+"/u, '"version": "0.0.1"')); return () => rmSync(nearer, { recursive: true }) }, 'read whole'],
      ['a runtime setting', () => { process.env.SOFFICE_PATH = '/other'; return () => { delete process.env.SOFFICE_PATH } }, 'other'],
    ]) {
      await check(`production: ${name} is seen`, async () => {
        const undo = change()
        try {
          if (ends === INVALID) await assert.rejects(provider.fresh(), { code: INVALID })
          else {
            const next = await provider.fresh()
            assert.deepEqual([Boolean(next.reused), next.targetBuildId], [false, computeReviewBuildIdentity().targetBuildId])
            // One version per package name goes into the identity, so the nearer copy may not change it; it must still be looked at.
            if (ends === 'other') assert.notEqual(next.targetBuildId, start.targetBuildId)
          }
        } finally { undo() }
        if (ends === INVALID) { // a broken release stays refused by this process until a runtime setting changes
          process.env.SOFFICE_PATH = '/other'
          assert.throws(() => provider(), { code: 'REVIEW_TARGET_IDENTITY_PENDING' })
          delete process.env.SOFFICE_PATH
        }
        const back = await settled()
        assert.deepEqual([back.reused, back.targetBuildId], [true, start.targetBuildId])
      })
    }
    await check('production: a release edited while it is read, or just before, is not remembered', async () => {
      assert.ok(computeReviewBuildIdentity({ remember: true }).known)
      // A directory moved into place keeps the old times of its files, so only the comparison tells.
      const inUse = at('standards/moved'), other = at('app/other')
      for (const [directory, text] of [[inUse, '{"a":1}'], [other, '{"a":2}']]) { mkdirSync(directory); writeFileSync(path.join(directory, 'x.json'), text) }
      await yieldFor(2_100)
      assert.ok(computeReviewBuildIdentity({ remember: true }).known)
      const read = fs.readFileSync
      fs.readFileSync = function (file, ...rest) {
        const result = read.call(this, file, ...rest)
        if (file === path.join(inUse, 'x.json')) { renameSync(inUse, at('app/gone')); renameSync(other, inUse) }
        return result
      }
      syncBuiltinESMExports()
      try { assert.equal(computeReviewBuildIdentity({ remember: true }).known, null) } finally { fs.readFileSync = read; syncBuiltinESMExports() }
      assert.ok(computeReviewBuildIdentity({ remember: true }).known)
      rmSync(inUse, { recursive: true }); rmSync(at('app/gone'), { recursive: true })
      writeFileSync(rule, readFileSync(rule))
      assert.equal(computeReviewBuildIdentity({ remember: true }).known, null, 'the same clock tick could hide another edit')
      await settled()
    })
    await check('development, and the emergency switch, read the release whole every time', async () => {
      const development = reviewBuildIdentityProvider({ production: false })
      await development.fresh()
      assert.equal((await development.fresh()).reused, undefined)
      const twice = at('app/twice.mjs') // a file: worker threads inherit --input-type
      writeFileSync(twice, `const { reviewBuildIdentityProvider } = await import(process.argv[2]); const target = reviewBuildIdentityProvider({ production: true })
        await target.fresh(); console.log(Boolean((await target.fresh()).reused)); process.exit(0)`)
      const run = value => execFileSync(process.execPath, [twice, pathToFileURL(at('server/import-review/reviewBuildIdentity.mjs')).href],
        { encoding: 'utf8', env: { ...process.env, EQB_REVIEW_IDENTITY_REUSE: value } }).trim()
      assert.deepEqual([run('on'), run('off')], ['true', 'false'])
    })
  }
  assert.equal(failures, 0, `${failures} identity regression(s)`)
} finally { rmSync(directory, { recursive: true, force: true }) }
