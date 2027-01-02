import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { assertFiguresFinished, assertListeningRedoReady, assertRecordingTranscriptSealed, assertReferenceProductsReady, finish, installListeningSentenceAnalysis, listeningRedo, rebindRejectedIssue,
  reconcilePush, reopenLocalPreview, requestedRedo, restoreSoftPublishAfterMemoryBusy, round2Prompts, submit } from './fast-import.mjs'
import listeningAnalysisEnricher from './enrichers/listening-analysis.mjs'
import { OCR_SOURCE_REFERENCES_PRODUCER_VERSION as version } from './ocr-source-references-version.mjs'
import { OCR_SOURCE_REFERENCES_PRODUCER_VERSION as producerVersion } from './ocr-proofread.mjs'
import { PAPER_PAGINATION_PLAN_FILE_NAME } from '../../server/paper-import/paginationPlan.mjs'
import { uploadReviewBundle } from './lib-review-upload.mjs'
import { finalizeProjection } from '../../server/import-review/finalizeComputation.mjs'
import { reviewBundleDigest, validateReviewBundleManifest } from '../../server/import-review/importReviewStore.mjs'
import { sha256, digestJson } from '../../shared/paper-canonical/stable.mjs'
import { listeningReviewSubject, readListeningReview } from '../../server/paper-import/listeningReview.mjs'
import { importCanonicalCandidate } from '../../shared/paper-canonical/compiler.mjs'
import { buildNck1SealedReviewProjection, loadNck1ReviewSource } from '../../server/import-review/revisionProjection.mjs'
import { PRODUCT_MANIFEST, productInputDigest } from '../../server/paper-import/frozenProducts.mjs'
import { enumerateParagraphSummaryTargets } from '../../server/paper-import-ai/paragraphSummaries.mjs'
import { PAPER_PDF_EDITIONS } from '../../shared/paperPdfProducts.mjs'
import { expectedListeningReadings } from './lib-listening-segment-rule.mjs'
import { alignListeningSentences, alignReviewedListeningSentences } from './listening-sentence-align.mjs'
import { buildLocalReviewProjection, prepareReviewPush, reviewManifest } from './review.mjs'
import { freezeReviewFixture } from '../lib/reviewPublicationFixture.mjs'
import { prebindReviewFixtureReferences } from '../lib/syntheticReviewAnswerFixture.mjs'
import { productPdfBytes } from '../../test-fixtures/paper-import/frozen-products-v1/fixture.mjs'
import { SOURCE_INSTRUCTION_SLOTS } from '../../shared/paper-canonical/sourcePresentation.mjs'
import { writePendingDeclarations } from './pending-declarations.mjs'

const downstream = ['source-references', 'pagination-run', 'pagination-plan', 'freeze', 'pdf-qa']
const previewResult = { revisionId: 'rev-local', target: 'local', localUploadId: 'preview-upload' }

function localUploadRow(ctx, { localUploadId, revisionId } = previewResult) {
  return { paperId: ctx.paperId, startedAt: oldTime, finishedAt: oldTime, completed: true,
    localReceipt: { uploadId: localUploadId, revisionId, origin: 'http://127.0.0.1:18890' } }
}

test('reopen archives one local seal and unlocks edits while retaining sealed OCR', async t => {
  const { ctx } = fixture(t)
  const url = 'http://127.0.0.1:51790/?reviewRevision=rev-local'
  ctx.state.steps['local-preview'] = completed(previewResult)
  ctx.state.steps['local-screen'] = completed({ url, tiles: 1 })
  ctx.state.steps['ocr-review'].result.localUploadId = 'ocr-upload'
  ctx.state.steps.build = completed({})
  ctx.state.data.status = 'local_ready'
  json(ctx.statePath, ctx.state)
  writeFileSync(path.join(ctx.fast, 'upload-timeline.jsonl'),
    [localUploadRow(ctx, ctx.state.steps['ocr-review'].result), localUploadRow(ctx)].map(row => JSON.stringify(row)).join('\n'))
  const handoff = path.join(ctx.work, 'handoff')
  const entry = file => ({ path: path.relative(handoff, file), sha256: sha256(readFileSync(file)) })
  const answer = path.join(handoff, 'qa/answer-key-comparison.json')
  const answerSignal = path.join(ctx.paperDir, 'signals/ai-answer-check.json')
  json(answerSignal, { original: true })
  json(path.join(handoff, 'evidence.json'), { screen: { revisionId: 'rev-local', url },
    pdfs: [entry(path.join(ctx.paperDir, 'products/answerOnly.pdf'))],
    checks: { answerTranscription: { files: [entry(answer), entry(answerSignal)] } } })
  json(path.join(ctx.paperDir, 'canonical-evidence/candidate-summary.json'), { candidateDigest: 'old-candidate' })
  const before = snapshot(ctx.work)
  const paper = snapshot(ctx.paperDir)
  await assert.rejects(() => requestedRedo(ctx, 'spelling'), /SOURCE_REFERENCES_RECONCILIATION_REQUIRED/u)

  const { archived } = await reopenLocalPreview(ctx)
  const retained = snapshot(archived)
  for (const name of ['fast/state.json', 'fast/upload-timeline.jsonl', 'handoff/evidence.json',
    'handoff/qa/screen-tile-00.png', 'handoff/qa/contact-answerOnly.png']) assert.equal(retained[name], before[name])
  for (const name of ['canonical-evidence/candidate-summary.json', 'products/answerOnly.pdf', 'source-references-v1.json']) {
    assert.equal(retained[`paper/${name}`], paper[name])
    assert(!fs.existsSync(path.join(ctx.paperDir, name)))
  }
  const saved = JSON.parse(readFileSync(ctx.statePath))
  for (const step of [...downstream, 'build', 'local-preview', 'local-screen']) assert(!saved.steps[step])
  assert(!saved.data.status)
  assert.deepEqual(saved.steps['ocr-review'], ctx.state.steps['ocr-review'])
  await requestedRedo(ctx, 'spelling')
  assert.equal(snapshot(ctx.paperDir)['signals/agent-proofreading-receipt.json'], paper['signals/agent-proofreading-receipt.json'])
  assert.equal(readFileSync(answer).toString('hex'), before['handoff/qa/answer-key-comparison.json'])
  json(answer, { rebuilt: true })
  json(answerSignal, { rebuilt: true })
  const after = snapshot(archived)
  assert.equal(after['handoff/qa/answer-key-comparison.json'], before['handoff/qa/answer-key-comparison.json'])
  assert.equal(after['paper/signals/ai-answer-check.json'], paper['signals/ai-answer-check.json'])
})

test('reopen refuses production attempts and ambiguous upload history without changing the seal', async t => {
  const { dir, ctx } = fixture(t)
  ctx.state.steps['local-preview'] = completed(previewResult)
  json(ctx.statePath, ctx.state)
  const record = path.join(ctx.fast, 'review-push-attempts.jsonl')
  json(record, { paperId: ctx.paperId, origin: 'https://eqbank.cc' })
  const assertRefused = async () => {
    const before = snapshot(dir)
    await assert.rejects(() => reopenLocalPreview(ctx), /redo \/ 新 revision/u)
    assert.deepEqual(snapshot(dir), before)
  }
  await assertRefused()
  rmSync(record)
  const receipt = localUploadRow(ctx)
  const { localReceipt, ...historicalRow } = receipt
  json(path.join(ctx.fast, 'upload-timeline.jsonl'), receipt)
  json(ctx.statePath, { ...ctx.state, steps: { ...ctx.state.steps,
    'local-preview': completed({ revisionId: 'rev-local', target: 'local' }) } })
  await assertRefused()
  ctx.state.steps['local-preview'] = completed(previewResult)
  json(ctx.statePath, ctx.state)
  for (const row of [historicalRow,
    { ...receipt, localReceipt: { ...localReceipt, revisionId: 'rev-other' } },
    { ...receipt, localReceipt: { ...localReceipt, origin: 'https://eqbank.cc' } },
    receipt]) {
    // All rows overlap the valid preview, including the duplicate receipt.
    writeFileSync(path.join(ctx.fast, 'upload-timeline.jsonl'), `${JSON.stringify(receipt)}\n${JSON.stringify(row)}\n`)
    await assertRefused()
  }
})

test('reopen passes over local uploads of an OCR that was redone, and nothing newer or remote', async t => {
  const before = '2000-01-01T00:00:00.000Z'
  for (const [scenario, change, allowed] of [['earlier local upload', {}, true],
    ['after the current OCR', { finishedAt: '2099-01-01T00:00:00.000Z' }, false],
    ['production', { origin: 'https://eqbank.cc' }, false],
    ['no revision', { revisionId: null }, false]]) {
    await t.test(scenario, async t => {
      const { dir, ctx } = fixture(t)
      ctx.state.steps['local-preview'] = completed(previewResult)
      ctx.state.steps['local-screen'] = completed({ url: 'http://127.0.0.1:51790/?reviewRevision=rev-local' })
      ctx.state.steps['ocr-review'].result.localUploadId = 'ocr-upload'
      json(ctx.statePath, ctx.state)
      const { finishedAt = before, ...receipt } = change
      const old = localUploadRow(ctx, { localUploadId: 'old-ocr-upload', revisionId: 'rev-old-ocr' })
      const rows = [{ ...old, startedAt: before, finishedAt, localReceipt: { ...old.localReceipt, ...receipt } },
        localUploadRow(ctx, ctx.state.steps['ocr-review'].result), localUploadRow(ctx)]
      writeFileSync(path.join(ctx.fast, 'upload-timeline.jsonl'), rows.map(row => JSON.stringify(row)).join('\n'))
      if (allowed) return assert((await reopenLocalPreview(ctx)).archived)
      const sealed = snapshot(dir)
      await assert.rejects(() => reopenLocalPreview(ctx), /未能确认归属/u)
      assert.deepEqual(snapshot(dir), sealed)
    })
  }
})

for (const [scenario, allowed] of [['404', true], ['empty', true], ['local missing', false],
  ['different Candidate ID', false], ['different OCR revision ID', true], ['500', false], ['network error', false]]) {
  test(`legacy reopen checks Review status (${scenario})`, async t => {
    const { dir, ctx } = fixture(t)
    const { paperId } = ctx
    const { revisionId, target } = previewResult
    const url = `http://127.0.0.1:51790/?paperId=${paperId}&reviewRevision=${revisionId}`
    const previewTime = '2026-01-02T00:00:00.000Z'
    ctx.state.steps['local-preview'] = { ...completed({ revisionId, target }), startedAt: previewTime, finishedAt: previewTime }
    ctx.state.steps['local-screen'] = completed({ url })
    json(ctx.statePath, ctx.state)
    json(path.join(ctx.fast, 'upload-timeline.jsonl'), { paperId, completed: true, startedAt: previewTime, finishedAt: previewTime })
    const revision = { id: revisionId, paperId, reviewKind: 'candidate', finalizedAt: oldTime }
    const reopen = () => reopenLocalPreview(ctx, async () => {
      if (scenario === '500') throw Object.assign(new Error('Review API failed'), { status: 500 })
      if (scenario === 'network error') throw new TypeError('fetch failed')
      const ocr = { ...revision, id: ctx.state.steps['ocr-review'].result.revisionId, reviewKind: 'ocr' }
      const local = { paperId, revisions: scenario === 'local missing' ? [ocr] : [ocr, revision] }
      // legacyPreviewStatuses maps only the Review not-found response to null.
      if (scenario === '404') return [local, null]
      const revisions = scenario.startsWith('different')
        ? [{ ...revision, id: 'rev-production', reviewKind: scenario.includes('OCR') ? 'ocr' : 'candidate' }] : []
      return [local, { paperId, revisions }]
    })
    if (allowed) assert((await reopen()).archived)
    else {
      const before = snapshot(dir)
      await assert.rejects(reopen, /未能确认归属/u)
      assert.deepEqual(snapshot(dir), before)
    }
  })
}

test('reopen checks legacy OCR ownership alongside a receipted preview', async t => {
  for (const [scenario, hasLegacyRow] of [['confirmed', true], ['unknown OCR', true], ['production record', true],
    ['confirmed without OCR timeline', false], ['production record without OCR timeline', false],
    ['query failure without OCR timeline', false]]) {
    await t.test(scenario, async t => {
      const { dir, ctx } = fixture(t)
      const { paperId } = ctx
      const url = `http://127.0.0.1:51790/?paperId=${paperId}&reviewRevision=${previewResult.revisionId}`
      ctx.state.steps['local-preview'] = completed(previewResult)
      ctx.state.steps['local-screen'] = completed({ url })
      json(ctx.statePath, ctx.state)
      const legacyRow = { paperId, completed: true, startedAt: oldTime, finishedAt: oldTime }
      const rows = hasLegacyRow ? [legacyRow, localUploadRow(ctx)] : [localUploadRow(ctx)]
      writeFileSync(path.join(ctx.fast, 'upload-timeline.jsonl'), rows.map(row => JSON.stringify(row)).join('\n'))
      const ocr = { id: ctx.state.steps['ocr-review'].result.revisionId, paperId, reviewKind: 'ocr', finalizedAt: oldTime }
      const candidate = { ...ocr, id: previewResult.revisionId, reviewKind: 'candidate' }
      const local = { paperId, revisions: scenario === 'unknown OCR' ? [candidate] : [ocr, candidate] }
      const production = scenario.startsWith('production record')
        ? { paperId, revisions: [{ ...ocr, id: 'rev-production' }] } : null
      const reopen = () => reopenLocalPreview(ctx, async (requestedPaper, screenUrl) => {
        assert.equal(requestedPaper, paperId)
        assert.equal(screenUrl.href, url)
        if (scenario.startsWith('query failure')) throw new TypeError('fetch failed')
        return [local, production]
      })
      if (scenario.startsWith('confirmed') || scenario.startsWith('production record')) assert((await reopen()).archived)
      else {
        const before = snapshot(dir)
        await assert.rejects(reopen, /未能确认归属/u)
        assert.deepEqual(snapshot(dir), before)
      }
    })
  }
})

for (const [problem, message] of [['missing', /交接证据文件缺失/u], ['changed', /交接证据文件已变化/u]]) {
  test(`reopen leaves the entire seal in place when a referenced file is ${problem}`, async t => {
    const { dir, ctx } = fixture(t)
    const url = 'http://127.0.0.1:51790/?reviewRevision=rev-local'
    ctx.state.steps['local-preview'] = completed(previewResult)
    ctx.state.steps['local-screen'] = completed({ url, tiles: 1 })
    ctx.state.steps['ocr-review'].result.localUploadId = 'ocr-upload'
    ctx.state.data.status = 'local_ready'
    json(ctx.statePath, ctx.state)
    writeFileSync(path.join(ctx.fast, 'upload-timeline.jsonl'),
      [localUploadRow(ctx, ctx.state.steps['ocr-review'].result), localUploadRow(ctx)].map(row => JSON.stringify(row)).join('\n'))
    json(path.join(ctx.paperDir, 'canonical-evidence/candidate-summary.json'), { candidateDigest: 'old-candidate' })
    const handoff = path.join(ctx.work, 'handoff')
    const entry = file => ({ path: path.relative(handoff, file), sha256: sha256(readFileSync(file)) })
    const answer = path.join(handoff, 'qa/answer-key-comparison.json')
    json(path.join(handoff, 'evidence.json'), { screen: { revisionId: 'rev-local', url },
      pdfs: [entry(path.join(ctx.paperDir, 'products/answerOnly.pdf'))],
      checks: { answerTranscription: { files: [entry(answer)] } } })
    if (problem === 'missing') rmSync(answer)
    else json(answer, { rebuilt: true })
    const before = snapshot(dir)
    await assert.rejects(() => reopenLocalPreview(ctx), message)
    assert.deepEqual(snapshot(dir), before)
    assert(!fs.existsSync(path.join(ctx.work, 'superseded')))
  })
}

test('read-only fast commands reject redo without creating paper state', t => {
  const paperId = `paper-fast-readonly-redo-${process.pid}`
  const work = path.resolve(import.meta.dirname, '../../imports/ocr-proofread', paperId)
  assert(!fs.existsSync(work))
  t.after(() => rmSync(work, { recursive: true, force: true }))
  for (const command of ['status', 'plan-ocr-generation']) {
    for (const redo of [['--redo-from', 'spelling'], ['--redo-from=spelling']]) {
      const result = spawnSync(process.execPath,
        [path.join(import.meta.dirname, 'fast-import.mjs'), command, paperId, ...redo], { encoding: 'utf8' })
      assert.equal(result.status, 1)
      assert.match(result.stderr, new RegExp(`${command} 不接受 --redo-from`))
      assert(!fs.existsSync(work))
    }
  }
})

