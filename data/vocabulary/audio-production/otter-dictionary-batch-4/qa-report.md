# 獭獭词典第四批录音交付与质检报告

- **源清单提交**：`claude/project-thread-vyv5pt` @ `d00aacdfb`（`OD4304`–`OD7403`，3,100 词条 / 6,199 条音频；`OD7389 from` 仅录美音 `/frɑːm/`）
- **交付分支**：`audio/otter-dictionary-batch-4`
- **成功 / 失败**：**6,199 / 6,199 成功，0 失败**（`manifest.csv` 共 6,200 行 LF 换行，保留 `pronunciation_id` 与 `also_pronunciation_ids`）
- **音频规格**：`mp3`，`44100 Hz`，单声道，`128 kbps CBR`（`-map_metadata -1`），全部 `> 1 KB`，无缺失、无多余文件，总计 `119,971,282` 字节（约 `114.4 MB`）
- **声音与模型**：英音 George（`JBFqnCBsd6RMkjVDRZzb`），美音 Jessica（`cgSgspJ2msm6clMCkdW9`），`eleven_v4`，`language_code: "en"`，`similarity_boost: 0.75`，直连 REST API（未提交或打印任何密钥）

## 一、生成方式分布（最终落盘 `manifest.csv`）

| method | 条数 | 说明 |
| --- | ---: | --- |
| `direct_ipa` | 4553 | 按源 `ipa` 直接合成 |
| `direct_phrase` | 1326 | 短语自然连读，不读 `reading_note` |
| `neutral_entry_crop` | 69 | `Dictionary entry: <word>.` 载体裁剪（去情绪/防误读/防吞尾音） |
| `het_dual_ctc_pick` | 61 | 同形异读词（含 R2 重音修复），无连读短语载体 |
| `neutral_phrase_crop` | 58 | `Phrase: <phrase>.` 载体裁剪（中性词典腔） |
| `respelling` | 39 | 英语拼写重音/音质引导（如拼音词/外来词/异重读） |
| `weak_form_inline_ipa` | 37 | 弱读词（`OD7378–OD7403`）内联 `/IPA/` |
| `inline_ipa` | 22 | 精确内联 `/IPA/`（如 `OD5229-uk glacier`、`OD4934-uk implant`） |
| `weak_form_crop` | 10 | 顽固弱读词 `Say ...` 载体裁剪（`OD7381-uk`、`OD7388-uk`、`OD7393-us`、`OD7394-uk`、`OD7397`、`OD7398`、`OD7400`） |
| `abbrev_expanded` | 6 | `vs` / `mm` / `kwh` 读全称 |
| `ellipsis_silence_gate` | 6 | `OD4964`、`OD5973`、`OD6482`（省略号停顿数字静音门控，无吸气声） |
| `acronym_spaced` | 4 | `LED` / `fmri` 逐字母朗读 |
| `weak_form_respelling` | 4 | 弱读词拼写引导 |
| `homophone` | 2 | `OD5716 feat`（英美均用 `feet.` 规避 TTS 扩展为 `featuring`） |
| `splice_neutral` | 2 | `OD7036 oh my` 中性拼接 |

## 二、质检口径与覆盖（严格基于日志核实）

