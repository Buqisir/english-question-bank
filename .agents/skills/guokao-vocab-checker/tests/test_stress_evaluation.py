from __future__ import annotations

import importlib.util
import hashlib
import json
import tempfile
import unittest
from pathlib import Path


SKILL_ROOT = Path(__file__).resolve().parent.parent
MODULE_PATH = SKILL_ROOT / "scripts" / "evaluate_corpus.py"
ADVERSARIAL_MODULE_PATH = SKILL_ROOT / "scripts" / "run_adversarial.py"
GATE_MODULE_PATH = SKILL_ROOT / "scripts" / "stress_gate.py"
ARTIFACT_BUILDER_PATH = SKILL_ROOT / "scripts" / "build_stress_artifacts.py"
PREFLIGHT_MODULE_PATH = SKILL_ROOT / "scripts" / "preflight_stress_sources.py"
EXPORT_GOLD_MODULE_PATH = SKILL_ROOT / "scripts" / "export_teacher_gold_packet.py"
STRESS_SOURCES = SKILL_ROOT / "tests" / "stress_sources.json"
STRESS_SOURCES_V2 = SKILL_ROOT / "tests" / "stress_sources_v2.json"
GOLD_ASSIGNMENTS = SKILL_ROOT / "tests" / "stress_gold_assignments.json"
GOLD_ASSIGNMENTS_V2 = SKILL_ROOT / "tests" / "stress_gold_assignments_v2.json"
ADVERSARIAL_CASES = SKILL_ROOT / "tests" / "adversarial_cases.json"


def load_evaluator():
    spec = importlib.util.spec_from_file_location("evaluate_corpus_stress", MODULE_PATH)
    module = importlib.util.module_from_spec(spec)
    assert spec.loader is not None
    spec.loader.exec_module(module)
    return module


def load_adversarial_runner():
    spec = importlib.util.spec_from_file_location("run_adversarial_test", ADVERSARIAL_MODULE_PATH)
    module = importlib.util.module_from_spec(spec)
    assert spec.loader is not None
    spec.loader.exec_module(module)
    return module


def load_gate():
    spec = importlib.util.spec_from_file_location("stress_gate_test", GATE_MODULE_PATH)
    module = importlib.util.module_from_spec(spec)
    assert spec.loader is not None
    spec.loader.exec_module(module)
    return module


def load_artifact_builder():
    spec = importlib.util.spec_from_file_location(
        "build_stress_artifacts_test", ARTIFACT_BUILDER_PATH,
    )
    module = importlib.util.module_from_spec(spec)
    assert spec.loader is not None
    spec.loader.exec_module(module)
    return module


def load_preflight():
    spec = importlib.util.spec_from_file_location(
        "preflight_stress_sources_test", PREFLIGHT_MODULE_PATH,
    )
    module = importlib.util.module_from_spec(spec)
    assert spec.loader is not None
    spec.loader.exec_module(module)
    return module


def load_gold_exporter():
    spec = importlib.util.spec_from_file_location(
        "export_teacher_gold_packet_test", EXPORT_GOLD_MODULE_PATH,
    )
    module = importlib.util.module_from_spec(spec)
    assert spec.loader is not None
    spec.loader.exec_module(module)
    return module


