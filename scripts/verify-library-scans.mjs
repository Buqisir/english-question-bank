#!/usr/bin/env node
// BUB-559 static check: a request must not read every published paper in one go on the main
// thread. 2026-12 similar search stalled production 1.6-8.9 s after each start and publish,
// because two indexes read 300+ papers inside the request that found them missing.
//
// Over every server/**/*.mjs file (tests excluded):
//  1. Each directory listing of a library-like root is pinned in SCANS with how it stays off
//     the request path. A new one fails until it is classified here.
//  2. A file marked `sliced` must yield inside the loop (a generator drained by runSliced or
//     the caller's own slicer), and a file marked `logged` must send its one-go fallback
//     through syncLibraryScan, so production logs `library-scan-sync` if a request ever pays it.
//  3. Every sliced build takes turns on the main thread through runSliced or backgroundTurns
//     (server/search/backgroundTurns.mjs): a file with its own setImmediate loop fails until it is
//     classified in YIELDERS, and a warm-up added to the start of the API fails until it is
//     in STARTUP with its background task.
//  4. Every one-go fallback (syncLibraryScan name) is pinned in FALLBACKS with where a request waits
//     for the sliced build instead. The two that production still hit after BUB-559 (12-23, BUB-554):
//     the grammar QC queue on a cold store (3.1 s) and the question-group list when a publish landed
//     during its build (1.2 s).
// It also checks itself: a fixture scan that nobody classified is caught.
// Usage: node scripts/verify-library-scans.mjs
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import { readApiSource } from './lib/apiSource.mjs'
import { BACKGROUND_TASKS } from '../server/search/backgroundTurns.mjs'

// acorn is a server dependency (server/node_modules).
const { parse } = createRequire(new URL('../server/package.json', import.meta.url))('acorn')

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
// readdirSync(paperAssetsDir ...), readdir(this.assetsRoot ...), opendir(root ...) and the like.
const SCAN = /\b(?:readdir|readdirSync|opendir|opendirSync)\(\s*((?:[\w$]+\??\.)*(?:root|\w*[aA]sset\w*(?:Dir|Root)|assets))\s*[,)]/g

// file -> [number of listings, 'sliced' | 'logged' (comma-joined) | '', reason]
const SCANS = {
  'server/search/paperFacetIndexes.mjs': [1, 'sliced,logged', 'similar search and teaching facets: background build, rows kept per publication'],
  'server/search/similarVectors.mjs': [1, 'sliced,logged', 'vector snapshot: background build after start and publish'],
  'server/search/searchPhrases.mjs': [1, 'sliced,logged', 'search phrases: readSnapshot builds in slices'],
  'server/search/groupSearchIndex.mjs': [1, 'sliced', 'find-questions index: background build only, requests query the finished index'],
  'server/search/paperSurfaceAvailability.mjs': [1, 'sliced,logged', 'built in slices by the question-group list prewarm'],
  'server/listening-rec/labelStore.mjs': [1, 'sliced,logged', 'listening labels: warm() and refresh() build in slices'],
  'server/grammar-single-blank/store.mjs': [1, 'sliced,logged', 'grammar blanks: warm() and refresh() build in slices, the old snapshot serves meanwhile'],
  'server/listening-edges/store.mjs': [1, 'sliced', 'sentence edges: queues the papers not computed yet, after the start and every 15 minutes; no request waits for it'],
  'server/question-bank/questionGroupCards.mjs': [1, 'sliced', 'analysis cards of the full question-group list, drained by its sliced prewarm'],
  'server/figures/owningPaper.mjs': [1, 'logged', 'draft print: the paper named by the group\'s source row is tried first'],
  'server/search/teachingFacets.mjs': [1, '', 'createTeachingFacetIndex: scripts only; the API uses paperFacetIndexes'],
  'server/search/similarQuestions.mjs': [1, 'logged', 'raw index for scripts without facetIndexes'],
  'server/writing-analysis/writingAnalysisBackfillService.mjs': [1, '', 'import-pipeline script only'],
  'server/paper-import/storage.mjs': [2, '', 'removes an empty root (rollback of a first import); cleanupPaperImportTempArtifacts has no server caller'],
  'server/paper-canonical/groupOwnershipAssets.mjs': [1, '', 'listOwnershipJournals: ownership script only'],
  'server/paper-canonical/groupOwnership.mjs': [1, '', 'reconcileGroupOwnership: ownership script only'],
  'server/paper-canonical/groupOwnershipReader.mjs': [1, '', 'offlineGroupOwnership: only without a request reader (scripts)'],
  'server/paper-import/pdfUpgradePackChild.mjs': [1, '', 'root is the pack\'s temporary directory, not the library'],
  'server/import-review/changeSheetBuilder.mjs': [1, '', 'root is the folder of change sheets still to be done, not the library; read once at start'],
  'server/import-review/reviewCompatibilityScheduling.mjs': [3, '', 'root is the compatibility work directory, not the library'],
}

