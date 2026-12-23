"""Finalize one script-screening JSON with explicit AI audit decisions.

This step never writes the teacher evolution ledger. It only turns current-
material AI decisions into stable final statuses for reporting or EQB use.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import sys
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DEFAULT_ADVISORY_HISTORY = ROOT / "data" / "ai_advisory_history.jsonl"


OUTCOMES = {
    "allow_current",
    "unexplained_oov",
    "definition_method",
    "teacher_boundary",
    "source_issue",
}

SOURCE_ISSUE_TYPES = {
    "source_punctuation_seam", "source_token_fusion",
    "source_token_split", "source_spelling",
}


def grouped_word_map(items: list[dict]) -> dict[str, dict]:
    return {item["word"]: dict(item) for item in items}


def advisory_history_records(screening: dict, audit: dict) -> list[dict]:
    timestamp = datetime.now(timezone.utc).isoformat()
    profile = screening.get("profile")
    material_hash = screening.get("material_hash")
    candidates = {
        item["id"]: item["word"] for item in screening.get("review_candidates", [])
    }
    records = []
    for decision in audit.get("decisions", []):
        target = str(decision.get("target") or "")
        outcome = decision.get("outcome")
        if target in candidates:
            word = candidates[target]
        elif target.startswith("OOV:"):
            word = target[4:]
        elif target.startswith("ALLOW:"):
            word = target[6:]
        else:
            continue
        records.append({
            "word": word,
            "profile": profile,
            "outcome": outcome,
            "material_hash": material_hash,
            "timestamp": timestamp,
        })
    return records


def append_advisory_history(
    screening: dict,
    audit: dict,
    path: Path | str | None = None,
) -> list[dict]:
    records = advisory_history_records(screening, audit)
    if not records:
        return records
    target = DEFAULT_ADVISORY_HISTORY if path is None else Path(path)
    target.parent.mkdir(parents=True, exist_ok=True)
    with target.open("a", encoding="utf-8") as handle:
        for record in records:
            handle.write(json.dumps(record, ensure_ascii=False) + "\n")
    return records


def finalize(screening: dict, audit: dict) -> dict:
    if screening.get("workflow_stage") != "script_screening":
        raise ValueError("Expected workflow_stage=script_screening")
    if audit.get("material_hash") != screening.get("material_hash"):
        raise ValueError("AI audit material_hash does not match screening")
    if audit.get("profile") != screening.get("profile"):
        raise ValueError("AI audit profile does not match screening")

    candidates = {item["id"]: item for item in screening["review_candidates"]}
    raw_oov = grouped_word_map(screening["unannotated_oov_words"])
    script_allowed = grouped_word_map(screening["script_allowed_words"])
    decisions = {}
    for decision in audit.get("decisions", []):
        target = decision.get("target")
        outcome = decision.get("outcome")
        reason = str(decision.get("reason", "")).strip()
        if not target or target in decisions:
            raise ValueError(f"Missing or duplicate AI target: {target!r}")
        if outcome not in OUTCOMES:
            raise ValueError(f"Unsupported AI outcome for {target}: {outcome}")
        if not reason:
            raise ValueError(f"AI decision requires a reason: {target}")
        if outcome == "source_issue" and decision.get("source_issue_type") not in SOURCE_ISSUE_TYPES:
            raise ValueError(f"Source issue requires a supported source_issue_type: {target}")
        known_raw_oov = target.startswith("OOV:") and target[4:] in raw_oov
        known_allowed = (
            target.startswith("ALLOW:") and target[6:] in script_allowed
        )
        if target not in candidates and not known_raw_oov and not known_allowed:
            raise ValueError(f"Unknown AI target: {target}")
        if known_allowed and outcome not in {
            "unexplained_oov", "teacher_boundary",
            "allow_current", "source_issue",
        }:
            raise ValueError(
                f"Allowed-hit override {target} must become unexplained_oov "
                "or teacher_boundary, or explicitly correct its evidence with "
                "allow_current/source_issue"
            )
        # A teacher-approved (evolved_allowed) hit can only be overridden
        # by the teacher; the AI may confirm it (allow_current) or classify
        # it as a source_issue, but never revoke it. approved_derivation is
        # the automated application of a prefix rule to one surface — the
        # AI may still correct a false application without revoking the
        # underlying rule.
        if (
            known_allowed
            and script_allowed[target[6:]].get("lexical_status")
            == "evolved_allowed"
            and outcome not in {"allow_current", "source_issue"}
        ):
            raise ValueError(
                f"AI cannot revoke a teacher-approved allowance: {target}"
            )
        decisions[target] = decision

    missing = sorted(set(candidates) - set(decisions))
    if missing:
        raise ValueError(
            "Every review candidate needs an AI decision; missing: "
            + ", ".join(missing)
        )

    final_oov = dict(raw_oov)
    ai_allowed = []
    definitions = [dict(item) for item in screening["definition_method_words"]]
    teacher_boundaries = []
    script_allowance_overrides = []
    source_issues = []

    def apply(target: str, item: dict, decision: dict) -> None:
        outcome = decision["outcome"]
        record = {
            "target": target,
            "word": item["word"],
            "count": item.get("count", 1),
            "kind": item.get(
                "kind",
                "script_allowed" if target.startswith("ALLOW:") else "raw_oov",
            ),
            "reason": decision["reason"],
        }
        if target.startswith("ALLOW:"):
            record["original_lexical_status"] = item.get("lexical_status")
            script_allowance_overrides.append(record)
        if outcome == "allow_current":
            final_oov.pop(item["word"], None)
            ai_allowed.append(record)
        elif outcome == "unexplained_oov":
            if target.startswith("ALLOW:"):
                final_oov[item["word"]] = {
                    "word": item["word"],
                    "count": item.get("count", 1),
                    "recovered_from_script_allowance": True,
                    "reason": decision["reason"],
                }
            else:
                current = final_oov.setdefault(
                    item["word"], {"word": item["word"], "count": 0}
                )
            if target in candidates:
                current["count"] += item.get("count", 1)
        elif outcome == "definition_method":
            final_oov.pop(item["word"], None)
            definitions.append({
                **record,
                "pattern_id": item.get("pattern_id"),
                "definition_source": "ai_confirmed",
            })
        elif outcome == "teacher_boundary":
            final_oov.pop(item["word"], None)
            teacher_boundaries.append(record)
        else:
            final_oov.pop(item["word"], None)
            source_issues.append({
                **record, "source_issue_type": decision["source_issue_type"],
                "suggested_correction": decision.get("suggested_correction"),
            })

    for target, item in candidates.items():
        apply(target, item, decisions[target])
    for target, decision in decisions.items():
        if not target.startswith("OOV:"):
            continue
        apply(target, raw_oov[target[4:]], decision)
    for target, decision in decisions.items():
        if not target.startswith("ALLOW:"):
            continue
        apply(target, script_allowed[target[6:]], decision)

    final_oov_words = sorted(
        final_oov.values(), key=lambda item: (-item.get("count", 1), item["word"])
    )
    result = dict(screening)
    result.update({
        "workflow_stage": "ai_audited",
        "requires_ai_audit": False,
        "ai_allowed_current_words": sorted(
            ai_allowed, key=lambda item: (item["word"], item["target"])
        ),
        "final_unexplained_oov_words": final_oov_words,
        "final_unexplained_oov_count": sum(
            item.get("count", 1) for item in final_oov_words
        ),
        "final_definition_method_words": definitions,
        "script_allowance_overrides": sorted(
            script_allowance_overrides,
            key=lambda item: (item["word"], item["target"]),
        ),
        "teacher_boundary_status": "complete",
        "teacher_boundary_items": sorted(
            teacher_boundaries, key=lambda item: (item["word"], item["target"])
        ),
        "teacher_boundary_count": sum(
            item.get("count", 1) for item in teacher_boundaries
        ),
        "ai_decision_count": len(decisions),
        "source_issue_items": source_issues,
        "source_issue_count": sum(item["count"] for item in source_issues),
    })
    return result


def screening_hash(screening: dict) -> str:
    return hashlib.sha256(json.dumps(
        screening, ensure_ascii=False, sort_keys=True, separators=(",", ":"),
    ).encode("utf-8")).hexdigest()


def finalize_paper(screening: dict, audit: dict) -> dict:
    """Require exact screening binding and explicit coverage of every scope."""
    if screening.get("workflow_stage") != "paper_script_screening":
        raise ValueError("Expected workflow_stage=paper_script_screening")
    if audit.get("screening_sha256") != screening_hash(screening):
        raise ValueError("Paper audit screening_sha256 does not match screening")
    if audit.get("profile") != screening.get("profile") or audit.get("material_hash") != screening.get("material_hash"):
        raise ValueError("Paper audit profile/material_hash does not match screening")
    unit_audits = {}
    for item in audit.get("units", []):
        unit_id = item.get("id")
        if not unit_id or unit_id in unit_audits:
            raise ValueError(f"Missing or duplicate audit unit: {unit_id}")
        unit_audits[unit_id] = item
    if set(unit_audits) != {unit["id"] for unit in screening["units"]}:
        raise ValueError("Paper audit must cover every unit exactly once")
    final_units = []
    for unit in screening["units"]:
        source = unit["screening"]
        unit_audit = unit_audits[unit["id"]]
        expected_oov = {item["word"] for item in source["unannotated_oov_words"]}
        expected_allowed = {
            item["word"] for item in source["script_allowed_words"]
            if item.get("lexical_status") not in {
                "curriculum", "supplement", "contraction", "evolved_allowed",
            }
        }
        for field, expected in (
            ("reviewed_oov_words", expected_oov),
            ("reviewed_allowed_words", expected_allowed),
        ):
            values = unit_audit.get(field)
            if not isinstance(values, list) or len(values) != len(set(values)) or set(values) != expected:
                raise ValueError(f"Incomplete {field} coverage in {unit['id']}")
        result = finalize(source, {
            "profile": source["profile"], "material_hash": source["material_hash"],
            "decisions": unit_audit.get("decisions", []),
        })
        final_units.append({**{k: v for k, v in unit.items() if k != "screening"}, "result": result})
    return {
        **{k: v for k, v in screening.items() if k != "units"},
        "workflow_stage": "paper_ai_audited", "requires_ai_audit": False,
        "screening_sha256": screening_hash(screening), "units": final_units,
        "summary": {
            **screening["summary"],
            "final_unexplained_oov_occurrences": sum(u["result"]["final_unexplained_oov_count"] for u in final_units),
            "teacher_boundary_occurrences": sum(u["result"]["teacher_boundary_count"] for u in final_units),
            "source_issue_occurrences": sum(u["result"]["source_issue_count"] for u in final_units),
        },
    }


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument("--screening", type=Path, required=True)
    parser.add_argument("--audit", type=Path, required=True)
    parser.add_argument("--output", type=Path)
    parser.add_argument(
        "--no-advisory-history",
        action="store_true",
        help="Do not append AI decisions to the advisory history log",
    )
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    screening = json.loads(args.screening.read_text(encoding="utf-8"))
    audit = json.loads(args.audit.read_text(encoding="utf-8"))
    is_paper = screening.get("workflow_stage") == "paper_script_screening"
    result = finalize_paper(screening, audit) if is_paper else finalize(screening, audit)
    if not args.no_advisory_history and not is_paper:
        append_advisory_history(screening, audit)
    payload = json.dumps(result, ensure_ascii=False, indent=2) + "\n"
    if args.output:
        args.output.write_text(payload, encoding="utf-8")
    else:
        sys.stdout.write(payload)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
