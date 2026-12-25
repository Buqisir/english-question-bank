import { deepStrictEqual, equal, match, throws } from 'node:assert/strict'
import test from 'node:test'
import { digestJson } from '../../shared/paper-canonical/stable.mjs'
import { buildOcrTextLineTable, projectOcrTextLineTables } from '../../server/paper-import/ocrTextLineTable.mjs'
import { nck1OcrEvidenceDigest, unionRegion } from '../../server/paper-import/nck1OcrSourceEvidence.mjs'
import { deriveNck1MaterializationBundle } from '../../server/paper-canonical/nck1MaterializationAdapter.mjs'
import { produceNck1OcrMaterialization } from '../../server/paper-import/nck1OcrMaterializationProducer.mjs'
import { makeSyntheticNck1OcrFixture } from '../../test-fixtures/paper-import/nck1-ocr-evidence-v1/fixture.mjs'
import { planTextTables } from './lib-text-table.mjs'

// 滨州 2026-03 and 杭州 2026-05: a table whose rows were confirmed as paragraphs. One recognized line runs
// across the columns, a folded cell goes on in the next line, and a merged cell is read between two rows.
const LINES = [['i0', 'Service Packages'], ['i1', 'Package Price Inclusions'], ['i2', 'Basic £19.99 Smart app access, technical'], ['i3', 'support'],
  ['i4', 'Halls'], ['i5', 'River £2 Free'], ['i6', 'Ship £3 Free'], ['i7', 'Key Benefits']]
// 「support」 stands under the last column; 「Halls」 half way between its two rows, left of them.
const PLACE = { 3: { x: 0.6, width: 0.1 }, 4: { width: 0.1, y: 0.325 }, 5: { x: 0.4, width: 0.4, y: 0.3 }, 6: { x: 0.4, width: 0.4 } }
const at = index => ({ x: 0.1, y: 0.1 + index * 0.05, width: 0.8, height: 0.04, ...PLACE[index] })
const box = (from, to) => unionRegion(LINES.slice(from, to + 1).map((_, index) => ({ region: at(from + index) })))
const paragraph = (id, from, to = from) => ({ kind: 'paragraph', blockId: id, role: 'body', content: [{ kind: 'text', text: LINES.slice(from, to + 1).map(line => line[1]).join(' ') }],
  source: { kind: 'page_region', documentId: 'q', page: 3, region: box(from, to) } })
function paper({ stray, furniture = [] } = {}) {
  const blocks = [paragraph('b0', 0), paragraph('b1', 1), paragraph('b2', 2, 3), paragraph('b4', 4), paragraph('b5', 5), paragraph('b6', 6), paragraph('b7', 7)]
  return {
    materialization: { paperId: 'p', groups: [{ groupId: 'g', slotId: 'reading-a', family: 'reading', blocks, questions: [] }], media: [], answers: [],
      sourceCoverage: { documentId: 'q', visuals: [] }, listening: { transcript: [] } },
    confirmation: { schemaVersion: 'nck1-ocr-source-confirmation-v3', confirmed: true, documents: [{ documentId: 'q', pages: [{ page: 3,
      orderedItems: LINES.map(([itemId, text]) => ({ itemId, text, observationIds: [`o-${itemId}`] })), furnitureObservationIds: furniture, visualClassifications: [] }] }] },
    evidence: { documents: [{ documentId: 'q', pages: [{ page: 3, observations: [...LINES.map(([itemId, text], index) => ({ observationId: `o-${itemId}`, text, region: at(index) })),
      ...(stray ? [{ observationId: 'stray', text: 'x', region: { x: 0.4, y: 0.3, width: 0.02, height: 0.02 } }] : [])] }] }] },
    review: { targets: [{ jsonPointer: '/groups/0/blocks/6/content/0/text', before: 'Key Benefits', decision: 'corrected', note: 'n', corrections: [1] }] },
    report: { entries: [{ category: 'ocr_misrecognition', after: 'x', materializationTarget: { jsonPointer: '/groups/0/blocks/2/content/0/text' } }, { after: 'y', materializationTarget: { jsonPointer: '/groups/0/blocks/6/content/0/text' } }] },
    summaries: { groups: [{ groupId: 'g', paragraphs: ['b1', 'b2', 'b7'].map(paragraphId => ({ paragraphId, summary: '大意' })) }] },
    documents: {},
  }
}
const detail = { blockIds: ['b1', 'b2', 'b4', 'b5', 'b6'], reason: '照原页改回表格',
  rows: [{ header: true, cells: ['Package', 'Price', 'Inclusions'] }, { cells: ['Basic', '£19.99', 'Smart app access, technical support'] },
    { cells: ['Halls', 'River £2', 'Free'] }, { cells: ['Ship £3', [{ text: 'Free', marks: ['bold'] }]] }],
  merges: [{ row: 2, column: 0, rowSpan: 2, columnSpan: 1 }] }
