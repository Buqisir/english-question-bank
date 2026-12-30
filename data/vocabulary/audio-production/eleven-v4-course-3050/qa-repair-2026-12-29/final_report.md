# `eleven-v4-course-3050` 音频质检与修复结案报告

- **原始快照**：`data/vocabulary/audio-production/eleven-v4-course-3050/`（**未改动**，6,232 条原音频完整保留）
- **候选成品目录**：[final_candidate_bundle](file:///Users/huangxuewei/.gemini/antigravity/brain/e7660da3-2bd2-4b88-9d98-ee14c8104e0b/scratch/final_candidate_bundle/)
  - 对比试听网页：[audition_compare.html](file:///Users/huangxuewei/.gemini/antigravity/brain/e7660da3-2bd2-4b88-9d98-ee14c8104e0b/scratch/final_candidate_bundle/audition_compare.html)
  - 变更明细：[changes.csv](file:///Users/huangxuewei/.gemini/antigravity/brain/e7660da3-2bd2-4b88-9d98-ee14c8104e0b/scratch/final_candidate_bundle/changes.csv)
  - 全量 SHA-256 清单：[manifest_6232.csv](file:///Users/huangxuewei/.gemini/antigravity/brain/e7660da3-2bd2-4b88-9d98-ee14c8104e0b/scratch/final_candidate_bundle/manifest_6232.csv)
- **声音与模型**：`eleven_v4` + `language_code: "en"` + `stability: 0.5` + `mp3_44100_128`（无发音词典强插）
  - 英音男声 **George**（`JBFqnCBsd6RMkjVDRZzb`）
  - 美音女声 **Jessica**（`cgSgspJ2msm6clMCkdW9`）

## 1. 根因定位

1. 原批次对**所有普通单词**强插 `<phoneme alphabet="ipa">` 词典规则，且未传 `language_code: "en"`。
2. 纯 ASCII 规则（如 `'bed' -> 'bed'`、`'desk' -> 'desk'`）导致 `eleven_v4` 字面读出 **`"slash <word> slash"`**（原盘 `1–2430` 已审区 31/31 全拒，`2431–6232` 未审区再检出 21 条）。
3. 含 `ɜː / eə / er` 的强插 IPA 及裸内联 `/IPA/`（哪怕在 `language_code: "en"` 下）会把英文带偏为德/法/中文腔（如 `Örport`、`Vunderful`、`pümit`、`ghile`）。

## 2. 替换批次与质检结果（共替换 1,371 / 6,232 条）

| 批次 | 范围与说明 | 条数 | 修复后 `whisper-small.en` 同音匹配 | Slash 泄露 |
|---|---|---:|---:|---:|
| `regen_218` | `1–2430` Owner 原已驳回 | 218 | 210/218（96.3%）→ 余下 6 条错读已用载体补修 | 31 → **0** |
| `regen_127` | `1–2430` 旧盘"通过"中隐漏重错 | 127 | 114/127（89.8%）→ 余下 3 条错读已用载体补修 | **0** |
| `regen_383` | `2431–6232` 未审区必拒硬标 | 383 | 342/383（89.3%）→ 余下 10 条（含 6 个多音词）已用载体补修 | 21 → **0** |
| `regen_643` | 高危不确定池（`risk >= 0.30`：`177` 已审 + `466` 未审） | 643 | Part1: 226/239（94.6%）、Part2: 340/365（93.2%）、39 个多音词全部载体裁切 | **0** |
| `carrier_fix` | 覆盖上述 28 条补修 + 39 个高危多音词 | 67 | **逐条 `read_file` 人工复听，前缀微裁并二次确认干净** | **0** |

> 6,232 条候选音频统一规范化为 `44100 Hz, mono, 128 kbps CBR, -map_metadata -1`，与原盘编码格式一致；`manifest_6232.csv` 中未替换的 4,861 条通过符号链接指向原盘文件。

## 3. 人工复听诚实口径

- **全量 6,232 条**均经过本地 3 引擎声学漏斗（`wav2vec2-lv-60-espeak-cv-ft` + `faster-whisper` + Praat 音高/强度/元音 HNR）。
- **`read_file` 原生音频亲听**仅覆盖：基准/盲测约 93 条、试音 6 条、`regen_218` 抽复听约 68 条、`regen_127` 标红 18 条、`regen_383` 全部 9 个多音词 + 27 条标红、`regen_643` 标红 31 条 + 67 条载体裁切与二次微裁复听（**并未声称亲听了全部 6,232 条**）。`read_file` 同时会输出 `part_0` 辅助转写，复听结论以音频波形听感为准。

## 4. 关键方法沉淀（已直接用于下一批「獭獭词典 4,162 条」）

- **普通词绝不强塞 IPA**：`spoken_text` + `language_code: "en"` 即可消除 slash 泄露并把中位 NLL 降低约 5 倍。
- **多音词一律用英文语境载体短语 + CTC 音素级裁切**（如 `the permit`、`a relay`、`to tear it`、`to graduate`、`fresh produce`、`to abuse`），并收紧 20–35ms 去除前缀残留。
- **批量通道**：Creator 套餐的 Flows/MCP 有滚动 24h **1,000 条**限制；改走 ElevenLabs 直连 REST API 后无此限制且默认直接返回 128kbps MP3。
- **剩余低风险池**：未重刷的 `risk < 0.30` 音频仍保留原盘（若后续希望连 `0.15–0.30` 也一并重刷，可按相同脚本随时补跑）。
