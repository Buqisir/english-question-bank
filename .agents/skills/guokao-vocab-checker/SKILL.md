---
name: guokao-vocab-checker
description: 检测英语试卷或文章的超纲词，覆盖学生可见正文、题干和选项。对照3000与3100词库：3000覆盖无色，仅3100覆盖绿色，未解释超纲红色，英文定义黄色；中文注释和猜词目标无色。真实构词成立即可放行，不检查熟词生义或短语难度。
---

# 高考词汇超纲检测

目标是提供可以直接使用的超纲词结果。默认以 **3000·2017年版2020年修订** 为基础，同时对照 **3100·2017年版2025年修订**，在同一份报告中区分覆盖层级和颜色。只有用户明确要求单一口径时才只检查一套；单一口径结果不能冒充双色词库对照。每次报告写明实际检查的词库和材料范围。

**判定口径**：课标词、可靠屈折、真实派生/合成和有可靠词典或专门词族资料证据的现代词族可放行。词族覆盖允许词干变化和双向识别，不按历史造词先后限制；不要求能机械写成完整单词加后缀。词义不透明不构成超纲理由，不另设“学生能否猜懂”的条件。不检查熟词生义或短语含义。假切分、错误屈折、同义词及仅有远古同源的关系不能冒充现代词族。2026-10-07 起构词判定由严格构词路由器执行：只有逐边经已核实词源（WFF 同组、勘误后词族表、Owner批准对）证明的路径才自动放行；仅 MorphyNet/catvar 路径和字符串级候选一律成为AI复核项并附建议路径；无路径为原始超纲。构词证据索引为 `data/formation_index.json`（由 `scripts/build_formation_index.py` 按来源SHA-256重建）。

## 1. 取得完整且有边界的输入

检查学生可见的正文、题干、选项、七选五选项库和写作材料；排除答案、解析和来源元数据。根据材料实际内容报告覆盖范围，不用阅读A—D的结果冒充整卷。

- 整卷使用 [`references/PAPER_INPUT.md`](references/PAPER_INPUT.md) 的分题组JSON或已有 `paper-asset-v1`，运行 `scripts/check_paper.py`。不要将不同文章或选项拼成一段交给单篇检测器。
- PDF/图片先核对页码、题号和提取文本；OCR粘连、缺行、答案串入单独报告。无法取得的页面/录音必须明确列为未检查，不推测补齐。
- 单篇纯正文可通过 stdin 运行 `scripts/check.py --json`；包含题目时同样优先使用整卷入口，只有一个题组也可以。

脚本路径相对于本 `SKILL.md` 所在目录，不依赖固定的客户端安装位置。输入、完整筛查和审计文件放在当前任务输出目录，不放进可复用skill。

## 2. AI核定

读取原文、筛查结果和 [`references/CLASSIFICATION.md`](references/CLASSIFICATION.md)，做两项审查：

1. 检查非平凡脚本放行中的错误屈折、假构词、自动词族误归和OCR接缝。自动扩展词族的存在不是正确关系的证明，核实错误后须追回或纠正依据。课标精确命中不因词义陌生重审；教师既有批准不由AI撤销。
2. 审查全部原始未命中词和全部候选，确认未解释超纲、本文允许、英文定义或真正无法收束的教师边界。每个候选都要有决定。不要因“想再保险”而把能判断的词递回教师。

核查词族关系时，先按目标词和基础词检索 [`references/FAMILY_EVIDENCE.md`](references/FAMILY_EVIDENCE.md)。命中同一关系即可复用已核实的路径、来源和理由；仍须核对当前profile的独立允许基础、实际词形与原文语境。有新反证或政策冲突时重新核查；未命中则继续找证据，不因表中没有就否决。

这里的两项审查不等于日常每篇都启动两个代理。独立双审用于修改后的压力验证，见评测说明。

原始未命中默认保留超纲，改判用 `OOV:<word>`；追回脚本误放行或纠正其理由用 `ALLOW:<word>`。合法 outcome 为 `allow_current`、`unexplained_oov`、`definition_method`、`teacher_boundary`、`source_issue`。最后一项只用于核对原文后确认的拼写或提取问题，需要 `source_issue_type` 和证据，不等于放行一个新词。AI判断只作用于当前材料，不自动写教师永久记录。

## 3. 定稿并报告

整卷审计按 `PAPER_INPUT.md` 的逐单元契约填写。两套profile分别筛查、审计和定稿，再由AI按 `CLASSIFICATION.md` 的颜色规则合成一份报告；可复用已经核实的相同证据，只新增核查词库差异，不能把3100的脚本放行直接当作最终绿色。单篇审计包含当前 `profile`、`material_hash` 和 `decisions`。每套分别执行：

```bash
python3 scripts/finalize_review.py --screening screening.json --audit audit.json --output final.json --no-advisory-history
```

完成必须是 `paper_ai_audited`（整卷）或 `ai_audited`（单篇），且 `requires_ai_audit=false`；存在教师边界时明确列出，不称为全部确定。

合并报告先列红色的未解释超纲词及所在题组/正文或选项，再列绿色的仅3100覆盖词、黄色的英文定义词。中文注释和猜词题目标单列但不着色；源问题独立于超纲计数。3000覆盖词及其可靠构词保持无色，不必逐词列出。颜色不改变原有词汇身份，报告不能把语境豁免说成课标收录。只把无法裁决的少数项目列为教师待办。给出必要的判定理由；不要求用户阅读技术JSON。

## 维护与压测

- 修改算法、分题组处理、AI契约或判定政策时，读取 [`references/EVALUATION.md`](references/EVALUATION.md)。脚本回归通过不等于整套AI流程准确，历史报告也不代表当前版本通过。
- 只有教师明确要求长期批准、否决或撤销时，读取 [`references/EVOLUTION.md`](references/EVOLUTION.md)。官方词表只读，3000/3100事件隔离。
- `data/word_families_3000.json` 和 `data/word_families.json` 是独立profile；词族扩展不是“官方新增词”。`curriculum_3000.json` 保留基础来源；词频和英文词典快照只提供证据。
- `data/formation_index.json` 是可复现的构词证据索引；重建命令为 `python3 scripts/build_formation_index.py --sources <sources目录>`，会校验三个词源（MorphyNet派生/屈折 v1、WFF wff-words.xml）的SHA-256，任何来源变更都必须重新构建并记录。运行时性能层在 `data/.formation_cache/`（已 gitignore）：索引大表进 sqlite、派生小结构进 pickle，按输入指纹自动重建，首次冷构建一次性解析 JSON，之后不再全量加载。
- `data/family_link_corrections.json` 保存词典或专门词族证据支持的关系勘误，以及教师明确裁决的关系排除；两种依据分别注明。只纠正指定关系并保留原始词库，不作为教师词级黑白名单。独立课标命中、其他真实构词和本文语境依据仍可生效。
- `ai_advisory_history.jsonl` 无裁决权。`evolution_events.jsonl` 是教师决定，禁止自动追加或为通过压测而修改。