const finding = (change = {}) => ({ key: 't', ruleId: 'V3.table-text', route: 'repair', detail: { ...detail, ...change } })
const reasonOf = (change, sources = paper()) => { const { next, refused } = planTextTables(sources, [finding(change)]); equal(next, null); return refused[0].reason }

test('rows confirmed as paragraphs become a table; the confirmation is untouched (BUB-616)', () => {
  const sources = paper()
  const { next, tables, refused } = planTextTables(sources, [finding()])
  deepStrictEqual(refused, [])
  const [group] = next.materialization.groups
  deepStrictEqual(group.blocks.map(block => block.kind), ['paragraph', 'table', 'paragraph'])
  deepStrictEqual(group.blocks[1].rows.map(row => row.cells.map(cell => cell.content.map(node => node.text).join(''))),
    [['Package', 'Price', 'Inclusions'], ['Basic', '£19.99', 'Smart app access, technical support'], ['Halls', 'River £2', 'Free'], ['Ship £3', 'Free']])
  deepStrictEqual(group.blocks[1].rows[3].cells[1].content, [{ kind: 'text', text: 'Free', marks: ['bold'] }])
  deepStrictEqual(sources, paper(), 'the sealed input stays as it was')
  equal(tables[0].pointer, '/groups/0/blocks/1')
  // What follows the table moves up with its decision; the line spread over cells leaves the report, on record.
  const moved = next.review.targets.find(target => target.before === 'Key Benefits')
  deepStrictEqual([moved.jsonPointer, moved.decision], ['/groups/0/blocks/2/content/0/text', 'corrected'])
  deepStrictEqual(next.report.entries.map(entry => entry.materializationTarget.jsonPointer), ['/groups/0/blocks/2/content/0/text'])
  deepStrictEqual([tables[0].retiredCorrections.length, tables[0].removedSummaries.length, next.summaries.groups[0].paragraphs.length], [1, 2, 1])
})

test('the server works the same table out of the sealed lines, and only that one', () => {
  const sources = paper()
  const { next } = planTextTables(sources, [finding()])
  const replay = (change = () => {}, { confirmation, evidence } = sources) => {
    const raw = structuredClone(next.materialization), expected = paper().materialization
    change(raw, expected)
    projectOcrTextLineTables(raw, expected, confirmation, evidence)
    return [raw, expected]
  }
  const [raw, expected] = replay()
  deepStrictEqual([expected.groups, expected.sourceCoverage], [raw.groups, raw.sourceCoverage])
  throws(() => replay(raw => { raw.groups[0].blocks[1].rows[1].cells[0].content[0].text = 'Basics' }), /exactly the declared source text/u)
  throws(() => replay(raw => { raw.groups[0].family = 'cloze' }), /top-level Reading table/u)
  throws(() => replay((raw, expected) => { expected.groups[0].blocks[3].content[0].text = 'Other' }), /whole consecutive paragraphs/u)
  throws(() => replay((raw, expected) => { expected.groups[0].blocks.splice(3, 0, { kind: 'figure', source: { ...paragraph('f', 4).source } }) }), /whole consecutive paragraphs/u)
  // The old paragraph may not stay beside the table, here or in another passage, nor under another name.
  throws(() => replay(raw => { raw.groups[0].blocks.push(paragraph('b5', 5)) }), /still shown as a paragraph/u)
  throws(() => replay(raw => { raw.groups[0].blocks.push({ kind: 'framed_columns', blockId: 'f', columns: [{ blocks: [paragraph('copy', 5)] }] }) }), /still shown as a paragraph/u)
  throws(() => replay(raw => { raw.groups.push({ groupId: 'h', slotId: 'reading-b', family: 'reading', blocks: [paragraph('copy', 5)] }) }), /still shown as a paragraph/u)
  // Nothing declared: the expected side is left alone.
  const untouched = paper().materialization
  projectOcrTextLineTables(paper().materialization, untouched, sources.confirmation, sources.evidence)
  deepStrictEqual(untouched, paper().materialization)
})