test('pending declarations use source pages and quote existing diagnostics', async t => {
  const { work, paperDir, paperId } = fixture(t).ctx
  const artifact = name => path.join(paperDir, `materialization/nck1-ocr-source-${name}-v1.json`)
  const region = { x: .1, y: .2, width: .4, height: .2 }
  const located = { documentId: 'source', page: 8, region }
  json(artifact('evidence'), { documents: [{ documentId: 'source', pages: [
    { page: 8, observations: [{ observationId: 'line', region }] },
  ] }] })
  json(artifact('confirmation'), { documents: [{ documentId: 'source', pages: [
    { page: 8, orderedItems: [{ itemId: 'line', observationIds: ['line'], text: '23. Options B. first B. second' },
      { itemId: 'answer', text: '56. shortest，考查形容词。' }] },
  ] }] })
  const groups = [{ groupId: 'group:test:writing-application',
    writingTask: { givenSkeleton: [{ role: 'opening', text: 'a printed gloss' }] },
    blocks: [{ source: located, content: [{ text: 'a printed gloss' }] }] }]
  const output = await writePendingDeclarations({ work, paperDir, paperId }, { groups, issues: [
    { code: 'NCK1_OCR_OPTIONS_AMBIGUOUS', path: 'questions.23.options', source: located, message: 'Expected A-B-C-D' },
    { code: 'NCK1_OCR_ANSWER_MISSING', path: 'answers.56', source: { ...located, page: 1, region: { height: 1 } }, message: 'Missing' },
    { code: 'NCK1_OCR_LISTENING_TRANSCRIPT_AMBIGUOUS', path: 'listening.transcript', source: located, message: 'Boundary' },
    { code: 'NCK1_OCR_WRITING_SKELETON_AMBIGUOUS', path: 'groups.writing.application.writingTask.givenSkeleton', message: 'Ambiguous' },
  ] }, [{ pages: ['source-p07', 'source-p08'], answers: { 56: 'shortest' } }])
  const report = readFileSync(output, 'utf8')
  assert.match(report, /选项标签序列异常\n\n- 页码　source · 8\n- 原文　"23\. Options B\. first B\. second/u)
  assert.match(report, /答案材料化缺题\n\n- 页码　source · 8\n- 原文　"56\. shortest/u)
  assert.match(report, /听力源边界\n\n- 页码　source · 8/u)
  assert.match(report, /写作答题框\n\n- 页码　source · 8\n- 原文　"a printed gloss"/u)
  assert.equal(report.match(/## 答案材料化缺题/gu).length, 1)
})

test('an omitted repeated opening cannot claim the closing Right from the first reading', () => {
  const document = { listening: { transcript: [{
    segmentId: 's', text: 'Right. We can meet later. Right.', instruction: '读两遍', questionNumbers: [6],
  }] } }
  const review = { groups: [{ segmentId: 's', playback: { startSeconds: 0, endSeconds: 20 } }] }
  const word = (text, start, duration) => ({ text, start, end: start + duration })
  const segments = [word('Right.', 1, .4), word('We can meet later.', 3, 2), word('Right.', 8, .4),
    word('We can meet later.', 13, 2), word('Right.', 17, .4)]
  const align = segments => alignListeningSentences({ document, review,
    apple: { startSeconds: 0, endSeconds: 20, segments } }).segments[0]
  assert.equal(align(segments).degraded, true)
  segments.splice(3, 0, word('Right.', 11.004, .4))
  const complete = align(segments)
  assert.equal(complete.degraded, false)
  assert.deepEqual(complete.sentences[0].passes.map(({ start, end }) => [start, end]), [[1, 1.4], [11, 11.4]])
})

test('a cloud review whose only word-timed window is Parakeet still gets sentence times', () => {
  const document = { listening: { transcript: [{
    segmentId: 's', text: 'Could we meet today? Sure. See you at noon.', instruction: '读一遍', questionNumbers: [1],
  }] } }
  const run = (text, start) => ({ text, start, end: start + .3, timing: 'tdt_token_duration' })
  const words = ['Could', 'we', 'meet', 'today?', 'Sure.', 'See', 'you', 'at', 'noon.'].map((text, i) => run(text, 1 + i * .5))
  const parakeet = { startSeconds: 0, endSeconds: 10, result: { segments: [{ text: '', start: 1, end: 6, runs: words }] } }
  const evidence = [{ path: 'p.json', kind: 'asr_window', settings: { engine: 'Parakeet TDT/onnx-asr/not_exposed' } }]
  const review = { evidence, groups: [{ segmentId: 's', decision: 'usable', playback: { startSeconds: 0, endSeconds: 10 } }] }
  const [segment] = alignReviewedListeningSentences(document, review, () => parakeet)
  assert.equal(segment.degraded, false)
  assert.deepEqual(segment.sentences.map(({ en, passes }) => [en, passes[0].start]), [['Could we meet today?', 1], ['Sure.', 3], ['See you at noon.', 3.5]])
  // An Apple Speech window, where there is one, keeps its role.
  const apple = { ...evidence[0], path: 'a.json', settings: { engine: 'Apple Speech' } }
  assert.equal(alignReviewedListeningSentences(document, { ...review, evidence: [...evidence, apple] },
    file => file === 'a.json' ? { startSeconds: 0, endSeconds: 10, segments: [] } : parakeet)[0].degraded, true)
})

// Two readings of a text as the engine wrote them; `starts` gives each word's time.
const readTwice = (text, runs, whisper = null) => {
  const document = { listening: { transcript: [{ segmentId: 's', text, instruction: '读两遍', questionNumbers: [18] }] } }
  const window = { startSeconds: 0, endSeconds: 30, result: { segments: [{ text: '', start: 1, end: 30, runs }] } }
  const windows = { 'p.json': window, 'w.json': { startSeconds: 0, endSeconds: 30, result: { segments: [{ text: '', start: 1, end: 30, words: whisper }] } } }
  const evidence = [{ path: 'p.json', kind: 'asr_window', settings: { engine: 'Parakeet TDT/onnx-asr/not_exposed' } },
    ...(whisper ? [{ path: 'w.json', kind: 'asr_window', settings: { engine: 'whisper' }, window: { startSeconds: 0, endSeconds: 30 } }] : [])]
  return alignReviewedListeningSentences(document, { evidence, groups: [{ segmentId: 's', decision: 'usable', playback: { startSeconds: 0, endSeconds: 30 } }] }, file => windows[file])[0]
}
const heard = (words, start) => words.map((text, i) => ({ text, word: text, start: start + i * .4, end: start + i * .4 + .3, timing: 'tdt_token_duration' }))
const KITES = 'Kites may date back three thousand years. The book was written by John Bate.'
const misheard = (secondStart, swallowed = false) => {
  const words = KITES.split(' '), first = heard([...words.slice(0, -1), 'Batees.'], 1)
  if (swallowed) first.at(-1).end = secondStart
  return [...first, ...heard(words.slice(1), secondStart)]
}

test('a misheard last word and an unheard first word leave the seam to the pause between two readings', () => {
  const apart = readTwice(KITES, misheard(9))
  assert.deepEqual(apart.sentences.map(({ passes }) => passes.length), [2, 2])
  assert.ok(apart.sentences[1].passes[0].end < apart.sentences[0].passes[1].start)
  // The engine wrote "Bate. ... Kites" as one word that lasts over the pause.
  const swallowed = readTwice(KITES, misheard(10, true))
  assert.ok(swallowed.sentences[1].passes[0].end < 9 && swallowed.sentences[0].passes[1].start > 7)
  // No pause to tell them apart: nothing is guessed.
  assert.deepEqual(readTwice(KITES, misheard(6.6)).reasons, ['pass boundaries unavailable'])
})

test('the pause is asked last: times another recognition already gives do not move', () => {
  const words = KITES.split(' '), clear = [...heard(words, 1.1), ...heard(words, 9.1)]
  const alone = readTwice(KITES, clear), both = readTwice(KITES, clear, misheard(9))
  assert.equal(both.degraded, false)
  assert.deepEqual(both.sentences.map(({ passes }) => passes.map(({ start }) => start)), alone.sentences.map(({ passes }) => passes.map(({ start }) => start)))
  assert.deepEqual(both.passes.map(({ startSeconds }) => startSeconds), alone.passes.map(({ startSeconds }) => startSeconds))
})

test('a pause handed to the word after it does not let the pause before a one-word answer win', () => {
  const text = 'Could you find the small red book for me? Yes.', words = text.split(' ')
  const second = heard(words.slice(1), 9)
  second[0].start = 6.4
  const result = readTwice(text, [...heard(words.slice(0, -1), 1), ...heard(['Guess.'], 6), ...second])
  assert.deepEqual(result.reasons, ['pass boundaries unavailable'])
})

test('a misheard overlong word after the pause keeps the seam before it, not at the pause before the answer', () => {
  const question = 'Could you find the small red book for me?'.split(' ')
  // "Yes, sir." heard as one word 1.5 s after the question; "Could you" as one word of 1.4 s, 3 s later.
  const first = [...heard(question, 1), ...heard(['Zog.'], 6)], bim = { ...heard(['Bim'], 9.3)[0], end: 10.7 }
  const result = readTwice([...question, 'Yes, sir.'].join(' '), [...first, bim, ...heard([...question.slice(2), 'Yes,', 'sir.'], 10.75)])
  assert.ok(result.passes[0].endSeconds > 6.3, `split at ${result.passes[0]?.endSeconds}`)
})

test('a last answer drawn out over the pause is not cut into the second reading', () => {
  // "Yes." misheard and drawn out, "Could" unheard: [pause before the answer, length of the answer, pause after it].
  const question = 'Could you find the small red book for me?'.split(' '), asked = heard(question, 1)
  for (const [before, length, after] of [[.8, 2, .05], [.8, 1.5, .05], [1, 1.4, .5]]) {
    const start = asked.at(-1).end + before, answer = { ...heard(['Zog.'], start)[0], end: start + length }
    const result = readTwice([...question, 'Yes.'].join(' '), [...asked, answer, ...heard([...question.slice(1), 'Yes.'], answer.end + after)])
    assert.deepEqual(result.reasons, ['pass boundaries unavailable'], `${before} ${length} ${after}`)
  }
})

for (const mode of ['preserves all other bundle bytes', 'rejects a newer revision before writing',
  'rejects files inconsistent with the original manifest']) test(`hydrated listening-only redo ${mode}`, async t => {
  const stale = mode.includes('newer revision'), mismatch = mode.includes('original manifest')
  fakeReviewOrigin(t)
  const { dir, ctx } = fixture(t)
  const { reviewRoot } = await listeningReviewFixture(dir, ctx.paperId)
  json(path.join(reviewRoot, 'products/answerOnly.pdf'), { old: 'products/answerOnly.pdf' })
  ctx.paperDir = reviewRoot
  ctx.state = { paperId: ctx.paperId, steps: {}, background: {}, data: {} }
  rmSync(ctx.statePath)
  const restore = { schemaVersion: 'review-restore-v1', paperId: ctx.paperId,
    origin: 'http://127.0.0.1:18890', revisionId: 'rev-hydrated', bundleDigest: `sha256:${'1'.repeat(64)}` }
  const bindingPath = path.resolve(import.meta.dirname, '../../.amp/import-review-origin')
  const binding = fs.existsSync(bindingPath) ? readFileSync(bindingPath, 'utf8').trim() : ''
  if (binding && !/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/?$/u.test(binding)) restore.origin = new URL(binding).origin
  json(path.join(ctx.paperDir, 'paragraph-summaries-v1.json'), { retained: 'summaries' })
  json(path.join(ctx.paperDir, 'public-search-metadata-v1.json'), { retained: 'metadata' })
  json(path.join(ctx.paperDir, 'listening-review-v1.json'), { method: 'agent_asr_comparison', old: true })
  const stagedListening = path.join(ctx.paperDir, 'analysis-listening.json')
  const theirTeaching = JSON.parse(readFileSync(stagedListening))
  const previousAnalysis = structuredClone(theirTeaching)
  Object.values(previousAnalysis.materials)[0].sentences = [{ id: 'old' }]
  json(stagedListening, previousAnalysis)
  const descriptors = () => Object.entries(snapshot(ctx.paperDir)).filter(([name]) => !name.startsWith('signals/'))
    .map(([name, hex]) => ({ path: name, sha256: sha256(Buffer.from(hex, 'hex')),
      byteLength: hex.length / 2, mediaType: 'application/json', role: name === 'config.json' ? 'config' : 'evidence' }))
  const legacyDigest = productInputDigest(ctx.paperDir, descriptors(), null, { legacy: true })
  json(path.join(ctx.paperDir, 'products/manifest-v1.json'), { inputDigest: legacyDigest })
  const manifest = { schemaVersion: 'web-import-review-bundle-v3', paperId: ctx.paperId, files: descriptors() }
  const printDigest = productInputDigest(ctx.paperDir, manifest.files)
  assert.notEqual(legacyDigest, printDigest)
  restore.bundleDigest = reviewBundleDigest(manifest)
  json(path.join(ctx.paperDir, 'signals/review-restore.json'), restore)
  const status = { ...JSON.parse(fakeStatus(ctx, [{ id: stale ? 'rev-new' : restore.revisionId,
    state: 'changes_requested', bundleDigest: restore.bundleDigest, manifest }])),
    issues: [{ id: 'issue-listening', paperId: ctx.paperId, state: 'open' }] }
  if (!stale && !mismatch) {
    status.latest.state = 'approved'
    status.currentPublishedReview = { revisionId: restore.revisionId, bundleDigest: restore.bundleDigest }
    status.issues[0].revisionId = restore.revisionId
  }
  const before = snapshot(dir), bundle = snapshot(ctx.paperDir)
  const calls = []
  const options = {
    readStatus: async () => JSON.stringify(status),
    inputs: () => Object.fromEntries(Object.entries(snapshot(ctx.paperDir)).filter(([name]) =>
      !['listening-review-v1.json', 'analysis-listening.json'].includes(name))),
    inputDigest: () => printDigest,
    ensureAsr: async () => 'apple-evidence',
    execute: async (_ctx, label) => {
      calls.push(label)
      if (label === 'freeze') assert.fail('print-neutral change must retain frozen PDF')
      return label === 'listening-segment-v2' ? { attempt: 'fresh', review: 'fresh-review' } : {}
    },
    install: async () => {
      assert(!fs.existsSync(path.join(ctx.paperDir, 'listening-review-v1.json')), 'old AI review must be removed')
      json(path.join(ctx.paperDir, 'listening-review-v1.json'), { fresh: true })
      return { groups: 10 }
    },
    qa: async () => ({ dir: 'actual-qa' }),
  }
  const run = () => listeningRedo(ctx, ['--feedback-fix', 'issue-listening'], options)
  if (stale) {
    await assert.rejects(run, /最新修订/)
    assert.deepEqual(snapshot(dir), before)
    assert.deepEqual(calls, [])
  } else if (mismatch) {
    const file = path.join(ctx.paperDir, 'public-search-metadata-v1.json')
    const original = readFileSync(file)
    json(file, { changed: true })
    await assert.rejects(run, /文件哈希不匹配：public-search-metadata-v1.json/)
    assert.deepEqual(calls, [])
    writeFileSync(file, original)
    json(path.join(ctx.paperDir, 'products/answerOnly.pdf'), { changed: true })
    await assert.rejects(run, /文件哈希不匹配：products\/answerOnly.pdf/)
  } else {
    const staleSentenceStep = ctx.state.steps['listening-sentences'] = completed({ stale: true })
    await run()
    assert.notEqual(ctx.state.steps['listening-sentences'], staleSentenceStep)
    delete bundle['listening-review-v1.json']
    const after = snapshot(ctx.paperDir)
    delete after['listening-review-v1.json']
    delete bundle['analysis-listening.json']
    delete after['analysis-listening.json']
    assert.deepEqual(after, bundle)
    assert.deepEqual(JSON.parse(readFileSync(stagedListening)), theirTeaching)
    assert.equal(ctx.state.steps['listening-redo-products'].result.refrozen, false)
    assert(!ctx.state.steps['source-references'], 'must not invent authoring history')
    assert(!ctx.state.steps.freeze, 'must not invent a freeze')
    await run()
    assert.deepEqual(calls, ['prepare-listening-review', 'listening-segment-v2'])
    json(stagedListening, { materials: { s: { segmentId: 's', summaryZh: '改过讲解' } } })
    await assert.rejects(run, /文件哈希不匹配：analysis-listening.json/)
  }
})

test('hydrated listening-only redo submit rejects invalid or unordered step times', async t => {
  const { dir, ctx } = fixture(t)
  const names = ['listening-redo-request', 'listening-redo-segment', 'listening-redo-install',
    'listening-redo-products', 'pdf-qa']
  ctx.state.data.listeningRedo = {}
  const before = snapshot(dir)
  for (const name of names) for (const invalid of [true, 'not-a-date', '2025-01-01T00:00:00Z']) {
    for (const step of names) ctx.state.steps[step] = completed({})
    ctx.state.steps[name].finishedAt = invalid
    await assert.rejects(() => submit(ctx, []), error => {
      assert.equal(error.code, 'SOURCE_REFERENCES_QA_REQUIRED')
      assert(error.message.includes(name))
      return true
    })
    assert.deepEqual(snapshot(dir), before)
    assert(!ctx.state.steps.push)
  }
})
const oldTime = '2026-01-01T00:00:00.000Z'

function fakeReviewOrigin(t) {
  const runtimeState = path.resolve(import.meta.dirname, '../../imports/local-review/state.json')
  const original = fs.readFileSync
  fs.readFileSync = (file, ...args) => String(file) === runtimeState
    ? JSON.stringify({ apiOrigin: 'http://127.0.0.1:18890' }) : original(file, ...args)
  syncBuiltinESMExports()
  t.after(() => { fs.readFileSync = original; syncBuiltinESMExports() })
}

function fakeStatus(ctx, candidates = []) {
  const revisions = candidates.map(revision => ({ paperId: ctx.paperId, reviewKind: 'candidate', ...revision }))
  return JSON.stringify({ paperId: ctx.paperId, latestRevisionId: revisions.at(-1)?.id ?? null,
    latest: revisions.at(-1) ?? null, revisions })
}

function failedPush(ctx, attemptId = '11111111-1111-4111-8111-111111111111', message = '500 SOURCE_REFERENCES_PRODUCER_VERSION_INVALID rejected') {
  ctx.state.steps.push = { startedAt: message.startsWith('500 SOURCE_') ? oldTime : new Date().toISOString(), attemptId }
  json(ctx.statePath, ctx.state)
  const file = path.join(ctx.logs, `push-${attemptId}.log`)
  mkdirSync(ctx.logs, { recursive: true })
  appendFileSync(path.join(ctx.fast, 'push-attempts.jsonl'), `${JSON.stringify({ paperId: ctx.paperId, ...ctx.state.steps.push })}\n`)
  writeFileSync(file, `${JSON.stringify({ type: 'fast-push-attempt-v1', paperId: ctx.paperId, ...ctx.state.steps.push })}\n$ review push\n--- stderr\n${message}\n${JSON.stringify({ type: 'fast-push-exit-v1', attemptId, code: 1, signal: null })}\n`)
  return file
}

function legacyPush(ctx, startedAt = oldTime) {
  ctx.state.steps.push = { startedAt }
  json(ctx.statePath, ctx.state)
  mkdirSync(ctx.logs, { recursive: true })
  const file = path.join(ctx.logs, 'push.log')
  writeFileSync(file, 'IMPORT_REVIEW_SIZE_INVALID\n')
  return file
}
const completed = result => ({ startedAt: oldTime, finishedAt: oldTime, seconds: 0, result })
const json = (file, value) => {
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, JSON.stringify(value))
}
function snapshot(dir) {
  return Object.fromEntries(readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const file = path.join(dir, entry.name)
    return entry.isDirectory()
      ? Object.entries(snapshot(file)).map(([name, bytes]) => [`${entry.name}/${name}`, bytes])
      : [[entry.name, readFileSync(file).toString('hex')]]
  }))
}
function fixture(t, referencesVersion = version) {
  const scratch = path.resolve(import.meta.dirname, '../../.scratch')
  mkdirSync(scratch, { recursive: true })
  const dir = mkdtempSync(path.join(scratch, 'fast-references-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const ctx = {
    paperId: 'paper-synthetic-references', paperDir: path.join(dir, 'paper'), work: path.join(dir, 'work'),
    fast: path.join(dir, 'work/fast'), logs: path.join(dir, 'work/fast/logs'),
    statePath: path.join(dir, 'work/fast/state.json'),
    state: { steps: {}, background: {}, data: {} },
  }
  ctx.state.paperId = ctx.paperId
  for (const name of ['summaries', 'search-metadata', 'ocr-correction-report', 'spelling', 'ocr-review']) {
    ctx.state.steps[name] = completed({ revisionId: name === 'ocr-review' ? 'rev-sealed-ocr' : undefined })
  }
  const results = {
    'source-references': { producerVersion: referencesVersion, outline: [] },
    'pagination-run': { candidateDigest: 'old-candidate' }, 'pagination-plan': { economy8: { pages: 8 } },
    freeze: { largeNoListening: 10, economy8: 8, answerOnly: 2 }, 'pdf-qa': { dir: 'old-qa' },
  }
  for (const name of downstream) ctx.state.steps[name] = completed(results[name])
  json(path.join(ctx.paperDir, 'config.json'), { listening: 'absent-by-exam-design' })
  const sealed = ['nck1-ocr-source-evidence-v1.json', 'nck1-ocr-source-confirmation-v1.json',
    'agent-proofreading-receipt.json', 'nck1-ocr-materialization-producer-receipt-v1.json',
    'nck1-source-materialization-v1.json']
  for (const name of sealed) json(path.join(ctx.paperDir, 'materialization', name), { retained: name, confirmed: true })
  json(path.join(ctx.paperDir, 'signals/agent-proofreading-receipt.json'), { revisionId: 'rev-sealed-ocr' })
  json(path.join(ctx.work, 'proofread-input.json'), { sealed: 'unchanged input' })
  for (const file of ['source-references-v1.json', PAPER_PAGINATION_PLAN_FILE_NAME, 'products/answerOnly.pdf']) {
    json(path.join(ctx.paperDir, file), { old: file, ...(file === 'source-references-v1.json'
      ? { groups: [], ...(typeof referencesVersion === 'string' ? { producerVersion: referencesVersion } : {}) } : {}) })
  }
  json(path.join(ctx.fast, 'pagination/economy8/report.json'), { old: true })
  // Real uploader timing shape: OCR push writes this same untyped timeline as Candidate push.
  json(path.join(ctx.fast, 'upload-timeline.jsonl'), { paperId: ctx.paperId, startedAt: oldTime,
    manifestFiles: 3, uploadedFiles: 3, uploadedBytes: 120, putSeconds: 0.1, putWallSeconds: 0.1,
    putAttempts: 3, putRetries: 0, finalizeSeconds: 0.1, putMode: 'parallel', putConcurrency: 4, completed: true })
  for (const product of ['largeComplete', 'largeNoListening', 'economy8', 'answerOnly']) {
    json(path.join(ctx.work, `handoff/qa/contact-${product}.png`), { retained: product })
    json(path.join(ctx.work, `handoff/qa/${product}.txt`), { retained: product })
  }
  json(path.join(ctx.work, 'handoff/qa/answer-key-comparison.json'), { upstream: true })
  json(path.join(ctx.work, 'handoff/qa/screen-tile-00.png'), { screen: true })
  json(ctx.statePath, ctx.state)
  const calls = []
  const referenceStages = Object.fromEntries(downstream.map(name => [name, async () => {
    calls.push(name)
    if (name === 'source-references') {
      json(path.join(ctx.work, 'source-references-draft.json'), { producerVersion: version, groups: [] })
      json(path.join(ctx.paperDir, 'source-references-v1.json'), { producerVersion: version, groups: [] })
      return { producerVersion: version, outline: [] }
    }
    if (name === 'pagination-plan') json(path.join(ctx.paperDir, PAPER_PAGINATION_PLAN_FILE_NAME), { regenerated: true })
    if (name === 'freeze') json(path.join(ctx.paperDir, 'products/answerOnly.pdf'), { regenerated: true })
    return name === 'pdf-qa' ? { dir: 'new-qa' } : { regenerated: true }
  }]))
  return { dir, ctx, calls, options: { referenceStages } }
}

async function listeningReviewFixture(dir, paperId, options) {
  const previous = process.env.EQB_ANALYZED_PACKAGE_FIXTURE_ONLY
  process.env.EQB_ANALYZED_PACKAGE_FIXTURE_ONLY = '1'
  const { makeReviewRoot } = await import('../verify-universal-nck1-publish.mjs').finally(() => {
    if (previous === undefined) delete process.env.EQB_ANALYZED_PACKAGE_FIXTURE_ONLY
    else process.env.EQB_ANALYZED_PACKAGE_FIXTURE_ONLY = previous
  })
  return makeReviewRoot(path.join(dir, 'actual'), paperId, undefined, { listening: true, ...options })
}

function explainFixtureDistractors(analysis, request) {
  for (const { questions } of request.sourceGroup.material.materials) {
    for (const { questionId, wrongOptions } of questions) {
      const distractors = Object.entries(wrongOptions).filter(([, { mustExplain }]) => mustExplain)
        .map(([label]) => ({ label, explanationZh: '合成录音中的干扰项。' }))
      if (distractors.length) analysis.questions[questionId].distractors = distractors
    }
  }
}

function writeListeningDraftFixture(ctx, analysis) {
  ctx.state.data.summaryParts ??= []
  round2Prompts(ctx)
  const request = JSON.parse(readFileSync(path.join(ctx.fast, 'listening-analysis-request.json')))
  const authored = path.join(ctx.fast, 'listening-analysis-authored.json')
  explainFixtureDistractors(analysis, request)
  for (const { segmentId, sentenceTargets } of request.sourceGroup.material.materials) {
    analysis.materials[segmentId].sentences = sentenceTargets.map(({ id }) => ({ id, zh: `${id} 的译文` }))
  }
  json(authored, { requestDigest: request.requestDigest, analysis })
  return { authored, request }
}

test('public paper writing and enrichment can install listening analysis by itself', async t => {
  const { dir, ctx } = fixture(t)
  const { reviewRoot, projection } = await listeningReviewFixture(dir, ctx.paperId)
  ctx.paperDir = reviewRoot
  ctx.state.data.summaryParts = []
  const config = path.join(reviewRoot, 'config.json')
  json(config, { ...JSON.parse(readFileSync(config)), importProfile: 'public-paper-v1' })
  const materializationPath = projection.manifest.materializationPath
  const sourcePath = path.join(reviewRoot, materializationPath)
  const source = JSON.parse(readFileSync(sourcePath))
  const optionB = source.listening.questions[0].options.find(({ label }) => label === 'B')
  optionB.text = 'By boat.'
  json(sourcePath, source)
  const staged = path.join(reviewRoot, 'analysis-listening.json')
  const valid = JSON.parse(readFileSync(staged))
  const questionId = `question:listening:${source.listening.questions[0].canonicalNumber}`
  valid.questions[questionId].optionTranslationsZh.B = '乘船'
  for (const file of readdirSync(reviewRoot).filter(name => /^analysis-.+\.json$/u.test(name))) {
    rmSync(path.join(reviewRoot, file))
  }
  const prompts = round2Prompts(ctx)
  assert.deepEqual(prompts.map(({ label }) => label), ['检索 metadata', '听力讲解'])
  const [authored] = prompts[1].outputs
  const requestFile = path.join(ctx.fast, 'listening-analysis-request.json')
  const request = JSON.parse(readFileSync(requestFile))
  const writeDraft = analysis => json(authored, { requestDigest: request.requestDigest, analysis })
  assert.throws(() => installListeningSentenceAnalysis(ctx), /缺少听力讲解稿/u)
  writeDraft({ ...valid, paperId: 'another-paper' })
  assert.throws(() => installListeningSentenceAnalysis(ctx), /paperId does not match/u)
  assert(!fs.existsSync(staged))
  explainFixtureDistractors(valid, request)
  const review = path.join(reviewRoot, 'listening-review-v1.json')
  json(review, { evidence: [{ kind: 'asr_window', path: 'missing-asr.json', settings: { engine: 'apple' } }] })
  const [first, second] = request.sourceGroup.material.materials
  const translation = { id: first.sentenceTargets[0].id, zh: '第一句译文' }
  await t.test('rejects duplicate and cross-segment sentence IDs even without ASR timecodes', () => {
    for (const invalid of [translation, { ...translation, id: second.sentenceTargets[0].id }]) {
      const draft = structuredClone(valid)
      draft.materials[first.segmentId].sentences = [translation, { ...invalid, zh: '重复或跨段译文' }]
      writeDraft(draft)
      assert.throws(() => installListeningSentenceAnalysis(ctx), /逐句译文 ID 或 zh 无效/u)
      assert(!fs.existsSync(staged))
    }
  })
  const sentenceDraft = structuredClone(valid)
  sentenceDraft.materials[first.segmentId].sentences = [translation]
  writeDraft(sentenceDraft)
  assert.match(installListeningSentenceAnalysis(ctx).detail, /句级对齐跳过.*missing-asr\.json/u)
  assert.deepEqual(JSON.parse(readFileSync(staged)), valid)
  assert.deepEqual(readdirSync(reviewRoot).filter(name => /^analysis-.+\.json$/u.test(name)), ['analysis-listening.json'])
  writeDraft({ ...valid, questions: {} })
  assert.throws(() => installListeningSentenceAnalysis(ctx), /schema invalid: \/questions/u)
  assert.deepEqual(JSON.parse(readFileSync(staged)), valid)

  rmSync(staged)
  rmSync(review)
  const enrichContext = {
    paperId: ctx.paperId, baseRev: 'rev-fixture', bundle: reviewRoot,
    files: [{ role: 'materialization', path: materializationPath }],
    readBase: async file => {
      assert.equal(file, materializationPath)
      return source
    },
    writeJson: (file, value) => json(path.join(reviewRoot, file), value),
  }
  const plan = await listeningAnalysisEnricher.plan(enrichContext)
  assert.equal(plan.state, 'ok', plan.reason)
  const result = await listeningAnalysisEnricher.run(enrichContext, plan)
  assert.deepEqual(result.aligned, [])
  assert.deepEqual(result.sentenceTargets, {})
  const enrichRequest = listeningAnalysisEnricher.agentRequest(enrichContext, result)
  listeningAnalysisEnricher.mergeAgentResponse(enrichContext, result, enrichRequest, { ...enrichRequest, analysis: valid })
  assert.deepEqual(JSON.parse(readFileSync(staged)), valid)

  await t.test('a late By boat. draft cannot be installed for the new By train. request', () => {
    writeDraft(valid)
    assert.equal(installListeningSentenceAnalysis(ctx).analysisSha256, sha256(readFileSync(staged)))
    optionB.text = 'By train.'
    json(sourcePath, source)
    assert.throws(() => installListeningSentenceAnalysis(ctx), /听力讲解请求已过期/u)
    assert(round2Prompts(ctx).some(({ label }) => label === '听力讲解'))
    assert(!fs.existsSync(staged))
    assert(!fs.existsSync(authored))
    assert.throws(() => installListeningSentenceAnalysis(ctx), /缺少听力讲解稿/u)
    writeDraft(valid)
    assert.throws(() => installListeningSentenceAnalysis(ctx), /听力讲解稿与本次请求摘要不符/u)
    assert(!fs.existsSync(staged))
    assert(round2Prompts(ctx).some(({ label }) => label === '听力讲解'))
    const updated = structuredClone(valid)
    updated.questions[questionId].optionTranslationsZh.B = '乘火车'
    writeListeningDraftFixture(ctx, updated)
    installListeningSentenceAnalysis(ctx)
    assert.equal(JSON.parse(readFileSync(staged)).questions[questionId].optionTranslationsZh.B, '乘火车')
  })
})

test('local enrichment and finalize replay only byte-identical sealed source references', async t => {
  const { dir } = fixture(t)
  const previous = process.env.EQB_ANALYZED_PACKAGE_FIXTURE_ONLY
  process.env.EQB_ANALYZED_PACKAGE_FIXTURE_ONLY = '1'
  const { makeReviewRoot } = await import('../verify-universal-nck1-publish.mjs').finally(() => {
    if (previous === undefined) delete process.env.EQB_ANALYZED_PACKAGE_FIXTURE_ONLY
    else process.env.EQB_ANALYZED_PACKAGE_FIXTURE_ONLY = previous
  })
  const { reviewRoot, projection } = makeReviewRoot(dir)
  const manifest = reviewManifest(reviewRoot, projection, [], 'historical-references-fixture')
  const file = path.join(reviewRoot, 'source-references-v1.json')
  const references = JSON.parse(readFileSync(file))
  delete references.producerVersion
  json(file, references)
  const bytes = readFileSync(file)
  Object.assign(manifest.files.find(file => file.path === 'source-references-v1.json'),
    { sha256: sha256(bytes), byteLength: bytes.length })
  manifest.bundleDigest = reviewBundleDigest(manifest)
  const revision = { ...manifest, manifest, id: 'rev-historical-references', state: 'ready',
    reviewKind: 'candidate', finalizedAt: oldTime }
  const baseline = path.join(dir, 'baseline')
  fs.cpSync(reviewRoot, baseline, { recursive: true })
  const finalize = () => finalizeProjection(reviewRoot, {
    ...revision, id: 'rev-new-references', state: 'uploading', finalizedAt: null,
    manifest: { ...manifest, expectedBaseRevisionId: revision.id },
    evidenceBase: { revision, directory: baseline },
  })
  json(path.join(reviewRoot, 'signals/review-restore.json'), { schemaVersion: 'review-restore-v1',
    origin: process.env.QUESTION_BANK_IMPORT_OPS_ORIGIN || 'http://127.0.0.1:18890',
    paperId: revision.paperId, revisionId: revision.id, bundleDigest: revision.bundleDigest, sealedRevision: revision })
  const project = () => buildLocalReviewProjection(reviewRoot, { replayReferencesFromRevisionId: revision.id })
  assert.deepEqual(project().sourceReferencesBytes, bytes)
  await t.test('finalize accepts unchanged sealed reference bytes', () => {
    assert.deepEqual(finalize().sourceReferencesBytes, bytes)
  })
  appendFileSync(file, ' ')
  assert.throws(project, { code: 'SOURCE_REFERENCES_PRODUCER_VERSION_INVALID' })
  await t.test('finalize rejects changed reference bytes missing the producer version', () => {
    assert.throws(finalize, { code: 'SOURCE_REFERENCES_PRODUCER_VERSION_INVALID' })
  })
})

for (const [edit, expectation] of [
  ['stem', 'retains installed v2 listening evidence after a non-listening stem edit'],
  ['option', 'reruns the listening rule for an edited option using the original ASR'],
  ['legacy', 'reruns the listening rule when the old report has no rule summary'],
  ['reading', 'retains the listening rule after a reading instruction changes'],
]) test(`finish ${expectation}`, async t => {
  const editOption = edit === 'option', legacy = edit === 'legacy', rerun = editOption || legacy
  const { dir, ctx, options } = fixture(t)
  if (rerun) ctx.paperId = `paper-synthetic-listening-rule-${edit}-${process.pid}`
  let { reviewRoot, projection } = await listeningReviewFixture(dir, ctx.paperId, {
    openingListeningText: editOption
      ? 'Blue dolphins travel beyond distant islands while young sailors carefully study maps beside the harbor and curious children quietly gather orange leaves around their peaceful village during bright summer holidays'
      : undefined,
  })
  ctx.paperDir = reviewRoot
  if (rerun) {
    const cliRoot = path.join(import.meta.dirname, 'papers', ctx.paperId)
    symlinkSync(reviewRoot, cliRoot, 'dir')
    t.after(() => rmSync(cliRoot))
  }
  const materializationFile = path.join(reviewRoot, 'materialization/nck1-source-materialization-v1.json')
  const materialization = JSON.parse(readFileSync(materializationFile))
  if (edit === 'reading') {
    const source = materialization.groups[0].blocks[0].source
    materialization.schemaVersion = 'nck1-source-materialization-v4'
    materialization.sourcePresentation = {
      instructions: Object.keys(SOURCE_INSTRUCTION_SLOTS).map(slotId => ({
        slotId, text: slotId.startsWith('listening.') ? '每段录音读一遍。' : 'Source instruction.', source,
      })),
      listeningExample: { state: 'not_supplied', source },
    }
    json(materializationFile, materialization)
    const loaded = loadNck1ReviewSource(reviewRoot)
    projection = { ...loaded, ...importCanonicalCandidate(loaded.sourceInput) }
    assert.deepEqual(projection.issues, [])
  }
  const transcript = projection.materialization.listening.transcript
  const subject = listeningReviewSubject(projection, projection.candidate)
  const asrPath = 'listening-review-evidence/original-apple.json'
  const notePath = 'listening-review-evidence/original-rule.json'
  const putEvidence = (relative, value, kind, window = null, settings = null) => {
    const file = path.join(reviewRoot, relative)
    json(file, value)
    const bytes = readFileSync(file)
    return { path: relative, sha256: sha256(bytes), byteLength: bytes.length, kind, window, settings }
  }
  const words = transcript[0].text.toLowerCase().match(/[a-z]+/gu).map(word => word === 'dolphins' ? 'porpoises' : word)
  const playbackEnd = edit === 'reading' ? 1 + words.length / 5 : 2
  const asr = putEvidence(asrPath, { audioSha256: subject.playbackAudioSha256, startSeconds: 0, endSeconds: subject.durationSeconds,
    result: { segments: [{ text: words.join(' '), start: 1, end: 1 + words.length / 5,
      words: words.map((word, index) => ({ word, start: 1 + index / 5, end: 1 + (index + 1) / 5 })) }] } },
    'asr_window', { startSeconds: 0, endSeconds: subject.durationSeconds },
    { engine: edit === 'reading' ? 'Apple fixture' : 'fixture', model: 'fixture', language: 'en', vad: false, computeType: 'fixture' })
  const groups = transcript.map(({ segmentId, questionNumbers }, index) => ({
    segmentId, questionNumbers, decision: index ? 'blocked' : 'usable', reason: 'fixture comparison',
    limits: [], playback: index ? null : { startSeconds: 1, endSeconds: playbackEnd },
    occurrences: index ? [] : [{ startSeconds: 1, endSeconds: playbackEnd, evidencePaths: [asrPath] }],
  }))
  const rule = { version: 'fixture', normalizationVersion: 'fixture', fuzzyAnchorsEnabled: editOption }
  const normalization = { fixture: true }
  const hash = digestJson(null)
  const note = putEvidence(notePath, { schemaVersion: 'listening-rule-evidence-v2', rule, normalization,
    input: { subject, rule, normalization, sourceTextSha256: sha256(JSON.stringify(transcript)),
      audioSha256: subject.playbackAudioSha256, materializationSha256: hash, silenceSha256: hash,
      ruleCodeSha256: hash, adapterSha256: hash,
      instructionsSha256: digestJson(projection.materialization.sourcePresentation?.instructions || []),
      questionsSha256: digestJson(projection.materialization.listening.questions) },
    rawEvidence: [asr], groups: groups.map(({ reason, limits, ...group }, index) => ({
      ...group, occurrences: group.occurrences.map(({ evidencePaths, ...playback }) => ({ playback, evidencePaths })),
      sourceText: transcript[index].text, issues: [], engineAttempts: [],
      sources: expectedListeningReadings(transcript[index], projection.materialization.sourcePresentation?.instructions).sources,
    })), diagnostic: { schemaVersion: 'listening-diagnostics-v1', path: 'diagnostics.json.gz', encoding: 'gzip',
      sha256: hash, byteLength: 1, decodedSha256: hash, decodedByteLength: 1 } }, 'review_notes')
  json(path.join(reviewRoot, 'listening-review-v1.json'), { schemaVersion: legacy ? 'listening-review-v1' : 'listening-review-v2',
    subject, reviewedBy: 'import_agent', reviewedAt: oldTime, method: 'asr_source_comparison',
    untrustedContentHandledAsData: true, scope: { purpose: 'teacher_navigation',
      verbatim: 'not_certified', wholeRecordingContent: 'not_certified' }, groups, evidence: legacy ? [asr] : [asr, note] })
  if (editOption) materialization.listening.questions[0].options[0].text = 'Porpoises.'
  if (edit === 'stem') materialization.groups[0].questions[0].stem = 'What is the purpose of the notice?'
  if (edit === 'reading') materialization.sourcePresentation.instructions.find(item => item.slotId === 'reading.a').text = 'Choose the best answer.'
  if (!legacy) json(materializationFile, materialization)
  const loaded = loadNck1ReviewSource(reviewRoot)
  const { candidate, issues } = importCanonicalCandidate(loaded.sourceInput)
  assert.deepEqual(issues, [])
  const current = listeningReviewSubject(loaded, candidate)
  if (!legacy) assert.notEqual(current.candidateDigest, subject.candidateDigest)
  const asrStage = ctx.state.steps['asr-apple-rule-v2'] = completed({ retained: true })
  const sentenceStage = ctx.state.steps['listening-sentences'] = completed({ stale: true })
  writeListeningDraftFixture(ctx, JSON.parse(readFileSync(path.join(reviewRoot, 'analysis-listening.json'))))
  await finish(ctx, [], options)
  assert.notEqual(ctx.state.steps['listening-sentences'], sentenceStage)
  const { review } = readListeningReview(reviewRoot, current, transcript)
  if (rerun) {
    const attempt = ctx.state.data.listeningSegmentAttempt.attempt
    const ruleInput = JSON.parse(readFileSync(path.join(attempt, 'input.json')))
    assert.equal(ruleInput.inference, 'not_run')
    assert.equal(ruleInput.questionsSha256, digestJson(materialization.listening.questions))
    assert.equal(review.evidence[0].sha256, asr.sha256)
    assert.equal(review.groups[0].decision, 'review_required')
    if (editOption) assert.match(review.groups[0].reason, /FUZZY_ANCHOR_PROTECTED_WORD/u)
  } else {
    assert.deepEqual(review.groups, groups)
    assert.deepEqual(review.evidence[0], asr)
    assert.equal(ctx.state.steps['asr-apple-rule-v2'], asrStage)
  }
  assert.equal(sha256(readFileSync(path.join(reviewRoot, notePath))), note.sha256)
  if (edit === 'stem') {
    // Another whole `finish` after the local preview leaves the sealed blind-solve record alone: `reopen` checks it (BUB-824).
    ctx.state.data.blindSolve = true
    ctx.state.steps['local-preview'] = completed({ target: 'local', revisionId: 'rev-local' })
    const record = path.join(reviewRoot, 'signals/blind-solve.json')
    json(record, { sealed: true })
    await finish(ctx, [], options)
    assert.deepEqual(JSON.parse(readFileSync(record)), { sealed: true })
    assert.ok(fs.existsSync(path.join(ctx.fast, 'blind-solve/sealed.json')))
  }
  if (edit === 'reading') {
    prebindReviewFixtureReferences(reviewRoot, { expectedCandidateDigest: candidate.candidateDigest })
    const projection = buildLocalReviewProjection(reviewRoot)
    for (const publicPaper of [false, true]) await t.test(publicPaper
      ? 'public-paper-v1 with only listening analysis freezes four PDFs and passes submit preflight after listening-redo'
      : 'listening-redo refreshes the companion for new sentence timings and passes submit preflight', async t => {
      fakeReviewOrigin(t)
      const { dir, ctx } = fixture(t)
      ctx.paperDir = path.join(dir, 'hydrated')
      fs.cpSync(reviewRoot, ctx.paperDir, { recursive: true })
      const analysisPath = path.join(ctx.paperDir, 'analysis-listening.json')
      const oldAnalysis = JSON.parse(readFileSync(analysisPath))
      delete oldAnalysis.materials[transcript[0].segmentId].sentences
      json(analysisPath, oldAnalysis)
      if (publicPaper) {
        const config = path.join(ctx.paperDir, 'config.json')
        const raw = JSON.parse(readFileSync(config))
        raw.importProfile = 'public-paper-v1'
        raw.provenance.month = 10
        json(config, raw)
        for (const file of readdirSync(ctx.paperDir).filter(name => name.startsWith('analysis-') && name.endsWith('.json'))) {
          if (file !== 'analysis-listening.json') rmSync(path.join(ctx.paperDir, file))
        }
        const targets = enumerateParagraphSummaryTargets(projection.materialization)
        json(path.join(ctx.paperDir, 'paragraph-summaries-v1.json'), {
          schemaVersion: 'paragraph-summaries-v1', paperId: ctx.paperId,
          sourceDigest: projection.sourceDigest, candidateDigest: projection.candidateDigest,
          groups: [...Map.groupBy(targets, ({ groupId }) => groupId)].map(([groupId, paragraphs]) => ({
            groupId, paragraphs: paragraphs.map(({ paragraphId }) => ({ paragraphId, summary: '合成段落摘要。' })),
          })),
        })
        const freeze = env => spawnSync(process.execPath, [path.join(import.meta.dirname, 'freeze-products.mjs'),
          '--paper-dir', ctx.paperDir, '--parallel'], { encoding: 'utf8', timeout: 360_000, env: { ...process.env, ...env } })
        const printed = (result) => {
          assert.equal(result.status, 0, [
            result.error,
            result.signal && `Signal: ${result.signal}`,
            result.stderr,
          ].filter(Boolean).join('\n'))
          const manifest = JSON.parse(readFileSync(path.join(ctx.paperDir, 'products/manifest-v1.json')))
          return [{ ...manifest, files: manifest.files.map(({ sha256: _, ...file }) => file) }, ...manifest.files.map(({ path: file }) =>
            readFileSync(path.join(ctx.paperDir, file), 'latin1').replace(/\/(?:CreationDate|ModDate) ?\([^)]*\)|\/ID ?\[[^\]]*\]/gu, ''))]
        }
        // On the server the editions are printed one after another in one process (BUB-767): the same PDFs, and a failure names its edition.
        const together = printed(freeze({}))
        rmSync(path.join(ctx.paperDir, 'products'), { recursive: true })
        const broken = freeze({ EQB_FREEZE_PARALLEL: '1', PLAYWRIGHT_BROWSERS_PATH: '/nowhere', PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH: '/nowhere' })
        assert.equal(broken.status, 1)
        assert.match(broken.stderr, /^largeComplete: /mu)
        for (const name of readdirSync(ctx.paperDir)) if (name.startsWith('.products-')) rmSync(path.join(ctx.paperDir, name), { recursive: true })
        assert(together.every((part, index, { length }) => length === 5 && part), '四款 PDF')
        const inTurn = printed(freeze({ EQB_FREEZE_PARALLEL: '1' }))
        together.forEach((part, index) => assert.deepEqual(inTurn[index], part, `第 ${index} 项`))
      } else freezeCompanionFixture(ctx.paperDir)
      // Sealed before transcripts had to be checked against the recording (BUB-687): a new upload of it stops,
      // the redo of its cuts and sentences does not.
      assert.throws(() => prepareReviewPush(ctx.paperDir), { code: 'LISTENING_NOT_CHECKED_AGAINST_RECORDING' })
      const before = buildLocalReviewProjection(ctx.paperDir)
      const manifest = reviewManifest(ctx.paperDir, before)
      validateReviewBundleManifest(manifest)
      if (publicPaper) {
        assert.deepEqual(Object.keys(before.analysisSidecars), ['listening-analysis-v1.json'])
        assert.equal(manifest.analysisDigest, before.analysisDigest)
        assert(manifest.files.some(({ path }) => path === 'analysis-listening.json'))
        assert.deepEqual(before.frozenProducts.manifest.files.map(({ path }) => path),
          PAPER_PDF_EDITIONS.map(edition => `products/${edition}.pdf`))
        assert(!Object.hasOwn(before.frozenProducts.manifest, 'analysisDigest'))
        assert(!fs.existsSync(path.join(ctx.paperDir, 'products/analysis.pdf')))
        const revision = { ...manifest, manifest, id: 'rev-public-four-pdfs', state: 'ready',
          reviewKind: 'candidate', finalizedAt: oldTime }
        assert.equal(finalizeProjection(ctx.paperDir, revision).analysisDigest, manifest.analysisDigest)
        assert.equal(buildNck1SealedReviewProjection(ctx.paperDir, revision).analysisDigest, manifest.analysisDigest)
      }
      const binding = path.resolve(import.meta.dirname, '../../.amp/import-review-origin')
      const boundOrigin = fs.existsSync(binding) ? new URL(readFileSync(binding, 'utf8').trim()).origin : null
      const restore = { schemaVersion: 'review-restore-v1', paperId: ctx.paperId,
        origin: boundOrigin && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/u.test(boundOrigin)
          ? boundOrigin : 'http://127.0.0.1:18890',
        revisionId: 'rev-hydrated', bundleDigest: reviewBundleDigest(manifest) }
      const reviewFile = path.join(ctx.paperDir, 'listening-review-v1.json')
      const reviewBytes = readFileSync(reviewFile)
      json(path.join(ctx.paperDir, 'signals/review-restore.json'), restore)
      const status = JSON.parse(fakeStatus(ctx, [{ id: restore.revisionId,
        state: 'changes_requested', bundleDigest: restore.bundleDigest, manifest }]))
      status.issues = [{ id: 'issue-listening', paperId: ctx.paperId, state: 'open' }]
      let freezeRuns = 0, qaRuns = 0
      const run = () => listeningRedo(ctx, ['--feedback-fix', 'issue-listening'], {
        readStatus: async () => JSON.stringify(status),
        ensureAsr: async () => asrPath,
        install: () => writeFileSync(reviewFile, reviewBytes),
        execute: (_ctx, label, args) => {
          if (label !== 'freeze') return {}
          freezeRuns++
          assert(fs.existsSync(path.join(ctx.paperDir, PRODUCT_MANIFEST)))
          const result = spawnSync(process.execPath, args, { encoding: 'utf8', timeout: 60_000 })
          assert.equal(result.status, 0, result.stderr || String(result.error))
        },
        qa: () => { qaRuns++; return { dir: 'new-qa' } },
      })
      await run()
      const after = buildLocalReviewProjection(ctx.paperDir)
      assert.equal(after.frozenProducts.manifest.inputDigest, before.frozenProducts.manifest.inputDigest)
      assert.notEqual(after.analysisDigest, before.analysisDigest)
      assert(after.analysisSidecars['listening-analysis-v1.json'].materials[transcript[0].segmentId].sentences[0].passes.length)
      for (const { path: file } of before.frozenProducts.manifest.files.filter(({ path }) => path !== 'products/analysis.pdf')) {
        assert.deepEqual(after.frozenProducts.bytes[file], before.frozenProducts.bytes[file])
      }
      assert.doesNotThrow(() => assertListeningRedoReady(ctx))
      if (publicPaper) {
        assert.deepEqual(after.frozenProducts.bytes, before.frozenProducts.bytes)
      } else {
        assert.notDeepEqual(after.frozenProducts.bytes['products/analysis.pdf'], before.frozenProducts.bytes['products/analysis.pdf'])
        const receipt = ctx.state.steps['listening-redo-products'].result
        receipt.analysisDigest = before.analysisDigest
        await assert.rejects(() => submit(ctx, ['--resolves', 'issue-listening']), /保留输入或冻结输入已变化/u)
        receipt.analysisDigest = after.analysisDigest
      }
      await run()
      assert.equal(freezeRuns, publicPaper ? 0 : 1)
      assert.equal(qaRuns, 1)
    })
    const asset = projection.analysisSidecars['listening-analysis-v1.json']
    const firstPass = asset.materials[transcript[0].segmentId].sentences[0].passes[0]
    firstPass.start = Number((firstPass.start + .004).toFixed(3))
    const staged = path.join(reviewRoot, 'analysis-listening.json')
    json(staged, asset)
    assert.throws(() => buildLocalReviewProjection(reviewRoot), /sentences must match the program alignment/)

    // Recreate the receipt that the previous aligner would have sealed.
    const bytes = readFileSync(staged)
    const analysisDigest = digestJson(projection.analysisSidecars)
    const manifest = reviewManifest(reviewRoot, { ...projection, analysisDigest }, [], 'historical-sentence-fixture')
    const revision = { id: 'rev-historical-sentences', state: 'ready', reviewKind: 'candidate',
      finalizedAt: oldTime, ...manifest, manifest }
    const replayed = buildNck1SealedReviewProjection(reviewRoot, revision)
    assert.equal(replayed.analysisDigest, analysisDigest)
    assert.deepEqual(replayed.analysisSidecars['listening-analysis-v1.json'], asset)
    assert.deepEqual(readFileSync(staged), bytes)
  }
})

