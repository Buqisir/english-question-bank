"""Build machine-readable metrics, failures, and the Markdown stress report."""

from __future__ import annotations

import argparse
import json
import math
import statistics
from datetime import datetime, timezone
from pathlib import Path


ROOT = Path(__file__).resolve().parent.parent
REPORTS = ROOT / "reports"


def load(path: Path, default=None):
    if not path.exists():
        return default
    return json.loads(path.read_text(encoding="utf-8"))


def p95(values: list[int]) -> float:
    if not values:
        return 0
    ordered = sorted(values)
    return float(ordered[max(0, math.ceil(0.95 * len(ordered)) - 1)])


def gate_stage_passed(stage: str, events: list[dict]) -> bool:
    direct = [item for item in events if item.get("group") == stage]
    if direct and direct[-1].get("action") == "pass":
        return True
    reserve = [
        item for item in events
        if item.get("group") == "reserve"
        and item.get("replacement_for") == stage
    ]
    return bool(reserve and reserve[-1].get("action") == "pass")


def accepted_artifact_group(stage: str, events: list[dict]) -> str | None:
    """Resolve the single accepted artifact for a sealed stage."""
    direct = [item for item in events if item.get("group") == stage]
    if direct and direct[-1].get("action") == "pass":
        return stage
    reserve = [
        item for item in events
        if item.get("group") == "reserve"
        and item.get("replacement_for") == stage
    ]
    if reserve and reserve[-1].get("action") == "pass":
        return "reserve"
    return None


def sealed_stage_status(stage: str, events: list[dict]) -> str:
    if accepted_artifact_group(stage, events) is not None:
        return "pass"
    direct = [item for item in events if item.get("group") == stage]
    replacement = [
        item for item in events
        if item.get("group") == "reserve"
        and item.get("replacement_for") == stage
    ]
    if replacement and replacement[-1].get("action") == "burn":
        return "fail"
    if direct and direct[-1].get("action") == "burn":
        reserve_consumed_elsewhere = any(
            item.get("group") == "reserve" for item in events
        )
        return "fail" if reserve_consumed_elsewhere else "pending"
    return "pending"


def gold_metrics(assignments: dict, merged: list[dict]) -> dict:
    slots = assignments.get("assignments", [])
    required = assignments.get("required_passages", len(slots))
    ready = len(slots) == required and all(
        item.get("status") == "complete"
        and isinstance(item.get("labels", {}).get("unexplained_oov"), list)
        for item in slots
    )
    if not ready:
        return {
            "status": "pending_teacher_labels",
            "labeled_passages": sum(item.get("status") == "complete" for item in slots),
            "assigned_passages": len(slots),
            "required_passages": required,
            "silent_misses": None,
            "precision": None,
        }
    passage_map = {
        (item["paper"], item["passage"]): item
        for artifact in merged
        for item in artifact.get("passages", [])
    }
    true_positive = 0
    predicted_positive = 0
    silent_misses = []
    for slot in slots:
        key = (slot["paper_id"], slot["passage"])
        if key not in passage_map:
            return {
                "status": "pending_merged_artifact",
                "labeled_passages": len(slots),
                "assigned_passages": len(slots),
                "required_passages": required,
                "silent_misses": None,
                "precision": None,
            }
        result = passage_map[key]
        gold_oov = {word.casefold() for word in slot["labels"]["unexplained_oov"]}
        predicted = {
            item["word"] for item in result.get("final_unexplained_oov_words", [])
        }
        visible_to_teacher = predicted | {
            item["word"] for item in result.get("teacher_boundary_items", [])
        }
        silent_misses.extend({"paper": key[0], "passage": key[1], "word": word}
                             for word in sorted(gold_oov - visible_to_teacher))
        true_positive += len(predicted & gold_oov)
        predicted_positive += len(predicted)
    precision = true_positive / predicted_positive if predicted_positive else 1.0
    return {
        "status": "complete",
        "labeled_passages": len(slots),
        "assigned_passages": len(slots),
        "required_passages": required,
        "silent_misses": len(silent_misses),
        "silent_miss_items": silent_misses,
        "true_positive": true_positive,
        "predicted_positive": predicted_positive,
        "precision": round(precision, 6),
    }


