"""Export fixed clean teacher-gold passages outside the reusable Skill."""

from __future__ import annotations

import argparse
import hashlib
import json
import sys
from pathlib import Path


SCRIPT_DIR = Path(__file__).resolve().parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

import evaluate_corpus


ROOT = SCRIPT_DIR.parent
DEFAULT_SOURCES = ROOT / "tests" / "stress_sources_v2.json"
DEFAULT_ASSIGNMENTS = ROOT / "tests" / "stress_gold_assignments_v2.json"


def parse_args(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output-dir", type=Path, required=True)
    parser.add_argument("--sources", type=Path, default=DEFAULT_SOURCES)
    parser.add_argument("--assignments", type=Path, default=DEFAULT_ASSIGNMENTS)
    parser.add_argument(
        "--groups", nargs="+", default=["reserve2", "blind2"],
    )
    return parser.parse_args(argv)


def main(argv=None) -> int:
    args = parse_args(argv)
    sources = json.loads(args.sources.read_text(encoding="utf-8"))
    assignments = json.loads(args.assignments.read_text(encoding="utf-8"))
    source_by_paper = {
        (item["group"], item["paper_id"]): item for item in sources["papers"]
    }
    source_root = evaluate_corpus.source_root(sources)
    args.output_dir.mkdir(parents=True, exist_ok=True)
    manifest = []
    label_slots = []
    passage_texts = []
    available_slots = (
        assignments.get("assignments", [])
        + assignments.get("replacement_assignments", [])
    )
    selected_slots = [
        slot for slot in available_slots if slot.get("group") in set(args.groups)
    ]
    if len(selected_slots) != 6 * len(set(args.groups)):
        raise ValueError("Each teacher-gold batch must contain exactly six passages")
    for order, slot in enumerate(selected_slots, 1):
        source = source_by_paper[(slot["group"], slot["paper_id"])]
        asset_path = source_root / source["file"]
        if evaluate_corpus.file_hash(asset_path) != source["sha256"]:
            raise ValueError(f"Source hash mismatch: {asset_path}")
        passages = evaluate_corpus.extract_source_passages(asset_path, source)
        passage = next(
            item for item in passages if item["group_id"] == slot["group_id"]
        )
        filename = f"{order:02d}-{slot['paper_id']}-{slot['passage']}.md"
        path = args.output_dir / filename
        path.write_text(
            f"# 教师金标准 {order:02d}\n\n"
            f"编号：`{slot['paper_id']}/{slot['passage']}`\n\n"
            f"批次：`{slot['group']}`\n\n"
            "请只依据学生可见文本独立标注，不查看任何脚本或AI检测结果。\n\n"
            "---\n\n"
            + passage["text"]
            + "\n\n---\n\n"
            "## 教师填写\n\n"
            "- 未解释超纲词：\n"
            "- 中文注释词：\n"
            "- 明确定义词：\n"
            "- 猜词题目标：\n",
            encoding="utf-8",
        )
        manifest.append({
            "group": slot["group"],
            "paper_id": slot["paper_id"],
            "passage": slot["passage"],
            "group_id": slot["group_id"],
            "file": filename,
            "sha256": hashlib.sha256(path.read_bytes()).hexdigest(),
            "source_asset_sha256": source["sha256"],
            "material_text_sha256": hashlib.sha256(
                passage["text"].encode("utf-8")
            ).hexdigest(),
        })
        passage_texts.append(passage["text"])
        label_slots.append({
            **{
                key: slot[key]
                for key in ("group", "paper_id", "group_id", "passage")
            },
            "status": "draft",
            "labels": {
                "unexplained_oov": [],
                "annotated_oov": [],
                "definition_method": [],
                "guessing_target": [],
            },
        })
    packet_meta = {
        "schema_version": 2,
        "mode": "clean_teacher_gold_without_detection_results",
        "sources_manifest": args.sources.name,
        "sources_manifest_sha256": hashlib.sha256(
            args.sources.read_bytes()
        ).hexdigest(),
        "assignments_manifest": args.assignments.name,
        "assignments_manifest_sha256": hashlib.sha256(
            args.assignments.read_bytes()
        ).hexdigest(),
        "groups": list(dict.fromkeys(args.groups)),
    }
    (args.output_dir / "packet-manifest.json").write_text(
        json.dumps({**packet_meta, "items": manifest}, ensure_ascii=False, indent=2)
        + "\n",
        encoding="utf-8",
    )
    # 含学生可见正文的整包 JSON，供离线标注界面使用；仍不附带任何检测结果。
    packet_items = []
    for item, slot_text in zip(manifest, passage_texts, strict=True):
        packet_items.append({**item, "text": slot_text})
    (args.output_dir / "teacher-gold-packet.json").write_text(
        json.dumps({**packet_meta, "items": packet_items}, ensure_ascii=False, indent=2)
        + "\n",
        encoding="utf-8",
    )
    (args.output_dir / "teacher-labels-template.json").write_text(
        json.dumps({
            "schema_version": 2,
            "instructions": (
                "Fill all four arrays and change every status to complete before freeze."
            ),
            "assignments": label_slots,
        }, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    (args.output_dir / "填写说明.md").write_text(
        "# 高考3000词检测器第二轮教师盲标\n\n"
        "本包共12篇，未附带任何脚本或AI检测标记。请逐篇填写四类词；没有时写“无”。"
        "完成Markdown后可直接把整个文件夹交回；若填写JSON模板，请把每项 `status` "
        "改为 `complete`，四类均保留数组。\n\n"
        "推荐用法：用同目录的 `teacher-gold-packet.json` 生成离线标注页"
        "（`scripts/build_annotation_ui.py --packet teacher-gold-packet.json`），"
        "点选词汇后导出标签 JSON，再交给 `stress_gate.py freeze`。"
        "不要把学生可见正文写回 Skill 目录。\n\n"
        "四类口径：未解释超纲词、中文注释词、明确定义词、猜词题目标。\n",
        encoding="utf-8",
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
