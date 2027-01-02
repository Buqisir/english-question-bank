// BUB-502 找题检索第一期：索引快照、接线和接口。
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { withPublicationReader } from '../paper-canonical/visibility.mjs'
import { runRoutes } from '../router/index.mjs'
import {
  canonicalPassageText, createGroupSearchIndexStore, createGroupSearchRateLimiter, createGroupSearchRoutes, paperSearchDocuments,
} from './groupSearchIndex.mjs'

const PUBLIC_PAPER = 'paper-gaokao-2023-test'
const STAFF_PAPER = 'paper-mock-2024-soft'
const VERSION = 'v2'
// 题目、选项、答案和空位答案里的词，一个都不许进索引或返回。
const SECRET_WORDS = ['zebrasecret', 'optionsecret', 'blanksecret', 'analysissecret']

function canonicalGroup(groupId, passage) {
  return {
    identity: { groupId },
    content: {
      blocks: [
        { kind: 'paragraph', inlines: [{ kind: 'text', text: passage }, { kind: 'blank_ref', blankId: 'b1', answer: 'blanksecret' }] },
        { kind: 'columns', columns: [{ blocks: [{ kind: 'paragraph', inlines: [{ kind: 'text', text: 'Volunteers planted trees.' }] }] }] },
      ],
    },
    questionRefs: [{ questionId: 'q1', stem: 'zebrasecret', answer: 'A' }],
    variant: { options: [{ label: 'A', text: 'optionsecret' }], analysis: 'analysissecret' },
  }
}

// 生产布局：卷目录只有 versions/<v>/，当前版本在库里的发布记录。
function publish(root, paperId, { family = 'reading', passage, summary, topicLabels = [], genre = '说明', year = null }) {
  const dir = path.join(root, paperId, 'versions', VERSION)
  mkdirSync(path.join(dir, 'canonical'), { recursive: true })
  const groupId = `group:${paperId}:${family === 'reading' ? 'reading-a' : family}`
  writeFileSync(path.join(dir, 'paper-asset.json'), JSON.stringify({ paper: { paperId }, content: { groups: {} } }))
  if (year) writeFileSync(path.join(dir, 'import-meta.json'), JSON.stringify({ paper: { year } }))
  writeFileSync(path.join(dir, 'paragraph-summaries-v1.json'), JSON.stringify({ paperId, groups: [{ groupId, paragraphs: [{ summary }] }] }))
  writeFileSync(path.join(dir, 'public-search-metadata-v1.json'), JSON.stringify({
    paperId, groups: [{ groupId, family, topicLabels, genre }, { groupId: `group:${paperId}:listening-1`, family: 'listening' }],
  }))
  writeFileSync(path.join(dir, 'canonical', 'canonical-question-groups-v1.json'), JSON.stringify({ groups: [canonicalGroup(groupId, passage)] }))
  return groupId
}

function fixture() {
  const root = mkdtempSync(path.join(tmpdir(), 'group-search-'))
  const assets = path.join(root, 'assets')
  const publicGroup = publish(assets, PUBLIC_PAPER, { passage: 'Microplastic pollution is found in the deep ocean.', summary: '海洋里的微塑料污染越来越严重' })
  // 卷号写 2024（届别），导题元数据写 2023：检索按元数据的年份，和卡片一致。
  const staffGroup = publish(assets, STAFF_PAPER, { passage: 'Plastic bottles are recycled into clothes.', summary: '塑料瓶回收做成衣服', year: 2023 })
  const file = path.join(root, 'publications.sqlite')
  const db = new DatabaseSync(file)
  db.exec(`CREATE TABLE canonical_paper_publications (paper_id TEXT, version_name TEXT, is_current INTEGER,
    visibility TEXT, publication_digest TEXT, source_asset_version INTEGER);
    CREATE TABLE sources (id TEXT, file_ref TEXT); CREATE TABLE passages (id TEXT, source_id TEXT);
    CREATE TABLE question_groups (id TEXT, passage_id TEXT)`)
  const insert = db.prepare('INSERT INTO canonical_paper_publications VALUES (?, ?, 1, ?, ?, 2)')
  insert.run(PUBLIC_PAPER, VERSION, 'public', `sha256:${PUBLIC_PAPER}`)
  insert.run(STAFF_PAPER, VERSION, 'staff', `sha256:${STAFF_PAPER}`)
  db.close()
  const readerAs = session => action => withPublicationReader({ session }, () => new DatabaseSync(file, { readOnly: true }), { setHeader() {} }, action)
  return {
    root, assets, publicGroup, staffGroup,
    staffReader: readerAs({ role: 'owner', accountKind: 'human' }),
    memberReader: readerAs({ role: 'member', accountKind: 'human', userId: 'u1' }),
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  }
}

