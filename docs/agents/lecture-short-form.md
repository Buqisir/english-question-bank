# 讲评短稿写法（BUB-784）

写稿人只写自己的判断和中文，程序补齐字段名、长编号、抄录的英文和坐标，再跑原来的全部检查。
`lib-lecture-short-brief.mjs` 把「通用」和本题型那一节放进写稿材料，例子由 `lecture-short.test.mjs` 真的展开，改了写法要一起改。
后面「生产写法说明」里的讲法、字数、用词和分类一律照做。那里提到的字段名按这里的对照换成短稿写法，那里要求写的编号、坐标、整句抄录和 `schemaVersion` 这类外壳一律不写。

## 通用

- 段落用 `@a`、`@b` 称呼，题目用卷面题号。不写长编号，也不写坐标。
- 引文写成 `"@b|原文"`，原文一字不差地抄，标点、大小写、空格都照原样。
  - 引文长，只写开头和结尾几个词：`"@b|It sells fresh >> two years ago."`，中间由程序补。
  - 同样的词在这一段有几处，连着旁边的词写，用方括号框住要指的：`"@b|sells [fresh] vegetables"`。
  - 找不到、有几处分不清，程序会报错，不会猜。
- `@b` 这类代号只写在规定的位置，不写进给学生看的中文。
- `overview`：50–80 字中文简介，写主题和主要事件或信息，不凑字；记叙文要写出事情的发展或转折。
- `translation`：键是段落，值是这一段的中文。按原文次序，每段都要有，标题和图注也译；几个段落（如一行表格）合译一段，键写成 `"@c @d"`。空格填好答案再译，不漏句，不加解释，不写题号。
- `sentences`：2 句真正值得讲的长难句（找不出第二句才写 1 句），优先选和答题有关又难的；答题句很简单，就选对理解全文要紧的难句，不因为长就选。
  - `at` 句子在原文的位置，有空格就连 `__44__` 一起引；`for` 相关题号，没有就不写；`zh` 这句的中文；`analysis` 先找主干，再说从句、非谓语、逻辑关系怎么接上，不只报语法名称；三四个短句，85–125 字（一个英文词算 1 字）。see、find、keep、leave、have 等接名词再接 doing 或 done 时先试：删掉它动词意思就变的是宾补，讲宾语在做什么、处于什么状态；动词意思不变、能改写成定语从句的才是定语。说 he、it、this、they 指谁时往前文找。
  - `underline` 1–3 处点出主干或关键关系的短词，从填好答案的句子里抄，不划整句。
  - `mainZh` 这句在 `translation` 里的原话，`["…"]`。`zh` 和译文里的话一字不差时不写。
  - `main` 只想指这句里的几处结构时写，`["原文一处", "原文另一处"]`，从填好答案的句子里抄；不写就是整句。
- `evidenceEn`：证明答案的原文；`evidenceZh`：这些原文在 `translation` 里的译文，从译文里抄，写成 `["…"]`。同一句译文在几段里都有时写 `"@b|译文"`。
- 选读的字段用不上就不写，不写 `null` 或空串。写错字段名会报错。

## 阅读

