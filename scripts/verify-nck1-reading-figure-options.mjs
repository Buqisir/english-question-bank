#!/usr/bin/env node

import assert from 'node:assert/strict'
import path from 'node:path'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { digestJson, sha256, withoutKey } from '../shared/paper-canonical/stable.mjs'
import { rasterPdfRegion } from '../server/paper-canonical/pdfRegionRaster.mjs'
import { produceNck1DocxMaterialization } from '../server/paper-import/nck1DocxMaterializationProducer.mjs'
import { makeSyntheticNck1DocxFixture } from '../test-fixtures/paper-import/nck1-docx-materialization-v1/fixture.mjs'
import { importCanonicalCandidate, compileNck1MaterializationCandidatePreview } from '../shared/paper-canonical/compiler.mjs'
import { buildNck1ReviewConsumption, printConsumption } from '../server/import-review/revisionProjection.mjs'
import { validateNck1SourceMaterialization } from '../shared/paper-canonical/nck1SourceMaterialization.mjs'
import { canonicalConsumptionPrintPayload } from './import-pipeline/canonical-consumption-print-payload.mjs'
import { buildPrintHtml } from '../server/print-renderer.mjs'

const fixture = makeSyntheticNck1DocxFixture({ mediaLayout: true })
const produced = produceNck1DocxMaterialization({ paperId: fixture.paperId, documents: fixture.sourceDocuments })
assert.equal(produced.disposition, 'ready_for_verification')
const materialization = structuredClone(produced.materialization)
materialization.schemaVersion = 'nck1-source-materialization-v3'
// Synthetic repeated source raster, with four separate occurrence identities.
// This tests transport/ownership, not source-faithful visual measurement.
const figures = 'ABCD'.split('').map((label) => ({
  ...structuredClone(materialization.media[0]),
  mediaId: `media:option-${label}`,
}))
materialization.media.push(...figures)
materialization.sourceCoverage.visuals.push(...figures.map((figure) => ({
  visualId: `visual:${figure.mediaId}`, page: 1, disposition: 'content_media', targetId: figure.mediaId,
})))
materialization.groups[0].questions[0].options = figures.map((figure, index) => ({
  label: 'ABCD'[index], figure: { mediaId: figure.mediaId },
}))
const media = [
  ...produced.mediaFiles.map(({ mediaId, bytes }) => ({ mediaId, bytes })),
  ...figures.map(({ mediaId }) => ({ mediaId, bytes: produced.mediaFiles[0].bytes })),
]
// Optional focused replay of the owner's original Q33; the surrounding paper
// remains synthetic. No copyrighted source PDF is committed as a fixture.
const sourcePdf = process.env.EQB_SHENZHEN_QUESTION_PDF
if (sourcePdf) {
  const bytes = new Uint8Array(readFileSync(sourcePdf))
  const sourceSha256 = sha256(bytes)
  assert.equal(sourceSha256, 'sha256:df0c4e0a0d1aee4557f122591e3b778d7b48f2f324d75dba120343bb00926c80')
  const documentId = 'shenzhen-question-source'
  materialization.documents.push({ documentId, role: 'question_source', mediaType: 'application/pdf', sha256: sourceSha256, byteLength: bytes.length, pageCount: 8 })
  fixture.sourceDocuments.push({ documentId, bytes })
  const target = materialization.groups[0].questions[0]
  target.source = { kind: 'page_region', documentId, page: 4, region: { x: 0, y: 0.69, width: 1, height: 0.1 } }
  target.stem = 'Q33 images only — synthetic question and answer, not the original Q33'
  const matrices = [
    [20.52, 0, 0, -51.48, 74.64, 658.56],
    [24.6, 0, 0, -51.96, 194.04, 658.56],
    [22.08, 0, 0, -51.96, 314.04, 657.84],
    [19.56, 0, 0, -51.96, 410.16, 659.52],
  ]
  const labels = [60, 180, 300, 396].map((leftPt, index) => ({ label: 'ABCD'[index], leftPt, topPt: 646, widthPt: 11.33, heightPt: 16 }))
  const measurementEvidenceBody = { schemaVersion: 'reading-source-layout-measurement-v1', questionId: target.questionId, sourcePdfSha256: sourceSha256, sourcePage: 4, pageWidthPt: 595, pageHeightPt: 841.9, coordinateSystem: 'question_page_top_left_pt', labels }
  const intent = {
    schemaVersion: 'reading-option-figure-source-layout-intent-v1', questionId: target.questionId,
    sourcePage: 4, coordinateSystem: 'question_content_box_pt',
    measurementEvidence: { kind: 'digest_bound_external_evidence', evidenceSchemaVersion: measurementEvidenceBody.schemaVersion, evidenceDigest: digestJson(measurementEvidenceBody), sourceDocumentSha256: sourceSha256 },
    rowStartPt: 24, rowWidthPt: 369.72, bankHeightPt: 56.12, labelFontSizePt: 10.5,
    labelLineHeightPt: 16, stemToBankGapPt: 4.5, questionTailGapPt: 9,
    placements: matrices.map((matrix, index) => ({
      optionId: `option:${target.questionId}:${'ABCD'[index]}`, label: 'ABCD'[index],
      sourceSpanId: `source-span:q33:${'ABCD'[index]}`, sourcePlacementMatrix: matrix,
      labelLeftPt: labels[index].leftPt - 60, labelTopPt: 40.12,
      imageLeftPt: matrix[4] - 60, imageTopPt: matrix[5] + matrix[3] - 605.88,
      imageWidthPt: matrix[0], imageHeightPt: -matrix[3],
    })),
  }
  intent.intentDigest = digestJson(intent)
  target.figureLayout = { intent, measurementEvidenceBody }
  matrices.forEach((matrix, index) => {
    const extraction = { kind: 'pdf_crop', documentId, page: 4, density: 300, region: { x: matrix[4] / 595, y: (matrix[5] + matrix[3]) / 841.9, width: matrix[0] / 595, height: -matrix[3] / 841.9 } }
    const raster = rasterPdfRegion({ pdfBytes: bytes, ...extraction })
    const figure = materialization.media.find((entry) => entry.mediaId === figures[index].mediaId)
    Object.assign(figure, { extraction, sha256: sha256(raster.bytes), pixelWidth: raster.pixelWidth, pixelHeight: raster.pixelHeight })
    figure.publication.sourceSha256 = figure.sha256
    media.find((entry) => entry.mediaId === figure.mediaId).bytes = raster.bytes
  })
  measurementEvidenceBody.images = figures.map(({ mediaId }) => {
    const captured = materialization.media.find((entry) => entry.mediaId === mediaId)
    return { mediaId, sha256: captured.sha256 }
  })
  intent.measurementEvidence.evidenceDigest = digestJson(measurementEvidenceBody)
  intent.intentDigest = digestJson(withoutKey(intent, 'intentDigest'))
}
function input(value = materialization) {
  return {
    kind: 'nck1-source-materialization',
    materializationBytes: new TextEncoder().encode(JSON.stringify(value)),
    documents: fixture.sourceDocuments.map(({ documentId, bytes }) => ({ documentId, bytes })),
    media,
  }
}
const imported = importCanonicalCandidate(input())
assert.deepEqual(imported.issues, [])
const preview = compileNck1MaterializationCandidatePreview(imported.candidate)
assert.deepEqual(preview.unresolvedIssues || [], [])
assert(preview.compilation)
const consumption = buildNck1ReviewConsumption(preview.candidate, preview.compilation)
const question = consumption.selections[0].projectedOccurrences[0].questions[0]
assert.deepEqual(question.options.map((option) => option.figure.mediaId), figures.map((figure) => figure.mediaId))

