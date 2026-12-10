// 单词复习（学生复习）服务端检查：生词本同步成卡、每日新卡额度、两键作答、防重、升填空卡、删词跟着删卡、设置校验。
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { ensureVocabularyNotebookShape } from '../server/vocabulary-notebook/store.mjs'
import { createScheduler, createWordReviewRuntime, startOfLocalDay } from '../server/word-review/runtime.mjs'

let failed = 0
function check(name, ok, detail = '') {
  if (ok) console.log(`PASS ${name}`)
  else {
    failed += 1
    console.log(`FAIL ${name}${detail ? ` ${detail}` : ''}`)
  }
}
function throwsCode(fn, code) {
  try { fn() } catch (error) { return error.code === code }
  return false
}

const dbPath = path.join(mkdtempSync(path.join(tmpdir(), 'word-review-')), 'user.sqlite')
const openUserDatabase = ({ readOnly = false } = {}) => new DatabaseSync(dbPath, { readOnly })
const seed = openUserDatabase()
ensureVocabularyNotebookShape(seed)

function addContext(userId, n, headword, sentence, word) {
  addContextIn(seed, userId, n, headword, sentence, word, `${headword} 的义`)
}
function addContextIn(seed, userId, n, headword, sentence, word, gloss) {
  const t = '2026-12-01T00:00:00.000Z'
  const entryId = `e-${userId}-${n}`
  seed.prepare(`INSERT INTO vocabulary_notebook_entries (id, user_id, paper_id, source_revision, group_id, lexical_key, headword, lexical_strategy,
    dictionary_version, pronunciation_json, paper_title, group_label, group_order, created_at, updated_at, last_added_at)
    VALUES (?, ?, 'paper-a', 'r1', ?, ?, ?, 'otter', 'v1', ?, '2024 新课标 II 卷', '阅读 D', 1, ?, ?, ?)`)
    .run(entryId, userId, `g${n}`, `lemma:${headword}`, headword, JSON.stringify([{ items: [{ ipa: '/x/' }] }]), t, t, t)
  const start = sentence.indexOf(word)
  seed.prepare(`INSERT INTO vocabulary_notebook_contexts (id, user_id, entry_id, paper_id, source_revision, group_id, stream_id, start_offset, end_offset,
    selected_text, sentence_start, sentence_end, sentence_text, sentence_digest, selection_start, selection_end, source_kind, role, publication_digest,
    source_projection_version, segmentation_version, group_order, stream_order, gloss_zh, translation_zh, target_ranges_json, gloss_status,
    translation_status, alignment_status, alignment_method, policy_version, error_code, retryable, record_version, created_at, updated_at)
    VALUES (?, ?, ?, 'paper-a', 'r1', 'g1', 's1', ?, ?, ?, 0, ?, ?, 'd', ?, ?, 'sentence', 'passage-body', null, 'p1', 'seg1', 1, 1, ?, null, '[]',
      'ready', 'empty', 'unavailable', null, 'v1', null, 0, 1, ?, ?)`)
    .run(`c-${userId}-${n}`, userId, entryId, n * 1000 + start, n * 1000 + start + word.length, word, sentence.length, sentence, start, start + word.length,
      gloss, t, t)
}
for (let i = 0; i < 20; i += 1) addContext('u1', i, `word${i}`, `This is sentence ${i} with word${i} inside.`, `word${i}`)
addContext('u2', 0, 'other', 'Another user owns this other word.', 'other')
addContext('u3', 0, 'same', 'The same word in paper one.', 'same')
addContext('u3', 1, 'same', 'The same word again in paper two.', 'same')
seed.close()

let now = new Date('2026-12-10T02:00:00.000Z') // 北京时间 10:00
const runtime = createWordReviewRuntime({
  openUserDatabase,
  now: () => now,
  scheduler: createScheduler({ enable_fuzz: false }),
  dictationScheduler: createScheduler({ enable_fuzz: false, enable_short_term: false }),
})

