from __future__ import annotations

import contextlib
import io
import json
import sys
import tempfile
import unittest
from pathlib import Path


SKILL_ROOT = Path(__file__).resolve().parent.parent
EMPTY_EVENTS = SKILL_ROOT / "tests" / ".empty-evolution-events.jsonl"
sys.path.insert(0, str(SKILL_ROOT / "scripts"))

import check
from evolution import append_event, build_state, context_hash, make_decision_event, read_events


class CheckerProfilesTest(unittest.TestCase):
    def test_default_is_3000(self):
        result = check.check_text("A student reads a book.")
        self.assertEqual(result["profile"], "3000")
        self.assertIn("2020", result["profile_label"])

    def test_3100_only_word_switches_with_profile(self):
        result_3000 = check.check_text("alert", profile="3000")
        result_3100 = check.check_text("alert", profile="3100")
        self.assertEqual(result_3000["unannotated_oov_count"], 1)
        self.assertEqual(result_3100["status_counts"].get("curriculum"), 1)

    def test_profiles_do_not_leak_across_calls(self):
        first = check.check_text("alert", profile="3000")
        middle = check.check_text("alert", profile="3100")
        last = check.check_text("alert", profile="3000")
        self.assertEqual(first["status_counts"], last["status_counts"])
        self.assertNotEqual(first["status_counts"], middle["status_counts"])

    def test_2020_source_words_are_curriculum(self):
        text = "cheek crayon emperor host laboratory london mathematics mum olympics pop pupil refrigerator television"
        result = check.check_text(text, profile="3000")
        self.assertEqual(result["status_counts"].get("curriculum"), 13)
        self.assertEqual(result["unannotated_oov_count"], 0)

    def test_dotted_abbreviation_and_accented_word(self):
        result = check.check_text("Meet me at 8 a.m. in the café.", profile="3000")
        self.assertEqual(result["unannotated_oov_count"], 0)
        self.assertEqual(result["pending_review_count"], 0)

    def test_basic_numbers_do_not_inherit_false_automatic_families(self):
        for profile in ("3000", "3100"):
            with self.subTest(profile=profile):
                result = check.check_text("one first ones", profile=profile, events_path=EMPTY_EVENTS)
                hits = {item["word"]: item for item in result["script_allowed_words"]}
                self.assertIn(hits["one"]["lexical_status"], {"curriculum", "supplement"})
                self.assertIn(hits["first"]["lexical_status"], {"curriculum", "supplement"})
                self.assertEqual(hits["one"]["family_head"], "one")
                self.assertEqual(hits["first"]["family_head"], "first")
                self.assertEqual(hits["ones"].get("family_head", hits["ones"].get("matched")), "one")

    def test_plural_repair_rejects_false_es_and_keeps_real_es_endings(self):
        for repair in (check.inflection_candidates, check.compound_part_inflection_candidates,
                       check.compound_whole_inflection_candidates):
            self.assertNotIn("on", repair("ones"))
            self.assertIn("one", repair("ones"))
            for plural, base in (("boxes", "box"), ("wishes", "wish"), ("heroes", "hero")):
                self.assertIn(base, repair(plural))

    def test_family_corrections_remove_only_erroneous_links(self):
        for profile in ("3000", "3100"):
            result = check.check_text(
                "status minion illegible ablative donee offing pry prying essence furniture",
                profile=profile, events_path=EMPTY_EVENTS,
            )
            allowed = {item["word"]: item for item in result["script_allowed_words"]}
            self.assertFalse({"minion", "illegible", "ablative"} & allowed.keys())
            self.assertEqual("status" in allowed, profile == "3100")
            if profile == "3100":
                self.assertEqual(allowed["status"]["lexical_status"], "curriculum")
            # The strict router replaces family_head claims with an
            # auditable formation path; the corrected roots appear there.
            for word, root in (("donee", "donate"), ("offing", "off"),
                               ("pry", "prize"), ("prying", "prize")):
                self.assertIn(root, allowed[word]["formation_path"])
            self.assertTrue({"essence", "furniture"} <= allowed.keys())
            corrections = {item["word"] for item in result["family_link_corrections"]}
            self.assertIn("minion", corrections)

    def test_common_pronoun_contractions_do_not_become_oov(self):
        for profile in ("3000", "3100"):
            with self.subTest(profile=profile):
                result = check.check_text("she’d he'd", profile=profile, events_path=EMPTY_EVENTS)
                self.assertEqual(result["unannotated_oov_count"], 0)
                self.assertEqual(result["pending_review_count"], 0)
                self.assertEqual(result["status_counts"].get("contraction"), 2)

    def test_json_contract_marks_script_stage_and_exposes_allowed_hits_for_ai_audit(self):
        result = check.check_text("A student reads a child's book.", profile="3000")
        self.assertEqual(result["workflow_stage"], "script_screening")
        self.assertTrue(result["requires_ai_audit"])
        allowed = {item["word"]: item for item in result["script_allowed_words"]}
        self.assertEqual(allowed["student"]["lexical_status"], "curriculum")
        self.assertEqual(allowed["child's"]["lexical_status"], "inflection")
        self.assertEqual(allowed["child's"]["matched"], "child")


