// V1 (BUB-616): a printed table that was cropped as a picture becomes a real table. The finding
// carries the cells as read from the original page; the server-side reclassification
// (ocrVisualTableReclassification.mjs) then holds the table to the confirmed text of that region.
// Text inside pictures was never proofread, so the region's confirmed items are first rewritten as
// one item in cell order. Every word OCR or the proofreading holds must survive, and every word that
// neither holds must be named in the finding: nothing changes without being on record in `basis`.
import { digestJson } from '../../shared/paper-canonical/stable.mjs'
import { buildOcrVisualTable } from '../../server/paper-import/ocrVisualTableReclassification.mjs'
import { enumerateSpellingTargets } from '../../server/paper-import/spellingReview.mjs'

export const TABLE_IMAGE_RULE = 'V1.table-image'

const tokens = text => text.normalize('NFKC').match(/[A-Za-z0-9]+|\p{Script=Han}|\p{Sc}|[%✓√×]/gu) ?? []
// What `left` holds more often than `right`.
function surplus(left, right) {
  const counts = new Map()
  for (const token of right) counts.set(token, (counts.get(token) ?? 0) + 1)
  return left.filter(token => {
    const rest = counts.get(token) ?? 0
    if (rest) counts.set(token, rest - 1)
    return !rest
  })
}
const sameList = (left, right) => JSON.stringify([...left].sort()) === JSON.stringify([...right].sort())
// '' is a cell printed blank.
const cellRuns = cell => (cell === '' ? [] : typeof cell === 'string' ? [{ text: cell }] : cell)
const validCell = cell => cell === '' || (Array.isArray(cellRuns(cell)) && cellRuns(cell).length > 0
  && cellRuns(cell).every(run => typeof run?.text === 'string' && run.text.trim() !== ''))
const cellText = cell => cellRuns(cell).map(run => run.text).join('')

// Rewrites one region of `next` and returns what is needed to place the table, or { reason }.
function rewriteRegion(next, { evidence, documents, summaries }, finding) {
  const { mediaId, reason, rows, merges = [], columnWidths, added = [], dropped = [] } = finding.detail ?? {}
  if (typeof reason !== 'string' || !/\p{Script=Han}/u.test(reason)) return { reason: '改动要写中文理由' }
  if (!Array.isArray(rows) || !rows.length || rows.some(row => !row?.cells?.length || !row.cells.every(validCell))) return { reason: '没给出表格每一格的文字' }
  const places = next.materialization.groups.flatMap((group, groupIndex) => group.blocks
    .map((block, blockIndex) => ({ group, groupIndex, block, blockIndex }))).filter(({ block }) => block.kind === 'figure' && block.mediaId === mediaId)
  const visual = next.materialization.sourceCoverage.visuals.find(entry => entry.targetId === mediaId)
  if (places.length !== 1 || visual?.disposition !== 'content_media') return { reason: '这张图在正文里对不上唯一一处' }
  const [{ group, groupIndex, block, blockIndex }] = places
  if (group.family !== 'reading') return { reason: '服务端只收阅读题里的图改表格' }
  const { documentId, page: pageNumber } = block.source
  const page = next.confirmation.documents.find(entry => entry.documentId === documentId)?.pages.find(entry => entry.page === pageNumber)
  const region = page?.visualClassifications.find(entry => mediaId.endsWith(`:ocr-${digestJson([documentId, pageNumber, entry.regionId]).slice(7, 23)}`))
  if (region?.classification !== 'content_media' || !region.itemIds.length) return { reason: '封存的确认稿里这张图没有文字，证明不了表格内容' }
  const quoted = JSON.stringify([documents, summaries])
  if ([mediaId, block.blockId].some(id => quoted.includes(JSON.stringify(id)))) return { reason: '讲评引用了这张图，交人工' }

  const items = region.itemIds.map(id => page.orderedItems.find(item => item.itemId === id))
  const sealed = evidence.documents.find(entry => entry.documentId === documentId).pages.find(entry => entry.page === pageNumber)
  const observed = new Map(sealed.observations.map(entry => [entry.observationId, entry.text]))
  const written = tokens(rows.flatMap(row => row.cells.map(cellText)).join('\n'))
  const confirmed = tokens(items.map(item => item.text).join('\n'))
  const read = tokens(items.flatMap(item => item.observationIds.map(id => observed.get(id))).join('\n'))
  const unread = surplus(surplus(written, confirmed), surplus(read, confirmed))
  const lost = surplus(confirmed, written)
  if (!sameList(unread, added)) return { reason: `确认稿和 OCR 里都没有这些字，对着原页核过再写进 detail.added：${unread.join(' ')}` }
  if (!sameList(lost, dropped)) return { reason: `表格里少了确认稿的这些字，对着原页核过再写进 detail.dropped：${lost.join(' ')}` }

  const [kept, ...rest] = items
  let text = ''
  const placed = rows.map(row => ({ header: row.header === true, cells: row.cells.map(cell => {
    if (text && cell !== '') text += '\n'
    return cellRuns(cell).map(run => {
      const start = text.length
      text += run.text
      return { itemId: kept.itemId, start, end: text.length, ...(run.marks ? { marks: run.marks } : {}) }
    })
  }) }))
  kept.text = text
  kept.observationIds = items.flatMap(item => item.observationIds)
  const gone = new Set(rest.map(item => item.itemId))
  page.orderedItems = page.orderedItems.filter(item => !gone.has(item.itemId))
  region.itemIds = [kept.itemId]
  for (const other of page.visualClassifications) if (gone.has(other.afterItemId)) other.afterItemId = kept.itemId
  // The whole sealed region: a picture may have been trimmed at the top, a table never is.
  const source = { ...block.source, region: structuredClone(sealed.regions.find(entry => entry.regionId === region.regionId).region) }
  return { place: { groupIndex, blockIndex, blockId: block.blockId, source, mediaId, visualId: visual.visualId, declaration: { regionId: region.regionId, rows: placed, merges,
    basis: [`原卷第 ${pageNumber} 页：${reason}`, added.length && `照原页补的字：${added.join(' ')}`,
      dropped.length && `不属于表格的字：${dropped.join(' ')}`].filter(Boolean).join('；'),
    ...(columnWidths ? { columnWidths } : {}) } } }
}

