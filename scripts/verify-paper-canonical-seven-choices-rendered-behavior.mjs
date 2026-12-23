#!/usr/bin/env node

import { routePaperBrowseOpenScreen } from './lib/paperBrowseOpenScreenFixture.mjs'
import assert from 'node:assert/strict'
import { assertPaperTextSelectable } from './lib/selectionCoverage.mjs'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

import { compileCanonicalPaper } from '../shared/paper-canonical/compiler.mjs'
import {
  projectCanonicalConsumerGroup,
} from '../shared/paper-canonical/consumerProjection.mjs'
import { projectCanonicalPaper } from '../shared/paper-canonical/projector.mjs'
import { resolveCanonicalAuthority } from '../shared/paper-canonical/authority.mjs'
import { consumerContractRefs } from '../shared/paper-canonical/consumers.mjs'
import { blankPresentationParagraphs } from '../shared/paper-canonical/blankPresentation.mjs'
import { createCanonicalConsumerRuntime } from '../server/paper-canonical/consumerRuntime.mjs'
import {
  buildCanonicalConsumptionSurfaceData,
} from '../shared/paper-normalization/canonicalPaperGroupSurfaceAdapter.mjs'
import { buildPrintHtml } from '../server/print-renderer.mjs'
import {
  createFileSystemCanonicalPublicationStore,
  loadPaperForConsumption,
  publishCanonicalPaperPublication,
} from '../server/paper-canonical/publication.mjs'
import {
  makeSevenChoicesCanonicalReferenceFixture,
} from '../test-fixtures/paper-canonical/sevenChoicesReferenceFixture.mjs'

// Different lengths and unpaired underscores must not become a global trim.
for (const [left, right, expectedLeft, expectedRight] of [
  ['Before ___', '___ after.', 'Before ', ' after.'],
  ['___', '___, next.', '', ', next.'],
  ['Before ____', '___ after.', 'Before ____', '___ after.'],
  ['Before ___', '__ after.', 'Before ___', '__ after.'],
  ['Before ___ ', '___ after.', 'Before ___ ', '___ after.'],
  ['Other ___ text ', ' after.', 'Other ___ text ', ' after.'],
]) {
  const original = { groupType: 'sevenChoices', paragraphs: [{ paragraphId: 'p', nodes: [
    { type: 'text', text: left },
    { type: 'blank', blankId: 'b', questionId: 'q', questionNo: 37 },
    { type: 'text', text: right },
  ] }] }
  const snapshot = structuredClone(original)
  for (const ref of [consumerContractRefs.screen, consumerContractRefs.print_pdf]) {
    assert.deepEqual(blankPresentationParagraphs(original, ref)[0].nodes,
      [{ type: 'text', text: expectedLeft }, original.paragraphs[0].nodes[1], { type: 'text', text: expectedRight }])
  }
  assert.deepEqual(original, snapshot, 'presentation never changes canonical nodes')
  assert.deepEqual(blankPresentationParagraphs(original), original.paragraphs)
  assert.deepEqual(blankPresentationParagraphs({ ...original, groupType: 'cloze' }, consumerContractRefs.screen), original.paragraphs)
}
const oldScreen = JSON.parse(readFileSync('standards/paper-canonical/consumers/screen-v40.json', 'utf8'))
const oldRef = { id: oldScreen.consumerId, version: oldScreen.version, digest: oldScreen.contractDigest }
const legacyRoot = 'test-fixtures/paper-canonical/publications/ticket-31-canary-v1/store'
const legacyDb = new DatabaseSync(path.join(legacyRoot, 'publication.sqlite'), { readOnly: true })
try {
  const loaded = createCanonicalConsumerRuntime({ rootDir: legacyRoot, db: legacyDb })
    .load({ paperId: 'paper-960d0f8d', consumerId: 'screen' })
  const input = { consumption: loaded, familyContractId: 'seven-choices', groupId: 'group-960d0f8d-seven-choices' }
  const original = projectCanonicalConsumerGroup(input)
  const before = JSON.stringify(original)
  assert.equal(original.paragraphs.filter(p => p.nodes.some(n => n.text?.includes('___'))).length, 5)
  assert.deepEqual(blankPresentationParagraphs(original, oldRef), original.paragraphs)
  const screen = buildCanonicalConsumptionSurfaceData(input)
  assert.equal(JSON.stringify(screen.surfaceData.semanticParagraphs).includes('___'), false)
  assert.equal(screen.semanticDigest, original.semanticSignature)
  assert.equal(JSON.stringify(projectCanonicalConsumerGroup(input)), before)
  assert.equal(blankPresentationParagraphs(original, consumerContractRefs.print_pdf)
    .flatMap(p => p.nodes).filter(n => n.type === 'blank').length, 5)
} finally {
  legacyDb.close()
}