class ConservativeClassificationTest(unittest.TestCase):
    def test_old_prefix_and_compound_false_allows_are_not_green(self):
        words = "irate rebut impair impart retail carnation caraway"
        result = check.check_text(words, profile="3000")
        self.assertEqual(result["lexically_allowed"], 0)
        candidate_words = {item["word"] for item in result["review_candidates"]}
        self.assertEqual(candidate_words, set(words.split()))

    def test_held_out_true_oov_words_stay_blocked_in_both_profiles(self):
        words = (
            "gallop beam tremble scribble melt vanish creep wag flicker grin squeeze "
            "scold dodge bloom palm scrap sleeve tray chin whistle jingle trophy"
        )
        for profile in ("3000", "3100"):
            with self.subTest(profile=profile):
                result = check.check_text(words, profile=profile)
                self.assertEqual(result["lexically_allowed"], 0)
                blocked = result["unannotated_oov_count"] + result["pending_review_count"]
                self.assertEqual(blocked, len(words.split()))

    def test_chinese_annotation_is_compliant_and_not_tokenized(self):
        result = check.check_text("A pedestrian（行人）waited.", profile="3000")
        self.assertEqual([item["word"] for item in result["annotated_oov_words"]], ["pedestrian"])
        self.assertEqual(result["definition_method_words"], [])
        self.assertNotIn("行人", {item["word"] for item in result["unannotated_oov_words"]})

    def test_chinese_annotation_covers_only_reliable_inflections_of_target(self):
        result = check.check_text(
            "A zorb（佐布）appeared. Two zorbs followed. A zorbish shape remained. "
            "Two flurbs（弗勒布）appeared. One flurb remained.",
            profile="3000", events_path=EMPTY_EVENTS,
        )
        annotated = {item["word"] for item in result["annotated_oov_words"]}
        self.assertIn("zorb", annotated)
        self.assertIn("zorbs", annotated)
        self.assertNotIn("zorbish", annotated)
        self.assertIn("flurb", annotated)

    def test_inline_gloss_does_not_exempt_an_earlier_oov_modifier(self):
        result = check.check_text("A glorp pedestrian（行人）waited.", profile="3000")
        self.assertEqual([item["word"] for item in result["annotated_oov_words"]], ["pedestrian"])
        self.assertIn("glorp", {item["word"] for item in result["unannotated_oov_words"]})

    def test_linked_chinese_gloss_is_compliant(self):
        result = check.check_text("A pedestrian waited.\npedestrian: 行人", profile="3000")
        self.assertEqual([item["word"] for item in result["annotated_oov_words"]], ["pedestrian"])

    def test_direct_definition_requires_current_context_review(self):
        result = check.check_text("Glorp means a tiny tool.", profile="3000")
        self.assertEqual(result["definition_method_words"], [])
        self.assertEqual([item["word"] for item in result["review_candidates"]], ["glorp"])
        self.assertEqual(result["unannotated_oov_count"], 0)

    def test_layout_newline_inside_direct_definition_is_safe_whitespace(self):
        result = check.check_text(
            "Glorp\nmeans a tiny tool.", profile="3000", events_path=EMPTY_EVENTS,
        )
        self.assertEqual(
            [item["word"] for item in result["review_candidates"]],
            ["glorp"],
        )

    def test_person_or_role_followed_by_describes_is_not_a_definition(self):
        result = check.check_text(
            "Hayden describes cities as old records. "
            "A caregiver describes a toy to a child.",
            profile="3000", events_path=EMPTY_EVENTS,
        )
        defined = {item["word"] for item in result["definition_method_words"]}
        self.assertTrue({"hayden", "caregiver"}.isdisjoint(defined))

    def test_definition_method_has_an_independent_report_section(self):
        result = check.check_text("Glorp means a tiny tool.", profile="3000")
        from finalize_review import finalize
        result = finalize(result, {
            "profile": "3000", "material_hash": result["material_hash"],
            "decisions": [{"target": item["id"], "outcome": "definition_method", "reason": "Explicit explanation using known words"} for item in result["review_candidates"]],
        })
        self.assertEqual([item["word"] for item in result["final_definition_method_words"]], ["glorp"])

    def test_false_definition_cues_are_never_automatic_allowances(self):
        for text in ("A glorp means nothing to him.", "A glorp means a zorbax."):
            with self.subTest(text=text):
                result = check.check_text(text, events_path=EMPTY_EVENTS)
                self.assertEqual(result["definition_method_words"], [])
                self.assertIn("glorp", {item["word"] for item in result["review_candidates"]})

    def test_screening_report_keeps_context_candidates_pending(self):
        result = check.check_text("Glorp means a tiny tool.", profile="3000")
        output = io.StringIO()
        with contextlib.redirect_stdout(output):
            check.print_report(result)
        report = output.getvalue()
        self.assertIn("glorp", report)
        self.assertIn("AI", report)

    def test_relative_clause_starts_in_teacher_review(self):
        result = check.check_text("A glorp, which is a tiny tool, helps us.", profile="3000")
        candidates = [item for item in result["review_candidates"] if item["kind"] == "semantic"]
        self.assertEqual(len(candidates), 1)
        self.assertEqual(candidates[0]["pattern_id"], "relative_definition")
        self.assertEqual(result["definition_method_words"], [])

    def test_appositive_definition_starts_in_teacher_review(self):
        result = check.check_text("A glorp, a tiny tool, helps us.", profile="3000")
        candidates = [item for item in result["review_candidates"] if item["kind"] == "semantic"]
        self.assertEqual(len(candidates), 1)
        self.assertEqual(candidates[0]["pattern_id"], "appositive_definition")

    def test_comma_separated_list_is_not_an_appositive_definition(self):
        result = check.check_text(
            "The report mentions wildfires, simulations, an app, and storms.",
            profile="3000", events_path=EMPTY_EVENTS,
        )
        semantic_words = {
            item["word"] for item in result["semantic_review_words"]
        }
        self.assertNotIn("simulations", semantic_words)
        self.assertIn("simulations", {
            item["word"] for item in result["unannotated_oov_words"]
        })

    def test_comma_followed_by_new_subject_is_not_definition(self):
        text = (
            "Based on this resemblance, the researchers named it. "
            "When light hits a pixel, the film heats up. "
            "For Grinter, that collaboration matters."
        )
        result = check.check_text(
            text, profile="3000", events_path=EMPTY_EVENTS,
        )
        semantic = {item["word"] for item in result["semantic_review_words"]}
        self.assertTrue({"resemblance", "pixel", "grinter"}.isdisjoint(semantic))

    def test_inference_without_definition_does_not_pass(self):
        result = check.check_text("The glorp moved quietly through the forest.", profile="3000")
        self.assertEqual(result["unannotated_oov_count"], 1)
        self.assertEqual(result["contextually_compliant"], 0)

    def test_vocabulary_guessing_target_is_exempt_without_becoming_allowed(self):
        text = (
            "Digital writing programs stifle originality.\n"
            "What does the underlined word \u201cstifle\u201d in paragraph 1 probably mean?\n"
            "A. Favor. B. Revise. C. Observe. D. Discourage."
        )
        result = check.check_text(text, profile="3000", events_path=EMPTY_EVENTS)
        self.assertEqual(
            [item["word"] for item in result["guessing_target_words"]], ["stifle"],
        )
        self.assertEqual(result["guessing_target_count"], 2)
        self.assertNotIn("stifle", {
            item["word"] for item in result["unannotated_oov_words"]
        })
        self.assertNotIn("stifle", {
            item["word"] for item in result["review_candidates"]
        })
        self.assertNotIn("stifle", {
            item["word"] for item in result["script_allowed_words"]
        })
        self.assertEqual(result["contextually_compliant"], 0)

        output = io.StringIO()
        with contextlib.redirect_stdout(output):
            check.print_report(result)
        self.assertIn("【猜词题目标词】", output.getvalue())

    def test_sentence_initial_unknown_word_stays_oov_without_name_evidence(self):
        result = check.check_text(
            "Zorbax appeared during the experiment.", profile="3000",
        )
        candidates = [
            item for item in result["review_candidates"]
            if item["kind"] == "proper"
        ]
        self.assertEqual(candidates, [])
        self.assertIn("zorbax", {
            item["word"] for item in result["unannotated_oov_words"]
        })
        self.assertEqual(result["proper_nouns"], [])
        self.assertEqual(result["pending_review_count"], 0)

    def test_possessive_is_reliably_reduced_to_curriculum_word(self):
        result = check.check_text("The child's book was on the students' desks.", profile="3000")
        self.assertEqual(result["unannotated_oov_count"], 0)
        self.assertEqual(result["pending_review_count"], 0)
        statuses = {
            item["word"]: item["lexical_status"]
            for item in result["script_allowed_words"]
        }
        self.assertEqual(statuses["child's"], "inflection")
        self.assertEqual(statuses["students"], "inflection")
        self.assertIn("child", check.inflection_candidates("child's"))

    def test_er_est_string_stripping_does_not_auto_allow_homographs(self):
        # 2026-10-07 policy: a comparative allowed by rule requires either a
        # MorphyNet CMPR attestation or absence of a self-lemma. 'flatter'
        # is attested as flat's comparative (it is also a self-lemma noun,
        # but the attestation wins); true homographs like 'corner' stay out.
        result = check.check_text(
            "They flatter people.",
            profile="3000", events_path=EMPTY_EVENTS,
        )
        allowed = {item["word"] for item in result["script_allowed_words"]}
        self.assertIn("flatter", allowed)
        # CMPR_FALSE: a standalone -er/-est noun that is its own lemma can
        # never take the comparative path (tier <- tie was rejected).
        tier = check.check_text("a top tier", profile="3000", events_path=EMPTY_EVENTS)
        self.assertNotIn("tier", {item["word"] for item in tier["script_allowed_words"]})

    def test_mid_sentence_name_does_not_pass_as_string_inflection(self):
        result = check.check_text(
            "We met James yesterday.",
            profile="3000", events_path=EMPTY_EVENTS,
        )
        candidate = next(
            item for item in result["ai_confirmation_candidates"]
            if item["word"] == "james"
        )
        self.assertEqual(candidate["kind"], "proper")
        self.assertNotIn("james", {
            item["word"] for item in result["script_allowed_words"]
        })

    def test_exam_option_labels_are_not_tokens_or_proper_name_candidates(self):
        result = check.check_text(
            "21. Who is the text intended for?\n"
            "A. Parents.\tB. Students.\tC. Teachers.\tD. Researchers.",
            profile="3000",
        )
        words = {item["word"] for item in result["review_candidates"]}
        self.assertTrue({"a", "b", "c", "d"}.isdisjoint(words))
        self.assertTrue({"a", "b", "c", "d"}.isdisjoint({item["word"] for item in result["unannotated_oov_words"]}))

    def test_standalone_letters_are_symbols_not_vocabulary(self):
        result = check.check_text(
            "Let G equal V plus k. I chose a book.", profile="3000",
        )
        reported = {
            item["word"]
            for field in ("unannotated_oov_words", "review_candidates")
            for item in result[field]
        }
        self.assertTrue({"g", "v", "k"}.isdisjoint(reported))
        allowed = {item["word"] for item in result["script_allowed_words"]}
        self.assertTrue({"a", "i"}.issubset(allowed))

    def test_country_table_forms_are_covered_in_both_profiles(self):
        # The extracted official country tables (data/country_table_*.json)
        # cover every printed cell: multiword country names contribute their
        # individual tokens, and person nouns / related adjectives count too.
        for profile in ("3000", "3100"):
            with self.subTest(profile=profile):
                result = check.check_text(
                    "A Dane met a Briton in the Netherlands.",
                    profile=profile, events_path=EMPTY_EVENTS,
                )
                oov = {item["word"].casefold() for item in result["unannotated_oov_words"]}
                self.assertTrue(
                    {"dane", "briton", "netherlands"}.isdisjoint(oov),
                    f"{profile} misses: {sorted({'dane','briton','netherlands'} & oov)}",
                )
                # Tokens of printed multiword names are curriculum words too.
                result = check.check_text(
                    "The united team crossed the kingdom border.",
                    profile=profile, events_path=EMPTY_EVENTS,
                )
                oov = {item["word"].casefold() for item in result["unannotated_oov_words"]}
                self.assertTrue({"united", "kingdom"}.isdisjoint(oov))
                # Capitalized name tokens likewise.
                result = check.check_text(
                    "It happened in the United Kingdom.",
                    profile=profile, events_path=EMPTY_EVENTS,
                )
                oov = {item["word"].casefold() for item in result["unannotated_oov_words"]}
                self.assertTrue({"united", "kingdom"}.isdisjoint(oov))

    def test_common_abbreviations_are_supplements(self):
        result = check.check_text(
            "Marine animals, e.g. whales, need help, etc.", profile="3000",
        )
        allowed = {item["word"] for item in result["script_allowed_words"]}
        self.assertTrue({"e.g.", "etc"}.issubset(allowed))
        self.assertTrue({"e.g.", "etc"}.isdisjoint({
            item["word"] for item in result["unannotated_oov_words"]
        }))

    def test_numeric_ordinal_suffix_is_not_tokenized_as_a_word(self):
        result = check.check_text("8th 21st 32nd 43rd", profile="3000")
        self.assertEqual(result["total_tokens"], 0)
        self.assertEqual(result["unannotated_oov_words"], [])

    def test_numeric_ordinal_before_hyphen_does_not_create_fake_compound(self):
        result = check.check_text(
            "A 17th-century cemetery is nearby.",
            profile="3000", events_path=EMPTY_EVENTS,
        )
        all_reported = {
            item["word"]
            for field in (
                "unannotated_oov_words", "review_candidates",
                "structural_compound_words",
            )
            for item in result[field]
        }
        self.assertNotIn("th-century", all_reported)
        self.assertNotIn("th", all_reported)
        self.assertIn("century", {
            item["word"] for item in result["script_allowed_words"]
        })

    def test_layout_space_after_hyphen_is_rejoined_before_compound_analysis(self):
        result = check.check_text(
            "A garbage-site-turned- park opened.",
            profile="3000", events_path=EMPTY_EVENTS,
        )
        compounds = result["structural_compound_words"]
        self.assertEqual(
            [(item["word"], item["parts"]) for item in compounds],
            [("garbage-site-turned-park",
              ["garbage", "site", "turned", "park"])],
        )

    def test_layout_line_break_after_hyphen_is_rejoined_before_compound_analysis(self):
        result = check.check_text(
            "A mind-\nblowing idea.",
            profile="3000", events_path=EMPTY_EVENTS,
        )
        self.assertEqual(
            [item["word"] for item in result["structural_compound_words"]],
            ["mind-blowing"],
        )

    def test_syntactic_ascii_dash_artifacts_are_not_auto_allowed(self):
        text = (
            "What did it-a weary reflection-mean? "
            "We began a search-an impossible search-to understand it. "
            "Character types-letters, numbers, or symbols-pushes the total up."
        )
        result = check.check_text(
            text, profile="3000", events_path=EMPTY_EVENTS,
        )
        auto = {item["word"] for item in result["structural_compound_words"]}
        self.assertTrue({
            "it-a", "search-an", "search-to", "types-letters",
            "symbols-pushes",
        }.isdisjoint(auto))

    def test_multi_part_compound_may_contain_function_word(self):
        result = check.check_text(
            "Cities face a growth-or-history choice.",
            profile="3000", events_path=EMPTY_EVENTS,
        )
        self.assertIn("growth-or-history", {
            item["word"] for item in result["structural_compound_words"]
        })

    def test_shortening_is_reviewed_in_3000_but_official_in_3100(self):
        result_3000 = check.check_text(
            "The app works well.", profile="3000", events_path=EMPTY_EVENTS,
        )
        candidates = [item for item in result_3000["review_candidates"] if item["kind"] == "abbreviation"]
        self.assertEqual([(item["word"], item["expansion"]) for item in candidates], [("app", "application")])
        result_3100 = check.check_text(
            "The app works well.", profile="3100", events_path=EMPTY_EVENTS,
        )
        self.assertEqual(result_3100["unannotated_oov_count"], 0)
        self.assertEqual(check.load_library("3100")["word_info"]["app"]["category"], "curriculum")

    def test_hyphenated_compound_reduces_each_part_by_inflection(self):
        result = check.check_text(
            "These are mind-blowing labs.", profile="3000", events_path=EMPTY_EVENTS,
        )
        allowed = result["structural_compound_words"]
        self.assertEqual(
            [(item["word"], item["parts"]) for item in allowed],
            [("mind-blowing", ["mind", "blowing"])],
        )
        # The strict router records the trusted-hyphen path rather than the
        # legacy per-part evidence rows; the allowance stays structural.
        self.assertEqual(
            allowed[0]["allowance_kind"],
            "visible_hyphen_all_parts_trusted",
        )
        self.assertEqual(result["pending_review_count"], 0)

    def test_reliable_hyphen_compounds_use_the_same_rules_in_both_profiles(self):
        text = "high-risk long-term device-independent"
        result_3000 = check.check_text(
            text, profile="3000", events_path=EMPTY_EVENTS,
        )
        self.assertEqual(
            {item["word"] for item in result_3000["structural_compound_words"]},
            {"high-risk", "long-term", "device-independent"},
        )
        result_3100 = check.check_text(
            text, profile="3100", events_path=EMPTY_EVENTS,
        )
        self.assertEqual(
            {item["word"] for item in result_3100["structural_compound_words"]},
            {"high-risk", "long-term", "device-independent"},
        )

    def test_closed_compound_plural_reduces_whole_before_splitting(self):
        # 2026-10-07 router: curated-attested closed compounds auto-allow;
        # unattested splits stay AI review items with the suggested split.
        result = check.check_text(
            "headlines wildfires", profile="3000", events_path=EMPTY_EVENTS,
        )
        allowed = {item["word"]: item for item in result["script_allowed_words"]}
        self.assertIn("headlines", allowed)
        self.assertIn("head+line", allowed["headlines"]["formation_path"])
        candidates = {
            item["word"]: item
            for item in result["review_candidates"]
        }
        self.assertEqual(candidates["wildfires"]["formation_kind"], "unattested_compound")
        self.assertEqual(candidates["wildfires"]["formation_path"], "wild+fires")

    def test_visible_hyphen_is_compound_evidence_even_with_unlisted_component(self):
        # self-described: 'self' is not a trusted part, so the router keeps
        # it as an AI formation candidate carrying the suggested split.
        result = check.check_text(
            "self-described", profile="3000", events_path=EMPTY_EVENTS,
        )
        candidates = [
            item for item in result["review_candidates"]
            if item["word"] == "self-described"
        ]
        self.assertEqual(len(candidates), 1)
        self.assertEqual(
            candidates[0]["formation_kind"], "compound_part_missing",
        )
        self.assertEqual(candidates[0]["formation_path"], "self+described")
        self.assertEqual(candidates[0]["review_route"], "ai_confirmation")

    def test_tentative_semantic_signal_does_not_hide_compound_structure(self):
        # headlines is curated-attested under the 2026-10-07 router and
        # auto-allows; wildfires' unattested split stays an AI formation
        # candidate even though a tentative semantic signal exists.
        result = check.check_text(
            "weather headlines: wildfires and storms.",
            profile="3000", events_path=EMPTY_EVENTS,
        )
        allowed = {item["word"] for item in result["script_allowed_words"]}
        self.assertIn("headlines", allowed)
        candidates = {
            item["word"]: item["kind"] for item in result["review_candidates"]
        }
        self.assertEqual(candidates["wildfires"], "formation")

    def test_sentence_initial_compound_beats_proper_name_fallback_in_3000(self):
        # The router resolves Headline through a curated compound path, so
        # it auto-allows rather than falling back to the proper-name tier.
        result = check.check_text(
            "Headline reports can be short.",
            profile="3000", events_path=EMPTY_EVENTS,
        )
        allowed = {item["word"] for item in result["script_allowed_words"]}
        self.assertIn("headline", allowed)
        self.assertNotIn("headline", {
            item["word"] for item in result["suspect_proper_words"]
        })

    def test_sentence_initial_unknown_word_is_not_proper_name_by_capitalization_alone(self):
        result = check.check_text(
            "Craft your own literary trail.",
            profile="3000", events_path=EMPTY_EVENTS,
        )
        # 'craft' has a plausible (clipping-candidate) formation path, so
        # under the 2026-10-07 policy it is an AI review item, not silent
        # OOV — and never a proper name on capitalization alone.
        self.assertIn("craft", {
            item["word"] for item in result["review_candidates"]
        })
        self.assertNotIn("craft", {
            item["word"] for item in result["suspect_proper_words"]
        })

    def test_mid_sentence_titlecase_token_routes_to_ai_without_auto_allow(self):
        result = check.check_text(
            "We visited Edinburgh yesterday.",
            profile="3000", events_path=EMPTY_EVENTS,
        )
        candidate = next(
            item for item in result["ai_confirmation_candidates"]
            if item["word"] == "edinburgh"
        )
        self.assertEqual(candidate["kind"], "proper")
        self.assertEqual(result["proper_nouns"], [])

    def test_title_heading_common_words_are_not_auto_proper(self):
        result = check.check_text(
            "Olfaction Diagnosis Meets Modern Technology.",
            profile="3000", events_path=EMPTY_EVENTS,
        )
        self.assertTrue({"olfaction", "diagnosis"}.isdisjoint({
            item["word"] for item in result["proper_nouns"]
        }))

    def test_titlecase_name_sequence_is_not_split_as_closed_compound(self):
        result = check.check_text(
            "Sherlock Holmes fans gathered.",
            profile="3000", events_path=EMPTY_EVENTS,
        )
        candidates = {
            item["word"]: item for item in result["ai_confirmation_candidates"]
        }
        self.assertEqual(candidates["sherlock"]["kind"], "proper")
        self.assertEqual(candidates["holmes"]["kind"], "proper")
        self.assertNotIn("sherlock", {
            item["word"] for item in result["suspect_compound_words"]
        })

    def test_closed_compound_split_does_not_use_spurious_comparative_repair(self):
        result = check.check_text(
            "sherlock", profile="3000", events_path=EMPTY_EVENTS,
        )
        self.assertNotIn("sherlock", {
            item["word"] for item in result["suspect_compound_words"]
        })

    def test_high_confidence_closed_compound_routes_to_ai_without_teacher(self):
        # 2026-10-07 router: curated-attested closed compounds auto-allow
        # (headline/wildfire/handshake are attested), unattested splits stay
        # AI candidates.
        result = check.check_text(
            "headline wildfire brainchild mindset handshake",
            profile="3000", events_path=EMPTY_EVENTS,
        )
        allowed = {item["word"] for item in result["script_allowed_words"]}
        self.assertTrue({"headline", "handshake"}.issubset(allowed))
        ai_words = {item["word"] for item in result["ai_confirmation_candidates"]}
        # wildfire's only route is MorphyNet/catvar-side, so it joins the
        # AI review items rather than auto-allowing.
        self.assertEqual(ai_words, {"brainchild", "mindset", "wildfire"})
        self.assertTrue(all(
            item["script_disposition"] == "provisional_ai_review"
            and not item["requires_teacher_confirmation"]
            for item in result["ai_confirmation_candidates"]
        ))
    def test_prefixlike_split_does_not_create_a_second_compound_ticket(self):
        result = check.check_text(
            "overachievement", profile="3000", events_path=EMPTY_EVENTS,
        )
        candidates = [
            item for item in result["review_candidates"]
            if item["word"] == "overachievement"
        ]
        self.assertEqual(len(candidates), 1)
        self.assertEqual(candidates[0]["kind"], "formation")
        self.assertEqual(candidates[0]["formation_kind"], "untrusted_path")
        self.assertFalse(candidates[0]["requires_teacher_confirmation"])

    def test_3000_derivation_can_bridge_to_explicit_family_member(self):
        result = check.check_text(
            "disclosure technically", profile="3000", events_path=EMPTY_EVENTS,
        )
        candidates = {
            item["word"]: item
            for item in result["review_candidates"]
        }
        self.assertEqual(candidates["disclosure"]["formation_kind"], "untrusted_path")
        self.assertIn("disclose", candidates["disclosure"]["formation_path"])
        # technically resolves through a curated alternation edge and is
        # script-allowed under the 2026-10-07 policy.
        allowed = {item["word"]: item for item in result["script_allowed_words"]}
        self.assertIn("technically", allowed)
        self.assertIn("technique", allowed["technically"]["formation_path"])

    def test_family_bridge_does_not_create_short_split_false_candidates(self):
        # The router's review fallbacks do surface a suggested path for
        # these (unattested_compound / root_candidate) — that is the 2026-10-07
        # policy: no plausible path means OOV, any plausible path means review.
        result = check.check_text(
            "template comply", profile="3000", events_path=EMPTY_EVENTS,
        )
        self.assertEqual(result["unannotated_oov_count"], 0)
        candidates = {item["word"]: item for item in result["review_candidates"]}
        self.assertEqual(candidates["template"]["formation_kind"], "unattested_compound")
        self.assertEqual(candidates["comply"]["formation_kind"], "root_candidate")

    def test_3100_uses_family_bridge_evidence_without_auto_allowing_it(self):
        result = check.check_text(
            "disclosure technically", profile="3100", events_path=EMPTY_EVENTS,
        )
        # disclosure keeps an untrusted (MN/catvar-only) path as a review
        # item; technically is now a curated formation path and auto-allows.
        self.assertEqual(result["unannotated_oov_count"], 0)
        candidates = {item["word"]: item for item in result["review_candidates"]}
        self.assertEqual(set(candidates), {"disclosure"})
        self.assertEqual(candidates["disclosure"]["formation_kind"], "untrusted_path")
        allowed = {item["word"]: item for item in result["script_allowed_words"]}
        self.assertIn("technically", allowed)
        self.assertIn("formation_path", allowed["technically"])

    def test_hurricane_is_a_3000_curriculum_word(self):
        result = check.check_text("hurricane", profile="3000")
        self.assertEqual(result["status_counts"].get("curriculum"), 1)
        self.assertEqual(result["unannotated_oov_count"], 0)

    def test_explicit_full_form_makes_acronym_compliant_for_this_material(self):
        result = check.check_text(
            "The National Aeronautics and Space Administration (NASA) runs the lab.",
            profile="3000",
        )
        explained = {item["word"]: item for item in result["semantic_explained_words"]}
        self.assertEqual(explained["nasa"]["pattern_id"], "explicit_abbreviation_expansion")
        self.assertEqual(explained["nasa"]["expansion"], "National Aeronautics and Space Administration")
        self.assertNotIn("nasa", {item["word"] for item in result["review_candidates"]})

    def test_explicit_acronym_expansion_beats_lowercase_curriculum_homograph(self):
        result = check.check_text(
            "The World Health Organization (WHO) met today.",
            profile="3000", events_path=EMPTY_EVENTS,
        )
        explained = {item["word"]: item for item in result["semantic_explained_words"]}
        self.assertEqual(explained["who"]["pattern_id"], "explicit_abbreviation_expansion")
        self.assertEqual(explained["who"]["expansion"], "World Health Organization")

    def test_unexpanded_acronym_requires_abbreviation_review(self):
        result = check.check_text("STEM learning can be engaging.", profile="3000")
        candidates = [item for item in result["review_candidates"] if item["kind"] == "abbreviation"]
        self.assertEqual([item["word"] for item in candidates], ["stem"])
        self.assertIsNone(candidates[0]["expansion"])

    def test_simulation_family_stays_oov_without_curriculum_root(self):
        result = check.check_text("simulate simulation simulations", profile="3000")
        self.assertEqual(result["unannotated_oov_count"], 3)
        self.assertEqual(result["pending_review_count"], 0)

    def test_disputed_word_boundaries_stay_conservative_in_3000(self):
        text = (
            "indifferent selves companionship malfunctions higher-pitched "
            "sperm-whale lips vocal vocalizations"
        )
        result = check.check_text(text, profile="3000", events_path=EMPTY_EVENTS)
        raw_oov = {item["word"] for item in result["unannotated_oov_words"]}
        # Words with no plausible formation path stay OOV; MorphyNet-only
        # paths become untrusted_path review items (2026-10-07 policy).
        self.assertEqual(
            raw_oov,
            {"selves", "lips", "vocal", "vocalizations"},
        )
        candidates = {item["word"]: item for item in result["review_candidates"]}
        self.assertEqual(candidates["indifferent"]["kind"], "formation")
        self.assertEqual(candidates["malfunctions"]["kind"], "formation")
        self.assertIn("function", candidates["malfunctions"]["formation_path"])
        self.assertEqual(
            candidates["higher-pitched"]["formation_kind"],
            "compound_part_missing",
        )
        self.assertEqual(
            candidates["sperm-whale"]["formation_kind"],
            "compound_part_missing",
        )
        self.assertFalse(candidates["indifferent"]["requires_teacher_confirmation"])
        self.assertFalse(candidates["higher-pitched"]["requires_teacher_confirmation"])
        self.assertFalse(candidates["sperm-whale"]["requires_teacher_confirmation"])
        self.assertFalse(candidates["malfunctions"]["requires_teacher_confirmation"])
        self.assertEqual(result["provisional_oov_count"], 9)

    def test_simple_derivation_and_context_signal_route_to_ai_first(self):
        result = check.check_text(
            "A glorp, which is a tiny tool, brought misfortune.",
            profile="3000", events_path=EMPTY_EVENTS,
        )
        routes = {
            (item["kind"], item["word"]): item["review_route"]
            for item in result["review_candidates"]
        }
        self.assertEqual(routes[("semantic", "glorp")], "ai_confirmation")
        # misfortune is a MorphyNet-only path -> formation review item
        self.assertEqual(routes[("formation", "misfortune")], "ai_confirmation")

    def test_self_and_lip_are_3100_only_but_voice_does_not_allow_vocal(self):
        result = check.check_text(
            "selves lips vocal", profile="3100", events_path=EMPTY_EVENTS,
        )
        allowed = {item["word"] for item in result["script_allowed_words"]}
        self.assertTrue({"selves", "lips"}.issubset(allowed))
        self.assertIn("vocal", {item["word"] for item in result["unannotated_oov_words"]})

    def test_candidate_codes_are_reported_as_categories_not_levels(self):
        result = check.check_text(
            "indifferent higher-pitched", profile="3000", events_path=EMPTY_EVENTS,
        )
        output = io.StringIO()
        with contextlib.redirect_stdout(output):
            check.print_report(result)
        report = output.getvalue()
        self.assertIn("候选类别，不是难度等级", report)
        self.assertIn("教师只处理AI无法确定的边界", report)
        # indifferent and higher-pitched both surface as formation (F)
        # candidates under the strict router.
        self.assertIn("F1（构词候选）", report)
        self.assertIn("F2（构词候选）", report)

    def test_plain_dash_contrast_is_not_a_definition_signal(self):
        result = check.check_text(
            "The city has gothic architecture —but a short break offers more.",
            profile="3000", events_path=EMPTY_EVENTS,
        )
        self.assertNotIn("architecture", {
            item["word"] for item in result["semantic_review_words"]
        })
        self.assertEqual(result["definition_method_words"], [])

    def test_script_json_reserves_teacher_boundary_for_post_ai_results(self):
        result = check.check_text(
            "A glorp appeared.", profile="3000", events_path=EMPTY_EVENTS,
        )
        self.assertEqual(result["teacher_boundary_items"], [])
        self.assertEqual(result["teacher_boundary_count"], 0)
        self.assertEqual(result["teacher_boundary_status"], "pending_ai_audit")

    def test_ascii_dash_clause_seams_are_not_auto_allowed_compounds(self):
        result = check.check_text(
            "Extensive facilities- perfect for visitors. "
            "They redirected-so plan ahead. It got me there-not really.",
            profile="3000", events_path=EMPTY_EVENTS,
        )
        allowed = {item["word"] for item in result["structural_compound_words"]}
        self.assertTrue({
            "facilities-perfect", "redirected-so", "there-not",
        }.isdisjoint(allowed))

    def test_past_source_seam_does_not_blacklist_a_valid_new_compound(self):
        for profile in ("3000", "3100"):
            with self.subTest(profile=profile):
                result = check.check_text(
                    "A medicine-combining machine is used. "
                    "An up-and-coming pianist performed.",
                    profile=profile, events_path=EMPTY_EVENTS,
                )
                allowed = {item["word"] for item in result["structural_compound_words"]}
                self.assertTrue({"medicine-combining", "up-and-coming"}.issubset(allowed))
                self.assertTrue(result["requires_ai_audit"])

    def test_untrusted_hyphen_component_stays_in_ai_review(self):
        result = check.check_text(
            "A car-centric lifestyle.", profile="3000", events_path=EMPTY_EVENTS,
        )
        self.assertNotIn(
            "car-centric",
            {item["word"] for item in result["structural_compound_words"]},
        )
        self.assertIn(
            "car-centric",
            {item["word"] for item in result["review_candidates"]},
        )

    def test_plural_words_guessing_question_exempts_all_quoted_target_words(self):
        result = check.check_text(
            'Residents embark on the project. What do the underlined words '
            '"embark on" mean in Paragraph 7?',
            profile="3000", events_path=EMPTY_EVENTS,
        )
        self.assertIn(
            "embark",
            {item["word"] for item in result["guessing_target_words"]},
        )
        self.assertNotIn(
            "embark",
            {item["word"] for item in result["unannotated_oov_words"]},
        )

    def test_closest_in_meaning_question_exempts_quoted_phrase_without_underlined(self):
        result = check.check_text(
            'Terri is a dab hand. Which is closest in meaning to "a dab hand" '
            'in paragraph 1?',
            profile="3000", events_path=EMPTY_EVENTS,
        )
        guessing = {item["word"] for item in result["guessing_target_words"]}
        self.assertIn("dab", guessing)
        self.assertNotIn(
            "dab", {item["word"] for item in result["unannotated_oov_words"]},
        )

    def test_who_d_is_a_regular_contraction(self):
        result = check.check_text(
            "A person who'd waited left.", profile="3000", events_path=EMPTY_EVENTS,
        )
        self.assertIn(
            "who'd", {item["word"] for item in result["script_allowed_words"]},
        )

    def test_closed_compound_does_not_invent_inflected_internal_boundary(self):
        result = check.check_text(
            "A gunshot was heard.", profile="3000", events_path=EMPTY_EVENTS,
        )
        candidates = {
            item["word"]: item for item in result["review_candidates"]
        }
        if "gunshot" in candidates:
            self.assertNotEqual(candidates["gunshot"].get("parts"), ["gun", "hot"])

    def test_exact_curriculum_and_explicit_family_hits_never_become_qa(self):
        # 2026-10-07: explicit-family endpoints still resolve; MorphyNet-only
        # links (affection, comforter, ranger) are untrusted and stay as AI
        # review items rather than silent allows.
        result = check.check_text(
            "contemporary blanket perceive adorable functional musical surviving "
            "computation astonishing geometric ranger unpredictable affection "
            "academics comforter psychological honorable",
            profile="3000", events_path=EMPTY_EVENTS,
        )
        allowed = {item["word"] for item in result["script_allowed_words"]}
        self.assertTrue({
            "contemporary", "blanket", "perceive", "adorable", "functional",
            "musical", "surviving", "computation", "astonishing", "geometric",
            "unpredictable", "academics", "psychological", "honorable",
        }.issubset(allowed))
        cands = {item["word"]: item for item in result["review_candidates"]}
        self.assertEqual(set(cands), {"affection", "comforter", "ranger"})
        self.assertTrue(all(
            item["formation_kind"] == "untrusted_path"
            for item in cands.values()
        ))
        self.assertEqual(result["unannotated_oov_words"], [])

    def test_family_aware_closed_compounds_route_to_ai_without_teacher(self):
        # 2026-10-07: curated-attested compounds (breathtaking, heartbroken)
        # auto-allow; unattested ones stay AI items; makeup's only split is
        # make+up which the router does not certify (up is too small).
        result = check.check_text(
            "makeup breathtaking heartbroken lawmakers",
            profile="3000", events_path=EMPTY_EVENTS,
        )
        allowed = {item["word"]: item for item in result["script_allowed_words"]}
        self.assertIn("breathtaking", allowed)
        self.assertIn("heartbroken", allowed)
        candidates = {
            item["word"]: item for item in result["ai_confirmation_candidates"]
        }
        self.assertEqual(candidates["lawmakers"]["formation_kind"], "unattested_compound")
        self.assertEqual(candidates["lawmakers"]["formation_path"], "law+makers")
        self.assertNotIn("makeup", candidates)
        self.assertTrue(all(
            not item["requires_teacher_confirmation"]
            for item in candidates.values()
        ))

    def test_local_chinese_gloss_can_support_only_that_compound_component(self):
        result = check.check_text(
            "A trail（小径）led to the trailhead. A trailish mark remained.",
            profile="3000", events_path=EMPTY_EVENTS,
        )
        candidate = next(
            item for item in result["ai_confirmation_candidates"]
            if item["word"] == "trailhead"
        )
        self.assertEqual(candidate["kind"], "compound")
        self.assertEqual(candidate["parts"], ["trail", "head"])
        self.assertEqual(
            candidate["part_evidence"][0]["relation"],
            "material_annotation",
        )
        self.assertIn("trailish", {
            item["word"] for item in result["unannotated_oov_words"]
        })

    def test_equivalent_prefix_and_compound_analyses_stay_in_ai(self):
        # 2026-10-07: curated-attested prefix/compound paths auto-allow;
        # an unattested one stays an AI review item, never teacher-first.
        result = check.check_text(
            "undergraduate overweight viewership",
            profile="3000", events_path=EMPTY_EVENTS,
        )
        allowed = {item["word"] for item in result["script_allowed_words"]}
        self.assertIn("undergraduate", allowed)
        self.assertIn("overweight", allowed)
        candidates = {item["word"]: item for item in result["review_candidates"]}
        self.assertIn("viewership", candidates)
        self.assertFalse(candidates["viewership"]["requires_teacher_confirmation"])

    def test_reviewed_combining_form_compound_routes_to_ai_not_teacher(self):
        result = check.check_text(
            "photobiography", profile="3000", events_path=EMPTY_EVENTS,
        )
        candidate = result["ai_confirmation_candidates"][0]
        self.assertEqual(candidate["word"], "photobiography")
        self.assertEqual(candidate["kind"], "compound")
        self.assertEqual(candidate["parts"], ["photo", "bio", "graphy"])
        self.assertEqual(candidate["evidence_level"], "reviewed_combining_forms")

    def test_called_device_with_operational_explanation_is_definition_candidate(self):
        result = check.check_text(
            "Police officers use a new device called the Textalyzer. "
            "It would work like this: the device checks a phone for recent activity.",
            profile="3000", events_path=EMPTY_EVENTS,
        )
        candidate = next(
            item for item in result["ai_confirmation_candidates"]
            if item["word"] == "textalyzer"
        )
        self.assertEqual(candidate["kind"], "semantic")
        self.assertEqual(candidate["pattern_id"], "named_operational_definition")
        self.assertEqual(candidate["definition_core"], "device")

    def test_definition_with_unknown_core_does_not_exempt_target(self):
        result = check.check_text(
            "A cockatoo is a kind of small parrot.",
            profile="3000", events_path=EMPTY_EVENTS,
        )
        oov = {item["word"] for item in result["unannotated_oov_words"]}
        self.assertTrue({"cockatoo", "parrot"}.issubset(oov))
        self.assertNotIn("cockatoo", {
            item["word"] for item in result["semantic_review_words"]
        })

    def test_voice_similarity_does_not_create_vocalization_family(self):
        result = check.check_text(
            "voice vocalization", profile="3000", events_path=EMPTY_EVENTS,
        )
        self.assertIn("vocalization", {
            item["word"] for item in result["unannotated_oov_words"]
        })
        self.assertNotIn("vocalization", {
            item["word"] for item in result["review_candidates"]
        })

    def test_default_id_approval_is_case_sensitive_abbreviation(self):
        result = check.check_text("ID id", profile="3000")
        oov = {item["word"] for item in result["unannotated_oov_words"]}
        self.assertIn("id", oov)
        self.assertEqual(
            [item["word"] for item in result["evolved_allowed_words"]],
            ["id"],
        )
        allowed_id = result["evolved_allowed_words"][0]
        self.assertEqual(allowed_id["expansion"], "identification")

    def test_current_owner_approves_portable_from_port_in_both_profiles(self):
        # Owner superseded the old portable rejection on 2026-10-03.
        for profile in ("3000", "3100"):
            with self.subTest(profile=profile):
                result = check.check_text("A portable device.", profile=profile)
                allowed = {item["word"]: item for item in result["evolved_allowed_words"]}
                self.assertEqual(allowed["portable"]["root"], "port")
                self.assertEqual(allowed["portable"]["review_event"]["profile"], profile)
                self.assertNotIn("portable", {
                    item["word"] for item in result["unannotated_oov_words"] + result["review_candidates"]
                })

    def test_current_owner_allows_opaque_derivations_without_approving_false_forms(self):
        # Owner superseded the 2026-08-24 disservice rejection on 2026-10-03.
        # Real word formation does not require transparent meaning.
        for profile in ("3000", "3100"):
            with self.subTest(profile=profile):
                result = check.check_text(
                    "disservice disservices decidedly decidely malice", profile=profile,
                )
                allowed = {item["word"]: item for item in result["script_allowed_words"]}
                self.assertTrue({"disservice", "disservices", "decidedly"}.issubset(allowed))
                self.assertEqual(allowed["disservice"]["lexical_status"], "evolved_allowed")
                self.assertEqual(allowed["disservice"]["root"], "service")
                # decidedly now resolves through a curated formation path
                # (decide -> decided -> decidedly), not a family-head claim.
                self.assertIn("decid", allowed["decidedly"].get("formation_path", ""))
                self.assertTrue({"decidely", "malice"}.isdisjoint(allowed))
                self.assertNotIn("disservice", {
                    item["word"] for item in result["review_candidates"] + result["unannotated_oov_words"]
                })

    def test_new_compound_rules_keep_negative_controls_blocked(self):
        result = check.check_text(
            "sherlock flatter vocalization sperm-whale",
            profile="3000", events_path=EMPTY_EVENTS,
        )
        compound_words = {
            item["word"] for item in result["suspect_compound_words"]
        }
        self.assertTrue({"sherlock", "flatter", "vocalization"}.isdisjoint(compound_words))
        # sperm-whale stays a review item because 'sperm' is not a trusted
        # component; the router exposes the blocked split as its path.
        sperm = next(
            item for item in result["review_candidates"]
            if item["word"] == "sperm-whale"
        )
        self.assertEqual(sperm["formation_kind"], "compound_part_missing")
        self.assertEqual(sperm["formation_path"], "sperm+whale")


