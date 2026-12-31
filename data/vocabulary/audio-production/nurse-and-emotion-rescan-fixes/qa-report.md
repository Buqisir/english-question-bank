# `eleven_v4` NURSE 元音、情绪气声与脑洞盲区全库复查及共性报告

- **补丁分支**：`audio/nurse-and-emotion-rescan-fixes`（基于 `audio/crossread-rescan-v2-fixes` @ `1be07f2b8`，未改动 `main` 或任何已冻结分支）
- **补丁目录**：`data/vocabulary/audio-production/nurse-and-emotion-rescan-fixes/`
- **修复总量**：**130 条 MP3**（`manifest.csv` 共 130 条记录 + 表头，LF 换行；全部 `ffprobe` 校验通过：`mp3 / 44100 Hz / mono / 128 kbps CBR`、`-map_metadata -1`、总时长均 `>= 0.25s`，合计 `1,852,906` 字节 / 约 `1.77 MB`）
- **合成与裁剪**：`eleven_v4`，`language_code="en"`，`stability=0.95`，`similarity_boost=0.75`，英音 `JBFqnCBsd6RMkjVDRZzb`，美音 `cgSgspJ2msm6clMCkdW9`；全部采用前后中性载体句 + `with-timestamps` 静音谷裁剪，消除句末降调/vocal fry 与前缀粘连。
- **验收覆盖**：**130 / 130（100.0%）** 已通过 `read_file` 原声波形复听、`ffprobe` 规格检查、Praat 声学统计与 `wav2vec2-lv-60-espeak-cv-ft` 音素复核。

---

## 一、本批修复分布（130 条）

| 类别 (`category`) | 条数 | 代表问题 |
| --- | ---: | --- |
| `emotion_whisper_acting` | 98 | 美音女声戏剧化耳语/气声/低音 vocal fry（含 `4157-am suspect`、`OD8820-am out of breath`、`OD8746-am keep a secret`、`OD0857-am pass away`、`OD1886-am speechless`、`OD0912-am unpleasant`、`OD1036-am get lost`、`5245-am cute` 及英音叹气 `OD4638-br uh`） |
| `french_accent_leak` | 8 | 法语鼻化元音/小舌音 `ʁ`（`OD2049-br genre`、`OD4821-br entrepreneur`、`OD6761-br entrepreneurial`、`OD3142-br gourmet`、`OD3182-am ensemble`、`OD2577-br renaissance`、`OD6044-am Grand Prix`、`OD7368-br year-on-year`） |
| `consonant_misread` | 8 | `Whisper small.en` + `wav2vec2` 双重确认的首辅音/词形误读（`OD5010-br blindly`→`"Glindly"`、`OD3827-br pom-pom`→`"Tom-Pom"`、`OD4657-br bare`→`"There"`、`OD7072-am picker`→`"Ticker"`、`793-br bear`、`5370-am wool`、`853-br warm`、`2941-br hair`） |
| `multilingual_trilled_r` | 5 | 欧陆/意大利/斯拉夫弹颤音或闯入 `r`（`4420-br drama`、`OD2377-br reread`、`OD4104-br mozzarella`、`OD4448-br podcast`→`"prodcast"`、`OD7281-br triathlon`） |
| `asian_loan_leak` | 4 | 汉语声调切音（`OD3873-am/br siheyuan`、`OD6402-am/br qipao`） |
| `nurse_vowel_defect` | 4 | NURSE `/ɜː/` 错读（`4292-br interpret`→`ɪntɛrprɪt`、`4095-am dessert`→`"Dezort"` `dɪzɔːɹt`、`OD5704-am/br erhu`） |
| `acronym_misread` | 2 | 缩写误读（`5590-am AD`→`"uh-dee"`、`4718-br OK`→`oʊkaɪ`） |
| `source_ipa_alignment` | 1 | 按 Owner 明确要求将 `OD7387-am either` 从 `/ˈiːðər/` 对齐至源音标 `/ˈaɪðər/` |

按源批次分布：`course-3050` **28**、`batch-1-2` **19**、`batch-3` **16**、`batch-4` **40**、`batch-5` **27**。

- **美音修复前后声学对比（`n = 107`）**：
  - 修复前：严重子集典型 `F0 = 82–127 Hz`、`fry_frac = 0.50–0.89`、`act_rms = 0.027–0.048`（或正常基频耳语 `rms_diff_pair_db = -6.0 ~ -9.3 dB`）。
  - 修复后：见 `manifest.csv`（中位 `F0 = 196.9 Hz`、中位 `fry = 0.085`、中位 `act_rms = 0.0647`）。
