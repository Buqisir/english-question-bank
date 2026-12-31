// Registered as part of verify-nck1-ocr-source-evidence, which held the render lane.
// verify-resource: browser-render
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { makeSyntheticNck1OcrFixture } from '../../test-fixtures/paper-import/nck1-ocr-evidence-v1/fixture.mjs'
import { produceNck1OcrMaterialization } from '../../server/paper-import/nck1OcrMaterializationProducer.mjs'
import { applyListeningInstructionCorrection } from '../../server/paper-import/listeningInstructionCorrection.mjs'
import { planMaterializationListeningSource, applyMaterializationListeningSourcePlan } from './materialization-listening-source.mjs'
import { restoreOcrSourcePresentation } from './materialization-presentation.mjs'
import { deriveNck1MaterializationBundle } from '../../server/paper-canonical/nck1MaterializationAdapter.mjs'
import { importCanonicalCandidate, compileNck1MaterializationCandidatePreview } from '../../shared/paper-canonical/compiler.mjs'
import { nck1WritingGivenRefsAuthorityRef, nck1ParagraphJoinAuthorityRef, nck1OcrOptionEmphasisAuthorityRef, nck1CrossPageJoinV2AuthorityRef, nck1CrossPageProducerIssueAuthorityRef, nck1MultipleWritingNoticesAuthorityRef, nck1PrintedVocabularyNotesAuthorityRef } from '../../shared/paper-canonical/authority.mjs'
import { verifyCrossPageParagraphJoinEvidence } from '../../server/paper-import/crossPageParagraphJoinEvidence.mjs'
import { resolveConfirmedNck1OcrEvidence, retainedParagraphJoinBaseline, withRetainedNck1OcrEvidence } from '../../server/paper-import/nck1OcrSourceEvidence.mjs'
import { digestJson, sha256, withoutKey } from '../../shared/paper-canonical/stable.mjs'
import { paragraphJoinSourceLocator } from '../../shared/paper-canonical/crossPageParagraphJoin.mjs'
import { projectCanonicalConsumerGroup } from '../../shared/paper-canonical/consumerProjection.mjs'
import { buildNck1CompatibilityPaperAsset, buildNck1ReviewConsumption, reviewMediaFileName } from '../../server/import-review/revisionProjection.mjs'
import { buildNck1AnalysisGroup, buildNck1AnalysisProjection, validateNck1StagedAnalysis } from '../../server/import-review/nck1AnalysisProjection.mjs'
import { revisionAnalysisSource } from '../../server/exports/companion-analysis/source.mjs'
import { renderContextChain } from '../../server/exports/companion-analysis/sevenChoices.mjs'
import {
  admitCanonicalPaperImport, createFileSystemCanonicalPublicationStore, latestRefFileName, loadPaperForConsumption,
  loadPaperForConsumptionSync, sealCanonicalPublication,
  validateCanonicalPublicationBundle,
} from '../../server/paper-canonical/publication.mjs'
import { materializeNck1CanonicalRequest, admitLiveConfirmedNck1MaterializationImport,
  isLiveConfirmedNck1MaterializationAdmission } from '../../server/paper-canonical/nck1MaterializationCanonicalRequest.mjs'
import { planMaterializationParagraphJoin, applyMaterializationParagraphJoinPlan } from './materialization-paragraph-joins.mjs'
import { buildLectureGroupRequest } from './lecture-redo.mjs'
import { createImportReviewStore } from '../../server/import-review/importReviewStore.mjs'
import { createSinglePaperPromotionService } from '../../server/import-review/singlePaperPromotion.mjs'
import { createBlobStore } from '../../server/paper-import/blobStore.mjs'
import { prepareSourceReferences, SOURCE_REFERENCES_FILE } from '../../server/paper-import/sourceReferences.mjs'
import { buildSourceReferences } from './ocr-proofread.mjs'
import { finalizeReviewFixture, freezeReviewFixture } from '../lib/reviewPublicationFixture.mjs'
import { buildObjectiveTeachingFixture } from '../lib/objective-teaching-fixture.mjs'
import { PARAGRAPH_JOIN_REVIEW_SCHEMA_VERSION, effectiveParagraphJoins, verifyParagraphJoinReview } from '../../server/paper-import/paragraphJoinReview.mjs'

const encode = value => new TextEncoder().encode(JSON.stringify(value))
const decode = value => JSON.parse(new TextDecoder().decode(value))
test('confirmed cross-page relation joins only Canonical, survives public admission and rejects tampering/old authority', async () => {
  const fixture = await makeSyntheticNck1OcrFixture({ crossPageParagraph: true })
  const confirmation = { ...fixture.confirmation, schemaVersion: 'nck1-ocr-source-confirmation-v3' }
  const produced = produceNck1OcrMaterialization({ paperId: fixture.paperId,
    documents: fixture.sourceDocuments, evidence: fixture.evidence, confirmation })
  assert.equal(produced.disposition, 'ready_for_verification')
  const m = produced.materialization
  const group = m.groups.find(g => g.slotId === 'reading.a')
  assert.equal(group.blocks.length, 2)
  assert.equal(group.blocks[1].source.page, group.blocks[0].source.page + 1)
  const items = confirmation.documents[0].pages.flatMap(page => page.orderedItems)
    .filter(item => group.blocks.some(block => block.content.map(inline => inline.text).join('') === item.text))
  assert.equal(items.length, 2)
  // Keep an emphasis range on the second fragment: its source offset stays
  // local to that historical item after the paragraphs are combined.
  items[1].sourceEmphasis = [{ start: 2, end: 9, marks: ['underline'] }]
  const input = { kind: 'nck1-source-materialization', materializationBytes: encode(m),
    documents: fixture.sourceDocuments.map(d => ({ documentId: d.documentId, bytes: d.bytes })),
    media: produced.mediaFiles, ocrSourceBytes: { evidenceBytes: encode(fixture.evidence), confirmationBytes: encode(confirmation) } }
  const receipt = encode({ paperId: m.paperId, revisionId: 'sealed-ocr-revision', confirmationId: 'sealed-confirmation',
    reviewerKind: 'import_agent', sourceSetDigest: confirmation.sourceSetDigest, evidenceDigest: confirmation.evidenceDigest, confirmation })
  const old = importCanonicalCandidate(input)
  assert.deepEqual(old.issues, [])
  const original = old.candidate.interpretation.groups.find(g => g.slotId === 'reading.a').content.blocks
  assert.equal(original.length, 2)
  const plan = planMaterializationParagraphJoin(input, receipt,
    { groupId: group.groupId, itemIds: items.map(item => item.itemId), reason: '原页续行未缩进，同一自然段' })
  const applied = applyMaterializationParagraphJoinPlan(input, receipt, plan, { confirmed: true })
  assert.deepEqual(applied.materialization.groups, m.groups)
  const joinedInput = { ...input, materializationBytes: applied.materializationBytes }
  const imported = importCanonicalCandidate(joinedInput)
  assert.deepEqual(imported.issues, [])
  const blocks = imported.candidate.interpretation.groups.find(g => g.slotId === 'reading.a').content.blocks
  assert.equal(blocks.length, 1)
  assert.equal(blocks[0].inlines.map(inline => inline.text).join(''),
    'A small device can locate your dog accurately, with a battery that lasts up to 14 days.')
  assert.deepEqual(blocks[0].inlines.filter(inline => inline.marks?.includes('underline')).map(inline => inline.text), ['battery'])
  for (const inline of original.flatMap(block => block.inlines)) {
    assert(inline.nodeId)
    assert(blocks[0].inlines.some(joined => joined.nodeId === inline.nodeId && joined.text === inline.text))
  }
  const derived = deriveNck1MaterializationBundle(joinedInput)
  const derivedGroup = derived.source.groups.find(g => g.slotId === 'reading.a')
  assert.equal(derived.source.observations.filter(o => o.kind === 'source_cross_page_paragraph_fragment').length, 2)
  assert.equal(derivedGroup.sourceSpanRefsByTarget[`content_node:${blocks[0].nodeId}`].length, 2)
  const preview = compileNck1MaterializationCandidatePreview(imported.candidate)
  assert(preview.compilation, JSON.stringify(preview.unresolvedIssues))
  const consumption = buildNck1ReviewConsumption(imported.candidate, preview.compilation)
  assert.equal(consumption.authorityRef.manifestVersion, '79')
  const request = materializeNck1CanonicalRequest(joinedInput, { schemaVersion: 'teacher-confirmation-v1', confirmed: true,
    sourceDigest: imported.candidate.source.sha256, candidateDigest: imported.candidate.candidateDigest })
  const admitted = admitLiveConfirmedNck1MaterializationImport(request.request)
  assert.equal(admitted.compilation.disposition, 'ready')
  assert(isLiveConfirmedNck1MaterializationAdmission(admitted))
  const v78 = importCanonicalCandidate(joinedInput, undefined, { materializationAuthorityRef: nck1CrossPageJoinV2AuthorityRef })
  assert.deepEqual(v78.issues, [])
  const legacyRequest = materializeNck1CanonicalRequest(joinedInput, { schemaVersion: 'teacher-confirmation-v1', confirmed: true,
    sourceDigest: v78.candidate.source.sha256, candidateDigest: v78.candidate.candidateDigest })
  assert.equal(legacyRequest.request.authority.manifestVersion, '78')
  assert.equal(admitLiveConfirmedNck1MaterializationImport(legacyRequest.request).compilation.disposition, 'ready')
  const historical = structuredClone(applied.materialization)
  historical.schemaVersion = 'nck1-source-materialization-v8'
  historical.paragraphJoins[0].schemaVersion = 'cross-page-paragraph-join-v1'
  const historicalCandidate = importCanonicalCandidate({ ...input, materializationBytes: encode(historical) })
  assert.deepEqual(historicalCandidate.issues, [])
  assert.equal(compileNck1MaterializationCandidatePreview(historicalCandidate.candidate).compilation.artifacts.canonicalPaper.paperPlan.authorityRef.manifestVersion, '74')
  assert.deepEqual(historicalCandidate.candidate.interpretation.groups.find(g => g.slotId === 'reading.a').content.blocks, blocks)
  const legacy = importCanonicalCandidate(joinedInput, undefined, { materializationAuthorityRef: nck1WritingGivenRefsAuthorityRef })
  assert(legacy.issues.length > 0, 'v73 cannot admit the new relation')
  for (const mutate of [
    value => { value.paragraphJoins[0].confirmationSha256 = `sha256:${'0'.repeat(64)}` },
    value => { value.paragraphJoins[0].fragments[0].observationIds = ['forged-observation'] },
    value => { value.groups[0].blocks[0].content[0].text += ' forged' },
    value => { value.paragraphJoins[0].fragments.reverse() },
  ]) {
    const bad = structuredClone(applied.materialization); mutate(bad)
    const rejected = importCanonicalCandidate({ ...joinedInput, materializationBytes: encode(bad) })
    assert(rejected.issues.length > 0)
    assert(!compileNck1MaterializationCandidatePreview(rejected.candidate).compilation)
  }
})