// file -> why it hands back the event loop outside the queue
const YIELDERS = {
  'server/search/backgroundTurns.mjs': 'the queue itself',
  'server/search/libraryScan.mjs': 'waiting requests resume one per turn',
  'server/observability.mjs': 'loop-stall probe, no work',
  'server/paper-dictionary/otterInsights.mjs': 'dictionary insights: runs in its own worker',
  'server/paper-dictionary/otterInsightsEngine.mjs': 'dictionary insights: runs in its own worker',
  'server/paper-dictionary/otterInsightsWorker.mjs': 'dictionary insights: runs in its own worker',
  'server/paper-dictionary/steps.mjs': 'dictionary insights: only its worker pauses between steps',
  'server/paper-dictionary/otterWriter.mjs': 'dictionary writer: its work runs in its own worker, this side waits for the lock',
  'server/import-review/runReviewCompatibilityWorker.mjs': 'its own process',
  'server/search/passageLocateWriter.mjs': 'passage locate: runs in its own worker',
  'server/import-review/verifiedReviewFile.mjs': 'sends one request its own file, one piece per turn',
  'server/paper-dictionary/otterIndexer.mjs': 'dictionary writer: runs in its own worker',
  'server/paper-dictionary/extraEntries.mjs': 'dictionary writer: runs in its own worker',
  'server/paper-dictionary/otter.mjs': 'default for scripts; the server passes its queue (loadOtterAsync in api.mjs)',
  'server/paper-dictionary/otterEntryProjection.mjs': 'dictionary: 35 ms in slices, once, when the insights worker first starts',
  'server/paper-dictionary/otterInsightsClient.mjs': 'no work: a timed-out request reads the replies already here before giving up',
  'server/paper-dictionary/otterReads.mjs': 'dictionary: one request reads its own rows',
  'server/paper-dictionary/senseExamples.mjs': 'dictionary: one request reads its own rows',
  'server/paper-dictionary/frequency.mjs': 'dictionary: built for the request that asks',
  'server/paper-dictionary/paperVocabulary.mjs': 'dictionary: one paper vocabulary, built for the request that asks',
}
// What server.listen starts -> its background task, or where the work runs instead
const STARTUP = {
  'similarVectorStore.warm': 'similar-vectors',
  'groupSearchIndexStore.warm': 'group-search',
  warmLibraryIndexes: 'paper-facets, then grammar-single-blank',
  'listeningRecLabelStore.warm': 'listening-rec',
  scheduleQuestionGroupListPrewarm: 'question-groups',
  'listeningEdges.start': 'listening-edges',
  scheduleInsightsWarm: 'its own worker; the main thread only projects the dictionary entries',
}

