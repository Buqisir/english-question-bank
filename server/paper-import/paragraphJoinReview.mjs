// ADR-0031: paragraph-join review overlay. A reviewed list of OCR-split body
// paragraphs that the Canonical, the analysis projection and the frozen PDFs
// all read as joined, for any materialization version. The materialization
// bytes never change; this file binds them, the OCR evidence and the
// confirmation by digest, and one bad join rejects the whole file.
// Writers: only repair-from-walk S1/S2 (ADR-0031). The layout judgement (indent,
// line fill, list/title exclusions) lives there; this module checks structure only.
import { digestJson, exactKeys, sha256 } from '../../shared/paper-canonical/stable.mjs'
import { paragraphJoinSourceLocator } from '../../shared/paper-canonical/crossPageParagraphJoin.mjs'

export const PARAGRAPH_JOIN_REVIEW_FILE = 'paragraph-join-review-v1.json'
export const PARAGRAPH_JOIN_REVIEW_SCHEMA_VERSION = 'paragraph-join-review-v1'
export const PARAGRAPH_JOIN_REVIEW_INPUT_KEY = 'paragraph_join_review'

const textDecoder = new TextDecoder()
const nonempty = value => typeof value === 'string' && value.trim().length > 0
const digest = value => /^sha256:[a-f0-9]{64}$/u.test(value || '')
const same = (a, b) => digestJson(a) === digestJson(b)

// Every rejection names the join, the fragment and the rule it broke, so the
// repair tool (and a person) can find the exact place without re-running.
function rejection(rule, message, { joinId = null, fragment = null } = {}) {
  const where = [joinId && `join ${joinId}`, fragment && `fragment ${fragment.index + 1} (${fragment.blockId ?? '?'})`]
    .filter(Boolean).join(' ')
  return Object.assign(new Error(`Paragraph join review${where ? ` ${where}` : ''}: rule ${rule}: ${message}`),
    { code: 'PARAGRAPH_JOIN_REVIEW_INVALID', rule, joinId, fragmentIndex: fragment?.index ?? null })
}

function parse(bytes) {
  try { return JSON.parse(textDecoder.decode(bytes)) } catch { return null }
}

export function parseParagraphJoinReview(bytes) {
  const review = parse(bytes)
  if (!review) throw rejection('R1.json', 'file is not readable JSON')
  return review
}

/**
 * Whether the Canonical reader applies the joins a materialization carries itself. Version 2
 * confirmations have them read only for materializations v12 and v16; two sealed papers (v14, v15) carry
 * joins that were never applied, and reading them now would change those sealed Candidates (BUB-682).
 * A review join can still join such halves.
 */
export const readsMaterialJoins = (materialization, confirmation) =>
  confirmation?.schemaVersion !== 'nck1-ocr-source-confirmation-v2'
  || ['nck1-source-materialization-v12', 'nck1-source-materialization-v16'].includes(materialization.schemaVersion)

// The joins a materialization carries itself, in the shared shape.
function materialJoins(materialization, confirmation) {
  if (!readsMaterialJoins(materialization, confirmation)) return []
  return (materialization.paragraphJoins ?? []).map(join => ({
    joinId: join.joinId, groupId: join.groupId, origin: 'materialization', kind: 'cross_page',
    fragments: join.fragments.map(({ blockId, source }) => ({ blockId, source })),
  }))
}

function flatBlocks(blocks) {
  return blocks.flatMap(block => block.kind === 'framed_columns'
    ? block.columns.flatMap(column => flatBlocks(column.blocks)) : [block])
}

// Every region some content was read from: body blocks (nested ones too), question stems with
// their options, writing tasks and section instructions. An OCR item whose centre falls inside one
// of them is content, whatever its own locator looks like.
function consumedRegions(materialization) {
  const regions = []
  const take = source => { if (source?.kind === 'page_region' && source.region) regions.push(source) }
  for (const group of materialization.groups ?? []) {
    for (const block of flatBlocks(group.blocks ?? [])) take(block.source)
    for (const question of group.questions ?? []) take(question.source)
    take(group.writingTask?.source)
  }
  for (const instruction of materialization.sourcePresentation?.instructions ?? []) take(instruction.source)
  return regions
}

