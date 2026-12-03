# 标准查询集 v2

BUB-324 找题重做的验收集。v2 按 Owner 2026-12-03 的答复改定，取代 v1（v1 作废，已从本目录删除）。数据快照：生产环境，owner 角色测试账号，2026-12-03，9 套卷 / 98 组 / 585 小题；代码 origin/main 55e8272fa。这 9 套卷目前只对管理账号可见，是有意的（Owner 已定）。

- 机器可读版：`golden-queries-v2.json`（同目录；题组清单 `inventory-full.json`，完整题组 id、每行的全部相关 id、命中证据）。逐组清单见文末附录。
- 重跑校验：在本目录运行 `node tools/verify.js && node tools/render-md.js`，会重新生成这两份文件，结果应与仓库里的逐字节相同。
- 本文题组 id 省略前缀 `group:paper-gaokao-`，如 `2025-i:reading-c` = `group:paper-gaokao-2025-i:reading-c`。
- 相对时间基准（Owner 已定）：referenceDate = 2026-12-03，以库内最新年份 2026 为准。「近三年」= 2024–2026，库里实际命中 2025、2026，结果要提示「2024 年库里没有」；「去年」= 2025。
- 默认顺序（Owner 已定）：多组结果先按年份，新的在前；同一年的不同卷按 paperId 升序（如 2025-i、2025-ii、2025-zhejiang-jan）；同一套卷内按试卷顺序：听力短对话、听力长对话、阅读 A–D、七选五、完形、语法填空、应用文、读后续写。清单里没有顺序字段；9 套卷题型一样，这个顺序和各组第一个题号一致（写作组没有题号，排在最后），verify.js 会逐卷核对。
- 明确的排序先于默认顺序，并列时再按默认顺序：「词数最多」按词数；「N 词左右」先按与 N 的距离（范围 ±10%，Owner 已定）；「某个语法考点 + 语法填空」按该考点的空数从多到少（Owner 已定；这一步比工单原来的「过滤加年份排序」多走了一步）。
- 关键词行：先按相关程度分档（分档理由写在说明里，期望前列里用「；其次」隔开），同一档内按默认顺序。
- 所有行都有确定顺序，v1 的「无序」行已全部取消。「期望前列」= 前 5 组（不足 5 组全列）；JSON 的 relevantIds 是完整的有序列表。
- 「提示」列 = 结果旁边必须让老师看到的话（Owner 定下要提示的几处，以及暂不支持的条件）。措辞可以不同，意思要到。
- ⚑ = 老师意图是推测的；Owner 已看过这些读法，没有提出异议。信心：高 / 中 / 低。
- 依赖字段：d、h 类有些行只靠中文简介（summary）、写作 form/function 或听力片段摘要命中；这些字段若不进索引，该行必挂。表中「依赖」列标出。

## 校验方式

全部期望 id 由脚本 `tools/verify.js` 对照 `inventory-full.json`（从生产快照生成）和 `tools/facets.json`（同一快照的小题考点）核对，0 错误：
- 结构化行：按条件在清单上重算候选集，期望前列必须与脚本算出的前 N 名完全一致。另有一套单独写的比较规则（年份、paperId、按题号算的卷内位置；有明确排序时先比排序值，考点空数直接从 `facets.json` 数），逐对检查期望前列和完整候选列表的顺序。
- 按考点空数排序的行（b10、e04）：说明里必须写出每个期望 id 的空数，脚本核对这些数字。
- 关键词行：期望题组必须在条件候选集内，且其文本（简介 / 原文 / 题干选项 / 写作元数据 / 听力摘要 / 主题）里确实含查询词；分档拼起来必须等于期望前列，每档内必须是默认顺序；同时列出含该词但未列入期望的组，写进说明。
- 「库里没有」行：全部条件结果必须为 0，并逐个证明是哪个条件造成 0（单独该条件为 0，或组合为 0 而各自非 0）；放宽后的「相近」结果也算好存入 JSON。
- Owner 定下要提示的行（c02、h09、g03、g10）必须带上规定的提示；暂不支持的条件必须带提示。
- 每类恰好 10 行，id 不重复。

## 条件（chip）约定

| chip | 取值（库里真实词表） | 说明 |
|---|---|---|
| year / yearRange | 2020, 2021, 2023, 2025, 2026 | 没有 2022、2024 |
| month | 1, 6 | 1 月卷 54 组、6 月卷 44 组 |
| paper（卷别，建索引时从 paperId 归一） | 新课标Ⅰ（2020-i、2025-i），新课标Ⅱ（2023-ii、2025-ii），浙江（1 月卷 2020/2023/2025/2026），八省联考（2021） | card.region 全空；2025、2026 浙江卷名里没有「浙江」 |
| type | reading, seven-choices, cloze, grammar-fill, writing.application, writing.continuation, listening.short-dialogue, listening.long-form；父级 writing、listening | 取自 title（slot id），不是 card.groupType：groupType 分不出应用文和续写、短对话和长对话 |
| slot | A–D | 只对 reading；2020 浙江 1 月卷没有 D |
| genre | 记叙、说明、议论、应用、新闻 | 80/98 有；听力无 |
| topic | 3 个主题、8 个主题群、49 个子主题（库内实际用到的） | 卡片 80/98 有；听力只在片段级（listening-materials） |
| wordCount | 176–347（阅读等） | 应用文为 0、听力为空，不能参与词数过滤 |
| questionCount | 3、4、5、10、15、20 | 写作组为 0 |
| facet（考点） | 语法填空 facetKey、七选五 role/position/mechanism、完形 pos/signature、阅读 family/subtype | 来自 public-search-metadata-v1 |
| sort / near | 排序意图，不过滤；sort 可按 wordCount 或 facetCount（该考点的空数） | c09、g06 按词数，b10、e04 按考点空数，c01 按与 N 的距离 |
| difficulty | 不过滤 | 全部 medium，显示「暂不支持按难度找」 |

## a. 纯结构化（年份 + 卷别 + 题型 + 篇位）

