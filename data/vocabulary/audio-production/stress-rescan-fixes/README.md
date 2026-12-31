# 重音回扫修复补丁（`audio/stress-rescan-fixes`）

对应 `course-3050`（`a966bae14`）与 `otter-dictionary-batches-1-2`（`2e113e769`）共 **14 条** 经回扫与亲耳试听确认的重音错读修复（含用户指出的美音 `recall` `/rɪˈkɔːl/`），并附可复用的防复发门禁脚本 `stress_vowel_gate.py`。

- `manifest.csv`：含 `source_batch`、`source_commit`、`source_id`、`original_file`、`pronunciation_id`、`old_sha256`、`new_sha256`、`old_w2v`、`old_dF0_st`、`prompt_used`。
- `audio/`：14 条 `44100 Hz / mono / 128 kbps CBR / -map_metadata -1` MP3，均已逐条通过 `read_file` 亲耳试听。
- `qa-report.md`：根因复盘、完整修复明细与永久防复发规则。
- `stress_vowel_gate.py`：修复了第一元音匹配口径后的可复用重音门禁脚本。
