import { digestJson, sha256 } from '../../shared/paper-canonical/stable.mjs'
import { resolveCrossPageParagraphJoins, paragraphFragmentText, paragraphJoinSourceLocator,
  CROSS_PAGE_PARAGRAPH_JOIN_VERSION_V2 } from '../../shared/paper-canonical/crossPageParagraphJoin.mjs'
import { resolveWritingGivenBlocks, validateNck1ProducerGroups } from '../../shared/paper-canonical/nck1SourceMaterialization.mjs'
import { nck1CrossPageJoinV2AuthorityRef, nck1CrossPageProducerIssueAuthorityRef, nck1PrintedVocabularyNotesAuthorityRef, nck1MultipleWritingNoticesAuthorityRef, nck1InImageOptionLabelsV2AuthorityRef, resolveCanonicalAuthority } from '../../shared/paper-canonical/authority.mjs'
import { parseOfficialAnswers } from './nck1DocxMaterializationProducer.mjs'

const same = (a, b) => digestJson(a) === digestJson(b)
const flatten = blocks => blocks.flatMap(block => block.kind === 'framed_columns'
  ? block.columns.flatMap(column => flatten(column.blocks)) : [block])

// The producer reports a region, not a character offset. Only resolve the
// demonstrated sentence-final age construction when it has a single possible
// occurrence and no explicit answer claim or numbered line in the same item.
function hasInlineAge(text, number) {
  const normalized = text.normalize('NFKC')
  if (/^\s*\d+\s*[.、]|【\s*答案\s*】|答案\s*[:：]|\banswer\s*:/imu.test(normalized)) return false
  const matches = [...normalized.matchAll(new RegExp(`${number}\\s*[.、]`, 'gu'))]
  if (matches.length !== 1) return false
  const { index } = matches[0]
  return /\buntil[ \t]+$/iu.test(normalized.slice(0, index))
    && /^\.(?:[ \t]+[A-Z]|$)/u.test(normalized.slice(index + String(number).length))
}

function hasIndependentKey(items, key) {
  if (!Array.isArray(items)) return false
  const matches = items.filter(item => item?.sourceIndex && same(item.sourceIndex, key.authority))
  if (matches.length !== 1 || matches[0].kind !== 'paragraph' || matches[0].materializedMedia
    || typeof matches[0].text !== 'string' || !/^\s*\d{1,2}\s*[.．、]/u.test(matches[0].text)) return false
  const issues = []
  const parsed = parseOfficialAnswers(matches, key.authority.documentId, issues).get(key.canonicalNumber)
  return issues.length === 0 && parsed?.value === key.value && same(parsed.authority, key.authority)
}

// The reviewed Hunan explanations for 56–64 span 23 OCR paragraphs.
// Bind every continuation to its source PDF, up to the following numbered
// heading. Unknown prose (including an inserted or appended answer) cannot
// inherit that review by sharing a first line.
function reviewedHunanExplanation(body, item, answerDocument) {
  if (answerDocument.sha256 !== 'sha256:9cd67088c5ff5ed7dfe9788a74a2ba5ad2fcdba6025576f8c4da8e2307e62ebd') return false
  const start = body.findIndex(entry => entry.text?.startsWith('56. when 考查非限制性定语从句。'))
  const end = start + 23
  if (start < 0 || !body[end]?.text?.startsWith('65. ')) return false
  const paragraphs = body.slice(start, end)
  return paragraphs.includes(item) && paragraphs.every(entry => entry.kind === 'paragraph' && !entry.materializedMedia)
    && digestJson(paragraphs.map(entry => entry.text)) === 'sha256:4c52c7aa19b40e463ce1089067ef1a5b48e600a9a4399b34c6663042b9223524'
}