class PaperAssetEvaluationTest(unittest.TestCase):
    def test_teacher_word_approval_is_final_but_prefix_application_is_audited(self):
        evaluator = load_evaluator()
        self.assertFalse(evaluator.needs_allowed_hit_audit({
            "lexical_status": "evolved_allowed",
        }))
        self.assertTrue(evaluator.needs_allowed_hit_audit({
            "lexical_status": "approved_derivation",
        }))
        self.assertTrue(evaluator.needs_allowed_hit_audit({
            "lexical_status": "structural_compound_allowed",
        }))

    def test_extracts_only_student_visible_reading_text_with_pointers(self):
        evaluator = load_evaluator()
        asset = {
            "schemaVersion": "paper-asset-v1",
            "paper": {"paperId": "paper-test"},
            "content": {
                "blocks": [{"type": "instruction", "text": "metadata leak"}],
                "groups": {
                    "group-test-reading-a": {
                        "groupId": "group-test-reading-a",
                        "groupType": "reading",
                        "title": "A",
                        "questionIds": ["q-test-021"],
                        "passage": {
                            "paragraphs": [
                                {"paragraphId": "p1", "text": "Visible passage."},
                            ],
                        },
                    },
                },
                "questions": {
                    "q-test-021": {
                        "questionId": "q-test-021",
                        "questionNo": 21,
                        "groupId": "group-test-reading-a",
                        "stem": "Visible stem?",
                        "options": [
                            {"label": "A", "text": "Visible option."},
                        ],
                    },
                },
            },
            "answerKey": {"answers": {"q-test-021": "answer leak"}},
            "analysis": {"groups": {"group-test-reading-a": "analysis leak"}},
        }

        passages = evaluator.extract_paper_asset_passages_data(asset)

        self.assertEqual(len(passages), 1)
        self.assertEqual(
            passages[0]["text"],
            "Visible passage.\nVisible stem?\nVisible option.",
        )
        self.assertEqual(
            [segment["json_pointer"] for segment in passages[0]["segments"]],
            [
                "/content/groups/group-test-reading-a/passage/paragraphs/0/text",
                "/content/questions/q-test-021/stem",
                "/content/questions/q-test-021/options/0/text",
            ],
        )
        self.assertTrue(all(len(segment["text_sha256"]) == 64 for segment in passages[0]["segments"]))
        self.assertNotIn("answer leak", passages[0]["text"])
        self.assertNotIn("analysis leak", passages[0]["text"])
        self.assertNotIn("metadata leak", passages[0]["text"])

    def test_evaluation_artifact_keeps_json_locators_without_source_text(self):
        evaluator = load_evaluator()
        passage = {
            "letter": "A",
            "group_id": "group-test-reading-a",
            "text": "A portable zorbax.",
            "segments": [{
                "json_pointer": "/content/groups/group-test-reading-a/passage/paragraphs/0/text",
                "text_sha256": "a" * 64,
                "text": "A portable zorbax.",
            }],
        }
        result = evaluator.evaluate_passage(
            {"group": "red_team", "file": "paper-asset.json"},
            passage,
            "3000",
        )

        self.assertEqual(result["source_locator"]["group_id"], "group-test-reading-a")
        self.assertEqual(
            result["source_locator"]["segments"],
            [{
                "json_pointer": "/content/groups/group-test-reading-a/passage/paragraphs/0/text",
                "text_sha256": "a" * 64,
            }],
        )
        self.assertNotIn("text", result["source_locator"]["segments"][0])

    def test_manifest_dispatches_paper_asset_sources(self):
        evaluator = load_evaluator()
        groups = {}
        questions = {}
        for offset, letter in enumerate("ABCD"):
            group_id = f"group-test-reading-{letter.lower()}"
            question_id = f"q-test-{21 + offset}"
            groups[group_id] = {
                "groupId": group_id,
                "groupType": "reading",
                "questionIds": [question_id],
                "passage": {"paragraphs": [{"text": f"Passage {letter}."}]},
            }
            questions[question_id] = {
                "questionId": question_id,
                "questionNo": 21 + offset,
                "groupId": group_id,
                "stem": f"Stem {letter}?",
                "options": [{"label": "A", "text": f"Option {letter}."}],
            }
        asset = {
            "schemaVersion": "paper-asset-v1",
            "paper": {"paperId": "paper-test"},
            "content": {"groups": groups, "questions": questions},
        }
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "paper-asset.json"
            path.write_text(json.dumps(asset), encoding="utf-8")
            passages = evaluator.extract_source_passages(
                path, {"source_type": "paper_asset"},
            )
        self.assertEqual([item["letter"] for item in passages], list("ABCD"))

    def test_manifest_can_select_reading_groups_without_renaming_passage_letters(self):
        evaluator = load_evaluator()
        groups = {}
        questions = {}
        for offset, letter in enumerate("ABCD"):
            group_id = f"g-{letter.lower()}"
            question_id = f"q-{offset + 21}"
            groups[group_id] = {
                "groupId": group_id,
                "groupType": "reading",
                "questionIds": [question_id],
                "passage": {"paragraphs": [{"text": f"Passage {letter}."}]},
            }
            questions[question_id] = {
                "questionId": question_id,
                "questionNo": offset + 21,
                "stem": f"Question {letter}?",
                "options": [],
            }
        asset = {
            "schemaVersion": "paper-asset-v1",
            "content": {"groups": groups, "questions": questions},
        }
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "paper-asset.json"
            path.write_text(json.dumps(asset), encoding="utf-8")
            passages = evaluator.extract_source_passages(path, {
                "source_type": "paper_asset",
                "passage_group_ids": ["g-b", "g-d"],
            })
        self.assertEqual(
            [(item["letter"], item["group_id"]) for item in passages],
            [("B", "g-b"), ("D", "g-d")],
        )

    def test_manifest_rejects_missing_or_nonreading_selected_groups(self):
        evaluator = load_evaluator()
        asset = {
            "schemaVersion": "paper-asset-v1",
            "content": {
                "groups": {
                    "g-a": {
                        "groupId": "g-a", "groupType": "reading",
                        "questionIds": [],
                        "passage": {"paragraphs": [{"text": "Reading."}]},
                    },
                    "g-seven": {
                        "groupId": "g-seven", "groupType": "sevenChoices",
                        "questionIds": [],
                        "passage": {"paragraphs": [{"text": "Seven choices."}]},
                    },
                },
                "questions": {},
            },
        }
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "paper-asset.json"
            path.write_text(json.dumps(asset), encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "not reading groups"):
                evaluator.extract_source_passages(path, {
                    "source_type": "paper_asset",
                    "passage_group_ids": ["g-seven"],
                })
            with self.assertRaisesRegex(ValueError, "Unknown passage_group_ids"):
                evaluator.extract_source_passages(path, {
                    "source_type": "paper_asset",
                    "passage_group_ids": ["g-missing"],
                })

    def test_student_visible_adapter_covers_nonreading_group_shapes(self):
        evaluator = load_evaluator()
        asset = {
            "schemaVersion": "paper-asset-v1",
            "content": {
                "groups": {
                    "g-seven": {
                        "groupId": "g-seven", "groupType": "sevenChoices",
                        "questionIds": ["q-seven"],
                        "passage": {"paragraphs": [{"text": "Seven passage."}]},
                        "optionBank": [{"label": "A", "text": "Seven option."}],
                    },
                    "g-cloze": {
                        "groupId": "g-cloze", "groupType": "cloze",
                        "questionIds": ["q-cloze"],
                        "passage": {"paragraphs": [{"text": "Cloze passage."}]},
                    },
                    "g-grammar": {
                        "groupId": "g-grammar", "groupType": "grammarFill",
                        "questionIds": ["q-grammar"],
                        "passage": {"paragraphs": [{"text": "Grammar (vary) passage."}]},
                    },
                    "g-writing": {
                        "groupId": "g-writing", "groupType": "writing",
                        "questionIds": [], "writingTaskId": "wt-one",
                        "passage": {"paragraphs": [{"text": "Writing material."}]},
                    },
                },
                "questions": {
                    "q-seven": {"stem": "36", "options": []},
                    "q-cloze": {
                        "stem": "41", "options": [{"label": "A", "text": "Cloze option."}],
                    },
                    "q-grammar": {"stem": "56", "options": []},
                },
                "writingTasks": {
                    "wt-one": {
                        "instruction": "duplicate material must not be traversed",
                        "continuationStarters": ["Starter one.", "Starter two."],
                    },
                },
                "blanks": {"secret": {"answer": "blank answer leak"}},
            },
            "answerKey": {"answers": {"q-cloze": "answer leak"}},
            "analysis": {"groups": {"g-cloze": "analysis leak"}},
        }

        groups = evaluator.extract_paper_asset_student_visible_data(asset)

        by_type = {item["group_type"]: item for item in groups}
        self.assertIn("Seven option.", by_type["sevenChoices"]["text"])
        self.assertIn("Cloze option.", by_type["cloze"]["text"])
        self.assertIn("Grammar (vary) passage.", by_type["grammarFill"]["text"])
        self.assertIn("Starter one.", by_type["writing"]["text"])
        self.assertIn("Starter two.", by_type["writing"]["text"])
        combined = "\n".join(item["text"] for item in groups)
        self.assertNotIn("duplicate material", combined)
        self.assertNotIn("answer leak", combined)
        self.assertNotIn("analysis leak", combined)
        self.assertNotIn("blank answer leak", combined)
        writing_pointers = [
            item["json_pointer"] for item in by_type["writing"]["segments"]
        ]
        self.assertIn(
            "/content/writingTasks/wt-one/continuationStarters/0",
            writing_pointers,
        )

    def test_table_resource_marker_is_not_student_visible_vocabulary(self):
        evaluator = load_evaluator()
        asset = {
            "schemaVersion": "paper-asset-v1",
            "content": {
                "groups": {
                    "g-reading": {
                        "groupId": "g-reading", "groupType": "reading",
                        "questionIds": [],
                        "passage": {"paragraphs": [{
                            "text": "[表: fig-paper-reading-a-table-1] Los Angeles Rams",
                        }]},
                    },
                },
                "questions": {},
            },
        }
        groups = evaluator.extract_paper_asset_student_visible_data(asset)
        self.assertEqual(groups[0]["text"], "Los Angeles Rams")
        self.assertNotIn("fig-paper", groups[0]["text"])


