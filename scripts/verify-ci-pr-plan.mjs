#!/usr/bin/env node
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { classifyActionsChanges, planPullRequest, parseRiskAdvice, applyAgentChoice } from './ci-pr-plan.mjs'

import {
  assertVerificationShardCoverage,
  createVerificationShards,
  DEFAULT_SCRIPT_SECONDS,
  verificationDurations,
  verificationShardCounts,
  verificationShardScripts,
} from './lib/verificationShards.mjs'
import { VERIFY_REQUIRED_JOBS, VERIFY_WORKER_JOBS } from './lib/verifyWorkflowJobs.mjs'
const shardKeysFor = lane => Array.from({ length: verificationShardCounts[lane] }, (_, index) => String(index + 1))

const identity = { head: 'a'.repeat(40), base: 'b'.repeat(40), pack: 'all' }
const suggestion = { head: identity.head, base: identity.base, pack: 'ui', reason: 'Only local presentation changed.' }
const block = advice => `<!-- eqb-risk-plan\n${JSON.stringify(advice)}\n-->`
assert.deepEqual(parseRiskAdvice(block(suggestion), identity), {
  status: 'valid', pack: 'ui', reason: suggestion.reason,
})
assert.equal(parseRiskAdvice(block({ ...suggestion, reason: 'Valid emoji 🧪' }), identity).status, 'valid')
for (const [body, status] of [
  [undefined, 'missing'], ['Ordinary PR body', 'missing'],
  [block({ ...suggestion, head: 'c'.repeat(40) }), 'stale'],
  [block({ ...suggestion, base: 'c'.repeat(40) }), 'stale'],
  [block({ ...suggestion, pack: 'security' }), 'invalid'],
  [block({ ...suggestion, extra: true }), 'invalid'],
  [block({ ...suggestion, reason: ' ' }), 'invalid'],
  [block({ ...suggestion, reason: 'a'.repeat(1001) }), 'invalid'],
  [block({ ...suggestion, reason: '\ud800' }), 'invalid'],
  [block({ ...suggestion, head: [identity.head] }), 'invalid'],
  [block({ ...suggestion, reason: 'line\n::error::injection' }), 'invalid'],
  [block(suggestion) + block(suggestion), 'invalid'],
  [block(suggestion).replace('"pack":"ui"', '"pack":"all","pack":"ui"'), 'invalid'],
  [block(suggestion).replace('"head":', '"pack":null,"head":'), 'invalid'],
  ['<!-- eqb-risk-plan\nnot JSON\n-->', 'invalid'],
  ['<!-- eqb-risk-plan', 'invalid'],
  [block(null), 'invalid'], [block([]), 'invalid'],
]) assert.equal(parseRiskAdvice(body, identity).status, status)
assert.equal(parseRiskAdvice(block({ ...suggestion, reason: '##[set-output]x $(exit 1); `echo nope` <b>data</b>' }), identity).status, 'valid',
  'reason remains data, never shell or instructions')

