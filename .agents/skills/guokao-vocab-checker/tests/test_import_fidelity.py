from __future__ import annotations

import importlib.util
import json
import unittest
from pathlib import Path


SKILL_ROOT = Path(__file__).resolve().parent.parent
MODULE_PATH = SKILL_ROOT / "scripts" / "check_import_fidelity.py"
MANIFEST = SKILL_ROOT / "tests" / "stress_fidelity_sources.json"


def load_checker():
    spec = importlib.util.spec_from_file_location("check_import_fidelity_test", MODULE_PATH)
    module = importlib.util.module_from_spec(spec)
    assert spec.loader is not None
    spec.loader.exec_module(module)
    return module


class ImportFidelityTest(unittest.TestCase):
    def test_manifest_fixes_eight_hash_bound_pairs(self):
        data = json.loads(MANIFEST.read_text(encoding="utf-8"))
        self.assertEqual(len(data["pairs"]), 8)
        self.assertEqual(len({item["paper_id"] for item in data["pairs"]}), 8)
        for item in data["pairs"]:
            self.assertEqual(len(item["raw_sha256"]), 64)
            self.assertEqual(len(item["asset_sha256"]), 64)

    def test_exact_segment_is_found_inside_larger_raw_source(self):
        checker = load_checker()
        result = checker.compare_segment_tokens(
            ["portable", "device"],
            ["a", "portable", "device", "works"],
        )
        self.assertEqual(result["status"], "pass")
        self.assertEqual(result["added_tokens"], [])
        self.assertEqual(result["dropped_tokens"], [])

    def test_lexical_replacement_is_reported_not_normalized_away(self):
        checker = load_checker()
        result = checker.compare_segment_tokens(
            ["portable", "device"],
            ["a", "portable", "tool", "works"],
        )
        self.assertEqual(result["status"], "fail")
        self.assertIn("device", result["added_tokens"])
        self.assertIn("tool", result["dropped_tokens"])

    def test_dotted_initialism_spacing_is_safe_normalization(self):
        checker = load_checker()
        self.assertEqual(
            checker.lexical_tokens("Washington, D.C. at 8 a.m."),
            checker.lexical_tokens("Washington, D. C. at 8 a. m."),
        )


if __name__ == "__main__":
    unittest.main()
