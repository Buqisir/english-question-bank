// 背词「今天的一份」、按词义作答、撤销、设置（BUB-698）。词书用这里现造的几十个词，不写死真实的词义编号：词典重建后编号会变。
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createVocabularyNotebookStore, ensureVocabularyNotebookShape } from '../server/vocabulary-notebook/store.mjs'
import { createWordReviewRuntime } from '../server/word-review/runtime.mjs'
import { createWordBook, createWordBooks, wordBookText } from '../server/word-review/wordBook.mjs'
import { dailyCapacity, dayMode, loadCounter, localDayAfter, mixNewWords, orderChoices, portion, secondsPerReview, spreadDue, startOfLocalDay } from '../server/word-review/plan.mjs'
import { shortGloss } from '../shared/word-books/shortGloss.mjs'
import { plainPos } from '../shared/word-books/pos.mjs'

const sensesMoved = JSON.parse(readFileSync(new URL('../server/paper-dictionary/otter-data/sense-moves.json', import.meta.url), 'utf8')).moves
const dir = mkdtempSync(path.join(tmpdir(), 'word-review-session-'))
const DAY = 864e5
const TZ = 'Asia/Shanghai'
const START = new Date('2026-12-10T02:00:00Z') // 北京时间上午 10 点
let now = START

const picture = (name) => ({ src: `/${name}.svg`, width: 4, height: 3, alt: name, en: `A ${name}.`, zh: name, highlight: name, target: { start: 2, end: 2 + name.length } })
const name = (i) => `lex${String.fromCharCode(97 + Math.floor(i / 26), 97 + (i % 26))}`
const bookCard = (i, word = name(i), sense = 1) => ({
  senseKey: `sense:w:${word}#s${sense}`, entryId: `w:${word}`, senseId: `w:${word}#s${sense}`, headword: word, pos: 'n.',
  ipa: { uk: '/uk/', us: '/us/' }, audio: { uk: '/uk.mp3', us: '/us.mp3' }, gloss: `义${i}`, glossFull: `义${i}（全）`,
  distractors: [{ text: `错${i}甲`, fromHeadword: 'left' }, { text: `错${i}乙`, fromHeadword: 'right' }],
  image: picture(word), altImages: [picture(`${word}-2`), picture(`${word}-3`)],
  example: { en: `One ${word} here.`, zh: null, target: { start: 4, end: 4 + word.length }, from: { paperId: 'paper-gaokao-2024-ii', groupId: 'group-reading-d' } },
})
function booksOf(cards, file = path.join(dir, `book-${Math.random()}.jsonl`)) {
  writeFileSync(file, wordBookText(cards))
  return createWordBooks({ 'gaokao-core': createWordBook(file) })
}
const books = booksOf(Array.from({ length: 40 }, (_, i) => bookCard(i)))

let seq = 0
/** 一个学生：自己的库、生词本、复习。 */
function student({ wordBooks = books, missing = () => false } = {}) {
  const file = path.join(dir, `user-${seq += 1}.sqlite`)
  const open = ({ readOnly = false } = {}) => new DatabaseSync(file, { readOnly })
  const db = open()
  ensureVocabularyNotebookShape(db)
  const notebook = createVocabularyNotebookStore(db)
  const glossOf = (_word, place) => ({ pos: 'v.', text: missing(place.sense_id) ? null : `义 ${place.sense_id}`, senseId: place.sense_id, pending: false })
  const review = createWordReviewRuntime({ openUserDatabase: open, glossOf, glossesReady: () => true, now: () => now, wordBooks })
  review.summary('u')
  return {
    db, review, notebook,
    /** 每次取「今天的一份」都顺带核对首页的数：两边必须一样。 */
    session(options = {}) {
      const today = review.session('u', { timeZone: TZ, ...options })
      if (!options.more) {
        const { plan } = review.summary('u', { timeZone: TZ, ...options })
        assert.deepEqual(plan, { reviews: today.reviews.length, newWords: today.newWords.length, minutes: today.estimateMinutes, done: today.doneToday.reviewed + today.doneToday.learned }, '首页的数和背词页对不上')
      }
      return today
    },
    answer(item, rating, extra = {}) {
      const id = extra.clientMutationId ?? `m${seq += 1}`
      const { cardId = null, senseKey } = item
      return { id, ...review.answer('u', { answers: [{ clientMutationId: id, cardId, senseKey, rating, reviewedAt: now.toISOString(), ...extra }] }).results[0] }
    },
    undo: (id) => review.undo('u', { clientMutationId: id }),
    collect(word, sense = 1) {
      const sentence = `We ${word} it ${seq += 1}.`
      return notebook.addOccurrence('u', {
        clientMutationId: `add-${seq}`, digest: `d${seq}`, paperId: 'p1', sourceRevision: 'r1', paperTitle: '卷', groupId: 'g1', groupLabel: 'A', groupOrder: 1,
        anchor: { source: 'paper', groupId: 'g1', blockKind: 'paragraph', blockId: `b${seq}`, paragraphId: `b${seq}`, sentence: 1, sentenceStart: 0, start: 3, end: 3 + word.length, blockHash: 'h' },
        sentenceText: sentence, sentenceDigest: sentence, surface: word, senseId: `w:${word}#s${sense}`, senseSource: 'index', glossZh: null,
        word: { wordKey: `w:${word}`, entryId: `w:${word}`, kind: 'word', headword: word, pronunciations: [] },
      }).contextId
    },
    cards: () => db.prepare('SELECT * FROM word_review_cards ORDER BY created_at, id').all(),
    logs: () => db.prepare('SELECT * FROM word_review_log ORDER BY rowid').all(),
    /** 直接放一批学过的词书卡。due：离现在几天。 */
    seed(count, { due = 0, days = 10, stability = 10, state = 2, last = days, lapses = 0, from = 0 } = {}) {
      const insert = db.prepare(`INSERT INTO word_review_cards (id, user_id, learner, source_kind, source_id, lexical_key, headword, entry_id, sense_id, sentence_text,
        target_start, target_end, anchor_json, source_label, gloss_zh, due, stability, difficulty, scheduled_days, reps, lapses, state, last_review, created_at, updated_at)
        VALUES (?, 'u', 'self', 'course', ?, ?, ?, ?, ?, 'x y', 0, 1, '{}', '', '义', ?, ?, 5, ?, 3, ?, ?, ?, ?, ?)`)
      const at = (offset) => new Date(now.getTime() + offset * DAY).toISOString()
      db.exec('BEGIN')
      for (let i = from; i < from + count; i += 1) {
        const word = `seed${i}`
        insert.run(`card-${String(i).padStart(5, '0')}`, `sense:w:${word}#s1`, `w:${word}`, word, `w:${word}`, `w:${word}#s1`, at(due), typeof stability === 'function' ? stability(i) : stability, days, lapses, state, at(-last), at(-30), at(-30))
      }
      db.exec('COMMIT')
    },
    logOld(count, { daysAgo = 1, durationMs = null } = {}) {
      const insert = db.prepare(`INSERT INTO word_review_log (id, card_id, user_id, client_mutation_id, rating, state_before, reviewed_at, elapsed_days, scheduled_days, duration_ms)
        VALUES (?, (SELECT id FROM word_review_cards LIMIT 1), 'u', ?, 3, 2, ?, 1, 1, ?)`)
      for (let i = 0; i < count; i += 1) insert.run(`old-${seq += 1}`, `old-${seq}`, new Date(now.getTime() - daysAgo * DAY + i).toISOString(), durationMs)
    },
  }
}
const status = (fn) => { try { fn(); return 'ok' } catch (error) { return error.code } }

