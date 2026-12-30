# 重音全量回扫修复交付报告（`recall` 复盘及前三批共性防治）

- **交付分支**：`audio/stress-rescan-fixes`（基于 `d00aacdfb`，未改动任何已有交付分支）
- **修复数量**：**14 / 14 成功，0 失败**（`course-3050` 9 条 + `batch-1-2` 5 条；`batch-3` 0 条错读；`batch-4` 交付前已拦下并修完 5 条）
- **音频规格**：`mp3`，`44100 Hz`，单声道，`128 kbps CBR`（`-map_metadata -1`），全部经 `ffprobe` 校验
- **声音与模型**：英音 George（`JBFqnCBsd6RMkjVDRZzb`），美音 Jessica（`cgSgspJ2msm6clMCkdW9`），`eleven_v4`，`language_code: "en"`，`stability: 0.92`，`similarity_boost: 0.75`

## 一、`recall`（美音）根因复盘

1. **实测缺陷**：`course-3050` 原版（`b810d79f6`，SHA `37171c8f...`）及 `regen_643` 重录版（`a966bae14`，SHA `488bee9d...`）两条美音均读成名词首重 `ˈriːkɔːl`（`w2v=ɹiːkɑːl`，`ΔF0(S1−S2) = +2.0 / +4.6–5.24 st`），与源清单音标 `/rɪˈkɔːl/` 不符。
2. **三项漏检原因**：
   - `triage_v2` 当初已报 `phoneme_cer` 并送入 `regen_643`，但重录仅送裸词 `Recall.`（未强制音标），且 **重录后未亲耳复听**；
   - `verify_v2_643` 的 `norm_ipa` 剥离了重音号并合并了 `/iː/` 与 `/ɪ/`，仅看能量差（未检查 `F0` 峰差）导致空报警放行；
   - 未将 `recall`（以及 `research`、`relay`、`survey`、`transport`、`impact` 等）纳入重音易偏词名单。
3. **修复结果**：改为 **`rih-CALL.`** 重录并亲耳试听，`wav2vec2` 恢复为弱读 **`ɹɪkɑːl`**，Praat **`ΔF0` 由 `+5.24 st` 降至 `−1.94 st`**（与正确英音 `−2.01 st` 轮廓一致）。

## 二、回扫范围与结果

使用本目录随附的 **`stress_vowel_gate.py`** 回扫已有全部批次共 **2,739** 条重音敏感词音频：
- `course-3050`（`a966bae14`，`1,481` 条）
- `otter-dictionary-batches-1-2`（`2e113e769`，`784` 条）
- `otter-dictionary-batch-3`（`9008c3506`，`455` 条）
- `heteronym-relisten`（`af1f88b6d`，`19` 条；已修项去重，不重复返工）

排除 `audio/heteronym-relisten` 已修项（`contrast`、`suspect`、`export`、`decrease`、`conflict`、`contract`、`absent`、`refund`）后，经 `read_file` 亲耳试听确认 **14 条** 真实重音错读并全部重录修复：

