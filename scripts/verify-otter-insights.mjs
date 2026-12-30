#!/usr/bin/env node
// 獭獭词典第二档（篇章词汇难度、真题高频搭配、完形常同组选项、听录音里怎么读、导题疑似错字）。防住的错误：
// - 软发布卷的篇章、搭配、听力句子漏给公开用户；
// - 同一篇文章被多份卷复用时搭配和同组选项次数虚高；
// - 听力原文改过（摘要对不上）后还拿旧时间去播，或连读标记套到别的词上；
// - 缩写、屈折、派生被当成超纲词；只有教材词表标记的词条被算成认识、义务教育词表的词被算成超纲；
// - 专名、带大写的词被报成识别错字。
import { allowedClipUrl, sentenceClipUrl } from '../shared/paper-dictionary/audioUrl.mjs'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openOtterIndex } from '../server/paper-dictionary/otterIndex.mjs'
import { createIndexMatcher, indexPaper, sentenceTextSha } from '../server/paper-dictionary/otterIndexer.mjs'
import {
  DIFFICULTY_BANDS, ENTRY_SCAN_PARAMS, MIN_BAND_SPREAD, bandFor, clozeCoOptions, collocations, difficultyLexicon, groupDifficulties,
  heardSentences, sameHeard, logDice, passageDifficulty, phraseSpans, scanEntryInsights,
} from '../server/paper-dictionary/otterInsights.mjs'
import { otterViewerFromRequest } from '../server/paper-dictionary/otterViewer.mjs'
import { createOtterInsightRoutes, matchStampOf, withConnectedSpeech } from '../server/paper-dictionary/otterInsightRoutes.mjs'
import { createInsightsEngine, readPrecomputed } from '../server/paper-dictionary/otterInsightsEngine.mjs'
import { heldNow } from './lib/threadHeld.mjs'

const directory = realpathSync(mkdtempSync(path.join(tmpdir(), 'eqb-otter-insights-')))
const vocabulary = ['the', 'a', 'have', 'positive', 'negative', 'effect', 'on', 'study', 'show', 'research', 'student',
  'sleep', 'screen', 'time', 'can', 'bad', 'your', 'rule', 'will', 'take', 'courage', 'patience', 'wisdom', 'need', 'she',
  'it', 'be', 'observe', 'general', 'we', 'class', 'new', 'teacher', 'his', 'show', 'great', 'and', 'of', 'kind',
  'answer', 'question', 'he', 'tomorrow', 'address']
const word = headword => [`w:${headword}`, { entryId: `w:${headword}`, kind: 'word', headword, variants: [],
  forms: [], lists: ['3000'], pattern: null, version: 1 }]
const entries = new Map(vocabulary.map(word))
// 超纲词条（有词条、不在课标词表）：篇章难度里算超纲，不算覆盖。
entries.set('w:acupuncturist', { entryId: 'w:acupuncturist', kind: 'word', headword: 'acupuncturist', variants: [], forms: [],
  lists: [], pattern: null, version: 1 })
// 补词条后的口径（stray-2）：只有教材词表标记的 w: 词条仍算超纲；义务教育词表（yiwuLists）的词算认识。
entries.set('w:due', { entryId: 'w:due', kind: 'word', headword: 'due', variants: [], forms: [], lists: [],
  textbookLists: ['pep-b1'], pattern: null, version: 1 })
entries.set('w:apple', { entryId: 'w:apple', kind: 'word', headword: 'apple', variants: [], forms: [], lists: [],
  yiwuLists: ['yw2022-3'], pattern: null, version: 1 })
const lexicon = difficultyLexicon(entries)
const headwordOf = id => entries.get(id)?.headword
const posOf = id => ({ 'w:courage': 'n.', 'w:patience': 'n.', 'w:wisdom': 'n.', 'w:observe': 'v.' })[id] ?? null
const match = createIndexMatcher(entries)

const shared = 'Research can have a positive effect on sleep. Students show a positive effect on study.'
const listeningText = 'Yes, OK. He will address the class tomorrow.'
const clozeText = paperId => `She showed great __41__ in ${paperId} class.`
const paper = (paperId, { visibility = 'public', tier = 'gaokao', passage = shared, third = 'A positive effect on research.', cloze = clozeText(paperId) } = {}) => ({
  paperId, title: paperId, versionName: 'v1', publicationDigest: `sha256:${paperId}`, visibility, tier, year: 2025,
  groups: [
    { groupId: `group:${paperId}:reading-a`, groupType: 'reading', passage: { paragraphs: [
      { paragraphId: `block:${paperId}:reading-a:1`, text: passage },
      { paragraphId: `block:${paperId}:reading-a:2`, text: `${third} It's generally kind. Mr Farber didn't need an acupuncturist, generally. An apple is due.` },
    ] }, questions: [] },
    { groupId: `group:${paperId}:cloze`, groupType: 'cloze', passage: { paragraphs: [
      { paragraphId: `block:${paperId}:cloze:1`, text: cloze },
    ] }, questions: [{ questionId: `question:${paperId}:41`, number: 41, stem: '',
      options: [{ label: 'A', text: 'courage' }, { label: 'B', text: 'patience' }, { label: 'C', text: 'observe' }], answer: 'A' }] },
    { groupId: `group:${paperId}:listening.long-form`, groupType: 'listening', questions: [
      { questionId: 'question:listening:8', number: 8, stem: 'What will he do?', options: [], answer: 'A' }] },
  ],
  listeningAnalysis: { paperId, materials: { 'segment-8': { questionIds: ['question:listening:8'],
    sentences: [{ id: 's1', en: listeningText }] } } },
})