let checks = 0
function check(title, run) {
  now = START
  try { run(); checks += 1; console.log(`PASS ${title}`) } catch (error) { process.exitCode = 1; console.log(`FAIL ${title}\n     ${String(error.stack).split('\n').join('\n     ')}`) }
}

check('短释义留住「……」和要紧的括号，去掉讲用法和带英文的', () => {
  assert.equal(shortGloss('以……为基础；以……为依据'), '以……为基础；以……为依据')
  assert.equal(shortGloss('在（船、飞机、火车等）上；登上'), '在（船、飞机、火车等）上；登上')
  assert.equal(shortGloss('把...归功于；a、b'), '把……归功于；a')
  assert.equal(shortGloss('先进的；高级的（advanced）；第三'), '先进的；高级的')
  assert.equal(shortGloss('山（用于山名）'), '山')
  assert.equal(shortGloss('百分之……，跟在数字后面'), '百分之……')
  assert.equal(shortGloss('追赶；跟在……后面'), '追赶；跟在……后面')
  assert.equal(shortGloss('一块布；用于擦拭或覆盖的布'), '一块布；用于擦拭或覆盖的布')
  assert.equal(shortGloss('抛下；遗弃（人、动物或地点）'), '抛下；遗弃')
  assert.equal(shortGloss('（构成疑问或否定）'), '（构成疑问或否定）')
})

check('时间折成容量：复习 8 秒、新词 40 秒；满 50 次改用自己的中位用时，夹在 4 到 20 秒', () => {
  assert.deepEqual([8, 12, 20].map((minutes) => dailyCapacity(minutes, 8)), [60, 90, 150])
  assert.equal(secondsPerReview(Array(49).fill(5000)), 8)
  assert.equal(secondsPerReview([...Array(26).fill(5000), ...Array(25).fill(60000)]), 5)
  assert.equal(secondsPerReview(Array(50).fill(1000)), 4)
  assert.equal(secondsPerReview(Array(50).fill(90000)), 20)
})

check('先复习，剩下的时间才给新词，只给 0、5、10', () => {
  const words = (due, extra = {}) => portion({ minutes: 12, secondsEach: 8, reviewed: 0, learned: 0, due, mode: 'normal', ...extra })
  assert.deepEqual(words(0), { reviews: 0, newWords: 10 })
  assert.deepEqual(words(40), { reviews: 40, newWords: 10 })
  assert.deepEqual(words(41), { reviews: 41, newWords: 5 })
  assert.deepEqual(words(66), { reviews: 66, newWords: 0 })
  assert.deepEqual(words(120), { reviews: 90, newWords: 0 })
  assert.deepEqual(words(0, { learned: 5 }), { reviews: 0, newWords: 5 })
  assert.deepEqual(words(0, { learned: 15 }), { reviews: 0, newWords: 0 })
  assert.deepEqual(words(0, { mode: 'back' }), { reviews: 0, newWords: 0 })
  assert.deepEqual(words(50, { reviewed: 70 }), { reviews: 20, newWords: 0 })
  assert.equal(dayMode({ idleDays: 2, dueToday: 180, capacity: 90 }), 'normal')
  assert.deepEqual([0, 5, 44, 45].map((dueToday) => dayMode({ idleDays: 3, dueToday, capacity: 90 })), ['normal', 'normal', 'normal', 'back'])
  assert.equal(dayMode({ idleDays: 0, dueToday: 181, capacity: 90 }), 'back')
})