| id | 查询 | 期望条件 | 剩余词 | 期望前列 | 提示 | 信心 | 依赖 | 说明 |
|---|---|---|---|---|---|---|---|---|
| a01 | 2025 新课标Ⅰ 阅读 C | `year=2025; paper=新课标Ⅰ; type=reading; slot=C` | — | 2025-i:reading-c | — | 高 |  | 工单验收句；四个条件唯一确定一篇。 |
| a02 | 2023年1月浙江卷 语法填空 | `year=2023; month=1; paper=浙江; type=grammar-fill` | — | 2023-zhejiang-jan:grammar-fill | — | 高 |  | 「1月」应拆成 month 条件，不进剩余词。 |
| a03 | 2021八省联考阅读D篇 | `year=2021; paper=八省联考; type=reading; slot=D` | — | 2021-eight-provinces-jan:reading-d | — | 高 |  | 无空格连写；「D篇」走篇位规则。 |
| a04 | 2020 新高考Ⅰ卷 七选五 | `year=2020; paper=新课标Ⅰ; type=seven-choices` | — | 2020-i:seven-choices | — | 高 |  | 卷名原文写「新高考Ⅰ」，按工单归一到新课标Ⅰ。 |
| a05 | 2025新课标Ⅱ卷完形填空 | `year=2025; paper=新课标Ⅱ; type=cloze` | — | 2025-ii:cloze | — | 高 |  | Ⅱ（罗马数字）经 NFKC 变 II，需等价表。 |
| a06 | 2026年1月浙江 读后续写 | `year=2026; month=1; paper=浙江; type=writing.continuation` | — | 2026-zhejiang-jan:writing-continuation | — | 高 |  | 该卷 paperName 不含「浙江」，只能靠 paperId 归一。 |
| a07 | 2023 新课标二卷 应用文写作 | `year=2023; paper=新课标Ⅱ; type=writing.application` | — | 2023-ii:writing-application | — | 高 |  | 「二卷」中文数字；「应用文写作」整体是题型。 |
| a08 | 25年1月浙江卷 阅读B | `year=2025; month=1; paper=浙江; type=reading; slot=B` | — | 2025-zhejiang-jan:reading-b | — | 高 |  | 两位年份「25年」→2025；该卷名也不含「浙江」。 |
| a09 | 2020年1月浙江高考 阅读理解A篇 | `year=2020; month=1; paper=浙江; type=reading; slot=A` | — | 2020-zhejiang-jan:reading-a | — | 高 |  | 「高考」是噪声词，应被吃掉而非进剩余词。 |
| a10 | 2025 新课标一卷 阅读 A B C D | `year=2025; paper=新课标Ⅰ; type=reading; slot=[A,B,C,D]` | — | 2025-i:reading-a, 2025-i:reading-b, 2025-i:reading-c, 2025-i:reading-d | — | 高 |  | 多篇位；同一套卷内按试卷顺序 A→D。 |

## b. 题型 + 主题 / 体裁 / 考点

| id | 查询 | 期望条件 | 剩余词 | 期望前列 | 提示 | 信心 | 依赖 | 说明 |
|---|---|---|---|---|---|---|---|---|
| b01 | 环保主题的完形 | `type=cloze; topic=环境保护` | — | 2025-i:cloze, 2020-i:cloze | — | 高 |  | 工单验收句；环保→主题群「环境保护」。 |
| b02 | 记叙文完形 | `type=cloze; genre=记叙` | — | 2026-zhejiang-jan:cloze, 2025-i:cloze, 2025-ii:cloze, 2025-zhejiang-jan:cloze, 2023-ii:cloze（前 5，共 9） | — | 中 |  | 9 篇完形全是记叙，体裁条件不起区分作用；共 9 篇，前 5 按默认顺序（年份新在前，同年按 paperId）。 |
| b03 | 说明文 语法填空 | `type=grammar-fill; genre=说明` | — | 2025-zhejiang-jan:grammar-fill, 2023-zhejiang-jan:grammar-fill, 2021-eight-provinces-jan:grammar-fill, 2020-i:grammar-fill, 2020-zhejiang-jan:grammar-fill | — | 高 |  | 「说明文」→体裁说明；恰好 5 篇。 |
| b04 | 人与动植物相关的阅读 | `type=reading; topic=人与动植物` | — | 2025-ii:reading-c, 2023-ii:reading-a, 2023-zhejiang-jan:reading-d, 2021-eight-provinces-jan:reading-d | — | 高 |  | 子主题原词。 |
| b05 | 议论文阅读 | `type=reading; genre=议论` | — | 2025-i:reading-c, 2025-zhejiang-jan:reading-b, 2023-zhejiang-jan:reading-b, 2023-zhejiang-jan:reading-c, 2021-eight-provinces-jan:reading-b（前 5，共 6） | — | 中 |  | 共 6 篇，前 5 按默认顺序，2020-i:reading-c 排第 6。 |
| b06 | 科技类的阅读理解 | `type=reading; topic=科学与技术` | — | 2026-zhejiang-jan:reading-d, 2025-i:reading-a, 2025-zhejiang-jan:reading-d, 2023-zhejiang-jan:reading-c | — | 中 ⚑ |  | 「科技」→主题群科学与技术（含 科技发展、信息技术创新）。 |
| b07 | 家庭生活话题的读后续写 | `type=writing.continuation; topic=家庭生活` | — | 2025-i:writing-continuation, 2020-zhejiang-jan:writing-continuation | — | 高 |  | 子主题原词。 |
| b08 | 关于志愿服务的七选五 | `type=seven-choices; topic=志愿服务` | — | 2025-ii:seven-choices | — | 高 |  | 「关于」是停用词。 |
| b09 | 新闻类阅读 | `type=reading; genre=新闻` | — | 2025-i:reading-d, 2021-eight-provinces-jan:reading-d | — | 中 |  | 「新闻类」→体裁新闻；与写作 form「新闻报道」区分靠「阅读」。 |
| b10 | 非谓语动词 语法填空 | `type=grammar-fill; facet=grammar-fill.given.verb.non-finite; sort={by:facetCount,dir:desc}` | — | 2026-zhejiang-jan:grammar-fill（3 空）, 2021-eight-provinces-jan:grammar-fill（3 空）, 2025-ii:grammar-fill（2 空）, 2025-zhejiang-jan:grammar-fill（2 空）, 2020-zhejiang-jan:grammar-fill（2 空）（前 5，共 9） | — | 高 |  | 工单验收句；9 篇都有非谓语空。Owner 定按该考点空数从多到少排，同数再按默认顺序。空数：2026-zhejiang-jan:grammar-fill 3 空，2021-eight-provinces-jan:grammar-fill 3 空，2025-ii:grammar-fill 2 空，2025-zhejiang-jan:grammar-fill 2 空，2020-zhejiang-jan:grammar-fill 2 空；其余 4 篇各 1 空（2025-i、2023-ii、2023-zhejiang-jan、2020-i）。 |

