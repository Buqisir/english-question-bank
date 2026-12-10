"""Connected-speech (连读/弱读) rules: compare what phoneme recognisers heard with the
dictionary pronunciation and keep only stable, corroborated events.

Standard library only, so the rules run (and are tested) without the model stack.
Spec: 听力题本 Spec v2「连读音频标注」(Owner 2026-12-08). Measured on 2026 浙江 1 月卷,
2020/2024/2025 全国 I 卷 (prototype in project files listening-similar/connected-speech/).

Tiers (Owner 2026-12-08 03:38 PT): A = the primary model hears it in >= 4 of 5 cuts,
>= 1 voter agrees and the phonetic position rule holds -> shown to students. B = stable
but no voter -> kept for statistics only (Owner 04:21 PT: B is not shown, not judged).
Accent (Owner 04:1x PT): per segment, post-vocalic r retention of the primary model;
American segments vote with KoelLabs + lv-60, British segments only with KoelLabs.
"""
import hashlib
import re
import subprocess
import unicodedata

RULE_VERSION = 'cs-rules-2'
TYPES = ('link', 'weak', 'flap', 'glottal', 'elision', 'h_drop', 'assim')
VARIANTS = ('base', 'wide', 'narrow', 'slow', 'fast')
STABLE_MIN = 4
UK_R_RETENTION_BELOW = 0.5
ACCENT_MIN_CODA_R = 6
# Linking needs the two words to run together: no punctuation between them, no pause.
# CTC phones are spiky: adjacent phones of the primary model are 0.06 s apart at the median and
# 0.18 s at p95 (2026 浙江 1 月卷, 83 sentences), so a pause is a gap above 0.25 s.
LINK_MAX_GAP = 0.25

VOWELS = set('aeiouæɑɒɔəɛɪʊʌɜɐᵻɚɝy')
MULTI = {'ɚ': ['ə', 'ɹ'], 'ɝ': ['ə', 'ɹ'], 'ɹ̩': ['ə', 'ɹ'], 'n̩': ['ə', 'n'], 'm̩': ['ə', 'm'], 'l̩': ['ə', 'l'], 'əl': ['ə', 'l'],
         'ɑːɹ': ['ɑ', 'ɹ'], 'ɔːɹ': ['ɔ', 'ɹ'], 'oːɹ': ['ɔ', 'ɹ'], 'ɛɹ': ['ɛ', 'ɹ'], 'ɪɹ': ['ɪ', 'ɹ'], 'ʊɹ': ['ʊ', 'ɹ'],
         'iə': ['ɪ', 'ə'], 'ʊə': ['ʊ', 'ə'], 'eə': ['ɛ', 'ə'], 'aɪɚ': ['aɪ', 'ə', 'ɹ'], 'aɪə': ['aɪ', 'ə']}
SIMPLE = {'ɐ': 'ə', 'ᵻ': 'ɪ', 'ɜ': 'ə', 'oː': 'oʊ', 'əʊ': 'oʊ', 'ɒ': 'ɑ', 'a': 'ɑ', 'e': 'eɪ', 'ɾ̃': 'ɾ', 'r': 'ɹ', 'ɫ': 'l', 'g': 'ɡ'}
NOISE = {'', '▁', '|', 'nOIsE', 'lAUɡH', '<pad>', '<s>', '</s>', '<unk>'}
INVENTORY = sorted(set(list(MULTI) + ['tʃ', 'dʒ', 'eɪ', 'aɪ', 'oʊ', 'aʊ', 'ɔɪ', 'iː', 'uː', 'ɑː', 'ɔː', 'ɜː', 'oː', 'ɾ', 'ʔ']
                       + list('abdefhijklmnoprstuvwzæðŋɐɑɒɔəɚɛɜɡɪɹɾʃʊʌʒθᵻ')), key=len, reverse=True)
# Weak forms of function words (American dictionary forms).
FUNCTION_WORDS = {'to', 'of', 'and', 'for', 'can', 'a', 'the', 'at', 'from', 'some', 'but', 'was', 'were', 'have', 'has', 'had', 'do',
                  'you', 'your', 'her', 'him', 'them', 'that', 'are', 'as', 'than', 'there', 'would', 'should', 'could', 'will',
                  'shall', 'must', 'just', 'us', 'his', 'he', 'an', 'or', 'been', 'does'}
