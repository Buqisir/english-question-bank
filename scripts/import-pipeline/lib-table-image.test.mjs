import { deepStrictEqual, equal, match } from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { digestJson, sha256 } from '../../shared/paper-canonical/stable.mjs'
import { planTableImages } from './lib-table-image.mjs'
import { classifyFindings, tablesFromImages } from './repair-from-walk.mjs'

const mediaOf = regionId => `media:p:ocr-${digestJson(['q', 3, regionId]).slice(7, 23)}`
const source = y => ({ kind: 'page_region', documentId: 'q', page: 3, region: { x: 0.1, y, width: 0.8, height: 0.1 } })

// Two pictures on one page; the text inside them was never proofread (济南 2026-05: 「The main 10:00 am … building」).
function paper() {
  const items = [['before', 'Essential Details'], ['a-1', 'Site Hours'], ['a-2', 'The main 10:00 am'], ['a-3', 'building z'], ['mid', 'Prices'], ['b-1', 'Adult Child'], ['b-2', 'Half Day €10 €5']]
  const picture = (id, y) => ({ kind: 'figure', blockId: `block-${id}`, mediaId: mediaOf(id), source: source(y) })
  const text = (blockId, value) => ({ kind: 'paragraph', blockId, content: [{ kind: 'text', text: value }], source: source(0.9) })
  const visual = id => ({ visualId: `visual-${id}`, page: 3, disposition: 'content_media', targetId: mediaOf(id) })
  return {
    materialization: { paperId: 'p', groups: [{ family: 'reading', blocks: [text('t1', 'Essential Details'), picture('a', 0.2), text('t2', 'Prices'), picture('b', 0.5)] }],
      media: [{ mediaId: mediaOf('a') }, { mediaId: mediaOf('b') }], sourceCoverage: { visuals: [visual('a'), visual('b')] }, listening: { transcript: [] } },
    confirmation: { schemaVersion: 'nck1-ocr-source-confirmation-v3', confirmed: true, documents: [{ documentId: 'q', pages: [{ page: 3,
      orderedItems: items.map(([itemId, value]) => ({ itemId, text: value, observationIds: [`o-${itemId}`] })), furnitureObservationIds: [],
      visualClassifications: [{ regionId: 'a', classification: 'content_media', itemIds: ['a-1', 'a-2', 'a-3'], afterItemId: 'before' },
        { regionId: 'b', classification: 'content_media', itemIds: ['b-1', 'b-2'], afterItemId: 'mid' }] }] }] },
    evidence: { documents: [{ documentId: 'q', pages: [{ page: 3, regions: [['a', 0.15], ['b', 0.5]].map(([regionId, y]) => ({ regionId, region: source(y).region })), observations: items.map(([itemId, value]) => ({ observationId: `o-${itemId}`,
      text: itemId === 'a-3' ? 'building z Fri.' : value })) }] }] },
    review: { targets: [{ jsonPointer: '/groups/0/blocks/0/content/0/text', before: 'Essential Details', decision: 'corrected', note: 'n', corrections: [1] }] },
    documents: {},
  }
}
const finding = (region, detail) => ({ key: region, ruleId: 'V1.table-image', route: 'repair', detail: { mediaId: mediaOf(region), reason: '照原页录成表格', ...detail } })
const site = finding('a', { rows: [{ header: true, cells: [[{ text: 'Site', marks: ['bold'] }], 'Hours'] }, { cells: ['The main building', 'Fri. 10:00 am'] }], dropped: ['z'] })
const framed = finding('b', { paragraphs: ['Adult Child', 'Half Day €10 €5'] })
const price = finding('b', { rows: [{ cells: ['', 'Adult', 'Child'] }, { cells: ['Half Day', '€10', '€5'] }] })
const cells = block => block.rows.map(row => row.cells.map(cell => cell.content.map(item => item.text).join('')))

