// fast/next.json: the one machine-readable file the orchestrating Agent reads after
// each fast-import command (Owner 2026-12-07, cloud import token plan). The script runs
// every machine step it can; next.json lists only what needs an Agent (workers to
// dispatch, judgements, inspections) and the single command to run afterwards.
// Logs stay on disk and are read only when status is "failed".
import { mkdirSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'

export const NEXT_SCHEMA = 'fast-import-next-v1'

// Model tier per worker kind. small = Haiku-class, medium = Sonnet-class, strong =
// Opus-class (judgement and inspect items are the orchestrator's own work). Owner
// 2026-12-07 after two same-prompt comparisons (2024 全国甲卷, 2025 青岛一模): question-page
// OCR proofreading and search metadata go to small; answer pages stay medium (Haiku
// dropped an answer and left a column unmerged there), and so do summaries.
export const WORKER_TIERS = Object.freeze({
  'ocr-proofread': 'small',
  'ocr-proofread-answers': 'medium',
  summaries: 'medium',
  'search-metadata': 'small',
  // Search phrases read only the profile text (BUB-382; Haiku in the offline evaluation).
  'search-phrases': 'small',
  // Lectures, listening included, are written by the strong tier (Owner 2026-12-07).
  'listening-analysis': 'strong',
  // Independent answering (BUB-624): the strong tier only reworks groups the first pass disputes.
  'blind-solve': 'medium',
  'blind-solve-again': 'strong',
})

// Round-1 tier for one worker: any answer page in its share keeps it medium.
export function proofreadTier(pages) {
  return pages.some(page => /^official-answers-/u.test(page)) ? WORKER_TIERS['ocr-proofread-answers'] : WORKER_TIERS['ocr-proofread']
}

// Which .claude/agents role a dispatched item runs in (BUB-678). Each role lists only the tools it
// needs, so it starts from about 5k tokens of background instead of the 50k a general subagent
// carries (measured 2026-12-24). The tier still picks the model.
const LIGHT_ROLES = { lecture: 'import-writer', 'lecture-review': 'import-reviewer' }
// The listening explanation stays on general subagents: with the same prompt and model the light
// writer made 5 errors in 3 drafts of the pilot paper, the general one none (2026-12-24).
const GENERAL_WORK = new Set(['listening-analysis'])
const lightRole = ({ kind, round }) => kind === 'worker' ? (round === 1 ? 'import-proofreader' : 'import-writer') : LIGHT_ROLES[kind]

// Which roles a `prep` run records. --general-workers can still change the record until the
// proofreaders are handed out; after that a paper cannot switch, and asking for it is an error.
// A paper started before the roles existed has no record and stays on general subagents.
export function resolveWorkerRoles({ recorded, generalAsked, initialized, dispatched }) {
  if (!generalAsked) return recorded ?? (initialized ? 'general' : 'light')
  if (recorded === 'light' && dispatched) {
    throw new Error('这份卷的校对已按轻装角色派出，不能再改用 --general-workers。去掉这个参数继续；角色认不到就换一个认得到的会话接着做')
  }
  return 'general'
}

// One paper uses one way of dispatching from start to end: `prep` records it, and a paper started
// before the roles existed has no record and stays on general subagents.
export function withAgent(item, workerRoles) {
  const light = lightRole(item)
  return {
    ...item,
    ...(light ? { agent: workerRoles === 'light' && !GENERAL_WORK.has(item.work) ? light : 'general-purpose' } : {}),
    ...(item.worker ? { worker: withAgent(item.worker, workerRoles) } : {}),
  }
}

export function createNextFeed() {
  return { queue: [], next: null }
}

export function enqueue(feed, item) {
  if (!item?.kind) throw new Error('next.json item needs a kind')
  feed.queue.push(item)
}

export function setNext(feed, command) {
  feed.next = command
}

// status: ready (run `next` after the queue is handled), blocked (a judgement stop),
// failed (an error; read `log`), done (nothing left).
export function writeNextFile(fastDir, { paperId, command, status, feed, message = null, log = null, workerRoles = null, now = new Date() }) {
  if (!['ready', 'blocked', 'failed', 'done'].includes(status)) throw new Error(`unknown next.json status ${status}`)
  const document = {
    schemaVersion: NEXT_SCHEMA,
    paperId,
    command,
    status,
    writtenAt: now.toISOString().replace(/\.\d{3}Z$/u, 'Z'),
    ...(message ? { message } : {}),
    ...(log ? { log } : {}),
    ...(workerRoles ? { workerRoles } : {}),
    queue: feed.queue.map(item => withAgent(item, workerRoles)),
    next: status === 'done' ? null : feed.next,
  }
  mkdirSync(fastDir, { recursive: true })
  const file = path.join(fastDir, 'next.json')
  const temp = `${file}.${process.pid}.tmp`
  writeFileSync(temp, `${JSON.stringify(document, null, 2)}\n`)
  renameSync(temp, file)
  return file
}

// The newest log named in an error message ("日志 imports/…/fast/logs/x.log").
export function logFromMessage(message) {
  return /日志 (\S+\.log)/u.exec(String(message ?? ''))?.[1] ?? null
}
