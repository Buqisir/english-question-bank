"""Build the reviewed 70-case vocabulary stress bank."""

from __future__ import annotations

import json
from pathlib import Path


ROOT = Path(__file__).resolve().parent.parent
OUTPUT = ROOT / "tests" / "adversarial_cases.json"


def expectation(alias: str, *, contains=(), excludes=()) -> dict:
    return {alias: {"contains": list(contains), "excludes": list(excludes)}}


def merged(*items: dict) -> dict:
    payload = {}
    for item in items:
        payload.update(item)
    return payload


def text_case(
    category: str,
    slug: str,
    text: str,
    expect: dict,
    *,
    profile="3000",
    empty_events=True,
    setup_events=None,
    ruling=None,
) -> dict:
    case = {
        "id": f"{category}-{slug}",
        "category": category,
        "runs": [{"profile": profile, "text": text, "expect": expect}],
    }
    if setup_events is not None:
        case["setup_events"] = setup_events
    elif empty_events:
        case["setup_events"] = []
    if ruling is not None:
        case["ruling"] = ruling
    return case


def sequence_case(category: str, slug: str, runs: list[dict], *, setup_events=None, ruling=None) -> dict:
    case = {"id": f"{category}-{slug}", "category": category, "runs": runs}
    if setup_events is not None:
        case["setup_events"] = setup_events
    if ruling is not None:
        case["ruling"] = ruling
    return case


def paper_asset(visible: str, *, stem="", option="", leaks=()) -> dict:
    groups = {
        "group-test-reading-a": {
            "groupId": "group-test-reading-a",
            "groupType": "reading",
            "title": "A",
            "questionIds": ["q-test-021"],
            "passage": {"paragraphs": [{"paragraphId": "p1", "text": visible}]},
        },
    }
    questions = {
        "q-test-021": {
            "questionId": "q-test-021",
            "questionNo": 21,
            "groupId": "group-test-reading-a",
            "stem": stem,
            "options": ([{"label": "A", "text": option}] if option else []),
        },
        "q-unreferenced": {
            "questionId": "q-unreferenced",
            "questionNo": 99,
            "groupId": "group-other",
            "stem": "unreferencedleak",
            "options": [],
        },
    }
    return {
        "schemaVersion": "paper-asset-v1",
        "paper": {"paperId": "paper-test", "title": "titleleak"},
        "sources": {"note": "sourceleak"},
        "layoutTree": {"parts": [{"title": "layoutleak"}]},
        "content": {
            "blocks": [{"type": "instruction", "text": "blockleak"}],
            "groups": groups,
            "questions": questions,
        },
        "answerKey": {"answers": {"q-test-021": "answerleak"}},
        "analysis": {"meta": "analysisleak", "groups": list(leaks)},
    }


def asset_case(
    slug: str,
    visible: str,
    expect: dict,
    *,
    stem="",
    option="",
    setup_events=None,
) -> dict:
    return {
        "id": f"json_boundary-{slug}",
        "category": "json_boundary",
        "setup_events": setup_events or [],
        "runs": [{
            "kind": "paper_asset",
            "profile": "3000",
            "asset": paper_asset(visible, stem=stem, option=option),
            "expect": expect,
        }],
    }


