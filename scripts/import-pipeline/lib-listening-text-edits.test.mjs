import assert from 'node:assert/strict'
import test from 'node:test'
import { assertNoOldWording, oldWording } from './lib-listening-old-wording.mjs'
import { connectedSpeechToRelabel, editListeningTexts, lostTranslations, refreshSentenceTimes, resplitSentences } from './lib-listening-text-edits.mjs'

const Q = 'question:listening:6'
const analysis = {
  schemaVersion: 'listening-analysis-v1', paperId: 'paper-x', materials: {
    'listening-text-6': { segmentId: 'listening-text-6', questionIds: [Q], transcript: 'M: I am stressed.\nW: Take a walk.',
      translationZh: '男：我很紧张。\n女：去散步。', summaryZh: '男士有压力，区分两人。',
      sentences: [{ id: 's:1', en: 'I am stressed.', zh: '我很紧张。', utf16Start: 3, passes: [{ start: 1, end: 2 }] }, { id: 's:2', en: 'Take a walk.', zh: '去散步。' }] },
    'listening-text-7': { segmentId: 'listening-text-7', questionIds: [], transcript: 'M: Hi.\nW: Bye.', translationZh: '“嗨。”〔注〕“再见。”', summaryZh: '打招呼。' },
  }, questions: { [Q]: { questionId: Q, segmentId: 'listening-text-6', officialAnswer: 'A', evidence: { quote: 'Take a walk.' }, stemTranslationZh: '他怎么了？',
    optionTranslationsZh: { A: '他紧张。' }, reasonZh: '女士说有压力，选 A。', distractors: [{ label: 'B', explanationZh: '没有说。' }] } },
}
const options = { [Q]: ['How is he?', 'He is stressed.', 'He is late.'] }
const bytes = Buffer.from(`${JSON.stringify(analysis, null, 2)}\n`)
const edit = (target, field, before, after) => ({ target, field, before, after, reason: '对过原文' })
const run = (...edits) => editListeningTexts(bytes, { paperId: 'paper-x', edits }, options).bytes.toString()
const T = 'listening-text-6'
const both = [edit(T, 'translationZh', '我很紧张', '我压力很大'), edit(T, 'sentences/s:1', '我很紧张', '我压力很大')]

test('several sentences change and every other byte stays', () => {
  const after = run(...both, edit(T, 'summaryZh', '，区分两人', ''), edit(Q, 'reasonZh', '女士说有压力', '男士说有压力（stressed）'),
    edit(Q, 'distractors/B', '没有说', '没有说迟到（late）'), edit(Q, 'optionTranslationsZh/A', '紧张', '压力大'), edit(Q, 'stemTranslationZh', '怎么了', '怎么样'))
  const expected = bytes.toString().replaceAll('我很紧张', '我压力很大').replace('，区分两人', '').replace('女士说有压力', '男士说有压力（stressed）')
    .replace('没有说', '没有说迟到（late）').replace('他紧张', '他压力大').replace('怎么了', '怎么样')
  assert.equal(after, expected)
})

test('English text, answers, evidence and times cannot be reached', () => {
  for (const [target, field, before] of [[T, 'transcript', 'walk'], [T, 'segmentId', 'text'], [T, 'questionIds', '6'], [T, 'sentences/s:1/en', 'stressed'], [T, 'sentences', '我'],
    [Q, 'officialAnswer', 'A'], [Q, 'evidence', 'walk'], [Q, 'evidence/quote', 'walk'], [Q, 'distractors/C', '没有'], [Q, 'recLabels', 'x'], ['__proto__', 'summaryZh', 'x'], ['listening-text-9', 'summaryZh', '打']]) {
    assert.throws(() => run(edit(target, field, before, '改')), /没有这个字段/u, `${target} ${field}`)
  }
})

test('one bad edit refuses them all', () => {
  assert.throws(() => run(...both, edit(Q, 'reasonZh', '没有这句', '改')), /一处也没改：\n第 3 处.*现有 0 次/u)
  assert.throws(() => run(edit(T, 'summaryZh', '士', '人'), edit(Q, 'reasonZh', '，', '。。'), edit(T, 'translationZh', '。', '！')), /现有 2 次/u)
  assert.throws(() => run(edit(Q, 'stemTranslationZh', '他怎么了？', '')), /空的/u)
  assert.throws(() => run({ ...both[0], reason: '' }), /五项/u)
  assert.throws(() => editListeningTexts(bytes, { paperId: 'paper-y', edits: both }, options), /paperId/u)
  assert.throws(() => editListeningTexts(Buffer.from(bytes.toString().replace('": ', '" : ')), { paperId: 'paper-x', edits: both }, options), /标准写法/u)
})

