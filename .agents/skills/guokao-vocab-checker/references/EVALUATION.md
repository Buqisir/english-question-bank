# 压力测试与日常可用性

## 当前验收范围（2026-10-02 Owner口径）

目标是检测完整试卷的超纲词；真实构词成立即可，不测熟词生义和短语难度。优先验证检测和审查流程，不建设新展示界面。

2026-10-03补充：报告默认对照3000与3100，按 `CLASSIFICATION.md` 区分无色／绿／黄／红；中文注释和猜词目标无色。仅报告政策调整时，定向验证重叠词无色、仅3100覆盖绿色、构词继承、定义黄色、语境豁免和跨篇隔离即可；涉及检测算法的修改仍走下面的完整验收路径。原3000压测结论不自动证明新的双词库合并报告通过。

当前可靠现代词族允许词形变化和双向覆盖，按词典证据核定，不再以反向查词或非透明词义为否决理由。3000与3100共用判定政策，只隔离词库和教师记录。独立验证须分别完成两套审计，并检查同一材料的合并颜色；旧版的单一口径报告只作历史证据。

日常维护依次验证：

1. 单元测试与70个已知对抗案例；必须包含跨篇注释隔离、选项释义不反向放行、假定义线索、猜词目标作用域、完整单元审计与profile隔离。修改预期必须说明判定政策变化，不能只为测试变绿。2026-10-08起对抗套件按 Owner 决定只在提交前跑一次（`python3 scripts/run_adversarial.py`），不要求每次迭代都跑；日常迭代以单元测试为主。
2. 旧80篇、红队32篇和已烧毁两批阅读回归。它们只用于检测退步，不能重新宣称盲测。
3. 实际整卷覆盖检查：所有学生可见题组、题干、选项均进入 `check_paper.py`；核对输入适配，没有遗漏才算覆盖。输出扫描数量不是准确率。
4. 使用当前skill对真实完整试卷做两份独立AI审查。审查者只收到相同原文、skill和必要源信息，不读取另一份审查、预期答案或开发者结论；分别在skill外输出筛查、逐单元审计和定稿。负责人核对分歧并修复可复现问题。修复影响分类时重跑相关回归，再用未参与修复的新材料复核。

使用skill-creator的独立前向测试方式验证实际工作流；评估代理只读skill与原卷，各用独立输出目录，不能写教师事件、词库或其他任务文件。输入适配有实质缺陷时先修复再继续，不将缺文误称为算法通过。

可以报告：通过的测试、实测卷数/题组数、已解决缺陷、未裁决项和实际适用范围。没有独立教师标签时，不报告教师金标准准确率、零漏报保证或旧封存通过。独立AI一致不等于人工金标准。

旧试卷存放路径已迁移；在原manifest根目录不存在时，通过 `GUOKAO_PAPER_ASSET_ROOT` 指向现有paper-assets目录。每个文件仍校验原始SHA，不改写封存清单，也不按同名文件跳过哈希检查。

## 历史第二轮教师金标准方案

以下保留2026-08方案，供明确恢复该轮正式教师金标准验收时使用。它的旧结论、曝光和冻结记录不能充当当前版本证据；日常维护走上面的验收路径，不以要求教师重新标12篇作为默认使用前提。未曝光批次继续保留，不为普通回归读取。

维护分类算法、显式词库、进化事件、AI定稿契约、JSON适配或封存门禁时读取本文件。默认3000；只有用户明确要求时才评估3100分类结果。

## 证据分层

- `tests/evaluation_sources.json`：历史80篇，只作回归。
- `tests/stress_sources.json`：第一轮32篇红队、已烧毁 `blind1`、已烧毁旧 `reserve` 和未曝光 `blind2`。该清单和 v1 报告保持不动。
- `tests/stress_sources_v2.json`：第二轮封存清单。`reserve2`、`blind2`、`reserve3` 各16篇；可用 `passage_group_ids` 固定一套试卷中的部分阅读题组。
- `tests/stress_gold_assignments_v2.json`：初始 `reserve2` 6篇加 `blind2` 6篇；`reserve3` 6篇处于休眠状态，仅在对应批次烧毁后启用。
- `tests/adversarial_cases.json`：70个最小对抗案例（2026-10-08由120例去重；由 `scripts/build_adversarial_cases.py` 生成，提交前跑一次 `scripts/run_adversarial.py`）。

评测产物只保存来源、JSON Pointer、文件与文本哈希、词级发现和计数，不把完整试卷正文写进 Skill。清洁教师包必须输出到 Skill 外部。

## JSON学生可见边界

`evaluate_corpus.py` 只沿显式引用读取题组 passage、题干、选项、七选五选项库和写作学生可见材料。它排除答案、解析、来源、标签、导入元数据和未引用问题。`passage_group_ids` 只接受存在的 `reading` 题组，保留该题组在原卷中的 A—D 字母。

## 第二轮结构预检

先运行结构预检；该脚本不调用词汇检测，也不按OOV挑材料：

```bash
python3 scripts/preflight_stress_sources.py
```

完成标准：文件SHA匹配、资产为 `paper-asset-v1`、选定groupId存在且为reading、学生可见文本非空、`reserve2`/`reserve3` 与v1压力语料无篇章或文本哈希重叠、旧 `blind2` 原样继承。产物是 `reports/stress-sources-v2-preflight.json`。

