// 分步算的活（生成器，每一小步 yield 一次）怎么跑：一口气跑完，或每占满 sliceMs 就让出一次。
export function runStepsSync(steps) {
  let step = steps.next()
  while (!step.done) step = steps.next()
  return step.value
}

// pause：让出时调（worker 在这里先答排队的点词）。timing 收 { ms, busyMs, worstSliceMs, pauses }，worstSliceMs 是两次让出之间最长的一段。
// timing.sliceStep 是当前（pause 时是刚结束的）这一段里最长的一步 { ms, label }：标签是这一步末尾 yield 出来的字符串，最后一步叫 lastStep。
export async function runSteps(steps, { sliceMs = 15, pause = () => new Promise(resolve => setImmediate(resolve)), timing = {}, lastStep = 'finish' } = {}) {
  const started = performance.now()
  Object.assign(timing, { ms: 0, busyMs: 0, worstSliceMs: 0, pauses: 0, sliceStep: null })
  let sliceStart = started
  const endSlice = () => {
    const took = performance.now() - sliceStart
    timing.busyMs += took
    timing.worstSliceMs = Math.max(timing.worstSliceMs, took)
  }
  const next = () => {
    const at = performance.now()
    const step = steps.next()
    const ms = performance.now() - at
    if (ms > (timing.sliceStep?.ms ?? 0)) timing.sliceStep = { ms, label: step.done ? lastStep : String(step.value ?? 'step') }
    return step
  }
  try {
    let step = next()
    while (!step.done) {
      if (performance.now() - sliceStart >= sliceMs) {
        endSlice()
        timing.pauses++
        await pause()
        timing.sliceStep = null
        sliceStart = performance.now()
      }
      step = next()
    }
    return step.value
  } finally {
    // 中途出错时关掉还开着的查询。
    steps.return()
    endSlice()
    timing.ms = performance.now() - started
  }
}
