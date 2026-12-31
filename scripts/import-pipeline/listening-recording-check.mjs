#!/usr/bin/env node
// Compares a paper's effective listening transcript with its recording and writes the record
// listening-recording-check-v1.json (BUB-687). Rules: lib-listening-recording-check.mjs.
//
//   node scripts/import-pipeline/listening-recording-check.mjs <paperDir> --work DIR
//     [--segments listening-text-5,…] [--readings DIR] [--output FILE]
//
// --work      engine cache, the reasons file and the list of open places (never inside the paper)
// --segments  only these materials; a record that covers part of a paper is allowed for old papers
// --readings  a cache of listening-transcript-check.mjs for the same recording and cuts
// --output    write the record here instead of into the paper (a sealed copy stays as it is)
//
// Open places are written to <work>/recording-check-open.json. Either correct the transcript, or
// write why it stays in <work>/recording-check-reasons.json: { "reasons": { "<key>": "<中文理由>" } }.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { loadNck1ReviewSource } from '../../server/import-review/revisionProjection.mjs'
import { LISTENING_RECORDING_CHECK_FILE, RECORDING_CHECK_SCHEMA } from '../../server/paper-import/listeningRecordingCheckFile.mjs'
import { digestJson } from '../../shared/paper-canonical/stable.mjs'
import { LISTENING_RULE_EVIDENCE_VERSION } from '../../shared/paper-canonical/listeningRuleEvidence.mjs'
import { describeDifference, isOpen, judgeSegment, materialQuestions, playbackCuts, recordingCheckIssues, requiredGroups, sha256, spokenText,
  readRecordingCheck, timedSegments, transcriptSha256, untimedSentences, wantsOtherReading } from './lib-listening-recording-check.mjs'
import { LISTENING_SPEAKERS, medianPitchHz, sentencesFromRuns } from './lib-listening-speakers.mjs'
import { timedReading, units } from './listening-transcript-check-alignment.mjs'
import { engineFingerprint, localEngines, withWork } from './listening-transcript-check-engines.mjs'

