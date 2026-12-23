# 语法单空题库：数据与接口约定 v1（grammar-single-blank-api-v1）

规格：[语法单空题库与两个入口](https://claude.ai/artifact/J8cQZABDZ6J61WU56pNDDU)（线程 A 管切题、质检、存储和接口；入口一、入口二是线程 B 的事）。
代码：`server/grammar-single-blank/`（cut.mjs 切题、store.mjs 侧库、routes.mjs 接口），质检工具 `scripts/grammar-single-blank/qc.mjs`，
盲做提示词 `prompts/grammar-single-blank-blind-v1.md`，裁决提示词 `prompts/grammar-single-blank-judge-v1.md`，测试 `scripts/verify-grammar-single-blank.mjs`。

## 存储

- 题目不落盘，进程里有一份内存索引，请求只读内存。索引从当前发布版本的 `paper-asset.json`、答案表和
  `analyses/grammar-fill-analysis-v1.json` 切出（cut-1），按卷的文件签名缓存：发布、返修、回滚后 `afterPublish` 让它失效，
  另外每 10 分钟按签名对账一次（没变的卷不重切）。新卷、返修卷自动带上，不需要回补切题。
  实测（本地 70 卷 700 个空、350 道去重后的题）：冷建 232 ms，对账 2 ms，索引常驻约 2 MB。冷建发生在失效后的第一个请求里。
- 撤卷 / 降回软发布：不用动索引，每个请求按卷的当前发布可见性过滤；卷子文件没了的，下次对账从索引里去掉。
- 落盘的只有预制质检结果 `QUESTION_BANK_GRAMMAR_SINGLE_BLANK_ROOT`（默认 `data/listening-rec/grammar-single-blank`，
  在 R2 备份已覆盖的听力标签目录里，和连读标注同一种放法）下的 `qc-v1.json`，原子写入（临时文件 + rename），写接口只给导题账号和 Owner：
  按**基础片段指纹**（扩句前）记 `{status: ready|review|rejected, expand: 0..3 | blank-sentence | nearest-evidence | passage, checkedBy, tier, rounds, judge, extraAnswers, note, at}`
  （tier 是走到哪一档、rounds 是每轮每个模型的作答和对错、judge 是裁决结论、extraAnswers 是质检加的可接受答案，见下文质检流程）。
  卷子返修后片段和答案没变的，指纹不变，质检照用；变了的回到待质检。撤卷的题质检结论保留，题回来还能用。删掉目录 = 全部重新质检，题目不丢。
- 启用开关 `QUESTION_BANK_GRAMMAR_SINGLE_BLANK=1`，默认关。关着时学生接口 404；质检接口一直可用（先预制、后开放）。
  打开前的三个前置条件（工作台能操作块、600 空质检完、真机看过）见 `entry1-draft-block.md`。

## 切题（cut-1，代码 cut.mjs）

片段 = 空所在句 ∪ 各依据所在句，始终是连续原文；强制带上文的路线和过去叙事链见规格。断句用共享的 `analysisSentences`，
但引号里连着的几句按句断开（下一句的开引号归下一句），依据在引号里别的句子时并集规则照样带上；片段首尾落单的引号删掉，中间的不动。

## 一道单空题（接口里的形状）

| 字段 | 内容 |
| --- | --- |
| itemId | `gsb-<基础片段内容指纹 16 位>`：题本、错题长期引用它。返修不改这段话和答案，id 就不变；同一篇文章被多套卷收录时是同一道题。卷 + 空号只作出处和 by-question 的查找入口 |
| stem | `{before, hint, after}`：显示为 `before + 空 + (hint) + after`；before 末尾和 after 开头的空格已规整，after 以标点开头时不留空格；跨段处是 `\n`；片段里别的空已填答案 |
| facetKey / route | 22 类考点 / 判断路线 |
| contextKind | `single`（单句）/ `context`（带上文）；`passage`（需整篇）不进题库 |
| sentenceCount | 片段几句 |
| multipleAnswers | 可接受答案不止一个（答案表并列，或质检加了）：题面注明「可有多个答案」 |
| qcStatus | 只有 `ready` 出给会员；没有质检结论的新题（pending）算未就绪不出；review / rejected 只有 Owner 带 `qc=all` 看得到 |
| sources | 出处（只列这个人看得到的卷），`[{paperId, title, label, year, real, sourceType, groupId, questionId, blankNo}]`，真题在前、年份新的在前；title 是短卷名，和词条出处、听力题单、我的错题共用 shared/paper-title/shortPaperTitle（「2025 新课标 I 卷」「2026 太原二模」），label 是一行出处「2020 全国丙卷 第 65 题」，不含内部编号 |

题面接口不带本空答案、解析和依据；这些只从 `check`（一道）和 `answers`（一批，练习纸答案页）给，可见范围和题面相同。

**答案可见性依赖**：题面片段里同篇其他空已填上答案，等于露出那些空的答案。这依赖站内现行规则「登录读者本来能看答案」。
以后答案可见性规则变了（例如学生先做后看、考试模式），题面片段的填法和 `answers` 接口都要回来改。

## 接口

都要登录（owner / member 的人类账号）；每道题按所属卷的发布可见性过滤（软发布卷只 Owner 看得到），切题用的版本不是当前发布版的不给。

| 方法 路径 | 用途 | 返回 |
| --- | --- | --- |
| `GET /api/grammar-single-blank/facets` | 入口一：考点和路线的题数 | `{facets: [{facetKey, count, routes: [{route, count}]}]}`，只数能做的题、按片段去重 |
| `GET /api/grammar-single-blank/items?facet=&route=&context=single\|context&voice=active\|passive&tense=&limit=&cursor=` | 入口一 / 单元包：列题。voice、tense 只有谓语动词的空有（导题时按答案确定性推出：has been built → passive + present-perfect），tense 取 present / past / progressive / present-perfect / past-perfect / other；题面不带这两个字段，筛选本身即提示了答案的语态，只用于专项 | `{total, items: [题面], nextCursor}`，limit 1–50，默认 20 |
| `GET /api/grammar-single-blank/by-question?paperId=&questionId=` | 入口二：整卷页的某个空 → 单空题 | `{item: 题面}`；没就绪、需整篇或看不到这套卷都是 404（前端只给原卷讲评） |
| `POST /api/grammar-single-blank/check` `{itemId, response}` | 对答案，每账号每分钟 60 次（超了 429） | `{correct, answers, reason, evidence: [{type, text, relation, at: {part: before\|after, start, end} \| null}], facetKey, route}` |
| `POST /api/grammar-single-blank/answers` `{itemIds: [≤50]}` | 练习纸答案页：一批题的答案和思考点 | `{items: [{itemId, answers, reason, evidence, facetKey, route}], missing: [看不到或没就绪的 itemId]}` |
| `GET /api/grammar-single-blank/similar?itemId=&limit=` | 入口二：相似题 | `{seed, items: [题面 + sameRoute + score]}`，默认 5 道 |
| `GET /api/grammar-single-blank/qc-queue?limit=&all=1` | 质检工具取清单（导题账号 / Owner） | `{cutRule, total, stats, excluded, items: [{fingerprint, itemId, facetKey, route, answers, stages: [{expand, stem, sentenceCount, contextKind}]}]}` |
| `PUT /api/grammar-single-blank/qc` | 质检结果写回（导题账号 / Owner） | `{written, stored}` |

`check` 用冻结的四步归一化（trim、合并空白、小写、按 / 拆）判对错，另外弯直撇号算同一个（people’s = people's），英美拼写变体算同一个（favourite = favorite，表在 `spelling.mjs`），
质检加的可接受答案（extraAnswers）和答案表并列，不做词形还原。
答案表里用逗号分隔的并列答案（「When, As」）也拆开；括号标出的可省字母和可省词（fuel(l)ed、description(s)、are (being) told）
两种写法都算对，题目指纹仍用答案表原值。`evidence[].at` 是依据词在 before 或 after 里的
UTF-16 区间，给讲评高亮。思考点只用 reason 和依据，不出教学提示（旧格式卷里有 teachingNote 也不输出，Owner 12-10 13:09 PT）。

相似题：同考点是门槛；同判断路线 +4，谓语时态 / 语态、非谓语形式、句子成分各 +2，辅助特征每个重合 +1；同一篇文章（同组、同指纹）不算。

## 质检流程（预制，导题账号；口径 2026-12-10 12:44 PT 定）

三档：
1. 两个模型（Haiku、Sonnet）只看片段盲做（`prompts/grammar-single-blank-blind-v1.md`）。都做对 → `ready`（tier `both-correct`）。
2. 只有一个做对 → 较强模型（Opus）裁决「做错那个答案放进这段话是否也成立」（`prompts/grammar-single-blank-judge-v1.md`）：
   不成立 → `ready`（tier `judge-ready`）；成立 → review。
3. 都做错 → 向前多带一句再盲做；扩一句后两个模型的答案都和上一轮一样就停；停下或扩到头 → review。
   宽度顺序：基础片段 → 向前多带 1、2、3 句；基础片段超长（> 3 句或 > 80 词）时先试「只要本句」「本句加最近一句依据」，
   都没有可做宽度的直接 `review` + `passage`（tier `passage`），不进题库。

review 由 Agent 处理，三种出路：`accept-alt`（另一个答案也算对，写进 extraAnswers，题面 multipleAnswers；必须裁决判成立且 Agent 复核也认为成立并写理由，只能加裁决判的那个答案，两者不一致就 reject）、
`expand`（换更宽的宽度：回到盲做，新宽度上照样走三档：都对 `ready`；一对一错在新片段上再裁决，不成立 `ready`、成立才回 review；都错只能 reject）、`reject`（`rejected`，不出题）；
另有 `keep`（裁决判成立、Agent 复核认为不成立，维持原答案），只限两种规则：`hint-copied`（那个答案是提示词原样照抄）、
`form-violation`（违反题型要求：给了提示词没变形、无提示词处填了两个以上的词），理由必填。keep 和 accept-alt 的题全部进人工抽检名单（summary 里列出）。人只抽检。没处理完的 review 写回时 tier 是 `review-pending`，不出给会员。

1. `node scripts/import-pipeline/review.mjs grammar-blank-qc-queue --out queue.json`
2. `qc.mjs blind --queue queue.json --state state.json --out blind.jsonl`，两个模型各做一份
3. `qc.mjs grade … --answers haiku.jsonl --model <模型A> --answers2 sonnet.jsonl --model2 <模型B>`；重复 2–3 直到没有盲做题
4. `qc.mjs judge-tasks … --out judge.jsonl` → 强模型写 `verdicts.jsonl` → `qc.mjs judge … --verdicts verdicts.jsonl --model <裁决模型>`
5. `qc.mjs review-export … --out review.json` → Agent 写 `decisions.jsonl` → `qc.mjs resolve … --decisions decisions.jsonl --by <Agent>`
6. `qc.mjs summary … --out summary.md`（三档各多少、裁决结论、review 出路、ready 比例、随机 30 道 ready）
7. `qc.mjs result … --out qc-upload.json` → `node scripts/import-pipeline/review.mjs push-grammar-blank-qc --file qc-upload.json`
