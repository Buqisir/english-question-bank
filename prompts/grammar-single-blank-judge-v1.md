# 语法单空题裁决（grammar-single-blank-judge-v1）

用途：预制环节，两个模型盲做同一道单空题，一个做对、一个做错时，用较强的模型判断「做错的那个答案是否也成立」。
工具：`scripts/grammar-single-blank/qc.mjs`（judge-tasks 出题，judge 读结论）。运行时不调用模型。

## 输入

`judge.jsonl`，一行一道：`{"id", "text", "answers", "candidate"}`。
`text` 是学生会看到的片段，只有一个空 `____`，空后括号里的英文词是提示词；`answers` 是标准答案（可能有几个并列写法）；
`candidate` 是另一个模型填的、和标准答案不同的答案。

## 判断

把 `candidate` 填进空里，只看这段文字，问：它在语法上正确、语义上通顺，并且符合提示词要求（有提示词时必须是提示词的某种形式）吗？
- 成立（`valid: true`）：一个认真的高中老师批这道题，会同样给分。例：`giving` 和 `to give` 在 `began ____` 后都对；`that` 和 `which` 引导同一个非限制性以外的定语从句。
- 不成立（`valid: false`）：语法错、和片段里的线索矛盾（时态、主谓一致、先行词、固定搭配）、意思不通，或不是提示词的形式。
- 只差英美拼写（favourite/favorite）不用来问，工具已经当成同一个答案。
- 不要猜原文别处的内容；片段里看不出来的信息不能用来否定 candidate。拿不准时判 `true`，交给 Agent 复核。

## 输出

`verdicts.jsonl`，一行一道：`{"id": "<原样抄 id>", "valid": true|false, "reason": "<一句中文理由，不超过 60 字>"}`。只输出这些行。
