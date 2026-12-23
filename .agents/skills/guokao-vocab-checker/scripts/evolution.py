"""Teacher-gated evolution ledger for the Gaokao vocabulary checker.

The official 3000/3100 profiles are immutable inputs. This module stores only
review decisions layered on top of them. Events are append-only so every rule
can be audited and revoked without rewriting history.
"""

from __future__ import annotations

import hashlib
import json
import re
import unicodedata
import uuid
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Iterable


ROOT = Path(__file__).resolve().parent.parent
DEFAULT_EVENTS = ROOT / "data" / "evolution_events.jsonl"
PATTERN_PROMOTION_APPROVALS = 3

DERIVATION_ACTIONS = {"approve_derived", "reject_derived"}
COMPOUND_ACTIONS = {"approve_compound", "reject_compound"}
ABBREVIATION_ACTIONS = {"approve_abbreviation", "reject_abbreviation"}
PREFIX_ACTIONS = {"approve_prefix", "reject_prefix"}
LEXICAL_ACTIONS = DERIVATION_ACTIONS | COMPOUND_ACTIONS | ABBREVIATION_ACTIONS
CONTEXT_ACTIONS = {"approve_context", "reject_context"}
RULE_ACTIONS = PREFIX_ACTIONS
DECISION_ACTIONS = LEXICAL_ACTIONS | CONTEXT_ACTIONS | RULE_ACTIONS


def normalize_text(value: str) -> str:
    value = unicodedata.normalize("NFKC", value)
    value = value.replace("’", "'").replace("‘", "'")
    return re.sub(r"\s+", " ", value.strip()).casefold()


def normalize_surface(value: str) -> str:
    """Normalize typography while preserving case for acronym decisions."""
    value = unicodedata.normalize("NFKC", value)
    value = value.replace("’", "'").replace("‘", "'")
    return re.sub(r"\s+", " ", value.strip())


def context_hash(context: str) -> str:
    return hashlib.sha256(normalize_text(context).encode("utf-8")).hexdigest()


def context_excerpt(context: str, word: str, radius: int = 12) -> str:
    """Keep only a short audit excerpt, never the full source passage."""
    tokens = re.findall(r"[^\W\d_]+(?:['’-][^\W\d_]+)*|[^\s]", context, re.UNICODE)
    low = normalize_text(word)
    hit = next((i for i, token in enumerate(tokens) if normalize_text(token) == low), None)
    if hit is None:
        return " ".join(tokens[: radius * 2])[:240]
    start = max(0, hit - radius)
    end = min(len(tokens), hit + radius + 1)
    return " ".join(tokens[start:end])[:240]


def read_events(path: Path | str = DEFAULT_EVENTS) -> list[dict]:
    path = Path(path)
    if not path.exists():
        return []
    events = []
    for line_no, line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
        if not line.strip():
            continue
        try:
            event = json.loads(line)
        except json.JSONDecodeError as exc:
            raise ValueError(f"Invalid evolution event at {path}:{line_no}: {exc}") from exc
        if not isinstance(event, dict) or not event.get("id") or not event.get("action"):
            raise ValueError(f"Invalid evolution event at {path}:{line_no}")
        events.append(event)
    return events


def append_event(event: dict, path: Path | str = DEFAULT_EVENTS) -> dict:
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    payload = dict(event)
    payload.setdefault("id", uuid.uuid4().hex[:12])
    payload.setdefault("timestamp", datetime.now(timezone.utc).isoformat(timespec="seconds"))
    with path.open("a", encoding="utf-8") as stream:
        stream.write(json.dumps(payload, ensure_ascii=False, sort_keys=True) + "\n")
    return payload