test('quoted English must stand in the script or the question', () => {
  assert.throws(() => run(edit(Q, 'reasonZh', '有压力', '有压力（very stressed）')), /「very stressed」/u)
  run(edit(Q, 'reasonZh', '有压力', '有压力（I am stressed）'))
})

test('the turns of a translation follow the script, and both copies change together', () => {
  assert.throws(() => run(edit(T, 'translationZh', '\n女：去散步。', '')), /行数或说话人/u)
  assert.throws(() => run(edit(T, 'translationZh', '女：', '男：')), /行数或说话人/u)
  assert.throws(() => run(edit(T, 'translationZh', '我很紧张', '我很紧张，女：你好')), /行数或说话人/u)
  assert.throws(() => run(both[0]), /只改了一边/u)
  assert.throws(() => run(both[1]), /只改了一边/u)
  assert.match(run(edit('listening-text-7', 'translationZh', '〔注〕', '')), /“嗨。”“再见。”/u)
})

test('English pieced together from single words is refused', () => {
  const walk = structuredClone(analysis)
  walk.questions[Q].reasonZh = '去散步（Take a walk）。'
  const tried = (before, after) => editListeningTexts(Buffer.from(JSON.stringify(walk)), { paperId: 'paper-x', edits: [edit(Q, 'reasonZh', before, after)] }, { [Q]: [null, 'He is stressed.'] })
  assert.throws(() => tried('a walk', 'walk'), /「Take walk」/u)
  assert.throws(() => tried('T', 'B'), /「Bake a walk」/u)
  assert.throws(() => tried('Take a walk', 'tress'), /「tress」/u)
  assert.throws(() => tried('Take a walk', 'ｈａｔｅ'), /「ｈａｔｅ」/u)
  tried('去散步', '选 A，去散步')
})

test('a change on one side only is refused, whatever the two copies said before', () => {
  assert.throws(() => run(edit(T, 'translationZh', '去散步。', '去散步。明天见。')), /只改了一边/u)
  assert.throws(() => run(edit(T, 'sentences/s:2', '去散步', '散步')), /只改了一边/u)
  const differ = structuredClone(analysis)
  differ.materials[T].sentences[1].zh = ''
  const tried = (...edits) => editListeningTexts(Buffer.from(JSON.stringify(differ)), { paperId: 'paper-x', edits }, options)
  assert.throws(() => tried(both[0]), /只改了一边/u)
  assert.throws(() => tried(both[1]), /只改了一边/u)
  tried(...both)
  // The second sentence has no Chinese of its own, so there is only the whole translation to change.
  tried(edit(T, 'translationZh', '去散步。', '去散散步。'))
  assert.throws(() => tried(edit(T, 'translationZh', '我很紧张。\n女：去散步。', '我很累。\n女：去散步。')), /只改了一边/u)
  // Unless the other sentence is worded differently in the whole: then nobody can tell which part is whose.
  differ.materials[T].translationZh = differ.materials[T].translationZh.replace('我很紧张', '我非常紧张')
  assert.throws(() => tried(edit(T, 'translationZh', '我非常紧张', '我很累')), /只改了一边/u)
})

test('two copies that differ can be brought together from either side', () => {
  const tried = (change, ...edits) => {
    const other = structuredClone(analysis)
    change(other.materials[T])
    return editListeningTexts(Buffer.from(JSON.stringify(other)), { paperId: 'paper-x', edits }, options)
  }
  tried(m => { m.translationZh += '\n注：人名沿用封存转写。' }, edit(T, 'translationZh', '\n注：人名沿用封存转写。', ''))
  tried(m => { m.translationZh = '男：我很紧张。' }, edit(T, 'translationZh', '我很紧张。', '我很紧张。\n女：去散步。'))
  tried(m => { m.sentences[1].zh = '去跑步。' }, edit(T, 'sentences/s:2', '跑步', '散步'))
  assert.throws(() => tried(m => { m.sentences[1].zh = '去跑步。' }, edit(T, 'translationZh', '紧张', '焦虑')), /请一次改到两边相同/u)
})

