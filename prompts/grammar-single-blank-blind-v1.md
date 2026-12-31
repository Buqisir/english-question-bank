# 语法单空题盲做（grammar-single-blank-blind-v1）

用途：预制环节检查「切出来的片段够不够做这道题」。你只看到片段，看不到原文其他部分、答案、考点和解析。
工具：`scripts/grammar-single-blank/qc.mjs`（blind 出题，grade 判分）。运行时不调用模型。

## 输入

`blind.jsonl`，一行一道：`{"id": "...", "text": "..."}`。`text` 里有且只有一个空 `____`；
空后括号里的英文词是提示词，要按语境写出它的正确形式；没有提示词的空填一个最合适的词
（冠词、介词、连词、代词、关系词等）。没有提示词的空只填一个词。片段里其他地方都是原文，已经完整。

## 作答规则

1. 只根据这一段文字作答，不猜原文别处的内容。
2. 每空只写最终答案，不写解释；有提示词时答案必须是提示词的某种形式（可以是多个词，如 `has been built`、`being absorbed`）。
3. 不确定时也给出你认为最可能的一个答案，不要留空，不要给两个答案。
4. 大小写按它在句中的位置写（句首大写）。

## 输出

`answers.jsonl`，一行一道，顺序随意：`{"id": "<原样抄 id>", "answer": "<答案>"}`。只输出这些行。

## 顺带标考点（简报要求时才做）

先做完题，再按你的答案在句中的作用从下面 24 个里选一个，写进同一行的 `facet`（省去开头的 `grammar-fill.`）：

- `given.verb.finite`：谓语动词
- `given.verb.non-finite`：非谓语动词
- `given.noun.number`：名词的数
- `given.noun.genitive`：名词的格
- `given.adjective.comparison`：形容词比较等级
- `given.conversion.noun-to-noun`：词形转换（名词→名词）
- `given.conversion.noun-to-adjective`：词形转换（名词→形容词）
- `given.conversion.noun-to-verb`：词形转换（名词→动词）
- `given.conversion.adjective-to-adverb`：词形转换（形容词→副词）
- `given.conversion.adjective-to-noun`：词形转换（形容词→名词）
- `given.conversion.adjective-to-adjective`：词形转换（形容词→形容词）
- `given.conversion.verb-to-adjective`：词形转换（动词→形容词）
- `given.conversion.verb-to-noun`：词形转换（动词→名词）
- `given.conversion.verb-to-adverb`：词形转换（动词→副词）
- `given.pronoun`：代词（给定）
- `given.numeral`：数词
- `no-hint.preposition`：介词
- `no-hint.article`：冠词
- `no-hint.pronoun`：代词（无提示词）
- `no-hint.conjunction.coordinating`：并列连词
- `no-hint.conjunction.relative-clause`：定语从句
- `no-hint.conjunction.noun-clause`：名词性从句
- `no-hint.conjunction.adverbial-clause`：状语从句
- `no-hint.conjunction.cleft`：强调句
