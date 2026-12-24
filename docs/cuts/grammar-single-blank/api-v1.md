# 语法单空题库：数据与接口约定 v1（grammar-single-blank-api-v1）

规格：[语法单空题库与两个入口](https://claude.ai/artifact/J8cQZABDZ6J61WU56pNDDU)（线程 A 管切题、质检、存储和接口；入口一、入口二是线程 B 的事）。
代码：`server/grammar-single-blank/`（cut.mjs 切题、store.mjs 侧库、routes.mjs 接口），质检工具 `scripts/grammar-single-blank/qc.mjs`，
提示词 `prompts/grammar-single-blank-{blind,unique,label}-v1.md`，细类 `shared/grammar-single-blank/fine.mjs`，测试 `scripts/verify-grammar-single-blank.mjs`。

## 存储

- 题目不落盘，进程里有一份内存索引，请求只读内存。索引从当前发布版本的 `paper-asset.json`、答案表、
  检索元数据 `public-search-metadata-v1.json` 和 `analyses/grammar-fill-analysis-v1.json`（没有也能切）切出（cut-2），按卷的文件签名缓存：发布、返修、回滚后 `afterPublish` 让它失效，
  另外每 10 分钟按签名对账一次（没变的卷不重切）。新卷、返修卷自动带上，不需要回补切题。
  实测（本地 70 卷 700 个空、350 道去重后的题）：冷建 232 ms，对账 2 ms，索引常驻约 2 MB。冷建发生在失效后的第一个请求里。
- 撤卷 / 降回软发布：不用动索引，每个请求按卷的当前发布可见性过滤；卷子文件没了的，下次对账从索引里去掉。
- 落盘的只有预制质检结果 `QUESTION_BANK_GRAMMAR_SINGLE_BLANK_ROOT`（默认 `data/listening-rec/grammar-single-blank`，
  在 R2 备份已覆盖的听力标签目录里，和连读标注同一种放法）下的 `qc-v1.json`，原子写入（临时文件 + rename），写接口只给导题账号和 Owner：
  按**空所在那一句的指纹**记 `{status: ready|review|rejected, expand: 0..2 | passage, checkedBy, tier, rounds, alternatives, partner, joins, position, extraAnswers, note, at}`
  （tier 是单空 / 多空 / 只留原篇，rounds 是每轮每个模型的作答和对错，alternatives 是核过的别的答案，partner / joins / position 是细类里程序算不出、由模型标的，见下文）。
  卷子返修后片段和答案没变的，指纹不变，质检照用；变了的回到待质检。撤卷的题质检结论保留，题回来还能用。
  cut-1 留下的质检记录没查过答案是否唯一，不算数，当待质检。第一次写入新质检时，这些旧记录会从 qc-v1.json 里去掉；生产上如果已有，写入前先备份该文件。删掉目录 = 全部重新质检，题目不丢。
- 启用开关 `QUESTION_BANK_GRAMMAR_SINGLE_BLANK=1`，默认关。关着时学生接口 404；质检接口一直可用（先预制、后开放）。
  打开前的三个前置条件（工作台能操作块、600 空质检完、真机看过）见 `entry1-draft-block.md`。

## 切题（cut-2，代码 cut.mjs，BUB-663）

- 先只给空所在的那一句，不看依据在哪、是什么路线；够不够由质检定，不够向前多带 1–2 句，始终是连续原文，超过 80 词就只留在原篇。
  片段里别的空填好答案。句子编号和指纹只看这一句，带不带上文不换 id。
- 没有逐空解析的卷也切：考点和路线取检索元数据。两份都有时以讲评为准。时态、语态、非谓语形式一律由答案现推。没有元数据也没有讲评的卷不切。
- 有的卷把印刷断行存成了几个自然段（待返修）：上一段没有句末标点、下一段接着说的，切题时接回去，不改卷子。
- 答案「have/has demonstrated」拆成 have demonstrated 和 has demonstrated；`##` 当斜杠。
- 断句用共享的 `analysisSentences`，但引号里连着的几句按句断开（下一句的开引号归下一句）；片段首尾落单的引号删掉，中间的不动。

## 细类（shared/grammar-single-blank/fine.mjs）

24 考点、115 路线下面再分一层，键只增不改名。由考点、路线、提示词、答案算出；算不出的是 null，不猜。
三样由质检模型标：介词跟谁搭配（partner）、表顺承的 and 连什么（joins）、程序定不了的分词前后置（position）。
`scripts/grammar-single-blank/label-check.mjs` 列出自相矛盾的考点标签，只列不改。其中单凭答案和空前文字就能断定的
（时态、冠词或连接词对不上，且同考点另有说得通的路线，`label-rules.mjs`）写稿检查时就拦下，要求重写检索元数据；说不清的放过。
只在写稿检查里拦：封存、回放和 `search-metadata-redo.mjs` 都不重验，免得旧标签让已发布的卷失效。

## 一道单空题（接口里的形状）

| 字段 | 内容 |
| --- | --- |
| itemId | `gsb-<基础片段内容指纹 16 位>`：题本、错题长期引用它。返修不改这段话和答案，id 就不变；同一篇文章被多套卷收录时是同一道题。卷 + 空号只作出处和 by-question 的查找入口 |
| stem | `{before, hint, after}`：显示为 `before + 空 + (hint) + after`；before 末尾和 after 开头的空格已规整，after 以标点开头时不留空格；跨段处是 `\n`；片段里别的空已填答案 |
| facetKey / route | 22 类考点 / 判断路线 |
| contextKind | `single`（单空题，只给一句）/ `context`（多空题，带上文）；`passage`（只留在原篇）不进题库 |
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
| `GET /api/grammar-single-blank/qc-queue?limit=&all=1` | 质检工具取清单（导题账号 / Owner） | `{cutRule, total, stats, excluded, items: [{fingerprint, itemId, facetKey, route, fine, needs, answers, stages: [{expand, stem, sentenceCount, contextKind}]}]}` |
| `PUT /api/grammar-single-blank/qc` | 质检结果写回（导题账号 / Owner） | `{written, stored}` |

`check` 用冻结的四步归一化（trim、合并空白、小写、按 / 拆）判对错，另外弯直撇号算同一个（people’s = people's），英美拼写变体算同一个（favourite = favorite，表在 `spelling.mjs`），
质检加的可接受答案（extraAnswers）和答案表并列，不做词形还原。
答案表里用逗号分隔的并列答案（「When, As」）也拆开；括号标出的可省字母和可省词（fuel(l)ed、description(s)、are (being) told）
两种写法都算对，题目指纹仍用答案表原值。`evidence[].at` 是依据词在 before 或 after 里的
UTF-16 区间，给讲评高亮。没有逐空解析的卷 reason 是 null、evidence 是空数组。思考点只用 reason 和依据，不出教学提示（旧格式卷里有 teachingNote 也不输出，Owner 12-10 13:09 PT）。

相似题：同考点是门槛；同判断路线 +4，谓语时态 / 语态、非谓语形式、句子成分各 +2，辅助特征每个重合 +1；同一篇文章（同组、同指纹）不算。

## 质检流程（预制，导题账号；第二版，2026-12-23 Owner 选定，BUB-663）

从只给一句开始：
1. 盲做：两个模型只看片段各做一遍。都做错的先核错答案，有一个也该给分就按这个宽度出题；都不是才向前多带一句重做，到头还都错的只留在原篇（`note` = both-wrong）。
2. 找别的答案：一个模型给出标准答案以外也可能成立的答案；盲做做错的那个答案也算候选。
   程序先筛一遍：有提示词的不能自己加 can / may / must 一类情态动词，没有提示词的只能填虚词。
3. 核别的答案：另一个模型分三档。`equal` 同样该给分；`edge` 语法勉强通但不该给分，只记下；`no` 不对。
   有 `equal` 才向前带 1 句、2 句再核，取 `equal` 剩得最少的最窄宽度；带了上文也不减少的退回本句。
   带上文后要排除一个 `equal`，模型必须抄出新加的上文里和它冲突的原词（`conflict`），程序核对；抄不出仍算 `equal`。

定在本句的是单空题（tier `single`），带上文的是多空题（`multi`），留在原篇的是 `passage`，答案本身有错的人工记 `rejected`。
定下的宽度上还剩的 `equal` 写进 `extraAnswers`，判分时算对。剩 3 个以上的记 `review`（`note` = many-equals），人看过才出给会员。

1. `node scripts/import-pipeline/review.mjs grammar-blank-qc-queue --out queue.json`
2. `qc.mjs blind` → 两个模型各做一份 → `qc.mjs grade`
3. `qc.mjs challenge` → 一个模型列别的答案 → `qc.mjs challenged`
4. `qc.mjs verify` → 另一个模型核 → `qc.mjs verified`；重复 2–4 直到 `qc.mjs status` 全是 done。答案有错的用 `qc.mjs reject`；人看过后改一个答案的档次用 `qc.mjs revise`，直接定去向用 `qc.mjs decide`
5. `qc.mjs label` → 模型标细类 → `qc.mjs labelled`；`qc.mjs facets` 列出盲做时写的考点和现有标签不同的，重判后人看
6. `qc.mjs summary --out summary.md`（通过率、单空多空比例、每类随机 30 道），人看过再写回
7. `qc.mjs result --out qc-upload.json` → `node scripts/import-pipeline/review.mjs push-grammar-blank-qc --file qc-upload.json`（自动分批）

参数见 `qc.mjs` 文件头。盲做的模型只能看到 blind 文件，不能看清单和状态文件（里面有答案）。
