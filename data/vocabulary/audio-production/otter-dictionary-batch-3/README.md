# 獭獭词典录音清单：第三批

交给音频生成方使用。这里只有清单和音标，没有音频。

| 内容 | 条数 | 音频数（英、美各一条） |
| --- | --- | --- |
| 真题考过、出现在 10 份以下卷子里的单词 | 1,372 | 2,744 |
| 同一标准的短语 | 828 | 1,656 |
| 同形不同音的词补录的另一种读音 | 22 | 44 |
| 合计 | 2,222 | 4,444 |

编号 OD2082 到 OD4303，接着第一、二批往下排，不重号。第一、二批和 3,050 词那批录过的都没有收进来。

## 文件

- `recording-tasks.csv`：一行一条音频，从上往下录。`voice_name` 沿用前两批：英音 George，美音 Jessica。
- `items.csv`：一行一条读音，带词典里的词条编号、真题次数和出现卷数。`source` 是 `extra-reading` 的 22 条就是补录的另一种读音，它们的主要读音留在第四批以后。

## 单词怎么录

- 文本读 `spoken_text`，读音以 `ipa` 为准。
- 沿用第一、二批定下的生成办法（见分支 `audio/otter-dictionary-batches-1-2` 的 `qa-report.md`）：用 `spoken_text` 加 `language_code: "en"`，不要把全表音标写进 ElevenLabs 发音词典；异读词和念偏的词再单独引导。
- 同一个拼写有几种读音时（如 `insert`、`converse`、`reread`），每种各占一行，`reading_note` 写明是哪一种。每行按自己的音标单独录，不能互相复用。
- 音频用 `item_id` 加 `accent` 对应，不要按单词对应。`pronunciation_id` 要原样留在交付记录里。

## 短语怎么录

- `ipa` 留空，直接按 `spoken_text` 整条自然朗读。
- 词典里的空位已经换成能读的词，如 `tidy (sth) up` 读 `tidy something up`。
- `…` 表示短停顿，不读出来，停顿处不要有吸气声。

## 音标

单词音标取自 12-29 晚的全词典音标表（`全词典音标-带读音编号-1229晚.csv`），逐条一致，写法和前两批相同。英音不写结尾的 `(r)`，美音写出 `r`。清单这一步没有听过音频，也没有再逐条通读音标。

`alternate` 的形容词和名词读音相同，只录一次，另一个编号写在 `also_pronunciation_ids`。

## 交付记录（分支 `audio/otter-dictionary-batch-3`）

- 音频：`audio/{item_id}-{accent}.mp3`，共 **4,444 / 4,444** 条（0 失败），规格 `mp3 / 44100 Hz / mono / 128 kbps CBR`（`-map_metadata -1`）。
- 清单：`manifest.csv`（4,444 行，LF 换行，原样保留 `pronunciation_id` 与 `also_pronunciation_ids`）。
- 质检报告：`qa-report.md`（含全量自动扫描口径、亲耳试听精确统计、全部 117 条修复明细、源音标备忘与 7 类避坑指南）。