class StressManifestTest(unittest.TestCase):
    def test_gold_metrics_keep_twelve_required_when_replacement_slots_are_empty(self):
        builder = load_artifact_builder()
        result = builder.gold_metrics({
            "required_passages": 12,
            "assignments": [{"status": "awaiting_teacher"} for _ in range(9)],
        }, [])
        self.assertEqual(result["status"], "pending_teacher_labels")
        self.assertEqual(result["required_passages"], 12)
        self.assertEqual(result["assigned_passages"], 9)

    def test_fixed_stress_corpus_has_main_and_reserve_passage_counts(self):
        config = json.loads(STRESS_SOURCES.read_text(encoding="utf-8"))
        counts = {}
        for paper in config["papers"]:
            counts[paper["group"]] = counts.get(paper["group"], 0) + 1
            self.assertEqual(paper["source_type"], "paper_asset")
            self.assertEqual(len(paper["sha256"]), 64)
        self.assertEqual(
            counts,
            {"red_team": 8, "blind1": 4, "blind2": 4, "reserve": 4},
        )
        self.assertEqual((counts["red_team"] + counts["blind1"] + counts["blind2"]) * 4, 64)
        self.assertEqual(counts["reserve"] * 4, 16)

    def test_teacher_gold_assignments_are_fixed_before_evaluation(self):
        config = json.loads(GOLD_ASSIGNMENTS.read_text(encoding="utf-8"))
        counts = {}
        for item in config["assignments"]:
            counts[item["group"]] = counts.get(item["group"], 0) + 1
            self.assertEqual(item["status"], "awaiting_teacher")
            self.assertEqual(item["labels"], {})
        self.assertEqual(counts, {"red_team": 6, "blind2": 3})
        self.assertEqual(config["required_passages"], 12)
        self.assertEqual(config["unassigned_replacement_slots"], 3)
        self.assertTrue(config["replacement_selected_before_reserve_exposure"])
        self.assertEqual(len(config["retired_assignments"]), 6)

    def test_v2_manifest_fixes_two_new_sixteen_passage_batches(self):
        config = json.loads(STRESS_SOURCES_V2.read_text(encoding="utf-8"))
        counts = {}
        selected = set()
        for paper in config["papers"]:
            self.assertEqual(paper["source_type"], "paper_asset")
            self.assertEqual(len(paper["sha256"]), 64)
            group_ids = paper["passage_group_ids"]
            self.assertEqual(len(group_ids), len(set(group_ids)))
            counts[paper["group"]] = counts.get(paper["group"], 0) + len(group_ids)
            for group_id in group_ids:
                key = (paper["paper_id"], group_id)
                self.assertNotIn(key, selected)
                selected.add(key)
        self.assertEqual(counts, {"reserve2": 16, "reserve3": 16, "blind2": 16})
        reserve3 = {
            item["paper_id"]: item["passage_group_ids"]
            for item in config["papers"] if item["group"] == "reserve3"
        }
        self.assertEqual(
            reserve3["paper-zj-2022-jan"], ["group-zj-2022-jan-reading-a"],
        )
        self.assertEqual(
            reserve3["paper-zj-2022-jun"], ["group-zj-2022-jun-reading-b"],
        )
        self.assertEqual(
            reserve3["paper-zj-2021-jun"], ["group-zj-2021-jun-reading-c"],
        )
        self.assertEqual(
            reserve3["paper-zj-2021-jan"], ["group-zj-2021-jan-reading-a"],
        )

    def test_v2_gold_is_deterministic_six_plus_six_with_dormant_reserve3(self):
        config = json.loads(GOLD_ASSIGNMENTS_V2.read_text(encoding="utf-8"))
        sources = json.loads(STRESS_SOURCES_V2.read_text(encoding="utf-8"))

        def selected_for(batch):
            source = (
                config["assignments"] if batch != "reserve3"
                else config["replacement_assignments"]
            )
            return [
                (item["paper_id"], item["passage"])
                for item in source if item["group"] == batch
            ]

        # 曝光退役槽位与课标不符试卷不参与选择；其余按声明的确定性算法顺延：
        # sha256("stress-gold-v2|批次|试卷|篇章") 升序、按批次的每卷上限、取前六。
        exposed = {
            (item["group"], item["group_id"])
            for item in config["retired_assignments"]
            if item["status"] == "retired_results_exposed_before_teacher_labels"
        }
        constraints = config["selection_constraints"]
        excluded_papers = set(constraints["excluded_papers_curriculum_mismatch"])
        per_paper_cap = constraints["per_paper_cap"]

        def expected_for(batch):
            candidates = []
            for paper in sources["papers"]:
                if paper["group"] != batch or paper["paper_id"] in excluded_papers:
                    continue
                for group_id in paper["passage_group_ids"]:
                    letter = group_id.rsplit("-", 1)[-1].upper()
                    seed = f"stress-gold-v2|{batch}|{paper['paper_id']}|{letter}"
                    rank = hashlib.sha256(seed.encode("utf-8")).hexdigest()
                    candidates.append((rank, paper["paper_id"], group_id, letter))
            candidates.sort()
            picked, per_paper = [], {}
            for rank, paper_id, group_id, letter in candidates:
                if (batch, group_id) in exposed:
                    continue
                if per_paper.get(paper_id, 0) >= per_paper_cap[batch]:
                    continue
                per_paper[paper_id] = per_paper.get(paper_id, 0) + 1
                picked.append((paper_id, letter))
                if len(picked) == 6:
                    break
            return picked

        self.assertEqual(selected_for("reserve2"), expected_for("reserve2"))
        self.assertEqual(selected_for("blind2"), expected_for("blind2"))
        self.assertEqual(
            [(p, l) for p, l in selected_for("reserve3")],
            expected_for("reserve3"),
        )
        # 现役与休眠槽位不得含曝光退役槽位或课标不符试卷。
        for item in config["assignments"] + config["replacement_assignments"]:
            self.assertNotIn((item["group"], item["group_id"]), exposed)
            self.assertNotIn(item["paper_id"], excluded_papers)
        self.assertEqual(len(selected_for("reserve3")), 6)
        self.assertEqual(len(config["assignments"]), 12)
        self.assertEqual(config["required_passages"], 12)
        self.assertTrue(all(
            item["status"] == "awaiting_teacher" and item["labels"] == {}
            for item in config["assignments"]
        ))
        self.assertTrue(all(
            item["status"] == "dormant_unlabeled" and item["labels"] == {}
            for item in config["replacement_assignments"]
        ))
        self.assertGreaterEqual(len(config["retired_assignments"]), 15)

    def test_v2_structural_preflight_passes_without_lexical_results(self):
        preflight = load_preflight()
        result = preflight.validate_sources(STRESS_SOURCES_V2, STRESS_SOURCES)
        self.assertEqual(result["status"], "pass")
        self.assertEqual(result["selected_passages"], {
            "blind2": 16, "reserve2": 16, "reserve3": 16,
        })
        self.assertEqual(result["new_batch_overlap_with_v1"], [])
        self.assertNotIn("oov", json.dumps(result).casefold())

    def test_v2_teacher_packet_exports_only_the_twelve_active_clean_passages(self):
        exporter = load_gold_exporter()
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / "packet"
            self.assertEqual(exporter.main([
                "--output-dir", str(output),
                "--sources", str(STRESS_SOURCES_V2),
                "--assignments", str(GOLD_ASSIGNMENTS_V2),
            ]), 0)
            manifest = json.loads(
                (output / "packet-manifest.json").read_text(encoding="utf-8")
            )
            labels = json.loads(
                (output / "teacher-labels-template.json").read_text(
                    encoding="utf-8"
                )
            )
            self.assertEqual(len(manifest["items"]), 12)
            self.assertEqual(len(labels["assignments"]), 12)
            self.assertEqual(
                {item["group"] for item in labels["assignments"]},
                {"reserve2", "blind2"},
            )
            passage_files = sorted(output.glob("[0-9][0-9]-*.md"))
            self.assertEqual(len(passage_files), 12)
            combined = "\n".join(
                path.read_text(encoding="utf-8") for path in passage_files
            )
            self.assertNotIn("ALLOW:", combined)
            self.assertNotIn("final_unexplained_oov_words", combined)


