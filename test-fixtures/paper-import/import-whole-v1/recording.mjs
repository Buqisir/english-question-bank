// The recording of the invented paper: every word is a tone of its own pitch, so the stand-in for the speech
// engines can really listen. A cut in the wrong place then gives the wrong words, as it does with a real engine.
import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { SCHEDULE } from '../repair-whole-v1/spoken.mjs'

const RATE = 16000
const GAP = 0.04
const LOWEST = 400
const APART = 16
const NUMBERS = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten']
// "Text one" is said a second and a half before the first reading.
const spoken = SCHEDULE.flatMap(({ readings }, index) => [...['Text', NUMBERS[index]].map((word, i) => {
  const start = Number((readings[0].start - 1.5 + i * 0.3).toFixed(2))
  return { word, start, end: Number((start + 0.3).toFixed(2)) }
}), ...readings.flatMap(({ words }) => words)])
const VOCABULARY = [...new Set(spoken.map(({ word }) => word.trim()))]
export const DURATION = Math.ceil(spoken.at(-1).end + 3)

export function writeRecording(file) {
  const samples = RATE * DURATION, bytes = Buffer.alloc(44 + samples * 2)
  bytes.write('RIFF'); bytes.writeUInt32LE(bytes.length - 8, 4); bytes.write('WAVEfmt ', 8)
  bytes.writeUInt32LE(16, 16); bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(1, 22)
  bytes.writeUInt32LE(RATE, 24); bytes.writeUInt32LE(RATE * 2, 28)
  bytes.writeUInt16LE(2, 32); bytes.writeUInt16LE(16, 34)
  bytes.write('data', 36); bytes.writeUInt32LE(samples * 2, 40)
  for (const { word, start, end } of spoken) {
    const pitch = LOWEST + APART * VOCABULARY.indexOf(word.trim())
    for (let i = Math.round(RATE * start); i < Math.round(RATE * (end - GAP)); i++) bytes.writeInt16LE(Math.round(8000 * Math.sin(2 * Math.PI * pitch * i / RATE)), 44 + i * 2)
  }
  const wave = `${file}.wav`
  writeFileSync(wave, bytes)
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', wave, '-codec:a', 'libmp3lame', '-b:a', '96k', file])
}

/** The words in a sound file, with the times at which they start and end in it. */
export function hear(file) {
  const raw = execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-i', file, '-ac', '1', '-ar', String(RATE), '-f', 's16le', '-'], { maxBuffer: 1 << 28 })
  const samples = new Int16Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.length))
  const hop = RATE / 100
  const words = []
  let from = null
  for (let frame = 0; frame * hop <= samples.length; frame++) {
    let loudest = 0
    for (let i = frame * hop; i < Math.min(samples.length, (frame + 1) * hop); i++) loudest = Math.max(loudest, Math.abs(samples[i]))
    if (loudest > 2500) { from ??= frame; continue }
    // Half a word is no word.
    if (from !== null && frame - from >= 18) {
      let first = null, last = null, rises = 0
      for (let i = (from + 2) * hop; i < (frame - 2) * hop; i++) if (samples[i - 1] < 0 && samples[i] >= 0) {
        const at = i - samples[i] / (samples[i] - samples[i - 1])
        first ??= at
        if (last !== null) rises++
        last = at
      }
      const text = VOCABULARY[Math.round((rises * RATE / (last - first) - LOWEST) / APART)]
      if (text) words.push({ text, start: Number((from / 100).toFixed(2)), end: Number((frame / 100 + GAP).toFixed(2)) })
    }
    from = null
  }
  return words
}

/** Words with less than a second between them, as one engine segment. */
export function segments(words) {
  const found = []
  for (const word of words) {
    if (!found.length || word.start - found.at(-1).at(-1).end > 1) found.push([])
    found.at(-1).push(word)
  }
  return found
}

export const recordedSeconds = file => Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', file], { encoding: 'utf8' }))
