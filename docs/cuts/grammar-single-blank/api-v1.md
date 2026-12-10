# 语法单空题库：数据与接口约定 v1（grammar-single-blank-api-v1）

规格：[语法单空题库与两个入口](https://claude.ai/artifact/J8cQZABDZ6J61WU56pNDDU)（线程 A 管切题、质检、存储和接口；入口一、入口二是线程 B 的事）。
代码：`server/grammar-single-blank/`（cut.mjs 切题、store.mjs 侧库、routes.mjs 接口），质检工具 `scripts/grammar-single-blank/qc.mjs`，
盲做提示词 `prompts/grammar-single-blank-blind-v1.md`，测试 `scripts/verify-grammar-single-blank.mjs`。

## 存储

- 题目不落盘：每次从当前发布版本的 `paper-asset.json`、答案表和 `analyses/grammar-fill-analysis-v1.json` 现切（cut-1），按文件签名缓存，
  快照 10 分钟重建。新卷发布、旧卷返修后自动带上，不需要回补切题。
- 落盘的只有预制质检结果 `QUESTION_BANK_GRAMMAR_SINGLE_BLANK_ROOT`（默认 `data/grammar-single-blank`）下的 `qc-v1.json`：
  按**基础片段指纹**（扩句前）记 `{status: ready|review|rejected, expand: 0..3 | blank-sentence | nearest-evidence | passage, checkedBy, blindAnswers, note, at}`。
  卷子返修后片段和答案没变的，指纹不变，质检照用；变了的回到待质检。删掉目录 = 全部重新质检，题目不丢。
- 启用开关 `QUESTION_BANK_GRAMMAR_SINGLE_BLANK=1`，默认关。关着时学生接口 404；质检接口一直可用（先预制、后开放）。

## 一道单空题（接口里的形状）

| 字段 | 内容 |
| --- | --- |
| itemId | `<paperId>:<groupId>:<空号>`，不钉版本 |
| fingerprint | 基础片段的内容指纹（16 位十六进制），同一篇文章被多套卷收录时相同，只出一道 |
| stem | `{before, hint, after}`：显示为 `before + 空 + (hint) + after`；before 末尾和 after 开头的空格已规整，after 以标点开头时不留空格；跨段处是 `\n`；片段里别的空已填答案 |
| facetKey / route | 22 类考点 / 判断路线 |
| contextKind | `single`（单句）/ `context`（带上文）；`passage`（需整篇）不进题库 |
| sentenceCount | 片段几句 |
| qcStatus | `ready` 才对学生可见；Owner 带 `qc=all` 可看待质检的 |
| sources | 出处，`[{paperId, title, year, real, sourceType, itemId, blankNo}]`，真题在前、年份新的在前 |

题面接口不带本空答案、解析和依据；这些只在 `check` 之后给。

## 接口

都要登录（owner / member 的人类账号）；每道题按所属卷的发布可见性过滤（软发布卷只 Owner 看得到），切题用的版本不是当前发布版的不给。

| 方法 路径 | 用途 | 返回 |
| --- | --- | --- |
| `GET /api/grammar-single-blank/facets` | 入口一：考点和路线的题数 | `{facets: [{facetKey, count, routes: [{route, count}]}]}`，只数能做的题、按片段去重 |
| `GET /api/grammar-single-blank/items?facet=&route=&context=single\|context&limit=&cursor=` | 入口一：列题 | `{total, items: [题面], nextCursor}`，limit 1–50，默认 20 |
| `GET /api/grammar-single-blank/by-question?paperId=&questionId=` | 入口二：整卷页的某个空 → 单空题 | `{item: 题面, practicable}`；practicable=false 表示需整篇或没过质检，只给思考点 |
| `POST /api/grammar-single-blank/check` `{itemId, response}` | 对答案 | `{correct, answers, reason, teachingNote, evidence: [{type, text, relation, at: {part: before\|after, start, end} \| null}], facetKey, route}` |
| `GET /api/grammar-single-blank/similar?itemId=&limit=` | 入口二：相似题 | `{seed, items: [题面 + sameRoute + score]}`，默认 5 道 |
| `GET /api/grammar-single-blank/qc-queue?limit=&all=1` | 质检工具取清单（导题账号 / Owner） | `{cutRule, total, stats, excluded, items: [{fingerprint, itemId, facetKey, route, answers, stages: [{expand, stem, sentenceCount, contextKind}]}]}` |
| `PUT /api/grammar-single-blank/qc` | 质检结果写回（导题账号 / Owner） | `{written, stored}` |

`check` 用冻结的四步归一化（trim、合并空白、小写、按 / 拆）判对错，不做词形还原。`evidence[].at` 是依据词在 before 或 after 里的
UTF-16 区间，给讲评高亮；teachingNote 新格式讲评里没有，是 null。

相似题：同考点是门槛；同判断路线 +4，谓语时态 / 语态、非谓语形式、句子成分各 +2，辅助特征每个重合 +1；同一篇文章（同组、同指纹）不算。

## 质检流程（预制，导题账号）

1. `node scripts/import-pipeline/review.mjs grammar-blank-qc-queue --out queue.json`
2. `node scripts/grammar-single-blank/qc.mjs blind --queue queue.json --state state.json --out blind.jsonl`
3. 模型按 `prompts/grammar-single-blank-blind-v1.md` 作答，写 `answers.jsonl`
4. `node scripts/grammar-single-blank/qc.mjs grade --queue queue.json --state state.json --answers answers.jsonl --model <模型名>`；重复 2–4 直到没题
5. `node scripts/grammar-single-blank/qc.mjs result --queue queue.json --state state.json --out qc-upload.json`
6. `node scripts/import-pipeline/review.mjs push-grammar-blank-qc --file qc-upload.json`

宽度顺序：基础片段 → 向前多带 1、2、3 句；基础片段超长（> 3 句或 > 80 词）时先试「只要本句」「本句加最近一句依据」。
都做不对标 `review` + `passage`，不进题库，等人看。
