#!/usr/bin/env node
// BUB-554 static check: a request must not validate a cold canonical paper on the
// main thread. A synchronous open (withReadablePaperGroupWorkset /
// loadCanonicalConsumption / resolveCanonicalConsumption) that misses the validation
// cache validates the whole publication in-line: 2026-12-21 the answer sheet stalled
// production 3045 ms that way, because its route never asked the worker first.
//
// Two rules, over every server/**/*.mjs file (tests excluded):
//  1. Every route registration whose handler (inline, or a same-file function it
//     names, followed through same-file helpers) calls a synchronous opener either
//     declares `canonicalTargets` (prepared by the server before the handler), is
//     made by a same-file route factory that declares it, or prepares explicitly
//     (papers known only from the body) and is listed in EXPLICIT with a reason.
//  2. The synchronous opener call sites per file are pinned in OPENER_SITES with how
//     each is prepared. A new call site fails until it is classified here, so a new
//     route or runtime that opens papers is looked at on purpose.
// It also checks itself: a fixture route that opens without declaring is caught.
// Usage: node scripts/verify-route-canonical-targets.mjs
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createRequire } from 'node:module'

// acorn is a server dependency (server/node_modules).
const { parse } = createRequire(new URL('../server/package.json', import.meta.url))('acorn')

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const OPENERS = new Set(['withReadablePaperGroupWorkset', 'loadCanonicalConsumption', 'resolveCanonicalConsumption'])
const PREPARE_CALLS = new Set(['prepareBodyCanonicalTargets', 'prepareCanonicalTargets', 'prepareCanonicalPapers',
  'withPreparedCanonicalConsumption', 'preparedWorkset', 'prepareAddedGroupPaper', 'prepareDraftSources', 'warmPapers',
  'prepareDraftPaperSources'])

// file -> how its synchronous opener call sites are prepared. Update the count and
// the reason together when a call site is added or removed.
const OPENER_SITES = {
  'server/api.mjs': [1, 'legacy playback fallback awaits prepareCanonicalTargets first'],
  'server/community/wishRoutes.mjs': [1, 'both callers prepare the paper first (prepareBodyCanonicalTargets)'],
  'server/community/reportRoutes.mjs': [1, 'submit prepares the body paper (prepareBodyCanonicalTargets)'],
  'server/draft-paper/draftPaperStore.mjs': [3, 'draft routes declare their sources (canonicalTargets by draft id); added groups prepared after the body'],
  'server/listening-notebook/projection.mjs': [3, 'createListeningNotebookProjection: notebook, share, restore, listening-rec (the version an offline answer was given on, too), material/attempt and listening-today routes declare or prepare their papers'],
  'server/exports/exportImplementation.mjs': [1, 'exportPrintHtml has no request caller'],
  'server/listening-notebook/sharing.mjs': [1, 'shared notebook routes declare their rows\' papers (publicRoute canonicalTargets)'],
  'server/listening-renditions/routes.mjs': [1, 'upload declares its path paper (canonicalTargets)'],
  'server/paper-browse/paperBrowseOpen.mjs': [3, 'open and slice prepare in one snapshot (preparedWorkset); the answer sheet declares canonicalTargets'],
  'server/paper-canonical/consumptionAccess.mjs': [1, 'withReadablePaperGroupWorkset itself (callers prepare)'],
  'server/paper-canonical/consumerRoutes.mjs': [2, 'consumption prepares with withPreparedCanonicalConsumption'],
  'server/paper-dictionary/paperVocabulary.mjs': [2, 'the paper vocabulary route declares its paper; listening-dictation preview prepares its papers'],
  'server/paper-dictionary/runtime.mjs': [1, 'lookup and sense prepare the body paper before resolveSelection'],
  'server/paper-sentence-analysis/runtime.mjs': [1, 'analyze prepares the body paper before verifyTarget'],
  'server/paper-translation/translateService.mjs': [1, 'translate prepares the body paper before resolveSource'],
  'server/vocabulary-notebook/runtime.mjs': [1, 'loadPaper: add/addBatch/selectionState/syncPaper/marks warm their papers (preparePapers)'],
}

// Routes that prepare inside the handler, because their papers are known only after
// reading the body or another lookup. `file::pattern source` -> reason.
// Routes that reach an opener by name only and open no canonical paper: reason.
const NOT_OPENING = {
  'server/unit-pack/routes.mjs::^\\/api\\/unit-packs\\/([^/]+)\\/practice$': 'a practice draft has content blocks only (buildDraftPrintHtml resolves no items)',
}

