// Registered as part of verify-nck1-ocr-source-evidence, which held the render lane.
// verify-resource: browser-render
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, existsSync, writeFileSync, rmSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { makeSyntheticNck1OcrFixture } from '../../test-fixtures/paper-import/nck1-ocr-evidence-v1/fixture.mjs'
import { produceNck1OcrMaterialization } from '../../server/paper-import/nck1OcrMaterializationProducer.mjs'
import { resolveConfirmedNck1OcrEvidence } from '../../server/paper-import/nck1OcrSourceEvidence.mjs'
import { listeningSourceItems, resolveListeningSourceDecision } from '../../server/paper-import/listeningSourceDecision.mjs'
import { listeningTextMarkerNumber } from '../../server/paper-import/nck1DocxMaterializationProducer.mjs'
import { importCanonicalCandidate, compileNck1MaterializationCandidatePreview } from '../../shared/paper-canonical/compiler.mjs'
import { nck1ParagraphJoinAuthorityRef, nck1ListeningSourceDecisionAuthorityRef,
  nck1PrintedVocabularyNotesAuthorityRef, resolveCanonicalAuthority, validateJsonSchema } from '../../shared/paper-canonical/authority.mjs'
import { deriveNck1MaterializationBundle } from '../../server/paper-canonical/nck1MaterializationAdapter.mjs'
import { digestJson, sha256 } from '../../shared/paper-canonical/stable.mjs'
import { validateNck1SourceMaterialization } from '../../shared/paper-canonical/nck1SourceMaterialization.mjs'
import { planMaterializationListeningSource, applyMaterializationListeningSourcePlan } from './materialization-listening-source.mjs'
import { authorListeningSource } from './listening-source.mjs'
import { projectListeningSpokenText } from './lib-listening-segment-rule.mjs'
import { listeningSentenceTargets } from './listening-sentence-align.mjs'
import { materializeNck1CanonicalRequest, admitLiveConfirmedNck1MaterializationImport,
  isLiveConfirmedNck1MaterializationAdmission } from '../../server/paper-canonical/nck1MaterializationCanonicalRequest.mjs'
import { buildNck1ReviewConsumption } from '../../server/import-review/revisionProjection.mjs'