| 原批次 | 原编号 / 词 | 口音 | 目标音标 | 原 `w2v` / `ΔF0` | 修复引导文本 | 状态 |
| --- | --- | --- | --- | --- | --- | --- |
| `course-3050` | `3599` `recall` | 美 | `/rɪˈkɔːl/` | `ɹiːkɑːl` / `+5.24` | `rih-CALL.` | 已复听通过（`ɹɪkɑːl` / `−1.94`） |
| `course-3050` | `463` `research` | 英 | `/rɪˈsɜːtʃ/` | `ɹiːsɜːtʃ` / `+7.22` | `rih-SEARCH.` | 已复听通过（`+1.92`） |
| `course-3050` | `5903` `relay` | 英 | `/rɪˈleɪ/` | `ɹᵻleɪ` / `+5.49` | `rih-LAY.` | 已复听通过 |
| `course-3050` | `5904` `relay` | 美 | `/rɪˈleɪ/` | `ɹiːleɪ` / `0.0` | `rih-LAY.` | 已复听通过（`ɹᵻleɪ`） |
| `course-3050` | `2974` `survey` | 美 | `/sərˈveɪ/` | `sɜːveɪ` / `+5.53` | `sur-VEY.` | 已复听通过 |
| `course-3050` | `2279` `transport` | 英 | `/trænˈspɔːt/` | `tɹænspɔːɹt` / `+9.25` | `tran-SPORT.` | 已复听通过 |
| `course-3050` | `2280` `transport` | 美 | `/trænˈspɔːrt/` | `tɹænspɔːɹt` / `+6.71` | `tran-SPORT.` | 已复听通过（`−3.21`） |
| `course-3050` | `1965` `impact` | 英 | `/ɪmˈpækt/` | `ɪmpækt` / `+8.47` | `im-PACT.` | 已复听通过 |
| `course-3050` | `1966` `impact` | 美 | `/ɪmˈpækt/` | `ɪmpækt` / `+5.07` | `im-PACT.` | 已复听通过 |
| `batch-1-2` | `OD0199` `researcher` | 英 | `/rɪˈsɜːtʃə/` | `ɹiːsɜːtʃɚ` / `+9.25` | `rih-SUR-chuh.` | 已复听通过（`ɹɪsɜːtʃə` / `−2.27`） |
| `batch-1-2` | `OS0007` `discount` | 英 | `/dɪsˈkaʊnt/` | `dɪskaʊnt` / `+9.22` | `dis-COUNT.` | 已复听通过（`+1.67`） |
| `batch-1-2` | `OS0007` `discount` | 美 | `/dɪsˈkaʊnt/` | `dɪskaʊnt` / `+13.57` | `dis-COUNT.` | 已复听通过（`+3.32`） |
| `batch-1-2` | `OD0170` `subject` | 英 | `/səbˈdʒekt/` | `sʌbdʒɛkt` / `+9.74` | `sub-JECT.` | 已复听通过 |
| `batch-1-2` | `OD0167` `perfect` | 英 | `/pəˈfekt/` | `pɜːfɛkt` / `+11.96` | `puh-FECT.` | 已复听通过 |

## 三、永久防复发规则（后续批次必跑）

1. **禁止折叠音长与弱读**：前缀元音校验不再把 `/iː/` 与 `/ɪ/` 合并，且只匹配 `wav2vec2` 的**第一个元音**（`stress_vowel_gate.py` 已修复该误报）。
2. **强制 `ΔF0` + `ΔdB` 联合检测**：所有非首重读双音节词及常见名/动异重读前缀词（`re-`、`de-`、`be-`、`pre-`、`ex-`、`ad-`、`con-`、`com-`、`pro-`、`per-`、`sub-`、`trans-`、`im-`、`in-`、`dis-`）必须过 Praat 基频差门禁。
3. **重录后强制复听**：交付脚本断言 **100% 最终替换文件** 的精确路径出现在 `transcript_full.jsonl` 的 `read_file` 记录中，0 未听不得落盘或推送。
4. **词表源头补充建议**：名词义项词条（如 `n. 产品召回` 的 `recall`、以及 `research`、`refund`、`discount`、`impact`、`survey`、`transport`、`relay`）建议词典端同时核对是否需要补充美音名词重读变体，以避免单音标覆盖多词性导致歧义。
5. **拼写引导禁忌**：实测 `suhb-` 会读出 `sohb-`，`uhd-` 会逐字母拼出 `U-H-D`；应改用 `sub-JECT.`、`puh-FECT.`、`rih-CALL.`、`ad-VERSE.` 等自然音节拼写。

## 四、交接备注

- **Batch 4** 已单独交付在 `audio/otter-dictionary-batch-4` @ `a937b6352`（6,199/6,199 条），且在交付前已用同套重音门禁拦下并修复 `OD6053-us adverse`、`OD4948-uk/us migrate`、`OD5148-uk vaccine`、`OD4312-uk frustrate`。
- 本分支仅新增 `data/vocabulary/audio-production/stress-rescan-fixes/` 增量补丁（含 `old_sha256`、`new_sha256`、`pronunciation_id` 与 `original_file`），方便挂录音线程按原批次精准替换。
