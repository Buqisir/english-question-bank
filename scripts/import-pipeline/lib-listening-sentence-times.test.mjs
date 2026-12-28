// When a sentence is said, for sentences the main recognition did not match (BUB-700).
import assert from 'node:assert/strict'
import test from 'node:test'
import { mergeListeningSentenceAnalysis, sentencesFollowAlignment } from '../../server/paper-import-ai/analyzeListening.mjs'
import { alignListeningSentences, alignReviewedListeningSentences, listeningSentenceTargets, passShift } from './listening-sentence-align.mjs'

const SCRIPT = ['Good evening, sir.', 'Can I help you?', 'I would like a quiet room for two nights please.', 'We have one on the third floor with a view of the lake.',
  'That sounds lovely, and how much is it?', 'It is ninety dollars a night with breakfast.', 'Great.']
const TEXT = SCRIPT.map((line, i) => `${i % 2 ? 'M' : 'W'}: ${line}`).join('\n')
const DOCUMENT = { listening: { transcript: [{ segmentId: 's', text: TEXT, instruction: '读两遍', questionNumbers: [6] }] } }
const END = 100
const REVIEW = { groups: [{ segmentId: 's', playback: { startSeconds: 0, endSeconds: END }, occurrences: [{ startSeconds: 0, endSeconds: 45 }, { startSeconds: 45, endSeconds: END }] }] }
// A word every 0.4 s, 1.5 s between sentences. `heard` maps a sentence to what the engine wrote; null: nothing.
const reading = (from, heard = {}, drift = 0) => {
  let at = from
  return SCRIPT.flatMap((line, i) => {
    const said = i in heard ? heard[i] : line
    const start = at + i * drift
    at += line.split(' ').length * 0.4 + 1.5
    return said === null ? [] : said.split(' ').map((text, k) => ({ text, start: start + k * 0.4, end: start + k * 0.4 + 0.3 }))
  })
}
const starts = from => { let at = from; return SCRIPT.map(line => { const start = at; at += line.split(' ').length * 0.4 + 1.5; return start }) }
const window = (...readings) => ({ startSeconds: 0, endSeconds: END, segments: readings.map(runs => ({ start: runs[0].start, end: runs.at(-1).end, runs, words: runs })) })
const align = (main, other = null) => alignListeningSentences({ document: DOCUMENT, review: REVIEW, apple: other ?? main, whisper: other ? [main] : [] }).segments[0]
const time = ({ sentences }, i, n) => sentences[i].passes[n]
const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 0.05, `${actual} ≠ ${expected}`)

test('a sentence one recognition lost gets its time from the other one', () => {
  const lost = window(reading(2, { 1: null }), reading(50, { 1: null }))
  const found = align(lost, window(reading(2), reading(50)))
  assert.equal(found.degraded, false)
  for (const [n, from] of [[0, 2], [1, 50]]) {
    assert.equal(time(found, 1, n).from, 'recognition')
    near(time(found, 1, n).start, starts(from)[1] - 0.2)
  }
})

test('a time of day written as one number is the same time to its end', () => {
  const lines = SCRIPT.with(1, 'It is 12:30.')
  const document = { listening: { transcript: [{ ...DOCUMENT.listening.transcript[0], text: TEXT.replace(SCRIPT[1], lines[1]) }] } }
  const heard = window(reading(2, { 1: 'It is 1230.' }), reading(50, { 1: 'It is 1230.' }))
  const found = alignListeningSentences({ document, review: REVIEW, apple: heard, whisper: [] }).segments[0]
  const { from, end } = time(found, 1, 0)
  assert.equal(from, 'recognition')
  assert.ok(end >= starts(2)[1] + 1.1, `${end}`)
})

test('a first word stretched back over the pause does not take the silence with it', () => {
  const stretched = from => reading(from).map((word, k) => k === 3 ? { ...word, start: word.start - 1 } : word)
  assert.equal(stretched(2)[3].text, 'Can')
  const found = align(window(reading(2, { 1: null }), reading(50, { 1: null })), window(stretched(2), stretched(50)))
  const { start } = time(found, 1, 0)
  assert.ok(start > starts(2)[1] - 0.55 && start <= starts(2)[1], `${start}`)
})

