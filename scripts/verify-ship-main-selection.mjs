#!/usr/bin/env node
// Verification: ship-main pre-push check selection (scripts/lib/shipMainSelection.mjs).
// Guards the failure that prompted it: 6d92b8c4 changed DraftPaperWorkbench.tsx, the
// paper pack did not include verify-similar-workbench-swap (which reads that file),
// and main went red on a check that runs locally in under a second.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  needsAppBuild, pinsOutput, referencedChanges, scannedChanges, selectShipChecks, splitGroupOf,
} from './lib/shipMainSelection.mjs'
import {
  importSpecifiers, pageViews, createImportGraph, selectPageChecks, visitedViews, workflowSeamScripts,
} from './lib/shipMainPageChecks.mjs'

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
let passed = 0
const check = (name, fn) => {
  fn()
  passed += 1
  console.log(`PASS ${name}`)
}

const splitChecks = {
  'scripts/verify-big.mjs': ['scripts/verify-big-a.mjs', 'scripts/verify-big-b.mjs'],
}
const sources = {
  'scripts/verify-fast.mjs': 'static',
  'scripts/verify-reads-panel.mjs': "readFileSync(path.join(root, 'app/src/features/x/WorkbenchPanel.tsx'))",
  'scripts/verify-reads-index.mjs': "readFileSync('app/src/features/x/index.ts')",
  'scripts/verify-slow-related.mjs': 'app/src/features/x/WorkbenchPanel.tsx',
  'scripts/verify-big-a.mjs': 'server/big/store.mjs',
  'scripts/verify-big-b.mjs': 'other',
  'scripts/verify-often-red.mjs': 'x',
  'scripts/verify-often-red-slow.mjs': 'x',
  'scripts/verify-new.mjs': 'app/src/features/x/WorkbenchPanel.tsx',
}
const base = {
  registered: Object.keys(sources),
  splitChecks,
  durations: {
    'scripts/verify-fast.mjs': 0.4,
    'scripts/verify-reads-panel.mjs': 30,
    'scripts/verify-reads-index.mjs': 9,
    'scripts/verify-slow-related.mjs': 400,
    'scripts/verify-big-a.mjs': 20,
    'scripts/verify-big-b.mjs': 300,
    'scripts/verify-often-red.mjs': 12,
    'scripts/verify-often-red-slow.mjs': 60,
  },
  frequentlyRed: { 'scripts/verify-often-red.mjs': 4, 'scripts/verify-often-red-slow.mjs': 9, 'scripts/verify-retired.mjs': 3 },
  readSource: (script) => sources[script] ?? null,
  importClosure: (script) => new Set([script]),
}

// Owner 2026-12-15: only checks the change reaches, plus quick frequently-red ones; a fast
// unrelated check is no longer run on every push.
check('unrelated checks do not run, however fast; quick frequently-red checks do', () => {
  const result = selectShipChecks({ ...base, changedFiles: ['docs/readme.md'] })
  assert.deepEqual(result.selected, ['scripts/verify-often-red.mjs'])
  assert.deepEqual(result.deferred, [])
})

check('a check that names the changed file by full path or distinctive file name is selected', () => {
  const result = selectShipChecks({ ...base, changedFiles: ['app/src/features/x/WorkbenchPanel.tsx'] })
  assert.deepEqual(result.reasons['scripts/verify-reads-panel.mjs'], ['related'])
  assert.deepEqual(result.reasons['scripts/verify-new.mjs'], ['related+new'])
  assert.equal(result.selected.includes('scripts/verify-reads-index.mjs'), false)
})

check('short generic file names do not match by name alone', () => {
  assert.deepEqual(referencedChanges("import './index.ts'", ['app/src/other/index.ts']), [])
  assert.deepEqual(referencedChanges("'app/src/other/index.ts'", ['app/src/other/index.ts']), ['app/src/other/index.ts'])
})

check('a slow related check is deferred to CI and listed, not dropped silently', () => {
  const result = selectShipChecks({ ...base, changedFiles: ['app/src/features/x/WorkbenchPanel.tsx'] })
  assert.equal(result.selected.includes('scripts/verify-slow-related.mjs'), false)
  assert.deepEqual(result.deferred.map((item) => item.script), ['scripts/verify-slow-related.mjs'])
})