test('a declaration that adds, drops, repeats, cuts or reorders text is refused', () => {
  const sources = paper()
  const { next } = planTextTables(sources, [finding()])
  const [{ ocrTextTable, targetId, page, region }] = next.materialization.sourceCoverage.visuals
  const build = (change, { confirmation, evidence } = sources) => {
    const declaration = structuredClone(ocrTextTable)
    change(declaration)
    return buildOcrTextLineTable({ declaration, confirmation, evidence, blockId: targetId, source: { kind: 'page_region', documentId: 'q', page, region } })
  }
  const row = (declaration, r, c) => declaration.rows[r].cells[c]
  equal(build(() => {}).rows.length, 4)
  throws(() => build(d => { row(d, 1, 2).pop() }), /survive exactly once/u)
  throws(() => build(d => { row(d, 3, 1)[0].itemId = 'i5' }), /cell parts/u)
  throws(() => build(d => { row(d, 3, 1)[0] = { ...row(d, 2, 2)[0] } }), /overlap/u)
  throws(() => build(d => { row(d, 1, 0)[0].end -= 1 }), /cut a word/u)
  throws(() => build(d => { row(d, 1, 1)[0].end -= 2; row(d, 1, 2)[0].start -= 3 }), /cut a word/u)
  throws(() => build(d => { row(d, 1, 0)[0].end += 1 }), /begin or end in a space/u)
  throws(() => build(d => { const { cells } = d.rows[1]; [cells[0], cells[1]] = [cells[1], cells[0]] }), /left to right/u)
  // Cells taken from different lines are placed by their boxes, merged ones too.
  throws(() => build(d => { const [, , last] = d.rows[1].cells; d.rows[1].cells[2] = [last[0]]; d.rows[1].cells[0] = [{ ...last[1] }]; delete d.rows[1].cells[0][0].join; d.rows[1].cells[1] = [{ itemId: 'i2', start: 0, end: 12 }] }), /left to right/u)
  throws(() => build(d => { [d.rows[0].cells[0], d.rows[2].cells[0]] = [d.rows[2].cells[0], d.rows[0].cells[0]] }), /source order/u)
  throws(() => build(d => { [d.rows[0], d.rows[1]] = [d.rows[1], d.rows[0]] }), /source order/u)
  throws(() => build(d => { row(d, 1, 2)[1].join = 'none' }), /need their join/u)
  throws(() => build(() => {}, Object.assign(paper(), { confirmation: { ...sources.confirmation, schemaVersion: 'nck1-ocr-source-confirmation-v1' } })), /exact sealed confirmation/u)
  throws(() => build(d => { delete row(d, 1, 2)[1].join }), /cell parts/u)
  throws(() => build(d => { d.itemIds.pop() }), /exact area/u)
  throws(() => build(d => { d.itemIds.splice(1, 1) }), /consecutive/u)
  throws(() => build(d => { d.merges.push({ row: 2, column: 1, rowSpan: 2, columnSpan: 1 }) }), /overlap|exceeds|uncovered|cell/u)
  throws(() => build(d => { d.confirmationDigest = 'sha256:other' }), /exact sealed confirmation/u)
  // Text recognized inside the area has to be someone's; a watermark already set aside is.
  throws(() => build(() => {}, paper({ stray: true })), /left out/u)
  equal(build(d => { d.confirmationDigest = digestJson(paper({ furniture: ['stray'] }).confirmation) }, paper({ stray: true, furniture: ['stray'] })).rows.length, 4)
})

