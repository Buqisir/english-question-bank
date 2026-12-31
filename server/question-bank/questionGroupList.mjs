// 整库题组列表：缓存、分片重建和预热。
import { logEvent, mainThreadReadBytes } from '../observability.mjs'
import {
  withPublicationReader, requestPublicationActorIsStaff, requestStaffReadMarked, markRequestStaffRead,
  withBankPublicationSnapshotAsync,
} from '../paper-canonical/visibility.mjs'
import { backgroundTurns } from '../search/backgroundTurns.mjs'
import { recordServerPhase, timeServerPhase } from '../serverTiming.mjs'
import { createQuestionGroupListCache, personalizeQuestionGroupCards } from './questionGroupListCache.mjs'
import { dbPath, openDatabase } from '../user-data/bankDatabase.mjs'
import { paperSurfaceAnalysisAvailability, SIMILAR_VECTOR_BUILD_ACTOR } from '../search/libraryStores.mjs'
import { makeGroupWorkset, withQuestionGroupWorkset } from './printReady.mjs'
import {
  EMPTY_DRAFT_CONTEXT, questionGroupCardSteps, drainSteps, canonicalPaperAvailabilitySteps,
} from './questionGroupCards.mjs'
import { getDraftSearchContext } from '../draft-paper/currentDraftStore.mjs'

// BUB-477: the full list is built once per bank state and visibility class (see the module).
export const questionGroupListCache = createQuestionGroupListCache({ files: [dbPath, `${dbPath}-wal`] })

// Needs a publication-request context: the actor picks the class, the response gets the staff mark.
// A miss builds in slices (BUB-487); a request that arrives during that build waits for it.
async function readCachedQuestionGroupList(stats = {}, { urgent = false } = {}) {
  const staff = requestPublicationActorIsStaff()
  const result = await questionGroupListCache.readAsync(staff ? 'staff' : 'reader', async () => {
    let cards
    // A sliced build that runs past the limit gives up and releases its read transaction.
    // A busy event loop is the usual cause, so try slicing once more before the one-piece build.
    for (let attempt = 1; !cards; attempt++) {
      try {
        cards = attempt <= 2 ? await buildFullQuestionGroupListSliced(stats, { urgent }) : buildQuestionGroupList(EMPTY_DRAFT_CONTEXT, {})
      } catch (error) {
        if (error?.code !== 'QUESTION_GROUP_BUILD_TIMEOUT') throw error
        logEvent('question-groups-sliced-timeout', { attempt, slices: stats.slices, maxSliceMs: Math.round(stats.maxSliceMs) })
      }
    }
    return { value: cards, meta: { staffRead: requestStaffReadMarked() } }
  })
  if (!result.built && result.meta?.staffRead) markRequestStaffRead()
  return result
}

export async function listQuestionGroups(userId, { year, month } = {}) {
  const draftContext = timeServerPhase('qg_draft', () => getDraftSearchContext(userId))
  // Filtered lists are a different, smaller product: bank rows of that date only, no
  // paper-asset-only cards. No app page asks for them; they stay uncached.
  if (year !== undefined || month !== undefined) return buildQuestionGroupList(draftContext, { year, month })
  const reading = readCachedQuestionGroupList({}, { urgent: true })
  backgroundTurns.hurry('question-groups', { onlyRunning: true }) // or it waits for a build already under way
  const { value, hit, built } = await reading
  recordServerPhase(hit ? 'qg_cache_hit' : built ? 'qg_cache_miss' : 'qg_cache_wait', 0)
  return personalizeQuestionGroupCards(value, draftContext)
}

// After a publish (and at startup), both lists are rebuilt once things go quiet, so the
// first visitor does not pay for it. The log line carries each build's wall time and its
// longest slice on the main thread.
const QUESTION_GROUP_PREWARM_QUIET_MS = 30_000
const QUESTION_GROUP_READER_ACTOR = Object.freeze({ session: Object.freeze({ role: 'member', accountKind: 'human' }) })
let questionGroupPrewarmTimer = null
export function scheduleQuestionGroupListPrewarm(delayMs = QUESTION_GROUP_PREWARM_QUIET_MS) {
  clearTimeout(questionGroupPrewarmTimer)
  questionGroupPrewarmTimer = setTimeout(async () => {
    questionGroupPrewarmTimer = null
    const report = {}
    for (const [name, actor] of [['staff', SIMILAR_VECTOR_BUILD_ACTOR], ['reader', QUESTION_GROUP_READER_ACTOR]]) {
      const response = { value: undefined, setHeader(_name, value) { this.value = value }, getHeader() { return this.value } }
      const started = performance.now()
      const stats = {}
      try {
        const { hit } = await withPublicationReader(actor, () => openDatabase({ readOnly: true }), response,
          () => readCachedQuestionGroupList(stats))
        report[name] = hit ? 'hit' : { ms: Math.round(performance.now() - started), maxSliceMs: Math.round(stats.maxSliceMs ?? 0),
          slices: stats.slices ?? 0, maxStep: stats.maxStep, ...(stats.unsliced && { unsliced: 'journal_mode is not wal' }) }
      } catch (error) {
        report[name] = `failed: ${error?.message || error}`
      }
    }
    logEvent('question-groups-prewarm', report)
  }, delayMs)
  questionGroupPrewarmTimer.unref?.()
}

