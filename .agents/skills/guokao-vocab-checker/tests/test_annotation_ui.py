from __future__ import annotations

import importlib.util
import json
import re
import tempfile
import unittest
from pathlib import Path


SKILL_ROOT = Path(__file__).resolve().parent.parent
BUILDER_PATH = SKILL_ROOT / "scripts" / "build_annotation_ui.py"
GATE_PATH = SKILL_ROOT / "scripts" / "stress_gate.py"


def load_builder():
    spec = importlib.util.spec_from_file_location("build_annotation_ui_test", BUILDER_PATH)
    module = importlib.util.module_from_spec(spec)
    assert spec.loader is not None
    spec.loader.exec_module(module)
    return module


def load_gate():
    spec = importlib.util.spec_from_file_location("stress_gate_annotation_ui_test", GATE_PATH)
    module = importlib.util.module_from_spec(spec)
    assert spec.loader is not None
    spec.loader.exec_module(module)
    return module


def extract_embedded_json(html: str, element_id: str) -> dict | list:
    match = re.search(
        rf'<script type="application/json" id="{element_id}">(.*?)</script>',
        html,
        flags=re.S,
    )
    assert match, f"missing embedded JSON #{element_id}"
    return json.loads(match.group(1))


def complete_annotations(builder, packet: dict) -> list[dict]:
    annotations = builder.empty_annotations(packet)
    for index, item in enumerate(packet["items"]):
        nonce = item["text"].split()[1]
        annotations[index] = {
            "complete": True,
            "labels": {
                "unexplained_oov": [nonce],
                "annotated_oov": ["pedestrian"],
                "definition_method": ["flume"],
                "guessing_target": ["a dab hand"],
            },
        }
    return annotations


def assignment_manifest(packet: dict) -> dict:
    return {
        "schema_version": 2,
        "assignments": [
            {
                "group": item["group"],
                "paper_id": item["paper_id"],
                "group_id": item["group_id"],
                "passage": item["passage"],
                "status": "awaiting_teacher",
                "labels": {},
            }
            for item in packet["items"]
        ],
        "replacement_assignments": [],
    }


class AnnotationUiTest(unittest.TestCase):
    def test_label_kinds_match_freeze_contract(self):
        builder = load_builder()
        gate = load_gate()
        self.assertEqual(set(builder.LABEL_KINDS), gate.LABEL_KINDS)
        self.assertEqual(
            set(builder.IDENTITY_KEYS),
            {"group", "paper_id", "group_id", "passage"},
        )

    def test_generated_html_embeds_synthetic_packet(self):
        builder = load_builder()
        packet = builder.make_synthetic_packet()
        html = builder.render_html(packet)
        embedded = extract_embedded_json(html, "packet-data")
        kinds = extract_embedded_json(html, "label-kinds")
        self.assertEqual(kinds, list(builder.LABEL_KINDS))
        self.assertEqual(len(embedded["items"]), 12)
        self.assertEqual(
            {item["group"] for item in embedded["items"]},
            {"reserve2", "blind2"},
        )
        self.assertTrue(all(
            item["paper_id"].startswith("paper-synth-")
            for item in embedded["items"]
        ))
        self.assertIn("zorbax", html)
        self.assertIn("a dab hand", html)
        self.assertIn("pedestrian", html)
        self.assertNotIn("paper-2021-yi", html)
        self.assertNotIn("ALLOW:", html)
        self.assertIn("操作说明", html)
        self.assertIn("导出标签JSON", html)
        self.assertIn("导入已有标签", html)

    def test_html_is_offline_and_self_contained(self):
        builder = load_builder()
        html = builder.render_html(builder.make_synthetic_packet())
        self.assertNotRegex(html, r"""(?:src|href)\s*=\s*['"]https?://""")
        self.assertNotIn("cdn.", html)
        self.assertIn("<style>", html)
        self.assertIn("function buildExportPayload", html)

    def test_exported_labels_are_accepted_by_gold_freeze(self):
        builder = load_builder()
        gate = load_gate()
        packet = builder.make_synthetic_packet()
        payload = builder.build_labels_payload(packet, complete_annotations(builder, packet))
        first = payload["assignments"][0]
        self.assertEqual(first["status"], "complete")
        self.assertEqual(set(first["labels"]), set(builder.LABEL_KINDS))
        self.assertIn("a dab hand", first["labels"]["guessing_target"])
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            labels_path = root / "teacher-labels.json"
            assignments_path = root / "assignments.json"
            ledger = root / "events.jsonl"
            labels_path.write_text(
                json.dumps(payload, ensure_ascii=False, indent=2) + "\n",
                encoding="utf-8",
            )
            assignments_path.write_text(
                json.dumps(assignment_manifest(packet), ensure_ascii=False, indent=2)
                + "\n",
                encoding="utf-8",
            )
            reserve = gate.record_gold_freeze(
                group="reserve2",
                labels=labels_path,
                assignments=assignments_path,
                path=ledger,
            )
            blind = gate.record_gold_freeze(
                group="blind2",
                labels=labels_path,
                assignments=assignments_path,
                path=ledger,
            )
            self.assertEqual(reserve["action"], "gold_freeze")
            self.assertEqual(blind["action"], "gold_freeze")
            self.assertEqual(reserve["labels_artifact"], "teacher-labels.json")

    def test_draft_status_is_rejected_by_gold_freeze(self):
        builder = load_builder()
        gate = load_gate()
        packet = builder.make_synthetic_packet()
        annotations = complete_annotations(builder, packet)
        annotations[0]["complete"] = False
        payload = builder.build_labels_payload(packet, annotations)
        self.assertEqual(payload["assignments"][0]["status"], "draft")
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            labels_path = root / "teacher-labels.json"
            assignments_path = root / "assignments.json"
            labels_path.write_text(
                json.dumps(payload, ensure_ascii=False, indent=2) + "\n",
                encoding="utf-8",
            )
            assignments_path.write_text(
                json.dumps(assignment_manifest(packet), ensure_ascii=False, indent=2)
                + "\n",
                encoding="utf-8",
            )
            with self.assertRaisesRegex(ValueError, "status complete"):
                gate.record_gold_freeze(
                    group="reserve2",
                    labels=labels_path,
                    assignments=assignments_path,
                    path=root / "events.jsonl",
                )

    def test_cli_writes_demo_html_from_synthetic_packet(self):
        builder = load_builder()
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / "annotation.html"
            self.assertEqual(builder.main(["--demo", "--output", str(output)]), 0)
            html = output.read_text(encoding="utf-8")
            packet = extract_embedded_json(html, "packet-data")
            self.assertEqual(packet["mode"], "synthetic_demo_without_real_exam_text")
            self.assertEqual(len(packet["items"]), 12)


if __name__ == "__main__":
    unittest.main()
