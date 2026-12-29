// Snap a listening cut into measured quiet (listening-cut-snap-v2, 2026-12-29; v1 2026-12-10).
//
// Why: rule v8 padded each segment by up to 1.0 s, limited only by the midpoint to the previous
// ASR word. A two-tone cue or the decay of the「Text N」announcement has no ASR word, so the
// padding reached into it (2025 Taiyuan mock 2, segment 8: start 624.67 s lands in a cue tone
// that ends at 625.12 s). At the tail, the -35 dB pause starts while a word is still decaying
// (segment 4: cut 228.80 s, the word "it" fades below -50 dB only at ~228.85 s).
//
// Rule: the start must lie in the quiet stretch just before the first word and the end in the
// quiet stretch just after the last word. "Quiet" comes from a second, stricter silence
// measurement (edgePauses, -50 dB) and falls back to the rule's -35 dB pauses when the recording
// never gets that quiet (hiss). The 1.0 s padding is kept at the end
// wherever it already lies in quiet; at the start at most headLeadSeconds of quiet is kept.
// Pure function: no audio, no ASR, no I/O.

export const LISTENING_CUT_SNAP = Object.freeze({
  version: 'listening-cut-snap-v2',
  // v2 (BUB-770): at most this much quiet before the voice, as measured, not as the ASR times the word.
  headLeadSeconds: 0.3,
  edgeSilenceDb: -50,
  // A dip inside a word (stop closure) stays shorter than this; only longer quiet counts.
  edgeMinimumSilenceSeconds: 0.2,
  // Stay this far inside the quiet stretch, at most half its length.
  guardSeconds: 0.1,
  // A quiet stretch further than this from the word edge is not this word's.
  searchSeconds: 2,
  // ASR word edges may be late or early by about 0.3 s (Parakeet vs energy, 2026-12-07).
  asrSlackSeconds: 0.35,
  wordMarginSeconds: 0.02,
})

const finite = (...values) => values.every(Number.isFinite)
const longEnough = p => p.endSeconds - p.startSeconds >= LISTENING_CUT_SNAP.edgeMinimumSilenceSeconds

// The last quiet stretch that ends at or before the first word's onset (allowing for ASR slack).
// It must start after the previous ASR speech (the「Text N」announcement, the last material):
// quiet beyond that speech belongs to another gap (eqb-reviewer, 2026-12-10).
// strict quiet (-50 dB) may run on past the word: the word is then not there but where the quiet ends
// (2021 New Gaokao I, segment 1: word 108.98-109.70, silence 108.72-110.05). The start stays before the word anyway.
export function quietBefore(pauses, word, previousSpeechEndSeconds = -Infinity, strict = false) {
  const { searchSeconds, asrSlackSeconds } = LISTENING_CUT_SNAP
  return pauses.filter(p => longEnough(p) && p.startSeconds < word.startSeconds
    && (strict || p.endSeconds <= word.endSeconds + asrSlackSeconds)
    && p.startSeconds >= previousSpeechEndSeconds - asrSlackSeconds
    && word.startSeconds - p.endSeconds <= searchSeconds).at(-1) ?? null
}

// The first quiet stretch that starts at or after the last word's offset (allowing for ASR slack),
// and ends before the next ASR speech.
export function quietAfter(pauses, word, nextSpeechStartSeconds = Infinity) {
  const { searchSeconds, asrSlackSeconds } = LISTENING_CUT_SNAP
  return pauses.find(p => longEnough(p) && p.endSeconds > word.endSeconds
    && p.startSeconds >= word.startSeconds - asrSlackSeconds
    && p.endSeconds <= nextSpeechStartSeconds + asrSlackSeconds
    && p.startSeconds - word.endSeconds <= searchSeconds) ?? null
}

function inside(value, pause) {
  const guard = Math.min(LISTENING_CUT_SNAP.guardSeconds, (pause.endSeconds - pause.startSeconds) / 2)
  return Math.min(Math.max(value, pause.startSeconds + guard), pause.endSeconds - guard)
}

// cut: { startSeconds, endSeconds }; firstWord / lastWord: { startSeconds, endSeconds } of the
// segment's first and last spoken word; edgePauses: strict quiet; pauses: rule pauses (fallback);
// previousSpeechEndSeconds / nextSpeechStartSeconds: the neighbouring ASR speech (any words,
// announcements and Chinese prompts included), which the cut never crosses.
// Returns the snapped cut and which quiet stretch each side used (null = left as is).
export function snapListeningCut({ cut, firstWord, lastWord, edgePauses = [], pauses = [],
  previousSpeechEndSeconds = -Infinity, nextSpeechStartSeconds = Infinity }) {
  if (!finite(cut?.startSeconds, cut?.endSeconds, firstWord?.startSeconds, firstWord?.endSeconds,
    lastWord?.startSeconds, lastWord?.endSeconds) || cut.endSeconds <= cut.startSeconds) {
    return { ...cut, changed: false, before: null, after: null, reason: 'invalid-input' }
  }
  const previous = Number.isFinite(previousSpeechEndSeconds) ? previousSpeechEndSeconds : -Infinity
  const next = Number.isFinite(nextSpeechStartSeconds) ? nextSpeechStartSeconds : Infinity
  // Strict quiet wins unless a rule pause lies wholly between it and the word: then ASR-silent sound
  // (a cue tone, music) separates the strict quiet from the word (eqb-reviewer, 2026-12-10).
  const pick = (find, word, limit, closer) => {
    const strict = find(edgePauses, word, limit, true)
    const loose = find(pauses, word, limit)
    if (strict && !(loose && closer(loose, strict))) return { pause: strict, source: 'edge' }
    return loose ? { pause: loose, source: 'rule' } : null
  }
  const before = pick(quietBefore, firstWord, previous, (loose, strict) => loose.startSeconds >= strict.endSeconds)
  const after = pick(quietAfter, lastWord, next, (loose, strict) => loose.endSeconds <= strict.startSeconds)
  // Within the quiet, never start after the ASR first word or end before the ASR last word:
  // review validators bound the playback by those word times (repair thread, 2026-12-10).
  const { wordMarginSeconds: margin } = LISTENING_CUT_SNAP
  // The guard may push the start past the word when the quiet begins just before it: the word bound
  // wins, then the neighbouring speech bound.
  const startSeconds = before
    ? Math.max(previous, Math.min(inside(Math.min(Math.max(cut.startSeconds, before.pause.endSeconds - LISTENING_CUT_SNAP.headLeadSeconds), firstWord.startSeconds - margin), before.pause),
      firstWord.startSeconds - margin)) : cut.startSeconds
  const endSeconds = after
    ? Math.min(next, Math.max(inside(Math.max(cut.endSeconds, lastWord.endSeconds + margin), after.pause),
      lastWord.endSeconds + margin)) : cut.endSeconds
  return { startSeconds, endSeconds,
    changed: startSeconds !== cut.startSeconds || endSeconds !== cut.endSeconds,
    before: before && { ...before.pause, source: before.source },
    after: after && { ...after.pause, source: after.source } }
}