// syncLibraryScan name -> why a request does not end up in the one-go build
const FALLBACKS = {
  'paper-facets': 'similar search and teaching facets await libraryIndexesReady',
  'similar-raw': 'scripts without facetIndexes',
  'similar-vectors': 'similar search awaits libraryIndexesReady; the pending list awaits buildInBackground',
  'search-phrases': 'readSnapshot builds in slices',
  'listening-rec': 'LIBRARY_STORE_ROUTES in api.mjs waits for the build',
  'grammar-single-blank': 'LIBRARY_STORE_ROUTES in api.mjs waits for the build',
  'paper-surface-analysis': 'the question-group list scans it in steps and passes the result on',
  'group-owning-paper': 'draft print: the paper named by the group\'s source row is tried first',
}

// Files that read a whole-library store in a request -> how many times. A new reader needs its route in
// LIBRARY_STORE_ROUTES (api.mjs) and a line in STORE_REQUESTS.
const SNAPSHOT_READERS = {
  'server/grammar-single-blank/routes.mjs': 3,
  'server/listening-notebook/routes.mjs': 1,
  'server/listening-rec/routes.mjs': 2,
  'server/listening-today/routes.mjs': 2,
  'server/my-space/mySpaceRoutes.mjs': 1,
}
// request -> the store it waits for ('' = must not wait)
const STORE_REQUESTS = {
  'GET /api/grammar-single-blank/qc-queue': 'grammarSingleBlankStore',
  'GET /api/grammar-single-blank/items': 'grammarSingleBlankStore',
  'POST /api/grammar-single-blank/check': 'grammarSingleBlankStore',
  'GET /api/listening-recommendations': 'listeningRecLabelStore',
  'GET /api/listening-notebooks': 'listeningRecLabelStore',
  'GET /api/listening-notebooks/00000000-0000-4000-8000-000000000000': '',
  'POST /api/listening-notebooks': '',
  'GET /api/listening-materials': 'listeningRecLabelStore',
  'GET /api/listening-mistakes': 'listeningRecLabelStore',
  'GET /api/listening-mistakes/material': '',
  'GET /api/listening-progress': 'listeningRecLabelStore',
  'GET /api/listening-skills': 'listeningRecLabelStore',
  'GET /api/listening-today': 'listeningRecLabelStore',
  'GET /api/listening-replay': 'listeningRecLabelStore',
  'GET /api/listening-replay/attempted': '',
  'GET /api/my-space/overview': 'listeningRecLabelStore',
  'POST /api/listening-attempts': 'listeningRecLabelStore',
  'POST /api/listening-sessions': 'listeningRecLabelStore',
  'POST /api/listening-dictation-results': 'listeningRecLabelStore',
}

