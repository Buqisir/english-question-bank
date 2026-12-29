# 獭獭词典第一、二批读音生成与质检报告

- **源清单**：`Buqisir/english-question-bank` 分支 `claude/project-thread-w6exn2` 提交 `8e260005a42b10f66352c8cddb382108735be676`
- **交付分支**：`audio/otter-dictionary-batches-1-2`（基于 `8e260005a`，未推 `main`，未替换网站现有音频）
- **生成参数**：ElevenLabs `POST /v1/text-to-speech/{voice_id}?output_format=mp3_44100_128`，模型 `eleven_v4`，`language_code: "en"`，`stability: 0.5`，`similarity_boost: 0.75`，英音 George（`JBFqnCBsd6RMkjVDRZzb`），美音 Jessica（`cgSgspJ2msm6clMCkdW9`）
- **成品目录**：`data/vocabulary/audio-production/otter-dictionary-batches-1-2/audio/{item_id}-{accent}.mp3`
- **成品校验**：4,162 / 4,162 成功，0 失败，0 缺失，0 多余，0 小于 1KB 损坏文件；总大小 `79,573,673` 字节；抽样与全部重录/替换文件均为 `mp3, 44100 Hz, mono, 128 kbps CBR`（`-map_metadata -1`）；全量 SHA-256、时长、方法与质检状态见 [manifest.csv](manifest.csv)。

## 一、生成方式汇总（见 `manifest.csv` 的 `method` 列）

| 方法 | 条数 | 说明 |
| --- | ---: | --- |
| `plain` | 4,053 | 直接用 `spoken_text` + `language_code: "en"` 生成（含 18 条省略号短语和 4 条大写缩写；`OD1825` 去掉了末尾 `…` 避免叹气） |
| `carrier_crop` | 93 | 50 组 `reading_note` 异读词中 91 条用英文语境短语生成后按 `wav2vec2` CTC 音素边界裁切，另加 `OD0022-american`（`sigh`）、`OD1628-american`（`kilogram`）用语境裁切修复 |
| `ipa_override` | 8 | 仅在语境短语仍偏音或带滑音时对单个词启用内联 `/IPA/`（`language_code: "en"`）：`OD0183` 英美 `/raʊ/`、`OD0192-american` `/ˈbʌfɪt/`、`OD0178` 英美 `/ɪnˈtrɑːns/` `/ɪnˈtræns/`、`OD0718-american` `/ɑː/`、`OD1818-british` `/pɔː/`、`OD1967-british` `/ˈspeʃəlti/` |
| `respelling_override` | 4 | 极罕见动词重音异读词使用拼写重音引导：`OD0166` 英美（`sih-KOND` / `se-COND`）、`OD0176` 英美（`es-SAY`） |
| `plain_retry` | 4 | `OD1018-american`（`mere`）、`OD1437-british`（`make sense of`）、`OD1739-british`（`cheer somebody up`）、`OD1766-american`（`passerby`） |
| **合计** | **4,162** | |

> **说明**：没有照搬旧版“把全表 `ipa` 去斜杠放进 ElevenLabs IPA 发音词典”的做法——上一批（`eleven-v4-course-3050`）已实证该做法会导致斜杠念出、以及在 `ɜː / eə / er` 上约 28%–36% 的外国口音漂移；本批清单中也包含 22 个纯 ASCII `ipa` 和 183 条含 `ɜː / eə / er` 的词条。已将这一修正补充在 [README.md](README.md) 末尾。

## 二、质检方法与亲耳试听覆盖（如实区分）

1. **全量自动扫描（4,162 / 4,162）**
   - Pass 1：`faster-whisper base.en` + Praat 波形检查（时长、RMS、削波、句内停顿）。结果：4,008 / 4,162 匹配，154 条进入 Pass 2；全量 `dur` 范围 `0.555s–2.479s`，`rms` 范围 `0.0311–0.1380`，削波 `0.00000`，0 条漏读、0 条斜杠念出、0 条低音量/削波。
   - Pass 2：`faster-whisper small.en` + `wav2vec2-lv-60-espeak-cv-ft` 音素解码复检全部 154 条 Pass-1 不匹配 + 全部 100 条异读词 + 全部 18 条省略号短语 + 4 条大写缩写。最终自动标出 82 条 `wh_mismatch`（其中绝大多数为同音词/英美拼写差异，如 `fulfil/fulfill`、`modernisation/modernization`、`principal/principle`、`dam/damn`、`forth/4th`、`cue/Q`、`queue/Q`、`seller/cellar`、`latter/ladder`、`considerate/consider it`、`adviser/advisor`、`appoint/a point` 等）和 1 条 `long_word`（`OD0125-american BCE`，实听正常）。
2. **模型亲耳试听（`read_file` 直接听音频）**
   - 本次会话累计通过 `read_file` 直接试听了 **152** 条最终目录中的 `audio/ODxxxx-accent.mp3` 音频（含全部 100 条异读词、18 条省略号短语、4 条缩写、全部 15 条二次紧裁异读词以及全部非平凡 `wh_mismatch` 嫌疑词），连同重录/裁切候选文件共试听 **198** 个唯一 `OD*` MP3 文件。
   - 试听过程伴随模型自身的简短转写返回（`part_0`），音色质感、喘息、重音和细微口音均同时结合 `read_file` 音频内容、`wav2vec2` 音素及 Praat 声学强弱/基频指标综合判断。
   - 其余 **4,010** 条为自动扫描通过（未逐条人工/`read_file` 亲耳听）。

## 三、本轮发现并已修复的问题（17 条替换）

