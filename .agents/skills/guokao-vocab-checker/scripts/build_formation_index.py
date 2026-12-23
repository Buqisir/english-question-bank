"""Build the compact word-formation evidence index used by check.py.

The index feeds the formation router (Owner policy, 2026-10-07): attested
prefix/suffix edges, real inflection lemmas, comparative pairs, WFF meaning
sections, and per-profile family tables. It is intentionally small — the raw
MorphyNet TSVs (~30MB) and the full WFF XML stay outside the skill; only the
rows the router consumes are materialized.

Usage:

    python3 scripts/build_formation_index.py --sources <dir>

``<dir>`` must contain the three source files below. Their SHA-256 digests
are verified against the hashes recorded when the router was validated, and
written into the index for provenance.

Sources:
- MorphyNet ``eng.derivational.v1.tsv`` / ``eng.inflectional.v1.tsv``
  (CC BY-SA 3.0, https://github.com/kbatsuren/MorphyNet).
- British Council Word Family Framework ``wff-words.xml``
  (https://www.teachingenglish.org.uk/.../word-family-framework);
  licence terms were not resolvable from the file or the owner-supplied
  copy — flagged to the owner 2026-10-07; treat as curated evidence only.
- ``data/word_families*.json``, ``data/country_table_*.json`` and
  ``data/printed_variants_*.json`` in this repository.

Output: ``data/formation_index.json`` (checked in).
"""

from __future__ import annotations

import argparse
import collections
import hashlib
import html
import json
import re
import sys
import unicodedata
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(Path(__file__).resolve().parent))
import check  # noqa: E402

OUTPUT = ROOT / "data" / "formation_index.json"

EXPECTED_SHA256 = {
    "eng.derivational.v1.tsv": "5920edacc1888b14464fc5cd96beea0a721221d56d1dc0e49de22f4c7c537c50",
    "eng.inflectional.v1.tsv": "6295cd9a0e72e260298d8d80dc1e512e5d37ea44617dd2df6fbeef02f50bcc3f",
    "wff-words.xml": "4c0744e41c7ceca198a4cfa043b7d2657bae2cee243159f053a9156ac8bffba7",
}

PROFILES = ("3000", "3100")


def word_key(value: str) -> str:
    value = unicodedata.normalize("NFKC", value).replace("’", "'").replace("‘", "'")
    return re.sub(r"\s+", " ", value.strip()).casefold()


def country_tokens(profile: str) -> set[str]:
    """Every token of the profile's official country table."""
    rows = json.loads(
        (ROOT / "data" / f"country_table_{profile}.json").read_text()
    )["rows"]
    tokens = set()
    for row in rows:
        fields = row["names"] + row["persons"] + row["adjectives"] + row["members"]
        for value in fields:
            for token in re.findall(r"[A-Za-z][A-Za-z'-]*", value):
                tokens.add(token.lower())
    return tokens


def family_tables(profile: str) -> dict:
    """Family co-membership as the router's attestation index.

    Built from ``check.load_library`` so family_link_corrections are applied
    exactly as in screening: a corrected member lands in its replacement
    family (verified-correction edges are curated attestation, like the
    family_head they point at). Each family records its members plus the
    catvar-sourced subset: the router calls a shared pair 'catvar' when
    either endpoint is catvar-sourced, 'family' otherwise.
    """
    library = check.load_library(profile)
    families: dict[str, dict] = {}
    for word, info in library["explicit_family"].items():
        family = families.setdefault(
            info["family_id"], {"id": info["family_id"], "members": set(),
                                "heads": set(), "catvar": set()},
        )
        family["members"].add(word)
        if info.get("family_head"):
            family["heads"].add(info["family_head"])
        if info.get("source") == "catvar":
            family["catvar"].add(word)
    out = []
    for family in families.values():
        members = family["members"] | family["heads"]
        if len(members) < 2:
            continue
        out.append({
            "id": family["id"],
            "members": sorted(members),
            "catvar": sorted(family["catvar"]),
        })
    return out


