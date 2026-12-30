// V3 (BUB-616): a printed table whose rows were confirmed as running text becomes a real table. The
// sealed evidence, confirmation and Agent receipt stay byte for byte: the table names the confirmed
// lines it is made of, and the server (ocrTextLineTable.mjs) works it out from them again. Not one
// character is added or dropped here, but for a printed rule written down as 「|」 between two cells; a wrong
// word is another repair, in another run.
import { digestJson } from '../../shared/paper-canonical/stable.mjs'
import { buildOcrTextLineTable, cutsWord, textLineTableTarget } from '../../server/paper-import/ocrTextLineTable.mjs'
import { semanticTableGrid } from '../../server/paper-import/nck1OcrContentVisuals.mjs'
import { unionRegion } from '../../server/paper-import/nck1OcrSourceEvidence.mjs'
import { chineseLinesOf, enumerateSpellingTargets } from '../../server/paper-import/spellingReview.mjs'
import { BLOCK_POINTER } from './lib-table-image.mjs'

export const TEXT_TABLE_RULE = 'V3.table-text'

const compact = text => text.replace(/\s+/gu, '')
const runsOf = cell => (cell === '' ? [] : typeof cell === 'string' ? [{ text: cell }] : cell)
const stringsOf = value => (typeof value === 'string' ? [value] : value && typeof value === 'object' ? Object.values(value).flatMap(stringsOf) : [])
// Where a cell may go on in another line: after a word, after a line-end hyphen, between Chinese characters.
const foldsAt = text => [...text].reduce(({ ends, at }, char) => {
  const next = at + char.length
  if (/\S/u.test(char) && (next === text.length || !cutsWord(text, next) || /[-–—]/u.test(char))) ends.push(next)
  return { ends, at: next }
}, { ends: [], at: 0 }).ends
const escaped = text => text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')

// The words on both sides of every cell edge, in source order. A quotation that holds such a pair ran
// over two cells. A short pair of plain words takes one more word, since 「to the」 is everywhere.
function cellEdges(placed, items) {
  const words = items.flatMap(item => placed.flatMap((row, r) => row.cells.flatMap((parts, c) => parts.filter(part => part.itemId === item.itemId)
    .flatMap(part => [...item.text.slice(part.start, part.end).matchAll(/\S+/gu)].map(match => ({ text: match[0], at: part.start + match.index, cell: `${r}:${c}` })))))
    .sort((a, b) => a.at - b.at))
  return words.flatMap((word, i) => {
    if (!i || words[i - 1].cell === word.cell) return []
    const pair = [words[i - 1].text, word.text]
    if (pair.join('').length >= 8 || /[^\p{L}]/u.test(pair.join(''))) return [pair]
    return [...(i > 1 ? [[words[i - 2].text, ...pair]] : []), ...(words[i + 1] ? [[...pair, words[i + 1].text]] : [])]
  }).map(edge => new RegExp(`(?<![\\p{L}\\p{N}])${edge.map(escaped).reduce((text, word) => `${text}${/[\p{L}\p{N}]$/u.test(text) && /^[\p{L}\p{N}]/u.test(word) ? '\\s+' : '\\s*'}${word}`)}(?![\\p{L}\\p{N}])`, 'u'))
}

// Finds the cells of one row in the confirmed lines: each cell takes the next free text, and a cell
// folded in print goes on in a later line. Returns the declared parts, or a reason.
// `held` names cells to look for after all the others.
function placeRows(rows, items, held = new Set()) {
  const taken = items.map(item => Array(item.text.length).fill(false))
  const free = (at, from, to) => !taken[at].slice(from, to).some(Boolean)
  const find = (text, from, folded) => {
    for (let at = from.item; at < items.length; at += 1) {
      for (let start = items[at].text.indexOf(text, at === from.item ? from.at : 0); start >= 0; start = items[at].text.indexOf(text, start + 1)) {
        const end = start + text.length
        if (![start, end].some(edge => cutsWord(items[at].text, edge)) && (!folded || end === items[at].text.length) && free(at, start, end)) return { item: at, start, end }
      }
    }
    return null
  }
  const cells = rows.flatMap((row, r) => row.cells.map((cell, c) => ({ cell, r, c })))
  const placed = rows.map(row => ({ header: row.header === true, cells: [] }))
  for (const { cell, r, c } of [...cells.filter(entry => !held.has(`${entry.r}:${entry.c}`)), ...cells.filter(entry => held.has(`${entry.r}:${entry.c}`))]) {
    const parts = []
    let from = { item: 0, at: 0 }
    let join = null
    for (const run of runsOf(cell)) for (const [index, line] of run.text.split('\n').entries()) {
      if (index) join = 'newline'
      let rest = line.trim()
      while (rest) {
        // The longest beginning that one line holds. One that stops inside a word has to end its line.
        const hit = foldsAt(rest).reverse().map(end => find(rest.slice(0, end), from, end < rest.length && /\S/u.test(rest[end]))).find(Boolean)
        if (!hit) return { reason: `确认稿里找不到这一格的字：${rest.slice(0, 40)}` }
        taken[hit.item].fill(true, hit.start, hit.end)
        parts.push({ itemId: items[hit.item].itemId, start: hit.start, end: hit.end,
          ...(parts.length ? { join: join ?? 'space' } : {}), ...(run.marks ? { marks: run.marks } : {}) })
        const after = rest.slice(hit.end - hit.start)
        rest = after.trim()
        from = { item: hit.item, at: hit.end }
        join = /^\S/u.test(after) ? 'none' : null
      }
    }
    placed[r].cells[c] = parts
  }
  return { placed }
}

