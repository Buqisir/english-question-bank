#!/usr/bin/env node
// BUB-536 detection only: lists body paragraphs that the OCR split at a hard line wrap on the same
// page (「grounded in what ⏎ actually works.」). Reads local sealed Candidates, writes nothing back.
//   node scripts/import-pipeline/detect-line-wrap-splits.mjs --out FILE.json DIR...
// Each DIR is a work dir with sealed/ (or a sealed Candidate dir itself). Rules agreed with the
// PDF-size Fable thread (2026-12-18): body roles only, same page and adjacent confirmed items, the
// continuation not indented, the upper line nearly full, and no title / label / list / letter /
// blank boundaries.
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { cutInPhrase } from '../../shared/paper-qa/goldenText.mjs'
import { blockItem, blockText, lineStarts, pageEdgeItem, pageFrame, startsWithBlank, verifyParagraphJoin } from './lib-structure-repair.mjs'

const INDENT = 0.012
const FULL = 0.8
const SENTENCE_END = /[.!?。！？]["”’)）]?$/u
const readJson = file => JSON.parse(readFileSync(file, 'utf8'))

const LABEL_LINE = /^(?:Date|Time|Place|Venue|Address|Tel|Phone|Email|E-mail|Price|Cost|Tickets?|Website|Location|Open(?:ing)? hours?|Hours|Contact|Note|Age|When|Where)\s*[:：]/iu
const LETTER = /^(?:Dear\b|Yours\b|Best (?:wishes|regards)\b|Sincerely\b|Regards\b|Love,|Li Hua\b)/u
const BULLET = /^[•·●▪■◆➢]/u
const LIST_START = /^(?:[•·●▪■◆\-–—*]\s|[（(]?\d{1,2}[.)．、）]\s?|[（(]?[A-G][.)．）]\s|[“"‘'])/u
// A lower half may open with a bracket that continues the sentence (「($23.20), while」, a Chinese
// gloss「(农产品)」), never with a list number such as (1), (a), (A), (ii) or (一) (Fable 2026-12-19).
const LIST_BRACKET = /^[（(]\s*(?:\d{1,3}|[A-Za-z]|[ivxlcdmIVXLCDM]{1,5}|[一二三四五六七八九十]{1,3})\s*[)）]/u
const OPEN_BRACKET = /^[（(]/u

// lineStarts can open a second "line" for a mark set a little lower than its words (a gloss, a
// blank number); a line starting less than half a line below the previous one is the same line.
export function visualLines(observations) {
  const lines = []
  for (const line of lineStarts(observations)) {
    const previous = lines.at(-1)
    if (previous && line.y - previous.y < 0.008) {
      previous.x = Math.min(previous.x, line.x)
      previous.right = Math.max(previous.right, line.right)
    } else lines.push({ ...line })
  }
  return lines
}

// An upper half stopping on a comma or a function word cannot end a paragraph, so the lower
// half's capital (a name, AI) proves nothing (Fable 2026-12-18). A comma alone does not: poems and
// lists capitalise every line after one, so those keep the same-page pattern check.
const FUNCTION_WORD = /(?:^|\s)(?:in|on|at|of|to|for|from|with|by|about|into|than|as|the|a|an|and|but|or|nor|so|that|which|who|whose|if|when|while|because|is|are|was|were|be|been|being|am|has|have|had|do|does|did|will|would|can|could|shall|should|may|might|must|not|its|their|his|her|our|your|my)$/iu
export const openEnded = text => /,$/u.test(text) || FUNCTION_WORD.test(text)

// 「…connect us.” The judge ⏎ — her poetry circle regular — pronounced」: a dash that closes again is an
// aside, not a bullet. A dashed list, a quote's author and a line of dialogue look the same, but none
// of them follows running prose: the upper half must already hold a full sentence and start another.
const asideContinues = (a, b) => /\p{L}$/u.test(a) && !LIST_START.test(a) && /[.!?]["”’')）]*\s+["“]?\p{Lu}/u.test(a)
  && /^[–—]\s*[a-z][^–—]*[–—]\s*[a-z]/u.test(b)

// `afterStop`: the page proves what the upper half's stop or colon cannot; the other rules still hold.
export function exclusion(upper, lower, { afterStop = false } = {}) {
  const a = blockText(upper).trim()
  const b = blockText(lower).trim()
  // A blank may sit anywhere, next to the break too (Fable 2026-12-19, BUB-537): an underline the
  // OCR leaves out of the line box only makes a line look shorter or further right, so the
  // geometry checks below can only refuse more, never join wrongly.
  if (!afterStop && SENTENCE_END.test(a)) return '上段以句末标点结束'
  // A colon that runs on in lowercase is one sentence; a list after a colon is not (BUB-605).
  if (!afterStop && /[:：]$/u.test(a) && !/^[a-z]/u.test(b)) return '上段以冒号结尾'
  const quoted = /^[“"‘']\s*(?:\p{L}|\d{1,2}\s)/u.test(b) && (afterStop || FUNCTION_WORD.test(a))
  if (LIST_BRACKET.test(b) || !quoted && !asideContinues(a, b) && (!OPEN_BRACKET.test(b) && (LIST_START.test(b) || /^[^\p{L}\p{N}]/u.test(b))) || /^[A-G]\s+\p{Lu}/u.test(b)) return '下段以项目符号、编号、选项字母或引号开头'
  if (LABEL_LINE.test(a) || LABEL_LINE.test(b)) return '通知类分行（Date:/Time: 等）'
  if (LETTER.test(a) || LETTER.test(b)) return '书信格式'
  if (a.length < 12) return '上段太短，像标题或署名'
  // A writing prompt cut in mid-sentence is one paragraph all the same; the page still has to prove it.
  if (!cutInPhrase(a, b) && [a, b].some(text => (text.match(/\p{Script=Han}/gu) ?? []).length > text.length / 4)) return '中文为主（题目要求等）'
  // A one-line title set in body role: every word of four letters or more capitalised.
  const title = text => {
    const long = text.split(/\s+/u).filter(word => /^\p{L}{4,}/u.test(word))
    return long.length >= 2 && long.every(word => /^\p{Lu}/u.test(word)) && text.length < 80
  }
  if (title(a)) return '上段像标题（实词都大写）'
  if (afterStop && title(b)) return '下段像标题（实词都大写）'
  return null
}

function papersDirs(dirs) {
  return dirs.map(dir => existsSync(path.join(dir, 'sealed', 'materialization')) ? path.join(dir, 'sealed') : dir)
    .filter(dir => existsSync(path.join(dir, 'materialization', 'nck1-source-materialization-v1.json')))
}

// The two halves sit on one printed line, the lower one right after the upper: the OCR cut a line.
function sameLine(linesA, linesB) {
  const [a, b] = [linesA.at(-1), linesB[0]]
  return Math.abs(a.y - b.y) < 0.006 && b.x > a.right - 0.005 && b.x - a.right < 0.02
}

// A break after a full stop or a colon looks like a real paragraph end in the text; only the page
// tells (BUB-605). Where paragraphs open indented, a lower half starting at the margin right under a
// full line continues the paragraph. Needs OCR boxes of single lines: a box around a whole paragraph
// hides its first-line indent.
const NEAR = 0.008
const LINE_HEIGHT = 0.03
// The last thing printed is a blank, with or without its full stop.
const endsWithBlank = block => {
  const parts = (block.content ?? []).filter(part => part.kind !== 'text' || !/^\s*[.。]?\s*$/u.test(part.text ?? ''))
  return parts.at(-1)?.kind === 'blank_ref'
}
const stops = block => SENTENCE_END.test(blockText(block).trim()) || /[:：]$/u.test(blockText(block).trim()) || endsWithBlank(block)
function continuesAfterStop(sources, group, upper, lower, frameOf) {
  const [a, b] = [blockText(upper).trim(), blockText(lower).trim()]
  // After a colon only a quotation or a lowercase start runs on; a capital opens a list.
  if (/[:：]$/u.test(a) && !/^[a-z“"]/u.test(b)) return false
  if (a.length < 40 || /^\p{L}[^.!?]{0,24}[:：]/u.test(b) || exclusion(upper, lower, { afterStop: true })) return false
  const [itemA, itemB] = [blockItem(sources, upper), blockItem(sources, lower)]
  if (!itemA || !itemB || [...itemA.observations, ...itemB.observations].some(entry => entry && entry.region.height > LINE_HEIGHT)) return false
  // A block can be tied to the wrong lines of the page; then the boxes say nothing about this break.
  // Two letters of slack: the OCR misreads a first or last letter now and then (「Tt was」).
  const letters = text => text.replace(/[^\p{L}]/gu, '')
  const printed = item => letters(item.observations.filter(Boolean).map(entry => entry.text ?? '').join(''))
  const [endA, startB] = [printed(itemA).slice(-7, -2), printed(itemB).slice(2, 7)]
  if (!endA || !startB || !letters(a).slice(-12).includes(endA) || !letters(b).slice(0, 12).includes(startB)) return false
  const [linesA, linesB] = [visualLines(itemA.observations), visualLines(itemB.observations)]
  const [frameA, frameB] = [frameOf(upper.source), frameOf(lower.source)]
  if (!linesA.length || !linesB.length || !frameA || !(frameB?.indented >= 2)) return false
  // The OCR leaves a blank's underline out of the box: a line ending on one looks shorter.
  const short = endsWithBlank(upper) ? 0.14 : INDENT
  const full = linesA.at(-1).right >= frameA.right - INDENT
  if (linesA.at(-1).right < frameA.right - short || Math.abs(linesB[0].x - frameB.left) > NEAR) return false
  // The upper half opens a paragraph (indented) or is itself a line at the margin, never a list item or a caption.
  const opens = linesA[0].x - frameA.left
  if (opens < INDENT ? Math.abs(opens) > NEAR : opens > 0.1) return false
  // A flush upper half proves nothing by itself: another paragraph of the same passage must open indented,
  // or the passage separates its paragraphs by blank lines instead.
  if (opens < INDENT && !(group.blocks ?? []).some(block => {
    if (block.kind !== 'paragraph' || block.source?.kind !== 'page_region') return false
    const [frame, first] = [frameOf(block.source), visualLines(blockItem(sources, block)?.observations ?? [])[0]]
    return frame && first && first.x - frame.left > INDENT && first.x - frame.left < 0.1 && first.right >= frame.right - 0.03
  })) return false
  const oneShort = linesB.length === 1 && linesB[0].right < frameB.right - 0.03
  // A short sentence of its own may be a heading or a tip (「Listen carefully.」).
  if (oneShort && (!full || (b.length < 40 && !/^[“"]/u.test(b)))) return false
  // One short line without a stop is a heading, a signature or the lead-in of a list.
  if (oneShort && !SENTENCE_END.test(b) && !endsWithBlank(lower)) return false
  if (upper.source.page === lower.source.page) {
    if (!frameA.step || linesB[0].y - linesA.at(-1).y > frameA.step * 1.4) return false
    const page = sources.confirmation.documents.find(document => document.documentId === upper.source.documentId)
      ?.pages.find(entry => entry.page === upper.source.page)
    return page.orderedItems.indexOf(itemB.item) === page.orderedItems.indexOf(itemA.item) + 1
  }
  return pageEdgeItem(sources, upper, itemA.item.itemId, 'last') && pageEdgeItem(sources, lower, itemB.item.itemId, 'first')
}

export function detect(sources) {
  const frames = new Map()
  const frameOf = source => {
    const key = `${source.documentId}\u0000${source.page}`
    if (!frames.has(key)) frames.set(key, pageFrame(sources, source))
    return frames.get(key)
  }
  const found = []
  const rejected = []
  for (const group of sources.materialization.groups ?? []) {
    const blocks = group.blocks ?? []
    for (let index = 1; index < blocks.length; index++) {
      const upper = blocks[index - 1]
      const lower = blocks[index]
      if (upper.kind !== 'paragraph' || lower.kind !== 'paragraph' || upper.role !== 'body' || lower.role !== 'body') continue
      const [sa, sb] = [upper.source, lower.source]
      if (sa?.kind !== 'page_region' || sb?.kind !== 'page_region' || sa.documentId !== sb.documentId
        || (sa.page !== sb.page && sb.page !== sa.page + 1)) continue
      const record = { groupId: group.groupId, family: group.family, page: sa.page, blockIds: [upper.blockId, lower.blockId],
        upperTail: blockText(upper).trim().slice(-60), lowerHead: blockText(lower).trim().slice(0, 60) }
      if (stops(upper) && continuesAfterStop(sources, group, upper, lower, frameOf)) {
        found.push({ ...record, kind: sa.page === sb.page ? 'same-page' : 'cross-page', afterStop: true, lowerCapital: false,
          merged: `${blockText(upper).trim()} ${blockText(lower).trim()}` })
        continue
      }
      if (sa.page === sb.page) {
        const [itemA, itemB] = [blockItem(sources, upper), blockItem(sources, lower)]
        const [linesA, linesB] = [visualLines(itemA?.observations ?? []), visualLines(itemB?.observations ?? [])]
        if (linesA.length && linesB.length && sameLine(linesA, linesB) && !/^\p{Lu}/u.test(blockText(lower).trim()) && !exclusion(upper, lower, { afterStop: true })) {
          found.push({ ...record, kind: 'same-page', sameLine: true, lowerCapital: false, merged: `${blockText(upper).trim()} ${blockText(lower).trim()}` })
          continue
        }
      }
      const why = exclusion(upper, lower)
      if (why) { if (!SENTENCE_END.test(blockText(upper).trim())) rejected.push({ ...record, reason: why }); continue }
      if (sb.page !== sa.page) {
        // Across a page break the existing S1 relation applies; its own verifier decides.
        const tail = blockText(upper).trim().split(/\s+/u).slice(-3).join(' ')
        const head = blockText(lower).trim().split(/\s+/u).slice(0, 3).join(' ')
        const verdict = verifyParagraphJoin(sources, { excerpt: `${tail}⏎${head}` })
        if (!verdict.groupId) rejected.push({ ...record, kind: 'cross-page', reason: `跨页：${verdict.reason}` })
        else found.push({ ...record, kind: 'cross-page', proof: verdict.reason, lowerCapital: /^\p{Lu}/u.test(blockText(lower).trim()),
          merged: `${blockText(upper).trim()} ${blockText(lower).trim()}` })
        continue
      }
      const [itemA, itemB] = [blockItem(sources, upper), blockItem(sources, lower)]
      if (!itemA || !itemB) { rejected.push({ ...record, reason: '找不到 OCR 条目' }); continue }
      const page = sources.confirmation.documents.find(document => document.documentId === sa.documentId)
        ?.pages.find(entry => entry.page === sa.page)
      const items = page?.orderedItems ?? []
      if (items.indexOf(itemB.item) !== items.indexOf(itemA.item) + 1) { rejected.push({ ...record, reason: 'OCR 条目不相邻' }); continue }
      const linesA = visualLines(itemA.observations)
      const linesB = visualLines(itemB.observations)
      if (!linesA.length || !linesB.length) { rejected.push({ ...record, reason: '没有行框' }); continue }
      // Paragraph left margin: the upper paragraph's continuation lines, else its only line.
      // A bullet's own text hangs right of the mark: a single bullet line takes the lower half's left edge.
      const hanging = linesA.length === 1 && BULLET.test(blockText(upper).trim())
        && linesB[0].x > linesA[0].x && linesB[0].x - linesA[0].x < 0.05
      const margin = hanging ? linesB[0].x : linesA.length > 1 ? Math.min(...linesA.slice(1).map(line => line.x)) : linesA[0].x
      // A colon or a bullet may end on a short line; two short lines prove nothing without the page's column.
      const colon = /[:：]$/u.test(blockText(upper).trim())
      const aside = asideContinues(blockText(upper).trim(), blockText(lower).trim())
      const frame = frameOf(sa)
      if ((colon || hanging || aside) && !frame) { rejected.push({ ...record, reason: '量不出这一页的右边界' }); continue }
      const right = Math.max(...(colon || hanging || aside ? [frame.right] : []), ...linesA.map(line => line.right), ...linesB.slice(0, -1).map(line => line.right), linesB[0].right)
      if (linesB.length > 1 && linesB[0].x - Math.min(...linesB.slice(1).map(line => line.x)) > INDENT) {
        rejected.push({ ...record, reason: '下段首行缩进' }); continue
      }
      if (linesB[0].x - margin > INDENT) { rejected.push({ ...record, reason: '下段首行比上段左边界靠右' }); continue }
      const last = linesA.at(-1)
      const fill = (last.right - margin) / Math.max(1e-6, right - margin)
      // A figure opens a table row or a crossword clue as easily as it continues a sentence.
      const capital = /^[\p{Lu}\d]/u.test(blockText(lower).trim()) && !startsWithBlank(lower) && !FUNCTION_WORD.test(blockText(upper).trim())
      // Text beside a picture is narrower than the lines under it: the upper half's own lines tell.
      const ownFull = linesA.length > 1 && !capital && last.right >= Math.max(...linesA.map(line => line.right)) - 0.02
      if ((fill < FULL && !ownFull) || ((capital || colon || hanging || aside) && fill < 0.95)) {
        rejected.push({ ...record, reason: `上段末行只写到 ${Math.round(fill * 100)}%${capital ? '（下段大写开头要 95%）' : ''}` }); continue
      }
      // The upper half opens indented and the lower one sits at the page's margin: not a new paragraph.
      const flush = Boolean(frame?.indented && linesA[0].x - linesB[0].x > INDENT && linesA[0].x - linesB[0].x < 0.1
        && Math.abs(linesB[0].x - frame.left) <= INDENT && last.right >= frame.right - 0.03)
      found.push({ ...record, kind: 'same-page', fill: Math.round(fill * 100), lowerCapital: capital, flush,
        merged: `${blockText(upper).trim()} ${blockText(lower).trim()}` })
    }
  }
  // A capital continuation is only trusted on a page that shows the hard-wrap pattern elsewhere
  // (three lowercase continuations): a list, a poem or a price table capitalises every line.
  const lowerOnPage = new Map()
  for (const entry of found) if (entry.kind === 'same-page' && !entry.lowerCapital && !entry.afterStop && !entry.sameLine) lowerOnPage.set(entry.page, (lowerOnPage.get(entry.page) ?? 0) + 1)
  const kept = found.filter(entry => {
    if (entry.kind === 'cross-page' || !entry.lowerCapital || entry.flush || (lowerOnPage.get(entry.page) ?? 0) >= 3) return true
    rejected.push({ ...entry, reason: '下段大写开头，且这一页没有其他硬换行' })
    return false
  })
  return { found: kept, rejected }
}

// Consecutive candidates sharing a block form one paragraph split over several lines.
export function chains(found) {
  const out = []
  for (const entry of found) {
    const open = out.find(chain => chain.at(-1) === entry.blockIds[0])
    if (open) open.push(entry.blockIds[1]); else out.push([...entry.blockIds])
  }
  return out.map(chain => chain.length)
}

/**
 * Walk rows (S2.line-wrap-split) for every hard line wrap the detector proves in one local copy of
 * the paper's sealed source (a directory with materialization/), minus breaks an earlier
 * paragraph-join review overlay in that directory already joined. Fable 2026-12-19 (BUB-537): every
 * first walk after a soft publication runs this, so a paper split line by line is repaired even when
 * the page shows no lowercase continuation for S1 to see.
 */
export function lineWrapWalkRows(dir) {
  const m = path.join(dir, 'materialization')
  const read = name => readJson(path.join(m, name))
  const overlay = path.join(dir, 'paragraph-join-review-v1.json')
  return lineWrapRows({ materialization: read('nck1-source-materialization-v1.json'),
    evidence: read('nck1-ocr-source-evidence-v1.json'), confirmation: read('nck1-ocr-source-confirmation-v1.json') },
  existsSync(overlay) ? readJson(overlay).joins ?? [] : [])
}

export function lineWrapRows(sources, joins = []) {
  const { found } = detect(sources)
  const joined = new Set(joins.flatMap(join => join.fragments.slice(1)
    .map((fragment, index) => `${join.fragments[index].blockId}\u0000${fragment.blockId}`)))
  const words = (text, side) => { const list = text.trim().split(/\s+/u); return (side === 'end' ? list.slice(-4) : list.slice(0, 4)).join(' ') }
  return found.filter(entry => !joined.has(entry.blockIds.join('\u0000'))).map(entry => ({
    ruleId: 'S2.line-wrap-split', level: 'candidate', source: '源稿',
    excerpt: `${words(entry.upperTail, 'end')}⏎${words(entry.lowerHead, 'start')}`,
    detail: { groupId: entry.groupId, blockIds: entry.blockIds, kind: entry.kind },
  }))
}

async function main() {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { out: { type: 'string' } } })
  const report = []
  for (const dir of papersDirs(positionals)) {
    const m = path.join(dir, 'materialization')
    const materialization = readJson(path.join(m, 'nck1-source-materialization-v1.json'))
    const evidence = readJson(path.join(m, 'nck1-ocr-source-evidence-v1.json'))
    const confirmation = readJson(path.join(m, 'nck1-ocr-source-confirmation-v1.json'))
    const { found, rejected } = detect({ materialization, evidence, confirmation })
    if (report.some(entry => entry.paperId === materialization.paperId)) continue
    report.push({ paperId: materialization.paperId, found, rejected, chains: chains(found) })
  }
  const summary = { papers: report.length, withCandidates: report.filter(entry => entry.found.length).length,
    candidates: report.reduce((sum, entry) => sum + entry.found.length, 0),
    paragraphs: report.reduce((sum, entry) => sum + entry.chains.length, 0), longestChain: Math.max(0, ...report.flatMap(entry => entry.chains)) }
  if (values.out) writeFileSync(values.out, `${JSON.stringify({ summary, report }, null, 2)}\n`)
  console.log(JSON.stringify(summary))
}

if (import.meta.url === `file://${process.argv[1]}`) await main()