H_WORDS = {'he', 'her', 'him', 'his', 'have', 'has', 'had'}
WORD = re.compile(r"[A-Za-z]+(?:['’][A-Za-z]+)?|\d+")
# Speaker labels some transcripts carry before a turn (「W: …\nM: …」); they are not spoken.
SPEAKER_LABEL = re.compile(r"(?:^|(?<=\n))\s*(?:M|W|Man|Woman|Q|A|Boy|Girl)\s*[:：]")


def is_vowel(phone):
    return bool(phone) and phone[0] in VOWELS


def normalize(token):
    """One recogniser token -> list of comparable phones."""
    t = unicodedata.normalize('NFD', token)
    for mark in ('̃', 'ː', 'ˈ', 'ˌ', '̴', 'ʰ', '̥', '̍'):
        t = t.replace(mark, '')
    t = unicodedata.normalize('NFC', t)
    if t in MULTI:
        return list(MULTI[t])
    rhotic = t.replace('˞', '')
    if rhotic != t:
        return [SIMPLE.get(rhotic, rhotic), 'ɹ']
    t = SIMPLE.get(t, t)
    return [] if t in NOISE else [t]


def tokenize_ipa(text):
    text = re.sub('[ˈˌ]', '', text)
    out, i = [], 0
    while i < len(text):
        for unit in INVENTORY:
            if text.startswith(unit, i):
                out += normalize(unit)
                i += len(unit)
                break
        else:
            i += 1
    return out


class Espeak:
    """Dictionary pronunciation (espeak-ng en-us, GPL, called as a separate offline program)."""

    def __init__(self, binary='espeak-ng'):
        self.binary = binary
        self.cache = {}

    def __call__(self, word):
        if word not in self.cache:
            ipa = subprocess.run([self.binary, '-q', '-v', 'en-us', '--ipa', word], capture_output=True, text=True, check=True).stdout.strip()
            self.cache[word] = tokenize_ipa(ipa)
        return self.cache[word]


def words(en):
    """Words with UTF-16 offsets into en (the page indexes strings in UTF-16)."""
    out = []
    labels = [m.span() for m in SPEAKER_LABEL.finditer(en)]
    for match in WORD.finditer(en):
        if any(a <= match.start() < b for a, b in labels):
            continue
        start = len(en[:match.start()].encode('utf-16-le')) // 2
        end = start + len(match.group().encode('utf-16-le')) // 2
        out.append((match.group().replace('’', "'"), start, end))
    return out


def cost(a, b):
    if a == b:
        return 0
    if {a, b} <= {'t', 'd', 'ɾ', 'ʔ'}:
        return .3
    if is_vowel(a) and is_vowel(b):
        return .4
    if {a, b} in ({'t', 'tʃ'}, {'d', 'dʒ'}, {'n', 'm'}, {'n', 'ŋ'}, {'s', 'z'}, {'θ', 'ð'}, {'ð', 'd'}, {'j', 'dʒ'}, {'j', 'tʃ'}):
        return .4
    if not is_vowel(a) and not is_vowel(b):
        return .7
    return 1.0


def align(canon, heard):
    """Weighted edit-distance alignment; returns (canon index | None, heard index | None) pairs."""
    n, m = len(canon), len(heard)
    D = [[0.0] * (m + 1) for _ in range(n + 1)]
    P = [[None] * (m + 1) for _ in range(n + 1)]
    for i in range(1, n + 1):
        D[i][0], P[i][0] = i * .7, 'd'
    for j in range(1, m + 1):
        D[0][j], P[0][j] = j * .6, 'i'
    for i in range(1, n + 1):
        for j in range(1, m + 1):
            D[i][j], P[i][j] = min((D[i - 1][j - 1] + cost(canon[i - 1], heard[j - 1]), 's'), (D[i - 1][j] + .7, 'd'), (D[i][j - 1] + .6, 'i'))
    i, j, ops = n, m, []
    while i > 0 or j > 0:
        step = P[i][j]
        if step == 's':
            ops.append((i - 1, j - 1)); i -= 1; j -= 1
        elif step == 'd':
            ops.append((i - 1, None)); i -= 1
        else:
            ops.append((None, j - 1)); j -= 1
    return ops[::-1]


