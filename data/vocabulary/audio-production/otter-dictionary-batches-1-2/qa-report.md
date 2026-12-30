# 獭獭词典第一、二批读音生成与质检报告

- **源清单**：`Buqisir/english-question-bank` 分支 `claude/project-thread-w6exn2` 提交 `8e260005a42b10f66352c8cddb382108735be676`
- **交付分支**：`audio/otter-dictionary-batches-1-2`（基于 `8e260005a`，未推 `main`，未替换网站现有音频）
- **生成参数**：ElevenLabs `POST /v1/text-to-speech/{voice_id}?output_format=mp3_44100_128`，模型 `eleven_v4`，`language_code: "en"`，`stability: 0.5`，`similarity_boost: 0.75`，英音 George（`JBFqnCBsd6RMkjVDRZzb`），美音 Jessica（`cgSgspJ2msm6clMCkdW9`）
- **成品目录**：`data/vocabulary/audio-production/otter-dictionary-batches-1-2/audio/{item_id}-{accent}.mp3`
- **成品校验**：4,162 / 4,162 成功，0 失败，0 缺失，0 多余，0 小于 1KB 损坏文件；总大小 `79,575,345` 字节；抽样与全部重录/替换文件均为 `mp3, 44100 Hz, mono, 128 kbps CBR`（`-map_metadata -1`）；全量 SHA-256、时长、方法与质检状态见 [manifest.csv](manifest.csv)。

## 一、生成方式汇总（见 `manifest.csv` 的 `method` 列）

| 方法 | 条数 | 说明 |
| --- | ---: | --- |
| `plain` | 4,038 | 直接用 `spoken_text` + `language_code: "en"` 生成（含 18 条省略号短语和 4 条大写缩写；`OD1825` 去掉了末尾 `…` 避免叹气） |
| `carrier_crop` | 97 | 50 组 `reading_note` 异读词中 91 条语境短语裁切 + Round 1 修复（`OD0022-us sigh`、`OD1628-us kilogram`）+ Round 2 修复（`OD0831-us magical`、`OD1174-us mask`、`OD1784-us squirrel`、`OD0013-us exhaust`） |
| `ipa_override` | 17 | 仅对单个语境仍偏音/读错的词启用内联 `/IPA/`（`language_code: "en"`）：Round 1 共 8 条 + Round 2 共 9 条 |
| `respelling_override` | 5 | `OD0166` 英美（`sih-KOND` / `se-COND`）、`OD0176` 英美（`es-SAY`）、`OD0152-american`（`FER-tuhl`） |
| `plain_retry` | 5 | `OD1018-us mere`、`OD1437-uk make sense of`、`OD1739-uk cheer somebody up`、`OD1766-us passerby`、`OD0555-us bio-diversity` |
| **合计** | **4,162** | |

> **说明**：没有照搬旧版“把全表 `ipa` 去斜杠放进 ElevenLabs IPA 发音词典”的做法——上一批（`eleven-v4-course-3050`）已实证该做法会导致斜杠念出、以及在 `ɜː / eə / er` 上约 28%–36% 的外国口音漂移。已将这一修正补充在 [README.md](README.md) 末尾。

## 二、两轮质检方法与亲耳试听覆盖（如实区分）

1. **全量自动扫描（4,162 / 4,162）**
   - **Round 1 Pass 1**：`faster-whisper base.en` + Praat 波形检查（时长、RMS、削波、句内停顿）。4,008 / 4,162 匹配，154 条进入 Pass 2；0 漏读、0 斜杠误读、0 削波。
   - **Round 1 Pass 2**：`faster-whisper small.en` + `wav2vec2-lv-60-espeak-cv-ft` 复检全部 154 条 Pass-1 不匹配 + 全部 100 条异读词 + 18 条省略号短语 + 4 条缩写。
   - **Round 2 全量音素盲区复查（`blindspot_sweep_3906.csv`）**：对剩余 **3,906** 条仅过了 `base.en` 的音频全量加跑 `wav2vec2-lv-60-espeak-cv-ft`（MPS），逐条比对目标 `ipa`（短语对比 `espeak-ng`），排查外来音、辅音互换（`m/n`、`b/v/d`、`p/f`、`l/r`）、多余 `/s/`、英音卷舌泄漏、基频/音量离群值，同时专项扫描经典易读错词表（`PER 0.28–0.34`）与英美音互串对比。共筛出 149 条嫌疑条目 + 重点陷阱词。
