import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { digestJson, sha256, stableStringify } from '../../shared/paper-canonical/stable.mjs'
import { LISTENING_REVIEW_VERSION, LISTENING_RULE_EVIDENCE_VERSION } from '../../shared/paper-canonical/listeningRuleEvidence.mjs'
import { RECORDING_TRANSCRIPT_ID, RECORDING_TRANSCRIPT_TITLE } from '../../server/paper-import/nck1DocxMaterializationProducer.mjs'
import { engineFingerprint, localEngines, REMOTE_TRANSCRIBE_MODEL, remoteEngine, SECOND_ENGINE, withWork } from './listening-transcript-check-engines.mjs'
import { align, timedReading, units } from './listening-transcript-check-alignment.mjs'
import { withPaperWriterLock } from './nck1-docx-materialize.mjs'
import { LISTENING_SPEAKERS, speakerDraft } from './lib-listening-speakers.mjs'

export function recordingCuts(cuts, paperId, audioSha256, duration) {
  const groups = cuts?.groups
  if (cuts?.paperId !== paperId || cuts.playbackAudioSha256 !== audioSha256 || !Number.isFinite(duration)
    || !Array.isArray(groups) || groups.length !== 10
    || groups.flatMap(g => g?.questionNumbers).join(',') !== Array.from({ length: 20 }, (_, i) => i + 1).join(',')
    || groups.some((group, i) => {
      const { startSeconds, endSeconds } = group?.playback || {}
      return group?.segmentId !== `listening-text-${i + 1}`
        || !Array.isArray(group.questionNumbers) || group.questionNumbers.some(n => !Number.isInteger(n))
        || group.questionNumbers.length < 1 || (i < 5 && group.questionNumbers.length !== 1)
        || !Number.isFinite(startSeconds) || !Number.isFinite(endSeconds) || startSeconds < 0
        || startSeconds < (groups[i - 1]?.playback?.endSeconds ?? 0) || endSeconds <= startSeconds || endSeconds > duration
    })) throw new Error('录音转写需要本卷播放音频 SHA-256 和十段有序切点，覆盖第 1–20 题')
  return groups.map(({ playback, questionNumbers }, i) => ({
    key: String(i + 1).padStart(2, '0'),
    occurrence: { startSeconds: playback.startSeconds, endSeconds: playback.endSeconds }, questionNumbers,
  }))
}

export function recordingReviewCuts(review, paperId, audioSha256, duration, ruleNotes) {
  if (!['listening-review-v1', LISTENING_REVIEW_VERSION].includes(review?.schemaVersion)
    || review.subject?.durationSeconds !== duration
    || !Array.isArray(review.groups)) {
    throw new Error('录音转写需要十段均可用的听力分段 review.json')
  }
  const unavailable = review.groups.filter(group => group?.decision !== 'usable'
      || !group.playback || !Array.isArray(group.occurrences) || !group.occurrences[0]
      || group.occurrences[0].startSeconds < group.playback?.startSeconds
      || group.occurrences[0].endSeconds > group.playback?.endSeconds)
  if (unavailable.length) {
    throw new Error(`录音转写需要十段均可用的听力分段 · ${unavailable.map(group => group?.segmentId ?? '未知段').join(', ')}`)
  }
  const groups = review.groups.map(group => {
    const first = group.occurrences[0]
    const notes = ruleNotes?.groups.find(item => item.segmentId === group.segmentId)
    const tails = notes?.anchorEvidence?.tails ?? []
    // The current rule reports one outer occurrence spanning all readings.
    // The first retained tail marks the end of the first complete reading.
    if (group.occurrences.length === 1 && tails.length > 1) {
      const end = tails[0].endSeconds
      if (!(end > first.startSeconds && end < tails[1].startSeconds && end < first.endSeconds)) {
        throw new Error(`单遍切点无法确认 · ${group.segmentId}`)
      }
      return { ...group, playback: { startSeconds: first.startSeconds, endSeconds: Math.min(end + 0.15, first.endSeconds) } }
    }
    if (group.occurrences.length === 1 && notes?.readingCountEvidence?.observedReadings > 1) {
      throw new Error(`单遍切点无法确认 · ${group.segmentId}`)
    }
    return { ...group, playback: first }
  })
  return recordingCuts({ ...review.subject, groups }, paperId, audioSha256, duration)
}