test('after-proofread redo checks newly supplied cuts even with a sealed recording transcript', t => {
  const paperId = `paper-synthetic-recording-redo-${process.pid}`
  const paperDir = path.join(import.meta.dirname, 'papers', paperId)
  const work = path.resolve(import.meta.dirname, '../../imports/ocr-proofread', paperId)
  t.after(() => {
    rmSync(paperDir, { recursive: true, force: true })
    rmSync(work, { recursive: true, force: true })
  })
  json(path.join(paperDir, 'config.json'), {})
  const manifest = path.join(paperDir, 'universal-source-manifest.json')
  json(manifest, { paperId, documents: [{ documentId: 'recording-transcript', sha256: 'old' }] })
  const audioDir = path.join(paperDir, 'materialization/listening-audio')
  const audio = Buffer.from('test recording')
  json(path.join(audioDir, 'segments-v1.json'), { paperId, playbackAudioSha256: sha256(audio), durationSeconds: 30 })
  writeFileSync(path.join(audioDir, 'playback.mp3'), audio)
  const cuts = path.join(work, 'new-cuts.json')
  json(cuts, { schemaVersion: 'listening-review-v1', subject: {
    paperId, playbackAudioSha256: sha256(audio), durationSeconds: 30,
  }, groups: [] })
  const statePath = path.join(work, 'fast/state.json')
  json(statePath, { paperId, steps: Object.fromEntries(['flags-present', 'compile', 'ocr-review', 'materialize']
    .map(name => [name, completed({})])), background: {}, data: {} })
  const snapshot = readFileSync(manifest)
  const run = args => spawnSync(process.execPath, [path.join(import.meta.dirname, 'fast-import.mjs'),
    'after-proofread', paperId, ...args], { encoding: 'utf8' })
  for (const args of [['--redo-from', 'materialize', '--audio-transcript', cuts], []]) {
    const result = run(args)
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /录音转写需要本卷播放音频 SHA-256 和十段/u)
    assert.deepEqual(readFileSync(manifest), snapshot)
  }
})

