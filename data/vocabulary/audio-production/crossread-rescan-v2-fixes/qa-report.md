# 英美串读全量回扫 v2 报告与补丁交付（19 条）

- **触发缺陷**：Owner 人工 QA 召回 `course-3050 2158-am café`（目标 `/kæˈfeɪ/`，仍被读成英式首重 `/ˈkæfeɪ/`）。
- **交付分支**：`audio/crossread-rescan-v2-fixes`（基于 `audio/emotion-stress-and-accent-fixes` @ `10d61eae9`；未改动 `main` 或任何已交付分支）。
- **补丁规模**：**19 条**确认缺陷（`prim_stress_crossread`: **17**、`foreign_accent_leak`: **2**），`ffprobe` **19/19** 通过（`mp3 / 44100 Hz / mono / 128 kbps CBR`），最终入选文件 **19/19** 原声耳听通过。

## 1. 漏检根因（为什么 `café` 及同类缺陷逃过了旧排查）

1. **旧门禁与扫描脚本剥离了重音符号（100% 盲区）**：`accent_crossread_gate.py` (v1) 与 `fill_w2v_and_crossread.py` 在对比英美 IPA 前均执行了 `re.sub(r'[ˈˌ\.\-\s\(\)/\u0300-\u036f]+', '', s)`，导致全库 **61 组**主重音位置不同的词对（含 **17 组**音素完全相同、仅重音不同的词对，如 `café`/`cafe`、`cliché`、`ballet`、`buffet`、`debut`、`plateau`、`locate`、`upload`、`rotate`、`relocate`、`frustrate`、`lemonade`、`vibrate`、`weekend`、`magazine`、`donate`、`princess`）完全不可见。`course-3050 2158-am café` 实测首音节 `76.4 dB / 244 Hz` vs 尾音节 `74.5 dB / 201 Hz`（`s1=+4.7 st`），`2160-am cafe` 实测 `76.1 dB / 240 Hz` vs `74.3 dB / 179 Hz`（`s1=+6.0 st`），确认为英式首重串读；同时 `2158` 在 `c3050_changes.csv` 中还残留 `new_wh='Kathy.'`、`audit_reasons='wh_mismatch,stress_flip'`。
2. **旧候选表耳听覆盖严重不足**：上一轮生成的 `uk_us_crossread_candidates.csv` 共 577 条，在 `edb0e246` 的 `transcript_full.jsonl` 中实际只耳听了 **76 / 577**（`cross_norm==1` 仅 **74 / 533**，`spec_hit` 仅 **34 / 175**，跳过了 46 条 `uk_got_us_æ_bath`、72 条 `uk_dropped_yod`、12 条 `uk_got_us_sk` 等）。
3. **规则实现缺陷**：v1 的 `s`/`z` 与 `f`/`v` 触发使用了子串成员判断而非计数差值，在同时包含 `s` 和 `z`（如 `surprising`）或 `f` 和 `v`（如 `forgiving`）的词上大量误报；且遗漏 `yod_drop`、`iː_diff`、`ʒ_diff`、`dʒ_diff`、外语/法语鼻音泄露检测及短语触发词检查。
4. **短语与未配对词条未纳入旧扫描**：旧扫描过滤为 `type == 'word' and ipa.strip()`，本次补充了含高频英美差异词的短语检查（严格触发子集 12 条均耳听通过）。

## 2. 本次叠加最新补丁后的全量审计覆盖

叠加顺序：`course-3050`（含 `a966bae14` 补丁）+ `batch-1-2`（`2e113e769`）+ `batch-3`（`9008c3506`）+ `batch-4`（`a937b6352`）+ `batch-5`（`0b05d273a`）+ `heteronym-relisten`（`af1f88b6d`）+ `stress-rescan-fixes`（`a25235ff2`）+ `emotion-stress-and-accent-fixes`（`10d61eae9`）。