## c. 数字约束（词数、题数、年份区间、相对年份、排序）

| id | 查询 | 期望条件 | 剩余词 | 期望前列 | 提示 | 信心 | 依赖 | 说明 |
|---|---|---|---|---|---|---|---|---|
| c01 | 300词左右的阅读 | `type=reading; wordCount={min:270,max:330}; near=300` | — | 2025-zhejiang-jan:reading-d, 2025-ii:reading-b, 2020-i:reading-c, 2020-zhejiang-jan:reading-b, 2020-zhejiang-jan:reading-a（前 5，共 23） | — | 高 |  | 工单验收句；Owner 定「左右」= ±10%（270–330 词），按与 300 的距离排，距离相同再按默认顺序。 |
| c02 | 近三年 读后续写 | `type=writing.continuation; yearRange={min:2024,max:2026}` | — | 2026-zhejiang-jan:writing-continuation, 2025-i:writing-continuation, 2025-ii:writing-continuation, 2025-zhejiang-jan:writing-continuation | 2024 年库里没有 | 高 |  | 工单验收句；Owner 定以库内最新年份 2026 为基准，近三年 = 2024–2026。库里实际只有 2025、2026，结果要带提示「2024 年库里没有」。 |
| c03 | 200词以内的语法填空 | `type=grammar-fill; wordCount={max:200}` | — | 2026-zhejiang-jan:grammar-fill, 2023-ii:grammar-fill, 2023-zhejiang-jan:grammar-fill, 2021-eight-provinces-jan:grammar-fill, 2020-zhejiang-jan:grammar-fill | — | 中 |  | 「以内」含 200（2026 卷恰好 200 词）。 |
| c04 | 超过340词的长阅读 | `type=reading; wordCount={min:341}` | — | 2026-zhejiang-jan:reading-c, 2023-zhejiang-jan:reading-b | — | 高 |  | 347、344 词；「长」随数字一起吃掉。 |
| c05 | 2020到2023年的七选五 | `type=seven-choices; yearRange={min:2020,max:2023}` | — | 2023-ii:seven-choices, 2023-zhejiang-jan:seven-choices, 2021-eight-provinces-jan:seven-choices, 2020-i:seven-choices, 2020-zhejiang-jan:seven-choices | — | 高 |  | 年份区间，两端含。 |
| c06 | 20个空的完形填空 | `type=cloze; questionCount=20` | — | 2020-zhejiang-jan:cloze | — | 高 |  | 只有 2020 浙江 1 月卷完形是 20 空，其余 15 空。 |
| c07 | 只有3道小题的阅读B篇 | `type=reading; slot=B; questionCount=3` | — | 2020-zhejiang-jan:reading-b | — | 高 |  | B 篇通常 4 题，只有这一篇 3 题。 |
| c08 | 2025年以后的语法填空 | `type=grammar-fill; yearRange={min:2025}` | — | 2026-zhejiang-jan:grammar-fill, 2025-i:grammar-fill, 2025-ii:grammar-fill, 2025-zhejiang-jan:grammar-fill | — | 中 ⚑ |  | 「以后」按含 2025 处理。 |
| c09 | 词数最多的七选五 | `type=seven-choices; sort={by:wordCount,dir:desc}` | — | 2023-zhejiang-jan:seven-choices, 2020-zhejiang-jan:seven-choices, 2023-ii:seven-choices, 2025-i:seven-choices, 2025-zhejiang-jan:seven-choices（前 5，共 9） | — | 中 |  | 排序意图（276、256、246、244、235 词），需要 sort 条件；sort 不在工单 §3 的拆词规则里，需补。 |
| c10 | 去年新课标一卷的阅读 | `type=reading; year=2025; paper=新课标Ⅰ` | — | 2025-i:reading-a, 2025-i:reading-b, 2025-i:reading-c, 2025-i:reading-d | — | 中 |  | 去年 = 2025：Owner 定相对年份以库内最新年份 2026 为准，和 referenceDate=2026-12-03 算出来的一样。 |

## d. 内容关键词（命中中文简介或英文原文）

| id | 查询 | 期望条件 | 剩余词 | 期望前列 | 提示 | 信心 | 依赖 | 说明 |
|---|---|---|---|---|---|---|---|---|
| d01 | 微塑料 | `` | 微塑料 | 2025-i:reading-d | — | 高 | summary | 工单验收句；中文只在简介，英文在原文。 |
| d02 | climate change | `` | climate change | 2026-zhejiang-jan:reading-d, 2023-zhejiang-jan:reading-d, 2021-eight-provinces-jan:reading-b；其次 2025-i:listening.long-form | — | 中 | material+stems | 工单验收句；三篇阅读原文各出现一次，同等相关，按默认顺序；听力只在题干选项里出现，排最后。 |
| d03 | 讲 AI 的说明文 | `genre=说明` | AI | 2026-zhejiang-jan:reading-d；其次 2026-zhejiang-jan:reading-c | — | 中 ⚑ | summary+material | 工单验收句；SLEAP 篇以 AI 为主题排前，酒店评论篇只在结尾提到 AI 排后（相关度先于试卷顺序）；2023 浙江 C 篇讲 AI 但体裁是议论，被体裁条件排除。 |
| d04 | 邀请信 | `type=writing.application` | 邀请 | 2020-zhejiang-jan:writing-application | — | 中 ⚑ | writingMeta | 工单验收句；「信」→应用文，「邀请」作剩余词命中 form/function 与题面。 |
| d05 | 北京胡同 | `` | 北京胡同 | 2023-zhejiang-jan:grammar-fill | — | 高 | summary | 「北京」不能被当成地区条件（库里没有北京卷）而报「库里没有」。 |
| d06 | panda | `` | panda | 2023-ii:grammar-fill | — | 高 | material | 英文原文命中 8 次；需要简单词形归并 pandas。 |
| d07 | carbon footprint 阅读 | `type=reading` | carbon footprint | 2021-eight-provinces-jan:reading-b | — | 高 | material | 英文短语 + 题型。 |
| d08 | 魔术 | `` | 魔术 | 2021-eight-provinces-jan:reading-c | — | 高 | summary | 中文只在简介；2023-ii 七选五原文有一次 magic，不应排前。 |
| d09 | 向日葵农场 完形 | `type=cloze` | 向日葵农场 | 2026-zhejiang-jan:cloze | — | 高 | summary+material | 中英都能命中。 |
| d10 | food waste | `` | food waste | 2025-ii:reading-d | — | 高 | material | 短语只在这一篇；单词 waste 另有 5 篇，短语优先。 |