test('sealed v2 Reading/cloze/grammar joins preserve blanks, marks, pointers and public consumer integrity', async () => {
  const fixture = await makeSyntheticNck1OcrFixture({ crossPageParagraph: true, crossPageBlanks: true })
  const confirmation = { ...fixture.confirmation, schemaVersion: 'nck1-ocr-source-confirmation-v2' }
  const produced = produceNck1OcrMaterialization({ paperId: fixture.paperId,
    documents: fixture.sourceDocuments, evidence: fixture.evidence, confirmation })
  assert.equal(produced.disposition, 'ready_for_verification', JSON.stringify(produced.issues))
  const m = produced.materialization
  const sourceItems = confirmation.documents.flatMap(document => document.pages.flatMap(page => {
    const observations = fixture.evidence.documents.find(d => d.documentId === document.documentId).pages.find(p => p.page === page.page).observations
    return page.orderedItems.map(item => ({ item, source: paragraphJoinSourceLocator(document.documentId, page.page, item, observations) }))
  }))
  const grammar = m.groups.find(g => g.family === 'grammar-fill')
  assert.equal(grammar.blocks[1].content[0].kind, 'blank_ref', 'right starts with blank61')
  const readingRight = sourceItems.find(value => value.item.text === 'a battery that lasts up to 14 days.').item
  readingRight.sourceEmphasis = [{ start: 2, end: 9, marks: ['underline'] }]
  const alpha = sourceItems.find(value => value.item.text.startsWith('21.')).item
  const alphaStart = alpha.text.indexOf('Alpha')
  alpha.sourceEmphasis = [{ start: alphaStart, end: alphaStart + 5, marks: ['underline'] }]
  let input = { kind: 'nck1-source-materialization', materializationBytes: encode({ ...m, schemaVersion: 'nck1-source-materialization-v11' }),
    documents: fixture.sourceDocuments.map(d => ({ documentId: d.documentId, bytes: d.bytes })),
    media: produced.mediaFiles, ocrSourceBytes: { evidenceBytes: encode(fixture.evidence), confirmationBytes: encode(confirmation) } }
  const receipt = encode({ paperId: m.paperId, revisionId: 'retained-v2-revision', confirmationId: 'retained-v2-confirmation',
    reviewerKind: 'import_agent', sourceSetDigest: confirmation.sourceSetDigest, evidenceDigest: confirmation.evidenceDigest, confirmation })
  const immutable = structuredClone({ documents: input.documents, ocrSourceBytes: input.ocrSourceBytes, receipt })
  const original = deriveNck1MaterializationBundle(input)
  assert.deepEqual(original.issues, [])
  const relations = []
  let previous = null
  for (const slot of ['reading.a', 'cloze', 'grammar-fill']) {
    const group = m.groups.find(g => g.slotId === slot)
    assert.equal(group.blocks.length, 2, slot)
    const items = group.blocks.map(block => sourceItems.find(value => digestJson(value.source) === digestJson(block.source)).item)
    const plan = planMaterializationParagraphJoin(input, receipt,
      { groupId: group.groupId, itemIds: items.map(item => item.itemId), reason: `合成原页 ${slot} 续行不缩进，属于同一自然段` })
    assert.deepEqual(plan.before, items.map(item => item.text))
    assert.equal(plan.binding.materializationSha256, sha256(input.materializationBytes))
    const applied = applyMaterializationParagraphJoinPlan(input, receipt, plan, { confirmed: true })
    assert.deepEqual(applied.materialization.groups, m.groups)
    if (previous) assert.throws(() => applyMaterializationParagraphJoinPlan(input, receipt, previous, { confirmed: true }), /stale/)
    input = { ...input, materializationBytes: applied.materializationBytes }
    relations.push(plan.relation); previous = plan
  }
  const imported = importCanonicalCandidate(input)
  assert.deepEqual(imported.issues, [])
  const replay = resolveConfirmedNck1OcrEvidence({ paperId: m.paperId, documents: fixture.sourceDocuments,
    evidence: fixture.evidence, confirmation })
  const answerId = m.documents.find(document => document.role === 'official_answers').documentId
  const producerIssues = [
    { code: 'NCK1_OCR_ANSWER_MISSING', path: 'answers.61', message: 'missing', source: { documentId: answerId } },
    { code: 'NCK1_OCR_ANSWER_RANGE_AMBIGUOUS', path: 'answers.32-36', message: 'range', source: { documentId: answerId } },
    { code: 'NCK1_OCR_LISTENING_TRANSCRIPT_AMBIGUOUS', path: 'listening.transcript', message: 'transcript', source: { documentId: answerId } },
  ]
  const expected = { ...structuredClone(m), issues: structuredClone(producerIssues) }
  const scoped = verifyCrossPageParagraphJoinEvidence(decode(input.materializationBytes), {
    evidence: fixture.evidence, confirmation, confirmationBytes: input.ocrSourceBytes.confirmationBytes,
    resolved: replay, expected, authorityRef: nck1CrossPageProducerIssueAuthorityRef,
  })
  assert.equal(scoped.length, 3)
  assert.deepEqual(expected.issues, producerIssues)
  const unresolved = decode(input.materializationBytes)
  unresolved.issues = producerIssues
  assert(importCanonicalCandidate({ ...input, materializationBytes: encode(unresolved) }).issues.length)
  const derived = deriveNck1MaterializationBundle(input)
  assert.deepEqual(derived.issues, [])
  for (const group of derived.source.groups.filter(g => !relations.some(r => r.groupId === g.groupId))) {
    assert.deepEqual(group.content, original.source.groups.find(g => g.groupId === group.groupId).content,
      'ordinary paragraphs outside the explicitly selected relations remain separate')
  }
  for (const relation of relations) {
    const raw = m.groups.find(g => g.groupId === relation.groupId)
    const group = derived.source.groups.find(g => g.groupId === relation.groupId)
    assert.equal(group.content.blocks.length, 1)
    const paragraph = group.content.blocks[0]
    const originalGroup = original.source.groups.find(g => g.groupId === relation.groupId)
    for (const node of originalGroup.content.blocks.flatMap(block => block.inlines)) {
      assert.deepEqual(paragraph.inlines.find(value => value.nodeId === node.nodeId), node,
        'joining preserves every original inline ID, text, mark and blank identity')
    }
    const rawBlankIds = raw.blocks.flatMap(block => block.content.filter(node => node.kind === 'blank_ref').map(node => node.blankId))
    assert.deepEqual(paragraph.inlines.filter(node => node.kind === 'blank_ref').map(node => node.blankId), rawBlankIds)
    assert.equal(new Set(rawBlankIds).size, rawBlankIds.length)
    assert.equal(group.sourceSpanRefsByTarget[`content_node:${paragraph.nodeId}`].length, 2)
    assert(!Object.hasOwn(group.sourceSpanRefsByTarget, `content_node:${raw.blocks[1].blockId}`))
    for (const [index, fragment] of relation.fragments.entries()) {
      const observation = derived.source.observations.find(o => o.observationId === `observation:paragraph-join:${relation.joinId}:${index + 1}`)
      assert.equal(observation.extraction.version, '17')
      assert.equal(observation.value.text, sourceItems.find(value => value.item.itemId === fragment.itemId).item.text)
      for (const part of raw.blocks[index].content) {
        if (part.kind !== 'blank_ref') continue
        const node = paragraph.inlines.find(node => node.blankId === part.blankId)
        assert.equal(node.nodeId, `blank-ref:${part.blankId}`)
        assert(group.sourceSpanRefsByTarget[`content_node:${node.nodeId}`].includes(`source-span:${observation.observationId}`))
      }
    }
  }
  const reading = derived.source.groups.find(g => g.slotId === 'reading.a')
  assert.deepEqual(reading.content.blocks[0].inlines.filter(n => n.marks?.includes('underline')).map(n => n.text), ['battery'])
  assert.deepEqual(reading.variant.choiceOwnership.sets[0].options[0].content.filter(n => n.marks?.includes('underline')).map(n => n.text), ['Alpha'])
  const preview = compileNck1MaterializationCandidatePreview(imported.candidate)
  assert(preview.compilation, JSON.stringify(preview.unresolvedIssues))
  const consumption = buildNck1ReviewConsumption(imported.candidate, preview.compilation)
  for (const selection of consumption.selections) {
    if (selection.familyContractId === 'continuation-writing') assert(selection.projectedOccurrenceDigests.length)
    for (const groupId of selection.groupIds) assert(projectCanonicalConsumerGroup({ consumption, familyContractId: selection.familyContractId, groupId }))
  }
  const request = materializeNck1CanonicalRequest(input, { schemaVersion: 'teacher-confirmation-v1', confirmed: true,
    sourceDigest: imported.candidate.source.sha256, candidateDigest: imported.candidate.candidateDigest })
  const admitted = admitLiveConfirmedNck1MaterializationImport(request.request)
  assert.equal(admitted.compilation.disposition, 'ready')
  assert(isLiveConfirmedNck1MaterializationAdmission(admitted))
  const sealed = sealCanonicalPublication({ compilation: admitted.compilation, sourceAsset: admitted.sourceAsset,
    sourceAssetVersion: 1, nck1MaterializationConfirmationProof: admitted.proof })
  const published = validateCanonicalPublicationBundle({ manifest: sealed.manifest, sourceAsset: sealed.sourceAsset,
    readArtifact: path => sealed.artifacts[path] ?? sealed.sourceEvidence[path] })
  assert.equal(published.manifest.authority.manifestVersion, '79')
  const admission = admitCanonicalPaperImport({ request: request.request, sourceAssetVersion: 1 })
  assert.equal(admission.status, 'ready', JSON.stringify(admission.diagnostics))
  assert.equal(admission.sealed.manifest.publicationDigest, sealed.manifest.publicationDigest)

  const reviewRoot = mkdtempSync(path.join(realpathSync(tmpdir()), 'eqb-v79-review-'))
  try {
    const source = path.join(reviewRoot, 'source')
    const materialization = decode(input.materializationBytes)
    const materializationPath = 'materialization/nck1-source-materialization-v1.json'
    const mediaDirectory = 'materialization/media'
    mkdirSync(path.join(source, mediaDirectory), { recursive: true })
    const provenance = { paperName: 'Synthetic v79 Cross-page Paper', source: 'Fixture', sourceType: '自编题', year: 2026, month: 10 }
    writeFileSync(path.join(source, 'config.json'), encode({
      paperId: m.paperId, format: 'universal-nck1', listening: 'absent-by-exam-design', provenance,
    }))
    writeFileSync(path.join(source, 'universal-source-manifest.json'), encode({
      schemaVersion: 'universal-nck1-source-manifest-v1', paperId: m.paperId, profileId: 'nck1',
      provenance, materializationPath, mediaDirectory,
      documents: fixture.sourceDocuments.map(({ bytes, ...document }) => ({
        ...document, path: `${document.documentId}.pdf`,
      })),
    }))
    for (const document of fixture.sourceDocuments) {
      writeFileSync(path.join(source, `${document.documentId}.pdf`), document.bytes)
    }
    writeFileSync(path.join(source, materializationPath), input.materializationBytes)
    writeFileSync(path.join(source, 'materialization/nck1-ocr-source-evidence-v1.json'), input.ocrSourceBytes.evidenceBytes)
    writeFileSync(path.join(source, 'materialization/nck1-ocr-source-confirmation-v1.json'), input.ocrSourceBytes.confirmationBytes)
    for (const media of input.media) {
      const descriptor = materialization.media.find(item => item.mediaId === media.mediaId)
      writeFileSync(path.join(source, mediaDirectory, reviewMediaFileName(descriptor)), media.bytes)
    }

    const binding = { materialization, sourceDigest: imported.candidate.source.sha256,
      candidateDigest: imported.candidate.candidateDigest, sourceInput: input }
    const references = buildSourceReferences(materialization, fixture.evidence, confirmation, {
      ...binding, sourceDocuments: input.documents,
    })
    writeFileSync(path.join(source, SOURCE_REFERENCES_FILE), encode({
      ...prepareSourceReferences({ ...binding, structuredScoring: references.structuredScoring }),
      ...(references.schemaVersion ? { schemaVersion: references.schemaVersion } : {}), groups: references.groups,
    }))
    const previous = process.env.EQB_ANALYZED_PACKAGE_FIXTURE_ONLY
    process.env.EQB_ANALYZED_PACKAGE_FIXTURE_ONLY = '1'
    const { usePublicPaperFixtureProfile } = await import('../verify-universal-nck1-publish.mjs').finally(() => {
      if (previous === undefined) delete process.env.EQB_ANALYZED_PACKAGE_FIXTURE_ONLY
      else process.env.EQB_ANALYZED_PACKAGE_FIXTURE_ONLY = previous
    })
    usePublicPaperFixtureProfile({ reviewRoot: source, projection: { ...binding, paperId: m.paperId } })
    const projection = freezeReviewFixture(source)
    assert.equal(projection.consumption.authorityRef.manifestVersion, '79')
    const store = createImportReviewStore({ dbPath: path.join(reviewRoot, 'review.sqlite'),
      filesRoot: path.join(reviewRoot, 'files'), rendererBuildId: 'fixture-original-renderer' })
    await store.ready()
    const { approval } = finalizeReviewFixture({ directory: source, output: reviewRoot, projection, store })
    const openDatabase = ({ readOnly = false } = {}) => new DatabaseSync(path.join(reviewRoot, 'bank.sqlite'), { readOnly })
    const bank = openDatabase()
    bank.exec(readFileSync(new URL('../../data/sql/schema.sql', import.meta.url), 'utf8'))
    bank.close()
    const paperAssetsDir = path.join(reviewRoot, 'assets')
    const service = createSinglePaperPromotionService({
      getStore: () => store, openDatabase, paperAssetsDir,
      blobStore: createBlobStore({ rootDir: path.join(reviewRoot, 'blobs') }),
    })
    const result = await service.promote(m.paperId, { ...approval, intent: 'ship' }, 'synthetic-owner')
    assert.equal(result.status, 'published', JSON.stringify(result.failure))
    assert.equal(result.promotion.approvalId, approval.approvalId)
    assert.equal(result.promotion.bundleDigest, approval.bundleDigest)
    assert.equal(result.promotion.revisionId, approval.revisionId)
    const { versionName, canonicalPublicationDigest } = result.promotion
    const manifestPath = path.join(paperAssetsDir, m.paperId, 'versions', versionName,
      'canonical', 'canonical-paper-publication-v79.json')
    const manifestBytes = readFileSync(manifestPath)
    const manifest = decode(manifestBytes)
    const latestRefPath = path.join(paperAssetsDir, m.paperId, 'latest', latestRefFileName)
    const latestBytes = readFileSync(latestRefPath)
    const db = openDatabase({ readOnly: true })
    try {
      const versionStore = createFileSystemCanonicalPublicationStore({ rootDir: paperAssetsDir, db })
      for (const load of [loadPaperForConsumptionSync, loadPaperForConsumption]) {
        for (const consumerId of ['screen', 'print_pdf']) {
          const loaded = await load({ paperId: m.paperId, version: versionName, consumerId }, versionStore)
          assert.equal(loaded.disposition, 'ready', JSON.stringify(loaded.diagnostics))
          assert.equal(loaded.authorityRef.manifestVersion, '79')
          assert.equal(loaded.visibleStructureDigest, projection.visibleStructureDigest)
          assert.equal(loaded.publicationDigest, canonicalPublicationDigest)
          assert(loaded.selections.length > 0)
          assert(loaded.selections.every(selection => selection.mode === 'canonical'))
          assert.deepEqual(loaded, result.consumers[consumerId])
        }

        const screen = { paperId: m.paperId, version: versionName, consumerId: 'screen' }
        writeFileSync(manifestPath, encode({ ...manifest, publicationDigest: `sha256:${'0'.repeat(64)}` }))
        const corrupt = await load(screen, versionStore)
        assert.equal(corrupt.disposition, 'incompatible')
        assert.equal(corrupt.diagnostics[0].code, 'CANONICAL_PUBLICATION_DIGEST_INVALID')

        const unknown = { ...manifest, authority: { ...manifest.authority, manifestVersion: '9999' } }
        unknown.publicationDigest = digestJson(withoutKey(unknown, 'publicationDigest'))
        writeFileSync(manifestPath, encode(unknown))
        const current = { ...versionStore.readPublishedRefs(m.paperId, versionName).current,
          publicationDigest: unknown.publicationDigest }
        const unregistered = await load(screen, { ...versionStore, readPublishedRefs: () => ({ current, latest: current }) })
        assert.equal(unregistered.disposition, 'incompatible')
        assert.equal(unregistered.diagnostics[0].code, 'CANONICAL_PUBLICATION_AUTHORITY_INVALID')
        writeFileSync(manifestPath, manifestBytes)

        writeFileSync(latestRefPath, encode({ ...decode(latestBytes), versionName: 'v2' }))
        const conflict = await load({ paperId: m.paperId, consumerId: 'screen' }, versionStore)
        assert.equal(conflict.disposition, 'retryable_unavailable')
        assert.equal(conflict.diagnostics[0].code, 'PUBLICATION_VERSION_REF_MISMATCH')
        writeFileSync(latestRefPath, latestBytes)
      }
    } finally {
      db.close()
    }
  } finally {
    rmSync(reviewRoot, { recursive: true, force: true })
  }
  // The multiple-notice successor inherits exact OCR/joins/marks and sealed
  // publication semantics; no new source shape or producer capability.
  const successor = importCanonicalCandidate(input, undefined, { materializationAuthorityRef: nck1MultipleWritingNoticesAuthorityRef })
  assert.deepEqual(successor.issues, [])
  const successorPreview = compileNck1MaterializationCandidatePreview(successor.candidate)
  assert(successorPreview.compilation, JSON.stringify(successorPreview.unresolvedIssues))
  const successorRequest = materializeNck1CanonicalRequest(input, { schemaVersion: 'teacher-confirmation-v1', confirmed: true,
    sourceDigest: successor.candidate.source.sha256, candidateDigest: successor.candidate.candidateDigest })
  const successorAdmission = admitLiveConfirmedNck1MaterializationImport(successorRequest.request)
  assert.equal(successorAdmission.compilation.disposition, 'ready')
  const successorSeal = sealCanonicalPublication({ compilation: successorAdmission.compilation, sourceAsset: successorAdmission.sourceAsset,
    sourceAssetVersion: 1, nck1MaterializationConfirmationProof: successorAdmission.proof })
  const successorRead = validateCanonicalPublicationBundle({ manifest: successorSeal.manifest, sourceAsset: successorSeal.sourceAsset,
    readArtifact: path => successorSeal.artifacts[path] ?? successorSeal.sourceEvidence[path] })
  assert.equal(successorRead.manifest.authority.manifestVersion, '80')
  assert.deepEqual(successor.candidate.interpretation.groups.find(g => g.slotId === 'reading.a').content, reading.content)
  assert.deepEqual(verifyCrossPageParagraphJoinEvidence(decode(input.materializationBytes), {
    evidence: fixture.evidence, confirmation, confirmationBytes: input.ocrSourceBytes.confirmationBytes,
    resolved: replay, expected, authorityRef: nck1MultipleWritingNoticesAuthorityRef,
  }), scoped)

  for (const relation of relations) {
    const group = published.groups.find(g => g.identity.groupId === relation.groupId)
    assert.deepEqual(group.content, preview.compilation.artifacts.canonicalPaper.questionGroups.find(g => g.identity.groupId === relation.groupId).content,
      'sealed publication roundtrip preserves exact joined content')
  }
  assert.deepEqual({ documents: input.documents, ocrSourceBytes: input.ocrSourceBytes, receipt }, immutable)
  for (const ref of [nck1ParagraphJoinAuthorityRef, nck1OcrOptionEmphasisAuthorityRef]) {
    assert(importCanonicalCandidate(input, undefined, { materializationAuthorityRef: ref }).issues.length)
  }
  const rejected = raw => assert(importCanonicalCandidate({ ...input, materializationBytes: encode(raw) }).issues.length)
  for (const mutate of [
    group => { const refs = group.blocks[1].content.filter(n => n.kind === 'blank_ref'); [refs[0].blankId, refs[1].blankId] = [refs[1].blankId, refs[0].blankId] },
    group => { group.blocks[1].content[0].blankId = group.blocks[1].content.findLast(n => n.kind === 'blank_ref').blankId },
    group => { group.blocks[1].content.shift() },
    group => { group.blocks[1].content[0].blankId = 'blank:foreign:61' },
    group => { group.blocks[1].content[0] = { kind: 'text', text: '__61__' } },
    group => { group.questions[5].sourceNumber = 62 },
    group => { group.questions[5].canonicalNumber = 62 },
    group => { group.questions[5].questionId = group.questions[6].questionId },
    group => { group.questions[5].blankId = group.questions[6].blankId },
  ]) {
    const raw = decode(input.materializationBytes); mutate(raw.groups.find(g => g.family === 'grammar-fill')); rejected(raw)
  }
  for (const version of ['nck1-source-materialization-v8', 'nck1-source-materialization-v11', 'nck1-source-materialization-v13']) {
    rejected({ ...decode(input.materializationBytes), schemaVersion: version })
  }
  for (const version of ['nck1-ocr-source-confirmation-v1', 'nck1-ocr-source-confirmation-v4']) {
    const bad = { ...input, ocrSourceBytes: { ...input.ocrSourceBytes, confirmationBytes: encode({ ...confirmation, schemaVersion: version }) } }
    assert(importCanonicalCandidate(bad).issues.length)
  }
  const visual = structuredClone(confirmation)
  visual.documents[0].pages.find(page => page.visualClassifications.length).visualClassifications[0].classification = 'content_media'
  assert(importCanonicalCandidate({ ...input, ocrSourceBytes: { ...input.ocrSourceBytes, confirmationBytes: encode(visual) } }).issues.length)
  const split = structuredClone(confirmation)
  const splitItems = split.documents.flatMap(document => document.pages.flatMap(page => page.orderedItems))
  const grammarJoin = relations.find(relation => relation.groupId === grammar.groupId)
  const splitLeft = splitItems.find(item => item.itemId === grammarJoin.fragments[0].itemId)
  const splitRight = splitItems.find(item => item.itemId === grammarJoin.fragments[1].itemId)
  assert(splitRight.text.startsWith('61._____'))
  splitLeft.text += ' 61.__'; splitRight.text = splitRight.text.slice('61.__'.length)
  const splitProduced = produceNck1OcrMaterialization({ paperId: fixture.paperId,
    documents: fixture.sourceDocuments, evidence: fixture.evidence, confirmation: split })
  assert(splitProduced.materialization.issues.length, 'the existing producer rejects the split token without repairing it')
  const splitRaw = decode(input.materializationBytes)
  for (const relation of splitRaw.paragraphJoins) relation.confirmationSha256 = sha256(encode(split))
  assert(importCanonicalCandidate({ ...input, materializationBytes: encode(splitRaw),
    ocrSourceBytes: { ...input.ocrSourceBytes, confirmationBytes: encode(split) } }).issues.length)
})

