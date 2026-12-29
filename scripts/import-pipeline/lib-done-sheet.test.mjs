import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { WALK_PARTS } from '../../shared/paper-qa/walkFindings.mjs'
import { digestJson, sha256 } from '../../shared/paper-canonical/stable.mjs'
import { doneRecheckNamed, doneSheetOf } from './batch-run.mjs'
import { buildDoneSheet, doneSheetFixes, doneSheetHeadline, doneSheetLines, doneSheetTable } from './lib-done-sheet.mjs'
import { expireDoneSheet, onlineSession, readLocal, readOnline, readOnlineRevision } from './lib-done-sheet-read.mjs'
import { doneCheckAfterRepair } from './repair.mjs'

const paperId = 'paper-fixture'
const group = name => `group:${paperId}:${name}`
const question = number => `question:${paperId}:${number}`
const BASE = `/paper-assets/${paperId}/versions/v1`
const RECORD = '/api/import-review-preview/revisions/rev-1/files?path=listening-recording-check-v1.json'
const ANALYSES = {
  'reading-choice-analysis-v1.json': { questions: { [question(21)]: {}, [question(22)]: {}, [question(23)]: {} } },
  'cloze-analysis-v1.json': { blanks: { [question(41)]: {} } },
  'grammar-fill-analysis-v1.json': { blanks: { [question(56)]: {} } },
  'writing-analysis-v1.json': { groups: { [group('writing-application')]: {} } },
  'listening-analysis-v1.json': { materials: { t1: { transcript: 'W: Hi.', summaryZh: '打招呼', sentences: [{ id: 's1', passes: [{ start: 1, end: 2 }] }] } } },
}

// Where the cards sit on the page is import-cards.test.mjs's; here the stored document says it.
// Judged on the whole passages, not on the page's copy, which leaves the figures out.
const judgeCards = ({ stored, consumption }) => ({ digests: consumption.whole ? { [group('reading-a')]: 'text-1' } : {}, ids: (stored?.cards ?? []).map(({ id }) => id), content: JSON.stringify(stored?.cards ?? []), elsewhere: false,
  bySentence: 0, missing: [], wrongAnswer: [], ...stored?.judged })
// Answers like the server, so one removed thing online is one line changed in `routes`.
function server({ version = 'v1', revisionId = 'rev-1' } = {}) {
  const base = BASE.replace('v1', version)
  const routes = {
    [`/api/paper-canonical/consumption?paperId=${paperId}`]: { whole: true },
    [`/api/paper-browse/open?paperId=${paperId}`]: {
      version, publicationDigest: `sha256:${version}`, assetBase: base,
      asset: { content: { groups: {
        [group('listening-short')]: { groupType: 'listening', questionIds: ['question:listening:1'] },
        [group('reading-a')]: { groupType: 'reading', questionIds: [question(21), question(22)] },
        [group('reading-b')]: { groupType: 'reading', questionIds: [question(23)] },
        [group('cloze')]: { groupType: 'cloze', questionIds: [question(41)] },
        [group('grammar-fill')]: { groupType: 'grammarFill', questionIds: [question(56)] },
        [group('error-correction')]: { groupType: 'errorCorrection', questionIds: [question(66)] },
        [group('writing-application')]: { groupType: 'writing', questionIds: [] } } } },
      consumption: { mediaArtifacts: [{ mediaId: 'fig-1', sha256: 'a', displayVariant: { sha256: 'b' } }],
        listeningAudio: { url: '/a.mp3', sha256: 'sha256:audio', segments: [{ segmentId: 't1', questionNumbers: [1], startSeconds: 1, endSeconds: 5 }] } },
      productReview: { status: 'ok', detail: { published: { revisionId }, latest: { id: revisionId } } },
      pdfInventory: { status: 'ok', inventory: { editions: ['largeComplete', 'largeNoListening', 'economy8', 'answerOnly'], analysisAvailable: true } },
    },
    ...Object.fromEntries(Object.entries(ANALYSES).map(([file, body]) => [`${base}/analyses/${file}`, structuredClone(body)])),
    [`/api/import-agent-reviews/papers/${paperId}/pdf-upgrade-pack`]: { source: { publicationDigest: `sha256:${version}` },
      pack: { status: 'active', manifestFile: { sha256: 'pack-1' }, pageCounts: { noListening8: 8, listening8: 8, listeningComfort: 10 } } },
    [`/api/search-phrases/${paperId}`]: { groups: Object.fromEntries(['reading-a', 'reading-b', 'cloze', 'grammar-fill'].map(name => [group(name), { status: 'fresh' }])), missing: [] },
    [`/api/reading-cards/${paperId}`]: { cards: [{ id: 'c-1' }] },
    [`/api/similar-vectors/pending?paperId=${paperId}`]: { items: [] },
    [`/api/similar-vectors/pending?paperId=${paperId}&kind=listening`]: { items: [] },
    [`/api/paper-dictionary/sense-queue/${paperId}?limit=1`]: { paper: { versionName: version }, items: [], nextCursor: null },
    [`/api/grammar-single-blank/qc-queue?paperId=${paperId}`]: { paper: { questions: 1, excluded: 0, pending: [] } },
    [`/api/listening-connected-speech?paperId=${paperId}`]: { segments: { t1: {} }, dropped: 0 },
    [`/api/listening-rec-labels/${paperId}`]: { questions: 1, missing: [] },
    [`/api/import-review-preview/revisions/${revisionId}/files?path=listening-recording-check-v1.json`]: { audioSha256: 'sha256:audio', segments: [
      { segmentId: 't1', transcriptSha256: sha256('W: Hi.'), cut: { startSeconds: 1, endSeconds: 5 }, differences: [] }] },
    [`${base}/listening/playback-opus24.webm`]: {}, [`${base}/listening/playback-aac32.m4a`]: {},
  }
  const answer = async target => target in routes
    ? (typeof routes[target] === 'number' ? { status: routes[target], body: {} } : { status: 200, body: routes[target] }) : { status: 404, body: {} }
  // Like the server: the import addresses turn the walk account away, except the PDF pack.
  const get = async target => /^\/api\/import-agent-reviews\/(?!.*\/pdf-upgrade-pack$)/u.test(target) ? { status: 401, body: {} } : answer(target)
  get.asImporter = async target => target.startsWith('/api/import-agent-reviews/') ? answer(target) : { status: 403, body: {} }
  // Which passages lack a judgment is verify-vocab-report's; here `routes.vocab` says it.
  const judgeVocab = async () => { if (routes.vocab instanceof Error) throw routes.vocab; return { gaps: [], texts: { cloze: 'He saw.' }, ...routes.vocab } }
  return { routes, online: () => readOnline(paperId, get, { judgeCards, judgeVocab }) }
}

