"""Structure-only preflight for v2 sealed sources; never runs vocabulary checks."""

from __future__ import annotations

import argparse
import hashlib
import json
import sys
from datetime import datetime, timezone
from pathlib import Path


SCRIPT_DIR = Path(__file__).resolve().parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

import evaluate_corpus


ROOT = SCRIPT_DIR.parent
DEFAULT_SOURCES = ROOT / "tests" / "stress_sources_v2.json"
DEFAULT_PRIOR_SOURCES = ROOT / "tests" / "stress_sources.json"
DEFAULT_OUTPUT = ROOT / "reports" / "stress-sources-v2-preflight.json"
NEW_GROUPS = {"reserve2", "reserve3"}


def file_hash(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def _source_records(config: dict, *, verify_hashes: bool = True) -> list[dict]:
    root = evaluate_corpus.source_root(config)
    records = []
    seen_keys = set()
    for paper in config.get("papers", []):
        if paper.get("source_type") != "paper_asset":
            raise ValueError("Stress v2 preflight only accepts paper_asset sources")
        path = root / paper["file"]
        actual_hash = file_hash(path)
        if verify_hashes and actual_hash != paper.get("sha256"):
            raise ValueError(f"Source hash mismatch: {path}")
        asset = json.loads(path.read_text(encoding="utf-8"))
        if asset.get("schemaVersion") != "paper-asset-v1":
            raise ValueError(f"Expected paper-asset-v1: {path}")
        groups = (asset.get("content") or {}).get("groups") or {}
        group_by_id = {
            str(group.get("groupId") or key): group
            for key, group in groups.items()
        }
        requested = paper.get("passage_group_ids")
        if requested is None:
            requested = [
                item["group_id"]
                for item in evaluate_corpus.extract_paper_asset_passages_data(asset)
            ]
        if not isinstance(requested, list) or not requested:
            raise ValueError(f"Empty passage_group_ids: {paper['paper_id']}")
        if len(requested) != len(set(requested)):
            raise ValueError(f"Duplicate passage_group_ids: {paper['paper_id']}")
        missing = sorted(set(requested) - set(group_by_id))
        if missing:
            raise ValueError(
                f"Unknown passage_group_ids for {paper['paper_id']}: "
                + ", ".join(missing)
            )
        nonreading = sorted(
            group_id for group_id in requested
            if group_by_id[group_id].get("groupType") != "reading"
        )
        if nonreading:
            raise ValueError(
                f"Non-reading passage_group_ids for {paper['paper_id']}: "
                + ", ".join(nonreading)
            )
        passages = {
            item["group_id"]: item
            for item in evaluate_corpus.extract_paper_asset_passages_data(asset)
        }
        for group_id in requested:
            if group_id not in passages or not passages[group_id]["text"].strip():
                raise ValueError(
                    f"Empty student-visible text: {paper['paper_id']}/{group_id}"
                )
            key = (paper["paper_id"], group_id)
            if key in seen_keys:
                raise ValueError(f"Duplicate selected passage: {key}")
            seen_keys.add(key)
            records.append({
                "group": paper["group"],
                "paper_id": paper["paper_id"],
                "group_id": group_id,
                "source_asset_sha256": actual_hash,
                "material_text_sha256": hashlib.sha256(
                    passages[group_id]["text"].encode("utf-8")
                ).hexdigest(),
            })
    return records


def validate_sources(sources: Path, prior_sources: Path) -> dict:
    config = json.loads(sources.read_text(encoding="utf-8"))
    if config.get("schema_version") != 2:
        raise ValueError("Expected stress source manifest schema_version 2")
    records = _source_records(config)
    prior_config = json.loads(prior_sources.read_text(encoding="utf-8"))
    prior_records = _source_records(prior_config)
    required = config.get("required_passages_by_group") or {}
    counts = {}
    for item in records:
        counts[item["group"]] = counts.get(item["group"], 0) + 1
    if counts != required:
        raise ValueError(f"Selected passage counts do not match manifest: {counts}")

    prior_keys = {
        (item["paper_id"], item["group_id"]) for item in prior_records
    }
    prior_text_hashes = {item["material_text_sha256"] for item in prior_records}
    overlaps = [
        {
            "group": item["group"],
            "paper_id": item["paper_id"],
            "group_id": item["group_id"],
        }
        for item in records
        if item["group"] in NEW_GROUPS
        and (
            (item["paper_id"], item["group_id"]) in prior_keys
            or item["material_text_sha256"] in prior_text_hashes
        )
    ]
    if overlaps:
        raise ValueError("New sealed passages overlap with v1 stress sources")

    blind2_records = [item for item in records if item["group"] == "blind2"]
    inherited_blind2 = [
        item for item in blind2_records
        if (item["paper_id"], item["group_id"]) in prior_keys
    ]
    if len(inherited_blind2) != len(blind2_records):
        raise ValueError("blind2 must exactly preserve the unexposed v1 passages")

    new_records = [item for item in records if item["group"] in NEW_GROUPS]
    new_text_hashes = [item["material_text_sha256"] for item in new_records]
    if len(new_text_hashes) != len(set(new_text_hashes)):
        raise ValueError("New sealed batches contain duplicate student-visible text")

    return {
        "schema_version": 2,
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "mode": "structure_only_no_vocabulary_detection",
        "status": "pass",
        "sources_manifest": sources.name,
        "sources_manifest_sha256": file_hash(sources),
        "prior_sources_manifest": prior_sources.name,
        "prior_sources_manifest_sha256": file_hash(prior_sources),
        "selected_passages": counts,
        "new_batch_overlap_with_v1": overlaps,
        "inherited_blind2_passages": len(inherited_blind2),
        "records": records,
    }


def parse_args(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--sources", type=Path, default=DEFAULT_SOURCES)
    parser.add_argument("--prior-sources", type=Path, default=DEFAULT_PRIOR_SOURCES)
    parser.add_argument("--output", type=Path, default=DEFAULT_OUTPUT)
    return parser.parse_args(argv)


def main(argv=None) -> int:
    args = parse_args(argv)
    result = validate_sources(args.sources, args.prior_sources)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(
        json.dumps(result, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
