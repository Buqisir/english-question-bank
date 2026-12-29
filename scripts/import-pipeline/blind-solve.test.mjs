import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { digestJson } from '../../shared/paper-canonical/stable.mjs'
import { answerKeyAccepts } from './lib-answer-key-comparison.mjs'
import { BLIND_SOLVE_FILE, advanceBlindSolve, assertBlind, blindSolveGroups, readBlindSolve, solveProblems, solvePrompt, solveRequest } from './lib-blind-solve.mjs'
import { blindSolveSentence, blindSolveStop, blindSolveSummary, blindSolveWorker, runBlindSolve } from './lib-blind-solve-import.mjs'

const paper = 'paper-mock-blind'
const text = value => ({ kind: 'text', text: value })
const blank = number => ({ kind: 'blank_ref', blankId: `blank:${number}` })
const paragraph = (...content) => ({ kind: 'paragraph', role: 'body', content, source: { page: 1 } })
const choices = (...texts) => texts.map((value, index) => ({ label: 'ABCDEFG'[index], text: value }))

// 60 follows the Jiulongpo misprint (are resigned), 56/57 the swapped Xuzhou pair, 63 the 2023 key.
function materialization() {
  return {
    paperId: paper,
    media: [{ mediaId: 'media:1', sha256: 'sha256:aa' }],
    listening: { state: 'captured',
      questions: [{ canonicalNumber: 1, stem: 'Where are they?', options: choices('At home.', 'At school.', 'In a shop.') }],
      answers: [{ canonicalNumber: 1, value: 'B' }],
      transcript: [{ segmentId: 'listening-text-1', questionNumbers: [1], text: 'M: The classroom is quiet today.\nW: Yes, class is over.' }] },
    groups: [
      { groupId: 'g:reading-a', family: 'reading', optionBank: [], blocks: [
        paragraph(text('The museum opens at nine every morning.')), { kind: 'figure', mediaId: 'media:1', caption: '' },
        { kind: 'table', rows: [{ cells: [{ content: [text('Adults')] }, { content: [text('Ten dollars')] }] }] }],
      questions: [{ questionId: 'q:21', canonicalNumber: 21, stem: 'When does it open?', options: choices('At nine.', 'At ten.', 'At noon.', 'At one.') }] },
      { groupId: 'g:grammar', family: 'grammar-fill', optionBank: [], blocks: [
        paragraph(text('They launched a collection '), blank(56), text(' (feature) old signs, '), blank(57), text(' bridge to the past.')),
        paragraph(text('Known characters '), blank(60), text(' (redesign) after famous paintings in a place '), blank(63), text(' welcomes everyone.'))],
      questions: [[56, 'feature'], [57, null], [60, 'redesign'], [63, null]].map(([number, prompt]) =>
        ({ questionId: `q:${number}`, canonicalNumber: number, stem: '', options: [], blankId: `blank:${number}`, prompt })) },
      { groupId: 'g:writing', family: 'application-writing', blocks: [paragraph(text('写一封信。'))], questions: [] },
    ],
    answers: [[21, 'A'], [56, 'a'], [57, 'featuring'], [60, 'are resigned'], [63, 'which##that']]
      .map(([number, value]) => ({ questionId: `q:${number}`, canonicalNumber: number, value, authority: { page: 1 } }))
      .concat({ questionId: 'q:writing', canonicalNumber: 66, value: 'Dear Peter, a sample letter' }),
  }
}

const CORRECT = { L1: 'B', Q21: 'A', Q56: 'featuring', Q57: 'a', Q60: 'are redesigned', Q63: 'which' }
function solve(request, answers = CORRECT) {
  return { answers: request.groups.flatMap(group => group.questions.map(({ id }) =>
    ({ id, answer: answers[id], quote: group.text.slice(0, 20), confidence: 'high', why: '依据原文' }))) }
}

function workspace(run) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'eqb-blind-'))
  const state = (source = materialization(), effective) => advanceBlindSolve({ dir: path.join(dir, 'fast'),
    resultFile: path.join(dir, BLIND_SOLVE_FILE), materialization: source, ...(effective ? { effective } : {}) })
  const answer = (need, answers) => writeFileSync(need.answers, JSON.stringify(solve(JSON.parse(readFileSync(need.request, 'utf8')), answers)))
  try { return run({ dir, state, answer }) } finally { rmSync(dir, { recursive: true, force: true }) }
}

