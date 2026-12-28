// A copy of this repository in a temporary folder, where the real fast-import.mjs works on the invented paper.
// The programs are copied, so each check has its own papers, imports and Review binding; what no import writes to
// (dependencies, the website, dictionaries) is linked. Nothing in the copy may reach another machine: stand-ins.mjs
// refuses every connection a Node program of the import opens to one, and `assertStayedHere` fails the check if one
// was tried. Its other programs (ffmpeg, poppler, ImageMagick, Python) only read and write files.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const repository = path.resolve(import.meta.dirname, '../../..')
const COPIED = ['scripts', 'server', 'shared']
const LEFT_OUT = new Set(['.git', '.amp', 'imports', ...COPIED])
// Too large to copy, and only read.
const LINKED = new Set(['server/paper-dictionary', 'server/vocabulary-data', 'scripts/paper-dictionary', 'scripts/brand', 'scripts/component-inventory'])
const PUBLIC_SITE = 'https://public-site.invalid'
export const SECRETS = { QUESTION_BANK_IMPORT_OPS_AGENT_PASSWORD: 'synthetic-import-password', EQBANK_AGENT_CLOUD_PASSWORD: 'synthetic-walk-password' }

function copyRepository(root) {
  const link = name => symlinkSync(path.join(repository, name), path.join(root, name))
  for (const name of readdirSync(repository)) if (!LEFT_OUT.has(name)) link(name)
  const links = []
  for (const name of COPIED) {
    // Python may be replacing its compiled files at this moment, for a check that runs beside this one.
    cpSync(path.join(repository, name), path.join(root, name), { recursive: true, filter: source => {
      const relative = path.relative(repository, source)
      if (relative === 'scripts/import-pipeline/papers' || path.basename(source) === '__pycache__') return false
      if (path.basename(source) !== 'node_modules' && !LINKED.has(relative)) return true
      // The packages for the vectors take a gigabyte and may be missing: that step is a stand-in, which needs only the folder.
      if (relative !== 'scripts/similar/node_modules') links.push(relative)
      return false
    } })
  }
  links.forEach(link)
  for (const folder of ['scripts/import-pipeline/papers', 'scripts/similar/node_modules/@huggingface/transformers', 'imports', '.amp']) mkdirSync(path.join(root, folder), { recursive: true })
}

/** @param paperId the paper every command is about */
export function openWorkshop(paperId, base = mkdtempSync(path.join(os.tmpdir(), 'eqb-import-whole-'))) {
  const root = path.join(base, 'repo')
  const asr = path.join(base, 'asr/bin')
  for (const folder of [root, asr, path.join(base, 'home'), path.join(base, 'tmp')]) mkdirSync(folder, { recursive: true })
  if (!existsSync(path.join(root, 'scripts'))) copyRepository(root)
  const python = path.join(asr, 'python')
  writeFileSync(python, `#!/bin/sh\nexec "${process.execPath}" "${path.join(import.meta.dirname, 'recognisers.mjs')}" "$@"\n`)
  chmodSync(python, 0o755)
  const network = path.join(base, 'network.log')
  const env = { PATH: process.env.PATH, HOME: path.join(base, 'home'), TMPDIR: path.join(base, 'tmp'), LANG: 'C.UTF-8',
    NODE_OPTIONS: `--import ${pathToFileURL(path.join(import.meta.dirname, 'stand-ins.mjs')).href}`,
    EQB_IMPORT_WHOLE_ROOT: root, EQB_IMPORT_WHOLE_NETWORK_LOG: network, EQB_IMPORT_WHOLE_PAGES: path.join(base, 'pages'), NODE_COMPILE_CACHE: path.join(base, 'compiled'),
    EQB_ASR_VENV: path.join(base, 'asr'), EQB_CONNECTED_SPEECH_PYTHON: python, EQB_OVIS_FIGURE: 'off',
    // The done sheet notes missing word meanings in the project's folder, and only with a git remote to read them from.
    OTTER_VOCAB_PENDING: path.join(base, 'vocab/pending'), GIT_CEILING_DIRECTORIES: base,
    QUESTION_BANK_BUILD_ID: 'import-whole-check', ...SECRETS }
  const command = (name, ...args) => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(root, 'scripts/import-pipeline/fast-import.mjs'), name, paperId, ...args], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] })
    let output = ''
    for (const stream of [child.stdout, child.stderr]) stream.setEncoding('utf8').on('data', text => { output += text })
    child.on('error', reject)
    child.on('close', code => resolve({ code, output }))
  })
  const work = path.join(root, 'imports/ocr-proofread', paperId)
  const shop = {
    base, root, env, command, work, fast: path.join(work, 'fast'), paperDir: path.join(root, 'scripts/import-pipeline/papers', paperId),
    read: file => JSON.parse(readFileSync(path.join(root, file), 'utf8')),
    state: () => JSON.parse(readFileSync(path.join(work, 'fast/state.json'), 'utf8')),
    next: () => JSON.parse(readFileSync(path.join(work, 'fast/next.json'), 'utf8')),
    /** A command that has to go through. */
    async pass(name, ...args) {
      const { code, output } = await command(name, ...args)
      assert.equal(code, 0, `${name} 没有走通：\n${output.slice(-6000)}`)
      return output
    },
    /** A command that has to stop for a person (2) or fail (1), saying so. */
    async stop(expected, name, ...args) {
      const { code, output } = await command(name, ...args)
      assert.notEqual(code, 0, `${name} 应当停下（${expected}），却走通了`)
      assert.match(output, expected, `${name} 停的原因不对`)
      return output
    },
    bind(origin) { writeFileSync(path.join(root, '.amp/import-review-origin'), `${origin}\n`) },
    /** From here on the import works for the public site. Only the binding says so, as on a real machine. */
    goPublic(site) {
      Object.assign(env, { EQB_IMPORT_WHOLE_PUBLIC_AT: site.origin, EQB_IMPORT_WHOLE_PUBLIC_SITE: PUBLIC_SITE })
      shop.bind(PUBLIC_SITE)
    },
    /** The records `local-review.mjs up` leaves, for a Review this check answers itself. */
    localReview(origin, token) {
      const runtime = path.join(root, 'imports/local-review')
      mkdirSync(path.join(runtime, 'secrets'), { recursive: true })
      writeFileSync(path.join(runtime, 'secrets/agent.token'), token)
      writeFileSync(path.join(runtime, 'state.json'), JSON.stringify({ runtime, apiPid: process.pid, appPid: process.pid, apiOrigin: origin, appOrigin: origin }))
      delete env.EQB_IMPORT_WHOLE_PUBLIC_SITE
      shop.bind(origin)
    },
    assertStayedHere: () => assert.equal(existsSync(network) ? readFileSync(network, 'utf8') : '', '', '有程序想连到这台机器以外'),
    close: () => rmSync(base, { recursive: true, force: true }),
  }
  return shop
}
