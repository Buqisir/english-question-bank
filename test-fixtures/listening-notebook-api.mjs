import '../scripts/lib/reviewTestLockRoot.mjs'
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { on, once } from 'node:events'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs'
import { createServer, get as httpGet } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { DatabaseSync } from 'node:sqlite'
import { AUTH_COOKIE_NAME, createSession, createUser, ensureAuthDatabaseShape, setUserAccountKind } from '../server/auth/auth.mjs'
import { createAgentToken, ensureAgentTokenShape } from '../server/agent-api/agentTokens.mjs'
import { createSharedClipCache } from '../server/listening-notebook/shareAudio.mjs'
import { ensureListeningNotebookDatabaseShape } from '../server/listening-notebook/store.mjs'
import { listeningQuestionIndex } from '../server/listening-rec/labelStore.mjs'
import { ensureCanonicalPublicationDatabaseShape, recordCanonicalPublicationCurrent, snapshotCanonicalReviewCompilation } from '../server/paper-canonical/publication.mjs'
import { LISTENING_AUDIO_PATHS } from '../server/paper-import/listeningAudioEvidence.mjs'
import { importCanonicalCandidate, rederiveConfirmedCanonicalCandidate } from '../shared/paper-canonical/compiler.mjs'
import { digestJson, sha256 } from '../shared/paper-canonical/stable.mjs'
import { addUnofficialListening } from '../scripts/verify-nck1-source-materialization.mjs'

const repository = path.resolve(import.meta.dirname, '..')
const api = '/api/listening-notebooks'
const sharingApi = '/api/public/listening-notebooks'
const fixtureA = 'paper-notebook-alpha'
const fixtureB = 'paper-notebook-bravo'
const unofficialPaper = 'paper-notebook-unofficial'
const threeToneDuration = 96
const questionId = number => `question:listening:${number}`

function put(root, relative, bytes) {
  const file = path.join(root, relative)
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, bytes)
}

function compileFixtureListening(sourceInput, unofficial) {
  const materialization = JSON.parse(Buffer.from(sourceInput.materializationBytes))
  const { listeningAudio, documents } = sourceInput
  const supplemental = unofficial ? addUnofficialListening(materialization, paragraphs => {
    paragraphs[1] = `录音 SHA-256：${listeningAudio.sha256}`
    return paragraphs
  }) : null
  const { candidate, issues } = importCanonicalCandidate({
    ...sourceInput,
    materializationBytes: Buffer.from(JSON.stringify(materialization)),
    documents: supplemental ? [...documents, { documentId: supplemental.documentId, bytes: supplemental.bytes }] : documents,
  })
  assert.deepEqual(issues, [])
  const confirmed = rederiveConfirmedCanonicalCandidate(candidate, {
    schemaVersion: 'teacher-confirmation-v1',
    candidateDigest: candidate.candidateDigest,
    sourceDigest: candidate.source.sha256,
    confirmed: true,
  })
  assert.equal(confirmed.compilation?.disposition, 'ready', JSON.stringify(confirmed.unresolvedIssues))
  if (unofficial) {
    const answers = confirmed.compilation.artifacts.sourceCapture.assertions.filter(entry => entry.questionId === questionId(6))
    assert.deepEqual(answers.map(({ authority, answer }) => ({ authority, answer })), [{ authority: 'unofficial', answer: 'A' }])
  }
  return confirmed.compilation
}

