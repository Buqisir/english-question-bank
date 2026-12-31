// 游离词侧表每日增量（BUB-518）的纯函数：账本排除、判义队列取句、答案校验、盲审结算、写表/撤批、拼写变体，
// 以及候选过滤（用仓库里的真词典）。
import assert from 'node:assert/strict'
import test from 'node:test'
import { collectWords, createCandidateFilter } from './candidates.mjs'
import { checkAnswers, coveredByEntries, excludedWords, mergeBatch, mergeTables, queueSentences, reviewSample, settle, stamp, withSpellingVariants,
  withdrawnTwice } from './daily.mjs'

const day = 864e5
const now = Date.parse('2026-12-20T00:00:00Z')
const at = daysAgo => new Date(now - daysAgo * day).toISOString()

test('账本：进了表、人工清单、撤过两次、7 天内出过包的词不再出', () => {
  const ledger = [
    { word: 'accepted', at: at(30), status: 'accepted' },
    { word: 'fresh', at: at(2), status: 'packed' },
    { word: 'stale', at: at(9), status: 'packed' },
    { word: 'rejected', at: at(9), status: 'rejected' },
    { word: 'twice', at: at(40), status: 'withdrawn' },
    { word: 'twice', at: at(20), status: 'withdrawn' },
    { word: 'once', at: at(20), status: 'withdrawn' },
  ]
  const out = excludedWords(ledger, [{ word: 'manual' }], now)
  assert.deepEqual([...out].sort(), ['accepted', 'fresh', 'manual', 'twice'])
  assert.deepEqual(withdrawnTwice(ledger, ['twice', 'once']), ['twice'])
})

test('判义队列：strays 按 (blockKey, sentence) 取原句，题组号从 items 来，只有题干的不在 strays 里', () => {
  const queue = {
    paper: { paperId: 'paper-gaokao-2026-ii', tier: 'gaokao' },
    items: [{ blockKey: 'b1', groupId: 'g1' }],
    sentences: [{ blockKey: 'b1', sentence: 1, sentenceText: 'A dog-friendly patio.' },
      { blockKey: 'b2', sentence: 2, sentenceText: 'Option text.' }],
    strays: [{ blockKey: 'b1', sentence: 1, fold: 'dog-friendly' }, { blockKey: 'b1', sentence: 1, fold: 'patio' },
      { blockKey: 'b2', sentence: 2, fold: 'option' }, { blockKey: 'b3', sentence: 1, fold: 'gone' }],
  }
  assert.deepEqual([...queueSentences(queue)], [
    { paperId: 'paper-gaokao-2026-ii', groupId: 'g1', real: true, sentence: 'A dog-friendly patio.' },
    { paperId: 'paper-gaokao-2026-ii', groupId: null, real: true, sentence: 'Option text.' },
  ])
  assert.deepEqual([...queueSentences({ paper: { paperId: 'p' } })], [])
  // 选项这类没有待判项的块：题组号从 blockKey（JSON 数组）第一段取。
  const option = JSON.stringify(['group:p:listening', 'option', 'q1'])
  assert.equal([...queueSentences({ paper: { paperId: 'p' }, items: [], sentences: [{ blockKey: option, sentence: 1, sentenceText: 'Get some relaxation.' }],
    strays: [{ blockKey: option, sentence: 1 }] })][0].groupId, 'group:p:listening')
})

const packet = { batchId: 'sg-test', createdAt: '2026-12-16', source: 'test', words: [
  { idx: 0, lemma: 'co-owner', forms: ['co-owner'], examples: [{ paperId: 'p', groupId: 'g', sentence: 'Her co‑owner left.' }] },
  { idx: 1, lemma: 'normalise', forms: ['normalise'], examples: [{ paperId: 'p', groupId: 'g', sentence: 'Normalise mistakes.' }] },
  { idx: 2, lemma: 'mapo', forms: ['mapo'], examples: [{ paperId: 'p', groupId: 'g', sentence: 'mapo tofu' }] },
] }

test('答案校验：词性表、原句序号、原句里要找得到这个词（连字符写法不同也算）', () => {
  const ok = checkAnswers(packet, [
    { idx: 0, transparent: true, senses: [{ pos: 'n.', zh: '共同所有人', examples: [0] }] },
    { idx: 2, skip: 'foreign' },
  ])
  assert.deepEqual(ok, { problems: [], missing: ['normalise'] })
  const bad = checkAnswers(packet, [
    { idx: 0, senses: [{ pos: 'noun', zh: ' ', examples: [3] }] },
    { idx: 9, skip: 'other' },
  ])
  assert.deepEqual(bad.problems, ['co-owner 没写 transparent', 'co-owner 词性 noun 不在表里', 'co-owner 释义是空的',
    'co-owner 原句序号 3 不存在', 'idx 9 不在包里'])
})

test('盲审：抽 10%、至少 20；错超过 5% 或有没答的就不过', () => {
  const answered = Array.from({ length: 300 }, (_, idx) => ({ idx }))
  const sample = reviewSample(answered, { seed: 'x' })
  assert.equal(sample.length, 30)
  assert.deepEqual(sample, reviewSample(answered, { seed: 'x' }))
  assert.equal(reviewSample(answered.slice(0, 50), { seed: 'x' }).length, 20)
  assert.equal(reviewSample(answered.slice(0, 5), { seed: 'x' }).length, 5)
  const rows = Array.from({ length: 20 }, (_, idx) => ({ idx, lemma: `w${idx}` }))
  const verdicts = rows.map(row => ({ idx: row.idx, ok: row.idx !== 0 }))
  assert.equal(settle(rows, verdicts).passed, true) // 1/20 = 5%
  verdicts[1].ok = false
  assert.equal(settle(rows, verdicts).passed, false)
  assert.deepEqual(settle(rows, verdicts.slice(1)).unanswered, ['w0'])
})

