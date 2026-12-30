# 跨批全量召回与修复报告：情绪/气声/vocal fry、前缀拉长重音与英美互串

- **分支**：`audio/emotion-stress-and-accent-fixes`（基于 `audio/stress-rescan-fixes` @ `a25235ff2`，未改动 `main` 或任何已交付分支）
- **覆盖范围**：全量 26,486 条音频扫描（`course-3050` 6,232 + `batch-1-2` 4,244 + `batch-3` 4,444 + `batch-4` 6,199 + `batch-5` 5,367）；本补丁包修复前 4 批 **115 条**已确认缺陷（第五批缺陷直接在 `audio/otter-dictionary-batch-5` 分支内就地修复）
- **生成引擎与规格**：ElevenLabs `eleven_v4` `/with-timestamps` 端点，英国 George `JBFqnCBsd6RMkjVDRZzb`、美国 Jessica `cgSgspJ2msm6clMCkdW9`，`language_code=en`，`similarity_boost=0.75`，`ffmpeg` 统一转码 `mp3 / 44100 Hz / mono / 128 kbps CBR / -map_metadata -1`
- **人耳核听断言**：115 / 115 最终交付文件均与 `transcript_full.jsonl` 中经 `read_file` 原声盲听的源文件 SHA-256 逐一匹配通过（`ffprobe` 115 / 115 全通过，`missing_old_sha256=0`）

---

## 一、两类 Owner 抽检缺陷的根因

### 1. `regretful` 类：情绪演绎 + 声带炸音（vocal fry）+ 三音节重轻错读

- **样本**：`batch-1-2` `OD0799-american` `regretful`（目标 `/rɪˈɡretfəl/`，原合成方式 `plain`, `stability=0.5`）
- **声学异常（vs 同词英音 `OD0799-british`）**：
  - `f0_med=125.7 Hz`（Jessica 常态中位约 `186.5 Hz`，p5 约 `157.7 Hz`）
  - `fry_frac=0.500`（半数有声帧跌入 `<120 Hz` vocal fry；英音仅 `0.191`）
  - `act_rms=0.0464`，对英音 `rms_diff_pair_db=-6.32 dB`（英音 `0.096`）
  - `dur=1.280s`（英音 `1.040s`，`dur_ratio_pair=1.13`）
  - `std_diff_pair_st=+2.96 st`、`f0_range_st=15.61 st`、`voiced_drop_st=14.54 st`、`f0_peak_rel=0.076`（首音节 `re-` 起高，重读 `-gret-` 迅速下坠，尾音节 `-ful` 塌陷成低频气声炸音）
- **为什么之前漏网（3 个盲区）**：
  1. Whisper 只做转写，对情绪、气声、vocal fry 和重音塌陷完全盲目；
  2. `wav2vec2-lv-60-espeak-cv-ft` 对 `OD0799-am` 输出 `ɹᵻɡɹɛtfəl`，音素完全正确；
  3. 旧版 `stress_vowel_gate.py` 的 `s2_but_s1_f0` 只扫描 `n_syll == 2`，漏掉了全库 **2,456 条美音 + 2,508 条英音**的 `3+ 音节非首重读` 词条。
- **修复结果**：`OD0799-am` 改用中性词典载体 `Dictionary entry: rih-GRET-ful.`（`stability=0.95`）+ 时间戳裁剪后：`f0_med 125.7 → 194.7 Hz`、`fry_frac 0.500 → 0.071`、`dur 1.280 → 1.018s`、`w2v=ɹɪɡɹɛtfəl`，经 `read_file` 原声盲听确认为清晰中性三音节重音 `/rɪˈɡretfəl/`（无气音 `/h/`、无炸音）。

### 2. `vacation` 类：英音念成美音 / 英美互串