- **全量自动化扫描（6,199 / 6,199）**：
  - `Praat`（时长、RMS、削波、中位基频 `F0`、内部静音隙）
  - `wav2vec2-lv-60-espeak-cv-ft`（Apple M4 MPS 音素解码，对齐源 `ipa` / `espeak-ng` 短语参考）
  - `faster-whisper base.en` 全量转写（6,199 条）+ `small.en` 复核（573 条触发 `wh_base_miss`；最终 `small_miss=274`，排除 `watchlist` / 同音词 / 英美拼写差异后 `137` 条逐条排查）
  - 扩展/截断扫描：专项排查词条音节差 `>= 3`，精准拦截 `OD5716 feat`（误读 `featuring`）与 `OD6799 fig`（误读 `figure`）
  - **新增 `recall` 类重音与前缀元音拉长门禁（`stress_vowel_gate.py`，393 条敏感词）**：不再合并 `/iː/` 与 `/ɪ/`，并增加 Praat 双音节 `ΔF0` 与 `ΔdB` 联合判定，在交付前拦截 `OD6053-us adverse`、`OD4948-uk/us migrate`、`OD5148-uk vaccine`、`OD4312-uk frustrate`
  - 首轮预生成统计：`{'wh_base_miss': 573, 'high_per': 165, 'short_per': 50, 'foreign_phone': 47, 'stretched': 32, 'init_swap': 21, 'f0_ext': 15, 'coda_swap': 13, 'f0_high': 12, 'ellipsis': 6, 'low_rms': 4}`
- **亲耳波形试听（`read_file`，仅计 Batch 4 `OD4304–OD7403`，直接依据 `transcript_full.jsonl` 精确统计）**：
  - **`652` 次** Batch 4 MP3 试听调用，涵盖 **`652` 个**唯一音频路径、**`567` 个**唯一 `item_id-accent` 条目。
  - **`watchlist.csv` 全覆盖**：**`463 / 463`（232 词条，100.0%，0 遗漏）**。
  - **最终替换文件全覆盖**：**`305 / 305`（100.0%，0 未听）**；另加 5 条原地门控省略号短语全部亲耳确认。
  - 注：`read_file` 返回波形时附带 `part_0` 辅助转写文本；实际判断以波形听感为主，并结合 `wav2vec2`、`Praat`（`F0`/`dI`/`dB`）与 `Whisper` 交叉核验。

## 三、重点修复清单（R2 / R3 代表项）

1. **缩写/短词被 TTS 擅自展开（重大缺陷）**
   - `OD6799-uk/us fig`（`/fɪɡ/`）：裸读被展开为 `"figure"` → `Dictionary entry: fig.` 修复并复听确认。
   - `OD5716-uk/us feat`（`/fiːt/`）：裸读及 `Dictionary entry: feat.` 均被展开为 `"featuring"` → 改用同音词 `"feet."` 修复并复听确认。
2. **新增重音门禁拦截（交付前预防 `recall` 类错误）**
   - `OD6053-us adverse`（源 `/ədˈvɜːrs/`）：首轮读作美式常见首重 `/ˈædvɜːrs/` → 改为 `ad-VERSE.` 并复听确认。
   - `OD4948-uk/us migrate`（源 `/maɪˈɡreɪt/`）：英美首轮均读作 `/ˈmaɪɡreɪt/` → 改为 `my-GRATE.` 并复听确认。
   - `OD5148-uk vaccine`（源 `/vækˈsiːn/`）：英音首轮读作 `/ˈvæksiːn/` → 改为 `vak-SEEN.` 并复听确认。
   - `OD4312-uk frustrate`（源 `/frʌˈstreɪt/`）：英音首轮读作 `/ˈfrʌstreɪt/` → 改为 `fruh-STRATE.` 并复听确认。
3. **非 `watchlist` 真实错读 / 辅音替换 / 情绪**
   - `OD5543-us screening`（误读 `"screaming"`）→ `Dictionary entry: screening.`
   - `OD5732-uk get the hang of something`（误读 `"hand"`）→ `Phrase: get the hang of something.`
   - `OD5229-uk glacier`（误读美音 `/ˈɡleɪʃə/`）→ `/ˈɡlæsiə/.`
   - `OD5896-uk/us retain`（尾音偏 `m` `"retame"`）、`OD5194-uk crane`（尾音偏 `m`）、`OD5282-us netizen`、`OD4798-us backup`、`OD4799-us baggage`、`OD6858-us halve`（尾音带多余元音）、`OD4656-us awe`（叹气情绪）、`OD6618-us bingo`（过度兴奋）、`OD6314-us mama`（气声偏重）→ 均以 `Dictionary entry:` 稳定度 0.92–0.95 修复并复听。