function insideAny(regions, locator) {
  const { documentId, page, region } = locator
  const cx = region.x + region.width / 2
  const cy = region.y + region.height / 2
  return regions.some(entry => entry.documentId === documentId && entry.page === page
    && cx >= entry.region.x && cx <= entry.region.x + entry.region.width
    && cy >= entry.region.y && cy <= entry.region.y + entry.region.height)
}

/**
 * Verify the overlay against the exact bytes it binds. `materialization` is the
 * parsed original (before spelling review): ownership and source regions come
 * from it, never from an editorial projection. Returns joins in the shared
 * shape: { joinId, groupId, origin: 'review', kind, fragments: [{ blockId, itemId, source }] }.
 */
export function verifyParagraphJoinReview({ reviewBytes, materializationBytes, materialization, ocrSourceBytes }) {
  const review = parseParagraphJoinReview(reviewBytes)
  if (!exactKeys(review, ['schemaVersion', 'paperId', 'materializationSha256', 'evidenceDigest', 'confirmationSha256', 'reviewedBy', 'joins'])
    || review.schemaVersion !== PARAGRAPH_JOIN_REVIEW_SCHEMA_VERSION
    || review.reviewedBy !== 'import_agent'
    || ![review.materializationSha256, review.evidenceDigest, review.confirmationSha256].every(digest)
    || !Array.isArray(review.joins) || !review.joins.length) {
    throw rejection('R2.envelope', 'closed envelope (schemaVersion, paperId, three digests, reviewedBy import_agent, nonempty joins) is invalid')
  }
  if (review.paperId !== materialization.paperId) throw rejection('R3.paper', `paperId ${review.paperId} is not ${materialization.paperId}`)
  if (review.materializationSha256 !== sha256(materializationBytes)) throw rejection('R3.materialization', 'materialization bytes changed since review')
  if (!ocrSourceBytes) throw rejection('R3.ocr', 'requires the sealed OCR evidence and confirmation')
  const evidence = parse(ocrSourceBytes.evidenceBytes)
  const confirmation = parse(ocrSourceBytes.confirmationBytes)
  if (!evidence || !confirmation || confirmation.confirmed !== true
    || evidence.paperId !== materialization.paperId || confirmation.paperId !== materialization.paperId) {
    throw rejection('R3.ocr', 'OCR evidence or confirmation is unreadable, unconfirmed or for another paper')
  }
  if (review.evidenceDigest !== evidence.evidenceDigest || review.evidenceDigest !== confirmation.evidenceDigest) {
    throw rejection('R3.evidence', 'OCR evidence digest changed since review')
  }
  if (review.confirmationSha256 !== sha256(ocrSourceBytes.confirmationBytes)) {
    throw rejection('R3.confirmation', 'OCR confirmation bytes changed since review')
  }
  const owned = new Map()
  for (const join of materialJoins(materialization, confirmation)) {
    for (const fragment of join.fragments) owned.set(fragment.blockId, `materialization join ${join.joinId}`)
  }
  const consumed = consumedRegions(materialization)
  const ids = new Set()
  return review.joins.map(join => {
    const joinId = join?.joinId
    const fail = (rule, message, fragment) => { throw rejection(rule, message, { joinId: nonempty(joinId) ? joinId : '?', fragment }) }
    const hyphenKeys = Object.hasOwn(join ?? {}, 'noSpaceBefore') ? ['noSpaceBefore'] : []
    if (!exactKeys(join, ['joinId', 'groupId', 'kind', 'fragments', 'reason', ...hyphenKeys])
      || !/^[a-z0-9][a-z0-9:._-]*$/u.test(joinId ?? '') || !nonempty(join.groupId) || !nonempty(join.reason)
      || !['cross_page', 'same_page'].includes(join.kind)
      || !Array.isArray(join.fragments) || join.fragments.length < 2) {
      fail('J1.shape', 'closed join (joinId, groupId, kind cross_page|same_page, at least two fragments, reason) is invalid')
    }
    // Optional (BUB-537): fragment indexes whose break is a line-end hyphen; no space goes there.
    if (hyphenKeys.length && (!Array.isArray(join.noSpaceBefore) || !join.noSpaceBefore.length
      || join.noSpaceBefore.some((index, at) => !Number.isInteger(index) || index < 1 || index >= join.fragments.length
        || (at && index <= join.noSpaceBefore[at - 1])))) {
      fail('J4.hyphen', 'noSpaceBefore must list ascending fragment indexes after the first')
    }
    if (ids.has(joinId)) fail('J2.unique', 'joinId repeats')
    ids.add(joinId)
    const groups = (materialization.groups ?? []).filter(group => group.groupId === join.groupId)
    if (groups.length !== 1) fail('J3.group', `group ${join.groupId} does not exist exactly once`)
    const [group] = groups
    const fragments = join.fragments.map((fragment, index) => {
      const at = { index, blockId: fragment?.blockId }
      if (!exactKeys(fragment, ['blockId', 'itemId']) || !nonempty(fragment.blockId) || !nonempty(fragment.itemId)) {
        fail('F1.shape', 'fragment must be exactly { blockId, itemId }', at)
      }
      if (owned.has(fragment.blockId)) fail('F2.owned', `block is already joined by ${owned.get(fragment.blockId)}`, at)
      owned.set(fragment.blockId, `review join ${joinId}`)
      const position = group.blocks.findIndex(block => block.blockId === fragment.blockId)
      const block = group.blocks[position]
      if (!block) fail('F3.block', 'block is not a top-level block of the group', at)
      if (block.kind !== 'paragraph' || block.role !== 'body') fail('F4.body', 'only body paragraphs join', at)
      // Text runs and cloze / grammar-fill blanks only (BUB-537): a blank moves into the kept
      // paragraph unchanged, so its number, order and answer stay as they were.
      if (!plainParagraphContent(block.content)) fail('F5.plain', 'paragraph must be text runs and blanks only (no marks or figures)', at)
      if (block.source?.kind !== 'page_region') fail('F6.source', 'paragraph has no page region source', at)
      const { documentId, page } = block.source
      const confirmedPage = confirmation.documents?.filter(document => document.documentId === documentId)
        .flatMap(document => document.pages.filter(entry => entry.page === page)) ?? []
      const observedPage = evidence.documents?.filter(document => document.documentId === documentId)
        .flatMap(document => document.pages.filter(entry => entry.page === page)) ?? []
      if (confirmedPage.length !== 1 || observedPage.length !== 1) fail('F6.source', `source page ${documentId}:${page} is missing or ambiguous`, at)
      const items = confirmedPage[0].orderedItems.filter(item => item.itemId === fragment.itemId)
      if (items.length !== 1) fail('F7.item', `OCR item ${fragment.itemId} is not on page ${page}`, at)
      let locator
      try { locator = paragraphJoinSourceLocator(documentId, page, items[0], observedPage[0].observations) } catch {
        fail('F7.item', `OCR item ${fragment.itemId} has missing observations`, at)
      }
      if (!same(locator, block.source)) fail('F8.region', `OCR item ${fragment.itemId} is not the region this paragraph was read from`, at)
      if (confirmedPage[0].visualClassifications?.some(visual => visual.classification !== 'furniture'
        && visual.itemIds?.includes(fragment.itemId))) fail('F9.visual', 'OCR item is owned by a visual or table', at)
      return { blockId: block.blockId, itemId: fragment.itemId, source: structuredClone(block.source),
        position, page: confirmedPage[0], itemIndex: confirmedPage[0].orderedItems.indexOf(items[0]), at }
    })
    for (let index = 1; index < fragments.length; index += 1) {
      const upper = fragments[index - 1], lower = fragments[index]
      if (lower.position !== upper.position + 1) fail('A1.adjacent', 'paragraphs are not next to each other in the group', lower.at)
      if (lower.source.documentId !== upper.source.documentId) fail('A2.document', 'paragraphs come from different documents', lower.at)
      // Between the two halves the OCR stream may hold only items no paragraph,
      // table or figure was read from (running heads, page numbers).
      const between = (page, from, to) => page.orderedItems.slice(from, to)
      const stray = lower.source.page === upper.source.page
        ? between(upper.page, upper.itemIndex + 1, lower.itemIndex)
        : [...between(upper.page, upper.itemIndex + 1), ...between(lower.page, 0, lower.itemIndex)]
      if (lower.source.page === upper.source.page ? lower.itemIndex <= upper.itemIndex : lower.source.page !== upper.source.page + 1) {
        fail('A3.order', 'halves must be in reading order on one page or on consecutive pages', lower.at)
      }
      if (join.kind === 'same_page' && lower.source.page !== upper.source.page) {
        fail('A4.kind', 'a same_page join crosses a page', lower.at)
      }
      for (const item of stray) {
        const pageOf = upper.page.orderedItems.includes(item) ? upper : lower
        const observed = evidence.documents.find(document => document.documentId === upper.source.documentId)
          .pages.find(entry => entry.page === pageOf.source.page)
        let locator = null
        try { locator = paragraphJoinSourceLocator(upper.source.documentId, pageOf.source.page, item, observed.observations) } catch { /* unlocatable furniture */ }
        if (locator && insideAny(consumed, locator)) fail('A5.between', `OCR item ${item.itemId} between the halves is content`, lower.at)
      }
    }
    if (join.kind === 'cross_page' && fragments.every(fragment => fragment.source.page === fragments[0].source.page)) {
      fail('A4.kind', 'a cross_page join never crosses a page', fragments.at(-1).at)
    }
    return {
      joinId, groupId: join.groupId, origin: 'review', kind: join.kind, reason: join.reason,
      ...(hyphenKeys.length ? { noSpaceBefore: [...join.noSpaceBefore] } : {}),
      fragments: fragments.map(({ blockId, itemId, source }) => ({ blockId, itemId, source })),
    }
  })
}