test('a listening paper without its recording transcript stops instead of using the printed one', t => {
  const { dir } = fixture(t)
  const manifest = path.join(dir, 'paper/universal-source-manifest.json')
  json(manifest, { documents: [{ documentId: 'questions' }, { documentId: 'recording-transcript' }] })
  assert.doesNotThrow(() => assertRecordingTranscriptSealed(path.dirname(manifest), 'paper-x'))
  json(manifest, { documents: [{ documentId: 'questions' }, { documentId: 'unofficial-listening' }] })
  assert.throws(() => assertRecordingTranscriptSealed(path.dirname(manifest), 'paper-x'), /必须由录音定稿.*不能用印刷稿代替/u)
})

test('after-proofread forwards explicit body width to figure-sizes on resume', t => {
  const paperId = `paper-synthetic-fast-body-width-${process.pid}`
  const paperDir = path.join(import.meta.dirname, 'papers', paperId)
  const work = path.resolve(import.meta.dirname, '../../imports/ocr-proofread', paperId)
  assert(!fs.existsSync(paperDir) && !fs.existsSync(work))
  t.after(() => {
    rmSync(paperDir, { recursive: true, force: true })
    rmSync(work, { recursive: true, force: true })
  })
  json(path.join(paperDir, 'config.json'), { listening: 'absent-by-exam-design' })
  json(path.join(paperDir, 'universal-source-manifest.json'), { documents: [] })
  const materializationPath = path.join(paperDir, 'materialization/nck1-source-materialization-v1.json')
  json(materializationPath, { groups: [], media: [{
    mediaId: 'chart', usage: 'content', presentation: { widthRatio: 1 },
    extraction: { kind: 'pdf_crop', documentId: 'questions', page: 12, region: { width: .4 } },
  }] })
  json(path.join(paperDir, 'materialization/nck1-ocr-source-evidence-v1.json'), { documents: [] })
  const statePath = path.join(work, 'fast/state.json')
  const state = { paperId, steps: Object.fromEntries([
    'flags-present', 'compile', 'ocr-review', 'materialize', 'chinese-numbering', 'presentation',
    'subtitles-watermarks', 'spelling', 'verify', 'answer-check', 'build', 'round2-requests',
  ].map(name => [name, completed({})])), background: {}, data: { summaryParts: [] } }
  json(statePath, state)
  const run = args => spawnSync(process.execPath, [path.join(import.meta.dirname, 'fast-import.mjs'),
    'after-proofread', paperId, ...args], { encoding: 'utf8' })
  const missing = run([])
  assert.notEqual(missing.status, 0)
  assert.match(missing.stderr, /Too few text observations/u)
  const result = run(['--body-width-ratio', '0.785894'])
  assert.equal(result.status, 0, result.stderr)
  assert.equal(JSON.parse(readFileSync(materializationPath)).media[0].presentation.widthRatio, .509)
  assert(JSON.parse(readFileSync(statePath)).steps['figure-sizes'].finishedAt)
  assert.match(readFileSync(path.join(work, 'fast/logs/figure-sizes.log'), 'utf8'),
    /--body-width-ratio 0\.785894/u)
  assert.match(readFileSync(path.join(work, 'pending-declarations.md'), 'utf8'), /当前诊断未发现待声明项/u)
  const signal = path.join(paperDir, 'signals/ai-answer-check.json')
  const answerReport = path.join(work, 'handoff/qa/answer-key-comparison.json')
  const submittedState = JSON.parse(readFileSync(statePath))
  submittedState.steps.push = completed({ revisionId: 'rev-submitted' })
  json(statePath, submittedState)
  json(signal, { ok: true, candidateDigest: 'original' })
  const signalBytes = readFileSync(signal)
  const reportBytes = readFileSync(answerReport)
  const materializationBytes = readFileSync(materializationPath)
  json(materializationPath, { ...JSON.parse(materializationBytes), answers: [{ canonicalNumber: 21, value: 'A' }] })
  const resumed = run([])
  assert.equal(resumed.status, 0, resumed.stderr)
  assert.deepEqual(readFileSync(signal), signalBytes)
  assert.deepEqual(readFileSync(answerReport), reportBytes)
  assert.deepEqual(JSON.parse(readFileSync(statePath)).steps['answer-check'], submittedState.steps['answer-check'])
  delete submittedState.steps.push
  json(statePath, submittedState)
  writeFileSync(materializationPath, materializationBytes)

  const sourceFlags = path.join(work, 'source-flags')
  json(path.join(sourceFlags, 'answer-p01.json'), { answers: { 21: 'A' } })
  json(path.join(sourceFlags, 'answer-p02.json'), { answers: { 21: 'B' } })
  const blocked = run([])
  assert.equal(blocked.status, 2, blocked.stderr)
  assert.match(blocked.stderr, /抄录冲突 21.*材料化漏题 21/u)
  assert.equal(fs.existsSync(signal), false)
  assert.equal(JSON.parse(readFileSync(statePath)).steps['answer-check'], undefined)
  json(materializationPath, { ...JSON.parse(readFileSync(materializationPath)),
    issues: [{ code: 'NCK1_OCR_SOURCE_NUMBER_MISMATCH', path: 'questions.21', source: { page: 4 } }] })
  assert.equal(run([]).status, 2)
  assert.match(readFileSync(path.join(work, 'pending-declarations.md'), 'utf8'), /题号映射[\s\S]*页码　4/u)
})

