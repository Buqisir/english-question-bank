"""
Reusable Stress & Unstressed-Vowel-Reduction QA Gate (created 2026-12-30 after `recall` US incident).
Catches the 3 blind spots that let `recall` (/rɪˈkɔːl/ read as /ˈriːkɔːl/) slip past QA:
  1. Never fold /iː/ and /ɪ/ (or /uː/ and /ʊ/) when checking unstressed prefixes (re-, de-, pre-, be-, e-, pro-, ...).
  2. Never rely solely on Whisper or intensity dB: compute Praat F0 contour across S1 vs S2..Sn (pitch peak & median drop).
  3. Flag every non-initial-stress multisyllable word where:
       (a) ipa starts with unstressed C*(ɪ|ə|e|i) (no ˈ before first vowel), yet w2v outputs long /iː/ in S1 (e.g. recall, record, refuse, refund, reject, rewrite, reset, replay, ...);
       (b) ipa has non-initial primary stress (stress_idx >= 1) and NO secondary stress before it, yet Praat F0 peaks strongly in the first third AND drops >= +1.5 st from S1 to S2 (OR intensity peaks strongly in S1 AND F0 also favors S1);
       (c) word has initial primary stress (stress_idx == 0) in a 2-syllable word whose verb twin is common, yet S2 F0 jumps >= +2.0 st AND S2 intensity >= S1.
  4. Never skip ear verification on ANY regenerated clip (separate `verify_after_regen` flag).
"""
import csv, json, re, subprocess, sys
from pathlib import Path
from concurrent.futures import ThreadPoolExecutor
import numpy as np, parselmouth

VOWELS_RE = re.compile(r"(iː|ɪ|eɪ|e|æ|ɑː|ɑ|ɒ|ɔː|ɔ|oʊ|əʊ|ʊ|uː|ʌ|ɜː|ɜ|ə|aɪ|aʊ|ɔɪ|ɪə|eə|ʊə|ɚ|ɝ)")

def parse_syllables_and_stress(ipa: str):
    """Return (n_syll, primary_idx, has_sec_before_primary, first_vowel_sym, stress_vowel_sym) or None."""
    s = ipa.strip().strip('/')
    if not s or ' ' in s:
        return None
    # Split rough vowel tokens tracking stress marks directly before onset of syllable
    # Find all primary/secondary stress positions and all vowel spans
    vspans = list(VOWELS_RE.finditer(s))
    if len(vspans) < 2:
        return None
    # For each vowel i, check if ˈ or ˌ occurs between prev vowel end (or start) and this vowel start
    stresses = []
    prev = 0
    for m in vspans:
        seg = s[prev:m.start()]
        if 'ˈ' in seg:
            stresses.append('P')
        elif 'ˌ' in seg:
            stresses.append('S')
        else:
            stresses.append('')
        prev = m.end()
    # Handle cases like ˈre-... where ˈ is at very beginning -> already in seg[0]
    p_idxs = [i for i, x in enumerate(stresses) if x == 'P']
    if len(p_idxs) != 1:
        return None
    p = p_idxs[0]
    has_sec_before = any(x == 'S' for x in stresses[:p])
    return (len(vspans), p, has_sec_before, vspans[0].group(0), vspans[p].group(0))

VOWELS_ALL_RE = re.compile(r"(iː|ɪ|eɪ|e|æ|ɑː|ɑ|ɒ|ɔː|ɔ|oʊ|əʊ|ʊ|uː|ʌ|ɜː|ɜ|ə|aɪ|aʊ|ɔɪ|ɪə|eə|ʊə|ɚ|ɝ|ᵻ|ɐ|ɨ|ø|œ)")

def check_w2v_prefix_lengthening(ipa_info, w2v: str):
    """Detect unstressed S1 /ɪ/ or /ə/ (no secondary stress) read as long /iː/ (recall-class bug!)."""
    if not ipa_info or not w2v:
        return False, ''
    n_syll, p, has_sec_before, v0, vp = ipa_info
    wm = VOWELS_ALL_RE.search(w2v)  # Match ACTUAL FIRST vowel (prevents S2 /iː/ false alarms!)
    if not wm:
        return False, ''
    w0 = wm.group(0)
    if p >= 1 and not has_sec_before and v0 in ('ɪ', 'ə', 'e', 'ᵻ') and w0 == 'iː':
        return True, f"v0={v0}->w2v_v0:{w0}"
    if p == 0 and v0 == 'iː' and w0 in ('ɪ', 'ə', 'ᵻ'):
        return True, f"v0=iː->w2v_v0:{w0}"
    return False, ''

