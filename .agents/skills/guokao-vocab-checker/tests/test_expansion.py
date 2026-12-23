from __future__ import annotations

import contextlib
import io
import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch


SKILL_ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(SKILL_ROOT / "scripts"))

import expand_library


class ExpansionSafetyTest(unittest.TestCase):
    def test_apply_accepts_only_curriculum_roots_and_recomputes_meta(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            temp = Path(temp_dir)
            library_path = temp / "profile.json"
            reviewed_path = temp / "reviewed.json"
            library = {
                "meta": {},
                "families": [{
                    "id": "fam_pure",
                    "headword": "pure",
                    "status": "ok",
                    "members": [{"word": "pure", "in_curriculum": True}],
                    "source_words": ["pure"],
                }],
                "index": {"pure": "fam_pure"},
            }
            library_path.write_text(json.dumps(library), encoding="utf-8")
            reviewed_path.write_text(
                json.dumps({"purify": "pure", "buggy": "bug"}), encoding="utf-8"
            )

            with patch.object(expand_library, "profile_path", return_value=library_path):
                with contextlib.redirect_stdout(io.StringIO()):
                    expand_library.apply_reviewed("3000", reviewed_path)

            updated = json.loads(library_path.read_text(encoding="utf-8"))
            self.assertIn("purify", updated["index"])
            self.assertNotIn("buggy", updated["index"])
            self.assertEqual(updated["meta"]["total_unique_words"], 2)
            self.assertEqual(updated["meta"]["total_derived_words"], 1)
            self.assertEqual(updated["meta"]["expansions"][-1]["profile"], "3000")
            self.assertEqual(len(list(temp.glob("profile.json.bak-3000-*"))), 1)


if __name__ == "__main__":
    unittest.main()
