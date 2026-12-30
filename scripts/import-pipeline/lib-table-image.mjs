// V1 (BUB-616): a printed table that was cropped as a picture becomes a real table. The finding
// carries the cells as read from the original page; the server-side reclassification
// (ocrVisualTableReclassification.mjs) then holds the table to the confirmed text of that region.
// Text inside pictures was never proofread, so the region's confirmed items are first rewritten as
// one item in cell order. Every word or sign the proofreading or OCR holds must survive or be named in
// the finding, and so must every one that neither holds: nothing changes without being on record in `basis`.
// Framed text that runs on as plain paragraphs (detail.paragraphs) keeps its confirmed lines instead:
// the frame is furniture, the lines become body paragraphs.
import { digestJson } from '../../shared/paper-canonical/stable.mjs'
import { buildOcrVisualTable } from '../../server/paper-import/ocrVisualTableReclassification.mjs'
import { unionRegion } from '../../server/paper-import/nck1OcrSourceEvidence.mjs'
import { chineseLinesOf, enumerateSpellingTargets } from '../../server/paper-import/spellingReview.mjs'

export const TABLE_IMAGE_RULE = 'V1.table-image'

// Words, numbers with their decimal point, single Han characters, and every other visible sign.
// Only the shape of quotes and dashes, which OCR and typesetting vary, is set aside.
const tokens = text => text.normalize('NFKC').replace(/[“”„″]/gu, '"').replace(/[‘’`′]/gu, "'").replace(/[‐-―−]/gu, '-')
  .match(/\p{Script=Han}|\p{N}+(?:[.,:]\p{N}+)*|(?:(?!\p{Script=Han})[\p{L}\p{M}])+|[^\s\p{L}\p{M}\p{N}]/gu) ?? []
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

const misreadReason = list => ({ reason: `OCR 读到、确认稿和改后都没有的字，对着原页核过再写进 detail.misread：${list.join(' ')}` })

// Rewrites one region of `next` and returns what is needed to place the table, or { reason }.
function rewriteRegion(next, { evidence, documents }, finding) {
  const { mediaId, reason, rows, paragraphs, merges = [], columnWidths, summaries: gists, added = [], dropped = [], misread = [] } = finding.detail ?? {}
  if (typeof reason !== 'string' || !/\p{Script=Han}/u.test(reason)) return { reason: '改动要写中文理由' }
  if (!paragraphs && (!Array.isArray(rows) || !rows.length || rows.some(row => !row?.cells?.length || !row.cells.every(validCell)))) return { reason: '没给出表格每一格的文字' }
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
  const quoted = JSON.stringify([documents, next.summaries])
  if ([mediaId, block.blockId].some(id => quoted.includes(JSON.stringify(id)))) return { reason: '讲评引用了这张图，交人工' }

  const items = region.itemIds.map(id => page.orderedItems.find(item => item.itemId === id))
  const sealed = evidence.documents.find(entry => entry.documentId === documentId).pages.find(entry => entry.page === pageNumber)
  const observed = new Map(sealed.observations.map(entry => [entry.observationId, entry.text]))
  const confirmed = tokens(items.map(item => item.text).join('\n'))
  const read = tokens(items.flatMap(item => item.observationIds.map(id => observed.get(id))).join('\n'))
  if (paragraphs) {
    if (rows || JSON.stringify(paragraphs) !== JSON.stringify(items.map(item => item.text))) return { reason: '写明的段落和确认稿的每一行不同' }
    const unplaced = surplus(read, confirmed)
    if (!sameList(unplaced, misread)) return misreadReason(unplaced)
    if (items.some(item => item.sourceEmphasis?.length)) return { reason: '图里的行带强调标记，交人工' }
    // A published passage has a Chinese gist for every paragraph; the new ones come with theirs.
    const listed = next.summaries?.groups.find(entry => entry.groupId === group.groupId)?.paragraphs
    if (listed) {
      if (!Array.isArray(gists) || gists.length !== items.length || gists.some(gist => typeof gist !== 'string' || !/\p{Script=Han}/u.test(gist))) return { reason: '这一篇有逐段大意，要在 detail.summaries 里给每一段写一句中文大意' }
      const above = group.blocks.slice(0, blockIndex).map(entry => entry.blockId)
      listed.splice(listed.filter(entry => above.some(id => entry.paragraphId === id || entry.paragraphId.startsWith(`${id}:line-`))).length, 0,
        ...gists.map((summary, index) => ({ paragraphId: `${block.blockId}:line-${index + 1}`, summary })))
    }
    page.visualClassifications[page.visualClassifications.indexOf(region)] = { regionId: region.regionId, classification: 'furniture' }
    const blocks = items.map((item, index) => ({ kind: 'paragraph', blockId: `${block.blockId}:line-${index + 1}`, role: 'body',
      content: [{ kind: 'text', text: item.text }],
      source: { ...block.source, region: unionRegion(item.observationIds.map(id => sealed.observations.find(entry => entry.observationId === id))) } }))
    return { place: { groupIndex, blockId: block.blockId, blockIndex, mediaId, visualId: visual.visualId, blocks,
      basis: [`原卷第 ${pageNumber} 页：${reason}`, misread.length && `OCR 误读的字：${misread.join(' ')}`].filter(Boolean).join('；'),
      furniture: { visualId: `visual:${next.materialization.paperId}:ocr-${region.regionId}`, disposition: 'furniture', targetId: null,
        region: structuredClone(sealed.regions.find(entry => entry.regionId === region.regionId).region) } } }
  }
  const written = tokens(rows.flatMap(row => row.cells.map(cellText)).join('\n'))
  const unread = surplus(surplus(written, confirmed), surplus(read, confirmed))
  const lost = surplus(confirmed, written)
  // OCR read it, the proofreading left it out: either the table has it back, or it is a misreading.
  const onlyRead = surplus(read, confirmed)
  const unplaced = surplus(onlyRead, surplus(written, confirmed))
  const regained = surplus(onlyRead, unplaced)
  const inOrder = JSON.stringify(surplus(written, [...unread, ...regained])) === JSON.stringify(surplus(confirmed, lost))
  if (!sameList(unread, added)) return { reason: `确认稿和 OCR 里都没有这些字，对着原页核过再写进 detail.added：${unread.join(' ')}` }
  if (!sameList(lost, dropped)) return { reason: `表格里少了确认稿的这些字，对着原页核过再写进 detail.dropped：${lost.join(' ')}` }
  if (!sameList(unplaced, misread)) return misreadReason(unplaced)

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
      dropped.length && `不属于表格的字：${dropped.join(' ')}`, misread.length && `OCR 误读的字：${misread.join(' ')}`,
      regained.length && `确认稿漏了、按 OCR 补回的字：${regained.join(' ')}`, !inOrder && '各格的先后照原页排过，和确认稿不同'].filter(Boolean).join('；'),
    ...(columnWidths ? { columnWidths } : {}) } } }
}

/**
 * Plans every V1 finding of a paper together, since each table names the final confirmation.
 * detail: { mediaId, reason, rows: [{ header, cells: [text | [{ text, marks }]] }], merges?, columnWidths?,
 * added?, dropped?, misread? }, or { mediaId, reason, paragraphs: [the confirmed lines], summaries?, misread? }. Returns the new documents (null when nothing changed), the tables placed and the
 * findings refused with a reason.
 */
export function planTableImages({ materialization, confirmation, review, report = null, summaries = null, ...context }, findings) {
  let next = structuredClone({ materialization, confirmation, review, report, summaries })
  const tables = []
  const refused = []
  for (const finding of findings) {
    const trial = structuredClone(next)
    const planned = rewriteRegion(trial, context, finding)
    let { reason } = planned
    if (planned.place?.declaration) {
      // Wrong merges or marks show here, before the other tables of the paper are touched.
      try { buildTable(planned.place, trial.confirmation) } catch (error) { reason = `表格拼不起来：${error.message}` }
    }
    if (reason) { refused.push({ key: finding.key, reason }); continue }
    next = trial
    tables.push({ key: finding.key, ...planned.place })
  }
  if (!tables.length) return { next: null, tables, refused }
  bindTables(next.materialization, next.confirmation)
  for (const table of tables) {
    next.materialization.media = next.materialization.media.filter(entry => entry.mediaId !== table.mediaId)
    if (table.blocks) continue
    const { block, declaration } = buildTable(table, next.confirmation)
    next.materialization.groups[table.groupIndex].blocks[table.blockIndex] = block
    Object.assign(next.materialization.sourceCoverage.visuals.find(entry => entry.visualId === table.visualId),
      { disposition: 'semantic_table', targetId: block.blockId, region: structuredClone(block.source.region), ocrReclassification: declaration })
  }
  // Where each stands once the paragraphs above it in the group are in.
  for (const table of tables) {
    table.finalIndex = table.blockIndex + tables.filter(other => other.blocks && other.groupIndex === table.groupIndex && other.blockIndex < table.blockIndex)
      .reduce((sum, other) => sum + other.blocks.length - 1, 0)
  }
  // Paragraphs last, from the end of the paper: what follows them in the group moves down.
  for (const lines of tables.filter(table => table.blocks).sort((a, b) => b.blockIndex - a.blockIndex)) {
    next.materialization.groups[lines.groupIndex].blocks.splice(lines.blockIndex, 1, ...lines.blocks)
    Object.assign(next.materialization.sourceCoverage.visuals.find(entry => entry.visualId === lines.visualId), lines.furniture)
    const moved = pointer => pointer.replace(BLOCK_POINTER, (whole, group, index) => (Number(group) === lines.groupIndex && Number(index) > lines.blockIndex
      ? `/groups/${group}/blocks/${Number(index) + lines.blocks.length - 1}` : whole))
    for (const target of next.review.targets) target.jsonPointer = moved(target.jsonPointer)
    for (const { materializationTarget } of next.report?.entries ?? []) {
      if (materializationTarget?.jsonPointer) materializationTarget.jsonPointer = moved(materializationTarget.jsonPointer)
    }
  }
  // Cells are new review targets; every other target keeps its decision.
  const reviewed = new Map(next.review.targets.map(target => [target.jsonPointer, target]))
  next.review.targets = enumerateSpellingTargets(next.materialization, { named: chineseLinesOf(next.review) }).map(target => {
    const known = reviewed.get(target.jsonPointer)
    return known?.before === target.before ? known : { ...target, decision: 'unchanged', note: '', corrections: [] }
  })
  return { next, tables, refused }
}

export const BLOCK_POINTER = /^\/groups\/(\d+)\/blocks\/(\d+)/u

/** Every table made from a picture names the confirmation it was read from; a later rewrite renews that. */
export function bindTables(materialization, confirmation) {
  for (const visual of materialization.sourceCoverage?.visuals ?? []) {
    for (const key of ['ocrReclassification', 'ocrTextTable']) if (visual[key]) visual[key].confirmationDigest = digestJson(confirmation)
  }
}

function buildTable({ blockId, source, declaration }, confirmation) {
  const sealed = { ...declaration, confirmationDigest: digestJson(confirmation) }
  return { declaration: sealed, block: buildOcrVisualTable({ declaration: sealed, confirmation, source, blockId }) }
}
