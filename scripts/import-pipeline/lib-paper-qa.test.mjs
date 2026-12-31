import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { openPaperQaFailures, readPaperQaDecisions, runPaperQa, summarizePaperQa, withRecordingCheckQa } from './lib-paper-qa.mjs'

const report = {
  issues: [
    { key: 'a1', ruleId: 'T1.straight-double-quote', level: 'fail', message: '直双引号', excerpt: 'said, "Go', products: [{ product: 'largeComplete', page: 3 }] },
    { key: 'b2', ruleId: 'P1.orphan-chars', level: 'fail', message: '标题末行只剩「题」', excerpt: '题', products: [{ product: 'answerOnly', page: 1 }] },
    { key: 'c3', ruleId: 'S1.paragraph-split', level: 'candidate', message: '疑似误拆段', excerpt: 'were able ⏎ to', products: [{ product: 'economy8' }] },
  ],
}

test('a fail blocks until decided with a reason; candidates never block', (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'paper-qa-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = path.join(dir, 'paper-qa-decisions.json')
  assert.deepEqual(openPaperQaFailures(report, readPaperQaDecisions(file), []).map((issue) => issue.key), ['a1', 'b2'])
  writeFileSync(file, JSON.stringify({ decisions: [{ key: 'b2', decision: 'code-issue', reason: '纯答案版标题换行是渲染代码问题' }] }))
  const decisions = readPaperQaDecisions(file)
  assert.deepEqual(openPaperQaFailures(report, decisions, []).map((issue) => issue.key), ['a1'])
  const summary = summarizePaperQa(report, decisions, [])
  assert.match(summary.text, /须处理 1 处，已表态 1 处，全站代码问题 0 处（已登记，不拦），候选 1 处/u)
  assert.match(summary.text, /T1\.straight-double-quote ×1/u)
  writeFileSync(file, JSON.stringify({ decisions: [{ key: 'a1', decision: 'fixed', reason: 'x' }] }))
  assert.throws(() => readPaperQaDecisions(file), /source-as-is 或 code-issue/u)
  writeFileSync(file, JSON.stringify({ decisions: [{ key: 'a1', decision: 'source-as-is', reason: ' ' }] }))
  assert.throws(() => readPaperQaDecisions(file), /reason/u)
})

test('missing or non-PDF products are listed as skipped, and the lecture is never checked', (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'paper-qa-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  mkdirSync(path.join(dir, 'products'))
  writeFileSync(path.join(dir, 'products/economy8.pdf'), '{"fixture":true}')
  const result = runPaperQa({ paperDir: dir, products: ['largeComplete', 'economy8', 'analysis'] })
  assert.deepEqual(result.products, [])
  assert.deepEqual(result.skipped, ['largeComplete', 'economy8'])
  assert.deepEqual(result.issues, [])
  assert.match(summarizePaperQa(result, new Map()).text, /跳过（缺文件或不是 PDF）：largeComplete、economy8/u)
})

test('a transcript not checked against the recording stops the paper and cannot be decided away', () => {
  const checked = withRecordingCheckQa({ issues: [] }, [{ segmentId: 't1', code: 'NO_REASON', message: 't1 【balls】' }])
  assert.equal(openPaperQaFailures(checked, new Map(), []).length, 1)
  const decided = new Map([[checked.issues[0].key, { decision: 'source-as-is', reason: '听过' }], ['rule:L0.recording-check', { decision: 'code-issue', reason: '听过' }]])
  assert.equal(openPaperQaFailures(checked, decided, []).length, 1)
})

test('a rule-wide decision covers every spot of that rule', () => {
  const decisions = new Map([['rule:P1.orphan-chars', { decision: 'code-issue', reason: '渲染代码问题，另有工单' }]])
  assert.deepEqual(openPaperQaFailures(report, decisions, []).map((issue) => issue.key), ['a1'])
})

test('registered site-wide code issues are reported but never asked of a paper', () => {
  // P1 is registered for every product; T5 heading spacing only for the answer-only edition.
  assert.deepEqual(openPaperQaFailures(report, new Map()).map((issue) => issue.key), ['a1'])
  const summary = summarizePaperQa(report, new Map())
  assert.match(summary.text, /须处理 1 处，已表态 0 处，全站代码问题 1 处（已登记，不拦）/u)
  const heading = (product) => ({ key: product, ruleId: 'T5.section-heading-spacing', level: 'fail', message: '', excerpt: '', products: [{ product }] })
  assert.deepEqual(openPaperQaFailures({ issues: [heading('answerOnly'), heading('largeComplete')] }, new Map()).map((issue) => issue.key), ['largeComplete'])
})