const quantityUnit = /^(?:cents?|dollars?|pounds?|euros?|yen|yuan|percent|degrees?|hours?|minutes?|seconds?|kilometers?|kilometres?|meters?|metres?|miles?|kilograms?|grams?)$/iu

function recordingUnits(text) {
  const words = units(text)
  const spans = [...text.matchAll(/(?<![\p{L}\p{N}])(?<prefix>(?:[−+-]\s*[\p{Sc}%‰‱°]?\s*|[\p{Sc}%‰‱°]\s*[−+-]?\s*)?)(?<number>\d+(?:[.,:]\s*\d+)*)(?:\s*(?<suffix>[\p{Sc}%‰‱°]))?/gu)]
  for (const { 0: raw, index: start, groups: { prefix, number, suffix = '' } } of spans.reverse()) {
    const end = start + raw.length
    const first = words.findIndex(word => word.end > start)
    if (first < 0 || words[first].start < start || words[first].end > end) continue
    const last = words.findIndex((word, index) => index > first && word.end > end)
    const count = (last < 0 ? words.length : last) - first
    const parts = prefix ? units(number) : words.slice(first, first + count)
    const token = prefix.replace(/\s+/gu, '').replace('−', '-') + parts.map(word => word.token).join(' ') + suffix
    words.splice(first, count, { token, start, end, quantity: true })
  }
  for (let index = words.length - 1; index > 0; index--) {
    const unit = words[index]
    if (!quantityUnit.test(unit.token)) continue
    let first = index
    while (first > 0 && (words[first - 1].quantity || words[first - 1].expressionType === 'cardinal')
      && /^\s*$/u.test(text.slice(words[first - 1].end, words[first].start))) first--
    if (first === index) continue
    words.splice(first, index - first + 1, { start: words[first].start, end: unit.end,
      token: words.slice(first, index + 1).map(word => word.token).join(' ') })
    index = first + 1
  }
  return words
}