- **专项队列结项**：`B5b_uk_yod_td` **42 / 42** 已全部耳听核对完毕，**0 条真实美音 yod-drop 串读**（全部为标准英音保留 `/j/` 或腭化 `/tʃ, dʒ/`）。

---

## 二、`eleven_v4` 高频共性错读总结（核心结论）

基于全库 **26,486** 条音频的排查（含 `crossread-rescan-v2`、`nurse`、`pure-acoustic emotion` 与脑洞盲区 `H1–H10`），`eleven_v4` 的错误不是随机噪声，而是集中在 **6 大可预测机制**：

### 1. 多语种底座导致的“外语代码切换”（最隐蔽）
`eleven_v4` 在遇到词源为法/意/汉/欧陆语或携带 `direct_ipa` 的词时，会自动切入非英语音系：
- **法语鼻音 & 小舌音 `ʁ`**：`France`、`ensemble`（英/美）、`genre`、`entrepreneur`、`entrepreneurial`、`gourmet`、`renaissance`、`Grand Prix`，甚至 `direct_ipa` 下的普通词 `year-on-year`（`jeɑ̃njɛ`）。
- **汉语声调切音**：`guzheng`、`pinyin`（batch-5）、`siheyuan`、`qipao`、`erhu`。
- **欧陆弹音/颤音 `r` & 意大利语元音**：`interpret`（`ɪntɛrprɪt`）、`drama`（`dramɐ`）、`reread`（`rɨrɨd`）、`mozzarella`（`motserela`）、`triathlon`（`trɔɨaθlɔm`）、`podcast`（闯入 `r` 变 `"prodcast"`）。
- **关键信号**：在 `wav2vec2-lv-60-espeak-cv-ft` 输出中，英音正常的 `r` 几乎总是 `ɹ`；**英音出现裸 ASCII `r`（无 `ɹ`）往往是弹音/颤音或闯入 `r` 的强信号**（本次实测 `drama/reread/mozzarella/podcast/triathlon` **5/5 命中**）。

### 2. 英音 `/ɜː/`（NURSE）漂移率显著高于美音（约 4.3×）
- `course-3050 + batch-1..4`：英音 `86 / 370 (23.2%)` vs 美音 `20 / 387 (5.2%)`（**4.5×**）。
- `batch-5`（基于 `0b05d273a` 实测重跑）：英音 `11 / 59 (18.6%)` vs 美音 `4 / 64 (6.3%)`（**3.0×**）。
- **五批合并**：英音 **`97 / 429 (22.6%)`** vs 美音 **`24 / 451 (5.3%)`**（**4.3×**）。
- 高触发前导音素（`c3050 + b1..4`, `n >= 20`）：`/h/+ɜː` **41.9% (13/31)**、`/l/+ɜː` **23.1% (6/26)**、`/n/+ɜː` **20.7% (6/29)**、`/m/+ɜː` **18.4% (7/38)**、词首 **`/ˈ/+ɜː` 17.2% (5/29)**、`/b/+ɜː` **14.5% (9/62)**、`/k/+ɜː` **14.3% (4/28)**、`/t/+ɜː` **10.3% (7/68)**、`/p/+ɜː` **8.2% (6/73)**、`/w/+ɜː` **7.8% (12/153)**。
- 真错只占其中少数（因 `w2v` 把 RP `/ɜː/` 系统性偏听成 `/ɑː, a, œ/`，如抽检 `10` 条 `open_ɑ_a_æ` 全部耳听 PASS），但真正的缺陷集中在 `er_ɛr_interpret_class`（`interpret`、`entrepreneurial`）、`back_round_o_ɔ`（`4095-am dessert` → `"Dezort"`）和借词 `erhu`。

