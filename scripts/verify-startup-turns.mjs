#!/usr/bin/env node
// BUB-559: starts the real server/api.mjs and looks at who slices work on its main thread while it
// starts. verify-library-scans.mjs reads the source, and there a person said the dictionary was "opened
// on first use"; in production it loads at every start, outside the queue, and went from 6 to 25 s.
// Here nobody classifies anything: any server file that hands the event loop back over and over during the
// start, other than the turn queue, fails. The bundled dictionary is real; the paper library is empty,
// so loops that only run per paper are left to verify-library-scans.mjs.
// Usage: node scripts/verify-startup-turns.mjs
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { BACKGROUND_TASKS } from '../server/search/backgroundTurns.mjs'
import { checkDataRoots } from './lib/checkDataRoots.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const QUEUE = 'server/search/backgroundTurns.mjs'
const MAX_OWN_YIELDS = 5 // a wait or two is fine; a slicing loop yields hundreds of times

const unqueued = counts => Object.entries(counts).filter(([file, count]) => file !== QUEUE && count > MAX_OWN_YIELDS)
assert.deepEqual(unqueued({ [QUEUE]: 900, 'server/a.mjs': 2, 'server/b.mjs': 220 }), [['server/b.mjs', 220]], 'self-check')

const port = await new Promise(resolve => {
  const probe = createServer().listen(0, '127.0.0.1', () => { const { port: free } = probe.address(); probe.close(() => resolve(free)) })
})
const temp = mkdtempSync(path.join(tmpdir(), 'eqb-startup-turns-'))
const assets = path.join(temp, 'assets')
const log = path.join(temp, 'yields.json')
mkdirSync(assets)
let output = ''
const child = spawn(process.execPath, ['--import', path.join(root, 'scripts/lib/recordYields.mjs'), 'server/api.mjs'], {
  cwd: root, stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, ...checkDataRoots(temp), EQB_YIELD_LOG: log, QUESTION_BANK_API_PORT: String(port), QUESTION_BANK_DB: path.join(temp, 'bank.sqlite'),
    USER_DATA_DB: path.join(temp, 'user.sqlite'),
    QUESTION_BANK_PAPER_ASSET_ROOT: assets, QUESTION_BANK_CANONICAL_VALIDATED_CACHE: 'off', QUESTION_BANK_PAPER_DICTIONARY_ENABLED: '1',
    QUESTION_BANK_QUESTION_GROUPS_PREWARM_MS: '1000', QUESTION_BANK_SIMILAR_PASSAGES_ENGINE: 'vector' },
})
for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { output += chunk })
const exited = new Promise(resolve => child.once('exit', resolve))
try {
  const built = () => [...output.matchAll(/"ev":"background-build","task":"([\w-]+)"/gu)].map(match => match[1])
  const loaded = () => output.includes('"ev":"otter-dictionary-load"')
  const deadline = Date.now() + 90_000
  const expected = ['paper-vocabulary-tables', 'sense-assets', 'listening-rec'] // what an empty library still builds
  const finished = () => loaded() && expected.every(task => built().includes(task))
  while (Date.now() < deadline && child.exitCode === null && !finished()) {
    await new Promise(resolve => setTimeout(resolve, 250))
  }
  await new Promise(resolve => setTimeout(resolve, 1_500))
  assert.equal(child.exitCode, null, output.slice(-3000))
  assert.ok(loaded(), `the dictionary did not load\n${output.slice(-3000)}`)
  for (const task of expected) assert.ok(built().includes(task), `${task} was not built\n${output.slice(-3000)}`)
  assert.ok(existsSync(log), 'no yields were recorded')
  const counts = JSON.parse(readFileSync(log, 'utf8'))
  assert.deepEqual(unqueued(counts), [], 'these files slice work on the main thread during the start without the turn queue '
    + '(server/search/backgroundTurns.mjs): build through runSliced or a ticket')
  assert.ok(counts[QUEUE] > 50, `the queue did not run: ${JSON.stringify(counts)}`)
  for (const task of built()) assert.ok(BACKGROUND_TASKS.includes(task), task)
  console.log(`PASS every sliced build of the server start takes turns: ${['otter-dictionary', ...new Set(built())].join(', ')}`)
} finally {
  child.kill('SIGTERM')
  const timer = setTimeout(() => child.kill('SIGKILL'), 5_000)
  await exited
  clearTimeout(timer)
  rmSync(temp, { recursive: true, force: true })
}
