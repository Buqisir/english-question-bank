#!/usr/bin/env node
// BUB-677: a deploy waits for the long job in hand, on a real server (empty temp databases) and with the
// deploy controller's own wait. While it waits no new long job starts and ordinary requests are answered;
// the job in hand gets its answer; a script that was refused carries on by itself after the restart.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { yieldLongJobs } from '../deploy/eqb-deploy-controller.mjs'
import { checkDataRoots } from './lib/checkDataRoots.mjs'
import { fetchThroughDeploy } from './lib/serverYielding.mjs'

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const temp = mkdtempSync(path.join(tmpdir(), 'eqb-deploy-yield-'))
const yieldFile = path.join(temp, 'run', 'yield.json')
const token = 'synthetic-agent-token'
const port = await new Promise(resolve => {
  const probe = createServer().listen(0, '127.0.0.1', () => { const free = probe.address().port; probe.close(() => resolve(free)) })
})
const base = `http://127.0.0.1:${port}`
let child
let log = ''
async function start() {
  child = spawn(process.execPath, ['server/api.mjs'], { cwd: rootDir, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...checkDataRoots(temp),
    QUESTION_BANK_DB: path.join(temp, 'question-bank.sqlite'), USER_DATA_DB: path.join(temp, 'user-data.sqlite'),
    QUESTION_BANK_IMPORT_OPS_DB: path.join(temp, 'import-ops.sqlite'), QUESTION_BANK_IMPORT_OPS_ROOT: path.join(temp, 'import-ops-files'),
    QUESTION_BANK_IMPORT_OPS_AGENT_TOKEN: token, QUESTION_BANK_API_PORT: String(port), EQB_DEPLOY_YIELD_FILE: yieldFile } })
  child.stdout.on('data', chunk => { log += chunk })
  child.stderr.on('data', chunk => { log += chunk })
  for (let i = 0; i < 150; i++) {
    if ((await fetch(`${base}/api/health`).catch(() => null))?.ok) return
    await sleep(200)
  }
  throw new Error(`server did not start\n${log.slice(-2000)}`)
}
async function stop() {
  if (!child || child.exitCode !== null) return
  const exited = new Promise(resolve => child.once('exit', resolve))
  child.kill('SIGTERM')
  await exited
}
const jobs = async headers => {
  const response = await fetch(`${base}/api/health/long-jobs`, { headers })
  return { status: response.status, ...(await response.json()) }
}
const longPath = '/api/import-agent-reviews/papers/paper-yield-check/revisions/rev-none/proofread-ocr'
const postLong = () => fetch(`${base}${longPath}`, { method: 'POST', body: '{}', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' } })
const ordinary = () => fetch(`${base}/api/client-log`, { method: 'POST', body: '{"entries":[]}', headers: { 'content-type': 'application/json' } })

try {
  mkdirSync(path.join(temp, 'deployments'))
  await start()
  const usual = (await ordinary()).status
  assert.ok(usual < 500)
  assert.deepEqual(await jobs(), { status: 200, yieldId: null, jobs: [] })
  assert.equal((await jobs({ 'x-forwarded-for': '203.0.113.9' })).status, 404)
  console.log('PASS the list of long jobs answers this host, and nothing that came through the proxy')

  // A long job in hand: its body has not all arrived yet.
  const socket = connect(port, '127.0.0.1')
  let reply = ''
  socket.on('data', chunk => { reply += chunk })
  socket.write(`POST ${longPath} HTTP/1.1\r\nHost: x\r\nAuthorization: Bearer ${token}\r\nContent-Type: application/json\r\nContent-Length: 2\r\n\r\n{`)
  for (let i = 0; i < 50 && !(await jobs()).jobs.length; i++) await sleep(50)
  assert.equal((await jobs()).jobs[0]?.kind, 'finalize')

  const logged = []
  let ended = false
  const waiting = yieldLongJobs({ root: temp, yieldFile }, {
    log: line => logged.push(line), sleep: ms => sleep(Math.min(ms, 200)),
    runSystem: (command, args, options) => execFileSync(command, args.map(arg => arg.replace('http://127.0.0.1:8787', base)), { encoding: 'utf8', ...options }),
  }).then(end => { ended = true; return end })
  for (let i = 0; i < 50 && !(await jobs()).yieldId; i++) await sleep(50)
  const refused = await postLong()
  assert.equal(refused.status, 503)
  assert.deepEqual({ ...(await refused.json()), error: '' }, { error: '', code: 'SERVER_YIELDING', retryable: true })
  const script = fetchThroughDeploy(postLong, { everyMs: 300, log() {} })
  assert.equal((await ordinary()).status, usual)
  await sleep(1000)
  assert.equal(ended, false, 'the deploy waits while the job is in hand')
  assert.equal((await jobs()).jobs.length, 1)
  console.log('PASS while the deploy waits, a new long job is refused before it starts and ordinary requests are answered')

  socket.write('}')
  const endYield = await waiting
  for (let i = 0; i < 50 && !reply; i++) await sleep(20)
  assert.match(reply, /^HTTP\/1\.1 [24]\d\d/, 'the job in hand got its own answer')
  assert.equal(JSON.parse(logged[0].slice(17)).outcome, 'idle')
  socket.destroy()
  // Refusals leave the old process nothing to do; through the restart itself Caddy holds new connections.
  const held = script.catch(error => error)
  await stop()
  await start()
  assert.equal(existsSync(yieldFile), true)
  assert.equal((await jobs()).yieldId, null, 'the new process ignores a request made before it started')
  endYield()
  assert.equal(existsSync(yieldFile), false)
  const outcome = await held
  const after = outcome instanceof Error ? (assert.equal(outcome.cause?.code ?? outcome.code, 'ECONNREFUSED'), await postLong()) : outcome
  assert.notEqual((await after.json()).code, 'SERVER_YIELDING')
  console.log('PASS the job in hand finished first; after the restart long jobs start again at once')
} finally {
  await stop()
  rmSync(temp, { recursive: true, force: true })
}
