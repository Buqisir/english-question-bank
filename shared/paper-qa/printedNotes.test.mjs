// BUB-675: what a text review may take out of a listening transcript as printed and never spoken.
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { applySpellingReview, prepareSpellingReview, TEXT_REVIEW_POLICY_V4, TEXT_REVIEW_POLICY_V5 } from '../../server/paper-import/spellingReview.mjs'
import { isPrintedNoteRemoval, printedNoteSpan, segmentNumber } from './printedNotes.mjs'

const spanOf = (text, quote) => printedNoteSpan(text, quote, text.indexOf(quote))
const without = (text, quote) => {
  const span = spanOf(text, quote)
  return span && text.slice(0, span.start) + text.slice(span.start + span.before.length)
}

test('whole printed lines, broadcast cues and note marks come off with the break or space that set them off', () => {
  for (const [text, quote, after] of [
    ['W: Back in ten minutes.（停10秒）', '（停10秒）', 'W: Back in ten minutes.'],
    ['Enjoy our exclusive offers. （播报结束22:29）', '（播报结束22:29）', 'Enjoy our exclusive offers.'],
    ['W: Hello.（停5秒） How are you?', '（停5秒）', 'W: Hello. How are you?'],
    ['（第2题为推断题）\nW: Hello.', '（第2题为推断题）', 'W: Hello.'],
    ['M: Yes.\nsharp【熟词生义】正好，准时地', 'sharp【熟词生义】正好，准时地', 'M: Yes.'],
    ['M: Yes.\n◆ a cool head 头脑冷静\n◆ deposit 订金', '◆ a cool head 头脑冷静\n◆ deposit 订金', 'M: Yes.'],
    ['M: They need it. ①All creatures deserve it.', '①', 'M: They need it. All creatures deserve it.'],
    ['W: All creatures① deserve it.', '①', 'W: All creatures deserve it.'],
    ['W: I must finish packing my suitcase(Q1).', '(Q1)', 'W: I must finish packing my suitcase.'],
    ['W: Read Chapter 6 first – (Q2) submit it.', '(Q2)', 'W: Read Chapter 6 first – submit it.'],
    ['Text 6（第6题为总结题）\nM: Hi.', 'Text 6（第6题为总结题）', 'M: Hi.'],
    ['W: ② I just finished.', '②', 'W: I just finished.'],
    ['W: Nature.\n①本句中 what they 之间存在“不完全爆破”现象，what 最后一个音为爆破音 /t/，立即过渡到后面的摩擦音上去。', '①本句中 what they 之间存在“不完全爆破”现象，what 最后一个音为爆破音 /t/，立即过渡到后面的摩擦音上去。', 'W: Nature.'],
    ['W: Focus.\n③本句中 see it 之间存在“元音和元音的连读”现象：/si: (j)It/。', '③本句中 see it 之间存在“元音和元音的连读”现象：/si: (j)It/。', 'W: Focus.'],
  ]) assert.equal(without(text, quote), after, quote)
})

test('the number of the script comes off its first line, and no other number does', () => {
  const span = (text, quote, number) => printedNoteSpan(text, quote, text.indexOf(quote), number)
  assert.deepEqual([segmentNumber('/listening/transcript/5/text'), segmentNumber('/groups/5/text')], [6, NaN])
  assert.deepEqual(span('6. W: Honey, hurry.\nM: Yes.', '6.', 6), { start: 0, before: '6. ' })
  assert.deepEqual(span('10. Hi, friends!', '10.', 10), { start: 0, before: '10. ' })
  assert.deepEqual(span('6.W: Honey.', '6.', 6), { start: 0, before: '6.' })
  for (const [text, quote, number] of [
    ['6. W: Honey.', '6.', 7], ['6. W: Honey.', '6.', undefined], ['W: Take the No.\n6. W: Honey.', '6.', 6],
    ['6.30 is fine.', '6.', 6], ['6. or later?', '6.', 6], ['6 W: Honey.', '6', 6], ['M: Six.', 'M:', 1], ['6. ', '6.', 6],
  ]) assert.equal(span(text, quote, number), null, text)
  // Without the space behind it the line would open with a blank.
  assert.equal(isPrintedNoteRemoval('6. W: Honey.', { start: 0, before: '6.' }, 6), false)
})

