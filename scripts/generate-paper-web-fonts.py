#!/usr/bin/env python3
"""Generate SHA-pinned WOFF2 for Screen; keep original OTF for Print/PDF.

Run with Python fonttools[woff]==4.59.2 from a clean checkout.
The corpus file is a sorted, weight-specific character census of rendered
papers. The static sets below cover the fixed paper chrome. Its "library"
part (BUB-577) counts how many published papers use each character
(scripts/census-paper-font-corpus.mjs); characters at or above minPapers join
the supplement. Every original codepoint outside those sets remains in an
on-demand shard.
"""
import hashlib
import json
from pathlib import Path

import fontTools
from fontTools import subset
from fontTools.ttLib import TTFont
from fontTools.pens.recordingPen import DecomposingRecordingPen

if fontTools.__version__ != "4.59.2":
    raise RuntimeError("Use fonttools[woff]==4.59.2 to reproduce the delivered byte hashes")

ROOT = Path(__file__).resolve().parent.parent
BUNDLE = ROOT / "app/public/fonts/paper"
OUTPUT = ROOT / "app/public/assets/paper-fonts"
MANIFEST = ROOT / "app/src/shared-ui/papersurface/paperWebFonts.json"
CORE = MANIFEST.with_name("paperFontCore.json")
TERMES = MANIFEST.with_name("paperTermesFonts.json")
CORPUS = json.loads(Path(__file__).with_name("paper-font-corpus.json").read_text())
LIBRARY = CORPUS["library"]


def library_characters(weight):
    least = LIBRARY["minPapers"][weight]
    return {char for count, chars in LIBRARY[weight].items() if int(count[1:]) >= least for char in chars}


FALLBACKS = json.loads(Path(__file__).with_name("paper-font-fallback-partition.json").read_text())

# Paper text only: opening, question/section chrome, writing labels and the
# fixed punctuation used by PaperSurface. Future paper text is covered below.
COMMON = {
    "400": "本试卷共分满分考试时间分钟注意事项答题前请务必将姓名准考证号填写在答题卡上选择题非选择题写作阅读理解下面短文从每小题给出的四个选项中选出最佳项听力材料答案转涂作答不计入总分请将答案写在相应位置续写词汇注释（）：“”‘’—、，。；！？…",
    "700": "注意事项第部分节听力阅读语言运用写作第一二三四五六七八九十卷题答题区答案题号满分书面表达短文改错应用续写（）：“”‘’—、，。；！？…",
}
OUTPUT.mkdir(parents=True, exist_ok=True)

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

def outline(glyphs, name):
    pen = DecomposingRecordingPen(glyphs)
    glyphs[name].draw(pen)
    return pen.value

def output_font(font, name):
    font.flavor = "woff2"
    temporary = OUTPUT / (name + ".woff2.tmp")
    font.save(temporary)
    content = temporary.read_bytes()
    sha256 = digest(content)
    target = OUTPUT / f"{name}.{sha256[:16]}.woff2"
    temporary.replace(target)
    return target, {
        "path": f"/assets/paper-fonts/{target.name}",
        "sha256": sha256,
        "byteLength": len(content),
    }


def variation_cmap(font):
    table = font["cmap"].getcmap(0, 5)
    return table.uvsDict if table else {}


def verify_full_face(source, target):
    original = TTFont(source, recalcTimestamp=False)
    delivered = TTFont(target, recalcTimestamp=False)
    source_glyphs, delivered_glyphs = original.getGlyphSet(), delivered.getGlyphSet()
    assert delivered.getBestCmap() == original.getBestCmap()
    assert variation_cmap(delivered) == variation_cmap(original)
    assert delivered["hmtx"].metrics == original["hmtx"].metrics
    for name in original.getGlyphOrder():
        assert outline(delivered_glyphs, name) == outline(source_glyphs, name)
    cmap = ranges(delivered.getBestCmap())
    original.close()
    delivered.close()
    return cmap


termes = []
for suffix, weight, style in [
    ("regular", "400", "normal"), ("bold", "700", "normal"),
    ("italic", "400", "italic"), ("bolditalic", "700", "italic"),
]:
    source = BUNDLE / f"termes/texgyretermes-{suffix}.otf"
    font = TTFont(source, recalcTimestamp=False)
    target, asset = output_font(font, f"termes-{suffix}")
    font.close()
    termes.append({
        **asset, "family": "EQB Termes", "style": style, "weight": weight,
        "ranges": verify_full_face(source, target),
    })


def compact_json(value):
    return json.dumps(value, ensure_ascii=True, separators=(",", ":")) + "\n"


def descriptor(family, style, weight, asset):
    return {
        "family": family, "style": style, "weight": weight,
        "path": asset["path"], "sha256": asset["sha256"],
        "unicodeRange": ",".join(f"U+{a:x}" if a == b else f"U+{a:x}-{b:x}" for a, b in asset["ranges"]),
    }


core_assets = [
    {key: face[key] for key in ["family", "style", "weight", "path", "sha256"]}
    for face in termes if face["style"] == "normal"
]

def codepoints(encoded_ranges):
    return {code for first, last in encoded_ranges for code in range(first, last + 1)}


