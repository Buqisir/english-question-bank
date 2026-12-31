# 生词本存储和接口约定 v1（第 1 步）

维护：生词本联动第 1 步（规划 https://claude.ai/artifact/QKeTm9T1rnqP35QewqArJe ）。状态：2026-12-10 08:4x PT 实现完成（分支 claude/project-thread-ko4wfb，未进 main）。字段只加不改。
第 2 步（卷面标记/新页面）、第 3 步（听写/词汇表批量收词/导出）、听力题本、复习线程按这份接。

## 0. 生产现状（2026-12-10 一次只读统计，服务器一条 SELECT）

用户 1、词条 2、语境 2（同一卷、同一版本，都是 surface: 词条，补全都失败），没有多版本词条。
所以回填只要做对，不用做细；旧表保留一个发布周期后再删。

## 1. 存储（用户库，新表；旧三张表不再写，第 2 次部署删除）

为什么是新表而不是旧表加列：旧唯一约束写在 CREATE TABLE 里，SQLite 不能单独删，换唯一键只能重建表；
新表 + 回填等价，且第一次部署不删任何东西。

- `vocabulary_notebook_words`：一行 = 一个人的一个词（跨卷合并）。
  `id, user_id, word_key, entry_id, kind('word'|'phrase'), headword, pronunciation_json,
   created_at, updated_at, last_added_at, deleted_at(预留 O8，现恒 NULL)`，唯一 `(user_id, word_key)`。
  `word_key` = 獭獭 entryId（如 `w:found`）；獭獭没有时用旧词典词头 `lemma:<词头>`，再没有用 `surface:<小写词形>`。
  獭獭以后收录了（按锚点重查或按词形重查），读的时候自动改成 entryId，已有同 entryId 的词就并过去。
- `vocabulary_notebook_occurrences`：一行 = 收的一处出处。**id 沿用旧语境 id**（复习卡来源键不变）。
  位置字段 = 词典底座稳定锚点：`paper_id, version_name, source_revision(收词时), group_id, block_kind, block_id,
  paragraph_id, question_id, option_label, segment_id, transcript_sentence_id, sentence(1 起，NULL=只到段落),
  sentence_start, start, end(句内 code point), parts_json, block_hash, sentence_text, sentence_digest, surface,
  audio_start_ms, audio_end_ms`；义项 `sense_id, sense_source`；补全字段沿用（译文开关不动）。
  唯一 `(user_id, source_kind, paper_id, block_id, sentence_digest, start, end)`，不含卷版本：返修后同一句同一处不会重复收。

## 2. 锚点（和底座 contract §3 同口径）

```
anchor = { source: 'paper'|'listening', paperId, groupId,
           blockKind: 'paragraph'|'stem'|'option'|'bank'|'transcript'|'table-cell'|'figure-caption'|'instruction',
           blockId,            // 卷面叶子 id；听力 = 'listening:<segmentId>:<sentenceId>'
           paragraphId?, questionId?, optionLabel?, segmentId?, sentenceId?,
           sentence,           // splitSentences(块原文) 序号，从 1 开始；null = 段落级
           start, end,         // 句内 code point，句子起点 = 去掉句首空白后
           parts?,             // 短语各段 [[s,e],…]
           blockHash,          // hashPhraseBlock(块原文)
           audio?: { startMs, endMs } }
```

## 3. 读时三步重对齐（marks、单词详情、按卷视图都走）

1. 块还在且 blockHash 相同 → `alignment:'exact'`。
2. 块文本变了：在同一块里找原句文本，找到 → 更新句序，`'moved'`。
3. 找不到 → `'paragraph'`（卷面不画，回原卷落到块/段）；块也没了或卷不可见 → `'missing'`（回原卷变灰）。
旧数据（只有流编号和 UTF-16 偏移）第一次被读到时按当时版本换算成锚点并写回。
写回失败（库忙、只读）不影响这次读，照样返回算好的结果，下次读再写；写回是幂等的（同锚点、同词条），并发读同一卷只会写成同一个结果。
听力出处不做 1–3 步：底座 ready 且找到同一听力段同句时，原句 sha 相同 → `'exact'`，不同 → `'paragraph'`（落到听力段）；底座未 ready 或找不到 → `'stored'`（按学生收时的原句显示）。原句上限 8000 字符。

## 4. 接口（都在 /api/vocabulary-notebook/ 下，登录用户只见自己的）

- `GET words?q=&sort=recent|frequency|alpha&paperId=&groupType=&mastery=&cursor=&limit=40`
  → `{ items:[{ wordId, wordKey, entryId, kind, headword, pronunciations, gloss:{ text, senseId, pending }, occurrenceCount,
      paperCount, latest:{ occurrenceId, paperId, paperTitle, sentenceText, highlight:{start,end}, focus }, frequency:{gaokao,mock,papers}|null,
      mastery:null|'new'|'learning'|'known' }], nextCursor, total }`
  frequency = { gaokao, mock, papers, realPapers, byYear, years, source }：papers/realPapers（徽章「25/37 卷真题」）只有接上
  词频模块（runtime 选项 frequencyReader(entryIds,{viewer})，词频看板分支进 main 后在 api.mjs 接一行）才有，否则为 null，
  徽章按 FrequencyBadge 退成「真题 N 次」；底座 ready 时次数取 entryStats，否则取词条自带计数；非獭獭词 frequency 为 null。
  latest.focus 是存下的锚点（未重对齐，点开再走 words/:id 或回原卷时以卷面为准）。
  mastery 来自复习线程 context.wordReview.masteryByEntryIds(userId, keys)（runtime 选项 masteryReader；键 = entryId，非獭獭词用 word_key），现为 null，masteryAvailable:false 时 mastery 筛选不生效。