class AdversarialRunnerTest(unittest.TestCase):
    def test_case_assertions_use_public_checker_outputs(self):
        runner = load_adversarial_runner()
        result = runner.evaluate_case({
            "id": "context-inline-gloss",
            "category": "context",
            "runs": [{
                "profile": "3000",
                "text": "A pedestrian（行人）waited.",
                "expect": {
                    "annotated": {"contains": ["pedestrian"]},
                    "oov": {"excludes": ["pedestrian"]},
                },
            }],
        })
        self.assertTrue(result["passed"])
        self.assertEqual(result["failures"], [])

    def test_case_bank_has_the_six_approved_attack_allocations(self):
        config = json.loads(ADVERSARIAL_CASES.read_text(encoding="utf-8"))
        counts = {}
        ids = set()
        for case in config["cases"]:
            counts[case["category"]] = counts.get(case["category"], 0) + 1
            self.assertNotIn(case["id"], ids)
            ids.add(case["id"])
            self.assertTrue(case["runs"])
        self.assertEqual(
            counts,
            {
                "morphology": 9,
                "word_formation": 11,
                "context": 22,
                "ocr_cleanup": 9,
                "profile_evolution": 10,
                "json_boundary": 9,
            },
        )
        self.assertEqual(len(config["cases"]), 70)


