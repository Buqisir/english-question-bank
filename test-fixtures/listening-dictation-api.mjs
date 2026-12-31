// 听句填词听写单接口测试（BUB-483）：起一份真服务器，用仓库的封存发布构造合成卷（一份公开、一份内部），
// 核对：老师能生成和保存；播放接口（老师和扫码两种）一个字的原文和答案都不给；内部卷的短码对外 404，
// 和不存在的短码同一个回答；别人的听写单看不到；剪出来的音频能放、时长和计划一致。
import '../scripts/lib/reviewTestLockRoot.mjs'
import assert from 'node:assert/strict'
import { dictationClipIdentity, planDictationAudio } from '../server/listening-dictation/audio.mjs'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { AUTH_COOKIE_NAME, createSession, createUser, ensureAuthDatabaseShape } from '../server/auth/auth.mjs'
import { ensureAgentTokenShape } from '../server/agent-api/agentTokens.mjs'
import { ensureCanonicalPublicationDatabaseShape, recordCanonicalPublicationCurrent, snapshotCanonicalReviewCompilation } from '../server/paper-canonical/publication.mjs'
import { LISTENING_AUDIO_PATHS } from '../server/paper-import/listeningAudioEvidence.mjs'
import { digestJson } from '../shared/paper-canonical/stable.mjs'
import { decodePaperBrowseOpen } from '../shared/paper-browse/mediaTransport.mjs'
import { migrateGroupOwnershipFixture } from '../scripts/lib/groupOwnershipFixture.mjs'
import { waitForDictionary } from '../scripts/lib/dictionaryReady.mjs'

const repository = path.resolve(import.meta.dirname, '..')
const api = '/api/listening-dictations'
const publicApi = '/api/public/listening-dictations'
const publicPaper = 'paper-dictation-public'
const staffPaper = 'paper-dictation-staff'
/** 段止点 11.0 压在末句（念到 11.6）里面，像旧规则切的那些段（BUB-740）。 */
const clippedPaper = 'paper-dictation-clipped'
const questionId = number => `question:listening:${number}`

function put(root, relative, bytes) {
  const file = path.join(root, relative)
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, bytes)
}

/** 播放接口的回答里不能出现原文、答案和讲评的任何字段或词。 */
function assertNoText(payload, transcript) {
  const json = JSON.stringify(payload)
  for (const key of ['"text"', '"blanks"', '"answer"', '"en"', '"transcript"', '"zh"', '"notes"', '"questionNumbers"', '"sources"']) {
    assert.ok(!json.includes(key), `播放接口不该有 ${key}：${json.slice(0, 300)}`)
  }
  for (const word of transcript.match(/[A-Za-z]{5,}/g)) assert.ok(!json.includes(word), `播放接口漏出原文词 ${word}`)
}

