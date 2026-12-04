# 留出查询集 v1

**这是留出集，只给评审用。** 做找题实现的人不要读它，也不要按它调规则。评审拿冻结的实现跑这 40 行，看 v2 的 80 行之外规则能不能泛化，结果只作参考，没有「必须全过」的门槛。

数据快照和 v2 完全相同：9 卷 98 组 585 题（`../golden/inventory-full.json`，考点 `../golden/tools/facets.json`）。规则全部沿用 `../golden/golden-queries-v2.md` 里 Owner 2026-12-03 的决定和别名表，本集不新增 Owner 决定；v2 规则定不下来的地方，行上标了 ◆，并列在文末「最没把握的几条」。

- 机器可读版：`heldout-queries-v1.json`（同目录）。字段和 v2 的 JSON 一样，另加 `judgement`（是否需要判断）和 `judgementReason`（一句话理由）。
- 重跑校验：在本目录运行 `node tools/verify.js && node tools/render-md.js`，会重新生成这两份文件，结果应与仓库里的逐字节相同，并打印 `ERRORS 0` 和 `rows 40`（每类 5 行）。脚本只读 `../golden` 里的清单、考点和参考引擎，不改那里的任何文件。
- 本文题组 id 省略前缀 `group:paper-gaokao-`，如 `2025-i:reading-c` = `group:paper-gaokao-2025-i:reading-c`。行 id 用 `h` 开头（ha01 到 hh05），不会和 v2 的 a01 到 h10 混淆。
- 顺序和 v2 相同：多组结果年份新的在前，同一年按 paperId 升序，同一套卷内按试卷顺序；明确的排序（词数、与 N 的距离、考点空数）优先，并列时再按默认顺序。关键词行先按相关程度分档（「；其次」隔开），档内按默认顺序。「期望前列」= 前 5 组（不足 5 组全列）；JSON 的 relevantIds 是完整的有序列表。
- 「提示」列 = 结果旁边必须让老师看到的话，措辞可以不同，意思要到。
- ⚑ = 老师意图是推测的（用的是别名表里标「推断」的说法，或照 v2 同类行类推）。◆ = v2 规则没定死，本集做了判断。信心：高 / 中 / 低。
- 依赖字段：有些行只靠中文简介、听力片段摘要或片段主题命中；这些字段不进索引，该行必挂。表中「依赖」列标出。

## 这 40 行在探什么

每一行都换了 v2 没用过的说法、年份、卷别、题型组合、数值或话题，专门看规则是不是只对 v2 那 80 句有效：
- 组合：题型 + 年份 + 体裁（hb01、hb04）、年 + 月 + 卷别 + 题型（ha01、ha02、ha04）、月份 + 卷别不带年份（hh03）、两条 Owner 规则叠加（hg02）。
- 明说月份：「6月」「1月份」要拆成 month 条件（ha01、ha02、ha04、hh03）；库里没有的「7月」不能当 month 条件（hd05）；「2026年6月」是组合缺失（hf04）。
- 含「找」的词：「寻找」「查找」是词的一部分，单独删掉「找」会把查询词弄坏（hd01、hh04）。
- 数字：别的 ±10% 中心值（250，hc01），近五年要报两个缺失年份（hc02），「以上」（hc03），升序排序（hc04），词数区间（hc05）。
- 话题和考点：换了 v2 没用过的子主题（社会热点问题、跨文化沟通、良好的人际关系、健康的生活方式、传统节日）和语法考点（谓语动词，最老的一篇反而排第一）。
- 口语和错字：阅读还原、书面表达、二〇二〇、第三篇、20年、新一卷、完行。
- 库里没有：前年、2022 年、上海卷、2026 年 6 月、传统节日。

## 校验方式

和 v2 用同一套检查（`tools/verify.js` 照搬 v2 的检查函数，引擎直接引用 `../golden/tools/engine.js`），0 错误：
- 结构化行：按条件在清单上重算候选集，期望前列必须与脚本算出的前 N 名完全一致；另用单独写的比较规则逐对检查期望前列和完整候选列表的顺序。
- 按考点空数排序的行（hb05）：说明里必须写出每个期望 id 的空数，脚本核对这些数字。
- 关键词行：期望题组必须在条件候选集内，且文本里确实含校验词；分档拼起来必须等于期望前列，每档内必须是默认顺序；含校验词但没列入期望的组会被列出（本集为 0 组）。
- 「库里没有」行：全部条件结果必须为 0，并证明是哪个条件或哪种组合造成 0；放宽后的相近结果存入 JSON。
- 提示按规则查，不按行 id 查：「近N年」要点名区间里每个缺失年份；2020 年写成「全国一卷 / 全国Ⅰ卷」要带旧全国Ⅰ卷提示；2025 浙江不带月份时要提 1 月卷和新课标Ⅰ。
- 防重复：查询去掉空格后不得与 v2 任何一句相同；条件 + 剩余词的组合不得与 v2 任何一行或读法相同，40 行之间也不得相同。
- 每类恰好 5 行，共 40 行，id 不重复；标 ◆ 的行必须写理由。
- 自检：把一行有序期望里的两个 id 对调，verify 会报错（已试过）。

## a. 纯结构化（年份 + 月份 + 卷别 + 题型 + 篇位）

