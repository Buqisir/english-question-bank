"""Capture immutable hashes for a vocabulary stress-test freeze point."""

from __future__ import annotations

import argparse
import hashlib
import json
import platform
from datetime import datetime, timezone
from pathlib import Path


ROOT = Path(__file__).resolve().parent.parent
DEFAULT_OUTPUT = ROOT / "reports" / "stress-baseline-v1.json"
DEFAULT_OUTPUT_V2 = ROOT / "reports" / "stress-baseline-v2.json"

ALGORITHM_FILES = (
    "scripts/check.py",
    "scripts/evolution.py",
    "scripts/finalize_review.py",
    "scripts/review.py",
    "data/curriculum_3000.json",
    "data/derivation_additions_v1_reviewed.json",
    "data/evolution_events.jsonl",
    "data/word_families_3000.json",
    "data/word_families.json",
    "references/CLASSIFICATION.md",
)

HARNESS_FILES = (
    "scripts/evaluate_corpus.py",
    "scripts/build_adversarial_cases.py",
    "scripts/run_adversarial.py",
    "scripts/merge_ai_audits.py",
    "scripts/stress_gate.py",
    "scripts/check_import_fidelity.py",
    "scripts/build_stress_artifacts.py",
    "scripts/export_teacher_gold_packet.py",
    "tests/adversarial_cases.json",
    "tests/stress_failure_registry.json",
    "tests/stress_fidelity_sources.json",
    "tests/stress_sources.json",
    "tests/stress_gold_assignments.json",
    "references/EVALUATION.md",
)

HARNESS_FILES_V2 = (
    "SKILL.md",
    "scripts/preflight_stress_sources.py",
    "scripts/build_stress_artifacts_v2.py",
    "tests/stress_sources_v2.json",
    "tests/stress_gold_assignments_v2.json",
    "tests/stress_v2_source_observations.json",
)


def hash_file(relative_path: str) -> dict:
    path = ROOT / relative_path
    if not path.is_file():
        raise FileNotFoundError(path)
    return {
        "path": relative_path,
        "sha256": hashlib.sha256(path.read_bytes()).hexdigest(),
        "bytes": path.stat().st_size,
    }


def capture(
    label: str = "post-red-fix-pre-sealed-v1", *, include_v2: bool = False,
) -> dict:
    return {
        "schema_version": 2 if include_v2 else 1,
        "captured_at": datetime.now(timezone.utc).isoformat(),
        "freeze_label": label,
        "default_profile": "3000",
        "legacy_profile": "3100",
        "pre_stress_existing_test_count": 82,
        "environment": {
            "python_version": platform.python_version(),
            "english_words_snapshot_sha256": hash_file(
                "data/english_words_snapshot.txt"
            )["sha256"],
        },
        "algorithm": [hash_file(item) for item in ALGORITHM_FILES],
        "stress_harness": [
            hash_file(item) for item in (
                HARNESS_FILES + (HARNESS_FILES_V2 if include_v2 else ())
            )
        ],
        "tests": [
            hash_file(str(path.relative_to(ROOT)))
            for path in sorted((ROOT / "tests").glob("test_*.py"))
        ],
    }


def parse_args(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path)
    parser.add_argument("--label", default="post-red-fix-pre-sealed-v1")
    parser.add_argument("--include-v2", action="store_true")
    return parser.parse_args(argv)


def main(argv=None) -> int:
    args = parse_args(argv)
    output = args.output or (DEFAULT_OUTPUT_V2 if args.include_v2 else DEFAULT_OUTPUT)
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(
        json.dumps(
            capture(args.label, include_v2=args.include_v2),
            ensure_ascii=False,
            indent=2,
        ) + "\n",
        encoding="utf-8",
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