def realize(ws, tokens, canon):
    """Per word: list of (dictionary phone, heard phone | None), plus heard time span and heard phones."""
    C, W = [], []
    for k, (w, _, _) in enumerate(ws):
        for p in canon(w.lower()):
            C.append(p); W.append(k)
    heard, times = [], []
    for token in tokens:
        for p in normalize(token[0]):
            heard.append(p); times.append((token[1], token[2]) if len(token) > 2 else (None, None))
    real = {k: [] for k in range(len(ws))}
    spans, said = {}, {k: [] for k in range(len(ws))}
    for ci, rj in align(C, heard):
        if ci is None:
            continue
        k = W[ci]
        real[k].append((C[ci], heard[rj] if rj is not None else None))
        if rj is not None:
            said[k].append(heard[rj])
            s, e = times[rj]
            if s is not None:
                a, b = spans.get(k, (s, e))
                spans[k] = (min(a, s), max(b, e))
    return real, spans, said


def joined(en, ws, k, spans):
    """Words k and k+1 run together: nothing but spaces between them and no audible pause."""
    between = en[utf16_index(en, ws[k][2]):utf16_index(en, ws[k + 1][1])] if en is not None else ''
    if between.strip(' \t\u00a0-‐‑"“”‘’'):  # hyphens and quotes do not break the flow; other punctuation does
        return False
    if k in spans and k + 1 in spans and spans[k + 1][0] - spans[k][1] > LINK_MAX_GAP:
        return False
    return True


def utf16_index(en, offset):
    """Python string index of a UTF-16 offset."""
    units = 0
    for i, ch in enumerate(en):
        if units >= offset:
            return i
        units += 2 if ord(ch) > 0xFFFF else 1
    return len(en)


def events(ws, tokens, canon, en=None):
    """Set of (word index, type) the tokens show. link/assim are anchored on the first word."""
    real, spans, _ = realize(ws, tokens, canon)
    found = set()
    for k, (w, _, _) in enumerate(ws):
        pairs, lw = real[k], w.lower()
        for c, r in pairs:
            if c in ('t', 'd') and r == 'ɾ':
                found.add((k, 'flap'))
            if c == 't' and r == 'ʔ':
                found.add((k, 'glottal'))
        if lw not in FUNCTION_WORDS and len(pairs) > 1 and pairs[-1][0] in ('t', 'd') and pairs[-1][1] is None and not is_vowel(pairs[-2][0]):
            found.add((k, 'elision'))
        if lw in H_WORDS and pairs and pairs[0][0] == 'h' and pairs[0][1] is None:
            found.add((k, 'h_drop'))
        last = k == len(ws) - 1
        nxt = ws[k + 1][0].lower() if k + 1 < len(ws) else ''
        strong = last or (lw == 'there' and nxt not in ('is', 'are', 'was', 'were', 'will', 'has', 'have', "'s")) \
            or (lw == 'that' and nxt in ('is', 'was', "'s"))
        if lw in FUNCTION_WORDS and lw not in ('a', 'the', 'an') and not strong:
            cv = [(c, r) for c, r in pairs if is_vowel(c)]
            if cv and all((r in ('ə', 'ɪ', 'ʊ') or r is None) and c != 'ə' for c, r in cv) and any(c not in ('ə', 'ɪ', 'ʊ') for c, _ in cv):
                found.add((k, 'weak'))
            if lw == 'and' and pairs and pairs[-1][0] == 'd' and pairs[-1][1] is None:
                found.add((k, 'weak'))
        if k + 1 < len(ws) and pairs and real[k + 1] and joined(en, ws, k, spans):
            c1, r1 = pairs[-1]
            c2, r2 = real[k + 1][0]
            if c1 in ('t', 'd') and c2 == 'j' and (r1 in ('tʃ', 'dʒ') or r2 in ('tʃ', 'dʒ')):
                found.add((k, 'assim'))
            if c1 == 'n' and c2 in ('p', 'b', 'm') and r1 == 'm':
                found.add((k, 'assim'))
            if not is_vowel(c1) and is_vowel(c2) and r1 and r2 and r1 != 'ʔ':
                found.add((k, 'link'))
    return found