test('what cannot be followed into one cell stops the repair', () => {
  match(reasonOf({ reason: 'x' }), /中文理由/u)
  match(reasonOf({ rows: [...detail.rows.slice(0, 3), { cells: ['Ship £3', 'Free'] }].map(row => ({ ...row, cells: row.cells.map(cell => (cell === 'Basic' ? 'Basix' : cell)) })) }), /找不到这一格的字：Basix/u)
  match(reasonOf({ blockIds: ['b1', 'b4'] }), /不是连着的/u)
  match(reasonOf({}, { ...paper(), documents: { 'analysis-x.json': { at: 'b2' } } }), /跟不到单元格.*b2/u)
  match(reasonOf({}, { ...paper(), documents: { 'analysis-x.json': { quote: 'Basic £19.99' } } }), /跨了两格.*Basic/u)
  match(reasonOf({}, { ...paper(), documents: { 'analysis-x.json': { note: '由原文“River £2 Free”可知，选 B' } } }), /跨了两格/u)
  match(reasonOf({}, { ...paper(), documents: { 'analysis-x.json': { note: '看“£2 Free”这一格' } } }), /跨了两格/u)
  match(reasonOf({}, { ...paper(), documents: { 'analysis-x.json': { note: 'Service Packages Package Price' } } }), /跨了两格/u)
  for (const quote of ['Smart app access', '由“technical support”可知', 'the price of the halls', 'Free of charge']) equal(planTextTables({ ...paper(), documents: { 'analysis-x.json': { quote } } }, [finding()]).refused.length, 0, quote)
  match(reasonOf({}, { ...paper(), quoting: [{ joins: ['b5'] }] }), /b5/u)
  const cloze = paper(); cloze.materialization.groups[0].family = 'cloze'
  match(reasonOf({}, cloze), /只收阅读题/u)
  const twoPages = paper(); twoPages.materialization.groups[0].blocks[3].source.page = 4
  match(reasonOf({}, twoPages), /同一页/u)
  const corrected = paper(); corrected.review.targets.push({ jsonPointer: '/groups/0/blocks/2/content/0/text', before: 'x', corrections: [1] })
  match(reasonOf({}, corrected), /改过错字/u)
  const misprint = paper(); misprint.report.entries[0].category = 'source_spelling_error'
  match(reasonOf({}, misprint), /原卷印错/u)
  const older = paper(); older.confirmation.schemaVersion = 'nck1-ocr-source-confirmation-v2'
  equal(planTextTables(older, [finding()]).refused.length, 0)
  const edited = paper(); edited.materialization.groups[0].blocks[1].content[0].text = 'Package Prices Inclusions'
  match(reasonOf({}, edited), /整行对不上/u)
})

test('a line-end hyphen and folded Chinese run on without a space, as a joined paragraph does', () => {
  const lines = [['l0', 'Name Note'], ['l1', 'Tim well-'], ['l2', 'known 中文'], ['l3', '说明']]
  const place = [{ x: 0.1, width: 0.6 }, { x: 0.1, width: 0.6 }, { x: 0.5, width: 0.2 }, { x: 0.5, width: 0.1 }]
  const region = index => ({ y: 0.1 + index * 0.05, height: 0.04, ...place[index] })
  const sources = { ...paper(), report: null, summaries: null }
  sources.confirmation.documents[0].pages[0].orderedItems = lines.map(([itemId, text]) => ({ itemId, text, observationIds: [`o-${itemId}`] }))
  sources.evidence.documents[0].pages[0].observations = lines.map(([itemId, text], index) => ({ observationId: `o-${itemId}`, text, region: region(index) }))
  sources.materialization.groups[0].blocks = [{ ...paragraph('t', 1), content: [{ kind: 'text', text: lines.map(line => line[1]).join(' ') }] }]
  const run = note => planTextTables(sources, [finding({ blockIds: ['t'], merges: [], rows: [{ header: true, cells: ['Name', 'Note'] }, { cells: ['Tim', note] }] })])
  const { next, refused } = run('well-known 中文说明')
  deepStrictEqual(refused, [])
  equal(next.materialization.groups[0].blocks[0].rows[1].cells[1].content[0].text, 'well-known 中文说明')
  match(run('well- known 中文说明').refused[0].reason, /need their join/u)
})