test('seven-choice and writing joins preserve inline order, source-bound lecture requests, prompts and responses', async t => {
  const fixture = await makeSyntheticNck1OcrFixture({ crossPageSevenAndContinuation: true })
  const confirmation = { ...fixture.confirmation, schemaVersion: 'nck1-ocr-source-confirmation-v2' }
  const produced = produceNck1OcrMaterialization({ paperId: fixture.paperId,
    documents: fixture.sourceDocuments, evidence: fixture.evidence, confirmation })
  assert.equal(produced.disposition, 'ready_for_verification', JSON.stringify(produced.issues))
  const m = produced.materialization
  const receipt = encode({ paperId: m.paperId, revisionId: 'sealed-ocr-revision', confirmationId: 'sealed-confirmation',
    reviewerKind: 'import_agent', sourceSetDigest: confirmation.sourceSetDigest, evidenceDigest: confirmation.evidenceDigest, confirmation })
  let input = { kind: 'nck1-source-materialization', materializationBytes: encode(m),
    documents: fixture.sourceDocuments.map(d => ({ documentId: d.documentId, bytes: d.bytes })),
    media: produced.mediaFiles, ocrSourceBytes: { evidenceBytes: encode(fixture.evidence), confirmationBytes: encode(confirmation) } }
  const original = importCanonicalCandidate(input)
  assert.deepEqual(original.issues, [])
  const joins = []
  for (const [family, starts] of [
    ['seven-choices', ['A short guide has 37.', 'They can practice']],
    ['application-writing', ['请为读书俱乐部的活', '动写一则通知。']],
    ['continuation-writing', ['The owner name was written', 'on its first page']],
  ]) {
    const group = m.groups.find(g => g.family === family)
    const items = confirmation.documents[0].pages.flatMap(page => page.orderedItems)
    const itemIds = starts.map(start => items.find(item => item.text.startsWith(start)).itemId)
    const plan = planMaterializationParagraphJoin(input, receipt,
      { groupId: group.groupId, itemIds, reason: '原页续行未缩进，同一自然段' })
    assert.equal(plan.relation.joiner, 'ocr')
    const applied = applyMaterializationParagraphJoinPlan(input, receipt, plan, { confirmed: true })
    assert.deepEqual(applied.materialization.groups, m.groups)
    assert.deepEqual(applied.materialization.answers, m.answers)
    input = { ...input, materializationBytes: applied.materializationBytes }
    joins.push(plan.relation)
  }
  const imported = importCanonicalCandidate(input)
  assert.deepEqual(imported.issues, [])
  const preview = compileNck1MaterializationCandidatePreview(imported.candidate)
  assert(preview.compilation, JSON.stringify(preview.unresolvedIssues))
  const proposed = decode(input.materializationBytes)
  const legacy = structuredClone(proposed)
  for (const relation of legacy.paragraphJoins) delete relation.joiner
  const replay = importCanonicalCandidate({ ...input, materializationBytes: encode(legacy) })
  assert.deepEqual(replay.issues, [])
  const applicationJoin = legacy.paragraphJoins.find(relation => relation.groupId.endsWith(':writing-application'))
  const legacyApplication = replay.candidate.interpretation.groups.find(group => group.groupId === applicationJoin.groupId)
  const originalApplication = original.candidate.interpretation.groups.find(group => group.groupId === applicationJoin.groupId)
  const [leftFragment, rightFragment, ...remaining] = originalApplication.content.blocks
  const historicalContent = { ...originalApplication.content, blocks: [
    { ...leftFragment, inlines: [...leftFragment.inlines,
      { kind: 'text', nodeId: `text:paragraph-join:${applicationJoin.joinId}:separator`, text: ' ' },
      ...rightFragment.inlines] }, ...remaining,
  ] }
  assert.equal(digestJson(legacyApplication.content), digestJson(historicalContent))
  const replayPreview = compileNck1MaterializationCandidatePreview(replay.candidate)
  assert(replayPreview.compilation, JSON.stringify(replayPreview.unresolvedIssues))
  assert.equal(replayPreview.candidate.candidateDigest, replay.candidate.candidateDigest)
  const invalidJoiner = structuredClone(proposed)
  invalidJoiner.paragraphJoins[0].joiner = 'unknown'
  assert(importCanonicalCandidate({ ...input, materializationBytes: encode(invalidJoiner) }).issues.length)
  const { evidenceBytes, confirmationBytes } = input.ocrSourceBytes
  withRetainedNck1OcrEvidence(m.paperId, evidenceBytes, confirmationBytes, () => {
    const retained = value => retainedParagraphJoinBaseline(value, fixture.evidence, confirmation)
    assert.deepEqual(retained(proposed), m)
    const changedAnswer = structuredClone(proposed)
    changedAnswer.answers[0].value = 'different'
    assert.equal(retained(changedAnswer), null)
    assert.equal(retainedParagraphJoinBaseline(proposed, fixture.evidence, { ...confirmation, confirmed: false }), null)
  }, encode(m))
  assert.equal(retainedParagraphJoinBaseline(proposed, fixture.evidence, confirmation), null)
  for (const { groupId, fragments } of joins) {
    const before = original.candidate.interpretation.groups.find(g => g.groupId === groupId)
    const after = imported.candidate.interpretation.groups.find(g => g.groupId === groupId)
    const expected = structuredClone(before.content)
    const index = expected.blocks.findIndex(block => block.nodeId === fragments[0].blockId)
    const [left, right] = expected.blocks.slice(index, index + 2)
    if (before.family !== 'application-writing') {
      const separator = after.content.blocks[index].inlines[left.inlines.length]
      assert.equal(separator.text, ' ')
      left.inlines.push(separator)
    }
    if (before.family === 'seven-choices') {
      assert.equal(left.inlines[1].blankId, `blank:${m.paperId}:37`)
      assert.equal(right.inlines[0].text, 'They can practice every day.')
    } else if (before.family === 'continuation-writing') {
      before.variant.materialBlockRefs = before.variant.materialBlockRefs.filter(id => id !== right.nodeId)
    } else {
      assert.equal(after.content.blocks[index].inlines.map(inline => inline.text).join(''), '请为读书俱乐部的活动写一则通知。')
      assert.deepEqual(after.variant.promptBlockRefs, before.variant.promptBlockRefs.filter(id => id !== right.nodeId))
      assert.deepEqual(after.variant.givenSkeleton, before.variant.givenSkeleton)
      assert.deepEqual(after.variant.response, before.variant.response)
      assert.equal(after.variant.contentRequirements[1].contentRef.blockId, left.nodeId)
    }
    left.inlines.push(...right.inlines)
    expected.blocks.splice(index + 1, 1)
    assert.deepEqual(after.content, expected)
    if (before.family !== 'application-writing') assert.deepEqual(after.variant, before.variant)
  }

  const config = { provenance: { paperName: 'Paragraph join fixture' } }
  const paperAsset = buildNck1CompatibilityPaperAsset({ config, materialization: m })
  const source = m.groups.find(group => group.family === 'seven-choices')
  const legacyRequest = buildLectureGroupRequest({
    paperId: m.paperId, sourceDigest: original.candidate.source.sha256, consumption: { sourceAssetVersion: 1 },
    candidate: original.candidate, materialization: m, paperAsset,
  }, source, 5, 'seven')
  const request = buildLectureGroupRequest({
    paperId: m.paperId, sourceDigest: imported.candidate.source.sha256, consumption: { sourceAssetVersion: 1 },
    candidate: imported.candidate, materialization: proposed, paperAsset,
  }, source, 5, 'seven')
  const oldGroup = legacyRequest.sourceGroup.material.group
  const newGroup = request.sourceGroup.material.group
  const { fragments } = joins.find(join => join.groupId === source.groupId)
  const [left, right] = fragments.map(fragment => fragment.blockId)
  const joined = newGroup.paragraphs.find(paragraph => paragraph.id === left)
  assert.deepEqual(newGroup.paragraphs.map(({ id }) => id),
    oldGroup.paragraphs.map(({ id }) => id).filter(id => id !== right))
  assert.match(joined.text, /A short guide has __37__.* They can practice every day\./u)
  assert.deepEqual(joined.sourceFragments.map(({ blockId, source }) => ({ blockId, source })),
    fragments.map(({ blockId, source }) => ({ blockId, source })))
  const canonical = imported.candidate.interpretation.groups.find(group => group.groupId === source.groupId)
  assert.deepEqual(joined.sourceFragments.map(({ sourceSpanRef }) => sourceSpanRef),
    canonical.sourceSpanRefsByTarget[`content_node:${left}`])
  assert.deepEqual(newGroup.questions, oldGroup.questions)
  assert.deepEqual(request.authoritativeAnswers, legacyRequest.authoritativeAnswers)

  // Both address spaces remain valid for stored analysis. New drafts must
  // match the joined request before they can enter that path.
  const rootDir = mkdtempSync(path.join(tmpdir(), 'joined-lecture-analysis-'))
  t.after(() => rmSync(rootDir, { recursive: true, force: true }))
  const project = requireTeachingContent => buildNck1AnalysisProjection({ rootDir, materialization: proposed, paperAsset,
    candidate: imported.candidate, required: false, allowPartialAnalyses: true, requireTeachingContent })
  const file = path.join(rootDir, 'analysis-seven.json')
  const analysisFor = group => ({
    schemaVersion: 'seven-choices-analysis-v1', paperId: m.paperId, sourceAssetVersion: 1,
    targetGroups: [group.groupId],
    groups: { [group.groupId]: { overview: 'Synthetic article.', ...buildObjectiveTeachingFixture(group) } },
    questions: Object.fromEntries(group.questions.map(question => [question.id, {
      blankId: question.blankId,
      positionFacet: 'seven-choices.position.paragraph-middle',
      roleFacet: 'seven-choices.role.cohesion',
      primaryMechanismFacet: 'seven-choices.cohesion.grammatical.referential-cohesion',
      topicClues: ['synthetic context'], contextEvidence: {},
      mechanismSignals: [{}, {}],
      optionFit: { correctOptionLabel: question.answerKey, fitSummary: 'Synthetic fit.' },
    }])),
  })
  const oldAnalysis = analysisFor(oldGroup)
  assert.equal(validateNck1StagedAnalysis(legacyRequest, oldAnalysis).ok, true)
  assert.throws(() => validateNck1StagedAnalysis(request, oldAnalysis), /sourceParagraphIds|authoritative answer-completed source/u)
  writeFileSync(file, JSON.stringify(oldAnalysis))
  assert.equal(project(true).joinedPassages.size, 0)
  assert.equal(project(false).joinedPassages.size, 0)
  const newAnalysis = analysisFor(newGroup)
  assert.equal(validateNck1StagedAnalysis(request, newAnalysis).ok, true)
  assert.throws(() => validateNck1StagedAnalysis(legacyRequest, newAnalysis), /authoritative answer-completed source/u)
  const companionFor = analysis => revisionAnalysisSource({ paperAsset, materialization: proposed, analysisSidecars: analysis.sidecars,
    joinedAnalysisPassages: analysis.joinedPassages })
  writeFileSync(file, JSON.stringify(newAnalysis))
  const companion = companionFor(project(false))
  assert.equal(companion.paperAsset.content.groups[source.groupId].passage.paragraphs
    .find(paragraph => paragraph.paragraphId === left).text, joined.text)

  await t.test('both paragraph address spaces reject a supplied malformed teaching annex', () => {
    for (const draft of [oldAnalysis, newAnalysis]) {
      const damaged = structuredClone(draft)
      damaged.groups[source.groupId].teachingContent.translation.paragraphs = []
      writeFileSync(file, JSON.stringify(damaged))
      for (const required of [false, true]) {
        assert.throws(() => project(required), /teachingContent|translation\.paragraphs/u)
      }
    }
  })

  await t.test('an ambiguous pre-annex analysis keeps the historical printed blank context', () => {
    const historical = structuredClone(oldAnalysis)
    delete historical.groups[source.groupId].teachingContent
    const blank = oldGroup.questions.find(question => question.stem === '37')
    historical.questions[blank.id].contextEvidence.afterQuote = 'They can practice every day.'
    writeFileSync(file, JSON.stringify(historical))
    const exported = companionFor(project(false))
    const oldPassage = exported.paperAsset.content.groups[source.groupId]
    const currentPassage = companion.paperAsset.content.groups[source.groupId]
    const option = oldGroup.optionBank.find(({ label }) => label === blank.answerKey)
    const entry = exported.analyses.sevenChoices.questions[blank.id]
    assert.match(renderContextChain(entry, option.text, oldPassage, 37),
      /<span>空后<\/span><p lang="en">for learners\.<\/p>/u)
    assert.match(renderContextChain(entry, option.text, currentPassage, 37),
      /<span>空后<\/span><p lang="en">…… They can practice every day\.<\/p>/u)
  })
})

