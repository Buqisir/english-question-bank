// Facts for one paper's done sheet (lib-done-sheet.mjs): what is online now, and what its work
// directory records. Read-only. One paper per run, about twenty small requests one after another;
// never loop this over the bank (project rule: no bulk iteration of production APIs).
import { cloudSecret } from '../lib/cloudEnv.mjs'
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { digestJson, sha256 } from '../../shared/paper-canonical/stable.mjs'
import { LISTENING_RECORDING_CHECK_FILE } from '../../server/paper-import/listeningRecordingCheckFile.mjs'
import { SPELLING_REVIEW_FILE } from '../../server/paper-import/spellingReview.mjs'
import { IMPORT_CARDS_FILE, IMPORT_CARDS_SCHEMA, cardsContent, onlineCards } from '../reading-cards/import-cards.mjs'
import { PACK_CHECK_FILE } from '../paper-walk/block-pdf.mjs'
import { ANALYSIS_FILES, DONE_DECISIONS_FILE, DONE_DECISIONS_SCHEMA, DONE_SHEET_FILE, PROFILED } from './lib-done-sheet.mjs'
import { readBlindSolve } from './lib-blind-solve.mjs'
import { readTakesApart } from './lib-takes-apart.mjs'
import { hasPaperSeries } from './lib-import-submit-gate.mjs'
import { blindSolveSources } from './lib-blind-solve-import.mjs'
import { loadEntryMetaAsync } from '../../server/paper-dictionary/otterInsightsEngine.mjs'
import { readScopeExclusions } from '../../server/paper-dictionary/otterPublications.mjs'
import { consumptionTexts, vocabGaps } from '../../server/paper-dictionary/vocabGaps.mjs'
import { liveVocabTables } from '../paper-dictionary/vocab-report/live-tables.mjs'
import { readListeningEdgeResult } from './lib-listening-edge-gate.mjs'
import { storedListeningAudio } from '../../server/listening-edges/rule.mjs'

const root = path.resolve(import.meta.dirname, '../..')
const SERIES_FILE = path.join(root, 'shared/paper-series/paper-series-v1.json')
const readJson = file => JSON.parse(readFileSync(file, 'utf8'))
const message = error => String(error?.message || error).split('\n')[0]