test('figures and contractions belong to the English they stand with', () => {
  const paid = structuredClone(analysis)
  paid.materials[T].transcript = "M: It was 50 dollars.\nW: I can't go."
  paid.questions[Q].reasonZh = '五十美元（50 dollars），去不了。'
  const tried = (before, after) => editListeningTexts(Buffer.from(JSON.stringify(paid)), { paperId: 'paper-x', edits: [edit(Q, 'reasonZh', before, after)] }, options)
  assert.throws(() => tried('50', '15'), /「15 dollars」/u)
  assert.throws(() => tried('去不了', '去得了（I can）'), /「I can」/u)
  tried('去不了', "去不了（I can't go）")
  paid.materials[T].transcript = 'M: 1,500 dollars, 10% off.\nW: The 9:15 train.'
  tried('去不了', '去不了（1,500 dollars，10% off，9:15 train）')
  for (const wrong of ['500 dollars', '20% off', '15 train', 'The 9']) assert.throws(() => tried('去不了', `去不了（${wrong}）`), /找不到/u)
})

test('edits that undo each other are refused', () => {
  const value = analysis.questions[Q].reasonZh
  assert.throws(() => run(edit(Q, 'reasonZh', value, '甲乙。'), edit(Q, 'reasonZh', '甲乙。', value)), /互相抵消/u)
})

test('a translation that runs on keeps its speakers', () => {
  const flat = structuredClone(analysis)
  flat.materials['listening-text-7'].translationZh = '男：嗨。女：再见。'
  const tried = (before, after) => editListeningTexts(Buffer.from(JSON.stringify(flat)), { paperId: 'paper-x', edits: [edit('listening-text-7', 'translationZh', before, after)] }, options)
  assert.throws(() => tried('女：', '男：'), /行数或说话人/u)
  assert.throws(() => tried('女：再见。', ''), /行数或说话人/u)
  tried('嗨', '你好')
})

test('the letter chosen is the official answer', () => {
  assert.throws(() => run(edit(Q, 'reasonZh', '选 A', '选 B')), /写选 B，答案是 A/u)
  run(edit(Q, 'reasonZh', '选 A', '所以选 A'))
})

test('named speakers keep their turns', () => {
  const named = structuredClone(analysis)
  Object.assign(named.materials[T], { transcript: 'Tom: I am stressed.\nAnn: Take a walk.', translationZh: '汤姆：我很紧张。\n安：去散步。' })
  assert.throws(() => editListeningTexts(Buffer.from(JSON.stringify(named)), { paperId: 'paper-x', edits: [
    edit(T, 'translationZh', '汤姆：', '安德：'), edit(T, 'translationZh', '安：', '汤姆：')] }, options), /行数或说话人/u)
})

test('changing the Chinese takes the times the aligner gives today, and stops on sentences that are not the same', () => {
  const row = (id, en, utf16Start, ...times) => ({ id, en, zh: '译。', speaker: 'M', utf16Start, utf16End: utf16Start + en.length, passes: times.map(start => ({ start, end: 5 })) })
  const paper = (...sentences) => Buffer.from(JSON.stringify({ materials: { [T]: { segmentId: T, questionIds: [], transcript: 'M: I am\nlate.\nM: Bye.', sentences } }, questions: {} }, null, 2))
  const aligned = (sentences, more) => [{ segment: T, sentences, passes: [{}], ...more }]
  const stored = paper(row(`${T}:1`, 'I am late.', 3, 1), row(`${T}:2`, 'Bye.', 17, 3))
  const now = [row(`${T}:1`, 'I am late.', 3, 1.4), row(`${T}:2`, 'Bye.', 17, 3)]
  const { bytes: fresh, changes } = refreshSentenceTimes(stored, aligned(now))
  assert.deepEqual(changes.map(({ id }) => id), [`${T}:1`])
  assert.equal(fresh.toString(), stored.toString().replace('"start": 1,', '"start": 1.4,'), 'nothing but the time differs')
  assert.equal(refreshSentenceTimes(fresh, aligned(now)).bytes, fresh)
  for (const other of [{ en: 'Else.' }, { id: `${T}:9` }, { speaker: 'W' }, { utf16Start: 4 }, { passes: [...now[0].passes, ...now[0].passes] }]) {
    assert.throws(() => refreshSentenceTimes(stored, aligned([{ ...now[0], ...other }, now[1]])), /一处也没改[^]*分句不一样/u)
  }
  assert.throws(() => refreshSentenceTimes(stored, aligned([now[0]])), /分句不一样/u)
  assert.throws(() => refreshSentenceTimes(stored, aligned(now, { degraded: true, reasons: ['没找到'] })), /没找到/u)
  assert.throws(() => refreshSentenceTimes(stored, []), /没有这一段/u)
  // Split where the paper broke the line: kept while its times are today's, never half old and half new.
  const wrapped = [row(`${T}:1`, 'I am', 3, 1), row(`${T}:2`, 'late.', 8, 2), row(`${T}:3`, 'Bye.', 17, 3)]
  const whole = start => [{ ...row(`${T}:1`, 'I am\nlate.', 3, start) }, row(`${T}:2`, 'Bye.', 17, 3)]
  const old = paper(...wrapped)
  assert.equal(refreshSentenceTimes(old, aligned(whole(1))).bytes, old)
  assert.throws(() => refreshSentenceTimes(old, aligned(whole(1.4), { passes: [{ former: { times: [[1, 5], [3, 5]] } }] })), /分句不一样/u)
  // Only the first or last words of a sentence moved since: the older times are right, and the segment is named.
  const edges = refreshSentenceTimes(old, aligned(whole(0.6), { passes: [{ edges: true, former: { times: [[1, 5], [3, 5]] } }] }))
  assert.equal(edges.bytes, old)
  assert.deepEqual(edges.kept, [T])
  assert.throws(() => refreshSentenceTimes(old, aligned(whole(0.6), { passes: [{ edges: true, former: { times: [[0.8, 5], [3, 5]], former: { times: [[1, 5], [3, 5]] } } }] })), /分句不一样/u)
})