check('start of local day follows the learner time zone',
  startOfLocalDay(new Date('2026-12-10T02:00:00Z'), 'Asia/Shanghai') === '2026-12-09T16:00:00.000Z'
  && startOfLocalDay(new Date('2026-12-10T02:00:00Z'), 'America/Los_Angeles') === '2026-12-09T08:00:00.000Z'
  && startOfLocalDay(new Date('2026-12-10T02:00:00Z'), 'Not/AZone') === '2026-12-09T16:00:00.000Z')

let queue = runtime.queue('u1', { timeZone: 'Asia/Shanghai' })
check('notebook contexts become cards and new cards stop at the daily limit', queue.cards.length === 15 && queue.cards.every((card) => card.isNew))
const first = queue.cards[0]
check('a card carries the original sentence, target range, label and Chinese gloss',
  first.sentence.slice(first.target.start, first.target.end) === first.headword
  && first.source.label === '2024 新课标 II 卷 · 阅读 D' && first.glosses['zh-Hans'] === `${first.headword} 的义` && first.ipa === '/x/')
check('two notebook places of one sense show only one card a day', runtime.queue('u3', {}).cards.length === 1)
check('another user never sees these cards', runtime.queue('u2', {}).cards.length === 1)

const answered = runtime.answer('u1', { answers: [
  { clientMutationId: 'm1', cardId: first.id, rating: 'good', reviewedAt: now.toISOString(), durationMs: 3200 },
  { clientMutationId: 'm1', cardId: first.id, rating: 'good', reviewedAt: now.toISOString() },
  { clientMutationId: 'm2', cardId: queue.cards[1].id, rating: 'again', reviewedAt: now.toISOString() },
  { clientMutationId: 'm3', cardId: runtime.queue('u2', {}).cards[0].id, rating: 'good' },
] })
check('answers save once; a repeated client id is a duplicate; another user\'s card is missing',
  answered.results.map((r) => r.status).join() === 'saved,duplicate,saved,missing')

now = new Date('2026-12-10T02:05:00.000Z')
queue = runtime.queue('u1', { timeZone: 'Asia/Shanghai' })
check('cards started today use up the daily new-card budget', queue.cards.filter((c) => c.isNew).length === 13)

now = new Date('2026-12-10T02:15:00.000Z')
queue = runtime.queue('u1', { timeZone: 'Asia/Shanghai' })
check('a forgotten card comes back after ten minutes', queue.cards.some((c) => c.id === answered.results[2].cardId && !c.isNew))

// 一直「记得」，稳定度过 21 天后改出填空卡。
let card = first
let kind = 'recognize'
for (let i = 0; i < 8 && kind === 'recognize'; i += 1) {
  const row = runtime.answer('u1', { answers: [{ clientMutationId: `g${i}`, cardId: card.id, rating: 'good', reviewedAt: now.toISOString() }] }).results[0]
  kind = row.kind
  now = new Date(row.due)
}
check('a well-remembered recognition card is promoted to a cloze card', kind === 'cloze')

check('future-dated offline answers are clamped to the server clock', (() => {
  const target = queue.cards.find((c) => c.isNew)
  const result = runtime.answer('u1', { answers: [{ clientMutationId: 'future', cardId: target.id, rating: 'good', reviewedAt: '2030-01-01T00:00:00Z' }] }).results[0]
  return result.status === 'saved' && new Date(result.due).getTime() - now.getTime() < 2 * 24 * 60 * 60 * 1000
})())

const db = openUserDatabase()
db.prepare("DELETE FROM vocabulary_notebook_contexts WHERE id = 'c-u1-19'").run()
db.close()
const summary = runtime.summary('u1', { timeZone: 'Asia/Shanghai' })
check('deleting a word from the notebook removes its card', summary.total === 19, JSON.stringify(summary))
check('summary splits fresh, learning and known', summary.mastery.fresh + summary.mastery.learning + summary.mastery.known === 19)