```json
{
  "overview": "一辆蓝色巴士每周五开进没有商店的希尔村卖新鲜蔬菜。司机罗莎·莱恩从一辆小货车做起，如今一周跑六个村子，她觉得车门口的聊天比销售额更要紧。",
  "translation": {
    "@a": "车轮上的集市",
    "@b": "每周五，一辆蓝色巴士停在希尔村外。它卖新鲜蔬菜，因为最近的商店两年前关了门。",
    "@c": "司机罗莎·莱恩起初只有一辆小货车。如今她一周跑六个村子，多数顾客已年过七十。",
    "@d": "这辆巴士赚不了多少钱，但莱恩说，车门口的聊天比销售额更重要。"
  },
  "sentences": [
    { "at": "@d|The bus does not >> than the sales.", "for": [25], "zh": "这辆巴士赚不了多少钱，但莱恩说，车门口的聊天比销售额更重要。",
      "analysis": "全句由 but 连接两个分句。后一分句的主干是 Lane says，后面接省略 that 的宾语从句，从句里 the talks 和 the sales 相比较。",
      "underline": ["but", "the talks", "matter more than"] }
  ],
  "discourse": { "summary": "先写巴士为什么来，再写司机的经历，最后写她看重什么。",
    "paragraphs": { "@a": ["标题", "点出话题"], "@b": ["巴士每周五来卖菜和它来的原因", "交代事情和起因"], "@c": ["莱恩从一辆车做到跑六个村子", "介绍人物和服务对象"], "@d": ["赚钱不多，莱恩更看重聊天", "写出她的看法"] } },
  "questions": {
    "24": {
      "profile": "detail/behavior-reason/single", "focus": "找出蓝色巴士开来希尔村的原因。", "stemZh": "蓝色巴士为什么来希尔村？",
      "locateBy": "stem", "find": "找出表示原因的 because",
      "locate": { "word": "Why", "at": "@b|It sells fresh >> two years ago.", "cue": "because", "wordZh": "为什么", "cueZh": "因为", "answerText": "sells fresh vegetables because >> closed" },
      "options": {
        "A": { "zh": "为了收旧货。", "trap": "unsupportedClaim", "why": "原文写巴士来卖菜，没提收东西。" },
        "B": { "zh": "为了给没有商店的人送蔬菜。", "evidence": [["@b|It sells fresh >> two years ago.", "最近的商店关了"]] },
        "C": { "zh": "为了给新超市做广告。", "trap": "entityMismatch", "at": ["@b|the nearest shop closed two years ago", "商店关门"], "sourceEntity": "the nearest shop", "optionEntity": "a new supermarket", "why": "原文说的是旧商店（the nearest shop）关了门，没有新超市。" },
        "D": { "zh": "为了送老人进城。", "trap": "sourceLexicalTrap", "at": ["@c|most of her customers are over seventy", "顾客年过七十"], "sourceText": "over seventy", "optionText": "the elderly", "matchType": "wordFamily", "why": "年过七十（over seventy）说的是来买菜的顾客，巴士没有送他们进城。" }
      },
      "answer": [{ "at": "@b|sells fresh vegetables", "note": "选项的「送蔬菜」（bring vegetables）就是原文的「卖新鲜蔬菜」（sells fresh vegetables），商店关门（the nearest shop closed）说明村里人没处买。" }],
      "evidenceZh": ["它卖新鲜蔬菜，因为最近的商店两年前关了门。"]
    },
    "25": {
      "profile": "inference/character-trait", "focus": "从莱恩的话推出她看重什么。", "stemZh": "关于罗莎·莱恩，我们能知道什么？",
      "locateBy": "options", "find": "带着四个选项里的事，逐个回到写莱恩的两段核对",
      "options": {
        "A": { "zh": "她有六辆巴士。", "trap": "scopeShift/overstatement", "at": ["@c|She now visits six villages a week", "一周跑六个村子"], "sourceHighlight": "six villages", "optionHighlight": "six buses", "why": "六（six）是村子的数目，车还是那一辆。" },
        "B": { "zh": "她看重和人的交流。", "evidence": [["@d|the talks at its door matter more than the sales", "聊天比销售额要紧"]] },
        "C": { "zh": "她收入很高。", "trap": "polarityReversal/factReversal", "at": ["@d|The bus does not make much money", "赚钱不多"], "sourceHighlight": "does not make much money", "optionHighlight": "a large income", "why": "原文写赚不了多少钱（does not make much money），和高收入相反。" },
        "D": { "zh": "她已经七十多岁。", "trap": "entityMismatch", "at": ["@c|most of her customers are over seventy", "顾客的年纪"], "sourceEntity": "her customers", "optionEntity": "She", "why": "年过七十的是她的顾客（her customers），原文没写莱恩的年纪。" }
      },
      "answer": [{ "at": "@d|the talks at its door matter more than the sales", "note": "选项的「看重交流」（values contact）换了原文的话：她说聊天（the talks）比销售额更重要（matter more than the sales）。" }],
      "evidenceZh": ["车门口的聊天比销售额更重要"]
    }
  }
}
```

