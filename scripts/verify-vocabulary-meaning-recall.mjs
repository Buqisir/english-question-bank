import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import {
  buildCombinedVocabularyPrintPayload,
  createVocabularyDictationRecord,
  createVocabularyDictationTask,
  createVocabularyMeaningRecallRecord,
  createVocabularySetFromEntries,
  createVocabularyStudent,
  getVocabularySet,
  ensureSharedVocabularyShape,
  ensureUserVocabularyShape,
  getStudentVocabularyMeaningStates,
  getSuggestedVocabularyMeaningRecall,
  getVocabularyDictationTask,
  getVocabularyMeaningRecallRecord,
  listVocabularySetLibrary,
  listVocabularyMeaningRecallRecords,
  replaceVocabularyProgram,
  restoreVocabularyMeaningRecallRecord,
  updateStudentVocabularyWordFlag,
  updateVocabularyMeaningRecallRecord,
  voidVocabularyMeaningRecallRecord,
} from '../server/vocabulary/vocabularyStore.mjs'
import { getMarkSheet, getStudentMarkStates, listMarkHistory, readCarriedEntries, saveMarkSheet, saveMarkSheetPage } from '../server/vocabulary/markSheetStore.mjs'
import { isReviewSet, localDay, pickReviewWords, pickStubbornWords, stubbornInSet, stubbornLimit, reviewCycle, reviewSetTitle } from '../app/src/features/vocabulary-review/reviewCycle.ts'
import { defaultDayKinds, pickTodayCheck, planNewWords, planVocabularyDays } from '../app/src/features/vocabulary-review/weekPlan.ts'
import { buildVocabularyWeekPrintPayloads } from '../server/vocabulary/vocabularyRoutes.mjs'
import { runDictationBatch } from '../app/src/features/vocabulary-dictation-workbench/dictationBatch.ts'
import { classGapDays, recallProbability } from '../server/vocabulary/recallRisk.mjs'

function makeEntry(index) {
  const headword = `recall${String(index + 1).padStart(2, '0')}`
  return {
    id: `recall-entry-${String(index + 1).padStart(2, '0')}`,
    groupId: 'group-1',
    headword,
    phonetic: `/${headword}/`,
    partOfSpeech: 'n.',
    sourceMeanings: [`${headword} 来源义`],
    teachingSense: `${headword} 核心义`,
    pronunciationMode: 'syllables',
    syllables: [headword],
    example: {
      english: `We remember ${headword}.`,
      chinese: `我们记得 ${headword}。`,
      highlight: headword,
      reviewStatus: 'approved',
    },
    exampleCandidates: ['a', 'b', 'c'].map((candidateId) => ({
      candidateId,
      version: 'meaning-recall-test-v1',
      teachingSense: `${headword} 核心义`,
      english: `We remember ${headword} in ${candidateId}.`,
      chinese: `我们在 ${candidateId} 中记得 ${headword}。`,
      highlight: headword,
      reviewStatus: 'approved',
    })),
    visual: {
      key: `visual-${headword}`,
      version: 'meaning-recall-test-v1',
      path: `/vocabulary-assets/test/${headword}.svg`,
      alt: `${headword} 教学图`,
    },
    audio: {
      key: `audio-${headword}`,
      version: 'eqb-british-teacher-v1',
      path: `/vocabulary-assets/test/${headword}.mp3`,
      voice: 'eqb-british-teacher-v1',
    },
    source: {
      stage: 'core',
      day: 1,
      sourceOrder: index + 1,
      printedPage: 1,
      verification: 'page-checked',
    },
  }
}

const root = mkdtempSync(path.join(tmpdir(), 'eqb-vocabulary-meaning-recall-'))
const bankDb = new DatabaseSync(path.join(root, 'question-bank.sqlite'))
const userDb = new DatabaseSync(path.join(root, 'user-data.sqlite'))
bankDb.exec('PRAGMA foreign_keys = ON')
userDb.exec('PRAGMA foreign_keys = ON')
ensureSharedVocabularyShape(bankDb)
ensureUserVocabularyShape(userDb)
ensureUserVocabularyShape(userDb)

const entries = Array.from({ length: 10 }, (_, index) => makeEntry(index))
replaceVocabularyProgram(bankDb, {
  id: 'wanwei-round-one-v1',
  version: 'meaning-recall-test-v1',
  title: '万唯1600词',
  subtitle: '词义抽查测试',
  sourceTitle: '测试词表',
  sourceEdition: 'v1',
  totalPlannedEntries: 1600,
  groups: [{
    id: 'group-1',
    stage: 'core',
    week: 1,
    group: 1,
    sourceLabel: 'Day 1',
    startOrder: 1,
    endOrder: entries.length,
  }],
  entries,
})

const dbs = { userDb, bankDb }
const student = createVocabularyStudent(userDb, 'teacher-a', { displayName: '小林' })
const otherStudent = createVocabularyStudent(userDb, 'teacher-a', { displayName: '小周' })
const setA = createVocabularySetFromEntries(dbs, 'teacher-a', {
  studentId: student.id,
  programId: 'wanwei-round-one-v1',
  title: '第一组',
  entryIds: entries.slice(0, 6).map((entry) => entry.id),
})
const setB = createVocabularySetFromEntries(dbs, 'teacher-a', {
  studentId: student.id,
  programId: 'wanwei-round-one-v1',
  title: '第二组',
  entryIds: entries.slice(4, 10).map((entry) => entry.id),
})
const otherSet = createVocabularySetFromEntries(dbs, 'teacher-a', {
  studentId: otherStudent.id,
  programId: 'wanwei-round-one-v1',
  title: '另一名学生',
  entryIds: [entries[0].id],
})

assert.throws(() => createVocabularyMeaningRecallRecord(dbs, 'teacher-a', {
  studentId: student.id,
  programId: 'wanwei-round-one-v1',
  sourceSetIds: [setA.id, otherSet.id],
}), /不属于当前学生/)
assert.throws(() => createVocabularyMeaningRecallRecord(dbs, 'teacher-b', {
  studentId: student.id,
  programId: 'wanwei-round-one-v1',
  sourceSetIds: [setA.id],
}), /学生档案不存在/)

const subsetDraft = createVocabularyMeaningRecallRecord(dbs, 'teacher-a', {
  studentId: student.id,
  programId: 'wanwei-round-one-v1',
  sourceSetIds: [setA.id, setB.id],
  entryIds: [entries[0].id],
  orderMode: 'source',
  recallDate: '2026-08-09',
  status: 'completed',
  results: [{ entryId: entries[0].id, result: 'correct' }],
})
assert.deepEqual(subsetDraft.sourceSets.map((source) => source.setId), [setA.id], '只保留实际贡献词条的来源组')
const subsetLibrary = listVocabularySetLibrary(userDb, 'teacher-a', {
  studentId: student.id,
  programId: 'wanwei-round-one-v1',
  pageSize: 20,
})
assert.equal(subsetLibrary.items.find((item) => item.id === setA.id).dictationSummary.meaningRecall.latestDate, '2026-08-09')
assert.equal(subsetLibrary.items.find((item) => item.id === setB.id).dictationSummary.meaningRecall.latestDate, null, '未贡献词条的组不得被计为已抽查')