check('一组新词里生词本最多 3 个，一边不够另一边补', () => {
  const [own, book] = [[1, 2, 3, 4, 5, 6, 7, 8], ['a', 'b', 'c', 'd', 'e', 'f']]
  assert.deepEqual(mixNewWords(own, book, 10), [1, 2, 3, 'a', 'b', 4, 5, 6, 'c', 'd'])
  assert.deepEqual(mixNewWords([1], book, 5), [1, 'a', 'b', 'c', 'd'])
  assert.deepEqual(mixNewWords(own, ['a'], 5), [1, 2, 3, 4, 'a'])
  assert.deepEqual(mixNewWords(own, [], 5), [1, 2, 3, 4, 5])
  assert.deepEqual(mixNewWords([1], ['a'], 5), [1, 'a'])
})

check('到期日错开：3 天以内不动，满 3 天前后 1 天、满 3 周 5% 里挑最空的一天，同样输入同样结果', () => {
  const from = START
  const next = (days) => ({ state: 2, scheduled_days: days, reps: 3, due: new Date(from.getTime() + days * DAY) })
  const busy = (days, count) => days.flatMap((day) => Array(count).fill(from.getTime() + day * DAY)).sort((a, b) => a - b)
  const move = (days, dues, cardId = 'c') => spreadDue(next(days), { cardId, from, loadAround: loadCounter(dues), maximumDays: 365 }).scheduled_days
  assert.equal(move(2, busy([2], 50)), 2)
  assert.equal(move(10, busy([9, 10], 5)), 11)
  assert.equal(move(10, busy([10, 11], 5)), 9)
  assert.equal(move(60, busy([57, 58, 59, 60, 61, 62], 1)), 63)
  assert.ok(move(365, []) <= 365)
  const spreadOut = new Set(Array.from({ length: 30 }, (_, i) => move(10, [], `card-${i}`)))
  assert.deepEqual([...spreadOut].sort((a, b) => a - b), [9, 10, 11])
  assert.equal(move(10, [], 'card-7'), move(10, [], 'card-7'))
})

check('选项次序同一天不变，换一天会变', () => {
  const choices = ['甲', '乙', '丙'].map((text) => ({ text }))
  const on = (day) => orderChoices(choices, 'sense:x', `day-${day}`).map(({ text }) => text).join('')
  assert.equal(on(1), on(1))
  assert.ok(new Set([1, 2, 3, 4, 5, 6, 7, 8].map(on)).size > 1)
})

check('夏令时切换前后，自然日仍从 0 点算', () => {
  const zone = 'America/Los_Angeles'
  const day = startOfLocalDay(new Date('2027-03-13T20:00:00Z'), zone)
  assert.deepEqual([day, localDayAfter(day, 1, zone), localDayAfter(day, 2, zone)], ['2027-03-13T08:00:00.000Z', '2027-03-14T08:00:00.000Z', '2027-03-15T07:00:00.000Z'])
})

check('第一天：10 个新词，字段齐全；没作答不建卡', () => {
  const me = student()
  const day = me.session()
  assert.deepEqual([day.mode, day.reviews.length, day.newWords.length, day.estimateMinutes], ['normal', 0, 10, 7])
  assert.deepEqual(day.bookProgress, { learned: 0, known: 0, total: 40 })
  assert.deepEqual(day.tomorrow, { count: 20, minutes: 8 })
  const [card] = day.newWords
  assert.deepEqual([card.cardId, card.source, card.headword, card.gloss, card.glossFull, card.ask], [null, 'course', name(0), '义0', '义0（全）', 'choice'])
  assert.equal(card.choices.length, 3)
  assert.deepEqual(card.choices.filter((choice) => choice.right), [{ text: '义0', right: true, fromHeadword: null }])
  assert.equal(card.example.en.slice(card.example.target.start, card.example.target.end), card.headword)
  assert.match(card.example.from.label, /2024/u)
  assert.notEqual(card.image.src, card.altImage.src)
  assert.ok(card.nextIfGood >= '2026-12-10T16:00:00.000Z', '最早明天')
  assert.equal(me.cards().length, 0)
  assert.deepEqual(me.session(), day, '重进一模一样')
})

check('小测的图：句中是原形的先给，有原形就只在原形里换；没有原形才用变了形的', () => {
  const shown = (word, bad) => {
    const card = { ...bookCard(0, word), altImages: bad.map((form, i) => ({ ...picture(form), src: `/${i}.svg` })) }
    const me = student({ wordBooks: booksOf([card]) })
    const seen = []
    for (let i = 0; i < 4; i += 1) {
      const day = me.session()
      const [item] = [...day.reviews, ...day.newWords]
      seen.push(item.altImage.src)
      me.answer(item, 'again', { answerMode: 'quiz' })
      now = new Date(now.getTime() + DAY)
    }
    now = START
    return seen
  }
  assert.deepEqual(new Set(shown('inspire', ['inspired', 'inspire', 'Inspire'])), new Set(['/1.svg', '/2.svg']))
  assert.deepEqual(new Set(shown('apply', ['applied', 'applies'])), new Set(['/0.svg', '/1.svg']))
})

