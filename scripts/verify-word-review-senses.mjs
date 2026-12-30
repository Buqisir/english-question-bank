// 单词复习：一个词义一张卡（BUB-654）。几处原句轮着用；删例句、释义晚到、词条合并、改挂词、原句合并，进度和作答记录都不丢。
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createVocabularyNotebookStore, ensureVocabularyNotebookShape } from '../server/vocabulary-notebook/store.mjs'
import { createScheduler, createWordReviewRuntime } from '../server/word-review/runtime.mjs'
import { createWordBooks } from '../server/word-review/wordBook.mjs'

const dbPath = path.join(mkdtempSync(path.join(tmpdir(), 'word-review-senses-')), 'user.sqlite')
const open = ({ readOnly = false } = {}) => new DatabaseSync(dbPath, { readOnly })
const db = open()
ensureVocabularyNotebookShape(db)
const notebook = createVocabularyNotebookStore(db)

const START = new Date('2026-12-10T02:00:00Z')
let now = START
// 背面显示的释义：判过的用自己那一义，没判的先用词条第一义（和生词本 glossFor 一样）。
let dictionaryReady = true
const glossOf = (word, place) => {
  if (!dictionaryReady && place.gloss_zh) return { pos: null, text: place.gloss_zh, senseId: null, pending: false }
  if (!dictionaryReady) return { pos: null, text: null, senseId: null, pending: true, unread: true }
  const senseId = place.sense_id ?? (word.entry_id ? `${word.entry_id}#s1` : null)
  return { pos: 'v.', text: `义 ${senseId}`, senseId, pending: !place.sense_id }
}
// 只看生词本自己的规则，不带词书；两边共用一张卡的规则在 verify-word-review-session.mjs。
const review = createWordReviewRuntime({ openUserDatabase: open, wordBooks: createWordBooks({}), glossOf, glossesReady: () => dictionaryReady, now: () => now, scheduler: createScheduler({ enable_fuzz: false }) })

let seq = 0
function add(user, headword, sentence, { entry = `w:${headword}`, wordKey = entry, sense = entry && `${entry}#s1`, block = `b${seq}`, gloss = null } = {}) {
  seq += 1
  const start = sentence.indexOf(headword)
  return notebook.addOccurrence(user, {
    clientMutationId: `add-${seq}`, digest: `d${seq}`, paperId: 'p1', sourceRevision: 'r1', paperTitle: '卷', groupId: 'g1', groupLabel: '阅读 A', groupOrder: 1,
    anchor: anchorAt(block, start, headword), sentenceText: sentence, sentenceDigest: `digest ${sentence}`, surface: headword,
    senseId: sense, senseSource: sense && 'index', glossZh: gloss, word: { wordKey, entryId: entry, kind: 'word', headword, pronunciations: [] },
  }).contextId
}
const anchorAt = (block, start, word) => ({ source: 'paper', groupId: 'g1', blockKind: 'paragraph', blockId: block, paragraphId: block, sentence: 1, sentenceStart: 0, start, end: start + word.length, blockHash: 'h' })
const queue = user => review.queue(user, {}).cards
const answer = (user, cardId, rating, id = `answer-${seq += 1}`) => review.answer(user, { answers: [{ clientMutationId: id, cardId, rating, reviewedAt: now.toISOString() }] }).results[0]
const rows = user => { review.summary(user, {}); return db.prepare('SELECT * FROM word_review_cards WHERE user_id = ? ORDER BY reps DESC').all(user) }
const logs = user => db.prepare('SELECT count(*) AS n FROM word_review_log WHERE user_id = ?').get(user).n
const progress = row => [row.reps, row.stability, row.due]
/** 连着记得几次。返回卡现在的样子。 */
function learn(user, times = 3) {
  now = START
  const { id } = queue(user)[0]
  for (let i = 0; i < times; i += 1) now = new Date(answer(user, id, 'good').due)
  return rows(user).find(row => row.id === id)
}
function check(name, body) {
  now = START
  dictionaryReady = true
  try { body(); console.log(`PASS ${name}`) } catch (error) { process.exitCode = 1; console.log(`FAIL ${name}\n     ${String(error.message).split('\n').join('\n     ')}`) }
}