const change = (...paths) => ({ status: 'M', oldMode: '100644', newMode: '100644', paths })
const reviewEntryPaths = [
  'import-ops/lib/probe.mjs',
  'import-ops/public/owner-review.js',
  'scripts/import-pipeline/canonical-consumption-print-payload.mjs',
  'scripts/import-pipeline/ocr-source-references-version.mjs',
  'server/paper-import-ai/paragraphSummaries.mjs',
  'server/router/index.mjs',
  'scripts/import-pipeline/review.mjs',
  'server/answer-renderer.mjs',
  'server/paper-import/verifiedAnswerSource.mjs',
  'server/paper-import/answerSourceWorker.mjs',
  'server/paper-import/runAnswerSourceWorker.mjs',
  'server/paper-import/analyzedPackage.mjs',
  'server/paper-import/sourceReferences.mjs',
  'server/paper-import/sourceReferencePublication.mjs',
  'server/paper-import/sourceReferenceSemantics.mjs',
  'server/paper-import/pdfProductSet.mjs',
  'server/paper-import/spellingReview.mjs',
]
for (const [files, pack] of [
  ...reviewEntryPaths.map(file => [[file], 'all']),
  [['README.md'], 'ui'],
  [['docs/agents/testing-cadence.md'], 'ui'],
  [['docs/product/example.md'], 'ui'],
  [['DESIGN.md', 'PRODUCT.md'], 'ui'],
  [['app/src/features/paper-browse/paperBrowsePage.css'], 'feature'],
  [['app/src/features/draft-paper/DraftPaperWorkbench.css'], 'feature'],
  [['app/src/shared-ui/papersurface/PaperSurface.tsx'], 'all'],
  [['shared/paper-canonical/schema.mjs'], 'all'],
  [['server/print-renderer.mjs'], 'all'],
  [['server/paper-import/frozenProducts.mjs'], 'all'],
  [['scripts/import-pipeline/fast-import.mjs'], 'feature'],
  [['app/src/shared-ui/tokens.css'], 'ui'],
  [['app/src/concierge/conciergeSearch.ts'], 'feature'],
  [['test-fixtures/paper-import/example.json'], 'paper-data'],
  [['scripts/import-pipeline/papers/example/source.mjs'], 'import-paper'],
  [['server/paper-canonical/pdfRegionRaster.mjs'], 'all'],
  [['app/src/features/draft-paper/draftPaperPreviewHtml.ts'], 'all'],
  [['server/my-space/mySpace.mjs'], 'all'],
  [['server/import-review/importReviewStore.mjs'], 'all'],
  [['server/paper-import/storage.mjs'], 'all'],
  [['server/auth/password.mjs'], 'all'],
  [['app/src/auth/LoginPage.tsx'], 'all'],
  [['app/src/domain/questionBank.ts'], 'all'],
  [['schemas/paper.json'], 'all'],
  [['app/pnpm-lock.yaml'], 'all'],
  [['server/package.json'], 'all'],
  // Semantic seed #462: UI branding included shared draft/Paper and API changes.
  [['DESIGN.md', 'app/src/features/draft-paper/DraftPaperWorkbench.tsx', 'server/api.mjs'], 'all'],
  // Semantic seed #465: narrow model pin still changes protected coordinator/plugin code.
  [['.amp/plugins/nck1-analysis-agent.js', '.amp/plugins/source-intake-wakeup.js'], 'all'],
  [['server/api.mjs'], 'all'],
  [['scripts/amp-orb-deploy.mjs'], 'all'],
  [['.github/workflows/verify.yml'], 'all'],
  [['AGENTS.md'], 'all'],
  [['docs/agents/new-rule.md'], 'ui'],
  [['scripts/ci-pr-plan.mjs'], 'all'],
  [['scripts/lib/ampOrbCIPolicy.mjs'], 'all'],
  [['scripts/verify-ci.mjs'], 'all'],
  [['unknown.config'], 'all'],
  [['app/src/concierge/conciergeSearch.ts', 'server/auth/password.mjs'], 'all'],
  [['scripts/import-pipeline/papers/example/source.mjs', 'app/src/concierge/conciergeSearch.ts'], 'all'],
]) {
  const plan = classifyActionsChanges(files.map(file => change(file)))
  assert.equal(plan.pack, pack, files.join(','))
  assert(plan.scripts.length > 0, 'summary lists the nonempty executed pack')
  const chosen = applyAgentChoice(plan, parseRiskAdvice(block(suggestion), identity))
  // ui advice only ever contains its own scripts, so it is accepted only when
  // the classifier already selected ui; every other pack stays untouched.
  assert.equal(chosen.pack, pack, 'hard boundary wins; advice below the classifier is rejected')
  assert.deepEqual(chosen.scripts, plan.scripts)
}
for (const dangerous of [
  { ...change('README.md'), status: 'D', newMode: '000000' },
  { ...change('README.md'), oldMode: '100644', newMode: '120000' },
  { ...change('README.md'), newMode: '100755' },
  { ...change('AGENTS.md', 'README.md'), status: 'R' },
]) assert.equal(classifyActionsChanges([dangerous]).pack, 'all')
assert.equal(classifyActionsChanges([]).pack, 'all')
assert.equal(classifyActionsChanges([change('app/src/concierge/conciergeSearch.ts')], files => {
  if (files) throw new Error('classifier broken')
  return { scripts: ['scripts/verify-ci-pr-plan.mjs'] }
}).reason, 'classifier-failed')
assert.equal(classifyActionsChanges([change('app/src/concierge/conciergeSearch.ts')], files => files
  ? { risk: 'ordinary-local-feature', pack: 'ui', scripts: [] }
  : { scripts: ['scripts/verify-ci-pr-plan.mjs'] }).pack, 'all')
// Set-containment is the only ordering: advice is accepted only when its
// pack's script set contains every script the classifier already selected.
const realPlan = pack => JSON.parse(execFileSync(process.execPath,
  ['scripts/verify-ci.mjs', '--plan-json', '--pack', pack], { encoding: 'utf8' }))
const readRealPack = (_files, pack) => realPlan(pack)
const rejectedAdvice = applyAgentChoice(realPlan('feature'), { status: 'valid', pack: 'ui' }, readRealPack)
assert.equal(rejectedAdvice.pack, 'feature')
assert.equal(rejectedAdvice.reason, 'agent-advice-below-classifier')
assert.deepEqual(rejectedAdvice.scripts, realPlan('feature').scripts)
const fakeSecurityPlan = { pack: 'security', scripts: ['scripts/verify-auth-gate.mjs', 'scripts/verify-fake-only.mjs'] }
const crossDomainAdvice = applyAgentChoice(fakeSecurityPlan, { status: 'valid', pack: 'feature' }, readRealPack)
assert.equal(crossDomainAdvice.pack, 'security')
assert.equal(crossDomainAdvice.reason, 'agent-advice-below-classifier')
const upwardAdvice = applyAgentChoice(realPlan('feature'), { status: 'valid', pack: 'all' }, readRealPack)
assert.equal(upwardAdvice.pack, 'all')
assert.equal(upwardAdvice.reason, 'agent-selected')
const supersetAdvice = applyAgentChoice(realPlan('ui'), { status: 'valid', pack: 'feature' }, readRealPack)
assert.equal(supersetAdvice.pack, 'feature')
assert.equal(supersetAdvice.reason, 'agent-selected')
const selectionFailure = applyAgentChoice({ pack: 'feature' }, { status: 'valid', pack: 'ui' }, (_files, pack) => {
  if (pack === 'ui') throw new Error('cannot load selected registry pack')
  return { scripts: ['scripts/verify-ci-pr-plan.mjs'] }
})
assert.equal(selectionFailure.pack, 'all')
assert.equal(selectionFailure.reason, 'agent-selection-failed')
const malformedAdvice = parseRiskAdvice(block({ ...suggestion, reason: '\ud800' }), identity)
const unicodePlan = applyAgentChoice({ pack: 'feature' }, malformedAdvice)
assert.equal(execFileSync('jq', ['-er', '.pack'], { input: JSON.stringify(unicodePlan), encoding: 'utf8' }).trim(), 'all')