test('producer and driver import the same pure version constant; current results remain cache hits', async t => {
  assert.equal(version, 'ocr-source-references-producer-v27')
  assert.equal(producerVersion, version)
  const { dir, ctx, calls, options } = fixture(t)
  const before = snapshot(dir)
  await finish(ctx, [], options)
  assert.deepEqual(calls, [])
  assert.deepEqual(snapshot(dir), before)
  assertReferenceProductsReady(ctx)
})

test('essay errata changes invalidate finalized reference cache until declarations match', t => {
  const { ctx } = fixture(t)
  const file = path.join(ctx.work, 'source-reference-text-corrections.json')
  const finalized = path.join(ctx.paperDir, 'source-references-v1.json')
  const entries = [{ paragraphId: 'sample-p1', before: 'popcom', after: 'popcorn', reason: '流传版错字' }]
  json(file, { entries })
  assert.throws(() => assertReferenceProductsReady(ctx), { code: 'SOURCE_REFERENCES_FINISH_REQUIRED' })
  json(finalized, { ...JSON.parse(readFileSync(finalized)), essayTextCorrections: entries })
  assertReferenceProductsReady(ctx)
  json(file, { entries: [{ ...entries[0], reason: '补充原页依据' }] })
  assert.throws(() => assertReferenceProductsReady(ctx), { code: 'SOURCE_REFERENCES_FINISH_REQUIRED' })
  json(file, { entries: [] })
  assert.throws(() => assertReferenceProductsReady(ctx), { code: 'SOURCE_REFERENCES_FINISH_REQUIRED' })
})

for (const profileId of ['national-legacy', 'zhejiang-legacy']) for (const bindingIn of ['state', 'config']) {
  test(`${profileId} authored OCR report from ${bindingIn} requires exact projection before reuse`, async t => {
    const { ctx, calls, options } = fixture(t)
    delete ctx.state.steps['ocr-correction-report']
    if (bindingIn === 'state') ctx.state.data.formatProfileBinding = { profileId }
    else json(path.join(ctx.paperDir, 'config.json'), {
      listening: 'absent-by-exam-design', formatProfileBinding: { profileId },
    })
    const report = path.join(ctx.paperDir, 'agent-ocr-correction-report-v2.json')
    json(report, { entries: [{ category: 'source_layout_error', before: '24.', after: '25.' }] })
    const before = readFileSync(report)
    // The intentionally incomplete source must fail projection, preserving the authored report.
    await assert.rejects(() => finish(ctx, [], options), /universal-source-manifest\.json is missing/u)
    assert.deepEqual(readFileSync(report), before)
    assert.deepEqual(calls, [])
    assert.equal(ctx.state.steps['ocr-correction-report'].finishedAt, undefined)
  })
}

for (const artifact of ['draft', 'finalized']) for (const [shape, value] of [
  ['old group content', { groups: ['OLD_REFERENCE_CONTENT'] }],
  ['missing section', { groups: [{ essays: { entries: [] } }] }],
  ['missing groups', {}],
  ['invalid JSON', '{'],
]) test(`current marker cannot reuse ${artifact} with ${shape}; rebuild retains Candidate guards and sealed OCR`, async t => {
  const { dir, ctx, calls, options } = fixture(t)
  const file = artifact === 'draft' ? path.join(ctx.work, 'source-references-draft.json')
    : path.join(ctx.paperDir, 'source-references-v1.json')
  if (shape === 'invalid JSON') {
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(file, value)
  } else json(file, value)
  assert.throws(() => assertReferenceProductsReady(ctx), { code: 'SOURCE_REFERENCES_FINISH_REQUIRED' })
  ctx.state.data.candidateRevisionId = 'retained-candidate'
  const before = snapshot(dir)
  await assert.rejects(() => finish(ctx, [], options), { code: 'SOURCE_REFERENCES_RECONCILIATION_REQUIRED' })
  assert.deepEqual(snapshot(dir), before)
  assert.deepEqual(calls, [])
  delete ctx.state.data.candidateRevisionId
  const sealed = snapshot(path.join(ctx.paperDir, 'materialization'))
  await finish(ctx, [], options)
  assert.deepEqual(calls, downstream)
  assert.deepEqual(snapshot(path.join(ctx.paperDir, 'materialization')), sealed)
  assertReferenceProductsReady(ctx)
})

test('first finish after normal push-ocr accepts the shared upload timeline', async t => {
  const { ctx, calls, options } = fixture(t)
  for (const name of downstream) delete ctx.state.steps[name]
  json(ctx.statePath, ctx.state)
  await uploadReviewBundle({
    paperDir: ctx.paperDir,
    manifest: { schemaVersion: 'web-import-ocr-review-bundle-v1', paperId: ctx.paperId, files: [] },
    timelinePath: path.join(ctx.fast, 'upload-timeline.jsonl'),
    resolveReviewFile: () => { throw new Error('empty OCR fixture has no uploads') },
    api: async () => ({ revision: { id: 'rev-sealed-ocr', reviewKind: 'ocr' }, missingFiles: [] }),
  })
  const timeline = readFileSync(path.join(ctx.fast, 'upload-timeline.jsonl'))
  await finish(ctx, [], options)
  assert.deepEqual(calls, downstream)
  assert.deepEqual(readFileSync(path.join(ctx.fast, 'upload-timeline.jsonl')), timeline)
  assert.equal(ctx.state.steps['ocr-review'].result.revisionId, 'rev-sealed-ocr')
  assertReferenceProductsReady(ctx)
})

