// 单词复习（学生复习）服务端检查：生词本同步成卡、每日新卡额度、两键作答、防重、升填空卡、删词跟着删卡、设置校验。
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { ensureVocabularyNotebookShape } from '../server/vocabulary-notebook/store.mjs'
import { createScheduler, createWordReviewRuntime, siblingKey, startOfLocalDay } from '../server/word-review/runtime.mjs'
import { createSourceNames } from '../server/paper-title/sourceNames.mjs'

let failed = 0
function check(name, ok, detail = '') {
  if (ok) console.log(`PASS ${name}`)
  else {
    failed += 1
    console.log(`FAIL ${name}${detail ? ` ${detail}` : ''}`)
  }
}

// BUB-512: a card of a merged entry's sense and a card of the kept sense are the same sense (one per session).
check('merged entry sense cards are siblings of the kept sense',
  siblingKey({ entry_id: 'w:used-to-do', sense_id: 'w:used-to-do#s1' }) === siblingKey({ entry_id: 'w:used-to', sense_id: 'w:used-to#s1' })
  && siblingKey({ entry_id: 'w:used-to', sense_id: 'w:used-to#s2' }) === siblingKey({ entry_id: 'w:be-used-to', sense_id: 'w:be-used-to#s1' })
  && siblingKey({ entry_id: 'w:used-to', sense_id: 'w:used-to#s1' }) === 'sense:w:used-to#w:used-to#s1')
check('two cards of one entry without a judged sense show the same back, so one comes per session',
  siblingKey({ entry_id: 'w:adopt', lexical_key: 'adopt', gloss_zh: '采用' }) === siblingKey({ entry_id: 'w:adopt', lexical_key: 'adopt', gloss_zh: null }))
function throwsCode(fn, code) {
  try { fn() } catch (error) { return error.code === code }
  return false
}

const dbPath = path.join(mkdtempSync(path.join(tmpdir(), 'word-review-')), 'user.sqlite')
const openUserDatabase = ({ readOnly = false } = {}) => new DatabaseSync(dbPath, { readOnly })
const seed = openUserDatabase()
ensureVocabularyNotebookShape(seed)

function addContext(userId, n, headword, sentence, word, extra = {}) {
  addContextIn(seed, userId, n, headword, sentence, word, `${headword} 的义`, extra)
}
// 生词本 v2：一个词一行（words），一处出处一行（occurrences，id 沿用旧语境 id）。
// 默认带锚点（句内 code point）；legacy: true 模拟从 v1 搬来的旧出处（只有句内 UTF-16 偏移）。
function addContextIn(seed, userId, n, headword, sentence, word, gloss, { legacy = false, entryId = null, senseId = null } = {}) {
  const t = '2026-12-01T00:00:00.000Z'
  const wordKey = entryId ?? `lemma:${headword}`
  seed.prepare(`INSERT OR IGNORE INTO vocabulary_notebook_words (id, user_id, word_key, entry_id, kind, headword, pronunciation_json,
    created_at, updated_at, last_added_at) VALUES (?, ?, ?, ?, 'word', ?, ?, ?, ?, ?)`)
    .run(`e-${userId}-${n}`, userId, wordKey, entryId, headword, JSON.stringify([{ items: [{ ipa: '/x/' }] }]), t, t, t)
  const wordId = seed.prepare('SELECT id FROM vocabulary_notebook_words WHERE user_id = ? AND word_key = ?').get(userId, wordKey).id
  const start = sentence.indexOf(word)
  const startCp = Array.from(sentence.slice(0, start)).length
  seed.prepare(`INSERT INTO vocabulary_notebook_occurrences (id, user_id, word_id, source_kind, paper_id, source_revision, paper_title,
    group_id, group_label, group_order, block_kind, block_id, paragraph_id, sentence, start_cp, end_cp, block_hash, sentence_text, sentence_digest,
    surface, sense_id, anchor_status, legacy_selection_start, gloss_zh, gloss_status, policy_version, created_at, updated_at)
    VALUES (?, ?, ?, 'paper', 'paper-gaokao-2024-ii', 'r1', '', ?, '第一节 阅读下列短文，从每题所给的 A、B、C、D 四个选项中选出最佳选项。', 1, 'paragraph', ?, ?, 1, ?, ?, 'h', ?, ?, ?, ?, ?, ?, ?, 'ready', 'v1', ?, ?)`)
    .run(`c-${userId}-${n}`, userId, wordId, `group-reading-d`, `b${n}`, `p${n}`,
      legacy ? null : startCp, legacy ? null : startCp + Array.from(word).length, sentence, `d${n}`, word, senseId,
      legacy ? 'legacy' : 'anchored', legacy ? start : null, gloss, t, t)
}
for (let i = 0; i < 20; i += 1) addContext('u1', i, `word${i}`, `This is sentence ${i} with word${i} inside.`, `word${i}`)
addContext('u2', 0, 'other', 'Another user owns this other word.', 'other')
addContext('u3', 0, 'same', 'The same word in paper one.', 'same', { legacy: true })
addContext('u3', 1, 'same', 'The same word again in paper two.', 'same')
addContext('u5', 0, 'café', 'Le café — we met at the café near school.', 'café', { entryId: 'w:cafe', senseId: 's1' })
addContext('u-own-form', 0, 'paint', 'The painting shows a quiet village.', 'painting', { entryId: 'w:paint', senseId: 'w:paint#s2' })
seed.close()