class EvolutionTest(unittest.TestCase):
    def setUp(self):
        self.temp_dir = tempfile.TemporaryDirectory()
        self.events = Path(self.temp_dir.name) / "events.jsonl"

    def tearDown(self):
        self.temp_dir.cleanup()

    def add(self, **kwargs):
        if kwargs.get("action") in {"approve_context", "reject_context"}:
            kwargs.setdefault("material_hash", context_hash(kwargs["context"]))
        event = make_decision_event(**kwargs)
        return append_event(event, self.events)

    def test_teacher_approval_is_profile_scoped_and_reversible(self):
        event = self.add(
            action="approve_derived", profile="3000", word="irate", root="eat",
        )
        result_3000 = check.check_text("irate", profile="3000", events_path=self.events)
        result_3100 = check.check_text("irate", profile="3100", events_path=self.events)
        self.assertEqual([item["word"] for item in result_3000["evolved_allowed_words"]], ["irate"])
        self.assertEqual(result_3100["evolved_allowed_words"], [])

        append_event({"action": "revoke", "target_id": event["id"]}, self.events)
        revoked = check.check_text("irate", profile="3000", events_path=self.events)
        self.assertEqual(revoked["evolved_allowed_words"], [])
        self.assertIn("irate", {item["word"] for item in revoked["review_candidates"]})

    def test_teacher_approved_prefix_is_profile_scoped_auditable_and_reversible(self):
        event = self.add(action="approve_prefix", profile="3000", affix="mal")
        approved = check.check_text(
            "malfunctions malice mallet", profile="3000", events_path=self.events,
        )
        self.assertEqual(approved["status_counts"].get("approved_derivation"), 1)
        hit = approved["approved_derivation_words"][0]
        self.assertEqual(hit["word"], "malfunctions")
        self.assertEqual(hit["root"], "function")
        self.assertEqual(hit["prefix"], "mal")
        self.assertEqual(hit["base_relation"], "inflection")
        self.assertEqual(hit["affix_rule_event"]["id"], event["id"])
        self.assertIn("malfunctions", {
            item["word"] for item in approved["script_allowed_words"]
        })
        self.assertTrue({"malice", "mallet"}.issubset({
            item["word"] for item in approved["unannotated_oov_words"]
        }))

        other_profile = check.check_text(
            "malfunctions", profile="3100", events_path=self.events,
        )
        self.assertNotIn("malfunctions", {
            item["word"] for item in other_profile["script_allowed_words"]
        })
        self.assertIn("malfunctions", {
            item["word"] for item in other_profile["review_candidates"]
        })

        append_event({"action": "revoke", "target_id": event["id"]}, self.events)
        revoked = check.check_text("malfunctions", profile="3000", events_path=self.events)
        self.assertNotIn("malfunctions", {
            item["word"] for item in revoked["script_allowed_words"]
        })
        self.assertIn("malfunctions", {
            item["word"] for item in revoked["review_candidates"]
        })

    def test_rejection_turns_false_link_into_oov(self):
        self.add(action="reject_derived", profile="3000", word="cornish", root="corn")
        result = check.check_text("cornish", profile="3000", events_path=self.events)
        self.assertEqual(result["unannotated_oov_count"], 1)
        self.assertEqual(result["review_candidates"], [])

    def test_teacher_rejection_keeps_portable_as_oov(self):
        self.add(action="reject_derived", profile="3000", word="portable", root="port")
        result = check.check_text(
            "This device is portable.", profile="3000", events_path=self.events,
        )
        self.assertEqual(
            [item["word"] for item in result["unannotated_oov_words"]],
            ["portable"],
        )
        self.assertEqual(result["review_candidates"], [])

    def test_compound_approval_is_profile_scoped_and_reversible(self):
        event = self.add(
            action="approve_compound", profile="3000", word="self-described",
            parts=["self", "describe"],
        )
        approved = check.check_text("self-described", profile="3000", events_path=self.events)
        self.assertEqual([item["word"] for item in approved["evolved_allowed_words"]], ["self-described"])
        self.assertEqual(approved["evolved_allowed_words"][0]["relation_kind"], "compound")
        other_profile = check.check_text("self-described", profile="3100", events_path=self.events)
        self.assertEqual(other_profile["evolved_allowed_words"], [])
        self.assertIn("self-described", {item["word"] for item in other_profile["structural_compound_words"]})

        append_event({"action": "revoke", "target_id": event["id"]}, self.events)
        revoked = check.check_text("self-described", profile="3000", events_path=self.events)
        self.assertIn("self-described", {item["word"] for item in revoked["review_candidates"]})

    def test_approved_compound_covers_its_inflections(self):
        self.add(
            action="approve_compound", profile="3000", word="wildfire",
            parts=["wild", "fire"],
        )
        approved = check.check_text("wildfires", profile="3000", events_path=self.events)
        self.assertEqual([item["word"] for item in approved["evolved_allowed_words"]], ["wildfires"])
        self.assertEqual(approved["evolved_allowed_words"][0]["inflected_from"], "wildfire")

    def test_compound_rejection_suppresses_repeat_candidate(self):
        self.add(
            action="reject_compound", profile="3000", word="mind-blowing",
            parts=["mind", "blow"],
        )
        result = check.check_text("mind-blowing", profile="3000", events_path=self.events)
        self.assertEqual(result["unannotated_oov_count"], 1)
        self.assertEqual(result["review_candidates"], [])

    def test_abbreviation_approval_and_rejection_are_profile_scoped(self):
        self.add(
            action="approve_abbreviation", profile="3000", word="app",
            expansion="application",
        )
        approved = check.check_text("app", profile="3000", events_path=self.events)
        self.assertEqual(approved["evolved_allowed_words"][0]["relation_kind"], "abbreviation")

        self.add(
            action="reject_abbreviation", profile="3000", word="app",
            expansion="application",
        )
        rejected = check.check_text("app", profile="3000", events_path=self.events)
        self.assertEqual(rejected["unannotated_oov_count"], 1)
        self.assertEqual(rejected["review_candidates"], [])
        official_3100 = check.check_text("app", profile="3100", events_path=self.events)
        self.assertEqual(official_3100["status_counts"].get("curriculum"), 1)

    def test_uppercase_abbreviation_approval_does_not_override_lowercase_homograph(self):
        event = self.add(
            action="approve_abbreviation", profile="3000", word="AM",
            expansion="ante meridiem",
        )
        self.assertEqual(event["surface"], "AM")
        result = check.check_text("AM am", profile="3000", events_path=self.events)
        allowed = {item["word"]: item for item in result["script_allowed_words"]}
        self.assertEqual(result["status_counts"].get("evolved_allowed"), 1)
        self.assertEqual(result["status_counts"].get("curriculum"), 1)
        self.assertEqual(result["evolved_allowed_words"][0]["expansion"], "ante meridiem")
        self.assertEqual(allowed["am"]["count"], 2)

    def test_official_curriculum_beats_overlay_rejection(self):
        self.add(action="reject_derived", profile="3000", word="able", root="be")
        result = check.check_text("able", profile="3000", events_path=self.events)
        self.assertEqual(result["status_counts"].get("curriculum"), 1)

    def test_context_approval_is_exact(self):
        context = "A glorp, which is a tiny tool, helps us."
        self.add(
            action="approve_context", profile="3000", word="glorp", context=context,
            pattern_id="relative_definition",
        )
        exact = check.check_text(context, profile="3000", events_path=self.events)
        different = check.check_text(
            "A glorp, which is a large machine, helps us.",
            profile="3000", events_path=self.events,
        )
        self.assertEqual([item["word"] for item in exact["evolved_semantic_words"]], ["glorp"])
        self.assertEqual([item["word"] for item in exact["definition_method_words"]], ["glorp"])
        self.assertEqual(exact["definition_method_words"][0]["definition_source"], "teacher_reviewed")
        self.assertEqual(different["evolved_semantic_words"], [])

    def test_pattern_promotes_after_three_approvals_and_demotes_on_rejection(self):
        contexts = [
            "A glorp, which is a tiny tool, helps us.",
            "The glorp, which is a small device, works.",
            "This glorp, which is a useful instrument, broke.",
        ]
        for context in contexts:
            self.add(
                action="approve_context", profile="3000", word="glorp", context=context,
                pattern_id="relative_definition",
            )
        promoted = check.check_text(
            "A snarp, which is a narrow wooden tool, helps us.",
            profile="3000", events_path=self.events,
        )
        self.assertIn("relative_definition", promoted["promoted_semantic_patterns"])
        self.assertEqual(promoted["evolved_semantic_words"], [])
        self.assertEqual([item["word"] for item in promoted["semantic_review_words"]], ["snarp"])

        self.add(
            action="reject_context", profile="3000", word="snarp",
            context="A snarp, which is a narrow wooden tool, helps us.",
            pattern_id="relative_definition",
        )
        demoted = check.check_text(
            "A blorp, which is another wooden tool, helps us.",
            profile="3000", events_path=self.events,
        )
        self.assertNotIn("relative_definition", demoted["promoted_semantic_patterns"])
        self.assertEqual([item["word"] for item in demoted["semantic_review_words"]], ["blorp"])

    def test_three_contexts_from_one_material_do_not_promote_pattern(self):
        shared_material_hash = "a" * 64
        for context in (
            "A glorp, which is a tiny tool, helps us.",
            "The snarp, which is a small device, works.",
            "This blorp, which is a useful instrument, broke.",
        ):
            self.add(
                action="approve_context", profile="3000", word=context.split()[1].strip(","),
                context=context, material_hash=shared_material_hash,
                pattern_id="relative_definition",
            )
        state = build_state(read_events(self.events))
        self.assertNotIn("relative_definition", state.promoted_patterns)
        self.assertEqual(state.pattern_stats["relative_definition"]["approvals"], 1)

    def test_ledger_keeps_history_and_minimal_excerpt(self):
        context = "A glorp, which is a tiny tool used in class, helps students finish a task."
        event = self.add(
            action="approve_context", profile="3000", word="glorp", context=context,
            pattern_id="relative_definition",
        )
        events = read_events(self.events)
        state = build_state(events)
        self.assertEqual(len(events), 1)
        self.assertLessEqual(len(event["context_excerpt"]), 240)
        self.assertNotEqual(event["context_hash"], context)
        self.assertEqual(len(state.contexts), 1)