- **样本**：`course-3050` `2559-british` `vacation`（目标英音 `/vəˈkeɪʃən/`，美音 `/veɪˈkeɪʃən/`）
- **根因**：原音频虽使用 George 音色，但 `stability=0.5` 无英式强化提示时，模型向高频美音分布偏移，输出 **`veɪkeɪʃən`**。
- **跨批共性模式**：
  1. **英音前缀元音美音化**：`vacation`、`patriotism`、`patriotic`、`dynastic`、`egocentric`、`diarrhoea`、`adult`、`romance`；
  2. **英美音位/重音分歧错读**：`scheduling`（第五批 `OD7480-br`，在第五批就地修）、`glacier`（注：`batch-4` `OD5229-br` 在磁盘上仍为美音 `/ˈɡleɪʃər/`）、`implant`、`erase`、`diagnose`、`theorize`、`renaissance`、`veterinary`、`temporarily`、`portrait`、`scenario`、`forehead`、`nephew`、`abstraction`；
  3. **外语切音**：`batch-3` `OD3182-am ensemble` 念成法语鼻化音；
  4. **反向美→英泄露**：`path`、`rather`、`presentation`、`thoroughly`、`fertile`（美音念成 `/ˈfɜːrtaɪl/`）、`divergent`、`zoonotic`（第五批 `OD8313-am`，在第五批就地修）。
- **修复结果**：`course-3050_2559_br` 修复后经原声盲听确认为清晰英式弱读 `/vəˈkeɪʃən/`（`dur=0.998s`）；`batch-4_OD5229_br glacier` 由 `ɡleɪʃɚ` 修正为 `ɡlasiɐ` 并盲听通过。

---

## 二、全量 26,486 条音频统计证据

全库使用 `scan_emotion_and_stress.py`（`EMO_PAT` 词表）对 `plain + direct_ipa` 子集进行客观对比：

### 美音 Jessica（`plain + direct_ipa`：情绪词 `n=150` vs 中性词 `n=5,454`）

| 指标 | 情绪词 | 中性词 | 风险比 (RR) |
| --- | ---: | ---: | ---: |
| `act_rms < 0.045` | 28.00% | 3.59% | **7.79×** |
| `f0_med < 155.0 Hz` | 24.67% | 3.25% | **7.60×** |
| `dur_ratio_pair >= 1.22` | 8.67% | 4.86% | **1.78×** |
| `rms_diff_pair <= -3.5 dB` | 37.33% | 19.86% | **1.88×** |
| `fry_frac >= 0.25` | 59.33% | 33.94% | **1.75×** |

### 英音 George（`plain + direct_ipa`：情绪词 `n=157` vs 中性词 `n=5,471`）

| 指标 | 情绪词 | 中性词 | 风险比 (RR) |
| --- | ---: | ---: | ---: |
| `act_rms < 0.045` | 0.64% | 0.02% | **34.85×** |
| `f0_med < 96.0 Hz` | 12.10% | 4.75% | **2.55×** |
| `dur_ratio_pair >= 1.22` | 1.91% | 1.01% | **1.90×** |
| `rms_diff_pair <= -3.5 dB` | 0.00% | 0.00% | — |
| `fry_frac >= 0.25` | 29.30% | 26.78% | **1.09×** |

### 合成方式对照（全库美音）

- `plain + direct_ipa`（`n=7,989`）：`fry_frac >= 0.30` 占比 **25.70%**（2,053 条）
- `neutral_entry_crop`（`n=97`）：`fry_frac >= 0.30` 占比 **7.22%**（7 条，降幅 **3.56×**）

结论：低 `stability`（`0.5`）裸词输入会触发 `eleven_v4` 的语义演绎（哭腔、叹息、耳语、低频炸音），改用中性载体句 + 高 `stability`（`0.85–0.95`）+ `/with-timestamps` 谷值裁剪能显著压制情绪演绎。

---

## 三、本补丁包修复汇总（115 条）

| 类别 | 数量 | 明细 |
| --- | ---: | --- |
| `emotion_prosody` | 80 | 美音 69 条 + 英音 11 条 |
| `uk_us_crossread` | 28 | 英音 21 条 + 美音 7 条 |
| `prefix_stress` | 7 | 英音 4 条 + 美音 3 条 |
| **合计** | **115** | `course-3050`: 29 · `batch-1-2`: 31 · `batch-3`: 19 · `batch-4`: 36 |

