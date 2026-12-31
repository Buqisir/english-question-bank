// 听力「再练同类」（Spec v2 第一刀）：标签校验、按卷读取、打分排序、作答记录、上传接口。
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { runRoutes } from '../router/index.mjs'
import { ensureListeningAttemptsShape, recordAttempts, recordDictation } from './attempts.mjs'
import { attemptedMaterials, currentMistakes, ensureFreshState } from './state.mjs'
import { compareDictation, dictationBlanks, dictationCause } from '../../shared/listening-rec/dictation.mjs'
import { createListeningRecLabelStore, listeningQuestionIndex, speechRate, transcriptKey, validateListeningRecLabels } from './labelStore.mjs'
import { optionFingerprint, questionFingerprint, sentenceFingerprint, stripSpeakerLabels } from '../../shared/content-fingerprint/fingerprint.mjs'
import { classifyStemType } from '../../shared/listening-rec/stemType.mjs'
import { DICTATION_CAUSE_HINTS as CAUSE_HINTS_AT_SOURCE, STEM_TYPE_HINTS, STEM_TYPES } from '../../shared/listening-rec/taxonomy.mjs'
import { DICTATION_CAUSE_HINTS } from '../../shared/listening-rec/dictation.mjs'
import { buildRecLabelsV2, validateRecLabelsV2 } from '../../shared/listening-rec/recLabels.mjs'
import { mistakeBook } from './mistakeBook.mjs'
import { listeningProgress } from './progress.mjs'
import { materialKey, rankMaterials, seedOf } from './rank.mjs'
import { createListeningRecRoutes, DICTATION_WORD } from './routes.mjs'

const words = count => Array.from({ length: count }, (_, index) => `word${String.fromCharCode(97 + (index % 26))}`).join(' ')

let unique = 0
const uniqueWord = () => { unique += 1; return [...String(unique)].map(digit => String.fromCharCode(107 + Number(digit))).join('') }

function material(segmentId, questionIds, { subtopic, themeGroup = '生活与学习', transcript, seconds = 10, wordCount = 25 }) {
  return {
    segmentId, questionIds, summaryZh: '', translationZh: '',
    topic: { theme: '人与自我', themeGroup, subtopic },
    // 每段原文各不相同（录音簇按原文片段认同一段录音，共用一串词就会被当成同一段）。
    transcript: transcript ?? `Text 1 M: ${Array.from({ length: 30 }, uniqueWord).join(' ')}`,
    sentences: [{ en: words(wordCount), passes: [{ start: 0, end: seconds }, { start: 20, end: 20 + seconds }] }],
  }
}

// 设问类型由服务器按题干现算：测试题干各取一句能分到该类的。
const STEMS = {
  reason: 'Why is the man late?', place: 'Where does the conversation probably take place?', detail: 'What color is the new car?',
}

function canonicalGroups(paperId, stems, { optionText = (number, label) => `${paperId} answer ${number}${label}` } = {}) {
  const numbers = Object.keys(stems)
  return {
    groups: [{
      identity: { paperId, groupId: `group:${paperId}:listening` },
      variant: {
        family: 'listening',
        questions: numbers.map(number => ({ questionId: `question:listening:${number}`, stem: [{ kind: 'text', text: STEMS[stems[number]] ?? stems[number] }] })),
        choiceOwnership: {
          ownership: 'per_question',
          sets: numbers.map(number => ({
            questionId: `question:listening:${number}`,
            options: ['A', 'B', 'C'].map(label => ({ optionId: `o${number}${label}`, label, content: [{ kind: 'text', text: optionText(number, label) }] })),
          })),
        },
      },
    }],
  }
}

function writePaper(root, paperId, materials, { version = 1, stems = null, optionText, answer = 'C' } = {}) {
  const dir = path.join(root, paperId, 'latest')
  mkdirSync(path.join(dir, 'analyses'), { recursive: true })
  mkdirSync(path.join(dir, 'canonical'), { recursive: true })
  const questionIds = materials.flatMap(item => item.questionIds)
  const allStems = stems ?? Object.fromEntries(questionIds.map(id => [id.split(':').at(-1), 'detail']))
  writeFileSync(path.join(dir, 'canonical', 'canonical-question-groups-v1.json'), JSON.stringify(canonicalGroups(paperId, allStems, optionText ? { optionText } : {})))
  writeFileSync(path.join(dir, 'paper-asset.json'), JSON.stringify({ paper: { paperId, title: `Title ${paperId}` }, content: { groups: {} } }))
  writeFileSync(path.join(dir, 'analyses', 'listening-analysis-v1.json'), JSON.stringify({
    schemaVersion: 'listening-analysis-v1', paperId, sourceAssetVersion: version,
    materials: Object.fromEntries(materials.map(item => [item.segmentId, item])),
    questions: Object.fromEntries(questionIds.map(id => [id, { questionId: id, officialAnswer: answer }])),
  }))
}

function labels(paperId, questions, { version = 1 } = {}) {
  return {
    schemaVersion: 'listening-rec-labels-v1', paperId, sourceAssetVersion: version, labelVersion: 'stem-v3+trap-v2',
    questions: Object.fromEntries(Object.entries(questions).map(([number, [stemType, traps = {}]]) => [
      `question:listening:${number}`, { groupId: `group:${paperId}:listening`, stemType, traps },
    ])),
  }
}

test('stem type hints: one per type, and each example stem is classified as its own type (BUB-468)', () => {
  assert.deepEqual(Object.keys(STEM_TYPE_HINTS), Object.keys(STEM_TYPES))
  for (const [type, hint] of Object.entries(STEM_TYPE_HINTS)) {
    const example = hint.split('例：')[1]
    assert.ok(example, `${type} hint carries an example stem`)
    assert.equal(classifyStemType(example), type, `example for ${type}: ${example}`)
  }
  assert.equal(DICTATION_CAUSE_HINTS, CAUSE_HINTS_AT_SOURCE, 'dictation.mjs re-exports the one cause-hint table')
})

test('label documents: only known stem types and traps, groups of the same paper, extra keys dropped', () => {
  const doc = labels('paper-a', { 1: ['reason', { A: 'ting_ci_lian_xiang', B: 'zhang_guan_li_dai' }] })
  const normalized = validateListeningRecLabels({ ...doc, extra: 1 }, 'paper-a')
  assert.equal(normalized.extra, undefined)
  assert.deepEqual(normalized.questions['question:listening:1'].traps, { A: 'ting_ci_lian_xiang', B: 'zhang_guan_li_dai' })
  assert.throws(() => validateListeningRecLabels(doc, 'paper-b'), /地址不一致/)
  assert.throws(() => validateListeningRecLabels(labels('paper-a', { 1: ['why'] })), /stemType/)
  assert.throws(() => validateListeningRecLabels(labels('paper-a', { 1: ['reason', { A: 'nope' }] })), /陷阱/)
  const foreign = labels('paper-a', { 1: ['reason'] })
  foreign.questions['question:listening:1'].groupId = 'group:paper-b:listening'
  assert.throws(() => validateListeningRecLabels(foreign), /不属于这套卷/)
  assert.throws(() => validateListeningRecLabels({ ...doc, questions: { 'question:reading:1': doc.questions['question:listening:1'] } }), /不是听力题/)
})

test('transcript key ignores numbering, speakers and punctuation; speech rate uses the first pass', () => {
  const body = 'Excuse me, is there a flower shop near here? Yes. Do you see the bakery over there?'
  assert.equal(transcriptKey(`Text 1 M: ${body}`), transcriptKey(`W: ${body.toUpperCase()}`))
  assert.notEqual(transcriptKey(body), transcriptKey(`${body} No.`))
  assert.equal(transcriptKey('short'), null)
  assert.equal(speechRate([{ en: 'one two three four', passes: [{ start: 1, end: 3 }, { start: 9, end: 11 }] }]), 2)
  assert.equal(speechRate([{ en: 'no time' }]), null)
})

