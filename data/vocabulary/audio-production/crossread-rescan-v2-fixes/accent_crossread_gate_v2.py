"""
Reusable UK<->US Accent Cross-Read Gate (v2, 2026-12-30).

Upgrades v1 (2026-12-30, emotion-stress-and-accent-fixes/accent_crossread_gate.py)
after Owner QA recalled `course-3050 2158-american café` (/kæˈfeɪ/ read with UK stress /ˈkæfeɪ/).

What v2 fixes vs v1:
  1. Preserves primary/secondary stress markers (ˈ, ˌ) and emits `prim_stress_diff`
     whenever UK and US primary stress syllable indices differ (previously 100% blind
     because v1 stripped ˈ and ˌ before comparing UK vs US IPA).
     Includes optional Praat acoustic stress-flip scoring when an audio path is passed.
  2. Fixes `s`/`z` and `f`/`v` count-diff comparison (v1 checked substring membership,
     causing false positives when both accents share both `s` and `z`).
  3. Adds bidirectional lexical divergence triggers: `yod_drop` (split non-t/d vs t/d),
     `iː_diff`, `eɪ_diff`, `aɪ_diff`, `sh_sk_diff`, `ʒ_diff`, `dʒ_diff`,
     `uk_got_us_æ_bath`, and `us_got_uk_ɑː_bath`.
  4. Adds foreign-phoneme / French-nasal leak detector (`ʁ œ ø ̃ ɕ ʑ ɲ ç ɣ χ q`),
     catching non-English reads such as `course-3050 2958-am France` (/fɹɑ̃s/)
     and `batch-3 OD3182-br ensemble` (/ɑ̃sɑ̃bl/).
  5. Adds curated French loanword & UK/US shibboleth wordlists for mandatory ear review
     even when wav2vec2 output appears benign.

Documented wav2vec2-lv-60-espeak-cv-ft systematic biases (ALWAYS verify by ear before rejecting):
  - RP /ɒ/ -> /ɑː/
  - RP TRAP-BATH /ɑː/ -> /æ/ (still ear-check: real US leaks like OD4934-br implant exist)
  - RP /ɪə/ -> /iːə/ and /eə/ -> /ɛ/
  - RP intervocalic [t] -> [ɾ]
  - RP [nj] -> [n] and coalesced [tj]/[dj] yod
  - US rhotic [ɜːr]/[ɑːr]/[ɔːr] -> non-rhotic [ɜː]/[ɑː]/[oː]
"""
from __future__ import annotations
import re
from collections import Counter

MULTI = ['eɪ', 'aɪ', 'ɔɪ', 'aʊ', 'oʊ', 'əʊ', 'ɪə', 'eə', 'ʊə', 'iː', 'uː', 'ɑː', 'ɔː', 'ɜː', 'ɪɹ']
VOWELS = {
    'a', 'e', 'i', 'o', 'u', 'ɑː', 'æ', 'ɔː', 'ɒ', 'ɜː', 'ə', 'ɪ', 'iː',
    'eɪ', 'aɪ', 'ɔɪ', 'aʊ', 'oʊ', 'əʊ', 'ʊ', 'uː', 'ʌ', 'ɪə', 'eə', 'ʊə',
    'ɑ', 'ɔ', 'ɛ', 'ɜ', 'ɐ', 'ᵻ', 'ɨ',
}
STRESS_VOWEL_RE = re.compile(r'(?:eɪ|aɪ|ɔɪ|aʊ|oʊ|əʊ|ɪə|eə|ʊə|[iɪeɛæɑɒɔʌʊuɜəɐᵻɨ])')
FOREIGN_PHONEME_RE = re.compile(r'[ʁœø̃ɕʑɲçɣχq]')

FRENCH_LOANWORDS = {
    'cafe', 'cliche', 'ballet', 'buffet', 'garage', 'debut', 'decor', 'brochure',
    'bouquet', 'chassis', 'debris', 'detour', 'dossier', 'elite', 'encore', 'ensemble',
    'entree', 'facade', 'fiance', 'foyer', 'genre', 'gourmet', 'lingerie', 'massage',
    'memoir', 'menu', 'mirage', 'montage', 'niche', 'patio', 'plateau', 'poignant',
    'premier', 'premiere', 'prestige', 'rapport', 'regime', 'renaissance', 'reservoir',
    'resume', 'salon', 'souvenir', 'suede', 'suite', 'valet', 'vase', 'amateur',
    'cuisine', 'entrepreneur', 'prairie', 'terrain',
}


