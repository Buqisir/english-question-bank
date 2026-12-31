import assert from 'node:assert/strict'
import test from 'node:test'
import { makeFixture } from '../verify-nck1-source-materialization.mjs'
import { digestJson, sha256 } from '../../shared/paper-canonical/stable.mjs'
import { materializationSlotSpecs, profileHeadingSpecs, validateNck1SourceMaterialization } from '../../shared/paper-canonical/nck1SourceMaterialization.mjs'
import { resolveCrossPageParagraphJoins } from '../../shared/paper-canonical/crossPageParagraphJoin.mjs'
import { verifyCrossPageParagraphJoinEvidence } from '../../server/paper-import/crossPageParagraphJoinEvidence.mjs'
import { nck1CrossPageJoinV2AuthorityRef, nck1CrossPageProducerIssueAuthorityRef } from '../../shared/paper-canonical/authority.mjs'
import { planMaterializationParagraphJoin, applyMaterializationParagraphJoinPlan } from './materialization-paragraph-joins.mjs'
import { restoreOcrSourcePresentation } from './materialization-presentation.mjs'
import { confirmMaterializationWritingGivens } from './materialization-writing-givens.mjs'
import { SOURCE_INSTRUCTION_SLOTS } from '../../shared/paper-canonical/sourcePresentation.mjs'
const encode = value => new TextEncoder().encode(JSON.stringify(value))
const hash = value => sha256(encode(value))
function fixture(confirmationVersion = 'nck1-ocr-source-confirmation-v3', m = makeFixture()) {
  const group = m.groups[0]
  group.blocks[0].content = [{ kind: 'text', text: 'This paragraph continues with' }]
  group.blocks[1].content = [{ kind: 'text', text: 'the same sentence on the next page.' }]
  group.blocks.forEach((block, index) => {
    block.source = { ...block.source, page: index + 1, region: { x: 0.1, y: 0.7 - index * 0.6, width: 0.7, height: 0.05 } }
    // Match the source resolver's floating-point union exactly.
    block.source.region.height = block.source.region.y + 0.05 - block.source.region.y
  })
  const pages = group.blocks.map((block, index) => ({ page: index + 1,
    orderedItems: [{ itemId: `paper:item-${index + 1}`, observationIds: [`word-${index + 1}`], text: block.content[0].text }],
    furnitureObservationIds: [], visualClassifications: [] }))
  const evidence = { paperId: m.paperId, sourceSetDigest: hash('sources'), evidenceDigest: hash('evidence'),
    documents: [{ documentId: 'paper', pages: pages.map((page, index) => ({
      page: page.page, observations: [{ observationId: `word-${index + 1}`, region: group.blocks[index].source.region }],
    })) }] }
  const confirmation = { schemaVersion: confirmationVersion, paperId: m.paperId,
    sourceSetDigest: evidence.sourceSetDigest, evidenceDigest: evidence.evidenceDigest, confirmed: true,
    documents: [{ documentId: 'paper', pages }] }
  const receipt = { paperId: m.paperId, revisionId: 'rev-one', confirmationId: 'confirmation-one',
    reviewerKind: 'import_agent', sourceSetDigest: evidence.sourceSetDigest, evidenceDigest: evidence.evidenceDigest, confirmation }
  const input = { materializationBytes: encode(m), documents: [{ documentId: 'paper', bytes: encode('source') }],
    ocrSourceBytes: { evidenceBytes: encode(evidence), confirmationBytes: encode(confirmation) } }
  const receiptBytes = encode(receipt)
  const options = { groupId: group.groupId, itemIds: pages.map(page => page.orderedItems[0].itemId), reason: '原页续行不缩进；属于同一自然段' }
  const plan = planMaterializationParagraphJoin(input, receiptBytes, options)
  const result = applyMaterializationParagraphJoinPlan(input, receiptBytes, plan, { confirmed: true }).materialization
  const proof = { evidence, confirmation, confirmationBytes: input.ocrSourceBytes.confirmationBytes, authorityRef: nck1CrossPageJoinV2AuthorityRef,
    expected: structuredClone(m), resolved: { issues: [], structures: new Map([['paper', {
      body: group.blocks.map(block => ({ kind: 'paragraph', text: block.content[0].text, sourceIndex: block.source })),
    }]]) } }
  return { m, input, receiptBytes, options, plan, result, proof }
}