check('a split check is chosen or deferred as a whole group', () => {
  const result = selectShipChecks({ ...base, changedFiles: ['server/big/store.mjs'] })
  assert.equal(result.selected.includes('scripts/verify-big-a.mjs'), false)
  assert.deepEqual(result.deferred, [{ script: 'scripts/verify-big.mjs', seconds: 300, reasons: ['related'] }])
  const fast = selectShipChecks({ ...base, durations: { ...base.durations, 'scripts/verify-big-b.mjs': 50 }, changedFiles: ['server/big/store.mjs'] })
  assert.deepEqual(fast.selected.filter((script) => script.startsWith('scripts/verify-big')), ['scripts/verify-big-a.mjs', 'scripts/verify-big-b.mjs'])
  assert.deepEqual(splitGroupOf('scripts/verify-big-b.mjs', splitChecks).parent, 'scripts/verify-big.mjs')
})

check('slow frequently-red checks stay with CI quietly; unregistered ones are ignored', () => {
  const result = selectShipChecks({ ...base, changedFiles: [] })
  assert.equal(result.selected.includes('scripts/verify-often-red-slow.mjs'), false)
  assert.deepEqual(result.deferred, [])
})

check('a changed check runs itself', () => {
  const result = selectShipChecks({ ...base, changedFiles: ['scripts/verify-reads-index.mjs'] })
  assert.deepEqual(result.reasons['scripts/verify-reads-index.mjs'], ['related'])
})

check('app build runs only for app/ or shared/ changes', () => {
  assert.equal(needsAppBuild(['server/api.mjs', 'docs/a.md']), false)
  assert.equal(needsAppBuild(['shared/paper-canonical/x.mjs']), true)
})

check('real registry: the 6d92b8c4 change selects verify-similar-workbench-swap', () => {
  const listing = JSON.parse(execFileSync(process.execPath, ['scripts/verify-ci.mjs', '--list-json'],
    { cwd: rootDir, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }))
  const durations = JSON.parse(readFileSync(path.join(rootDir, 'scripts/lib/verificationDurations.json'), 'utf8'))
  const frequentlyRed = JSON.parse(readFileSync(path.join(rootDir, 'scripts/lib/frequentlyRedChecks.json'), 'utf8')).failures
  const result = selectShipChecks({
    changedFiles: ['app/src/features/draft-paper/DraftPaperWorkbench.tsx'],
    registered: listing.scripts,
    splitChecks: listing.splitChecks,
    durations,
    frequentlyRed,
    readSource: (script) => {
      const file = path.join(rootDir, script)
      return existsSync(file) ? readFileSync(file, 'utf8') : null
    },
    importClosure: (script) => new Set([script]),
  })
  assert.ok(result.selected.includes('scripts/verify-similar-workbench-swap.mjs'))
  assert.ok(result.selected.includes('scripts/verify-architecture-housekeeping.mjs'))
  for (const script of Object.keys(frequentlyRed)) {
    const known = listing.scripts.includes(script) || Object.hasOwn(listing.splitChecks, script)
    assert.ok(known, `frequentlyRedChecks.json lists an unregistered check: ${script}`)
  }
})

// BUB-486: page checks the change reaches run locally however slow, seam scripts included.
check('a required page check is selected even when slow or unregistered, never deferred', () => {
  const result = selectShipChecks({ ...base, changedFiles: ['app/src/features/x/WorkbenchPanel.tsx'],
    required: { 'scripts/verify-slow-related.mjs': ['app-page'], 'scripts/smoke-seam.mjs': ['app-shell'] } })
  assert.deepEqual(result.reasons['scripts/verify-slow-related.mjs'], ['page'])
  assert.deepEqual(result.reasons['scripts/smoke-seam.mjs'], ['page'])
  assert.deepEqual(result.deferred, [])
  const grouped = selectShipChecks({ ...base, changedFiles: ['server/big/store.mjs'], required: { 'scripts/verify-big-b.mjs': ['api'] } })
  assert.ok(grouped.selected.includes('scripts/verify-big-a.mjs') && grouped.selected.includes('scripts/verify-big-b.mjs'))
  assert.deepEqual(grouped.deferred, [])
})

