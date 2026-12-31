#!/usr/bin/env node
// 听力句印刷折行（BUB-478）：导题切句与服务端读句子合并的检查。
import assert from 'node:assert/strict'
import test from 'node:test'
import { isLineWrapBreak, mergeLineWrappedAnalysis, mergeLineWrappedMarks, mergeLineWrappedSentences } from '../shared/listening-sentences/lineWraps.mjs'

// 截图里的那段（BUB-478）：印刷折行把 "During the festival…" 拆成两句。
const transcript = 'locations. During the\nfestival, you can compete.\nB: Really?\nYes.'
const at = (text) => [transcript.indexOf(text), transcript.indexOf(text) + text.length]
const sentence = (id, text, start, end, extra = {}) => {
  const [utf16Start, utf16End] = at(text)
  return { id, en: text, utf16Start, utf16End, passes: [{ start, end }, { start: start + 100, end: end + 100 }], ...extra }
}
const raw = [
  sentence('s:1', 'locations.', 0, 1, { zh: '地点。' }),
  sentence('s:2', 'During the', 1.1, 1.6, { questionNumbers: [19] }),
  sentence('s:3', 'festival, you can compete.', 1.7, 4, { zh: '节日期间可以比赛。', questionNumbers: [19] }),
  sentence('s:4', 'Really?', 4.5, 5, { speaker: 'B' }),
  sentence('s:5', 'Yes.', 5.2, 6, { speaker: 'B' }),
]

test('a printed line wrap is not a sentence boundary', () => {
  assert.equal(isLineWrapBreak('locations. During the', 'festival, you can'), true)
  assert.equal(isLineWrapBreak('you can compete.', 'B: Really?'), false)
  assert.equal(isLineWrapBreak('Woman:', 'What a great city!'), false)
  assert.equal(isLineWrapBreak('（第20题为推断题）', 'For all residents'), false)
  assert.equal(isLineWrapBreak('and he said', '★ 剑桥大学'), false)
})

test('merges the split sentence, keeping the head id, both passes and the translation', () => {
  const merged = mergeLineWrappedSentences(transcript, raw)
  assert.equal(merged.length, 4)
  assert.deepEqual(merged[1], {
    id: 's:2', en: 'During the\nfestival, you can compete.', utf16Start: raw[1].utf16Start, utf16End: raw[2].utf16End,
    passes: [{ start: 1.1, end: 4 }, { start: 101.1, end: 104 }], questionNumbers: [19], zh: '节日期间可以比赛。',
    mergedIds: ['s:2', 's:3'],
  })
  assert.equal(merged[1].en, transcript.slice(merged[1].utf16Start, merged[1].utf16End))
  assert.equal(merged[0], raw[0])
})

test('keeps sentences apart across a long pause or a speaker change', () => {
  const paused = raw.map(item => item.id === 's:3' ? { ...item, passes: [{ start: 3.2, end: 4 }, { start: 103.2, end: 104 }] } : item)
  assert.equal(mergeLineWrappedSentences(transcript, paused), paused)
  const speakers = raw.map(item => item.id === 's:3' ? { ...item, speaker: 'B' } : item)
  assert.equal(mergeLineWrappedSentences(transcript, speakers), speakers)
})

test('moves connected-speech marks onto the merged sentence', () => {
  const marks = { 's:2': [{ type: 'weak', from: 7, to: 10 }], 's:3': [{ type: 'link', from: 0, to: 9 }], 's:4': [] }
  const merged = mergeLineWrappedMarks(transcript, raw, marks)
  assert.deepEqual(merged, { 's:2': [{ type: 'weak', from: 7, to: 10 }, { type: 'link', from: 11, to: 20 }], 's:4': [] })
  const sentences = mergeLineWrappedSentences(transcript, raw)
  assert.equal(sentences[1].en.slice(11, 20), 'festival,')
})

test('leaves an analysis without wraps untouched', () => {
  const analysis = { materials: { a: { transcript, sentences: [raw[0]] } } }
  assert.equal(mergeLineWrappedAnalysis(analysis), analysis)
  const wrapped = mergeLineWrappedAnalysis({ materials: { a: { transcript, sentences: raw } } })
  assert.equal(wrapped.materials.a.sentences.length, 4)
})