test('a PDF blank number spaced from its mark is an extraction artifact, a real spaced mark still blocks', () => {
  const issues = { issues: [
    { key: 'n3', ruleId: 'T3.space-before-punctuation', level: 'fail', message: '标点前空格', excerpt: 'thers: 36 . But', products: [{ product: 'largeComplete', page: 8 }] },
    { key: 'r4', ruleId: 'T3.space-before-punctuation', level: 'fail', message: '标点前空格', excerpt: 'at him , and', products: [{ product: 'largeComplete', page: 3 }] },
  ] }
  assert.deepEqual(openPaperQaFailures(issues, new Map(), []).map((issue) => issue.key), ['r4'])
  assert.deepEqual(summarizePaperQa(issues, new Map(), []).siteWide.map((issue) => issue.key), ['n3'])
})

test('A1 on the effective materialization: a grammar answer capitalized mid-sentence', async () => {
  const { dataQaIssues } = await import('./lib-paper-qa.mjs')
  const materialization = {
    groups: [{ family: 'grammar-fill', blocks: [{ kind: 'paragraph', content: [
      { kind: 'text', text: 'The trip, ' }, { kind: 'blank_ref', blankId: 'b60' }, { kind: 'text', text: ' (compare) with last year, was cheap. ' },
      { kind: 'blank_ref', blankId: 'b61' }, { kind: 'text', text: ' (we) went home.' },
    ] }], questions: [
      { questionId: 'q60', canonicalNumber: 60, blankId: 'b60' }, { questionId: 'q61', canonicalNumber: 61, blankId: 'b61' },
    ] }],
    answers: [{ questionId: 'q60', value: 'Compared' }, { questionId: 'q61', value: 'We' }],
  }
  const issues = dataQaIssues(materialization)
  assert.deepEqual(issues.map((issue) => [issue.ruleId, issue.level, issue.products[0].product]),
    [['A1.grammar-answer-capitalized-mid-sentence', 'fail', 'data']])
  assert.match(issues[0].message, /compared/u)
})

test('A1: a proper adjective from a capitalized prompt and a sentence-initial answer pass', async () => {
  const { dataQaIssues } = await import('./lib-paper-qa.mjs')
  const issues = dataQaIssues({
    groups: [{ family: 'grammar-fill', blocks: [{ kind: 'paragraph', content: [
      { kind: 'text', text: 'He loves ' }, { kind: 'blank_ref', blankId: 'b56' }, { kind: 'text', text: ' (China) food. ' },
      { kind: 'blank_ref', blankId: 'b57' }, { kind: 'text', text: ' (what) a day!' },
    ] }], questions: [
      { questionId: 'q56', canonicalNumber: 56, blankId: 'b56', prompt: 'China' },
      { questionId: 'q57', canonicalNumber: 57, blankId: 'b57', prompt: 'what' },
    ] }],
    answers: [{ questionId: 'q56', value: 'Chinese' }, { questionId: 'q57', value: 'What' }],
  })
  // answerKey.mjs exempts a capitalized hint itself since f14c6bd4; the prompt fallback in
  // dataQaIssues only ever lowers a finding, so neither reports here.
  assert.deepEqual(issues, [])
})

test('WS1/WS2 on the effective materialization text (太原 2025 二模 「struc k」)', async () => {
  const { dataQaIssues, storedTextIssues } = await import('./lib-paper-qa.mjs')
  const text = 'The old tree was struc k by lightning. Many problems. leaving the town.'
  const issues = dataQaIssues({ groups: [{ family: 'reading', blocks: [], questions: [], writingTask: { material: [text, text] } }], answers: [] })
  assert.deepEqual(issues.map((issue) => issue.ruleId), ['WS1.split-word', 'WS2.period-before-lowercase'])

  // One rule for this mistake, and a transcript is set by the recording, whatever the source prints.
  assert.deepEqual(storedTextIssues({ groups: [{ family: 'reading', blocks: [], questions: [], writingTask: { material: [text] } }], answers: [] }), [])
  assert.match(issues[1].message, /对照原卷/u)
  const heard = dataQaIssues({ groups: [], answers: [], listening: { questions: [], transcript: [{ segmentId: 's1', text: 'M: Yeah. but I left.' }] } })
  assert.match(heard.find((issue) => issue.ruleId === 'WS2.period-before-lowercase').message, /照录音的停顿定/u)

  // Papers in progress hold decisions under the names these rules had before BUB-679.
  const open = (keys) => openPaperQaFailures({ issues }, new Map(keys.map((key) => [key, { key }])), []).map((issue) => issue.ruleId)
  const oldKey = (ruleId, excerpt) => createHash('sha256').update(`${ruleId}\n${excerpt.replace(/\s+/gu, '')}`).digest('hex').slice(0, 16)
  assert.deepEqual(open([]), ['WS1.split-word', 'WS2.period-before-lowercase'])
  assert.deepEqual(open([oldKey('W1.split-word', issues[0].excerpt)]), ['WS2.period-before-lowercase'])
  assert.deepEqual(open(['rule:W1.split-word', oldKey('W2.period-before-lowercase', issues[1].excerpt)]), [])
  assert.deepEqual(open(['rule:undefined', 'undefined']), ['WS1.split-word', 'WS2.period-before-lowercase'])
})