### 3. 美音女声（Jessica）极端“演戏”：耳语 + vocal fry（旧词表盲区）
- 严重偏向美音女声：纯声学异常（无词表）`score >= 5.0` 在 `c3050 + b1..4` 共 **252 条美音**（`>= 8.0` **176 条**，`>= 10.0` **74 条**），而英音男声仅 **5 条**（`>= 8.0` **0 条**）。
- 旧 `ranked_us_emotion_words.csv` 依赖 `is_emo` 词表，漏掉了 **`23 / 74`（31%）** 高分异常（含 `4157-am suspect`、`OD6205 expo`、`OD5303 reef`、`OD0180 decrease`、`OD4654 as good as`、`OD5912 seek for`）。
- **四类语义高发区**：
  1. 秘密/安静词：`whisperer`、`keep quiet`、`keep a secret`、`peace and quiet`、`speechless`、`after dark`
  2. 悲伤/疲惫/痛苦词：`pass away`、`in despair`、`teary-eyed`、`disheartened`、`exhausted`、`out of breath`、`tiring`、`heaviness`、`sinking feeling`、`fall apart`、`suffer`、`tragic`、`distressed`、`distress`、`disturbing`、`aching`、`disappoint`
  3. 悬疑/危险/警惕词：`suspect`、`suspicious`、`mysterious`、`questionable`、`threatening`、`frightening`、`slip away`、`slip up`、`freezing`、`tough-looking`、`drunk`、`weak-kneed`、`shakily`
  4. 温柔/亲密/叹词：`peaceful`、`peacefully`、`peace offering`、`first love`、`I love you`、`lots of love`、`sweetness`、`baby`、`delight`、`softening`、`have a heart`、`oh`、`I wish`、`gosh`、`excuse me`
- **还有一类“正常基频耳语”**：`OD1036 get lost`（`f0=190.6 Hz, dRMS=-7.69 dB`）、`OD0912 unpleasant`（`f0=191.6 Hz, dRMS=-6.97 dB`）、`OD8820 out of breath`（`f0=180.5 Hz, rms=0.0365`）——基频不掉，只掉音量与谐噪比，单靠 `F0` 得分极易漏掉，因此 `emotion_prosody_gate_v2.py` 加入了 `act_rms` 与 `pair_drms_db` 双触发。

### 4. 重音翻车与英美互串（见 `crossread-rescan-v2` @ `1be07f2b8`）
- 61 对英美主重音位置不同的词（如 `café`、`cliché`、`decor`、`locate`、`upload`、`rotate`、`relocate`、`frustrate`、`lemonade`、`plateau`）极易被读成另一口音的重音。

### 5. 首辅音吞音/置换与缩写误读（`direct_ipa` 与 `regen_*` 高发）
- 通过 `H9`（首辅音强差异）+ `Whisper small.en` 双重交叉校验，在 `131` 条高疑样本里精准捞出 `8` 条真首辅音错读（如 `OD5010-br blindly`→`"Glindly"`、`OD3827-br pom-pom`→`"Tom-Pom"`、`OD4657-br bare`→`"There"`、`OD7072-am picker`→`"Ticker"`）及 `2` 条缩写错读（`5590-am AD`→`"uh-dee"`、`4718-br OK`→`oʊkaɪ`）。

### 6. 质检工具本身的系统性偏差（务必先排雷再判错）
- **`wav2vec2-lv-60-espeak-cv-ft`**：RP `/ɒ/→/ɑː/`、RP `/ɑː/→/æ/`、RP `/ɪə/→/iːə/`、RP `/eə/→/ɛ/`、RP `[t]→[ɾ]`、RP `[nj]→[n]` 与腭化 yod、RP `/ɜː/→/ɑː, a, œ/`、美音卷舌 `[ɜːr/ɑːr/ɔːr]→[ɜː/ɑː/oː]`、美音闪音 `[ɾ]→` ASCII `r`、短英词末尾强行预测汉语声调数字 `5`（`call→khɑu5`、`show→ɕɑu5`）。
- **Praat 基频地板**：`pitch_floor=55 Hz` 与更高地板会造成声门压嗓/vocal fry 段的八度跳变（如 `OD0291 so … that` 旧扫描 `107.9 Hz` vs 新 `211.0 Hz`），必须在门禁中固定 `pitch_floor=55` 并与 `act_rms`/`pair_drms_db` 联用。
- **旧快照污染风险**：`all_26486_emotion_stress.csv` 中 `batch-5` 指向的是未合并 `127` 条修复前的旧 `plain_b5` 音频，本次已通过读 `batch-5` `manifest.csv` 并对磁盘当前 `0b05d273a` 文件重跑 Praat + `wav2vec2` 纠正（未重复重录已修复的 `OD8297/OD7709/OD7652/OD7846/OD9368/OD7597/OD10049`）。
- **合成重录避坑**：
  - 禁用全大写重拼（`TURM`/`UHD`/`KOR` 会被逐字母拼读）。
  - 避免易触发汉语的拼音式重拼（`"zhon-ruh"` 在 `genre` 中实际触发了汉语 **`"刃日"`**！）。
  - `"To present"` / `"It is entrepreneurial"` 易与前词连读导致裁剪吃掉首音素 `/p/` 或 `en-`；改用**带冒号停顿的载体句**（如 `"Dictionary entry: ... Next."`）并用 `prev_end` 到 `t_s` 之间静音谷裁剪；遇异读动词（如 `776-am present`）用 `"Dictionary entry: pre zent. Next."` 锁定动词重音 `/prɪˈzent/`。