test('nothing spoken can leave as a printed note', () => {
  for (const [text, quote] of [
    ['W: Take these flyers（传单） with you.', '（传单）'], // a gloss in the speech
    ['W: The style is Calligraphy (书法).', '(书法)'],
    ['M: Yes.\nW: I will wait here.', 'W: I will wait here.'],
    ['M: Yes.\n①All creatures deserve kindness.', '①All creatures deserve kindness.'],
    ['M: Yes.\n①本句 The museum opens at nine every single morning, 存在连读现象', '①本句 The museum opens at nine every single morning, 存在连读现象'],
    ['M: Yes.\n②本句有连读现象 I just finished it.', '②本句有连读现象 I just finished it.'],
    ['M: Yes.\nW: 你好 my friend.', 'W: 你好 my friend.'],
    ...['parking lot（停车场）', 'a pause（暂停）', 'the recording（录音）', 'the end（结束）', 'ten seconds（十秒）'].map(words => [`W: It is ${words} here.`, words.slice(words.indexOf('（'))]),
    ...['★ I will see you at nine tomorrow morning（停10秒）', 'Goodbye【播报结束】', '停10秒 Thank you', 'Possible version'].map(line => [`M: Yes.\n${line}`, line]),
    ['W: Hello.（停5秒）How are you?', '（停5秒）'], // would run two sentences together
    ['W: kind①ness matters.', '①'],
    ['W: Wait (pause 10 seconds) here.', '(pause 10 seconds)'],
    ['W: Wait（停一停 my friend） here.', '（停一停 my friend）'],
    ['（停10秒）', '（停10秒）'], // nothing would be left
  ]) assert.equal(spanOf(text, quote), null, quote)
  const text = 'M: Yes.\n◆ deposit 订金\nW: No.'
  assert.equal(isPrintedNoteRemoval(text, { start: 7, before: '\n◆ deposit 订金' }), true)
  // Both line breaks would run the two turns together; a part of the line is no line.
  assert.equal(isPrintedNoteRemoval(text, { start: 7, before: '\n◆ deposit 订金\n' }), false)
  assert.equal(isPrintedNoteRemoval(text, { start: 8, before: '◆ deposit' }), false)
  assert.equal(isPrintedNoteRemoval(text, { start: 9, before: '\n◆ deposit 订金' }), false)
})

const cue = 'W: No cheese. Back in ten minutes.（停10秒）'
const source = { paperId: 'paper-x', listening: { state: 'captured', transcript: [{ segmentId: 'listening-text-1', text: cue }],
  questions: [{ questionId: 'l1', stem: 'When will she be back?（停10秒）', options: [{ label: 'A', text: 'Soon.（停10秒）' }] }] },
groups: [{ writingTask: { officialModelAnswer: 'Dear Tom,（停10秒）' }, blocks: [{ text: 'A passage.（停10秒）' }],
  questions: [{ questionId: 'q1', stem: 'Why?（停10秒）', options: [{ label: 'A', text: 'Because.（停10秒）' }] }] }], answers: [] }
const bytes = Buffer.from(JSON.stringify(source))
const report = version => ({ ...prepareSpellingReview(bytes, version), reviewedBy: 'import_agent', reviewedAt: '2026-12-27T00:00:00Z' })
const pointer = '/listening/transcript/0/text'

test('the server admits not_recorded in a v5 review of a transcript and nowhere else', () => {
  const apply = (change = {}, jsonPointer = pointer, version = TEXT_REVIEW_POLICY_V5) => {
    const review = report(version)
    for (const target of review.targets) target.decision = 'unchanged'
    const target = review.targets.find(entry => entry.jsonPointer === jsonPointer)
    const correction = { before: '（停10秒）', after: '', category: 'not_recorded', certainty: 'unambiguous', reason: '停顿说明，不是录音', ...change }
    Object.assign(target, { decision: 'correct', corrections: [{ start: target.before.indexOf(correction.before), ...correction }] })
    return applySpellingReview(bytes, Buffer.from(JSON.stringify(review)))
  }
  const effective = apply()
  assert.equal(effective.listening.transcript[0].text, 'W: No cheese. Back in ten minutes.')
  assert.deepEqual({ ...effective, listening: { ...effective.listening, transcript: source.listening.transcript } }, source)
  for (const change of [{ after: ' ' }, { reason: 'cue' }, { certainty: 'likely' }, { ownerRef: 'x' }, { before: 'ten minutes.（停10秒）' }, { before: 'W: ' }, { before: 'No cheese. ' }]) {
    assert.throws(() => apply(change), /Spelling review/u, JSON.stringify(change))
  }
  assert.throws(() => apply({}, pointer, TEXT_REVIEW_POLICY_V4), /Spelling review/u)
  // Each removal is clean by itself, both together are not.
  const several = (text, parts) => {
    const own = Buffer.from(JSON.stringify({ listening: { state: 'captured', transcript: [{ segmentId: 's', text }] } }))
    const review = { ...prepareSpellingReview(own, TEXT_REVIEW_POLICY_V5), reviewedBy: 'import_agent', reviewedAt: '2026-12-27T00:00:00Z' }
    Object.assign(review.targets[0], { decision: 'correct', corrections: parts.map(before => ({ start: text.indexOf(before), before, after: '', category: 'not_recorded', certainty: 'unambiguous', reason: '不是录音' })) })
    return applySpellingReview(own, Buffer.from(JSON.stringify(review))).listening.transcript[0].text
  }
  assert.equal(several('W: Take it①（停5秒） now.\n◆ take 拿', ['①', '（停5秒）', '\n◆ take 拿']), 'W: Take it now.')
  assert.equal(several('1. W: Take it① now.', ['1. ', '①']), 'W: Take it now.')
  assert.throws(() => several('2. W: Take it.', ['2. ']), /not_recorded/u)
  for (const [text, parts] of [['W: Take it① （停5秒）now.', ['① ', '（停5秒）']], ['W: Take it.◆ ★Now go.', ['◆ ', '★']], ['（第2题为推断题）\n◆ take 拿', ['（第2题为推断题）\n', '◆ take 拿']]]) {
    assert.throws(() => several(text, parts), /run words together/u, text)
  }
  const others = report(TEXT_REVIEW_POLICY_V5).targets.filter(({ jsonPointer, before }) => jsonPointer !== pointer && before.includes('（停10秒）'))
  assert.ok(others.length >= 5, `stems, options, passage and essay are all reviewed: ${others.length}`)
  for (const { jsonPointer } of others) assert.throws(() => apply({}, jsonPointer), /not_recorded/u, jsonPointer)
})