let now = new Date('2026-12-10T02:00:00.000Z') // 北京时间 10:00
// BUB-646：卡上只有卷号和题组号，出处在显示时写。
const sourceNames = createSourceNames({ titleOf: paperId => paperId === 'paper-gaokao-2024-ii' ? '2024 新课标 II 卷' : null })
const runtime = createWordReviewRuntime({
  openUserDatabase,
  sourceNames,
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
const second = queue.cards[1]
// 新卡出卡顺序不固定：记下答过的词，后面挑「没答过」的词时避开它们。
const answeredWords = new Set([first.headword, second.headword])
check('a card carries the original sentence, target range, label and Chinese gloss',
  first.sentence.slice(first.target.start, first.target.end) === first.headword
  && first.source.label === '2024 新课标 II 卷 · 阅读 D' && first.glosses['zh-Hans'] === `${first.headword} 的义` && first.ipa === '/x/')
check('two notebook places of one sense show only one card a day', runtime.queue('u3', {}).cards.length === 1)
check('another user never sees these cards', runtime.queue('u2', {}).cards.length === 1)

const answered = runtime.answer('u1', { answers: [
  { clientMutationId: 'm1', cardId: first.id, rating: 'good', reviewedAt: now.toISOString(), durationMs: 3200 },
  { clientMutationId: 'm1', cardId: first.id, rating: 'good', reviewedAt: now.toISOString() },
  { clientMutationId: 'm2', cardId: second.id, rating: 'again', reviewedAt: now.toISOString() },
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
  answeredWords.add(target.headword)
  const result = runtime.answer('u1', { answers: [{ clientMutationId: 'future', cardId: target.id, rating: 'good', reviewedAt: '2030-01-01T00:00:00Z' }] }).results[0]
  return result.status === 'saved' && new Date(result.due).getTime() - now.getTime() < 2 * 24 * 60 * 60 * 1000
})())

// BUB-596：paint 的「画作」搬到 painting：收词改挂到 painting 以后，旧卡的进度跟过去，不另出新卡。
{
  const old = runtime.queue('u-own-form', {}).cards
  runtime.answer('u-own-form', { answers: [{ clientMutationId: 'own-form', cardId: old[0].id, rating: 'good', reviewedAt: now.toISOString() }] })
  const own = openUserDatabase()
  const cards = () => own.prepare("SELECT id, headword, entry_id, reps, stability, due FROM word_review_cards WHERE user_id = 'u-own-form'").all()
  // 搬走以前的卡：编号还是 paint#s2。
  own.prepare("UPDATE word_review_cards SET anchor_json = json_set(anchor_json, '$.sense', 'sense:w:paint#s2', '$.shown', 'sense:w:paint#s2') WHERE user_id = 'u-own-form'").run()
  const [before] = cards()
  own.prepare("UPDATE vocabulary_notebook_words SET word_key = 'w:painting', entry_id = 'w:painting', headword = 'painting' WHERE user_id = 'u-own-form'").run()
  runtime.queue('u-own-form', {})
  const after = cards()
  check('a card whose sense moved to the entry of its own form keeps its progress under the new headword', old.length === 1 && after.length === 1
    && after[0].id === before.id && after[0].headword === 'painting' && after[0].entry_id === 'w:painting' && after[0].reps === 1
    && after[0].stability === before.stability && after[0].due === before.due, JSON.stringify([before, after]))
  own.close()
}

const db = openUserDatabase()
// 删一个、留一个没答过的词（后面分别看「删卡」和「没答过算新词」）。
const untouched = Array.from({ length: 20 }, (_, i) => i).filter((i) => !answeredWords.has(`word${i}`))
const removedWord = untouched[0]
const unansweredWord = `word${untouched[1]}`
db.prepare("UPDATE vocabulary_notebook_occurrences SET deleted_at = '2026-12-02T00:00:00.000Z' WHERE id = ?").run(`c-u1-${removedWord}`)
db.close()
const summary = runtime.summary('u1', { timeZone: 'Asia/Shanghai' })
check('deleting a word from the notebook removes its card', summary.total === 19, JSON.stringify(summary))
check('summary splits fresh, learning and known', summary.mastery.fresh + summary.mastery.learning + summary.mastery.known === 19)

check('unsupported learners are refused', throwsCode(() => runtime.queue('u1', { learner: 'student:abc' }), 'WORD_REVIEW_LEARNER_UNSUPPORTED'))
check('a malformed batch is refused', throwsCode(() => runtime.answer('u1', { answers: [] }), 'WORD_REVIEW_REQUEST_INVALID'))
check('one bad answer is named and the rest of the batch is saved', (() => {
  const [card] = runtime.queue('u1', { timeZone: 'Asia/Shanghai' }).cards
  const { results } = runtime.answer('u1', { answers: [
    { clientMutationId: 'bad-rating', cardId: card.id, rating: 'hard' }, { clientMutationId: 'gone', cardId: 'no-such-card', rating: 'good' }, null,
    { clientMutationId: 'beside-bad', cardId: card.id, rating: 'good', reviewedAt: now.toISOString() },
  ] })
  return results.map((row) => row.status).join() === 'invalid,missing,invalid,saved'
})())
check('two devices answering the same card both count, in the order they were answered', (() => {
  const [card] = runtime.queue('u1', { timeZone: 'Asia/Shanghai' }).cards
  const at = (minutes) => new Date(now.getTime() - minutes * 60_000).toISOString()
  const online = runtime.answer('u1', { answers: [{ clientMutationId: 'phone', cardId: card.id, rating: 'good', reviewedAt: at(5) }] }).results[0]
  // 平板 10 分钟前断网答的，现在才传到：两次都记，不倒退到更早的时间。
  const late = runtime.answer('u1', { answers: [{ clientMutationId: 'tablet', cardId: card.id, rating: 'good', reviewedAt: at(10) }] }).results[0]
  const handle = openUserDatabase()
  const row = handle.prepare('SELECT last_review FROM word_review_cards WHERE id = ?').get(card.id)
  handle.close()
  return online.status === 'saved' && late.status === 'saved' && row.last_review === at(5)
    && runtime.answer('u1', { answers: [{ clientMutationId: 'tablet', cardId: card.id, rating: 'good', reviewedAt: at(10) }] }).results[0].status === 'duplicate'
})())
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
  addContextIn(handle, 'u1', 50, 'later', 'A later word added with auto-add off.', 'later', 'later 的义')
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
  addContextIn(db, 'u4', 0, 'late', 'A late gloss arrives after the card.', 'late', '早的义')
  db.close()
  const before = runtime.queue('u4', {}).cards[0]
  runtime.answer('u4', { answers: [{ clientMutationId: 'u4-a', cardId: before.id, rating: 'good', reviewedAt: now.toISOString() }] })
  const fsrsBefore = openUserDatabase().prepare('SELECT reps, stability, due FROM word_review_cards WHERE id = ?').get(before.id)
  const edit = openUserDatabase()
  edit.prepare(`UPDATE vocabulary_notebook_occurrences SET gloss_zh = '迟到的义' WHERE id = 'c-u4-0'`).run()
  edit.prepare(`UPDATE vocabulary_notebook_words SET word_key = 'lemma:latest', headword = 'latest' WHERE id = 'e-u4-0'`).run()
  edit.close()
  runtime.summary('u4', {})
  const after = openUserDatabase().prepare('SELECT gloss_zh, headword, lexical_key, reps, stability, due FROM word_review_cards WHERE id = ?').get(before.id)
  return before.glosses['zh-Hans'] === '早的义' && after.gloss_zh === '迟到的义' && after.headword === 'latest'
    && after.lexical_key === 'lemma:latest' && after.reps === fsrsBefore.reps && after.stability === fsrsBefore.stability && after.due === fsrsBefore.due
    && runtime.masteryByEntryIds('u4', ['lemma:latest']).get('lemma:latest') === 'learning'
})())
check('an over-long client id is refused instead of being cut into a collision', runtime.answer('u1', { answers: [
  { clientMutationId: 'x'.repeat(81), cardId: first.id, rating: 'good', reviewedAt: now.toISOString() },
] }).results[0].status === 'invalid')
check('notebook v2: legacy places and anchored places both find the word in the sentence; entry and sense ids reach the card', (() => {
  const legacy = runtime.queue('u3', {}).cards[0]
  const cafe = runtime.queue('u5', {}).cards[0]
  const row = openUserDatabase().prepare('SELECT entry_id, sense_id, anchor_json FROM word_review_cards WHERE id = ?').get(cafe.id)
  const anchor = JSON.parse(row.anchor_json)
  return legacy.sentence.slice(legacy.target.start, legacy.target.end) === 'same'
    && cafe.sentence.slice(cafe.target.start, cafe.target.end) === 'café' && cafe.target.start === cafe.sentence.indexOf('café')
    && row.entry_id === 'w:cafe' && row.sense_id === 's1' && anchor.paragraphId === 'p0' && anchor.blockId === 'b0' && anchor.start === 3
    && runtime.masteryByEntryIds('u5', ['w:cafe']).get('w:cafe') === 'new'
})())
check('a split phrase (pick ... up) gets a card covering the whole span', (() => {
  const db = openUserDatabase()
  db.prepare(`INSERT INTO vocabulary_notebook_words (id, user_id, word_key, entry_id, kind, headword, pronunciation_json, created_at, updated_at, last_added_at)
    VALUES ('e-u6-0', 'u6', 'p:pick-up', 'p:pick-up', 'phrase', 'pick up', '[]', '2026-12-01', '2026-12-01', '2026-12-01')`).run()
  db.prepare(`INSERT INTO vocabulary_notebook_occurrences (id, user_id, word_id, source_kind, paper_id, paper_title, group_id, group_label, block_id, sentence,
    start_cp, end_cp, parts_json, sentence_text, sentence_digest, surface, gloss_zh, anchor_status, policy_version, created_at, updated_at)
    VALUES ('c-u6-0', 'u6', 'e-u6-0', 'paper', 'paper-gaokao-2024-ii', 'P', 'g', 'G', 'b', 1, 7, 17, '[[7,11],[15,17]]', 'Please pick it up now.', 'd', 'pick up',
      '捡起', 'anchored', 'v1', '2026-12-01', '2026-12-01')`).run()
  db.close()
  const card = runtime.queue('u6', {}).cards[0]
  return card && card.sentence.slice(card.target.start, card.target.end) === 'pick it up'
})())
check('a place whose position cannot be worked out keeps its existing card and history', (() => {
  const db = openUserDatabase()
  db.prepare(`UPDATE vocabulary_notebook_occurrences SET start_cp = NULL, end_cp = NULL, anchor_status = 'legacy', legacy_selection_start = NULL WHERE id = 'c-u6-0'`).run()
  db.close()
  const kept = runtime.summary('u6', {}).total === 1
  const row = openUserDatabase().prepare(`SELECT target_start, target_end FROM word_review_cards WHERE user_id = 'u6'`).get()
  return kept && row.target_start === 7 && row.target_end === 17
})())
check('mastery by word: answered is learning, unanswered and unknown words are new, other users never leak', (() => {
  const answeredKey = `lemma:${second.headword}`
  const m = runtime.masteryByEntryIds('u1', [answeredKey, `lemma:${unansweredWord}`, 'lemma:nothing', 'lemma:other'])
  const other = runtime.masteryByEntryIds('u2', [answeredKey])
  return m.get(answeredKey) === 'learning' && m.get(`lemma:${unansweredWord}`) === 'new' && m.get('lemma:nothing') === 'new'
    && m.get('lemma:other') === 'new' && other.get(answeredKey) === 'new' && runtime.masteryByEntryIds('u1', []).size === 0
})())
check('mastery by word: a promoted card counts as known', (() => {
  const key = `lemma:${first.headword}`
  return runtime.masteryByEntryIds('u1', [key]).get(key) === 'known'
})())