| id | 查询 | 期望条件 | 剩余词 | 期望前列 | 提示 | 信心 | 依赖 | 说明 |
|---|---|---|---|---|---|---|---|---|
| ha01 | 2023年6月新课标Ⅱ卷 阅读第二篇 | `year=2023; month=6; paper=新课标Ⅱ; type=reading; slot=B` | — | 2023-ii:reading-b | — | 高 |  | 「6月」拆成 month 条件；「第二篇」按别名表（第一篇 = A，B–D 同理）落到 B 篇。 |
| ha02 | 2025年6月新课标Ⅰ卷 语法填空 | `year=2025; month=6; paper=新课标Ⅰ; type=grammar-fill` | — | 2025-i:grammar-fill | — | 高 |  | 年、月、卷别、题型四个条件唯一确定一组；「6月」不进剩余词。 |
| ha03 | 2020 新课标Ⅰ 阅读 B D | `year=2020; paper=新课标Ⅰ; type=reading; slot=[B,D]` | — | 2020-i:reading-b, 2020-i:reading-d | — | 高 |  | 不连续的两个篇位；同一套卷内按试卷顺序 B 在前。2020 年这里写的是「新课标Ⅰ」，不是「全国一卷」，不带旧全国Ⅰ卷提示（同 v2 a04 的写法规则）。 |
| ha04 | 2025年6月新课标Ⅱ卷 读后续写 | `year=2025; month=6; paper=新课标Ⅱ; type=writing.continuation` | — | 2025-ii:writing-continuation | — | 高 |  | 写作组没有题号，靠 title 定题型；月份 6 与卷别一致。 |
| ha05 | 2020年1月浙江卷 阅读理解 | `year=2020; month=1; paper=浙江; type=reading` | — | 2020-zhejiang-jan:reading-a, 2020-zhejiang-jan:reading-b, 2020-zhejiang-jan:reading-c | — | 高 |  | 该卷只有 A–C 三篇阅读，不给篇位时直接给这三篇，按试卷顺序；不能因为缺 D 篇报「库里没有」。 |

## b. 题型 + 主题 / 体裁 / 考点（含年份组合）

| id | 查询 | 期望条件 | 剩余词 | 期望前列 | 提示 | 信心 | 依赖 | 说明 |
|---|---|---|---|---|---|---|---|---|
| hb01 | 2025年 说明文阅读 | `year=2025; type=reading; genre=说明` | — | 2025-i:reading-a, 2025-ii:reading-b, 2025-ii:reading-c, 2025-ii:reading-d, 2025-zhejiang-jan:reading-c（前 5，共 6） | — | 高 |  | 年份 + 体裁 + 题型三者组合；2025 年有三套卷，共 6 篇，同年按 paperId 升序、卷内按试卷顺序，2025-zhejiang-jan:reading-d 排第 6。 |
| hb02 | 社会热点问题相关的阅读 | `type=reading; topic=社会热点问题` | — | 2026-zhejiang-jan:reading-c, 2025-i:reading-c, 2025-zhejiang-jan:reading-d | — | 高 |  | 子主题原词；「相关」是噪声词。2025-ii 长对话的片段主题也有社会热点问题，但题型是听力，被「阅读」排除。 |
| hb03 | 跨文化沟通 读后续写 | `type=writing.continuation; topic=跨文化沟通` | — | 2025-ii:writing-continuation, 2021-eight-provinces-jan:writing-continuation | — | 高 |  | 子主题原词；2020 浙江应用文和 2023-ii 语法填空也有这个子主题，但题型不符。 |
| hb04 | 2023年的应用文阅读 | `year=2023; type=reading; genre=应用` | — | 2023-ii:reading-a, 2023-zhejiang-jan:reading-a | — | 高 |  | 按 Owner 定的「应用文阅读 = 体裁为应用的阅读」（v2 g01），再加年份条件；不能读成应用文写作。 |
| hb05 | 谓语动词 语法填空 | `type=grammar-fill; facet=grammar-fill.given.verb.finite; sort={by:facetCount,dir:desc}` | — | 2020-i:grammar-fill（3 空）, 2025-i:grammar-fill（2 空）, 2023-zhejiang-jan:grammar-fill（2 空）, 2020-zhejiang-jan:grammar-fill（2 空）, 2025-ii:grammar-fill（1 空）（前 5，共 7） | — | 高 |  | 「谓语」→ 谓语动词考点（finite），不能被「非谓语」吃掉或混淆。按 Owner 定的规则（v2 b10）按该考点空数从多到少排，同数按默认顺序，所以最老的 2020-i 排第一。共 7 篇。空数：2020-i:grammar-fill 3 空，2025-i:grammar-fill 2 空，2023-zhejiang-jan:grammar-fill 2 空，2020-zhejiang-jan:grammar-fill 2 空，2025-ii:grammar-fill 1 空；另有 2025-zhejiang-jan、2023-ii 各 1 空。 |

## c. 数字约束（词数、相对年份、排序）

| id | 查询 | 期望条件 | 剩余词 | 期望前列 | 提示 | 信心 | 依赖 | 说明 |
|---|---|---|---|---|---|---|---|---|
| hc01 | 250词左右的七选五 | `type=seven-choices; wordCount={min:225,max:275}; near=250` | — | 2023-ii:seven-choices, 2025-i:seven-choices, 2020-zhejiang-jan:seven-choices, 2025-zhejiang-jan:seven-choices, 2021-eight-provinces-jan:seven-choices（前 5，共 6） | — | 高 |  | 「左右」= ±10%，即 225–275 词，按与 250 的距离排（Owner 已定，v2 c01）。距离：246 词差 4；244、256 词都差 6，同距按默认顺序 2025 在前；235 差 15；234 差 16（2021、2020-i 两篇同距，2021 在前，2020-i 排第 6）。2023 浙江 276 词刚好在范围外。 |
| hc02 | 近五年的语法填空 | `type=grammar-fill; yearRange={min:2022,max:2026}` | — | 2026-zhejiang-jan:grammar-fill, 2025-i:grammar-fill, 2025-ii:grammar-fill, 2025-zhejiang-jan:grammar-fill, 2023-ii:grammar-fill（前 5，共 6） | 2022 年和 2024 年库里没有 | 高 |  | 按 Owner 定的相对年份规则，近五年 = 2022–2026；区间里缺 2022、2024 两年，都要提示。共 6 篇，2023-zhejiang-jan:grammar-fill 排第 6。 |
| hc03 | 210词以上的完形 | `type=cloze; wordCount={min:210}` | — | 2026-zhejiang-jan:cloze, 2025-i:cloze, 2020-zhejiang-jan:cloze | — | 高 |  | 213、220、246 词；没有哪篇完形恰好 210 词，「以上」含不含 210 不影响结果。按默认顺序。 |
| hc04 | 词数最少的阅读 | `type=reading; sort={by:wordCount,dir:asc}` | — | 2025-i:reading-a, 2020-i:reading-a, 2023-zhejiang-jan:reading-a, 2021-eight-provinces-jan:reading-a, 2023-ii:reading-a（前 5，共 35） | — | 中 |  | 和 v2 c09「词数最多」方向相反的排序意图（176、179、181、200、205 词）；不能当成按年份排。共 35 篇。 |
| hc05 | 330到350词的读后续写 | `type=writing.continuation; wordCount={min:330,max:350}` | — | 2025-zhejiang-jan:writing-continuation, 2023-zhejiang-jan:writing-continuation, 2020-zhejiang-jan:writing-continuation | — | 高 |  | 词数区间（334、339、340 词）；没有续写恰好落在 330 或 350，两端含不含都一样。按默认顺序。 |

