# Canonical Paper font assets

Owner decision: 2026-09-08. English uses **TeX Gyre Termes**; Chinese uses
**Source Han Serif CN / 思源宋体（大陆地区子集）**. Screen, Print HTML and
server PDF use these pinned fonts, not locally installed Times New Roman,
SimSun or Songti. Browser-only derivatives below preserve their glyphs and
metrics; Print HTML/PDF retain the original OTF bytes.

Apart from the EQB Termes SubSup faces below, these are unmodified upstream fonts. The adjacent upstream licenses and
copyright notices are the redistribution evidence, not a purchased commercial
authorization certificate. Retain them when distributing the fonts.

## TeX Gyre Termes 2.609

- Publisher: GUST e-foundry; authors B. Jackowski and J. M. Nowacki.
- Official page: https://www.gust.org.pl/projects/e-foundry/tex-gyre/termes
- Original OTF package, downloaded 2026-09-08:
  https://www.gust.org.pl/projects/e-foundry/tex-gyre/termes/tg_termes-otf-2_609-31_03_2026.zip
- Complete four-face OTF distribution: regular, bold, italic, bold italic.
- License: `termes/GUST-FONT-LICENSE.txt`, under LPPL 1.3c or later;
  the exact LPPL 1.3c text is retained as `termes/LPPL-1.3c.txt`.
- Original upstream `README-TeX-Gyre-Termes.txt` and
  `MANIFEST-TeX-Gyre-Termes.txt` are retained. That manifest describes the
  larger upstream TeX distribution; this directory contains its official
  standalone OTF distribution, not the Type1/TeX support files.
- License sources:
  https://www.gust.org.pl/fonts/licenses/GUST-FONT-LICENSE.txt
  https://www.latex-project.org/lppl/lppl-1-3c.txt
- README/manifest sources: files of the same names under the official
  Termes page URL above.

## EQB Termes SubSup (derived from TeX Gyre Termes, BUB-372, 2026-12-17)

- `termes-subsup/eqb-termes-subsup-{regular,bold,italic,bolditalic}.otf`:
  42 superscript/subscript glyphs (U+2070-2071, U+2074-208E, U+2090-209C)
  that neither Termes nor Source Han Serif has, e.g. the ₂ of CO₂.
- Built only from TeX Gyre Termes outlines by
  `scripts/generate-paper-subsup-font.py` (₁₂₃ are Termes' designed
  superiors moved down; the rest are bold Termes glyphs scaled to 0.6).
  Vertical metrics are copied from the matching Termes face.
- Modified work under the GUST Font License (`termes/GUST-FONT-LICENSE.txt`):
  renamed (family "EQB Termes SubSup", PostScript `EQBTermesSubSup-*`) and
  marked as derived in its name table.
- Declared as extra 'EQB Termes' faces limited by unicode-range, so they draw
  only those characters and no font stack changes.

## Source Han Serif CN 2.003

- Publisher: Adobe; SIL Open Font License 1.1, retained verbatim in
  `source-han-serif/LICENSE.txt` (including copyright and reserved names).
- Upstream: https://github.com/adobe-fonts/source-han-serif
- Pinned release-tree commit:
  https://github.com/adobe-fonts/source-han-serif/commit/7889f11bf31170b5d092a083b357c8c8130f89e0
- Files downloaded 2026-09-08 from that commit's `SubsetOTF/CN/` directory:
  `SourceHanSerifCN-Regular.otf`, `SourceHanSerifCN-Bold.otf`.
- License downloaded from that commit's `LICENSE.txt`.
- CN is the upstream mainland-China regional subset, not an EQB modification.
  The fonts retain the upstream family names. The CSS names prefixed `EQB`
  are browser aliases only; no font tables have been renamed or edited.
- Chinese has real regular/bold faces, not italic. Do not synthesize Chinese
  italics or pretend this bundle contains a Chinese sans-serif heading face.

- Reading card titles use a per-paper cut of the bold face, made on request by
  `server/reading-cards/titleFont.mjs`. It carries its own primary name
  (**EQBWeb Han Serif**); copyright and license records stay.

## Integrity and use

`SHA256SUMS` pins the fonts, original legal documents and CSS. Verify with
`sha256sum -c SHA256SUMS` from this directory. Any intentional asset update
needs new provenance, checksums and rendered verification.

`fonts.css` provides relative same-origin URLs without `local()` lookup.
The live renderer uses `shared/papersurface/paperFonts.mjs` (font policy v1):
Screen verifies the downloaded bytes before mounting paper content; standalone
Print HTML embeds the same checked bytes. The server's headless renderer loads
the faces by URL from a fixed render origin that it answers from the same
checked bytes, hands back the embedded form, and fails the render before
pagination or PDF if a paper face is undeclared or did not load.
Tests inspect actual glyph providers, not only CSS names.
The font-only style block bypasses Paged.js CSS transformation, not browser
font loading (the full bundle exceeds CSS-tree's 24-bit source-offset limit).

## Screen WOFF2 fonts

`/assets/paper-fonts/` contains content-addressed WOFF2 for the four Termes
faces and both Han weights. Han derivatives use the primary name
**EQB Web Han Serif** under the SIL OFL 1.1 in
`source-han-serif/LICENSE.txt`. The Screen CSS alias is `EQB Source Han Serif`.
Print and PDF read the original OTFs in this directory.

Reproduce from the repository root with Python `fonttools[woff]==4.59.2`,
`brotli==1.2.0`, and the committed weighted character census:

```sh
python3 scripts/generate-paper-web-fonts.py
node scripts/verify-paper-font-assets.mjs --actual-artifacts
```

The generator verifies the original Unicode and variation mappings, mapped
glyph outlines, and horizontal metrics against the compressed output. It
writes the Screen manifests with per-file SHA-256, byte lengths and coverage.
Han core shards cover fixed paper chrome. Weighted supplement shards derive
from `scripts/paper-font-corpus.json`, and the remaining characters stay in
on-demand shards. Update the census from the local benchmark's rendered
paper lanes before regenerating it.

The census has two parts. `400` and `700` come from the benchmark's rendered
paper lanes. `library` (BUB-577) counts, for each character, how many published
papers use it: regular characters used by at least 2 papers and every bold
character join the supplement, because the paper page waits for each fallback
file it needs (about 90 KB per file, often for one character). Papers added
later bring new characters. Take a new census after a large batch of imports,
or when `fallbackFilesPerPaper` p50 rises above 3:

```sh
node scripts/census-paper-font-corpus.mjs <paper-assets root> --manifest app/src/shared-ui/papersurface/paperWebFonts.json
```

It is read-only, prints characters and counts but no paper text, and runs on
the production host through stdin. Copy its `library` line into the corpus file,
keep `minPapers`, and regenerate.
The generated fallback partition pins source identities and binary shard hashes.
When a census character moves into the supplement, the fallback file keeps its
bytes and URL. Its effective Unicode range no longer advertises that character.

Screen selects fonts from projected paper text and waits for SHA-256
verification and FontFace registration before mounting the paper. Lecture
sidecars pass the same gate when opened. A failed font blocks the affected
content and reports a load error.

The browser canary tests delayed/new characters, cancellation, corrupted bytes,
cold transfer size, and pixel equality against original OTFs. Do not hand-edit
the generated manifest or binaries, or replace their integrity checks with
system-font fallback.

The original `/fonts/paper/web/` paths and checksums are retained for open
tabs running earlier builds. Regeneration also keeps older content-addressed
files that such tabs may request for the first time after a release.