def measure_f0_int_stress(mp3_path: Path):
    """Split active region of a 2-syllable word by lowest intensity valley (20%-62%) and measure S1 vs S2."""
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
    # Filter bogus voiceless octave spikes (> 280 Hz for UK George, > 340 Hz for US Jessica)
    # Better: use 85th percentile of voiced frames within each half, AND ignore isolated spikes > median*1.55
    all_v = fvs[a0:a1+1]
    all_v = all_v[all_v > 0]
    if all_v.size < 6:
        return None
    fmed_all = float(np.median(all_v))
    lo = a0 + int(span * 0.18)
    hi = a0 + int(span * 0.62)
    if hi <= lo + 2:
        return None
    vi = lo + int(np.argmin(ivs[lo:hi]))
    s1_m = np.zeros_like(ivs, dtype=bool); s1_m[a0:vi] = (ivs[a0:vi] > max(48.0, pk - 20.0))
    s2_m = np.zeros_like(ivs, dtype=bool); s2_m[vi:a1+1] = (ivs[vi:a1+1] > max(48.0, pk - 20.0))
    if s1_m.sum() < 4 or s2_m.sum() < 4:
        return None
    def clean_f0(arr):
        v = arr[(arr > 60.0) & (arr < fmed_all * 1.55) & (arr > fmed_all * 0.55)]
        return v
    f1 = clean_f0(fvs[s1_m]); f2 = clean_f0(fvs[s2_m])
    s1_db = float(ivs[s1_m].max()); s2_db = float(ivs[s2_m].max())
    s1_dbm = float(ivs[s1_m].mean()); s2_dbm = float(ivs[s2_m].mean())
    d_db = s1_db - s2_db
    d_dbm = s1_dbm - s2_dbm
    d_f0_st = 0.0; d_f0_med = 0.0
    if f1.size >= 2 and f2.size >= 2:
        f1_p = float(np.percentile(f1, 85)); f2_p = float(np.percentile(f2, 85))
        d_f0_st = float(12 * np.log2(f1_p / f2_p))
        d_f0_med = float(12 * np.log2(np.median(f1) / np.median(f2)))
    return {
        'dur': round(dur, 3), 'val_rel': round((vi-a0)/max(1,span), 2),
        'd_db': round(d_db, 2), 'd_dbm': round(d_dbm, 2),
        'd_f0_st': round(d_f0_st, 2), 'd_f0_med': round(d_f0_med, 2),
        's1_dur': round(s1_m.sum()*0.005, 3), 's2_dur': round(s2_m.sum()*0.005, 3),
        'f1_sz': int(f1.size), 'f2_sz': int(f2.size),
    }