## d. 内容关键词（命中中文简介或英文原文）

| id | 查询 | 期望条件 | 剩余词 | 期望前列 | 提示 | 信心 | 依赖 | 说明 |
|---|---|---|---|---|---|---|---|---|
| hd01 | 寻找有利基因 | `` | 寻找有利基因（校验词 寻找有利基因/基因/genes） | 2026-zhejiang-jan:reading-d | — | 高 | summary+material | 中文简介原句「寻找有利基因」，英文原文和题干有 genes。「寻找」里的「找」是词的一部分，不能当噪声删掉。2025 浙江续写的情境里也有「寻找」，但和基因无关，不算命中。 |
| hd02 | 围棋 | `` | 围棋（校验词 围棋/weiqi/Go game） | 2025-i:grammar-fill | — | 高 | summary+material | 中文只在简介；英文原文写 weiqi 和 Go game。单词 go 到处都有，不能用作校验词。 |
| hd03 | 人口老龄化 语法填空 | `type=grammar-fill` | 人口老龄化（校验词 老龄化/aging/ageing） | 2020-zhejiang-jan:grammar-fill | — | 高 | summary+material | 关键词 + 题型；中文在简介，英文原文写 aging。 |
| hd04 | black bear 阅读 | `type=reading` | black bear（校验词 black bear/black bears） | 2021-eight-provinces-jan:reading-d | — | 高 | material | 英文短语 + 题型；原文是复数 black bears，需要简单词形归并（同 v2 的 panda/pandas，但换了词）。中文简介写「美洲黑熊」。 |
| hd05 | 7月的夏令营 | `` | 7月 夏令营（校验词 夏令营/camp） | 2023-zhejiang-jan:reading-a；其次 2025-ii:listening.long-form | — | 中 ⚑ ◆ | summary+material+listeningSummary | 「7月」不是试卷月份（库里只有 1 月、6 月），应当作内容词，不能变成 month 条件后报「库里没有」。2023 浙江 A 篇是 7 月开营的夏令营广告（简介写「7月」，原文 camp），排前；2025-ii 长对话只有一段讲暑期夏令营，没有提 7 月，排后。 |

## e. 口语、简称、错字、同义说法

| id | 查询 | 期望条件 | 剩余词 | 期望前列 | 提示 | 信心 | 依赖 | 说明 |
|---|---|---|---|---|---|---|---|---|
| he01 | 阅读还原 23年浙江卷 | `year=2023; paper=浙江; type=seven-choices` | — | 2023-zhejiang-jan:seven-choices | — | 中 ⚑ |  | 「阅读还原」是七选五的别称（别名表里标为推断），整体是题型，不能拆出「阅读」。 |
| he02 | 二〇二〇 浙江 阅读第三篇 | `year=2020; paper=浙江; type=reading; slot=C` | — | 2020-zhejiang-jan:reading-c | — | 高 |  | 中文数字年份「二〇二〇」；「第三篇」= C 篇。 |
| he03 | 书面表达 八省 | `paper=八省联考; type=writing.application` | — | 2021-eight-provinces-jan:writing-application | — | 中 ⚑ |  | 「书面表达」= 应用文（别名表里标为推断）；「八省」简称。 |
| he04 | 20年新一卷 续写 | `year=2020; paper=新课标Ⅰ; type=writing.continuation` | — | 2020-i:writing-continuation | — | 高 |  | 两位年份「20年」→2020；「新一卷」= 新课标Ⅰ；「续写」→读后续写。写的是「新一卷」不是「全国一卷」，不带旧全国Ⅰ卷提示。 |
| he05 | 2023新课标二卷 完行填空 | `year=2023; paper=新课标Ⅱ; type=cloze` | — | 2023-ii:cloze | — | 中 ⚑ |  | 错字「完行」→完形（和 v2 的「完型」不是同一个错字，别名表里没有）。 |

## f. 库里没有（含组合缺失）

| id | 查询 | 期望条件 | 剩余词 | 期望前列 | 提示 | 信心 | 依赖 | 说明 |
|---|---|---|---|---|---|---|---|---|
| hf01 | 前年的听力 | `type=listening; year=2024` | — | 空：库里没有（year）；相近栏：去掉year→18 组 | — | 中 ⚑ |  | 相对年份以库内最新年份 2026 为准（Owner 已定），前年 = 2024，库里没有；不能退成「全部听力」不加说明。 |
| hf02 | 2022年6月新课标Ⅱ 读后续写 | `year=2022; month=6; paper=新课标Ⅱ; type=writing.continuation` | — | 空：库里没有（year）；相近栏：去掉year→2 组 | — | 高 |  | 卷别、月份、题型都有，只缺 2022 年。相近栏：放宽年份得 2025、2023 两套新课标Ⅱ续写。 |
| hf03 | 上海卷 阅读B | `paper=上海卷; type=reading; slot=B` | — | 空：库里没有（paper）；相近栏：去掉paper→9 组 | — | 高 |  | 库外卷名（上海），要认识才能明说「没有」；不能把「上海」当全文关键词去命中 2025-i 语法填空简介里的「上海久事美术馆」。 |
| hf04 | 2026年6月 读后续写 | `year=2026; month=6; type=writing.continuation` | — | 空：库里没有（year+month）；相近栏：去掉year→4 组，去掉month→1 组 | — | 高 |  | 2026 年有（1 月浙江卷），6 月卷也有（2020–2025），组合 2026 年 6 月没有。相近栏：放宽月份得 2026 年 1 月浙江续写。 |
| hf05 | 传统节日的阅读 | `type=reading; topic=传统节日` | — | 空：库里没有（topic）；相近栏：去掉topic→35 组 | — | 高 |  | 「传统节日」是主题词表里有、库内 0 组的主题（v2「数据现在答不了的」第 9 条），应报「库里没有」，不能退到全文。 |

