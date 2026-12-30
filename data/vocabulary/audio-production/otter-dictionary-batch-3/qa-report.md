# 獭獭词典第三批录音交付与质检报告

- **源清单提交**：`claude/project-thread-vf89a3` @ `06a06efed`（`OD2082`–`OD4303`，2,222 条读音 / 4,444 条音频）
- **交付分支**：`audio/otter-dictionary-batch-3`
- **成功 / 失败**：**4,444 / 4,444 成功，0 失败**（`manifest.csv` 原样保留 `pronunciation_id` 与 `also_pronunciation_ids`）
- **音频规格**：`mp3`，`44100 Hz`，单声道，`128 kbps CBR`（`-map_metadata -1`），全部 `> 1 KB`，总计 `90,932,796` 字节（约 86.7 MB）
- **声音与模型**：英音 George（`JBFqnCBsd6RMkjVDRZzb`），美音 Jessica（`cgSgspJ2msm6clMCkdW9`），`eleven_v4`，`language_code: "en"`，`similarity_boost: 0.75`，直连 REST API（未提交任何密钥）

## 一、生成方式分布（最终落盘 `manifest.csv`）

| method | 条数 | 说明 |
| --- | ---: | --- |
| `direct_ipa` | 2633 | |
| `direct_phrase` | 1630 | |
| `het_dual_ctc_pick` | 54 | |
| `neutral_entry_crop` | 48 | |
| `respelling` | 32 | |
| `inline_ipa` | 13 | |
| `neutral_phrase_crop` | 10 | |
| `ellipsis_silence_gate` | 7 | |
| `one_crop` | 7 | |
| `homophone` | 3 | |
| `splice_o_45ms_dear` | 2 | |
| `acronym_spaced` | 2 | |
| `letter_crop` | 1 | |
| `pause_clarified` | 1 | |
| `ellipsis_gate_r1` | 1 | |

- 4 条省略号短语（`OD2890`、`OD3682`、`OD4114`、`OD4198`，共 8 条）：保留 `…` 生成后，对内部停顿做数字静音门控（15ms 淡入淡出），去除吸气声。
- 7 条预识别情绪/拟声项（`OD2314 huh`、`OD2417 oh dear`、`OD2851 my goodness`、`OD2932 thank goodness`、`OD2964 well done`、`OD2972 aha`、`OD3145 meow`，共 14 条）及其他后续复听发现的情绪/音效项，采用 `Dictionary entry:` / `Phrase:`（`stability=0.88–0.95`）按静音隙裁剪，顽固项 `OD2417 oh dear` 用 `O` + 45ms 数字静音 + `dear` 拼接，`OD3233 beep` 用 `beap.`（`stab=0.95`）。
- 43 组双音标同形异读词（86 条，`OD4288 faulty` 为普通词）：首轮经英文载体句 + 内联 `/IPA/` 双音标 CTC 打分择优并计算 Praat 音节能量差 `dI`，随后 **86 / 86 全部亲耳试听**，修复全部残留前缀/弱重音/元音偏差。

## 二、质检口径与覆盖（如实统计）

- **全量自动化扫描（4,444 / 4,444）**：
  - `Praat`（时长、RMS、削波、中位基频 `F0`、内部静音隙）
  - `wav2vec2-lv-60-espeak-cv-ft`（Apple M4 MPS 音素解码，对齐 `ipa` / `espeak-ng` 短语参考）
  - `faster-whisper base.en` 全量转写（4,444 条）+ `small.en` 复核（620 条触发标记项）
  - 触发统计：`flagged=620`，`small_miss=251`，明细 `{'wh_base_miss': 483, 'high_per': 104, 'foreign_phone': 28, 'short_per': 25, 'emo_word': 18, 'f0_ext': 13, 'init_swap': 9, 'ellipsis': 8, 'f0_high': 7, 'stretched': 7, 'coda_swap': 3, 'low_rms': 1}`
  - 双音标 CTC 打分 + Praat 音节能量差 `dI`：覆盖全部 86 条同形异读词