class ProfileBuildArtifactTest(unittest.TestCase):
    def test_source_audit_and_known_layout_join(self):
        data = json.loads((SKILL_ROOT / "data" / "curriculum_3000.json").read_text(encoding="utf-8"))
        meta = data["meta"]
        self.assertEqual(meta["declared_word_count"], 3000)
        self.assertEqual(meta["source_cells_before_layout_join"], 3000)
        self.assertEqual(meta["source_entries_after_layout_join"], 2999)
        self.assertEqual(meta["country_table_boundary_page"], 56)
        raw_entries = {entry["raw"] for entry in data["source_entries"]}
        self.assertIn("kilo (kilogramme, kilogram)", raw_entries)
        self.assertNotIn("kilogram)", raw_entries)

    def test_normalized_forms_cover_variants(self):
        data = json.loads((SKILL_ROOT / "data" / "curriculum_3000.json").read_text(encoding="utf-8"))
        forms = {check.word_key(entry["word"]) for entry in data["entries"]}
        for expected in ("a", "an", "toward", "towards", "kilo", "kilogramme", "kilogram", "café", "a.m."):
            self.assertIn(expected, forms)
        self.assertNotIn("m", forms)
        self.assertNotIn("p", forms)


class PrintedVariantsTest(unittest.TestCase):
    """Printed parenthetical / '=' variants must classify as curriculum.

    The official appendix prints short forms with their expansions
    (``ad (=advertisement)``, ``mother (mum, mom)``, ``Mr (Mr.)``). The 3100
    seed dropped many of them; ``scripts/apply_printed_variants.py`` rebuilds
    them as curriculum members of the printed headword's family.
    """

    def test_3100_printed_variants_are_curriculum(self):
        info = check.load_library("3100")["word_info"]
        expected_heads = {
            "mum": "mother", "mom": "mother",
            "bicycle": "bike", "refrigerator": "fridge",
            "gymnasium": "gym", "kilogram": "kilo", "laboratory": "lab",
            "math": "maths", "mathematics": "maths",
            "television": "tv", "artificial intelligence": "ai",
            "common era": "ce", "before the common era": "bce",
            "physical education": "pe", "bean curd": "tofu",
            "mr.": "mr", "mrs.": "mrs", "ms.": "ms",
            "advertisement": "ad", "examination": "exam",
            "photograph": "photograph",
            "am": "be", "are": "be", "is": "be",
        }
        for word in (
            "mum", "mom", "bike", "bicycle", "fridge", "refrigerator",
            "gym", "gymnasium", "kilo", "kilogram", "lab", "laboratory",
            "maths", "math", "mathematics", "tv", "television",
            "ai", "artificial intelligence", "ce", "common era",
            "bce", "before the common era", "pe", "physical education",
            "tofu", "bean curd", "mr.", "mrs.", "ms.",
            "ad", "advertisement", "exam", "examination",
            "photo", "photograph", "app", "application",
            "am", "are", "is", "be", "grandma",
        ):
            entry = info.get(word)
            self.assertIsNotNone(entry, f"3100 missing {word}")
            self.assertEqual(
                entry["category"], "curriculum",
                f"3100 {word} is {entry['category']}",
            )
        for word, head in expected_heads.items():
            self.assertEqual(info[word]["family_head"], head)

    def test_3000_printed_variants_remain_curriculum(self):
        info = check.load_library("3000")["word_info"]
        for word in (
            "mum", "bike", "bicycle", "fridge", "refrigerator", "gym",
            "kilo", "kilogram", "lab", "laboratory", "maths", "mathematics",
            "tv", "television", "pe", "physical education", "tofu",
            "ad", "advertisement", "examination", "photograph",
            "am", "are", "is", "be", "grandma",
        ):
            entry = info.get(word)
            self.assertIsNotNone(entry, f"3000 missing {word}")
            self.assertEqual(
                entry["category"], "curriculum",
                f"3000 {word} is {entry['category']}",
            )