2. **模型亲耳试听（`read_file` 直接听音频）**
   - 两轮累计通过 `read_file` 直接试听了 **236** 条最终目录中的 `audio/ODxxxx-accent.mp3` 音频（连同重录/裁切候选共 **309** 个唯一 `OD*` MP3 文件）。
   - 试听过程伴随模型自身的简短转写返回（`part_0`），音色质感、重音、辅音边界和英美变体均结合 `read_file` 音频内容、`wav2vec2` 音素及 Praat 声学指标综合判断。
   - 其余 **3,926** 条均已通过「`whisper-base.en` + `wav2vec2` 音素比对 + Praat 波形」三道自动扫描，未发现显著异常，未逐条亲耳试听。

## 三、两轮发现并已修复的问题（共 32 条替换）

### Round 1（17 条）
- `OD0022-american`（`sigh`）：原版直接叹气 → `"to sigh"` 语境裁切（`0.210s`），`w2v=saɪ`（注：`whisper-small` 曾把轻 `/s/` 吃成 `'I'`，建议抽听确认）。
- `OD0166-british` / `OD0166-american`（`second`，借调义 `/sɪˈkɒnd/` `/sɪˈkɑːnd/`）：改用 `sih-KOND` / `se-COND` 右移重音。
- `OD0176-british` / `OD0176-american`（`essay`，正式动词 `/eˈseɪ/`）：改用 `es-SAY` 右移重音。
- `OD0178-british` / `OD0178-american`（`entrance`，动词）：内联 `/ɪnˈtrɑːns/`、`/ɪnˈtræns/` 去除 `"to"` 滑音。
- `OD0183-british` / `OD0183-american`（`row`，争吵义 `/raʊ/`）：内联 `/raʊ/` 修复划船误读。
- `OD0192-american`（`buffet`，猛击 `/ˈbʌfɪt/`）：内联 `/ˈbʌfɪt/` 修复 `buf-FAY`。
- `OD0718-american`（`ah`）：内联 `/ɑː/` 替换呼气感 take。
- `OD1018-american`（`mere`）：预防性重录，`w2v=miː`。
- `OD1437-british`（`make sense of`）：重录（连读处仍有轻微 `ks+s` 爆破，列入待复听）。
- `OD1628-american`（`kilogram`）：换 `"one kilogram"` 裁切，`w2v=kiloːɡram`。
- `OD1739-british`（`cheer somebody up`）：重录，`w2v=tʃɪsʌmbʌdiʌp`（无多余 `s`）。
- `OD1766-american`（`passer-by`）：改连写 `"passerby"`，`wh='Passerby'`, `w2v=pæsɚbaɪ`。
- `OD1818-british`（`paw`）：内联 `/pɔː/` 消除暗 L 尾音（列入待复听）。
- `OD1967-british`（`specialty`，目标 `/ˈspeʃəlti/`）：内联 `/ˈspeʃəlti/` 修掉英式 5 音节 `speciality`。

