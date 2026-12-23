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
    materialization: { groups: [{ family: 'reading', blocks: [text('t1', 'Essential Details'), picture('a', 0.2), text('t2', 'Prices'), picture('b', 0.5)] }],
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
  match(next.materialization.sourceCoverage.visuals[0].ocrReclassification.basis, /第 3 页.*不属于表格的字：z/u)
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