test('a segment is named for new connected-speech marks when its words or its first reading move', () => {
  const paper = (...sentences) => ({ materials: { [T]: { sentences } } })
  const row = (en, start, second = 9) => ({ id: 's:1', en, passes: [{ start, end: 5 }, { start: second, end: 10 }] })
  const named = after => connectedSpeechToRelabel(paper(row('Hi.', 1)), paper(after))
  assert.deepEqual(named(row('Hi.', 1.004, 8)), [], 'the second reading carries no marks')
  assert.deepEqual(named(row('Hi.', 1.4)), [{ segment: T, sentences: ['s:1'] }])
  assert.deepEqual(named(row('Ho.', 1)), [{ segment: T, sentences: ['s:1'] }])
  assert.deepEqual(connectedSpeechToRelabel(paper(row('Hi.', 1)), { materials: { [T]: {} } }), [{ segment: T, sentences: [], unmarkable: true }])
  assert.deepEqual(connectedSpeechToRelabel(null, { materials: { [T]: {} } }), [])
})

test('a sentence stored without its Chinese takes what the whole translation has left', () => {
  const paper = (zh, rows, edits) => {
    const bare = structuredClone(analysis)
    Object.assign(bare.materials[T], { transcript: 'M: Tired.\nW: Walk.\nM: Sleep.', translationZh: zh, sentences: rows.map((row, i) => ({ id: `s:${i + 1}`, en: 'Hi.', ...(row ? { zh: row } : {}) })) })
    return JSON.parse(editListeningTexts(Buffer.from(JSON.stringify(bare)), { paperId: 'paper-x', edits }, options).bytes).materials[T].sentences.map(({ zh }) => zh)
  }
  const whole = '男：我很累。\n女：去散步。\n男：睡个好觉。', rows = ['我很累。', '去散步。', null]
  const fill = (id, zh) => edit(T, `sentences/s:${id}`, '', zh)
  assert.deepEqual(paper(whole, rows, [fill(3, '睡个好觉。')]), ['我很累。', '去散步。', '睡个好觉。'])
  assert.deepEqual(paper(whole, ['我累了。', '去散步。', null], [fill(3, '睡个好觉。')]), ['我累了。', '去散步。', '睡个好觉。'], 'another sentence is worded differently')
  for (const wrong of ['去散步。', '睡', '好觉。', '睡个大觉。']) {
    for (const first of ['我很累。', '我累了。']) assert.throws(() => paper(whole, [first, '去散步。', null], [fill(3, wrong)]), /这个位置的整句/u)
  }
  assert.throws(() => paper(whole, rows, [fill(3, '睡个好觉。'), edit(T, 'translationZh', '睡个好觉', '好好睡觉')]), /这个位置的整句/u)
  // Each at its own place, and nothing of the next one with it.
  const four = '我很累。去散步。睡个好觉。再见。'
  for (const [stored, ...fills] of [
    [['我累了。', '去散步。', null, '再见。'], fill(3, '我很累。')], [[null, '去散步。', null, '再见。'], fill(3, '我很累。')],
    [[null, '去散步。', null, '再见。'], fill(1, '我很'), fill(3, '累。睡个好觉。')], [['我很累。', null, null, '再见。'], fill(2, '去散步。睡个好觉。')],
    [['我很累。', null, null, '再见。'], fill(2, '去散'), fill(3, '步。睡个好觉。')],
  ]) assert.throws(() => paper(four, stored, fills), /这个位置的整句/u)
  assert.equal(paper('行，好的。没问题。好的。', [null, '好的。'], [fill(1, '行，好的。没问题。')])[0], '行，好的。没问题。')
  assert.deepEqual(paper('好的。再见。好的。', [null, null, '好的。'], [fill(1, '好的。'), fill(2, '再见。')]), ['好的。', '再见。', '好的。'])
  assert.throws(() => paper(whole, rows, [fill(3, '男：睡个好觉。')]), /不带/u)
  for (const field of ['sentences/s:1', 'sentences/s:9', 'summaryZh']) assert.throws(() => paper(whole, rows, [edit(T, field, '', '去散步。')]), /才能是空的/u)
  assert.throws(() => paper(whole, rows, [edit(T, 'summaryZh', ' ', '去散步。')]), /五项/u)
})