function scopedProducerIssue(issue, materialization, relation, evidence, confirmation, resolved, expected, listeningProof) {
  if (!issue || typeof issue !== 'object' || Array.isArray(issue)
    || Object.keys(issue).sort().join(',') !== 'code,message,path,source'
    || typeof issue.message !== 'string') return false
  const answer = materialization.documents.filter(document => !document.renditionOf && document.role === 'official_answers')
  const questions = materialization.documents.filter(document => !document.renditionOf && document.role === 'question_source')
  if (answer.length !== 1 || questions.length !== 1 || answer[0].documentId === questions[0].documentId
    || relation.join.fragments.some(fragment => fragment.source.documentId !== questions[0].documentId)) return false
  const src = issue.source
  if (!src || typeof src !== 'object' || Array.isArray(src)) return false
  const keys = Object.keys(src).sort().join(',')
  if (issue.code === 'NCK1_OCR_WRITING_SKELETON_AMBIGUOUS') {
    if (issue.path !== 'groups.writing.application.writingTask.givenSkeleton'
      || keys !== 'documentId' || src.documentId !== questions[0].documentId) return false
    const group = materialization.groups.find(group => group.slotId === 'writing.application')
    const replay = expected.groups.find(owner => owner.slotId === 'writing.application')
    if (!group?.writingTask?.givenBlockRefs || !replay || replay.groupId !== group.groupId
      || replay.family !== 'application-writing' || group.family !== replay.family) return false
    // The issue names the entire response run. Recover its extent from the
    // producer, so a declaration covering only a suffix cannot clear it.
    const givens = resolveWritingGivenBlocks(group.blocks, group.writingTask, group.family)
    const sourceGivens = resolveWritingGivenBlocks(replay.blocks, replay.writingTask, replay.family)
    return !!givens?.length && same(givens, sourceGivens) && givens.every(({ source }) =>
      source.kind === 'page_region' && source.documentId === src.documentId
      && relation.join.fragments.every(({ source: fragment }) => {
        const a = fragment.region, b = source.region
        return fragment.page !== source.page || a.x + a.width <= b.x || b.x + b.width <= a.x
          || a.y + a.height <= b.y || b.y + b.height <= a.y
      }))
  }
  if (src.documentId !== answer[0].documentId) return false
  if (keys !== 'documentId' && keys !== 'documentId,page,region') return false
  if (keys !== 'documentId') {
    const region = src.region
    if (!Number.isInteger(src.page) || src.page < 1 || src.page > answer[0].pageCount
      || !region || Object.keys(region).sort().join(',') !== 'height,width,x,y'
      || !['x', 'y', 'width', 'height'].every(key => Number.isFinite(region[key]))
      || region.x < 0 || region.y < 0 || region.width <= 0 || region.height <= 0
      || region.x + region.width > 1 || region.y + region.height > 1
      || evidence.documents.filter(d => d.documentId === src.documentId).flatMap(d => d.pages.filter(p => p.page === src.page)).length !== 1
      || confirmation.documents.filter(d => d.documentId === src.documentId).flatMap(d => d.pages.filter(p => p.page === src.page)).length !== 1
      || !(resolved.structures.get(src.documentId)?.body || []).some(item => item.sourceIndex?.page === src.page && same(item.sourceIndex.region, region))) return false
  }
  if (issue.code === 'NCK1_ANSWER_VALUE_BOUNDARY_AMBIGUOUS' && keys === 'documentId,page,region') {
    const number = /^answers\.(5[6-9]|6[0-5])$/u.exec(issue.path)?.[1]
    if (!number || !Array.isArray(expected.answers) || !Array.isArray(materialization.answers)) return false
    const locator = { kind: 'page_region', ...src }
    const body = resolved.structures.get(src.documentId).body
    const items = body.filter(item => item.sourceIndex && same(item.sourceIndex, locator))
    if (items.length !== 1 || items[0].kind !== 'paragraph' || items[0].materializedMedia
      || typeof items[0].text !== 'string' || !items[0].text.trim()) return false
    const claims = materialization.answers.filter(entry => entry?.canonicalNumber === Number(number))
    const keysForNumber = expected.answers.filter(entry => entry?.canonicalNumber === Number(number))
    if (claims.length !== 1 || keysForNumber.length > 1) return false
    const claimed = claims[0]
    const key = keysForNumber[0]
    if (claimed.authority?.kind !== 'page_region' || claimed.authority.documentId !== src.documentId
      || !Number.isInteger(claimed.authority.page) || claimed.authority.page < 1) return false
    if (key && (key.authority?.page !== claimed.authority.page || !same(key, claimed))) return false
    // The printed grammar explanation follows the whole numbered answer on the same line.
    const row = /^(\d{2})\.[ \t]+((?:to )?[a-z]+)[ \t]+考查(?:with)?\p{Script=Han}+。/u.exec(items[0].text)
    if (row?.[1] === number
      && (!listeningProof || Array.isArray(listeningProof.beforeListening) && listeningProof.beforeListening.includes(items[0]))
      && row[2] === claimed.value && same(claimed.authority, locator)) {
      const tail = items[0].text.slice(row[0].length)
      const next = body[body.indexOf(items[0]) + 1]
      const boundary = !next || next.kind === 'paragraph' && !next.materializedMedia
        && /^(?:第四部分\s*写作|Text 1)$/u.test(next.text)
      const complete = boundary && (tail === '' || /^to [a-z]+$/u.test(claimed.value)
        && row[0].endsWith('考查非谓语动词。') && /^[ \t]*allow sb\. to do sth\.$/u.test(tail))
      if (!complete && !reviewedHunanExplanation(body, items[0], answer[0])) return false
      const questions = expected.groups.filter(group => group.family === 'grammar-fill').flatMap(group => group.questions)
        .filter(question => question.sourceNumber === Number(number) && question.canonicalNumber === Number(number))
      return questions.length === 1 && questions[0].questionId === claimed.questionId
    }
    // Speech needs a separate key printed before the verified listening boundary.
    const segments = listeningProof?.partition?.segments
    if (!key || key.authority.page >= src.page || !Array.isArray(segments)
      || !segments.every(segment => Array.isArray(segment?.bodyItems))
      || !hasIndependentKey(listeningProof.beforeListening, key) || !hasInlineAge(items[0].text, Number(number))) return false
    return segments.some(segment => segment.bodyItems.some(item =>
      item?.disposition === 'retained_question_bearing_speech' && !item.sourceFragment
      && item.source && same(item.source, locator) && item.text === items[0].text))
  }
  if (issue.code === 'NCK1_OCR_LISTENING_TRANSCRIPT_AMBIGUOUS') return issue.path === 'listening.transcript'
  if (issue.code === 'NCK1_OCR_LISTENING_CUE_BOUNDARY_AMBIGUOUS') {
    // Bundle validation binds all ten segments to exact recording DOCX
    // paragraphs, question numbers and the recording's audio digest.
    const transcript = materialization.listening?.transcript
    return keys === 'documentId,page,region' && issue.path === 'listening.transcript'
      && materialization.documents.some(document => document.role === 'unofficial_listening' && document.documentId === 'recording-transcript')
      && transcript?.length === 10 && transcript.every(({ source }) =>
        source?.kind === 'docx_part' && source.documentId === 'recording-transcript')
  }
  if (issue.code === 'NCK1_OCR_ANSWER_MISSING') {
    const match = /^answers\.([1-9]\d*)$/u.exec(issue.path)
    return !!match && Number(match[1]) >= 21 && Number(match[1]) <= 65
  }
  if (issue.code === 'NCK1_OCR_ANSWER_RANGE_AMBIGUOUS') {
    const match = /^answers\.([1-9]\d*)-([1-9]\d*)$/u.exec(issue.path)
    return !!match && Number(match[1]) <= Number(match[2]) && Number(match[2]) <= 65
  }
  return false
}