test('explicit plan keeps every source block/text/pointer; unselected legacy input stays closed', () => {
  const f = fixture()
  assert.deepEqual(validateNck1SourceMaterialization(f.m), [])
  assert.deepEqual(validateNck1SourceMaterialization(f.result), [])
  assert.deepEqual(f.result.groups, f.m.groups)
  assert.deepEqual(f.result.documents, f.m.documents)
  assert.equal(resolveCrossPageParagraphJoins(f.result).length, 1)
  assert.equal(verifyCrossPageParagraphJoinEvidence(f.result, f.proof).length, 1)
  for (let v = 1; v <= 7; v++) {
    const old = { ...f.result, schemaVersion: `nck1-source-materialization-v${v}` }
    assert(validateNck1SourceMaterialization(old).some(issue => issue.code === 'MATERIALIZATION_ROOT_INVALID'))
  }
})

test('confirmation, plan and all bound bytes fail closed before mutation', () => {
  const f = fixture(), original = structuredClone(f.input)
  for (const confirmed of [undefined, false, 'true', 1]) {
    assert.throws(() => applyMaterializationParagraphJoinPlan(f.input, f.receiptBytes, f.plan, { confirmed }), /explicit/)
  }
  for (const change of [
    input => { input.materializationBytes = encode({ ...f.m, paperId: 'paper-other' }) },
    input => { input.ocrSourceBytes.evidenceBytes = encode({ ...f.proof.evidence, extra: true }) },
    input => { input.ocrSourceBytes.confirmationBytes = encode({ ...f.proof.confirmation, extra: true }) },
    input => { input.ocrSourceBytes.confirmationBytes = encode({ ...f.proof.confirmation, schemaVersion: 'nck1-ocr-source-confirmation-v2' }) },
    input => { input.documents[0].bytes = encode('changed source') },
  ]) {
    const input = structuredClone(f.input); change(input)
    assert.throws(() => applyMaterializationParagraphJoinPlan(input, f.receiptBytes, f.plan, { confirmed: true }))
  }
  const changed = structuredClone(f.plan); changed.before[0] += ' altered'
  assert.throws(() => applyMaterializationParagraphJoinPlan(f.input, f.receiptBytes, changed, { confirmed: true }), /digest/)
  const forged = structuredClone(f.plan); forged.relation.separator = '\n'
  const { planDigest, ...body } = forged
  forged.planDigest = digestJson(body)
  assert.throws(() => applyMaterializationParagraphJoinPlan(f.input, f.receiptBytes, forged, { confirmed: true }), /differs/)
  assert.deepEqual(f.input, original)
})

test('structural boundaries reject cross-group, skipped pages, duplicate consumption and changed locators', () => {
  const changes = [
    m => { m.paragraphJoins[0].groupId = m.groups[1].groupId },
    m => { m.groups[0].blocks[1].source.page = 3; m.paragraphJoins[0].fragments[1].source.page = 3 },
    m => { m.paragraphJoins.push(structuredClone(m.paragraphJoins[0])) },
    m => { m.paragraphJoins[0].fragments.reverse() },
    m => { m.paragraphJoins[0].fragments.push(structuredClone(m.paragraphJoins[0].fragments[1])) },
    m => { m.groups[0].family = 'seven-choices' },
    m => { m.paragraphJoins[0].fragments[0].source.region.x += 0.01 },
    m => { m.paragraphJoins[0].separator = '  ' },
    m => { m.paragraphJoins[0].sourceReview.sameNaturalParagraph = false },
    m => { m.groups[1].blocks.push({ ...structuredClone(m.groups[0].blocks[0]), blockId: 'duplicate-source' }) },
    m => { m.groups[0].blocks.splice(1, 0, { ...structuredClone(m.groups[1].blocks[0]), blockId: 'intervening' }) },
    m => { m.paragraphJoins = [] },
    m => { m.paragraphJoins[0].fragments[1] = null },
  ]
  for (const change of changes) {
    const { result } = fixture(); change(result)
    assert(validateNck1SourceMaterialization(result).length > 0)
  }
})