const walk = (revisionId, extra = {}) => ({ revisionId, blockers: 0, layoutFailures: 3, siteLayoutFailures: 3, parts: WALK_PARTS.map(([part]) => ({ part, status: 'ran' })), ...extra })
const local = extra => ({
  figures: { schemaVersion: 'figure-decisions-v1', figures: [{ mediaId: 'fig-1', status: 'final', method: 'vector', shownPpi: 300, originalSha256: 'a', shownSha256: 'b', figureBlockDigest: null, edgesChecked: true }] },
  blindSolve: { state: 'settled', required: true, waitingOwner: [] },
  doubts: [{ id: '校对 p1-3', text: 'recieve' }],
  decisions: { uncertain: [{ id: '校对 p1-3', text: 'recieve', conclusion: 'kept', reason: '原卷如此' }] },
  series: { series: [{ label: '山西', children: [{ label: '太原', paperIds: [paperId] }] }] },
  walks: [walk('rev-1')], packChecks: [{ packSha256: 'pack-1', problems: [], warnings: [] }], ...extra,
})
const sheetOf = async (site, more = {}, previous = null) =>
  buildDoneSheet({ paperId, online: await site.online(), local: local(more.local), ownerPromotes: more.ownerPromotes ?? null }, previous)
const item = (sheet, key) => sheet.items.find(entry => entry.key === key)
const partOf = (sheet, key, name) => item(sheet, key).parts.find(entry => entry.name.includes(name))
const open = sheet => sheet.items.filter(({ status }) => !['齐了', '本卷不需要'].includes(status)).map(({ key, status }) => `${key} ${status}`)

test('a complete paper is done, and what it does without is shown with the reason', async () => {
  const sheet = await sheetOf(server())
  assert.deepEqual(open(sheet), [])
  assert.deepEqual([sheet.done, doneSheetFixes(sheet)], [true, []])
  assert.equal(sheet.items.every(({ checkedVersion }) => checkedVersion === 'v1'), true)
  assert.match(doneSheetTable(sheet), /短文改错 error-correction（本卷不需要：这种题型没有讲评合同/u)
  assert.deepEqual(doneSheetLines([{ paperId, paperName: '甲', sheet }]), [])
})

// Acceptance (BUB-626): take one thing away online, that item alone is 缺, on the same version.
for (const [what, key, name, take, fix] of [
  ['one passage vector', 'search', '文章向量', routes => routes[`/api/similar-vectors/pending?paperId=${paperId}`].items.push({ groupId: group('reading-a'), reason: 'missing' }), ['vectors']],
  ['one listening topic vector', 'search', '听力话题向量', routes => routes[`/api/similar-vectors/pending?paperId=${paperId}&kind=listening`].items.push({ groupId: 't1', reason: 'missing' }), ['vectors']],
  ['one group of search phrases', 'search', '搜法', routes => { delete routes[`/api/search-phrases/${paperId}`].groups[group('cloze')]; routes[`/api/search-phrases/${paperId}`].missing.push(group('cloze')) }, ['phrases']],
  ['one passage summary, which the pending list leaves out', 'search', '文章向量', routes => { delete routes[`/api/search-phrases/${paperId}`].groups[group('reading-b')] }, []],
  ['one listening summary, which the pending list leaves out', 'search', '听力话题向量', routes => { routes[`${BASE}/analyses/listening-analysis-v1.json`].materials.t1.summaryZh = ' ' }, []],
  ['one analysis file', 'analyses', '完形', routes => { delete routes[`${BASE}/analyses/cloze-analysis-v1.json`] }, []],
  ['one group inside an analysis file', 'analyses', 'reading-b', routes => { delete routes[`${BASE}/analyses/reading-choice-analysis-v1.json`].questions[question(23)] }, []],
  ['one new PDF', 'pdfs', '新款有听力大字', routes => { delete routes[`/api/import-agent-reviews/papers/${paperId}/pdf-upgrade-pack`].pack.pageCounts.listeningComfort }, ['pdfPack']],
  ['all new PDFs, once there', 'pdfs', '新款无听力大字', routes => { routes[`/api/import-agent-reviews/papers/${paperId}/pdf-upgrade-pack`].pack = null }, ['pdfPack']],
  ['the reading cards of a new paper', 'readingCards', '阅读小卡', routes => { delete routes[`/api/reading-cards/${paperId}`]; routes[`/api/import-agent-reviews/papers/${paperId}`] = { revisions: [{ createdAt: '2026-12-26T00:00:00.000Z' }] } }, []],
  ['one transcript', 'listening', '原文', routes => { routes[`${BASE}/analyses/listening-analysis-v1.json`].materials.t1.transcript = '' }, []],
  ['the record of the transcript against the recording', 'listening', '对过录音', routes => { delete routes[RECORD] }, []],
  ['one material in that record', 'listening', '对过录音', routes => { routes[RECORD].segments = [] }, []],
  ['a reason for a word the recording does not have', 'listening', '对过录音', routes => routes[RECORD].segments[0].differences.push({ kind: 'unheard', written: 'Hi' }), []],
  ['one sentence cut', 'listening', '切点', routes => { routes[`${BASE}/analyses/listening-analysis-v1.json`].materials.t1.sentences.push({ id: 's2', passes: [] }) }, []],
  ['the connected speech marks', 'listening', '连读', routes => { routes[`/api/listening-connected-speech?paperId=${paperId}`].segments = {} }, ['speech']],
  ['one listening label', 'listening', '推荐标签', routes => routes[`/api/listening-rec-labels/${paperId}`].missing.push({ questionId: 'question:listening:1', fingerprint: 'f' }), ['labels']],
  ['one low-data track', 'listening', 'AAC', routes => { delete routes[`${BASE}/listening/playback-aac32.m4a`] }, ['renditions']],
]) test(`without ${what} the paper is not done`, async () => {
  const site = server()
  const before = await sheetOf(site)
  take(site.routes)
  const sheet = await sheetOf(site, {}, before)
  assert.deepEqual(open(sheet), [`${key} 缺`])
  assert.equal(partOf(sheet, key, name).status, '缺')
  assert.deepEqual(doneSheetFixes(sheet), fix)
  assert.equal(sheet.complete, false)
})