test('the request shows the material and never an answer', () => {
  const request = solveRequest(blindSolveGroups(materialization(), { images: () => 'media/one.png' }))
  assert.deepEqual(request.groups.map(group => group.section), ['listening', 'reading', 'grammar-fill'])
  assert.match(request.groups[1].text, /\[图：media\/one\.png\]\nAdults \| Ten dollars/u)
  assert.match(request.groups[2].text, /__60__ \(redesign\)/u)
  const sent = JSON.stringify(request)
  for (const secret of ['are resigned', 'which##that', 'sample letter', 'authority', 'official']) assert.ok(!sent.includes(secret), secret)
})

test('a re-cropped picture is a new question for the solver', () => {
  const recut = materialization()
  recut.media[0].displayVariant = { sha256: 'sha256:bb' }
  const keys = value => blindSolveGroups(value).map(({ key }) => key)
  const [before, after] = [keys(materialization()), keys(recut)]
  assert.deepEqual(before.map((key, index) => key === after[index]), before.map((_, index) => index !== 1))
})

test('pictures used as options or in a stem reach the solver, and a new one is a new question', () => {
  const source = materialization()
  const [question] = source.groups[0].questions
  question.stemFigures = [{ kind: 'figure', mediaId: 'media:stem', caption: '' }]
  question.options = [...'ABCD'].map(label => ({ label, figure: { mediaId: `media:${label}` } }))
  source.media.push(...['stem', ...'ABCD'].map(name => ({ mediaId: `media:${name}`, sha256: `sha256:${name}` })))
  const group = (value, images) => blindSolveGroups(value, { images })[1]
  const [asked] = solveRequest([group(source, mediaId => `media/${mediaId.slice(6)}.png`)]).groups[0].questions
  assert.equal(asked.stem, 'When does it open?\n[图：media/stem.png]')
  assert.deepEqual(asked.options, [...'ABCD'].map(label => ({ label, text: `[图：media/${label}.png]` })))
  const { key } = group(source, () => 'one/place.png')
  assert.equal(group(source, () => 'another/place.png').key, key)
  for (const name of ['media:stem', 'media:C']) {
    const recut = structuredClone(source)
    recut.media.find(({ mediaId }) => mediaId === name).displayVariant = { sha256: 'sha256:new' }
    assert.notEqual(group(recut, () => 'one/place.png').key, key, name)
  }
})

test('any answer, analysis or model-writing field or wording stops the request', () => {
  const clean = () => solveRequest(blindSolveGroups(materialization()))
  for (const spoil of [
    request => { request.answers = [] },
    request => { request.groups[0].analysis = '…' },
    request => { request.groups[1].questions[0].answer = 'A' },
    request => { request.groups[1].questions[0].officialAnswer = 'A' },
    request => { request.groups[1].questions[0].options[0].correct = true },
    request => { request.groups[2].modelWriting = 'Dear Peter' },
    request => { request.groups[1].text += '\n【答案】21. A' },
    request => { request.groups[1].questions[0].stem += ' 故选A' },
    request => { request.groups[0].text += '\n解析：细节题' },
    request => { request.groups[0].text += '\n参考范文' },
  ]) {
    const request = clean()
    spoil(request)
    assert.throws(() => assertBlind(request), /泄题/u)
  }
  const source = materialization()
  source.groups[0].blocks.push(paragraph(text('【详解】细节理解题。')))
  assert.throws(() => solveRequest(blindSolveGroups(source)), /泄题/u)
})

test('a blank missing from the passage and unknown content stop before a solver is sent', () => {
  const source = materialization()
  source.groups[1].blocks.pop()
  assert.throws(() => blindSolveGroups(source), /第 60 题的空/u)
  const unknown = materialization()
  unknown.groups[0].blocks.push({ kind: 'chart' })
  assert.throws(() => blindSolveGroups(unknown), /不认识的内容块/u)
})

test('answers need every question, a legal choice and a verbatim quote', () => {
  const request = solveRequest(blindSolveGroups(materialization()))
  assert.deepEqual(solveProblems(request, solve(request)), [])
  const bad = solve(request, { ...CORRECT, Q21: 'E', Q63: 'which/that' })
  bad.answers[0].quote = 'never said in the text'
  bad.answers.pop()
  const problems = solveProblems(request, bad).join('\n')
  for (const pattern of [/L1 的 quote/u, /Q21 的答案要写 A、B、C、D/u, /缺 Q63/u]) assert.match(problems, pattern)
})