test('a passage stored without sentences takes them with all their Chinese, or not at all (BUB-748)', () => {
  const S = 'listening-text-7', stored = structuredClone(analysis)
  stored.materials[S].translationZh = '男：嗨。\n女：再见。'
  const at = (id, en, speaker, utf16Start, start, more) => ({ id, en, speaker, utf16Start, utf16End: utf16Start + en.length, passes: [{ start, end: start + 1, from: 'apple', ...more }] })
  const aligned = (more, whole = {}) => [{ segment: S, degraded: false, reasons: [], passes: [], sentences: [at('l:1', 'Hi.', 'M', 3, 1), at('l:2', 'Bye.', 'W', 10, 3, more)], ...whole }]
  const fill = (list, now = aligned()) => JSON.parse(editListeningTexts(Buffer.from(JSON.stringify(stored)), { paperId: 'paper-x',
    edits: list.map(([id, zh]) => edit(S, `sentences/${id}`, '', zh)) }, options, now).bytes)
  const both = [['l:1', '嗨。'], ['l:2', '再见。']]
  const filled = fill(both)
  assert.deepEqual(filled.materials[S].sentences, [
    { id: 'l:1', en: 'Hi.', zh: '嗨。', speaker: 'M', utf16Start: 3, utf16End: 6, passes: [{ start: 1, end: 2 }] },
    { id: 'l:2', en: 'Bye.', zh: '再见。', speaker: 'W', utf16Start: 10, utf16End: 14, passes: [{ start: 3, end: 4 }] }])
  delete filled.materials[S].sentences
  assert.deepEqual(filled, stored, 'nothing else changes')
  assert.throws(() => fill([both[0]]), /一句不缺，还差 l:2 Bye\./u)
  assert.throws(() => fill([both[0], ['l:2', '拜拜。']]), /字也一样/u)
  assert.throws(() => fill([both[0], ['l:2', '再'], ['l:3', '见。']]), /才能是空的/u)
  assert.throws(() => fill(both, []), /没有这一段/u)
  assert.throws(() => fill(both, aligned({ interpolated: true })), /对不上词的句子：l:2 Bye\./u)
  assert.throws(() => fill(both, aligned({ lost: true }, { degraded: true, reasons: ['pass 1: match below 80%'] })), /below 80%；对不上词的句子：l:2/u)
})