for (const [name, mutate] of [
  ['old schema', (value) => { value.schemaVersion = 'nck1-source-materialization-v2' }],
  ['mixed text', (value) => { value.groups[0].questions[0].options[0] = { label: 'A', text: 'Wrong mixed mode' } }],
  ['missing media', (value) => { value.groups[0].questions[0].options[0].figure.mediaId = 'missing' }],
  ['duplicate occurrence', (value) => { value.groups[0].questions[0].options[0].figure.mediaId = figures[1].mediaId }],
  ['malformed options', (value) => { value.groups[0].questions[0].options = {} }],
  ['non-reading family', (value) => { value.groups[5].questions[0].options = structuredClone(value.groups[0].questions[0].options) }],
]) {
  const invalid = structuredClone(materialization)
  mutate(invalid)
  assert(validateNck1SourceMaterialization(invalid).length > 0, `${name} must reject`)
  assert(importCanonicalCandidate(input(invalid)).issues.length > 0, `${name} cannot import`)
}
const tampered = input()
tampered.media = media.map((entry) => entry.mediaId === figures[0].mediaId
  ? { ...entry, bytes: new Uint8Array([1, 2, 3]) } : entry)
assert(importCanonicalCandidate(tampered).issues.length > 0, 'Changed image bytes must reject')
if (sourcePdf) {
  for (const change of ['digest', 'label', 'question', 'permutation', 'crop-page', 'crop-document', 'crop-box', 'locator-page', 'empty-placements', 'empty-images', 'empty-labels', 'zero-page', 'coordinate-system']) {
    const invalid = structuredClone(materialization)
    const target = invalid.groups[0].questions[0]
    const layout = target.figureLayout
    const image = invalid.media.find((entry) => entry.mediaId === figures[0].mediaId)
    if (change === 'digest') layout.intent.rowWidthPt += 1
    if (change === 'question') layout.intent.questionId = 'wrong-question'
    if (change === 'permutation') [target.options[0].figure, target.options[1].figure] = [target.options[1].figure, target.options[0].figure]
    if (change === 'crop-page') image.extraction.page = 3
    if (change === 'crop-document') image.extraction.documentId = 'question-source-1'
    if (change === 'crop-box') image.extraction.region.x += 0.01
    if (change === 'locator-page') target.source.page = 3
    if (change === 'empty-placements') layout.intent.placements = []
    if (change === 'empty-images') layout.measurementEvidenceBody.images = []
    if (change === 'empty-labels') layout.measurementEvidenceBody.labels = []
    if (change === 'zero-page') layout.measurementEvidenceBody.pageWidthPt = 0
    if (change === 'coordinate-system') layout.measurementEvidenceBody.coordinateSystem = 'invented'
    if (change === 'label') layout.measurementEvidenceBody.labels[0] = null
    if (change !== 'digest') {
      layout.intent.measurementEvidence.evidenceDigest = digestJson(layout.measurementEvidenceBody)
      layout.intent.intentDigest = digestJson(withoutKey(layout.intent, 'intentDigest'))
    }
    assert(validateNck1SourceMaterialization(invalid).length > 0, `Malformed ${change} must reject`)
  }
  const fabricated = structuredClone(materialization)
  const layout = fabricated.groups[0].questions[0].figureLayout
  layout.measurementEvidenceBody.labels.forEach((label) => { label.topPt += 10 })
  layout.intent.placements.forEach((placement) => { placement.labelTopPt += 10 })
  layout.intent.bankHeightPt += 10
  layout.intent.measurementEvidence.evidenceDigest = digestJson(layout.measurementEvidenceBody)
  layout.intent.intentDigest = digestJson(withoutKey(layout.intent, 'intentDigest'))
  assert.deepEqual(validateNck1SourceMaterialization(fabricated), [], 'Fabricated coordinates can be internally consistent')
  assert(importCanonicalCandidate(input(fabricated)).issues.some((issue) => issue.code === 'MATERIALIZATION_FIGURE_MEASUREMENT_UNVERIFIED'), 'Actual source PDF must reject internally consistent but fabricated label positions')
}