- `GET words/:wordId` → `{ word:{wordId,wordKey,entryId,kind,headword,pronunciations,frequency}, papers:[{ paperId, paperTitle, available, contexts:[同按卷视图的 context] }] }`。
- `GET papers` → `{ papers:[{ paperId, paperTitle, shortTitle, entryCount, lastAddedAt }] }`，卷名由服务器取当前发布名。
- `GET papers/:paperId` → 按卷视图（保持旧形状 revisions[0].groups[].entries[].contexts[]，组名取当前值；entry 多 paperId、wordId、entryKey(獭獭编号)、kind；
  context 多 occurrenceId、anchor、alignment、focus、sense{senseId,pending,source}；source.selectionInSentence 是 sentenceText 里的
  UTF-16 区间（直接 slice），source.spanCodePoints 是同一段的 code point（= anchor.start/end），source.groupTitle 是当前组名；卷下线时 available:false、focus:null）。
- `GET papers/:paperId/marks` → `{ paperId, sourceRevision, wordCount, masteryAvailable, groups:{groupId:组名}, marks:[{ occurrenceId, wordId, entryId, senseId, headword, surface,
  gloss:{text,senseId,pending}, groupId, groupTitle, mastery, anchor, alignment, streamRange }], paragraphMarks:[同形，无 streamRange] }`。
  streamRange 和前端 usePaperSelectionTranslation 用同一个 shared/paper-selection/sourceProjection.mjs 从同一份 screen 消费结果算出；
  前端先比对回包 sourceRevision 和自己 source.sourceRevision，相同才直接用 streamRange，不同就重取或退回 anchor。
  marks 只放当前版本能画的（exact/moved），streamRange 是卷面选区流里的 UTF-16 区间（streamId/start/end），可直接交给 streamRangeToDomRange；
  paragraphMarks 是只对到段落的（卷面不画）。卷不可见回 404。整卷页打开取一次。
- `POST contexts`：旧 body（`vocabulary-notebook-add-v1`，选区 segments）照收；新 body `vocabulary-notebook-add-v2`：
  `{ schemaVersion, clientMutationId, item }`，item 见下。
- `POST contexts/batch`：`{ schemaVersion:'vocabulary-notebook-batch-v1', clientMutationId, items:[item ≤50] }`
  → `{ results:[{ index, created, occurrenceId, wordId } | { index, error:{ code, message } }] }`，逐条成败，不整批回滚。
- item：`{ paperId, sourceRevision?, anchor, entryId?, senseId? }`。服务器按当前卷面核对块、句、偏移和词形；
  传了 entryId 要和锚点处的词典行一致（或锚点处没有索引行），否则该条 `NOTEBOOK_ENTRY_MISMATCH`。
  听力 item：anchor.source='listening' + segmentId + sentenceId + sentenceText（必填）+ audio；底座 ready 时按原文 sha 核对，未 ready 时按传来的原句存（只进本人生词本）。
- `POST selection-state`、`POST contexts/:id/enrich` 照旧（enrich：獭獭词不再调模型选义，只补整句译文，开关不变）。
- `DELETE contexts/:id` → `{ deleted, entryId, entryRemoved, remainingContexts }`。
- `DELETE entries/:wordId` 整词删；`?paperId=` 只删这份卷里的出处 → `{ deleted, contexts, remainingContexts, entryRemoved }`。
- `POST contexts` 的回包多了 `occurrenceId`、`wordId`（与 contextId、entryId 同值，旧字段保留）。
- `GET status` 多了 `storage:'notebook-v2'`、`batchLimit`、`otterIndexReady`、`masteryAvailable`。
- focus（回原卷参数，和点词线程约定一致）：`{ paperId, groupId, paragraphId?, questionId?, optionLabel?, sentence, start, end, word }`
  → `?view=paper-browse&paperId&focusGroupId&focusParagraphId&focusSentence&focusStart&focusEnd&focusWord`。

## 5. 释义

gloss 优先取这一处的已判义项（底座行或 git 出现索引）；未判义取词条第一义，`pending:true`（显示「待确认」）；
词典没有的词用旧补全结果。整句译文沿用现有开关，不扩大。

## 6. 给别的线程

- 复习线程：来源键 = occurrenceId（= 旧 context id）；需要 `statusByEntries(userId, entryIds)`，我在 words 里调用。
- 听力题本：用 `contexts/batch` 的听力 item。
- 词汇表线程：用 `contexts/batch`，item 里直接放 listPaperOccurrences 的锚点 + entryId/senseId。