test('a sentence that had its Chinese and has it no longer is named; one that never had it is not', () => {
  const paper = rows => ({ materials: { [T]: { sentences: rows.map(([en, zh], i) => ({ id: `s:${i + 1}`, en, ...(zh ? { zh } : {}) })) } } })
  const lost = (before, after) => lostTranslations(paper(before), paper(after)).map(({ id }) => id)
  const old = [['I am', '我'], ['late.', '迟到了。'], ['Bye.']]
  assert.deepEqual(lost(old, [['I am\nlate.', '我迟到了。'], ['Bye.']]), [])
  assert.deepEqual(lost(old, [['I am\nlate.'], ['Bye.']]), ['s:1'])
  assert.deepEqual(lost(old, []), ['整段'])
  assert.deepEqual(lost([['Hi.']], [['Ho.']]), [])
  // Never had it: reworded, joined or split, it still never had it.
  const kept = ['Good to hear.', '真好。']
  assert.deepEqual(lost([kept, ['See you to-morrow.']], [kept, ['See you tomorrow.']]), [])
  assert.deepEqual(lost([kept, ['See you'], ['tomorrow then.']], [kept, ['See you\ntomorrow then.']]), [])
  assert.deepEqual(lost([kept, ['See you. Bye now.']], [kept, ['See you.'], ['Bye now.']]), [])
  // The same words twice are told apart by their place; a sentence with no word in common by what is left there.
  assert.deepEqual(lost([['Yes.', '是。'], kept, ['Yes.']], [['Yes.'], kept, ['Yes.']]), ['s:1'])
  assert.deepEqual(lost([['Yes.', '是。'], kept], [['Yeah.'], kept]), ['s:1'])
  assert.deepEqual(lost([kept], [kept, ['Quite new.']]), [], 'a sentence that was not there had none')
})

test('notes that still quote what only the old transcript said are found; the words the paper prints are not', () => {
  const lecture = (transcript, more = {}, question = {}) => ({ materials: { [T]: { segmentId: T, questionIds: [Q], transcript, translationZh: '男：好。', ...more } },
    questions: { [Q]: { questionId: Q, officialAnswer: 'A', reasonZh: '选 A。', ...question } } })
  const left = (was, now, more, question, printed = {}) => oldWording(lecture(was), lecture(now, more, question), printed).map(({ at, quote }) => `${at} ${quote}`)
  // 2021 新高考Ⅰ, 2024 新高考Ⅰ and 2023 浙江 1 月.
  const garden = ['M: He smelt the flowers.', 'M: He smelled the flowers.']
  assert.deepEqual(left(...garden, {}, { distractors: [{ label: 'A', explanationZh: '他只是闻了闻（smelt the flowers）。' }] }), [`${Q}/distractors/0/explanationZh smelt the flowers`])
  assert.deepEqual(left(...garden, {}, { reasonZh: '动词 smell，花 the flowers，选 A。' }), [])
  const train = ['W: No, the next train leaves at 9:45 at platform 11.', 'W: No, the next train leaves at a quarter to ten at platform 11.']
  const options = { [Q]: ['When does it leave?', 'At 9:45.', 'At 11:00.'] }
  assert.deepEqual(left(...train, {}, { reasonZh: '她说 the next train leaves at 9:45，选 A。' }, options), [`${Q}/reasonZh the next train leaves at 9:45`])
  assert.deepEqual(left(...train, {}, { reasonZh: '车 leave at 9:45，选 A。' }, options), [`${Q}/reasonZh leave at 9:45`], 'in another form')
  assert.deepEqual(left(...train, {}, { reasonZh: 'a quarter to ten 就是 at 9:45，选 A。' }, options), [])
  const actor = ['W: Andy Clarkes – the leading actor.', 'W: Andy Clarks – the leading actor.']
  assert.deepEqual(left(...actor, { translationZh: '女：Andy Clarkes，主演。', sentences: [{ id: 's:1', en: 'Andy Clarks – the leading actor.', zh: 'Andy Clarkes，主演。', speaker: 'W' }] }, { reasonZh: 'Mr. Clarke 是主演，Clarks’ 剧，选 A。' }),
    [`${T}/translationZh Andy Clarkes`, `${T}/sentences/0/zh Andy Clarkes`, `${Q}/reasonZh Mr. Clarke`])
  // Other marks, a note on a new field, and words left out.
  assert.deepEqual(left('M: You didn’t ask Stella, did you?', 'M: You asked Stella, did you?', { vocabulary: [{ word: "didn't ask", zh: '没问' }] }), [`${T}/vocabulary/0/word didn't ask`])
  assert.deepEqual(left('M: You get to the car now.', 'M: You get out of the car now.', { summaryZh: '他 get … to the car。' }), [`${T}/summaryZh get … to the car`])
  // Figures in the Chinese, a speaker mark and several sentences in one quote.
  const moved = ['W: It leaves at 9:45, gate 6.', 'W: It leaves at 9:50, gate 6.']
  assert.deepEqual(left(...moved, { summaryZh: '火车 9：45 出发，6 号口。' }), [`${T}/summaryZh 9:45`])
  assert.deepEqual(left(...moved, { summaryZh: '火车 9:45 出发。' }, {}, options), [])
  assert.deepEqual(left(...moved, { summaryZh: 'leaves at 9:45，选 A。' }), [`${T}/summaryZh leaves at 9:45`])
  assert.deepEqual(left(...moved, { summaryZh: 'leaves at 9:45，就是 9:45，10:30 到，9点45 走。' }), [`${T}/summaryZh leaves at 9:45`, `${T}/summaryZh 9:45`])
  assert.deepEqual(left('M: 5,000 people.', 'M: 6,000 people.', { summaryZh: '来了 5000 人，5,000 张票。' }), [`${T}/summaryZh 5000`, `${T}/summaryZh 5,000`])
  assert.deepEqual(left('M: Mr. Lee met Mr. Ray and Lee.', 'M: Mr. Roy met Mr. Ray and Lee.', { summaryZh: '见了 Mr. Lee。' }), [`${T}/summaryZh Mr. Lee`])
  assert.deepEqual(left('M: How old is he?\nW: He is ten.', 'M: How old is he?\nW: He is six.', { summaryZh: 'How old is he? W: He is ten' }), [`${T}/summaryZh How old is he? W: He is ten`])
  // The number printed in front of the first speaker went; the lines quoted after it did not.
  assert.deepEqual(left('4. M: We got 18 kilos.\nW: Not bad.', 'M: We got 18 kilos.\nW: Not bad.', { summaryZh: 'M: We got 18 kilos.' }), [])
  assert.deepEqual(left('10. Hi, friends!', 'Hi, friends!', { summaryZh: '全程 10 公里。' }), [])
  // A segment that did not change is not read.
  assert.deepEqual(left('M: Hi.', 'M: Hi.', { summaryZh: 'smelt' }), [])
  assert.deepEqual(oldWording(null, lecture('M: Hi.')), [])
})

