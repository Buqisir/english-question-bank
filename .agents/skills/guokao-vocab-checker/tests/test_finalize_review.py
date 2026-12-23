from __future__ import annotations

import json
import sys
import tempfile
import unittest
from unittest.mock import patch
from pathlib import Path


SKILL_ROOT = Path(__file__).resolve().parent.parent
EMPTY_EVENTS = SKILL_ROOT / "tests" / ".empty-evolution-events.jsonl"
sys.path.insert(0, str(SKILL_ROOT / "scripts"))

import check
from evolution import append_event, make_decision_event
from finalize_review import append_advisory_history, finalize


class FinalizeReviewTest(unittest.TestCase):
    def test_wrong_automatic_family_can_be_recovered_in_current_material(self):
        # The recovery seam: the strict router can still auto-allow a wrong
        # formation edge (here `shes` — MorphyNet mislemmatizes 'ashes' as
        # a+shes, so 'shes' inherits a she-lemma). The AI audit is the
        # checkpoint that must catch and recover it.
        screening = check.check_text("Check the shes. The shes changed.", events_path=EMPTY_EVENTS)
        hit = next(i for i in screening["script_allowed_words"] if i["word"] == "shes")
        self.assertEqual(hit["lexical_status"], "inflection")
        result = finalize(screening, {
            "profile": "3000", "material_hash": screening["material_hash"],
            "decisions": [{"target": "ALLOW:shes", "outcome": "unexplained_oov", "reason": "Verified MorphyNet ghost lemma 'shes' is not a real inflection of she; no independent curriculum or teacher allowance"}],
        })
        self.assertEqual(result["final_unexplained_oov_count"], 2)
        self.assertTrue(result["final_unexplained_oov_words"][0]["recovered_from_script_allowance"])

    def test_ai_cannot_reverse_a_teacher_approved_compound(self):
        with tempfile.TemporaryDirectory() as tmp:
            ledger = Path(tmp) / "events.jsonl"
            append_event(make_decision_event(
                action="approve_compound", profile="3000", word="wildfire",
                parts=["wild", "fire"], reason="Teacher reviewed the compound",
            ), ledger)
            original = ledger.read_bytes()
            screening = check.check_text("A wildfire spread.", events_path=ledger)
            with self.assertRaisesRegex(ValueError, "teacher-approved"):
                finalize(screening, {
                    "profile": "3000", "material_hash": screening["material_hash"],
                    "decisions": [{"target": "ALLOW:wildfire", "outcome": "unexplained_oov", "reason": "AI disagrees with the existing teacher decision"}],
                })
            self.assertEqual(ledger.read_bytes(), original)

    def test_confirmed_source_issue_is_separate_from_vocab_and_teacher_tasks(self):
        screening = check.check_text("An inferredd idea.", events_path=EMPTY_EVENTS)
        result = finalize(screening, {
            "profile": "3000", "material_hash": screening["material_hash"],
            "decisions": [{"target": "OOV:inferredd", "outcome": "source_issue", "source_issue_type": "source_spelling", "suggested_correction": "inferred", "reason": "Verified the original document contains an extra terminal d"}],
        })
        self.assertEqual(result["final_unexplained_oov_count"], 0)
        self.assertEqual(result["teacher_boundary_count"], 0)
        self.assertEqual(result["source_issue_count"], 1)
        self.assertEqual(result["source_issue_items"][0]["word"], "inferredd")

    def test_false_prefix_application_can_be_corrected_without_revoking_rule(self):
        with tempfile.TemporaryDirectory() as tmp:
            ledger = Path(tmp) / "events.jsonl"
            append_event(make_decision_event(
                action="approve_prefix", profile="3000", affix="re",
                reason="Synthetic approval of the prefix, not retail",
            ), ledger)
            original = ledger.read_bytes()
            screening = check.check_text("retail", events_path=ledger)
            self.assertEqual(screening["script_allowed_words"][0]["lexical_status"], "approved_derivation")
            result = finalize(screening, {
                "profile": "3000", "material_hash": screening["material_hash"],
                "decisions": [{"target": "ALLOW:retail", "outcome": "unexplained_oov", "reason": "Retail is not re- plus the curriculum noun tail; approval of re- does not approve this false split."}],
            })
            self.assertEqual(result["final_unexplained_oov_count"], 1)
            self.assertEqual(ledger.read_bytes(), original)

    def test_source_issue_requires_an_explicit_supported_issue_type(self):
        screening = check.check_text("A glorp.", events_path=EMPTY_EVENTS)
        with self.assertRaisesRegex(ValueError, "source_issue_type"):
            finalize(screening, {"profile": "3000", "material_hash": screening["material_hash"], "decisions": [{"target": "OOV:glorp", "outcome": "source_issue", "reason": "unknown is not proof of a typo"}]})

    def test_source_seam_decision_does_not_leak_to_same_spelling_in_new_material(self):
        for profile in ("3000", "3100"):
            with self.subTest(profile=profile):
                seam = check.check_text(
                    "We study medicine-combining drugs is one part of the course.",
                    profile=profile, events_path=EMPTY_EVENTS,
                )
                seam_target = "ALLOW:medicine-combining"
                result = finalize(seam, {
                    "profile": profile, "material_hash": seam["material_hash"],
                    "decisions": [{
                        "target": seam_target, "outcome": "source_issue",
                        "source_issue_type": "source_punctuation_seam",
                        "reason": "In this source, combining drugs is one part of the course is a clause after a dash; medicine-combining is not a modifier.",
                    }],
                })
                self.assertEqual(result["source_issue_count"], 1)
                self.assertEqual(result["final_unexplained_oov_count"], 0)
                valid = check.check_text(
                    "A medicine-combining machine is used.",
                    profile=profile, events_path=EMPTY_EVENTS,
                )
                self.assertNotEqual(seam["material_hash"], valid["material_hash"])
                with self.assertRaisesRegex(ValueError, "hash"):
                    finalize(valid, {"profile": profile, "material_hash": seam["material_hash"], "decisions": []})
                valid_target = "ALLOW:medicine-combining"
                result = finalize(valid, {
                    "profile": profile, "material_hash": valid["material_hash"],
                    "decisions": [{
                        "target": valid_target, "outcome": "allow_current",
                        "reason": "Here medicine-combining modifies machine and describes its function; both components are allowed.",
                    }],
                })
                self.assertEqual(result["source_issue_count"], 0)
                self.assertEqual(result["final_unexplained_oov_count"], 0)
                self.assertIn("medicine-combining", {item["word"] for item in result["ai_allowed_current_words"]})

    def test_allowed_name_can_have_its_reason_corrected_without_false_oov(self):
        screening = check.check_text("Max Planck was a scientist in Germany.", events_path=EMPTY_EVENTS)
        decisions = [{"target": i["id"], "outcome": "allow_current", "reason": "Explicit personal and geographic names in a biographical sentence"} for i in screening["review_candidates"]]
        decisions.append({"target": "ALLOW:max", "outcome": "allow_current", "reason": "Max is the given name of the named person; explain this occurrence as a proper name"})
        result = finalize(screening, {"profile": "3000", "material_hash": screening["material_hash"], "decisions": decisions})
        self.assertNotIn("max", {i["word"] for i in result["final_unexplained_oov_words"]})
        self.assertIn("max", {i["word"] for i in result["ai_allowed_current_words"]})

    def screening(self):
        return check.check_text(
            "We visited Edinburgh and saw a glorp, which is a tiny tool, "
            "near a wildfire.",
            profile="3000", events_path=EMPTY_EVENTS,
        )

    def test_every_candidate_requires_an_ai_decision(self):
        screening = self.screening()
        with self.assertRaisesRegex(ValueError, "missing"):
            finalize(screening, {
                "material_hash": screening["material_hash"],
                "profile": "3000",
                "decisions": [],
            })

    def test_final_statuses_are_separate_and_do_not_mutate_ledger(self):
        screening = self.screening()
        decisions = []
        for item in screening["review_candidates"]:
            if item["word"] in {"edinburgh", "wildfire"}:
                outcome = "allow_current"
            elif item["kind"] == "semantic":
                outcome = "definition_method"
            else:
                outcome = "unexplained_oov"
            decisions.append({
                "target": item["id"],
                "outcome": outcome,
                "reason": "AI current-material audit",
            })
        result = finalize(screening, {
            "material_hash": screening["material_hash"],
            "profile": "3000",
            "decisions": decisions,
        })
        self.assertEqual(result["workflow_stage"], "ai_audited")
        self.assertFalse(result["requires_ai_audit"])
        self.assertEqual(result["teacher_boundary_items"], [])
        self.assertIn("wildfire", {
            item["word"] for item in result["ai_allowed_current_words"]
        })
        self.assertIn("glorp", {
            item["word"] for item in result["final_definition_method_words"]
        })

    def test_raw_oov_can_be_overridden_as_proper_or_teacher_boundary(self):
        screening = check.check_text(
            "Zorbax appeared.", profile="3000", events_path=EMPTY_EVENTS,
        )
        result = finalize(screening, {
            "material_hash": screening["material_hash"],
            "profile": "3000",
            "decisions": [{
                "target": "OOV:zorbax",
                "outcome": "teacher_boundary",
                "reason": "Context cannot distinguish a name from a coined word",
            }],
        })
        self.assertEqual(result["teacher_boundary_count"], 1)
        self.assertEqual(result["final_unexplained_oov_words"], [])

    def test_allowed_hit_audit_can_recover_a_false_script_allowance(self):
        screening = check.check_text(
            "Students read books.", profile="3000", events_path=EMPTY_EVENTS,
        )
        result = finalize(screening, {
            "material_hash": screening["material_hash"],
            "profile": "3000",
            "decisions": [{
                "target": "ALLOW:books",
                "outcome": "unexplained_oov",
                "reason": "Adversarial audit found the script allowance unsafe",
            }],
        })
        self.assertIn(
            "books",
            {item["word"] for item in result["final_unexplained_oov_words"]},
        )
        self.assertIn(
            "books",
            {item["word"] for item in result["script_allowance_overrides"]},
        )

    def test_allowed_hit_audit_rejects_unknown_targets(self):
        screening = check.check_text(
            "Students read.", profile="3000", events_path=EMPTY_EVENTS,
        )
        with self.assertRaisesRegex(ValueError, "Unknown AI target"):
            finalize(screening, {
                "material_hash": screening["material_hash"],
                "profile": "3000",
                "decisions": [{
                    "target": "ALLOW:not-present",
                    "outcome": "unexplained_oov",
                    "reason": "must be present in the screening artifact",
                }],
            })

    def test_advisory_history_append_and_read_roundtrip(self):
        screening = self.screening()
        decisions = []
        for item in screening["review_candidates"]:
            decisions.append({
                "target": item["id"],
                "outcome": "unexplained_oov",
                "reason": "roundtrip audit",
            })
        audit = {
            "material_hash": screening["material_hash"],
            "profile": "3000",
            "decisions": decisions,
        }
        finalize(screening, audit)
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "ai_advisory_history.jsonl"
            written = append_advisory_history(screening, audit, path)
            self.assertTrue(written)
            loaded = check.load_advisory_history(path)
            for record in written:
                key = (record["word"], record["profile"])
                self.assertIn(key, loaded)
                outcomes = [item["outcome"] for item in loaded[key]]
                self.assertIn(record["outcome"], outcomes)
                self.assertEqual(record["material_hash"], screening["material_hash"])
            reread = check.check_text(
                "We visited Edinburgh and saw a glorp, which is a tiny tool, "
                "near a wildfire.",
                profile="3000", events_path=EMPTY_EVENTS,
                advisory_history_path=path,
            )
            by_word = {item["word"]: item for item in reread["review_candidates"]}
            self.assertGreaterEqual(by_word["edinburgh"]["advisory_history"]["total"], 1)


if __name__ == "__main__":
    unittest.main()
