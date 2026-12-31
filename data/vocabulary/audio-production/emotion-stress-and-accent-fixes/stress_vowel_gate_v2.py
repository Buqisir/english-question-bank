"""
Stress & Unstressed-Vowel-Reduction QA Gate v2 (2026-12-30).
Upgrades v1 (a25235ff2) after the `regretful` 3-syllable audit:
  - Extends `check_w2v_prefix_lengthening` to ALL multisyllable words (n_syll >= 2, incl. 3+-syllable
    words like thematic, repayment, behavioral, regenerative), not just n_syll == 2.
  - Notes that binary valley-split dF0 >= +14.0 st on 3+-syllable words is typically a natural
    citation-pitch declination / tail vocal-fry artifact (must ear-check, never auto-reject).
  - Never folds /iː/ with /ɪ/ and never strips stress marks before checking prefix vowels.
"""
from __future__ import annotations
import re, subprocess
from pathlib import Path
import numpy as np, parselmouth

VOWELS_RE = re.compile(r"(iː|ɪ|eɪ|e|æ|ɑː|ɑ|ɒ|ɔː|ɔ|oʊ|əʊ|ʊ|uː|ʌ|ɜː|ɜ|ə|aɪ|aʊ|ɔɪ|ɪə|eə|ʊə|ɚ|ɝ)")
VOWELS_ALL_RE = re.compile(r"(iː|ɪ|eɪ|e|æ|ɑː|ɑ|ɒ|ɔː|ɔ|oʊ|əʊ|ʊ|uː|ʌ|ɜː|ɜ|ə|aɪ|aʊ|ɔɪ|ɪə|eə|ʊə|ɚ|ɝ|ᵻ|ɐ|ɨ|ø|œ)")

def parse_syllables_and_stress(ipa: str):
    s = ipa.strip().strip('/')
    if not s or ' ' in s:
        return None
    vspans = list(VOWELS_RE.finditer(s))
    if len(vspans) < 2:
        return None
    stresses, prev = [], 0
    for m in vspans:
        seg = s[prev:m.start()]
        stresses.append('P' if 'ˈ' in seg else ('S' if 'ˌ' in seg else ''))
        prev = m.end()
    p_idxs = [i for i, x in enumerate(stresses) if x == 'P']
    if len(p_idxs) != 1:
        return None
    p = p_idxs[0]
    return (len(vspans), p, any(x == 'S' for x in stresses[:p]), vspans[0].group(0), vspans[p].group(0))

def check_w2v_prefix_lengthening(ipa_info, w2v: str) -> tuple[bool, str]:
    """Covers ALL n_syll >= 2 (fixes v1's 2-syllable-only blind spot on non-initial-stress words)."""
    if not ipa_info or not w2v:
        return False, ''
    n_syll, p, has_sec_before, v0, vp = ipa_info
    wm = VOWELS_ALL_RE.search(w2v)
    if not wm:
        return False, ''
    w0 = wm.group(0)
    if p >= 1 and not has_sec_before and v0 in ('ɪ', 'ə', 'e', 'ᵻ') and w0 == 'iː':
        return True, f"v0={v0}->w2v_v0:{w0}(n={n_syll})"
    if p == 0 and v0 == 'iː' and w0 in ('ɪ', 'ə', 'ᵻ'):
        return True, f"v0=iː->w2v_v0:{w0}(n={n_syll})"
    return False, ''

def measure_f0_int_stress(mp3_path: Path) -> dict | None:
    raw = subprocess.run(['ffmpeg','-v','error','-i',str(mp3_path),'-f','f32le','-acodec','pcm_f32le','-ar','16000','-ac','1','-'],
                         stdout=subprocess.PIPE, check=True).stdout
    a = np.frombuffer(raw, dtype=np.float32)
    if len(a) < 1600:
        return None
    snd = parselmouth.Sound(a.astype(np.float64), sampling_frequency=16000.0)
    pitch = snd.to_pitch(time_step=0.01)
    inten = snd.to_intensity(time_step=0.01)
    dur = len(a) / 16000.0
    ts = np.arange(0.0, dur, 0.005)
    ivs = np.nan_to_num(np.array([inten.get_value(float(x)) for x in ts]), nan=0.0)
    fvs = np.nan_to_num(np.array([pitch.get_value_at_time(float(x)) for x in ts]), nan=0.0)
    pk = ivs.max()
    act = np.where(ivs > max(45.0, pk - 22.0))[0]
    if len(act) < 20:
        return None
    a0, a1 = act[0], act[-1]
    span = a1 - a0
    all_v = fvs[a0:a1+1]; all_v = all_v[all_v > 0]
    if all_v.size < 6:
        return None
    fmed = float(np.median(all_v))
    lo, hi = a0 + int(span * 0.18), a0 + int(span * 0.62)
    if hi <= lo + 2:
        return None
    vi = lo + int(np.argmin(ivs[lo:hi]))
    s1_m = np.zeros_like(ivs, dtype=bool); s1_m[a0:vi] = (ivs[a0:vi] > max(48.0, pk - 20.0))
    s2_m = np.zeros_like(ivs, dtype=bool); s2_m[vi:a1+1] = (ivs[vi:a1+1] > max(48.0, pk - 20.0))
    if s1_m.sum() < 4 or s2_m.sum() < 4:
        return None
    clean = lambda arr: arr[(arr > 60.0) & (arr < fmed * 1.55) & (arr > fmed * 0.55)]
    f1, f2 = clean(fvs[s1_m]), clean(fvs[s2_m])
    d_db = float(ivs[s1_m].max() - ivs[s2_m].max())
    d_dbm = float(ivs[s1_m].mean() - ivs[s2_m].mean())
    d_f0_st = float(12 * np.log2(np.percentile(f1, 85) / np.percentile(f2, 85))) if (f1.size >= 2 and f2.size >= 2) else 0.0
    d_f0_med = float(12 * np.log2(np.median(f1) / np.median(f2))) if (f1.size >= 2 and f2.size >= 2) else 0.0
    return {
        'dur': round(dur, 3), 'd_db': round(d_db, 2), 'd_dbm': round(d_dbm, 2),
        'd_f0_st': round(d_f0_st, 2), 'd_f0_med': round(d_f0_med, 2),
        's1_dur': round(s1_m.sum() * 0.005, 3), 's2_dur': round(s2_m.sum() * 0.005, 3),
        'likely_valley_artifact': d_f0_st >= 14.0,
    }
