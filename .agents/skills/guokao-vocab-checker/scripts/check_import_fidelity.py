"""Compare student-visible paper-asset lexemes with hash-bound raw DOCX files."""

from __future__ import annotations

import argparse
import difflib
import hashlib
import json
import re
import sys
from datetime import datetime, timezone
from pathlib import Path

from docx import Document
from docx.table import Table
from docx.text.paragraph import Paragraph


SCRIPT_DIR = Path(__file__).resolve().parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

import check
import evaluate_corpus


ROOT = SCRIPT_DIR.parent
DEFAULT_MANIFEST = ROOT / "tests" / "stress_fidelity_sources.json"
DEFAULT_OUTPUT = ROOT / "reports" / "stress-import-fidelity-v1.json"


def file_hash(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def lexical_tokens(text: str) -> list[str]:
    # D.C. vs. D. C. and a.m. vs. a. m. are punctuation/spacing variants,
    # not lexeme changes. Collapse dotted initialisms before token comparison.
    text = re.sub(
        r"(?:\b[A-Za-z]\.\s*){2,}",
        lambda match: re.sub(r"[^A-Za-z]", "", match.group(0)),
        text,
    )
    return [check.word_key(token) for token in check.WORD_RE.findall(text)]


def raw_docx_text(path: Path) -> str:
    """Read paragraphs and tables in document-body order."""
    document = Document(path)
    blocks = []
    for child in document.element.body.iterchildren():
        if child.tag.endswith("}p"):
            text = Paragraph(child, document).text
            if text:
                blocks.append(text)
        elif child.tag.endswith("}tbl"):
            table = Table(child, document)
            for row in table.rows:
                blocks.append("\t".join(cell.text for cell in row.cells))
    return "\n".join(blocks)


def _find_all(haystack: list[str], needle: list[str]) -> list[int]:
    if not needle or len(needle) > len(haystack):
        return []
    first = needle[0]
    return [
        index
        for index in range(len(haystack) - len(needle) + 1)
        if haystack[index] == first
        and haystack[index:index + len(needle)] == needle
    ]


def compare_segment_tokens(
    asset_tokens: list[str],
    raw_tokens: list[str],
) -> dict:
    """Find the closest raw token window and expose lexical differences."""
    if not asset_tokens:
        return {
            "status": "skipped_no_english",
            "asset_token_count": 0,
            "raw_window_token_count": 0,
            "match_ratio": 1.0,
            "added_tokens": [],
            "dropped_tokens": [],
        }
    exact = _find_all(raw_tokens, asset_tokens)
    if exact:
        return {
            "status": "pass",
            "asset_token_count": len(asset_tokens),
            "raw_window_token_count": len(asset_tokens),
            "raw_token_start": exact[0],
            "raw_token_end_exclusive": exact[0] + len(asset_tokens),
            "match_ratio": 1.0,
            "added_tokens": [],
            "dropped_tokens": [],
        }

    size = len(asset_tokens)
    anchor_length = min(5, size)
    anchor_offsets = sorted({0, max(0, size // 2 - anchor_length // 2), size - anchor_length})
    candidate_starts = set()
    for offset in anchor_offsets:
        anchor = asset_tokens[offset:offset + anchor_length]
        for raw_index in _find_all(raw_tokens, anchor):
            candidate_starts.add(max(0, raw_index - offset))
    if not candidate_starts:
        for offset in sorted({0, size // 2, size - 1}):
            token = asset_tokens[offset]
            for raw_index, raw_token in enumerate(raw_tokens):
                if raw_token == token:
                    candidate_starts.add(max(0, raw_index - offset))
                    if len(candidate_starts) >= 200:
                        break
    if not candidate_starts:
        candidate_starts.add(0)

    best = None
    for start in candidate_starts:
        end = min(len(raw_tokens), start + size)
        window = raw_tokens[start:end]
        matcher = difflib.SequenceMatcher(
            None, window, asset_tokens, autojunk=False,
        )
        candidate = (matcher.ratio(), start, end, matcher)
        if best is None or candidate[0] > best[0]:
            best = candidate
    assert best is not None
    ratio, start, end, matcher = best
    raw_window = raw_tokens[start:end]
    added = []
    dropped = []
    for operation, raw_start, raw_end, asset_start, asset_end in matcher.get_opcodes():
        if operation in {"replace", "delete"}:
            dropped.extend(raw_window[raw_start:raw_end])
        if operation in {"replace", "insert"}:
            added.extend(asset_tokens[asset_start:asset_end])
    return {
        "status": "pass" if not added and not dropped else "fail",
        "asset_token_count": size,
        "raw_window_token_count": len(raw_window),
        "raw_token_start": start,
        "raw_token_end_exclusive": end,
        "match_ratio": round(ratio, 6),
        "added_tokens": added[:20],
        "dropped_tokens": dropped[:20],
        "difference_truncated": len(added) > 20 or len(dropped) > 20,
    }


def evaluate_pair(pair: dict, asset_root: Path) -> dict:
    raw_path = Path(pair["raw_path"])
    asset_path = asset_root / pair["asset_file"]
    if file_hash(raw_path) != pair["raw_sha256"]:
        raise ValueError(f"Raw source hash mismatch: {raw_path}")
    if file_hash(asset_path) != pair["asset_sha256"]:
        raise ValueError(f"Paper asset hash mismatch: {asset_path}")
    asset = json.loads(asset_path.read_text(encoding="utf-8"))
    groups = evaluate_corpus.extract_paper_asset_student_visible_data(asset)
    source_tokens = lexical_tokens(raw_docx_text(raw_path))
    comparisons = []
    for group in groups:
        for segment in group["segments"]:
            result = compare_segment_tokens(
                lexical_tokens(segment["text"]), source_tokens,
            )
            comparisons.append({
                "group_id": group["group_id"],
                "group_type": group["group_type"],
                "json_pointer": segment["json_pointer"],
                "text_sha256": segment["text_sha256"],
                **result,
            })
    failures = [item for item in comparisons if item["status"] == "fail"]
    return {
        "paper_id": pair["paper_id"],
        "raw_path": str(raw_path),
        "raw_sha256": pair["raw_sha256"],
        "asset_path": str(asset_path),
        "asset_sha256": pair["asset_sha256"],
        "raw_token_count": len(source_tokens),
        "segments": len(comparisons),
        "failed_segments": len(failures),
        "status": "pass" if not failures else "fail",
        "comparisons": comparisons,
    }


def parse_args(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--manifest", type=Path, default=DEFAULT_MANIFEST)
    parser.add_argument("--output", type=Path, default=DEFAULT_OUTPUT)
    return parser.parse_args(argv)


def main(argv=None) -> int:
    args = parse_args(argv)
    manifest = json.loads(args.manifest.read_text(encoding="utf-8"))
    asset_root = Path(manifest["asset_root"])
    pairs = [evaluate_pair(item, asset_root) for item in manifest["pairs"]]
    artifact = {
        "schema_version": 1,
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "scope": "upstream_import_fidelity_only",
        "method": (
            "hash-bound DOCX body lexemes compared per canonical student-visible segment; "
            "punctuation, quote, and whitespace differences are ignored"
        ),
        "summary": {
            "pairs": len(pairs),
            "passed_pairs": sum(item["status"] == "pass" for item in pairs),
            "failed_pairs": sum(item["status"] == "fail" for item in pairs),
            "segments": sum(item["segments"] for item in pairs),
            "failed_segments": sum(item["failed_segments"] for item in pairs),
        },
        "pairs": pairs,
    }
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(
        json.dumps(artifact, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    return 0 if not artifact["summary"]["failed_pairs"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