check('词性写法统一；summary 的 started：答过一次才是 true，撤销了又是 false，听力那边不带', () => {
  assert.deepEqual(['noun', 'n.', '数词构式', 'abbr.', 'phr.', '感叹词', 'prep. / adv.', 'v. / modal v.', 'interj. / 感叹词', null].map(plainPos),
    ['n.', 'n.', 'n.', '缩写', '短语', 'int.', 'prep. / adv.', 'v. / modal v.', 'int.', null])
  const me = student()
  const started = () => me.review.summary('u', { timeZone: TZ }).started
  assert.equal(started(), false)
  const { id } = me.answer(me.session().newWords[0], 'good')
  assert.equal(started(), true)
  me.review.undo('u', { clientMutationId: id })
  assert.equal(started(), false)
  assert.ok(!('started' in me.review.summary('u', { timeZone: TZ, sources: 'listening' })))
})

check('新词按词义作答才建卡；「早就认识」直接排远；同一条重发不重复，也不多建卡', () => {
  const me = student()
  const [first, second, third] = me.session().newWords
  const good = me.answer(first, 'good', { answerMode: 'quiz', durationMs: 4000 })
  assert.equal(good.status, 'saved')
  assert.equal(me.answer(first, 'good', { clientMutationId: good.id }).status, 'duplicate')
  const known = me.answer(second, 'easy', { answerMode: 'known' })
  me.answer(third, 'again', { answerMode: 'quiz' })
  assert.deepEqual(me.cards().map((card) => [card.source_kind, card.source_id, card.sense_id, card.sentence_text]),
    [first, second, third].map((card) => ['course', card.senseKey, card.senseKey.slice(6), card.example.en]).sort((a, b) => me.cards().findIndex((row) => row.source_id === a[1]) - me.cards().findIndex((row) => row.source_id === b[1])))
  assert.ok(new Date(known.due) - now >= 3 * DAY)
  assert.deepEqual(me.logs().map((log) => [log.rating, log.answer_mode]), [[3, 'quiz'], [4, 'known'], [1, 'quiz']])
  const again = me.answer(first, 'good')
  assert.equal(again.cardId, good.cardId, '没带卡号的第二条找到同一张卡')
  assert.equal(me.cards().length, 3)
  const day = me.session()
  assert.deepEqual(day.doneToday, { reviewed: 0, learned: 3 })
  assert.equal(day.bookProgress.learned, 3)
  assert.ok(!day.newWords.some((card) => [first, second, third].some(({ senseKey }) => senseKey === card.senseKey)))
  assert.equal(me.answer({ senseKey: 'sense:w:nowhere#s1' }, 'good').status, 'missing')
  assert.equal(me.answer({ senseKey: first.senseKey }, 'good', { answerMode: 'typed' }).status, 'invalid')
  assert.equal(me.answer({}, 'good').status, 'invalid')
})

check('今天最后一次答对的当天不再出，答错的到点回来，第二天都回来', () => {
  const me = student()
  const [right, wrong] = me.session().newWords
  me.answer(right, 'good')
  me.answer(wrong, 'again')
  now = new Date(START.getTime() + 2 * 3600e3)
  assert.deepEqual(me.session().reviews.map((card) => card.senseKey), [wrong.senseKey])
  me.answer(wrong, 'good')
  now = new Date(START.getTime() + 8 * 3600e3)
  assert.deepEqual(me.session().reviews, [])
  now = new Date(START.getTime() + DAY - 3 * 3600e3)
  assert.equal(me.session().reviews.length, 2, '第二天早一点打开也在')
})

check('复习按还记得的程度从高到低；到期多于一天的量时只给一天的量；7 天起改成自己想再翻', () => {
  const me = student()
  me.seed(100, { stability: (i) => 5 + ((i * 37) % 100), lapses: 4 })
  me.logOld(1)
  const day = me.session()
  assert.deepEqual([day.mode, day.reviews.length, day.newWords.length], ['normal', 90, 0])
  const stability = new Map(me.cards().map((card) => [card.id, card.stability]))
  const order = day.reviews.map((card) => stability.get(card.cardId))
  assert.deepEqual(order, [...order].sort((a, b) => b - a))
  assert.ok(day.reviews.every((card) => card.ask === 'self' && card.leech))
  assert.ok(day.tomorrow.count <= 90 && day.tomorrow.minutes <= 12)
  const short = student({ wordBooks: booksOf([bookCard(0, 'seed0')]) })
  short.seed(1, { days: 6 })
  assert.equal(short.session().reviews[0].ask, 'choice')
  short.review.savePrefs('u', { checkMode: 'self' })
  assert.equal(short.session().reviews[0].ask, 'self')
})

check('停了几天回来：没有新词，只给一天的量，答了一张也不变回去；空两天不算', () => {
  const me = student()
  me.seed(120)
  me.logOld(1, { daysAgo: 4 })
  const day = me.session()
  assert.deepEqual([day.mode, day.reviews.length, day.newWords.length], ['back', 90, 0])
  assert.doesNotMatch(JSON.stringify(Object.keys(day)), /over|late|backlog|idle/iu)
  me.answer(day.reviews[0], 'good')
  assert.deepEqual([me.session().mode, me.session().reviews.length], ['back', 89])
  assert.deepEqual(me.session({ more: true }).newWords, [])
  const weekend = student()
  weekend.seed(5)
  weekend.logOld(1, { daysAgo: 3 })
  assert.equal(weekend.session().mode, 'normal')
})