check('同一个词义两处原句只有一张卡，答完当天不再出另一处', () => {
  add('one', 'gather', 'We gather here.')
  add('one', 'gather', 'They gather food.')
  assert.equal(rows('one').length, 1)
  assert.equal(review.summary('one', {}).today, 1, '首页的数也是一张')
  answer('one', queue('one')[0].id, 'good')
  assert.equal(queue('one').length, 0)
})

check('每答一次换一句原句，进度接着走', () => {
  add('rotate', 'gather', 'We gather here.')
  add('rotate', 'gather', 'They gather food.')
  const seen = []
  for (let i = 0; i < 4; i += 1) {
    const [card] = queue('rotate')
    seen.push(card.sentence)
    assert.equal(card.sentence.slice(card.target.start, card.target.end), 'gather')
    now = new Date(answer('rotate', card.id, 'good').due)
  }
  assert.notEqual(seen[0], seen[1])
  assert.deepEqual(seen.slice(2), seen.slice(0, 2))
  assert.equal(rows('rotate')[0].reps, 4)
})

check('删掉一处原句换另一处，进度和记录不动；两处都删，卡才删', () => {
  const first = add('delete', 'observe', 'We observe the birds.')
  const second = add('delete', 'observe', 'They observe the rule.')
  const before = learn('delete', 2)
  notebook.deleteOccurrence('delete', first)
  const [after, ...others] = rows('delete')
  assert.equal(others.length, 0)
  assert.deepEqual([after.id, ...progress(after)], [before.id, ...progress(before)])
  assert.equal(after.sentence_text, 'They observe the rule.')
  assert.equal(logs('delete'), 2)
  notebook.deleteOccurrence('delete', second)
  assert.equal(rows('delete').length, 0)
})

check('同一个词的两个意思各有一张卡', () => {
  add('senses', 'plain', 'A plain cup.')
  add('senses', 'plain', 'The plain is wide.', { sense: 'w:plain#s2' })
  assert.equal(queue('senses').length, 2)
})

check('释义晚到：进度跟到判好的那个意思', () => {
  const place = add('late', 'address', 'Please address this problem.', { sense: null })
  const before = learn('late')
  notebook.updateSense('late', place, 'w:address#s2', 'index')
  const [after, ...others] = rows('late')
  assert.equal(others.length, 0)
  assert.deepEqual([after.id, after.sense_id, ...progress(after)], [before.id, 'w:address#s2', ...progress(before)])
  assert.equal(logs('late'), 3)
})

check('收了一处新的、删了旧的，中间没打开过复习页：进度照样跟过去（旧的判过或没判过都一样）', () => {
  for (const [user, before, after] of [['swap-a', 'w:gather#s1', null], ['swap-b', null, 'w:gather#s1']]) {
    const old = add(user, 'gather', 'We gather here.', { sense: before })
    const card = learn(user)
    add(user, 'gather', 'They gather food.', { sense: after })
    notebook.deleteOccurrence(user, old)
    dictionaryReady = false
    assert.equal(queue(user).length, 0)
    assert.equal(review.summary(user, {}).today, 0, '词典没加载好时不出、不算数')
    assert.equal(logs(user), 3, '词典没加载好时不删')
    dictionaryReady = true
    assert.deepEqual(rows(user).map(row => [row.id, ...progress(row)]), [[card.id, ...progress(card)]])
    assert.equal(logs(user), 3)
  }
  const old = add('swap-c', 'gather', 'We gather here.')
  learn('swap-c')
  add('swap-c', 'gather', 'They gather food.', { sense: 'w:gather#s2' })
  notebook.deleteOccurrence('swap-c', old)
  assert.deepEqual(rows('swap-c').map(row => row.reps), [0], '另一个意思不沾这个意思的进度')
})