function routeProblemsOf(sources, readers, requests, api) {
  const problems = []
  const counts = Object.fromEntries(sources.map(([file, source]) => [file, [...source.matchAll(/(?:context\??\.\w+Store|= store)\??\.getSnapshot\(\)/g)].length])
    .filter(([file, count]) => count && file !== 'server/search/similarQuestions.mjs')) // rebuilds in slices first
  for (const file of new Set([...Object.keys(counts), ...Object.keys(readers)])) {
    if (counts[file] !== readers[file]) problems.push(`${file} reads a whole-library store ${counts[file] ?? 0} times, ${readers[file] ?? 0} classified: check its routes against LIBRARY_STORE_ROUTES (server/api.mjs), then update SNAPSHOT_READERS and STORE_REQUESTS`)
  }
  const table = /const LIBRARY_STORE_ROUTES = \[\n([\s\S]*?)\n\]/.exec(api)?.[1] ?? ''
  const routes = [...table.matchAll(/^ {2}\[\/(.+?)\/, \/(.+)\/, .*?(\w+Store)\.libraryIndex/gm)].map(match => [new RegExp(match[1], 'u'), new RegExp(match[2], 'u'), match[3]])
  for (const [request, store] of Object.entries(requests)) {
    const [method, pathname] = request.split(' ')
    const found = routes.find(([methods, paths]) => methods.test(method) && paths.test(pathname))?.[2] ?? ''
    if (found !== store) problems.push(`LIBRARY_STORE_ROUTES: ${request} waits for ${found || 'nothing'}, expected ${store || 'nothing'}`)
  }
  return problems
}

function fallbackProblemsOf(sources, pinned, api) {
  const problems = []
  const names = new Set(sources.flatMap(([, source]) => [...source.matchAll(/\bsyncLibraryScan\('([\w-]+)'/g)].map(match => match[1])))
  for (const name of names) if (!pinned[name]) problems.push(`syncLibraryScan('${name}') is not classified: make its requests wait for the sliced build, then add it to FALLBACKS`)
  for (const name of Object.keys(pinned)) if (!names.has(name)) problems.push(`${name} is in FALLBACKS but no syncLibraryScan uses it: remove the entry`)
  for (const [, store] of api.matchAll(/=> (\w+Store)\.libraryIndex\b/g)) {
    if (!new RegExp(`\\b${store}\\b[^\\n]*= create`, 'u').test(api)) problems.push(`LIBRARY_STORE_ROUTES names ${store}, which api.mjs does not create`)
  }
  if (!/await awaitRouteLibraryIndexes\(LIBRARY_STORE_ROUTES, request\.method, url\.pathname, /.test(api)) problems.push('server/api.mjs no longer waits for LIBRARY_STORE_ROUTES before the routes run')
  // Inside a build in steps, the analysis map comes from the caller: its cache may be emptied between two steps.
  for (const [body] of api.matchAll(/^(?:export )?function\* [\s\S]*?^\}/gm)) {
    if (/(?<!\?\? )(?:getPaperSurfaceAnalysisAvailabilityByGroupId|paperSurfaceAnalysisAvailability\.getByGroupId)\(\)/.test(body)) problems.push(`${/function\* (\w+)/.exec(body)[1]} reads the analysis map itself: pass the one scanned in steps`)
  }
  return problems
}

function serverFiles(dir = path.join(root, 'server')) {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    if (entry.name === 'node_modules') return []
    const file = path.join(dir, entry.name)
    if (entry.isDirectory()) return serverFiles(file)
    return entry.name.endsWith('.mjs') && !entry.name.endsWith('.test.mjs') ? [file] : []
  })
}

/** Whether the for...of loop over the listing at `offset` contains a yield. */
function loopYields(source, offset) {
  const contains = (node, match) => match(node) || Object.values(node).some(value =>
    (Array.isArray(value) ? value : [value]).some(child => child && typeof child.type === 'string' && contains(child, match)))
  const covers = node => node.start <= offset && offset < node.end
  return contains(parse(source, { ecmaVersion: 'latest', sourceType: 'module' }), node =>
    node.type === 'ForOfStatement' && covers(node.right) && contains(node.body, child => child.type === 'YieldExpression'))
}

function problemsOf(sources, pinned) {
  const problems = []
  const seen = new Set()
  for (const [file, source] of sources) {
    const sites = [...source.matchAll(SCAN)]
    if (!sites.length) continue
    seen.add(file)
    const entry = pinned[file]
    if (!entry) {
      const line = source.slice(0, sites[0].index).split('\n').length
      problems.push(`${file}:${line} lists a whole library root. Build it in slices off the request path (server/search/libraryScan.mjs), then classify it in SCANS`)
      continue
    }
    const [count, marks] = entry
    if (sites.length !== count) problems.push(`${file} has ${sites.length} library listings, ${count} classified: look at the change, then update SCANS`)
    if (marks.includes('sliced')) {
      if (sites.some(site => !loopYields(source, site.index))) problems.push(`${file} is classified as sliced, but its library loop never yields`)
    }
    if (marks.includes('logged') && !source.includes('syncLibraryScan(')) problems.push(`${file} is classified as logged, but does not use syncLibraryScan`)
  }
  for (const file of Object.keys(pinned)) if (!seen.has(file)) problems.push(`${file} is in SCANS but lists no library root any more: remove the entry`)
  return problems
}