check('到期超过两天的量也按回来处理，当天做完一份也不变', () => {
  const me = student()
  me.seed(185)
  me.logOld(1)
  const day = me.session()
  assert.equal(day.mode, 'back')
  for (const card of day.reviews) me.answer(card, 'good')
  const after = me.session()
  assert.deepEqual([after.mode, after.reviews.length, after.newWords.length], ['back', 0, 0])
})

check('用自己的中位用时折算，今天新答的不影响今天的量', () => {
  const me = student()
  me.seed(200)
  me.logOld(50, { durationMs: 12000 })
  assert.equal(me.session().reviews.length, 60)
  me.answer(me.session().reviews[0], 'good', { durationMs: 20000 })
  assert.equal(me.session().reviews.length, 59)
})

check('再学 5 个：只给一组新词，可以超过每天 10 个', () => {
  const me = student()
  for (const card of me.session().newWords) me.answer(card, 'good')
  assert.equal(me.session().newWords.length, 0)
  const more = me.session({ more: true })
  assert.deepEqual([more.reviews.length, more.newWords.length], [0, 5])
  for (const card of more.newWords) me.answer(card, 'good')
  assert.equal(me.session({ more: true }).newWords.length, 5)
  assert.equal(me.session().doneToday.learned, 15)
})

check('同一个词的几个意思一天只出一个', () => {
  const two = [bookCard(0, 'lexaa', 1), bookCard(1, 'lexaa', 2), bookCard(2)]
  const me = student({ wordBooks: booksOf(two) })
  const day = me.session()
  assert.deepEqual(day.newWords.map((card) => card.senseKey), [two[0].senseKey, two[2].senseKey], '剩下的不够一组，有几个给几个')
  me.answer(day.newWords[0], 'good')
  assert.ok(!me.session().newWords.some((card) => card.senseKey === two[1].senseKey))
  now = new Date(START.getTime() + DAY)
  assert.deepEqual(me.session().reviews.map((card) => card.senseKey), [two[0].senseKey])
  assert.ok(!me.session().newWords.some((card) => card.senseKey === two[1].senseKey))
})

check('生词本已有这个意思：用那张卡，不另建；没有干扰项的用自评', () => {
  const me = student()
  me.collect(name(3))
  me.collect('unlisted')
  const day = me.session()
  const own = day.newWords.filter((card) => card.source === 'notebook')
  assert.deepEqual(own.map((card) => card.headword).sort(), [name(3), 'unlisted'].sort())
  const [shared, alone] = [own.find((card) => card.headword === name(3)), own.find((card) => card.headword === 'unlisted')]
  assert.deepEqual([shared.ask, shared.gloss, shared.image.alt], ['choice', '义3', name(3)])
  assert.deepEqual([alone.ask, alone.choices, alone.image], ['self', null, null])
  assert.match(alone.example.en, /^We unlisted it/u)
  assert.deepEqual(Object.keys(alone.example.from.anchor).filter((key) => /sense|place|merged|shown/u.test(key)), [])
  assert.equal(day.newWords.filter((card) => card.headword === name(3)).length, 1)
  me.answer({ senseKey: shared.senseKey }, 'good')
  assert.deepEqual(me.cards().filter((card) => card.headword === name(3)).map((card) => [card.source_kind, card.reps]), [['notebook', 1]])
  assert.equal(me.session().bookProgress.learned, 1)
})

check('先从词书学，后来收藏同一个意思：并到已有的卡，进度不动', () => {
  const me = student()
  const [card] = me.session().newWords
  const { cardId } = me.answer(card, 'good')
  me.collect(card.headword)
  me.review.summary('u')
  assert.deepEqual(me.cards().map((row) => [row.id, row.source_kind, row.reps]), [[cardId, 'course', 1]])
  assert.equal(me.review.masteryByEntryIds('u', [`w:${card.headword}`]).get(`w:${card.headword}`), 'learning')
})

check('退回旧版期间两边各有一张：换回来并成一张，留学得多的进度，两边的记录都在', () => {
  const me = student()
  const [card] = me.session().newWords
  me.answer(card, 'good')
  // 旧版不认识词书的卡，会另建一张生词本的卡。
  const place = me.collect(card.headword)
  me.db.prepare(`INSERT INTO word_review_cards (id, user_id, learner, source_kind, source_id, lexical_key, headword, entry_id, sense_id, sentence_text,
    target_start, target_end, anchor_json, source_label, due, stability, difficulty, reps, state, last_review, created_at, updated_at)
    SELECT 'old-card', user_id, learner, 'notebook', ?, lexical_key, headword, entry_id, sense_id, sentence_text, target_start, target_end,
      ?, '', '2027-01-20T00:00:00.000Z', 30, 5, 6, 2, last_review, created_at, updated_at FROM word_review_cards`).run(place, JSON.stringify({ sense: card.senseKey, placeId: place }))
  const old = me.answer({ cardId: 'old-card' }, 'good')
  const before = me.cards().find((row) => row.id === 'old-card')
  me.review.summary('u')
  const [kept, ...rest] = me.cards()
  assert.equal(rest.length, 0)
  assert.deepEqual([kept.source_kind, kept.reps, kept.due], ['course', before.reps, before.due])
  assert.equal(me.logs().length, 2)
  assert.equal(me.answer({ cardId: 'old-card' }, 'good').cardId, kept.id, '离线时按旧卡号答的还认得')
  assert.equal(status(() => me.undo(old.id)), 'WORD_REVIEW_UNDO_NOT_LATEST')
})

