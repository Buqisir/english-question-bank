# Comprehensive Waveform Ear-QA Dictionary Audio Patch (`411` Clips + Cumulative 26,486 Table)

Production-ready dictionary pronunciation patch built on top of `origin/audio/nurse-and-emotion-rescan-fixes` (`6bd68f982`), fixing **411** defective `eleven_v4` clips uncovered across the full **26,486-clip** corpus via native waveform ear-listening, full-corpus Praat prosody/boundary scanning, and MPS-accelerated Whisper/wav2vec2 sweeps.

## Contents

- `audio/*.mp3` — **411** replacement MP3 files (`44.1 kHz`, `mono`, `128 kbps` CBR, metadata stripped, 100% natively ear-verified).
- `manifest.csv` — Incremental 18-column patch manifest matching the exact schema of `nurse-and-emotion-rescan-fixes/manifest.csv` (`old_sha256` = active pre-patch SHA-256; `notes` includes `base_sha256` and `replaces_layer` whenever superseding an earlier patch).
- `cumulative-active-dictionary-26486.csv` — **Ready-to-use 26,486-row master resolution manifest** mapping every single dictionary entry across all 5 base batches and all 6 patch layers to its final winning `(winning_layer, resolved_git_ref, resolved_git_path, resolved_sha256, duration_s)`.
- `prosody_and_crop_gate_v3.py` — Reusable multi-angle waveform QA gate (breathy whisper/fry, terminal rising question intonation, carrier onset bleed & tail chop, and theatrical shriek/beep/sigh detection). Run `python3 prosody_and_crop_gate_v3.py --self-test` to verify.
- `qa-report.md` — Detailed audit methodology, 8 defect categories, before/after acoustic metrics, `eleven_v4` prompt findings, and source-IPA notes.

## Cloud One-Step Assembly

- **Incremental apply** (on top of `6bd68f982`): apply the 411 rows in `manifest.csv` matching `(source_batch, source_id, accent)` and verifying `old_sha256 -> new_sha256`.
- **Full one-step assembly** (from scratch across all 26,486 entries): iterate `cumulative-active-dictionary-26486.csv` and materialize `git cat-file blob <resolved_git_ref>:<resolved_git_path>`, verifying `sha256 == resolved_sha256`.