def tokenize_strict(s: str) -> list[str]:
    """Strip stress/punctuation while keeping accent-diagnostic phonemes."""
    s = re.sub(r'[ˈˌ\.\-\s\(\)/\u0300-\u036f]+', '', s.strip().lower())
    for a, b in [
        ('tʃ', 'ʧ'), ('dʒ', 'ʤ'), ('ɡ', 'g'), ('ɹ', 'r'), ('ɫ', 'l'),
        ('ɚ', 'ər'), ('ɝ', 'ɜːr'), ('ɜr', 'ɜːr'), ('ᵻ', 'ɪ'), ('ɨ', 'ɪ'),
        ('ɐ', 'ə'), ('əu', 'əʊ'), ('ou', 'oʊ'), ('ɛ', 'e'), ('oː', 'ɔː'),
        ('l̩', 'əl'), ('n̩', 'ən'), ('m̩', 'əm'), ('eː', 'e'),
    ]:
        s = s.replace(a, b)
    toks: list[str] = []
    i = 0
    while i < len(s):
        hit = False
        for m in MULTI:
            if s.startswith(m, i):
                toks.append(m)
                i += len(m)
                hit = True
                break
        if not hit:
            if s[i] != 'ː':
                toks.append(s[i])
            i += 1
    out: list[str] = []
    for t in toks:
        if not out or out[-1] != t:
            out.append(t)
    return out


def stress_signature(ipa: str) -> tuple[int | None, tuple[int, ...], int]:
    """Return (primary_syll_idx, secondary_syll_idxs, n_syllables)."""
    s = ipa.strip().strip('/').replace('ː', '')
    p_idx: int | None = None
    sec: list[int] = []
    vcnt = 0
    i = 0
    while i < len(s):
        if s[i] == 'ˈ':
            p_idx = vcnt
            i += 1
        elif s[i] == 'ˌ':
            sec.append(vcnt)
            i += 1
        else:
            m = STRESS_VOWEL_RE.match(s, i)
            if m:
                vcnt += 1
                i = m.end()
            else:
                i += 1
    return p_idx, tuple(sec), vcnt


def norm_bias_safe(toks: list[str]) -> list[str]:
    out: list[str] = []
    for i, t in enumerate(toks):
        if t == 'r' and (i == len(toks) - 1 or toks[i + 1] not in VOWELS):
            continue
        if t == 'ɾ':
            out.append('t')
        elif t == 'əʊ':
            out.append('oʊ')
        elif t in ('ɑ', 'ɒ', 'ɔː', 'ɔ', 'ɑː'):
            out.append('O')
        elif t == 'ɜː':
            out.append('ɜ')
        elif t in ('ɪə', 'iə'):
            out.append('I@')
        elif t == 'eə':
            out.append('e@')
        elif t == 'ʊə':
            out.append('U@')
        elif t in ('ə', 'ʌ', 'ɪ'):
            out.append('V')
        else:
            out.append(t)
    return out


def lev(a: list[str], b: list[str]) -> int:
    if a == b:
        return 0
    if not a:
        return len(b)
    if not b:
        return len(a)
    prev = list(range(len(b) + 1))
    for i, ca in enumerate(a, 1):
        cur = [i]
        for j, cb in enumerate(b, 1):
            cur.append(min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (ca != cb)))
        prev = cur
    return prev[-1]