def build(unit_tests: int) -> tuple[dict, dict, str]:
    now = datetime.now(timezone.utc).isoformat()
    adversarial = load(REPORTS / "stress-adversarial-v1.json", {"summary": {}})
    red_script = load(REPORTS / "stress-red-team-script-v1.json", {"summary": {}})
    historical = load(REPORTS / "stress-historical-80-regression-v1.json", {"summary": {}})
    fidelity = load(REPORTS / "stress-import-fidelity-v1.json", {"summary": {}})
    baseline = load(REPORTS / "stress-baseline-v1.json", {})
    post_fix_baseline = load(REPORTS / "stress-baseline-post-reserve-fix-v1.json", {})
    blind1_script = load(REPORTS / "stress-blind1-script-v1.json", {"summary": {}})
    blind1_regression = load(
        REPORTS / "stress-blind1-regression-after-fix-v1.json", {"summary": {}}
    )
    reserve_script = load(REPORTS / "stress-reserve-script-v1.json", {"summary": {}})
    reserve_regression = load(
        REPORTS / "stress-reserve-regression-after-fix-v1.json", {"summary": {}}
    )
    registry = load(ROOT / "tests" / "stress_failure_registry.json", {"failures": []})
    assignments = load(ROOT / "tests" / "stress_gold_assignments.json", {"assignments": []})
    gate_events_path = REPORTS / "stress-gate-events.jsonl"
    gate_events = []
    if gate_events_path.exists():
        gate_events = [
            json.loads(line) for line in gate_events_path.read_text(encoding="utf-8").splitlines()
            if line.strip()
        ]
    artifact_paths = {
        "red_team": REPORTS / "stress-red-team-dual-audit-v1.json",
        "blind1": REPORTS / "stress-blind1-dual-audit-v1.json",
        "blind2": REPORTS / "stress-blind2-dual-audit-v1.json",
        "reserve": REPORTS / "stress-reserve-dual-audit-v1.json",
    }
    accepted_groups = ["red_team"] + [
        group for stage in ("blind1", "blind2")
        if (group := accepted_artifact_group(stage, gate_events)) is not None
    ]
    audited_artifacts = {
        group: artifact for group, path in artifact_paths.items()
        if (artifact := load(path)) is not None
    }
    merged = [
        artifact for group in accepted_groups
        if (artifact := audited_artifacts.get(group)) is not None
    ]
    teacher_counts = [
        item.get("counts", {}).get("teacher_boundary", 0)
        for artifact in merged for item in artifact.get("passages", [])
    ]
    gold = gold_metrics(assignments, merged)
    blind1_status = sealed_stage_status("blind1", gate_events)
    blind2_status = sealed_stage_status("blind2", gate_events)
    blind1_pass = blind1_status == "pass"
    blind2_pass = blind2_status == "pass"
    adversarial_pass = adversarial.get("summary", {}).get("failed") == 0
    workload_complete = sum(
        artifact.get("summary", {}).get("passages", 0) for artifact in merged
    ) >= 64
    workload_pass = (
        workload_complete
        and statistics.median(teacher_counts) <= 1
        and p95(teacher_counts) <= 2
    )
    acceptance = {
        "gold_silent_miss_zero": (
            "pass" if gold.get("silent_misses") == 0
            else "fail" if gold.get("silent_misses") is not None
            else "pending"
        ),
        "final_oov_precision_at_least_0_95": (
            "pass" if gold.get("precision") is not None and gold["precision"] >= 0.95
            else "fail" if gold.get("precision") is not None
            else "pending"
        ),
        "two_sealed_batches_without_rule_defect": (
            "pass" if blind1_pass and blind2_pass
            else "fail" if "fail" in {blind1_status, blind2_status}
            else "pending"
        ),
        "teacher_workload_median_le_1_p95_le_2": (
            "pass" if workload_pass else "fail" if workload_complete else "pending"
        ),
        "adversarial_70": "pass" if adversarial_pass else "fail",
        "profile_and_evolution_isolation": (
            "pass"
            if adversarial.get("summary", {}).get("categories", {})
            .get("profile_evolution", {}).get("passed") == 10
            else "fail"
        ),
    }
    overall = "pass" if all(value == "pass" for value in acceptance.values()) else (
        "fail" if any(value == "fail" for value in acceptance.values()) else "pending"
    )
    metrics = {
        "schema_version": 1,
        "generated_at": now,
        "scope": "gaokao_3000_core_classification_and_3100_isolation",
        "status": overall,
        "baseline": baseline,
        "post_failure_fix_baseline": post_fix_baseline,
        "tests": {"unit_tests_passed": unit_tests, "unit_tests_failed": 0},
        "samples": {
            "historical_regression_passages": historical.get("summary", {}).get("passages"),
            "red_team_passages": red_script.get("summary", {}).get("passages"),
            "sealed_passages_completed": sum(
                artifact.get("summary", {}).get("passages", 0)
                for artifact in merged[1:]
            ),
            "sealed_passages_attempted": sum(
                artifact.get("summary", {}).get("passages", 0)
                for group, artifact in audited_artifacts.items()
                if group != "red_team"
            ),
            "adversarial_cases": adversarial.get("summary", {}).get("total"),
            "fidelity_pairs": fidelity.get("summary", {}).get("pairs"),
            "teacher_gold_slots_assigned": len(assignments.get("assignments", [])),
            "teacher_gold_slots_required": assignments.get(
                "required_passages", len(assignments.get("assignments", []))
            ),
        },
        "script_layer": red_script.get("summary", {}),
        "repair_regressions": {
            "blind1_before": blind1_script.get("summary", {}),
            "blind1_after": blind1_regression.get("summary", {}),
            "reserve_before": reserve_script.get("summary", {}),
            "reserve_after": reserve_regression.get("summary", {}),
        },
        "dual_ai_layer": {
            "artifacts": len(merged),
            "passages": sum(
                artifact.get("summary", {}).get("passages", 0) for artifact in merged
            ),
            "teacher_boundary": sum(teacher_counts),
            "teacher_boundary_median": (
                statistics.median(teacher_counts) if teacher_counts else None
            ),
            "teacher_boundary_p95": p95(teacher_counts) if teacher_counts else None,
            "rule_defects": sum(
                artifact.get("summary", {}).get("rule_defects", 0) for artifact in merged
            ),
            "source_data_defects": sum(
                artifact.get("summary", {}).get("source_data_defects", 0)
                for artifact in merged
            ),
        },
        "teacher_gold": gold,
        "sealed_gate": {
            "events": gate_events,
            "blind1_passed": blind1_pass,
            "blind2_passed": blind2_pass,
            "blind1_status": blind1_status,
            "blind2_status": blind2_status,
            "attempts": {
                group: artifact.get("summary", {})
                for group, artifact in audited_artifacts.items()
                if group != "red_team"
            },
        },
        "upstream_import_fidelity": fidelity.get("summary", {}),
        "acceptance": acceptance,
        "conclusion": (
            "3000词核心分类可以进入日常使用" if overall == "pass"
            else "验收尚未完成，不宣称可进入日常使用"
        ),
        "non_claims": [
            "不宣称任意PDF/OCR导题可靠",
            "不宣称EQB颜色映射已经完成",
        ],
    }

    failures = list(registry.get("failures", []))
    for case in adversarial.get("results", []):
        if not case.get("passed"):
            failures.append({
                "id": f"ADV-{case.get('id')}",
                "classification": "adversarial_failure",
                "status": "open",
                "details": case.get("failures", []),
            })
    for pair in fidelity.get("pairs", []):
        for comparison in pair.get("comparisons", []):
            if comparison.get("status") != "fail":
                continue
            failures.append({
                "id": f"UPSTREAM-{pair['paper_id']}-{len(failures) + 1}",
                "stage": "raw_to_paper_asset",
                "classification": "upstream_import_fidelity",
                "paper_id": pair["paper_id"],
                "json_pointer": comparison["json_pointer"],
                "added_tokens": comparison["added_tokens"],
                "dropped_tokens": comparison["dropped_tokens"],
                "status": "open_out_of_scope",
            })
    for artifact in merged:
        for defect in artifact.get("rule_defects", []):
            failures.append({
                "id": f"AI-RULE-{len(failures) + 1}",
                "stage": "dual_ai_audit",
                "classification": "rule_defect",
                "status": "open",
                **defect,
            })
    for artifact in audited_artifacts.values():
        for defect in artifact.get("source_data_defects", []):
            failures.append({
                "id": f"SOURCE-{defect.get('paper')}-{len(failures) + 1}",
                "stage": "dual_ai_source_audit",
                "classification": "source_asset_quality",
                "status": "open_out_of_scope",
                **defect,
            })
    failure_artifact = {
        "schema_version": 1,
        "generated_at": now,
        "summary": {
            "total": len(failures),
            "fixed": sum(item.get("status") == "fixed" for item in failures),
            "open_algorithm": sum(
                item.get("status") == "open"
                and item.get("classification") != "upstream_import_fidelity"
                for item in failures
            ),
            "open_upstream_out_of_scope": sum(
                item.get("status") == "open_out_of_scope" for item in failures
            ),
            "open_source_or_upstream_out_of_scope": sum(
                item.get("status") == "open_out_of_scope" for item in failures
            ),
        },
        "failures": failures,
    }

    teacher_words = sorted({
        item["word"]
        for artifact in merged
        for passage in artifact.get("passages", [])
        for item in passage.get("teacher_boundary_items", [])
    })
    report = f"""# 高考3000词检测器压力测试报告

生成时间：{now}

## 结论

当前状态：**{overall.upper()}**。{metrics['conclusion']}。本结论只覆盖3000词核心分类与3100兼容隔离；不覆盖任意PDF/OCR导题可靠性，也不代表EQB颜色映射已经完成。

## 样本与执行

- 历史回归：{metrics['samples']['historical_regression_passages']}篇。
- 新红队开发：{metrics['samples']['red_team_passages']}篇；封存尝试：{metrics['samples']['sealed_passages_attempted']}篇；有效封存完成：{metrics['samples']['sealed_passages_completed']}篇。
- 对抗案例：{metrics['samples']['adversarial_cases']}个。
- 上游导题保真：{metrics['samples']['fidelity_pairs']}组。
- 教师金标准槽位：已固定{metrics['samples']['teacher_gold_slots_assigned']}/{metrics['samples']['teacher_gold_slots_required']}篇，当前已标注{gold.get('labeled_passages', 0)}篇。

## 当前指标

- 单元测试：{unit_tests}项通过。
- 对抗案例：{adversarial.get('summary', {}).get('passed', 0)}/{adversarial.get('summary', {}).get('total', 0)}。
- 红队脚本初筛：OOV {red_script.get('summary', {}).get('unannotated_oov')}次，AI确认 {red_script.get('summary', {}).get('ai_confirmation')}次，可能升级教师 {red_script.get('summary', {}).get('possible_teacher_escalation')}次。
- 第一批修复前/后：OOV {blind1_script.get('summary', {}).get('unannotated_oov')} → {blind1_regression.get('summary', {}).get('unannotated_oov')}，AI确认 {blind1_script.get('summary', {}).get('ai_confirmation')} → {blind1_regression.get('summary', {}).get('ai_confirmation')}；`medicine-combining` 从错误自动放行转为AI候选。
- 候补修复前/后：OOV {reserve_script.get('summary', {}).get('unannotated_oov')} → {reserve_regression.get('summary', {}).get('unannotated_oov')}；`dab` 的2次出现改入猜词题目标豁免。
- 双AI审查：{metrics['dual_ai_layer']['passages']}篇；教师边界中位数 {metrics['dual_ai_layer']['teacher_boundary_median']}，P95 {metrics['dual_ai_layer']['teacher_boundary_p95']}。
- 双AI另识别源资产缺陷 {metrics['dual_ai_layer']['source_data_defects']} 项；与算法规则缺陷分开，不靠修改词汇规则掩盖。
- 导题保真：{fidelity.get('summary', {}).get('passed_pairs', 0)}/{fidelity.get('summary', {}).get('pairs', 0)}组通过，{fidelity.get('summary', {}).get('failed_segments', 0)}个片段存在词级差异；该项单独报告，不计入词汇算法准确率。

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

""" + "\n".join(
        f"- {name}: **{value.upper()}**" for name, value in acceptance.items()
    ) + f"""

## 剩余风险

- 12篇教师金标准尚未全部完成时，静默漏判和最终准确率不能诚实出数。
- 唯一候补也发现规则缺陷并烧毁；当前缺少一批新的16篇替代材料，且缺3个替代教师金标准槽位。
- 导题保真发现的污染属于EQB上游导题问题，本任务只报告，不修改导题系统。
- 双AI分歧在教师裁决前按超纲处理，不自动写入进化词库。

## 仍需教师决定的具体词

{', '.join(f'`{word}`' for word in teacher_words) if teacher_words else '暂无；或双AI审查/教师金标准尚未完成。'}
"""
    return metrics, failure_artifact, report


def parse_args(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--unit-tests", type=int, required=True)
    parser.add_argument("--metrics", type=Path, default=REPORTS / "stress-metrics-v1.json")
    parser.add_argument("--failures", type=Path, default=REPORTS / "stress-failures-v1.json")
    parser.add_argument("--report", type=Path, default=REPORTS / "stress-report-2026-08-24.md")
    return parser.parse_args(argv)


def main(argv=None) -> int:
    args = parse_args(argv)
    metrics, failures, report = build(args.unit_tests)
    for path in (args.metrics, args.failures, args.report):
        path.parent.mkdir(parents=True, exist_ok=True)
    args.metrics.write_text(json.dumps(metrics, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    args.failures.write_text(json.dumps(failures, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    args.report.write_text(report, encoding="utf-8")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
