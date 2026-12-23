# 高考3000词检测器压力测试报告

生成时间：2026-08-24T02:20:38.721568+00:00

## 结论

当前状态：**FAIL**。验收尚未完成，不宣称可进入日常使用。本结论只覆盖3000词核心分类与3100兼容隔离；不覆盖任意PDF/OCR导题可靠性，也不代表EQB颜色映射已经完成。

## 样本与执行

- 历史回归：80篇。
- 新红队开发：32篇；封存尝试：32篇；有效封存完成：0篇。
- 对抗案例：120个。
- 上游导题保真：8组。
- 教师金标准槽位：已固定9/12篇，当前已标注0篇。

## 当前指标

- 单元测试：122项通过。
- 对抗案例：120/120。
- 红队脚本初筛：OOV 129次，AI确认 442次，可能升级教师 14次。
- 第一批修复前/后：OOV 108 → 92，AI确认 293 → 294；`medicine-combining` 从错误自动放行转为AI候选。
- 候补修复前/后：OOV 154 → 145；`dab` 的2次出现改入猜词题目标豁免。
- 双AI审查：32篇；教师边界中位数 0.0，P95 3.0。
- 双AI另识别源资产缺陷 13 项；与算法规则缺陷分开，不靠修改词汇规则掩盖。
- 导题保真：5/8组通过，9个片段存在词级差异；该项单独报告，不计入词汇算法准确率。

## 本轮规则与流程变化

- 修复显式全称缩写与小写同形课标词冲突，例如 `WHO` 不再被 `who` 吞掉。
- 修复明确定义在定义动词前发生版面换行时的漏识别，同时不合并普通换行。
- JSON适配器只沿学生可见引用提取，并覆盖阅读、七选五、完形、语法填空与写作。
- AI定稿器增加 `ALLOW:<word>` 逆向纠错，能够追回脚本误放行。
- 封存批次记录 `expose/pass/burn`，同一批次不能重复查看；候补批次可替换一次烧毁批次。
- 第一批与唯一候补均按门禁烧毁；`blind2` 未解锁，不能把已见材料重新包装成验收证据。
- 第一批门禁保留了当时“两项误放行”的原始记录；后续按固定合成政策复核，`up-and-coming` 属合法合成，真正的规则缺陷只有 `medicine-combining`。批次一经曝光和烧毁仍不得恢复为盲测。
- 修复 `Which is closest in meaning to "a dab hand"?` 这类无 `underlined` 字样的猜词题，目标短语全部保留词表外身份但不再进入超纲抓取。

## 验收项

- gold_silent_miss_zero: **PENDING**
- final_oov_precision_at_least_0_95: **PENDING**
- two_sealed_batches_without_rule_defect: **FAIL**
- teacher_workload_median_le_1_p95_le_2: **PENDING**
- adversarial_120: **PASS**
- profile_and_evolution_isolation: **PASS**

## 剩余风险

- 12篇教师金标准尚未全部完成时，静默漏判和最终准确率不能诚实出数。
- 唯一候补也发现规则缺陷并烧毁；当前缺少一批新的16篇替代材料，且缺3个替代教师金标准槽位。
- 导题保真发现的污染属于EQB上游导题问题，本任务只报告，不修改导题系统。
- 双AI分歧在教师裁决前按超纲处理，不自动写入进化词库。

## 仍需教师决定的具体词

`breathtaking`, `car-centric`, `color-coded`, `dispassionate`, `microplastic`, `microplastics`, `milligrams`, `oaks`, `outdated`, `outweighs`, `overbite`, `overturns`, `personal-narrative`, `plantsman`, `scale`, `sidelined`, `sleap`, `soundly`, `stereotype-inconsistent`, `sweetgums`, `transformative`