test('tables cropped as pictures become tables, and nothing else moves (BUB-616)', () => {
  const sources = paper()
  const { next, tables, refused } = planTableImages(sources, [site, price])
  deepStrictEqual([refused, tables.length], [[], 2])
  const { blocks } = next.materialization.groups[0]
  deepStrictEqual(blocks.map(block => [block.kind, block.blockId]), [['paragraph', 't1'], ['table', 'block-a'], ['paragraph', 't2'], ['table', 'block-b']])
  deepStrictEqual(cells(blocks[1]), [['Site', 'Hours'], ['The main building', 'Fri. 10:00 am']])
  deepStrictEqual(cells(blocks[3]), [['', 'Adult', 'Child'], ['Half Day', '€10', '€5']])
  deepStrictEqual(blocks[1].rows[0].cells[0].content, [{ kind: 'text', text: 'Site', marks: ['bold'] }])
  deepStrictEqual(next.materialization.media, [])
  // The picture was trimmed at the top (0.2); the table covers the sealed region again.
  deepStrictEqual([blocks[1].source.region.y, next.materialization.sourceCoverage.visuals[0].region.y], [0.15, 0.15])
  // Both declarations name the final confirmation, whichever was planned first.
  const digest = digestJson(next.confirmation)
  deepStrictEqual(next.materialization.sourceCoverage.visuals.map(visual => [visual.disposition, visual.targetId, visual.ocrReclassification.confirmationDigest]),
    [['semantic_table', 'block-a', digest], ['semantic_table', 'block-b', digest]])
  match(next.materialization.sourceCoverage.visuals[0].ocrReclassification.basis, /第 3 页.*不属于表格的字：z；确认稿漏了、按 OCR 补回的字：Fri \.；各格的先后/u)
  const [page] = next.confirmation.documents[0].pages
  deepStrictEqual(page.orderedItems.map(item => [item.itemId, item.observationIds.length]), [['before', 1], ['a-1', 3], ['mid', 1], ['b-1', 2]])
  // Reviewed targets keep their decision; cells join as new ones.
  equal(next.review.targets[0].decision, 'corrected')
  equal(next.review.targets.filter(target => target.jsonPointer.startsWith('/groups/0/blocks/1/')).length, 4)
  deepStrictEqual(sources, paper(), 'the sealed input stays as it was')
})

test('an anchor on a merged line, and a table placed earlier, follow the new confirmation', () => {
  const sources = paper()
  sources.confirmation.documents[0].pages[0].orderedItems.splice(4, 1)
  sources.confirmation.documents[0].pages[0].visualClassifications[1].afterItemId = 'a-3'
  sources.materialization.sourceCoverage.visuals[1].ocrReclassification = { confirmationDigest: 'old' }
  const { next } = planTableImages(sources, [site])
  equal(next.confirmation.documents[0].pages[0].visualClassifications[1].afterItemId, 'a-1')
  equal(next.materialization.sourceCoverage.visuals[1].ocrReclassification.confirmationDigest, digestJson(next.confirmation))
})

test('words that differ from the confirmed text are named, or the table is refused', () => {
  const reasonOf = (change, sources = paper()) => {
    const { next, refused } = planTableImages(sources, [finding('b', { rows: price.detail.rows, ...change })])
    equal(next, null)
    return refused[0].reason
  }
  match(reasonOf({ rows: [{ cells: ['', 'Adult', 'Child'] }, { cells: ['Half Day', '€10', '€7'] }] }), /detail\.added：7/u)
  match(reasonOf({ rows: [{ cells: ['Adult', 'Child'] }, { cells: ['Half Day €10', '€'] }] }), /detail\.dropped：5/u)
  // Naming a word that is not missing is no proof either.
  match(reasonOf({ added: ['7'] }), /detail\.added/u)
  match(reasonOf({ rows: [{ cells: ['Adult', 'Child'] }, { cells: ['Half Day', '€10', '€5'] }] }), /表格拼不起来/u)
  match(reasonOf({ rows: [{ cells: ['Adult', '  '] }] }), /每一格/u)
  match(reasonOf({ reason: 'table' }), /中文理由/u)
  match(reasonOf({ mediaId: 'media:p:ocr-0' }), /对不上/u)
  match(reasonOf({}, { ...paper(), documents: { 'analysis-reading.json': { figureId: 'block-b' } } }), /讲评引用/u)
  const writing = paper()
  writing.materialization.groups[0].family = 'application-writing'
  match(reasonOf({}, writing), /阅读题/u)
  // One refused table does not stop the other.
  const { tables, refused } = planTableImages(paper(), [finding('a', { rows: price.detail.rows }), price])
  deepStrictEqual([tables.map(table => table.key), refused.map(entry => entry.key)], [['b'], ['a']])
})

test('signs count as words do, and what only OCR read is named too', () => {
  const run = (confirmed, observed, cell, detail = {}) => {
    const sources = paper()
    sources.confirmation.documents[0].pages[0].orderedItems[6].text = confirmed
    sources.evidence.documents[0].pages[0].observations[6].text = observed
    const { tables, refused } = planTableImages(sources, [finding('b', { rows: [{ cells: ['Adult', 'Child'] }, { cells: [cell, ''] }], ...detail })])
    return refused[0]?.reason ?? tables[0].declaration.basis
  }
  match(run('Half Day', 'Half Day Closed', 'Half Day'), /detail\.misread：Closed/u)
  match(run('Half Day', 'Half Day Closed', 'Half Day', { misread: ['Closed'] }), /OCR 误读的字：Closed/u)
  match(run('Half Day', 'Half Day Closed', 'Half Day Closed'), /按 OCR 补回的字：Closed/u)
  for (const [printed, written] of [['1.5', '1-5'], ['-5 °C', '5 °C'], ['★★★', '★'], ['café', 'cafe'], ['α', 'β']]) match(run(printed, printed, written), /对着原页核过/u)
  match(run('the “best” – 5', 'the "best" - 5', "the “best” — 5"), /^原卷第 3 页：照原页录成表格$/u)
})