test('a proofreader flag takes the notes out of a new paper line by line', () => {
  const text = '1. W: ①Nature is kind.—Yes.\n①本句中 is kind 存在连读现象。\n◆ kind 善良的'
  // Not 'captured': such a section would need its audio files here.
  const paper = { ...source, documents: [], media: [], listening: { ...source.listening, state: 'draft', transcript: [{ segmentId: 'listening-text-1', text }] } }
  const paperBytes = Buffer.from(JSON.stringify(paper))
  const dir = mkdtempSync(path.join(tmpdir(), 'printed-notes-'))
  try {
    const save = (file, value) => writeFileSync(path.join(dir, file), typeof value === 'string' || Buffer.isBuffer(value) ? value : JSON.stringify(value))
    mkdirSync(path.join(dir, 'flags'))
    save('materialization.json', paperBytes)
    save('config.json', { paperId: paper.paperId })
    save('universal-source-manifest.json', { schemaVersion: 'universal-nck1-source-manifest-v1', paperId: paper.paperId, documents: [], materializationPath: 'materialization.json' })
    save('request.json', { paperId: paper.paperId, materialization: paper, report: prepareSpellingReview(paperBytes, TEXT_REVIEW_POLICY_V5) })
    const flag = (quote, more) => ({ quote, category: 'not_recorded', reason: '词注，不是录音', ...more })
    const auto = flags => {
      save('flags/1.json', { flags })
      const output = path.join(dir, 'review.json')
      rmSync(output, { force: true })
      const result = spawnSync(process.execPath, [fileURLToPath(new URL('../../scripts/import-pipeline/text-review-parts.mjs', import.meta.url)), 'auto', path.join(dir, 'request.json'),
        '--flags', path.join(dir, 'flags'), '--output', output, '--paper-dir', dir], { encoding: 'utf8' })
      return { ...result, text: result.status ? null : applySpellingReview(paperBytes, readFileSync(output)).listening.transcript[0].text }
    }
    const notes = [flag('1.', { context: '1. W:' }), flag('①', { context: '①Nature' }), flag('①本句中 is kind 存在连读现象。'), flag('◆ kind 善良的')]
    const done = auto(notes)
    assert.equal(done.status, 0, done.stderr)
    assert.ok(done.text.startsWith('W: Nature is kind.') && done.text.endsWith('Yes.'), done.text)
    assert.equal(auto([notes[0], ...notes.slice(2), flag('①', { context: '①Nature' })]).status, 0, 'a mark in a line does not join the note lines below')
    for (const [flags, message] of [[[flag('Nature is kind.')], /not a printed note/u], [[flag('◆ kind 善良的', { after: '' })], /takes no "after"/u],
      [[flag('（停10秒）')], /not found/u], [[flag('◆ kind 善良的', { reason: 'gloss' })], /Chinese reason/u]]) {
      const refused = auto(flags)
      assert.notEqual(refused.status, 0)
      assert.match(refused.stderr, message)
    }
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