test('the same words in another spelling are that sentence; other words are not', () => {
  const spelled = align(window(reading(2, { 6: 'Greatt.' }), reading(50, { 6: 'Greatt.' })))
  assert.deepEqual([0, 1].map(n => time(spelled, 6, n).from), ['recognition', 'recognition'])
  const oneLetter = align(window(reading(2, { 6: 'Treat.' }), reading(50, { 6: 'Treat.' })))
  assert.deepEqual([0, 1].map(n => time(oneLetter, 6, n).from), [undefined, undefined], 'one other letter in a short sentence is another word')
  const different = align(window(reading(2, { 1: 'Shut that door now' }), reading(50, { 1: 'Shut that door now' })))
  assert.deepEqual([0, 1].map(n => time(different, 1, n).interpolated), [true, true])
})

test('one reading tells the time of the other when both are the same recording', () => {
  const found = align(window(reading(2, { 0: null, 1: null }), reading(50)))
  for (const i of [0, 1]) {
    assert.equal(time(found, i, 0).from, 'reading')
    near(time(found, i, 0).start, starts(2)[i])
  }
  assert.equal(found.sentences.some(({ passes }) => passes.some(pass => pass.interpolated)), false)
})

test('a short sentence put on the silence before it goes with its neighbour to where the other pass has both', () => {
  // The engine writes the "Uh" of the second pass on the pause and "Wait" on the "Er" itself (2023 新高考Ⅰ 第 7 段).
  const lines = SCRIPT.with(1, 'Er...').with(2, 'Wait.')
  const document = { listening: { transcript: [{ ...DOCUMENT.listening.transcript[0], text: lines.map((line, i) => `${i % 2 ? 'M' : 'W'}: ${line}`).join('\n') }] } }
  const said = (from, early) => {
    let at = from
    return lines.flatMap((line, i) => {
      const start = at
      at += i === 1 ? 0.6 : line.split(' ').length * 0.4 + (i === 2 ? 0.8 : 1.5)
      const back = early && (i === 1 || i === 2) ? 0.6 : 0
      return line.split(' ').map((text, k) => ({ text: i === 1 ? 'Uh,' : text, start: start + k * 0.4 - back, end: start + k * 0.4 + 0.35 - back }))
    })
  }
  const times = (first, second) => alignListeningSentences({ document, review: REVIEW, apple: window(first, second), whisper: [] }).segments[0].sentences.slice(1, 3).map(({ passes }) => passes)
  const wrong = times(said(2, false), said(50, true)), right = times(said(2, false), said(50, false))
  for (const i of [0, 1]) near(wrong[i][1].start, wrong[i][0].start + 48)
  assert.deepEqual(wrong.map(passes => passes[1].from), ['reading', 'reading'], 'both are checked for silence')
  assert.equal(right[0][1].from, 'recognition', 'nothing moves where the passes agree')
})

test('a next sentence put wholly on the sound of a lost one goes back to where the other pass has it', () => {
  // The engine writes "Oh" on the end of the line it did not catch (2025 新高考Ⅱ 第 6 段).
  const lines = SCRIPT.with(2, 'Oh.')
  const document = { listening: { transcript: [{ ...DOCUMENT.listening.transcript[0], text: lines.map((line, i) => `${i % 2 ? 'M' : 'W'}: ${line}`).join('\n') }] } }
  const said = (from, lost) => {
    let at = from
    return lines.flatMap((line, i) => {
      const start = lost && i === 2 ? at - 2.2 : at
      at += line.split(' ').length * 0.4 + 1.5
      return lost && i === 1 ? [] : line.split(' ').map((text, k) => ({ text, start: start + k * 0.4, end: start + k * 0.4 + 0.35 }))
    })
  }
  const times = (first, second) => alignListeningSentences({ document, review: REVIEW, apple: window(first, second), whisper: [] }).segments[0].sentences.slice(1, 4).map(({ passes }) => passes)
  for (const [first, second, n] of [[said(2, true), said(50), 0], [said(2), said(50, true), 1]]) {
    const found = times(first, second)
    for (const passes of found) near(passes[n].start, passes[1 - n].start + (n ? 48 : -48))
    assert.deepEqual(found.map(passes => passes[n].from), ['reading', 'reading', undefined])
  }
})

test('two performances tell each other nothing', () => {
  // The second reading is slower: each sentence comes 0.4 s later than the one before it did.
  const found = align(window(reading(2, { 1: null }), reading(50, {}, 0.4)))
  assert.equal(time(found, 1, 0).interpolated, true)
  const words = (from, drift) => Array.from({ length: 40 }, (_, i) => ({ startSeconds: from + i * (0.4 + drift), endSeconds: from + i * (0.4 + drift) + 0.3 }))
  near(passShift(words(2, 0), words(50, 0)), 48)
  assert.equal(passShift(words(2, 0), words(50, 0.02)), null)
  assert.equal(passShift(words(2, 0).slice(0, 12), words(50, 0).slice(0, 12)), null, 'too few words to tell')
})