const YIELD = /\bsetImmediate\b|\bscheduler\.yield\b|\bsleep\(0?\)|\bsetTimeout\((?:\w+(?:, 0)?|0)\)/
// A build is in the queue when it enters it by name: enter('x') or runSliced's `task: 'x'`, also through a TASK constant.
const entersQueue = (source, task) => new RegExp(`(?:\\.enter\\(|\\btask: |\\bTASK = )'${task}'`, 'u').test(source)

function turnProblemsOf(sources, yielders, startup, api, tasks = []) {
  const problems = []
  const found = new Set(sources.filter(([, source]) => YIELD.test(source)).map(([file]) => file))
  for (const file of found) {
    if (!yielders[file]) problems.push(`${file} yields the event loop on its own. A background build goes through runSliced (server/search/libraryScan.mjs); anything else is classified in YIELDERS`)
  }
  for (const file of Object.keys(yielders)) if (!found.has(file)) problems.push(`${file} is in YIELDERS but never yields: remove the entry`)
  const body = /server\.listen\(port[^\n]*=> \{\n([\s\S]*?)\n {2}\}\)/u.exec(api)?.[1]
  if (body === undefined) return [...problems, 'server/api.mjs: the server.listen callback was not found']
  const started = new Set([...body.matchAll(/\b((?:\w+\.)?(?:\w*[wW]arm\w*|(?:schedule|start|build)\w*))\b(?=\(|,)/gu)].map(match => match[1]))
  for (const name of started) if (!startup[name]) problems.push(`server/api.mjs starts ${name} after listen: run it through runSliced, then add it to STARTUP`)
  // A main-thread build outside listen (the dictionary, while the module loads) is easy to miss.
  for (const task of tasks) {
    if (!sources.some(([file, source]) => file !== 'server/search/backgroundTurns.mjs' && entersQueue(source, task))) problems.push(`${task} is in BACKGROUND_TASKS but no build enters the queue under that name`)
  }
  for (const name of Object.keys(startup)) if (!started.has(name)) problems.push(`${name} is in STARTUP but server.listen does not start it: remove the entry`)
  return problems
}

// Self-check.
{
  const listen = body => `  server.listen(port, '127.0.0.1', () => {\n${body}\n  })\n`
  assert.equal(turnProblemsOf([['x.mjs', 'await new Promise(resolve => setImmediate(resolve))']], {}, { 'a.warm': 'a' }, listen('    a.warm()')).length, 1, 'a private slicer is caught')
  assert.equal(turnProblemsOf([], {}, {}, listen('    newStore.warm({ delayMs: 1 })')).length, 1, 'a new warm-up is caught')
  assert.equal(turnProblemsOf([], {}, {}, listen('    setTimeout(warmMore, 5)')).length, 1, 'a warm-up behind a timer is caught')
  assert.equal(turnProblemsOf([], { 'x.mjs': '' }, { 'a.warm': 'a' }, listen('')).length, 2, 'stale entries are caught')
  assert.equal(turnProblemsOf([], {}, {}, listen(''), ['lost']).length, 1, 'a task whose build left the queue is caught')
  assert.equal(turnProblemsOf([['x.mjs', "backgroundTurns.hurry('lost')"]], {}, {}, listen(''), ['lost']).length, 1, 'hurrying a task does not count as building it in the queue')
  assert.equal(turnProblemsOf([['x.mjs', 'await new Promise(resolve => setTimeout(resolve, 0))']], {}, {}, listen('')).length, 1, 'a private slicer on a timer is caught')
}
{
  const scan = 'for (const entry of readdirSync(paperAssetsDir, { withFileTypes: true })) { read(entry) }'
  assert.equal(problemsOf([['x.mjs', scan]], {}).length, 1, 'an unclassified scan is caught')
  assert.equal(problemsOf([['x.mjs', 'await readdir(config.paperAssetRoot)']], {}).length, 1, 'an async listing under another name is caught')
  assert.equal(problemsOf([['x.mjs', scan]], { 'x.mjs': [1, 'sliced', ''] }).length, 1, 'a sliced scan that never yields is caught')
  assert.deepEqual(problemsOf([['x.mjs', `function* steps() { ${scan.replace('read(entry)', 'yield entry')} }`]], { 'x.mjs': [1, 'sliced', ''] }), [])
  assert.equal(problemsOf([['x.mjs', scan]], { 'x.mjs': [1, 'logged', ''] }).length, 1, 'a fallback that is not logged is caught')
  assert.equal(problemsOf([['x.mjs', scan + scan]], { 'x.mjs': [1, '', ''] }).length, 1, 'an extra scan is caught')
  assert.equal(problemsOf([], { 'x.mjs': [1, '', ''] }).length, 1, 'a stale entry is caught')
  assert.deepEqual(problemsOf([['x.mjs', 'readdirSync(versionsDir)']], {}), [], 'a single paper\'s directory is not a library')
}

{
  const api = 'await awaitRouteLibraryIndexes(LIBRARY_STORE_ROUTES, request.method, url.pathname, {})\n'
  assert.deepEqual(fallbackProblemsOf([['x.mjs', "syncLibraryScan('a', build)"]], { a: 'why' }, api), [])
  assert.equal(fallbackProblemsOf([['x.mjs', "syncLibraryScan('a', build)"]], {}, api).length, 1, 'an unclassified fallback is caught')
  assert.equal(fallbackProblemsOf([], { a: 'why' }, api).length, 1, 'a stale fallback is caught')
  assert.equal(fallbackProblemsOf([], {}, '').length, 1, 'a lost wait is caught')
  assert.equal(fallbackProblemsOf([], {}, `${api}function* steps() {\n  use(getPaperSurfaceAnalysisAvailabilityByGroupId())\n}\n`).length, 1, 'a build that rescans midway is caught')
  assert.equal(fallbackProblemsOf([], {}, `${api}export function* steps() {\n  use(getPaperSurfaceAnalysisAvailabilityByGroupId())\n}\n`).length, 1, 'an exported build that rescans midway is caught')
  assert.deepEqual(fallbackProblemsOf([], {}, `${api}function* steps(map) {\n  use(map ?? getPaperSurfaceAnalysisAvailabilityByGroupId())\n}\n`), [])
}

{
  const api = "const LIBRARY_STORE_ROUTES = [\n  [/^GET$/, /^\\/api\\/a$/, () => aStore.libraryIndex],\n]\n"
  assert.deepEqual(routeProblemsOf([], {}, { 'GET /api/a': 'aStore', 'GET /api/b': '' }, api), [])
  assert.equal(routeProblemsOf([], {}, { 'GET /api/b': 'aStore' }, api).length, 1, 'a route dropped from the table is caught')
  assert.equal(routeProblemsOf([['x.mjs', 'context.aStore?.getSnapshot()']], {}, {}, api).length, 1, 'a new reader is caught')
}

const sources = serverFiles().map(file => [path.relative(root, file).split(path.sep).join('/'), readFileSync(file, 'utf8')])
const api = readFileSync(path.join(root, 'server/api.mjs'), 'utf8')
const problems = [...problemsOf(sources, SCANS), ...turnProblemsOf(sources, YIELDERS, STARTUP, api, BACKGROUND_TASKS),
  // The builds in steps live in the files split out of api.mjs.
  ...fallbackProblemsOf(sources, FALLBACKS, readApiSource()), ...routeProblemsOf(sources, SNAPSHOT_READERS, STORE_REQUESTS, api)]
for (const problem of problems) console.error(`FAIL ${problem}`)
if (problems.length) process.exit(1)
console.log(`PASS ${Object.keys(SCANS).length} files list a library root, all classified; every sliced build takes turns`)
