#!/usr/bin/env node
// 图形块（BUB-619）：格式只收声明式构件；讲解按构件编号引用；编译、卷面、打印同一份数据；
// 打印占的地方和原图一样；手机上下排不溢出、能看原图。
import './lib/reviewTestLockRoot.mjs'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { figureBlockHtml, figureBlockTree, figureLinks } from '../shared/papersurface/figureBlockTree.mjs'
import { assertFigureBlock, figureBlockParts, validFigureBlock } from '../shared/paper-canonical/figureBlock.mjs'
import { resolveFigureTextRegion } from '../shared/paper-canonical/richContent.mjs'
import { sha256 } from '../shared/paper-canonical/stable.mjs'
import { assertObjectiveTeachingAnnotations } from '../server/paper-import-ai/analyzerProviderShell.mjs'
import { buildPrintHtml } from '../server/print-renderer.mjs'
import { leadingCss } from '../server/draft-paper/blockStudentPdf.mjs'
import { applyStudentProductLayout } from '../server/draft-paper/studentProductPdf.mjs'
import { buildNck1ReviewConsumption, printConsumption } from '../server/import-review/revisionProjection.mjs'
import { produceNck1DocxMaterialization } from '../server/paper-import/nck1DocxMaterializationProducer.mjs'
import { compileNck1MaterializationCandidatePreview, importCanonicalCandidate } from '../shared/paper-canonical/compiler.mjs'
import { canonicalConsumptionPrintPayload } from './import-pipeline/canonical-consumption-print-payload.mjs'
import { makeSyntheticNck1DocxFixture } from '../test-fixtures/paper-import/nck1-docx-materialization-v1/fixture.mjs'
import { buildObjectiveTeachingFixture } from './lib/objective-teaching-fixture.mjs'

const load = name => JSON.parse(readFileSync(new URL(`./fixtures/figure-block/${name}.json`, import.meta.url), 'utf8'))
const blocks = { tree: load('food-emissions-tree'), steps: load('eye-drops-steps'), safety: load('eye-drops-safety'), chart: load('books-chart'), flow: load('arrow-flow'), cards: load('school-cards') }
const pixels = { tree: [713, 527], steps: [968, 207], safety: [968, 255], chart: [600, 330], flow: [600, 370], cards: [600, 330] }
const UNCHANGED = { tree: '44090c9b3aea565a', steps: '007bc918445b7d38', safety: '6a7658c695256c93' }
const partOf = (block, id) => block.parts.find(part => part.id === id)

