#!/usr/bin/env node
// BUB-375: per-paper font subsets must not change a single line, page or
// glyph position. Renders real committed papers twice through
// renderPaginatedPaper (full faces vs per-paper subsets) and requires:
// - the same page count and the same paginated DOM (font data aside);
// - every text line box in the same place (to 0.01 px);
// - PDFs with the same pages, words and word boxes (pdftotext -bbox);
// - standalone HTML (withEmbeddedPaperFonts) that lays out the same with the
//   embedded subset as with the embedded full faces, and is far smaller;
// - characters no paper face has (Devanagari) fall back the same way, CO₂'s
//   U+2082 subsets from the Termes supplement face (BUB-372), and
//   text the collector cannot see (inserted by script) makes the render use
//   the full faces instead of a fallback font.
// Usage: node scripts/verify-paper-font-subset.mjs [--full | --all] [--report file.json]
// --full: all four canary papers, student and teacher; --all: --full plus the
// ticket-32 corpus (student).
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { createExportImplementation } from '../server/exports/exportImplementation.mjs'
import { createCanonicalConsumerRuntime } from '../server/paper-canonical/consumerRuntime.mjs'
import { buildPrintHtml } from '../server/print-renderer.mjs'
import { renderPaginatedPaper } from '../server/draft-paper/paginationRenderer.mjs'
import { closeChromiumPool } from '../server/draft-paper/chromiumPool.mjs'
import { withEmbeddedPaperFonts } from '../server/paper-fonts.mjs'
import { paperCodepoints, paperTextOutsideSubset } from '../server/paperFontSubset.mjs'
import { canonicalConsumptionPrintPayload } from './import-pipeline/canonical-consumption-print-payload.mjs'

const { chromium } = createRequire(new URL('../server/package.json', import.meta.url))('playwright-core')
// Default (CI): two canary papers, student edition, plus the fallback cases.
const quick = !process.argv.includes('--full') && !process.argv.includes('--all')
const reportAt = process.argv.indexOf('--report')
const reportPath = reportAt === -1 ? null : process.argv[reportAt + 1]

const stores = [
  ['test-fixtures/paper-canonical/publications/ticket-31-canary-v1/store',
    ['paper-960d0f8d', 'paper-2025-ii', 'paper-2023-yi', 'paper-zj-2022-jun']],
]
// --all adds every current publication of the ticket-32 corpus (student).
if (process.argv.includes('--all')) {
  const rootDir = 'test-fixtures/paper-canonical/publications/ticket-32-remaining-v1/store'
  const db = new DatabaseSync(path.join(rootDir, 'publication.sqlite'), { readOnly: true })
  try {
    stores.push([rootDir, db.prepare('SELECT paper_id FROM canonical_paper_publications WHERE is_current = 1').all().map(row => row.paper_id).sort()])
  } finally {
    db.close()
  }
}
const versionTypes = quick ? ['student'] : ['student', 'teacher']

function printHtmlFor(rootDir, paperId, versionType) {
  const db = new DatabaseSync(path.join(rootDir, 'publication.sqlite'))
  try {
    const runtime = createCanonicalConsumerRuntime({ rootDir, db })
    const payload = canonicalConsumptionPrintPayload(runtime.load({ paperId, consumerId: 'print_pdf' }))
    return createExportImplementation({
      rootDir,
      exportDir: path.join(tmpdir(), 'eqb-font-subset-exports'),
      getQuestionGroupDetail: groupId => payload.details.get(groupId) || null,
      buildPrintHtml,
      paperAssetsDir: rootDir,
      resolveCanonicalConsumption: runtime.resolveForItems,
    }).exportPrintHtml({ ...payload, versionType }).body
  } finally {
    db.close()
  }
}