check('unsupported learners are refused', throwsCode(() => runtime.queue('u1', { learner: 'student:abc' }), 'WORD_REVIEW_LEARNER_UNSUPPORTED'))
check('bad answers are refused', throwsCode(() => runtime.answer('u1', { answers: [{ clientMutationId: 'x', cardId: 'y', rating: 'easy' }] }), 'WORD_REVIEW_REQUEST_INVALID'))
check('prefs accept at most two known gloss languages',
  runtime.savePrefs('u1', { glossLangs: ['vi', 'zh-Hans'], dailyNew: 10, autoFromNotebook: true }).dailyNew === 10
  && throwsCode(() => runtime.savePrefs('u1', { glossLangs: ['vi'], dailyNew: 10, dailyReviewMax: 5, autoFromNotebook: true }), 'WORD_REVIEW_PREFS_INVALID')
  && throwsCode(() => runtime.savePrefs('u1', { glossLangs: ['xx'], dailyNew: 10, autoFromNotebook: true }), 'WORD_REVIEW_PREFS_INVALID')
  && throwsCode(() => runtime.savePrefs('u1', { glossLangs: ['vi', 'id', 'es'], dailyNew: 10, autoFromNotebook: true }), 'WORD_REVIEW_PREFS_INVALID'))
check('turning auto-add off stops new cards from the notebook', (() => {
  runtime.savePrefs('u1', { glossLangs: ['zh-Hans'], dailyNew: 15, autoFromNotebook: false })
  addContextLater()
  return runtime.summary('u1', {}).total === 19
})())
function addContextLater() {
  const handle = openUserDatabase()
  const row = handle.prepare("SELECT * FROM vocabulary_notebook_contexts WHERE id = 'c-u1-0'").get()
  handle.prepare(`INSERT INTO vocabulary_notebook_contexts SELECT 'c-u1-new', user_id, entry_id, paper_id, source_revision, group_id, stream_id,
    start_offset + 50000, end_offset + 50000, selected_text, sentence_start, sentence_end, sentence_text, sentence_digest, selection_start, selection_end,
    source_kind, role, publication_digest, source_projection_version, segmentation_version, group_order, stream_order, gloss_zh, translation_zh,
    target_ranges_json, gloss_status, translation_status, alignment_status, alignment_method, policy_version, error_code, retryable, record_version,
    created_at, updated_at FROM vocabulary_notebook_contexts WHERE id = ?`).run(row.id)
  handle.close()
}