// ── 格式 ────────────────────────────────────────────────
for (const [name, block] of Object.entries(blocks)) {
  assert.doesNotThrow(() => assertFigureBlock(block, { pixelWidth: pixels[name][0], pixelHeight: pixels[name][1] }))
}
const rejects = (change, message, base = blocks.tree) => {
  const block = structuredClone(base)
  change(block)
  assert.throws(() => assertFigureBlock(block), message)
}
assert.equal(validFigureBlock(blocks.tree, { pixelWidth: 713, pixelHeight: 400 }), false, 'the canvas keeps the picture\'s aspect ratio')
rejects(block => { block.svg = '<svg/>' }, /unknown key/)
rejects(block => { block.parts[0].html = '<b>x</b>' }, /unknown key/)
rejects(block => { block.parts[1].id = block.parts[0].id }, /duplicate/)
rejects(block => { block.parts[0].rect.x = 700 }, /outside its frame/)
rejects(block => { block.parts[0].paragraphs[0].runs[0].text = ' ' }, /non-blank/)
rejects(block => { block.parts[0].paragraphs[0].runs[0].marks = ['red'] }, /unsupported/)
rejects(block => { block.parts[2].rect = { ...block.parts[1].rect } }, /overlap/)
rejects(block => { partOf(block, 'global-food').to = 'nowhere' }, /unknown part/)
rejects(block => { block.stack.pop() }, /is not placed/)
rejects(block => { block.stack.push('global') }, /repeated part/)
rejects(block => { block.stack[2].fan = 'crop' }, /entry above/)
rejects(block => { partOf(block, 'doctor').layers[0].d = 'M0 0Z"/><script>' }, /unsupported path/, blocks.steps)
rejects(block => { partOf(block, 'doctor').layers[0].fill = 'url(#x)' }, /unsupported colour/, blocks.steps)
rejects(block => { partOf(block, 'bottles').areas[0].outline[0] = [500, 0] }, /outside its frame/, blocks.steps)
for (const d of ['MZ', 'M1 2 3Z', 'M--..Z', 'M1 2L3 4', 'M1 2C1 2 3 4Z']) {
  rejects(block => { partOf(block, 'doctor').layers[0].d = d }, /unsupported path/, blocks.steps)
}
for (const lineHeight of ['1.5', [1.5], 3]) rejects(block => { block.parts[0].lineHeight = lineHeight }, /lineHeight/)
const inChart = (id, change) => block => change(partOf(block, id))
for (const [id, change, message] of [
  ['note', part => { part.fill = 'red' }, /unsupported colour/],
  ['title', part => { part.fill = '#fff' }, /unknown key/],
  ['note', part => { part.color = '#223344' }, /too faint/],
  ['note', part => { delete part.color }, /too faint/],
  ['ground', part => { delete part.fill }, /shows nothing/],
  ['title', part => { part.size = 0 }, /size/],
  ['title', part => { part.color = 'white' }, /unsupported colour/],
  ['axis-name', part => { part.rotate = 0 }, /rotate/],
  ['axis-name', part => { part.rotate = 120 }, /rotate/],
  ['bars', part => { part.rotate = 90 }, /unknown key/],
]) rejects(inChart(id, change), message, blocks.chart)
rejects(block => { block.stack = 'all' }, /expected order/, blocks.chart)
rejects(inChart('note', part => { part.border = 'cross'; part.rotate = 90 }), /fancy border/, blocks.chart)
// 上下排以后框外的字落在白纸上，浅色字要写进带底色的框。
rejects(block => { block.stack = block.parts.filter(part => part.kind !== 'line').map(part => part.id) }, /city-value is too faint on paper/, blocks.chart)
// 不带新键的图，画出来一个字节不变（基准是 c86345b03 的输出）。
for (const [name, digest] of Object.entries(UNCHANGED)) {
  const drawn = [true, false].map(interactive => figureBlockHtml(figureBlockTree(blocks[name], { interactive, width: '50%' }))).join('')
  assert.equal(createHash('sha256').update(drawn).digest('hex').slice(0, 16), digest, `${name}: drawn exactly as before`)
}
// 有箭头的线：手机上下排时画得出方向才收；树状图没有箭头，照旧只画线。
const direction = (id, change) => block => change(partOf(block, id))
rejects(direction('wash-melt', part => { delete part.from }), /arrow wash-melt is lost on phones/, blocks.flow)
rejects(block => { block.stack = ['wash', 'shop', 'melt', ...block.stack.slice(2, -2), 'return'] }, /arrow wash-melt is lost on phones/, blocks.flow)
rejects(block => { block.stack[1] = { fan: 'wash', part: 'melt' } }, /arrow wash-melt is lost on phones/, blocks.flow)
rejects(block => { block.parts.push({ id: 'look-ask', kind: 'line', points: [[250, 330], [330, 330]], from: 'look', to: 'ask' }) }, /is lost on phones/, blocks.flow)
rejects(direction('wash-melt', part => { delete part.arrow }), /only for an arrow/, blocks.flow)
rejects(direction('return-shop', part => { part.fill = '#333' }), /only with an outline/, blocks.flow)
rejects(direction('look-phone', part => { part.outline = [[0, 0], [9, 9]] }), /at least 3 points/, blocks.flow)
rejects(direction('look-phone', part => { part.outline[0] = [601, 0] }), /outside its frame/, blocks.flow)
assert.doesNotThrow(() => assertFigureBlock({ ...blocks.flow, stack: 'whole' }))
// 共用外框的一组：每个构件仍恰好一次，不能套两层；箭头在组里照画，跨过外框就画不了。
for (const [change, message] of [
  [block => { block.stack[1].card.pop() }, /club-words is not placed/],
  [block => { block.stack[1].card.push('hub') }, /repeated part hub/],
  [block => { block.stack[1].card = [] }, /expected order/],
  [block => { block.stack[1].shape = 'ellipse' }, /only rounded/],
  [block => { block.stack[1].framed = true }, /unknown key/],
  [block => { block.stack[1].card = [{ card: block.stack[1].card }] }, /not inside another card/],
  [block => { partOf(block, 'hub').border = 'hatch' }, /plain border/],
  [block => { partOf(block, 'hub').shape = 'circle' }, /shape: unsupported/],
]) rejects(change, message, blocks.cards)
assert.doesNotThrow(() => assertFigureBlock({ ...blocks.flow, stack: [{ card: blocks.flow.stack }] }))
rejects(block => { block.stack = [{ card: block.stack.slice(0, 1) }, ...block.stack.slice(1)] }, /arrow wash-melt is lost on phones/, blocks.flow)
assert.deepEqual(figureLinks(blocks.flow).map(link => link && [link.kind, link.into.map(Number).join(''), link.out]), [
  null, ['link', '1', false], ['link', '11', true], null, ['rail', '1', true], ['rail', '0', false], ['rail', '0', false], ['rail', '1', false], null, ['link', '0', true],
])
assert(figureLinks(blocks.tree).every(link => link === null || (link.kind === 'link' && !link.out && !link.into.some(Boolean))))
for (const [name, block] of Object.entries(blocks)) {
  const html = layout => figureBlockHtml(figureBlockTree(block, { interactive: true, layout }))
  assert(!/figure-block-(tip|elbow)|data-figure-(pointed|rail)/.test(html('wide')), `${name}: only phones get the short arrows`)
  assert.equal(/figure-block-tip/.test(html('stacked')), name === 'flow', `${name}: arrows only where the picture has them`)
}
assert.equal(validFigureBlock({
  schemaVersion: 'figure-block-v1', canvas: { width: 100, height: 100 }, fontSize: 10, stack: ['photo'],
  parts: [{ id: 'photo', kind: 'image', rect: { x: 0, y: 0, w: 50, h: 50 }, crop: { x: 10, y: 10, w: 50, h: 50 }, label: '照片' }],
}), true)

// ── 引用：按编号，文字可以到词；含糊的一律拒收 ─────────────
const figures = [{ figureId: 'f1', mediaId: 'm1', figureBlock: blocks.tree }, { figureId: 'f2', mediaId: 'm2', figureParts: figureBlockParts(blocks.safety) }]
assert.equal(resolveFigureTextRegion({ figureId: 'f1', regionId: 'livestock' }, figures).text, 'Livestock and fish farms: 30% / Wild fisheries: 1%')
assert.equal(resolveFigureTextRegion({ mediaId: 'm1', regionId: 'supply', quote: 'Transport: 6%' }, figures).id, 'supply')
assert.equal(resolveFigureTextRegion({ figureId: 'f2', regionId: 'bottle-tip' }, figures).text, '瓶嘴')
for (const reference of [
  { figureId: 'f1', regionId: 'missing' },
  { figureId: 'f1', regionId: 'supply', quote: 'Transport: 7%' },
  { figureId: 'f1', regionId: 'crop', quote: 'Crops for' },
  { figureId: 'f1', regionId: 'crop', quote: ' / ' },
  { figureId: 'f2', regionId: 'bottle-tip', quote: '瓶嘴' },
  { figureId: 'f1', regionId: 'global-food' },
]) assert.throws(() => resolveFigureTextRegion(reference, figures), /Unknown figure region/)