const draft = createVocabularyMeaningRecallRecord(dbs, 'teacher-a', {
  studentId: student.id,
  programId: 'wanwei-round-one-v1',
  sourceSetIds: [setA.id, setB.id],
  entryIds: [...entries].reverse().map((entry) => entry.id),
  orderMode: 'source',
  recallDate: '2026-08-10',
})
assert.equal(draft.status, 'draft')
assert.equal(draft.entryCount, 10)
assert.deepEqual(draft.entries.map((entry) => entry.id), entries.map((entry) => entry.id))
assert.deepEqual(draft.entries[4].sourceSetIds, [setA.id, setB.id])
assert.equal(draft.entries.every((entry) => entry.result === 'untested'), true)
assert.throws(() => updateVocabularyMeaningRecallRecord(userDb, 'teacher-a', draft.id, {
  status: 'completed',
}), /至少要抽查一个词/)

const firstWrong = updateVocabularyMeaningRecallRecord(userDb, 'teacher-a', draft.id, {
  status: 'completed',
  results: [{ entryId: entries[0].id, result: 'wrong' }],
})
assert.equal(firstWrong.status, 'completed')
let states = getStudentVocabularyMeaningStates(userDb, 'teacher-a', student.id, 'wanwei-round-one-v1')
assert.equal(states.find((state) => state.id === entries[0].id).status, 'pending')
const meaningOnlyPrint = buildCombinedVocabularyPrintPayload(userDb, 'teacher-a', {
  studentId: student.id,
  programId: 'wanwei-round-one-v1',
  title: '认词错词字帖',
  entryIds: [entries[0].id],
})
assert.deepEqual(
  meaningOnlyPrint.vocabularySet.entries.map((entry) => entry.id),
  [entries[0].id],
  '只有认词错误历史的词也必须能进入错词打印资料',
)
assert.throws(
  () => buildCombinedVocabularyPrintPayload(userDb, 'teacher-a', {
    studentId: student.id,
    programId: 'wanwei-round-one-v1',
    title: '无复习历史',
    entryIds: [entries[9].id],
  }),
  (error) => error?.code === 'vocabulary_print_review_state_missing',
  '没有认词或听写复习历史的词仍必须被拒绝',
)

createVocabularyMeaningRecallRecord(dbs, 'teacher-a', {
  studentId: student.id,
  programId: 'wanwei-round-one-v1',
  sourceSetIds: [setA.id],
  entryIds: [entries[0].id],
  orderMode: 'source',
  recallDate: '2026-08-10',
  status: 'completed',
  results: [{ entryId: entries[0].id, result: 'wrong' }],
})
states = getStudentVocabularyMeaningStates(userDb, 'teacher-a', student.id, 'wanwei-round-one-v1')
assert.equal(states.find((state) => state.id === entries[0].id).status, 'pending')
assert.equal(states.find((state) => state.id === entries[0].id).currentWrongDateCount, 1)

const repeatedRecord = createVocabularyMeaningRecallRecord(dbs, 'teacher-a', {
  studentId: student.id,
  programId: 'wanwei-round-one-v1',
  sourceSetIds: [setA.id],
  entryIds: [entries[0].id, entries[1].id],
  orderMode: 'source',
  recallDate: '2026-08-11',
  status: 'completed',
  results: [
    { entryId: entries[0].id, result: 'wrong' },
    { entryId: entries[1].id, result: 'wrong' },
  ],
})
states = getStudentVocabularyMeaningStates(userDb, 'teacher-a', student.id, 'wanwei-round-one-v1')
assert.equal(states.find((state) => state.id === entries[0].id).status, 'repeated')
assert.equal(states.find((state) => state.id === entries[1].id).status, 'pending')

const recoveryTask = createVocabularyDictationTask(dbs, 'teacher-a', {
  studentId: student.id,
  programId: 'wanwei-round-one-v1',
  sourceSetIds: [setA.id],
  entryIds: [entries[0].id, entries[1].id, entries[2].id],
  title: '恢复检测',
  accent: 'american',
})
createVocabularyDictationRecord(userDb, 'teacher-a', recoveryTask.id, {
  mode: 'all',
  status: 'completed',
  dictationDate: '2026-08-12',
  results: [
    { entryId: entries[0].id, result: 'correct' },
    { entryId: entries[1].id, result: 'wrong' },
    { entryId: entries[2].id, result: 'wrong' },
  ],
})
states = getStudentVocabularyMeaningStates(userDb, 'teacher-a', student.id, 'wanwei-round-one-v1')
assert.equal(states.find((state) => state.id === entries[0].id).status, 'repeated')
assert.equal(states.find((state) => state.id === entries[1].id).status, 'pending', '听写错误不能制造或加重词义错误')
assert.equal(states.some((state) => state.id === entries[2].id), false, '只有听写错误不能制造待认义')

createVocabularyDictationRecord(userDb, 'teacher-a', recoveryTask.id, {
  mode: 'partial',
  status: 'completed',
  dictationDate: '2026-08-13',
  results: [
    { entryId: entries[0].id, result: 'correct' },
    { entryId: entries[1].id, result: 'untested' },
    { entryId: entries[2].id, result: 'untested' },
  ],
})
states = getStudentVocabularyMeaningStates(userDb, 'teacher-a', student.id, 'wanwei-round-one-v1')
assert.equal(states.find((state) => state.id === entries[0].id).status, 'repeated', '听写正确不得恢复认词掌握度')

for (const recallDate of ['2026-08-12', '2026-08-13']) {
  createVocabularyMeaningRecallRecord(dbs, 'teacher-a', {
    studentId: student.id,
    programId: 'wanwei-round-one-v1',
    sourceSetIds: [setA.id],
    entryIds: [entries[0].id],
    orderMode: 'source',
    recallDate,
    status: 'completed',
    results: [{ entryId: entries[0].id, result: 'correct' }],
  })
}
states = getStudentVocabularyMeaningStates(userDb, 'teacher-a', student.id, 'wanwei-round-one-v1')
assert.equal(states.find((state) => state.id === entries[0].id).status, 'improved', '只有跨两日认词正确才能恢复认词掌握度')

voidVocabularyMeaningRecallRecord(userDb, 'teacher-a', repeatedRecord.id)
assert.equal(getVocabularyMeaningRecallRecord(userDb, 'teacher-a', repeatedRecord.id).status, 'void')
restoreVocabularyMeaningRecallRecord(userDb, 'teacher-a', repeatedRecord.id)
assert.equal(getVocabularyMeaningRecallRecord(userDb, 'teacher-a', repeatedRecord.id).status, 'completed')

