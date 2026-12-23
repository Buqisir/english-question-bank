"""Build second-round stress metrics without reading gold labels before acceptance."""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import statistics
import sys
from datetime import datetime, timezone
from pathlib import Path


SCRIPT_DIR = Path(__file__).resolve().parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

import stress_gate


ROOT = SCRIPT_DIR.parent
REPORTS = ROOT / "reports"
ASSIGNMENTS = ROOT / "tests" / "stress_gold_assignments_v2.json"


def load(path: Path, default=None):
    if not path.exists():
        return default
    return json.loads(path.read_text(encoding="utf-8"))


def file_hash(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def p95(values: list[int]) -> float:
    if not values:
        return 0.0
    ordered = sorted(values)
    return float(ordered[max(0, math.ceil(0.95 * len(ordered)) - 1)])


def _stage_events(stage: str, events: list[dict]) -> list[dict]:
    return [
        event for event in events
        if event.get("action") in {"pass", "burn"}
        and (
            event.get("group") == stage
            or event.get("replacement_for") == stage
        )
    ]


def stage_status(stage: str, events: list[dict]) -> dict:
    terminal = _stage_events(stage, events)
    if not terminal:
        return {"status": "pending", "accepted_group": None}
    latest = terminal[-1]
    if latest["action"] == "pass":
        return {"status": "pass", "accepted_group": latest["group"]}
    if latest.get("group") == "reserve3":
        return {"status": "fail", "accepted_group": None}
    return {"status": "pending_replacement", "accepted_group": None}


def _accepted_artifact(event_group: str, events: list[dict]) -> dict | None:
    pass_events = [
        event for event in events
        if event.get("group") == event_group and event.get("action") == "pass"
    ]
    if not pass_events:
        return None
    event = pass_events[-1]
    path = REPORTS / event["artifact"]
    if not path.is_file() or file_hash(path) != event.get("artifact_sha256"):
        return None
    return load(path)


def _baseline_algorithm_hashes(baseline: dict) -> dict[str, str]:
    return {
        item["path"]: item["sha256"] for item in baseline.get("algorithm", [])
    }


def _load_gold_labels(paths: list[Path]) -> list[dict]:
    return [
        item
        for path in paths
        for item in (load(path, {}) or {}).get("assignments", [])
    ]


def gold_metrics(
    accepted_groups: list[str],
    artifacts: list[dict],
    events: list[dict],
    label_paths: list[Path],
) -> dict:
    if len(accepted_groups) != 2 or len(artifacts) != 2:
        return {
            "status": "locked_until_two_valid_sealed_batches",
            "required_passages": 12,
            "labeled_passages": None,
            "silent_misses": None,
            "precision": None,
        }
    if not label_paths:
        return {
            "status": "pending_teacher_labels",
            "required_passages": 12,
            "labeled_passages": 0,
            "silent_misses": None,
            "precision": None,
        }
    label_hashes = {file_hash(path) for path in label_paths}
    for group in accepted_groups:
        freezes = [
            event for event in events
            if event.get("group") == group and event.get("action") == "gold_freeze"
        ]
        if not freezes or freezes[-1].get("labels_sha256") not in label_hashes:
            raise ValueError(f"Gold labels for {group} do not match gold_freeze")
    labels = [
        item for item in _load_gold_labels(label_paths)
        if item.get("group") in set(accepted_groups)
    ]
    if len(labels) != 12 or any(item.get("status") != "complete" for item in labels):
        raise ValueError("Accepted gold batches require twelve complete labels")
    passage_map = {
        (passage["paper"], passage["passage"]): passage
        for artifact in artifacts for passage in artifact.get("passages", [])
    }
    silent_miss_items = []
    true_positive = 0
    predicted_positive = 0
    for slot in labels:
        key = (slot["paper_id"], slot["passage"])
        if key not in passage_map:
            raise ValueError(f"Gold passage missing from accepted audit: {key}")
        result = passage_map[key]
        gold_oov = {
            word.strip().casefold()
            for word in slot["labels"]["unexplained_oov"]
        }
        predicted = {
            item["word"].casefold()
            for item in result.get("final_unexplained_oov_words", [])
        }
        teacher_visible = predicted | {
            item["word"].casefold()
            for item in result.get("teacher_boundary_items", [])
        }
        silent_miss_items.extend({
            "paper": key[0], "passage": key[1], "word": word,
        } for word in sorted(gold_oov - teacher_visible))
        true_positive += len(predicted & gold_oov)
        predicted_positive += len(predicted)
    precision = true_positive / predicted_positive if predicted_positive else 1.0
    return {
        "status": "complete",
        "required_passages": 12,
        "labeled_passages": 12,
        "silent_misses": len(silent_miss_items),
        "silent_miss_items": silent_miss_items,
        "true_positive": true_positive,
        "predicted_positive": predicted_positive,
        "precision": round(precision, 6),
    }


def build(unit_tests: int, label_paths: list[Path]) -> tuple[dict, dict, str]:
    now = datetime.now(timezone.utc).isoformat()
    v1_metrics = load(REPORTS / "stress-metrics-v1.json", {})
    v1_failures_path = REPORTS / "stress-failures-v1.json"
    v1_failures = load(v1_failures_path, {"summary": {}})
    source_observations = load(
        ROOT / "tests" / "stress_v2_source_observations.json",
        {"observations": []},
    )
    preflight = load(REPORTS / "stress-sources-v2-preflight.json", {})
    baseline_v2 = load(REPORTS / "stress-baseline-v2.json", {})
    baseline_fixed = load(REPORTS / "stress-baseline-post-reserve-fix-v1.json", {})
    adversarial = load(REPORTS / "stress-adversarial-v1.json", {"summary": {}})
    historical = load(
        REPORTS / "stress-historical-80-regression-v1.json", {"summary": {}}
    )
    red_audit = load(REPORTS / "stress-red-team-dual-audit-v1.json", {"summary": {}})
    blind1_regression = load(
        REPORTS / "stress-blind1-regression-after-fix-v1.json", {"summary": {}}
    )
    reserve_regression = load(
        REPORTS / "stress-reserve-regression-after-fix-v1.json", {"summary": {}}
    )
    events = stress_gate.read_events()
    stages = {
        "stage1": stage_status("blind1", events),
        "stage2": stage_status("blind2", events),
    }
    accepted_groups = [
        stage["accepted_group"] for stage in stages.values()
        if stage["status"] == "pass"
    ]
    accepted_artifacts = [
        artifact for group in accepted_groups
        if (artifact := _accepted_artifact(group, events)) is not None
    ]
    teacher_counts = [
        passage.get("counts", {}).get("teacher_boundary", 0)
        for artifact in accepted_artifacts
        for passage in artifact.get("passages", [])
    ]
    gold = gold_metrics(
        accepted_groups, accepted_artifacts, events, label_paths,
    )
    algorithms_unchanged = (
        _baseline_algorithm_hashes(baseline_v2)
        == _baseline_algorithm_hashes(baseline_fixed)
        and bool(baseline_v2)
    )
    regression_pass = all([
        unit_tests > 0,
        adversarial.get("summary", {}).get("total") == 70,
        adversarial.get("summary", {}).get("failed") == 0,
        historical.get("summary", {}).get("passages") == 80,
        blind1_regression.get("summary", {}).get("passages") == 16,
        reserve_regression.get("summary", {}).get("passages") == 16,
        red_audit.get("summary", {}).get("passages") == 32,
        algorithms_unchanged,
    ])
    sealed_complete = all(stage["status"] == "pass" for stage in stages.values())
    sealed_failed = any(stage["status"] == "fail" for stage in stages.values())
    workload_complete = sealed_complete and len(teacher_counts) == 32
    workload_pass = (
        workload_complete
        and statistics.median(teacher_counts) <= 1
        and p95(teacher_counts) <= 2
    )
    acceptance = {
        "source_preflight": "pass" if preflight.get("status") == "pass" else "fail",
        "regression_and_dual_ai_coverage": "pass" if regression_pass else "fail",
        "two_valid_sealed_batches": (
            "pass" if sealed_complete else "fail" if sealed_failed else "pending"
        ),
        "gold_silent_miss_zero": (
            "pass" if gold.get("silent_misses") == 0
            else "fail" if gold.get("silent_misses") is not None
            else "pending"
        ),
        "gold_precision_at_least_0_95": (
            "pass" if gold.get("precision") is not None and gold["precision"] >= 0.95
            else "fail" if gold.get("precision") is not None
            else "pending"
        ),
        "teacher_boundary_median_le_1_p95_le_2": (
            "pass" if workload_pass else "fail" if workload_complete else "pending"
        ),
        "profile_and_evolution_isolation": (
            "pass"
            if adversarial.get("summary", {}).get("categories", {})
            .get("profile_evolution", {}).get("passed") == 10
            else "fail"
        ),
    }
    overall = (
        "pass" if all(value == "pass" for value in acceptance.values())
        else "fail" if any(value == "fail" for value in acceptance.values())
        else "pending"
    )
    freeze_groups = {
        event["group"] for event in events if event["action"] == "gold_freeze"
    }
    metrics = {
        "schema_version": 2,
        "generated_at": now,
        "scope": "gaokao_3000_core_classification_second_sealed_round",
        "status": overall,
        "phase": (
            "awaiting_teacher_gold_freeze"
            if "reserve2" not in freeze_groups else "sealed_acceptance"
        ),
        "prior_round": {
            "status": v1_metrics.get("status"),
            "metrics_artifact": "stress-metrics-v1.json",
            "metrics_sha256": file_hash(REPORTS / "stress-metrics-v1.json"),
            "failure_summary": v1_failures.get("summary", {}),
        },
        "freeze_point": baseline_v2,
        "source_preflight": preflight,
        "source_asset_observations": {
            "count": len(source_observations.get("observations", [])),
            "status": "open_out_of_scope",
        },
        "tests": {
            "unit_tests_passed": unit_tests,
            "adversarial_passed": adversarial.get("summary", {}).get("passed"),
            "adversarial_total": adversarial.get("summary", {}).get("total"),
            "historical_regression_passages": historical.get("summary", {}).get("passages"),
            "burned_regression_passages": (
                blind1_regression.get("summary", {}).get("passages", 0)
                + reserve_regression.get("summary", {}).get("passages", 0)
            ),
            "red_team_dual_ai_passages": red_audit.get("summary", {}).get("passages"),
            "algorithm_hashes_unchanged_from_post_fix_v1": algorithms_unchanged,
        },
        "gold_freeze": {
            group: group in freeze_groups for group in ("reserve2", "blind2", "reserve3")
        },
        "sealed_stages": stages,
        "teacher_gold": gold,
        "teacher_workload": {
            "status": "complete" if workload_complete else "pending",
            "passages": len(teacher_counts),
            "median": statistics.median(teacher_counts) if teacher_counts else None,
            "p95": p95(teacher_counts) if teacher_counts else None,
        },
        "acceptance": acceptance,
        "conclusion": (
            "3000词核心分类可以进入日常使用"
            if overall == "pass"
            else "第二轮验收尚未完成，不宣称可进入日常使用"
        ),
        "non_claims": [
            "不宣称任意PDF或OCR导题可靠",
            "不宣称EQB颜色映射已经完成",
        ],
    }
    failures = {
        "schema_version": 2,
        "generated_at": now,
        "prior_round": {
            "artifact": v1_failures_path.name,
            "sha256": file_hash(v1_failures_path),
            "summary": v1_failures.get("summary", {}),
        },
        "summary": {
            "new_open_algorithm": 0,
            "new_open_source_out_of_scope": len(
                source_observations.get("observations", [])
            ),
            "new_fixed": 0,
        },
        "failures": source_observations.get("observations", []),
    }
    report = f"""# 高考3000词检测器第二轮封存验收报告

生成时间：{now}

## 当前结论

状态：**{overall.upper()}**。{metrics['conclusion']}。当前停在教师盲标门禁之前，`reserve2` 未曝光。

## 第一轮证据

- 第一轮结论：{str(v1_metrics.get('status')).upper()}；失败记录继续保留在 `stress-failures-v1.json`。
- 第一轮失败共 {v1_failures.get('summary', {}).get('total')} 项，其中已修复 {v1_failures.get('summary', {}).get('fixed')} 项，源资产或上游范围外问题 {v1_failures.get('summary', {}).get('open_source_or_upstream_out_of_scope')} 项。
- `blind1` 与旧 `reserve` 继续保持烧毁状态；`blind2` 仍未曝光。

## 第二轮准备状态

- 结构预检：{str(preflight.get('status')).upper()}；`reserve2`、`reserve3` 各16篇，旧 `blind2` 16篇。
- 金标准：初始12篇已经固定为 `reserve2` 6篇加 `blind2` 6篇；`reserve3` 的6篇仅作为休眠替代槽位。
- 教师标签冻结：reserve2={"是" if "reserve2" in freeze_groups else "否"}，blind2={"是" if "blind2" in freeze_groups else "否"}。
- 算法与第一轮最终修复点一致：{"是" if algorithms_unchanged else "否"}。
- 单元测试 {unit_tests} 项；70个对抗案例与历史/烧毁材料回归状态见机器指标。
- 清洁包QA记录 {len(source_observations.get('observations', []))} 处题干尾随答案字母，归为源资产范围外问题；保留原始输入，不修改EQB资产或词汇规则。

## 封存结果

- 第一阶段：{stages['stage1']['status']}。
- 第二阶段：{stages['stage2']['status']}。
- 教师金标准准确率与32篇教师工作量：封存两批通过后才读取和计算。

## 边界

本轮只覆盖3000词核心分类及3100/教师事件隔离，不修改EQB导题、着色界面或生产数据。
"""
    return metrics, failures, report


def parse_args(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--unit-tests", type=int, required=True)
    parser.add_argument("--teacher-labels", type=Path, nargs="*", default=[])
    parser.add_argument(
        "--metrics", type=Path, default=REPORTS / "stress-metrics-v2.json",
    )
    parser.add_argument(
        "--failures", type=Path, default=REPORTS / "stress-failures-v2.json",
    )
    parser.add_argument(
        "--report", type=Path,
        default=REPORTS / "stress-report-second-sealed-round-2026-08-24.md",
    )
    return parser.parse_args(argv)


def main(argv=None) -> int:
    args = parse_args(argv)
    metrics, failures, report = build(args.unit_tests, args.teacher_labels)
    for path in (args.metrics, args.failures, args.report):
        path.parent.mkdir(parents=True, exist_ok=True)
    args.metrics.write_text(
        json.dumps(metrics, ensure_ascii=False, indent=2) + "\n", encoding="utf-8",
    )
    args.failures.write_text(
        json.dumps(failures, ensure_ascii=False, indent=2) + "\n", encoding="utf-8",
    )
    args.report.write_text(report, encoding="utf-8")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