function verifyBlankIdentity(group, expected, blocks, reject) {
  const mapping = owner => owner.questions.map(({ questionId, sourceNumber, canonicalNumber, blankId }) =>
    ({ questionId, sourceNumber, canonicalNumber, blankId }))
  if (!same(mapping(group), mapping(expected))) reject('question/source-number/blank identity differs from the source-derived group')
  const occurrences = owner => flatten(owner.blocks).filter(block => block.kind === 'paragraph' && block.role === 'body')
    .flatMap(block => block.content.filter(part => part.kind === 'blank_ref').map(part => part.blankId))
  const rawBlanks = occurrences(group), sourceBlanks = occurrences(expected)
  const owned = new Set(expected.questions.map(question => question.blankId))
  for (const blank of blocks.flatMap(block => block.content.filter(part => part.kind === 'blank_ref'))) {
    if (!owned.has(blank.blankId) || rawBlanks.filter(id => id === blank.blankId).length !== 1
      || sourceBlanks.filter(id => id === blank.blankId).length !== 1) reject('each joined blank must occur once in its source-derived group')
  }
}

// Call only after resolveConfirmedNck1OcrEvidence accepted the complete source
// bytes. The producer's unmodified groups are the ownership authority here.
export function verifyCrossPageParagraphJoinEvidence(materialization, { evidence, confirmation, confirmationBytes, resolved, expected, authorityRef, listeningProof }) {
  const relations = resolveCrossPageParagraphJoins(materialization)
  const reject = message => { throw new Error(`Cross-page paragraph join evidence: ${message}`) }
  if (!relations.length) return relations
  const policy = authorityRef && [nck1CrossPageProducerIssueAuthorityRef, nck1PrintedVocabularyNotesAuthorityRef, nck1MultipleWritingNoticesAuthorityRef, nck1InImageOptionLabelsV2AuthorityRef].some(ref => same(authorityRef, ref)) ? 'scoped'
    : authorityRef && (same(authorityRef, nck1CrossPageJoinV2AuthorityRef)
      || (relations.every(relation => relation.join.schemaVersion !== CROSS_PAGE_PARAGRAPH_JOIN_VERSION_V2)
        && resolveCanonicalAuthority(authorityRef).ok)) ? 'legacy' : null
  if (!policy) reject('unknown or missing authority policy')
  if (confirmation?.confirmed !== true
    || evidence?.paperId !== materialization.paperId || confirmation.paperId !== materialization.paperId
    || resolved?.issues?.length || !expected?.groups) reject('requires the complete verified OCR stream for its confirmation version')
  for (const relation of relations) {
    const { join, group, blocks } = relation
    const mixed = join.schemaVersion === CROSS_PAGE_PARAGRAPH_JOIN_VERSION_V2
    if (!(mixed ? ['nck1-ocr-source-confirmation-v2', 'nck1-ocr-source-confirmation-v3']
      : ['nck1-ocr-source-confirmation-v3']).includes(confirmation.schemaVersion)
      ) reject('requires the complete verified OCR stream for its relation and confirmation version')
    if (mixed && (!Array.isArray(expected.issues) || expected.issues.length)) {
      if (policy === 'legacy') reject('requires the complete verified OCR stream for its relation and confirmation version')
      const blockedIndex = Array.isArray(expected.issues)
        ? expected.issues.findIndex(issue => !scopedProducerIssue(issue, materialization, relation, evidence, confirmation, resolved, expected, listeningProof))
        : 0
      if (blockedIndex !== -1) {
        const blocked = Array.isArray(expected.issues) ? expected.issues[blockedIndex] : null
        const error = new Error(`Cross-page producer issue blocks join ${join.joinId} group ${group.groupId}: ${JSON.stringify(blocked)}`)
        error.code = 'MATERIALIZATION_PARAGRAPH_JOIN_PRODUCER_ISSUE'
        throw error
      }
      if (policy === 'scoped') {
        const groupIssues = validateNck1ProducerGroups(expected)
        if (groupIssues.length) {
          const error = new Error(`Cross-page producer issue blocks join ${join.joinId} group ${group.groupId}: ${JSON.stringify(groupIssues[0])}`)
          error.code = 'MATERIALIZATION_PARAGRAPH_JOIN_PRODUCER_ISSUE'
          throw error
        }
      }
    }
    if (join.sourceSetDigest !== evidence.sourceSetDigest
      || join.sourceSetDigest !== confirmation.sourceSetDigest
      || join.evidenceDigest !== evidence.evidenceDigest
      || join.evidenceDigest !== confirmation.evidenceDigest
      || join.confirmationSha256 !== sha256(confirmationBytes)) reject('source, evidence or confirmation digest changed')
    const verified = join.fragments.map((fragment, index) => {
      const locator = fragment.source
      const pages = confirmation.documents.filter(document => document.documentId === locator.documentId)
        .flatMap(document => document.pages.filter(page => page.page === locator.page))
      const sourcePages = evidence.documents.filter(document => document.documentId === locator.documentId)
        .flatMap(document => document.pages.filter(page => page.page === locator.page))
      if (pages.length !== 1 || sourcePages.length !== 1) reject('source page is ambiguous')
      const page = pages[0], sourcePage = sourcePages[0]
      const items = page.orderedItems.filter(item => item.itemId === fragment.itemId)
      if (items.length !== 1 || !same(items[0].observationIds, fragment.observationIds)
        || (!mixed && items[0].text !== paragraphFragmentText(blocks[index]))) reject('must retain the complete historical item text and observations')
      if (!same(paragraphJoinSourceLocator(locator.documentId, locator.page, items[0], sourcePage.observations), locator)) reject('must retain the exact source region')
      // A visual/table consuming this item cannot simultaneously be body text.
      if (page.visualClassifications.some(visual => visual.classification !== 'furniture'
        && visual.itemIds?.includes(fragment.itemId))) reject('item is owned by a visual or table')
      const owners = expected.groups.flatMap(owner => flatten(owner.blocks).flatMap((block, position) =>
        same(block.source, locator) ? [{ owner, block, position }] : []))
      if (owners.length !== 1 || owners[0].owner.family !== group.family
        || owners[0].owner.groupId !== group.groupId || owners[0].owner.slotId !== group.slotId
        || owners[0].block.kind !== 'paragraph' || owners[0].block.role !== 'body'
        || (mixed ? !same(owners[0].block.content, blocks[index].content)
          : paragraphFragmentText(owners[0].block) !== items[0].text)) reject('must retain exact content in the same source-derived group')
      return { page, item: items[0], owner: owners[0] }
    })
    if (mixed) verifyBlankIdentity(group, verified[0].owner.owner, blocks, reject)
    if (verified[0].page.orderedItems.at(-1) !== verified[0].item
      || verified[1].page.orderedItems[0] !== verified[1].item
      || verified[1].owner.position !== verified[0].owner.position + 1) reject('intervening content is not confirmed furniture')
    // Use the resolved source stream as well as item adjacency: imageOnly,
    // semantic tables and other content objects may occupy a page boundary.
    const body = resolved.structures.get(blocks[0].source.documentId)?.body || []
    const positions = blocks.map((block, fragmentIndex) => body.flatMap((item, index) =>
      item.kind === 'paragraph' && !item.materializedMedia
        && same(item.sourceIndex, block.source) && item.text === verified[fragmentIndex].item.text ? [index] : []))
    if (positions.some(matches => matches.length !== 1) || positions[1][0] !== positions[0][0] + 1) reject('source stream contains intervening content or an ambiguous fragment')
    // Adapter observation payloads carry the complete confirmed item, including
    // printed blank tokens; never reconstruct it from editable inline content.
    relation.confirmedItems = verified.map(value => value.item)
  }
  return relations
}