export const REASONS_FILE = 'recording-check-reasons.json'
export const OPEN_FILE = 'recording-check-open.json'
const ENGINE_FILES = { 'parakeet-v2': 'parakeet-v2-onnx.json', 'whisper-turbo': 'whisper-turbo.json' }
const readJson = file => JSON.parse(readFileSync(file, 'utf8'))
const writeJson = (file, value) => writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`)
// Enough of the text on both sides to tell what is between; short, since engines drop words in long clips.
const GAP_CONTEXT = 7
const round = value => Math.round(value * 1000) / 1000

/** The readings inside one cut, from the marks the cut rule kept; one range when it cannot tell. */
export function readingRanges(group, notes) {
  const outer = { startSeconds: group.playback.startSeconds, endSeconds: group.playback.endSeconds }
  const occurrences = (group.occurrences ?? []).filter(item => item.startSeconds >= outer.startSeconds && item.endSeconds <= outer.endSeconds)
  if (occurrences.length > 1) return occurrences.map(({ startSeconds, endSeconds }) => ({ startSeconds, endSeconds }))
  const { heads = [], tails = [] } = notes?.anchorEvidence ?? {}
  if (tails.length < 2 || heads.length !== tails.length) return [outer]
  const ranges = tails.map((tail, i) => ({ startSeconds: i ? Math.max(tails[i - 1].endSeconds + 0.15, heads[i].startSeconds - 0.4) : outer.startSeconds,
    endSeconds: i === tails.length - 1 ? outer.endSeconds : tail.endSeconds + 0.15 }))
  return ranges.every((range, i) => range.endSeconds > range.startSeconds && (!i || range.startSeconds >= ranges[i - 1].endSeconds)) ? ranges : [outer]
}

function cutNotes(paperDir, review) {
  for (const item of review.evidence ?? []) {
    if (item.kind !== 'review_notes' || !/-rule\.json$/u.test(item.path) || !existsSync(path.join(paperDir, item.path))) continue
    const value = readJson(path.join(paperDir, item.path))
    if (value.schemaVersion === LISTENING_RULE_EVIDENCE_VERSION) return value.groups
  }
  return []
}

const asRuns = (words, from) => words.map(({ text, start, end }) => [text, round(from + start), round(from + end)])

// A cut that holds both readings without marking them (old ones) becomes two passes.
export function splitRepeats(reading, group) {
  const runs = reading.words.map(([text, start, end]) => ({ text, start, end }))
  const { words } = timedReading(runs, units(spokenText(group)))
  const last = words.at(-1)?.endSeconds
  const rest = last === undefined ? [] : reading.words.filter(([, start]) => start >= last)
  if (!rest.length || rest.length < reading.words.length * 0.35) return [reading]
  return [{ ...reading, words: reading.words.filter(([, start]) => start < last) }, { ...reading, pass: reading.pass + 1, words: rest }]
}

// Engine output of the same recording kept by an earlier step, as [{ engine, startSeconds, endSeconds, words }].
function cachedReadings(directory, { audioSha256, fingerprint }) {
  if (!existsSync(directory)) return []
  return readdirSync(directory).flatMap(name => {
    const dir = path.join(directory, name)
    const evidence = path.join(dir, 'evidence.json')
    if (!existsSync(evidence)) return []
    const input = readJson(evidence)
    if (input.audioSha256 !== audioSha256 || Object.entries(fingerprint).some(([key, value]) => input[key] !== value)) return []
    return readingsIn(dir, input.groups)
  })
}
function readingsIn(dir, groups) {
  return Object.entries(ENGINE_FILES).filter(([, file]) => existsSync(path.join(dir, file))).flatMap(([engine, file]) => {
    const results = readJson(path.join(dir, file))
    return groups.filter(({ key }) => results[key]).map(({ key, occurrence }) => ({ engine, startSeconds: occurrence.startSeconds,
      endSeconds: occurrence.endSeconds, words: asRuns(results[key], occurrence.startSeconds) }))
  })
}

/** A kept clip that reaches a breath beyond the wanted range holds the same words; one that stops short may lack the last. */
export const holds = (clip, range) => clip.startSeconds >= range.startSeconds - 1.5 && clip.startSeconds <= range.startSeconds + 0.1
  && clip.endSeconds >= range.endSeconds - 0.1 && clip.endSeconds <= range.endSeconds + 1.5

async function listen({ audio, audioSha256, fingerprint, work, wanted }) {
  const groups = wanted.map(({ key, range }) => ({ key, occurrence: range }))
  const input = { audioSha256, groups, ...fingerprint }
  const dir = path.join(work, 'recording-check', digestJson(input).slice(7))
  mkdirSync(dir, { recursive: true })
  await withWork((scratch, env) => localEngines(audio, groups, dir, scratch, env))
  writeJson(path.join(dir, 'evidence.json'), input)
}

function pitchSamples(audio) {
  const bytes = execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-i', audio, '-ac', '1',
    '-ar', String(LISTENING_SPEAKERS.sampleRate), '-f', 's16le', '-'], { maxBuffer: 1 << 30 })
  const samples = new Float32Array(bytes.length >> 1)
  for (let i = 0; i < samples.length; i++) samples[i] = bytes.readInt16LE(2 * i) / 32768
  return samples
}

// Louder than -45 dB for a tenth of a second is somebody speaking.
export function silenceIn(read) {
  let samples = null
  return ({ startSeconds, endSeconds }) => {
    samples ??= read()
    const rate = LISTENING_SPEAKERS.sampleRate, size = Math.round(rate / 10)
    for (let from = Math.max(0, Math.round(startSeconds * rate)); from + size <= Math.min(samples.length, endSeconds * rate); from += size) {
      let sum = 0
      for (let i = from; i < from + size; i++) sum += samples[i] ** 2
      if (Math.sqrt(sum / size) > 10 ** (-45 / 20)) return false
    }
    return true
  }
}

function readReasons(work) {
  const file = path.join(work, REASONS_FILE)
  if (!existsSync(file)) return new Map()
  const { reasons } = readJson(file)
  if (!reasons || typeof reasons !== 'object' || Object.values(reasons).some(value => typeof value !== 'string')) {
    throw new Error(`${file} 须为 { "reasons": { "<key>": "<中文理由>" } }`)
  }
  return new Map(Object.entries(reasons).filter(([, reason]) => reason.trim()))
}

/**
 * Compares (again) and writes the record. Readings already in the record are kept while the recording
 * is the same one, so an edited transcript costs no listening; a material whose cut moved is heard again
 * unless the kept words still settle it. A second reading is heard only when the first leaves
 * something open; what lies between two readings always is, with the end of one and the start of the next.
 * @param timedIds the materials whose sentence times are asked for as well (timedSegments); all of them by default
 * @param cuts a listening review with cuts, before the paper has its own (after-proofread); only the first
 *   reading is compared then, which the cut step already heard
 * @returns { record, open, reminders }
 */
export async function checkAgainstRecording({ paperDir, work, segmentIds = null, timedIds = segmentIds, cuts = null, readingsDir = null, output = null, log = () => {} }) {
  const { materialization } = loadNck1ReviewSource(paperDir)
  const review = cuts ?? readJson(path.join(paperDir, 'listening-review-v1.json'))
  const audio = path.join(paperDir, 'materialization/listening-audio/playback.mp3')
  const audioSha256 = sha256(readFileSync(audio))
  if (review.subject?.playbackAudioSha256 !== audioSha256) throw new Error('播放录音和听力切点不是同一条录音')
  mkdirSync(work, { recursive: true })
  const ownFile = path.join(paperDir, LISTENING_RECORDING_CHECK_FILE)
  const target = output ?? ownFile
  const stored = [target, ownFile].filter((file, i, list) => existsSync(file) && list.indexOf(file) === i).map(readJson)
    .find(record => record.schemaVersion === RECORDING_CHECK_SCHEMA && record.paperId === materialization.paperId && record.audioSha256 === audioSha256)
  const kept = new Map((stored?.segments ?? []).map(segment => [segment.segmentId, segment]))
  const reasons = readReasons(work)
  const notes = cutNotes(paperDir, review)
  const cutOf = playbackCuts(review)
  const missing = (segmentIds ?? []).filter(id => !cutOf.has(id))
  if (missing.length) throw new Error(`这几段没有可用的切点：${missing.join('、')}`)
  const usable = review.groups.filter(({ segmentId }) => cutOf.has(segmentId))
  const jobs = materialization.listening.transcript.filter(({ segmentId }) => cutOf.has(segmentId) && (!segmentIds || segmentIds.includes(segmentId))).map(group => {
    const cut = cutOf.get(group.segmentId)
    const own = kept.get(group.segmentId)
    // Kept words say nothing about recording the old cut left out.
    const covered = own?.cut.startSeconds <= cut.startSeconds && own.cut.endSeconds >= cut.endSeconds
    const inCut = (covered ? own : null)?.readings.filter(({ startSeconds, endSeconds }) => startSeconds >= cut.startSeconds - 1 && endSeconds <= cut.endSeconds + 1)
      .map(reading => ({ ...reading, words: reading.words.filter(([, start, end]) => end > cut.startSeconds && start < cut.endSeconds) })) ?? []
    const heardThisCut = own?.cut.startSeconds === cut.startSeconds && own.cut.endSeconds === cut.endSeconds
    const ranges = readingRanges(usable.find(({ segmentId }) => segmentId === group.segmentId), notes.find(({ segmentId }) => segmentId === group.segmentId))
    // Kept words of the first reading alone (after-proofread) say nothing of the rest of the cut.
    const whole = ranges.length < 2 && inCut.some(({ pass, endSeconds }) => pass && endSeconds >= cut.endSeconds - 1)
    const complete = inCut.some(({ pass }) => pass === 1) && (cuts || whole || inCut.some(({ between }) => between))
    return { group, cut, heardThisCut, ranges, readings: complete ? inCut : [], voices: complete ? own.voices : null,
      reasons: new Map([...(own?.differences ?? []).filter(item => item.reason).map(item => [item.key, item.reason]), ...reasons]),
      questions: materialQuestions(materialization, group) }
  })
  const judge = job => { job.differences = job.readings.length ? judgeSegment(job.group, job, job.questions, job.reasons) : null }
  jobs.forEach(judge)
  const settled = job => job.differences && !job.differences.some(wantsOtherReading)

  let fingerprint = null
  const engines = async () => fingerprint ??= Object.fromEntries(Object.entries(await engineFingerprint()).map(([name, bytes]) => [name, sha256(bytes)]))
  // The kept or new clips of both engines for each { job, range }.
  const clipsOf = async (list, what) => {
    if (!list.length) return []
    const identity = { audioSha256, fingerprint: await engines() }
    const known = () => [path.join(path.dirname(audio), 'recording-transcript'), path.join(work, 'recording-check')].flatMap(dir => cachedReadings(dir, identity))
      .concat(readingsDir ? readingsIn(readingsDir, usable.map((group, index) => ({ key: String(index + 1).padStart(2, '0'), occurrence: group.playback }))) : [])
    const find = (all, range) => Object.keys(ENGINE_FILES).map(engine => all.find(reading => reading.engine === engine && holds(reading, range)))
    const before = known()
    const wanted = list.filter(({ range }) => find(before, range).some(reading => !reading)).map(({ job, range }, i) => ({ key: `${job.group.segmentId}-${i}`, range }))
    if (wanted.length) {
      log(`听录音：${what} ${wanted.length} 段，两套识别…`)
      await listen({ audio, work, wanted, ...identity })
    }
    const all = known()
    return list.map(({ job, range }) => ({ job, clips: find(all, range).map(({ engine, startSeconds, endSeconds, words }) => ({ engine, startSeconds, endSeconds, words })) }))
  }
  const hear = async (list, pass) => {
    const again = []
    for (const { job, clips } of await clipsOf(list.map(job => ({ job, range: job.ranges[pass - 1] })), `第 ${pass} 遍`)) {
      const heard = clips.map(clip => ({ engine: clip.engine, pass, ...clip }))
      const parts = job.ranges.length === 1 ? heard.map(reading => splitRepeats(reading, job.group)) : heard.map(reading => [reading])
      const both = parts.find(({ length }) => length > 1)
      if (both && parts.some(({ length }) => length === 1)) {
        // An engine lost its way in a long clip that holds both readings: hear them one at a time.
        const start = both[1].words[0][1] - 0.4
        job.ranges = [{ startSeconds: job.cut.startSeconds, endSeconds: start }, { startSeconds: start, endSeconds: job.cut.endSeconds }]
        again.push(job)
        continue
      }
      job.readings = [...job.readings.filter(reading => reading.between || reading.pass < pass), ...parts.flat()]
      job.voices = pass === 1 ? null : job.voices
      judge(job)
    }
    if (again.length) await hear(again, pass)
  }
  // The same recording and cut say the same thing again; only the transcript can be what changed.
  await hear(jobs.filter(job => !job.readings.length || (!settled(job) && !job.heardThisCut)), 1)
  if (jobs.some(job => !job.voices)) {
    const samples = pitchSamples(audio)
    for (const job of jobs.filter(item => !item.voices)) {
      const first = job.readings.find(reading => reading.engine === 'parakeet-v2' && reading.pass === 1)
      job.voices = sentencesFromRuns(first.words.map(([text, start, end]) => ({ text, start, end }))).map(sentence => {
        const hz = medianPitchHz(samples, sentence.startSeconds, sentence.endSeconds)
        return [sentence.startSeconds, sentence.endSeconds, hz && Math.round(hz)]
      })
      judge(job)
    }
  }

  for (let pass = 2; pass <= 3; pass++) await hear(jobs.filter(job => !settled(job) && job.ranges.length >= pass && !job.readings.some(reading => reading.pass === pass)), pass)
  // Speech between two readings belongs to neither of them.
  const gaps = cuts ? [] : jobs.filter(job => !job.readings.some(({ between }) => between)).flatMap(job => {
    const second = job.ranges.length === 1 && job.readings.find(({ pass }) => pass === 2)?.words[0]
    const pairs = second ? [[second[1], second[1]]] : job.ranges.slice(1).map((range, i) => [job.ranges[i].endSeconds, range.startSeconds])
    return pairs.map(([from, to], i) => ({ job, between: i + 1, range: { startSeconds: Math.max(job.cut.startSeconds, Math.min(from, to) - GAP_CONTEXT), endSeconds: Math.min(job.cut.endSeconds, to + GAP_CONTEXT) } }))
  })
  for (const [i, { job, clips }] of (await clipsOf(gaps, '两遍之间')).entries()) job.readings.push(...clips.map(clip => ({ engine: clip.engine, between: gaps[i].between, ...clip })))
  jobs.forEach(judge)
  // Other cuts than the paper's own have no sentence times.
  const untimed = cuts || !jobs.length ? new Map() : untimedSentences(paperDir, materialization, jobs.map(({ group }) => group.segmentId).filter(id => !timedIds || timedIds.includes(id)),
    new Map(jobs.flatMap(({ reasons: given }) => [...given])), silenceIn(() => pitchSamples(audio)))
  for (const job of jobs) job.differences.push(...untimed.get(job.group.segmentId) ?? [])

  const segments = new Map(segmentIds ? kept : [])
  for (const { group, cut, readings, voices, differences } of jobs) {
    segments.set(group.segmentId, { segmentId: group.segmentId, questionNumbers: group.questionNumbers, transcriptSha256: transcriptSha256(group), cut, readings, voices, differences })
  }
  const record = { schemaVersion: RECORDING_CHECK_SCHEMA, paperId: materialization.paperId, audioSha256, timebase: 'playback_seconds',
    engines: fingerprint ?? stored.engines, checkedAt: new Date().toISOString(),
    segments: materialization.listening.transcript.map(({ segmentId }) => segments.get(segmentId)).filter(Boolean) }
  const same = stored && existsSync(target) && digestJson({ ...stored, checkedAt: null, engines: null }) === digestJson({ ...record, checkedAt: null, engines: null })
  if (!same) writeFileSync(target, `${JSON.stringify(record)}\n`)
  const all = jobs.flatMap(job => job.differences)
  const open = all.filter(isOpen)
  writeJson(path.join(work, OPEN_FILE), { paperId: record.paperId, reasonsFile: REASONS_FILE, open })
  return { record: same ? stored : record, open, reminders: all.filter(item => !item.reason && !isOpen(item)) }
}

/**
 * Brings the record up to date for what this version has to have checked, and says what is still open.
 * @param base the sealed revision being repaired (hydratedEvidenceBase), null for a new paper
 */
export async function refreshRecordingCheck({ paperDir, work, base = null, log }) {
  const { materialization } = loadNck1ReviewSource(paperDir)
  const scope = requiredGroups(paperDir, materialization, base)
  const { required } = scope
  if (!required.length) return { checked: [], open: [], reminders: [] }
  const segmentIds = required.map(({ segmentId }) => segmentId)
  return { checked: segmentIds, ...await checkAgainstRecording({ paperDir, work, segmentIds, timedIds: timedSegments(scope, readRecordingCheck(paperDir)), log }) }
}

/** The stop every upload passes (review.mjs prepareReviewPush). */
export function assertRecordingChecked(paperDir, loaded, base) {
  if (loaded.analyzedPackage) return
  const issues = recordingCheckIssues(paperDir, loaded.materialization, { base })
  if (!issues.length) return
  throw Object.assign(new Error(`听力原文没有对过录音，不能送审：\n${issues.map(({ message }) => `- ${message}`).join('\n')}\n`
    + `新卷重跑 fast-import.mjs finish；返修跑 listening-recording-check.mjs <卷目录> --work <目录>${base ? ' --segments <上面的段>' : ''}`),
  { code: 'LISTENING_NOT_CHECKED_AGAINST_RECORDING', issues })
}

export function openMessage(open, work) {
  return `听力原文和录音有 ${open.length} 处对不上：\n${open.map(item => `- ${describeDifference(item)}`).join('\n')}\n`
    + `以录音为准改原文；听过确认原文没错的，在 ${path.join(work, REASONS_FILE)} 写 { "reasons": { "<方括号里的 key>": "<中文理由>" } }。`
    + '写着「先扣着」的人名，Owner 没点过头的卷别自己改，也别写原因；只扣名字，同一处别的词照录音改。题目没印、读音又不同的人名，原文先不动，列给 Owner 听。听不清的不要写原因，走听核停单给 Owner。\n说话人整段标反的，对调 W 和 M；大范围对不上的，先查切点，写原因也不放行。'
}

async function main() {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { work: { type: 'string' }, segments: { type: 'string' }, readings: { type: 'string' }, output: { type: 'string' } } })
  if (positionals.length !== 1 || !values.work) throw new Error('用法：listening-recording-check.mjs <paperDir> --work DIR [--segments a,b] [--readings DIR] [--output FILE]')
  const work = path.resolve(values.work)
  const { record, open, reminders } = await checkAgainstRecording({ paperDir: path.resolve(positionals[0]), work, segmentIds: values.segments?.split(',').filter(Boolean) ?? null,
    readingsDir: values.readings && path.resolve(values.readings), output: values.output && path.resolve(values.output), log: line => console.error(line) })
  for (const item of reminders) console.error(`提醒（不拦）：${describeDifference(item)}`)
  if (open.length) console.error(openMessage(open, work))
  console.log(JSON.stringify({ paperId: record.paperId, segments: record.segments.length, open: open.length, reminders: reminders.length,
    reasons: record.segments.flatMap(({ differences }) => differences).filter(({ reason }) => reason).length }))
  if (open.length) process.exitCode = 2
}

if (import.meta.main) main().catch(error => { console.error(error.message); process.exitCode = 1 })
