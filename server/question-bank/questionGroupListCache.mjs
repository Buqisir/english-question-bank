// BUB-477 (2026-12-11): GET /api/question-groups builds ~2.4k cards (~5 MB) on the API
// main thread; production logged 1.2–5 s of select + 0.4–1 s of availability per call,
// and the app loads the full list on every visit. The list is the same for every reader
// of one visibility class until the bank changes, so it is built once per bank state.
//
// What is cached: the cards built with an empty draft context. The only per-user part,
// the draft button state, is applied per request (personalizeQuestionGroupCards).
// What invalidates: any write to the bank database (see stateToken), or clear(), which
// the API calls after each publish. The other inputs (paper-asset versions, analysis
// availability) only change with a publish; analysis availability is itself cached
// until a publish. With the bank unchanged an entry never expires: rebuilding the
// same list would only block the event loop again.
import { closeSync, openSync, readSync, statSync } from 'node:fs'

export function createQuestionGroupListCache({ files, maxEntries = 2 }) {
  const entries = new Map()

  // Size, mtime and inode of each file, plus SQLite header bytes that every write bumps
  // even inside one mtime tick (see changeCounter).
  function stateToken() {
    return files.map(file => {
      try {
        const stat = statSync(file, { bigint: true })
        return `${stat.ino}:${stat.size}:${stat.mtimeNs}:${changeCounter(file)}`
      } catch (error) {
        if (error?.code === 'ENOENT') return 'none'
        throw error
      }
    }).join('|')
  }

  const building = new Map()
  let generation = 0
  let builds = 0

  /**
   * compute is async (the API builds in slices). One build per key at a time: a read
   * that arrives during it waits and gets the same result (built: false).
   * @returns {Promise<{ value: any, hit: boolean, built: boolean, meta: any }>}
   */
  async function readAsync(key, compute) {
    // Taken before building: a write during the build leaves this entry already outdated.
    const token = stateToken()
    const entry = entries.get(key)
    if (entry && entry.token === token) return { value: entry.value, hit: true, built: false, meta: entry.meta }
    const running = building.get(key)
    if (running && running.token === token) return { ...(await running.promise), hit: false, built: false }
    const started = generation
    const sequence = ++builds
    const promise = (async () => {
      const { value, meta = null } = await compute()
      // A clear() during the build (a publish) means the result may already be out of date;
      // a build that started later and finished first already holds the newer state.
      if (generation === started && !(entries.get(key)?.sequence > sequence)) {
        entries.delete(key)
        entries.set(key, { token, value, meta, sequence })
        while (entries.size > maxEntries) entries.delete(entries.keys().next().value)
      }
      return { value, meta }
    })()
    const build = { token, promise }
    building.set(key, build)
    try {
      return { ...(await promise), hit: false, built: true }
    } finally {
      if (building.get(key) === build) building.delete(key)
    }
  }

  function clear() {
    generation += 1
    entries.clear()
    building.clear()
  }

  return { readAsync, clear, size: () => entries.size }
}

// Main file: change counter (bytes 24–27). WAL file: checkpoint sequence and salts
// (bytes 12–23), which change when a checkpoint restarts the WAL at the same size.
function changeCounter(file) {
  const [start, end] = file.endsWith('-wal') ? [12, 24] : [24, 28]
  const fd = openSync(file, 'r')
  try {
    const header = Buffer.alloc(end)
    return readSync(fd, header, 0, end, 0) === end ? header.subarray(start, end).toString('hex') : ''
  } finally { closeSync(fd) }
}

// Same result as building the cards with this draft context (buildDraftButtonState):
// a group in the current draft reads in_current_draft and cannot be added again.
export function personalizeQuestionGroupCards(cards, draftContext) {
  const draftId = draftContext?.currentDraftPaperId ?? null
  const inDraft = draftContext?.groupIds ?? new Set()
  if (draftId === null && inDraft.size === 0) return cards
  return cards.map(card => inDraft.has(card.id)
    ? { ...card, draftPaperButtonState: 'in_current_draft', canAddToDraftPaper: false, currentDraftPaperId: draftId }
    : { ...card, currentDraftPaperId: draftId })
}