// Text runs (some text that is not only whitespace) and blank references, nothing else.
function plainParagraphContent(content) {
  return Array.isArray(content) && content.length > 0
    && content.every(part => (part?.kind === 'text' && typeof part.text === 'string')
      || (part?.kind === 'blank_ref' && nonempty(part.blankId)))
    && content.some(part => part.kind === 'text' && nonempty(part.text))
}

/**
 * Whether two halves need a space between them: not when one side already has whitespace at the
 * break, and not at a break the review marks as a line-end hyphen (「AI- ⏎ generated」 →
 * 「AI-generated」; the hyphen always stays, Fable 2026-12-19, BUB-537). The repair tool computes
 * lecture offsets with this same rule.
 */
export function needsJoinSpace(leftText, rightText, { hyphen = false } = {}) {
  if (/\s$/u.test(leftText) || /^\s/u.test(rightText)) return false
  return !hyphen
}

/** A line-end hyphen break: a letter and a hyphen, then a lowercase word. */
export const isHyphenBreak = (leftText, rightText) => /\p{L}-$/u.test(leftText) && /^\p{Ll}/u.test(rightText)
// The breaks noSpaceBefore may mark: a line-end hyphen, a Chinese gloss cut between two characters
// (「(制 ⏎ 造商)」) and a dash set tight against its word (「lovers— ⏎ just」) (BUB-605).
export const isTightBreak = (leftText, rightText) => isHyphenBreak(leftText, rightText)
  || (/\p{Script=Han}$/u.test(leftText) && /^\p{Script=Han}/u.test(rightText))
  || (/\p{L}—$/u.test(leftText) && /^\p{L}/u.test(rightText))

