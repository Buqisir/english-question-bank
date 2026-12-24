// Which browser page checks `scripts/ship-main.mjs` must run locally for a change (BUB-486).
// Owner 2026-12-11：碰到改动页面的浏览器检查，即使平时「留给 CI」，本地也必须跑，不靠人记。
// 起因：12-10/11 两次 main 红灯本地都没拦住——新首页改了个人空间地址，旧检查按老地址找 PDF 柜；
// 词典第二档首页取分档表 503 时没读完响应，verify-a3-imposition / verify-reorder-suggest 的
// networkidle 超时。这些检查要么超过 120 s 被留给 CI，要么只写在 verify.yml 的 e2e-seams 里，
// ship-main 根本不挑。
//
// A page check is a verification script that drives the app in a browser (it launches the browser
// and navigates a page, itself or through a scripts/lib helper). It is
// required for a change when, by a static walk of the import graph:
//   app      the change is in the app shell (main.tsx, App.tsx, AuthGate and their static imports,
//            index.html, Vite config, app package files): every page check;
//            or in a lazily loaded page: the checks that visit one of that page's views;
//   api      a server file reaches a route module (server/**/defineRoute) through its importers:
//            the app files that call those routes' URL prefixes count as changed (then as above),
//            plus the page checks that name such a prefix themselves;
//   direct   the check is the changed file, names it, imports it (also through scripts/lib), or
//            mounts it through Vite as '/src/...';
//   unmapped a file under app/, server/, shared/ or data/ that the import graph cannot reach
//            (runtime data, other loaders) and that is not a test or doc: every page check.
//            Other top-level trees (schemas/, prompts/, test-fixtures/, design/, docs/) feed import
//            tooling, tests or docs, not pages, and pick page checks only through `direct`.
// Whenever a step cannot be resolved (a page with no recognisable view, a server file used by
// api.mjs itself, an unknown app entry), it falls back to every page check and says why.
// Prior art and why this shape: docs in BUB-486 (Nx affected / Bazel rdeps / Jest
// --findRelatedTests / Playwright --only-changed / coverage-based test impact analysis).

import path from 'node:path'

export const APP_ENTRY = 'app/src/main.tsx'
export const APP_SHELL_ENTRIES = ['app/src/main.tsx', 'app/src/App.tsx', 'app/src/auth/AuthGate.tsx']
export const SERVER_ENTRY = 'server/api.mjs'
// App files that are not modules but shape every page.
const APP_GLOBAL = /^app\/(?:index\.html|vite\.config\.[cm]?[jt]s|package\.json|pnpm-lock\.yaml|tsconfig[\w.]*\.json|paperContractBrowserPlugin\.ts|public\/)/u
// '/api/x/…' in strings and fetch calls, and /^\/api\/x\/…/ in route regexes.
const URL_PREFIX = /(?:^|[^\w/\\])\\?\/(api|paper-assets|user-space)\\?\/([a-z0-9][a-z0-9-]*)/gu
// Spelled apart so this module (and verifiers importing it) is not itself taken for a page check.
const NAVIGATES = new RegExp(['\\.go', 'to\\('].join(''), 'u')
const BROWSER = new RegExp(['\\b(?:play', 'wright|chro', 'mium)\\b'].join(''), 'u')
// Files that cannot change what a page does at runtime.
const TEST_OR_DOC = /(?:\.test\.[cm]?[jt]sx?|\.spec\.[cm]?[jt]sx?|\.md)$|\/__tests__\//u
const RESOLVE_SUFFIXES = ['', '.ts', '.tsx', '.mjs', '.js', '.jsx', '.mts', '/index.ts', '/index.tsx', '/index.mjs', '/index.js']