function fixture() {
  const root = mkdtempSync(path.join(tmpdir(), 'listening-rec-'))
  const assets = path.join(root, 'assets')
  const labelsDir = path.join(root, 'labels')
  const shared = `Text 9 W: ${words(40)} repeated across papers`
  writePaper(assets, 'paper-seed', [
    material('listening-text-1', ['question:listening:1'], { subtopic: '社区生活' }),
    material('listening-text-2', ['question:listening:2'], { subtopic: '学校生活', transcript: shared }),
  ], { stems: { 1: 'reason', 2: 'place' } })
  writePaper(assets, 'paper-b', [
    material('listening-text-1', ['question:listening:1'], { subtopic: '社区生活' }), // topic only
    material('listening-text-2', ['question:listening:2', 'question:listening:3'], { subtopic: '旅行', themeGroup: '其他' }), // stem + trap
  ], { stems: { 1: 'detail', 2: 'detail', 3: 'reason' } })
  writePaper(assets, 'paper-c', [
    material('listening-text-1', ['question:listening:1'], { subtopic: '运动', themeGroup: '其他' }), // stem only
    material('listening-text-2', ['question:listening:2'], { subtopic: '学校生活', transcript: shared }), // same recording as the seed paper's text 2
  ], { stems: { 1: 'reason', 2: 'place' } })
  // 标签是 v1 版的，卷子已发 v2：陷阱不用，但设问类型现算，材料照样进表（话题、设问都不沾种子，不会被推）。
  writePaper(assets, 'paper-d', [material('listening-text-1', ['question:listening:1'], { subtopic: '天气', themeGroup: '其他' })], { version: 2 })
  const store = createListeningRecLabelStore({ paperAssetsDir: assets, labelsDir, warn: () => {} })
  store.writePaperLabels('paper-seed', labels('paper-seed', { 1: ['reason', { A: 'zhang_guan_li_dai', B: 'ting_ci_lian_xiang' }], 2: ['place'] }))
  store.writePaperLabels('paper-b', labels('paper-b', { 1: ['detail'], 2: ['detail'], 3: ['reason', { C: 'zhang_guan_li_dai' }] }))
  store.writePaperLabels('paper-c', labels('paper-c', { 1: ['reason', { B: 'ting_ci_lian_xiang' }], 2: ['place'] }))
  store.writePaperLabels('paper-d', labels('paper-d', { 1: ['reason', { A: 'zhang_guan_li_dai' }] })) // labelled for version 1, published 2
  return { root, store, labelsDir }
}