test('framed text becomes body paragraphs, and what points below it moves down', () => {
  const sources = paper()
  const { blocks } = sources.materialization.groups[0]
  blocks.push({ ...blocks[2], blockId: 't3', content: [{ kind: 'text', text: 'Last' }] })
  sources.review.targets.push({ jsonPointer: '/groups/0/blocks/4/content/0/text', before: 'Last', decision: 'corrected', note: 'n', corrections: [2] })
  sources.report = { entries: [2, 4].map(index => ({ materializationTarget: { jsonPointer: `/groups/0/blocks/${index}/content/0/text` } })) }
  sources.evidence.documents[0].pages[0].observations.forEach((entry, index) => { entry.region = { x: 0.2, y: index / 10, width: 0.5, height: 0.05 } })
  const { next, refused } = planTableImages(sources, [framed, site])
  deepStrictEqual(refused, [])
  const after = next.materialization.groups[0].blocks
  deepStrictEqual(after.map(block => block.blockId), ['t1', 'block-a', 't2', 'block-b:line-1', 'block-b:line-2', 't3'])
  deepStrictEqual([after[4].content[0].text, after[4].source.region.y], ['Half Day €10 €5', 0.6])
  const visual = next.materialization.sourceCoverage.visuals[1]
  deepStrictEqual([visual.visualId, visual.disposition, visual.targetId], ['visual:p:ocr-b', 'furniture', null])
  deepStrictEqual(next.confirmation.documents[0].pages[0].visualClassifications[1], { regionId: 'b', classification: 'furniture' })
  equal(next.materialization.sourceCoverage.visuals[0].ocrReclassification.confirmationDigest, digestJson(next.confirmation))
  equal(next.review.targets.find(target => target.jsonPointer === '/groups/0/blocks/5/content/0/text').corrections[0], 2)
  deepStrictEqual(next.report.entries.map(entry => entry.materializationTarget.jsonPointer), [2, 5].map(index => `/groups/0/blocks/${index}/content/0/text`))
  // The passage has gists: each new paragraph brings one, in place.
  sources.materialization.groups[0].groupId = 'g'
  sources.summaries = { groups: [{ groupId: 'g', paragraphs: ['t1', 't2', 't3'].map(paragraphId => ({ paragraphId, summary: '大意' })) }] }
  match(planTableImages(sources, [framed]).refused[0].reason, /detail\.summaries/u)
  const withGists = planTableImages(sources, [finding('b', { ...framed.detail, summaries: ['大人和小孩', '半天票价'] }), site])
  deepStrictEqual(withGists.next.summaries.groups[0].paragraphs.map(entry => entry.paragraphId), ['t1', 't2', 'block-b:line-1', 'block-b:line-2', 't3'])
  sources.evidence.documents[0].pages[0].observations[6].text = 'Half Day €10 €5 Closed'
  match(planTableImages(sources, [framed]).refused[0].reason, /misread：Closed/u)
  match(planTableImages(paper(), [finding('b', { paragraphs: ['Adult Child'] })]).refused[0].reason, /每一行不同/u)
})

test('the repair removes the picture file and rebinds the overlays', () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'table-image-'))
  try {
    const at = file => path.join(directory, file)
    const sources = paper()
    const [materializationFile, confirmationFile] = ['materialization/nck1-source-materialization-v1.json', 'materialization/nck1-ocr-source-confirmation-v1.json']
    mkdirSync(at('materialization/media'), { recursive: true })
    for (const [file, value] of [[materializationFile, sources.materialization], [confirmationFile, sources.confirmation],
      ['materialization/nck1-ocr-source-evidence-v1.json', sources.evidence], ['spelling-review-v1.json', sources.review]]) writeFileSync(at(file), JSON.stringify(value))
    const files = ['a', 'b'].map(region => `materialization/media/${mediaOf(region).replaceAll(':', '__')}.png`)
    for (const file of files) writeFileSync(at(file), 'png')
    const plan = classifyFindings({ findings: [site] })
    const fixed = [], skipped = []
    const [entry] = tablesFromImages({ bundle: directory, plan, documents: {}, fixed, skipped })
    deepStrictEqual([fixed, skipped, entry.removed, entry.targets], [['a'], [], [files[0]], ['/groups/0/blocks/1']])
    deepStrictEqual(files.map(file => existsSync(at(file))), [false, true])
    equal(JSON.parse(readFileSync(at('spelling-review-v1.json'), 'utf8')).materializationSha256, sha256(readFileSync(at(materializationFile))))
  } finally { rmSync(directory, { recursive: true, force: true }) }
})