const fixture = makeSevenChoicesCanonicalReferenceFixture('paper-2026-i')
const compilation = compileCanonicalPaper(fixture.request)
assert.equal(compilation.disposition, 'ready')

const projected = projectCanonicalPaper({
  plan: compilation.artifacts.canonicalPaper.paperPlan,
  groups: compilation.artifacts.canonicalPaper.questionGroups,
  sourceCapture: compilation.artifacts.sourceCapture,
  authorityClosure: resolveCanonicalAuthority(
    compilation.artifacts.canonicalPaper.paperPlan.authorityRef,
  ).closure,
})
const occurrence = projected.nodes.find(
  (node) => node.kind === 'group' && node.familyContractId === 'seven-choices',
)
assert.ok(occurrence)

const consumption = {
  disposition: 'ready',
  paperId: fixture.paperId,
  selections: [{
    mode: 'canonical',
    familyContractId: 'seven-choices',
    groupIds: [occurrence.groupId],
    projectedOccurrences: [occurrence],
  }],
}
const browserConsumption = {
  ...consumption,
  selections: [...new Set(
    projected.nodes
      .filter((node) => node.kind === 'group')
      .map((node) => node.familyContractId),
  )].map((familyContractId) => {
    const projectedOccurrences = projected.nodes.filter(
      (node) =>
        node.kind === 'group'
        && node.familyContractId === familyContractId,
    )
    return {
      mode: familyContractId === 'seven-choices' ? 'canonical' : 'legacy',
      familyContractId,
      groupIds: projectedOccurrences.map((node) => node.groupId),
      projectedOccurrences,
    }
  }),
}
const group = projectCanonicalConsumerGroup({
  consumption,
  familyContractId: 'seven-choices',
  groupId: occurrence.groupId,
})

assert.equal(group.groupType, 'sevenChoices')
assert.equal(group.questions.length, 5)
assert.deepEqual(group.questions.map((question) => question.options.length), [0, 0, 0, 0, 0])
assert.equal(group.questionBlankPairs.length, 5)
assert.equal(group.optionBank.options.length, 7)
assert.equal(group.optionBank.bankId, occurrence.choices.bankId)
assert.equal(new Set(group.questionBlankPairs.map((pair) => pair.questionId)).size, 5)
assert.equal(new Set(group.questionBlankPairs.map((pair) => pair.blankId)).size, 5)
assert.equal(new Set(group.optionBank.options.map((option) => option.optionId)).size, 7)
assert.equal(typeof group.semanticSignature, 'string')
assert.equal(typeof group.occurrenceSignature, 'string')