try {
  // ---- pure helpers ----
  const kindOf = word => lexicon.classify(word).kind
  assert.equal(kindOf("it's"), 'contraction')
  assert.notEqual(kindOf('generally'), 'offList')
  assert.notEqual(kindOf('observations'), 'offList')
  assert.equal(kindOf('acupuncturists'), 'offList')
  assert(lexicon.knownEntries.has('w:apple') && !lexicon.knownEntries.has('w:due') && !lexicon.knownEntries.has('w:acupuncturist'))
  assert.equal(Math.round(logDice(10, 10, 10) * 100) / 100, 14, 'logDice tops out at 14')
  console.log('ok insights helpers: family reduction, logDice')

  // ---- viewer: staff = Owner human (not an Agent), answers never ----
  const owner = { role: 'owner', accountKind: 'human' }
  assert.deepEqual({ ...otterViewerFromRequest({ session: owner }) }, { staff: true, answers: false })
  assert.equal(otterViewerFromRequest({ session: owner, agent: { id: 'x' } }).staff, false)
  assert.equal(otterViewerFromRequest({ session: { role: 'owner', accountKind: 'import_agent' } }).staff, false)
  assert.equal(otterViewerFromRequest({ session: { role: 'member', accountKind: 'human' } }).staff, false)
  assert.deepEqual({ ...otterViewerFromRequest({}) }, { staff: false, answers: false })

  const file = path.join(directory, 'otter.sqlite')
  const index = openOtterIndex({ filePath: file, now: () => Date.UTC(2026, 11, 10) })
  index.syncEntries(entries)
  const options = { match, matcherVersion: 'test-1' }
  // 两份真题，一份模拟卷复用真题 A 的阅读原文；一份软发布卷。
  // 短文改错的错句不算搭配，也不当搭配的例句：算进去的话 before / after 的次数和例句都会变。
  const wrong = paper('paper-gaokao-2024-e')
  wrong.groups = [{ groupId: 'group:paper-gaokao-2024-e:writing-short-error-correction', groupType: 'errorCorrection', passage: { paragraphs: [
    { paragraphId: 'block:paper-gaokao-2024-e:writing-short-error-correction:1', text: 'It has an positive effect on sleep.' }] }, questions: [] }]
  delete wrong.listeningAnalysis
  indexPaper(index, wrong, options)
  indexPaper(index, paper('paper-gaokao-2025-a'), options)
  indexPaper(index, paper('paper-gaokao-2025-b', { passage: 'Screen time can have a negative effect on sleep. A positive effect on the class.' }), options)
  indexPaper(index, paper('paper-mock-reuse', { tier: 'mock', cloze: clozeText('paper-gaokao-2025-a') }), options)
  indexPaper(index, paper('paper-mock-staff', { tier: 'mock', visibility: 'staff', passage: 'A negative effect on sleep. A negative effect on study.' }), options)
  index.setMeta('index_enabled', '1')

  // ---- passage difficulty ----
  const difficulty = passageDifficulty(index, 'paper-gaokao-2025-a', { lexicon, minTokens: 5 })
  const reading = difficulty.passages.find(item => item.groupType === 'reading')
  assert(reading.offSyllabus.some(item => item.word === 'acupuncturist'), 'an entry outside the curriculum lists stays off-syllabus')
  assert(reading.offSyllabus.some(item => item.word === 'due'), 'a textbook-only entry is still off-syllabus')
  assert(!reading.offSyllabus.some(item => item.word === 'apple'), 'a compulsory-education list word counts as known')
  assert(!reading.offSyllabus.some(item => /^(it's|generally|students|research)$/u.test(item.word)), 'family members count as known')
  assert(reading.familyKnown.some(item => item.word === 'generally' && item.base === 'general'))
  assert.equal(reading.properNouns >= 1, true, 'mid-sentence capitalised words are proper nouns, not off-syllabus')
  assert(reading.coverage > reading.strictCoverage)
  assert.equal(passageDifficulty(index, 'paper-mock-staff', { lexicon, minTokens: 5 }), null, 'staff paper hidden from public')
  assert(passageDifficulty(index, 'paper-mock-staff', { viewer: { staff: true }, lexicon, minTokens: 5 }))
  // 四分位差不到 3 个百分点的题型不分档（vocab-band-3：七选五、完形），阅读照常分。
  for (const [type, band] of Object.entries(DIFFICULTY_BANDS.byGroupType)) {
    assert.equal(bandFor(type, band.median) === null, band.easy - band.hard < MIN_BAND_SPREAD, `${type} banded only when the spread is wide enough`)
  }
  assert.equal(bandFor('reading', DIFFICULTY_BANDS.byGroupType.reading.hard - 0.01), 'hard')
  assert.equal(bandFor('sevenChoices', 0.5), null)
  assert.equal(bandFor('cloze', 0.5), null)
  assert.equal(difficulty.passages.find(item => item.groupType === 'cloze')?.band ?? null, null, 'cloze passages carry no band')
  // stray-5：覆盖率看 coverage，不看 kind（phraseForm 只说明有短语词条可指）。
  const phraseLexicon = { ...lexicon, classify: fold => fold === 'generally'
    ? { kind: 'phraseForm', base: 'w:generally-speaking', coverage: 'offList', coverageBase: null, lemma: 'generally', entryId: 'w:generally-speaking' }
    : lexicon.classify(fold) }
  const byCoverage = passageDifficulty(index, 'paper-gaokao-2025-a', { lexicon: phraseLexicon, minTokens: 5 }).passages.find(item => item.groupType === 'reading')
  assert(byCoverage.offSyllabus.some(item => item.word === 'generally'), 'a phrase form counts by its coverage class, not by kind')
  // 超纲词升了词条（indexTier offSyllabus，BUB-596）：词数、覆盖率、专名、超纲词清单和升条前一样；和已知词同形时算已知。
  {
    const promote = headword => [`w:${headword}`, { ...entries.get('w:acupuncturist'), entryId: `w:${headword}`, headword, indexTier: 'offSyllabus' }]
    const more = new Map([...entries, promote('acupuncturist'), promote('farber'), promote('students')])
    const student = more.get('w:student')
    more.set('w:student', { ...student, forms: [{ form: 'students', tags: ['plural'] }] })
    more.sharedForms = { students: ['w:students', 'w:student'] }
    const after = openOtterIndex({ filePath: path.join(directory, 'off-syllabus.sqlite') })
    after.syncEntries(more)
    indexPaper(after, paper('paper-gaokao-2025-a'), { match: createIndexMatcher(more), matcherVersion: 'test-1' })
    after.setMeta('index_enabled', '1')
    const promotedReading = passageDifficulty(after, 'paper-gaokao-2025-a', { lexicon: difficultyLexicon(more), minTokens: 5 })
      .passages.find(item => item.groupType === 'reading')
    for (const key of ['words', 'coverage', 'offSyllabus', 'properNouns', 'band']) assert.deepEqual(promotedReading[key], reading[key], key)
    assert(after.listPaperOccurrences('paper-gaokao-2025-a', {}).rows.some(row => row.entryId === 'w:acupuncturist'), 'the promoted word has occurrence rows')
    after.close()
  }
  console.log('ok passage difficulty: family known, proper nouns, staff visibility, narrow-spread types unbanded')

  // ---- collocations ----
  const publicColloc = collocations(index, 'w:effect', { headwordOf, minPairs: 2, minArticles: 2 })
  const positive = publicColloc.before.find(item => item.entryId === 'w:positive')
  assert(positive, 'positive effect is a collocation')
  // 真题 A 两句 + 第二段一句，真题 B 一句；模拟卷复用 A 的同一段落，按内容哈希去重不再计。
  assert.equal(positive.count, 4, 'reused passage in the mock paper is not counted twice')
  assert(publicColloc.after.some(item => item.entryId === 'w:on'), 'adjacent preposition after the word counts')
  assert.equal(positive.form, 'positive effect', 'shown as the literal form found in the papers')
  assert(phraseSpans(['look (sb/sth) up', 'take a look']).has('look up') && phraseSpans(['take a look']).has('take a look'))
  const withPhrase = collocations(index, 'w:effect', { headwordOf, minPairs: 2, minArticles: 2, phrases: phraseSpans(['have an effect on sth']) })
  assert(!withPhrase.after.some(item => item.entryId === 'w:on'), 'a pair already listed as a phrase entry is not repeated')
  assert.deepEqual(collocations(index, 'w:effect', { headwordOf, minPairs: 2, minArticles: 2, minFormShare: 1.01 }).before, [], 'no stable form, not shown')
  for (const example of positive.examples) {
    const points = [...example.text]
    assert.deepEqual(example.highlights.map(([a, b]) => points.slice(a, b).join('').toLowerCase()), ['positive', 'effect'], example.text)
    assert(example.label && example.groupId, 'example carries its source label')
  }
  assert(!publicColloc.before.some(item => item.entryId === 'w:negative'), 'negative only in one public article: below threshold')
  const staffColloc = collocations(index, 'w:effect', { viewer: { staff: true }, headwordOf, minPairs: 2, minArticles: 2 })
  assert(staffColloc.before.some(item => item.entryId === 'w:negative'), 'staff sees the soft-published paper too')
  assert(!publicColloc.before.some(item => item.entryId === 'w:a'), 'function words are not collocates unless adjacent prepositions')
  console.log('ok collocations: dedupe by passage hash, thresholds, function words, visibility')

  // ---- cloze co-options ----
  const co = clozeCoOptions(index, 'w:courage', { posOf, minTimes: 2, minArticles: 2 })
  assert.deepEqual(co.items.map(item => item.entryId), ['w:patience'], 'same part of speech only; observe (v.) dropped')
  assert.equal(co.items[0].times, 2, 'the mock paper reuses cloze A word for word: counted once; staff paper excluded')
  assert.equal(co.items[0].articles, 2)
  assert(!('isCorrect' in co.items[0]), 'no answer-derived data')
  console.log('ok cloze co-options: part of speech, dedupe, no answers')

  // ---- heard in listening ----
  const listeningFor = paperId => ({
    audioUrl: `/audio/${paperId}.mp3`,
    sentences: new Map([['s1', { start: 12.5, end: 14.1, textSha: paperId.endsWith('-b') ? 'ffffffffffffffff' : sentenceTextSha(listeningText) }]]),
    marks: new Map([['s1', [
      { type: 'linking', from: 17, to: 28, heard: 'ədres ðə', at: [13.0, 13.3] },
      { type: 'weak', from: 35, to: 43, heard: 'təmɑroʊ', at: [13.8, 14.0] },
    ]]]),
  })
  const heard = heardSentences(index, 'w:address', { listeningFor })
  assert.deepEqual(heard.items.map(item => item.paperId), ['paper-gaokao-2025-a'],
    'the mock paper plays the same sentence: listed once, gaokao first; paper b dropped (digest does not match the timing); staff paper hidden')
  const mockOnly = heardSentences(index, 'w:address', { listeningFor: paperId => paperId === 'paper-gaokao-2025-a' ? null : listeningFor(paperId) })
  assert.deepEqual(mockOnly.items.map(item => item.paperId), ['paper-mock-reuse'], 'a sentence that cannot be played does not hide the same one elsewhere')
  // 旧真题的录音稿有的挂在改错题组下（BUB-779）：先按题型挑行时也要出来。
  assert(index.tablesReady(), 'the group type filter only runs once the list tables are ready')
  const hang = (from, to) => index.db.exec(`UPDATE occurrence SET group_type = '${to}' WHERE group_type = '${from}'
    AND (paper_id, block_key) IN (SELECT paper_id, block_key FROM block WHERE block_kind = 'transcript')`)
  hang('listening', 'errorCorrection')
  assert.deepEqual(heardSentences(index, 'w:address', { listeningFor }), heard, 'a transcript hung under error correction is still heard')
  hang('errorCorrection', 'listening')
  assert.deepEqual(heard.items[0].target, [17, 24], 'block offsets: sentence start + in-sentence code points')
  assert.deepEqual(heard.items[0].marks.map(mark => mark.type), ['linking'], 'only marks touching the word')
  assert.equal(heard.items[0].start, 12.5)
  // 服务里 worker 只出时间（不读连读标记），主线程再给选中的句子补标记：结果要和一步算的一样。
  const bare = heardSentences(index, 'w:address', { listeningFor: paperId => ({ ...listeningFor(paperId), marks: undefined }) })
  assert(bare.items.every(item => item.marks.length === 0), 'worker side: no marks read')
  const store = { readForPaper: () => ({ segments: { m1: { accent: 'us', sentences: { s1: listeningFor('x').marks.get('s1') } } } }) }
  const joined = withConnectedSpeech(bare, store)
  assert.deepEqual(joined.items.map(item => item.marks), heard.items.map(item => item.marks), 'marks added on the main thread match')
  assert.equal(joined.items[0].accent, 'us')
  assert(bare.items.every(item => item.marks.length === 0), 'the cached worker result is not changed')
  for (const ok of ['/paper-assets/paper-gaokao-2024-i/latest/listening/playback.mp3', '/paper-assets/p/versions/v3/listening/playback.mp3']) assert.equal(allowedClipUrl(ok), ok)
  for (const bad of ['/paper-assets/../latest/listening/playback.mp3', '/paper-assets/./latest/listening/playback.mp3',
    'https://x.cn/paper-assets/p/latest/listening/playback.mp3', '/paper-assets/p/latest/listening/other.mp3', '/paper-assets/p/../q/latest/listening/playback.mp3', null]) {
    assert.equal(allowedClipUrl(bad), null, String(bad))
    assert.equal(sentenceClipUrl(bad, 1, 2), null, String(bad))
  }
  assert.equal(sentenceClipUrl('/paper-assets/p/versions/v3/listening/playback.mp3', 365.82, 368.2),
    '/paper-assets/p/versions/v3/listening/playback.mp3?clip=365.820,368.200')
  for (const [start, end] of [[2, 2], [3, 2], [-1, 2], [NaN, 2]]) assert.equal(sentenceClipUrl('/paper-assets/p/latest/listening/playback.mp3', start, end), null)
  assert(sameHeard('and yeah i picked many tree leaves', 'i smelled the flowers and yeah i picked many tree leaves'), 'one paper cuts the same recording into shorter sentences')
  assert(!sameHeard('i picked it', 'then i picked it up'), 'a few shared words are not the same recording')
  console.log('ok heard sentences: digest binding, marks near the word, visibility, order, one row per sentence')


  // ---- routes: not ready, bad input, viewer from the real context ----
  // 路由测试在本线程跑同一套计算（worker 本身见 verify-otter-insights-worker.mjs）。
  const rootDirForEngine = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..')
  const engine = createInsightsEngine({ rootDir: rootDirForEngine })
  // 元数据加载失败不留：下一次请求重新加载（词条目录坏了再修好，不用重启）。
  let loads = 0
  const flaky = createInsightsEngine({ rootDir: rootDirForEngine, loadMeta: async () => {
    loads++
    if (loads === 1) throw new Error('entries unreadable')
    return { lexicon, phrases: [], headwordOf: id => entries.get(id)?.headword ?? null, posOf: () => null }
  } })
  await assert.rejects(flaky.paperDifficulty(index, { paperId: 'paper-gaokao-2025-a', viewer: { staff: true } }), /entries unreadable/)
  assert((await flaky.paperDifficulty(index, { paperId: 'paper-gaokao-2025-a', viewer: { staff: true } })) !== undefined, 'the second request loads again')
  assert.equal(loads, 2)
  const inProcess = { call: (target, op, args) => Promise.resolve().then(() => engine[op](target, args)) }
  const routes = createOtterInsightRoutes({ logger: {}, insights: inProcess, precompute: { checkMs: 0 } })
  const call = async (pathname, context) => {
    const route = routes.find(item => item.method === 'GET' && item.pattern.test(pathname.split('?')[0]))
    const out = { status: 0, body: null, headers: {} }
    const response = { destroyed: false, writableEnded: false, writeHead(status, headers = {}) { out.status = status; out.headers = headers },
      end(text) { out.body = JSON.parse(text); this.writableEnded = true } }
    await route.handle({ request: {}, response, url: new URL(`http://x${pathname}`), match: route.pattern.exec(pathname), context })
    return out
  }
  const rootDir = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..')
  assert.equal((await call('/api/paper-dictionary/entries/w:effect/collocations', { rootDir, otterIndex: { ready: false } })).status, 503)
  assert.equal((await call('/api/paper-dictionary/entries/%E0/collocations', { rootDir, otterIndex: index })).status, 400)
  assert.equal((await call('/api/paper-dictionary/papers/paper-mock-staff/difficulty', { rootDir, otterIndex: index,
    session: { role: 'member', accountKind: 'human' } })).status, 404, 'members cannot see the staff paper')
  assert.equal((await call('/api/paper-dictionary/papers/paper-mock-staff/difficulty', { rootDir, otterIndex: index,
    session: { role: 'owner', accountKind: 'human' } })).status, 200, 'the Owner can')
  const tick = () => new Promise(resolve => setTimeout(resolve, 30))
  // 止血默认：要元数据的接口直接 503、不带 Retry-After，不读元数据、不算分档；听力那节照常。
  let pausedComputes = 0
  const paused = createOtterInsightRoutes({ logger: {}, metaRoutes: false, insights: { call: async (target, op) => {
    if (op === 'heard') return { entryId: 'w:effect', items: [] }
    pausedComputes++
    return null
  } } })
  const callPaused = async pathname => {
    const route = paused.find(item => item.method === 'GET' && item.pattern.test(pathname))
    const out = { status: 0, headers: {} }
    const response = { destroyed: false, writableEnded: false, writeHead(status, headers = {}) { out.status = status; out.headers = headers }, end() { this.writableEnded = true } }
    await route.handle({ request: {}, response, url: new URL(`http://x${pathname}`), match: route.pattern.exec(pathname), context: { rootDir: '/nonexistent', otterIndex: index } })
    return out
  }
  for (const pathname of ['/api/paper-dictionary/group-difficulty', '/api/paper-dictionary/papers/paper-gaokao-2025-a/difficulty',
    '/api/paper-dictionary/entries/w:effect/collocations', '/api/paper-dictionary/entries/w:effect/co-options']) {
    const out = await callPaused(pathname)
    assert.equal(out.status, 503, pathname)
    assert.equal(out.headers['retry-after'], undefined, `${pathname}: paused, no retry`)
  }
  assert.equal(pausedComputes, 0, 'paused routes never compute bands')
  assert.equal((await callPaused('/api/paper-dictionary/entries/w:effect/heard')).status, 200, 'heard needs no entry metadata')
  // heard：worker 只按索引过滤可见范围；撤卷后、对账前索引还留着的卷，主线程按当前读者再滤掉。worker 停用后回停用。
  const heardResult = { entryId: 'w:effect', shown: 2, truncated: false, items: ['paper-gaokao-2025-a', 'paper-mock-reuse'].map(paperId => ({
    paperId, sentenceId: 's1', target: [0, 4], marks: [], accent: null })) }
  const heardRoutes = (options = {}) => createOtterInsightRoutes({ logger: {}, insights: { call: async () => heardResult, ...options.insights },
    isHidden: id => id === 'paper-gaokao-2025-a', ...options })
  const callHeard = async (routeList, pathname) => {
    const route = routeList.find(item => item.method === 'GET' && item.pattern.test(pathname.split('?')[0]))
    const out = { status: 0, headers: {}, body: null }
    const response = { destroyed: false, writableEnded: false, writeHead(status, headers = {}) { out.status = status; out.headers = headers },
      end(text) { out.body = JSON.parse(text); this.writableEnded = true } }
    await route.handle({ request: {}, response, url: new URL(`http://x${pathname}`), match: route.pattern.exec(pathname), context: { rootDir, otterIndex: index } })
    return out
  }
  const withdrawn = await callHeard(heardRoutes(), '/api/paper-dictionary/entries/w:effect/heard')
  assert.deepEqual(withdrawn.body.items.map(item => item.paperId), ['paper-mock-reuse'], 'a paper the reader cannot see is dropped on the main thread')
  assert.equal(withdrawn.body.shown, 1)
  assert.equal(heardResult.items.length, 2, 'the worker result is not changed')
  const haltedHeard = await callHeard(heardRoutes({ insights: { halted: () => true } }), '/api/paper-dictionary/entries/w:effect/heard')
  assert.equal(haltedHeard.status, 503)
  assert.equal(haltedHeard.body.paused, true, 'heard is paused once the worker is halted')
  assert.equal(haltedHeard.headers['retry-after'], undefined)
  const bandsContext = { rootDir, otterIndex: index }
  // 索引没启用：503 不带 Retry-After（前端不重试，首页不会一直发请求）；后台在算：503 带 Retry-After。
  assert.equal((await call('/api/paper-dictionary/group-difficulty', { rootDir, otterIndex: { ready: false } })).headers['retry-after'], undefined)
  const computing = await call('/api/paper-dictionary/group-difficulty', bandsContext)
  assert.equal(computing.status, 503, 'first request starts the background run')
  assert.equal(computing.headers['retry-after'], '4')
  // The run is a real one: as long as the machine needs, not one fixed tick (BUB-778).
  let bandsAnswer = computing
  for (let i = 0; i < 1_000 && bandsAnswer.status === 503; i += 1) {
    await tick()
    bandsAnswer = await call('/api/paper-dictionary/group-difficulty', bandsContext)
  }
  const bandsBody = bandsAnswer.body
  assert(bandsBody.bandVersion && typeof bandsBody.groups === 'object')
  // 词典写入线程正在对账：不起新的分档计算，等对账完再算。
  let busyCalls = 0
  let reconciling = true
  const waiting = createOtterInsightRoutes({ logger: {}, precompute: { checkMs: 0 },
    insights: { call: async (target, op) => { if (op !== 'bands') return null; busyCalls++; return { groups: {}, publicGroups: {}, computed: 0, timing: {} } } } })
  const busyContext = { rootDir, otterIndex: Object.assign(Object.create(index), { writerState: () => ({ reconciling }) }) }
  Object.defineProperty(busyContext.otterIndex, 'ready', { get: () => true })
  const waitingRoute = waiting.find(item => item.pattern.test('/api/paper-dictionary/group-difficulty'))
  const hit = async () => {
    const out = { status: 0 }
    await waitingRoute.handle({ request: {}, url: new URL('http://x/api/paper-dictionary/group-difficulty'), match: [], context: busyContext,
      response: { destroyed: false, writableEnded: false, writeHead(status) { out.status = status }, end() { this.writableEnded = true } } })
    await tick()
    return out.status
  }
  assert.equal(await hit(), 503)
  assert.equal(busyCalls, 0, 'no band run starts while the writer reconciles')
  reconciling = false
  await hit()
  assert.equal(busyCalls, 1, 'the run starts once reconciling ends')
  // 有旧结果时，索引戳变了也至少隔 bandsMinIntervalMs 才重算（判义一批就变一次戳）。
  let clock = 0
  let runs = 0
  const throttled = createOtterInsightRoutes({ now: () => clock, bandsMinIntervalMs: 600_000,
precompute: { checkMs: 0 },
    insights: { call: async (target, op) => (op === 'bands' ? { run: ++runs, groups: {}, publicGroups: {}, computed: 0, timing: {} } : null) } })
  const callWith = async (routeList, pathname, context, request = {}) => {
    const route = routeList.find(item => item.method === 'GET' && item.pattern.test(pathname.split('?')[0]))
    const out = { status: 0, body: null }
    const response = { destroyed: false, writableEnded: false, writeHead(status) { out.status = status },
      end(text) { out.body = JSON.parse(text); this.writableEnded = true } }
    await route.handle({ request, response, url: new URL(`http://x${pathname}`), match: route.pattern.exec(pathname.split('?')[0]), context })
    return out
  }
  const bandsOnce = async () => { const out = await callWith(throttled, '/api/paper-dictionary/group-difficulty', bandsContext); await tick(); return out }
  assert.equal((await bandsOnce()).status, 503)
  assert.equal((await bandsOnce()).body.run, 1)
  indexPaper(index, paper('paper-gaokao-2025-c'), options)
  clock = 60_000
  assert.equal((await bandsOnce()).body.run, 1, 'a new index stamp within the interval keeps serving the old map')
  clock = 700_000
  await bandsOnce()
  assert.equal((await bandsOnce()).body.run, 2, 'after the interval the map is recomputed')
  index.removePaper('paper-gaokao-2025-c')
  const direct = await groupDifficulties(index, { lexicon, minTokens: 5 })
  const readingBand = direct.groups['group:paper-gaokao-2025-a:reading-a']
  assert(readingBand && ['easy', 'medium', 'hard'].includes(readingBand.band) && readingBand.coverage > 0)
  assert(!Object.keys(direct.groups).some(id => id.includes('paper-mock-staff')), 'staff papers stay out of the public map')
  assert(Object.keys((await groupDifficulties(index, { viewer: { staff: true }, lexicon, minTokens: 5 })).groups).some(id => id.includes('paper-mock-staff')))
  // 按卷缓存：第二遍不重算；新进一卷只算那一卷；撤卷后从缓存和结果里消失；公开和员工共用同一份缓存。
  const paperCache = new Map()
  let slowest = 0
  let lastYield = heldNow()
  const measuredPause = () => {
    slowest = Math.max(slowest, heldNow() - lastYield)
    return new Promise(resolve => setImmediate(() => { lastYield = heldNow(); resolve() }))
  }
  const first = await groupDifficulties(index, { viewer: { staff: true }, lexicon, minTokens: 5, cache: paperCache, pause: measuredPause })
  assert(first.computed >= 3)
  assert(slowest < 50, `one paper blocks the event loop under 50 ms (was ${slowest.toFixed(1)} ms)`)
  const publicFromShared = await groupDifficulties(index, { lexicon, minTokens: 5, cache: paperCache })
  assert.equal(publicFromShared.computed, 0, 'unchanged papers come from the cache')
  assert(!Object.keys(publicFromShared.groups).some(id => id.includes('paper-mock-staff')), 'the shared cache does not leak staff papers to the public')
  // 算到一半，一份公开卷被重建成软发布：这一轮公开结果里不能有它，也不能按旧键留在缓存里。
  const raceCache = new Map()
  let flipped = false
  const flipOnce = () => {
    if (!flipped) {
      flipped = true
      indexPaper(index, { ...paper('paper-gaokao-2025-a'), visibility: 'staff', versionName: 'v2', publicationDigest: 'sha256:a-v2' }, options)
    }
    return new Promise(resolve => setImmediate(resolve))
  }
  const raced = await groupDifficulties(index, { lexicon, minTokens: 5, cache: raceCache, pause: flipOnce })
  assert(flipped)
  assert(!raced.groups['group:paper-gaokao-2025-a:reading-a'], 'a paper turned staff mid-run is not served to the public')
  assert(raced.computed > 0 && raceCache.get('paper-gaokao-2025-a').key.startsWith('v1|'), 'the old version\'s result stands in until the next run')
  const settled = await groupDifficulties(index, { lexicon, minTokens: 5, cache: raceCache })
  assert.equal(settled.computed, 1, 'the next run computes only the paper that moved')
  assert(!settled.groups['group:paper-gaokao-2025-a:reading-a'])
  assert(raceCache.get('paper-gaokao-2025-a').key.startsWith('v2|'))
  assert((await groupDifficulties(index, { viewer: { staff: true }, lexicon, minTokens: 5, cache: raceCache })).groups['group:paper-gaokao-2025-a:reading-a'])
  indexPaper(index, paper('paper-gaokao-2025-a'), options)
  indexPaper(index, paper('paper-gaokao-2025-d'), options)
  const withNew = await groupDifficulties(index, { lexicon, minTokens: 5, cache: paperCache })
  assert.equal(withNew.computed, 1, 'only the newly indexed paper is computed')
  assert(withNew.groups['group:paper-gaokao-2025-d:reading-a'])
  index.removePaper('paper-gaokao-2025-d')
  assert(!(await groupDifficulties(index, { lexicon, minTokens: 5, cache: paperCache })).groups['group:paper-gaokao-2025-d:reading-a'])
  assert(!paperCache.has('paper-gaokao-2025-d'), 'withdrawn papers leave the cache')
  // BUB-563：难度只看命中哪个词条。普通判义写回后一份不重算、匹配戳也不变；歧义组定下只重算那一份；算到一半有卷被判，
  // 那份卷照样有难度标签。防住的错误：集中判义时整批卷每分钟重算，还没算完的几十秒里接口回「还在计算」。
  {
    const own = new Map([...entries, ...[['leaf', ['leaves']], ['leave', ['leaves']]].map(([headword, forms]) => [`w:${headword}`, { ...entries.get('w:study'),
      entryId: `w:${headword}`, headword, forms: forms.map(form => ({ form, tags: [] })) }])])
    const ownLexicon = difficultyLexicon(own)
    const judged = openOtterIndex({ filePath: path.join(directory, 'judged.sqlite') })
    judged.syncEntries(own)
    const ownOptions = { match: createIndexMatcher(own), matcherVersion: 'test-1' }
    for (const id of ['paper-gaokao-2025-a', 'paper-gaokao-2025-b']) indexPaper(judged, paper(id, { passage: `${shared} The leaves can study.` }), ownOptions)
    judged.setMeta('index_enabled', '1')
    const rowOf = (paperId, surface) => judged.db.prepare(`SELECT o.*, b.block_hash FROM occurrence o JOIN block b ON b.paper_id = o.paper_id AND b.block_key = o.block_key
      WHERE o.paper_id = ? AND o.surface = ? ORDER BY o.id LIMIT 1`).get(paperId, surface)
    const judge = (paperId, surface) => {
      const row = rowOf(paperId, surface)
      const { accepted } = judged.writeSenseAnnotations([{ paperId, blockKey: row.block_key, sentence: row.sentence, start: row.start_cp, end: row.end_cp,
        entryId: row.entry_id, senseId: `${row.entry_id}#s1`, blockHash: row.block_hash }], { source: 'agent', ruleVersion: 'test-1' })
      assert.equal(accepted.length ?? accepted, 1)
      return row
    }
    const cache = new Map()
    const run = extra => groupDifficulties(judged, { lexicon: ownLexicon, minTokens: 5, cache, ...extra })
    assert.equal((await run()).computed, 2)
    const stamp = matchStampOf(judged)
    const generation = judged.generation
    assert.equal(judge('paper-gaokao-2025-a', 'study').ambiguous, 0)
    assert(judged.generation > generation, 'a write-back moves the generation')
    assert.equal(matchStampOf(judged), stamp, 'an ordinary judgement leaves the match stamp alone')
    assert.equal((await run()).computed, 0, 'an ordinary judgement recomputes nothing')
    assert.equal(judge('paper-gaokao-2025-a', 'leaves').ambiguous, 1)
    assert.notEqual(matchStampOf(judged), stamp, 'settling an ambiguous place changes what is matched')
    const settledRun = await run()
    assert.equal(settledRun.computed, 1, 'only the paper whose ambiguous place settled')
    assert.deepEqual(settledRun.groups, (await groupDifficulties(judged, { lexicon: ownLexicon, minTokens: 5 })).groups, 'the cached map equals a fresh one')
    cache.clear()
    let settledMidway = false
    const midway = await run({ pause: async () => {
      if (!settledMidway) judge('paper-gaokao-2025-b', 'leaves')
      settledMidway = true
    } })
    assert(settledMidway && midway.groups['group:paper-gaokao-2025-b:reading-a'] && midway.groups['group:paper-gaokao-2025-a:reading-a'],
      'papers judged during the run keep their label')
    // 行数还在补的那一刻算出的戳不记住：补完（generation 不变）后换成补好的。
    const { occurrence_count: count } = judged.db.prepare("SELECT occurrence_count FROM paper_index WHERE paper_id = 'paper-gaokao-2025-a'").get()
    const settledStamp = matchStampOf(judged)
    judged.setMeta('generation', String(judged.generation + 1))
    judged.db.exec("UPDATE paper_index SET occurrence_count = NULL WHERE paper_id = 'paper-gaokao-2025-a'")
    assert.notEqual(matchStampOf(judged), settledStamp)
    judged.db.prepare("UPDATE paper_index SET occurrence_count = ? WHERE paper_id = 'paper-gaokao-2025-a'").run(count)
    assert.equal(matchStampOf(judged), settledStamp, 'a stamp taken while row counts are being filled is not kept')
    judged.close()
    console.log('ok difficulty and judging: an ordinary judgement recomputes nothing, a settled place only its paper, labels stay during a run')
  }
  console.log('ok insight routes: 503 before the index is enabled, group difficulty in the background, 400 on bad input, viewer from context')

  // ---- 搭配、完形同组的全库预算 ----
  // 一遍扫和逐词算法同口径（门槛放低，测试库小）。
  const variants = {}
  const lowParams = { ...ENTRY_SCAN_PARAMS, minPairs: 2, minArticles: 2, minTimes: 1, minCoArticles: 1 }
  for (const viewer of [{ staff: true }, { staff: false }]) {
    const scan = await scanEntryInsights(index, { viewer, headwordOf, posOf, params: lowParams })
    const ids = index.db.prepare('SELECT DISTINCT entry_id FROM occurrence WHERE ambiguous = 0').all().map(row => row.entry_id)
    let compared = 0
    for (const id of ids) {
      const one = collocations(index, id, { viewer, headwordOf, minPairs: 2, minArticles: 2 })
      const mine = scan.collocations[id] ?? { before: [], after: [] }
      for (const side of ['before', 'after']) {
        // 例句取哪一句不比（逐词算法取的是查询里先到的那句）。
        const sig = list => list.map(item => [item.entryId, item.form, item.count, item.articles, item.score].join('|'))
        assert.deepEqual(sig(mine[side]), sig(one?.before ? one[side] : []), `${id} ${side} (${viewer.staff ? 'staff' : 'public'})`)
        compared += one?.[side]?.length ?? 0
      }
      const co = clozeCoOptions(index, id, { viewer, posOf, minTimes: 1, minArticles: 1 })
      assert.deepEqual((scan.coOptions[id]?.items ?? []).map(item => `${item.entryId}|${item.times}|${item.articles}`),
        (co?.items ?? []).map(item => `${item.entryId}|${item.times}|${item.articles}`), `${id} co-options`)
    }
    assert(compared > 0, 'some collocations to compare')
    const examplePapers = Object.values(scan.collocations).flatMap(item => [...item.before, ...item.after]).flatMap(item => item.examples.map(example => example.paperId))
    if (!viewer.staff) assert(!examplePapers.includes('paper-mock-staff'), 'the public variant only comes from papers students can see')
    variants[viewer.staff ? 'staff' : 'public'] = scan
  }
  // 员工、公开两份一遍扫完，和分开扫一样。
  const both = await scanEntryInsights(index, { viewers: { staff: { staff: true }, public: { staff: false } }, headwordOf, posOf, params: lowParams })
  for (const name of ['staff', 'public']) {
    assert.deepEqual(JSON.parse(JSON.stringify(both[name])), JSON.parse(JSON.stringify(variants[name])), `${name}: one walk for both variants equals separate scans`)
  }
  const negative = variant => variant.collocations['w:effect'].before.find(item => item.entryId === 'w:negative')?.count ?? 0
  assert(negative(variants.staff) > negative(variants.public), 'staff counts include the staff paper, public counts do not')
  // 同一句、同一道完形题先在员工卷里出现（按 paper_id 排在前面）、后在公开卷里出现：公开份的例句、次数和篇数只来自公开卷，
  // 和没有这份员工卷时完全一样；员工份的例句取先见到的员工卷。
  indexPaper(index, paper('paper-a-staff', { visibility: 'staff', cloze: clozeText('paper-gaokao-2025-a') }), options)
  const withEarlyStaff = await scanEntryInsights(index, { viewers: { staff: { staff: true }, public: { staff: false } }, headwordOf, posOf, params: lowParams })
  assert.deepEqual(JSON.parse(JSON.stringify(withEarlyStaff.public)), JSON.parse(JSON.stringify(variants.public)),
    'a sentence seen first in a staff paper still counts for the public variant, from the public paper only')
  const paperIdsIn = variant => JSON.stringify(variant).match(/"paperId":"[^"]+"/gu) ?? []
  assert(!paperIdsIn(withEarlyStaff.public).some(id => id.includes('paper-a-staff')), 'no public example from the staff paper')
  assert(paperIdsIn(withEarlyStaff.staff).some(id => id.includes('paper-a-staff')), 'the staff variant takes the staff paper seen first')
  index.removePaper('paper-a-staff')
  // 结果文件：版本或参数对不上当没有；写了能读回来。
  const precomputedPath = path.join(directory, 'otter-insights-precomputed.json')
  const fresh = createInsightsEngine({ rootDir: rootDirForEngine, precomputedPath, scanParams: lowParams, loadMeta: async () => ({ lexicon, phrases: new Set(), headwordOf, posOf }) })
  assert.equal(fresh.collocations(null, { entryId: 'w:effect', viewer: { staff: true } }), null, 'no file: nothing to show, never computed at request time')
  assert.equal(fresh.precomputeStatus(), null)
  const done = await fresh.precompute(index, { generation: 'g7' })
  assert.equal(done.generation, 'g7')
  assert(done.fileBytes > 0 && done.writeError === null)
  const reread = createInsightsEngine({ rootDir: rootDirForEngine, precomputedPath, scanParams: lowParams })
  assert.equal(reread.precomputeStatus().generation, 'g7', 'a restart reads the file instead of scanning again')
  for (const viewer of [{ staff: true }, { staff: false }]) {
    const fromFile = reread.collocations(null, { entryId: 'w:effect', viewer })
    assert.deepEqual(fromFile.before.map(item => item.entryId), variants[viewer.staff ? 'staff' : 'public'].collocations['w:effect'].before.map(item => item.entryId))
    assert(fromFile.before.length && fromFile.before[0].examples[0].text, 'examples come back with their sentence')
    assert.deepEqual(reread.coOptions(null, { entryId: 'w:courage', viewer }), fresh.coOptions(null, { entryId: 'w:courage', viewer }))
  }
  assert(reread.coOptions(null, { entryId: 'w:courage', viewer: { staff: true } }).items.length, 'co-options survive the file')
  assert.equal(createInsightsEngine({ rootDir: rootDirForEngine, precomputedPath }).precomputeStatus(), null, 'other scan parameters: the file is ignored')
  assert.deepEqual(reread.collocations(null, { entryId: 'w:nothing-here', viewer: { staff: false } }).before, [], 'an entry without results answers empty')
  const [headerLine, ...lines] = readFileSync(precomputedPath, 'utf8').split('\n')
  const header = JSON.parse(headerLine)
  assert.equal(header.generation, 'g7')
  assert(lines.filter(Boolean).every(line => /^(staff|public)\t(collocations|coOptions)\t[wp]:[^\t]+\t\{/u.test(line)), 'one line per entry, variant and kind')
  for (const broken of [[{ ...header, version: 'otter-entry-insights-0' }, lines], [{ ...header, params: { ...header.params, minScore: 6 } }, lines],
    [header, [...lines, 'teachers\tcollocations\tw:x\t{}']], [header, [...lines, 'staff\tcollocations']]]) {
    writeFileSync(precomputedPath, [JSON.stringify(broken[0]), ...broken[1]].join('\n'))
    assert.equal(readPrecomputed(precomputedPath, lowParams), null, 'wrong version / params / a bad line counts as absent')
  }
  writeFileSync(precomputedPath, '{not json')
  assert.equal(createInsightsEngine({ rootDir: rootDirForEngine, precomputedPath }).precomputeStatus(), null)
  console.log('ok entry precompute: one scan equals the per-entry algorithm, public variant, file version / params / restart')

  // 路由：只读预算结果；没有时 503 不带 Retry-After；例句按当前读者再滤，没有可显示例句的搭配不出。
  const sample = { entryId: 'w:effect', frequency: 9, before: [
    { entryId: 'w:positive', form: 'positive effect', examples: [{ paperId: 'paper-gaokao-2025-a' }] },
    { entryId: 'w:negative', form: 'negative effect', examples: [{ paperId: 'paper-gaokao-2025-a' }, { paperId: 'paper-gaokao-2025-b' }] },
  ], after: [] }
  const coSample = { entryId: 'w:courage', questions: 3, items: [{ entryId: 'w:patience', example: { paperId: 'paper-gaokao-2025-a' } },
    { entryId: 'w:honesty', example: { paperId: 'paper-gaokao-2025-b' } }] }
  let stored = null
  const lookups = createOtterInsightRoutes({ logger: {}, precompute: { checkMs: 0 }, isHidden: id => id === 'paper-gaokao-2025-a',
    insights: { call: async (target, op) => (op === 'collocations' ? stored && sample : op === 'coOptions' ? stored && coSample
      : op === 'precomputeStatus' ? stored : null) } })
  const lookup = pathname => callWith(lookups, pathname, { rootDir, otterIndex: index })
  const none = await callHeard(lookups, '/api/paper-dictionary/entries/w:effect/collocations')
  assert.equal(none.status, 503)
  assert.equal(none.headers['retry-after'], undefined, 'no precomputed results: the section is not shown, no retry')
  stored = { generation: 'g1', scannedAt: new Date().toISOString() }
  const shown = (await lookup('/api/paper-dictionary/entries/w:effect/collocations')).body
  assert.deepEqual(shown.before.map(item => item.entryId), ['w:negative'], 'a collocation left without a visible example is dropped')
  assert.deepEqual(shown.before[0].examples.map(example => example.paperId), ['paper-gaokao-2025-b'])
  assert.deepEqual((await lookup('/api/paper-dictionary/entries/w:courage/co-options')).body.items.map(item => item.entryId), ['w:honesty'])
  assert.equal(sample.before.length, 2, 'the worker result is not changed')
  console.log('ok precomputed routes: no file 503 without retry, examples filtered for the reader')

  // 听力原文点词（BUB-564）：参数原样交给 worker；看不到的卷不问 worker；要登录。
  const asked = []
  const namers = createOtterInsightRoutes({ logger: {}, precompute: { checkMs: 0 }, isHidden: id => id === 'paper-gaokao-2025-a',
    insights: { call: async (target, op, args) => { asked.push([op, args]); return { nameMark: null, phrase: { entryId: 'w:p', senseId: 'w:p#s1' } } } } })
  const near = (paper, extra = {}) => callWith(namers, `/api/paper-dictionary/name-near?${new URLSearchParams({ paper, group: 'g:1', w: 'Rose', before: 'Hi, ', after: '.' })}`,
    { rootDir, otterIndex: index, ...extra })
  assert.deepEqual((await near('paper-gaokao-2025-b')).body, { nameMark: null, phrase: { entryId: 'w:p', senseId: 'w:p#s1' } })
  assert.deepEqual(asked, [['nameNear', { paperId: 'paper-gaokao-2025-b', groupId: 'g:1', word: 'Rose', before: 'Hi, ', after: '.', staff: asked[0][1].staff }]])
  assert.deepEqual((await near('paper-gaokao-2025-a')).body, { nameMark: null, phrase: null })
  assert.equal((await near('paper-gaokao-2025-b', { authMode: 'enforced', session: null })).status, 401)
  assert.equal((await near('!')).status, 400)
  assert.equal(asked.length, 1)
  // 服务器忙没查完（BUB-765）：回记号，不当成「没有」；别的错照旧 503。再查那次多等一会儿。
  const waits = []
  const busy = code => createOtterInsightRoutes({ logger: {}, precompute: { checkMs: 0 }, isHidden: () => false,
    insights: { call: async (target, op, args, { timeoutMs } = {}) => { waits.push(timeoutMs); throw Object.assign(new Error('busy'), { code }) } } })
  const nearUrl = `/api/paper-dictionary/name-near?${new URLSearchParams({ paper: 'paper-gaokao-2025-b', group: 'g:1', w: 'lot' })}`
  const unanswered = await callWith(busy('OTTER_INSIGHTS_TIMEOUT'), nearUrl, { rootDir, otterIndex: index })
  assert.deepEqual([unanswered.status, unanswered.body], [200, { nameMark: null, phrase: null, placePending: true }])
  await callWith(busy('OTTER_INSIGHTS_TIMEOUT'), nearUrl, { rootDir, otterIndex: index }, { headers: { 'x-eqb-retry': 'place' } })
  assert.equal((await callWith(busy('OTTER_INSIGHTS_DOWN'), nearUrl, { rootDir, otterIndex: index })).status, 503)
  assert.deepEqual(waits, [300, 1500, 300])
  console.log('ok name-near route')

  // 调度：没有结果马上扫；有结果时索引戳变了要静置 10 分钟、离上次扫至少 6 小时；对账时不扫；失败 10 分钟后再试。
  let now = 0
  let status = null
  let scans = 0
  let failNext = false
  let writerReconciling = false
  const stampIndex = { ready: true, generation: 1, db: index.db, writerState: () => ({ reconciling: writerReconciling }) }
  const scheduled = createOtterInsightRoutes({ logger: {}, now: () => now, precompute: { checkMs: 0 }, insights: { call: async (target, op, args) => {
    if (op === 'precomputeStatus') return status
    if (op === 'precompute') {
      scans++
      if (failNext) { failNext = false; throw new Error('scan failed') }
      status = { generation: args.generation, scannedAt: new Date(now).toISOString() }
      return { ...status, ms: 1, scannedRows: 1, entries: { staff: 0, public: 0 }, coOptionEntries: { staff: 0, public: 0 } }
    }
    return null
  } } })
  const publish = version => {
    indexPaper(index, { ...paper('paper-mock-reuse', { tier: 'mock' }), versionName: `v${version}`, publicationDigest: `sha256:v${version}` }, options)
    stampIndex.generation = version
  }
  const visit = async () => { await callWith(scheduled, '/api/paper-dictionary/entries/w:effect/collocations', { rootDir, otterIndex: stampIndex }); await tick() }
  writerReconciling = true
  await visit()
  await visit()
  assert.equal(scans, 0, 'no scan while the writer reconciles')
  writerReconciling = false
  failNext = true
  await visit()
  assert.equal(scans, 1, 'no results yet: scan at once')
  now += 5 * 60_000
  await visit()
  assert.equal(scans, 1, 'a failed scan is retried after 10 minutes, not at once')
  now += 5 * 60_000
  await visit()
  assert.equal(scans, 2)
  await visit()
  assert.equal(scans, 2, 'same generation: no scan')
  // 只写了判义（generation 变、命中没变）：过多久都不重扫，这遍扫描不看义项（BUB-563）。
  stampIndex.generation = 101
  now += 20 * 60 * 60_000
  await visit()
  now += 11 * 60_000
  await visit()
  assert.equal(scans, 2, 'judging alone never starts another scan')
  publish(2)
  now += 361 * 60_000
  await visit()
  assert.equal(scans, 2, 'a paper changed: wait until it is quiet for 10 minutes')
  now += 5 * 60_000
  publish(3)
  await visit()
  now += 9 * 60_000
  await visit()
  assert.equal(scans, 2, 'another change restarts the quiet period')
  now += 60_000
  await visit()
  assert.equal(scans, 3, 'quiet for 10 minutes and over 6 hours since the last scan')
  assert.equal(status.generation, matchStampOf(stampIndex))
  publish(4)
  await visit()
  now += 15 * 60_000
  await visit()
  assert.equal(scans, 3, 'at least 6 hours between full scans')
  now += 344 * 60_000
  await visit()
  assert.equal(scans, 3)
  now += 60_000
  await visit()
  assert.equal(scans, 4)
  console.log('ok precompute schedule: immediate without results, 10-minute quiet, 6-hour spacing, waits for the writer, retries failures')

  index.close()
} finally {
  rmSync(directory, { recursive: true, force: true })
}