check('import parsing: static, side-effect and lazy imports; type-only imports ignored', () => {
  const parsed = importSpecifiers(`import { a } from './a'\nimport type { T } from './t'\nexport { b } from "./b.ts"\nimport './c.css'\nconst P = lazy(() => import('./p'))`)
  assert.deepEqual(parsed.fixed.sort(), ['./a', './b.ts', './c.css'])
  assert.deepEqual(parsed.lazy, ['./p'])
})

check('visited views: view= URLs, and a goto without view= is the home view', () => {
  assert.deepEqual([...visitedViews("await page.goto(`${o}/?view=draft-paper&id=1`)")], ['draft-paper'])
  assert.deepEqual([...visitedViews("await page.goto(`${o}/`)\nawait page.goto(`${o}/?view=my-space`)")].sort(), ['home', 'my-space'])
})

// Spelled apart so this verifier is not itself taken for a browser page check.
const browser = ['chro', 'mium'].join('')
const fake = {
  'app/src/main.tsx': "import './index.css'\nconst app = import('./App.tsx')",
  'app/src/index.css': "@import './tokens.css';",
  'app/src/tokens.css': '',
  'app/src/App.tsx': "import { Desk } from './Desk'\nconst Shelf = lazy(() => import('./Shelf'))\nconst Odd = lazy(() => import('./Odd'))\n"
    + "if (view === 'my-space') {\n  return <Shelf />\n}\nreturn <Odd />",
  'app/src/auth/AuthGate.tsx': '',
  'app/src/Desk.tsx': "import { api } from './api'",
  'app/src/api.ts': "fetch('/api/desk/list')",
  'app/src/Shelf.tsx': "import { shelfApi } from './shelfApi'",
  'app/src/shelfApi.ts': "fetch('/api/shelf/items')",
  'app/src/Odd.tsx': '',
  'app/src/unused.ts': '',
  'server/api.mjs': "import { core } from './core.mjs'\nimport { shelfRoutes } from './shelf/routes.mjs'",
  'server/core.mjs': '',
  'server/shelf/routes.mjs': "import { shelfStore } from './store.mjs'\ndefineRoute('GET', /^\\/api\\/shelf\\/items$/)",
  'server/shelf/store.mjs': "import { rule } from '../../shared/shelfRule.mjs'\nnew Worker(new URL('./worker.mjs', import.meta.url))",
  'server/shelf/worker.mjs': '',
  'shared/shelfRule.mjs': '',
  'server/tools/offline.mjs': '',
  'scripts/verify-shelf-page.mjs': `import { ${browser} } from 'x'\npage.goto(\`\${o}/?view=my-space\`)`,
  'scripts/verify-home-page.mjs': `${browser}.launch()\npage.goto(\`\${o}/\`)`,
  'scripts/verify-uses-helper.mjs': "import { open } from './lib/openPage.mjs'\nopen('/?view=admin')",
  'scripts/lib/openPage.mjs': `import { ${browser} } from 'x'\nexport const open = (url) => page.goto(url)`,
  'scripts/verify-pure.mjs': "import { shelfStore } from '../server/shelf/store.mjs'",
}
const fakePick = (changedFiles) => selectPageChecks({
  changedFiles,
  candidates: ['scripts/verify-shelf-page.mjs', 'scripts/verify-home-page.mjs', 'scripts/verify-uses-helper.mjs', 'scripts/verify-pure.mjs'],
  exists: (file) => Object.hasOwn(fake, file),
  readSource: (file) => fake[file] ?? null,
  listFiles: (dir) => Object.keys(fake).filter((file) => file.startsWith(`${dir}/`)),
})

check('page graph: page checks found directly and through a scripts/lib helper; pure checks are not page checks', () => {
  assert.deepEqual(fakePick([]).pageChecks, ['scripts/verify-shelf-page.mjs', 'scripts/verify-home-page.mjs', 'scripts/verify-uses-helper.mjs'])
  const graph = createImportGraph({ exists: (file) => Object.hasOwn(fake, file), readSource: (file) => fake[file] ?? null })
  const views = pageViews({ importer: 'app/src/App.tsx', source: fake['app/src/App.tsx'], graph })
  assert.deepEqual([...views.get('app/src/Shelf.tsx')], ['my-space'])
  assert.equal(views.get('app/src/Odd.tsx'), null)
})

