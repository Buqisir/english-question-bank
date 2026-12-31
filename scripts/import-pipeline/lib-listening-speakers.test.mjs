import assert from 'node:assert/strict'
import test from 'node:test'
import { LISTENING_SPEAKERS, labelSentences, labelText, medianPitchHz, sentencesFromRuns, speakerDraft } from './lib-listening-speakers.mjs'

const rate = LISTENING_SPEAKERS.sampleRate
// A voiced stretch: fundamental plus two harmonics, like a vowel.
function voice(samples, from, to, hz) {
  for (let i = Math.round(from * rate); i < Math.round(to * rate); i++) {
    const t = i / rate
    samples[i] = 0.3 * Math.sin(2 * Math.PI * hz * t) + 0.15 * Math.sin(4 * Math.PI * hz * t) + 0.08 * Math.sin(6 * Math.PI * hz * t)
  }
}

test('median pitch finds a low and a high voice; silence has none', () => {
  const samples = new Float32Array(rate * 4)
  voice(samples, 0, 1, 110)
  voice(samples, 2, 3, 220)
  assert.ok(Math.abs(medianPitchHz(samples, 0, 1) - 110) < 5)
  assert.ok(Math.abs(medianPitchHz(samples, 2, 3) - 220) < 8)
  assert.equal(medianPitchHz(samples, 1.1, 1.9), null)
})

test('a two-voice dialogue is labelled per turn; same-sex or monologue gets no labels', () => {
  const runs = [{ text: 'Hi, Tom.', start: 0, end: 0.8 }, { text: 'Hello.', start: 1.2, end: 1.8 },
    { text: 'How are you?', start: 2.4, end: 3.2 }, { text: 'Fine,', start: 3.8, end: 4.2 }, { text: 'thanks.', start: 4.3, end: 4.9 }]
  assert.deepEqual(sentencesFromRuns(runs).map(sentence => sentence.text), ['Hi, Tom.', 'Hello.', 'How are you?', 'Fine, thanks.'])
  const samples = new Float32Array(rate * 12)
  voice(samples, 5, 5.8, 210); voice(samples, 6.2, 6.8, 115); voice(samples, 7.4, 8.2, 115); voice(samples, 8.8, 9.9, 205)
  const draft = speakerDraft({ text: 'Hi, Tom. Hello. How are you? Fine, thanks.', runs, samples, offsetSeconds: 5 })
  assert.equal(draft.labelledText, 'W: Hi, Tom.\nM: Hello. How are you?\nW: Fine, thanks.')
  assert.equal(draft.note, null)
  assert.equal(labelSentences([{ pitchHz: 110 }, { pitchHz: 120 }]), null)
  assert.deepEqual(labelSentences([{ pitchHz: null }, { pitchHz: 200 }, { pitchHz: 100 }]), ['W', 'W', 'M'])
})

test('labels are dropped when the final text splits into a different number of sentences', () => {
  assert.equal(labelText('One. Two. Three.', ['W', 'M']), null)
  assert.equal(labelText('One! "Two?" Three.', ['W', 'M', 'M']), 'W: One!\nM: "Two?" Three.')
})
