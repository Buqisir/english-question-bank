# 獭獭词典第五批录音交付与质检报告

- **源清单提交**：`claude/project-thread-a2d5kd` @ `8dd2953dd`（`OD7404`–`OD10087`，2,684 条读音 / 5,367 条音频；含 `OD7404 an` 弱读 `/ən/` 与 `OD10087 vaccine` 仅英音 `/ˈvæksiːn/`）
- **交付分支**：`audio/otter-dictionary-batch-5`
- **成功 / 失败**：**5,367 / 5,367 成功，0 失败**（`manifest.csv` 共 5,368 行 LF 换行，按 `OD7404`–`OD10087` 数值排序，保留 `pronunciation_id`、`also_pronunciation_ids` 与 `reading_note`）
- **音频规格**：`mp3`，`44100 Hz`，单声道，`128 kbps CBR`（`-map_metadata -1`），全部时长 `>= 0.25s`，无缺失、无多余文件，总计 `114,754,311` 字节（约 `109.4 MB`）
- **声音与模型**：英音 George（`JBFqnCBsd6RMkjVDRZzb`），美音 Jessica（`cgSgspJ2msm6clMCkdW9`），`eleven_v4`，`language_code: "en"`，`similarity_boost: 0.75`，直连 REST API（未提交或打印任何密钥）

## 一、生成方式分布（最终落盘 `manifest.csv`）

| method | 条数 | 说明 |
| --- | ---: | --- |
| `plain` | 5220 | 裸词/短语按 `eleven_v4` 合成 |
| `ellipsis_silence_gate` | 20 | 10 条省略号停顿短语（数字静音门控，无吸气声与切音） |
| `neutral_crop_w3` | 57 | `watchlist` 全面耳听筛出的情绪/叹气/耳语/重音/异读修复（中性测试载体 + 时间戳裁剪） |
| `neutral_crop_p0` | 37 | `P0` 首轮修复（错词、英美互串、外语切音、哈欠/叹息/vocal fry、重音错读等） |
| `neutral_crop_w2` | 20 | 第 2 轮修复（`P1/P2` 错词与情绪 + `repayment`/`behavioral`/`disgusting`/`sickening`/`heap` 等） |
| `neutral_crop_w4` | 8 | 第 4 轮修复（`guzheng` 去普通话、`breathy`、`ooh`、`then again`、`oh my God`、`poor thing`） |
| `neutral_crop_w5` | 4 | 第 5 轮修复（`pinyin` 去普通话、`OD7404 an` 弱读 `/ən/`） |
| `neutral_crop_w6` | 1 | 第 6 轮修复（`OD8297-am whisperer` 拼写 `wis-per-er` 三音节去耳语） |

合计替换修复：**127 条**（全部经 `read_file` 原声波形复听通过）。

## 二、质检口径与覆盖（严格基于 `transcript_full.jsonl` 核实）

- **全量自动化扫描（5,367 / 5,367）**：
  - `Praat`（时长、RMS、削波、中位基频 `F0`、内部静音隙）
  - `wav2vec2-lv-60-espeak-cv-ft`（Apple M4 MPS 音素解码，对齐源 `ipa` / `espeak-ng` 短语参考）
  - `faster-whisper base.en` 全量转写（5,367 条）+ `small.en` 复核（444 条 `wh_base_miss`；最终 `small_miss=240`）
  - 汇总触发：`{'wh_base_miss': 444, 'high_per': 56, 'short_per': 36, 'ellipsis': 20, 'init_swap': 14, 'foreign_phone': 14, 'f0_ext': 12, 'stretched': 10, 'f0_high': 8, 'low_rms': 5, 'expansion': 4, 'slash_leak': 2, 'truncation': 1, 'coda_swap': 1, 'ing_coda': 1}`
  - 升级门禁联合扫描：
    - `stress_vowel_gate`（`prefix_len=3`：`OD8116` 英美 `repayment`、`OD8529` 美 `behavioral`；`s2_but_s1_f0=33`；`s1_but_s2_f0=2`：`OD8135` 英美 `school-age`）
    - 情绪/气声/vocal fry 全库扫描（第五批 `emo_score_us >= 9.0` 共 16 条、`emo_score_uk >= 5.0` 共 5 条）
    - 英美互串扫描（第五批 `cross_norm==1` 共 52 条，排除 RP→GA 偏差后逐一核查高风险项）
- **亲耳波形试听（`read_file` 原声波形，严格按 `transcript_full.jsonl` 断言）**：
  - **`watchlist.csv` 全覆盖**：**`533 / 533`（267 词条，100.0%，0 遗漏）**。
  - **最终替换文件全覆盖**：**`127 / 127`（100.0%，0 未听）**。
  - **第五批原 `audio/` 独特条目耳听数**：**`656 / 5,367`**（含全部 162 条 `P0` 高风险项、436 条剩余 `watchlist.csv`、24 条 `P1` 非 `watchlist` 高风险嫌疑项、24 条 `P2` 非拼写差异嫌疑项及 `stress:s2_but_s1_f0` 抽检项）。
  - 其余未进入高风险队列与 `watchlist` 的条目仅完成全量自动化扫描，未逐条耳听（如实区分）。

## 三、重点修复清单（127 条代表项）

