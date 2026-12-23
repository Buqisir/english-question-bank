"""Run the script-screening stage against the Gaokao 3000/3100 profiles.

Default profile: 3000 (2017 edition, 2020 revision).
The skill runs both profiles for its default comparison report.

The checker is deliberately conservative: immutable curriculum data and
reviewed families may pass the script stage; string-derived prefix/compound
links are provisional OOV review candidates. Chinese glosses and explicit
in-context definitions can make an out-of-profile word compliant for that
material without turning it into a curriculum word. Every run still requires
the AI audit and teacher-decision stages described in SKILL.md.
"""

from __future__ import annotations

import argparse
import bisect
import hashlib
import json
import pickle
import platform
import re
import sqlite3
import sys
import time
import unicodedata
from collections import defaultdict
from functools import lru_cache
from pathlib import Path

from evolution import DEFAULT_EVENTS, EvolutionState, context_hash, load_state, normalize_text


ROOT = Path(__file__).resolve().parent.parent
ENGLISH_WORDS_SNAPSHOT = ROOT / "data" / "english_words_snapshot.txt"
SYSTEM_WORD_LISTS = (
    Path(Path.cwd().anchor, "usr", "share", "dict", "words"),
    Path(Path.cwd().anchor, "usr", "share", "dict", "web2"),
)
ADVISORY_HISTORY = ROOT / "data" / "ai_advisory_history.jsonl"
FAMILY_LINK_CORRECTIONS = ROOT / "data" / "family_link_corrections.json"
FORMATION_INDEX = ROOT / "data" / "formation_index.json"
PROFILE_CONFIG = {
    "3000": {
        "label": "3000·2017年版2020年修订",
        "library": ROOT / "data" / "word_families_3000.json",
        "source": "普通高中英语课程标准（2017年版2020年修订）附录2",
    },
    "3100": {
        "label": "3100·2017年版2025年修订",
        "library": ROOT / "data" / "word_families.json",
        "source": "普通高中英语课程标准（2017年版2025年修订）附录2",
    },
}

# Latin letters (including common accented forms such as café), not arbitrary
# Unicode letters; otherwise Chinese gloss text would be counted as English.
LATIN_LETTER = r"A-Za-zÀ-ÖØ-öø-ÿ"
WORD_SOURCE = (
    rf"(?:(?:[A-Za-z]\.){{2,}}|"
    rf"[{LATIN_LETTER}]+(?:['’-][{LATIN_LETTER}]+)*)"
)
WORD_RE = re.compile(WORD_SOURCE, re.UNICODE)
CN_RANGE = r"一-鿿"
CN_INLINE = re.compile(
    rf"({WORD_SOURCE}(?:[ \t]+{WORD_SOURCE}){{0,4}})"
    rf"[ \t]*[（(]\s*([^）)]*?[{CN_RANGE}][^）)]*?)\s*[）)]",
    re.UNICODE,
)
CN_GLOSS_LINE = re.compile(
    rf"(?m)^\s*(?:[*#①②③④⑤⑥⑦⑧⑨⑩]|\d+[.、])?\s*"
    rf"({WORD_SOURCE})(?:\s+[a-z]{{1,5}}\.)?\s*[:：—-]\s*"
    rf"([^\n]*[{CN_RANGE}][^\n]*)$",
    re.UNICODE,
)

CONTRACTIONS = {
    "n't", "'s", "'re", "'ve", "'ll", "'d", "'m",
    "don't", "doesn't", "didn't", "won't", "can't", "cannot", "couldn't",
    "shouldn't", "wouldn't", "mustn't", "needn't", "isn't", "aren't",
    "wasn't", "weren't", "haven't", "hasn't", "hadn't", "i'm", "i've",
    "i'll", "i'd", "you're", "you've", "you'll", "you'd", "we're", "we've",
    "we'll", "we'd", "they're", "they've", "they'll", "they'd", "it's",
    "that's", "there's", "here's", "what's", "who's", "he's", "she's", "he'd", "she'd",
    "let's", "o'clock", "who'd",
}

# Review-only short-form hints. They never change an official profile by
# themselves; a teacher can approve or reject the relation in the evolution
# ledger. ``app`` is official in the 3100 profile, so this hint only surfaces
# under profiles where the short form itself is absent but ``application`` is
# a curriculum word.
SHORTENING_HINTS = {
    "app": "application",
}
COMMON_ABBREVIATIONS = {
    "e.g.": "for example",
    "i.e.": "that is",
    "etc": "and so on",
    "vs": "versus",
    "vs.": "versus",
}
ABBREVIATION_STOP_WORDS = {"and", "of", "the", "for", "in", "on", "to"}
ACRONYM_IN_PARENS = re.compile(r"\(([A-Z][A-Z0-9]{1,9})\)")

# Classical combining forms are not ordinary standalone curriculum words. They
# therefore never receive blanket prefix/suffix treatment. A reviewed whole
# construction may, however, be surfaced to AI with its explicit segmentation.
REVIEWED_COMBINING_FORM_COMPOUNDS = {
    "photobiography": ("photo", "bio", "graphy"),
}
VETTED_SHORT_COMPOUND_COMPONENTS = {"up"}

# A vocabulary-guessing item intentionally presents a target that students must
# infer. The target keeps its lexical identity (often OOV), but it is excluded
# from over-standard alerts and future colouring because flagging the tested
# word would defeat the item itself.
QUOTED_GUESS_TARGET = (
    rf"[\u201c\u2018\"'](?P<quoted>{WORD_SOURCE}(?:[ \t]+{WORD_SOURCE}){{0,3}})"
    rf"[\u201d\u2019\"']"
)
BARE_GUESS_TARGET = rf"(?P<bare>{WORD_SOURCE})"
GUESS_TARGET = rf"(?:{QUOTED_GUESS_TARGET}|{BARE_GUESS_TARGET})"
GUESSING_QUESTION_PATTERNS = (
    re.compile(
        rf"\bwhich\s+is\s+closest\s+in\s+meaning\s+to\s+{GUESS_TARGET}"
        rf"[^?\n]{{0,80}}?\?",
        re.IGNORECASE,
    ),
    re.compile(
        rf"\bwhat\s+do(?:es)?\s+the\s+(?:underlined\s+)?(?:words?|phrases?)\s+{GUESS_TARGET}"
        rf"[^?\n]{{0,160}}?\s+(?:probably\s+)?mean\b[^?\n]{{0,80}}\?",
        re.IGNORECASE,
    ),
    re.compile(
        rf"\bwhat\s+is\s+the\s+meaning\s+of\s+the\s+(?:underlined\s+)?"
        rf"(?:word|phrase)\s+{GUESS_TARGET}[^?\n]{{0,80}}?\?",
        re.IGNORECASE,
    ),
    re.compile(
        rf"\bwhich[^?\n]{{0,100}}?closest\s+in\s+meaning\s+to\s+the\s+"
        rf"(?:underlined\s+)?(?:word|phrase)\s+{GUESS_TARGET}[^?\n]{{0,80}}?\?",
        re.IGNORECASE,
    ),
    re.compile(
        rf"\bthe\s+(?:underlined\s+)?(?:word|phrase)\s+{GUESS_TARGET}"
        rf"[^?\n]{{0,140}}?(?:probably\s+means|can\s+be\s+replaced\s+by|"
        rf"is\s+closest\s+in\s+meaning\s+to)[^?\n]*\?",
        re.IGNORECASE,
    ),
)

EXTRA_ALLOWED = set(
    """one two three four five six seven eight nine ten eleven twelve thirteen
    fourteen fifteen sixteen seventeen eighteen nineteen twenty thirty forty
    fifty sixty seventy eighty ninety hundred thousand million billion trillion
    first second third fourth fifth sixth seventh eighth ninth tenth eleventh
    twelfth thirteenth fourteenth fifteenth sixteenth seventeenth eighteenth
    nineteenth twentieth thirtieth fortieth fiftieth sixtieth seventieth
    eightieth ninetieth hundredth thousandth millionth""".split()
)

IRREGULAR_INFLECTIONS = {
    "am": "be", "are": "be", "is": "be", "was": "be", "were": "be",
    "been": "be", "being": "be", "has": "have", "had": "have", "ate": "eat",
    "does": "do", "did": "do", "done": "do", "went": "go", "gone": "go",
    "children": "child", "men": "man", "women": "woman", "feet": "foot",
    "teeth": "tooth", "mice": "mouse", "criteria": "criterion",
    "media": "medium", "better": "good", "best": "good", "worse": "bad",
    "worst": "bad",
}

# Productive modern English affixes for the strict formation router.
# FORMATION_PREFIXES covers the full modern prefix inventory; the shorter
# teacher-facing PREFIXES tuple stays for the legacy single-strip heuristics
# (derivation_stems, approved_prefix_derivation).
FORMATION_PREFIXES = {
    "un", "non", "in", "im", "il", "ir", "dis", "mis", "re", "pre", "post",
    "anti", "counter", "de", "sub", "super", "over", "under", "out", "inter",
    "multi", "semi", "mid", "fore", "co", "ex", "en", "em", "mini", "micro",
    "macro", "mega", "ultra", "extra", "hyper", "trans", "bi", "tri", "uni",
    "mono", "auto", "self", "neo", "pro", "retro", "up", "cross", "mal", "eco",
    "a",
}
FORMATION_SUFFIXES = {
    "able", "ible", "ability", "ibility", "er", "or", "ee", "eer", "ess",
    "ist", "ism", "ish", "less", "ly", "ally", "ness", "th", "y", "al",
    "ial", "ical", "ic", "ics", "ation", "ition", "ion", "tion", "sion",
    "ization", "isation", "ification", "ful", "ity", "ality", "ize", "ise",
    "ify", "fy", "ment", "ous", "ious", "age", "an", "ian", "ance", "ence",
    "ancy", "ency", "ant", "ent", "ary", "ory", "ative", "itive", "ive",
    "dom", "en", "ery", "ry", "ese", "esque", "ette", "hood", "let", "ling",
    "most", "ship", "ward", "wards", "wise", "ure", "cy", "some", "like",
    "ster", "ing", "ed", "istic", "ty", "ician", "itian", "ature",
}
INFLECTION_ENDINGS = {"", "s", "es", "ed", "d", "ing"}

PREFIXES = (
    "under", "inter", "super", "multi", "over", "anti", "semi", "non",
    "dis", "mis", "mal", "out", "pre", "sub", "un", "im", "in", "ir", "il", "re",
)

# Teacher-approved productive prefixes still need lexical-collision guards.
# These are attested words or proper names whose initial letters merely happen
# to look like ``mal-`` followed by an allowed word (for example malice/ice).
# They remain OOV or ordinary review items rather than receiving rule-based
# allowance. The mandatory AI audit catches future collisions not yet listed.
# The flat FORMATION_FALSE_PREFIX_SPLITS set is the router-side form: a word
# listed there can never use the string as a productive prefix boundary.
PREFIX_FALSE_SPLITS = {
    "mal": {
        "malate", "maldive", "maldives", "maldon", "malham", "malice",
        "malices", "mallender", "mallet", "mallets", "mallow", "mallows",
        "malmud", "malone", "malpass", "malthus", "maltier", "maltiest",
        "malton",
    },
}

# Coincidental prefix splits: re+X etc. where the word is monomorphemic, not
# prefix+word (delight != de+light, resent != re+sent). Extend as new
# collisions surface. Reason/date per entry: audit findings 2026-10-07.
FORMATION_FALSE_PREFIX_SPLITS = {
    "delight", "profound", "read", "ready", "real", "realize", "rely",
    "remain", "remark", "remove", "repeat", "reply", "report", "resent",
    "reside", "resign", "resort", "respect", "rest", "restore", "result",
    "retire", "return", "review", "reward", "rich", "rival", "room",
    "recent", "recess", "reduce", "refer", "refuse", "regard", "region",
    "regular", "reject", "relate", "relax", "religion", "render", "rent",
    "rescue", "reserve", "resident", "resist", "resolve", "restrict",
    "reveal", "revise",
} | {word for blocked in PREFIX_FALSE_SPLITS.values() for word in blocked}
DERIV_SUFFIXES = (
    "ization", "isation", "ational", "itional", "ousness", "iveness",
    "fulness", "ability", "ibility", "ableness", "ality", "icity", "ation",
    "ition", "ness", "ment", "tion", "sion", "ance", "ence", "able", "ible",
    "ious", "eous", "ical", "ial", "ous", "ive", "ful", "less", "ism",
    "ist", "ian", "ant", "ent", "ary", "ory", "ize", "ise", "ify", "age",
    "ship", "hood", "dom", "ish", "ee", "en", "al", "ic", "or", "er", "y",
)

# A reviewed-family bridge is intentionally narrower than the general
# derivation heuristic.  It only joins one transparent operation to a member
# already present in the explicit family library, and still produces a teacher
# review candidate rather than an automatic allowance.
FAMILY_BRIDGE_SUFFIXES = (
    "ly", "ness", "less", "ful", "ship", "hood", "ism", "ist",
)

ALLOWED_STATUSES = {
    "curriculum", "explicit_family", "supplement", "inflection", "contraction",
    "evolved_allowed", "approved_derivation", "structural_compound_allowed",
    "formation_allowed",
}

SYNTACTIC_HYPHEN_PARTS = {
    "a", "an", "the", "and", "or", "to", "of", "for", "from", "with",
    "as", "is", "it", "not", "so", "there",
}
UNTRUSTED_STRUCTURAL_COMPONENTS = {"centric"}


# ---------------------------------------------------------------- formation
# Strict word-formation router (Owner policy, 2026-10-07). A word is NOT
# out-of-syllabus when it can be built step by step from known words via
# 词缀法/合成法/缩略法. Known words = the profile's curriculum list, printed
# parenthetical variants, every token of the official country table, and
# their reliable inflections. The review tables below are reviewed data:
# every entry carries its reason and ruling date in the comment.

MAX_FORMATION_DEPTH = 4
MIN_COMPOUND_PART = 3
FORMATION_VOWELS = set("aeiou")

# Pairs the owner explicitly confirmed as real derivation or compounding
# where the loaded sources have no curated attestation. Ruling 2026-10-07:
# nation~native, produce~product, unit~unite, desperate~despair share a
# bound root with connected meaning; fulfil = full+fill; smartphone =
# smart+phone; sauce~saucer, inlaid~inlay, spite~despite, portable~port,
# inlay~lay are owner-blessed reverse/stem links; olympic~olympics is the
# 2026-10-07 owner ruling "Olympic 算，直接放行" — the curriculum proper
# name Olympics covers its adjective Olympic on both profiles.
FORMATION_OWNER_APPROVED = {
    frozenset(pair) for pair in [
        ("nation", "native"), ("produce", "product"), ("unit", "unite"),
        ("desperate", "despair"), ("full", "fulfil"), ("fill", "fulfil"),
        ("full", "fulfill"), ("fill", "fulfill"), ("smart", "smartphone"),
        ("phone", "smartphone"), ("sauce", "saucer"), ("inlaid", "inlay"),
        ("spite", "despite"), ("portable", "port"), ("inlay", "lay"),
        ("olympic", "olympics"),
    ]
}

# Meaning splits: pairs whose apparent link must never auto-allow. Groups:
# (a) curated sources still wrongly link them (WFF groups fly~flight,
# nightmare~overnight, kid~kidnap, plumb~plumber, stationer~stationery);
# (b) MorphyNet inflectional homograph collisions ('forestal' the
# forest-adjective mislemmatized as the base of forestall* forms);
# (c) explicit owner rulings 2026-10-07 — meaning no longer connected
# (status~statue, corn~corner, station~stationery), vowel change without
# an affix (flee~fly, flee~flight), or coincidental splits (carpet~car,
# walnut~wall, tier~tie, delight~de, profound~pro, diesel~die,
# dieseldom~seldom, pulsing~pull, mom~momism, ev~eve, forestall~forest,
# station~stationer).
FORMATION_MEANING_SPLIT = {
    frozenset(pair) for pair in [
        ("fly", "flight"), ("nightmare", "overnight"), ("kid", "kidnap"),
        ("plumb", "plumber"), ("stationer", "stationery"),
        ("station", "stationery"),
        ("forestal", "forestalling"), ("forestal", "forestalled"),
        ("forestal", "forestalls"), ("forestal", "forestallment"),
        ("status", "statue"), ("corn", "corner"),
        ("flee", "fly"), ("flee", "flight"),
        ("carpet", "car"), ("walnut", "wall"), ("tier", "tie"),
        ("delight", "de"), ("profound", "pro"), ("diesel", "die"),
        ("dieseldom", "seldom"), ("pulsing", "pull"), ("mom", "momism"),
        ("ev", "eve"), ("forestall", "forest"), ("station", "stationer"),
    ]
}

# Coincidental base+base closed splits (attested-or-not): a word or part
# pair listed here can never be the compound step — carpet is not car+pet,
# union is not uni+on. Reason/date per group: audit rejections and a hand
# sweep of 'X+age/et/son/et'-style traps, 2026-10-07; forestall/install/
# distal are forest+all-type coincidental readings of real prefixed words.
FORMATION_COMPOUND_FALSE = {
    "carpet", "walnut", "dieseldom", "bargain", "legend", "manage",
    "hostage", "damage", "message", "season", "hamper", "bonnet",
    "mustard", "cabinet", "planet", "target", "magnet", "market",
    "violet", "toilet", "wallet", "puppet", "closet", "moment",
    "pigment", "garment", "basement", "shipment", "movement",
    "parlour", "cancel", "channel", "colonel", "person", "prison",
    "reason", "lesson", "poison", "arson", "melon", "salon", "union",
    "onion", "fashion", "cushion", "ribbon", "carbon", "bacon",
    "summon", "lemon", "demon", "sermon", "common", "salmon",
    "forestall", "install", "distal",
}

# Standalone -er/-est nouns that are their own dictionary entries, not the
# comparative of anything (tier <- tie was explicitly rejected). These can
# never take the comparative auto path.
FORMATION_CMPR_FALSE = {
    "tier", "tiers", "banner", "butter", "carpenter", "corner", "cylinder",
    "danger", "dinner", "disaster", "elder", "fever", "foster", "ginger",
    "hamper", "hunger", "leather", "letter", "liver", "lobster", "manner",
    "master", "matter", "member", "minister", "monster", "murder",
    "mystery", "officer", "order", "paper", "pepper", "poster", "powder",
    "proper", "quarter", "register", "remember", "river", "rubber",
    "shelter", "silver", "sister", "slipper", "spider", "summer", "supper",
    "sweater", "temper", "thunder", "timber", "veteran", "water",
    "weather", "western", "whisper", "winter", "wonder",
}

# The -ll -> -l reduction inside closed spellings (fulfil = ful-+fil- =
# full+fill, skilful, wilful) is trusted only for the closed classical set:
# a free -ll restore would licence diesel = die+sel(l).
FORMATION_LL_REDUCIBLE = {"full", "fill", "all", "skill", "will"}

# Root spelling equivalences: letter-level substitutions inside a bound
# root from Latin/French spelling change (duce~duct, ceive~cept). Equality
# of the consonant skeleton already covers sper~spair; these pairs do not
# share one. Reviewed 2026-10-07.
FORMATION_ROOT_VARIANT_PAIRS = {
    frozenset(pair) for pair in [
        ("duce", "duct"), ("ceive", "cept"), ("scribe", "script"),
        ("mit", "miss"), ("tend", "tens"), ("sume", "sumpt"),
        ("vad", "vas"), ("cede", "cess"), ("ceed", "cess"),
        ("volve", "volut"), ("voke", "voc"), ("quire", "quest"),
        ("clare", "clar"), ("tain", "tent"), ("pend", "pens"),
        ("plic", "ply"), ("clude", "clus"), ("fide", "fid"),
        ("sper", "spir"), ("pos", "pone"), ("dict", "dit"),
        ("fac", "fic"), ("grate", "gres"), ("lude", "lus"),
        ("rupt", "rupt"), ("tract", "trai"), ("stru", "struct"),
        ("merge", "mers"), ("vide", "vis"), ("ced", "cess"),
    ]
}

