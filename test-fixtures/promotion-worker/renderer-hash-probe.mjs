// Preloaded by verify-publish-queue: writes down which process hashes the renderer tree itself (BUB-755).
// Only that hash reads app/pnpm-lock.yaml.
import fs, { appendFileSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import path from 'node:path'
import { isMainThread } from 'node:worker_threads'

const read = fs.readFileSync
fs.readFileSync = (file, ...rest) => {
  if (String(file).endsWith('/app/pnpm-lock.yaml')) {
    appendFileSync(process.env.EQB_TEST_RENDERER_HASH_LOG, `${isMainThread ? path.basename(process.argv[1] ?? '') : 'worker'}\n`)
    // As slow as on the server after a restart, so a publication that does not wait for it is caught.
    if (!isMainThread) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 8_000)
  }
  return read(file, ...rest)
}
syncBuiltinESMExports()