// Lines as the recognizer gives them, a box for every word: [text, x] pairs.
function wordPaper(rowsOfWords) {
  const sources = { ...paper(), report: null, summaries: null }
  const lines = rowsOfWords.map(({ y, words }, index) => ({ itemId: `w${index}`, text: words.map(([text]) => text).join(' '),
    entries: words.map(([text, x, seen = text, dy = 0], at) => ({ observationId: `w${index}-${at}`, text: seen, region: { x, y: y + dy, width: 0.02 + text.length * 0.005, height: 0.02 } })) }))
  sources.confirmation.documents[0].pages[0].orderedItems = lines.map(({ itemId, text, entries }) => ({ itemId, text, observationIds: entries.map(entry => entry.observationId) }))
  sources.evidence.documents[0].pages[0].observations = lines.flatMap(line => line.entries)
  sources.materialization.groups[0].blocks = [{ ...paragraph('t', 1), content: [{ kind: 'text', text: lines.map(line => line.text).join(' ') }] }]
  return sources
}
const tableOf = (sources, rows, merges = []) => {
  const { next, refused } = planTextTables(sources, [finding({ blockIds: ['t'], merges, rows: rows.map((cells, index) => ({ ...(index ? {} : { header: true }), cells })) })])
  return next ? next.materialization.groups[0].blocks[0].rows.map(row => row.cells.map(cell => cell.content.map(node => node.text).join(''))) : refused[0].reason
}

test('a folded word is held to the column its own box stands in', () => {
  // 滨州 2026-03: one line runs over a fold; a misread box (「Premium」 seen as 「PR」) says nothing.
  const plan = () => wordPaper([{ y: 0.1, words: [['Plan', 0.1], ['Access', 0.3], ['Price', 0.8]] },
    { y: 0.15, words: [['Premium', 0.1, 'PR'], ['Smart', 0.3], ['app', 0.4], ['and', 0.5], ['energy', 0.6], ['Yes', 0.8]] }, { y: 0.18, words: [['payments', 0.3]] }])
  const head = ['Plan', 'Access', 'Price']
  deepStrictEqual(tableOf(plan(), [head, ['Premium', 'Smart app and energy payments', 'Yes']])[1], ['Premium', 'Smart app and energy payments', 'Yes'])
  match(tableOf(plan(), [head, ['Premium payments', 'Smart app and energy', 'Yes']]), /left to right/u)
  match(tableOf(plan(), [head, ['Premium', 'Smart app and energy', 'Yes payments']]), /left to right/u)
  // 杭州 2026-05: 「Closed On｜Mondays」. The other rows show how far the first column reaches.
  const strip = () => wordPaper([{ y: 0.1, words: [['Category', 0.2], ['Details', 0.4]] }, { y: 0.15, words: [['Closed', 0.19], ['On', 0.25], ['Mondays', 0.4]] }, { y: 0.2, words: [['Recommended', 0.15], ['Visit', 0.28], ['2-3', 0.4], ['hours', 0.45]] }])
  const rest = [['Category', 'Details'], ['Recommended Visit', '2-3 hours']]
  match(tableOf(strip(), [rest[0], ['Closed', 'On Mondays'], rest[1]]), /its own strip/u)
  deepStrictEqual(tableOf(strip(), [rest[0], ['Closed On', 'Mondays'], rest[1]])[1], ['Closed On', 'Mondays'])
  // One line holds the first and the last column, the middle one stands in a line of its own.
  const gap = wordPaper([{ y: 0.1, words: [['Plan', 0.1], ['Access', 0.4], ['Price', 0.8]] }, { y: 0.15, words: [['Basic', 0.1], ['with', 0.17], ['tea', 0.24], ['£5', 0.8]] }, { y: 0.16, words: [['Yes', 0.4]] }])
  deepStrictEqual(tableOf(gap, [head, ['Basic with tea', 'Yes', '£5']])[1], ['Basic with tea', 'Yes', '£5'])
})

