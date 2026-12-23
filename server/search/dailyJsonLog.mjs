// 只追加的按天 JSONL 日志：一天一个文件（UTC 日），过期自动删，不进主库。
// 相似篇章反馈（similarFeedbackLog.mjs）和找题搜索记录（searchQueryLog.mjs）共用。
import { appendFile, mkdir, readdir, unlink } from 'node:fs/promises'
import path from 'node:path'

export function createDailyJsonLog({ dir, prefix, retentionDays = 180, mode = 0o666, now = () => new Date(), warn = console.warn }) {
  const filePattern = new RegExp(`^${prefix}-(\\d{4}-\\d{2}-\\d{2})\\.jsonl$`)
  let lastPruneDay = null
  let queue = Promise.resolve()

  async function prune(day) {
    if (lastPruneDay === day) return
    lastPruneDay = day
    const cutoff = new Date(`${day}T00:00:00Z`).getTime() - retentionDays * 86_400_000
    for (const name of await readdir(dir).catch(() => [])) {
      const match = filePattern.exec(name)
      if (match && new Date(`${match[1]}T00:00:00Z`).getTime() < cutoff) await unlink(path.join(dir, name)).catch(() => {})
    }
  }

  /** Fire-and-forget; never throws into the request. `build(day)` returns the entry. Returns the write promise for tests. */
  function append(build) {
    const time = now()
    const day = time.toISOString().slice(0, 10)
    const line = JSON.stringify({ time: time.toISOString(), ...build(day) })
    queue = queue.then(async () => {
      await mkdir(dir, { recursive: true })
      await appendFile(path.join(dir, `${prefix}-${day}.jsonl`), `${line}\n`, { mode })
      await prune(day)
      return true
    }).catch(error => {
      warn(`[${prefix}] 写日志失败：${error?.message || error}`)
      return false
    })
    return queue
  }

  /** 不靠新的写入也按期删：启动时清一次，之后每天一次。 */
  function startRetention() {
    const run = () => { queue = queue.then(() => prune(now().toISOString().slice(0, 10))) }
    run()
    setInterval(run, 86_400_000).unref()
    return queue
  }

  return { append, startRetention, dir }
}