| 短稿 | 说明里的字段 |
| --- | --- |
| `profile` | `similarityProfile`，写成 `family/subtype`；`detail` 后面加 `/single` 或 `/multiple`，`writing-method` 后面加 `/technique`。`skill.primary` 由程序按它推出 |
| `secondary` | `skill.secondary`，只能写 `"inference"`，只用于细节题和态度题 |
| `focus`、`stemZh`、`find` | `questionFocus`、`stemTranslationZh`、`locateFindZh`（没有找法时写 `""`） |
| 正确项 `evidence` | 1–3 条 `["@段落\|原文", "给人看的短标签"]`，第一条是主要依据；要合起来看两处才能答的题写两条。依据在图里写 `{ "figure": "图1", "seenZh": "图上看到什么", "lookZh": "看图的哪里" }` |
| 错项 `trap`、`why` | `primaryType` 加 `/subtype`；`explanation` 或 `relationNote`。每个错项都要写 |
| 错项 `at` | `trapEvidence` 和 `sourceQuote`，写成 `["@段落\|原文", "短标签"]`，除 `unsupportedClaim` 外都要写，还有别处写进 `alsoAt`（数组） |
| 错项其余 | `sourceEntity`、`optionEntity`、`sourceHighlight`、`optionHighlight`、`sourceText`、`matchType`、`secondaryType` 照说明写；`optionText`（只有 `sourceLexicalTrap` 必写）和 `claim` 不写就是整个选项 |
| `locate` | 题干的 `locationCue` 那一条，只在 `locateBy` 是 `stem` 时写：`word`＝`sourceText`，`at`＝`targetText`（整个定位句），`cue`＝`targetCue`，`wordZh`＝`sourceZh`，`cueZh`＝`targetCueZh`，`answerText`、`bridgeZh` 同名 |
| `answer` | 其余 1–2 条 `locationParaphrases`：`at`＝`targetText`，`note` 同名；`word`＝`sourceText`（不写就是整个正确选项），`relation`＝`relationType`（不写就是 `paraphrase`） |
| `evidenceEn` | 不写就是正确项的 `evidence`；依据全在图里时，`evidenceEn`、`evidenceZh` 都不写 |
| `discourse.paragraphs` | 每段 `["这段讲什么", "这段起什么作用"]`，约 20 字和 10 字；表格的格子不用写 |

- 选项译文准确自然，不夹带分析。
- `find`、`why`、`note`、`bridgeZh` 里指段落写 `[[@b]]`，指段里的词写 `[[@b|原文的词]]`（这里要写全，不能用 `>>`），别的地方不写这个记号。都不写第几段、第几句、首句、末句、首段、末段。
- 不用「读得通、说得通、讲得通、说不通、换了个说法、换个说法、容易误选、容易选错」这类话。

## 七选五

