from __future__ import annotations

import copy
import json
import os
import subprocess
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "scripts"))

from check_paper import screen_paper
from finalize_review import finalize_paper, screening_hash

EMPTY_EVENTS = ROOT / "tests" / ".empty-evolution-events.jsonl"


def screen(groups):
    return screen_paper({"paper_id": "synthetic", "groups": groups}, events_path=EMPTY_EVENTS)


def by_id(result):
    return {unit["id"]: unit["screening"] for unit in result["units"]}


def words(result, field):
    return {item["word"] for item in result[field]}


class PaperScopeTest(unittest.TestCase):
    def test_annotation_does_not_leak_across_passages(self):
        units = by_id(screen([
            {"id": "a", "passage": "A glorp（小工具）fell."},
            {"id": "b", "passage": "A glorp fell."},
        ]))
        self.assertIn("glorp", words(units["a/passage"], "annotated_oov_words"))
        self.assertIn("glorp", words(units["b/passage"], "unannotated_oov_words"))

    def test_option_annotation_only_supports_that_option(self):
        units = by_id(screen([{"id": "a", "passage": "A glorp fell.", "questions": [{
            "stem": "What fell?", "options": ["A glorp（小工具）.", "A glorp."],
        }]}]))
        self.assertIn("glorp", words(units["a/passage"], "unannotated_oov_words"))
        self.assertIn("glorp", words(units["a/question-1/option-1"], "annotated_oov_words"))
        self.assertIn("glorp", words(units["a/question-1/option-2"], "unannotated_oov_words"))

    def test_option_definition_cannot_explain_passage(self):
        units = by_id(screen([{"id": "a", "passage": "A glorp fell.", "questions": [{
            "stem": "What fell?", "options": ["Glorp means a tiny tool."],
        }]}]))
        self.assertIn("glorp", words(units["a/passage"], "unannotated_oov_words"))
        self.assertIn("glorp", words(units["a/question-1/option-1"], "review_candidates"))

    def test_passage_annotation_supports_its_questions(self):
        units = by_id(screen([{"id": "a", "passage": "A glorp（小工具）fell.", "questions": [{
            "stem": "What happened to the glorp?", "options": ["A glorp broke."],
        }]}]))
        for result in units.values():
            self.assertIn("glorp", words(result, "annotated_oov_words"))

    def test_guessing_target_is_scoped_to_its_passage_and_stem(self):
        units = by_id(screen([
            {"id": "a", "passage": "A glorp fell.", "questions": [{
                "stem": "What does the word 'glorp' in paragraph 1 probably mean?",
                "options": ["A glorp."],
            }]},
            {"id": "b", "passage": "A glorp fell."},
        ]))
        self.assertIn("glorp", words(units["a/passage"], "guessing_target_words"))
        self.assertIn("glorp", words(units["a/question-1/stem"], "guessing_target_words"))
        self.assertIn("glorp", words(units["a/question-1/option-1"], "unannotated_oov_words"))
        self.assertIn("glorp", words(units["b/passage"], "unannotated_oov_words"))

    def test_same_target_text_with_different_support_has_different_hash(self):
        a = by_id(screen([{"id": "a", "passage": "A glorp（小工具）fell.", "questions": [{"stem": "A glorp."}]}]))
        b = by_id(screen([{"id": "a", "passage": "A glorp fell.", "questions": [{"stem": "A glorp."}]}]))
        self.assertNotEqual(a["a/question-1/stem"]["material_hash"], b["a/question-1/stem"]["material_hash"])

    def test_empty_or_duplicate_groups_fail_instead_of_silently_skipping(self):
        with self.assertRaises(ValueError):
            screen([])
        with self.assertRaises(ValueError):
            screen([{"id": "a"}])
        with self.assertRaises(ValueError):
            screen([{"id": "a", "passage": "A book."}, {"id": "a", "passage": "A pen."}])

    def test_option_bank_and_nonreading_groups_are_checked(self):
        units = by_id(screen([
            {"id": "gap", "passage": "A book.", "option_bank": ["A glorp."]},
            {"id": "writing", "passage": "Describe a zorbax."},
        ]))
        self.assertIn("glorp", words(units["gap/bank-1"], "unannotated_oov_words"))
        self.assertIn("zorbax", words(units["writing/passage"], "unannotated_oov_words"))

    def test_canonical_adapter_excludes_answers_and_covers_all_groups(self):
        asset = {"schemaVersion": "paper-asset-v1", "content": {
            "groups": {
                "read": {"groupId": "read", "groupType": "reading", "passage": {"paragraphs": [{"text": "A glorp."}]}, "questionIds": ["q"]},
                "gap": {"groupId": "gap", "groupType": "gap_filling", "passage": {"paragraphs": [{"text": "A book."}]}, "optionBank": [{"text": "A zorbax."}]},
            },
            "questions": {"q": {"stem": "What fell?", "options": [{"text": "A book."}], "answer": "leaksecret", "analysis": "leaksecret"}},
        }}
        result = screen_paper(asset, events_path=EMPTY_EVENTS)
        units = by_id(result)
        self.assertEqual(result["summary"]["groups"], 2)
        self.assertIn("zorbax", words(units["gap/bank-1"], "unannotated_oov_words"))
        self.assertNotIn("leaksecret", str(result))

    def test_asset_identity_titles_and_visible_layout_text_are_preserved(self):
        asset = {"schemaVersion": "paper-asset-v1", "paper": {"paperId": "exact-paper"}, "content": {
            "blocks": [{"type": "instruction", "text": "Find the zorbax."}],
            "groups": {"a": {"groupId": "a", "groupType": "reading", "title": "Glorp", "passage": {"paragraphs": [{"text": "A book."}]}}},
        }}
        result = screen_paper(asset, events_path=EMPTY_EVENTS)
        self.assertEqual(result["paper_id"], "exact-paper")
        units = by_id(result)
        self.assertIn("glorp", words(units["a/passage"], "unannotated_oov_words"))
        self.assertIn("zorbax", words(units["supplement/asset-block-0-text"], "unannotated_oov_words"))
        self.assertEqual(result["summary"]["groups"], 1)

    def test_mirrored_continuation_starters_are_counted_once(self):
        asset = {"schemaVersion": "paper-asset-v1", "content": {
            "blocks": [{"type": "instruction", "text": "Paragraph 1: A glorp appeared."}],
            "groups": {"a": {"groupId": "a", "groupType": "writing", "writingTaskId": "w", "passage": {"paragraphs": [{"text": "A book."}]}}},
            "writingTasks": {"w": {"continuationStarters": ["A glorp appeared."]}},
        }}
        result = screen_paper(asset, events_path=EMPTY_EVENTS)
        count = sum(i["count"] for u in result["units"] for i in u["screening"]["unannotated_oov_words"] if i["word"] == "glorp")
        self.assertEqual(count, 1)
        self.assertIn("paragraph", words(by_id(result)["supplement/asset-block-0-text"], "script_allowed_words"))

    def test_evidence_is_stable_across_python_hash_seeds(self):
        code = "import json,check; print(json.dumps(check.check_text(\"women's\")[\"script_allowed_words\"], sort_keys=True))"
        outputs = [subprocess.check_output(
            [sys.executable, "-c", code], cwd=ROOT / "scripts",
            env={**os.environ, "PYTHONHASHSEED": seed}, text=True,
        ) for seed in ("1", "2")]
        self.assertEqual(outputs[0], outputs[1])
        self.assertEqual(json.loads(outputs[0])[0]["matched"], "woman")


