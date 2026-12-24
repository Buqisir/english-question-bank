// 断网时答的听力题，补发时卷子已经重新发布（BUB-654）：题干和选项没变的照记，记在现在这一版、按现在的答案判；
// 选项换了次序的按选项文字换字母；题改过的只跳过那一道。真的发布两版合成卷，走 POST /api/listening-attempts。
// 再用整台服务器的登记表走一遍学生听写：作答、听写、点「不认识」、放进复习（和老师听写单抢地址时，单装一组路由查不出来）。
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { importCanonicalCandidate } from '../shared/paper-canonical/compiler.mjs'
import { PUBLISHED_LISTENING_PLAYBACK_UI_FILE } from '../shared/paper-canonical/listeningPlayback.mjs'
import { digestJson, sha256 } from '../shared/paper-canonical/stable.mjs'
import { createCanonicalConsumerRuntime } from '../server/paper-canonical/consumerRuntime.mjs'
import { materializeNck1CanonicalRequest } from '../server/paper-canonical/nck1MaterializationCanonicalRequest.mjs'
import { admitCanonicalPaperImport, ensureCanonicalPublicationDatabaseShape, latestRefFileName, recordCanonicalPublicationCurrent } from '../server/paper-canonical/publication.mjs'
import { withPublicationReader } from '../server/paper-canonical/visibility.mjs'
import { ensureListeningAttemptsShape } from '../server/listening-rec/attempts.mjs'
import { serverRoutes } from '../server/api.mjs'
import { runRoutes } from '../server/router/index.mjs'
import { ensureVocabularyNotebookShape } from '../server/vocabulary-notebook/store.mjs'
import { createWordReviewRuntime } from '../server/word-review/runtime.mjs'
import { makeFixture } from './verify-nck1-source-materialization.mjs'

const audio = new TextEncoder().encode('fixture audio')
const PAPER = 'paper-mock-contract-2026-m1'
const root = mkdtempSync(path.join(tmpdir(), 'listening-republish-'))
const bankPath = path.join(root, 'bank.sqlite')
const assets = path.join(root, 'paper-assets')
mkdirSync(assets)

function source(edit) {
  const materialization = makeFixture({ listening: true })
  materialization.listening.questions.forEach((question, index) => {
    question.stem = `What does speaker ${index + 1} want?`
    question.options.forEach(option => { option.text = `Thing ${option.label} of ${index + 1}` })
  })
  edit(materialization.listening)
  const documents = materialization.documents.map((document, index) => {
    const bytes = new TextEncoder().encode('%PDF-1.7 republish'.padEnd(100, String(index)))
    Object.assign(document, { sha256: sha256(bytes), byteLength: bytes.byteLength })
    return { documentId: document.documentId, bytes }
  })
  return { kind: 'nck1-source-materialization', materializationBytes: new TextEncoder().encode(JSON.stringify(materialization)), documents, media: [],
    listeningAudio: { relativePath: 'listening/playback.mp3', sha256: sha256(audio), byteLength: audio.byteLength, durationSeconds: 300, mediaType: 'audio/mpeg' } }
}

// 第 1 题那段的三句。第二版里 s1 换成了别的话，原来那句改叫 s9，s2 整句没了。
const sentence = (id, en, start) => ({ id, en, zh: '译', speaker: 'W', passes: [{ start, end: start + 2 }] })
const SENTENCES = {
  1: [sentence('s1', 'Old words here now.', 1), sentence('s2', 'Gone sentence only.', 3)],
  2: [sentence('s1', 'Other talk entirely.', 1), sentence('s9', 'Old words here now.', 3)],
}