## 清洁教师金标准

初始教师包固定为12篇，不带脚本或AI标记：

```bash
python3 scripts/export_teacher_gold_packet.py --output-dir <skill外目录>
```

教师为每篇完成四类标注：`unexplained_oov`、`annotated_oov`、`definition_method`、`guessing_target`。AI审查者不得读取教师标签。收到标签后，把每个槽位状态设为 `complete`，再分别冻结两个批次：

```bash
python3 scripts/stress_gate.py freeze \
  --group reserve2 \
  --labels <teacher-labels.json> \
  --assignments tests/stress_gold_assignments_v2.json

python3 scripts/stress_gate.py freeze \
  --group blind2 \
  --labels <teacher-labels.json> \
  --assignments tests/stress_gold_assignments_v2.json
```

`gold_freeze` 记录标签文件、分配清单和批次身份的SHA。没有匹配当前分配清单SHA的冻结事件，评测器会在词汇检测前拒绝曝光。冻结事件追加后不可删除或重写。

若需要 `reserve3`，先单独导出其6篇并由教师盲标：

```bash
python3 scripts/export_teacher_gold_packet.py \
  --groups reserve3 --output-dir <skill外目录>
```

## 离线教师标注页

清洁教师包同时写出 `teacher-gold-packet.json`（含学生可见正文，不含任何检测结果）。用其生成零依赖标注页：

```bash
python3 scripts/build_annotation_ui.py \
  --packet <skill外>/teacher-gold-packet.json \
  --output <skill外>/annotation.html
```

教师以 `file://` 本地打开，点选四类词并勾选「本篇完成」，导出的 `teacher-labels.json` 直接作为 `stress_gate.py freeze --labels` 输入；导入同一 JSON 可断点续标。学生可见正文和标签不得写回 Skill 目录。界面验收用 `--demo` 合成材料页，禁止用演示页冻结金标准。

## 开发回归与冻结

每次算法、词库、进化事件、AI政策或评测器发生会改变分类结果的修改后，依次完成：

1. `python3 -m unittest discover -s tests -v`；
2. `python3 scripts/build_adversarial_cases.py` 和 `python3 scripts/run_adversarial.py --output reports/stress-adversarial-v1.json`；
3. 历史80篇；
4. 已烧毁 `blind1` 与旧 `reserve`，使用 `--burned-as-regression`；
5. 第一轮32篇红队及两份互不可见AI审查的全目标覆盖校验；
6. 冻结算法、词库、进化事件、AI政策和评测器哈希：

   ```bash
   python3 scripts/capture_stress_baseline.py \
     --include-v2 \
     --label second-sealed-round-pre-reserve2
   ```

冻结基线包含 Python 版本与词典快照 SHA。

AI双审都必须覆盖全部原始OOV、全部候选和全部非平凡脚本放行。审查产物绑定筛查SHA和 `references/CLASSIFICATION.md` 的SHA；分歧进入教师边界，AI不得追加进化事件。

## 追加式封存门禁

当前 `reports/stress-gate-events.jsonl` 保留第一轮 `blind1` 与旧 `reserve` 的曝光和烧毁事件。第二轮按以下单向链执行：

1. 已冻结标签后，`reserve2` 替代失败的第一阶段；
2. `reserve2` 通过后才允许曝光旧 `blind2`；
3. `reserve2` 或 `blind2` 烧毁时，未使用的 `reserve3` 替代该阶段；
4. `reserve3` 烧毁立即停止，不再复用已见材料。

封存脚本运行示例：

```bash
python3 scripts/evaluate_corpus.py \
  --sources tests/stress_sources_v2.json \
  --groups reserve2 --unlock-blind \
  --output reports/stress-reserve2-script-v2.json
```

成功运行会自动追加 `expose`。两名AI完成独立审查并由合并器校验后，负责人只可追加：

```bash
python3 scripts/stress_gate.py record \
  --group reserve2 --action pass \
  --replacement-for blind1 \
  --artifact reports/stress-reserve2-dual-audit-v2.json \
  --reason "no algorithm defect or silent false allowance"
```

算法缺陷或静默误放行必须记 `burn`；源资产污染单独报告。任何用于修改算法的已曝光批次立即烧毁并降级为回归，不能改名后重新验收。

## 最终验收与报告

只有两个有效封存阶段都记录 `pass` 后，`build_stress_artifacts_v2.py` 才读取冻结教师标签并计算金标准：

```bash
python3 scripts/build_stress_artifacts_v2.py \
  --unit-tests <实际通过数> \
  --teacher-labels <冻结标签文件>
```

固定验收条件：

- 12篇金标准静默漏判为0；
- 最终未解释超纲词准确率不低于95%；
- 两批有效封存材料连续无算法级缺陷；
- 32篇教师边界中位数不超过每篇1个，P95不超过2个；
- 单元测试、70个对抗案例、历史80篇、两批烧毁材料和32篇红队回归通过；
- 3000/3100、教师批准/否决/撤销与调用顺序严格隔离。

v2交付为 `stress-metrics-v2.json`、`stress-failures-v2.json` 和第二轮Markdown报告。任一项未完成时结论保持 `pending`；通过也只表示3000词核心分类可进入日常使用，不代表任意PDF/OCR导题可靠或EQB颜色映射完成。