// BUB-634: a reminder. It names the passages, never holds the paper back, and a failed look is never "none missing".
test('passages the vocabulary report has not judged are named and do not hold the paper back', async () => {
  const site = server()
  const judged = await sheetOf(site)
  assert.equal(item(judged, 'vocabReport').status, '齐了')
  site.routes.vocab = { gaps: [{ family: 'reading-b', reason: 'changed', words: ['quoll', 'zibble'] }, { family: 'cloze', reason: 'unjudged', words: [] }] }
  for (const previous of [null, judged]) {
    const sheet = await sheetOf(site, {}, previous)
    assert.deepEqual([open(sheet), sheet.done, sheet.complete], [['vocabReport 等批量补'], true, true])
    assert.equal(partOf(sheet, 'vocabReport', '词汇报告').reason, '阅读 B 字变了，2 个词没归类；完形 没判过，0 个词没归类。判完随下次推送上线，之前页面显示待核')
  }
  site.routes.vocab = { local: true, gaps: [{ family: 'cloze', reason: 'unjudged' }] }
  assert.match(partOf(await sheetOf(site), 'vocabReport', '词汇报告').reason, /^完形 没判过（按本机检出的判断表）/u)
  site.routes.vocab = { local: true }
  assert.equal(partOf(await sheetOf(site), 'vocabReport', '词汇报告').reason, '1 篇都判过（按本机检出的判断表）')
  site.routes.vocab = { excluded: true }
  assert.equal(item(await sheetOf(site), 'vocabReport').status, '本卷不需要')
  for (const vocab of [new Error('表读坏了'), { texts: {} }]) {
    site.routes.vocab = vocab
    const sheet = await sheetOf(site)
    const { status, parts: [{ reason }] } = item(sheet, 'vocabReport')
    assert.deepEqual([status, sheet.done], ['等批量补', true])
    assert.match(reason, /没查/u)
  }
  // 听力解析没读到，不能拿半篇文字当判过了，也不能把清单上的听力划掉。
  site.routes.vocab = {}
  site.routes[`${BASE}/analyses/listening-analysis-v1.json`] = 500
  assert.match(partOf(await sheetOf(site), 'vocabReport', '词汇报告').reason, /没查.*听力解析没读到|听力解析没读到.*没查/u)
})

// BUB-694.
test('reading cards: what is stored, where it sits, and what the finished file on this machine says', async () => {
  const route = `/api/reading-cards/${paperId}`
  const judged = async (stored, cards, uploaded = '2026-12-26T00:00:00.000Z') => {
    const site = server()
    if (stored === undefined) delete site.routes[route]
    else site.routes[route] = stored
    site.routes[`/api/import-agent-reviews/papers/${paperId}`] = { revisions: [{ createdAt: uploaded }] }
    const sheet = await sheetOf(site, { local: { readingCards: cards && { digests: { [group('reading-a')]: 'text-1' }, content: '[{"id":"c-1"}]', count: 1, written: 1, waitingOwner: [], none: [], ...cards } } })
    return [item(sheet, 'readingCards').status, doneSheetFixes(sheet), partOf(sheet, 'readingCards', '阅读小卡').reason ?? '', sheet]
  }
  const online = extra => ({ cards: [{ id: 'c-1' }], judged: extra })
  assert.deepEqual((await judged(online({ bySentence: 1 }))).slice(0, 3), ['齐了', [], '1 张，其中 1 张靠原句找回'])
  assert.equal((await judged(online({ missing: ['「x」词组不在这一篇里了'] })))[0], '过期')
  assert.equal((await judged(online({ wrongAnswer: ['「x」第 21 题'] })))[0], '过期')
  assert.equal((await judged(503))[0], '缺', 'a failed read is never "no cards"')
  // Written here, not online: uploaded by done-check only while it still fits the version online.
  assert.deepEqual((await judged(undefined, {})).slice(0, 2), ['缺', ['cards']])
  assert.deepEqual((await judged(undefined, { digests: { [group('reading-a')]: 'text-0' } })).slice(0, 2), ['过期', []])
  assert.deepEqual((await judged(undefined, { content: '[]', count: 0, none: [{ group: 'reading-a', reason: '没有生僻的背景' }] })).slice(0, 3), ['本卷不需要', [], '不用出：reading-a 没有生僻的背景'])
  assert.equal((await judged(undefined, { content: '[]', count: 0, written: 3 }))[2], '写过 3 张，核对后都没留')
  // The finished file changed after the upload: a card reworded, one the Owner refused, all of them gone.
  for (const [content, count] of [['[{"id":"c-1","here":"改过"}]', 1], ['[]', 0]]) assert.deepEqual((await judged(online(), { content, count })).slice(0, 2), ['过期', ['cards']], content)
  // A rewritten passage: the old cards online no longer show, and the upload is what mends it.
  assert.deepEqual((await judged(online({ missing: ['「x」词组不在这一篇里了'] }), { content: '[{"id":"c-2"}]' })).slice(0, 2), ['过期', ['cards']])
  assert.deepEqual((await judged(online({ elsewhere: true }), { content: '[]', count: 0 })).slice(0, 2), ['齐了', []], 'cards written elsewhere are not swapped for ours')
  const [status, , , sheet] = await judged(online(), { waitingOwner: [{ anchor: 'temple', ruleNo: 2, ruleWhy: '评价了信仰' }] })
  assert.deepEqual([status, sheet.complete, sheet.done], ['等 Owner', true, false])
  // By the date the server knows, not by whether this machine has the files.
  assert.equal((await judged(undefined, null, '2026-12-20T00:00:00.000Z'))[0], '等批量补')
  assert.equal((await judged(undefined, null))[0], '缺')
  assert.equal((await judged(undefined, null, null))[0], '缺')
})