# Productive suffix-alternation families: replacing tail A by tail B on the
# same stem (>=3 chars) is a 词缀法 step — explain/explanation,
# confident/confidence, evolve/evolution. Used only when a source already
# claims the pair is related, so a coincidental tail match cannot license
# anything. Reviewed 2026-10-07.
FORMATION_ALTERNATION_TAILS: dict[str, set[tuple[str, str]]] = {
    "ent_ence": {
        ("ent", "ence"), ("ent", "ency"), ("ant", "ance"), ("ant", "ancy"),
        ("ence", "ency"), ("ance", "ancy"), ("ent", "ant"),
    },
    "ate_acy": {
        ("ate", "acy"), ("ate", "ation"), ("ate", "ator"), ("ate", "ature"),
        ("ate", "atory"), ("acy", "ation"), ("acy", "ator"), ("acy", "ature"),
        ("ation", "ator"), ("ation", "atory"), ("ator", "atory"),
    },
    "ous_osity": {("ous", "osity"), ("ous", "ious"), ("ous", "ousness")},
    "ive_ion": {
        ("ive", "ion"), ("ive", "ory"), ("ive", "ivity"), ("ion", "ory"),
        ("tive", "tion"), ("sive", "sion"),
    },
    "ble_bility": {
        ("ble", "bility"), ("able", "ability"), ("ible", "ibility"),
    },
    "ceive_ception": {
        ("ceive", "cept"), ("ceive", "ception"), ("ceive", "ceptive"),
        ("cept", "ception"),
    },
    "ify_ification": {
        ("ify", "ification"), ("ify", "ifier"), ("ify", "ific"),
        ("ify", "ifiable"),
    },
    "ize_ization": {
        ("ize", "ization"), ("ise", "isation"), ("ize", "ise"),
    },
    "ce_tial": {
        ("ce", "tial"), ("ce", "cial"), ("nce", "ntial"), ("nce", "ncial"),
    },
    "f_ve": {("f", "ve"), ("fe", "ve")},
    "ain_anation": {("ain", "anation"), ("ain", "enance")},
    "de_sion": {("de", "sion"), ("de", "sive"), ("de", "sory")},
    "ve_lution": {
        ("ve", "lution"), ("ve", "ution"), ("ve", "lutory"), ("ve", "utory"),
    },
    "ic_ical": {("ic", "ical"), ("ic", "ically"), ("ical", "ically")},
    "ic_ate": {
        ("ic", "ate"), ("ic", "ation"), ("ic", "ator"), ("ic", "ature"),
    },
    "y_ien": {("y", "ian"), ("y", "ien")},
    "ber_erous": {("ber", "erous"), ("mber", "merous")},
    "ue_uit": {("ue", "uit"), ("ue", "uitous"), ("ue", "uity"), ("ue", "uitry")},
    "ion_ious": {
        ("ion", "ious"), ("tion", "tious"), ("sion", "sious"), ("ion", "eous"),
    },
    "le_ility": {("le", "ility"), ("le", "ilment")},
    "ique_ician": {("ique", "ician"), ("ique", "ical"), ("ique", "ic")},
    # Archaic genitive tail -st (whilst<-while, amidst<-amid); source-gated
    # so it cannot pair random words.
    "e_st": {("e", "st"), ("n", "nst")},
}


def word_key(value: str) -> str:
    value = unicodedata.normalize("NFKC", value)
    value = value.replace("’", "'").replace("‘", "'")
    return re.sub(r"\s+", " ", value.strip()).casefold()


def normalize_analysis_text(text: str) -> str:
    """Normalize layout damage before token offsets and lexical analysis."""
    text = unicodedata.normalize("NFKC", text)
    text = re.sub(
        rf"(?<=[{LATIN_LETTER}])-[ \t]*\r?\n[ \t]*(?=[{LATIN_LETTER}])",
        "-",
        text,
    )
    # A horizontal gap after the final hyphen is accepted only when earlier
    # visible hyphens already prove a multi-part compound. A lone ``word- next``
    # is often an ASCII dash between clauses, not a broken compound.
    text = re.sub(
        rf"\b([{LATIN_LETTER}]+(?:-[{LATIN_LETTER}]+)+)-[ \t]+"
        rf"(?=[{LATIN_LETTER}])",
        r"\1-",
        text,
    )
    # A layout line break may split the subject from an explicit defining
    # verb. Join only this narrow pattern; preserving other line boundaries is
    # important for linked Chinese glosses and question/option structure.
    text = re.sub(
        rf"(?<=[{LATIN_LETTER}])[ \t]*\r?\n[ \t]*"
        rf"(?=(?:means|refers\s+to|is\s+defined\s+as)\b)",
        " ",
        text,
        flags=re.IGNORECASE,
    )
    # ``17th-century`` is a numeric modifier plus ``century``; the ordinal
    # suffix is not an English word or a compound component.
    return re.sub(
        rf"(?<=\d)(?:st|nd|rd|th)-(?=[{LATIN_LETTER}])",
        " ",
        text,
        flags=re.IGNORECASE,
    )


def entry_aliases(value: str) -> set[str]:
    value = unicodedata.normalize("NFKC", value).replace("’", "'").replace("‘", "'")
    aliases = {word_key(value)}
    if "/" in value or " " in value or "(" in value:
        aliases.update(word_key(token) for token in WORD_RE.findall(value))
    return {alias for alias in aliases if alias}


def _category(member: dict, family: dict) -> str:
    if member.get("in_curriculum"):
        return "curriculum"
    if member.get("src") == "supplement" or family.get("status") == "supplement":
        return "supplement"
    return "explicit_family"


def load_library(profile: str = "3000") -> dict:
    if profile not in PROFILE_CONFIG:
        raise ValueError(f"Unsupported profile: {profile}")
    config = PROFILE_CONFIG[profile]
    data = json.loads(Path(config["library"]).read_text(encoding="utf-8"))
    corrections = json.loads(FAMILY_LINK_CORRECTIONS.read_text(encoding="utf-8"))["entries"]
    link_corrections = {
        (item["word"], item["previous_head"], item["previous_source"]): item
        for item in corrections if profile in item["profiles"]
    }
    priority = {"explicit_family": 1, "supplement": 2, "curriculum": 3}
    word_info = {}
    corrected_words = {}
    for family in data["families"]:
        for member in family["members"]:
            category = _category(member, family)
            info = {
                "category": category,
                "matched": word_key(member["word"]),
                "family_id": family["id"],
                "family_head": word_key(family["headword"]),
                "source": member.get("source") or member.get("src") or family.get("status"),
                "member_frequency": member.get("freq"),
                "member_derived_from": word_key(member.get("derived_from") or ""),
            }
            correction = link_corrections.get((info["matched"], info["family_head"], info["source"]))
            if category == "explicit_family" and correction:
                corrected_words[info["matched"]] = correction
                # Remove only this erroneous edge. Independent curriculum
                # members and other family entries are still loaded normally.
                if not correction.get("replacement_path"):
                    continue
                base = correction["replacement_path"][0]
                info = {
                    **info, "family_id": f"fam_{base}", "family_head": base,
                    "member_derived_from": base, "source": "verified-family-link-correction",
                    "relation_path": correction["replacement_path"],
                    "relation_sources": correction["sources"],
                }
            for alias in entry_aliases(member["word"]):
                current = word_info.get(alias)
                if current is None or priority[category] > priority[current["category"]]:
                    word_info[alias] = info
    for number in EXTRA_ALLOWED:
        if word_info.get(number, {}).get("category") == "curriculum":
            continue
        word_info[number] = {
            "category": "supplement", "matched": number, "family_id": None,
            "family_head": number, "source": "basic-number-fallback",
        }
    for word, info in list(word_info.items()):
        if info.get("source") == "verified-family-link-correction":
            anchor = word_info.get(info["family_head"], {})
            if anchor.get("category") not in {"curriculum", "supplement"}:
                raise ValueError(f"Family correction lacks an independent {profile} anchor: {word}")
    curriculum = {word for word, info in word_info.items() if info["category"] == "curriculum"}
    explicit_family = {
        word: info for word, info in word_info.items()
        if info["category"] == "explicit_family"
    }
    return {
        "profile": profile,
        "label": config["label"],
        "source": config["source"],
        "meta": data.get("meta", {}),
        "word_info": word_info,
        "curriculum": curriculum,
        "explicit_family": explicit_family,
        "family_link_corrections": corrected_words,
    }


def scan_annotations(text: str) -> dict[str, dict]:
    annotations = {}
    for match in CN_INLINE.finditer(text):
        chinese = match.group(2).strip()
        tokens = WORD_RE.findall(match.group(1))
        if tokens:
            # The regex deliberately captures a possible short phrase, but only
            # the token adjacent to the parentheses is safe to exempt. This
            # prevents a gloss on the final noun from silently exempting an OOV
            # modifier earlier in the phrase.
            annotations[word_key(tokens[-1])] = {
                "text": chinese,
                "kind": "inline_chinese",
                "annotated_phrase": " ".join(tokens),
            }
    for match in CN_GLOSS_LINE.finditer(text):
        annotations[word_key(match.group(1))] = {
            "text": match.group(2).strip(), "kind": "linked_chinese_gloss",
        }
    return annotations


def annotation_evidence(word: str, annotations: dict[str, dict]) -> dict | None:
    if word in annotations:
        return annotations[word]
    word_forms = {word} | inflection_candidates(word)
    matches = []
    for annotated_word in annotations:
        annotated_forms = {annotated_word} | inflection_candidates(annotated_word)
        if word_forms & annotated_forms:
            matches.append(annotated_word)
    if len(matches) != 1:
        return None
    annotated_word = matches[0]
    return {
        **annotations[annotated_word],
        "annotated_word": annotated_word,
        "inherited_via": "reliable_inflection",
    }


def inflection_candidates(word: str) -> set[str]:
    candidates = set()
    if word.endswith("'s") and len(word) > 2:
        possessive_base = word[:-2]
        candidates.add(possessive_base)
        if possessive_base in IRREGULAR_INFLECTIONS:
            candidates.add(IRREGULAR_INFLECTIONS[possessive_base])
    irregular = IRREGULAR_INFLECTIONS.get(word)
    if irregular:
        candidates.add(irregular)
    if word.endswith("ies") and len(word) > 4:
        candidates.add(word[:-3] + "y")
    if word.endswith("ves") and len(word) > 4:
        candidates.update({word[:-3] + "f", word[:-3] + "fe"})
    if word.endswith("es") and len(word) > 3:
        # Only these endings take an added -es. Blind stripping turns
        # ordinary -s plurals such as ones into the unrelated word on.
        if word[:-2].endswith(("s", "x", "z", "ch", "sh", "o")):
            candidates.add(word[:-2])
    if word.endswith("s") and not word.endswith("ss") and len(word) > 2:
        candidates.add(word[:-1])
    if word.endswith("ied") and len(word) > 4:
        candidates.add(word[:-3] + "y")
    if word.endswith("ed") and len(word) > 3:
        stem = word[:-2]
        candidates.update({stem, stem + "e", word[:-1]})
        if len(stem) > 2 and stem[-1] == stem[-2]:
            candidates.add(stem[:-1])
    if word.endswith("ing") and len(word) > 4:
        stem = word[:-3]
        candidates.update({stem, stem + "e"})
        if len(stem) > 2 and stem[-1] == stem[-2]:
            candidates.add(stem[:-1])
    return {candidate for candidate in candidates if len(candidate) >= 2}


def compound_part_inflection_candidates(word: str) -> set[str]:
    """Return conservative repairs for one component of a compound.

    General ``-er``/``-est`` stripping is useful for standalone morphology but
    creates destructive closed-compound splits such as ``sher + lock`` where
    ``sher`` is spuriously reduced to ``she``. Exact reviewed-family members
    still cover genuine comparative components such as ``higher``.
    """
    candidates = set()
    irregular = IRREGULAR_INFLECTIONS.get(word)
    if irregular:
        candidates.add(irregular)
    if word.endswith("'s") and len(word) > 2:
        candidates.add(word[:-2])
    if word.endswith("ies") and len(word) > 4:
        candidates.add(word[:-3] + "y")
    if word.endswith("ves") and len(word) > 4:
        candidates.update({word[:-3] + "f", word[:-3] + "fe"})
    if word.endswith("es") and len(word) > 3:
        # Only these endings take an added -es. Blind stripping turns
        # ordinary -s plurals such as ones into the unrelated word on.
        if word[:-2].endswith(("s", "x", "z", "ch", "sh", "o")):
            candidates.add(word[:-2])
    if word.endswith("s") and not word.endswith("ss") and len(word) > 2:
        candidates.add(word[:-1])
    if word.endswith("ied") and len(word) > 4:
        candidates.add(word[:-3] + "y")
    if word.endswith("ed") and len(word) > 3:
        stem = word[:-2]
        candidates.update({stem, stem + "e", word[:-1]})
        if len(stem) > 2 and stem[-1] == stem[-2]:
            candidates.add(stem[:-1])
    if word.endswith("ing") and len(word) > 4:
        stem = word[:-3]
        candidates.update({stem, stem + "e"})
        if len(stem) > 2 and stem[-1] == stem[-2]:
            candidates.add(stem[:-1])
    return {candidate for candidate in candidates if len(candidate) >= 2}


def compound_whole_inflection_candidates(word: str) -> set[str]:
    """Return only inflections that attach to the compound as a whole.

    Plural and possessive endings normally attach outside a compound
    (``wildfires``, ``headline's``). Participial endings in forms such as
    ``mind-blowing`` and ``self-described`` belong to one component, so they
    are deliberately left for ``_compound_part_evidence`` to reduce.
    """
    candidates = set()
    if word.endswith("'s") and len(word) > 2:
        candidates.add(word[:-2])
    if word.endswith("ies") and len(word) > 4:
        candidates.add(word[:-3] + "y")
    if word.endswith("ves") and len(word) > 4:
        candidates.update({word[:-3] + "f", word[:-3] + "fe"})
    if word.endswith("es") and len(word) > 3:
        # Only these endings take an added -es. Blind stripping turns
        # ordinary -s plurals such as ones into the unrelated word on.
        if word[:-2].endswith(("s", "x", "z", "ch", "sh", "o")):
            candidates.add(word[:-2])
    if word.endswith("s") and not word.endswith("ss") and len(word) > 2:
        candidates.add(word[:-1])
    return {candidate for candidate in candidates if len(candidate) >= 2}


def derivation_stems(word: str) -> list[tuple[str, str]]:
    candidates = []
    for prefix in PREFIXES:
        if word in PREFIX_FALSE_SPLITS.get(prefix, set()):
            continue
        if word.startswith(prefix) and len(word) - len(prefix) >= 3:
            candidates.append((word[len(prefix):], f"prefix:{prefix}"))
    for suffix in DERIV_SUFFIXES:
        if not word.endswith(suffix) or len(word) - len(suffix) < 3:
            continue
        stem = word[:-len(suffix)]
        bases = {stem, stem + "e"}
        if stem.endswith("i"):
            bases.add(stem[:-1] + "y")
        if len(stem) > 2 and stem[-1] == stem[-2]:
            bases.add(stem[:-1])
        for base in bases:
            candidates.append((base, f"suffix:{suffix}"))
    return candidates


def derivational_roots(word: str, curriculum: set[str], max_depth: int = 2) -> list[dict]:
    found = {}
    frontier = [(word, [])]
    visited = {word}
    for _depth in range(max_depth):
        next_frontier = []
        for current, chain in frontier:
            for candidate, operation in derivation_stems(current):
                if candidate in visited:
                    continue
                visited.add(candidate)
                new_chain = chain + [operation]
                possible_roots = {candidate} | inflection_candidates(candidate)
                matched_roots = possible_roots & curriculum
                for root in matched_roots:
                    root_chain = new_chain + (["inflection"] if root != candidate else [])
                    found[root] = root_chain
                if not matched_roots:
                    next_frontier.append((candidate, new_chain))
        frontier = next_frontier
    return [
        {"root": root, "chain": chain}
        for root, chain in sorted(found.items(), key=lambda item: (len(item[1]), len(item[0]), item[0]))
    ]


def family_bridge_derivational_roots(
    word: str,
    curriculum: set[str],
    explicit_family: dict[str, dict],
) -> list[dict]:
    """Return one-step, review-only roots from the explicit family library.

    The general affix search already handles curriculum roots.  This bridge
    recovers transparent next-step forms such as ``dis + closure`` and
    ``technical + ly`` without treating every library member as a recursively
    strippable root.
    """
    stems = []
    for prefix in PREFIXES:
        if word.startswith(prefix) and len(word) - len(prefix) >= 5:
            stems.append((word[len(prefix):], f"prefix:{prefix}"))
    for suffix in FAMILY_BRIDGE_SUFFIXES:
        minimum_root_length = 5 if suffix == "ly" else 4
        if not word.endswith(suffix) or len(word) - len(suffix) < minimum_root_length:
            continue
        stem = word[:-len(suffix)]
        bases = {stem, stem + "e"}
        if stem.endswith("i"):
            bases.add(stem[:-1] + "y")
        if len(stem) > 2 and stem[-1] == stem[-2]:
            bases.add(stem[:-1])
        stems.extend((base, f"suffix:{suffix}") for base in bases)

    found = {}
    for candidate, operation in stems:
        if candidate in curriculum:
            found[(candidate, "curriculum")] = {
                "root": candidate,
                "chain": [operation],
                "root_source": "curriculum",
            }
            continue
        info = explicit_family.get(candidate)
        if not info:
            continue
        found[(candidate, "explicit_family")] = {
            "root": candidate,
            "chain": [operation],
            "root_source": "explicit_family",
            "family_id": info.get("family_id"),
            "family_head": info.get("family_head"),
            "family_source": info.get("source"),
        }
    return sorted(
        found.values(),
        key=lambda item: (
            item["root_source"] != "curriculum",
            len(item["chain"]),
            len(item["root"]),
            item["root"],
        ),
    )


def approved_prefix_derivation(
    word: str,
    library: dict,
    evolution: EvolutionState,
) -> dict | None:
    """Apply a teacher-approved productive prefix to an allowed base.

    This is deliberately one operation: the prefix may attach to an exact
    allowed base or to one of its reliable inflections. More speculative
    multi-affix chains remain ordinary D candidates for the AI/teacher loop.
    Every hit retains the approving event so the AI audit can challenge lexical
    collisions instead of treating the string split as unquestionable truth.
    """
    approved = evolution.approved_prefixes(library["profile"])
    for prefix in sorted(approved, key=lambda value: (-len(value), value)):
        if word in PREFIX_FALSE_SPLITS.get(prefix, set()):
            continue
        if not word.startswith(prefix) or len(word) - len(prefix) < 3:
            continue
        remainder = word[len(prefix):]
        possible_bases = [(remainder, "exact")]
        possible_bases.extend(
            (candidate, "inflection")
            for candidate in sorted(inflection_candidates(remainder))
        )
        matches = []
        for base, base_relation in possible_bases:
            info = library["word_info"].get(base)
            if not info or info["category"] not in {"curriculum", "explicit_family"}:
                continue
            base_decision = evolution.lexical_decision(library["profile"], base)
            if base_decision and base_decision["action"].startswith("reject_"):
                continue
            matches.append({
                "matched": word,
                "root": base,
                "prefix": prefix,
                "base_surface": remainder,
                "base_relation": base_relation,
                "matched_category": info["category"],
                "family_id": info.get("family_id"),
                "family_head": info.get("family_head"),
                "affix_rule_event": approved[prefix],
            })
        if matches:
            return min(
                matches,
                key=lambda item: (
                    item["matched_category"] != "curriculum",
                    item["base_relation"] != "exact",
                    len(item["root"]),
                    item["root"],
                ),
            )
    return None


def _compound_part_evidence(
    part: str,
    curriculum: set[str],
    *,
    explicit_family: dict[str, dict] | None = None,
    annotations: dict[str, dict] | None = None,
    allow_unlisted: bool = False,
) -> dict | None:
    def reliable_family_component(surface: str, info: dict) -> bool:
        # The family library intentionally contains rare variants and
        # shortenings. They are valid full-word hits but unsafe as invisible
        # internal boundaries (temp + late, comp + ly).
        head = info.get("family_head") or ""
        if len(surface) < 3:
            return False
        if head.startswith(surface) and len(head) - len(surface) >= 2:
            return False
        return True

    if part in curriculum:
        return {"surface": part, "root": part, "relation": "exact"}
    roots = sorted(compound_part_inflection_candidates(part) & curriculum)
    if len(roots) == 1:
        return {"surface": part, "root": roots[0], "relation": "inflection"}
    if explicit_family:
        info = explicit_family.get(part)
        if info and reliable_family_component(part, info):
            return {
                "surface": part,
                "root": part,
                "relation": "explicit_family",
                "family_id": info.get("family_id"),
                "family_head": info.get("family_head"),
            }
    if explicit_family:
        family_roots = sorted(
            root
            for root in compound_part_inflection_candidates(part) & explicit_family.keys()
            if reliable_family_component(root, explicit_family[root])
        )
        if len(family_roots) == 1:
            root = family_roots[0]
            info = explicit_family[root]
            return {
                "surface": part,
                "root": root,
                "relation": "family_inflection",
                "family_id": info.get("family_id"),
                "family_head": info.get("family_head"),
            }
    if annotations:
        gloss = annotation_evidence(part, annotations)
        if gloss is not None:
            return {
                "surface": part,
                "root": gloss.get("annotated_word", part),
                "relation": "material_annotation",
                "annotation": gloss,
            }
    if allow_unlisted:
        # A visible hyphen is itself strong structural evidence for a compound.
        # The teacher reviews the relation; a component need not first be an
        # independently listed curriculum word (for example ``self-``).
        return {"surface": part, "root": part, "relation": "unlisted_component"}
    return None