export async function mergeReadings(group, engines, remote) {
  // The base reading supplies punctuation and casing: Apple on the historical macOS pair,
  // otherwise Parakeet (Whisper drops punctuation after its first 30-second window).
  const other = Object.keys(engines).find(name => name !== 'parakeet-v2')
  const base = other === 'apple' ? 'apple' : 'parakeet-v2'
  const alternate = base === 'apple' ? 'parakeet-v2' : other
  const evidenceKey = name => name === 'parakeet-v2' ? 'parakeet' : name
  const [apple, parakeet] = [engines[base], engines[alternate]]
    .map(engine => timedReading(engine[group.key] || [], [], recordingUnits))
  const exact = (a, b) => a.token === b.token
  const { changes } = align(apple.words, parakeet.words, exact)
  if (!apple.words.length || !parakeet.words.length) throw new Error(`本地转写缺段 · Text ${group.key}`)
  let text = apple.text
  const disagreements = []
  const tokens = value => JSON.stringify(recordingUnits(value).map(word => word.token))
  const excerpt = (reading, first, last) => first === last ? ''
    : reading.text.slice(reading.words[first].start, reading.words[last - 1].end)
  for (const site of changes.reverse()) {
    const { start, end, heardStart, heardEnd } = site
    const left = Math.max(0, start - 2), right = Math.min(apple.words.length, end + 2)
    const reference = apple.words.slice(left, right)
    const context = reference.concat(parakeet.words.slice(Math.max(0, heardStart - 2), heardEnd + 2))
    const origin = group.occurrence.startSeconds
    const range = { startSeconds: Math.max(origin, origin + Math.min(...context.map(w => w.startSeconds)) - 0.2),
      endSeconds: Math.min(group.occurrence.endSeconds, origin + Math.max(...context.map(w => w.endSeconds)) + 0.2) }
    const evidence = { ...range, [evidenceKey(base)]: excerpt(apple, start, end),
      [evidenceKey(alternate)]: excerpt(parakeet, heardStart, heardEnd), accepted: null }
    disagreements.unshift(evidence)
    if (range.endSeconds > range.startSeconds) {
      const answer = await remote(range)
      if (answer.unavailable) continue
      const clip = answer.text
      evidence[REMOTE_TRANSCRIBE_MODEL] = clip
      const heard = recordingUnits(clip)
      const { matches } = align(reference, heard, exact)
      const before = start === 0 ? 0 : matches.find(m => m.end === start - left)?.heardEnd
      const after = end === apple.words.length ? heard.length : matches.find(m => m.start === end - left)?.heardStart
      if (heard.length && Number.isInteger(before) && Number.isInteger(after) && after >= before) {
        const replacement = before === after ? '' : clip.slice(heard[before].start, heard[after - 1].end)
        const local = [evidence[evidenceKey(base)], evidence[evidenceKey(alternate)]].find(value => tokens(value) === tokens(replacement))
        if (local === undefined) continue
        evidence.accepted = local
        const from = apple.words[start]?.start ?? apple.words.at(-1).end
        const to = start === end ? from : apple.words[end - 1].end
        const inserted = from === to && local ? (start === apple.words.length ? ` ${local}` : `${local} `) : local
        text = text.slice(0, from) + inserted + text.slice(to)
        continue
      }
    }
  }
  return { text: normalizeRecordingTranscript(text), disagreements }
}

// Speaker turns ("W: …\nM: …") keep their line breaks; spacing inside a line is collapsed.
export function normalizeRecordingTranscript(text) {
  return String(text).split(/\n+/u).map(normalizeRecordingLine).filter(Boolean).join('\n')
}

function normalizeRecordingLine(text) {
  return text.replace(/\s+/gu, ' ').trim()
    .replace(/¢\s*(?=\d+(?:[.,]\d+)* cents?\b)/giu, '')
    .replace(/\$\s*(?=\d+(?:[.,]\d+)* dollars?\b)/giu, '')
    .replace(/£\s*(?=\d+(?:[.,]\d+)* pounds?\b)/giu, '')
    .replace(/€\s*(?=\d+(?:[.,]\d+)* euros?\b)/giu, '')
}

export function recordingDocx(paragraphs, work) {
  mkdirSync(path.join(work, 'word'))
  mkdirSync(path.join(work, '_rels'))
  const escape = text => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
  // A speaker turn is a line break inside the material's one paragraph.
  const body = paragraphs.map(text => `<w:p><w:r>${text.split('\n')
    .map(line => `<w:t xml:space="preserve">${escape(line)}</w:t>`).join('<w:br/>')}</w:r></w:p>`).join('')
  const files = {
    '[Content_Types].xml': '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
    '_rels/.rels': '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
    'word/document.xml': `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`,
  }
  for (const [file, xml] of Object.entries(files)) {
    writeFileSync(path.join(work, file), xml)
    utimesSync(path.join(work, file), 946684800, 946684800)
  }
  return execFileSync('zip', ['-q', '-X', '-', ...Object.keys(files)], { cwd: work, env: { ...process.env, TZ: 'UTC' } })
}

function speakerSamples(audio) {
  const bytes = execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-i', audio, '-ac', '1',
    '-ar', String(LISTENING_SPEAKERS.sampleRate), '-f', 's16le', '-'], { maxBuffer: 1 << 30 })
  const samples = new Float32Array(bytes.length >> 1)
  for (let i = 0; i < samples.length; i++) samples[i] = bytes.readInt16LE(2 * i) / 32768
  return samples
}

