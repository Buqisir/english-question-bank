// 导题时写的「可能的搜法」（BUB-382）：格式与清理、画像绑定、侧库读写、上传接口权限。
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import {
  SEARCH_PHRASES_PROMPT_VERSION, buildPhraseProfiles, buildSearchPhrasesDocument, buildSearchPhrasesRequest, cleanSearchPhrases,
  phraseProfileHash, phrasesEnIssues, searchPhraseIssues, searchPhrasesAuthoredProblems, validateSearchPhrasesDocument,
} from '../../shared/search-phrases/searchPhrases.mjs'
import { buildProfileText, profileHash } from '../../shared/similar/profile.mjs'
import { withPublicationReader } from '../paper-canonical/visibility.mjs'
import { runRoutes } from '../router/index.mjs'
import {
  createSearchPhraseRoutes, createSearchPhraseStore, listPendingSearchPhrases, searchPhraseHealthCounts,
} from './searchPhrases.mjs'
import { createSimilarQuestionsRoutes } from './similarQuestions.mjs'
import { compareReadBack } from '../../scripts/search-phrases/backfill.mjs'

const phrases = ['手机上瘾', '怎么戒手机', '刷短视频', '智能手机', '青少年', '自律教育', '讲手机成瘾的说明文', '屏幕时间']

test('format issues: exactly 8 Chinese phrases, 2–12 characters, one search each, no English words', () => {
  assert.deepEqual(searchPhraseIssues(phrases), [])
  assert.deepEqual(searchPhraseIssues(['AI教育', ...phrases.slice(1)]), [], 'a two-letter abbreviation is fine')
  const issues = searchPhraseIssues(['phone addiction', 'ChatGPT写作', '手机，上瘾', '好', '一二三四五六七八九十一二三'])
  for (const fragment of ['要正好 8 条', '「phone addiction」要用中文', '「ChatGPT写作」要用中文', '「手机，上瘾」含空白或标点', '「好」长度', '「一二三四五六七八九十一二三」长度']) {
    assert.ok(issues.some(issue => issue.includes(fragment)), fragment)
  }
  assert.deepEqual(searchPhraseIssues('手机'), ['searchPhrases 必须是数组'])
})

test('cleaning drops only duplicates, exam words and years; words shared with the summary stay', () => {
  const { kept, dropped } = cleanSearchPhrases(['手机上瘾', '手机上瘾', '高考阅读', '2024年新题', '七选五练习', '青少年沉迷手机', '自律教育'])
  assert.deepEqual(kept, ['手机上瘾', '青少年沉迷手机', '自律教育'])
  assert.deepEqual(dropped.map(item => item.reason), ['duplicate', 'exam-word', 'year', 'exam-word'])
})

const paperId = 'paper-a'
const reading = `group:${paperId}:reading-a`
const continuation = `group:${paperId}:writing-continuation`
const application = `group:${paperId}:writing-application`
const cloze = `group:${paperId}:cloze`
const story = ['迷路小狗', '寻找宠物', '邻里互助', '找到主人', '小女孩', '善良品质', '讲帮助别人的记叙文', '温暖结局']

function inputs(summary = '青少年使用手机的时间越来越长，研究者建议家长和学生一起制定规则') {
  return {
    paragraphSummaries: { paperId, groups: [{ groupId: reading, paragraphs: [{ summary }] },
      { groupId: continuation, paragraphs: [{ summary: '小女孩在雨中发现一只迷路的小狗，决定帮它找到主人。' }] }] },
    publicSearchMetadata: {
      paperId, candidateDigest: `sha256:${'c'.repeat(64)}`,
      groups: [
        { groupId: reading, family: 'reading', topicLabels: ['人与自我-生活与学习-健康生活'], genre: '说明' },
        { groupId: continuation, family: 'continuation-writing', topicLabels: [], genre: '记叙' },
        // Application writing is out of scope for now (no profile recipe, not evaluated).
        { groupId: application, family: 'application-writing', topicLabels: [], genre: '应用', gist: '给外国笔友写信，介绍学校的读书节。' },
        { groupId: cloze, family: 'cloze', topicLabels: [], genre: '记叙' }, // no summary: no profile
        { groupId: `group:${paperId}:listening-1`, family: 'listening' },
      ],
    },
  }
}