// Routes that open through a bounded loader (listeningPlaybackMaxBytes): it refuses an
// oversized playback before reading it and never uses the validation cache, so a worker
// prepare cannot help and would read the whole file outside the route's admission.
// `file::pattern source` -> reason.
const BOUNDED = {
  'server/listening-notebook/sharing.mjs::detailPattern': 'shared notebook: bounded playback loader (maxSharedPlaybackBytes), no validation cache',
  'server/listening-notebook/sharing.mjs::reviewPattern': 'shared notebook: bounded playback loader (maxSharedPlaybackBytes), no validation cache',
  'server/listening-notebook/sharing.mjs::audioPattern': 'shared clip: bounded playback loader inside the clip admission (maxConcurrent)',
}

const EXPLICIT = {
  'server/draft-paper/draftPaperRoutes.mjs::^\\/api\\/draft-papers\\/current$': 'only the non-summary read opens the draft',
  'server/draft-paper/draftPaperRoutes.mjs::^\\/api\\/draft-papers\\/current\\/items$': 'the added group comes from the body',
  'server/draft-paper/draftPaperRoutes.mjs::^\\/api\\/draft-papers\\/current\\/items\\/batch$': 'the added groups come from the body',
  'server/exports/exportRoutes.mjs::^\\/api\\/exports\\/print-(html|pdf)$': 'the groups come from the body',
  'server/paper-browse/paperBrowseOpen.mjs::^\\/api\\/paper-browse\\/open$': 'prepare and open share one read snapshot (preparedWorkset)',
  'server/paper-browse/paperBrowseOpen.mjs::^\\/api\\/paper-browse\\/slice$': 'prepare and open share one read snapshot (preparedWorkset)',
  'server/paper-canonical/consumerRoutes.mjs::^\\/api\\/paper-canonical\\/consumption$': 'prepare and open share one read snapshot',
  'server/paper-dictionary/routes.mjs::^\\/api\\/paper-dictionary\\/papers\\/([^/]+)\\/vocabulary$': 'the paper is prepared while the vocab report is computed (BUB-707)',
  'server/community/reportRoutes.mjs::^\\/api\\/community\\/reports$': 'the paper comes from the body',
  'server/my-space/mySpaceRoutes.mjs::^\\/api\\/my-space\\/artifacts$': 'the draft comes from the body',
  'server/listening-rec/routes.mjs::^\\/api\\/listening-attempts$': 'the attempted papers come from the body (userRoute inputTargets)',
  'server/listening-today/routes.mjs::^\\/api\\/listening-today\\/dictation-cards$': 'the paper comes from the body (userRoute inputTargets)',
}

function walk(node, visit, parent = null) {
  if (!node || typeof node.type !== 'string') return
  if (visit(node, parent) === false) return
  for (const key of Object.keys(node)) {
    if (key === 'loc' || key === 'start' || key === 'end') continue
    const value = node[key]
    if (Array.isArray(value)) for (const child of value) walk(child, visit, node)
    else if (value && typeof value.type === 'string') walk(value, visit, node)
  }
}

const calleeName = node => node.callee.type === 'Identifier' ? node.callee.name
  : node.callee.type === 'MemberExpression' && !node.callee.computed ? node.callee.property.name : null

// Names a node calls, plus opener names handed to a call as a bare argument
// (readSource(loadCanonicalConsumption, …) opens through its callee).
function calledNames(node) {
  const names = new Set()
  walk(node, child => {
    if (child.type !== 'CallExpression') return
    const name = calleeName(child)
    if (name) names.add(name)
    if (name !== 'Boolean') for (const arg of child.arguments) if (arg.type === 'Identifier' && OPENERS.has(arg.name)) names.add(arg.name)
  })
  return names
}
const isOpenerSite = node => node.type === 'CallExpression'
  && (OPENERS.has(calleeName(node))
    || (calleeName(node) !== 'Boolean' && node.arguments.some(arg => arg.type === 'Identifier' && OPENERS.has(arg.name))))