check('词典没加载好时先显示早先存的释义：不多出卡，也不删进度', () => {
  add('stored', 'admire', 'They admire the view.')
  const before = learn('stored')
  add('stored', 'admire', 'I admire her.', { sense: null, gloss: '钦佩' })
  rows('stored')
  dictionaryReady = false
  assert.equal(rows('stored').length, 1)
  dictionaryReady = true
  const old = add('stored2', 'admire', 'They admire the view.')
  const card = learn('stored2')
  add('stored2', 'admire', 'I admire her.', { sense: null, gloss: '钦佩' })
  notebook.deleteOccurrence('stored2', old)
  dictionaryReady = false
  rows('stored2')
  assert.equal(logs('stored2'), 3)
  dictionaryReady = true
  assert.deepEqual([rows('stored').map(progress), rows('stored2').map(progress)], [[progress(before)], [progress(card)]])
})

check('词典没加载好时，两个意思的进度不混：旧卡第一次升级、刚删了一个意思', () => {
  const twoSenses = user => {
    add(user, 'plain', 'A plain cup.', { sense: null })
    const second = add(user, 'plain', 'The plain is wide.', { sense: 'w:plain#s2' })
    const id = sentence => rows(user).find(row => row.sentence_text === sentence).id
    const [cup, wide] = [id('A plain cup.'), id('The plain is wide.')]
    return { cup, wide, second }
  }
  const upgrade = twoSenses('upgrade')
  for (let i = 0; i < 4; i += 1) answer('upgrade', upgrade.cup, 'good')
  answer('upgrade', upgrade.wide, 'good')
  db.exec("UPDATE word_review_cards SET anchor_json = json_remove(anchor_json, '$.sense', '$.shown', '$.placeId', '$.placeIds') WHERE user_id = 'upgrade'")
  const removed = twoSenses('removed')
  answer('removed', removed.cup, 'good')
  for (let i = 0; i < 4; i += 1) answer('removed', removed.wide, 'good')
  notebook.deleteOccurrence('removed', removed.second)
  dictionaryReady = false
  rows('upgrade')
  rows('removed')
  dictionaryReady = true
  assert.deepEqual(rows('upgrade').map(row => [row.id, row.reps]), [[upgrade.cup, 4], [upgrade.wide, 1]])
  assert.deepEqual(rows('removed').map(row => [row.id, row.reps]), [[removed.cup, 1]])
})

check('旧的一处挂在词条上、新收的挂在原形上，删了旧的：进度跟过去', () => {
  const old = add('lemma', 'lead', 'They lead the way.')
  const card = learn('lemma')
  add('lemma', 'lead', 'We lead now.', { entry: null, wordKey: 'lemma:lead' })
  notebook.deleteOccurrence('lemma', old)
  assert.deepEqual(rows('lemma').map(progress), [progress(card)])
})

check('没判义的和判过的并存：背面一样的只出一张，进度并过去', () => {
  add('mixed', 'admire', 'I admire her.', { sense: null })
  const before = learn('mixed')
  add('mixed', 'admire', 'They admire the view.')
  const [after, ...others] = rows('mixed')
  assert.equal(others.length, 0)
  assert.deepEqual(progress(after), progress(before))
  assert.equal(logs('mixed'), 3)
  add('mixed2', 'admire', 'I admire her.', { sense: null })
  add('mixed2', 'admire', 'They admire the view.', { sense: 'w:admire#s2' })
  assert.equal(queue('mixed2').length, 2, '背面不一样的各出一张')
})

check('词典还没加载好时卡不变、不多出，加载好了照旧', () => {
  add('restart', 'admire', 'I admire her.', { sense: null })
  add('restart', 'admire', 'They admire the view.')
  const before = learn('restart')
  dictionaryReady = false
  add('restart', 'admire', 'We admire him.', { sense: null })
  assert.equal(queue('restart').length, 0)
  assert.deepEqual(rows('restart').map(row => [row.id, ...progress(row)]), [[before.id, ...progress(before)]])
  dictionaryReady = true
  assert.deepEqual(rows('restart').map(row => [row.id, ...progress(row)]), [[before.id, ...progress(before)]])
})

check('词条合并（used to do 并进 used to）：两边的卡合成一张，留学得更远的进度和全部记录', () => {
  add('merge', 'used to', 'We used to swim.', { entry: 'w:used-to-do' })
  const before = learn('merge')
  add('merge', 'used to', 'I used to run.', { entry: 'w:used-to' })
  const [after, ...others] = rows('merge')
  assert.equal(others.length, 0)
  assert.deepEqual(progress(after), progress(before))
  const word = notebook.findWordByKey('merge', 'w:used-to-do')
  notebook.relinkWord('merge', word.id, { wordKey: 'w:used-to', entryId: 'w:used-to', kind: 'phrase', headword: 'used to' })
  assert.deepEqual(rows('merge').map(progress), [progress(before)])
  assert.equal(logs('merge'), 3)
})