test('immutable stream rejects intervening item/image, wrong ownership, observation, text and digest', () => {
  const changes = [
    f => { f.result.paragraphJoins[0].evidenceDigest = hash('other') },
    f => { f.result.paragraphJoins[0].fragments[0].observationIds = ['other'] },
    f => { f.proof.confirmation.documents[0].pages[0].orderedItems.push({ itemId: 'later', text: 'not furniture' }) },
    f => { f.proof.resolved.structures.get('paper').body.splice(1, 0, { kind: 'paragraph', materializedMedia: { mediaId: 'image' } }) },
    f => { f.proof.expected.groups[0].family = 'cloze' },
    f => { f.result.groups[0].blocks[0].content[0].text += ' changed' },
    f => { f.result.groups[0].blocks[0].content[0].text += ' ' },
    f => { f.proof.confirmation.documents[0].pages[0].visualClassifications.push({ classification: 'content_media', itemIds: ['paper:item-1'] }) },
  ]
  for (const change of changes) {
    const f = fixture(); change(f)
    assert.throws(() => verifyCrossPageParagraphJoinEvidence(f.result, f.proof))
  }
})

test('existing explicit givens and cached presentation preserve v12 relations', () => {
  const f = fixture()
  const withGivens = confirmMaterializationWritingGivens(f.result, {
    groupId: f.result.groups[7].groupId, givenBlockRefs: ['block:application-salutation'], confirmed: true,
  })
  assert.equal(withGivens.schemaVersion, 'nck1-source-materialization-v12')
  assert.deepEqual(withGivens.paragraphJoins, f.result.paragraphJoins)
  withGivens.sourcePresentation = {
    instructions: Object.keys(SOURCE_INSTRUCTION_SLOTS).filter(slot => !slot.startsWith('listening.'))
      .map(slotId => ({ slotId, text: `Source direction ${slotId}`, source: f.result.groups[0].blocks[0].source })),
    listeningExample: null,
  }
  assert.deepEqual(validateNck1SourceMaterialization(withGivens), [])
  assert.deepEqual(restoreOcrSourcePresentation({ materialization: withGivens, evidence: f.proof.evidence,
    confirmation: f.proof.confirmation }), withGivens)
})

test('v11 authoring retains the successor when joining paragraphs and confirming writing givens', () => {
  const f = fixture()
  const raw = { ...f.m, schemaVersion: 'nck1-source-materialization-v11' }
  const input = { ...f.input, materializationBytes: encode(raw) }
  const plan = planMaterializationParagraphJoin(input, f.receiptBytes, f.options)
  const joined = applyMaterializationParagraphJoinPlan(input, f.receiptBytes, plan, { confirmed: true }).materialization
  assert.equal(joined.schemaVersion, 'nck1-source-materialization-v12')
  assert.deepEqual(joined.groups, raw.groups)
  const withGivens = confirmMaterializationWritingGivens(joined, {
    groupId: joined.groups[7].groupId, givenBlockRefs: ['block:application-salutation'], confirmed: true,
  })
  assert.equal(withGivens.schemaVersion, 'nck1-source-materialization-v12')
  assert.deepEqual(withGivens.paragraphJoins, joined.paragraphJoins)
  assert.deepEqual(validateNck1SourceMaterialization(withGivens), [])
})

test('sealed v2 Reading uses a new relation/envelope without changing confirmation bytes', () => {
  const f = fixture('nck1-ocr-source-confirmation-v2')
  assert.equal(f.plan.schemaVersion, 'cross-page-paragraph-join-plan-v2')
  assert.equal(f.result.schemaVersion, 'nck1-source-materialization-v12')
  assert.equal(f.result.paragraphJoins[0].schemaVersion, 'cross-page-paragraph-join-v2')
  assert.equal(verifyCrossPageParagraphJoinEvidence(f.result, f.proof).length, 1)
  assert.deepEqual(f.plan.before, f.proof.confirmation.documents[0].pages.map(page => page.orderedItems[0].text))
  assert.deepEqual(f.input.ocrSourceBytes.confirmationBytes, f.proof.confirmationBytes)
})