const linkedTask = createVocabularyDictationTask(dbs, 'teacher-a', {
  studentId: student.id,
  programId: 'wanwei-round-one-v1',
  meaningRecallRecordId: repeatedRecord.id,
  entryIds: [entries[1].id],
  title: '词义抽查复习任务',
  accent: 'british',
})
assert.equal(linkedTask.meaningRecallSource.recordId, repeatedRecord.id)
const frozenSense = linkedTask.entries[0].teachingSense
updateVocabularyMeaningRecallRecord(userDb, 'teacher-a', repeatedRecord.id, {
  results: [{ entryId: entries[1].id, result: 'correct' }],
})
assert.equal(getVocabularyDictationTask(userDb, 'teacher-a', linkedTask.id).entries[0].teachingSense, frozenSense)
voidVocabularyMeaningRecallRecord(userDb, 'teacher-a', repeatedRecord.id)
assert.equal(getVocabularyDictationTask(userDb, 'teacher-a', linkedTask.id).meaningRecallSource.recordId, repeatedRecord.id)
const unfinishedRecall = createVocabularyMeaningRecallRecord(dbs, 'teacher-a', {
  studentId: student.id,
  programId: 'wanwei-round-one-v1',
  sourceSetIds: [setA.id],
  entryIds: [entries[3].id],
  orderMode: 'source',
  recallDate: '2026-08-14',
})
assert.throws(() => createVocabularyDictationTask(dbs, 'teacher-a', {
  studentId: student.id,
  programId: 'wanwei-round-one-v1',
  meaningRecallRecordId: unfinishedRecall.id,
  title: '草稿不允许生成',
  accent: 'american',
}), /只能从已完成/)

updateStudentVocabularyWordFlag(userDb, 'teacher-a', student.id, 'wanwei-round-one-v1', entries[1].id, {
  pinned: true,
  paused: false,
})
updateStudentVocabularyWordFlag(userDb, 'teacher-a', student.id, 'wanwei-round-one-v1', entries[0].id, {
  pinned: false,
  paused: true,
})
const suggestion = getSuggestedVocabularyMeaningRecall(userDb, 'teacher-a', student.id, 'wanwei-round-one-v1', 5)
assert.equal(suggestion[0].id, entries[1].id, '重点关注应提升推荐顺序')
assert.equal(suggestion.some((entry) => entry.id === entries[0].id), false, '暂停词不得进入推荐')
assert.equal(suggestion.length, 5)
// 分份听写中途失败，再来一次沿用原来的词序接着做，不重复也不漏。
{
  const batchRef = { current: null }
  const saved = []
  let failOn = 2
  let shuffles = 0
  const run = (key) => runDictationBatch({
    batchRef,
    key,
    makeInputs: () => { shuffles += 1; return [1, 2, 3].map((part) => `${key}-${shuffles}-${part}`) },
    create: async (input) => { if (saved.length + 1 === failOn) { failOn = 0; throw new Error('断网') } saved.push(input); return input },
    onCreated: () => {},
  })
  await assert.rejects(run('a'), /断网/)
  assert.deepEqual(batchRef.current.created, ['a-1-1'])
  assert.deepEqual(await run('a'), ['a-1-1', 'a-1-2', 'a-1-3'])
  assert.deepEqual(saved, ['a-1-1', 'a-1-2', 'a-1-3'])
  assert.equal(batchRef.current, null)
  assert.deepEqual(await run('b'), ['b-2-1', 'b-2-2', 'b-2-3'], '换一批从头做')
  await Promise.all([run('c'), run('c')])
  assert.equal(saved.filter((input) => input.startsWith('c-')).length, 3, '双击只生成一批')
}
// 推荐按「现在还记得的可能」排（BUB-793）。
{
  const checks = (...items) => items.map(([date, result]) => ({ date, result }))
  assert.equal(recallProbability([], '2026-12-30'), null)
  const onceRight = recallProbability(checks(['2026-12-01', 'correct']), '2026-12-15')
  const twiceRight = recallProbability(checks(['2026-11-24', 'correct'], ['2026-12-01', 'correct']), '2026-12-15')
  const justWrong = recallProbability(checks(['2026-11-24', 'correct'], ['2026-12-01', 'wrong']), '2026-12-15')
  assert.ok(justWrong < onceRight && onceRight < twiceRight, '刚忘的最该复习，连对两天的最不急')
  assert.equal(
    recallProbability(checks(['2026-12-01', 'wrong'], ['2026-12-01', 'correct']), '2026-12-08'),
    recallProbability(checks(['2026-12-01', 'wrong']), '2026-12-08'),
    '同一天看过答案后再答对，不算记住了',
  )
  assert.equal(
    recallProbability(checks(['2026-12-01', 'correct'], ['2026-12-01', 'wrong']), '2026-12-08'),
    recallProbability(checks(['2026-12-01', 'wrong']), '2026-12-08'),
    '同一天先对后错，也算没记住',
  )
  const wordStudent = createVocabularyStudent(userDb, 'teacher-a', { displayName: '排序' })
  const wordSet = createVocabularySetFromEntries(dbs, 'teacher-a', {
    studentId: wordStudent.id, programId: 'wanwei-round-one-v1', title: '排序组', entryIds: entries.slice(0, 5).map((entry) => entry.id),
  })
  // 0 连对三天、1 只对过一次、2 上次没认出、3 没查过、4 今天刚认得。
  for (const [date, results] of [
    ['2026-12-01', { 0: 'correct' }], ['2026-12-08', { 0: 'correct', 1: 'correct', 2: 'correct' }],
    ['2026-12-22', { 0: 'correct', 2: 'wrong' }], ['2026-12-30', { 4: 'correct' }],
  ]) {
    const ids = Object.keys(results).map((index) => entries[index].id)
    createVocabularyMeaningRecallRecord(dbs, 'teacher-a', {
      studentId: wordStudent.id, programId: 'wanwei-round-one-v1', sourceSetIds: [wordSet.id], entryIds: ids, recallDate: date,
      status: 'completed', results: Object.entries(results).map(([index, result]) => ({ entryId: entries[index].id, result })),
    })
  }
  const ranked = getSuggestedVocabularyMeaningRecall(userDb, 'teacher-a', wordStudent.id, 'wanwei-round-one-v1', 10, '2026-12-30')
  const order = ranked.map((entry) => entries.findIndex((item) => item.id === entry.id))
  assert.deepEqual(order.slice(0, 3), [2, 1, 3], '先上次没认出、快忘了的，再没查过的')
  assert.deepEqual(order.slice(3).sort(), [0, 4], '应该还记得的排最后')
  assert.equal(ranked[0].reason, '12 月 22 日没认出')
  assert.equal(ranked[1].reason, '12 月 8 日认得，快忘了')
  assert.equal(ranked[2].reason, '还没查过')
  // 听写拼错的词，认词认得也要再来；只对过一次、撑不到下次课的，隔天就开始排进来。
  const withMarks = getSuggestedVocabularyMeaningRecall(userDb, 'teacher-a', wordStudent.id, 'wanwei-round-one-v1', 10, '2026-12-30', [
    { entryId: entries[0].id, date: '2026-12-29', result: 'wrong', mistake: '听写拼错' },
    { entryId: entries[3].id, date: '2026-12-29', result: 'correct' },
  ])
  const reasonOf = (index) => withMarks.find((entry) => entry.id === entries[index].id).reason
  assert.equal(reasonOf(0), '12 月 29 日听写拼错')
  assert.equal(reasonOf(3), '12 月 29 日认得，到下次课可能会忘')
  assert.equal(reasonOf(4), '12 月 30 日认得，应该还记得')
  assert.deepEqual(withMarks.slice(0, 4).map((entry) => entries.findIndex((item) => item.id === entry.id)).sort(), [0, 1, 2, 3])
}
assert.equal(listVocabularyMeaningRecallRecords(userDb, 'teacher-a', student.id).length, 7)

