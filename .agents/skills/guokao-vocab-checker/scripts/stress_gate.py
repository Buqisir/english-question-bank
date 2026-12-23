"""Append-only freeze, exposure, and outcome ledger for sealed stress batches."""

from __future__ import annotations

import argparse
import hashlib
import json
import uuid
from datetime import datetime, timezone
from pathlib import Path


ROOT = Path(__file__).resolve().parent.parent
DEFAULT_EVENTS = ROOT / "reports" / "stress-gate-events.jsonl"
LEGACY_GROUPS = {"blind1", "blind2", "reserve"}
V2_GROUPS = {"reserve2", "reserve3"}
GROUPS = LEGACY_GROUPS | V2_GROUPS
GOLD_GROUPS = {"reserve2", "blind2", "reserve3"}
ACTIONS = {"gold_freeze", "expose", "pass", "burn"}
OPERATIONAL_ACTIONS = {"expose", "pass", "burn"}
LABEL_KINDS = {
    "unexplained_oov", "annotated_oov", "definition_method", "guessing_target",
}


def read_events(path: Path = DEFAULT_EVENTS) -> list[dict]:
    if not path.exists():
        return []
    events = []
    for line_no, line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
        if not line.strip():
            continue
        event = json.loads(line)
        if event.get("action") not in ACTIONS or event.get("group") not in GROUPS:
            raise ValueError(f"Invalid stress gate event at line {line_no}")
        if event.get("action") == "gold_freeze":
            if event.get("group") not in GOLD_GROUPS:
                raise ValueError(f"Invalid gold_freeze group at line {line_no}")
            required = {
                "labels_sha256", "assignments_sha256", "group_assignments_sha256",
            }
            if not required <= set(event):
                raise ValueError(f"Incomplete gold_freeze event at line {line_no}")
        elif event["group"] in {"reserve", "reserve2", "reserve3"}:
            allowed_replacements = {
                "reserve": {"blind1", "blind2"},
                "reserve2": {"blind1"},
                "reserve3": {"blind1", "blind2"},
            }[event["group"]]
            if event.get("replacement_for") not in allowed_replacements:
                raise ValueError(
                    f"{event['group']} event lacks replacement_for at line {line_no}"
                )
        events.append(event)
    return events


def _group_events(
    events: list[dict], group: str, replacement_for: str | None = None,
) -> list[dict]:
    return [
        event for event in events
        if event["group"] == group
        and (
            replacement_for is None
            or event.get("replacement_for") == replacement_for
        )
    ]


def _operational_group_events(
    events: list[dict], group: str, replacement_for: str | None = None,
) -> list[dict]:
    return [
        event for event in _group_events(events, group, replacement_for)
        if event["action"] in OPERATIONAL_ACTIONS
    ]


def _stage_terminal_events(stage: str, events: list[dict]) -> list[dict]:
    replacements = {"reserve", "reserve2", "reserve3"}
    return [
        event for event in events
        if event.get("action") in {"pass", "burn"}
        and (
            event.get("group") == stage
            or (
                event.get("group") in replacements
                and event.get("replacement_for") == stage
            )
        )
    ]


def _stage_passed(stage: str, events: list[dict]) -> bool:
    terminal = _stage_terminal_events(stage, events)
    return bool(terminal and terminal[-1]["action"] == "pass")


def _pending_burn(events: list[dict]) -> str | None:
    for stage in ("blind1", "blind2"):
        direct = _operational_group_events(events, stage)
        replacement = _operational_group_events(events, "reserve", stage)
        if direct and direct[-1]["action"] == "burn" and not replacement:
            return stage
    return None


def _require_gold_freeze(
    group: str,
    events: list[dict],
    assignments_sha256: str | None,
) -> None:
    freezes = [
        event for event in _group_events(events, group)
        if event["action"] == "gold_freeze"
    ]
    if not freezes:
        raise ValueError(f"{group} requires gold_freeze before exposure")
    if not assignments_sha256:
        raise ValueError("gold_freeze validation requires assignments_sha256")
    if freezes[-1].get("assignments_sha256") != assignments_sha256:
        raise ValueError(f"{group} gold assignment hash mismatch")


