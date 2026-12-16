# Paper dictionary data

EQB ships no dictionary database in git. The lookup file is an offline
derivative of the pinned Open Dictionary v2.0 distribution
(`distribution_entry_v5` / `distribution_sqlite_v1`).

- Upstream code: MIT License.
- Upstream dictionary data, including the Chinese learner glosses: CC BY-SA 4.0.
  Those glosses are Wiktionary-derived and include model-generated explanations.
  They are not a commercially reviewed dictionary.
- Build with `node scripts/build-paper-dictionary.mjs` from the verified
  `distribution.sqlite` asset. Production reads that SQLite only.
- Pronunciation audio is a second offline step, `node scripts/build-paper-dictionary-audio.mjs`.
  It reads the Kaikki raw Wiktextract English extract and keeps only recordings whose
  Wikimedia Commons license can be read. UK and US recordings are not copied onto each other.
  An assumed uploader is not stored as the author. Each accepted recording is transcoded
  to a small mono mp3 and stored at `app/public/dictionary-audio/wikimedia-v1/`. Those
  files ship with the website. `upload.wikimedia.org` is usually unreachable in mainland
  China, so the browser plays only this same-origin copy and never the upstream URL.

## Off-syllabus entries and lemma map (ECDICT)

- `server/paper-dictionary/otter-data/extra-entries.json` (the `x:<lemma>` entries for words
  the curriculum entries and word formation do not cover) and
  `shared/paper-dictionary/data/ecdict-lemmas.json` (inflected form → lemma) are offline
  derivatives of ECDICT, https://github.com/skywind3000/ECDICT .
- Version used: the `master` files as downloaded on 2026-12-10, pinned by content hash
  (the build scripts refuse any other file):
  - `ecdict.csv` sha256 `d1ecbdf9ee2b920afb6f430ca6b6bb9f559588cf0dff86e04bd255f9390843cc`
  - `lemma.en.txt` sha256 `e255b097404e3e0052060e2ddf6e15a1414f577071d63d51d2ca0ce9dacee0fc`
- Rebuild with `scripts/paper-dictionary/extra-entries/` (see the header of each script). The
  output is byte-identical for the same inputs; `scripts/verify-stray-word.mjs` rejects hand edits.
- The curriculum word list (《普通高中英语课程标准（2017 年版 2025 年修订）》appendix 2) is not
  stored separately: it is the `3000`/`3100` list marks on the otter entries.

ECDICT license, reproduced in full:

```
MIT License

Copyright (c) 2025 Linwei

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Word breakdowns (`otter-data/word-breakdowns.json`)

- Glosses are copied from the Open Dictionary derivative above (`eqb-dictionary.sqlite`, core
  and common senses only); the same CC BY-SA 4.0 terms apply.
- ECDICT (MIT, above) supplies only the frequency filter (exam tag or BNC/COCA rank ≤ 20000).
- Segmentations are produced by our own spelling rules (`scripts/paper-dictionary/word-breakdown/`).
  They were cross-checked at build time against MorphoLex-en: Sánchez-Gutiérrez, C. H., Mailhot, H.,
  Deacon, S. H., & Wilson, M. A. (2018). MorphoLex: A derivational morphological database for 70,000
  English words. *Behavior Research Methods, 50*(4), 1568–1580. https://doi.org/10.3758/s13428-017-0981-8
  MorphoLex data is used only for that local check and is not stored in this repository.
- Whether a word's meaning can be read from its parts was judged once at build time
  (`judgments.tsv`); words judged opaque get glosses only.