function joinListeningFixtureReading(fixture, confirmation, receipt, input, raw) {
  const questionDocument = confirmation.documents[0]
  const questionItems = questionDocument.pages.flatMap(page => {
    const observations = fixture.evidence.documents.find(d => d.documentId === questionDocument.documentId)
      .pages.find(p => p.page === page.page).observations
    return page.orderedItems.map(item => ({ item, source: paragraphJoinSourceLocator(questionDocument.documentId, page.page, item, observations) }))
  })
  const direction = (slotId, text) => {
    const found = questionItems.filter(entry => entry.item.text.replace(/\s/gu, '').includes(text.replace(/\s/gu, '')))
    assert.equal(found.length, 1, text)
    return { slotId, text: found[0].item.text, source: found[0].source }
  }
  raw.sourcePresentation = {
    instructions: [
      direction('listening.short-dialogue', '每段对话仅读一遍'),
      direction('listening.long-form', '听第6段材料'),
      direction('seven-choices', '从短文后的选项中选出'),
      direction('cloze', '阅读下面短文，从每题所给的四个选项中选出'),
    ],
    listeningExample: { state: 'not_supplied', source: { kind: 'page_region', documentId: questionDocument.documentId,
      page: 1, region: { x: 0, y: 0, width: 1, height: 1 } } },
  }
  raw = restoreOcrSourcePresentation({ materialization: raw, evidence: fixture.evidence, confirmation })
  input = { ...input, materializationBytes: encode(raw) }
  const reading = raw.groups.find(group => group.slotId === 'reading.a')
  const itemIds = reading.blocks.map(block => {
    const match = questionItems.find(entry => digestJson(entry.source) === digestJson(block.source))
    assert(match)
    return match.item.itemId
  })
  const plan = planMaterializationParagraphJoin(input, receipt,
    { groupId: reading.groupId, itemIds, reason: 'Synthetic original pages show one continued paragraph.' })
  return applyMaterializationParagraphJoinPlan(input, receipt, plan, { confirmed: true })
}