// 上限放到 3000（Owner 2026-12-30）：几百个词的一轮要能建、只发改过的词就能存、推荐也不再截在 60。
const largeEntries = Array.from({ length: 700 }, (_, index) => ({
  ...makeEntry(index), id: `large-entry-${index + 1}`, groupId: 'large-group-1',
}))
replaceVocabularyProgram(bankDb, {
  id: 'large-round-v1', version: 'large-round-v1', title: '大词库', subtitle: '大轮次测试',
  sourceTitle: '测试词表', sourceEdition: 'v1', totalPlannedEntries: 700,
  groups: [{ id: 'large-group-1', stage: 'core', week: 1, group: 1, sourceLabel: 'Day 1', startOrder: 1, endOrder: 700 }],
  entries: largeEntries,
})
const largeStudent = createVocabularyStudent(userDb, 'teacher-a', { displayName: '大轮次' })
const largeSet = createVocabularySetFromEntries(dbs, 'teacher-a', {
  studentId: largeStudent.id, programId: 'large-round-v1', title: '七百词', entryIds: largeEntries.map((entry) => entry.id),
})
const largeRecord = createVocabularyMeaningRecallRecord(dbs, 'teacher-a', {
  studentId: largeStudent.id, programId: 'large-round-v1', sourceSetIds: [largeSet.id], orderMode: 'source', recallDate: '2026-12-30',
})
assert.equal(largeRecord.entryCount, 700)
for (const [index, result] of [[0, 'wrong'], [699, 'correct']]) {
  const saved = updateVocabularyMeaningRecallRecord(userDb, 'teacher-a', largeRecord.id, {
    status: 'draft', summaryOnly: true, results: [{ entryId: largeEntries[index].id, result }],
  })
  assert.deepEqual(Object.keys(saved).sort(), ['id', 'status', 'updatedAt'], '途中存进度不得带回整份快照')
}
const largeReloaded = getVocabularyMeaningRecallRecord(userDb, 'teacher-a', largeRecord.id)
assert.equal(largeReloaded.entries[0].result, 'wrong', '后一次只发别的词时，先前存的作答不得丢')
assert.equal(largeReloaded.entries[699].result, 'correct')
assert.equal(largeReloaded.entries.filter((entry) => entry.result === 'untested').length, 698)
assert.equal(getSuggestedVocabularyMeaningRecall(userDb, 'teacher-a', largeStudent.id, 'large-round-v1', 3000).length, 700)
assert.throws(() => getSuggestedVocabularyMeaningRecall(userDb, 'teacher-a', largeStudent.id, 'large-round-v1', 3001), /1–3000/)

// 听写纸拍照记错词：同一张重下不变号，批改过再下是新的一张；错的带进下一组，写对的不再出。
{
  // 用一个没有看词说意记录的学生，只看听写纸。
  const student = createVocabularyStudent(userDb, 'teacher-a', { displayName: '只听写' })
  const makeSet = (source) => createVocabularySetFromEntries(dbs, 'teacher-a', {
    studentId: student.id, programId: source.programId, title: source.title, entryIds: source.entries.map((entry) => entry.id),
  })
  const sheetSetA = makeSet(getVocabularySet(userDb, 'teacher-a', setA.id))
  const sheetSetB = makeSet(getVocabularySet(userDb, 'teacher-a', setB.id))
  const entriesA = getVocabularySet(userDb, 'teacher-a', sheetSetA.id).entries
  const ids = entriesA.map((entry) => entry.id)
  const states = () => getStudentMarkStates(userDb, 'teacher-a', student.id, setA.programId)
  const sheetInput = { title: '周一', entries: entriesA }
  const save = () => saveMarkSheet(userDb, 'teacher-a', sheetSetA, sheetInput)
  const record = (sheetId, wrongIds) => saveMarkSheetPage(userDb, 'teacher-a', sheetId, {
    page: 1,
    results: ids.map((entryId) => ({ entryId, spellingWrong: wrongIds.includes(entryId), meaningWrong: false, wrongSpelling: 'oldd', crop: null })),
  })
  const sheetId = save()
  assert.equal(save(), sheetId)
  assert.throws(() => getMarkSheet(userDb, 'teacher-b', sheetId), { status: 404 })
  assert.throws(() => saveMarkSheetPage(userDb, 'teacher-a', sheetId, { page: 1, results: [] }), { code: 'invalid_vocabulary_mark_page' })
  assert.throws(() => saveMarkSheetPage(userDb, 'teacher-a', sheetId, { page: 2, results: [] }), { code: 'invalid_vocabulary_mark_page' })
  const saved = record(sheetId, [ids[0], ids[1]])
  assert.deepEqual(saved.entries.map((entry) => entry.result.wrongSpelling), ['oldd', 'oldd', '', '', '', ''])
  record(sheetId, [ids[0], ids[1]])
  assert.deepEqual(states().wrong.map((state) => [state.entryId, state.wrongTimes]), [[ids[0], 1], [ids[1], 1]], '同一页重拍不能多算一次')
  assert.deepEqual(readCarriedEntries(userDb, 'teacher-a', sheetSetB, [ids[0]]).map((entry) => entry.id), [ids[0]])
  assert.deepEqual(readCarriedEntries(userDb, 'teacher-a', sheetSetB, ['别人的词']), [])
  // 带进第二组以后又错：这个词不在第二组里，再排一次仍要找得回来。
  const carriedSheet = saveMarkSheet(userDb, 'teacher-a', sheetSetB, { title: '周一', entries: [entriesA[0]] })
  saveMarkSheetPage(userDb, 'teacher-a', carriedSheet, { page: 1, results: [{ entryId: ids[0], meaningWrong: true }] })
  assert.equal(states().wrong[0].wrongTimes, 2)
  assert.deepEqual(readCarriedEntries(userDb, 'teacher-a', sheetSetB, [ids[0]]).map((entry) => entry.id), [ids[0]])
  const history = listMarkHistory(userDb, 'teacher-a', student.id, setA.programId)
  assert.equal(history.filter((item) => item.entryId === ids[0]).at(-1).mistake, '听写意思错')
  assert.equal(history.find((item) => item.entryId === ids[1]).mistake, '听写拼错')
  assert.equal(history.find((item) => item.entryId === ids[2]).result, 'correct')
  const nextId = save()
  assert.notEqual(nextId, sheetId, '批改过的纸再下载不能盖掉上次的记录')
  record(nextId, [ids[1]])
  assert.deepEqual(states().wrong.map((state) => [state.entryId, state.wrongTimes]), [[ids[1], 2]])
  assert.ok(states().passedEntryIds.includes(ids[0]))
  assert.deepEqual(getStudentMarkStates(userDb, 'teacher-a', otherStudent.id, setA.programId), { wrong: [], passedEntryIds: [] })
}