## e. 口语、简称、错字、同义说法

| id | 查询 | 期望条件 | 剩余词 | 期望前列 | 提示 | 信心 | 依赖 | 说明 |
|---|---|---|---|---|---|---|---|---|
| e01 | 全国一卷 2025 七选五 | `year=2025; paper=新课标Ⅰ; type=seven-choices` | — | 2025-i:seven-choices | — | 高 |  | 工单验收句；全国一卷 = 新课标Ⅰ。 |
| e02 | 7选5 浙江 2026 | `year=2026; paper=浙江; type=seven-choices` | — | 2026-zhejiang-jan:seven-choices | — | 高 |  | 「7选5」不能因 1 到 3 位数字被丢。 |
| e03 | 23年新二卷 阅读七选五 | `year=2023; paper=新课标Ⅱ; type=seven-choices` | — | 2023-ii:seven-choices | — | 高 |  | 「阅读七选五」最长匹配为七选五，不能拆出阅读；「新二卷」= 新课标Ⅱ。 |
| e04 | 语填 定从 | `type=grammar-fill; facet=grammar-fill.no-hint.conjunction.relative-clause; sort={by:facetCount,dir:desc}` | — | 2026-zhejiang-jan:grammar-fill（1 空）, 2025-i:grammar-fill（1 空）, 2025-ii:grammar-fill（1 空）, 2025-zhejiang-jan:grammar-fill（1 空）, 2021-eight-provinces-jan:grammar-fill（1 空）（前 5，共 6） | — | 中 |  | 语填=语法填空，定从=定语从句；共 6 篇。和 b10 一样按考点空数排，但每篇都只有 1 空，结果就是默认顺序，2020-i 排第 6。空数：2026-zhejiang-jan:grammar-fill 1 空，2025-i:grammar-fill 1 空，2025-ii:grammar-fill 1 空，2025-zhejiang-jan:grammar-fill 1 空，2021-eight-provinces-jan:grammar-fill 1 空。 |
| e05 | 完型 25年浙江 | `year=2025; paper=浙江; type=cloze` | — | 2025-zhejiang-jan:cloze | — | 高 |  | 常见错字「完型」→完形。 |
| e06 | 小作文 2025 新课标2 | `year=2025; paper=新课标Ⅱ; type=writing.application` | — | 2025-ii:writing-application | — | 高 |  | 小作文 = 应用文；阿拉伯数字 2 = Ⅱ。 |
| e07 | 大作文 23浙江 | `year=2023; paper=浙江; type=writing.continuation` | — | 2023-zhejiang-jan:writing-continuation | — | 中 ⚑ |  | 新高考里大作文 = 读后续写（浙江卷也是）。 |
| e08 | 八省 续写 | `paper=八省联考; type=writing.continuation` | — | 2021-eight-provinces-jan:writing-continuation | — | 高 |  | 「八省」简称；「续写」→读后续写。 |
| e09 | 2020山东卷阅读D | `year=2020; paper=新课标Ⅰ; type=reading; slot=D` | — | 2020-i:reading-d | — | 中 ⚑ |  | 2020 新高考Ⅰ卷即山东卷（导入来源记为「2020山东」），需要「山东(2020)」→新课标Ⅰ 的带年份别名。 |
| e10 | Reading C 2025 卷一 | `year=2025; paper=新课标Ⅰ; type=reading; slot=C` | — | 2025-i:reading-c | — | 中 |  | 英文篇位写法 + 倒装「卷一」。 |

## f. 库里没有（含局部缺失、暂不支持）

| id | 查询 | 期望条件 | 剩余词 | 期望前列 | 提示 | 信心 | 依赖 | 说明 |
|---|---|---|---|---|---|---|---|---|
| f01 | 2023 全国一卷 阅读 C | `year=2023; paper=新课标Ⅰ; type=reading; slot=C` | — | 空：库里没有（year+paper）；相近栏：去掉year→2 组，去掉paper→2 组 | — | 高 |  | 工单验收句；2023 年有、新课标Ⅰ有，组合（2023 新课标Ⅰ）没有。相近栏：放宽卷别得 2023 两卷 C 篇，放宽年份得 2025/2020 新课标Ⅰ C 篇。 |
| f02 | 2024年 七选五 | `year=2024; type=seven-choices` | — | 空：库里没有（year）；相近栏：去掉year→9 组 | — | 高 |  | 库里没有 2022、2024 年。 |
| f03 | 2022 全国乙卷 完形 | `year=2022; paper=全国乙卷; type=cloze` | — | 空：库里没有（year、paper）；相近栏：去掉year→0 组，去掉paper→0 组 | — | 高 |  | 年份和卷别都不存在，两个都要报出。 |
| f04 | 北京卷 阅读 | `paper=北京卷; type=reading` | — | 空：库里没有（paper）；相近栏：去掉paper→35 组 | — | 高 |  | 卷别词典要认识库外卷名（北京、天津、上海、全国甲乙）才能明说「没有」。 |
| f05 | 短文改错 | `type=短文改错` | — | 空：库里没有（type）；相近栏：去掉type→98 组 | — | 高 |  | 旧全国卷题型，库里 0；不应退化成全文搜「短文」。 |
| f06 | 模拟题 语法填空 | `sourceType=mock_exam; type=grammar-fill` | — | 空：库里没有（sourceType）；相近栏：去掉sourceType→9 组 | — | 高 |  | 98 组全是真题（real_exam）。 |
| f07 | 2020年1月浙江 阅读D篇 | `year=2020; month=1; paper=浙江; type=reading; slot=D` | — | 空：库里没有（slot）；相近栏：去掉slot→3 组 | — | 高 |  | 该卷只有 A–C 三篇阅读；局部缺失，卷存在、篇位不存在。 |
| f08 | 关于太空探索的阅读 | `type=reading; topic=宇宙探索` | — | 空：库里没有（topic）；相近栏：去掉topic→35 组 | — | 中 ⚑ |  | 「太空探索」→主题群「宇宙探索」（89 词表里有，含 地球奥秘探索、宇宙奥秘探索），库内 0 组；应报「库里没有」而不是退到全文（全文二字片段「探索」会误中 2023 浙江 A 篇「探索者营」）。 |
| f09 | 讲 AI 的说明文，高难 | `genre=说明; difficulty=高` | AI | 2026-zhejiang-jan:reading-d；其次 2026-zhejiang-jan:reading-c | 暂不支持按难度找 | 中 |  | 工单验收句；难度全是 medium，显示「暂不支持按难度找」，其余条件照常，结果和顺序同 d03。 |
| f10 | 九省联考 七选五 | `paper=九省联考; type=seven-choices` | — | 空：库里没有（paper）；相近栏：去掉paper→9 组 | — | 中 ⚑ |  | 现有代码认识九省联考，但库里只有 2021 八省联考；不能把八省当九省。 |

