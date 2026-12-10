#!/usr/bin/env node
// 贴一段英文找原卷（F1，片段指纹侧库 passage-locate.sqlite）。防住的错误：
// - 8 个词连续相同却没召回（winnowing 保证失效），或者不到 8 个词也去查；
// - 老师贴来的「带空的原文」（56. ______）、「填好答案的版本」、带一两个错字的版本找不到原卷；
// - 返回填好答案的全文、听力原文，贴一句就能套出语法填空/完形答案或作答前看到原文；
// - 同一篇被几套卷复用时拆成几条，或真题没排在前面；
// - 软发布卷漏给会员，或旧版本（已被新版本顶替）还能被搜到；
// - 默认没关、关着也建库；发布/返修/撤卷后侧库没跟上；
// - 接口不限速。
import './lib/reviewTestLockRoot.mjs'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import {
  PASSAGE_LOCATE_MIN_WORDS, countEnglishWords, isPassageLocateQuery, shingleHashes, tokenize, winnow, words,
} from '../shared/passage-locate/fingerprint.mjs'
import { openPassageLocateIndex } from '../server/search/passageLocateIndex.mjs'
import { completedText, createPassageLocateService, passageUnits } from '../server/search/passageLocateService.mjs'
import { createPassageLocateRoutes } from '../server/search/passageLocateRoutes.mjs'
import { withPublicationReader } from '../server/paper-canonical/visibility.mjs'
import { runRoutes } from '../server/router/index.mjs'
import { createRuntimeState } from '../server/runtimeState.mjs'
import { excerptHighlightTerms, excerptSegments, passageLocateHits, passageLocateSummary, shouldUsePassageLocate } from '../app/src/concierge/passageLocateHits.ts'

const root = path.resolve(import.meta.dirname, '..')
const fixtures = path.join(root, 'test-fixtures', 'retired-paper-assets')

// 退役的真题资产（32 套）按发布索引读到的同一形状（agent paper detail 的 groups）拼出来。
function fixturePaper(id, { paperId = id, tier = 'gaokao', visibility = 'public', version = 'v1' } = {}) {
  const asset = JSON.parse(readFileSync(path.join(fixtures, id, 'latest', 'paper-asset.json'), 'utf8'))
  const keyFile = path.join(fixtures, id, 'latest', 'answer-key.json')
  const answers = asset.answerKey?.answers ?? (existsSync(keyFile) ? JSON.parse(readFileSync(keyFile, 'utf8')).answers : {})
  const groups = Object.values(asset.content.groups).map(group => ({
    ...group,
    questions: (group.questionIds ?? []).map(questionId => {
      const question = asset.content.questions[questionId]
      return { questionId, number: question.questionNo, stem: question.stem ?? '', options: question.options ?? [],
        answer: answers?.[questionId]?.answer ?? null }
    }),
  }))
  return { paperId, title: asset.paper?.title ?? paperId, groups, versionName: version,
    publicationDigest: `sha256:${paperId}:${version}`, visibility, tier, year: Number(/20\d\d/u.exec(id)?.[0]) || null }
}

const directory = realpathSync(mkdtempSync(path.join(tmpdir(), 'eqb-passage-locate-')))
const everyone = () => true

