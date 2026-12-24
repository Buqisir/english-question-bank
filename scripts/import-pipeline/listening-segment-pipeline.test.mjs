import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { segmentListening } from './listening-segment.mjs'
import { reencodeListeningAttempt } from './listening-reencode.mjs'
import { loadListeningResult, writeListeningEvidence } from './lib-listening-evidence.mjs'
import { assertImportSubmissionReady } from './lib-import-submit-gate.mjs'
import { validateListeningReview } from '../../server/paper-import/listeningReview.mjs'
import { digestJson } from '../../shared/paper-canonical/stable.mjs'
import childProcess from 'node:child_process'
import { syncBuiltinESMExports } from 'node:module'
import { stageSignalListeningAudio } from './listening-audio.mjs'
import { assertListeningAudioManifest } from '../../server/paper-import/listeningAudioEvidence.mjs'

test('nested Zibo signal candidates stay unsegmented with original evidence retained (BUB-181)', t => {
  const dir = mkdtempSync(path.join(process.env.TMPDIR || '/tmp', 'signal-overlap-'))
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); rmSync(dir, { recursive: true, force: true }) })
  const candidates = [[1, 30], [50, 80], [100, 130], [200, 230], [328.683, 518.907],
    [406.732, 491.246], [600, 650], [700, 750], [800, 850], [900, 950]]
    .map(([startSeconds, endSeconds], i) => ({ candidate: i + 1, startSeconds, endSeconds }))
  const work = path.join(dir, 'materialization/listening-audio/signal-work')
  t.mock.method(childProcess, 'execFileSync', (command, args) => {
    if (command === 'python3' && args[0].endsWith('segment-listening.py')) {
      mkdirSync(work, { recursive: true })
      writeFileSync(path.join(work, 'candidates.json'), JSON.stringify({
        candidates, decodedDurationSeconds: 1000, method: 'fixture', decodeWarnings: [] }))
    }
    if (command === 'ffmpeg') writeFileSync(args.at(-1), 'synthetic playback')
    return JSON.stringify({ streams: [{ codec_type: 'audio', codec_name: 'mp3' }], format: { duration: 1000 } })
  })
  t.mock.method(childProcess, 'spawnSync', () => ({ status: 0, stderr: '' }))
  syncBuiltinESMExports()
  writeFileSync(path.join(dir, 'source.mp3'), 'synthetic original')
  writeFileSync(path.join(dir, 'universal-source-manifest.json'),
    JSON.stringify({ schemaVersion: 'universal-nck1-source-manifest-v1', paperId: 'paper-synthetic' }))
  const result = stageSignalListeningAudio({ paperDir: dir, paperId: 'paper-synthetic', sourcePath: path.join(dir, 'source.mp3') })
  assert.equal(result.state, 'unsegmented')
  const manifest = JSON.parse(readFileSync(path.join(dir, 'universal-source-manifest.json')))
  assert.deepEqual(assertListeningAudioManifest(dir, manifest).segments.candidates, [])
  assert.deepEqual(JSON.parse(readFileSync(path.join(work, 'candidates.json'))).candidates, candidates)
})

const hash = value => `sha256:${createHash('sha256').update(value).digest('hex')}`
const fixture = JSON.parse(readFileSync(new URL('./fixtures/listening-apple-run-v2.json', import.meta.url), 'utf8'))
const group = { segmentId: 'listening-text-1', questionNumbers: [1],
  text: 'M: Could you bring the blue folder to the station before the morning train leaves?\nW: Yes I will meet you there at seven.' }
