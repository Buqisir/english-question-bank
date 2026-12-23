"""Offline, teacher-reviewed expansion of an explicit profile library.

Runtime heuristics never write a library. ``propose`` uses WordNet plus a
frequency floor to prepare candidates; ``apply`` requires an explicit profile
and refuses roots that are not curriculum members of that profile.
"""

from __future__ import annotations

import argparse
import json
import re
import shutil
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path

import check


ROOT = Path(__file__).resolve().parent.parent
FREQ = ROOT / "data" / "freq_common.txt"
MIN_FREQUENCY = 1_000_000


def load_frequency() -> dict[str, int]:
    frequencies = {}
    for line in FREQ.read_text(encoding="utf-8", errors="ignore").splitlines():
        parts = line.split("\t")
        if len(parts) >= 2 and parts[1].strip().isdigit():
            frequencies[check.word_key(parts[0])] = int(parts[1].strip())
    return frequencies


def profile_path(profile: str) -> Path:
    return Path(check.PROFILE_CONFIG[profile]["library"])


def propose(profile: str):
    try:
        from nltk.corpus import wordnet as wordnet
    except Exception as exc:
        raise SystemExit(
            "propose requires nltk + WordNet: pip install nltk; "
            f"python -m nltk.downloader wordnet. Error: {exc}"
        ) from exc

    library = check.load_library(profile)
    allowed = set(library["word_info"])
    curriculum = library["curriculum"]
    frequency = load_frequency()

    def links_to_curriculum(candidate: str) -> set[str]:
        roots = set()
        for synset in wordnet.synsets(candidate):
            for lemma in synset.lemmas():
                if check.word_key(lemma.name().replace("_", "")) != candidate:
                    continue
                related = list(lemma.derivationally_related_forms()) + list(lemma.pertainyms())
                for relation in related:
                    root = check.word_key(relation.name().replace("_", ""))
                    if root in curriculum:
                        roots.add(root)
        return roots

    candidates = set()
    for root in curriculum:
        for synset in wordnet.synsets(root):
            for lemma in synset.lemmas():
                if check.word_key(lemma.name().replace("_", "")) != root:
                    continue
                for related in lemma.derivationally_related_forms():
                    candidate = check.word_key(related.name().replace("_", ""))
                    if candidate.isalpha() and len(candidate) > 3:
                        candidates.add(candidate)

    proposal = {}
    for candidate in sorted(candidates):
        if candidate in allowed:
            continue
        if frequency.get(candidate, 0) < MIN_FREQUENCY:
            continue
        roots = links_to_curriculum(candidate)
        if roots:
            proposal[candidate] = min(roots, key=lambda root: (len(root), root))

    output = ROOT / "data" / f"derivation_proposal_{profile}.json"
    output.write_text(json.dumps(proposal, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    print(f"Profile {profile}: proposed {len(proposal)} reviewed candidates → {output}")
    print("This is a proposal only. Teacher review is required before apply.")


def recalculate_meta(data: dict):
    families = data["families"]
    index = data["index"]
    meta = data.setdefault("meta", {})
    meta["total_families"] = len(families)
    meta["total_members_with_dup"] = sum(len(family["members"]) for family in families)
    meta["total_unique_words"] = len(index)
    meta["total_derived_words"] = sum(
        1 for family in families for member in family["members"]
        if not member.get("in_curriculum") and member.get("src") != "supplement"
    )
    meta["by_status"] = dict(Counter(family.get("status", "unknown") for family in families))


def apply_reviewed(profile: str, reviewed_path: Path):
    reviewed = json.loads(reviewed_path.read_text(encoding="utf-8"))
    if not isinstance(reviewed, dict):
        raise SystemExit("Reviewed input must be a {word: curriculum_root} JSON object")

    library_path = profile_path(profile)
    data = json.loads(library_path.read_text(encoding="utf-8"))
    index_keys = {check.word_key(word) for word in data["index"]}
    family_by_curriculum_member = {}
    for family in data["families"]:
        for member in family["members"]:
            if member.get("in_curriculum"):
                family_by_curriculum_member[check.word_key(member["word"])] = family
    curriculum = set(family_by_curriculum_member)

    validated = []
    skipped = []
    for word, root in sorted(reviewed.items()):
        word_key = check.word_key(word)
        root_key = check.word_key(root or "")
        if word_key in index_keys:
            continue
        if root_key not in curriculum:
            skipped.append({"word": word_key, "root": root_key, "reason": "root_not_in_profile"})
            continue
        validated.append((word_key, root_key, family_by_curriculum_member[root_key]))

    stamp = datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%S")
    backup = library_path.with_suffix(f".json.bak-{profile}-{stamp}")
    shutil.copy2(library_path, backup)

    for word, root, family in validated:
        family["members"].append({
            "word": word,
            "pos": None,
            "freq": None,
            "in_curriculum": False,
            "derived_from": root,
            "source": "teacher-reviewed-expansion",
        })
        data["index"][word] = family["id"]
    data.setdefault("meta", {}).setdefault("expansions", []).append({
        "date": stamp,
        "profile": profile,
        "added": len(validated),
        "source": reviewed_path.name,
        "teacher_reviewed": True,
    })
    recalculate_meta(data)
    library_path.write_text(json.dumps(data, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    print(json.dumps({
        "profile": profile,
        "added": len(validated),
        "skipped": skipped,
        "backup": str(backup),
        "library": str(library_path),
    }, ensure_ascii=False, indent=2))


def parse_args(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    subparsers = parser.add_subparsers(dest="command", required=True)
    propose_parser = subparsers.add_parser("propose")
    propose_parser.add_argument("--profile", choices=("3000", "3100"), required=True)
    apply_parser = subparsers.add_parser("apply")
    apply_parser.add_argument("--profile", choices=("3000", "3100"), required=True)
    apply_parser.add_argument("reviewed", type=Path)
    return parser.parse_args(argv)


def main(argv=None):
    args = parse_args(argv)
    if args.command == "propose":
        propose(args.profile)
    else:
        apply_reviewed(args.profile, args.reviewed)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