test('after an article a full dictionary turns a rarer whole word into a reminder, asked now or after the scan', async () => {
  const { dataQaIssues, settleWords } = await import('./lib-paper-qa.mjs')
  const materialization = { groups: [{ family: 'reading', blocks: [], questions: [], writingTask: { material: ['It was a lone boy. The struc k tree needs an MA in help on May 28th in. The inter national school helps.'] } }], answers: [] }
  // The full dictionary lists fragments too: those stay a must-fix.
  const full = new Set(['lone', 'struc', 'inter'])
  const words = new Set(['alone', 'a', 'it', 'was', 'boy', 'the', 'struck', 'tree', 'needs', 'help', 'on', 'may', 'in', 'main', 'thin', 'national', 'international'])
  const run = (options) => dataQaIssues(materialization, { words, ...options })
  const names = (issues) => issues.map((issue) => `${issue.level} ${/「([^」]+)」/u.exec(issue.message)[1]}`)
  assert.deepEqual(names(run({ isKnown: (word) => full.has(word) })), ['candidate a lone', 'fail struc k', 'fail inter national'])
  assert.deepEqual(names(run({ isKnown: null })), ['fail a lone', 'fail struc k', 'fail inter national'])
  // The library scan asks the dictionary afterwards and comes to the same answer.
  assert.deepEqual(names(settleWords(run({ isKnown: null }), (word) => full.has(word))), names(run({ isKnown: (word) => full.has(word) })))
})

test('WS3: a word the full dictionary knows is no finding, asked now or after the scan', async () => {
  const { dataQaIssues, settleWords } = await import('./lib-paper-qa.mjs')
  const materialization = { groups: [{ family: 'reading', blocks: [], questions: [], writingTask: { material: ['We live onthe coast, a few inlaid with shells.'] } }], answers: [] }
  const words = new Set(['we', 'live', 'on', 'the', 'coast', 'a', 'few', 'with', 'shells', 'in', 'laid'])
  const isKnown = (word) => word === 'inlaid'
  const found = (issues) => issues.filter(({ ruleId }) => ruleId === 'WS3.glued-words').map(({ level, message }) => `${level} ${/「([^」]+)」/u.exec(message)[1]}`)
  assert.deepEqual(found(dataQaIssues(materialization, { words, isKnown })), ['fail onthe'])
  assert.deepEqual(found(dataQaIssues(materialization, { words, isKnown: null })), ['fail onthe', 'candidate inlaid'])
  assert.deepEqual(found(settleWords(dataQaIssues(materialization, { words, isKnown: null }), isKnown)), ['fail onthe'])
})

test('the walk rules on stored text: options, long paragraphs, titles, seven choices, page marks (BUB-679)', async () => {
  const { dataQaIssues } = await import('./lib-paper-qa.mjs')
  const paragraph = (blockId, text, role = 'body') => ({ kind: 'paragraph', role, blockId, content: [{ kind: 'text', text }] })
  const options = (...texts) => texts.map((text, index) => ({ label: 'ABCD'[index], text }))
  const materialization = {
    groups: [
      { family: 'reading', blocks: [paragraph('t', 'The Power of Trees'), paragraph('l1', `Word ${'word '.repeat(119).trim()}`), paragraph('l2', `Word ${'word '.repeat(119).trim()}`)],
        questions: [{ questionId: 'q1', canonicalNumber: 21, options: options('To go.', 'To stay.', 'To leave') }, { questionId: 'q2', canonicalNumber: 22, options: options('Why go?', 'Trees') }] },
      { family: 'reading', blocks: [paragraph('t2', 'A Day Out', 'title')], questions: [] },
      { family: 'seven-choices', optionBank: [{ label: 'A', text: 'It is cheap.' }, { label: 'B', text: 'It is easy' }],
        questions: [{ questionId: 's1', canonicalNumber: 36, blankId: 'b1' }, { questionId: 's2', canonicalNumber: 37, blankId: 'b2' }],
        blocks: [{ kind: 'paragraph', role: 'body', blockId: 's', content: [{ kind: 'text', text: 'Walk to work. ' }, { kind: 'blank_ref', blankId: 'b1' }, { kind: 'text', text: '. Try it. ' },
          { kind: 'blank_ref', blankId: 'b2' }, { kind: 'text', text: ' You will see.' }] }] },
    ],
    answers: [{ questionId: 's1', value: 'A' }, { questionId: 's2', value: 'B' }],
    listening: { transcript: [{ segmentId: 'segment-6', text: 'W: Hello there.\nLee ee ee\nM: Hi.' }], questions: [{ questionId: 'l1', canonicalNumber: 1, options: options('At 8.', 'At 9') }] },
  }
  const run = (options) => dataQaIssues(materialization, { words: new Set(), ...options }).map((issue) => [issue.ruleId, issue.level])
  const joins = [{ fragments: [{ blockId: 'l1' }, { blockId: 'l2' }] }]
  assert.deepEqual(run({}), [['X6.turn-cut', 'candidate'], ['W4.option-period-mismatch', 'fail'], ['W4.option-period-mismatch', 'fail'],
    ['S4.seven-double-terminal', 'fail'], ['S4.seven-missing-terminal', 'candidate'], ['W12.title-as-body', 'candidate']])
  assert.deepEqual(run({ pageMarks: new Set(['Lee ee ee']), paragraphJoins: joins }).filter(([ruleId]) => /^(X4|W8)/u.test(ruleId)),
    [['X4.page-mark', 'fail'], ['W8.paragraph-not-split', 'candidate']])
})

