# Cross-Read Rescan v2 Fixes (19 clips)

Patch branch `audio/crossread-rescan-v2-fixes` (branched from `audio/emotion-stress-and-accent-fixes` @ `10d61eae9`), triggered by Owner QA recalling `course-3050 2158-american café` (`/kæˈfeɪ/` read with British primary stress `/ˈkæfeɪ/`).

- `audio/`: **19** ear-verified replacement MP3s (`mp3 / 44100 Hz / mono / 128 kbps CBR`, `eleven_v4`)
- `manifest.csv`: replacement mapping with `old_sha256` / `new_sha256`, `source_batch`, `source_commit`, `source_id`, `original_file`, `pronunciation_id`, `prompt_used`, `old_defect_evidence`, `new_peaks`, `new_w2v`
- `accent_crossread_gate_v2.py`: upgraded reusable UK↔US cross-read gate covering stress-position divergence, count-diff phonemes, foreign-phoneme / French-nasal leaks, and curated French loanword review
- `qa-report.md`: root-cause analysis, full-corpus audit coverage, before/after table, and open source-IPA / accepted-variant notes

Does **not** modify `main`, `claude/project-thread-owy4ad`, `audio/emotion-stress-and-accent-fixes`, or `audio/otter-dictionary-batch-5`.