// The cells of `rows` which a merge begins at.
function mergedCells(rows, merges) {
  let geometry
  try { geometry = semanticTableGrid({ rows: rows.map(row => ({ header: row.header === true, cells: row.cells.map(() => ['']) })), merges }).geometry } catch { return new Set() }
  return new Set(geometry.flatMap((row, r) => row.flatMap((cell, c) => (cell.rowSpan > 1 ? [`${r}:${c}`] : []))))
}

// A correction made in one of the lines goes with its words, when one cell holds them all. Returns the
// review targets for those cells, or null when one of the corrections has no such cell.
function followCorrections(targets, lines, placed, table, base) {
  const byCell = new Map()
  for (const { before, corrections, ...review } of targets) {
    const line = lines.filter(item => item.text === before)
    for (const correction of line.length === 1 ? corrections : [null]) {
      const at = correction?.start, to = at + correction?.before.length
      const home = correction && placed.flatMap((row, r) => row.cells.map((parts, c) => ({ parts, r, c, index: parts.findIndex(part => part.itemId === line[0].itemId && part.start <= at && to <= part.end) })))
        .find(entry => entry.index >= 0)
      if (!home) return null
      const { content } = table.rows[home.r].cells[home.c]
      const node = content.length === home.parts.length ? home.index : 0
      // Cell text is its parts with one joining character or none between them.
      const lead = content.length === home.parts.length ? content[node].text.length - (home.parts[node].end - home.parts[node].start)
        : home.parts.slice(0, home.index + 1).reduce((sum, part, i) => sum + (i && part.join !== 'none' ? 1 : 0) + (i < home.index ? part.end - part.start : 0), 0)
      const jsonPointer = `${base}/rows/${home.r}/cells/${home.c}/content/${node}/text`
      const known = byCell.get(jsonPointer)
      if (known && known.decision !== review.decision) return null
      byCell.set(jsonPointer, { jsonPointer, before: content[node].text, decision: review.decision, note: [known?.note, review.note].filter(Boolean).join(' '),
        corrections: [...(known?.corrections ?? []), { ...correction, start: lead + at - home.parts[home.index].start }].toSorted((a, b) => a.start - b.start) })
    }
  }
  return [...byCell.values()]
}

// The lines and cell parts as the reader sees them, with the corrections in place: a lecture may quote either.
// Every correction stands inside one part, which followCorrections has made sure of.
function asCorrected(targets, lines, placed) {
  const byItem = new Map(lines.map(item => [item.itemId, targets.filter(target => target.before === item.text).flatMap(target => target.corrections).toSorted((a, b) => a.start - b.start)]))
  const moved = (itemId, at) => byItem.get(itemId).filter(entry => entry.start + entry.before.length <= at).reduce((to, entry) => to + entry.after.length - entry.before.length, at)
  return {
    lines: lines.map(item => ({ ...item, text: byItem.get(item.itemId).toReversed().reduce((text, entry) => text.slice(0, entry.start) + entry.after + text.slice(entry.start + entry.before.length), item.text) })),
    placed: placed.map(row => ({ ...row, cells: row.cells.map(parts => parts.map(part => ({ ...part, start: moved(part.itemId, part.start), end: moved(part.itemId, part.end) }))) })),
  }
}

