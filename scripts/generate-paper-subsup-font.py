#!/usr/bin/env python3
"""Generate the Termes superscript/subscript supplement faces (BUB-372).

TeX Gyre Termes and Source Han Serif both lack most Unicode superscripts and
subscripts (U+2070-209F): only the Latin-1 ¹²³ exist. A paper with CO₂ (U+2082)
could not be drawn, and the whole paper page refused to open. Imported paper
text keeps those characters as written, so the paper fonts supply them.

Each supplement face is built only from Termes' own outlines, so the glyphs
match the paper's English text:
- ₁₂₃ are Termes' designed one/two/three.superior moved to the subscript
  baseline, so CO₂ looks like the ² Termes already prints.
- Every other glyph is the bold Termes glyph (bold italic for italic faces)
  scaled to 0.6. At that size its stems match Termes' designed superiors
  (measured: regular .superior stem 81 units, bold x 0.6 = 88; regular x 0.6
  would be 51, visibly thin).
- Superscripts sit on Termes' superior baseline (y = 270, from two.superior);
  subscripts on OS/2 ySubscriptYOffset (y = -140). Italic faces move each
  glyph along the italic angle.

Vertical metrics are copied from the matching Termes face, so a line that
draws one of these glyphs keeps its height. The faces are declared as extra
'EQB Termes' faces with a unicode-range, so no font stack changes.

Outputs (deterministic with fonttools[woff]==4.59.2):
- app/public/fonts/paper/termes-subsup/eqb-termes-subsup-<face>.otf
  (Print HTML / server PDF, served like the other OTF faces)
- app/public/assets/paper-fonts/termes-subsup-<face>.<sha16>.woff2 (Screen)
- app/src/shared-ui/papersurface/paperTermesSubSupFonts.json
Run it, then update shared/papersurface/paperFonts.mjs sha256 values and
app/public/fonts/paper/SHA256SUMS (scripts/verify-paper-font-assets.mjs checks).
"""
import hashlib
import json
import math
from pathlib import Path

import fontTools
from fontTools.fontBuilder import FontBuilder
from fontTools.pens.t2CharStringPen import T2CharStringPen
from fontTools.pens.transformPen import TransformPen
from fontTools.pens.boundsPen import BoundsPen
from fontTools.ttLib import TTFont

if fontTools.__version__ != "4.59.2":
    raise RuntimeError("Use fonttools[woff]==4.59.2 to reproduce the delivered byte hashes")

ROOT = Path(__file__).resolve().parent.parent
BUNDLE = ROOT / "app/public/fonts/paper"
OTF_DIR = BUNDLE / "termes-subsup"
WEB_DIR = ROOT / "app/public/assets/paper-fonts"
MANIFEST = ROOT / "app/src/shared-ui/papersurface/paperTermesSubSupFonts.json"

SCALE = 0.6
SUP_BASELINE = 270
SUB_BASELINE = -140

DIGITS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine"]
SIGNS = ["plus", "minus", "equal", "parenleft", "parenright"]
SUP = {0x2070: "zero", 0x2071: "i", **{0x2074 + i: DIGITS[4 + i] for i in range(6)},
       **{0x207A + i: SIGNS[i] for i in range(5)}, 0x207F: "n"}
SUB = {**{0x2080 + i: DIGITS[i] for i in range(10)}, **{0x208A + i: SIGNS[i] for i in range(5)},
       0x2090: "a", 0x2091: "e", 0x2092: "o", 0x2093: "x", 0x2094: "schwa", 0x2095: "h", 0x2096: "k",
       0x2097: "l", 0x2098: "m", 0x2099: "n", 0x209A: "p", 0x209B: "s", 0x209C: "t"}
DESIGNED_SUB = {0x2081: "one.superior", 0x2082: "two.superior", 0x2083: "three.superior"}

FACES = [
    ("regular", "400", "normal", "Regular", "bold"),
    ("bold", "700", "normal", "Bold", "bold"),
    ("italic", "400", "italic", "Italic", "bolditalic"),
    ("bolditalic", "700", "italic", "BoldItalic", "bolditalic"),
]


def digest(data):
    return hashlib.sha256(data).hexdigest()


def ranges(codes):
    result = []
    for code in sorted(codes):
        if result and result[-1][1] + 1 == code:
            result[-1][1] = code
        else:
            result.append([code, code])
    return result