test('legacy envelopes plan relation-v1 for v3 Reading without widening relation-v2', () => {
  const f = fixture()
  for (const version of [14, 15]) {
    const raw = { ...f.m, schemaVersion: `nck1-source-materialization-v${version}` }
    const input = { ...f.input, materializationBytes: encode(raw) }
    const plan = planMaterializationParagraphJoin(input, f.receiptBytes, f.options)
    assert.equal(plan.relation.schemaVersion, 'cross-page-paragraph-join-v1')
    const joined = { ...raw, paragraphJoins: [plan.relation] }
    assert.equal(resolveCrossPageParagraphJoins(joined).length, 1)
    assert.equal(verifyCrossPageParagraphJoinEvidence(joined, f.proof).length, 1)
    joined.paragraphJoins = [f.plan.relation]
    assert.throws(() => resolveCrossPageParagraphJoins(joined), /closed relation/)
  }
})

test('applying a v14 Reading plan preserves the complete legacy envelope and bound inputs', () => {
  const raw = makeFixture({ listening: true, slotRanges: materializationSlotSpecs('zhejiang-legacy') })
  raw.schemaVersion = 'nck1-source-materialization-v14'
  raw.profileId = 'zhejiang-legacy'
  const source = raw.groups[0].blocks[0].source
  raw.sourcePresentation = {
    instructions: Object.keys(SOURCE_INSTRUCTION_SLOTS).map(slotId => ({ slotId, text: 'Source instruction.', source })),
    listeningExample: { state: 'not_supplied', source },
    headings: profileHeadingSpecs().map(spec => ({ slotId: spec.slotId,
      instructionId: spec.instructionId, text: 'Source heading.', source })),
    opening: { title: 'Synthetic Zhejiang paper', notices: [], transferNotice: 'Use the answer sheet.', source },
  }
  const f = fixture('nck1-ocr-source-confirmation-v3', raw)
  assert.deepEqual(validateNck1SourceMaterialization(f.m), [])
  assert.deepEqual(validateNck1SourceMaterialization(f.result), [])
  const { paragraphJoins, ...preserved } = f.result
  assert.deepEqual(preserved, f.m)
  assert.equal(paragraphJoins[0].schemaVersion, 'cross-page-paragraph-join-v1')
  const before = structuredClone({ input: f.input, receipt: f.receiptBytes })
  assert.deepEqual(applyMaterializationParagraphJoinPlan(f.input, f.receiptBytes, f.plan,
    { confirmed: true }).materialization, f.result)
  assert.deepEqual({ input: f.input, receipt: f.receiptBytes }, before)
})

test('v79 scopes producer issues to the separate answer document without mutating them', () => {
  const allowed = [
    { code: 'NCK1_OCR_LISTENING_TRANSCRIPT_AMBIGUOUS', path: 'listening.transcript', message: 'ambiguous', source: { documentId: 'answers' } },
    { code: 'NCK1_OCR_ANSWER_MISSING', path: 'answers.21', message: 'missing', source: { documentId: 'answers' } },
    { code: 'NCK1_OCR_ANSWER_RANGE_AMBIGUOUS', path: 'answers.1-65', message: 'ambiguous', source: { documentId: 'answers' } },
  ]
  for (const version of ['nck1-ocr-source-confirmation-v2', 'nck1-ocr-source-confirmation-v3']) {
    for (const issues of [...allowed.map(issue => [issue]), allowed]) {
      const f = fixture(version)
      f.proof.authorityRef = nck1CrossPageProducerIssueAuthorityRef
      f.proof.expected.issues = structuredClone(issues)
      const before = structuredClone(f.proof.expected.issues)
      assert.equal(verifyCrossPageParagraphJoinEvidence(f.result, f.proof).length, 1)
      assert.deepEqual(f.proof.expected.issues, before)
      f.proof.authorityRef = nck1CrossPageJoinV2AuthorityRef
      assert.throws(() => verifyCrossPageParagraphJoinEvidence(f.result, f.proof), /complete verified OCR/)
    }
  }
  const bad = [
    i => { i.path = 'answers.20' },
    i => { i.path = 'answers.21.extra' },
    i => { i.source = null },
    i => { i.source.documentId = 'paper' },
    i => { i.source.documentId = 'unknown' },
    i => { i.source = { documentId: 'answers', page: 99, region: { x: 0, y: 0, width: 1, height: 1 } } },
    i => { i.extra = true },
    i => { i.code = 'NCK1_OCR_OTHER' },
  ]
  for (const mutate of bad) {
    const f = fixture(); f.proof.authorityRef = nck1CrossPageProducerIssueAuthorityRef
    const issue = structuredClone(allowed[1]); mutate(issue)
    f.proof.expected.issues = [allowed[0], issue]
    assert.throws(() => verifyCrossPageParagraphJoinEvidence(f.result, f.proof),
      error => error.code === 'MATERIALIZATION_PARAGRAPH_JOIN_PRODUCER_ISSUE')
  }
  for (const mutate of [
    f => { f.proof.expected.groups[1].groupId = f.proof.expected.groups[0].groupId },
    f => { f.proof.expected.groups[0].questions[1].canonicalNumber = f.proof.expected.groups[0].questions[0].canonicalNumber },
    f => { f.result.documents.find(document => document.role === 'official_answers').role = 'question_and_answers' },
  ]) {
    const f = fixture(); f.proof.authorityRef = nck1CrossPageProducerIssueAuthorityRef
    f.proof.expected.issues = [allowed[1]]; mutate(f)
    assert.throws(() => verifyCrossPageParagraphJoinEvidence(f.result, f.proof))
  }
  const f = fixture(); delete f.proof.authorityRef
  assert.throws(() => verifyCrossPageParagraphJoinEvidence(f.result, f.proof), /authority policy/)
})