### 1. 重大错词 / 辅音误读
- `OD7448-am mixed`：原误读为 **`"next"`** → 修复为清晰 `/mɪkst/`。
- `OD7739-br worn`：原误读为 **`"one"`** → 修复为清晰 `/wɔːn/`。
- `OD9397-br/am near miss`：英美原均误读为 **`"mere miss"`** → 修复为清晰 `"near miss"`。
- `OD9634-br then again`：原误读为 **`"them again"`** → `Not them, say then again. Next.` 修复为清晰 `ðɛnəɡɛn`。
- `OD7770-br bagger`（`b→d` 近似 `dagger`）、`OD8332-am bishop`（近似 `dish up`）、`OD9320-am jog one's memory`（模糊 `jogwin's`）→ 全部重录并复听通过。

### 2. 英美互串 / 重音 / 异读 / 弱读
- `OD7480-br scheduling`：原读美音 `/skedʒ-/` → `British noun: shed-yoo-ling.` 修正为英音 `/ˈʃedjuːlɪŋ/`。
- `OD8313-am zoonotic`：原读英式 `/zuː-/` → `American adjective: zo-a-nottic.` 修正为美音 `/ˌzoʊəˈnɑːtɪk/`。
- `OD8316-br acetylcholine`：按源音标 `/ˌæsɪtaɪlˈkəʊliːn/` 对齐。
- `OD8180-br spectator`：原误读美式首重 → `speck-TAY-ter.` 修正为英音 `/spekˈteɪtə/`。
- `OD8279-br vibrate`：原误读美式首重 → `British verb: vibrate.` 修正为英音 `/vaɪˈbreɪt/`。
- `OD8369-br decor`：原读 `/ˈdekɔː/` → `DAY-core.` 对齐源音标 `/ˈdeɪkɔː/`。
- `OD8116-br/am repayment`、`OD8529-am behavioral`：消除非重读前缀 `/iː/` 拉长。
- `OD9777-br/am close with something`：`items.csv` 明确要求动词 `/z/`，英美原均误读 `/s/` → 改用 `cloze with something` 恢复浊音 `/z/`。
- `OD7404-br/am an`（弱读 `/ən/`，`pronunciation_id` 留空）：原读重读 `/æn/` → `Read briskly: un. Next.` 修复为短促弱读 `/ən/`（`0.339s` / `0.379s`）。

### 3. 外语切音
- `OD7922-br/am guzheng`：英美原均切普通话“古筝” → `goo dzhung` 修正为纯英语 `/ˌɡuːˈdʒʌŋ/`。
- `OD8075-br/am pinyin`：英美原均切普通话“拼音” → `like fin and tin: pin yinn.` 修正为纯英语 `/ˌpɪnˈjɪn/`。
- `OD7988-br/am krona`：英美原均切瑞典语卷舌 → `crow-na` 修正为英语 `/ˈkrəʊnə/`、`/ˈkroʊnə/`。

### 4. 真实哈欠 / 耳语 / 叹息 / vocal fry / 戏剧化演绎
- 典型重症：`OD8309-am yawn`（真的打哈欠 `"yaaaah"`）、`OD8309-br yawn`、`OD8297-am whisperer`（`rms=0.0169`；即使写 `"Read loudly and clearly: whisperer."` 仍触发耳语，最终用 `wis-per-er` 三音节彻底消除）、`OD7787-am breathy`（`breth-ee`）、`OD8395-br/am ha`、`OD8435-br/am ooh`（`oo` as in `moon`）、`OD7921-am growl`、`OD7709-am stressed`、`OD7511-am depressing`、`OD8454-am regretfully`、`OD8375-br/am disgusting`、`OD8467-br/am sickening`、`OD9416-br/am oh my God`、`OD9475-br/am poor thing`、`OD9118-br/am damn it`、`OD9512-br rock on`、`OD9700-br/am a close shave`、`OD7973-am inhale` 等。
- 全清单（127 条）及每条修复原因见 `manifest.csv` 中 `method != plain` 的 `notes` 列。

## 四、专项核对结果

- `OD7404 an`：弱读 `/ən/` 已修复，保留 `pronunciation_id` 为空。
- `OD10087 vaccine`：仅录英音 1 条，经耳听确认为标准 RP `/ˈvæksiːn/`。
- `learned` / `aged`（单音节）、`ragged`（双音节）、`winding`（`/ˈwaɪndɪŋ/`）、`lived`（`/lɪvd/`）：全部耳听通过。
- 5 组同文本短语（`speaking`、`mess with somebody`、`nine to five`、`stand in for somebody`、`set about doing something`）：均独立成文件，全部耳听通过。
- 10 条省略号短语：已做数字静音门控，20/20 经耳听无吸气声、无切音。
- 复合词重音（`imprint`、`long-time`、`long-running`、`old-school`、`school-age`、`stay-at-home`、`old school`、`stay at home`、`follow through`）及 `dim sum`、`base jumping`、`ax`、`cab`、`macro`、`roil`、`rung`、`slash`：全部耳听确认。

## 五、给源表的反馈（未改动源 CSV）

1. **`OD7844 diesel`**：源清单英美音标均写作 `/ˈdiːsəl/`（清音 `/s/`）；英语实际通行浊音 `/ˈdiːzəl/`，George 与 Jessica 均自然读作 `/ˈdiːzəl/`，未强行改为 `/s/`，请词典端核查源音标。
2. **`OD8316-br acetylcholine`**：已严格按源音标 `/ˌæsɪtaɪlˈkəʊliːn/` 修复（区别于英美也常见的 `/əˌsiːtəl-/`）。
3. **跨批补充**：前 4 批的 115 条同类缺陷（含 `regretful`、`vacation`、`batch-4 OD5229-br glacier`）已单独交付至 `audio/emotion-stress-and-accent-fixes` @ `10d61eae9`，未修改本批之前的冻结分支。