class PaperFinalizationTest(unittest.TestCase):
    def screening_and_audit(self):
        result = screen([{"id": "a", "passage": "Students saw a glorp."}])
        audit = {
            "profile": result["profile"], "material_hash": result["material_hash"],
            "screening_sha256": screening_hash(result), "units": [],
        }
        for unit in result["units"]:
            source = unit["screening"]
            audit["units"].append({
                "id": unit["id"],
                "reviewed_oov_words": [i["word"] for i in source["unannotated_oov_words"]],
                "reviewed_allowed_words": [i["word"] for i in source["script_allowed_words"] if i["lexical_status"] not in {"curriculum", "supplement", "contraction", "evolved_allowed"}],
                "decisions": [{"target": i["id"], "outcome": "unexplained_oov", "reason": "No valid formation or explanation"} for i in source["review_candidates"]],
            })
        return result, audit

    def test_finalize_complete_paper(self):
        screening, audit = self.screening_and_audit()
        result = finalize_paper(screening, audit)
        self.assertEqual(result["workflow_stage"], "paper_ai_audited")
        self.assertEqual(result["summary"]["final_unexplained_oov_occurrences"], 1)

    def test_no_unreviewed_oov_can_be_hidden_by_completion_flag(self):
        screening, audit = self.screening_and_audit()
        audit["units"][0]["reviewed_oov_words"] = []
        with self.assertRaisesRegex(ValueError, "coverage"):
            finalize_paper(screening, audit)

    def test_changed_screening_rejects_old_audit(self):
        screening, audit = self.screening_and_audit()
        screening["units"][0]["screening"]["unannotated_oov_words"] = []
        with self.assertRaisesRegex(ValueError, "screening_sha256"):
            finalize_paper(screening, audit)

    def test_prefix_rule_hits_require_explicit_allowed_review_coverage(self):
        screening = screen_paper({"paper_id": "prefix-review", "groups": [
            {"id": "a", "passage": "malfunction"},
        ]})
        source = screening["units"][0]["screening"]
        self.assertEqual(source["script_allowed_words"][0]["lexical_status"], "approved_derivation")
        audit = {
            "profile": screening["profile"], "material_hash": screening["material_hash"],
            "screening_sha256": screening_hash(screening), "units": [{
                "id": screening["units"][0]["id"], "reviewed_oov_words": [],
                "reviewed_allowed_words": [], "decisions": [],
            }],
        }
        with self.assertRaisesRegex(ValueError, "coverage"):
            finalize_paper(screening, audit)
        audit["units"][0]["reviewed_allowed_words"] = ["malfunction"]
        result = finalize_paper(screening, audit)
        self.assertEqual(result["workflow_stage"], "paper_ai_audited")

    def test_missing_or_duplicate_unit_rejected(self):
        screening, audit = self.screening_and_audit()
        original = copy.deepcopy(audit)
        audit["units"] = []
        with self.assertRaisesRegex(ValueError, "every unit"):
            finalize_paper(screening, audit)
        original["units"].append(original["units"][0])
        with self.assertRaisesRegex(ValueError, "duplicate"):
            finalize_paper(screening, original)


if __name__ == "__main__":
    unittest.main()
