// BUB-384 (Plan「检索、相似篇章与听力推荐算法完善方案」第二节第 2 项, Owner 2026-12-10):
// once a day, log how many stored vectors still match the published profiles, and push a
// short ntfy note when something needs the offline filler (scripts/similar/fill-pending.mjs).
//
// Vectors only go stale after an Agent action (import, repair, soft-publish), and those
// actions run the filler themselves; this check is the safety net, so it is quiet by design:
//   • pending (stale + missing) groups > 0 on two daily checks at least 23 h apart → one note
//     a day while it lasts;
//   • papers without profile sources (missing summaries / search metadata) → a note only when
//     the count changes, so known gaps do not ring every day;
//   • orphan side-store files are counted in the log only.
// What leaves the host: counts per kind only, never a paper id, group id or text (S7).
// State lives in a small JSON file so deploy restarts neither reset the 23 h clock nor
// repeat the daily log.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { logError, logEvent } from '../observability.mjs'

const HOUR_MS = 60 * 60 * 1000
export const VECTOR_HEALTH_INTERVAL_MS = 24 * HOUR_MS
export const PENDING_ALERT_AFTER_MS = 23 * HOUR_MS
const FIRST_CHECK_DELAY_MS = 10 * 60 * 1000

// 每类待补的东西叫什么、怎么补（提醒里只写命令，不带卷名和文字）。
const PENDING_FIX = {
  passage: { what: '向量', how: '运行 node scripts/similar/fill-pending.mjs --all' },
  listening: { what: '向量', how: '运行 node scripts/similar/fill-pending.mjs --all --kind listening' },
  'search-phrases': { what: '搜法', how: '按 scripts/search-phrases/backfill.mjs 开头的步骤补写（review.mjs search-phrases-pending 取清单，两个 Haiku worker 写，逐卷上传）' },
}

/**
 * Pure: next state + the notes to send for one daily check.
 * @param state  { pendingSince: {kind: ms|null}, pendingNotifiedAt: {kind: ms}, noSources: {kind: n} }
 * @param counts { [kind]: vectorHealthCounts() }
 */
export function evaluateVectorHealth(state, counts, at) {
  const next = {
    pendingSince: { ...(state?.pendingSince || {}) },
    pendingNotifiedAt: { ...(state?.pendingNotifiedAt || {}) },
    noSources: { ...(state?.noSources || {}) },
  }
  const notes = []
  for (const [kind, c] of Object.entries(counts)) {
    const pending = (c.stale || 0) + (c.missing || 0)
    if (pending > 0) {
      next.pendingSince[kind] ??= at
      const lasting = at - next.pendingSince[kind] >= PENDING_ALERT_AFTER_MS
      const notifiedRecently = at - (next.pendingNotifiedAt[kind] ?? -Infinity) < PENDING_ALERT_AFTER_MS
      if (lasting && !notifiedRecently) {
        const fix = PENDING_FIX[kind] || PENDING_FIX.passage
        const unit = 'materialsWithoutSummary' in c ? '段' : '组'
        notes.push({ key: `pending:${kind}`, text: `${kind}：${pending} ${unit}${fix.what}待补（过期 ${c.stale || 0}，缺失 ${c.missing || 0}，涉及 ${c.papersPending || 0} 卷），已超过一天。${fix.how}` })
        next.pendingNotifiedAt[kind] = at
      }
    } else {
      next.pendingSince[kind] = null
      delete next.pendingNotifiedAt[kind]
    }
    // 听力按段计（没有中文概要的段），篇章按卷计（缺大意或检索 metadata 的卷）。
    const bySegment = 'materialsWithoutSummary' in c
    const noSources = (bySegment ? c.materialsWithoutSummary : c.papersWithoutProfileSources) || 0
    if (kind in next.noSources && next.noSources[kind] !== noSources) {
      const what = bySegment ? '没有中文概要、算不了向量的听力段' : '缺大意或检索 metadata、算不了画像的卷'
      notes.push({ key: `no-sources:${kind}`, text: `${kind}：${what}从 ${next.noSources[kind]} 变成 ${noSources}` })
    }
    next.noSources[kind] = noSources
  }
  return { state: next, notes }
}

function readState(file) {
  try { return JSON.parse(readFileSync(file, 'utf8')) } catch { return {} }
}

function writeState(file, state) {
  mkdirSync(path.dirname(file), { recursive: true })
  const temp = `${file}.tmp-${process.pid}`
  writeFileSync(temp, `${JSON.stringify(state)}\n`)
  renameSync(temp, file)
}

/**
 * @param collect   async () => ({ [kind]: counts })
 * @param delivery  createAlertDelivery(...) or null (log only)
 * @param stateFile JSON file under the shared data directory
 */
export function startVectorHealthMonitor({
  collect, delivery = null, stateFile, now = () => Date.now(),
  checkEveryMs = HOUR_MS, firstDelayMs = FIRST_CHECK_DELAY_MS, autoStart = true,
}) {
  let running = false

  async function check({ force = false } = {}) {
    if (running) return null
    running = true
    try {
      const at = now()
      const saved = readState(stateFile)
      if (!force && at - (saved.lastCheckAt ?? -Infinity) < VECTOR_HEALTH_INTERVAL_MS) return null
      const counts = await collect()
      const { state, notes } = evaluateVectorHealth(saved, counts, at)
      logEvent('vector-health', { kinds: counts, notes: notes.map(note => note.key) })
      let sent = true
      if (notes.length && delivery) {
        sent = Boolean(await delivery.notify({ title: 'EQB 向量体检', text: notes.map(note => `• ${note.text}`).join('\n') }))
      }
      // A note that reached nobody is retried on the next hourly check.
      writeState(stateFile, sent ? { ...state, lastCheckAt: at } : { ...saved, lastCheckAt: saved.lastCheckAt ?? null })
      return { counts, notes, sent }
    } catch (error) {
      logError('vector-health-failed', error)
      return null
    } finally {
      running = false
    }
  }

  let first = null
  let timer = null
  if (autoStart) {
    first = setTimeout(() => { void check() }, firstDelayMs)
    first.unref?.()
    timer = setInterval(() => { void check() }, checkEveryMs)
    timer.unref?.()
  }
  return {
    check,
    stop() {
      if (first) clearTimeout(first)
      if (timer) clearInterval(timer)
    },
  }
}
