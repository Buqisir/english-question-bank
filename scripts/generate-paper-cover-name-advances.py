#!/usr/bin/env python3
"""Bold cover-name advances (卷头卷名). Requires fonttools==4.59.2; no system fonts.

The cover name is set bold in "EQB Termes", falling back to "EQB Source Han
Serif" for characters Termes lacks; CSS disables kerning and ligatures
(shared/papersurface/fontRendering.css), so a line's width is the sum of its
advances. Compact form: one default width plus the characters whose width
differs, grouped by width. Run from the repository root; --check compares
without writing.
"""
import hashlib
import json
from pathlib import Path
import sys
from fontTools.ttLib import TTFont

root = Path(__file__).resolve().parent.parent
bundle = root / "app/public/fonts/paper"
primary_path = bundle / "termes/texgyretermes-bold.otf"
fallback_path = bundle / "source-han-serif/SourceHanSerifCN-Bold.otf"

def advances(path):
    font = TTFont(path)
    units = font["head"].unitsPerEm
    return {chr(code): round(font["hmtx"][glyph][0] * 1000 / units, 3)
            for code, glyph in font.getBestCmap().items()}

def digest(path):
    return "sha256:" + hashlib.sha256(path.read_bytes()).hexdigest()

merged = advances(fallback_path) | advances(primary_path)
default = 1000
by_width = {}
for character, units in merged.items():
    if units == default:
        continue
    by_width.setdefault(units, []).append(character)
table = {
    "artifactId": "termes-source-han-bold-advances-v1",
    "fontFaceId": "EQB Termes",
    "weight": "700",
    "fontFileSha256": digest(primary_path),
    "fallbackFontFaceId": "EQB Source Han Serif",
    "fallbackFontFileSha256": digest(fallback_path),
    "unitsPerEm": 1000,
    "defaultAdvanceUnits": default,
    "advanceUnitsByWidth": {
        (str(int(w)) if float(w).is_integer() else str(w)): "".join(sorted(chars))
        for w, chars in sorted(by_width.items())
    },
}
output = root / "shared/paper-canonical/termes-source-han-bold-advances-v1.json"
text = json.dumps(table, ensure_ascii=False, indent=2) + "\n"
if "--check" in sys.argv:
    assert output.read_text() == text, "Bundled bold cover-name advances drift"
    print("PASS: bold cover-name advances reproduce from the bundled font bytes")
else:
    output.write_text(text)
