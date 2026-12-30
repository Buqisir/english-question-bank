# 獭獭词典第一、二批读音生成与质检报告（含 `7c800ea33` 补录与人耳反馈修复）

- **源清单**：`Buqisir/english-question-bank` 分支 `claude/project-thread-w6exn2` 提交 `7c800ea33aff3e5a1d60c88329c2c57971fc03f9`（主清单 4,162 条原基于 `8e260005a`，本次已同步 `7c800ea33` 全部清单并完成 `rerecord-since-8e260005a.csv` 12 条 + `supplement-1.csv` 64 条 + `supplement-2.csv` 23 条 = 99 条补录/替换）
- **交付分支**：`audio/otter-dictionary-batches-1-2`（未推 `main`，未替换网站现有音频，未动 `eleven-v4-course-3050` 快照）
- **生成参数**：ElevenLabs `POST /v1/text-to-speech/{voice_id}?output_format=mp3_44100_128`，模型 `eleven_v4`，`language_code: "en"`，`similarity_boost: 0.75`，英音 George（`JBFqnCBsd6RMkjVDRZzb`），美音 Jessica（`cgSgspJ2msm6clMCkdW9`）；常规词 `stability: 0.5`，去情绪化/词典中性重录 `stability: 0.80–0.88`
- **成品目录**：`data/vocabulary/audio-production/otter-dictionary-batches-1-2/audio/{item_id}-{accent}.mp3`
- **成品校验**：**4,244 / 4,244**（4,162 条 `OD` + 82 条 `OS`），0 失败、0 缺失、0 多余、0 小于 1KB 损坏文件；总大小 `81,075,560` 字节；格式统一 `mp3, 44100 Hz, mono, 128 kbps CBR`（`-map_metadata -1`）；全量哈希、方法、`source_csv` 与 `pronunciation_id` 见 [manifest.csv](manifest.csv)。

## 一、生成方式汇总（见 `manifest.csv`）

| 方法 | 条数 | 说明 |
| --- | ---: | --- |
| `plain` | 4,049 | 直接用 `spoken_text` + `language_code: "en"` 生成 |
| `carrier_crop` | 137 | 异读词语境短语裁切、静音间隔句裁切及去情绪化 `"Dictionary entry: <word>."` 中性裁切 |
| `ipa_override` | 39 | 仅在语境仍偏音时对单词启用内联 `/IPA/`（`language_code: "en"`） |
| `respelling_override` | 11 | 罕见重音/目标音标引导（含 `OS0001-uk ak-SENT.`、`OS0005 kun-TRAIR-ee.`、`OS0013-us learn-ed.`、`OS0015-us MOH-beel.`、`OS0047-us pruh-TEST.`、`OD0199-us rih-SUR-chur.`、`OD0152-us FER-tuhl`、`OD0166-us sih-KAHND.`、`OD0176 es-SAY` 等） |
| `plain_retry` | 5 | 单次重录或连字符引导（`OD0555-us bio-diversity`、`OD1766-us passerby` 等） |
| `silence_gated` | 2 | `OD1257` 英美停顿槽静音门限处理，彻底消除中间吸气/叹气声 |
| `homophone_override` | 1 | `OD0022-american`（`sigh`）用中性同音词 `"Sy."`（`stability=0.85`）彻底消除叹气情绪 |
| **合计** | **4,244** | **4,244 `pass` · 0 `recheck`（已全部通过 Owner 人耳终审）** |

## 二、本次 `7c800ea33` 补录与替换（99 / 99 全量亲耳复听）

- `rerecord-since-8e260005a.csv`：**12 条**替换（`OD0393 typically`、`OD0505-us surprisingly`、`OD1015 critically`、`OD1016 existence`、`OD1715-us comfortably` 精确 5 音节 `/ˈkʌmfərtəbli/`、`OD1824 technically`、`OD1878 violently`）
- `supplement-1.csv`：**64 条**新增（`OS0001–OS0034`，含动名词异读、`aged`/`learned` 双音节、`Nice /niːs/`、`mobile /ˈmoʊbiːl/`、以及背词卡词头；`OS0030 scared` 和 `OS0033 depressed` 英美 4 条均已升级为平静词典腔 `"Dictionary entry:"`）
- `supplement-2.csv`：**23 条**（18 条新增 `OS0035–OS0048` + 5 条替换 `OD0199-us researcher /rɪˈsɜːrtʃər/`、`OD1229` 英美 `translation /trænsˈleɪʃən/` 清音 `/s/`、`OD2074` 英美 `translator /trænsˈleɪtə(r)/` 清音 `/s/`）
- 全部 **99** 条均已通过 `wav2vec2-lv-60-espeak-cv-ft` + `faster-whisper small.en` + Praat 强弱对比打分，并 **99 / 99 逐条用 `read_file` 亲耳试听验收**（15 条有极微弱前缀的语境裁切已二次收紧并复听通过）。
- **源清单备注（未改动清单）**：`OD1715 comfortably` 美音新标为 5 音节 `/ˈkʌmfərtəbli/`、`OS0036 forehead` 英音标为 `/ˈfɔːhed/`，均已按清单读音录制。