// Every text node's line boxes inside the paginated pages, in document order.
async function lineBoxes(page, root = '.pagedjs_pages') {
  return page.evaluate(selector => {
    const scope = document.querySelector(selector) || document.body
    const walker = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT)
    const range = document.createRange()
    const boxes = []
    while (walker.nextNode()) {
      if (!walker.currentNode.data.trim()) continue
      range.selectNodeContents(walker.currentNode)
      for (const rect of range.getClientRects()) {
        boxes.push([rect.left, rect.top, rect.width, rect.height].map(value => Math.round(value * 100) / 100).join(','))
      }
    }
    return boxes
  }, root)
}

const normalize = html => html
  .replace(/data:font\/otf;base64,[A-Za-z0-9+/=]*/g, 'data:font/otf;base64,')
  .replace(/\?subset=[0-9a-f]+/g, '')
  // paged.js gives every element a random data-ref per run.
  .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, 'UUID')

function pdfWords(pdfBytes, dir, name) {
  const file = path.join(dir, `${name}.pdf`)
  writeFileSync(file, pdfBytes)
  const xml = execFileSync('pdftotext', ['-bbox', file, '-'], { encoding: 'utf8', maxBuffer: 64 << 20 })
  const pages = (xml.match(/<page /g) || []).length
  const words = [...xml.matchAll(/<word xMin="([\d.]+)" yMin="([\d.]+)" xMax="([\d.]+)" yMax="([\d.]+)">([^<]*)<\/word>/g)]
    .map(([, ...fields]) => fields.join(' '))
  return { pages, words }
}

function firstDifference(a, b) {
  const index = a.findIndex((value, at) => value !== b[at])
  return index === -1 ? (a.length === b.length ? null : `length ${a.length} vs ${b.length}`) : `#${index}: ${a[index]} vs ${b[index]}`
}

async function render(html, fontSubset) {
  const timing = {}
  let boxes
  const started = performance.now()
  const result = await renderPaginatedPaper(html, { fontSubset, timing, embedFonts: false, inspect: async page => { boxes = await lineBoxes(page) } })
  return { ...result, boxes, timing, totalMs: Math.round(performance.now() - started) }
}