---

## 三、脑洞盲区雷达（`H1–H10`）结果总览

针对全库 `26,081` 条活跃音频设计了 9 个专项假设，其中对 `c3050 + b1..4` 的 `131` 条综合高疑样本跑了 **`Whisper small.en` + `wav2vec2` 双盲比对**（`25` 条 `Whisper != word` + `5` 条 `H1_foreign`）：

- **`H1`（外语/亚洲借词泄漏）**：命中 `12` 条真缺陷（`8` 法语 + `4` 汉语，已全部修复）；确认短英词的 `5` 声调后缀多为 `wav2vec2` 偏差。
- **`H2`（缩写/数字/变音符，22 条）**：抓出 `5590-am AD`（`"uh-dee"`）与 `4718-br OK`（已修复）；确认 `OD0125-br BCE`、`OD0151-br CE`、`5628-am PE` 清晰正常。
- **`H3`（极端时长比 `>=1.75` / `<=0.56`，12 条）**：未发现漏截/严重粘连，已通过 `Whisper` 核查。
- **`H4`（静默字母陷阱 `kn/wr/ps/gn/mb/bt/stle/sten/l/h/p/w`）**：仅 `2` 条命中，均为动词 `buffet` `/ˈbʌfɪt/`（`t` 本该发音），0 错。
- **`H6`（超高音/喊叫/叹词）**：抓出 `5245-am cute`（`Whisper: "Cute!"` 夸张语气，已修复）；其余多为短清塞音词八度倍频伪影与正常高音调短语。
- **`H8`（英音词尾/闯入 `r`）**：绝大多数为 `wav2vec2` 偏差，真缺陷被 `uk_literal_trilled_r`（裸 ASCII `r`）精准捕获。
- **`H9`（首辅音强互换）**：经 `Whisper small.en` 过滤后，精准锁定 `8` 条真缺陷并全部修复；确认 `OD3069-br misread`、`1461-br poor` 正常。

---

## 四、可复用门禁脚本

- [`nurse_vowel_gate.py`](nurse_vowel_gate.py)：NURSE `/ɜː/` 漂移分类 + 英音裸 ASCII `r` + 外语音素/汉语声调检测（`py_compile` + 自测 PASS）。
- [`emotion_prosody_gate_v2.py`](emotion_prosody_gate_v2.py)：无词表纯声学演绎/耳语/vocal fry 门禁（`severe_whisper`、`severe_low_fry`、`triage_high` 三级，固定 `pitch_floor=55`；`py_compile` + 自测 PASS）。

---

## 五、未覆盖尾部与源表待确认项（如实披露）

1. **未逐条耳听的尾部**：
   - 美音 `emotion` 中度区（`score 5.0–10.0` 且未触发本次严重阈值的条目）：抽检 `[8, 10)` `10` 条中约 `4/10` 有明显压低音量/气声（`dRMS <= -3.0 dB`），`[5, 8)` 抽检 `5` 条也检出正常基频耳语（最严重者已纳入本次 `act_rms <= 0.038` / `dRMS <= -6.0` 修复）。
   - 英音 `open_ɑ_a_æ` 类 NURSE 命中：抽检 `10` 条全数 PASS，未逐条耳听剩余约 `38` 条（以及 `batch-5` 已复听 `13` 条）。
   - `batch-5` 未重新跑 `H1–H10` 全量 `Whisper small.en` 盲扫（其本身在交付前已完成 `533/533 watchlist` 耳听与 `127` 条修复）。
2. **源音标/通行变体差异（未改动源 CSV）**：
   - `batch-4 OD6041-am zebra`（读通行美音 `/ˈziːbrə/`，源表写 `/ˈzebrə/`）
   - `course-3050 4280-br version`（读 `/ˈvɜːʒən/`，源表写 `/ˈvɜːʃən/`）
   - `batch-5 OD7844 diesel`（读通行 `/ˈdiːzəl/`，源表写 `/ˈdiːsəl/`）
   - `batch-3 OD3856-br mischief`、`batch-3 OD3868-am regression`（前序报告已记录）
   - 说明：`batch-4 OD7387-am either` 已按 Owner 本轮明确指令对齐为源音标 `/ˈaɪðər/`。
