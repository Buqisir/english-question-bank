// Trace the longest network dependency path to the actual ready barrier.
// Timestamps pair application markers with requests and reject impossible
// edges. They never create a dependency on their own.
export function paperOpenCriticalChain({ requests, marks, timeOrigin }) {
  const unknown = new Set()
  const document = requests.find(row => row.type === 'Document')
  if (!document) return { rounds: null, chain: [], unknown: ['document'] }
  const urlOf = url => new URL(url, document.url).href
  const marked = name => marks.filter(mark => mark.name === `eqb-paper-open:${name}`)
  const ready = marked('ready-dependencies').at(-1)
  const start = marked('bootstrap-start').at(-1)
  const bootstrapped = marked('bootstrap-ready').at(-1)
  if (!ready || !start || !bootstrapped) return { rounds: null, chain: [], unknown: ['application barriers'] }

  const bootstrapRequests = requests.filter(row => ['Script', 'Stylesheet'].includes(row.type)
    && row.wall >= timeOrigin + start.startTime - 2 && row.wall <= timeOrigin + bootstrapped.startTime + 2)
  const completedBefore = (row, time) => row.done != null && row.wall + (row.done - row.sent) * 1000 <= time + 3
  const last = (url, time, complete = true) => requests.findLast(row =>
    row.url === urlOf(url) && row.wall <= time + 3 && (!complete || completedBefore(row, time)))
  const dependencies = marked('request')
  const resolve = (url, time) => {
    const found = last(url, time)
    if (!found) unknown.add(url)
    return found
  }

  const memo = new Map()
  const empty = { rounds: 0, chain: [] }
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
    } else if (path === '/api/auth/me') {
      const bootstrapEnd = timeOrigin + bootstrapped.startTime
      parents = bootstrapRequests.filter(entry => completedBefore(entry, bootstrapEnd))
      if (!parents.some(parent => parent.type === 'Script')) unknown.add('bootstrap scripts')
    } else {
      const { type, url, stack, parentRequestId } = row.initiator ?? {}
      const redirect = requests.findLast(parent => parent !== row && parent.id === row.id && parent.wall < row.wall)
      const referenced = parentRequestId && requests.findLast(parent => parent.id === parentRequestId && parent.wall < row.wall)
      const script = [url, ...(stack ?? []).map(frame => frame.url)].filter(Boolean)
        .map(candidate => last(candidate, row.wall, false)).find(parent => parent && parent !== row)
      if (redirect || referenced || script) parents = [redirect || referenced || script]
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
    const parent = longest(parents.map(visit))
    const result = { rounds: parent.rounds + weight(row), chain: [...parent.chain, row] }
    memo.set(row, result)
    return result
  }

  const roots = ready.detail?.after ?? []
  if (!roots.length) unknown.add('ready requests')
  const result = longest(roots.map(url => {
    const row = requests.findLast(entry => entry.url === urlOf(url) && entry.done != null)
    if (!row) unknown.add(url)
    return visit(row)
  }))
  // The marker is registered immediately before awaiting the font promises.
  // Include their completion up to visible via the observed request set.
  return {
    rounds: unknown.size ? null : result.rounds,
    chain: result.chain.map(row => ({ id: row.id, url: row.url })),
    unknown: [...unknown],
  }
}