def classification_view(result: dict) -> dict:
    return {
        "lexically_allowed": result["lexically_allowed"],
        "unannotated_oov_count": result["unannotated_oov_count"],
        "pending_review_count": result["pending_review_count"],
        "status_counts": dict(result["status_counts"]),
        "allowed": sorted(
            (item["word"], item.get("lexical_status"))
            for item in result["script_allowed_words"]
        ),
        "oov": sorted(item["word"] for item in result["unannotated_oov_words"]),
        "candidates": [
            (
                item["id"], item["word"], item["kind"],
                item.get("review_route"), item.get("script_disposition"),
            )
            for item in result["review_candidates"]
        ],
    }


class DictionarySnapshotTest(unittest.TestCase):
    def setUp(self):
        self._snapshot = check.ENGLISH_WORDS_SNAPSHOT
        self._system = check.SYSTEM_WORD_LISTS
        check.english_words_environment.cache_clear()

    def tearDown(self):
        check.ENGLISH_WORDS_SNAPSHOT = self._snapshot
        check.SYSTEM_WORD_LISTS = self._system
        check.english_words_environment.cache_clear()

    def test_snapshot_is_preferred_over_system_dictionary(self):
        with tempfile.TemporaryDirectory() as tmp:
            snapshot = Path(tmp) / "english_words_snapshot.txt"
            system = Path(tmp) / "words"
            snapshot.write_text("zymurgy\nfoobaz\nfoobaz\nLondon\n", encoding="utf-8")
            system.write_text("systemonly\n", encoding="utf-8")
            check.ENGLISH_WORDS_SNAPSHOT = snapshot
            check.SYSTEM_WORD_LISTS = (system,)
            check.english_words_environment.cache_clear()
            words = check.english_words()
            env = check.english_words_environment()
            self.assertEqual(words, {"zymurgy", "foobaz"})
            self.assertEqual(env["source"], "snapshot")
            self.assertEqual(len(env["sha256"]), 64)
            self.assertIsNone(env["warning"])

    def test_missing_dictionary_warns_on_stderr_and_json(self):
        check.ENGLISH_WORDS_SNAPSHOT = Path("/nonexistent/english_words_snapshot.txt")
        check.SYSTEM_WORD_LISTS = (Path("/nonexistent/words"),)
        check.english_words_environment.cache_clear()
        stderr = io.StringIO()
        with contextlib.redirect_stderr(stderr):
            result = check.check_text(
                "Hello world.", profile="3000", events_path=EMPTY_EVENTS,
            )
        env = result["environment"]
        self.assertEqual(env["english_words_source"], "none")
        self.assertIsNone(env["english_words_sha256"])
        self.assertIn("dictionary", env["english_words_warning"].lower())
        self.assertIn("dictionary", stderr.getvalue().lower())

    def test_json_includes_environment_fingerprint(self):
        result = check.check_text("A student reads a book.", profile="3000")
        env = result["environment"]
        self.assertRegex(env["python_version"], r"^\d+\.\d+")
        self.assertIn(env["english_words_source"], {"snapshot", "system", "none"})
        self.assertIn("english_words_sha256", env)