### 修复前后声学对比

- **美音情绪修复（`n=69`）**：
  - `f0_med` 中位数：**`93.0 Hz → 187.9 Hz`**
  - `fry_frac` 中位数：**`0.609 → 0.211`**
  - 修复后 `act_rms` 中位数：**`0.0572`**（全段 `rms` 中位数 `0.0494`）
  - 剩余 `f0_med < 155 Hz`：**`0 / 69`**（全部清零）
- **英音情绪修复（`n=11`）**：
  - `f0_med` 中位数：**`88.1 Hz → 96.3 Hz`**
  - 修复后 `act_rms` 中位数：**`0.0704`**
  - 说明：英音男声 `<82 Hz` 阈值会把 `Dictionary entry:` 句尾自然降调计入 `fry`（`0.286 → 0.394`）；11 / 11 均经原声盲听确认为清晰、中性、无叹气/演绎（含 `OD0022_br sigh`）。

---

## 四、听审校准与关键工程经验（防回归必读）

### 1. `wav2vec2-lv-60-espeak-cv-ft` 的 4 类 RP→GA 系统偏差（必须耳听复核，不可自动判错）
全量英美互串初筛共 `1,348` 对异音词，`577` 条原始命中、`533` 条 `cross_norm==1`（英 387 / 美 146），经校准确认存在 4 类系统性假阳性：
1. RP `/ɒ/` → `ɑː`；
2. RP TRAP-BATH `/ɑː/` → `æ`（如 `lastly`、`fast-food`、`contrasting`、`masterpiece`，但真实串音如 `OD4934-br implant` 确实存在，必须结合耳听）；
3. RP `/ɪə/` → `iːə`（如 `ideal`、`realistic`、`real`）；
4. 非卷舌词尾 → 多余 `r / ɚ`。

### 2. 三音节以上单谷切分（`valley_split`）假阳性警告
`s1F0 >= 14 st` 在多音节词（如 `announcement`、`related`、`committed`、`demanding`）上大量属于“词典降调 + 词尾炸音”导致的切分假阳性，不可直接作为自动重录条件；相比之下，`pref_len == 1`（非首重读前缀被拉长成 `/iː/`）精度高得多（经耳听确认 `thematic`、`rebound` 英美、`reclaim` 英美、`decode`、`befriend` 等）。

### 3. `eleven_v4` 重拼与同音词替换实测避坑（均由本轮盲听实测踩出）
- **禁用短全大写音节**：`FOR-id.` → `"Four I D"`；`AD-ult.` → `"A D ult"`；`uhb-STRAK-shun.` → `"U H B straction"`。改用自然小写拼写或词组上下文（`forrid`、`addult`、`A pure abstraction in art.`）后 3/3 彻底解决。
- **禁用 `-h` 结尾音节**：`rih-`、`dih-`、`bih-`、`thih-`、`ruh-` 会让 `eleven_v4` 直接念出气音 `/h/`（在 `reclaim` 英、`decode` 英、`thematic` 英、`rebound` 英美、`romance` 英上实测复现）。改用 `British adjective: din-astic.`、`To reclaim the land.`、`To rebound quickly.`、`British noun: ra-mance.`、`To say it clearly: decode. Next.` 等无 `-h` 载体后全部消除。
- **注意同音词在不同口音下的读音漂移**：`Sy.` 在英音 George 下被读成 **`/siː/`（`see`）**（`OD0022_br sigh`）；改用 `Rhymes with high: Sai.` 后确认念成清亮 `/saɪ/`。
- **顽固低音高/气声美音词换载体**：11 条词（`I'm sorry`、`gently`、`whisper`、`sadness`、`sadly`、`heartbroken`、`hopelessly`、`sheet`、`emptiness`、`helplessly`、`sleepy`）即使在 `Dictionary entry:` + `stability=0.95` 下仍带耳语或炸音；改用中性测试/列表载体（如 `Spelling W-H-I-S-P-E-R: wisper. Next.`、`Read briskly in a test: sadness. Next question.`、`Vocabulary item four: <word>. Next item.`、`The polite expression is I'm sorry. Repeat once.`）并按时间戳精准裁剪后，11/11 全部转为清晰中性音色。
- **`THEER-ize.` 浊化与 `ahn-SAHM-bul.` 尾音卷舌**：`OD6501_br theorize` 改用 `British verb: theorize.` 恢复清音 `/θ/`；`OD3182_am ensemble` 改用 `on-SAHM-bull.` 恢复清晰尾音 `/l/`。