test('profiles: summary + topics + genre for the passage families and continuation writing; hash ignores the vector model', () => {
  const profiles = buildPhraseProfiles(inputs())
  assert.deepEqual([...profiles.keys()], [reading, continuation])
  const text = buildProfileText({ summary: '青少年使用手机的时间越来越长，研究者建议家长和学生一起制定规则', topicLabels: ['人与自我-生活与学习-健康生活'], genre: '说明' })
  assert.equal(profiles.get(reading).profileText, text)
  assert.equal(profiles.get(reading).profileHash, phraseProfileHash(text))
  assert.notEqual(profiles.get(reading).profileHash, profileHash(text), 'not bound to the embedding version')
})

test('English keywords: at most 2, lowercase, 1–4 words', () => {
  assert.deepEqual(phrasesEnIssues(['phone addiction', 'screen time']), [])
  assert.deepEqual(phrasesEnIssues(undefined), [])
  for (const bad of [['a', 'b', 'c'], ['Phone'], ['phone-addiction'], ['too many words in this one'], ['x', 'x']]) {
    assert.ok(phrasesEnIssues(bad).length, JSON.stringify(bad))
  }
})

const other = ['沉迷网络', '亲子沟通', '睡眠不足', '手机上瘾', '家长', '时间管理', '讲手机成瘾的说明文', '戒手机']

test('document: two runs merge into one list; a bad or stale run only loses itself; too few overall is reported', () => {
  const { document, problems } = buildSearchPhrasesDocument({ paperId, generator: 'test', ...inputs(), candidateDigest: 'sha256:x', runs: [
    [{ groupId: reading, searchPhrases: phrases, phrasesEn: ['phone addiction'] },
      { groupId: continuation, searchPhrases: ['小狗', '高考英语', '2023年', '小狗', '真题', '寻找', '读后续写', '七选五'] },
      { groupId: cloze, searchPhrases: phrases }],
    [{ groupId: reading, searchPhrases: other, phrasesEn: ['screen time', 'phone addiction'] },
      { groupId: continuation, searchPhrases: ['phone', ...story.slice(1)] }],
  ] })
  assert.deepEqual(Object.keys(document.groups), [reading])
  const group = document.groups[reading]
  assert.equal(group.runs, 2)
  assert.equal(group.written, 16)
  assert.deepEqual(group.phrases, [...phrases, ...other.filter(phrase => !phrases.includes(phrase))])
  assert.deepEqual(group.phrasesEn, ['phone addiction', 'screen time'])
  assert.deepEqual(group.dropped.map(item => item.reason), ['other-run', 'other-run'])
  assert.deepEqual(problems.map(problem => [problem.groupId, problem.run ?? null, problem.reason]),
    [[cloze, null, 'no-profile'], [continuation, 2, 'format'], [continuation, null, 'too-few']])
  assert.equal(document.promptVersion, SEARCH_PHRASES_PROMPT_VERSION)
  assert.equal(document.input, 'profile-text')
  const normalized = validateSearchPhrasesDocument({ ...document, extra: 1 }, paperId)
  assert.equal(normalized.extra, undefined)
  assert.equal(normalized.groups[reading].dropped, undefined, 'dropped phrases are not stored on the server')
  assert.equal(normalized.groups[reading].phrases.length, 14)
  // One good run is enough.
  const single = buildSearchPhrasesDocument({ paperId, generator: 'test', ...inputs(), runs: [[], [{ groupId: continuation, searchPhrases: story }]] })
  assert.deepEqual(single.document.groups[continuation].phrasesEn, [])
  assert.equal(single.document.groups[continuation].runs, 1)
})