/**
 * Plans every V1 finding of a paper together, since each table names the final confirmation.
 * detail: { mediaId, reason, rows: [{ header, cells: [text | [{ text, marks }]] }], merges?, columnWidths?,
 * added?, dropped? }. Returns the new documents (null when nothing changed), the tables placed and the
 * findings refused with a reason.
 */
export function planTableImages({ materialization, confirmation, review, ...context }, findings) {
  let next = structuredClone({ materialization, confirmation, review })
  const tables = []
  const refused = []
  for (const finding of findings) {
    const trial = structuredClone(next)
    const planned = rewriteRegion(trial, context, finding)
    let { reason } = planned
    if (planned.place) {
      // Wrong merges or marks show here, before the other tables of the paper are touched.
      try { buildTable(planned.place, trial.confirmation) } catch (error) { reason = `表格拼不起来：${error.message}` }
    }
    if (reason) { refused.push({ key: finding.key, reason }); continue }
    next = trial
    tables.push({ key: finding.key, ...planned.place })
  }
  if (!tables.length) return { next: null, tables, refused }
  const confirmationDigest = digestJson(next.confirmation)
  for (const visual of next.materialization.sourceCoverage.visuals) {
    if (visual.ocrReclassification) visual.ocrReclassification.confirmationDigest = confirmationDigest
  }
  for (const table of tables) {
    const { block, declaration } = buildTable(table, next.confirmation)
    next.materialization.groups[table.groupIndex].blocks[table.blockIndex] = block
    Object.assign(next.materialization.sourceCoverage.visuals.find(entry => entry.visualId === table.visualId),
      { disposition: 'semantic_table', targetId: block.blockId, region: structuredClone(block.source.region), ocrReclassification: declaration })
    next.materialization.media = next.materialization.media.filter(entry => entry.mediaId !== table.mediaId)
  }
  // Cells are new review targets; every other target keeps its decision.
  const reviewed = new Map(next.review.targets.map(target => [target.jsonPointer, target]))
  next.review.targets = enumerateSpellingTargets(next.materialization).map(target => {
    const known = reviewed.get(target.jsonPointer)
    return known?.before === target.before ? known : { ...target, decision: 'unchanged', note: '', corrections: [] }
  })
  return { next, tables, refused }
}

function buildTable({ blockId, source, declaration }, confirmation) {
  const sealed = { ...declaration, confirmationDigest: digestJson(confirmation) }
  return { declaration: sealed, block: buildOcrVisualTable({ declaration: sealed, confirmation, source, blockId }) }
}