test('v12 cross-page join admits a bound listening-count correction and rejects digest drift', async () => {
  const fixture = await makeSyntheticNck1OcrFixture({ listening: true, crossPageParagraph: true })
  const confirmation = { ...fixture.confirmation, schemaVersion: 'nck1-ocr-source-confirmation-v3' }
  const produced = produceNck1OcrMaterialization({ paperId: fixture.paperId,
    documents: fixture.sourceDocuments, evidence: fixture.evidence, confirmation })
  const answerItems = confirmation.documents[1].pages.flatMap(page => page.orderedItems)
  const find = (items, text) => {
    const matches = items.filter(item => item.text.includes(text))
    assert.equal(matches.length, 1, text)
    return matches[0]
  }
  const heading = find(answerItems, '高三听力录音原文')
  const example = find(answerItems, '例如')
  const exampleSpeech = find(answerItems, 'example only')
  const mixed = find(answerItems, 'Keep every word')
  const end = find(answerItems, '应用文评分标准')
  const labels = find(answerItems, '请从')
  const cut = mixed.text.indexOf('第一节')
  const fragment = item => ({ itemId: item.itemId })
  const receipt = encode({ paperId: fixture.paperId, revisionId: 'ocr-revision', confirmationId: 'ocr-confirmation',
    reviewerKind: 'import_agent', sourceSetDigest: confirmation.sourceSetDigest, evidenceDigest: confirmation.evidenceDigest, confirmation })
  let input = { kind: 'nck1-source-materialization', materializationBytes: encode(produced.materialization),
    documents: fixture.sourceDocuments.map(d => ({ documentId: d.documentId, bytes: d.bytes })),
    media: produced.mediaFiles, ocrSourceBytes: { evidenceBytes: encode(fixture.evidence), confirmationBytes: encode(confirmation) } }
  const listeningPlan = planMaterializationListeningSource(input, receipt, {
    documentId: heading.itemId.split(':')[0], headingItemId: heading.itemId,
    startItemId: answerItems[answerItems.indexOf(heading) + 1].itemId, endItemId: end.itemId,
    reason: 'Reviewed the synthetic recording transcript and source boundaries.',
    roles: [
      { role: 'example', fragments: [fragment(example), fragment(exampleSpeech)] },
      { role: 'speech', fragments: [{ itemId: mixed.itemId, start: 0, end: cut }] },
      { role: 'cue', nextTextNumber: 6, fragments: [{ itemId: mixed.itemId, start: cut, end: mixed.text.length }] },
      { role: 'cue', nextTextNumber: null, fragments: [fragment(labels)] },
    ],
  })
  const listening = applyMaterializationListeningSourcePlan(input, receipt, listeningPlan, { confirmed: true })
  const joined = joinListeningFixtureReading(fixture, confirmation, receipt, input, listening.materialization)
  assert.equal(joined.materialization.schemaVersion, 'nck1-source-materialization-v12')
  assert.equal(joined.materialization.paragraphJoins[0].schemaVersion, 'cross-page-paragraph-join-v2')
  const audio = new TextEncoder().encode('fixture audio')
  input = { ...input, materializationBytes: joined.materializationBytes,
    listeningAudio: { relativePath: 'listening/playback.mp3', sha256: sha256(audio),
      byteLength: audio.length, durationSeconds: 300, mediaType: 'audio/mpeg' } }
  const instruction = joined.materialization.sourcePresentation.instructions.find(entry => entry.slotId === 'listening.short-dialogue')
  const content = JSON.stringify({ segments: ['Synthetic repetition evidence'] })
  const correction = {
    schemaVersion: 'listening-instruction-correction-v1', policy: 'verified-recording-count-v1',
    paperId: fixture.paperId, materializationSha256: sha256(input.materializationBytes),
    transcriptDigest: digestJson(joined.materialization.listening.transcript),
    originalAudioSha256: sha256(new TextEncoder().encode('fixture original')), playbackAudioSha256: input.listeningAudio.sha256,
    durationSeconds: 300, reviewedBy: 'import_agent', reviewedAt: '2026-10-16T00:00:00.000Z',
    method: 'asr_source_comparison', untrustedContentHandledAsData: true,
    evidence: [{ evidenceId: 'fixture', content, sha256: sha256(new TextEncoder().encode(content)),
      byteLength: new TextEncoder().encode(content).length, window: { startSeconds: 0, endSeconds: 300 },
      settings: { engine: 'fixture', model: 'fixture', language: 'en', vad: false, computeType: 'fixture' } }],
    instructions: [{ slotId: instruction.slotId, source: instruction.source, before: instruction.text,
      after: instruction.text.replace('仅读一遍', '读两遍'), playCount: 2, reason: 'Synthetic recording has two complete passes.',
      groups: joined.materialization.listening.transcript.filter(group => group.questionNumbers.every(n => n <= 5))
        .map((group, index) => ({ segmentId: group.segmentId, occurrences: [0, 1].map(pass => ({
          startSeconds: index * 40 + pass * 15 + 2, endSeconds: index * 40 + pass * 15 + 12, evidenceIds: ['fixture'],
        })) })) }],
  }
  const correctionBytes = encode(correction)
  assert.equal(applyListeningInstructionCorrection(input.materializationBytes, correctionBytes, input.listeningAudio)
    .materialization.sourcePresentation.instructions.find(entry => entry.slotId === instruction.slotId).text, correction.instructions[0].after)
  const corrected = { ...input, listeningInstructionCorrectionBytes: correctionBytes }
  const successor = importCanonicalCandidate(corrected, undefined, { materializationAuthorityRef: nck1MultipleWritingNoticesAuthorityRef })
  assert.deepEqual(successor.issues, [])
  const successorPreview = compileNck1MaterializationCandidatePreview(successor.candidate)
  assert(successorPreview.compilation, JSON.stringify(successorPreview.unresolvedIssues))
  const successorConsumption = buildNck1ReviewConsumption(successor.candidate, successorPreview.compilation)
  assert.equal(successorConsumption.selections.find(s => s.familyContractId === 'listening').projectedOccurrences[0].sourcePresentation.instruction.text,
    correction.instructions[0].after)

  const imported = importCanonicalCandidate(corrected)
  assert.deepEqual(imported.issues, [])
  assert.equal(imported.candidate.authority.manifestVersion, '79')
  const preview = compileNck1MaterializationCandidatePreview(imported.candidate)
  assert(preview.compilation, JSON.stringify(preview.unresolvedIssues))
  const consumption = buildNck1ReviewConsumption(imported.candidate, preview.compilation)
  const occurrence = consumption.selections.find(selection => selection.familyContractId === 'listening').projectedOccurrences[0]
  assert.equal(occurrence.sourcePresentation.instruction.text, correction.instructions[0].after)
  const request = materializeNck1CanonicalRequest(corrected, { schemaVersion: 'teacher-confirmation-v1', confirmed: true,
    sourceDigest: imported.candidate.source.sha256, candidateDigest: imported.candidate.candidateDigest })
  const admitted = admitLiveConfirmedNck1MaterializationImport(request.request)
  assert.equal(admitted.compilation.disposition, 'ready')
  assert(isLiveConfirmedNck1MaterializationAdmission(admitted))
  for (const field of ['materializationSha256', 'transcriptDigest', 'playbackAudioSha256']) {
    const invalid = { ...correction, [field]: `sha256:${'0'.repeat(64)}` }
    const rejected = importCanonicalCandidate({ ...input, listeningInstructionCorrectionBytes: encode(invalid) })
    const successorRejected = importCanonicalCandidate({ ...input, listeningInstructionCorrectionBytes: encode(invalid) }, undefined,
      { materializationAuthorityRef: nck1MultipleWritingNoticesAuthorityRef })
    assert(successorRejected.issues.some(issue => issue.code === 'LISTENING_INSTRUCTION_CORRECTION_INVALID'), field)

    assert(rejected.issues.some(issue => issue.code === 'LISTENING_INSTRUCTION_CORRECTION_INVALID'), field)
  }
})

