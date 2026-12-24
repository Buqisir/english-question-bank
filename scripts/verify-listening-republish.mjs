// 断网时答的听力题，补发时卷子已经重新发布（BUB-654）：题干和选项没变的照记，记在现在这一版、按现在的答案判；
// 选项换了次序的按选项文字换字母；题改过的只跳过那一道。真的发布两版合成卷，走 POST /api/listening-attempts。
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { importCanonicalCandidate } from '../shared/paper-canonical/compiler.mjs'
import { sha256 } from '../shared/paper-canonical/stable.mjs'
import { createCanonicalConsumerRuntime } from '../server/paper-canonical/consumerRuntime.mjs'
import { materializeNck1CanonicalRequest } from '../server/paper-canonical/nck1MaterializationCanonicalRequest.mjs'
import { admitCanonicalPaperImport, ensureCanonicalPublicationDatabaseShape, latestRefFileName, recordCanonicalPublicationCurrent } from '../server/paper-canonical/publication.mjs'
import { withPublicationReader } from '../server/paper-canonical/visibility.mjs'
import { ensureListeningAttemptsShape } from '../server/listening-rec/attempts.mjs'
import { createListeningRecRoutes } from '../server/listening-rec/routes.mjs'
import { runRoutes } from '../server/router/index.mjs'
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
  const segments = [1, 2, 3, 4, 5].map(number => [`text:${number}`, { segmentId: `text:${number}`, questionIds: [`question:listening:${number}`], transcript: 'x' }])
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
  const runtime = createCanonicalConsumerRuntime({ rootDir: assets, db: bank })
  const prepared = []
  async function post(pathname, body) {
    const session = { userId: 'u1', role: 'member', accountKind: 'human' }
    const response = { setHeader() {}, getHeader() {} }
    let sent
    await withPublicationReader({ session }, () => new DatabaseSync(bankPath, { readOnly: true }), response, () => runRoutes(createListeningRecRoutes(), {
      request: { method: 'POST', headers: { origin: 'https://eqbank.cc', host: 'eqbank.cc', 'content-type': 'application/json' } }, response, url: new URL(pathname, 'https://eqbank.cc'),
      context: {
        authMode: 'enforced', session, paperTranslation: { config: { publicOrigin: 'https://eqbank.cc' } },
        paperAssetsDir: assets, loadCanonicalConsumption: input => runtime.load(input),
        openDatabase: () => new DatabaseSync(bankPath, { readOnly: true }),
        openUserDatabase: () => ({ prepare: sql => users.prepare(sql), exec: sql => users.exec(sql), close() {} }),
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