- **亲耳波形试听（`read_file`，直接依据 `transcript_full.jsonl` 精确统计）**：
  - **485 次** `read_file` MP3 试听调用，涵盖 **483 个**唯一音频路径、**320 个**唯一 `item_id-accent` 条目。
  - **117 / 117** 条最终替换修复的条目及其**最终落盘候选文件**均经过亲耳试听确认（0 遗漏）。
  - 覆盖：全部 8 条省略号短语、全部 14 条首轮情绪/拟声词及补查词（`eh`、`sniff`、`no, thanks`）、全部 86 条同形异读词、全部高风险 `wav2vec2` 报警（外语切音/辅音替换/音高/拉伸/吞音）、非同音 `whisper small.en` 报警及借词/外来词白名单（`cliché`、`poignant`、`chaperone`、`chiropractic`、`eschew`、`etiquette`、`bureau`、`mischief`、`picturesque`、`pasta`、`karaoke`、`kiosk`、`mozzarella`、`chi`、`err`、`bao`、`mph`）。
  - 注：`read_file` 返回波形的同时附带 `part_0` 辅助转写文本；实际判断以波形听感为主，并结合 `wav2vec2` / `Praat dI` / `Whisper` 交叉核验（例如 `OD3873`/`OD3780`/`OD3885`/`OD2521` 的中文切音、`OD2492-uk rot→wrote`、`OD2598-us bachelor→dachelor` 等）。
  - 其余约 4,124 条未触发自动报警的常规条目**未逐条人工试听**，依赖上述全量自动扫描兜底。

## 三、仍需留意的条目 / 源表反馈（未改动源 `items.csv`）

### 3.1 单条备忘与读法取舍
1. **`OD3584-american eh`（`/e/`）**：无 vocal fry、为 `"The word: eh."` 裁剪的最干净版本，但单独发短元音 `/e/` 时自然听感略带轻微收口/短促感（英音 `/eɪ/` 已用 `The letter A.` 清晰修复）。另注：孤立 `/e/` 在美式 IPA 中偏罕见，常见词典多写作 `/ɛ/`、`/eɪ/` 或配合例词说明。
2. **`OD3856 mischief`**：源表 `ipa_british=/ˈmɪstʃiːf/`、`ipa_american=/ˈmɪstʃɪf/`，疑似英音长音笔误；George 实际自然朗读为 `/ˈmɪstʃɪf/`，请源表侧复核。
3. **`OD3873 siheyuan`**：源表英/美音标均为 anglicized `/ˌsiːhɜːjuˈɑːn/`；原生成直接切到中文 `"四合院"`，已按源音标重录为 `SEE-her-yoo-ahn.`。如后续希望贴近普通话拼读，请更新源音标后再重录。
4. **`OD3885 xiao long bao`**：短语（音标留空），原生成直接切到带声调中文 `"小笼包"`，已改为中性英语借词读法 `shaow long bow.`（保持全英/全美音色一致）。
5. **`OD2765 aluminium`**：源表英、美两栏均使用英式拼写与 `/ˌæljəˈmɪniəm/`，Jessica 如实按 `aluminium` 朗读（未改用美式 `aluminum`）。
6. **`OD3329 mommy`**：美式拼写配英音 `/ˈmɒmi/`（George 听感贴近自然英式发音），未改动源表。

### 3.2 原表补充排查（音标长音/重音、拼写混用与结构校验）
- **非重读音节疑误标长音 `iː`（建议统一为短 `i`/`ɪ`）**：
  - `OD2597 babysit`：`/ˈbeɪbiːsɪt/`
  - `OD3037 honeymoon`：`/ˈhʌniːmuːn/`
  - `OD4050 honeycomb`：`/ˈhʌniːkəʊm/`（美 `/ˈhʌniːkoʊm/`）
  - `OD3343 pick-me-up`：`/ˈpɪkmiːʌp/`
  - `OD2189 livelihood`：英 `/ˈlaɪvlɪhʊd/`，美 `/ˈlaɪvliːhʊd/`