def make_decision_event(
    *,
    action: str,
    profile: str,
    word: str | None = None,
    affix: str | None = None,
    root: str | None = None,
    parts: list[str] | None = None,
    expansion: str | None = None,
    context: str | None = None,
    material_hash: str | None = None,
    pattern_id: str | None = None,
    reason: str | None = None,
) -> dict:
    if action not in DECISION_ACTIONS:
        raise ValueError(f"Unsupported decision action: {action}")
    if profile not in {"3000", "3100"}:
        raise ValueError(f"Unsupported profile: {profile}")
    event = {"action": action, "profile": profile}
    if action not in PREFIX_ACTIONS:
        if not word:
            raise ValueError(f"{action} requires a word")
        event["word"] = normalize_text(word)
    if action in PREFIX_ACTIONS:
        normalized_affix = normalize_text(affix or "").removesuffix("-")
        if not re.fullmatch(r"[a-z]{2,12}", normalized_affix):
            raise ValueError(f"{action} requires a 2-12 letter prefix")
        event["affix"] = normalized_affix
        event["relation_kind"] = "productive_prefix"
    if action in DERIVATION_ACTIONS:
        if not root:
            raise ValueError(f"{action} requires a curriculum root")
        event["root"] = normalize_text(root)
        event["relation_kind"] = "derived"
    if action in COMPOUND_ACTIONS:
        normalized_parts = [normalize_text(part) for part in (parts or []) if normalize_text(part)]
        if len(normalized_parts) < 2:
            raise ValueError(f"{action} requires at least two compound parts")
        event["parts"] = normalized_parts
        event["relation_kind"] = "compound"
    if action in ABBREVIATION_ACTIONS:
        if not expansion or not normalize_text(expansion):
            raise ValueError(f"{action} requires an expansion")
        event["expansion"] = normalize_text(expansion)
        event["relation_kind"] = "abbreviation"
        raw_surface = normalize_surface(word or "")
        if any(character.isupper() for character in raw_surface):
            event["surface"] = raw_surface
    if action in CONTEXT_ACTIONS:
        if not context:
            raise ValueError(f"{action} requires the reviewed context")
        if not material_hash or not re.fullmatch(r"[0-9a-f]{64}", material_hash):
            raise ValueError(f"{action} requires a 64-character --material-hash from the checker JSON")
        event["context_hash"] = context_hash(context)
        event["material_hash"] = material_hash
        event["context_excerpt"] = context_excerpt(context, word)
        if pattern_id:
            event["pattern_id"] = pattern_id
    if reason:
        event["reason"] = reason.strip()[:240]
    return event


@dataclass
class EvolutionState:
    lexical: dict[tuple[str, str], dict] = field(default_factory=dict)
    prefixes: dict[tuple[str, str], dict] = field(default_factory=dict)
    contexts: dict[tuple[str, str, str], dict] = field(default_factory=dict)
    promoted_patterns: set[str] = field(default_factory=set)
    pattern_stats: dict[str, dict] = field(default_factory=dict)
    active_events: list[dict] = field(default_factory=list)

    def lexical_decision(
        self, profile: str, word: str, *, surface: str | None = None,
    ) -> dict | None:
        event = self.lexical.get((profile, normalize_text(word)))
        if not event:
            return None
        approved_surface = event.get("surface")
        if approved_surface and (
            surface is None or normalize_surface(surface) != approved_surface
        ):
            return None
        return event

    def context_decision(self, profile: str, word: str, context: str) -> dict | None:
        return self.contexts.get((profile, normalize_text(word), context_hash(context)))

    def approved_prefixes(self, profile: str) -> dict[str, dict]:
        return {
            affix: event
            for (event_profile, affix), event in self.prefixes.items()
            if event_profile == profile and event["action"] == "approve_prefix"
        }


def build_state(events: Iterable[dict]) -> EvolutionState:
    events = list(events)
    revoked = {event.get("target_id") for event in events if event.get("action") == "revoke"}
    active = [
        event for event in events
        if event.get("action") in DECISION_ACTIONS and event.get("id") not in revoked
    ]

    state = EvolutionState(active_events=active)
    for event in active:
        action = event["action"]
        profile = event.get("profile")
        if action in LEXICAL_ACTIONS:
            word = normalize_text(event.get("word", ""))
            state.lexical[(profile, word)] = event
        elif action in PREFIX_ACTIONS:
            affix = normalize_text(event.get("affix", "")).removesuffix("-")
            state.prefixes[(profile, affix)] = event
        elif action in CONTEXT_ACTIONS:
            word = normalize_text(event.get("word", ""))
            key = (profile, word, event.get("context_hash", ""))
            state.contexts[key] = event

    # Only the latest active decision for a context contributes to learning.
    stats: dict[str, dict[str, set]] = {}
    for event in state.contexts.values():
        pattern = event.get("pattern_id")
        if not pattern:
            continue
        bucket = stats.setdefault(pattern, {"approvals": set(), "rejections": set()})
        key = event.get("material_hash") or event.get("context_hash", "")
        if event["action"] == "approve_context":
            bucket["approvals"].add(key)
        else:
            bucket["rejections"].add(key)

    for pattern, bucket in stats.items():
        approved = len(bucket["approvals"])
        rejected = len(bucket["rejections"])
        state.pattern_stats[pattern] = {"approvals": approved, "rejections": rejected}
        if approved >= PATTERN_PROMOTION_APPROVALS and rejected == 0:
            state.promoted_patterns.add(pattern)
    return state


def load_state(path: Path | str = DEFAULT_EVENTS) -> EvolutionState:
    return build_state(read_events(path))
