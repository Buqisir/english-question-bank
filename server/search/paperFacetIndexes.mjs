// BUB-559: the two indexes behind similar search and /api/teaching-facets, built from one
// read of each paper. Before, each index read all papers inside the first request after a
// start or a publish (1.6–8.9 s in production).
//  - Rows are kept per paper under its publication (version and digest), so a publish
//    re-reads only the papers that changed. No parsed document is kept, only the rows.
//  - The build runs in slices in its own staff reader; callers share one build, and the new
//    index replaces the old one whole.
//  - The index holds staff papers too: every reader filters by its own request's
//    visibility (api.mjs getTeachingFacetIndex), so a withdrawn paper is never returned.
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { committedAssetPaths, hasPublicationRequest, publishedAssetPaths, requestPublicationReader } from '../paper-canonical/visibility.mjs'
import { drainSteps, LIBRARY_SCAN_SLICE_MS, runSliced, syncLibraryScan } from './libraryScan.mjs'
import { addRawFacets, paperRawFacets } from './similarQuestions.mjs'
import { paperTeachingFacets } from './teachingFacets.mjs'

const REWARM_QUIET_MS = 5_000
const RETRY_MS = 30_000
const TASK = 'paper-facets'

export function createPaperFacetIndexes({
  paperAssetsDir, runWithReader = null, warn = console.warn, sliceMs = LIBRARY_SCAN_SLICE_MS, rewarmQuietMs = REWARM_QUIET_MS,
}) {
  const papers = new Map() // directory name -> { key, facets, raw }
  let cache = null
  let epoch = 0
  let inflight = null
  let warmTimer = null
  let lastBuild = null

  function publicationOf(name) {
    const reader = requestPublicationReader()
    if (!reader) return { key: null, paths: publishedAssetPaths(paperAssetsDir, name, { indexed: true }) }
    const row = reader.indexedPublication(name)
    if (!row) return { key: null, paths: null }
    return {
      // A published version is sealed. A legacy asset has no digest over its analyses, so it is always re-read.
      key: row.publication_digest ? `${row.version_name}|${row.publication_digest}` : null,
      paths: () => committedAssetPaths(paperAssetsDir, name, row, true),
    }
  }

  function* buildSteps() {
    const facets = new Map()
    const merged = { questionFacetById: new Map(), paperMetaByGroupId: new Map() }
    const seen = new Set()
    const stats = { papers: 0, read: 0 }
    if (!existsSync(paperAssetsDir)) return { facets, raw: merged, stats }
    for (const entry of readdirSync(paperAssetsDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      yield
      const { key, paths: find } = publicationOf(entry.name)
      let paper = papers.get(entry.name)
      if (!paper || !key || paper.key !== key) {
        const paths = typeof find === 'function' ? find() : find
        if (!paths || !existsSync(paths.assetPath)) continue
        const documents = new Map()
        let unreadable = false
        const readJson = file => {
          try {
            if (!documents.has(file)) documents.set(file, JSON.parse(readFileSync(file, 'utf8')))
          } catch (error) { unreadable = true; throw error }
          return documents.get(file)
        }
        const source = { entryName: entry.name, ...paths, readJson }
        const raw = paperRawFacets(source)
        paper = { // rows as arrays: the values are shared with the merged index
          key, facets: [...paperTeachingFacets({ ...source, warn })],
          raw: { questionFacetById: [...raw.questionFacetById], paperMetaByGroupId: [...raw.paperMetaByGroupId] },
        }
        stats.read += 1
        if (key && !unreadable) papers.set(entry.name, paper) // a failed read is tried again next time
        else papers.delete(entry.name)
      }
      seen.add(entry.name)
      stats.papers += 1
      for (const [groupId, value] of paper.facets) facets.set(groupId, value)
      addRawFacets(merged, paper.raw)
    }
    for (const name of papers.keys()) if (!seen.has(name)) papers.delete(name)
    return { facets, raw: merged, stats }
  }

  /** Built already, or built in one go: the fallback when nobody awaited build(). */
  function current() {
    if (cache) return cache
    const built = syncLibraryScan('paper-facets', () => drainSteps(buildSteps()))
    // Without a reader only old layouts are visible: such an index must not stick.
    if (hasPublicationRequest() || !runWithReader) cache = built
    return built
  }

  /** One build at a time; a change during it starts it over, re-reading only what changed. */
  function build() {
    if (cache) return Promise.resolve(cache)
    if (!runWithReader) return Promise.resolve(current())
    inflight ??= (async () => {
      for (;;) {
        const started = epoch
        // A new reader each time: a reader remembers the publications it has looked up.
        const built = await runWithReader(() => runSliced(buildSteps(), {
          task: TASK, sliceMs, isStale: () => started !== epoch, report: stats => { lastBuild = stats },
        }))
        if (cache) return cache
        if (built && started === epoch) {
          cache = built
          return cache
        }
      }
    })().finally(() => { inflight = null })
    return inflight
  }

  function invalidate() {
    epoch += 1
    cache = null
  }

  function warm({ delayMs = 0 } = {}) {
    if (!runWithReader || cache || warmTimer) return
    warmTimer = setTimeout(() => {
      warmTimer = null
      build().catch(error => {
        warn(`[paper-facets] background build failed, retrying in ${RETRY_MS / 1000} s: ${error?.message || error}`)
        warm({ delayMs: RETRY_MS })
      })
    }, delayMs)
    warmTimer.unref?.()
  }

  /** After a publish: drop the index and rebuild once publishing has been quiet for a moment. */
  function rewarm() {
    invalidate()
    clearTimeout(warmTimer)
    warmTimer = null
    warm({ delayMs: rewarmQuietMs })
  }

  return {
    build, invalidate, rewarm, warm, task: TASK, lastBuild: () => lastBuild,
    isWarm: () => cache !== null,
    getIndex: () => current().facets,
    getRawIndex: () => current().raw,
    stats: () => cache?.stats ?? null,
  }
}

/**
 * A request's view of the facet index. Rows are checked when they are read, so a search
 * that ranks by vector checks its candidates instead of the whole library.
 */
export function visibleFacetIndex(index, isVisible) {
  const visible = id => {
    const facets = index.get(id)
    return facets !== undefined && isVisible(id, facets) ? facets : undefined
  }
  return {
    get: visible,
    has: id => visible(id) !== undefined,
    * [Symbol.iterator]() {
      for (const row of index) if (isVisible(row[0], row[1])) yield row
    },
  }
}