## g. 有歧义（两种读法，标出优先；g01、g03、g04、g10 已由 Owner 定为一种读法）

| id | 查询 | 读法（★=优先）：条件 → 期望 | 提示 | 信心 | 说明 |
|---|---|---|---|---|---|
| g01 | 应用文阅读 | ★体裁=应用 的阅读（Owner 已定）：`type=reading; genre=应用` → 2026-zhejiang-jan:reading-a, 2025-ii:reading-a, 2025-zhejiang-jan:reading-a, 2023-ii:reading-a, 2023-zhejiang-jan:reading-a（前 5，共 7） | — | 高 | Owner 已定：有「阅读」时，「应用文阅读」= 体裁为应用的阅读（A 篇那类广告、通知、说明）。另一种读法「应用文写作」不再作期望，只记在这里。共 7 篇，前 5 按默认顺序。 |
| g02 | 一卷 C篇 | ★两套新课标Ⅰ（优先）：`paper=新课标Ⅰ; type=reading; slot=C` → 2025-i:reading-c, 2020-i:reading-c<br>只取最新一套：`year=2025; paper=新课标Ⅰ; type=reading; slot=C` → 2025-i:reading-c | — | 中 ⚑ | 新课标Ⅰ 在库里有 2020（新高考Ⅰ）和 2025 两套；不给年份时两套都算，新的在前。 |
| g03 | 2020 全国一卷 完形 | ★归一为新课标Ⅰ，另加提示（Owner 已定）：`year=2020; paper=新课标Ⅰ; type=cloze` → 2020-i:cloze | 旧全国Ⅰ卷库里没有 | 高 | Owner 已定：给出 2020 新高考Ⅰ卷（山东卷）的完形，同时提示「旧全国Ⅰ卷库里没有」。2020 年的旧全国Ⅰ卷是另一套卷，不在库里；「只报库里没有」的读法不再作期望。 |
| g04 | 2025新课标Ⅰ 作文 | ★两篇写作都要（Owner 已定）：`year=2025; paper=新课标Ⅰ; type=writing` → 2025-i:writing-application, 2025-i:writing-continuation | — | 高 | Owner 已定：「作文」两篇写作都给，按试卷顺序应用文在前、读后续写在后。另一种读法「只要读后续写（大作文）」不再作期望，只记在这里。 |
| g05 | AI 阅读 | ★概念：AI = 人工智能 = artificial intelligence（优先）：`type=reading; 剩余词=AI（校验词 AI/人工智能/artificial intelligence）` → 2026-zhejiang-jan:reading-d, 2023-zhejiang-jan:reading-c；其次 2026-zhejiang-jan:reading-c<br>字面 AI：`type=reading; 剩余词=AI（校验词 AI）` → 2026-zhejiang-jan:reading-d；其次 2026-zhejiang-jan:reading-c | — | 中 ⚑ | 「AI」字面只在原文出现；概念上「人工智能」还覆盖 2023 浙江 C 篇（原文写 artificial intelligence）。取概念读法。顺序：以 AI 为主题的篇目在前（新的在前），只在结尾提到 AI 的 2026 浙江 C 篇在后。 |
| g06 | 长一点的阅读 | ★按词数降序（优先）：`type=reading; sort={by:wordCount,dir:desc}` → 2026-zhejiang-jan:reading-c, 2023-zhejiang-jan:reading-b, 2025-zhejiang-jan:reading-b, 2025-ii:reading-d, 2021-eight-provinces-jan:reading-c（前 5，共 35）<br>理解为 D 篇：`type=reading; slot=D` → 2026-zhejiang-jan:reading-d, 2025-i:reading-d, 2025-ii:reading-d, 2025-zhejiang-jan:reading-d, 2023-ii:reading-d（前 5，共 8） | — | 低 ⚑ | 「长」可指词数多，也可指 D 篇（压轴长篇）。取词数降序（sort 不在工单拆词规则里）。 |
| g07 | 环境 | ★主题群 环境保护（优先）：`topic=环境保护` → 2026-zhejiang-jan:reading-d, 2025-i:listening.long-form, 2025-i:reading-a, 2025-i:reading-d, 2025-i:cloze（前 5，共 15）<br>子主题 自然环境/生态环境：`topic=[自然环境,生态环境]` → 2025-ii:grammar-fill, 2025-zhejiang-jan:reading-c, 2023-ii:reading-a, 2020-i:cloze | — | 低 ⚑ | 「环境」可落到主题群「环境保护」，也可落到子主题「自然环境」「生态环境」。取主题群读法：卡片主题 14 组，加上听力片段主题 1 组（2025-i 长对话，第 18–20 题，人与环境），共 15 组，前 5 按默认顺序。2025-i 长对话排第 2 的前提是听力片段主题进索引；不进索引时它不出现，后面各组前移一位。 |
| g08 | 新闻报道 | ★写作 form 含「报道」（优先）：`type=writing.application; 剩余词=报道（校验词 报道）` → 2023-zhejiang-jan:writing-application, 2020-i:writing-application<br>体裁=新闻：`genre=新闻; 剩余词=报道` → 2025-i:reading-d, 2025-i:grammar-fill, 2023-zhejiang-jan:writing-application, 2021-eight-provinces-jan:reading-d, 2020-i:writing-application | — | 中 ⚑ | 体裁「新闻」（5 组）或应用文写作任务「报道」（form 含报道的 2 篇）。「报道」更像写作任务，取写作读法。 |
| g09 | 图书馆 | ★笔试正文/写作（优先）：`; 剩余词=图书馆（校验词 图书馆/library）` → 2026-zhejiang-jan:writing-application, 2025-zhejiang-jan:reading-a；其次 2020-zhejiang-jan:reading-a<br>含听力片段：`type=listening; 剩余词=图书馆（校验词 图书馆/library）` → 2023-zhejiang-jan:listening.short-dialogue, 2020-zhejiang-jan:listening.short-dialogue | — | 低 ⚑ | 笔试篇目（馆际互借、童年借书、爱护图书）与听力短对话都提到图书馆。取笔试读法。2026 浙江应用文（爱护图书馆书籍）和 2025 浙江 A 篇（馆际互借）以图书馆为主要内容，按默认顺序；2020 浙江 A 篇写童年借书，图书管理员只是背景，中文简介里没有「图书馆」，排最后。另有 3 篇原文只顺带出现 library 一次，不进前列。 |
| g10 | 2025 浙江卷 阅读C | ★2025 年 1 月浙江卷，另加提示（Owner 已定）：`year=2025; paper=浙江; type=reading; slot=C` → 2025-zhejiang-jan:reading-c | 库里的 2025 浙江卷是 1 月卷；6 月浙江考生用的是新课标Ⅰ卷 | 高 | Owner 已定：只给 2025 年 1 月浙江卷，并提示 6 月浙江考生用的是新课标Ⅰ卷。「浙江 2025 年 6 月用新课标Ⅰ」是 Owner 认可的推断，库里没有存这条数据。另一种读法（给 2025-i:reading-c）不再作期望。 |

