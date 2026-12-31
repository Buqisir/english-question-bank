// 超纲词分类：课标 3100 词 + 构词法（课标附录 2 说明 6）+ ECDICT 词形还原。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createStrayClassifier, knownWordForms, phraseWordForms } from '../shared/paper-dictionary/strayWord.mjs'
import { readMatchEntries } from '../server/paper-dictionary/otterIndexer.mjs'
import { isStandardSearchForm } from '../server/paper-dictionary/store.mjs'
import { lostEntries } from './paper-dictionary/extra-entries/lost-entries.mjs'

const rootDir = new URL('..', import.meta.url).pathname
const readJson = path => JSON.parse(readFileSync(new URL(`../${path}`, import.meta.url), 'utf8'))
const lemmaDoc = readJson('shared/paper-dictionary/data/ecdict-lemmas.json')

assert.match(lemmaDoc.source, /ECDICT/u)
// 生成的数据不许手改：内容哈希要和生成时写下的一致（重新生成见 scripts/paper-dictionary/extra-entries/）。
const { createHash } = await import('node:crypto')
const sha256 = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')
assert.equal(sha256(lemmaDoc.lemmas), lemmaDoc.lemmasSha256, 'ecdict-lemmas.json was edited by hand; rebuild it')

// 重生成超纲词条时少掉的词要报出来；有正式词条的不算。
assert.deepEqual(lostEntries({ 'x:ember': {}, 'x:burden': {}, 'x:thrift': {} }, { 'x:ember': {} }, word => word === 'burden'), ['thrift'])