test('half a bracket and a name printed two ways are judged on the whole passage (BUB-679)', async () => {
  const { dataQaIssues } = await import('./lib-paper-qa.mjs')
  const paragraph = (blockId, text) => ({ kind: 'paragraph', role: 'body', blockId, content: [{ kind: 'text', text }] })
  const run = (...texts) => dataQaIssues({ groups: [{ groupId: 'g', family: 'reading', questions: [{ questionId: 'q', canonicalNumber: 21, stem: 'What did Smartling do?' }], blocks: texts.map((text, index) => paragraph(`b${index}`, text)) }], answers: [] }, { words: new Set() })
    .filter(({ ruleId }) => /brackets|near-name/u.test(ruleId)).map(({ ruleId, level }) => [ruleId, level])
  assert.deepEqual(run('Smartling sells tools (see below.', 'A study by Smarting agrees.'), [['T7.near-name', 'candidate'], ['T7.unbalanced-brackets', 'candidate']])
  assert.deepEqual(run('Smartling sells tools (see', 'below).'), [])
})

test('X5: two turns in a row by the same speaker ask for a look, a talk by one person does not (BUB-679)', async () => {
  const { sameSpeakerTwice } = await import('../../shared/paper-qa/dataText.mjs')
  assert.deepEqual(sameSpeakerTwice('M: Shall we eat?\nW: Look, we have time.\nW: Forget that. I know a place.'), [{ before: 'W: Look, we have time.', line: 'W: Forget that. I know a place.' }])
  assert.deepEqual(sameSpeakerTwice('W: Yes, sure. M: Here I am in a balloon.\nW: When did you do that?'), [])
  assert.deepEqual(sameSpeakerTwice('W: She was 18.\nW: In 2021, she made an app.\nW: It helps.'), [])
  assert.deepEqual(sameSpeakerTwice('M: Is there a shop?\nM: Yes, over there.'), [{ before: 'M: Is there a shop?', line: 'M: Yes, over there.' }])
  const { dataQaIssues } = await import('./lib-paper-qa.mjs')
  const { routeOf } = await import('../../shared/paper-qa/walkFindings.mjs')
  const [issue] = dataQaIssues({ groups: [], listening: { transcript: [{ segmentId: 'segment-1', text: 'M: Hi.\nM: Bye.\nW: Oh.' }] } }, { words: new Set() })
  assert.equal(issue.excerpt, 'M: Hi. / M: Bye.')
  assert.deepEqual([issue.ruleId, issue.level, routeOf(issue.ruleId).route, routeOf('E1.essay-text-in-label').route],
    ['X5.same-speaker-twice', 'candidate', 'source-check', 'source-check'])
})

test('X6: a dialogue line without a speaker after a finished one is a turn cut in two (BUB-679)', async () => {
  const { cutTurns } = await import('../../shared/paper-qa/dataText.mjs')
  assert.deepEqual(cutTurns('W: She had a great time there.\nWhat about you?\nM: Me too.'), ['What about you?'])
  assert.deepEqual(cutTurns('M1: Any bags, Mr.\nJohnson?\nM2: No.'), ['Johnson?'])
  assert.deepEqual(cutTurns('W: The report is\nready.\nM: Good.\n◆ get away 度假\n第一节到此结束。'), [])
  assert.deepEqual(cutTurns('Good morning.\nWelcome to the zoo.'), [])
  assert.deepEqual(cutTurns('Mr. Smith: Come in.\nWoman: Thanks.\nMr. Smith: Take a seat.'), [], 'a name in two words is a speaker too')
  const { dataQaIssues } = await import('./lib-paper-qa.mjs')
  const { routeOf } = await import('../../shared/paper-qa/walkFindings.mjs')
  const paper = { groups: [], listening: { transcript: [{ segmentId: 'segment-1', text: 'M: Hi.\nLee ee ee\nW: Oh.\nWell.' }] } }
  const issues = dataQaIssues(paper, { words: new Set(), pageMarks: new Set(['Lee ee ee']) }).filter(({ ruleId }) => ruleId.startsWith('X6'))
  assert.deepEqual(issues.map(({ excerpt, level }) => [excerpt, level]), [['Well.', 'candidate']])
  assert.equal(routeOf('X6.turn-cut').route, 'source-check')
})

