import assert from 'node:assert/strict'
import test from 'node:test'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { findSourceFlagTargets } from './text-review-parts.mjs'
import { applySpellingReview, coverChineseLine, isLoneBracketRemoval, isOwnerEdit, isSourceMarkCorrection, isStrayBracketRemoval, listeningEditTurns, listeningEditWords, prepareSpellingReview, SPELLING_REVIEW_POLICY, TEXT_REVIEW_POLICY_V2, TEXT_REVIEW_POLICY, TEXT_REVIEW_POLICY_V4, TEXT_REVIEW_POLICY_V5, verifyListeningEditOccurrences, verifyListeningInsertionOccurrences } from '../../server/paper-import/spellingReview.mjs'
import { mapSourceEmphasisEdits } from '../../server/paper-canonical/sourceEmphasis.mjs'
import { printedOfficialEssays, reviewedEssays } from '../../server/paper-import/sourceReferences.mjs'
import { reviewedTextEdits } from './lib-text-repair.mjs'
import { advanceBlindSolve } from './lib-blind-solve.mjs'
import { reviewFlags } from './lib-blind-solve-import.mjs'
import { ledgerLines, ledgerRows, unreadableStop, waitingFirst, waitingLine } from './lib-unreadable.mjs'
import { listeningSourceTurns } from './lib-listening-segment-rule.mjs'

const at = (text, flag) => findSourceFlagTargets([{ before: text }], flag).flatMap(hit => hit.at)

function listeningInsertionFixture(text, afterSentence) {
  const transcript = [{ segmentId: 'listening-text-1', text }]
  const bytes = Buffer.from(JSON.stringify({ listening: { state: 'captured', transcript } }))
  const report = prepareSpellingReview(bytes)
  report.reviewedBy = 'import_agent'
  report.reviewedAt = '2026-11-19T00:00:00Z'
  report.targets[0].decision = 'unchanged'
  const audio = { sha256: `sha256:${'a'.repeat(64)}`, durationSeconds: 60 }
  const evidence = { segmentId: 'listening-text-1', afterSentence,
    text: 'It is my favorite part of the day.', model: 'gpt-transcribe',
    audioSha256: audio.sha256, startSeconds: 20, endSeconds: 24, occurrence: { startSeconds: 10, endSeconds: 30 } }
  const withInsertion = insertion => Buffer.from(JSON.stringify({ ...report, listeningInsertions: [insertion] }))
  const apply = insertion => applySpellingReview(bytes, withInsertion(insertion), audio)
  return { audio, evidence, withInsertion, apply }
}

test('recording evidence allows inserting missing sentences with the expected speakers', () => {
  const { audio, evidence, withInsertion, apply } = listeningInsertionFixture(
    'W: I agree. We should go.\nM: What else should I do?', 'We should go.')

  assert.equal(apply(evidence).listening.transcript[0].text,
    'W: I agree. We should go. It is my favorite part of the day.\nM: What else should I do?')
  assert.throws(() => apply({ ...evidence, before: 'I agree.' }), /listening insertion/)
  assert.equal(apply({ ...evidence, text: 'M:Why? I am curious.' }).listening.transcript[0].text,
    'W: I agree. We should go.\nM:Why? I am curious.\nM: What else should I do?')
  assert.throws(() => apply({ ...evidence, endSeconds: 31 }), /outside the reviewed occurrence/)
  const review = { subject: { playbackAudioSha256: audio.sha256 }, groups: [
    { segmentId: evidence.segmentId, decision: 'usable', occurrences: [evidence.occurrence] },
    { segmentId: 'listening-text-2', decision: 'usable', occurrences: [{ startSeconds: 30, endSeconds: 50 }] },
  ] }
  verifyListeningInsertionOccurrences(withInsertion(evidence), () => review)
  assert.throws(() => verifyListeningInsertionOccurrences(withInsertion({
    ...evidence, startSeconds: 35, endSeconds: 38, occurrence: review.groups[1].occurrences[0],
  }), () => review), /match a reviewed occurrence of listening-text-1/)
  for (const key of ['model', 'audioSha256', 'startSeconds', 'endSeconds']) {
    assert.throws(() => apply({ ...evidence, [key]: undefined }), /listening insertion/)
  }
  assert.throws(() => apply({ ...evidence, audioSha256: `sha256:${'b'.repeat(64)}` }), /playback hash/)
  assert.throws(() => apply({ ...evidence, endSeconds: 61 }), /audio interval/)
})

test('recording insertions reject ambiguous boundaries and changes to displayed sentences or speakers', () => {
  for (const [source, afterSentence, text, error] of [
    ['W: I met Capt. Smith.', 'I met Capt.', 'It snowed.', /sentence boundary/],
    ['W: I met Gov. Smith.', 'I met Gov.', 'It snowed.', /sentence boundary/],
    // Mt.、No. 5 的点不再断句（BUB-751），半句对不上任何一句，同样拒收。
    ['W: I climbed Mt. Everest.', 'I climbed Mt.', 'It snowed.', /one complete existing sentence/],
    ['W: Take the No. 5 bus.', 'Take the No.', 'It snowed.', /one complete existing sentence/],
    ['W: I agree. I will go.', 'I agree.', 'M:Why?', /expected sentences or speakers/],
    ['W: I agree.\nM: I will go.', 'I agree.', 'M：Why?', /expected sentences or speakers/],
    ['W: I agree', 'I agree', 'It snowed.', /sentence boundary/],
  ]) {
    const { evidence, apply } = listeningInsertionFixture(source, afterSentence)
    assert.throws(() => apply({ ...evidence, text }), error, `${source} + ${text}`)
  }
})

test('listening edits bind UTF-16 coordinates after spelling and retained insertions', () => {
  const text = 'W: 😀 I agre. We should go.\nM: Did you really already leave today?'
  const original = {
    paperId: 'paper-listening-edit',
    listening: { state: 'captured', transcript: [{ segmentId: 'listening-text-1', text }] },
    groups: [{ groupId: 'g', questions: [{ questionId: 'q', number: 1, options: [{ label: 'A', text: 'Yes' }] }] }],
    answers: [{ questionId: 'q', value: 'A' }],
  }
  const bytes = Buffer.from(JSON.stringify(original))
  const report = prepareSpellingReview(bytes)
  report.reviewedBy = 'import_agent'
  report.reviewedAt = '2026-11-20T00:00:00Z'
  for (const target of report.targets) target.decision = 'unchanged'
  Object.assign(report.targets.find(target => target.before === text), { decision: 'correct', corrections: [{
    start: text.indexOf('agre'), before: 'agre', after: 'agree', category: 'spelling', certainty: 'unambiguous', reason: '拼写。',
  }] })
  const { audio, evidence: insertion } = listeningInsertionFixture(text, 'We should go.')
  report.listeningInsertions = [insertion]
  const encode = extra => Buffer.from(JSON.stringify({ ...report, ...extra }))
  const baseline = applySpellingReview(bytes, encode(), audio).listening.transcript[0].text
  assert.equal(baseline, 'W: 😀 I agree. We should go. It is my favorite part of the day.\nM: Did you really already leave today?')
  const edit = (start, before, after, heard) => ({
    segmentId: insertion.segmentId, start, before, after, audioSha256: audio.sha256,
    startSeconds: 12, endSeconds: 15, occurrence: insertion.occurrence,
    evidence: { apple: heard, 'parakeet-v2': heard }, reason: '两家转写一致。',
  })
  const edits = [
    edit(baseline.indexOf('leave'), '', 'just ', 'Did you really already just leave today?'),
    edit(baseline.indexOf('go.'), 'go', 'walk', 'We should walk. It is'),
    edit(baseline.indexOf('already'), 'already ', '', 'Did you really leave today?'),
  ]
  const reportBytes = encode({ listeningEdits: edits })
  const effective = applySpellingReview(bytes, reportBytes, audio)
  assert.deepEqual(effective, { ...original, listening: { ...original.listening, transcript: [{
    segmentId: insertion.segmentId,
    text: 'W: 😀 I agree. We should walk. It is my favorite part of the day.\nM: Did you really just leave today?',
  }] } })
  const review = { subject: { playbackAudioSha256: audio.sha256 }, groups: [
    { segmentId: insertion.segmentId, decision: 'usable', occurrences: [insertion.occurrence] },
  ] }
  verifyListeningEditOccurrences(reportBytes, review, () => assert.fail('current occurrence should be sufficient'))
  verifyListeningEditOccurrences(reportBytes, null, () => review)
  assert.throws(() => verifyListeningEditOccurrences(reportBytes, null), /match a reviewed occurrence/)
  const apply = (...listeningEdits) => applySpellingReview(bytes, encode({ listeningEdits }), audio)
  assert.throws(() => apply(edits[1], edit(edits[1].start, 'go. It', 'walk. It', 'We should walk. It is my')), /overlapping/)
  assert.throws(() => apply({ ...edits[1], before: 'no' }), /before does not match/)
  assert.throws(() => apply({ ...edits[0], start: baseline.length + 1 }), /before does not match/)
  assert.throws(() => apply({ ...edits[1], segmentId: 'other-paper-segment' }), /before does not match/)
  assert.throws(() => apply({ ...edits[1], audioSha256: `sha256:${'b'.repeat(64)}` }), /playback hash/)
  assert.throws(() => apply({ ...edits[1], endSeconds: 31 }), /outside the reviewed occurrence/)
  assert.throws(() => apply({ ...edits[2], evidence: { ...edits[2].evidence, apple: 'Did you really already leave today?' } }),
    /two engines/)
})

test('Text 7 insertions reject replay against a restored transcript and require adjacent evidence', () => {
  const base = 'W: We know that birds sing quieter on the weekend mornings.'
  const after = ' Here, I’ve recorded a call. Listen for the difference.'
  const { audio, evidence } = listeningInsertionFixture(base, null)
  const apply = (text, heard, start = base.length) => {
    const bytes = Buffer.from(JSON.stringify({ listening: { state: 'captured',
      transcript: [{ segmentId: 'listening-text-7', text }] } }))
    const report = prepareSpellingReview(bytes)
    report.reviewedBy = 'import_agent'
    report.reviewedAt = '2026-11-20T00:00:00Z'
    report.targets[0].decision = 'unchanged'
    report.listeningEdits = [{
      segmentId: 'listening-text-7', start, before: '', after,
      audioSha256: audio.sha256, startSeconds: evidence.startSeconds, endSeconds: evidence.endSeconds,
      occurrence: evidence.occurrence, evidence: { apple: heard, 'parakeet-v2': heard }, reason: '补录两句。',
    }]
    return applySpellingReview(bytes, Buffer.from(JSON.stringify(report)), audio)
  }
  const heard = `weekend mornings.${after}`
  assert.equal(apply(base, heard).listening.transcript[0].text, base + after)
  const restored = `${base}${after.toUpperCase().replace('’', "'")}`
  assert.throws(() => apply(restored, heard), /two engines/)
  assert.throws(() => apply(restored, heard, restored.length), /two engines/)
  assert.throws(() => apply(`${base} W: What happened?`, heard), /two engines/)
  assert.throws(() => apply(base, `Wrong place.${after}`), /two engines/)
})

function applyListeningEditFixture(source, start, before, after, heard) {
  const { audio, evidence } = listeningInsertionFixture(source, null)
  const bytes = Buffer.from(JSON.stringify({ listening: { state: 'captured',
    transcript: [{ segmentId: evidence.segmentId, text: source }] } }))
  const report = prepareSpellingReview(bytes)
  report.reviewedBy = 'import_agent'
  report.reviewedAt = '2026-11-20T00:00:00Z'
  report.targets[0].decision = 'unchanged'
  report.listeningEdits = [{
    segmentId: evidence.segmentId, start, before, after, audioSha256: audio.sha256,
    startSeconds: evidence.startSeconds, endSeconds: evidence.endSeconds, occurrence: evidence.occurrence,
    evidence: { apple: heard, 'parakeet-v2': heard }, reason: '按录音更正。',
  }]
  return applySpellingReview(bytes, Buffer.from(JSON.stringify(report)), audio).listening.transcript[0].text
}