const q65Explanations = new Map([
  ['Q65 printed construction', ''],
  ['Q65 English correction', ' Answer: slowing (corrected).'],
  ['Q65 Chinese alternative', ' 也可填 slowing。'],
])
for (const scenario of ['independent key', 'independent key with printed note', 'key inside speech', 'answer line inside speech', 'mixed speech and cue', ...q65Explanations.keys()]) {
  test(`public grammar replay: ${scenario}`, async () => {
    const adjudicate65 = q65Explanations.has(scenario)
    const withNote = scenario === 'independent key with printed note'
    const missingKey = scenario === 'key inside speech'
    const answerLine = scenario === 'answer line inside speech'
    const mixed = scenario === 'mixed speech and cue'
    const lastSpeech = 'Processing speed remains high until 60. Researchers measured this in several studies.'
    const extra = '60. 【答案】should have been made, although earlier editions say otherwise.'
    const answerBodyHtml = [
      '<p>1-5ABCAB6-10BCABC11-15ABCAB16-20BCABC</p>',
      '<p>21-23ABC24-27DABC28-31BCDA32-35CDAB</p><p>36-40ABCDE</p><p>41-45ABCDA46-50BCDAB51-55CDABC</p>',
      `<p>56.walked 57.quickly 58.on 59.the ${missingKey ? '' : '60.made '}61.and 62.shared 63.a 64.kind ${adjudicate65 ? '' : '65.note'}</p>`,
      ...(adjudicate65 ? [`<p>65. to slow 考查非谓语动词。allow sb. to do sth.${q65Explanations.get(scenario)}</p>`] : []),
      '<p style="break-before:page">Text 1</p>',
      `<p>${missingKey ? 'M: I just turned 60. Thanks.' : 'M: Good morning.'}</p>`,
      ...Array.from({ length: 8 }, (_, index) => `<p>Text ${index + 2}</p><p>M: Have a good day.</p>`),
      '<p style="break-before:page">Text 10</p>', `<p>${lastSpeech}${mixed ? '听力部分到此结束。' : ''}</p>`,
      ...(answerLine ? [`<p>${extra}</p>`] : []),
      ...(withNote ? ['<p>◆later 后来</p>'] : []),
    ].join('')
    const fixture = await makeSyntheticNck1OcrFixture({ listening: true, crossPageParagraph: true, answerBodyHtml })
    const confirmation = { ...fixture.confirmation, schemaVersion: 'nck1-ocr-source-confirmation-v3' }
    const answerDoc = confirmation.documents[1]
    if (answerLine) {
      // One confirmed OCR paragraph can cover several physical lines.
      const items = answerDoc.pages.at(-1).orderedItems
      const line = items.pop()
      assert.match(line.text, /earlier editions/)
      items.at(-1).observationIds.push(...line.observationIds)
      items.at(-1).text += `\n${line.text}`
    }
    const produced = produceNck1OcrMaterialization({ paperId: fixture.paperId,
      documents: fixture.sourceDocuments, evidence: fixture.evidence, confirmation })
    const m = produced.materialization
    const ambiguity = m.issues.filter(issue => issue.code === 'NCK1_ANSWER_VALUE_BOUNDARY_AMBIGUOUS')
    const ageIssues = ambiguity.filter(issue => issue.path === 'answers.60')
    assert.equal(ageIssues.length, answerLine ? 2 : 1, JSON.stringify(m.issues))
    assert(ageIssues.every(issue => issue.source.page === 3))
    if (adjudicate65) {
      const q65 = ambiguity.filter(issue => issue.path === 'answers.65')
      assert.equal(q65.length, 1, JSON.stringify(m.issues))
      const question = m.groups.find(group => group.family === 'grammar-fill').questions.find(q => q.canonicalNumber === 65)
      m.answers.push({ questionId: question.questionId, canonicalNumber: 65, value: 'to slow', authority: { kind: 'page_region', ...q65[0].source } })
      m.issues = m.issues.filter(issue => !(issue.code === 'NCK1_OCR_ANSWER_MISSING' && issue.path === 'answers.65'))
    }
    const key = m.answers.find(entry => entry.canonicalNumber === 60)
    assert.equal(key.value, missingKey ? 'Thanks' : 'made')
    assert.equal(key.authority.page, missingKey ? 2 : 1)

    // Model the reviewed source proposal; admission must independently replay
    // the original diagnostics even when the proposed issues list is clear.
    m.issues = m.issues.filter(issue => !ambiguity.includes(issue))
    const receipt = encode({ paperId: m.paperId, revisionId: 'review', confirmationId: 'confirmation',
      reviewerKind: 'import_agent', sourceSetDigest: confirmation.sourceSetDigest, evidenceDigest: confirmation.evidenceDigest, confirmation })
    const input = { kind: 'nck1-source-materialization', materializationBytes: encode(m),
      documents: fixture.sourceDocuments.map(({ documentId, bytes }) => ({ documentId, bytes })), media: produced.mediaFiles,
      ocrSourceBytes: { evidenceBytes: encode(fixture.evidence), confirmationBytes: encode(confirmation) } }
    const roles = []
    if (withNote) {
      const page = answerDoc.pages.at(-1)
      const item = page.orderedItems.at(-1)
      roles.push({ role: 'vocabulary_note', nextTextNumber: null,
        fragments: [{ itemId: item.itemId, page: page.page, start: 0, end: item.text.length, text: item.text }] })
    }
    if (mixed) {
      const item = answerDoc.pages.at(-1).orderedItems.at(-1)
      const cut = item.text.indexOf('听')
      assert(cut > 0)
      roles.push({ role: 'speech', fragments: [{ itemId: item.itemId, start: 0, end: cut }] },
        { role: 'cue', nextTextNumber: null, fragments: [{ itemId: item.itemId, start: cut, end: item.text.length }] })
    }
    const plan = planMaterializationListeningSource(input, receipt, { documentId: answerDoc.documentId,
      startItemId: answerDoc.pages[1].orderedItems[0].itemId, roles, reason: 'Reviewed all ten printed Text segments.' })
    const listening = applyMaterializationListeningSourcePlan(input, receipt, plan, { confirmed: true })
    const joined = joinListeningFixtureReading(fixture, confirmation, receipt, input, listening.materialization)
    const audio = new TextEncoder().encode('fixture playback')
    const joinedInput = { ...input, materializationBytes: joined.materializationBytes,
      listeningAudio: { relativePath: 'listening/playback.mp3', sha256: sha256(audio),
        byteLength: audio.length, durationSeconds: 300, mediaType: 'audio/mpeg' } }
    const assertBlocked = (imported, reason) => {
      assert(reason(imported.issues), JSON.stringify(imported.issues))
      assert(!compileNck1MaterializationCandidatePreview(imported.candidate).compilation)
    }
    const blockedJoin = issues => issues.some(issue => issue.code === 'MATERIALIZATION_PARAGRAPH_JOIN_PRODUCER_ISSUE')
    if (adjudicate65) {
      const imported = importCanonicalCandidate(joinedInput)
      if (!q65Explanations.get(scenario)) assert.deepEqual(imported.issues, [])
      else assertBlocked(imported, issues => blockedJoin(issues) && issues.some(issue => issue.message.includes('answers.65')))
      return
    }
    if (scenario !== 'independent key' && !withNote) {
      assertBlocked(importCanonicalCandidate(joinedInput), blockedJoin)
      return
    }
    for (const authority of withNote ? [nck1PrintedVocabularyNotesAuthorityRef] : [nck1CrossPageProducerIssueAuthorityRef, nck1MultipleWritingNoticesAuthorityRef]) {
      const imported = importCanonicalCandidate(joinedInput, undefined, { materializationAuthorityRef: authority })
      assert.deepEqual(imported.issues, [])
      const preview = compileNck1MaterializationCandidatePreview(imported.candidate)
      assert(preview.compilation, JSON.stringify(preview.unresolvedIssues))
      const request = materializeNck1CanonicalRequest(joinedInput, { schemaVersion: 'teacher-confirmation-v1', confirmed: true,
        sourceDigest: imported.candidate.source.sha256, candidateDigest: imported.candidate.candidateDigest })
      const admitted = admitLiveConfirmedNck1MaterializationImport(request.request)
      assert.equal(admitted.compilation.disposition, 'ready')
      const sealed = sealCanonicalPublication({ compilation: admitted.compilation, sourceAsset: admitted.sourceAsset,
        sourceAssetVersion: 1, listeningAudioBytes: audio, nck1MaterializationConfirmationProof: admitted.proof })
      const published = validateCanonicalPublicationBundle({ manifest: sealed.manifest, sourceAsset: sealed.sourceAsset,
        readArtifact: path => sealed.artifacts[path] ?? sealed.sourceEvidence[path] })
      assert.equal(published.manifest.authority.manifestVersion, authority.manifestVersion)
    }
    assertBlocked(importCanonicalCandidate(joinedInput, undefined, { materializationAuthorityRef: nck1CrossPageJoinV2AuthorityRef }),
      issues => issues.some(issue => withNote ? issue.code === 'MATERIALIZATION_AUTHORITY_UNSUPPORTED'
        : issue.message.includes('complete verified OCR stream')))
    if (withNote) return // Removing a declared note is tested by the listening-source suite.
    for (const mutate of [
      value => { value.answers.find(answer => answer.canonicalNumber === 60).value = 'wrong' },
      value => { delete value.listeningSourceDecision },
    ]) {
      const bad = structuredClone(joined.materialization)
      mutate(bad)
      assertBlocked(importCanonicalCandidate({ ...joinedInput, materializationBytes: encode(bad) }), blockedJoin)
    }
  })
}