// The production switch is off, so a track the server holds reads as 404 (2026-12-24, BUB-626).
test('an uploaded low-data track counts while the switch is off, for this recording only', async () => {
  const site = server()
  const audio = site.routes[`/api/paper-browse/open?paperId=${paperId}`].consumption.listeningAudio
  audio.sha256 = 'sha256:now'
  const aac = `${BASE}/listening/playback-aac32.m4a`
  delete site.routes[`${BASE}/listening/playback-opus24.webm`]
  delete site.routes[aac]
  const status = async upload => partOf(await sheetOf(site, { local: { renditionUploads: { opus24: upload } } }), 'listening', 'Opus')
  const uploaded = await status({ ok: true, playbackSha256: 'sha256:now' })
  assert.deepEqual([uploaded.status, uploaded.reason], ['齐了', '已上传，线上开关还没开'])
  for (const upload of [undefined, { ok: false, warning: 'x' }, { ok: true, playbackSha256: 'sha256:before' }, { ok: true }]) {
    assert.equal((await status(upload)).status, '缺', JSON.stringify(upload))
  }
  site.routes[aac] = {}
  assert.equal((await status({ ok: true, playbackSha256: 'sha256:now' })).status, '缺', 'AAC opens, so the switch is on and Opus is gone')
  delete site.routes[aac]
  delete audio.sha256
  assert.equal((await status({ ok: true })).status, '缺', 'no digest is no match')
})

test('a segment played past its stored end still matches the check of the stored cut (BUB-740)', async () => {
  const site = server()
  Object.assign(site.routes[`/api/paper-browse/open?paperId=${paperId}`].consumption.listeningAudio.segments[0], { endSeconds: 5.44, storedEndSeconds: 5 })
  assert.deepEqual(open(await sheetOf(site)), [])
})

test('a segment that keeps a sound before the voice must be played from after it online (BUB-770)', async () => {
  const site = server()
  const segment = site.routes[`/api/paper-browse/open?paperId=${paperId}`].consumption.listeningAudio.segments[0]
  const status = async playedFrom => { const { status: found, reason } = partOf(await sheetOf(site, { local: { playedFrom } }), 'listening', '段开头') ?? {}; return [found, reason] }
  const skipped = [{ segmentId: 't1', startSeconds: 1, playedFrom: 2.8 }]
  const [missing, why] = await status(skipped)
  assert.equal(missing, '缺')
  assert.match(why, /t1 该从 2\.8 秒放起/u)
  assert.deepEqual(await status([{ ...skipped[0], startSeconds: 1.5 }]), [undefined, undefined], 'recut since')
  Object.assign(segment, { startSeconds: 2.8, storedStartSeconds: 1 })
  assert.deepEqual(await status(skipped), ['齐了', 't1 播放时会自动从约 2.8 秒起'])
  assert.deepEqual(await status([]), [undefined, undefined])
})

test('a transcript, cut or recording changed after the check makes the record out of date', async () => {
  for (const change of [record => { record.segments[0].transcriptSha256 = sha256('W: Hello.') }, record => { record.segments[0].cut.endSeconds = 6 }, record => { record.audioSha256 = 'sha256:other' }]) {
    const site = server()
    change(site.routes[RECORD])
    assert.equal(partOf(await sheetOf(site), 'listening', '对过录音').status, '过期')
  }
  const site = server()
  site.routes[RECORD].segments[0].differences.push({ kind: 'unheard', written: 'Hi', reason: '听过，是 Hi' }, { kind: 'name', written: 'Sadik' })
  assert.deepEqual(open(await sheetOf(site)), [])
})

test('a paper from before the check waits for the old papers’ batch, a new one does not', async () => {
  for (const [createdAt, status, headline] of [['2026-11-19T15:00:00.000Z', '等批量补', '这份卷该做的都齐了；等批量补：旧卷听力原文对录音'], ['2026-12-26T15:00:00.000Z', '缺', '没导完：听力缺']]) {
    for (const change of [routes => { delete routes[RECORD] }, routes => { routes[RECORD].segments = [] }]) {
      const site = server()
      change(site.routes)
      site.routes[`/api/import-agent-reviews/papers/${paperId}`] = { revisions: [{ createdAt: '2026-12-27T00:00:00.000Z' }, { createdAt }] }
      const sheet = await sheetOf(site)
      assert.equal(partOf(sheet, 'listening', '对过录音').status, status)
      assert.equal(doneSheetHeadline(sheet), headline)
    }
  }
})

// What is made for many papers at once (2026-12-24, BUB-626).
const batchRoutes = {
  senses: routes => routes[`/api/paper-dictionary/sense-queue/${paperId}?limit=1`].items.push({}),
  grammarQc: routes => routes[`/api/grammar-single-blank/qc-queue?paperId=${paperId}`].paper.pending.push(question(56)),
  pdfs: routes => { routes[`/api/import-agent-reviews/papers/${paperId}/pdf-upgrade-pack`].pack = null },
}
const statuses = sheet => Object.keys(batchRoutes).map(key => item(sheet, key).status)