test('X7: a speaker label without words stops the import, and the lines after it are not called a cut turn (BUB-679)', async () => {
  const { emptySpeakers } = await import('../../shared/paper-qa/dataText.mjs')
  assert.deepEqual(emptySpeakers('W: M: Daisy, it is due.\nW: What?'), ['W: M: Daisy, it is due. W: What?'])
  assert.deepEqual(emptySpeakers('M:\nEveryone, welcome.\nM: At 6:30 p.m.\nW: From 9:00 a.m.'), [])
  const { dataQaIssues } = await import('./lib-paper-qa.mjs')
  const { routeOf } = await import('../../shared/paper-qa/walkFindings.mjs')
  const paper = { groups: [], listening: { transcript: [{ segmentId: 'segment-1', text: 'M:\nW:\nWhat a great city!\nI like it.' }] } }
  assert.deepEqual(dataQaIssues(paper, { words: new Set() }).map(({ ruleId, level }) => [ruleId, level, routeOf(ruleId).route]), [['X7.empty-speaker', 'fail', 'source-check']])
})

test('X8: a space inside p.m., an address or an ellipsis of a listening script stops the import (BUB-700)', async () => {
  const { spacedDots } = await import('../../shared/paper-qa/dataText.mjs')
  assert.deepEqual(spacedDots('It’s 2:00 p. m. now, from 10 a. m.\nW: Richard@ visiontech. co. uk. But . . . it is in the U. K.').map(found => found.trim()),
    ['p. m.', 'a. m.', 'Richard@ visiontech.', 'co. uk', '. . .', 'U. K.'])
  assert.deepEqual(spacedDots('At 2:00 p.m. M: mikelee@gilbert.com? See www.eqb.com. Come in. J. K. Rowling is here... I am. Me too. So what?'), [])
  for (const text of ['W: Let’s go with Plan A.\nM: Good idea.', 'You need more vitamin A. M: Really?', 'Thank you. Co-workers often help.', 'Sales fell. Net profit rose.']) assert.deepEqual(spacedDots(text), [], text)
  const { dataQaIssues } = await import('./lib-paper-qa.mjs')
  const { routeOf } = await import('../../shared/paper-qa/walkFindings.mjs')
  const paper = { groups: [], listening: { transcript: [{ segmentId: 'segment-1', text: 'W: It’s 2:00 p. m. now.' }] } }
  assert.deepEqual(dataQaIssues(paper, { words: new Set() }).map(({ ruleId, level }) => [ruleId, level, routeOf(ruleId).route]), [['X8.spaced-dots', 'fail', 'repair']])
})

test('X9: another speaker starting in the middle of a line asks for a look, once a segment (BUB-679)', async () => {
  const { turnsInLines } = await import('../../shared/paper-qa/dataText.mjs')
  assert.deepEqual(turnsInLines('W: Yes, sure. M: Here I am.\nW: When?'), ['W: Yes, sure. M: Here I am.'])
  assert.deepEqual(turnsInLines('Woman: Is it “M: The Movie”?\nMan: Yes. Man: It is.\nW: Size M: ten left.'), [], 'the same person, or a letter in a sentence')
  const { dataQaIssues } = await import('./lib-paper-qa.mjs')
  const { routeOf } = await import('../../shared/paper-qa/walkFindings.mjs')
  const paper = { groups: [], listening: { transcript: [{ segmentId: 'segment-1', text: 'W: Hi. M: Oh.\nW: Come in. M: Thanks.' }] } }
  assert.deepEqual(dataQaIssues(paper, { words: new Set() }).map(({ ruleId, level, message }) => [ruleId, level, routeOf(ruleId).route, /有 2 处/u.test(message)]),
    [['X9.turns-on-one-line', 'candidate', 'source-check', true]])
})