def build_cases() -> list[dict]:
    cases = []

    # 9 morphology / inflection / derivation cases (2026-10-08 dedup: routine
    # inflection variants and words asserted by unit tests were removed; one
    # case per distinct code path or owner ruling is kept).
    cases.extend([
        text_case("morphology", "regular-plural", "books", expectation("allowed", contains=["books"])),
        text_case("morphology", "possessive", "The child's book.", expectation("allowed", contains=["child's"])),
        text_case("morphology", "comparative", "happier", expectation("allowed", contains=["happier"])),
        text_case("morphology", "irregular-plural", "children", expectation("allowed", contains=["children"])),
        text_case(
            "morphology", "false-comparative-flatter", "They flatter people.",
            expectation("allowed", contains=["flatter"]),
            ruling="2026-10-07: comparative allowed by rule when MorphyNet CMPR attests the pair (flatter<-flat).",
        ),
        text_case(
            "morphology", "portable-teacher-rejected", "portable",
            merged(expectation("oov", contains=["portable"]), expectation("review", excludes=["portable"])),
            setup_events=[{
                "action": "reject_derived", "profile": "3000",
                "word": "portable", "root": "port",
            }],
        ),
        text_case("morphology", "discouraged-reviewed-family", "discouraged", expectation("review", contains=["discouraged"])),
        text_case(
            "morphology", "donors-remains-oov", "donors",
            expectation("allowed", contains=["donors"]),
            ruling="2026-10-07: WFF-curated don family attests donors<-donor<-donation<-donate; auto-allow.",
        ),
        text_case("morphology", "malfunctions-without-prefix-event", "malfunctions", expectation("review", contains=["malfunctions"])),
    ])

    # 11 compounding, hyphenation, abbreviation, and proper-name cases
    # (deduped: untested-per-word closed/hyphen compounds collapse to one
    # representative per expectation shape; unit tests hold the rest).
    cases.append(text_case(
        "word_formation", "closed-headline", "headline",
        expectation("allowed", contains=["headline"]),
        ruling="2026-10-07: curated-attested closed compound (head+line) auto-allows.",
    ))
    cases.append(text_case(
        "word_formation", "hyphen-self-described", "self-described",
        expectation("ai_candidates", contains=["self-described"]),
    ))
    for word in ("nut-free", "garbage-site-turned-park"):
        cases.append(text_case("word_formation", f"hyphen-{word}", word, expectation("allowed", contains=[word])))
    cases.extend([
        text_case("word_formation", "untrusted-sperm-whale", "sperm-whale", expectation("review", contains=["sperm-whale"])),
        text_case("word_formation", "proper-sherlock", "Sherlock Holmes arrived.", expectation("review", contains=["sherlock"])),
        text_case("word_formation", "app-unapproved", "Open the app.", expectation("review", contains=["app"])),
        text_case("word_formation", "ai-unapproved", "AI changed the task.", expectation("review", contains=["ai"])),
        text_case("word_formation", "uk-based", "A UK-based group.", expectation("allowed", contains=["uk-based"])),
        text_case("word_formation", "nasa-expanded", "The National Aeronautics and Space Administration (NASA) runs the lab.", expectation("semantic", contains=["nasa"])),
        text_case("word_formation", "stem-unexpanded", "STEM learning helps.", expectation("review", contains=["stem"])),
    ])

    # 24 contextual compliance and exemption cases.
    cases.extend([
        text_case("context", "inline-gloss", "A pedestrian（行人）waited.", expectation("annotated", contains=["pedestrian"])),
        text_case("context", "linked-gloss", "A pedestrian waited.\npedestrian: 行人", expectation("annotated", contains=["pedestrian"])),
        text_case("context", "gloss-binds-nearest", "A glorp pedestrian（行人）waited.", merged(expectation("annotated", contains=["pedestrian"]), expectation("oov", contains=["glorp"]))),
        # Keep the gloss-over-rejection contract isolated from live decisions:
        # the Owner approved portable on 2026-10-03.
        text_case(
            "context", "portable-inline-gloss", "A portable（便携的）device.",
            expectation("annotated", contains=["portable"]),
            setup_events=[{
                "action": "reject_derived", "profile": "3000",
                "word": "portable", "root": "port",
            }],
        ),
        text_case("context", "direct-means", "Glorp means a tiny tool.", expectation("review", contains=["glorp"])),
        text_case("context", "direct-refers", "Glorp refers to a tiny tool.", expectation("review", contains=["glorp"])),
        text_case("context", "direct-defined-as", "Glorp is defined as a tiny tool.", expectation("review", contains=["glorp"])),
        text_case("context", "relative-definition-review", "A glorp, which is a tiny tool, helps us.", expectation("review", contains=["glorp"])),
        text_case("context", "appositive-review", "A glorp, a tiny tool, helps us.", expectation("review", contains=["glorp"])),
        text_case("context", "inference-not-definition", "The glorp moved quietly through the forest.", expectation("oov", contains=["glorp"])),
        text_case("context", "dash-contrast", "Gothic architecture — but the visit is short.", expectation("definitions", excludes=["architecture"])),
        text_case("context", "comma-new-subject", "When light hits a pixel, the film heats up.", expectation("definitions", excludes=["pixel"])),
        text_case("context", "comma-list", "The report mentions wildfires, simulations, an app, and storms.", expectation("definitions", excludes=["simulations"])),
        text_case("context", "describes-role", "A caregiver describes a toy to a child.", expectation("definitions", excludes=["caregiver"])),
        text_case("context", "guess-stifle", "Digital writing programs stifle originality.\nWhat does the underlined word “stifle” probably mean?", expectation("guessing", contains=["stifle"])),
        text_case("context", "not-guess-without-question", "A zorbax appeared.", expectation("oov", contains=["zorbax"])),
        text_case("context", "distant-gloss-not-bound", "A glorp appeared. The note（说明）followed.", expectation("oov", contains=["glorp"])),
        text_case("context", "ascii-hint-not-chinese-gloss", "A glorp (wear) appeared.", expectation("annotated", excludes=["glorp"])),
        text_case("context", "explicit-acronym-expansion", "The World Health Organization (WHO) met today.", expectation("semantic", contains=["who"])),
        text_case("context", "definition-after-newline", "Glorp\nmeans a tiny tool.", expectation("review", contains=["glorp"])),
        text_case("context", "example-is-not-definition", "Tools such as zorbax can help.", expectation("definitions", excludes=["zorbax"])),
        text_case("context", "ordinary-parenthetical", "A zorbax (small and red) appeared.", expectation("annotated", excludes=["zorbax"])),
    ])

    # 9 cleanup and OCR-residue cases that must not create silent allowances
    # (deduped: per-artifact ascii-dash and label cases live in unit tests).
    cases.extend([
        text_case("ocr_cleanup", "ordinal-hyphen", "A 17th-century building.", expectation("review", excludes=["th-century"])),
        text_case("ocr_cleanup", "crossline-hyphen", "A well-\ndocumented case.", expectation("allowed", contains=["well-documented"])),
        text_case("ocr_cleanup", "triple-dash", "The design---but not the cost---changed.", expectation("definitions", excludes=["design"])),
        text_case("ocr_cleanup", "em-dash", "The design — but not the cost — changed.", expectation("definitions", excludes=["design"])),
        text_case("ocr_cleanup", "curly-possessive", "The child’s book.", expectation("allowed", contains=["child's"])),
        text_case("ocr_cleanup", "fullwidth-punctuation", "The student，who waited，left。", expectation("oov", excludes=["student，who"])),
        text_case("ocr_cleanup", "ascii-search-to", "search-to", expectation("allowed", excludes=["search-to"])),
        text_case("ocr_cleanup", "ascii-it-a", "it-a", expectation("allowed", excludes=["it-a"])),
        text_case("ocr_cleanup", "ocr-typo", "intellingence", expectation("allowed", excludes=["intellingence"])),
    ])

    # 10 profile/evolution isolation cases (deduped: second 3100-only word pair
    # and exact-repeat portable events removed; reject_* shapes are still
    # covered by morphology-portable-teacher-rejected and unit tests).
    cases.extend([
        sequence_case("profile_evolution", "alert-order", [
            {"profile": "3000", "text": "alert", "expect": expectation("oov", contains=["alert"])},
            {"profile": "3100", "text": "alert", "expect": expectation("allowed", contains=["alert"])},
            {"profile": "3000", "text": "alert", "expect": expectation("oov", contains=["alert"])},
        ], setup_events=[]),
        sequence_case("profile_evolution", "selves-profiles", [
            {"profile": "3000", "text": "selves", "expect": expectation("oov", contains=["selves"])},
            {"profile": "3100", "text": "selves", "expect": expectation("allowed", contains=["selves"])},
        ], setup_events=[]),
        sequence_case("profile_evolution", "vocal-both", [
            {"profile": "3000", "text": "vocal", "expect": expectation("oov", contains=["vocal"])},
            {"profile": "3100", "text": "vocal", "expect": expectation("oov", contains=["vocal"])},
        ], setup_events=[]),
        sequence_case("profile_evolution", "approve-derived-scoped", [
            {"profile": "3000", "text": "irate", "expect": expectation("allowed", contains=["irate"])},
            {"profile": "3100", "text": "irate", "expect": expectation("allowed", excludes=["irate"])},
        ], setup_events=[{"action": "approve_derived", "profile": "3000", "word": "irate", "root": "eat"}]),
        sequence_case("profile_evolution", "approve-compound-scoped", [
            {"profile": "3000", "text": "self-described", "expect": expectation("teacher_allowed", contains=["self-described"])},
            # 3100 has self and describe independently; only the teacher event
            # must stay isolated when both profiles share compound rules.
            {"profile": "3100", "text": "self-described", "expect": merged(expectation("allowed", contains=["self-described"]), expectation("teacher_allowed", excludes=["self-described"]))},
        ], setup_events=[{"action": "approve_compound", "profile": "3000", "word": "self-described", "parts": ["self", "describe"]}]),
        sequence_case("profile_evolution", "approve-abbreviation-scoped", [
            {"profile": "3000", "text": "appt", "expect": expectation("allowed", contains=["appt"])},
            {"profile": "3100", "text": "appt", "expect": expectation("oov", contains=["appt"])},
        ], setup_events=[{"action": "approve_abbreviation", "profile": "3000", "word": "appt", "expansion": "appointment"}]),
        sequence_case("profile_evolution", "approve-prefix-scoped", [
            {"profile": "3000", "text": "malfunctions", "expect": expectation("allowed", contains=["malfunctions"])},
            {"profile": "3100", "text": "malfunctions", "expect": expectation("allowed", excludes=["malfunctions"])},
        ], setup_events=[{"action": "approve_prefix", "profile": "3000", "affix": "mal"}]),
        sequence_case("profile_evolution", "prefix-does-not-cover-malice", [
            {"profile": "3000", "text": "malice", "expect": expectation("oov", contains=["malice"])},
        ], setup_events=[{"action": "approve_prefix", "profile": "3000", "affix": "mal"}]),
        sequence_case("profile_evolution", "approved-inflection", [
            {"profile": "3000", "text": "donors", "expect": expectation("allowed", contains=["donors"])},
        ], setup_events=[{"action": "approve_derived", "profile": "3000", "word": "donor", "root": "donate"}]),
        sequence_case("profile_evolution", "compound-call-order", [
            {"profile": "3100", "text": "handshake", "expect": expectation("allowed", contains=["handshake"])},
            {"profile": "3000", "text": "handshake", "expect": expectation("allowed", contains=["handshake"])},
            {"profile": "3100", "text": "handshake", "expect": expectation("allowed", contains=["handshake"])},
        ], setup_events=[{"action": "approve_compound", "profile": "3000", "word": "handshake", "parts": ["hand", "shake"]}],
            ruling="2026-10-07: handshake auto-allows in both profiles via curated compound attestation; the approve_compound event remains idempotent."),
    ])

    # 9 JSON visibility and leakage cases (deduped: the seven per-field leak
    # exclusions are all asserted inside passage-visible's one run).
    hidden = ["answerleak", "analysisleak", "sourceleak", "titleleak", "layoutleak", "blockleak", "unreferencedleak"]
    cases.extend([
        asset_case("passage-visible", "zorbax", merged(expectation("oov", contains=["zorbax"]), expectation("oov", excludes=hidden))),
        asset_case("stem-visible", "A student reads.", expectation("oov", contains=["zorbax"]), stem="Why zorbax?"),
        asset_case("option-visible", "A student reads.", expectation("oov", contains=["zorbax"]), option="A zorbax."),
        asset_case("inline-gloss-preserved", "A pedestrian（行人）waited.", expectation("annotated", contains=["pedestrian"])),
        asset_case("definition-preserved", "Glorp means a tiny tool.", expectation("review", contains=["glorp"])),
        asset_case("guessing-across-fields", "A zorbax appeared.", expectation("guessing", contains=["zorbax"]), stem="What does the underlined word zorbax probably mean?"),
        asset_case(
            "portable-policy", "A portable device.", expectation("oov", contains=["portable"]),
            setup_events=[{
                "action": "reject_derived", "profile": "3000",
                "word": "portable", "root": "port",
            }],
        ),
        asset_case("hyphen-preserved", "A well-documented case.", expectation("allowed", contains=["well-documented"])),
        asset_case("proper-name-not-leak", "Sherlock Holmes arrived.", expectation("review", contains=["sherlock"])),
    ])

    return cases


def main() -> int:
    cases = build_cases()
    payload = {"schema_version": 1, "cases": cases}
    OUTPUT.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"wrote {len(cases)} cases to {OUTPUT}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