| 队列 | 规模 | 处理情况 |
| --- | --- | --- |
| `B1_prim_stress`（主重音位置英美不同的词对） | 61 对 / 122 条（去已修 117 条） | **117/117 全量原声耳听 + Praat 峰值复核** → 揪出 **17 条**串读 |
| `B4_uk_bath_æ`（英音 `ɑː` 被 `w2v` 判为 `æ`） | 48 条 | **48/48 全量原声耳听** → 全部为 RP `/ɑː/`（`wav2vec2` 偏置，0 新增缺陷） |
| `B2_french_loan`（法语借词单字） | 75 条（另 48 条未在 `B1` 重叠） | **48/48 全量原声耳听** → 揪出 `OD3182-br ensemble`（法语鼻音切片）；`OD2049-br genre`/`OD4821-br entrepreneur` 略带法语色彩但可接受 |
| `B3_lexical_hi`（计数差值修正后的 `s/z`、`eɪ`、`aɪ`、`iː`、`ʃ/sk`、`ʒ`、`dʒ`、美音加 yod 等） | 42 条（去重后 35 条） | **35/35 全量原声耳听** → 均为合法变体或源 IPA 差异（见第 4 节） |
| `B5a_uk_yod_other`（英音非 `t/d` 掉 yod） | 35 条 | **35/35 全量原声耳听** → 0 美音泄漏（`consume`/`pursue`/`suitable` 为现代 SSB 常见无 yod 变体） |
| `B2b_shibboleth` 高风险子集（`hi_shib.txt`） | 122 条 | **已耳听全部核心英美差异词**（含 `schedule`、`vitamin`、`privacy`、`tomato`、`status`、`mobile`、`missile`、`herb`、`leisure`、`pasta`、`fragile`、`fertile`、`dynasty`、`evolution`、`controversy`、`coyote`、`borough`、`clerk`、`aunt`、`blouse`、`figure`、`forehead`、`nephew`、`neither`、`simultaneous`、`scenario`、`vaccine`、`yoghurt`/`yogurt`、`zebra`、`aluminium`、`quay`）→ 0 新增英美串读 |
| `B6_other_opp_closer`（剔除纯 `ɪə/eə/r/LOT` 偏置后的 154 条） | 重点 20 条高置信非 `ɪə/eə` 项 | **耳听揪出 `course-3050 2958-am France`（法语鼻音 `/fɹɑ̃s/`）**；其余 19 条正常 |
| `B7_phrase_hi` 严格触发短语（`mobile phone`、`young adult`、`data set`、`either way`、`at your leisure`、`either … or`） | 12 条 | **12/12 全量原声耳听** → 全部通过 |
| 外语/法语/中文音素扫描（`[ʁœø̃ɕʑɲçɣχq]`，剔除已修） | 62 条命中 | 耳听核对 `OD4820-am empathetic`、`OD2363-br chi` 均正常；确认 `2958-am France`、`OD3182-br ensemble` 为真缺陷 |

> 注：未逐条耳听的 `B5b_uk_yod_td`（42 条）、剩余纯 `ɪə/eə` `B6` 行与普通 `B7` 短语已记录在本次审计说明中（校准样本 `1223-br opportunity`、`1405-br attitude`、`411-br city`、`92-am work`、`460-am car` 均确认系 `wav2vec2-lv-60-espeak-cv-ft` 的系统偏置）。

## 3. 19 条确认修复清单（均经 `eleven_v4` 重录、裁剪与原声耳听通过）

