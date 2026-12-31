// 只追加的按天 JSONL 日志：一天一个文件（UTC 日），过期自动删，不进主库。
// 相似篇章反馈（similarFeedbackLog.mjs）、找题搜索记录（searchQueryLog.mjs）和改进日志（improvement-log/）共用。
import { appendFile, mkdir, readdir, stat, unlink } from 'node:fs/promises'
import path from 'node:path'

/** maxDailyBytes：一天的文件到了这么大就停写、只警告一次，第二天照常（没登录也能写的日志不能写满磁盘）。 */
export function createDailyJsonLog({ dir, prefix, retentionDays = 180, mode = 0o666, maxDailyBytes = Infinity, now = () => new Date(), warn = console.warn }) {
  const filePattern = new RegExp(`^${prefix}-(\\d{4}-\\d{2}-\\d{2})\\.jsonl$`)
  let lastPruneDay = null
  let queue = Promise.resolve()
  let fullDay = null
  let lastWarnedMinute = null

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
      const file = path.join(dir, `${prefix}-${day}.jsonl`)
      if (maxDailyBytes !== Infinity) {
        if (fullDay === day) return false
        const size = await stat(file).then(info => info.size, () => 0)
        if (size + Buffer.byteLength(line) + 1 > maxDailyBytes) {
          fullDay = day
          warn(`[${prefix}] 今天的日志到了 ${maxDailyBytes} 字节上限，停写到明天`)
          return false
        }
      }
      await appendFile(file, `${line}\n`, { mode })
      await prune(day)
      return true
    }).catch(error => {
      // 目录坏了时每条都会失败：一分钟只警告一次。
      const minute = Math.floor(time.getTime() / 60_000)
      if (lastWarnedMinute === minute) return false
      lastWarnedMinute = minute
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
