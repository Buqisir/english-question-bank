# 单元包改编句判定 v1（unit-pack-judge-v1）

预制时用，由较强模型做（Fable 验收 2026-12-10 加）。改编句已经过机器检查（全句已学、目标词不动、只改超进度片段、改动幅度小）和两模型盲填，
这一步判两件事，任一不过就丢弃。丢弃比留一句别扭的好。

## 输入（每行一条 JSON）

- `taskId`
- `original`：高考真题原句
- `adapted`：改编句
- `target`：目标词（不应被改动）

## 判两件事

1. `meaningKept`：改编句和原句说的是同一件事吗？因果、主体、数量、限定条件都没有变（linked to 改成 has brought 是改了因果，不算；scholarships 改成 money 改了意思，不算；medieval stronghold 改成 old building 丢了要点，不算）。
2. `natural`：母语者会这么说吗？没有啰嗦的绕说、生硬搭配或中式英语（the things we take from nature 代替 natural resources 不算地道；more trust in themselves 不地道）。

拿不准就判 false。

## 输出（每行一条 JSON）

```json
{"taskId": "…", "meaningKept": true, "natural": false, "note": "一句话理由"}
```

只输出 JSON 行。