test('a word in two printed lines takes a box in its own column, and there must be one for each', () => {
  // The folded first column is read before the cell beside it, so which 「On」 is which is not known.
  const page = () => wordPaper([{ y: 0.1, words: [['Opening', 0.1], ['Hours', 0.16], ['Day', 0.5]] },
    { y: 0.15, words: [['Closed', 0.1], ['On', 0.5, 'On'], ['Mondays', 0.55], ['Rest', 0.1, 'Rest', 0.03], ['On', 0.15, 'On', 0.03]] }])
  const head = ['Opening Hours', 'Day']
  match(tableOf(page(), [head, ['Closed', 'On Mondays Rest On']]), /its own strip|left to right/u)
  const folded = () => wordPaper([{ y: 0.1, words: [['Kind', 0.1], ['Cause', 0.5]] },
    { y: 0.15, words: [['Rest', 0.1], ['On', 0.5, 'On'], ['Read', 0.55], ['On', 0.1, 'On', 0.03]] }])
  deepStrictEqual(tableOf(folded(), [['Kind', 'Cause'], ['Rest On', 'Read On']]), [['Kind', 'Cause'], ['Rest On', 'Read On']])
})

test('a merged label whose word is also in a row beside it is still found', () => {
  const sources = wordPaper([{ y: 0.1, words: [['Kind', 0.1], ['Hall', 0.4]] }, { y: 0.15, words: [['Digital', 0.4], ['River', 0.5]] }, { y: 0.175, words: [['Digital', 0.1]] }, { y: 0.2, words: [['Ship', 0.4]] }])
  deepStrictEqual(tableOf(sources, [['Kind', 'Hall'], ['Digital', 'Digital River'], ['Ship']], [{ row: 1, column: 0, rowSpan: 2, columnSpan: 1 }]),
    [['Kind', 'Hall'], ['Digital', 'Digital River'], ['Ship']])
})

test('numbers side by side in a table are not a quotation in 「第 12 题」, and a folded range keeps its dash tight', () => {
  const sources = wordPaper([{ y: 0.1, words: [['Day', 0.1], ['Time', 0.4]] }, { y: 0.15, words: [['1', 0.1], ['2–', 0.4]] }, { y: 0.17, words: [['3', 0.4], ['hours', 0.45]] }])
  sources.documents = { 'analysis-x.json': { id: 'question:p:12', note: '第 12 题' } }
  deepStrictEqual(tableOf(sources, [['Day', 'Time'], ['1', '2–3 hours']])[1], ['1', '2–3 hours'])
})