test('an explicit writing given resolves a replay ambiguity outside the joined fragments', () => {
  const m = makeFixture()
  const group = m.groups.find(g => g.slotId === 'writing.application')
  const given = group.blocks.at(-1)
  given.source.page = 7
  given.content[0].text = 'Good morning, class!'
  group.writingTask.givenSkeleton = [{ text: given.content[0].text, role: 'opening' }]
  const f = fixture(undefined, m)
  f.proof.authorityRef = nck1CrossPageProducerIssueAuthorityRef
  f.proof.expected.issues = [{ code: 'NCK1_OCR_WRITING_SKELETON_AMBIGUOUS',
    path: 'groups.writing.application.writingTask.givenSkeleton', source: { documentId: 'paper' }, message: 'ambiguous' }]
  const blocked = { code: 'MATERIALIZATION_PARAGRAPH_JOIN_PRODUCER_ISSUE' }
  assert.throws(() => verifyCrossPageParagraphJoinEvidence(f.result, f.proof), blocked)
  const confirmed = confirmMaterializationWritingGivens(f.result, {
    groupId: group.groupId, givenBlockRefs: [given.blockId], confirmed: true,
  })
  assert.equal(verifyCrossPageParagraphJoinEvidence(confirmed, f.proof).length, 1)
  const claimed = confirmed.groups.find(g => g.slotId === group.slotId).blocks.at(-1)
  claimed.source.page = 6
  assert.throws(() => verifyCrossPageParagraphJoinEvidence(confirmed, f.proof), blocked)
  claimed.source.page = 1
  f.proof.expected.groups.find(g => g.slotId === group.slotId).blocks.at(-1).source.page = 1
  assert.throws(() => verifyCrossPageParagraphJoinEvidence(confirmed, f.proof), blocked)
})