export async function verifyListeningDictationApi() {
  const oldMode = process.env.EQB_ANALYZED_PACKAGE_FIXTURE_ONLY
  process.env.EQB_ANALYZED_PACKAGE_FIXTURE_ONLY = '1'
  const { makeReviewRoot } = await import('../scripts/verify-universal-nck1-publish.mjs')
  if (oldMode === undefined) delete process.env.EQB_ANALYZED_PACKAGE_FIXTURE_ONLY
  else process.env.EQB_ANALYZED_PACKAGE_FIXTURE_ONLY = oldMode

  const directory = mkdtempSync(path.join(tmpdir(), 'eqb-listening-dictation-api-'))
  const assets = path.join(directory, 'assets')
  const bankPath = path.join(directory, 'bank.sqlite')
  const userPath = path.join(directory, 'users.sqlite')
  const bank = new DatabaseSync(bankPath)
  const users = new DatabaseSync(userPath)
  let child
  let transcript = ''
  const stop = async () => {
    child?.stdin.end()
    if (child && child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit')
      child.kill()
      await exited
    }
  }

  function publish(paperId, visibility, endSeconds = 11.8) {
    const { projection, reviewRoot } = makeReviewRoot(path.join(directory, paperId), paperId, undefined, { listening: true })
    const listeningAudioBytes = readFileSync(path.join(reviewRoot, LISTENING_AUDIO_PATHS.playback))
    const { compilation } = projection
    const document = compilation.artifacts.sourceCapture.documents.find(entry => entry.inputKey === 'nck1_source_materialization')
    const sealed = snapshotCanonicalReviewCompilation({
      compilation, sourceAssetVersion: 1, sourceAsset: Buffer.from(document.encodedBytes, 'base64'), listeningAudioBytes,
    })
    const { manifest } = sealed
    const ref = { paperId, versionName: 'v1', sourceAssetVersion: 1, publicationDigest: manifest.publicationDigest }
    const archive = path.join(assets, paperId, 'versions', 'v1')
    put(archive, 'canonical/source-asset.bin', sealed.sourceAsset)
    put(archive, `canonical/canonical-paper-publication-v${manifest.authority.manifestVersion}.json`, JSON.stringify(manifest))
    put(archive, 'paper-asset.json', JSON.stringify(projection.paperAsset))
    for (const [relative, bytes] of Object.entries({ ...sealed.artifacts, ...sealed.sourceEvidence })) put(archive, relative, bytes)
    const playback = {
      playbackAudioSha256: manifest.listeningAudio.sha256, durationSeconds: manifest.listeningAudio.durationSeconds,
      segments: [{ segmentId: 'text:1', questionNumbers: [1], firstQuestionId: questionId(1), startSeconds: 0.2, endSeconds }],
    }
    put(archive, 'listening/playback-ui-v1.json', JSON.stringify({ ...playback, digest: digestJson(playback) }))
    // 讲评逐句：第 1 段两句，各两遍（合成时间，落在 12 秒的合成录音里）。
    const sidecar = projection.analysisSidecars['listening-analysis-v1.json']
    const material = sidecar.materials['text:1']
    transcript = material.transcript
    const split = transcript.indexOf('?') + 1
    const first = transcript.slice(0, split)
    const second = transcript.slice(split + 1)
    material.sentences = [
      { id: 'text:1:1', en: first, speaker: 'W', utf16Start: 0, utf16End: split, passes: [{ start: 0.5, end: 3 }, { start: 6.2, end: 8.6 }] },
      { id: 'text:1:2', en: second, speaker: 'M', utf16Start: split + 1, utf16End: transcript.length, questionNumbers: [1],
        passes: [{ start: 3.2, end: 5.9 }, { start: 8.8, end: 11.6 }] },
    ]
    sidecar.questions[questionId(1)].evidence = { quote: second }
    put(archive, 'analyses/listening-analysis-v1.json', JSON.stringify(sidecar))
    if (visibility === 'public') put(path.join(assets, paperId), 'latest/canonical-paper-publication-ref-v1.json', JSON.stringify(ref))
    bank.exec('BEGIN IMMEDIATE')
    recordCanonicalPublicationCurrent(bank, ref, visibility)
    bank.exec('COMMIT')
    return { ...ref, listeningAudio: manifest.listeningAudio }
  }

  function identity(name, role) {
    const user = createUser(users, { username: name, passwordHash: 'unused', role })
    return { id: user.id, headers: { cookie: `${AUTH_COOKIE_NAME}=${createSession(users, user.id)}` } }
  }

  try {
    bank.exec(readFileSync(path.join(repository, 'data/sql/schema.sql'), 'utf8'))
    ensureCanonicalPublicationDatabaseShape(bank)
    ensureAuthDatabaseShape(users)
    ensureAgentTokenShape(users)
    const owner = identity('owner', 'owner')
    const member = identity('member', 'member')
    const { listeningAudio } = publish(publicPaper, 'public')
    publish(staffPaper, 'staff')
    publish(clippedPaper, 'public', 11)
    migrateGroupOwnershipFixture(bank, assets)

    const reservation = createServer()
    await new Promise(resolve => reservation.listen(0, '127.0.0.1', resolve))
    const { port } = reservation.address()
    await new Promise(resolve => reservation.close(resolve))
    const origin = `http://127.0.0.1:${port}`
    const start = async (edges = 'on') => {
      child = spawn(process.execPath, ['server/api.mjs'], { cwd: repository, env: {
        ...process.env, QUESTION_BANK_API_PORT: String(port), QUESTION_BANK_DB: bankPath,
        USER_DATA_DB: userPath, QUESTION_BANK_PAPER_ASSET_ROOT: assets, QUESTION_BANK_USER_SPACE_ROOT: path.join(directory, 'space'),
        QUESTION_BANK_IMPORT_OPS_ROOT: path.join(directory, 'ops'), QUESTION_BANK_IMPORT_OPS_DB: path.join(directory, 'ops.sqlite'),
        QUESTION_BANK_BLOB_ROOT: path.join(directory, 'blobs'), QUESTION_BANK_FILE_STORE: 'local',
        QUESTION_BANK_LISTENING_REC_ROOT: path.join(directory, 'listening-rec'),
        QUESTION_BANK_LISTENING_DICTATION: 'on', QUESTION_BANK_LISTENING_DICTATION_CACHE: path.join(directory, 'dictation-cache'),
        QUESTION_BANK_LISTENING_EDGES: edges, QUESTION_BANK_LISTENING_EDGES_WAIT: 'off', QUESTION_BANK_LISTENING_EDGES_CACHE: path.join(directory, 'edges-cache'),
      }, stdio: ['pipe', 'pipe', 'inherit'] })
      let startup = ''
      await Promise.race([new Promise(resolve => child.stdout.on('data', chunk => {
        startup = (startup + chunk).slice(-500)
        if (startup.includes('Question bank API listening')) resolve()
      })), once(child, 'exit').then(() => { throw new Error('API exited during startup') })])
    }
    await start()

    async function request(actor, route, status, { method = 'GET', body } = {}) {
      const response = await fetch(origin + route, {
        method,
        headers: { ...actor?.headers, ...(method !== 'GET' && { origin }), ...(body !== undefined && { 'content-type': 'application/json' }) },
        body: body === undefined ? undefined : JSON.stringify(body),
      })
      const json = await response.json()
      assert.equal(response.status, status, `${method} ${route}: ${JSON.stringify(json).slice(0, 300)}`)
      // 登录闸挡下的 401 不经过本路由，不带 cache-control。
      if (status !== 401) assert.equal(response.headers.get('cache-control'), 'private, no-store')
      return json
    }
    await waitForDictionary(origin, owner.headers)
    const input = (paperId, extra = {}) => ({ sources: [{ paperId, segmentIds: ['text:1'] }], mode: 'key', count: 6, ...extra })

    // 登录才能生成；输入不对回 400。
    await request(null, `${api}/preview`, 401, { method: 'POST', body: input(publicPaper) })
    assert.equal((await request(owner, `${api}/preview`, 400, { method: 'POST', body: { sources: [] } })).code, 'LISTENING_DICTATION_REQUEST_INVALID')
    assert.equal((await request(owner, `${api}/preview`, 400, { method: 'POST', body: input(publicPaper, { count: 40 }) })).code, 'LISTENING_DICTATION_REQUEST_INVALID')

    // 老师预览：有原文和答案，答案句带题号；公开卷 publicReady。
    const preview = await request(member, `${api}/preview`, 200, { method: 'POST', body: input(publicPaper) })
    assert.equal(preview.publicReady, true)
    assert.equal(preview.sheet.rule, 'dict-1')
    assert.equal(preview.sheet.items.length, 2)
    assert.deepEqual(preview.sheet.items[1].questionNumbers, [1])
    assert.ok(preview.sheet.items.every(item => item.blanks.length >= 1))
    // 成员读不到内部卷。
    assert.equal((await request(member, `${api}/preview`, 404, { method: 'POST', body: input(staffPaper) })).code, 'LISTENING_DICTATION_SOURCE_UNAVAILABLE')

    // 保存：给 6 位短码；内部卷只有 Owner 能存，且 publicReady 为 false。
    const { dictation: saved } = await request(member, api, 201, { method: 'POST', body: input(publicPaper, { title: '第一段听写' }) })
    assert.match(saved.code, /^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{6}$/)
    assert.equal(saved.publicReady, true)
    assert.equal(saved.title, '第一段听写')
    assert.deepEqual(saved.sheet.items, preview.sheet.items)
    const { dictation: staffSaved } = await request(owner, api, 201, { method: 'POST', body: input(staffPaper) })
    assert.equal(staffSaved.publicReady, false)
    // 一份公开卷 + 一份内部卷混在一张单里：扫码整份 404（不露出公开那几句和内部卷标题），音频也一样。
    const { dictation: mixed } = await request(owner, api, 201, {
      method: 'POST', body: { ...input(publicPaper), sources: [{ paperId: staffPaper, segmentIds: ['text:1'] }, { paperId: publicPaper, segmentIds: ['text:1'] }] },
    })
    assert.equal(mixed.publicReady, false)
    assert.equal((await request(owner, `${api}/${mixed.id}`, 200)).dictation.publicReady, false)
    const mixedPublic = await request(null, `${publicApi}/${mixed.code}`, 404)
    assert.equal(mixedPublic.code, 'LISTENING_DICTATION_NOT_FOUND')
    const ownerMixed = await request(owner, `${api}/${mixed.id}/play`, 200)
    await request(null, `${publicApi}/${mixed.code}/audio/${ownerMixed.audio.url.split('/').at(-1)}`, 404)
    assert.deepEqual((await request(member, api, 200)).dictations.map(entry => entry.id), [saved.id])

    // 扫码播放：只有句号、时间和音频；一个原文词都没有。
    const played = await request(null, `${publicApi}/${saved.code}`, 200)
    assertNoText(played, transcript)
    assert.equal(played.title, '第一段听写')
    assert.equal(played.count, 2)
    assert.deepEqual(played.items.map(item => item.no), [1, 2])
    assert.ok(played.items.every(item => item.available && item.end > item.start && item.start >= 0.5))
    assert.match(played.audio.url, new RegExp(`^${publicApi}/${saved.code}/audio/[a-f0-9]{64}$`))
    const audio = await fetch(origin + played.audio.url)
    assert.equal(audio.status, 200)
    assert.equal(audio.headers.get('cache-control'), 'private, no-store')
    const clip = Buffer.from(await audio.arrayBuffer())
    const clipFile = path.join(directory, 'clip.mp3')
    writeFileSync(clipFile, clip)
    const duration = Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', clipFile], { encoding: 'utf8' }))
    assert.ok(Math.abs(duration - played.audio.duration) < 0.2, `剪出 ${duration} 秒，计划 ${played.audio.duration} 秒`)
    const ranged = await fetch(origin + played.audio.url, { headers: { range: 'bytes=0-99' } })
    assert.equal(ranged.status, 206)
    assert.equal((await fetch(origin + played.audio.url, { method: 'HEAD' })).status, 200)
    assert.equal((await fetch(`${origin}${publicApi}/${saved.code}/audio/${'0'.repeat(64)}`)).status, 404)

    // 每句从哪放到哪在后台算好以后（BUB-669）换一条音频；算好之前打开的页面拿着旧地址，照样能放。
    const storedPlan = planDictationAudio([{ start: 0.5, end: 3, nextStart: 3.2 }, { start: 3.2, end: 5.9, previousEnd: 3 }]
      .map(sentence => ({ sourceKey: publicPaper, ...sentence })))
    const storedClip = dictationClipIdentity(storedPlan, [{ key: publicPaper, sha256: listeningAudio.sha256, byteLength: listeningAudio.byteLength }])
    let fitted = played
    for (let wait = 0; wait < 100 && fitted.audio.url.endsWith(storedClip); wait += 1) {
      await new Promise(resolve => setTimeout(resolve, 100))
      fitted = await request(null, `${publicApi}/${saved.code}`, 200)
    }
    assert(!fitted.audio.url.endsWith(storedClip), '算好以后播放页要换成新的起止')
    for (const clip of [storedClip, fitted.audio.url.split('/').at(-1)]) {
      assert.equal((await fetch(`${origin}${publicApi}/${saved.code}/audio/${clip}`)).status, 200)
      assert.equal((await fetch(`${origin}${api}/${saved.id}/audio/${clip}`, { headers: member.headers })).status, 200)
      assert.equal((await fetch(`${origin}${publicApi}/${staffSaved.code}/audio/${clip}`)).status, 404, '内部卷的听写仍然放不出来')
    }

    // 内部卷的短码、不存在的短码、坏短码：对外同一个 404。
    const unknown = await request(null, `${publicApi}/ZZZZZZ`, 404)
    assert.deepEqual(await request(null, `${publicApi}/${staffSaved.code}`, 404), unknown)
    assert.equal((await fetch(`${origin}${publicApi}/abc`)).status, 401, '格式不对的短码连公开路由都不匹配，走登录闸')

    // 课堂播放（老师）：内部卷 Owner 能放，同样不带原文；别人的听写单 404。
    const classroom = await request(owner, `${api}/${staffSaved.id}/play`, 200)
    assertNoText(classroom, transcript)
    assert.match(classroom.audio.url, new RegExp(`^${api}/${staffSaved.id}/audio/[a-f0-9]{64}$`))
    assert.equal((await fetch(origin + classroom.audio.url, { headers: owner.headers })).status, 200)
    assert.equal((await fetch(origin + classroom.audio.url, { headers: member.headers })).status, 404)
    await request(member, `${api}/${staffSaved.id}`, 404)
    await request(member, `${api}/${staffSaved.id}/play`, 404)
    // 「显示答案」取全文：只有自己的。
    assert.equal((await request(owner, `${api}/${staffSaved.id}`, 200)).dictation.sheet.items.length, 2)

    // 删除后扫码 404。
    await request(member, `${api}/${saved.id}`, 200, { method: 'DELETE' })
    assert.deepEqual(await request(null, `${publicApi}/${saved.code}`, 404), unknown)
    await request(member, `${api}/${saved.id}`, 404, { method: 'DELETE' })

    // 段止点压在末词里的（BUB-740）：整卷页、单卷接口、题本、分享都放到末句念完；没算好先给存着的，旧分享地址照旧能放。
    const consumptionPath = `/api/paper-canonical/consumption?paperId=${clippedPaper}`
    const openPaper = async () => {
      const response = await fetch(`${origin}/api/paper-browse/open?paperId=${clippedPaper}`, { headers: member.headers })
      assert.equal(response.status, 200)
      assert.match(response.headers.get('cache-control'), /no-store/)
      return (await decodePaperBrowseOpen(response, { paperId: clippedPaper, version: null, reviewRevision: null })).payload.consumption
    }
    const [segmentOf, endOf] = [consumption => consumption.listeningAudio.segments[0], consumption => consumption.listeningAudio.segments[0].endSeconds]
    const before = await request(member, consumptionPath, 200)
    assert.equal(endOf(before), 11, '没算好先给存着的止点，而且不让浏览器记住')
    const groupId = before.selections.find(entry => entry.familyContractId === 'listening').groupIds[0]
    const notebooks = '/api/listening-notebooks'
    const { notebook } = await request(member, notebooks, 201, { method: 'POST', body: { name: '尾音' } })
    const { items: [added] } = await request(member, `${notebooks}/${notebook.id}/items`, 200, { method: 'POST', body: { items: [
      { paperId: clippedPaper, groupId, questionId: questionId(1), versionName: 'v1', sourceAssetVersion: 1, publicationDigest: before.publicationDigest }] } })
    const { shareId } = await request(member, `${notebooks}/${notebook.id}/share`, 200, { method: 'POST' })
    const readShare = async () => (await request(null, `/api/public/listening-notebooks/${shareId}`, 200)).items[0].audio
    const oldShare = await readShare()
    const bytesOf = async url => { const response = await fetch(origin + url); assert.equal(response.status, 200, url); return Buffer.from(await response.arrayBuffer()) }
    const oldBytes = await bytesOf(oldShare.url)

    let after = before
    for (let wait = 0; wait < 100 && endOf(after) === 11; wait += 1) {
      await new Promise(resolve => setTimeout(resolve, 100))
      after = await request(member, consumptionPath, 200)
    }
    const end = endOf(after)
    assert(end >= 11.6 && end <= 12, `算好以后刷新就放到末句念完：${end}`)
    assert.equal(segmentOf(after).startSeconds, segmentOf(before).startSeconds, '起点不动')
    assert.equal(segmentOf(after).storedEndSeconds, 11)
    assert.equal(after.publicationDigest, before.publicationDigest)
    assert.equal(endOf(await openPaper()), end, '整卷页和单卷接口同一个止点')
    const kept = (await request(member, `${notebooks}/${notebook.id}`, 200)).items
    assert.deepEqual(kept.map(item => [item.id, item.availability, item.audio.endSeconds]), [[added.id, 'ready', end]], '题本同一个止点，收的题还是那一道')
    assert(kept[0].material.sentences.at(-1).passes.at(-1).end <= end, '末句不越过段止点')
    const newShare = await readShare()
    assert(Math.abs(newShare.endSeconds - (end - 0.2)) < 1e-6, '分享同一个止点')
    assert.notEqual(newShare.url, oldShare.url)
    await bytesOf(newShare.url)
    assert.deepEqual(await bytesOf(oldShare.url), oldBytes, '换之前打开的分享页拿着旧地址，放的还是那一截')
    assert.equal((await fetch(`${origin}${newShare.url.replace(/[a-f0-9]{64}$/, '0'.repeat(64))}`)).status, 404)

    await stop()
    await start('off')
    assert.deepEqual(await request(member, consumptionPath, 200), before, '关掉后每个字段都和原来一样')
    assert.deepEqual((await openPaper()).listeningAudio, before.listeningAudio)
    assert.deepEqual(await readShare(), oldShare)
  } finally {
    await stop()
    users.close()
    bank.close()
    rmSync(directory, { recursive: true, force: true })
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  await verifyListeningDictationApi()
  console.log('listening dictation API: ok')
}