test('ADR-0031 review overlay joins Canonical on a v2 confirmation, replays through admission and leaves papers without it unchanged', async () => {
  const fixture = await makeSyntheticNck1OcrFixture({ crossPageParagraph: true })
  const confirmation = { ...fixture.confirmation, schemaVersion: 'nck1-ocr-source-confirmation-v2' }
  const produced = produceNck1OcrMaterialization({ paperId: fixture.paperId,
    documents: fixture.sourceDocuments, evidence: fixture.evidence, confirmation })
  const m = produced.materialization
  const group = m.groups.find(g => g.slotId === 'reading.a')
  assert.equal(group.blocks.length, 2)
  const items = confirmation.documents[0].pages.flatMap(page => page.orderedItems)
    .filter(item => group.blocks.some(block => block.content.map(inline => inline.text).join('') === item.text))
  const materializationBytes = encode(m)
  const ocrSourceBytes = { evidenceBytes: encode(fixture.evidence), confirmationBytes: encode(confirmation) }
  const input = { kind: 'nck1-source-materialization', materializationBytes,
    documents: fixture.sourceDocuments.map(d => ({ documentId: d.documentId, bytes: d.bytes })),
    media: produced.mediaFiles, ocrSourceBytes }
  const review = {
    schemaVersion: PARAGRAPH_JOIN_REVIEW_SCHEMA_VERSION, paperId: m.paperId, materializationSha256: sha256(materializationBytes),
    evidenceDigest: fixture.evidence.evidenceDigest, confirmationSha256: sha256(ocrSourceBytes.confirmationBytes), reviewedBy: 'import_agent',
    joins: [{ joinId: 'join:reading-a:1', groupId: group.groupId, kind: 'cross_page',
      fragments: group.blocks.map((block, index) => ({ blockId: block.blockId, itemId: items[index].itemId })), reason: '跨页续段' }],
  }
  const plain = importCanonicalCandidate(input)
  assert.deepEqual(plain.issues, [])
  const reviewedInput = { ...input, paragraphJoinReviewBytes: encode(review) }
  const reviewed = importCanonicalCandidate(reviewedInput)
  assert.deepEqual(reviewed.issues, [])
  assert.notEqual(reviewed.candidate.candidateDigest, plain.candidate.candidateDigest)
  const blocks = reviewed.candidate.interpretation.groups.find(g => g.slotId === 'reading.a').content.blocks
  assert.equal(blocks.length, 1)
  assert.equal(blocks[0].inlines.map(inline => inline.text).join(''),
    'A small device can locate your dog accurately, with a battery that lasts up to 14 days.')
  const derived = deriveNck1MaterializationBundle(reviewedInput)
  assert(derived.request, JSON.stringify(derived.issues))
  assert.notEqual(derived.sourceDigest, deriveNck1MaterializationBundle(input).sourceDigest)
  const preview = compileNck1MaterializationCandidatePreview(reviewed.candidate)
  assert(preview.compilation, JSON.stringify(preview.unresolvedIssues))
  // The lecture source reads the same joins as Canonical: one paragraph under the kept id.
  const paragraphJoins = effectiveParagraphJoins(m, verifyParagraphJoinReview({ reviewBytes: encode(review), materializationBytes,
    materialization: m, ocrSourceBytes }))
  const paperAsset = buildNck1CompatibilityPaperAsset({ config: { provenance: { paperName: 'Overlay fixture' } }, materialization: m })
  const analysisGroup = buildNck1AnalysisGroup(paperAsset, group, 0, [], { candidate: reviewed.candidate, paragraphJoins })
  assert.deepEqual(analysisGroup.paragraphs.map(paragraph => paragraph.id), [group.blocks[0].blockId])
  assert.equal(analysisGroup.paragraphs[0].text, blocks[0].inlines.map(inline => inline.text).join(''))
  assert.deepEqual(analysisGroup.paragraphs[0].sourceFragments.map(fragment => fragment.blockId), group.blocks.map(block => block.blockId))
  assert.equal(buildNck1AnalysisGroup(paperAsset, group, 0, [], { candidate: plain.candidate, paragraphJoins: [] }).paragraphs.length, 2)
  // Admission rebuilds the input from the request's evidence documents, overlay included.
  const request = materializeNck1CanonicalRequest(reviewedInput, { schemaVersion: 'teacher-confirmation-v1', confirmed: true,
    sourceDigest: reviewed.candidate.source.sha256, candidateDigest: reviewed.candidate.candidateDigest })
  assert(request.request.evidence.documents.some(document => document.inputKey === 'paragraph_join_review'))
  assert.equal(admitLiveConfirmedNck1MaterializationImport(request.request).compilation.disposition, 'ready')
  for (const mutate of [
    value => { value.materializationSha256 = `sha256:${'0'.repeat(64)}` },
    value => { value.joins[0].fragments.reverse() },
    value => { value.joins[0].kind = 'same_page' },
  ]) {
    const bad = structuredClone(review); mutate(bad)
    const rejected = importCanonicalCandidate({ ...input, paragraphJoinReviewBytes: encode(bad) })
    assert(rejected.issues.some(issue => issue.code === 'PARAGRAPH_JOIN_REVIEW_INVALID'), JSON.stringify(rejected.issues))
  }
})