export async function stageRecordingTranscript(paperDir, cutsPath, reviewDir) {
  const manifestPath = path.join(paperDir, 'universal-source-manifest.json')
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  const audio = path.join(paperDir, 'materialization/listening-audio/playback.mp3')
  const segments = JSON.parse(readFileSync(path.join(path.dirname(audio), 'segments-v1.json'), 'utf8'))
  const audioSha256 = sha256(readFileSync(audio))
  if (segments.paperId !== manifest.paperId || segments.playbackAudioSha256 !== audioSha256) throw new Error('播放录音与本卷不匹配')
  const review = JSON.parse(readFileSync(cutsPath, 'utf8'))
  const ruleNotes = (review.evidence ?? []).filter(item => item.kind === 'review_notes'
    && /^listening-review-evidence\/[^/\\]+-rule\.json$/u.test(item.path)).map(item => {
    const bytes = readFileSync(path.join(path.dirname(cutsPath), item.path))
    if (sha256(bytes) !== item.sha256) throw new Error('听力切段规则证据已变化')
    return JSON.parse(bytes)
  }).find(item => item.schemaVersion === LISTENING_RULE_EVIDENCE_VERSION && item.input.audioSha256 === audioSha256)
  if (review.schemaVersion === LISTENING_REVIEW_VERSION && !ruleNotes) throw new Error('缺少与本卷录音绑定的听力切段规则证据')
  const groups = recordingReviewCuts(review, manifest.paperId, audioSha256, segments.durationSeconds, ruleNotes)
  const fingerprint = Object.fromEntries(Object.entries(await engineFingerprint()).map(([name, bytes]) => [name, sha256(bytes)]))
  const input = { audioSha256, groups, ...fingerprint }
  const evidence = digestJson(input)
  const cache = path.join(path.dirname(audio), 'recording-transcript', evidence.slice(7))
  mkdirSync(cache, { recursive: true })
  const sourceDigest = digestJson(manifest)
  const documents = manifest.documents.filter(document => document.documentId !== RECORDING_TRANSCRIPT_ID)
  const requestPath = path.join(reviewDir, 'recording-transcript-request.json')
  const decisionsPath = path.join(reviewDir, 'recording-transcript-decisions.json')
  const draft = await withWork(async (work, env) => {
    const engines = await localEngines(audio, groups, cache, work, env)
    const samples = speakerSamples(audio)
    return Promise.all(groups.map(async (group, index) => {
      const merged = await mergeReadings(group, engines, range => remoteEngine(audio, range, cache))
      // Owner 2026-12-10: label who speaks (W:/M:) by pitch; the Agent confirms against the questions.
      const speakers = speakerDraft({ text: merged.text, runs: engines['parakeet-v2']?.[group.key] ?? [],
        samples, offsetSeconds: group.occurrence.startSeconds })
      return { segmentId: `listening-text-${index + 1}`, questionNumbers: group.questionNumbers,
        occurrence: group.occurrence, ...merged, text: speakers.labelledText ?? merged.text,
        speakers: { version: LISTENING_SPEAKERS.version, note: speakers.note, sentences: speakers.sentences } }
    }))
  })
  const request = { paperId: manifest.paperId, audioSha256,
    sourceDigest: digestJson({ ...manifest, documents }), groups: draft }
  const requestDigest = digestJson(request)
  writeFileSync(requestPath, `${JSON.stringify({ ...request, requestDigest }, null, 2)}\n`)
  const decisions = existsSync(decisionsPath) ? JSON.parse(readFileSync(decisionsPath, 'utf8')) : null
  if (decisions?.requestDigest !== requestDigest || decisions.groups?.length !== draft.length) {
    return { requestPath, decisionsPath }
  }
  const blocked = []
  const remoteUsed = draft.some(group => group.disagreements.some(site => Object.hasOwn(site, REMOTE_TRANSCRIBE_MODEL)))
  const engineSummary = [SECOND_ENGINE === 'apple' ? 'Apple SpeechAnalyzer' : 'Whisper large-v3-turbo', 'Parakeet v2', ...(remoteUsed ? [REMOTE_TRANSCRIBE_MODEL] : [])].join('、')
  const paragraphs = [RECORDING_TRANSCRIPT_TITLE, `录音 SHA-256：${audioSha256}`,
    `ASR attempt：${evidence}`, `evidence.json：${evidence}；摘要：${engineSummary} 与 Agent 听核`]
  for (const [index, group] of draft.entries()) {
    const decision = decisions.groups[index]
    if (decision?.segmentId !== group.segmentId || !decision.reason?.trim()
      || !['confirmed', 'answer_conflict', 'unresolved_keyword'].includes(decision.decision)) {
      throw new Error(`缺少有效的 Agent 听核结论 · ${group.segmentId} · ${decisionsPath}`)
    }
    if (decision.decision !== 'confirmed') {
      blocked.push({ ...group, text: decision.text ?? group.text, reason: decision.reason })
      continue
    }
    const text = normalizeRecordingTranscript(decision.text ?? group.text)
    if (!units(text).length || (group.disagreements.some(site => site.accepted === null) && !decision.text?.trim())) {
      throw new Error(`缺少 Agent 定稿 · ${group.segmentId} · ${decisionsPath}`)
    }
    paragraphs.push(`Text ${index + 1} | 题号：${group.questionNumbers.join(',')} | 据录音整理 | ${text}`)
  }
  if (blocked.length) return { requestPath, decisionsPath, audioSha256, blocked }
  const bytes = await withWork(work => recordingDocx(paragraphs, work))
  withPaperWriterLock({ paperDir, paperId: manifest.paperId }, () => {
    const current = JSON.parse(readFileSync(manifestPath, 'utf8'))
    if (sha256(readFileSync(audio)) !== audioSha256 || digestJson(current) !== sourceDigest) {
      throw new Error('转写期间播放录音或 Source Manifest 已变化')
    }
    const evidencePath = path.join(cache, 'evidence.json')
    const evidenceBytes = stableStringify(input)
    if (!existsSync(evidencePath)) {
      const temporary = `${evidencePath}.${randomUUID()}.tmp`
      const fd = openSync(temporary, 'wx')
      try {
        try {
          writeFileSync(fd, evidenceBytes)
        } finally {
          closeSync(fd)
        }
        renameSync(temporary, evidencePath)
      } catch (error) {
        rmSync(temporary, { force: true })
        throw error
      }
    } else if (readFileSync(evidencePath, 'utf8') !== evidenceBytes) {
      throw new Error('已封存的录音转写证据已变化')
    }
    const digest = sha256(bytes)
    const relative = `source/recording-transcript-${digest.slice(7)}.docx`
    const file = path.join(paperDir, relative)
    const existing = current.documents.find(document => document.documentId === RECORDING_TRANSCRIPT_ID)
    if (!existsSync(file)) writeFileSync(file, bytes, { flag: 'wx' })
    if (sha256(readFileSync(file)) !== digest) throw new Error('已封存的录音转写文件已变化')
    if (existing?.sha256 === digest && existing.path === relative) return
    current.documents = [...documents, { documentId: RECORDING_TRANSCRIPT_ID, role: 'unofficial_listening', path: relative,
      mediaType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', sha256: digest,
      byteLength: bytes.length, pageCount: 1 }]
    writeFileSync(`${manifestPath}.recording.tmp`, `${JSON.stringify(current, null, 2)}\n`)
    renameSync(`${manifestPath}.recording.tmp`, manifestPath)
  })
  return { requestPath, decisionsPath, sealed: true }
}