test('listening edits require the complete evidence to identify exactly the declared occurrence', () => {
  const text = 'I can go today. I can go tomorrow.'
  const apply = applyListeningEditFixture
  const heard = 'I can not go tomorrow'
  assert.throws(() => apply(text, text.indexOf('go'), '', 'not ', heard), /two engines/)
  assert.equal(apply(text, text.lastIndexOf('go'), '', 'not ', heard), 'I can go today. I can not go tomorrow.')
  assert.throws(() => apply('I can go today.', 2, 'can', 'could', 'I could go tomorrow'), /two engines/)
  assert.throws(() => apply('I can go today.', 2, 'can ', '', 'I go tomorrow'), /two engines/)
  const repeated = 'Today I can go home. Tomorrow I can go home.'
  for (const start of [repeated.indexOf('go'), repeated.lastIndexOf('go')]) {
    assert.throws(() => apply(repeated, start, '', 'not ', 'I can not go home'), /two engines/)
  }
  const distinct = 'Tomorrow, I can not go home.'
  assert.throws(() => apply(repeated, repeated.indexOf('go'), '', 'not ', distinct), /two engines/)
  assert.equal(apply(repeated, repeated.lastIndexOf('go'), '', 'not ', distinct),
    'Today I can go home. Tomorrow I can not go home.')
})

test('whole-turn admission binds the original turn and only changes transcript text', () => {
  const text = 'W: We walk to work.\nM: I agre. Could you carry these over to the car today?\nW: I will help.'
  const inline = text.replaceAll('\n', ' ')
  assert.deepEqual(listeningEditTurns(inline).map(({ start, end }) => inline.slice(start, end)),
    ['We walk to work.', 'I agre. Could you carry these over to the car today?', 'I will help.'])
  const before = 'I agre. Could you carry these over to the car today?'
  const after = 'Of course. Could you take those things into the car today?'
  const { audio, evidence } = listeningInsertionFixture(text, null)
  const document = { listening: { state: 'captured', transcript: [{ segmentId: evidence.segmentId, text }] },
    groups: [{ groupId: 'g', questions: [{ questionId: 'q', number: 1, options: [{ label: 'A', text: 'Yes' }] }] }],
    answers: [{ questionId: 'q', value: 'A' }] }
  const bytes = Buffer.from(JSON.stringify(document))
  const report = prepareSpellingReview(bytes)
  Object.assign(report, { reviewedBy: 'import_agent', reviewedAt: '2026-11-20T00:00:00Z' })
  for (const target of report.targets) target.decision = 'unchanged'
  Object.assign(report.targets.find(target => target.before === text), { decision: 'correct', corrections: [
    { start: text.indexOf('walk'), before: 'walk', after: 'walked', category: 'spelling', certainty: 'unambiguous', reason: '拼写。' },
    { start: text.indexOf('agre'), before: 'agre', after: 'agree', category: 'spelling', certainty: 'unambiguous', reason: '拼写。' },
  ] })
  const turn = { scope: 'turn', turnIndex: 1, segmentId: evidence.segmentId, start: text.indexOf(before), before, after,
    audioSha256: audio.sha256, occurrence: evidence.occurrence, startSeconds: 14, endSeconds: 19,
    evidence: { apple: after, 'parakeet-v2': after },
    reason: '整轮替换。' }
  const encode = (...listeningEdits) => Buffer.from(JSON.stringify({ ...report, listeningEdits }))
  const apply = (...listeningEdits) => applySpellingReview(bytes, encode(...listeningEdits), audio)
  const effective = apply({ ...turn, evidence: { apple: 'Recorded Apple evidence.', 'gpt-transcribe': 'Recorded second evidence.' } })
  assert.equal(effective.listening.transcript[0].text, `W: We walked to work.\nM: ${after}\nW: I will help.`)
  assert.deepEqual(effective.groups, document.groups)
  assert.deepEqual(effective.answers, document.answers)
  assert.throws(() => apply({ ...turn, segmentId: 'q' }), /before does not match/)
  assert.throws(() => apply({ ...turn, jsonPointer: '/groups/0/questions/0/options/0/text' }), /invalid listening edit/)
  assert.throws(() => apply({ ...turn, evidence: { apple: after } }), /two engines/)
  assert.throws(() => apply({ ...turn, evidence: { apple: after, 'parakeet-v2': '  ' } }), /invalid listening edit engine/)
  assert.throws(() => apply({ ...turn, endSeconds: 31 }), /outside the reviewed occurrence/)
  assert.throws(() => apply({ ...turn, audioSha256: `sha256:${'b'.repeat(64)}` }), /playback hash/)
  const review = { subject: { playbackAudioSha256: audio.sha256 }, groups: [{
    segmentId: turn.segmentId, decision: 'usable', occurrences: [turn.occurrence],
  }] }
  verifyListeningEditOccurrences(encode(turn), review)
  const widened = structuredClone(review)
  widened.groups[0].occurrences[0].endSeconds += 1
  verifyListeningEditOccurrences(encode(turn), widened, () => null, true)
  assert.throws(() => verifyListeningEditOccurrences(encode(turn), widened), /match a reviewed occurrence/)
  assert.throws(() => verifyListeningEditOccurrences(encode({ ...turn, occurrence: { startSeconds: 10, endSeconds: 31 } }), review),
    /match a reviewed occurrence/)
  assert.throws(() => apply({ ...turn, before: 'I agre.' }), /complete original turn/)
  assert.throws(() => apply({ ...turn, before: before.replace('agre', 'agree') }), /complete original turn/)
  assert.throws(() => apply({ ...turn, turnIndex: 0 }), /complete original turn/)
  assert.throws(() => apply({ ...turn, after: `${after}\nW: Sure.` }), /speaker label/)
  const { scope, turnIndex, ...local } = turn
  assert.throws(() => apply(turn, { ...local, start: text.indexOf('carry') + 3, before: 'carry', after: 'move',
    evidence: { apple: 'Could you move these over', 'parakeet-v2': 'Could you move these over' } }), /overlapping listening edits/)
  assert.throws(() => apply(turn, turn), /overlapping listening edits/)
  const applyWithInsertion = afterSentence => applySpellingReview(bytes, Buffer.from(JSON.stringify({ ...report,
    listeningInsertions: [{ ...evidence, afterSentence }], listeningEdits: [turn] })), audio)
  assert.equal(applyWithInsertion('We walked to work.').listening.transcript[0].text,
    `W: We walked to work. ${evidence.text}\nM: ${after}\nW: I will help.`)
  assert.throws(() => applyWithInsertion('I agree.'), /overlapping listening edits/)
})

test('the last printed turn that nobody says goes with its label; other turns stay', () => {
  const text = 'W: Sounds great. See you Tuesday then.\nM: I agre.\nW: See you.\nM: Goodbye.'
  const { audio, evidence } = listeningInsertionFixture(text, null)
  const apply = (source, turnIndex, before, heard, more = []) => {
    const document = { listening: { state: 'captured', transcript: [{ segmentId: evidence.segmentId, text: source }] }, groups: [], answers: [] }
    const bytes = Buffer.from(JSON.stringify(document))
    const report = prepareSpellingReview(bytes)
    Object.assign(report, { reviewedBy: 'import_agent', reviewedAt: '2026-11-20T00:00:00Z' })
    for (const target of report.targets) Object.assign(target, source.includes('agre.') ? { decision: 'correct', corrections: [
      { start: source.indexOf('agre'), before: 'agre', after: 'agree', category: 'spelling', certainty: 'unambiguous', reason: '拼写。' }] } : { decision: 'unchanged' })
    const base = { segmentId: evidence.segmentId, audioSha256: audio.sha256, occurrence: evidence.occurrence, startSeconds: 14, endSeconds: 19, reason: '录音里没有这一句。' }
    report.listeningEdits = [{ ...base, scope: 'turn', turnIndex, ...(more === 'early' ? {} : { endSeconds: evidence.occurrence.endSeconds }), start: source.lastIndexOf(before), before, after: '', evidence: heard }, ...(Array.isArray(more) ? more : []).map(edit => ({ ...base, ...edit }))]
    return applySpellingReview(bytes, Buffer.from(JSON.stringify(report)), audio).listening.transcript[0].text
  }
  const both = heard => ({ 'parakeet-v2': heard, 'whisper-turbo': heard })
  const kept = 'W: Sounds great. See you Tuesday then.\nM: I agree.\nW: See you.'
  assert.equal(apply(text, 3, 'Goodbye.', both('I agree. See you.')), kept)
  assert.equal(apply(text, 3, 'Goodbye.', both('I agree. See you.'), [{ start: text.indexOf('Tuesday'), before: 'Tuesday', after: 'Monday', evidence: both('See you Monday then. I agree') }]),
    kept.replace('Tuesday', 'Monday'))
  assert.throws(() => apply(text, 3, 'Goodbye.', both('I agree. See you. Goodbye.')), /two engines/)
  assert.throws(() => apply(text, 3, 'Goodbye.', { 'whisper-turbo': 'I agree. See you.', 'whisper-large-v3': 'I agree. See you.' }), /two engines/)
  // A clip that stops before the end cannot show that nothing follows.
  assert.throws(() => apply(text, 3, 'Goodbye.', both('I agree. See you.'), 'early'), /heard to its end/)
  assert.throws(() => apply(text, 2, 'See you.', both('I agree. Goodbye.')), /same speaker label/)
  assert.throws(() => apply('M: Goodbye.', 0, 'Goodbye.', both('Hello.')), /same speaker label/)
})

test('speaker declarations preserve exact speech after replaying existing listening edits', () => {
  const source = 'M: Hello.\nW: Can you help?\nM: Is it broken?\nW: I did not touch it.'
  const before = source.replace('did not', "didn't")
  const after = 'M: Hello.\nW: Can you help? Is it broken?\nM: I didn\'t touch it.'
  const bytes = Buffer.from(JSON.stringify({ listening: { state: 'captured',
    transcript: [{ segmentId: 'listening-text-1', questionNumbers: [1], text: source }] } }))
  const report = { ...prepareSpellingReview(bytes), reviewedBy: 'import_agent', reviewedAt: '2026-11-20T00:00:00Z' }
  report.targets[0].decision = 'unchanged'
  const audio = { sha256: `sha256:${'a'.repeat(64)}`, durationSeconds: 60 }
  const binding = { segmentId: 'listening-text-1', audioSha256: audio.sha256,
    occurrence: { startSeconds: 10, endSeconds: 30 }, startSeconds: 10, endSeconds: 30 }
  const wordEdit = { ...binding, start: source.indexOf('did not'), before: 'did not', after: "didn't",
    evidence: { apple: before, 'parakeet-v2': before }, reason: '录音措辞。' }
  const evidence = { path: 'listening-review-evidence/reviewed.json', sha256: `sha256:${'b'.repeat(64)}` }
  const speaker = { ...binding, scope: 'speaker', start: 0, before, after, evidence, reason: '核对原音说话人。' }
  const encode = (...listeningEdits) => Buffer.from(JSON.stringify({ ...report, listeningEdits }))
  const apply = (...edits) => applySpellingReview(bytes, encode(wordEdit, ...edits), audio)
  const replay = apply()
  assert.equal(replay.listening.transcript[0].text, before)
  assert.deepEqual(apply(speaker).listening.transcript, [{ ...replay.listening.transcript[0], text: after }])
  const numbered = after.replace('M: Hello.', 'Speaker 12: Hello.')
  assert.equal(apply({ ...speaker, after: numbered }).listening.transcript[0].text, numbered)
  assert.equal(apply({ ...speaker, after: after.replace(' Is it broken?', '\nW: Is it broken?') })
    .listening.transcript[0].text.split('\n').length, 4)

  for (const [changes, error] of [
    [{ before: source }, /before does not match/],
    [{ audioSha256: evidence.sha256 }, /playback hash/],
    [{ segmentId: 'listening-text-2' }, /before does not match/],
    [{ endSeconds: 31 }, /outside the reviewed occurrence/],
    [{ start: 1 }, /anchor or evidence/],
    [{ evidence: { ...evidence, path: '../reviewed.json' } }, /anchor or evidence/],
    [{ after: after.replace('broken', 'damaged') }, /only speaker labels/],
    [{ after: after.replace('Can you help? Is it broken?', 'Is it broken? Can you help?') }, /only speaker labels/],
    [{ after: after.replace('help? Is', 'help?\nIs') }, /only speaker labels/],
    [{ after: after.replace('M: Hello.', 'Hello.') }, /only speaker labels/],
    [{ after: after.replace("I didn't", "I  didn't") }, /only speaker labels/],
    [{ after: after.replace('M: Hello.', 'W:Hello.') }, /single space after the colon/],
    [{ after: after.replace('M: Hello.', 'W:\tHello.') }, /single space after the colon/],
    [{ after: after.replaceAll('\n', '\r\n') }, /single space after the colon/],
    [{ after: after.replace('M: Hello.', 'Woman: Hello.') }, /supported labels/],
    [{ after: after.replace('M: Hello.', 'M1: Hello.') }, /supported labels/],
    [{ endSeconds: 12, after: before.replace('W: I', 'M: I') }, /cover the entire reviewed occurrence/],
  ]) {
    assert.throws(() => apply({ ...speaker, ...changes }), error)
  }
  assert.throws(() => apply(speaker, speaker), /duplicate listening speaker edit/)
  const crossing = { ...wordEdit, start: source.indexOf('\nM: Is'), before: '\nM: ', after: ' ' }
  assert.throws(() => apply(speaker, crossing), /touches a speaker change/)
})

