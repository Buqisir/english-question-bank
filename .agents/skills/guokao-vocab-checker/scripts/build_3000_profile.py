"""Build the immutable 3000-word profile from the 2020 curriculum PDF.

The source PDF declares 3000 words. Its text layer contains one known wrapped
entry (``kilo (kilogramme, kilogram)``); the build records both the raw cell
count and the normalized lexical forms so layout artifacts cannot masquerade
as vocabulary entries.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import tempfile
import unicodedata
from collections import Counter
from datetime import date
from pathlib import Path

import pdfplumber


ROOT = Path(__file__).resolve().parent.parent
DEFAULT_PDF = Path(
    "resources/"
    "4.普通高中英语课程标准（2017年版2020年修订）词汇.pdf"
)
DEFAULT_RESOURCES = Path("resources")
DEFAULT_REVIEWED = ROOT / "data" / "derivation_additions_v1_reviewed.json"

SECTION_HEADER = re.compile(r"^[A-Z]$")
PAGE_NUM = re.compile(r"^\d{1,3}$")
WORD_TAIL_STARS = re.compile(r"^(.+?)(\*{0,2})$")
WORD_TOKEN = re.compile(r"[^\W\d_]+(?:['’-][^\W\d_]+)*", re.UNICODE)


MONTHS = [
    "January", "February", "March", "April", "May", "June", "July",
    "August", "September", "October", "November", "December",
]
WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]
NUMBERS = (
    "one two three four five six seven eight nine ten eleven twelve thirteen "
    "fourteen fifteen sixteen seventeen eighteen nineteen twenty thirty forty "
    "fifty sixty seventy eighty ninety hundred thousand million billion trillion "
    "first second third fourth fifth sixth seventh eighth ninth tenth eleventh "
    "twelfth thirteenth fourteenth fifteenth sixteenth seventeenth eighteenth "
    "nineteenth twentieth thirtieth fortieth fiftieth sixtieth seventieth "
    "eightieth ninetieth hundredth thousandth millionth"
).split()
# Countries come from the extracted official table
# (``主要国家名称及相关信息（供教学参考）``); see ``extract_country_tables.py``.
# The owner rules every printed cell — country names, person nouns, related
# adjectives and the individual tokens of multiword names — a known
# curriculum word, so the snapshot is consumed verbatim.
COUNTRY_TABLE_3000 = ROOT / "data" / "country_table_3000.json"


def load_country_table(path: Path) -> list[tuple[str, list[str]]]:
    payload = json.loads(path.read_text(encoding="utf-8"))
    rows = []
    for row in payload["rows"]:
        members = row["members"] + row["abbreviations"]
        headword = row["names"][0] if row["names"] else row["name_zh"]
        rows.append((headword, members))
    return rows


# The official table is complete for its own purpose, but the earlier
# hand-written supplement had already taught the screener a handful of
# countries and nationalities the table does not print (Scotland, Wales,
# Holland, Chile, Peru, Nigeria, Iceland, Ukraine, Kiwi, Swede, Scot,
# Englishman/Englishwoman, Irishman, Icelander, Germans, Argentine, Arab,
# Arabic). The 2026-10-07 owner ruling covers table words; it does not
# rescind these previously approved extras, so they stay as a compat layer.
COUNTRY_EXTRA = [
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
    ("Englishman", ["Englishwoman"]),
    ("Irishman", []),
    ("Germans", []),
    ("Argentine", []),
    ("Arab", ["Arabic"]),
    ("Arabia", ["Arabian"]),
    ("Vietnam", []),
    ("Asia", ["Asian"]),
    ("Africa", ["African"]),
    ("Europe", ["European"]),
]


def normalize_key(value: str) -> str:
    value = unicodedata.normalize("NFKC", value)
    value = value.replace("’", "'").replace("‘", "'")
    return re.sub(r"\s+", " ", value.strip()).casefold()


def classify_level(stars: int) -> str:
    return {0: "义务", 1: "必修", 2: "选修"}[stars]


def page_to_cells(page) -> list[str]:
    words = page.extract_words(x_tolerance=2, y_tolerance=3)
    rows: dict[int, list[dict]] = {}
    for word in words:
        key = round(word["top"])
        match = next((existing for existing in rows if abs(existing - key) <= 3), None)
        rows.setdefault(match if match is not None else key, []).append(word)

    cells = []
    for top in sorted(rows):
        line = sorted(rows[top], key=lambda word: word["x0"])
        if not line:
            continue
        groups = [[line[0]]]
        for word in line[1:]:
            if word["x0"] - groups[-1][-1]["x1"] > 30:
                groups.append([word])
            else:
                groups[-1].append(word)
        cells.extend(" ".join(word["text"] for word in group) for group in groups)
    return cells


def split_merged_cell(cell: str) -> list[str]:
    for pattern in (r"(?<=\*\*) +(?=[A-Za-z])", r"(?<=\*) +(?=[A-Za-z])(?!\*)"):
        parts = re.split(pattern, cell)
        if len(parts) > 1:
            return [part.strip() for part in parts]
    return [cell.strip()]


def parse_cell(cell: str) -> tuple[str, int] | None:
    cell = cell.strip()
    if not cell or SECTION_HEADER.fullmatch(cell) or PAGE_NUM.fullmatch(cell):
        return None
    if not re.search(r"[A-Za-z]", cell):
        return None
    match = WORD_TAIL_STARS.fullmatch(cell)
    if not match or "*" in match.group(1):
        return None
    return match.group(1).strip(), len(match.group(2))


def extract_source_entries(pdf_path: Path) -> tuple[list[dict], dict]:
    parsed = []
    raw_cell_count = 0
    boundary_page = None
    with pdfplumber.open(pdf_path) as pdf:
        stop = False
        for page_no, page in enumerate(pdf.pages, 1):
            for cell in page_to_cells(page):
                if cell.strip().startswith("主要国家名称"):
                    boundary_page = page_no
                    stop = True
                    break
                for part in split_merged_cell(cell):
                    value = parse_cell(part)
                    if value:
                        base, stars = value
                        parsed.append({"raw": base, "stars": stars, "page": page_no})
                        raw_cell_count += 1
            if stop:
                break

    if raw_cell_count != 3000:
        raise ValueError(f"Expected 3000 vocabulary cells before the country table, found {raw_cell_count}")
    if boundary_page != 56:
        raise ValueError(f"Unexpected country-table boundary page: {boundary_page}")

    # The page is read row-first across two columns, so the continuation is not
    # adjacent in extraction order. Join the audited pair without disturbing the
    # intervening left-column entries.
    joined = list(parsed)
    kilo_index = next(
        (index for index, entry in enumerate(joined) if entry["raw"] == "kilo (kilogramme,"),
        None,
    )
    kilogram_index = next(
        (index for index, entry in enumerate(joined) if entry["raw"] == "kilogram)"),
        None,
    )
    if kilo_index is None or kilogram_index is None or joined[kilo_index]["page"] != joined[kilogram_index]["page"]:
        raise ValueError("Expected wrapped kilo/kilogram entry was not found")
    joined[kilo_index] = {
        **joined[kilo_index],
        "raw": "kilo (kilogramme, kilogram)",
        "layout_cells": 2,
    }
    joined.pop(kilogram_index)

    audit = {
        "declared_word_count": 3000,
        "source_cells_before_layout_join": raw_cell_count,
        "source_entries_after_layout_join": len(joined),
        "known_layout_joins": 1,
        "country_table_boundary_page": boundary_page,
    }
    return joined, audit


def lexical_forms(raw: str) -> list[str]:
    raw = unicodedata.normalize("NFKC", raw).replace("’", "'").replace("‘", "'")
    if raw == "toward(s)":
        return ["toward", "towards"]

    main = raw
    inner = None
    match = re.fullmatch(r"(.+?)\s*\(([^()]*)\)", raw)
    if match:
        main, inner = match.group(1).strip(), match.group(2).strip()

    def split_main(value: str) -> list[str]:
        if re.fullmatch(r"(?:[A-Za-z]\.){2,}", value):
            return [value]
        value = re.sub(r"\s*/\s*", " / ", value)
        chunks = []
        for part in value.split("/"):
            chunks.extend(WORD_TOKEN.findall(part))
        return chunks

    forms = split_main(main)
    if inner:
        lowered = inner.casefold()
        if lowered.startswith("pl."):
            forms.extend(WORD_TOKEN.findall(inner[3:]))
        elif main.isupper():
            # Parentheses expand an abbreviation (PE), not an alternative spelling.
            pass
        else:
            forms.extend(WORD_TOKEN.findall(inner))

    seen = set()
    result = []
    for form in forms:
        key = normalize_key(form)
        if key and key not in seen:
            seen.add(key)
            result.append(form)
    return result


def form_type(form: str) -> str:
    if "." in form:
        return "abbr"
    plain = form.replace(".", "")
    if plain.isupper() and len(plain) >= 2:
        return "abbr"
    if form[:1].isupper():
        return "proper_noun"
    return "word"


def normalize_entries(source_entries: list[dict]) -> list[dict]:
    entries = []
    seen = set()
    for source in source_entries:
        for form in lexical_forms(source["raw"]):
            key = (normalize_key(form), source["raw"].casefold())
            if key in seen:
                continue
            seen.add(key)
            entries.append({
                "word": form,
                "raw": source["raw"],
                "level": classify_level(source["stars"]),
                "type": form_type(form),
                "page": source["page"],
            })
    return entries


def parse_bnc(resources: Path):
    families = {}
    word_to_head = {}
    bnc_dir = resources / "bnc_coca"
    for number in range(1, 26):
        current = None
        for line in (bnc_dir / f"basewrd{number}.txt").open(encoding="utf-8", errors="ignore"):
            if not line.strip():
                continue
            indented = line[0] in (" ", "\t")
            parts = line.strip().rsplit(" ", 1)
            word = normalize_key(parts[0])
            frequency = int(parts[1]) if len(parts) == 2 and parts[1].isdigit() else 0
            if not indented:
                current = word
                families[current] = [(word, frequency)]
                word_to_head[word] = current
            elif current:
                families[current].append((word, frequency))
                word_to_head.setdefault(word, current)
    return families, word_to_head


def parse_bnc_all(resources: Path) -> set[str]:
    vocab = set()
    bnc_dir = resources / "bnc_coca"
    for number in range(1, 36):
        path = bnc_dir / f"basewrd{number}.txt"
        if not path.exists():
            continue
        for line in path.open(encoding="utf-8", errors="ignore"):
            if line.strip():
                vocab.add(normalize_key(line.strip().rsplit(" ", 1)[0]))
    return vocab


def parse_catvar(resources: Path):
    lines = [
        line.strip() for line in (resources / "catvar21.signed").open(encoding="utf-8", errors="ignore")
        if line.strip()
    ]
    word_to_lines = {}
    for index, line in enumerate(lines):
        for token in line.split("#"):
            match = re.match(r"([a-zA-Z][a-zA-Z\-]*)_", token)
            if match:
                word_to_lines.setdefault(normalize_key(match.group(1)), set()).add(index)
    return lines, word_to_lines


def family_id(headword: str) -> str:
    return "fam_" + re.sub(r"[^a-z0-9]", "_", normalize_key(headword))


def build_library(entries: list[dict], resources: Path, reviewed_path: Path, source_meta: dict) -> dict:
    curriculum = {}
    for entry in entries:
        curriculum.setdefault(normalize_key(entry["word"]), entry)

    bnc_families, word_to_head = parse_bnc(resources)
    families_by_id = {}
    for entry in entries:
        word = entry["word"]
        key = normalize_key(word)
        kind = entry["type"]
        head = word_to_head.get(key) if kind == "word" else None
        if head:
            fid = family_id(head)
            family = families_by_id.setdefault(fid, {
                "id": fid,
                "headword": head,
                "status": "ok",
                "members": [
                    {"word": member, "pos": None, "freq": frequency}
                    for member, frequency in bnc_families[head]
                ],
                "source_words": [],
            })
        else:
            fid = family_id(word)
            family = families_by_id.setdefault(fid, {
                "id": fid,
                "headword": word,
                "status": kind if kind != "word" else "not_in_bnc",
                "members": [{"word": word, "pos": None, "freq": None}],
                "source_words": [],
            })
        if word not in family["source_words"]:
            family["source_words"].append(word)

    families = list(families_by_id.values())
    bnc_all = parse_bnc_all(resources)
    catvar_lines, catvar_lookup = parse_catvar(resources)
    present = {normalize_key(member["word"]) for family in families for member in family["members"]}
    catvar_added = 0
    for family in families:
        if family["status"] != "ok":
            continue
        candidates = set()
        for source_word in family["source_words"]:
            for line_index in catvar_lookup.get(normalize_key(source_word), set()):
                for token in catvar_lines[line_index].split("#"):
                    match = re.match(r"([a-zA-Z][a-zA-Z\-]*)_", token)
                    if match:
                        candidates.add(normalize_key(match.group(1)))
        for candidate in sorted(candidates):
            if candidate in present or candidate not in bnc_all:
                continue
            family["members"].append({"word": candidate, "pos": None, "freq": None, "src": "catvar"})
            present.add(candidate)
            catvar_added += 1

    for family in families:
        for member in family["members"]:
            entry = curriculum.get(normalize_key(member["word"]))
            if entry:
                member["in_curriculum"] = True
                member["level"] = entry["level"]
            else:
                member["in_curriculum"] = False
                member["derived_from"] = family["headword"]

    index = {member["word"]: family["id"] for family in families for member in family["members"]}
    family_by_curriculum_member = {}
    for family in families:
        for member in family["members"]:
            if member.get("in_curriculum"):
                family_by_curriculum_member[normalize_key(member["word"])] = family

    reviewed = json.loads(reviewed_path.read_text(encoding="utf-8"))
    reviewed_added = 0
    reviewed_skipped = []
    for word, root in sorted(reviewed.items()):
        word_key = normalize_key(word)
        root_key = normalize_key(root)
        if word_key in {normalize_key(value) for value in index}:
            continue
        family = family_by_curriculum_member.get(root_key)
        if root_key not in curriculum or family is None:
            reviewed_skipped.append({"word": word, "root": root})
            continue
        family["members"].append({
            "word": word_key,
            "pos": None,
            "freq": None,
            "in_curriculum": False,
            "derived_from": root_key,
            "source": "deriv-expansion-v1",
        })
        index[word_key] = family["id"]
        reviewed_added += 1

    used_ids = {family["id"] for family in families}
    present_keys = {normalize_key(word) for word in index}
    supplement_added = 0

    def add_supplement(headword: str, members: list[str], category: str):
        nonlocal supplement_added
        fid = "sup_" + category + "_" + re.sub(r"[^a-z0-9]", "_", normalize_key(headword))
        if fid in used_ids:
            return
        new_members = []
        for member in members:
            key = normalize_key(member)
            if key in present_keys:
                continue
            new_members.append({
                "word": member,
                "pos": None,
                "freq": None,
                "in_curriculum": False,
                "src": "supplement",
                "category": category,
            })
            index[member] = fid
            present_keys.add(key)
            supplement_added += 1
        if new_members:
            used_ids.add(fid)
            families.append({
                "id": fid,
                "headword": headword,
                "status": "supplement",
                "category": category,
                "members": new_members,
                "source_words": [],
            })

    for number in NUMBERS:
        add_supplement(number, [number], "number")
    for month in MONTHS:
        add_supplement(month, [month], "month")
    for weekday in WEEKDAYS:
        add_supplement(weekday, [weekday], "weekday")
    for country, members in load_country_table(COUNTRY_TABLE_3000):
        add_supplement(country, [country] + members, "country")
    for country, related in COUNTRY_EXTRA:
        add_supplement(country, [country] + related, "country")

    total_members = sum(len(family["members"]) for family in families)
    derived = sum(
        1 for family in families for member in family["members"]
        if not member.get("in_curriculum") and member.get("src") != "supplement"
    )
    status_counts = Counter(family["status"] for family in families)
    return {
        "meta": {
            "spec_version": "2.0",
            "profile": "3000",
            "revision": "2017年版2020年修订",
            "source": "课程标准3000词种子 + Nation BNC/COCA word families (basewrd1-25)",
            "source_pdf_sha256": source_meta["source_pdf_sha256"],
            "build_date": date.today().isoformat(),
            "declared_curriculum_words": 3000,
            "normalized_curriculum_forms": len(curriculum),
            "total_families": len(families),
            "total_members_with_dup": total_members,
            "total_unique_words": len(index),
            "total_derived_words": derived,
            "by_status": dict(status_counts),
            "catvar_added": catvar_added,
            "reviewed_derivations_added": reviewed_added,
            "reviewed_derivations_skipped": reviewed_skipped,
            "supplement_added": supplement_added,
        },
        "families": families,
        "index": index,
    }


def write_json_atomic(path: Path, payload: dict):
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile("w", encoding="utf-8", dir=path.parent, delete=False) as stream:
        json.dump(payload, stream, ensure_ascii=False, indent=1)
        stream.write("\n")
        temp_path = Path(stream.name)
    temp_path.replace(path)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--pdf", type=Path, default=DEFAULT_PDF)
    parser.add_argument("--resources", type=Path, default=DEFAULT_RESOURCES)
    parser.add_argument("--reviewed", type=Path, default=DEFAULT_REVIEWED)
    parser.add_argument("--out-dir", type=Path, default=ROOT / "data")
    args = parser.parse_args()

    source_entries, audit = extract_source_entries(args.pdf)
    entries = normalize_entries(source_entries)
    source_hash = hashlib.sha256(args.pdf.read_bytes()).hexdigest()
    level_counts = Counter(entry["level"] for entry in entries)
    type_counts = Counter(entry["type"] for entry in entries)
    curriculum_payload = {
        "meta": {
            "profile": "3000",
            "revision": "2017年版2020年修订",
            "source_pdf": args.pdf.name,
            "source_pdf_sha256": source_hash,
            **audit,
            "normalized_form_records": len(entries),
            "normalized_unique_forms": len({normalize_key(entry["word"]) for entry in entries}),
            "by_level": dict(level_counts),
            "by_type": dict(type_counts),
        },
        "source_entries": source_entries,
        "entries": entries,
    }
    library = build_library(entries, args.resources, args.reviewed, curriculum_payload["meta"])
    write_json_atomic(args.out_dir / "curriculum_3000.json", curriculum_payload)
    write_json_atomic(args.out_dir / "word_families_3000.json", library)
    print(json.dumps({
        "curriculum": curriculum_payload["meta"],
        "library": library["meta"],
        "outputs": [
            str(args.out_dir / "curriculum_3000.json"),
            str(args.out_dir / "word_families_3000.json"),
        ],
    }, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