const encode = value => Buffer.from(JSON.stringify(value))
test('explicit vocabulary notes preserve print and dialogue and reject forged source spans', async () => {
  const f = await makeSyntheticNck1OcrFixture({ listening: 'vocabulary_notes' })
  const confirmation = { ...f.confirmation, schemaVersion: 'nck1-ocr-source-confirmation-v3' }
  const produced = produceNck1OcrMaterialization({ paperId: f.paperId, documents: f.sourceDocuments,
    evidence: f.evidence, confirmation })
  const answer = confirmation.documents[1]
  const items = answer.pages.flatMap(({ page, orderedItems }) => orderedItems.map(item => ({ ...item, page })))
  const find = text => {
    const matches = items.filter(item => item.text.includes(text))
    assert.equal(matches.length, 1, text)
    return matches[0]
  }
  const fragment = ({ itemId, page, text }) => ({ itemId, page, start: 0, end: text.length, text })
  const heading = find('高三听力录音原文')
  const mixed = find('Keep every word')
  const cut = mixed.text.indexOf('第一节')
  const notes = items.filter(item => item.text.startsWith('◆')).map(fragment)
  assert.equal(notes.length, 2)
  const options = { documentId: answer.documentId, headingItemId: heading.itemId,
    startItemId: items[items.indexOf(heading) + 1].itemId, endItemId: find('应用文评分标准').itemId,
    reason: 'Synthetic original has two standalone printed vocabulary notes after Text 6 speech.',
    roles: [
      { role: 'example', fragments: [find('例如'), find('example only')].map(({ itemId }) => ({ itemId })) },
      { role: 'speech', fragments: [{ itemId: mixed.itemId, end: cut }] },
      { role: 'cue', nextTextNumber: 6, fragments: [{ itemId: mixed.itemId, start: cut }] },
      { role: 'vocabulary_note', nextTextNumber: 7, fragments: notes },
      { role: 'cue', fragments: [{ itemId: find('请从').itemId }] },
    ] }
  const input = { kind: 'nck1-source-materialization', materializationBytes: encode(produced.materialization),
    documents: f.sourceDocuments.map(({ documentId, bytes }) => ({ documentId, bytes })), media: [],
    ocrSourceBytes: { evidenceBytes: encode(f.evidence), confirmationBytes: encode(confirmation) } }
  const receiptBytes = encode({ paperId: f.paperId, revisionId: 'ocr-revision', confirmationId: 'ocr-confirmation',
    reviewerKind: 'import_agent', sourceSetDigest: confirmation.sourceSetDigest,
    evidenceDigest: confirmation.evidenceDigest, confirmation })
  const plan = planMaterializationListeningSource(input, receiptBytes, options)
  const applied = applyMaterializationListeningSourcePlan(input, receiptBytes, plan, { confirmed: true })
  assert.equal(plan.decision.schemaVersion, 'listening-source-decision-v2')
  // The same sentence printed again elsewhere: each confirmed item is found by its place, not by its words alone.
  const confirmationBytes = encode(confirmation)
  const resolved = resolveConfirmedNck1OcrEvidence({ paperId: f.paperId, documents: f.sourceDocuments, evidence: f.evidence, confirmation, retainItemIds: true })
  assert.deepEqual(resolved.issues, [])
  const located = more => {
    const structures = new Map(resolved.structures), structure = structures.get(answer.documentId)
    structures.set(answer.documentId, { ...structure, body: [...structure.body, ...more(structure.body)] })
    const found = listeningSourceItems({ decision: plan.decision, documents: f.sourceDocuments, evidence: f.evidence, confirmation, confirmationBytes, resolved: { ...resolved, structures } })
    return [...found.items].map(([itemId, { index }]) => [itemId, index])
  }
  const once = located(() => [])
  assert(once.length > 10)
  assert.deepEqual(located(body => body.filter(part => part.kind === 'paragraph').map(part => ({ ...part,
    sourceIndex: { ...part.sourceIndex, region: { ...part.sourceIndex.region, y: part.sourceIndex.region.y + 0.0001 } } }))), once)
  assert.equal(applied.materialization.schemaVersion, 'nck1-source-materialization-v16')
  assert.deepEqual(applied.publicReplay.issues, [])
  assert(applied.publicReplay.admitted && applied.publicReplay.compiled)
  const { candidate } = importCanonicalCandidate({ ...input, materializationBytes: applied.materializationBytes })
  const { compilation } = compileNck1MaterializationCandidatePreview(candidate)
  const consumption = buildNck1ReviewConsumption(candidate, compilation)
  assert.equal(consumption.authorityRef.manifestVersion, '85')
  const withoutNotes = structuredClone(options)
  withoutNotes.roles.splice(3, 1)
  const baseline = planMaterializationListeningSource(input, receiptBytes, withoutNotes)
  assert.equal(baseline.decision.schemaVersion, 'listening-source-decision-v1')
  const old = applyMaterializationListeningSourcePlan(input, receiptBytes, baseline, { confirmed: true })
  assert.equal(old.materialization.schemaVersion, 'nck1-source-materialization-v10')
  assert(old.publicReplay.admitted && old.publicReplay.compiled)
  const historical = resolveCanonicalAuthority(nck1ListeningSourceDecisionAuthorityRef).closure
  assert.deepEqual(validateJsonSchema(old.materialization, historical.schemas[old.materialization.schemaVersion]), [])
  const successor = resolveCanonicalAuthority(nck1PrintedVocabularyNotesAuthorityRef).closure
  assert.deepEqual(validateJsonSchema(applied.materialization, successor.schemas[applied.materialization.schemaVersion]), [])
  for (const [materializationBytes, authority] of [
    [applied.materializationBytes, nck1ListeningSourceDecisionAuthorityRef],
    [old.materializationBytes, nck1PrintedVocabularyNotesAuthorityRef],
  ]) {
    assert(deriveNck1MaterializationBundle({ ...input, materializationBytes }, authority).issues
      .some(({ code }) => code === 'MATERIALIZATION_AUTHORITY_UNSUPPORTED'))
  }
  const downgraded = { ...applied.materialization, schemaVersion: old.materialization.schemaVersion }
  assert(validateJsonSchema(downgraded, historical.schemas[downgraded.schemaVersion]).length)
  assert(validateNck1SourceMaterialization(downgraded).length)
  const transcript = applied.materialization.listening.transcript
  const segment = transcript[5]
  const { printedVocabularyNotes, ...print } = segment
  assert.deepEqual(print, baseline.transcriptAfter[5])
  assert.deepEqual(printedVocabularyNotes, notes)
  const spoken = projectListeningSpokenText(segment, transcript)
  assert.equal(spoken.sourceText, print.text)
  assert.match(spoken.text, /I am out of sorts\. The plan may go up in smoke\./u)
  assert.deepEqual(spoken.exclusions.filter(({ reason }) => reason === 'printed_vocabulary_note')
    .map(({ start, end, evidence }) => [spoken.text.slice(start, end), evidence]),
  notes.map(note => [' '.repeat(note.text.length), note]))
  assert.match(projectListeningSpokenText(print).text, /◆\s*out of sorts/u)
  const sentenceTarget = listeningSentenceTargets(applied.materialization)[5]
  assert.equal(sentenceTarget.sentences.at(-1).en, 'The plan may go up in smoke.')
  const shifted = { ...segment, text: segment.text.replace('I am', 'I have been') }
  assert.match(projectListeningSpokenText(shifted).text, /I have been out of sorts/u)

  for (const [mutate, message] of [
    [role => { role.fragments[0].page++ }, /confirmed page/u],
    [role => { const last = role.fragments.at(-1); last.end--; last.text = last.text.slice(0, -1) }, /complete item/u],
    [role => { role.fragments[0].start++; role.fragments[0].text = role.fragments[0].text.slice(1) }, /vocabulary note fragment/u],
    [role => { role.fragments[0].text = role.fragments[0].text.replace('烦', '惱') }, /exact text/u],
    [role => { role.fragments = [fragment(find('I am out of sorts'))] }, /vocabulary note fragment/u],
    [role => { role.nextTextNumber = 8 }, /tail of their declared Text/u],
  ]) {
    const request = structuredClone(options)
    mutate(request.roles[3])
    assert.throws(() => planMaterializationListeningSource(input, receiptBytes, request), message)
    const forged = structuredClone(applied.materialization)
    forged.listeningSourceDecision.roles[3] = request.roles[3]
    forged.listening.transcript[5].printedVocabularyNotes = request.roles[3].fragments
    const rejected = importCanonicalCandidate({ ...input, materializationBytes: encode(forged) })
    assert(rejected.issues.length, `public replay must reject ${message}`)
  }
  // A text review may take out all the declared notes, never some (BUB-675); a source that lacks them fails its replay.
  const cleaned = structuredClone(applied.materialization)
  delete cleaned.listening.transcript[5].printedVocabularyNotes
  cleaned.listening.transcript[5].text = segment.text.slice(0, segment.text.indexOf('\n◆'))
  assert.deepEqual(validateNck1SourceMaterialization(cleaned), [])
  assert(importCanonicalCandidate({ ...input, materializationBytes: encode(cleaned) }).issues.length)
  cleaned.listening.transcript[5].text = segment.text.slice(0, segment.text.lastIndexOf('\n◆'))
  assert(validateNck1SourceMaterialization(cleaned).length)
  const forged = structuredClone(applied.materialization)
  forged.listening.transcript[5].text += '\nM: This is a spoken line.'
  assert(validateNck1SourceMaterialization(forged).some(({ code }) => code === 'MATERIALIZATION_LISTENING_SOURCE_DECISION_INVALID'))
  const unbound = { ...input, materializationBytes: applied.materializationBytes }
  delete unbound.ocrSourceBytes
  assert(importCanonicalCandidate(unbound).issues.length)
})