test('dead loopback binding never invokes a network client or local Review wrapper during finish/redo', t => {
  const { ctx } = fixture(t, 'old-version')
  const input = path.join(ctx.fast, 'test-context.json')
  json(input, ctx)
  const binding = path.resolve(import.meta.dirname, '../../.amp/import-review-origin')
  const moduleUrl = new URL('./fast-import.mjs', import.meta.url).href
  const child = spawnSync(process.execPath, ['--input-type=module', '--eval', `
    import assert from 'node:assert/strict'
    import fs from 'node:fs'
    import cp from 'node:child_process'
    import { syncBuiltinESMExports } from 'node:module'
    const read = fs.readFileSync, exists = fs.existsSync
    const binding = ${JSON.stringify(binding)}
    // The vectors are made on this machine by a program of their own; whether its packages are installed is not the point here.
    fs.existsSync = file => String(file) === binding || (!String(file).includes('scripts/similar/node_modules') && exists(file))
    fs.readFileSync = (file, ...args) => String(file) === binding
      ? 'http://127.0.0.1:19023' : read(file, ...args)
    let externalCalls = 0
    const external = () => { externalCalls++; throw new Error('unexpected network or Review wrapper') }
    cp.spawn = cp.spawnSync = cp.execFileSync = external
    globalThis.fetch = external
    syncBuiltinESMExports()
    const { finish, requestedRedo } = await import(${JSON.stringify(moduleUrl)})
    const ctx = JSON.parse(read(${JSON.stringify(input)}, 'utf8'))
    await requestedRedo(ctx, 'source-references')
    const referenceStages = Object.fromEntries(${JSON.stringify(downstream)}.map(name => [name, () =>
      name === 'source-references' ? { producerVersion: ${JSON.stringify(version)}, outline: [] }
        : name === 'pdf-qa' ? { dir: 'new-qa' } : {}
    ]))
    await finish(ctx, [], { referenceStages })
    assert.equal(externalCalls, 0)
  `], { encoding: 'utf8', timeout: 30000 })
  assert.equal(child.status, 0, child.stderr || child.stdout)
})

for (const old of ['ocr-source-references-producer-v1', 'ocr-source-references-producer-v16', 'ocr-source-references-producer-v999', undefined]) {
  test(`stale/missing version (${old}) rebuilds downstream once and preserves sealed OCR bytes`, async t => {
    const { ctx, calls, options } = fixture(t, old)
    // Explicit undefined removes the field instead of using fixture's default.
    if (old === undefined) delete ctx.state.steps['source-references'].result.producerVersion
    const before = snapshot(path.join(ctx.paperDir, 'materialization'))
    const input = readFileSync(path.join(ctx.work, 'proofread-input.json'))
    const qaBefore = snapshot(path.join(ctx.work, 'handoff/qa'))
    await finish(ctx, [], options)
    assert.deepEqual(calls, downstream)
    assert.deepEqual(snapshot(path.join(ctx.paperDir, 'materialization')), before)
    assert.deepEqual(readFileSync(path.join(ctx.work, 'proofread-input.json')), input)
    assert.equal(ctx.state.steps['ocr-review'].result.revisionId, 'rev-sealed-ocr')
    const archived = snapshot(path.join(ctx.work, 'superseded'))
    for (const name of ['source-references-v1.json', PAPER_PAGINATION_PLAN_FILE_NAME, 'products/answerOnly.pdf',
      'pagination/economy8/report.json']) assert(Object.keys(archived).some(file => file.endsWith(name)), name)
    for (const [name, bytes] of Object.entries(qaBefore)) {
      if (name === 'answer-key-comparison.json' || name === 'screen-tile-00.png') {
        assert.equal(snapshot(path.join(ctx.work, 'handoff/qa'))[name], bytes)
      } else {
        const retained = Object.keys(archived).find(file => file.endsWith(name))
        assert(retained, name)
        assert.equal(archived[retained], bytes)
      }
    }
    assertReferenceProductsReady(ctx)
    const completedState = readFileSync(ctx.statePath)
    await finish(ctx, [], options)
    assert.deepEqual(calls, downstream, 'second run must reuse every rebuilt step')
    assert.deepEqual(readFileSync(ctx.statePath), completedState)
  })
}

// A completed workspace produced under any supported historical version is a
// cache hit as generated; upgrading the producer never invalidates it.
for (const old of ['ocr-source-references-producer-v17', 'ocr-source-references-producer-v18',
  'ocr-source-references-producer-v21', 'ocr-source-references-producer-v23', 'ocr-source-references-producer-v24',
  'ocr-source-references-producer-v25', 'ocr-source-references-producer-v26']) {
  test(`supported historical version (${old}) stays a cache hit and is submission-ready`, async t => {
    const { dir, ctx, calls, options } = fixture(t, old)
    json(path.join(ctx.paperDir, 'source-references-v1.json'), { producerVersion: old, groups: [] })
    const before = snapshot(dir)
    await finish(ctx, [], options)
    assert.deepEqual(calls, [])
    assert.deepEqual(snapshot(dir), before)
    assertReferenceProductsReady(ctx)
  })
}

// Any declared-version mismatch across state, draft and finalized sidecar is
// stale and rebuilds, even when both versions are individually supported.
for (const [stateVersion, fileVersion] of [
  ['ocr-source-references-producer-v26', 'ocr-source-references-producer-v25'],
  ['ocr-source-references-producer-v25', 'ocr-source-references-producer-v26'],
]) test(`state/file version mismatch (${stateVersion} vs ${fileVersion}) rebuilds`, async t => {
  const { ctx, calls, options } = fixture(t, stateVersion)
  json(path.join(ctx.paperDir, 'source-references-v1.json'), { producerVersion: fileVersion, groups: [] })
  await finish(ctx, [], options)
  assert.deepEqual(calls, downstream)
  assert.equal(ctx.state.steps['source-references'].result.producerVersion, version)
  assertReferenceProductsReady(ctx)
})

test('redo from chinese-numbering retains materialization and immutable OCR, invalidates reports and digests', async t => {
  const { ctx } = fixture(t)
  const before = snapshot(path.join(ctx.paperDir, 'materialization'))
  json(path.join(ctx.paperDir, 'agent-ocr-correction-report-v2.json'), { finalized: true })
  ctx.state.steps['chinese-numbering'] = completed({ changes: [] })
  await requestedRedo(ctx, 'chinese-numbering')
  assert.deepEqual(snapshot(path.join(ctx.paperDir, 'materialization')), before)
  assert(ctx.state.steps['ocr-review'])
  for (const name of ['chinese-numbering', 'spelling', 'ocr-correction-report', ...downstream]) {
    assert(!ctx.state.steps[name], name)
  }
  assert(!Object.hasOwn(snapshot(ctx.paperDir), 'agent-ocr-correction-report-v2.json'))
})

test('redo after a title edit retains the installed listening review and its ASR attempt', async t => {
  const { ctx } = fixture(t)
  const config = path.join(ctx.paperDir, 'config.json')
  json(config, { provenance: { paperName: '新卷名' } })
  const listening = path.join(ctx.paperDir, 'listening-review-v1.json')
  json(listening, { review: 'retained' })
  const before = readFileSync(listening)
  ctx.state.data.listeningSegmentAttempt = { review: 'retained-attempt.json' }
  ctx.state.steps['asr-apple-rule-v2'] = completed({})
  ctx.state.steps['listening-review'] = completed({})
  await requestedRedo(ctx, 'build')
  assert.deepEqual(readFileSync(listening), before)
  assert.deepEqual(ctx.state.data.listeningSegmentAttempt, { review: 'retained-attempt.json' })
  assert(ctx.state.steps['asr-apple-rule-v2'])
  assert(ctx.state.steps['listening-review'])
  assert(!ctx.state.steps.freeze, 'printed title affects the PDFs')
})

for (const redo of ['search-metadata', 'asr-apple-rule-v2']) {
  test(`redo of ${redo} retains pagination and frozen PDFs`, async t => {
    const { ctx } = fixture(t)
    ctx.state.steps[redo] = completed({})
    const products = snapshot(path.join(ctx.paperDir, 'products'))
    const printSteps = Object.fromEntries(downstream.map(name => [name, ctx.state.steps[name]]))
    await requestedRedo(ctx, redo)
    assert(!ctx.state.steps[redo])
    assert.deepEqual(snapshot(path.join(ctx.paperDir, 'products')), products)
    assert.deepEqual(Object.fromEntries(downstream.map(name => [name, ctx.state.steps[name]])), printSteps)
  })
}

for (const interrupted of ['source-references', 'pagination-plan', 'freeze', 'pdf-qa']) {
  test(`finish resumes after interruption in ${interrupted}`, async t => {
    const { ctx, calls, options } = fixture(t, 'old-version')
    const before = snapshot(path.join(ctx.paperDir, 'materialization'))
    const original = options.referenceStages[interrupted]
    options.referenceStages[interrupted] = async () => { throw new Error('synthetic interrupted stage') }
    await assert.rejects(() => finish(ctx, [], options), /synthetic interrupted stage/)
    assert(!ctx.state.steps[interrupted].finishedAt)
    for (const name of downstream.slice(downstream.indexOf(interrupted) + 1)) assert(!ctx.state.steps[name], name)
    await assert.rejects(() => submit(ctx, []), { code: interrupted === 'source-references'
      ? 'SOURCE_REFERENCES_FINISH_REQUIRED' : 'SOURCE_REFERENCES_QA_REQUIRED' })
    options.referenceStages[interrupted] = original
    // Resume from disk as a fresh process would.
    ctx.state = JSON.parse(readFileSync(ctx.statePath, 'utf8'))
    await finish(ctx, [], options)
    assert.deepEqual(calls, downstream)
    assertReferenceProductsReady(ctx)
    assert.deepEqual(snapshot(path.join(ctx.paperDir, 'materialization')), before)
  })
}

for (const marker of ['push', 'local-preview', 'screen', 'local-screen']) {
  for (const finished of [false, true]) test(`${marker} ${finished ? 'completed' : 'started-only'} evidence blocks stale invalidation before any writes`, async t => {
    const { dir, ctx, options } = fixture(t, 'old-version')
    ctx.state.steps[marker] = finished ? completed({ revisionId: 'rev-candidate' }) : { startedAt: oldTime }
    json(ctx.statePath, ctx.state)
    const before = snapshot(dir), state = structuredClone(ctx.state)
    const stateBytes = readFileSync(ctx.statePath)
    await assert.rejects(() => finish(ctx, ['--economy-page-limit', '9'], options),
      { code: 'SOURCE_REFERENCES_RECONCILIATION_REQUIRED' })
    assert.deepEqual(snapshot(dir), before)
    assert.deepEqual(ctx.state, state)
    assert.deepEqual(readFileSync(ctx.statePath), stateBytes)
  })
}

for (const name of ['source-references', 'pagination-run', 'pdf-qa']) {
  for (const current of [true, false]) for (const marker of ['push', 'local-preview', 'screen', 'local-screen']) {
    for (const finished of [false, true]) test(`explicit redo from ${name} (${current ? 'current' : 'old'} references) retains ${marker} ${finished ? 'completed' : 'started-only'} evidence`, async t => {
      const { dir, ctx } = fixture(t, current ? version : 'old-version')
      ctx.state.steps[marker] = finished ? completed({ revisionId: 'rev-candidate' }) : { startedAt: oldTime }
      json(ctx.statePath, ctx.state)
      const before = snapshot(dir), state = structuredClone(ctx.state)
      const stateBytes = readFileSync(ctx.statePath)
      await assert.rejects(() => requestedRedo(ctx, name),
        { code: 'SOURCE_REFERENCES_RECONCILIATION_REQUIRED' })
      assert.deepEqual(snapshot(dir), before)
      assert.deepEqual(ctx.state, state)
      assert.deepEqual(readFileSync(ctx.statePath), stateBytes)
    })
  }
}

for (const redo of ['source-references', 'freeze']) test(`feedback fix from ${redo} retains staged lectures and archives submission evidence`, async t => {
  const { ctx, calls, options } = fixture(t)
  ctx.state.steps.push = completed({ revisionId: 'rev-returned' })
  ctx.state.steps.screen = completed({ url: 'old-screen' })
  Object.assign(ctx.state.data, { candidateRevisionId: 'rev-returned', revisionId: 'rev-returned', localReport: 'old', status: 'reported' })
  json(path.join(ctx.work, 'handoff/evidence.json'), { revisionId: 'rev-returned' })
  json(ctx.statePath, ctx.state)
  const before = readFileSync(ctx.statePath)
  const analysis = path.join(ctx.paperDir, 'analysis-reading-a.json')
  json(analysis, { retained: 'new staged lecture' })
  const status = { ...JSON.parse(fakeStatus(ctx, [{ id: 'rev-returned', state: 'changes_requested' }])),
    issues: [{ id: 'issue-1', paperId: ctx.paperId, state: 'open' }] }
  if (redo === 'freeze') {
    status.latest.state = 'approved'
    status.issues[0].revisionId = status.latest.id
    status.currentPublishedReview = { revisionId: 'rev-previous', bundleDigest: status.latest.bundleDigest }
    const run = () => finish(ctx, ['--feedback-fix', 'issue-1', '--redo-from', redo],
      { ...options, readStatus: async () => JSON.stringify(status) })
    await assert.rejects(run, /feedback-fix/)
    status.currentPublishedReview.revisionId = status.latest.id
  }
  await finish(ctx, ['--feedback-fix', 'issue-1', '--redo-from', redo],
    { ...options, readStatus: async () => JSON.stringify(status) })
  assert.deepEqual(calls, downstream.slice(downstream.indexOf(redo)))
  assert.equal(JSON.parse(readFileSync(analysis)).retained, 'new staged lecture')
  assert.equal(ctx.state.data.feedbackFix.baseRevisionId, 'rev-returned')
  assert.deepEqual(ctx.state.data.feedbackFix.issues, ['issue-1'])
  for (const name of ['candidateRevisionId', 'revisionId', 'localReport', 'status']) assert(!ctx.state.data[name], name)
  assert(!ctx.state.steps.push && !ctx.state.steps.screen)
  const archived = snapshot(path.join(ctx.work, 'superseded'))
  assert(Object.entries(archived).some(([file, bytes]) => file.endsWith('state.json') && bytes === before.toString('hex')))
  for (const suffix of ['evidence.json', 'products/answerOnly.pdf', 'screen-tile-00.png']) {
    assert(Object.keys(archived).some(file => file.endsWith(suffix)), suffix)
  }
})