test('the worker request carries only profile text, and the check lists every group to rewrite', () => {
  const profiles = buildPhraseProfiles(inputs())
  const request = buildSearchPhrasesRequest({ paperId, profiles, prompt: 'p' })
  assert.deepEqual(request.groups.map(group => group.groupId), [reading, continuation])
  assert.deepEqual(Object.keys(request.groups[0]).sort(), ['family', 'groupId', 'profileHash', 'text'])
  assert.equal(request.groups[0].text, profiles.get(reading).profileText)
  const hash = (groupId) => profiles.get(groupId).profileHash
  assert.deepEqual(searchPhrasesAuthoredProblems(request, { groups: [
    { groupId: reading, profileHash: hash(reading), phrases, phrasesEn: ['phone addiction'] },
    { groupId: continuation, profileHash: hash(continuation), phrases: story, phrasesEn: ['lost dog', 'kindness'] },
  ] }), [])
  const problems = searchPhrasesAuthoredProblems(request, { groups: [
    { groupId: reading, profileHash: hash(continuation), phrases },
    { groupId: continuation, profileHash: hash(continuation), phrases: ['读书节', '高考英语', '2023年', '读书节', '真题', '笔友', '应用文写作', '七选五'] },
    { groupId: cloze, profileHash: hash(reading), phrases },
  ] })
  assert.deepEqual(problems.map(problem => problem.groupId), [cloze, reading, continuation])
  assert.match(problems[1].message, /profileHash/)
  assert.match(problems[2].message, /只剩 2 条/)
  assert.match(searchPhrasesAuthoredProblems(request, { groups: [{ groupId: reading, profileHash: hash(reading), phrases: phrases.slice(1) }] })[0].message, /正好 8 条/)
  assert.match(searchPhrasesAuthoredProblems(request, { groups: [{ groupId: reading, profileHash: hash(reading), phrases, phrasesEn: ['Phone'] }] })[0].message, /小写英文/)
  assert.match(searchPhrasesAuthoredProblems(request, [])[0].message, /groups/)
  // A note written for an older profile is reported stale, not stored.
  const { document, problems: built } = buildSearchPhrasesDocument({ paperId, generator: 'test', ...inputs('换了大意'),
    runs: [[{ groupId: reading, profileHash: hash(reading), searchPhrases: phrases }]] })
  assert.deepEqual(Object.keys(document.groups), [])
  assert.deepEqual(built.map(problem => problem.reason), ['stale'])
})

function goodDocument() {
  const { document } = buildSearchPhrasesDocument({ paperId, generator: 'test', ...inputs(),
    runs: [[{ groupId: reading, searchPhrases: phrases, phrasesEn: ['phone addiction'] }], [{ groupId: reading, searchPhrases: other }]] })
  return document
}

test('upload validation rejects foreign groups, English phrases, bad hashes and wrong papers', () => {
  const good = goodDocument()
  assert.equal(Object.keys(validateSearchPhrasesDocument(good, paperId).groups).length, 1)
  assert.throws(() => validateSearchPhrasesDocument(good, 'paper-b'), /paperId/)
  assert.throws(() => validateSearchPhrasesDocument({ ...good, schemaVersion: 'x' }), /schemaVersion/)
  const mutate = (edit) => { const copy = structuredClone(good); edit(copy.groups[reading], copy); return copy }
  assert.throws(() => validateSearchPhrasesDocument(mutate((_group, copy) => { copy.groups['group:paper-b:reading-a'] = copy.groups[reading] })), /不属于/)
  assert.throws(() => validateSearchPhrasesDocument(mutate(group => { group.phrases[0] = 'answer word' })), /不合格/)
  assert.throws(() => validateSearchPhrasesDocument(mutate(group => { group.phrases[1] = group.phrases[0] })), /重复/)
  assert.throws(() => validateSearchPhrasesDocument(mutate(group => { group.phrases[0] = '手机ａｎｓｗｅｒ' })), /不合格/, 'full-width Latin is English too')
  assert.throws(() => validateSearchPhrasesDocument(mutate(group => { group.phrases.push(...story, '多一条') })), /条数/)
  assert.throws(() => validateSearchPhrasesDocument(mutate(group => { group.phrasesEn = ['Answer'] })), /phrasesEn/)
  assert.throws(() => validateSearchPhrasesDocument(mutate(group => { group.runs = 3 })), /runs/)
  assert.throws(() => validateSearchPhrasesDocument(mutate(group => { group.runs = 1 })), /written/, 'one run cannot have written 16')
  assert.throws(() => validateSearchPhrasesDocument(mutate(group => { group.profileHash = 'md5:1' })), /profileHash/)
  assert.throws(() => validateSearchPhrasesDocument(mutate(group => { group.family = 'application-writing' })), /family/)
  assert.throws(() => validateSearchPhrasesDocument(mutate((_group, copy) => { delete copy.generator })), /generator/)
  assert.throws(() => validateSearchPhrasesDocument(mutate((_group, copy) => { copy.input = 'summary' })), /input/)
  // A file from before runs/phrasesEn existed reads as one run without English keywords.
  const legacy = mutate(group => { delete group.runs; delete group.phrasesEn; group.phrases = phrases; group.written = 8 })
  assert.deepEqual([validateSearchPhrasesDocument(legacy).groups[reading].runs, validateSearchPhrasesDocument(legacy).groups[reading].phrasesEn], [1, []])
})