test('sense judging, blank checks and new PDFs never made wait for the batch and do not hold the paper back', async () => {
  const site = server()
  for (const take of Object.values(batchRoutes)) take(site.routes)
  const sheet = await sheetOf(site, { local: { packChecks: [] } })
  assert.deepEqual([statuses(sheet), open(sheet).length, sheet.complete, sheet.done], [['等批量补', '等批量补', '等批量补'], 3, true, true])
  assert.equal(doneSheetHeadline(sheet), '这份卷该做的都齐了；等批量补：判义、语法单空质检、新三款 PDF')
  // Something really missing, also in the same item, still says so.
  site.routes[`/api/similar-vectors/pending?paperId=${paperId}`].items.push({ groupId: group('reading-a'), reason: 'missing' })
  site.routes[`/api/paper-browse/open?paperId=${paperId}`].pdfInventory.inventory.editions.pop()
  const short = await sheetOf(site, { local: { packChecks: [] } })
  assert.deepEqual([item(short, 'pdfs').status, item(short, 'search').status, short.complete], ['缺', '缺', false])
  assert.equal(doneSheetHeadline(short), '没导完：PDF缺、检索缺；等批量补：判义、语法单空质检、新三款 PDF')
  // Handed over by paper, one list for each.
  assert.deepEqual(doneSheetLines([{ paperId, paperName: '甲', sheet }, { paperId: 'paper-b', paperName: '乙', sheet }]).slice(1),
    ['判义', '语法单空质检', '新三款 PDF'].map(name => `- ${name} 2 份：paper-fixture,paper-b`))
  // A sheet that was not checked again says nothing about what is left.
  assert.deepEqual(doneSheetLines([{ paperId, paperName: '甲', sheet: { ...sheet, done: false, unchecked: '还没重查' } }]).length, 2)
})

test('made once but not for the version online is not waiting for the batch', async () => {
  const before = await sheetOf(server())
  const site = server({ version: 'v2', revisionId: 'rev-2' })
  for (const take of Object.values(batchRoutes)) take(site.routes)
  assert.deepEqual(statuses(await sheetOf(site, { local: { packChecks: [] } }, before)), ['过期', '过期', '过期'])
  // No earlier sheet saw them, but a check on this machine knows there was a pack.
  assert.equal(item(await sheetOf(site), 'pdfs').status, '缺')
  for (const route of [`/api/paper-dictionary/sense-queue/${paperId}?limit=1`, `/api/grammar-single-blank/qc-queue?paperId=${paperId}`, `/api/import-agent-reviews/papers/${paperId}/pdf-upgrade-pack`]) site.routes[route] = 503
  assert.deepEqual(statuses(await sheetOf(site, { local: { packChecks: [] } })), ['缺', '缺', '缺'], 'what cannot be read')
})

test('a pack taken down because its check failed says why, and is not built again', async () => {
  const site = server()
  site.routes[`/api/import-agent-reviews/papers/${paperId}/pdf-upgrade-pack`].pack.status = 'disabled'
  const sheet = await sheetOf(site, { local: { packChecks: [{ packSha256: 'pack-1', problems: ['核查没跑成：x'], warnings: [] }] } })
  assert.equal(partOf(sheet, 'pdfs', '新款无听力大字').reason, '核查不过，已停用：核查没跑成：x')
  assert.deepEqual([sheet.complete, doneSheetFixes(sheet)], [false, []])
  assert.match(partOf(await sheetOf(site, { local: { packChecks: [] } }), 'pdfs', '新款无听力大字').reason, /没启用（disabled）/u)
})

// The new PDFs mostly come the night after the walk (BUB-627).
test('new PDFs nobody checked, or built again since, are not done; done-check checks them', async () => {
  const site = server()
  const status = async packChecks => { const sheet = await sheetOf(site, { local: { packChecks } }); return [sheet.complete, partOf(sheet, 'pdfs', '新三款核查').reason ?? '', doneSheetFixes(sheet)] }
  assert.deepEqual(await status([]), [false, '出了还没核查', ['packCheck']])
  assert.deepEqual(await status([{ packSha256: 'pack-0', problems: [], warnings: [] }]), [false, '出了还没核查', ['packCheck']])
  assert.deepEqual(await status([{ packSha256: 'pack-1', problems: ['第 1 页几乎是空的'], warnings: [] }]), [false, '有问题：第 1 页几乎是空的', ['packCheck']])
  assert.deepEqual(await status([{ packSha256: 'pack-1', problems: [], warnings: [] }]), [true, '', []])
  // A warning asks for a look; it is open until the look is written down for this very pack.
  const warned = async packWarnings => sheetOf(site, { local: { packChecks: [{ packSha256: 'pack-1', problems: [], warnings: ['退到 3 张 A3'] }], decisions: { ...local().decisions, packWarnings } } })
  const statusOf = async packWarnings => partOf(await warned(packWarnings), 'pdfs', '新三款核查').status
  assert.deepEqual([await statusOf([]), await statusOf([{ packSha256: 'pack-0', reason: '看过' }]), await statusOf([{ packSha256: 'pack-1', reason: '看过，分页正常' }])], ['缺', '缺', '齐了'])
  assert.match(doneSheetTable(await warned([{ packSha256: 'pack-1', reason: '看过，分页正常' }])), /退到 3 张 A3。结论：看过，分页正常/u)
})

test('after a repair the touched items are 过期 and the others stay 齐了', async () => {
  const before = await sheetOf(server())
  const site = server({ version: 'v2', revisionId: 'rev-2' })
  site.routes[`/api/import-agent-reviews/papers/${paperId}/pdf-upgrade-pack`].pack = null
  site.routes[`/api/similar-vectors/pending?paperId=${paperId}`].items.push({ groupId: group('reading-a'), reason: 'stale' })
  site.routes[`/api/listening-connected-speech?paperId=${paperId}`].dropped = 2
  site.routes[`/api/paper-dictionary/sense-queue/${paperId}?limit=1`].paper.versionName = 'v1'
  const sheet = await sheetOf(site, {}, before)
  assert.deepEqual(open(sheet), ['pdfs 过期', 'listening 过期', 'search 过期', 'senses 过期', 'walk 过期'])
  assert.match(partOf(sheet, 'pdfs', '新款有听力小字').reason, /v1 时是齐的，换成 v2/u)
  assert.equal(partOf(sheet, 'search', '搜法').status, '齐了')
  // Still 过期 on the next look, and never mistaken for a query that failed.
  assert.equal(partOf(await sheetOf(site, {}, sheet), 'pdfs', '新款有听力小字').status, '过期')
  site.routes[`/api/import-agent-reviews/papers/${paperId}/pdf-upgrade-pack`] = 503
  assert.equal(partOf(await sheetOf(site, {}, sheet), 'pdfs', '新款有听力小字').status, '缺')
})

