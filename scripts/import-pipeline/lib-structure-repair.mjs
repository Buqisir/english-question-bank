// Structure repairs for walk findings (spec docs/cuts/remote-repair, phase 3). Pure functions over the
// sealed materialization and its retained OCR evidence and confirmation:
// 1. S1.paragraph-split: a paragraph the page shows broken across two pages is joined, but only
//    when the OCR line boxes prove it (the continuation's first line starts at the left margin) and
//    the text agrees; S2.line-wrap-split does the same for OCR hard line wraps on one page (proved by
//    detect-line-wrap-splits.mjs). Both write the paragraph-join review overlay (ADR-0031), never the
//    materialization bytes;
// 2. W8.paragraph-not-split: a long paragraph is checked against its OCR line boxes; when only the
//    first line is indented the source itself is one paragraph and the finding is a false alarm.
// Line geometry is the evidence, as in post-OCR paragraph recognition (arXiv 2101.12741).
import { paragraphJoinSourceLocator } from '../../shared/paper-canonical/crossPageParagraphJoin.mjs'
import { digestJson } from '../../shared/paper-canonical/stable.mjs'
import { effectiveParagraphJoins, isTightBreak, needsJoinSpace } from '../../server/paper-import/paragraphJoinReview.mjs'
import { paragraphMention } from './lib-lecture-quotes.mjs'
import { clozeTextUnits } from '../../server/paper-import-ai/clozeMainLine.mjs'