test('import splitting keeps a printed line wrap inside one sentence', async () => {
  const { listeningSentenceTargets } = await import('./import-pipeline/listening-sentence-align.mjs')
  const split = text => listeningSentenceTargets({ listening: { transcript: [{ segmentId: 't', text }] } })[0].sentences.map(s => s.en)
  assert.deepEqual(split('locations. During the\nfestival, you can compete.\nB: Really?\nYes.'),
    ['locations.', 'During the\nfestival, you can compete.', 'Really?', 'Yes.'])
  assert.deepEqual(split('W: Hi there\nM: Hello'), ['Hi there', 'Hello'])
})

test('the paper-asset route serves listening analysis with wrapped sentences merged', async () => {
  const { mkdtempSync, mkdirSync, writeFileSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const path = await import('node:path')
  const { sendPaperAssetStatic } = await import('../server/paper-import/paperAssetStatic.mjs')
  const root = mkdtempSync(path.join(tmpdir(), 'line-wraps-'))
  const dir = path.join(root, 'paper-x', 'versions', 'v1', 'analyses')
  mkdirSync(dir, { recursive: true })
  const analysis = { schemaVersion: 'listening-analysis-v1', materials: { a: { transcript, sentences: raw } } }
  writeFileSync(path.join(dir, 'listening-analysis-v1.json'), JSON.stringify(analysis))
  writeFileSync(path.join(dir, 'other.json'), JSON.stringify(analysis))
  const serve = (file) => {
    let body
    sendPaperAssetStatic({ method: 'GET', headers: {} }, { writeHead() {}, end(bytes) { body = bytes } },
      `/paper-assets/paper-x/versions/v1/analyses/${file}`, root, 'private, no-cache')
    return JSON.parse(body)
  }
  assert.equal(serve('listening-analysis-v1.json').materials.a.sentences.length, 4)
  assert.equal(serve('other.json').materials.a.sentences.length, 5)
})

test('re-merging a stored analysis carries translations by range when sentence ids shift', async () => {
  const { mergeListeningSentenceAnalysis } = await import('../server/paper-import-ai/analyzeListening.mjs')
  const merged = mergeLineWrappedSentences(transcript, raw)
  // New splitting numbers sentences again: the merged one is s:2, "Really?" becomes s:3.
  const realigned = merged.map(({ mergedIds, zh, questionNumbers, ...sentence }, index) => ({ ...sentence, id: `s:${index + 1}` }))
  const draft = { materials: { a: { segmentId: 'a', transcript, questionIds: [], sentences: raw } }, questions: {} }
  const out = mergeListeningSentenceAnalysis(draft, [{ segment: 'a', sentences: realigned }]).materials.a.sentences
  assert.deepEqual(out.map(sentence => sentence.zh ?? null), ['地点。', '节日期间可以比赛。', null, null])
})

test('a freshly authored draft ({ id, zh } only) still matches by id', async () => {
  const { mergeListeningSentenceAnalysis } = await import('../server/paper-import-ai/analyzeListening.mjs')
  const aligned = mergeLineWrappedSentences(transcript, raw).map(({ mergedIds, zh, questionNumbers, ...sentence }, index) => ({ ...sentence, id: `s:${index + 1}` }))
  const draft = { materials: { a: { segmentId: 'a', transcript, questionIds: [],
    sentences: [{ id: 's:2', zh: '节日期间可以比赛。' }, { id: 's:3', zh: '真的吗？' }] } }, questions: {} }
  const out = mergeListeningSentenceAnalysis(draft, [{ segment: 'a', sentences: aligned }]).materials.a.sentences
  assert.deepEqual(out.map(sentence => sentence.zh ?? null), [null, '节日期间可以比赛。', '真的吗？', null])
})

test('sentences sealed with a line-wrap split pass as they are; any other difference from the alignment does not', async () => {
  const { mergeListeningSentenceAnalysis, sentencesFollowAlignment } = await import('../server/paper-import-ai/analyzeListening.mjs')
  const follows = (material, generated) => sentencesFollowAlignment({ segmentId: 's', ...material }, generated)
  const aligned = mergeLineWrappedSentences(transcript, raw).map(({ mergedIds, zh, questionNumbers, ...sentence }, index) => ({ ...sentence, id: `s:${index + 1}` }))
  const generatedFor = sentences => mergeListeningSentenceAnalysis({ questions: {}, materials: { s: { segmentId: 's', transcript, questionIds: [], sentences } } },
    [{ segment: 's', sentences: aligned }]).materials.s.sentences
  const sealed = raw.map(({ questionNumbers, ...sentence }) => sentence)
  assert.ok(follows({ transcript, sentences: sealed }, generatedFor(sealed)))
  const moved = sealed.map((sentence, index) => index ? sentence : { ...sentence, passes: sentence.passes.map(pass => ({ ...pass, start: pass.start + 0.2 })) })
  assert.ok(!follows({ transcript, sentences: moved }, generatedFor(moved)))
  assert.ok(!follows({ transcript, sentences: sealed.slice(0, -1) }, generatedFor(sealed)))

  // Aligned in two halves, a folded sentence may end a moment apart; an unfolded one may not.
  const endMoved = (id, by) => sealed.map(sentence => sentence.id === id
    ? { ...sentence, passes: sentence.passes.map(pass => ({ ...pass, end: pass.end + by })) } : sentence)
  assert.ok(follows({ transcript, sentences: endMoved('s:3', 0.1) }, generatedFor(sealed)))
  assert.ok(!follows({ transcript, sentences: endMoved('s:3', 0.2) }, generatedFor(sealed)))
  assert.ok(!follows({ transcript, sentences: endMoved('s:5', 0.1) }, generatedFor(sealed)))

  // A quote across the wrap left its number off; a number the alignment does not give is an error.
  const numbered = generatedFor(sealed).map((sentence, index) => index === 1 ? { ...sentence, questionNumbers: [19] } : sentence)
  assert.ok(follows({ transcript, sentences: sealed }, numbered))
  assert.ok(!follows({ transcript, sentences: raw }, generatedFor(sealed)))

  // Saved words and marks point at the ids: swapped, repeated or skipped ones never pass.
  const ids = (...numbers) => sealed.map((sentence, index) => ({ ...sentence, id: `s:${numbers[index]}` }))
  for (const numbers of [[1, 2, 3, 5, 4], [1, 2, 3, 4, 4], [1, 2, 3, 4, 6]]) {
    assert.ok(!follows({ transcript, sentences: ids(...numbers) }, generatedFor(sealed)), numbers.join())
  }
  const unwrapped = generatedFor(sealed)
  assert.ok(follows({ transcript, sentences: unwrapped }, unwrapped))
  assert.ok(!follows({ transcript, sentences: unwrapped.map((sentence, index) => ({ ...sentence, id: `s:${[1, 2, 4, 3][index]}` })) }, unwrapped))
})

test('sealed times that fill the whole gap between neighbours pass; any other difference does not', async () => {
  const { sentencesFollowAlignment } = await import('../server/paper-import-ai/analyzeListening.mjs')
  const generated = [
    { id: 's:1', en: 'Hi.', speaker: 'M', utf16Start: 0, utf16End: 3, passes: [{ start: 1, end: 2 }, { start: 11, end: 12 }] },
    { id: 's:2', en: 'Bye.', speaker: 'M', utf16Start: 4, utf16End: 8, passes: [{ start: 2.12, end: 3 }, { start: 12, end: 13 }] },
  ]
  const clips = [{ startSeconds: 0.9, endSeconds: 3.7999999 }, { startSeconds: 10.9, endSeconds: 14.2 }]
  const withPasses = (index, passes) => generated.map((sentence, at) => at === index ? { ...sentence, passes } : sentence)
  const follows = (sentences, given = clips) => sentencesFollowAlignment({ segmentId: 's', transcript: 'Hi. Bye.', sentences }, generated, given)
  const filled = [{ start: 2, end: 3.8 }, { start: 12, end: 14.2 }]
  assert.ok(follows(generated))
  assert.ok(follows(withPasses(1, filled)))
  assert.ok(follows(withPasses(0, [{ start: 0.9, end: 2.12 }, { start: 10.9, end: 12 }])))
  assert.ok(!follows(withPasses(1, filled), []), 'no reviewed clip')
  assert.ok(!follows(withPasses(1, [{ start: 2, end: 3.6 }, filled[1]])), 'does not reach the clip end')
  assert.ok(!follows(withPasses(1, [{ start: 1.9, end: 3.8 }, filled[1]])), 'runs into the sentence before')
  assert.ok(!follows(withPasses(1, [{ start: 2, end: 12 }, filled[1]]), [{ startSeconds: 0.9, endSeconds: 12 }, clips[1]]), 'longer than any gap the aligner fills')
})

// 旧切法在缩写的点断开的真例子（BUB-751，全库 11 段）；「|」是旧的断点，数字是第几段。
const ABBREVIATION_CUTS = ['Most sessions are at the East Gym – you can take bus No. |5.', 'I can take Bus No. |5 and get there in 15 minutes.',
  'And there’s a classic ballet going on at the David H. |Koch Theater.', 'The top selling book was The Good Earth by Pearl S. |Buck.',
  'I had a conversation with Wendy H. |Jones, a Scottish author.', 'You can see the Former Residence of Pearl S. |Buck where you will get a glimpse.',
  'Do you know where train car No. |3 is?', 'You should read this book, written by J. |K. |Simmons.', 'Suzie reached the Mt. |Qomolangma Base Camp.',
  'You could take the No. |205 bus – it goes there.', 'Stanford vs. |Duke women’s basketball.']
const storedCut = (marked, gap = 0.4) => {
  const text = marked.replaceAll('|', '')
  let from = 0
  return { transcript: text, sentences: marked.split('|').map((part, index) => {
    const en = part.trimEnd()
    const utf16Start = from
    from += part.length
    return { id: `s:${index + 1}`, en, zh: `译${index + 1}`, utf16Start, utf16End: utf16Start + en.length,
      passes: [{ start: index * 3, end: index * 3 + 3 - gap }] }
  }) }
}

test('a sentence sealed in two at an abbreviation reads as one and passes the seal check', async () => {
  const { listeningSentenceTargets } = await import('./import-pipeline/listening-sentence-align.mjs')
  const { sentencesFollowAlignment } = await import('../server/paper-import-ai/analyzeListening.mjs')
  for (const marked of ABBREVIATION_CUTS) for (const gap of [0, 1.56]) {
    const { transcript: text, sentences } = storedCut(marked, gap)
    const merged = mergeLineWrappedSentences(text, sentences)
    assert.deepEqual(merged.map(({ id, en, zh, mergedIds }) => ({ id, en, zh, mergedIds })),
      [{ id: 's:1', en: text, zh: sentences.map(({ zh }) => zh).join(''), mergedIds: sentences.map(({ id }) => id) }])
    assert.deepEqual(listeningSentenceTargets({ materials: [{ segmentId: 's', transcript: text }] })[0].sentences.map(({ en }) => en), [text])
    const [{ mergedIds, ...generated }] = merged
    assert.ok(sentencesFollowAlignment({ segmentId: 's', transcript: text, sentences }, [generated]))
    assert.ok(!sentencesFollowAlignment({ segmentId: 's', transcript: text, sentences }, [{ ...generated, passes: [{ ...generated.passes[0], start: 0.1 }] }]))
  }
})

test('connected-speech marks move with an abbreviation cut, also beside a printed wrap', () => {
  const { transcript: text, sentences } = storedCut('It is on at the David H. |Koch Theater during the\n|festival.')
  sentences[1].en = 'Koch Theater during the'
  assert.deepEqual(mergeLineWrappedSentences(text, sentences).map(({ en, mergedIds }) => [en, mergedIds]), [[text, ['s:1', 's:2', 's:3']]])
  const marks = mergeLineWrappedMarks(text, sentences, { 's:1': [{ type: 'link', from: 0, to: 5 }], 's:2': [{ type: 'weak', from: 5, to: 12 }], 's:3': [{ type: 'weak', from: 0, to: 8 }] })
  assert.deepEqual(marks['s:1'].map(({ from, to }) => text.slice(from, to)), ['It is', 'Theater', 'festival'])
})

test('a period that does end a sentence keeps two sentences', () => {
  for (const marked of ['Sounds like a solid Plan B. |Let’s keep an eye on it.', 'It leaves from Gate B. |The next train is late.', 'You will sing with Barry Z. |Can you confirm that?',
    'I only managed a B. |I can’t go there.', 'So do I. |I live near a busy road.', 'We start at 4:30 p.m. |Sure.', 'No. |10 minutes is enough.', 'That is a job, etc. |We went home.']) {
    const { transcript: text, sentences } = storedCut(marked)
    assert.equal(mergeLineWrappedSentences(text, sentences), sentences, marked)
  }
})