def compound_parts(
    word: str,
    curriculum: set[str],
    explicit_family: dict[str, dict] | None = None,
    *,
    annotations: dict[str, dict] | None = None,
    reviewed_combining_forms: dict[str, tuple[str, ...]] | None = None,
) -> dict | None:
    forms = [(word, "exact")]
    forms.extend(
        (candidate, "inflection")
        for candidate in sorted(compound_whole_inflection_candidates(word))
    )
    candidates = []

    for compound_form, whole_relation in forms:
        reviewed_parts = (reviewed_combining_forms or {}).get(compound_form)
        if reviewed_parts:
            candidates.append({
                "compound_lemma": compound_form,
                "whole_relation": whole_relation,
                "parts": list(reviewed_parts),
                "part_evidence": [
                    {
                        "surface": part,
                        "root": part,
                        "relation": (
                            "exact" if part in curriculum
                            else "reviewed_combining_form"
                        ),
                    }
                    for part in reviewed_parts
                ],
                "formation_kind": "reviewed_combining_forms",
            })
        if "-" in compound_form:
            surface_parts = [part for part in compound_form.split("-") if part]
            evidence = [
                _compound_part_evidence(
                    part,
                    curriculum,
                    explicit_family=explicit_family,
                    annotations=annotations,
                    allow_unlisted=True,
                )
                for part in surface_parts
            ]
            if len(surface_parts) >= 2 and all(evidence):
                candidates.append({
                    "compound_lemma": compound_form,
                    "whole_relation": whole_relation,
                    "parts": [item["root"] for item in evidence],
                    "part_evidence": evidence,
                })

        # Two-letter components are too collision-prone for unrestricted
        # splitting (donor must not become do + nor). A frequency hit plus a
        # reviewed short particle can add one boundary such as make + up.
        boundaries = set(range(3, len(compound_form) - 2))
        if word in common_attested_words():
            for index in (2, len(compound_form) - 2):
                if not 2 <= index <= len(compound_form) - 2:
                    continue
                short_side = (
                    compound_form[:index] if index == 2
                    else compound_form[index:]
                )
                if short_side in VETTED_SHORT_COMPOUND_COMPONENTS:
                    boundaries.add(index)
        for index in sorted(boundaries):
            surface_parts = [compound_form[:index], compound_form[index:]]
            evidence = [
                _compound_part_evidence(
                    part,
                    curriculum,
                    explicit_family=explicit_family,
                    annotations=annotations,
                )
                for part in surface_parts
            ]
            if all(evidence) and any(
                len(item["root"]) < 3
                and item["root"] not in VETTED_SHORT_COMPOUND_COMPONENTS
                for item in evidence
            ):
                continue
            if all(evidence) and any(
                item["root"] in set(PREFIXES) | set(DERIV_SUFFIXES)
                for item in evidence
            ):
                # A productive affix string is derivational evidence, not a
                # second closed-compound analysis (viewer + ship).
                continue
            if all(evidence):
                candidates.append({
                    "compound_lemma": compound_form,
                    "whole_relation": whole_relation,
                    "parts": [item["root"] for item in evidence],
                    "part_evidence": evidence,
                })

    if not candidates:
        return None

    # Prefer a decomposition whose components need the least repair. This
    # correctly treats ``headlines`` as the plural of ``headline`` instead of
    # analysing it as ``head + lines``.
    preferred = min(
        candidates,
        key=lambda item: (
            sum({
                "exact": 0,
                "explicit_family": 1,
                "inflection": 2,
                "family_inflection": 3,
                "material_annotation": 4,
                "reviewed_combining_form": 5,
                "unlisted_component": 6,
            }[part["relation"]] for part in item["part_evidence"]),
            item["whole_relation"] != "exact",
            len(item["parts"]),
            item["compound_lemma"],
        ),
    )
    def analysis_signature(item: dict) -> tuple:
        return tuple(
            ("family", part["family_id"])
            if part.get("family_id") else ("root", part.get("root"))
            for part in item["part_evidence"]
        )

    preferred_signature = analysis_signature(preferred)
    alternatives = []
    for candidate in candidates:
        if candidate is preferred or analysis_signature(candidate) == preferred_signature:
            continue
        alternatives.append({
            "compound_lemma": candidate["compound_lemma"],
            "whole_relation": candidate["whole_relation"],
            "parts": candidate["parts"],
            "part_evidence": candidate["part_evidence"],
        })
    if alternatives:
        preferred = {**preferred, "alternative_splits": alternatives}
    return preferred


def trusted_hyphen_compound(
    occurrence: dict,
    library: dict,
    evolution: EvolutionState,
) -> dict | None:
    """Auto-allow a visible compound whose repaired parts are all trusted.

    A hyphen supplies the structural boundary, so semantic compositionality is
    not required. Every part must still reduce to the selected profile, an
    explicit reviewed family, or a case-correct teacher-approved lexical item.
    A single unlisted part keeps the word in the AI review route.
    """
    word = occurrence["word"]
    if "-" not in word:
        return None
    # Source punctuation seams belong to the current-material AI audit;
    # a previous occurrence must not blacklist the same spelling globally.
    compound = compound_parts(
        word,
        library["curriculum"],
        explicit_family=library["explicit_family"],
    )
    if not compound or "-" not in compound.get("compound_lemma", ""):
        return None

    raw_parts = [part for part in occurrence["token"].split("-") if part]
    evidence = []
    for index, part in enumerate(compound.get("part_evidence", [])):
        if part.get("relation") != "unlisted_component":
            evidence.append(part)
            continue
        raw_part = raw_parts[index] if index < len(raw_parts) else part.get("surface", "")
        decision = evolution.lexical_decision(
            library["profile"], part.get("surface", ""), surface=raw_part,
        )
        if not decision or not decision["action"].startswith("approve_"):
            return None
        evidence.append({
            **part,
            "relation": "evolved_allowed_component",
            "review_event": decision,
        })

    trusted_relations = {
        "exact", "inflection", "explicit_family", "family_inflection",
        "evolved_allowed_component",
    }
    if not evidence or any(
        part.get("relation") not in trusted_relations for part in evidence
    ):
        return None
    if any(
        part.get("root") in UNTRUSTED_STRUCTURAL_COMPONENTS
        for part in evidence
    ):
        return None
    if len(evidence) == 2 and any(
        part.get("root") in SYNTACTIC_HYPHEN_PARTS for part in evidence
    ):
        # Two-word links such as ``it-a`` and ``search-to`` are commonly an
        # ASCII dash standing in for punctuation, not lexical compounds.
        return None
    repaired_relations = {"inflection", "family_inflection"}
    if len(evidence) == 2 and all(
        part.get("relation") in repaired_relations for part in evidence
    ):
        # ``types-letters`` and ``symbols-pushes`` are another common OCR/dash
        # seam. Two independently inflected halves need AI confirmation.
        return None
    if (
        len(evidence) == 2
        and compound.get("whole_relation") == "inflection"
        and evidence[0].get("relation") in repaired_relations
    ):
        return None
    return {
        **compound,
        "part_evidence": evidence,
        "allowance_kind": "visible_hyphen_all_parts_trusted",
    }


def compound_review_route(compound: dict) -> str:
    """Route routine closed compounds to AI and reserve boundaries for escalation."""
    lemma = compound.get("compound_lemma", "")
    parts = compound.get("part_evidence") or []
    if "-" in lemma:
        return "ai_confirmation"
    if compound.get("formation_kind") == "reviewed_combining_forms":
        return "ai_confirmation"
    if len(parts) != 2:
        return "ai_then_teacher_if_uncertain"
    if compound.get("alternative_splits"):
        return "ai_then_teacher_if_uncertain"
    reliable_relations = {
        "exact", "inflection", "explicit_family", "family_inflection",
        "material_annotation",
    }
    if any(part.get("relation") not in reliable_relations for part in parts):
        return "ai_then_teacher_if_uncertain"
    affix_like = set(PREFIXES) | set(DERIV_SUFFIXES)
    if any(part.get("root") in affix_like for part in parts):
        return "ai_then_teacher_if_uncertain"
    return "ai_confirmation"


def abbreviation_hint(occurrence: dict, curriculum: set[str]) -> dict | None:
    word = occurrence["word"]
    expansion = SHORTENING_HINTS.get(word)
    if expansion in curriculum:
        return {"expansion": expansion, "relation": "shortening"}
    letters = re.sub(r"[^A-Za-z]", "", occurrence["token"])
    if 2 <= len(letters) <= 10 and letters.isupper():
        return {"expansion": None, "relation": "abbreviation"}
    return None


def _lowercase_dictionary_words(path: Path) -> set[str]:
    """Keep only all-lowercase dictionary lines, matching historical filtering."""
    return {
        word_key(line)
        for line in path.read_text(encoding="utf-8", errors="ignore").splitlines()
        if line and line == line.lower()
    }


