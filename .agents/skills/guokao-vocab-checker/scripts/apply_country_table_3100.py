"""Apply the extracted 3100 country table to ``data/word_families.json``.

The 3100 seed library is produced by the upstream ``课标3100词族库`` pipeline
and copied here; this script replaces only the hand-written ``country``
supplement block with rows from ``data/country_table_3100.json`` (generated
by ``extract_country_tables.py``), leaving numbers, months, weekdays and
every non-supplement family untouched. Abbreviations printed in the COUNTRY
column (``UK``, ``USA``, ``DPRK``, ``ROK``) are included as members so the
printed forms count as known words.
"""

from __future__ import annotations

import argparse
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DEFAULT_LIBRARY = ROOT / "data" / "word_families.json"
COUNTRY_TABLE = ROOT / "data" / "country_table_3100.json"


def normalize_key(value: str) -> str:
    return re.sub(r"\s+", " ", value.strip()).casefold()


def family_id(headword: str) -> str:
    return "sup_country_" + re.sub(r"[^a-z0-9]", "_", normalize_key(headword))


# Countries and nationalities the earlier hand-written supplement had already
# taught the screener but that the 2025 table does not print. See
# ``build_3000_profile.py`` for the same compat layer; the owner ruling
# covers printed table words, it does not rescind these.
COUNTRY_EXTRA = [
    ("Britain", ["British", "Briton"]),
    ("England", ["Englishman", "Englishwoman"]),
    ("Scotland", ["Scottish", "Scot"]),
    ("Wales", ["Welsh"]),
    ("Holland", ["Dutch"]),
    ("Chile", ["Chilean"]),
    ("Peru", ["Peruvian"]),
    ("Nigeria", ["Nigerian"]),
    ("Iceland", ["Icelandic", "Icelander"]),
    ("Ukraine", ["Ukrainian"]),
    ("Kiwi", []),
    ("Swede", []),
    ("Irishman", []),
    ("Germans", []),
    ("Argentine", []),
    ("Arab", ["Arabic"]),
    ("Asia", ["Asian"]),
    ("Europe", ["European"]),
]


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--library", type=Path, default=DEFAULT_LIBRARY)
    parser.add_argument("--table", type=Path, default=COUNTRY_TABLE)
    args = parser.parse_args()

    data = json.loads(args.library.read_text(encoding="utf-8"))
    table = json.loads(args.table.read_text(encoding="utf-8"))

    families = [f for f in data["families"] if f.get("category") != "country"]
    index = {
        word: fid
        for word, fid in data["index"].items()
        if not fid.startswith("sup_country_")
    }
    present = {normalize_key(word) for word in index}
    used_ids = {f["id"] for f in families}

    added = 0
    queue = [
        (
            row["names"][0] if row["names"] else row["name_zh"],
            [*row["members"], *row["abbreviations"]],
        )
        for row in table["rows"]
    ]
    queue.extend(COUNTRY_EXTRA)
    for headword, words in queue:
        fid = family_id(headword)
        if fid in used_ids:
            continue
        members = []
        for member in [headword, *words]:
            key = normalize_key(member)
            if key in present:
                continue
            members.append({
                "word": member,
                "pos": None,
                "freq": None,
                "in_curriculum": False,
                "src": "supplement",
                "category": "country",
            })
            index[member] = fid
            present.add(key)
            added += 1
        if members:
            used_ids.add(fid)
            families.append({
                "id": fid,
                "headword": headword,
                "status": "supplement",
                "category": "country",
                "members": members,
                "source_words": [],
            })

    data["families"] = families
    data["index"] = index
    data["meta"]["total_families"] = len(families)
    data["meta"]["total_members_with_dup"] = sum(len(f["members"]) for f in families)
    data["meta"]["total_unique_words"] = len(index)
    data["meta"]["supplement_added"] = sum(
        len(f["members"]) for f in families if f["status"] == "supplement"
    )
    data["meta"]["by_status"]["supplement"] = sum(
        1 for f in families if f["status"] == "supplement"
    )
    args.library.write_text(
        json.dumps(data, ensure_ascii=False, indent=1) + "\n", encoding="utf-8"
    )
    print(f"3100: {len(table['rows'])} country rows, {added} member words added")


if __name__ == "__main__":
    main()