test('a numbered grammar explanation proves the exact adjudicated key and its source', () => {
  const f = fixture()
  f.proof.authorityRef = nck1CrossPageProducerIssueAuthorityRef
  const src = { documentId: 'answers', page: 2, region: { x: 0.1, y: 0.2, width: 0.6, height: 0.1 } }
  for (const stream of [f.proof.evidence, f.proof.confirmation]) {
    stream.documents.push({ documentId: src.documentId, pages: [{ page: src.page }] })
  }
  const item = { kind: 'paragraph', text: '65. to slow 考查非谓语动词。', sourceIndex: { kind: 'page_region', ...src } }
  f.proof.resolved.structures.set(src.documentId, { body: [item] })
  f.proof.expected.issues = [{ code: 'NCK1_ANSWER_VALUE_BOUNDARY_AMBIGUOUS', path: 'answers.65', message: 'ambiguous', source: src }]
  const key = f.result.answers.find(answer => answer.canonicalNumber === 65)
  key.value = 'to slow'
  key.authority = item.sourceIndex
  f.proof.expected.answers = f.proof.expected.answers.filter(answer => answer.canonicalNumber !== 65)
  assert.equal(verifyCrossPageParagraphJoinEvidence(f.result, f.proof).length, 1)
  const blocked = { code: 'MATERIALIZATION_PARAGRAPH_JOIN_PRODUCER_ISSUE' }
  assert.throws(() => verifyCrossPageParagraphJoinEvidence(f.result, {
    ...f.proof, listeningProof: { beforeListening: [], partition: { segments: [] } },
  }), blocked)
  assert.equal(verifyCrossPageParagraphJoinEvidence(f.result, {
    ...f.proof, listeningProof: { beforeListening: [item], partition: { segments: [] } },
  }).length, 1)
  for (const text of ['64. to slow 考查非谓语动词。', '65. slow 考查非谓语动词。', '65. to slow / go 考查动词。',
    '65. to slow 文中出现考查一词。', '65. to slow\n考查非谓语动词。',
    '65. to slow 考查非谓语动词。\n65. 【答案】should have been made, although earlier editions say otherwise.']) {
    assert.throws(() => {
      f.proof.resolved.structures.get('answers').body = [{ ...item, text }]
      verifyCrossPageParagraphJoinEvidence(f.result, f.proof)
    }, blocked)
  }
  f.proof.resolved.structures.get('answers').body = [item, item]
  assert.throws(() => verifyCrossPageParagraphJoinEvidence(f.result, f.proof), blocked)
  f.proof.resolved.structures.get('answers').body = [item]
  key.authority = { ...item.sourceIndex, page: 1 }
  assert.throws(() => verifyCrossPageParagraphJoinEvidence(f.result, f.proof), blocked)
  key.authority = item.sourceIndex
  f.proof.expected.answers.push({ ...key, value: 'go' })
  assert.throws(() => verifyCrossPageParagraphJoinEvidence(f.result, f.proof), blocked)
})

