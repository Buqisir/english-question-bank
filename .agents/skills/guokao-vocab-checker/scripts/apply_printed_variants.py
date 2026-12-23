"""Apply printed parenthetical variants to a profile word-family library.

The official vocabulary appendix prints short forms and abbreviations with
their full forms in parentheses, e.g. ``ad (=advertisement)``,
``mother (mum, mom)`` and ``Mr (Mr.)``. The 3100 seed library keeps the
printed headword but drops the parenthesised variant, so words the curriculum
prints fall back to ``explicit_family`` or are missing entirely. This script
rebuilds a ``printed_variant`` supplement block from the checked-in extracted
table (``data/printed_variants_<profile>.json``) so every printed variant is
an official library word, the same way the 3000 profile already stores its
``advertisement (ad)`` / ``mother (mum)`` / ``television (TV)`` variants.

For each printed entry every variant word is appended as a curriculum member
of the printed headword's family (creating the family when the headword is
itself missing). Words already present elsewhere in the library are not
duplicated; a variant that exists only as an ``explicit_family`` member is
moved to the printed headword's family so it becomes curriculum, matching the
3000 shape where the printed pair shares one curriculum family.
"""

from __future__ import annotations

import argparse
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PROFILE_LIBRARIES = {
    "3000": ROOT / "data" / "word_families_3000.json",
    "3100": ROOT / "data" / "word_families.json",
}
CATEGORY = "printed_variant"


def normalize_key(value: str) -> str:
    return re.sub(r"\s+", " ", value.strip()).casefold()


def family_id(headword: str) -> str:
    return "sup_variant_" + re.sub(r"[^a-z0-9]", "_", normalize_key(headword))


def _word_keys(data: dict) -> dict[str, str]:
    return {normalize_key(word): word for word in data["index"]}


def _add_member(family: dict, word: str, *, in_curriculum: bool, src: str | None,
                derived_from: str | None = None) -> dict:
    member = {"word": word, "pos": None, "freq": None, "in_curriculum": in_curriculum}
    if src:
        member["src"] = src
    if derived_from:
        member["derived_from"] = derived_from
    member["category"] = CATEGORY
    family["members"].append(member)
    return member


def apply_variants(data: dict, table: dict) -> dict:
    families = [f for f in data["families"]]
    by_id = {f["id"]: f for f in families}
    index = data["index"]
    keys = _word_keys(data)
    used_ids = set(by_id)

    stats = {"curriculum_added": 0, "explicit_promoted": 0, "skipped_present": 0}

    for row in table["entries"]:
        head = row["headword"]
        head_key = normalize_key(head)
        if head_key in keys:
            family = by_id[index[keys[head_key]]]
            family.setdefault("printed_variant_forms", []).append(row["line"])
            # The printed headword may also sit as a derived member of a
            # spelling-overlap family (e.g. ``ad`` inside ``advertise``).
            # Whichever family ``index`` names wins word_info; remove the
            # shadowing member so the printed headword's own family governs.
            for other in families:
                if other["id"] == family["id"]:
                    continue
                shadow = next(
                    (m for m in other["members"]
                     if normalize_key(m["word"]) == head_key),
                    None,
                )
                if shadow is not None:
                    other["members"].remove(shadow)
                    stats["shadow_removed"] = stats.get("shadow_removed", 0) + 1
        else:
            fid = family_id(head)
            while fid in used_ids:
                fid += "_x"
            used_ids.add(fid)
            family = {
                "id": fid,
                "headword": head,
                "status": "abbr" if head.isupper() else "ok",
                "category": CATEGORY,
                "members": [],
                "source_words": [head],
            }
            families.append(family)
            by_id[fid] = family
            _add_member(family, head, in_curriculum=True, src=None)
            index[head] = fid
            keys[head_key] = head
            stats["curriculum_added"] += 1

        for variant in row["variants"]:
            vkey = normalize_key(variant)
            existing = keys.get(vkey)
            if existing is not None:
                other = by_id[index[existing]]
                other_member = next(
                    m for m in other["members"] if normalize_key(m["word"]) == vkey
                )
                if other_member.get("in_curriculum"):
                    stats["skipped_present"] += 1
                    continue
                # A printed variant that the seed pipeline parked in another
                # family as derived-only is still a printed curriculum form.
                # Move it to the printed headword's family so it counts as
                # curriculum instead of guessing-family residue.
                other_member.setdefault(
                    "moved_from_family", other["id"]
                )
                other["members"].remove(other_member)
                other_member.pop("derived_from", None)
                other_member["in_curriculum"] = True
                other_member["category"] = CATEGORY
                other_member.pop("src", None)
                family["members"].append(other_member)
                index[existing] = family["id"]
                keys[vkey] = existing
                stats["explicit_promoted"] += 1
                continue
            _add_member(family, variant, in_curriculum=True, src=None)
            index[variant] = family["id"]
            keys[vkey] = variant
            stats["curriculum_added"] += 1

    data["families"] = families
    data["meta"]["total_families"] = len(families)
    data["meta"]["total_members_with_dup"] = sum(len(f["members"]) for f in families)
    data["meta"]["total_unique_words"] = len(index)
    if "supplement_added" in data["meta"]:
        data["meta"]["supplement_added"] = sum(
            len(f["members"]) for f in families if f["status"] == "supplement"
        )
    by_status = data["meta"].get("by_status")
    if isinstance(by_status, dict):
        for status in by_status:
            by_status[status] = sum(1 for f in families if f["status"] == status)
    data["meta"]["printed_variants_applied"] = {
        "entries": len(table["entries"]),
        **stats,
        "source_pdf_sha256": table["meta"]["source_pdf_sha256"],
    }
    return stats


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--profile", choices=sorted(PROFILE_LIBRARIES), required=True)
    parser.add_argument("--library", type=Path)
    parser.add_argument("--table", type=Path)
    args = parser.parse_args()

    library = args.library or PROFILE_LIBRARIES[args.profile]
    table_path = args.table or ROOT / "data" / f"printed_variants_{args.profile}.json"
    data = json.loads(library.read_text(encoding="utf-8"))
    table = json.loads(table_path.read_text(encoding="utf-8"))
    stats = apply_variants(data, table)
    library.write_text(
        json.dumps(data, ensure_ascii=False, indent=1) + "\n", encoding="utf-8"
    )
    print(f"{args.profile}: {len(table['entries'])} printed entries, {stats}")


if __name__ == "__main__":
    main()