// Production layout: only versions/<v>/; the current version is the publication record in the DB.
const VERSION = 'v3'
function publish(root, summary) {
  const dir = path.join(root, paperId, 'versions', VERSION)
  mkdirSync(dir, { recursive: true })
  const { paragraphSummaries, publicSearchMetadata } = inputs(summary)
  writeFileSync(path.join(dir, 'paper-asset.json'), JSON.stringify({ paper: { paperId }, content: { groups: {} } }))
  writeFileSync(path.join(dir, 'paragraph-summaries-v1.json'), JSON.stringify(paragraphSummaries))
  writeFileSync(path.join(dir, 'public-search-metadata-v1.json'), JSON.stringify(publicSearchMetadata))
}

// A file-backed publication DB and the staff runWithReader the server passes (own read-only connection).
function publicationReaderFor(root) {
  const file = path.join(root, 'publications.sqlite')
  const db = new DatabaseSync(file)
  db.exec(`CREATE TABLE canonical_paper_publications (paper_id TEXT, version_name TEXT, is_current INTEGER,
    visibility TEXT, publication_digest TEXT, source_asset_version INTEGER);
    CREATE TABLE sources (id TEXT, file_ref TEXT); CREATE TABLE passages (id TEXT, source_id TEXT);
    CREATE TABLE question_groups (id TEXT, passage_id TEXT)`)
  db.prepare('INSERT INTO canonical_paper_publications VALUES (?, ?, 1, ?, ?, 3)').run(paperId, VERSION, 'staff', `sha256:${paperId}`)
  db.close()
  const actor = { session: { role: 'owner', accountKind: 'human' } }
  return action => withPublicationReader(actor, () => new DatabaseSync(file, { readOnly: true }), { setHeader() {} }, action)
}

