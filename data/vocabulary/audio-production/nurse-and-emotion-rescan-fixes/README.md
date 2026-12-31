# NURSE 元音、情绪气声与盲区复查补丁（130 条）

- **分支**：`audio/nurse-and-emotion-rescan-fixes`（基于 `audio/crossread-rescan-v2-fixes` @ `1be07f2b8`）
- **内容**：
  - `audio/*.mp3`：130 条 `eleven_v4` 重录修复音频（`mp3 / 44100 Hz / mono / 128 kbps CBR`，`-map_metadata -1`，100% 复听通过）
  - `manifest.csv`：每条修复的 `old_sha256`、`new_sha256`、`source_batch`、`source_commit`、`source_id`、`original_file`、`pronunciation_id`、`category`、`prompt_used`、旧缺陷证据、新 Praat 指标与新 `wav2vec2` 输出
  - `nurse_vowel_gate.py`：NURSE `/ɜː/` 漂移与外语/弹音 `r` 可复用门禁
  - `emotion_prosody_gate_v2.py`：无词表纯声学耳语/vocal fry/演绎门禁
  - `qa-report.md`：`eleven_v4` 高频共性错读总结报告与覆盖披露
- **使用方式**：按 `manifest.csv` 的 `(source_batch, source_id, accent)` 与 `old_sha256` 校验后，以 `file` 对应 MP3 覆盖合并至生产音频集。本分支不修改 `main` 及任何已交付分支。