async function assertWholePaperLoaderSelections() {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'eqb-seven-loader-'))
  const db = new DatabaseSync(path.join(rootDir, 'publication.sqlite'))
  try {
    publishCanonicalPaperPublication({
      rootDir,
      db,
      request: fixture.request,
      sourceAssetVersion: 1,
      sourceAsset: fixture.sourceAsset,
    })
    const store = createFileSystemCanonicalPublicationStore({ rootDir, db })
    for (const consumerContract of [
      consumerContractRefs.screen,
      consumerContractRefs.print_pdf,
    ]) {
      const loaded = await loadPaperForConsumption({
        paperId: fixture.paperId,
        consumerContract,
      }, store)
      assert.equal(
        loaded.disposition,
        'ready',
        JSON.stringify(loaded.diagnostics),
      )
      const selection = loaded.selections.find(
        (candidate) => candidate.familyContractId === 'seven-choices',
      )
      assert.equal(selection?.mode, 'canonical')
      const loadedGroup = projectCanonicalConsumerGroup({
        consumption: loaded,
        familyContractId: 'seven-choices',
        groupId: occurrence.groupId,
      })
      assert.equal(loadedGroup.semanticSignature, group.semanticSignature)
      assert.equal(loadedGroup.occurrenceSignature, group.occurrenceSignature)
    }
  } finally {
    db.close()
    rmSync(rootDir, { recursive: true, force: true })
  }
}

await assertWholePaperLoaderSelections()

function projectRejectedOccurrence(mutator) {
  const invalid = structuredClone(consumption)
  mutator(invalid.selections[0].projectedOccurrences[0])
  assert.throws(
    () => projectCanonicalConsumerGroup({
      consumption: invalid,
      familyContractId: 'seven-choices',
      groupId: occurrence.groupId,
    }),
    { code: 'CANONICAL_CONSUMPTION_REJECTED' },
  )
}

projectRejectedOccurrence((candidate) => {
  candidate.choices = {
    ownership: 'per_question',
    sets: candidate.questionBlankPairs.map(({ questionId }) => ({
      questionId,
      options: structuredClone(occurrence.choices.options),
    })),
  }
})
projectRejectedOccurrence((candidate) => {
  candidate.questionBlankPairs[0].choices =
    structuredClone(occurrence.choices.options)
})

const surface = buildCanonicalConsumptionSurfaceData({
  consumption,
  familyContractId: 'seven-choices',
  groupId: occurrence.groupId,
})
assert.equal(surface.surfaceData.questions.length, 5)
assert.equal(surface.optionBank.options.length, 7)
assert.equal(surface.questionBlankPairs.length, 5)
assert.equal(surface.semanticDigest, group.semanticSignature)
assert.equal(surface.occurrenceSignature, group.occurrenceSignature)

const asset = JSON.parse(new TextDecoder().decode(fixture.sourceAsset))
for (const selection of browserConsumption.selections) {
  if (selection.familyContractId === 'cloze') {
    selection.groupIds = Object.values(asset.content.groups)
      .filter((candidate) => candidate.groupType === 'cloze')
      .map((candidate) => candidate.groupId)
  } else if (selection.familyContractId === 'grammar-fill') {
    selection.groupIds = Object.values(asset.content.groups)
      .filter((candidate) => candidate.groupType === 'grammarFill')
      .map((candidate) => candidate.groupId)
  } else if (selection.familyContractId === 'reading') {
    selection.groupIds = Object.values(asset.content.groups)
      .filter((candidate) => candidate.groupType === 'reading')
      .map((candidate) => candidate.groupId)
  } else if (selection.familyContractId === 'application-writing') {
    selection.groupIds = Object.values(asset.content.groups)
      .filter((candidate) =>
        candidate.groupType === 'writing'
        && asset.content.writingTasks?.[candidate.writingTaskId]?.taskType
          === 'application')
      .map((candidate) => candidate.groupId)
  }
}
const sourceGroup = asset.content.groups[occurrence.groupId]
const repeatedBank = sourceGroup.optionBank.map((option) => ({
  label: option.label,
  content: option.text,
}))
const item = {
  detail: {
    id: occurrence.groupId,
    paperId: fixture.paperId,
    title: sourceGroup.title,
    source: asset.paper.title,
    groupType: 'seven_choices',
    passage: {
      title: sourceGroup.title,
      materialText: 'POISONED RAW MARKERS MUST NOT RENDER __1__ __2__',
    },
    questions: sourceGroup.questionIds.map((questionId) => ({
      id: questionId,
      questionNo: String(asset.content.questions[questionId].questionNo),
      stem: '',
      answer: 'teacher supplement',
      explanation: 'teacher explanation',
      options: repeatedBank,
    })),
  },
  score: 2.5,
  sectionTitle: '七选五',
  note: 'teacher group supplement',
}
const baseBlocks = [{
  type: 'question_group',
  questionGroupId: occurrence.groupId,
  score: 2.5,
}]