## h. 听力

| id | 查询 | 期望条件 | 剩余词 | 期望前列 | 提示 | 信心 | 依赖 | 说明 |
|---|---|---|---|---|---|---|---|---|
| h01 | 2025 新课标一卷 听力 | `year=2025; paper=新课标Ⅰ; type=listening` | — | 2025-i:listening.short-dialogue, 2025-i:listening.long-form | — | 高 |  | 两组都要；按试卷顺序短对话在前、长对话在后。 |
| h02 | 浙江2026 听力短对话 | `year=2026; paper=浙江; type=listening.short-dialogue` | — | 2026-zhejiang-jan:listening.short-dialogue | — | 高 |  | 「短对话」= 第一节。 |
| h03 | 23新课标二卷 听力长对话 | `year=2023; paper=新课标Ⅱ; type=listening.long-form` | — | 2023-ii:listening.long-form | — | 高 |  | 「长对话」→第二节（long-form 也含独白）。 |
| h04 | 关于手机的听力 | `type=listening` | 手机 | 2026-zhejiang-jan:listening.long-form, 2025-ii:listening.long-form；其次 2025-zhejiang-jan:listening.long-form | — | 中 | listeningSummary | 只在听力片段中文摘要里：2026 手机数据安全、2025Ⅱ 上课用手机，手机是话题本身，按默认顺序；2025 浙江只在招聘要求里提到手机，排最后。需要片段摘要进索引。另有 3 组听力题干含 phone（打电话），不算「手机」话题。 |
| h05 | 听力 气候变化 | `type=listening` | 气候变化 | 2025-i:listening.long-form | — | 中 | listeningSummary+stems | 中文摘要写「应对气候变化」，英文在选项里。 |
| h06 | 音乐相关的听力材料 | `type=listening` | 音乐 | 2026-zhejiang-jan:listening.long-form, 2021-eight-provinces-jan:listening.long-form；其次 2020-i:listening.long-form | — | 中 | listeningSummary+topics | 前两组的片段主题是「音乐领域…」，按默认顺序；2020-i 只是送音乐会门票，排最后。 |
| h07 | 听力 职业规划 话题 | `type=listening; topic=个人职业倾向` | — | 2025-ii:listening.long-form, 2025-zhejiang-jan:listening.long-form, 2023-zhejiang-jan:listening.long-form, 2020-i:listening.long-form | — | 低 ⚑ | listeningSegmentTopic | 「职业规划」需映射到子主题「个人职业倾向」（片段级主题）。 |
| h08 | Seattle 听力 | `type=listening` | Seattle | 2020-i:listening.long-form | — | 高 | stems | 英文专名只在听力题干里。 |
| h09 | 近三年听力 | `type=listening; yearRange={min:2024,max:2026}` | — | 2026-zhejiang-jan:listening.short-dialogue, 2026-zhejiang-jan:listening.long-form, 2025-i:listening.short-dialogue, 2025-i:listening.long-form, 2025-ii:listening.short-dialogue（前 5，共 8） | 2024 年库里没有 | 高 |  | 近三年 = 2024–2026（同 c02），要提示「2024 年库里没有」。共 8 组，前 5 按默认顺序，同一套卷短对话在前。 |
| h10 | 听力独白 | `type=listening.long-form` | — | 2026-zhejiang-jan:listening.long-form, 2025-i:listening.long-form, 2025-ii:listening.long-form, 2025-zhejiang-jan:listening.long-form, 2023-ii:listening.long-form（前 5，共 9） | 独白暂不能单独筛 | 低 ⚑ |  | 独白只能在片段层面区分，组层面只有长对话组（9 组，前 5 按默认顺序）；应提示「独白暂不能单独筛」。 |

## 题库现状（各维度有没有数据）

逐组明细见文末附录（98 行）。下面是汇总，均为实测：