- `OD0022-american`（`sigh`）：原版直接叹气而非念词；改用 `"to sigh"` 语境裁切（`0.210s`），`w2v=saɪ`。
- `OD0166-british` / `OD0166-american`（`second`，借调义 `/sɪˈkɒnd/` `/sɪˈkɑːnd/`）：原版与内联 IPA 仍重读第一音节；改用 `sih-KOND`（`dI` 相对 `_ipa` 提升 +6.3 dB）/ `se-COND`（`dI=+1.1 dB`，第二音节更响）。
- `OD0176-british` / `OD0176-american`（`essay`，正式动词 `/eˈseɪ/`）：原版仍偏向名词重音；改用 `es-SAY`（英音 `dI` 提升 +5.2 dB；美音 `dI=-1.5 dB`, `F2=181.4 Hz`）。
- `OD0178-british` / `OD0178-american`（`entrance`，动词）：语境 `"to entrance"` 裁切后仍残留轻微 `w` 滑音；改用内联 `/ɪnˈtrɑːns/`、`/ɪnˈtræns/`，`w2v` 干净无滑音。
- `OD0183-british` / `OD0183-american`（`row`，争吵义 `/raʊ/`）：语境 `"a huge row"` 读成了划船 `/roʊ/`；改用内联 `/raʊ/`，`w2v=ɹaʊ`。
- `OD0192-american`（`buffet`，猛击 `/ˈbʌfɪt/`）：原版偏向自助餐 `buf-FAY`；改用内联 `/ˈbʌfɪt/`，`wh='Buffet'`, `w2v=bʌfɪt`。
- `OD0718-american`（`ah`）：原版偏呼气感；改用内联 `/ɑː/`，`wh='Ah.'`, `w2v=ɑ`。
- `OD1018-american`（`mere`）：`w2v` 曾误报 `niː`；预防性重录后 `w2v=miː`。
- `OD1437-british`（`make sense of`）：原版疑似多出 `/s/`，已重录（注：连读处仍有轻微 `ks+s` 爆破，列入待复听）。
- `OD1628-american`（`kilogram`）：原版带异常卷舌/外来音感（Whisper 识别为 `ketogram`）；改用 `"one kilogram"` 裁切，`wh='kilogram.'`, `w2v=kiloːɡram`。
- `OD1739-british`（`cheer somebody up`）：原版 Whisper 报 `Cheers somebody up`；已重录，`w2v=tʃɪsʌmbʌdiʌp`（无多余 `s`）。
- `OD1766-american`（`passer-by`）：原版读成 `pass it by` 含糊音；改用连写 `"passerby"`，`wh='Passerby'`, `w2v=pæsɚbaɪ`。
- `OD1818-british`（`paw`）：原版带暗 L 尾音（偏 `pole`）；改用内联 `/pɔː/` 消除暗 L（列入待复听）。
- `OD1967-british`（`specialty`，目标 `/ˈspeʃəlti/`）：原版读成了英式 5 音节 `speciality`；改用内联 `/ˈspeʃəlti/`，`wh='Specialty'`, `w2v=spɛʃəlti`。

## 四、仍然拿不准、建议人工耳听确认的条目（9 条，`qa_status=uncertain`）

| 文件 | 词条 | 音标 | 原因 |
| --- | --- | --- | --- |
| `audio/OD0133-british.mp3` | `tunnel` | `/ˈtʌnəl/` | George 音色在原版、重录、语境裁切、内联 `/ˈtʌnəl/` 全部 4 版上均稳定呈现偏鼻唇音的 `tummel` 感（`whisper-small` 全报 `Tummel`，`w2v=thamo`），疑为克隆音色固有发音特点 |
| `audio/OD0166-british.mp3` | `second`（借调义） | `/sɪˈkɒnd/` | 极罕见动词重音，已用 `sih-KOND` 显著右移重音，建议人耳确认自然度 |
| `audio/OD0166-american.mp3` | `second`（借调义） | `/sɪˈkɑːnd/` | 同上，已用 `se-COND`（第二音节响度 +1.1 dB），建议人耳确认 |
| `audio/OD0176-british.mp3` | `essay`（正式动词） | `/eˈseɪ/` | 已用 `es-SAY` 右移重音，建议人耳确认是否像自然动词读音 |
| `audio/OD0176-american.mp3` | `essay`（正式动词） | `/eˈseɪ/` | 同上（`w2v=esɛ`），建议人耳确认 |
| `audio/OD1818-british.mp3` | `paw` | `/pɔː/` | 内联 `/pɔː/` 已消除原版暗 L（`pole`），但 `whisper-small` 误识别为 `4`、`w2v=puo5`，建议人耳确认辅音 `/p/` 与元音 `/ɔː/` |
| `audio/OD1437-british.mp3` | `make sense of` | （短语） | 重录后 `whisper-small` 仍常将 `make + sense` 连读识别为 `makes sense of`，建议人耳确认无多余 `/s/` |
| `audio/OD1257-british.mp3` | `as … as possible` | （短语） | 停顿自然、无念出省略号，但中间停顿带轻微吸气声 |
| `audio/OD1257-american.mp3` | `as … as possible` | （短语） | 同上，中间停顿带轻微吸气声 |

## 五、源清单音标检查（未做任何修改）

- 全表 `items.csv` 2,081 行音标格式规范检查：**0 异常**（两侧斜杠齐全，无禁用符号 `ɛ ɚ ɝ ɹ ɫ g`，无多余双空格）。
- 仅记录以下现象供编校参考：`OD1967 specialty` 英美音标均为 3 音节 `/ˈspeʃəlti/`（本次已按清单把 George 的英音读法修正为 `/ˈspeʃəlti/`，而非英式常见 `speciality`）。
