#!/usr/bin/env node
// Cloud secrets stay out of anything a command can print, and their readers still get them (BUB-661).
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

const root = path.resolve(import.meta.dirname, '..')
const hide = path.join(root, '.agents/hide-env.sh')
const tool = path.join(root, 'scripts/cloud-env.sh')
const names = readFileSync(hide, 'utf8').match(/for _eqb_name in ([^;]+);/)[1].split(/[\s\\]+/).filter(Boolean)
const home = mkdtempSync(path.join(tmpdir(), 'eqb-cloud-secrets-'))
// Test values only; the real ones never reach these commands.
const value = (name) => `fake "value" of ${name.toLowerCase()} = $x`
const env = { PATH: process.env.PATH, HOME: home, BASH_ENV: hide, PLAIN: 'shown', ...Object.fromEntries(names.map((name) => [name, value(name)])) }
const bash = (command, flags = []) => {
  const run = spawnSync('bash', [...flags, '-c', command], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  return { ...run, all: run.stdout + run.stderr }
}
const leaked = (text) => names.filter((name) => text.includes(name.toLowerCase()))

try {
  assert(names.length >= 5, 'the list of secrets is read from hide-env.sh')
  for (const [command, flags] of [
    ['env'], ["env | grep -i 'eqb\\|secret\\|password'"], ['printenv'], ['set'], ['export -p'], ['declare -p'], ['bash -c env'], ['sh -c env'],
    [`"${process.execPath}" -p 'JSON.stringify(process.env)'`], ["python3 -c 'import os; print(dict(os.environ))'"],
    ['env', ['-x']], ['env', ['-l']], [`"${tool}" names`],
  ]) {
    const run = bash(command, flags)
    assert.deepEqual(leaked(run.all), [], `${flags ?? ''} ${command} prints no secret`)
    assert(run.stdout.length > 0 || command.includes('grep'), `${command} ran: ${run.stderr}`)
  }
  assert.deepEqual(leaked(bash(`bash -x "${tool}" run ${names.join(' ')} -- true`).all), [], 'a traced run prints no secret')
  assert.equal(bash('echo "$PLAIN $-"').stdout.trim(), 'shown hBc', 'other variables and shell options are untouched')
  assert.equal(bash('true').all, '', 'hiding is silent')
  for (const name of names) assert.equal(statSync(path.join(home, '.config/eqb-secrets', name)).mode & 0o777, 0o600, `${name} is private`)

  const listed = bash(`"${tool}" names`).stdout.split('\n')
  assert(names.every((name) => listed.includes(name)) && listed.includes('PLAIN'), 'the listing has every name')

  const reader = `import(${JSON.stringify(path.join(root, 'scripts/lib/cloudEnv.mjs'))}).then((m) => process.stdout.write(m.cloudSecret(process.argv[1])))`
  for (const name of names) {
    assert.equal(bash(`"${process.execPath}" -e '${reader}' ${name}`).stdout, value(name), `cloudSecret reads ${name}`)
    assert.equal(bash(`"${tool}" run ${name} -- bash -c 'printf %s "$${name}"'`).stdout, value(name), `run hands over ${name}`)
  }
  assert.equal(execFileSync(process.execPath, ['-e', reader, 'EQB_NOT_THERE'], { env, encoding: 'utf8' }), '', 'a missing secret is empty')
  assert.equal(bash(`"${tool}" run EQB_NOT_THERE -- true`).status, 1, 'run stops on a missing secret')

  // A new value in the environment settings replaces the file; an unwritable home keeps the variable usable.
  env[names[0]] = 'replaced'
  assert.equal(bash(`"${process.execPath}" -e '${reader}' ${names[0]}`).stdout, 'replaced', 'a replaced secret is picked up')
  writeFileSync(path.join(home, 'file'), '')
  assert.equal(spawnSync('bash', ['-c', `printf %s "$${names[0]}"`], { env: { ...env, HOME: path.join(home, 'file') }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).stdout, 'replaced',
    'a secret that could not be moved stays available')

  // In a cloud session a direct read finds nothing.
  const direct = new RegExp(`(?:process\\.env(?:\\.|\\[['"])|environ(?:\\.get\\(|\\[)['"])(?:${names.join('|')})`)
  const files = execFileSync('git', ['ls-files', 'scripts', '.agents', 'server', 'shared'], { cwd: root, encoding: 'utf8', maxBuffer: 1 << 26 })
    .split('\n').filter((file) => /\.(?:mjs|cjs|js|py)$/.test(file) && file !== 'scripts/import-pipeline/drive-inbox.py')
  assert.deepEqual(files.filter((file) => direct.test(readFileSync(path.join(root, file), 'utf8'))), [], 'read secrets with cloudSecret() instead')
  console.log(`cloud secrets: ${names.length} stay out of every listing, readers still get them`)
} finally {
  rmSync(home, { recursive: true, force: true })
}