## g. 有歧义（两种读法，标出优先；hg01、hg02 直接套用 Owner 规则，只有一种读法）

| id | 查询 | 读法（★=优先）：条件 → 期望 | 提示 | 信心 | 说明 |
|---|---|---|---|---|---|
| hg01 | 2020全国Ⅰ卷 语法填空 | ★归一为新课标Ⅰ，另加提示（按 Owner 规则）：`year=2020; paper=新课标Ⅰ; type=grammar-fill` → 2020-i:grammar-fill | 旧全国Ⅰ卷库里没有 | 高 | 直接套用 Owner 定的规则（v2 g03）：给 2020 新高考Ⅰ卷的语法填空，同时提示旧全国Ⅰ卷库里没有。v2 g03 是完形，这里换成语法填空，写法也换成「全国Ⅰ卷」。 |
| hg02 | 2025 浙江 写作 | ★2025 年 1 月浙江卷两篇写作，另加提示（按 Owner 规则）：`year=2025; paper=浙江; type=writing` → 2025-zhejiang-jan:writing-application, 2025-zhejiang-jan:writing-continuation | 库里的 2025 浙江卷是 1 月卷；6 月浙江考生用的是新课标Ⅰ卷 | 中 ◆ | 两条 Owner 规则叠加：「2025 浙江」只给 1 月卷并提示 6 月浙江考生用新课标Ⅰ（v2 g10），「写作」两篇都给、应用文在前（v2 g04）。 |
| hg03 | 短一点的完形 | ★按词数升序（优先）：`type=cloze; sort={by:wordCount,dir:asc}` → 2025-zhejiang-jan:cloze, 2021-eight-provinces-jan:cloze, 2020-i:cloze, 2025-ii:cloze, 2023-ii:cloze（前 5，共 9）<br>空数少的（15 空，去掉 20 空那篇）：`type=cloze; questionCount=15` → 2026-zhejiang-jan:cloze, 2025-i:cloze, 2025-ii:cloze, 2025-zhejiang-jan:cloze, 2023-ii:cloze（前 5，共 8） | — | 低 ⚑ | 「短」可指词数少，也可指空数少（完形 8 篇 15 空，2020 浙江 20 空）。照 v2 g06「长一点」的读法取词数升序。共 9 篇。另一读法只能用 questionCount 条件去掉 20 空那篇（v2 的 sort 只有词数和考点空数），剩 8 篇按默认顺序。 |
| hg04 | 1月卷 阅读D | ★卷别=浙江（优先，按别名表）：`paper=浙江; type=reading; slot=D` → 2026-zhejiang-jan:reading-d, 2025-zhejiang-jan:reading-d, 2023-zhejiang-jan:reading-d<br>月份=1（含八省联考）：`month=1; type=reading; slot=D` → 2026-zhejiang-jan:reading-d, 2025-zhejiang-jan:reading-d, 2023-zhejiang-jan:reading-d, 2021-eight-provinces-jan:reading-d | — | 中 ⚑ | 别名表把「1月卷」归到浙江；但 2021 八省联考也是 1 月考的。取别名表读法：浙江 1 月卷的 D 篇（2020 浙江没有 D 篇）。 |
| hg05 | 人际关系 | ★子主题 良好的人际关系（优先）：`topic=良好的人际关系` → 2026-zhejiang-jan:reading-b, 2025-i:reading-b, 2025-i:writing-continuation, 2023-ii:listening.short-dialogue, 2023-ii:listening.long-form（前 5，共 9）<br>主题群 社会服务与人际沟通：`topic=社会服务与人际沟通` → 2026-zhejiang-jan:listening.short-dialogue, 2026-zhejiang-jan:listening.long-form, 2026-zhejiang-jan:reading-b, 2025-i:listening.long-form, 2025-i:reading-b（前 5，共 29） | — | 低 ⚑ | 可落到子主题「良好的人际关系」（别名表推断），也可落到含「人际」二字的主题群「社会服务与人际沟通」。取子主题读法：卡片主题 4 组，加上听力片段主题 5 组，共 9 组，前 5 按默认顺序。2023-ii 两组听力排第 4、5 的前提是片段主题进索引；不进索引时后面的卡片组前移。 |

## h. 听力

| id | 查询 | 期望条件 | 剩余词 | 期望前列 | 提示 | 信心 | 依赖 | 说明 |
|---|---|---|---|---|---|---|---|---|
| hh01 | 2021八省联考 听力第一节 | `year=2021; paper=八省联考; type=listening.short-dialogue` | — | 2021-eight-provinces-jan:listening.short-dialogue | — | 高 |  | 「听力第一节」= 短对话（别名表）；「第一节」不能被当成篇位 A。 |
| hh02 | 2020年的听力 | `year=2020; type=listening` | — | 2020-i:listening.short-dialogue, 2020-i:listening.long-form, 2020-zhejiang-jan:listening.short-dialogue, 2020-zhejiang-jan:listening.long-form | — | 高 |  | 同一年两套卷，按 paperId 升序（2020-i 在 2020-zhejiang-jan 前），卷内短对话在前。 |
| hh03 | 1月份浙江卷的听力长对话 | `month=1; paper=浙江; type=listening.long-form` | — | 2026-zhejiang-jan:listening.long-form, 2025-zhejiang-jan:listening.long-form, 2023-zhejiang-jan:listening.long-form, 2020-zhejiang-jan:listening.long-form | — | 高 |  | 「1月份」拆成 month 条件；不给年份时四套浙江卷都要，新的在前。 |
| hh04 | 听力 查找行李 | `type=listening` | 查找行李（校验词 查找行李/行李/suitcase） | 2025-i:listening.short-dialogue | — | 高 | listeningSummary+stems | 片段摘要写「以便查找行李」，题干选项有 suitcase。「查找」里的「找」是词的一部分，不能删。2020 浙江长对话摘要里也有「查找」（找护照），和行李无关，不算命中。 |
| hh05 | 健康生活的听力 | `type=listening; topic=健康的生活方式` | — | 2026-zhejiang-jan:listening.long-form, 2023-zhejiang-jan:listening.long-form, 2021-eight-provinces-jan:listening.short-dialogue, 2020-zhejiang-jan:listening.long-form | — | 中 ⚑ | listeningSegmentTopic | 「健康」→子主题「健康的生活方式」（别名表推断），只在听力片段主题里。2021 八省这组是短对话，同年只有它命中。 |