function count(text, pattern) {
  return (text.match(pattern) || []).length
}

function bookmarkName(kind, value) {
  return `${kind}_${createHash('sha256').update(`${kind}:${value}`).digest('hex').slice(0, 24)}`
}

const persistActualArtifacts = process.argv.includes('--actual-artifacts')
const exactHead = execFileSync('git', ['rev-parse', 'HEAD'], {
  encoding: 'utf8',
}).trim()
const actualArtifactRoot = persistActualArtifacts
  ? path.resolve('.scratch/paper-canonical-ticket-07-qa', exactHead)
  : mkdtempSync(path.join(tmpdir(), 'eqb-seven-choices-rendered-'))
mkdirSync(actualArtifactRoot, { recursive: true })
const printCases = []

for (const versionType of ['student', 'teacher']) {
  for (const blocks of [
    baseBlocks,
    [{ type: 'page_break' }, ...baseBlocks, { type: 'page_break' }],
  ]) {
    const caseName =
      `${versionType}-${blocks === baseBlocks ? 'plain' : 'page-break'}`
    const html = buildPrintHtml({
      title: 'Seven Choices QA',
      versionType,
      items: [item],
      blocks,
      questionNumberStart: 36,
      printStyle: 'exam',
      canonicalConsumption: consumption,
    })
    assert.equal(count(html, /data-canonical-pair=/g), 5)
    assert.equal(count(html, /data-canonical-option-id=/g), 7)
    assert.equal(count(html, /data-canonical-bank-id=/g), 1)
    assert.equal(count(html, /class="options-(?:inline|grid|list)"/g), 0)
    assert.equal(html.includes('POISONED RAW MARKERS'), false)
    printCases.push({ caseName, html })
    writeFileSync(
      path.join(actualArtifactRoot, `print-${caseName}.html`),
      html,
    )
  }
}

async function assertActualPrintPdfArtifacts() {
  const playwright = await import('../app/node_modules/playwright/index.js')
  const browser = await playwright.default.chromium.launch({ headless: true, channel: 'chromium' })
  try {
    for (const printCase of printCases) {
      const page = await browser.newPage()
      await page.setContent(printCase.html, { waitUntil: 'load' })
      assert.equal(await page.locator('[data-canonical-pair]').count(), 5)
      assert.equal(await page.locator('[data-canonical-option-id]').count(), 7)
      assert.equal(await page.locator('[data-canonical-bank-id]').count(), 1)
      const pdfPath = path.join(
        actualArtifactRoot,
        `print-${printCase.caseName}.pdf`,
      )
      const pdfBytes = await page.pdf({
        path: pdfPath,
        format: 'A4',
        printBackground: true,
      })
      assert.equal(pdfBytes.subarray(0, 4).toString(), '%PDF')
      const pdfText = execFileSync('pdftotext', ['-layout', pdfPath, '-'], {
        encoding: 'utf8',
      })
      for (const option of group.optionBank.options) {
        assert.equal(
          pdfText.split(option.text).length - 1,
          1,
          `actual PDF renders Option ${option.label} once`,
        )
      }
      await page.close()
    }
  } finally {
    await browser.close()
  }
}

