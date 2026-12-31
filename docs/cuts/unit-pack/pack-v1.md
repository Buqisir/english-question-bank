# 单元包文件格式 v1（unit-pack-v1）与预制流水线

规格：[单元包规格](https://claude.ai/artifact/EP29cVopCvSpShFxQKG2G6)（Owner 2026-12-10 13:11 PT 同意，六件事按建议定）。
本文件是流水线（线程「做单元包预制流水线」）和单元页、一键出纸两个实现线程之间的约定。字段只加不改。

## 流水线

| 步 | 命令 | 产出 |
| --- | --- | --- |
| 1 | `node scripts/unit-pack/build.mjs --index <otter.sqlite> --out <目录> --book b1 --adapt-tasks a.jsonl --gloss-tasks g.jsonl` | 每单元一份草稿包 + 改编任务 + 加注释义任务 |
| 2 | 模型按 `prompts/unit-pack-gloss-v1.md` 写 glosses.jsonl，按 `prompts/unit-pack-adapt-v1.md` 写 adapt-out.jsonl | 预制时调模型，运行时不调 |
| 3 | `node scripts/unit-pack/adapt.mjs check --tasks a.jsonl --adapted adapt-out.jsonl --out checked.jsonl --blind blind.jsonl` | 改编机器检查 1–4、6、8，通过的出盲填任务 |
| 4 | 两个模型（Haiku、Sonnet）各按 `prompts/unit-pack-blind-v1.md` 盲填（只给首字母）；较强模型按 `prompts/unit-pack-judge-v1.md` 判原意和地道（check 加 `--judge-tasks` 出任务） | 检查 5、7 |
| 5 | `node scripts/unit-pack/adapt.mjs grade --checked checked.jsonl --answers h.jsonl --model haiku --answers2 s.jsonl --model2 sonnet --judge judge.jsonl --judge-model opus [--human human-review.jsonl] --out adapted.jsonl` | 全部检查都过、没被人工否掉的改编句 |
| 6 | 第 1 步加 `--glosses glosses.jsonl --adapted adapted.jsonl [--topic-catalog t.json]` 再跑 | 最终单元包 |

- 出现索引只读打开（`otter.sqlite`，獭獭词典第 1 期）。句子来源层级 `--sentence-source`：`gaokao`（只用高考真题）或 `gaokao-then-mock`（默认，Owner 12-10 19:20 PT 定「真题优先、模拟卷补」；某词真题可用句不足 2 句时用模拟卷句补进语境，`source.tier` 写 `mock`，页面要标来源；改编、A/B/C 统计和改编候选仍只用真题句，模拟卷句另计 `corpus.mock`）。标题含月考/联考/模拟等的卷一律按模拟卷算；默认只用公开卷（`--audience public`），`staff` 连软发布卷一起算。
- 教材分单元词表不在仓库里（公开仓库，教材版权；Owner 12-10 19:24 PT 定）：放服务器数据目录或 /mnt/project-files/unit-learning/data/pep-2019-units-v1.json，用环境变量 `EQB_UNIT_PACK_TEXTBOOK` 指过去，没设直接报错。verify 用手写夹具 test-fixtures/unit-pack/textbook-fixture-v1.json。
- 生产派生的数据（单元包、加注结果、译文、话题目录）只放 /mnt/project-files 和服务器数据目录，不进 git。
- 话题目录：`scripts/unit-pack/topic-catalog.mjs --db <question-bank.sqlite>` 只读导出题组的课标话题标签。生产库上跑要先问 Owner。
- 数据：教材 36 个单元词表和标题语法（pep-2019-units-v1.json，不在仓库里，见上）；`data/vocabulary/unit-pack/`：单元→课标话题（pep-2019-unit-topics-v1.json）、单元语法→语法单空考点路线（pep-2019-unit-grammar-v1.json）。两张都是模型初稿，Fable 线程逐行审；话题表 12-10 已 reviewed，语法表等语态筛选进 main 后改 reviewed、可推断词缀表（inferable-affixes-v1.json）。
- 校验：`node scripts/verify-unit-pack.mjs`。

## 已学词口径（代码 `scripts/unit-pack/lib.mjs` knownAt / analyzeSentence）

已学 = 词条带 yiwuLists 的义务教育词 + 课标专项表词形 + 按教材顺序到本单元为止的全部单元词（含白体词、短语词条）。
一个词的状态：`known` 已学（含屈折形、缩写、带数字的词）、`glossed` 原卷自带中文括号注、`proper` 专名（句中大写或连着两个大写词）、
`inferable` 已学词加 -ly/-ness/-ful/-less/un-/-er/-tion（只提示，不算超进度）、`beyond` 超进度。后面单元才学的短语算一个超进度项。
超进度 0 个 = A，1–2 个 = B（加注），3 个以上 = C。交改编的：没有 A、B 句的词，或 A、B 句少于 2 句且真题出现 10 次以上的词。
改编检查（Fable 验收 12-10 加第 6、7、8 条）：1 全句已学；2 目标词和紧挨的词不动；3 只改超进度词前后两个词以内；4 原句和出处保留；5 两模型只看首字母盲填都对；6 改动片段 ≤ 3 处、改动词 ≤ 全句三成；7 较强模型判原意保持且地道；8 引号里的直接引语一个字不改（checks.quoteKept）。
一句话命中本单元短语词条时只归短语，不归主词；目标词正好落在词典任一固定短语里（advance 在 in advance 里）也不算主词的语境。短文改错题组（故意设错的病句）一句不取。不成句的片段（冒号后的清单、广告信息条、标题、分号并列的名词短语）先由 `lib.fragmentReason` 找候选，人审后记进 fragments-reviewed.jsonl（放 /mnt/project-files，不进 git），build / refine 用 `--fragments` 去掉 drop 的。义务教育专项表里的数词、月份、星期、民族词的复数（seconds、hundreds）算已学。按卷名滤掉被标成真题的月考、模拟卷。去掉句首列表符号；两句粘连（meal.This）时只取目标词那句。

## 文件

每单元一份 `<unitKey>.json`（unitKey 如 `b1-welcome`、`b1-u1`、`s4-u5`）。偏移一律是**句内 code point**。

- `visibility`：`staff` 或 `public`，整包可见范围。现在生产卷全是软发布，包按 staff 建、只给 staff 看；硬发布后按 public 重建，不把软发布卷的句子露给普通会员（Fable 验收 12-10）。
- `schema` `unit-pack-v1`、`ruleVersion`、`edition` `pep-2019`（教材版本字段，以后加别的版本）
- `unit`：`{unitKey, bookKey, book, unit, order, title, structure}`
- `built`：`{at, audience, tiers, sentenceSource, index: {matcherVersion, generation, papers, asOf}, latestGaokaoYear, mappings}`。题库进新卷后按 index 版本重算。
- `summary`：词数、有 A 句的词、最好只有 B 的词、要改编的词、改编通过的词、没有可用句的词、真题未考的词、各级句数、挖空题数、听力句数。
- `words[]`（已按高考价值排序：词条全库真题次数降序）：
  - `key`、`entryId`（可为 null：词典未收的白体词）、`headword`、`isPhrase`、`bold`（黑体课标词）、`textbookGloss`、`textbookItems[]`（挂在这个词条下的教材项）
  - `freq`：`{gaokao, mock, polysemous, topSenseId, senses: [{senseId, pos, glossZh, gaokao, share}]}`，全库统计取自词条（未收词条为 null）
  - `corpus`：本次语料里的 `{sentences, papers, recent5, A, B, C, rejected}`
  - `untested`：真题没考过 → 只显示教材释义，不造句（Owner 定）
  - `contexts[]`（语境句，1–3 句，常考义项各至少一句）：`{sid, text, level: A|B|adapted, words, target: {surface, start, end}, senseId,
    notes: [{surface, start, end, glossZh, pos, entryId, senseId, source}], hints: [{surface, start, end, base, affix}], glossedInSource: [], source, alsoIn}`；
    `source` = `{paperId, versionName, title, shortTitle, year, tier, visibility, groupId, groupType, paragraphId, sentence, blockHash}`（点出处跳原卷那一句用）。
    改编句另有 `label: "改编"`、`original: {text, sid}`、`checks`（全部检查结果）、`models`。打印件照样印「改编」和原出处。
  - `exercises`：`blank[]`（原句挖空：单词 `{sid, answer, firstLetter}`；短语挖掉整个短语 `{sid, answer, firstLetters, phrase: true}`，sid 指向本词 contexts 或语料里的句子）、`form[]`（给原形填形式：`{sid, answer, base, formTags}`，只出动词变形）、`zh[]`（给中文写英文 `{sid, zh, zhMethod}`：annotation 来源不限；paragraph-split 来源只在目标词是名词/动词（或短语词条）且中文译文里能找到该义项释义的关键词（≥2 个汉字）时才出，宁可少出）
  - `adaptation.status`：`not-needed` / `pending`（有 C 句待改编）/ `passed` / `no-candidate`
- `listening`：`{status, items: [{entryId, headword, text, surface, link: {paper, seg, sent}, year, shortTitle}]}`，链接参数沿用听写单方案定的 paper、seg、sent
- `zh`：给中文写英文的状态（`needs-translation-data`）
- `grammar`：`{coverage: direct|partial|none, displayAs（如「相关考点」，有值时作小标题）, targets: [{facetKey, routes|null, voice?, tense?}], why, api, message}`。题在运行时从 `/api/grammar-single-blank/items?facet=&route=&voice=&tense=` 取（voice/tense 只对谓语动词的空有效；被动语态单元用 voice=passive），coverage none 显示 message。
- `topics`：`{labels, why, picks}`。labels 第一个是主标签。picks 每类（reading、clozeOrSeven、listening）为 `{status: ok|none|needs-labels, items}`，items 最多 3 篇，每篇带 `role: main|alt`、`hitsPrimary`、`overlap`、`beyondWords`；排序 = 是否命中主标签 → 命中标签数 → 真题优先 → 年份新 → 超进度词少；命中不了主标签的只能是 alt。听力题组目前没有话题标签，status 为 `needs-labels`，页面不显示这一类。没有话题目录时 `status: needs-topic-catalog`。
- 出处短标题 `shortTitle` 统一「年份 + 卷名」，卷名按卷面原名（新高考 / 新课标不互改），如 `2021 新高考 I 卷`、`2024 新课标 II 卷`、`2023 全国甲卷`、`2024 浙江 1 月`。已建好的包可用 `scripts/unit-pack/refine-packs.mjs --packs <dir>` 事后改标题、筛 zh 题、按新规则重排已有候选（不重新找候选）。

`contexts[].notes[].source`：`sense`（索引判过的义项）、`model-sense`（模型按语境选的义项）、`model`（模型写的短释义）、`first-sense` / `ecdict`（机器兜底，验收时重点看）。

## 预制顺序（12-10 第三轮）

build（服务器只读）→ 模型补加注 → `apply-glosses.mjs`（按原偏移对键）→ `refine-packs.mjs --fragments …` 放最后（标题、给中文写英文筛选、话题重排、标点和「Paragraph N:」前缀规范化并重算偏移、专项表复数去注、删短语内和片段句、改编句进 exercises.blank）。refine 可重复跑，结果不变。

通过检查的改编句也出挖空题：`exercises.blank[]` 里带 `label: "改编"` 和 `original`（Owner 12-10 13:11 PT：改编句进打印件并印「改编」）。