test('reported print errors need a verbatim quote, and only the solver check asks for the list', () => {
  const request = solveRequest(blindSolveGroups(materialization())), answered = solve(request)
  const note = { quote: request.groups[0].text.slice(0, 20), problem: '漏词', suggestion: '补上', confidence: 'high' }
  const check = unreadable => solveProblems(request, { ...answered, unreadable }, { unreadableRequired: true })
  assert.deepEqual(check([]), [])
  assert.deepEqual(check([note]), [])
  assert.match(check(undefined).join(), /缺少 unreadable/u)
  assert.match(check([{ ...note, quote: 'never said in the text', problem: '' }]).join('\n'), /第 1 条 的 quote[^]*没写 problem/u)
  assert.deepEqual(solveProblems(request, answered), [])
})

test('one acceptable answer matches a key that lists several', () => {
  for (const [key, given, expected] of [['which/that', 'That', true], ['which 或 that', 'which', true], ['wealth(y)', 'wealthy', true],
    ['which##that', 'that', false], ['a', 'featuring', false], ['are resigned', 'are redesigned', false]]) {
    assert.equal(answerKeyAccepts(key, given), expected, `${key} ${given}`)
  }
})

test('known misprints survive both passes and hold the paper until the Owner answers', () => workspace(({ dir, state, answer }) => {
  const first = state().need
  assert.equal(first.round, 'first')
  answer(first)
  const again = state().need
  assert.equal(again.round, 'second')
  const asked = JSON.parse(readFileSync(again.request, 'utf8'))
  assert.deepEqual(asked.groups.map(group => group.questions.length), [4], 'the whole group, not only the disputed blanks')
  const prompt = need => solvePrompt('Q', 'A') === blindSolveWorker(need).prompt.replaceAll(path.relative(process.cwd(), need.request), 'Q').replaceAll(path.relative(process.cwd(), need.answers), 'A')
  assert.ok(prompt(first) && prompt(again), 'both rounds read the same instructions')
  assert.equal(blindSolveWorker(first).tier, 'medium')
  assert.equal(blindSolveWorker(again).tier, 'strong')
  answer(again)

  const { need, document } = state()
  assert.equal(need.type, 'classify')
  assert.deepEqual(need.rows.map(row => row.id), ['Q56', 'Q57', 'Q60', 'Q63'])
  assert.equal(document.status, 'unclassified')
  const decisions = JSON.parse(readFileSync(need.file, 'utf8'))
  for (const entry of decisions.questions) Object.assign(entry, { verdict: 'official_suspect', reason: '与题面不符' })
  writeFileSync(need.file, JSON.stringify(decisions))

  const waiting = state()
  assert.equal(waiting.need.type, 'owner')
  assert.equal(blindSolveStop(waiting, { localPreview: true, resume: 'x' }), null)
  assert.match(blindSolveStop(waiting, { localPreview: false, resume: 'x' }).message, /4 题的答案要 Owner 定/u)
  assert.equal(readBlindSolve(dir, { materialization: materialization() }).waitingOwner.length, 4)

  // The Owner approves three corrections and keeps the last answer.
  const effective = materialization()
  const approved = { 'q:56': 'featuring', 'q:57': 'a', 'q:60': 'are redesigned' }
  effective.answers = effective.answers.map(entry => ({ ...entry, value: approved[entry.questionId] ?? entry.value }))
  assert.equal(readBlindSolve(dir, { materialization: materialization(), effective }).state, 'stale')
  decisions.questions.find(entry => entry.id === 'Q63').owner = 'Owner：不改'
  writeFileSync(need.file, JSON.stringify(decisions))
  const settled = state(materialization(), effective)
  assert.equal(settled.need, null)
  assert.equal(settled.document.questions.find(row => row.id === 'Q60').officialAnswer, 'are resigned')
  assert.equal(readBlindSolve(dir, { materialization: materialization(), effective }).state, 'settled')
}))

test('a question both solvers miss is listed for the report and the lecture writer, and holds nothing', () => workspace(({ dir, state, answer }) => {
  const source = materialization()
  source.answers = source.answers.map(entry => ({ ...entry, value: { 56: 'featuring', 57: 'a', 60: 'are redesigned', 63: 'which' }[entry.canonicalNumber] ?? entry.value }))
  answer(state(source).need, { ...CORRECT, Q63: 'that' })
  answer(state(source).need, { ...CORRECT, Q63: 'where' })
  const { need } = state(source)
  const decisions = JSON.parse(readFileSync(need.file, 'utf8'))
  Object.assign(decisions.questions[0], { verdict: 'solver_wrong', reason: '从句缺主语' })
  writeFileSync(need.file, JSON.stringify(decisions))
  const { need: left, document } = state(source)
  assert.equal(left, null)
  assert.deepEqual(document.commonMistakes, [{ id: 'Q63', number: 63, section: 'grammar-fill', groupId: 'g:grammar',
    answer: 'which', chosen: ['that', 'where'], reason: '从句缺主语' }])
  assert.match(blindSolveSentence(readBlindSolve(dir, { materialization: source })),
    /归为做题人错的题（供参考，不拦）：第 63 题（grammar-fill）官方 which，两次作答 that、where：从句缺主语。/u)
}))

