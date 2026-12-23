"""Validate and merge two isolated AI audits of a corpus screening artifact."""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import statistics
from collections import Counter
from pathlib import Path


OUTCOMES = {
    "allow_current",
    "unexplained_oov",
    "definition_method",
    "teacher_boundary",
}


def file_hash(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def _auditor_identity(audit: dict) -> tuple[str, str] | None:
    auditor = audit.get("auditor")
    if not isinstance(auditor, dict):
        return None
    model = str(auditor.get("model") or "").strip()
    session = str(auditor.get("session") or "").strip()
    if not model or not session:
        return None
    return (model, session)


def _require_independent_auditors(
    audit_a: dict, audit_b: dict, *, allow_legacy: bool,
) -> str:
    ident_a = _auditor_identity(audit_a)
    ident_b = _auditor_identity(audit_b)
    if ident_a is None or ident_b is None:
        if not allow_legacy:
            raise ValueError(
                "AI audits require auditor metadata with model and session; "
                "pass --allow-legacy to merge unverified legacy artifacts"
            )
        return "legacy_unverified"
    if ident_a == ident_b:
        raise ValueError(
            "The two AI audits are not independent: auditor model and session "
            f"are identical ({ident_a[0]!r}, {ident_a[1]!r})"
        )
    return "verified"


def _cohens_kappa(pairs: list[tuple[str, str]]) -> float | None:
    total = len(pairs)
    if not total:
        return None
    observed = sum(left == right for left, right in pairs) / total
    labels = {label for pair in pairs for label in pair}
    count_a = Counter(left for left, _right in pairs)
    count_b = Counter(right for _left, right in pairs)
    expected = sum(
        (count_a[label] / total) * (count_b[label] / total) for label in labels
    )
    if expected == 1:
        return 1.0 if observed == 1 else 0.0
    return (observed - expected) / (1 - expected)


def _agreement_stats(pairs: list[tuple[str, str]]) -> dict:
    total = len(pairs)
    agreed = sum(left == right for left, right in pairs)
    return {
        "total_decisions": total,
        "agreed_decisions": agreed,
        "agreement_rate": (agreed / total) if total else 1.0,
        "cohens_kappa": _cohens_kappa(pairs),
    }


def passage_key(item: dict) -> tuple[str, str]:
    return str(item.get("paper")), str(item.get("passage"))


def _screening_targets(passage: dict) -> tuple[dict[str, dict], dict[str, dict]]:
    required = {}
    for item in (
        passage.get("ai_confirmation_candidates", [])
        + passage.get("possible_teacher_escalations", [])
    ):
        required[item["id"]] = item
    candidate_words = {item["word"] for item in required.values()}
    for item in passage.get("unannotated_oov_words", []):
        if item["word"] not in candidate_words:
            required[f"OOV:{item['word']}"] = item
    allowed = {
        f"ALLOW:{item['word']}": item
        for item in passage.get("nontrivial_allowed_words", [])
    }
    return required, allowed


def _validate_audit(
    screening: dict,
    audit: dict,
    screening_sha256: str,
) -> dict[tuple[str, str], dict]:
    reviewer = str(audit.get("reviewer_id") or "").strip()
    if not reviewer:
        raise ValueError("AI audit requires reviewer_id")
    if audit.get("profile") != screening.get("profile"):
        raise ValueError(f"Reviewer {reviewer} profile mismatch")
    if audit.get("audit_policy_sha256") != screening.get("audit_policy_sha256"):
        raise ValueError(f"Reviewer {reviewer} audit policy hash mismatch")
    if audit.get("source_artifact_sha256") != screening_sha256:
        raise ValueError(f"Reviewer {reviewer} source artifact hash mismatch")

    screening_map = {passage_key(item): item for item in screening["passages"]}
    audit_map = {}
    for passage in audit.get("passages", []):
        key = passage_key(passage)
        if key in audit_map:
            raise ValueError(f"Reviewer {reviewer} duplicate passage: {key}")
        if key not in screening_map:
            raise ValueError(f"Reviewer {reviewer} unknown passage: {key}")
        source = screening_map[key]
        if passage.get("material_hash") != source.get("material_hash"):
            raise ValueError(f"Reviewer {reviewer} material hash mismatch: {key}")
        required, allowed = _screening_targets(source)
        decisions = {}
        for decision in passage.get("decisions", []):
            target = decision.get("target")
            if target in decisions:
                raise ValueError(
                    f"Reviewer {reviewer} duplicate target {target}: {key}"
                )
            if target not in required:
                raise ValueError(
                    f"Reviewer {reviewer} unknown target {target}: {key}"
                )
            if decision.get("outcome") not in OUTCOMES:
                raise ValueError(
                    f"Reviewer {reviewer} invalid outcome for {target}: {key}"
                )
            if not str(decision.get("reason") or "").strip():
                raise ValueError(
                    f"Reviewer {reviewer} missing reason for {target}: {key}"
                )
            decisions[target] = decision
        missing = sorted(set(required) - set(decisions))
        if missing:
            raise ValueError(
                f"Reviewer {reviewer} missing targets for {key}: "
                + ", ".join(missing)
            )
        findings = {}
        for finding in passage.get("allowed_hit_findings", []):
            target = finding.get("target")
            if target in findings:
                raise ValueError(
                    f"Reviewer {reviewer} duplicate allowed target {target}: {key}"
                )
            if target not in allowed:
                raise ValueError(
                    f"Reviewer {reviewer} unknown allowed target {target}: {key}"
                )
            if finding.get("outcome") not in {
                "unexplained_oov", "teacher_boundary"
            }:
                raise ValueError(
                    f"Reviewer {reviewer} invalid allowed-hit outcome: {target}"
                )
            if not str(finding.get("reason") or "").strip():
                raise ValueError(
                    f"Reviewer {reviewer} missing allowed-hit reason: {target}"
                )
            findings[target] = finding
        audit_map[key] = {
            "decisions": decisions,
            "allowed_findings": findings,
            "rule_defects": passage.get("rule_defects", []),
        }
    missing_passages = sorted(set(screening_map) - set(audit_map))
    if missing_passages:
        raise ValueError(
            f"Reviewer {reviewer} missing passages: {missing_passages}"
        )
    return audit_map


def _merged_record(target: str, item: dict, left: dict, right: dict) -> dict:
    agreed = left["outcome"] == right["outcome"]
    return {
        "target": target,
        "word": item["word"],
        "count": item.get("count", 1),
        "kind": item.get(
            "kind",
            "script_allowed" if target.startswith("ALLOW:") else "raw_oov",
        ),
        "outcome": left["outcome"] if agreed else "teacher_boundary",
        "agreement": agreed,
        "reviewer_outcomes": {
            "A": left["outcome"],
            "B": right["outcome"],
        },
        "reviewer_reasons": {
            "A": left["reason"],
            "B": right["reason"],
        },
    }


def _p95(values: list[int]) -> float:
    if not values:
        return 0
    ordered = sorted(values)
    return float(ordered[max(0, math.ceil(0.95 * len(ordered)) - 1)])


def merge_audits(
    screening: dict,
    audit_a: dict,
    audit_b: dict,
    screening_sha256: str,
    *,
    allow_legacy: bool = False,
) -> dict:
    map_a = _validate_audit(screening, audit_a, screening_sha256)
    map_b = _validate_audit(screening, audit_b, screening_sha256)
    if audit_a.get("reviewer_id") == audit_b.get("reviewer_id"):
        raise ValueError("The two AI audits require distinct reviewer_id values")
    independence = _require_independent_auditors(
        audit_a, audit_b, allow_legacy=allow_legacy,
    )

    merged_passages = []
    all_rule_defects = []
    rule_defect_disagreements = []
    decision_pairs: list[tuple[str, str]] = []
    for passage in screening["passages"]:
        key = passage_key(passage)
        required, allowed = _screening_targets(passage)
        final_oov = {
            item["word"]: dict(item)
            for item in passage.get("unannotated_oov_words", [])
        }
        ai_allowed = []
        definitions = list(passage.get("definition_method_words", []))
        teacher = []
        disagreements = []
        allowance_overrides = []
        passage_source_defects = []

        for target, item in required.items():
            left = map_a[key]["decisions"][target]
            right = map_b[key]["decisions"][target]
            decision_pairs.append((left["outcome"], right["outcome"]))
            record = _merged_record(
                target,
                item,
                left,
                right,
            )
            outcome = record["outcome"]
            if not record["agreement"]:
                disagreements.append(record)
            if outcome == "allow_current":
                final_oov.pop(item["word"], None)
                ai_allowed.append(record)
            elif outcome == "unexplained_oov":
                if not target.startswith("OOV:"):
                    final_oov[item["word"]] = {
                        "word": item["word"], "count": item.get("count", 1),
                    }
            elif outcome == "definition_method":
                final_oov.pop(item["word"], None)
                definitions.append(record)
            else:
                final_oov.pop(item["word"], None)
                teacher.append(record)

        finding_targets = (
            set(map_a[key]["allowed_findings"])
            | set(map_b[key]["allowed_findings"])
        )
        for target in sorted(finding_targets):
            clean = {
                "target": target,
                "outcome": "allow_current",
                "reason": "reviewer found no false allowance",
            }
            left = map_a[key]["allowed_findings"].get(target, clean)
            right = map_b[key]["allowed_findings"].get(target, clean)
            decision_pairs.append((left["outcome"], right["outcome"]))
            record = _merged_record(
                target,
                allowed[target],
                left,
                right,
            )
            if not record["agreement"]:
                disagreements.append(record)
                teacher.append(record)
            elif record["outcome"] == "unexplained_oov":
                final_oov[record["word"]] = {
                    "word": record["word"],
                    "count": record["count"],
                    "recovered_from_script_allowance": True,
                }
                allowance_overrides.append(record)
            else:
                teacher.append(record)
                allowance_overrides.append(record)

        defect_maps = []
        for reviewer, defects in (
            ("A", map_a[key]["rule_defects"]),
            ("B", map_b[key]["rule_defects"]),
        ):
            defect_maps.append({
                (str(item.get("type")), str(item.get("word"))): {
                    **item, "reviewer": reviewer,
                }
                for item in defects
            })
        defect_a, defect_b = defect_maps
        for defect_key in sorted(set(defect_a) & set(defect_b)):
            left = defect_a[defect_key]
            right = defect_b[defect_key]
            consensus_defect = {
                "paper": key[0],
                "passage": key[1],
                "type": defect_key[0],
                "word": defect_key[1],
                "reviewer_reasons": {
                    "A": left.get("reason"),
                    "B": right.get("reason"),
                },
            }
            all_rule_defects.append(consensus_defect)
            if defect_key[0].startswith("source_"):
                passage_source_defects.append(consensus_defect)
        for defect_key in sorted(set(defect_a) ^ set(defect_b)):
            item = defect_a.get(defect_key) or defect_b[defect_key]
            rule_defect_disagreements.append({
                "paper": key[0], "passage": key[1], **item,
            })
        source_words = {item["word"] for item in passage_source_defects}
        if source_words:
            teacher = [item for item in teacher if item["word"] not in source_words]
            disagreements = [
                item for item in disagreements if item["word"] not in source_words
            ]
            ai_allowed = [
                item for item in ai_allowed if item["word"] not in source_words
            ]
            definitions = [
                item for item in definitions if item["word"] not in source_words
            ]
            for word in source_words:
                final_oov.pop(word, None)
        merged_passages.append({
            "paper": key[0],
            "passage": key[1],
            "material_hash": passage["material_hash"],
            "counts": {
                "tokens": passage.get("counts", {}).get("tokens", 0),
                "final_unexplained_oov": sum(
                    item.get("count", 1) for item in final_oov.values()
                ),
                "teacher_boundary": len(teacher),
            },
            "final_unexplained_oov_words": sorted(
                final_oov.values(), key=lambda item: item["word"]
            ),
            "ai_allowed_current_words": sorted(
                ai_allowed, key=lambda item: (item["word"], item["target"])
            ),
            "final_definition_method_words": sorted(
                definitions, key=lambda item: item["word"]
            ),
            "teacher_boundary_items": sorted(
                teacher, key=lambda item: (item["word"], item["target"])
            ),
            "script_allowance_overrides": sorted(
                allowance_overrides,
                key=lambda item: (item["word"], item["target"]),
            ),
            "source_data_issue_words": sorted(
                passage_source_defects, key=lambda item: (item["word"], item["type"])
            ),
            "audit_disagreements": sorted(
                disagreements,
                key=lambda item: (item["word"], item["target"]),
            ),
        })

    teacher_counts = [
        item["counts"]["teacher_boundary"] for item in merged_passages
    ]
    source_data_defects = [
        item for item in all_rule_defects
        if item.get("type", "").startswith("source_")
    ]
    algorithm_rule_defects = [
        item for item in all_rule_defects
        if not item.get("type", "").startswith("source_")
    ]
    source_defect_disagreements = [
        item for item in rule_defect_disagreements
        if item.get("type", "").startswith("source_")
    ]
    algorithm_defect_disagreements = [
        item for item in rule_defect_disagreements
        if not item.get("type", "").startswith("source_")
    ]
    return {
        "schema_version": 1,
        "workflow_stage": "dual_ai_audited",
        "profile": screening["profile"],
        "audit_policy_sha256": screening["audit_policy_sha256"],
        "source_artifact_sha256": screening_sha256,
        "reviewers": [audit_a["reviewer_id"], audit_b["reviewer_id"]],
        "auditors": [audit_a.get("auditor"), audit_b.get("auditor")],
        "independence": independence,
        "agreement": _agreement_stats(decision_pairs),
        "summary": {
            "passages": len(merged_passages),
            "final_unexplained_oov": sum(
                item["counts"]["final_unexplained_oov"]
                for item in merged_passages
            ),
            "teacher_boundary": sum(teacher_counts),
            "teacher_boundary_median": (
                statistics.median(teacher_counts) if teacher_counts else 0
            ),
            "teacher_boundary_p95": _p95(teacher_counts),
            "script_allowance_overrides": sum(
                len(item["script_allowance_overrides"])
                for item in merged_passages
            ),
            "audit_disagreements": sum(
                len(item["audit_disagreements"])
                for item in merged_passages
            ),
            "rule_defects": len(algorithm_rule_defects),
            "source_data_defects": len(source_data_defects),
            "rule_defect_disagreements": len(algorithm_defect_disagreements),
            "source_defect_disagreements": len(source_defect_disagreements),
        },
        "rule_defects": algorithm_rule_defects,
        "source_data_defects": source_data_defects,
        "rule_defect_disagreements": algorithm_defect_disagreements,
        "source_defect_disagreements": source_defect_disagreements,
        "passages": merged_passages,
    }


def parse_args(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--screening", type=Path, required=True)
    parser.add_argument("--audit-a", type=Path, required=True)
    parser.add_argument("--audit-b", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument(
        "--allow-legacy",
        action="store_true",
        help="Allow merging audits that lack auditor metadata",
    )
    return parser.parse_args(argv)


def main(argv=None) -> int:
    args = parse_args(argv)
    screening = json.loads(args.screening.read_text(encoding="utf-8"))
    audit_a = json.loads(args.audit_a.read_text(encoding="utf-8"))
    audit_b = json.loads(args.audit_b.read_text(encoding="utf-8"))
    merged = merge_audits(
        screening, audit_a, audit_b, file_hash(args.screening),
        allow_legacy=args.allow_legacy,
    )
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(
        json.dumps(merged, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