check('从生词本删掉、词书里也有的词：学过的留下进度，没学过的、没选词书的照旧删', () => {
  const me = student()
  const place = me.collect(name(5))
  const fresh = me.collect(name(6))
  const { cardId } = me.answer(me.session().newWords.find((card) => card.headword === name(5)), 'good')
  me.notebook.deleteOccurrence('u', place)
  me.notebook.deleteOccurrence('u', fresh)
  me.review.summary('u')
  assert.deepEqual(me.cards().map((row) => [row.id, row.source_kind, row.source_id, row.reps]), [[cardId, 'course', `sense:w:${name(5)}#s1`, 1]])
  const other = student()
  other.review.savePrefs('u', { books: [] })
  const gone = other.collect(name(5))
  other.answer(other.session().newWords[0], 'good')
  other.notebook.deleteOccurrence('u', gone)
  other.review.summary('u')
  assert.equal(other.cards().length, 0)
})

check('撤销：复习回到作答前，新词连卡一起删；重复撤不出错；撤完能接着撤前一条', () => {
  const me = student()
  me.seed(1)
  const before = me.cards()[0]
  const { reviews: [review], newWords: [word] } = me.session()
  const one = me.answer(review, 'again')
  const two = me.answer(word, 'good')
  assert.equal(status(() => me.undo(one.id)), 'WORD_REVIEW_UNDO_NOT_LATEST')
  assert.deepEqual(me.undo(two.id), { status: 'undone', cardId: null })
  assert.equal(me.cards().length, 1)
  assert.deepEqual(me.undo(two.id), { status: 'missing' })
  assert.deepEqual(me.undo(one.id), { status: 'undone', cardId: before.id })
  assert.deepEqual({ ...me.cards()[0], updated_at: null }, { ...before, updated_at: null })
  assert.equal(me.logs().length, 0)
  assert.equal(me.session().newWords[0].senseKey, word.senseKey, '撤掉的新词还是第一个')
  assert.equal(status(() => me.review.undo('u', {})), 'WORD_REVIEW_REQUEST_INVALID')
})

check('撤销只看单词卡：中间做了听写不挡；别人的、旧版记的撤不了', () => {
  const me = student()
  const [word] = me.session().newWords
  const { id } = me.answer(word, 'good')
  me.review.addCards('u', { cards: [{ sourceKind: 'listening', sourceId: 's', cardKind: 'dictation', lexicalKey: 'k', headword: 'h', sentenceText: 'x', targetStart: 0, targetEnd: 1, anchor: {}, sourceLabel: '' }] })
  me.answer({ cardId: me.cards().find((card) => card.source_kind === 'listening').id }, 'good')
  assert.deepEqual(me.review.undo('someone', { clientMutationId: id }), { status: 'missing' })
  assert.equal(me.undo(id).status, 'undone')
  const other = student()
  other.seed(1)
  other.logOld(1, { daysAgo: 0 })
  assert.equal(status(() => other.undo(other.logs()[0].client_mutation_id)), 'WORD_REVIEW_UNDO_UNAVAILABLE')
})

check('设置：默认值、部分更新、旧页面存一次不丢新设置、不认的值不收', () => {
  const me = student()
  assert.deepEqual(me.session().prefs, { glossLangs: ['zh-Hans'], dailyNew: 15, dailyReviewMax: 100, autoFromNotebook: true, dailyMinutes: 12, checkMode: 'auto', accent: 'uk', books: ['gaokao-core'] })
  me.review.savePrefs('u', { dailyMinutes: 20, accent: 'us', checkMode: 'self', books: [] })
  me.review.savePrefs('u', { glossLangs: ['zh-Hans'], dailyNew: 10, autoFromNotebook: false })
  const { prefs, newWords, bookProgress } = me.session()
  assert.deepEqual(prefs, { glossLangs: ['zh-Hans'], dailyNew: 10, dailyReviewMax: 100, autoFromNotebook: false, dailyMinutes: 20, checkMode: 'self', accent: 'us', books: [] })
  assert.deepEqual([newWords.length, bookProgress.total], [0, 0])
  for (const bad of [{ dailyMinutes: 15 }, { checkMode: 'typed' }, { accent: 'au' }, { books: ['nope'] }, { books: 'gaokao-core' }]) {
    assert.equal(status(() => me.review.savePrefs('u', bad)), 'WORD_REVIEW_PREFS_INVALID', JSON.stringify(bad))
  }
})

check('听写的概况里没有背词的数；首页不同步生词本时也算得出', () => {
  const me = student()
  assert.equal(me.review.summary('u', { timeZone: TZ, sources: 'listening' }).plan, undefined)
  assert.deepEqual(me.review.summary('u', { timeZone: TZ, sync: false }).plan, { reviews: 0, newWords: 10, minutes: 7, done: 0 })
})