## 最没把握的几条

标 ◆ 的行：v2 的规则没定死，本集做了判断。评审时这几行出现分歧，先看是不是判断本身有问题，不要直接算实现的错：

- hd05（7月的夏令营）：v2 只定了「北京」不能当地区条件（d05），没有定库外月份怎么处理；分档（提到 7 月的排前）也是本集自己的判断。
- hg02（2025 浙江 写作）：v2 e05（完型 25年浙江）同是 2025 浙江却没带提示，和 g10 及别名表不一致；本行按别名表带提示。

另外这些行的老师意图是推测的（⚑），用的是别名表里标「推断」的说法，或照 v2 同类行类推：
he01（阅读还原 23年浙江卷）、he03（书面表达 八省）、he05（2023新课标二卷 完行填空）、hf01（前年的听力）、hg03（短一点的完形）、hg04（1月卷 阅读D）、hg05（人际关系）、hh05（健康生活的听力）。

v2 自身有两处不一致，本集在用到时按别名表和 Owner 原话处理，评审请留意：
- v2 e05（完型 25年浙江）没有带「6 月浙江考生用新课标Ⅰ」的提示，而 g10 和别名表说 2025 浙江要带。本集 hg02 带了提示并标 ◆；不带月份的「2025 浙江」只用在这一行。
- v2 c05（2020到2023年的七选五）区间里缺 2022 年却没有提示，而别名表说「区间里缺的年份要提示」。本集只把这条规则用在「近N年」（hc02，与 c02、h09 同类），明写的年份区间没有出题。

## 附：逐组清单


id 省略前缀 `group:paper-gaokao-`。卷别为建索引时从 paperId 归一的值。词数 0/空 = 无数据。主题只列子主题（主题群/子主题）。听力的主题来自片段级 listening-materials，用 `听:` 标出。和 v2 附录相同。