const blankIdsOf = inlines => inlines.filter(inline => inline.kind === 'blank_ref').map(inline => inline.blankId)
// The text at a join boundary, as the analysis text reads it: empty text runs are skipped, and a
// blank (an underline, never whitespace) reads as no text.
function boundaryText(inlines, side) {
  for (const inline of side === 'end' ? [...inlines].reverse() : inlines) {
    if (inline.kind !== 'text') return ''
    if (inline.text) return inline.text
  }
  return ''
}

/** The one join list every reader uses: the materialization's own where they are applied, then the review's. */
export function effectiveParagraphJoins(materialization, reviewJoins = [], confirmation = null) {
  return [...materialJoins(materialization, confirmation), ...reviewJoins]
}

// A writing prompt's situation, content requirements and word count name the paragraph they were read
// from. The joined paragraph keeps the inlines, so those refs follow to it.
export function moveWritingRefs(variant, from, to) {
  const refs = variant.promptBlockRefs ?? variant.materialBlockRefs
  if (refs.includes(from)) refs.splice(refs.indexOf(from), 1)
  for (const ref of [
    ...Object.values(variant.situation ?? {}),
    ...(variant.contentRequirements ?? []).map(requirement => requirement.contentRef),
    variant.wordCountRuling?.sourceRef,
  ]) if (ref?.blockId === from) ref.blockId = to
}