def _sha256_file(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


@lru_cache(maxsize=1)
def english_words_environment() -> dict:
    """Load the proper-noun dictionary and record where it came from.

    A frozen snapshot is preferred so proper-noun evidence does not drift
    across machines. Falling back to a system word list is recorded in the
    result; missing both sources is an explicit warning, never a silent empty
    set.
    """
    if ENGLISH_WORDS_SNAPSHOT.is_file():
        return {
            "words": frozenset(_lowercase_dictionary_words(ENGLISH_WORDS_SNAPSHOT)),
            "source": "snapshot",
            "path": str(ENGLISH_WORDS_SNAPSHOT),
            "sha256": _sha256_file(ENGLISH_WORDS_SNAPSHOT),
            "warning": None,
        }
    for path in SYSTEM_WORD_LISTS:
        if path.is_file():
            return {
                "words": frozenset(_lowercase_dictionary_words(path)),
                "source": "system",
                "path": str(path),
                "sha256": _sha256_file(path),
                "warning": (
                    "english_words_snapshot.txt missing; "
                    "fell back to system dictionary"
                ),
            }
    return {
        "words": frozenset(),
        "source": "none",
        "path": None,
        "sha256": None,
        "warning": (
            "No English word snapshot or system dictionary found; "
            "proper-noun evidence is empty"
        ),
    }


def english_words() -> set[str]:
    return set(english_words_environment()["words"])


def load_advisory_history(path: Path | str | None = None) -> dict[tuple[str, str], list[dict]]:
    """Load AI advisory history. Missing or corrupt files are ignored.

    This evidence is display-only. Callers must not use it for classification
    or review routing.
    """
    target = ADVISORY_HISTORY if path is None else Path(path)
    if not target.is_file():
        return {}
    try:
        text = target.read_text(encoding="utf-8")
    except OSError:
        return {}
    grouped: dict[tuple[str, str], list[dict]] = {}
    try:
        for line in text.splitlines():
            if not line.strip():
                continue
            record = json.loads(line)
            word = word_key(str(record.get("word") or ""))
            profile = str(record.get("profile") or "").strip()
            outcome = str(record.get("outcome") or "").strip()
            if not word or not profile or not outcome:
                continue
            grouped.setdefault((word, profile), []).append({
                "outcome": outcome,
                "material_hash": record.get("material_hash"),
                "timestamp": record.get("timestamp"),
            })
    except (json.JSONDecodeError, TypeError, ValueError):
        return {}
    return grouped


def advisory_history_evidence(
    history: dict[tuple[str, str], list[dict]],
    word: str,
    profile: str,
) -> dict | None:
    entries = history.get((word_key(word), profile)) or []
    if not entries:
        return None
    counts: dict[str, int] = {}
    for entry in entries:
        outcome = entry["outcome"]
        counts[outcome] = counts.get(outcome, 0) + 1
    return {
        "total": len(entries),
        "counts_by_outcome": counts,
        "latest": entries[-1],
    }


def _attach_advisory_history(result: dict, path: Path) -> None:
    history = load_advisory_history(path)
    if not history:
        return
    profile = result["profile"]
    for item in result.get("review_candidates", []):
        evidence = advisory_history_evidence(history, item["word"], profile)
        if evidence:
            item["advisory_history"] = evidence


@lru_cache(maxsize=1)
def common_attested_words() -> set[str]:
    """Load the bundled lexical-attestation list used only as split evidence."""
    path = ROOT / "data" / "freq_common.txt"
    if not path.exists():
        return set()
    return {
        word_key(line.split("\t", 1)[0])
        for line in path.read_text(encoding="utf-8", errors="ignore").splitlines()
        if line.strip()
    }


def sentence_spans(text: str) -> list[tuple[int, int, str]]:
    spans = []
    start = 0
    for match in re.finditer(r"[.!?]+(?:\s+|$)|\n+", text):
        end = match.end()
        segment = text[start:end]
        sentence = segment.strip()
        if sentence:
            leading = len(segment) - len(segment.lstrip())
            spans.append((start + leading, end, sentence))
        start = end
    segment = text[start:]
    sentence = segment.strip()
    if sentence:
        leading = len(segment) - len(segment.lstrip())
        spans.append((start + leading, len(text), sentence))
    return spans


def scan_abbreviation_expansions(text: str) -> dict[str, dict]:
    """Find explicit ``Full Form (ACRONYM)`` explanations in one sentence."""
    found = {}
    conflicts = set()
    for _start, _end, sentence in sentence_spans(text):
        for match in ACRONYM_IN_PARENS.finditer(sentence):
            acronym = word_key(match.group(1))
            words = list(WORD_RE.finditer(sentence[:match.start()]))[-12:]
            expansion = None
            for start in range(len(words) - 1, -1, -1):
                phrase = [item.group(0) for item in words[start:]]
                initials = "".join(
                    token[0]
                    for token in phrase
                    if word_key(token) not in ABBREVIATION_STOP_WORDS
                ).casefold()
                if initials == acronym:
                    expansion = " ".join(phrase)
                    break
            if not expansion:
                continue
            current = found.get(acronym)
            if current and word_key(current["expansion"]) != word_key(expansion):
                conflicts.add(acronym)
                continue
            found[acronym] = {
                "status": "semantic_explained",
                "pattern_id": "explicit_abbreviation_expansion",
                "context": sentence,
                "expansion": expansion,
            }
    for acronym in conflicts:
        found.pop(acronym, None)
    return found


def _definition_core_evidence(
    core: str,
    library: dict,
    annotations: dict[str, dict],
) -> dict | None:
    """Require the explanatory core itself to be accessible in this material."""
    normalized = word_key(core)
    info = library["word_info"].get(normalized)
    if info:
        return {
            "root": normalized,
            "relation": info["category"],
            "family_id": info.get("family_id"),
        }
    roots = sorted(
        candidate
        for candidate in inflection_candidates(normalized)
        if candidate in library["word_info"]
    )
    if len(roots) == 1:
        return {"root": roots[0], "relation": "inflection"}
    gloss = annotation_evidence(normalized, annotations)
    if gloss is not None:
        return {
            "root": gloss.get("annotated_word", normalized),
            "relation": "material_annotation",
            "annotation": gloss,
        }
    return None


def scan_contextual_definition_candidates(
    text: str,
    library: dict,
    annotations: dict[str, dict],
) -> dict[str, dict]:
    """Find narrow definition patterns that still require AI confirmation.

    A category label is useful only when its explanatory core is itself
    accessible. A named device also needs an immediately adjacent operational
    explanation; ``called X`` by itself is merely a naming pattern.
    """
    found = {}
    spans = sentence_spans(text)
    named_pattern = re.compile(
        rf"\b(?:a|an)\s+"
        rf"(?:(?:{WORD_SOURCE})\s+){{0,3}}"
        rf"(?P<core>{WORD_SOURCE})\s+called\s+(?:the\s+)?"
        rf"(?P<target>{WORD_SOURCE})\b",
        re.IGNORECASE,
    )
    operational_verb = re.compile(
        r"\b(?:work|works|worked|check|checks|checked|determine|determines|"
        r"detect|detects|identify|identifies|measure|measures|show|shows|"
        r"help|helps|allow|allows|enable|enables|find|finds|use|uses)\b",
        re.IGNORECASE,
    )
    for index, (_start, _end, sentence) in enumerate(spans):
        for match in named_pattern.finditer(sentence):
            target = word_key(match.group("target"))
            core = word_key(match.group("core"))
            core_evidence = _definition_core_evidence(core, library, annotations)
            if core_evidence is None:
                continue
            following = spans[index + 1][2] if index + 1 < len(spans) else ""
            explanation = f"{sentence} {following}".strip()
            if not following or not operational_verb.search(following):
                continue
            if not re.match(
                rf"\s*(?:it|this|the\s+{re.escape(core)}|"
                rf"{re.escape(match.group('target'))})\b",
                following,
                re.IGNORECASE,
            ):
                continue
            found[target] = {
                "status": "semantic_review",
                "pattern_id": "named_operational_definition",
                "context": explanation,
                "definition_core": core,
                "definition_core_evidence": core_evidence,
                "definition_core_accessible": True,
            }

    category_pattern = re.compile(
        rf"\b(?P<target>{WORD_SOURCE})\s+is\s+(?:a|an)\s+"
        rf"(?:kind|type|form|sort)\s+of\s+"
        rf"(?P<description>[^,.;!?\n]{{1,100}})",
        re.IGNORECASE,
    )
    for _start, _end, sentence in spans:
        for match in category_pattern.finditer(sentence):
            description_tokens = WORD_RE.findall(match.group("description"))
            if not description_tokens:
                continue
            core = word_key(description_tokens[-1])
            core_evidence = _definition_core_evidence(core, library, annotations)
            if core_evidence is None:
                continue
            target = word_key(match.group("target"))
            found.setdefault(target, {
                "status": "semantic_review",
                "pattern_id": "accessible_category_definition",
                "context": sentence,
                "definition_core": core,
                "definition_core_evidence": core_evidence,
                "definition_core_accessible": True,
            })
    return found


def scan_guessing_targets(text: str) -> dict[str, dict]:
    """Find explicit vocabulary-guessing targets in exam question stems."""
    found = {}
    for _start, _end, sentence in sentence_spans(text):
        for pattern in GUESSING_QUESTION_PATTERNS:
            match = pattern.search(sentence)
            if not match:
                continue
            phrase = match.groupdict().get("quoted") or match.groupdict().get("bare")
            if not phrase:
                continue
            for token in WORD_RE.findall(phrase):
                found[word_key(token)] = {
                    "kind": "vocabulary_guessing_target",
                    "target_phrase": phrase,
                    "question": sentence,
                }
            break
    return found


def tokenize(text: str) -> list[dict]:
    option_heads = set()
    option_labels = set()
    option_pattern = re.compile(
        rf"(?<![{LATIN_LETTER}])([A-D])(?=[.．、]\s+({WORD_SOURCE}))",
        re.UNICODE,
    )
    line_start = 0
    for line in text.splitlines(keepends=True):
        matches = list(option_pattern.finditer(line))
        begins_with_option = bool(re.match(r"^\s*[A-D][.．、]\s+", line))
        if begins_with_option or len(matches) >= 2:
            for match in matches:
                option_labels.add(line_start + match.start(1))
                option_heads.add(line_start + match.start(2))
        line_start += len(line)
    occurrences = []
    for sentence_start, _sentence_end, sentence in sentence_spans(text):
        tokens = list(WORD_RE.finditer(sentence))
        for index, match in enumerate(tokens):
            absolute_start = sentence_start + match.start()
            if absolute_start in option_labels:
                continue
            token = match.group(0)
            letters_only = re.sub(r"[^A-Za-z]", "", token)
            if (
                len(letters_only) == 1
                and word_key(token) not in {"a", "i"}
            ):
                # Standalone letters are labels, variables, grades, or symbols,
                # not vocabulary items.
                continue
            if (
                word_key(token) in {"st", "nd", "rd", "th"}
                and absolute_start > 0
                and text[absolute_start - 1].isdigit()
            ):
                continue
            occurrences.append({
                "token": token,
                "word": word_key(token),
                "sentence": sentence,
                "sentence_offset": sentence_start,
                "sentence_start": index == 0,
                "in_option": absolute_start in option_heads,
                "start": absolute_start,
                "end": absolute_start + len(token),
            })

    def titlecase_candidate(occurrence: dict) -> bool:
        token = occurrence["token"]
        letters = re.sub(r"[^A-Za-zÀ-ÖØ-öø-ÿ]", "", token)
        return (
            bool(letters)
            and "-" not in token
            and letters[0].isupper()
            and not letters.isupper()
        )

    for occurrence in occurrences:
        occurrence["titlecase_candidate"] = titlecase_candidate(occurrence)
        occurrence["titlecase_sequence"] = False
        occurrence["high_confidence_proper"] = False
    for left, right in zip(occurrences, occurrences[1:]):
        if left["sentence_offset"] != right["sentence_offset"]:
            continue
        if not (left["titlecase_candidate"] and right["titlecase_candidate"]):
            continue
        between = text[left["end"]:right["start"]]
        if re.fullmatch(r"[\s.'’\-]*", between):
            left["titlecase_sequence"] = True
            right["titlecase_sequence"] = True
    return occurrences


def mark_high_confidence_proper_sequences(
    occurrences: list[dict], dictionary: set[str], text: str, library: dict,
) -> None:
    """Mark only titlecase sequences with at least one non-lexical component.

    This retains strong evidence such as ``Sherlock Holmes`` while headings
    such as ``Olfaction Diagnosis`` keep their lexical burden. Standalone
    titlecase tokens remain AI candidates rather than automatic allowances.
    """
    titlecase_counts = defaultdict(int)
    for occurrence in occurrences:
        if occurrence["titlecase_candidate"]:
            titlecase_counts[occurrence["sentence_offset"]] += 1

    for left, right in zip(occurrences, occurrences[1:]):
        if left["sentence_offset"] != right["sentence_offset"]:
            continue
        if titlecase_counts[left["sentence_offset"]] >= 4:
            # Heading-style title case supplies weak name evidence and often
            # contains ordinary OOV vocabulary. Leave it for the AI audit.
            continue
        if not (left["titlecase_sequence"] and right["titlecase_sequence"]):
            continue
        between = text[left["end"]:right["start"]]
        if not re.fullmatch(r"[\s.'’\-]*", between):
            continue
        if left["sentence_start"] and left["word"] in library["word_info"]:
            continue
        if left["word"] in dictionary and right["word"] in dictionary:
            continue
        left["high_confidence_proper"] = True
        right["high_confidence_proper"] = True


def _prefix_derivation_matches_compound(derived: dict, compound: dict) -> bool:
    parts = compound.get("parts") or []
    if not parts:
        return False
    first_part = parts[0]
    return any(
        candidate.get("chain", [None])[0] == f"prefix:{first_part}"
        for candidate in derived.get("candidates", [])
        if candidate.get("chain")
    )


def _candidate_analyses(
    occurrence: dict,
    library: dict,
    seen_lowercase: set[str],
    annotations: dict[str, dict],
) -> list[dict]:
    """Collect competing lexical analyses before choosing one review ticket."""
    raw = occurrence["token"]
    word = occurrence["word"]
    analyses = []

    abbreviation = abbreviation_hint(occurrence, library["curriculum"])
    if abbreviation:
        level = (
            "explicit_shortening_mapping"
            if abbreviation.get("relation") == "shortening"
            else "uppercase_form"
        )
        analyses.append({
            "kind": "abbreviation",
            "status": "suspect_abbreviation",
            "priority": 5,
            "evidence_level": level,
            "evidence": abbreviation,
        })

    curriculum_roots = [
        {**candidate, "root_source": "curriculum"}
        for candidate in derivational_roots(word, library["curriculum"])
    ]
    bridge_roots = family_bridge_derivational_roots(
        word, library["curriculum"], library["explicit_family"],
    )
    roots_by_key = {}
    for candidate in curriculum_roots + bridge_roots:
        key = (candidate["root"], tuple(candidate["chain"]))
        current = roots_by_key.get(key)
        if current is None or candidate["root_source"] == "curriculum":
            roots_by_key[key] = candidate
    roots = sorted(
        roots_by_key.values(),
        key=lambda item: (
            item["root_source"] != "curriculum",
            len(item["chain"]),
            len(item["root"]),
            item["root"],
        ),
    )
    derived = {"candidates": roots} if roots else None

    compound = compound_parts(
        word,
        library["curriculum"],
        explicit_family=library["explicit_family"],
        annotations=annotations,
        reviewed_combining_forms=REVIEWED_COMBINING_FORM_COMPOUNDS,
    )

    if compound:
        visible_boundary = "-" in compound.get("compound_lemma", "")
        uses_family_bridge = any(
            part.get("relation") in {"explicit_family", "family_inflection"}
            for part in compound.get("part_evidence", [])
        )
        analyses.append({
            "kind": "compound",
            "status": "suspect_compound",
            "priority": 8 if visible_boundary else (40 if uses_family_bridge else 20),
            "evidence_level": (
                "visible_boundary" if visible_boundary
                else "reviewed_combining_forms"
                if compound.get("formation_kind") == "reviewed_combining_forms"
                else "explicit_family_bridge" if uses_family_bridge
                else "closed_exact_components"
            ),
            "evidence": {
                **compound,
                "review_route": compound_review_route(compound),
            },
        })

    if derived:
        uses_only_family_bridge = all(
            candidate["root_source"] == "explicit_family"
            for candidate in roots
        )
        priority = 45 if uses_only_family_bridge else 30
        if compound and _prefix_derivation_matches_compound(derived, compound):
            priority = 15
        analyses.append({
            "kind": "derived",
            "status": "suspect_derived",
            "priority": priority,
            "evidence_level": (
                "explicit_family_bridge" if uses_only_family_bridge
                else "curriculum_root"
            ),
            "evidence": derived,
        })
        if compound and _prefix_derivation_matches_compound(derived, compound):
            analyses[-1]["evidence"]["review_route"] = "ai_confirmation"

    consistently_capitalized = (
        raw[:1].isupper()
        and word not in seen_lowercase
        and not occurrence["sentence_start"]
    )
    if consistently_capitalized and not occurrence["in_option"]:
        analyses.append({
            "kind": "proper",
            "status": "suspect_proper",
            "priority": 90,
            "evidence_level": "capitalization_only",
            "evidence": {"matched": raw, "review_route": "ai_confirmation"},
        })

    return sorted(analyses, key=lambda item: (item["priority"], item["kind"]))


def _select_primary_analysis(analyses: list[dict]) -> tuple[str, dict] | None:
    if not analyses:
        return None
    primary, *alternatives = analyses
    evidence = {
        **primary["evidence"],
        "evidence_level": primary["evidence_level"],
        "alternative_analyses": [
            {
                "kind": item["kind"],
                "evidence_level": item["evidence_level"],
                **item["evidence"],
            }
            for item in alternatives
        ],
    }
    return primary["status"], evidence


def _inflected_from(word: str, target: str, router: FormationRouter) -> bool:
    """word is a reliable inflection of target under the router's lemma
    rules (wildfires <- wildfire)."""
    return target in router.lemmas(word)


FORMATION_ROUTER_KINDS = {
    # Router kinds that always stay lexical review tickets.
    "untrusted_path": "derived", "affix_candidate": "derived",
    "prefix_candidate": "derived", "root_candidate": "derived",
    "kin_root_only": "derived", "unattested_compound": "compound",
    "clipping_candidate": "abbreviation", "contraction_part": "derived",
    "budget_exceeded": "derived",
}


def _formation_evidence(decision: str, ev: dict) -> dict:
    """Shape a router decision into the evidence the AI audit consumes."""
    basis = ev.get("path", "")
    attested = set()
    for tag in re.findall(r"\[([a-z+]+)\]", basis):
        attested.update(tag.split("+"))
    evidence = {
        "formation_kind": ev.get("kind"),
        "formation_decision": decision,
        "formation_path": basis,
        "formation_sources": sorted(set(ev.get("sources") or ()) | attested),
        "suggested_path": basis,
    }
    if ev.get("borderline_compound"):
        # Curated-attested but semantically dubious closed compounds
        # (butterfly, popcorn) auto-allow under the literal policy; the
        # flag keeps them visible in the AI allowed-words audit.
        evidence["borderline_compound"] = True
    if ev.get("compound_kind") == "hyphenated":
        parts = [part for part in basis.split("+") if part]
        evidence.update(
            compound_lemma=ev["word"],
            whole_relation="exact",
            parts=parts,
            part_evidence=[{"surface": part, "root": part,
                            "relation": "formation_router"} for part in parts],
        )
    return evidence


def classify_lexical(
    occurrence: dict,
    library: dict,
    evolution: EvolutionState,
    seen_lowercase: set[str],
    dictionary: set[str],
    annotations: dict[str, dict],
    formation_router: FormationRouter | None = None,
) -> tuple[str, dict]:
    raw = occurrence["token"]
    word = occurrence["word"]
    info = library["word_info"].get(word)
    decision = evolution.lexical_decision(library["profile"], word, surface=raw)

    if word in COMMON_ABBREVIATIONS:
        return "supplement", {
            "matched": word,
            "source": "common-abbreviation",
            "expansion": COMMON_ABBREVIATIONS[word],
        }

    # Case-sensitive teacher-approved abbreviations must beat homographic
    # curriculum words: ``AM`` is a time abbreviation while ``am`` is ``be``;
    # ``Sat``/``Sun`` are calendar abbreviations while ``sat``/``sun`` have
    # ordinary lexical identities.
    if decision and decision.get("relation_kind") == "abbreviation" and decision.get("surface"):
        if decision["action"].startswith("approve_"):
            return "evolved_allowed", {
                "relation_kind": "abbreviation",
                "expansion": decision.get("expansion"),
                "review_event": decision,
            }
        return "reviewed_oov", {
            "relation_kind": "abbreviation",
            "expansion": decision.get("expansion"),
            "review_event": decision,
        }

    if info and info["category"] in {"curriculum", "supplement"}:
        return info["category"], info
    if word in CONTRACTIONS:
        return "contraction", {"matched": word}
    if decision and decision["action"].startswith("reject_"):
        # A teacher rejection names the relation it rules out; until the
        # teacher restores it, the surface stays an ordinary OOV item
        # rather than being re-suggested through the same channel.
        return "reviewed_oov", {
            "relation_kind": decision.get("relation_kind", "derived"),
            "root": decision.get("root"),
            "parts": decision.get("parts"),
            "expansion": decision.get("expansion"),
            "review_event": decision,
        }

    # A teacher-approved productive prefix keeps its own audited channel:
    # it applies to an allowed base (or a reliable inflection of one) even
    # when the formation router cannot attest the pair — mal- + function is
    # exactly this seam.
    approved_derivation = approved_prefix_derivation(word, library, evolution)
    if approved_derivation:
        return "approved_derivation", approved_derivation

    # The strict word-formation router is the formation-evidence step
    # (Owner policy 2026-10-07). It replaces the raw explicit_family hit,
    # the blanket inflection loop, and the string-only heuristics: an
    # explicit_family membership now needs a curated-attested formation
    # edge to auto-allow, and MorphyNet/catvar-only paths become review
    # items with a suggested path instead of unexplained OOV.
    formation_dec = formation_ev = None
    if formation_router is not None:
        formation_dec, formation_ev = formation_decision(word, formation_router)

    if decision and decision["action"].startswith("approve_"):
        return "evolved_allowed", {
            "relation_kind": decision.get("relation_kind", "derived"),
            "root": decision.get("root"),
            "parts": decision.get("parts"),
            "expansion": decision.get("expansion"),
            "review_event": decision,
        }

    if formation_router is not None:
        # Teacher lexical events also apply to the decided word's reliable
        # inflections (wildfires <- wildfire): approvals allow, rejections
        # stay OOV — both with the surface recorded. This runs on every
        # non-trivial router outcome, including a router auto that resolves
        # only through the approved lemma.
        if formation_ev is None or formation_ev.get("kind") != "base":
            for lemma in sorted(formation_router.lemmas(word)):
                lemma_decision = evolution.lexical_decision(
                    library["profile"], lemma)
                if not lemma_decision:
                    continue
                channel = (
                    "evolved_allowed"
                    if lemma_decision["action"].startswith("approve_")
                    else "reviewed_oov"
                )
                return channel, {
                    "relation_kind": lemma_decision.get("relation_kind", "derived"),
                    "root": lemma_decision.get("root"),
                    "parts": lemma_decision.get("parts"),
                    "expansion": lemma_decision.get("expansion"),
                    "inflected_from": lemma,
                    "review_event": lemma_decision,
                }
        if formation_dec == "auto":
            evidence = _formation_evidence("auto", formation_ev)
            status = {
                "base": "curriculum",
                "contraction": "contraction",
                "clipping": "evolved_allowed",
            }.get(formation_ev.get("kind"), "formation_allowed")
            # Keep the legacy audit fields the AI and tests consume: an
            # inflection still reports its lemma as `matched` (and a
            # possessive via `possessive_of`), formation items carry the
            # full path and evidence sources.
            if formation_ev.get("kind") == "inflection":
                path = formation_ev["path"]
                if " <- " in path:
                    # Path renders as 'word <- lemma (lemma)': the lemma
                    # is the first token after the last '<-'.
                    lemma = path.split(" <- ")[-1].split(" ")[0]
                else:
                    lemma = formation_ev.get(
                        "possessive_of"
                    ) or path.split(" ")[0]
                matched_info = library["word_info"].get(lemma) or {}
                evidence.update(
                    matched=lemma,
                    matched_category=matched_info.get(
                        "category", "curriculum"),
                )
                return "inflection", evidence
            if formation_ev.get("kind") == "compound" and "-" in word:
                evidence.update(
                    allowance_kind="visible_hyphen_all_parts_trusted",
                    parts=[p for p in word.split("-") if p],
                    compound_lemma=word,
                )
                return "structural_compound_allowed", {
                    **evidence,
                    "matched": word,
                }
            if status == "evolved_allowed":
                evidence["relation_kind"] = "abbreviation"
            return status, {**evidence, "matched": word}
        if formation_dec == "review":
            evidence = _formation_evidence("review", formation_ev)
            return "suspect_formation", {**evidence, "matched": word}
        # oov from the router: no plausible formation path. The word may
        # still carry non-formation evidence (a proper-name reading, a
        # reviewed combining-form compound, an abbreviation hint), which
        # stays on the old candidate-analysis path.
        selected = _select_primary_analysis(
            _candidate_analyses(occurrence, library, seen_lowercase, annotations)
        )
        if selected and selected[0] in {
            "suspect_abbreviation", "suspect_proper",
        }:
            return selected
        if selected and selected[0] == "suspect_compound" and (
            selected[1].get("formation_kind") == "reviewed_combining_forms"
            # A same-material Chinese annotation still supplies one
            # compound component (trail（小径）inside trailhead); the router
            # cannot see annotations, so the legacy evidence path keeps the
            # AI ticket alive.
            or any(
                part.get("relation") == "material_annotation"
                for part in selected[1].get("part_evidence") or []
            )
        ):
            return selected
        if occurrence.get("high_confidence_proper"):
            return "suspect_proper", {
                "matched": raw,
                "evidence_level": "titlecase_sequence_with_nonlexical_component",
                "alternative_analyses": [],
                "review_route": "ai_confirmation",
            }
        standalone_proper_candidate = (
            occurrence.get("titlecase_candidate")
            and not occurrence["sentence_start"]
            and not occurrence["in_option"]
            and word not in dictionary
        )
        if standalone_proper_candidate:
            return "suspect_proper", {
                "matched": raw,
                "evidence_level": "capitalization_only",
                "alternative_analyses": [],
                "review_route": "ai_confirmation",
            }
        return "oov", {"matched": word}

    if info and info["category"] == "explicit_family":
        if decision and decision["action"] == "reject_derived":
            return "reviewed_oov", {"review_event": decision, **info}
        return "explicit_family", info

    if occurrence.get("high_confidence_proper"):
        return "suspect_proper", {
            "matched": raw,
            "evidence_level": "titlecase_sequence_with_nonlexical_component",
            "alternative_analyses": [],
            "review_route": "ai_confirmation",
        }

    standalone_proper_candidate = (
        occurrence.get("titlecase_candidate")
        and not occurrence["sentence_start"]
        and not occurrence["in_option"]
        and word not in dictionary
    )
    if standalone_proper_candidate:
        return "suspect_proper", {
            "matched": raw,
            "evidence_level": "capitalization_only",
            "alternative_analyses": [],
            "review_route": "ai_confirmation",
        }

    for candidate in sorted(inflection_candidates(word)):
        matched = library["word_info"].get(candidate)
        if matched:
            return "inflection", {"matched": candidate, "matched_category": matched["category"]}
        candidate_decision = evolution.lexical_decision(library["profile"], candidate)
        if candidate_decision:
            if candidate_decision["action"].startswith("approve_"):
                return "evolved_allowed", {
                    "relation_kind": candidate_decision.get("relation_kind", "derived"),
                    "root": candidate_decision.get("root"),
                    "parts": candidate_decision.get("parts"),
                    "expansion": candidate_decision.get("expansion"),
                    "inflected_from": candidate,
                    "review_event": candidate_decision,
                }
            return "reviewed_oov", {
                "relation_kind": candidate_decision.get("relation_kind", "derived"),
                "root": candidate_decision.get("root"),
                "parts": candidate_decision.get("parts"),
                "expansion": candidate_decision.get("expansion"),
                "inflected_from": candidate,
                "review_event": candidate_decision,
            }

    approved_derivation = approved_prefix_derivation(word, library, evolution)
    if approved_derivation:
        return "approved_derivation", approved_derivation

    structural_compound = trusted_hyphen_compound(occurrence, library, evolution)
    if structural_compound:
        return "structural_compound_allowed", structural_compound
    selected = _select_primary_analysis(
        _candidate_analyses(occurrence, library, seen_lowercase, annotations)
    )
    if selected:
        return selected
    return "oov", {"matched": word}


def semantic_signal(word: str, sentence: str, profile: str, evolution: EvolutionState) -> dict | None:
    exact = evolution.context_decision(profile, word, sentence)
    if exact and exact["action"] == "approve_context":
        return {"status": "evolved_semantic", "pattern_id": exact.get("pattern_id"), "event": exact}
    if exact and exact["action"] == "reject_context":
        return None

    escaped = re.escape(word)
    direct_patterns = [
        ("direct_definition", rf"\b{escaped}\b\s+(?:means|refers\s+to|is\s+defined\s+as)\b"),
        ("direct_restatement", rf"\b{escaped}\b\s*[,—:-]\s*(?:meaning|that\s+is|namely|in\s+other\s+words)\b"),
    ]
    candidate_patterns = [
        ("relative_definition", rf"\b{escaped}\b\s*,\s*which\b"),
        (
            "appositive_definition",
            rf"\b(?:a|an|the|this|that|these|those)\s+{escaped}\b\s*,\s*"
            rf"(?:a|an)\s+[^,.;!?]{{2,100}}(?:[,.;!?])",
        ),
        ("parenthetical_definition", rf"\b{escaped}\b\s*\(\s*[A-Za-z][^)]{{1,100}}\)"),
        (
            "dash_definition",
            rf"\b{escaped}\b\s*[—:]\s*"
            rf"(?:a|an|the|one|someone|something)\b[^.;!?]{{2,120}}",
        ),
    ]
    lowered = normalize_text(sentence)
    for pattern_id, pattern in direct_patterns:
        if re.search(pattern, lowered, re.IGNORECASE):
            # A cue is not proof of a definition: "means nothing to him" and
            # explanations made entirely of unknown words need semantic review.
            return {"status": "semantic_review", "pattern_id": pattern_id, "context": sentence}
    for pattern_id, pattern in candidate_patterns:
        if re.search(pattern, lowered, re.IGNORECASE):
            # A promoted pattern remains a signal; only the exact teacher-
            # approved context above can bypass current-material review.
            return {"status": "semantic_review", "pattern_id": pattern_id, "context": sentence}
    return None


# ------------------------------------------------------- formation helpers

def _formation_cvc(word: str) -> bool:
    return (
        len(word) >= 3 and word[-1] not in FORMATION_VOWELS | {"w", "x", "y"}
        and word[-2] in FORMATION_VOWELS and word[-3] not in FORMATION_VOWELS
    )


def forward_inflections(lemma: str) -> set[str]:
    """Regular inflections generated from the lemma, forward only."""
    forms = set()
    if lemma.endswith(("s", "x", "z", "ch", "sh")):
        forms.add(lemma + "es")
    elif len(lemma) > 2 and lemma.endswith("y") and lemma[-2] not in FORMATION_VOWELS:
        forms.add(lemma[:-1] + "ies")
    elif lemma.endswith("o"):
        forms.update({lemma + "s", lemma + "es"})
    else:
        forms.add(lemma + "s")
    if lemma.endswith("e"):
        forms.add(lemma + "d")
    elif len(lemma) > 2 and lemma.endswith("y") and lemma[-2] not in FORMATION_VOWELS:
        forms.add(lemma[:-1] + "ied")
    else:
        forms.add(lemma + "ed")
        if _formation_cvc(lemma):
            forms.add(lemma + lemma[-1] + "ed")
    if lemma.endswith("ie"):
        forms.add(lemma[:-2] + "ying")
    elif lemma.endswith("e") and not lemma.endswith(("ee", "ye", "oe")) and len(lemma) > 2:
        forms.add(lemma[:-1] + "ing")
    else:
        forms.add(lemma + "ing")
        if _formation_cvc(lemma):
            forms.add(lemma + lemma[-1] + "ing")
    if lemma.endswith("c"):
        forms.update({lemma + "ked", lemma + "king"})
    return forms


def comparative_forms(lemma: str) -> set[str]:
    """Generated -er/-est inflections with standard spelling adjustments."""
    out = set()
    if lemma.endswith("e"):
        out.update({lemma + "r", lemma + "st"})
    elif len(lemma) > 2 and lemma.endswith("y") and lemma[-2] not in FORMATION_VOWELS:
        out.update({lemma[:-1] + "ier", lemma[:-1] + "iest"})
    else:
        out.update({lemma + "er", lemma + "est"})
        if _formation_cvc(lemma):
            out.update({lemma + lemma[-1] + "er", lemma + lemma[-1] + "est"})
    return out


def _alternation_hit(cur: str, nxt: str) -> str | None:
    """The alternation family when cur and nxt differ by exactly one
    whitelisted tail swap on a shared stem >= 3 chars."""
    if cur == nxt or min(len(cur), len(nxt)) < 4:
        return None
    for family, rules in FORMATION_ALTERNATION_TAILS.items():
        for a, b in rules:
            for src, dst in ((a, b), (b, a)):
                if not cur.endswith(src):
                    continue
                stem = cur[:-len(src)]
                if len(stem) < 3:
                    continue
                if stem + dst == nxt:
                    return family
    return None


def _suffix_chain_ok(rest: str, depth: int = 3) -> bool:
    if rest in INFLECTION_ENDINGS:
        return True
    if depth == 0:
        return False
    for size in range(1, len(rest) + 1):
        head, tail = rest[:size], rest[size:]
        if head in FORMATION_SUFFIXES and _suffix_chain_ok(tail, depth - 1):
            return True
        if head[1:] in FORMATION_SUFFIXES and len(head) > 1 and _suffix_chain_ok(tail, depth - 1):
            return True
        if tail and head + "e" in FORMATION_SUFFIXES and _suffix_chain_ok(tail, depth - 1):
            return True
    return False


def _formation_stems(word: str) -> set[str]:
    """Orthographic stem variants an affix may attach to or detach from."""
    out = {word}
    if word.endswith("e"):
        out.add(word[:-1])
    if word.endswith("y"):
        out.update({word[:-1], word[:-1] + "i"})
    if word.endswith("le"):
        out.add(word[:-2])
        # -le -> -il before a vowel suffix: possible -> possibil-ity.
        if len(word) >= 4:
            out.add(word[:-2] + "il")
    if word.endswith("ate"):
        out.add(word[:-3])
    if _formation_cvc(word):
        out.add(word + word[-1])
    return {stem for stem in out if len(stem) >= 3 or stem == word}


def spelling_variant(a: str, b: str) -> bool:
    """Same word under standard spelling variants: -our/-or, -ise/-ize,
    and the fulfil/fulfill doubled-consonant family."""
    if a == b:
        return False
    def norm(w: str) -> str:
        w = w.replace("our", "or")
        w = re.sub(r"([a-z])\1", r"\1", w)
        return w
    if norm(a) == norm(b):
        return True
    if a.endswith("ise") and b.endswith("ize") and a[:-3] == b[:-3]:
        return True
    if a.endswith("ize") and b.endswith("ise") and a[:-3] == b[:-3]:
        return True
    return False


def _compound_stem(part: str) -> str:
    return part[:-1] if part.endswith("ll") else part


def _consonant_skeleton(s: str) -> str:
    return "".join(ch for ch in s if ch not in "aeiouy")


def _decompositions(word: str) -> list[tuple[str, str, list[str]]]:
    """All (prefix, root, suffixes) readings where prefix/suffixes are real
    listed affixes and the root is >=3 chars. The bare word itself is
    included as ('', word, [])."""
    out = []
    prefix_options = [("", 0)]
    for pre in sorted(FORMATION_PREFIXES, key=len, reverse=True):
        if word.startswith(pre) and len(word) - len(pre) >= 3:
            prefix_options.append((pre, len(pre)))
    for pre, plen in prefix_options:
        rest = word[plen:]
        suffix_options: list[tuple[str, list[str]]] = [(rest, [])]
        for suf in sorted(
            FORMATION_SUFFIXES | {"ian", "ician", "itian", "ature",
                                   "arium", "orium", "itude", "osis",
                                   "itis", "let", "ule", "ulette"},
            key=len, reverse=True,
        ):
            if rest.endswith(suf) and len(rest) - len(suf) >= 3:
                stem = rest[:-len(suf)]
                suffix_options.append((stem, [suf]))
                for suf2 in sorted(FORMATION_SUFFIXES, key=len, reverse=True):
                    if stem.endswith(suf2) and len(stem) - len(suf2) >= 3:
                        suffix_options.append((stem[:-len(suf2)], [suf2, suf]))
        for root, sufs in suffix_options:
            if len(root) >= 2:
                out.append((pre, root, sufs))
    return out


def _roots_match(a: str, b: str) -> str | None:
    """Root compatibility: exact, equal consonant skeleton (sper~spair), or
    a listed Latin/French spelling variant pair (duce~duct)."""
    if a == b:
        return "root"
    sa, sb = _consonant_skeleton(a), _consonant_skeleton(b)
    # >=3 consonants: 'fl'~'fl' would make flee/fly a root pair, but
    # flee/fly is exactly the vowel-only change the policy rejects.
    if len(sa) >= 3 and sa == sb:
        return "root~"
    if frozenset((a, b)) in FORMATION_ROOT_VARIANT_PAIRS:
        return "rootvar"
    if len(sa) >= 3 and len(sb) >= 3 and (sa.startswith(sb) or sb.startswith(sa)):
        return "rootvar"
    return None


def _compound_clean(word: str) -> list:
    """All two-part splits (each part >= MIN_COMPOUND_PART, non-nested)."""
    out = []
    for i in range(MIN_COMPOUND_PART, len(word) - MIN_COMPOUND_PART + 1):
        left, right = word[:i], word[i:]
        if "'" in left or "'" in right:
            continue
        if left == right or left in right or right in left:
            continue
        out.append((left, right))
    return out


def shared_root(a: str, b: str) -> tuple | None:
    """派生 check: a and b share a root (free or bound, allowing root
    spelling variants) and at least one carries a real derivational affix.
    Pure inflectional difference or pure vowel change does not count."""
    best = None
    for pa, ra, sa in _decompositions(a):
        for pb, rb, sb in _decompositions(b):
            tag = _roots_match(ra, rb)
            if not tag:
                continue
            affixes_a = ([pa] if pa else []) + sa
            affixes_b = ([pb] if pb else []) + sb
            if affixes_a == affixes_b or (not affixes_a and not affixes_b):
                continue
            da = [x for x in affixes_a if x not in INFLECTION_ENDINGS]
            db = [x for x in affixes_b if x not in INFLECTION_ENDINGS]
            if not da and not db:
                continue
            score = len(da) + len(db)
            root_repr = ra if len(ra) >= len(rb) else rb
            if best is None or score > best[0]:
                best = (score, tag, root_repr)
    if best is None:
        return None
    return best[1], best[2]


def affix_op(cur: str, nxt: str) -> tuple | None:
    """The actual affix operation linking cur and nxt, if any.
    Returns (kind, affix, direction): kind is 'prefix'|'suffix'|
    'alternation'; direction is 'forward' or 'reverse'."""
    # Very short words: only a pure single-prefix strip (await<-wait) or a
    # suffix strip where the short stem IS the whole base (inward<-in).
    if min(len(cur), len(nxt)) < 3:
        short = cur if len(cur) < len(nxt) else nxt
        long_ = nxt if len(cur) < len(nxt) else cur
        if len(short) < 2:
            return None
        if long_ == "a" + short:
            return ("prefix", "a", "reverse" if long_ is nxt else "forward")
        if long_.startswith(short):
            tail = long_[len(short):]
            if tail in FORMATION_SUFFIXES:
                return ("suffix", tail, "reverse" if long_ is nxt else "forward")
        return None
    for longer, shorter, direction in (
        (nxt, cur, "forward"),
        (cur, nxt, "reverse"),
    ):
        if len(longer) < len(shorter):
            continue
        equal = len(longer) == len(shorter)
        for stem in _formation_stems(shorter):
            start = longer.find(stem)
            while start != -1:
                pre = longer[:start].rstrip("-")
                rest = longer[start + len(stem):]
                if equal:
                    # Equal length: only a same-length suffix substitution
                    # on the tail counts (possible->possibly drops -le for
                    # -ly); a prefix on equal length is impossible.
                    if pre == "" and len(rest) <= len(shorter) - len(stem):
                        delta = shorter[len(stem):]
                        if delta and delta != rest and rest in FORMATION_SUFFIXES:
                            return ("suffix", rest, direction)
                    start = longer.find(stem, start + 1)
                    continue
                if pre in FORMATION_PREFIXES and rest in INFLECTION_ENDINGS:
                    return ("prefix", pre, direction)
                if pre == "" and _suffix_chain_ok(rest):
                    suffix = rest
                    for s in sorted(FORMATION_SUFFIXES, key=len, reverse=True):
                        if rest.endswith(s) or (rest + "e").endswith(s):
                            suffix = s
                            break
                    return ("suffix", suffix, direction)
                start = longer.find(stem, start + 1)
    if _alternation_hit(cur, nxt):
        return ("alternation", _alternation_hit(cur, nxt), "alt")
    return None


def affix_kin(a: str, b: str) -> bool:
    """True when a and b differ by exactly a whitelisted affix operation
    with orthographic stem adjustment, including equal-length suffix
    substitution."""
    return affix_op(a, b) is not None


def _step_kind(cur: str, nxt: str) -> str:
    op = affix_op(cur, nxt)
    if not op:
        return "kin"
    if op[0] == "alternation":
        return "alt"
    if len(nxt) == len(cur):
        return "affix"
    return "affix_reverse" if op[2] == "reverse" else "affix"


def _describe_step(cur: str, nxt: str, kind: str) -> str:
    """Render the operation performed along the path cur -> nxt."""
    if kind == "kin":
        return f"{nxt} (kin: stem change)"
    op = affix_op(cur, nxt)
    if not op:
        return f"{nxt} ({kind}?)"
    affix_kind, affix, direction = op
    if affix_kind == "alternation":
        return f"{nxt} (alt:{affix})"
    mark = f"-{affix}" if affix_kind == "suffix" else f"{affix}-"
    if len(cur) == len(nxt):
        return f"{nxt} ({mark} swap)"
    if len(nxt) > len(cur):
        return f"{nxt} ({mark} removed)"
    return f"{nxt} ({mark} added)"


@lru_cache(maxsize=1)
def _formation_index() -> dict:
    """The compact word-formation evidence index (see
    scripts/build_formation_index.py for sources, hashes and licences)."""
    return json.loads(FORMATION_INDEX.read_text(encoding="utf-8"))


class _SqliteMap:
    """dict-like read-only view over a ``kv(form, val)`` sqlite table
    (val = comma-joined strings). Only ``get``/``__contains__`` —
    everything the router needs — so lookups cost a point query, never
    a full materialization. Results memoize: BFS revisits the same rows
    hundreds of times and an uncached point query per pair would blow
    the 0.5s formation budget (v2 kept the whole map in RAM; this only
    materializes the rows actually touched)."""

    __slots__ = ("_conn", "_table", "_cache")
    _MISS = object()

    def __init__(self, conn, table: str):
        self._conn = conn
        self._table = table
        self._cache = {}

    def get(self, key, default=None):
        cached = self._cache.get(key, self._MISS)
        if cached is self._MISS:
            row = self._conn.execute(
                f"SELECT val FROM {self._table} WHERE form=?", (key,)
            ).fetchone()
            cached = (frozenset(row[0].split(",")) if row and row[0]
                      else frozenset()) if row is not None else None
            self._cache[key] = cached
        return default if cached is None else cached

    def __contains__(self, key) -> bool:
        if key in self._cache:
            return self._cache[key] is not None
        return self.get(key) is not None


class _InflectionRows:
    """form -> {lemma: set(categories)} backed by sqlite
    ``infl_rows(form, lemma, cat)``. Same memoization contract as
    _SqliteMap."""

    __slots__ = ("_conn", "_cache")
    _MISS = object()

    def __init__(self, conn):
        self._conn = conn
        self._cache = {}

    def get(self, key, default=None):
        cached = self._cache.get(key, self._MISS)
        if cached is self._MISS:
            rows = self._conn.execute(
                "SELECT lemma, cat FROM infl_rows WHERE form=?", (key,)
            ).fetchall()
            if not rows:
                cached = None
            else:
                cached = defaultdict(set)
                for lemma, cat in rows:
                    cached[lemma].add(cat)
            self._cache[key] = cached
        return default if cached is None else cached


class _FormationStatic:
    """Per-profile shared router state.

    Big index maps (derivational neighbours, inflection lemmas/rows,
    lemma POS, self-lemma set, WFF types) live in a sqlite cache db —
    ``data/.formation_cache/<fingerprint>/index.sqlite`` — rebuilt from
    the checked-in ``formation_index.json`` whenever the input
    fingerprint changes. Point lookups stay O(ms); nothing pays the
    36MB JSON parse on a warm cache. Small derived structures (family
    tables, WFF lists, base/lexicon sets) are per-field pickles in the
    same directory. Teacher events never touch this layer — they are
    the FormationRouter's thin overlay."""

    _SQLITE_FIELDS = {
        "mn_neighbours", "mn_inflections", "inflection_rows",
        "lemma_pos", "wff_types", "mn_self_lemmas",
    }
    _PICKLE_FIELDS = {
        "mn_comparisons", "wff_words", "wff_sections",
        "wff_section_words", "wff_compounds", "family_list",
        "_family_pos", "explicit_family", "base", "blocked", "lexicon",
        "country_tokens",
    }
    _FIELDS = _SQLITE_FIELDS | _PICKLE_FIELDS

    def __init__(self, profile: str, cache_dir: Path, db_path: Path):
        self.__dict__["profile"] = profile
        self.__dict__["_cache_dir"] = cache_dir
        self.__dict__["_db_path"] = db_path
        self.__dict__["_conn"] = None
        self.__dict__["_loaded"] = {}

    def __getattr__(self, name: str):
        loaded = self.__dict__["_loaded"]
        if name in loaded:
            return loaded[name]
        if name not in self._FIELDS:
            raise AttributeError(name)
        if name in self._SQLITE_FIELDS:
            value = self._sqlite_field(name)
        else:
            value = self._pickle_field(name)
        loaded[name] = value
        return value

    # -- sqlite-backed fields -------------------------------------------
    def _db(self):
        conn = self.__dict__["_conn"]
        if conn is None:
            conn = self._open_db()
            self.__dict__["_conn"] = conn
        return conn

    def _open_db(self):
        db_path = self.__dict__["_db_path"]
        if not db_path.is_file():
            self._build_db(db_path)
        return sqlite3.connect(str(db_path))

    def _sqlite_field(self, name: str):
        conn = self._db()
        if name == "mn_neighbours":
            return _SqliteMap(conn, "derivational")
        if name == "mn_inflections":
            return _SqliteMap(conn, "lemmas")
        if name == "inflection_rows":
            return _InflectionRows(conn)
        if name == "lemma_pos":
            return _SqliteMap(conn, "lemma_pos")
        if name == "wff_types":
            return _SqliteMap(conn, "wff_types")
        if name == "mn_self_lemmas":
            return _SqliteMap(conn, "self_lemmas")
        raise AttributeError(name)

    def _build_db(self, db_path: Path):
        """One-time materialization of the checked-in index into sqlite.
        Runs inside a cache dir keyed by input fingerprints; the JSON
        remains the reproducible source of truth."""
        index = _formation_index()
        db_path.parent.mkdir(parents=True, exist_ok=True)
        tmp = db_path.with_suffix(".tmp")
        conn = sqlite3.connect(str(tmp))
        try:
            conn.executescript(
                """
                CREATE TABLE derivational (form TEXT PRIMARY KEY, val TEXT);
                CREATE TABLE lemmas       (form TEXT PRIMARY KEY, val TEXT);
                CREATE TABLE lemma_pos    (form TEXT PRIMARY KEY, val TEXT);
                CREATE TABLE wff_types    (form TEXT PRIMARY KEY, val TEXT);
                CREATE TABLE self_lemmas  (form TEXT PRIMARY KEY, val TEXT);
                CREATE TABLE infl_rows    (form TEXT, lemma TEXT, cat TEXT);
                CREATE INDEX infl_rows_form ON infl_rows(form);
                """
            )
            join = ",".join
            conn.executemany(
                "INSERT INTO derivational VALUES (?, ?)",
                ((w, join(sorted(hits)))
                 for w, hits in index["derivational"].items()))
            conn.executemany(
                "INSERT INTO lemmas VALUES (?, ?)",
                ((w, join(sorted(lemmas)))
                 for w, lemmas in index["lemmas"].items()))
            conn.executemany(
                "INSERT INTO lemma_pos VALUES (?, ?)",
                ((w, join(sorted(pos)))
                 for w, pos in index["lemma_pos"].items()))
            conn.executemany(
                "INSERT INTO wff_types VALUES (?, ?)",
                ((w, join(sorted(types)))
                 for w, types in index["wff_types"].items()))
            conn.executemany(
                "INSERT INTO self_lemmas VALUES (?, '')",
                ((w,) for w in index["self_lemmas"]))
            conn.executemany(
                "INSERT INTO infl_rows VALUES (?, ?, ?)",
                ((w, lemma, cat)
                 for w, rows in index["inflection_rows"].items()
                 for lemma, cat in rows))
            conn.commit()
        finally:
            conn.close()
        tmp.rename(db_path)

    # -- pickle-backed fields -------------------------------------------
    def _pickle_field(self, name: str):
        cache = (self.__dict__["_cache_dir"]
                 / f"{self.__dict__['profile']}-{name}.pickle")
        if cache.is_file():
            try:
                return pickle.loads(cache.read_bytes())
            except Exception:
                pass
        value = getattr(self, f"_build_{name}")()
        try:
            cache.parent.mkdir(parents=True, exist_ok=True)
            cache.write_bytes(pickle.dumps(value, protocol=4))
        except OSError:
            pass  # cache write is best-effort; correctness never needs it
        return value

    # -- builders -------------------------------------------------------
    def _build_mn_comparisons(self):
        return {
            frozenset(pair) for pair in _formation_index()["comparisons"]
        }

    def _build_wff_words(self):
        return _formation_index()["wff_words"]

    def _build_wff_sections(self):
        return _formation_index()["wff_sections"]

    def _build_wff_section_words(self):
        section_words: dict[int, set[str]] = defaultdict(set)
        for position, sections in enumerate(self.wff_sections):
            word = self.wff_words[position]
            for section in sections:
                section_words[section].add(word)
        return section_words

    def _build_wff_compounds(self):
        return _formation_index()["wff_compounds"]

    def _build_country_tokens(self):
        return set(
            _formation_index()["profiles"][self.profile]["country_tokens"])

    def _build_family_list(self):
        families = _formation_index()["profiles"][self.profile]["families"]
        for family in families:
            family["catvar_set"] = set(family.get("catvar") or ())
        return families

    def _build__family_pos(self):
        family_pos: dict[str, list[int]] = defaultdict(list)
        for position, family in enumerate(self.family_list):
            for member in family["members"]:
                family_pos[member].append(position)
        return family_pos

    def _build_explicit_family(self):
        return load_library(self.profile)["explicit_family"]

    def _build_base(self):
        library = load_library(self.profile)
        return frozenset(
            word for word, info in library["word_info"].items()
            if info["category"] in {"curriculum", "supplement"}
        ) | frozenset(CONTRACTIONS) | self.country_tokens | (
            # Seed gaps verified against the printed PDFs (2026-10-07):
            # 'i' is a printed headword in both standards; the
            # parenthetical variants restored by apply_printed_variants.py
            # are listed curriculum items.
            {"i"} | {
                alias
                for entry in json.loads(
                    (ROOT / "data" / f"printed_variants_{self.profile}.json")
                    .read_text()
                )["entries"]
                for variant in entry["variants"]
                for alias in entry_aliases(variant)
            }
        )

    def _build_blocked(self):
        blocked = set()
        corrections = json.loads(
            FAMILY_LINK_CORRECTIONS.read_text())["entries"]
        for item in corrections:
            if self.profile in item["profiles"]:
                blocked.add(
                    frozenset((item["word"], item["previous_head"])))
        return blocked

    def _build_lexicon(self):
        # Broad lexicon: every word a curated source recognises. Gates
        # review-tier affix remainders so a MorphyNet ghost lemma
        # (shes->she, resent->resend) cannot manufacture a plausible split.
        return frozenset(
            set(self.base)
            | set(self.explicit_family)
            | set(self.wff_words)
            | {member for family in self.family_list
               for member in family["members"]}
        )


_FORMATION_STATIC: dict[str, _FormationStatic] = {}
_FORMATION_CACHE_DIR = ROOT / "data" / ".formation_cache"


def _formation_static(profile: str) -> _FormationStatic:
    """Shared static router layer, cached per profile. The on-disk
    fingerprint is mtime+size of every input file (index JSON, link
    corrections, printed variants, country table); any change rebuilds
    derived pickles automatically."""
    cached = _FORMATION_STATIC.get(profile)
    if cached is not None:
        return cached

    def _sig(path: Path) -> str:
        try:
            stat = path.stat()
        except OSError:
            return "missing"
        return f"{stat.st_mtime_ns}:{stat.st_size}"

    # The sqlite db depends only on the index JSON, so it is keyed by the
    # index signature alone (shared across profiles); the small pickle
    # fields live in a directory named by the full fingerprint.
    index_sig = _sig(FORMATION_INDEX)
    key = (
        profile,
        index_sig,
        _sig(FAMILY_LINK_CORRECTIONS),
        _sig(ROOT / "data" / f"printed_variants_{profile}.json"),
        _sig(ROOT / "data" / f"country_table_{profile}.json"),
        # Library data the static layer consumes:
        _sig(ROOT / "data" / "word_families_3000.json"
             if profile == "3000" else ROOT / "data" / "word_families.json"),
    )
    def _fp(parts) -> str:
        return hashlib.sha256(repr(parts).encode()).hexdigest()[:16]
    db_path = _FORMATION_CACHE_DIR / f"index-{_fp(index_sig)}.sqlite"
    cache_dir = _FORMATION_CACHE_DIR / _fp(key)
    static = _FormationStatic(profile, cache_dir, db_path)
    _FORMATION_STATIC[profile] = static
    return static


class FormationRouter:
    """Fail-closed word-formation router (Owner policy, 2026-10-07).

    ``decide(word)`` returns auto/review/oov:

    - auto  : every formation edge is attested by a meaning-grouped source
              (WFF same section, the profile's curated family table, or an
              owner ruling). Inflection edges need no attestation.
    - review: a plausible path exists only through untrusted evidence
              (MorphyNet, catvar) or a string-level candidate — the word
              must go to the AI audit, never to the teacher as unexplained
              OOV and never auto-allowed.
    - oov   : no plausible formation path from any source.
    """

    MAX_DEPTH = MAX_FORMATION_DEPTH
    MIN_PART = MIN_COMPOUND_PART

    def __init__(self, profile: str, library: dict, evolution: EvolutionState):
        self.profile = profile
        self._static = _formation_static(profile)
        # Static index maps are proxied lazily through __getattr__ so a
        # router that is built but never queried pays nothing.
        # -- thin event overlay ---------------------------------------
        # base: static base plus teacher-approved words minus rejected
        # ones; blocked: static correction pairs plus/minus event pairs.
        # Copied once per events state (~10k entries, milliseconds) so the
        # shared static sets are never mutated.
        added: set[str] = set()
        removed: set[str] = set()
        block_add: set[frozenset] = set()
        block_del: set[frozenset] = set()
        for event in evolution.active_events:
            action = event.get("action", "")
            if event.get("profile") != profile or not event.get("word"):
                continue
            word = word_key(event["word"])
            targets = set()
            if event.get("root"):
                targets.add(word_key(event["root"]))
            for part in event.get("parts") or []:
                targets.add(word_key(part))
            if action in {"approve_derived", "approve_compound",
                          "approve_abbreviation"}:
                if event.get("surface") and event["surface"] != event["word"]:
                    continue
                added.add(word)
                block_del |= {frozenset((word, t)) for t in targets}
            elif action in {"reject_derived", "reject_compound",
                            "reject_abbreviation"}:
                block_add |= {frozenset((word, t)) for t in targets}
                removed.add(word)
        self.base = (set(self._static.base) | added) - removed
        self.blocked = (
            (set(self._static.blocked) | block_add) - block_del)
        self.short_forms = {
            word_key(event["word"]): word_key(event["expansion"])
            for event in evolution.active_events
            if event.get("profile") == profile
            and event.get("action") == "approve_abbreviation"
            and event.get("expansion") and not event.get("surface")
        }
        # Broad lexicon: static lexicon plus overlay deltas. Lazy —
        # only built when the review tier needs it.
        self._lexicon: frozenset | None = None
        self._overlay_added = added
        self._overlay_removed = removed
        self._skeleton_index: dict[str, set[str]] | None = None
        self._skeleton_bases: list[str] | None = None
        # Warm the static layer once per router so the 0.5s per-word
        # budget measures the search itself, never cold pickle/sqlite
        # loads (v2 kept all maps in RAM, so its budget never saw I/O).
        for field in sorted(_FormationStatic._FIELDS):
            getattr(self._static, field)

    def __getattr__(self, name: str):
        if name in _FormationStatic._FIELDS:
            return getattr(self._static, name)
        raise AttributeError(name)

    @property
    def lexicon(self) -> frozenset:
        if self._lexicon is None:
            self._lexicon = (
                (set(self._static.lexicon) | self._overlay_added)
                - self._overlay_removed
            )
        return self._lexicon

    # -- data ----------------------------------------------------------
    @lru_cache(maxsize=None)
    def _wff_of(self, word: str) -> set[int]:
        position = bisect.bisect_left(self.wff_words, word)
        if position < len(self.wff_words) and self.wff_words[position] == word:
            return set(self.wff_sections[position])
        return set()

    @lru_cache(maxsize=None)
    def _pair_kind(self, a: str, b: str) -> str | None:
        """family/catvar membership of the (a, b) pair: 'catvar' when
        either endpoint is catvar-sourced in a family they share, 'family'
        when a shared family is fully curated, None when they share none."""
        curated = False
        for position in self._family_pos.get(a, ()):
            family = self.family_list[position]
            if b not in set(family["members"]) - {a}:
                continue
            if a in family["catvar_set"] or b in family["catvar_set"]:
                return "catvar"
            curated = True
        return "family" if curated else None

    @lru_cache(maxsize=None)
    def _family_of(self, word: str) -> set[str]:
        out = set()
        for position in self._family_pos.get(word, ()):
            out |= set(self.family_list[position]["members"])
        out.discard(word)
        return out

    # -- inflection ----------------------------------------------------
    _INFLECTION_REQUIRED_POS = {
        "n_pl": {"n"}, "n_other": {"n"},
        "v_ing": {"v"}, "v_ed": {"v"}, "v_s": {"v"}, "v_other": {"v"},
        "adj_cmpr": {"adj", "adv"}, "adj_sprl": {"adj", "adv"},
    }

    def _lemma_pos_ok(self, lemma: str, required: set[str]) -> bool:
        """POS gate for a lemma edge (Owner 2026-10-07 follow-up): the
        lemma must actually carry the POS the inflection needs — WFF word
        types are authoritative when WFF lists the lemma (hen is nC only,
        so MorphyNet's extrapolated hen-as-verb paradigm cannot licence
        'henning'); lemmas outside WFF fall back to MorphyNet self-row
        POS. Unknown-in-both means the edge cannot auto."""
        wff = self.wff_types.get(lemma)
        if wff is not None:
            return bool(required & wff)
        return bool(required & self.lemma_pos.get(lemma, set()))

    def _rule_generated_category(self, word: str, lemma: str) -> str | None:
        """The inflection category when word is produced from lemma by the
        regular English inflection rules (doubling, silent-e, y→i), or
        None when only a dictionary row claims the pair."""
        if word in forward_inflections(lemma):
            if word.endswith("ing"):
                return "v_ing"
            if word.endswith("ed"):
                return "v_ed"
            return "s"
        if word in comparative_forms(lemma):
            return "adj_cmpr" if word.endswith("er") else "adj_sprl"
        return None

    def lemma_edge_ok(self, word: str, lemma: str) -> bool:
        """True when the word→lemma inflection edge may carry an auto
        decision: (a) the form is produced by regular inflection rules
        from the lemma, is a listed irregular, or is an MN-attested
        paradigm cell; (b) the lemma has the POS that inflection requires
        (-ing/-ed/-s3sg need a verb, plural -s a noun, -er/-est an
        adjective/adverb) per WFF word types, else MorphyNet self rows."""
        categories = set(self.inflection_rows.get(word, {}).get(lemma, ()))
        rule_category = self._rule_generated_category(word, lemma)
        if rule_category == "s" and not categories:
            # An -s/-es ending is plural (noun) or 3sg (verb) — either
            # suffices; MN rows name the actual category when known.
            categories = {"s"}
        elif rule_category and rule_category not in categories:
            categories.add(rule_category)
        if lemma == IRREGULAR_INFLECTIONS.get(word) or (
            word.endswith("selves") and lemma.endswith("self")
            and word[:-6] == lemma[:-4]
        ):
            # Reviewed irregular tables and the -self -> -selves reflexive
            # suppletion count as listed irregulars; both still need a
            # lemma of a content POS — reflexive pronouns (yourself) carry
            # none in either source, so a base lemma suffices there.
            if lemma in self.base and lemma.endswith("self"):
                return True
            categories.add("irregular")
        if not categories:
            return False
        if "irregular" in categories:
            # Reviewed irregular tables still need a lemma of a content POS.
            return self._lemma_pos_ok(lemma, {"n", "v", "adj", "adv"})
        required: set[str] = set()
        for category in categories:
            if category == "s":
                required |= {"n", "v"}
            else:
                required |= self._INFLECTION_REQUIRED_POS.get(category, set())
        return self._lemma_pos_ok(lemma, required)

    @lru_cache(maxsize=None)
    def lemmas(self, word: str) -> set[str]:
        out = set()
        if word in IRREGULAR_INFLECTIONS:
            out.add(IRREGULAR_INFLECTIONS[word])
        for candidate in inflection_candidates(word):
            if word in forward_inflections(candidate):
                out.add(candidate)
            elif (
                word.endswith("selves") and candidate.endswith("self")
                and word[:-6] == candidate[:-4]
            ):
                # -self -> -selves is a real inflectional suppletion
                # (yourself -> yourselves), just like -f -> -ves.
                out.add(candidate)
        out |= self.mn_inflections.get(word, set())
        return {lemma for lemma in out if lemma != word}

    def comparison_lemmas(self, word: str) -> set[str]:
        """Regular -er/-est comparatives are inflections for the auto
        decision. A rule-generated reading is accepted only when MorphyNet
        attests the CMPR pair, or the word is not its own dictionary lemma
        (hammer/corner/matter never count as comparatives)."""
        out = set()
        generated = set()
        for suffix in ("er", "est"):
            if word.endswith(suffix) and len(word) - len(suffix) >= 2:
                stem = word[:-len(suffix)]
                candidates = {stem, stem + "e"}
                if stem.endswith("i"):
                    candidates.add(stem[:-1] + "y")
                if len(stem) > 2 and stem[-1] == stem[-2]:
                    candidates.add(stem[:-1])
                for base in candidates:
                    if len(base) >= 2 and word in comparative_forms(base):
                        generated.add(base)
        for base in generated:
            if frozenset((word, base)) in self.mn_comparisons:
                out.add(base)
            elif word not in self.mn_self_lemmas:
                out.add(base)
        return out

    # -- meaning attestation ---------------------------------------------
    @lru_cache(maxsize=None)
    def attestation(self, a: str, b: str) -> set[str]:
        """Sources claiming a and b are meaning-related:
        'wff' (same WFF section), 'mn' (MorphyNet edge, inflectional row or
        non-self ADJ lemma), 'owner' (owner ruling), 'family' (curated
        family table), 'catvar' (family table, catvar provenance only)."""
        out = set()
        if b in self.mn_neighbours.get(a, ()) or a in self.mn_neighbours.get(b, ()):
            out.add("mn")
        if b in self.mn_inflections.get(a, ()) or a in self.mn_inflections.get(b, ()):
            out.add("mn")
        if self._wff_of(a) & self._wff_of(b):
            out.add("wff")
        if frozenset((a, b)) in FORMATION_OWNER_APPROVED:
            out.add("owner")
        kind = self._pair_kind(a, b)
        if kind:
            out.add(kind)
        return out

    def _curated_attestation(self, a: str, b: str) -> set[str]:
        """The auto-trusted subset: wff/family/owner. MorphyNet is
        auto-extracted from Wiktionary etymology (banner~ban, tender~tend
        are mn-only false links); catvar is a spelling-variant table."""
        return self.attestation(a, b) - {"mn", "catvar"}

    def _root_edge_ok(self, cur: str, nxt: str) -> str | None:
        """Bound-root derivation edge: shared root + real affix difference
        + curated attestation + not a known split."""
        if frozenset((cur, nxt)) in FORMATION_MEANING_SPLIT:
            return None
        if frozenset((cur, nxt)) in self.blocked:
            return None
        hit = shared_root(cur, nxt)
        if not hit:
            return None
        att = self._curated_attestation(cur, nxt)
        if not att:
            return None
        return f"{hit[0]}:{hit[1]}[{'+'.join(sorted(att))}]"

    # -- candidate generation ---------------------------------------------
    @lru_cache(maxsize=None)
    def _candidates(self, node: str) -> set[str]:
        """Words a source claims are related to node. Discovery only."""
        cands = set(self.mn_neighbours.get(node, ()))
        cands |= self._family_of(node)
        cands |= self.lemmas(node)
        for form in {node} | self.lemmas(node):
            for section in self._wff_of(form):
                cands |= self.wff_section_words[section]
        cands.discard(node)
        return cands

    def _compound_splits(self, word: str) -> list[list[str]]:
        splits = [list(split) for split in self.wff_compounds.get(word, [])]
        if "-" in word:
            split = [p for p in word.split("-") if p]
            if split not in splits:
                splits.append(split)
        return splits

    def _unattested_compound(self, word: str) -> list | None:
        """Two-part clean split, each part reachable, no source
        attestation: semantic compositionality is the AI's call
        (breakthrough yes, carpet no)."""
        if word in FORMATION_COMPOUND_FALSE:
            return None
        best = None
        for i in range(MIN_COMPOUND_PART, len(word) - MIN_COMPOUND_PART + 1):
            left, right = word[:i], word[i:]
            if "'" in left or "'" in right:
                continue
            if left == right or left in right or right in left:
                continue
            if self.reachable(left) is None or self.reachable(right) is None:
                continue
            if best is None or min(len(left), len(right)) > min(len(best[0]), len(best[1])):
                best = [left, right]
        return best

    def _clipping_candidate(self, word: str) -> str | None:
        """缩略法 candidate: a strict >=2-char prefix of a WFF section
        co-member where the dropped tail is substantial and not a
        whitelisted suffix."""
        if len(word) < 2:
            return None
        best = None
        for section in self._wff_of(word):
            for member in self.wff_section_words[section]:
                if member == word or len(member) <= len(word):
                    continue
                if not member.startswith(word):
                    continue
                tail = member[len(word):]
                # mom<-momism is derivation, not a clip; ev<-eve drops only 'e'.
                if len(tail) < 3 or tail in FORMATION_SUFFIXES:
                    continue
                if len(word) * 2 > len(member):
                    continue
                if best is None or (member in self.base) > (best in self.base) or (
                    member in self.base == best in self.base and len(member) < len(best)
                ):
                    best = member
        return best

    @lru_cache(maxsize=None)
    def _root_candidate(self, word: str) -> str | None:
        """Review fallback: shared root + real affix difference with a
        reachable base word, but no meaning attestation — an AI meaning
        check is needed (native~nation style)."""
        if word in FORMATION_FALSE_PREFIX_SPLITS:
            return None
        if self._skeleton_index is None:
            # Base words indexed by their 4-consonant runs: a cheap
            # prefilter for shared_root without decomposing the whole base.
            self._skeleton_index = defaultdict(set)
            for cand in self.base:
                skel = _consonant_skeleton(cand)
                for i in range(max(0, len(skel) - 3)):
                    self._skeleton_index[skel[i:i + 4]].add(cand)
        wskel = _consonant_skeleton(word)
        pool = set(self._candidates(word))
        for i in range(max(0, len(wskel) - 3)):
            pool |= self._skeleton_index.get(wskel[i:i + 4], set())
        pool -= self._static.country_tokens
        best = None
        for cand in pool:
            if cand == word or cand in FORMATION_FALSE_PREFIX_SPLITS:
                continue
            if frozenset((word, cand)) in FORMATION_MEANING_SPLIT:
                continue
            if frozenset((word, cand)) in self.blocked:
                continue
            if self.reachable(cand) is None:
                continue
            hit = None
            for pa, ra, sa in _decompositions(word):
                for pb, rb, sb in _decompositions(cand):
                    if not _roots_match(ra, rb):
                        continue
                    if max(len(ra), len(rb)) < 4:
                        continue
                    aff_a = ([pa] if pa else []) + sa
                    aff_b = ([pb] if pb else []) + sb
                    if not aff_a or not aff_b:
                        continue
                    hit = (_roots_match(ra, rb), ra if len(ra) >= len(rb) else rb)
                    break
                if hit:
                    break
            if not hit:
                continue
            att = self.attestation(word, cand)
            if att - {"catvar"}:
                continue  # attested pairs are handled as real edges
            tag = f"{word} <- {cand} ({hit[0]}:{hit[1]}"
            tag += f" [{'+'.join(sorted(att))}]" if att else " [unattested]"
            tag += ")"
            key = (bool(att), len(hit[1]))
            if best is None or key > best[2]:
                best = (tag, cand, key)
        return best[0] if best else None

    def _prefix_strip(self, word: str) -> tuple | None:
        """Productive prefix + base word, unattested by any source."""
        if len(word) < 5:
            return None
        for prefix in sorted(FORMATION_PREFIXES, key=len, reverse=True):
            if not word.startswith(prefix) or len(word) - len(prefix) < 3:
                continue
            if word in FORMATION_FALSE_PREFIX_SPLITS:
                continue
            rest = word[len(prefix):]
            if rest in self.base:
                return prefix, rest
        return None

    def _abbreviation_candidate(self, word: str) -> str | None:
        """dr->doctor style abbreviation: explicit-family head is a base
        word and the word is a consonant skeleton or marked short form of
        it (drops at least as many letters as it keeps)."""
        if not 2 <= len(word) <= 5:
            return None
        info = self.explicit_family.get(word)
        if not info:
            return None
        head = (info.get("family_head") or "").lower()
        if not head or head not in self.base or len(head) <= len(word):
            return None
        it = iter(head)
        is_subseq = all(ch in it for ch in word)
        is_prefix = head.startswith(word)
        if (is_subseq or is_prefix) and len(head) - len(word) >= len(word):
            return head
        return None

    # -- reachability over real operations --------------------------------
    def reachable(self, word: str) -> tuple | None:
        """Public wrapper with a cycle guard for compound part checks."""
        return self._reachable(word, frozenset())

    @lru_cache(maxsize=None)
    def _reachable(self, word: str, guard: frozenset = frozenset()) -> tuple | None:
        """BFS over inflection, affix, kin and compound steps where every
        non-inflection edge carries curated attestation."""
        if word in guard:
            return None
        if word in self.base:
            return (), frozenset()
        frontier = [(word, ())]
        seen = {word}
        best_kin_hit = None
        for _ in range(MAX_FORMATION_DEPTH):
            nxt = []
            kin_hits = []
            for cur, path in frontier:
                for lemma in self.lemmas(cur):
                    if frozenset((cur, lemma)) in self.blocked or lemma in seen:
                        continue
                    if frozenset((cur, lemma)) in FORMATION_MEANING_SPLIT:
                        continue
                    if not self.lemma_edge_ok(cur, lemma):
                        # Ghost paradigm edges (henning <- hen when hen is
                        # a noun-only WFF entry) cannot carry an auto
                        # decision; the plausible tier still sees them.
                        continue
                    step = ("inflection", lemma)
                    if lemma in self.base:
                        return path + (step,), frozenset()
                    seen.add(lemma)
                    nxt.append((lemma, path + (step,)))
                for cand in self._candidates(cur):
                    if cand in seen or frozenset((cur, cand)) in self.blocked:
                        continue
                    if frozenset((cur, cand)) in self.mn_comparisons:
                        continue  # comparative is inflection, not formation
                    if not self._curated_attestation(cur, cand):
                        continue
                    if frozenset((cur, cand)) in FORMATION_MEANING_SPLIT:
                        continue
                    if not affix_kin(cur, cand):
                        if spelling_variant(cur, cand):
                            step = ("variant", cand)
                            if cand in self.base:
                                return path + (step,), frozenset()
                            seen.add(cand)
                            nxt.append((cand, path + (step,)))
                        else:
                            root_tag = self._root_edge_ok(cur, cand)
                            if root_tag:
                                step = ("root", cand, root_tag)
                                if cand in self.base:
                                    return path + (step,), frozenset({"root"})
                                seen.add(cand)
                                nxt.append((cand, path + (step,)))
                        continue
                    kind = _step_kind(cur, cand)
                    step = (kind, cand)
                    if cand in self.base:
                        if kind == "kin":
                            kin_hits.append(path + (step,))
                        elif kind == "alt":
                            return path + (step,), frozenset({"alt"})
                        else:
                            return path + (step,), frozenset()
                    else:
                        seen.add(cand)
                        nxt.append((cand, path + (step,)))
                # Compounding: every part must be a base word (or an
                # -ll-reduction of one) and the (compound, part) link must
                # be curated-attested. Unattested splits go to review.
                for l_raw, r_raw in _compound_clean(cur):
                    left = l_raw if l_raw in self.base else (
                        l_raw + "l" if l_raw + "l" in FORMATION_LL_REDUCIBLE
                        and l_raw + "l" in self.base else None)
                    right = r_raw if r_raw in self.base else (
                        r_raw + "l" if r_raw + "l" in FORMATION_LL_REDUCIBLE
                        and r_raw + "l" in self.base else None)
                    if left is None or right is None:
                        continue
                    if left in guard or right in guard or left == cur or right == cur:
                        continue
                    if cur in FORMATION_COMPOUND_FALSE:
                        continue
                    if (frozenset((cur, left)) in FORMATION_MEANING_SPLIT
                            or frozenset((cur, right)) in FORMATION_MEANING_SPLIT):
                        continue
                    att = (self._curated_attestation(cur, left) |
                           self._curated_attestation(cur, right))
                    if not att:
                        continue
                    step = ("compound", f"{left}+{right}")
                    flags = {"compound"}
                    if left != l_raw or right != r_raw:
                        flags.add("ll_reduction")
                    return path + (step,), flags
                for split in self._compound_splits(cur):
                    if len(split) < 2 or any(len(p) < MIN_COMPOUND_PART for p in split):
                        continue
                    resolved = []
                    ok = True
                    for part in split:
                        hit = part
                        if self._reachable(part, guard | {word, cur}) is None:
                            hit = None
                            for cand in (part + "l",):
                                if cand in self.base or (
                                    _compound_stem(cand) == part
                                    and self._reachable(cand, guard | {word, cur}) is not None
                                ):
                                    hit = cand
                                    break
                            if hit is None:
                                ok = False
                                break
                        resolved.append(hit)
                    if not ok:
                        continue
                    if any(p in guard or p == cur for p in resolved):
                        continue
                    inner_guard = guard | {word, cur}
                    if all(self._reachable(p, inner_guard) is not None for p in resolved):
                        step = ("compound", "+".join(resolved))
                        return path + (step,), frozenset({"compound"})
                # Inside a derivation chain a clean compound of two BASE
                # words can be an intermediate (fulfill = full+fill inside
                # fulfil's path); the link still needs curated attestation.
                if path:
                    for i in range(MIN_COMPOUND_PART, len(cur) - MIN_COMPOUND_PART + 1):
                        left, right = cur[:i], cur[i:]
                        if "'" in left or "'" in right or left in guard or right in guard:
                            continue
                        res_left = left if left in self.base else (
                            left + "l" if left + "l" in self.base
                            and left + "l" in FORMATION_LL_REDUCIBLE else None)
                        res_right = right if right in self.base else (
                            right + "l" if right + "l" in self.base
                            and right + "l" in FORMATION_LL_REDUCIBLE else None)
                        if res_left is None or res_right is None:
                            continue
                        if cur in FORMATION_COMPOUND_FALSE or (
                                frozenset((cur, res_left)) in FORMATION_MEANING_SPLIT
                                or frozenset((cur, res_right)) in FORMATION_MEANING_SPLIT):
                            continue
                        att = (self._curated_attestation(cur, res_left) |
                               self._curated_attestation(cur, res_right))
                        if not att:
                            continue
                        step = ("compound", f"{res_left}+{res_right}")
                        flags = {"compound", "unattested_split"}
                        if res_left != left or res_right != right:
                            flags.add("ll_reduction")
                        return path + (step,), flags
            if kin_hits and best_kin_hit is None:
                best_kin_hit = (min(kin_hits, key=len), frozenset({"kin"}))
            frontier = nxt
            if not frontier:
                break
        if best_kin_hit is not None:
            return best_kin_hit
        return None

    # -- review tier: any-source formation path ----------------------------
    def plausible(self, word: str) -> tuple | None:
        """Public wrapper: any-source formation path (review tier)."""
        return self._plausible(word, frozenset())

    @lru_cache(maxsize=None)
    def _plausible(self, word: str, guard: frozenset = frozenset()) -> tuple | None:
        """BFS mirroring _reachable, but the edge gate is ANY source
        attestation (mn/catvar included). A word with a formation path
        claimed by an untrusted source is a review item, not an
        unexplained OOV. MEANING_SPLIT and blocked pairs stay forbidden;
        mid-chain lemmas must exist in the broad lexicon."""
        if word in guard:
            return None
        if word in self.base:
            return (), frozenset()
        if word in FORMATION_FALSE_PREFIX_SPLITS:
            return None
        frontier = [(word, ())]
        seen = {word}
        for _ in range(MAX_FORMATION_DEPTH):
            nxt = []
            for cur, path in frontier:
                for lemma in self.lemmas(cur):
                    if lemma in seen or frozenset((cur, lemma)) in self.blocked:
                        continue
                    if frozenset((cur, lemma)) in FORMATION_MEANING_SPLIT:
                        continue
                    if lemma not in self.base and lemma not in self.lexicon:
                        continue
                    step = ("inflection", lemma)
                    if lemma in self.base:
                        return path + (step,), frozenset()
                    seen.add(lemma)
                    nxt.append((lemma, path + (step,)))
                for cand in self._candidates(cur):
                    if cand in seen or frozenset((cur, cand)) in self.blocked:
                        continue
                    if frozenset((cur, cand)) in self.mn_comparisons:
                        continue
                    if frozenset((cur, cand)) in FORMATION_MEANING_SPLIT:
                        continue
                    if not self.attestation(cur, cand):  # ANY source counts
                        continue
                    if not affix_kin(cur, cand):
                        if spelling_variant(cur, cand):
                            step = ("variant", cand)
                        else:
                            hit = shared_root(cur, cand)
                            if not hit:
                                continue
                            att = self.attestation(cur, cand)
                            step = ("root", cand,
                                    f"{hit[0]}:{hit[1]}[{'+'.join(sorted(att))}]")
                        if cand in self.base:
                            return path + (step,), frozenset()
                        seen.add(cand)
                        nxt.append((cand, path + (step,)))
                        continue
                    kind = _step_kind(cur, cand)
                    step = (kind, cand)
                    if cand in self.base:
                        return path + (step,), frozenset()
                    seen.add(cand)
                    nxt.append((cand, path + (step,)))
                for l_raw, r_raw in _compound_clean(cur):
                    parts = []
                    ok = True
                    for p_raw in (l_raw, r_raw):
                        p = p_raw if p_raw in self.base else (
                            p_raw + "l" if p_raw + "l" in FORMATION_LL_REDUCIBLE
                            and p_raw + "l" in self.base else None)
                        if p is None or p in guard or p == cur:
                            ok = False
                            break
                        parts.append(p)
                    if not ok or cur in FORMATION_COMPOUND_FALSE:
                        continue
                    if (frozenset((cur, parts[0])) in FORMATION_MEANING_SPLIT
                            or frozenset((cur, parts[1])) in FORMATION_MEANING_SPLIT):
                        continue
                    inner = guard | {word, cur}
                    if all(self._plausible(p, inner) is not None for p in parts):
                        return path + (("compound", "+".join(parts)),), frozenset()
            frontier = nxt
            if not frontier:
                break
        return None

    def _affix_chain_review(self, word: str) -> tuple | None:
        """Review fallback: one whitelisted prefix or suffix strip whose
        remainder is base / auto-reachable / plausible (dis+approval,
        pre+existing)."""
        if word in FORMATION_FALSE_PREFIX_SPLITS:
            return None
        for prefix in sorted(FORMATION_PREFIXES, key=len, reverse=True):
            if not word.startswith(prefix) or len(word) - len(prefix) < 3:
                continue
            rest = word[len(prefix):]
            if rest == word or frozenset((word, rest)) in FORMATION_MEANING_SPLIT:
                continue
            tag = None
            if rest in self.base:
                tag = "base"
            elif rest in self.lexicon and self.reachable(rest) is not None:
                tag = "auto"
            elif self.attestation(word, rest) and self.plausible(rest) is not None:
                tag = "plausible"
            if tag:
                return f"{word} <- {rest} ({prefix}- added; {tag} remainder)", rest
        for suffix in sorted(FORMATION_SUFFIXES, key=len, reverse=True):
            if not word.endswith(suffix) or len(word) - len(suffix) < 3:
                continue
            stem = word[:-len(suffix)]
            cands = {stem, stem + "e"}
            if len(stem) > 2 and stem[-1] == stem[-2]:
                cands.add(stem[:-1])
            if stem.endswith("i"):
                cands.add(stem[:-1] + "y")
            for rest in cands:
                if rest == word or len(rest) < 3:
                    continue
                if frozenset((word, rest)) in FORMATION_MEANING_SPLIT:
                    continue
                # Suffix strips always need a source claim: betty<-bet is
                # a name, not bet+ty.
                if not self.attestation(word, rest):
                    continue
                tag = None
                if rest in self.base:
                    tag = "base"
                elif self.reachable(rest) is not None:
                    tag = "auto"
                elif self.plausible(rest) is not None:
                    tag = "plausible"
                if tag:
                    return (f"{word} <- {rest} (-{suffix} added; "
                            f"{tag} remainder)", rest)
        return None

    # -- public -----------------------------------------------------------
    @lru_cache(maxsize=None)
    def evidence(self, word: str) -> dict:
        word = word.lower().replace("’", "'")
        ev: dict = {"word": word}
        if word in self.base:
            ev.update(decision="auto", kind="base", path="known word",
                      sources=["base"])
            return ev
        if word.endswith("'s") and len(word) > 2:
            inner = self.evidence(word[:-2])
            # A possessive inherits the inner word's decision and rewrites
            # kind to 'inflection' when it resolves: the possessive is the
            # inflected form, not a new formation claim. When the inner
            # word is itself an inflection (women's -> women -> woman),
            # keep the full chain so the matched lemma stays the base.
            ev.update(inner, word=word, possessive_of=word[:-2])
            if inner["decision"] == "auto":
                ev["kind"] = "inflection"
                ev["sources"] = sorted(
                    set(inner.get("sources") or []) | {"rule:possessive"}
                )
                if inner.get("kind") in {"inflection", "comparative"} and (
                    " <- " in inner.get("path", "")
                ):
                    ev["path"] = (
                        f"{word} (possessive) <- {inner['path']}"
                    )
                else:
                    # The inner word may be a base-listed irregular
                    # (women is a printed variant); a rule-level lemma
                    # step still names the true base for the audit.
                    lemmas = sorted(
                        cand for cand in inflection_candidates(word[:-2])
                        if cand in self.base and cand != word[:-2]
                    )
                    if lemmas:
                        ev["path"] = (
                            f"{word} (possessive) <- {word[:-2]}"
                            f" <- {lemmas[0]} (lemma)"
                        )
                    else:
                        ev["path"] = f"{word[:-2]} (possessive)"
            return ev
        if "'" in word:
            left, _, right = word.partition("'")
            if left and self.evidence(left)["decision"] == "auto" and (
                "'" + right in self.base or right in self.base
            ):
                ev.update(decision="auto", kind="contraction",
                          path=f"{left} + '{right}",
                          sources=["rule:contraction"])
                return ev
            if left:
                ev.update(decision="review", kind="contraction_part",
                          path=f"{left} + '{right}")
                return ev
        if word not in FORMATION_CMPR_FALSE:
            for lemma in sorted(self.comparison_lemmas(word)):
                if lemma in self.base and frozenset((word, lemma)) not in self.blocked and (
                    self._lemma_pos_ok(lemma, {"adj", "adv"})
                ):
                    ev.update(decision="auto", kind="inflection",
                              path=f"{lemma} (comparative lemma)",
                              sources=["rule:comparative", "mn-inflectional"])
                    return ev
        if "-" in word:
            parts = [p for p in word.split("-") if p]
            subs = [self.evidence(p) for p in parts]
            if subs and all(s["decision"] == "auto" for s in subs):
                resolved = [
                    p if p in self.base else self.evidence(p).get(
                        "path", "").split(" ")[0]
                    for p in parts
                ]
                # Syntactic dash seams and untrusted combining forms are
                # not lexical compounds: it-a, search-to, car-centric.
                if len(parts) == 2 and any(
                    p in SYNTACTIC_HYPHEN_PARTS for p in resolved
                ):
                    ev.update(decision="review", kind="compound_part_missing",
                              path="+".join(parts))
                    return ev
                if any(p in UNTRUSTED_STRUCTURAL_COMPONENTS for p in resolved):
                    ev.update(decision="review", kind="compound_part_missing",
                              path="+".join(parts))
                    return ev
                if len(parts) == 2 and all(
                    p not in self.base and
                    (self.evidence(p).get("kind") in
                     {"inflection", "comparative"})
                    for p in parts
                ):
                    # ``types-letters`` / ``symbols-pushes``-style seams:
                    # two independently inflected halves around a dash are
                    # usually punctuation, not one lexical compound.
                    ev.update(decision="review", kind="compound_part_missing",
                              path="+".join(parts))
                    return ev
                ev.update(decision="auto", kind="compound",
                          compound_kind="hyphenated", path="+".join(parts),
                          sources=["rule:trusted-hyphen-compound"])
                return ev
            ev.update(decision="review", kind="compound_part_missing",
                      path="+".join(parts))
            return ev
        clip = self.short_forms.get(word)
        if clip and (clip in self.base or self.evidence(clip)["decision"] == "auto"):
            ev.update(decision="auto", kind="clipping",
                      path=f"{word} <- {clip} (approved short form)",
                      sources=["owner"])
            return ev
        for lemma in self.lemmas(word):
            clip2 = self.short_forms.get(lemma)
            if clip2 and (clip2 in self.base or self.evidence(clip2)["decision"] == "auto"):
                ev.update(decision="auto", kind="clipping",
                          path=f"{word} <- {lemma} (lemma) <- {clip2} (approved short form)",
                          sources=["rule:inflection", "owner"])
                return ev
        abbrev = self._abbreviation_candidate(word)
        if abbrev:
            ev.update(decision="auto", kind="clipping",
                      path=f"{word} <- {abbrev} (abbreviation)",
                      sources=["rule:abbreviation"])
            return ev
        hit = self.reachable(word)
        if not hit:
            # Review fallbacks, ranked so the suggested relation handed to
            # the AI is the most plausible one.
            plaus = self.plausible(word)
            if plaus:
                path, _flags = plaus
                ev.update(decision="review", kind="untrusted_path",
                          path=self._render_path(word, path) + "  [source untrusted]")
                return ev
            chain = self._affix_chain_review(word)
            if chain:
                ev.update(decision="review", kind="affix_candidate",
                          path=chain[0])
                return ev
            flagged = self._unattested_compound(word)
            if flagged:
                ev.update(decision="review", kind="unattested_compound",
                          path="+".join(flagged))
                return ev
            clip_cand = self._clipping_candidate(word)
            if clip_cand:
                ev.update(decision="review", kind="clipping_candidate",
                          path=f"{word} <- {clip_cand} (unattested clipping)")
                return ev
            pre = self._prefix_strip(word)
            if pre:
                ev.update(decision="review", kind="prefix_candidate",
                          path=f"{word} <- {pre[1]} ({pre[0]}-, unattested)")
                return ev
            root_cand = self._root_candidate(word)
            if root_cand:
                ev.update(decision="review", kind="root_candidate",
                          path=root_cand)
                return ev
        if hit:
            path, flags = hit
            desc = self._render_path(word, path)
            kinds = [step[0] for step in path]
            if "kin" in flags:
                # A same-length stem change was the last hop to base: the
                # rule-3/rule-4 seam (flee<-flight<-fly). Never auto.
                ev.update(decision="review", kind="kin_root_only", path=desc)
                return ev
            kind = "compound" if kinds[-1] == "compound" else (
                "root" if "root" in kinds else "affix")
            if "inflection" in kinds and len(kinds) == 1:
                kind = "inflection"
            ev.update(decision="auto", kind=kind, path=desc,
                      sources=self._path_sources(word, path),
                      borderline_compound=("compound" in flags))
            return ev
        ev.update(decision="oov", kind="none", path="")
        return ev

    def _path_sources(self, word: str, path: tuple) -> list[str]:
        """Evidence sources for every edge of an auto path, so the audit
        can see why each step is allowed: regular/irregular inflection
        rules and MorphyNet inflectional rows for lemmas; wff / family /
        owner tags for formation edges."""
        sources: list[str] = []
        cur = word
        for step in path:
            kind, node = step[0], step[1]
            if kind == "inflection":
                tags = []
                if self._rule_generated_category(cur, node):
                    tags.append("rule:regular-inflection")
                if node == IRREGULAR_INFLECTIONS.get(cur):
                    tags.append("rule:irregular-table")
                if node in self.mn_inflections.get(cur, set()):
                    tags.append("mn-inflectional")
                if frozenset((cur, node)) in self.mn_comparisons:
                    tags.append("mn-inflectional")
                sources.extend(tags or ["rule:inflection"])
            elif kind == "compound":
                parts = [p for p in node.split("+") if p]
                att = set()
                for part in parts:
                    att |= self._curated_attestation(cur, part) or set()
                sources.extend(sorted(att) or ["rule:structural-compound"])
            elif kind == "root":
                tag = step[2] if len(step) > 2 else ""
                found = re.findall(r"\[([a-z+]+)\]", tag)
                for group in found:
                    sources.extend(group.split("+"))
            else:
                att = self._curated_attestation(cur, node)
                sources.extend(sorted(att) or [f"rule:{kind}"])
            cur = node
        return sorted(set(sources))

    def _render_path(self, word: str, path: tuple) -> str:
        pieces = [word]
        cur = word
        for step in path:
            kind, node = step[0], step[1]
            if kind == "compound":
                pieces.append(node)
            elif kind == "inflection":
                pieces.append(f"{node} (lemma)")
            elif kind == "variant":
                pieces.append(f"{node} (variant)")
            elif kind == "root":
                pieces.append(f"{node} ({step[2]})")
            else:
                pieces.append(_describe_step(cur, node, kind))
            cur = node
        return " <- ".join(pieces)

    def decide(self, word: str) -> tuple[str, dict]:
        ev = self.evidence(word)
        return ev["decision"], ev


FORMATION_TIME_BUDGET = 0.5
FORMATION_STATS = {"budget_timeouts": 0, "budget_words": set()}


_ROUTER_CACHE: dict[tuple, "FormationRouter"] = {}


class _LazyFormationRouter:
    """Defers FormationRouter construction — and the 36MB index parse —
    until a word actually reaches the formation step. Fully curriculum
    texts never pay for it. Attribute access proxies to the real router."""

    def __init__(self, profile: str, library: dict,
                 evolution: EvolutionState, events_path):
        self._args = (profile, library, evolution, events_path)
        self._router: FormationRouter | None = None

    def _real(self) -> "FormationRouter":
        if self._router is None:
            profile, library, evolution, events_path = self._args
            self._router = _router_for(profile, library, evolution,
                                       events_path)
        return self._router

    def __getattr__(self, name: str):
        return getattr(self._real(), name)


def _router_for(
    profile: str, library: dict, evolution: EvolutionState,
    events_path: Path | str,
) -> FormationRouter:
    """Routers are pure functions of (profile, library, event stream); the
    index maps and family tables dominate construction, so check_paper's
    per-unit check_text calls share one instance per events file version.
    A changed file (new mtime/size) or a non-file state builds fresh."""
    key = None
    if isinstance(events_path, (str, Path)):
        path = Path(events_path)
        try:
            stat = path.stat()
        except OSError:
            stat = None
        if stat is not None:
            key = (profile, str(path.resolve()),
                   stat.st_mtime_ns, stat.st_size)
        else:
            # A missing events file means an empty state; a later-created
            # file changes the key through its stat tuple.
            key = (profile, str(path.resolve()), "missing")
    if key is not None and key in _ROUTER_CACHE:
        return _ROUTER_CACHE[key]
    router = FormationRouter(profile, library, evolution)
    if key is not None:
        _ROUTER_CACHE[key] = router
    return router


def formation_decision(
    word: str,
    router: FormationRouter,
    budget: float = FORMATION_TIME_BUDGET,
) -> tuple[str, dict]:
    """decide() with a per-word wall-clock budget.

    The router only burns time searching for a path that does not exist; a
    word that exceeds the budget is therefore a review item by
    construction, tagged so the AI audit sees the fallback rather than a
    silent OOV."""
    start = time.monotonic()
    decision, ev = router.decide(word)
    if time.monotonic() - start > budget:
        FORMATION_STATS["budget_timeouts"] += 1
        FORMATION_STATS["budget_words"].add(word)
        if decision == "oov":
            return "review", {
                **ev,
                "decision": "review", "kind": "budget_exceeded",
                "path": "formation search exceeded the per-word budget",
            }
    return decision, ev


def _group_words(records: list[dict], extra_fields: tuple[str, ...] = ()) -> list[dict]:
    grouped = {}
    for record in records:
        word = record["word"]
        bucket = grouped.setdefault(word, {"word": word, "count": 0})
        bucket["count"] += 1
        for field in extra_fields:
            if field in record and field not in bucket:
                bucket[field] = record[field]
    return sorted(grouped.values(), key=lambda item: (-item["count"], item["word"]))


def check_text(
    text: str,
    profile: str = "3000",
    events_path: Path | str = DEFAULT_EVENTS,
    advisory_history_path: Path | str | None = None,
    *,
    context_text: str | None = None,
    guessing_text: str | None = None,
) -> dict:
    """Screen one context scope, never a concatenated multi-passage paper.

    The paper entrypoint supplies passage support separately from the segment
    being counted, preventing options and other passages from granting waivers.
    """
    library = load_library(profile)
    evolution = load_state(events_path)
    analysis_text = normalize_analysis_text(text)
    support_text = normalize_analysis_text(
        text if context_text is None else context_text
    )
    annotations = scan_annotations(support_text)
    occurrences = tokenize(analysis_text)
    guessing_targets = scan_guessing_targets(
        analysis_text if guessing_text is None else normalize_analysis_text(guessing_text)
    )
    seen_lowercase = {
        occurrence["word"] for occurrence in occurrences if occurrence["token"][:1].islower()
    }
    dictionary_meta = english_words_environment()
    dictionary = set(dictionary_meta["words"])
    if dictionary_meta["source"] == "none" and dictionary_meta["warning"]:
        print(dictionary_meta["warning"], file=sys.stderr)
    mark_high_confidence_proper_sequences(
        occurrences, dictionary, analysis_text, library,
    )
    formation_router = _LazyFormationRouter(
        profile, library, evolution, events_path,
    )

    for occurrence in occurrences:
        status, evidence = classify_lexical(
            occurrence, library, evolution, seen_lowercase, dictionary,
            annotations, formation_router,
        )
        occurrence["lexical_status"] = status
        occurrence["lexical_evidence"] = evidence

    semantic_by_word = scan_abbreviation_expansions(support_text)
    contextual_definitions = scan_contextual_definition_candidates(
        support_text, library, annotations,
    )
    for word, signal in contextual_definitions.items():
        semantic_by_word.setdefault(word, signal)
    semantic_rank = {"semantic_review": 1, "semantic_explained": 2, "evolved_semantic": 3}
    for occurrence in tokenize(support_text):
        signal = semantic_signal(occurrence["word"], occurrence["sentence"], profile, evolution)
        if not signal:
            continue
        current = semantic_by_word.get(occurrence["word"])
        if current is None or semantic_rank[signal["status"]] > semantic_rank.get(current["status"], 0):
            semantic_by_word[occurrence["word"]] = signal

    status_records = defaultdict(list)
    unique_words = set()
    for occurrence in occurrences:
        word = occurrence["word"]
        unique_words.add(word)
        lexical_status = occurrence["lexical_status"]
        evidence = occurrence["lexical_evidence"]
        gloss_evidence = annotation_evidence(word, annotations)
        explicit_acronym_expansion = (
            occurrence["token"].isupper()
            and word in semantic_by_word
            and semantic_by_word[word].get("pattern_id")
            == "explicit_abbreviation_expansion"
        )
        if explicit_acronym_expansion:
            # Preserve acronym evidence even when its case-folded spelling is
            # an ordinary curriculum word (WHO vs. who).
            final_status = semantic_by_word[word]["status"]
            final_evidence = semantic_by_word[word]
        elif lexical_status in ALLOWED_STATUSES | {"proper"}:
            final_status = lexical_status
            final_evidence = evidence
        elif word in guessing_targets:
            final_status = "guessing_target_exempt"
            final_evidence = guessing_targets[word]
        elif gloss_evidence is not None:
            final_status = "annotated_oov"
            final_evidence = gloss_evidence
        elif word in semantic_by_word and (
            semantic_by_word[word]["status"] != "semantic_review"
            or lexical_status in {"oov", "reviewed_oov"}
            or semantic_by_word[word].get("definition_core_accessible")
        ):
            # A tentative context pattern must not hide stronger lexical
            # structure. For example, ``headlines: ...`` is still first a
            # compound candidate; the colon merely starts a list of examples.
            final_status = semantic_by_word[word]["status"]
            final_evidence = semantic_by_word[word]
        else:
            final_status = lexical_status
            final_evidence = evidence
        status_records[final_status].append({
            "word": word,
            "token": occurrence["token"],
            "sentence": occurrence["sentence"],
            "lexical_status": lexical_status,
            "final_status": final_status,
            **final_evidence,
        })

    grouped = {
        "script_allowed_words": _group_words(
            [
                record
                for status in sorted(ALLOWED_STATUSES)
                for record in status_records[status]
            ],
            (
                "lexical_status", "matched", "matched_category", "family_id",
                "family_head", "source", "relation_kind", "root", "parts",
                "expansion", "inflected_from", "prefix", "base_surface",
                "base_relation", "affix_rule_event", "sentence",
                "compound_lemma", "whole_relation", "part_evidence",
                "allowance_kind", "formation_kind", "formation_path",
                "formation_sources", "borderline_compound",
            ),
        ),
        "unannotated_oov_words": _group_words(
            [
                {"suggested_path": "", **record}
                for record in status_records["oov"]
            ] + status_records["reviewed_oov"],
            ("review_event", "suggested_path"),
        ),
        "guessing_target_words": _group_words(
            status_records["guessing_target_exempt"],
            ("kind", "target_phrase", "question", "lexical_status"),
        ),
        "annotated_oov_words": _group_words(
            status_records["annotated_oov"],
            ("text", "kind", "annotated_word", "inherited_via"),
        ),
        "semantic_explained_words": _group_words(
            status_records["semantic_explained"], ("pattern_id", "context", "expansion")
        ),
        "evolved_semantic_words": _group_words(
            status_records["evolved_semantic"], ("pattern_id", "context", "event")
        ),
        "evolved_allowed_words": _group_words(
            status_records["evolved_allowed"],
            ("relation_kind", "root", "parts", "expansion", "inflected_from", "review_event"),
        ),
        "approved_derivation_words": _group_words(
            status_records["approved_derivation"],
            (
                "root", "prefix", "base_surface", "base_relation",
                "matched_category", "affix_rule_event", "sentence",
            ),
        ),
        "structural_compound_words": _group_words(
            status_records["structural_compound_allowed"],
            (
                "compound_lemma", "whole_relation", "parts", "part_evidence",
                "allowance_kind", "sentence",
            ),
        ),
        "suspect_derived_words": _group_words(
            status_records["suspect_derived"],
            (
                "candidates", "evidence_level", "alternative_analyses",
                "review_route", "sentence",
            ),
        ),
        "suspect_compound_words": _group_words(
            status_records["suspect_compound"],
            (
                "compound_lemma", "whole_relation", "parts", "part_evidence",
                "evidence_level", "alternative_analyses", "review_route", "sentence",
            ),
        ),
        "suspect_abbreviation_words": _group_words(
            status_records["suspect_abbreviation"],
            ("expansion", "relation", "evidence_level", "alternative_analyses", "sentence"),
        ),
        # The strict formation router's review tier: one merged lexical
        # stream carrying the suggested path (formation_path) and its
        # evidence sources so the AI audit sees exactly why each item is
        # held back.
        "suspect_formation_words": _group_words(
            status_records["suspect_formation"],
            (
                "formation_kind", "formation_path", "formation_sources",
                "suggested_path", "evidence_level", "alternative_analyses",
                "review_route", "sentence",
            ),
        ),
        "formation_allowed_words": _group_words(
            status_records["formation_allowed"],
            (
                "formation_kind", "formation_path", "formation_sources",
                "borderline_compound", "matched", "matched_category",
                "family_id", "family_head", "sentence",
            ),
        ),
        "semantic_review_words": _group_words(
            status_records["semantic_review"],
            (
                "pattern_id", "context", "definition_core",
                "definition_core_evidence", "definition_core_accessible",
            ),
        ),
        "proper_nouns": _group_words(status_records["proper"]),
        "suspect_proper_words": _group_words(
            status_records["suspect_proper"],
            (
                "evidence_level", "alternative_analyses", "review_route",
                "sentence",
            ),
        ),
    }
    definition_records = [
        {**record, "definition_source": "detected"}
        for record in status_records["semantic_explained"]
    ] + [
        {**record, "definition_source": "teacher_reviewed"}
        for record in status_records["evolved_semantic"]
    ]
    grouped["definition_method_words"] = _group_words(
        definition_records,
        ("pattern_id", "context", "expansion", "definition_source", "event"),
    )

    review_candidates = []
    candidate_groups = [
        ("S", "semantic", "语境释义候选", grouped["semantic_review_words"]),
        ("F", "formation", "构词候选", grouped["suspect_formation_words"]),
        ("D", "derived", "派生候选", grouped["suspect_derived_words"]),
        ("C", "compound", "合成候选", grouped["suspect_compound_words"]),
        ("A", "abbreviation", "缩写/简写候选", grouped["suspect_abbreviation_words"]),
        ("P", "proper", "专名候选", grouped["suspect_proper_words"]),
    ]
    for prefix, kind, label, items in candidate_groups:
        for number, item in enumerate(items, 1):
            review_route = item.get("review_route")
            if review_route is None and kind in {
                "semantic", "abbreviation", "proper"
            }:
                review_route = "ai_confirmation"
            if review_route is None and kind == "formation":
                # The router already supplies the most plausible relation
                # (formation_path); the AI's job is to confirm or reject it.
                review_route = "ai_confirmation"
            if review_route is None and kind == "derived":
                roots = item.get("candidates") or []
                simple = (
                    any(len(root.get("chain") or []) == 1 for root in roots)
                    and not item.get("alternative_analyses")
                )
                review_route = (
                    "ai_confirmation"
                    if simple
                    else "ai_then_teacher_if_uncertain"
                )
            if review_route is None:
                review_route = "ai_then_teacher_if_uncertain"
            review_candidates.append({
                "id": f"{prefix}{number}",
                "kind": kind,
                "candidate_label": label,
                "script_disposition": (
                    "provisional_ai_review"
                    if review_route == "ai_confirmation"
                    else "provisional_oov"
                ),
                "review_route": review_route,
                "requires_teacher_confirmation": review_route != "ai_confirmation",
                **item,
            })

    ai_confirmation_candidates = [
        item for item in review_candidates
        if item["review_route"] == "ai_confirmation"
    ]
    teacher_escalation_candidates = [
        item for item in review_candidates
        if item["review_route"] != "ai_confirmation"
    ]

    status_counts = {status: len(records) for status, records in status_records.items()}
    lexically_allowed = sum(status_counts.get(status, 0) for status in ALLOWED_STATUSES)
    contextually_compliant = sum(
        status_counts.get(status, 0)
        for status in ("annotated_oov", "semantic_explained", "evolved_semantic")
    )
    pending_review_count = sum(item["count"] for item in review_candidates)
    pending_ai_confirmation_count = sum(
        item["count"] for item in ai_confirmation_candidates
    )
    possible_teacher_escalation_count = sum(
        item["count"] for item in teacher_escalation_candidates
    )
    unannotated_oov_count = sum(item["count"] for item in grouped["unannotated_oov_words"])
    guessing_target_count = sum(item["count"] for item in grouped["guessing_target_words"])
    result = {
        "workflow_stage": "script_screening",
        "requires_ai_audit": True,
        "candidate_policy": (
            "S/D/C/A/P are candidate categories, not levels; every candidate goes "
            "through AI first, and only unresolved boundaries reach teachers"
        ),
        "profile": profile,
        "profile_label": library["label"],
        "profile_source": library["source"],
        "profile_meta": library["meta"],
        "material_hash": context_hash(text) if context_text is None and guessing_text is None else context_hash(
            json.dumps({"text": text, "context": context_text, "guessing": guessing_text}, ensure_ascii=False, sort_keys=True)
        ),
        "total_tokens": len(occurrences),
        "unique_words": len(unique_words),
        "lexically_allowed": lexically_allowed,
        "contextually_compliant": contextually_compliant,
        "guessing_target_count": guessing_target_count,
        "definition_method_count": sum(
            item["count"] for item in grouped["definition_method_words"]
        ),
        "pending_review_count": pending_review_count,
        "pending_ai_confirmation_count": pending_ai_confirmation_count,
        "possible_teacher_escalation_count": possible_teacher_escalation_count,
        "unannotated_oov_count": unannotated_oov_count,
        "provisional_oov_count": pending_review_count + unannotated_oov_count,
        "status_counts": status_counts,
        "review_candidates": review_candidates,
        "ai_confirmation_candidates": ai_confirmation_candidates,
        "teacher_escalation_candidates": teacher_escalation_candidates,
        # Script screening cannot truthfully declare a teacher boundary. The
        # AI double audit populates this final-stage list only when uncertainty
        # remains after both the allowed-hit and OOV reviews.
        "teacher_boundary_status": "pending_ai_audit",
        "teacher_boundary_count": 0,
        "teacher_boundary_items": [],
        "promoted_semantic_patterns": sorted(evolution.promoted_patterns),
        "pattern_stats": evolution.pattern_stats,
        **grouped,
    }
    history_path = (
        ADVISORY_HISTORY if advisory_history_path is None
        else Path(advisory_history_path)
    )
    _attach_advisory_history(result, history_path)
    environment = {
        "python_version": platform.python_version(),
        "english_words_source": dictionary_meta["source"],
        "english_words_sha256": dictionary_meta["sha256"],
    }
    if dictionary_meta["warning"]:
        environment["english_words_warning"] = dictionary_meta["warning"]
    result["environment"] = environment
    # Make discarded/repaired evidence inspectable without turning an invalid
    # historical edge into a ban on alternative morphology or contextual use.
    result["family_link_corrections"] = [
        item for word, item in library["family_link_corrections"].items()
        if word in unique_words
    ]
    return result


def print_report(result: dict):
    print("=" * 64)
    print(f"高考词汇脚本初筛报告 · {result['profile_label']}")
    print(f"依据：{result['profile_source']}")
    print("=" * 64)
    print(f"总词数            : {result['total_tokens']}")
    print(f"不同词            : {result['unique_words']}")
    print(f"词表/词族允许      : {result['lexically_allowed']}")
    print(f"释义后本文合规      : {result['contextually_compliant']}")
    print(f"猜词题目标词豁免    : {result['guessing_target_count']}")
    print(f"下定义方法词        : {result['definition_method_count']}")
    print(f"待AI确认            : {result['pending_ai_confirmation_count']}")
    print(f"AI不确定时升级教师  : {result['possible_teacher_escalation_count']}")
    print(f"未解释超纲词        : {result['unannotated_oov_count']}")
    print(f"暂按超纲处理合计    : {result['provisional_oov_count']}")
    print("说明：S/F/D/C/A/P是候选类别，不是难度等级；教师只处理AI无法确定的边界")

    if result["guessing_target_words"]:
        print("-" * 64)
        print("✓ 【猜词题目标词】保留超纲身份，但不抓取、不着超纲色")
        for item in result["guessing_target_words"]:
            print(f"  {item['word']} — {item.get('question')}")

    if result["unannotated_oov_words"]:
        print("-" * 64)
        print("⚠️ 【未解释超纲词】需加中文注释、明确释义或换词")
        for item in result["unannotated_oov_words"]:
            marker = "（教师已否决构词关系）" if item.get("review_event") else ""
            print(f"  {item['count']:3d}× {item['word']} {marker}".rstrip())

    if result["review_candidates"]:
        print("-" * 64)
        print("🟡 【待AI复核候选】所有候选先由AI收束，仅未决边界升级教师")
        for item in result["review_candidates"]:
            if item["kind"] == "formation":
                detail = f"疑似构词 ← {item.get('formation_path') or '无可疑路径'}"
            elif item["kind"] == "derived":
                roots = ", ".join(candidate["root"] for candidate in item.get("candidates", []))
                detail = f"疑似派生 ← {roots}"
            elif item["kind"] == "compound":
                detail = "疑似复合词 ← " + " + ".join(item.get("parts", []))
                if item.get("whole_relation") == "inflection":
                    detail += f"（词元 {item.get('compound_lemma')}）"
            elif item["kind"] == "abbreviation":
                expansion = item.get("expansion")
                detail = "疑似缩写/简写" + (f" ← {expansion}" if expansion else "（未找到明确全称）")
            elif item["kind"] == "semantic":
                detail = f"疑似明确释义 · {item.get('pattern_id')}"
            else:
                detail = "疑似专有名词"
            alternatives = item.get("alternative_analyses") or []
            if alternatives:
                labels = {
                    "derived": "派生",
                    "compound": "合成",
                    "abbreviation": "缩写/简写",
                    "proper": "专名",
                    "formation": "构词",
                }
                detail += "；备选分析：" + "、".join(
                    labels.get(candidate["kind"], candidate["kind"])
                    for candidate in alternatives
                )
            route = (
                "AI确认即可"
                if item.get("review_route") == "ai_confirmation"
                else "AI不确定时升级教师"
            )
            detail += f"；{route}"
            print(f"  {item['id']}（{item['candidate_label']}）: {item['word']} — {detail}")

    if result["annotated_oov_words"]:
        print("-" * 64)
        print("✓ 【中文注释放行】超纲但本文合规")
        for item in result["annotated_oov_words"]:
            print(f"  {item['word']} — {item.get('text')}")

    if result["definition_method_words"]:
        print("-" * 64)
        print("【下定义方法词】独立列示；本文因明确定义合规")
        for item in result["definition_method_words"]:
            detail = item.get("expansion") or item.get("pattern_id")
            source = "教师审定" if item.get("definition_source") == "teacher_reviewed" else "规则识别"
            print(f"  {item['word']} — {detail}（{source}）")

    if result["evolved_allowed_words"]:
        print("-" * 64)
        print("✓ 【自主进化·词汇放行】")
        for item in result["evolved_allowed_words"]:
            kind = item.get("relation_kind")
            if kind == "compound":
                detail = " + ".join(item.get("parts") or [])
            elif kind == "abbreviation":
                detail = item.get("expansion")
            else:
                detail = item.get("root")
            print(f"  {item['word']} — {kind}" + (f" ← {detail}" if detail else ""))

    if result["approved_derivation_words"]:
        print("-" * 64)
        print("✓ 【教师审定词缀规则放行】仍进入AI允许词审计")
        for item in result["approved_derivation_words"]:
            relation = f"{item.get('prefix')}- + {item.get('root')}"
            if item.get("base_relation") == "inflection":
                relation += "（含屈折还原）"
            print(f"  {item['word']} — {relation}")

    if result["structural_compound_words"]:
        print("-" * 64)
        print("✓ 【可靠连字符合成·脚本放行】仍进入AI允许词查漏审计")
        for item in result["structural_compound_words"]:
            print(f"  {item['word']} — " + " + ".join(item.get("parts") or []))

    if result["formation_allowed_words"]:
        print("-" * 64)
        print("✓ 【可靠构词·脚本放行】仍进入AI允许词查漏审计")
        for item in result["formation_allowed_words"]:
            print(f"  {item['word']} — {item.get('formation_path')}")

    if result["proper_nouns"]:
        print("-" * 64)
        print("【疑似专有名词】不计超纲，供人工扫一眼")
        print("  " + ", ".join(item["word"] for item in result["proper_nouns"]))

    print("=" * 64)
    if not result["unannotated_oov_count"] and not result["pending_review_count"]:
        print("🟡 脚本初筛未发现待处理项；仍需AI查漏后再定稿")
    elif result["possible_teacher_escalation_count"]:
        print("🟡 先完成AI双审，只把AI仍不确定的边界递交教师")
    elif result["pending_ai_confirmation_count"]:
        print("🟡 完成AI确认即可定稿；本轮无须教师逐词复核")
    else:
        print("⚠️ 交由AI复核未命中词，再递交教师裁决")


def parse_args(argv: list[str] | None = None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("text", nargs="*", help="English text; omit to read stdin")
    parser.add_argument("--profile", choices=sorted(PROFILE_CONFIG), default="3000")
    parser.add_argument("--json", action="store_true", help="Print machine-readable JSON")
    parser.add_argument("--events-path", type=Path, default=DEFAULT_EVENTS, help=argparse.SUPPRESS)
    return parser.parse_args(argv)


def main(argv: list[str] | None = None):
    args = parse_args(argv)
    text = " ".join(args.text) if args.text else sys.stdin.read()
    if not text.strip():
        print("用法: python3 check.py [--profile 3000|3100] < article.txt")
        return 0
    result = check_text(text, profile=args.profile, events_path=args.events_path)
    if args.json:
        print(json.dumps(result, ensure_ascii=False, indent=2, default=str))
    else:
        print_report(result)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