test('passage text: only paragraph text inlines; blanks, questions, options and answers are never read', () => {
  const text = canonicalPassageText(canonicalGroup('g', 'Hello world.').content)
  assert.equal(text, 'Hello world.\nVolunteers planted trees.')
  const [document] = paperSearchDocuments({
    paperId: PUBLIC_PAPER,
    publicSearchMetadata: { groups: [{ groupId: 'g', family: 'reading', topicLabels: [], genre: '说明' }] },
    paragraphSummaries: { groups: [{ groupId: 'g', paragraphs: [{ summary: '大意' }] }] },
    passageTexts: new Map([['g', text]]),
  })
  const serialized = JSON.stringify(document)
  for (const word of SECRET_WORDS) assert.ok(!serialized.includes(word), word)
  assert.equal(document.english, text)
  assert.equal(document.realExam, true)
})

test('application writing: the Chinese prompt goes to its own field, not to english', () => {
  const [document] = paperSearchDocuments({
    paperId: STAFF_PAPER,
    publicSearchMetadata: { groups: [{ groupId: 'w', family: 'application-writing', genre: '应用', gist: '给笔友写信介绍读书节' }] },
    passageTexts: new Map([['w', '假定你是李华，给笔友写信。']]),
  })
  assert.equal(document.prompt, '假定你是李华，给笔友写信。')
  assert.equal(document.english, '')
  assert.ok(document.profile.includes('读书节'), 'gist is the profile when there is no summary')
})

test('store: versions/-only layout is read through the publication record; nothing is cached without a reader', async () => {
  const f = fixture()
  try {
    const warnings = []
    // 没有 runWithReader：不建、不缓存，检索回 null（接口回 warming）。
    const bare = createGroupSearchIndexStore({ paperAssetsDir: f.assets, warn: message => warnings.push(message) })
    assert.equal(await bare.buildInBackground(), null)
    assert.equal(bare.search('塑料'), null)
    assert.equal(bare.isWarm(), false)

    // 有 runWithReader，但它给不出发布读者（模拟请求上下文之外）：versions/ 看不见，空快照不许留下。
    const noReader = createGroupSearchIndexStore({ paperAssetsDir: f.assets, runWithReader: action => action(), warn: message => warnings.push(message) })
    const empty = await noReader.buildInBackground()
    assert.equal(empty.stats.groups, 0, 'without a reader versions/ is invisible')
    assert.equal(noReader.isWarm(), false)
    assert.ok(warnings.some(message => message.includes('没有发布记录读者')))

    const store = createGroupSearchIndexStore({ paperAssetsDir: f.assets, runWithReader: f.staffReader, warn: message => warnings.push(message) })
    const snapshot = await store.buildInBackground()
    assert.equal(store.isWarm(), true)
    assert.deepEqual([snapshot.stats.papers, snapshot.stats.groups, snapshot.stats.groupsWithPassage], [2, 2, 2], 'listening is skipped')
    assert.ok(store.lastBuild().longestSliceMs >= 0)
    for (const word of SECRET_WORDS) {
      assert.ok(![...snapshot.index.postings.keys()].some(token => token.includes(word.slice(0, 6))), word)
    }
    // 索引里的文档只留元数据，不留正文。
    assert.ok(!JSON.stringify(snapshot.index.documents).includes('Microplastic'))
  } finally {
    f.cleanup()
  }
})