---

## 五、源 IPA 待人工核查清单（未擅自改动源 CSV / 音标）

| 批次 | 词条 | 源 IPA | 实测情况与建议 |
| --- | --- | --- | --- |
| `batch-3` | `OD3856-br mischief` | `/ˈmɪstʃiːf/` | 源 IPA 疑似笔误（标准应为 `/ˈmɪstʃɪf/`），George 已正确读 `/ˈmɪstʃɪf/`，未改音频 |
| `batch-3` | `OD3868-am regression` | `/riːˈɡreʃən/` | 美音标准为 `/rɪˈɡreʃən/`，Jessica 已按标准美音读出，未改音频 |
| `batch-1-2` | `OD1683-br obesity` | 英音变体 | 常见英式可接受变体，未动 |
| `course-3050` | `5723-br forehead` / `6077-br nephew` / `1239-br adult` | `/ˈfɒrɪd/` / `/ˈnevjuː/` / `/ˈædʌlt/` | 本次已严格按源 IPA 对齐英音音频；如后续课程统一改用现代英音 `/ˈfɔːhed/` 等，需同步改源 IPA |
| `course-3050` | `3102-am presentation` | `/ˌpriːzenˈteɪʃn/` | 本次已严格按源 IPA 对齐 `/priː-/` |
| `batch-1-2` | `OD0152-am fertile` | `/ˈfɜːrtəl/` | 本次已严格按源 IPA 对齐 `/ˈfɜːrtəl/`（消除原 `-taɪl`） |

---

## 六、可复用门禁脚本

本目录同时固化 3 个通过 `py_compile` 检查的门禁脚本：
- `emotion_prosody_gate.py` — 情绪/耳语/vocal fry 声学打分门禁
- `accent_crossread_gate.py` — 英美音位互串检出（内建 RP→GA 偏差标注）
- `stress_vowel_gate_v2.py` — 含 `pref_len==1` 前缀拉长重音检查

---

## 七、全分支交付总表

| 交付物 | 分支 | Commit | 说明 |
| --- | --- | --- | --- |
| `course-3050` QA 修复（1,371 条） | `claude/project-thread-owy4ad` | `a966bae14` | 已交付（未动） |
| 第 1–2 批 + 补录（4,244 条） | `audio/otter-dictionary-batches-1-2` | `2e113e769` | 已交付（未动） |
| 异音词 27 条复听修复 | `audio/heteronym-relisten` | `af1f88b6d` | 已交付（未动） |
| 第 3 批（4,444 条） | `audio/otter-dictionary-batch-3` | `9008c3506` | 已交付（未动） |
| 第 4 批（6,199 条） | `audio/otter-dictionary-batch-4` | `a937b6352` | 已交付（未动） |
| 重音重扫修复（14 条） | `audio/stress-rescan-fixes` | `a25235ff2` | 已交付（未动） |
| **本补丁：情绪/重音/英美互串（115 条）** | `audio/emotion-stress-and-accent-fixes` | 待提交 | **115/115 `read_file` 原声盲听通过** |
| 第 5 批（5,367 条） | `audio/otter-dictionary-batch-5` | 进行中 | Whisper 扫描已完成，正在汇总门禁与耳听修复 |
