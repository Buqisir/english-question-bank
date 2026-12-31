import { existsSync, rmSync } from 'node:fs'

export async function cleanupDraftBrowserFixture(children, tempRoot) {
  const failures = []
  for (const { child, closed } of [...children].reverse()) {
    const signalGroup = (signal) => {
      try {
        process.kill(-child.pid, signal)
        return 'present'
      } catch (error) {
        if (error.code === 'ESRCH') return 'gone'
        if (error.code !== 'EPERM') throw error
        if (signal !== 0 && child.exitCode === null && child.signalCode === null) child.kill(signal)
        return 'unverified'
      }
    }

    try {
      signalGroup('SIGTERM')
      async function waitForGroupExit() {
        const deadline = Date.now() + 1000
        let state = signalGroup(0)
        while (state !== 'gone' && Date.now() < deadline) {
          await new Promise(resolve => setTimeout(resolve, 25))
          state = signalGroup(0)
        }
        return state
      }
      let group = await waitForGroupExit()
      const finalSignal = group === 'gone' ? null : signalGroup('SIGKILL')
      if (finalSignal !== null) group = finalSignal === 'gone' ? 'gone' : await waitForGroupExit()
      let timeout
      try {
        await Promise.race([
          closed,
          new Promise((_, reject) => {
            timeout = setTimeout(() => reject(new Error(
              `Draft browser fixture process ${child.pid} did not close its pipes (group ${group}); preserved ${tempRoot}`,
            )), 1000)
          }),
        ])
      } finally {
        clearTimeout(timeout)
      }
      if (group !== 'gone') {
        throw new Error(`Draft browser fixture could not verify process group ${child.pid} exited (SIGKILL ${finalSignal}, probe ${group}); preserved ${tempRoot}`)
      }
    } catch (error) {
      failures.push(error)
    }
  }
  if (failures.length) throw new AggregateError(failures, `Draft browser fixture cleanup failed; preserved ${tempRoot}`)
  if (existsSync(tempRoot)) rmSync(tempRoot, {
    recursive: true, force: true, maxRetries: 5, retryDelay: 100,
  })
}
