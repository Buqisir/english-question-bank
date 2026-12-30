#!/usr/bin/env node
// 教学例句挂义项（BUB-566）：每句教学例句都在 teaching-example-senses-v1.json 里判过、句子改过要重判；
// 判到的和教学义对照表指到的义项都在用；背词卡和出卡规则重算的一致，每张卡至少有一句例句；
// 上线用的精简词书里每个词义都还在用，例句、选项、图和录音齐全（BUB-698）。
import { audioIdOf, readLedger } from './word-audio/ledger.mjs'
import { WORD_AUDIO_PATH } from '../shared/paper-dictionary/audioUrl.mjs'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createWordBook, quizImageRank, WORD_BOOK_IDS, wordBookFile } from '../server/word-review/wordBook.mjs'
import { shortGloss } from '../shared/word-books/shortGloss.mjs'
import { plainPos } from '../shared/word-books/pos.mjs'
import { runtimeCard, usableExamSentence, wholeSentence } from './word-books/build-runtime-books.mjs'
import { ownerPrimaries, settledPrimaries } from './word-books/primary-cards.mjs'
import { pronunciationsFor } from '../shared/paper-dictionary/pronunciations.mjs'
import { foldHeadword, loadOtterEntries, readJson } from './word-books/sources.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))
execFileSync(process.execPath, ['scripts/word-books/build-word-books.mjs', '--rules'], { cwd: root, stdio: ['ignore', 'inherit', 'inherit'] })

// 词书和重新生成的一致：手改过、忘了重出、位置标错都在这里拦下。
execFileSync(process.execPath, ['scripts/word-books/build-runtime-books.mjs', '--check'], { cwd: root, stdio: ['ignore', 'inherit', 'inherit'] })

const { moves } = readJson('server/paper-dictionary/otter-data/sense-moves.json')
const senses = new Map()
for (const entry of loadOtterEntries().values()) for (const sense of entry.senses) senses.set(sense.senseId, sense)
// 词头 → 它现在各个意思的短释义：干扰项只能是其中一条。
const shortGlossesOf = new Map()
for (const { headword, senses: own } of loadOtterEntries().values()) {
  const key = foldHeadword(headword)
  shortGlossesOf.set(key, new Set([...(shortGlossesOf.get(key) ?? []), ...own.map((sense) => shortGloss(sense.glossZh))]))
}
const live = (id) => senses.has(id) && !Object.hasOwn(moves, id)
for (const row of readJson('data/vocabulary/word-books/sense-alignment-v1.json').rows) {
  assert.ok(row.senseId === null || live(row.senseId), `对照表 ${row.headword}「${row.teachingSense}」指到的 ${row.senseId} 不在用`)
}

// 真题例句只要整句：选项里的半句、标题、只剩半边引号的都不行，正常的陈述句要认得。
for (const half of ['Provincial government officials.', 'To pursue further education.', 'In a church on the edge of town.', '“Think of a rubber band.', 'Putting more effort into renewables every year.',
  'Unexpected Benefits of Volunteering as a Family.', 'The design of Galton’s experiment on this page.']) assert.ok(!wholeSentence(half), `半句没拦住：${half}`)
for (const whole of ['The crowd surrounded her at a respectful distance.', 'He pulled and bit the wire.', 'In 1511, Tan wrote a book about her life.', 'Writing an essay is a difficult process.', 'Jeff broke two eggs into a plate.']) {
  assert.ok(wholeSentence(whole), `整句没认出来：${whole}`)
}

// 高中词书按课标必修、选修的词出，一个词一张主卡，一个都不能少：主卡的义项并掉或搬走后要落到留下的那条上。
{
  const required = readJson('server/vocabulary-data/gaokao-frequency-source-content-v1.json').entries.filter(({ curriculumTag }) => ['required', 'elective'].includes(curriculumTag)).map(({ entryId }) => entryId)
  const { items } = readJson('data/vocabulary/word-books/books/gaokao-core-v1.json')
  assert.deepEqual(items.map(({ gaokaoEntryId }) => gaokaoEntryId).sort(), [...required].sort(), '高中词书的词和课标必修、选修的词对不上')
  const listed = new Set(createWordBook(wordBookFile('gaokao-core')).list().map(({ senseKey }) => senseKey))
  const mainOf = ({ cards: [key] }) => `sense:${key.slice('sense:'.length).split('#').slice(1).join('#')}`
  assert.deepEqual(items.filter((item) => !listed.has(mainOf(item))).map(({ headword }) => headword), [], '有词的主卡不在上线的词书里')
  assert.equal(listed.size, new Set(items.map(mainOf)).size, '上线的词书有多出来的卡')
}