test('the import stops before the Candidate digest until every promised given is in the box or decided (BUB-558)', async () => {
  const { writingGivensStop } = await import('./lib-paper-qa.mjs')
  const paper = (notice, skeleton = []) => ({ groups: [{ groupId: 'group:x:writing-application', family: 'application-writing',
    writingTask: { prompt: '你校将举办英语演讲比赛。请以 Be smart online learners 为题写一篇发言稿。', givenSkeleton: skeleton },
    blocks: [{ kind: 'paragraph', content: [{ kind: 'text', text: notice }] }] }] })
  const options = { paperDir: 'papers/x', decisionsFile: 'fast/paper-qa-decisions.json', resume: { blocks: 'BLOCKS', givens: 'GIVENS', decision: 'DECISION' } }
  const promised = paper('注意：1. 词数100左右；2. 题目和首句已为你写好。')
  const stop = writingGivensStop(promised, options)
  assert.match(stop, /BLOCKS；[^]*运行：GIVENS\n[^]*运行：DECISION$/)
  const key = /key: (\S+)/.exec(stop)[1]
  assert.equal(writingGivensStop(promised, { ...options, decisions: new Map([[key, { decision: 'source-as-is' }]]) }), null)
  const titled = [{ groupId: 'group:x:writing-application', givens: [{ role: 'title', text: 'Be smart online learners' }] }]
  const partial = writingGivensStop(promised, { ...options, writingGivens: titled })
  assert.match(partial, /却缺：开头/, 'the first sentence is still missing')
  const firstSentence = new Map([[/key: (\S+)/.exec(partial)[1], { decision: 'source-as-is' }]])
  assert.equal(writingGivensStop(promised, { ...options, writingGivens: titled, decisions: firstSentence }), null)
  assert.match(writingGivensStop(promised, { ...options, decisions: firstSentence }), /却缺：题目、开头/, 'the decision does not cover a title that went away')
  assert.equal(writingGivensStop(paper('注意：1. 词数100左右；2. 可以适当增加细节。'), options), null, 'an empty box nobody promised anything about')
})

test('G1 on the materialization: the notice promises givens, the writing box is empty (BUB-558, 2023 全国乙)', async () => {
  const { dataQaIssues } = await import('./lib-paper-qa.mjs')
  const paragraph = (text) => ({ kind: 'paragraph', content: [{ kind: 'text', text }] })
  const group = (givenSkeleton) => ({ groupId: 'group:p:writing-application', family: 'application-writing', questions: [],
    blocks: [paragraph('请以向学校英文报投稿的方式，用英语描述学习一项新技能的经历。'), paragraph('注意：'), paragraph('1. 词数100左右；'),
      paragraph('2. 开头和结尾已给出，不计入总词数。'), ...givenSkeleton.map((given) => paragraph(given.text))],
    writingTask: { taskType: 'application', prompt: '请以向学校英文报投稿的方式，用英语描述学习一项新技能的经历。', material: [], starters: [], givenSkeleton } })
  const empty = dataQaIssues({ groups: [group([])], answers: [] }, { words: new Set() })
  assert.deepEqual(empty.map((issue) => [issue.ruleId, issue.level, issue.products[0].product]),
    [['G1.application-givens-promised-missing', 'fail', 'data']])
  assert.equal(empty[0].excerpt, '2. 开头和结尾已给出，不计入总词数。')
  const titled = dataQaIssues({ groups: [group([])], answers: [] }, { words: new Set(),
    writingGivens: [{ groupId: 'group:p:writing-application', givens: [{ role: 'title', text: 'Learning' }] }] })
  assert.deepEqual(titled.map((issue) => [issue.ruleId, issue.level]), [['G1.application-givens-promised-missing', 'info'], ['G1.application-givens-promised-missing', 'fail']], 'a title is not an opening or an ending')
  const filled = dataQaIssues({ groups: [group([{ text: 'Learning a new skill', role: 'opening' }, { text: 'Learning a skill', role: 'closing' }])], answers: [] },
    { words: new Set(['learning', 'a', 'new', 'skill']) })
  assert.deepEqual(filled.filter((issue) => issue.ruleId.startsWith('G1')), [])
})

test('S1/S2: a paragraph the OCR cut in two blocks until it is joined (BUB-605)', async () => {
  const { dataQaIssues } = await import('./lib-paper-qa.mjs')
  const block = (blockId, text) => ({ blockId, kind: 'paragraph', content: [{ kind: 'text', text }] })
  const materialization = { answers: [], groups: [{ family: 'reading', questions: [], blocks: [
    block('b1', 'She was able to pursue her four-year'), block('b2', 'degree close to home.'),
    block('b3', 'It was one of those times.'), block('b4', 'Then he left.'),
  ] }] }
  const lineWraps = [{ ruleId: 'S2.line-wrap-split', excerpt: 'of those times.⏎Then he left.', detail: { blockIds: ['b3', 'b4'] } }]
  const run = options => dataQaIssues(materialization, { words: new Set(['four', 'year']), ...options })
    .filter((issue) => /^S[12]\./u.test(issue.ruleId)).map((issue) => [issue.ruleId, issue.level])
  assert.deepEqual(run({}), [['S1.paragraph-split', 'fail']])
  assert.deepEqual(run({ lineWraps }), [['S2.line-wrap-split', 'fail'], ['S1.paragraph-split', 'fail']])
  assert.deepEqual(run({ lineWraps: [{ ...lineWraps[0], detail: { blockIds: ['b1', 'b2'] } }] }), [['S2.line-wrap-split', 'fail']], 'one break, one line')
  assert.deepEqual(run({ paragraphJoins: [{ fragments: [{ blockId: 'b1' }, { blockId: 'b2' }] }] }), [])
})