const printHtml = new Map()
const corrected = question.options.find(option => option.optionId !== question.correctOptionId)
assert(question.correctOptionId)
for (const versionType of ['student', 'teacher']) {
  const print = printConsumption(consumption)
  const payload = canonicalConsumptionPrintPayload(print, 'Synthetic figure-option paper',
    new Map([[question.questionId, corrected.label]]))
  const html = buildPrintHtml({
    title: payload.title, versionType, printStyle: payload.printStyle,
    items: payload.items.map((item) => ({ detail: payload.details.get(item.questionGroupId), note: '', score: 0, sectionTitle: '' })),
    blocks: payload.blocks, questionNumberStart: 1, canonicalConsumption: print,
  })
  assert.equal((html.match(/data-canonical-figure-options/g) || []).length, 1)
  for (const figure of figures) assert(html.includes(`data-canonical-media-id="${figure.mediaId}"`))
  assert.equal(html.includes('data-canonical-correct-option-id='), versionType === 'teacher')
  assert.equal(html.includes(`data-canonical-correct-option-id="${corrected.optionId}"`), versionType === 'teacher')
  if (versionType === 'teacher') {
    assert(html.slice(html.indexOf(`data-canonical-question-id="${question.questionId}"`))
      .includes(`<strong>【答案】</strong>${corrected.label}`))
  } else {
    assert(!html.includes('<strong>【答案】</strong>'))
  }
  printHtml.set(versionType, html)
}