def position_ok(ws, k, kind, canon):
    """Phonetic position rule: a flap or glottal stop must sit where English allows it."""
    c = canon(ws[k][0].lower())
    nxt = canon(ws[k + 1][0].lower()) if k + 1 < len(ws) else []
    if kind == 'flap':
        for i, p in enumerate(c):
            if p in ('t', 'd') and 0 < i < len(c) - 1 and (is_vowel(c[i - 1]) or c[i - 1] == 'ɹ') and is_vowel(c[i + 1]):
                return True
        return bool(c) and c[-1] in ('t', 'd') and len(c) > 1 and (is_vowel(c[-2]) or c[-2] in ('ɹ', 'n')) and bool(nxt) and is_vowel(nxt[0])
    if kind == 'glottal':
        return 't' in c and (not nxt or not is_vowel(nxt[0]) or c[-1] != 't')
    return True


def coda_r(ws, tokens, canon):
    """(kept, total) for dictionary r after a vowel and not before a vowel."""
    real, _, _ = realize(ws, tokens, canon)
    kept = total = 0
    for k in range(len(ws)):
        pairs = real[k]
        following = real[k + 1][0][0] if k + 1 < len(ws) and real[k + 1] else None
        for i, (c, r) in enumerate(pairs):
            if c != 'ɹ' or i == 0 or not is_vowel(pairs[i - 1][0]):
                continue
            after = pairs[i + 1][0] if i + 1 < len(pairs) else following
            if after is not None and is_vowel(after):
                continue
            total += 1
            kept += r == 'ɹ'
    return kept, total


def accent(kept, total):
    if total < ACCENT_MIN_CODA_R:
        return 'unknown'
    return 'uk' if kept / total < UK_R_RETENTION_BELOW else 'us'


def voters_for(accent_label):
    # Unknown accent takes the stricter British rule: lv-60 hears dictionary r in British speech.
    return ('koel', 'lv60') if accent_label == 'us' else ('koel',)


def score_sentence(en, heard, canon, accent_label):
    """heard: {'primary': {variant: tokens}, 'koel': tokens, 'lv60': tokens}; tokens [[phone, start, end], ...].

    Returns (marks, counts) with marks for tier A only and counts {(type, tier): n} for A and B.
    """
    ws = words(en)
    if not ws:
        return [], {}
    per_variant = {v: events(ws, heard['primary'][v], canon, en) for v in VARIANTS if v in heard['primary']}
    voters = {m: events(ws, heard[m], canon, en) for m in voters_for(accent_label) if m in heard}
    candidates = set().union(*per_variant.values()) if per_variant else set()
    _, spans, said = realize(ws, heard['primary'].get('base', []), canon)
    marks, counts = [], {}
    for k, kind in sorted(candidates):
        stable = sum((k, kind) in found for found in per_variant.values())
        agree = sorted(m for m, found in voters.items() if (k, kind) in found)
        if not position_ok(ws, k, kind, canon) or stable < STABLE_MIN:
            continue
        if accent_label != 'us' and 'koel' not in agree:
            agree = []
        tier = 'A' if agree else 'B'
        counts[(kind, tier)] = counts.get((kind, tier), 0) + 1
        if tier != 'A':
            continue
        last = k + 1 if kind in ('link', 'assim') and k + 1 < len(ws) else k
        span = [spans[i] for i in range(k, last + 1) if i in spans]
        mark = {'type': kind, 'from': ws[k][1], 'to': ws[last][2],
                'heard': ''.join(p for i in range(k, last + 1) for p in said[i])[:64],
                'votes': {'stable': stable, 'voters': agree}}
        if span:
            mark['at'] = [round(min(s for s, _ in span), 2), round(max(e for _, e in span), 2)]
        marks.append(mark)
    return marks, counts


def text_sha(en):
    return hashlib.sha256(en.encode('utf-8')).hexdigest()[:16]