| id | 年-月 | 卷别 | 类型 | 篇 | 体裁 | 词数 | 题数 | 主题 | 其它 |
|---|---|---|---|---|---|---|---|---|---|
| 2026-zhejiang-jan:cloze | 2026-1 | 浙江 | cloze |  | 记叙 | 213 | 15 | 历史、社会与文化/农业发展；做人与做事/创业意识 |  |
| 2026-zhejiang-jan:grammar-fill | 2026-1 | 浙江 | grammar-fill |  | 记叙 | 200 | 10 | 生活与学习/家庭生活；生活与学习/积极的生活态度 |  |
| 2026-zhejiang-jan:listening.long-form | 2026-1 | 浙江 | listening.long-form |  |  |  | 15 | 听:音乐领域的概况及其发展、健康的生活方式、社会交往、信息安全、学校生活 |  |
| 2026-zhejiang-jan:listening.short-dialogue | 2026-1 | 浙江 | listening.short-dialogue |  |  |  | 5 | 听:社区生活、家庭生活、合作、社会交往 |  |
| 2026-zhejiang-jan:reading-a | 2026-1 | 浙江 | reading | A | 应用 | 220 | 3 | 生活与学习/社区生活 | writing-purpose,calculation,situation-match |
| 2026-zhejiang-jan:reading-b | 2026-1 | 浙江 | reading | B | 记叙 | 306 | 4 | 社会服务与人际沟通/良好的人际关系；生活与学习/学校生活 | general-detail,behavior-reason,character-trait |
| 2026-zhejiang-jan:reading-c | 2026-1 | 浙江 | reading | C | 说明 | 347 | 4 | 历史、社会与文化/社会热点问题 | paragraph-main-idea,word,general-detail,detail-inference |
| 2026-zhejiang-jan:reading-d | 2026-1 | 浙江 | reading | D | 说明 | 311 | 4 | 科学与技术/信息技术创新；环境保护/人与环境；自然生态/自然科学研究成果 | general-detail,behavior-reason,detail-inference |
| 2026-zhejiang-jan:seven-choices | 2026-1 | 浙江 | seven-choices |  | 说明 | 222 | 5 | 生活与学习/善于学习 |  |
| 2026-zhejiang-jan:writing-application | 2026-1 | 浙江 | writing.application |  | 应用 |  | 0 | 做人与做事/社会责任；生活与学习/学校生活 | 校英文报投稿：说明图书馆书籍被勾画涂写的情况，呼吁共同爱护书籍 |
| 2026-zhejiang-jan:writing-continuation | 2026-1 | 浙江 | writing.continuation |  | 记叙 | 320 | 0 | 生活与学习/认识自我；自然生态/人与动植物 | 续写情境有 |
| 2025-i:cloze | 2025-6 | 新课标Ⅰ | cloze |  | 记叙 | 220 | 15 | 社会服务与人际沟通/社会交往；生活与学习/个人生活；环境保护/人与环境 |  |
| 2025-i:grammar-fill | 2025-6 | 新课标Ⅰ | grammar-fill |  | 新闻 | 222 | 10 | 历史、社会与文化/文化习俗；科学与技术/科技发展 |  |
| 2025-i:listening.long-form | 2025-6 | 新课标Ⅰ | listening.long-form |  |  |  | 15 | 听:人与环境、法治意识、社会交往、影视领域的概况及其发展、学校生活 |  |
| 2025-i:listening.short-dialogue | 2025-6 | 新课标Ⅰ | listening.short-dialogue |  |  |  | 5 | 听:个人生活、未来规划、家庭生活、日常体育活动、社区生活 |  |
| 2025-i:reading-a | 2025-6 | 新课标Ⅰ | reading | A | 说明 | 176 | 3 | 科学与技术/科技发展；环境保护/社会发展与环境的关系 | calculation,comparison-integration,general-detail |
| 2025-i:reading-b | 2025-6 | 新课标Ⅰ | reading | B | 记叙 | 293 | 4 | 社会服务与人际沟通/良好的人际关系；生活与学习/学校生活 | general-detail,behavior-reason,word,detail-inference |
| 2025-i:reading-c | 2025-6 | 新课标Ⅰ | reading | C | 议论 | 316 | 4 | 历史、社会与文化/社会热点问题；生活与学习/社区生活 | general-detail,behavior-reason,detail-inference,best-title |
| 2025-i:reading-d | 2025-6 | 新课标Ⅰ | reading | D | 新闻 | 309 | 4 | 环境保护/人类生存与环境的关系；自然生态/自然科学研究成果 | writing-method,general-detail,writing-purpose,detail-inference |
| 2025-i:seven-choices | 2025-6 | 新课标Ⅰ | seven-choices |  | 记叙 | 244 | 5 | 做人与做事/优秀品行；做人与做事/劳动价值；生活与学习/学校生活 |  |
| 2025-i:writing-application | 2025-6 | 新课标Ⅰ | writing.application |  | 应用 |  | 0 | 生活与学习/学校生活 | 电子邮件：向外教说明班级英文报新增栏目的选择及理由 |
| 2025-i:writing-continuation | 2025-6 | 新课标Ⅰ | writing.continuation |  | 记叙 | 311 | 0 | 社会服务与人际沟通/包容；社会服务与人际沟通/良好的人际关系；生活与学习/家庭生活 | 续写情境有 |
| 2025-ii:cloze | 2025-6 | 新课标Ⅱ | cloze |  | 记叙 | 202 | 15 | 文学、艺术与体育/体育与健康；生活与学习/健康的生活方式；生活与学习/积极的生活态度 |  |
| 2025-ii:grammar-fill | 2025-6 | 新课标Ⅱ | grammar-fill |  | 记叙 | 212 | 10 | 生活与学习/个人生活；自然生态/自然环境 |  |
| 2025-ii:listening.long-form | 2025-6 | 新课标Ⅱ | listening.long-form |  |  |  | 15 | 听:学校生活、戏剧、社会热点问题、个人生活、个人职业倾向 |  |
| 2025-ii:listening.short-dialogue | 2025-6 | 新课标Ⅱ | listening.short-dialogue |  |  |  | 5 | 听:社会交往、个人生活、家庭生活 |  |
| 2025-ii:reading-a | 2025-6 | 新课标Ⅱ | reading | A | 应用 | 256 | 3 | 历史、社会与文化/物质文化遗产；自然生态/不同国家地理概况 | general-detail |
| 2025-ii:reading-b | 2025-6 | 新课标Ⅱ | reading | B | 说明 | 299 | 4 | 社会服务与人际沟通/包容；生活与学习/学校生活 | general-detail,reference |
| 2025-ii:reading-c | 2025-6 | 新课标Ⅱ | reading | C | 说明 | 257 | 4 | 生活与学习/健康的生活方式；自然生态/人与动植物 | general-detail,writing-purpose,best-title |
| 2025-ii:reading-d | 2025-6 | 新课标Ⅱ | reading | D | 说明 | 324 | 4 | 做人与做事/社会责任；环境保护/社会发展与环境的关系 | detail-inference,behavior-reason,paragraph-main-idea,general-detail |
| 2025-ii:seven-choices | 2025-6 | 新课标Ⅱ | seven-choices |  | 说明 | 220 | 5 | 社会服务与人际沟通/志愿服务；生活与学习/家庭生活 |  |
| 2025-ii:writing-application | 2025-6 | 新课标Ⅱ | writing.application |  | 应用 |  | 0 | 文学、艺术与体育/日常体育活动；生活与学习/学校生活 | 电子邮件：询问约稿进展并提醒交稿时间 |
| 2025-ii:writing-continuation | 2025-6 | 新课标Ⅱ | writing.continuation |  | 记叙 | 272 | 0 | 社会服务与人际沟通/跨文化沟通；生活与学习/认识自我 | 续写情境有 |
| 2025-zhejiang-jan:cloze | 2025-1 | 浙江 | cloze |  | 记叙 | 186 | 15 | 社会服务与人际沟通/社会交往；生活与学习/丰富自我 |  |
| 2025-zhejiang-jan:grammar-fill | 2025-1 | 浙江 | grammar-fill |  | 说明 | 210 | 10 | 生活与学习/个人生活；环境保护/人与环境 |  |
| 2025-zhejiang-jan:listening.long-form | 2025-1 | 浙江 | listening.long-form |  |  |  | 15 | 听:人与动植物、日常体育活动、绘画领域的代表性作品和人物、个人职业倾向、个人生活 |  |
| 2025-zhejiang-jan:listening.short-dialogue | 2025-1 | 浙江 | listening.short-dialogue |  |  |  | 5 | 听:个人生活、传记、劳动实践、安全常识、家庭生活 |  |
| 2025-zhejiang-jan:reading-a | 2025-1 | 浙江 | reading | A | 应用 | 229 | 3 | 生活与学习/学校生活 | general-detail,calculation |
| 2025-zhejiang-jan:reading-b | 2025-1 | 浙江 | reading | B | 议论 | 330 | 4 | 生活与学习/健康的生活方式；生活与学习/家庭生活 | detail-inference,general-detail,attitude |
| 2025-zhejiang-jan:reading-c | 2025-1 | 浙江 | reading | C | 说明 | 294 | 4 | 环境保护/人与环境；自然生态/生态环境 | word,behavior-reason,detail-inference,best-title |
| 2025-zhejiang-jan:reading-d | 2025-1 | 浙江 | reading | D | 说明 | 300 | 4 | 历史、社会与文化/社会热点问题；科学与技术/科技发展 | behavior-reason,detail-inference,paragraph-main-idea |
| 2025-zhejiang-jan:seven-choices | 2025-1 | 浙江 | seven-choices |  | 说明 | 235 | 5 | 社会服务与人际沟通/社会交往 |  |
| 2025-zhejiang-jan:writing-application | 2025-1 | 浙江 | writing.application |  | 应用 |  | 0 | 生活与学习/学校生活 | 演讲稿：就校园内拍摄短视频的现象陈述看法并提出建议 |
| 2025-zhejiang-jan:writing-continuation | 2025-1 | 浙江 | writing.continuation |  | 记叙 | 334 | 0 | 做人与做事/优秀品行；生活与学习/社区生活 | 续写情境有 |
| 2023-ii:cloze | 2023-6 | 新课标Ⅱ | cloze |  | 记叙 | 205 | 15 | 社会服务与人际沟通/志愿服务；自然生态/人与动植物 |  |
| 2023-ii:grammar-fill | 2023-6 | 新课标Ⅱ | grammar-fill |  | 记叙 | 199 | 10 | 社会服务与人际沟通/跨文化沟通；生活与学习/语言学习的方法；自然生态/人与动植物 |  |
| 2023-ii:listening.long-form | 2023-6 | 新课标Ⅱ | listening.long-form |  |  |  | 15 | 听:积极的生活态度、良好的人际关系、个人生活、日常体育活动 |  |
| 2023-ii:listening.short-dialogue | 2023-6 | 新课标Ⅱ | listening.short-dialogue |  |  |  | 5 | 听:个人生活、社会交往、良好的人际关系 |  |
| 2023-ii:reading-a | 2023-6 | 新课标Ⅱ | reading | A | 应用 | 205 | 3 | 自然生态/人与动植物；自然生态/自然环境 | comparison-integration,general-detail |
| 2023-ii:reading-b | 2023-6 | 新课标Ⅱ | reading | B | 说明 | 273 | 4 | 做人与做事/劳动实践；生活与学习/健康的生活方式；生活与学习/学校生活 | general-detail,detail-inference,best-title |
| 2023-ii:reading-c | 2023-6 | 新课标Ⅱ | reading | C | 说明 | 320 | 4 | 文学、艺术与体育/绘画领域的代表性作品和人物 | source,general-detail,phrase,writing-purpose |
| 2023-ii:reading-d | 2023-6 | 新课标Ⅱ | reading | D | 说明 | 315 | 4 | 环境保护/人与环境；自然生态/自然科学研究成果 | general-detail,behavior-reason,detail-inference |
| 2023-ii:seven-choices | 2023-6 | 新课标Ⅱ | seven-choices |  | 说明 | 246 | 5 | 生活与学习/丰富自我；生活与学习/善于学习 |  |
| 2023-ii:writing-application | 2023-6 | 新课标Ⅱ | writing.application |  | 应用 |  | 0 | 生活与学习/学校生活；生活与学习/语言学习的方法 | 邮件：向外教说明随机两人分组练口语的问题，并提出分组建议 |
| 2023-ii:writing-continuation | 2023-6 | 新课标Ⅱ | writing.continuation |  | 记叙 | 317 | 0 | 社会服务与人际沟通/良好的人际关系；生活与学习/乐于学习；生活与学习/认识自我 | 续写情境有 |
| 2023-zhejiang-jan:cloze | 2023-1 | 浙江 | cloze |  | 记叙 | 208 | 15 | 自然生态/人与动植物 |  |
| 2023-zhejiang-jan:grammar-fill | 2023-1 | 浙江 | grammar-fill |  | 说明 | 191 | 10 | 历史、社会与文化/文化渊源 |  |
| 2023-zhejiang-jan:listening.long-form | 2023-1 | 浙江 | listening.long-form |  |  |  | 15 | 听:健康的生活方式、个人生活、个人职业倾向、家庭生活 |  |
| 2023-zhejiang-jan:listening.short-dialogue | 2023-1 | 浙江 | listening.short-dialogue |  |  |  | 5 | 听:家庭生活、影视领域的概况及其发展、良好的人际关系、个人生活 |  |
| 2023-zhejiang-jan:reading-a | 2023-1 | 浙江 | reading | A | 应用 | 181 | 3 | 生活与学习/丰富自我 | general-detail,calculation |
| 2023-zhejiang-jan:reading-b | 2023-1 | 浙江 | reading | B | 议论 | 344 | 4 | 环境保护/人与环境 | phrase,attitude,character-trait,passage-main-idea |
| 2023-zhejiang-jan:reading-c | 2023-1 | 浙江 | reading | C | 议论 | 314 | 4 | 科学与技术/科技发展 | writing-purpose,word,general-detail |
| 2023-zhejiang-jan:reading-d | 2023-1 | 浙江 | reading | D | 说明 | 313 | 4 | 环境保护/社会发展与环境的关系；自然生态/人与动植物 | general-detail,behavior-reason,best-title |
| 2023-zhejiang-jan:seven-choices | 2023-1 | 浙江 | seven-choices |  | 说明 | 276 | 5 | 生活与学习/个人生活 |  |
| 2023-zhejiang-jan:writing-application | 2023-1 | 浙江 | writing.application |  | 新闻 |  | 0 | 生活与学习/学校生活；自然生态/人与动植物 | 报道：向校英文报介绍认识身边植物活动的过程及收获 |
| 2023-zhejiang-jan:writing-continuation | 2023-1 | 浙江 | writing.continuation |  | 记叙 | 339 | 0 | 自然生态/人与动植物 | 续写情境有 |
| 2021-eight-provinces-jan:cloze | 2021-1 | 八省联考 | cloze |  | 记叙 | 193 | 15 | 社会服务与人际沟通/社会交往；做人与做事/劳动价值 |  |
| 2021-eight-provinces-jan:grammar-fill | 2021-1 | 八省联考 | grammar-fill |  | 说明 | 185 | 10 | 做人与做事/未来规划；生活与学习/认识自我 |  |
| 2021-eight-provinces-jan:listening.long-form | 2021-1 | 八省联考 | listening.long-form |  |  |  | 15 | 听:音乐领域的概况及其发展、社会交往、家庭生活 |  |
| 2021-eight-provinces-jan:listening.short-dialogue | 2021-1 | 八省联考 | listening.short-dialogue |  |  |  | 5 | 听:个人生活、健康的生活方式、家庭生活、影视领域的概况及其发展 |  |
| 2021-eight-provinces-jan:reading-a | 2021-1 | 八省联考 | reading | A | 应用 | 200 | 3 | 生活与学习/学校生活 | detail-inference,situation-match |
| 2021-eight-provinces-jan:reading-b | 2021-1 | 八省联考 | reading | B | 议论 | 316 | 4 | 环境保护/人与环境 | passage-main-idea,general-detail,situation-match,reference |
| 2021-eight-provinces-jan:reading-c | 2021-1 | 八省联考 | reading | C | 说明 | 323 | 4 | 文学、艺术与体育/戏剧 | writing-purpose,general-detail,writing-method,detail-inference |
| 2021-eight-provinces-jan:reading-d | 2021-1 | 八省联考 | reading | D | 新闻 | 283 | 4 | 自然生态/人与动植物；自然生态/自然科学研究成果 | general-detail,behavior-reason,best-title |
| 2021-eight-provinces-jan:seven-choices | 2021-1 | 八省联考 | seven-choices |  | 说明 | 234 | 5 | 生活与学习/语言学习的方法 |  |
| 2021-eight-provinces-jan:writing-application | 2021-1 | 八省联考 | writing.application |  | 应用 |  | 0 | 文学、艺术与体育/诗歌；生活与学习/学校生活 | 电子邮件：向外教求助 |
| 2021-eight-provinces-jan:writing-continuation | 2021-1 | 八省联考 | writing.continuation |  | 记叙 | 313 | 0 | 社会服务与人际沟通/跨文化沟通；做人与做事/优秀品行 | 续写情境有 |
| 2020-i:cloze | 2020-6 | 新课标Ⅰ | cloze |  | 记叙 | 200 | 15 | 做人与做事/优秀品行；环境保护/人与环境；自然生态/生态环境 | 无简介 |
| 2020-i:grammar-fill | 2020-6 | 新课标Ⅰ | grammar-fill |  | 说明 | 202 | 10 | 历史、社会与文化/人类文明发展；生活与学习/丰富自我 | 无简介 |
| 2020-i:listening.long-form | 2020-6 | 新课标Ⅰ | listening.long-form |  |  |  | 15 | 听:学校生活、个人生活、良好的人际关系、个人职业倾向 |  |
| 2020-i:listening.short-dialogue | 2020-6 | 新课标Ⅰ | listening.short-dialogue |  |  |  | 5 | 听:个人生活、社会交往、学校生活、良好的人际关系 |  |
| 2020-i:reading-a | 2020-6 | 新课标Ⅰ | reading | A | 应用 | 179 | 3 | 文学、艺术与体育/诗歌 | calculation,general-detail；无简介 |
| 2020-i:reading-b | 2020-6 | 新课标Ⅰ | reading | B | 记叙 | 312 | 4 | 生活与学习/家庭生活；生活与学习/积极的生活态度；生活与学习/终身学习 | general-detail,behavior-reason,detail-inference；无简介 |
| 2020-i:reading-c | 2020-6 | 新课标Ⅰ | reading | C | 议论 | 299 | 4 | 历史、社会与文化/文化习俗；自然生态/不同国家地理概况 | behavior-reason,reference,detail-inference,writing-purpose；无简介 |
| 2020-i:reading-d | 2020-6 | 新课标Ⅰ | reading | D | 说明 | 311 | 4 | 社会服务与人际沟通/社会交往；生活与学习/健康的生活方式 | passage-main-idea,word,detail-inference,general-detail；无简介 |
| 2020-i:seven-choices | 2020-6 | 新课标Ⅰ | seven-choices |  | 说明 | 234 | 5 | 社会服务与人际沟通/社会交往；生活与学习/完善自我 | 无简介 |
| 2020-i:writing-application | 2020-6 | 新课标Ⅰ | writing.application |  | 新闻 |  | 0 | 文学、艺术与体育/日常体育活动；生活与学习/学校生活 | 校英文报新闻报道：报道校园越野赛跑的参加人员、路线与活动反响 |
| 2020-i:writing-continuation | 2020-6 | 新课标Ⅰ | writing.continuation |  | 记叙 | 313 | 0 | 社会服务与人际沟通/合作；做人与做事/优秀品行；做人与做事/劳动实践 | 续写情境有 |
| 2020-zhejiang-jan:cloze | 2020-1 | 浙江 | cloze |  | 记叙 | 246 | 20 | 做人与做事/正确的人生态度 |  |
| 2020-zhejiang-jan:grammar-fill | 2020-1 | 浙江 | grammar-fill |  | 说明 | 179 | 10 | 历史、社会与文化/社会热点问题 |  |
| 2020-zhejiang-jan:listening.long-form | 2020-1 | 浙江 | listening.long-form |  |  |  | 15 | 听:健康的生活方式、个人生活 |  |
| 2020-zhejiang-jan:listening.short-dialogue | 2020-1 | 浙江 | listening.short-dialogue |  |  |  | 5 | 听:学校生活、个人生活 |  |
| 2020-zhejiang-jan:reading-a | 2020-1 | 浙江 | reading | A | 记叙 | 295 | 3 | 生活与学习/乐于学习；生活与学习/家庭生活 | character-trait,reference,source |
| 2020-zhejiang-jan:reading-b | 2020-1 | 浙江 | reading | B | 说明 | 298 | 3 | 做人与做事/创新意识；环境保护/人与环境 | behavior-reason,general-detail,detail-inference |
| 2020-zhejiang-jan:reading-c | 2020-1 | 浙江 | reading | C | 说明 | 247 | 4 | 生活与学习/完善自我；生活与学习/家庭生活 | general-detail,best-title |
| 2020-zhejiang-jan:seven-choices | 2020-1 | 浙江 | seven-choices |  | 说明 | 256 | 5 | 社会服务与人际沟通/公益事业；环境保护/人类生存与环境的关系 |  |
| 2020-zhejiang-jan:writing-application | 2020-1 | 浙江 | writing.application |  | 应用 |  | 0 | 社会服务与人际沟通/跨文化沟通 | 电子邮件：邀请参加中文演讲比赛 |
| 2020-zhejiang-jan:writing-continuation | 2020-1 | 浙江 | writing.continuation |  | 记叙 | 340 | 0 | 生活与学习/家庭生活；自然生态/人与动植物 | 续写情境有 |