```json
{
  "discourse": { "summary": "先说……，再说……", "units": [
    { "at": "@a", "summary": "提出住处小也想种菜的问题", "function": "用提问引出话题" },
    { "at": "@b @c", "heading": "Start small", "summary": "从几盆好养的开始", "function": "承接提问，给出第一个办法" } ] },
  "extraOptions": {
    "C": { "target": 38, "kind": "shadow", "shadowOf": "E", "shared": ["In fact", "is often"], "text": "选项复现第 38 题空前的大园子（a big garden）。空后举阳台几盆植物的例子（A few pots on a balcony），说明小地方也能种，接不上选项说的大园子更好。" },
    "A": { "target": 38, "kind": "context", "text": "选项沿用第 38 题空后谈照料的代词（They）。但空前只有人（Many people）能对应复数，空后才提到需要照料的几盆植物（A few pots on a balcony）。" }
  },
  "questions": {
    "38": {
      "position": "paragraph-middle", "role": "cohesion", "mechanism": "logical-connector", "supporting": ["topic-field-alignment"],
      "topicClues": ["a big garden", "A few pots", "a balcony"],
      "before": "Many people think you need a big garden.", "after": "A few pots on a balcony are enough.",
      "signals": [["option", "In fact", "you need a big garden", "事实上（In fact）引出和前面想法不同的实情。"],
        ["context-after", "A few pots on a balcony", "a small space", "阳台上几盆（A few pots on a balcony）正是小地方的例子。", "topic-field-alignment"]],
      "lock": ["In fact", "A few pots"], "find": "先看空后几盆就够（A few pots），要一句说小地方也行的话，只有这句用事实上（In fact）转过来。",
      "explain": "空前是常见的误会，这句纠正它，空后举例证明。",
      "wrong": { "G": "……" },
      "matched": [["a big garden", "a small space", "大园子和小地方相对"]],
      "evidenceEn": ["A few pots on a balcony"], "evidenceZh": ["阳台上摆几盆"], "insertZh": "事实上，小地方往往更好打理。"
    }
  }
}
```

（另外还有通用的 `overview`、`translation`、`sentences`。）

| 短稿 | 说明里的字段 |
| --- | --- |
| `position`、`role`、`mechanism`、`supporting` | 四个 facet，只写最后一节，如 `paragraph-start`、`bridge`、`referential-cohesion`；`supporting` 没有就不写 |
| `heading`、`before`、`after` | `contextEvidence` 的 `headingAnchor`、`beforeQuote`、`afterQuote`。段落由程序认，只写本段原文，可以用 `>>`；空在段首 `before` 写 `""`，空在段尾 `after` 写 `""` |
| `signals` | `mechanismSignals`，每条 `[signalSide, signalText, targetText, relation]`；和主机制不同的在第五项写机制名；每空至少两条 |
| `find`、`explain`、`lock` | `find.text`、`explain`、`lock` |
| `wrong` | `distractors`（0 或 1 条），`{ "选项字母": "讲解" }`，没有就不写 |
| `matched` | `optionFit.matchedClues`，每条 `[contextSide, optionSide, relation]` |
| `insertZh` | 填进去的那句在 `translation` 里的译文，从译文里抄 |
| `extraOptions` | 两个多余选项都写；`target`、`secondary`、`shadowOf`、`shared` 没有就不写 |

- 加粗的英文由程序从 `find`、`wrong`、`text` 里认：引原文一律写进中文后面的括号里。程序认错了才另写 `quotes`（`wrong` 写成 `{ "text": …, "quotes": […] }`）。
- `topicClues` 每空 3–6 个短语，只取空前空后和小标题里同一话题的词，不取只在正确选项里出现的词，不取泛泛的常用词。
- `discourse.units` 按原文次序覆盖全文，小标题和它领的段放在一起。`summary` 写这部分讲什么；`function` 写它在文章里做什么、和前后怎么接，一句话，30 字以内，不重复 `summary`，不只写「总起段」「过渡」「举例」，不写第几段。
- 简介不谈某一空或衔接手法。

## 完形

```json
{
  "mainLine": { "theme": "要改变别人的看法，让人亲眼看到比光说更有用（show them, not tell them）。",
    "paragraphs": { "@a": "学校开屋顶菜园，多数人觉得白费功夫。", "@b": "米娅还是参加了，几周没长东西，她也泄气。" }, "emotion": "坚持→泄气→惊喜→欣慰" },
  "questions": {
    "42": {
      "pos": "adjective", "role": "main", "context": "坚持几周没有结果，这是全文的低谷，要一个负面的情绪。",
      "check": "affect", "find": "几周没长东西（For weeks nothing grew），连坚持的米娅也动摇了（even Mia）。", "dict": "灰心的",
      "wrong": {
        "A": "充满希望；几周没长东西（For weeks nothing grew）使连一开始愿意参加的米娅也失去了信心。",
        "C": "自豪；几周没长东西（For weeks nothing grew），此时还没有让她自豪的收成。",
        "D": "好奇；连米娅也动摇了（even Mia），这里强调长期没见进展带来的失望。" },
      "evidence": [["affective-cue", "context-before", "nothing grew", "几周没长东西，米娅渐渐泄气。"],
        ["collocation-partner", "context-before", "began to feel", "表示开始感到某种情绪（began to feel），后面接米娅的感受。", "began to feel discouraged"]],
      "evidenceEn": ["For weeks nothing grew"], "evidenceZh": ["几周过去，什么也没长出来"], "insertZh": "灰心"
    }
  }
}
```