const pauses = [{ startSeconds: 0, endSeconds: 1.9 }, { startSeconds: 6.9, endSeconds: 10 }]
function workspace(t, primary, measurableAudio = false) {
  const scratch = path.resolve(process.env.TMPDIR || '.scratch')
  mkdirSync(scratch, { recursive: true })
  const dir = mkdtempSync(path.join(scratch, 'listening-v2-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const audio = measurableAudio ? syntheticWave() : Buffer.from('synthetic audio hash binding; no actual decoder needed in frozen-output test')
  mkdirSync(path.join(dir, 'materialization/listening-audio'), { recursive: true })
  writeFileSync(path.join(dir, 'materialization/listening-audio/playback.mp3'), audio)
  const materialization = { paperId: 'paper-synthetic', listening: { state: 'captured', transcript: [group] },
    sourcePresentation: { instructions: [{ slotId: 'listening.short-dialogue', text: '每段录音读一遍。' }] } }
  writeFileSync(path.join(dir, 'source.json'), JSON.stringify(materialization))
  writeFileSync(path.join(dir, 'universal-source-manifest.json'), JSON.stringify({ materializationPath: 'source.json' }))
  const subject = { paperId: 'paper-synthetic', playbackAudioSha256: hash(audio), durationSeconds: 30,
    transcriptDigest: digestJson([group]) }
  const report = { schemaVersion: 'listening-review-v1', subject, reviewedBy: 'import_agent',
    reviewedAt: null, method: 'asr_source_comparison', untrustedContentHandledAsData: true,
    scope: { purpose: 'teacher_navigation', verbatim: 'not_certified', wholeRecordingContent: 'not_certified' },
    evidence: [], groups: [] }
  const request = { transcript: [group], sourceInstructions: materialization.sourcePresentation.instructions, report }
  const appleEvidence = path.join(dir, 'apple.json')
  writeFileSync(appleEvidence, JSON.stringify({ ...primary, audioSha256: hash(audio) }))
  return { dir, subject, options: { paperDir: dir, request, appleEvidence, output: path.join(dir, 'attempts'),
    pauses, whisperPython: 'unused', whisperModel: 'frozen-synthetic' } }
}
function syntheticWave() {
  const rate = 8000, samples = rate * 30, bytes = Buffer.alloc(44 + samples * 2)
  bytes.write('RIFF'); bytes.writeUInt32LE(bytes.length - 8, 4); bytes.write('WAVEfmt ', 8)
  bytes.writeUInt32LE(16, 16); bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(1, 22)
  bytes.writeUInt32LE(rate, 24); bytes.writeUInt32LE(rate * 2, 28)
  bytes.writeUInt16LE(2, 32); bytes.writeUInt16LE(16, 34)
  bytes.write('data', 36); bytes.writeUInt32LE(samples * 2, 40)
  for (let i = rate * 2; i < rate * 6.8; i++) {
    bytes.writeInt16LE(Math.round(4000 * Math.sin(2 * Math.PI * 440 * i / rate)), 44 + i * 2)
  }
  return bytes
}
test('successful frozen Apple evidence produces a sidecar accepted by the v2 server contract', t => {
  const { dir, subject, options } = workspace(t, fixture)
  const result = segmentListening({ ...options, runWhisper: () => assert.fail('usable primary must not run fallback') })
  const review = JSON.parse(readFileSync(result.review, 'utf8'))
  assert.equal(result.usable, 1)
  assert.equal(result.fallbackGroups, 0)
  assert.equal(validateListeningReview(result.attempt, review, subject, [group]).review.groups[0].decision, 'usable')
  writeFileSync(path.join(dir, 'listening-review-v1.json'), JSON.stringify(review))
  assert.equal(assertImportSubmissionReady(dir).status, 'PASS')
})
test('pure re-encoding preserves an Owner override and old bytes without invoking ASR or rules', t => {
  const { dir, options } = workspace(t, fixture)
  const old = segmentListening({ ...options, runWhisper: () => assert.fail('no fallback') })
  const output = mkdtempSync(path.join(path.dirname(dir), 'reencode-test-'))
  t.after(() => rmSync(output, { recursive: true, force: true }))
  // Exercise the ordinary reader for a historical full, unversioned result.
  const resolved = loadListeningResult(path.join(old.attempt, 'rule-result.json'))
  const apple = loadListeningResult(path.join(old.attempt, 'apple-rule.json'))
  writeFileSync(path.join(old.attempt, 'rule-result.json'), JSON.stringify(resolved))
  writeFileSync(path.join(old.attempt, 'apple-rule.json'), JSON.stringify(apple))
  const input = readJson(path.join(old.attempt, 'input.json'))
  replaceRuleNotes(old, { ...resolved, input, normalization: input.normalization })
  const previous = readJson(old.review)
  previous.schemaVersion = 'listening-review-v1'
  writeFileSync(old.review, JSON.stringify(previous))
  const owner = readJson(old.review)
  owner.schemaVersion = 'listening-review-v1'
  owner.method = 'audio_source_comparison'
  const cut = { startSeconds: 1.234567, endSeconds: 7.765432 }
  owner.groups[0].playback = { ...cut }
  Object.assign(owner.groups[0].occurrences[0], cut)
  const ownerReview = path.join(dir, 'owner-original.json')
  writeFileSync(ownerReview, JSON.stringify(owner))
  const files = ['input.json', 'apple-rule.json', 'rule-result.json', 'review.json', 'silence.json']
    .map(name => path.join(old.attempt, name)).concat(ownerReview)
  const before = files.map(file => hash(readFileSync(file)))
  const args = { paperDir: dir, attempt: old.attempt, output, request: options.request, ownerReview }
  const result = reencodeListeningAttempt(args)
  assert.equal(result.inference, 'not_run')
  assert.equal(result.ruleEvaluation, 'not_run')
  assert.equal(result.navigationUnchanged, true)
  assert.deepEqual(readJson(result.review).groups, owner.groups)
  assert.deepEqual(loadListeningResult(path.join(result.attempt, 'rule-result.json')), resolved)
  assert.deepEqual(files.map(file => hash(readFileSync(file))), before)
  assert.equal(readJson(path.join(result.attempt, 'input.json')).reencodedFrom.navigationReviewSha256,
    hash(readFileSync(ownerReview)))
  const ownerOnly = structuredClone(owner)
  const notePath = 'listening-review-evidence/owner-only.json'
  const noteBytes = Buffer.from('{"schemaVersion":"owner-listening-review-notes-v1","checked":true}')
  writeFileSync(path.join(old.attempt, notePath), noteBytes)
  ownerOnly.evidence = [{ path: notePath, sha256: hash(noteBytes), byteLength: noteBytes.length,
    kind: 'review_notes', window: null, settings: null }]
  ownerOnly.groups[0].occurrences[0].evidencePaths = [notePath]
  const ownerOnlyFile = path.join(dir, 'owner-only.json')
  writeFileSync(ownerOnlyFile, JSON.stringify(ownerOnly))
  const retained = reencodeListeningAttempt({ ...args, ownerReview: ownerOnlyFile })
  assert.deepEqual(readJson(retained.review).groups, ownerOnly.groups)
  for (const file of readJson(old.review).evidence.filter(file => file.kind === 'asr_window')) {
    assert.equal(hash(readFileSync(path.join(retained.attempt, file.path))), file.sha256,
      'Original ASR survives a narrowed Owner evidence inventory')
  }
  assert.throws(() => reencodeListeningAttempt({ ...args, output: path.join(old.attempt, 'bad') }), /outside/u)
  const changed = structuredClone(options.request)
  changed.sourceInstructions[0].text = '每段录音读两遍。'
  assert.throws(() => reencodeListeningAttempt({ ...args, request: changed }), /instructions/u)
  const raw = owner.evidence.find(file => file.kind === 'asr_window')
  writeFileSync(path.join(old.attempt, raw.path), '{"changed":true}')
  assert.throws(() => reencodeListeningAttempt(args), /evidence changed/u)
})

function replaceRuleNotes(old, notes) {
  const review = readJson(old.review)
  const descriptor = review.evidence.find(file => file.kind === 'review_notes'
    && readJson(path.join(old.attempt, file.path)).rule)
  const bytes = Buffer.from(JSON.stringify(notes))
  writeFileSync(path.join(old.attempt, descriptor.path), bytes)
  Object.assign(descriptor, { sha256: hash(bytes), byteLength: bytes.length })
  writeFileSync(old.review, JSON.stringify(review))
}

function rewriteLocalEvidence(old, apple, resolved, input) {
  // Remove only these three generated fixture files. Retain the old notes and
  // their descriptor so a self-consistent codec cannot conceal changed results.
  for (const name of ['diagnostics.json.gz', 'apple-rule.json', 'rule-result.json']) {
    rmSync(path.join(old.attempt, name))
  }
  return writeListeningEvidence({ attempt: old.attempt, apple, resolved, input,
    rawEvidence: readJson(old.review).evidence })
}

test('re-encoding binds legacy and v2 rule notes before creating any attempt', async t => {
  const mutations = ['issues', 'engineNotes', 'input', 'notes-input', 'unknown-version',
    'missing-original', 'multiple-original', 'owner-conflict', 'mixed-entry', 'entry-rule', 'descriptor-only',
    'hidden-diagnostic']
  for (const version of ['legacy', 'v2']) {
    for (const mutation of mutations) {
      if (version === 'legacy' && ['entry-rule', 'descriptor-only', 'hidden-diagnostic'].includes(mutation)) continue
      await t.test(`${version}: ${mutation}`, t => {
        const { dir, options } = workspace(t, fixture)
        const old = segmentListening({ ...options, runWhisper: () => assert.fail('no fallback') })
        const input = readJson(path.join(old.attempt, 'input.json'))
        const apple = loadListeningResult(path.join(old.attempt, 'apple-rule.json'))
        const resolved = loadListeningResult(path.join(old.attempt, 'rule-result.json'))
        resolved.groups[0].decision = 'blocked'
        resolved.groups[0].issues = ['CRITICAL_WORD_DIFFERENCE']
        resolved.groups[0].engineNotes = ['frozen blocking diagnosis']
        const notes = rewriteLocalEvidence(old, apple, resolved, input)
        replaceRuleNotes(old, version === 'legacy'
          ? { ...resolved, input, normalization: input.normalization } : notes)
        if (version === 'legacy') {
          writeFileSync(path.join(old.attempt, 'apple-rule.json'), JSON.stringify(apple))
          writeFileSync(path.join(old.attempt, 'rule-result.json'), JSON.stringify(resolved))
        }
        const previous = readJson(old.review)
        previous.schemaVersion = version === 'legacy' ? 'listening-review-v1' : 'listening-review-v2'
        // Human audio navigation may remain usable despite the frozen rule block.
        previous.method = 'audio_source_comparison'
        writeFileSync(old.review, JSON.stringify(previous))
        const owner = structuredClone(previous)
        const cut = { startSeconds: 1.234567, endSeconds: 7.765432 }
        owner.groups[0].playback = { ...cut }
        Object.assign(owner.groups[0].occurrences[0], cut)
        const ownerReview = path.join(dir, 'owner.json')
        writeFileSync(ownerReview, JSON.stringify(owner))
        const output = mkdtempSync(path.join(path.dirname(dir), 'reencode-binding-'))
        t.after(() => rmSync(output, { recursive: true, force: true }))
        const args = { paperDir: dir, attempt: old.attempt, output, request: options.request, ownerReview }
        const baseline = reencodeListeningAttempt(args)
        assert.deepEqual(readJson(baseline.review).groups, owner.groups)
        assert.deepEqual(loadListeningResult(path.join(baseline.attempt, 'rule-result.json')), resolved)
        assert.deepEqual(resolved.groups[0].issues, ['CRITICAL_WORD_DIFFERENCE'])
        const before = readdirSync(output)
        const descriptor = previous.evidence.find(file => file.kind === 'review_notes'
          && readJson(path.join(old.attempt, file.path)).rule)
        const originalNotes = readJson(path.join(old.attempt, descriptor.path))
        if (['issues', 'engineNotes', 'hidden-diagnostic'].includes(mutation)) {
          if (mutation === 'issues') resolved.groups[0].issues = []
          else if (mutation === 'engineNotes') resolved.groups[0].engineNotes = []
          else apple.diagnosticNote = 'changed full result outside summary'
          if (version === 'v2') {
            rewriteLocalEvidence(old, apple, resolved, input)
            // Both local readers still accept the rewritten codec.
            assert.deepEqual(loadListeningResult(path.join(old.attempt, 'rule-result.json')), resolved)
            assert.deepEqual(loadListeningResult(path.join(old.attempt, 'apple-rule.json')), apple)
          } else writeFileSync(path.join(old.attempt, 'rule-result.json'), JSON.stringify(resolved))
        } else if (mutation === 'input') {
          input.adapterSha256 = hash('changed adapter')
          writeFileSync(path.join(old.attempt, 'input.json'), JSON.stringify(input))
        } else if (mutation === 'notes-input') {
          originalNotes.input.adapterSha256 = hash('changed notes adapter')
          replaceRuleNotes(old, originalNotes)
          // Keep the Owner inventory consistent with the original descriptor.
          owner.evidence = readJson(old.review).evidence
          writeFileSync(ownerReview, JSON.stringify(owner))
        } else if (mutation === 'unknown-version') {
          originalNotes.schemaVersion = 'listening-rule-evidence-v999'
          replaceRuleNotes(old, originalNotes)
          owner.evidence = readJson(old.review).evidence
          writeFileSync(ownerReview, JSON.stringify(owner))
        } else if (mutation === 'missing-original') {
          previous.evidence = previous.evidence.filter(file => file.path !== descriptor.path)
          writeFileSync(old.review, JSON.stringify(previous))
        } else if (['multiple-original', 'owner-conflict'].includes(mutation)) {
          if (mutation === 'owner-conflict') originalNotes.groups[0].issues = []
          const bytes = Buffer.from(JSON.stringify(originalNotes))
          const extra = { ...descriptor, path: 'listening-review-evidence/extra-rule.json',
            sha256: hash(bytes), byteLength: bytes.length }
          writeFileSync(path.join(old.attempt, extra.path), bytes)
          if (mutation === 'multiple-original') {
            previous.evidence.push(extra)
            writeFileSync(old.review, JSON.stringify(previous))
          } else {
            owner.evidence.push(extra)
            writeFileSync(ownerReview, JSON.stringify(owner))
          }
        } else if (mutation === 'mixed-entry') {
          if (version === 'v2') {
            writeFileSync(path.join(old.attempt, 'apple-rule.json'), JSON.stringify(apple))
            writeFileSync(path.join(old.attempt, 'rule-result.json'), JSON.stringify(resolved))
          } else rewriteLocalEvidence(old, apple, resolved, input)
        } else if (mutation === 'entry-rule') {
          const entry = readJson(path.join(old.attempt, 'apple-rule.json'))
          entry.rule.version = 'tampered-rule'
          writeFileSync(path.join(old.attempt, 'apple-rule.json'), JSON.stringify(entry))
        } else if (mutation === 'descriptor-only') {
          originalNotes.diagnostic.decodedSha256 = hash('different diagnostic')
          replaceRuleNotes(old, originalNotes)
          owner.evidence = readJson(old.review).evidence
          writeFileSync(ownerReview, JSON.stringify(owner))
        }
        assert.throws(() => reencodeListeningAttempt(args),
          /LISTENING_REENCODE_BINDING_INVALID|Listening rule evidence/u)
        assert.deepEqual(readdirSync(output), before, 'rejection must not create an attempt')
      })
    }
  }
})
test('audio-reviewed final sidecar cuts are loaded literally without applying the producer buffer again', t => {
  const {subject, options} = workspace(t, fixture)
  const result = segmentListening({...options, runWhisper: () => assert.fail('no fallback')})
  const review = readJson(result.review)
  review.method = 'audio_source_comparison'
  const finalCut = {startSeconds: 1.234567, endSeconds: 7.765432}
  review.groups[0].playback = {...finalCut}
  Object.assign(review.groups[0].occurrences[0], finalCut)
  const bytes = JSON.stringify(review)
  writeFileSync(result.review, bytes)
  const loaded = validateListeningReview(result.attempt, readJson(result.review), subject, [group]).review
  assert.deepEqual(loaded.groups[0].playback, finalCut)
  assert.equal(loaded.groups[0].occurrences[0].startSeconds, finalCut.startSeconds)
  assert.equal(loaded.groups[0].occurrences[0].endSeconds, finalCut.endSeconds)
  assert.equal(readFileSync(result.review, 'utf8'), bytes)
})
test('rule-only replay retains historical raw bytes and never opens an ASR runner or model', t => {
  const { subject, options } = workspace(t, {...fixture, error: 'primary unavailable'}, true)
  options.pauses = null
  const first = segmentListening({...options, runWhisper: () => fixture})
  const oldInput = readJson(path.join(first.attempt, 'input.json'))
  oldInput.rule.version = 'listening-segment-rule-v3'
  writeFileSync(path.join(first.attempt, 'input.json'), JSON.stringify(oldInput))
  const oldBytes = readFileSync(first.review)
  const originalEvidence = readJson(first.review).evidence.map(e => ({
    path: e.path, bytes: readFileSync(path.join(first.attempt, e.path)),
  }))
  const replay = {...options, replayAttempt: first.attempt, appleEvidence: 'must-not-be-read',
    whisperPython: '/no-python-may-be-opened', whisperModel: '/no-model-may-be-opened'}
  const result = segmentListening(replay)
  assert.equal(result.usable, 1)
  const input = readJson(path.join(result.attempt, 'input.json'))
  assert.equal(input.rule.version, 'listening-segment-rule-v10')
  assert.equal(input.historicalRuleVersion, 'listening-segment-rule-v3')
  assert.equal(input.inference, 'not_run')
  assert.match(input.ruleCacheKey, /^sha256:/u)
  assert.equal(input.silenceSha256, hash(readFileSync(path.join(result.attempt, 'silence.json'))))
  validateListeningReview(result.attempt, readJson(result.review), subject, [group])
  assert.deepEqual(readFileSync(first.review), oldBytes)
  for (const e of originalEvidence) assert.deepEqual(readFileSync(path.join(first.attempt, e.path)), e.bytes)
  assert.throws(() => segmentListening({...replay, runWhisper: () => assert.fail('no inference')}),
    /LISTENING_REPLAY_CANNOT_RUN_ASR/u)
  const changed = structuredClone(options.request)
  changed.sourceInstructions[0].text = '读两遍'
  assert.throws(() => segmentListening({...replay, request: changed}),
    /LISTENING_REPLAY_INSTRUCTIONS_CHANGED/u)
  const silenceFile = path.join(first.attempt, 'silence.json'), silenceBytes = readFileSync(silenceFile)
  const changedSilence = JSON.parse(silenceBytes)
  changedSilence.pauses[0].endSeconds += 0.2
  writeFileSync(silenceFile, JSON.stringify(changedSilence))
  assert.throws(() => segmentListening(replay), /LISTENING_REPLAY_SILENCE_CHANGED/u)
  // Historical attempts without a digest still require an acoustic remeasurement.
  const legacyInput = {...oldInput}; delete legacyInput.silenceSha256
  writeFileSync(path.join(first.attempt, 'input.json'), JSON.stringify(legacyInput))
  assert.throws(() => segmentListening(replay), /LISTENING_REPLAY_SILENCE_CHANGED/u)
  writeFileSync(silenceFile, silenceBytes)
  writeFileSync(path.join(first.attempt, 'input.json'), JSON.stringify(oldInput))
  const raw = originalEvidence.find(e => e.path.includes('-whisper-'))
  writeFileSync(path.join(first.attempt, raw.path), '{}')
  assert.throws(() => segmentListening(replay), /LISTENING_REPLAY_EVIDENCE_CHANGED/u)
})
test('failed primary gets exactly one fallback; reruns append attempts without changing old evidence', t => {
  const { options, subject } = workspace(t, { ...fixture, error: 'Apple fixture engine failed', result: { segments: [] } })
  let calls = 0
  const runWhisper = () => { calls++; return { ...fixture, engine: { name: 'faster-whisper', version: 'frozen' } } }
  const first = segmentListening({ ...options, runWhisper })
  assert.equal(calls, 1)
  const bytes = readFileSync(first.review)
  const review = JSON.parse(bytes)
  assert.equal(review.groups[0].decision, 'usable')
  assert.equal(validateListeningReview(first.attempt, review, subject, [group]).review.evidence.length, 4)
  const oldFiles = readdirSync(path.join(first.attempt, 'listening-review-evidence'))
  const before = oldFiles.map(f => hash(readFileSync(path.join(first.attempt, 'listening-review-evidence', f))))
  const second = segmentListening({ ...options, runWhisper })
  assert.equal(calls, 2)
  assert.notEqual(first.attempt, second.attempt)
  assert.equal(hash(readFileSync(first.review)), hash(bytes))
  assert.deepEqual(oldFiles.map(f => hash(readFileSync(path.join(first.attempt, 'listening-review-evidence', f)))), before)
})
test('a successful empty Whisper crop is retained as an ASR window with no usable words', t => {
  const { options, subject } = workspace(t, { ...fixture, result: { segments: [] } }, true)
  options.pauses = null
  const result = segmentListening({ ...options, runWhisper: ({ startSeconds, endSeconds }) => ({
    startSeconds, endSeconds, engine: { name: 'faster-whisper', version: 'frozen' }, segments: [],
  }) })
  const review = validateListeningReview(result.attempt, readJson(result.review), subject, [group]).review
  const whisper = review.evidence.find(file => file.path.endsWith('-whisper-1-0.json'))
  assert.equal(whisper.kind, 'asr_window')
  assert.equal(whisper.settings.engine, 'faster-whisper/frozen')
  assert.deepEqual(readJson(path.join(result.attempt, whisper.path)).segments, [])
  assert.equal(review.groups[0].decision, 'review_required')
  const old = readJson(result.review)
  const oldWindow = old.evidence.find(file => file.path === whisper.path)
  Object.assign(oldWindow, { kind: 'review_notes', settings: null, window: null })
  writeFileSync(result.review, JSON.stringify(old))
  assert.throws(() => validateListeningReview(result.attempt, old, subject, [group]), /unrecognized automatic notes/u)
  const replayed = segmentListening({ ...options, replayAttempt: result.attempt })
  const repaired = validateListeningReview(replayed.attempt, readJson(replayed.review), subject, [group]).review
  assert(repaired.evidence.some(file => file.kind === 'asr_window' && file.sha256 === whisper.sha256))
})
test('both failures remain retained and submit defers the group to Owner listening', t => {
  const { dir, options } = workspace(t, { error: 'Apple unavailable' })
  let calls = 0
  const result = segmentListening({ ...options, runWhisper: () => { calls++; throw new Error('Whisper unavailable') } })
  assert.equal(calls, 1)
  const review = JSON.parse(readFileSync(result.review, 'utf8'))
  assert.equal(review.groups[0].decision, 'review_required')
  assert.equal(review.evidence.length, 4)
  writeFileSync(path.join(dir, 'listening-review-v1.json'), JSON.stringify(review))
  // playback.mp3 exists, so the non-usable group is submitted pending Owner
  // listening rather than blocking the whole paper.
  assert.deepEqual(assertImportSubmissionReady(dir).pendingOwnerListening,
    [{ segmentId: 'listening-text-1', questionNumbers: [1], reason: review.groups[0].reason }])
})
test('submit guard reads current source on every call, including after prior success', t => {
  const { dir } = workspace(t, fixture)
  writeFileSync(path.join(dir, 'listening-review-v1.json'), JSON.stringify({ groups: [{ ...group, decision: 'usable' }] }))
  assert.equal(assertImportSubmissionReady(dir).status, 'PASS')
  const sourceFile = path.join(dir, 'source.json')
  const source = JSON.parse(readFileSync(sourceFile, 'utf8'))
  source.groups = [{ stem: '要点：(1) 经历' }]
  writeFileSync(sourceFile, JSON.stringify(source))
  const warn = t.mock.method(console, 'warn', () => {})
  assert.equal(assertImportSubmissionReady(dir).status, 'PASS')
  assert.match(warn.mock.calls[0].arguments[0], /IMPORT_SUBMIT_CHINESE_HALF_WIDTH_NUMBERING/u)
})
test('fallback crop end respects ffprobe duration when canonical PCM duration rounds upward', t => {
  const { options } = workspace(t, { ...fixture, endSeconds: 29.9999, error: 'Apple failed' })
  let called = false
  const result = segmentListening({ ...options, runWhisper: ({ endSeconds }) => {
    called = true
    assert.equal(endSeconds, 29.9999)
    return fixture
  } })
  assert.equal(called, true)
  assert.equal(result.usable, 1)
})
test('request text is bound to its reviewed transcript digest, including reviewed spelling fixes', t => {
  const { dir, options } = workspace(t, fixture)
  const source = JSON.parse(readFileSync(path.join(dir, 'source.json'), 'utf8'))
  source.listening.transcript[0].text = source.listening.transcript[0].text.replace('blue', 'bule')
  writeFileSync(path.join(dir, 'source.json'), JSON.stringify(source))
  assert.equal(segmentListening(options).usable, 1)
  const changed = structuredClone(options.request)
  changed.transcript[0].text += ' altered'
  assert.throws(() => segmentListening({ ...options, request: changed }), /LISTENING_REQUEST_TRANSCRIPT_STALE/u)
})
test('two readings sharing one silence produce one whole-material occurrence accepted by the server', t => {
  const primary = structuredClone(fixture)
  const second = structuredClone(primary.result.segments[0])
  second.start += 5.2
  second.end += 5.2
  for (const run of second.runs) { run.start += 5.2; run.end += 5.2 }
  primary.result.segments.push(second)
  const { subject, options } = workspace(t, primary)
  options.request.sourceInstructions[0].text = '每段录音读两遍。'
  const result = segmentListening({ ...options,
    pauses: [{ startSeconds: 0, endSeconds: 1.9 }, { startSeconds: 7.11, endSeconds: 7.39 },
      { startSeconds: 12.1, endSeconds: 14 }] })
  assert.equal(result.usable, 1)
  const review = JSON.parse(readFileSync(result.review, 'utf8'))
  assert.equal(review.groups[0].occurrences.length, 1)
  assert.deepEqual(review.groups[0].occurrences[0].startSeconds, review.groups[0].playback.startSeconds)
  assert.deepEqual(review.groups[0].occurrences[0].endSeconds, review.groups[0].playback.endSeconds)
  assert.equal(validateListeningReview(result.attempt, review, subject, [group]).review.groups[0].decision, 'usable')
})
test('internal missing tails pass without fallback when whole-material text and outer edges pass', t => {
  for (const critical of [false, true]) {
    const full = structuredClone(fixture)
    const second = structuredClone(full.result.segments[0])
    second.start += 10
    second.end += 10
    for (const run of second.runs) { run.start += 10; run.end += 10 }
    full.result.segments.push(second)
    const primary = structuredClone(full)
    primary.result.segments[0].runs.at(-2).text = 'beside'
    if (critical) primary.result.segments[0].runs[8].text = 'station not'
    const {dir, subject, options} = workspace(t, primary)
    options.request.sourceInstructions[0].text = '每段录音读两遍。'
    let calls = 0
    const result = segmentListening({...options,
      pauses: [{startSeconds: 0, endSeconds: 1.9}, {startSeconds: 6.9, endSeconds: 10},
        {startSeconds: 11, endSeconds: 11.9}, {startSeconds: 16.9, endSeconds: 19}],
      runWhisper: () => { calls++; return {...full, engine: {name: 'faster-whisper'}} }})
    assert.equal(calls, 0)
    const review = JSON.parse(readFileSync(result.review, 'utf8'))
    validateListeningReview(result.attempt, review, subject, [group])
    writeFileSync(path.join(dir, 'listening-review-v1.json'), JSON.stringify(review))
    assert.equal(result.usable, 1)
    assert.equal(review.groups[0].occurrences.length, 1)
    const rules = JSON.parse(readFileSync(path.join(result.attempt, 'rule-result.json'), 'utf8'))
    assert.equal(rules.groups[0].selectedEngine, 'Apple SpeechAnalyzer')
    assert.equal(rules.groups[0].engineAttempts[0].occurrences.length, 1)
    if (critical) assert.ok(rules.groups[0].notes.length)
    assert.equal(assertImportSubmissionReady(dir).status, 'PASS')
  }
})
test('printed counts do not force fallback for otherwise usable located material', t => {
  const text = 'Bright birds gather beside our quiet river while travelers can buy lunch for twenty dollars before seven and enjoy the peaceful village over there'
  const parts = [2, 12].map(start => ({start, end: start + text.split(' ').length * 0.2, text,
    words: text.split(' ').map((word, i) => ({word, start: start + i * 0.2, end: start + (i + 1) * 0.2}))}))
  const full = {startSeconds: 0, endSeconds: 30, result: {segments: parts}}, primary = structuredClone(full)
  primary.result.segments[1].words[0].word = 'Blazing'
  primary.result.segments[1].words.at(-1).word = 'here'
  primary.result.segments[1].text = text.replace('Bright', 'Blazing').replace('over there', 'over here')
  const {subject, options} = workspace(t, primary)
  options.request.transcript = [{...group, text}]
  subject.transcriptDigest = digestJson(options.request.transcript)
  options.request.sourceInstructions[0].text = '每段录音读两遍。'
  let calls = 0
  const result = segmentListening({...options,
    pauses: parts.flatMap(s => [{startSeconds: s.start - 1, endSeconds: s.start - 0.05},
      {startSeconds: s.end + 0.05, endSeconds: s.end + 1}]),
    runWhisper: () => { calls++; return full }})
  assert.equal(calls, 0)
  const apple = readJson(path.join(result.attempt, 'apple-rule.json')).groups[0]
  assert.equal(apple.decision, 'usable')
  assert.ok(apple.notes.includes('READING_COUNT_MISMATCH'))
  assert.equal(result.usable, 1, 'printed counts do not require an inference retry')
})
test('fallback crop ignores a failed neighbor with a partial occurrence', t => {
  const { options, dir, subject } = workspace(t, fixture)
  const other = { segmentId: 'listening-text-2', questionNumbers: [2], instruction: '本段读两遍',
    text: 'Fresh apples grow around this quiet village and our neighbors deliver baskets every summer.' }
  const groups = [{ ...group, instruction: '本段读两遍' }, other]
  options.request.transcript = groups
  subject.transcriptDigest = digestJson(groups)
  const tokens = other.text.toLowerCase().replace('.', '').split(' ')
  const primary = JSON.parse(readFileSync(options.appleEvidence, 'utf8'))
  primary.result.segments[0].runs.at(-1).text = 'eight'
  tokens[tokens.length - 1] = 'winter'
  primary.result.segments.push({ text: other.text, start: 15, end: 18,
    words: tokens.map((word, i) => ({ word, start: 15 + i * 0.2, end: 15 + (i + 1) * 0.2 })) })
  writeFileSync(options.appleEvidence, JSON.stringify(primary))
  const source = JSON.parse(readFileSync(path.join(dir, 'source.json'), 'utf8'))
  source.listening.transcript = groups
  writeFileSync(path.join(dir, 'source.json'), JSON.stringify(source))
  const calls = []
  segmentListening({ ...options, pauses: [...pauses, { startSeconds: 14, endSeconds: 14.9 },
    { startSeconds: 18.1, endSeconds: 19 }], runWhisper: args => {
    calls.push([args.group.segmentId, args.startSeconds, args.endSeconds])
    throw new Error('frozen fallback intentionally unavailable')
  } })
  assert.deepEqual(calls, [['listening-text-1', 0, 30]], 'identical raw window is inferred once')
})

// Exercise the real pipeline invocation, files, receipts and persistent cache
// without loading an ASR model. Wrapper process semantics are tested separately.
function offlineRunner(dir) {
  const config = path.join(dir, 'runner-config.json'), count = path.join(dir, 'runner-count.json')
  const executable = path.join(dir, 'offline-runner')
  const model = path.join(dir, 'model')
  mkdirSync(model)
  writeFileSync(path.join(model, 'model.bin'), 'frozen-model')
  writeFileSync(config, JSON.stringify({ mode: 'finished' }))
  writeFileSync(executable, `#!${process.execPath}
const fs = require('node:fs'), path = require('node:path')
const config = JSON.parse(fs.readFileSync(${JSON.stringify(config)}))
const counter = ${JSON.stringify(count)}
fs.writeFileSync(counter, JSON.stringify((fs.existsSync(counter) ? JSON.parse(fs.readFileSync(counter)) : 0) + 1))
const binding = JSON.parse(process.env.EQB_ASR_JOB_BINDING)
if (process.env.EQB_ASR_CONCURRENCY !== '1' || process.env.ASR_RUN_TIMEOUT !== '900') throw Error('single slot and 900s run budget required')
const rows = [{ phase: 'started', binding, inferenceStarted: false }]
if (config.mode !== 'queue_timeout') rows.push({ phase: 'acquired', binding, inferenceStarted: false })
if (config.mode !== 'unknown') rows.push({ phase: config.mode === 'finished' ? 'finished' : 'timeout',
  binding, inferenceStarted: config.mode !== 'queue_timeout',
  code: config.mode === 'queue_timeout' ? 'ASR_QUEUE_TIMEOUT' : config.mode === 'run_timeout' ? 'ASR_RUN_TIMEOUT' : null })
if (config.mode === 'wrong_binding') rows.forEach(r => r.binding = { ...binding, audioSha256: 'wrong-audio' })
fs.writeFileSync(process.env.EQB_ASR_RECEIPT, rows.map(r => JSON.stringify(r)).join('\\n') + '\\n')
if (config.mode !== 'finished') process.exit(1)
const output = process.argv[process.argv.indexOf('--model-snapshot') - 1]
fs.mkdirSync(output)
const record = ${JSON.stringify(fixture)}
record.language = 'en'
record.sampleSha256 = 'sha256:frozen'
for (const [name, value] of Object.entries({
  'input.json': { engine: { name: 'faster-whisper', modelSnapshot: 'frozen', version: 'offline' } },
  'settings.json': { language: 'en', vad_filter: false },
  'completed.json': { inputsUnchanged: true, windows: [{ path: 'window.json' }] },
  'window.json': record
})) fs.writeFileSync(path.join(output, name), JSON.stringify(value))
`)
  chmodSync(executable, 0o755)
  return { options: { whisperPython: executable, whisperModel: model },
    calls: () => JSON.parse(readFileSync(count)), mode: mode => writeFileSync(config, JSON.stringify({ mode })) }
}
const readJson = file => JSON.parse(readFileSync(file, 'utf8'))

test('completed fallback is reused across attempts only for identical audio, model and effective window', t => {
  const { dir, options } = workspace(t, { ...fixture, error: 'primary unavailable' })
  const runner = offlineRunner(dir)
  const first = segmentListening({ ...options, ...runner.options })
  const bytes = readFileSync(first.review)
  assert.equal(first.usable, 1)
  const second = segmentListening({ ...options, ...runner.options })
  assert.equal(second.usable, 1)
  assert.equal(runner.calls(), 1, 'same model/audio/window must not infer again')
  assert.deepEqual(readFileSync(first.review), bytes)
  const input = readJson(path.join(second.attempt, 'whisper-1/job-input.json'))
  assert.equal(input.reusedFrom, path.join(first.attempt, 'whisper-1'))
  assert.equal(input.binding.settings.vad_filter, false)
  assert.equal(input.binding.settings.language, 'en')
  const primary = readJson(options.appleEvidence)
  primary.endSeconds = 29.9999
  writeFileSync(options.appleEvidence, JSON.stringify(primary))
  segmentListening({ ...options, ...runner.options })
  assert.equal(runner.calls(), 2, 'a changed effective raw window is distinct work')
  writeFileSync(path.join(runner.options.whisperModel, 'model.bin'), 'different-model')
  segmentListening({ ...options, ...runner.options })
  assert.equal(runner.calls(), 3, 'a changed model digest cannot hit cache')
  const audio = Buffer.from('changed synthetic audio')
  writeFileSync(path.join(dir, 'materialization/listening-audio/playback.mp3'), audio)
  primary.audioSha256 = hash(audio)
  options.request.report.subject.playbackAudioSha256 = hash(audio)
  writeFileSync(options.appleEvidence, JSON.stringify(primary))
  segmentListening({ ...options, ...runner.options })
  assert.equal(runner.calls(), 4, 'a changed audio digest cannot hit cache')
})

test('queue timeout remains scheduling evidence and a later attempt may resume without spending fallback budget', t => {
  const { dir, options } = workspace(t, { ...fixture, error: 'primary unavailable' })
  const runner = offlineRunner(dir)
  runner.mode('queue_timeout')
  const first = segmentListening({ ...options, ...runner.options })
  const rules = readJson(path.join(first.attempt, 'rule-result.json'))
  const failure = readJson(path.join(first.attempt, 'whisper-1/failure.json'))
  assert.equal(failure.code, 'ASR_QUEUE_TIMEOUT')
  assert.equal(failure.inferenceStarted, false)
  assert.equal(failure.fallbackBudgetConsumed, false)
  assert.equal(rules.groups[0].engineAttempts.length, 1, 'queue timeout is not a second engine empty result')
  assert.ok(rules.groups[0].issues.includes('ASR_QUEUE_TIMEOUT'))
  assert.equal(first.usable, 0)
  const review = readJson(first.review)
  assert.ok(review.evidence.some(e => e.path.endsWith('-slot.json') && e.kind === 'review_notes'))
  runner.mode('finished')
  assert.equal(segmentListening({ ...options, ...runner.options }).usable, 1)
  assert.equal(runner.calls(), 2)
})

test('run timeout, acquired UNKNOWN and mismatched receipts cannot silently replay a started job', t => {
  for (const mode of ['run_timeout', 'unknown', 'wrong_binding']) {
    const { dir, options } = workspace(t, { ...fixture, error: 'primary unavailable' })
    const runner = offlineRunner(dir)
    runner.mode(mode)
    const first = segmentListening({ ...options, ...runner.options })
    const failure = readJson(path.join(first.attempt, 'whisper-1/failure.json'))
    assert.equal(failure.fallbackBudgetConsumed, true, mode)
    if (mode === 'run_timeout') assert.equal(failure.code, 'ASR_RUN_TIMEOUT')
    else assert.equal(readJson(path.join(first.attempt, 'rule-result.json')).groups[0].engineAttempts.length, 1,
      'UNKNOWN is not an empty second-engine result')
    runner.mode('finished')
    const second = segmentListening({ ...options, ...runner.options })
    assert.equal(second.usable, 0, mode)
    assert.equal(runner.calls(), 1, `${mode} requires reconciliation before replay`)
  }
})

test('corrupt cached raw evidence fails closed instead of starting another inference', t => {
  const { dir, options } = workspace(t, { ...fixture, error: 'primary unavailable' })
  const runner = offlineRunner(dir)
  const first = segmentListening({ ...options, ...runner.options })
  writeFileSync(path.join(first.attempt, 'whisper-1/cached-0.json'), '{}')
  const second = segmentListening({ ...options, ...runner.options })
  assert.equal(second.usable, 0)
  assert.equal(runner.calls(), 1)
  assert.match(readJson(path.join(second.attempt, 'whisper-1/failure.json')).error, /ASR_CACHE_EVIDENCE_CHANGED/u)
})

test('sharing an identical raw fallback window preserves independent judgments for each group', t => {
  const { dir, options, subject } = workspace(t, { ...fixture, error: 'primary unavailable' })
  const other = { segmentId: 'listening-text-2', questionNumbers: [2],
    text: 'Fresh apples grow around this quiet village and our neighbors deliver baskets every summer.' }
  const groups = [group, other]
  options.request.transcript = groups
  subject.transcriptDigest = digestJson(groups)
  const source = readJson(path.join(dir, 'source.json'))
  source.listening.transcript = groups
  writeFileSync(path.join(dir, 'source.json'), JSON.stringify(source))
  const tokens = other.text.toLowerCase().replace('.', '').split(' ')
  const raw = structuredClone(fixture)
  raw.result.segments.push({ start: 15, end: 15 + tokens.length * 0.2, text: other.text,
    words: tokens.map((word, i) => ({ word, start: 15 + i * 0.2, end: 15 + (i + 1) * 0.2 })) })
  let calls = 0
  const result = segmentListening({ ...options, pauses: [...pauses,
    { startSeconds: 14, endSeconds: 14.9 }, { startSeconds: 18.3, endSeconds: 20 }],
    runWhisper: () => { calls++; return raw } })
  assert.equal(calls, 1)
  assert.equal(result.usable, 2)
  const rules = readJson(path.join(result.attempt, 'rule-result.json'))
  assert.deepEqual(rules.groups.map(g => g.questionNumbers), [[1], [2]])
  assert.notEqual(rules.groups[0].playback.startSeconds, rules.groups[1].playback.startSeconds)
})

test('three groups sharing a queued window can resume through retained reuse chains', t => {
  for (const invalidChain of [null, 'cycle', 'binding_mismatch']) {
    const { dir, options, subject } = workspace(t, { ...fixture, error: 'primary unavailable' })
    const groups = [group,
      { segmentId: 'listening-text-2', questionNumbers: [2], text: 'Fresh apples grow beside our quiet river.' },
      { segmentId: 'listening-text-3', questionNumbers: [3], text: 'Please bring the red basket tomorrow morning.' }]
    options.request.transcript = groups
    subject.transcriptDigest = digestJson(groups)
    const source = readJson(path.join(dir, 'source.json'))
    source.listening.transcript = groups
    writeFileSync(path.join(dir, 'source.json'), JSON.stringify(source))
    const runner = offlineRunner(dir)
    runner.mode('queue_timeout')
    const first = segmentListening({ ...options, ...runner.options })
    assert.equal(runner.calls(), 1, 'one shared queued job, not three inference attempts')
    assert.ok(readJson(path.join(first.attempt, 'rule-result.json')).groups
      .every(g => g.issues.includes('ASR_QUEUE_TIMEOUT')))
    const secondJob = path.join(first.attempt, 'whisper-2')
    const thirdJob = path.join(first.attempt, 'whisper-3')
    const thirdInput = readJson(path.join(thirdJob, 'job-input.json'))
    thirdInput.reusedFrom = invalidChain === 'cycle' ? thirdJob : secondJob
    writeFileSync(path.join(thirdJob, 'job-input.json'), JSON.stringify(thirdInput))
    if (invalidChain === 'binding_mismatch') {
      const secondInput = readJson(path.join(secondJob, 'job-input.json'))
      secondInput.binding.startSeconds = 1
      writeFileSync(path.join(secondJob, 'job-input.json'), JSON.stringify(secondInput))
    }
    runner.mode('finished')
    const resumed = segmentListening({ ...options, ...runner.options })
    const resolved = readJson(path.join(resumed.attempt, 'rule-result.json')).groups
    if (invalidChain) {
      assert.equal(runner.calls(), 1, `${invalidChain} is not proof that inference never started`)
      assert.ok(resolved.every(g => g.issues.includes('ASR_STATUS_UNKNOWN')))
    } else {
      assert.equal(runner.calls(), 2, 'the next schedule resumes one inference after a proven queue timeout')
      assert.ok(resolved.every(g => !g.issues.includes('ASR_STATUS_UNKNOWN')))
      assert.equal(resumed.usable, 1, 'each group still compares its own source against the shared raw result')
    }
  }
})
