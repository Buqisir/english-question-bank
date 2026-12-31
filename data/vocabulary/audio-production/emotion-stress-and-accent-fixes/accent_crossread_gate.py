"""
Reusable UK↔US Accent Cross-Read Gate (v1, 2026-12-30).
Created after Owner QA recalled `course-3050 2559-british vacation` (/vəˈkeɪʃən/ read as US /veɪˈkeɪʃən/).

Documented wav2vec2-lv-60-espeak-cv-ft RP->GA systematic biases (ALWAYS verify by ear before rejecting):
  1. British /ɒ/ -> w2v outputs /ɑː/ (e.g. possibility, top-quality, box-office)
  2. British RP TRAP-BATH /ɑː/ -> w2v outputs /æ/ (e.g. masterpiece, fast-food, lastly, contrasting;
     note real US leaks like OD4934-br implant DO still occur, so ear-check is mandatory)
  3. British /ɪə/ -> w2v outputs /iːə/ (e.g. ideal, real, realistic)
  4. British non-rhotic coda -> w2v occasionally hallucinates r/ɚ
"""
from __future__ import annotations
import re

MULTI = ['eɪ', 'aɪ', 'ɔɪ', 'aʊ', 'oʊ', 'ɪə', 'eə', 'ʊə', 'iː', 'uː', 'ɑː', 'ɔː', 'ɜː', 'ɪɹ']
VOWELS = {'a','e','i','o','u','ɑː','æ','ɔː','ɒ','ɜː','ə','ɪ','iː','eɪ','aɪ','ɔɪ','aʊ','oʊ','ʊ','uː','ʌ','ɪə','eə','ʊə','ɑ','ɔ'}

def tokenize_strict(s: str) -> list[str]:
    s = re.sub(r'[ˈˌ\.\-\s\(\)/\u0300-\u036f]+', '', s.strip().lower())
    for a, b in [
        ('tʃ','ʧ'),('dʒ','ʤ'),('ɡ','g'),('ɹ','r'),('ɫ','l'),('ɾ','t'),
        ('ɚ','ər'),('ɝ','ɜːr'),('ɜr','ɜːr'),('ᵻ','ɪ'),('ɨ','ɪ'),('ɐ','ə'),
        ('əʊ','oʊ'),('əu','oʊ'),('ou','oʊ'),('ɛ','e'),('oː','ɔː'),
        ('l̩','əl'),('n̩','ən'),('m̩','əm'),('eː','e'),
    ]:
        s = s.replace(a, b)
    toks, i = [], 0
    while i < len(s):
        hit = False
        for m in MULTI:
            if s.startswith(m, i):
                toks.append(m); i += len(m); hit = True; break
        if not hit:
            if s[i] != 'ː':
                toks.append(s[i])
            i += 1
    out = []
    for t in toks:
        if not out or out[-1] != t:
            out.append(t)
    return out

def norm_bias_safe(toks: list[str]) -> list[str]:
    out = []
    for i, t in enumerate(toks):
        if t == 'r' and (i == len(toks) - 1 or toks[i+1] not in VOWELS):
            continue
        if t in ('ɑ', 'ɒ', 'ɔː', 'ɔ', 'ɑː'):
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
    if a == b: return 0
    if not a: return len(b)
    if not b: return len(a)
    prev = list(range(len(b) + 1))
    for i, ca in enumerate(a, 1):
        cur = [i]
        for j, cb in enumerate(b, 1):
            cur.append(min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (ca != cb)))
        prev = cur
    return prev[-1]

def check_crossread(accent: str, own_ipa: str, opp_ipa: str, w2v_ipa: str) -> tuple[bool, list[str], int]:
    """Return (flagged, reasons, margin_norm). High-signal lexical cross-reads excluding RP->GA w2v biases."""
    tu, ta, tw = tokenize_strict(own_ipa), tokenize_strict(opp_ipa), tokenize_strict(w2v_ipa)
    no, np_, nw = norm_bias_safe(tu), norm_bias_safe(ta), norm_bias_safe(tw)
    if no == np_:
        return False, [], 0
    reasons = []
    # Explicit high-precision lexical divergence triggers
    if accent == 'british':
        if 'eɪ' in ta and 'eɪ' not in tu and 'eɪ' in tw: reasons.append('uk_got_us_eɪ')
        if 'aɪ' in ta and 'aɪ' not in tu and 'aɪ' in tw: reasons.append('uk_got_us_aɪ')
        if 'ʃ' in tu and 's' in ta and 'k' in ta and 's' in tw and 'k' in tw and 'ʃ' not in tw: reasons.append('uk_got_us_sk')
        if ('z' in tu and 'z' not in ta and 'z' not in tw) or ('s' in tu and 'z' in ta and 'z' in tw): reasons.append('uk_sz_diff')
    else:
        if 'eɪ' in tu and 'eɪ' not in ta and 'eɪ' in tw: reasons.append('us_got_uk_eɪ')
        if 'aɪ' in tu and 'aɪ' not in ta and 'aɪ' in tw: reasons.append('us_got_uk_aɪ')
        if 'ɑː' in tu and 'æ' in ta and 'ɑː' in tw and 'æ' not in tw: reasons.append('us_got_uk_ɑː_bath')
        if 'ʃ' in ta and 's' in tu and 'k' in tu and 'ʃ' in tw and not ('s' in tw and 'k' in tw): reasons.append('us_got_uk_sh')
    d_own = lev(nw, no)
    d_opp = lev(nw, np_)
    margin = d_own - d_opp
    if margin >= 1:
        reasons.append(f'opp_closer(m={margin:+d})')
    return bool(reasons), reasons, margin
