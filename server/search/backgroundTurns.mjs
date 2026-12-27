// BUB-559: who may use the main thread for a background build. Each index used to start on its
// own timer after a deploy; two or three then built at once, and what is a 190 ms step alone
// became a 450 ms stall on the two-core host. Every sliced build now takes turns here:
//  - One task has the turn. It asks again after each slice (~8 ms), so a more important task
//    takes over at the next slice, and the one it interrupted continues later where it was.
//  - Order: a task a request waits for (urgent), then BACKGROUND_TASKS from the top.
//  - No task can block the others: one that fails leaves in runSliced's `finally`; one that ran
//    longer than `limitMs` in total goes to the end of the line; one that holds the turn but has not
//    come back for it within `stuckMs` (waiting on something else) loses it until it does.
// Only main-thread work takes turns. Worker threads do not (docs/architecture/in-process-state.md).
import { setImmediate as yieldToEventLoop } from 'node:timers/promises'
import { enterBackgroundStage, logEvent, startNamed } from '../observability.mjs'

/** Every sliced background build, most important first. */
export const BACKGROUND_TASKS = Object.freeze([
  'otter-dictionary', // word lookup answers 503 until it is loaded
  'paper-facets', // similar search and /api/teaching-facets
  'similar-vectors', // similar search
  'group-search', // find questions
  'question-groups',
  'paper-vocabulary-tables', // the first paper vocabulary reads them itself until then
  'sense-assets', // pictures in dictionary entries; entries answer without them meanwhile
  'grammar-single-blank',
  'grammar-qc-queue', // the QC queue of one request
  'listening-rec',
  'search-phrases', // its own build runs for the daily check and the pending list; group-search builds it inside its steps
  'listening-edges', // where each sentence starts and stops; pages use the stored times meanwhile
])

const LIMIT_MS = 60_000
const STUCK_MS = 2_000

export function createBackgroundTurns({
  tasks = BACKGROUND_TASKS, limitMs = LIMIT_MS, stuckMs = STUCK_MS, now = () => performance.now(), log = logEvent,
  pause = yieldToEventLoop,
} = {}) {
  const tickets = new Set()
  const idleWaiters = []
  const hurried = new Set() // names hurried before their build entered
  let active = null
  let sequence = 0
  let watchdog = null
  let worked = false // a task did its last step in this event-loop turn: the next one starts in another

  // Smaller sorts first: overdue tasks last, then urgent ones first, then the list order.
  const key = ticket => [ticket.overdue ? 1 : 0, ticket.urgent ? 0 : 1, ticket.rank, ticket.sequence]
  function first() {
    let best = null
    for (const ticket of tickets) {
      if (!ticket.resume && ticket !== active) continue // not asking for the turn now
      if (!best) { best = ticket; continue }
      const [a, b] = [key(ticket), key(best)]
      const differs = a.findIndex((value, index) => value !== b[index])
      if (differs !== -1 && a[differs] < b[differs]) best = ticket
    }
    return best
  }

  function release() {
    if (!active) return
    active.usedMs += now() - active.since
    active.leaveStage()
    active = null
  }

  function give(ticket) {
    release()
    active = ticket
    clearTimeout(watchdog)
    if (!ticket) return
    ticket.since = ticket.seen = now()
    ticket.leaveStage = enterBackgroundStage(ticket.name)
    const { resume } = ticket
    ticket.resume = null
    if (worked) void pause().then(resume)
    else resume?.()
    watch()
  }

  function passOn() {
    worked = true
    void pause().then(() => { worked = false })
    give(first())
  }

  function watch() {
    clearTimeout(watchdog)
    watchdog = setTimeout(() => {
      if (!active) return
      const waiting = [...tickets].some(ticket => ticket.resume)
      if (!waiting || now() - active.seen < stuckMs) { watch(); return }
      log('background-turn-passed', { task: active.name, reason: 'stuck', heldMs: Math.round(now() - active.since) })
      const stuck = active
      release()
      give(first())
      if (active === stuck) watch()
    }, stuckMs)
    watchdog.unref?.()
  }

  function enter(name, { urgent = false } = {}) {
    const rank = tasks.indexOf(name)
    if (rank === -1) throw new Error(`Unknown background task "${name}": add it to BACKGROUND_TASKS`)
    const ticket = { name, rank, sequence: sequence += 1, urgent: urgent || hurried.has(name), overdue: false,
      usedMs: 0, since: 0, seen: 0, resume: null, leaveStage: () => {} }
    // The slice now running, by the process clock (`now` may be a test's): what a loop-stall line counts for this task.
    // A slice must not await anything but turn(): call rest() before waiting for files, or the wait counts as running
    // and the line blames this task for someone else's stall.
    // `parts` (runSliced's longest step) goes into its slow-segment line.
    let endNamed = null
    const endSlice = parts => {
      endNamed?.({ parts })
      endNamed = null
    }
    tickets.add(ticket)
    let left = false
    return {
      /** Hands the event loop back; resolves when this task may run its next slice. */
      async turn(parts = null) {
        if (left) throw new Error(`Background task "${name}" asked for a turn after leaving`)
        endSlice(parts)
        await pause()
        ticket.seen = now()
        if (active === ticket && !ticket.overdue && ticket.usedMs + now() - ticket.since > limitMs) {
          ticket.overdue = true
          log('background-turn-passed', { task: name, reason: 'limit', heldMs: Math.round(ticket.usedMs + now() - ticket.since) })
        }
        const next = first()
        if (active === ticket && (!next || next === ticket)) { endNamed = startNamed(name); return }
        await new Promise(resolve => {
          ticket.resume = resolve
          if (active === null || active === ticket) give(first())
        })
        if (!left) endNamed = startNamed(name)
      },
      /** This task now waits for something other than the main thread (files): others may run. */
      rest() {
        endSlice()
        if (active !== ticket) return
        passOn()
      },
      leave(parts = null) {
        if (left) return
        endSlice(parts)
        left = true
        tickets.delete(ticket)
        hurried.delete(name)
        ticket.resume?.()
        ticket.resume = null
        if (active === ticket) passOn()
        if (tickets.size === 0) for (const resolve of idleWaiters.splice(0)) resolve()
      },
    }
  }

  /** Resolves once no task runs or waits, or after `maxWaitMs`. */
  function idle({ maxWaitMs = 120_000 } = {}) {
    if (tickets.size === 0) return Promise.resolve()
    return new Promise(resolve => {
      idleWaiters.push(resolve)
      setTimeout(resolve, maxWaitMs).unref?.()
    })
  }

  /**
   * A request waits for this task's build: it takes over at the next slice. Before the build has
   * entered, the hurry is kept for it, unless `onlyRunning`.
   */
  function hurry(name, { onlyRunning = false } = {}) {
    if (!tasks.includes(name)) throw new Error(`Unknown background task "${name}"`)
    let found = false
    for (const ticket of tickets) {
      if (ticket.name === name) { ticket.urgent = true; found = true }
    }
    if (!found && !onlyRunning) hurried.add(name)
  }

  return { enter, hurry, idle, active: () => active?.name ?? null, waiting: () => [...tickets].filter(ticket => ticket !== active).map(ticket => ticket.name) }
}

/** The one queue of this process. */
export const backgroundTurns = createBackgroundTurns()