async function createEncodingGate(directory, ffmpeg) {
  let queued
  let held
  let calls = 0
  function reset(mode) {
    const response = held
    held = undefined
    queued = undefined
    response?.end(mode)
  }
  const server = createServer((_request, response) => {
    calls++
    if (!queued) return response.end('run')
    held = response
    const notify = queued
    queued = null
    notify()
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const command = path.join(directory, 'bin/ffmpeg')
  put(directory, 'bin/ffmpeg', `#!${process.execPath}
const { spawn } = require('node:child_process')
const { writeFileSync } = require('node:fs')
;(async () => {
  const response = await fetch('http://127.0.0.1:${server.address().port}/', { method: 'POST' })
  const mode = await response.text()
  if (mode === 'empty') {
    writeFileSync(process.argv.at(-1), Buffer.alloc(0))
    process.stdin.resume()
    return
  }
  if (mode === 'missing') { process.exitCode = 127; return }
  const child = spawn(${JSON.stringify(ffmpeg)}, process.argv.slice(2), { stdio: 'inherit' })
  child.on('exit', code => { process.exitCode = code ?? 1 })
})().catch(() => { process.exitCode = 1 })
`)
  chmodSync(command, 0o700)
  return {
    bin: path.dirname(command),
    get calls() { return calls },
    pause() {
      assert.equal(queued, undefined)
      assert.equal(held, undefined)
      return new Promise(resolve => { queued = resolve })
    },
    release(mode = 'run') {
      assert(held)
      reset(mode)
    },
    cancel() { reset('missing') },
    async close() {
      reset('missing')
      await new Promise(resolve => server.close(resolve))
    },
  }
}

async function waitForEncoding(arrived, operation, phase) {
  const timeout = new Error(`${phase}: no ffmpeg invocation reached the gate in 10 seconds`)
  const premature = operation.then(result => {
    const outcome = result instanceof Response ? `HTTP ${result.status} returned` : 'operation completed'
    throw new Error(`${phase}: ${outcome} before ffmpeg reached the gate`)
  }, cause => {
    throw new Error(`${phase}: operation failed before ffmpeg reached the gate`, { cause })
  })
  let timer
  try {
    await Promise.race([arrived, premature, new Promise((_, reject) => {
      timer = setTimeout(() => reject(timeout), 10_000)
    })])
  } finally { clearTimeout(timer) }
}

function assertClipTone(ffmpeg, mp3, duration) {
  const pcm = execFileSync(ffmpeg, ['-v', 'error', '-i', 'pipe:0', '-f', 's16le', '-ac', '1', '-ar', '44100', 'pipe:1'],
    { input: mp3 })
  const seconds = pcm.length / 2 / 44100
  assert.ok(Math.abs(seconds - duration) < 0.045, `decoded duration ${seconds}, expected ${duration}`)
  function power(frequency, center) {
    let real = 0
    let imaginary = 0
    for (let sample = Math.floor((center - 0.025) * 44100); sample < (center + 0.025) * 44100; sample++) {
      const value = pcm.readInt16LE(sample * 2)
      const angle = sample * 2 * Math.PI * frequency / 44100
      real += value * Math.cos(angle)
      imaginary += value * Math.sin(angle)
    }
    return Math.hypot(real, imaginary)
  }
  for (const center of [0.04, duration / 2, duration - 0.04]) {
    const segment = power(760, center)
    assert.ok(segment > 100_000 && segment > 20 * Math.max(power(330, center), power(1320, center)),
      `expected only the selected 760 Hz tone near ${center}s`)
  }
}

function observePlaybackReads(fs, syncBuiltinESMExports) {
  const { readFileSync, openSync, readSync, closeSync, writeSync } = fs
  const handles = new Map()
  const matches = file => typeof file === 'string' && file.includes('/versions/') && file.endsWith('/listening/playback.mp3')
  const report = read => writeSync(3, `${JSON.stringify({ ...read, rssAfter: process.memoryUsage.rss() })}\n`)
  let bulkRead = false
  fs.readFileSync = function (file, ...args) {
    if (!matches(file)) return readFileSync(file, ...args)
    const rssBefore = process.memoryUsage.rss()
    bulkRead = true
    try {
      const buffer = readFileSync(file, ...args)
      report({ kind: 'canonical', bytes: buffer.length, rssBefore })
      return buffer
    } finally { bulkRead = false }
  }
  fs.openSync = function (file, ...args) {
    const fd = openSync(file, ...args)
    if (!bulkRead && matches(file)) {
      const kind = /(?:^|\n)\s*at readBoundPlayback \(/.test(new Error().stack) ? 'encoding' : 'canonical'
      handles.set(fd, { kind, bytes: 0, rssBefore: process.memoryUsage.rss() })
    }
    return fd
  }
  fs.readSync = function (fd, ...args) {
    const size = readSync(fd, ...args)
    const read = handles.get(fd)
    if (read) read.bytes += size
    return size
  }
  fs.closeSync = function (fd) {
    closeSync(fd)
    if (handles.has(fd)) report(handles.get(fd))
    handles.delete(fd)
  }
  syncBuiltinESMExports()
}

function holdAudioWrites(ServerResponse, createInterface, writeSync) {
  const writes = new Map()
  createInterface({ input: process.stdin }).on('line', id => writes.get(id)?.uncork())
  const end = ServerResponse.prototype.end
  ServerResponse.prototype.end = function (...args) {
    const id = this.req.headers['x-fixture-audio-write']
    if (!id || !this.socket) return end.apply(this, args)
    const socket = this.socket
    const report = (event, details) => writeSync(3, `${JSON.stringify({ kind: 'write', id, event, ...details })}\n`)
    let finished = false
    this.once('finish', () => {
      finished = true
      report('finish')
    })
    this.once('close', () => {
      writes.delete(id)
      report('close', { finished })
    })
    // Keep the real socket writes corked across end(), until the fixture releases them.
    writes.set(id, socket)
    const uncork = socket.uncork
    socket.uncork = () => {}
    try { return end.apply(this, args) }
    finally {
      socket.uncork = uncork
      report('queued', { ended: this.writableEnded, finished: this.writableFinished, status: this.statusCode,
        bytes: socket.writableLength, rss: process.memoryUsage.rss() })
    }
  }
}

async function verifyClipCache(root, gate, source) {
  const baseDir = path.join(root, source.paperId, 'versions', source.versionName)
  const input = readFileSync(path.join(baseDir, 'listening/playback.mp3'))
  const clip = { root, baseDir, byteLength: input.length, sourceSha256: sha256(input),
    startSeconds: 2, endSeconds: 3.5, clipIdentity: 'first' }
  const other = { ...clip, endSeconds: 3.25, clipIdentity: 'second' }
  const unavailable = { code: 'LISTENING_NOTEBOOK_AUDIO_UNAVAILABLE', status: 503 }
  const originalPath = process.env.PATH
  process.env.PATH = `${gate.bin}${path.delimiter}${originalPath}`
  try {
    const cache = createSharedClipCache({ maxEntries: 1, maxConcurrent: 1 })
    const calls = gate.calls
    const arrived = gate.pause()
    const sameKey = Promise.all([cache.get(clip), cache.get(clip)])
    await waitForEncoding(arrived, sameKey, 'shared clip cache same-key dedupe')
    try {
      await assert.rejects(cache.get(other), unavailable)
      assert.equal(gate.calls, calls + 1)
    } finally { gate.release() }
    const [buffer, duplicate] = await sameKey
    assert.equal(duplicate, buffer)
    assert.equal(await cache.get(clip), buffer)
    await assert.rejects(cache.get({ ...clip, byteLength: input.length - 1, clipIdentity: 'wrong-length' }), unavailable)
    const heldBytes = Buffer.from(buffer)
    await cache.get(other)
    assert.deepEqual(buffer, heldBytes, 'eviction keeps the already bound response bytes')
    const regenerated = await cache.get(clip)
    assert.notEqual(regenerated, buffer)
    assert.deepEqual(regenerated, heldBytes)
    assert.equal(gate.calls, calls + 3)
    await assert.rejects(cache.get({ ...clip, startSeconds: threeToneDuration + 1,
      endSeconds: threeToneDuration + 2, clipIdentity: 'empty' }), unavailable)

    const timeout = createSharedClipCache({ maxConcurrent: 1, timeoutMs: 1500 })
    const stalled = gate.pause()
    const stalledRequest = timeout.get(clip)
    await waitForEncoding(stalled, stalledRequest, 'shared clip cache timeout')
    try { await assert.rejects(stalledRequest, unavailable) }
    finally { gate.release('missing') }
    assert.deepEqual(await timeout.get(clip), buffer)

    process.env.PATH = path.join(gate.bin, 'missing')
    await assert.rejects(createSharedClipCache().get(clip), unavailable)
  } finally {
    process.env.PATH = originalPath
  }
  console.log('PASS shared clip cache: source length, same-key dedupe, concurrency bound, eviction, empty trim, timeout and missing ffmpeg')
}

export async function verifyListeningNotebookApi() {
  const oldMode = process.env.EQB_ANALYZED_PACKAGE_FIXTURE_ONLY
  process.env.EQB_ANALYZED_PACKAGE_FIXTURE_ONLY = '1'
  const { makeReviewRoot } = await import('../scripts/verify-universal-nck1-publish.mjs')
  if (oldMode === undefined) delete process.env.EQB_ANALYZED_PACKAGE_FIXTURE_ONLY
  else process.env.EQB_ANALYZED_PACKAGE_FIXTURE_ONLY = oldMode

  const ffmpeg = execFileSync('which', ['ffmpeg'], { encoding: 'utf8' }).trim()
  const directory = mkdtempSync(path.join(tmpdir(), 'eqb-listening-notebook-api-'))
  const assets = path.join(directory, 'assets')
  const bankPath = path.join(directory, 'bank.sqlite')
  const userPath = path.join(directory, 'users.sqlite')
  const bank = new DatabaseSync(bankPath)
  const users = new DatabaseSync(userPath)
  let child
  let gate

  // Construct exact, validator-readable Canonical versions with the repository's
  // sealed publication builder. Only the fixture installs the files and rows.
  function makeCurrent(ref, visibility) {
    if (visibility === 'public') put(path.join(assets, ref.paperId), 'latest/canonical-paper-publication-ref-v1.json', JSON.stringify(ref))
    bank.exec('BEGIN IMMEDIATE')
    bank.prepare('UPDATE canonical_paper_publications SET is_current = 0 WHERE paper_id = ?').run(ref.paperId)
    recordCanonicalPublicationCurrent(bank, ref, visibility)
    bank.exec('COMMIT')
  }

  function publish(paperId, version, { visibility = 'public', listening = true, analysis = false, unofficial = false, current = true } = {}) {
    const versionName = `v${version}`
    const openingListeningText = version === 2 ? 'We will meet at the station before lunch.' : undefined
    const { projection, reviewRoot } = makeReviewRoot(path.join(directory, `${paperId}-${versionName}`), paperId,
      undefined, { listening, openingListeningText })
    const threeTones = paperId === fixtureB && listening
    const startSeconds = version === 1 ? 1.5 : 2
    const endSeconds = version + 1.5
    let playbackFile = path.join(reviewRoot, LISTENING_AUDIO_PATHS.playback)
    if (threeTones) {
      playbackFile = path.join(reviewRoot, '..', 'three-tone.mp3')
      execFileSync(ffmpeg, [
        '-v', 'error',
        ...[[330, startSeconds], [760, endSeconds - startSeconds], [1320, threeToneDuration - endSeconds]]
          .flatMap(([frequency, duration]) => ['-f', 'lavfi', '-i', `sine=frequency=${frequency}:duration=${duration}`]),
        '-filter_complex', '[0:a][1:a][2:a]concat=n=3:v=0:a=1', '-c:a', 'libmp3lame', '-b:a', '320k', playbackFile,
      ])
    }
    const listeningAudioBytes = listening ? readFileSync(playbackFile) : null
    const sourceInput = threeTones ? {
      ...projection.sourceInput,
      listeningAudio: { ...projection.sourceInput.listeningAudio,
        sha256: sha256(listeningAudioBytes), byteLength: listeningAudioBytes.length, durationSeconds: threeToneDuration },
    } : projection.sourceInput
    const compilation = unofficial || threeTones ? compileFixtureListening(sourceInput, unofficial) : projection.compilation
    const document = compilation.artifacts.sourceCapture.documents.find(entry => entry.inputKey === 'nck1_source_materialization')
    const sealed = snapshotCanonicalReviewCompilation({
      compilation, sourceAssetVersion: version, sourceAsset: Buffer.from(document.encodedBytes, 'base64'),
      listeningAudioBytes,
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
            startSeconds, endSeconds },
        ],
      }
      put(archive, 'listening/playback-ui-v1.json', JSON.stringify({ ...playback, digest: digestJson(playback) }))
    }
    if (analysis) {
      const sidecar = projection.analysisSidecars['listening-analysis-v1.json']
      sidecar.sourceAssetVersion = version
      sidecar.questions[questionId(6)].officialAnswer = paperId === fixtureA ? 'C' : 'A'
      sidecar.questions[questionId(6)].reasonZh = '第二版合成讲评'
      put(archive, 'analyses/listening-analysis-v1.json', JSON.stringify(sidecar))
    }
    if (current) makeCurrent(ref, visibility)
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
    const b1 = publish(fixtureB, 1, { analysis: true })
    // Synchronous ffmpeg preparation can outlast the loopback HTTP keep-alive.
    // Stage v2 before opening any connections and activate it during encoding.
    const b2 = publish(fixtureB, 2, { current: false })
    const unofficialV1 = publish(unofficialPaper, 1, { unofficial: true })
    assert.equal(existsSync(path.join(assets, fixtureA, 'latest')), false)

    const reservation = createServer()
    await new Promise(resolve => reservation.listen(0, '127.0.0.1', resolve))
    const { port } = reservation.address()
    await new Promise(resolve => reservation.close(resolve))
    const origin = `http://127.0.0.1:${port}`
    ensureListeningNotebookDatabaseShape(users)
    users.prepare('INSERT INTO listening_notebooks (id, user_id, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
      .run('legacy-notebook', owner.id, '旧题本', '2026-01-01', '2026-01-01')
    users.prepare(`INSERT INTO listening_notebook_items
      (id, notebook_id, paper_id, group_id, question_id, version_name, source_asset_version, publication_digest, snapshot_json, position, added_at)
      VALUES ('legacy-item', 'legacy-notebook', ?, ?, ?, 'v1', 1, ?, '{}', 0, '2026-01-01')`)
      .run(fixtureB, `group:${fixtureB}:listening.long-form`, questionId(6), b1.publicationDigest)
    users.exec('DROP INDEX idx_listening_notebooks_share; ALTER TABLE listening_notebooks DROP COLUMN share_id')
    gate = await createEncodingGate(directory, ffmpeg)
    const probeSource = `import fs from 'node:fs'; import { syncBuiltinESMExports } from 'node:module';
      import { ServerResponse } from 'node:http'; import { createInterface } from 'node:readline';
      (${observePlaybackReads})(fs, syncBuiltinESMExports);
      (${holdAudioWrites})(ServerResponse, createInterface, fs.writeSync)`
    child = spawn(process.execPath, [`--import=data:text/javascript,${encodeURIComponent(probeSource)}`, 'server/api.mjs'], { cwd: repository, env: {
      ...process.env, PATH: `${gate.bin}${path.delimiter}${process.env.PATH}`,
      QUESTION_BANK_API_PORT: String(port), QUESTION_BANK_DB: bankPath,
      // 这里数分享剪辑跑了几次 ffmpeg；后台算句子起止（BUB-669）也用 ffmpeg，关掉免得混进去。
      QUESTION_BANK_LISTENING_EDGES: 'off',
      USER_DATA_DB: userPath, QUESTION_BANK_PAPER_ASSET_ROOT: assets, QUESTION_BANK_USER_SPACE_ROOT: path.join(directory, 'space'),
      QUESTION_BANK_IMPORT_OPS_ROOT: path.join(directory, 'ops'), QUESTION_BANK_IMPORT_OPS_DB: path.join(directory, 'ops.sqlite'),
      QUESTION_BANK_BLOB_ROOT: path.join(directory, 'blobs'), QUESTION_BANK_FILE_STORE: 'local',
    }, stdio: ['pipe', 'pipe', 'inherit', 'pipe'] })
    const reads = []
    const probe = createInterface({ input: child.stdio[3] })
    probe.on('line', line => reads.push(JSON.parse(line)))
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
      if (actor === owner || actor === member || route.startsWith(`${sharingApi}/`)) {
        assert.equal(response.headers.get('cache-control'), 'private, no-store')
      }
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

    // 听力作答底座 A（2026-12-10，a1 是 staff 卷所以用 owner）：真服务器上核对一段 → 客户端 id 去重 → 材料进度和我的错题读状态表。
    {
      const practice = await create(owner, '作答底座')
      const practicePath = `${api}/${practice.id}`
      await add(owner, practicePath, [a6, a7])
      const items = [a6, a7].map(ref => ({ ...ref, choice: 'A', clientId: crypto.randomUUID() }))
      const session = { id: crypto.randomUUID(), entry: 'notebook', paperId: a6.paperId, notebookId: practice.id, device: 'narrow' }
      const attemptsRoute = '/api/listening-attempts'
      assert.deepEqual(await request(owner, attemptsRoute, 200, { method: 'POST', body: { items, session } }),
        { recorded: 2, duplicates: 0, answeredCorrectly: [] })
      assert.deepEqual(await request(owner, attemptsRoute, 200, { method: 'POST', body: { items, session } }),
        { recorded: 0, duplicates: 2, answeredCorrectly: [] }, 'a resent check is not counted twice')
      await request(owner, attemptsRoute, 400, { method: 'POST', body: { items: [{ ...items[0], clientId: 'x' }] } })
      await request(owner, attemptsRoute, 400, { method: 'POST', body: { items, session: { ...session, entry: 'radio' } } })
      const progress = await request(owner, `/api/listening-progress/units?notebookId=${practice.id}`, 200)
      const [unitKey] = Object.values(progress.items)
      assert.equal(Object.keys(progress.items).length, 2)
      const unit = progress.units[unitKey]
      assert.deepEqual([unit.sessions, unit.attempts, unit.lastTotal], [1, 2, 2])
      const mistakes = await request(owner, '/api/listening-mistakes', 200)
      assert.equal(mistakes.total, unit.lastWrongs, 'wrong answers of the check are the open mistakes')
      // 服务器给作答算的题目指纹要和标签库按 canonical 题组算的一致，标签才按指纹对得上。
      const index = listeningQuestionIndex(JSON.parse(readFileSync(path.join(assets, a1.paperId, 'versions', a1.versionName,
        'canonical/canonical-question-groups-v1.json'), 'utf8')), a1.paperId)
      const logged = users.prepare('SELECT question_id, content_fp FROM listening_attempts WHERE paper_id = ?').all(a1.paperId)
      assert.equal(logged.length, 2)
      for (const row of logged) assert.equal(row.content_fp, index.get(row.question_id)?.fingerprint, row.question_id)
      assert.deepEqual(await request(owner, `/api/listening-progress/units?keys=${encodeURIComponent(unitKey)}`, 200), { units: { [unitKey]: unit } })
      await request(member, `/api/listening-progress/units?notebookId=${practice.id}`, 404)
      assert.deepEqual(Object.keys(await request(owner, '/api/listening-skills', 200)), ['stem', 'trap', 'cause'])
      await request(owner, practicePath, 200, { method: 'DELETE' })
    }
    const b6 = select(b1, 6)

    const legacyPath = `${api}/legacy-notebook`
    const legacyShare = await request(owner, `${legacyPath}/share`, 200, { method: 'POST' })
    assert.match(legacyShare.shareId, /^[A-Za-z0-9_-]{43}$/)
    assert.equal((await open(owner, legacyPath)).items[0].id, 'legacy-item')
    ensureListeningNotebookDatabaseShape(users)
    ensureListeningNotebookDatabaseShape(users)
    assert.equal((await open(owner, legacyPath)).notebook.shareId, legacyShare.shareId)
    const index = users.prepare("SELECT sql FROM sqlite_schema WHERE name = 'idx_listening_notebooks_share'").get()
    assert.match(index.sql, /UNIQUE INDEX .*WHERE share_id IS NOT NULL/s)
    await request(owner, legacyPath, 200, { method: 'DELETE' })

    await request(null, api, 401)
    await request(agent, api, 403)
    await request(bearer, api, 401)
    const ownerNotebook = await create(owner, '合成题本')
    const memberNotebook = await create(member, '合成题本')
    const ownerPath = `${api}/${ownerNotebook.id}`
    const memberPath = `${api}/${memberNotebook.id}`
    const untouched = { units: 0, practised: 0, wrong: 0, marks: [] }
    assert.deepEqual((await request(member, api, 200)).notebooks, [{ ...memberNotebook, progress: untouched }])
    assert.deepEqual((await request(owner, api, 200)).notebooks, [{ ...ownerNotebook, progress: untouched }])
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
    // The import writer commits the ordinary asset row alongside its report, including for staff.
    bank.prepare(`INSERT INTO paper_asset_versions (id, paper_id, asset_version, version_name, version_dir)
      VALUES ('fixture-correction-v2', ?, ?, ?, ?)`)
      .run(fixtureA, a2.sourceAssetVersion, a2.versionName, path.join(assets, fixtureA, 'versions', a2.versionName))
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

    const share = (actor, notebook, status = 200, options = {}) =>
      request(actor, `${notebook}/share`, status, { method: 'POST', ...options })
    const revoke = (actor, notebook, status = 200, options = {}) =>
      request(actor, `${notebook}/share`, status, { method: 'DELETE', ...options })
    const sharedPath = token => `${sharingApi}/${token}`
    const shared = (url, status = 200, actor = null) => request(actor, url, status)
    // 作答后才给答案（体检 S13）：打开只给题和录音，交一段作答才下发答案、原文和讲评。
    const review = (url, items, status = 200) => request(null, `${url}/review`, status, { method: 'POST', body: { items } })
    const answered = item => ({ itemId: item.id, optionId: item.question.options[0].optionId })
    function assertAnswersHidden(item) {
      assert.equal(item.answersHidden, true)
      assert.equal(item.question.officialAnswer, null)
      assert.equal(item.question.answer, null)
      if (item.availability !== 'ready') return
      assert.equal(item.transcript, null)
      assert.equal(item.material, null)
      assert.equal(item.analysis, null)
    }
    const reviewed = async (url, item) => {
      const { items: [result] } = await review(url, [answered(item)])
      assert.equal(result.id, item.id)
      return result
    }
    const shareMissing = await shared(sharedPath('bogus'), 404)
    assert.equal(shareMissing.code, 'LISTENING_NOTEBOOK_SHARE_NOT_FOUND')
    const audio = async (url, status, { method = 'GET', range, actor = null } = {}) => {
      const response = await fetch(origin + url, {
        method, headers: { ...actor?.headers, ...(range && { range }) }, signal: AbortSignal.timeout(20_000),
      })
      assert.equal(response.status, status, `${method} ${url}`)
      assert.equal(response.headers.get('cache-control'), 'private, no-store')
      if (status === 404 && method === 'GET') assert.deepEqual(await response.json(), shareMissing)
      return response
    }
    async function staleAudio(url) {
      await audio(url, 404)
      assert.equal(await (await audio(url, 404, { method: 'HEAD', actor: owner })).text(), '')
      await audio(url, 404, { range: 'bytes=0-7' })
    }

    assert.deepEqual(await share(member, ownerPath, 404), missing)
    assert.deepEqual(await revoke(owner, memberPath, 404), missing)
    assert.equal((await share(null, memberPath, 401)).error, 'not_authenticated')
    for (const action of [share, revoke]) {
      assert.equal((await action(member, memberPath, 403, { requestOrigin: 'https://other.invalid' })).code, 'same_origin_required')
    }
    const sharedMemberPath = sharedPath((await share(member, memberPath)).shareId)
    const oldSnapshotClip = (await shared(sharedMemberPath)).items.find(item => item.id === unofficialItem.id).audio.url
    publish(unofficialPaper, 2, { listening: false })
    const unofficialSnapshot = (await open(member, memberPath)).items.find(item => item.id === unofficialItem.id)
    assert.equal(unofficialSnapshot.availability, 'changed')
    assert.equal(unofficialSnapshot.question.officialAnswer, null)
    assert.equal(unofficialSnapshot.question.answer, 'A')
    assert.equal(Object.hasOwn(unofficialSnapshot, 'audio'), false)
    const memberView = await shared(sharedMemberPath)
    assert.deepEqual(memberView.notebook, { id: memberNotebook.id, name: '练习本', itemCount: 2 })
    const publicSnapshot = memberView.items.find(item => item.id === unofficialItem.id)
    assert.equal(publicSnapshot.availability, 'changed')
    assertAnswersHidden(publicSnapshot)
    assert.deepEqual({ ...publicSnapshot.question, officialAnswer: null, answer: null },
      { ...unofficialSnapshot.question, officialAnswer: null, answer: null })
    assert.deepEqual(await reviewed(sharedMemberPath, publicSnapshot),
      { id: publicSnapshot.id, question: { officialAnswer: null, answer: 'A' } })
    assert.equal(Object.hasOwn(publicSnapshot, 'audio'), false)
    await staleAudio(oldSnapshotClip)

    const practicePath = `${api}/${(await create(owner, '匿名练习')).id}`
    const { items: [practice, practiceOpening] } = await add(owner, practicePath, [b6, select(b1, 1)])
    const [initialShare, repeatedShare] = await Promise.all([share(owner, practicePath), share(owner, practicePath)])
    assert.match(initialShare.shareId, /^[A-Za-z0-9_-]{43}$/)
    assert.deepEqual(repeatedShare, initialShare)
    assert.equal((await open(owner, practicePath)).notebook.shareId, initialShare.shareId)
    assert.throws(() => users.prepare('UPDATE listening_notebooks SET share_id = ? WHERE id = ?')
      .run(initialShare.shareId, memberNotebook.id), /UNIQUE constraint/)
    const practiceUrl = sharedPath(initialShare.shareId)

    const currentVersion = bank.prepare('UPDATE canonical_paper_publications SET is_current = (version_name = ?) WHERE paper_id = ?')
    currentVersion.run('v2', fixtureA)
    const b1Archive = path.join(assets, fixtureB, 'versions', 'v1')
    const sidecarPath = path.join(b1Archive, 'analyses/listening-analysis-v1.json')
    const sidecar = JSON.parse(readFileSync(sidecarPath))
    const material = sidecar.materials['text:6']
    material.transcript = 'Hello. Goodbye.'
    material.privateAssetUrl = '/paper-assets/whole.mp3'
    material.topic.privateAssetUrl = material.privateAssetUrl
    material.sentences = [
      { id: 's1', en: 'Hello.', utf16Start: 0, utf16End: 6, questionNumbers: [6, 7], privateAssetUrl: material.privateAssetUrl,
        passes: [{ start: 1.5, end: 1.625, privateAssetUrl: material.privateAssetUrl }, { start: 2, end: 2.125 }] },
      { id: 's2', en: 'Goodbye.', utf16Start: 7, utf16End: 15, questionNumbers: [8],
        passes: [{ start: 1.625, end: 1.75 }, { start: 2.125, end: 2.25 }] },
    ]
    const analysis = sidecar.questions[questionId(6)]
    analysis.evidence.privateAssetUrl = material.privateAssetUrl
    analysis.optionTranslationsZh.D = material.privateAssetUrl
    analysis.groupAnswers = { 7: 'A', 8: 'B' }
    const writeSidecar = () => writeFileSync(sidecarPath, JSON.stringify(sidecar))
    writeSidecar()
    const playbackUiPath = path.join(b1Archive, 'listening/playback-ui-v1.json')
    const { digest: originalUiDigest, ...playbackUi } = JSON.parse(readFileSync(playbackUiPath))
    const segment = playbackUi.segments.find(entry => entry.segmentId === 'text:6')
    const writePlaybackUi = () => writeFileSync(playbackUiPath, JSON.stringify({ ...playbackUi, digest: digestJson(playbackUi) }))

    const beforeClips = gate.calls
    const firstPublic = await shared(practiceUrl)
    assert.deepEqual(await shared(practiceUrl, 200, owner), firstPublic)
    assert.equal(gate.calls, beforeClips)
    assert.equal(JSON.stringify(firstPublic).includes('/paper-assets/'), false)
    assert.equal(JSON.stringify(firstPublic).includes(owner.id), false)
    const [publicItem, publicOpening] = firstPublic.items
    assert.equal(publicItem.id, practice.id)
    assert.equal(Object.hasOwn(publicItem, 'addedAt'), false)
    assert.deepEqual(publicItem.audio, {
      url: publicItem.audio.url, segmentId: 'text:6', firstQuestionId: questionId(6),
      questionNumbers: [6], startSeconds: 0, endSeconds: 1,
    })
    assert.match(publicItem.audio.url, new RegExp(`^${practiceUrl}/items/${practice.id}/audio/[a-f0-9]{64}$`))
    for (const item of firstPublic.items) assertAnswersHidden(item)
    const rejectedReview = await review(practiceUrl, [{ itemId: practice.id, optionId: null }], 400)
    assert.equal(rejectedReview.code, 'LISTENING_NOTEBOOK_REVIEW_INVALID')
    for (const items of [[], [{ itemId: 'missing', optionId: null }], [answered(publicItem), answered(publicItem)],
      [answered(publicItem), answered(publicOpening)], [{ itemId: practice.id, optionId: 'not-an-option' }]]) {
      assert.deepEqual(await review(practiceUrl, items, 400), rejectedReview)
    }
    assert.deepEqual(await review(sharedPath('bogus'), [answered(publicItem)], 404), shareMissing)
    const notJson = await fetch(`${origin}${practiceUrl}/review`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{' })
    assert.equal(notJson.status, 400)
    assert.deepEqual(await notJson.json(), rejectedReview)
    const reviewedItem = await reviewed(practiceUrl, publicItem)
    assert.equal(JSON.stringify(reviewedItem).includes('/paper-assets/'), false)
    assert.deepEqual(Object.keys(reviewedItem).sort(), ['analysis', 'id', 'material', 'question', 'transcript'])
    assert.deepEqual(reviewedItem.question, { officialAnswer: practice.question.officialAnswer, answer: practice.question.answer })
    assert.deepEqual(reviewedItem.material.questionIds, [questionId(6)])
    assert.deepEqual(reviewedItem.material.sentences, [
      { id: 's1', en: 'Hello.', utf16Start: 0, utf16End: 6, questionNumbers: [6],
        passes: [{ start: 0, end: 0.125 }, { start: 0.5, end: 0.625 }] },
      { id: 's2', en: 'Goodbye.', utf16Start: 7, utf16End: 15,
        passes: [{ start: 0.125, end: 0.25 }, { start: 0.625, end: 0.75 }] },
    ])
    assert.deepEqual(Object.keys(reviewedItem.analysis.optionTranslationsZh), ['A', 'B', 'C'])
    assert.deepEqual(Object.keys(reviewedItem.analysis.evidence), ['quote'])
    assert.equal(Object.hasOwn(reviewedItem.analysis, 'groupAnswers'), false)
    assert.equal(publicOpening.id, practiceOpening.id)
    material.sentences[1].passes[1].end = 2.51
    writeSidecar()
    const downgraded = (await reviewed(practiceUrl, publicItem)).material
    assert.equal(Object.hasOwn(downgraded, 'sentences'), false)
    assert.equal(downgraded.transcript, material.transcript)
    material.sentences[1].passes[1].end = 2.25
    writeSidecar()
    playbackUi.segments = playbackUi.segments.filter(entry => entry !== segment)
    writePlaybackUi()
    const noAudio = (await shared(practiceUrl)).items[0]
    assert.equal(noAudio.audio, null)
    assertAnswersHidden(noAudio)
    const noAudioReview = await reviewed(practiceUrl, noAudio)
    assert.equal(Object.hasOwn(noAudioReview.material, 'sentences'), false)
    assert.equal(noAudioReview.material.transcript, material.transcript)
    playbackUi.segments.push(segment)
    assert.equal(digestJson(playbackUi), originalUiDigest)
    writePlaybackUi()

    const clipUrl = publicItem.audio.url
    const playbackFile = path.join(b1Archive, 'listening/playback.mp3')
    const savedPlayback = readFileSync(playbackFile)
    const corruptReads = []
    for (const fileMiB of [96, 32]) {
      truncateSync(playbackFile, fileMiB * 1024 * 1024)
      const started = performance.now()
      const observed = once(probe, 'line', { signal: AbortSignal.timeout(5000) })
      try {
        await shared(practiceUrl, 404)
        const [line] = await observed
        const read = JSON.parse(line)
        assert.equal(read.kind, 'canonical')
        corruptReads.push(read.bytes)
        console.log('Playback size probe', JSON.stringify({ fileMiB, ...read, ms: Math.round(performance.now() - started) }))
      } finally { writeFileSync(playbackFile, savedPlayback) }
    }

    async function nextCanonicalRead(signal) {
      for await (const [line] of on(probe, 'line', { signal })) {
        if (JSON.parse(line).kind === 'canonical') return
      }
    }
    async function playbackBurst(phase, url, mutate = async () => {}) {
      const requests = []
      const readsBeforeBurst = reads.length
      const burstStarted = performance.now()
      const burstGate = gate.pause()
      let encodingArrived = false
      let admittedReads
      try {
        for (let index = 0; index < 12; index++) {
          const wait = new AbortController()
          const read = nextCanonicalRead(AbortSignal.any([wait.signal, AbortSignal.timeout(5000)]))
          const response = fetch(origin + url, { signal: AbortSignal.timeout(20_000) })
          requests.push(response)
          try { await Promise.race([read, response]) }
          finally { wait.abort() }
          if (index === 0) {
            await waitForEncoding(burstGate, response, phase)
            encodingArrived = true
          }
        }
        admittedReads = reads.slice(readsBeforeBurst).filter(read => read.kind === 'canonical').length
        await mutate()
      } finally {
        if (encodingArrived) gate.release()
        else gate.cancel()
      }
      const responses = await Promise.all(requests)
      const encoderReads = reads.slice(readsBeforeBurst).filter(read => read.kind === 'encoding')
      const statuses = responses.map(response => response.status)
      const burst = { admittedReads, statuses, encodingReads: encoderReads.length }
      console.log('Playback burst probe', JSON.stringify({ ...burst, inputBytes: savedPlayback.length,
        encodingBytes: encoderReads.reduce((total, read) => total + read.bytes, 0),
        ms: Math.round(performance.now() - burstStarted) }))
      return { responses, burst }
    }
    const { responses: [fullClipResponse, ...remaining], burst } = await playbackBurst('cold playback burst', clipUrl)
    assert.equal(fullClipResponse.headers.get('cache-control'), 'private, no-store')
    for (const response of remaining) {
      assert.equal(response.headers.get('cache-control'), 'private, no-store')
      if (response.status === 503) assert.equal((await response.json()).code, 'LISTENING_NOTEBOOK_AUDIO_UNAVAILABLE')
      else await response.arrayBuffer()
    }
    const overloadedStatuses = Array(8).fill(503)
    assert.deepEqual({ corruptReads, ...burst },
      { corruptReads: [0, 0], admittedReads: 4, statuses: [...Array(4).fill(200), ...overloadedStatuses], encodingReads: 1 })
    const beforeWarmRead = reads.length
    assert.equal(fullClipResponse.headers.get('content-type'), 'audio/mpeg')
    const fullClip = Buffer.from(await fullClipResponse.arrayBuffer())
    assertClipTone(ffmpeg, fullClip, 1)
    const hotCalls = gate.calls
    const checkedHead = await audio(clipUrl, 200, { method: 'HEAD', actor: owner })
    assert.equal(Number(checkedHead.headers.get('content-length')), fullClip.length)
    assert.equal(await checkedHead.text(), '')
    const range = await audio(clipUrl, 206, { range: 'bytes=2-7' })
    assert.equal(range.headers.get('content-range'), `bytes 2-7/${fullClip.length}`)
    assert.deepEqual(Buffer.from(await range.arrayBuffer()), fullClip.subarray(2, 8))
    const badRange = await audio(clipUrl, 416, { range: 'bytes=9999999-' })
    assert.equal(badRange.headers.get('content-range'), `bytes */${fullClip.length}`)
    assert.equal(gate.calls, hotCalls)
    assert.equal(reads.slice(beforeWarmRead).filter(read => read.kind === 'encoding').length, 0)

    async function audioWrite(id, event) {
      const events = on(probe, 'line', { signal: AbortSignal.timeout(5000) })
      for await (const [line] of events) {
        const observed = JSON.parse(line)
        if (observed.kind === 'write' && observed.id === id && observed.event === event) return observed
      }
    }
    const heldWrites = []
    const writeStarted = performance.now()
    async function holdWrite(url = clipUrl, status = 200) {
      const id = String(heldWrites.length + 1)
      const queued = audioWrite(id, 'queued')
      const client = httpGet(origin + url, { agent: false, headers: { 'x-fixture-audio-write': id } })
      const response = once(client, 'response')
      void response.catch(() => {})
      heldWrites.push(client)
      const state = await queued
      assert.equal(state.ended, true)
      assert.equal(state.finished, false)
      assert.equal(state.status, status)
      assert.ok(state.bytes >= (status === 200 ? fullClip.length : 1))
      return { id, client, response, state }
    }
    async function checkWriteCapacity(phase, writes) {
      const from = reads.length
      const extra = await fetch(origin + clipUrl, { signal: AbortSignal.timeout(5000) })
      const canonicalReads = reads.slice(from).filter(read => read.kind === 'canonical').length
      const queuedBytes = writes.reduce((total, write) => total + write.state.bytes, 0)
      console.log('Playback write probe', JSON.stringify({ phase, held: writes.length, queuedBytes,
        rss: writes.at(-1).state.rss, status: extra.status, canonicalReads,
        ms: Math.round(performance.now() - writeStarted) }))
      assert.equal(extra.headers.get('cache-control'), 'private, no-store')
      if (extra.status === 503) assert.equal((await extra.json()).code, 'LISTENING_NOTEBOOK_AUDIO_UNAVAILABLE')
      else await extra.arrayBuffer()
      assert.deepEqual({ status: extra.status, canonicalReads }, { status: 503, canonicalReads: 0 })
    }
    async function finishWrite(completed) {
      const finished = audioWrite(completed.id, 'finish')
      const closedAfterFinish = audioWrite(completed.id, 'close')
      child.stdin.write(`${completed.id}\n`)
      const [received] = await completed.response
      const chunks = []
      for await (const chunk of received) chunks.push(chunk)
      await finished
      assert.equal((await closedAfterFinish).finished, true)
      return { headers: received.headers, body: Buffer.concat(chunks) }
    }
    async function resetWrites(writes) {
      const closing = writes.map(write => audioWrite(write.id, 'close'))
      writes.forEach(write => write.client.socket.resetAndDestroy())
      for (const close of await Promise.all(closing)) assert.equal(close.finished, false)
    }
    try {
      const writes = []
      for (let i = 0; i < 4; i++) writes.push(await holdWrite())
      await checkWriteCapacity('queued', writes)
      assert.deepEqual((await finishWrite(writes.shift())).body, fullClip)
      writes.push(await holdWrite())
      await checkWriteCapacity('finish then close', writes)
      await resetWrites([writes.shift()])
      writes.push(await holdWrite(`${clipUrl}0`, 404))
      await checkWriteCapacity('close before finish', writes)
      await resetWrites(writes)

      const busyWrites = []
      const { journal_mode: journalMode } = bank.prepare('PRAGMA journal_mode').get()
      bank.exec('BEGIN EXCLUSIVE')
      try {
        for (let i = 0; i < 4; i++) busyWrites.push(await holdWrite(clipUrl, 409))
      } finally { bank.exec('ROLLBACK') }
      console.log('Playback SQLite busy probe', JSON.stringify({ journalMode,
        statuses: busyWrites.map(write => write.state.status) }))
      await checkWriteCapacity('database busy queued', busyWrites)
      const busy = await finishWrite(busyWrites.shift())
      assert.equal(busy.headers['cache-control'], 'private, no-store')
      assert.deepEqual(JSON.parse(busy.body), {
        code: 'DATABASE_BUSY', retryable: true, error: '数据库正忙，稍后重试。',
      })
      busyWrites.push(await holdWrite())
      await checkWriteCapacity('database busy finish then close', busyWrites)
      await resetWrites([busyWrites.shift()])
      busyWrites.push(await holdWrite())
      await checkWriteCapacity('database busy close before finish', busyWrites)
      await resetWrites(busyWrites)
      assert.equal(gate.calls, hotCalls)
    } finally { heldWrites.forEach(client => client.destroy()) }

    const tampered = Buffer.from(savedPlayback)
    tampered[tampered.length - 1] ^= 1
    writeFileSync(playbackFile, tampered)
    const tamperedResponse = await fetch(origin + clipUrl)
    assert.ok([404, 503].includes(tamperedResponse.status))
    assert.equal(tamperedResponse.headers.get('cache-control'), 'private, no-store')
    assert.match(tamperedResponse.headers.get('content-type'), /json/)
    writeFileSync(playbackFile, savedPlayback)
    renameSync(playbackFile, path.join(directory, 'original.mp3'))
    try {
      symlinkSync(path.join(directory, 'original.mp3'), playbackFile)
      const escapedResponse = await fetch(origin + clipUrl)
      assert.ok([404, 503].includes(escapedResponse.status))
      assert.equal(escapedResponse.headers.get('cache-control'), 'private, no-store')
    } finally {
      rmSync(playbackFile)
      renameSync(path.join(directory, 'original.mp3'), playbackFile)
    }

    const itemUrl = `${practicePath}/items/${practice.id}`
    const currentClip = async url => (await shared(url)).items.find(item => item.id === practice.id).audio.url
    async function duringEncoding(phase, url, mutation, status = 404, mode = 'run') {
      const arrived = gate.pause()
      const pending = audio(url, status)
      try { await waitForEncoding(arrived, pending, phase) }
      catch (error) {
        gate.cancel()
        throw error
      }
      try { await mutation() }
      finally { gate.release(mode) }
      return pending
    }

    segment.endSeconds = 2.49
    writePlaybackUi()
    await duringEncoding('delete item', await currentClip(practiceUrl),
      () => request(owner, itemUrl, 200, { method: 'DELETE' }))
    assert.deepEqual((await shared(practiceUrl)).items.map(item => item.id), [practiceOpening.id])
    await request(owner, `${itemUrl}/restore`, 200, { method: 'POST' })
    segment.endSeconds = 2.48
    writePlaybackUi()
    let staffItem
    await duringEncoding('add staff-only item', await currentClip(practiceUrl), async () => {
      const added = await add(owner, practicePath, [select(a2, 6)])
      staffItem = added.items[0]
      for (const actor of [null, owner]) assert.deepEqual(await shared(practiceUrl, 404, actor), shareMissing)
      assert.equal((await share(owner, practicePath, 409)).code, 'LISTENING_NOTEBOOK_SHARE_UNAVAILABLE')
    })
    await request(owner, `${practicePath}/items/${staffItem.id}`, 200, { method: 'DELETE' })
    segment.endSeconds = 2.47
    writePlaybackUi()
    await duringEncoding('withdraw publication', await currentClip(practiceUrl), async () => {
      setVisibility.run('withdrawn', fixtureB, 'v1')
      assert.deepEqual(await shared(practiceUrl, 404), shareMissing)
    })
    setVisibility.run('public', fixtureB, 'v1')
    segment.endSeconds = 2.5
    writePlaybackUi()
    setVisibility.run('staff', fixtureB, 'v1')
    assert.deepEqual(await shared(practiceUrl, 404, owner), shareMissing)
    await staleAudio(clipUrl)
    setVisibility.run('public', fixtureB, 'v1')

    segment.endSeconds = 2.46
    writePlaybackUi()
    const revokedClip = await currentClip(practiceUrl)
    const revoked = await playbackBurst('revoke sharing during playback burst', revokedClip, async () => {
      assert.deepEqual(await revoke(owner, practicePath), { shareId: null })
      assert.equal((await open(owner, practicePath)).notebook.shareId, null)
    })
    assert.deepEqual(revoked.burst, { admittedReads: 4, statuses: [...Array(4).fill(404), ...overloadedStatuses], encodingReads: 1 })
    for (const response of revoked.responses) {
      assert.equal(response.headers.get('cache-control'), 'private, no-store')
      assert.deepEqual(await response.json(), response.status === 404 ? shareMissing : {
        code: 'LISTENING_NOTEBOOK_AUDIO_UNAVAILABLE', error: '这段听力音频暂不可用，请稍后重试。',
      })
    }
    assert.deepEqual(await shared(practiceUrl, 404), shareMissing)
    await staleAudio(revokedClip)
    const callsBeforeRebuild = gate.calls
    const replacement = (await share(owner, practicePath)).shareId
    assert.notEqual(replacement, initialShare.shareId)
    const replaceUrl = sharedPath(replacement)
    await staleAudio(clipUrl)
    const { items: [beforeVersion, coldOpening] } = await shared(replaceUrl)
    await audio(beforeVersion.audio.url, 200)
    assert.equal(gate.calls, callsBeforeRebuild)
    segment.endSeconds = 2.5
    writePlaybackUi()
    const hotV1 = await currentClip(replaceUrl)
    await (await audio(hotV1, 200)).arrayBuffer()
    const callsBeforeCachedProbe = gate.calls
    await assert.rejects(
      duringEncoding('cached clip probe', hotV1, () => assert.fail('a cache hit must never run the gated mutation'), 200),
      { message: 'cached clip probe: HTTP 200 returned before ffmpeg reached the gate' },
    )
    assert.equal(gate.calls, callsBeforeCachedProbe)
    segment.endSeconds = 2.45
    writePlaybackUi()
    const inFlightV1 = await currentClip(replaceUrl)
    await duringEncoding('activate newer publication', inFlightV1, () => makeCurrent(b2, 'public'))
    const v2Item = (await shared(replaceUrl)).items[0]
    assert.equal(v2Item.publication.publicationDigest, b2.publicationDigest)
    assert.equal(v2Item.audio.endSeconds, 1.5)
    assert.notEqual(v2Item.audio.url, beforeVersion.audio.url)
    const callsAfterVersion = gate.calls
    for (const expired of [hotV1, coldOpening.audio.url, inFlightV1]) await staleAudio(expired)
    assert.equal(gate.calls, callsAfterVersion)
    const failedClip = await duringEncoding('empty encoder output', v2Item.audio.url, () => {}, 503, 'empty')
    assert.equal((await failedClip.json()).code, 'LISTENING_NOTEBOOK_AUDIO_UNAVAILABLE')
    const missingFfmpeg = await duringEncoding('encoder exit 127', v2Item.audio.url, () => {}, 503, 'missing')
    assert.equal((await missingFfmpeg.json()).code, 'LISTENING_NOTEBOOK_AUDIO_UNAVAILABLE')
    const v2Clip = Buffer.from(await (await audio(v2Item.audio.url, 200)).arrayBuffer())
    assertAnswersHidden(v2Item)
    const v2Review = await reviewed(replaceUrl, v2Item)
    assert.equal(v2Review.analysis, null)
    assert.equal(v2Review.question.answer, 'A')
    assertClipTone(ffmpeg, v2Clip, 1.5)

    setVisibility.run('public', fixtureA, 'v2')
    put(path.join(assets, fixtureA), 'latest/canonical-paper-publication-ref-v1.json', JSON.stringify(a2))
    const staffArchiveUrl = sharedPath((await share(owner, ownerPath)).shareId)
    await shared(staffArchiveUrl)
    currentVersion.run('v3', fixtureA)
    put(path.join(assets, fixtureA), 'latest/canonical-paper-publication-ref-v1.json', JSON.stringify(a3))
    setVisibility.run('staff', fixtureA, 'v2')
    assert.deepEqual(await shared(staffArchiveUrl, 404, owner), shareMissing)
    assert.equal((await share(owner, ownerPath, 409)).code, 'LISTENING_NOTEBOOK_SHARE_UNAVAILABLE')
    assert.deepEqual(await revoke(owner, ownerPath), { shareId: null })
    await request(owner, practicePath, 200, { method: 'DELETE' })
    assert.deepEqual(await shared(replaceUrl, 404), shareMissing)
    await staleAudio(v2Item.audio.url)
    console.log('PASS shared listening notebook HTTP: migration, ownership, public-only projection, timed whitelist, exact audio, stale URLs and five await races')
    await verifyClipCache(assets, gate, b2)

    await request(owner, itemPath, 200, { method: 'DELETE' })
    await request(owner, ownerPath, 200, { method: 'DELETE' })
    await request(member, memberPath, 200, { method: 'DELETE' })
    assert.deepEqual(await request(owner, ownerPath, 404), missing)
    assert.equal(users.prepare('SELECT COUNT(*) AS count FROM listening_notebook_items').get().count, 0)
    assert.equal(bank.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'listening_notebooks'").get(), undefined)
    console.log('PASS listening notebook API: session and origin, ownership, batch and ordering, official and unofficial answers, segments, version changes and snapshot visibility')
  } finally {
    child?.stdin.end()
    if (child && child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit')
      child.kill()
      await exited
    }
    if (gate) await gate.close()
    users.close()
    bank.close()
    rmSync(directory, { recursive: true, force: true })
  }
}

if (process.argv[1] === import.meta.filename) await verifyListeningNotebookApi()
