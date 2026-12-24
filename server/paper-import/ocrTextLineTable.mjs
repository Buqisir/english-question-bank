// BUB-616: a printed table whose lines were confirmed as running text. The sealed evidence and
// confirmation stay as they are; the declaration says which confirmed lines the table is made of and
// which cell every part of them belongs to. Everything else is worked out here from the sealed text.
import { digestJson, exactKeys } from '../../shared/paper-canonical/stable.mjs'
import { validTableColumnWidths, validTableMarks } from '../../shared/paper-canonical/richContent.mjs'
import { semanticTableGrid } from './nck1OcrContentVisuals.mjs'
import { NCK1_OCR_CONFIRMATION_SCHEMA_VERSION_V3, unionRegion } from './nck1OcrSourceEvidence.mjs'
import { isTightBreak } from './paragraphJoinReview.mjs'

const flatten = blocks => blocks.flatMap(block => (block.kind === 'framed_columns' ? block.columns.flatMap(column => flatten(column.blocks)) : [block]))
const same = (a, b) => digestJson(a) === digestJson(b)
const fail = message => { throw new Error(`OCR text-line table: ${message}`) }
const close = (a, b) => ['x', 'y', 'width', 'height'].every(key => Math.abs(a[key] - b[key]) < 0.00001)
const inside = (outer, inner) => {
  const x = inner.x + inner.width / 2, y = inner.y + inner.height / 2
  return x >= outer.x && x <= outer.x + outer.width && y >= outer.y && y <= outer.y + outer.height
}
// Two parts of one cell: a folded line takes a space, a printed break a line break. A line that ended in
// a hyphen, or Chinese text, runs on without either: the same rule as a joined paragraph.
const JOINS = { space: ' ', newline: '\n', none: '' }
const runsOn = (before, after) => isTightBreak(before, after) || (/\d[-–]$/u.test(before) && /^\d/u.test(after)) || (/[\p{Script=Han}（(]$/u.test(before) && /^[\p{Script=Han}）)]/u.test(after))

/** A cell may begin or end at a space or a line end; Chinese text at any character. */
export const cutsWord = (text, at) => at > 0 && at < text.length && !/\s/u.test(text.slice(at - 1, at + 1))
  && !/\p{Script=Han}/u.test(text.slice(at - 1, at + 1))

// Which characters of a line each recognized box holds. A box whose text is not in the line as often as
// it was recognized (a misread one) says nothing about the place of a word.
function boxedWords(text, boxes) {
  const byText = Map.groupBy(boxes, entry => entry.text.trim())
  return [...byText].flatMap(([word, entries]) => {
    const found = []
    for (let at = word ? text.indexOf(word) : -1; at >= 0; at = text.indexOf(word, at + word.length)) {
      if (![at, at + word.length].some(edge => cutsWord(text, edge))) found.push(at)
    }
    if (found.length !== entries.length) return []
    const tall = Math.max(...entries.map(entry => entry.region.height))
    const read = entries.toSorted((a, b) => (Math.abs(a.region.y - b.region.y) > tall / 2 ? a.region.y - b.region.y : a.region.x - b.region.x))
    return found.map((start, index) => ({ start, end: start + word.length, region: read[index].region }))
  })
}

// Where a part of a line stands on the page: by its own words when they were recognized, or else by its
// share of the characters.
function placeOf({ words, box, length, start, end }) {
  const own = words.filter(word => word.start >= start && word.end <= end)
  if (own.length) return { ...unionRegion(own), exact: true }
  return { ...box, x: box.x + box.width * start / length, width: box.width * (end - start) / length, exact: false }
}
const middle = (box, from, size) => box[from] + box[size] / 2
const leftOf = (a, b) => (a.exact && b.exact ? a.x + a.width <= b.x + 0.005
  : a.x < b.x && middle(a, 'x', 'width') < middle(b, 'x', 'width'))

// Every two cells, merged ones too: columns run left to right, rows top to bottom, and one line
// belongs to one row, or to a merged cell which spans that row.
function checkPlaces(places) {
  for (const [index, a] of places.entries()) for (const b of places.slice(index + 1)) {
    if (a.cell === b.cell) continue
    const rowsMeet = a.row < b.row + b.rowSpan && b.row < a.row + a.rowSpan
    const oneLine = a.itemId === b.itemId
    const [left, right] = a.column < b.column ? [a, b] : [b, a]
    // A column is one strip down the whole table: a word of the first column may not reach under the second
    // in another row either (杭州 2026-05: 「Closed On」, not 「On Mondays」).
    if (left.column + left.columnSpan <= right.column && left.place.exact && right.place.exact && !leftOf(left.place, right.place)) fail('cells of one row run from left to right, each column in its own strip')
    if (!rowsMeet) {
      const [upper, lower] = a.row < b.row ? [a, b] : [b, a]
      if (oneLine || middle(upper.place, 'y', 'height') >= middle(lower.place, 'y', 'height')) fail('rows must follow the source order')
      continue
    }
    if (oneLine ? left.end > right.start : !leftOf(left.place, right.place)) fail('cells of one row run from left to right')
  }
}

