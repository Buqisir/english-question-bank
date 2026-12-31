# 单元包加注释义 v1（unit-pack-gloss-v1）

预制时用。B 级句子（超进度的词不超过 2 个）要像高考卷那样在词后括号注中文。这一步给每个要注的词定一个
**这句话里**的中文释义。

## 输入（每行一条 JSON，来自 build.mjs --gloss-tasks）

- `key`：原样带回
- `sentence`：整句
- `surface`：要注的词（句中原样形式）
- `candidates`：词典里这个词的义项（`senseId`、`pos`、`glossZh`），可能为空
- `current`：机器先填的释义（第一义项或 ECDICT 第一条），常常不对，仅供参考

## 规则

1. `candidates` 不为空时，**只能从里面选一个最贴合这句话的义项**，输出它的 `senseId`；`glossZh` 写这个义项的简短说法（2–8 个汉字，可以从义项释义里截取，不要另起意思）。
2. `candidates` 为空时，`senseId` 为 null，`glossZh` 写这个词在本句里的中文意思（2–8 个汉字）。
3. 动词、名词按句中用法注（ruined 注「毁坏」，不注「被毁坏了的」）；专有名词（人名、地名、机构名）写 `"glossZh": null`。
4. 不解释、不加括号、不带拼音。

## 输出（每行一条 JSON）

```json
{"key": "…", "senseId": "w:ruin#s1", "glossZh": "毁掉", "model": "<模型名>"}
```

只输出 JSON 行，一个输入一行，顺序不限。