test('store binds labels to the published analysis version and builds one row per material', () => {
  const { root, store, labelsDir } = fixture()
  try {
    const snapshot = store.getSnapshot()
    assert.equal(snapshot.stats.labelled, 3)
    assert.equal(snapshot.stats.stale, 1, 'paper-d labels belong to an older version')
    assert.deepEqual(snapshot.stats.withoutTraps, ['paper-d'])
    assert.equal(snapshot.stats.migrated, 3, 'current v1 labels are written back as v2 once')
    assert.equal(snapshot.materials.length, 7, 'paper-d is in by its computed stem types')
    assert.deepEqual(snapshot.labels.get('paper-d').questions['question:listening:1'].traps, {})
    const multi = snapshot.materials.find(item => item.paperId === 'paper-b' && item.segmentId === 'listening-text-2')
    assert.deepEqual(multi.questionIds, ['question:listening:2', 'question:listening:3'])
    assert.equal(multi.groupId, 'group:paper-b:listening')
    assert.equal(multi.rate, 2.5)
    assert.equal(multi.paperTitle, 'Title paper-b', 'cards show the paper title without loading the paper')
    assert.deepEqual(Object.keys(JSON.parse(readFileSync(path.join(labelsDir, 'paper-b.json'), 'utf8'))).sort(),
      ['labelVersion', 'paperId', 'questions', 'schemaVersion', 'sourceAssetVersion'])
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('ranking: same stem type and trap first, then stem only, then topic; same paper and duplicate recordings excluded', () => {
  const { root, store } = fixture()
  try {
    const snapshot = store.getSnapshot()
    const seed = seedOf(snapshot, { paperId: 'paper-seed', questionId: 'question:listening:1', choice: 'A' })
    assert.equal(seed.stemType, 'reason')
    assert.equal(seed.trap, 'zhang_guan_li_dai')
    const ranked = rankMaterials(snapshot, seed)
    assert.deepEqual(ranked.map(item => materialKey(item.material.paperId, item.material.segmentId)),
      ['paper-b|listening-text-2', 'paper-c|listening-text-1'], 'one per paper; the seed paper never shows')
    assert.equal(ranked[0].questionId, 'question:listening:3')
    assert.deepEqual(ranked[0].reasons.map(reason => reason.kind), ['stemType', 'trap'])

    // 听词联想 counts half: a stem match with that trap still beats topic, but the topic tie-break works.
    const common = seedOf(snapshot, { paperId: 'paper-seed', questionId: 'question:listening:1', choice: 'B' })
    assert.equal(common.trap, 'ting_ci_lian_xiang')
    const commonRanked = rankMaterials(snapshot, common)
    assert.equal(commonRanked[0].material.paperId, 'paper-c')
    assert.equal(commonRanked[0].score, 3 + 1 + 0.5)

    // 我的错题「同坑新题」：只要同一类坑的材料（paper-c 只是同设问，不要）。
    assert.deepEqual(rankMaterials(snapshot, seed, { sameTrapOnly: true }).map(item => materialKey(item.material.paperId, item.material.segmentId)),
      ['paper-b|listening-text-2'])

    const duplicate = seedOf(snapshot, { paperId: 'paper-seed', questionId: 'question:listening:2', choice: null })
    assert.ok(!rankMaterials(snapshot, duplicate).some(item => item.material.paperId === 'paper-c' && item.material.segmentId === 'listening-text-2'),
      'the same recording in another paper is not a recommendation')
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('ranking modes: new skips practised materials, seen only offers them', () => {
  const { root, store } = fixture()
  try {
    const snapshot = store.getSnapshot()
    const seed = seedOf(snapshot, { paperId: 'paper-seed', questionId: 'question:listening:1', choice: 'A' })
    const attempted = new Set(['paper-b|listening-text-2'])
    assert.ok(!rankMaterials(snapshot, seed, { attempted }).some(item => item.material.paperId === 'paper-b' && item.material.segmentId === 'listening-text-2'))
    assert.equal(rankMaterials(snapshot, seed, { attempted }).find(item => item.material.paperId === 'paper-b').material.segmentId, 'listening-text-1')
    assert.deepEqual(rankMaterials(snapshot, seed, { mode: 'seen', attempted }).map(item => item.material.segmentId), ['listening-text-2'])
    assert.deepEqual(rankMaterials(snapshot, seed, { mode: 'seen' }), [])
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('attempts: recorded per user, practised materials keyed by paper and segment', () => {
  const db = new DatabaseSync(':memory:')
  ensureListeningAttemptsShape(db)
  ensureListeningAttemptsShape(db)
  const base = { paperId: 'paper-b', groupId: 'group:paper-b:listening', sourceAssetVersion: 1, segmentId: 'listening-text-2' }
  assert.equal(recordAttempts(db, 'u1', [
    { ...base, questionId: 'question:listening:2', choice: 'A', correct: true },
    { ...base, questionId: 'question:listening:3', choice: null, correct: null },
  ]), 2)
  recordAttempts(db, 'u2', [{ ...base, segmentId: 'listening-text-1', questionId: 'question:listening:1', choice: 'B', correct: false }])
  assert.deepEqual([...attemptedMaterials(db, 'u1')], ['paper-b|listening-text-2'])
  assert.deepEqual(db.prepare('SELECT choice_label, correct FROM listening_attempts WHERE user_id = ? ORDER BY question_id').all('u1')
    .map(row => [row.choice_label, row.correct]), [['A', 1], [null, null]])
})

test('mistakes: only the latest attempt counts, with the other choices of that check', () => {
  const db = new DatabaseSync(':memory:')
  ensureListeningAttemptsShape(db)
  const base = { paperId: 'paper-b', groupId: 'group:paper-b:listening', sourceAssetVersion: 1, segmentId: 'listening-text-2' }
  recordAttempts(db, 'u1', [
    { ...base, questionId: 'question:listening:2', choice: 'A', correct: false },
    { ...base, questionId: 'question:listening:3', choice: 'C', correct: false },
  ], '2026-12-08T01:00:00.000Z')
  recordAttempts(db, 'u1', [{ ...base, questionId: 'question:listening:2', choice: 'B', correct: true }], '2026-12-08T02:00:00.000Z')
  recordAttempts(db, 'u2', [{ ...base, questionId: 'question:listening:2', choice: 'A', correct: false }], '2026-12-08T03:00:00.000Z')
  const mistakes = currentMistakes(db, 'u1')
  assert.deepEqual(mistakes.map(item => [item.questionId, item.choice]), [['question:listening:3', 'C']], 'redone correctly drops out')
  assert.deepEqual(mistakes[0].segmentChoices, { 'question:listening:2': 'B', 'question:listening:3': 'C' })
  assert.equal(mistakes[0].marked, false)

  // 考完在整卷页自己记的错题：「忘了选什么」也算。
  recordAttempts(db, 'u1', [{ ...base, segmentId: 'listening-text-1', questionId: 'question:listening:1', choice: null, correct: false, marked: true }], '2026-12-08T04:00:00.000Z')
  const marked = currentMistakes(db, 'u1')[0]
  assert.deepEqual([marked.questionId, marked.choice, marked.marked], ['question:listening:1', null, true])
})

test('dictation: contractions, numbers and small typos count as heard; missed words get a kind', () => {
  const sentence = "I'm afraid we can't meet at 3 o'clock, but Mr. Brown's office opens at fifteen past four."
  const result = compareDictation(sentence, 'sentence', 'im afraid we can not meet at three oclock but brown ofice open at 15 four')
  const status = Object.fromEntries(result.words.map(word => [word.display, word.status]))
  assert.equal(status["I'm"], 'ok')
  assert.equal(status["can't"], 'ok')
  assert.equal(status['3'], 'ok')
  assert.equal(status.fifteen, 'ok')
  assert.equal(status.office, 'spelling', 'one letter off is a spelling slip, not a miss')
  assert.deepEqual(result.missed, [{ word: 'Mr', kind: 'proper' }, { word: 'past', kind: 'content' }])
  assert.equal(result.asked, 17)

  const loose = compareDictation("It's twenty-five past seven, she won't wait.", 'sentence', 'its 25 past sevn shes wont wait')
  assert.deepEqual(loose.words.filter(word => word.status !== 'ok').map(word => [word.display, word.status]), [['seven', 'spelling']],
    'its / wont without apostrophes, 25 for twenty-five; sevn is a slip')
  assert.equal(loose.extra, 1, 'shes reads as she + is: one extra word, not a miss')
  assert.equal(compareDictation('We meet at fifteen.', 'sentence', 'we meet at fiften').words.at(-1).status, 'spelling', 'spelled numbers get the slip rule')
  assert.deepEqual(dictationBlanks('Yes.'), [0], 'all function words: blank them rather than nothing')

  const blanks = dictationBlanks(sentence)
  assert.ok(blanks.length >= 2 && blanks.length <= 4)
  const filled = compareDictation(sentence, 'blanks', { [blanks[0]]: 'wrong' })
  assert.equal(filled.asked, blanks.length, 'only the blanks are asked')
  assert.equal(filled.correct, 0)

  assert.equal(dictationCause({ missed: [] }), 'synonym', 'heard every word but still answered wrong')
  assert.equal(dictationCause({ missed: [{ word: 'to', kind: 'function' }] }), 'sound')
  assert.equal(dictationCause({ missed: [{ word: 'studies', kind: 'content' }], isKnown: word => word === 'study' }), 'sound', 'inflected forms find the headword')
  assert.equal(dictationCause({ missed: [{ word: 'cello', kind: 'content' }], isKnown: () => false }), 'vocabulary')
  assert.equal(dictationCause({ missed: [{ word: 'to', kind: 'function' }], unknown: ['to'] }), 'vocabulary')
})

test('dictation: numbers count by value, however they are written', () => {
  const ok = (sentence, typed) => {
    const result = compareDictation(sentence, 'sentence', typed)
    assert.deepEqual(result.missed, [], `${sentence} <- ${typed}`)
    assert.equal(result.correct, result.asked, `${sentence} <- ${typed}`)
  }
  for (const typed of ['1500', '1,500', 'fifteen hundred', 'one thousand five hundred', '$1500']) ok('It costs $1,500 a year.', `it costs ${typed} a year`)
  for (const typed of ['20', 'twenty']) for (const other of ['30', '£30', 'thirty']) ok('Yes, we’re expecting 20 people, and £30 per person.', `yes were expecting ${typed} people and ${other} per person`)
  for (const typed of ['3.5', '3.50', '$3.50']) ok('That is $3.50.', `that is ${typed}`)
  for (const typed of ['10:30', '10.30', '10 30', 'ten thirty', '1030']) ok('Come at 10:30 p.m.', `come at ${typed} pm`)
  for (const typed of ['6', '6:00', 'six', "six o'clock"]) ok('It opens at 6:00 daily.', `it opens at ${typed} daily`)
  for (const typed of ['5%', '5', 'five percent']) ok('Take 5% off.', `take ${typed} off`)
  for (const typed of ['well-known', 'wellknown', 'well known']) ok('A well-known singer.', `a ${typed} singer`)
  for (const typed of ['300', 'three hundred']) { ok('There are 300 seats.', `there are ${typed} seats`); ok('There are three hundred seats.', `there are ${typed} seats`) }
  for (const typed of ['1998', 'nineteen ninety-eight']) ok('He moved in 1998 again.', `he moved in ${typed} again`)
  ok('Hurry up.We’ll go to the U.S. at 8 p.m. with Mrs.Green.', 'hurry up we’ll go to the US at 8 pm with mrs green')
  ok('There is a $100 fee.', 'there is a 100 fee')
  for (const typed of ['5mm', '5 mm']) ok('It is 5mm wide.', `it is ${typed} wide`)

  assert.deepEqual(compareDictation('It costs $1,500 a year.', 'sentence', 'it costs 1,600 a year').missed, [{ word: '1,500', kind: 'number' }], 'a different number is still wrong')
  assert.deepEqual(compareDictation('There are 300 seats.', 'sentence', 'there are three seats').missed.map(item => item.word), ['300'])
  assert.deepEqual(compareDictation('It opens at 6:00.', 'sentence', 'it opens at 7').missed.map(item => item.word), ['6', '00'])

  const party = 'Yes, we’re expecting 20 people, and we’re aiming for £30 per person.'
  const [twenty, thirty] = dictationBlanks(party)
  for (const typed of ['30', '£30', 'thirty']) assert.equal(compareDictation(party, 'blanks', { [twenty]: '20', [thirty]: typed }).correct, 2, typed)
  assert.equal(compareDictation(party, 'blanks', { [twenty]: '12' }).correct, 0)
})

test('dictation: a mistake takes the cause of a dictation done after its latest attempt, same version', () => {
  const db = new DatabaseSync(':memory:')
  ensureListeningAttemptsShape(db)
  const base = { paperId: 'paper-b', groupId: 'group:paper-b:listening', sourceAssetVersion: 1, segmentId: 'listening-text-2', questionId: 'question:listening:3' }
  const dictation = { paperId: 'paper-b', questionId: 'question:listening:3', sourceAssetVersion: 1, mode: 'sentence', asked: 8, correct: 7,
    missed: [{ word: 'to', kind: 'function' }], unknown: [], cause: 'sound' }
  recordDictation(db, 'u1', dictation, '2026-12-08T00:30:00.000Z')
  recordAttempts(db, 'u1', [{ ...base, choice: 'C', correct: false }], '2026-12-08T01:00:00.000Z')
  assert.equal(currentMistakes(db, 'u1')[0].dictation, null, 'a dictation before the attempt is not its cause')
  const id = recordDictation(db, 'u1', dictation, '2026-12-08T01:10:00.000Z')
  assert.equal(currentMistakes(db, 'u1')[0].dictation.cause, 'sound')
  assert.equal(recordDictation(db, 'u1', { ...dictation, id, unknown: ['to'], cause: 'vocabulary' }), id, 'the same dictation is updated')
  assert.equal(currentMistakes(db, 'u1')[0].dictation.cause, 'vocabulary')
  assert.notEqual(recordDictation(db, 'u2', { ...dictation, id, cause: 'synonym' }), id, 'another user cannot change it')
  assert.equal(currentMistakes(db, 'u1')[0].dictation.cause, 'vocabulary')
  recordDictation(db, 'u1', { ...dictation, sourceAssetVersion: 2, cause: 'synonym' }, '2026-12-08T01:20:00.000Z')
  assert.equal(currentMistakes(db, 'u1')[0].dictation, null, 'a dictation of another version does not count')
})

async function call(method, pathname, body, context, headers = {}) {
  let status = null
  let payload = null
  const handled = await runRoutes(createListeningRecRoutes(), {
    request: { method, headers }, response: { setHeader() {} }, url: new URL(`http://x${pathname}`),
    context: {
      authMode: 'enforced',
      readJsonBody: async () => body,
      sendJson: (_response, code, value) => { status = code; payload = value },
      ...context,
    },
  })
  return { handled, status, payload }
}

test('routes: label upload is owner only; recommendations need a signed-in human', async () => {
  const { root, store, labelsDir } = fixture()
  try {
    const doc = labels('paper-e', { 1: ['detail'] })
    const member = await call('PUT', '/api/listening-rec-labels/paper-e', doc, { session: { role: 'member', accountKind: 'human' }, listeningRecLabelStore: store })
    assert.equal(member.status, 403)
    assert.equal(existsSync(path.join(labelsDir, 'paper-e.json')), false)
    const agent = await call('PUT', '/api/listening-rec-labels/paper-e', doc, { session: { role: 'member', accountKind: 'import_agent' }, listeningRecLabelStore: store })
    assert.equal(agent.status, 403, 'import agents may only upload v2 labels')
    const owner = await call('PUT', '/api/listening-rec-labels/paper-e', doc, { session: { role: 'owner', accountKind: 'human' }, listeningRecLabelStore: store })
    assert.equal(owner.status, 200)
    assert.equal(owner.payload.questions, 1)
    const mismatch = await call('PUT', '/api/listening-rec-labels/paper-f', doc, { session: { role: 'owner', accountKind: 'human' }, listeningRecLabelStore: store })
    assert.equal(mismatch.status, 400)

    const anonymous = await call('GET', '/api/listening-recommendations?paperId=paper-seed&questionId=question:listening:1', null, { listeningRecLabelStore: store })
    assert.equal(anonymous.status, 401)
    const human = { session: { role: 'member', accountKind: 'human' }, listeningRecLabelStore: store }
    const bad = await call('GET', '/api/listening-recommendations?paperId=paper-seed&questionId=1', null, human)
    assert.equal(bad.status, 400)
    const db = new DatabaseSync(':memory:')
    ensureListeningAttemptsShape(db)
    recordAttempts(db, 'u1', [
      { paperId: 'paper-b', groupId: 'group:paper-b:listening', sourceAssetVersion: 1, segmentId: 'listening-text-2', questionId: 'question:listening:3', choice: 'C', correct: false },
      { paperId: 'paper-b', groupId: 'group:paper-b:listening', sourceAssetVersion: 1, segmentId: 'listening-text-2', questionId: 'question:listening:2', choice: 'A', correct: false },
      { paperId: 'paper-x', groupId: 'group:paper-x:listening', sourceAssetVersion: 1, segmentId: 'listening-text-1', questionId: 'question:listening:1', choice: 'A', correct: false },
    ])
    const withDb = { ...human, openUserDatabase: () => ({ prepare: sql => db.prepare(sql), exec: sql => db.exec(sql), close() {} }), resolveDataUserId: () => 'u1' }
    const mine = await call('GET', '/api/listening-mistakes', null, withDb)
    assert.equal(mine.status, 200)
    assert.equal(mine.payload.total, 3)
    assert.deepEqual(mine.payload.groups.map(group => [group.trap?.id ?? null, group.items.length]), [['zhang_guan_li_dai', 1], [null, 2]],
      'labelled traps first; unlabelled papers and options last')
    assert.equal(mine.payload.groups[0].items[0].paperTitle, 'Title paper-b')
    assert.equal(mine.payload.groups[0].items[0].stemType.label, '原因')
    assert.ok(mine.payload.groups[0].trap.hint)
    assert.equal((await call('GET', '/api/listening-mistakes', null, { listeningRecLabelStore: store })).status, 401)

    const unknown = await call('GET', '/api/listening-recommendations?paperId=paper-x&questionId=question:listening:1', null, human)
    assert.deepEqual(unknown.payload, { available: false, mode: 'new', seed: null, materials: [] })

    const anonymousMaterial = await call('GET', '/api/listening-recommendations/material?paperId=paper-b&segmentId=listening-text-2', null, { listeningRecLabelStore: store })
    assert.equal(anonymousMaterial.status, 401)
    const badMaterial = await call('GET', '/api/listening-recommendations/material?paperId=paper-b&segmentId=', null, human)
    assert.equal(badMaterial.status, 400)
    const missingMaterial = await call('GET', '/api/listening-recommendations/material?paperId=paper-b&segmentId=listening-text-9', null, human)
    assert.equal(missingMaterial.status, 404)

    // 我的错题点开不依赖推荐标签（没标签的 paper-x 也走这里）；读不到发布版本就 404。
    const mistakeAnonymous = await call('GET', '/api/listening-mistakes/material?paperId=paper-x&groupId=g&questionId=question:listening:1', null, { listeningRecLabelStore: store })
    assert.equal(mistakeAnonymous.status, 401)
    const mistakeBad = await call('GET', '/api/listening-mistakes/material?paperId=paper-x&groupId=&questionId=question:listening:1', null, human)
    assert.equal(mistakeBad.status, 400)
    const mistakeUnpublished = await call('GET', '/api/listening-mistakes/material?paperId=paper-x&groupId=group:paper-x:listening&questionId=question:listening:1', null, human)
    assert.equal(mistakeUnpublished.status, 404)

    const attempt = { paperId: 'paper-x', groupId: 'group:paper-x:listening', questionId: 'question:listening:1', sourceAssetVersion: 1,
      publicationDigest: `sha256:${'a'.repeat(64)}`, choice: null }
    const badMarked = await call('POST', '/api/listening-attempts', { items: [{ ...attempt, marked: 'yes' }] }, human,
      { origin: 'http://localhost:5173', 'content-type': 'application/json' })
    assert.equal(badMarked.status, 400, 'marked must be a boolean')

    const post = (body, context = withDb) => call('POST', '/api/listening-dictation-results', body, context,
      { origin: 'http://localhost:5173', 'content-type': 'application/json' })
    const heard = { paperId: 'paper-b', questionId: 'question:listening:3', sourceAssetVersion: 1, mode: 'sentence', asked: 6, correct: 5,
      missed: [{ word: 'the', kind: 'function' }] }
    assert.equal((await post(heard, { listeningRecLabelStore: store })).status, 401)
    assert.equal((await post({ ...heard, unknown: ['office'] })).status, 400, 'unknown words must be missed words')
    assert.equal((await post({ ...heard, correct: 9 })).status, 400)
    const saved = await post(heard)
    assert.equal(saved.status, 200)
    assert.equal(saved.payload.cause.id, 'sound')
    const marked = await post({ ...heard, id: saved.payload.id, unknown: ['the'] })
    assert.deepEqual([marked.payload.id, marked.payload.cause.id], [saved.payload.id, 'vocabulary'])
    // 待发箱（BUB-654）：第一次对照传到了，之后断网点的「不认识」用同一个 clientId 补发，改的是同一条。
    const clientId = '11111111-1111-4111-8111-111111111111'
    const compared = await post({ ...heard, clientId })
    const resent = await post({ ...heard, clientId, unknown: ['the'] })
    assert.deepEqual([resent.payload.id, resent.payload.cause.id], [compared.payload.id, 'vocabulary'])
    assert.deepEqual({ ...db.prepare('SELECT COUNT(*) AS n, MAX(unknown_json) AS unknown FROM listening_dictations WHERE client_id = ?').get(clientId) },
      { n: 1, unknown: '["the"]' })
    // 别的标签页换了登录的人：旧标签页带着上一个人的编号来，不记到现在这个人名下。
    const stranger = await call('POST', '/api/listening-dictation-results', { ...heard, clientId }, { ...withDb, session: { ...withDb.session, userId: 'u1' } },
      { origin: 'http://localhost:5173', 'content-type': 'application/json', 'x-eqb-owner': 'u2' })
    assert.deepEqual([stranger.status, stranger.payload.code], [409, 'study_owner_changed'])
    const withCause = await call('GET', '/api/listening-mistakes', null, withDb)
    const item = withCause.payload.groups.flatMap(group => group.items).find(entry => entry.questionId === 'question:listening:3')
    assert.equal(item.cause.label, '不认识词')
    assert.ok(!('dictation' in item))
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('content fingerprints: layout and typography do not count, words and options do', () => {
  const base = questionFingerprint({ family: 'listening', stem: 'What does the man want?', options: ['Tea.', 'Coffee.', 'Water.'] })
  assert.match(base, /^[0-9a-f]{16}$/)
  assert.equal(questionFingerprint({ family: 'listening', stem: '1.  What does the MAN want ?', options: ['C. Water.', 'A. Tea.', 'B. Coffee.'] }), base,
    'numbering, option letters and order, case and spacing are layout')
  assert.equal(questionFingerprint({ family: 'listening', stem: 'What does the man want?【此处可播放相关音频】', options: [{ text: 'Tea.' }, { text: 'Coffee.' }, { text: 'Water.' }] }), base)
  assert.notEqual(questionFingerprint({ family: 'listening', stem: 'What does the woman want?', options: ['Tea.', 'Coffee.', 'Water.'] }), base)
  assert.notEqual(questionFingerprint({ family: 'listening', stem: 'What does the man want?', options: ['Tea.', 'Coffee.', 'Juice.'] }), base)
  assert.notEqual(questionFingerprint({ family: 'reading', stem: 'What does the man want?', options: ['Tea.', 'Coffee.', 'Water.'] }), null)
  assert.equal(optionFingerprint('It’s “fine”.'), optionFingerprint("B. it's \"fine\"."))
  assert.equal(optionFingerprint('  '), null)
  assert.throws(() => questionFingerprint({ family: 'seven-choices', stem: '', options: ['A', 'B'] }), /上下文/)
  assert.throws(() => questionFingerprint({ family: 'grammar-fill', stem: 'x', options: [] }), error => error.code === 'CONTENT_FINGERPRINT_UNSUPPORTED')
  assert.throws(() => questionFingerprint({ family: 'nope', stem: 'x', options: ['a', 'b'] }), /不认识/)
  // 和连读标注（scripts/connected-speech/rules.py text_sha）对没有说话人标签的句子一致。
  assert.equal(sentenceFingerprint('That I’m here.'), '39acebbfbf4065a7')
  assert.equal(sentenceFingerprint('W: That I’m here.'), '39acebbfbf4065a7')
  assert.equal(stripSpeakerLabels('W: Hi.\nM: Hello, Man: no.'), 'Hi.\nHello, Man: no.')
})

// 从 1200 道盲标题干里每类抽 4 道；整批 1200 道已和 Python 版 stem-type-classifier-v3.py 逐题对过，0 处不同（2026-12-10）。
const STEM_SAMPLE = [
  ["Why is Ethan concerned about his parents living on their own?", 'attitude'],
  ["What is the woman concerned about?", 'attitude'],
  ["How does the woman feel about the beach?", 'attitude'],
  ["How does Tom view the fair?", 'attitude'],
  ["What is the prize of the competition this year?", 'detail'],
  ["What did Alex do in the afternoon?", 'detail'],
  ["Which experience did Hilde Dosogne encounter during her marathon journey?", 'detail'],
  ["What is the man asking the woman to do?", 'detail'],
  ["What can we learn about Mike?", 'implication'],
  ["What do we know about Judy?", 'implication'],
  ["What does the man mean in the end?", 'implication'],
  ["What does the man mean in the end?", 'implication'],
  ["What is suggested when people do common household chores?", 'intention'],
  ["What is the new thing that Mark wants to draw on?", 'intention'],
  ["What does the man want to do on the weekend?", 'intention'],
  ["Why does the man make the call?", 'intention'],
  ["What are the speakers talking about?", 'main_idea'],
  ["What are the speakers talking about?", 'main_idea'],
  ["What are the speakers mainly discussing?", 'main_idea'],
  ["What are the speakers mainly talking about?", 'main_idea'],
  ["What does the man plan to do?", 'next_action'],
  ["What will the speakers do first?", 'next_action'],
  ["What will the woman probably do next?", 'next_action'],
  ["What will the woman probably do next?", 'next_action'],
  ["Where does the conversation probably take place?", 'place'],
  ["Where is the statue of Diane Gosforth now?", 'place'],
  ["Where does the man work?", 'place'],
  ["Where does the conversation probably take place?", 'place'],
  ["Why is Dave staying at his brother’s house?", 'reason'],
  ["What causes the problem according to the woman?", 'reason'],
  ["Why do the speakers rule out Lisa as a helper?", 'reason'],
  ["What makes Lenali different from other apps?", 'reason'],
  ["Who is Carlston?", 'relationship'],
  ["Who is the target audience for the man’s books?", 'relationship'],
  ["What is the probable relationship between Michael and Sarah?", 'relationship'],
  ["What is the probable relationship between the speakers?", 'relationship'],
  ["What was the original price of the shirt?", 'time_number'],
  ["How many tennis courts are there in the park now?", 'time_number'],
  ["When did the man start acting?", 'time_number'],
  ["How much will Jason pay in total?", 'time_number'],
]

test('stem types: the ported rule v3 agrees with the offline classifier', () => {
  for (const [stem, type] of STEM_SAMPLE) assert.equal(classifyStemType(stem), type, stem)
  assert.equal(classifyStemType(''), 'detail')
})

const TRANSCRIPT = `W: ${words(30)} I can't make it before noon, so let's meet this afternoon. M: Sure, I'll book the cafe near the station.`

function republishFixture() {
  const root = mkdtempSync(path.join(tmpdir(), 'listening-rec-v2-'))
  const assets = path.join(root, 'assets')
  const labelsDir = path.join(root, 'labels')
  const stems = { 1: 'Why does the woman change the time?', 2: 'Where will the speakers meet?' }
  const optionText = (number, label) => ({ 1: { A: 'She has a class.', B: 'She will be late.', C: 'She is ill.' },
    2: { A: 'At the station.', B: 'At a cafe.', C: 'At school.' } })[number][label]
  const materials = [material('listening-text-1', ['question:listening:1', 'question:listening:2'], { subtopic: '日常安排', transcript: TRANSCRIPT })]
  writePaper(assets, 'paper-r', materials, { stems, optionText, answer: 'B' })
  const store = createListeningRecLabelStore({ paperAssetsDir: assets, labelsDir, warn: () => {} })
  return { root, assets, labelsDir, store, stems, optionText, materials }
}

test('labels v2: v1 migrates once, survives a republish with options reordered, and a changed question drops its labels', () => {
  const { root, assets, labelsDir, store, stems, optionText, materials } = republishFixture()
  try {
    store.writePaperLabels('paper-r', labels('paper-r', { 1: ['reason', { A: 'zhang_guan_li_dai', C: 'ting_ci_lian_xiang' }], 2: ['place', { A: 'ting_ci_lian_xiang' }] }))
    const first = store.getSnapshot()
    assert.equal(first.stats.migrated, 1)
    const v2Path = path.join(labelsDir, 'v2', 'paper-r.json')
    const migrated = validateRecLabelsV2(JSON.parse(readFileSync(v2Path, 'utf8')), 'paper-r')
    assert.equal(migrated.labelVersion, 'stem-v3+trap-v2@v1-migrated')
    assert.ok(existsSync(path.join(labelsDir, 'paper-r.json')), 'the v1 file stays until v2 is confirmed')
    assert.deepEqual(first.labels.get('paper-r').questions['question:listening:1'].traps, { A: 'zhang_guan_li_dai', C: 'ting_ci_lian_xiang' })
    assert.equal(first.labels.get('paper-r').questions['question:listening:1'].stemType, 'reason')
    assert.equal(first.labels.get('paper-r').labelVersion, 'stem-v3;stem-v3+trap-v2,stem-v3+trap-v2@v1-migrated')
    store.invalidate()
    assert.equal(store.getSnapshot().stats.migrated, 0, 'migration is idempotent')

    // 返修重发 v2：第 1 题选项换了顺序（A↔C），第 2 题题干改了。
    const swapped = (number, label) => optionText(number, number === '1' ? ({ A: 'C', B: 'B', C: 'A' })[label] : label)
    writePaper(assets, 'paper-r', materials, { version: 2, stems: { ...stems, 2: 'Where will the two speakers meet up?' }, optionText: swapped, answer: 'B' })
    store.invalidate()
    const second = store.getSnapshot()
    assert.equal(second.labels.get('paper-r').sourceAssetVersion, 2)
    assert.deepEqual(second.labels.get('paper-r').questions['question:listening:1'].traps, { C: 'zhang_guan_li_dai', A: 'ting_ci_lian_xiang' },
      'traps follow the option text, not the letter')
    assert.deepEqual(second.labels.get('paper-r').questions['question:listening:2'].traps, {}, 'a changed question is a new question')
    assert.equal(second.stats.stale, 1, 'the v1 file is for the old version now')
    assert.equal(second.materials.length, 1)
    const fingerprint = second.labels.get('paper-r').questions['question:listening:1'].fingerprint
    assert.equal(second.byFingerprint.get(fingerprint).stemType, 'reason')
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('labels v2 from import: built from the worker\'s letters, uploaded, and read back on the published question', async () => {
  const { root, store, labelsDir, stems, optionText } = republishFixture()
  try {
    const question = (number, extra) => ({
      questionId: `question:listening:${number}`, stem: stems[number], answer: 'B', transcript: TRANSCRIPT,
      options: ['A', 'B', 'C'].map(label => ({ label, text: optionText(String(number), label) })), ...extra,
    })
    const { document, problems } = buildRecLabelsV2({ paperId: 'paper-r', questions: [
      question(1, { traps: { A: 'zhang_guan_li_dai', C: 'shu_zi_ji_suan' }, evidence: [{ heard: "can't make it before noon", option: 'will be late' }] }),
      question(2, { traps: { A: 'ting_ci_lian_xiang', B: 'other' }, evidence: [{ heard: 'in the park', option: 'a cafe' }] }),
    ] })
    assert.deepEqual(buildRecLabelsV2({ paperId: 'paper-r', questions: [question(1, {})] }).document, null, 'nothing labelled, nothing written')
    assert.deepEqual(problems, ['question:listening:2 把正确答案 B 标成了陷阱', 'question:listening:2 错项 C 没标陷阱（不贴切就标 other）',
      'question:listening:2 证据词组「in the park」不在这段原文里'])
    const fingerprint = questionFingerprint({ family: 'listening', stem: stems[1], options: ['A', 'B', 'C'].map(label => optionText('1', label)) })
    assert.deepEqual(document.questions[fingerprint].evidence, [{ heard: "can't make it before noon", option: 'will be late' }])

    const agent = { session: { role: 'member', accountKind: 'import_agent' }, listeningRecLabelStore: store }
    const uploaded = await call('PUT', '/api/listening-rec-labels/paper-r', document, agent)
    assert.equal(uploaded.status, 200)
    assert.equal(uploaded.payload.questions, 2)
    const member = await call('PUT', '/api/listening-rec-labels/paper-r', document, { ...agent, session: { role: 'member', accountKind: 'human' } })
    assert.equal(member.status, 403)

    // 完工单（BUB-626）：按题报哪些还没有标签；第 2 题删掉标签就报出来。
    const status = await call('GET', '/api/listening-rec-labels/paper-r', null, agent)
    assert.equal(status.status, 200)
    assert.deepEqual([status.payload.stored, status.payload.missing.some(entry => entry.questionId === 'question:listening:1')], [2, false])
    assert.equal((await call('GET', '/api/listening-rec-labels/paper-r', null, { ...agent, session: { role: 'member', accountKind: 'human' } })).status, 403)
    assert.equal((await call('GET', '/api/listening-rec-labels/paper-none', null, agent)).status, 404)

    const snapshot = store.getSnapshot()
    const read = snapshot.labels.get('paper-r').questions
    assert.deepEqual(read['question:listening:1'].traps, { A: 'zhang_guan_li_dai', C: 'shu_zi_ji_suan' })
    assert.deepEqual(read['question:listening:1'].evidence, [{ heard: "can't make it before noon", option: 'will be late' }])
    assert.deepEqual(snapshot.stats.unmatchedV2, [])

    // 第二次上传只带第 1 题：按题合并，第 2 题的标签留着。
    const again = { ...document, questions: { [fingerprint]: { traps: { [optionFingerprint(optionText('1', 'A'))]: 'fou_ding_zhuan_zhe' }, evidence: [] } } }
    const merged = await call('PUT', '/api/listening-rec-labels/paper-r', again, agent)
    assert.equal(merged.status, 200, JSON.stringify(merged.payload))
    assert.equal(merged.payload.stored, 2)
    assert.deepEqual(store.getSnapshot().labels.get('paper-r').questions['question:listening:1'].traps, { A: 'fou_ding_zhuan_zhe' })
    assert.deepEqual(store.getSnapshot().labels.get('paper-r').questions['question:listening:2'].traps, { A: 'ting_ci_lian_xiang' })

    // worker 漏标的题（空条目）不会清掉已有标签。
    const empty = { ...document, questions: { [fingerprint]: { traps: {}, evidence: [] } } }
    assert.equal((await call('PUT', '/api/listening-rec-labels/paper-r', empty, agent)).status, 200)
    assert.deepEqual(store.getSnapshot().labels.get('paper-r').questions['question:listening:1'].traps, { A: 'fou_ding_zhuan_zhe' })

    // 证据词组到读的时候还要对得上原文和正确选项（侧库文件被手改也不会把错的对应展示出去）。
    const stored = JSON.parse(readFileSync(path.join(labelsDir, 'v2', 'paper-r.json'), 'utf8'))
    const { [fingerprint]: _gone, ...others } = stored.questions
    writeFileSync(path.join(labelsDir, 'v2', 'paper-r.json'), JSON.stringify({ ...stored, questions: others }))
    assert.ok(store.readPaperLabels('paper-r').missing.some(entry => entry.questionId === 'question:listening:1' && entry.fingerprint === fingerprint))
    stored.questions[fingerprint].evidence = [{ heard: 'not in the recording', option: 'will be late' }]
    writeFileSync(path.join(labelsDir, 'v2', 'paper-r.json'), JSON.stringify(stored))
    store.invalidate()
    const checked = store.getSnapshot()
    assert.deepEqual(checked.labels.get('paper-r').questions['question:listening:1'].evidence, [])
    assert.equal(checked.stats.droppedEvidence, 1)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('a newly imported paper with no labels at all is recommended by its computed stem type', () => {
  const { root, store } = fixture()
  try {
    writePaper(path.join(root, 'assets'), 'paper-new', [
      material('listening-text-1', ['question:listening:1'], { subtopic: '博物馆', themeGroup: '其他' }),
    ], { stems: { 1: 'Why did the boy go to the museum?' } })
    store.invalidate()
    const snapshot = store.getSnapshot()
    assert.ok(snapshot.stats.withoutTraps.includes('paper-new'))
    const seed = seedOf(snapshot, { paperId: 'paper-seed', questionId: 'question:listening:1', choice: 'A' })
    const ranked = rankMaterials(snapshot, seed, { limit: 5 })
    const fresh = ranked.find(item => item.material.paperId === 'paper-new')
    assert.ok(fresh, 'same stem type 原因 is enough to be recommended')
    assert.deepEqual(fresh.reasons.map(reason => reason.kind), ['stemType'])
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('question index reads stems and option texts from the published canonical groups', () => {
  const index = listeningQuestionIndex({ groups: [
    { identity: { paperId: 'p', groupId: 'group:p:listening' }, variant: { family: 'listening',
      questions: [{ questionId: 'question:listening:1', stem: [{ kind: 'text', text: 'Where ' }, { kind: 'text', text: 'are they?' }] }],
      choiceOwnership: { sets: [{ questionId: 'question:listening:1', options: ['A', 'B', 'C'].map(label => ({ label, content: [{ kind: 'text', text: `In ${label}.` }] })) }] } } },
    { identity: { paperId: 'p', groupId: 'group:p:reading-a' }, variant: { family: 'reading', questions: [] } },
  ] }, 'p')
  assert.deepEqual([...index.keys()], ['question:listening:1'])
  const entry = index.get('question:listening:1')
  assert.equal(entry.stem, 'Where are they?')
  assert.equal(entry.stemType, 'place')
  assert.equal(entry.groupId, 'group:p:listening')
  assert.equal(entry.fingerprint, questionFingerprint({ family: 'listening', stem: 'Where are they?', options: ['In A.', 'In B.', 'In C.'] }))
})

test('progress: latest practice attempt per question, counted by stem type of the same label version', () => {
  const db = new DatabaseSync(':memory:')
  ensureListeningAttemptsShape(db)
  const q = (paperId, number, extra) => ({ paperId, groupId: `group:${paperId}:listening`, sourceAssetVersion: 1,
    segmentId: 'listening-text-1', questionId: `question:listening:${number}`, choice: 'A', ...extra })
  recordAttempts(db, 'u1', [q('p1', 1, { correct: false }), q('p1', 2, { correct: true }), q('p1', 3, { correct: null })], '2026-12-08T00:00:00.000Z')
  // 第 1 题重做对了：只看最近一次。
  recordAttempts(db, 'u1', [q('p1', 1, { correct: true })], '2026-12-09T00:00:00.000Z')
  // 自己记的错题不算；标签版本对不上的不算；别人的不算。
  recordAttempts(db, 'u1', [q('p1', 4, { correct: false, marked: true }), q('p2', 1, { correct: false, sourceAssetVersion: 2 })])
  recordAttempts(db, 'u2', [q('p1', 2, { correct: false })])
  const snapshot = { labels: new Map([
    ['p1', { sourceAssetVersion: 1, questions: {
      'question:listening:1': { stemType: 'detail' }, 'question:listening:2': { stemType: 'main_idea' },
      'question:listening:3': { stemType: 'detail' }, 'question:listening:4': { stemType: 'detail' },
    } }],
    ['p2', { sourceAssetVersion: 1, questions: { 'question:listening:1': { stemType: 'reason' } } }],
  ]) }
  // 路由先按当前标签刷新派生状态，再数（state.mjs ensureFreshState）。
  const writable = () => ({ prepare: sql => db.prepare(sql), exec: sql => db.exec(sql), close() {} })
  const progressOf = (user, labels) => {
    ensureFreshState(db, user, labels, writable)
    return listeningProgress(db, user, labels)
  }
  assert.deepEqual(progressOf('u1', snapshot), {
    attempted: 2, correct: 2,
    stemTypes: [{ id: 'main_idea', label: '主旨话题', attempted: 1, correct: 1 }, { id: 'detail', label: '细节事实', attempted: 1, correct: 1 }],
  })
  assert.deepEqual(progressOf('u1', null), { attempted: 0, correct: 0, stemTypes: [] }, 'no labels yet: nothing to count')
  assert.deepEqual(progressOf('u2', snapshot).stemTypes, [{ id: 'main_idea', label: '主旨话题', attempted: 1, correct: 0 }])
})

test('BUB-506: the snapshot is built in the background and a stale one keeps serving while it rebuilds', async () => {
  const { root, labelsDir } = fixture()
  try {
    let clock = 1_000
    let readers = 0
    const store = createListeningRecLabelStore({
      paperAssetsDir: path.join(root, 'assets'), labelsDir, warn: () => {}, now: () => clock, sliceMs: 0,
      runWithReader: action => { readers += 1; return action() },
    })
    const warmed = await store.warm()
    assert.equal(readers, 1, 'the background build runs in its own reader')
    assert.equal(warmed.materials.length, 7)
    assert.equal(store.getSnapshot(), warmed, 'the first request reuses the warmed snapshot')
    assert.ok(store.lastBuild().ms >= 0)
    clock += 11 * 60 * 1000
    const stale = store.getSnapshot()
    assert.equal(stale, warmed, 'an expired snapshot keeps serving; no rebuild on the request')
    const rebuilt = await store.warm()
    assert.equal(readers, 2, 'the expiry started one background rebuild')
    assert.notEqual(rebuilt, warmed)
    assert.equal(store.getSnapshot(), rebuilt)
    // A write during a background build: that build is not adopted.
    const pending = store.warm()
    store.invalidate()
    await pending
    assert.notEqual(store.getSnapshot(), rebuilt)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('BUB-632: a publish that lands while a doomed rebuild runs still gets the newest snapshot', async () => {
  const { root, labelsDir } = fixture()
  try {
    let reads = 0
    let failFirst
    const store = createListeningRecLabelStore({
      paperAssetsDir: path.join(root, 'assets'), labelsDir, warn: () => {}, sliceMs: 0,
      runWithReader: async action => {
        reads += 1
        if (reads === 1) await new Promise((_, reject) => { failFirst = reject })
        return action()
      },
    })
    const first = store.refresh()
    const second = store.refresh()
    failFirst(new Error('disk hiccup'))
    const [a, b] = await Promise.all([first, second])
    assert.equal(reads, 2)
    assert.equal(b?.materials.length, 7)
    assert.equal(a, b)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('BUB-632: publishing several papers in a row rebuilds one snapshot at a time and ends on the newest', async () => {
  const { root, labelsDir } = fixture()
  try {
    let live = 0
    let most = 0
    const store = createListeningRecLabelStore({
      paperAssetsDir: path.join(root, 'assets'), labelsDir, warn: () => {}, sliceMs: 0,
      runWithReader: async action => {
        live += 1
        most = Math.max(most, live)
        try { return await action() } finally { live -= 1 }
      },
    })
    const first = await store.warm()
    const refreshed = []
    for (let paper = 0; paper < 5; paper += 1) {
      refreshed.push(store.refresh())
      await new Promise(resolve => setImmediate(resolve))
      assert.equal(store.getSnapshot(), first, 'the old snapshot keeps serving meanwhile')
    }
    const results = await Promise.all(refreshed)
    assert.equal(most, 1, 'never two rebuilds at once')
    assert.notEqual(results[4], first)
    assert.ok(results.every(snapshot => snapshot === results[4]), 'every caller gets the snapshot built after the last publish')
    assert.equal(store.getSnapshot(), results[4])
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('BUB-650: a paper is read in small steps; a file written between two of them is read again next time', async () => {
  const { root, labelsDir } = fixture()
  try {
    const assets = path.join(root, 'assets')
    const make = () => createListeningRecLabelStore({ paperAssetsDir: assets, labelsDir, warn: () => {}, sliceMs: 0, runWithReader: async action => action() })
    const paperId = readdirSync(assets).sort()[0]
    const file = path.join(assets, paperId, 'latest', 'analyses', 'listening-analysis-v1.json')
    let turns = 0
    for (let at = 1; at <= 40; at += 1) {
      const store = make()
      let finished = false
      const building = store.warm().finally(() => { finished = true })
      for (let turn = 0; turn < at && !finished; turn += 1) await new Promise(resolve => setImmediate(resolve))
      if (!finished) turns = at
      const analysis = JSON.parse(readFileSync(file, 'utf8'))
      for (const material of Object.values(analysis.materials)) material.topic = { ...material.topic, subtopic: `written at turn ${at}` }
      analysis.padding = 'x'.repeat(at) // another size each time: a coarse file clock cannot hide the write
      writeFileSync(file, JSON.stringify(analysis))
      await building
      const again = await store.refresh()
      const topics = again.materials.filter(material => material.paperId === paperId).map(material => material.topic.subtopic)
      assert.ok(topics.length && topics.every(topic => topic === `written at turn ${at}`), `${at}: ${topics}`)
    }
    assert.ok(turns >= 10, `the build ended after ${turns} turns`)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('dictation: every missed word the comparison returns is accepted by the save route', () => {
  for (const sentence of ['It costs $1,500 a year, or 3.50 a day.', 'Come at 10:30 p.m. on the 5th, Mr. O’Neil said.', 'A 5mm well-known U.S. constructor in the 1980s.']) {
    const { missed } = compareDictation(sentence, 'sentence', 'nothing')
    assert.ok(missed.length > 3)
    for (const { word } of missed) assert.match(word, DICTATION_WORD, `${sentence}: ${word}`)
  }
})

test('dictation: records saved before numbers were compared by value keep their words, cause and counts, and can still be changed', async () => {
  // 旧切词存下的样子（照搬当时算出来的结果）：1,500 是「1」「500」两个词。听写记录只存词的文字，不存词在原句里的位置。
  const saved = [
    { asked: 7, correct: 5, missed: [{ word: 'must', kind: 'function' }, { word: 'said', kind: 'content' }] }, // We must leave at once, she said.
    { asked: 5, correct: 4, missed: [{ word: '30', kind: 'number' }] }, // It is £30 per person.
    { asked: 6, correct: 4, missed: [{ word: '1', kind: 'number' }, { word: '500', kind: 'number' }] }, // It costs $1,500 a year.
  ].map((item, index) => ({ ...item, paperId: 'paper-a', questionId: `question:listening:${index + 1}`, sourceAssetVersion: 1, mode: 'sentence',
    clientId: `11111111-1111-4111-8111-11111111111${index}` }))
  const db = new DatabaseSync(':memory:')
  ensureListeningAttemptsShape(db)
  recordAttempts(db, 'u1', saved.map(({ paperId, questionId }) => ({ paperId, groupId: 'g', questionId, segmentId: 'listening-text-1', sourceAssetVersion: 1, choice: 'A', correct: false })),
    '2026-12-23T08:00:00.000Z')
  const ids = saved.map(item => recordDictation(db, 'u1', { ...item, unknown: [], cause: 'sound' }, '2026-12-23T09:00:00.000Z'))
  const rows = () => db.prepare('SELECT id, asked, correct, missed_json AS missed, unknown_json AS unknown, cause FROM listening_dictations ORDER BY question_id').all().map(row => ({ ...row }))
  const before = rows()
  ensureListeningAttemptsShape(db)
  const byQuestion = items => items.toSorted((a, b) => a.questionId.localeCompare(b.questionId)).map(item => [item.dictation.cause, item.dictation.missed])
  const expected = saved.map(item => ['sound', item.missed])
  assert.deepEqual(byQuestion(currentMistakes(db, 'u1')), expected)
  assert.deepEqual(byQuestion(mistakeBook(db, 'u1').open), expected)
  assert.deepEqual(rows(), before, 'reading does not rewrite old records')

  const post = body => call('POST', '/api/listening-dictation-results', body, { session: { role: 'member', accountKind: 'human' },
    openUserDatabase: () => ({ prepare: sql => db.prepare(sql), exec: sql => db.exec(sql), close() {} }), resolveDataUserId: () => 'u1' },
  { origin: 'http://localhost:5173', 'content-type': 'application/json' })
  // 上线前就打开着的页面：对照后点「不认识」，带的还是旧切词的词。
  for (const [index, item] of saved.entries()) {
    const word = item.missed.at(-1).word
    const changed = await post({ ...item, unknown: [word] })
    assert.deepEqual([changed.status, changed.payload.id, changed.payload.cause.id], [200, ids[index], 'vocabulary'])
    assert.deepEqual(rows()[index], { ...before[index], unknown: JSON.stringify([word]), cause: 'vocabulary' })
  }
  // 新页面用同一条再存：换成新切词的词。
  const redone = await post({ ...saved[2], asked: 5, correct: 4, missed: [{ word: '1,500', kind: 'number' }] })
  assert.deepEqual([redone.status, redone.payload.id, rows()[2].missed], [200, ids[2], '[{"word":"1,500","kind":"number"}]'])
  assert.equal(rows().length, 3)
})