test('supported speaker labels yield the same speech words in spelling and segment review', () => {
  const text = 'M: Hello there.\nW: Yes please.\nSpeaker 12: Tell me more.'
  const words = ['hello', 'there', 'yes', 'please', 'tell', 'me', 'more']
  assert.deepEqual(listeningEditWords(text), words)
  assert.deepEqual(listeningSourceTurns(text).flat(), words)
})

test('speaker evidence covers the entire exact occurrence in both current review and sealed base', () => {
  const audioSha256 = `sha256:${'a'.repeat(64)}`
  const evidence = { path: 'listening-review-evidence/reviewed.json', sha256: `sha256:${'b'.repeat(64)}` }
  const occurrence = { startSeconds: 10, endSeconds: 30 }
  const edit = { scope: 'speaker', audioSha256, segmentId: 'listening-text-1',
    ...occurrence, occurrence, evidence }
  const review = { subject: { playbackAudioSha256: audioSha256 },
    evidence: [{ ...evidence, kind: 'asr_window', window: { startSeconds: 9, endSeconds: 31 } }],
    groups: [{ segmentId: edit.segmentId, decision: 'usable',
      occurrences: [{ ...occurrence, evidencePaths: [evidence.path] }] }] }
  const verify = (change, current = review, base = review) => verifyListeningEditOccurrences(
    Buffer.from(JSON.stringify({ listeningEdits: [{ ...edit, ...change }] })), current, () => base)
  verify()
  for (const change of [
    { audioSha256: evidence.sha256 },
    { occurrence: { ...occurrence, endSeconds: 31 } },
    { evidence: { ...evidence, sha256: audioSha256 } },
    { evidence: { ...evidence, path: 'listening-review-evidence/other.json' } },
    { startSeconds: 14, endSeconds: 19 },
  ]) assert.throws(() => verify(change), /match a reviewed occurrence/)
  const entry = review.evidence[0]
  for (const bad of [
    null,
    { ...review, evidence: [{ ...entry, kind: 'review_notes' }] },
    { ...review, evidence: [{ ...entry, window: { startSeconds: 15, endSeconds: 31 } }] },
    { ...review, evidence: [{ ...entry, window: { startSeconds: 9, endSeconds: 29 } }] },
    { ...review, evidence: [{ ...entry, sha256: audioSha256 }] },
    { ...review, groups: [{ ...review.groups[0], decision: 'review_required' }] },
  ]) {
    assert.throws(() => verify({}, bad, review), /match a reviewed occurrence/)
    assert.throws(() => verify({}, review, bad), /match a reviewed occurrence/)
  }
})

test('retained listening edits must overlap a matching reviewed occurrence within 50 ms', () => {
  const audioSha256 = `sha256:${'a'.repeat(64)}`
  const segmentId = 'text-1'
  const edit = { segmentId, audioSha256, startSeconds: 14, endSeconds: 19,
    occurrence: { startSeconds: 10, endSeconds: 30 } }
  const review = (startSeconds, endSeconds, id = segmentId, hash = audioSha256) => ({
    subject: { playbackAudioSha256: hash },
    groups: [{ segmentId: id, decision: 'usable', occurrences: [{ startSeconds, endSeconds }] }],
  })
  const verify = (entry, current, retained = true) =>
    verifyListeningEditOccurrences(Buffer.from(JSON.stringify({ listeningEdits: [entry] })), current, () => null, retained)
  const recut = review(14.05, 18.95)
  verify(edit, recut)
  for (const [label, entry, current, retained] of [
    ['new report', edit, recut, false],
    ['different audio', edit, review(14.05, 18.95, segmentId, `sha256:${'b'.repeat(64)}`)],
    ['different group', edit, review(14.05, 18.95, 'text-2')],
    ['touching without overlap', { ...edit, endSeconds: 14.02 }, review(14.02, 14.03)],
    ['over 50 ms outside', edit, review(14.051, 18.95)],
  ]) {
    assert.throws(() => verify(entry, current, retained), /match a reviewed occurrence/, label)
  }
  // An appended report keeps the retained check only for the base report's own edits.
  verify(edit, recut, entry => entry.segmentId === edit.segmentId && entry.startSeconds === edit.startSeconds)
  assert.throws(() => verify(edit, recut, () => false), /match a reviewed occurrence/)
})

test('whole-turn edits preserve named speakers and reject ambiguous speaker prefixes', () => {
  function apply(text, before, after = 'Where are you going?') {
    const { audio, evidence } = listeningInsertionFixture(text, null)
    const bytes = Buffer.from(JSON.stringify({ listening: { state: 'captured',
      transcript: [{ segmentId: evidence.segmentId, text }] } }))
    const report = { ...prepareSpellingReview(bytes), reviewedBy: 'import_agent', reviewedAt: '2026-11-20T00:00:00Z' }
    report.targets[0].decision = 'unchanged'
    report.listeningEdits = [{ scope: 'turn', turnIndex: 0, segmentId: evidence.segmentId, start: text.indexOf(before),
      before, after, audioSha256: audio.sha256, occurrence: evidence.occurrence, startSeconds: 14, endSeconds: 19,
      evidence: { apple: after, 'parakeet-v2': after }, reason: '整轮替换。' }]
    return applySpellingReview(bytes, Buffer.from(JSON.stringify(report)), audio).listening.transcript[0].text
  }

  const named = 'M: Where are you headed?\nMary: To the library.'
  assert.throws(() => apply(named, 'Where are you headed?\nMary: To the library.'), /complete original turn/)
  assert.equal(apply(named, 'Where are you headed?'), 'M: Where are you going?\nMary: To the library.')
  assert.deepEqual(listeningEditTurns(`${named}\nMary: It opens at nine.`).map(({ speaker }) => speaker), ['m', 'mary', 'mary'])

  const ambiguous = 'Where are you headed?\nvoice-2：To the library.'
  assert.throws(() => apply(`M: ${ambiguous}`, ambiguous), /unrecognized speaker label/)
  const first = 'Where are you headed?'
  for (const label of ['Mary:', 'M/W:']) {
    const combined = `${first} ${label} To the library.`
    assert.throws(() => apply(`M: ${combined}`, combined), /speaker label/)
    assert.throws(() => apply(`M: ${first}`, first, combined), /speaker label/)
  }
  for (const after of ['Where are you going?\n(Mary): To the library.',
    'Where are you going?\u2028To the library.', 'meet me: at six.', 'Meet me at 6: 00.', '']) {
    assert.throws(() => apply(`M: ${first}`, first, after), /one line with the same speaker label/)
  }
  assert.equal(apply(`(Mary): ${first}`, first, 'Meet me at 6:00.'), '(Mary): Meet me at 6:00.')
})

test('audio that says Well cannot assign it to either side of a speaker change', () => {
  const text = 'W: Tell me more.\nM: I can explain.'
  const heard = 'Tell me more. Well, I can explain.'
  for (const start of [text.indexOf('\n'), text.indexOf('I can')]) {
    assert.throws(() => applyListeningEditFixture(text, start, '', ' Well, ', heard), /speaker change/)
  }
  const spanning = 'more.\nM: I'
  for (const after of ['', 'more. Well, I']) {
    assert.throws(() => applyListeningEditFixture(text, text.indexOf(spanning), spanning, after, heard), /speaker change/)
  }
  const same = text.replace('\nM:', '\nW:')
  assert.equal(applyListeningEditFixture(same, same.indexOf('I can'), '', 'Well, ', heard),
    'W: Tell me more.\nW: Well, I can explain.')
})

test('uncertain source phrase survives an OCR line wrap', () => {
  assert.deepEqual(at('children’s desire\nof learning can be inspired',
    { quote: 'desire of learning', decision: 'uncertain' }), [11])
})

test('source context still pins a repeated uncertain phrase', () => {
  const text = 'desire of learning. Children’s desire\nof learning can be inspired.'
  assert.deepEqual(at(text,
    { quote: 'desire of learning', decision: 'uncertain', context: 'Children’s desire of learning can be inspired.' }), [31])
})

test('corrections retain exact source offsets and whole-word boundaries', () => {
  assert.deepEqual(at('a desire\nof learning', { quote: 'desire of learning', category: 'grammar' }), [])
  assert.deepEqual(at('minds mind mindless', { quote: 'mind', category: 'grammar' }), [6])
})

test('uncertain whitespace matching cannot change words or interpret regex syntax', () => {
  assert.deepEqual(at('desire to learn', { quote: 'desire of learning', decision: 'uncertain' }), [])
  assert.deepEqual(at('A+ (B)\nC', { quote: 'A+ (B) C', decision: 'uncertain' }), [0])
  assert.deepEqual(at('AAAA B\nC', { quote: 'A+ (B) C', decision: 'uncertain' }), [])
})

test('existing exact bindings are preserved when another target wraps the phrase', () => {
  const exact = { jsonPointer: '/exact', before: 'desire of learning' }
  const wrapped = { jsonPointer: '/wrapped', before: 'desire\nof learning' }
  assert.deepEqual(findSourceFlagTargets([exact, wrapped],
    { quote: 'desire of learning', decision: 'uncertain' }), [{ target: exact, at: [0] }])
})