def build(suffix, weight, style, ps_style, scaled_source):
    base = TTFont(BUNDLE / f"termes/texgyretermes-{suffix}.otf", recalcTimestamp=False)
    heavy = TTFont(BUNDLE / f"termes/texgyretermes-{scaled_source}.otf", recalcTimestamp=False)
    base_glyphs, heavy_glyphs = base.getGlyphSet(), heavy.getGlyphSet()
    slant = math.tan(math.radians(-base["post"].italicAngle))
    order, cmap, charstrings, metrics = [".notdef"], {}, {}, {}

    notdef = T2CharStringPen(250, None)
    charstrings[".notdef"] = notdef.getCharString()
    metrics[".notdef"] = (250, 0)

    def add(code, glyphs, name, scale, baseline):
        glyph_name = f"uni{code:04X}"
        source = glyphs[name]
        width = round(source.width * scale)
        pen = T2CharStringPen(width, None)
        dx = round(baseline * slant)
        source.draw(TransformPen(pen, (scale, 0, 0, scale, dx, baseline)))
        charstrings[glyph_name] = pen.getCharString()
        bounds = BoundsPen(None)
        source.draw(TransformPen(bounds, (scale, 0, 0, scale, dx, baseline)))
        metrics[glyph_name] = (width, math.floor(bounds.bounds[0]) if bounds.bounds else 0)
        order.append(glyph_name)
        cmap[code] = glyph_name

    for code in sorted({**SUP, **SUB}):
        if code in DESIGNED_SUB:
            # The designed superior already sits on the superior baseline.
            add(code, base_glyphs, DESIGNED_SUB[code], 1, SUB_BASELINE - SUP_BASELINE)
        elif code in SUP:
            add(code, heavy_glyphs, SUP[code], SCALE, SUP_BASELINE)
        else:
            add(code, heavy_glyphs, SUB[code], SCALE, SUB_BASELINE)

    family = "EQB Termes SubSup"
    ps_name = f"EQBTermesSubSup-{ps_style}"
    builder = FontBuilder(1000, isTTF=False)
    builder.setupGlyphOrder(order)
    builder.setupCharacterMap(cmap)
    builder.setupCFF(ps_name, {"FullName": f"{family} {ps_style}"}, charstrings, {})
    builder.setupHorizontalMetrics(metrics)
    hhea, os2 = base["hhea"], base["OS/2"]
    builder.setupHorizontalHeader(ascent=hhea.ascent, descent=hhea.descent, lineGap=hhea.lineGap)
    builder.setupNameTable({
        "copyright": "Derived from TeX Gyre Termes (GUST e-foundry), GUST Font License. "
                     "Glyphs scaled and moved for superscripts and subscripts by EQB.",
        "familyName": family, "styleName": ps_style, "uniqueFontIdentifier": f"EQB:{ps_name}:1.000",
        "fullName": f"{family} {ps_style}", "psName": ps_name, "version": "Version 1.000",
        "licenseDescription": "GUST Font License (LPPL 1.3c or later); see termes/GUST-FONT-LICENSE.txt",
    })
    builder.setupOS2(
        sTypoAscender=os2.sTypoAscender, sTypoDescender=os2.sTypoDescender, sTypoLineGap=os2.sTypoLineGap,
        usWinAscent=os2.usWinAscent, usWinDescent=os2.usWinDescent, sxHeight=os2.sxHeight,
        sCapHeight=os2.sCapHeight, usWeightClass=os2.usWeightClass, fsSelection=os2.fsSelection,
        fsType=0, achVendID="EQB ", version=4,
    )
    builder.setupPost(italicAngle=base["post"].italicAngle, underlinePosition=base["post"].underlinePosition,
                      underlineThickness=base["post"].underlineThickness)
    # Termes' own timestamps: reproducible bytes.
    builder.updateHead(created=base["head"].created, modified=base["head"].modified, macStyle=base["head"].macStyle)
    font = builder.font
    base.close()
    heavy.close()
    return font, sorted(cmap)


def main():
    OTF_DIR.mkdir(parents=True, exist_ok=True)
    WEB_DIR.mkdir(parents=True, exist_ok=True)
    manifest = []
    for suffix, weight, style, ps_style, scaled_source in FACES:
        font, codes = build(suffix, weight, style, ps_style, scaled_source)
        otf = OTF_DIR / f"eqb-termes-subsup-{suffix}.otf"
        font.save(otf)
        otf_bytes = otf.read_bytes()
        font = TTFont(otf, recalcTimestamp=False)
        font.flavor = "woff2"
        temporary = WEB_DIR / f"termes-subsup-{suffix}.woff2.tmp"
        font.save(temporary)
        web_bytes = temporary.read_bytes()
        sha256 = digest(web_bytes)
        target = WEB_DIR / f"termes-subsup-{suffix}.{sha256[:16]}.woff2"
        temporary.replace(target)
        reread = TTFont(target)
        assert sorted(reread.getBestCmap()) == codes
        manifest.append({
            "family": "EQB Termes", "style": style, "weight": weight,
            "path": f"/assets/paper-fonts/{target.name}", "sha256": sha256, "byteLength": len(web_bytes),
            "otfPath": f"termes-subsup/{otf.name}", "otfSha256": digest(otf_bytes),
            "ranges": ranges(codes),
        })
        print(f"{suffix}: {len(codes)} glyphs, otf {len(otf_bytes)} bytes, woff2 {len(web_bytes)} bytes")
    MANIFEST.write_text(json.dumps(manifest, ensure_ascii=True, separators=(",", ":")) + "\n")


main()
