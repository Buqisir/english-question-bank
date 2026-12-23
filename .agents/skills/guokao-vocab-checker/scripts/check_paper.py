"""Screen a paper as separate passages, stems and options with scoped evidence."""

from __future__ import annotations

import argparse
import hashlib
import json
import sys
from pathlib import Path

import check
from evolution import DEFAULT_EVENTS


def content_hash(value: object) -> str:
    return hashlib.sha256(json.dumps(
        value, ensure_ascii=False, sort_keys=True, separators=(",", ":"),
    ).encode("utf-8")).hexdigest()


def from_paper_asset(asset: dict) -> dict:
    # Reuse the tested student-visible adapter, including its explicit reference
    # traversal. Import lazily so plain-text JSON does not require python-docx.
    from evaluate_corpus import extract_paper_asset_student_visible_data

    groups = []
    mirrored_starters = []
    for source in extract_paper_asset_student_visible_data(asset):
        passage = []
        questions = {}
        option_bank = []
        original_key, original_group = next(
            (key, value) for key, value in asset["content"]["groups"].items()
            if str(value.get("groupId") or key) == source["group_id"]
        )
        if original_group.get("title"):
            passage.append(str(original_group["title"]))
        for segment in source["segments"]:
            pointer = segment["json_pointer"]
            if pointer.startswith("/content/questions/"):
                question_key = pointer.split("/")[3]
                question = questions.setdefault(question_key, {
                    "id": question_key, "stem": "", "options": [],
                })
                if pointer.endswith("/stem"):
                    question["stem"] = segment["text"]
                else:
                    question["options"].append(segment["text"])
            elif "/optionBank/" in pointer:
                option_bank.append(segment["text"])
            else:
                passage.append(segment["text"])
                if "/continuationStarters/" in pointer:
                    mirrored_starters.append(segment["text"])
        groups.append({
            "id": source["group_id"],
            "passage": "\n".join(passage),
            "questions": list(questions.values()),
            "option_bank": option_bank,
            "source_segments": ([{
                "json_pointer": "/content/groups/" + original_key.replace("~", "~0").replace("/", "~1") + "/title",
                "text_sha256": hashlib.sha256(str(original_group["title"]).encode("utf-8")).hexdigest(),
            }] if original_group.get("title") else []) + [
                {k: segment[k] for k in ("json_pointer", "text_sha256")}
                for segment in source["segments"]
            ],
        })
    supplemental = []
    for index, block in enumerate(asset["content"].get("blocks", [])):
        if block.get("type") not in {"partHeading", "sectionHeading", "instruction", "answerBox"}:
            continue
        for field in ("text", "label"):
            original = block.get(field)
            if not isinstance(original, str) or not original.strip():
                continue
            text = original
            # Continuation starters are mirrored into layout instructions in
            # canonical assets. Count their canonical task text once, retaining
            # any additional labels/instructions in the layout block.
            for starter in mirrored_starters:
                text = text.replace(starter, " " * len(starter))
            if text.strip():
                supplemental.append({
                    "id": f"asset-block-{index}-{field}", "text": text,
                    "source_pointer": f"/content/blocks/{index}/{field}",
                    "source_sha256": hashlib.sha256(original.encode("utf-8")).hexdigest(),
                })
    return {
        "paper_id": (asset.get("paper") or {}).get("paperId") or asset.get("paperId", "paper-asset"),
        "groups": groups, "supplemental_texts": supplemental,
    }