- **重音标号复核**：
  - `OD3421 marshmallow`：英音写 `/mɑːʃˈmæləʊ/`（无次重音标号，常见词典多标 `/ˌmɑːʃˈmæləʊ/` 或 `/ˈmɑːʃmæləʊ/`）。
- **英/美拼写混用（建议后续统一口径）**：
  - 英式拼写（9 条）：`OD2113 catalogue`、`OD2146 skilful`、`OD2208 tonne`、`OD2385 litre`、`OD2651 internalise`、`OD2765 aluminium`、`OD3135 woollen`、`OD3929 characterisation`、`OD3968 diarrhoea`。
  - 同批混用美式拼写：`personalize`、`customize`、`sympathize`、`digitize`、`energize`、`fertilize`、`normalize`、`capitalize`、`optimize`、`optimization`、`digitalize`、`contextualize`、`decarbonize`、`popularization`、`anthropomorphize`、`vocalization`、`OD3329 mommy`、`OD3881 tire iron`（其中 `OD3929 characterisation` 为 `-isation`，其余多数为 `-ize/-ization`）。
- **结构完整性校验无误**：`items.csv`（2,222 条）与 `recording-tasks.csv`（4,444 条）严格 1:2 对应；无首尾空格或双空格；单词栏无 `headword != spoken_text`；无单词漏音标或短语误填音标；11 组同形异读词均含 `reading_note`；`OD2975 alternate` 的 `also_pronunciation_ids=w:alternate#p-noun` 完整；`midterm`、`renaissance`、`mayor`、`alternate`、`cliché`、`contractor`、`rotate`、`altimeter`、`papa`、`indirect(ly)` 的英美差异均属正常变体。

## 四、下批避坑指南（7 类共性问题）

1. **单词裸读易出现随机辅音替换或吞暗 `l`**：如 `mural→nural`、`bachelor→dachelor`、`woollen→vullen`、`neolithic→meolithic`、`baggy→daggy`、`milkweed→nilkweed`、`thistle→fistle`、`picky→teggy`、`mill→me/nil`、`pulp→pope`、`rot→wrote`、`backcountry→that country`、`unacknowledged→I'm acknowledged`。**规避**：异常词或高风险词统一用 `Dictionary entry: <word>.` + `stability=0.88–0.90` 按静音隙裁剪。
2. **外来词 / 拼音词触发外语切音**：法语借词（`reportage`、`renaissance`、`gourmet`、`ensemble`）与中文拼音词（`hutong`、`siheyuan`、`weiqi`、`xiao long bao`）在 `language_code: "en"` 下仍会切到纯法语（`ʁ/ɑ̃`）或中文声调。**规避**：录前预扫借词/拼音白名单，直接用内联 `/IPA/` 或英化谐音；质检盯死 `wav2vec2` 的非英语音素与声调数字 `5`。
3. **感叹词 / 拟声词 / 夸赞短语易带表演腔或音效**：`huh`、`eh`、`oh dear`、`my goodness`、`thank goodness`、`aha`、`well done`、`good for you`、`how are you`、`sure thing`、`hang on`、`eureka`、`uncool` 带叹气/情绪，`beep`、`squeak`、`sniff` 带音效腔/呼吸尾音。**规避**：直接 `Dictionary entry:` / `Phrase:` + `stab=0.90–0.95`；双词感叹可用 `O.` + 45ms 数字静音 + `<词>.` 拼接；强音效词（如 `beep`）用同音拼写（`beap.`）。
4. **同形异读词载体裁剪易残留前缀 + CTC 盲区**：连读载体（`"to <v>"`、`"already <p>"`）易残成 `"ready misread"` / `"to insert"`；`wav2vec2` 剥离重音导致纯重音对 CTC 分差恒为 `+0.00`。**规避**：弃用连读短语载体，优先内联 `/IPA/`、重音大写拼写（`fragMENT.`、`downGRADE.`、`REEpost.`、`compli-ment.`、`mis-RED.`）或静音隔开的 `One. <word>.`；禁用孤立字母 `k` / `IM-`；必加 Praat `dI` + 亲耳复听。
5. **缩写 / 希腊字母 / 罕见拼写易展开或读偏**：`mph→miles per hour`、`chi→/tʃiː/`、`quay→kway`、`err(US)→/ɜːr/`、`haven→/ˈhævən/`。**规避**：录前预扫 ≤3 字母词、无元音词、缩略语、常见陷阱词，直接拆字母（`M P H.`）或用无歧义同音词/内联 `/IPA/`。
6. **省略号短语停顿处带吸气或切尾**：保留 `…` 后统一做数字静音门控（15ms 淡入淡出），再亲耳抽查停顿前尾音（如 `OD4114-uk not`）。
7. **工具分工与效率**：Whisper 只是文字粗筛（强语言模型会“脑补”掉辅音错位与外语腔）；真正查音素/重音靠 `wav2vec2` + Praat `dI` + 亲耳听。大批量优先先跑 MPS `wav2vec2` 落盘，边修高风险边跑 Whisper，并避免多进程 `small.en` 在 16GB 内存上跑过大名单。