check('page graph: a shell file or app global selects every page check; a lazy page only its views', () => {
  const all = ['scripts/verify-home-page.mjs', 'scripts/verify-shelf-page.mjs', 'scripts/verify-uses-helper.mjs']
  assert.deepEqual(Object.keys(fakePick(['app/src/api.ts']).required).sort(), all)
  assert.deepEqual(Object.keys(fakePick(['app/index.html']).required).sort(), all)
  assert.deepEqual(Object.keys(fakePick(['app/src/shelfApi.ts']).required), ['scripts/verify-shelf-page.mjs'])
  // Not reachable from the app entry (runtime data, another loader): every page check, with a note.
  const unused = fakePick(['app/src/unused.ts'])
  assert.equal(Object.keys(unused.required).length, 3)
  assert.ok(unused.notes.some((note) => note.includes('走不到')))
  assert.deepEqual(Object.keys(fakePick(['app/src/unused.test.ts', 'app/README.md']).required), [])
  // CSS @import from the shell is part of the shell.
  assert.equal(Object.keys(fakePick(['app/src/tokens.css']).required).length, 3)
  // A page whose view cannot be read falls back to all, and says so.
  const odd = fakePick(['app/src/Odd.tsx'])
  assert.deepEqual(Object.keys(odd.required).sort(), all)
  assert.ok(odd.notes.some((note) => note.includes('认不出')))
})

check('page graph: a server file maps through its route module to the app callers of that URL prefix', () => {
  assert.deepEqual(Object.keys(fakePick(['server/shelf/store.mjs']).required), ['scripts/verify-shelf-page.mjs'])
  // Used by api.mjs directly (shared core) or api.mjs itself: every page check.
  assert.equal(Object.keys(fakePick(['server/core.mjs']).required).length, 3)
  assert.equal(Object.keys(fakePick(['server/api.mjs']).required).length, 3)
  assert.equal(Object.keys(fakePick(['server/tools/offline.mjs']).required).length, 3, 'unreachable server code runs all')
  // A worker module started with new URL(...) follows its starter's route.
  assert.deepEqual(Object.keys(fakePick(['server/shelf/worker.mjs']).required), ['scripts/verify-shelf-page.mjs'])
  // Shared code is checked from both sides.
  assert.deepEqual(Object.keys(fakePick(['shared/shelfRule.mjs']).required), ['scripts/verify-shelf-page.mjs'])
})

check('seam scripts are read from verify.yml', () => {
  assert.deepEqual(workflowSeamScripts('steps:\n      - name: x\n        run: node scripts/verify-a3-imposition.mjs\n        run: pnpm -C app verify:all\n'),
    ['scripts/verify-a3-imposition.mjs'])
})