check('没有词条的词后来有了词条（改挂、单处挪到别的词）：进度跟着走', () => {
  add('relink', 'vlog', 'I made a vlog.', { entry: null, wordKey: 'lemma:vlog' })
  const before = learn('relink')
  notebook.relinkWord('relink', notebook.findWordByKey('relink', 'lemma:vlog').id, { wordKey: 'w:vlog', entryId: 'w:vlog', kind: 'word', headword: 'vlog' })
  assert.deepEqual(rows('relink').map(row => [row.id, row.entry_id, ...progress(row)]), [[before.id, 'w:vlog', ...progress(before)]])
  const place = add('move', 'vlog', 'I made a vlog.', { entry: null, wordKey: 'lemma:vlog' })
  const moved = learn('move')
  notebook.moveOccurrence('move', place, { wordKey: 'w:vlog', entryId: 'w:vlog', kind: 'word', headword: 'vlog' })
  notebook.updateSense('move', place, 'w:vlog#s2', 'index')
  assert.deepEqual(rows('move').map(row => [row.id, row.sense_id, ...progress(row)]), [[moved.id, 'w:vlog#s2', ...progress(moved)]])
})

check('义项搬去变形的词条（lead#s4 → leading）：写成原形的那张卡留在原形，进度不动，不和变形的卡并', () => {
  const own = 'w:lead#s-new-5cfe284daadb4454'
  add('base', 'lead', 'She has the lead role.', { sense: 'w:lead#s4' })
  const before = learn('base')
  // 上线前存的卡：编号还是旧的。
  db.prepare("UPDATE word_review_cards SET source_id = replace(source_id, ?, 'w:lead#s4'), anchor_json = replace(anchor_json, ?, 'w:lead#s4') WHERE user_id = 'base'").run(own, own)
  assert.match(db.prepare("SELECT anchor_json FROM word_review_cards WHERE user_id = 'base'").get().anchor_json, /w:lead#s4/u)
  add('base', 'leading', 'A leading expert spoke.', { sense: 'w:leading#s1' })
  const after = rows('base')
  assert.equal(after.length, 2)
  assert.deepEqual([after[0].id, ...progress(after[0])], [before.id, ...progress(before)])
  assert.deepEqual(after.map(row => JSON.parse(row.anchor_json).sense), [`sense:${own}`, 'sense:w:leading#s1'])
})

check('旧原句被并进另一处（两处还挂在不同的词上）：进度跟过去', () => {
  const old = add('fold', 'steady', 'A steady hand.', { entry: null, wordKey: 'lemma:steady', block: 'old' })
  const before = learn('fold')
  add('fold', 'steady', 'A steady hand.', { block: 'new' })
  rows('fold')
  const result = notebook.updateAnchor('fold', old, { anchor: anchorAt('new', 2, 'steady'), sentenceText: 'A steady hand.', sentenceDigest: 'digest A steady hand.', surface: 'steady' })
  assert.ok(result.folded)
  assert.deepEqual(rows('fold').map(progress), [progress(before)])
  assert.equal(logs('fold'), 3)
})

check('以前一处原句一张的旧卡合成一张，离线时按旧卡答的照样记上', () => {
  const first = add('old', 'loose', 'A loose tooth.')
  const second = add('old', 'loose', 'The loose dog ran.')
  const before = learn('old')
  // 照 2026-12-24 以前的样子摆两张：来源键是原句编号，anchor 里没有 placeId。
  db.prepare("UPDATE word_review_cards SET source_id = ?, anchor_json = json_remove(anchor_json, '$.placeId', '$.placeIds', '$.sense') WHERE user_id = 'old'").run(first)
  const columns = db.prepare('PRAGMA table_info(word_review_cards)').all().map(column => column.name)
  const fresh = { id: "'second-card'", source_id: `'${second}'`, reps: 0, state: 0, stability: 0, difficulty: 0, last_review: 'NULL', sentence_text: "'The loose dog ran.'" }
  db.exec(`INSERT INTO word_review_cards (${columns}) SELECT ${columns.map(column => fresh[column] ?? column)} FROM word_review_cards WHERE user_id = 'old'`)
  assert.equal(answer('old', 'second-card', 'good').status, 'saved')
  assert.deepEqual(rows('old').map(row => [row.id, ...progress(row)]), [[before.id, ...progress(before)]])
  assert.equal(logs('old'), 4)
  const late = answer('old', 'second-card', 'good')
  assert.deepEqual([late.status, late.cardId], ['saved', before.id])
  assert.equal(rows('old')[0].reps, 4)
  // 原句的位置算不出来时，编号也要记下。
  db.exec("UPDATE word_review_cards SET anchor_json = json_remove(anchor_json, '$.placeId', '$.placeIds', '$.sense') WHERE user_id = 'old'")
  db.exec("UPDATE vocabulary_notebook_occurrences SET start_cp = NULL, end_cp = NULL, anchor_status = 'legacy', legacy_selection_start = NULL WHERE user_id = 'old'")
  assert.equal(JSON.parse(rows('old')[0].anchor_json).placeIds.length, 2)
  assert.equal(answer('old', 'second-card', 'good').status, 'saved')
})

check('两处原句互换意思：两张卡各跟各的，不撞编号', () => {
  const one = add('exchange', 'plain', 'A plain cup.')
  const two = add('exchange', 'plain', 'The plain is wide.', { sense: 'w:plain#s2' })
  const card = learn('exchange')
  const set = db.prepare('UPDATE vocabulary_notebook_occurrences SET sense_id = ? WHERE id = ?')
  set.run('w:plain#s2', one)
  set.run('w:plain#s1', two)
  const after = rows('exchange')
  assert.equal(after.length, 2)
  assert.deepEqual(progress(after[0]), progress(card))
  assert.equal(logs('exchange'), 3)
})

check('退回旧版不丢：每张卡的 source_id 都是一处还在的原句（旧版只删对不上原句的卡）', () => {
  const live = new Set(db.prepare('SELECT id FROM vocabulary_notebook_occurrences WHERE deleted_at IS NULL').all().map(row => row.id))
  const cards = db.prepare("SELECT DISTINCT user_id FROM word_review_cards WHERE source_kind = 'notebook'").all().flatMap(({ user_id: user }) => rows(user))
  assert.ok(cards.length > 15)
  assert.deepEqual(cards.filter(card => !live.has(card.source_id)), [])
})

check('掌握状态按原句找词：两个词的原句归同一张卡时都算上', () => {
  add('mastery', 'used to', 'We used to swim.', { entry: 'w:used-to-do' })
  add('mastery', 'used to', 'I used to run.', { entry: 'w:used-to' })
  learn('mastery', 5)
  const mastery = review.masteryByEntryIds('mastery', ['w:used-to-do', 'w:used-to', 'w:nothing'])
  assert.deepEqual([...mastery.values()], ['known', 'known', 'new'])
})

check('「忘了」当场再答不多占每天的复习上限；第二次出的间隔另给', () => {
  for (let i = 0; i < 12; i += 1) add('cap', `word${i}`, `See word${i} here.`)
  review.savePrefs('cap', { glossLangs: ['zh-Hans'], dailyNew: 12, dailyReviewMax: 10, autoFromNotebook: true })
  for (const card of queue('cap')) answer('cap', card.id, 'good')
  now = new Date('2026-12-12T02:00:00Z')
  const due = queue('cap')
  assert.equal(due.length, 10)
  for (let i = 0; i < 5; i += 1) {
    answer('cap', due[i].id, 'again')
    answer('cap', due[i].id, 'good')
  }
  assert.equal(queue('cap').length, 5, '复习了 5 个词，上限 10 还剩 5')
  assert.equal(review.summary('cap', {}).reviewedToday, 5)
  const [card] = due
  assert.deepEqual(Object.keys(card.nextAfterAgain), ['again', 'good'])
  assert.ok(!('placeIds' in card.source.anchor))
})

db.close()
if (!process.exitCode) console.log('\nword review sense checks passed')
