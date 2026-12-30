// 用 --import 装进备卷或定稿的真进程：一打开沿用、跑完，就把沿用了几次写进 EQB_REUSE_PROBE 指的文件；从没打开过就不写。
// 不等进程退出才写：定稿的结果一送到，网站就把那个进程停掉。
import { AsyncLocalStorage } from 'node:async_hooks'
import { writeFileSync } from 'node:fs'

const { run } = AsyncLocalStorage.prototype
AsyncLocalStorage.prototype.run = function probed(store, ...rest) {
  const result = run.call(this, store, ...rest)
  if (!(store?.digests instanceof Map && store.stats)) return result
  return Promise.resolve(result).finally(() => writeFileSync(process.env.EQB_REUSE_PROBE, JSON.stringify(store.stats)))
}