export function textLineTableTarget(paperId, itemIds) {
  const suffix = digestJson(itemIds).slice(7, 23)
  return { blockSuffix: `text-table-${suffix}`, visualId: `visual:${paperId}:text-table-${suffix}` }
}

export function buildOcrTextLineTable({ declaration, confirmation, evidence, source, blockId }) {
  if (!exactKeys(declaration, ['confirmationDigest', 'basis', 'itemIds', 'rows', 'merges', ...(Object.hasOwn(declaration, 'columnWidths') ? ['columnWidths'] : [])])
    || declaration.confirmationDigest !== digestJson(confirmation) || !confirmation.confirmed
    || confirmation.schemaVersion !== NCK1_OCR_CONFIRMATION_SCHEMA_VERSION_V3
    || typeof declaration.basis !== 'string' || !declaration.basis.trim()) fail('requires the exact sealed confirmation and original-page basis')
  const page = confirmation.documents.find(d => d.documentId === source.documentId)?.pages.find(p => p.page === source.page)
  const observations = evidence.documents.find(d => d.documentId === source.documentId)?.pages.find(p => p.page === source.page)?.observations
  if (!page || !observations) fail('requires a confirmed source page')
  const { itemIds } = declaration
  const start = Array.isArray(itemIds) && itemIds.length ? page.orderedItems.findIndex(item => item.itemId === itemIds[0]) : -1
  const items = start < 0 ? [] : page.orderedItems.slice(start, start + itemIds.length)
  if (items.length < 2 || !same(items.map(item => item.itemId), itemIds)) fail('lines must be consecutive on one page')
  if ((page.visualClassifications ?? []).some(visual => (visual.itemIds ?? []).some(id => itemIds.includes(id))
    || (visual.rows ?? []).some(row => row.cells.flat().some(id => itemIds.includes(id))))) fail('lines already belong to a confirmed visual')
  const owned = new Set(items.flatMap(item => item.observationIds))
  const boxes = observations.filter(entry => owned.has(entry.observationId))
  if (boxes.length !== owned.size) fail('every line needs its recognized boxes')
  if (items.some(item => item.sourceEmphasis?.length)) fail('lines with source emphasis are not supported')
  const region = unionRegion(boxes)
  if (!same(region, source.region)) fail('source must be the exact area of the declared lines')
  // A watermark or rule the confirmation already set aside as furniture is accounted for.
  const furniture = new Set(page.furnitureObservationIds)
  if (observations.some(entry => !owned.has(entry.observationId) && !furniture.has(entry.observationId) && inside(region, entry.region))) fail('text inside the table area is left out')

  const grid = semanticTableGrid({ rows: declaration.rows, merges: declaration.merges })
  if (!validTableColumnWidths({ ...declaration, columnCount: grid.columnCount })) fail('columnWidths must contain one positive finite share per column')
  const order = new Map(items.map((item, index) => [item.itemId, { item, index }]))
  const used = new Map(items.map(item => [item.itemId, new Set()]))
  const itemRow = new Map()
  const linePlaces = new Map(items.map(item => {
    const own = boxes.filter(entry => item.observationIds.includes(entry.observationId))
    return [item.itemId, { box: unionRegion(own), words: boxedWords(item.text, own), length: item.text.length }]
  }))
  const places = []
  let floor = -1
  const rows = declaration.rows.map((row, r) => {
    let last = floor
    const cells = row.cells.map((fragments, c) => {
      const geometry = grid.geometry[r][c]
      let previous = null
      const nodes = fragments.map((fragment, index) => {
        const found = order.get(fragment?.itemId)
        if (!found || !exactKeys(fragment, ['itemId', 'start', 'end', ...(index ? ['join'] : []), ...(Object.hasOwn(fragment, 'marks') ? ['marks'] : [])])
          || (Object.hasOwn(fragment, 'marks') && (!validTableMarks(fragment.marks) || fragment.marks.some(mark => !['bold', 'italic'].includes(mark))))
          || ![fragment.start, fragment.end].every(Number.isInteger)
          || fragment.start < 0 || fragment.end <= fragment.start || fragment.end > found.item.text.length) fail('cell parts must address exact ranges of the declared lines')
        const text = found.item.text.slice(fragment.start, fragment.end)
        if (text !== text.trim()) fail('cell parts must not begin or end in a space')
        if ([fragment.start, fragment.end].some(at => cutsWord(found.item.text, at))) fail('cell parts must not cut a word')
        const claimed = used.get(fragment.itemId)
        for (let i = fragment.start; i < fragment.end; i++) {
          if (claimed.has(i)) fail('cell parts overlap')
          claimed.add(i)
        }
        if (previous && (found.index < previous.index || (found.index === previous.index && fragment.start < previous.end))) fail('a cell must keep the source order')
        if (geometry.rowSpan === 1) {
          if (found.index <= floor || (itemRow.has(fragment.itemId) && itemRow.get(fragment.itemId) !== r)) fail('rows must follow the source order')
          itemRow.set(fragment.itemId, r)
          last = Math.max(last, found.index)
        }
        if (index && (!Object.hasOwn(JOINS, fragment.join) || (fragment.join !== 'newline' && (fragment.join === 'none') !== runsOn(previous.text, text)))) fail('cell parts need their join')
        places.push({ cell: `${r}:${c}`, row: r, column: geometry.columnStart, rowSpan: geometry.rowSpan, columnSpan: geometry.columnSpan, itemId: fragment.itemId, start: fragment.start, end: fragment.end,
          place: placeOf({ ...linePlaces.get(fragment.itemId), ...fragment }) })
        previous = { index: found.index, end: fragment.end, text }
        return { kind: 'text', text: `${index ? JOINS[fragment.join] : ''}${text}`, ...(fragment.marks ? { marks: [...fragment.marks] } : {}) }
      })
      return { cellId: `${blockId}:cell-${r + 1}-${c + 1}`, ...geometry, role: row.header ? 'header' : 'data',
        content: nodes.some(node => node.marks) ? nodes : [{ kind: 'text', text: nodes.map(node => node.text).join('') }] }
    })
    floor = last
    return { rowId: `${blockId}:row-${r + 1}`, cells }
  })
  checkPlaces(places)
  for (const { item } of order.values()) for (let i = 0; i < item.text.length; i++) {
    if (!/\s/u.test(item.text[i]) && !used.get(item.itemId).has(i)) fail('every confirmed non-whitespace character must survive exactly once')
  }
  return { kind: 'table', blockId, columnCount: grid.columnCount,
    ...(declaration.columnWidths ? { columnWidths: [...declaration.columnWidths] } : {}), rows, source: structuredClone(source) }
}