test('a printed cue ambiguity requires the complete separately bound recording transcript', () => {
  const f = fixture(undefined, makeFixture({ listening: true }))
  f.proof.authorityRef = nck1CrossPageProducerIssueAuthorityRef
  const region = { x: 0.1, y: 0.2, width: 0.5, height: 0.1 }
  const src = { documentId: 'answers', page: 2, region }
  for (const stream of [f.proof.evidence, f.proof.confirmation]) {
    stream.documents.push({ documentId: 'answers', pages: [{ page: 2 }] })
  }
  f.proof.resolved.structures.set('answers', { body: [{ sourceIndex: { kind: 'page_region', ...src } }] })
  f.proof.expected.issues = [{ code: 'NCK1_OCR_LISTENING_CUE_BOUNDARY_AMBIGUOUS',
    path: 'listening.transcript', message: 'ambiguous', source: src }]
  const blocked = { code: 'MATERIALIZATION_PARAGRAPH_JOIN_PRODUCER_ISSUE' }
  assert.throws(() => verifyCrossPageParagraphJoinEvidence(f.result, f.proof), blocked)
  const documentId = 'recording-transcript'
  f.result.documents.push({ ...f.result.documents[0], documentId, role: 'unofficial_listening',
    mediaType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' })
  for (const [index, segment] of f.result.listening.transcript.entries()) {
    segment.source = { kind: 'docx_part', documentId, part: 'word/document.xml', selector: `(/w:document/w:body//w:p)[${index + 5}]` }
  }
  assert.equal(verifyCrossPageParagraphJoinEvidence(f.result, f.proof).length, 1)
  f.result.listening.transcript[0].source = { kind: 'page_region', ...src }
  assert.throws(() => verifyCrossPageParagraphJoinEvidence(f.result, f.proof), blocked)
})

test('an ambiguous grammar number needs a separate replayed key and a whole declared speech item', () => {
  const f = fixture()
  f.proof.authorityRef = nck1CrossPageProducerIssueAuthorityRef
  const region = { x: 0.1, y: 0.2, width: 0.6, height: 0.1 }
  const src = { documentId: 'answers', page: 2, region }
  const source = { kind: 'page_region', ...src }
  const text = 'Response speed holds steady until 60. Later it declines.'
  for (const stream of [f.proof.evidence, f.proof.confirmation]) {
    stream.documents.push({ documentId: src.documentId, pages: [{ page: src.page }] })
  }
  f.proof.resolved.structures.set(src.documentId, { body: [{ kind: 'paragraph', text, sourceIndex: source }] })
  const key = f.result.answers.find(answer => answer.canonicalNumber === 60)
  key.authority = { ...source, page: 1 }
  f.proof.expected.answers = structuredClone(f.result.answers)
  f.proof.expected.issues = [{ code: 'NCK1_ANSWER_VALUE_BOUNDARY_AMBIGUOUS', path: 'answers.60', message: 'ambiguous', source: src }]
  const beforeListening = [{ kind: 'paragraph', sourceIndex: key.authority, text: `60. ${key.value}` }]
  const speech = { disposition: 'retained_question_bearing_speech', source, text }
  const blocked = { code: 'MATERIALIZATION_PARAGRAPH_JOIN_PRODUCER_ISSUE' }
  assert.throws(() => verifyCrossPageParagraphJoinEvidence(f.result, f.proof), blocked)
  for (const item of [{ ...speech, text: 'different' }, { ...speech, sourceFragment: {} },
    { ...speech, disposition: 'excluded_exam_broadcast' }, { ...speech, source: key.authority }]) {
    f.proof.listeningProof = { beforeListening, partition: { segments: [{ bodyItems: [item] }] } }
    assert.throws(() => verifyCrossPageParagraphJoinEvidence(f.result, f.proof), blocked)
  }
  f.proof.listeningProof = { beforeListening, partition: { segments: [{ bodyItems: [speech] }] } }
  assert.equal(verifyCrossPageParagraphJoinEvidence(f.result, f.proof).length, 1)
  assert.throws(() => verifyCrossPageParagraphJoinEvidence(f.result,
    { ...f.proof, authorityRef: nck1CrossPageJoinV2AuthorityRef }), /complete verified OCR stream/)
  const cases = [
    ...[undefined, null, 0, 1.5, NaN, 2, 3].map(page =>
      [`key page ${page}`, ({ replayKey, claim, proof }) => {
        for (const source of [replayKey.authority, claim.authority, proof.listeningProof.beforeListening[0].sourceIndex]) source.page = page
      }]),
    ...['answers.55', 'answers.66', 'answers.56-65', 'answers.grid'].map(path =>
      [path, ({ proof }) => { proof.expected.issues[0].path = path }]),
    ['wrong document', ({ claim, replayKey }) => { claim.authority.documentId = replayKey.authority.documentId = 'paper' }],
    ['wrong locator kind', ({ claim, replayKey }) => { claim.authority.kind = replayKey.authority.kind = 'docx_part' }],
    ['missing replay key', ({ proof }) => { proof.expected.answers = proof.expected.answers.filter(a => a.canonicalNumber !== 60) }],
    ['duplicate replay key', ({ proof, replayKey }) => proof.expected.answers.push(replayKey)],
    ['duplicate claim', ({ result, claim }) => result.answers.push(claim)],
    ['duplicate locator', ({ body }) => body.push(body[0])],
    ['speech contains media', ({ body }) => { body[0].materializedMedia = {} }],
    ['key contains media', ({ proof }) => { proof.listeningProof.beforeListening[0].materializedMedia = {} }],
    ['missing speech text', ({ body }) => { delete body[0].text }],
    ['missing replay answers', ({ proof }) => { delete proof.expected.answers }],
    ['missing claimed answers', ({ result }) => { delete result.answers }],
    ['missing prefix items', ({ proof }) => { delete proof.listeningProof.beforeListening }],
    ['missing segments', ({ proof }) => { proof.listeningProof.partition = {} }],
    ['missing bodyItems after valid segment', ({ proof }) => proof.listeningProof.partition.segments.push({})],
  ]
  for (const [label, mutate] of cases) {
    const { result, proof } = structuredClone({ result: f.result, proof: f.proof })
    mutate({ result, proof, replayKey: proof.expected.answers.find(a => a.canonicalNumber === 60),
      claim: result.answers.find(a => a.canonicalNumber === 60), body: proof.resolved.structures.get(src.documentId).body })
    assert.throws(() => verifyCrossPageParagraphJoinEvidence(result, proof), blocked, label)
  }
  const original = f.proof.resolved.structures.get(src.documentId).body[0]
  for (const unsafe of ['60. This is the answer.', 'The answer: until 60. The rest is commentary.',
    'They waited until 60. A second reference says until 60. Both need review.']) {
    original.text = unsafe
    speech.text = unsafe
    assert.throws(() => verifyCrossPageParagraphJoinEvidence(f.result, f.proof), blocked)
  }
  original.text = text
  speech.text = text
  key.value = 'different'
  assert.throws(() => verifyCrossPageParagraphJoinEvidence(f.result, f.proof), blocked)
})

test('historical v1 retains its v3-only interpretation; v2 cannot be downgraded', () => {
  const f = fixture()
  const historical = structuredClone(f.result)
  historical.schemaVersion = 'nck1-source-materialization-v8'
  historical.paragraphJoins[0].schemaVersion = 'cross-page-paragraph-join-v1'
  assert.deepEqual(validateNck1SourceMaterialization(historical), [])
  assert.equal(verifyCrossPageParagraphJoinEvidence(historical, f.proof).length, 1)
  const v2 = { ...f.proof, confirmation: { ...f.proof.confirmation, schemaVersion: 'nck1-ocr-source-confirmation-v2' } }
  assert.throws(() => verifyCrossPageParagraphJoinEvidence(historical, v2), /version/)
  for (const version of [8, 9, 10, 11, 13]) {
    const downgraded = { ...f.result, schemaVersion: `nck1-source-materialization-v${version}` }
    assert(validateNck1SourceMaterialization(downgraded).length, `reject v${version}`)
  }
  const missing = structuredClone(f.result); delete missing.paragraphJoins
  assert(validateNck1SourceMaterialization(missing).length)
})

test('unsupported confirmations, receipt drift and recomputed plan tampering fail closed', () => {
  const f = fixture()
  for (const version of ['nck1-ocr-source-confirmation-v1', 'nck1-ocr-source-confirmation-v4']) {
    const confirmation = { ...f.proof.confirmation, schemaVersion: version }
    const receipt = { ...JSON.parse(new TextDecoder().decode(f.receiptBytes)), confirmation }
    assert.throws(() => planMaterializationParagraphJoin({ ...f.input,
      ocrSourceBytes: { ...f.input.ocrSourceBytes, confirmationBytes: encode(confirmation) } }, encode(receipt), f.options))
  }
  for (const field of ['revisionId', 'confirmationId', 'paperId', 'sourceSetDigest', 'evidenceDigest', 'reviewerKind']) {
    const receipt = JSON.parse(new TextDecoder().decode(f.receiptBytes)); receipt[field] = 'changed'
    assert.throws(() => applyMaterializationParagraphJoinPlan(f.input, encode(receipt), f.plan, { confirmed: true }))
  }
  for (const change of [
    plan => { plan.relation.sourceReview.reason = 'unreviewed reason' },
    plan => { plan.relation.fragments[0].itemId = 'another-item' },
    plan => { plan.relation.groupId = f.m.groups[1].groupId },
    plan => { plan.schemaVersion = 'cross-page-paragraph-join-plan-v1' },
  ]) {
    const plan = structuredClone(f.plan); change(plan)
    const { planDigest, ...body } = plan; plan.planDigest = digestJson(body)
    assert.throws(() => applyMaterializationParagraphJoinPlan(f.input, f.receiptBytes, plan, { confirmed: true }))
  }
  const confirmation = { ...f.proof.confirmation, confirmed: false }
  const receipt = { ...JSON.parse(new TextDecoder().decode(f.receiptBytes)), confirmation }
  assert.throws(() => planMaterializationParagraphJoin({ ...f.input,
    ocrSourceBytes: { ...f.input.ocrSourceBytes, confirmationBytes: encode(confirmation) } }, encode(receipt), f.options))
})