check('real repo: 12-10/11 misses are now required locally (a3-imposition, reorder-suggest, my-space smoke)', () => {
  const listing = JSON.parse(execFileSync(process.execPath, ['scripts/verify-ci.mjs', '--list-json'],
    { cwd: rootDir, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }))
  const seams = workflowSeamScripts(readFileSync(path.join(rootDir, '.github/workflows/verify.yml'), 'utf8'))
  assert.ok(seams.includes('scripts/verify-a3-imposition.mjs') && seams.includes('scripts/smoke-golden-path.mjs'))
  const read = (file) => {
    const full = path.join(rootDir, file)
    try { return statSync(full).isFile() ? readFileSync(full, 'utf8') : null } catch { return null }
  }
  const pick = (changedFiles) => selectPageChecks({
    changedFiles,
    candidates: [...new Set([...listing.scripts, ...seams])],
    exists: (file) => read(file) !== null,
    readSource: read,
    listFiles: (dir) => execFileSync('git', ['ls-files', dir], { cwd: rootDir, encoding: 'utf8' }).split('\n').filter(Boolean),
  }).required
  // 词典第二档：服务端改分档（02b2603e）和首页取分档表的前端（groupDifficulty.ts）。
  for (const changed of ['server/paper-dictionary/otterInsights.mjs', 'app/src/services/groupDifficulty.ts']) {
    const required = pick([changed])
    for (const script of ['scripts/verify-a3-imposition.mjs', 'scripts/verify-reorder-suggest.mjs']) {
      assert.ok(Object.hasOwn(required, script), `${changed} must require ${script}`)
    }
  }
  // 新首页改个人空间：个人空间页面要拉上走个人空间的浏览器检查。
  const space = pick(['app/src/features/my-space/MySpaceHome.tsx'])
  assert.ok(Object.hasOwn(space, 'scripts/smoke-c8-my-space.mjs') && Object.hasOwn(space, 'scripts/smoke-golden-path.mjs'))
  assert.equal(Object.hasOwn(space, 'scripts/verify-draft-workbench-motion.mjs'), false, 'a lazy page does not pull unrelated pages')
  assert.deepEqual(pick(['docs/readme.md']), {})
  // Checks that mount the workbench through Vite ('/src/features/...') are picked by it.
  const workbench = pick(['app/src/features/draft-paper/DraftPaperWorkbench.tsx'])
  for (const script of ['scripts/verify-draft-workbench-selection.mjs', 'scripts/verify-draft-page-rail.mjs',
    'scripts/verify-draft-optimistic-remove.mjs', 'scripts/verify-draft-workbench-motion.mjs']) {
    assert.ok(Object.hasOwn(workbench, script), `DraftPaperWorkbench.tsx must require ${script}`)
  }
  // Data read at runtime and worker modules are not dropped.
  assert.ok(Object.keys(pick(['server/import-review/reviewListWorker.mjs'])).length > 0)
  assert.ok(Object.keys(pick(['app/src/shared-ui/tokens.css'])).length > 0)
  // Server runtime data: read with readFileSync / new URL / built paths, so it runs every page check.
  assert.ok(Object.hasOwn(pick(['server/vocabulary-data/gaokao-frequency-source-content-v1.json']), 'scripts/verify-paper-dictionary.mjs'))
  // Boundary: test fixtures and docs pick page checks only through direct references.
  assert.ok(Object.keys(pick(['docs/agents/testing-cadence.md'])).length === 0)
})

// BUB-372: 07246f7d changed the font block embedded in every print HTML. main went red on fixed
// hashes and on a directory-wide declaration parity check, none of which named the changed files.
check('a fixed-output check runs when its import graph reaches the change; slower ones than its limit are listed', () => {
  const digest = 'ab'.repeat(32)
  const pinned = { 'scripts/verify-pinned.mjs': `render() === '${digest}'`, 'scripts/verify-pinned-far.mjs': `render() === '${digest}'` }
  const pick = (seconds) => selectShipChecks({
    ...base,
    registered: [...base.registered, ...Object.keys(pinned)],
    durations: { ...base.durations, 'scripts/verify-pinned.mjs': seconds, 'scripts/verify-pinned-far.mjs': 1 },
    readSource: (script) => pinned[script] ?? base.readSource(script),
    importClosure: (script) => new Set(script === 'scripts/verify-pinned.mjs' ? [script, 'shared/print/fonts.mjs'] : [script]),
    changedFiles: ['shared/print/fonts.mjs'],
  })
  assert.deepEqual(pick(185).reasons['scripts/verify-pinned.mjs'], ['pinned'])
  assert.equal(pick(185).selected.includes('scripts/verify-pinned-far.mjs'), false)
  assert.deepEqual(pick(300).deferred, [{ script: 'scripts/verify-pinned.mjs', seconds: 300, reasons: ['pinned'] }])
  assert.equal(pinsOutput("createHash('sha256'); open('page-snapshots.json')"), true)
  assert.equal(pinsOutput("createHash('sha256'); row.snapshot_json"), false)
  assert.equal(pinsOutput("createHash('sha256')"), false)
})

