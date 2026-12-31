// Observability only: never changes admission, cancellation, or result status.
export function createVerificationProgress({ emit, now = () => performance.now() }) {
  const active = new Map()
  // Child tails are data, including legacy/current Actions command syntax.
  const report = (event, details) => emit(`VERIFY PROGRESS ${JSON.stringify({ event, ...details })
    .replaceAll('::', '\\u003a\\u003a').replaceAll('##[', '\\u0023\\u0023[')}`)
  return {
    start(item, index) {
      active.set(index, { script: item.script, resources: item.resourceKeys, exclusive: item.exclusive,
        startedAt: now(), tail: '' })
      report('start', { index, script: item.script })
    },
    output(index, chunk) {
      const task = active.get(index)
      if (task) task.tail = (task.tail + chunk).slice(-2048)
    },
    settled(index, status) {
      const task = active.get(index)
      report('settled', { index, script: task.script, status, elapsedMs: Math.round(now() - task.startedAt) })
      active.delete(index)
    },
    snapshot(event = 'heartbeat') {
      report(event, { active: [...active].map(([index, { startedAt, ...task }]) => ({
        index, ...task, elapsedMs: Math.round(now() - startedAt),
      })) })
    },
  }
}

function abortError(signal) {
  const error = new Error(`Verification schedule aborted${signal?.reason ? `: ${signal.reason}` : ''}`)
  error.name = 'AbortError'
  return error
}

export function createOrderedResultFlusher(flush) {
  if (typeof flush !== 'function') throw new TypeError('flush must be a function')
  const ready = new Map()
  let nextIndex = 0
  let chain = Promise.resolve()

  return async (index, result) => {
    ready.set(index, result)
    chain = chain.then(async () => {
      while (ready.has(nextIndex)) {
        const nextResult = ready.get(nextIndex)
        ready.delete(nextIndex)
        await flush(nextIndex, nextResult)
        nextIndex += 1
      }
    })
    await chain
  }
}

// Balance the two existing Actions runners without sharing ports, Vite caches,
// import ledgers or renderer output directories. Whole scripts retain their
// internal ordering; local verification still executes the complete pack.
const e2eLaneScripts = new Set([
  'scripts/verify-universal-nck1-publish-analyses.mjs',
  'scripts/verify-universal-nck1-publish-fixtures.mjs',
  'scripts/verify-universal-nck1-publish-publication.mjs',
  'scripts/verify-universal-nck1-image-source-bundle.mjs',
  'scripts/verify-paper-canonical-legacy-opaque-writing-rendered-behavior.mjs',
  'scripts/verify-paper-canonical-seven-choices-rendered-behavior.mjs',
  'scripts/verify-paper-canonical-application-writing-rendered-behavior.mjs',
  'scripts/verify-figure-block.mjs',
  'scripts/verify-figure-render.mjs',
  'scripts/smoke-c8-my-space.mjs',
])

export function verificationLaneScripts(scripts, lane = 'all') {
  if (!['all', 'verify', 'e2e'].includes(lane)) {
    throw new Error(`Unknown verification lane: ${lane}`)
  }
  return scripts.filter((script) => lane === 'all'
    || e2eLaneScripts.has(script) === (lane === 'e2e'))
}

export function verificationSchedulingPolicy(script, source) {
  const declaredResources = new Set(
    [...source.matchAll(/^\/\/\s*verify-resource:\s*([a-z0-9][a-z0-9:-]*)\s*$/gmu)]
      .map((match) => match[1]),
  )
  for (const resource of declaredResources) {
    if (!['browser-render', 'source-only-import-ledger'].includes(resource)) {
      throw new Error(`Unknown verify-resource ${resource} in ${script}`)
    }
  }
  const declaredRenderResource = declaredResources.has('browser-render')
  const renderResource = declaredRenderResource
    || /(?:chromium\.launch|withChromiumPage|chromiumPool|vivliostyle|\bsoffice\b|libreoffice)/iu.test(source)
  const fixedPorts = new Set([
    ...[...source.matchAll(/\.listen\(\s*([1-9]\d{2,4})\b/gu)].map((match) => match[1]),
    ...[...source.matchAll(/(?:const|let|var)\s+[A-Za-z_$][\w$]*[Pp]ort[\w$]*\s*=\s*([1-9]\d{2,4})\b/gu)].map((match) => match[1]),
  ])
  return {
    script,
    // Intake mutates release-identity inputs. The OCR verifier measures
    // wall-clock responsiveness and runs its own concurrent HTTP requests.
    // The compatibility store asserts event-loop/timer delay below 50 ms; next to
    // a browser-render check on a 2-vCPU runner it read 55 ms and failed main
    // (2026-12-07 e6ee65dd, 2026-12-08 a9cd5d8c), so it runs alone.
    exclusive: script === 'scripts/verify-source-intake.mjs'
      || script === 'scripts/verify-import-review-ocr-worker.mjs'
      || script === 'scripts/verify-review-compatibility-store.mjs',
    resourceKeys: [
      ...new Set([
        ...declaredResources,
        ...(renderResource ? ['browser-render'] : []),
      ]),
      ...[...fixedPorts].sort().map((port) => `port:${port}`),
    ],
  }
}

export async function runVerificationSchedule(items, {
  concurrency,
  run,
  onStart = () => {},
  onSettled = () => {},
  signal = null,
} = {}) {
  if (!Number.isInteger(concurrency) || concurrency < 1) {
    throw new RangeError('verification concurrency must be a positive integer')
  }
  if (typeof run !== 'function') throw new TypeError('run must be a function')
  if (signal?.aborted) throw abortError(signal)

  const pending = items.map((item, index) => ({ item, index }))
  const results = Array(items.length)
  const activeResources = new Set()
  let activeCount = 0
  let fatalError = null

  return new Promise((resolve, reject) => {
    const finishIfDone = () => {
      if (activeCount > 0) return false
      if (fatalError) {
        reject(fatalError)
        return true
      }
      if (signal?.aborted) {
        reject(abortError(signal))
        return true
      }
      if (pending.length === 0) {
        resolve(results)
        return true
      }
      return false
    }

    const runnablePosition = () => {
      if (signal?.aborted || fatalError) return -1
      const barrierPosition = pending.findIndex(({ item }) => item.exclusive)
      if (barrierPosition === 0) return activeCount === 0 ? 0 : -1
      const limit = barrierPosition === -1 ? pending.length : barrierPosition
      for (let position = 0; position < limit; position += 1) {
        const resourceKeys = pending[position].item.resourceKeys || []
        if (resourceKeys.every((resourceKey) => !activeResources.has(resourceKey))) return position
      }
      return -1
    }

    const pump = () => {
      if (finishIfDone()) return
      while (activeCount < concurrency && !signal?.aborted && !fatalError) {
        const position = runnablePosition()
        if (position === -1) break
        const [{ item, index }] = pending.splice(position, 1)
        activeCount += 1
        for (const resourceKey of item.resourceKeys || []) activeResources.add(resourceKey)
        try {
          onStart(item, index)
        } catch (error) {
          fatalError = error
        }
        Promise.resolve()
          .then(() => run(item, index))
          .then(async (result) => {
            results[index] = result
            await onSettled(index, result)
          })
          .catch((error) => {
            fatalError ||= error
          })
          .finally(() => {
            activeCount -= 1
            for (const resourceKey of item.resourceKeys || []) activeResources.delete(resourceKey)
            pump()
          })
        if (item.exclusive) break
      }
      finishIfDone()
    }

    signal?.addEventListener('abort', pump, { once: true })
    pump()
  })
}