### Round 2 盲区复查新捞出并修复（15 条）
- `OD0928-american`（`maximize`）：原版读成 `"Naximize"`（`/n/`）→ 内联 `/ˈmæksəmaɪz/`，`w2v=mæksɪmaɪz`。
- `OD1567-american`（`balcony`）：原版读成 `"Dalcony"`（`/d/`）→ 内联 `/ˈbælkəni/`，`w2v=bælkəni`。
- `OD1772-british`（`untouched`）：原版读成 `"umtouched"`（`/m/`）→ 内联 `/ʌnˈtʌtʃt/`，`w2v=ʌntʌʃt`。
- `OD0152-american`（`fertile`）：原版读成英式 `/ˈfɜːrtaɪl/` → 拼写引导 `"FER-tuhl"`，`wh='Fertile.'`, `w2v=fɜːtəll`。
- `OD0116-american`（`voyage`）：原版偏法语 `voy-AHZH`（`/ʒ/`）→ 内联 `/ˈvɔɪɪdʒ/`，`w2v=voɪɪdʒ`。
- `OD0551-british` / `OD0551-american`（`via`）：原版读成 `/ˈviːə/`（虽为合法变体但不符清单 `/ˈvaɪə/`）→ 内联 `/ˈvaɪə/`。
- `OD0043-american`（`status`）：原版读成英式 `/ˈstætəs/` → 内联 `/ˈsteɪtəs/`，`w2v=steɪɾəs`。
- `OD1526-american`（`inquiry`）：原版偏 `/ˈɪŋkwəri/` → 内联 `/ɪnˈkwaɪri/`，`w2v=ɪnkwaɪɚɹi`。
- `OD0765-british`（`temporarily`）：原版偏美式重音 `/ˌtempəˈrerəli/` → 内联 `/ˈtemprərəli/`，`w2v=tɛmpɚɹəli`。
- `OD0555-american`（`biodiversity`）：原版吞了 `-oʊ-` → 连字符 `"bio-diversity"`，`w2v=baɪoʊdᵻvɜːsɪɾi`。
- `OD0831-american`（`magical`）：原版 `/m/` 偏弱（`w2v=naːdʒəkɔl`）→ 裁切 `"a magical day"`（`0.355–1.060s`）。
- `OD1174-american`（`mask`）：原版 `/m/` 偏软（`w2v=nask`）→ 静音间隔句 `"One. Mask."` 裁切（`1.095s`）。
- `OD1784-american`（`squirrel`）：原版音高 `386 Hz` 偏尖 → 静音间隔句 `"One. Squirrel."` 裁切（`0.915s`，`f0=323.7 Hz`，听感平稳）。
- `OD0013-american`（`exhaust`）：原版偏戏剧化叹气感 → 静音间隔句 `"One. Exhaust."` 裁切（`1.080s`，注：整体音量仍偏柔和，`rms=0.0266`）。

## 四、仍然拿不准、建议人工耳听确认的条目（9 条，`qa_status=uncertain`）

| 文件 | 词条 | 音标 | 原因 |
| --- | --- | --- | --- |
| `audio/OD0133-british.mp3` | `tunnel` | `/ˈtʌnəl/` | George 音色在原版、重录、语境裁切、内联 `/ˈtʌnəl/` 全部 4 版上均稳定呈现偏鼻唇音的 `tummel` 感，疑为克隆音色固有特点 |
| `audio/OD0166-british.mp3` | `second`（借调义） | `/sɪˈkɒnd/` | 极罕见动词重音，已用 `sih-KOND` 右移重音，建议人耳确认自然度 |
| `audio/OD0166-american.mp3` | `second`（借调义） | `/sɪˈkɑːnd/` | 同上，已用 `se-COND`（第二音节响度 +1.1 dB），建议人耳确认 |
| `audio/OD0176-british.mp3` | `essay`（正式动词） | `/eˈseɪ/` | 已用 `es-SAY` 右移重音，建议人耳确认 |
| `audio/OD0176-american.mp3` | `essay`（正式动词） | `/eˈseɪ/` | 同上（`w2v=esɛ`），建议人耳确认 |
| `audio/OD1818-british.mp3` | `paw` | `/pɔː/` | 内联 `/pɔː/` 已消除原版暗 L（`pole`），但 `whisper-small` 误识别为 `4`，建议人耳确认 |
| `audio/OD1437-british.mp3` | `make sense of` | （短语） | 重录后 `whisper-small` 仍常把 `make + sense` 连读识别为 `makes sense of`，建议人耳确认无多余 `/s/` |
| `audio/OD1257-british.mp3` | `as … as possible` | （短语） | 停顿自然、无念出省略号，但中间停顿带轻微吸气声 |
| `audio/OD1257-american.mp3` | `as … as possible` | （短语） | 同上，中间停顿带轻微吸气声 |

> 顺带建议：人工复核上面 9 条时，可一并听 1 秒 `OD0022-american`（`sigh`，轻 `/s/` 裁切）和 `OD0013-american`（`exhaust`，音量偏柔和 `rms=0.0266`）。

## 五、源清单音标检查（未做任何修改）

- 全表 `items.csv` 2,081 行音标格式规范检查：**0 异常**。
- 仅记录供编校参考：`OD1967 specialty`（英美均标 3 音节 `/ˈspeʃəlti/`）、`OD0551 via`（英美均标 `/ˈvaɪə/`），音频已均按清单目标读音生成。