// Exercise the real auto CLI and final admission together, with a minimal
// source workspace. Only short Heze/Zaozhuang excerpts are retained here.
function autoFixture(text, quote, after, run, category = 'spelling', policy = TEXT_REVIEW_POLICY, page) {
  // Outside the repository: a directory created and removed under the checkout breaks the
  // review build-identity watcher of checks running alongside (verify-review-subject-backfill).
  const dir = mkdtempSync(path.join(tmpdir(), 'eqb-spelling-flags-'))
  try {
    const materialization = { paperId: 'paper-spelling-test', documents: [], media: [],
      groups: [{ family: 'continuation-writing', blocks: [], questions: [],
        writingTask: { material: [text, text] } }] }
    const bytes = Buffer.from(JSON.stringify(materialization))
    const report = prepareSpellingReview(bytes, policy)
    const save = (name, value) => writeFileSync(path.join(dir, name), JSON.stringify(value))
    mkdirSync(path.join(dir, 'flags'))
    save('materialization.json', materialization)
    save('config.json', { paperId: materialization.paperId })
    save('universal-source-manifest.json', { schemaVersion: 'universal-nck1-source-manifest-v1',
      paperId: materialization.paperId, documents: [], materializationPath: 'materialization.json' })
    save('request.json', { paperId: materialization.paperId, materialization, report })
    save('flags/source.json', { flags: quote === undefined ? [] : [{ quote, after, category, reason: '原印拼写有误，更正完整词形。', ...(page ? { page } : {}) }] })
    const output = path.join(dir, 'review.json')
    const result = spawnSync(process.execPath, [
      fileURLToPath(new URL('./text-review-parts.mjs', import.meta.url)), 'auto',
      path.join(dir, 'request.json'), '--flags', path.join(dir, 'flags'),
      '--output', output, '--paper-dir', dir,
    ], { encoding: 'utf8' })
    run({ result, output, bytes })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

test('apostrophe typography survives auto and admission with exact original correction records', () => {
  const text = "😀 won’ t Grandma’ s you' re I ' ve else 's we ' ll he’ d I ' m don't."
  const after = '😀 won’t Grandma’s you’re I’ve else’s we’ll he’d I’m don’t.'
  autoFixture(text, undefined, undefined, ({ result, output, bytes }) => {
    assert.equal(result.status, 0, result.stderr)
    const review = JSON.parse(readFileSync(output))
    for (const target of review.targets) {
      assert.equal(target.decision, 'correct')
      assert.equal(target.corrections.length, 9)
      for (const correction of target.corrections) {
        assert.equal(correction.category, 'punctuation')
        assert.equal(correction.certainty, 'unambiguous')
        assert.match(correction.reason, /撇号/u)
        assert.equal(text.slice(correction.start, correction.start + correction.before.length), correction.before)
      }
    }
    assert.deepEqual(applySpellingReview(bytes, Buffer.from(JSON.stringify(review))).groups[0].writingTask.material,
      [after, after])
  })
})

test('apostrophe automation leaves other tokens and existing punctuation behavior byte-identical', () => {
  const unchanged = 'We won’t change Grandma’s text, ’90s, 7’ s, ’ s, x’ tree or x’ starter.'
  for (const [text, after] of [[unchanged, unchanged], ['word—word “ inside ”next  word', 'word – word “inside” next word']]) {
    autoFixture(text, undefined, undefined, ({ result, output, bytes }) => {
      assert.equal(result.status, 0, result.stderr)
      const reviewBytes = readFileSync(output)
      assert.deepEqual(applySpellingReview(bytes, reviewBytes).groups[0].writingTask.material, [after, after])
      if (text === unchanged) {
        assert.equal(JSON.parse(reviewBytes).targets[0].decision, 'unchanged')
        assert.equal(JSON.stringify(applySpellingReview(bytes, reviewBytes)), bytes.toString())
      }
    })
  }
})

test('retained punctuation reports replay byte-identically without adopting new apostrophe typography', () => {
  const bytes = Buffer.from(JSON.stringify({ groups: [{ questions: [{ stem: "Don't—worry." }] }] }))
  const report = prepareSpellingReview(bytes, TEXT_REVIEW_POLICY)
  report.reviewedBy = 'import_agent'
  report.reviewedAt = '2026-10-24T00:00:00Z'
  Object.assign(report.targets[0], { decision: 'correct', corrections: [
    { start: 0, before: "Don't—worry", after: "Don't – worry", category: 'punctuation',
      certainty: 'unambiguous', reason: '只规范英文破折号。' },
  ] })
  assert.equal(applySpellingReview(bytes, Buffer.from(JSON.stringify(report))).groups[0].questions[0].stem,
    "Don't – worry.")
})

test('apostrophe boundaries preserve quoted letters and possessives before hyphenated words', () => {
  const text = "The letter 's' is silent. I bought the boys' T-shirts. boys' sake; rock 'n' roll; didn ’ t."
  const after = text.replace('didn ’ t', 'didn’t')
  autoFixture(text, undefined, undefined, ({ result, output, bytes }) => {
    assert.equal(result.status, 0, result.stderr)
    const reviewBytes = readFileSync(output)
    assert.deepEqual(applySpellingReview(bytes, reviewBytes).groups[0].writingTask.material, [after, after])
    for (const target of JSON.parse(reviewBytes).targets) {
      assert.equal(target.corrections.length, 1)
      assert.equal(target.corrections[0].before, 'n ’ t')
    }
  })
})

test('apostrophe admission rejects a truncated suffix boundary in the full source target', () => {
  const bytes = Buffer.from(JSON.stringify({ groups: [{ questions: [{ stem: "A word 'stable' appears here." }] }] }))
  const report = prepareSpellingReview(bytes, TEXT_REVIEW_POLICY)
  report.reviewedBy = 'import_agent'
  report.reviewedAt = '2026-10-24T00:00:00Z'
  Object.assign(report.targets[0], { decision: 'correct', corrections: [
    { start: 5, before: "d 's", after: 'd’s', category: 'punctuation',
      certainty: 'unambiguous', reason: '伪造截短的后缀边界。' },
  ] })
  assert.throws(() => applySpellingReview(bytes, Buffer.from(JSON.stringify(report))), /only exact/)
})

test('terminal possessive source flags survive auto and admission for spelling and grammar', () => {
  for (const apostrophe of ["'", '’']) for (const category of ['spelling', 'grammar']) {
    const quote = `second${apostrophe}s`, after = `seconds${apostrophe}`
    autoFixture(`Two ${quote} silence.`, quote, after, ({ result, output, bytes }) => {
      assert.equal(result.status, 0, result.stderr)
      const reviewed = applySpellingReview(bytes, readFileSync(output))
      assert.deepEqual(reviewed.groups[0].writingTask.material, Array(2).fill(`Two ${after} silence.`))
    }, category)
  }
})

test('compound source flags survive auto and final validation with duplicate targets synchronized', () => {
  for (const [text, quote, after] of [
    ['eatables like lemon-favoured chocolates', 'lemon-favoured', 'lemon-flavoured'],
    ['near Moscow, 7-year-year-old Filonenko Rodion', '7-year-year-old', '7-year-old'],
    ['😀 Their fanily.', 'fanily', 'family'],
    ['We dont know.', 'dont', "don't"],
    ['We dont know.', 'dont', 'don’t'],
    ['That is its purpose.', 'its', "it's"],
    ['That is its purpose.', 'its', 'it’s'],
    ["Their fanily's home.", "fanily's", "family's"],
    ['Their fanily’s home.', 'fanily’s', 'family’s'],
    ['fanily', 'fanily', 'family’s'],
    ["Don't worry.", "Don't", 'Dont'],
    ['Don’t worry.', 'Don’t', 'Dont'],
  ]) {
    autoFixture(text, quote, after, ({ result, output, bytes }) => {
      assert.equal(result.status, 0, result.stderr)
      const reviewBytes = readFileSync(output)
      const reviewed = JSON.parse(reviewBytes)
      for (const target of reviewed.targets) {
        assert.equal(target.corrections[0].start, text.indexOf(quote))
        assert.equal(target.corrections[0].before, quote)
      }
      assert.deepEqual(applySpellingReview(bytes, reviewBytes).groups[0].writingTask.material,
        [text.replace(quote, after), text.replace(quote, after)])
    })
  }
})

test('auto rejects partial tokens, changed or added or removed digits and non-token marks', () => {
  for (const [text, quote, after] of [
    ['lemon-favoured', 'favoured', 'flavoured'],
    ['mindless', 'mind', 'mend'],
    ['7-year-old', '7-year-old', '8-year-old'],
    ['7-year-old', '7-year-old', 'year-old'],
    ['year-old', 'year-old', '7-year-old'],
    ['07-year-old', '07-year-old', '7-year-old'],
    ['7-year-old', '7-year-old', '7-year-8-old'],
    ['fanily', 'fanily', 'family!'],
  ]) {
    autoFixture(text, quote, after, ({ result, output }) => {
      assert.equal(result.status, 1, `${quote} → ${after}: ${result.stderr}`)
      assert.match(result.stderr, /not found in any target|one whole spelling token/)
      assert.equal(existsSync(output), false)
    })
  }
})

test('compound corrections still cannot cross source emphasis', () => {
  const before = 'lemon-favoured'
  const correction = { start: 0, before, after: 'lemon-flavoured' }
  assert.throws(() => mapSourceEmphasisEdits(before,
    [{ start: 6, end: before.length, marks: ['underline'] }], [correction]), /crosses a mark boundary/)
})

test('source_mark accepts circulated-source fixes through auto and v3/v4 admission', () => {
  for (const [before, after] of [
    ['Sometimes.students', 'Sometimes, students'], ['mother-in -law', 'mother-in-law'],
    ['snow—covered', 'snow-covered'], ['Seniors£', 'Seniors £'], ['Children£', 'Children £'],
    ['Children £5. Seniors £8', 'Children £5, Seniors £8'],
  ]) {
    autoFixture(`😀 ${before}20`, before, after, ({ result, output, bytes }) => {
      assert.equal(result.status, 0, result.stderr)
      const report = JSON.parse(readFileSync(output))
      for (const policy of [TEXT_REVIEW_POLICY, TEXT_REVIEW_POLICY_V4]) {
        report.schemaVersion = policy
        assert.deepEqual(applySpellingReview(bytes, Buffer.from(JSON.stringify(report))).groups[0].writingTask.material,
          Array(2).fill(`😀 ${after}20`))
      }
    }, 'source_mark')
  }
})

test('source_mark rejects letter/case drift, legacy policies and invalid evidence', () => {
  const before = 'Sometimes.students', after = 'Sometimes, students'
  const bytes = Buffer.from(JSON.stringify({ groups: [{ questions: [{ stem: before }] }] }))
  for (const [policy, edit] of [
    [SPELLING_REVIEW_POLICY, {}], [TEXT_REVIEW_POLICY_V2, {}],
    [TEXT_REVIEW_POLICY, { after: 'Sometimes, student' }],
    [TEXT_REVIEW_POLICY, { after: 'sometimes, students' }],
    [TEXT_REVIEW_POLICY, { reason: 'Fix punctuation' }],
    [TEXT_REVIEW_POLICY, { after: 'Sometimes,  students' }],
    [TEXT_REVIEW_POLICY, { after: 'Sometimes,\nstudents' }],
    [TEXT_REVIEW_POLICY, { after: `Sometimes,${' '.repeat(30)}students` }],
    [TEXT_REVIEW_POLICY, { start: 1 }], [TEXT_REVIEW_POLICY, { certainty: 'uncertain' }],
  ]) {
    const report = prepareSpellingReview(bytes, policy)
    report.reviewedBy = 'import_agent'
    report.reviewedAt = '2026-11-11T00:00:00Z'
    Object.assign(report.targets[0], { decision: 'correct', corrections: [
      { start: 0, before, after, category: 'source_mark', certainty: 'unambiguous', reason: '修正流传标点', ...edit },
    ] })
    assert.throws(() => applySpellingReview(bytes, Buffer.from(JSON.stringify(report))), /only exact/)
  }
})

test('a mark fix may take away the bracket misread after a signature, nothing else', () => {
  const line = '/groups/7/blocks/6/content/0/text'
  const removal = (text, before, { pointer = line, after = before.slice(0, -1), start = text.lastIndexOf(before) } = {}) =>
    isStrayBracketRemoval({ jsonPointer: pointer, before: text }, { start, before, after })
  assert.equal(removal('Li Hua)', 'Hua)'), true)
  assert.equal(removal('Li Hua)', 'Hua)', { pointer: '/groups/7/writingTask/givenSkeleton/2/text' }), true)
  for (const [text, before, options] of [
    ['(Li Hua)', 'Hua)'], ['Yours (Li Hua)', 'Hua)'], ['ii) The second rule', 'ii)'], ['AB) word', 'AB)'], ['A) word', 'A)'],
    ['one) two)', 'two)'], ['Li Hua) wrote', 'Hua)'], ['Li Hua)', 'Hua)', { after: 'Hu' }], ['Li Hua)', 'Hua)', { start: 0 }],
    // The partner may stand in an earlier run; answers, essays and recordings are never touched.
    ['Li Hua)', 'Hua)', { pointer: '/groups/7/blocks/6/content/2/text' }], ['Li Hua)', 'Hua)', { pointer: '/answers/0/value' }],
    ['Li Hua)', 'Hua)', { pointer: '/listening/transcript/0/text' }], ['Li Hua)', 'Hua)', { pointer: '/groups/7/writingTask/officialModelAnswer' }],
  ]) assert.equal(removal(text, before, options), false, text)
})

test('a closing bracket standing alone in a sentence may go; one with a partner, a label or a blank stays', () => {
  const removal = (text, before, { pointer = '/groups/8/blocks/4/content/0/text', after = before.slice(0, -2), start = text.lastIndexOf(before) } = {}) =>
    isLoneBracketRemoval({ jsonPointer: pointer, before: text }, { start, before, after })
  const printed = 'His finger traced (追踪) the lines. They sat in the same corner ） — the one by the window.'
  assert.equal(removal(printed, 'corner ）'), true)
  assert.equal(removal(printed, 'corner ）', { pointer: '/groups/8/writingTask/material/3' }), true)
  for (const [text, before, options] of [
    ['They sat (in the same corner ) — the one', 'corner )'], ['They sat （in [the] same corner ） — the one', 'corner ）'],
    ['He chose the ( ) one', '( )'], ['He chose A ) word', 'A )'], ['Part two ) word', 'two )'], ['They read the 【note here ) and more', 'here )'], ['They read the ［note here ) and more', 'here )'], ['two ) word', 'two )'],
    ['They sat in the corner ）— the one', 'corner ）'], ['They sat in the corner ）', 'corner ）'], ['They sat in the corner） — the one', 'corner）'],
    [printed, 'corner ）', { after: 'corners' }], [printed, 'corner ）', { start: 3 }],
    [printed, 'corner ）', { pointer: '/groups/8/blocks/4/content/2/text' }], [printed, 'corner ）', { pointer: '/listening/transcript/0/text' }],
    [printed, 'corner ）', { pointer: '/groups/8/writingTask/officialModelAnswer' }], [printed, 'corner ）', { pointer: '/answers/0/value' }],
  ]) assert.equal(removal(text, before, options), false, text)
  const bytes = Buffer.from(JSON.stringify({ groups: [{ groupId: 'g', blocks: [{ kind: 'paragraph', content: [{ kind: 'text', text: printed }] }] }], answers: [] }))
  const report = prepareSpellingReview(bytes, TEXT_REVIEW_POLICY_V5)
  Object.assign(report, { reviewedBy: 'import_agent', reviewedAt: '2026-12-30T00:00:00Z' })
  Object.assign(report.targets.find(target => target.before === printed), { decision: 'correct',
    corrections: [{ start: printed.indexOf('corner'), before: 'corner ）', after: 'corner', category: 'source_mark', certainty: 'unambiguous', reason: '多印了一个右括号' }] })
  for (const target of report.targets) target.decision ||= 'unchanged'
  assert.match(JSON.stringify(applySpellingReview(bytes, Buffer.from(JSON.stringify(report)))), /same corner — the one/u)
})

test('a word split behind its bracket closes up, and only a Chinese gloss may change inside brackets (BUB-597)', () => {
  assert.equal(isSourceMarkCorrection('(wo) man’s', '(wo)man’s'), true)
  for (const [before, after] of [['(wo) man’s', '(wo)men’s'], ['(two) men', '(two)men'], ['(s) he (s) he', '(s)he (s)he'], ['A (wo) man', 'A(wo)man']]) assert.equal(isSourceMarkCorrection(before, after), false, before)
  assert.equal(isOwnerEdit('venue（宴会）', 'venue（场地）'), true)
  for (const [before, after] of [['venue（宴会）', 'hall（场地）'], ['venue（宴会）', 'venue(场地)'], ['venue（宴会）', 'venue（place）'], ['venue（宴会）', 'venue'], ['（宴会）', '（场地）'], ['57（宴会）', '58（场地）']]) assert.equal(isOwnerEdit(before, after), false, `${before} ${after}`)
})

test('a line with no English is listed in a review only while it is corrected (BUB-597)', () => {
  const material = { groups: [{ groupId: 'g', blocks: ['Write to Chris.', '（2）询求建议。', '注意：'].map(text => ({ kind: 'paragraph', content: [{ kind: 'text', text }] })) }], answers: [] }
  const bytes = Buffer.from(JSON.stringify(material)), at = '/groups/0/blocks/1/content/0/text'
  const sealed = { ...prepareSpellingReview(bytes, TEXT_REVIEW_POLICY_V5), reviewedBy: 'import_agent', reviewedAt: '2026-12-30T00:00:00Z' }
  for (const target of sealed.targets) target.decision = 'unchanged'
  assert.equal(sealed.targets.length, 1)
  const report = coverChineseLine(sealed, material, at)
  assert.equal(coverChineseLine(sealed, material, '/groups/0/blocks/9/content/0/text'), null)
  assert.equal(coverChineseLine(sealed, material, '/groups/0/blocks/0/content/0/text'), null)
  assert.throws(() => applySpellingReview(bytes, Buffer.from(JSON.stringify(report))), /incomplete coverage/)
  Object.assign(report.targets.find(({ jsonPointer }) => jsonPointer === at), { decision: 'correct',
    corrections: [{ start: 3, before: '询求', after: '寻求', category: 'owner_edit', certainty: 'unambiguous', reason: '同音错字', ownerRef: '合成依据' }] })
  assert.deepEqual(applySpellingReview(bytes, Buffer.from(JSON.stringify(report))).groups[0].blocks.map(({ content }) => content[0].text), ['Write to Chris.', '（2）寻求建议。', '注意：'])
})

test('the bracket misread after a signature leaves the sealed review only there', () => {
  const material = { groups: [{ groupId: 'g', blocks: [{ kind: 'paragraph', content: [{ kind: 'text', text: 'Li Hua)' }, { kind: 'text', text: 'Li Hua)' }] }] }], answers: [{ questionId: 'q', value: 'Li Hua)' }] }
  const bytes = Buffer.from(JSON.stringify(material))
  const apply = pointer => {
    const report = prepareSpellingReview(bytes, TEXT_REVIEW_POLICY_V5)
    report.reviewedBy = 'import_agent'
    report.reviewedAt = '2026-12-24T00:00:00Z'
    for (const target of report.targets) Object.assign(target, target.jsonPointer !== pointer ? { decision: 'unchanged' } : { decision: 'correct',
      corrections: [{ start: 3, before: 'Hua)', after: 'Hua', category: 'source_mark', certainty: 'unambiguous', reason: '原卷落款没有括号' }] })
    return applySpellingReview(bytes, Buffer.from(JSON.stringify(report)))
  }
  assert.equal(apply('/groups/0/blocks/0/content/0/text').groups[0].blocks[0].content[0].text, 'Li Hua')
  assert.throws(() => apply('/groups/0/blocks/0/content/1/text'), /only exact/)
  assert.throws(() => apply('/answers/0/value'), /only exact/)
})

test('source_mark keeps numeric values, blanks and bracketed labels intact', () => {
  for (const [before, after] of [
    ['costs £5.20 now', 'costs £520 now'], ['about 5,000 people', 'about 5000 people'],
    ['at 10:30 am', 'at 1030 am'], ['word ___ here', 'word __ here'], ['word ___ here', 'word here'],
    ['(A) word', 'A word'], ['.', ','],
  ]) assert.equal(isSourceMarkCorrection(before, after), false, before)
  assert.equal(isSourceMarkCorrection('Children £5. Seniors', 'Children £5, Seniors'), true)
  assert.equal(isSourceMarkCorrection('Fill ___ with', 'Fill with ___'), false)
  assert.equal(isSourceMarkCorrection('It was -5°C.', 'It was 5°C.'), false)
  assert.equal(isSourceMarkCorrection('Save 50% today.', 'Save 50 today.'), false)
  assert.equal(isSourceMarkCorrection('costs£5 each', 'costs 5 each'), false)
  assert.equal(isSourceMarkCorrection('Children£20', 'Children £20'), true)
  // A comma before four digits is a date separator, not a thousands group.
  assert.equal(isSourceMarkCorrection('June 1,1989 in', 'June 1, 1989 in'), true)
  assert.equal(isSourceMarkCorrection('about 1,198 people', 'about 1, 198 people'), false)
  // A clock time closes up around its colon; the hour and the minutes stay (BUB-679).
  assert.equal(isSourceMarkCorrection('At 8 : 30', 'At 8:30'), true)
  assert.equal(isSourceMarkCorrection('At 8 : 30', 'At 8:3 0'), false)
  assert.equal(isSourceMarkCorrection('At 8: 30', 'At 830'), false)
  assert.equal(isSourceMarkCorrection('score 8: 300', 'score 8:300'), false)
  // So do a price, a share and hours of opening, with or without a word beside them; the value stays.
  for (const [before, after, admitted] of [
    ['$ 60.', '$60.', true], ['costs $ 300 a', 'costs $300 a', true], ['20 % off', '20% off', true], ['9: 00-17: 10.', '9:00-17:10.', true],
    ['$ 60.', '$600.', false], ['$ 60.', '60.', false], ['$ 60', '£60', false], ['200, 100', '200,100', false],
    // A bracket gets the space before it and nothing else.
    ['Reality(AR)', 'Reality (AR)', true], ['Reality(AR', 'Reality (AR', true], ['Reality(AR)', 'Reality AR', false], ['Reality(AR)', 'Reality ( AR)', false],
    ['word ___(see) it', 'word ___ (see) it', false],
  ]) assert.equal(isSourceMarkCorrection(before, after), admitted, `${before} → ${after}`)
  // What sealed reviews already hold stays admissible.
  assert.equal(isSourceMarkCorrection('At 8 : 30', 'At 8 – 30'), true)
  assert.equal(isSourceMarkCorrection('in 2018,2020 we', 'in 2018–2020 we'), false)
  assert.equal(isSourceMarkCorrection('in 2018,2020 we', 'in 2018, 2020 we'), false)
  assert.equal(isSourceMarkCorrection('on 1,1989 we', 'on 1, 1989 we'), false)
  assert.equal(isSourceMarkCorrection('June 1,1989 in', 'June 1–1989 in'), false)
})

test('source_mark rechecks numeric values on the whole corrected target', () => {
  const text = 'Children £5.20 each'
  const bytes = Buffer.from(JSON.stringify({ groups: [{ questions: [{ stem: text }] }] }))
  const report = prepareSpellingReview(bytes, TEXT_REVIEW_POLICY)
  report.reviewedBy = 'import_agent'
  report.reviewedAt = '2026-11-11T00:00:00Z'
  Object.assign(report.targets[0], { decision: 'correct', corrections: [
    { start: 0, before: 'Children £5.', after: 'Children £5', category: 'source_mark', certainty: 'unambiguous', reason: '修正流传标点' },
  ] })
  assert.throws(() => applySpellingReview(bytes, Buffer.from(JSON.stringify(report))), /numeric value/)
})

test('source_mark keeps an enclosing underline aligned at UTF-16 offsets', () => {
  const before = 'Sometimes.students', after = 'Sometimes, students'
  const text = `😀 ${before} end`
  const mapped = mapSourceEmphasisEdits(text, [{ start: 3, end: 3 + before.length, marks: ['underline'] }],
    [{ start: 3, before, after, category: 'source_mark' }])
  assert.equal(mapped.text, `😀 ${after} end`)
  assert.deepEqual(mapped.ranges, [{ start: 3, end: 3 + after.length, marks: ['underline'] }])
  assert.equal(mapped.text.slice(mapped.ranges[0].start, mapped.ranges[0].end), after)
})

test('v5 auto corrects golden quotes, apostrophes and hyphen dashes, keeping original text and reason', () => {
  const text = 'He said, "It\'s the dogs\' ability - not luck." 5\'6" tall, pages 10-12.'
  const after = 'He said, “It’s the dogs’ ability – not luck.” 5\'6" tall, pages 10-12.'
  autoFixture(text, undefined, undefined, ({ result, output, bytes }) => {
    assert.equal(result.status, 0, result.stderr)
    const review = JSON.parse(readFileSync(output))
    const golden = review.targets[0].corrections.filter((correction) => correction.category === 'golden_typography')
    assert.deepEqual(golden.map((correction) => [correction.before, correction.after]),
      [['"', '“'], ["'", '’'], [' - ', ' – '], ['"', '”']])
    for (const correction of golden) assert.match(correction.reason, /金样/u)
    assert.deepEqual(applySpellingReview(bytes, Buffer.from(JSON.stringify(review))).groups[0].writingTask.material, [after, after])
  }, 'spelling', TEXT_REVIEW_POLICY_V5)
})

test('golden_typography is admitted only as the exact code proposal and only under v5', () => {
  const before = 'the word "home" here'
  const bytes = Buffer.from(JSON.stringify({ groups: [{ questions: [{ stem: before }] }] }))
  const edit = { start: 9, before: '"', after: '“', category: 'golden_typography', certainty: 'unambiguous',
    reason: '直双引号按金样改为开引号 “（后接文字）。' }
  const review = (policy, change = {}) => {
    const report = prepareSpellingReview(bytes, policy)
    report.reviewedBy = 'import_agent'
    report.reviewedAt = '2026-12-08T00:00:00Z'
    Object.assign(report.targets[0], { decision: 'correct', corrections: [{ ...edit, ...change }] })
    return Buffer.from(JSON.stringify(report))
  }
  assert.equal(applySpellingReview(bytes, review(TEXT_REVIEW_POLICY_V5)).groups[0].questions[0].stem, 'the word “home" here')
  for (const [policy, change] of [
    [TEXT_REVIEW_POLICY_V4, {}], [TEXT_REVIEW_POLICY, {}],
    [TEXT_REVIEW_POLICY_V5, { after: '”' }], [TEXT_REVIEW_POLICY_V5, { start: 14 }],
    [TEXT_REVIEW_POLICY_V5, { reason: '改引号' }], [TEXT_REVIEW_POLICY_V5, { before: '"h', after: '“h' }],
  ]) assert.throws(() => applySpellingReview(bytes, review(policy, change)), /only exact/, `${policy} ${JSON.stringify(change)}`)
})

test('an answer-page flag with no reviewable target only warns; a question-page one still fails', () => {
  for (const [page, status] of [['official-answers-2-p01', 0], ['question-source-1-p02', 1]]) {
    autoFixture('A plain sentence.', 'recieve', 'receive', ({ result, output }) => {
      assert.equal(result.status, status, result.stderr)
      if (status === 0) {
        assert.match(result.stderr, /答案页 flag/u)
        assert.equal(JSON.parse(readFileSync(output)).targets[0].decision, 'unchanged')
      }
    }, 'spelling', TEXT_REVIEW_POLICY, page)
  }
})

test('a transcript printed with turn lines but no labels may gain labels on exactly those lines', () => {
  const source = 'Are you coming?\nNo, I am busy. Sorry.'
  const bytes = Buffer.from(JSON.stringify({ listening: { state: 'captured',
    transcript: [{ segmentId: 'listening-text-1', questionNumbers: [1], text: source }] } }))
  const report = { ...prepareSpellingReview(bytes), reviewedBy: 'import_agent', reviewedAt: '2026-12-10T00:00:00Z' }
  report.targets[0].decision = 'unchanged'
  const audio = { sha256: `sha256:${'a'.repeat(64)}`, durationSeconds: 60 }
  const speaker = { segmentId: 'listening-text-1', audioSha256: audio.sha256, occurrence: { startSeconds: 10, endSeconds: 30 },
    startSeconds: 10, endSeconds: 30, scope: 'speaker', start: 0, before: source,
    evidence: { path: 'listening-review-evidence/reviewed.json', sha256: `sha256:${'b'.repeat(64)}` }, reason: '按录音音高标说话人。' }
  const apply = after => applySpellingReview(bytes, Buffer.from(JSON.stringify({ ...report, listeningEdits: [{ ...speaker, after }] })), audio)
  assert.equal(apply('M: Are you coming?\nW: No, I am busy. Sorry.').listening.transcript[0].text, 'M: Are you coming?\nW: No, I am busy. Sorry.')
  assert.equal(apply('M: Are you coming?\nW: No, I am busy.\nM: Sorry.').listening.transcript[0].text.split('\n').length, 3)
  assert.throws(() => apply('M: Are you coming?\nW: No, I am busy.\nSorry.'), /only speaker labels/)
  assert.throws(() => apply('M: Are you coming?\nW: No, I was busy. Sorry.'), /only speaker labels/)
})

test('a speaker label printed inside a line can be given its own line, and nothing else changes (BUB-682)', () => {
  const source = 'W: Would you like to see them?\nW: Yes, sure. M: Here I am. And here.'
  const bytes = Buffer.from(JSON.stringify({ listening: { state: 'captured',
    transcript: [{ segmentId: 'listening-text-1', questionNumbers: [1], text: source }] } }))
  const report = { ...prepareSpellingReview(bytes), reviewedBy: 'import_agent', reviewedAt: '2026-12-10T00:00:00Z' }
  report.targets.forEach(target => { target.decision = 'unchanged' })
  const audio = { sha256: `sha256:${'a'.repeat(64)}`, durationSeconds: 60 }
  const speaker = { segmentId: 'listening-text-1', audioSha256: audio.sha256, occurrence: { startSeconds: 10, endSeconds: 30 },
    startSeconds: 10, endSeconds: 30, scope: 'speaker', start: 0, before: source,
    evidence: { path: 'listening-review-evidence/reviewed.json', sha256: `sha256:${'b'.repeat(64)}` }, reason: '标签挤在行中间。' }
  const apply = after => applySpellingReview(bytes, Buffer.from(JSON.stringify({ ...report, listeningEdits: [{ ...speaker, after }] })), audio)
    .listening.transcript[0].text
  const fixed = 'W: Would you like to see them?\nW: Yes, sure.\nM: Here I am. And here.'
  assert.equal(apply(fixed), fixed)
  assert.throws(() => apply(fixed.replace('M: ', '')), /only speaker labels|supported labels/)
  assert.throws(() => apply(fixed.replace('here.', 'there.')), /only speaker labels/)
  assert.throws(() => apply(source.replace(' M: ', ' ')), /only speaker labels/)
  assert.throws(() => apply(source.replace('Yes, sure. M: ', 'Yes,\nM: sure. ')), /only speaker labels/)
  assert.throws(() => apply(fixed.replace('\nM: ', '\nW: ')), /only speaker labels/)
})

test('speaker labels stranded above the words go back to their lines in order, and nothing else changes (BUB-749)', () => {
  const apply = (source, after) => {
    const bytes = Buffer.from(JSON.stringify({ listening: { state: 'captured',
      transcript: [{ segmentId: 'listening-text-1', questionNumbers: [1], text: source }] } }))
    const report = { ...prepareSpellingReview(bytes), reviewedBy: 'import_agent', reviewedAt: '2026-12-10T00:00:00Z' }
    report.targets.forEach(target => { target.decision = 'unchanged' })
    const audio = { sha256: `sha256:${'a'.repeat(64)}`, durationSeconds: 60 }
    return applySpellingReview(bytes, Buffer.from(JSON.stringify({ ...report, listeningEdits: [{ segmentId: 'listening-text-1',
      audioSha256: audio.sha256, occurrence: { startSeconds: 10, endSeconds: 30 }, startSeconds: 10, endSeconds: 30, scope: 'speaker', start: 0,
      before: source, after, evidence: { path: 'listening-review-evidence/reviewed.json', sha256: `sha256:${'b'.repeat(64)}` },
      reason: '标签单独成行，和话脱开了。' }] })), audio).listening.transcript[0].text
  }
  const source = 'M:\nW:\nWhat a great city!\nI like it, too.\nM: Sure.'
  const fixed = 'M: What a great city!\nW: I like it, too.\nM: Sure.'
  assert.equal(apply(source, fixed), fixed)
  assert.equal(apply('M:\nHello, everyone.', 'M: Hello, everyone.'), 'M: Hello, everyone.')
  for (const wrong of [fixed.replace('M: What', 'W: What').replace('W: I', 'M: I'), fixed.replace('great', 'fine'), fixed.replace('\nM: Sure', ' Sure')]) {
    assert.throws(() => apply(source, wrong), /only speaker labels|supported labels/)
  }
  // Two labels and one line of words: nobody can tell whose it is.
  assert.throws(() => apply('M:\nW:\nWhat a great city!', 'M: What a great city!'), /speaker labels|supported labels/)
})

test('whisper-turbo and whisper-large-v3 count as one witness for a listening edit (BUB-682)', () => {
  const text = 'I will meet you at the old station today.'
  const bytes = Buffer.from(JSON.stringify({ listening: { state: 'captured', transcript: [{ segmentId: 'listening-text-1', questionNumbers: [1], text }] } }))
  const report = { ...prepareSpellingReview(bytes), reviewedBy: 'import_agent', reviewedAt: '2026-12-10T00:00:00Z' }
  report.targets.forEach(target => { target.decision = 'unchanged' })
  const audio = { sha256: `sha256:${'a'.repeat(64)}`, durationSeconds: 60 }
  const heard = text.replace('old', 'cold')
  const edit = { segmentId: 'listening-text-1', audioSha256: audio.sha256, occurrence: { startSeconds: 10, endSeconds: 30 },
    startSeconds: 12, endSeconds: 20, start: text.indexOf('old'), before: 'old', after: 'cold', reason: '按录音改。' }
  const turn = { ...edit, scope: 'turn', turnIndex: 0, start: 0, before: text, after: heard }
  const apply = (item, engines) => applySpellingReview(bytes, Buffer.from(JSON.stringify({ ...report,
    listeningEdits: [{ ...item, evidence: Object.fromEntries(engines.map(engine => [engine, heard])) }] })), audio).listening.transcript[0].text
  for (const item of [edit, turn]) {
    assert.throws(() => apply(item, ['whisper-turbo', 'whisper-large-v3']), /two engines/)
    assert.equal(apply(item, ['whisper-large-v3', 'parakeet-v2']), heard)
    assert.equal(apply(item, ['whisper-turbo', 'parakeet-v2']), heard)
  }
})

test('owner_edit fixes a wrongly printed stretch only with the approval, never blanks, answer keys or half a word (BUB-612)', () => {
  const text = 'In the 21th century, __41__ the rapid growth AI. Perez said, 21.'
  const bytes = Buffer.from(JSON.stringify({ groups: [{ blocks: [{ text }] }], answers: [{ questionId: 'q1', value: 'growth AI' }] }))
  const apply = (change = {}, at = 0, schemaVersion = TEXT_REVIEW_POLICY_V5) => {
    const report = { ...prepareSpellingReview(bytes, schemaVersion), reviewedBy: 'import_agent', reviewedAt: '2026-12-23T00:00:00Z' }
    for (const target of report.targets) target.decision = 'unchanged'
    const correction = { before: 'growth AI', after: 'growth of AI', category: 'owner_edit', certainty: 'unambiguous', reason: '原卷漏印 of', ownerRef: 'cmsg_x', ...change }
    const target = report.targets[at]
    Object.assign(target, { decision: 'correct', corrections: [{ start: target.before.indexOf(correction.before), ...correction }] })
    return applySpellingReview(bytes, Buffer.from(JSON.stringify(report))).groups[0].blocks[0].text
  }
  assert.equal(apply(), text.replace('growth AI', 'growth of AI'))
  assert.equal(apply({ before: '21th', after: '21st' }), text.replace('21th', '21st'))
  assert.equal(apply({ before: 'Perez said, 21.', after: 'Perez, 21, said.' }), text.replace('Perez said, 21.', 'Perez, 21, said.'))
  for (const change of [{ ownerRef: ' ' }, { ownerRef: undefined }, { reason: 'typo' }, { before: '__41__', after: '__42__' }, { before: 'grow', after: 'slow' },
    { after: ' ' }, { after: 'growth of AI ' }, { after: 'x'.repeat(61) }, { category: 'spelling' }]) assert.throws(() => apply(change), /Spelling review/, JSON.stringify(change))
  assert.throws(() => apply({}, 1), /owner_edit/)
  assert.throws(() => apply({}, 0, TEXT_REVIEW_POLICY_V4))
  const spoken = Buffer.from(JSON.stringify({ listening: { state: 'captured', transcript: [{ segmentId: 's', text: 'M: Hello there.\nW: Hi to you.' }] } }))
  const listen = (before, after) => {
    const report = { ...prepareSpellingReview(spoken, TEXT_REVIEW_POLICY_V5), reviewedBy: 'import_agent', reviewedAt: '2026-12-23T00:00:00Z' }
    const [target] = report.targets
    Object.assign(target, { decision: 'correct', corrections: [{ start: target.before.indexOf(before), before, after, category: 'owner_edit', certainty: 'unambiguous', reason: '原卷印错', ownerRef: 'cmsg_x' }] })
    return applySpellingReview(spoken, Buffer.from(JSON.stringify(report))).listening.transcript[0].text
  }
  assert.equal(listen('Hi to you', 'Hi, all'), 'M: Hello there.\nW: Hi, all.')
  assert.throws(() => listen('M: Hello', 'W: Hello'), /owner_edit/)
  // A printed model essay that misquotes its own chart (BUB-655).
  const essay = Buffer.from(JSON.stringify({ groups: [{ writingTask: { officialModelAnswer: 'They take up 60% and\n45% respectively.' } }] }))
  const write = change => {
    const report = { ...prepareSpellingReview(essay, TEXT_REVIEW_POLICY_V5), reviewedBy: 'import_agent', reviewedAt: '2026-12-24T00:00:00Z' }
    const correction = { before: '45%', after: '55%', category: 'owner_edit', certainty: 'unambiguous', reason: '题图是 55%', ownerRef: 'cmsg_x', ...change }
    Object.assign(report.targets[0], { decision: 'correct', corrections: [{ start: report.targets[0].before.indexOf(correction.before), ...correction }] })
    return applySpellingReview(essay, Buffer.from(JSON.stringify(report))).groups[0].writingTask.officialModelAnswer
  }
  assert.equal(write(), 'They take up 60% and\n55% respectively.')
  for (const change of [{ ownerRef: '' }, { before: '5%', after: '6%' }, { category: 'spelling' }]) assert.throws(() => write(change), /Spelling review/, JSON.stringify(change))
  // The answer PDF and the lecture print the corrected paragraph.
  const printed = { sourceReferences: { groups: [{ groupId: 'g', essays: { entries: [{ paragraphs: [{ paragraphId: 'p', text: 'They take up 60% and 45% respectively.' }] }] } }] },
    materialization: { groups: [{ groupId: 'g', ...JSON.parse(essay).groups[0] }] },
    spellingReview: { targets: [{ jsonPointer: '/groups/0/writingTask/officialModelAnswer', corrections: [{ start: 21, before: '45%', after: '55%' }] }] } }
  assert.deepEqual(printedOfficialEssays({ ...printed, reviewed: reviewedEssays(printed) }), { g: 'They take up 60% and 55% respectively.' })
  const plan = detail => reviewedTextEdits(prepareSpellingReview(essay, TEXT_REVIEW_POLICY_V5), { detail: { jsonPointer: '/groups/0/writingTask/officialModelAnswer',
    context: '45% respectively', edits: [{ before: '45%', after: '55%' }], reason: '题图是 55%', ...detail } })
  assert.deepEqual(plan({ ownerRef: 'cmsg_x' }).edits.map(({ category, ownerRef }) => [category, ownerRef]), [['owner_edit', 'cmsg_x']])
  assert.match(plan({}).reason, /Owner 批准/)
  assert.ok(plan({ ownerRef: 'cmsg_x', jsonPointer: undefined }).reason)
})

// A paper, the text review run over it, and the list of print errors that feeds the review (BUB-754).
const printedSource = { documentId: 'q', page: 1, locator: 'p' }, plain = value => ({ kind: 'text', text: value }), underlined = value => ({ kind: 'text', text: value, marks: ['underline'] })
const printed = (...content) => ({ kind: 'paragraph', role: 'body', content: content.map(item => typeof item === 'string' ? plain(item) : item), source: printedSource })
const readingGroup = (blocks, { stem = 'Who?', options = ['form the boy', 'the girl'] } = {}) => ({ groupId: 'g:reading', family: 'reading', optionBank: [], blocks,
  questions: [{ questionId: 'q:21', canonicalNumber: 21, stem, source: printedSource, options: options.map((value, index) => ({ label: 'AB'[index], text: value, source: printedSource })) }] })
const grammarGroup = (word) => ({ groupId: 'g:grammar', family: 'grammar-fill', optionBank: [], blocks: [printed('A house ', { kind: 'blank_ref', blankId: 'b:56' }, ` (${word}) by hand.`)],
  questions: [{ questionId: 'q:56', canonicalNumber: 56, stem: '', source: printedSource, options: [], blankId: 'b:56', prompt: word }] })
function listWorkspace(groups, run) {
  const dir = mkdtempSync(path.join(tmpdir(), 'eqb-print-list-'))
  const save = (name, value) => writeFileSync(path.join(dir, name), JSON.stringify(value)), read = name => JSON.parse(readFileSync(path.join(dir, name), 'utf8'))
  let bytes, report, review = null, turn = 0
  const paper = {
    dir, save, read,
    draft(next) {
      paper.materialization = { paperId: 'paper-held-test', documents: [], media: [], answers: [{ questionId: 'q:21', canonicalNumber: 21, value: 'A' }, { questionId: 'q:56', canonicalNumber: 56, value: 'built' }], groups: next }
      paper.now = paper.materialization
      bytes = Buffer.from(JSON.stringify(paper.materialization))
      report = prepareSpellingReview(bytes, TEXT_REVIEW_POLICY_V5)
      save('materialization.json', paper.materialization)
      save('request.json', { paperId: 'paper-held-test', materialization: paper.materialization, report })
    },
    auto(...extra) {
      const output = path.join(dir, `review-${turn += 1}.json`)
      const result = spawnSync(process.execPath, [fileURLToPath(new URL('./text-review-parts.mjs', import.meta.url)), 'auto', path.join(dir, 'request.json'),
        '--flags', path.join(dir, 'flags'), '--output', output, '--paper-dir', dir, ...extra], { encoding: 'utf8' })
      assert.equal(result.status, 0, result.stderr)
      paper.warned = result.stderr
      review = JSON.parse(readFileSync(output, 'utf8'))
      return paper.now = applySpellingReview(bytes, readFileSync(output))
    },
    settle(proofReports = []) {
      const { unreadable } = advanceBlindSolve({ dir: path.join(dir, 'fast'), resultFile: path.join(dir, 'result.json'), materialization: paper.now, proofReports, review })
      save('flags/unreadable.json', { pages: [], flags: reviewFlags(unreadable) })
      return unreadable
    },
    // Writes verdicts and gives back the list as settled.
    judge(...verdicts) {
      save('fast/unreadable.json', { entries: verdicts.map((verdict, index) => ({ id: `e${index}`, reader: '校对', groupId: 'g:reading', section: 'reading', at: null, page: null, quote: 'q', problem: 'p', suggestion: 's', confidence: 'high',
        also: [], verdict: 'source_misprint', kind: '单复数', reason: '印错', origin: '没找到出处', owner: null, ownerRef: null, applied: null, ...verdict })) })
      return paper.settle()
    },
    body: () => paper.now.groups[0].blocks.map(({ content }) => content.map(item => item.text ?? '__').join('')),
  }
  try {
    mkdirSync(path.join(dir, 'flags'))
    mkdirSync(path.join(dir, 'fast'))
    save('config.json', { paperId: 'paper-held-test' })
    save('universal-source-manifest.json', { schemaVersion: 'universal-nck1-source-manifest-v1', paperId: 'paper-held-test', documents: [], materializationPath: 'materialization.json' })
    paper.draft(groups)
    return run(paper)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
const agreed = (now, fixed, more = {}) => ({ now, fixed, owner: '改', ownerRef: 'cmsg_1', ...more })
const stateOf = entries => entries.map(({ state }) => state)

test('proofreaders only report printed words: they reach the list, and come back into the text once the Owner agrees (BUB-754)', () => listWorkspace([
  readingGroup([printed('The boy improves form day to day, he is glad.'), printed('Every improves here is his.')], { stem: 'Who improves?' }),
  grammarGroup('biuld'),
  { groupId: 'g:writing', family: 'application-writing', questions: [], blocks: [printed('Write to your freind Peter.')],
    writingTask: { material: ['Write to your freind Peter.'], officialModelAnswer: 'Dear Peter, I am glade to write.' } }], paper => {
  const word = (quote, after, extra = {}) => ({ page: 'question-source-1-p02', quote, after, category: 'spelling', reason: '原印拼写有误。', ...extra })
  paper.save('flags/p02.json', { flags: [word('improves', 'improve', { context: 'boy improves' }), word('biuld', 'build'), word('freind', 'friend'), word('glade', 'glad')] })
  assert.match(JSON.stringify(paper.auto()), /boy improve form.*\(build\).*your friend.*your friend.*am glad to/u, 'papers begun earlier keep the direct way')
  const hold = ['--hold', path.join(paper.dir, 'held.json')]
  assert.deepEqual(paper.auto(...hold), paper.materialization)
  const held = paper.read('held.json')
  assert.deepEqual(held.map(({ pointer }) => pointer), ['/groups/0/blocks/0/content/0/text', '/groups/1/blocks/0/content/2/text', '/groups/2/blocks/0/content/0/text', '/groups/2/writingTask/officialModelAnswer'])
  assert.deepEqual(paper.settle(held).map(({ section, state }) => [section, state]), [['reading', 'open'], ['grammar-fill', 'open'], ['application-writing', 'open'], ['范文', 'open']])

  const list = paper.read('fast/unreadable.json').entries, judged = { verdict: 'source_misprint', kind: '单复数', reason: '印错', origin: '没找到出处' }
  const verdicts = [{ now: 'boy improves', fixed: 'boy improve' }, { now: '(biuld) by', fixed: '(build) by' }, { now: 'your freind', fixed: 'your friend' }, { now: 'am glade', fixed: 'am glad' }]
  list.forEach((entry, index) => Object.assign(entry, judged, verdicts[index]))
  const extra = (id, at, now, fixed, more = {}) => ({ ...list[0], id, at, now, fixed, also: [], ...more })
  list.push(extra('option', 'Q21.A', 'form', 'from'), extra('mark', null, 'day, he is', 'day. He is'), extra('level', null, 'is his', null, { verdict: 'author_level', reason: '出题人水平' }))
  const waiting = paper.judge(...list)
  assert.deepEqual(stateOf(waiting), ['waiting', 'waiting', 'waiting', 'waiting', 'waiting', 'to_fix', 'author_level'])
  assert.equal(waitingFirst(waiting).length, 5)
  assert.match(waitingLine(waiting[4]), /【选项】reading Q21\.A：form → from/u)
  paper.auto(...hold)
  assert.equal(paper.body()[0], 'The boy improves form day to day. He is glad.', 'only the mark until the Owner agrees')

  paper.judge(...paper.settle().map(entry => entry.state === 'waiting' ? { ...entry, owner: '都改', ownerRef: 'cmsg_1' } : entry))
  const [reading, grammar, writing] = paper.auto(...hold).groups
  assert.deepEqual([...paper.body(), reading.questions[0].stem, reading.questions[0].options[0].text],
    ['The boy improve form day to day. He is glad.', 'Every improves here is his.', 'Who improves?', 'from the boy'], 'each only in its own place')
  assert.deepEqual([grammar.blocks[0].content[2].text, grammar.questions[0].prompt], [' (build) by hand.', 'build'])
  assert.deepEqual([writing.blocks[0].content[0].text, writing.writingTask.material[0], writing.writingTask.officialModelAnswer], ['Write to your friend Peter.', 'Write to your friend Peter.', 'Dear Peter, I am glad to write.'])
  const done = paper.settle(), header = '卷\t哪里\t位置\t原卷印的\t改成或线上现在\t依据、外刊原文\t手滑还是水平\t怎么处理\t错误类型'
  const { lines } = ledgerLines(ledgerRows('某卷', done), `${header}\n`), rows = lines.map(row => row.split('\t'))
  assert.deepEqual(stateOf(done), ['fixed', 'fixed', 'fixed', 'fixed', 'fixed', 'fixed', 'author_level'])
  assert.ok(rows.every(row => row.length === 9 && row[8] === '单复数'))
  const again = ledgerLines(ledgerRows('某卷', done), `${header}\n${lines.slice(1).join('\n').replace('照原卷留', '已改')}\n`)
  assert.deepEqual([again.lines, again.changed.length], [[lines[0]], 1], 'a row it has is not written twice, but told when it changed')
  assert.throws(() => ledgerLines(ledgerRows('某卷', done), '卷\t位置\n'), /表头里没有/u)
  assert.match(paper.judge({ ...done[6], kind: null })[0].fault, /错误类型/u)
  assert.deepEqual([rows[4], rows[5].slice(6, 8), rows[6].slice(3, 8)], [['某卷', '选项', 'reading Q21.A', 'form', 'from', '印错；没找到出处', '手滑', '已改（Owner 点头：cmsg_1）', '单复数'],
    ['手滑', '已改（标点、空格、大小写直接改）'], ['is his', '照原卷', '出题人水平；没找到出处', '水平', '照原卷留']])
}))

test('a change lands on the place it was judged for, or nowhere (BUB-754)', () => {
  const run = (blocks, verdicts, group) => listWorkspace([readingGroup(blocks), ...(group ? [group] : [])], paper => {
    const first = paper.judge(...verdicts)
    paper.auto()
    const again = paper.settle()
    paper.auto()
    return { faults: first.map(({ fault }) => fault), body: paper.body(), after: stateOf(again), last: stateOf(paper.settle()), prompt: paper.now.groups[1]?.questions[0].prompt, end: paper.now.groups[1]?.blocks[0].content.at(-1).text }
  })
  const underline = run([printed('The boy improves ', underlined('form'), ' day to day.'), printed('It improves form to shape all of us.')], [agreed('improves form day', 'improves from day')])
  assert.deepEqual([underline.body, underline.last], [['The boy improves from day to day.', 'It improves form to shape all of us.'], ['fixed']])
  const split = run([printed('The boy went fo', underlined('rm'), ' home today.'), printed('Fill in the form here.')], [agreed('went form home', 'went from home')])
  assert.match(split.faults[0], /切开/u)
  assert.deepEqual(split.body, ['The boy went form home today.', 'Fill in the form here.'])
  const beside = run([printed('The boy goed form home today.')], [agreed('boy goed', 'boy went'), agreed('goed form home', 'goed from home')])
  assert.deepEqual([beside.body, beside.after, beside.last], [['The boy went from home today.'], ['fixed', 'fixed'], ['fixed', 'fixed']], 'neither hides the other')
  const twice = run([printed('The boy went form home today.')], [agreed('went form home', 'went from home'), agreed('boy went form', 'boy went from')])
  assert.deepEqual([twice.faults[0], twice.body], [null, ['The boy went from home today.']])
  assert.match(twice.faults[1], /和 e0 是同一处/u)
  assert.match(run([printed('He go school every day.')], [agreed('He go', 'He goes'), agreed('go school', 'go to school')]).faults[1], /合成一条/u)
  // A full stop added after a blank stands close to it, without the space the paper left there.
  const open = { ...grammarGroup('run'), blocks: [printed('He ran ', { kind: 'blank_ref', blankId: 'b:56' }, ' This is not only fun.')] }
  const stop = run([printed('Hello there.')], [{ groupId: 'g:grammar', section: 'grammar-fill', now: '__56__ This is', fixed: '__56__. This is', kind: '标点' }], open)
  assert.deepEqual([stop.faults, stop.last, stop.end], [[null], ['fixed'], '. This is not only fun.'])
  const given = run([printed('Hello there.')], [agreed('(not biuld) by', '(not build) by', { groupId: 'g:grammar', section: 'grammar-fill' })], grammarGroup('not biuld'))
  assert.deepEqual([given.last, given.prompt], [['fixed'], 'not build'])
})

test('a later change to a word already corrected, a verdict taken back, and drafts that move (BUB-754)', () => {
  listWorkspace([readingGroup([printed('The boy improves daily. They improve a lot.')])], paper => {
    const [first] = paper.judge(agreed('boy improves', 'boy improve'))
    paper.auto()
    const [made, second] = paper.judge(first, agreed('boy improve', 'boy improved'))
    assert.match(second.fault, /合进那一条/u, 'one entry to a word')
    assert.match(paper.judge({ ...made, now: 'boy improve', fixed: 'boy improved' })[0].fault, /重新问他/u, 'the Owner agreed to other words')
    const [longer] = paper.judge({ ...made, now: 'boy improve', fixed: 'boy improved', ownerRef: 'cmsg_2' })
    assert.deepEqual([longer.state, longer.anchor.before, longer.anchor.after], ['to_fix', 'improves', 'improved'])
    paper.auto()
    assert.deepEqual([paper.body(), stateOf(paper.settle())], [['The boy improved daily. They improve a lot.'], ['fixed']])
    assert.match(ledgerRows('某卷', paper.settle())[0].原卷印的, /boy improves/u)
    const [comma] = paper.judge({ ...paper.settle()[0], now: 'improved daily', fixed: 'improved, daily', owner: null, ownerRef: null })
    assert.equal(comma.state, 'waiting', 'a mark added to a changed letter still needs him')
    paper.judge({ ...comma, owner: '改', ownerRef: 'cmsg_3' })
    paper.auto()
    const [both] = paper.settle()
    assert.deepEqual([both.state, paper.body()[0].slice(0, 23)], ['fixed', 'The boy improved, daily'])
    assert.equal(paper.judge({ ...both, owner: null, ownerRef: null })[0].state, 'to_undo', 'without his word the letter goes back')
    paper.auto()
    paper.judge(agreed('boy improves', 'boy improved'))
    paper.auto()
    paper.draft([readingGroup([printed('A line that was missing.'), printed('The boy improves daily. They improve a lot.')])])
    paper.auto()
    assert.equal(paper.body()[1], 'The boy improved daily. They improve a lot.', 'the paragraph moved')
    paper.draft([readingGroup([printed('My boy improves daily. They improve a lot.')])])
    paper.auto()
    assert.deepEqual([paper.body(), /的 finish 会再问/u.test(paper.warned)], [['My boy improves daily. They improve a lot.'], true])
    assert.equal(paper.settle()[0].state, 'to_fix')
  })
  listWorkspace([readingGroup([printed('The boy came , he sat in march.')])], paper => {
    const [mark, letter] = paper.judge({ now: 'boy came , he', fixed: 'boy came. He' }, { now: 'in march', fixed: 'in March' })
    assert.deepEqual([mark.state, letter.state], ['to_fix', 'to_fix'])
    paper.auto()
    assert.equal(paper.body()[0], 'The boy came. He sat in March.')
    const [back] = paper.judge({ ...paper.settle()[0], verdict: 'author_level' }, paper.settle()[1])
    assert.deepEqual([back.state, ledgerRows('某卷', [back])], ['to_undo', []], 'not in the ledger while the text still has it')
    const stop = unreadableStop([back], { file: 'F', paperId: 'P', resume: 'R', sealed: true })
    assert.match(stop.message, /改回原卷[\s\S]*reopen P[\s\S]*--redo-from spelling/u)
    paper.auto()
    assert.match(paper.body()[0], /came ?, he sat in March/u)
    assert.deepEqual(stateOf(paper.settle()), ['author_level', 'fixed'])
  })
  listWorkspace([readingGroup([printed('It sold 3 4 books in May.')])], paper => {
    assert.equal(paper.judge({ now: 'sold 3 4 books', fixed: 'sold 34 books' })[0].state, 'waiting', 'a number is not a space')
  })
})

test('quotes set against words, and second copies told apart (BUB-754)', () => {
  listWorkspace([readingGroup([printed('He said“helo”to me. The boy goes.')])], paper => {
    paper.auto()
    const current = paper.body()[0].slice(3, paper.body()[0].indexOf(' me'))
    paper.judge(agreed(current, current.replace('helo', 'hello')))
    paper.auto()
    assert.match(paper.body()[0], /said ?“hello” ?to me/u)
    assert.deepEqual(stateOf(paper.settle()), ['fixed'])
  })
  listWorkspace([readingGroup([printed('He ran fast—very fast.')])], paper => {
    paper.auto()
    paper.judge(agreed('fast – very', 'fast – and very'))
    paper.auto()
    assert.equal(paper.body()[0], 'He ran fast – and very fast.')
  })
  const writing = { groupId: 'g:writing', family: 'application-writing', questions: [], blocks: [printed('Notce'), printed('yours,')],
    writingTask: { material: ['The book is yours, so come soon.', 'yours,', 'Notce'], officialModelAnswer: 'Hi' } }
  const grammar = { ...grammarGroup('advise'), blocks: [printed('He can ', { kind: 'blank_ref', blankId: 'b:56' }, ' (advise) us, with ', { kind: 'blank_ref', blankId: 'b:57' }, ' (advise) of his.')] }
  grammar.questions.push({ ...grammar.questions[0], questionId: 'q:57', canonicalNumber: 57, blankId: 'b:57' })
  listWorkspace([readingGroup([printed('Hello there.')]), writing, grammar], paper => {
    const place = { groupId: 'g:writing', section: 'application-writing' }
    paper.materialization.answers.push({ questionId: 'q:57', canonicalNumber: 57, value: 'advice' })
    paper.judge(agreed('Notce', 'Notice', place), { ...place, now: 'yours,', fixed: 'Yours,' }, agreed('__57__ (advise) of', '__57__ (advice) of', { groupId: 'g:grammar', section: 'grammar-fill' }))
    paper.auto()
    assert.deepEqual(paper.now.groups[1].writingTask.material, ['The book is yours, so come soon.', 'Yours,', 'Notice'])
    assert.deepEqual(paper.now.groups[2].questions.map(({ prompt }) => prompt), ['advise', 'advice'])
  })
})
