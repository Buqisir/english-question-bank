"""Record, inspect, and revoke teacher decisions for autonomous evolution.

Examples:
  python3 review.py record --profile 3000 --decision approve-derived \
    --word purify --root pure --reason "teacher confirmed"
  python3 review.py record --profile 3000 --decision approve-compound \
    --word mind-blowing --parts mind blow --reason "teacher confirmed"
  python3 review.py record --profile 3000 --decision approve-abbreviation \
    --word app --expansion application --reason "teacher confirmed"
  python3 review.py record --profile 3000 --decision approve-prefix \
    --affix mal --reason "teacher approved productive prefix"
  python3 review.py record --profile 3000 --decision approve-context \
    --word arboreal --context "Arboreal, which means living in trees, ..." \
    --material-hash CHECK_REPORT_MATERIAL_HASH \
    --pattern-id relative_definition
  python3 review.py revoke EVENT_ID
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path

import check
from evolution import (
    ABBREVIATION_ACTIONS,
    COMPOUND_ACTIONS,
    CONTEXT_ACTIONS,
    DEFAULT_EVENTS,
    DERIVATION_ACTIONS,
    LEXICAL_ACTIONS,
    PREFIX_ACTIONS,
    append_event,
    build_state,
    make_decision_event,
    read_events,
)


CLI_TO_ACTION = {
    "approve-derived": "approve_derived",
    "reject-derived": "reject_derived",
    "approve-compound": "approve_compound",
    "reject-compound": "reject_compound",
    "approve-abbreviation": "approve_abbreviation",
    "reject-abbreviation": "reject_abbreviation",
    "approve-prefix": "approve_prefix",
    "reject-prefix": "reject_prefix",
    "approve-context": "approve_context",
    "reject-context": "reject_context",
}


def record(args):
    action = CLI_TO_ACTION[args.decision]
    if action not in PREFIX_ACTIONS and not args.word:
        raise SystemExit(f"{args.decision} requires --word")
    if action in PREFIX_ACTIONS and not args.affix:
        raise SystemExit(f"{args.decision} requires --affix")
    library = None
    if action in LEXICAL_ACTIONS:
        library = check.load_library(args.profile)
    if action in DERIVATION_ACTIONS:
        if not args.root:
            raise SystemExit(f"{args.decision} requires --root")
        root = check.word_key(args.root)
        if root not in library["curriculum"]:
            raise SystemExit(
                f"Refusing to learn {args.word} ← {args.root}: root is not in the {args.profile} curriculum profile"
            )
    if action in COMPOUND_ACTIONS:
        parts = [check.word_key(part) for part in (args.parts or [])]
        if len(parts) < 2:
            raise SystemExit(f"{args.decision} requires --parts with at least two words")
    if action in ABBREVIATION_ACTIONS and not args.expansion:
        raise SystemExit(f"{args.decision} requires --expansion")
    if action in CONTEXT_ACTIONS:
        if not args.context:
            raise SystemExit(f"{args.decision} requires --context")
        if not args.material_hash:
            raise SystemExit(f"{args.decision} requires --material-hash from check.py --json")

    event = make_decision_event(
        action=action,
        profile=args.profile,
        word=args.word,
        affix=args.affix,
        root=args.root,
        parts=args.parts,
        expansion=args.expansion,
        context=args.context,
        material_hash=args.material_hash,
        pattern_id=args.pattern_id,
        reason=args.reason,
    )
    saved = append_event(event, args.events_path)
    print(json.dumps(saved, ensure_ascii=False, indent=2))


def revoke(args):
    events = read_events(args.events_path)
    if not any(event.get("id") == args.event_id for event in events):
        raise SystemExit(f"Unknown event id: {args.event_id}")
    saved = append_event({
        "action": "revoke",
        "target_id": args.event_id,
        "reason": (args.reason or "teacher revoked decision")[:240],
    }, args.events_path)
    print(json.dumps(saved, ensure_ascii=False, indent=2))


def list_events(args):
    events = read_events(args.events_path)
    state = build_state(events)
    if args.history:
        payload = events
    else:
        payload = {
            "lexical": list(state.lexical.values()),
            "prefixes": list(state.prefixes.values()),
            "contexts": list(state.contexts.values()),
            "promoted_patterns": sorted(state.promoted_patterns),
            "pattern_stats": state.pattern_stats,
        }
    print(json.dumps(payload, ensure_ascii=False, indent=2))


def parse_args(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--events-path", type=Path, default=DEFAULT_EVENTS, help=argparse.SUPPRESS)
    subparsers = parser.add_subparsers(dest="command", required=True)

    record_parser = subparsers.add_parser("record", help="Append a teacher decision")
    record_parser.add_argument("--profile", choices=("3000", "3100"), required=True)
    record_parser.add_argument("--decision", choices=tuple(CLI_TO_ACTION), required=True)
    record_parser.add_argument("--word")
    record_parser.add_argument("--affix")
    record_parser.add_argument("--root")
    record_parser.add_argument("--parts", nargs="+")
    record_parser.add_argument("--expansion")
    record_parser.add_argument("--context")
    record_parser.add_argument("--material-hash")
    record_parser.add_argument("--pattern-id")
    record_parser.add_argument("--reason")
    record_parser.set_defaults(func=record)

    revoke_parser = subparsers.add_parser("revoke", help="Append a revocation event")
    revoke_parser.add_argument("event_id")
    revoke_parser.add_argument("--reason")
    revoke_parser.set_defaults(func=revoke)

    list_parser = subparsers.add_parser("list", help="Show effective state or full history")
    list_parser.add_argument("--history", action="store_true")
    list_parser.set_defaults(func=list_events)
    return parser.parse_args(argv)


def main(argv=None):
    args = parse_args(argv)
    args.func(args)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
