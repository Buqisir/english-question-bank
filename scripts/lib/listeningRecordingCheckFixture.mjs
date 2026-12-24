// A record in which both engines hear the given transcript, for fixtures whose audio is synthetic.
// Runs that use it compare text only and never start an ASR engine.
import { RECORDING_CHECK_SCHEMA } from '../../server/paper-import/listeningRecordingCheckFile.mjs'
import { spokenText, transcriptSha256 } from '../import-pipeline/lib-listening-recording-check.mjs'

export function recordingCheckFixture({ paperId, audioSha256, segments }) {
  return { schemaVersion: RECORDING_CHECK_SCHEMA, paperId, audioSha256, timebase: 'playback_seconds', engines: { fixture: true },
    checkedAt: '2026-12-24T00:00:00.000Z', segments: segments.map(({ segmentId, questionNumbers, text, cut }) => {
      const words = spokenText({ segmentId, text }).trim().split(/\s+/u)
      const step = (cut.endSeconds - cut.startSeconds) / words.length
      const timed = words.map((word, i) => [word, cut.startSeconds + i * step, cut.startSeconds + (i + 1) * step])
      return { segmentId, questionNumbers, transcriptSha256: transcriptSha256({ text }), cut, voices: [], differences: [],
        readings: ['parakeet-v2', 'whisper-turbo'].map(engine => ({ engine, pass: 1, ...cut, words: timed })) }
    }) }
}