async function call(store, query, { reader, session, limiter = null } = {}) {
  let status = null
  let payload = null
  const headers = {}
  const events = []
  const run = () => runRoutes(createGroupSearchRoutes(), {
    request: { method: 'GET' }, response: { setHeader: (name, value) => { headers[name] = value } },
    url: new URL(`http://x/api/search/groups?${new URLSearchParams(query)}`),
    context: {
      authMode: 'enforced', session, groupSearchIndex: store, groupSearchRateLimiter: limiter,
      logEvent: (name, fields) => events.push([name, fields]),
      sendJson: (_response, code, value) => { status = code; payload = value },
    },
  })
  await (reader ? reader(run) : run())
  return { status, payload, events, headers }
}

test('route: warming, visibility per reader, no text or answers in the response, no query text in the log', async () => {
  const f = fixture()
  try {
    const store = createGroupSearchIndexStore({ paperAssetsDir: f.assets, runWithReader: f.staffReader, warn: () => {}, rewarmQuietMs: 0 })
    const cold = await call(store, { q: '塑料' }, { reader: f.memberReader })
    assert.equal(cold.status, 503)
    assert.equal(cold.payload.warming, true)
    await store.buildInBackground()

    const member = await call(store, { q: '塑料' }, { reader: f.memberReader, session: { role: 'member', userId: 'u1' } })
    assert.equal(member.status, 200)
    assert.deepEqual(member.payload.hits.map(hit => hit.groupId), [f.publicGroup], 'member does not see the soft-published paper')
    const staff = await call(store, { q: '塑料' }, { reader: f.staffReader, session: { role: 'owner' } })
    assert.deepEqual(new Set(staff.payload.hits.map(hit => hit.groupId)), new Set([f.publicGroup, f.staffGroup]))
    assert.equal(staff.headers['Cache-Control'], 'private, no-store')

    assert.deepEqual((await call(store, { q: '2023年 塑料' }, { reader: f.staffReader })).payload.hits.map(hit => hit.groupId).sort(), [f.publicGroup, f.staffGroup].sort())
    assert.deepEqual((await call(store, { q: '2024年 塑料' }, { reader: f.staffReader })).payload.relaxed, ['year'], 'the id year (届别) is not the exam year')

    // 原文命中：返回命中字段和查询词段，不回正文。
    const english = await call(store, { q: 'microplastic' }, { reader: f.staffReader })
    assert.deepEqual(english.payload.hits.map(hit => hit.groupId), [f.publicGroup])
    assert.deepEqual(english.payload.hits[0].matchedFields, ['english'])
    assert.deepEqual(Object.keys(english.payload.hits[0]).sort(), ['groupId', 'matchedFields', 'matchedSegments'])
    const body = JSON.stringify(english.payload)
    assert.ok(!body.includes('deep ocean') && !body.includes('微塑料污染越来越严重'), 'no passage or profile text')

    for (const word of SECRET_WORDS) {
      const secret = await call(store, { q: word }, { reader: f.staffReader })
      assert.deepEqual(secret.payload.hits, [], `${word} is not searchable`)
    }

    // 听力：只提示，照常检索。
    const listening = await call(store, { q: '塑料 听力' }, { reader: f.staffReader })
    assert.equal(listening.payload.parsed.unsupported, 'listening')
    assert.ok(listening.payload.hits.length > 0)

    // 日志不记查询原文。
    const [[name, fields]] = english.events
    assert.equal(name, 'group_search')
    assert.ok(!JSON.stringify(fields).includes('microplastic'))
    assert.equal(fields.queryLength, 'microplastic'.length)

    assert.equal((await call(store, {}, { reader: f.staffReader })).status, 400)
    assert.equal((await call(store, { q: 'x'.repeat(201) }, { reader: f.staffReader })).status, 400)
    const limiter = createGroupSearchRateLimiter({ perMinute: 2 })
    const session = { role: 'member', userId: 'u1' }
    assert.equal((await call(store, { q: '塑料' }, { reader: f.memberReader, session, limiter })).status, 200)
    assert.equal((await call(store, { q: '塑料' }, { reader: f.memberReader, session, limiter })).status, 200)
    assert.equal((await call(store, { q: '塑料' }, { reader: f.memberReader, session, limiter })).status, 429)
    assert.equal((await call(store, { q: '塑料' }, { reader: f.memberReader, session: { role: 'member', userId: 'u2' }, limiter })).status, 200, 'per account')

    // 发布后 rewarm：重建完成前旧快照照常答（不回 warming），建好后换成新的。
    publish(f.assets, STAFF_PAPER, { passage: 'Volcanoes erupt.', summary: '火山喷发' })
    store.rewarm()
    assert.equal(store.isStale(), true)
    const during = await call(store, { q: '塑料' }, { reader: f.staffReader })
    assert.equal(during.status, 200, 'old snapshot keeps answering while the rebuild waits')
    assert.equal(during.payload.hits.length, 2)
    assert.deepEqual((await call(store, { q: '火山' }, { reader: f.staffReader })).payload.hits, [])
    await store.buildInBackground()
    assert.equal(store.isStale(), false)
    const volcano = await call(store, { q: '火山' }, { reader: f.staffReader })
    assert.deepEqual(volcano.payload.hits.map(hit => hit.groupId), [f.staffGroup])
    // 硬作废（测试、重置）才回 warming。
    store.invalidate()
    assert.equal((await call(store, { q: '火山' }, { reader: f.staffReader })).status, 503)
  } finally {
    f.cleanup()
  }
})

