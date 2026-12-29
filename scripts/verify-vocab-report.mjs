#!/usr/bin/env node
// 词汇报告（BUB-634）。防住的错误：
// - 完形、语法填空的答案词从位置或义项里漏出来；
// - 软发布卷给了会员，没登录也能看；
// - 待核的词、没判的义项不报数，页面拿半份结果当整份显示；
// - 页面显示待核的篇，报缺的命令和完工单说不缺，或反过来；
// - 判断表里混进考题句子、定义原文或课本释义（仓库是公开的）；
// - 「词表」的超纲词和报告标红的词对不上（同一页两个标签两种说法）；
// - 词条页、点词卡的「超纲」标签和报告的归类对不上；
// - 换对照来源、换释义时动到归类、比例和标色；
// - 判定数据和现算结果不一致（带 --judgments 时逐词对，原料只在项目文件夹里，CI 不跑这一段）。
import assert from 'node:assert/strict'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { parseArgs } from 'node:util'
import { curriculumRelatives, mixedPairs, redOfPlainParts, stems } from './paper-dictionary/vocab-report/red-relatives.mjs'
import { offWordMismatch } from './paper-dictionary/vocab-report/word-list.mjs'
import { localPaper } from './paper-dictionary/dict-update/source.mjs'
import { openOtterIndex } from '../server/paper-dictionary/otterIndex.mjs'
import { createIndexMatcher, indexPaper, readMatchEntries } from '../server/paper-dictionary/otterIndexer.mjs'
import { createOtterInsightRoutes } from '../server/paper-dictionary/otterInsightRoutes.mjs'
import { loadEntryMetaAsync } from '../server/paper-dictionary/otterInsightsEngine.mjs'
import { openOtterDictionary } from '../server/paper-dictionary/otter.mjs'
import { createExtraEntryCards } from '../server/paper-dictionary/extraEntryCards.mjs'
import { LEVELS, levelOf, readCurriculumLevels } from '../server/paper-dictionary/frequency.mjs'
import { CURRICULUM_DERIVED_LIST, CURRICULUM_ROOT_LIST } from '../server/paper-dictionary/otterMatch.mjs'
import { knownTier } from '../shared/paper-dictionary/strayWord.mjs'
import { runStepsSync } from '../server/paper-dictionary/steps.mjs'
import { withPublicationReader } from '../server/paper-canonical/visibility.mjs'
import { reportTexts, vocabGaps } from '../server/paper-dictionary/vocabGaps.mjs'
import { indexSentences } from '../shared/paper-selection/indexSentences.mjs'
import { VOCAB_REFERENCE_FILE, measuredReport, placeInRange, selectReference, vocabReference } from '../server/paper-dictionary/vocabReference.mjs'
import { PENDING_LIMIT, VOCAB_CLASSES, VOCAB_REPORT_DATA_DIR, classifyPassage, countOffWords, createVocabReports, glossItems, passageTextSha, percentages, readJuniorGlosses, wordForm,
  LISTENING_FAMILY, listeningBlocks, offSyllabusLabel, onSyllabus, preloadVocabTableSteps, readVocabReportTables, reportFamilyOf, sentenceSha, sharedVocabTables, vocabLexicon, vocabReportTables, withSenseGlosses } from '../server/paper-dictionary/vocabReport.mjs'

const rootDir = path.resolve(import.meta.dirname, '..')
// 词形表里查不到、但当基础词没错的：according（课标收 according to）、physical（physics 同族，课标收 physical education）、headline（head + line）、Oscar（专名）。
const DASH_TAIL = new Set('a an the and but or so because if though he she it we they you is are was were again not should'.split(' '))
const DASH_HEAD = new Set('the and but though because she he they we'.split(' '))
const REAL_HYPHEN = new Set(['either-or', 'she-wolf', 'thank-you', 'post-it', 'so-so', 'straight-a'])
const BASE_WORDS = new Set(['according', 'physical', 'headline', 'oscar'])
const { values } = parseArgs({ options: { judgments: { type: 'string' } } })
const directory = realpathSync(mkdtempSync(path.join(tmpdir(), 'eqb-vocab-report-')))
const read = name => JSON.parse(readFileSync(path.join(rootDir, VOCAB_REPORT_DATA_DIR, name), 'utf8'))
const files = { words: read('words.json'), passages: read('passages.json'), senses: read('senses.json') }
const tables = readVocabReportTables(rootDir)
const juniorGlosses = readJuniorGlosses(rootDir)
// 题干、选项里的词：表里归在课标内的不进「词表」的超纲词；红词、没判过的照旧。
assert.deepEqual(['scholar', 'Evolution', 'evolved', 'rotted', 'zzz'].map(word => onSyllabus(tables, word)), [true, true, true, false, false])
const lexicon = (await loadEntryMetaAsync(rootDir)).vocabWords()

