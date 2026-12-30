#!/usr/bin/env python3
"""音标字体「EQB IPA」（BUB-790）：从 STIX Two Text Regular 切出拉丁字母和整套国际音标。

起因：试卷字体 Termes 缺 ɪ ʃ ʊ ʌ ʒ ɡ ː ˈ ˌ 等 13 个音标符号，浏览器逐字换系统字体，
一条音标粗细混杂（Owner 2026-12-30 截图）。音标整条改用这一个字体，不动试卷字体
（动了会改变所有卷的打印 HTML 哈希）。

用法：python3 scripts/generate-ipa-font.py <STIXTwoText[wght].ttf>
来源：https://github.com/google/fonts/tree/main/ofl/stixtwotext （OFL，许可在字体旁边）
写出 app/src/shared-ui/fonts/eqb-ipa.woff2 和 eqb-ipa.json（字体里有哪些字，verify-ipa-font.mjs 用）。
"""
import hashlib
import json
import sys
from pathlib import Path

import fontTools
from fontTools import subset
from fontTools.ttLib import TTFont
from fontTools.varLib import instancer

SOURCE_SHA256 = "7962b8b7811e6a896c9a91a0bccbb5241047770eb24d4997c5cb5fe21d5c0df2"
if fontTools.__version__ != "4.59.2":
    raise RuntimeError("Use fonttools[woff]==4.59.2 to reproduce the delivered bytes")

source = Path(sys.argv[1])
if hashlib.sha256(source.read_bytes()).hexdigest() != SOURCE_SHA256:
    raise RuntimeError("源字体不是登记的那一版 STIX Two Text 2.13")
out = Path(__file__).resolve().parent.parent / "app/src/shared-ui/fonts"

wanted = [*range(0x20, 0x7F), 0xA0, 0xB7, *range(0xDF, 0x100), 0x14B, 0x153, *range(0x250, 0x370),
          0x3B2, 0x3B8, 0x3C7, 0x2019, 0x207F, 0x208D, 0x208E]
font = instancer.instantiateVariableFont(TTFont(source, recalcTimestamp=False), {"wght": 400})
options = subset.Options()
options.layout_features = ["kern", "mark", "mkmk", "ccmp"]
options.name_IDs = [0, 1, 2, 3, 4, 5, 6, 13, 14]
cutter = subset.Subsetter(options)
cutter.populate(unicodes=wanted)
cutter.subset(font)
for record in list(font["name"].names):
    name = {1: "EQB IPA", 3: "EQB IPA 1", 4: "EQB IPA", 6: "EQBIPA-Regular"}.get(record.nameID)
    if name:
        font["name"].setName(name, record.nameID, record.platformID, record.platEncID, record.langID)
codes = sorted(font.getBestCmap())
font.flavor = "woff2"
target = out / "eqb-ipa.woff2"
font.save(target)
(out / "eqb-ipa.json").write_text(json.dumps({
    "family": "EQB IPA", "source": "STIX Two Text 2.13", "sourceSha256": SOURCE_SHA256,
    "sha256": hashlib.sha256(target.read_bytes()).hexdigest(), "characters": "".join(map(chr, codes)),
}, ensure_ascii=False, indent=2) + "\n")
print(target, target.stat().st_size, "bytes", len(codes), "characters")