test('rewarm debounces: several changes within the quiet window build once', async () => {
  const f = fixture()
  try {
    let builds = 0
    const runWithReader = action => { builds += 1; return f.staffReader(action) }
    const store = createGroupSearchIndexStore({ paperAssetsDir: f.assets, runWithReader, warn: () => {}, rewarmQuietMs: 20 })
    store.rewarm()
    store.rewarm()
    store.rewarm()
    await new Promise(resolve => setTimeout(resolve, 80))
    for (let i = 0; i < 50 && !store.isWarm(); i += 1) await new Promise(resolve => setTimeout(resolve, 10))
    assert.equal(store.isWarm(), true)
    assert.equal(builds, 1)
  } finally {
    f.cleanup()
  }
})

test('search phrases feed the index and an upload triggers a rewarm', async () => {
  const { createSearchPhraseStore } = await import('./searchPhrases.mjs')
  const f = fixture()
  try {
    let rewarms = 0
    const phraseStore = createSearchPhraseStore({ paperAssetsDir: f.assets, phrasesDir: path.join(f.root, 'phrases'), runWithReader: f.staffReader, warn: () => {}, onWrite: () => { rewarms += 1 } })
    const store = createGroupSearchIndexStore({ paperAssetsDir: f.assets, searchPhraseStore: phraseStore, runWithReader: f.staffReader, warn: () => {} })
    const snapshot = await store.buildInBackground()
    assert.equal(snapshot.stats.groupsWithPhrases, 0)
    assert.throws(() => phraseStore.writePaperPhrases(PUBLIC_PAPER, { bad: true }))
    assert.equal(rewarms, 0, 'a rejected upload does not rewarm')
  } finally {
    f.cleanup()
  }
})

test('a cold search-phrase snapshot is built one paper per step and cached; an upload mid-build is not cached', async () => {
  const { createSearchPhraseStore } = await import('./searchPhrases.mjs')
  const f = fixture()
  try {
    const phraseStore = createSearchPhraseStore({ paperAssetsDir: f.assets, phrasesDir: path.join(f.root, 'phrases'), runWithReader: f.staffReader, warn: () => {} })
    // 建到一半失效（上传）：这份只交给调用方，不缓存。
    await f.staffReader(async () => {
      const steps = phraseStore.snapshotSteps()
      assert.equal(steps.next().value, `search-phrases:${PUBLIC_PAPER}`)
      phraseStore.invalidate()
      let step
      do step = steps.next(); while (!step.done)
      assert.equal(step.value.stats.papers, 2)
      assert.notEqual(phraseStore.getSnapshot(), step.value, 'the half-invalidated snapshot was not cached')
    })
    phraseStore.invalidate()
    const store = createGroupSearchIndexStore({ paperAssetsDir: f.assets, searchPhraseStore: phraseStore, runWithReader: f.staffReader, warn: () => {}, buildSliceMs: 0 })
    await store.buildInBackground()
    const { longestStepMs, longestStepLabel } = store.lastBuild()
    assert.ok(longestStepMs >= 0 && typeof longestStepLabel === 'string' && longestStepLabel.length > 0)
    // 找题检索分步建出来的搜法快照缓存住了：之后同一读者里取的是同一份，不再整段重建。
    const generation = await f.staffReader(async () => phraseStore.getSnapshot().generation)
    assert.equal(await f.staffReader(async () => phraseStore.getSnapshot().generation), generation)
    assert.equal(generation, 3, 'half-invalidated pass, the check above, then the index build; no rebuild after it')
  } finally {
    f.cleanup()
  }
})

