// Speaker labels (W:/M:) for transcripts taken from the recording (listening-speakers-v1, 2026-12-10).
//
// Owner 2026-12-10: the transcript comes from the recording; printed transcripts mainly help with who
// is speaking (man / woman). Without one, each sentence is labelled by the speaker's pitch: the median
// fundamental frequency (YIN) of its voiced frames, below 165 Hz = M, otherwise W. On 2025 Taiyuan
// mock 2 (10 materials, ~100 sentences) the labels matched the dialogue content except one two-word
// reply. Two speakers of the same sex, or a monologue, give one label only; then no labels are
// written and the Agent decides from the questions (Text 10 lectures carry none in print either).

export const LISTENING_SPEAKERS = Object.freeze({
  version: 'listening-speakers-v1',
  sampleRate: 8000,
  frameSeconds: 0.04,
  hopSeconds: 0.01,
  minHz: 70,
  maxHz: 400,
  yinThreshold: 0.15,
  // RMS below this (about -40 dBFS) is not voiced speech.
  minRms: 0.01,
  maleBelowHz: 165,
  // A sentence ends at . ? ! followed by at least this gap, or at any gap of 0.6 s.
  sentenceGapSeconds: 0.15,
  turnGapSeconds: 0.6,
})

// Median F0 (Hz) of the voiced frames of samples[from, to) (seconds), or null.
export function medianPitchHz(samples, from, to) {
  const { sampleRate: rate, frameSeconds, hopSeconds, minHz, maxHz, yinThreshold, minRms } = LISTENING_SPEAKERS
  const frame = Math.round(frameSeconds * rate), hop = Math.round(hopSeconds * rate)
  const tauMin = Math.floor(rate / maxHz), tauMax = Math.ceil(rate / minHz)
  const span = frame - tauMax
  const start = Math.max(0, Math.round(from * rate)), stop = Math.min(samples.length, Math.round(to * rate))
  const pitches = []
  const diff = new Float64Array(tauMax + 1), cmnd = new Float64Array(tauMax + 1)
  for (let at = start; at + frame <= stop; at += hop) {
    let energy = 0
    for (let i = at; i < at + frame; i++) energy += samples[i] * samples[i]
    if (Math.sqrt(energy / frame) < minRms) continue
    for (let tau = 1; tau <= tauMax; tau++) {
      let sum = 0
      for (let i = at; i < at + span; i++) { const d = samples[i] - samples[i + tau]; sum += d * d }
      diff[tau] = sum
    }
    let running = 0, tau = -1
    for (let t = 1; t <= tauMax; t++) {
      running += diff[t]
      cmnd[t] = running > 0 ? diff[t] * t / running : 1
    }
    for (let t = tauMin; t <= tauMax; t++) {
      if (cmnd[t] < yinThreshold) {
        tau = t
        while (tau + 1 <= tauMax && cmnd[tau + 1] < cmnd[tau]) tau++
        break
      }
    }
    if (tau > 0) pitches.push(rate / tau)
  }
  if (!pitches.length) return null
  pitches.sort((a, b) => a - b)
  return pitches[Math.floor(pitches.length / 2)]
}

// Sentences from ASR runs ({ text, start, end } seconds, ordered).
export function sentencesFromRuns(runs) {
  const { sentenceGapSeconds, turnGapSeconds } = LISTENING_SPEAKERS
  const sentences = []
  let current = []
  for (const [i, run] of runs.entries()) {
    current.push(run)
    const next = runs[i + 1]
    const gap = next ? next.start - run.end : Infinity
    if (!next || gap >= turnGapSeconds || (/[.?!]["”’)]?$/u.test(run.text.trim()) && gap >= sentenceGapSeconds)) {
      sentences.push({ text: current.map(item => item.text.trim()).join(' '), startSeconds: current[0].start,
        endSeconds: current.at(-1).end })
      current = []
    }
  }
  return sentences
}

// Labels per sentence; null labels when the recording shows one voice range only.
export function labelSentences(sentences) {
  const { maleBelowHz } = LISTENING_SPEAKERS
  const labels = sentences.map(sentence => sentence.pitchHz == null ? null : sentence.pitchHz < maleBelowHz ? 'M' : 'W')
  for (let i = 0; i < labels.length; i++) labels[i] ??= labels[i - 1] ?? labels.slice(i).find(Boolean) ?? null
  const distinct = new Set(labels.filter(Boolean))
  return distinct.size === 2 ? labels : null
}

// The final text split into sentences the same way the labels were made; null when they do not line up.
export function labelText(text, labels) {
  if (!labels) return null
  const parts = String(text).trim().split(/(?<=[.?!]["”’)]?)\s+(?=\S)/u)
  if (parts.length !== labels.length) return null
  const turns = []
  for (const [i, part] of parts.entries()) {
    if (turns.length && turns.at(-1).speaker === labels[i]) turns.at(-1).text += ` ${part}`
    else turns.push({ speaker: labels[i], text: part })
  }
  return turns.map(turn => `${turn.speaker}: ${turn.text}`).join('\n')
}

// One material: runs relative to the clip start `offsetSeconds`; samples at LISTENING_SPEAKERS.sampleRate.
export function speakerDraft({ text, runs, samples, offsetSeconds }) {
  const sentences = sentencesFromRuns(runs).map(sentence => ({ ...sentence,
    pitchHz: medianPitchHz(samples, offsetSeconds + sentence.startSeconds, offsetSeconds + sentence.endSeconds) }))
  const labels = labelSentences(sentences)
  const labelled = labelText(text, labels)
  return { sentences: sentences.map((sentence, i) => ({ speaker: labels?.[i] ?? null,
    pitchHz: sentence.pitchHz && Math.round(sentence.pitchHz), text: sentence.text })),
  labelledText: labelled,
  note: !labels ? 'ONE_VOICE_RANGE' : !labelled ? 'SENTENCES_DO_NOT_LINE_UP' : null }
}