try {
  // ---- 1. 判断表：只有允许的字段和内容 ----
  const HAN = /[\u4e00-\u9fff]/u
  const SHA = /^[0-9a-f]{12}$/u
  const KINDS = new Set(['number', 'pinyin', 'listed', 'variant', 'abbreviation', 'interjection', 'listed-derived', 'only-3100', 'derived', 'off', 'split'])
  for (const [name, file] of Object.entries(files)) assert(!HAN.test(JSON.stringify(file)), `${name}.json 里不能有中文（释义、注释原文）`)
  assert.deepEqual(Object.keys(files.words).sort(), ['schema', 'words'])
  for (const [form, row] of Object.entries(files.words.words)) {
    assert(/^[a-zà-ÿ’.-]{1,40}$/u.test(form) && KINDS.has(row[0]) && row.length <= 2, form)
    assert((row[1] ?? '').split(' + ').every(part => /^-?[A-Za-zà-ÿ’. -]{0,24}$/u.test(part)), `${form} 的基础词只能是词：${row[1]}`)
  }
  // 「超纲」标签（词条页、点词卡）和报告的归类两头对：归成超纲的都有，归成别类的都没有。
  {
    const data = name => path.join(rootDir, 'server/paper-dictionary/otter-data', name)
    const json = file => JSON.parse(readFileSync(file, 'utf8'))
    const formal = readdirSync(data('entries')).filter(name => name.endsWith('.json')).map(name => json(path.join(data('entries'), name))).filter(entry => entry.kind !== 'phrase')
    const doc = json(data('extra-entries.json'))
    const cards = createExtraEntryCards({ doc, lemmas: {} })
    const extra = Object.keys(doc.entries).map(id => cards.entryById(id)).filter(Boolean)
    // 词条自己超纲，只是和课标词的变形、缩写同形（毛毡 felt、锯 saw、横档 rung）：标签跟词条自己走。
    const SAME_SPELLING = new Set(['w:felt', 'w:rung', 'w:saw', 'w:smelt', 'w:spoke', 'w:dove', 'x:doves', 'x:tights', 'x:wed', 'x:mar'])
    const wrong = []
    const unjudged = { formal: 0, extra: 0 }
    for (const [kind, entries] of Object.entries({ formal, extra })) {
      for (const entry of entries) {
        if (entry.properName) { assert.equal(offSyllabusLabel(tables, entry), false, entry.entryId); continue }
        const label = offSyllabusLabel(tables, entry)
        const { tokens } = classifyPassage(entry.headword, { family: 'reading-a', judgment: { textSha: passageTextSha(entry.headword) }, lexicon, tables })
        const classes = new Set(tokens.map(token => token.class))
        if (classes.has('pending')) { if (label) unjudged[kind]++; continue }
        if (label !== (classes.has('off') || SAME_SPELLING.has(entry.entryId))) wrong.push(`${entry.entryId} ${label ? '多' : '缺'}`)
      }
    }
    assert.deepEqual(wrong, [], '「超纲」标签和词汇报告的归类不一致')
    // 报告还没归类、标签仍看 indexTier 的词条：只许减。新词条先在判断表里归类。
    assert(unjudged.formal <= 498 && unjudged.extra <= 6467, `没归类的词条变多了：${JSON.stringify(unjudged)}`)
    // 看板分档、词条页标签、报告归类三处对得上：标签由上面和报告对过，看板的「超纲」档就是有标签的那些。
    const levels = readCurriculumLevels(rootDir)
    const total = {}
    const unmarked = [] // 在 3000 里、附录却没标层级的
    for (const entry of formal) {
      const level = levelOf(entry, levels, tables)
      total[level] = (total[level] ?? 0) + 1
      assert.equal(level === 'beyond', offSyllabusLabel(tables, entry), `${entry.entryId} 看板在 ${level} 档，和标签不一致`)
      // 看板从词典底座读，那边只存了 lists 和两个标记，分出来的档要一样。
      const stored = [...entry.lists ?? [], ...entry.curriculumRoot ? [CURRICULUM_ROOT_LIST] : [], ...knownTier(entry) ? [CURRICULUM_DERIVED_LIST] : []]
      assert.equal(levelOf({ headword: entry.headword, kind: entry.kind, lists: stored }, levels, tables), level, `${entry.entryId} 两条读法分的档不一样`)
      const judged = tables.words.get(wordForm(entry.headword))?.[0]
      if (level === 'lateDerived') assert.equal(judged, 'only-3100', entry.entryId)
      if (level === 'derived') assert([undefined, 'derived', 'listed-derived'].includes(judged), `${entry.entryId} 报告归成 ${judged}，看板写课标派生词`)
      assert(LEVELS.includes(level), entry.entryId)
      const tagged = levels.get(entry.headword.toLowerCase())
      if (['required', 'elective'].includes(level)) assert.equal(tagged, level, `${entry.entryId} 课标附录没标 ${level}`)
      if (level === 'initial') assert(tagged === 'initial' || entry.yiwuLists?.length, `${entry.entryId} 附录和义教课标都没标初中`)
      if (!tagged && entry.yiwuLists?.length && entry.lists?.length) assert.equal(level, 'initial', `${entry.entryId} 义教课标有，在 words.json 写 ["listed","junior"]`)
      if (level === 'late') assert(entry.lists.includes('3100') && !entry.lists.includes('3000'), entry.entryId)
      if (level === 'other' && entry.lists?.includes('3000')) unmarked.push(entry.headword)
    }
    assert(unmarked.length <= 12, `附录没标层级的 3000 词变多了：${unmarked.join(' ')}`)
    assert.equal(Object.values(total).reduce((sum, n) => sum + n, 0), formal.length)
    for (const [headword, indexTier, want] of [['beggar', 'derived', 'beyond'], ['academy', 'offSyllabus', 'derived'], ['controversy', 'offSyllabus', 'lateDerived'], ['oh', 'offSyllabus', 'other']]) {
      assert.equal(levelOf({ headword, kind: 'word', indexTier }, levels, tables), want, headword)
    }
    console.log(`ok 看板分档和标签、报告一致：${JSON.stringify(total)}`)
    const byId = new Map(formal.map(entry => [entry.entryId, entry]))
    for (const [id, surface, want] of [['w:beggar', null, true], ['w:rebound', null, true], ['w:unwind', null, true], ['w:academy', null, false], ['w:bacterial', null, false],
      ['w:oh', null, false], ['w:etc', null, false], ['w:hutong', null, false], ['w:strike', 'stroke', false], ['w:beggar', 'beggars', true]]) {
      assert.equal(offSyllabusLabel(tables, byId.get(id), surface), want, `${id} ${surface ?? ''}`)
    }
    assert.equal(offSyllabusLabel({ words: new Map() }, byId.get('w:academy')), true, '没有判断表时照 indexTier')
    console.log(`ok 「超纲」标签和报告一致：${formal.length + extra.length} 个词条，没归类的 ${unjudged.formal + unjudged.extra} 个`)
  }
  assert.deepEqual(Object.keys(files.passages).sort(), ['passages', 'schema'])
  const FIELDS = new Set(['textSha', 'names', 'noted', 'glossed', 'defined', 'asked', 'pinyin', 'at'])
  const short = (text, words) => text.length <= 80 && text.trim().split(/\s+/u).length <= words
  for (const [key, item] of Object.entries(files.passages.passages)) {
    assert(/^paper-[a-z0-9-]+:[a-z-]+$/u.test(key) && (key.endsWith(`:${LISTENING_FAMILY}`) || reportFamilyOf(key)) && Object.keys(item).every(field => FIELDS.has(field)), key)
    assert(SHA.test(item.textSha), key)
    for (const name of item.names ?? []) assert(short(name, 12), `${key} 的专名太长，像句子：${name}`)
    for (const form of [...item.noted ?? [], ...item.pinyin ?? [], ...Object.keys(item.defined ?? {})]) assert(/^[a-zà-ÿ’-]+$/u.test(form), `${key} ${form}`)
    for (const phrase of item.asked ?? []) assert(short(phrase, 6), `${key} 猜词题只记考的词：${phrase}`)
    for (const phrase of item.glossed ?? []) assert(short(phrase, 6) && /[\s-]/u.test(phrase), `${key} 注释管到的词组：${phrase}`)
    for (const value of Object.values(item.defined ?? {})) assert(SHA.test(value), `${key} 的定义句只存摘要`)
    for (const [surface, sentence, nth, cls] of item.at ?? []) assert(short(surface, 1) && SHA.test(sentence) && Number.isInteger(nth) && (cls === 'excluded' || VOCAB_CLASSES.includes(cls)), key)
  }
  assert.deepEqual(Object.keys(files.senses).sort(), ['judged', 'schema', 'sources', 'unfamiliar'])
  const SENSE = /^[wp]:[a-z0-9'’.-]+#s[a-z0-9-]+$/u
  for (const [id, item] of Object.entries(files.senses.unfamiliar)) {
    assert(SENSE.test(id) && files.senses.sources.includes(item.by) && Object.keys(item).every(field => ['by', 'headword', 'taught'].includes(field)), id)
    assert(item.headword === undefined || /^[a-z’' -]{1,30}$/u.test(item.headword), id)
    // 初中按词条编号查词表，高中按词头查单元包，都没有的才指向词典义项；课本释义本身不进这张表。
    if (item.by === 'pep-junior-old') assert(juniorGlosses.get(id.split('#')[0])?.length && !item.taught, `${id} 初中旧版没收`)
    else if (item.by === 'pep-senior-2019') assert(item.headword && !item.taught, id)
    else assert(item.taught.length > 0 && item.taught.every(sense => SENSE.test(sense)) && !juniorGlosses.has(id.split('#')[0]), `${id} 课本收了就不用词典释义`)
    assert(!(files.senses.judged[id.split('#')[0]] ?? []).includes(id.split('#')[1]), `${id} 同时记了算和不算`)
  }
  console.log(`ok 判断表：${Object.keys(files.words.words).length} 个词形、${Object.keys(files.passages.passages).length} 篇、${Object.keys(files.senses.unfamiliar).length} 个生义，没有句子、定义原文和释义`)

  // 义项撤下、搬到别的词条后，判过的跟过去（paint 的「画作」→ painting），课本释义仍按原来的词查。
  {
    const senses = { sources: [], unfamiliar: { 'w:a#s1': { by: 'pep-junior-old' }, 'w:c#s1': { by: 'dictionary', taught: ['w:a#s2', 'w:c#s2'] } }, judged: { 'w:a': ['s2', 's3', 's4'], 'w:d': ['s1'] } }
    const moved = vocabReportTables({ words: { words: {} }, passages: {}, senses, moves: { 'w:a#s1': 'w:b#s1', 'w:a#s2': 'w:b#s1', 'w:a#s3': 'w:b#s2', 'w:a#s4': null, 'w:x#s1': 'w:d#s1' } })
    assert.deepEqual([moved.judged.get('w:b#s1'), moved.judged.get('w:b#s2'), moved.judged.get('w:b#s3'), moved.judged.get('w:d#s1')], [true, false, undefined, false])
    assert.deepEqual([moved.unfamiliar['w:b#s1'], moved.unfamiliar['w:c#s1'].taught], [{ by: 'pep-junior-old', from: 'w:a' }, ['w:b#s1', 'w:c#s2']])
    // 真表里搬走的义项，判过的在新编号上都查得到。
    const { moves } = JSON.parse(readFileSync(path.join(rootDir, 'server/paper-dictionary/otter-data/sense-moves.json'), 'utf8'))
    for (const [from, to] of Object.entries(moves)) if (to && tables.judged.has(from)) assert(tables.judged.has(to), `${from} 判过，搬到 ${to} 后查不到`)
    assert.equal(tables.judged.get('w:painting#s1'), false)
  }

  // 红词固定检查：拆得到课标词头的，每个都要有理由；理由对不上现在拆出来的也报错。派生词的基础词要真是基础词。
  const checked = JSON.parse(readFileSync(path.join(rootDir, 'scripts/paper-dictionary/vocab-report/red-reasons.json'), 'utf8'))
  // 词典里算已知的也要查：课标只收了派生词的词根（curriculumRoot，locate ← location）、课标词的派生词（indexTier derived）。
  const taggedHead = new Map([...readMatchEntries(rootDir).values()].filter(entry => entry.kind === 'word' && (entry.curriculumRoot || entry.indexTier === 'derived'))
    .flatMap(entry => [entry.headword, ...entry.variants ?? [], ...(entry.forms ?? []).map(form => form.form ?? form)].map(form => [String(form).toLowerCase(), entry.headword])))
  const headOf = form => lexicon.best(form) < 9 ? lexicon.headwordAt(form, lexicon.best(form)) : taggedHead.get(form) ?? null
  assert.deepEqual(['locate', 'governs', 'location', 'quoll'].map(headOf), ['locate', 'govern', 'location', null])
  const wanted = {}
  for (const [form, row] of Object.entries(files.words.words)) {
    // you’re、can’t 这类缩合词由归类规则自己拆，写进词表会把真题里的也改掉。
    assert(!/(n['’]t|['’](re|ll|ve|d))$/.test(form), `${form} 是缩合词，不要写进词表`)
    if (row[0] === 'off') { const heads = [...new Set([...curriculumRelatives(form, headOf), ...taggedHead.has(form) ? [taggedHead.get(form)] : []])].sort(); if (heads.length) wanted[form] = heads }
    if (row[0] === 'only-3100' && row[1]) assert.equal(Math.max(...row[1].toLowerCase().split(' + ').map(part => lexicon.best(part))), 2, `${form} 标黄，基础词 ${row[1]} 要只在 3100`)
    if (form.includes('-')) {
      const parts = form.split('-')
      // 破折号没拆开：连字符一头是冠词、连词、代词的，要记成 split（either-or、she-wolf 是真词）。
      assert(row[0] === 'split' || REAL_HYPHEN.has(form) || !(DASH_TAIL.has(parts.at(-1)) || DASH_HEAD.has(parts[0])), `${form} 像是破折号没拆开`)
      // left、less、most 自己就是课标词，基础词不能写成 leave、few、many。found 两种都可能（newly-found 是 find），由人判。
      const bases = row[0] === 'derived' ? row[1].split(' + ').map(item => item.trim().toLowerCase()) : []
      if (bases.length === parts.length) parts.forEach((part, at) => {
        const own = lexicon.best(part) < 2 && lexicon.headwordAt(part, lexicon.best(part)) === part
        assert(!own || bases[at].slice(0, 2) === part.slice(0, 2) && !(part.length === 4 && bases[at] === 'leave') || ['hi', 'post'].includes(part) || (part === 'found' && bases[at] === 'find'), `${form} 的 ${part} 本身是课标词，基础词写成了 ${bases[at]}`)
      })
    }
    if (row[0] !== 'derived') continue
    for (const part of row[1].split('+').map(item => item.trim().toLowerCase())) {
      if (/^-|-$/u.test(part)) continue
      assert(lexicon.best(part) < 2 || lexicon.derivedFrom(part) || ['derived', 'listed-derived', 'listed'].includes(files.words.words[part]?.[0]) || BASE_WORDS.has(part),
        `${form} 的基础词 ${part} 不在 3000 和义教课标里`)
    }
  }
  const given = Object.fromEntries(Object.entries(checked.words).map(([form, codes]) => {
    assert(Object.keys(codes).every(code => checked.reasons[code]), form)
    return [form, Object.values(codes).flat().sort()]
  }))
  for (const [form, heads] of Object.entries(wanted)) assert.deepEqual(given[form], heads, `红词 ${form} 拆得到 ${heads.join('、')}：改判派生或标黄，或在 red-reasons.json 写明为什么不算`)
  assert.deepEqual(Object.keys(given).filter(form => !wanted[form]), [], '红词理由表里有不再需要的词')
  const probe = { mystery: 'mystery', gene: 'gene', driven: 'drive', cautious: 'cautious', craft: 'craft', stage: 'stage' }
  for (const [form, head] of [['mysterious', 'mystery'], ['gene-driven', 'gene'], ['cautions', 'cautious'], ['stagecraft', 'stage'], ['craftsmanship', 'craft']]) {
    assert(curriculumRelatives(form, item => probe[item] ?? null).includes(head), `${form} 要查得到 ${head}`)
  }
  console.log(`ok 红词：${Object.values(files.words.words).filter(row => row[0] === 'off').length} 个都拆过，${Object.keys(wanted).length} 个拆得到课标词头，都写了理由`)

  // 同一个词的不同词形、连字符词和它的各部分，归类要对得上；真对不上的写明理由。
  const table = files.words.words
  assert.deepEqual(mixedPairs({ parrots: ['off'], parrot: ['derived', 'x'], tapped: ['off'], tapper: ['derived', 'x'], textual: ['off'], text: ['derived', 'x'] }), ['parrots/parrot', 'tapped/tapper'])
  assert.deepEqual(mixedPairs(table).filter(pair => !checked.reasons[checked.mixed[pair]]), [], '这几对只差词尾，一个标红一个派生：改成一样，或在 red-reasons.json 的 mixed 写明理由')
  assert.deepEqual(Object.keys(checked.mixed).filter(pair => !mixedPairs(table).includes(pair)), [], 'mixed 里有不再需要的词对')
  const isPlain = part => table[part] ? !['off', 'only-3100'].includes(table[part][0]) : lexicon.best(part) < 2 || Boolean(lexicon.derivedFrom(part))
  assert.deepEqual(redOfPlainParts({ 'pre-set': ['off'], 'set-parrot': ['off'], 'pre-made': ['derived', 'make'] }, part => part === 'set'), ['pre-set'])
  assert.deepEqual(redOfPlainParts(table, isPlain).filter(form => !checked.words[form]), [], '连字符词的各部分都不标色，整体却标红：改判派生，或在 red-reasons.json 写明理由')
  console.log(`ok 归类一致：只差词尾的红词和派生词 ${Object.keys(checked.mixed).length} 对写了理由，连字符词和各部分对得上`)

  // 超纲词按家数个数：表里第二格就是 off-families.json 的那一家；拼写上差一步的两个红词，要么同一家，要么写进 apart。
  const kin = JSON.parse(readFileSync(new URL('./paper-dictionary/vocab-report/off-families.json', import.meta.url), 'utf8'))
  const red = new Map(Object.entries(files.words.words).filter(([, row]) => row[0] === 'off').map(([form, row]) => [form, row[1] ?? form]))
  const familyOf = new Map()
  for (const [head, forms] of Object.entries(kin.families)) for (const form of [head, ...forms]) {
    assert(red.has(form) || form === head, `off-families.json 的 ${form} 不是红词`)
    assert(!familyOf.has(form), `${form} 写进了两家`)
    familyOf.set(form, head)
  }
  for (const [form, head] of red) assert.equal(head, familyOf.get(form) ?? form, `${form} 的家和 off-families.json 对不上，重新跑 build-tables.mjs`)
  const pairOf = (one, other) => [red.get(one) ?? one, red.get(other) ?? other].sort().join('/')
  const apart = new Set(kin.apart.map(pair => pairOf(...pair.split('/'))))
  const unsettled = [...red.keys()].flatMap(form => [...stems(form)].filter(other => red.has(other) && red.get(other) !== red.get(form) && !apart.has(pairOf(form, other))).map(other => [form, other].sort().join('/')))
  assert.deepEqual([...new Set(unsettled)], [], '这几对红词拼写像一家：是一家就写进 off-families.json 的 families，不是就写进 apart')
  // 连字符词里有红词的、去掉连字符写法一样的，也要写进两边之一。
  const settled = (one, other) => red.get(one) === red.get(other) || apart.has(pairOf(one, other))
  const hyphened = [...red.keys()].filter(form => form.includes('-')).flatMap(form => form.split('-').filter(part => red.has(part) && !settled(form, part)).map(part => `${part}/${form}`))
  assert.deepEqual(hyphened, [], '连字符词里有另一个红词：是一家就写进 families，不是就写进 apart')
  const plain = Map.groupBy(red.keys(), form => form.replaceAll('-', ''))
  assert.deepEqual([...plain.values()].filter(([first, ...rest]) => rest.some(form => !settled(first, form))), [], '只差连字符的两种写法')
  const off = (form, head) => ({ class: 'off', form, ...(head ? { kin: head } : {}) })
  assert.equal(countOffWords([off('parrot', 'parrot'), off('parrots', 'parrot'), off('parrot', 'parrot'), off('beak'), off('beak'), { class: 'senior', form: 'kiosk' }]), 2)
  console.log(`ok 超纲词计数：${red.size} 个红词并成 ${new Set(red.values()).size} 家`)

  // ---- 2. 归类规则（自己写的句子） ----
  const entry = (headword, more = {}) => ({ entryId: `w:${headword}`, kind: 'word', headword, variants: [], lists: ['3000'], yiwuLists: [], forms: [], ...more })
  const small = vocabLexicon([
    ...['the', 'a', 'is', 'he', 'saw', 'on', 'said', 'to', 'and', 'called', 'was', 'rose', 'bill'].map(word => entry(word, { yiwuLists: ['yw2022-3'] })),
    entry('restore', { forms: ['restored'] }), entry('restoration', { lists: [], indexTier: 'derived', parts: ['w:restore'] }),
    entry('kiosk', { lists: ['3100'] }), entry('kiosky', { lists: [], indexTier: 'derived', parts: ['w:kiosk'] }), entry('vendor', { lists: ['3100'] }),
    entry('loner', { lists: [], indexTier: 'derived', parts: ['w:missing'] }),
  ])
  const passage = 'He restored the kiosk (售货亭). The restoration was on a vendor.\nThe quoll is a zibble, and he saw Marvo and Rose. The bill rose. Bill said a grue is called a frob.'
  const smallTables = { words: new Map([['zibble', ['off']], ['vendor', ['only-3100']], ['frob', ['off']]]), judged: new Map(), unfamiliar: {}, passages: {} }
  const judgment = { textSha: passageTextSha(passage), names: ['Marvo', 'Rose'], asked: ['zibble'], defined: { grue: sentenceSha('Bill said a grue is called a frob.') },
    at: [['Bill', sentenceSha('Bill said a grue is called a frob.'), 0, 'excluded', 'name']] }
  const run = (text, judged, table = smallTables) => {
    const lowercased = new Set(text.match(/\b[a-z]+\b/gu))
    const { tokens, ...rest } = classifyPassage(text, { family: 'reading-c', judgment: judged, lexicon: small, tables: table, lowercased })
    return { ...rest, of: form => tokens.filter(token => token.form === form).map(token => `${token.class}/${token.why}${token.colour ? `/${token.colour}` : ''}`), tokens }
  }
  const reviewed = run(passage, judgment)
  assert.deepEqual(reviewed.of('restored'), ['senior/list'])
  assert.deepEqual(reviewed.of('restoration'), ['derived/entry'])
  assert.deepEqual(reviewed.of('kiosk'), ['senior/only-3100-noted'], '只在 3100、本篇有注释的不标黄')
  assert.deepEqual(reviewed.of('vendor'), ['senior/only-3100/yellow'])
  {
    // 只在 3100 的词按让它标黄的那个 3100 词算一家：变形归词头，派生、合成归来源；来源里不止一个 3100 词的自己算一个。
    const late = vocabLexicon([entry('scale', { lists: ['3100'], forms: ['scales', 'scaling'] }), entry('shell', { lists: ['3100'], forms: ['shells'] }), entry('fish')])
    const words = new Map([...['scale', 'scales', 'scaling', 'shell'].map(form => [form, ['only-3100']]), ['small-scale', ['only-3100', 'scale']], ['shellfish', ['only-3100', 'shell + fish']], ['shellscale', ['only-3100', 'shell + scale']]])
    const { tokens } = classifyPassage('Scaling scales small-scale shellfish shell shellscale.', { family: 'reading-c', judgment: null, lexicon: late, tables: { ...smallTables, words } })
    assert.deepEqual(tokens.map(token => `${token.kin}/${token.colour}`), ['scale', 'scale', 'scale', 'shell', 'shell', 'shellscale'].map(head => `${head}/yellow`))
  }
  {
    // 注释管一个词组时，词组里的词都算有注释；没判过管到哪，只算紧挨着的那个；正文里没有这条注释了就不算。
    const note = 'The frob vendor (小贩) was on a frob.'
    const judged = { textSha: passageTextSha(note), glossed: ['frob vendor'] }
    assert.deepEqual(run(note, { textSha: passageTextSha(note) }).of('frob'), ['off/off/red', 'off/off/red'])
    assert.deepEqual([run(note, judged).of('frob'), run(note, judged).of('vendor')], [['explained/noted', 'explained/noted'], ['senior/only-3100-noted']])
    assert.deepEqual(run(note.replace(' (小贩)', ''), judged).of('frob'), ['off/off/red', 'off/off/red'])
  }
  assert.deepEqual(reviewed.of('zibble'), ['excluded/asked'], '猜词题考的词不算超纲')
  assert.deepEqual(reviewed.of('frob'), ['off/off/red'])
  assert.deepEqual(reviewed.of('quoll'), ['pending/unjudged'])
  assert.deepEqual(reviewed.of('grue'), ['explained/defined'])
  assert.deepEqual(reviewed.of('rose'), ['excluded/name', 'junior/list'], '同一写法大小写分开认')
  assert.deepEqual(run('He saw Marvo a day ago. Marvo’s day.', { textSha: 'x', names: ['Marvo'] }).of('a'), ['junior/list'], '专名后面的 a 是另一个词')
  assert.deepEqual(run('Marvo’s day.', { textSha: 'x', names: ['Marvo'] }).of('marvo'), ['excluded/name'], '专名的所有格也算专名')
  const van = { ...smallTables, words: new Map([...smallTables.words, ['van', ['off']]]) }
  assert.deepEqual(run('Rose van Marvo saw a van. He saw van Marvo’s bill on the van.', { textSha: 'x', names: ['Marvo', 'Rose'] }, van).of('van'),
    ['excluded/name', 'off/off/red', 'excluded/name', 'off/off/red'], '人名里小写的 van 跟着人名算，车照判')
  assert.deepEqual(run('He saw the van Marvo restored.', { textSha: 'x', names: ['Marvo'] }, van).of('van'), ['off/off/red'], '本篇没有全名时不猜')
  const fig = { ...smallTables, words: new Map([...smallTables.words, ['fig', ['off']]]) }
  assert.deepEqual(run('He saw Fig. 1 and fig.2. He saw a fig. The fig was on the bill.', { textSha: 'x' }, fig).of('fig'),
    ['excluded/abbreviation', 'excluded/abbreviation', 'off/off/red', 'off/off/red'], '图的编号是缩写，无花果照判')
  assert.deepEqual(reviewed.of('bill'), ['junior/list', 'excluded/name'], '同一写法按那一句的第几次单独定')
  for (const token of reviewed.tokens) assert.equal(passage.slice(token.start, token.end).toLowerCase(), token.form)
  assert.deepEqual(run(passage, { ...judgment, asked: ['vendor'] }).of('vendor'), ['excluded/asked'], '猜词题考的词也不标黄')
  // 只在 3100 的词不能当派生的基础词；拆不到底的派生词条也不算。
  assert.equal(small.derivedFrom('kiosky'), null)
  assert.equal(small.derivedFrom('loner'), null)
  // 返修改了写明意思的那一句：退回待核；没改到的判断照用。
  const revised = run(passage.replace('is called a frob', 'means a frob'), judgment)
  assert.equal(revised.changed, true)
  assert.deepEqual(revised.of('grue'), ['pending/definition-changed'])
  assert.deepEqual(revised.of('zibble'), ['excluded/asked'])
  assert.deepEqual(run(passage.replace('Bill said a grue is called', 'Bill said – a grue is called'), judgment).of('grue'), ['explained/defined'], '那一句只改了标点，判断照用')
  assert.deepEqual(run('He saw Marvo and Rose.', { textSha: 'old', names: ['Marvo'] }).of('rose'), ['pending/name-or-word'], '返修新加的人名不直接当课标词')
  assert.deepEqual(run('He saw biopsies (活检). A biopsy is a quoll.', null).of('biopsy'), ['explained/noted'], '词典没有的词，注释管到单复数')
  // 没人核过的篇：大写词不自动算专名，都留待核。
  const fresh = run('He saw Marvo and Rose. Quoll was on the kiosk.\nHe said NASA called.', null)
  assert.deepEqual(fresh.of('marvo'), ['pending/unjudged'])
  assert.deepEqual(fresh.of('rose'), ['pending/name-or-word'])
  assert.deepEqual(fresh.of('quoll'), ['pending/unjudged'])
  assert.deepEqual(fresh.of('nasa'), ['pending/unjudged'])
  assert.equal(passageTextSha('He was __56__ (restore) on 1.'), passageTextSha('He was ____ on 2.'), '题号和提示词不算正文')
  assert.notEqual(passageTextSha('He was on.'), passageTextSha('He is on.'))
  for (const counts of [{ junior: 1, senior: 1, derived: 1 }, { junior: 997, off: 1, pending: 1, explained: 2 }, { off: 7 }]) {
    assert.equal(Math.round(Object.values(percentages(counts)).reduce((sum, value) => sum + value, 0) * 10), 1000)
  }
  assert.deepEqual(glossItems('n. 甲（乙；丙）；丁；vt. 使……戊（abc）'), ['甲（乙；丙）', '丁', '使……戊'])
  assert.deepEqual(['g:reading.a', 'g:language.cloze', 'g:language.grammar-fill', 'g:reading.seven-choices', 'g:writing-application'].map(reportFamilyOf),
    ['reading-a', 'cloze', 'grammar-fill', 'seven-choices', null])
  console.log('ok 归类规则：课标、派生、注释、定义、猜词题、专名、按位置的例外、返修退回待核、六类合计 100%')

  // ---- 3. 真卷进真索引：答案隔离、待核计数、可见范围 ----
  const papers = ['paper-2022-i', 'paper-2025-ii'].map(id => ({ id, dir: path.join(rootDir, 'test-fixtures/retired-paper-assets', id, 'latest') }))
  const entries = readMatchEntries(rootDir)
  const match = createIndexMatcher(entries)
  const build = (name, { answers = true, edit = null } = {}) => {
    const index = openOtterIndex({ filePath: path.join(directory, name) })
    index.syncEntries(entries)
    index.setMeta('index_enabled', '1')
    for (const { id, dir } of papers) {
      const paper = localPaper(dir)
      const key = JSON.parse(readFileSync(path.join(dir, 'answer-key.json'), 'utf8')).answers
      // 这批旧样卷的篇编号是 group-2022-i-reading-a，换成线上现在的写法。
      for (const group of paper.groups) group.groupId = group.groupId.replace(/^group-(\d{4}-[a-z]+)-/u, 'group:paper-$1:')
      for (const group of paper.groups) for (const question of group.questions) question.answer = answers ? key[question.questionId]?.answer ?? null : null
      edit?.(paper)
      indexPaper(index, { ...paper, versionName: 'v1', publicationDigest: `sha256:${id}`, visibility: id === 'paper-2022-i' ? 'staff' : 'public', tier: 'gaokao', year: 2025 },
        { match, matcherVersion: 'test', recompute: false })
    }
    return index
  }
  const index = build('with-answers.sqlite')
  const db = index.db
  // 借用仓库里这两份卷的判断（同一份真题，编号不同）。
  const borrowed = Object.fromEntries(Object.entries(files.passages.passages).flatMap(([key, item]) => {
    const [paper, family] = key.split(':')
    return ['2022-i', '2025-ii'].includes(paper.replace('paper-gaokao-', '')) ? [[`${paper.replace('gaokao-', '')}:${family}`, item]] : []
  }))
  assert(Object.keys(borrowed).length >= 14, '两份真题的判断都在表里')
  const local = vocabReportTables({ ...files, passages: { passages: borrowed } })
  const reportOf = (target, paperId, more = {}) => runStepsSync(createVocabReports({ rootDir, tables: more.tables ?? local })
    .steps(target, { paperId, version: 'v1', viewer: { staff: true }, lexicon, ...more }))
  const target = Object.keys(files.senses.unfamiliar).find(id => files.senses.unfamiliar[id].by === 'dictionary')
  // 把完形选项、语法填空答案、题干的每一行都挂上生义，再把一行答案混到正文块上：都不许出来。
  const outside = db.prepare("UPDATE occurrence SET sense_id = ?, entry_id = ?, ambiguous = 0 WHERE role <> 'passage'").run(target, target.split('#')[0]).changes
  assert(outside > 200, `选项、答案行 ${outside}`)
  const clozeBlock = db.prepare("SELECT * FROM block WHERE paper_id = 'paper-2025-ii' AND block_kind = 'paragraph' AND group_type = 'cloze' AND text LIKE '%\\_%' ESCAPE '\\' ORDER BY ordinal LIMIT 1").get()
  assert(clozeBlock, '真的完形题，正文带空')
  db.prepare(`INSERT INTO occurrence (paper_id, block_key, group_id, group_type, ordinal, sentence, sentence_start, start_cp, end_cp, surface, entry_id, sense_id, role)
    VALUES (?, ?, ?, 'cloze', ?, 1, 0, 0, 4, 'x', ?, ?, 'answer')`).run('paper-2025-ii', clozeBlock.block_key, clozeBlock.group_id, clozeBlock.ordinal, target.split('#')[0], target)
  const report = reportOf(index, 'paper-2025-ii')
  assert(report.passages.some(item => item.groupId.includes('cloze')) && report.passages.some(item => item.groupId.includes('grammar')))
  assert(!report.passages.some(item => /listening|application|error/u.test(item.groupId)))
  assert.equal(report.passages.flatMap(item => item.senses).filter(sense => sense.senseId === target).length, 0, '答案、选项行的义项不返回')
  const textOf = new Map(db.prepare("SELECT paragraph_id, text, block_hash FROM block WHERE paper_id = 'paper-2025-ii' AND block_kind = 'paragraph'").all().map(row => [row.paragraph_id, row]))
  for (const item of report.passages) {
    for (const block of item.blocks) assert.equal(textOf.get(block.paragraphId)?.block_hash, block.blockHash)
    for (const spot of [...item.tokens, ...item.senses]) {
      const text = [...textOf.get(item.blocks[spot.block].paragraphId).text].slice(spot.start, spot.end).join('')
      assert(/^[A-Za-zÀ-ÿ][A-Za-zÀ-ÿ'’.-]*$/u.test(text), `位置落在正文的一个词上：${text}`)
      assert.equal(spot.word, text, '带上原词')
      assert(Number.isInteger(spot.nth), `${text} 数得出是第几个`)
    }
    assert.equal(Math.round(VOCAB_CLASSES.reduce((sum, name) => sum + item.stat.pct[name], 0) * 10), 1000)
    assert.equal(item.stat.pendingWords, item.tokens.filter(token => token.class === 'pending').length)
  }
  // ---- 听力单独一项（BUB-776）：夹具卷没有听力，加几块编的 ----
  {
    assert.equal(report.listening, undefined, '没有听力的卷不给这一项')
    const group = 'group:paper-2025-ii:listening.long-form'
    const add = db.prepare(`INSERT INTO block (paper_id, block_key, ordinal, group_id, group_type, block_kind, locator, paragraph_id, question_id, option_label, source_sentence_id, text, block_hash)
      VALUES ('paper-2025-ii', ?, ?, ?, 'listening', ?, 'x', ?, ?, ?, ?, ?, 'sha')`)
    const rows = [['question', null, 'question:paper-2025-ii:listening:21', null, null, 'What did Zorblat leave on the flimzo?'], ['option', null, 'question:paper-2025-ii:listening:21', 'B', null, 'A small flimzo.'],
      ['transcript', 'text-6', null, null, 's1', 'Zorblat left it on the flimzo.'], ['transcript', 'text-6', null, null, 's2', 'The flimzo was old, but the flimzo was clean.'], ['answer', null, 'question:paper-2025-ii:listening:21', null, null, 'flimzo']]
    rows.forEach(([kind, paragraph, question, option, sentence, text], at) => add.run(`heard-${at}`, 9000 + at, group, kind, paragraph, question, option, sentence, text))
    const partial = { status: 'partial', blocks: [], tokens: [], senses: [] }
    const { listening: unjudged, ...before } = reportOf(index, 'paper-2025-ii')
    assert.deepEqual(unjudged, partial, '没判过的卷只说没判完')
    const { listening: none, ...bareReport } = { ...report, listening: null }
    assert.deepEqual([none, before], [null, bareReport], '听力不进整卷个数、句长、比较和篇目')
    const text = rows.slice(0, 4).map(row => row[5]).join('\n')
    assert.equal(listeningBlocks(db, 'paper-2025-ii').map(row => row.text).join('\n'), text, '题干、选项、录音稿都有，没有答案')
    const judgedWith = textSha => {
      const made = vocabReportTables({ ...files, passages: { passages: { ...borrowed, 'paper-2025-ii:listening': { textSha, names: ['Zorblat'] } } } })
      made.words.set('flimzo', ['off'])
      return made
    }
    // 录音稿第一句里那一处判过本文义：跟着这个词返回，别处不带。
    db.prepare(`INSERT INTO occurrence (paper_id, block_key, group_id, group_type, ordinal, sentence, sentence_start, start_cp, end_cp, surface, entry_id, sense_id, role)
      VALUES ('paper-2025-ii', 'heard-2', ?, 'listening', 9002, 1, 0, 23, 29, 'flimzo', ?, ?, 'transcript')`).run(group, target.split('#')[0], target)
    const { listening, ...rest } = reportOf(index, 'paper-2025-ii', { tables: judgedWith(passageTextSha(text)) })
    assert.deepEqual(rest.passages, report.passages, '判了听力，别的篇一字不差')
    assert.deepEqual([rest.paper, rest.compare], [report.paper, report.compare])
    assert.equal(listening.status, 'ready')
    assert.deepEqual(listening.blocks, [{ groupId: group, question: 21 }, { groupId: group, question: 21, option: 'B' }, { groupId: group, segmentId: 'text-6', sentenceId: 's1' }, { groupId: group, segmentId: 'text-6', sentenceId: 's2' }])
    assert.deepEqual(listening.tokens.map(({ block, word, nth, colour }) => [block, word, nth, colour]), [[0, 'flimzo', 0, 'red'], [1, 'flimzo', 0, 'red'], [2, 'flimzo', 0, 'red'], [3, 'flimzo', 0, 'red'], [3, 'flimzo', 1, 'red']], '只给上色的词，左右都有')
    assert.deepEqual(listening.tokens.map(token => token.senseId ?? null), [null, null, target, null, null], '判过的本文义只跟着那一处')
    db.exec("DELETE FROM occurrence WHERE block_key = 'heard-2'")
    db.exec("UPDATE block SET text = 'The vlornik was old.' WHERE block_key = 'heard-3'")
    assert.deepEqual(reportOf(index, 'paper-2025-ii', { tables: judgedWith(passageTextSha(text)) }).listening, partial, '返修后有了没判过的词，退回没判完')
    db.exec("DELETE FROM block WHERE block_key LIKE 'heard-%'")
    console.log('ok 听力单独一项：题干、选项、录音稿都标得到，答案不返回；整卷的数和别的篇一字不差')
  }
  // 最硬的一条：同一份卷不给答案建索引，报告一字不差，所以答案不影响返回的任何内容。
  const blank = build('without-answers.sqlite', { answers: false })
  const bare = reportOf(blank, 'paper-2025-ii')
  assert.deepEqual(bare, report)
  // 「词表」正文的超纲词就是报告标红的词，一个不多一个不少（词形归到同一个词）。
  const otter = openOtterDictionary(rootDir)
  for (const paperId of ['paper-2025-ii', 'paper-2022-i']) sameOffWords(blank, paperId, reportOf(blank, paperId))
  blank.close()
  function sameOffWords(source, paperId, judged) {
    const viewer = { staff: true, answers: true }
    const occurrences = { ...source.listPaperOccurrences(paperId, { viewer }), strays: source.listPaperStrays(paperId, { viewer }) }
    const { missing, extra, listed } = offWordMismatch({ occurrences, report: judged, otter, tables })
    assert.deepEqual([missing, extra], [[], []], `${paperId}：词表和报告的超纲词对不上`)
    assert(listed.length > 0, paperId)
    return listed.length
  }
  console.log('ok 词表和报告：两份卷正文的超纲词逐词相同')
  console.log(`ok 答案隔离：真完形和语法填空，${outside} 行选项和答案都不返回；去掉答案重建，报告一字不差`)

  // ---- 真题区间 ----
  // 参照组按规则挑：最近六年的新高考、浙江、几省联考；全国卷、模拟卷、更早的不进。
  const files26 = JSON.parse(readFileSync(path.join(rootDir, VOCAB_REFERENCE_FILE), 'utf8')).papers
  assert.deepEqual(selectReference(['paper-gaokao-2020-i', 'paper-gaokao-2021-i', 'paper-gaokao-2024-national-a', 'paper-gaokao-2026-zhejiang-jan', 'paper-mock-x-2026']),
    ['paper-gaokao-2021-i', 'paper-gaokao-2026-zhejiang-jan'])
  assert.deepEqual(selectReference([...Object.keys(files26), 'paper-gaokao-2027-zhejiang-jan']).filter(id => id.includes('2021')), [], '新一年进来最老一年退出')
  assert.deepEqual(Object.keys(files26).sort(), selectReference(Object.keys(files26)), '区间表里只有参照组的卷')
  for (const [id, item] of Object.entries(files26)) {
    assert(Object.keys(item).every(key => ['slots', 'paper', 'shape'].includes(key)), id)
    for (const [slot, row] of [...Object.entries(item.slots), ['paper', item.paper]]) for (const [key, value] of Object.entries(row)) {
      assert(['words', 'choices', 'sentence', 'derived', 'offWords', 'senses', 'load'].includes(key) && Number.isFinite(value), `${id} ${slot} ${key} 只能是数`)
    }
  }
  // 已判过的真题有符合规则却没进区间表的：提示，不让检查红（先导题、后更新区间）。
  const known = [...new Set(Object.keys(files.passages.passages).map(key => key.split(':')[0]))]
  const absent = selectReference([...known, ...Object.keys(files26)]).filter(id => !files26[id])
  if (absent.length) console.warn(`提示：真题区间表缺 ${absent.join('、')}，跑 scripts/paper-dictionary/vocab-report/update-reference.mjs`)
  // 分档只在出界时有；偏高、偏低一样算，占比按百分点分档。
  const range = { min: 100, p10: 110, p90: 190, max: 200 }
  assert.deepEqual([200, 201, 220, 221, 99, 89].map(value => { const { side, clear, gap } = placeInRange('words', value, range); return [side, clear, gap] }),
    [['in', undefined, undefined], ['over', false, 1], ['over', false, 20], ['over', true, 21], ['under', false, 1], ['under', true, 11]])
  assert.deepEqual([8, 9, 1, 0].map(value => { const { side, clear } = placeInRange('offWords', value, { min: 1, max: 7 }); return [side, clear] }), [['over', false], ['over', true], ['in', undefined], ['under', false]])
  assert.deepEqual([2.8, 2.2, 1.8].map(value => { const { side, clear, gap } = placeInRange('derived', value, { min: 2.8, max: 11.9 }); return [side, clear, gap] }), [['in', undefined, undefined], ['under', false, 0.6], ['under', true, 1]])
  // 超纲词说「多于百分之几的真题」：只数比它少的；多于每一份才写 100，差一份也只写到 99。
  const crowd = Object.fromEntries(Array.from({ length: 6 }, (_, at) => [`paper-gaokao-202${at + 1}-i`, { slots: { 'reading-b': { words: 300, offWords: [0, 0, 1, 1, 4, 7][at] } }, paper: {} }]))
  const among = (offWords, papers = crowd) => vocabReference({ papers })('paper-mock-x', { slots: { 'reading-b': { words: 300, offWords } }, paper: {} }).slots['reading-b'].offWords
  assert.deepEqual([0, 1, 2, 7, 8].map(value => among(value).above), [0, 33, 67, 83, 100])
  assert.deepEqual(among(2).values, [0, 0, 1, 1, 4, 7])
  assert.equal(among(1, Object.fromEntries(Array.from({ length: 300 }, (_, at) => [`paper-gaokao-2026-${'abcdefghijklmnopqrst'[at % 20]}${'abcdefghijklmnopqrst'[Math.floor(at / 20)]}-provinces`, { slots: { 'reading-b': { words: 300, offWords: at ? 0 : 1 } }, paper: {} }]))).above, 99)
  // 自己不和自己比；同样的项数里真题互相比几项在区间内。
  const compare = vocabReference({ papers: files26 })
  const self = compare('paper-gaokao-2024-i', files26['paper-gaokao-2024-i'])
  assert.deepEqual([self.basis.self, self.basis.papers, self.slots['reading-d'].words.side], [true, Object.keys(files26).length - 1, 'over'])
  assert(self.inside < self.total && self.peers.least <= self.peers.low && self.peers.high <= self.total && self.peers.papers >= 5, JSON.stringify(self.peers))
  // 没核完的卷不比占比，项数变少；正文没录全的篇只比选项，四篇总词数也不比；五篇阅读的卷没有同类就整份不比。
  const partial = structuredClone(files26['paper-gaokao-2024-i'])
  for (const slot of Object.values(partial.slots)) { delete slot.derived; delete slot.offWords }
  partial.slots['reading-a'].words = 30
  const less = compare('paper-mock-x', partial)
  assert.deepEqual([less.basis.self, less.slots['reading-a'].words, less.slots['reading-a'].sentence, less.paper.load, less.slots['reading-b'].offWords, less.incomplete.join()], [false, undefined, undefined, undefined, undefined, 'reading-a'])
  assert.equal(less.total, self.total - 2 * Object.keys(partial.slots).length - 3)
  // 少一篇（不管是哪种题）整卷的数就都不比；整篇做成图、一个英文词都没有的也一样；真题这个题位本来就没有正文的不算。
  const wholeOf = change => { const copy = structuredClone(files26['paper-gaokao-2024-i']); change(copy); const { incomplete, senses, paper } = compare('paper-mock-x', copy); return [incomplete, senses === undefined, Object.keys(paper)] }
  assert.deepEqual(wholeOf(() => {}), [[], false, ['load', 'sentence', 'derived', 'offWords']])
  assert.deepEqual(wholeOf(copy => { copy.slots.cloze.words = 30 }), [['cloze'], true, []])
  assert.deepEqual(wholeOf(copy => { delete copy.slots['reading-a']; copy.missing = ['reading-a'] }), [['reading-a'], true, []])
  assert.deepEqual(wholeOf(copy => { copy.missing = ['application-writing'] })[0], [])
  // 还有不少词没判义：熟词生义的处数不完整，不给真题平均。
  const unsure = pendingSenses => compare('paper-mock-x', measuredReport({ passages: [], paper: { status: 'ready', stat: { counted: 1000, pendingSenses, unfamiliar: 0, avgSentence: 16, pct: { derived: 5 }, offWords: 1 } } })).senses
  assert(unsure(100) > 0 && unsure(101) === undefined)
  assert.equal(compare('paper-mock-x', { ...partial, shape: 'reading-a-to-e' }), null)
  // 报告里的数：选项词数从选项块数，位置能跳回那一句。
  for (const item of report.passages) {
    const reading = item.family.startsWith('reading-')
    assert.equal(item.stat.choices?.count ?? null, reading ? item.questions.length * 4 : item.family === 'seven-choices' ? 7 : null, `${item.family} ${JSON.stringify([item.stat.choices, item.questions])}`)
    assert(item.stat.words >= item.stat.counted, `${item.family} 词数含人名`)
    for (const spot of [...item.tokens, ...item.senses]) {
      const text = textOf.get(item.blocks[spot.block].paragraphId).text
      const sentence = indexSentences(text)[spot.sentence - 1].text.trim()
      assert.equal([...sentence].slice(spot.start - spot.sentenceStart, spot.end - spot.sentenceStart).join(''), spot.word, '第几句、句内起止对得上')
    }
    for (const { quote, word } of item.senses) assert(quote.length === 2 && quote.join('').length < 100 && word)
  }
  assert(report.compare.total > 30 && report.paper.stat.readingLoad > 1200)
  // 五篇阅读的卷另成一类。
  db.prepare(`INSERT INTO block (paper_id, block_key, ordinal, group_id, group_type, block_kind, locator, paragraph_id, text, block_hash)
    SELECT paper_id, 'extra', 9999, 'group:paper-2025-ii:reading-e', group_type, block_kind, 'extra', 'extra', text, block_hash FROM block WHERE block_key = ?`).run(clozeBlock.block_key)
  const five = reportOf(index, 'paper-2025-ii')
  assert.deepEqual([five.shape, five.compare], ['reading-a-to-e', null], '换了题型结构的卷不和现在的混着比')
  db.exec("DELETE FROM block WHERE block_key = 'extra'")
  console.log(`ok 真题区间：${Object.keys(files26).length} 份，${report.compare.total} 项里 ${report.compare.inside} 项在区间内；分档、去掉自己、缺项、换结构`)

  // 没判义的行报数；判了但表里没有的义项也算没核；虚词名单和已判短语盖住的词不算。
  const place = db.prepare(`SELECT o.id, o.entry_id FROM occurrence o JOIN block b ON b.paper_id = o.paper_id AND b.block_key = o.block_key
    WHERE o.paper_id = 'paper-2025-ii' AND b.block_kind = 'paragraph' AND o.group_id LIKE '%reading%' AND o.ambiguous = 0 AND o.role = 'passage'
      AND o.entry_id IN (SELECT entry_id FROM entry WHERE kind = 'word') AND lower(o.surface) = o.surface ORDER BY o.id`).all().filter(row => files.senses.judged[row.entry_id])[0]
  assert(place, '有一处可以试的课标词')
  const setSense = senseId => { db.prepare('UPDATE occurrence SET sense_id = ? WHERE id = ?').run(senseId, place.id); return reportOf(index, 'paper-2025-ii').paper.stat.pendingSenses }
  const base = setSense(null)
  assert.equal(base, report.paper.stat.pendingSenses)
  assert(base > 0)
  assert.equal(setSense(`${place.entry_id}#s-unknown`), base, '表里没有的义项照样算没核')
  assert.equal(setSense(`${place.entry_id}#${files.senses.judged[place.entry_id][0]}`), base - 1)
  setSense(null)
  db.prepare('INSERT INTO sense_skip_entry (entry_id) VALUES (?)').run(place.entry_id)
  assert(reportOf(index, 'paper-2025-ii').paper.stat.pendingSenses < base, '虚词名单里的不算没核')
  db.prepare('DELETE FROM sense_skip_entry').run()
  // 页面说没核过、核过以后改了的篇，正好是报缺命令和完工单报的篇：判断表里没有这篇、返修改了字，两种都试，两个方向都比。
  const indexed = []
  const altered = build('altered.sqlite', { edit: paper => {
    if (paper.paperId === 'paper-2025-ii') {
      const lines = paper.groups.find(({ groupId }) => groupId.endsWith(':reading-b')).passage.paragraphs
      const line = lines.find(({ text }) => / the /u.test(text ?? ''))
      line.text = line.text.replace(' the ', ' the other ')
      // 听力：题干、选项和录音稿，返修改了录音稿也要报。
      const question = number => ({ questionId: `question:paper-2025-ii:listening:${number}`, number, stem: `What is item ${number}?`, options: [{ label: 'A', content: 'A book.' }, { label: 'B', content: 'A desk.' }] })
      paper.groups.push({ groupId: 'group:paper-2025-ii:listening.long-form', groupType: 'listening', questions: [question(21), question(22)] })
      paper.listeningAnalysis = { paperId: paper.paperId, materials: { 'text-6': { questionIds: [question(21).questionId], sentences: [{ id: 's1', en: 'W: Is it a book?' }] }, 'text-7': { questionIds: [question(22).questionId], sentences: [{ id: 's1', en: 'M: It is a desk.' }] } } }
    }
    indexed.push(paper)
  } })
  const { 'paper-2025-ii:reading-c': unseen, 'paper-2025-ii:listening': _heard, ...others } = borrowed
  assert(unseen && others['paper-2025-ii:reading-b'], '样卷有这两篇的判断')
  // 读后续写：仓库里这份旧样卷和线上判的不是一个字面，本来就对不上。
  const heard = 'What is item 21?\nA book.\nA desk.\nWhat is item 22?\nA book.\nA desk.\nW: Is it a book?\nM: It is a desk.'
  const withHeard = text => ({ ...borrowed, 'paper-2025-ii:listening': { textSha: passageTextSha(text), names: [] } })
  for (const [passages, expected] of [[others, ['listening unjudged', 'reading-b changed', 'reading-c unjudged', 'writing-continuation changed']],
    [withHeard(heard.replace('a desk.', 'a chair.')), ['listening changed', 'reading-b changed', 'writing-continuation changed']],
    [withHeard(heard), ['reading-b changed', 'writing-continuation changed']]]) {
    for (const paper of indexed) {
      const { passages: shown, listening } = reportOf(altered, paper.paperId, { tables: vocabReportTables({ ...files, passages: { passages } }) })
      // 听力在页面上只说判没判完；没判完的一定要报，判过又改了字、词都认得的，页面照样能看，也报。
      const page = shown.flatMap(({ family, reviewed: seen, changed }) => (seen && !changed ? [] : [`${family} ${changed ? 'changed' : 'unjudged'}`])).sort()
      const reported = vocabGaps({ paperId: paper.paperId, texts: reportTexts(paper), passages }).map(({ family, reason }) => `${family} ${reason}`).sort()
      const [heardGaps, readGaps] = [reported.filter(gap => gap.startsWith('listening ')), reported.filter(gap => !gap.startsWith('listening '))]
      assert.deepEqual(readGaps, page, `${paper.paperId}：报缺和页面待核对不上`)
      assert(!listening || listening.status === 'ready' || heardGaps.length, `${paper.paperId}：听力没判完却没报`)
      if (paper.paperId === 'paper-2025-ii') assert.deepEqual(reported, expected)
    }
  }
  altered.close()
  assert.deepEqual(vocabGaps({ paperId: 'paper-x', texts: { cloze: 'He saw.' }, passages: {}, excluded: new Set(['paper-x']) }), [], '词典不收的卷不算缺')
  // 待核超过上限的，状态是 partial。
  const unjudged = reportOf(index, 'paper-2025-ii', { tables: vocabReportTables({ ...files, words: { words: {} }, passages: { passages: {} } }) })
  assert(unjudged.paper.stat.pendingWords > unjudged.paper.stat.counted * PENDING_LIMIT)
  assert.equal(unjudged.paper.status, 'partial')
  assert.equal(report.paper.status, 'ready')
  console.log(`ok 待核：没判的义项 ${base} 处、没判的词 ${unjudged.paper.stat.pendingWords} 个都报数，超过 ${PENDING_LIMIT * 100}% 时 partial`)

  // 换对照来源：只动生义，归类、比例、颜色、句长不变。
  const swapped = structuredClone(files.senses)
  swapped.sources = ['pep-junior-old']
  swapped.unfamiliar = Object.fromEntries(Object.entries(swapped.unfamiliar).slice(0, 40).map(([id, item]) => [id, { ...item, by: 'pep-junior-old' }]))
  const other = reportOf(index, 'paper-2025-ii', { tables: vocabReportTables({ ...files, senses: swapped, passages: { passages: borrowed } }) })
  const fixed = ({ paper, passages }) => [paper, ...passages].map(({ stat: { pendingSenses, unfamiliar, ...stat }, tokens, status }) => ({ stat, tokens, status }))
  assert.deepEqual(fixed(other), fixed(report))
  console.log('ok 换对照来源：归类、比例、颜色、句长零差异')

  // 课本释义从单元包读；没有包时不编一个。
  const packDir = path.join(directory, 'packs')
  mkdirSync(packDir)
  const senior = Object.keys(files.senses.unfamiliar).find(id => files.senses.unfamiliar[id].by === 'pep-senior-2019')
  const { headword } = files.senses.unfamiliar[senior]
  const word = (name, glossZh) => ({ key: `w:${name}`, headword: name, isPhrase: false, textbookItems: [{ headword: name, isPhrase: false, glossZh }] })
  writeFileSync(path.join(packDir, 'b1-u1.json'), JSON.stringify({ visibility: 'public', unit: { order: 1 }, words: [word(headword, 'n. 甲；乙'), word('unrelatedword', 'n. 丙')] }))
  writeFileSync(path.join(packDir, 'b1-u2.json'), '{')
  const spot = db.prepare(`SELECT o.id FROM occurrence o JOIN block b ON b.paper_id = o.paper_id AND b.block_key = o.block_key
    WHERE o.paper_id = 'paper-2025-ii' AND b.block_kind = 'paragraph' AND o.group_id LIKE '%reading%' AND o.id <> ? AND lower(o.surface) = o.surface AND o.entry_id = ? LIMIT 1`)
  const verb = spot.get(place.id, 'w:the') ?? spot.get(place.id, 'w:be')
  db.prepare('UPDATE occurrence SET entry_id = ?, sense_id = ?, ambiguous = 0 WHERE id = ?').run(senior.split('#')[0], senior, verb.id)
  const senseOf = more => reportOf(index, 'paper-2025-ii', more).passages.flatMap(item => item.senses).find(sense => sense.senseId === senior)
  assert.equal(senseOf({ textbookDir: packDir }).taught, '甲；乙')
  assert.equal(senseOf({ textbookDir: path.join(directory, 'none') }).taught, null)
  // 这一处是已判短语的固定词（picked up）：单词的生义不列，也不算没核；短语没判过就照旧。
  const phrase = db.prepare("SELECT entry_id FROM entry WHERE kind = 'phrase' LIMIT 1").get().entry_id
  const { lastInsertRowid: phraseRow } = db.prepare(`INSERT INTO occurrence (paper_id, block_key, group_id, group_type, ordinal, sentence, sentence_start, start_cp, end_cp, surface, entry_id, sense_id, role)
    SELECT paper_id, block_key, group_id, group_type, ordinal, sentence, sentence_start, start_cp, end_cp, surface, ?, NULL, role FROM occurrence WHERE id = ?`).run(phrase, verb.id)
  assert(senseOf({}), '短语没判过，单词的生义照列')
  db.prepare('UPDATE occurrence SET sense_id = ? WHERE id = ?').run(`${phrase}#s1`, phraseRow)
  assert.equal(senseOf({}), undefined, '已判短语里的词不列生义')
  db.prepare('DELETE FROM occurrence WHERE id = ?').run(phraseRow)
  // 只给员工的单元包：「学过的意思」这一行会员也拿得到，包里别的内容（语境句、练习）一样都不出去。
  const staffDir = path.join(directory, 'staff-packs')
  mkdirSync(staffDir)
  writeFileSync(path.join(staffDir, 'b1-u1.json'), JSON.stringify({ visibility: 'staff', unit: { order: 1 }, words: [{ ...word(headword, 'n. 甲'), contexts: [{ sid: 's1', text: 'STAFF-ONLY', source: { paperId: 'paper-x' } }] }] }))
  const shared = createVocabReports({ rootDir, tables: local })
  const reportFor = staff => runStepsSync(shared.steps(index, { paperId: 'paper-2025-ii', viewer: { staff }, lexicon, textbookDir: staffDir }))
  const seniorSense = report => report.passages.flatMap(item => item.senses).find(sense => sense.senseId === senior)
  assert.deepEqual([seniorSense(reportFor(true)).taught, seniorSense(reportFor(false)).taught], ['甲', '甲'])
  assert.deepEqual(Object.keys(seniorSense(reportFor(false))).sort(), ['block', 'by', 'end', 'nth', 'quote', 'senseId', 'sentence', 'sentenceStart', 'start', 'taught', 'word'])
  assert(!JSON.stringify(reportFor(false)).includes('STAFF-ONLY'), '单元包的其他内容不出去')
  // 初中旧版：几册都有的合着给，新版不用；高中也收了的接在后面。
  assert.deepEqual(juniorGlosses.get('w:stick'), ['棍', '条', '粘贴', '将……刺入'])
  assert(!juniorGlosses.has('w:unit'), '只有新版收的词不算')
  const shown = withSenseGlosses({ passages: [{ senses: [{ senseId: 'w:a#s2', taughtFrom: ['w:a#s1', 'w:a#s3'] }, { senseId: 'w:b#s1', taught: '丁' }] }] },
    id => ({ 'w:a#s1': '甲（子）；乙', 'w:a#s2': '戊', 'w:a#s3': '己' })[id])
  assert.deepEqual(shown.passages[0].senses, [{ senseId: 'w:a#s2', here: '戊', taught: '甲；己' }, { senseId: 'w:b#s1', here: null, taught: '丁' }])
  console.log('ok 课本释义：从单元包读，没有包或包坏了就空着')

  // 分步算到一半索引换版：整份还是开头那一版，不拼两版。
  const reader = openOtterIndex({ filePath: path.join(directory, 'with-answers.sqlite'), readOnly: true })
  const args = { paperId: 'paper-2025-ii', version: 'v1', viewer: { staff: false }, lexicon, textbookDir: packDir }
  const whole = runStepsSync(createVocabReports({ rootDir, tables: local }).steps(reader, args))
  for (const stop of [1, 3, 6]) {
    const steps = createVocabReports({ rootDir, tables: local }).steps(reader, args)
    for (let step = 0; step < stop; step += 1) assert.equal(steps.next().done, false, `${stop}`)
    db.exec("UPDATE paper_index SET version_name = 'v2', visibility = 'staff' WHERE paper_id = 'paper-2025-ii'; UPDATE block SET text = 'Changed.' WHERE paper_id = 'paper-2025-ii' AND block_kind = 'paragraph'")
    assert.deepEqual(runStepsSync(steps), whole, `让出 ${stop} 次后换版`)
    assert.equal(runStepsSync(createVocabReports({ rootDir, tables: local }).steps(reader, args)), null, '换版以后按新的可见范围')
    db.exec("UPDATE paper_index SET version_name = 'v1', visibility = 'public' WHERE paper_id = 'paper-2025-ii'")
    const restore = db.prepare("UPDATE block SET text = ? WHERE paper_id = 'paper-2025-ii' AND paragraph_id = ? AND block_kind = 'paragraph'")
    for (const [paragraphId, row] of textOf) restore.run(row.text, paragraphId)
  }
  reader.close()
  console.log('ok 分步让出时换版：整份在一个读事务里')

  // ---- 4. 接口：401 / 404 / 版本 / 可见范围 ----
  const owner = { userId: 'o', role: 'owner', accountKind: 'human' }
  const member = { userId: 'm', role: 'member', accountKind: 'human' }
  const reports = createVocabReports({ rootDir, tables: local })
  let asked = 0
  let hiddenPaper = null
  let hideWhileComputing = false
  const routes = createOtterInsightRoutes({ precompute: { checkMs: 0 }, logger: { info() {}, warn: console.warn }, isHidden: paperId => paperId === hiddenPaper,
    insights: { call: async (target, op, args) => {
      assert.equal(op, 'vocabReport')
      asked += 1
      const value = runStepsSync(reports.steps(target, { ...args, lexicon }))
      if (hideWhileComputing) hiddenPaper = args.paperId
      return value
    } } })
  const get = async (pathname, context) => {
    const url = new URL(pathname, 'http://localhost')
    const route = routes.find(item => item.method === 'GET' && item.pattern.test(url.pathname))
    const out = {}
    const response = { writeHead(status, headers) { Object.assign(out, { status, headers }) }, end(body) { out.body = JSON.parse(body) } }
    await route.handle({ request: { url: pathname }, response, match: route.pattern.exec(url.pathname), url, context: { authMode: 'enforced', otterIndex: index, rootDir, ...context } })
    return out
  }
  const at = (id, query = '') => `/api/paper-dictionary/papers/${id}/vocab-report${query}`
  assert.equal((await get(at('paper-2025-ii'), { session: null })).status, 401)
  assert.equal(asked, 0, '没登录的不进 worker')
  const open = await get(at('paper-2025-ii', '?version=v1'), { session: member })
  assert.equal(open.status, 200)
  assert.match(open.headers['cache-control'], /private, no-store/u)
  assert(!/question:|option|isCorrect|"answer/u.test(JSON.stringify(open.body)), '返回里没有题号、选项')
  assert.equal((await get(at('paper-2022-i'), { session: member })).status, 404, '软发布卷不给会员')
  assert.equal((await get(at('paper-2022-i'), { session: owner })).status, 200)
  assert.equal((await get(at('paper-2022-i'), { session: owner, agent: { id: 'a' } })).status, 404, 'Agent 不当员工')
  // 员工先看过、结果已在缓存里，会员照样拿不到。
  assert.equal((await get(at('paper-2022-i'), { session: member })).status, 404)
  assert.equal((await get(at('paper-2025-ii', '?version=v2'), { session: member })).status, 404, '版本对不上不给别的版本')
  assert.equal((await get(at('paper-2025-ii', '?version=1;x'), { session: member })).status, 400)
  assert.equal((await get(at('paper-none'), { session: owner })).status, 404)
  hideWhileComputing = true
  assert.equal((await get(at('paper-2025-ii'), { session: member })).status, 404, '算的时候撤下的卷不给')
  const before = asked
  assert.equal((await get(at('paper-2025-ii'), { session: member })).status, 404)
  assert.equal(asked, before, '已撤下的卷不进 worker')
  // 真的发布读取器会记住第一次读到的发布行：算完必须换新的再查。
  for (const change of ['SET is_current = 0', "SET visibility = 'staff'"]) {
    const publications = new DatabaseSync(':memory:')
    publications.exec(`CREATE TABLE canonical_paper_publications (paper_id TEXT, version_name TEXT, is_current INTEGER, visibility TEXT, publication_digest TEXT);
      INSERT INTO canonical_paper_publications VALUES ('paper-2025-ii', 'v1', 1, 'public', 'd')`)
    const real = createOtterInsightRoutes({ precompute: { checkMs: 0 }, logger: { info() {}, warn: console.warn },
      insights: { call: async () => { publications.exec(`UPDATE canonical_paper_publications ${change}`); return { passages: [] } } } })
    const pathname = at('paper-2025-ii')
    const route = real.find(item => item.method === 'GET' && item.pattern.test(pathname))
    let status = null
    const response = { setHeader() {}, getHeader() {}, writeHead(value) { status = value }, end() {} }
    await withPublicationReader({ session: member, authMode: 'enforced' }, () => publications, response, () => route.handle({ request: { url: pathname }, response,
      match: route.pattern.exec(pathname), url: new URL(pathname, 'http://localhost'), context: { authMode: 'enforced', session: member, otterIndex: index, rootDir } }))
    assert.equal(status, 404, change)
  }
  index.close()
  console.log('ok 接口：401、404、版本、软发布、算的时候撤下')

  // ---- 4b. 主线程共用的判断表：预读好之后，点词和本卷词汇拿同一份，不再同步读文件（BUB-653） ----
  {
    const root = path.join(directory, 'tables-root')
    // 义项改挂表也在预读的几份里（判过的跟着义项走）。
    for (const item of [VOCAB_REPORT_DATA_DIR, 'server/paper-dictionary/otter-data/sense-moves.json']) cpSync(path.join(rootDir, item), path.join(root, item), { recursive: true })
    const steps = [...await preloadVocabTableSteps(root)]
    assert.deepEqual(steps, ['words', 'passages', 'senses', 'sense-moves', 'tables'].map(name => `vocab-report:${name}`), '一步一张表')
    rmSync(root, { recursive: true, force: true })
    const shared = sharedVocabTables(root)
    assert.equal(shared.version, tables.version, '预读的和直接读的一样')
    assert.equal(sharedVocabTables(`${root}/.`), shared, '同一个仓库根只有一份')
    assert.deepEqual([...await preloadVocabTableSteps(root)], [], '已经有了不再重建')
    const missing = path.join(directory, 'no-tables')
    assert.deepEqual([...await preloadVocabTableSteps(missing)], [])
    assert.throws(() => sharedVocabTables(missing), '没有表：预读不报，用到时照旧报')
    // 点词那边只能走这一份：谁再自己读一遍，主线程又会多一次同步读。
    for (const name of ['runtime.mjs', 'paperVocabulary.mjs']) {
      const source = readFileSync(path.join(rootDir, 'server/paper-dictionary', name), 'utf8')
      assert.ok(!source.includes('readVocabReportTables'), name)
    }
    console.log('ok 判断表：启动后预读，主线程共用一份')
  }

  // ---- 5. 和离线判定逐词对（原料含考题正文，不在仓库里） ----
  if (values.judgments) {
    const raw = JSON.parse(readFileSync(values.judgments, 'utf8'))
    const names = { jun: 'junior', sen: 'senior', der: 'derived', ann: 'explained', red: 'off', out: 'excluded' }
    let count = 0
    for (const [key, item] of Object.entries(raw.passages)) {
      const [paper, family] = key.split(':')
      const { tokens, changed } = classifyPassage(item.text, { family, judgment: tables.passages[`paper-gaokao-${paper}:${family}`], lexicon, tables })
      assert.equal(changed, false, `${key} 判定后正文变了`)
      assert.deepEqual(tokens.map(token => [token.start, token.end, token.form, token.class, token.colour ?? null]),
        item.tokens.map(token => [token.start, token.end, token.form, names[token.cls], token.colour ?? null]), key)
      count += tokens.length
    }
    console.log(`ok 和离线判定逐词一致：${Object.keys(raw.passages).length} 篇 ${count} 个词`)
  }
} finally {
  rmSync(directory, { recursive: true, force: true })
}