test('-ise / -ize 两种拼写都进 forms，短词和非动词词尾不动', () => {
  assert.deepEqual(withSpellingVariants(['normalise', 'normalised']), ['normalise', 'normalised', 'normalize', 'normalized'])
  assert.deepEqual(withSpellingVariants(['internalization']), ['internalization', 'internalisation'])
  assert.deepEqual(withSpellingVariants(['rise', 'co-owner']), ['rise', 'co-owner'])
})

test('写表：跳过的不写；已有的不覆盖；撤过的可以重写；版本号跟内容走', () => {
  const doc = stamp({ schema: 'eqb-stray-glosses-v1', batches: [], words: {
    'co-owner': { forms: ['co-owner'], transparent: true, senses: [], batchId: 'old', status: 'active' } } })
  const answers = [
    { idx: 0, transparent: false, senses: [{ pos: 'n.', zh: '改了', examples: [0] }] },
    { idx: 1, transparent: true, senses: [{ pos: 'v.', zh: ' 使正常化 ', examples: [0] }] },
    { idx: 2, skip: 'foreign' },
  ]
  const review = { reviewed: 20, wrong: [] }
  const { doc: next, added } = mergeBatch(doc, packet, answers, { model: 'm', review })
  assert.deepEqual(added, ['normalise'])
  assert.equal(next.words['co-owner'].batchId, 'old')
  assert.deepEqual(next.words.normalise, { forms: ['normalise', 'normalize'], transparent: true,
    senses: [{ pos: 'v.', zh: '使正常化', anchors: [{ paperId: 'p', groupId: 'g', sentence: 'Normalise mistakes.' }] }],
    batchId: 'sg-test', status: 'active' })
  assert.equal(next.batches.at(-1).review, '盲审 20 词错 0')
  assert.notEqual(next.version, doc.version)
  assert.match(next.version, /^stray-1-[0-9a-f]{12}$/u)

  const withdrawn = { ...next, words: { ...next.words, 'co-owner': { ...next.words['co-owner'], status: 'withdrawn' } } }
  assert.deepEqual(mergeBatch(withdrawn, packet, answers, { model: 'm', review }).added, ['co-owner'])
})

test('候选过滤：破折号粘连、原形是词条的复数/比较级/-ly 不出；查不到原形的并到原形', async () => {
  const words = collectWords([{ paperId: 'p', groupId: 'g', real: false,
    sentence: 'her most loved thing-a gift; be careful-but quick; pangolins hide; it got trickier; he smiled shyly; an eleven-night trip; small hand-holds; she co-founded it' }])
  const { ranked, tally } = await createCandidateFilter().rank(words)
  const lemmas = ranked.map(row => row.lemma)
  assert.deepEqual(tally.skipped.dash?.sort(), ['careful-but', 'thing-a'])
  for (const word of ['thing-a', 'careful-but', 'pangolins', 'pangolin', 'shyly', 'eleven-night']) assert.ok(!lemmas.includes(word), word)
  const tricky = ranked.find(row => row.forms.includes('trickier'))
  if (tricky) assert.equal(tricky.lemma, 'tricky')
  const holds = ranked.find(row => row.forms.includes('hand-holds'))
  if (holds) assert.equal(holds.lemma, 'hand-hold')
  const founded = ranked.find(row => row.forms.includes('co-founded'))
  if (founded) assert.equal(founded.lemma, 'co-found')
})

test('周推合并：查得到的词不收，表里已有的不覆盖，只带用到的批次', () => {
  const row = (batchId, status = 'active') => ({ forms: [], senses: [], batchId, status })
  const doc = { batches: [{ batchId: 'old' }], words: { kept: row('old'), back: row('old', 'withdrawn') } }
  const table = { batches: [{ batchId: 'old' }, { batchId: 'new' }, { batchId: 'gone' }],
    words: { kept: row('new'), back: row('new'), fresh: { ...row('new'), forms: ['fresh', 'promoted', 'freshes'] }, promoted: row('gone'), pulled: row('new', 'withdrawn') } }
  const { doc: next, added, dropped } = mergeTables(doc, [table], word => word === 'promoted')
  assert.deepEqual(added, ['back', 'fresh'])
  assert.deepEqual(dropped, ['promoted'])
  assert.equal(next.words.kept.batchId, 'old')
  assert.deepEqual(next.words.fresh.forms, ['fresh', 'freshes'])
  assert.deepEqual(next.batches.map(batch => batch.batchId), ['old', 'new'])
})

test('周推合并：已有词条的英美拼写、单复数写法算查得到（popularise、toiletry）', () => {
  const covered = coveredByEntries(['popularize', 'toiletries', 'colour'], word => word === 'found')
  for (const word of ['found', 'popularise', 'toiletry', 'color', 'colors']) assert.equal(covered(word), true, word)
  for (const word of ['popular', 'toilet', 'collar']) assert.equal(covered(word), false, word)
})
