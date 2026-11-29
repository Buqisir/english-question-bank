import '../scripts/lib/reviewTestLockRoot.mjs'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { AUTH_COOKIE_NAME, createSession, createUser, ensureAuthDatabaseShape, setUserAccountKind } from '../server/auth/auth.mjs'
import { createAgentToken, ensureAgentTokenShape } from '../server/agent-api/agentTokens.mjs'
import { ensureCanonicalPublicationDatabaseShape, recordCanonicalPublicationCurrent, snapshotCanonicalReviewCompilation } from '../server/paper-canonical/publication.mjs'
import { LISTENING_AUDIO_PATHS } from '../server/paper-import/listeningAudioEvidence.mjs'
import { importCanonicalCandidate, rederiveConfirmedCanonicalCandidate } from '../shared/paper-canonical/compiler.mjs'
import { digestJson } from '../shared/paper-canonical/stable.mjs'
import { addUnofficialListening } from '../scripts/verify-nck1-source-materialization.mjs'

const repository = path.resolve(import.meta.dirname, '..')
const api = '/api/listening-notebooks'
const fixtureA = 'paper-notebook-alpha'
const fixtureB = 'paper-notebook-bravo'
const unofficialPaper = 'paper-notebook-unofficial'
const questionId = number => `question:listening:${number}`

function put(root, relative, bytes) {
  const file = path.join(root, relative)
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, bytes)
}

function compileUnofficialListening(sourceInput) {
  const materialization = JSON.parse(Buffer.from(sourceInput.materializationBytes))
  const { listeningAudio, documents } = sourceInput
  const { documentId, bytes } = addUnofficialListening(materialization, paragraphs => {
    paragraphs[1] = `录音 SHA-256：${listeningAudio.sha256}`
    return paragraphs
  })
  const { candidate, issues } = importCanonicalCandidate({
    ...sourceInput,
    materializationBytes: Buffer.from(JSON.stringify(materialization)),
    documents: [...documents, { documentId, bytes }],
  })
  assert.deepEqual(issues, [])
  const confirmed = rederiveConfirmedCanonicalCandidate(candidate, {
    schemaVersion: 'teacher-confirmation-v1',
    candidateDigest: candidate.candidateDigest,
    sourceDigest: candidate.source.sha256,
    confirmed: true,
  })
  assert.equal(confirmed.compilation?.disposition, 'ready', JSON.stringify(confirmed.unresolvedIssues))
  const answers = confirmed.compilation.artifacts.sourceCapture.assertions.filter(entry => entry.questionId === questionId(6))
  assert.deepEqual(answers.map(({ authority, answer }) => ({ authority, answer })), [{ authority: 'unofficial', answer: 'A' }])
  return confirmed.compilation
}