class BlindGateTest(unittest.TestCase):
    @staticmethod
    def _write_complete_gold_files(root: Path, group: str) -> tuple[Path, Path]:
        assignments = []
        labels = []
        for index in range(6):
            identity = {
                "group": group,
                "paper_id": f"paper-{index}",
                "group_id": f"group-{index}",
                "passage": chr(ord("A") + index % 4),
            }
            assignments.append({
                **identity, "status": "awaiting_teacher", "labels": {},
            })
            labels.append({
                **identity,
                "status": "complete",
                "labels": {
                    "unexplained_oov": [],
                    "annotated_oov": [],
                    "definition_method": [],
                    "guessing_target": [],
                },
            })
        assignment_path = root / "assignments.json"
        label_path = root / "labels.json"
        assignment_path.write_text(json.dumps({
            "schema_version": 2,
            "assignments": assignments,
            "replacement_assignments": [],
        }), encoding="utf-8")
        label_path.write_text(json.dumps({
            "schema_version": 2, "assignments": labels,
        }), encoding="utf-8")
        return assignment_path, label_path

    def test_burned_batch_is_replaced_not_double_counted_in_final_metrics(self):
        builder = load_artifact_builder()
        events = [
            {"group": "blind1", "action": "expose"},
            {"group": "blind1", "action": "burn"},
            {"group": "reserve", "action": "expose", "replacement_for": "blind1"},
            {"group": "reserve", "action": "pass", "replacement_for": "blind1"},
        ]
        self.assertEqual(builder.accepted_artifact_group("blind1", events), "reserve")
        self.assertIsNone(builder.accepted_artifact_group("blind2", events))

        burned_replacement = events[:-1] + [{
            "group": "reserve", "action": "burn", "replacement_for": "blind1",
        }]
        self.assertEqual(
            builder.sealed_stage_status("blind1", burned_replacement), "fail",
        )

    def test_blind2_requires_blind1_pass_and_reserve_requires_a_burn(self):
        gate = load_gate()
        self.assertEqual(gate.unlock_reason("blind1", []), "first sealed batch")
        with self.assertRaisesRegex(ValueError, "blind1 must pass"):
            gate.unlock_reason("blind2", [])
        with self.assertRaisesRegex(ValueError, "burned blind batch"):
            gate.unlock_reason("reserve", [])

        passed = [{"action": "pass", "group": "blind1", "id": "pass-1"}]
        self.assertEqual(gate.unlock_reason("blind2", passed), "blind1 passed")
        burned = [{"action": "burn", "group": "blind1", "id": "burn-1"}]
        self.assertEqual(gate.unlock_reason("reserve", burned), "blind batch burned")

    def test_exposure_is_single_use_and_reserve_can_replace_burned_blind1(self):
        gate = load_gate()
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            ledger = root / "events.jsonl"
            artifact = root / "artifact.json"
            artifact.write_text("{}", encoding="utf-8")
            gate.record_event(
                group="blind1", action="expose", artifact=artifact,
                reason="first sealed run", path=ledger,
            )
            with self.assertRaisesRegex(ValueError, "already been exposed"):
                gate.unlock_reason("blind1", gate.read_events(ledger))
            gate.record_event(
                group="blind1", action="burn", artifact=artifact,
                reason="rule defect found", path=ledger,
            )
            self.assertEqual(
                gate.unlock_context("reserve", gate.read_events(ledger))["replacement_for"],
                "blind1",
            )
            gate.record_event(
                group="reserve", action="expose", artifact=artifact,
                reason="replacement run", replacement_for="blind1", path=ledger,
            )
            gate.record_event(
                group="reserve", action="pass", artifact=artifact,
                reason="replacement passed", replacement_for="blind1", path=ledger,
            )
            self.assertEqual(
                gate.unlock_reason("blind2", gate.read_events(ledger)),
                "blind1 passed",
            )

    def test_v2_reserve2_requires_gold_freeze_and_preserves_assignment_hash(self):
        gate = load_gate()
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            ledger = root / "events.jsonl"
            artifact = root / "artifact.json"
            artifact.write_text("{}", encoding="utf-8")
            gate.record_event(
                group="blind1", action="expose", artifact=artifact,
                reason="v1", path=ledger,
            )
            gate.record_event(
                group="blind1", action="burn", artifact=artifact,
                reason="v1 defect", path=ledger,
            )
            gate.record_event(
                group="reserve", action="expose", artifact=artifact,
                reason="v1 replacement", replacement_for="blind1", path=ledger,
            )
            gate.record_event(
                group="reserve", action="burn", artifact=artifact,
                reason="v1 replacement defect", replacement_for="blind1", path=ledger,
            )
            assignments, labels = self._write_complete_gold_files(root, "reserve2")
            assignment_sha = hashlib.sha256(assignments.read_bytes()).hexdigest()
            with self.assertRaisesRegex(ValueError, "gold_freeze"):
                gate.unlock_context(
                    "reserve2", gate.read_events(ledger),
                    require_gold_freeze=True,
                    assignments_sha256=assignment_sha,
                )
            freeze = gate.record_gold_freeze(
                group="reserve2", labels=labels, assignments=assignments,
                path=ledger,
            )
            self.assertEqual(freeze["action"], "gold_freeze")
            self.assertEqual(freeze["assignments_sha256"], assignment_sha)
            context = gate.unlock_context(
                "reserve2", gate.read_events(ledger),
                require_gold_freeze=True,
                assignments_sha256=assignment_sha,
            )
            self.assertEqual(context["replacement_for"], "blind1")
            with self.assertRaisesRegex(ValueError, "assignment hash mismatch"):
                gate.unlock_context(
                    "reserve2", gate.read_events(ledger),
                    require_gold_freeze=True,
                    assignments_sha256="0" * 64,
                )

    def test_v2_replacement_chain_uses_reserve3_only_after_a_new_burn(self):
        gate = load_gate()
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            artifact = root / "artifact.json"
            artifact.write_text("{}", encoding="utf-8")

            def legacy_burned(ledger):
                gate.record_event(
                    group="blind1", action="expose", artifact=artifact,
                    reason="v1", path=ledger,
                )
                gate.record_event(
                    group="blind1", action="burn", artifact=artifact,
                    reason="v1 defect", path=ledger,
                )
                gate.record_event(
                    group="reserve", action="expose", artifact=artifact,
                    reason="v1 replacement", replacement_for="blind1", path=ledger,
                )
                gate.record_event(
                    group="reserve", action="burn", artifact=artifact,
                    reason="v1 replacement defect", replacement_for="blind1", path=ledger,
                )

            ledger_stage1 = root / "stage1.jsonl"
            legacy_burned(ledger_stage1)
            gate.record_event(
                group="reserve2", action="expose", artifact=artifact,
                reason="v2 replacement", replacement_for="blind1",
                path=ledger_stage1,
            )
            gate.record_event(
                group="reserve2", action="burn", artifact=artifact,
                reason="v2 defect", replacement_for="blind1",
                path=ledger_stage1,
            )
            self.assertEqual(
                gate.unlock_context(
                    "reserve3", gate.read_events(ledger_stage1),
                )["replacement_for"],
                "blind1",
            )

            ledger_stage2 = root / "stage2.jsonl"
            legacy_burned(ledger_stage2)
            gate.record_event(
                group="reserve2", action="expose", artifact=artifact,
                reason="v2 replacement", replacement_for="blind1",
                path=ledger_stage2,
            )
            gate.record_event(
                group="reserve2", action="pass", artifact=artifact,
                reason="v2 passed", replacement_for="blind1",
                path=ledger_stage2,
            )
            gate.record_event(
                group="blind2", action="expose", artifact=artifact,
                reason="second stage", path=ledger_stage2,
            )
            gate.record_event(
                group="blind2", action="burn", artifact=artifact,
                reason="second-stage defect", path=ledger_stage2,
            )
            self.assertEqual(
                gate.unlock_context(
                    "reserve3", gate.read_events(ledger_stage2),
                )["replacement_for"],
                "blind2",
            )

    def test_sealed_evaluation_records_one_exposure_event(self):
        evaluator = load_evaluator()
        gate = load_gate()
        groups = {}
        questions = {}
        for offset, letter in enumerate("ABCD"):
            group_id = f"g-{letter.lower()}"
            question_id = f"q-{offset + 21}"
            groups[group_id] = {
                "groupId": group_id, "groupType": "reading",
                "questionIds": [question_id],
                "passage": {"paragraphs": [{"text": f"Passage {letter}."}]},
            }
            questions[question_id] = {
                "questionId": question_id, "questionNo": offset + 21,
                "stem": f"Question {letter}?", "options": [],
            }
        asset = {
            "schemaVersion": "paper-asset-v1",
            "content": {"groups": groups, "questions": questions},
        }
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source = root / "paper-asset.json"
            source.write_text(json.dumps(asset), encoding="utf-8")
            manifest = root / "sources.json"
            manifest.write_text(json.dumps({
                "schema_version": 1, "sealed_gate": True, "root": str(root),
                "papers": [{
                    "group": "blind1", "paper_id": "paper-one",
                    "source_type": "paper_asset", "file": source.name,
                    "sha256": hashlib.sha256(source.read_bytes()).hexdigest(),
                }],
            }), encoding="utf-8")
            output = root / "blind1.json"
            ledger = root / "events.jsonl"
            self.assertEqual(evaluator.main([
                "--sources", str(manifest), "--groups", "blind1",
                "--unlock-blind", "--gate-events", str(ledger),
                "--output", str(output),
            ]), 0)
            events = gate.read_events(ledger)
            self.assertEqual([(item["group"], item["action"]) for item in events], [
                ("blind1", "expose"),
            ])
            result = json.loads(output.read_text(encoding="utf-8"))
            self.assertEqual(len(result["audit_policy_sha256"]), 64)
            with self.assertRaisesRegex(SystemExit, "already been exposed"):
                evaluator.main([
                    "--sources", str(manifest), "--groups", "blind1",
                    "--unlock-blind", "--gate-events", str(ledger),
                    "--output", str(output),
                ])

    def test_burned_sealed_batch_can_only_rerun_as_regression(self):
        evaluator = load_evaluator()
        gate = load_gate()
        groups = {}
        questions = {}
        for offset, letter in enumerate("ABCD"):
            group_id = f"g-{letter.lower()}"
            question_id = f"q-{offset + 21}"
            groups[group_id] = {
                "groupId": group_id, "groupType": "reading",
                "questionIds": [question_id],
                "passage": {"paragraphs": [{"text": f"Passage {letter}."}]},
            }
            questions[question_id] = {
                "questionId": question_id, "questionNo": offset + 21,
                "stem": f"Question {letter}?", "options": [],
            }
        asset = {
            "schemaVersion": "paper-asset-v1",
            "content": {"groups": groups, "questions": questions},
        }
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source = root / "paper-asset.json"
            source.write_text(json.dumps(asset), encoding="utf-8")
            manifest = root / "sources.json"
            manifest.write_text(json.dumps({
                "schema_version": 1, "sealed_gate": True, "root": str(root),
                "papers": [{
                    "group": "blind1", "paper_id": "paper-one",
                    "source_type": "paper_asset", "file": source.name,
                    "sha256": hashlib.sha256(source.read_bytes()).hexdigest(),
                }],
            }), encoding="utf-8")
            artifact = root / "first.json"
            ledger = root / "events.jsonl"
            evaluator.main([
                "--sources", str(manifest), "--groups", "blind1",
                "--unlock-blind", "--gate-events", str(ledger),
                "--output", str(artifact),
            ])
            gate.record_event(
                group="blind1", action="burn", artifact=artifact,
                reason="confirmed rule defect", path=ledger,
            )
            events_before = gate.read_events(ledger)
            regression = root / "regression.json"
            self.assertEqual(evaluator.main([
                "--sources", str(manifest), "--groups", "blind1",
                "--unlock-blind", "--burned-as-regression",
                "--gate-events", str(ledger), "--output", str(regression),
            ]), 0)
            self.assertEqual(gate.read_events(ledger), events_before)
            self.assertTrue(regression.exists())

            fresh_ledger = root / "fresh-events.jsonl"
            with self.assertRaisesRegex(SystemExit, "must already be burned"):
                evaluator.main([
                    "--sources", str(manifest), "--groups", "blind1",
                    "--unlock-blind", "--burned-as-regression",
                    "--gate-events", str(fresh_ledger),
                    "--output", str(regression),
                ])


if __name__ == "__main__":
    unittest.main()
