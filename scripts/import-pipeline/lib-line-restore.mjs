// O1 (BUB-607): a printed line whose confirmed text was overwritten with a neighbouring line while
// proofreading (巴蜀 2026-10: one line printed twice, the last line of the paragraph lost). The OCR
// evidence in the sealed Candidate still holds what the page prints, so the line goes back to it.
// This is not a way to reword: the new text must carry exactly the words OCR read on that line,
// and the old text must not. Han glosses and marks OCR cannot read come from the page image.
//
// `misread: true` (BUB-597) is for one word: OCR read it right and proofreading wrote another (2021 全国乙, 短文改错: the
// page prints 「more thinking」, the confirmed text said 「more thing」). The rest of the line must already say what OCR read.
import { blockItem } from './lib-structure-repair.mjs'

export const LINE_RESTORE_RULE = 'O1.line-overwritten'
// A gloss in brackets, or what OCR made of one: 「(海鸥)」 reads as 「(##3)」.
const GLOSS = /[(（][^A-Za-z()（）]*[)）]/gu
const words = text => (text.normalize('NFKC').match(/[A-Za-z0-9]+/gu) ?? []).join(' ')
const plainWords = text => words(text.replace(GLOSS, ' '))
const readWords = observations => plainWords(observations.map(entry => entry.text).join(' '))
// The line as printed, for an exact comparison: spaces and quote or dash shapes aside. A bracket OCR
// could not read keeps its place; one with digits only reads well and stays as it is.
const bare = text => text.normalize('NFKC').replace(GLOSS, gloss => (/^\(\s*[\d\s.,%-]+\)$/u.test(gloss) ? gloss : '(□)')).replace(/[“”„]/gu, '"').replace(/[‘’`]/gu, "'")
  .replace(/[‐-―]/gu, '-').replace(/\s+/gu, '')
const tight = text => text.normalize('NFKC').replace(/\s+/gu, '')
const share = (part, whole) => {
  const list = part.split(' ').filter(word => word.length > 1)
  const held = new Set(whole.split(' '))
  return list.length ? list.filter(word => held.has(word)).length / list.length : 1
}
const longWords = text => text.split(' ').filter(word => word.length > 2).length

// The two lines differ in exactly one word: marks, brackets and glosses stay as the confirmed line has them.
const oneWord = (before, after) => {
  const [frame, same] = [before, after].map(text => tight(text.replace(/[A-Za-z0-9]+/gu, '□')))
  if (frame !== same) return false
  const [old, next] = [before, after].map(text => words(text).split(' '))
  return old.length === next.length && old.filter((word, index) => word !== next[index]).length === 1
}

const NEAR = [-3, -2, -1, 1, 2, 3]
const soleText = block => (block?.kind === 'paragraph' && block.content.length === 1 && block.content[0].kind === 'text'
  ? block.content[0].text : null)

/**
 * Plans the restored lines of one finding (detail.lines: [{ itemId, before, after }], detail.reason).
 * Returns { reason } when a line cannot be proved, else new copies of the three documents with the
 * changed pointers. All lines of a finding go together: half a shifted paragraph is no repair.
 */
export function planLineRestore({ materialization, evidence, confirmation, review, report, documents, joins = [], summaries = null }, finding) {
  const { lines, reason, misread } = finding.detail ?? {}
  if (!Array.isArray(lines) || !lines.length || lines.some(line => ![line?.itemId, line?.before, line?.after]
    .every(value => typeof value === 'string' && value.trim() === value && value))) return { reason: '没给出要改回的行（itemId、before、after）' }
  if (new Set(lines.map(line => line.itemId)).size !== lines.length) return { reason: '同一行写了两次' }
  if (typeof reason !== 'string' || !/\p{Script=Han}/u.test(reason)) return { reason: '改动要写中文理由' }
  if (misread !== undefined && misread !== true) return { reason: 'misread 只写 true' }
  const next = structuredClone({ materialization, confirmation, review, report })
  const items = next.confirmation.documents.flatMap(document => document.pages.flatMap(page => page.orderedItems))
  const targets = new Map(next.review.targets.map(target => [target.jsonPointer, target]))
  const changed = []
  const homes = new Map()
  if (!next.report) return { reason: '这份卷没有 OCR 更正记录文件，改回的行没处留痕' }
  const setText = (holder, key, pointer, line) => {
    const target = targets.get(pointer)
    // 短文改错 is outside the text review, its errors being the question itself: the line stands in the paper alone.
    const unreviewed = !target && next.materialization.groups[Number(pointer.split('/')[2])].family === 'error-correction'
    if (holder[key] !== line.before || !unreviewed && target?.before !== line.before) return `${pointer} 的原文和写明的不同`
    if (target?.corrections.length) return `${pointer} 已有更正`
    holder[key] = line.after
    if (target) target.before = line.after
    changed.push(pointer)
    return null
  }
  for (const line of lines) {
    const places = materialization.groups.flatMap((group, groupIndex) => group.blocks.map((block, blockIndex) => ({ groupIndex, blockIndex, block })))
      .filter(({ block }) => soleText(block) !== null && blockItem({ evidence, confirmation }, block)?.item.itemId === line.itemId)
    if (places.length !== 1) return { reason: `${line.itemId} 在正文里对不上唯一一段` }
    const [{ groupIndex, blockIndex, block }] = places
    const { item, observations } = blockItem({ evidence, confirmation }, block)
    if (item.text !== line.before) return { reason: `${line.itemId} 的原文和写明的不同` }
    if (item.sourceEmphasis?.length) return { reason: `${line.itemId} 带强调标记，交人工` }
    const read = observations.map(entry => entry.text).join(' ')
    if (!bare(read) || bare(line.after) !== bare(read)) return { reason: `${line.itemId} 改后的字和 OCR 在这一行读到的不同` }
    // What OCR cannot read (a Chinese gloss) must already stand on this page as confirmed text.
    const page = confirmation.documents.find(entry => entry.documentId === block.source.documentId)
      .pages.find(entry => entry.page === block.source.page)
    const pageText = tight(page.orderedItems.map(entry => entry.text).join(' '))
    if ((line.after.match(GLOSS) ?? []).some(gloss => !pageText.includes(tight(gloss)))) return { reason: `${line.itemId} 括号里的字在这一页的确认稿里没有出处` }
    // Only a line that holds a neighbour's words goes back; a corrected misreading stays corrected.
    const observedPage = evidence.documents.find(entry => entry.documentId === block.source.documentId)
      .pages.find(entry => entry.page === block.source.page)
    const byId = new Map(observedPage.observations.map(entry => [entry.observationId, entry]))
    const at = page.orderedItems.indexOf(item)
    const wrong = plainWords(line.before)
    const fromNeighbour = NEAR.map(step => page.orderedItems[at + step]).filter(Boolean)
      .some(near => share(wrong, readWords(near.observationIds.map(id => byId.get(id)))) >= 0.8)
    if (misread && !oneWord(line.before, line.after)) return { reason: `${line.itemId} 不是只差一个词` }
    if (!misread && (share(wrong, plainWords(read)) >= 0.5 || !fromNeighbour)) return { reason: `${line.itemId} 现在的字不是旁边一行的，不是整行错位` }
    const group = next.materialization.groups[groupIndex]
    const jsonPointer = `/groups/${groupIndex}/blocks/${blockIndex}/content/0/text`
    homes.set(line.itemId, { documentId: block.source.documentId, page: block.source.page, jsonPointer })
    const problem = setText(group.blocks[blockIndex].content[0], 'text', jsonPointer, line)
    if (problem) return { reason: problem }
    items.find(entry => entry.itemId === line.itemId).text = line.after

    // A writing task repeats its passage as a list of the same lines; find the list inside the blocks.
    const material = materialization.groups[groupIndex].writingTask?.material
    if (material?.includes(line.before)) {
      const texts = materialization.groups[groupIndex].blocks.map(soleText)
      const starts = texts.map((_, start) => start).filter(start => material.every((text, index) => texts[start + index] === text))
      const at = starts.length === 1 ? blockIndex - starts[0] : -1
      if (at < 0 || at >= material.length) return { reason: `${line.itemId} 在写作材料里的位置定不下来` }
      const listed = setText(group.writingTask.material, at, `/groups/${groupIndex}/writingTask/material/${at}`, line)
      if (listed) return { reason: listed }
    }
    // A lecture that quotes this paragraph needs a person. A joined paragraph is known by its first block (ADR-0031).
    const names = new Set([block.blockId, ...joins.filter(join => join.some(id => id === block.blockId)).flat()])
    const naming = value => [...names].some(name => JSON.stringify(value).includes(JSON.stringify(name)))
    if (Object.values(documents).some(naming)) return { reason: '讲评引用了这一段，交人工' }
    if (summaries && naming(summaries) && finding.detail.summaryChecked !== true) return { reason: '这一段有大意，先对着改回的文字核过，再写明 detail.summaryChecked' }
  }
  // The sealed OCR receipt keeps the wrong line as confirmed. The report says what replaced it, so the
  // difference from the receipt is on record: `before` is the confirmed text the server checks it against.
  next.report.entries = [...next.report.entries.filter(entry => !changed.includes(entry.materializationTarget.jsonPointer)),
    ...lines.map(line => {
      const { jsonPointer, ...sourceLocator } = homes.get(line.itemId)
      return { ocrItemId: line.itemId, category: 'source_layout_error', before: line.before, after: line.after,
        reason: `${misread ? '校对改错一个词' : '校对写错行'}，改回 OCR 读到的字：${reason}`, sourceLocator,
        materializationTarget: { jsonPointer } }
    })]
  return { ...next, changed }
}

/**
 * Lines whose confirmed text is what OCR read on a line close by, while the words OCR read here are
 * in none of the lines around (BUB-607): something printed is lost (kind 'lost'). Lines that moved
 * together keep every word and their order and are left out; two that changed places are reported
 * (kind 'swapped'), since a transcript then gives a turn to the wrong moment (南开 2026-01 text 8).
 * Lines too short to prove anything are left out.
 */
export function overwrittenLines({ evidence, confirmation }) {
  const rows = []
  for (const document of confirmation.documents) {
    for (const page of document.pages) {
      const observed = evidence.documents.find(entry => entry.documentId === document.documentId)
        ?.pages.find(entry => entry.page === page.page)?.observations ?? []
      const byId = new Map(observed.map(entry => [entry.observationId, entry]))
      const read = page.orderedItems.map(item => readWords(item.observationIds.map(id => byId.get(id)).filter(Boolean)))
      const cameFrom = page.orderedItems.map((_, index) => index)
      for (const [index, item] of page.orderedItems.entries()) {
        // OCR garbles the words inside Chinese prose (answer notes): only English lines can be compared.
        if (/\p{Script=Han}/u.test(item.text.replace(GLOSS, ' '))) continue
        const text = plainWords(item.text)
        if (longWords(text) < 4 || longWords(read[index]) < 4 || share(text, read[index]) >= 0.5) continue
        const near = NEAR.map(step => index + step).filter(at => read[at] !== undefined)
        const from = near.find(at => share(text, read[at]) >= 0.8)
        if (from === undefined) continue
        cameFrom[index] = from
        const row = { itemId: item.itemId, documentId: document.documentId, page: page.page, text: item.text,
          ocrText: item.observationIds.map(id => byId.get(id)?.text ?? '').join(' ') }
        const kept = plainWords([index, ...near].map(at => page.orderedItems[at].text).join(' '))
        const lost = share(read[index], kept) < 0.8
        // `index` holds a line printed above the one an earlier item already holds: they changed places.
        const swapped = !lost && cameFrom.slice(0, index).some(earlier => earlier > from)
        if (lost || swapped) rows.push({ kind: lost ? 'lost' : 'swapped', ...row })
      }
    }
  }
  return rows
}