test('G2 on the materialization: an ending printed below the writing room sits on top (BUB-615, 莆田 2026-05)', async () => {
  const { dataQaIssues, writingGivensStop } = await import('./lib-paper-qa.mjs')
  const paragraph = (text, y, index) => ({ blockId: `block:${index}`, kind: 'paragraph', content: [{ kind: 'text', text }],
    source: { kind: 'page_region', documentId: 'q', page: 9, region: { x: 0.09, y, width: 0.17, height: 0.013 } } })
  const paper = { groups: [{ groupId: 'group:p:writing-application', family: 'application-writing', questions: [],
    blocks: [['请在社团内分享你的作品。', 0.6], ['注意：', 0.65], ['（1）写作词数应为80左右；', 0.67], ['（2）可适当增加细节，以使行文连贯。', 0.69],
      ['Dear fellow students,', 0.73], ['Thank you!', 0.86]].map(([text, y], index) => paragraph(text, y, index)),
    writingTask: { taskType: 'application', prompt: '请在社团内分享你的作品。', wordCountTarget: 80, material: [], starters: [],
      givenSkeleton: [{ text: 'Dear fellow students,', role: 'salutation' }, { text: 'Thank you!', role: 'opening' }] } }], answers: [] }
  const words = new Set()
  const [issue] = dataQaIssues(paper, { words })
  assert.deepEqual([issue.ruleId, issue.level, issue.excerpt], ['G2.application-given-misplaced', 'fail', 'Dear fellow students, / Thank you!'])
  assert.match(issue.message, /salutation、closing$/)
  const options = { paperDir: 'papers/x', decisionsFile: 'fast/paper-qa-decisions.json', resume: { blocks: 'BLOCKS', givens: 'GIVENS', decision: 'DECISION' } }
  const stop = writingGivensStop(paper, options)
  assert.match(stop, /writing-given-places\.mjs papers\/x[^]*GIVENS\n[^]*DECISION$/)
  assert.doesNotMatch(stop, /「注意」说框里印了内容/)
  const writingGivens = [{ groupId: 'group:p:writing-application', placed: [{ blockId: 'block:4', role: 'salutation' }, { blockId: 'block:5', role: 'closing' }] }]
  assert.deepEqual(dataQaIssues(paper, { words, writingGivens }).map((entry) => [entry.ruleId, entry.level]), [['G2.application-given-misplaced', 'info']])
  assert.equal(writingGivensStop(paper, { ...options, writingGivens }), null)
  const hinted = [{ groupId: 'group:p:writing-application', placed: [{ blockId: 'block:4', role: 'prompt' }, { blockId: 'block:5', role: 'closing' }] }]
  assert.equal(dataQaIssues(paper, { words, writingGivens: hinted }).at(-1).excerpt, '移回题目：Dear fellow students, / closing：Thank you!')
  const { requirePromptPlace } = await import('./writing-given-places.mjs')
  const [group] = paper.groups
  const line = index => [{ blockId: `block:${index}`, text: group.blocks[index].content[0].text }]
  requirePromptPlace(group, line(4), ['prompt'])
  assert.throws(() => requirePromptPlace(group, line(5), ['prompt']), /没有紧跟着题目/)
  assert.throws(() => requirePromptPlace(group, [{ ...line(4)[0], line: 0 }], ['prompt']), /粘成一段/)
  assert.throws(() => requirePromptPlace({ blocks: [group.blocks[5], group.blocks[4]] }, line(4), ['prompt']), /没有紧跟着题目/)
})

test('E1: an essay line kept inside its label blocks until fixed or decided (BUB-689)', async () => {
  const { dataQaIssues } = await import('./lib-paper-qa.mjs')
  const sourceReferences = { groups: [{ groupId: 'g', essays: { entries: [{ referenceId: 'r', sourceLabel: '【答案】Dear Michael,', paragraphs: [{ text: 'Good news!' }] }] } }] }
  const issues = dataQaIssues({ groups: [], answers: [] }, { words: new Set(), sourceReferences })
  assert.deepEqual(issues.map((issue) => [issue.ruleId, issue.level]), [['E1.essay-text-in-label', 'fail']])
  assert.match(issues[0].message, /labelText/u)
})

test('E4 compares with the essay as materialized, not after spelling corrections (BUB-689)', async () => {
  const { dataQaIssues } = await import('./lib-paper-qa.mjs')
  const sourceReferences = { writingRoleDeclarations: [{ role: 'sample-heading', taskType: 'application', quote: '【答案】I am writting', labelText: '【答案】' }],
    groups: [{ groupId: 'g', taskType: 'application', essays: { entries: [{ sourceLabel: '【答案】', paragraphs: [{ text: 'I am writting to you.' }] }] } }] }
  const rules = (officialModelAnswer) => dataQaIssues({ groups: [], answers: [] }, { words: new Set(), sourceReferences,
    materialized: { groups: [{ groupId: 'g', writingTask: { officialModelAnswer } }] } }).map((issue) => issue.ruleId)
  assert.deepEqual(rules('I am writting\nto you.'), [])
  assert.deepEqual(rules('to you.'), ['E4.official-essay-out-of-date'])
})

