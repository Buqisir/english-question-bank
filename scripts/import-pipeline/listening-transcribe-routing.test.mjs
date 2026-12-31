import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { extractDocxDocumentParagraphs } from '../../server/paper-canonical/docxSourceAdapter.mjs'
import { digestJson, sha256, stableStringify } from '../../shared/paper-canonical/stable.mjs'
import { buildRecordingReviewPack } from './listening-owner-review-pack.mjs'
import { adjudicate } from './listening-transcript-check.mjs'
import { appleSource, withWork } from './listening-transcript-check-engines.mjs'
import { mergeReadings, recordingReviewCuts } from './recording-transcript.mjs'

const put = (file, value) => writeFileSync(file, JSON.stringify(value))
const read = file => JSON.parse(readFileSync(file, 'utf8'))
const heard = 'Please bring three tickets today.'
const printed = 'Please bring four tickets today.'

test('both transcript entry points send Transcribe multipart fields and isolate prior cache entries', async t => {
  await withWork(async work => {
    const paperDir = path.join(work, 'paper')
    const audioDir = path.join(paperDir, 'materialization/listening-audio')
    const audio = path.join(audioDir, 'playback.mp3')
    const transcribeHome = path.join(work, 'home')
    const settingsDir = path.join(transcribeHome, '.config/openai')
    const runner = path.join(transcribeHome, '.cache/eqbank/asr-trial/fluid-runner/.build/release/ASRTrial')
    mkdirSync(audioDir, { recursive: true })
    mkdirSync(settingsDir, { recursive: true })
    mkdirSync(path.dirname(runner), { recursive: true })
    writeFileSync(runner, 'fixture for cache hashing only')
    writeFileSync(path.join(settingsDir, 'speech-to-text.env'),
      'OPENAI_BASE_URL=https://api.openai.com/v1\nOPENAI_API_KEY=fixture-only\n')
    execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2', audio])
    const audioSha256 = sha256(readFileSync(audio))
    const paperId = 'paper-mock-transcribe-routing'
    const durationSeconds = 20
    const subject = { paperId, playbackAudioSha256: audioSha256, durationSeconds }
    const questionGroups = [[1], [2], [3], [4], [5], [6, 7], [8, 9, 10], [11, 12, 13], [14, 15, 16, 17], [18, 19, 20]]
    const groups = questionGroups.map((questionNumbers, i) => {
      const playback = { startSeconds: i * 2, endSeconds: i * 2 + 1.8 }
      return { segmentId: `listening-text-${i + 1}`, questionNumbers, decision: 'usable', playback, occurrences: [playback] }
    })
    const review = { schemaVersion: 'listening-review-v1', subject, groups }
    const cutsPath = path.join(work, 'cuts.json')
    const transcriptPath = path.join(work, 'printed.json')
    put(cutsPath, review)
    put(transcriptPath, groups.map(({ segmentId }) => ({ segmentId, text: printed })))
    const manifestPath = path.join(paperDir, 'universal-source-manifest.json')
    put(manifestPath, { paperId, documents: [] })
    put(path.join(audioDir, 'segments-v1.json'), subject)

    const recordingGroups = recordingReviewCuts(review, paperId, audioSha256, durationSeconds)
    const checkGroups = recordingGroups.map(({ key, occurrence }, i) => ({ key, segmentId: groups[i].segmentId, occurrence }))
    const words = text => text.split(' ').map((text, i) => ({ text, start: i * 0.3, end: i * 0.3 + 0.2 }))
    const engines = {
      apple: Object.fromEntries(recordingGroups.map(({ key }, i) => [key, words(i ? printed : 'Please bring two tickets today.')])),
      'parakeet-v2': Object.fromEntries(recordingGroups.map(({ key }, i) => [key, words(i ? printed : heard)])),
    }
    const attemptInput = groups => ({ audioSha256, groups,
      apple: sha256(readFileSync(appleSource)), parakeet: sha256(readFileSync(runner)) })
    const attemptId = groups => digestJson(attemptInput(groups)).slice(7)
    const checkOutput = path.join(work, 'check')
    const recordingOutput = path.join(work, 'recording')
    mkdirSync(recordingOutput)

    const fetchLog = path.join(work, 'fetch.log')
    writeFileSync(fetchLog, '')
    const mockFetch = `import assert from 'node:assert/strict'
import { appendFileSync } from 'node:fs'
globalThis.fetch = async (url, { method, body }) => {
  assert.equal(url, 'https://api.openai.com/v1/audio/transcriptions')
  assert.equal(method, 'POST')
  assert.equal(body.get('model'), 'gpt-transcribe')
  assert.deepEqual(body.getAll('languages[]'), ['en'])
  assert.equal(body.has('language'), false)
  assert.equal(body.has('languages'), false)
  assert.equal(body.get('response_format'), 'json')
  assert.equal(body.get('file').type, 'audio/mpeg')
  assert.ok(body.get('file').size > 0)
  appendFileSync(${JSON.stringify(fetchLog)}, 'request\\n')
  return Response.json({ text: ${JSON.stringify(heard)}, languages: [{ code: 'en' }] })
}`
    const run = (args, preload = mockFetch) => execFileSync(process.execPath, ['--import', `data:text/javascript,${encodeURIComponent(preload)}`, ...args],
      { env: { ...process.env, EQB_TRANSCRIPT_ENGINES: 'apple', HOME: transcribeHome, USERPROFILE: transcribeHome }, stdio: 'pipe', timeout: 15_000 })

    const recordingModule = new URL('./recording-transcript.mjs', import.meta.url)
    const checkScript = fileURLToPath(new URL('./listening-transcript-check.mjs', import.meta.url))
    const entryPoints = [
      {
        cache: path.join(audioDir, 'recording-transcript', attemptId(recordingGroups)),
        probe: remote => mergeReadings(recordingGroups[0], engines, remote),
        args: ['--input-type=module', '--eval',
          `import { stageRecordingTranscript } from ${JSON.stringify(recordingModule.href)}
await stageRecordingTranscript(...process.argv.slice(1))`, paperDir, cutsPath, recordingOutput],
        evidence: () => read(path.join(recordingOutput, 'recording-transcript-request.json')).groups[0].disagreements[0],
      },
      {
        cache: path.join(checkOutput, attemptId(checkGroups)),
        probe: remote => adjudicate(checkGroups[0], printed, engines, remote, audioSha256),
        args: [checkScript, audio, cutsPath, transcriptPath, checkOutput],
        evidence: () => read(path.join(checkOutput, 'listening-edits.json')).listeningEdits[0].evidence,
      },
    ]
    for (const [i, entry] of entryPoints.entries()) {
      mkdirSync(entry.cache, { recursive: true })
      put(path.join(entry.cache, 'apple.json'), engines.apple)
      put(path.join(entry.cache, 'parakeet-v2.json'), engines['parakeet-v2'])
      const ranges = []
      await entry.probe(range => { ranges.push(range); return { text: heard } })
      assert.equal(ranges.length, 1)
      const { startSeconds, endSeconds } = ranges[0]
      const suffix = `${startSeconds}-${endSeconds}.json`
      const historical = ['whisper-1', 'gpt-transcribe'].map(model => path.join(entry.cache, `${model}-${suffix}`))
      for (const file of historical) put(file, { text: 'Historical response' })

      run(entry.args)
      assert.equal(readFileSync(fetchLog, 'utf8'), 'request\n'.repeat(i + 1))
      assert.equal(entry.evidence()['gpt-transcribe'], i ? heard.slice(0, -1) : heard)
      assert.equal(Object.hasOwn(entry.evidence(), 'whisper'), false)
      assert.deepEqual(read(path.join(entry.cache, `gpt-transcribe-languages-en-${suffix}`)), { text: heard })
      for (const file of historical) assert.deepEqual(read(file), { text: 'Historical response' })
      run(entry.args)
      assert.equal(readFileSync(fetchLog, 'utf8'), 'request\n'.repeat(i + 1))
    }

    const [recording] = entryPoints
    const request = read(path.join(recordingOutput, 'recording-transcript-request.json'))
    const evidence = recording.evidence()
    const pack = buildRecordingReviewPack({
      output: path.join(work, 'pack'), paperDir, paperId, audioSha256,
      blocked: [{ ...request.groups[0], reason: 'Fixture review',
        disagreements: [{ apple: 'two', parakeet: 'three', whisper: 'Historical response' }, evidence] }],
    })
    assert.match(pack.segments[0].sourceText, /历史第三路（模型未记录）: Historical response/u)
    assert.match(pack.segments[0].sourceText, /gpt-transcribe: Please bring three tickets today\./u)
    assert.doesNotMatch(pack.segments[0].sourceText, /gpt-transcribe: Historical response/u)

    const evidencePath = path.join(recording.cache, 'evidence.json')
    const evidenceBytes = stableStringify(attemptInput(recordingGroups))
    put(path.join(recordingOutput, 'recording-transcript-decisions.json'), { requestDigest: request.requestDigest,
      groups: request.groups.map(({ segmentId }) => ({ segmentId, decision: 'confirmed', reason: 'Fixture confirmation' })) })
    mkdirSync(path.join(paperDir, 'source'))
    await t.test('recording evidence can be retried after a partial ENOSPC write', () => {
      const manifestBefore = readFileSync(manifestPath, 'utf8')
      const cacheBefore = readdirSync(recording.cache).sort()
      const failEvidenceWrite = `${mockFetch}
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
const writeFile = fs.writeFileSync
fs.writeFileSync = (file, data, options) => {
  if (data !== ${JSON.stringify(evidenceBytes)}) return writeFile(file, data, options)
  writeFile(file, data.slice(0, 12), options)
  throw Object.assign(new Error('Injected ENOSPC during evidence write'), { code: 'ENOSPC' })
}
syncBuiltinESMExports()`
      assert.throws(() => run(recording.args, failEvidenceWrite), error =>
        /Injected ENOSPC during evidence write/u.test(error.stderr.toString()))
      assert.equal(existsSync(evidencePath), false, 'partial bytes must not appear at the sealed path')
      assert.deepEqual(readdirSync(recording.cache).sort(), cacheBefore)
      assert.equal(readFileSync(manifestPath, 'utf8'), manifestBefore)

      run(recording.args)
      assert.equal(readFileSync(evidencePath, 'utf8'), evidenceBytes)
      assert.equal(read(path.join(recordingOutput, 'recording-transcript-request.json')).requestDigest, request.requestDigest)
      assert.equal(read(manifestPath).documents[0].documentId, 'recording-transcript')
    })

    utimesSync(evidencePath, 946684800, 946684800)
    const priorEvidenceMtime = statSync(evidencePath).mtimeMs
    run(recording.args)
    assert.equal(readFileSync(fetchLog, 'utf8'), 'request\nrequest\n')
    assert.equal(readFileSync(evidencePath, 'utf8'), evidenceBytes)
    assert.equal(statSync(evidencePath).mtimeMs, priorEvidenceMtime)
    const [sealed] = read(manifestPath).documents
    const paragraphs = extractDocxDocumentParagraphs(readFileSync(path.join(paperDir, sealed.path)))
    assert.match(paragraphs[3].text, /gpt-transcribe/u)

    const otherEvidence = stableStringify({ ...attemptInput(recordingGroups), audioSha256: sha256('other audio') })
    writeFileSync(evidencePath, otherEvidence)
    assert.throws(() => run(recording.args), error =>
      /已封存的录音转写证据已变化/u.test(error.stderr.toString()))
    assert.equal(readFileSync(evidencePath, 'utf8'), otherEvidence)
  })
})
