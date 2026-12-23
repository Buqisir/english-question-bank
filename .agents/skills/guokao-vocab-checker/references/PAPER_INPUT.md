# 整卷输入与审计

用于完整试卷或带题目的单篇材料。保存学生可见文字，保留题组边界，不能包含答案解析。不要把JSON对象用 `str()` 当正文。

## 输入

```json
{
  "paper_id": "source-name",
  "groups": [
    {
      "id": "reading-a",
      "passage": "正文、标题及本篇中文注释",
      "questions": [
        {"id": "21", "stem": "题干", "options": ["选项A", "选项B", "选项C", "选项D"]}
      ]
    },
    {
      "id": "gap-filling",
      "passage": "七选五正文",
      "option_bank": ["选项A", "选项B"]
    },
    {"id": "writing", "passage": "学生可见写作要求、原文和续写首句"}
  ]
}
```

不凭字母标题自动拆卷：由agent对照原文件确定题组、题号和选项。完形/语法填空以同一篇为一个题组；听力只有题面时只检查题面。空题组、重复ID会报错。

已有 `paper-asset-v1` 可直接作为输入，适配器只沿学生可见字段和显式引用提取，不读取答案解析。任何源文件适配都须对照原文确认内容齐全，不能仅依据JSON有效而宣布整卷覆盖。

资产题组标题和可见标题/说明/答题区标签也会检测。续写首句在任务数据与版面说明中重复时只计一次。`supplemental_texts` 可提供题组外文字：每项包含唯一 `id` 和 `text`，作为互相隔离的说明单元；不能借此向正文传播解释。

```bash
python3 scripts/check_paper.py --input paper.json --output screening.json
```

这是单个3000口径的筛查。默认的颜色对照报告使用同一个 `paper.json` 再运行3100，并分别完成下述AI审计和定稿：

```bash
python3 scripts/check_paper.py --input paper.json --profile 3000 --output screening-3000.json
python3 scripts/check_paper.py --input paper.json --profile 3100 --output screening-3100.json
python3 scripts/finalize_review.py --screening screening-3000.json --audit audit-3000.json --output final-3000.json --no-advisory-history
python3 scripts/finalize_review.py --screening screening-3100.json --audit audit-3100.json --output final-3100.json --no-advisory-history
```

AI按 `CLASSIFICATION.md` 合并报告颜色，检查两份定稿的 `paper_id`、顶层 `material_hash`、单元ID、角色和原文哈希一致；不能将不同输入的结果配对。profile、各自审计及教师事件保持独立；未审3100时不能宣称已经区分绿色。原有定稿中的超纲计数仍是各自profile的计数，合并报告另列绿色、黄色、红色和待确认数量，不能直接把3000超纲数当成红色数。当前没有自动合并着色命令，报告合并由AI完成。

每个正文、题干和选项成为独立 `unit`，都有稳定ID和本轮 `material_hash`。正文的注释和释义可支持同题组其他单元；选项里的释义不反向解释正文或其他选项；不同题组不共享释义。相同词在不同单元可以有不同结论，不得全卷按词名合并后放行。

## AI审计

先通读原文，再逐单元核查筛查结果。对每一单元明确记录已审原始OOV、已审非平凡脚本放行，以及所有候选的决定。

```json
{
  "profile": "3000",
  "material_hash": "screening.json顶层值",
  "screening_sha256": "整个筛查JSON的规范化内容哈希",
  "units": [
    {
      "id": "reading-a/passage",
      "reviewed_oov_words": ["未命中的词，全部覆盖"],
      "reviewed_allowed_words": ["非平凡放行词，全部覆盖"],
      "decisions": [
        {"target": "C1", "outcome": "allow_current", "reason": "真实合成关系及各成分依据"}
      ]
    }
  ]
}
```

非平凡放行是 `script_allowed_words` 中排除 `curriculum`、`supplement`、`contraction`、`evolved_allowed` 后的词；`approved_derivation` 只表示批准词缀规则的本次自动应用，仍须审查是否假切分。构词路由器放行的词带 `formation_kind`/`formation_path`/`formation_sources`，审查依据就在这些字段里——`[source untrusted]` 只出现在候选中，脚本放行项的每条边都经已核实词源证实。用当前单元的词名填写，不能漏掉或添加未出现的词。没有发现的单元也保留，两个覆盖列表和decisions可为空。复制覆盖列表只是记录，不替代逐项核查。

通过导入 `finalize_review.screening_hash(screening)` 计算 `screening_sha256`。该字段绑定完整筛查结果，材料、词库或规则改变后必须重新筛查和审计。`S/F/D/C/A/P` 仅是单元内候选ID，不能跨单元复用；`F` 是构词路由器给出的构词候选，附 `formation_kind` 与建议路径 `formation_path`/`suggested_path`；`D`、`C` 仍为非路由器遗留的派生/合成渠道。

原始OOV无需重复声明“不放行”，但必须列在 `reviewed_oov_words` 中并真实审过。需要改判时用 `OOV:<word>`；每个候选都必须显式决定。`ALLOW:<word>` 只能追回真实错误，不得因词义陌生或想象中的另一种拆分推翻规则。

`ALLOW:<word>` + `allow_current` 可纠正非平凡放行的错误理由，同时保留允许结论。确认源错误时 outcome 用 `source_issue`，额外填写 `source_issue_type`（`source_punctuation_seam`、`source_token_fusion`、`source_token_split`、`source_spelling` 四选一）；可填 `suggested_correction`，但不修改输入。原文证据与核对过程写进 reason。定稿的 `source_issue_items` 和超纲清单独立。

整卷定稿不会追加AI建议历史或教师事件。完成后保留每个unit及其结果，按题组汇总向用户展示，不能把某处的放行结论套到全卷。

## 同一单元内的混合用途

筛查和定稿按单元、词形聚合。一个词在同一正文中既作普通词又出现在机构全名中时，AI合并颜色报告须回到原文逐处区分，记录着色和豁免的次数及位置；不要为一个专名用例放行全部同形词。聚合JSON的计数不是逐处颜色计数，也不是已完成原卷高亮的证据。