// 音标是词典里这个意思的读音（BUB-781）：词典改了音标或读音归属、词书没重出，就红。
{
  const entries = loadOtterEntries()
  const formIpa = readJson('scripts/word-books/form-ipa.json')
  const forms = new Map(readJson('data/vocabulary/word-books/cards-v1.json').cards.filter((card) => card.headwordForm).map((card) => [card.senseId, card.headwordForm]))
  const book = createWordBook(wordBookFile('gaokao-core'))
  const wrong = [...book.read(book.list().map(({ senseKey }) => senseKey)).values()].filter(({ entryId, senseId, ipa }) => {
    const entry = entries.get(entryId)
    const own = formIpa[forms.get(senseId)] ?? pronunciationsFor(entry, [senseId])[0]?.ipa ?? entry.ipa
    return (own?.uk ?? null) !== ipa.uk || (own?.us ?? null) !== ipa.us
  })
  assert.deepEqual(wrong.map(({ headword }) => headword), [], '词书音标和词典不一样：重跑 build-word-books 和 build-runtime-books')
}

// 主卡不自动换：换了，又不是并义项跟着走、不在 primary-cards-v1.json 的 changes 里、也不是 Owner 指定的，就红。
{
  const { moves, rehome = {} } = readJson('server/paper-dictionary/otter-data/sense-moves.json')
  const goesTo = { ...moves, ...rehome }
  const resolve = (senseId) => { let id = senseId; while (id && Object.hasOwn(goesTo, id)) id = goesTo[id]; return id }
  const lock = readJson('data/vocabulary/word-books/primary-cards-v1.json')
  const settled = settledPrimaries(lock, resolve)
  const owner = ownerPrimaries()
  const items = ['gaokao-core-v1', 'junior-screen-v1'].flatMap((name) => readJson(`data/vocabulary/word-books/books/${name}.json`).items)
  const switched = items.map(({ gaokaoEntryId: id, headword, cards: [key] }) => ({ headword, now: key.split('#').slice(1).join('#'), settled: resolve(owner.get(id)) ?? settled.get(id) }))
    .filter((row) => row.now !== row.settled)
  assert.deepEqual(switched, [], '主卡换了：真要换就在 primary-cards-v1.json 的 changes 里写一行带理由')
  assert.throws(() => settledPrimaries({ primary: { a: 'w:x#s1' }, changes: [{ gaokaoEntryId: 'a', headword: 'x', from: 'w:x#s1', to: 'w:x#s2', reason: '' }] }, resolve), /没写理由/u)
  assert.throws(() => settledPrimaries({ primary: { a: 'w:x#s1' }, changes: [{ gaokaoEntryId: 'a', headword: 'x', from: 'w:x#s3', to: 'w:x#s2', reason: '更常考' }] }, resolve), /不是现在的主卡/u)
}

// 卡上原来就是教学例句、现在还对得上这个意思的，词条里多了真题句也不换：配图是按它画的（BUB-736）。
{
  const card = { senseId: 'w:x#s1', entryId: 'w:x', headword: 'title', pos: 'n.', gloss: '标题', image: null, audio: null, distractors: [{ fromSenseId: 'a' }, { fromSenseId: 'b' }],
    teachingExamples: [{ english: 'The title of the book is very attractive.', chinese: '这本书的标题非常吸引人。', highlight: 'title' }] }
  const text = 'One day I read the last chapter of a book, the title of which I forgot.'
  const sense = { examples: [{ exampleId: 'e', text, tier: 'gaokao', target: { start: 47, end: 52 }, source: { paperId: 'paper-x', groupId: 'group:paper-x:reading-a', locator: { paragraphId: 'p', sentence: 1 } } }] }
  const shown = (taught) => runtimeCard({ card, sense, basePath: {}, glossOf: new Map([['a', '甲'], ['b', '乙']]), taught }).example.en
  assert.equal(shown(null), text)
  assert.equal(shown(card.teachingExamples[0].english), card.teachingExamples[0].english)
  assert.equal(shown('A sentence that is no longer taught.'), text)
}