test('bounded author decisions replay through public OCR import/compile and reject dropped or misaddressed source', async t => {
  const f = await makeSyntheticNck1OcrFixture({ listening: true })
  const confirmation = { ...f.confirmation, schemaVersion: 'nck1-ocr-source-confirmation-v3' }
  const produced = produceNck1OcrMaterialization({ paperId: f.paperId, documents: f.sourceDocuments, evidence: f.evidence, confirmation })
  const retained = structuredClone(produced)
  assert(produced.materialization.issues.some(issue => /LISTENING/u.test(issue.code)))
  const items = confirmation.documents[1].pages.flatMap(page => page.orderedItems)
  const find = text => {
    const matches = items.filter(item => item.text.includes(text))
    assert.equal(matches.length, 1, text)
    return matches[0]
  }
  const fragment = item => ({ itemId: item.itemId })
  const heading = find('高三听力录音原文'), example = find('例如'), exampleSpeech = find('example only')
  const mixed = find('Keep every word'), end = find('应用文评分标准')
  const labels = find('请从')
  const cut = mixed.text.indexOf('第一节')
  const input = { kind: 'nck1-source-materialization', materializationBytes: encode(produced.materialization),
    documents: f.sourceDocuments.map(d => ({ documentId: d.documentId, bytes: d.bytes })), media: [],
    ocrSourceBytes: { evidenceBytes: encode(f.evidence), confirmationBytes: encode(confirmation) } }
  const receipt = { paperId: f.paperId, revisionId: 'ocr-revision', confirmationId: 'ocr-confirmation',
    reviewerKind: 'import_agent', sourceSetDigest: confirmation.sourceSetDigest, evidenceDigest: confirmation.evidenceDigest, confirmation }
  const receiptBytes = encode(receipt)
  const options = { documentId: heading.itemId.split(':')[0], headingItemId: heading.itemId,
    startItemId: items[items.indexOf(heading) + 1].itemId, endItemId: end.itemId,
    reason: 'Reviewed original synthetic pages; example before Text 1, full speech, exact appendix start.',
    roles: [
      { role: 'example', fragments: [fragment(example), fragment(exampleSpeech)] },
      { role: 'speech', fragments: [{ itemId: mixed.itemId, start: 0, end: cut }] },
      { role: 'cue', nextTextNumber: 6, fragments: [{ itemId: mixed.itemId, start: cut, end: mixed.text.length }] },
      { role: 'cue', nextTextNumber: null, fragments: [fragment(labels)] },
    ] }
  const plan = planMaterializationListeningSource(input, receiptBytes, options)
  const splitSpeech = structuredClone(options)
  splitSpeech.roles[1].fragments = [
    { itemId: mixed.itemId, start: 0, end: 10 },
    { itemId: mixed.itemId, start: 10, end: cut },
  ]
  assert.equal(planMaterializationListeningSource(input, receiptBytes, splitSpeech).transcriptAfter[4].text,
    mixed.text.slice(0, cut), 'adjacent speech slices must not invent a newline or trim source whitespace')
  const applied = applyMaterializationListeningSourcePlan(input, receiptBytes, plan, { confirmed: true })
  const successorInput = { ...input, materializationBytes: encode({
    ...produced.materialization, schemaVersion: 'nck1-source-materialization-v11',
  }) }
  const successorPlan = planMaterializationListeningSource(successorInput, receiptBytes, options)
  const successor = applyMaterializationListeningSourcePlan(successorInput, receiptBytes, successorPlan, { confirmed: true })
  assert.equal(successor.materialization.schemaVersion, 'nck1-source-materialization-v11')
  assert.deepEqual(successor.materialization.listeningSourceDecision, applied.materialization.listeningSourceDecision)
  assert.deepEqual(successor.publicReplay.issues, [])
  assert(successor.publicReplay.compiled)
  assert.deepEqual(produced, retained, 'producer output and source generation must not be mutated')
  assert.deepEqual(applied.materialization.groups, produced.materialization.groups)
  assert.deepEqual(applied.materialization.answers, produced.materialization.answers)
  assert.deepEqual(validateNck1SourceMaterialization(applied.materialization), [])
  assert.deepEqual(applied.publicReplay.issues, [])
  assert(applied.publicReplay.compiled, JSON.stringify(applied.publicReplay))
  assert.equal(applied.materialization.listening.transcript[4].text, mixed.text.slice(0, cut))
  assert(!applied.materialization.listening.transcript.some(s => /example only|Scoring|评分|第二节到此结束/u.test(s.text)))
  const importedInput = { ...input, materializationBytes: applied.materializationBytes }
  const imported = importCanonicalCandidate(importedInput)
  assert.deepEqual(imported.issues, [])
  const replayContext = { decision: plan.decision, documents: f.sourceDocuments, evidence: f.evidence, confirmation,
    confirmationBytes: input.ocrSourceBytes.confirmationBytes,
    resolved: resolveConfirmedNck1OcrEvidence({ paperId: f.paperId, documents: f.sourceDocuments, evidence: f.evidence, confirmation }) }
  const tail = find('Thanks a lot.')
  const sourceFragment = (start, end) => ({ itemId: tail.itemId, start, end, text: tail.text.slice(start, end) })
  const role = (kind, start, end) => ({ role: kind, nextTextNumber: kind === 'cue' ? 7 : null,
    questionNumbers: [], fragments: [sourceFragment(start, end)] })
  // Bypass the CLI: forge the exact transcript that the old reader accepted,
  // with fully covered, correctly addressed source and unchanged digest proof.
  const discardedTail = tail.text.indexOf('a lot.')
  const adversarial = [
    { name: 'Astra short English speech tail', roles: [role('speech', 0, discardedTail),
      role('cue', discardedTail, tail.text.length)],
      text: applied.materialization.listening.transcript[5].text.slice(0, -'a lot.'.length) },
    { name: 'several short cues', roles: [role('speech', 0, discardedTail),
      role('cue', discardedTail, discardedTail + 2), role('cue', discardedTail + 2, tail.text.length)],
      text: applied.materialization.listening.transcript[5].text.slice(0, -'a lot.'.length) },
    { name: 'split speaker prefix and letters', roles: Array.from(tail.text,
      (_, start) => role('cue', start, start + 1)),
      text: applied.materialization.listening.transcript[5].text.slice(0, -tail.text.length - 1) },
    { name: 'discard punctuation from speech', roles: [role('speech', 0, tail.text.length - 1),
      role('cue', tail.text.length - 1, tail.text.length)],
      text: applied.materialization.listening.transcript[5].text.slice(0, -1) },
  ]
  for (const attempt of adversarial) await t.test(attempt.name, () => {
    const forged = structuredClone(applied.materialization)
    forged.listeningSourceDecision.roles.splice(-1, 0, ...attempt.roles)
    forged.listening.transcript[5].text = attempt.text
    assert.deepEqual(validateNck1SourceMaterialization(forged), [], attempt.name)
    assert.throws(() => resolveListeningSourceDecision({ ...replayContext, decision: forged.listeningSourceDecision }),
      /letters|complete Chinese broadcast/u, `${attempt.name}: public resolver must reject the exclusion itself`)
    const rejected = importCanonicalCandidate({ ...input, materializationBytes: encode(forged) })
    assert(rejected.issues.length, `${attempt.name}: public admission must refuse silent speech loss`)
    assert(!compileNck1MaterializationCandidatePreview(rejected.candidate).compilation,
      `${attempt.name}: public compile must refuse silent speech loss`)
  })
  for (const [text, accepted, split] of [
    ['𝑊: 𝑇ℎ𝑎𝑛𝑘𝑠 𝑎 𝑙𝑜𝑡.', false],
    ['请看𝑎。', false], ['请看 А。', false], ['ОК.', false],
    ['请看 ＡＢ。', false], ['请看 Α。', false],
    ['请看 𝐀。', false], ['请看 Ⓐ。', false],
    ['请看 A\u0301。', false],
    ['请从 A、B、C 中选择。', true],
    ['请从 D、E、F、G 中选择。', true],
    ['请选择 G。', true],
    ['请从A、B、C中选择。', true], ['请选择G。', true],
    ['的A、B、C三', true], ['从A到G', true],
    ['请看aA。', false], ['请看Аb。', false],
    ['请看Thanks。', false], ['请看OK。', false], ['请看a。', false],
    ['请看M:。', false], ['请看W:。', false],
    ['请选择AB。', false], ['请看H。', false],
    ['请看A1。', false], ['请看1A。', false], ['请看A١。', false],
    ['请看é。', false], ['请看 Ａ。', false], ['A', false],
    ['。', false], ['123。', false],
    ['请选择AB中文。', false, 4],
    ['请选择A1中文。', false, 4],
    ['请看 A\u0301中文。', false, 4],
  ]) await t.test(`NFKC exclusion letters: ${text}${split ? ' split across fragments' : ''}`, () => {
    const changed = structuredClone(replayContext)
    const item = changed.confirmation.documents[1].pages.flatMap(p => p.orderedItems).find(i => i.itemId === labels.itemId)
    const source = changed.resolved.structures.get(options.documentId).body.find(i => i.text === item.text)
    item.text = source.text = text
    changed.confirmationBytes = encode(changed.confirmation)
    changed.decision.confirmationSha256 = sha256(changed.confirmationBytes)
    const fragment = (start, end) => ({ itemId: labels.itemId, start, end, text: text.slice(start, end) })
    changed.decision.roles.at(-1).fragments = [fragment(0, text.length)]
    if (split) changed.decision.roles.splice(-1, 1,
      { role: 'cue', nextTextNumber: null, questionNumbers: [], fragments: [fragment(0, split)] },
      { role: 'cue', nextTextNumber: null, questionNumbers: [], fragments: [fragment(split, text.length)] })
    const resolve = () => resolveListeningSourceDecision(changed)
    const raw = structuredClone(applied.materialization)
    raw.listeningSourceDecision = changed.decision
    const publicResult = importCanonicalCandidate({ ...input, materializationBytes: encode(raw),
      ocrSourceBytes: { ...input.ocrSourceBytes, confirmationBytes: changed.confirmationBytes } })
    if (accepted) {
      assert.deepEqual(publicResult.issues, [])
      assert(compileNck1MaterializationCandidatePreview(publicResult.candidate).compilation)
      assert.doesNotThrow(resolve)
    } else {
      assert(publicResult.issues.length, `public admission must reject ${text}`)
      assert(!compileNck1MaterializationCandidatePreview(publicResult.candidate).compilation)
      assert.throws(resolve, /Latin|letters|Chinese/u)
    }
  })
  const preview = compileNck1MaterializationCandidatePreview(imported.candidate)
  assert(preview.compilation)
  const consumption = buildNck1ReviewConsumption(imported.candidate, preview.compilation)
  assert.equal(consumption.authorityRef.manifestVersion, '76')
  const request = materializeNck1CanonicalRequest(importedInput, { schemaVersion: 'teacher-confirmation-v1', confirmed: true,
    sourceDigest: imported.candidate.source.sha256, candidateDigest: imported.candidate.candidateDigest })
  const admitted = admitLiveConfirmedNck1MaterializationImport(request.request)
  assert.equal(admitted.compilation.disposition, 'ready')
  assert(isLiveConfirmedNck1MaterializationAdmission(admitted))
  assert(importCanonicalCandidate(importedInput, undefined, { materializationAuthorityRef: nck1ParagraphJoinAuthorityRef }).issues.length)
  const splitChineseCue = structuredClone(plan.decision)
  const chinese = splitChineseCue.roles[2]
  const firstCueFragment = { ...chinese.fragments[0], end: cut + 3, text: mixed.text.slice(cut, cut + 3) }
  const secondCueFragment = { ...chinese.fragments[0], start: cut + 3, text: mixed.text.slice(cut + 3) }
  splitChineseCue.roles.splice(2, 1, { ...chinese, fragments: [firstCueFragment] }, { ...chinese, fragments: [secondCueFragment] })
  assert.doesNotThrow(() => resolveListeningSourceDecision({ ...replayContext, decision: splitChineseCue }),
    'adjacent Chinese exclusions must be checked as the complete original sentence')
  // A speech turn ending on English punctuation before an inline cue is a
  // complete turn: "M: I see. Let me give you a hand. （停顿5秒）" (BUB-168).
  const englishBoundary = structuredClone(replayContext)
  const boundaryItem = englishBoundary.confirmation.documents[1].pages.flatMap(p => p.orderedItems).find(i => i.itemId === mixed.itemId)
  const boundarySource = englishBoundary.resolved.structures.get(options.documentId).body.find(i => i.text === boundaryItem.text)
  boundaryItem.text = 'M: I see. Let me give you a hand. （停顿5秒）'
  boundarySource.text = boundaryItem.text
  const englishCut = boundaryItem.text.indexOf('（停顿')
  englishBoundary.decision.roles[1].fragments[0] = { itemId: mixed.itemId, start: 0, end: englishCut, text: boundaryItem.text.slice(0, englishCut) }
  englishBoundary.decision.roles[2].fragments[0] = { itemId: mixed.itemId, start: englishCut, end: boundaryItem.text.length, text: boundaryItem.text.slice(englishCut) }
  englishBoundary.confirmationBytes = encode(englishBoundary.confirmation)
  englishBoundary.decision.confirmationSha256 = sha256(englishBoundary.confirmationBytes)
  assert.doesNotThrow(() => resolveListeningSourceDecision(englishBoundary),
    'an inline Chinese cue after an English sentence end is a valid exclusion')
  for (const change of [
    d => { d.roles[1].fragments[0].end-- ; d.roles[1].fragments[0].text = d.roles[1].fragments[0].text.slice(0, -1) },
    d => { d.roles[2].fragments[0].start-- ; d.roles[2].fragments[0].text = mixed.text.slice(cut - 1) },
    d => { d.roles[0].fragments.reverse() },
    d => { d.roles[0].fragments.push({ ...d.roles[1].fragments[0] }) },
    d => { d.roles[2].nextTextNumber = 7 },
    d => { d.roles[1].role = 'cue'; d.roles[1].nextTextNumber = 6 },
    d => { // Complete Chinese cue remains anchored; its preceding speech punctuation cannot be discarded.
      d.roles[1].fragments[0].end = cut - 1
      d.roles[1].fragments[0].text = mixed.text.slice(0, cut - 1)
      d.roles[2].fragments[0].start = cut - 1
      d.roles[2].fragments[0].text = mixed.text.slice(cut - 1)
    },
    d => { // A suffix of a Chinese announcement is not a complete announcement.
      d.roles[1].fragments[0].end = cut + 1
      d.roles[1].fragments[0].text = mixed.text.slice(0, cut + 1)
      d.roles[2].fragments[0].start = cut + 1
      d.roles[2].fragments[0].text = mixed.text.slice(cut + 1)
    },
    d => { d.heading.itemId = 'foreign:item' },
    d => { d.end = { itemId: find('Synthetic speech 10.').itemId, text: find('Synthetic speech 10.').text } },
    d => { d.confirmationSha256 = sha256('stale') },
  ]) {
    const d = structuredClone(plan.decision); change(d)
    assert.throws(() => resolveListeningSourceDecision({ ...replayContext, decision: d }))
  }
  // Explicit UTF-16 surrogate refusal at the source-address seam, independent
  // of the platform PDF font's emoji extraction.
  const surrogate = structuredClone(replayContext)
  const chosen = surrogate.confirmation.documents[1].pages.flatMap(page => page.orderedItems).find(i => i.itemId === mixed.itemId)
  const sourceItem = surrogate.resolved.structures.get(options.documentId).body.find(i => i.text === chosen.text)
  chosen.text = 'M: 😀' + chosen.text
  sourceItem.text = chosen.text
  const d = surrogate.decision
  d.confirmationSha256 = sha256(encode(surrogate.confirmation))
  surrogate.confirmationBytes = encode(surrogate.confirmation)
  d.roles[1].fragments[0] = { itemId: mixed.itemId, start: 0, end: 4, text: chosen.text.slice(0, 4) }
  d.roles[2].fragments[0] = { itemId: mixed.itemId, start: 4, end: chosen.text.length, text: chosen.text.slice(4) }
  assert.throws(() => resolveListeningSourceDecision(surrogate), /surrogate/u)
  for (const mutate of [
    m => { m.listening.transcript[0].text += ' forged' },
    m => { m.listeningSourceDecision.roles[2].nextTextNumber = 7 },
    m => { m.schemaVersion = 'nck1-source-materialization-v8' },
  ]) {
    const m = structuredClone(applied.materialization); mutate(m)
    assert(importCanonicalCandidate({ ...input, materializationBytes: encode(m) }).issues.length)
  }
  for (const mutate of [
    i => { i.materializationBytes = encode({ ...produced.materialization, paperId: 'paper-foreign' }) },
    i => { i.documents[0].bytes = encode('stale source') },
    i => { i.ocrSourceBytes.evidenceBytes = encode({ ...f.evidence, changed: true }) },
    i => { i.ocrSourceBytes.confirmationBytes = encode({ ...confirmation, changed: true }) },
  ]) {
    const changed = structuredClone(input); mutate(changed)
    assert.throws(() => applyMaterializationListeningSourcePlan(changed, receiptBytes, plan, { confirmed: true }))
  }
  assert.throws(() => applyMaterializationListeningSourcePlan(input, receiptBytes, plan), /agent-confirmed/u)
  assert.throws(() => applyMaterializationListeningSourcePlan(input,
    encode({ ...receipt, revisionId: 'another-revision' }), plan, { confirmed: true }), /stale/u)
  const wrongQuestions = structuredClone(options)
  wrongQuestions.roles[2].questionNumbers = [18, 19, 20]
  assert.throws(() => planMaterializationListeningSource(input, receiptBytes, wrongQuestions), /boundary/u)
  const tampered = structuredClone(plan); tampered.transcriptAfter[0].text += ' forged'
  const { planDigest: _, ...tamperedBody } = tampered; tampered.planDigest = digestJson(tamperedBody)
  assert.throws(() => applyMaterializationListeningSourcePlan(input, receiptBytes, tampered, { confirmed: true }), /differs/u)

  const root = path.resolve(import.meta.dirname, '../..'), dir = path.join(root, '.scratch', `listening-cli-${process.pid}`)
  mkdirSync(dir, { recursive: true })
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const paper = path.join(dir, 'source'), output = path.join(dir, 'output')
  mkdirSync(paper, { recursive: true })
  const json = (file, value) => { mkdirSync(path.dirname(file), { recursive: true }); writeFileSync(file, encode(value)) }
  json(path.join(paper, 'universal-source-manifest.json'), { ...f.manifest,
    documents: f.sourceDocuments.map(d => ({ ...d, bytes: undefined, path: `source/${d.documentId}.pdf` })) })
  for (const doc of f.sourceDocuments) {
    mkdirSync(path.join(paper, 'source'), { recursive: true })
    writeFileSync(path.join(paper, `source/${doc.documentId}.pdf`), doc.bytes)
  }
  writeFileSync(path.join(paper, 'materialization.json'), input.materializationBytes)
  json(path.join(paper, 'materialization/nck1-source-materialization-v1.json'), produced.materialization)
  json(path.join(paper, 'materialization/nck1-ocr-source-evidence-v1.json'), f.evidence)
  json(path.join(paper, 'materialization/nck1-ocr-source-confirmation-v1.json'), confirmation)
  json(path.join(paper, 'signals/agent-proofreading-receipt.json'), receipt)
  const before = readFileSync(path.join(paper, 'materialization/nck1-source-materialization-v1.json'))
  await assert.rejects(authorListeningSource({ command: 'apply', paperId: f.paperId, paperDir: paper,
    plan, output: path.join(paper, 'forbidden.json'), confirmed: true }), /outside/u)
  const response = await authorListeningSource({ command: 'apply', paperId: f.paperId, paperDir: paper, plan,
    output, confirmed: true })
  assert.equal(response.installed, false)
  assert(readFileSync(output).equals(applied.materializationBytes))
  assert(readFileSync(path.join(paper, 'materialization/nck1-source-materialization-v1.json')).equals(before))
  await assert.rejects(authorListeningSource({ command: 'apply', paperId: f.paperId, paperDir: paper, plan,
    output, confirmed: true }), /new/u)
  assert(existsSync(output))

  await t.test('headingless declaration excludes an old title and 2025.8 before Text 1 (BUB-181)', () => {
    const corrected = structuredClone(confirmation)
    const sourceItems = corrected.documents[1].pages.flatMap(page => page.orderedItems)
    sourceItems.find(item => item.itemId === heading.itemId).text = '英语听力原文'
    sourceItems.find(item => item.itemId === example.itemId).text = '2025.8'
    const raw = produceNck1OcrMaterialization({ paperId: f.paperId, documents: f.sourceDocuments,
      evidence: f.evidence, confirmation: corrected })
    assert(raw.materialization.issues.some(issue => /LISTENING_CUE_BOUNDARY_AMBIGUOUS/u.test(issue.code)))
    const authoredInput = { ...input, materializationBytes: encode(raw.materialization),
      ocrSourceBytes: { ...input.ocrSourceBytes, confirmationBytes: encode(corrected) } }
    const plan = planMaterializationListeningSource(authoredInput, encode({ ...receipt, confirmation: corrected }),
      { ...options, headingItemId: undefined, startItemId: sourceItems.find(item => item.text === 'Text 1').itemId,
        roles: options.roles.slice(1) })
    const applied = applyMaterializationListeningSourcePlan(authoredInput,
      encode({ ...receipt, confirmation: corrected }), plan, { confirmed: true })
    assert.equal(plan.decision.heading, null)
    assert.deepEqual(applied.materialization.listening.transcript, successor.materialization.listening.transcript)
    assert.deepEqual(applied.publicReplay.issues, [])
    assert(applied.publicReplay.compiled)
  })

  await t.test('declared exact Text addresses drive plan, apply and public replay without marker recognition', () => {
    const corrected = structuredClone(confirmation), markers = []
    for (const page of corrected.documents[1].pages) for (const item of page.orderedItems) {
      const number = listeningTextMarkerNumber(item.text)
      if (number === null) continue
      item.text = `Text ${number}: (Q${number} 04:03~04:20)`
      markers.push({ number, itemId: item.itemId, page: page.page, text: item.text })
    }
    assert.equal(markers.length, 10)
    const raw = produceNck1OcrMaterialization({ paperId: f.paperId, documents: f.sourceDocuments, evidence: f.evidence, confirmation: corrected })
    assert(raw.materialization.issues.some(i => /LISTENING_TRANSCRIPT_AMBIGUOUS/u.test(i.code)))
    const authoredInput = { ...input, materializationBytes: encode(raw.materialization),
      ocrSourceBytes: { ...input.ocrSourceBytes, confirmationBytes: encode(corrected) } }
    const receiptBytes = encode({ ...receipt, confirmation: corrected })
    const declared = { ...options, markers }
    const plan = planMaterializationListeningSource(authoredInput, receiptBytes, declared)
    const applied = applyMaterializationListeningSourcePlan(authoredInput, receiptBytes, plan, { confirmed: true })
    assert.deepEqual(applied.materialization.listeningSourceDecision.markers, markers)
    assert.deepEqual(applied.materialization.listening.transcript, successor.materialization.listening.transcript)
    assert.deepEqual(applied.publicReplay.issues, [])
    assert(applied.publicReplay.compiled)
    for (const change of [
      m => { m[0].text += ' altered' }, m => { m[0].page++ },
      m => { m[1].itemId = m[0].itemId }, m => { m.reverse() }, m => { m.pop() },
    ]) {
      const invalid = structuredClone(markers); change(invalid)
      assert.throws(() => planMaterializationListeningSource(authoredInput, receiptBytes, { ...options, markers: invalid }))
    }
  })
})

test('Text markers tolerate inner whitespace inside the parens (BUB-168)', () => {
  for (const [text, expected] of [
    ['Text 1', 1], ['(Text 1)', 1], ['( Text 1 )', 1], ['(  Text 3  )', 3],
    ['（Text 5）', 5], ['（ Text 7 ）', 7], ['(Text 1):', 1], ['Text 10', 10],
    ['(Speech 1)', null], ['Text', null],
  ]) assert.equal(listeningTextMarkerNumber(text), expected, text)
})