// A picture replaced by a sharper one is a display variant. The options and the pictures in table cells must show it, on paper and on screen (BUB-635).
const source = media => `data:${media.mimeType};base64,${media.encodedBytes}`
const sharp = structuredClone(consumption)
const findCellPicture = node => node?.kind === 'media_ref' ? node.mediaId : node && typeof node === 'object' ? Object.values(node).map(findCellPicture).find(Boolean) : undefined
const [optionPicture, plainPicture, cellPicture] = [figures[0].mediaId, figures[1].mediaId, findCellPicture(sharp.selections)]
  .map(id => sharp.mediaArtifacts.find(item => item.mediaId === id))
assert(cellPicture, 'The fixture must hold a picture in a table cell')
for (const [extra, artifact] of [optionPicture, cellPicture].entries()) {
  const bytes = Buffer.concat([Buffer.from(artifact.encodedBytes, 'base64'), Buffer.from([extra])])
  artifact.displayVariant = { mimeType: artifact.mimeType, encodedBytes: bytes.toString('base64'), sha256: sha256(bytes) }
}
const studentPrintHtml = (value) => {
  const print = printConsumption(value)
  const payload = canonicalConsumptionPrintPayload(print, 'Synthetic figure-option paper')
  return buildPrintHtml({
    title: payload.title, versionType: 'student', printStyle: payload.printStyle,
    items: payload.items.map((item) => ({ detail: payload.details.get(item.questionGroupId), note: '', score: 0, sectionTitle: '' })),
    blocks: payload.blocks, questionNumberStart: 1, canonicalConsumption: print,
  })
}
{
  const html = studentPrintHtml(sharp)
  const printed = mediaId => html.match(/<img [^>]*>/g).find(tag => tag.includes(`data-canonical-media-id="${mediaId}"`)).match(/src="([^"]*)"/)[1]
  assert.equal(printed(optionPicture.mediaId), source(optionPicture.displayVariant), 'The PDF must show the sharper option picture')
  assert.equal(printed(plainPicture.mediaId), source(plainPicture), 'An option without one keeps its picture')
  assert.equal(printed(cellPicture.mediaId), source(cellPicture.displayVariant), 'The PDF must show the sharper picture in a table cell')
}