check('listening dictation cards share the schedule but stay off the word page', (() => {
  const result = runtime.addCards('u2', { cards: [{
    sourceKind: 'listening', sourceId: 'paper-x:seg-3:s2', cardKind: 'dictation', lexicalKey: 'sent:abc', headword: 'I will meet',
    sentenceText: 'I will meet you at the station.', targetStart: 0, targetEnd: 31,
    anchor: { paperId: 'paper-x', segmentId: 'seg-3', questionId: 'q2', startSec: 12.4, endSec: 15.1 }, sourceLabel: '2024 新课标 I 卷 · 听力第 2 段',
  }] })
  const again = runtime.addCards('u2', { cards: [{ sourceKind: 'listening', sourceId: 'paper-x:seg-3:s2', cardKind: 'dictation', lexicalKey: 'sent:abc',
    headword: 'x', sentenceText: 'x', targetStart: 0, targetEnd: 1, anchor: {}, sourceLabel: 'x' }] })
  const words = runtime.queue('u2', {}).cards
  const listening = runtime.queue('u2', { sources: 'listening' }).cards
  const before = runtime.summary('u2', { sources: 'listening' }).reviewedToday
  runtime.answer('u2', { answers: [{ clientMutationId: 'listen-1', cardId: listening[0].id, rating: 'good', reviewedAt: now.toISOString() }] })
  const after = runtime.summary('u2', { sources: 'listening', timeZone: 'Asia/Shanghai' }).reviewedToday
  const forgotDue = new Date(runtime.answer('u2', { answers: [{ clientMutationId: 'listen-2', cardId: listening[0].id, rating: 'again', reviewedAt: now.toISOString() }] }).results[0].due)
  const nextAgain = listening[0].next.again
  return before === 0 && after === 1 && nextAgain.unit === 'day' && nextAgain.value >= 1
    && forgotDue.getTime() >= new Date(startOfLocalDay(now, 'Asia/Shanghai')).getTime() + 24 * 3600 * 1000
    && result.added === 1 && again.added === 0 && words.every((c) => c.source.kind !== 'listening')
    && listening.length === 1 && listening[0].kind === 'dictation' && listening[0].source.anchor.startSec === 12.4
})())
check('other modules cannot add notebook-kind cards', throwsCode(() => runtime.addCards('u2', { cards: [{ sourceKind: 'notebook', sourceId: 'x', cardKind: 'recognize' }] }), 'WORD_REVIEW_REQUEST_INVALID'))
check('cards follow later notebook changes (late gloss, renamed headword) without touching the schedule', (() => {
  const db = openUserDatabase()
  addContextIn(db, 'u4', 0, 'late', 'A late gloss arrives after the card.', 'late', null)
  db.close()
  const before = runtime.queue('u4', {}).cards[0]
  runtime.answer('u4', { answers: [{ clientMutationId: 'u4-a', cardId: before.id, rating: 'good', reviewedAt: now.toISOString() }] })
  const fsrsBefore = openUserDatabase().prepare('SELECT reps, stability, due FROM word_review_cards WHERE id = ?').get(before.id)
  const edit = openUserDatabase()
  edit.prepare(`UPDATE vocabulary_notebook_contexts SET gloss_zh = '迟到的义' WHERE id = 'c-u4-0'`).run()
  edit.prepare(`UPDATE vocabulary_notebook_entries SET lexical_key = 'lemma:latest', headword = 'latest' WHERE id = 'e-u4-0'`).run()
  edit.close()
  runtime.summary('u4', {})
  const after = openUserDatabase().prepare('SELECT gloss_zh, headword, lexical_key, reps, stability, due FROM word_review_cards WHERE id = ?').get(before.id)
  return Object.keys(before.glosses).length === 0 && after.gloss_zh === '迟到的义' && after.headword === 'latest'
    && after.lexical_key === 'lemma:latest' && after.reps === fsrsBefore.reps && after.stability === fsrsBefore.stability && after.due === fsrsBefore.due
    && runtime.masteryByEntryIds('u4', ['lemma:latest']).get('lemma:latest') === 'learning'
})())
check('an over-long client id is refused instead of being cut into a collision', throwsCode(() => runtime.answer('u1', { answers: [
  { clientMutationId: 'x'.repeat(81), cardId: first.id, rating: 'good', reviewedAt: now.toISOString() },
] }), 'WORD_REVIEW_REQUEST_INVALID'))
check('mastery by word: answered is learning, unanswered and unknown words are new, other users never leak', (() => {
  const answeredKey = `lemma:${queue.cards[1].headword}`
  const m = runtime.masteryByEntryIds('u1', [answeredKey, 'lemma:word19', 'lemma:nothing', 'lemma:other'])
  const other = runtime.masteryByEntryIds('u2', [answeredKey])
  return m.get(answeredKey) === 'learning' && m.get('lemma:word19') === 'new' && m.get('lemma:nothing') === 'new'
    && m.get('lemma:other') === 'new' && other.get(answeredKey) === 'new' && runtime.masteryByEntryIds('u1', []).size === 0
})())
check('mastery by word: a promoted card counts as known', (() => {
  const key = `lemma:${first.headword}`
  return runtime.masteryByEntryIds('u1', [key]).get(key) === 'known'
})())

if (failed) {
  console.log(`\n${failed} check(s) failed`)
  process.exit(1)
}
console.log('\nword review checks passed')