// 镇海 2026-05: the rules between the cells were written down as 「|」, and a folded cell was read before the one beside it.
const ruled = () => {
  const lines = [['l0', 'Problem | Likely Cause'], ['l1', 'Wrong artistic style | Weak style cue — now']]
  const boxes = [[['Problem', 0.1, 0.1], ['Likely', 0.4, 0.1], ['Cause', 0.5, 0.1]],
    [['Wrong', 0.1, 0.15], ['Weak', 0.4, 0.15], ['style', 0.5, 0.15], ['cue', 0.6, 0.15], ['now', 0.7, 0.15], ['artistic', 0.1, 0.18], ['style', 0.2, 0.18]]]
  const sources = { ...paper(), report: null, summaries: null }
  sources.evidence.documents[0].pages[0].observations = boxes.flatMap((line, l) => line.map(([text, x, y], i) => ({ observationId: `o-${l}-${i}`, text, region: { x, y, width: 0.08, height: 0.02 } })))
  sources.confirmation.documents[0].pages[0].orderedItems = lines.map(([itemId, text], l) => ({ itemId, text, observationIds: boxes[l].map((_, i) => `o-${l}-${i}`) }))
  sources.materialization.groups[0].blocks = lines.map(([id, text], index) => ({ ...paragraph(id, index), content: [{ kind: 'text', text }] }))
  sources.review.targets = lines.map(([, before], index) => ({ jsonPointer: `/groups/0/blocks/${index}/content/0/text`, before, decision: 'unchanged', note: '', corrections: [] }))
  const rows = [{ header: true, cells: ['Problem', 'Likely Cause'] }, { cells: ['Wrong artistic style', 'Weak style cue — now'] }]
  return { sources, run: (change = {}) => planTextTables(sources, [finding({ blockIds: ['l0', 'l1'], merges: [], rows, ...change })]) }
}

test('a printed rule written down as | is declared, stands between two cells, and is not in the table', () => {
  const { next, refused } = ruled().run()
  deepStrictEqual(refused, [])
  const [table] = next.materialization.groups[0].blocks
  equal(JSON.stringify(table).includes('|'), false)
  const declaration = next.materialization.sourceCoverage.visuals.at(-1).ocrTextTable
  deepStrictEqual(declaration.rules, [{ itemId: 'l0', at: 8 }, { itemId: 'l1', at: 21 }])
  const { sources } = ruled()
  const build = change => { const d = structuredClone(declaration); change(d); return buildOcrTextLineTable({ declaration: d, ...sources, source: table.source, blockId: table.blockId }) }
  equal(build(() => {}).rows.length, 2)
  throws(() => build(d => { d.rules.pop() }), /survive exactly once/u)
  throws(() => build(d => { d.rules.push(d.rules[0]) }), /twice/u)
  throws(() => build(d => { d.rules[0].at = 0 }), /stands alone/u)
  throws(() => build(d => { d.rules = [] }), /must list/u)
  throws(() => build(d => { d.rows[1].cells[0][0].end = 22; d.rows[1].cells[0].length = 1 }), /cell parts|word of a cell|cut a word/u)
  // One cell on both sides: then the sign is a word of that cell.
  match(ruled().run({ rows: [{ header: true, cells: ['Problem'] }, { cells: ['Wrong artistic style Weak style cue — now'] }] }).refused[0].reason, /between two cells/u)
})

test('a correction made in a line goes on in its cell, and one over two cells stops the repair', () => {
  const at = 'Wrong artistic style | '.length
  const correct = (start, before, after) => { const kit = ruled(); Object.assign(kit.sources.review.targets[1], { decision: 'correct', note: 'n', corrections: [{ start, before, after }] }); return kit.run() }
  const { next, refused } = correct(at + 11, 'cue — now', 'cue – now')
  deepStrictEqual(refused, [])
  const [target, ...others] = next.review.targets.filter(entry => entry.corrections.length)
  equal(others.length, 0)
  deepStrictEqual([target.jsonPointer, target.before, target.decision, target.corrections], ['/groups/0/blocks/0/rows/1/cells/1/content/0/text', 'Weak style cue — now', 'correct', [{ start: 11, before: 'cue — now', after: 'cue – now' }]])
  equal(target.before.slice(target.corrections[0].start).startsWith('cue — now'), true)
  match(correct(15, 'style | Weak', 'style Weak').refused[0].reason, /改过错字/u)
})