## 五、全部 117 条修复明细

| item_id-accent | spoken_text | ipa | method | note |
| --- | --- | --- | --- | --- |
| `OD2096-british` | `how are you` | `` | `neutral_phrase_crop` | Phrase: how are you. stab=0.92 (flattened tone) |
| `OD2145-british` | `shuttle` | `/ˈʃʌtəl/` | `neutral_entry_crop` | Dictionary entry: shuttle. stab=0.88 (fixed dropped l) |
| `OD2147-american` | `sniff` | `/snɪf/` | `neutral_entry_crop` | Dictionary entry: sniff. stab=0.92 |
| `OD2168-american` | `chill` | `/tʃɪl/` | `neutral_entry_crop` | Dictionary entry: chill. stab=0.88 |
| `OD2192-american` | `mural` | `/ˈmjʊrəl/` | `neutral_entry_crop` | Dictionary entry: mural. stab=0.88 (fixed nural) |
| `OD2192-british` | `mural` | `/ˈmjʊərəl/` | `neutral_entry_crop` | Dictionary entry: mural. stab=0.88 (fixed nural) |
| `OD2197-american` | `paddle` | `/ˈpædəl/` | `neutral_entry_crop` | Dictionary entry: paddle. stab=0.88 |
| `OD2197-british` | `paddle` | `/ˈpædəl/` | `neutral_entry_crop` | Dictionary entry: paddle. stab=0.88 (fixed d->v) |
| `OD2314-american` | `huh` | `/hʌ/` | `neutral_entry_crop` | Dictionary entry: huh. stab=0.95 |
| `OD2314-british` | `huh` | `/hʌ/` | `neutral_entry_crop` | Dictionary entry: huh. stab=0.95 |
| `OD2325-american` | `mill` | `/mɪl/` | `neutral_entry_crop` | Dictionary entry: mill. stab=0.88 (fixed nil) |
| `OD2325-british` | `mill` | `/mɪl/` | `neutral_entry_crop` | Dictionary entry: mill. stab=0.88 (fixed me) |
| `OD2363-american` | `chi` | `/kaɪ/` | `respelling` | Kai. stab=0.85 for /kaɪ/ (fixed /tʃiː/) |
| `OD2363-british` | `chi` | `/kaɪ/` | `respelling` | Kai. stab=0.85 for /kaɪ/ (fixed /tʃiː/) |
| `OD2383-american` | `for sure` | `` | `neutral_phrase_crop` | Phrase: for sure. stab=0.92 (flattened tone) |
| `OD2408-british` | `in sight` | `` | `neutral_phrase_crop` | Phrase: in sight. stab=0.90 |
| `OD2417-american` | `oh dear` | `` | `splice_o_45ms_dear` | O. + 45ms + dear. stab=0.95 |
| `OD2417-british` | `oh dear` | `` | `splice_o_45ms_dear` | The letter O. + 45ms + Word: dear. stab=0.95 |
| `OD2445-american` | `compliment` | `/ˈkɑːmpləment/` | `inline_ipa` | /ˈkɑːmpləment/ stab=0.82 verb /-ment/ |
| `OD2445-british` | `compliment` | `/ˈkɒmplɪment/` | `respelling` | compli-ment. stab=0.85 verb /-ment/ |
| `OD2484-american` | `picky` | `/ˈpɪki/` | `neutral_entry_crop` | Dictionary entry: picky. stab=0.88 (fixed p->t) |
| `OD2492-british` | `rot` | `/rɒt/` | `neutral_entry_crop` | Dictionary entry: rot. stab=0.90 (fixed wrote) |
| `OD2521-american` | `hutong` | `/ˌhuːˈtɔːŋ/` | `respelling` | hoo-TONG. stab=0.88 (fixed Mandarin) |
| `OD2521-british` | `hutong` | `/ˌhuːˈtɒŋ/` | `respelling` | hoo-TONG. stab=0.88 (fixed Mandarin) |
| `OD2559-american` | `haven` | `/ˈheɪvən/` | `inline_ipa` | /ˈheɪvən/ stab=0.88 (fixed hævən) |
| `OD2559-british` | `haven` | `/ˈheɪvən/` | `inline_ipa` | /ˈheɪvən/ stab=0.88 (fixed hævən) |
| `OD2577-british` | `renaissance` | `/rəˈneɪsəns/` | `neutral_entry_crop` | Dictionary entry: renaissance. stab=0.90 (fixed French) |
| `OD2598-american` | `bachelor` | `/ˈbætʃələr/` | `neutral_entry_crop` | Dictionary entry: bachelor. stab=0.88 (fixed b->d) |
| `OD2612-american` | `coordinate` | `/koʊˈɔːrdənət/` | `inline_ipa` | /koʊˈɔːrdənət/ stab=0.85 noun |
| `OD2613-british` | `coordinate` | `/kəʊˈɔːdɪneɪt/` | `inline_ipa` | /kəʊˈɔːdɪneɪt/ stab=0.85 verb (fixed bleed) |
| `OD2649-american` | `insecure` | `/ˌɪnsəˈkjʊr/` | `neutral_entry_crop` | Dictionary entry: insecure. stab=0.88 (fixed sigh/slur) |
| `OD2723-american` | `skinny` | `/ˈskɪni/` | `neutral_entry_crop` | Dictionary entry: skinny. stab=0.88 (fixed i->e) |
| `OD2851-american` | `my goodness` | `` | `neutral_phrase_crop` | Phrase: my goodness. stab=0.95 |
| `OD2851-british` | `my goodness` | `` | `neutral_entry_crop` | Dictionary entry: my goodness. stab=0.95 |
| `OD2919-american` | `hawk` | `/hɔːk/` | `neutral_entry_crop` | Dictionary entry: hawk. stab=0.88 (fixed h->p) |
| `OD2925-american` | `err` | `/er/` | `homophone` | air. stab=0.85 for /er/ (fixed /ɜːr/) |
| `OD2925-british` | `err` | `/ɜː/` | `neutral_entry_crop` | Dictionary entry: err. stab=0.90 |
| `OD2932-american` | `thank goodness` | `` | `neutral_phrase_crop` | Phrase: thank goodness. stab=0.95 |
| `OD2932-british` | `thank goodness` | `` | `neutral_phrase_crop` | Phrase: thank goodness. stab=0.95 |
| `OD2935-british` | `add-on` | `/ˈæd ɒn/` | `neutral_entry_crop` | Dictionary entry: add-on. stab=0.88 (fixed n->m) |
| `OD2964-american` | `well done` | `` | `neutral_entry_crop` | Dictionary entry: well done. stab=0.95 |
| `OD2972-american` | `aha` | `/ɑːˈhɑː/` | `neutral_entry_crop` | Dictionary entry: aha. stab=0.95 |
| `OD2972-british` | `aha` | `/ɑːˈhɑː/` | `neutral_entry_crop` | Dictionary entry: aha. stab=0.95 |
| `OD2975-british` | `alternate` | `/ɔːlˈtɜːnət/` | `respelling` | awl-TER-nit. stab=0.85 adj/noun |
| `OD2990-british` | `be onto something` | `` | `neutral_phrase_crop` | Phrase: be onto something. stab=0.90 |
| `OD3036-british` | `hang on` | `` | `neutral_phrase_crop` | Phrase: hang on. stab=0.92 (flattened tone) |
| `OD3066-american` | `milky` | `/ˈmɪlki/` | `neutral_entry_crop` | Dictionary entry: milky. stab=0.88 (fixed m->n) |
| `OD3069-american` | `misread` | `/ˌmɪsˈred/` | `respelling` | mis-RED. stab=0.82 past (fixed bleed) |
| `OD3069-british` | `misread` | `/ˌmɪsˈred/` | `respelling` | mis-RED. stab=0.82 past (fixed bleed) |
| `OD3135-american` | `woollen` | `/ˈwʊlən/` | `neutral_entry_crop` | Dictionary entry: woollen. stab=0.88 (fixed w->v) |
| `OD3142-british` | `gourmet` | `/ˈɡʊəmeɪ/` | `neutral_entry_crop` | Dictionary entry: gourmet. stab=0.90 (fixed French) |
| `OD3182-british` | `ensemble` | `/ɒnˈsɒmbəl/` | `respelling` | on-SOM-bul. stab=0.88 (fixed French) |
| `OD3192-british` | `good for you` | `` | `neutral_phrase_crop` | Phrase: good for you. stab=0.92 (flattened tone) |
| `OD3212-british` | `sitter` | `/ˈsɪtə/` | `neutral_entry_crop` | Dictionary entry: sitter. stab=0.90 |
| `OD3233-american` | `beep` | `/biːp/` | `respelling` | beap. stab=0.95 (fixed cartoon beep SFX) |
| `OD3233-british` | `beep` | `/biːp/` | `respelling` | beap. stab=0.95 (fixed cartoon beep SFX) |
| `OD3248-american` | `converse` | `/kənˈvɜːrs/` | `one_crop` | One. converse. stab=0.85 verb (fixed bleed) |
| `OD3248-british` | `converse` | `/kənˈvɜːs/` | `one_crop` | One. converse. stab=0.85 verb (fixed bleed) |
| `OD3353-american` | `repost` | `/ˌriːˈpoʊst/` | `inline_ipa` | /ˌriːˈpoʊst/ stab=0.82 verb |
| `OD3353-british` | `repost` | `/ˌriːˈpəʊst/` | `inline_ipa` | /ˌriːˈpəʊst/ stab=0.82 verb |
| `OD3354-american` | `repost` | `/ˈriːpoʊst/` | `inline_ipa` | /ˈriːpoʊst/ stab=0.82 noun |
| `OD3354-british` | `repost` | `/ˈriːpəʊst/` | `respelling` | REEpost. stab=0.85 noun |
| `OD3356-american` | `retell` | `/ˌriːˈtel/` | `neutral_entry_crop` | Dictionary entry: retell. stab=0.90 |
| `OD3376-american` | `squeak` | `/skwiːk/` | `neutral_entry_crop` | Dictionary entry: squeak. stab=0.92 (flattened pitch) |
| `OD3383-american` | `sure thing` | `` | `neutral_phrase_crop` | Phrase: sure thing. stab=0.92 (flattened tone) |
| `OD3446-british` | `eureka` | `/jʊˈriːkə/` | `neutral_entry_crop` | Dictionary entry: eureka. stab=0.92 (flattened tone) |
| `OD3467-american` | `mph` | `/ˌempiˈeɪtʃ/` | `acronym_spaced` | M P H. stab=0.80 (fixed miles per hour) |
| `OD3467-british` | `mph` | `/ˌempiˈeɪtʃ/` | `acronym_spaced` | M P H. stab=0.80 (fixed miles per hour) |
| `OD3469-american` | `neolithic` | `/ˌniːəˈlɪθɪk/` | `neutral_entry_crop` | Dictionary entry: neolithic. stab=0.88 (fixed n->m) |
| `OD3469-british` | `neolithic` | `/ˌniːəˈlɪθɪk/` | `neutral_entry_crop` | Dictionary entry: neolithic. stab=0.88 (fixed n->m) |
| `OD3513-british` | `baggy` | `/ˈbæɡi/` | `neutral_entry_crop` | Dictionary entry: baggy. stab=0.88 (fixed b->d) |
| `OD3551-british` | `cocoon` | `/kəˈkuːn/` | `neutral_entry_crop` | Dictionary entry: cocoon. stab=0.88 (fixed n->m) |
| `OD3580-american` | `downgrade` | `/ˌdaʊnˈɡreɪd/` | `respelling` | down-GRADE. stab=0.82 verb |
| `OD3580-british` | `downgrade` | `/ˌdaʊnˈɡreɪd/` | `respelling` | downGRADE. stab=0.85 verb |
| `OD3584-american` | `eh` | `/e/` | `neutral_entry_crop` | The word: eh. stab=0.95 cropped for /e/ |
| `OD3584-british` | `eh` | `/eɪ/` | `letter_crop` | The letter A. stab=0.92 cropped for /eɪ/ |
| `OD3640-american` | `insert` | `/ɪnˈsɜːrt/` | `respelling` | in-SERT. stab=0.82 verb (fixed bleed) |
| `OD3640-british` | `insert` | `/ɪnˈsɜːt/` | `respelling` | in-SERT. stab=0.82 verb (fixed bleed) |
| `OD3710-american` | `pulp` | `/pʌlp/` | `neutral_entry_crop` | Dictionary entry: pulp. stab=0.88 (fixed weak l) |
| `OD3710-british` | `pulp` | `/pʌlp/` | `neutral_entry_crop` | Dictionary entry: pulp. stab=0.88 (fixed missing l) |
| `OD3780-american` | `weiqi` | `/ˌweɪˈtʃiː/` | `respelling` | way-CHEE. stab=0.88 (fixed Mandarin) |
| `OD3780-british` | `weiqi` | `/ˌweɪˈtʃiː/` | `respelling` | way-CHEE. stab=0.88 (fixed Mandarin) |
| `OD3846-british` | `delist` | `/ˌdiːˈlɪst/` | `respelling` | dee-LIST. stab=0.88 for /ˌdiːˈlɪst/ |
| `OD3873-american` | `siheyuan` | `/ˌsiːhɜːjuˈɑːn/` | `respelling` | SEE-her-yoo-ahn. stab=0.88 (fixed Mandarin) |
| `OD3873-british` | `siheyuan` | `/ˌsiːhɜːjuˈɑːn/` | `respelling` | SEE-her-yoo-ahn. stab=0.88 (fixed Mandarin) |
| `OD3885-american` | `xiao long bao` | `` | `respelling` | shaow long bow. stab=0.88 (fixed Mandarin) |
| `OD3885-british` | `xiao long bao` | `` | `respelling` | shaow long bow. stab=0.88 (fixed Mandarin) |
| `OD3900-american` | `backcountry` | `/ˈbækkʌntri/` | `neutral_entry_crop` | Dictionary entry: backcountry. stab=0.90 (fixed b->ð) |
| `OD3946-british` | `come into one's mind` | `` | `pause_clarified` | come — into one's mind. stab=0.90 (fixed coming to) |
| `OD3999-american` | `fennel` | `/ˈfenəl/` | `neutral_entry_crop` | Dictionary entry: fennel. stab=0.88 (fixed f->s) |
| `OD4100-american` | `milkweed` | `/ˈmɪlkwiːd/` | `neutral_entry_crop` | Dictionary entry: milkweed. stab=0.88 (fixed m->n) |
| `OD4114-british` | `not … for nothing` | `` | `ellipsis_gate_r1` | regen stab=0.72 + digital silence gate |
| `OD4134-american` | `papa` | `/ˈpɑːpə/` | `respelling` | PAH-puh. stab=0.88 (fixed ta-pa) |
| `OD4134-british` | `papa` | `/pəˈpɑː/` | `respelling` | puh-PAH. stab=0.88 (fixed Mandarin-ish tah-pah) |
| `OD4162-american` | `quay` | `/kiː/` | `homophone` | key. stab=0.85 for /kiː/ (fixed kway) |
| `OD4162-british` | `quay` | `/kiː/` | `homophone` | key. stab=0.85 for /kiː/ (fixed kway) |
| `OD4172-american` | `reportage` | `/rɪˈpɔːrtɪdʒ/` | `respelling` | rih-POR-tij. stab=0.88 (fixed French) |
| `OD4172-british` | `reportage` | `/rɪˈpɔːtɪdʒ/` | `inline_ipa` | /rɪˈpɔːtɪdʒ/ stab=0.88 (fixed French) |
| `OD4218-british` | `sun-dried` | `/ˈsʌn draɪd/` | `neutral_entry_crop` | Dictionary entry: sun-dried. stab=0.90 |
| `OD4238-british` | `thistle` | `/ˈθɪsəl/` | `neutral_entry_crop` | Dictionary entry: thistle. stab=0.88 (fixed θ->f) |
| `OD4250-british` | `unacknowledged` | `/ˌʌnəkˈnɒlɪdʒd/` | `neutral_entry_crop` | Dictionary entry: unacknowledged. stab=0.90 (fixed I am acknowledged) |
| `OD4252-american` | `uncool` | `/ˌʌnˈkuːl/` | `neutral_entry_crop` | Dictionary entry: uncool. stab=0.90 (flattened tone) |
| `OD4282-american` | `default` | `/dɪˈfɔːlt/` | `respelling` | dih-FAULT. stab=0.82 (fixed DEE-fault) |
| `OD4284-british` | `discard` | `/ˈdɪskɑːd/` | `one_crop` | One. discard. stab=0.85 noun (fixed bleed) |
| `OD4289-american` | `fragment` | `/fræɡˈment/` | `respelling` | fragMENT. stab=0.85 verb |
| `OD4289-british` | `fragment` | `/fræɡˈment/` | `respelling` | fragMENT. stab=0.85 verb |
| `OD4291-british` | `implement` | `/ˈɪmplɪment/` | `respelling` | imp-lih-ment. stab=0.85 verb |
| `OD4292-american` | `imprint` | `/ɪmˈprɪnt/` | `inline_ipa` | /ɪmˈprɪnt/ stab=0.82 verb |
| `OD4295-american` | `overload` | `/ˈoʊvərloʊd/` | `one_crop` | One. overload. stab=0.85 noun (fixed bleed) |
| `OD4297-american` | `refill` | `/ˌriːˈfɪl/` | `inline_ipa` | /ˌriːˈfɪl/ stab=0.82 verb (fixed bleed) |
| `OD4297-british` | `refill` | `/ˌriːˈfɪl/` | `inline_ipa` | /ˌriːˈfɪl/ stab=0.82 verb (fixed bleed) |
| `OD4298-american` | `remake` | `/ˌriːˈmeɪk/` | `inline_ipa` | /ˌriːˈmeɪk/ stab=0.82 verb (fixed bleed) |
| `OD4298-british` | `remake` | `/ˌriːˈmeɪk/` | `respelling` | re-MAKE. stab=0.82 verb (fixed bleed) |
| `OD4299-american` | `replay` | `/ˈriːpleɪ/` | `one_crop` | One. replay. stab=0.85 noun (fixed bleed) |
| `OD4299-british` | `replay` | `/ˈriːpleɪ/` | `one_crop` | One. replay. stab=0.85 noun (fixed bleed) |
| `OD4301-american` | `restart` | `/ˈriːstɑːrt/` | `one_crop` | One. restart. stab=0.85 noun (fixed bleed) |
| `OD4302-american` | `resume` | `/ˈrezəmeɪ/` | `respelling` | REZ-uh-may. stab=0.82 noun (fixed bleed) |