test('a sentence nobody says keeps an even share, marked, so the import can stop on it', () => {
  const found = align(window(reading(2, { 1: null }), reading(50, { 1: null })))
  assert.deepEqual([0, 1].map(n => time(found, 1, n).interpolated), [true, true])
  assert.equal(found.passes[0].former, undefined)
})

test('papers sealed with the even share still pass; times nobody computed do not', () => {
  const found = align(window(reading(2, { 0: null, 1: null }), reading(50)))
  const stored = { segmentId: 's', transcript: TEXT, questionIds: [] }
  const sentencesOf = segment => mergeListeningSentenceAnalysis({ materials: { s: stored }, questions: {} }, [segment]).materials.s.sentences
  const now = sentencesOf(found)
  const former = now.map((sentence, i) => ({ ...sentence, passes: found.passes.map(clip => ({ start: clip.former.times[i][0], end: clip.former.times[i][1] })) }))
  assert.notDeepEqual(former, now)
  const follows = sentences => sentencesFollowAlignment({ ...stored, sentences }, now, found.passes)
  assert.deepEqual([follows(now), follows(former)], [true, true])
  const moved = structuredClone(former)
  moved[1].passes[0].start += 0.2
  assert.equal(follows(moved), false)
  // Half old, half new is no alignment either program made.
  assert.equal(follows(former.with(1, now[1])), false)
})

test('a sentence whose first or last words were heard as something else reaches over them, not into its neighbour', () => {
  // "We have one ..." heard as "Weave one ...", "... with breakfast." as "... with brick fast."
  const heard = { 3: SCRIPT[3].replace('We have', 'Weave'), 5: SCRIPT[5].replace('breakfast.', 'brick fast.') }
  const found = align(window(reading(2, heard), reading(50, heard)))
  for (const [n, from] of [[0, 2], [1, 50]]) {
    near(time(found, 3, n).start, starts(from)[3])
    near(time(found, 5, n).end, starts(from)[5] + 9 * 0.4 - 0.1)
    assert.ok(time(found, 2, n).end <= time(found, 3, n).start && time(found, 5, n).end <= time(found, 6, n).start)
  }
  assert.deepEqual(time(found, 1, 0), time(align(window(reading(2), reading(50))), 1, 0))
})

test('a sentence timed from the other recognition reaches its first words too', () => {
  const found = align(window(reading(2, { 1: null }), reading(50, { 1: null })), window(reading(2, { 1: 'Aye I help you?' }), reading(50, { 1: 'Aye I help you?' })))
  assert.equal(time(found, 1, 0).from, 'recognition')
  near(time(found, 1, 0).start, starts(2)[1])
  near(time(found, 1, 1).start, starts(50)[1])
})

test('a first word nobody wrote gets the time a word and a pause take, stopping short of the sentence before', () => {
  const cut = reading(2).filter(({ text }) => text !== 'We')
  const { start } = time(align(window(cut, reading(50))), 3, 0)
  near(start, starts(2)[3] + 0.4 - 1.1)
  assert.ok(start > starts(2)[3] - 1.2)
})

test('a number written as one word and read digit by digit is heard to its last digit', () => {
  const text = TEXT.replace('Great.', 'My visa number is 33038450.')
  const line = [...'My visa number is'.split(' '), ...'33038450']
  const runs = reading(2).slice(0, -1), at = starts(2)[6]
  const words = [...runs, ...line.map((word, k) => ({ text: word, start: at + k * 0.4, end: at + k * 0.4 + 0.3 }))]
  const found = alignListeningSentences({ document: { listening: { transcript: [{ ...DOCUMENT.listening.transcript[0], text, instruction: '读一遍' }] } },
    review: { groups: [{ segmentId: 's', playback: { startSeconds: 0, endSeconds: END }, occurrences: [{ startSeconds: 0, endSeconds: END }] }] }, apple: window(words), whisper: [] }).segments[0]
  near(time(found, 6, 0).end, at + 11 * 0.4 + 0.3)
})

