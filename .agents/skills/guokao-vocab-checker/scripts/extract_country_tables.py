"""Extract the official country tables from the two curriculum PDFs.

The main vocabulary lists already drive ``curriculum_3000.json`` and the 3100
seed; the companion ``主要/部分国家名称及相关信息（供教学参考）`` tables sit
at the end of each appendix. This script reads those tables with
``pdftotext -bbox`` (no third-party parser needed on this host) and freezes
them into ``data/country_table_3000.json`` and
``data/country_table_3100.json`` so the builds consume a checked-in, audited
snapshot instead of silently re-parsing the PDFs.

Extraction is deterministic: words are grouped into visual lines by y
coordinate, each line is split into the four physical columns by x ranges
learned from that page's header row, and a new row starts exactly when a
Chinese country name appears in the first column. Cells that wrap onto extra
lines are joined in reading order — a leading wrap fragment that sits above
its anchor line is carried over into the row the anchor belongs to. The run
aborts on unexpected row counts or missing spot-check cells so layout drift
fails loudly instead of degrading the data.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

PDF_3000 = Path(
    "resources/"
    "4.普通高中英语课程标准（2017年版2020年修订）词汇.pdf"
)
PDF_3100 = Path(
    "resources/"
    "普通高中英语课程标准日常修订版（2017年版2025年修订）.pdf"
)

WORD_RE = re.compile(
    r'<word xMin="([\d.]+)" yMin="([\d.]+)" xMax="([\d.]+)" yMax="([\d.]+)">'
    r"(.*?)</word>"
)
CJK = re.compile(r"[一-鿿]")
LATIN = re.compile(r"[A-Za-z]")
PAGE_NUM = re.compile(r"^\d{1,3}$")
FURNITURE = re.compile(r"普通高中英语课程标准|附录|续表")


def page_words(pdf: Path, page_no: int) -> list[dict]:
    out = subprocess.run(
        ["pdftotext", "-bbox", "-f", str(page_no), "-l", str(page_no), str(pdf), "-"],
        capture_output=True, text=True, check=True,
    ).stdout
    return [
        {
            "x0": float(m.group(1)),
            "y0": float(m.group(2)),
            "x1": float(m.group(3)),
            "text": m.group(5),
        }
        for m in WORD_RE.finditer(out)
    ]


def page_lines(words: list[dict]) -> list[list[dict]]:
    """Group words into visual lines by y coordinate (within 3pt)."""
    lines: list[list[dict]] = []
    for word in sorted(words, key=lambda w: (w["y0"], w["x0"])):
        for line in lines:
            if abs(line[0]["y0"] - word["y0"]) <= 3:
                line.append(word)
                break
        else:
            lines.append([word])
    for line in lines:
        line.sort(key=lambda w: w["x0"])
    return lines


def column_edges(lines: list[list[dict]]) -> tuple[float, float, float]:
    """Return x cut points separating 国家 / COUNTRY / PERSON / ADJ columns.

    Computed per page from the header row so a changed trim size cannot move
    the cuts. The centre of each gap between adjacent column headers becomes
    the boundary; words are assigned by their left edge relative to it.
    """
    for line in lines:
        texts = {w["text"]: w for w in line}
        if {"国", "家", "COUNTRY", "PERSON"} <= set(texts):
            related_x = next(
                (w["x0"] for other in lines for w in other if w["text"] == "RELATED"),
                texts["PERSON"]["x0"] + 95,
            )
            zh_edge = min(texts["国"]["x0"], texts["家"]["x0"])
            # Cut COUNTRY|PERSON at a quarter of the gap: a short person word
            # still lands left of it, while a long wrapped country cell may
            # legitimately lean right past the midpoint.
            return (
                (zh_edge + texts["COUNTRY"]["x0"]) / 2,
                texts["COUNTRY"]["x0"] + (texts["PERSON"]["x0"] - texts["COUNTRY"]["x0"]) * 0.72,
                (texts["PERSON"]["x0"] + related_x) / 2,
            )
    raise ValueError("Country-table header row not found")


HEADER_TOKENS = {"国", "家", "COUNTRY", "PERSON", "RELATED", "ADJECTIVES", "n."}


def is_furniture(line: list[dict]) -> bool:
    joined = "".join(w["text"] for w in line)
    if FURNITURE.search(joined):
        return True
    if all(
        PAGE_NUM.fullmatch(w["text"])
        or w["text"] in {"│", "|"}
        or (not LATIN.search(w["text"]) and not CJK.search(w["text"]))
        for w in line
    ):
        return True
    return False


def split_line(line: list[dict], cuts: tuple[float, float, float]) -> dict:
    """Split one visual line into zh/country/person/adjectives fragments."""
    cut_zh, cut_person, cut_adj = cuts
    cells = {"zh": [], "country": [], "person": [], "adjectives": []}
    for word in line:
        text = word["text"]
        if CJK.search(text):
            cells["zh"].append(text)
        elif word["x0"] < cut_zh:
            cells["zh"].append(text)
        elif word["x0"] < cut_person:
            cells["country"].append(text)
        elif word["x0"] < cut_adj:
            cells["person"].append(text)
        else:
            cells["adjectives"].append(text)
    return cells


def extract_table(pdf: Path, pages: list[int], marker: str) -> list[dict]:
    """Return one raw row per Chinese-anchored country entry.

    A visual line becomes an anchor when it carries a Chinese country name.
    Latin-only wrap fragments are assigned to the nearest anchor in y: a
    fragment directly above its anchor (top-aligned wrapped cell) attaches to
    the following row, one below attaches to the preceding row.
    """
    anchors: list[dict] = []  # {"page": int, "y0": float, "row": dict}
    floats: list[dict] = []   # latin-only fragments awaiting an anchor
    rows: list[dict] = []
    for index, page_no in enumerate(pages):
        lines = page_lines(page_words(pdf, page_no))
        try:
            cuts = column_edges(lines)
        except ValueError:
            cuts = None
        # The first page begins at the marker title; continuation pages begin
        # right after their repeated header row.
        started = False
        for line in lines:
            joined = "".join(w["text"] for w in line)
            if marker in joined:
                started = True
                continue
            if is_furniture(line):
                continue
            texts = {w["text"] for w in line}
            if texts <= HEADER_TOKENS:
                if index > 0:
                    started = True
                continue
            if not started or cuts is None:
                continue
            cells = split_line(line, cuts)
            has_zh = bool(cells["zh"])
            has_latin = any(cells[c] for c in ("country", "person", "adjectives"))
            if has_zh:
                row = {
                    "page": page_no,
                    "name_zh": "".join(cells["zh"]),
                    "country": list(cells["country"]),
                    "person": list(cells["person"]),
                    "adjectives": list(cells["adjectives"]),
                }
                anchors.append({"page": page_no, "y0": line[0]["y0"], "row": row})
                rows.append(row)
            elif has_latin:
                floats.append({"page": page_no, "y0": line[0]["y0"], "cells": cells})

    def distance(a: dict, f: dict) -> float:
        if a["page"] != f["page"]:
            return 10_000 + abs(a["page"] - f["page"])
        return abs(a["y0"] - f["y0"])

    for frag in floats:
        if not anchors:
            break
        target = min(anchors, key=lambda a: distance(a, frag))
        row = target["row"]
        above = (frag["page"], frag["y0"]) < (target["page"], target["y0"])
        for col in ("country", "person", "adjectives"):
            if frag["cells"][col]:
                if above:
                    row[col] = frag["cells"][col] + row[col]
                else:
                    row[col].extend(frag["cells"][col])
    return rows


def join_cell(tokens: list[str]) -> str:
    text = " ".join(tokens)
    text = re.sub(r"\s*/\s*", " / ", text)
    return re.sub(r"\s+", " ", text).strip(" /")


def expand_country(cell: str) -> dict:
    """Split a COUNTRY cell into full names and printed abbreviations.

    Handles ``U.K.=the United Kingdom``, ``…—UK`` and ``A / B`` variants.
    """
    cell = cell.replace("’", "'").replace("‘", "'").strip()
    names, abbrs = [], []
    for variant in cell.split(" / "):
        variant = variant.strip()
        if not variant:
            continue
        match = re.match(r"^(?P<abbr>[A-Z][A-Z. ]*?)\s*=\s*(?P<name>.+)$", variant)
        if match:
            abbrs.append(match.group("abbr").strip())
            variant = match.group("name").strip()
        else:
            em = re.match(r"^(?P<name>.+?)\s*—\s*(?P<abbr>[A-Z][A-Z.]+)$", variant)
            if em:
                names.append(em.group("name").strip())
                abbrs.append(em.group("abbr").strip())
                continue
        names.append(variant)
    return {"names": names, "abbreviations": abbrs}


def latin_tokens(text: str) -> list[str]:
    # Accented capitals such as Türkiye must stay in one token.
    return re.findall(r"[A-Za-zÀ-ÖØ-öø-ÿ][A-Za-zÀ-ÖØ-öø-ÿ'’-]*", text)


def squash(text: str) -> str:
    return re.sub(r"[\s.'’/=—-]+", "", text.casefold())


def build_rows(entries: list[dict]) -> list[dict]:
    rows = []
    for entry in entries:
        country = expand_country(join_cell(entry["country"]))
        person_text = join_cell(entry["person"])
        adj_text = join_cell(entry["adjectives"])
        persons = [p for p in person_text.split(" / ") if p.strip()]
        adjectives = [a for a in adj_text.split(" / ") if a.strip()]

        members: list[str] = []
        for name in country["names"]:
            members.append(name)
            members.extend(t for t in latin_tokens(name) if t.casefold() != "the")
        for person in persons:
            members.extend(latin_tokens(person))
        for adj in adjectives:
            members.extend(latin_tokens(adj))
        seen = set()
        ordered = []
        for member in members:
            key = squash(member)
            if key and key not in seen:
                seen.add(key)
                ordered.append(member)
        rows.append({
            "name_zh": entry["name_zh"],
            "headword": country["names"][0] if country["names"] else entry["name_zh"],
            "names": country["names"],
            "abbreviations": country["abbreviations"],
            "persons": persons,
            "adjectives": adjectives,
            "members": ordered,
            "page": entry["page"],
        })
    return rows


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--pdf-3000", type=Path, default=PDF_3000)
    parser.add_argument("--pdf-3100", type=Path, default=PDF_3100)
    parser.add_argument("--out-dir", type=Path, default=ROOT / "data")
    args = parser.parse_args()

    jobs = [
        {
            "profile": "3000",
            "pdf": args.pdf_3000,
            "pages": [56, 57, 58],
            "marker": "主要国家名称",
            "expected_rows": 55,
            "spot_check": [
                "Afghanistan", "Algeria", "Colombia", "Jordan", "Kuwait",
                "Lebanon", "Luxembourg", "Myanmar", "Netherlands", "Holland",
                "Panama", "South Africa", "the United Kingdom",
                "the United States of America",
                "Democratic People's Republic of Korea", "Republic of Korea",
                "Viet Nam", "Frenchman", "Frenchwoman",
                "Dane", "Finn", "Pole", "Spaniard", "Briton", "Filipino",
                "Luxembourger", "New Zealander", "Swiss", "Turk", "Thai",
            ],
            "spot_abbr": ["U.K.", "U.S.A.", "DPRK", "ROK"],
        },
        {
            "profile": "3100",
            "pdf": args.pdf_3100,
            "pages": [133, 134, 135],
            "marker": "部分国家名称",
            # The 2025 revision adds 沙特阿拉伯 and replaces Turkey with
            # Türkiye, so it carries one row more than the 2020 table.
            "expected_rows": 56,
            "spot_check": [
                "Afghanistan", "Algeria", "Colombia", "Jordan", "Kuwait",
                "Lebanon", "Luxembourg", "Myanmar", "Netherlands",
                "Panama", "South Africa", "the United Kingdom",
                "the United States of America",
                "Democratic People's Republic of Korea", "Republic of Korea",
                "Vietnam", "Saudi Arabia", "Türkiye",
                "Frenchman", "Frenchwoman", "Dane", "Finn",
                "Spaniard", "Briton", "Filipino", "Luxembourger",
                "New Zealander", "Swiss", "Turk", "Thai",
            ],
            "spot_abbr": ["UK", "USA", "DPRK", "ROK"],
        },
    ]

    for job in jobs:
        raw = extract_table(job["pdf"], job["pages"], job["marker"])
        rows = build_rows(raw)
        if len(rows) != job["expected_rows"]:
            raise ValueError(
                f"{job['profile']}: expected {job['expected_rows']} rows, got {len(rows)}"
            )
        present = {
            squash(m)
            for r in rows
            for m in [
                *r["members"], *r["abbreviations"],
                *r["names"], *r["persons"], *r["adjectives"],
            ]
        }
        missing = [
            w for w in job["spot_check"] + job["spot_abbr"]
            if squash(w) not in present
        ]
        if missing:
            raise ValueError(
                f"{job['profile']}: spot check failed, missing {missing}"
            )

        payload = {
            "meta": {
                "profile": job["profile"],
                "source_pdf": job["pdf"].name,
                "source_pdf_sha256": hashlib.sha256(
                    job["pdf"].read_bytes()
                ).hexdigest(),
                "pages": job["pages"],
                "rows": len(rows),
            },
            "rows": rows,
        }
        out = args.out_dir / f"country_table_{job['profile']}.json"
        out.write_text(
            json.dumps(payload, ensure_ascii=False, indent=1) + "\n",
            encoding="utf-8",
        )
        print(f"{job['profile']}: {len(rows)} rows -> {out}")


if __name__ == "__main__":
    main()
