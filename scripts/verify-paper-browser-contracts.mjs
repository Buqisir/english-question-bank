import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { canonicalAuthorityRef, paper2026ISuccessorCandidateAuthorityRef } from '../shared/paper-canonical/authority.mjs'
import { grammarFillScreenRulingForCanonicalConsumption } from '../shared/papersurface/blankRuling.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const scratch = mkdtempSync(path.join(os.tmpdir(), 'eqb-browser-contract-'))
const app = path.join(scratch, 'app')
const requireFromApp = createRequire(path.join(root, 'app/package.json'))
const { build } = await import(pathToFileURL(requireFromApp.resolve('vite')).href)
const viteCli = path.join(path.dirname(requireFromApp.resolve('vite/package.json')), 'bin/vite.js')

const mutations = [
  ['manifest', 'standards/paper-canonical/manifest-v85.json', value => { value.artifacts[0].sha256 = 'sha256:' + '0'.repeat(64) }],
  ['schema', 'schemas/paper-canonical/nck1-source-materialization-v16.schema.json', value => { value.type = 'array' }],
  ['profile', 'standards/paper-canonical/profiles/nck1-v18.json', value => { value.version = '888' }],
  ['family', 'standards/paper-canonical/families/reading-v1.json', value => { value.version = '888' }],
  ['adapter', 'standards/paper-canonical/adapters/source-adapters-v37.json', value => { value.version = '888' }],
  ['consumer', 'standards/paper-canonical/consumers/screen-v50.json', value => { value.contractDigest = 'sha256:' + '0'.repeat(64) }],
]
const invalidContract = /Invalid checked-in canonical authority|Invalid checked-in Consumer Contract/
const config = { root: app, configFile: path.join(app, 'vite.config.ts'), logLevel: 'silent', build: { write: false, modulePreload: false } }

try {
  for (const dir of ['shared', 'standards', 'schemas']) cpSync(path.join(root, dir), path.join(scratch, dir), { recursive: true })
  mkdirSync(app)
  for (const file of ['vite.config.ts', 'paperContractBrowserPlugin.ts', 'projectPaperContracts.mjs', 'package.json']) {
    cpSync(path.join(root, 'app', file), path.join(app, file))
  }
  symlinkSync(path.join(root, 'app/node_modules'), path.join(app, 'node_modules'), 'dir')
  writeFileSync(path.join(app, 'index.html'), '<script type="module" src="/probe.mjs"></script>')
  writeFileSync(path.join(app, 'probe.mjs'), `
    import { resolveCanonicalAuthority, canonicalAuthorityRef } from '../shared/paper-canonical/authority.mjs'
    import { resolveConsumerContract, consumerContractRefs } from '../shared/paper-canonical/consumers.mjs'
    import { grammarFillScreenRulingForCanonicalConsumption } from '../shared/papersurface/blankRuling.mjs'
    window.checkPaperAuthority = ref => resolveCanonicalAuthority(ref)
    window.checkPaperConsumer = ref => resolveConsumerContract(ref)
    window.paperRefs = [canonicalAuthorityRef, consumerContractRefs]
    window.checkGrammarFillRuling = grammarFillScreenRulingForCanonicalConsumption
  `)

  const built = await build(config)
  const chunks = (Array.isArray(built) ? built : [built]).flatMap(result => result.output).filter(entry => entry.type === 'chunk')
  const source = chunks.map(chunk => chunk.code).join('\n')
  assert(source.includes('manifestDigest') && source.includes('consumerId'), 'Exact digest bindings must survive the bundle')
  assert(!source.includes('Invalid checked-in canonical authority') && !source.includes('SCHEMA_DIGEST_MISMATCH'))
  assert(chunks.every(chunk => Object.keys(chunk.modules).every(id =>
    !id.includes('/schemas/paper-canonical/') && !/\/(manifest-v|source-adapters-v)/.test(id))))
  const browserGlobal = {}
  const evaluate = new Function('window', chunks.filter(chunk => chunk.isEntry).map(chunk => chunk.code).join('\n'))
  evaluate(browserGlobal)
  const [ref, consumerRefs] = browserGlobal.paperRefs
  assert(browserGlobal.checkPaperAuthority(ref).ok)
  for (const field of Object.keys(ref)) {
    assert.equal(browserGlobal.checkPaperAuthority({ ...ref, [field]: 'unknown' }).ok, false)
  }
  assert(browserGlobal.checkPaperConsumer(consumerRefs.screen).ok)
  for (const field of Object.keys(consumerRefs.screen)) {
    assert.equal(browserGlobal.checkPaperConsumer({ ...consumerRefs.screen, [field]: 'unknown' }).ok, false)
  }
  for (const authorityRef of [canonicalAuthorityRef, paper2026ISuccessorCandidateAuthorityRef]) {
    const consumption = { authorityRef, paperId: 'paper-2026-i' }
    assert.deepEqual(browserGlobal.checkGrammarFillRuling(consumption), grammarFillScreenRulingForCanonicalConsumption(consumption))
  }
  console.log('PASS projected reference lookup and bundle isolation')

  for (const [kind, relative, mutate] of mutations) {
    const file = path.join(scratch, relative)
    const original = readFileSync(file)
    const value = JSON.parse(original)
    mutate(value)
    writeFileSync(file, JSON.stringify(value))
    try {
      // Reuse vite.build in this very process after the control build. A
      // retained Node import cache or stale generated table must not pass.
      await assert.rejects(build(config), invalidContract)
      const cli = spawnSync(process.execPath, [viteCli, 'build'], {
        cwd: app, encoding: 'utf8', timeout: 30_000,
      })
      assert.equal(cli.status, 1, cli.stderr)
      assert.match(cli.stderr, invalidContract)
      console.log(`PASS ${kind} rejected by programmatic and CLI Vite builds`)
    } finally { writeFileSync(file, original) }
  }
} finally {
  rmSync(scratch, { recursive: true, force: true })
}
