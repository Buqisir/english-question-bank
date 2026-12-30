// 用 --import 装进备卷的真进程：把它沿用了几次写进 EQB_REUSE_PROBE 指的文件；从没打开过沿用就不写。
import { AsyncLocalStorage } from 'node:async_hooks'
import { writeFileSync } from 'node:fs'

const { run } = AsyncLocalStorage.prototype
AsyncLocalStorage.prototype.run = function probed(store, ...rest) {
  if (store?.digests instanceof Map && store.stats) {
    process.on('exit', () => writeFileSync(process.env.EQB_REUSE_PROBE, JSON.stringify(store.stats)))
  }
  return run.call(this, store, ...rest)
}