4. **`watchlist` 细调与复听确认**
   - 感叹/拟声/夸赞：`OD4682-uk hum`、`OD4638-us uh`、`OD5327-us stop it`、`OD5233-us great job`、`OD6266-us I love you`、`OD4311-us can't wait`、`OD6210-us fight back tears`、`OD7036-uk/us oh my`（中性拼接）。
   - 省略号：`OD6482-us such … as` 重录并裁剪为 `0.42s` 纯数字静音停顿。
   - 外来/拼音/易偏：`OD5054-uk hanfu`、`OD6402-us qipao`、`OD5704-us erhu`、`OD5684-uk debut`、`OD5906-uk salon`、`OD5290-us plateau`、`OD5260-uk leisurely`、`OD5712-us fatigue`、`OD4786-us visa`（浊化 `/z/`）。
   - 同形异读：`OD4479-uk overflow`、`OD4934-uk implant`、`OD6768-us escort`、`OD7123-uk/us rebound`。
   - 弱读（`OD7378–OD7403`）：`OD7381-uk at`、`OD7388-uk for`、`OD7393-us him`、`OD7394-uk his`、`OD7397-uk/us than`、`OD7398-uk/us that`、`OD7400-uk/us them`。

## 四、给源表的反馈（未改动源 CSV）

1. **常见英美双音标/重音差异**（本批录音均严格按源清单 `ipa` 录制，请词典端核实是否符合展示预期）：
   - `OD4948 migrate`：清单英美均标 `/maɪˈɡreɪt/`（美音常见 `/ˈmaɪɡreɪt/`）。
   - `OD5148 vaccine`：清单英音标 `/vækˈsiːn/`（英音常见 `/ˈvæksiːn/`）。
   - `OD4312 frustrate`：清单英音标 `/frʌˈstreɪt/`（英音亦常见 `/ˈfrʌstreɪt/`）。
   - `OD6053 adverse`：清单美音标 `/ədˈvɜːrs/`（美音常见 `/ˈædvɜːrs/`）。
2. **TTS 裸读自动展开风险词（建议后续批次加进 `watchlist`）**：`feat`（会展开成 `featuring`）、`fig`（会展开成 `figure`）。
3. **正常未报错复核项**：`OD5279 mm`、`OD5445 goalkeeper`、`OD6248 headteacher`、`OD6399 proofreading` 均为合法复合词次重音 `iː`；`OD7389 from` 仅录美音 `/frɑːm/` 1 条。

## 五、仍存轻微拿不准的条目（供抽听）

- `OD7393-us him`（弱读 `/ɪm/`）：`r2a` 无 `h` 且短促可用，元音略偏紧（介于 `/ɪ/` 与 `/iː/` 之间）。
- `OD6053-us adverse`（`/ədˈvɜːrs/`）：`r3b` 重音已明确落在 `-VERSE`，首音节 `ad-` 仍略饱满于纯弱读 `/ə/`。
- `OD6482-us such … as`：停顿已严格做 `0.42s` 数字静音，但 `such` 尾端淡出略偏紧。

## 六、长期防复发措施（源自 `course-3050 recall` 复盘）

1. 音素对比脚本不再剥离重音号、不再在前缀检测中合并 `/iː/` 与 `/ɪ/`。
2. 对所有非首重读多音节词（尤其 `re-`/`de-`/`be-`/`pre-`/`ex-`/`ad-`）强制跑 Praat `ΔF0` 与 `ΔdB` 联合检测（如 `stress_vowel_gate.py`），避免只看能量差或只靠 Whisper 放行。
3. 所有重录修复文件必须通过 `transcript_full.jsonl` 断言确实经过 `read_file` 复听，0 未听不得落盘交付。