def subset_han(source_path, suffix, name, codes, selectors):
    font = TTFont(source_path, recalcTimestamp=False)
    options = subset.Options()
    options.layout_features = ["*"]
    options.name_IDs = ["*"]
    options.name_legacy = True
    options.name_languages = ["*"]
    sub = subset.Subsetter(options=options)
    sub.populate(unicodes=codes | selectors)
    sub.subset(font)
    # OFL reserved name: browser derivatives have their own primary name.
    family = "EQB Web Han Serif"
    ps_name = f"EQBWebHanSerif-{suffix}-{name}"
    for record in font["name"].names:
        value = {1: family, 3: ps_name, 4: f"{family} {suffix}",
                 6: ps_name, 16: family}.get(record.nameID)
        if value is not None:
            record.string = value.encode(record.getEncoding())
    cff = font["CFF "].cff
    cff.fontNames = [ps_name]
    cff.topDictIndex[0].FamilyName = family
    cff.topDictIndex[0].FullName = f"{family} {suffix}"
    return font


def emit_han_shard(source_path, weight, suffix, name, codes, selectors, pinned):
    if pinned:
        target = OUTPUT / Path(pinned["path"]).name
        if target.is_file() and digest(target.read_bytes()) == pinned["sha256"]:
            return target, {key: pinned[key] for key in ("path", "sha256", "byteLength")}
    font = subset_han(source_path, suffix, name, codes, selectors)
    target, asset = output_font(font, f"han-{weight}-{name}")
    font.close()
    if pinned:
        assert asset["sha256"] == pinned["sha256"], f"Non-reproducible fallback {weight}/{name}"
    return target, asset


faces = []
for weight, suffix in [("400", "Regular"), ("700", "Bold")]:
    source_path = BUNDLE / f"source-han-serif/SourceHanSerifCN-{suffix}.otf"
    source_digest = digest(source_path.read_bytes())
    partition = FALLBACKS[weight]
    assert source_digest == partition["sourceSha256"], f"Fallback partition source changed at weight {weight}"
    original = TTFont(source_path, recalcTimestamp=False)
    cmap = original.getBestCmap()
    glyphs = original.getGlyphSet()
    core = set(cmap) & (set(map(ord, COMMON[weight])) | set(range(32, 127)))
    supplement = (set(cmap) & (set(map(ord, CORPUS[weight])) | set(map(ord, library_characters(weight))))) - core
    chunks = [("core", core, core, None), ("supplement", supplement, supplement, None)]
    for index, pinned in enumerate(partition["shards"]):
        binary_codes = codepoints(pinned["ranges"])
        # Keep fallback bytes stable when new characters move into the
        # supplement. Disjoint FontFace Unicode ranges own glyph selection.
        chunks.append((f"fallback-{index}", binary_codes, binary_codes - core - supplement, pinned))
    original_uvs = variation_cmap(original)
    seen, uvs = set(), {}
    shards = []
    for name, binary_codes, active_codes, pinned in chunks:
        assert binary_codes
        target, asset = emit_han_shard(source_path, weight, suffix, name, binary_codes, set(original_uvs), pinned)
        # Inspect the delivered compressed WOFF2, including reused shards.
        actual = TTFont(target, recalcTimestamp=False)
        actual_cmap = actual.getBestCmap()
        assert set(actual_cmap) == binary_codes
        assert not seen.intersection(active_codes)
        seen.update(active_codes)
        actual_glyphs = actual.getGlyphSet()
        for code, glyph in actual_cmap.items():
            source_glyph = cmap[code]
            assert actual["hmtx"][glyph] == original["hmtx"][source_glyph]
            assert outline(actual_glyphs, glyph) == outline(glyphs, source_glyph)
        for selector, entries in variation_cmap(actual).items():
            for code, glyph in entries:
                if code in active_codes:
                    uvs.setdefault(selector, []).append((code, glyph))
                if glyph is not None:
                    assert actual["hmtx"][glyph] == original["hmtx"][glyph]
                    assert outline(actual_glyphs, glyph) == outline(glyphs, glyph)
        actual.close()
        if not active_codes:
            continue
        shard = {**asset, "ranges": ranges(active_codes)}
        shards.append(shard)
        if name == "core":
            core_assets.append(descriptor("EQB Source Han Serif", "normal", weight, shard))
    assert seen == set(cmap), f"Original Unicode coverage lost at weight {weight}"
    assert {key: sorted(value) for key, value in uvs.items()} == {
        key: sorted(value) for key, value in original_uvs.items()}
    faces.append({"family": "EQB Source Han Serif", "weight": weight, "style": "normal",
                  "sourcePath": str(source_path.relative_to(BUNDLE)),
                  "sourceSha256": source_digest, "shards": shards})
    print(f"{suffix}: {len(seen)} characters, {len(shards)} shards, core {shards[0]['byteLength']} bytes, "
          f"supplement {shards[1]['byteLength']} bytes", flush=True)
    original.close()

MANIFEST.write_text(compact_json(faces))
CORE.write_text(compact_json(core_assets))
TERMES.write_text(compact_json(termes))
# Keep previously published content-addressed files reachable for open tabs
# running older JS. The generated manifests select only the current assets.
print("PASS: complete cmap/variation coverage, outlines and horizontal metrics preserved")
