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
  // Independent answering (BUB-624). The first pass also reports print errors (BUB-754): on the strong tier
  // at medium effort it found all 17 known ones in three old papers at about 34k tokens each.
  'blind-solve': 'strong',
  'blind-solve-again': 'strong',
  // Reading cards (BUB-694): the checker is another model than the writer, and the one with the web.
  'reading-cards': 'strong',
  'reading-cards-check': 'medium',
})

// The effort of every dispatched item (Owner 2026-12-28). It is written on the item because the
// level of a subagent without one depends on the main thread and on the model, so a paper's cost would
// move with them. The import roles in .claude/agents carry the same value for a redo sent by hand.
export const WORKER_EFFORT = 'medium'

// The main thread too (Owner 2026-12-29). Claude Code tells its commands the level in CLAUDE_EFFORT;
// a shell without it is a person or another runner, and is left alone.
export function mainEffortProblem(env = process.env) {
  const level = env.CLAUDE_EFFORT
  return !level || level === WORKER_EFFORT ? null
    : `主线程现在是 ${level}。Owner 2026-12-29 定：导题的主线程也用 ${WORKER_EFFORT}。先把本会话换成 ${WORKER_EFFORT}，再重跑 prep`
}

// Round-1 tier for one worker: any answer page in its share keeps it medium.
export function proofreadTier(pages) {
  return pages.some(page => /^official-answers-/u.test(page)) ? WORKER_TIERS['ocr-proofread-answers'] : WORKER_TIERS['ocr-proofread']
}

// Which .claude/agents role a dispatched item runs in (BUB-678). Each role lists only the tools it
// needs, so it starts from about 5k tokens of background instead of the 50k a general subagent
// carries (measured 2026-12-24). The tier still picks the model.
const LIGHT_ROLES = { lecture: 'import-writer', 'lecture-review': 'import-reviewer',
  'reading-cards': 'import-writer', 'reading-cards-check': 'import-fact-checker' }
// The listening explanation stays on general subagents: with the same prompt and model the light
// writer made 5 errors in 3 drafts of the pilot paper, the general one none (2026-12-24).
const GENERAL_WORK = new Set(['listening-analysis'])
// What the orchestrator does itself; every other kind is handed to a subagent.
const OWN_KINDS = new Set(['judgement', 'inspect'])
const lightRole = ({ kind, round }) => kind === 'worker' ? (round === 1 ? 'import-proofreader' : 'import-writer') : LIGHT_ROLES[kind]

// One paper uses one way of dispatching from start to end, recorded by `prep` as `workerRoles`:
// 'light', 'general', or 'light-except-…' when one kind of work went back to general subagents.
const GENERAL_KINDS = new Map([['校对', 'proofread'], ['讲评', 'lecture']])
const EXCEPT = 'light-except-'

/** What `--general-workers [校对|讲评|校对,讲评]` asks to record; null when the flag is absent. */
export function askedWorkerRoles(args) {
  const index = args.indexOf('--general-workers')
  const written = args.filter(arg => /^--general-workers(?:=|$)/u.test(arg)).length
  if (!written) return null
  const value = args[index + 1]
  if (written === 1 && index !== -1 && (value === undefined || value.startsWith('--'))) return 'general'
  const names = value?.split(/[,，]/u) ?? []
  const after = args[index + 2]
  if (written > 1 || index === -1 || names.some(name => !GENERAL_KINDS.has(name)) || (after !== undefined && !after.startsWith('--'))) throw new Error('--general-workers 只收「校对」「讲评」，两样都要写成「校对,讲评」；不带值就是整份卷用通用子代理')
  return EXCEPT + [...GENERAL_KINDS].filter(([name]) => names.includes(name)).map(([, kind]) => kind).join('+')
}

// The record can change until the proofreaders are handed out; after that a paper cannot switch,
// and asking for it is an error. A paper started before the roles existed has no record and stays
// on general subagents.
export function resolveWorkerRoles({ recorded, asked, initialized, dispatched }) {
  const current = recorded ?? (initialized ? 'general' : 'light')
  if (!asked || asked === current) return current
  if (dispatched) throw new Error(`这份卷已按 ${current} 派出校对，不能再改成 ${asked}。去掉 --general-workers 继续；角色认不到就换一个认得到的会话接着做`)
  return asked
}

function usesLightRole(item, workerRoles) {
  if (GENERAL_WORK.has(item.work)) return false
  if (workerRoles === 'light') return true
  if (!workerRoles?.startsWith(EXCEPT)) return false
  const general = workerRoles.slice(EXCEPT.length).split('+')
  return !(general.includes('proofread') && item.kind === 'worker' && item.round === 1)
    && !(general.includes('lecture') && item.kind === 'lecture')
}

export function withAgent(item, workerRoles) {
  const light = lightRole(item)
  return {
    ...item,
    ...(light ? { agent: usesLightRole(item, workerRoles) ? light : 'general-purpose', effort: WORKER_EFFORT } : {}),
    ...(item.worker ? { worker: withAgent(item.worker, workerRoles) } : {}),
  }
}

/** The queue item of one round-2 worker; `kind` is a WORKER_TIERS key. */
export const round2Item = ({ kind, label, outputs, prompt }) => ({ kind: 'worker', round: 2, work: kind, label, tier: WORKER_TIERS[kind], outputs, prompt })

export function createNextFeed() {
  return { queue: [], next: null }
}

export function enqueue(feed, item) {
  if (!item?.kind) throw new Error('next.json item needs a kind')
  // A new kind would otherwise go out with neither a role nor an effort.
  if (!OWN_KINDS.has(item.kind) && !lightRole(item)) throw new Error(`next.json 不认识 ${item.kind}：派给子代理的写进 LIGHT_ROLES，自己做的写进 OWN_KINDS`)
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
