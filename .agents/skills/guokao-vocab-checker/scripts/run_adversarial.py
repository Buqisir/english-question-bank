"""Run machine-readable minimal adversarial cases against public checker outputs."""

from __future__ import annotations

import argparse
import json
import sys
import tempfile
from datetime import datetime, timezone
from pathlib import Path


SCRIPT_DIR = Path(__file__).resolve().parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

import check
from evaluate_corpus import extract_paper_asset_passages_data
from evolution import DEFAULT_EVENTS, append_event, make_decision_event


ROOT = SCRIPT_DIR.parent
DEFAULT_CASES = ROOT / "tests" / "adversarial_cases.json"

FIELD_MAP = {
    "allowed": "script_allowed_words",
    "teacher_allowed": "evolved_allowed_words",
    "oov": "unannotated_oov_words",
    "annotated": "annotated_oov_words",
    "definitions": "definition_method_words",
    "semantic": "semantic_explained_words",
    "guessing": "guessing_target_words",
    "review": "review_candidates",
    "ai_candidates": "ai_confirmation_candidates",
    "teacher_candidates": "teacher_escalation_candidates",
}


def _words(result: dict, alias: str) -> set[str]:
    field = FIELD_MAP.get(alias)
    if field is None:
        raise ValueError(f"Unknown expectation field: {alias}")
    return {str(item.get("word", "")).casefold() for item in result[field]}


def _run_text(run: dict, events_path: Path) -> dict:
    if run.get("kind", "text") == "text":
        text = run["text"]
    elif run["kind"] == "paper_asset":
        passages = extract_paper_asset_passages_data(run["asset"])
        text = "\n".join(item["text"] for item in passages)
    else:
        raise ValueError(f"Unknown adversarial run kind: {run['kind']}")
    return check.check_text(
        text,
        profile=run.get("profile", "3000"),
        events_path=events_path,
    )


def _record_setup_events(events: list[dict], path: Path) -> None:
    for event in events:
        payload = make_decision_event(**event)
        append_event(payload, path)


def evaluate_case(case: dict) -> dict:
    failures = []
    with tempfile.TemporaryDirectory() as directory:
        if case.get("setup_events") is None:
            events_path = DEFAULT_EVENTS
        else:
            events_path = Path(directory) / "events.jsonl"
            _record_setup_events(case.get("setup_events") or [], events_path)
        run_summaries = []
        for index, run in enumerate(case.get("runs") or []):
            result = _run_text(run, events_path)
            actual = {}
            for alias, assertion in (run.get("expect") or {}).items():
                words = _words(result, alias)
                actual[alias] = sorted(words)
                for word in assertion.get("contains") or []:
                    if word.casefold() not in words:
                        failures.append({
                            "run": index,
                            "field": alias,
                            "assertion": "contains",
                            "word": word.casefold(),
                        })
                for word in assertion.get("excludes") or []:
                    if word.casefold() in words:
                        failures.append({
                            "run": index,
                            "field": alias,
                            "assertion": "excludes",
                            "word": word.casefold(),
                        })
            run_summaries.append({
                "profile": result["profile"],
                "material_hash": result["material_hash"],
                "actual": actual,
            })
    return {
        "id": case["id"],
        "category": case["category"],
        "passed": not failures,
        "failures": failures,
        "runs": run_summaries,
    }


def run_cases(cases: list[dict]) -> dict:
    results = [evaluate_case(case) for case in cases]
    categories = {}
    for result in results:
        bucket = categories.setdefault(result["category"], {"total": 0, "passed": 0})
        bucket["total"] += 1
        bucket["passed"] += int(result["passed"])
    return {
        "schema_version": 1,
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "summary": {
            "total": len(results),
            "passed": sum(result["passed"] for result in results),
            "failed": sum(not result["passed"] for result in results),
            "categories": categories,
        },
        "results": results,
    }


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument("--cases", type=Path, default=DEFAULT_CASES)
    parser.add_argument("--output", type=Path)
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    config = json.loads(args.cases.read_text(encoding="utf-8"))
    artifact = run_cases(config["cases"])
    payload = json.dumps(artifact, ensure_ascii=False, indent=2) + "\n"
    if args.output:
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(payload, encoding="utf-8")
    else:
        sys.stdout.write(payload)
    return 0 if artifact["summary"]["failed"] == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())