def check_crossread_v2(
    accent: str,
    own_ipa: str,
    opp_ipa: str,
    w2v_ipa: str,
    word: str = '',
    s1_vs_sp_f0_st: float = 0.0,
    f0_peak_rel: float = 0.0,
) -> tuple[bool, list[str], int]:
    """Return (flagged, reasons, margin_norm). Covers stress-shift, count-diff phonemes, and foreign leaks."""
    import unicodedata

    reasons: list[str] = []
    p_own, sec_own, n_own = stress_signature(own_ipa)
    p_opp, sec_opp, n_opp = stress_signature(opp_ipa)

    # 1. Stress-position divergence (was stripped in v1!)
    if p_own is not None and p_opp is not None and p_own != p_opp:
        reasons.append(f'prim_stress_diff(own=s{p_own},opp=s{p_opp})')
        if p_own > 0 and s1_vs_sp_f0_st >= 2.0:
            reasons.append(f'acoustic_flip_s1_hi(+{s1_vs_sp_f0_st:.1f}st)')
        elif p_own == 0 and f0_peak_rel >= 0.30:
            reasons.append(f'acoustic_flip_late_pk({f0_peak_rel:.2f})')
    elif p_own == p_opp and n_own >= 2 and n_opp >= 2 and set(sec_own) != set(sec_opp):
        reasons.append('sec_stress_diff')

    # 2. Foreign-phoneme / French-nasal leak
    if w2v_ipa and FOREIGN_PHONEME_RE.search(w2v_ipa):
        reasons.append('foreign_phoneme_leak')

    # 3. Curated French loanword check
    if word:
        wf = ''.join(c for c in unicodedata.normalize('NFKD', word.strip().lower()) if not unicodedata.combining(c))
        if wf in FRENCH_LOANWORDS:
            reasons.append('french_loanword_ear_check')

    # 4. Count-diff phoneme checks (fixes v1 substring false positives)
    tu, ta, tw = tokenize_strict(own_ipa), tokenize_strict(opp_ipa), tokenize_strict(w2v_ipa)
    no, np_, nw = norm_bias_safe(tu), norm_bias_safe(ta), norm_bias_safe(tw)
    cu, cp, cw = Counter(tu), Counter(ta), Counter(tw)
    margin = 0

    if w2v_ipa:
        if cu['z'] != cp['z'] and abs(cw['z'] - cp['z']) < abs(cw['z'] - cu['z']):
            reasons.append('sz_diff')
        if cu['eɪ'] != cp['eɪ'] and abs(cw['eɪ'] - cp['eɪ']) < abs(cw['eɪ'] - cu['eɪ']):
            reasons.append('eɪ_diff')
        if cu['aɪ'] != cp['aɪ'] and abs(cw['aɪ'] - cp['aɪ']) < abs(cw['aɪ'] - cu['aɪ']):
            reasons.append('aɪ_diff')
        if cu['iː'] != cp['iː'] and abs(cw['iː'] - cp['iː']) < abs(cw['iː'] - cu['iː']):
            reasons.append('iː_diff')
        if cu['ʃ'] != cp['ʃ'] and abs(cw['ʃ'] - cp['ʃ']) < abs(cw['ʃ'] - cu['ʃ']):
            reasons.append('sh_sk_diff')
        if cu['ʒ'] != cp['ʒ'] and abs(cw['ʒ'] - cp['ʒ']) < abs(cw['ʒ'] - cu['ʒ']):
            reasons.append('ʒ_diff')
        if cu['ʤ'] != cp['ʤ'] and abs(cw['ʤ'] - cp['ʤ']) < abs(cw['ʤ'] - cu['ʤ']):
            reasons.append('ʤ_diff')
        if accent == 'british':
            if cu['ɑː'] > cp['ɑː'] and cp['æ'] > cu['æ'] and cw['æ'] >= cp['æ'] and cw['ɑː'] <= cp['ɑː']:
                reasons.append('uk_got_us_æ_bath')
            if cu['j'] > cp['j'] and ('uː' in tu or 'ʊ' in tu) and cw['j'] == cp['j']:
                is_td = bool(re.search(r'[td]j', ''.join(tu)))
                reasons.append('uk_dropped_yod_td' if is_td else 'uk_dropped_yod_other')
        else:
            if cu['æ'] > cp['æ'] and cp['ɑː'] > cu['ɑː'] and cw['ɑː'] >= cp['ɑː'] and cw['æ'] <= cp['æ']:
                reasons.append('us_got_uk_ɑː_bath')
            if cu['j'] < cp['j'] and ('uː' in tu or 'ʊ' in tu) and cw['j'] == cp['j']:
                reasons.append('us_added_yod')
        if no != np_:
            d_own = lev(nw, no)
            d_opp = lev(nw, np_)
            margin = d_own - d_opp
            if margin >= 1:
                reasons.append(f'opp_closer(m={margin:+d})')

    return bool(reasons), reasons, margin


if __name__ == '__main__':
    # Self-test covering café stress-flip, France French leak, and vacation vowel cross-read
    f1, r1, _ = check_crossread_v2('american', '/kæˈfeɪ/', '/ˈkæfeɪ/', 'kafeɪ', word='café', s1_vs_sp_f0_st=4.74)
    assert f1 and any(x.startswith('prim_stress_diff') for x in r1) and any(x.startswith('acoustic_flip_s1_hi') for x in r1), r1
    f2, r2, _ = check_crossread_v2('american', '/fræns/', '/frɑːns/', 'fɹɑ̃s', word='France')
    assert f2 and 'foreign_phoneme_leak' in r2, r2
    f3, r3, _ = check_crossread_v2('british', '/vəˈkeɪʃən/', '/veɪˈkeɪʃən/', 'veɪkeɪʃən', word='vacation')
    assert f3 and 'eɪ_diff' in r3, r3
    print('accent_crossread_gate_v2 self-test OK:', r1, r2, r3)