export function analyzeSource(file, source, crossFileOpeners = new Set()) {
  const ast = parse(source, { ecmaVersion: 'latest', sourceType: 'module', allowHashBang: true })
  // Same-file named functions (declarations and `const name = (…) =>`), any depth.
  const functions = new Map()
  walk(ast, node => {
    if (node.type === 'FunctionDeclaration' && node.id) functions.set(node.id.name, node)
    if (node.type === 'VariableDeclarator' && node.id.type === 'Identifier'
      && ['ArrowFunctionExpression', 'FunctionExpression'].includes(node.init?.type)) functions.set(node.id.name, node.init)
  })
  const reach = new Map()
  function reaches(name, target, seen = new Set()) {
    const key = `${name}\n${target}`
    if (reach.has(key)) return reach.get(key)
    if (seen.has(name)) return false
    seen.add(name)
    const fn = functions.get(name)
    const result = Boolean(fn) && [...calledNames(fn.body)].some(called => target(called) || (functions.has(called) && reaches(called, target, seen)))
    reach.set(key, result)
    return result
  }
  // A same-file function of the same name shadows another file's: follow the local one.
  const isOpener = name => OPENERS.has(name) || (crossFileOpeners.has(name) && !functions.has(name))
  const isPrepare = name => PREPARE_CALLS.has(name)
  const nodeReaches = (node, target) => [...calledNames(node)].some(name => target(name) || (functions.has(name) && reaches(name, target)))
  const identifierReaches = (node, target) => node.type === 'Identifier' && functions.has(node.name) && reaches(node.name, target)

  // Route factories: same-file functions that register a route (defineRoute, or
  // another factory, to any depth) with a pattern built from one of their own
  // parameters (route(method, path, handle) → notebookRoute(…) → defineRoute).
  // A function that only returns fixed defineRoute calls (createXRoutes) is not one.
  // A factory either declares for everything it registers ('declares': a concrete
  // canonicalTargets value), forwards what its caller passes ('forwards': the value
  // is one of its own parameters or their destructured names), or neither.
  const paramNames = fn => {
    const names = new Set()
    for (const param of fn.params) walk(param, child => {
      if (child.type === 'Identifier') names.add(child.name)
    })
    return names
  }
  const isNullish = value => (value.type === 'Literal' && value.value === null)
    || (value.type === 'Identifier' && value.name === 'undefined')
  const factories = new Map()
  for (let changed = true; changed;) {
    changed = false
    for (const [name, fn] of functions) {
      if (factories.has(name)) continue
      const params = paramNames(fn)
      const usesParam = arg => { let found = false; walk(arg, child => { if (child.type === 'Identifier' && params.has(child.name)) found = true }); return found }
      let calls = false
      walk(fn.body, node => {
        if (node.type !== 'CallExpression') return
        const callee = calleeName(node)
        if (callee !== 'defineRoute' && !factories.has(callee)) return
        if (node.arguments[1] && usesParam(node.arguments[1])) calls = true
      })
      if (!calls) continue
      let mode = 'none'
      walk(fn.body, node => {
        if (node.type !== 'Property' || node.key?.name !== 'canonicalTargets' || isNullish(node.value)) return
        // Only a function (inline, or a same-file one by name) declares; anything else
        // (a parameter, options.canonicalTargets) may be null and only forwards.
        const isFunctionValue = ['ArrowFunctionExpression', 'FunctionExpression'].includes(node.value.type)
          || (node.value.type === 'Identifier' && !params.has(node.value.name) && functions.has(node.value.name))
        if (isFunctionValue) mode = 'declares'
        else if (mode === 'none') mode = 'forwards'
      })
      // A factory registering through another factory inherits its mode when it has none of its own.
      if (mode === 'none') walk(fn.body, node => {
        if (node.type === 'CallExpression' && factories.get(calleeName(node)) === 'declares') mode = 'declares'
        if (node.type === 'CallExpression' && factories.get(calleeName(node)) === 'forwards' && mode === 'none') mode = 'forwards'
      })
      factories.set(name, mode)
      changed = true
    }
  }
  // Only a canonicalTargets with a value declares: `canonicalTargets = null`
  // defaults and nullish values do not.
  const declaresTargets = node => {
    let found = false
    walk(node, child => {
      if (child.type === 'Property' && child.key?.name === 'canonicalTargets'
        && child.value.type !== 'AssignmentPattern' && !isNullish(child.value)) found = true
    })
    return found
  }

  const routes = []
  walk(ast, node => {
    if (node.type !== 'CallExpression') return
    const name = calleeName(node)
    const isDefine = name === 'defineRoute'
    if (!isDefine && !factories.has(name)) return
    const patternArg = node.arguments.find(arg => arg.regex || arg.type === 'TemplateLiteral' || arg.type === 'Identifier' && /pattern|path|root/i.test(arg.name))
    if (!patternArg) return
    // A registration inside a route factory: the factory's own callers are checked instead.
    if ([...factories.keys()].some(fname => functions.get(fname).start <= node.start && node.end <= functions.get(fname).end)) return
    const pattern = patternArg.regex ? patternArg.regex.pattern : source.slice(patternArg.start, patternArg.end)
    const handlerArgs = node.arguments.filter(arg => arg !== patternArg)
    const opens = handlerArgs.some(arg => nodeReaches(arg, isOpener) || identifierReaches(arg, isOpener))
    const via = opens ? [...new Set(handlerArgs.flatMap(arg => [...calledNames(arg), ...(arg.type === 'Identifier' ? [arg.name] : [])]))]
      .filter(name => isOpener(name) || (functions.has(name) && reaches(name, isOpener))) : []
    // A factory that prepares the body's papers (inputTargets) prepares for a caller that passes them.
    const hasInputTargets = node.arguments.some(arg => arg.type === 'ObjectExpression'
      && arg.properties.some(prop => prop.key?.name === 'inputTargets' && !isNullish(prop.value)))
    const prepares = handlerArgs.some(arg => nodeReaches(arg, isPrepare) || identifierReaches(arg, isPrepare))
      || (!isDefine && hasInputTargets && reaches(name, isPrepare))
    const declares = declaresTargets(node) || (!isDefine && factories.get(name) === 'declares')
    routes.push({ file, pattern, opens, via, declares, prepares, line: source.slice(0, node.start).split('\n').length })
  })

  // Functions here that reach a synchronous opener: other files' routes that call one
  // of them by name (a store or runtime method) open papers too.
  // A function that prepares on its way (a runtime that warms its papers) is not one.
  const reachingNames = [...functions.keys()].filter(name => reaches(name, name2 => OPENERS.has(name2))
    && !reaches(name, name2 => PREPARE_CALLS.has(name2)))

  let openerSites = 0
  walk(ast, node => {
    if (isOpenerSite(node)) openerSites += 1
  })
  return { routes, openerSites, reachingNames }
}

function serverFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : serverFiles(full)
    return entry.name.endsWith('.mjs') && !entry.name.endsWith('.test.mjs') ? [full] : []
  })
}

function main() {
  // Self-check: an undeclared opening route is caught; a declared or explicit one is not.
  {
    const fixture = `
      import { defineRoute } from '../router/index.mjs'
      function load(context, input) { return context.withReadablePaperGroupWorkset(input, x => x) }
      export const routes = [
        defineRoute('GET', /^\\/api\\/fixture\\/missing$/, ({ context, url }) => load(context, url)),
        defineRoute('GET', /^\\/api\\/fixture\\/declared$/, ({ context, url }) => load(context, url), { canonicalTargets: () => [] }),
        defineRoute('GET', /^\\/api\\/fixture\\/plain$/, ({ context }) => context.sendJson()),
      ]`
    const { routes } = analyzeSource('fixture.mjs', fixture)
    const byPattern = Object.fromEntries(routes.map(route => [route.pattern, route]))
    assert.equal(byPattern['^\\/api\\/fixture\\/missing$'].opens, true, 'fixture: a helper that opens is followed')
    assert.equal(byPattern['^\\/api\\/fixture\\/missing$'].declares, false, 'fixture: the undeclared route is caught')
    assert.equal(byPattern['^\\/api\\/fixture\\/declared$'].declares, true, 'fixture: canonicalTargets counts as declared')
    assert.equal(byPattern['^\\/api\\/fixture\\/plain$'].opens, false, 'fixture: a route that does not open is not flagged')
  }
  // Self-check: routes registered through a chain of factories (route → baseRoute →
  // defineRoute) are analysed; a factory forwarding `{ canonicalTargets }` with a
  // `= null` default declares only where its caller passes one; an opener handed
  // to a call as a value opens.
  {
    const fixture = `
      import { defineRoute } from '../router/index.mjs'
      function readSource(open, id) { return open({ paperId: id }) }
      function present({ loadCanonicalConsumption }, id) { return readSource(loadCanonicalConsumption, id) }
      function baseRoute(method, path, handle, { canonicalTargets = null } = {}) {
        return defineRoute(method, new RegExp(path), input => handle(input), { canonicalTargets })
      }
      function route(method, path, handle, options) { return baseRoute(method, path, ({ context }) => handle(context), options) }
      export const routes = [
        route('GET', \`/api/chain/missing\`, context => present(context, 'p')),
        route('GET', \`/api/chain/declared\`, context => present(context, 'p'), { canonicalTargets: () => [] }),
      ]`
    const { routes } = analyzeSource('fixture.mjs', fixture)
    const byPattern = Object.fromEntries(routes.map(route => [route.pattern, route]))
    assert.equal(routes.length, 2, 'fixture: both routes behind two factories are found')
    assert.equal(byPattern['`/api/chain/missing`'].opens, true, 'fixture: an opener passed as a value is followed')
    assert.equal(byPattern['`/api/chain/missing`'].declares, false, 'fixture: a forwarded null default is not a declaration')
    assert.equal(byPattern['`/api/chain/declared`'].declares, true, 'fixture: the caller of a forwarding factory declares')
  }

  // Names too generic to follow across files: a route calling `.load(` is not taken
  // to call some other module's load.
  // listPapers: the import-review store's and the notebook's share the name; the
  // notebook's reads publication rows only (paperAccess, BUB-497).
  const GENERIC = new Set(['load', 'read', 'get', 'open', 'run', 'handle', 'action', 'callback', 'resolve', 'current', 'present',
    'plan', 'search', 'listPapers'])
  const files = []
  for (const full of serverFiles(path.join(root, 'server'))) {
    const file = path.relative(root, full).split(path.sep).join('/')
    const source = readFileSync(full, 'utf8')
    if (source.includes('defineRoute') || [...OPENERS].some(name => source.includes(name))) files.push({ file, source })
  }
  const crossFileOpeners = new Set()
  for (const { file, source } of files) {
    for (const name of analyzeSource(file, source).reachingNames) if (!GENERIC.has(name) && !OPENERS.has(name)) crossFileOpeners.add(name)
  }

  const failures = []
  const sites = {}
  const routesByKey = new Map()
  for (const { file, source } of files) {
    const { routes, openerSites } = analyzeSource(file, source, crossFileOpeners)
    if (openerSites) sites[file] = openerSites
    // Draft routes on one draft get canonicalTargets from createDraftPaperRoutes by pattern.
    const draftById = file === 'server/draft-paper/draftPaperRoutes.mjs' && source.includes('DRAFT_BY_ID_SOURCE')
    for (const route of routes) routesByKey.set(`${file}::${route.pattern}`, route)
    for (const route of routes) {
      if (!route.opens) continue
      const key = `${file}::${route.pattern}`
      const explicitReason = EXPLICIT[key]
      if (route.declares || (draftById && route.pattern.startsWith('^\\/api\\/draft-papers\\/([^/]+)'))) continue
      if (route.prepares && explicitReason) continue
      if (NOT_OPENING[key]) continue
      if (BOUNDED[key]) continue
      failures.push(route.prepares
        ? `${file}:${route.line} ${route.pattern} prepares inside the handler but is not listed in EXPLICIT with a reason`
        : `${file}:${route.line} ${route.pattern} opens canonical papers synchronously (via ${route.via.join(', ')}) without canonicalTargets (prepare them off the main thread)`)
    }
  }
  for (const [file, count] of Object.entries(sites)) {
    const pinned = OPENER_SITES[file]
    if (!pinned) failures.push(`${file}: ${count} synchronous canonical open(s) not classified in OPENER_SITES — say how a request prepares them`)
    else if (pinned[0] !== count) failures.push(`${file}: ${count} synchronous canonical open(s), OPENER_SITES pins ${pinned[0]} — classify the change`)
  }
  for (const file of Object.keys(OPENER_SITES)) {
    if (!sites[file]) failures.push(`${file}: pinned in OPENER_SITES but has no synchronous canonical open now — remove the entry`)
  }
  // A whitelist entry must still name a route: an explicit one that opens and
  // prepares, a not-opening one that the analysis takes to open.
  for (const key of Object.keys(EXPLICIT)) {
    const route = routesByKey.get(key)
    if (!route || !route.opens || !route.prepares) failures.push(`EXPLICIT names no route that opens and prepares now: ${key} — update or remove it`)
  }
  for (const key of Object.keys(BOUNDED)) {
    const route = routesByKey.get(key)
    if (!route || !route.opens) failures.push(`BOUNDED names no route the analysis takes to open: ${key} — remove it`)
    else if (route.declares) failures.push(`${key} is BOUNDED but declares canonicalTargets: a worker prepare reads the playback unbounded — remove one`)
  }
  for (const key of Object.keys(NOT_OPENING)) {
    const route = routesByKey.get(key)
    if (!route || !route.opens) failures.push(`NOT_OPENING names no route the analysis takes to open: ${key} — remove it`)
  }

  if (failures.length) {
    console.error(`FAIL route canonical targets (${failures.length}):\n${failures.map(line => `  - ${line}`).join('\n')}`)
    process.exit(1)
  }
  console.log(`PASS route canonical targets: ${Object.values(sites).reduce((a, b) => a + b, 0)} synchronous open sites in ${Object.keys(sites).length} files classified; every opening route declares or prepares`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main()