def screen_paper(
    paper: dict,
    profile: str = "3000",
    *,
    events_path: Path | str = DEFAULT_EVENTS,
    advisory_history_path: Path | str | None = None,
) -> dict:
    if paper.get("schemaVersion") == "paper-asset-v1":
        paper = from_paper_asset(paper)
    groups = paper.get("groups")
    if not isinstance(groups, list) or not groups:
        raise ValueError("Expected a non-empty groups list; do not concatenate a whole paper")
    units = []
    seen_groups = set()

    def text_value(value: object, location: str) -> str:
        if not isinstance(value, str):
            raise ValueError(f"Expected text at {location}")
        return value

    for group in groups:
        group_id = group.get("id")
        if not isinstance(group_id, str) or not group_id.strip() or group_id in seen_groups:
            raise ValueError("Every group needs a unique non-empty id")
        seen_groups.add(group_id)
        passage = text_value(group.get("passage", ""), f"{group_id}/passage")
        questions = group.get("questions", [])
        if not isinstance(questions, list):
            raise ValueError(f"Expected questions list: {group_id}")
        stems = "\n".join(text_value(q.get("stem", ""), group_id) for q in questions)
        before = len(units)

        def add(unit_id: str, role: str, text: str, guessing: str = "") -> None:
            if not text.strip():
                return
            support = passage if role == "passage" else "\n".join((passage, text))
            result = check.check_text(
                text, profile=profile, events_path=events_path,
                advisory_history_path=advisory_history_path,
                context_text=support, guessing_text=guessing,
            )
            units.append({
                "id": unit_id, "group_id": group_id, "role": role,
                "source_text_sha256": hashlib.sha256(text.encode("utf-8")).hexdigest(),
                "screening": result,
            })

        add(f"{group_id}/passage", "passage", passage, stems)
        question_ids = set()
        for number, question in enumerate(questions, 1):
            question_id = str(question.get("id", number))
            if not question_id.strip() or question_id in question_ids:
                raise ValueError(f"Duplicate or empty question id: {group_id}/{question_id}")
            question_ids.add(question_id)
            prefix = f"{group_id}/question-{question_id}"
            add(prefix + "/stem", "stem", text_value(question.get("stem", ""), prefix), stems)
            options = question.get("options", [])
            if not isinstance(options, list):
                raise ValueError(f"Expected options list: {prefix}")
            for index, option in enumerate(options, 1):
                add(f"{prefix}/option-{index}", "option", text_value(option, prefix))
        option_bank = group.get("option_bank", [])
        if not isinstance(option_bank, list):
            raise ValueError(f"Expected option_bank list: {group_id}")
        for index, option in enumerate(option_bank, 1):
            add(f"{group_id}/bank-{index}", "option", text_value(option, group_id))
        if len(units) == before:
            raise ValueError(f"Group has no student-visible text: {group_id}")

    if len({unit["id"] for unit in units}) != len(units):
        raise ValueError("Unit ids collide; use unambiguous group and question ids")
    supplemental = paper.get("supplemental_texts", [])
    if not isinstance(supplemental, list):
        raise ValueError("Expected supplemental_texts list")
    for item in supplemental:
        item_id = item.get("id")
        if not isinstance(item_id, str) or not item_id.strip():
            raise ValueError("Supplemental text requires a non-empty id")
        text = text_value(item.get("text"), item_id)
        if not text.strip():
            raise ValueError(f"Empty supplemental text: {item_id}")
        units.append({
            "id": "supplement/" + item_id, "group_id": None, "role": "instruction",
            "source_text_sha256": hashlib.sha256(text.encode("utf-8")).hexdigest(),
            "source_pointer": item.get("source_pointer"),
            "source_field_sha256": item.get("source_sha256"),
            "screening": check.check_text(
                text, profile=profile, events_path=events_path,
                advisory_history_path=advisory_history_path,
                context_text=text, guessing_text="",
            ),
        })
    if len({unit["id"] for unit in units}) != len(units):
        raise ValueError("Supplemental unit ids collide")
    return {
        "schema_version": 1,
        "workflow_stage": "paper_script_screening",
        "requires_ai_audit": True,
        "profile": profile,
        "paper_id": paper.get("paper_id", "paper"),
        "material_hash": content_hash(paper),
        "scope_policy": "passage_support_with_local_stem_or_option; no_cross_group_support",
        "groups": [{"id": g["id"], "source_segments": g.get("source_segments", [])} for g in groups],
        "units": units,
        "summary": {
            "groups": len(groups), "units": len(units),
            "supplemental_units": len(supplemental),
            "tokens": sum(u["screening"]["total_tokens"] for u in units),
            "raw_oov_occurrences": sum(u["screening"]["unannotated_oov_count"] for u in units),
            "review_candidates": sum(len(u["screening"]["review_candidates"]) for u in units),
        },
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", type=Path, help="Structured paper JSON or paper-asset-v1; default stdin")
    parser.add_argument("--profile", choices=("3000", "3100"), default="3000")
    parser.add_argument("--output", type=Path)
    args = parser.parse_args(argv)
    paper = json.loads(args.input.read_text(encoding="utf-8") if args.input else sys.stdin.read())
    result = screen_paper(paper, args.profile)
    output = json.dumps(result, ensure_ascii=False, indent=2) + "\n"
    if args.output:
        args.output.write_text(output, encoding="utf-8")
    else:
        print(output, end="")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