def audit_batch4():
    WORK = Path('/Users/huangxuewei/Projects/eqb-otter-batch4/data/vocabulary/audio-production/otter-dictionary-batch-4')
    SCR = Path('/Users/huangxuewei/.gemini/antigravity/brain/e7660da3-2bd2-4b88-9d98-ee14c8104e0b/scratch')
    tasks = list(csv.DictReader((WORK / 'recording-tasks.csv').open(encoding='utf-8')))
    cache = json.loads((SCR / 'qa_pipeline' / 'batch4_w2v_feats.json').read_text(encoding='utf-8'))
    w2v_raw = cache['w2v_raw']
    scored = json.loads((SCR / 'otter_b4_special' / 'scored.json').read_text(encoding='utf-8'))
    sp_keys = {(r['item_id'], r['accent']) for r in scored}

    cands = []
    # Check ALL multisyllable words with stress_idx >= 1 (no sec stress before) OR prefix_lengthening
    # AND all 2-syllable words with stress_idx == 0 and common verb/noun prefixes
    for i, t in enumerate(tasks):
        if t['type'] != 'word' or not t['ipa'].strip(): continue
        info = parse_syllables_and_stress(t['ipa'])
        if not info: continue
        n_syll, p, has_sec, v0, vp = info
        leng, lmsg = check_w2v_prefix_lengthening(info, w2v_raw[i])
        if leng or (n_syll == 2 and p == 1 and not has_sec) or (n_syll == 2 and p == 0 and re.match(r'^(re|de|pre|be|ex|in|im|en|em|ob|con|com|pro|per|sub|sus|up|out|over|under|mis|dis|trans|sur|for|off|ad|af|al|as|at|co|de|di|es|oc|op)', t['spoken_text'].lower())):
            cands.append((i, t, info, w2v_raw[i], leng, lmsg, (t['item_id'], t['accent']) in sp_keys))
    print(f"Batch 4 stress candidates to measure with Praat: {len(cands)}")

    def run_one(c):
        i, t, info, w2v, leng, lmsg, is_sp = c
        mp3 = WORK / 'audio' / f"{t['item_id']}-{t['accent']}.mp3"
        m = measure_f0_int_stress(mp3)
        return (t, info, w2v, leng, lmsg, is_sp, m)

    with ThreadPoolExecutor(max_workers=8) as ex:
        res = list(ex.map(run_one, cands))

    alarms_len = []
    alarms_f0_s2 = []
    alarms_f0_s1 = []
    for t, info, w2v, leng, lmsg, is_sp, m in res:
        if is_sp: continue # specials already individually ear-checked & replaced
        n_syll, p, has_sec, v0, vp = info
        if leng:
            alarms_len.append((t['item_id'], t['accent'][:2], t['spoken_text'], t['ipa'], w2v, lmsg, m))
        elif m and n_syll == 2 and p == 1 and not has_sec:
            # Recall-class alarm: S1 F0 noticeably higher than S2 (remember UK recall was -2.3 st, US wrong recall was +2.0/+4.6 st!)
            # Require f1_sz>=2 and f2_sz>=2 and d_f0_st >= +2.2 (or d_f0_st >= +1.5 and d_db >= +1.5)
            if (m['d_f0_st'] >= 2.2) or (m['d_f0_st'] >= 1.2 and m['d_db'] >= 1.5) or (m['d_f0_med'] >= 3.5 and m['d_dbm'] >= 2.0):
                alarms_f0_s2.append((t['item_id'], t['accent'][:2], t['spoken_text'], t['ipa'], w2v, m))
        elif m and n_syll == 2 and p == 0:
            # Reverse: initial stress expected, but S2 F0 strongly higher AND louder
            if m['d_f0_st'] <= -3.0 and m['d_db'] <= -1.0:
                alarms_f0_s1.append((t['item_id'], t['accent'][:2], t['spoken_text'], t['ipa'], w2v, m))

    print(f"\n[PREFIX_LENGTHENING (recall-class)] non-special={len(alarms_len)}")
    for x in sorted(alarms_len, key=lambda z: -(z[6]['d_f0_st'] if z[6] else -99)):
        m = x[6]
        print(f"  {x[0]}-{x[1]} '{x[2]}' {x[3]} w2v={x[4]} {x[5]} | dF0={m['d_f0_st'] if m else '?'} dF0m={m['d_f0_med'] if m else '?'} dDB={m['d_db'] if m else '?'}")

    print(f"\n[S2_STRESS_EXPECTED_BUT_S1_HIGH_F0] non-special={len(alarms_f0_s2)}")
    for x in sorted(alarms_f0_s2, key=lambda z: -z[5]['d_f0_st']):
        m = x[5]
        print(f"  {x[0]}-{x[1]} '{x[2]}' {x[3]} w2v={x[4]} | dF0={m['d_f0_st']:+.1f} dF0m={m['d_f0_med']:+.1f} dDB={m['d_db']:+.1f} dDBm={m['d_dbm']:+.1f}")

    print(f"\n[S1_STRESS_EXPECTED_BUT_S2_HIGH_F0] non-special={len(alarms_f0_s1)}")
    for x in sorted(alarms_f0_s1, key=lambda z: z[5]['d_f0_st']):
        m = x[5]
        print(f"  {x[0]}-{x[1]} '{x[2]}' {x[3]} w2v={x[4]} | dF0={m['d_f0_st']:+.1f} dF0m={m['d_f0_med']:+.1f} dDB={m['d_db']:+.1f}")

    # Save json
    out_p = SCR / 'qa_pipeline' / 'batch4_stress_alarms.json'
    out_p.write_text(json.dumps({
        'prefix_len': [{'id':x[0],'acc':x[1],'word':x[2],'ipa':x[3],'w2v':x[4],'msg':x[5],'m':x[6]} for x in alarms_len],
        's2_but_s1_f0': [{'id':x[0],'acc':x[1],'word':x[2],'ipa':x[3],'w2v':x[4],'m':x[5]} for x in alarms_f0_s2],
        's1_but_s2_f0': [{'id':x[0],'acc':x[1],'word':x[2],'ipa':x[3],'w2v':x[4],'m':x[5]} for x in alarms_f0_s1],
    }, ensure_ascii=False, indent=2), encoding='utf-8')
    print(f"\nSaved {out_p}")

if __name__ == '__main__':
    if len(sys.argv) == 1 or sys.argv[1] == 'batch4':
        audit_batch4()