class AdvisoryHistoryEvidenceTest(unittest.TestCase):
    def test_history_file_does_not_change_classification_or_routing(self):
        text = "We visited Edinburgh and saw a wildfire near a glorp."
        with tempfile.TemporaryDirectory() as tmp:
            missing = Path(tmp) / "missing.jsonl"
            history = Path(tmp) / "history.jsonl"
            history.write_text(
                json.dumps({
                    "word": "edinburgh",
                    "profile": "3000",
                    "outcome": "allow_current",
                    "material_hash": "a" * 64,
                    "timestamp": "2026-01-01T00:00:00+00:00",
                }) + "\n" + json.dumps({
                    "word": "wildfire",
                    "profile": "3000",
                    "outcome": "allow_current",
                    "material_hash": "b" * 64,
                    "timestamp": "2026-01-02T00:00:00+00:00",
                }) + "\n" + json.dumps({
                    "word": "edinburgh",
                    "profile": "3000",
                    "outcome": "unexplained_oov",
                    "material_hash": "c" * 64,
                    "timestamp": "2026-01-03T00:00:00+00:00",
                }) + "\n",
                encoding="utf-8",
            )
            without = check.check_text(
                text, profile="3000", events_path=EMPTY_EVENTS,
                advisory_history_path=missing,
            )
            with_hist = check.check_text(
                text, profile="3000", events_path=EMPTY_EVENTS,
                advisory_history_path=history,
            )
            self.assertEqual(classification_view(without), classification_view(with_hist))
            by_word = {item["word"]: item for item in with_hist["review_candidates"]}
            self.assertEqual(by_word["edinburgh"]["advisory_history"]["total"], 2)
            self.assertEqual(
                by_word["edinburgh"]["advisory_history"]["counts_by_outcome"],
                {"allow_current": 1, "unexplained_oov": 1},
            )
            self.assertEqual(
                by_word["wildfire"]["advisory_history"]["counts_by_outcome"],
                {"allow_current": 1},
            )
            self.assertTrue(
                all("advisory_history" not in item for item in without["review_candidates"])
            )

    def test_corrupt_history_file_is_ignored(self):
        with tempfile.TemporaryDirectory() as tmp:
            history = Path(tmp) / "history.jsonl"
            history.write_text("{not-json\n", encoding="utf-8")
            result = check.check_text(
                "A glorp appeared.", profile="3000", events_path=EMPTY_EVENTS,
                advisory_history_path=history,
            )
            self.assertTrue(
                all("advisory_history" not in item for item in result["review_candidates"])
            )
            self.assertGreaterEqual(result["unannotated_oov_count"], 0)