// The paragraphs the parser made of those lines give way to the table, on the expected side only.
// The ordinary placement, cell and visual inventory comparisons still run on the result.
export function projectOcrTextLineTables(raw, expected, confirmation, evidence) {
  for (const visual of raw.sourceCoverage.visuals.filter(entry => Object.hasOwn(entry, 'ocrTextTable'))) {
    const declaration = visual.ocrTextTable
    const source = { kind: 'page_region', documentId: raw.sourceCoverage.documentId, page: visual.page, region: visual.region }
    const names = textLineTableTarget(raw.paperId, declaration.itemIds)
    const claimed = raw.groups.flatMap(group => group.blocks.map(block => ({ group, block }))).filter(({ block }) => block.blockId === visual.targetId)
    const [{ group, block } = {}] = claimed
    if (claimed.length !== 1 || group.family !== 'reading' || block.kind !== 'table' || visual.visualId !== names.visualId
      || block.blockId !== `block:${raw.paperId}:${group.slotId}:${names.blockSuffix}`
      || expected.sourceCoverage.visuals.some(entry => entry.visualId === visual.visualId)) fail('requires one top-level Reading table under its own identity')
    const table = buildOcrTextLineTable({ declaration, confirmation, evidence, source, blockId: block.blockId })
    if (!same(block, table)) fail('table must retain exactly the declared source text and merge geometry')
    const owner = expected.groups.find(entry => entry.groupId === group.groupId && entry.slotId === group.slotId)
    const lines = blocks => blocks.map((entry, index) => ({ entry, index })).filter(({ entry }) => entry.source?.documentId === source.documentId
      && entry.source.page === source.page && inside(source.region, entry.source.region))
    const run = owner ? lines(owner.blocks) : []
    const text = value => value.replace(/\s+/gu, '')
    const items = confirmation.documents.find(d => d.documentId === source.documentId).pages.find(p => p.page === source.page).orderedItems
      .filter(item => declaration.itemIds.includes(item.itemId))
    if (!run.length || run.some(({ entry, index }, at) => entry.kind !== 'paragraph' || index !== run[0].index + at)
      || text(run.map(({ entry }) => entry.content.map(node => node.text ?? '').join('')).join('')) !== text(items.map(item => item.text).join(''))
      || !close(unionRegion(run.map(({ entry }) => ({ region: entry.source.region }))), source.region)) fail('lines must be whole consecutive paragraphs of one Reading passage')
    // The lines are in the table now, so no block anywhere may still show them.
    const replaced = new Set(run.map(({ entry }) => entry.blockId))
    if (raw.groups.some(entry => flatten(entry.blocks).some(other => other.blockId !== block.blockId && (replaced.has(other.blockId) || lines([other]).length)))) fail('a line of the table is still shown as a paragraph')
    owner.blocks = owner.blocks.toSpliced(run[0].index, run.length, table)
    expected.sourceCoverage.visuals = [...expected.sourceCoverage.visuals, structuredClone(visual)]
  }
}