test('store: uploads are stored normalized; groups whose published profile changed are dropped as stale', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'search-phrases-'))
  try {
    const assets = path.join(root, 'assets')
    const phrasesDir = path.join(root, 'similar-vectors', 'search-phrases')
    publish(assets)
    const runWithReader = publicationReaderFor(root)
    const warnings = []
    // No reader (outside any request): versions/ is invisible, so the empty snapshot must not stick.
    const bare = createSearchPhraseStore({ paperAssetsDir: assets, phrasesDir, warn: message => warnings.push(message) })
    assert.equal(bare.getSnapshot().stats.papers, 0)
    assert.notEqual(bare.getSnapshot().generation, bare.getSnapshot().generation, 'not cached without a reader')
    assert.ok(warnings.some(message => message.includes('没有发布记录读者')))
    await assert.rejects(bare.readSnapshot(), /runWithReader/)

    const store = createSearchPhraseStore({ paperAssetsDir: assets, phrasesDir, runWithReader, warn: message => warnings.push(message) })
    assert.equal((await store.readSnapshot()).stats.missing, 2, 'versions/ layout read through the publication record')
    assert.deepEqual(store.writePaperPhrases(paperId, goodDocument()), { paperId, groups: 1, promptVersion: SEARCH_PHRASES_PROMPT_VERSION })
    const saved = JSON.parse(readFileSync(path.join(phrasesDir, `${paperId}.json`), 'utf8'))
    assert.equal(saved.groups[reading].dropped, undefined)
    let snapshot = await store.readSnapshot()
    assert.equal(snapshot, await runWithReader(() => store.getSnapshot()), 'cached once built under a reader')
    assert.deepEqual([...snapshot.groups.keys()], [reading])
    assert.deepEqual(snapshot.groups.get(reading).phrases.slice(0, 8), phrases)
    assert.deepEqual(snapshot.groups.get(reading).phrasesEn, ['phone addiction'])
    assert.equal(snapshot.groups.get(reading).runs, 2)

    // A repair changes the published summary: the phrases no longer apply.
    publish(assets, '研究者发现运动能改善睡眠')
    store.invalidate()
    snapshot = await store.readSnapshot()
    assert.equal(snapshot.groups.size, 0)
    assert.equal(snapshot.stats.stale, 1)
    assert.ok(warnings.some(message => message.includes('过期 1')))

    // Read-back for the backfill: counts and per-group status, no phrase text.
    const back = await runWithReader(() => store.readPaperPhrases(paperId))
    assert.deepEqual(back.groups[reading], { family: 'reading', runs: 2, phrases: 14, phrasesEn: 1, profileHash: back.groups[reading].profileHash, status: 'stale' })
    assert.deepEqual(back.missing, [continuation])
    assert.throws(() => store.readPaperPhrases('paper-z'), /还没有/)
    assert.equal(store.readPaperPhrases(paperId).groups[reading].status, 'unpublished', 'without a reader versions/ is invisible')
    assert.throws(() => store.readPaperPhrases('../x'), /格式/)

    writeFileSync(path.join(phrasesDir, `${paperId}.json`), '{"broken"')
    store.invalidate()
    assert.equal((await store.readSnapshot()).stats.invalidFiles, 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('pending list (kind search-phrases): missing and stale groups page by cursor; merge keeps the other groups; health counts', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'search-phrases-pending-'))
  try {
    const assets = path.join(root, 'assets')
    const phrasesDir = path.join(root, 'similar-vectors', 'search-phrases')
    publish(assets)
    // keywords from the summary worker: only a boolean reaches the list.
    const metaFile = path.join(assets, paperId, 'versions', VERSION, 'public-search-metadata-v1.json')
    const meta = JSON.parse(readFileSync(metaFile, 'utf8'))
    meta.groups[0].keywords = ['手机', '青少年', '规则', '家长', '时间', '睡眠']
    writeFileSync(metaFile, JSON.stringify(meta))
    mkdirSync(phrasesDir, { recursive: true })
    writeFileSync(path.join(phrasesDir, 'paper-gone.json'), '{}') // orphan: no publication
    const runWithReader = publicationReaderFor(root)
    const store = createSearchPhraseStore({ paperAssetsDir: assets, phrasesDir, runWithReader, warn: () => {} })

    let snapshot = await store.readSnapshot()
    const all = listPendingSearchPhrases(snapshot)
    assert.equal(all.kind, 'search-phrases')
    assert.equal(all.total, 2)
    assert.deepEqual(all.items.map(item => [item.groupId, item.reason, item.hasKeywords]), [[reading, 'missing', true], [continuation, 'missing', false]])
    assert.ok(all.items.every(item => item.profileText && /^sha256:/u.test(item.profileHash)))
    assert.equal(all.nextCursor, null)
    const first = listPendingSearchPhrases(snapshot, { limit: 1 })
    assert.deepEqual(first.items.map(item => item.groupId), [reading])
    const second = listPendingSearchPhrases(snapshot, { limit: 1, cursor: first.nextCursor })
    assert.deepEqual(second.items.map(item => item.groupId), [continuation])
    assert.equal(second.nextCursor, null)
    assert.throws(() => listPendingSearchPhrases(snapshot, { cursor: 'nope' }), /cursor/)
    assert.equal(listPendingSearchPhrases(snapshot, { limit: 9999 }).items.length, 2, 'limit is capped, not refused')
    assert.deepEqual(searchPhraseHealthCounts(snapshot), { kind: 'search-phrases', papers: 1, papersWithPhrases: 0, groups: 2, fresh: 0,
      stale: 0, missing: 2, papersPending: 1, invalidFiles: 0, papersWithoutProfileSources: 0, orphanFiles: 1 })

    // Write reading in full, then fill only continuation with merge: reading stays.
    store.writePaperPhrases(paperId, goodDocument())
    const { document: storyDoc } = buildSearchPhrasesDocument({ paperId, generator: 'test', ...inputs(),
      runs: [[{ groupId: continuation, searchPhrases: story }], []] })
    assert.deepEqual(Object.keys(storyDoc.groups), [continuation])
    assert.equal(store.writePaperPhrases(paperId, storyDoc, { merge: true }).groups, 2)
    // The backfill's read-back check accepts a merged paper: uploaded groups match, kept ones are fresh.
    assert.deepEqual(compareReadBack(storyDoc, await runWithReader(() => store.readPaperPhrases(paperId))), [])
    snapshot = await store.readSnapshot()
    assert.equal(listPendingSearchPhrases(snapshot).total, 0)
    assert.equal(searchPhraseHealthCounts(snapshot).fresh, 2)
    // Without merge an upload replaces the paper's file.
    store.writePaperPhrases(paperId, storyDoc)
    snapshot = await store.readSnapshot()
    assert.deepEqual(listPendingSearchPhrases(snapshot, { paperId }).items.map(item => item.groupId), [reading])

    // The pending route serves this kind from the phrase store, for the owner or an import agent only.
    const pendingCall = async (query, session) => {
      let status = null
      let payload = null
      await runWithReader(() => runRoutes(createSimilarQuestionsRoutes(), {
        request: { method: 'GET' }, response: {}, url: new URL(`http://x/api/similar-vectors/pending?${query}`),
        context: { authMode: 'enforced', session, searchPhraseStore: store, sendJson: (_r, code, value) => { status = code; payload = value } },
      }))
      return { status, payload }
    }
    const agent = await pendingCall('kind=search-phrases', { role: 'member', accountKind: 'import_agent' })
    assert.equal(agent.status, 200)
    assert.deepEqual(agent.payload.items.map(item => item.groupId), [reading])
    assert.equal((await pendingCall('kind=search-phrases', { role: 'member', accountKind: 'human' })).status, 403)
    assert.equal((await pendingCall('kind=search-phrases&cursor=bad', { role: 'owner' })).status, 400)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

async function call(pathname, body, context) {
  let status = null
  let payload = null
  const { method = 'PUT', ...rest } = context
  context = rest
  await runRoutes(createSearchPhraseRoutes(), {
    request: { method }, response: {}, url: new URL(`http://x${pathname}`),
    context: {
      authMode: 'enforced',
      readJsonBody: async () => body,
      sendJson: (_response, code, value) => { status = code; payload = value },
      ...context,
    },
  })
  return { status, payload }
}

test('route: only the owner or an import agent can upload', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'search-phrases-upload-'))
  try {
    const phrasesDir = path.join(root, 'phrases')
    const searchPhraseStore = createSearchPhraseStore({ paperAssetsDir: path.join(root, 'assets'), phrasesDir, warn: () => {} })
    const doc = goodDocument()
    const member = await call(`/api/search-phrases/${paperId}`, doc, { session: { role: 'member', accountKind: 'human' }, searchPhraseStore })
    assert.equal(member.status, 403)
    assert.equal(existsSync(path.join(phrasesDir, `${paperId}.json`)), false)
    const agent = await call(`/api/search-phrases/${paperId}`, doc, { session: { role: 'member', accountKind: 'import_agent' }, searchPhraseStore })
    assert.equal(agent.status, 200)
    assert.equal(agent.payload.groups, 1)
    assert.equal(agent.payload.merge, false)
    const merged = await call(`/api/search-phrases/${paperId}?merge=1`, doc, { session: { role: 'owner', accountKind: 'human' }, searchPhraseStore })
    assert.equal(merged.payload.merge, true)
    const mismatch = await call('/api/search-phrases/paper-b', doc, { session: { role: 'owner', accountKind: 'human' }, searchPhraseStore })
    assert.equal(mismatch.status, 400)
    const disabled = await call(`/api/search-phrases/${paperId}`, doc, { session: { role: 'owner' } })
    assert.equal(disabled.status, 503)
    const readBack = await call(`/api/search-phrases/${paperId}`, null, { method: 'GET', session: { role: 'member', accountKind: 'import_agent' }, searchPhraseStore })
    assert.equal(readBack.status, 200)
    assert.equal(readBack.payload.groups[reading].status, 'unpublished')
    assert.equal(JSON.stringify(readBack.payload).includes(phrases[0]), false, 'read-back carries counts, not phrases')
    assert.equal((await call(`/api/search-phrases/${paperId}`, null, { method: 'GET', session: { role: 'member', accountKind: 'human' }, searchPhraseStore })).status, 403)
    assert.equal((await call('/api/search-phrases/paper-q', null, { method: 'GET', session: { role: 'owner' }, searchPhraseStore })).status, 404)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('the server re-checks search phrases after every publish', () => {
  // afterPublish in server/api.mjs must drop the snapshot, or a repaired profile keeps its old phrases.
  const api = readFileSync(new URL('../api.mjs', import.meta.url), 'utf8')
  const hook = /afterPublish\(\) \{([\s\S]*?)\n  \},/u.exec(api)?.[1] || ''
  assert.match(hook, /searchPhraseStore\.invalidate\(\)/u)
})