// 看词说意和听写管同样的事：错的占新词名额，对的不再出；只有拼写要等听写写对。
{
  const pupil = createVocabularyStudent(userDb, 'teacher-a', { displayName: '看词说意' })
  const set = createVocabularySetFromEntries(dbs, 'teacher-a', {
    studentId: pupil.id, programId: 'wanwei-round-one-v1', title: '一组', entryIds: entries.slice(0, 5).map((entry) => entry.id),
  })
  const nextSet = createVocabularySetFromEntries(dbs, 'teacher-a', {
    studentId: pupil.id, programId: 'wanwei-round-one-v1', title: '下一组', entryIds: [entries[5].id],
  })
  const id = (index) => entries[index].id
  const recall = (recallDate, results) => createVocabularyMeaningRecallRecord(dbs, 'teacher-a', {
    studentId: pupil.id, programId: set.programId, sourceSetIds: [set.id], entryIds: Object.keys(results).map(id), recallDate,
    status: 'completed', results: Object.entries(results).map(([index, result]) => ({ entryId: id(index), result })),
  })
  const states = () => {
    const { wrong, passedEntryIds } = getStudentMarkStates(userDb, 'teacher-a', pupil.id, set.programId)
    return { wrong: wrong.map((state) => state.entryId).sort(), passed: passedEntryIds.sort(), full: wrong }
  }
  recall('2026-12-01', { 4: 'wrong' })
  recall('2026-12-08', { 0: 'wrong', 1: 'correct' })
  assert.deepEqual(states().wrong, [id(0)], '只算最近那天的错词，更早的归推荐复习')
  assert.deepEqual(states().passed, [id(1)])
  assert.equal(states().full[0].meaningWrong, true)
  assert.deepEqual(readCarriedEntries(userDb, 'teacher-a', nextSet, [id(0)]).map((entry) => entry.id), [id(0)], '看词说意错的词也能排进下一组')
  const sheetId = saveMarkSheet(userDb, 'teacher-a', set, { title: '周一', entries: [entries[2], entries[3]] })
  saveMarkSheetPage(userDb, 'teacher-a', sheetId, { page: 1, results: [{ entryId: id(2), spellingWrong: true }, { entryId: id(3), meaningWrong: true }] })
  recall('2026-12-15', { 2: 'correct', 3: 'correct', 0: 'correct' })
  assert.deepEqual(states().wrong, [id(2)], '拼错的认得意思不算过，意思错的认对就过')
  // 一周的纸上课时才一起拍：先拍后面那天、再拍前面那天，仍以后面那天为准；看词说意之后再拍也盖不掉它。
  const [early, late] = ['周四', '周六'].map((title) => saveMarkSheet(userDb, 'teacher-a', set, { title, entries: [entries[4]] }))
  const mark = (sheet, meaningWrong) => saveMarkSheetPage(userDb, 'teacher-a', sheet, { page: 1, results: [{ entryId: id(4), meaningWrong }] })
  mark(late, false)
  mark(early, true)
  assert.ok(states().passed.includes(id(4)), '先拍周六再拍周四，不能把周六写对的盖成错')
  assert.equal(listMarkHistory(userDb, 'teacher-a', pupil.id, set.programId).filter((item) => item.entryId === id(4)).map((item) => item.result).join(), 'correct')
  recall('2026-12-16', { 4: 'wrong' })
  mark(late, false)
  assert.ok(states().wrong.includes(id(4)), '看词说意之后再拍听写纸，意思仍以看词说意为准')
}

