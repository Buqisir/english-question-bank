"""Run the checker over fixed DOCX or paper-asset-v1 evaluation corpora.

The emitted artifact contains source paths, paragraph ranges, hashes, counts,
and lexical findings, but never stores the passage text itself. Blind groups
require an explicit unlock flag so ordinary development cannot inspect them.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import statistics
import sys
from datetime import datetime, timezone
from pathlib import Path

from docx import Document

SCRIPT_DIR = Path(__file__).resolve().parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

import check
import stress_gate


ROOT = Path(__file__).resolve().parent.parent
DEFAULT_SOURCES = ROOT / "tests" / "evaluation_sources.json"
AUDIT_POLICY = ROOT / "references" / "CLASSIFICATION.md"


def source_root(config: dict) -> Path:
    """Relocate a corpus explicitly without changing its frozen manifest/hashes."""
    original = Path(config["root"])
    if original.exists():
        return original
    if config.get("papers") and all(p.get("source_type") == "paper_asset" for p in config["papers"]):
        override = os.environ.get("GUOKAO_PAPER_ASSET_ROOT")
        if override:
            return Path(override).expanduser()
    return original


def file_hash(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def compact_item(item: dict) -> dict:
    keep = (
        "id", "word", "count", "kind", "review_route", "lexical_status",
        "pattern_id", "definition_source", "compound_lemma", "parts",
        "root", "prefix", "expansion", "evidence_level",
        "annotated_word", "inherited_via",
    )
    return {key: item[key] for key in keep if key in item}


def needs_allowed_hit_audit(item: dict) -> bool:
    """Audit heuristic allowances, but do not reopen teacher authority."""
    return item.get("lexical_status") not in {
        "curriculum", "supplement", "contraction",
        "evolved_allowed",
    }


def _json_pointer_part(value: str) -> str:
    return str(value).replace("~", "~0").replace("/", "~1")


def _visible_segment(text: object, json_pointer: str) -> dict | None:
    normalized = " ".join(str(text or "").split())
    normalized = re.sub(r"^\[表\s*:\s*[^\]]+\]\s*", "", normalized)
    if not normalized:
        return None
    return {
        "json_pointer": json_pointer,
        "text_sha256": hashlib.sha256(normalized.encode("utf-8")).hexdigest(),
        "text": normalized,
    }


def extract_paper_asset_student_visible_data(
    asset: dict,
    *,
    group_types: set[str] | None = None,
) -> list[dict]:
    """Return only canonical fields rendered to students, in group order.

    The adapter follows explicit group/question/writing-task references instead
    of walking arbitrary JSON. Answer keys, stored analyses, provenance, import
    metadata, and unreferenced questions therefore cannot leak into evaluation.
    """
    if asset.get("schemaVersion") != "paper-asset-v1":
        raise ValueError("Expected schemaVersion paper-asset-v1")
    content = asset.get("content") or {}
    groups = content.get("groups") or {}
    questions = content.get("questions") or {}
    writing_tasks = content.get("writingTasks") or {}
    extracted = []
    for group_order, (group_key, group) in enumerate(groups.items()):
        group_type = str(group.get("groupType") or "unknown")
        if group_types is not None and group_type not in group_types:
            continue
        group_id = str(group.get("groupId") or group_key)
        group_pointer = f"/content/groups/{_json_pointer_part(group_key)}"
        segments = []
        paragraphs = (group.get("passage") or {}).get("paragraphs") or []
        for index, paragraph in enumerate(paragraphs):
            segment = _visible_segment(
                paragraph.get("text") if isinstance(paragraph, dict) else paragraph,
                f"{group_pointer}/passage/paragraphs/{index}/text",
            )
            if segment:
                segments.append(segment)
        for index, option in enumerate(group.get("optionBank") or []):
            segment = _visible_segment(
                option.get("text") if isinstance(option, dict) else option,
                f"{group_pointer}/optionBank/{index}/text",
            )
            if segment:
                segments.append(segment)
        for question_id in group.get("questionIds") or []:
            question = questions.get(question_id) or {}
            question_pointer = f"/content/questions/{_json_pointer_part(question_id)}"
            segment = _visible_segment(question.get("stem"), f"{question_pointer}/stem")
            if segment:
                segments.append(segment)
            for index, option in enumerate(question.get("options") or []):
                segment = _visible_segment(
                    option.get("text") if isinstance(option, dict) else option,
                    f"{question_pointer}/options/{index}/text",
                )
                if segment:
                    segments.append(segment)
        writing_task_id = group.get("writingTaskId")
        if writing_task_id:
            task = writing_tasks.get(writing_task_id) or {}
            task_pointer = (
                f"/content/writingTasks/{_json_pointer_part(writing_task_id)}"
            )
            if not paragraphs:
                # Canonical assets normally mirror writing material into the
                # group passage. Fall back to the task only when that rendered
                # source is absent, avoiding duplicate counts.
                fallback_field = (
                    "materialText" if task.get("materialText") else "instruction"
                )
                segment = _visible_segment(
                    task.get(fallback_field), f"{task_pointer}/{fallback_field}",
                )
                if segment:
                    segments.append(segment)
            for index, starter in enumerate(task.get("continuationStarters") or []):
                segment = _visible_segment(
                    starter, f"{task_pointer}/continuationStarters/{index}",
                )
                if segment:
                    segments.append(segment)
        if not segments:
            raise ValueError(f"Group has no student-visible text: {group_id}")
        question_numbers = [
            (questions.get(question_id) or {}).get("questionNo")
            for question_id in group.get("questionIds") or []
        ]
        question_numbers = [
            number for number in question_numbers if isinstance(number, int)
        ]
        extracted.append({
            "group_id": group_id,
            "group_type": group_type,
            "group_order": group_order,
            "first_question_no": min(question_numbers, default=None),
            "segments": segments,
            "text": "\n".join(segment["text"] for segment in segments),
        })
    return extracted


def extract_paper_asset_passages_data(asset: dict) -> list[dict]:
    """Return Reading A-D student-visible text from one paper-asset-v1 value."""
    reading_groups = extract_paper_asset_student_visible_data(
        asset, group_types={"reading"},
    )
    reading_groups.sort(key=lambda group: (
        group["first_question_no"] is None,
        group["first_question_no"] or 10_000,
        group["group_order"],
        group["group_id"],
    ))
    return [
        {
            "letter": chr(ord("A") + offset),
            "group_id": group["group_id"],
            "group_type": group["group_type"],
            "segments": group["segments"],
            "text": group["text"],
        }
        for offset, group in enumerate(reading_groups)
    ]


def extract_paper_asset_passages(path: Path) -> list[dict]:
    return extract_paper_asset_passages_data(
        json.loads(path.read_text(encoding="utf-8"))
    )


def extract_source_passages(path: Path, paper: dict) -> list[dict]:
    source_type = paper.get("source_type", "docx")
    if source_type == "docx":
        if paper.get("passage_group_ids"):
            raise ValueError("passage_group_ids are only supported for paper_asset")
        return extract_passages(path)
    if source_type == "paper_asset":
        passages = extract_paper_asset_passages(path)
        selected_ids = paper.get("passage_group_ids")
        if selected_ids is None:
            return passages
        if not isinstance(selected_ids, list) or not selected_ids:
            raise ValueError("passage_group_ids must be a non-empty list")
        if len(selected_ids) != len(set(selected_ids)):
            raise ValueError("passage_group_ids must not contain duplicates")
        asset = json.loads(path.read_text(encoding="utf-8"))
        groups = (asset.get("content") or {}).get("groups") or {}
        group_by_id = {
            str(group.get("groupId") or key): group
            for key, group in groups.items()
        }
        unknown = sorted(set(selected_ids) - set(group_by_id))
        if unknown:
            raise ValueError(
                "Unknown passage_group_ids: " + ", ".join(unknown)
            )
        nonreading = sorted(
            group_id for group_id in selected_ids
            if group_by_id[group_id].get("groupType") != "reading"
        )
        if nonreading:
            raise ValueError(
                "Selected passage_group_ids are not reading groups: "
                + ", ".join(nonreading)
            )
        passage_by_id = {item["group_id"]: item for item in passages}
        missing_readings = sorted(set(selected_ids) - set(passage_by_id))
        if missing_readings:
            raise ValueError(
                "Selected reading groups have no visible passage: "
                + ", ".join(missing_readings)
            )
        selected = set(selected_ids)
        return [item for item in passages if item["group_id"] in selected]
    raise ValueError(f"Unsupported evaluation source_type: {source_type}")


def extract_passages(path: Path) -> list[dict]:
    document = Document(path)
    paragraphs = [" ".join(item.text.split()) for item in document.paragraphs]
    section_start = next(
        index for index, text in enumerate(paragraphs)
        if "阅读理解" in text or text.startswith("第二部分 阅读")
    )
    markers = []
    cursor = section_start
    for letter in "ABCD":
        cursor = next(
            index for index in range(cursor, len(paragraphs))
            if paragraphs[index] == letter
        )
        markers.append(cursor)
        cursor += 1
    second_section = next(
        index for index in range(markers[-1] + 1, len(paragraphs))
        if paragraphs[index].startswith("第二节")
    )
    bounds = [
        (markers[0] + 1, markers[1]),
        (markers[1] + 1, markers[2]),
        (markers[2] + 1, markers[3]),
        (markers[3] + 1, second_section),
    ]
    passages = []
    for letter, (start, end) in zip("ABCD", bounds):
        text = "\n".join(item for item in paragraphs[start:end] if item)
        passages.append({
            "letter": letter,
            "paragraph_start": start,
            "paragraph_end_exclusive": end,
            "text": text,
        })
    return passages


def evaluate_passage(paper: dict, passage: dict, profile: str) -> dict:
    result = check.check_text(passage["text"], profile=profile)
    nontrivial_allowed = [
        compact_item(item) for item in result["script_allowed_words"]
        if needs_allowed_hit_audit(item)
    ]
    source_locator = None
    paragraph_range = None
    if passage.get("segments"):
        source_locator = {
            "group_id": passage.get("group_id"),
            "segments": [
                {
                    "json_pointer": segment["json_pointer"],
                    "text_sha256": segment["text_sha256"],
                }
                for segment in passage["segments"]
            ],
        }
    else:
        paragraph_range = {
            "start": passage["paragraph_start"],
            "end_exclusive": passage["paragraph_end_exclusive"],
        }
    payload = {
        "group": paper["group"],
        "paper": paper.get("paper_id") or Path(paper["file"]).stem,
        "passage": passage["letter"],
        "material_hash": result["material_hash"],
        "counts": {
            "tokens": result["total_tokens"],
            "unannotated_oov": result["unannotated_oov_count"],
            "ai_confirmation": result["pending_ai_confirmation_count"],
            "possible_teacher_escalation": result["possible_teacher_escalation_count"],
            "teacher_boundary": result["teacher_boundary_count"],
            "definitions": result["definition_method_count"],
            "guessing_targets": result["guessing_target_count"],
        },
        "unannotated_oov_words": [
            compact_item(item) for item in result["unannotated_oov_words"]
        ],
        "annotated_oov_words": [
            compact_item(item) for item in result["annotated_oov_words"]
        ],
        "ai_confirmation_candidates": [
            compact_item(item) for item in result["ai_confirmation_candidates"]
        ],
        "possible_teacher_escalations": [
            compact_item(item) for item in result["teacher_escalation_candidates"]
        ],
        "structural_compounds": [
            compact_item(item) for item in result["structural_compound_words"]
        ],
        "proper_nouns": [
            compact_item(item) for item in result["proper_nouns"]
        ],
        "definition_method_words": [
            compact_item(item) for item in result["definition_method_words"]
        ],
        "guessing_target_words": [
            compact_item(item) for item in result["guessing_target_words"]
        ],
        "nontrivial_allowed_words": nontrivial_allowed,
    }
    if source_locator is not None:
        payload["source_locator"] = source_locator
    if paragraph_range is not None:
        payload["paragraph_range"] = paragraph_range
    return payload


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument("--sources", type=Path, default=DEFAULT_SOURCES)
    parser.add_argument("--groups", nargs="+", default=["dev", "regression"])
    parser.add_argument("--profile", choices=("3000", "3100"), default="3000")
    parser.add_argument("--unlock-blind", action="store_true")
    parser.add_argument("--burned-as-regression", action="store_true")
    parser.add_argument("--gate-events", type=Path, default=stress_gate.DEFAULT_EVENTS)
    parser.add_argument("--output", type=Path)
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    requested = set(args.groups)
    config = json.loads(args.sources.read_text(encoding="utf-8"))
    valid = {paper["group"] for paper in config["papers"]}
    unknown = requested - valid
    if unknown:
        raise SystemExit(f"Unknown groups: {', '.join(sorted(unknown))}")
    sealed = valid & stress_gate.GROUPS
    if requested & sealed and not args.unlock_blind:
        raise SystemExit("Blind and reserve groups require --unlock-blind")
    if args.burned_as_regression and not requested & sealed:
        raise SystemExit("--burned-as-regression requires one sealed group")
    sealed_group = None
    gate_context = None
    evaluation_mode = "development"
    if config.get("sealed_gate") and requested & sealed:
        requested_sealed = requested & sealed
        if len(requested_sealed) != 1:
            raise SystemExit("Unlock exactly one sealed group at a time")
        if args.output is None:
            raise SystemExit("A sealed run requires --output for exposure evidence")
        requested_group = next(iter(requested_sealed))
        events = stress_gate.read_events(args.gate_events)
        if args.burned_as_regression:
            if not stress_gate.is_burned(requested_group, events):
                raise SystemExit(
                    f"{requested_group} must already be burned before regression use"
                )
            evaluation_mode = "burned_regression"
        else:
            sealed_group = requested_group
            try:
                assignments_sha256 = None
                if config.get("gold_freeze_required"):
                    assignment_name = config.get("gold_assignments_file")
                    if not assignment_name:
                        raise SystemExit(
                            "gold_freeze_required needs gold_assignments_file"
                        )
                    assignment_path = Path(assignment_name)
                    if not assignment_path.is_absolute():
                        assignment_path = args.sources.parent / assignment_path
                    assignments_sha256 = file_hash(assignment_path)
                gate_context = stress_gate.unlock_context(
                    sealed_group,
                    events,
                    require_gold_freeze=bool(config.get("gold_freeze_required")),
                    assignments_sha256=assignments_sha256,
                )
            except ValueError as exc:
                raise SystemExit(str(exc)) from exc
            evaluation_mode = "sealed_exposure"

    corpus_root = source_root(config)
    selected = [paper for paper in config["papers"] if paper["group"] in requested]
    passages = []
    sources = []
    for paper in selected:
        path = corpus_root / paper["file"]
        actual_hash = file_hash(path)
        if actual_hash != paper["sha256"]:
            raise SystemExit(f"Source hash mismatch: {path}")
        extracted = extract_source_passages(path, paper)
        expected_passages = len(paper.get("passage_group_ids") or []) or 4
        if len(extracted) != expected_passages:
            raise SystemExit(
                f"Expected {expected_passages} passages: {path}"
            )
        sources.append({
            "group": paper["group"],
            "path": str(path),
            "sha256": actual_hash,
            "source_type": paper.get("source_type", "docx"),
            **(
                {"passage_group_ids": list(paper["passage_group_ids"])}
                if paper.get("passage_group_ids") else {}
            ),
        })
        passages.extend(
            evaluate_passage(paper, passage, args.profile)
            for passage in extracted
        )

    possible_teacher = [
        item["counts"]["possible_teacher_escalation"] for item in passages
    ]
    artifact = {
        "schema_version": 1,
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "profile": args.profile,
        "audit_policy_sha256": file_hash(AUDIT_POLICY),
        "evaluation_mode": evaluation_mode,
        "groups": sorted(requested),
        "sources": sources,
        "summary": {
            "papers": len(selected),
            "passages": len(passages),
            "tokens": sum(item["counts"]["tokens"] for item in passages),
            "unannotated_oov": sum(
                item["counts"]["unannotated_oov"] for item in passages
            ),
            "ai_confirmation": sum(
                item["counts"]["ai_confirmation"] for item in passages
            ),
            "possible_teacher_escalation": sum(possible_teacher),
            "possible_teacher_median": (
                statistics.median(possible_teacher) if possible_teacher else 0
            ),
            "teacher_boundary_status": "pending_ai_audit",
            "teacher_boundary": sum(
                item["counts"]["teacher_boundary"] for item in passages
            ),
        },
        "passages": passages,
    }
    payload = json.dumps(artifact, ensure_ascii=False, indent=2) + "\n"
    if args.output:
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(payload, encoding="utf-8")
        if sealed_group is not None:
            stress_gate.record_event(
                group=sealed_group,
                action="expose",
                artifact=args.output,
                reason=f"sealed evaluation: {gate_context['reason']}",
                path=args.gate_events,
                replacement_for=gate_context.get("replacement_for"),
                require_gold_freeze=bool(config.get("gold_freeze_required")),
                assignments_sha256=assignments_sha256,
            )
    else:
        sys.stdout.write(payload)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
