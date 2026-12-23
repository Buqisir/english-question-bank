# 教师审定与自主进化

只在教师明确批准、否决、仅本文放行、撤销或查询历史时使用本流程。官方3000/3100基础词表不在此流程中修改。可靠连字符的脚本放行和高置信闭合合成词的AI当前材料放行不写事件；只有教师明确要求形成持久决定时才进入本流程。

## 1. 重新取得候选证据

用与原报告相同的文本和 profile 加 `--json` 重跑，找到教师所说的 `S/D/C/A/P` 编号。编号只在当前报告中有效，不跨文本猜测映射。

完成条件：每个待记录编号都唯一对应 `word + kind + evidence`。

## 2. 选择作用域

- `D` 合法派生：记录 `approve-derived`，只批准报告中的指定词与词根关系，并只对指定 profile 长期生效；不批准整个前后缀。
- `C` 合法合成：记录 `approve-compound` 和报告给出的合成词元及组成成分，只对指定 profile 长期生效；词元批准后覆盖其可靠屈折形式。组成成分不必各自单列于课标词表，结构是否构成合成词由教师审定。
- `A` 合法缩写或简写：记录 `approve-abbreviation` 和明确全称，只对指定 profile 长期生效。
- `D/C/A` 假链：分别记录对应的 `reject-*`；以后该词仍可因本文释义而合规。
- 教师明确批准的能产前缀：记录 `approve-prefix`，只对指定 profile 生效；所有命中保留规则事件并继续进入AI允许词审计。否决或撤销时使用 `reject-prefix` 或事件撤销。
- `S` 明确释义：记录 `approve-context`，只对规范化后的同一语境生效，同时为该 `pattern_id` 累积一次教师批准。
- `S` 不是释义：记录 `reject-context`；该模式立即退出自动晋级状态。
- `P` 专名：按当前语境人工处理，不把大小写形式永久加入官方词表。

不同作用域不得互换：一次语境释义不能升级成全局词汇允许。

词级事件不得自动升级成通用构词规则。例如批准 `malfunction` 只批准该词，不代表批准所有 `mal-` 派生。教师可以另外明确批准 `mal-` 前缀规则；更复杂的后缀、合成或屈折算法仍须先汇总多个独立案例形成提案，再明确批准并增加回归测试。

## 3. 追加审定事件

合法派生：

```bash
python3 scripts/review.py record \
  --profile 3000 --decision approve-derived \
  --word purify --root pure --reason "教师本轮确认"
```

假派生：

```bash
python3 scripts/review.py record \
  --profile 3000 --decision reject-derived \
  --word cornish --root corn --reason "教师本轮否决假链"
```

合法合成：

```bash
python3 scripts/review.py record \
  --profile 3000 --decision approve-compound \
  --word mind-blowing --parts mind blow --reason "教师本轮确认"
```

合法简写：

```bash
python3 scripts/review.py record \
  --profile 3000 --decision approve-abbreviation \
  --word app --expansion application --reason "教师本轮确认"
```

批准能产前缀：

```bash
python3 scripts/review.py record \
  --profile 3000 --decision approve-prefix \
  --affix mal --reason "教师本轮明确批准 mal- 前缀规则"
```

否决合成或简写时，分别把决定改为 `reject-compound` 或 `reject-abbreviation`，并保留相同的 `--parts` 或 `--expansion` 证据。

仅本文释义放行：

```bash
python3 scripts/review.py record \
  --profile 3000 --decision approve-context \
  --word arboreal \
  --context "报告中的完整目标句" \
  --material-hash "本轮check.py --json返回的material_hash" \
  --pattern-id relative_definition \
  --reason "教师确认从句已明确释义"
```

语义否决把 `approve-context` 改为 `reject-context`。保留脚本返回的事件 ID。

完成条件：命令中的 profile、词、词根／组成词／全称或目标句与本轮 JSON 候选完全一致；事件文件只追加一条对应记录。

## 4. 验证学习结果

用同一文本和 profile 重跑检查：

- 已批准的派生、合成或缩写出现在“自主进化·词汇放行”；
- 已批准前缀构成的词出现在“教师审定词缀规则放行”，并保留批准事件供AI审计；
- 被否决的构词关系进入未解释超纲，不再重复成为同类候选；
- 已批准语境出现在“自主进化·语境放行”；
- 被否决语境不再自动放行。

每个释义模式需要3份不同材料的教师批准且零否决才晋级为脚本信号；材料以检查报告的 `material_hash` 去重。晋级信号仍须进入每轮AI语义核验，不替代该轮教师最终裁决。任一有效否决都会使该模式降回复核层。

## 撤销与查询

```bash
python3 scripts/review.py list
python3 scripts/review.py list --history
python3 scripts/review.py revoke EVENT_ID \
  --reason "教师本轮撤销"
```

撤销同样追加事件，不覆盖旧历史。撤销后重跑原材料，确认旧决定不再生效。

## 最小证据

审定记录只保存词、profile、决定、词根／组成词／全称或释义模式、目标句哈希、目标词附近短片段、时间和理由；不保存整篇材料。出现冲突时保留历史，最新的教师明确决定生效，冲突模式降回复核。

Owner明确说明旧标准已变更并改判某词时，按本轮决定追加撤销或更正，重跑确认旧决定已失效；不能仅修改说明文字而让旧否决继续拦截。由词义不透明产生的旧否决不能作为否定真实构词的语言学证据；其他未被明确改判的历史记录不因此自动全部撤销。
