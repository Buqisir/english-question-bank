#!/usr/bin/env node
// B4: coordination state shared by every API process on a host
// (server/runtimeState.mjs). Proves, with real separate processes on one file:
// a request budget is counted once across processes even under concurrency,
// windows restart, a vocabulary print job written by one process is read by
// another (owner-bound, expiring, deletable), development runs stay private,
// and an unusable file falls back to memory instead of failing requests.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, chmodSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { createRuntimeState } from '../server/runtimeState.mjs'

const root = mkdtempSync(path.join(tmpdir(), 'eqb-runtime-state-'))
const file = path.join(root, 'runtime-state.sqlite')
const moduleUrl = new URL('../server/runtimeState.mjs', import.meta.url).href
const printJobsUrl = new URL('../server/vocabulary/vocabularyPrintJobs.mjs', import.meta.url).href
let checks = 0
const check = (name, ok) => { assert.ok(ok, name); checks++; console.log(`ok - ${name}`) }

function runChild(source, env = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--no-warnings', '--input-type=module', '-e', source], {
      env: { ...process.env, NODE_ENV: '', ...env }, stdio: ['ignore', 'pipe', 'inherit'],
    })
    let out = ''
    child.stdout.on('data', chunk => { out += chunk })
    child.on('exit', code => code === 0 ? resolve(out.trim()) : reject(new Error(`child exited ${code}`)))
  })
}

try {
  // 1. One budget across processes: 4 processes x 40 admissions, limit 100.
  const admitter = `
    import { createRuntimeState } from ${JSON.stringify(moduleUrl)}
    const state = createRuntimeState({ filePath: ${JSON.stringify(file)} })
    let allowed = 0
    for (let i = 0; i < 40; i++) if (state.admit('lookup', 'user-1', { limit: 100, windowMs: 60_000 }).allowed) allowed++
    console.log(allowed)`
  const counts = (await Promise.all([1, 2, 3, 4].map(() => runChild(admitter)))).map(Number)
  check('a budget is shared by every process: exactly 100 of 160 admitted', counts.reduce((a, b) => a + b, 0) === 100)
  const state = createRuntimeState({ filePath: file })
  check('the 161st request is refused with a retry time',
    !state.admit('lookup', 'user-1', { limit: 100, windowMs: 60_000 }).allowed)
  check('another user has an own budget', state.admit('lookup', 'user-2', { limit: 100, windowMs: 60_000 }).allowed)
  check('another scope has an own budget', state.admit('agent', 'user-1', { limit: 100, windowMs: 60_000 }).allowed)

  // 2. Fixed windows restart once the window has passed.
  const at = 1_000_000
  for (let i = 0; i < 3; i++) state.admit('w', 'k', { limit: 3, windowMs: 1000, at })
  check('the window is full', !state.admit('w', 'k', { limit: 3, windowMs: 1000, at: at + 999 }).allowed)
  const fresh = state.admit('w', 'k', { limit: 3, windowMs: 1000, at: at + 1000 })
  check('a new window starts at the first request after it', fresh.allowed && fresh.count === 1 && fresh.retryAfterMs === 1000)

  // 3. A print job written by one process is read by another.
  const env = { QUESTION_BANK_RUNTIME_STATE_DB: file }
  const id = await runChild(`
    import { createVocabularyPrintJob } from ${JSON.stringify(printJobsUrl)}
    console.log(createVocabularyPrintJob(7, { setId: 's1', accent: 'us', items: [{ word: 'apple' }] }))`, env)
  const read = await runChild(`
    import { readVocabularyPrintJob } from ${JSON.stringify(printJobsUrl)}
    console.log(JSON.stringify([readVocabularyPrintJob(7, ${JSON.stringify(id)}), readVocabularyPrintJob(8, ${JSON.stringify(id)})]))`, env)
  const [mine, theirs] = JSON.parse(read)
  check('another process reads the job its owner created', mine?.setId === 's1' && mine.items[0].word === 'apple')
  check('another user cannot read it', theirs === null)
  await runChild(`
    import { deleteVocabularyPrintJob } from ${JSON.stringify(printJobsUrl)}
    deleteVocabularyPrintJob(${JSON.stringify(id)})`, env)
  check('a deleted job is gone for every process', state.readRecord('vocabulary-print-job', id, 7) === null)

  // 4. Records expire.
  let clock = 5_000
  const timed = createRuntimeState({ filePath: file, now: () => clock })
  timed.putRecord('k', 'r1', 'o', { a: 1 }, 1000)
  check('a record is readable before it expires', timed.readRecord('k', 'r1', 'o')?.a === 1)
  clock += 1000
  check('an expired record reads as missing', timed.readRecord('k', 'r1', 'o') === null)

  // 5. Development and verification runs keep a private store per process.
  const devId = await runChild(`
    import { createVocabularyPrintJob } from ${JSON.stringify(printJobsUrl)}
    console.log(createVocabularyPrintJob(7, { x: 1 }))`, { QUESTION_BANK_RUNTIME_STATE_DB: '' })
  const devRead = await runChild(`
    import { readVocabularyPrintJob } from ${JSON.stringify(printJobsUrl)}
    console.log(JSON.stringify(readVocabularyPrintJob(7, ${JSON.stringify(devId)})))`, { QUESTION_BANK_RUNTIME_STATE_DB: '' })
  check('without production or a configured file, processes do not share', devRead === 'null')

  // 6. Production defaults beside the user-data database.
  const dataDir = path.join(root, 'shared-data')
  mkdirSync(dataDir)
  await runChild(`
    import { runtimeState } from ${JSON.stringify(moduleUrl)}
    runtimeState().putRecord('k', 'p', 'o', 1, 60_000)`, { NODE_ENV: 'production', QUESTION_BANK_RUNTIME_STATE_DB: '', USER_DATA_DB: path.join(dataDir, 'user-data.sqlite') })
  check('production stores beside the user-data database',
    createRuntimeState({ filePath: path.join(dataDir, 'runtime-state.sqlite') }).readRecord('k', 'p', 'o') === 1)

  // 7. A file that cannot open falls back to memory, so requests still work.
  if (process.getuid?.() !== 0) {
    const locked = path.join(root, 'locked')
    mkdirSync(locked)
    chmodSync(locked, 0o500)
    const out = await runChild(`
      import { runtimeState } from ${JSON.stringify(moduleUrl)}
      console.log(runtimeState().admit('s', 'k', { limit: 1, windowMs: 1000 }).allowed)`,
    { QUESTION_BANK_RUNTIME_STATE_DB: path.join(locked, 'x', 'runtime-state.sqlite') })
    check('an unusable file falls back to an in-memory store', out === 'true')
  } else {
    const blocker = path.join(root, 'not-a-dir')
    writeFileSync(blocker, '')
    const out = await runChild(`
      import { runtimeState } from ${JSON.stringify(moduleUrl)}
      console.log(runtimeState().admit('s', 'k', { limit: 1, windowMs: 1000 }).allowed)`,
    { QUESTION_BANK_RUNTIME_STATE_DB: path.join(blocker, 'runtime-state.sqlite') })
    check('an unusable file falls back to an in-memory store', out === 'true')
  }
  state.close(); timed.close()
} finally {
  try { execFileSync('chmod', ['-R', 'u+rwx', root]) } catch {}
  rmSync(root, { recursive: true, force: true })
}
console.log(`PASS runtime state (${checks} checks)`)
