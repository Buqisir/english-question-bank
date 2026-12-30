# 3050 词条英美读音试听与人工 QA 快照

审核进度截至 2026-12-16 11:09 UTC。英音 George、美音 Jessica 各 3,116 条，模型为 ElevenLabs eleven_v4。原批次 ID 为 `eleven-v4-course-3050-a2bf5c666ffe`。这些是试听候选，未替换课程音频。

**从第 16 批第 2431 条 strength 英音继续。** 将本目录连同 audio 一起取到本地，用浏览器打开 [2431–2630 试听页](QA-2431-2630.html)。页面仅供播放。整页听完后反馈不合格编号，其余按通过记录。若只听了一部分，注明范围，未听部分保留待审。

| 范围 | 过关 | 不过关 | 待审 |
| --- | ---: | ---: | ---: |
| 1–2430 | 2,212 | 218 | 0 |
| 2431–6232 | 0 | 0 | 3,802 |

## 核对记录

- [reviews.csv](reviews.csv) 按原编号排列，可筛选 review_status 的 approved、rejected、pending。audio_file 对应 audio 目录中的原始 MP3。全部 6,232 个文件均与审核数据库的 SHA-256 和离线包同编号文件核对一致。
- [events.jsonl](events.jsonl) 按事件 ID 保留 2,442 次审核操作，含 12 次通过后改判。逐条重放与最终状态及修订号一致。
- chat-review-receipts 保存原始反馈和修正记录。chat-review-progress.json、chat-review-policy.json 和 chat-review-batch-current.json 保留进度、判定规则和当前页清单。原记录中的绝对路径指向当时的工作区，试听请用上面的相对路径。nextStart 为本页之后的起点，当前页尚未审核。
- qa.sqlite 是原审核库的一致性快照。需要继续写入时，将它和 audio 复制到独立工作目录，保留快照和已有进度。frozen-inventory.json 是生成时的词条表。
- generation.jsonl 以编号关联 6,224 对生成请求与结果及 8 条试音复用来源。trials 下分别保留直接使用教学 IPA 的 A/B 试音及选择记录、record 名词与动词重音实验。28 个试音文件含拼接试听版和复用素材，不另计入 QA 总数。

## 修复替换记录（2026-12-29）

本分支已在保留原始快照提交 `b810d79f6`（供随时回溯/对比）的基础上，直接替换了 `audio/` 下 **1,371** 条重录/语境裁切修复后的 MP3（其余 4,861 条保持原样，全部 6,232 条仍按原文件名存放、非软链接）。

- 逐条替换对照与前后 SHA-256：[qa-repair-2026-12-29/changes.csv](qa-repair-2026-12-29/changes.csv)
- 全部 6,232 条最终清单：[qa-repair-2026-12-29/manifest_6232.csv](qa-repair-2026-12-29/manifest_6232.csv)
- 修复与复检报告：[qa-repair-2026-12-29/final_report.md](qa-repair-2026-12-29/final_report.md)
- 说明：`qa.sqlite`、`reviews.csv`、`events.jsonl` 仍保留 `b810d79f6` 时的原始审核快照未改写，避免破坏原审核日志；另 `supplement-2.csv` 中补本批缺漏/重录的 18 条 `OS0035–OS0048` 位于分支 `audio/otter-dictionary-batches-1-2`。