check('a card whose gloss cannot be read yet takes no place in the day and is not counted', (() => {
  const db = openUserDatabase()
  addContextIn(db, 'u7', 0, 'waiting', 'They are waiting outside.', 'waiting', null)
  addContextIn(db, 'u7', 1, 'outside', 'They are waiting outside.', 'outside', null)
  db.close()
  const glossOf = word => (word.headword === 'waiting' ? { pos: null, text: null, unread: true } : { pos: 'adv.', text: '在外面' })
  const partly = createWordReviewRuntime({ openUserDatabase, glossOf })
  partly.savePrefs('u7', { glossLangs: ['zh-Hans'], dailyNew: 1, autoFromNotebook: true })
  const cards = partly.queue('u7', {}).cards
  const summary = partly.summary('u7', {})
  return cards.length === 1 && cards[0].headword === 'outside' && summary.today === 1 && summary.total === 2
    && partly.summary('u7', { sync: false }).today === 1
})())
check('with the dictionary loaded the home page count reads no gloss at all', (() => {
  let reads = 0
  const glossOf = word => { reads += 1; return { pos: 'n.', text: word.headword } }
  const loaded = createWordReviewRuntime({ openUserDatabase, glossOf, glossesReady: () => true })
  const synced = loaded.summary('u7', {}).today
  reads = 0
  return loaded.summary('u7', { sync: false }).today === synced && synced === 1 && reads === 0
})())

if (failed) {
  console.log(`\n${failed} check(s) failed`)
  process.exit(1)
}
console.log('\nword review checks passed')