test('feedback fix restores an exact hydrated Candidate without fast state and fails closed on mismatches', async t => {
  fakeReviewOrigin(t)
  for (const invalid of [null, 'bundle', 'revision', 'paper', 'origin', 'schema', 'kind', 'state', 'issue', 'unknown', 'local-base', 'missing-digest']) {
    const { dir, ctx, calls, options } = fixture(t)
    ctx.state = { paperId: ctx.paperId, steps: {}, background: {}, data: {} }
    rmSync(ctx.statePath)
    const restore = { schemaVersion: 'review-restore-v1', paperId: ctx.paperId, origin: 'http://127.0.0.1:18890',
      revisionId: 'rev-returned', bundleDigest: `sha256:${'1'.repeat(64)}` }
    const status = { ...JSON.parse(fakeStatus(ctx, [{ id: 'rev-returned', state: 'changes_requested',
      bundleDigest: restore.bundleDigest }])), issues: [{ id: 'issue-1', paperId: ctx.paperId, state: 'open' }] }
    if (invalid === 'bundle') restore.bundleDigest = `sha256:${'2'.repeat(64)}`
    if (invalid === 'revision') restore.revisionId = 'rev-stale'
    if (invalid === 'paper') restore.paperId = 'paper-other'
    if (invalid === 'origin') restore.origin = 'https://other.example'
    if (invalid === 'schema') restore.schemaVersion = 'unknown'
    if (invalid === 'kind') status.latest.reviewKind = 'ocr'
    if (invalid === 'state') status.latest.state = 'awaiting_review'
    if (invalid === 'issue') status.issues[0].paperId = 'paper-other'
    if (invalid === 'unknown') ctx.state.steps.push = { startedAt: oldTime }
    if (invalid === 'local-base') ctx.state.data.candidateRevisionId = 'rev-other'
    if (invalid === 'missing-digest') delete restore.bundleDigest
    const restorePath = path.join(ctx.paperDir, 'signals/review-restore.json')
    json(restorePath, restore)
    const before = snapshot(dir), state = structuredClone(ctx.state)
    const run = () => finish(ctx, ['--feedback-fix', 'issue-1', '--redo-from', 'source-references'],
      { ...options, readStatus: async () => JSON.stringify(status) })
    if (invalid) {
      await assert.rejects(run, /feedback-fix|RECONCILIATION_REQUIRED/)
      assert.deepEqual(snapshot(dir), before)
      assert.deepEqual(ctx.state, state)
    } else {
      // No fast state also means no authored-summary cache; stop at the first rebuild input.
      await assert.rejects(run, { code: 'ENOENT', path: path.join(ctx.fast, 'summaries-request.json') })
      assert.deepEqual(calls, [])
      assert.equal(ctx.state.data.feedbackFix.baseRevisionId, restore.revisionId)
      assert.equal(ctx.state.data.feedbackFix.bundleDigest, restore.bundleDigest)
      assert.deepEqual(JSON.parse(readFileSync(restorePath)), restore)
      await requestedRedo(ctx, 'source-references')
      json(restorePath, { ...restore, bundleDigest: `sha256:${'3'.repeat(64)}` })
      await assert.rejects(() => requestedRedo(ctx, 'source-references'),
        { code: 'SOURCE_REFERENCES_RECONCILIATION_REQUIRED' })
    }
  }
})

test('feedback fix rejects wrong state, revision, issue or UNKNOWN push without local changes', async t => {
  for (const invalid of ['state', 'revision', 'issue', 'unknown', 'missing-redo']) {
    const { dir, ctx, options } = fixture(t)
    ctx.state.steps.push = invalid === 'unknown' ? { startedAt: oldTime } : completed({ revisionId: 'rev-returned' })
    json(ctx.statePath, ctx.state)
    const before = snapshot(dir), state = structuredClone(ctx.state)
    const status = { ...JSON.parse(fakeStatus(ctx, [{ id: invalid === 'revision' ? 'rev-other' : 'rev-returned',
      state: invalid === 'state' ? 'awaiting_review' : 'changes_requested' }])),
      issues: [{ id: 'issue-1', paperId: ctx.paperId, state: invalid === 'issue' ? 'closed' : 'open' }] }
    await assert.rejects(() => finish(ctx, ['--feedback-fix', 'issue-1',
      ...(invalid === 'missing-redo' ? [] : ['--redo-from', 'source-references'])],
    { ...options, readStatus: async () => JSON.stringify(status) }), /feedback-fix|RECONCILIATION_REQUIRED/)
    assert.deepEqual(snapshot(dir), before)
    assert.deepEqual(ctx.state, state)
  }
})

test('feedback fix submit requires the exact --resolves issue set before any writes', async t => {
  const { dir, ctx } = fixture(t)
  ctx.state.data.feedbackFix = { baseRevisionId: 'rev-returned', issues: ['issue-1', 'issue-2'], at: oldTime }
  const before = snapshot(dir)
  for (const args of [[], ['--resolves', 'issue-1'], ['--resolves', 'issue-1,issue-2,issue-other']]) {
    await assert.rejects(() => submit(ctx, args), /--resolves/)
    assert.deepEqual(snapshot(dir), before)
    assert(ctx.state.data.feedbackFix)
  }
})

test('rebind rejected issue requires exact rejection evidence and live base issue, retaining products and history', async t => {
  fakeReviewOrigin(t)
  for (const invalid of ['receipt', 'code', 'http', 'tampered', 'transaction', 'paper', 'base', 'state', 'issue-revision', 'issue-paper', 'closed', 'pending', 'empty', 'none']) {
    const { dir, ctx } = fixture(t)
    ctx.state.data.feedbackFix = { baseRevisionId: 'rev-returned', issues: ['issue-old'], at: oldTime }
    const message = invalid === 'code' ? '409 OTHER_ERROR rejected'
      : invalid === 'http' ? '500 IMPORT_REVIEW_ISSUE_RESOLUTION_INVALID rejected'
        : '409 IMPORT_REVIEW_ISSUE_RESOLUTION_INVALID rejected'
    const file = failedPush(ctx, undefined, message)
    const status = JSON.parse(fakeStatus(ctx, [
      { id: 'rev-returned', state: 'changes_requested', finalizedAt: oldTime },
      { id: 'rev-uploading', state: 'uploading', bundleDigest: `sha256:${'1'.repeat(64)}` },
    ]))
    status.latestRevisionId = 'rev-returned'
    status.latest = status.revisions[0]
    status.issues = [{ id: 'issue-new', paperId: ctx.paperId, revisionId: 'rev-returned', state: 'open' }]
    if (invalid !== 'receipt') await reconcilePush(ctx, file, { readStatus: async () => JSON.stringify(status) })
    if (invalid === 'tampered') appendFileSync(file, 'changed')
    if (invalid === 'transaction') delete ctx.state.data.feedbackFix
    if (invalid === 'paper') status.paperId = 'paper-other'
    if (invalid === 'base') { status.latestRevisionId = 'rev-other'; status.latest.id = 'rev-other' }
    if (invalid === 'state') status.latest.state = 'awaiting_review'
    if (invalid === 'issue-revision') status.issues[0].revisionId = 'rev-other'
    if (invalid === 'issue-paper') status.issues[0].paperId = 'paper-other'
    if (invalid === 'closed') status.issues[0].state = 'closed'
    if (invalid === 'pending') status.issues[0].state = 'fixed_pending_review'
    json(ctx.statePath, ctx.state)
    const before = snapshot(dir), state = structuredClone(ctx.state)
    const action = () => rebindRejectedIssue(ctx, invalid === 'empty' ? '' : 'issue-new',
      { readStatus: async () => JSON.stringify(status), getBundleDigest: () => `sha256:${'2'.repeat(64)}` })
    if (invalid !== 'none') {
      await assert.rejects(action)
      assert.deepEqual(snapshot(dir), before)
      assert.deepEqual(ctx.state, state)
      continue
    }
    await action()
    assert.deepEqual(ctx.state.data.feedbackFix.issues, ['issue-new'])
    assert.equal(ctx.state.data.feedbackFix.baseRevisionId, 'rev-returned')
    assert.deepEqual(ctx.state.steps, state.steps)
    const archived = snapshot(path.join(ctx.work, 'superseded'))
    assert(Object.entries(archived).some(([name, bytes]) => name.includes('rebind-rejected-issue-')
      && name.endsWith('state.json') && bytes === before['work/fast/state.json']))
    const after = snapshot(dir)
    for (const [name, bytes] of Object.entries(before).filter(([name]) => name !== 'work/fast/state.json')) {
      assert.equal(after[name], bytes, name)
    }
  }
})

test('rebind rejects unchanged bundle even with different resolves and accepts a new producer build', async t => {
  fakeReviewOrigin(t)
  const { dir, ctx } = fixture(t)
  ctx.state.data.feedbackFix = { baseRevisionId: 'rev-returned', issues: ['issue-old'], at: oldTime }
  const file = failedPush(ctx, undefined, '409 IMPORT_REVIEW_ISSUE_RESOLUTION_INVALID rejected')
  const manifest = { schemaVersion: 'web-import-review-bundle-v3', paperId: ctx.paperId,
    paperName: 'Synthetic', sourceDigest: 'source', candidateDigest: 'candidate',
    visibleStructureDigest: 'structure', producerBuildId: 'old-head', files: [], resolvesIssueIds: ['issue-old'] }
  const bundleDigest = reviewBundleDigest(manifest)
  const status = JSON.parse(fakeStatus(ctx, [
    { id: 'rev-returned', state: 'changes_requested', finalizedAt: oldTime },
    { id: 'rev-uploading', state: 'uploading', bundleDigest },
  ]))
  status.latest = status.revisions[0]
  status.latestRevisionId = status.latest.id
  status.issues = [{ id: 'issue-new', paperId: ctx.paperId, revisionId: 'rev-returned', state: 'open' }]
  await reconcilePush(ctx, file, { readStatus: async () => JSON.stringify(status) })
  const before = snapshot(dir), state = structuredClone(ctx.state)
  const options = { readStatus: async () => JSON.stringify(status),
    getBundleDigest: () => reviewBundleDigest({ ...manifest, resolvesIssueIds: ['issue-new'] }) }
  assert.equal(options.getBundleDigest(), bundleDigest)
  await assert.rejects(() => rebindRejectedIssue(ctx, 'issue-new', options), /同一 bundle.*旧 uploading revision.*finish .*--redo-from freeze.*rebind/)
  assert.deepEqual(snapshot(dir), before)
  assert.deepEqual(ctx.state, state)
  options.getBundleDigest = () => reviewBundleDigest({ ...manifest, producerBuildId: 'new-head', resolvesIssueIds: ['issue-new'] })
  assert.notEqual(options.getBundleDigest(), bundleDigest)
  await rebindRejectedIssue(ctx, 'issue-new', options)
  assert.deepEqual(ctx.state.data.feedbackFix.issues, ['issue-new'])
})

test('active pagination retains all state and artifacts until the job exits', async t => {
  const { dir, ctx, options } = fixture(t, 'old-version')
  ctx.state.background['pagination-economy8'] = { pid: process.pid }
  json(ctx.statePath, ctx.state)
  const before = snapshot(dir)
  await assert.rejects(() => finish(ctx, [], options), /分页仍在运行/)
  assert.deepEqual(snapshot(dir), before)
})

for (const file of ['signals/review-restore.json', 'canonical-evidence/web-review-approval-v1.json', 'signals/qa-accepted.json',
  'signals/locally-published.json', 'signals/source-intake-initialization.json', '../work/handoff/evidence.json']) {
  test(`retained ${file} blocks stale invalidation without a push marker`, async t => {
    const { dir, ctx, options } = fixture(t, 'old-version')
    json(path.join(ctx.paperDir, file), { baseRevisionId: 'rev-candidate' })
    const before = snapshot(dir)
    await assert.rejects(() => finish(ctx, [], options), { code: 'SOURCE_REFERENCES_RECONCILIATION_REQUIRED' })
    assert.deepEqual(snapshot(dir), before)
  })
}

for (const field of ['candidateRevisionId', 'revisionId', 'baseRevisionId', 'localReport', 'status']) {
  test(`local Candidate evidence in data.${field} never writes or invalidates state`, async t => {
    const { dir, ctx, options } = fixture(t, 'old-version')
    ctx.state.data[field] = field === 'status' ? 'local_ready' : 'retained-candidate'
    const before = snapshot(dir), state = structuredClone(ctx.state)
    await assert.rejects(() => finish(ctx, [], options), { code: 'SOURCE_REFERENCES_RECONCILIATION_REQUIRED' })
    assert.deepEqual(snapshot(dir), before)
    assert.deepEqual(ctx.state, state)
  })
}

for (const stale of [true, false]) test(`direct submit rejects ${stale ? 'old' : 'missing'} references despite old QA`, async t => {
  const { dir, ctx } = fixture(t, 'old-version')
  if (!stale) delete ctx.state.steps['source-references'].result.producerVersion
  const before = snapshot(dir)
  for (const args of [[], ['--local-preview']]) {
    await assert.rejects(() => submit(ctx, args), error => {
      assert.equal(error.code, 'SOURCE_REFERENCES_FINISH_REQUIRED')
      assert.match(error.message, /finish/)
      return true
    })
  }
  assert.deepEqual(snapshot(dir), before)
})

test('submit and local preview reject current answer failures despite completed PDF QA', async t => {
  const { dir, ctx } = fixture(t)
  assert(ctx.state.steps['pdf-qa'].finishedAt)
  for (const key of ['conflicts', 'missing', 'mismatches', 'omitted']) {
    json(path.join(ctx.work, 'handoff/qa/answer-key-comparison.json'), { [key]: [21] })
    const before = snapshot(dir)
    for (const args of [[], ['--local-preview']]) {
      await assert.rejects(() => submit(ctx, args), /答案核对未通过.*answer-key-comparison\.json/u)
    }
    assert.deepEqual(snapshot(dir), before)
  }
})

test('submit and local preview require the current successful listening installation despite completed PDF QA', async t => {
  const { dir, ctx, options } = fixture(t)
  const { reviewRoot, projection } = await listeningReviewFixture(dir, ctx.paperId)
  const referenceFile = 'source-references-v1.json'
  writeFileSync(path.join(reviewRoot, referenceFile), readFileSync(path.join(ctx.paperDir, referenceFile)))
  ctx.paperDir = reviewRoot
  ctx.state.steps['listening-review'] = completed({})
  const staleQa = ctx.state.steps['pdf-qa']
  const staged = path.join(reviewRoot, 'analysis-listening.json')
  const sourcePath = path.join(reviewRoot, projection.manifest.materializationPath)
  const source = JSON.parse(readFileSync(sourcePath))
  const question = source.listening.questions[0]
  const optionB = question.options.find(({ label }) => label === 'B')
  const questionId = `question:listening:${question.canonicalNumber}`
  const analysis = JSON.parse(readFileSync(staged))
  optionB.text = 'By boat.'
  json(sourcePath, source)
  analysis.questions[questionId].optionTranslationsZh.B = '乘船'
  json(staged, analysis)
  const assertBlocked = async () => {
    assert.equal(ctx.state.steps['pdf-qa'], staleQa)
    for (const args of [[], ['--local-preview']]) {
      await assert.rejects(() => submit(ctx, args), /听力讲解缺失或与本次 finish 安装的文件不符/u)
    }
  }
  optionB.text = 'By train.'
  json(sourcePath, source)
  await assert.rejects(() => finish(ctx, [], options), /已有听力讲解缺少当前输入绑定/u)
  assert.equal(JSON.parse(readFileSync(staged)).questions[questionId].optionTranslationsZh.B, '乘船')
  await assertBlocked()
  analysis.questions[questionId].optionTranslationsZh.B = '乘火车'
  const { authored, request } = writeListeningDraftFixture(ctx, analysis)
  await finish(ctx, [], options)
  const draft = readFileSync(authored)
  rmSync(authored)
  await finish(ctx, [], options)
  const valid = readFileSync(staged)
  assert.equal(JSON.parse(valid).questions[questionId].optionTranslationsZh.B, '乘火车')
  const receipt = ctx.state.steps['listening-sentences']
  assert.equal(receipt.result.analysisSha256, sha256(valid))
  // BUB-680: finish opened the review, and neither upload passes before the explanation was read.
  await assert.rejects(() => submit(ctx, []), /讲解稿 .* 不见了/u)
  writeFileSync(authored, draft)
  await finish(ctx, [], options)
  for (const args of [[], ['--local-preview']]) await assert.rejects(() => submit(ctx, args), /听力讲解还没复核完/u)
  for (const reviewer of [1, 2]) {
    json(path.join(ctx.fast, `listening-lecture-review/round-1-reviewer-${reviewer}.json`), { groups: ['listening-unit'], findings: [] })
  }
  await assert.rejects(() => submit(ctx, []), { code: 'IMPORT_SUBMIT_LISTENING_NOT_USABLE' })
  appendFileSync(staged, ' ')
  await assertBlocked()
  rmSync(staged)
  await assertBlocked()
  writeFileSync(staged, valid)
  json(authored, { requestDigest: request.requestDigest, analysis: {} })
  await assert.rejects(() => finish(ctx, [], options), /Listening analysis schema invalid/u)
  assert.equal(ctx.state.steps['listening-sentences'].finishedAt, undefined)
  assert.deepEqual(readFileSync(staged), valid)
  await assertBlocked()
})

function freezeCompanionFixture(reviewRoot) {
  const before = freezeReviewFixture(reviewRoot)
  const analysisPath = 'products/analysis.pdf'
  const oldAnalysis = productPdfBytes(1, 'Old analysis')
  writeFileSync(path.join(reviewRoot, analysisPath), oldAnalysis)
  const original = before.frozenProducts
  json(path.join(reviewRoot, PRODUCT_MANIFEST), {
    ...original.manifest, analysisDigest: before.analysisDigest,
    files: [...original.manifest.files, {
      path: analysisPath, mediaType: 'application/pdf', pageCount: 1,
      sha256: sha256(oldAnalysis), byteLength: oldAnalysis.length,
    }],
  })
  return { before, original, analysisPath, oldAnalysis }
}