export const STRUCTURE_RULES = new Set(['S1.paragraph-split', 'S2.line-wrap-split', 'W8.paragraph-not-split'])
// A line start this far right of the paragraph's left edge (page-width fraction) is an indent.
const INDENT = 0.012
const normalize = text => String(text ?? '').replace(/\s+/gu, '')
const same = (a, b) => digestJson(a) === digestJson(b)
const CJK = /\p{Script=Han}/u
const CLOZE_MAIN_LINE_LIMIT = 30
export const SENTENCE_END = /[.!?。！？]["”’)）]?$/u
export const OPEN_END = /(?:[,，、]|(?:^|\s)(?:in|on|at|of|to|for|from|with|by|about|into|than|as|the|a|an|and|but|or|nor|so|that|which|who|whose|if|when|while|because|is|are|was|were|be|been|being|am|has|have|had|do|does|did|will|would|can|could|shall|should|may|might|must|not|its|their|his|her|our|your|my))$/iu

// Paragraph text as the page prints it: a blank shows its number.
export function blockText(block) {
  return (block.content ?? []).map(part => part.kind === 'blank_ref'
    ? ` ${String(part.blankId).split(':').pop()} ` : part.text ?? '').join('')
}

function bodyBlocks(group) {
  return (group.blocks ?? []).map((block, index) => ({ block, index }))
    .filter(({ block }) => block.kind === 'paragraph' && block.role === 'body')
}

// The OCR line starts of one confirmed item, top to bottom.
export function lineStarts(observations) {
  // A word belongs to a line when its vertical centre falls inside the line's extent, so short
  // marks (a dash) and descenders stay on their line.
  const boxes = observations.filter(Boolean).map(({ region }) => region)
    .sort((a, b) => (a.y + a.height / 2) - (b.y + b.height / 2) || a.x - b.x)
  const lines = []
  for (const box of boxes) {
    const centre = box.y + box.height / 2
    const line = lines.find(entry => centre >= entry.top && centre <= entry.bottom)
    if (line) {
      line.x = Math.min(line.x, box.x)
      line.right = Math.max(line.right, box.x + box.width)
      line.top = Math.min(line.top, box.y)
      line.bottom = Math.max(line.bottom, box.y + box.height)
    } else lines.push({ x: box.x, right: box.x + box.width, top: box.y, bottom: box.y + box.height })
  }
  return lines.sort((a, b) => a.top - b.top).map(({ x, right, top }) => ({ x, y: top, right }))
}

// Is this item the last (or first) confirmed item on its page with paper content? Headers,
// footers and page numbers are in no source node, so they do not count; stems and options do.
export function pageEdgeItem({ materialization, confirmation }, block, itemId, edge) {
  const { documentId, page } = block.source
  const page_ = confirmation.documents.find(document => document.documentId === documentId)
    ?.pages.find(entry => entry.page === page)
  const items = page_?.orderedItems ?? []
  const index = items.findIndex(item => item.itemId === itemId)
  if (index < 0) return false
  const content = pageContent(materialization, documentId, page)
  const others = edge === 'last' ? items.slice(index + 1) : items.slice(0, index)
  return others.every(item => { const text = bare(item.text); return text.length < 4 || !content.includes(text.slice(0, 40)) })
}

// Letters only: blanks print as numbers or underscores, and question numbers, option labels and
// marks sit in other fields of the materialization than in the OCR line.
const bare = text => String(text ?? '').replace(/^\s*(?:\d{1,3}\s*[.．、]|[A-G]\s*[.．])/u, '').replace(/[^\p{L}]+/gu, '')

// Every string of the source nodes located on one page.
function pageContent(materialization, documentId, page) {
  const texts = []
  const visit = (value, here) => {
    if (typeof value === 'string') { if (here) texts.push(value); return }
    if (!value || typeof value !== 'object') return
    const located = value.source?.documentId === documentId && value.source?.page === page
    for (const [key, child] of Object.entries(value)) if (key !== 'source') visit(child, here || located)
  }
  visit(materialization.groups, false)
  visit(materialization.listening, false)
  return bare(texts.join(''))
}

// The confirmed OCR item a body block came from, with its observations.
export function blockItem({ evidence, confirmation }, block) {
  const { documentId, page } = block.source ?? {}
  const confirmed = confirmation.documents.find(document => document.documentId === documentId)
    ?.pages.find(entry => entry.page === page)
  const observed = evidence.documents.find(document => document.documentId === documentId)
    ?.pages.find(entry => entry.page === page)
  if (!confirmed || !observed) return null
  const hits = confirmed.orderedItems.filter(item => {
    try { return same(paragraphJoinSourceLocator(documentId, page, item, observed.observations), block.source) } catch { return false }
  })
  if (hits.length !== 1) return null
  const byId = new Map(observed.observations.map(observation => [observation.observationId, observation]))
  return { item: hits[0], observations: hits[0].observationIds.map(id => byId.get(id)) }
}

// Lines after the first that start right of the paragraph's left edge.
export function indentedLines(lines) {
  if (lines.length < 2) return null
  const margin = Math.min(...lines.slice(1).map(line => line.x))
  return lines.slice(1).map((line, index) => ({ line: index + 2, indent: line.x - margin }))
    .filter(entry => entry.indent > INDENT)
}

const median = values => values.sort((a, b) => a - b)[values.length >> 1]

/**
 * The text column of one page, read from its full-width lines: `left` where continuation lines
 * start, `right` where full lines end, `indented` how many items open with an indented line, `step` the distance between lines.
 * An OCR that gives one item per printed line is measured the same way. Lets a half of a single
 * line be measured against the page (BUB-605).
 */
export function pageFrame({ evidence, confirmation }, { documentId, page }) {
  const pageOf = side => side.documents.find(document => document.documentId === documentId)?.pages.find(entry => entry.page === page)
  const byId = new Map((pageOf(evidence)?.observations ?? []).map(observation => [observation.observationId, observation]))
  const items = (pageOf(confirmation)?.orderedItems ?? []).map(item => lineStarts((item.observationIds ?? []).map(id => byId.get(id)))).filter(lines => lines.length)
  // Full lines set the column. Options, titles and answer lines are narrower and say nothing.
  const wide = items.flat().filter(line => line.right - line.x > 0.5)
  let left
  let right
  if (wide.length >= 3) {
    // Last lines end anywhere, so the right margin is the common high end.
    right = wide.map(line => line.right).sort((a, b) => b - a)[wide.length >> 2]
    // First lines open indented, so the margin is the leftmost start two lines share.
    const lefts = wide.filter(line => line.right >= right - 0.03).map(line => line.x).sort((a, b) => a - b)
    left = lefts.find((x, at) => lefts[at + 1] - x < 0.008) ?? lefts[0]
  } else {
    // A narrow column (two pages on one sheet): lines another line of the same paragraph follows are full.
    const multi = items.filter(lines => lines.length > 1)
    if (!multi.length) return null
    right = median(multi.flatMap(lines => lines.slice(0, -1).map(line => line.right)))
    left = median(multi.flatMap(lines => lines.slice(1).map(line => line.x)))
  }
  const indented = items.filter(lines => lines[0].x - left > INDENT && lines[0].x - left < 0.1
    && (lines.length > 1 ? lines[1].x < lines[0].x - INDENT : lines[0].right >= right - 0.03)).length
  // The usual step from one full line to the next; a blank line between paragraphs is wider.
  const tops = wide.map(line => line.y).sort((a, b) => a - b)
  const steps = tops.slice(1).map((y, at) => y - tops[at]).filter(step => step > 0.008)
  return { left, right, indented, step: steps.length ? median(steps) : null }
}

export const startsWithBlank = block => (block.content ?? []).find(part => part.kind !== 'text' || part.text?.trim())?.kind === 'blank_ref'

// The two neighbouring body paragraphs «left ⏎ right» names, neither of them joined yet; { reason } when there are none.
function namedHalves(sources, finding) {
  const [left, right, ...rest] = String(finding.excerpt ?? '').split('⏎').map(normalize)
  if (!left || !right || rest.length) return { reason: '走查没给出断开处的前后文' }
  const pairs = sources.materialization.groups.flatMap(group => {
    const blocks = bodyBlocks(group)
    return blocks.slice(1).map(({ block, index }, at) => ({ group, a: blocks[at], b: { block, index } }))
      .filter(({ a, b }) => b.index === a.index + 1
        && normalize(blockText(a.block)).endsWith(left) && normalize(blockText(b.block)).startsWith(right))
  })
  if (pairs.length !== 1) return { reason: pairs.length ? '断开处在源稿里出现不止一次' : '源稿里没找到这两段相邻的段落' }
  const [{ group, a, b }] = pairs
  const joined = effectiveParagraphJoins(sources.materialization, [], sources.confirmation).flatMap(join => join.fragments?.map(fragment => fragment.blockId) ?? [])
  if (joined.includes(b.block.blockId)) return { reason: '这两段已经合过' }
  if (joined.includes(a.block.blockId)) return { reason: '上段已经和更前一段合过，三页连续的段落这一版不合' }
  return { group, a, b }
}

/**
 * S1: «left ⏎ right» names the two halves the page shows. Returns the join request for
 * planMaterializationParagraphJoin, or { reason } when the sources do not prove one paragraph.
 */
export function verifyParagraphJoin(sources, finding) {
  const { group, a, b, reason } = namedHalves(sources, finding)
  if (!group) return { reason }
  const [sa, sb] = [a.block.source, b.block.source]
  if (sa?.kind !== 'page_region' || sb?.kind !== 'page_region' || sa.documentId !== sb.documentId || sb.page !== sa.page + 1) {
    return { reason: '两段不在相邻两页，不是跨页续段，合段关系只管跨页' }
  }
  const [itemA, itemB] = [blockItem(sources, a.block), blockItem(sources, b.block)]
  if (!itemA || !itemB) return { reason: '找不到两段对应的 OCR 原件' }
  if (!pageEdgeItem(sources, a.block, itemA.item.itemId, 'last') || !pageEdgeItem(sources, b.block, itemB.item.itemId, 'first')) {
    return { reason: '上段不是上页最后一段或下段不是下页第一段，不是跨页续段' }
  }
  const textA = blockText(a.block).trim()
  const textB = blockText(b.block).trim()
  // A lowercase start continues the sentence; so does any start after a comma or a function word,
  // and a number (「before VAR, ⏎ 82% of」, 「in ⏎ AI's」: Fable 2026-12-18).
  const lower = /^[a-z\d]/u.test(textB) || OPEN_END.test(textA)
  const upperLast = lineStarts(itemA.observations).at(-1)
  const frameA = pageFrame(sources, sa)
  const frameB = pageFrame(sources, sb)
  // Runs to the page's own right margin: also measurable when the upper half is a single line.
  const fullLine = Boolean(frameA && upperLast && upperLast.right >= frameA.right - 0.03)
  const lines = lineStarts(itemB.observations)
  // A finished sentence can still end mid-paragraph at the foot of a page: the last line is full, every
  // paragraph of the next page opens with an indent, and this one starts at the margin (2020 浙江 7 月续写).
  // A single short line must close its own sentence, so a heading, a greeting or a signature stays apart.
  const carriesOn = lines.length > 1 || SENTENCE_END.test(textB) || Boolean(frameB && lines[0].right >= frameB.right - 0.03)
  const midParagraph = fullLine && SENTENCE_END.test(textA) && frameB?.indented >= 2 && Math.abs(lines[0].x - frameB.left) <= INDENT && carriesOn
  if (!lower && !midParagraph) {
    // A capital start needs the upper half to run to the right margin with no sentence end,
    // so a title or a short last line is never taken for a broken paragraph.
    const upperLines = lineStarts(itemA.observations)
    const full = upperLines.length >= 2 && upperLines.at(-1).right >= Math.max(...upperLines.map(line => line.right)) - 0.03
    if (SENTENCE_END.test(textA) || !(full || (fullLine && textA.length > 40))) return { reason: '下段大写开头，上段末行没写满或以句末标点结束，像原卷真分段' }
  }
  const indents = indentedLines(lines)
  if (indents === null) {
    // One line only: no margin to compare with, so the text has to carry it alone.
    // unless the page's other paragraphs indent their first line and this one starts at the margin.
    const flush = fullLine && frameB?.indented && lines.length === 1 && Math.abs(lines[0].x - frameB.left) <= INDENT
    if (!midParagraph && (SENTENCE_END.test(textA) || !(lower || flush))) return { reason: '下段只有一行，量不出是否缩进' }
  } else if (fullLine && !SENTENCE_END.test(textA) && startsWithBlank(b.block) && lines[0].x - Math.min(...lines.slice(1).map(line => line.x)) < 0.1) {
    // The OCR leaves the blank's underline out of the line box, so the line only looks indented.
  } else if (lines[0].x - Math.min(...lines.slice(1).map(line => line.x)) > INDENT) {
    return { reason: '下段首行在原卷里缩进，是新段落' }
  }
  return {
    groupId: group.groupId, itemIds: [itemA.item.itemId, itemB.item.itemId],
    blockIds: [a.block.blockId, b.block.blockId],
    reason: `跨页续段：第 ${sa.page} 页末段「${textA.slice(-24)}」${SENTENCE_END.test(textA) ? '' : '无句末标点'}，第 ${sb.page} 页首段顶格「${textB.slice(0, 24)}」`,
  }
}

/**
 * S1 with detail.ownerRef: the paper itself breaks one sentence into two paragraphs, and the Owner agreed to join it.
 * Only the proof from the page layout is waived. The text must still show one unfinished sentence.
 * @param wrapReason what the line-wrap detector said of the same break, kept in the written reason
 */
export function verifyApprovedJoin(sources, finding, { wrapReason } = {}) {
  const { ownerRef, reason: why } = finding.detail ?? {}
  if (finding.ruleId !== 'S1.paragraph-split') return { reason: 'Owner 批准的合段只走 S1' }
  if (typeof ownerRef !== 'string' || !/^cmsg_[A-Za-z0-9]{40,}$/u.test(ownerRef)) return { reason: 'ownerRef 要写 Owner 那条消息的完整编号（cmsg_…）' }
  if (typeof why !== 'string' || !CJK.test(why)) return { reason: '改动要写中文理由' }
  const { group, a, b, reason } = namedHalves(sources, finding)
  if (!group) return { reason }
  const [sa, sb] = [a.block.source, b.block.source]
  if (sa?.kind !== 'page_region' || sb?.kind !== 'page_region' || sa.documentId !== sb.documentId || ![0, 1].includes(sb.page - sa.page)) {
    return { reason: '两段不在同一页或相邻两页' }
  }
  const [itemA, itemB] = [blockItem(sources, a.block), blockItem(sources, b.block)]
  if (!itemA || !itemB) return { reason: '找不到两段对应的 OCR 原件' }
  // A blank reads as its number here, so a full stop printed after the last blank still counts.
  if (SENTENCE_END.test(blockText(a.block).trim())) return { reason: '上段以句末标点结束，是完整的一段，批准了也不合' }
  if (!/^[a-z]/u.test(blockText(b.block).trim())) return { reason: '下段不是小写开头，看不出是接着上段的句子，批准了也不合' }
  const layout = sa.page === sb.page ? wrapReason : verifyParagraphJoin(sources, finding).reason
  return {
    groupId: group.groupId, itemIds: [itemA.item.itemId, itemB.item.itemId], blockIds: [a.block.blockId, b.block.blockId],
    reason: `Owner 批准合段：${why.trim()}（${ownerRef}）${layout ? `；原卷版面：${layout}` : ''}`,
  }
}

// W8: one long paragraph. 'one' when the source prints it as one paragraph (only its first line indented).
export function verifyParagraphNotSplit(sources, finding) {
  const head = normalize(finding.detail?.head)
  if (head.length < 12) return { verdict: 'unknown', reason: '走查没给出段首文字' }
  const hits = sources.materialization.groups.flatMap(group => bodyBlocks(group).map(({ block }) => block))
    .filter(block => normalize(blockText(block)).startsWith(head))
  if (hits.length !== 1) return { verdict: 'unknown', reason: hits.length ? '段首文字在源稿里出现不止一次' : '源稿里没找到这一段' }
  const item = blockItem(sources, hits[0])
  const indents = item && indentedLines(lineStarts(item.observations))
  if (!indents) return { verdict: 'unknown', reason: '找不到这段的 OCR 行框' }
  if (!indents.length) return { verdict: 'one', reason: '原卷这段除首行外没有缩进的行，按缩进看本来就是一段（走查误报）' }
  return { verdict: 'split', reason: `原卷第 ${indents.map(entry => entry.line).join('、')} 行缩进，应拆段；拆段关系还没有，交 Owner` }
}

// The kept paragraph's summary now speaks for both halves.
export function mergeParagraphSummaries(document, keptId, droppedId) {
  const next = structuredClone(document)
  for (const group of next.groups ?? []) {
    const kept = group.paragraphs?.find(paragraph => paragraph.paragraphId === keptId)
    const dropped = group.paragraphs?.find(paragraph => paragraph.paragraphId === droppedId)
    if (!kept || !dropped) continue
    const tail = dropped.summary.replace(/^接上段[:：]\s*/u, '')
    if (!kept.summary.includes(tail)) kept.summary = `${kept.summary.replace(/[。.]$/u, '')}；${tail}`
    return next
  }
  return next
}

// Text a reader sees for one source run: the corrections of the spelling review applied in order.
export function effectiveText(text, corrections = []) {
  let out = ''
  let cursor = 0
  for (const edit of [...corrections].sort((a, b) => a.start - b.start)) {
    if (text.slice(edit.start, edit.start + edit.before.length) !== edit.before) return null
    out += text.slice(cursor, edit.start) + edit.after
    cursor = edit.start + edit.before.length
  }
  return out + text.slice(cursor)
}

// The space the server's join puts between two halves (paragraphJoinReview.mjs needsJoinSpace):
// none when one side already carries whitespace at the boundary or a line-end hyphen meets a
// lowercase word.
export function joinSeparator(left, right) {
  // The repair tool marks every line-end hyphen break it joins (noSpaceBefore), so none gets a space.
  return needsJoinSpace(left, right, { hyphen: isTightBreak(left, right) }) ? ' ' : ''
}

// A located sentence completed by the join may now hold the answer that its bridge pointed to
// across the old break: the bridge no longer applies (the lecture rule forbids one then).
function answerJoinsLocate(value) {
  if (typeof value.answerText === 'string' && value.answerText && value.targetText.includes(value.answerText)) delete value.bridgeZh
}

// Entries that only describe their paragraph (summaries, roles, completed texts). Evidence and
// trap quotes ({ paragraphId, quote, anchor, role }) and anything else stay their own entries.
const PER_PARAGRAPH_FIELDS = new Set(['paragraphId', 'summary', 'function', 'text', 'textId'])
function perParagraphEntry(kept, dropped) {
  const keys = Object.keys(dropped).sort()
  if (keys.join('\u0000') !== Object.keys(kept).sort().join('\u0000')) return false
  return keys.every(key => PER_PARAGRAPH_FIELDS.has(key) && (key === 'paragraphId' || (typeof kept[key] === 'string' && typeof dropped[key] === 'string')))
}

/** The reviewed shorter cloze main line of a join finding (BUB-551): { mainLine }, or { reason }. */
export function joinMainLine(finding) {
  const given = finding.detail?.mainLine
  if (given === undefined) return { mainLine: null }
  const filled = value => typeof value === 'string' && value.trim() === value && value !== ''
  if (!Array.isArray(given?.from) || given.from.length !== 2 || !given.from.every(filled) || !filled(given.text) || !filled(given.reviewedBy)) {
    return { reason: 'detail.mainLine 要写全 from（原来的上下两行；三段连合时，第二处的上行写前两段合好后的那一行）、text（压短后的一行）和 reviewedBy（谁审过）' }
  }
  return { mainLine: given }
}

/**
 * BUB-536: after a join the analysis sees one paragraph under the kept (upper) id, so every
 * lecture reference to the dropped (lower) half moves to the kept id. Ranges in the dropped half
 * shift by the kept paragraph's effective length plus the one-space separator; each moved range
 * must still quote the joined text exactly. Per-paragraph entries (discourse summaries, completed
 * texts) merge into one. Returns { documents } or { reason } when a reference cannot be carried.
 */
export function remapLecturesForJoin(documents, { keptId, droppedId, keptText, droppedText, mainLine = null }) {
  const next = structuredClone(documents)
  const separator = joinSeparator(keptText, droppedText)
  const joined = `${keptText}${separator}${droppedText}`
  const shift = keptText.length + separator.length
  // [[id]] or [[id|quoted words]]: both name the paragraph; the words stay inside the joined one.
  const mention = `[[${droppedId}`
  const mentionPattern = paragraphMention(droppedId)
  const carry = text => text.replace(mentionPattern, `[[${keptId}`)
  // Completed texts (completedSourceTexts: blanks filled with their answers, one entry per
  // paragraph under its own textId) carry their own ranges: those shift by the kept paragraph's
  // completed text, not the reader's text.
  const doneByParagraph = new Map()
  const collectDone = value => {
    if (!value || typeof value !== 'object') return
    if (Array.isArray(value.completedSourceTexts)) {
      for (const entry of value.completedSourceTexts) {
        if (typeof entry?.paragraphId === 'string' && typeof entry.textId === 'string' && typeof entry.text === 'string') doneByParagraph.set(entry.paragraphId, { textId: entry.textId, text: entry.text })
      }
    }
    for (const child of Object.values(value)) collectDone(child)
  }
  collectDone(next)
  const keptDoneId = doneByParagraph.get(keptId)?.textId
  const droppedDoneId = doneByParagraph.get(droppedId)?.textId
  // A half with no blank has no completed text of its own: it reads the same filled in.
  const BLANK_TOKEN = /__\d+__/u
  const keptDone = doneByParagraph.get(keptId)?.text ?? (BLANK_TOKEN.test(keptText) ? undefined : keptText)
  const droppedDone = doneByParagraph.get(droppedId)?.text ?? (BLANK_TOKEN.test(droppedText) ? undefined : droppedText)
  // The server puts the separator between the printed halves, before any blank is filled.
  const doneJoined = keptDone !== undefined && droppedDone !== undefined ? `${keptDone}${separator}${droppedDone}` : null
  let reason = null
  const visit = (value, file, where) => {
    if (reason || !value || typeof value !== 'object') return
    if (Array.isArray(value)) {
      // Lists of paragraph ids: the two halves become one entry.
      if (value.includes(droppedId)) {
        const at = value.indexOf(droppedId)
        if (value.includes(keptId)) value.splice(at, 1); else value[at] = keptId
      }
      // Lists of one entry per paragraph (summaries, completed texts: paragraphId plus text fields
      // only) fold the dropped entry into the kept one. Anything else that names a paragraph, such
      // as a long sentence with its own ids and ranges, stays its own entry and only moves.
      const kept = value.find(entry => entry?.paragraphId === keptId)
      const dropped = value.find(entry => entry?.paragraphId === droppedId)
      // Only one half has a completed text: it becomes the joined paragraph's completed text.
      const isDone = (entry, id) => entry !== undefined && entry.textId === doneByParagraph.get(id)?.textId && typeof entry.text === 'string'
      if (doneJoined !== null && isDone(dropped, droppedId) && !kept) {
        Object.assign(dropped, { paragraphId: keptId, text: doneJoined })
      } else if (doneJoined !== null && isDone(kept, keptId) && !dropped && droppedDoneId === undefined) {
        kept.text = doneJoined
      }
      if (kept && dropped && perParagraphEntry(kept, dropped)) {
        for (const [key, text] of Object.entries(dropped)) {
          if (key === 'paragraphId' || key === 'textId') continue
          kept[key] = key === 'text' && (dropped.textId !== undefined || !CJK.test(text)) ? `${kept[key]}${separator}${text}` : kept[key].includes(text) ? kept[key] : `${kept[key].replace(/[。.]$/u, '')}；${text}`
        }
        value.splice(value.indexOf(dropped), 1)
      }
      value.forEach((entry, index) => {
        if (typeof entry === 'string' && entry.includes(mention)) value[index] = carry(entry)
        else visit(entry, file, `${where}/${index}`)
      })
      return
    }
    // A located sentence cut by the old break becomes the whole sentence of the joined paragraph.
    if ([keptId, droppedId].includes(value.targetParagraphId) && typeof value.targetText === 'string') {
      const target = value.targetText.trim()
      if (value.targetParagraphId === keptId && keptText.trimEnd().endsWith(target) && !SENTENCE_END.test(target)) {
        const end = /[.!?…](?:["”’)\]]*)(?=\s|$)/u.exec(droppedText)
        if (!end) { reason = `${file} ${where} 的定位句在合并段里找不到句尾`; return }
        value.targetText = `${target} ${droppedText.slice(0, end.index + end[0].length).trim()}`
        answerJoinsLocate(value)
      } else if (value.targetParagraphId === droppedId && droppedText.trimStart().startsWith(target) && (!/^[\p{Lu}"“‘(]/u.test(target) || !SENTENCE_END.test(keptText.trimEnd()))) {
        const starts = [...keptText.matchAll(/[.!?…](?:["”’)\]]*)\s+/gu)]
        const from = starts.length ? starts.at(-1).index + starts.at(-1)[0].length : 0
        value.targetText = `${keptText.slice(from).trim()} ${target}`
        answerJoinsLocate(value)
      }
    }
    for (const key of ['paragraphId', 'targetParagraphId']) {
      if (value[key] !== droppedId) continue
      value[key] = keptId
      if (Number.isInteger(value.start) && Number.isInteger(value.end)) {
        const done = droppedDoneId !== undefined && value.textId === droppedDoneId
        if (done && doneJoined === null) { reason = `${file} ${where} 的引用在填好答案的全文里，但找不到这两段的全文`; return }
        if (done) value.textId = keptDoneId ?? droppedDoneId
        value.start += done ? keptDone.length + separator.length : shift
        value.end += done ? keptDone.length + separator.length : shift
        if (typeof value.quote === 'string' && (done ? doneJoined : joined).slice(value.start, value.end) !== value.quote) {
          reason = `${file} ${where} 的引用移到合并段后对不上原文`
          return
        }
      }
    }
    for (const [key, child] of Object.entries(value)) {
      // Prose cross-references ([[blockId]]) name the paragraph, not a range in it.
      if (typeof child === 'string' && child.includes(mention)) value[key] = carry(child)
      else visit(child, file, `${where}/${key}`)
    }
  }
  for (const [file, document] of Object.entries(next)) visit(document, file, '')
  if (reason) return { reason }
  // A cloze main line is one short line per paragraph: two merged lines usually run past the
  // limit, and only a person can shorten them (Fable 12-20: no relaxed limit, no model step).
  // A reviewed shorter line comes with the finding (BUB-551) and names the two lines it replaces.
  if (mainLine) {
    const lineOf = (group, paragraphId) => group?.mainLine?.paragraphs?.find?.(entry => entry?.paragraphId === paragraphId)
    const holders = Object.entries(documents).flatMap(([name, document]) => Object.entries(document?.groups ?? {})
      .filter(([, group]) => lineOf(group, keptId) || lineOf(group, droppedId)).map(([id]) => [name, id]))
    if (holders.length > 1) return { reason: '给了压短的完形主线，但这两段的主线写在不止一处' }
    const [file, groupId] = holders[0] ?? []
    if (!file || ![keptId, droppedId].every(id => lineOf(documents[file].groups[groupId], id))) return { reason: '给了压短的完形主线，但这两段没有各自的主线行' }
    const now = [keptId, droppedId].map(id => lineOf(documents[file].groups[groupId], id).text)
    if (!same(now, mainLine.from)) return { reason: '给了压短的完形主线，但现在的两行和压短时看到的不一样，要重写' }
    lineOf(next[file].groups[groupId], keptId).text = mainLine.text
  }
  for (const [file, document] of Object.entries(next)) {
    for (const [groupId, group] of Object.entries(document?.groups ?? {})) {
      const line = group?.mainLine?.paragraphs?.find?.(entry => entry?.paragraphId === keptId)
      if (line && typeof line.text === 'string' && clozeTextUnits(line.text) > CLOZE_MAIN_LINE_LIMIT) {
        return { reason: `${file} ${groupId} 的完形主线合并后 ${clozeTextUnits(line.text)} 字，超过 ${CLOZE_MAIN_LINE_LIMIT}，主线行需人工改短后再合段` }
      }
    }
  }
  if (JSON.stringify(next).includes(JSON.stringify(droppedId)) || new RegExp(mentionPattern.source, 'u').test(JSON.stringify(next))) return { reason: '讲评里还有引用下半段的地方没法改' }
  return { documents: next }
}

/**
 * BUB-536: chain proved pairs into N-fragment joins, in reading order, carrying the lecture
 * references of each lower half to the paragraph kept so far. `textOf(blockId)` is the text a
 * reader sees, a blank as __N__ (null when a run cannot be read). A pair whose references cannot be carried goes to
 * the Owner and is not joined; the halves on either side of it start their own chains.
 * Returns { chains: [{ groupId, blockIds, itemIds, keys, reasons }], documents, fixed, owner }.
 */
export function chainJoinPairs(pairs, { position, textOf, documents }) {
  let lectures = documents
  const fixed = []
  const owner = []
  const keeper = new Map()
  const keptText = new Map()
  const chains = new Map()
  const ordered = [...pairs].sort((a, b) => a.groupId.localeCompare(b.groupId) || position.get(a.blockIds[0]) - position.get(b.blockIds[0]))
  for (const pair of ordered) {
    const [upper, lower] = pair.blockIds
    const kept = keeper.get(upper) ?? upper
    const upperText = keptText.get(kept) ?? textOf(kept)
    const lowerText = textOf(lower)
    const lecturesNow = JSON.stringify(lectures)
    if (pair.mainLine || lecturesNow.includes(JSON.stringify(lower)) || lecturesNow.includes(`[[${lower}]]`) || lecturesNow.includes(`[[${lower}|`)) {
      // A reference that cannot be carried exactly (a range whose quote no longer matches, a
      // paragraph whose runs cannot be read) still goes to the Owner.
      const remapped = upperText !== null && lowerText !== null
        ? remapLecturesForJoin(lectures, { keptId: kept, droppedId: lower, keptText: upperText, droppedText: lowerText, mainLine: pair.mainLine })
        : { reason: '段落文字读不出来（有强调标记或拼写更正对不上），讲评偏移不自动改' }
      if (remapped.reason) {
        owner.push(...pair.keys.map(key => ({ key, reason: `讲评引用了下半段：${remapped.reason}，交 Owner` })))
        continue
      }
      lectures = remapped.documents
    }
    if (upperText !== null && lowerText !== null) keptText.set(kept, `${upperText}${joinSeparator(upperText, lowerText)}${lowerText}`)
    keeper.set(lower, kept)
    const chain = chains.get(kept) ?? { groupId: pair.groupId, blockIds: [kept], itemIds: [pair.itemIds[0]], keys: [], reasons: [] }
    chain.blockIds.push(lower)
    chain.itemIds.push(pair.itemIds[1])
    chain.keys.push(...pair.keys)
    chain.reasons.push(pair.reason)
    chains.set(kept, chain)
    fixed.push(...pair.keys)
  }
  return { chains: [...chains.values()], documents: lectures, fixed, owner }
}