test('what cannot be read is 缺 with the reason, for one read and for the whole site', async () => {
  const site = server()
  site.routes[`/api/listening-rec-labels/${paperId}`] = 405
  assert.match(partOf(await sheetOf(site), 'listening', '推荐标签').reason, /查不到：HTTP 405/u)
  // An empty pending list from a server that does not know the paper proves nothing.
  delete site.routes[`/api/search-phrases/${paperId}`]
  site.routes[`/api/search-phrases/${paperId}`] = 500
  assert.equal(partOf(await sheetOf(site), 'search', '文章向量').status, '缺')
  delete site.routes[`/api/paper-browse/open?paperId=${paperId}`]
  const gone = await sheetOf(site)
  assert.deepEqual([gone.complete, item(gone, 'analyses').status, item(gone, 'blindSolve').status], [false, '缺', '齐了'])
  assert.match(item(gone, 'pdfs').parts[0].reason, /线上没有这份卷/u)
})

test('a paper without listening or pictures does not need their items', async () => {
  const site = server()
  const page = site.routes[`/api/paper-browse/open?paperId=${paperId}`]
  delete page.asset.content.groups[group('listening-short')]
  page.consumption = {}
  page.pdfInventory.inventory.editions = ['largeNoListening', 'economy8', 'answerOnly']
  site.routes[`/api/import-agent-reviews/papers/${paperId}/pdf-upgrade-pack`].pack.pageCounts = { noListening8: 8 }
  const sheet = await sheetOf(site, { local: { figures: null } })
  assert.deepEqual([open(sheet), item(sheet, 'listening').status, item(sheet, 'figures').status], [[], '本卷不需要', '本卷不需要'])
})

test('the online revision has to be the latest one submitted', async () => {
  const site = server()
  site.routes[`/api/paper-browse/open?paperId=${paperId}`].productReview.detail.latest.id = 'rev-2'
  assert.equal(item(await sheetOf(site), 'version').status, '过期')
  const waiting = await sheetOf(site, { ownerPromotes: 'rev-2' })
  assert.deepEqual([item(waiting, 'version').status, waiting.complete, waiting.done], ['等 Owner', true, false])
})

test('figures: every picture online needs a final decision about that very picture', async () => {
  const site = server()
  const figure = local().figures.figures[0]
  const judge = async change => item(await sheetOf(site, { local: { figures: { schemaVersion: 'figure-decisions-v1', figures: [{ ...figure, ...change }] } } }), 'figures').status
  assert.equal(await judge({ shownSha256: 'old' }), '过期')
  assert.equal(await judge({ mediaId: 'other' }), '缺')
  assert.equal(await judge({ status: 'pending' }), '缺')
  assert.equal(await judge({ status: 'waiting-owner', reason: '原卷也糊' }), '等 Owner')
  assert.equal(await judge({ shownPpi: 144 }), '缺')
  assert.equal(await judge({ method: 'redraw', shownPpi: 100 }), '缺')
  assert.equal(await judge({ method: 'redraw', shownPpi: 100, ownerRef: 'msg', textChecked: true }), '齐了')
  assert.equal(await judge({ method: 'redraw', shownPpi: 100, ownerRef: 'msg', textChecked: false }), '缺', 'words in the redrawn picture')
  assert.equal(await judge({ markErased: true }), '缺', 'a covered mark')
  assert.equal(await judge({ markErased: true, ownerRef: 'msg' }), '齐了')
  assert.equal(await judge({ method: 'figure-block' }), '缺')
  // Owner 2026-12-24: a cut from the page is not a finished figure, unless he let this one stay.
  assert.equal(await judge({ method: 'recut' }), '缺')
  assert.equal(await judge({ method: 'recut', keepCut: '照片' }), '缺')
  assert.equal(await judge({ method: 'recut', keepCut: '照片', ownerRef: 'msg' }), '齐了')
  for (const method of ['vector', 'redraw', 'figure-block']) for (const edgesChecked of [false, undefined]) {
    assert.equal(await judge({ method, ownerRef: 'msg', figureBlockDigest: 'd', edgesChecked }), '缺', `${method}, edges ${edgesChecked}`)
  }
  const figureBlock = { canvas: { width: 10, height: 10 }, items: [] }
  const drawn = { method: 'figure-block', figureBlockDigest: digestJson(figureBlock) }
  assert.equal(await judge(drawn), '过期', 'the original picture is online, its figure block is not')
  site.routes[`/api/paper-browse/open?paperId=${paperId}`].consumption.selections = [{ projectedOccurrences: [{ media: [{ mediaId: 'fig-1', figureBlock }] }] }]
  assert.equal(await judge(drawn), '齐了')
  assert.equal(await judge({ ...drawn, figureBlockDigest: 'sha256:other' }), '过期')
  assert.equal(item(await sheetOf(site, { local: { figures: null } }), 'figures').status, '缺')
})

test('a batch rerun asks production only about the papers named', () => {
  assert.equal(doneRecheckNamed({ submit: true }, paperId), false)
  assert.equal(doneRecheckNamed({ submit: true, 'recheck-done': `other, ${paperId}` }, paperId), true)
  assert.equal(doneRecheckNamed({ 'recheck-done': paperId }, paperId), false)
})