const panelSource = readFileSync(new URL('../app/src/features/vocabulary-dictation-workbench/VocabularyMeaningRecallPanel.tsx', import.meta.url), 'utf8')
assert.match(panelSource, /savePendingRef\.current/u, '词义保存队列必须暴露同步的待保存标记')
assert.match(panelSource, /addEventListener\('beforeunload', warnBeforeUnload\)/u, '浏览器刷新或关页时必须阻止丢失待保存的词义结果')
const resultActionsSource = panelSource.slice(
  panelSource.indexOf('<div className="meaning-recall-result-actions">'),
  panelSource.indexOf('<div className="meaning-recall-result-list">'),
)
assert.match(resultActionsSource, /生成错词听写/u, '认词结果只保留本轮错词听写入口')
// 切换组那一轮（2026-11-15）：「听写发音」从一排 aria-pressed 的键换成 shared-ui/OptionField 的 SegmentedField（单选组），
// 选项写在文件头的 ACCENT_OPTIONS 里。
assert.match(
  resultActionsSource,
  /<SegmentedField[\s\S]{0,200}label="听写发音"[\s\S]{0,300}options=\{ACCENT_OPTIONS\}[\s\S]{0,120}onChange=\{onAccentChange\}/u,
  '认词结果生成错词听写前必须能选择美音或英音',
)
assert.match(
  panelSource,
  /const ACCENT_OPTIONS[\s\S]{0,200}value: 'american', label: '美音'[\s\S]{0,120}value: 'british', label: '英音'/u,
  '认词结果的听写发音必须只有美音、英音两项',
)
assert.match(
  resultActionsSource,
  // 字段构件第二轮（2026-11-15）：文件名换成 shared-ui/TextField，看得见的标签从 <span>文件名</span> 变成 label="文件名"。
  /<TextField[\s\S]{0,200}label="文件名"[\s\S]{0,500}aria-label="错词听写文件名"[\s\S]{0,500}value=\{dictationTitle\}/u,
  '认词结果生成错词听写前必须能编辑导出文件名',
)
assert.match(resultActionsSource, /disabled=\{!forgotten\.length \|\| !dictationTitle\.trim\(\) \|\| busy\}/u, '文件名为空时不得生成错词听写')
assert.doesNotMatch(resultActionsSource, /立即巩固|当前待认义|整组生成/u, '抽查结果不得再展示其他任务范围')
assert.match(panelSource, /share: true/u, '本轮错词复听写必须原子创建任务和公开二维码')
assert.doesNotMatch(panelSource, /shareVocabularyDictationTask/u, '本轮错词复听写不得拆成任务创建与分享两次请求')
assert.match(panelSource, /setDictationTitle\(`\$\{activeRecord\.recallDate\} 错词听写`\)/u, '本轮错词听写文件名必须默认使用认词日期')
assert.match(panelSource, /title: `\$\{Array\.from\(normalizedTitle\)/u, '本轮错词听写任务标题必须使用老师编辑后的文件名')
assert.doesNotMatch(panelSource, /slice\(0, 60\)\.map|entries\.slice\(0, 60\)/u, '一轮认词和错词听写都不得悄悄丢掉第 60 个以后的词')
// 说明文字分层（docs/cuts/ui-hint-layers/spec.md）：用法说明不常驻，收进标题旁的 ⓘ 和第一次用到时的提示。
assert.match(panelSource, /<h2>看词说义<\/h2>[\s\S]{0,300}<InfoButton[\s\S]{0,400}<FirstUseTip id="meaning-recall"/u, '认词首页的用法说明必须收进 ⓘ 和第一次提示')
assert.doesNotMatch(panelSource, /<h2>看词说义<\/h2><p>/u, '认词首页标题下不得再常驻说明句')

bankDb.close()
userDb.close()
rmSync(root, { recursive: true, force: true })
console.log('PASS: frozen meaning recall records, cross-day recovery, suggestions, task linkage, and student isolation')

// 分到一周（BUB-793）：周三 = 周一二打乱，周六 = 周四五打乱，周日 = 全部；同一组每次排出来一样。
{
  const week = defaultDayKinds(7)
  assert.deepEqual(week.map((kind) => kind === 'review' ? 1 : 0), [0, 0, 1, 0, 0, 1, 1])
  const words = Array.from({ length: 70 }, (_, index) => `w${index}`)
  const [first, second, ...rest] = planVocabularyDays(words, 10, week, 'set-1')
  assert.equal(rest.length, 0)
  assert.deepEqual(first.map((day) => day.entries.length), [10, 10, 20, 10, 10, 20, 40])
  assert.deepEqual(second.map((day) => day.entries.length), [10, 10, 20, 10, 0, 10, 30])
  const [mon, tue, wed, thu, fri, sat, sun] = first.map((day) => day.entries)
  const sorted = (values) => [...values].sort()
  assert.deepEqual([...mon, ...tue, ...thu, ...fri], words.slice(0, 40))
  assert.deepEqual(sorted(wed), sorted([...mon, ...tue]))
  assert.deepEqual(sorted(sat), sorted([...thu, ...fri]))
  assert.deepEqual(sorted(sun), sorted(words.slice(0, 40)))
  assert.notDeepEqual(wed, [...mon, ...tue])
  assert.ok(wed.slice(0, 10).some((word) => tue.includes(word)), '周三要把两天混在一起')
  assert.deepEqual(planVocabularyDays(words, 10, week, 'set-1'), [first, second])
  assert.equal(planNewWords({ perDay: 10, kinds: week, startWeekday: 0 }, 6).fresh, 34)
  assert.equal(planNewWords({ perDay: 10, kinds: week, startWeekday: 0 }, 79).fresh, 20, '错词最多占一半')
  // 今天该查哪些：2026-12-27 周日收 34 个（计划 40，留 6 个给错词），从周一背起。
  {
    const inSet = words.slice(0, 34)
    const old = Array.from({ length: 30 }, (_, index) => `old${index}`)
    const word = (id, lastRecallDate = null) => ({ id, due: old.includes(id), lastRecallDate, lastCheckedDate: lastRecallDate })
    const pick = (today, extra = {}, checked = {}) => pickTodayCheck({
      words: [...old, ...inSet].map((id) => word(id, checked[id])), sets: [{ createdAt: '2026-12-27T12:00:00Z', entries: inSet.map((id) => ({ id })) }],
      wrongIds: old.slice(20, 26), choice: { perDay: 10, kinds: week, startWeekday: 0 }, today, ...extra,
    })
    const counts = (result) => [result.learned.length, result.wrong.length, result.fading.length]
    assert.deepEqual(counts(pick('2027-01-03')), [34, 6, 10], '一周来一次：整组、上次错的、几个快忘的')
    assert.deepEqual(counts(pick('2026-12-28')), [0, 6, 10], '周一上课，新词还没背')
    assert.deepEqual(counts(pick('2026-12-29')), [4, 6, 10], '周一背的 10 个里 6 个是错词')
    assert.equal(pick('2026-12-29').dayName, '周一')
    const checked = Object.fromEntries(inSet.slice(0, 4).map((id) => [id, '2026-12-29']))
    assert.deepEqual(pick('2026-12-30', {}, checked).learned.map(({ id }) => id), inSet.slice(4, 14), '连着上课只查新背的，昨天查过的不重来')
    assert.deepEqual(counts(pick('2026-12-28', { wholeSet: true }))[0], 34)
    assert.deepEqual(counts(pick('2026-12-27')), [0, 6, 10], '刚收的当天不查')
    assert.deepEqual(counts(pick('2027-01-10')), [34, 6, 10], '缺一次课，再来时照样整组查')
    // 12-20 上课收了 a，12-27 缺课但新词 b 照发，再来时两组都要查；上次课之前的旧组不翻出来。
    const group = (name, date) => ({ createdAt: `${date}T12:00:00Z`, entries: Array.from({ length: 40 }, (_, index) => ({ id: `${name}${index}` })) })
    const groups = [group('b', '2026-12-27'), group('a', '2026-12-20'), group('z', '2026-12-13')]
    const afterMiss = pickTodayCheck({ words: groups.flatMap(({ entries }) => entries.map(({ id }) => word(id, id === 'z0' ? '2026-12-20' : null))),
      sets: groups, wrongIds: [], choice: { perDay: 10, kinds: week, startWeekday: 0 }, today: '2027-01-03' })
    assert.deepEqual([afterMiss.missed.length, afterMiss.learned.length], [40, 40])
    // 补查了 5 个就结束，剩下的还在。
    const half = pickTodayCheck({ words: groups.flatMap(({ entries }) => entries.map(({ id }) => word(id, id === 'z0' ? '2026-12-20' : /^a[0-4]$/.test(id) ? '2027-01-03' : null))),
      sets: groups, wrongIds: [], choice: { perDay: 10, kinds: week, startWeekday: 0 }, today: '2027-01-03' })
    assert.deepEqual([half.missed.length, half.learned.length], [35, 40])
    const manyWrong = pick('2027-01-03', { wrongIds: old })
    assert.deepEqual(counts(manyWrong), [34, 20, 0], '多出来的错词留到下次，不当成快忘的混进来')
    const daily = pickTodayCheck({ words: inSet.slice(0, 10).map((id) => word(id)), sets: [{ createdAt: '2026-12-29T12:00:00Z', entries: inSet.slice(0, 10).map((id) => ({ id })) }],
      wrongIds: [], choice: { perDay: 10, kinds: ['new'], startWeekday: 0 }, today: '2026-12-30' })
    assert.equal(daily.learned.length, 10, '天天上、天天收新词：只背一天，第二天就查')
    const once = pick('2026-12-28', { choice: { perDay: 10, kinds: week, startWeekday: 0, mode: 'once', onceCount: 34 } })
    assert.deepEqual(counts(once), [34, 6, 10], '整份背一周：哪天来都整份查，不按天扣')
  }
  assert.equal(classGapDays([]), 7)
  assert.equal(classGapDays(['2026-12-08', '2026-12-15', '2026-12-22', '2026-12-22']), 7)
  assert.equal(classGapDays(['2026-12-20', '2026-12-27', '2026-12-28', '2026-12-29']), 1)
  const [tiny] = planVocabularyDays(['only'], 10, week, 'set-2')
  assert.deepEqual(tiny.map((day) => day.entries.length), [1, 0, 1, 0, 0, 0, 1])

  assert.deepEqual(planVocabularyDays(words, 30, week, 's')[0].map((day) => day.entries.length), [30, 30, 60, 10, 0, 10, 70], '每天填几个就排几个，不摊平')
  // 老师自己挑复习日：每个复习日收上次复习以后新背的，紧接着再复习就是全部。
  const [custom, ...more] = planVocabularyDays(words, 25, ['new', 'review', 'new', 'new', 'review', 'review'], 'set-3')
  assert.equal(more.length, 0)
  assert.deepEqual(custom.map((day) => day.entries.length), [25, 25, 25, 20, 45, 70])
  assert.deepEqual(custom.map((day) => day.total), [false, false, false, false, false, true])
  assert.deepEqual(sorted(custom[4].entries), sorted([...custom[2].entries, ...custom[3].entries]))
  assert.equal(planVocabularyDays(words, 25, ['new', 'review', 'new', 'review'], 's')[0][3].entries.length, 50, '最后一天复习收全部')
  for (let count = 1; count <= 30; count += 1) assert.equal(planVocabularyDays(words, 100, defaultDayKinds(count), 's')[0].flatMap((day) => day.kind === 'new' ? day.entries : []).length, 70)

  // 背几份、复习一份（BUB-797）。
  {
    const give = (name, date, count = 30, title = `课 · ${count}词`) => ({ title, createdAt: `${date}T20:00:00.000Z`, entries: Array.from({ length: count }, (_, index) => ({ id: `${name}${index}` })) })
    const one = give('a', '2026-12-06'), two = give('b', '2026-12-13')
    const status = (sets, every, today) => { const { done, reached, due } = reviewCycle(sets, every, today); return [done, reached, due] }
    assert.deepEqual(status([two, one], 3, '2026-12-20'), [2, false, false])
    assert.deepEqual(status([two, one], 2, '2026-12-13'), [2, true, false], '第二份今天刚发，下次来才复习')
    assert.deepEqual(status([two, one], 2, '2026-12-20'), [2, true, true])
    assert.deepEqual(status([two, one], 2, '2027-01-20'), [2, true, true], '缺课顺延，不按日历')
    assert.deepEqual(status([two, one, give('a2', '2026-12-06', 5)], 3, '2026-12-20'), [2, false, false], '同一天收的两组算一份')
    const many = Array.from({ length: 20 }, (_, index) => give(`m${index}-`, ['2026-12-05', '2026-12-19', '2026-12-26'][index % 3], 5))
    const since = (sets, today) => { const { done, due } = reviewCycle(sets, 4, today, '2027-01-02'); return [done, due] }
    assert.equal(reviewCycle(many, 4, '2027-01-02').due, true, '词组多到数不全：先提醒')
    assert.deepEqual(since(many, '2027-01-02'), [0, false], '说了先不复习，以前背的不算')
    const later = ['2027-01-02', '2027-01-09', '2027-01-16', '2027-01-23'].map((date, index) => give(`n${index}-`, date))
    assert.deepEqual([since([...later.slice(0, 3), ...many].slice(0, 20), '2027-01-23'), since([...later, ...many].slice(0, 20), '2027-01-30')], [[3, false], [4, true]], '再背满 4 份才复习')
    for (let every = 1; every <= 10; every += 1) {
      const sets = Array.from({ length: 10 }, (_, index) => give(`s${index}-`, `2026-11-${String(index + 10)}`))
      assert.deepEqual([reviewCycle(sets, every, '2026-12-20').due, reviewCycle(sets, every, '2026-12-20').sets.length], [true, every], '第一次设：只取最近几份')
    }
    const state = (id, extra = {}) => ({ id, lastCheckedDate: '2026-12-20', lastForgottenDate: null, recallProbability: 0.8, lastRecallDate: '2026-12-20', ...extra })
    const pool = [...one.entries, ...two.entries].map(({ id }) => state(id,
      id === 'a1' ? { lastForgottenDate: '2026-12-13', recallProbability: 0.9 } : id === 'a2' ? { lastForgottenDate: '2026-11-01' } : id === 'b1' ? { lastCheckedDate: null, recallProbability: null, lastRecallDate: null } : id === 'b2' ? { recallProbability: 0.3 } : {}))
    const choice = { perDay: 10, kinds: week, startWeekday: 0, mode: 'once', onceCount: 10 }
    const picked = pickReviewWords({ words: [...pool, state('old'), state('oldwrong')], sets: [one, two], wrongIds: ['b5', 'oldwrong'], choice })
    assert.deepEqual(picked.ordered.slice(0, 4).map(({ id }) => id), ['b5', 'a1', 'b1', 'b2'], '还错着的、这一轮错过的、没查过的、最快忘的')
    assert.deepEqual([picked.ordered.length, picked.missed, picked.unchecked, picked.suggested], [60, 2, 1, 2], '默认只放这一轮的错词（Owner 2026-12-31）；以前的旧词不进来')
    const switched = { words: [...pool, state('old'), state('oldwrong', { lastCheckedDate: '2026-12-13', lastForgottenDate: '2026-12-13' }), state('ancient', { lastCheckedDate: '2026-11-01', lastForgottenDate: '2026-11-01' })], sets: [one, two], wrongIds: [], choice }
    assert.ok(pickReviewWords({ ...switched, first: true }).ordered.some(({ id }) => id === 'oldwrong'), '刚换成这种背法：这几份期间查错的旧词留到第一次复习')
    assert.ok(!pickReviewWords({ ...switched, first: true }).ordered.some(({ id }) => id === 'old' || id === 'ancient'), '早就没查的、没错的不进来')
    assert.ok(!pickReviewWords(switched).ordered.some(({ id }) => id === 'oldwrong'), '复习过以后只看这一轮')
    const redo = [state('a9', { lastCheckedDate: '2026-12-20', lastForgottenDate: localDay(one.createdAt) })]
    assert.equal(pickReviewWords({ words: redo, sets: [one], wrongIds: [], choice }).missed, 0, '发词那天先查错的是上一轮的，不算这一轮')
    const clean = one.entries.map(({ id }) => state(id))
    assert.deepEqual([pickReviewWords({ words: clean, sets: [one], wrongIds: [], choice }).suggested], [10], '一个没错，给平时一份的量')
    const notYet = pool.map((item) => item.id.startsWith('b') ? { ...item, lastCheckedDate: '2026-12-13', lastForgottenDate: null } : item)
    assert.equal(pickReviewWords({ words: notYet, sets: [one, two], wrongIds: [], choice }).unchecked, 30, '第二组发下去以后还没查：先查，再挑错词')
    assert.equal(pickReviewWords({ words: pool, sets: [one, two], wrongIds: pool.slice(0, 25).map(({ id }) => id), choice }).suggested, 25, '错过的比平时一份多，也全放')
    const review = give('a', '2026-12-20', 10, reviewSetTitle(10))
    assert.ok(isReviewSet(review))
    assert.deepEqual(status([review, two, one], 2, '2026-12-27'), [0, false, false], '复习完重新数')
    assert.deepEqual(status([give('c', '2026-12-27'), review, two, one], 2, '2027-01-03'), [1, false, false])
    // 顽固生词：复习份之后那次还错的；隔天连对两次就出去；每份带的有上限，刚放过的隔一份。
    const hard = (id, extra = {}) => ({ id, sourceSetIds: ['r1'], lastCheckedDate: '2026-12-27', lastForgottenDate: '2026-12-27', meaningStatus: 'repeated', ...extra })
    const reviews = [{ id: 'r1', createdAt: review.createdAt }], cycleChoice = { ...choice, reviewEvery: 2 }
    const stubborn = (words, sets, wrong = [], today = '2027-01-10') => { const { all, ready, carriedToday } = pickStubbornWords({ words, reviews, sets, wrongIds: wrong, today }); return [all.map(({ id }) => id), ready.slice(0, stubbornLimit(cycleChoice, carriedToday)).map(({ id }) => id)] }
    const words5 = [hard('a0'), hard('a1', { lastForgottenDate: '2026-12-13' }), hard('a2', { meaningStatus: 'improved' }), hard('a3', { lastCheckedDate: '2026-12-26' }), hard('a4'), hard('b9', { sourceSetIds: ['s2'] })]
    assert.deepEqual(stubborn(words5, [review, two, one]), [['a0', 'a3', 'a4'], ['a3', 'a0']], '一份 10 个，最多另带 2 个')
    assert.deepEqual(stubborn(words5, [{ ...give('c', '2026-12-27', 5), entries: [{ id: 'a3' }, { id: 'a0' }] }, review])[1], ['a4'], '上一份刚放过的隔一份')
    // 同一天收第二组：扣掉第一组已经带的，也不回头带上一份刚放过的。
    const before = { ...give('c', '2026-12-27', 5), entries: [{ id: 'a3' }] }, first = { ...give('d', '2027-01-03', 5), entries: [{ id: 'a0' }] }
    assert.deepEqual(stubborn(words5, [first, before, review], [], '2027-01-03')[1], ['a4'])
    // 每个新背日 12 个新词，另外最多带 2 个顽固生词（Owner 2026-12-31）。
    const fresh = Array.from({ length: 48 }, (_, index) => `n${index}`), hardIds = ['h0', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6']
    const [carry, ...extraRounds] = planVocabularyDays(fresh, 12, week, 's', hardIds)
    assert.equal(extraRounds.length, 0)
    assert.deepEqual(carry.map((day) => [day.entries.length, day.entries.filter((id) => id.startsWith('h')).length]), [[14, 2], [14, 2], [28, 4], [14, 2], [13, 1], [27, 3], [55, 7]])
    const dayPlan = { perDay: 12, kinds: week, startWeekday: 0, reviewEvery: 2 }
    assert.deepEqual([stubbornLimit(dayPlan), stubbornLimit(cycleChoice)], [8, 2])
    const given = { title: '课 · 55词', createdAt: '2026-12-27T20:00:00.000Z', entries: [...hardIds, ...fresh].map((id) => ({ id })) }
    const past = { title: reviewSetTitle(7), createdAt: '2026-12-20T20:00:00.000Z', entries: hardIds.map((id) => ({ id })) }
    assert.deepEqual([...stubbornInSet(given, [past])], hardIds)
    assert.equal(stubbornInSet(past, [past]).size, 0)
    const midweek = pickTodayCheck({ words: given.entries.map(({ id }) => ({ id, due: false, lastRecallDate: null, lastCheckedDate: null })), sets: [given, past], wrongIds: [], choice: dayPlan, today: '2026-12-30', stubbornIds: stubbornInSet(given, [past]) })
    assert.deepEqual([midweek.learned.length, midweek.learned.filter(({ id }) => id.startsWith('h')).length], [28, 4], '周三来：查周一二背的 24 个新词和 4 个顽固生词')
    assert.deepEqual(stubborn([hard('a1', { lastForgottenDate: null, meaningStatus: 'remembered' })], [review], ['a1'])[0], ['a1'], '听写还错着的也算')
    const daysChoice = { perDay: 10, kinds: week, startWeekday: 0, reviewEvery: 2 }
    const check = { words: review.entries.map(({ id }) => ({ id, due: false, lastRecallDate: null, lastCheckedDate: null })), sets: [review], wrongIds: [], choice: daysChoice, today: '2026-12-22' }
    assert.equal(pickTodayCheck(check).learned.length, 10, '定了几份一复习，不替错词留名额')
    const old = [{ id: 'x', due: true, lastRecallDate: '2026-12-01', lastCheckedDate: '2026-12-01' }, { id: 'y', due: true, lastRecallDate: '2026-12-01', lastCheckedDate: '2026-12-01' }]
    const onlyLast = pickTodayCheck({ ...check, words: [...check.words, ...old], wrongIds: ['x'], today: '2026-12-27' })
    assert.deepEqual([onlyLast.learned.length, onlyLast.wrong.length, onlyLast.fading.length], [10, 0, 0], '只查上一份（Owner 2026-12-31）')
  }

  const set = { id: 'set-1', title: '生词', share: { status: 'active', shareId: 's' }, entries: words.map((id) => ({ id })) }
  const days = first.map((day) => ({ title: `第 ${day.index + 1} 天`, entryIds: day.entries, review: day.kind === 'review' }))
  const input = { accent: 'american', days, weekTitle: '第 1 周' }
  const payloads = buildVocabularyWeekPrintPayloads(set, { ...input, kinds: ['picture-practice', 'handwriting', 'dictation', 'cards'] })
  assert.deepEqual(payloads.map((item) => [item.kinds[0], item.vocabularySet.entries.length, item.sections.length, Boolean(item.vocabularySet.share)]),
    [['cards', 120, 7, true], ['dictation', 120, 7, false], ['handwriting', 40, 4, false], ['picture-practice', 40, 1, false]])
  assert.deepEqual(payloads[0].sections.map((section) => section.startIndex), [0, 10, 20, 40, 50, 60, 80])
  assert.equal(payloads[0].vocabularySet.entryCount, 40)
  assert.throws(() => buildVocabularyWeekPrintPayloads(set, { ...input, kinds: [] }), { code: 'invalid_vocabulary_bundle_kinds' })
  assert.throws(() => buildVocabularyWeekPrintPayloads(set, { ...input, kinds: ['word-search'] }), { code: 'invalid_vocabulary_bundle_kinds' })
  assert.throws(() => buildVocabularyWeekPrintPayloads(set, { ...input, kinds: ['cards'], days: [{ title: '周一', entryIds: ['别人的词'] }] }), { code: 'invalid_vocabulary_week_plan' })
}