const classify = createStrayClassifier({
  known: knownWordForms(readMatchEntries(rootDir), isStandardSearchForm),
  lemmas: lemmaDoc.lemmas,
})
const expect = {
  "can't": 'contraction', "author's": 'contraction',
  shots: 'inflection',
  exactness: 'derivation', playfulness: 'derivation', probable: 'inflection',
  bookcase: 'inflection', 'one-hour': 'compound', 'counter-reaction': 'compound',
  revenue: 'offList', solitude: 'offList', moderate: 'offList', shed: 'offList', stove: 'offList',
  dependency: 'inflection', commissioned: 'offList', rep: 'offList',
  // 课标只列了派生词的词根（constitution 在表里，constitute 不在）算已知；意思不相干的拼法不算。
  constitute: 'rootOfListed', constituted: 'rootOfListed',
  // 由课标词派生、合成的常用词升了正式词条（indexTier，BUB-518 Owner 12-17）按自己的词条算已知。
  carefully: 'inflection', unexpected: 'inflection', importance: 'inflection', happily: 'inflection', wildlife: 'inflection',
  textbook: 'inflection', exact: 'inflection', bottleneck: 'inflection', timetable: 'inflection', urgency: 'inflection',
  envisioning: 'inflection', restorations: 'inflection', accommodate: 'inflection', alternate: 'inflection',
  // 12-19 补漏批（卷里出现、之前漏统计的派生词）同样按自己的词条算已知。
  carelessly: 'inflection', gladly: 'inflection', unhappiness: 'inflection', prepay: 'inflection', growth: 'inflection',
  // 升了正式词条的词根（curriculumRoot，BUB-518 Owner 12-16）按自己的词条算已知。
  arrange: 'inflection', arranged: 'inflection', propose: 'inflection', construct: 'inflection', locate: 'inflection',
  assist: 'inflection', inform: 'inflection', suite: 'offList', verse: 'offList', sever: 'offList', butte: 'offList',
}
const wrong = Object.entries(expect).filter(([word, kind]) => classify(word).kind !== kind).map(([word]) => `${word} → ${JSON.stringify(classify(word))}`)
assert.deepEqual(wrong, [])
assert.equal(classify('counter-reaction').base, 'w:reaction')
assert.equal(classify('importance').base, 'w:importance')
assert.equal(classify('carelessly').base, 'w:carelessly')
assert.equal(classify('exactness').base, 'w:exact')
assert.equal(classify('proposing').base, 'w:propose')
assert.equal(classify('accommodating').base, 'w:accommodate')
assert.equal(classify('alternately').base, 'w:alternate')
// 没有动词词形的词条，-ing/-ed 先看能不能拆成小品词 + 课标词形：incoming 归 come，不归 income；amounted 仍归 amount。
// incoming 升了词条（BUB-518 12-17）：这条规则用去掉升词条那批的已知词集合测。
const classifyBeforePromotion = createStrayClassifier({
  known: knownWordForms(new Map([...readMatchEntries(rootDir)].filter(([, entry]) => !entry.indexTier)), isStandardSearchForm),
  lemmas: lemmaDoc.lemmas,
})
assert.equal(classifyBeforePromotion('incoming').base, 'w:come')
assert.equal(classify('incoming').base, 'w:incoming')
assert.equal(classify('amounted').base, 'w:amount')
assert.equal(classify('clothing').kind, 'offList')
// rootOfListed 能命中的词全部人工看过，记在清单里；课标词条或 ECDICT 一变出现新命中，这里报错，看过再更新清单或例外表。
{
  const reviewed = readFileSync(new URL('./paper-dictionary/extra-entries/root-of-listed.txt', import.meta.url), 'utf8')
    .split('\n').filter(line => /^[a-z]/u.test(line))
  const hits = [...new Set([...new Set(Object.values(lemmaDoc.lemmas))].map(classify)
    .filter(result => result.kind === 'rootOfListed').map(result => `${result.lemma} ${result.base}`))].sort()
  assert.deepEqual(hits, reviewed, 'rootOfListed hits changed; review them and update root-of-listed.txt or FALSE_ROOTS')
}
// 原形一立词条，超纲词表就不再收它的派生词、合成词。卷里出现过、又哪边都没有释义的不许新增：
// 给它立词条，或跑 build-word-breakdowns.mjs --add 补进拆词表。存量记在 glossless-seen.txt，补上一个删一行。
{
  const lines = name => readFileSync(new URL(`./paper-dictionary/extra-entries/${name}`, import.meta.url), 'utf8').split('\n').filter(line => /^[a-z]/u.test(line))
  const [breakdowns, strays] = ['word-breakdowns.json', 'stray-glosses.json'].map(name => readJson(`server/paper-dictionary/otter-data/${name}`).words)
  const extras = readJson('server/paper-dictionary/otter-data/extra-entries.json').entries
  // 有词条就算有释义，超纲词升的词条（offSyllabus）也算。
  const own = new Set([...readMatchEntries(rootDir).values()].filter(entry => entry.kind !== 'phrase')
    .flatMap(entry => [entry.headword, ...entry.variants ?? [], ...entry.forms.map(({ form }) => form)]).map(form => form.toLowerCase()))
  const glossless = lines('seen-lemmas.txt').filter(word => ['derivation', 'compound'].includes(classify(word).kind)
    && !own.has(word) && !Object.hasOwn(breakdowns, word) && !Object.hasOwn(strays, word) && !Object.hasOwn(extras, `x:${word}`))
  const baseline = new Set(lines('glossless-seen.txt'))
  assert.deepEqual(glossless.filter(word => !baseline.has(word)), [], '这些派生词、合成词卷里出现过，现在查不到释义')
  assert.deepEqual([...baseline].filter(word => !glossless.includes(word)), [], 'glossless-seen.txt 里这些词已有释义，删掉')
}
assert.deepEqual(classify('Revenues'), { kind: 'offList', lemma: 'revenue', base: null, entryId: 'x:revenue', coverage: 'offList', coverageBase: null })
// 义教词表标记算已知；只有教材标记的词条不算。
{
  const fake = new Map([
    ['w:i', { entryId: 'w:i', kind: 'word', headword: 'I', lists: ['3000', '3100'], yiwuLists: ['yw2022-3', 'yw2022-2'] }],
    ['w:kite', { entryId: 'w:kite', kind: 'word', headword: 'kite', lists: [], yiwuLists: ['yw2022-3'] }],
    ['w:beg', { entryId: 'w:beg', kind: 'word', headword: 'beg', lists: [], textbookLists: ['pep-2019'] }],
  ])
  const fakeKnown = knownWordForms(fake)
  assert.deepEqual([...fakeKnown.keys()].sort(), ['i', 'kite'])
}
console.log(`ok stray-word classifier (${Object.keys(expect).length} cases)`)

