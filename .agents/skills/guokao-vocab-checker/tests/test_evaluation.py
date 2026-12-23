from __future__ import annotations

import importlib.util
import json
import unittest
from pathlib import Path


SKILL_ROOT = Path(__file__).resolve().parent.parent
SOURCES = SKILL_ROOT / "tests" / "evaluation_sources.json"


class EvaluationCorpusTest(unittest.TestCase):
    def test_fixed_corpus_has_twenty_papers_and_eighty_passages(self):
        config = json.loads(SOURCES.read_text(encoding="utf-8"))
        counts = {}
        for paper in config["papers"]:
            counts[paper["group"]] = counts.get(paper["group"], 0) + 1
            self.assertEqual(len(paper["sha256"]), 64)
        self.assertEqual(
            counts,
            {"dev": 12, "regression": 4, "blind1": 2, "blind2": 2},
        )
        self.assertEqual(len(config["papers"]) * 4, 80)

    def test_evaluation_artifact_compactor_excludes_source_sentences(self):
        path = SKILL_ROOT / "scripts" / "evaluate_corpus.py"
        spec = importlib.util.spec_from_file_location("evaluate_corpus", path)
        module = importlib.util.module_from_spec(spec)
        assert spec.loader is not None
        spec.loader.exec_module(module)
        compact = module.compact_item({
            "word": "glorp",
            "count": 1,
            "kind": "semantic",
            "sentence": "Full copyrighted source sentence.",
            "context": "Full copyrighted source sentence.",
        })
        self.assertEqual(compact, {
            "word": "glorp", "count": 1, "kind": "semantic",
        })


if __name__ == "__main__":
    unittest.main()