async function assertActualPaperSurface() {
  const browserAsset = structuredClone(asset)
  const compatibleBrowserConsumption = structuredClone(consumption)
  compatibleBrowserConsumption.selections =
    compatibleBrowserConsumption.selections
      .map((selection) => ({
        ...selection,
        groupIds: selection.groupIds.filter(
          (groupId) => Boolean(browserAsset.content.groups[groupId]),
        ),
        projectedOccurrences: selection.projectedOccurrences.filter(
          (node) => Boolean(browserAsset.content.groups[node.groupId]),
        ),
      }))
      .filter((selection) => selection.groupIds.length > 0)
  const browserGroupIds = new Set(
    compatibleBrowserConsumption.selections.flatMap(
      (selection) => selection.groupIds,
    ),
  )
  browserAsset.content.blocks = browserAsset.content.blocks.filter(
    (block) =>
      block.type === 'group' && browserGroupIds.has(block.groupId),
  )
  browserAsset.content.groups[occurrence.groupId].passage.paragraphs = [{
    paragraphId: 'legacy-poison',
    text: 'POISONED RAW MARKERS MUST NOT RENDER __1__ __2__',
  }]
  browserAsset.content.groups[occurrence.groupId].optionBank =
    browserAsset.content.groups[occurrence.groupId].optionBank.map(
      (option) => ({ ...option, text: `LEGACY POISON ${option.label}` }),
    )
  const analysis = JSON.parse(await (await import('node:fs/promises')).readFile(
    'test-fixtures/retired-paper-assets/paper-2026-i/latest/analyses/seven-choices-analysis-v1.json',
    'utf8',
  ))
  const vite = await import('../app/node_modules/vite/dist/node/index.js')
  // Exercise the shipped CSS cascade, not Vite's development injection order.
  const screenBuild = path.join(actualArtifactRoot, 'screen-build')
  await vite.build({
    root: new URL('../app', import.meta.url).pathname,
    logLevel: 'error',
    build: {
      outDir: screenBuild,
      emptyOutDir: true,
      rollupOptions: {
        input: new URL('../app/canonical-consumption-qa.html', import.meta.url).pathname,
      },
    },
  })
  const viteServer = await vite.preview({
    root: new URL('../app', import.meta.url).pathname,
    build: { outDir: screenBuild },
    preview: { host: '127.0.0.1', port: 0 },
  })
  const appUrl = viteServer.resolvedUrls?.local?.[0]
  assert.ok(appUrl)
  const playwright = await import('../app/node_modules/playwright/index.js')
  const browser = await playwright.default.chromium.launch({ headless: true, channel: 'chromium' })
  const signatures = []
  try {
    for (const { analysisCase, lecture } of [
      { analysisCase: 'valid', lecture: false },
      { analysisCase: 'valid', lecture: true },
      { analysisCase: 'missing', lecture: false },
      { analysisCase: 'missing', lecture: true },
      { analysisCase: 'wrong-schema', lecture: true },
      { analysisCase: 'stale-paper', lecture: true },
    ]) {
      // This loop exercises direct paper clicks beside docked lecture notes.
      // At 1280px the notes intentionally use a drawer over the paper.
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
      await page.route('**/paper-assets/**/analyses/**', (route) =>
        route.fulfill({ status: 404, body: '' }))
      let responseAnalysis = null
      if (analysisCase !== 'missing') {
        responseAnalysis = structuredClone(analysis)
        if (analysisCase === 'wrong-schema') {
          responseAnalysis.schemaVersion = 'seven-choices-analysis-v0'
        } else if (analysisCase === 'stale-paper') {
          responseAnalysis.paperId = 'stale-paper-id'
        }
        await page.route('**/paper-assets/**/analyses/seven-choices-analysis-v1.json', (route) =>
          route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify(responseAnalysis),
          }))
      }
      await routePaperBrowseOpenScreen(page, () => ({
        consumption: compatibleBrowserConsumption, asset: browserAsset,
        legacyAnalysis: { 'seven-choices-analysis-v1.json': responseAnalysis },
      }))
      await page.route('**/paper-assets/**/figures/**', (route) =>
        route.fulfill({ status: 404, body: '' }))
      const url = new URL('canonical-consumption-qa.html', appUrl)
      url.searchParams.set('paperId', fixture.paperId)
      url.searchParams.set('focusGroupId', occurrence.groupId)
      if (lecture) {
        url.searchParams.set('lecture', '1')
        url.searchParams.set('questionId', group.questions[0].questionId)
      }
      await page.goto(url.href)
      try {
        await page.locator('[data-canonical-bank-id]').waitFor({
          timeout: 10_000,
        })
      } catch (error) {
        throw new Error(
          `PaperSurface did not mount its canonical bank: ${
            await page.locator('body').innerText()
          }`,
          { cause: error },
        )
      }
      assert.equal(await page.locator('[data-canonical-pair]').count(), 5)
      assert.equal(await page.locator('[data-canonical-option-id]').count(), 7)
      await assertPaperTextSelectable(page, `seven-choices${lecture ? ' lecture' : ''}`)
      assert.equal(await page.locator('[data-canonical-bank-id]').count(), 1)
      assert.deepEqual(await page.locator('.ps-option-bank .ps-option-label').evaluateAll(labels =>
        labels.map(label => getComputedStyle(label).fontWeight)), Array(7).fill('400'),
      'seven-choice bank labels use ordinary body weight')
      await page.evaluate(() => document.fonts.ready)
      const bankInsetsEm = await page.locator('.ps-option-bank').evaluate(bank => {
        const passage = bank.closest('.ps-page').querySelector('.ps-paragraph')
        const passageRect = passage.getBoundingClientRect()
        // Screen enlarges the whole paper: normalize geometry to local em.
        const scale = passageRect.width / parseFloat(getComputedStyle(passage).width)
        const em = parseFloat(getComputedStyle(bank).fontSize) * scale
        return [...bank.querySelectorAll('.ps-option-label')].map(label =>
          (label.getBoundingClientRect().left - passageRect.left) / em)
      })
      assert.ok(bankInsetsEm.every(inset => Math.abs(inset - 2) < 0.05),
        `built Screen A–G retain golden 2em inset: ${JSON.stringify(bankInsetsEm)}`)
      for (const pair of group.questionBlankPairs) {
        assert.equal(
          await page.locator(
            `[data-paper-question-id="${pair.questionId}"]`,
          ).count(),
          0,
        )
      }
      assert.equal(
        await page.locator('[data-canonical-bank-id]').getAttribute(
          'data-canonical-semantic-signature',
        ),
        group.semanticSignature,
      )
      assert.equal(
        await page.locator('[data-canonical-bank-id]').getAttribute(
          'data-canonical-occurrence-signature',
        ),
        group.occurrenceSignature,
      )
      signatures.push({
        semantic: await page.locator('[data-canonical-bank-id]').getAttribute(
          'data-canonical-semantic-signature',
        ),
        occurrence: await page.locator('[data-canonical-bank-id]').getAttribute(
          'data-canonical-occurrence-signature',
        ),
      })
      assert.equal((await page.locator('body').innerText()).includes('LEGACY POISON'), false)
      assert.equal((await page.locator('body').innerText()).includes('POISONED RAW MARKERS'), false)
      if (analysisCase !== 'valid' && lecture) {
        // A file that exists but cannot be shown is not 「未发布」 (BUB-629).
        const text = analysisCase === 'missing' ? '解析未发布' : '这组解析暂时显示不了'
        assert.equal(await page.getByText(text, { exact: true }).count(), 1)
      }
      if (lecture) {
        assert.equal(
          await page.locator('.paper-browse-lecture-panel').evaluate(
            (node) => getComputedStyle(node).position,
          ),
          'sticky',
          'direct paper focus checks require the docked lecture layout',
        )
        for (const pair of group.questionBlankPairs) {
          const question = group.questions.find(
            (candidate) => candidate.questionId === pair.questionId,
          )
          assert.ok(question)
          const blank = page.getByRole('button', {
            name: `聚焦第 ${question.questionNo} 题`,
            exact: true,
          })
          assert.equal(await blank.count(), 1)
          await blank.click()
          // 圈词闸门：电脑上整卷页单击立刻换讲评（immediate），这里的测试页没传，仍推迟约 500ms 躲开拖选和双击。
          await page.waitForFunction(
            (el) => el instanceof HTMLElement && el.getAttribute('aria-pressed') === 'true',
            await blank.elementHandle(),
            { timeout: 1500 },
          )
          assert.equal(await blank.getAttribute('aria-pressed'), 'true')
        }
      }
      if (persistActualArtifacts) {
        const casePrefix = analysisCase === 'valid'
          ? ''
          : `${analysisCase === 'missing' ? 'no-analysis' : analysisCase}-`
        const caseName = `${casePrefix}${lecture ? 'lecture' : 'plain'}`
        writeFileSync(
          path.join(actualArtifactRoot, `papersurface-${caseName}.html`),
          await page.content(),
        )
        await page.screenshot({
          path: path.join(actualArtifactRoot, `papersurface-${caseName}.png`),
          fullPage: true,
        })
      }
      await page.close()
    }
    assert.deepEqual(
      signatures,
      Array.from({ length: 6 }, () => ({
        semantic: group.semanticSignature,
        occurrence: group.occurrenceSignature,
      })),
    )
  } finally {
    await browser.close()
    await new Promise((resolve, reject) => viteServer.httpServer.close(error =>
      error ? reject(error) : resolve()))
  }
}