check('半夜往回拨、0 点有两次的地方，算头一次', () => {
  for (const hour of ['04', '05', '06', '23']) assert.equal(startOfLocalDay(new Date(`2026-11-01T${hour}:30:00Z`), 'America/Havana'), '2026-11-01T04:00:00.000Z', hour)
})

check('停了几天、但没有可复习的，或只有几张：照平常给新词；到期满半天的量才先只复习', () => {
  const me = student()
  for (const card of me.session().newWords) me.answer(card, 'easy')
  now = new Date(START.getTime() + 4 * DAY)
  const { mode, reviews, newWords } = me.session()
  assert.deepEqual([mode, reviews.length, newWords.length], ['normal', 0, 10])
  const again = (count, from) => {
    me.seed(count, { from })
    const day = me.session()
    return [day.mode, day.reviews.length, day.newWords.length]
  }
  assert.deepEqual(again(3, 500), ['normal', 3, 10])
  assert.deepEqual(again(41, 600), ['normal', 44, 5])
  assert.deepEqual(again(1, 700), ['back', 45, 0])
})

check('背词背得再多，今日听力的听写照样出；旧单词页的上限照旧两样都算', () => {
  const me = student()
  const dictation = (i) => ({ sourceKind: 'listening', sourceId: `s${i}`, cardKind: 'dictation', lexicalKey: `k${i}`, headword: 'h', sentenceText: 'x', targetStart: 0, targetEnd: 1, anchor: {}, sourceLabel: '' })
  me.review.addCards('u', { cards: Array.from({ length: 12 }, (_, i) => dictation(i)) })
  const left = () => me.review.queue('u', { timeZone: TZ, sources: 'listening' }).cards.length
  assert.equal(left(), 12)
  me.seed(120)
  for (const row of me.cards().filter((card) => card.source_kind === 'course')) me.answer({ cardId: row.id }, 'good')
  for (const card of me.session({ more: true }).newWords) me.answer(card, 'good')
  assert.equal(left(), 12)
  assert.equal(me.review.summary('u', { timeZone: TZ, sources: 'listening' }).newToday, 12)
})

check('一批作答里同一个新词答几次，只建一张卡', () => {
  const me = student()
  const senseKey = me.session().newWords[0].senseKey
  const { results } = me.review.answer('u', { answers: ['again', 'good', 'good'].map((rating, i) => ({ clientMutationId: `batch${i}`, cardId: null, senseKey, rating, reviewedAt: now.toISOString() })) })
  assert.deepEqual([new Set(results.map((row) => row.cardId)).size, me.cards().length, me.logs().length], [1, 1, 3])
})

check('词典把两个意思并成一个：两张词书卡并成一张，学得多的留下，记录都在', () => {
  const [from, to] = Object.entries(sensesMoved).find(([key, value]) => value && key !== value && !sensesMoved[value])
  const me = student()
  me.seed(2)
  const point = me.db.prepare('UPDATE word_review_cards SET sense_id = ?, source_id = ?, stability = ? WHERE id = ?')
  const [a, b] = me.cards()
  point.run(from, `sense:${from}`, 30, a.id)
  point.run(to, `sense:${to}`, 5, b.id)
  me.answer({ cardId: b.id }, 'good')
  me.review.summary('u')
  assert.deepEqual(me.cards().map((card) => [card.id, card.stability]), [[a.id, 30]])
  assert.equal(me.logs()[0].card_id, a.id)
  assert.equal(me.answer({ cardId: b.id }, 'good').cardId, a.id, '按并掉的卡号答的还认得')
})

