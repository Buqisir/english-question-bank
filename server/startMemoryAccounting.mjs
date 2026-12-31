// BUB-553: api.mjs imports this first, so it runs before any other module does.
// Logging is not up yet; api.mjs logs the result once it is.
import v8 from 'node:v8'
import { startMainMemoryAccounting } from './unitMemoryCgroup.mjs'

// BUB-774：V8 自己定什么时候大回收，活着的内容不变，堆却可能涨到几倍才收，发布和备卷就要排队等内存。改成涨四成就收。
// 要和服务配置（deploy/eqb-release.service）里的 --max-semi-space-size 和两个 MALLOC_ 一起才省得多：本机同样的访问，
// 三样都有从约 700 MB 降到约 430 MB，只有这一样少几十 MB；看卷快慢和最长停顿没变。工作线程跟着这个数走，所以放在最前。
// EQB_HEAP_GROWING_PERCENT=0 退回 V8 自己的算法。
export function collectEarly(env = process.env, setFlags = v8.setFlagsFromString) {
  const asked = Number(env.EQB_HEAP_GROWING_PERCENT ?? 40)
  const heapGrowingPercent = Number.isInteger(asked) && asked >= 0 && asked <= 400 ? asked : 40
  if (heapGrowingPercent) setFlags(`--heap-growing-percent=${heapGrowingPercent}`)
  return { heapGrowingPercent, node: process.execArgv.filter(option => option.includes('-space-size')), malloc: Object.fromEntries(Object.entries(env).filter(([name]) => name.startsWith('MALLOC_'))) }
}

const settings = collectEarly()
export const mainMemoryAccounting = { ...startMainMemoryAccounting(), ...settings }
