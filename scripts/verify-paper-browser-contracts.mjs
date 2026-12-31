import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { canonicalAuthorityRef, canonicalAuthorityReferences, paper2026ISuccessorCandidateAuthorityRef, resolveCanonicalAuthority } from '../shared/paper-canonical/authority.mjs'
import { projectVisibleStructureProfiles, visibleStructureProfile } from '../shared/paper-canonical/visibleStructureProfiles.mjs'
import { grammarFillScreenRulingForCanonicalConsumption } from '../shared/papersurface/blankRuling.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const scratch = mkdtempSync(path.join(os.tmpdir(), 'eqb-browser-contract-'))
const app = path.join(scratch, 'app')
const requireFromApp = createRequire(path.join(root, 'app/package.json'))
const { build, loadConfigFromFile } = await import(pathToFileURL(requireFromApp.resolve('vite')).href)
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
const moduleChunks = built => (Array.isArray(built) ? built : [built])
  .flatMap(result => result.output).filter(entry => entry.type === 'chunk')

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
    import { visibleStructureProfile } from '../shared/paper-canonical/visibleStructureProfiles.mjs'
    import { assertScreenContractBindings } from '../shared/paper-canonical/screenContractBindings.mjs'
    window.checkPaperProfile = visibleStructureProfile
    window.checkScreenContractBindings = assertScreenContractBindings
    window.checkPaperAuthority = ref => resolveCanonicalAuthority(ref)
    window.checkPaperConsumer = ref => resolveConsumerContract(ref)
    window.paperRefs = [canonicalAuthorityRef, consumerContractRefs]
    window.checkGrammarFillRuling = grammarFillScreenRulingForCanonicalConsumption
  `)

  // Reuse the exact plugin instance, including buildStart's cached field.
  async function probeConfig() {
    const loaded = await loadConfigFromFile({ command: 'build', mode: 'production' }, path.join(app, 'vite.config.ts'), app, 'silent')
    assert(loaded)
    return { ...loaded.config, root: app, configFile: false, logLevel: 'silent', build: { ...loaded.config.build, write: false, modulePreload: false } }
  }
  const config = await probeConfig()
  const rejectMutant = config => assert.rejects(build(config), invalidContract)
  const chunks = moduleChunks(await build(config))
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
  const v22 = canonicalAuthorityReferences.find(authority => authority.manifestVersion === '22')
  assert(v22)
  assert.doesNotThrow(() => browserGlobal.checkScreenContractBindings({ authorityRef: v22 }))
  assert.throws(() => browserGlobal.checkScreenContractBindings({ authorityRef: ref }), /screen consumer contract/)
  assert.doesNotThrow(() => browserGlobal.checkScreenContractBindings({ authorityRef: ref, consumerContractRef: consumerRefs.screen }))

  const projection = JSON.parse(JSON.stringify(projectVisibleStructureProfiles(resolveCanonicalAuthority)))
  for (const [key, bindings] of Object.entries(projection.authorityProfiles)) {
    const [manifestId, manifestVersion, manifestDigest] = key.split('@')
    const authority = { manifestId, manifestVersion, manifestDigest }
    for (const binding of bindings) {
      const node = visibleStructureProfile(authority, binding)
      const browser = browserGlobal.checkPaperProfile(authority, binding)
      assert.deepEqual(browser, projection.profiles[`${binding.profileId}@${binding.profileVersion}`])
      assert.equal(browser.digest, binding.profileDigest)
      assert.deepEqual(browser.parts.flatMap(part => part.sections.flatMap(section => section.slots.map(slot => slot.slotId))),
        node.parts.flatMap(part => part.sections.flatMap(section => section.slots.filter(slot => slot.activation === 'canonical_group').map(slot => slot.slotId))))
      assert.equal(browserGlobal.checkPaperProfile(authority, { ...binding, profileDigest: 'tampered' }), null)
    }
  }
  const appDir = path.join(root, 'app')
  const distIndex = process.argv.indexOf('--out-dist')
  const outDir = distIndex < 0 ? null : path.resolve(process.argv[distIndex + 1])
  if (outDir && existsSync(outDir)) throw new Error('The optional app artifact directory must be new')
  const realChunks = moduleChunks(await build({
    root: appDir, configFile: path.join(appDir, 'vite.config.ts'), logLevel: 'warn',
    build: outDir ? { outDir } : { write: false },
  }))
  const modules = new Set(realChunks.flatMap(chunk => Object.keys(chunk.modules).map(id => id.replaceAll('\\', '/'))))
  assert([...modules].some(id => id.endsWith('/src/features/paper-browse/PaperBrowsePage.tsx')), 'must inspect the real Paper Browse entry')
  assert([...modules].some(id => id.endsWith('/visibleStructureProfiles.browser.mjs')), 'must exercise the browser profile projection')
  // readingFigureLayout validates untrusted runtime measurement payloads.
  // It needs these schemas after build, independently of static closure checks.
  const runtimeLayoutSchemas = new Set([
    'reading-source-layout-measurement-v1.schema.json',
    'reading-source-layout-measurement-v2.schema.json',
    'reading-option-figure-source-layout-intent-v1.schema.json',
  ])
  const rawAuthority = [...modules].filter(id =>
    /\/standards\/paper-canonical\/(?:manifest-v\d+\.json|profiles\/|adapters\/source-adapters-v)|\/visibleStructureProfiles\.mjs$/.test(id)
    || (/\/schemas\/paper-canonical\//.test(id) && !runtimeLayoutSchemas.has(path.basename(id))))
  assert.deepEqual(rawAuthority, [], 'real app ships generated profiles and bindings without original authority JSON')
  assert(realChunks.every(chunk => !/Invalid checked-in canonical authority|SCHEMA_DIGEST_MISMATCH/.test(chunk.code)))
  console.log(`PASS real App module graph: ${realChunks.length} chunks, ${modules.size} modules`)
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
      await rejectMutant(config)
      const cli = spawnSync(process.execPath, [viteCli, 'build'], {
        cwd: app, encoding: 'utf8', timeout: 30_000,
      })
      assert.equal(cli.status, 1, cli.stderr)
      assert.match(cli.stderr, invalidContract)
      console.log(`PASS ${kind} rejected by programmatic and CLI Vite builds`)
    } finally { writeFileSync(file, original) }
  }
  assert(moduleChunks(await build(config)).some(chunk => chunk.isEntry), 'restored inputs build on the same plugin instance')
  if (process.argv.includes('--verify-stale-mutation')) {
    const plugin = path.join(app, 'paperContractBrowserPlugin.ts')
    const originalPlugin = readFileSync(plugin, 'utf8')
    const faultyPlugin = originalPlugin.replace('      checkedData = undefined', '      if (checkedData) return')
    assert.notEqual(faultyPlugin, originalPlugin)
    const [, relative, mutate] = mutations[0]
    const input = path.join(scratch, relative)
    const cleanInput = readFileSync(input)
    try {
      writeFileSync(plugin, faultyPlugin)
      const faultyConfig = await probeConfig()
      await build(faultyConfig)
      const value = JSON.parse(cleanInput)
      mutate(value)
      writeFileSync(input, JSON.stringify(value))
      await assert.rejects(rejectMutant(faultyConfig), /Missing expected rejection/)
      console.log('PASS: the build guard turns red when an already validated projection is incorrectly reused')
    } finally {
      writeFileSync(input, cleanInput)
      writeFileSync(plugin, originalPlugin)
    }
  }

} finally {
  rmSync(scratch, { recursive: true, force: true })
}