（另外还有通用的 `overview`、`translation`、`sentences`。）

| 短稿 | 说明里的字段 |
| --- | --- |
| `check`、`find`、`posLabel` | `find.check`、`find.text`、`find.posLabel`（只有 `pos` 是 `"other"` 时写） |
| `dict`、`here` | `correctFit.dictMeaning`、`correctFit.meaning`（和词典义一样时不写） |
| `wrong` | `distractorGlosses`，三个错项各一句，就是 `meaning` |
| `evidence` | 每条 `[type, signalSide, signalText, relation]`，要写 `targetText` 就放第五项；每空至少一条 `collocation-partner`；引文不含空位标记 |
| `evidenceEn` | 本段的原文不用写 `@段落\|`，别的段要写 |
| `insertZh` | 答案在 `translation` 里对应的中文，从译文里抄；答案的意思融进一整个词组时，抄那个词组 |
| `mainLine` | `theme` 是一句话，`paragraphs` 每段一句，都要写 |

- 加粗的英文和每个错项的 `quote` 由程序从中文里认：引原文一律写进中文后面的括号里。程序认错了才另写：`find` 旁边加 `quotes`；`wrong` 的一项写成 `["讲解", "引的原文"]`；`theme` 同样。

## 语法填空

```json
{
  "questions": {
    "56": {
      "facet": "given.verb.non-finite", "role": "attributive", "route": "attributive-participle", "features": ["postposed", "passive-relation"],
      "reason": "空格修饰「菜园」（garden），园子是被人建起来的，所以用过去分词（built）。",
      "evidence": [["modified-word", "a garden", "被修饰的名词是「菜园」（garden），它和「建」是被动关系。"]],
      "evidenceEn": ["a garden"], "evidenceZh": ["菜园"], "insertZh": "建在"
    }
  }
}
```

（另外还有通用的 `overview`、`translation`、`sentences`。）

| 短稿 | 说明里的字段 |
| --- | --- |
| `facet` | `facetKey` 去掉开头的 `grammar-fill.` |
| `role` | 只有非谓语（`given.verb.non-finite`）写 |
| `route`、`features` | `similarityProfile` 的两项，取值照说明；没有 `features` 就不写 |
| `reason` | 同名；2–4 个短句，一般 60–80 字，一步一句 |
| `evidence` | 每条 `[type, signalText, relation]`，引文不含空位标记和提示词括号；一般两条，定职责的词和定形式的词各一条，只有一处能定时写一条 |
| `evidenceEn` | 本段的原文不用写 `@段落\|`，别的段要写；引触发词，不引空位标记 |
| `insertZh` | 答案在 `translation` 里对应的中文，从译文里抄；虚词的意思融进别的词时，抄管着它的那个词组（如 for 抄「为……做准备」那一段） |

## 写作

- 只写「五、输出」那个 JSON 里除 `taskType`、`blocked` 以外的内容，`taskCard`（读后续写还有 `reading`）、`standard`、`advanced` 直接放在最外层。范文只写一遍，程序会补 `modelAnswer` 和外壳。
- 题面不完整时不写文件，在回报里说缺什么。
- 读后续写写了 `reading.characters` 时，人物的原文依据只放在 `characters[].lines[].evidence`，`reading.questions` 里「人物」那条不带 `evidence`。
- 不加别的字段。