| 维度 | 覆盖 | 能不能拿来出题 |
|---|---|---|
| 年份 | 98/98：2020 有 21 组，2021 有 11 组，2023 有 22 组，2025 有 33 组，2026 有 11 组 | 能；2022、2024 没有 |
| 月份 | 1 月 54 组，6 月 44 组 | 能 |
| 卷别 | card.region 0/98（源头写的是导入说明，显示时被滤掉）；paperName 有 9 种写法 | 只能从 paperId 归一；2025、2026 浙江卷名不含「浙江」 |
| 题型 | 阅读 35、听力 18、写作 18（应用文 9、续写 9）、完形 9、语填 9、七选五 9 | 能，按 title 细分 |
| 篇位 | A/B/C 各 9，D 有 8 | 能 |
| 体裁 | 80/98（听力没有）：说明 29、记叙 26、应用 14、议论 6、新闻 5 | 能；完形 9 篇全是记叙，不起区分作用 |
| 主题 | 卡片 80/98；子主题实际只用到 49 个；听力只有片段级主题 | 能 |
| 词数 | 71/98 有正数（应用文为 0，听力为空） | 只能用于阅读、七选五、完形、语填、续写 |
| 小题数 | 写作组为 0；完形 15 空（2020 浙江为 20）；阅读 3 或 4 题 | 能，但写作不能 |
| 简介 | 55/98 是真简介；其余 43 组等于 slot 代号（18 组听力、18 组写作、2020-i 的 7 组） | 2020-i 只能靠主题和英文原文 |
| 难度 | 98/98 都是 medium，小题 aiDifficultyScore 和 teacherDifficulty 都是 0/585 | 不能 |
| 来源类型 | 98/98 都是 real_exam | 不能（没有模拟题） |
| 解析 | explanation 0/585 | 不能 |
| 考点 | 语填 90 空、七选五 45 空、完形 140 空、阅读 130 题有画像；应用文 9/9 有 form/function；续写 9/9 有情境和冲突 | 能，但现有本地搜索没用上 |

## 词典需要的别名（别名 → 规范值）

来源说明：「代码」= 现有 `conciergeSearch.ts` 的 GROUP_TYPE_PATTERNS 和 REGION_PATTERNS、`groupTypeLabel`、各考点中文对照表（读码）；「查询」= 本查询集用到的说法；「推断」= 教师常用说法，库里和代码里都没有出处。