try {
  // ---- normalization and the winnowing guarantee ----
  assert.deepEqual(words('It is common for them __56__ (hold) during the 56. ______ Spring Festival… Don’t （使绕道） stop.'),
    ['it', 'is', 'common', 'for', 'them', 'during', 'the', 'spring', 'festival', "don't", 'stop'],
    'blank markers, numbers, hint words, Chinese glosses and punctuation are not words; curly apostrophes fold')
  const text = 'Daji… “ＡＢＣ” isn’t here.'
  for (const token of tokenize(text)) {
    assert.equal(text.slice(token.start, token.end).normalize('NFKC').toLowerCase().replace(/’/gu, "'"), token.word,
      'token offsets point back into the original text even when NFKC changes its length')
  }
  assert.equal(countEnglishWords('这句话里只有 seven English words in it here now'), 7)
  assert.equal(isPassageLocateQuery('only seven English words in it here'), false)
  assert.equal(isPassageLocateQuery('now there are exactly eight English words here'), true)
  assert.equal(PASSAGE_LOCATE_MIN_WORDS, 8)
  // Any 8 shared consecutive words share a fingerprint (k = 5, w = 4), wherever they sit.
  const vocabulary = Array.from({ length: 300 }, (_, index) => `w${index.toString(36)}x`.replace(/\d/gu, d => 'abcdefghij'[d]))
  let seed = 7
  const random = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648
  for (let trial = 0; trial < 300; trial++) {
    const doc = Array.from({ length: 60 + Math.floor(random() * 200) }, () => vocabulary[Math.floor(random() * vocabulary.length)])
    const at = Math.floor(random() * (doc.length - 8))
    const query = doc.slice(at, at + 8)
    const fingerprints = new Set(winnow(shingleHashes(doc)))
    assert.ok(shingleHashes(query).some(hash => fingerprints.has(hash)), `8 shared words are always found (trial ${trial})`)
  }
  console.log('ok passage-locate fingerprint: normalization, offsets, 8-word threshold, winnowing guarantee')

  // ---- index over the 32 retired real papers ----
  const ids = readdirSync(fixtures).filter(id => existsSync(path.join(fixtures, id, 'latest', 'paper-asset.json')))
  assert.ok(ids.length >= 30)
  const index = openPassageLocateIndex({ filePath: path.join(directory, 'index.sqlite') })
  for (const id of ids) index.replacePaper(fixturePaper(id), passageUnits(fixturePaper(id)))
  const counts = index.counts()
  assert.equal(counts.papers, ids.length)
  const only = (result, message) => {
    assert.equal(result.results.length, 1, message)
    return result.results[0]
  }

  const gaokao = fixturePaper('paper-2026-i')
  const grammar = gaokao.groups.find(group => group.groupType === 'grammarFill')
  const grammarText = grammar.passage.paragraphs.map(p => p.text).join('\n')
  assert.match(grammarText, /__56__ \(hold\)/u)
  const filled = completedText(grammarText, grammar)
  assert.match(filled, /to be held/u, 'the completed text puts the official answer into the blank')
  assert.doesNotMatch(filled, /__56__/u)

  // The blank version as printed on another worksheet.
  let hit = only(index.locate('It is also common for them 56. ________ (hold) during traditional Chinese holidays such as the Spring Festival',
    { canRead: everyone }), 'blank version')
  assert.deepEqual(hit.sources.map(source => [source.paperId, source.groupId]), [['paper-2026-i', 'group-2026-i-grammar-fill']])
  // The filled-in version a teacher copies from an answer sheet.
  hit = only(index.locate('Daji, or big open-air fairs, typically take place on specific dates of the lunar calendar. It is also common for them to be held during traditional Chinese holidays',
    { canRead: everyone }), 'completed version')
  assert.equal(hit.sources[0].groupId, 'group-2026-i-grammar-fill')
  assert.ok(hit.excerpt, 'a passage hit has an excerpt')
  assert.doesNotMatch(JSON.stringify(hit), /to be held/u, 'answers never leave through the excerpt or highlights')
  assert.ok(grammarText.replace(/\s+/gu, ' ').includes(hit.excerpt.text.replace(/^…|…$/gu, '')),
    'the excerpt is a slice of the blank version')
  // OCR-style damage: two typos and a lost line break still find it.
  const reading = gaokao.groups.find(group => group.groupId === 'group-2026-i-reading-a')
  const damaged = reading.passage.paragraphs[0].text.replace('destination', 'destinaton').replace('headline', 'head1ine')
  hit = only(index.locate(damaged, { canRead: everyone }), 'damaged copy')
  assert.equal(hit.sources[0].groupId, 'group-2026-i-reading-a')
  assert.ok(hit.excerpt.highlights.length >= 1)
  // Too short, unrelated or merely sharing a common phrase: nothing.
  assert.deepEqual(index.locate('one of the most important', { canRead: everyone }), { tooShort: true, results: [] })
  assert.deepEqual(index.locate('Quantum chromodynamics describes how quarks and gluons interact inside protons and neutrons.',
    { canRead: everyone }).results, [])
  assert.deepEqual(index.locate('I think it is one of the most important things in my life and I will never forget it.',
    { canRead: everyone }).results, [], 'a handful of common phrases is not a source')
  // Cloze: answers are option letters; the completed text uses the option word, never the letter.
  const cloze = gaokao.groups.find(group => group.groupType === 'cloze')
  const clozeFilled = completedText(cloze.passage.paragraphs.map(p => p.text).join('\n'), cloze)
  assert.match(clozeFilled, /The\s+realization\s+of how little people knew/u)
  hit = only(index.locate('I grew up in a little town in northeast Ohio. The realization of how little people knew about Ohio came quickly',
    { canRead: everyone }), 'cloze filled with option words')
  assert.doesNotMatch(JSON.stringify(hit), /realization/u)
  // Stored rows: completed units keep no display text at all.
  const db = new DatabaseSync(path.join(directory, 'index.sqlite'), { readOnly: true })
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM unit WHERE variant = 'completed' AND display IS NOT NULL").get().n, 0)
  assert.ok(db.prepare("SELECT COUNT(*) AS n FROM unit WHERE variant = 'completed'").get().n >= ids.length,
    'every paper with grammar fill / cloze / seven choices also has a completed unit')
  db.close()
  console.log(`ok passage-locate index: ${ids.length} real papers (${counts.fingerprints} fingerprints), blank, filled, typo, noise, no answer leak`)

  // ---- one passage reused by several papers: one result, gaokao first, every source listed ----
  index.replacePaper(fixturePaper('paper-2026-i', { paperId: 'paper-mock-2026-reuse', tier: 'mock' }),
    passageUnits(fixturePaper('paper-2026-i', { paperId: 'paper-mock-2026-reuse', tier: 'mock' })))
  hit = only(index.locate(damaged, { canRead: everyone }), 'reuse is merged into one result')
  assert.deepEqual(hit.sources.map(source => [source.paperId, source.tier]),
    [['paper-2026-i', 'gaokao'], ['paper-mock-2026-reuse', 'mock']])
  // The reader decides: a paper it cannot open never shows up.
  hit = only(index.locate(damaged, { canRead: ref => ref.paperId !== 'paper-2026-i' }), 'hidden paper filtered')
  assert.deepEqual(hit.sources.map(source => source.paperId), ['paper-mock-2026-reuse'])
  index.close()
  console.log('ok passage-locate results: reused passage merged, gaokao first, reader filter applied')

  // ---- listening transcripts are searchable but never quoted ----
  {
    const listening = { paperId: 'paper-gaokao-2030-listen', title: '听力', versionName: 'v1', publicationDigest: 'sha256:l',
      visibility: 'public', tier: 'gaokao', year: 2030,
      groups: [{ groupId: 'group:listen:1', groupType: 'listening',
        questions: [{ questionId: 'question:listening:1', number: 1, stem: 'Where are the speakers?', options: [], answer: 'A' }] }],
      listeningAnalysis: { materials: { s1: { questionIds: ['question:listening:1'],
        sentences: [{ id: 1, en: 'W: Excuse me, could you tell me the way to the nearest railway station please?' }] } } } }
    const store = openPassageLocateIndex({ filePath: path.join(directory, 'listening.sqlite') })
    store.replacePaper(listening, passageUnits(listening))
    const found = only(store.locate('could you tell me the way to the nearest railway station', { canRead: everyone }), 'transcript')
    assert.equal(found.kind, 'transcript')
    assert.equal(found.excerpt, null, 'no transcript text before answering')
    assert.equal(found.sources[0].groupId, 'group:listen:1')
    store.close()
    console.log('ok passage-locate listening: transcript found by its words, never quoted')
  }

  // ---- service: off by default, follows publications, withdrawals and version changes ----
  const bankPath = path.join(directory, 'bank.sqlite')
  const bank = new DatabaseSync(bankPath)
  bank.exec(`CREATE TABLE canonical_paper_publications (paper_id TEXT, version_name TEXT, source_asset_version INTEGER,
    publication_digest TEXT, visibility TEXT, is_current INTEGER)`)
  const publish = (paperId, version, visibility) => {
    const live = new DatabaseSync(bankPath)
    live.prepare('UPDATE canonical_paper_publications SET is_current = 0 WHERE paper_id = ?').run(paperId)
    live.prepare('INSERT INTO canonical_paper_publications VALUES (?, ?, 1, ?, ?, 1)').run(paperId, version, `sha256:${paperId}:${version}`, visibility)
    live.close()
  }
  bank.close()
  publish('paper-2026-i', 'v1', 'public')
  publish('paper-mock-2026-reuse', 'v1', 'staff')
  const openDatabase = () => new DatabaseSync(bankPath, { readOnly: true })
  const loads = []
  const loadPaper = async (_context, ref) => {
    loads.push(`${ref.paper_id}@${ref.version_name}`)
    return fixturePaper('paper-2026-i', { paperId: ref.paper_id, version: ref.version_name, visibility: ref.visibility,
      tier: ref.paper_id.includes('mock') ? 'mock' : 'gaokao' })
  }
  const quiet = { info() {}, warn(message) { throw new Error(message) } }
  const serviceFile = path.join(directory, 'service.sqlite')
  const off = createPassageLocateService({ rootDir: directory, openDatabase, paperAssetsDir: directory, logger: quiet, pauseMs: 0,
    loadPaper, env: { QUESTION_BANK_PASSAGE_LOCATE_PATH: serviceFile } })
  assert.equal(off.enabled, false, 'off unless QUESTION_BANK_PASSAGE_LOCATE_ENABLED is set')
  assert.deepEqual(await off.reconcile(), { skipped: 'disabled' })
  assert.equal(existsSync(serviceFile), false, 'a disabled service creates no file')
  assert.deepEqual(off.locate(damaged, { canRead: everyone }), { state: 'disabled', results: [] })
  const env = { QUESTION_BANK_PASSAGE_LOCATE_PATH: serviceFile, QUESTION_BANK_PASSAGE_LOCATE_ENABLED: '1' }
  const service = createPassageLocateService({ rootDir: directory, openDatabase, paperAssetsDir: directory, logger: quiet,
    pauseMs: 0, loadPaper, env })
  assert.equal(service.locate(damaged, { canRead: everyone }).state, 'building')
  assert.deepEqual(await service.reconcile(), { indexed: 2, removed: 0, failed: 0, skipped: 0 })
  assert.deepEqual(await service.reconcile(), { indexed: 0, removed: 0, failed: 0, skipped: 0 }, 'unchanged catalog does nothing')
  publish('paper-mock-2026-reuse', 'v2', 'public')
  publish('paper-2026-i', 'v1', 'public')
  const withdraw = new DatabaseSync(bankPath)
  withdraw.prepare("UPDATE canonical_paper_publications SET is_current = 0 WHERE paper_id = 'paper-2026-i'").run()
  withdraw.close()
  assert.deepEqual(await service.reconcile(), { indexed: 1, removed: 1, failed: 0, skipped: 0 })
  assert.deepEqual(loads, ['paper-2026-i@v1', 'paper-mock-2026-reuse@v1', 'paper-mock-2026-reuse@v2'])
  publish('paper-2026-i', 'v1', 'public')
  assert.deepEqual(await service.reconcile(), { indexed: 1, removed: 0, failed: 0, skipped: 0 })
  assert.equal(service.status().papers, 2)
  assert.equal(service.status().state, 'ready')
  // A big batch (first build, full rebuild) reports building until the whole pass is done,
  // so the home search keeps using the old search instead of a premature 「没找到」.
  for (let n = 0; n < 21; n++) publish(`paper-mock-batch-${n}`, 'v1', 'public')
  const states = []
  const batch = createPassageLocateService({ rootDir: directory, openDatabase, paperAssetsDir: directory, logger: quiet, pauseMs: 0, env,
    loadPaper: async (context, ref) => { states.push(batch.locate(damaged, { canRead: everyone }).state); return loadPaper(context, ref) } })
  assert.deepEqual(await batch.reconcile(), { indexed: 21, removed: 0, failed: 0, skipped: 0 })
  assert.ok(states.length === 21 && states.every(state => state === 'building'), 'building during the whole batch')
  assert.equal(batch.locate(damaged, { canRead: everyone }).state, 'ready')
  batch.stop()
  // A fresh file is building until its first full pass, even after the first paper is in.
  const freshEnv = { ...env, QUESTION_BANK_PASSAGE_LOCATE_PATH: path.join(directory, 'fresh.sqlite') }
  const freshStates = []
  const fresh = createPassageLocateService({ rootDir: directory, openDatabase, paperAssetsDir: directory, logger: quiet, pauseMs: 0,
    env: freshEnv, loadPaper: async (context, ref) => { freshStates.push(fresh.locate(damaged, { canRead: everyone }).state); return loadPaper(context, ref) } })
  await fresh.reconcile()
  assert.ok(freshStates.length > 1 && freshStates.every(state => state === 'building'))
  assert.equal(fresh.locate(damaged, { canRead: everyone }).state, 'ready')
  fresh.stop()
  const cleanup = new DatabaseSync(bankPath)
  cleanup.exec("DELETE FROM canonical_paper_publications WHERE paper_id LIKE 'paper-mock-batch-%'")
  cleanup.close()
  await service.reconcile()

  // ---- route: reader rules from the request, current version only, rate limit ----
  publish('paper-mock-2026-reuse', 'v3', 'staff')
  await service.reconcile()
  const sharedState = createRuntimeState({ filePath: ':memory:' })
  const routes = createPassageLocateRoutes({ getService: () => service, sharedState })
  async function call(session, query) {
    let status = 0
    let body = ''
    const headers = {}
    const response = {
      destroyed: false, writableEnded: false,
      setHeader(name, value) { headers[name] = value },
      writeHead(code, extra) { status = code; Object.assign(headers, extra) },
      end(chunk) { body = chunk; this.writableEnded = true },
    }
    const url = new URL(`http://local/api/passage-locate?q=${encodeURIComponent(query)}`)
    await withPublicationReader({ session }, openDatabase, response, () => runRoutes(routes, {
      request: { method: 'GET', headers: {} }, response, url,
      context: { resolveDataUserId: () => session.userId },
    }))
    return { status, body: JSON.parse(body), headers }
  }
  const member = { userId: 'member-1', role: 'member', accountKind: 'human' }
  const owner = { userId: 'owner-1', role: 'owner', accountKind: 'human' }
  let answer = await call(member, damaged)
  assert.equal(answer.status, 200)
  assert.equal(answer.headers['cache-control'], 'private, no-store')
  assert.deepEqual(answer.body.results[0].sources.map(source => source.paperId), ['paper-2026-i'], 'members never see soft-published papers')
  answer = await call(owner, damaged)
  assert.deepEqual(answer.body.results[0].sources.map(source => [source.paperId, source.visibility]),
    [['paper-2026-i', 'public'], ['paper-mock-2026-reuse', 'staff']], 'the Owner also sees soft-published papers, marked')
  // The 「未公开」 mark follows the reader's row right now, not the index (Owner promotes the same version).
  publish('paper-mock-2026-reuse', 'v3', 'public')
  answer = await call(member, damaged)
  assert.deepEqual(answer.body.results[0].sources.map(source => [source.paperId, source.visibility]),
    [['paper-2026-i', 'public'], ['paper-mock-2026-reuse', 'public']], 'promoted before reconcile: shown as public')
  // A stale index row (newer version published, not yet reconciled) is never served.
  publish('paper-2026-i', 'v2', 'public')
  answer = await call(owner, damaged)
  assert.deepEqual(answer.body.results[0].sources.map(source => source.paperId), ['paper-mock-2026-reuse'])
  for (let count = 0; count < 28; count++) await call(member, damaged)
  answer = await call(member, damaged)
  assert.equal(answer.status, 429, `${member.userId} is limited to 30 a minute`)
  assert.ok(Number(answer.headers['retry-after']) > 0)
  assert.equal((await call(owner, damaged)).status, 200, 'the limit is per user')
  const disabledRoutes = createPassageLocateRoutes({ getService: () => off, sharedState })
  {
    let body = ''
    const response = { writeHead() {}, end(chunk) { body = chunk } }
    await runRoutes(disabledRoutes, { request: { method: 'GET' }, response, url: new URL('http://local/api/passage-locate?q=x'),
      context: { resolveDataUserId: () => 'u' } })
    assert.deepEqual(JSON.parse(body), { state: 'disabled', results: [] })
  }
  service.stop()
  console.log('ok passage-locate service and route: off by default, follows publications, reader rules, stale versions, rate limit')
  // ---- front end: results become home result rows; unknown groups are skipped, never invented ----
  {
    const card = id => ({ id, groupType: 'reading' })
    const cards = new Map([['g-gaokao', card('g-gaokao')], ['g-mock', card('g-mock')], ['g-listen', card('g-listen')]])
    const excerpt = { text: 'These days you would be hard pressed…', highlights: ['These days you would be hard pressed'] }
    const hits = passageLocateHits({ state: 'ready', results: [
      { kind: 'passage', groupType: 'reading', excerpt, sources: [
        { paperId: 'p1', groupId: 'g-gaokao', visibility: 'public', tier: 'gaokao' },
        { paperId: 'p2', groupId: 'g-hidden', visibility: 'public', tier: 'mock' },
        { paperId: 'p3', groupId: 'g-mock', visibility: 'staff', tier: 'mock' }] },
      { kind: 'transcript', groupType: 'listening', excerpt: null, sources: [{ paperId: 'p4', groupId: 'g-listen', visibility: 'public' }] },
    ] }, cards)
    assert.deepEqual(hits.map(hit => [hit.group.id, hit.locateKind, Boolean(hit.excerpt), Boolean(hit.unpublished)]), [
      ['g-gaokao', 'passage', true, false], ['g-mock', 'passage', true, true], ['g-listen', 'transcript', false, false]])
    assert.equal(passageLocateSummary(hits.slice(0, 2), 2), '这段原文出自 2 套卷')
    assert.equal(passageLocateSummary(hits, 3), '找到 2 段原文，出自 3 套卷')
    assert.equal(passageLocateSummary([], 0), '')
    // While the index is off or still building (first build ~2 min in production), the home search falls back to the old search.
    assert.equal(shouldUsePassageLocate({ state: 'building', results: [] }, hits), false)
    assert.equal(shouldUsePassageLocate({ state: 'disabled', results: [] }, hits), false)
    assert.equal(shouldUsePassageLocate({ state: 'ready', results: [] }, []), false,
      'zero hits fall back to the old search (an English sentence describing what to find)')
    assert.equal(shouldUsePassageLocate({ state: 'ready', results: [] }, hits), true)
    // The hook: a ready zero-hit answer runs the old search; only when that is empty too does 「库里没找到这段原文」 show.
    const hook = readFileSync(path.join(root, 'app/src/concierge/useConciergeDesk.ts'), 'utf8')
    assert.match(hook, /shouldUsePassageLocate\(located, hits\)/u)
    assert.match(hook, /locateWasReady && outcome\.hits\.length === 0/u)
    // Raw blank markers never reach the screen: they become paper-style blanks; highlights split at them.
    const blankText = 'It is common for them __56__ (hold) during the _____36_____ festival, and 57._____ we ______ go.'
    const segments = excerptSegments(blankText)
    assert.deepEqual(segments.filter(segment => segment.kind === 'blank').map(segment => segment.number), ['56', '36', '57', ''])
    assert.ok(segments.every(segment => segment.kind === 'blank' || !/__|\d+\._/u.test(segment.text)), 'no raw marker left in text')
    assert.deepEqual(excerptHighlightTerms(['It is common for them __56__ (hold) during']), ['It is common for them', '(hold) during'])
    // And on a real hit: every marker in the real excerpt is recognised.
    const realIndex = openPassageLocateIndex({ filePath: path.join(directory, 'index.sqlite') })
    const real = realIndex.locate('It is also common for them 56. ________ (hold) during traditional Chinese holidays such as the Spring Festival', { canRead: everyone })
    realIndex.close()
    assert.ok(real.results[0].excerpt.text.includes('__56__'), 'the real grammar-fill excerpt carries a blank marker')
    assert.ok(excerptSegments(real.results[0].excerpt.text).every(segment => segment.kind === 'blank' || !segment.text.includes('__')))
    console.log('ok passage-locate front end: rows from home cards only, soft-published marked, transcripts unquoted, blanks drawn, building falls back')
  }
} finally {
  rmSync(directory, { recursive: true, force: true })
}