test('independent answers, doubtful words, series and the walk', async () => {
  const site = server()
  const status = async (key, more) => item(await sheetOf(site, { local: more }), key).status
  const list = unreadable => status('blindSolve', { blindSolve: { state: 'settled', required: true, waitingOwner: [], unreadable } })
  const counts = { reported: 4, ourError: 1, sourceMisprint: 2, noChange: 1, fixed: 2, waiting: 0, unfinished: 0 }
  assert.deepEqual([await list(null), await list(counts), await list({ ...counts, waiting: 1 }), await list({ ...counts, unfinished: 1 })], ['齐了', '齐了', '等 Owner', '缺'])
  const solve = (state, required = true) => status('blindSolve', { blindSolve: { state, required, waitingOwner: [41] } })
  assert.deepEqual([await solve('stale'), await solve('waiting_owner'), await solve('missing'), await solve('missing', false), await solve('unclassified')],
    ['过期', '等 Owner', '缺', '本卷不需要', '缺'])
  const doubt = uncertain => status('doubts', { decisions: { uncertain } })
  const entry = { id: '校对 p1-3', text: 'recieve', conclusion: 'changed', reason: '按上下文' }
  assert.deepEqual([await doubt([]), await doubt([entry]), await doubt([{ ...entry, text: 'other' }]), await doubt([{ ...entry, conclusion: 'waiting_owner' }]), await doubt([{ ...entry, reason: '' }])],
    ['缺', '齐了', '过期', '等 Owner', '缺'])
  assert.equal(await status('series', { series: null }), '缺')
  assert.equal(await status('series', { series: JSON.parse(readFileSync(new URL('../../shared/paper-series/paper-series-v1.json', import.meta.url), 'utf8')) }), '缺', 'the real table')
  assert.equal(await status('series', { series: { series: [{ label: '康德', paperIds: [paperId] }] } }), '齐了')
  assert.equal(await status('series', { series: null, decisions: { series: { none: true, reason: '单独命题' }, uncertain: [entry] } }), '本卷不需要')
  assert.equal(await status('series', { hasSeries: false, series: { series: [] } }), '本卷不需要', '真题')
  assert.deepEqual([await status('takesApart', {}), await status('takesApart', { takesApart: { ok: true, pages: 9 } }), await status('takesApart', { takesApart: { ok: false, reason: '归属表没有登记字段 x' } }),
    await status('takesApart', { takesApart: { ok: false, online: true, reason: '归属表没有登记字段 x' } })],
    ['本卷不需要', '齐了', '缺', '等批量补'])
  assert.equal(await status('walk', { walks: [walk('rev-0')] }), '过期')
  assert.equal(await status('walk', { walks: [] }), '缺')
  assert.equal(await status('walk', { walks: [walk('rev-1', { blockers: 1 })] }), '缺')
  assert.equal(await status('walk', { walks: [walk('rev-1', { layoutFailures: 4 })] }), '缺', 'a layout failure of this very paper')
  assert.equal(await status('walk', { walks: [walk('rev-1', { parts: [] })] }), '缺', 'a part that did not run')
})