await assertActualPaperSurface()
await assertActualPrintPdfArtifacts()

if (persistActualArtifacts) {
  writeFileSync(
    path.join(actualArtifactRoot, 'artifact-manifest.json'),
    `${JSON.stringify({
      exactHead,
      paperId: fixture.paperId,
      groupId: occurrence.groupId,
      semanticSignature: group.semanticSignature,
      occurrenceSignature: group.occurrenceSignature,
      expectedAnchors: {
        questionBlankPairs: 5,
        optionAnchors: 7,
        sharedBanks: 1,
        perQuestionChoiceSets: 0,
      },
      paperSurfaceCases: [
        'plain',
        'lecture',
        'no-analysis-plain',
        'no-analysis-lecture',
        'wrong-schema-lecture',
        'stale-paper-lecture',
      ],
      artifactCases: [
        'student-plain',
        'student-page-break',
        'teacher-plain',
        'teacher-page-break',
      ],
    }, null, 2)}\n`,
  )
  writeFileSync(
    path.join(actualArtifactRoot, 'OWNER-QA-CHECKLIST.md'),
    `# Ticket 07 exact-HEAD QA artifacts

- Exact HEAD: \`${exactHead}\`
- Paper / group: \`${fixture.paperId}\` / \`${occurrence.groupId}\`
- Every PaperSurface and Print/PDF preview must show five numbered pair anchors (36–40), seven A–G option anchors, exactly one shared bank, and zero per-question choice sets.
- PaperSurface plain and lecture must preserve the same semantic and occurrence signatures.
- PaperSurface without the optional Seven Choices Analysis sidecar must preserve the same canonical signatures and blank-focus joins.
- PaperSurface with a wrong-schema or stale-paper Analysis sidecar must say "这组解析暂时显示不了" (not "解析未发布") without changing canonical signatures or blank-focus joins.
- Student and teacher artifacts must preserve the same canonical group; teacher-only supplements may appear outside it.
- Page-break artifacts must not repeat or split the shared bank.
- No artifact may display \`POISONED RAW MARKERS\` or \`LEGACY POISON\`.
- Re-run \`node scripts/verify-paper-canonical-seven-choices-rendered-behavior.mjs --actual-artifacts\` at this exact HEAD before owner QA.
`,
  )
  console.log(`ARTIFACTS ${actualArtifactRoot}`)
}
console.log('PASS Seven Choices rendered behavior')
if (!persistActualArtifacts) {
  rmSync(actualArtifactRoot, { recursive: true, force: true })
}