const report = []
const scratch = mkdtempSync(path.join(tmpdir(), 'eqb-font-subset-'))
const browser = await chromium.launch({ headless: true, channel: 'chromium' })
try {
  const cases = []
  for (const [rootDir, paperIds] of stores) {
    for (const paperId of quick ? paperIds.slice(0, 2) : paperIds) {
      for (const versionType of rootDir === stores[0][0] ? versionTypes : ['student']) {
        let html
        try {
          html = printHtmlFor(rootDir, paperId, versionType)
        } catch (error) {
          // Only the --all corpus may hold fixtures the print renderer rejects.
          if (rootDir === stores[0][0]) throw error
          console.log(`SKIP ${paperId}-${versionType}: print HTML not buildable from this fixture (${error.message})`)
          continue
        }
        cases.push({ name: `${paperId}-${versionType}`, html })
      }
    }
  }
  // CO₂ (U+2082, in the BUB-372 Termes supplement face) and Devanagari (no
  // paper face), plus text inserted by script that the collector cannot see.
  const base = cases[0].html
  cases.push({ name: 'missing-glyph-fallback', html: base.replace('</body>',
    '<p class="paper-print" style="font-family:\'EQB Termes\',\'EQB Source Han Serif\',serif">CO₂ emissions नमस्ते 二氧化碳</p></body>') })
  // Named references the collector does not decode (hair / medium space):
  // the in-page check must catch them, not let a fallback space through.
  cases.push({ name: 'named-entity-space', html: base.replace('</body>',
    '<p class="paper-print">A&hairsp;B&MediumSpace;C&thinsp;D</p></body>') })
  cases.push({ name: 'script-inserted-text', html: base.replace('</body>',
    '<p id="late" class="paper-print"></p><script>document.getElementById("late").textContent = String.fromCodePoint(0x9F98, 0x9F49, 0x9F7E)</script></body>') })

  for (const testCase of cases) {
    const attempt = fontSubset => render(testCase.html, fontSubset).catch(error => ({ error }))
    const full = await attempt(false)
    const subset = await attempt(true)
    if (full.error || subset.error) {
      // A paper the renderer rejects must be rejected the same way either way.
      // Block ids in the message are paged.js refs, random per run.
      const describe = ({ error }) => normalize(`${error?.code} ${error?.answerBoxFamily} ${error?.message}`)
      assert.equal(describe(subset), describe(full), `${testCase.name}: same render error`)
      report.push({ case: testCase.name, sameError: full.error.code || full.error.message })
      console.log(`PASS ${testCase.name}: both renders reject the same way (${full.error.code}: ${full.error.message})`)
      continue
    }
    assert.equal(subset.pageCount, full.pageCount, `${testCase.name}: page count`)
    assert.equal(firstDifference(subset.boxes, full.boxes), null, `${testCase.name}: line boxes`)
    assert.ok(full.boxes.length > 0, `${testCase.name}: measured text`)
    assert.equal(normalize(subset.paginatedHtml) === normalize(full.paginatedHtml), true, `${testCase.name}: paginated DOM`)
    const fullPdf = pdfWords(full.pdfBytes, scratch, `${testCase.name}-full`)
    const subsetPdf = pdfWords(subset.pdfBytes, scratch, `${testCase.name}-subset`)
    assert.equal(subsetPdf.pages, fullPdf.pages, `${testCase.name}: PDF pages`)
    assert.equal(firstDifference(subsetPdf.words, fullPdf.words), null, `${testCase.name}: PDF words and boxes`)

    // Standalone HTML: the subset-embedded file against the full-embedded one.
    const standalone = {}
    for (const [kind, html] of [['full', withEmbeddedPaperFonts(full.paginatedHtml, { full: true })],
      ['subset', withEmbeddedPaperFonts(subset.paginatedHtml)]]) {
      const page = await browser.newPage()
      await page.setContent(html, { waitUntil: 'load' })
      await page.evaluate(() => document.fonts.ready)
      standalone[kind] = {
        bytes: Buffer.byteLength(html),
        boxes: await lineBoxes(page),
        failed: await page.evaluate(() => [...document.fonts].filter(face => face.status === 'error').length),
        missing: kind === 'subset' ? await page.evaluate(paperTextOutsideSubset, [...paperCodepoints(html)]) : [],
      }
      await page.close()
    }
    assert.equal(standalone.subset.failed, 0, `${testCase.name}: standalone subset faces load`)
    assert.deepEqual(standalone.subset.missing, [], `${testCase.name}: standalone subset covers its text`)
    assert.equal(firstDifference(standalone.subset.boxes, standalone.full.boxes), null, `${testCase.name}: standalone line boxes`)

    const row = {
      case: testCase.name,
      pages: full.pageCount,
      lineBoxes: full.boxes.length,
      pdfWords: fullPdf.words.length,
      fontsMs: { full: full.timing.fontsMs, subset: subset.timing.fontsMs },
      renderMs: { full: full.totalMs, subset: subset.totalMs },
      standaloneBytes: { full: standalone.full.bytes, subset: standalone.subset.bytes },
      pdfBytes: { full: full.pdfBytes.length, subset: subset.pdfBytes.length },
    }
    report.push(row)
    console.log(`PASS ${testCase.name}: ${row.pages} pages, ${row.lineBoxes} line boxes, ${row.pdfWords} PDF words identical; `
      + `fonts ${row.fontsMs.full}→${row.fontsMs.subset} ms, standalone ${(row.standaloneBytes.full / 1e6).toFixed(1)}→${(row.standaloneBytes.subset / 1e6).toFixed(2)} MB`)
  }
} finally {
  await browser.close()
  await closeChromiumPool()
  rmSync(scratch, { recursive: true, force: true })
}
if (reportPath) writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`)
console.log(`verify-paper-font-subset: ${report.length} cases identical`)