const { createServer } = await import('../app/node_modules/vite/dist/node/index.js')
const { chromium } = await import('../app/node_modules/playwright/index.mjs')
const vite = await createServer({ root: path.resolve('app'), server: { host: '127.0.0.1', port: 0 } })
await vite.listen()
const browser = await chromium.launch({ headless: true, channel: 'chromium' })
const artifacts = process.env.EQB_FIGURE_QA_ARTIFACTS
if (artifacts) mkdirSync(artifacts, { recursive: true })
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 2 })
  await page.route('**/qa/canonical-reading-consumption.json', (route) => route.fulfill({
    status: 200, contentType: 'application/json', body: JSON.stringify(consumption),
  }))
  const url = new URL('canonical-reading-qa.html', vite.resolvedUrls.local[0])
  url.searchParams.set('groupId', consumption.selections[0].groupIds[0])
  await page.goto(url.href)
  async function checkImages() {
    const bank = page.locator('[data-canonical-figure-options]')
    await bank.waitFor()
    assert.equal(await bank.locator('img').count(), 4)
    const geometry = await bank.locator('img').evaluateAll((images) => images.map((image) => ({
      width: image.getBoundingClientRect().width, left: image.getBoundingClientRect().left,
      top: image.getBoundingClientRect().top, loaded: image.complete && image.naturalWidth > 0,
      fit: getComputedStyle(image).objectFit, alt: image.alt,
    })))
    geometry.forEach((image, index) => {
      assert(image.loaded && image.width > 0)
      assert.equal(image.fit, sourcePdf ? 'fill' : 'contain')
      assert.equal(image.alt, `Option ${'ABCD'[index]}`)
      if (sourcePdf) {
        const placement = materialization.groups[0].questions[0].figureLayout.intent.placements[index]
        assert(Math.abs(image.width - placement.imageWidthPt * 4 / 3) < 0.1)
        assert(Math.abs(image.left - geometry[0].left - (placement.imageLeftPt - 14.64) * 4 / 3) < 0.1)
      }
      if (index) {
        assert(image.left > geometry[index - 1].left)
        if (!sourcePdf) assert(Math.abs(image.top - geometry[0].top) < 1)
      }
    })
    return bank
  }
  {
    const sharpPage = await browser.newPage()
    await sharpPage.route('**/qa/canonical-reading-consumption.json', (route) => route.fulfill({
      status: 200, contentType: 'application/json', body: JSON.stringify(sharp),
    }))
    await sharpPage.goto(url.href)
    for (const [media, want] of [[optionPicture, optionPicture.displayVariant], [plainPicture, plainPicture], [cellPicture, cellPicture.displayVariant]]) {
      assert.equal(await sharpPage.locator(`img[data-canonical-media-id="${media.mediaId}"]`).first().getAttribute('src'), source(want), `The page must show the current picture of ${media.mediaId}`)
    }
    await sharpPage.close()
  }
  await checkImages()
  assert.equal(await page.locator('[data-canonical-correct-option-id]').count(), 0)
  if (artifacts) await page.locator('.ps-question').first().screenshot({ path: path.join(artifacts, 'figure-options-screen.png') })
  // A phone column lists A to D from top to bottom, whole and in place: nothing to slide for (BUB-696).
  // This bare page keeps the A4 margins: 580 wide, its column is the 318px of a 390px phone.
  const phone = 580
  await page.setViewportSize({ width: phone, height: 844 })
  const stacked = await page.locator('[data-canonical-figure-options]').evaluate((bank) => {
    const box = (element) => { const { left, right, top, bottom, width, height } = element.getBoundingClientRect(); return { left, right, top, bottom, width, height } }
    return { column: box(bank.parentElement), scrolls: bank.parentElement.scrollWidth - bank.parentElement.clientWidth, bankScrolls: bank.scrollWidth - bank.clientWidth,
      images: [...bank.querySelectorAll('img')].map(box), labels: [...bank.querySelectorAll('span')].map(box) }
  })
  assert.deepEqual([stacked.scrolls, stacked.bankScrolls], [0, 0], 'Nothing slides sideways on a phone')
  assert(stacked.column.right <= phone, 'The column itself fits the phone')
  stacked.images.forEach((image, index) => {
    const original = question.options[index].figure
    assert(image.width > 0 && image.left >= stacked.column.left && image.right <= stacked.column.right + 1, `Picture ${index} stays inside the column`)
    assert(stacked.labels[index].right <= image.left + 1 && stacked.labels[index].top < image.bottom, `Label ${index} stands before its own picture`)
    if (index) assert(image.top >= stacked.images[index - 1].bottom, `Picture ${index} stands below the one before`)
    if (sourcePdf) {
      const placement = materialization.groups[0].questions[0].figureLayout.intent.placements[index]
      assert(Math.abs(image.width / image.height - placement.imageWidthPt / placement.imageHeightPt) < 0.02, 'Measured proportions are kept')
    } else assert(image.height <= 200.5, `${original.mediaId} keeps four pictures within reach`)
  })
  if (artifacts) await page.locator('.ps-question').first().screenshot({ path: path.join(artifacts, 'figure-options-mobile.png') })

  // Tables in the same phone column: words stay whole, the table never outgrows the page.
  async function measureTable(rows, width, { columnWidths, pictureBeside = 0, printed = false, pdf = false, olderFramed = false } = {}) {
    const changed = structuredClone(consumption)
    const occurrence = changed.selections[0].projectedOccurrences[0]
    const table = occurrence.content.blocks.find(({ kind }) => kind === 'table')
    const nodeIds = () => table.rows.flatMap((row) => [row.rowId, ...row.cells.flatMap((cell) => [cell.cellId, ...cell.inlines.map(({ nodeId }) => nodeId)])])
    const old = new Set(nodeIds())
    // The fixture's table holds a picture, and a paper must place every picture: it gets the last row.
    const pictures = table.rows.flatMap(({ cells }) => cells.flatMap(({ inlines }) => inlines.filter(({ kind }) => kind === 'media_ref')))
    Object.assign(table, { columnCount: rows[0].length, rows: rows.map((cells, r) => ({ rowId: `row:t:${r}`, cells: cells.map((text, c) => ({
      cellId: `cell:t:${r}:${c}`, columnStart: c, columnSpan: 1, rowSpan: 1, role: r ? 'data' : 'header', inlines: [{ kind: 'text', nodeId: `text:t:${r}:${c}`, text }] })) })) })
    if (columnWidths) table.columnWidths = columnWidths
    if (pictureBeside) {
      // One picture in each leading cell; every place is a media entry of its own.
      const [picture] = pictures
      const media = occurrence.media.find(({ mediaId }) => mediaId === picture.mediaId)
      const artifact = changed.mediaArtifacts.find(({ mediaId }) => mediaId === picture.mediaId)
      table.rows[0].cells.slice(0, pictureBeside).forEach((cell, index) => {
        const copy = index ? { mediaId: `${picture.mediaId}-${index}` } : {}
        cell.inlines = [{ ...picture, ...copy, nodeId: `${picture.nodeId}-${index}` }]
        if (index) { occurrence.media.push({ ...structuredClone(media), ...copy }); changed.mediaArtifacts.push({ ...artifact, ...copy }) }
      })
      for (const media of occurrence.media) if (media.mediaId.startsWith(picture.mediaId)) media.presentation = { ...media.presentation, widthRatio: 0.35 }
    } else table.rows.push({ rowId: 'row:t:pictures', cells: [{ cellId: 'cell:t:pictures', columnStart: 0, columnSpan: table.columnCount, rowSpan: 1, role: 'data', inlines: pictures }] })
    occurrence.blocks = structuredClone(occurrence.content.blocks)
    occurrence.anchors.contentNodeIds = [...occurrence.anchors.contentNodeIds.filter((id) => !old.has(id)), ...nodeIds()]
    const tablePage = await browser.newPage({ viewport: { width, height: 844 } })
    if (pdf) {
      await tablePage.setContent(studentPrintHtml(changed))
      // The text column of the A4 page; 24mm margins either side.
      await tablePage.evaluate(() => { document.body.style.cssText = 'width:162mm;margin:0' })
    } else {
      await tablePage.route('**/qa/canonical-reading-consumption.json', (route) => route.fulfill({ json: changed }))
      await tablePage.goto(url.href)
    }
    const tableAt = tablePage.locator(pdf ? '.canonical-reading-table' : '.ps-canonical-reading-table').first()
    await tableAt.waitFor()
    // The harness mounts no paper policy; every current paper carries this one.
    // Older papers carry none, and may hold a table in one of two framed columns.
    if (olderFramed) await tableAt.evaluate((table) => {
      const columns = table.parentElement.appendChild(Object.assign(document.createElement('div'), { className: 'ps-canonical-reading-framed-columns' }))
      columns.append(...[0, 1].map(() => Object.assign(document.createElement('div'), { className: 'ps-canonical-reading-framed-column' })))
      columns.firstChild.append(table)
    })
    else await tablePage.locator(pdf ? '.canonical-reading' : '.ps-surface').first().evaluate((surface) => { surface.dataset.canonicalRoleLayout = 'golden_reference_v1' })
    await tablePage.evaluate(() => document.fonts.ready.then(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))))
    if (printed || pdf) await tablePage.emulateMedia({ media: 'print' })
    const measured = await tableAt.evaluate((table) => {
      const broken = []
      const walker = document.createTreeWalker(table, NodeFilter.SHOW_TEXT)
      for (let node; (node = walker.nextNode());) for (const word of node.data.matchAll(/\w+/g)) {
        const range = document.createRange()
        range.setStart(node, word.index)
        range.setEnd(node, word.index + word[0].length)
        if (new Set([...range.getClientRects()].filter(({ width: w }) => w > 0.5).map(({ top }) => Math.round(top / 4))).size > 1) broken.push(word[0])
      }
      return { over: table.offsetWidth - table.parentElement.clientWidth, fit: table.dataset.narrowFit ?? null, broken,
        layout: getComputedStyle(table).tableLayout, picture: table.querySelector('img').getBoundingClientRect().width / table.parentElement.clientWidth }
    })
    await tablePage.close()
    return measured
  }
  const twoColumns = [['Fee', '€0.18 per minute, and the first ten minutes of every ride are free of charge'], ['Availability', '24/7 in every part of the town, from the station to the river and back again']]
  const fiveColumns = [['Tournament', 'Grades', 'Duration', 'Students', 'Registration'], ['Middle School', '5th-9th graders', '5 weeks', '7-20 students', 'Free training']]
  const tooLong = [['Internationalization', 'Institutionalization', 'Compartmentalization', 'Misunderstandings'], ['one', 'two', 'three', 'four']]
  const besidePicture = [['', 'A long description that runs on for many words beside its picture, so that the column of text asks for all the room there is'], ['Notes', 'Bring your own lunch and a warm coat, and be back at the gate before it closes']]
  const [whole, shared, compact, broken, picture, pictureRow, pictureCrowded, desktop, printed] = await Promise.all([measureTable(twoColumns, phone), measureTable(twoColumns, phone, { columnWidths: [1, 9] }),
    measureTable(fiveColumns, phone), measureTable(tooLong, phone), measureTable(besidePicture, phone, { pictureBeside: 1, columnWidths: [2, 3] }),
    measureTable([['', '', ''], ['Availability', 'Availability', 'Availability']], phone, { pictureBeside: 3 }),
    measureTable([['', besidePicture[0][1], 'Internationalization', 'Registration']], phone, { pictureBeside: 1 }),
    measureTable(twoColumns, 1280, { columnWidths: [1, 3] }), measureTable(twoColumns, phone, { columnWidths: [1, 3], printed: true })])
  const seen = ({ over, fit, broken: words }) => ({ over, fit, words })
  assert.deepEqual(seen(whole), { over: 0, fit: null, words: [] }, 'A phone table breaks between words only')
  assert.deepEqual(seen(shared), { over: 0, fit: null, words: [] }, 'Column shares of the source do not squeeze a word on a phone')
  assert.deepEqual(seen(compact), { over: 0, fit: 'compact', words: [] }, 'A crowded table shrinks its type before it breaks a word')
  assert(broken.fit === 'break' && broken.over <= 0, `Words too long for a phone never widen the page: ${JSON.stringify(broken)}`)
  assert(Math.abs(picture.picture - 0.35) < 0.01 && picture.over <= 0, `A picture keeps its size beside long text: ${JSON.stringify(picture)}`)
  assert(pictureRow.over <= 0 && !pictureRow.broken.length, `Pictures side by side shrink before they widen the page: ${JSON.stringify(pictureRow)}`)
  assert(pictureCrowded.over <= 0 && pictureCrowded.picture > 0.14, `A picture in a crowded table stays visible: ${JSON.stringify(pictureCrowded)}`)
  assert.deepEqual([desktop.fit, desktop.layout, printed.layout], [null, 'fixed', 'fixed'], 'An A4-wide or printed table keeps the shares of its source')
  // An A4 column, on a computer and in the PDF: whole words, unless they cannot fit side by side (BUB-697).
  const shortBesideLong = [['Symposium', Array(12).fill('a talk on what the town has learned from its river').join(', ')], ['Efficiency', 'one line']]
  const tooWide = [Array(6).fill('Internationalization'), Array(6).fill('one')]
  // A row of long dashes is one word to the browser.
  const dashes = [['Time', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri'], ['9:00', ...Array(5).fill('—'.repeat(8))]]
  const [screenWhole, pdfWhole, screenTight, pdfTight, screenDashes, pdfDashes, olderFramed] = await Promise.all([
    measureTable(shortBesideLong, 1280), measureTable(shortBesideLong, 1280, { pdf: true }),
    measureTable(tooWide, 1280), measureTable(tooWide, 1280, { pdf: true }),
    measureTable(dashes, 1280), measureTable(dashes, 1280, { pdf: true }), measureTable(tooWide, 1280, { olderFramed: true })])
  for (const [where, table] of Object.entries({ page: screenWhole, PDF: pdfWhole })) assert(table.over <= 1 && !table.broken.length, `A word stays whole beside long text on the ${where}: ${JSON.stringify(table)}`)
  for (const [where, table] of Object.entries({ page: screenTight, PDF: pdfTight, 'older framed page': olderFramed })) assert(table.over <= 1 && table.broken.length, `Words too wide for the ${where} break and do not widen it: ${JSON.stringify(table)}`)
  for (const [where, table] of Object.entries({ page: screenDashes, PDF: pdfDashes })) assert(table.over <= 1, `A row of long dashes does not widen the ${where}: ${JSON.stringify(table)}`)
  await page.emulateMedia({ media: 'print' })
  assert.notEqual(await page.locator('[data-canonical-figure-options]').evaluate((bank) => getComputedStyle(bank).display), 'flex', 'Printing from the browser keeps the printed row')
  await page.emulateMedia({ media: null })
  await page.setViewportSize({ width: 1280, height: 900 })
  for (const [versionType, html] of printHtml) {
    await page.setContent(html, { waitUntil: 'load' })
    await checkImages()
    const pdf = await page.pdf({ format: 'A4', printBackground: true })
    assert.equal(pdf.subarray(0, 4).toString(), '%PDF')
    assert(pdf.length > 10000)
    if (artifacts) {
      writeFileSync(path.join(artifacts, `figure-options-${versionType}.pdf`), pdf)
      await page.locator('.question').first().screenshot({ path: path.join(artifacts, `figure-options-${versionType}-print.png`) })
    }
  }
} finally {
  await browser.close()
  await vite.close()
}
console.log('verify-nck1-reading-figure-options: PASS')