test('a text fix re-asks only the group it touched and drops the old verdict', () => workspace(({ dir, state, answer }) => {
  answer(state().need)
  answer(state().need)
  const { need } = state()
  const decisions = JSON.parse(readFileSync(need.file, 'utf8'))
  for (const entry of decisions.questions) Object.assign(entry, { verdict: 'transcription_error', reason: '答案页印的是另一个词' })
  writeFileSync(need.file, JSON.stringify(decisions))
  const stop = state()
  assert.equal(stop.need.type, 'transcription')
  assert.match(blindSolveStop(stop, { localPreview: true, resume: 'x' }).message, /录错/u)

  const fixed = materialization()
  fixed.groups[0].blocks[0].content[0].text = 'The museum opens at nine each morning.'
  for (const entry of fixed.answers) entry.value = CORRECT[`Q${entry.canonicalNumber}`] ?? entry.value
  assert.equal(readBlindSolve(dir, { materialization: fixed }).state, 'stale')
  const redo = state(fixed).need
  assert.equal(redo.round, 'first')
  assert.deepEqual(JSON.parse(readFileSync(redo.request, 'utf8')).groups.map(group => group.section), ['reading'])
  answer(redo)
  assert.equal(state(fixed).need, null)
}))

test('tidying dashes, quotes or spacing keeps the attempts and the result; a real mark does not', () => workspace(({ dir, state, answer }) => {
  const write = text => {
    const source = materialization()
    source.groups[0].blocks[0].content[0].text = text
    for (const entry of source.answers) entry.value = CORRECT[`Q${entry.canonicalNumber}`] ?? entry.value
    return source
  }
  const before = write('The "old" museum - it opens at nine , every morning.\nCome in.')
  answer(state(before).need)
  assert.equal(state(before).need, null)
  const tidy = write('The “old” museum—it opens at nine, every  morning.\nCome in.')
  assert.equal(readBlindSolve(dir, { materialization: tidy }).state, 'settled')
  rmSync(path.join(dir, 'fast/attempts.json'))
  assert.equal(state(tidy).need, null, 'the answers on disk still belong to the tidied text')
  for (const text of ['The "old" museum - it opens at nine. every morning.\nCome in.', 'The "old" museum - it opens at nine , everymorning.\nCome in.',
    'The "old" museum - it opens at nine , every morning. Come in.']) {
    assert.equal(readBlindSolve(dir, { materialization: write(text) }).state, 'stale', text)
  }
  assert.deepEqual(JSON.parse(readFileSync(state(write('The "old" museum - it opens at nine. every morning.')).need.request, 'utf8')).groups.map(group => group.section), ['reading'])
}))

test('a picture captured again under the same file name is asked again in both rounds', () => workspace(({ dir, state, answer }) => {
  const missed = { ...CORRECT, Q21: 'B' }
  const recaptured = digest => {
    const source = materialization()
    source.media[0].sha256 = digest
    for (const entry of source.answers) entry.value = CORRECT[`Q${entry.canonicalNumber}`] ?? entry.value
    return source
  }
  answer(state(recaptured('sha256:aa')).need, missed)
  const again = state(recaptured('sha256:bb'))
  assert.equal(again.need.round, 'first')
  assert.deepEqual(JSON.parse(readFileSync(again.need.request, 'utf8')).groups.map(group => group.section), ['reading'])
  answer(again.need, missed)
  const second = state(recaptured('sha256:bb')).need
  assert.equal(second.round, 'second')
  answer(second)
  assert.equal(state(recaptured('sha256:bb')).need, null)
  const redo = state(recaptured('sha256:cc'))
  assert.equal(redo.need.round, 'first')
  assert.equal(redo.document.questions.find(({ id }) => id === 'Q21').status, 'unsolved')
  // A request without keys proves nothing about its pictures.
  answer(redo.need)
  rmSync(path.join(dir, 'fast/request-keys.json'))
  assert.equal(state(recaptured('sha256:cc')).need.round, 'first')
}))