test('the server wires the index: rebuild after publish and phrase uploads, warm at start, route mounted', async () => {
  const { readFileSync } = await import('node:fs')
  const api = readFileSync(new URL('../api.mjs', import.meta.url), 'utf8')
  const hook = /afterPublish\(\) \{([\s\S]*?)\n  \},/u.exec(api)?.[1] || ''
  assert.match(hook, /groupSearchIndexStore\.rewarm\(\)/u)
  assert.match(api, /onWrite: \(\) => groupSearchIndexStore\.rewarm\(\)/u)
  assert.match(api, /groupSearchIndexStore\.warm\(\{ delayMs: \d+ \}\)/u)
  assert.match(api, /\.\.\.createGroupSearchRoutes\(\)/u)
  assert.match(api, /runWithReader: runWithStaffReader \}\)\nconst groupSearchRateLimiter/u)
})

test('a stale snapshot that cannot be cached (no publication reader) retries at most 3 times, then waits for the next rewarm', async () => {
  const f = fixture()
  try {
    let builds = 0
    let reader = f.staffReader
    const runWithReader = action => { builds += 1; return reader(action) }
    const store = createGroupSearchIndexStore({ paperAssetsDir: f.assets, runWithReader, warn: () => {}, rewarmQuietMs: 5 })
    await store.buildInBackground()
    reader = action => action() // 读者给不出发布记录：建出来不缓存
    builds = 0
    store.rewarm()
    await new Promise(resolve => setTimeout(resolve, 300))
    assert.equal(builds, 3)
    assert.equal(store.isStale(), true, 'the old snapshot keeps answering')
    store.rewarm()
    await new Promise(resolve => setTimeout(resolve, 300))
    assert.equal(builds, 6, 'a new rewarm starts a new round of 3')
  } finally {
    f.cleanup()
  }
})

test('a rebuild that throws also stops after 3 tries', async () => {
  const f = fixture()
  try {
    let builds = 0
    let failing = false
    const runWithReader = action => { builds += 1; if (failing) return Promise.reject(new Error('boom')); return f.staffReader(action) }
    const store = createGroupSearchIndexStore({ paperAssetsDir: f.assets, runWithReader, warn: () => {}, rewarmQuietMs: 5 })
    await store.buildInBackground()
    failing = true
    builds = 0
    store.rewarm()
    await new Promise(resolve => setTimeout(resolve, 300))
    assert.equal(builds, 3)
    assert.equal(store.isStale(), true)
  } finally {
    f.cleanup()
  }
})

test('意思向量表读不出来时，词面检索照常（BUB-800）', async () => {
  const rig = fixture()
  const warnings = []
  try {
    const store = createGroupSearchIndexStore({
      paperAssetsDir: rig.assets, runWithReader: rig.staffReader, warn: line => warnings.push(line),
      loadWords: () => { throw new Error('坏文件') },
    })
    await store.buildInBackground()
    assert.equal(store.isWarm(), true)
    assert.ok(warnings.some(line => line.includes('只用词面')))
    const reply = await call(store, { q: '塑料' }, { reader: rig.memberReader })
    assert.deepEqual(reply.payload.hits.map(hit => hit.groupId), [rig.publicGroup])
  } finally { rig.cleanup() }
})