test('a quotation over two cells is caught in the words before a correction and after it', () => {
  // 「Weak」 begins its cell, so the corrected word stands right at the edge.
  const quoted = note => { const kit = ruled(); kit.sources.documents = { 'analysis-x.json': { note } }
    Object.assign(kit.sources.review.targets[1], { decision: 'correct', note: 'n', corrections: [{ start: 'Wrong artistic style | '.length, before: 'Weak', after: 'Faint' }] })
    return kit.run() }
  for (const note of ['artistic style Faint style cue', 'artistic style Weak style cue', '看“style Faint”这里']) match(quoted(note).refused[0]?.reason ?? '收了', /跨了两格/u, note)
  for (const note of ['Faint style cue — now', 'Wrong artistic style']) deepStrictEqual(quoted(note).refused, [], note)
})

test('the server proves the table on both confirmation versions, its text and its place', async () => {
  const f = await makeSyntheticNck1OcrFixture()
  const encode = value => Buffer.from(JSON.stringify(value))
  for (const version of ['v2', 'v3']) {
    const evidence = structuredClone(f.evidence), confirmation = structuredClone(f.confirmation)
    confirmation.schemaVersion = `nck1-ocr-source-confirmation-${version}`
    // Two printed rows after the one paragraph of passage A, and a paragraph below them.
    const observed = evidence.documents[0].pages[0].observations, page = confirmation.documents[0].pages[0]
    const after = page.orderedItems.findIndex(item => item.text.startsWith('A passage keeps'))
    const { region } = observed.find(entry => page.orderedItems[after].observationIds.includes(entry.observationId))
    const lines = ['Kind Price', 'Tea Two', 'The end of it.'].map((text, index) => ({ text, observationId: `question-source-1:observation-${900 + index}`, region: { ...region, y: region.y + 0.01 * (index + 1) } }))
    observed.push(...lines.map(line => ({ ...observed[0], ...line })))
    page.orderedItems.splice(after + 1, 0, ...lines.map(({ text, observationId }, index) => ({ itemId: `question-source-1:page-1:item-${900 + index}`, text, observationIds: [observationId] })))
    confirmation.evidenceDigest = evidence.evidenceDigest = nck1OcrEvidenceDigest(evidence)
    const produced = produceNck1OcrMaterialization({ paperId: f.paperId, documents: f.sourceDocuments, evidence, confirmation })
    equal(produced.disposition, 'ready_for_verification', JSON.stringify(produced.issues))
    const { materialization } = produced
    const blockIds = materialization.groups.flatMap(group => group.blocks).filter(block => ['Kind Price', 'Tea Two'].includes(block.content?.[0].text)).map(block => block.blockId)
    const { next, refused } = planTextTables({ materialization, confirmation, evidence, review: { targets: [] }, documents: {} },
      [finding({ blockIds, merges: [], rows: [{ header: true, cells: ['Kind', 'Price'] }, { cells: ['Tea', 'Two'] }] })])
    deepStrictEqual(refused, [])
    const messages = (change = () => {}) => {
      const raw = structuredClone(next.materialization)
      const { blocks } = raw.groups.find(group => group.blocks.some(block => block.kind === 'table'))
      change(blocks, blocks.findIndex(block => block.kind === 'table'), raw)
      return deriveNck1MaterializationBundle({ kind: 'nck1-source-materialization', materializationBytes: encode(raw), documents: f.sourceDocuments.map(({ documentId, bytes }) => ({ documentId, bytes })),
        media: produced.mediaFiles || [], ocrSourceBytes: { evidenceBytes: encode(evidence), confirmationBytes: encode(confirmation) } }).issues.map(issue => issue.message).join('\n')
    }
    equal(messages(), '', version)
    match(messages((blocks, at) => { blocks[at].rows[1].cells[0].content[0].text = 'Invented' }), /exactly the declared source text/u, version)
    match(messages((blocks, at, raw) => { raw.sourceCoverage.visuals.find(visual => visual.ocrTextTable).ocrTextTable.rows[1].cells[0][0].end = 2 }), /cut a word/u, version)
    match(messages((blocks, at) => { blocks.push(blocks.splice(at, 1)[0]) }), /keep its place|neighboring source anchors/u, version)
  }
})
