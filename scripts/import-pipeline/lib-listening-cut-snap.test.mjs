import assert from 'node:assert/strict'
import test from 'node:test'
import { snapListeningCut } from './lib-listening-cut-snap.mjs'

const span = (startSeconds, endSeconds) => ({ startSeconds, endSeconds })

// Measured on 2025 Taiyuan mock 2 (paper-mock-shanxi-taiyuan-2025-m2) playback, 2026-12-10.
test('segment 8: a start padded into the cue tone moves into the quiet before the first word', () => {
  // "Text eight" ends 621.36; cue tones 622.35–623.35 and 624.15–625.12; "Hello" from 625.67.
  const result = snapListeningCut({ cut: span(624.674, 738.784), firstWord: span(625.674, 626.154),
    lastWord: span(737.304, 737.784), edgePauses: [span(621.4, 622.33), span(623.33, 624.14), span(625.125, 625.693),
      span(737.539, 752.63)] })
  assert.equal(Math.round(result.startSeconds * 1000), 625393)
  assert.equal(result.endSeconds, 738.784)
  assert.equal(result.before.source, 'edge')
  assert.equal(result.changed, true)
})

test('segment 4: an end before the last word has faded moves past the fade', () => {
  // "it." (ASR 228.84–229.16, late) fades below -50 dB at 228.834.
  const result = snapListeningCut({ cut: span(208.2695, 228.7995), firstWord: span(208.925, 209.3),
    lastWord: span(228.845, 229.165), edgePauses: [span(207.948, 208.99), span(228.834, 238.969)] })
  assert.equal(Math.round(result.startSeconds * 1000), 208690)
  // Past the fade (228.834 + 0.1) and also past the ASR end of "it." (229.165 + 0.02).
  assert.equal(Math.round(result.endSeconds * 1000), 229185)
})

test('segment 10: a cut already in digital silence keeps 0.3 s before the voice and its end', () => {
  const result = snapListeningCut({ cut: span(964.478, 1155.78), firstWord: span(964.96, 965.44),
    lastWord: span(1154.3, 1154.78), edgePauses: [span(964.019, 965.068), span(1154.59, 1174.65)] })
  assert.deepEqual([Math.round(result.startSeconds * 1000), result.endSeconds], [964768, 1155.78])
})

test('a short dip inside the first word is not quiet', () => {
  const result = snapListeningCut({ cut: span(9, 20), firstWord: span(10.2, 10.8), lastWord: span(18, 19),
    edgePauses: [span(9.2, 9.9), span(10.0, 10.15)] })
  assert.equal(result.before.startSeconds, 9.2)
  assert.equal(Math.round(result.startSeconds * 1000), 9600)
})

test('without strict quiet the rule pauses are used; without any pause the cut stays', () => {
  const loose = snapListeningCut({ cut: span(9, 20), firstWord: span(10, 10.5), lastWord: span(18, 19),
    pauses: [span(9.5, 9.95), span(19.05, 21)] })
  assert.equal(loose.before.source, 'rule')
  assert.equal(Math.round(loose.startSeconds * 1000), 9650)
  assert.equal(loose.endSeconds, 20)
  const none = snapListeningCut({ cut: span(9, 20), firstWord: span(10, 10.5), lastWord: span(18, 19) })
  assert.deepEqual([none.startSeconds, none.endSeconds, none.changed], [9, 20, false])
})

// 2026 New Gaokao I, segment 1 (BUB-770): the prompt 「回答第 1 小题」 ends 204.42, the voice starts 206.0,
// recognition times the first word 204.84 and heard no prompt.
test('a prompt recognition did not hear stays out, also when it times the first word early', () => {
  const at = (firstWord) => snapListeningCut({ cut: span(203.84, 230), firstWord, lastWord: span(228, 229),
    edgePauses: [span(204.42, 206)] }).startSeconds
  assert.equal(Math.round(at(span(206.05, 206.4)) * 1000), 205700)
  assert.equal(Math.round(at(span(204.84, 206.2)) * 1000), 204820)
  assert.equal(Math.round(at(span(204.84, 205.5)) * 1000), 204820, 'the whole word is timed inside silence')
  assert.equal(at(span(204.4, 205.5)), 203.84, 'the word is timed over the prompt: nowhere to go')
})

test('a start later than the quiet is pulled back inside it', () => {
  // ASR first word is late (11.3) while energy starts at 11.0: never cut after the onset.
  const result = snapListeningCut({ cut: span(10.8, 20), firstWord: span(11.3, 11.7), lastWord: span(18, 19),
    edgePauses: [span(10.2, 10.6)] })
  assert.equal(Math.round(result.startSeconds * 1000), 10500)
})

// eqb-reviewer 2026-12-10: spliced recordings have digital silence before the announcement and
// only room tone between it and the material. Strict quiet past the neighbouring speech is not ours.
test('strict quiet beyond the announcement is ignored; the rule pause next to the word is used', () => {
  const result = snapListeningCut({ cut: span(50.8, 101), firstWord: span(51, 51.4), lastWord: span(99.6, 100),
    edgePauses: [span(48.5, 49.9), span(101.4, 103)], pauses: [span(50.62, 50.98), span(100.05, 100.75)],
    previousSpeechEndSeconds: 50.6, nextSpeechStartSeconds: 100.8 })
  assert.deepEqual([result.before.source, result.after.source], ['rule', 'rule'])
  assert.ok(result.startSeconds >= 50.6 && result.startSeconds <= 50.98, String(result.startSeconds))
  assert.ok(result.endSeconds >= 100.02 && result.endSeconds <= 100.8, String(result.endSeconds))
})

test('the guard never moves the start after the first word or the end before the last word', () => {
  const result = snapListeningCut({ cut: span(9, 21), firstWord: span(10, 10.4), lastWord: span(18, 19),
    edgePauses: [span(9.95, 10.3), span(18.9, 19.3)] })
  assert.equal(Math.round(result.startSeconds * 1000), 9980)
  assert.equal(Math.round(result.endSeconds * 1000), 19200)
  const tail = snapListeningCut({ cut: span(9, 19.5), firstWord: span(10, 10.4), lastWord: span(18, 19),
    edgePauses: [span(18.7, 19.05)] })
  assert.equal(Math.round(tail.endSeconds * 1000), 19020)
})