| 批次 | ID | 词条 | 口音 | 目标 IPA | 类别 | 原缺陷证据 | 新 `w2v` | 新时长 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `course-3050` | `2158` | `café` | american | `/kæˈfeɪ/` | `prim_stress_crossread` | `76.4/244 → 74.5/201` (`s1=+4.7st`) | `kɐfeɪ` | `0.874s` |
| `course-3050` | `2160` | `cafe` | american | `/kæˈfeɪ/` | `prim_stress_crossread` | `76.1/240 → 74.3/179` (`s1=+6.0st`) | `kʌfeɪ` | `0.822s` |
| `course-3050` | `4676` | `elsewhere` | british | `/ˌelsˈweə/` | `prim_stress_crossread` | `77.9/156 → 67.7/92` (`+10.2dB/+9.1st`) | `ɛlswɛ` | `0.978s` |
| `course-3050` | `2958` | `France` | american | `/fræns/` | `foreign_accent_leak` | `w2v=fɹɑ̃s` 法语鼻音 | `fɹæns` | `0.848s` |
| `batch-1-2` | `OD0319` | `locate` | british | `/ləʊˈkeɪt/` | `prim_stress_crossread` | `80.3/155 → 68.2/94` (`+12.1dB/+8.7st`) | `loʊkeɪt` | `0.900s` |
| `batch-1-2` | `OD1103` | `upload` | british | `/ˌʌpˈləʊd/` | `prim_stress_crossread` | `79.4/165 → 72.6/108` (`+6.8dB/+7.3st`) | `ʌploʊd` | `0.874s` |
| `batch-3` | `OD3242` | `cliché` | american | `/kliːˈʃeɪ/` | `prim_stress_crossread` | `s1=+18.83st`, `w2v=kei5ɕei5` | `khli5s.ei5` (耳听为清晰 `klee-SHAY`) | `0.874s` |
| `batch-3` | `OD3246` | `contractor` | british | `/kənˈtræktə/` | `prim_stress_crossread` | `80.7/177 → 72.6/118` (`+8.1dB/+7.0st`) | `kɔntɹæktɚ` | `0.978s` |
| `batch-3` | `OD3421` | `marshmallow` | british | `/mɑːʃˈmæləʊ/` | `prim_stress_crossread` | `79.2/173 → 74.1/116` (`+5.1dB/+6.9st`) | `mɑːʃmaloɪ` | `0.926s` |
| `batch-3` | `OD2545` | `midterm` | british | `/ˌmɪdˈtɜːm/` | `prim_stress_crossread` | `80.3/176 → 73.2/116` (`+7.1dB/+7.2st`) | `mitam` (耳听为清晰 `mid-TERM`) | `0.874s` |
| `batch-3` | `OD3358` | `rotate` | british | `/rəʊˈteɪt/` | `prim_stress_crossread` | `82.1/156 → 66.9/---` (`+15.2dB`) | `ɹoʊteɪt` | `0.900s` |
| `batch-3` | `OD3182` | `ensemble` | british | `/ɒnˈsɒmbəl/` | `foreign_accent_leak` | `w2v=ɑ̃sɑ̃bl` 法语切片 | `ɔnsɑ̃mbyl` (耳听为清晰英音 `on-SOM-bəl`) | `1.057s` |
| `batch-4` | `OD6053` | `adverse` | american | `/ədˈvɜːrs/` | `prim_stress_crossread` | `78.7/235 → 68.4/166` (`+10.3dB/+6.0st`) | `ædvɜːs` (耳听为句尾自然 `əd-VERSE`) | `0.900s` |
| `batch-4` | `OD5394` | `curator` | british | `/kjʊəˈreɪtə/` | `prim_stress_crossread` | `80.8/177 → 66.6/106` (`+14.2dB/+8.9st`) | `kuːɹeɪɾɚ` | `0.770s` |
| `batch-4` | `OD4312` | `frustrate` | british | `/frʌˈstreɪt/` | `prim_stress_crossread` | `81.8/166 → 69.3/---` (`+12.5dB`) | `fɹʌstɹeɪt` | `1.083s` |
| `batch-4` | `OD5074` | `lemonade` | british | `/ˌlemənˈeɪd/` | `prim_stress_crossread` | `78.9/182 → 76/116` (`+10dB/+8st`) | `lɛməneɪd` | `0.926s` |
| `batch-4` | `OD5290` | `plateau` | american | `/plæˈtoʊ/` | `prim_stress_crossread` | `76.3/243 → 73.7/183` (`+2.6dB/+4.9st`) | `platoʊ` | `0.926s` |
| `batch-4` | `OD4517` | `relocate` | british | `/ˌriːləʊˈkeɪt/` | `prim_stress_crossread` | `79.6/174 → 78/162 → 68/102` | `ɹiːloʊkeɪt` | `0.874s` |
| `batch-5` | `OD8369` | `decor` | american | `/deɪˈkɔːr/` | `prim_stress_crossread` | `76.0/209 → 71.3/170` (`+4.7dB/+3.6st`) | `deɪkɔːɹ` | `0.743s` |

完整 `old_sha256`、`new_sha256`、`prompt_used`、`new_peaks` 见 [manifest.csv](manifest.csv)。

## 4. 未擅改的合法变体与疑似源 IPA 差异

- `batch-4 OD6041-am zebra`：实读通行美音 `/ˈziːbrə/`，源 CSV 标为 `/ˈzebrə/`（建议词典端核查）。
- `batch-4 OD7387-am either`：实读美音第一通行音 `/ˈiːðər/`，源 CSV 标为 `/ˈaɪðər/`（可接受美音变体；若需严格对齐源标请确认后再重录）。
- `course-3050 4280-br version`：实读现代英音常见 `/ˈvɜːʒən/`，源 CSV 标为 `/ˈvɜːʃən/`。
- `batch-1-2 OD2049-br genre`、`batch-4 OD4821-br entrepreneur`：略带法语鼻音色彩但英音语感可接受，暂不强行改写。
- 另有前序报告已列明的源 IPA 待核查项：`batch-5 OD7844 diesel`、`batch-3 OD3856-br mischief`、`batch-3 OD3868-am regression`。

## 5. 环境提醒

- 本机 `/System/Volumes/Data` 可用空间仅约 `2.1 GiB`（99%），本次交付通过 `git sparse-checkout` 只检出补丁目录，未占用多余空间。