test('papers sealed before a sentence reached its first words still pass', () => {
  const heard = { 3: SCRIPT[3].replace('We have', 'Weave') }
  const found = align(window(reading(2, { ...heard, 0: null, 1: null }), reading(50, heard)))
  const stored = { segmentId: 's', transcript: TEXT, questionIds: [] }
  const now = mergeListeningSentenceAnalysis({ materials: { s: stored }, questions: {} }, [found]).materials.s.sentences
  const sealed = depth => now.map((sentence, i) => ({ ...sentence, passes: found.passes.map(clip => {
    let at = clip
    for (let k = 0; k < depth; k++) at = at.former
    return { start: at.times[i][0], end: at.times[i][1] }
  }) }))
  assert.notDeepEqual(sealed(1), sealed(2))
  assert.deepEqual([sealed(1), sealed(2), sealed(1).with(3, sealed(2)[0])].map(sentences => sentencesFollowAlignment({ ...stored, sentences }, now, found.passes)), [true, true, false])
})

test('a.m., p.m., addresses and web sites do not end a sentence', () => {
  const split = text => listeningSentenceTargets({ listening: { transcript: [{ segmentId: 't', text }] } })[0].sentences.map(({ en }) => en)
  assert.deepEqual(split('W: Open from 9:00 a.m. to 5:00 p.m. every day. Write to mike.lee@gilbert.co.uk or see www.gilbert.com for more. Bye.'),
    ['Open from 9:00 a.m. to 5:00 p.m. every day.', 'Write to mike.lee@gilbert.co.uk or see www.gilbert.com for more.', 'Bye.'])
})

// A first word stretched back over the pause starts before the clip, and the whole segment lost its times (BUB-750).
const reviewed = ({ review = REVIEW, at = [2, 50], first = {}, lastEnd = null, heard = [{}, {}] } = {}) => {
  const runs = at.flatMap((from, n) => reading(from, heard[n]).map((word, k, all) => ({ ...word, ...first[n]?.[k],
    ...(n === 1 && k === all.length - 1 && lastEnd ? { end: lastEnd } : {}) })))
  const evidence = [{ kind: 'asr_window', path: 'w.json', settings: { engine: 'whisper' } }]
  return alignReviewedListeningSentences(DOCUMENT, { ...review, evidence }, () => window(runs))[0]
}
const cutAt = (one, two, end = END, next = null) => ({ groups: [{ segmentId: 's', playback: { startSeconds: one, endSeconds: end },
  occurrences: [{ startSeconds: one, endSeconds: 45 }, { startSeconds: two, endSeconds: end }] },
...(next ? [{ segmentId: 't', playback: { startSeconds: next, endSeconds: next + 10 }, occurrences: [] }] : [])] })
// "Good" is said from 2.0 s; the clip opens at 1.6 s.
const stretched = (over, end = 2.3) => ({ 0: { start: 1.6 - over, end } })

test('a first word stretched back past the clip by less than a second starts at the clip', () => {
  const found = reviewed({ review: cutAt(1.6, 49.6), first: { 0: stretched(0.8, 2.5) } })
  assert.equal(found.degraded, false, found.reasons.join())
  assert.deepEqual([time(found, 0, 0).start, time(found, 0, 1).start], [1.6, 50])
  assert.deepEqual(found.passes.map(({ clippedSeconds }) => clippedSeconds), [{ head: 0.8 }, undefined])
})

test('the first word of the second reading starts at the second reading, never in the first', () => {
  const found = reviewed({ review: cutAt(1.6, 49.6), first: { 1: { 0: { start: 48.9, end: 50.35 } } } })
  assert.equal(found.degraded, false, found.reasons.join())
  assert.deepEqual([time(found, 0, 0).start, time(found, 0, 1).start], [2, 49.6])
  assert.deepEqual(found.passes[1].clippedSeconds, { head: 0.7 })
})

test('a first word a second or more over, or with too little of it inside, still stops the segment', () => {
  for (const word of [stretched(1.05, 2.9), { 0: { start: 1.4, end: 1.85 } }]) {
    const found = reviewed({ review: cutAt(1.6, 49.6), first: { 0: word } })
    assert.equal(found.degraded, true)
    assert.ok(found.reasons.includes('pass 1, sentence 1: outside pass'), found.reasons.join())
  }
})

test('a second word outside the clip still stops the segment', () => {
  const found = reviewed({ review: cutAt(1.6, 49.6), first: { 0: { 0: { start: 1.2, end: 2.1 }, 1: { start: 1.55, end: 2.7 } } } })
  assert.equal(found.degraded, true)
  assert.ok(found.reasons.includes('pass 1, sentence 1: outside pass'), found.reasons.join())
})

test('a first word nobody matched is not clipped', () => {
  const found = reviewed({ review: cutAt(1.6, 49.6), first: { 0: { 0: { start: 0.8, end: 2.5, text: 'Wood' } } } })
  assert.equal(found.passes.some(({ clippedSeconds }) => clippedSeconds), false)
})