check('fixed output: found in a started test or a split parent, and when the check itself changed too', () => {
  const digest = 'sha256:' + 'cd'.repeat(32)
  const extra = {
    'scripts/verify-starter.mjs': 'starts a test',
    'scripts/x/render.test.mjs': `'${digest}'`,
    'scripts/lib/data.mjs': `'${digest}'`,
    'scripts/verify-plain.mjs': 'no fixed value in a check file',
    'scripts/verify-own.mjs': `'${digest}'`,
  }
  const closures = {
    'scripts/verify-starter.mjs': ['scripts/x/render.test.mjs', 'shared/print/fonts.mjs'],
    'scripts/verify-plain.mjs': ['scripts/lib/data.mjs', 'shared/print/fonts.mjs'],
    'scripts/verify-own.mjs': ['shared/print/fonts.mjs'],
    'scripts/verify-big-a.mjs': ['scripts/verify-big.mjs', 'shared/print/fonts.mjs'],
  }
  const result = selectShipChecks({
    ...base,
    registered: [...base.registered, 'scripts/verify-starter.mjs', 'scripts/verify-plain.mjs', 'scripts/verify-own.mjs'],
    durations: { ...base.durations, 'scripts/verify-big-b.mjs': 130, 'scripts/verify-starter.mjs': 10, 'scripts/verify-plain.mjs': 1, 'scripts/verify-own.mjs': 185 },
    readSource: (file) => file === 'scripts/verify-big.mjs' ? `'${digest}'` : extra[file] ?? base.readSource(file),
    importClosure: (script) => new Set([script, ...(closures[script] ?? [])]),
    changedFiles: ['shared/print/fonts.mjs', 'scripts/verify-own.mjs'],
  })
  for (const script of ['scripts/verify-starter.mjs', 'scripts/verify-own.mjs', 'scripts/verify-big-a.mjs', 'scripts/verify-big-b.mjs']) {
    assert.deepEqual(result.reasons[script], ['pinned'], script)
  }
  assert.equal(result.selected.includes('scripts/verify-plain.mjs'), false)
  assert.deepEqual(result.deferred, [])
  assert.throws(() => selectShipChecks({ ...base, importClosure: undefined, changedFiles: [] }), TypeError)
})

check('a check that lists the directory of a changed file runs; top-level names and plain mentions do not count', () => {
  const list = ['read', 'dirSync'].join('')
  assert.deepEqual(scannedChanges(`${list}('shared/print')`, ['shared/print/fonts.d.mts', 'shared/other/a.mjs']), ['shared/print/fonts.d.mts'])
  assert.deepEqual(scannedChanges(`${list}(new URL('../shared/print/', import.meta.url))`, ['shared/print/a.mjs']), ['shared/print/a.mjs'])
  assert.deepEqual(scannedChanges(`${list}('shared')`, ['shared/print/fonts.d.mts']), [])
  assert.deepEqual(scannedChanges("open('shared/print')", ['shared/print/fonts.d.mts']), [])
})

check('real repo: the BUB-372 font block change selects the checks that turned main red', () => {
  const listing = JSON.parse(execFileSync(process.execPath, ['scripts/verify-ci.mjs', '--list-json'],
    { cwd: rootDir, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }))
  const read = (file) => {
    const full = path.join(rootDir, file)
    try { return statSync(full).isFile() ? readFileSync(full, 'utf8') : null } catch { return null }
  }
  const graph = createImportGraph({ exists: (file) => read(file) !== null, readSource: read })
  const result = selectShipChecks({
    changedFiles: ['shared/papersurface/paperFonts.mjs', 'shared/papersurface/paperFonts.d.ts'],
    registered: listing.scripts,
    splitChecks: listing.splitChecks,
    durations: JSON.parse(read('scripts/lib/verificationDurations.json')),
    readSource: read,
    importClosure: (script) => graph.closure([script]),
  })
  for (const script of ['scripts/verify-companion-analysis-snapshots.mjs', 'scripts/verify-source-reference-scoring-v4.mjs',
    'scripts/verify-paper-surface-mjs-declaration-parity.mjs', 'scripts/verify-nck1-writing-notice-numbering.mjs']) {
    assert.ok(result.selected.includes(script), `paperFonts.mjs must select ${script}`)
  }
})

console.log(`\n${passed} passed, 0 failed`)