test('local facts come from the paper directory; another machine cannot vouch for them', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'eqb-done-'))
  try {
    const paths = { paperDir: path.join(dir, 'paper'), work: dir, fast: path.join(dir, 'fast'), blindSolveRequired: true, seriesFile: path.join(dir, 'none.json'), sources: () => ({}) }
    const away = readLocal(paths)
    assert.match(away.doubts.unread, /没有这份卷/u)
    assert.deepEqual([away.walks, away.series, away.hasSeries], [[], null, null])
    mkdirSync(path.join(dir, 'paper/signals'), { recursive: true })
    const hasSeries = config => { writeFileSync(path.join(dir, 'paper/config.json'), JSON.stringify(config)); return readLocal(paths).hasSeries }
    assert.deepEqual([hasSeries({ paperId: 'paper-gaokao-2026-new', provenance: { sourceType: '真题' } }), hasSeries({ paperId: 'paper-mock-new' })], [false, true])
    mkdirSync(path.join(dir, 'fast/walk/rev-1'), { recursive: true })
    writeFileSync(path.join(dir, 'fast/walk/rev-1/walk-findings.json'), JSON.stringify(walk('rev-1')))
    // A walk meant for rev-0 that found rev-1 open: rev-1's own walk still stands.
    mkdirSync(path.join(dir, 'fast/walk/rev-0'), { recursive: true })
    writeFileSync(path.join(dir, 'fast/walk/rev-0/walk-findings.json'), JSON.stringify(walk('rev-1', { parts: [] })))
    mkdirSync(path.join(dir, 'fast/walk/rev-1/block-pdf'))
    writeFileSync(path.join(dir, 'fast/walk/rev-1/block-pdf/pack-check.json'), JSON.stringify({ packSha256: 'pack-1', checkedAt: '2' }))
    mkdirSync(path.join(dir, 'fast/walk/rev-0/block-pdf'), { recursive: true })
    writeFileSync(path.join(dir, 'fast/walk/rev-0/block-pdf/pack-check.json'), '{')
    mkdirSync(path.join(dir, 'fast/pack-check'))
    writeFileSync(path.join(dir, 'fast/pack-check/pack-check.json'), JSON.stringify({ packSha256: 'pack-1', checkedAt: '1' }))
    writeFileSync(path.join(dir, 'proofread-input.json'), JSON.stringify({ correctionNotes: [{ itemId: 'p1-3', kind: 'uncertain', sourceText: 'recieve' }, { itemId: 'p1-4', kind: 'ocr_repair' }] }))
    writeFileSync(path.join(dir, 'paper/spelling-review-v1.json'), JSON.stringify({ targets: [{ jsonPointer: '/a', before: 'x', decision: 'uncertain', note: 'n' }, { jsonPointer: '/b', decision: 'unchanged' }] }))
    assert.deepEqual(readLocal(paths).renditionUploads, {})
    writeFileSync(path.join(dir, 'fast/state.json'), JSON.stringify({ data: { listeningRenditionUploads: { opus24: { ok: true } } } }))
    const here = readLocal(paths)
    assert.deepEqual(here.renditionUploads, { opus24: { ok: true } })
    assert.deepEqual(here.doubts.map(({ id }) => id), ['校对 p1-3', '文字复核 /a'])
    assert.deepEqual(here.packChecks.map(({ checkedAt }) => checkedAt), ['2', '1'])
    assert.deepEqual([here.blindSolve.state, here.walks.length, here.walks[0].parts.length > 0, here.figures], ['missing', 1, true, null])
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('a figure paper answers as multipart, and a missing account is said plainly', async () => {
  await assert.rejects(onlineSession({ password: '' }), /没有走查账号/u)
  const form = new FormData()
  form.set('meta', JSON.stringify({ version: 'v1' }))
  const get = await onlineSession({ origin: 'http://x', password: 'p', request: async url => url.endsWith('/login')
    ? new Response('{}', { headers: { 'set-cookie': 'eqb_session=1; Path=/' } }) : new Response(form) })
  assert.deepEqual(await get('/open'), { status: 200, body: { version: 'v1' } })
})

test('the import account signs in once, and only when it is asked for', async t => {
  const names = ['QUESTION_BANK_IMPORT_OPS_AGENT_USERNAME', 'QUESTION_BANK_IMPORT_OPS_AGENT_PASSWORD']
  const before = names.map(name => process.env[name])
  t.after(() => names.forEach((name, index) => before[index] === undefined ? delete process.env[name] : process.env[name] = before[index]))
  const signedIn = []
  const request = async (url, { body, headers }) => {
    if (!url.endsWith('/login')) return Response.json({ cookie: headers.cookie })
    signedIn.push(JSON.parse(body).username)
    return new Response('{}', { headers: { 'set-cookie': `eqb_session=${signedIn.at(-1)}; Path=/` } })
  }
  const open = () => onlineSession({ origin: 'http://x', username: 'walk', password: 'p', request })
  names.forEach(name => { process.env[name] = 'importer' })
  const get = await open()
  assert.deepEqual(signedIn, ['walk'])
  assert.deepEqual((await get.asImporter('/a')).body, { cookie: 'eqb_session=importer' })
  await get.asImporter('/b')
  assert.deepEqual((await get('/c')).body, { cookie: 'eqb_session=walk' })
  assert.deepEqual(signedIn, ['walk', 'importer'])
  delete process.env[names[1]]
  await assert.rejects((await open()).asImporter('/a'), /没有导题账号/u)
})

test('the batch summary names only papers that are not done, from stored sheets', async () => {
  const site = server()
  site.routes[`/api/similar-vectors/pending?paperId=${paperId}`].items.push({ groupId: group('reading-a'), reason: 'missing' })
  const sheet = await sheetOf(site)
  assert.equal(doneSheetHeadline(sheet), '没导完：检索缺')
  assert.deepEqual(doneSheetLines([{ paperId, paperName: '甲', sheet }, { paperId: 'paper-b', paperName: '乙', sheet: null }, { paperId: 'paper-c', paperName: '丙', sheet: { done: true } }]),
    ['完工单没齐：2 份卷', '- 甲（paper-fixture）：没导完：检索缺', '- 乙（paper-b）：还没有完工单'])
  assert.equal(doneSheetOf('paper-no-such-paper'), null)
})

test('a repair publication judges the sheet again and never fails on it', () => {
  const calls = []
  assert.equal(doneCheckAfterRepair(paperId, { exec: (_node, args) => calls.push(args.slice(1)) }), true)
  assert.deepEqual(calls, [['done-check', paperId]])
  const warnings = []
  assert.equal(doneCheckAfterRepair(paperId, { exec: () => { throw new Error('exit 1') }, warn: line => warnings.push(line) }), false)
  assert.match(warnings[0], /已软发布，完工单还没齐/u)
})

test('a segment that cannot be cut into sentences needs a written reason, and then asks for no marks', async () => {
  const site = server()
  delete site.routes[`${BASE}/analyses/listening-analysis-v1.json`].materials.t1.sentences
  site.routes[`/api/listening-connected-speech?paperId=${paperId}`].segments = {}
  assert.deepEqual(open(await sheetOf(site)), ['listening 缺'])
  const sheet = await sheetOf(site, { local: { decisions: { ...local().decisions, wholeSegments: [{ segmentId: 't1', reason: '录音和原文对不齐' }] } } })
  assert.deepEqual(open(sheet), [])
  assert.match(doneSheetTable(sheet), /t1 按整段播放，录音和原文对不齐/u)
})

test('a question whose segment plays nothing is missing until the reason is written', async () => {
  const site = server()
  const online = await site.online()
  online.groups.find(({ groupType }) => groupType === 'listening').questionNumbers.push(99)
  const sheet = noPlayback => buildDoneSheet({ paperId, online, local: local({ decisions: { ...local().decisions, noPlayback } }), ownerPromotes: null }, null)
  const cuts = noPlayback => partOf(sheet(noPlayback), 'listening', '分段')
  assert.deepEqual([cuts().status, cuts([{ segmentId: 't9', questionNumbers: [99], reason: '' }]).status], ['缺', '缺'])
  assert.match(cuts([{ segmentId: 't9', questionNumbers: [99], reason: '录音缺了这一段' }]).reason, /第 99 题放不出单段，录音缺了这一段/u)
})

test('a new version or a check that died takes the last answer back, but keeps what was there', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'eqb-done-'))
  try {
    expireDoneSheet(dir, 'no sheet yet: nothing to do')
    const file = path.join(dir, 'done-sheet.json')
    writeFileSync(file, JSON.stringify(await sheetOf(server())))
    expireDoneSheet(dir, '软发布了 rev-2，还没重查')
    const expired = JSON.parse(readFileSync(file, 'utf8'))
    assert.deepEqual([expired.done, doneSheetHeadline(expired)], [false, '没查完：软发布了 rev-2，还没重查'])
    const site = server({ version: 'v2', revisionId: 'rev-2' })
    site.routes[`/api/import-agent-reviews/papers/${paperId}/pdf-upgrade-pack`].pack = null
    const next = await sheetOf(site, { local: { walks: [walk('rev-2')] } }, expired)
    assert.deepEqual([open(next), next.unchecked], [['pdfs 过期'], undefined])
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('the online revision is read alone for the walk', async () => {
  const { routes } = server()
  assert.deepEqual(await readOnlineRevision(paperId, async target => ({ status: 200, body: routes[target] })), { revisionId: 'rev-1', latestRevisionId: 'rev-1' })
  assert.deepEqual(await readOnlineRevision(paperId, async () => ({ status: 503, body: null })), {})
})

test('signing in waits out a deploy', async () => {
  const waits = []
  const answers = [502, 503, 200]
  await onlineSession({ origin: 'http://x', password: 'p', wait: async ms => waits.push(ms), request: async () => new Response('{}', { status: answers.shift() }) })
  assert.deepEqual(waits, [30_000, 60_000])
})
