#!/usr/bin/env node
// draft-desk-b step1 (MF-2, plan.md "步1 — 服务器分页渲染器 + 实例池"):
// determinism verify for server/draft-paper/paginationRenderer.mjs.
//
// Renders the SAME synthetic print HTML 3 times through renderPaginatedPaper()
// and asserts: (1) pageCount is identical every run; (2) paginatedHtml is
// byte-identical every run, modulo pagedjs's own per-render-random UUIDs; and
// (3) every question group lands on the same page(s) every run.
//
// This remains a dedicated `e2e` job step rather than a verify-ci registry
// entry. Both jobs install the same pinned full Chromium once; the split keeps
// the slower browser route out of the daily registry without creating a
// second browser authority.
//
// KNOWN, EXPECTED non-determinism (confirmed locally, not a defect): pagedjs
// assigns a fresh random UUID to `data-ref` (and `data-split-to` /
// `data-split-from` on split fragments) on every render pass, purely to
// correlate fragments WITHIN that one render — spike-gate-dp1.md finding #4
// already relies on this (step2's group-id mapping reads `data-ref` inside a
// single render, never across renders). Comparing raw paginatedHtml strings
// across 3 independent renders is therefore never byte-identical; this
// script normalizes UUID-shaped tokens before the byte-identity comparison
// and separately proves per-group page-landing is stable, which is the
// property that actually matters for preview/export parity.

import { buildPrintHtml } from '../server/print-renderer.mjs'
import { renderPaginatedPaper } from '../server/draft-paper/paginationRenderer.mjs'
import { closeChromiumPool } from '../server/draft-paper/chromiumPool.mjs'
import { applyPlannedGroupBreaks, inspectGroups } from '../server/draft-paper/fixedPagePdfPlanner.mjs'

let passed = 0
let failed = 0

function assert(name, condition, details = '') {
  if (condition) {
    passed += 1
    console.log(`PASS ${name}`)
  } else {
    failed += 1
    console.error(`FAIL ${name}${details ? `\n  ${details}` : ''}`)
  }
}