test('the last word may end past the clip by less than a second, short of the next segment', () => {
  const said = reading(50).at(-1), cut = Number((said.start + 0.45).toFixed(2))
  const found = reviewed({ review: cutAt(1.6, 49.6, cut), lastEnd: cut + 0.2 })
  assert.equal(found.degraded, false, found.reasons.join())
  assert.equal(time(found, SCRIPT.length - 1, 1).end, cut)
  assert.deepEqual(found.passes[1].clippedSeconds, { tail: 0.2 })
  assert.equal(reviewed({ review: cutAt(1.6, 49.6, cut, cut + 0.1), lastEnd: cut + 0.2 }).degraded, true, 'into the next segment')
})

test('readings that differ by over half a second after clipping are listed, not passed', () => {
  // The rest of the first sentence and the start of the next come 0.9 s later the first time.
  const later = Object.fromEntries(reading(2).slice(1, 7).map(({ start, end }, k) => [k + 1, { start: start + 0.9, end: end + 0.9 }]))
  const slow = reviewed({ review: cutAt(1.6, 49.6), first: { 0: { ...stretched(0.8, 2.5), ...later } } })
  assert.equal(slow.degraded, true)
  assert.match(slow.reasons.join(), /sentence 1: clipped at the segment's edge, the readings last 4\.60 and 3\.90 s/u)
  // The second reading's own first word is stretched over its pause: that says nothing about how long it takes.
  assert.equal(reviewed({ review: cutAt(1.6, 47), first: { 0: stretched(0.8, 2.5), 1: { 0: { start: 48.8 } } } }).degraded, false)
})

test('a clipped word that still lasts over two seconds in either reading is listed, not passed', () => {
  // Both words run over a silence inside the clip, far longer than any word (宁波 2026 二模 第 4 段: 6.59 s).
  const first = reviewed({ review: cutAt(2.5, 47), at: [5, 50], first: { 0: { 0: { start: 2.1 } } } })
  assert.equal(first.degraded, true)
  assert.match(first.reasons.join(), /pass 1, sentence 1: clipped at the segment's edge, "good" still lasts 2\.80 s/u)
  const second = reviewed({ review: cutAt(1.6, 47), first: { 0: stretched(0.8, 2.5), 1: { 0: { start: 48 } } } })
  assert.match(second.reasons.join(), /pass 2, sentence 1: clipped at the segment's edge, "good" still lasts 2\.30 s/u)
  // The recognition that would have done is the other one: its reason is listed as well (Z20 2026-05 第 1 段).
  const long = reading(5).with(0, { ...reading(5)[0], start: 2.1 })
  const other = alignListeningSentences({ document: DOCUMENT, review: cutAt(2.5, 47), clip: true, apple: window(long, reading(50)),
    whisper: [window(reading(5, { 2: 'no', 3: 'no', 4: 'no', 5: 'no' }), reading(50))] }).segments[0]
  assert.match(other.reasons.join(), /match below 80%.*"good" still lasts 2\.80 s/u)
})

test('a segment that had its times keeps every one of them', () => {
  const before = alignListeningSentences({ document: DOCUMENT, review: REVIEW, apple: null, whisper: [window(reading(2), reading(50))] }).segments[0]
  assert.deepEqual(reviewed({}), before)
})

test('a name’s initial, Mt., vs. and a bus number do not end a sentence; a lettered plan or gate does', () => {
  const cut = transcript => listeningSentenceTargets({ materials: [{ segmentId: 'listening-text-1', transcript }] })[0].sentences.map(({ en }) => en)
  for (const whole of ['The first was The Good Earth by Pearl S. Buck.', 'It is on at the David H. Koch Theater.', 'I like this book by J. K. Simmons.',
    'Suzie reached the Mt. Qomolangma Base Camp.', 'Watch Stanford vs. Duke tonight.', 'You can take the No. 205 bus.', 'I can take Bus No. 5 and get there.']) {
    assert.deepEqual(cut(whole), [whole])
  }
  for (const two of ['Sounds like a solid Plan B. |Let’s keep an eye on it.', 'It leaves from Gate B. |The next train is late.', 'You will sing with Barry Z. |Can you confirm that?',
    'I only managed a B. |I can’t go there.', 'So do I. |Live music is best.', 'I like that. |No. |10 minutes is enough.']) {
    assert.deepEqual(cut(two.replaceAll('|', '')), two.split('|').map(part => part.trim()))
  }
})
