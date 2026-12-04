import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

// The production Vite preload helper makes every mapped prerequisite a
// direct request from the entry, even when it is a transitive module import.
export function readPaperOpenBootstrap(dist) {
  const index = path.join(dist, 'index.html')
  if (!existsSync(index)) return null
  const html = readFileSync(index, 'utf8')
  const scripts = [...html.matchAll(/<script\b[^>]*\bsrc="(\/assets\/index-[\w-]+\.js)"/g)]
  if (scripts.length !== 1) return null
  const entry = scripts[0][1]
  const entryFile = path.join(dist, entry.slice(1))
  if (!existsSync(entryFile)) return null
  const source = readFileSync(entryFile, 'utf8')
  const map = source.match(/\.f\s*=\s*\[\s*((?:"assets\/[\w.-]+"\s*,?\s*)+)\]/)
  if (!map || !source.includes('modulepreload')) return null
  const assets = [...map[1].matchAll(/"(assets\/[\w.-]+)"/g)].map(match => match[1])
  const views = new Map()
  for (const match of source.matchAll(/import\((["'`])(\.\/(App|AuthGate)-[\w-]+\.js)\1\)/g)) {
    const tail = source.slice(match.index + match[0].length)
    const preload = tail.match(/^(?:(?!import\()[^;]){0,120}?__vite__mapDeps\(\[([\d,\s]+)\]\)/)
    if (!preload) continue
    const urls = preload[1].split(',').filter(part => part.trim()).map(index => assets[Number(index)])
    const chunk = 'assets/' + match[2].slice(2)
    if (!urls.includes(chunk) || urls.some(url => !url || !existsSync(path.join(dist, url)))) return null
    const previous = views.get(match[3])
    const paths = urls.map(url => '/' + url)
    if (previous && JSON.stringify(previous) !== JSON.stringify(paths)) return null
    views.set(match[3], paths)
  }
  if (!views.has('App') || !views.has('AuthGate')) return null
  return { entry, paths: [...new Set([...views.get('App'), ...views.get('AuthGate')])] }
}

// Trace the longest network dependency path to the actual ready barrier.
// Timestamps pair application markers with requests and reject impossible
// edges. They never create a dependency on their own.
export function paperOpenCriticalChain({ requests, marks, timeOrigin, bootstrap }) {
  const unknown = new Set()
  const document = requests.find(row => row.type === 'Document')
  if (!document) return { rounds: null, chain: [], unknown: ['document'] }
  const urlOf = url => new URL(url, document.url).href
  const marked = name => marks.filter(mark => mark.name === `eqb-paper-open:${name}`)
  const ready = marked('ready-dependencies').at(-1)
  const start = marked('bootstrap-start').at(-1)
  const bootstrapped = marked('bootstrap-ready').at(-1)
  if (!ready || !start || !bootstrapped) return { rounds: null, chain: [], unknown: ['application barriers'] }

  const completedBefore = (row, time) => row.done != null && row.wall + (row.done - row.sent) * 1000 <= time + 3
  const last = (url, time, complete = true) => requests.findLast(row =>
    row.url === urlOf(url) && row.wall <= time + 3 && (!complete || completedBefore(row, time)))
  const dependencies = marked('request')
  const startTime = timeOrigin + start.startTime
  const bootstrapEnd = timeOrigin + bootstrapped.startTime
  const sameDocument = row => row.loaderId === document.loaderId && row.frameId === document.frameId
  const registeredModules = new Set(bootstrap?.paths.map(urlOf))
  let entry
  if (bootstrap) {
    const entries = requests.filter(row => row.url === urlOf(bootstrap.entry) && sameDocument(row)
      && row.type === 'Script' && row.initiator?.type === 'parser' && completedBefore(row, startTime))
    if (entries.length === 1) entry = entries[0]
    else unknown.add('bootstrap entry')
  } else if (bootstrap === null) {
    unknown.add('bootstrap dependency manifest')
  }
  const inBootstrap = row => sameDocument(row) && row.wall >= startTime - 2 && row.wall <= bootstrapEnd + 2
  const resolve = (url, time) => {
    const found = last(url, time)
    if (!found) unknown.add(url)
    return found
  }

  const memo = new Map()
  const empty = { rounds: 0, chain: [] }
  let bootstrapPath = empty
  const afterBootstrap = []
  const weight = row => Number(!row.cache || row.wireStatus === 304)
  const longest = paths => paths.reduce((best, candidate) => candidate.rounds > best.rounds
    || (candidate.rounds === best.rounds && candidate.chain.length > best.chain.length) ? candidate : best, empty)
  function visit(row) {
    if (!row) return empty
    if (row === document) return { rounds: weight(row), chain: [row] }
    if (memo.has(row)) return memo.get(row)
    memo.set(row, empty)
    const path = new URL(row.url).pathname
    const explicit = dependencies.findLast(mark => mark.detail?.url && urlOf(mark.detail.url) === row.url
      && timeOrigin + mark.startTime <= row.wall + 2)
    let parents
    if (explicit) {
      parents = explicit.detail.after.map(url => resolve(url, row.wall))
    } else {
      const { type, url, stack, parentRequestId } = row.initiator ?? {}
      const redirect = requests.findLast(parent => parent !== row && parent.id === row.id && parent.wall < row.wall)
      const referenced = parentRequestId && requests.findLast(parent => parent.id === parentRequestId && parent.wall < row.wall)
      const script = [url, ...(stack ?? []).map(frame => frame.url)].filter(Boolean)
        .map(candidate => last(candidate, row.wall, false)).find(parent => parent && parent !== row)
      if (redirect || referenced || script) parents = [redirect || referenced || script]
      else if (entry && type === 'script' && url === 'about:client' && inBootstrap(row)
        && registeredModules.has(row.url) && completedBefore(entry, row.wall)) parents = [entry]
      else if (type === 'parser' || type === 'preload') parents = [document]
      else {
        unknown.add(row.url)
        parents = []
      }
    }
    // Repeat fetches of a required font are sequential only when completion of
    // the prior fetch precedes the second fetch. The loader retries exact URLs.
    if (/\.(woff2|otf)$/.test(path)) {
      const previous = requests.findLast(parent => parent !== row && parent.url === row.url
        && parent.wall < row.wall && completedBefore(parent, row.wall))
      if (previous) parents = [...parents, previous]
    }
    const paths = parents.map(visit)
    if (explicit?.detail.afterBootstrap) {
      if (!bootstrap || !entry || row.wall < bootstrapEnd) unknown.add('bootstrap before ' + row.url)
      else {
        paths.push(bootstrapPath)
        afterBootstrap.push({ id: row.id, url: row.url, after: explicit.detail.after })
      }
    }
    const parent = longest(paths)
    const result = { rounds: parent.rounds + weight(row), chain: [...parent.chain, row] }
    memo.set(row, result)
    return result
  }

  // The view's imports and auth/open are independent prerequisites to the
  // same ready barrier. Import completion is not an ancestor of auth.
  const bootstrapPaths = []
  if (bootstrap) {
    bootstrapPaths.push(visit(entry))
    for (const url of registeredModules) {
      const rows = requests.filter(row => row.url === url && inBootstrap(row)
        && ['Script', 'Stylesheet'].includes(row.type) && completedBefore(row, bootstrapEnd))
      if (rows.length === 1) bootstrapPaths.push(visit(rows[0]))
      else unknown.add(url)
    }
    bootstrapPath = longest(bootstrapPaths)
  }
  const roots = ready.detail?.after ?? []
  if (!roots.length) unknown.add('ready requests')
  const readyPaths = roots.map(url => {
    const row = requests.findLast(entry => entry.url === urlOf(url) && entry.done != null)
    if (!row) unknown.add(url)
    return visit(row)
  })
  if (bootstrap) {
    for (const row of requests.filter(row => row.type === 'Script' && inBootstrap(row)
      && row.url !== urlOf(bootstrap.entry) && !registeredModules.has(row.url) && !memo.has(row))) {
      // A parent in CDP proves who sent the request, but not that App awaited it.
      unknown.add(row.url)
    }
  }
  const result = longest([...readyPaths, bootstrapPath])
  // The marker is registered immediately before awaiting the font promises.
  // Include their completion up to visible via the observed request set.
  return {
    rounds: unknown.size ? null : result.rounds,
    chain: result.chain.map(row => ({ id: row.id, url: row.url })),
    unknown: [...unknown],
    ...(bootstrap && { bootstrap: {
      entry: bootstrap.entry,
      requiredPaths: bootstrap.paths,
      observedChain: bootstrapPath.chain.map(row => ({ id: row.id, url: row.url })),
      dependents: afterBootstrap,
    } }),
  }
}
