# 语法单空题：标细类（grammar-single-blank-label-v1）

用途：预制环节，给程序算不出细类的题补一个标签。工具：`scripts/grammar-single-blank/qc.mjs`（label / labelled）。运行时不调用模型。

输入一行一道 `{"id", "kind", "text"}`，`【】` 里是这道题的答案，已经填好。按 `kind` 选一个值：

`partner`：选这个介词靠的是什么。
- `verb`：前面的动词决定（depend on、lead to、provide sb with）；动词加副词再加介词（come up with）也算。
- `adjective`：形容词决定，包括当形容词用的过去分词（famous for、be made of、interested in）。
- `noun`：前面或后面的名词和它搭配（solution to、impact on、with the help of 里的 of）。
- `pair`：成对结构（from … to …、between … and …）。
- `phrase`：整个是固定短语，拆开看不出道理（in fact、at first、on average、as well as、instead of、by hand）。
- `meaning`：没有固定搭配，靠意思选（表示时间、地点、方式、工具、原因、所属、伴随，如 in 2020、with a smile、as a teacher、by doing）。
  拿不准是搭配还是意思时：换一个动词（形容词、名词）介词照样用它，就是 `meaning`。

`joins`：表顺承的 and 连接的是什么。
- `words`：词或短语（名词、形容词、介词短语、不定式、doing 短语）。
- `predicates`：同一个主语的两个谓语。
- `clauses`：两边各有主语和谓语的两个句子或从句。

`position`：分词作定语在被修饰的名词前（`pre`）还是后（`post`）。

输出一行一道 `{"id": "<原样抄>", "value": "<上面的一个值>"}`。
