# Emotion / Prosody, Prefix-Stress & UK↔US Cross-Read Fixes

Overlay patch bundle covering confirmed defects found across the 4 already-delivered audio batches (`course-3050`, `otter-dictionary-batches-1-2`, `otter-dictionary-batch-3`, `otter-dictionary-batch-4`). Delivered on branch `audio/emotion-stress-and-accent-fixes` without modifying prior delivered branches or `main`.

> **Batch 5 is excluded from this bundle** — Batch 5 defects are fixed directly inside `audio/otter-dictionary-batch-5`.

## Contents

- `audio/*.mp3` — 115 replacement clips (`mp3 / 44100 Hz / mono / 128 kbps CBR / -map_metadata -1`), named `<source_batch>_<source_id>_<br|am>.mp3`.
- `manifest.csv` — Exact mapping to each source batch, commit, `original_file`, `pronunciation_id`, `old_sha256`, `new_sha256`, prompt used, stability, before/after acoustics and `wav2vec2` phones, and QA status (`PASS_EAR_VERIFIED`).
- `qa-report.md` — Root-cause analysis for `regretful` and `vacation`, 26,486-clip statistics, calibration findings, retry lessons, `wav2vec2` RP→GA biases, source-IPA check list, and full branch handoff table.
- `emotion_prosody_gate.py` — Reusable acoustic/prosodic emotion, whisper, and vocal-fry QA gate.
- `accent_crossread_gate.py` — Reusable UK↔US cross-read detector with documented `wav2vec2` RP→GA bias awareness.
- `stress_vowel_gate_v2.py` — Upgraded stress gate adding `pref_len==1` prefix-lengthening checks alongside `2-syllable` stress alarms.

## Applying this Overlay

Match each row by `(source_batch, source_id, accent)` or `old_sha256` against the corresponding base branch (`a966bae14`, `2e113e769`, `9008c3506`, `a937b6352`) before replacing audio on R2/website. Do not push or merge directly onto the frozen historical branches.