test('files written under the exact text keep their attempts and the verdicts of the Owner', () => workspace(({ dir, state, answer }) => {
  const source = materialization()
  source.groups[1].blocks[1].content[0].text = 'Known – “famous” – characters '
  answer(state(source).need)
  answer(state(source).need)
  const fast = name => path.join(dir, 'fast', name)
  const decisions = JSON.parse(readFileSync(state(source).need.file, 'utf8'))
  for (const entry of decisions.questions) Object.assign(entry, { verdict: 'official_suspect', reason: '与题面不符', owner: 'Owner：不改' })
  const attempts = JSON.parse(readFileSync(fast('attempts.json'), 'utf8'))
  const groups = blindSolveGroups(source)
  const { key, exactKey } = groups.find(group => group.groupId === 'g:grammar')
  assert.notEqual(key, exactKey)
  for (const round of Object.values(attempts)) {
    round[exactKey] = round[key]
    delete round[key]
  }
  for (const entry of decisions.questions) {
    entry.binding = digestJson({ key: exactKey, effectiveAnswer: entry.effectiveAnswer, first: entry.first.answer, second: entry.second.answer })
  }
  writeFileSync(fast('attempts.json'), JSON.stringify(attempts))
  writeFileSync(fast('decisions.json'), JSON.stringify(decisions))
  for (const name of ['a', 'b']) rmSync(fast(name), { recursive: true })
  const { need, document } = state(source)
  assert.equal(need, null)
  assert.deepEqual([document.status, document.questions.find(row => row.id === 'Q60').owner], ['settled', 'Owner：不改'])

  const old = { ...document, contentDigest: digestJson({ groups: groups.map(group => group.exactKey), answers: document.questions.map(row => [row.id, row.effectiveAnswer]) }) }
  writeFileSync(path.join(dir, BLIND_SOLVE_FILE), JSON.stringify(old))
  assert.equal(readBlindSolve(dir, { materialization: source }).state, 'settled')
}))

test('a malformed answer file goes back to its writer', () => workspace(({ state, answer }) => {
  const { need } = state()
  answer(need, { ...CORRECT, L1: 'D' })
  const result = state()
  assert.equal(result.need.type, 'repair')
  assert.match(blindSolveStop(result, { localPreview: true, resume: 'x' }).message, /L1/u)
  assert.equal(readBlindSolve(path.join(os.tmpdir(), 'eqb-none'), { materialization: materialization() }).state, 'missing')
}))

test('a sealed Review workspace is solved, held and reported from its own files', async t => {
  const previous = process.env.EQB_ANALYZED_PACKAGE_FIXTURE_ONLY
  process.env.EQB_ANALYZED_PACKAGE_FIXTURE_ONLY = '1'
  let fixtures
  try { fixtures = await import('../verify-universal-nck1-publish.mjs') } finally {
    if (previous === undefined) delete process.env.EQB_ANALYZED_PACKAGE_FIXTURE_ONLY
    else process.env.EQB_ANALYZED_PACKAGE_FIXTURE_ONLY = previous
  }
  const temporary = mkdtempSync(path.join(os.tmpdir(), 'eqb-blind-review-'))
  t.after(() => rmSync(temporary, { recursive: true, force: true }))
  const { reviewRoot } = fixtures.makeReviewRoot(temporary, 'paper-mock-contract-2026-m1', undefined, { listening: true })
  const ctx = { paperDir: reviewRoot, fast: path.join(temporary, 'fast') }
  assert.equal(blindSolveSummary(ctx), '本卷没有独立做题。')
  const { document, need } = runBlindSolve(ctx)
  assert.equal(need.type, 'solve')
  assert.equal(document.status, 'unsolved')
  const stop = blindSolveStop({ need }, { resume: 'x', localPreview: true })
  assert.equal(stop.details.worker.tier, 'medium')
  // Answer with the official key itself, which the request must not contain.
  const official = new Map(document.questions.map(row => [row.id, row.effectiveAnswer.split('##')[0]]))
  writeFileSync(need.answers, JSON.stringify(solve(JSON.parse(readFileSync(need.request, 'utf8')), Object.fromEntries(official))))
  assert.equal(runBlindSolve(ctx).need, null)
  assert.match(blindSolveSummary(ctx), new RegExp(`独立做题 ${document.questions.length} 题.*第一遍与答案一致 ${document.questions.length} 题`, 'u'))
})