/**
 * Join reviewed paragraphs in the derived semantic source. Runs after every
 * per-paragraph pass (emphasis, notes) so those still see the original blocks.
 * The kept block is the first fragment; later fragments' inlines move into it
 * unchanged, separated by one space, and their source refs move with them.
 */
export function applyReviewedParagraphJoins(source, joins) {
  for (const join of joins) {
    const fail = (rule, message, index) => {
      throw rejection(rule, message, { joinId: join.joinId, fragment: { index, blockId: join.fragments[index]?.blockId } })
    }
    const group = source.groups.find(entry => entry.groupId === join.groupId)
    if (!group) fail('C1.group', 'group is missing from the derived source', 0)
    const blocks = group.content.blocks
    const start = blocks.findIndex(block => block.nodeId === join.fragments[0].blockId)
    const parts = join.fragments.map((fragment, index) => {
      const block = blocks[start + index]
      if (start < 0 || block?.nodeId !== fragment.blockId || block.kind !== 'paragraph') {
        fail('C2.adjacent', 'derived paragraph is missing or no longer next to the previous half', index)
      }
      if (!block.inlines.length || block.inlines.some(inline => inline.kind !== 'text' && inline.kind !== 'blank_ref')
        || !block.inlines.some(inline => inline.kind === 'text')) {
        fail('C3.plain', 'derived paragraph is not text runs and blanks', index)
      }
      return block
    })
    const [kept, ...rest] = parts
    const groupBlanks = () => blocks.flatMap(block => (block.kind === 'paragraph' ? blankIdsOf(block.inlines ?? []) : []))
    const blanksBefore = groupBlanks()
    const refsOf = block => group.sourceSpanRefsByTarget[`content_node:${block.nodeId}`] ?? []
    const keptRefs = [...new Set(parts.flatMap(refsOf))]
    rest.forEach((block, offset) => {
      const leftText = boundaryText(kept.inlines, 'end')
      const rightText = boundaryText(block.inlines, 'start')
      const hyphen = join.noSpaceBefore?.includes(offset + 1) ?? false
      if (hyphen && !isTightBreak(leftText, rightText)) fail('C7.hyphen', 'a no-space break is not a line-end hyphen, a cut Chinese word or a tight dash', offset + 1)
      if (needsJoinSpace(leftText, rightText, { hyphen })) {
        const separator = { kind: 'text', nodeId: `text:paragraph-join:${join.joinId}:separator:${offset + 1}`, text: ' ' }
        const neighbourRefs = [...new Set([
          ...(group.sourceSpanRefsByTarget[`content_node:${kept.inlines.at(-1).nodeId}`] ?? []),
          ...(group.sourceSpanRefsByTarget[`content_node:${block.inlines[0].nodeId}`] ?? []),
        ])]
        if (neighbourRefs.length) group.sourceSpanRefsByTarget[`content_node:${separator.nodeId}`] = neighbourRefs
        kept.inlines.push(separator)
      }
      kept.inlines.push(...block.inlines)
      delete group.sourceSpanRefsByTarget[`content_node:${block.nodeId}`]
    })
    if (keptRefs.length) group.sourceSpanRefsByTarget[`content_node:${kept.nodeId}`] = keptRefs
    blocks.splice(start + 1, rest.length)
    // Every blank of the group's paragraphs survives the join, once, in the same order (BUB-537).
    if (JSON.stringify(groupBlanks()) !== JSON.stringify(blanksBefore)) fail('C6.blanks', 'blanks changed number or order in the join', 0)
    const { variant } = group
    const writingRefs = variant?.promptBlockRefs ?? variant?.materialBlockRefs
    if (writingRefs) {
      const inside = parts.map(block => writingRefs.includes(block.nodeId))
      if (inside.some(value => value !== inside[0])) fail('C4.writing', 'halves straddle the writing prompt and response', 0)
      if (inside[0]) for (const block of rest) moveWritingRefs(variant, block.nodeId, kept.nodeId)
    }
    // Nothing else in the group may still point at a dropped block.
    const remaining = JSON.stringify(group)
    rest.forEach((block, offset) => {
      if (remaining.includes(`"${block.nodeId}"`)) fail('C5.dangling', 'something in the group still refers to this half', offset + 1)
    })
  }
}