// The walk account (owner role) sees staff-only versions and every read below but the paper status.
export async function onlineSession({ origin = process.env.EQB_ORIGIN || 'https://eqbank.cc', username = process.env.EQB_WALK_USERNAME || 'agent-cloud',
  password = cloudSecret('EQBANK_AGENT_CLOUD_PASSWORD'), account = '走查账号', request = fetch, write = false, wait = ms => new Promise(resolve => setTimeout(resolve, ms)) } = {}) {
  if (!password) throw new Error('这台机器没有走查账号（EQBANK_AGENT_CLOUD_PASSWORD）')
  // A deploy restarts the server for a minute or two, often right after a soft publish.
  const signIn = () => request(`${origin}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json', origin },
    body: JSON.stringify({ username, password }), signal: AbortSignal.timeout(60_000) })
  let login = await signIn()
  for (let attempt = 1; attempt <= 4 && [502, 503, 504].includes(login.status); attempt += 1) {
    await wait(attempt * 30_000)
    login = await signIn()
  }
  if (!login.ok) throw new Error(`${account}登录失败：HTTP ${login.status}`)
  const cookie = login.headers.getSetCookie().map(value => value.split(';')[0]).join('; ')
  const get = async (target, headers = {}) => {
    const response = await request(`${origin}${target}`, { headers: { cookie, ...headers }, signal: AbortSignal.timeout(120_000) })
    if (headers.range) { await response.body?.cancel(); return { status: response.status } }
    // A paper with figures comes back as multipart: the JSON part plus the picture bytes.
    if (response.headers.get('content-type')?.startsWith('multipart/')) return { status: response.status, body: JSON.parse(await (await response.formData()).get('meta')) }
    return { status: response.status, body: await response.json().catch(() => null) }
  }
  get.file = async (target, file) => {
    const response = await request(`${origin}${target}`, { headers: { cookie }, signal: AbortSignal.timeout(120_000) })
    if (!response.ok) throw new Error(`${target}：HTTP ${response.status}`)
    writeFileSync(file, Buffer.from(await response.arrayBuffer()))
  }
  // Paper status answers only the import account, so that one signs in when it is first needed.
  let importer
  get.asImporter = async target => {
    const name = process.env.QUESTION_BANK_IMPORT_OPS_AGENT_USERNAME || 'droid-import', secret = cloudSecret('QUESTION_BANK_IMPORT_OPS_AGENT_PASSWORD')
    if (!secret) throw new Error('这台机器没有导题账号（QUESTION_BANK_IMPORT_OPS_AGENT_PASSWORD）')
    importer ??= await onlineSession({ origin, username: name, password: secret, account: '导题账号', request, wait })
    return importer(target)
  }
  // Only a command that means to write asks for it; the done sheet never does.
  if (write) get.put = async (target, body) => {
    const response = await request(`${origin}${target}`, { method: 'PUT', headers: { cookie, origin, 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(60_000) })
    return { status: response.status, body: await response.json().catch(() => null) }
  }
  return get
}

const groupTypeOf = file => Object.keys(ANALYSIS_FILES).find(type => ANALYSIS_FILES[type][0] === file)

const revisions = ({ detail }) => ({ revisionId: detail.published?.revisionId ?? null, latestRevisionId: detail.latest?.id ?? null })

/** Which revision is online, or {} when the page does not say. */
export async function readOnlineRevision(paperId, get) {
  const { status, body } = await get(`/api/paper-browse/open?paperId=${encodeURIComponent(paperId)}`)
  return status === 200 && body?.productReview?.status === 'ok' ? revisions(body.productReview) : {}
}

/** The passages and answers online, whole: what reading cards are written on once the paper is published. `listening`: the transcripts as well. */
export async function readOnlinePassages(paperId, get, { listening = false } = {}) {
  const body = async target => {
    const { status, body: found } = await get(`${target}?paperId=${encodeURIComponent(paperId)}`)
    if (status !== 200 || !found) throw new Error(`读线上这份卷失败：${target} HTTP ${status}`)
    return found
  }
  const consumption = await body('/api/paper-canonical/consumption')
  const { asset, assetBase, version } = await body('/api/paper-browse/open')
  if (!listening) return { consumption, answerKey: asset.answerKey, version }
  const heard = await get(`${assetBase}/analyses/${ANALYSIS_FILES.listening[0]}`)
  if (heard.status !== 404 && (heard.status !== 200 || !heard.body)) throw new Error(`读线上这份卷的听力解析失败：HTTP ${heard.status}`)
  return { consumption, answerKey: asset.answerKey, version, listeningAnalysis: heard.status === 404 ? null : heard.body }
}

/** The stored sheet stops counting; its parts stay, so the next one can still tell 过期 from 缺. */
export function expireDoneSheet(fast, reason) {
  const file = path.join(fast, DONE_SHEET_FILE)
  if (existsSync(file)) writeFileSync(file, `${JSON.stringify({ ...readJson(file), complete: false, done: false, unchecked: reason }, null, 2)}\n`)
}

// The page's media table carries the picture bytes; a figure block sits on the figure that shows it.
function figureBlocksOnline(consumption) {
  const blocks = new Map()
  const look = value => {
    if (!value || typeof value !== 'object') return
    if (value.figureBlock && value.mediaId) blocks.set(value.mediaId, digestJson(value.figureBlock))
    for (const child of Object.values(value)) look(child)
  }
  look(consumption.selections)
  return blocks
}

/**
 * Which passages the vocabulary report shows as 待核 (BUB-634), judged with the tables on main, which is what the page uses.
 * `local`: main could not be fetched and this checkout's tables were used; such an answer is shown but never recorded.
 */
export async function onlineVocab({ paperId, consumption, listeningAnalysis }, { rootDir = root } = {}) {
  const texts = consumptionTexts(consumption, undefined, { listeningAnalysis })
  const excluded = readScopeExclusions(root)
  if (excluded.has(paperId)) return { gaps: [], texts, excluded: true, local: false }
  const { tables, local } = liveVocabTables(rootDir)
  const { passages } = tables
  const gaps = vocabGaps({ paperId, texts, passages })
  if (!gaps.length) return { gaps, texts, local }
  const lexicon = (await loadEntryMetaAsync(root)).vocabWords()
  return { gaps: vocabGaps({ paperId, texts, passages, tables, lexicon }), texts, local }
}

export async function readOnline(paperId, get, { judgeCards = onlineCards, judgeVocab = onlineVocab } = {}) {
  // Every read ends as facts or as { unread: why }; one failed read never hides the others.
  const read = async (target, pick, { absent, as = get } = {}) => {
    try {
      const { status, body } = await as(target)
      if (status === 404 && absent) return absent(body)
      if (status !== 200 || !body) return { unread: `HTTP ${status}` }
      return pick(body)
    } catch (error) { return { unread: message(error) } }
  }
  const id = encodeURIComponent(paperId)
  const open = await read(`/api/paper-browse/open?paperId=${id}`, body => body, { absent: () => ({ unread: '线上没有这份卷' }) })
  if (open.unread) return open
  const { asset, consumption, assetBase, productReview, pdfInventory } = open
  if (!asset?.content?.groups) return { unread: '线上没有这份卷的题' }
  if (productReview?.status !== 'ok') return { unread: '服务器没给出线上这一版的修订号' }
  // 对过录音的记录写的是存着的切点，放出来的可能放长过（BUB-740）。
  const audio = storedListeningAudio(consumption.listeningAudio) ?? null
  const number = questionId => Number(/(\d+)$/u.exec(questionId)?.[1])
  const groups = Object.entries(asset.content.groups).map(([groupId, group]) => ({ groupId, groupType: group.groupType,
    questionIds: group.questionIds ?? [], questionNumbers: (group.questionIds ?? []).map(number) }))
  const blocks = figureBlocksOnline(consumption)
  const online = {
    version: open.version, ...revisions(productReview), assetBase,
    publicationDigest: open.publicationDigest, groups, audio,
    playedLater: (consumption.listeningAudio?.segments ?? []).filter(({ storedStartSeconds }) => storedStartSeconds !== undefined).map(({ segmentId }) => segmentId),
    media: (consumption.mediaArtifacts ?? []).map(({ mediaId, sha256, displayVariant }) => ({ mediaId, sha256, shownSha256: displayVariant?.sha256 ?? sha256,
      figureBlockDigest: blocks.get(mediaId) ?? null })),
    pdfs: pdfInventory?.status === 'ok' ? { editions: pdfInventory.inventory.editions, analysisAvailable: Boolean(pdfInventory.inventory.analysisAvailable) }
      : { unread: pdfInventory?.error?.message ?? 'PDF 清单读不出来' },
    analyses: {},
  }
  const files = new Map(groups.filter(({ groupType }) => ANALYSIS_FILES[groupType]).map(({ groupType }) => ANALYSIS_FILES[groupType]))
  let listeningAnalysis = null // 没有听力，或线上没有听力解析
  for (const [file, collection] of files) {
    online.analyses[file] = await read(`${assetBase}/analyses/${file}`, body => {
      if (groupTypeOf(file) === 'listening') listeningAnalysis = body
      if (groupTypeOf(file) === 'listening') online.transcripts = Object.fromEntries(Object.entries(body.materials ?? {}).map(([id, material]) => [id, {
        text: Boolean(material.transcript), textSha256: material.transcript ? sha256(material.transcript) : null, summary: Boolean(material.summaryZh?.trim()), sentences: material.sentences?.length ?? 0,
        timed: (material.sentences ?? []).filter(({ passes }) => passes?.some(({ start, end }) => end > start)).length }]))
      return Object.keys(body[collection] ?? {})
    }, { absent: () => null })
  }
  online.pack = await read(`/api/import-agent-reviews/papers/${id}/pdf-upgrade-pack`, ({ source, pack }) =>
    ({ publicationDigest: source.publicationDigest, status: pack?.status ?? null, pageCounts: pack?.pageCounts ?? null, sha256: pack?.manifestFile?.sha256 ?? null }))
  online.phrases = await read(`/api/search-phrases/${id}`, ({ groups: stored, missing }) => ({ groups: stored, missing }),
    { absent: () => ({ groups: {}, missing: groups.filter(({ groupType }) => PROFILED.has(groupType)).map(({ groupId }) => groupId), absent: true }) })
  // The page carries a figure's bytes apart, and a passage whose figure is missing has no text to place a card on.
  const whole = await read(`/api/paper-canonical/consumption?paperId=${id}`, body => body)
  const cardsNow = stored => (whole.unread ? { unread: whole.unread } : judgeCards({ stored, consumption: whole, answerKey: asset.answerKey }))
  online.readingCards = await read(`/api/reading-cards/${id}`, cardsNow, { absent: () => cardsNow(null) })
  // A listening analysis that could not be read is no paper without one: judged on half the text, its gap would be struck off the list.
  const heard = online.analyses[ANALYSIS_FILES.listening[0]]
  online.vocab = whole.unread || heard?.unread ? { unread: whole.unread || `听力解析没读到：${heard.unread}` } : await judgeVocab({ paperId, consumption: whole, listeningAnalysis }).catch(error => ({ unread: message(error) }))
  const firstUploaded = () => read(`/api/import-agent-reviews/papers/${id}`, ({ revisions: all }) => all?.map(({ createdAt }) => createdAt).filter(Boolean).sort()[0] ?? { unread: '服务器没给出首次上传时间' }, { as: get.asImporter })
  // Tells a paper from before the import wrote reading cards from one that was left without.
  if (online.readingCards.ids && !online.readingCards.ids.length) online.firstUploadedAt = await firstUploaded()
  const pending = kind => read(`/api/similar-vectors/pending?paperId=${id}${kind}`, ({ items }) => ({ items }))
  online.vectors = { passage: await pending(''), listening: audio ? await pending('&kind=listening') : { items: [] } }
  online.senses = await read(`/api/paper-dictionary/sense-queue/${id}?limit=1`, ({ paper, items, nextCursor }) =>
    ({ indexed: true, versionName: paper.versionName, pending: items.length > 0 || Boolean(nextCursor) }), { absent: () => ({ indexed: false }) })
  online.grammarQc = await read(`/api/grammar-single-blank/qc-queue?paperId=${id}`, ({ paper }) => paper ?? { unread: '服务器还没有按卷查质检的接口' })
  if (audio) {
    // The record that travels in the revision's bundle, so any machine can judge it. The walk account reads it by the owner's address.
    online.recordingCheck = online.revisionId
      ? await read(`/api/import-review-preview/revisions/${encodeURIComponent(online.revisionId)}/files?path=${LISTENING_RECORDING_CHECK_FILE}`, body => body, { absent: () => null })
      : { unread: '服务器没给出线上这一版的修订号' }
    // A paper from before the check has no record, or one of the materials a repair touched.
    if (!online.recordingCheck?.unread && (audio.segments ?? []).some(({ segmentId }) => !online.recordingCheck?.segments?.some(segment => segment.segmentId === segmentId))) {
      online.firstUploadedAt ??= await firstUploaded()
    }
    online.speech = await read(`/api/listening-connected-speech?paperId=${id}`, ({ segments, dropped }) => ({ segments: Object.keys(segments), dropped }))
    online.labels = await read(`/api/listening-rec-labels/${id}`, ({ questions, missing }) => ({ questions, missing }))
    online.renditions = {}
    for (const [rendition, file] of [['opus24', 'playback-opus24.webm'], ['aac32', 'playback-aac32.m4a']]) {
      try {
        const { status } = await get(`${assetBase}/listening/${file}`, { range: 'bytes=0-0' })
        online.renditions[rendition] = [200, 206].includes(status) ? true : status === 404 ? null : { unread: `HTTP ${status}` }
      } catch (error) { online.renditions[rendition] = { unread: message(error) } }
    }
  }
  return online
}

export function readDoneDecisions(fast) {
  const file = path.join(fast, DONE_DECISIONS_FILE)
  if (!existsSync(file)) return {}
  const decisions = readJson(file)
  if (decisions.schemaVersion !== DONE_DECISIONS_SCHEMA) throw new Error(`完工结论格式不认识：${file}`)
  return decisions
}

export function readLocal({ paperDir, work, fast, blindSolveRequired, seriesFile = SERIES_FILE, sources = blindSolveSources }) {
  const read = action => { try { return action() } catch (error) { return { unread: message(error) } } }
  const here = existsSync(paperDir)
  const away = { unread: '这台机器上没有这份卷的导题目录' }
  return {
    figures: here ? read(() => { const file = path.join(paperDir, 'signals/figure-decisions.json'); return existsSync(file) ? readJson(file) : null }) : away,
    blindSolve: here ? read(() => {
      const { state, waitingOwner, document } = readBlindSolve(paperDir, sources(paperDir))
      return { state, unreadable: document?.unreadable?.counts ?? null, required: Boolean(blindSolveRequired), waitingOwner: waitingOwner.map(({ number }) => number) }
    }) : away,
    doubts: here ? read(() => readDoubts(paperDir, work)) : away,
    decisions: readDoneDecisions(fast),
    // null when this machine has no config to tell: then the series is still asked for.
    hasSeries: read(() => { const file = path.join(paperDir, 'config.json'); return existsSync(file) ? hasPaperSeries(readJson(file)) : null }),
    series: existsSync(seriesFile) ? read(() => readJson(seriesFile)) : null,
    readingCards: read(() => {
      const file = path.join(fast, IMPORT_CARDS_FILE)
      if (!existsSync(file)) return null
      const cards = readJson(file)
      if (cards.schemaVersion !== IMPORT_CARDS_SCHEMA) throw new Error(`格式不认识：${cards.schemaVersion}`)
      return { digests: cards.groups, content: cardsContent(cards.paperId, cards.body), count: cards.body.cards.length, written: cards.counts.written, waitingOwner: cards.waitingOwner, none: cards.none }
    }),
    walks: read(() => readWalks(fast)),
    takesApart: read(() => readTakesApart(fast)),
    renditionUploads: read(() => { const file = path.join(fast, 'state.json'); return existsSync(file) ? readJson(file).data?.listeningRenditionUploads ?? {} : {} }),
    packChecks: readPackChecks(fast),
    // Segments whose cut keeps a sound the site has to skip when it plays them.
    playedFrom: read(() => [...new Map((readListeningEdgeResult(path.join(fast, 'listening-edges'))?.findings ?? []).filter(({ playedFrom }) => playedFrom)
      .map(({ segmentId, startSeconds, playedFrom }) => [segmentId, { segmentId, startSeconds, playedFrom }])).values()]),
  }
}

// Every place the import left as 存疑: the proofreaders' and the text review's.
function readDoubts(paperDir, work) {
  const notes = readJson(path.join(work, 'proofread-input.json')).correctionNotes.filter(({ kind }) => kind === 'uncertain')
  const targets = readJson(path.join(paperDir, SPELLING_REVIEW_FILE)).targets.filter(({ decision }) => decision === 'uncertain')
  return [...notes.map(({ itemId, sourceText, reason }) => ({ id: `校对 ${itemId}`, text: sourceText, reason })),
    ...targets.map(({ jsonPointer, before, note }) => ({ id: `文字复核 ${jsonPointer}`, text: before, reason: note }))]
}

// Checks of the new three PDFs, by the walk or by an earlier done-check, newest first. Each names the pack
// it read; one that cannot be read is no check, and done-check does it again.
function readPackChecks(fast) {
  const walks = path.join(fast, 'walk')
  return [path.join(fast, 'pack-check'), ...(existsSync(walks) ? readdirSync(walks).map(name => path.join(walks, name, 'block-pdf')) : [])]
    .map(dir => path.join(dir, PACK_CHECK_FILE)).filter(file => existsSync(file))
    .flatMap(file => { try { return [readJson(file)] } catch { return [] } })
    .sort((a, b) => String(b.checkedAt).localeCompare(String(a.checkedAt)))
}

// Newest first; the report itself names the revision the page opened.
function readWalks(fast) {
  const dir = path.join(fast, 'walk')
  if (!existsSync(dir)) return []
  // Each walk is stored under the revision it was meant for. One that found another version open says
  // nothing about that version and must not stand in for its own walk.
  return readdirSync(dir).map(name => ({ name, file: path.join(dir, name, 'walk-findings.json') })).filter(({ file }) => existsSync(file))
    .sort((a, b) => statSync(b.file).mtimeMs - statSync(a.file).mtimeMs).map(({ name, file }) => ({ name, report: readJson(file) }))
    .filter(({ name, report }) => report.revisionId === name).map(({ report }) => report)
}