const recorded = new Set(readLedger().map((row) => audioIdOf(row.sha256)))
// 上线用的精简词书（BUB-698）：词义撤了或搬走了要重出，不然学生学到的是词典里没有的意思。
for (const bookId of WORD_BOOK_IDS) {
  const book = createWordBook(wordBookFile(bookId))
  const listed = book.list()
  const cards = book.read(listed.map(({ senseKey }) => senseKey))
  assert.ok(listed.length > 0 && cards.size === listed.length, `${bookId} 目录和内容对不上`)
  for (const { senseKey, entryId } of listed) {
    const card = cards.get(senseKey)
    const label = `${bookId} ${senseKey}`
    assert.ok(senseKey === `sense:${card.senseId}` && entryId === card.entryId && live(card.senseId), `${label} 不在用，先重跑 build-word-books.mjs，再跑 build-runtime-books.mjs`)
    assert.equal(card.gloss, shortGloss(card.glossFull), `${label} 短释义不是按完整释义算的`)
    for (const { text, fromHeadword } of card.distractors) assert.ok(shortGlossesOf.get(foldHeadword(fromHeadword))?.has(text), `${label} 干扰项「${text}」不是 ${fromHeadword} 现在的释义，重跑 build-word-books.mjs 和 build-runtime-books.mjs`)
    const { en, target } = card.example
    assert.ok(target.start >= 0 && target.end > target.start && target.end <= en.length, `${label} 例句标不出目标词`)
    assert.ok(!/^\s*[（(][^）)]*\p{Script=Han}/u.test(en.slice(target.end)), `${label} 目标词后面紧跟着中文注释，等于给了答案：${en}`)
    assert.equal(card.pos, plainPos(card.pos), `${label} 词性写法没统一：${card.pos}`)
    for (const image of [card.image, ...card.altImages]) {
      if (image?.en) assert.ok(image.target && !/^\p{L}/u.test(image.en.slice(image.target.end)) && !/\p{L}$/u.test(image.en.slice(0, image.target.start)), `${label} 图的句子标不出整个目标词：${image.en}`)
    }
    const ranks = card.altImages.map((image) => quizImageRank(image, card.headword))
    assert.ok(ranks.every((rank, i) => i === 0 || rank >= ranks[i - 1]), `${label} 小测的图没把原形的排前面`)
    if (card.example.from) {
      assert.ok(senses.get(card.senseId).examples.some((example) => example.text === en && example.source.groupId === card.example.from.groupId && usableExamSentence(example, { notes: true })),
        `${label} 真题例句要是正文里的整句（不用选项和题干）：${en}`)
    }
    assert.ok(card.gloss && card.distractors.length === 2 && new Set([card.gloss, ...card.distractors.map(({ text }) => text)]).size === 3, `${label} 三个选项不对`)
    for (const src of [card.image?.src, ...card.altImages.map((image) => image.src), card.audio?.uk, card.audio?.us]) {
      if (WORD_AUDIO_PATH.test(src ?? '')) assert.ok(recorded.has(WORD_AUDIO_PATH.exec(src)[1]), `${label} 的录音 ${src} 没登记`)
      else if (src) assert.ok(existsSync(`${root}/app/public${src}`), `${label} 缺 ${src}`)
    }
  }
}

// 生成脚本要真拦得住：少判一句、改了句子没重判，都得报错。
const source = readFileSync(new URL('./word-books/build-word-books.mjs', import.meta.url), 'utf8')
assert.match(source, /row\.english !== example\.english/, '改过的句子必须重判')
const rows = readJson('data/vocabulary/word-books/teaching-example-senses-v1.json').rows
assert.equal(new Set(rows.map((row) => row.id)).size, rows.length, '同一句判了两次')
for (const row of rows) assert.ok(row.senseId || row.missing, `${row.id} 没有义项也没写缺的意思`)
console.log(`PASS teaching example senses: ${rows.length} 句`)