test('X1–X3 on the effective materialization: spliced text blocks submit and a decision clears it (BUB-673)', async () => {
  const { dataQaIssues } = await import('./lib-paper-qa.mjs')
  const passage = 'The four restaurants below welcome guests from all over the world every single day of the year.'
  const materialization = (tail) => ({
    groups: [
      { family: 'reading', blocks: [{ kind: 'paragraph', blockId: 'b1', content: [{ kind: 'text', text: passage }] }],
        questions: [{ questionId: 'q21', canonicalNumber: 21, stem: 'What do they welcome?', options: [{ label: 'A', text: 'Guests.' }] }] },
      { family: 'continuation-writing', blocks: [], questions: [], writingTask: { taskType: 'continuation', material: ['一篇中文材料说明也可以'], officialModelAnswer: 'She smiled at last.' } },
    ],
    answers: [],
    listening: { transcript: [{ segmentId: 'listening-text-10', text: `W: Good morning and welcome.${tail}`, questionNumbers: [18, 19, 20] }] },
  })
  const spliced = (tail, segments) => dataQaIssues(materialization(tail), { words: new Set(), listeningSegments: segments })
    .filter((issue) => issue.ruleId.startsWith('X'))
  assert.deepEqual(spliced(''), [])
  const issues = spliced(`\nA\n文章大意：本文是一篇应用文。\n${passage}`)
  assert.deepEqual(issues.map((issue) => [issue.ruleId, issue.level, issue.products[0].product]),
    [['X1.foreign-text', 'fail', 'data'], ['X3.repeats-other-part', 'fail', 'data']])
  assert.match(issues[0].message, /听力第 10 段/u)
  assert.equal(openPaperQaFailures({ issues }, new Map(issues.map((issue) => [issue.key, {}])), []).length, 0)
  // The reviewed cut gives the length of the recording.
  assert.deepEqual(spliced('', [{ segmentId: 'listening-text-10', startSeconds: 10, endSeconds: 11 }]).map((issue) => issue.ruleId), ['X2.more-than-recorded'])
})

test('X1/X3 read tables, columns, the option bank and the listening questions (BUB-673)', async () => {
  const { dataQaIssues } = await import('./lib-paper-qa.mjs')
  const row = 'Green Garden serves fresh local food and stays open from noon until late at night'
  const text = (value) => [{ kind: 'text', text: value }]
  const materialization = {
    groups: [
      { family: 'reading', questions: [{ questionId: 'q21', canonicalNumber: 21, stem: 'Which?', options: [] }], blocks: [
        { kind: 'table', blockId: 't', rows: [{ rowId: 'r', cells: [{ content: text(row) }] }] },
        { kind: 'framed_columns', blockId: 'f', columns: [{ blocks: [{ kind: 'paragraph', blockId: 'p', content: text('【解析】文章大意') }] }, { blocks: [] }] }] },
      { family: 'seven-choices', blocks: [], questions: [{ questionId: 'q36', canonicalNumber: 36 }], optionBank: [{ label: 'G', text: 'Try again. 本题考查上下文' }] },
    ],
    answers: [],
    listening: { transcript: [{ segmentId: 'listening-text-10', text: `W: Good morning.\n${row}`, questionNumbers: [20] }],
      questions: [{ canonicalNumber: 20, stem: 'What is it?', options: [{ label: 'C', text: 'A shop. 解析：由句意可知' }] }] },
  }
  const messages = dataQaIssues(materialization, { words: new Set() }).filter((issue) => issue.ruleId.startsWith('X')).map((issue) => `${issue.ruleId} ${issue.message}`)
  assert.equal(messages.length, 4, messages.join("\n"))
  assert.ok(messages.some((message) => /X3.*第 21–21 题的短文/u.test(message)))
  for (const part of ['第 21–21 题的短文里', '第 36–36 题选项 G', '听力第 20 题选项 C']) assert.ok(messages.some((message) => message.startsWith('X1') && message.includes(part)), part)
})

test('the recording check blocks even when no clip is usable and the edge check has no subject (BUB-687)', async () => {
  const { withListeningChecks } = await import('./lib-paper-qa.mjs')
  const { issues } = withListeningChecks({ products: [], issues: [] },
    { subject: null, edges: null, recording: [{ code: 'no-check', segmentId: 's1', message: '没有对过录音' }] })
  assert.deepEqual(issues.map(({ ruleId, level }) => [ruleId, level]), [['L0.recording-check', 'fail']])
})