// import x from './a' | export … from './a' | import './a.css' | import('./a')
export function importSpecifiers(source) {
  const fixed = new Set()
  const lazy = new Set()
  for (const match of source.matchAll(/(?:^|[;\s}])(?:import|export)\s+(type\s+)?[^'"`;]*?\sfrom\s*['"]([^'"]+)['"]/gu)) {
    if (!match[1]) fixed.add(match[2])
  }
  for (const match of source.matchAll(/(?:^|[;\s])import\s*['"]([^'"]+)['"]/gu)) fixed.add(match[1])
  for (const match of source.matchAll(/\bimport\(\s*['"]([^'"]+)['"]\s*\)/gu)) lazy.add(match[1])
  // CSS @import, and modules started as workers: new Worker(new URL('./x.mjs', import.meta.url)).
  for (const match of source.matchAll(/@import\s+(?:url\(\s*)?['"]([^'"]+)['"]/gu)) fixed.add(match[1])
  for (const match of source.matchAll(/\bnew\s+URL\(\s*['"](\.{1,2}\/[^'"]+)['"]\s*,\s*import\.meta\.url\s*\)/gu)) lazy.add(match[1])
  return { fixed: [...fixed], lazy: [...lazy] }
}

export function createImportGraph({ exists, readSource }) {
  const cache = new Map()
  const resolve = (from, specifier) => {
    if (!specifier.startsWith('.')) return null
    const base = path.posix.normalize(path.posix.join(path.posix.dirname(from), specifier))
    const stripped = base.replace(/\.(?:js|jsx|mjs)$/u, '')
    for (const candidate of [...RESOLVE_SUFFIXES.map((suffix) => base + suffix), ...RESOLVE_SUFFIXES.map((suffix) => stripped + suffix)]) {
      if (exists(candidate)) return candidate
    }
    return null
  }
  const edges = (file) => {
    if (!cache.has(file)) {
      const source = readSource(file)
      if (source === null) cache.set(file, { fixed: [], lazy: [] })
      else {
        const { fixed, lazy } = importSpecifiers(source)
        cache.set(file, {
          fixed: fixed.map((spec) => resolve(file, spec)).filter(Boolean),
          lazy: lazy.map((spec) => resolve(file, spec)).filter(Boolean),
        })
      }
    }
    return cache.get(file)
  }
  const closure = (roots, { followLazy = true, stop = new Set() } = {}) => {
    const seen = new Set()
    const queue = [...roots]
    while (queue.length) {
      const file = queue.pop()
      if (seen.has(file) || stop.has(file)) continue
      seen.add(file)
      const next = edges(file)
      queue.push(...next.fixed, ...(followLazy ? next.lazy : []))
    }
    return seen
  }
  return { edges, closure, resolve }
}

// Views a page check opens: `view=<name>` in its URLs; a goto without view= means the home view.
export function visitedViews(source) {
  const views = new Set()
  for (const match of source.matchAll(/[?&]view=([a-z][a-z0-9-]*)/gu)) views.add(match[1])
  for (const match of source.matchAll(/\bview:\s*['"]([a-z][a-z0-9-]*)['"]/gu)) views.add(match[1])
  for (const line of source.split('\n')) {
    if (NAVIGATES.test(line) && !/view=/u.test(line)) views.add('home')
  }
  return views
}

// The views that render each lazily loaded page, read from the file that imports it.
// Returns Map<pageFile, Set<view> | null>; null = could not tell (callers fall back to all).
export function pageViews({ importer, source, graph }) {
  const result = new Map()
  const lines = source.split('\n')
  // The view condition of the block that encloses a line: walk up, counting braces, to each
  // enclosing opener (`if (view === 'x') {`). Same-line `view === 'x' && <Page` counts too.
  const viewOf = (text) => [...text.matchAll(/\bview\s*===\s*['"]([a-z][a-z0-9-]*)['"]/gu)].map((match) => match[1])
  const viewsNear = (lineIndex) => {
    const own = viewOf(lines[lineIndex])
    if (own.length) return own
    let balance = 0
    for (let index = lineIndex - 1; index >= Math.max(0, lineIndex - 80); index -= 1) {
      const text = lines[index]
      balance += (text.match(/\}/gu)?.length ?? 0) - (text.match(/\{/gu)?.length ?? 0)
      if (balance < 0) {
        const found = viewOf(text)
        if (found.length) return found
        if (/^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\b|=>\s*\{\s*$/u.test(text)) return null
        balance = 0
      }
    }
    return null
  }
  const add = (page, views) => {
    if (!result.has(page)) result.set(page, new Set())
    if (views === null || result.get(page) === null) result.set(page, null)
    else for (const view of views) result.get(page).add(view)
  }
  for (const [index, line] of lines.entries()) {
    for (const match of line.matchAll(/\bimport\(\s*['"]([^'"]+)['"]\s*\)/gu)) {
      const page = graph.resolve(importer, match[1])
      if (!page) continue
      // const Name = lazy(() => import('./page')) : the views are where <Name is rendered.
      const lazyName = /\bconst\s+([A-Z][\w$]*)\s*=\s*lazy\(/u.exec(line)?.[1]
      if (lazyName) {
        const uses = lines.flatMap((text, at) => (new RegExp(`<${lazyName}\\b`, 'u').test(text) ? [at] : []))
        if (uses.length === 0) add(page, null)
        for (const at of uses) add(page, viewsNear(at))
      } else {
        add(page, viewsNear(index))
      }
    }
  }
  return result
}

// The source names this repo path as a whole path (not the tail of a longer one, e.g. README.md
// inside scripts/README.md).
function namesPath(source, file) {
  const escaped = file.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
  return new RegExp(`(?<![\\w./-])${escaped}(?![\\w-])`, 'u').test(source)
}

function urlPrefixes(source) {
  return new Set([...source.matchAll(URL_PREFIX)].map((match) => `/${match[1]}/${match[2]}`))
}

export function selectPageChecks({ changedFiles, candidates, exists, readSource, listFiles }) {
  const graph = createImportGraph({ exists, readSource })
  const sources = new Map(candidates.map((script) => [script, readSource(script) ?? '']))
  // Page checks: drive a browser to a URL, directly or through a scripts/lib helper they import.
  const pageChecks = candidates.filter((script) => {
    const own = [...graph.closure([script], { followLazy: true })]
      .filter((file) => file === script || file.startsWith('scripts/lib/')).map((file) => readSource(file) ?? '')
    return own.some((text) => NAVIGATES.test(text)) && own.some((text) => BROWSER.test(text))
  })
  const required = new Map()
  const notes = []
  const add = (script, reason) => {
    if (!required.has(script)) required.set(script, new Set())
    required.get(script).add(reason)
  }
  const all = (reason) => { for (const script of pageChecks) add(script, reason) }

  // direct: the check is changed, names a changed file, or imports one.
  for (const script of pageChecks) {
    // Checks that mount app modules through Vite name them as '/src/...': root those in app/src.
    const mounted = [...sources.get(script).matchAll(/['"`]\/src\/([\w./-]+)/gu)]
      .map((match) => graph.resolve('app/index.html', `./src/${match[1]}`)).filter(Boolean)
    const reach = graph.closure([script, ...mounted], { followLazy: true })
    if (changedFiles.some((file) => file === script || reach.has(file) || namesPath(sources.get(script), file))) add(script, 'direct')
  }

  // App shell and pages.
  const shell = new Set()
  for (const entry of APP_SHELL_ENTRIES) for (const file of graph.closure([entry], { followLazy: false })) shell.add(file)
  const pages = new Map()
  for (const importer of [APP_ENTRY, 'app/src/App.tsx']) {
    for (const [page, views] of pageViews({ importer, source: readSource(importer) ?? '', graph })) {
      if (shell.has(page)) continue
      const previous = pages.get(page)
      pages.set(page, previous === null || views === null ? null : new Set([...(previous ?? []), ...views]))
    }
  }
  const pageClosures = [...pages.entries()].map(([page, views]) => ({
    page, views, files: graph.closure([page], { followLazy: true, stop: shell }),
  }))
  const appReachable = graph.closure([APP_ENTRY], { followLazy: true })
  const viewsOf = new Map(pageChecks.map((script) => [script, visitedViews(sources.get(script))]))

  const appChange = (file, why) => {
    if (APP_GLOBAL.test(file) || shell.has(file)) {
      all(`app-shell:${why}`)
      notes.push(`${why} 在应用外壳里（每个页面都加载），挑全部页面检查`)
      return
    }
    if (!appReachable.has(file)) {
      if (!file.startsWith('shared/') && !TEST_OR_DOC.test(file)) {
        all(`unmapped:${why}`)
        notes.push(`${why} 从应用入口的导入图走不到（可能是运行时读的数据或别的加载方式），保守挑全部页面检查`)
      }
      return
    }
    for (const { page, views, files } of pageClosures) {
      if (!files.has(file)) continue
      if (views === null) {
        all(`app-page:${why}`)
        notes.push(`${why} 属于 ${page}，认不出它对应哪个 view，保守挑全部页面检查`)
        continue
      }
      for (const [script, visited] of viewsOf) {
        if ([...views].some((view) => visited.has(view))) add(script, `app-page:${why}`)
      }
    }
  }

  // Route modules and their URL prefixes.
  const serverFiles = listFiles('server').filter((file) => /\.m?js$/u.test(file) && !file.includes('/node_modules/'))
  const isRouteModule = (file) => file !== SERVER_ENTRY && !file.startsWith('server/router/')
    && /\bdefineRoute\(/u.test(readSource(file) ?? '')
  const importers = new Map()
  for (const file of serverFiles) {
    const { fixed, lazy } = graph.edges(file)
    for (const target of [...fixed, ...lazy]) {
      if (!importers.has(target)) importers.set(target, new Set())
      importers.get(target).add(file)
    }
  }
  const serverReachable = graph.closure([SERVER_ENTRY], { followLazy: true })
  const appSources = [...appReachable].filter((file) => file.startsWith('app/src/'))
  const serverChange = (file) => {
    if (!serverReachable.has(file)) {
      if (!file.startsWith('shared/') && !TEST_OR_DOC.test(file)) {
        all(`unmapped:${file}`)
        notes.push(`${file} 从 API 入口的导入图走不到（可能是运行时读的数据或别的加载方式），保守挑全部页面检查`)
      }
      return
    }
    if (file === SERVER_ENTRY) {
      all(`api:${file}`)
      notes.push(`${file} 是 API 入口，挑全部页面检查`)
      return
    }
    // Walk up importers; stop at route modules. Reaching api.mjs without one = shared core.
    const routes = new Set()
    let core = false
    const seen = new Set()
    const queue = [file]
    while (queue.length) {
      const current = queue.pop()
      if (seen.has(current)) continue
      seen.add(current)
      if (isRouteModule(current)) { routes.add(current); continue }
      for (const importer of importers.get(current) ?? []) {
        if (importer === SERVER_ENTRY) core = true
        else queue.push(importer)
      }
    }
    if (core || routes.size === 0) {
      all(`api:${file}`)
      notes.push(`${file} 被 API 入口直接用到（不只经过某个路由模块），挑全部页面检查`)
      return
    }
    const prefixes = new Set()
    for (const route of routes) for (const prefix of urlPrefixes(readSource(route) ?? '')) prefixes.add(prefix)
    if (prefixes.size === 0) {
      all(`api:${file}`)
      notes.push(`${file} 经过的路由模块里认不出地址前缀，挑全部页面检查`)
      return
    }
    notes.push(`${file} → 路由 ${[...routes].join(', ')} → ${[...prefixes].join(', ')}`)
    for (const [script, source] of sources) {
      if (pageChecks.includes(script) && [...prefixes].some((prefix) => source.includes(prefix))) add(script, `api:${file}`)
    }
    for (const appFile of appSources) {
      const text = readSource(appFile) ?? ''
      if ([...prefixes].some((prefix) => text.includes(prefix))) appChange(appFile, `${file}→${appFile}`)
    }
  }

  for (const file of changedFiles) {
    if (file.startsWith('app/')) appChange(file, file)
    // data/ is read by the server at runtime (readFileSync, new URL, built paths): mapped through its
    // route when the graph reaches it, otherwise every page check.
    else if (file.startsWith('server/') || file.startsWith('data/')) serverChange(file)
    else if (file.startsWith('shared/')) {
      // Shared code is used by both sides; unreached from both = unknown loader, so run all.
      appChange(file, file)
      serverChange(file)
      if (!appReachable.has(file) && !serverReachable.has(file) && !TEST_OR_DOC.test(file)) {
        all(`unmapped:${file}`)
        notes.push(`${file} 应用和 API 的导入图都走不到，保守挑全部页面检查`)
      }
    }
  }
  return {
    pageChecks,
    required: Object.fromEntries([...required].map(([script, why]) => [script, [...why].sort()])),
    notes: [...new Set(notes)],
  }
}

// The e2e seam scripts that verify.yml runs directly (`run: node scripts/<name>.mjs`) outside
// verify-ci's registered list.
export function workflowSeamScripts(workflowSource) {
  return [...new Set([...workflowSource.matchAll(/^\s*run:\s*node\s+(scripts\/(?:verify|smoke)-[\w.-]+\.mjs)\s*$/gmu)].map((match) => match[1]))]
}