function publish(db, sourceAssetVersion, edit = () => {}) {
  const input = source(edit)
  const { candidate, issues } = importCanonicalCandidate(input)
  assert.deepEqual(issues, [])
  const { request } = materializeNck1CanonicalRequest(input, { schemaVersion: 'teacher-confirmation-v1',
    candidateDigest: candidate.candidateDigest, sourceDigest: candidate.source.sha256, confirmed: true })
  const admitted = admitCanonicalPaperImport({ request, sourceAssetVersion, listeningAudioBytes: audio })
  assert.ok(admitted.ok, JSON.stringify(admitted.diagnostics))
  const { manifest, sourceAsset, artifacts, sourceEvidence } = admitted.sealed
  const versionName = `v${sourceAssetVersion}`
  const version = path.join(assets, PAPER, 'versions', versionName)
  for (const [file, bytes] of Object.entries({ 'paper-asset.json': sourceAsset, ...artifacts, ...sourceEvidence,
    [`canonical/canonical-paper-publication-v${manifest.authority.manifestVersion}.json`]: JSON.stringify(manifest) })) {
    mkdirSync(path.dirname(path.join(version, file)), { recursive: true })
    writeFileSync(path.join(version, file), bytes)
  }
  ensureCanonicalPublicationDatabaseShape(db)
  const ref = { paperId: PAPER, versionName, sourceAssetVersion, publicationDigest: manifest.publicationDigest }
  recordCanonicalPublicationCurrent(db, ref)
  mkdirSync(path.join(assets, PAPER, 'latest'), { recursive: true })
  writeFileSync(path.join(assets, PAPER, 'latest', latestRefFileName), JSON.stringify(ref))
  const row = db.prepare('SELECT * FROM canonical_paper_publications WHERE source_asset_version = ?').get(sourceAssetVersion)
  // 一段一题的讲评，作答要靠它（或录音切段）知道是哪一段。
  const segments = [1, 2, 3, 4, 5].map(number => [`text:${number}`, { segmentId: `text:${number}`, questionIds: [`question:listening:${number}`], transcript: 'x',
    ...(number === 1 ? { sentences: SENTENCES[sourceAssetVersion] } : {}) }])
  // 录音切点跟着版本一起放，有切点的句子才放得进复习。
  const cuts = { playbackAudioSha256: sha256(audio), durationSeconds: 300, segments: [1, 2, 3, 4, 5].map(number => ({ segmentId: `text:${number}`,
    firstQuestionId: `question:listening:${number}`, questionNumbers: [number], startSeconds: number * 10, endSeconds: number * 10 + 10 })) }
  writeFileSync(path.join(version, PUBLISHED_LISTENING_PLAYBACK_UI_FILE), JSON.stringify({ ...cuts, digest: digestJson(cuts) }))
  const dir = path.join(version, 'analyses')
  mkdirSync(dir, { recursive: true })
  writeFileSync(path.join(dir, 'listening-analysis-v1.json'), JSON.stringify({ schemaVersion: 'listening-analysis-v1', paperId: PAPER, sourceAssetVersion,
    materials: Object.fromEntries(segments), questions: {} }))
  return row
}