// Mirrors draftPaperStore.mjs's addDraftFooterCss cascade (SW-4) — the real
// input contract this module is fed ("buildPrintHtml 产出 + addDraftFooterCss
// 之后的那种", per this cut's task spec) always has this second @page rule
// layered on top.
function addDraftFooterCss(html, title) {
  const safeTitle = String(title || '英语练习卷').replace(/\\/g, '\\\\').replace(/"/g, '\\"')
  const footerCss = `
@page {
  @bottom-center {
    content: "${safeTitle} · " counter(page);
    font-size: 9pt;
    color: #666;
  }
}
`
  return html.replace('</style>', `${footerCss}\n</style>`)
}

function makeLongPassage(paragraphCount, marker) {
  const paras = [`MARKER_${marker}_START`]
  for (let i = 0; i < paragraphCount; i++) {
    paras.push(`Paragraph ${i + 1}. ${'Lorem ipsum dolor sit amet, consectetur adipiscing elit. '.repeat(12)}`)
  }
  paras.push(`MARKER_${marker}_END`)
  return paras.join('\n\n')
}

function makeGroup(id, marker, questionCount, paragraphCount) {
  const questions = []
  for (let i = 0; i < questionCount; i++) {
    questions.push({
      id: `${id}-q${i + 1}`,
      questionNo: i + 1,
      stem: `Question ${i + 1} for ${id}?`,
      answer: 'A',
      explanation: `Explanation ${i + 1}.`,
      note: '',
      options: [
        { label: 'A', content: 'First option' },
        { label: 'B', content: 'Second option' },
        { label: 'C', content: 'Third option' },
        { label: 'D', content: 'Fourth option' },
      ],
    })
  }
  return {
    id,
    title: `${id} title`,
    groupType: 'reading',
    defaultScore: 2,
    passage: { title: `${id} passage`, materialText: makeLongPassage(paragraphCount, marker), summary: '' },
    questions,
  }
}

// Three groups, one with a long passage — forces a multi-page render (the
// long-passage-splits-across-pages scenario is DP-1 acceptance check (a))
// so the determinism assertion below is proving something non-trivial, not
// just "a 1-page render is stable".
const GROUP_SPECS = [
  { id: 'reading-a', marker: 'ALPHA', questionCount: 5, paragraphCount: 20 },
  { id: 'reading-b', marker: 'BRAVO', questionCount: 5, paragraphCount: 4 },
  { id: 'reading-c', marker: 'CHARLIE', questionCount: 5, paragraphCount: 4 },
]

function buildFixtureHtml() {
  const groups = GROUP_SPECS.map((spec) => makeGroup(spec.id, spec.marker, spec.questionCount, spec.paragraphCount))
  const items = groups.map((detail) => ({ detail, score: 2, sectionTitle: '', note: '' }))
  const blocks = [
    { type: 'section_header', title: '第一部分 阅读理解' },
    ...groups.map((g) => ({ type: 'question_group', questionGroupId: g.id, score: 2 })),
  ]
  const html = buildPrintHtml({
    title: 'Determinism Fixture Paper',
    versionType: 'student',
    printStyle: 'exam',
    items,
    blocks,
    questionNumberStart: 1,
  })
  return addDraftFooterCss(html, 'Determinism Fixture Paper')
}

// paged.js's per-render-random tokens (see module header) always take this
// canonical UUID shape (8-4-4-4-12 hex).
const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g
function normalizeRandomRefs(html) {
  return html.replace(UUID_RE, 'UUID')
}

// A real `.pagedjs_page` container's opening tag, excluding the plural
// `.pagedjs_pages` wrapper and `.pagedjs_pagebox` (both share the
// "pagedjs_page" prefix as a substring, so a naive substring match
// over-counts — `\b` word-boundary excludes them since there is no
// character boundary between "page" and the "s"/"box" that follows).
const PAGE_OPEN_RE = /<div class="[^"]*\bpagedjs_page\b[^"]*"/g

// paged.js keeps the ENTIRE original (un-split) source inside a hidden
// `<template data-ref="pagedjs-content">…</template>` ahead of the actual
// per-page render — every marker's FIRST occurrence in the serialized HTML
// is inside that inert template, not on a real page. Page-landing lookups
// must search only after it.
function findLandingPage(html, marker) {
  const templateEnd = html.indexOf('</template>')
  const idx = html.indexOf(`MARKER_${marker}`, templateEnd === -1 ? 0 : templateEnd)
  if (idx === -1) return null
  return [...html.slice(0, idx).matchAll(PAGE_OPEN_RE)].length // 1-based landing page index
}

console.log('Draft-paper pagination renderer determinism verify')

async function main() {
  // Grammar-fill chrome is wrapped to keep its heading/instruction together
  // naturally. An explicit group break must move that whole opening as well.
  const grammarFixture = `<html><head><style>
    @page { size: A4; margin: 20mm }
    .canonical-grammar-fill-opening { break-inside: avoid; break-after: avoid }
    </style></head><body><p>Previous group</p>
    <div class="canonical-grammar-fill-opening">
      <h2 class="section-header">Grammar fill</h2>
      <p class="reading-meta-instruction">Complete the passage.</p>
    </div>
    <section data-canonical-group-id="grammar"><p>Grammar passage body.</p></section>
    </body></html>`
  for (const planned of [false, true]) {
    const result = await renderPaginatedPaper(
      planned ? applyPlannedGroupBreaks(grammarFixture, ['grammar']) : grammarFixture, {
        inspect: page => page.evaluate(() => {
          const root = document.querySelector('.pagedjs_pages')
          return ['.section-header', '.reading-meta-instruction', 'section[data-canonical-group-id="grammar"]']
            .map(selector => Number(root.querySelector(selector).closest('.pagedjs_page').dataset.pageNumber))
        }),
      },
    )
    const expectedPage = planned ? 2 : 1
    assert(
      `grammar-fill heading, instruction and body stay on page ${expectedPage} (${planned ? 'planned break' : 'natural'})`,
      result.inspection.every(page => page === expectedPage),
      `pages: ${result.inspection.join(', ')}`,
    )
    assert(`grammar-fill ${planned ? 'planned break' : 'natural'} page count`, result.pageCount === expectedPage)
  }

  const html = buildFixtureHtml()

  const runs = []
  for (let i = 0; i < 3; i++) {
    // eslint-disable-next-line no-await-in-loop -- determinism requires sequential renders of the SAME input
    const result = await renderPaginatedPaper(html)
    runs.push(result)
  }

  assert('renders return exactly 3 results', runs.length === 3)

  assert(
    'pageCount is identical across 3 renders',
    runs.every((r) => r.pageCount === runs[0].pageCount),
    `pageCounts: ${runs.map((r) => r.pageCount).join(', ')}`,
  )
  assert('pageCount is greater than 1 (fixture actually spans pages)', runs[0].pageCount > 1, `pageCount=${runs[0].pageCount}`)

  for (const r of runs) {
    assert('paginatedHtml contains no <script> tag (contract: scripts stripped)', !/<script/i.test(r.paginatedHtml))
  }

  const normalized = runs.map((r) => normalizeRandomRefs(r.paginatedHtml))
  assert(
    'paginatedHtml is byte-identical across 3 renders (after normalizing pagedjs\'s per-render-random data-ref/data-split-* UUIDs)',
    normalized.every((h) => h === normalized[0]),
    normalized.every((h) => h === normalized[0])
      ? ''
      : `lengths: ${normalized.map((h) => h.length).join(', ')}`,
  )

  for (const spec of GROUP_SPECS) {
    for (const suffix of ['START', 'END']) {
      const marker = `${spec.marker}_${suffix}`
      const landings = runs.map((r) => findLandingPage(r.paginatedHtml, marker))
      assert(`marker ${marker} is found on a real page in every render`, landings.every((p) => p !== null && p > 0), `landings: ${landings.join(', ')}`)
      assert(
        `question group ${spec.id} (marker ${marker}) lands on the same page across 3 renders`,
        landings.every((p) => p === landings[0]),
        `landings: ${landings.join(', ')}`,
      )
    }
  }

  for (const r of runs) {
    assert('pdfBytes is non-empty', r.pdfBytes.length > 0, `length=${r.pdfBytes.length}`)
    assert('pdfBytes starts with the PDF magic header', Buffer.from(r.pdfBytes.slice(0, 5)).toString('latin1') === '%PDF-')
  }

  // BUB-542: a PDF-only render skips the serialized HTML but keeps the page count and PDF.
  const pdfOnly = await renderPaginatedPaper(html, { serializeHtml: false })
  assert('serializeHtml:false returns no paginatedHtml', pdfOnly.paginatedHtml === undefined)
  assert('serializeHtml:false keeps the same page count', pdfOnly.pageCount === runs[0].pageCount,
    `pageCount=${pdfOnly.pageCount} vs ${runs[0].pageCount}`)
  assert('serializeHtml:false still returns a PDF', Buffer.from(pdfOnly.pdfBytes.slice(0, 5)).toString('latin1') === '%PDF-')
  // The pack planner also measures with generatePdf:false through the same wrapper (2026-12-19 regression).
  const measured = await renderPaginatedPaper(html, { serializeHtml: false, generatePdf: false })
  assert('serializeHtml:false with generatePdf:false measures without a PDF', measured.pageCount === runs[0].pageCount && measured.pdfBytes === undefined)

  // BUB-686: part heading + section heading + instruction + first lines, pushed line by line
  // over a page end. The draft marker keeps the run with two lines of its group.
  const sheet = (fillerLines, { keep, teacherBreak = false, tall = false }) => `<html><head><style>@page{size:A4;margin:20mm}
body{margin:0;font-size:12pt;line-height:20pt}p,h2,section,div{margin:0;font-size:12pt}.page-break{break-before:page}
.section-header,.reading-meta-instruction{break-after:avoid}</style>${keep ? '<style data-pdf-keep-headings="v1"></style>' : ''}</head><body>
<section data-canonical-group-id="first" data-canonical-group-type="reading">${Array.from({ length: fillerLines }, (_, i) => `<p>Filler ${i}</p>`).join('')}</section>
<h2 class="section-header">第三部分</h2>${teacherBreak ? '<div class="page-break"></div>' : ''}<h2 class="section-header">第一节</h2><p class="reading-meta-instruction">阅读下面短文</p>
<section data-canonical-group-id="second" data-canonical-group-type="cloze"><p>${'word '.repeat(tall ? 2000 : 200)}</p></section></body></html>`
  const strandedAt = result => result.inspection.find(group => group.id === 'second').strandedHeadingPage
  let strandedWithout = 0
  for (let filler = 30; filler <= 37; filler += 1) {
    const plain = await renderPaginatedPaper(sheet(filler, { keep: false }), { inspect: inspectGroups, generatePdf: false })
    const kept = await renderPaginatedPaper(sheet(filler, { keep: true }), { inspect: inspectGroups, generatePdf: false })
    if (strandedAt(plain)) strandedWithout += 1
    assert(`${filler} lines before the heading: it keeps two lines of its group`, !strandedAt(kept) && kept.pageCount === 2,
      `stranded on ${strandedAt(kept)}, ${kept.pageCount} pages`)
    if (!strandedAt(plain)) assert(`${filler} lines before the heading: nothing stranded, nothing moved`,
      JSON.stringify(plain.inspection.map(group => group.pages)) === JSON.stringify(kept.inspection.map(group => group.pages)))
  }
  assert('the same paper strands its heading without the marker', strandedWithout >= 3, `${strandedWithout}`)
  const forced = await renderPaginatedPaper(sheet(10, { keep: true, teacherBreak: true }), { inspect: inspectGroups })
  const chrome = [...forced.paginatedHtml.matchAll(/第三部分|第一节|class="[^"]*\bpagedjs_page\b[^"]*"/g)].map(match => match[0].startsWith('class') ? '|' : match[0])
  assert('a teacher page break stays where it was put', chrome.join('').includes('第三部分|第一节'), chrome.join(''))
  const long = await renderPaginatedPaper(sheet(0, { keep: true, tall: true }), { inspect: inspectGroups, generatePdf: false })
  assert('a passage longer than a page still paginates', long.pageCount >= 3, `${long.pageCount} pages`)

  // BUB-734: title + caption + table, and two tables printed as one whose first ends with the title row of the
  // second, pushed line by line over a page end. A block product never leaves one of them behind.
  const row = (id, text) => `<tr id="${id}"><td>${text}</td><td>x</td></tr>`
  const tables = (fillerLines, product) => `<html><head><style>@page{size:A4;margin:20mm}
body{margin:0;font-size:12pt;line-height:20pt}p,h3{margin:0;font-size:12pt}table{border-collapse:collapse;width:100%}td{padding:3pt;break-inside:avoid}
h3,.caption{break-after:avoid}</style>${product ? '<style data-pdf-block-product="x"></style>' : ''}</head><body>
${Array.from({ length: fillerLines }, (_, i) => `<p>Filler ${i}</p>`).join('')}<h3 id="title">Title</h3><p id="caption" class="caption">Caption</p><table>${row('first', 'May')}${row('second', 'Fri')}
<tr id="group" data-pdf-group-row><td colspan="2">June</td></tr></table><table>${row('after', 'Sun')}${row('last', 'Mon')}</table></body></html>`
  const pagesOf = page => page.evaluate(() => Object.fromEntries(['title', 'caption', 'first', 'group', 'after']
    .map(id => [id, [...document.querySelectorAll('.pagedjs_page')].findIndex(sheetPage => sheetPage.querySelector(`#${id}`))])))
  const apart = ({ title, caption, first, group, after }) => title !== first || caption !== first || group !== after
  let apartWithout = 0
  for (let filler = 26; filler <= 36; filler += 1) {
    const plain = await renderPaginatedPaper(tables(filler, false), { inspect: pagesOf, generatePdf: false })
    const product = await renderPaginatedPaper(tables(filler, true), { inspect: pagesOf, generatePdf: false })
    if (apart(plain.inspection)) apartWithout += 1
    assert(`${filler} lines before a table: its title, caption and title row stay with it`, !apart(product.inspection) && product.pageCount <= 2, JSON.stringify(product.inspection))
  }
  assert('the same tables lose a title without the block product fix', apartWithout >= 2, `${apartWithout}`)

  // Titles that fill most of a page are not all taken along: the nearest one is.
  const tall = await renderPaginatedPaper(tables(7, true).replace('<h3 id="title">', '<h3 id="title" class="tall">').replace('h3,.caption{', '.tall{padding-top:540pt}h3,.caption{'), { inspect: pagesOf, generatePdf: false })
  assert('a tall run of titles leaves at most a quarter page: only the nearest goes along', tall.inspection.title === 0 && tall.inspection.caption === 1 && tall.inspection.first === 1, JSON.stringify(tall.inspection))

  // Slash alternatives print without spaces. In a tight five-column answer row they wrap after the slash, so no
  // cell has to split a word; a row that fits is untouched, and one that still does not fit falls back to equal columns.
  const answers = values => `<html><head><style>@page{size:A4;margin:20mm}body{margin:0;font:12pt/19.5pt "TeX Gyre Termes","Liberation Serif",serif}
.answer-keys{width:100%;border-collapse:collapse;table-layout:fixed}.answer-keys td{padding:0 8pt 0 0;overflow-wrap:anywhere}
.answer-keys--5{table-layout:auto;--answer-content-width:170mm}.answer-keys--bounded{table-layout:fixed}
.answer-key{display:flex;column-gap:.25em}.answer-value{min-width:0;overflow-wrap:break-word}</style></head>
<body data-pdf-edition="answerOnly"><table class="answer-keys answer-keys--5"><tbody>${[0, 5].map(start => `<tr>${values.slice(start, start + 5)
    .map((value, index) => `<td><span class="answer-key"><span>${56 + start + index}.</span> <span class="answer-value">${value}</span></span></td>`).join('')}</tr>`).join('')}</tbody></table></body></html>`
  const answerRow = page => page.evaluate(() => ({
    bounded: Boolean(document.querySelector('.pagedjs_page .answer-keys--bounded')), breaks: document.querySelectorAll('.pagedjs_page wbr').length,
    text: [...document.querySelectorAll('.pagedjs_page .answer-value')].map(node => node.textContent) }))
  const tight = ['an', 'that/which', 'spiritual', 'demonstrating', 'was recognized', 'acknowledgement', 'has fuel(l)ed', 'Although/Though/While/As', 'wider', 'extraordinarily']
  const roomy = ['an', 'that/which', 'to', 'is', 'a', 'of', 'the', 'in', 'as', 'by']
  const endless = Array(10).fill('pneumonoultramicroscopicsilicovolcanoconiosis')
  for (const [name, values, bounded, breaks] of [['tight', tight, false, 4], ['roomy', roomy, false, 0], ['endless', endless, true, 0]]) {
    const { inspection } = await renderPaginatedPaper(answers(values), { inspect: answerRow, generatePdf: false })
    assert(`${name} answer row: slash wraps before words split`, inspection.bounded === bounded && inspection.breaks === breaks && inspection.text.join() === values.join(), JSON.stringify(inspection))
  }

  await closeChromiumPool()

  if (failed > 0) {
    console.error(`\nDraft-paper pagination renderer determinism verify FAILED: ${passed} passed, ${failed} failed`)
    process.exit(1)
  }
  console.log(`\nDraft-paper pagination renderer determinism verify passed: ${passed} passed, 0 failed`)
}

main().catch(async (error) => {
  console.error('Draft-paper pagination renderer determinism verify CRASHED:', error)
  await closeChromiumPool().catch(() => {})
  process.exit(1)
})
