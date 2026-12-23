from __future__ import annotations

import copy
import hashlib
import importlib.util
import json
import tempfile
import unittest
from pathlib import Path


SKILL_ROOT = Path(__file__).resolve().parent.parent
MODULE_PATH = SKILL_ROOT / "scripts" / "merge_ai_audits.py"


def load_merger():
    spec = importlib.util.spec_from_file_location("merge_ai_audits_test", MODULE_PATH)
    module = importlib.util.module_from_spec(spec)
    assert spec.loader is not None
    spec.loader.exec_module(module)
    return module


class MergeAiAuditsTest(unittest.TestCase):
    def setUp(self):
        self.screening = {
            "schema_version": 1,
            "profile": "3000",
            "audit_policy_sha256": "p" * 64,
            "passages": [{
                "paper": "paper-one",
                "passage": "A",
                "material_hash": "m" * 64,
                "counts": {"tokens": 20},
                "unannotated_oov_words": [{"word": "glorp", "count": 1}],
                "ai_confirmation_candidates": [{
                    "id": "C1", "word": "headline", "count": 1,
                    "kind": "compound",
                }],
                "possible_teacher_escalations": [],
                "nontrivial_allowed_words": [{
                    "word": "books", "count": 1,
                    "lexical_status": "explicit_family",
                }],
                "definition_method_words": [],
                "annotated_oov_words": [],
                "guessing_target_words": [],
            }],
        }
        payload = json.dumps(self.screening, sort_keys=True).encode()
        self.screening_sha = hashlib.sha256(payload).hexdigest()
        self.base_audit = {
            "schema_version": 1,
            "reviewer_id": "A",
            "auditor": {"model": "test-model-a", "session": "session-a"},
            "profile": "3000",
            "audit_policy_sha256": "p" * 64,
            "source_artifact_sha256": self.screening_sha,
            "passages": [{
                "paper": "paper-one", "passage": "A",
                "material_hash": "m" * 64,
                "decisions": [
                    {"target": "C1", "outcome": "allow_current", "reason": "clear compound"},
                    {"target": "OOV:glorp", "outcome": "unexplained_oov", "reason": "no explanation"},
                ],
                "allowed_hit_findings": [],
                "rule_defects": [],
            }],
        }

    def independent_b(self, audit=None):
        audit_b = copy.deepcopy(audit if audit is not None else self.base_audit)
        audit_b["reviewer_id"] = "B"
        audit_b["auditor"] = {"model": "test-model-b", "session": "session-b"}
        return audit_b

    def test_disagreements_become_teacher_boundaries(self):
        merger = load_merger()
        audit_a = copy.deepcopy(self.base_audit)
        audit_a["passages"][0]["allowed_hit_findings"] = [{
            "target": "ALLOW:books", "outcome": "unexplained_oov",
            "reason": "unsafe allowance",
        }]
        audit_b = self.independent_b()
        audit_b["passages"][0]["decisions"][1] = {
            "target": "OOV:glorp", "outcome": "allow_current",
            "reason": "looks like a name",
        }

        merged = merger.merge_audits(self.screening, audit_a, audit_b, self.screening_sha)

        passage = merged["passages"][0]
        self.assertEqual(
            {item["target"] for item in passage["teacher_boundary_items"]},
            {"OOV:glorp", "ALLOW:books"},
        )
        self.assertEqual(
            [item["word"] for item in passage["ai_allowed_current_words"]],
            ["headline"],
        )
        self.assertEqual(merged["summary"]["teacher_boundary"], 2)

    def test_each_reviewer_must_cover_every_candidate_and_oov(self):
        merger = load_merger()
        audit_a = copy.deepcopy(self.base_audit)
        audit_b = self.independent_b()
        audit_b["passages"][0]["decisions"] = audit_b["passages"][0]["decisions"][:1]
        with self.assertRaisesRegex(ValueError, "missing targets"):
            merger.merge_audits(self.screening, audit_a, audit_b, self.screening_sha)

    def test_candidate_word_is_not_duplicated_as_a_second_oov_teacher_task(self):
        merger = load_merger()
        screening = copy.deepcopy(self.screening)
        screening["passages"][0]["unannotated_oov_words"].append({
            "word": "headline", "count": 1,
        })
        required, _ = merger._screening_targets(screening["passages"][0])
        self.assertIn("C1", required)
        self.assertNotIn("OOV:headline", required)

    def test_audit_must_bind_to_exact_screening_hash(self):
        merger = load_merger()
        audit_a = copy.deepcopy(self.base_audit)
        audit_b = self.independent_b()
        audit_b["source_artifact_sha256"] = "0" * 64
        with self.assertRaisesRegex(ValueError, "source artifact hash"):
            merger.merge_audits(self.screening, audit_a, audit_b, self.screening_sha)

    def test_audit_must_bind_to_frozen_review_policy(self):
        merger = load_merger()
        audit_a = copy.deepcopy(self.base_audit)
        audit_b = self.independent_b()
        audit_b["audit_policy_sha256"] = "x" * 64
        with self.assertRaisesRegex(ValueError, "policy hash"):
            merger.merge_audits(self.screening, audit_a, audit_b, self.screening_sha)

    def test_rule_defect_requires_two_reviewer_consensus(self):
        merger = load_merger()
        audit_a = copy.deepcopy(self.base_audit)
        audit_b = self.independent_b()
        audit_a["passages"][0]["rule_defects"] = [{
            "type": "family_overreach", "word": "books", "reason": "A concern",
        }]
        merged = merger.merge_audits(self.screening, audit_a, audit_b, self.screening_sha)
        self.assertEqual(merged["rule_defects"], [])
        self.assertEqual(merged["summary"]["rule_defects"], 0)
        self.assertEqual(len(merged["rule_defect_disagreements"]), 1)

        audit_b["passages"][0]["rule_defects"] = [{
            "type": "family_overreach", "word": "books", "reason": "B concern",
        }]
        merged = merger.merge_audits(self.screening, audit_a, audit_b, self.screening_sha)
        self.assertEqual(len(merged["rule_defects"]), 1)
        self.assertEqual(merged["rule_defects"][0]["word"], "books")

    def test_consensus_source_defect_is_not_counted_as_algorithm_rule_defect(self):
        merger = load_merger()
        audit_a = copy.deepcopy(self.base_audit)
        audit_b = self.independent_b()
        defect = {
            "type": "source_token_fusion", "word": "cellshydrogen",
            "reason": "source words were joined",
        }
        audit_a["passages"][0]["rule_defects"] = [defect]
        audit_b["passages"][0]["rule_defects"] = [defect]
        merged = merger.merge_audits(self.screening, audit_a, audit_b, self.screening_sha)
        self.assertEqual(merged["summary"]["rule_defects"], 0)
        self.assertEqual(merged["summary"]["source_data_defects"], 1)
        self.assertEqual(len(merged["source_data_defects"]), 1)

    def test_consensus_source_pollution_does_not_create_teacher_vocabulary_task(self):
        merger = load_merger()
        audit_a = copy.deepcopy(self.base_audit)
        audit_b = self.independent_b()
        audit_b["passages"][0]["decisions"][1] = {
            "target": "OOV:glorp", "outcome": "allow_current",
            "reason": "not an independent lexical word",
        }
        defect = {
            "type": "source_token_fusion", "word": "glorp",
            "reason": "source words were joined",
        }
        audit_a["passages"][0]["rule_defects"] = [defect]
        audit_b["passages"][0]["rule_defects"] = [defect]
        merged = merger.merge_audits(self.screening, audit_a, audit_b, self.screening_sha)
        passage = merged["passages"][0]
        self.assertEqual(passage["teacher_boundary_items"], [])
        self.assertEqual(passage["source_data_issue_words"][0]["word"], "glorp")

    def test_identical_auditor_model_and_session_are_rejected(self):
        merger = load_merger()
        audit_a = copy.deepcopy(self.base_audit)
        audit_b = copy.deepcopy(self.base_audit)
        audit_b["reviewer_id"] = "B"
        with self.assertRaisesRegex(ValueError, "not independent"):
            merger.merge_audits(self.screening, audit_a, audit_b, self.screening_sha)

    def test_legacy_audits_require_flag_and_record_unverified_independence(self):
        merger = load_merger()
        audit_a = copy.deepcopy(self.base_audit)
        audit_a.pop("auditor")
        audit_b = self.independent_b()
        audit_b.pop("auditor")
        with self.assertRaisesRegex(ValueError, "auditor metadata"):
            merger.merge_audits(self.screening, audit_a, audit_b, self.screening_sha)
        merged = merger.merge_audits(
            self.screening, audit_a, audit_b, self.screening_sha,
            allow_legacy=True,
        )
        self.assertEqual(merged["independence"], "legacy_unverified")

    def test_agreement_rate_counts_per_word_decisions(self):
        merger = load_merger()
        audit_a = copy.deepcopy(self.base_audit)
        audit_b = self.independent_b()
        merged = merger.merge_audits(self.screening, audit_a, audit_b, self.screening_sha)
        self.assertEqual(merged["independence"], "verified")
        self.assertEqual(merged["agreement"]["total_decisions"], 2)
        self.assertEqual(merged["agreement"]["agreed_decisions"], 2)
        self.assertEqual(merged["agreement"]["agreement_rate"], 1.0)
        self.assertEqual(merged["agreement"]["cohens_kappa"], 1.0)

        audit_b["passages"][0]["decisions"][1] = {
            "target": "OOV:glorp", "outcome": "allow_current",
            "reason": "looks like a name",
        }
        merged = merger.merge_audits(self.screening, audit_a, audit_b, self.screening_sha)
        self.assertEqual(merged["agreement"]["total_decisions"], 2)
        self.assertEqual(merged["agreement"]["agreed_decisions"], 1)
        self.assertEqual(merged["agreement"]["agreement_rate"], 0.5)


if __name__ == "__main__":
    unittest.main()