// detail: { blockIds: [the paragraphs, in order], reason, rows: [{ header, cells: [text | [{ text, marks }]] }], merges?, columnWidths? }
function rewrite(next, { evidence, confirmation, documents, quoting = [] }, finding) {
  const { blockIds, reason, rows, merges = [], columnWidths } = finding.detail ?? {}
  if (typeof reason !== 'string' || !/\p{Script=Han}/u.test(reason)) return { reason: '改动要写中文理由' }
  if (!Array.isArray(rows) || rows.length < 2 || rows.some(row => !Array.isArray(row?.cells) || row.cells.some(cell => typeof cell !== 'string' && !Array.isArray(cell)))) return { reason: '没给出表格每一格的文字' }
  const { materialization } = next
  const groupIndex = materialization.groups.findIndex(group => group.blocks.some(block => block.blockId === blockIds?.[0]))
  const group = materialization.groups[groupIndex]
  const blockIndex = group?.blocks.findIndex(block => block.blockId === blockIds[0]) ?? -1
  const blocks = blockIndex < 0 ? [] : group.blocks.slice(blockIndex, blockIndex + blockIds.length)
  if (!blocks.length || JSON.stringify(blocks.map(block => block.blockId)) !== JSON.stringify(blockIds)) return { reason: '这几段在正文里不是连着的' }
  if (group.family !== 'reading') return { reason: '只收阅读题里的表格，别的题型先问走查指导' }
  if (blocks.some(block => block.kind !== 'paragraph')) return { reason: '这几段里有不是正文段落的内容' }
  const { documentId, page: pageNumber } = blocks[0].source
  if (blocks.some(block => block.source.documentId !== documentId || block.source.page !== pageNumber)) return { reason: '这几段不在原卷同一页' }
  if (documentId !== materialization.sourceCoverage.documentId) return { reason: '这几段不在试题卷上' }
  const naming = JSON.stringify([documents, quoting])
  const named = blockIds.filter(id => naming.includes(JSON.stringify(id)))
  if (named.length) return { reason: `讲评或别的记录指着这几段，跟不到单元格，交人工：${named.join('、')}` }
  const items = confirmation.documents.find(entry => entry.documentId === documentId).pages.find(entry => entry.page === pageNumber).orderedItems
  const wanted = compact(blocks.flatMap(block => block.content.map(node => node.text ?? '')).join(''))
  const observations = new Map(evidence.documents.find(entry => entry.documentId === documentId).pages.find(entry => entry.page === pageNumber).observations.map(entry => [entry.observationId, entry]))
  // A paragraph that was corrected after the confirmation no longer equals its lines: refused.
  const starts = items.flatMap((_, start) => {
    let text = ''
    for (let end = start; end < items.length && text.length < wanted.length; end += 1) {
      text += compact(items[end].text)
      if (text === wanted) return [[start, end + 1]]
    }
    return []
  })
  if (starts.length !== 1) return { reason: '这几段和确认稿的整行对不上唯一一处' }
  const lines = items.slice(...starts[0])
  if (lines.some(item => item.sourceEmphasis?.length)) return { reason: '这几行带强调标记，交人工' }
  const itemIds = lines.map(item => item.itemId)
  const names = textLineTableTarget(materialization.paperId, itemIds)
  const blockId = `block:${materialization.paperId}:${group.slotId}:${names.blockSuffix}`
  const source = { ...structuredClone(blocks[0].source), region: unionRegion(lines.flatMap(item => item.observationIds.map(id => observations.get(id)))) }
  // A merged label may stand in a line of its own that was read after the rows beside it, and its word may
  // be in one of them too: when the first try fails, the merged cells look last.
  const attempt = held => {
    const { placed, reason: unplaced } = placeRows(rows, lines, held)
    if (unplaced) return { reason: unplaced }
    // What no cell took and what is a printed rule is declared as one; the server checks where it stands.
    const taken = placed.flatMap(row => row.cells.flat())
    const rules = lines.flatMap(item => [...item.text.matchAll(/(?<=\s)\|(?=\s)/gu)].map(match => ({ itemId: item.itemId, at: match.index }))
      .filter(({ at }) => !taken.some(part => part.itemId === item.itemId && part.start <= at && at < part.end)))
    const declaration = { confirmationDigest: digestJson(confirmation), basis: `原卷第 ${pageNumber} 页：${reason}`, itemIds, rows: placed, merges,
      ...(columnWidths ? { columnWidths } : {}), ...(rules.length ? { rules } : {}) }
    try { return { placed, declaration, table: buildOcrTextLineTable({ declaration, confirmation, evidence, source, blockId }) } } catch (error) { return { reason: `表格拼不起来：${error.message}` } }
  }
  const first = attempt()
  const second = first.reason && merges.length ? attempt(mergedCells(rows, merges)) : first
  const { placed, declaration, table, reason: failed } = second.reason ? first : second
  if (failed) return { reason: failed }
  // A lecture quotes by text: a quotation which ran over two cells would no longer be found.
  // It quotes the words as they were confirmed, or as they read once corrected.
  const own = pointer => { const [, g, b] = BLOCK_POINTER.exec(pointer ?? '') ?? []; return Number(g) === groupIndex && Number(b) >= blockIndex && Number(b) < blockIndex + blocks.length }
  const corrected = next.review.targets.filter(target => own(target.jsonPointer) && target.corrections?.length)
  const followed = followCorrections(corrected, lines, placed, table, `/groups/${groupIndex}/blocks/${blockIndex}`)
  if (!followed) return { reason: '这几段改过错字，更正跟不到单元格，交人工' }
  const views = [{ lines, placed }, ...(corrected.length ? [asCorrected(corrected, lines, placed)] : [])].map(view => {
    const texts = new Map(view.lines.map(item => [item.itemId, item.text]))
    return { edges: cellEdges(view.placed, view.lines), whole: compact(view.lines.map(item => item.text).join('')),
      cells: view.placed.flatMap(row => row.cells.map(parts => compact(parts.map(part => texts.get(part.itemId).slice(part.start, part.end)).join('')))) }
  })
  const lost = stringsOf(documents).filter(value => views.some(({ edges, whole, cells }) => edges.some(edge => edge.test(value))
    || (value.length >= 8 && whole.includes(compact(value)) && !cells.some(cell => cell.includes(compact(value))))))
  if (lost.length) return { reason: `讲评引用的话跨了两格，交人工：${lost[0].slice(0, 120)}` }
  group.blocks.splice(blockIndex, blocks.length, table)
  materialization.sourceCoverage.visuals.push({ visualId: names.visualId, page: pageNumber, region: structuredClone(source.region),
    disposition: 'semantic_table', targetId: blockId, ocrTextTable: declaration })

  const moved = pointer => pointer.replace(BLOCK_POINTER, (whole, g, b) => (Number(g) === groupIndex && Number(b) >= blockIndex + blocks.length
    ? `/groups/${g}/blocks/${Number(b) - blocks.length + 1}` : whole))
  const notes = next.review.targets.filter(target => own(target.jsonPointer) && target.note && !target.corrections?.length).map(({ before, note }) => ({ before, note }))
  next.review.targets = next.review.targets.filter(target => !own(target.jsonPointer)).map(target => ({ ...target, jsonPointer: moved(target.jsonPointer) }))
  next.review.targets.push(...followed)
  // The correction report compares a whole confirmed line with the text at one place. A line now spread
  // over cells has no such place: its entry leaves the report and is kept in the receipt. A misprint of
  // the source that was put right is told to the reader, so that one may not leave.
  const retired = (next.report?.entries ?? []).filter(entry => own(entry.materializationTarget?.jsonPointer))
  if (retired.some(entry => entry.category !== 'ocr_misrecognition')) return { reason: '这几段改过原卷印错的字，更正说明跟不到单元格，交人工' }
  if (next.report) {
    next.report.entries = next.report.entries.filter(entry => !retired.includes(entry))
    for (const { materializationTarget } of next.report.entries) if (materializationTarget?.jsonPointer) materializationTarget.jsonPointer = moved(materializationTarget.jsonPointer)
  }
  const listed = next.summaries?.groups.find(entry => entry.groupId === group.groupId)
  const summaries = listed?.paragraphs.filter(entry => blockIds.includes(entry.paragraphId)) ?? []
  if (listed) listed.paragraphs = listed.paragraphs.filter(entry => !summaries.includes(entry))
  return { place: { groupIndex, blockId, basis: declaration.basis, blockIds, retiredCorrections: retired, removedSummaries: summaries, ...(notes.length ? { reviewNotes: notes } : {}) } }
}

/** Plans every V3 finding of a paper. The confirmation is read, never changed. */
export function planTextTables({ materialization, review, report = null, summaries = null, ...context }, findings) {
  let next = structuredClone({ materialization, review, report, summaries })
  const tables = [], refused = []
  for (const finding of findings) {
    const trial = structuredClone(next)
    const { place, reason } = rewrite(trial, context, finding)
    if (reason) { refused.push({ key: finding.key, reason }); continue }
    next = trial
    tables.push({ key: finding.key, ...place })
  }
  if (!tables.length) return { next: null, tables, refused }
  for (const table of tables) table.pointer = `/groups/${table.groupIndex}/blocks/${next.materialization.groups[table.groupIndex].blocks.findIndex(block => block.blockId === table.blockId)}`
  const reviewed = new Map(next.review.targets.map(target => [target.jsonPointer, target]))
  next.review.targets = enumerateSpellingTargets(next.materialization, { named: chineseLinesOf(next.review) }).map(target => {
    const known = reviewed.get(target.jsonPointer)
    return known?.before === target.before ? { ...target, ...known } : { ...target, decision: 'unchanged', note: '', corrections: [] }
  })
  return { next, tables, refused }
}