const repository = mkdtempSync(path.join(tmpdir(), 'eqb-ci-plan-'))
const runnerTemp = mkdtempSync(path.join(tmpdir(), 'eqb-ci-bootstrap-'))
const rawWorkflow = readFileSync(new URL('../.github/workflows/verify.yml', import.meta.url), 'utf8')
// Resolve the workflow's step and run aliases before applying the existing structure checks.
const commands = Object.fromEntries([...rawWorkflow.matchAll(/^        run: &(\w+) (.+(?:\n          .+)*)/gm)]
  .map(([, name, value]) => [name, value]))
const expandedCommands = rawWorkflow.replace(/^        run: [*&](\w+) ?(.*)$/gm,
  (_line, name, definition) => `        run: ${definition || commands[name]}`)
const steps = Object.fromEntries([...expandedCommands.matchAll(/^      - &(\w+)\n        name: (.+(?:\n {8,}.+)*)/gm)]
  .map(([, name, value]) => [name, value]))
const workflow = expandedCommands.replace(/^      - &\w+\n        name: /gm, '      - name: ')
  .replace(/^      - \*(\w+)$/gm, (_line, name) => `      - name: ${steps[name]}`)
const jobEntries = [...workflow.slice(workflow.indexOf('\njobs:')).matchAll(/^  ([a-z][a-z0-9-]*):\n([\s\S]*?)(?=^  [a-z][a-z0-9-]*:|$(?![\s\S]))/gm)]
const jobs = Object.fromEntries(jobEntries.map(([, name, body]) => [name, body]))
const workerNames = ['verify-shard', 'e2e-seams-1', 'e2e-seams-2', 'e2e-render']
assert.deepEqual(Object.keys(jobs), ['verify-shard', 'verify', 'e2e-seams-1', 'e2e-seams-2', 'e2e-render', 'e2e'],
  'preserve the exact v5 worker and required-check topology')
const verifyJobs = [jobs['verify-shard']]
const seamsJobs = ['e2e-seams-1', 'e2e-seams-2'].map(name => jobs[name])
const renderJobs = [jobs['e2e-render']]
// Matrix legs are named <prefix>-<shard>; together with the fixed seams and the
// two aggregates they are exactly the jobs deployment and ship tooling require.
const matrixShards = job => job.match(/^    strategy:\n      fail-fast: false\n      matrix:\n        shard: \[([0-9, ]+)\]\n/mu)?.[1]
  .split(',').map(value => value.trim())
