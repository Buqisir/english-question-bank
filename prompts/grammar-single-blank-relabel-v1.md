# 语法单空题：考点重判（grammar-single-blank-relabel-v1）

用途：预制环节，程序自查出有疑点的考点标签，由两个模型各自重判，不一致的给人看。运行时不调用模型。
工具：`scripts/grammar-single-blank/label-check.mjs`。

输入 `tasks.jsonl`，一行一道 `{"id", "text"}`：`【】` 里是答案，后面括号里的英文词是提示词（没有就是无提示词）。
可选的考点和判断路线在 `routes.json`：先定考点（`facetKey`），再从它的 `routes` 里选一条最贴切的路线。
按这个答案在句中的实际作用判，不要看哪条听起来像。答案和句子对不上的，照答案判，并写 `"note"`。

输出一行一道 `{"id": "<原样抄>", "facetKey": "<...>", "route": "<...>"}`。