def unlock_context(
    group: str,
    events: list[dict],
    *,
    require_gold_freeze: bool = False,
    assignments_sha256: str | None = None,
) -> dict:
    if require_gold_freeze:
        _require_gold_freeze(group, events, assignments_sha256)
    if group == "blind1":
        if _operational_group_events(events, "blind1"):
            raise ValueError(
                "blind1 has already been exposed; use regression evidence instead"
            )
        return {"reason": "first sealed batch", "replacement_for": None}
    if group == "blind2":
        if not _stage_passed("blind1", events):
            raise ValueError("blind1 must pass before blind2 can unlock")
        if _operational_group_events(events, "blind2"):
            raise ValueError(
                "blind2 has already been exposed; use regression evidence instead"
            )
        return {"reason": "blind1 passed", "replacement_for": None}
    if group == "reserve":
        replacement_for = _pending_burn(events)
        if not replacement_for:
            raise ValueError("reserve requires a burned blind batch")
        if _operational_group_events(events, "reserve"):
            raise ValueError("reserve has already been exposed and cannot be reused")
        return {
            "reason": "blind batch burned",
            "replacement_for": replacement_for,
        }
    if group == "reserve2":
        if _operational_group_events(events, "reserve2"):
            raise ValueError("reserve2 has already been exposed and cannot be reused")
        legacy_reserve = _operational_group_events(events, "reserve", "blind1")
        if not legacy_reserve or legacy_reserve[-1]["action"] != "burn":
            raise ValueError(
                "reserve2 requires the legacy blind1 and reserve attempts to be burned"
            )
        return {
            "reason": "second-round replacement for failed first stage",
            "replacement_for": "blind1",
        }
    if group == "reserve3":
        if _operational_group_events(events, "reserve3"):
            raise ValueError("reserve3 has already been exposed and cannot be reused")
        reserve2 = _operational_group_events(events, "reserve2", "blind1")
        if reserve2 and reserve2[-1]["action"] == "burn":
            return {
                "reason": "reserve2 burned",
                "replacement_for": "blind1",
            }
        blind2 = _operational_group_events(events, "blind2")
        if _stage_passed("blind1", events) and blind2 and blind2[-1]["action"] == "burn":
            return {
                "reason": "blind2 burned",
                "replacement_for": "blind2",
            }
        raise ValueError(
            "reserve3 requires reserve2 or blind2 to be burned and cannot be used early"
        )
    raise ValueError(f"Group is not sealed: {group}")


def unlock_reason(group: str, events: list[dict]) -> str:
    return unlock_context(group, events)["reason"]


def is_burned(group: str, events: list[dict]) -> bool:
    """Return whether a once-sealed group is now eligible for regression use."""
    if group not in GROUPS:
        return False
    history = _operational_group_events(events, group)
    return bool(history and history[-1]["action"] == "burn")


def _assignment_identity(item: dict) -> tuple[str, str, str, str]:
    return (
        str(item.get("group") or ""),
        str(item.get("paper_id") or ""),
        str(item.get("group_id") or ""),
        str(item.get("passage") or ""),
    )


def _canonical_group_assignment_hash(items: list[dict]) -> str:
    identities = sorted(_assignment_identity(item) for item in items)
    payload = json.dumps(
        identities, ensure_ascii=False, separators=(",", ":"),
    ).encode("utf-8")
    return hashlib.sha256(payload).hexdigest()


def record_gold_freeze(
    *,
    group: str,
    labels: Path,
    assignments: Path,
    path: Path = DEFAULT_EVENTS,
) -> dict:
    if group not in GOLD_GROUPS:
        raise ValueError("gold_freeze is only available for v2 gold batches")
    events = read_events(path)
    if _operational_group_events(events, group):
        raise ValueError(f"{group} has already been exposed")
    if any(
        event["action"] == "gold_freeze"
        for event in _group_events(events, group)
    ):
        raise ValueError(f"{group} gold labels are already frozen")
    assignment_payload = json.loads(assignments.read_text(encoding="utf-8"))
    assignment_items = [
        item for item in (
            assignment_payload.get("assignments", [])
            + assignment_payload.get("replacement_assignments", [])
        )
        if item.get("group") == group
    ]
    label_payload = json.loads(labels.read_text(encoding="utf-8"))
    label_items = [
        item for item in label_payload.get("assignments", [])
        if item.get("group") == group
    ]
    if len(assignment_items) != 6 or len(label_items) != 6:
        raise ValueError(f"{group} gold_freeze requires exactly six assignments")
    assignment_identities = {_assignment_identity(item) for item in assignment_items}
    label_identities = {_assignment_identity(item) for item in label_items}
    if assignment_identities != label_identities:
        raise ValueError(f"{group} label assignments do not match the fixed manifest")
    for item in label_items:
        if item.get("status") != "complete":
            raise ValueError(f"{group} labels must all have status complete")
        item_labels = item.get("labels") or {}
        if set(item_labels) != LABEL_KINDS:
            raise ValueError(f"{group} labels must contain the four fixed classes")
        for kind, words in item_labels.items():
            if not isinstance(words, list) or not all(
                isinstance(word, str) and word.strip() for word in words
            ):
                raise ValueError(f"{group} {kind} labels must be non-empty strings")
            normalized = [word.strip().casefold() for word in words]
            if len(normalized) != len(set(normalized)):
                raise ValueError(f"{group} {kind} labels contain duplicates")
    event = {
        "id": uuid.uuid4().hex[:12],
        "timestamp": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "group": group,
        "action": "gold_freeze",
        "labels_artifact": labels.name,
        "labels_sha256": hashlib.sha256(labels.read_bytes()).hexdigest(),
        "assignments_artifact": assignments.name,
        "assignments_sha256": hashlib.sha256(assignments.read_bytes()).hexdigest(),
        "group_assignments_sha256": _canonical_group_assignment_hash(
            assignment_items
        ),
    }
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("a", encoding="utf-8") as stream:
        stream.write(json.dumps(event, ensure_ascii=False, sort_keys=True) + "\n")
    return event