def build(sources: Path) -> dict:
    hashes = {}
    for name in EXPECTED_SHA256:
        digest = hashlib.sha256((sources / name).read_bytes()).hexdigest()
        hashes[name] = digest
        if digest != EXPECTED_SHA256[name]:
            raise ValueError(
                f"{name} sha256 {digest} != recorded {EXPECTED_SHA256[name]}"
            )

    # ---- MorphyNet derivational prefix/suffix neighbour map (untrusted)
    derivational: dict[str, set[str]] = collections.defaultdict(set)
    with (sources / "eng.derivational.v1.tsv").open(encoding="utf-8") as handle:
        for line in handle:
            parts = line.rstrip("\n").split("\t")
            if len(parts) < 6 or parts[5] not in {"prefix", "suffix"}:
                continue
            a, b = parts[0].lower(), parts[1].lower()
            if a != b:
                derivational[a].add(b)
                derivational[b].add(a)

    # ---- MorphyNet inflectional rows
    lemmas: dict[str, set[str]] = collections.defaultdict(set)
    self_lemmas: set[str] = set()
    lemma_pos: dict[str, set[str]] = collections.defaultdict(set)
    inflection_rows: dict[str, set[tuple[str, str]]] = collections.defaultdict(set)
    comparisons = set()
    with (sources / "eng.inflectional.v1.tsv").open(encoding="utf-8") as handle:
        for line in handle:
            parts = line.rstrip("\n").split("\t")
            if len(parts) < 3:
                continue
            if parts[0] == parts[1]:
                # 'word word TAG -' rows mark words that are their own
                # dictionary lemma; the TAG records the POS MorphyNet
                # assigns the lemma itself (paradigm cells are generated
                # for every listed POS, so ghosts like hen-as-verb carry
                # a V self-row — WFF types override when WFF lists it).
                self_lemmas.add(parts[0].lower())
                head = re.split(r"[;|]", parts[2])[0]
                for category, marker in (
                    ("n", "N"), ("v", "V"), ("adj", "ADJ"), ("adv", "ADV"),
                ):
                    if head == marker:
                        lemma_pos[parts[0].lower()].add(category)
                continue
            tag = parts[2]
            form, base = parts[1].lower(), parts[0].lower()
            if "CMPR" in tag or "SPRL" in tag:
                comparisons.add(frozenset((form, base)))
            elif tag == "ADJ":
                # Non-self ADJ lemmas are derivational back-edges and feed
                # the neighbour map, not the inflection map.
                derivational[form].add(base)
                derivational[base].add(form)
            else:
                lemmas[form].add(base)
                category = (
                    "v_ing" if "V.PTCP;PRS" in tag
                    else "v_ed" if "PST" in tag
                    else "v_s" if "PRS;3;SG" in tag
                    else "n_pl" if "PL" in tag
                    else "v_other" if tag.startswith("V")
                    else "n_other" if tag.startswith("N")
                    else "other"
                )
                inflection_rows[form].add((base, category))
            if "ADJ" in tag:
                lemma_pos[base].add("adj")

    # ---- British Council Word Family Framework sections (meaning-grouped)
    text = (sources / "wff-words.xml").read_text(encoding="utf-8")
    wff_sections: dict[str, set[int]] = collections.defaultdict(set)
    wff_compounds: dict[str, set[tuple[str, ...]]] = collections.defaultdict(set)
    for index, block in enumerate(re.findall(r"<section>(.*?)</section>", text, re.S)):
        for raw in re.findall(r"<name>(.*?)</name>", block, re.S):
            name = html.unescape(re.sub(r"<[^>]+>", "", raw)).strip().lower()
            if not name:
                continue
            parts = re.split(r"\s*/\s*", name)
            for part in parts:
                part = part.strip()
                if re.fullmatch(r"[a-z]+(?:-[a-z]+)+", part):
                    bits = part.split("-")
                    if all(len(bit) >= 2 for bit in bits):
                        wff_compounds[part.replace("-", "")].add(tuple(bits))
                        wff_compounds[part].add(tuple(bits))
            if all(re.fullmatch(r"[a-z][a-z'-]*", part) for part in parts):
                for part in parts:
                    wff_sections[part].add(index)
            else:
                # Alternation fragments like 'pop by / in' only count when
                # they form a real token (>=3 chars); multi-word fragments
                # contribute nothing.
                for part in parts:
                    if re.fullmatch(r"[a-z][a-z'-]+", part) and len(part) >= 3:
                        wff_sections[part].add(index)
    wff_words = sorted(wff_sections)
    wff_index = {word: position for position, word in enumerate(wff_words)}

    # WFF <type> strings normalized to coarse POS categories; when WFF
    # lists a word its types are authoritative POS evidence (hen is nC
    # only, so 'henning' cannot take hen's extrapolated verb paradigm).
    wff_types: dict[str, set[str]] = collections.defaultdict(set)
    for block in re.findall(r"<word>(.*?)</word>", text, re.S):
        name_m = re.search(r"<name>(.*?)</name>", block, re.S)
        type_m = re.search(r"<type>(.*?)</type>", block, re.S)
        if not name_m or not type_m:
            continue
        name = html.unescape(re.sub(r"<[^>]+>", "", name_m.group(1))).strip().lower()
        raw_type = html.unescape(type_m.group(1)).strip().lower()
        categories = set()
        for token in re.split(r"[/,&;()\s]+", raw_type):
            token = token.strip(". ")
            if not token:
                continue
            if token.startswith("n") and token not in {"nor"}:
                categories.add("n")
            elif token.startswith("v"):
                categories.add("v")
            elif token.startswith("adj"):
                categories.add("adj")
            elif token.startswith("adv"):
                categories.add("adv")
        if categories and re.fullmatch(r"[a-z][a-z'-]*", name):
            wff_types[name] |= categories

    profiles = {}
    for profile in PROFILES:
        profiles[profile] = {
            "country_tokens": sorted(country_tokens(profile)),
            "families": family_tables(profile),
        }

    return {
        "meta": {
            "built_by": "scripts/build_formation_index.py",
            "policy": "strict word-formation router, owner 2026-10-07",
            "sources": {
                "morphynet": {
                    "files": {
                        name: {"sha256": hashes[name]}
                        for name in ("eng.derivational.v1.tsv", "eng.inflectional.v1.tsv")
                    },
                    "version": "v1",
                    "licence": "CC BY-SA 3.0 (https://github.com/kbatsuren/MorphyNet)",
                    "trust": "auto-extracted from Wiktionary; discovery only, never an auto edge",
                },
                "wff": {
                    "file": "wff-words.xml",
                    "sha256": hashes["wff-words.xml"],
                    "origin": "British Council Word Family Framework (teachingenglish.org.uk)",
                    "source_url": (
                        "https://494f9c0dda672f79b2ee-6b9e395a7343d6a0b8b7ac609388ce35"
                        ".ssl.cf1.rackcdn.com/wff/xml/words.xml"
                    ),
                    "attribution": "The WFF was developed for the British Council by Richard West",
                    "licence": "no explicit licence stated on the site; local use only",
                    "trust": "meaning-grouped sections; auto-tier attestation; word types authoritative for inflection POS",
                },
            },
        },
        "derivational": {word: sorted(hits) for word, hits in derivational.items()},
        "lemmas": {word: sorted(base) for word, base in lemmas.items()},
        "lemma_pos": {word: sorted(pos) for word, pos in lemma_pos.items()},
        "inflection_rows": {
            word: [list(pair) for pair in sorted(rows)]
            for word, rows in inflection_rows.items()
        },
        # self_lemmas stays explicit: 'word word TAG -' rows with tags
        # like 'comparable' carry no POS and would otherwise drop out of
        # the comparative homograph guard.
        "self_lemmas": sorted(self_lemmas),
        "comparisons": sorted(
            sorted(pair) for pair in comparisons
        ),
        "wff_words": wff_words,
        "wff_sections": [sorted(wff_sections[word]) for word in wff_words],
        "wff_types": {word: sorted(types) for word, types in wff_types.items()},
        "wff_compounds": {
            word: sorted(list(splits) for splits in wff_compounds[word])
            for word in wff_compounds
        },
        "profiles": profiles,
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--sources", type=Path, required=True,
                        help="Directory containing the three source files")
    args = parser.parse_args(argv)
    index = build(args.sources)
    payload = json.dumps(index, ensure_ascii=False, separators=(",", ":")) + "\n"
    OUTPUT.write_text(payload, encoding="utf-8")
    print(f"wrote {OUTPUT} ({len(payload) / 1e6:.1f} MB)")
    print(json.dumps(index["meta"], ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