check('词典里并掉、搬走的每个意思都跟得上：只学过旧的、只学过新的、两边都学过，都只剩一张卡，记录都在，到期日照学得多的那张', () => {
  const { rehome } = JSON.parse(readFileSync(new URL('../server/paper-dictionary/otter-data/sense-moves.json', import.meta.url), 'utf8'))
  const pairs = Object.entries({ ...sensesMoved, ...rehome }).filter(([, to]) => to)
  assert.ok(pairs.length > 100)
  const at = (senseId, i) => ({ ...bookCard(i % 40), senseKey: `sense:${senseId}`, senseId, entryId: senseId.split('#')[0] })
  const targets = [...new Set(pairs.map(([, to]) => to))]
  const wordBooks = booksOf(targets.map(at))
  const progress = (card) => [card.stability, card.due, card.reps]
  const problems = []
  for (const { learned, further } of [{ learned: ['old'], further: 'old' }, { learned: ['new'], further: 'new' }, { learned: ['old', 'new'], further: 'old' }, { learned: ['old', 'new'], further: 'new' }]) {
    // 一个学生一次学一批互不相干的意思：几个旧义项并进同一个时，分到几个学生。
    const students = []
    for (const [from, to] of pairs) {
      const spot = students.find((group) => !group.some(([, other]) => other === to)) ?? students[students.push([]) - 1]
      spot.push([from, to])
    }
    for (const group of students) {
      const me = student({ wordBooks })
      me.seed(group.length * learned.length)
      const expected = new Map()
      const point = me.db.prepare('UPDATE word_review_cards SET sense_id = ?, source_id = ?, lexical_key = ?, entry_id = ?, stability = ?, due = ?, reps = ? WHERE id = ?')
      me.cards().forEach((card, i) => {
        const [from, to] = group[Math.floor(i / learned.length)]
        const side = learned[i % learned.length]
        const senseId = side === 'old' ? from : to
        const entryId = senseId.split('#')[0]
        const more = side === further
        point.run(senseId, `sense:${senseId}`, entryId, entryId, more ? 40 : 6, new Date(START.getTime() + (more ? 20 : 3) * DAY).toISOString(), more ? 6 : 2, card.id)
        me.db.prepare(`INSERT INTO word_review_log (id, card_id, user_id, client_mutation_id, rating, state_before, reviewed_at, elapsed_days, scheduled_days) VALUES (?, ?, 'u', ?, 3, 2, ?, 1, 1)`)
          .run(`log-${card.id}`, card.id, `log-${card.id}`, new Date(START.getTime() - DAY).toISOString())
        if (more) expected.set(to, progress(me.db.prepare('SELECT * FROM word_review_cards WHERE id = ?').get(card.id)))
      })
      const before = me.logs().length
      const day = me.session()
      const cards = me.cards()
      if (me.logs().length !== before) problems.push(`作答记录 ${before} → ${me.logs().length}`)
      if (cards.length !== group.length) problems.push(`${learned} 该剩 ${group.length} 张，剩了 ${cards.length} 张`)
      const asNew = new Set(day.newWords.map((word) => word.senseKey))
      for (const [from, to] of group) {
        if (asNew.has(`sense:${to}`)) problems.push(`${from} → ${to} 学过还当新词出`)
        const reached = me.review.answer('u', { answers: [{ clientMutationId: `late-${seq += 1}`, cardId: null, senseKey: `sense:${from}`, rating: 'good', reviewedAt: START.toISOString() }] }).results[0]
        const kept = cards.find((card) => card.id === reached.cardId)
        if (!kept) problems.push(`${from} → ${to} 用旧编号答题认不到原来的卡`)
        else if (JSON.stringify(progress(kept)) !== JSON.stringify(expected.get(to))) problems.push(`${from} → ${to} 进度变了：${progress(kept)}`)
      }
    }
  }
  assert.deepEqual(problems.slice(0, 10), [])
})

check('生词本里别的词的原句归到词书这张卡：两个词都算在学', () => {
  const [from, to] = Object.entries(sensesMoved).find(([key, value]) => value && key.split('#')[0] !== value.split('#')[0] && !sensesMoved[value])
  const [oldEntry, newEntry] = [from, to].map((id) => id.split('#')[0])
  const card = { ...bookCard(0), senseKey: `sense:${to}`, senseId: to, entryId: newEntry }
  const me = student({ wordBooks: booksOf([card]) })
  me.collect(oldEntry.slice(2), from.split('#s')[1])
  me.answer(card, 'good')
  me.review.summary('u')
  const mastery = me.review.masteryByEntryIds('u', [oldEntry, newEntry])
  assert.deepEqual([mastery.get(oldEntry), mastery.get(newEntry)], ['learning', 'learning'])
})

check('自动收词关着、有的生词后来没了释义：首页的数还是和背词页一样', () => {
  const me = student({ missing: (senseId) => senseId === lost })
  let lost = null
  for (let i = 10; i < 15; i += 1) me.collect(name(i))
  me.session()
  me.review.savePrefs('u', { autoFromNotebook: false, books: [] })
  assert.equal(me.session().newWords.length, 5)
  lost = `w:${name(10)}#s1`
  assert.equal(me.session().newWords.length, 4)
})

check('生词本的进度：和词书共用的卡两边都算，只在词书里的不算；关了自动收词照样给', () => {
  const me = student()
  assert.deepEqual(me.session().notebookProgress, { learned: 0, known: 0, total: 0 })
  me.answer(bookCard(0), 'good')
  me.answer(bookCard(1), 'good')
  me.collect(name(0))
  me.collect(name(2))
  me.collect(name(3))
  me.session()
  me.answer({ cardId: me.cards().find((card) => card.headword === name(2)).id }, 'good')
  me.db.prepare('UPDATE word_review_cards SET state = 2, stability = 30 WHERE headword = ?').run(name(0))
  const progress = () => { const { bookProgress, notebookProgress } = me.session(); return [bookProgress, notebookProgress] }
  const expected = [{ learned: 3, known: 1, total: 40 }, { learned: 2, known: 1, total: 3 }]
  assert.deepEqual(progress(), expected)
  me.review.savePrefs('u', { autoFromNotebook: false })
  assert.deepEqual(progress(), expected)
})

check('退回旧版时并过的卡，换回来不能撤', () => {
  const me = student()
  me.seed(1)
  const { id } = me.answer(me.session().reviews[0], 'good')
  me.db.prepare('UPDATE word_review_cards SET reps = reps + 4').run()
  assert.equal(status(() => me.undo(id)), 'WORD_REVIEW_UNDO_UNAVAILABLE')
})

check('词书文件：只读用到的几张；没有的编号不报错', () => {
  const file = path.join(dir, 'plain.jsonl')
  writeFileSync(file, wordBookText([bookCard(0), { ...bookCard(1), gloss: '中文更长一点的释义' }, bookCard(2)]))
  const book = createWordBook(file)
  assert.deepEqual([...book.read([bookCard(2).senseKey, 'sense:none', bookCard(1).senseKey]).values()].map((card) => card.gloss), ['义2', '中文更长一点的释义'])
  assert.equal(book.list().length, 3)
})

if (!process.exitCode) console.log(`word review session checks passed (${checks})`)