// 超纲词条同步进 otter.sqlite，游离词补原形。
{
  const { mkdtempSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const path = await import('node:path')
  const { openOtterIndex } = await import('../server/paper-dictionary/otterIndex.mjs')
  const { readExtraEntries, syncExtraEntries, fillStrayLemmas, fillStrayLemmasSteps, getExtraEntry, createStrayLemmatizer, createStrayLemmatizerAsync } = await import('../server/paper-dictionary/extraEntries.mjs')
  const doc = readExtraEntries()
  assert.match(doc.source, /ECDICT.*MIT/u)
  assert.equal(sha256(doc.entries), doc.entriesSha256, 'extra-entries.json was edited by hand; rebuild it')
  assert.equal(doc.version, Number.parseInt(doc.entriesSha256.slice(0, 8), 16))
  const ids = Object.keys(doc.entries)
  assert.ok(ids.length > 5000 && ids.every(id => /^x:[a-z][a-z'-]*$/u.test(id)), 'extra entry ids')
  assert.ok(!ids.includes('x:abandon') && !ids.includes('x:carefully'), 'listed and derived words are not extra entries')
  const ownWords = [...readMatchEntries(rootDir).values()].filter(entry => entry.kind !== 'phrase')
    .flatMap(entry => [entry.headword, ...(entry.variants ?? [])]).map(word => `x:${word.toLowerCase()}`)
  assert.deepEqual(ownWords.filter(id => Object.hasOwn(doc.entries, id)), [], 'a word with its own w: entry gets no x: entry')
  // 短语词条写成一个词的形式（laughingstock、cutting-edge）也不出 x: 词条，分类器也不当游离词。
  const phraseWords = [...phraseWordForms(readMatchEntries(rootDir)).keys()]
  assert.ok(phraseWords.includes('laughingstock') && !phraseWords.includes("there's"), 'phrase word forms')
  assert.deepEqual(phraseWords.filter(word => Object.hasOwn(doc.entries, `x:${word}`)), [], 'a phrase written as one word gets no x: entry')
  // phraseForm 只表示有短语词条可指；覆盖归类（coverage）保留去掉短语这层后的原判断，覆盖率只看它。
  assert.ok(!knownWordForms(readMatchEntries(rootDir), isStandardSearchForm).has('laughingstock'), 'phrase forms stay out of known')
  for (const [word, entryId] of [['laughingstock', 'w:laughing-stock'], ['laughingstocks', 'w:laughing-stock'],
    ['cutting-edge', 'w:cutting-edge'], ['laughing-stock', 'w:laughing-stock']]) {
    const result = classify(word)
    assert.equal(result.kind, 'phraseForm', word)
    assert.equal(result.entryId, entryId, word)
  }
  assert.equal(classify('beat-up').coverage, 'compound', 'beat-up: phrase form, still known for coverage')
  assert.equal(classify('warm-up').kind, 'inflection', 'warm-up has its own word entry beside the phrase')
  assert.equal(classify('beat-up').entryId, 'w:beat-up', 'a phrase without placeholders wins a shared key')
  assert.equal(classify('laughingstock').coverage, 'offList', 'laughingstock: phrase form, off-syllabus for coverage')
  assert.equal(classify('abandon').coverage, classify('abandon').kind, 'coverage equals kind outside phrase forms')
  for (const word of ['grown-up', 'made-up', 'worn-out']) assert.notEqual(classify(word).kind, 'phraseForm', `${word}: hyphen forms match phrase headwords and variants only, not inflected forms`)
  const directory = mkdtempSync(path.join(tmpdir(), 'eqb-stray-'))
  try {
    const index = openOtterIndex({ filePath: path.join(directory, 'otter.sqlite') })
    const small = { version: 7, entries: { 'x:accordion': doc.entries['x:accordion'], 'x:abalone': doc.entries['x:abalone'] } }
    assert.deepEqual(syncExtraEntries(index, small), { written: 2 })
    assert.deepEqual(syncExtraEntries(index, small), { skipped: 'current' })
    index.db.prepare(`INSERT INTO extra_entry VALUES ('x:zzagent', 'zzagent', 'agent', '{"headword":"zzagent"}', 1, 'now')`).run()
    assert.deepEqual(syncExtraEntries(index, { version: 8, entries: { 'x:accordion': doc.entries['x:accordion'] } }), { written: 1 })
    assert.equal(getExtraEntry(index, 'x:abalone'), null, 'a newer file replaces the old ecdict rows')
    assert.equal(getExtraEntry(index, 'x:zzagent').source, 'agent', 'other sources stay')
    assert.equal(getExtraEntry(index, 'x:accordion').glosses[0].pos, 'n.')
    const insert = index.db.prepare(`INSERT INTO stray_word (paper_id, block_key, sentence, sentence_start, start_cp, end_cp, surface, fold, lemma)
      VALUES ('paper-t', 'b', 1, 0, ?, ?, ?, ?, ?)`)
    insert.run(0, 11, 'Solitudes', 'solitudes', null)
    insert.run(20, 31, 'solitudes', 'solitudes', null)
    insert.run(40, 47, 'revenue', 'revenue', 'kept')
    insert.run(50, 57, 'Strokes', 'strokes', null)
    insert.run(60, 65, 'constituted', 'constituted', null)
    const lemmatize = createStrayLemmatizer(readMatchEntries(rootDir))
    // 新库先记下分类版本，已有原形（kept）也按当前规则重补。
    assert.deepEqual(fillStrayLemmas(index, lemmatize), { filled: 5 })
    assert.deepEqual(index.db.prepare('SELECT lemma FROM stray_word ORDER BY start_cp').all().map(row => row.lemma), ['solitude', 'solitude', 'revenue', 'stroke', 'constitution'])
    assert.deepEqual(fillStrayLemmas(index, lemmatize), { filled: 0 })
    // 升分类版本后旧原形清掉重补；原形没变的行不重写（只写 1 行）。
    index.setMeta('stray_classifier_version', 'stray-0')
    index.db.prepare("UPDATE stray_word SET lemma = 'old' WHERE fold = 'strokes'").run()
    assert.deepEqual(fillStrayLemmas(index, lemmatize), { filled: 1 }, 'unchanged lemmas are not rewritten')
    assert.equal(index.db.prepare("SELECT lemma FROM stray_word WHERE fold = 'strokes'").get().lemma, 'stroke')
    // 分步重写中断：进度留在 meta 里，版本没记；下一轮从断点接着走完才记版本。
    index.setMeta('stray_classifier_version', 'stray-0')
    index.db.prepare("UPDATE stray_word SET lemma = 'old'").run()
    const steps = fillStrayLemmasSteps(index, lemmatize)
    steps.next()
    steps.return()
    assert.equal(index.meta('stray_classifier_version'), 'stray-0')
    assert.match(index.meta('stray_relemma_cursor'), /\u001fstrokes$/u)
    // 断点是别的分类版本留下的：从头走。
    index.setMeta('stray_relemma_cursor', 'stray-other\u001fzzz')
    index.db.prepare("UPDATE stray_word SET lemma = 'old'").run()
    assert.deepEqual(fillStrayLemmas(index, lemmatize), { filled: 5 }, 'a cursor from another classifier version is not resumed')
    index.setMeta('stray_classifier_version', 'stray-0')
    index.db.prepare("UPDATE stray_word SET lemma = 'old'").run()
    const resumed = fillStrayLemmasSteps(index, lemmatize)
    resumed.next()
    resumed.return()
    // 断点之前的词形改回旧值：真的接着断点走就碰不到它（从头重走会把它改掉，filled 变 1）。
    index.db.prepare("UPDATE stray_word SET lemma = 'old' WHERE fold = 'constituted'").run()
    assert.deepEqual(fillStrayLemmas(index, lemmatize), { filled: 0 })
    assert.equal(index.db.prepare("SELECT lemma FROM stray_word WHERE fold = 'constituted'").get().lemma, 'old', 'resumes after the cursor')
    index.db.prepare("UPDATE stray_word SET lemma = 'constitution' WHERE fold = 'constituted'").run()
    assert.notEqual(index.meta('stray_classifier_version'), 'stray-0')
    assert.equal(index.meta('stray_relemma_cursor'), null)
    assert.deepEqual(index.db.prepare('SELECT lemma FROM stray_word ORDER BY start_cp').all().map(row => row.lemma), ['solitude', 'solitude', 'revenue', 'stroke', 'constitution'])
    // 补完记下「没有空原形」，之后不再扫；建卷写进空原形时才再查（那时会设上标记）。
    assert.equal(index.meta('stray_lemmas_missing'), '0')
    insert.run(70, 77, 'Revenues', 'revenues', null)
    assert.deepEqual(fillStrayLemmas(index, lemmatize), { filled: 0 }, 'no scan while the mark says nothing is missing')
    index.setMeta('stray_lemmas_missing', '1')
    assert.deepEqual(fillStrayLemmas(index, lemmatize), { filled: 1 })
    assert.equal(index.meta('stray_lemmas_missing'), '0')
    // 服务端用的异步版本和同步版本给出同样的原形。
    const lemmatizeAsync = await createStrayLemmatizerAsync(readMatchEntries(rootDir))
    for (const fold of ['solitudes', 'strokes', 'arranged', 'revenue', 'happily']) assert.equal(lemmatizeAsync(fold), lemmatize(fold))
    index.close()
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
  console.log(`ok extra entries: ${ids.length} from ECDICT, synced by version, stray lemmas filled once`)
}
