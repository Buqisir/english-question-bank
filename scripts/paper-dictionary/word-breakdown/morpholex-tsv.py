#!/usr/bin/env python3
# MorphoLEX_en.xlsx → 词\t拆分 的 TSV（build-word-breakdowns.mjs 用来核对拆法，只在本机预制时用，不进仓库）。
#
#   curl -LO https://raw.githubusercontent.com/hugomailhot/MorphoLex-en/master/MorphoLEX_en.xlsx
#   python3 -I scripts/paper-dictionary/word-breakdown/morpholex-tsv.py MorphoLEX_en.xlsx morpholex.tsv
#
# MorphoLex-en（Sánchez-Gutiérrez 等 2017，约 7 万词的人工前缀/词根/后缀拆分）仓库没写许可：只拿来核对，
# 输出文件不进 git，生成的拆词表里也不带它的拆分，只带我们自己的拆法。
import hashlib
import sys

import openpyxl

PINNED = '5bc425fbb710f3d63cab69e77ee731fa466653ed0ace94937cac6c1fd6de52c6'
src, out = sys.argv[1], sys.argv[2]
with open(src, 'rb') as handle:
    digest = hashlib.sha256(handle.read()).hexdigest()
if digest != PINNED:
    raise SystemExit(f'{src} is not the pinned MorphoLEX_en.xlsx (sha256 {PINNED})')
book = openpyxl.load_workbook(src, read_only=True)
rows = {}
for name in book.sheetnames:
    if not name[0].isdigit():
        continue
    header = None
    for row in book[name].iter_rows(values_only=True):
        if header is None:
            if 'Word' in row and 'MorphoLexSegm' in row:
                header = (row.index('Word'), row.index('MorphoLexSegm'))
            continue
        word, segm = row[header[0]], row[header[1]]
        if isinstance(word, str) and isinstance(segm, str):
            rows.setdefault(word.strip().lower(), segm.strip())
with open(out, 'w', encoding='utf-8') as handle:
    for word in sorted(rows):
        handle.write(f'{word}\t{rows[word]}\n')
print(f'{len(rows)} words → {out}')