| 类别 | 别名 | 规范值 | 来源 |
|---|---|---|---|
| 题型 | 完形、完形填空、完型、完型填空 | cloze | 代码 + 查询（完型是错字） |
| 题型 | 七选五、7选5、七选5、阅读七选五、阅读还原 | seven-choices | 代码 + 查询；阅读还原是推断 |
| 题型 | 语法填空、语填 | grammar-fill | 代码（语法填空）+ 查询（语填） |
| 题型 | 读后续写、续写、大作文 | writing.continuation | 代码（读后续写、续写）；大作文是推断 |
| 题型 | 应用文、应用文写作、小作文、书面表达、…信（邀请信、感谢信等） | writing.application | 代码 + 查询；书面表达是推断 |
| 题型 | 作文、写作 | writing（父级）：两篇都给，应用文在前、读后续写在后 | 代码（groupTypeLabel 写作）；给法 Owner 已定（g04） |
| 题型 | 阅读、阅读理解、Reading | reading | 代码 |
| 题型 | 听力、听力理解 | listening | 代码 |
| 题型 | 短对话、听力第一节 | listening.short-dialogue | 查询 |
| 题型 | 长对话、听力第二节、（独白） | listening.long-form | 查询；独白无法单独筛 |
| 题型 | 短文改错、改错 | （库里没有） | 查询 |
| 篇位 | A篇、阅读A、Reading A、Passage A、第一篇 | slot A（B–D 同理） | 代码 + 查询；注意代码的 `\b` 正则匹配不上 `reading.c` |
| 卷别 | 新课标Ⅰ、新课标一卷、新课标1、新课标I、全国一卷、全国Ⅰ卷、全国新课标Ⅰ、新高考Ⅰ、新高考一卷、新一卷、一卷、卷一、I卷 | 新课标Ⅰ | 代码（新课标）+ 工单 + 查询 |
| 卷别 | 2020 + 全国一卷、全国Ⅰ卷 | 新课标Ⅰ（即 2020 新高考Ⅰ卷），另提示「旧全国Ⅰ卷库里没有」 | Owner 已定（g03）：2020 年旧全国Ⅰ卷是另一套卷，库里没有 |
| 卷别 | 2020 + 山东卷 | 新课标Ⅰ（只在 2020 年成立） | 推断（导入说明写「2020山东」） |
| 卷别 | 新课标Ⅱ、新课标二卷、新二卷、全国二卷、全国Ⅱ卷、新高考Ⅱ、二卷、II卷 | 新课标Ⅱ | 代码 + 查询 |
| 卷别 | 浙江、浙江卷、1月卷、浙江1月、浙江首考、1月选考 | 浙江 | 代码（浙江；steward 提示词里有浙江卷、1月卷）+ 查询；首考、选考是推断 |
| 卷别 | 2025 + 浙江 | 浙江（只给 1 月卷），另提示 6 月浙江考生用的是新课标Ⅰ | Owner 已定（g10）；「6 月浙江用新课标Ⅰ」是 Owner 认可的推断，库里没有存 |
| 卷别 | 八省联考、八省、2021适应性考试 | 八省联考 | 查询；适应性考试是推断 |
| 卷别（库里没有，要认识才能明说没有） | 九省联考、全国甲卷、全国乙卷、全国丙卷、北京卷、天津卷、上海卷 | 识别后报「库里没有」 | 代码（甲乙丙卷、九省联考）+ 查询 |
| 年份 | 23年→2023；二〇二五→2025；近N年；去年；今年；A到B年；X年以后、X年以前 | year / yearRange | 工单 + 查询；相对年份以库内最新年份 2026 为准，区间里缺的年份要提示（Owner 已定） |
| 体裁 | 记叙文、记叙、故事 | 记叙 | 查询；故事是推断 |
| 体裁 | 说明文、说明、科普文 | 说明 | 查询；科普文是推断 |
| 体裁 | 议论文、议论 | 议论 | 查询 |
| 体裁 | 应用文（与「阅读」同时出现时）、广告、通知 | 应用 | 查询；「应用文阅读」= 体裁应用的阅读，Owner 已定（g01） |
| 体裁 | 新闻、新闻类 | 新闻 | 查询 |
| 主题 | 环保 | 环境保护（主题群） | 工单 + steward 提示词 |
| 主题 | 太空、太空探索、宇宙 | 宇宙探索（主题群，库内 0 组） | 推断；词表 topicTaxonomy.mjs 有此组 |
| 主题 | 科技 | 科学与技术（主题群） | 查询 ⚑ |
| 主题 | 动物、植物、动植物 | 人与动植物 | 推断 |
| 主题 | 志愿者、志愿 | 志愿服务 | 查询 |
| 主题 | 家庭、亲情 | 家庭生活 | 推断 |
| 主题 | 校园 | 学校生活 | 推断 |
| 主题 | 健康 | 健康的生活方式 | 推断 |
| 主题 | 职业规划、工作、求职 | 个人职业倾向 | 查询 ⚑ |
| 主题 | 传统文化 | 文化习俗、文化渊源 | 推断 |
| 主题 | 人际关系 | 良好的人际关系 | 推断 |
| 考点（语填） | 非谓语、非谓语动词 | grammar-fill.given.verb.non-finite | 代码（grammarFillFacetRegistry）+ 工单 |
| 考点（语填） | 谓语、时态语态 | grammar-fill.given.verb.finite | 代码；时态语态是推断 |
| 考点（语填） | 定从、定语从句 | …no-hint.conjunction.relative-clause | 代码 + 查询 |
| 考点（语填） | 名词性从句、状语从句、介词、冠词、并列连词、名词的数、比较级 | 相应的 facetKey | 代码 |
| 考点（语填） | 词性转换、词形转换 | …given.conversion.* | 代码 |
| 考点（阅读） | 主旨题、主旨大意 | main-idea/* | 代码（skillLabels） |
| 考点（阅读） | 标题题、最佳标题 | main-idea/best-title | 代码（标题归纳） |
| 考点（阅读） | 写作目的、作者意图 | inference/writing-purpose | 代码 |
| 考点（阅读） | 细节题、推理题、猜词题、词义猜测、代词指代 | detail/*、inference/*、word-meaning/*、reference/* | 代码 |
| 考点（七选五） | 段首、段中、段尾、主旨句、概括句、承启句、衔接句、指代衔接、逻辑词衔接 | seven-choices.* | 代码（sevenChoicesSurfaceAdapter） |
| 考点（完形） | 动作顺序、前后呼应、语气照应、结合语境；动词、名词空 | cloze.signature.*、pos | 代码（clozeAnalysisSurfaceAdapter） |
| 写作 form | 邀请信、邮件、电子邮件、书信、演讲稿、报道、投稿 | 应用文 form（另把动作词留作剩余词） | 查询 + 数据 |
| 概念等价 | AI、人工智能、artificial intelligence；微塑料、microplastic；气候变化、climate change | 同义组 | 工单 + 查询 |
| 噪声词 | 高考、真题、题、的、关于、相关、话题、类、主题、材料 | 吃掉 | 查询 |
| 暂不支持 | 高难、难、简单、基础、中等难度 | 难度（只提示，不过滤） | 工单 |

## 老师显然会问、但数据现在答不了的

1. 难度（高难、简单、中档）：98 组全是 medium，小题难度分 0/585。
2. 地区和省份（北京、天津、上海、某省用哪套卷）：card.region 全空，只能从 9 个 paperId 推。2025 年 6 月浙江、山东等省用的是哪套卷，库里没记；g10 的提示用的是 Owner 认可的推断。
3. 模拟题、月考、联考、校本卷：来源类型全是真题。
4. 2022、2024 年，以及全国甲卷、乙卷、旧全国Ⅰ卷等。
5. 带解析或带范文的题：explanation 0/585；写作范文是否已导入，卡片上看不出来。
6. 写作的词数和小题数：应用文词数为 0，写作组题数为 0，所以「80 词的应用文」答不了。
7. 听力：组级没有体裁、词数、主题和简介；独白和对话只能在片段级区分；没有音频时长和语速。
8. 2020-i 卷 7 组没有中文简介，只能靠主题标签和英文原文。
9. 主题词表里有、库里 0 组的主题，例如宇宙探索、传统节日、非物质文化遗产、网络安全：词典要认识它们才能明说「库里没有」。
10. 年级、教材单元（如人教版必修一 Unit 3）、课标词汇、超纲词、蓝思值、长难句、考频、得分率：都没有字段。
11. 「一篇阅读里有几道主旨题」这种按小题考点计数：数据有（阅读 130 题有画像），现有本地搜索没读；新索引要把它放进去，b10、e04 按考点空数排序才做得到。

## 最没把握的 10 行

下面这些行的读法是推测的。Owner 已看过这些读法，没有提出异议，但老师真实的意思仍可能不同，验收时出现分歧应先回看这几行：

g06（「长」是词数多还是 D 篇）、g07（环境 落在哪一级主题）、g09（图书馆：笔试和听力怎么排）、h10（独白）、h07（职业规划 → 个人职业倾向）、f08（太空探索 → 宇宙探索）、e07（大作文 = 续写）、e09（2020 山东卷 = 新课标Ⅰ）、b06（科技 → 科学与技术）、g08（新闻报道：写作任务还是新闻体裁）。

v1 里的 g03、g10、c01 已由 Owner 定下，移出本表。

## Owner 已定（2026-12-03）

1. 「2020 全国一卷」：给出 2020 新高考Ⅰ卷的题组，同时提示「旧全国Ⅰ卷库里没有」（g03）。
2. 「2025 浙江」：只给 1 月卷，并提示 6 月浙江考生用的是新课标Ⅰ（g10）。「6 月浙江用新课标Ⅰ」是 Owner 认可的推断，数据里没有存。
3. 「近三年」：以库内最新年份 2026 为准，即 2024–2026；结果要提示「2024 年库里没有」（c02、h09）。
4. 「N 词左右」：±10%，按与 N 的距离排（c01）。
5. 多组结果的默认顺序：年份新的在前；同一套卷内按试卷顺序（听力短对话、听力长对话、阅读 A–D、七选五、完形、语法填空、应用文、读后续写）；同一年的不同卷按 paperId 升序。明确的排序（词数、与 N 的距离、考点空数）优先。
6. 线上这 9 套卷目前只对管理账号可见，是有意的；查询集按 owner 视角做，没有问题。
7. 「非谓语动词 语法填空」这类「语法考点 + 语法填空」的查询：按该考点的空数从多到少排，同数再按默认顺序（b10、e04）。这一步比工单原来的「过滤加年份排序」多走了一步。
8. 「作文」两篇都给，应用文在前、读后续写在后（g04）；「应用文阅读」指体裁为应用的阅读，即 A 篇那类（g01）。


## 附：逐组清单


id 省略前缀 `group:paper-gaokao-`。卷别为建索引时从 paperId 归一的值。词数 0/空 = 无数据。主题只列子主题（主题群/子主题）。听力的主题来自片段级 listening-materials，用 `听:` 标出。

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