const bank = new DatabaseSync(bankPath)
try {
  const first = publish(bank, 1)
  const second = publish(bank, 2, listening => {
    // 第 2 题只换选项次序（A 的话挪到 C），第 3 题改了题干，第 4 题改了答案，第 1 题没动。
    const [one, two, three] = listening.questions[1].options.map(option => option.text)
    listening.questions[1].options.forEach((option, index) => { option.text = [two, three, one][index] })
    listening.answers[1].value = 'C'
    listening.questions[2].stem = 'What does speaker 3 dislike?'
    listening.answers[3].value = 'B'
  })
  assert.notEqual(first.publication_digest, second.publication_digest)
  const users = new DatabaseSync(':memory:')
  ensureListeningAttemptsShape(users)
  ensureVocabularyNotebookShape(users)
  const openUserDatabase = () => ({ prepare: sql => users.prepare(sql), exec: sql => users.exec(sql), close() {} })
  const wordReview = createWordReviewRuntime({ openUserDatabase })
  const runtime = createCanonicalConsumerRuntime({ rootDir: assets, db: bank })
  const prepared = []
  async function post(pathname, body) {
    const session = { userId: 'u1', role: 'member', accountKind: 'human' }
    const response = { setHeader() {}, getHeader() {} }
    let sent
    await withPublicationReader({ session }, () => new DatabaseSync(bankPath, { readOnly: true }), response, () => runRoutes(serverRoutes, {
      request: { method: 'POST', headers: { origin: 'https://eqbank.cc', host: 'eqbank.cc', 'content-type': 'application/json' } }, response, url: new URL(pathname, 'https://eqbank.cc'),
      context: {
        authMode: 'enforced', session, paperTranslation: { config: { publicOrigin: 'https://eqbank.cc' } },
        paperAssetsDir: assets, loadCanonicalConsumption: input => runtime.load(input),
        openDatabase: () => new DatabaseSync(bankPath, { readOnly: true }),
        openUserDatabase, wordReview,
        prepareCanonicalTargets: async targets => { prepared.push(...targets) },
        resolveDataUserId: ({ session: { userId } }) => userId,
        readJsonBody: async () => body, sendJson: (_response, status, payload) => { sent = { status, payload } },
      },
    }))
    return sent
  }
  const item = (number, choice, row = first, extra = {}) => ({ paperId: PAPER, groupId: groups[number], questionId: `question:listening:${number}`,
    sourceAssetVersion: row.source_asset_version, publicationDigest: row.publication_digest, choice, clientId: randomUUID(), ...extra })
  const groups = {}
  await withPublicationReader({}, () => new DatabaseSync(bankPath, { readOnly: true }), { setHeader() {} }, () => {
    for (const selection of runtime.load({ paperId: PAPER, consumerId: 'screen' }).selections.filter(entry => entry.familyContractId === 'listening')) {
      for (const occurrence of selection.projectedOccurrences) for (const { questionId } of occurrence.questions) groups[Number(questionId.split(':').at(-1))] = occurrence.groupId
    }
  })
  const warnings = []
  console.warn = message => warnings.push(message)

  const addCard = (sentenceId, sentenceText) => post('/api/listening-today/dictation-cards', { paperId: PAPER, questionId: 'question:listening:1', sentenceId, sentenceText })
  assert.equal((await addCard('s1', 'Old words here now.')).status, 404, '作答还没到，认不出是哪道题')

  const session = { id: randomUUID(), entry: 'notebook', paperId: PAPER, segmentId: 'text:1' }
  const mixed = await post('/api/listening-attempts', { items: [item(1, 'A'), item(2, 'A'), item(3, 'A'), item(4, 'A')], occurredAt: '2026-12-20T00:00:00.000Z', session })
  assert.deepEqual([mixed.status, mixed.payload.recorded, mixed.payload.skipped], [200, 3, ['question:listening:3']], JSON.stringify(mixed))
  assert.equal(warnings.filter(message => message.startsWith('[listening-attempts]')).length, 1, '跳过的那道记了日志')
  assert.deepEqual(users.prepare('SELECT question_id, source_asset_version, choice_label, correct FROM listening_attempts ORDER BY question_id').all().map(row => Object.values(row)), [
    ['question:listening:1', 2, 'A', 1], ['question:listening:2', 2, 'C', 1], ['question:listening:4', 2, 'A', 0],
  ], '记在现在这一版，选项换次序的换了字母，按现在的答案判')
  assert.ok(prepared.some(target => target.version === first.version_name), '旧的那一版先在 worker 里备好')

  // 同一次练习里的听写跟着作答记在现在这一版，错因才挂得到错题上。
  await post('/api/listening-dictation-results', { clientId: randomUUID(), sessionId: session.id, paperId: PAPER, questionId: 'question:listening:4', sourceAssetVersion: 1,
    mode: 'sentence', asked: 4, correct: 3, missed: [{ word: 'thing', kind: 'content' }], unknown: [] })
  assert.equal(users.prepare('SELECT source_asset_version FROM listening_dictations').get().source_asset_version, 2)

  // 学生听写：先存一次，再点「不认识」，是同一条。
  const heard = { clientId: randomUUID(), sessionId: session.id, paperId: PAPER, questionId: 'question:listening:1', sourceAssetVersion: 1,
    mode: 'sentence', asked: 4, correct: 3, missed: [{ word: 'words', kind: 'content' }], unknown: [] }
  assert.equal((await post('/api/listening-dictation-results', heard)).status, 200)
  assert.equal((await post('/api/listening-dictation-results', { ...heard, unknown: ['words'] })).status, 200)
  assert.deepEqual(users.prepare("SELECT unknown_json FROM listening_dictations WHERE question_id = 'question:listening:1'").all().map(row => row.unknown_json), ['["words"]'])
  // 放进复习按原文认句子：编号换给了别的话，不放错；没了的不放；再放一次不多一张。
  assert.equal((await addCard('s1', 'Old words here now.')).payload.added, 1)
  assert.equal((await addCard('s1', 'Old words here now.')).payload.added, 0)
  assert.equal((await addCard('s2', 'Gone sentence only.')).status, 404)
  assert.deepEqual(users.prepare('SELECT sentence_text, card_kind FROM word_review_cards').all().map(row => Object.values(row)), [['Old words here now.', 'dictation']])

  const changed = await post('/api/listening-attempts', { items: [item(3, 'A')] })
  assert.deepEqual([changed.status, changed.payload.code], [409, 'LISTENING_NOTEBOOK_SOURCE_CHANGED'])
  const unknown = await post('/api/listening-attempts', { items: [item(1, 'A', { ...first, publication_digest: `sha256:${'0'.repeat(64)}` })] })
  assert.equal(unknown.status, 409, '没发布过的版本不认')
  const marked = await post('/api/listening-attempts', { items: [item(1, 'B', first, { marked: true }), item(3, 'B', first, { marked: true })] })
  assert.equal(marked.status, 409, '自己记错题时学生在等，照旧整批退回')
  assert.equal(users.prepare('SELECT COUNT(*) AS n FROM listening_attempts').get().n, 3)
  console.log('listening republish checks passed')
} finally {
  bank.close()
  rmSync(root, { recursive: true, force: true })
}
// 整台服务器的模块会留着定时器。
process.exit()