test('finish refreshes only the stale analysis PDF and reruns PDF QA after a listening rewrite', async t => {
  const { dir, ctx } = fixture(t)
  const { reviewRoot } = await listeningReviewFixture(dir, ctx.paperId)
  ctx.paperDir = reviewRoot
  ctx.state.steps['listening-review'] = completed({})
  const { before, original, analysisPath, oldAnalysis } = freezeCompanionFixture(reviewRoot)
  ctx.state.steps['source-references'].result.producerVersion = before.sourceReferences.producerVersion
  const draft = JSON.parse(readFileSync(path.join(reviewRoot, 'analysis-listening.json')))
  Object.values(draft.questions)[0].reasonZh = '更新后的听力讲解。'
  writeListeningDraftFixture(ctx, draft)
  let qaRuns = 0
  const options = { referenceStages: { 'pdf-qa': () => { qaRuns++; return { dir: 'new-qa' } } } }
  await finish(ctx, [], options)
  const after = buildLocalReviewProjection(reviewRoot)
  assert.equal(qaRuns, 1)
  assert.notEqual(after.analysisDigest, before.analysisDigest)
  assert.equal(after.frozenProducts.manifest.analysisDigest, after.analysisDigest)
  assert.notDeepEqual(after.frozenProducts.bytes[analysisPath], oldAnalysis)
  assert.equal(original.manifest.files.length, 4)
  for (const { path: file } of original.manifest.files) {
    assert.deepEqual(after.frozenProducts.bytes[file], original.bytes[file])
  }
  await finish(ctx, [], options)
  assert.equal(qaRuns, 1)
})

for (const name of downstream.slice(1)) {
  for (const unfinished of [true, false]) test(`submit rejects ${unfinished ? 'unfinished' : 'older'} ${name}`, async t => {
    const { dir, ctx } = fixture(t)
    if (unfinished) delete ctx.state.steps[name].finishedAt
    else ctx.state.steps[name].startedAt = ctx.state.steps[name].finishedAt = '2025-01-01T00:00:00Z'
    const before = snapshot(dir)
    await assert.rejects(() => submit(ctx, []), { code: 'SOURCE_REFERENCES_QA_REQUIRED' })
    assert.deepEqual(snapshot(dir), before)
  })
}

test('known HTTP failure and only uploading Candidate permit rebuild while preserving push evidence', async t => {
  fakeReviewOrigin(t)
  const { ctx, options, calls } = fixture(t, 'old-version')
  const file = failedPush(ctx), original = readFileSync(file), push = structuredClone(ctx.state.steps.push)
  const status = fakeStatus(ctx, [{ id: 'rev-uploading', state: 'uploading', finalizedAt: null }])
  const result = await reconcilePush(ctx, file, { readStatus: async () => status })
  assert.equal(result.failure.httpStatus, 500)
  assert.equal(result.observation.candidates[0].id, 'rev-uploading')
  const statusReceipt = JSON.parse(readFileSync(path.join(ctx.fast, 'push-reconciliation', result.statusReceipt)))
  assert.equal(statusReceipt.response, status)
  await finish(ctx, [], options)
  assert.deepEqual(calls, downstream)
  assert.deepEqual(ctx.state.steps.push, push)
  assert.deepEqual(readFileSync(file), original)
  await requestedRedo(ctx, 'source-references')
  assert.deepEqual(ctx.state.steps.push, push)
})

// Owner 2026-12-24: a figure only cut again from the page is not finished.
test('unfinished figures hold a first submission, also after a push known to have failed', async t => {
  fakeReviewOrigin(t)
  const { ctx } = fixture(t, 'old-version')
  mkdirSync(path.join(ctx.paperDir, 'materialization'), { recursive: true })
  writeFileSync(path.join(ctx.paperDir, 'materialization/nck1-source-materialization-v1.json'), JSON.stringify({ media: [{ mediaId: 'm', usage: 'content', kind: 'figure', sha256: 's' }] }))
  assert.throws(() => assertFiguresFinished(ctx), /题图没处理完，不能送审/u)
  const file = failedPush(ctx)
  // Unknown: the push step itself asks for the reconciliation.
  assertFiguresFinished(ctx)
  await reconcilePush(ctx, file, { readStatus: async () => fakeStatus(ctx) })
  assert.throws(() => assertFiguresFinished(ctx), /题图没处理完，不能送审/u)
  ctx.state.steps.push = { startedAt: '2026-01-01T00:00:00Z', finishedAt: '2026-01-01T00:00:00Z', result: { revisionId: 'rev-1' } }
  assertFiguresFinished(ctx)
})

for (const failure of ['fetch failed: ECONNRESET', 'SOURCE_REFERENCES_PRODUCER_VERSION_INVALID', '500 without code']) {
  test(`UNKNOWN failure is rejected: ${failure}`, async t => {
    fakeReviewOrigin(t)
    const { ctx } = fixture(t, 'old-version')
    const file = failedPush(ctx, undefined, failure)
    let called = false
    await assert.rejects(() => reconcilePush(ctx, file, { readStatus: async () => { called = true; return fakeStatus(ctx) } }), /UNKNOWN/)
    assert.equal(called, false)
    await assert.rejects(() => requestedRedo(ctx, 'source-references'), { code: 'SOURCE_REFERENCES_RECONCILIATION_REQUIRED' })
  })
}

test('failed status and wrong paper status remain blocked', async t => {
  fakeReviewOrigin(t)
  const { ctx } = fixture(t, 'old-version'), file = failedPush(ctx)
  await assert.rejects(() => reconcilePush(ctx, file, { readStatus: async () => { throw new Error('status failed') } }), /status failed/)
  await assert.rejects(() => reconcilePush(ctx, file, { readStatus: async () => JSON.stringify({ paperId: 'paper-other', latest: null, latestRevisionId: null, revisions: [] }) }), /UNKNOWN/)
  await assert.rejects(() => requestedRedo(ctx, 'source-references'), { code: 'SOURCE_REFERENCES_RECONCILIATION_REQUIRED' })
})

for (const finalizedAt of [oldTime, '2026-01-01T00:01:00Z']) test(`Candidate finalized at ${finalizedAt} prevents reconciliation`, async t => {
  fakeReviewOrigin(t)
  const { ctx } = fixture(t, 'old-version'), file = failedPush(ctx)
  const status = fakeStatus(ctx, [{ id: 'rev-finalized', state: 'awaiting_review', finalizedAt }])
  await assert.rejects(() => reconcilePush(ctx, file, { readStatus: async () => status }), /RECONCILIATION_REQUIRED/)
  await assert.rejects(() => requestedRedo(ctx, 'source-references'), { code: 'SOURCE_REFERENCES_RECONCILIATION_REQUIRED' })
})

test('409 failure with a historical finalized Candidate and an uploading Candidate permits reconciliation', async t => {
  fakeReviewOrigin(t)
  const { ctx } = fixture(t, 'old-version'), file = failedPush(ctx, undefined, '409 REVIEW_CONFLICT rejected')
  const status = fakeStatus(ctx, [
    { id: 'rev-previous', state: 'changes_requested', finalizedAt: '2025-12-31T23:59:00Z' },
    { id: 'rev-uploading', state: 'uploading', finalizedAt: null },
  ])
  const result = await reconcilePush(ctx, file, { readStatus: async () => status })
  assert.equal(result.failure.httpStatus, 409)
  assert.deepEqual(result.observation.candidates, [{ id: 'rev-uploading', state: 'uploading', finalizedAt: null }])
  assert.deepEqual(JSON.parse(readFileSync(result.receipt)).observation, result.observation)
  await requestedRedo(ctx, 'source-references')
})

test('a prior HTTP 500 cannot reconcile a later network-failed attempt', async t => {
  fakeReviewOrigin(t)
  const { ctx } = fixture(t, 'old-version')
  const previous = failedPush(ctx)
  await reconcilePush(ctx, previous, { readStatus: async () => fakeStatus(ctx) })
  const next = failedPush(ctx, '22222222-2222-4222-8222-222222222222', 'fetch failed: ECONNRESET')
  await assert.rejects(() => reconcilePush(ctx, previous, { readStatus: async () => fakeStatus(ctx) }), /UNKNOWN/)
  await assert.rejects(() => reconcilePush(ctx, next, { readStatus: async () => fakeStatus(ctx) }), /UNKNOWN/)
  await assert.rejects(() => requestedRedo(ctx, 'source-references'), { code: 'SOURCE_REFERENCES_RECONCILIATION_REQUIRED' })
})

test('new attempt history invalidates old evidence even if old state remains in memory', async t => {
  fakeReviewOrigin(t)
  const { ctx } = fixture(t, 'old-version'), file = failedPush(ctx)
  await reconcilePush(ctx, file, { readStatus: async () => fakeStatus(ctx) })
  appendFileSync(path.join(ctx.fast, 'push-attempts.jsonl'), `${JSON.stringify({ paperId: ctx.paperId, startedAt: oldTime, attemptId: '22222222-2222-4222-8222-222222222222' })}\n`)
  await assert.rejects(() => reconcilePush(ctx, file, { readStatus: async () => fakeStatus(ctx) }), /UNKNOWN/)
  await assert.rejects(() => requestedRedo(ctx, 'source-references'), { code: 'SOURCE_REFERENCES_RECONCILIATION_REQUIRED' })
})

test('legacy push without attempt identity cannot be reconciled', async t => {
  fakeReviewOrigin(t)
  const { ctx } = fixture(t, 'old-version'), file = failedPush(ctx)
  delete ctx.state.steps.push.attemptId
  json(ctx.statePath, ctx.state)
  await assert.rejects(() => reconcilePush(ctx, file, { readStatus: async () => fakeStatus(ctx) }), /UNKNOWN/)
})

test('zero Candidate permits an old legacy push and retains its evidence', async t => {
  fakeReviewOrigin(t)
  const { ctx, options } = fixture(t, 'old-version'), file = legacyPush(ctx)
  const original = readFileSync(file)
  const ocr = { id: 'ocr-1', paperId: ctx.paperId, reviewKind: 'ocr', state: 'approved' }
  const raw = JSON.stringify({ paperId: ctx.paperId, latestRevisionId: ocr.id, latest: ocr, revisions: [ocr] })
  const receipt = await reconcilePush(ctx, file, { readStatus: async () => raw })
  assert.equal(receipt.method, 'zero-candidate')
  assert.equal(receipt.failurePath, file)
  assert.equal(JSON.parse(readFileSync(path.join(ctx.fast, 'push-reconciliation', receipt.statusReceipt))).response, raw)
  await finish(ctx, [], options)
  assert.deepEqual(readFileSync(file), original)
  // An appended attempt consumes the old receipt even before state is saved.
  appendFileSync(path.join(ctx.fast, 'push-attempts.jsonl'), `${JSON.stringify({ paperId: ctx.paperId, startedAt: new Date().toISOString(), attemptId: '22222222-2222-4222-8222-222222222222' })}\n`)
  await assert.rejects(() => requestedRedo(ctx, 'push'), { code: 'SOURCE_REFERENCES_RECONCILIATION_REQUIRED' })
})

test('zero Candidate also reconciles an old identified attempt without HTTP evidence', async t => {
  fakeReviewOrigin(t)
  const { ctx } = fixture(t, 'old-version')
  const file = failedPush(ctx)
  writeFileSync(file, readFileSync(file, 'utf8').replace('500 SOURCE_REFERENCES_PRODUCER_VERSION_INVALID rejected', 'network failure'))
  const receipt = await reconcilePush(ctx, file, { readStatus: async () => fakeStatus(ctx) })
  assert.equal(receipt.method, 'zero-candidate')
  await requestedRedo(ctx, 'source-references')
})

test('zero Candidate rejects a newer attempt recorded while status is read', async t => {
  fakeReviewOrigin(t)
  const { ctx } = fixture(t, 'old-version'), file = legacyPush(ctx)
  await assert.rejects(() => reconcilePush(ctx, file, { readStatus: async () => {
    appendFileSync(path.join(ctx.fast, 'push-attempts.jsonl'), `${JSON.stringify({ paperId: ctx.paperId, startedAt: new Date().toISOString(), attemptId: '22222222-2222-4222-8222-222222222222' })}\n`)
    return fakeStatus(ctx)
  } }), /UNKNOWN/)
})

for (const state of ['uploading', 'superseded', 'awaiting_review', 'finalized']) {
  test(`zero Candidate refuses ${state}`, async t => {
    fakeReviewOrigin(t)
    const { ctx } = fixture(t, 'old-version'), file = legacyPush(ctx)
    const status = fakeStatus(ctx, [{ id: 'candidate-1', state, finalizedAt: state === 'uploading' ? null : oldTime }])
    await assert.rejects(() => reconcilePush(ctx, file, { readStatus: async () => status }), /UNKNOWN/)
    await assert.rejects(() => requestedRedo(ctx, 'push'), { code: 'SOURCE_REFERENCES_RECONCILIATION_REQUIRED' })
  })
}

test('zero Candidate rejects a recent attempt, failed status and malformed status', async t => {
  fakeReviewOrigin(t)
  const { ctx } = fixture(t, 'old-version')
  let file = legacyPush(ctx, new Date().toISOString())
  await assert.rejects(() => reconcilePush(ctx, file, { readStatus: async () => fakeStatus(ctx) }), /UNKNOWN/)
  file = legacyPush(ctx)
  await assert.rejects(() => reconcilePush(ctx, file, { readStatus: async () => { throw new Error('status failed') } }), /status failed/)
  for (const raw of ['{', '{}', JSON.stringify({ paperId: ctx.paperId, latest: null, latestRevisionId: null, revisions: [{}] })]) {
    await assert.rejects(() => reconcilePush(ctx, file, { readStatus: async () => raw }), /UNKNOWN/)
  }
  await assert.rejects(() => requestedRedo(ctx, 'push'), { code: 'SOURCE_REFERENCES_RECONCILIATION_REQUIRED' })
})

for (const tamper of ['receipt', 'status', 'failure', 'startedAt', 'new-push']) {
  test(`tampered or stale ${tamper} evidence cannot unblock redo`, async t => {
    fakeReviewOrigin(t)
    const { ctx } = fixture(t, 'old-version'), file = failedPush(ctx)
    const result = await reconcilePush(ctx, file, { readStatus: async () => fakeStatus(ctx) })
    if (tamper === 'receipt') writeFileSync(result.receipt, '{}')
    if (tamper === 'status') writeFileSync(path.join(ctx.fast, 'push-reconciliation', result.statusReceipt), '{}')
    if (tamper === 'failure') writeFileSync(file, '500 OTHER_ERROR changed')
    if (tamper === 'startedAt') ctx.state.steps.push.startedAt = '2026-01-02T00:00:00Z'
    if (tamper === 'new-push') ctx.state.steps.push = { startedAt: '2026-01-03T00:00:00Z' }
    await assert.rejects(() => requestedRedo(ctx, 'source-references'), { code: 'SOURCE_REFERENCES_RECONCILIATION_REQUIRED' })
    await assert.rejects(() => requestedRedo(ctx, 'push'), { code: 'SOURCE_REFERENCES_RECONCILIATION_REQUIRED' })
  })
}

// BUB-532: a MEMORY_BUSY refusal (exit 75) admitted nothing, so the rerun must not be refused.
test('soft-publish MEMORY_BUSY restores the step and its revision as they were', () => {
  const unfinishedR1 = { startedAt: '2026-12-18T00:00:00.000Z' }
  const state = { steps: { 'soft-publish': { startedAt: 'now' } }, data: { softPublishRevisionId: 'rev-r2' } }
  restoreSoftPublishAfterMemoryBusy(state, unfinishedR1, 'rev-r1')
  assert.deepEqual(state.steps['soft-publish'], unfinishedR1)
  assert.equal(state.data.softPublishRevisionId, 'rev-r1')
  const fresh = { steps: { 'soft-publish': { startedAt: 'now' } }, data: { softPublishRevisionId: 'rev-r2' } }
  restoreSoftPublishAfterMemoryBusy(fresh, undefined, undefined)
  assert.equal('soft-publish' in fresh.steps, false)
  assert.equal('softPublishRevisionId' in fresh.data, false)
})