const group = {
  groupId: 'figure-group', paragraphs: [{ id: 'p1', text: 'Read the figure.' }], figures,
  questions: [{ id: 'q1', stem: 'Which is the largest?', answerKey: 'D', options: { A: 'Crops', D: 'Livestock' } }],
}
const analysis = buildObjectiveTeachingFixture(group)
analysis.teachingContent.annotations.find(item => item.kind === 'answer-evidence').sourceRanges = [{ figureId: 'f1', regionId: 'livestock' }]
const distractor = {
  annotationId: 'wrong-a', kind: 'distractor-evidence', questionIds: ['q1'], optionLabel: 'A',
  sourceRanges: [{ figureId: 'f1', regionId: 'crop' }], translationRanges: [],
}
const validate = annotation => assertObjectiveTeachingAnnotations({ ...analysis, teachingContent: {
  ...analysis.teachingContent, annotations: [...analysis.teachingContent.annotations, annotation],
} }, group, { sourceAssetVersion: 1 })
assert.doesNotThrow(() => validate(distractor))
assert.throws(() => validate({ ...distractor, optionLabel: 'D' }), /wrong option/)
assert.throws(() => validate({ ...distractor, optionLabel: 'B' }), /wrong option/)
assert.throws(() => validate({ ...distractor, optionLabel: ['A'] }), /wrong option/)
assert.throws(() => validate({ ...distractor, sourceRanges: [{ figureId: 'f1', regionId: 'gone' }] }), /Unknown figure region/)
assert.throws(() => validate({ ...distractor, sourceRanges: [{ ...analysis.teachingContent.translation.paragraphs[0] }] }))
assert.throws(() => validate({ ...distractor, translationRanges: analysis.teachingContent.annotations[0].translationRanges }), /must be empty/)

// ── 编译：和图一起进材料，一直带到卷面数据 ──────────────────
const fixture = makeSyntheticNck1DocxFixture({ mediaLayout: true })
const produced = produceNck1DocxMaterialization({ paperId: fixture.paperId, documents: fixture.sourceDocuments })
const importWith = change => {
  const materialization = structuredClone(produced.materialization)
  change(materialization.media[0], materialization)
  return importCanonicalCandidate({
    kind: 'nck1-source-materialization',
    materializationBytes: new TextEncoder().encode(JSON.stringify(materialization)),
    documents: fixture.sourceDocuments.map(({ documentId, bytes }) => ({ documentId, bytes: new Uint8Array(bytes) })),
    media: produced.mediaFiles.map(({ mediaId, bytes }) => ({ mediaId, bytes: new Uint8Array(bytes) })),
  })
}
const compile = change => {
  const imported = importWith(change)
  assert.deepEqual(imported.issues, [])
  const preview = compileNck1MaterializationCandidatePreview(imported.candidate)
  assert.deepEqual(preview.unresolvedIssues ?? [], [])
  return buildNck1ReviewConsumption(preview.candidate, preview.compilation)
}
const { pixelWidth, pixelHeight } = produced.materialization.media[0]
const small = {
  schemaVersion: 'figure-block-v1', canvas: { width: pixelWidth, height: pixelHeight }, fontSize: pixelHeight / 4,
  parts: [{ id: 'only', kind: 'text', rect: { x: 0, y: 0, w: pixelWidth, h: pixelHeight }, paragraphs: [{ runs: [{ text: 'A' }] }] }],
  stack: ['only'],
}
const compiled = compile(media => { media.figureBlock = small })
assert.deepEqual(compiled.selections[0].projectedOccurrences[0].media[0].figureBlock, small)
assert.equal(compiled.mediaArtifacts[0].sha256, produced.materialization.media[0].sha256, 'the source picture stays')
for (const change of [
  media => { media.figureBlock = { ...small, canvas: { width: pixelWidth, height: pixelHeight * 2 } } },
  media => { media.figureBlock = small; media.textRegions = [{ id: 'a', text: 'A', box: { x: 0, y: 0, w: 1, h: 1 } }] },
]) assert(importWith(change).issues.some(issue => issue.code === 'MATERIALIZATION_MEDIA_ITEM_INVALID'))

const inTable = importWith((_, { media }) => {
  const { pixelWidth: width, pixelHeight: height } = media[2]
  media[2].figureBlock = { ...small, canvas: { width, height }, fontSize: height / 4, parts: [{ ...small.parts[0], rect: { x: 0, y: 0, w: width, h: height } }] }
})
assert(inTable.issues.some(issue => issue.code === 'MATERIALIZATION_FIGURE_BLOCK_UNSUPPORTED_PLACE'))
const asOption = importWith((picture, materialization) => {
  materialization.schemaVersion = 'nck1-source-materialization-v3'
  const options = [...'ABCD'].map(label => ({ ...structuredClone(picture), mediaId: `media:option-${label}` }))
  options[0].figureBlock = small
  materialization.media.push(...options)
  materialization.groups[0].questions[0].options = options.map(({ mediaId }, index) => ({ label: 'ABCD'[index], figure: { mediaId } }))
})
assert(asOption.issues.some(issue => issue.code === 'MATERIALIZATION_FIGURE_BLOCK_UNSUPPORTED_PLACE'))

// ── 画面 ────────────────────────────────────────────────
const plain = compile(() => {})
// 特别高的图（宽高比 1:2，按版心满宽会超出一页）。
const tall = {
  schemaVersion: 'figure-block-v1', canvas: { width: 400, height: 800 }, fontSize: 20,
  parts: [{ id: 'only', kind: 'box', rect: { x: 0, y: 0, w: 400, h: 800 }, paragraphs: [{ runs: [{ text: 'A tall poster' }] }] }],
  stack: ['only'],
}
function consumptionWith(name, withBlock = true, tallBlock) {
  const consumption = structuredClone(plain)
  const [width, height] = tallBlock ? [400, 800] : pixels[name]
  const bytes = new Uint8Array(execFileSync('magick', ['-size', `${width}x${height}`, 'xc:white', 'png24:-']))
  const media = consumption.selections[0].projectedOccurrences[0].media[0]
  const facts = { mimeType: 'image/png', sha256: sha256(bytes), pixelWidth: width, pixelHeight: height }
  Object.assign(media, facts, withBlock ? { figureBlock: tallBlock ?? blocks[name] } : {})
  media.presentation = { ...media.presentation, widthRatio: tallBlock ? 1 : name === 'tree' ? 0.732 : 0.9938 }
  Object.assign(consumption.mediaArtifacts[0], facts, { encodedBytes: Buffer.from(bytes).toString('base64') })
  const { groupId } = consumption.selections[0].projectedOccurrences[0]
  return { consumption, groupId, mediaId: media.mediaId }
}
function printHtml(consumption) {
  const print = printConsumption(consumption)
  const payload = canonicalConsumptionPrintPayload(print, 'Figure block paper')
  return buildPrintHtml({
    title: payload.title, versionType: 'student', printStyle: payload.printStyle, blocks: payload.blocks, questionNumberStart: 1,
    items: payload.items.map(item => ({ detail: payload.details.get(item.questionGroupId), note: '', score: 0, sectionTitle: '' })),
    canonicalConsumption: print,
  })
}
assert(!printHtml(plain).includes('figure-block'), 'papers without a figure block print exactly as before')