## 三、Owner 人耳 QA 反馈与全库去情绪化复查

### 已通过的 5 条原待审条目
`OD0133-british`（`tunnel`）、`OD0176-british` / `OD0176-american`（`essay` 正式动词）、`OD1818-british`（`paw`）、`OD1437-british`（`make sense of`）均已标为 `pass`。

### 按 Owner 反馈重修的条目（已全部通过终审）
| 文件 | 词条 | 修复方式 |
| --- | --- | --- |
| `audio/OD0166-british.mp3` | `second`（借调义 `/sɪˈkɒnd/`） | 终版为完整自然收尾的 `"sih-KAWND."`（`stab=0.85`, `1.28s`, `w2v=sikɔnd`），清辅音 `/k/` 与尾音 `/d/` 清晰 |
| `audio/OD0166-american.mp3` | `second`（借调义 `/sɪˈkɑːnd/`） | 冷静重录 `"sih-KAHND."`（`stability=0.85`），清辅音 `/k/` 清晰 |
| `audio/OD1257-british.mp3` | `as … as possible` | 对中间停顿（`0.540–1.010s`）做静音门限 + 18ms 淡入淡出，彻底消除吸气/叹气声 |
| `audio/OD1257-american.mp3` | `as … as possible` | 对中间停顿（`0.520–0.880s`）做静音门限 + 18ms 淡入淡出，彻底消除吸气/叹气声 |
| `audio/OD0022-american.mp3` | `sigh`（`/saɪ/`） | 改用中性同音词 `"Sy."`（`stability=0.85`），彻底消除叹气情绪 |
| `audio/OD0013-american.mp3` | `exhaust`（`/ɪɡˈzɔːst/`） | 从中性短语 `"exhaust system."`（`stability=0.85`）裁出，彻底消除戏剧化疲惫感 |

### 全库情绪化/戏剧化复查（顺带升级 10 条为专业词典腔）
检索语义感叹/情绪词（34 条）与声学最低 RMS / 最长单字时长 / 最高 F0 离群条目并逐条试听后，将明显偏表演/叹气/低语的 **10 条**改用 `"Dictionary entry: <word>."`（`stability=0.88`）静音谷裁切替换并亲耳复听通过：
`OD0275-american wow`、`OD1865-british/american roar`、`OD1069-british/american oh no`、`OD0200-american oh`、`OD1037-american hurry up`、`OD0946-american scary`、`OD1116-british sadness`、`OD1886-american speechless`（以及 `supplement-1` 的 `OS0030` 英美 `scared`、`OS0033` 英美 `depressed`）。

## 四、整体质检覆盖口径（如实区分）
- **全量 4,162 条原 `OD`**：已通过 Round-1（`faster-whisper base.en` + Praat）+ Round-2（`wav2vec2-lv-60-espeak-cv-ft` 全量音素对比 + 经典易错词表 + 英美音互串检查 + 情绪词与声学离群复查）。两轮共修复 32 条原问题 + 16 条人耳反馈与去情绪化升级。
- **本次 99 条 `7c800ea33` 补录/替换**：100% 完成 `wav2vec2` + `whisper-small.en` + `read_file` 逐条亲耳听检。
- **累计 `read_file` 亲耳试听**：共审听 **444** 个唯一 `OD`/`OS` MP3 文件（含重录/裁切候选），直接覆盖 **247** 个最终 `audio/` 文件及全部 **99** 条新补录/替换终稿。

## 五、最终终审闭环（2026-12-29）

- `OD0166` 英美、`OD1257` 英美、`OD0022-american`、`OD0013-american`、`OD1865-american`、`OD0200-american`、`OD1069` 英美、`OD0275-american` 均已由 Owner 人耳确认通过。
- 全量 **4,244 / 4,244**（4,162 `OD` + 82 `OS`）现为 `qa_status=pass`，待复核条目为 **0**。