def record_event(
    *,
    group: str,
    action: str,
    artifact: Path,
    reason: str,
    path: Path = DEFAULT_EVENTS,
    replacement_for: str | None = None,
    require_gold_freeze: bool = False,
    assignments_sha256: str | None = None,
) -> dict:
    if group not in GROUPS or action not in OPERATIONAL_ACTIONS:
        raise ValueError("Unsupported stress gate group or action")
    events = read_events(path)
    if action == "expose":
        context = unlock_context(
            group,
            events,
            require_gold_freeze=require_gold_freeze,
            assignments_sha256=assignments_sha256,
        )
        expected_replacement = context["replacement_for"]
        if group in {"reserve", "reserve2", "reserve3"} and replacement_for != expected_replacement:
            raise ValueError(
                f"{group} exposure must replace {expected_replacement}"
            )
        replacement_for = expected_replacement
    else:
        history = _operational_group_events(events, group, replacement_for)
        if not history or history[-1]["action"] != "expose":
            raise ValueError(f"{group} must have one open exposure before {action}")
    artifact_bytes = artifact.read_bytes()
    event = {
        "id": uuid.uuid4().hex[:12],
        "timestamp": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "group": group,
        "action": action,
        "artifact": artifact.name,
        "artifact_sha256": hashlib.sha256(artifact_bytes).hexdigest(),
        "reason": reason[:240],
    }
    if replacement_for:
        event["replacement_for"] = replacement_for
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("a", encoding="utf-8") as stream:
        stream.write(json.dumps(event, ensure_ascii=False, sort_keys=True) + "\n")
    return event


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    subparsers = parser.add_subparsers(dest="command", required=True)
    show = subparsers.add_parser("show")
    show.add_argument("--events", type=Path, default=DEFAULT_EVENTS)
    freeze = subparsers.add_parser("freeze")
    freeze.add_argument("--group", choices=tuple(sorted(GOLD_GROUPS)), required=True)
    freeze.add_argument("--labels", type=Path, required=True)
    freeze.add_argument("--assignments", type=Path, required=True)
    freeze.add_argument("--events", type=Path, default=DEFAULT_EVENTS)
    record = subparsers.add_parser("record")
    record.add_argument("--group", choices=tuple(sorted(GROUPS)), required=True)
    record.add_argument(
        "--action", choices=tuple(sorted(OPERATIONAL_ACTIONS)), required=True,
    )
    record.add_argument("--artifact", type=Path, required=True)
    record.add_argument("--reason", required=True)
    record.add_argument("--replacement-for", choices=("blind1", "blind2"))
    record.add_argument("--events", type=Path, default=DEFAULT_EVENTS)
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    if args.command == "show":
        payload = read_events(args.events)
    elif args.command == "freeze":
        payload = record_gold_freeze(
            group=args.group,
            labels=args.labels,
            assignments=args.assignments,
            path=args.events,
        )
    else:
        payload = record_event(
            group=args.group,
            action=args.action,
            artifact=args.artifact,
            reason=args.reason,
            path=args.events,
            replacement_for=args.replacement_for,
        )
    print(json.dumps(payload, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