// 构件里的字不能超出自己的格子，也不能超出图。
const overflow = root => [...root.querySelectorAll('.figure-block-part:not([data-figure-part="path"])')].flatMap(part => {
  const box = part.getBoundingClientRect(), frame = root.getBoundingClientRect(), range = document.createRange()
  range.selectNodeContents(part.querySelector('.figure-block-words'))
  return [...range.getClientRects()].some(rect => rect.left < box.left - 1 || rect.right > box.right + 1
    || rect.top < box.top - 2 || rect.bottom > box.bottom + 2 || rect.right > frame.right + 1) ? [part.textContent.slice(0, 40)] : []
})

const vite = await import('../app/node_modules/vite/dist/node/index.js')
// 一道题里放一张图：点题的回调记在 window.questionClicks。图上的字特意小，电脑上也不到 11px。
const inQuestion = {
  name: 'figure-in-question',
  resolveId: id => id.endsWith('virtual:figure-in-question') ? '\0figure-in-question' : null,
  load: id => id === '\0figure-in-question' ? `
    import { createElement } from 'react'
    import { createRoot } from 'react-dom/client'
    import { FigureBlock } from '/src/shared-ui/papersurface/FigureBlock.tsx'
    window.questionClicks = 0
    const item = document.body.appendChild(document.createElement('div'))
    item.id = 'question-with-figure'
    createRoot(item).render(createElement('div', { onClick: () => { window.questionClicks += 1 } },
      createElement(FigureBlock, { block: ${JSON.stringify({ ...blocks.chart, fontSize: 8 })}, widthRatio: 1, source: { src: 'data:,', width: 600 } })))
  ` : null,
}
const server = await vite.createServer({ root: path.resolve('app'), plugins: [inQuestion], server: { host: '127.0.0.1', port: 0 }, logLevel: 'error' })
await server.listen()
const playwright = await import('../app/node_modules/playwright/index.js')
const browser = await playwright.default.chromium.launch({ headless: true, channel: 'chromium' })
try {
  // 题干里的图：开关弹层不算点题；电脑上字小也不给「放大看」；开着时转屏，弹层留着，关了不再自己出来。
  {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } })
    const { consumption, groupId } = consumptionWith('chart')
    await page.route('**/qa/canonical-reading-consumption.json', route => route.fulfill({ json: consumption }))
    await page.goto(new URL(`canonical-reading-qa.html?groupId=${encodeURIComponent(groupId)}`, server.resolvedUrls.local[0]).href)
    const item = page.locator('#question-with-figure')
    const paperWidth = width => item.evaluate((node, value) => { node.style.width = `${value}px`; node.style.containerType = 'inline-size' }, width)
    await page.addScriptTag({ type: 'module', url: '/@id/virtual:figure-in-question' })
    await item.locator('.figure-block').waitFor()
    await paperWidth(794)
    await item.getByRole('button', { name: '看原图' }).waitFor()
    assert.equal(await item.getByRole('button', { name: '放大看' }).count(), 0, 'no larger view on a wide screen')
    for (const [button, title] of [['放大看', '放大看图'], ['看原图', '卷面原图']]) {
      await paperWidth(318)
      await item.getByRole('button', { name: button }).click()
      const dialog = page.getByRole('dialog', { name: title })
      await dialog.locator('.ps-figure-block-original').click()
      await paperWidth(844)
      if (button === '放大看') await item.getByRole('button', { name: button }).waitFor({ state: 'detached' })
      await page.waitForTimeout(400)
      assert(await dialog.isVisible(), `${title} stays when the phone is turned`)
      await page.emulateMedia({ media: 'print' })
      assert(!await dialog.isVisible(), `${title} is not printed`)
      await page.emulateMedia({ media: 'screen' })
      await dialog.getByRole('button', { name: '关闭' }).click()
      await dialog.waitFor({ state: 'detached' })
      assert(await item.evaluate(node => node.contains(document.activeElement)), `${title} gives the focus back`)
      await paperWidth(318)
      await item.getByRole('button', { name: button }).waitFor()
      await page.waitForTimeout(400)
      assert.equal(await page.getByRole('dialog').count(), 0, `${title} stays closed`)
    }
    assert.equal(await page.evaluate(() => window.questionClicks), 0, 'opening and closing a view is not a click on the question')
    await item.locator('.figure-block').click()
    assert.equal(await page.evaluate(() => window.questionClicks), 1)
    await page.close()
  }
  // 没做成图形块的普通插图：手机上照电脑上那么大，图下能放大看，标记框跟着放大；电脑和打印照旧。
  {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } })
    const { consumption, groupId, mediaId } = consumptionWith('chart', false)
    await page.route('**/qa/canonical-reading-consumption.json', route => route.fulfill({ json: consumption }))
    await page.goto(new URL(`canonical-reading-qa.html?groupId=${encodeURIComponent(groupId)}`, server.resolvedUrls.local[0]).href)
    const figure = page.locator(`figure[data-canonical-media-id="${mediaId}"]`), image = figure.locator(':scope > img')
    await image.waitFor()
    const ratio = value => image.evaluate((node, share) => node.style.setProperty('--ps-canonical-media-width-ratio', share), value)
    const width = () => image.evaluate(node => Math.round(node.getBoundingClientRect().width))
    const column = () => figure.evaluate(node => node.closest('.ps-canonical-reading').clientWidth)
    await ratio(0.25)
    assert.equal(await width(), Math.round(await column() * 0.25), 'a picture keeps its share of a wide column')
    assert.equal(await figure.locator('.ps-figure-view').count(), 0, 'nothing is added on a wide screen')
    await page.setViewportSize({ width: 580, height: 844 })
    const enlarge = figure.getByRole('button', { name: '放大看' })
    await enlarge.waitFor()
    assert.equal(await column(), 318)
    assert.equal(await width(), 153, 'a small picture is as large as on a computer')
    // 从图前一段选到图后一段：按键的字不算卷面的字，选词照常。
    const selected = await figure.evaluate(async node => {
      const { mapDomRangeToSegments } = await import('/src/features/paper-browse/selection/mapDomSelection.ts')
      const lines = ['Before the picture.', 'After the picture.'].map((text, index) => {
        const line = document.createElement('p')
        line.dataset.canonicalBlockId = `line-${index}`
        line.textContent = text
        return line
      })
      node.before(lines[0])
      node.after(lines[1])
      const range = document.createRange()
      range.setStart(lines[0].firstChild, 0)
      range.setEnd(lines[1].firstChild, 5)
      const streams = lines.map(line => ({ streamId: line.dataset.canonicalBlockId, groupId: null, role: '', text: line.textContent,
        leaves: [{ kind: 'paragraph', id: line.dataset.canonicalBlockId, start: 0, end: line.textContent.length }] }))
      const found = mapDomRangeToSegments(range, { paperId: '', sourceRevision: '', streams }, document.body)
      lines.forEach(line => line.remove())
      return found?.map(segment => segment.selectedText)
    })
    assert.deepEqual(selected, ['Before the picture.', 'After'])
    await ratio(0.9)
    assert.equal(await width(), 318, 'a wide picture stops at the column')
    await page.emulateMedia({ media: 'print' })
    assert.equal(await width(), Math.round(318 * 0.9), 'print keeps the share')
    assert(!await enlarge.isVisible(), 'print has no button')
    await page.emulateMedia({ media: 'screen' })
    await page.setViewportSize({ width: 390, height: 844 })
    await image.evaluate(node => {
      const box = document.createElement('span')
      box.className = 'ps-figure-region'
      box.dataset.canonicalFigureRegionId = 'r1'
      box.dataset.paperEvidenceId = 'e1'
      box.dataset.paperEvidenceKind = 'support'
      node.parentElement.style.position = 'relative'
      box.style.cssText = `left:${node.offsetLeft + node.clientWidth * 0.75}px;top:${node.offsetTop + node.clientHeight / 2}px;width:${node.clientWidth * 0.2}px;height:${node.clientHeight / 4}px`
      node.after(box)
    })
    await enlarge.click()
    const large = page.getByRole('dialog', { name: '放大看图' })
    await large.locator('.ps-figure-region').waitFor()
    await page.waitForTimeout(400)
    const seen = await large.evaluate(dialog => {
      const scroller = dialog.querySelector('.ps-figure-block-original')
      const picture = dialog.querySelector('img').getBoundingClientRect(), mark = dialog.querySelector('.ps-figure-region').getBoundingClientRect()
      const frame = scroller.getBoundingClientRect()
      return { at: [mark.left - picture.left, mark.width].map(value => Math.round(value / picture.width * 100)), moved: scroller.scrollLeft > 0,
        markSeen: mark.left >= frame.left && mark.right <= frame.right, larger: picture.width > 700,
        named: dialog.querySelectorAll('[data-canonical-figure-region-id], [data-paper-evidence-id]').length,
        paperFont: /EQB|Times|Termes/i.test(getComputedStyle(dialog.querySelector('.eqb-dialog-title')).fontFamily) }
    })
    assert.deepEqual(seen, { at: [75, 20], moved: true, markSeen: true, larger: true, named: 0, paperFont: false })
    await page.setViewportSize({ width: 1280, height: 900 })
    await enlarge.waitFor({ state: 'detached' })
    assert(await large.isVisible(), 'the larger picture stays when the phone is turned')
    await large.getByRole('button', { name: '关闭' }).click()
    await large.waitFor({ state: 'detached' })
    assert(await figure.evaluate(node => node.contains(document.activeElement)), 'the larger picture gives the focus back')
    await page.close()
  }
  await Promise.all(Object.keys(blocks).map(async name => {
    const { consumption, groupId, mediaId } = consumptionWith(name)
    const block = blocks[name]
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } })
    await page.route('**/qa/canonical-reading-consumption.json', route => route.fulfill({ json: consumption }))
    const url = new URL('canonical-reading-qa.html', server.resolvedUrls.local[0])
    url.searchParams.set('groupId', groupId)
    await page.goto(url.href)
    const figure = page.locator(`figure[data-canonical-media-id="${mediaId}"]`)
    const drawn = figure.locator('.figure-block')
    await drawn.waitFor()
    await page.evaluate(() => document.fonts.ready)
    // 全站样式在 :root 上有同名的短变量（app/src/index.css 的 --ink），图不能吃到。
    await page.addStyleTag({ content: ':root { --ink: #1b2b33; --fill: #f00; --size: 5px; --turn: 9deg }' })
    assert.equal(await figure.locator('img').count(), 0)
    const plainWords = figure.locator(`[data-canonical-figure-region-id="${name === 'chart' ? 'town' : name === 'tree' ? 'supply' : block.parts.find(part => part.paragraphs).id}"] .figure-block-paragraph`).first()
    assert.equal(await plainWords.evaluate(node => getComputedStyle(node).color), await drawn.evaluate(node => getComputedStyle(node).color), `${name}: words keep the paper ink`)
    assert.equal(await drawn.getAttribute('data-figure-layout'), 'wide')
    assert.equal(await figure.getByRole('button', { name: '放大看' }).count(), 0)
    assert.deepEqual(await drawn.evaluate(overflow), [], `${name}: words leave their part on a wide screen`)
    const size = await drawn.evaluate(root => { const { width, height } = root.getBoundingClientRect(); return width / height })
    assert(Math.abs(size - block.canvas.width / block.canvas.height) < 0.01)
    const ids = await figure.locator('[data-canonical-figure-region-id]').evaluateAll(nodes => nodes.map(node => node.dataset.canonicalFigureRegionId))
    assert.deepEqual(ids.sort(), figureBlockParts(block).map(part => part.id).sort(), 'every referable part has exactly one anchor')

    if (name === 'tree') {
      const marked = await page.evaluate(async () => {
        const { markFigureQuote } = await import('/src/shared-ui/papersurface/markFigureQuote.ts')
        const part = document.querySelector('[data-canonical-figure-region-id="supply-note"]')
        const before = part.innerHTML
        const release = markFigureQuote(part, 'cutting down food waste', 'e1', 'support')
        const text = [...part.querySelectorAll('mark')].map(mark => mark.textContent).join('')
        release()
        const across = document.querySelector('[data-canonical-figure-region-id="crop"]')
        const releaseAcross = markFigureQuote(across, '6% / Crops for human', 'e2', 'trap')
        const pieces = [...across.querySelectorAll('mark')].map(mark => mark.textContent)
        releaseAcross()
        return { text, pieces, restored: part.innerHTML === before, missing: markFigureQuote(part, 'nowhere', 'e3', null) }
      })
      assert.deepEqual(marked, { text: 'cutting down food waste', pieces: ['6%', 'Crops for human'], restored: true, missing: null })
    }

    if (name === 'chart') {
      // 转过的字仍落在自己那块地方，高亮跟着字转；浅字的高亮换亮色。
      const seen = await page.evaluate(async () => {
        const { markFigureQuote } = await import('/src/shared-ui/papersurface/markFigureQuote.ts')
        const part = id => document.querySelector(`[data-canonical-figure-region-id="${id}"]`)
        const turned = part('axis-name'), release = markFigureQuote(turned, 'books', 'e1', 'support')
        const mark = turned.querySelector('mark').getBoundingClientRect(), box = turned.getBoundingClientRect()
        release()
        const releaseLight = markFigureQuote(part('note'), '2025', 'e2', 'support')
        const light = getComputedStyle(part('note').querySelector('mark')).borderBottomColor
        releaseLight()
        return { upright: mark.height > mark.width, inside: mark.left >= box.left - 1 && mark.right <= box.right + 1, light,
          ink: getComputedStyle(part('city-value').querySelector('.figure-block-paragraph')).color,
          title: parseFloat(getComputedStyle(part('title').querySelector('.figure-block-words')).fontSize)
            / parseFloat(getComputedStyle(part('town').querySelector('.figure-block-words')).fontSize) }
      })
      assert.deepEqual({ ...seen, title: Math.round(seen.title * 1000) / 1000 },
        { upright: true, inside: true, light: 'rgb(94, 226, 156)', ink: 'rgb(255, 255, 255)', title: 1.625 })
      // 整块高亮：字和画不垫白，底下的内容还在；带底色的框高亮后底色也还在，打印时照没有高亮的样子。
      const whole = () => page.evaluate(() => {
        const part = id => document.querySelector(`[data-canonical-figure-region-id="${id}"]`)
        const look = node => { const { backgroundColor, backgroundImage } = getComputedStyle(node); return `${backgroundColor} ${backgroundImage}` }
        const ids = ['city-value', 'bars', 'note']
        for (const id of ids) part(id).setAttribute('data-paper-evidence-kind', 'support')
        const seen = { value: look(part('city-value')), valueWords: look(part('city-value').firstElementChild), bars: look(part('bars')),
          note: getComputedStyle(part('note')).backgroundColor, noteWords: look(part('note').firstElementChild) }
        for (const id of ids) part(id).removeAttribute('data-paper-evidence-kind')
        return seen
      })
      const clear = 'rgba(0, 0, 0, 0) none'
      const lit = await whole()
      assert.deepEqual({ ...lit, noteWords: '' }, { value: clear, valueWords: clear, bars: clear, note: 'rgb(16, 37, 61)', noteWords: '' })
      assert.match(lit.noteWords, /^rgb\(16, 37, 61\) linear-gradient/)
      await page.emulateMedia({ media: 'print' })
      assert.deepEqual(await whole(), { value: clear, valueWords: clear, bars: clear, note: 'rgb(16, 37, 61)', noteWords: clear })
      await page.emulateMedia({ media: 'screen' })
      // 后画的线和柱子不挡先写的字：真的用鼠标拖选。
      const title = await figure.locator('[data-canonical-figure-region-id="title"] [data-figure-paragraph] > span').boundingBox()
      await page.mouse.move(title.x + 1, title.y + title.height / 2)
      await page.mouse.down()
      await page.mouse.move(title.x + title.width - 1, title.y + title.height / 2, { steps: 8 })
      await page.mouse.up()
      assert.equal(await page.evaluate(() => { const text = String(getSelection()); getSelection().removeAllRanges(); return text }), 'Books read in a year')
    }

    // 手机：按数据里的顺序上下排，字不小于正文，图下能看原图。
    // QA 页两边留白 262px；版心落在 318px，和 390 宽手机上的真卷一样。
    await page.setViewportSize({ width: 580, height: 844 })
    if (name === 'chart') {
      // 整张不拆的图：手机上仍按原位置摆，编号都在，能看原图。
      await figure.getByRole('button', { name: '看原图' }).waitFor()
      assert.equal(await drawn.getAttribute('data-figure-layout'), 'wide')
      assert.equal(await figure.locator('[data-canonical-figure-region-id]').count(), ids.length)
      // 放大看：同一张图连同高亮放大，先滑到标记处；抄的那份不带编号，关掉以后卷面照旧。
      const marked = await drawn.evaluate(async root => {
        const { markFigureQuote } = await import('/src/shared-ui/papersurface/markFigureQuote.ts')
        window.releaseLarge = markFigureQuote(root.querySelector('[data-canonical-figure-region-id="note"]'), 'Survey', 'e9', 'trap')
        return root.innerHTML
      })
      await page.setViewportSize({ width: 390, height: 844 })
      const scrolled = await page.evaluate(() => scrollY)
      await figure.getByRole('button', { name: '放大看' }).click()
      const large = page.getByRole('dialog', { name: '放大看图' })
      await large.locator('.figure-block mark').waitFor()
      await page.waitForTimeout(300)
      const seen = await large.evaluate(dialog => {
        const scroller = dialog.querySelector('.ps-figure-block-original'), copy = dialog.querySelector('.figure-block')
        const mark = dialog.querySelector('mark').getBoundingClientRect(), frame = scroller.getBoundingClientRect()
        const ids = [...document.querySelectorAll('[id]')].map(node => node.id)
        return {
          clipped: [...dialog.querySelectorAll('.figure-block-halo')].every(halo => {
            const id = /#([^"')]+)/.exec(halo.style.clipPath)?.[1]
            return Boolean(id && copy.contains(document.getElementById(id)))
          }) && dialog.querySelectorAll('.figure-block-halo').length > 0,
          named: dialog.querySelectorAll('[data-canonical-figure-region-id], [data-paper-evidence-id], [data-paper-browse-evidence-line-anchor]').length,
          repeated: ids.length - new Set(ids).size, slides: scroller.scrollWidth - scroller.clientWidth > 20, moved: scroller.scrollLeft > 0,
          more: scroller.hasAttribute('data-fade-start'), markSeen: mark.left >= frame.left && mark.right <= frame.right,
          type: Math.round(parseFloat(getComputedStyle(copy.querySelector('.figure-block-sheet')).fontSize)),
        }
      })
      assert.deepEqual(seen, { clipped: true, named: 0, repeated: 0, slides: true, moved: true, more: true, markSeen: true, type: 16 })
      await large.getByRole('button', { name: '关闭' }).click()
      await large.waitFor({ state: 'detached' })
      assert.equal(await drawn.evaluate(root => root.innerHTML), marked, 'the figure on the paper is untouched')
      assert.equal(await page.evaluate(() => scrollY), scrolled)
      await page.evaluate(() => window.releaseLarge())
      // 没有标记时从左边开始看，右边淡出，看得出还有内容。
      await figure.getByRole('button', { name: '放大看' }).click()
      await large.locator('.ps-figure-block-original[data-fade-end]:not([data-fade-start])').waitFor()
      await large.getByRole('button', { name: '关闭' }).click()
      await large.waitFor({ state: 'detached' })
      await page.setViewportSize({ width: 580, height: 844 })
    } else {
      await figure.locator('[data-figure-layout="stacked"]').waitFor()
      assert.equal(await figure.getByRole('button', { name: '放大看' }).count(), 0)
    }
    assert.deepEqual(await drawn.evaluate(overflow), [], `${name}: words leave their part on a phone`)
    if (name !== 'chart') {
    const inset = await drawn.locator('[data-figure-part="box"][data-figure-full] .figure-block-words').evaluateAll(nodes => nodes.map(node => getComputedStyle(node).paddingLeft))
    assert(inset.every(value => value === '12px'), `${name}: stacked boxes keep their inset ${inset}`)
    const order = block.stack.flatMap(entry => entry.card ?? [entry]).flatMap(entry => typeof entry === 'string' ? [entry] : entry.row ?? [entry.part])
    assert.deepEqual(await drawn.locator('.figure-block-part').evaluateAll(nodes => nodes.map(node => node.dataset.canonicalFigureRegionId)), order)
    const tops = await drawn.locator('.figure-block-sheet > *:not(svg)').evaluateAll(nodes => nodes
      .map(node => (node.dataset.figureRow === undefined && node.dataset.figureCard === undefined && node.classList.contains('figure-block-group') ? node.lastElementChild : node).getBoundingClientRect())
      .map(({ top, bottom }) => [top, bottom]))
    tops.slice(1).forEach(([top], index) => assert(top >= tops[index][1] - 1.5, `${name}: stacked parts overlap`))
    // 从手机上直接打印：上下排的图还是这么大，不按出 PDF 的办法缩。
    const tall = () => drawn.evaluate(node => [node.getBoundingClientRect().height, node.querySelector('.figure-block-paragraph').getBoundingClientRect().height])
    const shown = await tall()
    await page.emulateMedia({ media: 'print' })
    const printed = await tall()
    await page.emulateMedia({ media: 'screen' })
    printed.forEach((height, index) => assert(Math.abs(height / shown[index] - 1) < 0.1, `${name}: stacked print changed size ${shown} ${printed}`))
    }
    if (name === 'cards') {
      // 每组一个外框，占满一行，把自己的构件都圈在里面，几个框不相碰；椭圆照旧是椭圆，裹着字。
      const cards = await drawn.evaluate(root => {
        const sheet = root.querySelector('.figure-block-sheet').getBoundingClientRect()
        const drawnCards = [...root.querySelectorAll('[data-figure-card]')].map(card => {
          const box = card.getBoundingClientRect(), style = getComputedStyle(card)
          return { parts: [...card.querySelectorAll('.figure-block-part')].map(part => part.dataset.canonicalFigureRegionId).join(), border: style.borderTopWidth, round: parseFloat(style.borderTopLeftRadius) > 0,
            wide: Math.abs(box.width - sheet.width) < 1, holds: [...card.querySelectorAll('.figure-block-part')].every(part => {
              const own = part.getBoundingClientRect()
              return own.left > box.left && own.right < box.right && own.top > box.top && own.bottom < box.bottom
            }) }
        })
        const hub = root.querySelector('[data-figure-shape="ellipse"]')
        return { cards: drawnCards, hub: [getComputedStyle(hub).borderTopLeftRadius, getComputedStyle(hub).borderTopWidth, hub.getBoundingClientRect().width < sheet.width] }
      })
      assert.deepEqual(cards, { hub: ['50%', '1px', true], cards: [
        { parts: 'club-name,club-words', border: '1px', round: true, wide: true, holds: true },
        { parts: 'trip-name,trip-words', border: '1px', round: true, wide: true, holds: true },
        { parts: 'stall-name,cake,stall-time,stall-place,stall-note', border: '1px', round: false, wide: true, holds: true },
      ] })
    }
    if (name === 'flow') {
      // 每个箭头都落在两头的空当里，指着该指的那一个：[指向, 尖端碰着的构件]。
      const tips = await drawn.evaluate(root => [...root.querySelectorAll('.figure-block-tip')].map(tip => {
        const way = tip.dataset.figureTip, at = tip.getBoundingClientRect()
        const [x, y] = way === 'right' ? [at.right, at.top + at.height / 2] : [at.left + at.width / 2, way === 'up' ? at.top : at.bottom]
        const boxes = [...root.querySelectorAll('.figure-block-part')].map(part => [part.dataset.canonicalFigureRegionId, (part.querySelector('.figure-block-drawing') ?? part).getBoundingClientRect()])
        const touches = boxes.filter(([, box]) => x > box.left - 2 && x < box.right + 2 && y > box.top - 2 && y < box.bottom + 2).map(([id]) => id)
        const covers = boxes.some(([, box]) => at.left < box.right - 2 && at.right > box.left + 2 && at.top < box.bottom - 2 && at.bottom > box.top + 2)
        return [way, touches.join(), covers]
      }))
      assert.deepEqual(tips, [['down', 'melt', false], ['down', 'spin', false], ['down', 'mould', false], ['up', 'melt', false],
        ['up', 'phone', false], ['right', 'sign', false], ['right', 'wait', false], ['up', 'shop', false]])
      // 三角的尖朝着它指的那一边；共用的竖线从最后一项接到顶上，折到箭头底下。
      const looks = await drawn.evaluate(root => {
        const tips = [...root.querySelectorAll('.figure-block-tip')].map(tip => [tip.dataset.figureTip, getComputedStyle(tip).clipPath])
        const elbow = root.querySelector('.figure-block-elbow').getBoundingClientRect()
        const up = root.querySelector('[data-figure-rail="first"] > [data-figure-tip="up"]').getBoundingClientRect()
        const rails = [...root.querySelectorAll('[data-figure-rail]')]
          .map(part => part.getBoundingClientRect().left + part.clientLeft + parseFloat(getComputedStyle(part, '::after').left))
        return { shapes: Object.fromEntries(tips), meet: Math.abs(elbow.right - (up.left + up.right) / 2) < 1 && elbow.top < up.bottom, straight: Math.max(...rails) - Math.min(...rails) < 0.1 }
      })
      assert.deepEqual(looks, { meet: true, straight: true, shapes: {
        down: 'polygon(0px 0px, 100% 0px, 50% 100%)', up: 'polygon(50% 0px, 100% 100%, 0px 100%)', right: 'polygon(0px 0px, 100% 50%, 0px 100%)' } })
      const fork = await drawn.locator('[data-figure-row] > .figure-block-part').evaluateAll(nodes => nodes.map(node => {
        const { left, right } = getComputedStyle(node, '::after')
        return [left, right].map(value => parseFloat(value) > 0)
      }))
      assert.deepEqual(fork, [[true, false], [false, true]], 'the fork stops above the middle of its first and last box')
    }
    await figure.getByRole('button', { name: '看原图' }).click()
    assert.equal(await page.getByRole('dialog', { name: '卷面原图' }).locator('img').evaluate(image => image.naturalWidth), pixels[name][0])

    // 打印：占的地方和原图一样；没有编号、高亮层和按钮。
    const html = printHtml(consumption)
    for (const screenOnly of ['data-canonical-figure-region-id', 'figure-block-halo"', 'figure-block-area"', '看原图', '放大看']) {
      assert(!html.includes(screenOnly), `print must not carry ${screenOnly}`)
    }
    // 三款 PDF 会统一改正文的字号和行距，图里的字不能跟着变。
    const product = applyStudentProductLayout(html, {
      profile: 'student-friendly-v1', fontSizePt: 12, figureLayout: 'natural', answerBoxHeightsMm: { application: 65, continuation: 57 },
    }, 'largeNoListening').replace('</head>', `<style>${leadingCss([{ lh: 19.5 }])}</style></head>`).replace('<body', '<body data-pdf-block="0"')
    assert(product.includes('<body data-pdf-block="0"'))
    const heights = []
    for (const [index, source] of [html, product, printHtml(consumptionWith(name, false).consumption)].entries()) {
      await page.setViewportSize({ width: 794, height: 1123 })
      await page.emulateMedia({ media: 'print' })
      await page.setContent(source, { waitUntil: 'load' })
      await page.evaluate(() => document.fonts.ready)
      heights.push(await page.locator(`figure[data-canonical-media-id="${mediaId}"]`).evaluate(node => node.getBoundingClientRect().height))
      if (index < 2) assert.deepEqual(await page.locator('.figure-block').evaluate(overflow), [], `${name}: words leave their part in print`)
      // 图印得再小，字也在格子正中（上下差不到字号的 3%），不会跳上去压框线；画的边不被切平。
      if (index < 2) {
        const drawnSmall = await page.locator('.figure-block').evaluate(root => {
          root.style.setProperty('--figure-block-width', '320px')
          const off = [...root.querySelectorAll('.figure-block-part:not([data-figure-turned]) .figure-block-words')].map(words => {
            // 只量字本身的行，段落的框总是在正中。
            const rows = [...words.querySelectorAll('.figure-block-paragraph > span')].flatMap(span => [...span.getClientRects()]), box = words.getBoundingClientRect()
            const type = parseFloat(getComputedStyle(words).fontSize) * box.height / words.offsetHeight
            return [words.textContent.slice(0, 20), Math.abs((Math.min(...rows.map(row => row.top)) + Math.max(...rows.map(row => row.bottom)) - box.top - box.bottom) / 2 / type)]
          }).filter(([, share]) => share > 0.03)
          const { width, height } = root.getBoundingClientRect()
          root.style.removeProperty('--figure-block-width')
          return { off, ratio: width / height, cut: [...root.querySelectorAll('[data-figure-part="path"] > svg')].filter(svg => getComputedStyle(svg).overflow !== 'visible').length }
        })
        assert.deepEqual(drawnSmall.off, [], `${name}: small print keeps its words in the middle`)
        assert.equal(drawnSmall.cut, 0, `${name}: drawings are not cut at their edge`)
        assert(Math.abs(drawnSmall.ratio - block.canvas.width / block.canvas.height) < 0.01, `${name}: small print keeps its shape`)
      }
    }
    assert(Math.max(...heights) - Math.min(...heights) < 1, `${name}: print footprint changed ${heights}`)
    if (name === 'tree') {
      const sizes = []
      for (const withBlock of [true, false]) {
        await page.setContent(printHtml(consumptionWith(name, withBlock, tall).consumption), { waitUntil: 'load' })
        sizes.push(await page.locator(`figure[data-canonical-media-id="${mediaId}"]`).evaluate(node => {
          const { height } = node.getBoundingClientRect()
          return [height, node.firstElementChild.getBoundingClientRect().height]
        }))
      }
      for (const index of [0, 1]) assert(Math.abs(sizes[0][index] - sizes[1][index]) < 1, `a tall picture shrinks to one page: ${JSON.stringify(sizes)}`)
    }
    await page.close()
  }))
} finally {
  await browser.close()
  await server.close()
}
console.log('verify-figure-block: format, references, compile, screen, phone and print all hold')