test('old wording stops the repair until it is changed or let through with a reason', () => {
  const lecture = (transcript, summaryZh) => ({ materials: { [T]: { questionIds: [], transcript, summaryZh } }, questions: {} })
  const was = lecture('M: He smelt it.', ''), now = lecture('M: He smelled it.', '他 smelt it。')
  const item = { at: `${T}/summaryZh`, quote: 'smelt it' }
  assert.throws(() => assertNoOldWording(was, now, {}), /这 1 处还引着旧写法[^]*smelt it/u)
  assert.throws(() => assertNoOldWording(was, now, {}, [item]), /理由写中文/u)
  assert.throws(() => assertNoOldWording(was, lecture('M: He smelled it.', '他闻了。'), {}, [{ ...item, reason: '讲词形' }]), /对不上现在的讲评/u)
  assert.deepEqual(assertNoOldWording(was, now, {}, [{ ...item, reason: '讲词形' }]), [{ ...item, reason: '讲词形' }])
})

test('divided or joined sentences take the Chinese that stood there, and nothing else', () => {
  const at = (utf16Start, utf16End, more = {}) => ({ id: `s:${utf16Start}`, en: `${utf16Start}`, utf16Start, utf16End, ...more })
  const paper = (...zh) => ({ sentences: zh.map((one, n) => at(n * 10, n * 10 + 9, { zh: one })), translationZh: zh.join('') })
  // The first of three sentences is divided at 5.
  const divide = (material, given, now = [at(0, 4), at(5, 9), ...material.sentences.slice(1)]) => resplitSentences(material, now, given)
  const old = paper('我来了，他走了。', '天很冷。', '她笑了。')
  const done = divide(old, { 's:0': '我来了。', 's:5': '他走了。' })
  assert.deepEqual([done.sentences.map(({ zh }) => zh), done.translationZh], [['我来了。', '他走了。', '天很冷。', '她笑了。'], '我来了。他走了。天很冷。她笑了。'])
  for (const [given, why] of [[{ 's:0': '我来了。' }, /还差 s:5/u], [{ 's:0': '我来了。', 's:5': '她走了。' }, /原来的字/u], [{ 's:0': '我来了。', 's:5': '他走。' }, /原来的字/u],
    [{ 's:0': '。', 's:5': '我来了，他走了。' }, /s:0 的译文要有字/u], [{ 's:0': '...', 's:5': '我来了，他走了。' }, /译文要有字/u], [{ 's:0': '女：我来了。', 's:5': '他走了。' }, /译文要有字/u], [{ 's:0': '我来了。', 's:5': '他走了，天很冷。' }, /原来的字/u],
    [{ 's:0': '我来了。', 's:5': '他走了。', 's:10': '天很冷。' }, /不是这次拆开/u], [{ 's:0': '我来了。', 's:5': '他走了。', 'x:1': '多的。' }, /不是这次拆开/u]]) assert.match(divide(old, given).problem, why)
  // Signs of a number are words, not marks.
  for (const [zh, wrong] of [['给你3.5美元，走吧。', '给你35美元。'], ['打5%的折，走吧。', '打5的折。'], ['8:30见，走吧。', '830见。'], ['8：30见，走吧。', '830见。'], ['有-5℃，走吧。', '有5。'], ['比分三：二，走吧。', '比分三二。'], ['在New York，走吧。', '在NewYork。']]) {
    assert.match(divide(paper(zh), { 's:0': wrong, 's:5': '走吧。' }).problem, /原来的字/u, zh)
    assert.equal(divide(paper(zh), { 's:0': `${zh.split('，')[0]}。`, 's:5': '走吧。' }).problem, undefined, zh)
  }
  // The boundary moves: the sentence that swallowed a whole old one kept its Chinese, and has to be given all the same.
  const moved = [at(0, 15, { zh: '我来了，他走了。' }), at(16, 19), old.sentences[2]]
  assert.match(divide(old, { 's:16': '天很冷。' }, moved).problem, /还差 s:0/u)
  assert.equal(divide(old, { 's:0': '我来了，他走了，天。', 's:16': '很冷。' }, moved).translationZh, '我来了，他走了，天。很冷。她笑了。')
  // Two joined ones need nothing, or may be given with another mark.
  const joined = [at(0, 19), old.sentences[2]]
  assert.equal(divide(old, {}, joined).sentences[0].zh, '我来了，他走了。天很冷。')
  assert.equal(divide(old, { 's:0': '我来了，他走了，天很冷。' }, joined).translationZh, '我来了，他走了，天很冷。她笑了。')
  assert.match(divide(old, {}, null).problem, /对不出/u)
  assert.match(divide({ ...old, sentences: [at(0, 9, { zh: '好。' }), at(10, 19)] }, {}).problem, /不全/u)
  // One stored without its Chinese takes it from the whole translation, when its neighbours fix the place.
  const gap = (...missing) => ({ ...old, sentences: old.sentences.map((one, n) => missing.includes(n) ? { ...one, zh: undefined } : one) })
  const split = { 's:0': '我来了。', 's:5': '他走了。' }
  assert.deepEqual(divide(gap(1), split).sentences.map(({ zh }) => zh), ['我来了。', '他走了。', '天很冷。', '她笑了。'])
  assert.equal(divide(gap(0), split).translationZh, '我来了。他走了。天很冷。她笑了。', 'the divided one itself')
  assert.match(divide(gap(1, 2), split).problem, /不全/u, 'two side by side')
  assert.match(divide({ ...gap(1), translationZh: '别的说法。' }, split).problem, /不全/u)
  assert.match(divide({ ...gap(1), translationZh: '我来了，他走了。天很冷，她笑了。' }, split).problem, /不全/u, 'no whole sentence stands there')
  assert.match(divide({ ...gap(1), translationZh: '我来了，他走了。她在 New York 住。她笑了。' }, split).problem, /不全/u, 'its spaces cannot be told')
  assert.match(divide({ ...gap(1), translationZh: '我来了，他走了。女：天很冷。她笑了。' }, split).problem, /不全/u, 'a label inside the line')
  const again = paper('好。', '甲。', '好。', '乙。')
  again.sentences[1].zh = again.sentences[3].zh = undefined
  assert.match(divide({ ...again, translationZh: '好。甲。好。丙。好。乙。' }, split).problem, /不全/u, 'more than one place')
  // The two copies already differed: the whole translation stays as it is.
  assert.equal(divide({ ...old, translationZh: '别的说法。' }, { 's:0': '我来了。', 's:5': '他走了。' }).translationZh, '别的说法。')
  assert.match(divide(paper('好。', '好。'), { 's:0': '好', 's:5': '。' }).problem, /译文要有字/u)
  assert.match(divide(paper('好，来。', '好，来。'), { 's:0': '好。', 's:5': '来。' }).problem, /不是正好一处/u)
})
