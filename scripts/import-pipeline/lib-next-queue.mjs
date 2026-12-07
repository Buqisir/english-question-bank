// fast/next.json: the one machine-readable file the orchestrating Agent reads after
// each fast-import command (Owner 2026-12-07, cloud import token plan). The script runs
// every machine step it can; next.json lists only what needs an Agent (workers to
// dispatch, judgements, inspections) and the single command to run afterwards.
// Logs stay on disk and are read only when status is "failed".
import { mkdirSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'

export const NEXT_SCHEMA = 'fast-import-next-v1'

// Model tier per worker kind. small = Haiku-class, medium = Sonnet-class, strong = the
// orchestrator's model. Round-1 OCR proofreading stays medium until a comparison shows a
// smaller model misses no more corrections (2024 全国甲卷 trial, 2026-12-07).
export const WORKER_TIERS = Object.freeze({
  'ocr-proofread': 'medium',
  summaries: 'medium',
  'search-metadata': 'medium',
  'listening-analysis': 'medium',
})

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
export function writeNextFile(fastDir, { paperId, command, status, feed, message = null, log = null, now = new Date() }) {
  if (!['ready', 'blocked', 'failed', 'done'].includes(status)) throw new Error(`unknown next.json status ${status}`)
  const document = {
    schemaVersion: NEXT_SCHEMA,
    paperId,
    command,
    status,
    writtenAt: now.toISOString().replace(/\.\d{3}Z$/u, 'Z'),
    ...(message ? { message } : {}),
    ...(log ? { log } : {}),
    queue: feed.queue,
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
