# 獭獭词典录音清单：第一、二批

交给音频生成方使用。这里只有清单和音标，没有音频。

| 批次 | 内容 | 条数 | 音频数（英、美各一条） |
| --- | --- | --- | --- |
| 1 | 课标补缺：还没有读音的课标单词和另一种读音 | 192 | 384 |
| 2 | 真题考过、且出现在 10 份以上卷子里的单词 | 1,195 | 2,390 |
| 2 | 同一标准的短语 | 694 | 1,388 |
| 合计 | | 2,081 | 4,162 |

## 文件

- `items.csv`：一行一条读音。`gaokao_count` 是真题次数，`paper_count` 是出现的卷数。
- `recording-tasks.csv`：一行一条音频，已按重要程度排好，从上往下录。`voice_name` 沿用上一批：英音 George，美音 Jessica。
- `rerecord-since-8e260005a.csv`：按提交 8e260005a 录过的，只需补录这几条。
- `supplement-1.csv`：加录的 34 个单词读音，共 64 条音频，格式和录法同单词。多数是同一拼写的另一种读音，必须按 `ipa` 录，用 `item_id`（OS 开头）和 `pronunciation_id` 对应，不能按单词对应。上面的合计不含这些。
- `supplement-2.csv`：再补 23 条音频，格式同上。OS 编号的 18 条补上一批 3,050 词里要重录或缺的读音；OD 编号的 5 条是本清单里音标又改过的（researcher、translation、translator），已录的要替换。

## 单词怎么录

- 文本读 `spoken_text`，读音以 `ipa` 为准。上一批（`eleven-v4-course-3050`）的定法是把教学音标直接放进 ElevenLabs 的 IPA 发音词典，只去掉两侧斜杠；这一批照做。
- 同一个拼写有几种读音时（如 `transfer`、`lead`、`minute`），每种各占一行，`reading_note` 写明是哪一种，必须按该行音标录，文件用 `item_id` 区分。

## 短语怎么录

- `ipa` 留空，直接按 `spoken_text` 整条自然朗读。
- 词典里的空位已经换成能读的词，如 `pick sth up` 读 `pick something up`。
- `…` 表示短停顿，不读出来。

## 音标写法

和上一批同一套：学习型 IPA，保留英美差异。

- 用 `e ər ɜːr r l ɡ`，不用 `ɛ ɚ ɝ ɹ ɫ g`。
- 英音用 `əʊ`，不写结尾的 `(r)`；美音用 `oʊ`，写出 `r`。
- 上一批里 `əl`、`ən` 有时省掉 `ə`，这一批统一写出来。
- 同一个词里主重音后面不再标次重音，单音节词不标重音；连字符词两段之间留空格。
- 音标和獭獭词典的全词典音标终稿（12-29 晚）逐条一致。

## 没有收进来的

`km`（用 kilometre 的读音）、`either`（只是可选的另一种读法）、`… speaking`（不适合单独朗读）。

## 核对程度

单词音标用 CMUdict、Wiktionary、espeak 机器比对过，再逐条人工通读，明显错误已改。没有听过任何音频，录完仍要试听。

## 执行补充（2026-12-29，分支 `audio/otter-dictionary-batches-1-2`）

本批主清单 4,162 条（基于 `8e260005a`）以及 `7c800ea33` 补录/替换 99 条（`rerecord-since-8e260005a.csv` 12 条 + `supplement-1.csv` 64 条 + `supplement-2.csv` 23 条）均放在 `audio/`，逐条哈希与质检状态见 `manifest.csv`，完整报告见 `qa-report.md`。

重要方法更正：实际执行中**未**把全表 `ipa` 去斜杠写入 ElevenLabs IPA 发音词典——上一批（`eleven-v4-course-3050`）已证实该做法在 `eleven_v4` 上会造成斜杠误读以及 `ɜː / eə / er` 外来口音漂移。本批改用 `spoken_text` + `language_code: "en"` 为主，异读词与敏感目标读音辅以英文语境短语裁切、单条内联 `/IPA/` 或重音拼写引导。