class FormationRouterPolicyTest(unittest.TestCase):
    """2026-10-07 owner policy: only curated-attested formation edges may
    auto-allow. Coincidental splits fail closed; plausible-but-untrusted
    paths become AI review items; teacher rulings are data, not code."""

    @classmethod
    def setUpClass(cls):
        from evolution import load_state
        cls.evolution = load_state(EMPTY_EVENTS)
        cls.routers = {
            profile: check.FormationRouter(
                profile, check.load_library(profile), cls.evolution,
            )
            for profile in ("3000", "3100")
        }

    def router(self, profile):
        return self.routers[profile]

    def decisions(self, word):
        return {
            profile: self.routers[profile].decide(word)
            for profile in ("3000", "3100")
        }

    TRAPS = {
        "mandate", "carton", "pantry", "hamstring", "petal", "outrage",
        "infantry", "nightmare", "bargain", "parsnip", "kidnap", "scarlet",
        "pigment", "bandage", "hammer", "slammer", "crumpet", "trumpet",
        "turnip", "candid", "ornament", "cornet", "sentry", "legend",
        "nominee", "stationary", "notion", "forestall", "emission",
        "scarcely", "mustard", "lumber", "plumber", "barley", "arson",
        "parson", "seminar", "manifold", "hamper", "pageant", "bandit",
        "pirate", "diesel", "dieseldom", "pulses", "tier", "flee",
        "carpet", "walnut", "delight", "profound",
    }

    def test_coincidental_splits_never_auto_allow(self):
        for word in sorted(self.TRAPS):
            for profile, (decision, ev) in self.decisions(word).items():
                if decision == "auto" and ev.get("kind") != "base":
                    self.fail(
                        f"{profile}:{word} auto-allowed via "
                        f"{ev.get('kind')}: {ev.get('path')}"
                    )

    def test_positive_set_auto_allows_via_curated_path(self):
        for word in (
            "renewable", "mechanism", "terrified", "despair", "unite",
            "fulfil", "artwork", "footprint", "smartphone", "victors",
            "inlaid", "sauce", "significance", "curiosity", "accuracy",
            "explanation", "gentler", "stronger", "happiest",
            "nationalism", "seasonal", "ashore", "butterfly",
        ):
            for profile, (decision, ev) in self.decisions(word).items():
                self.assertEqual(
                    decision, "auto",
                    f"{profile}:{word} must auto-allow, got "
                    f"{decision}/{ev.get('kind')} {ev.get('path')}",
                )

    def test_flee_is_oov_on_both_profiles(self):
        # Owner ruling: vowel change without an affix is not formation.
        for profile, (decision, ev) in self.decisions("flee").items():
            self.assertEqual(decision, "oov")
            self.assertEqual(ev.get("kind"), "none")

    def test_status_is_3100_curriculum_not_a_statue_relative(self):
        # Owner ruling: status~statue meaning split; a catvar-linked
        # family member can no longer certify the pair.
        decision, _ = self.decisions("status")["3000"]
        self.assertEqual(decision, "oov")
        decision, ev = self.decisions("status")["3100"]
        self.assertEqual(decision, "auto")
        self.assertEqual(ev.get("kind"), "base")

    def test_unite_and_despair_auto_via_owner_approved_or_wff(self):
        for profile, (decision, ev) in self.decisions("unite").items():
            self.assertEqual(decision, "auto")
            self.assertIn("united", ev.get("path", ""))
        for profile, (decision, ev) in self.decisions("despair").items():
            self.assertEqual(decision, "auto")
            self.assertIn("desper", ev.get("path", ""))

    def test_mechanism_auto_via_wff_root_link(self):
        for profile, (decision, ev) in self.decisions("mechanism").items():
            self.assertEqual(decision, "auto")
            self.assertIn("mechanic", ev.get("path", ""))

    def test_olympic_auto_on_both_profiles_by_owner_ruling(self):
        # Owner ruling 2026-10-07: "Olympic 算，直接放行" — the curriculum
        # proper name Olympics directly covers its adjective.
        decision, ev = self.decisions("olympic")["3000"]
        self.assertEqual(decision, "auto")
        self.assertIn("owner", ev.get("sources") or [])
        decision, ev = self.decisions("olympic")["3100"]
        self.assertEqual(decision, "auto")

    def test_fulfil_auto_via_owner_compound_on_3000(self):
        decision, ev = self.decisions("fulfil")["3000"]
        self.assertEqual(decision, "auto")
        self.assertIn("full", ev.get("path", ""))

    def test_victors_auto_via_lemma_then_affix(self):
        for profile, (decision, ev) in self.decisions("victors").items():
            self.assertEqual(decision, "auto")
            self.assertIn("victor", ev.get("path", ""))

    def test_forthcoming_has_no_plausible_path(self):
        for profile, (decision, ev) in self.decisions("forthcoming").items():
            self.assertEqual(decision, "review")
            self.assertEqual(ev.get("kind"), "root_candidate")

    def test_compound_false_never_auto(self):
        # COMPOUND_FALSE words have a tempting but wrong literal split
        # (arson <- ar+son); WFF-attested members like butterfly are
        # borderline flags, not failures — see traps for the blockers.
        for word in ("arson", "bargain", "dieseldom"):
            for profile, (decision, ev) in self.decisions(word).items():
                if decision == "auto" and ev.get("kind") not in {"base", "inflection"}:
                    self.fail(f"{profile}:{word} auto via {ev.get('path')}")

    def test_cmpr_false_nouns_cannot_take_comparative_path(self):
        # tier is a standalone -er noun; CMPR_FALSE blocks tier<-tie.
        for profile, (decision, ev) in self.decisions("tier").items():
            self.assertNotEqual(decision, "auto",
                                f"{profile}: tier must not auto via comparative")

    def test_ghost_verb_paradigms_route_to_review_not_auto(self):
        # MorphyNet extrapolates a full verb paradigm for every listed
        # lemma; WFF word types are authoritative when the lemma is listed
        # (hen/bird/culture are noun-only), so -ing/-ed/-s forms built on
        # the ghost verb reading become review items with the suggested
        # path instead of false script-allows.
        for word in ("henning", "flatting", "panning"):
            for profile, (decision, ev) in self.decisions(word).items():
                self.assertNotEqual(
                    decision, "auto",
                    f"{profile}:{word} must not auto-allow, got {ev.get('path')}",
                )
                self.assertEqual(decision, "review")
                self.assertTrue(ev.get("path"))

    def test_real_verb_inflections_still_auto(self):
        # speak/walk/cry are verb-typed in WFF; their -ing/-ed forms must
        # keep the auto tier so the guard does not block real paradigms.
        for word in ("speaking", "walked", "cries"):
            for profile, (decision, ev) in self.decisions(word).items():
                self.assertEqual(
                    decision, "auto",
                    f"{profile}:{word} must auto-allow, got "
                    f"{decision}/{ev.get('kind')} {ev.get('path')}",
                )
                self.assertTrue(
                    set(ev.get("sources") or ()) &
                    {"mn-inflectional", "rule:regular-inflection",
                     "rule:irregular-table"},
                    f"{profile}:{word} sources {ev.get('sources')}",
                )

    def test_inflection_autos_state_their_sources(self):
        # Every auto must carry formation_sources evidence — inflections
        # cite the regular rule and/or the MorphyNet inflectional row.
        for profile, (decision, ev) in self.decisions("came").items():
            self.assertEqual(decision, "auto")
            self.assertTrue(
                set(ev.get("sources") or ()) &
                {"mn-inflectional", "rule:irregular-table",
                 "rule:regular-inflection"},
                f"{profile}: came sources {ev.get('sources')}",
            )


if __name__ == "__main__":
    unittest.main()
