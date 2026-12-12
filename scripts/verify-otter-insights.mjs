#!/usr/bin/env node
// 獭獭词典第二档（篇章词汇难度、真题高频搭配、完形常同组选项、听真题里怎么读、导题疑似错字）。防住的错误：
// - 软发布卷的篇章、搭配、听力句子漏给公开用户；
// - 同一篇文章被多份卷复用时搭配和同组选项次数虚高；
// - 听力原文改过（摘要对不上）后还拿旧时间去播，或连读标记套到别的词上；
// - 缩写、屈折、派生被当成超纲词；只有教材词表标记的词条被算成认识、义务教育词表的词被算成超纲；
// - 专名、带大写的词被报成识别错字。
import { allowedClipUrl } from '../shared/paper-dictionary/audioUrl.mjs'
import assert from 'node:assert/strict'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openOtterIndex } from '../server/paper-dictionary/otterIndex.mjs'
import { createIndexMatcher, indexPaper, sentenceTextSha } from '../server/paper-dictionary/otterIndexer.mjs'
import {
  DIFFICULTY_BANDS, MIN_BAND_SPREAD, bandFor, clozeCoOptions, collocations, difficultyLexicon, groupDifficulties, heardSentences,
  logDice, passageDifficulty, phraseSpans,
} from '../server/paper-dictionary/otterInsights.mjs'
import { otterViewerFromRequest } from '../server/paper-dictionary/otterViewer.mjs'
import { createOtterInsightRoutes, withConnectedSpeech } from '../server/paper-dictionary/otterInsightRoutes.mjs'
import { createInsightsEngine } from '../server/paper-dictionary/otterInsightsEngine.mjs'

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
  assert.deepEqual(heard.items.map(item => item.paperId).sort(), ['paper-gaokao-2025-a', 'paper-mock-reuse'],
    'paper b dropped: transcript digest does not match the timing; staff paper hidden')
  assert.equal(heard.items[0].paperId, 'paper-gaokao-2025-a', 'gaokao first')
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
  }
  console.log('ok heard sentences: digest binding, marks near the word, visibility, order')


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
  await assert.rejects(flaky.coOptions(index, { entryId: 'w:courage', viewer: { staff: true } }), /entries unreadable/)
  assert((await flaky.coOptions(index, { entryId: 'w:courage', viewer: { staff: true } })) !== undefined, 'the second request loads again')
  assert.equal(loads, 2)
  const inProcess = { call: (target, op, args) => Promise.resolve().then(() => engine[op](target, args)) }
  const routes = createOtterInsightRoutes({ logger: {}, insights: inProcess })
  const call = async (pathname, context) => {
    const route = routes.find(item => item.method === 'GET' && item.pattern.test(pathname))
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
    const route = routeList.find(item => item.method === 'GET' && item.pattern.test(pathname))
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
  await tick()
  const bandsBody = (await call('/api/paper-dictionary/group-difficulty', bandsContext)).body
  assert(bandsBody.bandVersion && typeof bandsBody.groups === 'object')
  // 词典写入线程正在对账：不起新的分档计算，等对账完再算。
  let busyCalls = 0
  let reconciling = true
  const waiting = createOtterInsightRoutes({ logger: {}, insights: { call: async () => { busyCalls++; return { groups: {}, publicGroups: {}, computed: 0, timing: {} } } } })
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
    insights: { call: async () => ({ run: ++runs, groups: {}, publicGroups: {}, computed: 0, timing: {} }) } })
  const callWith = async (routeList, pathname, context) => {
    const route = routeList.find(item => item.method === 'GET' && item.pattern.test(pathname))
    const out = { status: 0, body: null }
    const response = { destroyed: false, writableEnded: false, writeHead(status) { out.status = status },
      end(text) { out.body = JSON.parse(text); this.writableEnded = true } }
    await route.handle({ request: {}, response, url: new URL(`http://x${pathname}`), match: route.pattern.exec(pathname), context })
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
  let lastYield = performance.now()
  const measuredPause = () => {
    slowest = Math.max(slowest, performance.now() - lastYield)
    return new Promise(resolve => setImmediate(() => { lastYield = performance.now(); resolve() }))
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
  assert.notEqual(raceCache.get('paper-gaokao-2025-a')?.key?.split('|')[0], 'v1', 'a result computed for the old version is not kept')
  assert(!(await groupDifficulties(index, { lexicon, minTokens: 5, cache: raceCache })).groups['group:paper-gaokao-2025-a:reading-a'])
  assert((await groupDifficulties(index, { viewer: { staff: true }, lexicon, minTokens: 5, cache: raceCache })).groups['group:paper-gaokao-2025-a:reading-a'])
  indexPaper(index, paper('paper-gaokao-2025-a'), options)
  indexPaper(index, paper('paper-gaokao-2025-d'), options)
  const withNew = await groupDifficulties(index, { lexicon, minTokens: 5, cache: paperCache })
  assert.equal(withNew.computed, 1, 'only the newly indexed paper is computed')
  assert(withNew.groups['group:paper-gaokao-2025-d:reading-a'])
  index.removePaper('paper-gaokao-2025-d')
  assert(!(await groupDifficulties(index, { lexicon, minTokens: 5, cache: paperCache })).groups['group:paper-gaokao-2025-d:reading-a'])
  assert(!paperCache.has('paper-gaokao-2025-d'), 'withdrawn papers leave the cache')
  const routeContext = { rootDir, otterIndex: index }
  const frequencyNow = async () => (await call('/api/paper-dictionary/entries/w:effect/collocations', routeContext)).body.frequency
  const beforeRemoval = await frequencyNow()
  assert.equal(await frequencyNow(), beforeRemoval)
  index.removePaper('paper-gaokao-2025-b')
  assert(await frequencyNow() < beforeRemoval, 'a withdrawn paper drops out of cached results at once')
  console.log('ok insight routes: 503 before the index is enabled, group difficulty in the background, 400 on bad input, viewer from context, cache follows withdrawals')

  index.close()
} finally {
  rmSync(directory, { recursive: true, force: true })
}