export async function verifyListeningNotebookApi() {
  const oldMode = process.env.EQB_ANALYZED_PACKAGE_FIXTURE_ONLY
  process.env.EQB_ANALYZED_PACKAGE_FIXTURE_ONLY = '1'
  const { makeReviewRoot } = await import('../scripts/verify-universal-nck1-publish.mjs')
  if (oldMode === undefined) delete process.env.EQB_ANALYZED_PACKAGE_FIXTURE_ONLY
  else process.env.EQB_ANALYZED_PACKAGE_FIXTURE_ONLY = oldMode

  const directory = mkdtempSync(path.join(tmpdir(), 'eqb-listening-notebook-api-'))
  const assets = path.join(directory, 'assets')
  const bankPath = path.join(directory, 'bank.sqlite')
  const userPath = path.join(directory, 'users.sqlite')
  const bank = new DatabaseSync(bankPath)
  const users = new DatabaseSync(userPath)
  let child

  // Construct exact, validator-readable Canonical versions with the repository's
  // sealed publication builder. Only the fixture installs the files and rows.
  function publish(paperId, version, { visibility = 'public', listening = true, analysis = false, unofficial = false } = {}) {
    const versionName = `v${version}`
    const openingListeningText = version === 2 ? 'We will meet at the station before lunch.' : undefined
    const { projection, reviewRoot } = makeReviewRoot(path.join(directory, `${paperId}-${versionName}`), paperId,
      undefined, { listening, openingListeningText })
    const compilation = unofficial ? compileUnofficialListening(projection.sourceInput) : projection.compilation
    const document = compilation.artifacts.sourceCapture.documents.find(entry => entry.inputKey === 'nck1_source_materialization')
    const sealed = snapshotCanonicalReviewCompilation({
      compilation, sourceAssetVersion: version, sourceAsset: Buffer.from(document.encodedBytes, 'base64'),
      listeningAudioBytes: listening ? readFileSync(path.join(reviewRoot, LISTENING_AUDIO_PATHS.playback)) : null,
    })
    const { manifest } = sealed
    const ref = { paperId, versionName, sourceAssetVersion: version, publicationDigest: manifest.publicationDigest }
    const paperRoot = path.join(assets, paperId)
    const archive = path.join(paperRoot, 'versions', versionName)
    put(archive, 'canonical/source-asset.bin', sealed.sourceAsset)
    put(archive, `canonical/canonical-paper-publication-v${manifest.authority.manifestVersion}.json`, JSON.stringify(manifest))
    put(archive, 'paper-asset.json', JSON.stringify(projection.paperAsset))
    for (const [relative, bytes] of Object.entries({ ...sealed.artifacts, ...sealed.sourceEvidence })) put(archive, relative, bytes)
    if (listening) {
      const playback = {
        playbackAudioSha256: manifest.listeningAudio.sha256,
        durationSeconds: manifest.listeningAudio.durationSeconds,
        segments: [
          { segmentId: 'text:1', questionNumbers: [1], firstQuestionId: questionId(1), startSeconds: 0.2, endSeconds: 1.2 },
          { segmentId: 'text:6', questionNumbers: [6, 7, 8], firstQuestionId: questionId(6),
            startSeconds: version === 1 ? 1.5 : 2, endSeconds: version + 1.5 },
        ],
      }
      put(archive, 'listening/playback-ui-v1.json', JSON.stringify({ ...playback, digest: digestJson(playback) }))
    }
    if (analysis) {
      const sidecar = projection.analysisSidecars['listening-analysis-v1.json']
      sidecar.sourceAssetVersion = version
      sidecar.questions[questionId(6)].officialAnswer = 'C'
      sidecar.questions[questionId(6)].reasonZh = '第二版合成讲评'
      put(archive, 'analyses/listening-analysis-v1.json', JSON.stringify(sidecar))
    }
    if (visibility === 'public') put(paperRoot, 'latest/canonical-paper-publication-ref-v1.json', JSON.stringify(ref))
    bank.exec('BEGIN IMMEDIATE')
    // The access fixture includes a public successor of a staff archive.
    bank.prepare('UPDATE canonical_paper_publications SET is_current = 0 WHERE paper_id = ?').run(paperId)
    recordCanonicalPublicationCurrent(bank, ref, visibility)
    bank.exec('COMMIT')
    return ref
  }

  function identity(role) {
    const user = createUser(users, { username: role, passwordHash: 'unused', role: role === 'owner' ? 'owner' : 'member' })
    return { id: user.id, headers: { cookie: `${AUTH_COOKIE_NAME}=${createSession(users, user.id)}` } }
  }

  try {
    bank.exec(readFileSync(path.join(repository, 'data/sql/schema.sql'), 'utf8'))
    ensureCanonicalPublicationDatabaseShape(bank)
    ensureAuthDatabaseShape(users)
    ensureAgentTokenShape(users)
    const owner = identity('owner')
    const member = identity('member')
    const agent = identity('agent')
    setUserAccountKind(users, agent.id, 'import_agent')
    const bearer = { headers: { authorization: `Bearer ${createAgentToken(users, { name: 'notebook fixture' }).token}` } }
    const a1 = publish(fixtureA, 1, { visibility: 'staff' })
    const b1 = publish(fixtureB, 1)
    const unofficialV1 = publish(unofficialPaper, 1, { unofficial: true })
    assert.equal(existsSync(path.join(assets, fixtureA, 'latest')), false)

    const reservation = createServer()
    await new Promise(resolve => reservation.listen(0, '127.0.0.1', resolve))
    const { port } = reservation.address()
    await new Promise(resolve => reservation.close(resolve))
    const origin = `http://127.0.0.1:${port}`
    child = spawn(process.execPath, ['server/api.mjs'], { cwd: repository, env: {
      ...process.env, QUESTION_BANK_API_PORT: String(port), QUESTION_BANK_DB: bankPath,
      USER_DATA_DB: userPath, QUESTION_BANK_PAPER_ASSET_ROOT: assets, QUESTION_BANK_USER_SPACE_ROOT: path.join(directory, 'space'),
      QUESTION_BANK_IMPORT_OPS_ROOT: path.join(directory, 'ops'), QUESTION_BANK_IMPORT_OPS_DB: path.join(directory, 'ops.sqlite'),
      QUESTION_BANK_BLOB_ROOT: path.join(directory, 'blobs'), QUESTION_BANK_FILE_STORE: 'local',
    }, stdio: ['ignore', 'pipe', 'inherit'] })
    let startup = ''
    await Promise.race([new Promise(resolve => child.stdout.on('data', chunk => {
      startup = (startup + chunk).slice(-500)
      if (startup.includes('Question bank API listening')) resolve()
    })), once(child, 'exit').then(() => { throw new Error('Notebook API exited during startup') })])

    async function request(actor, route, status, { method = 'GET', body, requestOrigin = origin } = {}) {
      const response = await fetch(origin + route, {
        method,
        headers: { ...actor?.headers, ...(method !== 'GET' && { origin: requestOrigin }),
          ...(body !== undefined && { 'content-type': 'application/json' }) },
        body: body === undefined ? undefined : JSON.stringify(body),
      })
      const json = await response.json()
      assert.equal(response.status, status, `${method} ${route}: ${JSON.stringify(json).slice(0, 300)}`)
      if (actor === owner || actor === member) assert.equal(response.headers.get('cache-control'), 'private, no-store')
      return json
    }

    const select = ({ versionName: _version, ...ref }, number) => ({
      ...ref, questionId: questionId(number),
      groupId: `group:${ref.paperId}:listening.${number <= 5 ? 'short-dialogue' : 'long-form'}`,
    })
    const add = (actor, notebook, items, status = 200) => request(actor, `${notebook}/items`, status, { method: 'POST', body: { items } })
    const open = (actor, notebook) => request(actor, notebook, 200)
    const create = async (actor, name) => (await request(actor, api, 201, { method: 'POST', body: { name } })).notebook
    const a6 = select(a1, 6)
    const a7 = select(a1, 7)
    const b6 = select(b1, 6)

    await request(null, api, 401)
    await request(agent, api, 403)
    await request(bearer, api, 401)
    const ownerNotebook = await create(owner, '合成题本')
    const memberNotebook = await create(member, '合成题本')
    const ownerPath = `${api}/${ownerNotebook.id}`
    const memberPath = `${api}/${memberNotebook.id}`
    assert.deepEqual((await request(member, api, 200)).notebooks, [memberNotebook])
    assert.deepEqual((await request(owner, api, 200)).notebooks, [ownerNotebook])
    const rename = async (actor, notebook) => (await request(actor, notebook, 200, {
      method: 'PATCH', body: { name: '  练习本  ' },
    })).notebook
    assert.equal((await rename(owner, ownerPath)).name, '练习本')
    assert.equal((await rename(member, memberPath)).name, '练习本')
    const missing = await request(member, `${api}/does-not-exist`, 404)
    assert.deepEqual(await request(member, ownerPath, 404), missing)
    assert.deepEqual(await request(owner, memberPath, 404), missing)
    assert.deepEqual(await request(member, ownerPath, 404, { method: 'PATCH', body: { name: 'guessed' } }), missing)
    assert.deepEqual(await request(member, ownerPath, 404, { method: 'DELETE' }), missing)
    assert.equal((await request(owner, ownerPath, 403, {
      method: 'DELETE', requestOrigin: 'https://other.invalid',
    })).code, 'same_origin_required')

    assert.equal((await add(member, memberPath, [b6, a6], 404)).code, 'LISTENING_NOTEBOOK_SOURCE_UNAVAILABLE')
    assert.equal((await open(member, memberPath)).notebook.itemCount, 0)
    const { items: [memberItem] } = await add(member, memberPath, [b6])
    assert.equal(memberItem.question.officialAnswer, 'A')
    const { items: [unofficialItem] } = await add(member, memberPath, [select(unofficialV1, 6)])
    assert.equal(unofficialItem.question.officialAnswer, null)
    assert.equal(unofficialItem.question.answer, 'A', 'the sealed unofficial answer should be available for practice')
    assert.deepEqual((await open(member, memberPath)).items.find(item => item.id === unofficialItem.id).question,
      unofficialItem.question)
    for (const change of [
      { questionId: questionId(1), status: 400 },
      { groupId: select(a1, 1).groupId, status: 400 },
      { groupId: `group:${fixtureA}:reading.a`, status: 400 },
      { sourceAssetVersion: 2, status: 409 },
      { publicationDigest: `sha256:${'0'.repeat(64)}`, status: 409 },
    ]) {
      const { status, ...invalid } = change
      await add(owner, ownerPath, [b6, { ...a6, ...invalid }], status)
      assert.equal((await open(owner, ownerPath)).notebook.itemCount, 0)
    }
    const { items: [first, second], addedCount } = await add(owner, ownerPath, [
      { ...a6, question: { stem: 'client copy', officialAnswer: 'B' }, versionName: 'v999' }, b6, a6,
    ])
    assert.equal(addedCount, 2)
    assert.equal(first.paperTitle, '2026 Contract Mock')
    assert.equal(first.question.questionId, questionId(6))
    assert.equal(first.question.stem, 'Listening 6?')
    assert.equal(first.question.options.at(-1).text, 'Ask the librarian for information about the new community reading programme.')
    assert.equal(first.question.answer, 'A')
    assert.equal(first.question.officialAnswer, 'A')
    assert.equal(first.analysis, null)
    assert.equal(first.transcript, 'Long listening transcript 6.')
    assert.deepEqual(first.audio, { url: `/paper-assets/${fixtureA}/versions/v1/listening/playback.mp3`,
      segmentId: 'text:6', firstQuestionId: questionId(6), questionNumbers: [6, 7, 8], startSeconds: 1.5, endSeconds: 2.5 })
    const head = async (actor, status) => {
      const response = await fetch(origin + first.audio.url, { method: 'HEAD', headers: actor.headers })
      assert.equal(response.status, status)
      if (status === 200) assert.equal(response.headers.get('cache-control'), 'private, no-store')
    }
    await head(owner, 200)
    await head(member, 404)
    assert.deepEqual((await add(owner, ownerPath, [a6])).items, [first])
    assert.equal((await add(owner, ownerPath, [a6])).addedCount, 0)
    const { items: [withoutAudio, opening] } = await add(owner, ownerPath, [select(a1, 9), select(a1, 1)])
    assert.equal(withoutAudio.audio, null)
    assert.match(opening.transcript, /central library/)
    const itemPath = `${ownerPath}/items/${first.id}`
    for (const [actor, route, options] of [
      [member, itemPath, { method: 'DELETE' }],
      [member, `${itemPath}/restore`, { method: 'POST' }],
      [member, `${itemPath}/move`, { method: 'POST', body: { direction: 'up' } }],
      [member, `${memberPath}/items/${first.id}`, { method: 'DELETE' }],
      [owner, `${ownerPath}/items/${memberItem.id}/restore`, { method: 'POST' }],
    ]) assert.deepEqual(await request(actor, route, 404, options), missing)
    const move = (notebook, item, direction) => request(owner, `${notebook}/items/${item.id}/move`, 200,
      { method: 'POST', body: { direction } })
    assert.deepEqual((await move(ownerPath, first, 'down')).positions.slice(0, 2).map(item => item.id), [second.id, first.id])
    await request(owner, itemPath, 200, { method: 'DELETE' })
    assert.ok(!(await open(owner, ownerPath)).items.some(item => item.id === first.id))
    assert.equal((await request(owner, `${itemPath}/restore`, 200, { method: 'POST' })).item.position, 1)
    assert.deepEqual((await move(ownerPath, first, 'up')).positions.slice(0, 2).map(item => item.id), [first.id, second.id])

    const a2 = publish(fixtureA, 2, { visibility: 'staff', analysis: true })
    bank.prepare(`INSERT INTO paper_import_runs (id, paper_id, asset_version, status, publish_report_json)
      VALUES ('fixture-correction', ?, 2, 'published', ?)`).run(fixtureA, JSON.stringify({
      paperId: fixtureA, assetVersion: 2, versionName: 'v2', canonicalPublicationDigest: a2.publicationDigest,
      answerCorrections: { approvalId: 'synthetic-approval', revisionId: 'synthetic-revision', bundleDigest: 'synthetic-bundle',
        approvedBy: 'synthetic-owner', approvedAt: '2026-01-01T00:00:00Z',
        declaration: { paperId: fixtureA, corrections: [{ questionId: a6.questionId, officialAnswer: 'A', correctedAnswer: 'C' }] } },
    }))
    assert.equal((await add(owner, ownerPath, [a7], 409)).code, 'LISTENING_NOTEBOOK_SOURCE_CHANGED')
    const currentItems = (await open(owner, ownerPath)).items
    const existing = currentItems[0]
    assert.equal(currentItems.find(item => item.id === opening.id).transcript, 'We will meet at the station before lunch.')
    assert.equal(existing.id, first.id)
    assert.deepEqual(existing.publication, { versionName: 'v2', sourceAssetVersion: 2, publicationDigest: a2.publicationDigest })
    assert.equal(existing.question.answer, 'C')
    assert.equal(existing.question.officialAnswer, 'A')
    assert.equal(existing.analysis.reasonZh, '第二版合成讲评')
    assert.deepEqual(existing.material.questionIds, [6, 7, 8].map(questionId))
    assert.match(existing.audio.url, /\/versions\/v2\//)
    assert.equal(existing.audio.startSeconds, 2)
    const repeated = await add(owner, ownerPath, [select(a2, 6)])
    assert.equal(repeated.addedCount, 0)
    assert.equal(repeated.items[0].id, first.id)

    const a3 = publish(fixtureA, 3, { listening: false })
    const changed = (await open(owner, ownerPath)).items[0]
    assert.equal(changed.availability, 'changed')
    assert.equal(changed.notice, '原题已变更，音频不可用')
    assert.equal(changed.publication.publicationDigest, a1.publicationDigest)
    assert.equal(changed.currentPublication.publicationDigest, a3.publicationDigest)
    assert.deepEqual(changed.question, first.question)
    assert.equal(changed.paperTitle, first.paperTitle)
    for (const field of ['audio', 'material', 'analysis', 'transcript']) assert.equal(Object.hasOwn(changed, field), false)
    await request(owner, itemPath, 200, { method: 'DELETE' })
    assert.deepEqual((await request(owner, `${itemPath}/restore`, 200, { method: 'POST' })).item, changed)

    async function assertHidden() {
      const item = (await open(owner, ownerPath)).items[0]
      assert.deepEqual(item, { id: changed.id, position: changed.position, source: changed.source,
        addedAt: changed.addedAt, availability: 'unavailable' })
    }
    const setRole = users.prepare('UPDATE users SET role = ? WHERE id = ?')
    setRole.run('member', owner.id)
    await assertHidden() // A public successor cannot open the old staff snapshot.
    setRole.run('owner', owner.id)
    const setVisibility = bank.prepare('UPDATE canonical_paper_publications SET visibility = ? WHERE paper_id = ? AND version_name = ?')
    setVisibility.run('withdrawn', fixtureA, 'v3')
    await assertHidden()
    setVisibility.run('public', fixtureA, 'v3')
    const setDigest = bank.prepare('UPDATE canonical_paper_publications SET publication_digest = ? WHERE paper_id = ? AND version_name = ?')
    setDigest.run('conflicting-archive', fixtureA, 'v1')
    await assertHidden()
    setDigest.run(a1.publicationDigest, fixtureA, 'v1')
    setDigest.run('conflicting-current', fixtureA, 'v3')
    await assertHidden()
    setDigest.run(a3.publicationDigest, fixtureA, 'v3')

    publish(unofficialPaper, 2, { listening: false })
    const unofficialSnapshot = (await open(member, memberPath)).items.find(item => item.id === unofficialItem.id)
    assert.equal(unofficialSnapshot.availability, 'changed')
    assert.equal(unofficialSnapshot.question.officialAnswer, null)
    assert.equal(unofficialSnapshot.question.answer, 'A')
    assert.equal(Object.hasOwn(unofficialSnapshot, 'audio'), false)

    await request(owner, itemPath, 200, { method: 'DELETE' })
    await request(owner, ownerPath, 200, { method: 'DELETE' })
    await request(member, memberPath, 200, { method: 'DELETE' })
    assert.deepEqual(await request(owner, ownerPath, 404), missing)
    assert.equal(users.prepare('SELECT COUNT(*) AS count FROM listening_notebook_items').get().count, 0)
    assert.equal(bank.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'listening_notebooks'").get(), undefined)
    console.log('PASS listening notebook API: session and origin, ownership, batch and ordering, official and unofficial answers, segments, version changes and snapshot visibility')
  } finally {
    if (child && child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit')
      child.kill()
      await exited
    }
    users.close()
    bank.close()
    rmSync(directory, { recursive: true, force: true })
  }
}

if (process.argv[1] === import.meta.filename) await verifyListeningNotebookApi()
