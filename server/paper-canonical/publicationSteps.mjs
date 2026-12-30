// 一次发布的「写」那一段，里面每一步各用了多久（BUB-767）。只记时间，不参与任何判断。
//
// - 只有发布进程的入口会打开；网站进程和别的调用没有打开，mark 什么都不做。
// - markPublicationStep(name) 把「从上一个记号到现在」记在 name 名下，同名的加在一起。
// - 每一步除了用时，还记处理器时间和读写盘的量：用时长而处理器时间短，是在等盘或等别的活让出机器。
// - 结果经标准错误流的一行交给看护进程，进 promotion-finished 那行日志。不进回执，也不进任何校验值。
import { readFileSync } from 'node:fs'

const LINE = 'EQB_PUBLICATION_STEPS '
const NAME = /^[a-z_]{1,32}$/
let steps = null
let last = null

function usage() {
  const { user, system } = process.cpuUsage()
  let read = null, written = null
  try {
    const io = readFileSync('/proc/self/io', 'utf8')
    read = Number(/^read_bytes: (\d+)$/m.exec(io)?.[1])
    written = Number(/^write_bytes: (\d+)$/m.exec(io)?.[1])
  } catch { /* Not Linux: times only. */ }
  return { at: performance.now(), cpu: (user + system) / 1000, read, written }
}

export function startPublicationSteps() {
  steps = {}
  last = usage()
}

export function markPublicationStep(name) {
  if (!steps) return
  const now = usage()
  const step = steps[name] ||= { ms: 0, cpuMs: 0, readKb: 0, writeKb: 0 }
  step.ms += now.at - last.at
  step.cpuMs += now.cpu - last.cpu
  step.readKb += (now.read - last.read) / 1024
  step.writeKb += (now.written - last.written) / 1024
  last = now
}

/** 收尾：剩下的时间记在 rest，返回要写进标准错误流的那一行；没打开过就返回空串。 */
export function finishPublicationSteps() {
  if (!steps) return ''
  markPublicationStep('rest')
  const rounded = Object.fromEntries(Object.entries(steps).map(([name, step]) =>
    [name, Object.fromEntries(Object.entries(step).map(([key, value]) => [key, Math.round(value)]))]))
  steps = last = null
  return `${LINE}${JSON.stringify(rounded)}\n`
}

/** 看护进程用：从标准错误流的末尾找出那一行。读不出就当没有，不影响发布的结果。 */
export function readPublicationSteps(stderr) {
  try {
    const line = stderr.split('\n').findLast(item => item.startsWith(LINE))
    if (!line) return undefined
    const parsed = JSON.parse(line.slice(LINE.length))
    return Object.entries(parsed).every(([name, step]) => NAME.test(name)
      && ['ms', 'cpuMs', 'readKb', 'writeKb'].every(key => Number.isFinite(step[key]))) ? parsed : undefined
  } catch { return undefined }
}
