// Stands in for the Python of the speech engines. It is started with the command line the import really uses.
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { sha256 } from '../../../shared/paper-canonical/stable.mjs'
import { hear, recordedSeconds, segments } from './recording.mjs'

let args = process.argv.slice(2)
// asr-slot.py <python> <script> …: one engine at a time. There is no engine to wait for.
if (path.basename(args[0]) === 'asr-slot.py') args = args.slice(2)
const [script, ...rest] = args
const json = value => `${JSON.stringify(value, null, 2)}\n`

const programs = {
  'transcribe-listening-parakeet.py'(audio, out) {
    const attempt = 'attempt-synthetic', evidence = path.join(out, attempt, 'evidence.json')
    mkdirSync(path.dirname(evidence), { recursive: true })
    const audioSha256 = sha256(readFileSync(audio)), endSeconds = recordedSeconds(audio)
    writeFileSync(evidence, json({ attempt, engine: { name: 'Parakeet TDT/onnx-asr', model: 'synthetic', modelVersion: 'synthetic', requestedLocale: 'en', actualLocale: 'en', computeType: 'int8', apiOptions: {} },
      platform: { system: os.platform(), architecture: os.arch() }, adapterSha256: { python: sha256(readFileSync(script)) }, audioSha256,
      pcm: { sampleRate: 16000, channels: 1, encoding: 'signed_16_bit_little_endian', cropOffsetSeconds: 0, sha256: audioSha256 }, startSeconds: 0, endSeconds,
      result: { segments: segments(hear(audio)).map(words => ({ text: words.map(({ text }) => text).join(' '), start: words[0].start, end: words.at(-1).end,
        runs: words.map(word => ({ ...word, confidence: -1, timing: 'tdt_token_duration' })) })) } }))
    writeFileSync(path.join(out, 'completed.json'), json({ evidence, attempt, error: null, audioSha256 }))
  },
  'transcribe-listening-clips.py'(flag, engine, clips, out) {
    writeFileSync(out, json(Object.fromEntries(readdirSync(clips).filter(file => file.endsWith('.wav')).map(file => [path.basename(file, '.wav'), hear(path.join(clips, file))]))))
  },
  // Hears one link in every sentence: its first two words. The rules that find them have their own checks.
  'label.py'(...flags) {
    const option = name => flags[flags.indexOf(name) + 1]
    const analysis = JSON.parse(readFileSync(option('--analysis'), 'utf8'))
    const segments = {}, sentences = {}
    for (const [segmentId, { sentences: spoken = [] }] of Object.entries(analysis.materials)) for (const { id, en, passes = [] } of spoken) {
      if (!passes.length) continue
      const [{ start, end }] = passes
      const linked = /[A-Za-z]+ [A-Za-z]+/u.exec(en)
      sentences[id] = { segmentId, binding: { textSha256: createHash('sha256').update(en).digest('hex').slice(0, 16), start, end },
        marks: linked ? [{ type: 'link', from: linked.index, to: linked.index + linked[0].length, heard: 'lɪŋk', at: [start, end] }] : [] }
      segments[segmentId] ??= { accent: 'us', accentBasis: 'segment', codaR: [6, 6], sentenceIds: [], counts: { link: { A: 0, B: 0 } } }
      segments[segmentId].sentenceIds.push(id)
      segments[segmentId].counts.link.A += Number(Boolean(linked))
    }
    const marks = Object.values(sentences).reduce((sum, { marks }) => sum + marks.length, 0)
    writeFileSync(option('--out'), JSON.stringify({ schemaVersion: 'listening-connected-speech-v1', paperId: option('--paper-id'), audioSha256: createHash('sha256').update(readFileSync(option('--audio'))).digest('hex'),
      labelVersion: 'cs-rules-2+synthetic', ruleVersion: 'cs-rules-2', models: {}, generatedAt: new Date().toISOString(), segments, sentences, counts: { link: { A: marks, B: 0 } } }))
    console.log(JSON.stringify({ paperId: option('--paper-id'), labelVersion: 'cs-rules-2+synthetic', segments: Object.keys(segments).length, reusedSegments: 0, sentences: Object.keys(sentences).length, marks, seconds: 0 }))
  },
}
const program = programs[path.basename(script)]
if (!program) throw new Error(`检查里没有这个识别程序的替身：${script}`)
program(...rest)