// Longest stretch the full-list build holds the event loop before yielding.
const QUESTION_GROUP_BUILD_LIMIT_MS = 30_000
const QUESTION_GROUP_SLICE_MS = process.env.QUESTION_BANK_QUESTION_GROUPS_SLICE_MS === undefined
  ? 8 : Number(process.env.QUESTION_BANK_QUESTION_GROUPS_SLICE_MS) // tests set 0: yield at every step

function questionGroupListWhere({ year, month }) {
  const clauses = []
  const params = []
  if (year !== undefined) { clauses.push('s.year = ?'); params.push(year) }
  if (month !== undefined) { clauses.push('s.month = ?'); params.push(month) }
  const where = clauses.length ? `WHERE id IN (
    SELECT qg.id FROM question_groups qg
    JOIN passages p ON p.id = qg.passage_id JOIN sources s ON s.id = p.source_id
    WHERE ${clauses.join(' AND ')})` : ''
  return { where, params }
}

// The list as one sequence of steps; the synchronous and the sliced build both run it.
// Phases (BUB-481) count only the time spent in each part, not the yields in between.
function* questionGroupListSteps(db, workset, draftContext, { where, params }) {
  const spent = { qg_select: 0, qg_availability: 0 }
  function* timed(phase, steps) {
    let started = performance.now()
    for (;;) {
      const { done, value } = steps.next()
      spent[phase] += performance.now() - started
      if (done) return value
      yield value
      started = performance.now()
    }
  }
  // Warm the paper-analysis scan in steps first; after a publish it reads every paper.
  // This build keeps that one result: a publish meanwhile clears the list cache, so the next list is built anew.
  const paperAnalysis = where ? undefined : yield* timed('qg_select', paperSurfaceAnalysisAvailability.getByGroupIdSteps())
  const cards = yield* timed('qg_select', questionGroupCardSteps(db, workset, where, params, draftContext, paperAnalysis))
  const listed = yield* timed('qg_availability', canonicalPaperAvailabilitySteps(db, cards, draftContext, !where, null, null, paperAnalysis))
  for (const [phase, ms] of Object.entries(spent)) recordServerPhase(phase, ms)
  return listed.sort((a, b) => (b.year - a.year) || ((b.month ?? 0) - (a.month ?? 0)))
}

function buildQuestionGroupList(draftContext, date) {
  const db = openDatabase()
  try {
    return withQuestionGroupWorkset(db, workset => drainSteps(questionGroupListSteps(db, workset, draftContext, questionGroupListWhere(date))))
  } finally {
    db.close()
  }
}

// Same steps under one read transaction that stays open across the yields, so every
// slice sees the same bank state.
async function buildFullQuestionGroupListSliced(stats = {}, { urgent = false } = {}) {
  stats.slices = 0
  stats.maxSliceMs = 0
  // Wait for the turn before the read transaction opens (BUB-559).
  const ticket = backgroundTurns.enter('question-groups', { urgent })
  let db = null
  try {
    await ticket.turn()
    db = openDatabase()
    // The read transaction stays open across yields. Under a rollback journal that
    // shared lock would make this process's own bank writes fail (busy_timeout=0), so
    // only a WAL bank builds in slices.
    if (db.prepare('PRAGMA journal_mode').get()?.journal_mode !== 'wal') {
      stats.slices = 1
      stats.unsliced = true
      return withQuestionGroupWorkset(db, workset =>
        drainSteps(questionGroupListSteps(db, workset, EMPTY_DRAFT_CONTEXT, questionGroupListWhere({}))))
    }
    return await withBankPublicationSnapshotAsync(db, async snapshot => {
      const buildStarted = performance.now()
      let sliceStarted = performance.now()
      const workset = makeGroupWorkset(db, snapshot?.reader)
      if (snapshot) snapshot.workset = workset
      const steps = questionGroupListSteps(db, workset, EMPTY_DRAFT_CONTEXT, questionGroupListWhere({}))
      for (;;) {
        const stepStarted = performance.now()
        const readBefore = mainThreadReadBytes()
        const { done, value } = steps.next()
        const stepMs = performance.now() - stepStarted
        if (stepMs > (stats.maxStep?.ms ?? -1)) {
          const readAfter = mainThreadReadBytes()
          stats.maxStep = { step: done ? 'finish' : String(value ?? 'step'), ms: Math.round(stepMs),
            ...(readBefore !== null && readAfter !== null && { readKb: Math.round((readAfter - readBefore) / 1024) }) }
        }
        const elapsed = performance.now() - sliceStarted
        if (done || elapsed >= QUESTION_GROUP_SLICE_MS) {
          stats.slices += 1
          stats.maxSliceMs = Math.max(stats.maxSliceMs, elapsed)
        }
        if (done) return value
        if (elapsed >= QUESTION_GROUP_SLICE_MS) {
          // An open read transaction holds back WAL checkpoints: never hold it for long.
          if (performance.now() - buildStarted > QUESTION_GROUP_BUILD_LIMIT_MS) {
            throw Object.assign(new Error('question-group list build took too long'), { code: 'QUESTION_GROUP_BUILD_TIMEOUT' })
          }
          await ticket.turn()
          sliceStarted = performance.now()
        }
      }
    })
  } finally {
    db?.close()
    ticket.leave()
  }
}