const workflowWorkerJobs = []
for (const [lane, job, prefix] of [['verify', jobs['verify-shard'], 'verify'], ['e2e', jobs['e2e-render'], 'e2e-render']]) {
  assert.deepEqual(matrixShards(job), shardKeysFor(lane), `${lane}: matrix lists every shard 1..${verificationShardCounts[lane]}`)
  assert(job.includes(`    name: ${prefix}-\${{ matrix.shard }}\n`), `${lane}: matrix legs are named ${prefix}-N`)
  assert.equal(job.split('VERIFY_SHARD: ${{ matrix.shard }}').length - 1, lane === 'verify' ? 1 : 2,
    `${lane}: every shard-selecting step reads its own matrix shard`)
  workflowWorkerJobs.push(...shardKeysFor(lane).map(shard => `${prefix}-${shard}`))
}
workflowWorkerJobs.push(...seamsJobs.map((_job, index) => `e2e-seams-${index + 1}`))
assert.deepEqual([...workflowWorkerJobs].sort(), [...VERIFY_WORKER_JOBS].sort(), 'workflow workers match the shared topology')
assert.deepEqual(VERIFY_REQUIRED_JOBS, ['verify', 'e2e', ...workflowWorkerJobs].sort(), 'required jobs are the workflow jobs')
assert(VERIFY_WORKER_JOBS.length <= 18, 'leave two of the 20 concurrent Actions jobs for rollback and deploy')
const verifyJob = verifyJobs[0]
const checkoutShell = job => job.match(/- name: Verify natural PR checkout\n[\s\S]*?\n        run: \|\n((?: {10}.+\n)+)/u)?.[1]
const packShell = job => job.match(/- name: Select verification from the trusted PR base\n[\s\S]*?\n        run: \|\n((?: {10}.+\n)+)/u)?.[1]
assert(checkoutShell(verifyJob))
assert(packShell(verifyJob))
const selectionShell = checkoutShell(verifyJob) + packShell(verifyJob)
for (const name of workerNames) assert.equal(checkoutShell(jobs[name]), checkoutShell(verifyJob))
for (const worker of [...verifyJobs, ...renderJobs]) assert.equal(packShell(worker), packShell(verifyJob))
for (const worker of seamsJobs) assert.equal(packShell(worker), undefined, 'fixed seams do not select a pack')
for (const [lane, workers] of [['verify', verifyJobs], ['e2e', renderJobs]]) {
  for (const worker of workers) {
    assert(worker.includes(`--pack "$VERIFY_PACK" --lane ${lane} --shard "$VERIFY_SHARD" --jobs 2`))
  }
}
for (const worker of seamsJobs) assert(!worker.includes('verify:all'), 'fixed seams do not repeat pack preflight or scripts')
// BUB-771: a download of the code that hangs or fails is tried once more. Only that first
// download may fail without turning the job red; every check keeps its own result.
// Each file is read without the download pairs, so nothing else can carry the exemption.
const downloadPair = new RegExp([
  '(?<=^    steps:\\n)      - (?:&download_code\\n        )?name: Download the code\\n        id: download\\n(?:        #.*\\n)*',
  '        continue-on-error: true\\n        timeout-minutes: 3\\n        uses: actions/checkout@v4\\n',
  '        with: &download_options\\n(?:          .*\\n)+',
  '      - (?:&download_code_again\\n        )?name: Download the code again after a failure\\n',
  "        if: \\$\\{\\{ steps\\.download\\.outcome == 'failure' \\}\\}\\n        timeout-minutes: 5\\n",
  '        uses: actions/checkout@v4\\n        with: \\*download_options\\n(?=      - )',
].join(''), 'gmu')
const repeatedDownload = /(?<=^    steps:\n)      - \*download_code\n      - \*download_code_again\n(?=      - )/gmu
const withoutDownloads = source => source.replace(downloadPair, '').replace(repeatedDownload, '')
const downloadProblem = source => /^.*(?:continue-on-error|actions\/checkout@|download_code|download_options|id: download$|steps\.download\b|steps\.\*|steps\[).*$/imu.exec(withoutDownloads(source))?.[0]
const workflowsDir = new URL('../.github/workflows/', import.meta.url)
for (const file of readdirSync(workflowsDir).filter(name => /\.ya?ml$/u.test(name))) {
  const source = readFileSync(new URL(file, workflowsDir), 'utf8')
  assert.equal(downloadProblem(source), undefined, `${file}: a download is one 3-minute try and one 5-minute retry at the start of the job, and only the first try may fail`)
}
for (const [broken, from, to] of [
  ['a check may fail', '        run: node scripts/ci-reuse-preflight.mjs', '        continue-on-error: true\n        run: node scripts/ci-reuse-preflight.mjs'],
  ['a whole job may fail', '    runs-on: ubuntu-24.04\n', '    runs-on: ubuntu-24.04\n    continue-on-error: true\n'],
  ['the retry may fail', '        timeout-minutes: 5\n        uses:', '        continue-on-error: true\n        timeout-minutes: 5\n        uses:'],
  ['no retry in one job', '      - *download_code_again\n', ''],
  ['a plain download', '      - *download_code\n      - *download_code_again\n', '      - uses: actions/checkout@v4\n'],
  ['a check runs only after a failed download', "        if: ${{ steps.reuse.outputs.hit != 'true' }}", "        if: ${{ steps.download.outcome == 'failure' }}"],
  ['a download in other letters', '      - *download_code\n      - *download_code_again\n', '      - uses: Actions/Checkout@v4\n'],
  ['a check asks about any failed step', "        if: ${{ steps.reuse.outputs.hit != 'true' }}", "        if: ${{ contains(steps.*.outcome, 'failure') }}"],
]) {
  assert(rawWorkflow.includes(from), `${broken}: the text to break is there`)
  assert(downloadProblem(rawWorkflow.replace(from, () => to)), `the check above goes red when ${broken}`)
}
for (const name of workerNames) {
  const worker = jobs[name]
  assert(!/needs:|^    if:/m.test(worker), 'workers run independently on every natural event')
  for (const setup of ['actions/checkout@v4', 'actions/setup-node@v4',
    "fetch-depth: ${{ github.event_name != 'pull_request' && 1 || 0 }}",
    'persist-credentials: false', 'pnpm -C app install --frozen-lockfile', 'npm --prefix server ci',
    'pnpm -C app exec playwright install --no-shell chromium',
    'pnpm -C app exec playwright install-deps --dry-run chromium',
    'actions/cache/restore@v4', 'actions/cache/save@v4']) assert(worker.includes(setup), setup)
  // 2026-12-08: an uncached `--with-deps` apt download doubled Verify on a slow mirror.
  assert(!worker.includes('--with-deps'), 'Chromium libraries come from the cached apt step')
}
// Preflight reuse (BUB-676): on main's first attempt every worker first asks whether this exact
// commit already passed the whole Verify, and only that answer may skip the other steps.
const notReused = "steps.reuse.outputs.hit != 'true'"
const allowedConditions = new Set(['', '!cancelled() && ', "steps.lane.outputs.count != '0' && ",
  "(!(github.job == 'e2e-render') || steps.lane.outputs.count != '0') && ",
  "steps.apt_packages.outcome == 'success' && ", "always() && steps.apt_install.outputs.downloaded == 'true' && ",
].map(own => `\${{ ${own}${notReused} }}`))
for (const name of workerNames) {
  const [checkout, checkoutAgain, node, reuse, ...rest] = jobs[name].split(/^      - /mu).slice(1)
  assert(checkout.startsWith('name: Download the code\n') && checkoutAgain.startsWith('name: Download the code again after a failure\n')
    && node.startsWith('uses: actions/setup-node@v4'))
  assert(reuse.startsWith('name: Reuse the green preflight of this commit\n        id: reuse\n')
    && reuse.includes("if: ${{ github.event_name == 'push' && github.ref == 'refs/heads/main' && github.run_attempt == 1 }}")
    && reuse.includes('run: node scripts/ci-reuse-preflight.mjs'), `${name}: reuse is decided first, on main's first attempt only`)
  assert(rest.length > 5)
  for (const step of rest) {
    const conditions = [...step.matchAll(/^ {8}if: (.*)$/gmu)].map(match => match[1])
    assert(conditions.length === 1 && allowedConditions.has(conditions[0]), `${name}: a step may skip for a reused commit, an empty render lane or a cancelled run only: ${step.split('\n')[0]} ${conditions}`)
  }
}
assert.equal(workflow.split('steps.reuse.').length - 1, workflow.split(notReused).length - 1, 'nothing else reads the reuse answer')
const nonemptyLane = `if: \${{ steps.lane.outputs.count != '0' && ${notReused} }}`
for (const worker of renderJobs) {
  for (const name of ['Enable pinned pnpm', 'Install app dependencies', 'Install server dependencies',
    'Install render system dependencies', 'Install Chromium', 'Run selected verification pack (isolated render lane)']) {
    const step = worker.split('      - name: ').find(entry => entry.startsWith(`${name}\n`))
    assert(step?.includes(nonemptyLane), `${name}: require successful setup and a nonempty render lane`)
  }
}
const seamScripts = [
  'verify-draft-pagination-renderer.mjs',
  'verify-draft-pagination-dom-contract.mjs',
  'verify-a3-imposition.mjs',
  'verify-reorder-suggest.mjs',
  'verify-paper-normalization-grammar-fill-browser.mjs',
  'smoke-golden-path.mjs',
  'verify-friendly-export-warning.mjs',
]
const assignedSeams = seamsJobs.map(worker => [...worker.matchAll(/run: node scripts\/(?!ci-reuse-preflight)([^\s]+\.mjs)/g)].map(match => match[1]))
assert.deepEqual(assignedSeams, [
  [seamScripts[0], seamScripts[3], seamScripts[6]],
  [seamScripts[1], seamScripts[2], seamScripts[4], seamScripts[5]],
], 'balance fixed seams without changing their internal behavior')
assert.deepEqual(assignedSeams.flat().sort(), [...seamScripts].sort(), 'fixed seams form a disjoint full union')
for (const script of seamScripts) {
  assert.equal(workflow.split(`run: node scripts/${script}`).length - 1, 1, `${script} executes exactly once in every pack`)
  const seamStep = seamsJobs.flatMap(worker => worker.split('      - name:')).find(step => step.includes(`run: node scripts/${script}`))
  assert(seamStep && [...seamStep.matchAll(/\bif:.*/gu)].join() === `if: \${{ ${notReused} }}`, `${script} is mandatory unless this commit's preflight is reused`)
}
for (const [name, needs, variables] of [
  ['verify', ['verify-shard'], ['SHARDS_RESULT']],
  ['e2e', workerNames.slice(1), ['SEAMS_1_RESULT', 'SEAMS_2_RESULT', 'RENDER_RESULT']],
]) {
  const aggregate = jobs[name]
  assert(aggregate.includes(`    name: ${name}\n`))
  assert(aggregate.includes(`    needs: [${needs.join(', ')}]\n`))
  assert(aggregate.includes('    if: ${{ always() }}\n'))
  for (const [index, worker] of needs.entries()) assert(aggregate.includes(`${variables[index]}: \${{ needs.${worker}.result }}`))
  const shell = aggregate.match(/        run: \|\n([\s\S]*)/u)?.[1]
  assert(shell, 'exercise the actual aggregation shell')
  const results = ['success', 'failure', 'cancelled', 'skipped', '']
  const combinations = variables.reduce(states => states.flatMap(state => results.map(result => [...state, result])), [[]])
  // Batch the process launches through one shell; keep the complete result matrix.
  const assertions = combinations.map(combination => {
    const environment = variables.map((variable, index) => `${variable}='${combination[index]}'`).join(' ')
    const success = combination.every(result => result === 'success')
    return `if ${environment} bash -e -o pipefail -c "$1"; then ${success ? 'true' : 'exit 1'}; else ${success ? 'exit 1' : 'true'}; fi`
  }).join('\n')
  execFileSync('bash', ['-e', '-o', 'pipefail', '-c', assertions, 'aggregate-fixture', shell], { stdio: 'pipe' })

}
const systemInstall = job => job.match(/sudo apt-get install --yes [^\n]+/)?.[0]
assert(systemInstall(verifyJob))
for (const worker of [...verifyJobs, ...renderJobs]) assert.equal(systemInstall(worker), systemInstall(verifyJob), 'share the system dependency installer')
// Browser seams share the cached installer but select only Chromium's libraries (profile browser).
for (const worker of seamsJobs) {
  assert.equal(systemInstall(worker), systemInstall(verifyJob), 'browser seams share the cached system dependency installer')
  assert(worker.includes("startsWith(github.job, 'e2e-seams') && 'browser'"), 'browser seams retain Playwright OS dependencies only')
  assert(worker.includes('if [ "$VERIFY_TOOLCHAIN" != browser ]; then'), 'browser seams skip the render toolchain')
}
const laneShells = renderJobs.map(renderJob => {
  const shell = renderJob.match(/        run: \|\n(          lane=[\s\S]*?)\n      - name: Enable pinned pnpm/u)?.[1]
  assert(shell, 'exercise the actual render shard planning shell')
  return shell
})
const registry = JSON.parse(execFileSync(process.execPath, ['scripts/verify-ci.mjs', '--list-json'], { encoding: 'utf8' }))
for (const script of [
  'scripts/verify-verification-command-runner.mjs',
  'scripts/verify-verification-scheduler.mjs',
  'scripts/verify-ci-pr-plan.mjs',
  'scripts/verify-import-review-ocr-worker.mjs',
]) {
  assert(registry.packs.all.includes(script), `${script}: retain Full coverage`)
  for (const [pack, scripts] of Object.entries(registry.packs)) {
    if (pack !== 'all') assert(!scripts.includes(script), `${script}: exclude from ${pack}`)
  }
}
// Splitting the old storage wrapper retains every child exactly once in Full
// and keeps storage/Review regressions off ordinary feature and UI changes.
const storageChildren = [
  'scripts/verify-published-products-storage.mjs',
  'scripts/verify-import-review-upload-reuse.mjs',
  'scripts/verify-import-review-finalize-worker.mjs',
  'scripts/verify-import-review-detail-memory.mjs',
  'scripts/verify-import-review-bundle-reuse.mjs',
  'scripts/verify-import-review-file-hash.mjs',
  'scripts/verify-review-compatibility.mjs',
  'scripts/verify-review-build-identity.mjs',
  'scripts/verify-review-compatibility-store.mjs',
  'scripts/verify-review-subject-backfill.mjs',
  'scripts/verify-review-subject-backfill-automatic.mjs',
  'scripts/verify-review-eligibility.mjs',
  'scripts/verify-review-recovery.mjs',
  'scripts/verify-review-process-isolation.mjs',
  'scripts/verify-review-memory.mjs',
  'scripts/verify-review-publication-content.mjs',
  'scripts/verify-import-ops-prune.mjs',
]
for (const child of storageChildren) {
  // A split check is registered through its parts; check every part.
  for (const script of registry.splitChecks[child] ?? [child]) {
    assert.equal(registry.packs.all.filter(entry => entry === script).length, 1)
    assert(registry.packs.security.includes(script), `${script}: storage/Review coverage`)
    for (const pack of ['ui', 'feature', 'paper', 'paper-data', 'import-paper']) {
      assert(!registry.packs[pack].includes(script), `${script}: exclude from ${pack}`)
    }
  }
}
for (const file of reviewEntryPaths) {
  const plan = JSON.parse(execFileSync(process.execPath,
    ['scripts/verify-ci.mjs', '--plan-json', '--changed-file', file], { encoding: 'utf8' }))
  assert.equal(plan.pack, 'security', file)
  for (const script of storageChildren.flatMap(child => registry.splitChecks[child] ?? [child])) assert(plan.scripts.includes(script), `${file}: retain ${script}`)
}
for (const pack of Object.keys(registry.packs)) {
  const plan = (lane, shard = 'all') => JSON.parse(execFileSync(process.execPath,
    ['scripts/verify-ci.mjs', '--plan-json', '--pack', pack, '--lane', lane, '--shard', shard], { encoding: 'utf8' }))
  const complete = plan('all')
  const partition = []
  for (const lane of ['verify', 'e2e']) {
    const shards = shardKeysFor(lane).map(shard => plan(lane, shard))
    const scripts = shards.flatMap(shard => shard.scripts)
    assert.equal(new Set(scripts).size, scripts.length, `${pack}/${lane}: no duplicate shard scripts`)
    assert.deepEqual([...scripts].sort(), [...plan(lane).scripts].sort(), `${pack}/${lane}: preserve full lane union`)
    for (const shard of shards) assert.deepEqual(shard.preflight, complete.preflight, 'each shard retains diff/build preflight')
    partition.push(...scripts)
  }
  assert.equal(new Set(partition).size, partition.length, `${pack}: no duplicate pack scripts`)
  assert.deepEqual([...partition].sort(), [...complete.scripts].sort(), `${pack}: workers preserve the complete pack union`)
  assert.deepEqual(complete.scripts, registry.packs[pack], 'local Full remains unpartitioned')
}
// Packing: longest first onto the least-loaded runner, deterministic per script set.
{
  const durations = { a: 300, b: 290, c: 120, d: 100, e: 40, f: 30, g: 10, render: 200 }
  const seconds = script => durations[script] ?? DEFAULT_SCRIPT_SECONDS
  const policyOf = script => ({ serial: script === 'render' || script === 'c', exclusive: script === 'g' })
  const scripts = Object.keys(durations)
  const allocation = createVerificationShards(scripts, { count: 3, seconds, policyOf })
  assertVerificationShardCoverage(scripts, allocation, 3)
  const shardOf = script => Object.keys(allocation).find(key => allocation[key].includes(script))
  assert.equal(new Set(['a', 'b', 'render'].map(shardOf)).size, 3, 'the three longest scripts land on three runners')
  assert.notEqual(shardOf('render'), shardOf('c'), 'serialized render scripts are spread before they stack')
  for (const list of Object.values(allocation)) {
    if (list.includes('g')) assert.equal(list[0], 'g', 'an exclusive script starts first on its runner')
  }
  assert.deepEqual(createVerificationShards([...scripts].reverse(), { count: 3, seconds, policyOf }), allocation,
    'allocation is independent of registry order')
  const future = createVerificationShards([...scripts, 'future'], { count: 3, seconds, policyOf })
  assert.equal(Object.values(future).flat().filter(script => script === 'future').length, 1,
    'an unmeasured script gets exactly one destination')
  assert.throws(() => assertVerificationShardCoverage([...scripts, 'future'], allocation, 3), /missing/)
  assert.throws(() => assertVerificationShardCoverage(scripts.slice(1), allocation, 3), /stale/)
  assert.throws(() => assertVerificationShardCoverage(scripts, { ...allocation, '2': [...allocation['2'], 'a'] }, 3), /duplicate/)
  assert.throws(() => createVerificationShards([...scripts, 'a'], { count: 3, seconds }), /duplicate/)
  for (const invalid of [{ ...allocation, '4': [] }, { '1': allocation['1'], '2': allocation['2'] }, { ...allocation, extra: [] }]) {
    assert.throws(() => assertVerificationShardCoverage(scripts, invalid, 3), /expected exactly 1 through 3/)
  }
  for (const count of [0, 33, 1.5, undefined]) {
    assert.throws(() => createVerificationShards(scripts, { count, seconds }), /Invalid verify shard count/)
  }
  assert.throws(() => createVerificationShards(['x'], { count: 1, seconds: () => Number.NaN }), /Invalid verify duration/)
}
// Measured durations name only registered checks, so a retired check cannot
// keep skewing the packing.
for (const script of Object.keys(verificationDurations)) {
  assert(registry.scripts.includes(script), `stale duration entry: ${script}`)
}
for (const args of [
  ['--shard'], ['--shard', '3'], ['--shard', '1'], ['--lane', 'e2e', '--shard', String(verificationShardCounts.e2e + 1)],
  ['--lane', 'verify', '--shard', String(verificationShardCounts.verify + 1)], ['--lane', 'verify', '--shard', '0'],
  ['--lane', 'verify', '--shard', '1', '--shard', '2'], ['--lane', 'verify', '--shard', '1', '--shard'],
]) {
  assert.equal(spawnSync(process.execPath, ['scripts/verify-ci.mjs', '--plan-json', ...args]).status, 1,
    `invalid shard args cannot silently omit coverage: ${args.join(' ')}`)
}
const bootstrap = (base, head, tested) => execFileSync('bash', ['-e', '-o', 'pipefail', '-c', selectionShell], {
  cwd: repository, stdio: 'pipe', env: {
    ...process.env, BASE_SHA: base, HEAD_SHA: head, GITHUB_SHA: tested,
    GITHUB_EVENT_NAME: 'pull_request', GITHUB_WORKSPACE: repository, RUNNER_TEMP: runnerTemp,
    GITHUB_OUTPUT: path.join(runnerTemp, 'output'), GITHUB_STEP_SUMMARY: path.join(runnerTemp, 'summary'),
  },
})
const git = (...args) => execFileSync('git', args, { cwd: repository, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
const write = (file, contents) => {
  const absolute = path.join(repository, file)
  mkdirSync(path.dirname(absolute), { recursive: true })
  writeFileSync(absolute, contents)
}
const commit = label => { git('add', '.'); git('commit', '-qm', label); return git('rev-parse', 'HEAD') }
try {
  const runLanePlan = (pack, laneShell, shard) => execFileSync('bash', ['-e', '-o', 'pipefail', '-c', laneShell], {
    cwd: new URL('..', import.meta.url), stdio: 'pipe', env: {
      ...process.env, VERIFY_PACK: pack, VERIFY_SHARD: shard, RUNNER_TEMP: runnerTemp,
      GITHUB_OUTPUT: path.join(runnerTemp, 'lane-output'), GITHUB_STEP_SUMMARY: path.join(runnerTemp, 'lane-summary'),
    },
  })
  assert.equal(laneShells.length, 1, 'one render matrix job plans every render shard')
  for (const laneShell of laneShells) {
    const emptyPacks = new Set()
    for (const pack of ['all', 'ui', 'feature', 'paper-data', 'import-paper']) {
      let packTotal = 0
      for (const shard of shardKeysFor('e2e')) {
        const count = JSON.parse(execFileSync(process.execPath, ['scripts/verify-ci.mjs', '--plan-json', '--pack', pack,
          '--lane', 'e2e', '--shard', shard], { encoding: 'utf8' })).scripts.length
        packTotal += count
        const output = runLanePlan(pack, laneShell, shard).toString()
        assert(readFileSync(path.join(runnerTemp, 'lane-output'), 'utf8').endsWith(`count=${count}\n`),
          `${pack}/${shard}: extra setup/execution follows actual selected scripts`)
        assert.equal(output.includes('所选 pack 合法空集合 (scripts=0)'), count === 0, 'successful empty shard records its legitimate selected-pack empty set')
      }
      if (packTotal === 0) emptyPacks.add(pack)
    }
    assert.deepEqual([...emptyPacks].sort(), ['paper-data', 'ui'], 'only packs without render scripts plan empty render shards')
    assert.throws(() => runLanePlan('invalid-pack', laneShell, '1'), 'lane planning errors fail the job instead of skipping coverage')
  }
  git('init', '-q', '-b', 'main')
  git('config', 'user.name', 'CI fixture')
  git('config', 'user.email', 'ci-fixture@example.invalid')
  git('config', 'commit.gpgsign', 'false')
  write('app/src/concierge/conciergeSearch.ts', 'export const fixture = 1\n')
  write('scripts/verify-ci.mjs', "console.log(JSON.stringify({ pack: 'all', agentAdvice: { reason: '##[set-output]x' } }))\n")
  const base = commit('base')
  write('app/src/concierge/conciergeSearch.ts', 'export const fixture = 2\n')
  const head = commit('candidate')
  const tree = git('rev-parse', 'HEAD^{tree}')
  const tested = git('commit-tree', tree, '-p', base, '-p', head, '-m', 'test merge')
  git('checkout', '-q', '--detach', tested)
  const bootstrapOutput = bootstrap(base, head, tested).toString()
  assert(!bootstrapOutput.includes('##[set-output]'), 'actual workflow keeps command-like data out of runner stdout')
  assert(readFileSync(path.join(runnerTemp, 'summary'), 'utf8').includes('##[set-output]x'))
  assert.equal(JSON.parse(readFileSync(path.join(runnerTemp, 'eqb-verification-plan.json'), 'utf8')).pack, 'all')
  assert.throws(() => bootstrap(base, base, tested), 'bootstrap rejects stale head even without a base planner')
  const plan = planPullRequest({ repository, base, head, tested })
  assert.equal(plan.pack, 'all', 'no advice falls back to Full')
  assert.equal(plan.classifierPack, 'feature')
  assert.equal(plan.policySource, base)
  assert(plan.scripts.includes('scripts/verify-restart1-local-search-intent.mjs'))
  const eventPath = path.join(runnerTemp, 'event.json')
  for (const [body, status, expectedPack] of [
    [block({ head, base, pack: 'ui', reason: 'Request less coverage' }), 'valid', 'feature'],
    [block({ head, base, pack: 'feature', reason: 'Feature consumers changed' }), 'valid', 'feature'],
    [block({ head, base, pack: 'all', reason: 'Broader uncertainty' }), 'valid', 'all'],
    [undefined, 'missing', 'all'], [block(suggestion), 'stale', 'all'], ['<!-- eqb-risk-plan\n!\n-->', 'invalid', 'all'],
  ]) {
    writeFileSync(eventPath, JSON.stringify({ pull_request: { head: { sha: head }, base: { sha: base }, body } }))
    const actual = planPullRequest({ repository, base, head, tested, eventPath })
    assert.equal(actual.agentAdvice.status, status)
    assert.equal(actual.pack, expectedPack)
    assert.equal(actual.classifierPack, 'feature')
    assert.equal(actual.head, head)
    const expected = JSON.parse(execFileSync(process.execPath, ['scripts/verify-ci.mjs', '--plan-json', '--pack', expectedPack], { encoding: 'utf8' }))
    assert.deepEqual(actual.scripts, expected.scripts, 'execute the exact existing pack, not classifier scripts with a changed label')
  }
  for (const contents of ['bad JSON', '{}']) {
    writeFileSync(eventPath, contents)
    const actual = planPullRequest({ repository, base, head, tested, eventPath })
    assert.equal(actual.pack, 'all')
    assert.deepEqual(actual.scripts, plan.scripts)
    assert.equal(actual.agentAdvice.status, 'invalid')
  }
  rmSync(eventPath)
  assert.equal(planPullRequest({ repository, base, head, tested, eventPath }).agentAdvice.detail, 'event-unreadable')
  assert.throws(() => planPullRequest({ repository, base: head, head: base, tested }), /exact PR test merge/)
  write('app/src/concierge/conciergeSearch.ts', 'dirty after identity\n')
  assert.throws(() => planPullRequest({ repository, base, head, tested }), /exact PR test merge/)
  git('checkout', '--', '.')
  git('checkout', '-q', '--detach', head)
  write('scripts/verify-ci.mjs', "throw new Error('candidate classifier must never execute')\n")
  const maliciousHead = commit('candidate policy change')
  const maliciousMerge = git('commit-tree', git('rev-parse', 'HEAD^{tree}'), '-p', base, '-p', maliciousHead, '-m', 'test merge')
  git('checkout', '-q', '--detach', maliciousMerge)
  assert.equal(planPullRequest({ repository, base, head: maliciousHead, tested: maliciousMerge }).pack, 'all')
  writeFileSync(eventPath, JSON.stringify({ pull_request: {
    head: { sha: maliciousHead }, base: { sha: base },
    body: block({ head: maliciousHead, base, pack: 'ui', reason: 'Try to override protected files' }),
  } }))
  const protectedPlan = planPullRequest({ repository, base, head: maliciousHead, tested: maliciousMerge, eventPath })
  assert.equal(protectedPlan.pack, 'all', 'valid lower-pack advice cannot override hard boundaries')
  assert.equal(protectedPlan.agentAdvice.pack, 'ui')
  assert.equal(protectedPlan.reason, 'protected-path')
  const reversed = git('commit-tree', tree, '-p', head, '-p', base, '-m', 'reversed')
  git('checkout', '-q', '--detach', reversed)
  assert.throws(() => planPullRequest({ repository, base, head, tested: reversed }), /exact PR test merge/)
  const wrongTree = git('commit-tree', git('rev-parse', `${base}^{tree}`), '-p', base, '-p', head, '-m', 'wrong tree')
  git('checkout', '-q', '--detach', wrongTree)
  assert.throws(() => planPullRequest({ repository, base, head, tested: wrongTree }), /contain its current base/)
  assert.throws(() => bootstrap(base, head, wrongTree), 'bootstrap rejects wrong tree even without a base planner')
} finally {
  rmSync(repository, { recursive: true, force: true })
  rmSync(runnerTemp, { recursive: true, force: true })
}

// A natural rollout cannot reduce before the planner exists on main.
assert(workflow.includes('"$BASE_SHA:scripts/ci-pr-plan.mjs"'))
assert(workflow.includes('node "$trusted/scripts/ci-pr-plan.mjs"'))
assert(workflow.includes('node scripts/verify-ci.mjs --plan-json --pack all'))
assert(workflow.includes('"$GITHUB_SHA" "$GITHUB_EVENT_PATH"'))
assert(workflow.includes("pack=$(jq -er '.pack'"), 'execution reads the trusted resolved pack')
assert(!/^\s*cat "\$plan"\s*$/mu.test(selectionShell), 'untrusted reason must never be printed as an Actions stdout command')
assert(workflow.includes("github.event.pull_request.head.sha) || 'Verify' }}"),
  'main run.name must remain Verify for the deployment authority reader')
// Split checks: a pack that selects any part of a parent check selects every
// part, and changing a part file routes like changing its parent.
assert(Object.keys(registry.splitChecks).length >= 3, 'list-json exposes split checks')
for (const [parent, parts] of Object.entries(registry.splitChecks)) {
  assert(!registry.scripts.includes(parent) || parts.includes(parent), `${parent} is registered only through its parts`)
  for (const [pack, scripts] of Object.entries(registry.packs)) {
    const selected = parts.filter(part => scripts.includes(part))
    assert(selected.length === 0 || selected.length === parts.length, `${pack} selects all or none of ${parent}`)
  }
  const routeOf = file => JSON.parse(execFileSync(process.execPath,
    ['scripts/verify-ci.mjs', '--plan-json', '--changed-file', file], { encoding: 'utf8' }))
  const parentRoute = routeOf(parent)
  for (const part of parts) {
    const partRoute = routeOf(part)
    assert(parts.every(other => partRoute.scripts.includes(other)), `changing ${part} runs every part of ${parent}`)
    assert(['all', parentRoute.pack].includes(partRoute.pack) || partRoute.scripts.length >= parentRoute.scripts.length,
      `changing ${part} routes at least as wide as ${parent}`)
  }
}
console.log('verify-ci-pr-plan: PASS (risk packs, escalation, immutable identities, candidate policy isolation)')
